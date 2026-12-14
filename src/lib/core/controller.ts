/**
 * Controlador de la sesión de interpretación.
 * Orquesta: máquina de estados, motor de audio (VAD + puerta antieco), backend (voz→texto,
 * traducción), reproducción, supervisor de errores y métricas.
 *
 * Garantías principales:
 *  - Una sola intervención en proceso y una sola reproducción activa.
 *  - Toda respuesta asíncrona se valida contra (sessionId, runId); las obsoletas se descartan.
 *  - Durante PROCESSING/TRANSLATING/SPEAKING/RESUMING la captura está cerrada: el audio del
 *    altavoz no puede entrar en el ciclo. Tras reproducir se limpia el VAD y se espera un margen.
 *  - Una intervención nunca se reproduce dos veces automáticamente.
 */
import { AudioEngine, detectCapabilities, type Capabilities, type EngineIssue } from "../audio/engine";
import { SAMPLE_RATE, Vad, type Utterance, type VadEvent } from "../audio/vad";
import { encodeWav, normalizePeak } from "../audio/wav";
import { Speaker, waitForVoices, type PlaybackResult } from "../audio/tts";
import { StateMachine, STATE_TIMEOUT, type State } from "./machine";
import { Metrics } from "./metrics";
import { looksIncomplete, rejectTranscript, isEchoOfRecent } from "./text";
import { transcribe, translate, ApiError } from "./api";
import { type Settings, SENSITIVITY, vadTiming, glossaryList } from "./settings";
import type { Lang, LangOrUnknown, TranscribeResponse, ContextTurn, QuotaInfo } from "../shared/types";
import { OTHER } from "../shared/types";

export type TurnStatus =
  | "transcribing"
  | "review"
  | "translating"
  | "ambiguous"
  | "speaking"
  | "done"
  | "text_only"
  | "unintelligible"
  | "failed"
  | "cancelled";

export interface Turn {
  id: string;
  createdAt: number;
  mode: "auto" | "manual";
  forcedLang: Lang | null;
  providerLangs: string[];
  sourceLang: LangOrUnknown;
  targetLang: Lang | "none";
  original: string;
  translation: string;
  status: TurnStatus;
  notes: string;
  error: string;
  played: boolean;
  segmented: boolean;
}

export type BannerAction = "resume_audio" | "manual" | "retry_mic" | "access" | "phrases" | "replay" | "dismiss";
export interface Banner {
  kind: "error" | "warning" | "info";
  message: string;
  action?: BannerAction;
  actionLabel?: string;
  /** Intervención a la que se refiere la acción «replay». */
  turnId?: string;
}

export interface View {
  state: State;
  running: boolean;
  turns: Turn[];
  partial: string | null;
  banner: Banner | null;
  speakingTurnId: string | null;
  reviewTurnId: string | null;
  manualLang: Lang | null;
  caps: Capabilities;
  online: boolean;
  /** Peticiones restantes hoy en Groq por modelo (según las cabeceras de Groq). */
  quota: { stt: QuotaInfo | null; translate: QuotaInfo | null };
}

interface Spec {
  id: number;
  abort: AbortController;
  promise: Promise<TranscribeResponse>;
  result: TranscribeResponse | null;
  failed: boolean;
  requestMs: number | null;
  wav: ArrayBuffer;
  voicedMs: number;
}

interface PendingAudio {
  wav: ArrayBuffer;
  voicedMs: number;
}

