import { guard, getApiKey, fetchWithTimeout, jsonError, providerError } from "@/lib/server/guard";
import { transcribePrompt, DEFAULT_KEYWORDS } from "@/lib/server/prompts";
import type { TranscribeResponse } from "@/lib/shared/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_BYTES = 2_500_000; // ~75 s de WAV 16 kHz mono; la app corta antes (30 s).
const OPENAI_URL = "https://api.openai.com/v1/audio/transcriptions";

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

async function callOpenAI(
  audio: Blob,
  langs: string[],
  keywords: string[],
  variant: "plural" | "singular" | "bare",
  signal: AbortSignal,
): Promise<Response> {
  const fd = new FormData();
  fd.append("file", audio, "speech.wav");
  fd.append("model", process.env.OPENAI_TRANSCRIBE_MODEL || "gpt-transcribe");
  fd.append("response_format", "json");
  // La documentación indica que el prompt debe estar en el idioma del audio: solo se envía
  // cuando el idioma es conocido (modo manual / corrección). En automático no se sesga.
  const prompt = langs.length === 1 && langs[0] ? transcribePrompt(langs[0]) : "";
  if (prompt) fd.append("prompt", prompt);
  if (variant === "plural") {
    // gpt-transcribe: "languages" y "keywords" son arrays. El SDK oficial de OpenAI (openai-node,
    // addFormValue) serializa los arrays multipart como clave + "[]": mismo formato aquí.
    for (const l of langs) fd.append("languages[]", l);
    for (const k of keywords) fd.append("keywords[]", k);
  } else if (variant === "singular" && langs.length === 1 && langs[0]) {
    // Compatibilidad con modelos que solo aceptan "language".
    fd.append("language", langs[0]);
  }
  return fetchWithTimeout(
    OPENAI_URL,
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
    let res = await callOpenAI(audio, langs, keywords, "plural", req.signal);
    if (res.status === 400) {
      // Si el proveedor rechaza el formato de los campos de idioma/vocabulario,
      // reintentamos una sola vez con el campo clásico (sin coste duplicado: la 1.ª fue rechazada).
      const detail = await res.text();
      console.warn("[transcribe] 400 con languages[]; reintento compatible:", detail.slice(0, 200));
      res = await callOpenAI(audio, langs, keywords, langs.length === 1 ? "singular" : "bare", req.signal);
    }
    if (!res.ok) return providerError(res.status, await res.text());

    const data = (await res.json()) as { text?: unknown; languages?: unknown };
    const text = typeof data.text === "string" ? data.text.trim() : "";
    const languages = Array.isArray(data.languages)
      ? data.languages
          .map((l) => (l && typeof l === "object" && "code" in l ? String((l as { code: unknown }).code) : ""))
          .map((c) => c.toLowerCase().slice(0, 2))
          .filter((c) => c.length === 2)
      : [];
    const body: TranscribeResponse = { text, languages, audioSeconds };
    return Response.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      return jsonError(504, "timeout", "El reconocimiento de voz ha tardado demasiado.", true);
    }
    console.error("[transcribe]", e);
    return jsonError(502, "network", "Se ha perdido la conexión con el servicio.", true);
  }
}
