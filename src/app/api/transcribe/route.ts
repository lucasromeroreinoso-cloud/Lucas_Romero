import { guard, getApiKey, fetchWithTimeout, jsonError, providerError } from "@/lib/server/guard";
import { transcribePrompt, DEFAULT_KEYWORDS } from "@/lib/server/prompts";
import {
  GROQ_ENDPOINTS,
  STT_MODEL,
  STT_FALLBACK_MODEL,
  readQuota,
  isModelUnavailable,
  whisperLang,
  retryLangFor,
} from "@/lib/server/groq";
import type { TranscribeResponse } from "@/lib/shared/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_BYTES = 2_500_000; // ~75 s de WAV 16 kHz mono; la app corta antes (30 s). Groq Free admite 25 MB.

function wavSeconds(buf: ArrayBuffer): number {
  // WAV PCM generado por la app: cabecera de 44 bytes, 16 bits mono.
  if (buf.byteLength < 44) return 0;
  const v = new DataView(buf);
  const rate = v.getUint32(24, true) || 16000;
  const bytesPerSample = (v.getUint16(34, true) || 16) / 8;
  return Math.max(0, (buf.byteLength - 44) / (rate * bytesPerSample));
}

function sanitizeKeywords(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((k): k is string => typeof k === "string")
    .map((k) => k.replace(/[<>\r\n]/g, " ").trim())
    .filter((k) => k.length > 0 && k.length <= 60)
    .slice(0, 40);
}

/** Modelo en uso en esta instancia. Si la clave no tiene Large V3, se queda en Turbo (ambos gratis en Groq). */
let activeModel = STT_MODEL;

async function recognise(
  audio: Blob,
  langs: string[],
  keywords: string[],
  signal: AbortSignal,
  model: string,
): Promise<Response> {
  const fd = new FormData();
  fd.append("file", audio, "speech.wav");
  fd.append("model", model);
  fd.append("response_format", "verbose_json");
  fd.append("temperature", "0");
  // La documentación indica que el prompt debe estar en el idioma del audio: solo se envía
  // cuando el idioma es conocido (modo manual / corrección). En automático no se sesga.
  const prompt = langs.length === 1 && langs[0] ? transcribePrompt(langs[0]) : "";
  if (prompt && langs[0]) {
    // Groq admite hasta 224 tokens de prompt. Se mantiene corto: listas largas de palabras
    // hacen que Whisper las «oiga» donde no están.
    fd.append("prompt", (prompt + " " + keywords.join(", ")).slice(0, 220));
    fd.append("language", langs[0]);
  }
  return fetchWithTimeout(
    GROQ_ENDPOINTS.transcriptions,
    { method: "POST", headers: { Authorization: `Bearer ${getApiKey()}` }, body: fd },
    20_000,
    signal,
  );
}

export async function POST(req: Request): Promise<Response> {
  const denied = guard(req);
  if (denied) return denied;

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return jsonError(400, "bad_request", "No se ha recibido audio válido.");
  }
  const file = form.get("audio");
  if (!(file instanceof Blob) || file.size < 1000) {
    return jsonError(400, "no_audio", "No he entendido la última frase.");
  }
  if (file.size > MAX_BYTES) {
    return jsonError(413, "too_long", "La intervención es demasiado larga.");
  }
  const lang = String(form.get("lang") ?? "auto");
  const langs = lang === "es" ? ["es"] : lang === "en" ? ["en"] : ["es", "en"];
  let keywords: string[] = DEFAULT_KEYWORDS;
  try {
    const extra = sanitizeKeywords(JSON.parse(String(form.get("keywords") ?? "[]")));
    keywords = Array.from(new Set([...extra, ...DEFAULT_KEYWORDS])).slice(0, 40);
  } catch {
    /* sin vocabulario extra */
  }

  const buf = await file.arrayBuffer();
  const audio = new Blob([buf], { type: "audio/wav" });
  const audioSeconds = wavSeconds(buf);

  try {
    const call = async (l: string[]): Promise<Response> => {
      let r = await recognise(audio, l, keywords, req.signal, activeModel);
      if (!r.ok && activeModel !== STT_FALLBACK_MODEL) {
        const detail = await r.clone().text();
        if (isModelUnavailable(r.status, detail)) {
          console.warn("[transcribe]", activeModel, "no disponible; se usa", STT_FALLBACK_MODEL);
          activeModel = STT_FALLBACK_MODEL;
          r = await recognise(audio, l, keywords, req.signal, activeModel);
        }
      }
      return r;
    };

    const res = await call(langs);
    if (!res.ok) return providerError(res.status, await res.text(), res.headers);
    let data = (await res.json()) as { text?: unknown; language?: unknown };
    let quota = readQuota(res.headers);
    let detected = whisperLang(data.language);

    // Idioma detectado distinto de español/inglés: una única nueva transcripción forzando el idioma probable.
    const retry = langs.length > 1 ? retryLangFor(data.language) : null;
    if (retry) {
      const r2 = await call([retry]);
      if (r2.ok) {
        data = (await r2.json()) as { text?: unknown; language?: unknown };
        quota = readQuota(r2.headers) ?? quota;
        detected = retry;
      }
      // Si falla (p. ej. límite por minuto), se devuelve la primera transcripción sin idioma fiable.
    }

    const text = typeof data.text === "string" ? data.text.trim() : "";
    const languages = langs.length === 1 && langs[0] ? [langs[0]] : detected ? [detected] : [];
    const body: TranscribeResponse = { text, languages, audioSeconds, quota, model: activeModel };
    return Response.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      return jsonError(504, "timeout", "El reconocimiento de voz ha tardado demasiado.", true);
    }
    console.error("[transcribe]", e);
    return jsonError(502, "network", "Se ha perdido la conexión con el servicio.", true);
  }
}

