/**
 * Máquina de estados determinista de la sesión de conversación.
 * Solo se permiten las transiciones declaradas; cualquier otra se rechaza y se registra.
 */

export type State =
  | "IDLE"
  | "INITIALIZING"
  | "REQUESTING_PERMISSION"
  | "CALIBRATING"
  | "LISTENING"
  | "SPEECH_DETECTED"
  | "WAITING_FOR_END_OF_SPEECH"
  | "PROCESSING"
  | "TRANSLATING"
  | "SPEAKING"
  | "RESUMING"
  | "PAUSED"
  | "MANUAL_READY"
  | "MANUAL_RECORDING"
  | "REVIEWING"
  | "RECOVERING"
  | "ERROR"
  | "STOPPED";

const ANY_ACTIVE: State[] = ["PAUSED", "RECOVERING", "ERROR", "STOPPED"];

export const TRANSITIONS: Record<State, readonly State[]> = {
  IDLE: ["INITIALIZING", "STOPPED"],
  STOPPED: ["INITIALIZING", "IDLE"],
  INITIALIZING: ["REQUESTING_PERMISSION", "CALIBRATING", "MANUAL_READY", "ERROR", "STOPPED"],
  REQUESTING_PERMISSION: ["CALIBRATING", "MANUAL_READY", "ERROR", "STOPPED"],
  CALIBRATING: ["LISTENING", "MANUAL_READY", ...ANY_ACTIVE],
  LISTENING: ["SPEECH_DETECTED", "MANUAL_READY", "TRANSLATING", "SPEAKING", "CALIBRATING", ...ANY_ACTIVE],
  SPEECH_DETECTED: ["WAITING_FOR_END_OF_SPEECH", "LISTENING", "PROCESSING", "MANUAL_READY", ...ANY_ACTIVE],
  WAITING_FOR_END_OF_SPEECH: ["SPEECH_DETECTED", "PROCESSING", "LISTENING", "MANUAL_READY", ...ANY_ACTIVE],
  PROCESSING: ["TRANSLATING", "LISTENING", "MANUAL_READY", "REVIEWING", "RESUMING", ...ANY_ACTIVE],
  TRANSLATING: ["SPEAKING", "RESUMING", "LISTENING", "MANUAL_READY", "REVIEWING", ...ANY_ACTIVE],
  SPEAKING: ["RESUMING", ...ANY_ACTIVE],
  RESUMING: ["LISTENING", "MANUAL_READY", "CALIBRATING", ...ANY_ACTIVE],
  PAUSED: ["LISTENING", "CALIBRATING", "MANUAL_READY", "TRANSLATING", "SPEAKING", "RECOVERING", "ERROR", "STOPPED"],
  MANUAL_READY: ["MANUAL_RECORDING", "LISTENING", "CALIBRATING", "TRANSLATING", "SPEAKING", ...ANY_ACTIVE],
  MANUAL_RECORDING: ["PROCESSING", "MANUAL_READY", ...ANY_ACTIVE],
  REVIEWING: ["TRANSLATING", "MANUAL_READY", "LISTENING", ...ANY_ACTIVE],
  RECOVERING: ["LISTENING", "CALIBRATING", "MANUAL_READY", "PAUSED", "ERROR", "STOPPED"],
  ERROR: ["INITIALIZING", "RECOVERING", "MANUAL_READY", "LISTENING", "CALIBRATING", "STOPPED", "PAUSED"],
};

export interface Transition {
  from: State;
  to: State;
  at: number;
  reason: string;
}

export class StateMachine {
  private _state: State = "IDLE";
  private _since = 0;
  readonly log: Transition[] = [];
  rejected = 0;
  onChange: (t: Transition) => void = () => {};

  constructor(private now: () => number = () => Date.now()) {
    this._since = now();
  }

  get state(): State {
    return this._state;
  }
  /** ms en el estado actual. */
  get age(): number {
    return this.now() - this._since;
  }

  can(to: State): boolean {
    return to === this._state || TRANSITIONS[this._state].includes(to);
  }

  /** Intenta transicionar. Devuelve false (y no cambia nada) si la transición no es válida. */
  go(to: State, reason = ""): boolean {
    if (to === this._state) return true;
    if (!TRANSITIONS[this._state].includes(to)) {
      this.rejected++;
      if (typeof console !== "undefined") console.warn(`[fsm] transición rechazada ${this._state} → ${to} (${reason})`);
      return false;
    }
    const t: Transition = { from: this._state, to, at: this.now(), reason };
    this._state = to;
    this._since = t.at;
    this.log.push(t);
    if (this.log.length > 200) this.log.shift();
    this.onChange(t);
    return true;
  }

  /** Salida de emergencia: STOPPED siempre es alcanzable. */
  forceStop(reason = "stop"): void {
    if (this._state === "STOPPED") return;
    const t: Transition = { from: this._state, to: "STOPPED", at: this.now(), reason };
    this._state = "STOPPED";
    this._since = t.at;
    this.log.push(t);
    this.onChange(t);
  }
}

/** Tiempo máximo por estado (ms). Lo usa el supervisor. null = sin límite. */
export const STATE_TIMEOUT: Partial<Record<State, number>> = {
  INITIALIZING: 20_000,
  REQUESTING_PERMISSION: 90_000,
  CALIBRATING: 4_000,
  SPEECH_DETECTED: 35_000,
  WAITING_FOR_END_OF_SPEECH: 12_000,
  PROCESSING: 25_000,
  TRANSLATING: 30_000,
  RESUMING: 4_000,
  MANUAL_RECORDING: 65_000,
  RECOVERING: 10_000,
};
