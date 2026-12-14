/**
 * Motor de audio del navegador: AudioContext único, micrófono, AudioWorklet de captura,
 * puerta de captura (antieco) y VAD. Pensado para Safari en iOS:
 *  - El AudioContext se crea y se reanuda dentro del primer toque del usuario.
 *  - Se vigilan los estados "suspended" e "interrupted" (llamadas, Siri, otra app).
 *  - Se comprueban en tiempo de ejecución las capacidades reales del micrófono.
 */
import { Vad, type VadEvent, type VadConfig, FRAME_SAMPLES } from "./vad";

type AudioSessionNav = Navigator & { audioSession?: { type: string } };

export interface Capabilities {
  secureContext: boolean;
  getUserMedia: boolean;
  audioWorklet: boolean;
  speechSynthesis: boolean;
  wakeLock: boolean;
  audioSession: boolean;
  standalone: boolean;
  contextSampleRate: number | null;
  mic: {
    echoCancellation: boolean | null;
    noiseSuppression: boolean | null;
    autoGainControl: boolean | null;
    sampleRate: number | null;
    label: string;
  } | null;
}

export function detectCapabilities(): Capabilities {
  const w = typeof window !== "undefined" ? window : undefined;
  const nav = typeof navigator !== "undefined" ? (navigator as AudioSessionNav) : undefined;
  return {
    secureContext: !!w?.isSecureContext,
    getUserMedia: !!nav?.mediaDevices?.getUserMedia,
    audioWorklet: typeof AudioWorkletNode !== "undefined",
    speechSynthesis: !!w && "speechSynthesis" in w,
    wakeLock: !!nav && "wakeLock" in nav,
    audioSession: !!nav?.audioSession,
    standalone:
      !!w &&
      (w.matchMedia?.("(display-mode: standalone)").matches || (nav as Navigator & { standalone?: boolean }).standalone === true),
    contextSampleRate: null,
    mic: null,
  };
}

export type EngineIssue = "context_suspended" | "context_interrupted" | "mic_ended" | "mic_muted";

export class AudioEngine {
  ctx: AudioContext | null = null;
  readonly vad = new Vad();
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private sink: GainNode | null = null;
  private workletLoaded = false;
  private gate = false;
  private testFrames: Float32Array[] | null = null;
  caps: Capabilities = detectCapabilities();
  echoCancellation = true;

  onEvents: (ev: VadEvent[]) => void = () => {};
  onIssue: (issue: EngineIssue) => void = () => {};
  onRecovered: () => void = () => {};

  /**
   * Debe llamarse de forma SÍNCRONA dentro del gesto del usuario (onClick/onPointerDown).
   * Crea/reanuda el AudioContext y desbloquea la reproducción en iOS.
   */
  /** iOS 17+: tipo de sesión de audio. "playback" ignora el interruptor de silencio y usa el altavoz. */
  setAudioSessionType(type: "play-and-record" | "playback" | "auto"): void {
    const nav = navigator as AudioSessionNav;
    try {
      if (nav.audioSession && nav.audioSession.type !== type) nav.audioSession.type = type;
    } catch {
      /* no soportado */
    }
  }

  unlockInGesture(): void {
    this.setAudioSessionType("play-and-record");
    if (!this.ctx || this.ctx.state === "closed") {
      const Ctor: typeof AudioContext =
        window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor({ latencyHint: "interactive" });
      this.ctx.onstatechange = () => this.handleCtxState();
      this.caps.contextSampleRate = this.ctx.sampleRate;
    }
    void this.ctx.resume().catch(() => {});
    // Sonido silencioso de 1 muestra: desbloquea la ruta de salida en iOS.
    try {
      const b = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
      const s = this.ctx.createBufferSource();
      s.buffer = b;
      s.connect(this.ctx.destination);
      s.start(0);
    } catch {
      /* ignorar */
    }
    // Desbloqueo de la síntesis de voz nativa (requiere gesto en iOS).
    try {
      if ("speechSynthesis" in window && !window.speechSynthesis.speaking && !window.speechSynthesis.pending) {
        const u = new SpeechSynthesisUtterance(" ");
        u.volume = 0;
        window.speechSynthesis.speak(u);
      }
    } catch {
      /* ignorar */
    }
  }

  get contextState(): string {
    return (this.ctx?.state as string) ?? "none";
  }

  private handleCtxState(): void {
    const st = this.ctx?.state as string | undefined;
    if (st === "running") this.onRecovered();
    else if (st === "interrupted") this.onIssue("context_interrupted");
    else if (st === "suspended") this.onIssue("context_suspended");
  }

