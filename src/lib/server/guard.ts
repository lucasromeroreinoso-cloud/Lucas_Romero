import { timingSafeEqual, createHash } from "node:crypto";
import type { ApiErrorBody } from "../shared/types";

/**
 * Protección del backend:
 *  - La clave de OpenAI solo se lee aquí (servidor). Nunca se envía al navegador.
 *  - Cada petición debe traer el código de acceso (cabecera x-tb-access).
 *  - Límite diario por instancia + límite de ráfaga por minuto (protección básica de consumo).
 *    Nota honesta: en Vercel cada instancia lleva su propio contador; para un tope estricto
 *    configura además un límite de gasto en el panel de OpenAI (Project → Limits).
 */

export function jsonError(status: number, error: string, message: string, retryable = false): Response {
  const body: ApiErrorBody = { error, message, retryable };
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function sha(s: string): Buffer {
  return createHash("sha256").update(s, "utf8").digest();
}

function codeMatches(given: string, expected: string): boolean {
  // Comparación en tiempo constante sobre hashes de igual longitud.
  return timingSafeEqual(sha(given), sha(expected));
}

const counters = {
  day: "",
  total: 0,
  minuteWindowStart: 0,
  minuteCount: 0,
};

const BURST_PER_MINUTE = 60;

export function getApiKey(): string | null {
  const k = process.env.OPENAI_API_KEY;
  return k && k.trim().length > 10 ? k.trim() : null;
}

/** Devuelve una Response de error si la petición no está autorizada, o null si puede continuar. */
export function guard(req: Request): Response | null {
  const expected = process.env.APP_ACCESS_CODE?.trim();
  if (!expected || expected.length < 8) {
    return jsonError(503, "server_not_configured", "Falta configurar APP_ACCESS_CODE en el servidor (mínimo 8 caracteres).");
  }
  if (!getApiKey()) {
    return jsonError(503, "server_not_configured", "Falta configurar OPENAI_API_KEY en el servidor.");
  }
  const given = req.headers.get("x-tb-access") ?? "";
  if (!given || !codeMatches(given, expected)) {
    return jsonError(401, "unauthorized", "El código de acceso no es correcto.");
  }

  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  if (counters.day !== today) {
    counters.day = today;
    counters.total = 0;
  }
  if (now - counters.minuteWindowStart > 60_000) {
    counters.minuteWindowStart = now;
    counters.minuteCount = 0;
  }
  const dailyLimit = Number(process.env.DAILY_REQUEST_LIMIT ?? "3000") || 3000;
  if (counters.total >= dailyLimit) {
    return jsonError(429, "daily_limit", "Se ha alcanzado el límite diario de uso configurado.");
  }
  if (counters.minuteCount >= BURST_PER_MINUTE) {
    return jsonError(429, "burst_limit", "Demasiadas peticiones seguidas. Espera unos segundos.", true);
  }
  counters.total++;
  counters.minuteCount++;
  return null;
}

/** fetch con tiempo máximo. */
export async function fetchWithTimeout(url: string, init: RequestInit, ms: number, outer?: AbortSignal): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  // Si el iPhone cancela la petición (p. ej. transcripción anticipada descartada), se cancela también aquí.
  const onAbort = () => ctrl.abort();
  outer?.addEventListener("abort", onAbort);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
    outer?.removeEventListener("abort", onAbort);
  }
}

/** Traduce errores del proveedor a mensajes comprensibles. Nunca reenvía la clave ni detalles internos. */
export function providerError(status: number, detail: string): Response {
  console.error(`[provider] ${status} ${detail.slice(0, 300)}`);
  if (status === 401 || status === 403) {
    return jsonError(502, "provider_auth", "El servicio de traducción ha rechazado la clave del servidor.");
  }
  if (status === 429) {
    return jsonError(429, "provider_rate", "El servicio está saturado o sin saldo. Inténtalo de nuevo en unos segundos.", true);
  }
  if (status >= 500) {
    return jsonError(502, "provider_down", "El servicio de traducción no responde ahora mismo.", true);
  }
  return jsonError(502, "provider_error", "El servicio de traducción ha devuelto un error.", false);
}
