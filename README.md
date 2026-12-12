# TalkBridge 1.0

Intérprete de voz bidireccional **español (España) ⇄ inglés británico** para usar en el iPhone desde Safari,
sin App Store. Pulsas *Iniciar conversación* una vez y el teléfono escucha, detecta quién habla y en qué
idioma, traduce y lo dice en voz alta, y vuelve a escuchar solo.

- Modo **automático** (por defecto) y modo **manual** con dos botones grandes (pulsar/pulsar o mantener pulsado,
  con revisión opcional del texto antes de reproducir).
- **Cara a cara**: pantalla partida, la mitad superior girada para tu interlocutor.
- Corrección de idioma con un toque, sin volver a grabar. Repetir traducción. Interrumpir y volver a escuchar.
- Sistema antieco de varias capas, supervisor de errores, métricas reales (mediana y p95) y pruebas de
  micrófono/altavoz en *Ajustes*.

Arquitectura y auditoría técnica: [`docs/ARQUITECTURA.md`](docs/ARQUITECTURA.md) ·
Lista de pruebas en el iPhone: [`docs/PRUEBAS.md`](docs/PRUEBAS.md)

---

## Puesta en marcha desde el iPhone (sin ordenador)

1. **Código en GitHub**: lo sube Claude a tu repositorio privado `talkbridge`.
2. **Clave de OpenAI**: en Safari abre <https://platform.openai.com/api-keys> → *Create new secret key* → copia la
   clave (empieza por `sk-`). Recomendado: fija un límite de gasto en
   <https://platform.openai.com/settings/organization/limits>.
3. **Vercel (gratis, plan Hobby)**: <https://vercel.com/signup> → *Continue with GitHub*. Luego
   <https://vercel.com/new> → en la lista elige **talkbridge** → *Import* (si no aparece: *Adjust GitHub App
   Permissions* → selecciona `talkbridge` → *Save*).
4. En *Environment Variables* añade dos variables y pulsa **Deploy**:
   - `OPENAI_API_KEY` = la clave del paso 2
   - `APP_ACCESS_CODE` = un código inventado de al menos 8 caracteres (te lo pedirá la app una vez)
5. Al terminar, toca el dominio (`https://talkbridge-….vercel.app`), *Compartir* → **Añadir a pantalla de
   inicio**, abre el icono, escribe el código y haz la **Comprobación inicial**.

Opcional: *Settings → Functions → Function Region → London (lhr1)* para menos latencia en Inglaterra.

La voz neural de OpenAI (de pago) está **desactivada**. Solo se activa si añades la variable
`ENABLE_NEURAL_TTS=true` en Vercel.

## Uso diario

- Coloca el teléfono entre los dos, con el altavoz hacia el interlocutor.
- Pulsa **Iniciar conversación** una vez. Hablad por turnos con normalidad; no hace falta alternar idiomas.
- Mientras la app habla no escucha (así no se traduce a sí misma). El indicador cambia a *Escuchando* en
  cuanto termina.
- Si alguien empieza demasiado pronto o hay mucho ruido, cambia a **Manual** y usa los botones grandes.
- Si una frase sale en el idioma equivocado, toca **Era inglés / Era español** en su tarjeta: se vuelve a
  traducir sin repetirla.
- Toca el orbe o *Interrumpir* para cortar una traducción.

## Coste

Solo se envía a OpenAI el audio de cada intervención (los silencios no se envían ni se pagan) y su texto para
traducir. Precios oficiales consultados el 12/12/2026: `gpt-transcribe` 0,0045 $/min de audio; `gpt-6-luna`
0,10 $ / 0,50 $ por millón de tokens de entrada/salida. Estimación para **1 hora de conversación intensa**
(30–45 min de voz enviada, ~150 intervenciones): reconocimiento 0,14–0,20 $ + traducción ≈ 0,02 $ →
**≈ 0,15–0,25 $ por hora**. La voz del iPhone y Vercel Hobby son gratuitos. En *Ajustes → Diagnóstico* verás los
minutos de audio enviados.

## Desarrollo local

```bash
npm install
cp .env.example .env.local   # rellena OPENAI_API_KEY y APP_ACCESS_CODE
npm run dev                  # http://localhost:3000 (localhost cuenta como seguro para el micrófono)
npm test                     # pruebas de VAD, máquina de estados, WAV y filtros de texto
npm run typecheck
```

Para probar en el iPhone durante el desarrollo hace falta HTTPS (por ejemplo, un despliegue de *preview* en Vercel).

## Seguridad y privacidad

- La clave de OpenAI solo existe en el servidor de Vercel. El iPhone solo guarda tu código de acceso.
- Todas las rutas `/api/*` exigen el código (comparación en tiempo constante) y tienen límites por minuto y por día.
- No hay base de datos ni cuentas. El historial vive solo en la memoria de la pantalla y se borra al cerrar.
  Las métricas guardan solo tiempos y contadores, nunca texto ni audio.
- A OpenAI se envía `store: false` en las traducciones.

## Estructura

```
src/app/api/{transcribe,translate,tts,health}   backend seguro (Vercel Functions)
src/lib/audio/   vad.ts (VAD + segmentación) · engine.ts (micrófono/AudioContext) · tts.ts (voz) · wav.ts
src/lib/core/    controller.ts (orquestación) · machine.ts (estados) · metrics.ts · text.ts · settings.ts · api.ts
src/components/  interfaz
public/worklets/ capture-processor.js (AudioWorklet: 48 kHz → 16 kHz, tramas de 20 ms)
tests/           pruebas automáticas (node --test vía tsx)
```
