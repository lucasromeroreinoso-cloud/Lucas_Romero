/** Tipos compartidos entre navegador y servidor. Sin dependencias. */

export type Lang = "es" | "en";
export type LangOrUnknown = Lang | "unknown";

export const LANG_LOCALE: Record<Lang, string> = { es: "es-ES", en: "en-GB" };
export const LANG_LABEL: Record<Lang, string> = { es: "Español", en: "English" };
export const OTHER: Record<Lang, Lang> = { es: "en", en: "es" };

/** Peticiones restantes hoy para un modelo, tal como las informa Groq. */
export interface QuotaInfo {
  remaining: number;
  limit: number;
}

export interface TranscribeResponse {
  text: string;
  /** Idiomas detectados por el proveedor (vacío = no fiable). Nunca inventado. */
  languages: string[];
  /** Duración del audio enviado (calculada por el cliente/servidor a partir del WAV). */
  audioSeconds: number;
  /** Cuota diaria restante de Whisper según Groq (null si Groq no la informa). */
  quota?: QuotaInfo | null;
  /** Modelo de reconocimiento usado (whisper-large-v3 o, si no está disponible, la versión Turbo). */
  model?: string;
}

export interface ContextTurn {
  lang: Lang;
  text: string;
}

export interface TranslateRequest {
  text: string;
  /** Pista de idioma: del proveedor de voz, forzada por el usuario o "auto". */
  sourceHint: Lang | "auto";
  /** true cuando el usuario ha forzado el idioma (modo manual o corrección). */
  forced: boolean;
  context: ContextTurn[];
  glossary: string[];
}

export interface TranslateResponse {
  sourceLang: LangOrUnknown;
  targetLang: Lang | "none";
  translation: string;
  ambiguous: boolean;
  unintelligible: boolean;
  notes: string;
  /** Cuota diaria restante del modelo de traducción según Groq (null si Groq no la informa). */
  quota?: QuotaInfo | null;
}

export interface ApiErrorBody {
  error: string;
  /** Mensaje para una persona sin conocimientos técnicos. */
  message: string;
  retryable: boolean;
  /** Segundos que pide esperar Groq tras un límite (429). */
  retryAfterSec?: number;
}
