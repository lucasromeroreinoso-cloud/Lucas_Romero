/** Métricas de rendimiento. Solo números: nunca se guarda contenido de las conversaciones. */

export type MetricKey = "endDetect" | "stt" | "translate" | "firstAudio" | "total" | "resume";

export const METRIC_LABEL: Record<MetricKey, string> = {
  endDetect: "Detección de final de frase",
  stt: "Reconocimiento",
  translate: "Traducción",
  firstAudio: "Hasta primer audio (desde fin de frase)",
  total: "Total (fin de voz → voz traducida)",
  resume: "Recuperación de escucha",
};

export interface MetricsSnapshot {
  samples: Record<MetricKey, number[]>;
  errors: number;
  reconnects: number;
  retries: number;
  discardedNoise: number;
  discardedEcho: number;
  turns: number;
  audioSeconds: number;
  /** Peticiones enviadas a Groq desde este iPhone (reconocimiento + traducción + reintentos). */
  groqRequests: number;
  translations: number;
}

const STORAGE = "tb.metrics.v1";
const MAX = 200;

export function emptyMetrics(): MetricsSnapshot {
  return {
    samples: { endDetect: [], stt: [], translate: [], firstAudio: [], total: [], resume: [] },
    errors: 0,
    reconnects: 0,
    retries: 0,
    discardedNoise: 0,
    discardedEcho: 0,
    turns: 0,
    audioSeconds: 0,
    groqRequests: 0,
    translations: 0,
  };
}

export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx] ?? null;
}

export class Metrics {
  data: MetricsSnapshot;
  constructor() {
    this.data = emptyMetrics();
    if (typeof localStorage !== "undefined") {
      try {
        const raw = localStorage.getItem(STORAGE);
        if (raw) {
          const saved = JSON.parse(raw) as Partial<MetricsSnapshot>;
          const base = emptyMetrics();
          this.data = { ...base, ...saved, samples: { ...base.samples, ...(saved.samples ?? {}) } };
        }
      } catch {
        /* ignorar */
      }
    }
  }
  add(k: MetricKey, ms: number): void {
    if (!Number.isFinite(ms) || ms < 0 || ms > 120_000) return;
    const arr = this.data.samples[k];
    arr.push(Math.round(ms));
    if (arr.length > MAX) arr.shift();
    this.save();
  }
  inc(k: "errors" | "reconnects" | "retries" | "discardedNoise" | "discardedEcho" | "turns" | "translations" | "groqRequests", n = 1): void {
    this.data[k] += n;
    this.save();
  }
  addUsage(audioSeconds: number): void {
    this.data.audioSeconds += audioSeconds;
    this.save();
  }
  /** Mediana siempre que haya datos; p95 solo con al menos 10 muestras. */
  summary(k: MetricKey): { n: number; p50: number | null; p95: number | null } {
    const a = this.data.samples[k];
    return { n: a.length, p50: percentile(a, 50), p95: a.length >= 10 ? percentile(a, 95) : null };
  }
  reset(): void {
    this.data = emptyMetrics();
    this.save();
  }
  private save(): void {
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(STORAGE, JSON.stringify(this.data));
    } catch {
      /* ignorar */
    }
  }
}
