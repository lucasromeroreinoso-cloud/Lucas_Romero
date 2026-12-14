import type { QuotaInfo } from "../shared/types";

/**
 * Único proveedor externo del servidor: Groq (plan gratuito).
 * No hay ningún otro proveedor ni respaldo: si Groq rechaza una petición (por ejemplo, por
 * cuota agotada → HTTP 429), la app lo comunica y no llama a ningún otro servicio.
 */
export const GROQ_ORIGIN = "https://api.groq.com";
export const GROQ_BASE = `${GROQ_ORIGIN}/openai/v1`;

export const GROQ_ENDPOINTS = {
  transcriptions: `${GROQ_BASE}/audio/transcriptions`,
  chat: `${GROQ_BASE}/chat/completions`,
  models: `${GROQ_BASE}/models`,
} as const;

/** Reconocimiento de voz: Whisper Large V3 en Groq (más preciso con acentos que Turbo). */
export const STT_MODEL = "whisper-large-v3";
/** Respaldo, también gratuito y en Groq, solo si la cuenta no tiene acceso a Large V3. */
export const STT_FALLBACK_MODEL = "whisper-large-v3-turbo";
/** Traducción: GPT-OSS 20B alojado en Groq. */
export const TRANSLATE_MODEL = "openai/gpt-oss-20b";

/** Garantía adicional: el servidor solo puede hacer peticiones a api.groq.com por HTTPS. */
export function assertGroqUrl(url: string): void {
  const u = new URL(url);
  if (u.protocol !== "https:" || u.origin !== GROQ_ORIGIN) {
    throw new Error(`Destino no permitido: ${u.origin}`);
  }
}


/** Lee las cabeceras de límite que Groq incluye en cada respuesta. null si no vienen. */
export function readQuota(h: Headers): QuotaInfo | null {
  const remaining = Number(h.get("x-ratelimit-remaining-requests"));
  const limit = Number(h.get("x-ratelimit-limit-requests"));
  if (!h.has("x-ratelimit-remaining-requests") || !Number.isFinite(remaining) || remaining < 0) return null;
  return { remaining: Math.floor(remaining), limit: Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0 };
}

/**
 * Segundos de espera que indica Groq en un 429: cabecera retry-after o, si no viene,
 * el texto «Please try again in 1m26.4s» del mensaje de error.
 */
export function retryAfterSeconds(h: Headers | null, detail: string): number | null {
  const header = h?.get("retry-after");
  if (header && Number.isFinite(Number(header))) return Math.max(1, Math.ceil(Number(header)));
  const m = /try again in\s+(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:([\d.]+)s)?/i.exec(detail);
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  const secs = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return secs > 0 ? Math.ceil(secs) : null;
}

/** true si el 429 de Groq se debe a la cuota diaria (y no a un límite por minuto). */
export function isDailyLimit(detail: string): boolean {
  return /per day|\(RPD\)|\(TPD\)|\(ASD\)/i.test(detail);
}

/** «1 h 5 min», «3 min», «40 s». */
export function formatWait(sec: number): string {
  if (sec >= 3600) {
    const h = Math.floor(sec / 3600);
    const m = Math.round((sec % 3600) / 60);
    return m ? `${h} h ${m} min` : `${h} h`;
  }
  if (sec >= 60) return `${Math.ceil(sec / 60)} min`;
  return `${sec} s`;
}

/** ¿Groq indica que el modelo no existe o no está disponible para esta clave? */
export function isModelUnavailable(status: number, detail: string): boolean {
  if (status === 404) return true;
  return status === 400 && /model_not_found|model_decommissioned|decommissioned|does not exist|do not have access/i.test(detail);
}

/** Idioma de Whisper (nombre o código) → "es" | "en" | null. */
export function whisperLang(raw: unknown): "es" | "en" | null {
  const l = String(raw ?? "").toLowerCase().trim();
  if (l === "spanish" || l === "es" || l === "castilian") return "es";
  if (l === "english" || l === "en") return "en";
  return null;
}

/**
 * Whisper a veces confunde el español con acento (andaluz, gallego, catalán, canario…) con otra lengua
 * románica, y algunos acentos británicos con otra lengua. La conversación solo es ES⇄EN, así que si
 * detecta otra lengua se vuelve a transcribir forzando la más probable de las dos.
 */
const ROMANCE = /^(portuguese|pt|galician|gl|catalan|ca|valencian|italian|it|french|fr|romanian|ro|moldavian|occitan|oc|latin|la|basque|eu|asturian|ast|haitian creole|ht)$/;
export function retryLangFor(raw: unknown): "es" | "en" | null {
  const l = String(raw ?? "").toLowerCase().trim();
  if (!l || whisperLang(l)) return null;
  return ROMANCE.test(l) ? "es" : "en";
}
