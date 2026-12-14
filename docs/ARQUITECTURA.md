# TalkBridge Free — Arquitectura

Versión gratuita de uso personal. Revisada el 13/12/2026 con la documentación oficial de Groq
(console.groq.com/docs: *Speech to Text*, *Structured Outputs*, *Reasoning*, *Rate limits*, *Models*).
Lo que no aparece en esa documentación se indica como **no verificado**.

## 1. Servicios

| Pieza | Elección | Notas |
|---|---|---|
| Voz → texto | Groq `whisper-large-v3` (respaldo `whisper-large-v3-turbo` si la clave no tiene Large V3) · `POST https://api.groq.com/openai/v1/audio/transcriptions` | Si en automático detecta una lengua que no es ES/EN, repite una vez forzando la probable (románica → `es`, resto → `en`). WAV 16 kHz mono, `response_format=verbose_json`, `temperature=0`. Con idioma conocido (manual/corrección) se envían `language` (ISO-639-1) y `prompt` (≤224 tokens según Groq). El idioma detectado se lee del campo `language` de la respuesta. |
| Traducción | Groq `openai/gpt-oss-20b` · `POST https://api.groq.com/openai/v1/chat/completions` | `response_format` JSON Schema con `strict: true` (Groq lo admite para gpt-oss-20b), `reasoning_effort: low`, `include_reasoning: false`, `temperature: 0`, `max_completion_tokens: 1024`. Si Groq devuelve 400 `json_validate_failed`, se aprovecha `failed_generation` sin hacer otra petición. |
| Comprobación | `GET https://api.groq.com/openai/v1/models` | Solo catálogo: no genera tokens ni audio. |
| Voz | `speechSynthesis` del iPhone (es-ES / en-GB) | Única voz. Gratis y sin red. |
| Hosting | Vercel (Next.js 15) | Funciones Node. |

No hay ningún otro proveedor. `src/lib/server/groq.ts` define los dos modelos y los endpoints, y
`fetchWithTimeout` rechaza cualquier destino que no sea `https://api.groq.com`. Se eliminó la ruta `/api/tts`
y todo el código de voz neural de pago.

### Cuota gratuita

- Cada respuesta de Groq trae `x-ratelimit-remaining-requests` / `x-ratelimit-limit-requests`; el servidor las
  reenvía y la app muestra lo que queda (Diagnóstico y aviso en pantalla cuando quedan ≤ 20).
- HTTP 429 de Groq → la app **no reintenta**, se pausa y muestra el tiempo de espera (`retry-after` o el texto
  «try again in…»). Si es la cuota diaria ofrece **Abrir Frases**; si es el límite por minuto, **Reanudar**.
  Nunca se activa otro proveedor.
- *Ahorro de cuota gratuita* (por defecto): en automático no se lanza la transcripción anticipada en las
  pausas, así cada frase gasta exactamente 1 petición de Whisper + 1 de GPT-OSS (más algún reintento si hay un
  error 5xx o de red).
- **No verificado:** reportes de terceros (no la página oficial) indican que desde el 14/12/2026 el plan Free
  pasa a 10 peticiones/min y 100/día por modelo.

## 2. Flujo

```
iPhone (Safari / PWA)                                   Vercel (Next.js)              Groq
┌──────────────────────────────────────────────┐
│ Micrófono → AudioWorklet 48→16 kHz → VAD      │
│  → fin de frase: WAV ─────────────────────────┼──► /api/transcribe ─────► whisper-large-v3
│     (anticipada en pausas solo si se          │      (código acceso,
│      desactiva «Ahorro de cuota»)             │       límites)
│  → texto + idioma ────────────────────────────┼──► /api/translate ──────► openai/gpt-oss-20b (JSON)
│  → micro liberado + voz del iPhone            │
│  → fin real del audio → margen antieco        │
│  → limpieza del VAD → escuchar                │
└──────────────────────────────────────────────┘
/frases.html: página estática, sin API ni clave; sw-frases.js la guarda para usarla sin cobertura.
```

## 3. Máquina de estados

