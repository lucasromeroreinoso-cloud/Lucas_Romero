/**
 * Reproducción de traducciones. Solo puede existir UNA reproducción activa.
 * El final se determina con eventos reales del sistema de audio:
 *  - Voz nativa: eventos start/end de SpeechSynthesisUtterance + sondeo de speechSynthesis.speaking.
 *  - Voz neural: evento "ended" de los AudioBufferSourceNode programados.
 * Un vigilante (watchdog) recupera la sesión si esos eventos no llegan.
 */
import { pcm16ToFloat32 } from "./wav";
import type { Lang } from "../shared/types";
import { LANG_LOCALE } from "../shared/types";

export type TtsEngine = "native" | "neural";
export type EndReason = "event" | "poll" | "watchdog" | "aborted" | "error" | "nostart";

export interface PlaybackResult {
  ok: boolean;
  engine: TtsEngine;
  endReason: EndReason;
  /** performance.now() del primer audio audible (aprox.). */
  firstAudioAt: number | null;
}

export interface PlayOptions {
  rate: number;
  boost: number;
  onStart?: () => void;
}

const PREFERRED: Record<Lang, string[]> = {
  en: ["Daniel", "Arthur", "Kate", "Serena", "Oliver", "Martha", "Stephanie"],
  es: ["Mónica", "Monica", "Jorge", "Marisol", "Paulina"],
};

