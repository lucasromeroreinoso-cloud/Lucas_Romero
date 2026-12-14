/** Preferencias locales (localStorage). Nada de esto sale del dispositivo. */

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
  /**
   * Ahorro de cuota gratuita: en modo automático no se envía la transcripción anticipada durante
   * las pausas (una sola petición a Groq por intervención). Añade unas décimas de espera.
   */
  saveQuota: boolean;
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
  saveQuota: true,
  releaseMicWhileSpeaking: true,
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
  balanced: { label: "Equilibrado", endSilenceMs: 1050, extendMs: 700, maxExtensions: 2 },
  patient: { label: "Pausado", endSilenceMs: 1300, extendMs: 900, maxExtensions: 2 },
};

export function vadTiming(s: Settings): { endSilenceMs: number; speculativeMs: number } {
  const end = Math.max(300, SENSITIVITY[s.sensitivity].endSilenceMs + s.silenceOffsetMs);
  return { endSilenceMs: end, speculativeMs: Math.max(260, Math.round(end * 0.55)) };
}

const KEY = "tb.settings.v3";
/** Versión anterior: se migra una vez forzando «Más volumen» (micrófono liberado al hablar). */
const LEGACY_KEY = "tb.settings.v2";
const PREFLIGHT_KEY = "tb.preflight.v2";
const CODE_KEY = "tb.access.v1";

export function loadSettings(): Settings {
  if (typeof localStorage === "undefined") return { ...DEFAULT_SETTINGS };
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return sanitizeSettings(JSON.parse(raw));
    const legacy = localStorage.getItem(LEGACY_KEY);
    if (!legacy) return { ...DEFAULT_SETTINGS };
    const migrated = migrateSettings(JSON.parse(legacy));
    saveSettings(migrated);
    return migrated;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/**
 * Mezcla lo guardado con los valores por defecto aceptando solo claves conocidas y del tipo correcto.
 * Así se descartan preferencias de versiones anteriores (p. ej. la antigua voz neural de pago).
 */
export function sanitizeSettings(raw: unknown): Settings {
  const out: Settings = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== "object") return out;
  const src = raw as Record<string, unknown>;
  const dst = out as unknown as Record<string, unknown>;
  for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    if (k in src && typeof src[k] === typeof DEFAULT_SETTINGS[k]) dst[k] = src[k];
  }
  return out;
}

/**
 * Migración a v3: en iPhone, con el micrófono abierto Safari envía la voz al auricular (casi inaudible)
 * o la corta. Por eso se activa siempre «liberar el micrófono al hablar», aunque antes estuviera desactivado.
 */
export function migrateSettings(raw: unknown): Settings {
  return { ...sanitizeSettings(raw), releaseMicWhileSpeaking: true };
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

