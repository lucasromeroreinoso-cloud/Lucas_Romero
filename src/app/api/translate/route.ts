import { guard, getApiKey, fetchWithTimeout, jsonError, providerError } from "@/lib/server/guard";
import { INTERPRETER_INSTRUCTIONS, TRANSLATION_SCHEMA } from "@/lib/server/prompts";
import type { TranslateRequest, TranslateResponse, LangOrUnknown, Lang } from "@/lib/shared/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const OPENAI_URL = "https://api.openai.com/v1/responses";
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

/** Extrae el texto de salida de una respuesta de la Responses API (sin SDK). */
function extractOutputText(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const d = data as { output_text?: unknown; output?: unknown };
  if (typeof d.output_text === "string") return d.output_text;
  if (!Array.isArray(d.output)) return null;
  for (const item of d.output) {
    if (!item || typeof item !== "object") continue;
    const content = (item as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const c of content) {
      if (c && typeof c === "object" && (c as { type?: unknown }).type === "output_text") {
        const t = (c as { text?: unknown }).text;
        if (typeof t === "string") return t;
      }
    }
  }
  return null;
}

async function callModel(model: string, payload: string, withReasoning: boolean, signal: AbortSignal): Promise<Response> {
  const body: Record<string, unknown> = {
    model,
    instructions: INTERPRETER_INSTRUCTIONS,
    input: payload,
    store: false,
    max_output_tokens: 1200,
    text: {
      format: { type: "json_schema", name: "interpretation", strict: true, schema: TRANSLATION_SCHEMA },
    },
  };
  // Razonamiento "none" = mínima latencia (soportado por gpt-6-luna según la documentación).
  if (withReasoning) body.reasoning = { effort: "none" };
  return fetchWithTimeout(
    OPENAI_URL,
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

  const primary = process.env.OPENAI_TRANSLATE_MODEL || "gpt-6-luna";
  const fallback = process.env.OPENAI_TRANSLATE_FALLBACK_MODEL || "gpt-6.1-terra";

  try {
    const sig = req.signal;
    let res = await callModel(primary, payload, true, sig);
    if (res.status === 400) {
      const detail = await res.text();
      if (/reasoning/i.test(detail)) {
        res = await callModel(primary, payload, false, sig);
      } else {
        return providerError(400, detail);
      }
    }
    if (res.status === 404 && fallback && fallback !== primary) {
      console.warn("[translate] modelo principal no disponible, usando", fallback);
      res = await callModel(fallback, payload, true, sig);
      if (res.status === 400) res = await callModel(fallback, payload, false, sig);
    }
    if (!res.ok) return providerError(res.status, await res.text());

    const data: unknown = await res.json();
    const out = extractOutputText(data);
    if (!out) return jsonError(502, "empty", "No he entendido la última frase.", true);

    let j: Record<string, unknown>;
    try {
      j = JSON.parse(out) as Record<string, unknown>;
    } catch {
      return jsonError(502, "bad_output", "No he entendido la última frase.", true);
    }
    let sourceLang: LangOrUnknown = j.source_lang === "es" || j.source_lang === "en" ? j.source_lang : "unknown";
    // Si el usuario ha forzado el idioma, se respeta siempre (modo manual / corrección).
    if (parsed.forced && parsed.sourceHint !== "auto") sourceLang = parsed.sourceHint;
    const unintelligible = j.unintelligible === true;
    const translation = typeof j.translation === "string" ? j.translation.trim() : "";
    const targetLang: Lang | "none" = sourceLang === "es" ? "en" : sourceLang === "en" ? "es" : "none";

    const body: TranslateResponse = {
      sourceLang,
      targetLang,
      translation: unintelligible ? "" : translation,
      ambiguous: !parsed.forced && j.ambiguous === true,
      unintelligible: unintelligible || !translation,
      notes: typeof j.notes === "string" ? j.notes.slice(0, 200) : "",
    };
    return Response.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      return jsonError(504, "timeout", "La traducción ha tardado demasiado.", true);
    }
    console.error("[translate]", e);
    return jsonError(502, "network", "Se ha perdido la conexión con el servicio.", true);
  }
}