function scoreVoice(v: SpeechSynthesisVoice, lang: Lang): number {
  const locale = LANG_LOCALE[lang].toLowerCase();
  const vl = v.lang.replace("_", "-").toLowerCase();
  let s = 0;
  if (vl === locale) s += 100;
  else if (vl.startsWith(lang)) s += 30;
  else return -1;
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
  private outGain: GainNode | null = null;
  private comp: DynamicsCompressorNode | null = null;

  constructor(
    private getCtx: () => AudioContext | null,
    private authHeaders: () => Record<string, string>,
  ) {}

  get busy(): boolean {
    return this.cancelCurrent !== null;
  }

  /** Detiene inmediatamente cualquier reproducción. */
  stop(): void {
    const c = this.cancelCurrent;
    this.cancelCurrent = null;
    c?.();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        /* ignorar */
      }
    }
  }

  async play(text: string, lang: Lang, engine: TtsEngine, opts: PlayOptions): Promise<PlaybackResult> {
    this.stop();
    return engine === "native" ? this.playNative(text, lang, opts) : this.playNeural(text, lang, opts);
  }

  private playNative(text: string, lang: Lang, opts: PlayOptions): Promise<PlaybackResult> {
    return new Promise((resolve) => {
      if (!("speechSynthesis" in window)) {
        resolve({ ok: false, engine: "native", endReason: "error", firstAudioAt: null });
        return;
      }
      const ss = window.speechSynthesis;
      const u = new SpeechSynthesisUtterance(text);
      u.lang = LANG_LOCALE[lang];
      const v = pickVoice(lang);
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
        resolve({ ok, engine: "native", endReason: reason, firstAudioAt: started });
      };
      const markStart = () => {
        if (started === null) {
          started = performance.now();
          opts.onStart?.();
        }
      };
      u.onstart = markStart;
      u.onend = () => finish(true, "event");
      u.onerror = (e) => {
        const err = (e as SpeechSynthesisErrorEvent).error;
        finish(err === "interrupted" || err === "canceled", err === "interrupted" || err === "canceled" ? "aborted" : "error");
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
          ss.cancel();
          finish(false, "nostart");
        }
        if (now > hardDeadline) {
          ss.cancel();
          finish(started !== null, "watchdog");
        }
      }, 200);
      const cancel = () => {
        try {
          ss.cancel();
        } catch {
          /* ignorar */
        }
        finish(true, "aborted");
      };
      this.cancelCurrent = cancel;
      // iOS: un cancel() justo antes de speak() puede dejar la cola bloqueada; resume() lo evita.
      try {
        ss.resume();
      } catch {
        /* ignorar */
      }
      ss.speak(u);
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

  private async playNeural(text: string, lang: Lang, opts: PlayOptions): Promise<PlaybackResult> {
    const ctx = this.getCtx();
    if (!ctx) return { ok: false, engine: "neural", endReason: "error", firstAudioAt: null };
    if (ctx.state !== "running") {
      try {
        await ctx.resume();
      } catch {
        /* ignorar */
      }
    }
    if (ctx.state !== "running") return { ok: false, engine: "neural", endReason: "error", firstAudioAt: null };

    const abort = new AbortController();
    const sources = new Set<AudioBufferSourceNode>();
    let resolveFn: (r: PlaybackResult) => void = () => {};
    const result = new Promise<PlaybackResult>((r) => (resolveFn = r));
    let done = false;
    let firstAudioAt: number | null = null;
    let streamDone = false;
    let lastEnd = 0;
    let watchdog: ReturnType<typeof setInterval> | null = null;

    const finish = (ok: boolean, reason: EndReason) => {
      if (done) return;
      done = true;
      if (watchdog) clearInterval(watchdog);
      abort.abort();
      sources.forEach((s) => {
        try {
          s.onended = null;
          s.stop();
        } catch {
          /* ignorar */
        }
      });
      sources.clear();
      if (this.cancelCurrent === cancel) this.cancelCurrent = null;
      resolveFn({ ok, engine: "neural", endReason: reason, firstAudioAt });
    };
    const cancel = () => finish(true, "aborted");
    this.cancelCurrent = cancel;

    const out = this.ensureChain(ctx, opts.boost);
    let nextTime = 0;
    let pending: Float32Array[] = [];
    let pendingLen = 0;
    const RATE = 24000;

    const flush = (force: boolean) => {
      // Se acumulan ~120 ms (250 ms el primero) para evitar cortes con red irregular.
      const min = nextTime === 0 ? RATE * 0.25 : RATE * 0.12;
      if (pendingLen === 0 || (!force && pendingLen < min)) return;
      const buf = ctx.createBuffer(1, pendingLen, RATE);
      const ch = buf.getChannelData(0);
      let o = 0;
      for (const p of pending) {
        ch.set(p, o);
        o += p.length;
      }
      pending = [];
      pendingLen = 0;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(out);
      const startAt = Math.max(ctx.currentTime + 0.03, nextTime);
      if (firstAudioAt === null) {
        firstAudioAt = performance.now() + (startAt - ctx.currentTime) * 1000;
        opts.onStart?.();
      }
      src.start(startAt);
      nextTime = startAt + buf.duration;
      lastEnd = nextTime;
      sources.add(src);
      src.onended = () => {
        sources.delete(src);
        if (streamDone && sources.size === 0) finish(true, "event");
      };
    };

    try {
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...this.authHeaders() },
        body: JSON.stringify({ text, lang, speed: opts.rate }),
        signal: abort.signal,
      });
      if (!res.ok || !res.body) {
        finish(false, "error");
        return result;
      }
      const reader = res.body.getReader();
      let carry: number | null = null;
      const firstByteDeadline = performance.now() + 8000;
      watchdog = setInterval(() => {
        if (done) return;
        // Si el audio debía haber terminado hace 1,5 s y no llegó "ended", se recupera.
        if (streamDone && lastEnd > 0 && ctx.currentTime > lastEnd + 1.5) finish(true, "watchdog");
        if (firstAudioAt === null && performance.now() > firstByteDeadline) finish(false, "nostart");
      }, 250);
      for (;;) {
        const { value, done: rd } = await reader.read();
        if (done) return result;
        if (rd) break;
        if (!value) continue;
        const conv = pcm16ToFloat32(value, carry);
        carry = conv.carry;
        if (conv.samples.length) {
          pending.push(conv.samples);
          pendingLen += conv.samples.length;
          flush(false);
        }
      }
      flush(true);
      streamDone = true;
      if (sources.size === 0) finish(firstAudioAt !== null, firstAudioAt !== null ? "event" : "error");
    } catch {
      if (!done) finish(false, abort.signal.aborted ? "aborted" : "error");
    }
    return result;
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