Estados: `IDLE, INITIALIZING, REQUESTING_PERMISSION, CALIBRATING, LISTENING, SPEECH_DETECTED,
WAITING_FOR_END_OF_SPEECH, PROCESSING, TRANSLATING, SPEAKING, RESUMING, PAUSED, RECOVERING, ERROR, STOPPED`
más `MANUAL_READY, MANUAL_RECORDING, REVIEWING` para el modo manual. Las transiciones válidas están en
`src/lib/core/machine.ts`; cualquier otra se rechaza y se cuenta en *Diagnóstico*.
`SPEAKING` solo puede salir hacia `RESUMING` (o pausa/error/parada): es imposible volver a escuchar sin pasar
por el margen antieco.

Cada sesión y cada intervención tienen identificador único. Toda respuesta asíncrona se comprueba contra la
sesión y la ejecución vigentes; las de sesiones canceladas o antiguas se descartan. Solo hay una
reproducción activa (`Speaker.stop()` antes de cada `play`).

## 4. Antieco (capas)

1. `echoCancellation`, `noiseSuppression`, `autoGainControl` pedidos al sistema y **comprobados** con
   `track.getSettings()`.
2. **Puerta de captura**: desde que se cierra un turno hasta que termina la reproducción, el audio del
   micrófono se descarta (no se guarda ni se envía).
3. Fin de reproducción por **eventos reales**: `onend` + sondeo de `speechSynthesis.speaking`. Vigilante de
   respaldo si no llegan.
4. **Margen antieco** configurable (350 ms por defecto) y limpieza total del VAD y del pre-roll antes de reabrir.
5. **Filtro de texto**: si lo reconocido coincide (≥60 %) con algo que la app acaba de decir (8 s), se descarta.
   Tres seguidos → pausa y aviso para bajar volumen o usar el modo manual.
6. Nunca se reproduce automáticamente dos veces la misma intervención.

## 5. Detección de final de frase

VAD propio (`src/lib/audio/vad.ts`): energía frente a un suelo de ruido calibrado y adaptativo, proporción de
energía en banda de voz (250–3500 Hz), tasa de cruces por cero, persistencia de inicio (3 de 5 tramas) y
duración mínima vocalizada (160 ms) — un golpe, un soplido o una tos corta no generan peticiones; "Yes" o "Sí"
sí pasan. Perfiles: Rápido 500 ms, Equilibrado 800 ms (defecto), Pausado 1300 ms, con ajuste fino. Con
*Ahorro de cuota* desactivado, si la transcripción anticipada indica frase incompleta ("quería saber…", termina en "si", "que", "and", "to"…) se
prorroga la espera (hasta 2 × 700 ms en Equilibrado). Intervenciones largas se segmentan en una pausa tras
22 s (corte duro a 30 s).

## 6. Supervisor y recuperación

Tiempo máximo por estado, micrófono perdido, AudioContext suspendido/interrumpido (llamadas), pérdida de red,
regreso desde segundo plano, autopausa por inactividad. Reintento único con espera progresiva solo en errores
reintentables; nunca se reintenta una reproducción. Más de 3 recuperaciones en 60 s → error con acceso directo
al modo manual. Si falla la voz, la traducción queda en pantalla.

## 7. Limitaciones conocidas y puntos no verificados

- **No probado todavía en un iPhone 13 Pro real ni contra Groq con una clave real** (no se ha usado ninguna
  clave durante el desarrollo). Lo verificado: pruebas automáticas, compilación y tipos en GitHub Actions.
- Groq documenta el modo estricto para gpt-oss-20b, pero hay reportes públicos de errores 400
  `json_validate_failed` ocasionales; por eso se aprovecha `failed_generation` y, si no sirve, se informa
  «No he entendido la última frase».
- La página de Groq no documenta el campo `language` en `verbose_json`; en la práctica Groq lo devuelve
  («spanish», «english»). Si faltara, el idioma lo decide el traductor a partir del texto.
- iOS no permite escuchar con la pantalla bloqueada o en segundo plano: la app se pausa y pide un toque al volver.
- Modo «Más volumen» (siempre activo desde la v3 de ajustes): suelta el micrófono mientras habla para que iOS
  no use el modo llamada. Reabrir el micrófono tras cada traducción tarda unas décimas: el interlocutor debe
  esperar a que la app muestre «Escuchando».
- Los cambios del AudioContext mientras habla la voz ya no la cortan (antes un «interrupted» de iOS la detenía).
- El límite diario del servidor es por instancia; el tope real lo pone Groq (429), sin coste en el plan Free.
