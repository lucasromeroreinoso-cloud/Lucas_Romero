import { timingSafeEqual, createHash } from "node:crypto";
import type { ApiErrorBody } from "../shared/types";
import { assertGroqUrl, retryAfterSeconds, isDailyLimit, formatWait } from "./groq";

/**
 * Protección del backend:
 *  - La clave de Groq solo se lee aquí (servidor). Nunca se envía al navegador.
 *  - Cada petición debe traer el código de acceso (cabecera x-tb-access).
 *  - Límite diario por instancia + límite de ráfaga por minuto (protección básica de uso).
 *  - Coste: la app está pensada para el plan Free de Groq, que no pide tarjeta. Al agotar la
 *    cuota, Groq responde 429 y la app se detiene y lo avisa: no existe ningún proveedor de respaldo.
 */

export function jsonError(status: number, error: string, message: string, retryable = false, retryAfterSec?: number): Response {
  const body: ApiErrorBody = { error, message, retryable, ...(retryAfterSec ? { retryAfterSec } : {}) };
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
  const k = process.env.GROQ_API_KEY;
  return k && k.trim().length > 10 ? k.trim() : null;
}

/** Devuelve una Response de error si la petición no está autorizada, o null si puede continuar. */
export function guard(req: Request): Response | null {
  const expected = process.env.APP_ACCESS_CODE?.trim();
  if (!expected || expected.length < 8) {
    return jsonError(503, "server_not_configured", "Falta configurar APP_ACCESS_CODE en el servidor (mínimo 8 caracteres).");
  }
  if (!getApiKey()) {
    return jsonError(503, "server_not_configured", "Para conversación, configura GROQ_API_KEY en Vercel. Puedes abrir Frases sin clave.");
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
  assertGroqUrl(url);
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

/** Traduce errores de Groq a mensajes comprensibles. Nunca reenvía la clave ni detalles internos. */
export function providerError(status: number, detail: string, headers: Headers | null = null): Response {
  console.error("[Groq]", status, detail.slice(0, 240));
  if (status === 401 || status === 403) {
    return jsonError(502, "provider_auth", "Groq ha rechazado la clave del servidor. Revisa GROQ_API_KEY en Vercel.");
  }
  if (status === 429) {
    const wait = retryAfterSeconds(headers, detail);
    const when = wait ? ` Podrás seguir en unos ${formatWait(wait)}.` : "";
    if (isDailyLimit(detail)) {
      return jsonError(
        429,
        "provider_quota",
        `Se ha agotado la cuota gratuita de hoy en Groq.${when} Mientras tanto usa Frases. No se activa ningún servicio de pago.`,
        false,
        wait ?? undefined,
      );
    }
    return jsonError(
      429,
      "provider_rate",
      `Límite por minuto del plan gratuito de Groq.${wait ? ` Espera ${formatWait(wait)}.` : " Espera un momento."} No se activa ningún servicio de pago.`,
      false,
      wait ?? undefined,
    );
  }
  if (status === 413) {
    return jsonError(413, "too_long", "La intervención es demasiado larga.");
  }
  if (status >= 500) {
    return jsonError(502, "provider_down", "Groq no responde ahora mismo. Inténtalo de nuevo.", true);
  }
  return jsonError(502, "provider_error", "Groq ha devuelto un error.", false);
}
