import { guard, getApiKey, fetchWithTimeout, jsonError, providerError } from "@/lib/server/guard";
import { INTERPRETER_INSTRUCTIONS, TRANSLATION_SCHEMA } from "@/lib/server/prompts";
import { GROQ_ENDPOINTS, TRANSLATE_MODEL, readQuota } from "@/lib/server/groq";
import { interpretOutput, failedGeneration } from "@/lib/server/interpret";
import type { TranslateRequest, TranslateResponse, Lang } from "@/lib/shared/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_TEXT = 2000;

function isLang(x: unknown): x is Lang {
  return x === "es" || x === "en";
}

function parseBody(raw: unknown): TranslateRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.text !== "string") return null;
  const text = r.text.trim().slice(0, MAX_TEXT);
  if (!text) return null;
  const sourceHint = isLang(r.sourceHint) ? r.sourceHint : "auto";
  const context = Array.isArray(r.context)
    ? r.context
        .filter((c): c is { lang: Lang; text: string } => !!c && typeof c === "object" && isLang((c as { lang?: unknown }).lang) && typeof (c as { text?: unknown }).text === "string")
        .slice(-3)
        .map((c) => ({ lang: c.lang, text: c.text.slice(0, 400) }))
    : [];
  const glossary = Array.isArray(r.glossary)
    ? r.glossary.filter((g): g is string => typeof g === "string").map((g) => g.slice(0, 60)).slice(0, 40)
    : [];
  return { text, sourceHint, forced: r.forced === true && sourceHint !== "auto", context, glossary };
}

async function callModel(payload: string, signal: AbortSignal): Promise<Response> {
  const body = {
    model: TRANSLATE_MODEL,
    // Razonamiento mínimo y sin devolverlo: menos latencia y menos tokens de la cuota gratuita.
    reasoning_effort: "low",
    include_reasoning: false,
    temperature: 0,
    max_completion_tokens: 1024,
    messages: [
      { role: "system", content: INTERPRETER_INSTRUCTIONS },
      { role: "user", content: payload },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: "interpretation", strict: true, schema: TRANSLATION_SCHEMA },
    },
  };
  return fetchWithTimeout(
    GROQ_ENDPOINTS.chat,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${getApiKey()}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    15_000,
    signal,
  );
}

export async function POST(req: Request): Promise<Response> {
  const denied = guard(req);
  if (denied) return denied;

  let parsed: TranslateRequest | null = null;
  try {
    parsed = parseBody(await req.json());
  } catch {
    parsed = null;
  }
  if (!parsed) return jsonError(400, "bad_request", "No hay texto que traducir.");

  // El texto del hablante viaja como DATO (JSON), separado de las instrucciones.
  const payload = JSON.stringify({
    utterance: parsed.text,
    source_hint: parsed.sourceHint,
    forced: parsed.forced,
    recent_context: parsed.context,
    glossary: parsed.glossary,
  });

  try {
    const res = await callModel(payload, req.signal);
    const quota = readQuota(res.headers);
    let out: string | undefined;
    if (res.ok) {
      const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      out = data.choices?.[0]?.message?.content;
    } else {
      const detail = await res.text();
      // Salida que no cumple el esquema: se aprovecha lo generado sin gastar otra petición.
      const fg = res.status === 400 ? failedGeneration(detail) : null;
      if (fg === null) return providerError(res.status, detail, res.headers);
      out = fg;
    }
    if (!out) return jsonError(502, "empty", "No he entendido la última frase.", true);

    const result = interpretOutput(out, parsed);
    if (!result) return jsonError(502, "bad_output", "No he entendido la última frase.", true);
    const body: TranslateResponse = { ...result, quota };
    return Response.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      return jsonError(504, "timeout", "La traducción ha tardado demasiado.", true);
    }
    console.error("[translate]", e);
    return jsonError(502, "network", "Se ha perdido la conexión con el servicio.", true);
  }
}

