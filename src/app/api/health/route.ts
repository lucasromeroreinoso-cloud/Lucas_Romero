import { guard, getApiKey, fetchWithTimeout } from "@/lib/server/guard";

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
 * Con ?deep=1 verifica además que cada modelo existe y está disponible para tu clave,
 * usando GET /v1/models/{id}: es una consulta de catálogo SIN coste (no genera tokens ni audio).
 */
export async function GET(req: Request): Promise<Response> {
  const denied = guard(req);
  if (denied) return denied;

  const neuralEnabled = process.env.ENABLE_NEURAL_TTS === "true";
  const models: { role: string; id: string }[] = [
    { role: "Reconocimiento de voz", id: process.env.OPENAI_TRANSCRIBE_MODEL || "gpt-transcribe" },
    { role: "Traducción", id: process.env.OPENAI_TRANSLATE_MODEL || "gpt-6-luna" },
  ];
  if (neuralEnabled) models.push({ role: "Voz neural", id: process.env.OPENAI_TTS_MODEL || "gpt-4o-mini-tts" });

  const deep = new URL(req.url).searchParams.get("deep") === "1";
  const checks: ModelCheck[] = await Promise.all(
    models.map(async (m): Promise<ModelCheck> => {
      if (!deep) return { ...m, ok: null, detail: "" };
      try {
        const r = await fetchWithTimeout(
          `https://api.openai.com/v1/models/${encodeURIComponent(m.id)}`,
          { headers: { Authorization: `Bearer ${getApiKey()}` } },
          8_000,
        );
        if (r.ok) return { ...m, ok: true, detail: "disponible" };
        if (r.status === 401) return { ...m, ok: false, detail: "la clave de OpenAI no es válida" };
        if (r.status === 404) return { ...m, ok: false, detail: "modelo no disponible para esta clave" };
        if (r.status === 429) return { ...m, ok: false, detail: "cuenta sin saldo o límite alcanzado" };
        return { ...m, ok: false, detail: `error ${r.status}` };
      } catch {
        return { ...m, ok: false, detail: "sin respuesta de OpenAI" };
      }
    }),
  );

  return Response.json(
    {
      ok: checks.every((c) => c.ok !== false),
      models: checks,
      neuralTts: neuralEnabled,
      region: process.env.VERCEL_REGION ?? null,
      serverTime: Date.now(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
