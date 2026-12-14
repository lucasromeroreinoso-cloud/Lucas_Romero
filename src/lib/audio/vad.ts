/**
 * Detector de actividad vocal (VAD) y segmentador de intervenciones.
 * Trabaja sobre tramas de 20 ms a 16 kHz. Lógica pura (sin APIs del navegador) para poder probarla.
 *
 * Combina varias señales, no solo volumen:
 *  - Energía frente a un suelo de ruido ambiental adaptativo (calibrado al empezar).
 *  - Proporción de energía en la banda de voz (≈250–3500 Hz): descarta golpes graves y siseos.
 *  - Tasa de cruces por cero: descarta ruido muy agudo/impulsivo.
 *  - Persistencia: hacen falta varias tramas de voz para empezar y una duración mínima vocalizada.
 *  - Silencio final configurable + prórroga cuando el texto parcial indica frase incompleta
 *    (la decide el controlador con la transcripción especulativa).
 *  - Buffer previo (pre-roll) para no perder la primera palabra.
 */

export const SAMPLE_RATE = 16000;
export const FRAME_MS = 20;
export const FRAME_SAMPLES = (SAMPLE_RATE * FRAME_MS) / 1000;

export interface VadConfig {
  endSilenceMs: number;
  speculativeMs: number;
  prerollMs: number;
  onsetMarginDb: number;
  offsetMarginDb: number;
  absMinDb: number;
  minVoicedMs: number;
  softMaxMs: number;
  hardMaxMs: number;
  minBandRatio: number;
  maxZcr: number;
}

export const DEFAULT_VAD: VadConfig = {
  endSilenceMs: 800,
  speculativeMs: 440,
  prerollMs: 420,
  onsetMarginDb: 10,
  offsetMarginDb: 5,
  absMinDb: -58,
  minVoicedMs: 160,
  softMaxMs: 22_000,
  hardMaxMs: 30_000,
  minBandRatio: 0.3,
  maxZcr: 0.42,
};

export interface Utterance {
  pcm: Float32Array;
  voicedMs: number;
  durationMs: number;
  /** Tiempo de audio (ms desde el inicio del VAD) de la última trama con voz. */
  lastVoiceAudioMs: number;
  segmented: boolean;
}

export type VadEvent =
  | { type: "start" }
  | { type: "pause"; snapshot: Utterance }
  | { type: "resume" }
  | { type: "endCandidate"; silenceMs: number }
  | { type: "discard"; reason: "too_short" };

type Phase = "silence" | "speech";

