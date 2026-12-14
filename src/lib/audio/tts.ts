/**
 * Reproducción de traducciones con la voz nativa del iPhone (speechSynthesis de Safari).
 * Gratis, sin red y sin ningún servicio externo. Solo puede existir UNA reproducción activa.
 * El final se determina con eventos reales del sistema (start/end de SpeechSynthesisUtterance)
 * más un sondeo de speechSynthesis.speaking. Un vigilante (watchdog) recupera la sesión si
 * esos eventos no llegan.
 */
import type { Lang } from "../shared/types";
import { LANG_LOCALE } from "../shared/types";

export type EndReason = "event" | "poll" | "watchdog" | "aborted" | "error" | "nostart";

export interface PlaybackResult {
  ok: boolean;
  endReason: EndReason;
  /** performance.now() del primer audio audible (aprox.). */
  firstAudioAt: number | null;
}

export interface PlayOptions {
  rate: number;
  boost: number;
  systemVoice?: boolean;
  onStart?: () => void;
}

const PREFERRED: Record<Lang, string[]> = {
  en: ["Daniel", "Arthur", "Kate", "Serena", "Oliver", "Martha", "Stephanie"],
  es: ["Mónica", "Monica", "Jorge", "Marisol", "Paulina"],
};

/** Voces «de efectos» de iOS/macOS: suenan raras o, en algunas versiones de iOS, no suenan. */
const NOVELTY =
  /\b(Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley|Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Junior|Ralph|Fred|Kathy)\b/i;

function scoreVoice(v: SpeechSynthesisVoice, lang: Lang): number {
  const locale = LANG_LOCALE[lang].toLowerCase();
  const vl = v.lang.replace("_", "-").toLowerCase();
  let s = 0;
  if (vl === locale) s += 100;
  else if (vl.startsWith(lang)) s += 30;
  else return -1;
  if (NOVELTY.test(v.name)) return -1;
  if (/premium|enhanced|mejorad/i.test(v.name)) s += 20;
  const idx = PREFERRED[lang].findIndex((n) => v.name.includes(n));
  if (idx >= 0) s += 15 - idx;
  if (v.localService) s += 5;
  return s;
}

export function pickVoice(lang: Lang): SpeechSynthesisVoice | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -1;
  for (const v of voices) {
    const sc = scoreVoice(v, lang);
    if (sc > bestScore) {
      best = v;
      bestScore = sc;
    }
  }
  return best;
}

/** Espera (máx. ms) a que el sistema cargue las voces de forma asíncrona. */
export function waitForVoices(ms = 1500): Promise<number> {
  return new Promise((resolve) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return resolve(0);
    const ss = window.speechSynthesis;
    if (ss.getVoices().length) return resolve(ss.getVoices().length);
    const t = setTimeout(() => resolve(ss.getVoices().length), ms);
    ss.addEventListener(
      "voiceschanged",
      () => {
        clearTimeout(t);
        resolve(ss.getVoices().length);
      },
      { once: true },
    );
  });
}

export class Speaker {
  private cancelCurrent: (() => void) | null = null;
  /** Referencia fuerte a la locución en curso: si se libera, Safari puede no emitir sus eventos. */
  private utterance: SpeechSynthesisUtterance | null = null;
  private outGain: GainNode | null = null;
  private comp: DynamicsCompressorNode | null = null;

  constructor(private getCtx: () => AudioContext | null) {}

  get busy(): boolean {
    return this.cancelCurrent !== null;
  }

  /** Detiene inmediatamente cualquier reproducción. */
  stop(): void {
    const c = this.cancelCurrent;
    this.cancelCurrent = null;
    c?.();
  }

