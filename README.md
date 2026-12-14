# TalkBridge Free · ES ⇄ EN (UK)

Intérprete de voz bidireccional **español (España) ⇄ inglés británico** para el iPhone desde Safari, de uso
personal y **gratuito**. Pulsas *Iniciar conversación* una vez y el teléfono escucha, detecta el idioma,
traduce y lo dice en voz alta con la **voz del propio iPhone**, y vuelve a escuchar solo.

- Modos **automático**, **manual** (dos botones grandes, pulsar/pulsar o mantener pulsado, con revisión
  opcional) y **cara a cara** (pantalla partida, la mitad superior girada para tu interlocutor).
- **Frases** (`/frases.html`): 56 frases bilingües de viaje y trabajo con la voz del iPhone. No usa ninguna API
  ni clave y, tras abrirla una vez con conexión, funciona sin cobertura.
- Corrección de idioma con un toque, repetir, interrumpir, antieco de varias capas y diagnóstico en *Ajustes*.

Arquitectura: [`docs/ARQUITECTURA.md`](docs/ARQUITECTURA.md) · Pruebas: [`docs/PRUEBAS.md`](docs/PRUEBAS.md)

## Qué servicios usa (y cuáles no)

| Función | Servicio | Coste |
|---|---|---|
| Voz → texto | Groq · `whisper-large-v3` (si la clave no lo tiene: `whisper-large-v3-turbo`) | Plan Free de Groq (sin tarjeta) |
| Traducción | Groq · `openai/gpt-oss-20b` (modelo abierto alojado en Groq) | Plan Free de Groq (sin tarjeta) |
| Voz de la traducción | `speechSynthesis` del iPhone | Gratis, sin red |
| Alojamiento | Vercel Hobby (`talkbridge-neon.vercel.app`) | Gratis |

**No** se llama a la API de OpenAI ni a ningún otro servicio de pago. El servidor solo puede conectarse a
`https://api.groq.com` (está comprobado en el código y en las pruebas). No hay voz neural ni proveedor de
respaldo.

## Qué pasa al agotar la cuota gratuita

Groq responde **HTTP 429** y no cobra nada: en el plan Free no hay tarjeta y, según Groq, superar el límite solo
devuelve ese error. La app entonces **se pausa**, te dice cuánto esperar y te ofrece **Abrir Frases**. Nunca
cambia a otro proveedor ni a otro modelo. En *Ajustes → Diagnóstico* ves cuántas peticiones quedan hoy según
Groq, y en la pantalla principal aparece un aviso cuando quedan pocas.

Límites del plan Free publicados por Groq (página *Rate limits*, consultada el 13/12/2026):
`whisper-large-v3` 20 peticiones/min y 2.000/día; `openai/gpt-oss-20b` 30 peticiones/min, 1.000/día y
8.000 tokens/min. **Atención:** varias webs de terceros dicen que Groq avisó por correo de que **desde el
14/12/2026** el plan Free baja a **10 peticiones/min y 100/día por modelo**; la página oficial aún no lo refleja.
Si es así, cada frase traducida gasta 1 petición de cada modelo, y te quedarían unas 100 frases al día. Para
estirar la cuota, la opción **Ahorro de cuota gratuita** (activada por defecto) evita la transcripción
anticipada. Comprueba tus límites reales en <https://console.groq.com/settings/limits>.

## Puesta en marcha (solo falta la clave de Groq)

1. En Safari abre <https://console.groq.com/keys>, entra con tu cuenta (plan **Free**; no añadas tarjeta ni
   cambies de plan) → *Create API Key* → copia la clave (empieza por `gsk_`).
2. En Vercel abre el proyecto **talkbridge** → *Settings → Environment Variables*:
   - Añade `GROQ_API_KEY` = la clave del paso 1, marcada como **Sensitive** y para **Production**.
   - Conserva `APP_ACCESS_CODE` tal como está (es el código que ya usas en la app; mínimo 8 caracteres).
   - Si existe `OPENAI_API_KEY`, bórrala; esta versión no la usa. (Opcional: revócala en OpenAI si solo era para
     esto.) Si existe `ENABLE_NEURAL_TTS`, bórrala también.
