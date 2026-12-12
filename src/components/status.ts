import type { State } from "@/lib/core/machine";

export interface StatusUi {
  es: string;
  en: string;
  tone: "idle" | "listen" | "voice" | "work" | "speak" | "rec" | "warn" | "bad";
}

export function statusFor(state: State, manualLang: "es" | "en" | null): StatusUi {
  switch (state) {
    case "IDLE":
    case "STOPPED":
      return { es: "Listo para empezar", en: "Ready", tone: "idle" };
    case "INITIALIZING":
    case "REQUESTING_PERMISSION":
      return { es: "Preparando el micrófono…", en: "Getting ready…", tone: "work" };
    case "CALIBRATING":
      return { es: "Midiendo el ruido ambiente…", en: "Getting ready…", tone: "work" };
    case "LISTENING":
      return { es: "Escuchando", en: "Listening — please speak", tone: "listen" };
    case "SPEECH_DETECTED":
    case "WAITING_FOR_END_OF_SPEECH":
      return { es: "Oyendo…", en: "Hearing you…", tone: "voice" };
    case "PROCESSING":
      return { es: "Reconociendo…", en: "One moment…", tone: "work" };
    case "TRANSLATING":
      return { es: "Traduciendo…", en: "Translating…", tone: "work" };
    case "SPEAKING":
      return { es: "Hablando · toca para interrumpir", en: "Speaking…", tone: "speak" };
    case "RESUMING":
      return { es: "Volviendo a escuchar…", en: "One moment…", tone: "work" };
    case "PAUSED":
      return { es: "En pausa", en: "Paused", tone: "idle" };
    case "MANUAL_READY":
      return { es: "Pulsa un botón para hablar", en: "Press the button to speak", tone: "idle" };
    case "MANUAL_RECORDING":
      return manualLang === "en"
        ? { es: "Grabando inglés…", en: "Recording — speak now", tone: "rec" }
        : { es: "Grabando español…", en: "Recording…", tone: "rec" };
    case "REVIEWING":
      return { es: "Revisa el texto", en: "One moment…", tone: "warn" };
    case "RECOVERING":
      return { es: "Recuperando…", en: "Reconnecting…", tone: "warn" };
    case "ERROR":
      return { es: "Necesita atención", en: "Please wait", tone: "bad" };
  }
}

export const TONE_BG: Record<StatusUi["tone"], string> = {
  idle: "bg-raised",
  listen: "bg-brand",
  voice: "bg-teal",
  work: "bg-violet",
  speak: "bg-ok",
  rec: "bg-bad",
  warn: "bg-warn",
  bad: "bg-bad",
};

export const TONE_TEXT: Record<StatusUi["tone"], string> = {
  idle: "text-muted",
  listen: "text-brand",
  voice: "text-teal",
  work: "text-violet",
  speak: "text-ok",
  rec: "text-bad",
  warn: "text-warn",
  bad: "text-bad",
};
