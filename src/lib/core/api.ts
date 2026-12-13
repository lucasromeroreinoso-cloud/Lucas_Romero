/** Cliente HTTP del navegador hacia el backend propio. Tiempos máximos y reintentos limitados. */
import type { ApiErrorBody, TranscribeResponse, TranslateRequest, TranslateResponse, Lang } from "../shared/types";

export class ApiError extends Error {
  constructor(
    public code: string,
    public userMessage: string,
    public retryable: boolean,
    public status: number,
  ) {
    super(code);
  }
}

let accessCode = "";
export function setAccessCode(c: string): void {
  accessCode = c;
}
export function authHeaders(): Record<string, string> {
  return accessCode ? { "x-tb-access": accessCode } : {};
}

function linkSignals(outer: AbortSignal | undefined, ms: number): { signal: AbortSignal; cleanup: () => void; timedOut: () => boolean } {
  const ctrl = new AbortController();
  let to = false;
  const t = setTimeout(() => {
    to = true;
    ctrl.abort();
  }, ms);
  const onAbort = () => ctrl.abort();
  outer?.addEventListener("abort", onAbort);
  if (outer?.aborted) ctrl.abort();
  return {
    signal: ctrl.signal,
    timedOut: () => to,
    cleanup: () => {
      clearTimeout(t);
      outer?.removeEventListener("abort", onAbort);
    },
  };
}

async function request<T>(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  const { signal: s, cleanup, timedOut } = linkSignals(signal, timeoutMs);
  try {
    const res = await fetch(url, { ...init, headers: { ...(init.headers ?? {}), ...authHeaders() }, signal: s });
    if (!res.ok) {
      let body: Partial<ApiErrorBody> = {};
      try {
        body = (await res.json()) as ApiErrorBody;
      } catch {
        /* ignorar */
      }
      throw new ApiError(
        body.error ?? `http_${res.status}`,
        body.message ?? "Se ha perdido la conexión.",
        body.retryable ?? res.status >= 500,
        res.status,
      );
    }
    return (await res.json()) as T;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (signal?.aborted) throw new ApiError("aborted", "", false, 0);
    if (timedOut()) throw new ApiError("timeout", "El servicio está tardando demasiado.", true, 0);
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    throw new ApiError("network", offline ? "No hay conexión a internet." : "Se ha perdido la conexión.", true, 0);
  } finally {
    cleanup();
  }
}

/** Reintento único con espera progresiva, solo para errores marcados como reintentables. */
async function withRetry<T>(fn: () => Promise<T>, signal: AbortSignal | undefined, onRetry: () => void, attempts = 2): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (!(e instanceof ApiError) || !e.retryable || signal?.aborted || i === attempts - 1) throw e;
      onRetry();
      await new Promise((r) => setTimeout(r, 400 * (i + 1)));
    }
  }
  throw lastErr;
}

export function transcribe(
  wav: ArrayBuffer,
  lang: Lang | "auto",
  keywords: string[],
  signal: AbortSignal | undefined,
  onRetry: () => void,
  allowRetry = true,
): Promise<TranscribeResponse> {
  return withRetry(
    () => {
      const fd = new FormData();
      fd.append("audio", new Blob([wav], { type: "audio/wav" }), "speech.wav");
      fd.append("lang", lang);
      fd.append("keywords", JSON.stringify(keywords));
      return request<TranscribeResponse>("/api/transcribe", { method: "POST", body: fd }, 12_000, signal);
    },
    signal,
    onRetry,
    allowRetry ? 2 : 1,
  );
}

export function translate(req: TranslateRequest, signal: AbortSignal | undefined, onRetry: () => void): Promise<TranslateResponse> {
  return withRetry(
    () =>
      request<TranslateResponse>(
        "/api/translate",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req) },
        10_000,
        signal,
      ),
    signal,
    onRetry,
  );
}

export interface HealthModel {
  role: string;
  id: string;
  ok: boolean | null;
  detail: string;
}
export interface Health {
  ok: boolean;
  models: HealthModel[];
  provider: string;
  region: string | null;
}

/** deep=true consulta el catálogo de modelos de Groq (no genera tokens ni transcribe audio). */
export function checkHealth(deep = false): Promise<Health> {
  return request<Health>(`/api/health${deep ? "?deep=1" : ""}`, { method: "GET" }, deep ? 15_000 : 8_000);
}

