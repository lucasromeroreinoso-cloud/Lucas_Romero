import { guard, getApiKey, fetchWithTimeout } from "@/lib/server/guard";
import { GROQ_ENDPOINTS, STT_MODEL, STT_FALLBACK_MODEL, TRANSLATE_MODEL } from "@/lib/server/groq";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

interface ModelCheck {
  role: string;
  id: string;
  ok: boolean | null;
  detail: string;
}

/**
 * Comprueba código de acceso y configuración.
 * Con ?deep=1 consulta además el catálogo de modelos de Groq (GET /openai/v1/models) para confirmar
 * que los dos modelos están disponibles para tu clave. Es una consulta de catálogo: no genera
 * tokens ni transcribe audio.
 */
export async function GET(req: Request): Promise<Response> {
  const denied = guard(req);
  if (denied) return denied;

  const models: { role: string; id: string }[] = [
    { role: "Reconocimiento de voz", id: STT_MODEL },
    { role: "Traducción", id: TRANSLATE_MODEL },
  ];
  const deep = new URL(req.url).searchParams.get("deep") === "1";
  let available: Set<string> | undefined;
  let error = "";
  if (deep) {
    try {
      const r = await fetchWithTimeout(
        GROQ_ENDPOINTS.models,
        { headers: { Authorization: `Bearer ${getApiKey()}` }, cache: "no-store" },
        8000,
        req.signal,
      );
      if (r.ok) {
        const list = (await r.json()) as { data?: { id?: unknown }[] };
        available = new Set((list.data ?? []).map((m) => String(m.id)));
      } else {
        error = r.status === 401 ? "Clave de Groq no válida" : r.status === 429 ? "Límite temporal de Groq" : `Groq HTTP ${r.status}`;
      }
    } catch {
      error = "Sin respuesta de Groq";
    }
  }
  const checks: ModelCheck[] = models.map((m) => {
    if (!deep) return { ...m, ok: null, detail: "" };
    if (available?.has(m.id)) return { ...m, ok: true, detail: "disponible" };
    // Si la clave no tiene Whisper Large V3 pero sí Turbo, la app usa Turbo (también gratis en Groq).
    if (m.id === STT_MODEL && available?.has(STT_FALLBACK_MODEL)) {
      return { ...m, id: STT_FALLBACK_MODEL, ok: true, detail: "disponible (respaldo de Large V3)" };
    }
    return { ...m, ok: false, detail: error || "Modelo no disponible" };
  });

  return Response.json(
    {
      ok: checks.every((c) => c.ok !== false),
      models: checks,
      provider: "groq",
      region: process.env.VERCEL_REGION ?? null,
      serverTime: Date.now(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
