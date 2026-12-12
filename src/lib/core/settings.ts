/** Preferencias locales (localStorage). Nada de esto sale del dispositivo. */
import type { TtsEngine } from "../audio/tts";

export type Sensitivity = "fast" | "balanced" | "patient";
export type Mode = "auto" | "manual";

export interface Settings {
  mode: Mode;
  manualStyle: "toggle" | "hold";
  manualReview: boolean;
  sensitivity: Sensitivity;
  /** Ajuste fino del silencio final (ms) sobre el perfil. */
  silenceOffsetMs: number;
  antiEchoMs: number;
  ttsEngine: TtsEngine;
  /** Respaldo con voz neural de pago si falla la del iPhone. Desactivado por defecto. */
  neuralFallback: boolean;
  /** Suelta el micrófono mientras habla la app: más volumen en iOS y antieco total; añade ~0,3 s. */
  releaseMicWhileSpeaking: boolean;
  speechRate: number;
  volumeBoost: number;
  echoCancellation: boolean;
  faceToFace: boolean;
  showOriginal: boolean;
  autoPauseMin: number;
  glossary: string;
}

export const DEFAULT_SETTINGS: Settings = {
  mode: "auto",
  manualStyle: "toggle",
  manualReview: false,
  sensitivity: "balanced",
  silenceOffsetMs: 0,
  antiEchoMs: 350,
  ttsEngine: "native",
  neuralFallback: false,
  releaseMicWhileSpeaking: false,
  speechRate: 1,
  volumeBoost: 1.4,
  echoCancellation: true,
  faceToFace: false,
  showOriginal: true,
  autoPauseMin: 10,
  glossary: "",
};

/** Perfiles de sensibilidad (sección 08). Valores iniciales; ajustables con silenceOffsetMs. */
export const SENSITIVITY: Record<Sensitivity, { label: string; endSilenceMs: number; extendMs: number; maxExtensions: number }> = {
  fast: { label: "Rápido", endSilenceMs: 500, extendMs: 500, maxExtensions: 1 },
  balanced: { label: "Equilibrado", endSilenceMs: 800, extendMs: 700, maxExtensions: 2 },
  patient: { label: "Pausado", endSilenceMs: 1300, extendMs: 900, maxExtensions: 2 },
};

export function vadTiming(s: Settings): { endSilenceMs: number; speculativeMs: number } {
  const end = Math.max(300, SENSITIVITY[s.sensitivity].endSilenceMs + s.silenceOffsetMs);
  return { endSilenceMs: end, speculativeMs: Math.max(260, Math.round(end * 0.55)) };
}

const KEY = "tb.settings.v2";
const PREFLIGHT_KEY = "tb.preflight.v1";
const CODE_KEY = "tb.access.v1";

export function loadSettings(): Settings {
  if (typeof localStorage === "undefined") return { ...DEFAULT_SETTINGS };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* ignorar */
  }
}

export function loadAccessCode(): string {
  try {
    return localStorage.getItem(CODE_KEY) ?? "";
  } catch {
    return "";
  }
}
export function saveAccessCode(c: string): void {
  try {
    if (c) localStorage.setItem(CODE_KEY, c);
    else localStorage.removeItem(CODE_KEY);
  } catch {
    /* ignorar */
  }
}

export function loadPreflightDone(): boolean {
  try {
    return localStorage.getItem(PREFLIGHT_KEY) === "ok";
  } catch {
    return false;
  }
}
export function savePreflightDone(ok: boolean): void {
  try {
    if (ok) localStorage.setItem(PREFLIGHT_KEY, "ok");
    else localStorage.removeItem(PREFLIGHT_KEY);
  } catch {
    /* ignorar */
  }
}

export function glossaryList(s: Settings): string[] {
  return s.glossary
    .split(/[\n,;]/)
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 30);
}