  async resumeContext(): Promise<boolean> {
    if (!this.ctx) return false;
    try {
      await this.ctx.resume();
    } catch {
      /* ignorar */
    }
    return this.ctx.state === "running";
  }

  get micActive(): boolean {
    const t = this.stream?.getAudioTracks()[0];
    return !!t && t.readyState === "live";
  }

  /** Solicita el micrófono y conecta la cadena de captura. Lanza errores con nombre DOMException. */
  async startMic(echoCancellation = this.echoCancellation): Promise<void> {
    if (!this.ctx) throw new Error("no_context");
    this.echoCancellation = echoCancellation;
    this.stopMic();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
      video: false,
    });
    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    if (track) {
      track.onended = () => this.onIssue("mic_ended");
      track.onmute = () => this.onIssue("mic_muted");
      track.onunmute = () => this.onRecovered();
      const s = track.getSettings();
      this.caps.mic = {
        echoCancellation: typeof s.echoCancellation === "boolean" ? s.echoCancellation : null,
        noiseSuppression: typeof s.noiseSuppression === "boolean" ? s.noiseSuppression : null,
        autoGainControl: typeof s.autoGainControl === "boolean" ? s.autoGainControl : null,
        sampleRate: typeof s.sampleRate === "number" ? s.sampleRate : null,
        label: track.label || "Micrófono",
      };
    }
    if (!this.workletLoaded) {
      await this.ctx.audioWorklet.addModule("/worklets/capture-processor.js");
      this.workletLoaded = true;
    }
    this.source = this.ctx.createMediaStreamSource(stream);
    this.node = new AudioWorkletNode(this.ctx, "tb-capture", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    this.node.port.onmessage = (e: MessageEvent<{ type: string; data?: Float32Array }>) => {
      if (e.data.type === "frame" && e.data.data) this.handleFrame(e.data.data);
    };
    // Safari solo procesa nodos conectados al destino: salida con ganancia 0.
    this.sink = this.ctx.createGain();
    this.sink.gain.value = 0;
    this.source.connect(this.node);
    this.node.connect(this.sink);
    this.sink.connect(this.ctx.destination);
    await this.resumeContext();
  }

  private handleFrame(frame: Float32Array): void {
    if (frame.length !== FRAME_SAMPLES) return;
    if (this.testFrames) {
      this.testFrames.push(frame);
      const f = this.vad.features(frame);
      this.vad.level = Math.max(0, Math.min(1, (f.energyDb + 60) / 45));
      return;
    }
    // PUERTA ANTIECO: con la puerta cerrada el audio se descarta por completo (ni se guarda ni se envía).
    if (!this.gate) {
      this.vad.level = 0;
      return;
    }
    const ev = this.vad.push(frame);
    if (ev.length) this.onEvents(ev);
  }

  /** Abre/cierra la captura procesada. Cerrar también limpia buffers pendientes. */
  setCapture(open: boolean): void {
    if (this.gate === open) return;
    this.gate = open;
    if (!open) this.vad.resetUtterance();
  }

  get captureOpen(): boolean {
    return this.gate;
  }

  configureVad(cfg: Partial<VadConfig>): void {
    this.vad.configure(cfg);
  }

  /** Graba ms milisegundos sin pasar por el VAD (prueba de micrófono). */
  async recordTest(ms: number): Promise<Float32Array> {
    this.testFrames = [];
    await new Promise((r) => setTimeout(r, ms));
    const frames = this.testFrames;
    this.testFrames = null;
    const out = new Float32Array(frames.length * FRAME_SAMPLES);
    frames.forEach((f, i) => out.set(f, i * FRAME_SAMPLES));
    return out;
  }

  stopMic(): void {
    try {
      this.source?.disconnect();
      this.node?.disconnect();
      this.sink?.disconnect();
      if (this.node) this.node.port.onmessage = null;
    } catch {
      /* ignorar */
    }
    this.stream?.getTracks().forEach((t) => {
      t.onended = null;
      t.onmute = null;
      t.onunmute = null;
      t.stop();
    });
    this.stream = null;
    this.source = null;
    this.node = null;
    this.sink = null;
    this.gate = false;
  }

  /** Detiene todo: pistas de micrófono y contexto de audio. */
  async shutdown(): Promise<void> {
    this.stopMic();
    this.vad.resetUtterance();
    if (this.ctx && this.ctx.state !== "closed") {
      try {
        await this.ctx.suspend();
      } catch {
        /* ignorar */
      }
    }
  }
}