  /** Reproduce con la voz del iPhone. */
  async play(text: string, lang: Lang, opts: PlayOptions): Promise<PlaybackResult> {
    const hadCurrent = this.cancelCurrent !== null;
    this.stop();
    const ss = typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null;
    // iOS descarta en silencio una locución lanzada justo después de cancel(). Si quedaba algo en la
    // cola (otra frase o el desbloqueo inicial), se vacía y se espera un momento antes de hablar.
    if (ss && (hadCurrent || ss.speaking || ss.pending)) {
      try {
        ss.cancel();
      } catch {
        /* ignorar */
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    try {
      return await this.playNative(text, lang, opts);
    } catch {
      this.stop();
      return { ok: false, endReason: "error", firstAudioAt: null };
    }
  }

  private playNative(text: string, lang: Lang, opts: PlayOptions): Promise<PlaybackResult> {
    return new Promise((resolve) => {
      if (!("speechSynthesis" in window)) {
        resolve({ ok: false, endReason: "error", firstAudioAt: null });
        return;
      }
      const ss = window.speechSynthesis;
      const u = new SpeechSynthesisUtterance(text);
      u.lang = LANG_LOCALE[lang];
      const v = opts.systemVoice ? null : pickVoice(lang);
      if (v) u.voice = v;
      u.rate = Math.max(0.6, Math.min(1.4, opts.rate));
      u.volume = 1;
      let started: number | null = null;
      let done = false;
      let notSpeakingPolls = 0;
      const startDeadline = performance.now() + 3000;
      const expectedMs = Math.max(1500, (text.length * 75) / u.rate) + 4000;
      const hardDeadline = performance.now() + expectedMs;

      const finish = (ok: boolean, reason: EndReason) => {
        if (done) return;
        done = true;
        clearInterval(poll);
        if (this.cancelCurrent === cancel) this.cancelCurrent = null;
        if (this.utterance === u) this.utterance = null;
        resolve({ ok, endReason: reason, firstAudioAt: started });
      };
      const markStart = () => {
        if (started === null) {
          started = performance.now();
          opts.onStart?.();
        }
      };
      u.onstart = markStart;
      u.onend = () => {
        if (started === null || performance.now() - started < 65) finish(false, "nostart");
        else finish(true, "event");
      };
      u.onerror = (e) => {
        const err = (e as SpeechSynthesisErrorEvent).error;
        finish(false, err === "interrupted" || err === "canceled" ? "aborted" : "error");
      };
      const poll = setInterval(() => {
        const now = performance.now();
        if (ss.speaking && !ss.paused) markStart();
        if (started !== null) {
          // Estado real del sistema: ya no está hablando ni tiene nada pendiente.
          if (!ss.speaking && !ss.pending) {
            notSpeakingPolls++;
            if (notSpeakingPolls >= 2) finish(true, "poll");
          } else notSpeakingPolls = 0;
        } else if (now > startDeadline) {
          finish(false, "nostart");
          ss.cancel();
          return;
        }
        if (now > hardDeadline) {
          // Sonó pero iOS no avisó del final: cuenta como reproducida.
          finish(started !== null && now - started > 500, "watchdog");
          ss.cancel();
        }
      }, 200);
      const cancel = () => {
        try {
          ss.cancel();
        } catch {
          /* ignorar */
        }
        finish(false, "aborted");
      };
      this.cancelCurrent = cancel;
      this.utterance = u;
      // iOS: un cancel() justo antes de speak() puede dejar la cola bloqueada; resume() lo evita.
      try {
        ss.resume();
      } catch {
        /* ignorar */
      }
      try {
        ss.speak(u);
      } catch {
        finish(false, "error");
      }
    });
  }

  private ensureChain(ctx: AudioContext, boost: number): AudioNode {
    if (!this.outGain || !this.comp || this.outGain.context !== ctx) {
      this.comp = ctx.createDynamicsCompressor();
      this.comp.threshold.value = -18;
      this.comp.knee.value = 12;
      this.comp.ratio.value = 4;
      this.comp.attack.value = 0.003;
      this.comp.release.value = 0.15;
      this.outGain = ctx.createGain();
      this.outGain.connect(this.comp);
      this.comp.connect(ctx.destination);
    }
    this.outGain.gain.value = Math.max(0.5, Math.min(2.5, boost));
    return this.outGain;
  }

  /** Reproduce PCM local (prueba de micrófono). */
  async playPcm(samples: Float32Array, rate: number, boost = 1.4): Promise<void> {
    const ctx = this.getCtx();
    if (!ctx || samples.length === 0) return;
    await ctx.resume().catch(() => {});
    const buf = ctx.createBuffer(1, samples.length, rate);
    buf.getChannelData(0).set(samples);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.ensureChain(ctx, boost));
    await new Promise<void>((r) => {
      src.onended = () => r();
      src.start();
      setTimeout(r, buf.duration * 1000 + 1500);
    });
  }
}