class Biquad {
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  constructor(
    private b0: number,
    private b1: number,
    private b2: number,
    private a1: number,
    private a2: number,
  ) {}
  static highpass(fc: number, fs: number): Biquad {
    const w0 = (2 * Math.PI * fc) / fs;
    const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
    const c = Math.cos(w0);
    const a0 = 1 + alpha;
    return new Biquad((1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, (-2 * c) / a0, (1 - alpha) / a0);
  }
  static lowpass(fc: number, fs: number): Biquad {
    const w0 = (2 * Math.PI * fc) / fs;
    const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
    const c = Math.cos(w0);
    const a0 = 1 + alpha;
    return new Biquad((1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0, (-2 * c) / a0, (1 - alpha) / a0);
  }
  step(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

export interface FrameFeatures {
  energyDb: number;
  bandRatio: number;
  zcr: number;
}

export class Vad {
  cfg: VadConfig;
  private hp = Biquad.highpass(250, SAMPLE_RATE);
  private lp = Biquad.lowpass(3500, SAMPLE_RATE);
  private noiseDb = -60;
  private calib: number[] = [];
  private calibrated = false;
  private phase: Phase = "silence";
  private recent: boolean[] = [];
  private preroll: Float32Array[] = [];
  private frames: Float32Array[] = [];
  private voicedMs = 0;
  private silenceMs = 0;
  private extraMs = 0;
  private lastActiveIdx = 0;
  private pauseFired = false;
  private candidateFired = false;
  private audioMs = 0;
  private lastVoiceAudioMs = 0;
  private manual = false;
  private manualRecording = false;
  /** Nivel 0..1 de la última trama (para la interfaz). */
  level = 0;
  lastFeatures: FrameFeatures = { energyDb: -100, bandRatio: 0, zcr: 0 };

  constructor(cfg: Partial<VadConfig> = {}) {
    this.cfg = { ...DEFAULT_VAD, ...cfg };
  }

  get isCalibrated(): boolean {
    return this.calibrated;
  }
  get noiseFloorDb(): number {
    return this.noiseDb;
  }
  get inSpeech(): boolean {
    return this.phase === "speech" || this.manualRecording;
  }

  configure(cfg: Partial<VadConfig>): void {
    this.cfg = { ...this.cfg, ...cfg };
  }

  setManual(on: boolean): void {
    this.manual = on;
    this.resetUtterance();
  }

  features(frame: Float32Array): FrameFeatures {
    let total = 0;
    let band = 0;
    let zc = 0;
    let prev = frame[0] ?? 0;
    for (let i = 0; i < frame.length; i++) {
      const x = frame[i] ?? 0;
      total += x * x;
      const b = this.lp.step(this.hp.step(x));
      band += b * b;
      if ((x >= 0) !== (prev >= 0)) zc++;
      prev = x;
    }
    const rms = Math.sqrt(total / frame.length);
    return {
      energyDb: 20 * Math.log10(rms + 1e-9),
      bandRatio: total > 1e-12 ? band / total : 0,
      zcr: zc / frame.length,
    };
  }

  /** Procesa una trama de 20 ms y devuelve los eventos producidos. */
  push(frame: Float32Array): VadEvent[] {
    const ev: VadEvent[] = [];
    const f = this.features(frame);
    this.lastFeatures = f;
    this.audioMs += FRAME_MS;
    const c = this.cfg;

    if (!this.calibrated) {
      this.calib.push(f.energyDb);
      if (this.calib.length >= 15) {
        const sorted = [...this.calib].sort((a, b) => a - b);
        // Percentil 30: robusto si alguien habla durante la calibración.
        this.noiseDb = Math.max(-80, Math.min(-30, sorted[Math.floor(sorted.length * 0.3)] ?? -60));
        this.calibrated = true;
      }
    }

    const onsetThr = Math.max(this.noiseDb + c.onsetMarginDb, c.absMinDb);
    const holdThr = Math.max(this.noiseDb + c.offsetMarginDb, c.absMinDb - 6);
    const speechLike = f.energyDb > onsetThr && f.bandRatio >= c.minBandRatio && f.zcr <= c.maxZcr;
    const active = f.energyDb > holdThr;
    this.level = Math.max(0, Math.min(1, (f.energyDb - this.noiseDb) / 35));

    // Suelo de ruido: se adapta rápido hacia abajo y despacio hacia arriba, solo fuera de voz.
    if (this.calibrated && this.phase === "silence" && !speechLike && !this.manualRecording) {
      const a = f.energyDb < this.noiseDb ? 0.08 : 0.015;
      this.noiseDb = Math.max(-80, Math.min(-25, this.noiseDb + a * (f.energyDb - this.noiseDb)));
    }

    // ---- Modo manual: se graba todo entre pulsar y soltar ----
    if (this.manual) {
      if (this.manualRecording) {
        this.frames.push(frame);
        if (speechLike) {
          this.voicedMs += FRAME_MS;
          this.lastVoiceAudioMs = this.audioMs;
        }
      } else {
        this.pushPreroll(frame);
      }
      return ev;
    }

    if (!this.calibrated) {
      this.pushPreroll(frame);
      return ev;
    }

    if (this.phase === "silence") {
      this.recent.push(speechLike);
      if (this.recent.length > 5) this.recent.shift();
      this.pushPreroll(frame);
      const hits = this.recent.filter(Boolean).length;
      if (hits >= 3) {
        this.phase = "speech";
        this.frames = [...this.preroll];
        this.preroll = [];
        this.voicedMs = hits * FRAME_MS;
        this.silenceMs = 0;
        this.extraMs = 0;
        this.pauseFired = false;
        this.candidateFired = false;
        this.lastActiveIdx = this.frames.length;
        this.lastVoiceAudioMs = this.audioMs;
        ev.push({ type: "start" });
      }
      return ev;
    }

    // phase === "speech"
    this.frames.push(frame);
    if (speechLike) this.voicedMs += FRAME_MS;
    const continues = speechLike || (active && this.silenceMs < 200);
    if (continues) {
      if (this.pauseFired) ev.push({ type: "resume" });
      this.silenceMs = 0;
      this.pauseFired = false;
      this.candidateFired = false;
      this.lastActiveIdx = this.frames.length;
      this.lastVoiceAudioMs = this.audioMs;
    } else {
      this.silenceMs += FRAME_MS;
    }

    const durationMs = this.frames.length * FRAME_MS;

    if (!this.pauseFired && this.silenceMs >= c.speculativeMs && this.voicedMs >= c.minVoicedMs) {
      this.pauseFired = true;
      ev.push({ type: "pause", snapshot: this.snapshot(false) });
    }

    const endAt = c.endSilenceMs + this.extraMs;
    const softCut = durationMs >= c.softMaxMs && this.silenceMs >= 300;
    const hardCut = durationMs >= c.hardMaxMs;
    if (!this.candidateFired && (this.silenceMs >= endAt || softCut || hardCut)) {
      if (this.voicedMs < c.minVoicedMs) {
        // Tos, golpe, respiración: demasiado poca voz real. Se descarta sin coste.
        this.resetUtterance();
        ev.push({ type: "discard", reason: "too_short" });
      } else {
        this.candidateFired = true;
        ev.push({ type: "endCandidate", silenceMs: this.silenceMs });
        if (softCut || hardCut) this.segmentFlag = true;
      }
    }
    return ev;
  }

  private segmentFlag = false;

  private pushPreroll(frame: Float32Array): void {
    this.preroll.push(frame);
    const max = Math.ceil(this.cfg.prerollMs / FRAME_MS);
    while (this.preroll.length > max) this.preroll.shift();
  }

  private concat(frames: Float32Array[]): Float32Array {
    const out = new Float32Array(frames.length * FRAME_SAMPLES);
    let o = 0;
    for (const fr of frames) {
      out.set(fr.subarray(0, FRAME_SAMPLES), o);
      o += FRAME_SAMPLES;
    }
    return out;
  }

  private snapshot(final: boolean): Utterance {
    // Se conserva una cola de 200 ms de silencio tras la última voz.
    const keep = Math.min(this.frames.length, this.lastActiveIdx + 10);
    return {
      pcm: this.concat(this.frames.slice(0, keep)),
      voicedMs: this.voicedMs,
      durationMs: keep * FRAME_MS,
      lastVoiceAudioMs: this.lastVoiceAudioMs,
      segmented: final && this.segmentFlag,
    };
  }

  /** Prorroga la espera de fin de frase (frase claramente incompleta). */
  extend(ms: number): void {
    this.extraMs += ms;
    this.candidateFired = false;
  }

  get currentSilenceMs(): number {
    return this.silenceMs;
  }
  get audioClockMs(): number {
    return this.audioMs;
  }

  /** Cierra la intervención actual y devuelve su audio. */
  commit(): Utterance | null {
    if (this.phase !== "speech" || this.frames.length === 0) return null;
    const u = this.snapshot(true);
    this.resetUtterance();
    return u;
  }

  beginManual(): void {
    this.manualRecording = true;
    this.frames = [...this.preroll];
    this.preroll = [];
    this.voicedMs = 0;
    this.lastVoiceAudioMs = this.audioMs;
  }

  endManual(): Utterance | null {
    if (!this.manualRecording) return null;
    this.manualRecording = false;
    const u: Utterance = {
      pcm: this.concat(this.frames),
      voicedMs: this.voicedMs,
      durationMs: this.frames.length * FRAME_MS,
      lastVoiceAudioMs: this.lastVoiceAudioMs,
      segmented: false,
    };
    this.frames = [];
    return u;
  }

  /** Descarta cualquier intervención en curso y el pre-roll (se llama tras reproducir: antieco). */
  resetUtterance(): void {
    this.phase = "silence";
    this.frames = [];
    this.preroll = [];
    this.recent = [];
    this.voicedMs = 0;
    this.silenceMs = 0;
    this.extraMs = 0;
    this.pauseFired = false;
    this.candidateFired = false;
    this.segmentFlag = false;
    this.manualRecording = false;
  }

  /** Recalibra el ruido ambiental (al iniciar sesión o si cambia mucho el entorno). */
  recalibrate(): void {
    this.calibrated = false;
    this.calib = [];
    this.resetUtterance();
  }
}

