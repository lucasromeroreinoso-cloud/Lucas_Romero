import { guard, getApiKey, fetchWithTimeout } from "@/lib/server/guard";
import { GROQ_ENDPOINTS, STT_MODEL, TRANSLATE_MODEL } from "@/lib/server/groq";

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
    const ok = deep ? !!available?.has(m.id) : null;
    return { ...m, ok, detail: !deep ? "" : ok ? "disponible" : error || "Modelo no disponible" };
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
