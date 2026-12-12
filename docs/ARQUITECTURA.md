# TalkBridge — Auditoría técnica y arquitectura

Revisión hecha el 12/12/2026 con la documentación oficial de OpenAI (developers.openai.com: guías de
*Realtime transcription*, *Live translation*, *Speech to text*, *Text to speech*, referencia de la API,
página de modelos y de precios). Lo que no aparecía en la documentación se indica como **no verificado**.

## 1. Alternativas evaluadas

| Opción | Lo que dice la documentación | Encaje con TalkBridge |
|---|---|---|
| **gpt-realtime-translate** (WebRTC/WebSocket, `/v1/realtime/translations`) | Traducción de voz en streaming. **Una sesión por dirección y por idioma de destino**; no documenta detección automática del idioma de origen. $0,034/min. | Para ES⇄EN haría falta mantener dos sesiones simultáneas con el mismo micrófono y decidir cuál reproducir. Sin turnos, sin texto intermedio para corregir, cobra por minuto aunque haya silencio. Descartada para la v1. |
| **gpt-realtime-2.1 / -mini** (voz a voz) | Modelo conversacional de asistente; la propia guía dice que no es un modelo de traducción. | Riesgo de que conteste en lugar de traducir (el error que el requisito 11 prohíbe). Descartada. |
| **gpt-live-transcribe** (Realtime, streaming) | Transcripción parcial mientras se habla. $0,017/min. La guía indica que **no admite `server_vad` ni `semantic_vad`**: hay que detectar el final en el cliente y enviar audio continuamente. | Da parciales, pero no devuelve el idioma detectado y obliga a una conexión persistente que se paga también en silencio. |
| **gpt-transcribe** (`POST /v1/audio/transcriptions`) | Modelo recomendado para audio grabado. Acepta `languages` (lista de idiomas esperados) y `keywords`, y **devuelve `languages` con el idioma detectado** (lista vacía si no es fiable). | Elegida. Señal real de idioma del proveedor, una petición por intervención, nada de coste en silencio, compatible con funciones serverless de Vercel. 0,0045 $/min (ficha del modelo). |
| `gpt-4o-transcribe`, `whisper-1`… | Obsoletos: cierre anunciado el 26/02/2027. | No se usan. |
| **gpt-6-luna** (Responses API) | Modelo "más eficiente" para tareas de alto volumen. Razonamiento configurable desde `none`. $0,10 / $0,50 por millón de tokens. | Elegido para traducir: rápido, barato, con salida JSON estructurada. Alternativo configurable: `gpt-6.1-terra`. |
| Voz nativa del iPhone (`speechSynthesis`) | API del navegador; voces es-ES y en-GB del sistema. | **Voz por defecto**: latencia casi nula, gratis, sin red. |
| **gpt-4o-mini-tts** (`/v1/audio/speech`) | 13 voces (recomienda `marin`/`cedar`), formato `pcm` 24 kHz en streaming. **Obsoleto: cierre el 06/01/2027.** | De pago: desactivado por defecto; solo se habilita con `ENABLE_NEURAL_TTS=true`. |
| Reconocimiento de voz de Safari (`webkitSpeechRecognition`) | Un único idioma por sesión; no identifica el idioma. | No cumple la detección bidireccional (requisito 06). Descartado. |
| WebRTC | Ideal para sesiones Realtime. | No necesario con la arquitectura elegida (HTTP por intervención). |
| Web Audio + **AudioWorklet** | Disponible en Safari iOS; se comprueba en tiempo de ejecución. | Usado para captura, remuestreo a 16 kHz y VAD. |

## 2. Arquitectura elegida

```
iPhone (Safari / PWA)                                   Vercel (Next.js)              OpenAI
┌──────────────────────────────────────────────┐
│ Micrófono (eco/ruido/ganancia del sistema)    │
│  → AudioWorklet 48→16 kHz, tramas 20 ms       │
│  → VAD multi-señal + pre-roll 340 ms          │
│  → pausa ≥55 % del umbral: WAV ───────────────┼──► /api/transcribe ─────► gpt-transcribe
│     (transcripción anticipada)                │      (código acceso,        (languages: es,en)
│  → umbral alcanzado: ¿frase incompleta?       │       límites)
│     sí → prórroga · no → cerrar turno         │
│  → texto + idioma ────────────────────────────┼──► /api/translate ──────► gpt-6-luna (JSON)
│  → voz iPhone (o /api/tts en streaming) ──────┼──► /api/tts ────────────► gpt-4o-mini-tts
│  → fin real del audio → margen antieco        │
│  → limpieza del VAD → escuchar                │
└──────────────────────────────────────────────┘
```

**Por qué así:** cumple todos los P0 con la menor cantidad de piezas, funciona en las funciones serverless de
Vercel (sin conexiones persistentes ni credenciales temporales), el silencio no cuesta nada y cada fase tiene
eventos y tiempos medibles.

