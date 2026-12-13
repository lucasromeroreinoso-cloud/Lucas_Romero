import type { Lang, LangOrUnknown, TranslateRequest, TranslateResponse } from "../shared/types";

/**
 * Convierte la salida JSON del modelo en la respuesta de la app.
 * Devuelve null si el texto no es un objeto JSON válido.
 */
export function interpretOutput(out: string, req: Pick<TranslateRequest, "forced" | "sourceHint">): Omit<TranslateResponse, "quota"> | null {
  let j: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(out);
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    j = v as Record<string, unknown>;
  } catch {
    return null;
  }
  let sourceLang: LangOrUnknown = j.source_lang === "es" || j.source_lang === "en" ? j.source_lang : "unknown";
  // Si el usuario ha forzado el idioma, se respeta siempre (modo manual / corrección).
  if (req.forced && req.sourceHint !== "auto") sourceLang = req.sourceHint;
  const translation = typeof j.translation === "string" ? j.translation.trim() : "";
  const unintelligible = j.unintelligible === true || !translation;
  const targetLang: Lang | "none" = unintelligible ? "none" : sourceLang === "es" ? "en" : sourceLang === "en" ? "es" : "none";
  return {
    sourceLang,
    targetLang,
    translation: unintelligible ? "" : translation,
    ambiguous: !req.forced && j.ambiguous === true,
    unintelligible: unintelligible || targetLang === "none",
    notes: typeof j.notes === "string" ? j.notes.slice(0, 200) : "",
  };
}

/**
 * Groq devuelve HTTP 400 «json_validate_failed» si el modelo genera algo que no cumple el esquema,
 * e incluye lo generado en error.failed_generation. Se intenta aprovechar sin hacer otra petición
 * (así no se gasta cuota gratuita). Devuelve el texto generado o null.
 */
export function failedGeneration(errorBody: string): string | null {
  try {
    const e = (JSON.parse(errorBody) as { error?: { code?: unknown; failed_generation?: unknown } }).error;
    if (e?.code === "json_validate_failed" && typeof e.failed_generation === "string") return e.failed_generation;
  } catch {
    /* no es JSON */
  }
  return null;
}
