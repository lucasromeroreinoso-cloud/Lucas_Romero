import { guard, getApiKey, fetchWithTimeout, jsonError, providerError } from "@/lib/server/guard";
import { ttsInstructions } from "@/lib/server/prompts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Voz neural opcional (respaldo de la voz nativa del iPhone).
 * Devuelve PCM crudo 24 kHz 16 bits mono en streaming: el cliente empieza a
 * reproducir antes de que termine la generación (menor latencia).
 */
export async function POST(req: Request): Promise<Response> {
  const denied = guard(req);
  if (denied) return denied;
  // Servicio de pago: desactivado salvo autorización expresa (variable ENABLE_NEURAL_TTS=true en Vercel).
  if (process.env.ENABLE_NEURAL_TTS !== "true") {
    return jsonError(403, "neural_disabled", "La voz neural (de pago) está desactivada.");
  }

  let text = "";
  let lang: "es" | "en" = "en";
  let speed = 1;
  try {
    const b = (await req.json()) as { text?: unknown; lang?: unknown; speed?: unknown };
    text = typeof b.text === "string" ? b.text.trim().slice(0, 1500) : "";
    lang = b.lang === "es" ? "es" : "en";
    speed = typeof b.speed === "number" && b.speed >= 0.5 && b.speed <= 1.5 ? b.speed : 1;
  } catch {
    /* validado abajo */
  }
  if (!text) return jsonError(400, "bad_request", "No hay texto para leer.");

  const voice = lang === "en" ? process.env.OPENAI_TTS_VOICE_EN || "cedar" : process.env.OPENAI_TTS_VOICE_ES || "marin";
  try {
    const res = await fetchWithTimeout(
      "https://api.openai.com/v1/audio/speech",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${getApiKey()}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: process.env.OPENAI_TTS_MODEL || "gpt-4o-mini-tts",
          voice,
          input: text,
          instructions: ttsInstructions(lang, speed),
          response_format: "pcm",
        }),
      },
      20_000,
    );
    if (!res.ok || !res.body) return providerError(res.status, await res.text());
    return new Response(res.body, {
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Audio-Format": "pcm_s16le;rate=24000;channels=1",
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      return jsonError(504, "timeout", "La voz ha tardado demasiado.", true);
    }
    return jsonError(502, "network", "Se ha perdido la conexión con el servicio.", true);
  }
}