**Latencia:** la transcripción se lanza de forma especulativa en cuanto el hablante hace una pausa (≈440 ms en
*Equilibrado*); si no vuelve a hablar, ese resultado se reutiliza y el reconocimiento ya está hecho o casi
cuando se confirma el final de frase. Si vuelve a hablar, la petición se cancela. En las pruebas con servidor
simulado (350 ms de reconocimiento, 300 ms de traducción) el primer audio llegó a ~0,43 s del cierre del turno
y ~1,2 s del final de la voz. Con la red real hay que medirlo en el iPhone (panel *Diagnóstico*); no es un
resultado garantizado.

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
3. Fin de reproducción por **eventos reales**: `onend` + sondeo de `speechSynthesis.speaking` (voz nativa) o
   `ended` de cada `AudioBufferSourceNode` (neural). Vigilantes de respaldo si no llegan.
4. **Margen antieco** configurable (350 ms por defecto) y limpieza total del VAD y del pre-roll antes de reabrir.
5. **Filtro de texto**: si lo reconocido coincide (≥60 %) con algo que la app acaba de decir (8 s), se descarta.
   Tres seguidos → pausa y aviso para bajar volumen o usar el modo manual.
6. Nunca se reproduce automáticamente dos veces la misma intervención.

## 5. Detección de final de frase

VAD propio (`src/lib/audio/vad.ts`): energía frente a un suelo de ruido calibrado y adaptativo, proporción de
energía en banda de voz (250–3500 Hz), tasa de cruces por cero, persistencia de inicio (3 de 5 tramas) y
duración mínima vocalizada (160 ms) — un golpe, un soplido o una tos corta no generan peticiones; "Yes" o "Sí"
sí pasan. Perfiles: Rápido 500 ms, Equilibrado 800 ms (defecto), Pausado 1300 ms, con ajuste fino. Si la
transcripción anticipada indica frase incompleta ("quería saber…", termina en "si", "que", "and", "to"…) se
prorroga la espera (hasta 2 × 700 ms en Equilibrado). Intervenciones largas se segmentan en una pausa tras
22 s (corte duro a 30 s).

## 6. Supervisor y recuperación

Tiempo máximo por estado, micrófono perdido, AudioContext suspendido/interrumpido (llamadas), pérdida de red,
regreso desde segundo plano, autopausa por inactividad. Reintento único con espera progresiva solo en errores
reintentables; nunca se reintenta una reproducción. Más de 3 recuperaciones en 60 s → error con acceso directo
al modo manual. Si falla la voz, la traducción queda en pantalla.

## 7. Limitaciones conocidas y puntos no verificados

- **No probado todavía en un iPhone 13 Pro real.** Se ha probado de extremo a extremo en Chrome con micrófono
  simulado y servidor simulado (ver `docs/PRUEBAS.md`). El comportamiento del altavoz con el micrófono activo
  en iOS (volumen más bajo) debe comprobarse en el dispositivo; hay ajustes para corregirlo.
- Formato de idiomas **resuelto**: el SDK oficial de OpenAI (openai-node, `addFormValue`) envía los arrays
  multipart como `clave[]`; la app envía `languages[]` y `keywords[]` igual. Se mantiene un reintento de
  seguridad sin esos campos si OpenAI devolviera 400.
- El prompt de transcripción solo se envía cuando el idioma es conocido (la documentación pide que coincida
  con el idioma del audio); en automático se usan `languages` + `keywords`.
- `/api/health?deep=1` comprueba en OpenAI que cada modelo existe para tu clave (GET /v1/models/{id}, sin coste).
- Voz neural (`gpt-4o-mini-tts`, de pago, cierre el 06/01/2027) **desactivada por defecto** en el servidor
  (`ENABLE_NEURAL_TTS`) y en la app. Si la voz del iPhone falla, la traducción queda escrita.
- Modo «Más volumen»: suelta el micrófono mientras habla para que iOS no use el modo llamada; la comprobación
  inicial lo activa sola si el usuario dice que se oye bajo.
- iOS no permite que una web siga escuchando con la pantalla bloqueada o en segundo plano: la app se pausa y
  pide un toque al volver. *Screen Wake Lock* mantiene la pantalla encendida cuando está disponible.
- No hay transcripción parcial palabra a palabra mientras se habla (solo en cada pausa).
- El límite diario del servidor es por instancia; el tope estricto es el límite de gasto de OpenAI.
- P2 no implementado en la v1: perfiles de conversación, frases sin conexión, idiomas adicionales,
  personalización visual. Sí incluido: vocabulario técnico (se envía como `keywords` y glosario).
- El documento de requisitos recibido estaba cortado en la sección 16 (paleta, "Turquesa #14…"); se ha
  usado #14B8A6 como turquesa.