3. *Deployments* → en el último despliegue, menú **⋯ → Redeploy** (las variables nuevas solo se aplican al volver
   a desplegar).
4. Abre <https://talkbridge-neon.vercel.app>, escribe tu código y haz la **Comprobación inicial**: el punto 1
   debe decir «Servidor y Groq correctos». Esa comprobación solo consulta el catálogo de modelos: no gasta cuota.

## Sonido en el iPhone

- Mientras habla la traducción, la app **suelta el micrófono** y pide a iOS la salida de reproducción. Con el
  micrófono abierto, Safari manda la voz al auricular (casi no se oye) o la corta. Esta opción («Más volumen»)
  queda activada para todos, también para quien la tenía desactivada.
- Si una frase no suena, la app lo reintenta una vez con la voz predeterminada del sistema y, si tampoco, muestra
  **Escuchar**: al tocarlo se reproduce dentro de tu toque, que es lo que iOS necesita para desbloquear la voz.
- Revisa: volumen al máximo, sin auriculares Bluetooth conectados sin querer y el interruptor de silencio.

## Uso diario

- Coloca el teléfono entre los dos, con el altavoz hacia tu interlocutor. Sube el volumen al máximo.
- Pulsa **Iniciar conversación** una vez y hablad por turnos. Mientras la app habla no escucha.
- Mucho ruido o gente que se pisa: cambia a **Manual** y usa los botones grandes.
- Idioma equivocado: toca **Era inglés / Era español** en la tarjeta (re-traduce sin repetir la frase). Si Whisper
  confunde tu español con portugués, gallego, catalán o italiano, la app lo vuelve a transcribir como español.
- Habla con naturalidad: el perfil Equilibrado espera ~1 s de silencio antes de cortar. Si te corta a mitad de
  frase, usa *Pausado* en Ajustes; para un entorno muy ruidoso, el modo **Manual**.
- Sin cobertura o sin cuota: botón **Frases** arriba a la derecha.
- Avisa a tu interlocutor de que usas un traductor y no dictes datos confidenciales: el audio y el texto de cada
  frase se envían a Groq.

## Desarrollo

```bash
npm install
cp .env.example .env.local   # rellena GROQ_API_KEY y APP_ACCESS_CODE
npm run dev                  # http://localhost:3000
npm test                     # pruebas automáticas
npm run build                # compilación de producción
npm run typecheck            # comprobación estricta de tipos
```

GitHub Actions ejecuta `npm test`, `npm run build` y `npm run typecheck` en cada push.

## Seguridad y privacidad

- La clave de Groq solo existe en Vercel. El iPhone solo guarda tu código de acceso.
- Todas las rutas `/api/*` exigen el código (comparación en tiempo constante) y tienen límites por minuto y día.
- No hay base de datos ni cuentas. El historial vive solo en la pantalla y se borra al cerrar. Las métricas
  guardan solo tiempos y contadores, nunca texto ni audio.

## Estructura

```
src/app/api/{transcribe,translate,health}   backend (Vercel Functions) → solo api.groq.com
src/lib/server/  groq.ts (modelos, endpoints, cuota) · guard.ts (acceso y errores) · prompts.ts · interpret.ts
src/lib/audio/   vad.ts · engine.ts (micrófono/AudioContext) · tts.ts (voz del iPhone) · wav.ts
src/lib/core/    controller.ts · machine.ts · metrics.ts · text.ts · settings.ts · api.ts
src/components/  interfaz
public/          frases.html (56 frases) · sw-frases.js (copia sin conexión) · worklets/capture-processor.js
tests/           pruebas automáticas (node --test vía tsx)
```