function uid(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

/** Errores de límite/cuota de Groq o del propio servidor: no se reintentan ni se cambia de proveedor. */
export const QUOTA_CODES = ["provider_quota", "provider_rate", "daily_limit", "burst_limit"];

const LISTEN_STATES: State[] = ["LISTENING", "SPEECH_DETECTED", "WAITING_FOR_END_OF_SPEECH"];
const MAX_TURNS = 60;

export class Controller {
  readonly engine = new AudioEngine();
  readonly fsm = new StateMachine();
  readonly metrics = new Metrics();
  readonly speaker: Speaker;
  settings: Settings;

  private listeners = new Set<() => void>();
  private view: View;
  private sessionId: string | null = null;
  private runId = 0;
  private runAbort: AbortController | null = null;
  private audioByTurn = new Map<string, PendingAudio>();
  private spec: Spec | null = null;
  private specSeq = 0;
  private extensions = 0;
  private awaitingSpec = false;
  private recentOutputs: { text: string; at: number }[] = [];
  private echoStreak = 0;
  private supervisor: ReturnType<typeof setInterval> | null = null;
  private wakeLock: { release: () => Promise<void> } | null = null;
  private lastSpeechAt = 0;
  private recoverTimes: number[] = [];
  private wasRunningBeforeHide = false;
  private manualHeld = false;
  private t = { lastVoiceAt: 0, finalizeAt: 0, playEndAt: 0 };

  constructor(settings: Settings) {
    this.settings = settings;
    this.speaker = new Speaker(() => this.engine.ctx);
    this.view = {
      state: "IDLE",
      running: false,
      turns: [],
      partial: null,
      banner: null,
      speakingTurnId: null,
      reviewTurnId: null,
      manualLang: null,
      caps: detectCapabilities(),
      online: typeof navigator === "undefined" ? true : navigator.onLine,
      quota: { stt: null, translate: null },
    };
    this.fsm.onChange = () => this.patch({ state: this.fsm.state });
    this.engine.onEvents = (ev) => this.onVad(ev);
    this.engine.onIssue = (i) => this.onEngineIssue(i);
    this.engine.onRecovered = () => {
      if (this.view.banner?.action === "resume_audio") this.patch({ banner: null });
    };
    if (typeof window !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibility);
      window.addEventListener("online", this.onOnline);
      window.addEventListener("offline", this.onOffline);
      void waitForVoices();
    }
  }

  // ------------------------------------------------------------------ store
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getView = (): View => this.view;
  private patch(p: Partial<View>): void {
    this.view = { ...this.view, ...p };
    this.listeners.forEach((l) => l());
  }
  private updateTurn(id: string, p: Partial<Turn>): void {
    this.patch({ turns: this.view.turns.map((t) => (t.id === id ? { ...t, ...p } : t)) });
  }
  private getTurn(id: string): Turn | undefined {
    return this.view.turns.find((t) => t.id === id);
  }
  private addTurn(t: Turn, audio: PendingAudio): void {
    const turns = [...this.view.turns, t].slice(-MAX_TURNS);
    this.audioByTurn.set(t.id, audio);
    // Solo se conserva en memoria el audio de las 10 últimas intervenciones (para corregir idioma).
    const keep = new Set(turns.slice(-10).map((x) => x.id));
    for (const k of this.audioByTurn.keys()) if (!keep.has(k)) this.audioByTurn.delete(k);
    this.patch({ turns });
  }
  setBanner(b: Banner | null): void {
    this.patch({ banner: b });
  }
  /** Cuenta una petición a Groq (cada intento, incluidos reintentos). */
  private countRequest = (): void => this.metrics.inc("groqRequests");
  private onRetry = (): void => {
    this.metrics.inc("retries");
    this.countRequest();
  };
  private noteQuota(kind: "stt" | "translate", q: QuotaInfo | null | undefined): void {
    if (q) this.patch({ quota: { ...this.view.quota, [kind]: q } });
  }

  get level(): number {
    return this.engine.vad.level;
  }

  applySettings(s: Settings): void {
    const prevMode = this.settings.mode;
    const echoChanged = s.echoCancellation !== this.settings.echoCancellation;
    this.settings = s;
    this.engine.configureVad(vadTiming(s));
    if (this.view.running && prevMode !== s.mode) void this.switchMode(s.mode);
    if (this.view.running && echoChanged) void this.restartMic();
  }

  private isCurrent(sid: string | null, run: number): boolean {
    return sid !== null && sid === this.sessionId && run === this.runId;
  }

  // ------------------------------------------------------------------ sesión
  /**
   * Inicia la sesión. Llamar DIRECTAMENTE desde el manejador del toque (desbloqueo de audio iOS).
   */
  async start(): Promise<boolean> {
    if (this.view.running) return true;
    this.engine.unlockInGesture();
    const sid = uid();
    this.sessionId = sid;
    this.runId++;
    this.patch({ banner: null, partial: null, running: true });
    this.fsm.go("INITIALIZING", "start");
    const caps = detectCapabilities();
    caps.contextSampleRate = this.engine.ctx?.sampleRate ?? null;
    this.patch({ caps });
    if (!caps.secureContext || !caps.getUserMedia) {
      return this.fail("La página debe abrirse con HTTPS en Safari para usar el micrófono.");
    }
    if (!caps.audioWorklet) {
      return this.fail("Este navegador no permite procesar audio en tiempo real. Actualiza iOS o usa Safari.");
    }
    this.fsm.go("REQUESTING_PERMISSION", "mic");
    try {
      await this.engine.startMic(this.settings.echoCancellation);
    } catch (e) {
      if (sid !== this.sessionId) return false;
      const name = e instanceof DOMException ? e.name : "";
      const msg =
        name === "NotAllowedError" || name === "SecurityError"
          ? "No puedo acceder al micrófono. Permite el acceso en Ajustes › Safari › Micrófono y vuelve a intentarlo."
          : name === "NotFoundError" || name === "NotReadableError"
            ? "No encuentro un micrófono disponible. Cierra otras apps que lo estén usando."
            : "No puedo acceder al micrófono.";
      return this.fail(msg);
    }
    if (sid !== this.sessionId) return false;
    this.patch({ caps: { ...this.engine.caps } });
    this.engine.configureVad(vadTiming(this.settings));
    void this.requestWakeLock();
    this.startSupervisor();
    this.lastSpeechAt = Date.now();
    if (this.engine.contextState !== "running") {
      this.setBanner({ kind: "warning", message: "Pulsa para recuperar el sonido.", action: "resume_audio", actionLabel: "Activar sonido" });
    }
    if (this.settings.mode === "manual") {
      this.engine.vad.setManual(true);
      this.engine.setCapture(true);
      this.fsm.go("MANUAL_READY", "start manual");
    } else {
      await this.calibrateAndListen(sid);
    }
    return true;
  }

  private async calibrateAndListen(sid: string): Promise<void> {
    this.engine.vad.setManual(false);
    this.fsm.go("CALIBRATING", "calibrate");
    this.engine.vad.recalibrate();
    this.engine.setCapture(true);
    const until = Date.now() + 1500;
    while (!this.engine.vad.isCalibrated && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 50));
      if (sid !== this.sessionId) return;
    }
    if (sid !== this.sessionId || this.fsm.state !== "CALIBRATING") return;
    this.fsm.go("LISTENING", "calibrated");
  }

  private fail(message: string): false {
    this.fsm.go("ERROR", message);
    this.metrics.inc("errors");
    this.cleanupSession(false);
    this.patch({ running: false, banner: { kind: "error", message } });
    return false;
  }

  /** Detiene micrófono, reproducciones, conexiones y temporizadores. */
  async stop(): Promise<void> {
    this.cleanupSession(true);
    this.fsm.forceStop("user");
    this.patch({ running: false, partial: null, speakingTurnId: null, reviewTurnId: null, manualLang: null });
  }

  private cleanupSession(shutdownAudio: boolean): void {
    this.sessionId = null;
    this.runId++;
    this.runAbort?.abort();
    this.runAbort = null;
    this.cancelSpec();
    this.speaker.stop();
    this.engine.setCapture(false);
    if (this.supervisor) clearInterval(this.supervisor);
    this.supervisor = null;
    void this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
    if (shutdownAudio) void this.engine.shutdown();
  }

  pause(reason = "user"): void {
    if (!this.view.running || this.fsm.state === "PAUSED") return;
    this.abortRun("pause");
    this.speaker.stop();
    this.engine.setCapture(false);
    this.fsm.go("PAUSED", reason);
    this.patch({ partial: null, speakingTurnId: null, manualLang: null });
  }

  /** Reanudar tras pausa. Llamar desde un toque. */
  async resume(): Promise<void> {
    if (!this.view.running || !this.sessionId) return;
    this.engine.unlockInGesture();
    await this.engine.resumeContext();
    if (!this.engine.micActive) {
      const ok = await this.restartMic();
      if (!ok) return;
    }
    this.lastSpeechAt = Date.now();
    this.patch({ banner: null });
    if (this.settings.mode === "manual") {
      this.engine.vad.setManual(true);
      this.engine.setCapture(true);
      this.fsm.go("MANUAL_READY", "resume");
    } else {
      await this.calibrateAndListen(this.sessionId);
    }
  }

  private async switchMode(mode: "auto" | "manual"): Promise<void> {
    if (!this.sessionId) return;
    if (this.fsm.state === "PAUSED" || this.fsm.state === "ERROR") {
      this.engine.vad.setManual(mode === "manual");
      return;
    }
    this.abortRun("mode");
    this.speaker.stop();
    if (mode === "manual") {
      this.engine.vad.setManual(true);
      this.engine.setCapture(true);
      this.fsm.go("MANUAL_READY", "mode manual");
    } else {
      await this.calibrateAndListen(this.sessionId);
    }
    this.patch({ partial: null, reviewTurnId: null, manualLang: null });
  }

  private abortRun(reason: string): void {
    this.runId++;
    this.runAbort?.abort();
    this.runAbort = null;
    this.cancelSpec();
    this.awaitingSpec = false;
    this.extensions = 0;
    this.engine.vad.resetUtterance();
    if (this.view.reviewTurnId) {
      // Una revisión pendiente se descarta (si no, quedaría un panel sin efecto tras pausar).
      const id = this.view.reviewTurnId;
      this.audioByTurn.delete(id);
      this.patch({ reviewTurnId: null, turns: this.view.turns.filter((t) => t.id !== id) });
    }
    for (const t of this.view.turns) {
      if (t.status === "transcribing" || t.status === "translating" || t.status === "speaking") {
        const status: TurnStatus = t.translation ? "text_only" : "cancelled";
        this.updateTurn(t.id, { status, error: reason === "pause" ? "" : t.error });
      }
    }
  }

  // ------------------------------------------------------------------ VAD (modo automático)
  private onVad(events: VadEvent[]): void {
    if (this.settings.mode !== "auto" || !this.sessionId) return;
    for (const e of events) {
      const st = this.fsm.state;
      switch (e.type) {
        case "start":
          if (st === "LISTENING") {
            this.fsm.go("SPEECH_DETECTED", "vad start");
            this.extensions = 0;
            this.awaitingSpec = false;
            this.lastSpeechAt = Date.now();
          }
          break;
        case "pause":
          if (st === "SPEECH_DETECTED") {
            this.fsm.go("WAITING_FOR_END_OF_SPEECH", "pause");
            // Con «Ahorro de cuota» no se transcribe por adelantado: una sola petición por frase.
            if (!this.settings.saveQuota) this.launchSpec(e.snapshot);
          }
          break;
        case "resume":
          this.cancelSpec();
          this.awaitingSpec = false;
          this.lastSpeechAt = Date.now();
          if (st === "WAITING_FOR_END_OF_SPEECH") this.fsm.go("SPEECH_DETECTED", "resume");
          this.patch({ partial: null });
          break;
        case "discard":
          this.cancelSpec();
          this.metrics.inc("discardedNoise");
          if (LISTEN_STATES.includes(st)) this.fsm.go("LISTENING", "noise");
          break;
        case "endCandidate":
          this.onEndCandidate();
          break;
      }
    }
  }

  private launchSpec(u: Utterance): void {
    this.cancelSpec();
    const wav = encodeWav(normalizePeak(u.pcm), SAMPLE_RATE);
    const abort = new AbortController();
    const id = ++this.specSeq;
    const t0 = performance.now();
    this.countRequest();
    const promise = transcribe(wav, "auto", glossaryList(this.settings), abort.signal, this.onRetry, false);
    const spec: Spec = { id, abort, promise, result: null, failed: false, requestMs: null, wav, voicedMs: u.voicedMs };
    this.spec = spec;
    promise.then(
      (r) => {
        spec.result = r;
        spec.requestMs = performance.now() - t0;
        if (this.spec?.id !== id) return;
        if (r.text) this.patch({ partial: r.text });
        if (this.awaitingSpec) this.decideAfterSpec();
      },
      () => {
        spec.failed = true;
        if (this.spec?.id === id && this.awaitingSpec) this.finalize();
      },
    );
  }

  private cancelSpec(): void {
    if (this.spec && !this.spec.result && !this.spec.failed) this.spec.abort.abort();
    this.spec = null;
  }

  /** El silencio ha alcanzado el umbral del perfil. */
  private onEndCandidate(): void {
    const st = this.fsm.state;
    if (st !== "WAITING_FOR_END_OF_SPEECH" && st !== "SPEECH_DETECTED") return;
    const prof = SENSITIVITY[this.settings.sensitivity];
    const spec = this.spec;
    if (spec?.result) {
      if (looksIncomplete(spec.result.text) && this.extensions < prof.maxExtensions) {
        this.extensions++;
        this.engine.vad.extend(prof.extendMs);
        return;
      }
      this.finalize();
      return;
    }
    if (spec && !spec.failed && this.extensions < prof.maxExtensions) {
      // La transcripción parcial aún no ha llegado: esperamos un poco más (sin cortar al hablante).
      this.extensions++;
      this.awaitingSpec = true;
      this.engine.vad.extend(prof.extendMs);
      return;
    }
    this.finalize();
  }

  private decideAfterSpec(): void {
    const spec = this.spec;
    if (!spec?.result) return;
    const prof = SENSITIVITY[this.settings.sensitivity];
    if (looksIncomplete(spec.result.text) && this.extensions <= prof.maxExtensions) {
      // Seguimos esperando: la prórroga ya está aplicada en el VAD.
      this.awaitingSpec = false;
      return;
    }
    this.finalize();
  }

  /** Cierra la intervención y lanza el proceso de traducción. */
  private finalize(): void {
    const st = this.fsm.state;
    if (st !== "WAITING_FOR_END_OF_SPEECH" && st !== "SPEECH_DETECTED") return;
    const silence = this.engine.vad.currentSilenceMs;
    const u = this.engine.vad.commit();
    this.awaitingSpec = false;
    if (!u) {
      this.fsm.go("LISTENING", "empty commit");
      return;
    }
    // Antieco + turnos: a partir de aquí no se captura hasta terminar de reproducir.
    this.engine.setCapture(false);
    const now = performance.now();
    this.t.finalizeAt = now;
    this.t.lastVoiceAt = now - silence;
    this.metrics.add("endDetect", silence);
    const spec = this.spec;
    this.spec = null;
    const usable = spec && !spec.failed ? spec : null;
    const wav = usable ? usable.wav : encodeWav(normalizePeak(u.pcm), SAMPLE_RATE);
    void this.runPipeline({ wav, voicedMs: u.voicedMs, forcedLang: null, mode: "auto", segmented: u.segmented, spec: usable });
  }

  // ------------------------------------------------------------------ canal principal
  private async runPipeline(p: {
    wav: ArrayBuffer;
    voicedMs: number;
    forcedLang: Lang | null;
    mode: "auto" | "manual";
    segmented: boolean;
    spec: Spec | null;
  }): Promise<void> {
    const sid = this.sessionId;
    const run = ++this.runId;
    this.runAbort?.abort();
    const abort = new AbortController();
    this.runAbort = abort;
    this.fsm.go("PROCESSING", "finalize");

    const turn: Turn = {
      id: uid(),
      createdAt: Date.now(),
      mode: p.mode,
      forcedLang: p.forcedLang,
      providerLangs: [],
      sourceLang: p.forcedLang ?? "unknown",
      targetLang: p.forcedLang ? OTHER[p.forcedLang] : "none",
      original: "",
      translation: "",
      status: "transcribing",
      notes: "",
      error: "",
      played: false,
      segmented: p.segmented,
    };
    this.addTurn(turn, { wav: p.wav, voicedMs: p.voicedMs });
    this.metrics.inc("turns");

    // 1) Voz → texto (reutiliza la transcripción especulativa si existe)
    let stt: TranscribeResponse;
    try {
      const t0 = performance.now();
      const fresh = () => {
        this.countRequest();
        return transcribe(p.wav, p.forcedLang ?? "auto", glossaryList(this.settings), abort.signal, this.onRetry);
      };
      if (p.spec) {
        try {
          stt = await p.spec.promise;
        } catch {
          // La transcripción anticipada falló: una única petición nueva con el audio completo.
          if (!this.isCurrent(sid, run)) return;
          stt = await fresh();
        }
      } else {
        stt = await fresh();
      }
      this.metrics.add("stt", p.spec?.requestMs ?? performance.now() - t0);
    } catch (e) {
      if (!this.isCurrent(sid, run)) return;
      return this.pipelineError(turn.id, e);
    }
    if (!this.isCurrent(sid, run)) return;
    this.metrics.addUsage(stt.audioSeconds);
    this.noteQuota("stt", stt.quota);
    this.patch({ partial: null });

    const rej = rejectTranscript(stt.text, p.voicedMs);
    if (rej) {
      this.metrics.inc("discardedNoise");
      this.removeTurn(turn.id);
      if (rej === "empty" && p.voicedMs > 700) {
        this.setBanner({ kind: "info", message: "No he entendido la última frase." });
      }
      return this.resumeListening(sid, run, 0);
    }
    if (!p.forcedLang && isEchoOfRecent(stt.text, this.recentOutputs, Date.now())) {
      this.metrics.inc("discardedEcho");
      this.removeTurn(turn.id);
      this.echoStreak++;
      if (this.echoStreak >= 3) {
        this.echoStreak = 0;
        this.pause("echo");
        this.setBanner({
          kind: "warning",
          message: "El micrófono está captando la voz del altavoz. Baja un poco el volumen o continúa en modo manual.",
          action: "manual",
          actionLabel: "Modo manual",
        });
        return;
      }
      return this.resumeListening(sid, run, 0);
    }
    this.echoStreak = 0;

    const providerLang = stt.languages.length === 1 && (stt.languages[0] === "es" || stt.languages[0] === "en") ? (stt.languages[0] as Lang) : null;
    this.updateTurn(turn.id, { original: stt.text, providerLangs: stt.languages, sourceLang: p.forcedLang ?? providerLang ?? "unknown" });

    // Revisión manual antes de traducir
    if (p.mode === "manual" && this.settings.manualReview) {
      this.updateTurn(turn.id, { status: "review" });
      this.fsm.go("REVIEWING", "review");
      this.patch({ reviewTurnId: turn.id });
      return;
    }
    await this.translateAndSpeak(turn.id, stt.text, p.forcedLang, providerLang, sid, run, abort.signal);
  }

  private removeTurn(id: string): void {
    this.audioByTurn.delete(id);
    this.patch({ turns: this.view.turns.filter((t) => t.id !== id) });
  }

  private context(excludeId: string): ContextTurn[] {
    return this.view.turns
      .filter((t) => t.id !== excludeId && (t.status === "done" || t.status === "text_only") && (t.sourceLang === "es" || t.sourceLang === "en"))
      .slice(-3)
      .map((t) => ({ lang: t.sourceLang as Lang, text: t.original }));
  }

  private async translateAndSpeak(
    turnId: string,
    text: string,
    forcedLang: Lang | null,
    providerLang: Lang | null,
    sid: string | null,
    run: number,
    signal: AbortSignal,
  ): Promise<void> {
    this.fsm.go("TRANSLATING", "translate");
    this.updateTurn(turnId, { status: "translating", original: text });
    let tr;
    try {
      const t0 = performance.now();
      this.countRequest();
      tr = await translate(
        {
          text,
          sourceHint: forcedLang ?? providerLang ?? "auto",
          forced: !!forcedLang,
          context: this.context(turnId),
          glossary: glossaryList(this.settings),
        },
        signal,
        this.onRetry,
      );
      this.metrics.add("translate", performance.now() - t0);
      this.metrics.inc("translations");
    } catch (e) {
      if (!this.isCurrent(sid, run)) return;
      return this.pipelineError(turnId, e);
    }
    if (!this.isCurrent(sid, run)) return;
    this.noteQuota("translate", tr.quota);

    if (tr.unintelligible || tr.targetLang === "none") {
      this.updateTurn(turnId, { status: "unintelligible", sourceLang: tr.sourceLang, notes: tr.notes });
      this.setBanner({ kind: "info", message: "No he entendido la última frase." });
      return this.resumeListening(sid, run, 0);
    }
    // Dos señales independientes (voz y texto) que coinciden anulan la ambigüedad.
    const ambiguous = !forcedLang && tr.ambiguous && !(providerLang && providerLang === tr.sourceLang);
    this.updateTurn(turnId, {
      sourceLang: tr.sourceLang,
      targetLang: tr.targetLang,
      translation: tr.translation,
      notes: tr.notes,
      status: ambiguous ? "ambiguous" : "speaking",
    });
    if (ambiguous) {
      // Traducción arriesgada: no se reproduce. Un toque para indicar el idioma correcto.
      return this.resumeListening(sid, run, 0);
    }
    await this.speak(turnId, tr.translation, tr.targetLang, sid, run, true);
  }

  private async speak(turnId: string, text: string, lang: Lang, sid: string | null, run: number, auto: boolean): Promise<void> {
    const turn = this.getTurn(turnId);
    if (!turn) return;
    if (auto && turn.played) {
      // Nunca reproducir automáticamente dos veces la misma intervención.
      return this.resumeListening(sid, run, 0);
    }
    this.engine.setCapture(false);
    this.fsm.go("SPEAKING", "speak");
    this.updateTurn(turnId, { status: "speaking", played: true });
    this.patch({ speakingTurnId: turnId, banner: this.view.banner?.kind === "info" ? null : this.view.banner });
    this.recentOutputs = [...this.recentOutputs.filter((o) => Date.now() - o.at < 15000), { text, at: Date.now() }];

    const opts = {
      rate: this.settings.speechRate,
      boost: this.settings.volumeBoost,
    };
    if (this.settings.releaseMicWhileSpeaking || !auto) {
      // Micrófono liberado: iOS sale del modo llamada (más volumen) y es físicamente imposible el eco.
      this.engine.stopMic();
      this.engine.setAudioSessionType("playback");
    }
    if (auto && !this.engine.micActive) {
      await new Promise(resolve => setTimeout(resolve, 180));
      if (!this.isCurrent(sid, run)) return;
    }
    // Al tocar Repetir, usar inmediatamente la voz predeterminada del sistema.
    let res: PlaybackResult = await this.speaker.play(text, lang, {...opts, systemVoice: !auto});
    if (!this.isCurrent(sid, run)) return;
    if (auto && !res.ok && res.firstAudioAt === null && res.endReason !== "aborted") {
      this.engine.stopMic();
      this.engine.setAudioSessionType("playback");
      await new Promise(resolve => setTimeout(resolve, 200));
      if (!this.isCurrent(sid, run)) return;
      res = await this.speaker.play(text, lang, {...opts, systemVoice:true});
      if (!this.isCurrent(sid, run)) return;
    }
    this.t.playEndAt = performance.now();
    this.patch({ speakingTurnId: null });
    if (res.firstAudioAt && auto && this.t.finalizeAt) {
      this.metrics.add("firstAudio", res.firstAudioAt - this.t.finalizeAt);
      this.metrics.add("total", res.firstAudioAt - this.t.lastVoiceAt);
      this.t.finalizeAt = 0;
    }
    if (res.ok || res.endReason === "aborted") {
      // «aborted» = el usuario ha tocado Interrumpir: no es un error.
      this.updateTurn(turnId, { status: "done" });
      if (res.endReason === "watchdog") this.metrics.inc("errors");
    } else {
      this.metrics.inc("errors");
      this.updateTurn(turnId, { status: "text_only" });
      // Un toque del usuario es lo que más ayuda a iOS a recuperar la voz: «Escuchar» la reproduce
      // dentro de ese toque con la voz predeterminada del sistema.
      this.setBanner({
        kind: "warning",
        message: "No se ha oído la traducción (está en pantalla). Toca Escuchar. Si sigue sin sonar, sube el volumen y revisa si hay auriculares Bluetooth conectados.",
        action: "replay",
        actionLabel: "Escuchar",
        turnId,
      });
    }
    await this.resumeListening(sid, run, this.settings.antiEchoMs);
  }

  /** Vuelve a escuchar tras un margen antieco, con el VAD y los buffers limpios. */
  private async resumeListening(sid: string | null, run: number, marginMs: number): Promise<void> {
    if (!this.isCurrent(sid, run)) return;
    if (this.fsm.state === "PAUSED" || this.fsm.state === "STOPPED") return;
    this.fsm.go("RESUMING", "resume");
    if (marginMs > 0) await new Promise((r) => setTimeout(r, marginMs));
    if (!this.isCurrent(sid, run)) return;
    if (!this.engine.micActive) {
      this.engine.setAudioSessionType("play-and-record");
      try {
        await this.engine.startMic(this.settings.echoCancellation);
      } catch {
        if (!this.isCurrent(sid, run)) return;
        this.fsm.go("ERROR", "mic restart");
        this.setBanner({ kind: "error", message: "No puedo acceder al micrófono.", action: "retry_mic", actionLabel: "Reintentar" });
        return;
      }
      if (!this.isCurrent(sid, run)) return;
    }
    if (this.engine.contextState !== "running") {
      const resumed = await Promise.race([this.engine.resumeContext(), new Promise<boolean>(r => setTimeout(()=>r(false),1500))]);
      if (!this.isCurrent(sid, run)) return;
      if (!resumed) {
        this.pause("background");
        this.setBanner({kind:"warning",message:"Toca para reactivar el micrófono.",action:"resume_audio",actionLabel:"Activar sonido"});
        return;
      }
    }
    this.engine.vad.resetUtterance();
    this.engine.vad.setManual(this.settings.mode === "manual");
    this.engine.setCapture(true);
    this.runAbort = null;
    this.extensions = 0;
    this.patch({ manualLang: null });
    if (this.settings.mode === "manual") this.fsm.go("MANUAL_READY", "ready");
    else this.fsm.go("LISTENING", "listening");
    if (this.t.playEndAt) {
      this.metrics.add("resume", performance.now() - this.t.playEndAt);
      this.t.playEndAt = 0;
    }
    this.lastSpeechAt = Date.now();
  }

  private pipelineError(turnId: string, e: unknown): void {
    const err = e instanceof ApiError ? e : new ApiError("unknown", "Ha ocurrido un error.", false, 0);
    if (err.code === "aborted") return;
    this.metrics.inc("errors");
    const t = this.getTurn(turnId);
    this.updateTurn(turnId, { status: t?.translation ? "text_only" : "failed", error: err.userMessage });
    if (QUOTA_CODES.includes(err.code)) {
      // Cuota gratuita agotada (o límite por minuto): se pausa para no seguir enviando peticiones
      // que Groq rechazaría. Nunca se cambia a otro proveedor. Frases funciona sin conexión a Groq.
      this.pause("quota");
      this.setBanner(
        err.code === "provider_rate" || err.code === "burst_limit"
          ? { kind: "warning", message: err.userMessage, action: "resume_audio", actionLabel: "Reanudar" }
          : { kind: "error", message: err.userMessage, action: "phrases", actionLabel: "Abrir Frases" },
      );
      return;
    }
    if (err.code === "provider_auth" || err.code === "server_not_configured") {
      this.pause("config");
      this.setBanner({ kind: "error", message: err.userMessage, action: "phrases", actionLabel: "Abrir Frases" });
      return;
    }
    const manualHint = this.settings.mode === "auto";
    this.setBanner({
      kind: "error",
      message: err.userMessage || "Se ha perdido la conexión.",
      ...(manualHint && err.status !== 401 ? { action: "manual" as const, actionLabel: "Continuar en modo manual" } : {}),
    });
    if (err.status === 401) {
      this.pause("auth");
      this.setBanner({ kind: "error", message: err.userMessage, action: "access", actionLabel: "Cambiar código" });
      return;
    }
    void this.resumeListening(this.sessionId, this.runId, 0);
  }

  // ------------------------------------------------------------------ modo manual
  /** Pulsar botón de idioma. Llamar desde el gesto. */
  async manualPress(lang: Lang): Promise<void> {
    this.manualHeld = true;
    if (!this.view.running) {
      const ok = await this.start();
      if (!ok) return;
      if (this.settings.manualStyle === "hold" && !this.manualHeld) return;
    } else {
      this.engine.unlockInGesture();
    }
    const st = this.fsm.state;
    if (st === "MANUAL_RECORDING") {
      if (this.settings.manualStyle === "toggle") await this.manualRelease(true);
      return;
    }
    if (st === "SPEAKING" || st === "RESUMING") {
      // Interrumpir la reproducción para hablar (el VAD y el pre-roll se limpian en abortRun).
      this.abortRun("barge");
      this.speaker.stop();
      this.patch({ speakingTurnId: null });
      if (this.fsm.state === "SPEAKING") this.fsm.go("RESUMING", "barge");
      this.fsm.go("MANUAL_READY", "barge");
    }
    if (this.fsm.state === "REVIEWING" && this.view.reviewTurnId) {
      this.removeTurn(this.view.reviewTurnId);
      this.patch({ reviewTurnId: null });
      this.fsm.go("MANUAL_READY", "review discarded");
    }
    if (this.fsm.state === "PAUSED" || this.fsm.state === "ERROR") await this.resume();
    if (this.fsm.state !== "MANUAL_READY") return;
    if (this.settings.manualStyle === "hold" && !this.manualHeld) return;
    this.engine.vad.setManual(true);
    this.engine.setCapture(true);
    this.engine.vad.beginManual();
    this.fsm.go("MANUAL_RECORDING", `manual ${lang}`);
    this.patch({ manualLang: lang, banner: null });
  }

  /** Soltar (modo mantener) o segundo toque (modo pulsar). */
  async manualRelease(fromToggle = false): Promise<void> {
    this.manualHeld = false;
    if (this.fsm.state !== "MANUAL_RECORDING") return;
    if (this.settings.manualStyle === "toggle" && !fromToggle) return;
    const lang = this.view.manualLang;
    const u = this.engine.vad.endManual();
    this.engine.setCapture(false);
    if (!u || !lang || u.durationMs < 350 || u.voicedMs < 120) {
      this.engine.setCapture(true);
      this.fsm.go("MANUAL_READY", "too short");
      this.patch({
        manualLang: null,
        banner: { kind: "info", message: this.settings.manualStyle === "hold" ? "Mantén pulsado mientras hablas." : "No he oído nada. Pulsa, habla y pulsa otra vez." },
      });
      return;
    }
    this.t.finalizeAt = performance.now();
    this.t.lastVoiceAt = this.t.finalizeAt;
    const wav = encodeWav(normalizePeak(u.pcm), SAMPLE_RATE);
    await this.runPipeline({ wav, voicedMs: u.voicedMs, forcedLang: lang, mode: "manual", segmented: false, spec: null });
  }

  /** Revisión: traducir y reproducir el texto (editado). */
  async submitReview(turnId: string, text: string): Promise<void> {
    const t = this.getTurn(turnId);
    if (!t || this.fsm.state !== "REVIEWING") return;
    this.engine.unlockInGesture();
    const clean = text.trim();
    this.patch({ reviewTurnId: null });
    if (!clean) {
      this.removeTurn(turnId);
      return this.resumeListening(this.sessionId, this.runId, 0);
    }
    const abort = new AbortController();
    this.runAbort = abort;
    await this.translateAndSpeak(turnId, clean, t.forcedLang, null, this.sessionId, this.runId, abort.signal);
  }

  cancelReview(turnId: string): void {
    if (this.fsm.state !== "REVIEWING") return;
    this.removeTurn(turnId);
    this.patch({ reviewTurnId: null });
    void this.resumeListening(this.sessionId, this.runId, 0);
  }

  // ------------------------------------------------------------------ acciones sobre turnos
  private canRunSideAction(): boolean {
    return ["LISTENING", "MANUAL_READY", "PAUSED", "SPEAKING", "RESUMING"].includes(this.fsm.state);
  }

  /** Interrumpe la traducción en curso y vuelve a escuchar. */
  interrupt(): void {
    if (this.fsm.state === "SPEAKING") this.speaker.stop();
  }

  /** Repetir una traducción (iniciado por el usuario). */
  async replay(turnId: string): Promise<void> {
    const t = this.getTurn(turnId);
    if (!t || !t.translation || (t.targetLang !== "es" && t.targetLang !== "en")) return;
    if (!this.view.running) {
      const ok = await this.start();
      if (!ok) return;
    }
    this.engine.unlockInGesture();
    if (!this.canRunSideAction()) return;
    this.abortRun("replay");
    this.speaker.stop();
    const run = ++this.runId;
    if (this.fsm.state === "RESUMING") this.fsm.go(this.settings.mode === "manual" ? "MANUAL_READY" : "LISTENING", "replay");
    await this.speak(turnId, t.translation, t.targetLang, this.sessionId, run, false);
  }

  /** Corrige el idioma de origen con un toque y vuelve a traducir sin volver a grabar. */
  async correctLanguage(turnId: string, lang: Lang): Promise<void> {
    const t = this.getTurn(turnId);
    if (!t) return;
    if (!this.view.running) {
      const ok = await this.start();
      if (!ok) return;
    }
    this.engine.unlockInGesture();
    if (!this.canRunSideAction()) return;
    this.abortRun("correct");
    this.speaker.stop();
    const sid = this.sessionId;
    const run = ++this.runId;
    const abort = new AbortController();
    this.runAbort = abort;
    this.engine.setCapture(false);
    if (this.fsm.state === "SPEAKING" || this.fsm.state === "RESUMING") this.fsm.go("PAUSED", "correct");
    this.fsm.go("TRANSLATING", "correct");
    this.updateTurn(turnId, { status: "translating", forcedLang: lang, played: false, error: "" });
    let text = t.original;
    const audio = this.audioByTurn.get(turnId);
    // Si el reconocedor no transcribió en ese idioma, se re-transcribe el MISMO audio guardado.
    if (audio && !t.providerLangs.includes(lang)) {
      try {
        this.countRequest();
        const stt = await transcribe(audio.wav, lang, glossaryList(this.settings), abort.signal, this.onRetry);
        if (!this.isCurrent(sid, run)) return;
        this.metrics.addUsage(stt.audioSeconds);
        this.noteQuota("stt", stt.quota);
        if (stt.text) text = stt.text;
      } catch (e) {
        if (!this.isCurrent(sid, run)) return;
        return this.pipelineError(turnId, e);
      }
    }
    await this.translateAndSpeak(turnId, text, lang, lang, sid, run, abort.signal);
  }

  clearHistory(): void {
    this.audioByTurn.clear();
    this.patch({ turns: this.view.turns.filter((t) => t.status === "speaking" || t.status === "translating" || t.status === "transcribing" || t.status === "review") });
  }

  // ------------------------------------------------------------------ recuperación
  async handleBannerAction(a: BannerAction): Promise<void> {
    if (a === "replay") {
      const id = this.view.banner?.turnId;
      this.patch({ banner: null });
      if (id) await this.replay(id);
      return;
    }
    if (a === "resume_audio") {
      this.engine.unlockInGesture();
      const ok = await this.engine.resumeContext();
      if (ok) this.patch({ banner: null });
      if (this.view.running && this.fsm.state === "PAUSED") await this.resume();
      return;
    }
    if (a === "manual") {
      this.patch({ banner: null });
      return; // la interfaz cambia el ajuste a modo manual (applySettings hace el resto)
    }
    if (a === "retry_mic") {
      this.engine.unlockInGesture();
      if (this.view.running) await this.restartMic();
      else await this.start();
      return;
    }
    this.patch({ banner: null });
  }

  private async restartMic(): Promise<boolean> {
    if (!this.sessionId) return false;
    const sid = this.sessionId;
    try {
      this.metrics.inc("reconnects");
      await this.engine.startMic(this.settings.echoCancellation);
      if (sid !== this.sessionId) return false;
      this.patch({ caps: { ...this.engine.caps } });
      const st = this.fsm.state;
      if (st === "MANUAL_READY" || st === "MANUAL_RECORDING") {
        this.engine.vad.setManual(true);
        this.engine.setCapture(true);
        if (st === "MANUAL_RECORDING") this.fsm.go("MANUAL_READY", "mic restarted");
      } else if (LISTEN_STATES.includes(st) || st === "RECOVERING" || st === "ERROR" || st === "CALIBRATING") {
        await this.calibrateAndListen(sid);
      }
      return true;
    } catch {
      this.setBanner({ kind: "error", message: "No puedo acceder al micrófono.", action: "retry_mic", actionLabel: "Reintentar" });
      return false;
    }
  }

  private async recover(reason: string): Promise<void> {
    if (!this.sessionId || this.fsm.state === "RECOVERING") return;
    const now = Date.now();
    this.recoverTimes = [...this.recoverTimes.filter((t) => now - t < 60_000), now];
    this.metrics.inc("errors");
    this.abortRun("recover");
    this.speaker.stop();
    this.engine.setCapture(false);
    if (!this.fsm.go("RECOVERING", reason)) this.fsm.go("ERROR", reason);
    if (this.recoverTimes.length > 3) {
      this.fsm.go("ERROR", "too many recoveries");
      this.setBanner({
        kind: "error",
        message: "El modo automático no se recupera. Puedes continuar en modo manual.",
        action: "manual",
        actionLabel: "Modo manual",
      });
      return;
    }
    const sid = this.sessionId;
    if (!this.engine.micActive) {
      try {
        this.metrics.inc("reconnects");
        await this.engine.startMic(this.settings.echoCancellation);
        this.patch({ caps: { ...this.engine.caps } });
      } catch {
        if (sid !== this.sessionId) return;
        this.fsm.go("ERROR", "mic");
        this.setBanner({ kind: "error", message: "No puedo acceder al micrófono.", action: "retry_mic", actionLabel: "Reintentar" });
        return;
      }
    }
    await this.engine.resumeContext();
    if (sid !== this.sessionId) return;
    if (this.engine.contextState !== "running") {
      this.setBanner({ kind: "warning", message: "Pulsa para recuperar el sonido.", action: "resume_audio", actionLabel: "Activar sonido" });
    }
    if (this.settings.mode === "manual") {
      this.engine.vad.setManual(true);
      this.engine.setCapture(true);
      this.fsm.go("MANUAL_READY", "recovered");
    } else {
      await this.calibrateAndListen(sid);
    }
  }

  private startSupervisor(): void {
    if (this.supervisor) clearInterval(this.supervisor);
    this.supervisor = setInterval(() => this.supervise(), 1000);
  }

  private supervise(): void {
    if (!this.sessionId) return;
    const st = this.fsm.state;
    const limit = STATE_TIMEOUT[st];
    if (limit && this.fsm.age > limit) {
      void this.recover(`timeout ${st}`);
      return;
    }
    if (st === "SPEAKING" && this.fsm.age > 90_000) {
      void this.recover("speaking too long");
      return;
    }
    const capturing = LISTEN_STATES.includes(st) || st === "MANUAL_READY" || st === "MANUAL_RECORDING";
    if (capturing && !this.engine.micActive) {
      void this.recover("mic lost");
      return;
    }
    if (capturing && !this.engine.captureOpen) {
      // Estado de escucha inconsistente: se reabre la captura.
      this.engine.setCapture(true);
    }
    if (capturing && this.engine.contextState !== "running" && this.view.banner?.action !== "resume_audio") {
      this.setBanner({ kind: "warning", message: "Pulsa para recuperar el sonido.", action: "resume_audio", actionLabel: "Activar sonido" });
    }
    if (st === "LISTENING" && this.settings.autoPauseMin > 0 && Date.now() - this.lastSpeechAt > this.settings.autoPauseMin * 60_000) {
      this.pause("idle");
      this.setBanner({ kind: "info", message: "Pausado tras un rato sin conversación para ahorrar batería. Pulsa Reanudar para seguir." });
    }
  }

  private onEngineIssue(i: EngineIssue): void {
    if (!this.sessionId) return;
    if (i === "mic_ended") {
      void this.recover("mic ended");
      return;
    }
    if (i !== "context_interrupted" && i !== "context_suspended") return;
    // Al hablar se libera el micrófono y iOS cambia la sesión de audio: el AudioContext puede quedar
    // «interrupted» un momento. La voz del iPhone (speechSynthesis) no depende de él, así que NO se corta.
    // Al volver a escuchar, resumeListening() lo reanuda y solo avisa si no lo consigue.
    const listening: State[] = ["LISTENING", "MANUAL_READY", "MANUAL_RECORDING", "SPEECH_DETECTED", "WAITING_FOR_END_OF_SPEECH"];
    if (!listening.includes(this.fsm.state)) return;
    void this.engine.resumeContext().then((ok) => {
      if (!ok && this.sessionId) {
        this.setBanner({ kind: "warning", message: "Pulsa para recuperar el sonido.", action: "resume_audio", actionLabel: "Activar sonido" });
      }
    });
  }


  private onVisibility = (): void => {
    if (document.visibilityState === "hidden") {
      if (this.view.running && this.fsm.state !== "PAUSED") {
        this.wasRunningBeforeHide = true;
        this.pause("background");
      }
    } else if (this.wasRunningBeforeHide && this.view.running) {
      this.wasRunningBeforeHide = false;
      void this.requestWakeLock();
      this.setBanner({ kind: "info", message: "Conversación en pausa mientras la app estaba en segundo plano.", action: "resume_audio", actionLabel: "Continuar" });
    }
  };
  private onOnline = (): void => {
    this.patch({ online: true });
    if (this.view.banner?.message === "No hay conexión a internet.") this.setBanner(null);
  };
  private onOffline = (): void => {
    this.patch({ online: false });
    this.setBanner({ kind: "error", message: "No hay conexión a internet." });
  };

  private async requestWakeLock(): Promise<void> {
    try {
      const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
      if (nav.wakeLock && document.visibilityState === "visible") this.wakeLock = await nav.wakeLock.request("screen");
    } catch {
      /* no disponible: la pantalla puede apagarse según los ajustes del iPhone */
    }
  }

  // ------------------------------------------------------------------ comprobación inicial
  /** Paso 1: micrófono. Llamar desde un toque. Graba `ms` y mide nivel y voz real. */
  async preflightMic(ms = 3000): Promise<{ ok: boolean; peakDb: number; voicedMs: number; error?: string }> {
    if (this.view.running) await this.stop();
    this.engine.unlockInGesture();
    try {
      if (!this.engine.micActive) await this.engine.startMic(this.settings.echoCancellation);
    } catch (e) {
      const name = e instanceof DOMException ? e.name : "";
      return {
        ok: false,
        peakDb: -100,
        voicedMs: 0,
        error:
          name === "NotAllowedError"
            ? "Safari no tiene permiso para el micrófono. Ve a Ajustes › Apps › Safari › Micrófono y elige «Permitir», o «Preguntar» y vuelve a probar."
            : "No puedo acceder al micrófono.",
      };
    }
    this.patch({ caps: { ...this.engine.caps } });
    const pcm = await this.engine.recordTest(ms);
    let peak = 0;
    let voiced = 0;
    const probe = new Vad();
    for (let i = 0; i + 320 <= pcm.length; i += 320) {
      const fr = pcm.subarray(i, i + 320);
      for (let j = 0; j < fr.length; j++) peak = Math.max(peak, Math.abs(fr[j] ?? 0));
      const f = probe.features(fr);
      if (f.energyDb > -45 && f.bandRatio > 0.3) voiced += 20;
    }
    const peakDb = 20 * Math.log10(peak + 1e-9);
    return { ok: peakDb > -40 && voiced >= 300, peakDb, voicedMs: voiced };
  }

  /**
   * Paso 2: altavoz con el micrófono activo (condición real). Llamar desde un toque.
   * releaseMic=true prueba el modo «liberar micrófono al hablar».
   */
  async preflightSpeaker(releaseMic: boolean): Promise<PlaybackResult[]> {
    this.engine.unlockInGesture();
    if (releaseMic) {
      this.engine.stopMic();
      this.engine.setAudioSessionType("playback");
    } else if (!this.engine.micActive) {
      try {
        await this.engine.startMic(this.settings.echoCancellation);
      } catch {
        /* la prueba de voz sigue sin micrófono */
      }
    }
    await waitForVoices();
    const opts = { rate: this.settings.speechRate, boost: this.settings.volumeBoost };
    const a = await this.speaker.play("Hello, I am TalkBridge. I will translate for you.", "en", opts);
    const b = await this.speaker.play("Hola, soy TalkBridge. Voy a traducir por ti.", "es", opts);
    return [a, b];
  }

  /** Cierra la comprobación: libera el micrófono hasta que empiece la conversación. */
  endPreflight(): void {
    this.speaker.stop();
    this.engine.stopMic();
    this.engine.setAudioSessionType("play-and-record");
  }

  // ------------------------------------------------------------------ pruebas
  async testMicrophone(): Promise<{ peakDb: number; played: boolean }> {
    this.engine.unlockInGesture();
    const startedHere = !this.view.running;
    if (startedHere) {
      const ok = await this.start();
      if (!ok) return { peakDb: -100, played: false };
    }
    this.pause("test");
    const pcm = await this.engine.recordTest(3000);
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i] ?? 0));
    await this.speaker.playPcm(normalizePeak(pcm, 0.8), SAMPLE_RATE, this.settings.volumeBoost);
    if (startedHere) await this.stop();
    return { peakDb: 20 * Math.log10(peak + 1e-9), played: true };
  }

  async testSpeaker(): Promise<PlaybackResult[]> {
    this.engine.unlockInGesture();
    // Con la conversación activa se pausa: la prueba no debe traducirse a sí misma.
    this.pause("test");
    await waitForVoices();
    const opts = { rate: this.settings.speechRate, boost: this.settings.volumeBoost };
    const a = await this.speaker.play("Hello, this is a test of the English voice.", "en", opts);
    const b = await this.speaker.play("Hola, esta es una prueba de la voz en español.", "es", opts);
    return [a, b];
  }

  dispose(): void {
    void this.stop();
    if (typeof window !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibility);
      window.removeEventListener("online", this.onOnline);
      window.removeEventListener("offline", this.onOffline);
    }
  }
}

