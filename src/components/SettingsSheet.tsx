"use client";

import { useState, type ReactNode } from "react";
import type { Controller, View } from "@/lib/core/controller";
import type { Settings, Sensitivity } from "@/lib/core/settings";
import { SENSITIVITY } from "@/lib/core/settings";
import { METRIC_LABEL, type MetricKey } from "@/lib/core/metrics";
import { Icon } from "./Icon";
import { Segmented, Toggle } from "./Parts";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-5">
      <h3 className="mb-2 px-1 text-[12px] font-semibold uppercase tracking-wider text-muted">{title}</h3>
      <div className="rounded-2xl border border-line bg-surface px-4 py-2">{children}</div>
    </section>
  );
}

function Range({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="block py-2.5">
      <span className="flex justify-between text-[15px]">
        <span>{label}</span>
        <span className="tabular-nums text-muted">{format(value)}</span>
      </span>
      <input
        type="range"
        className="mt-2 w-full"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

export function SettingsSheet({
  ctrl,
  view,
  settings,
  onChange,
  onClose,
  onChangeCode,
  onPreflight,
}: {
  ctrl: Controller;
  view: View;
  settings: Settings;
  onChange: (s: Settings) => void;
  onClose: () => void;
  onChangeCode: () => void;
  onPreflight: () => void;
}) {
  const [tab, setTab] = useState<"settings" | "diag">("settings");
  const [, force] = useState(0);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => onChange({ ...settings, [k]: v });

  const m = ctrl.metrics;
  const keys: MetricKey[] = ["endDetect", "stt", "translate", "firstAudio", "total", "resume"];
  const fmt = (v: number | null) => (v === null ? "—" : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v} ms`);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-ink">
      <header className="safe-top flex items-center justify-between border-b border-line px-4 pb-3">
        <h2 className="text-[20px] font-bold tracking-tight">Ajustes</h2>
        <button className="rounded-full bg-surface p-2" onClick={onClose} aria-label="Cerrar">
          <Icon name="close" />
        </button>
      </header>
      <div className="px-4 pt-3">
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { value: "settings", label: "Preferencias" },
            { value: "diag", label: "Diagnóstico" },
          ]}
        />
      </div>

      <div className="safe-bottom flex-1 overflow-y-auto px-4 pt-4">
        {tab === "settings" ? (
          <>
            <Section title="Detección de final de frase">
              <div className="py-2">
                <Segmented<Sensitivity>
                  value={settings.sensitivity}
                  onChange={(v) => set("sensitivity", v)}
                  options={(Object.keys(SENSITIVITY) as Sensitivity[]).map((k) => ({ value: k, label: SENSITIVITY[k].label }))}
                />
                <p className="mt-2 text-[12px] text-muted">
                  Silencio antes de traducir: {SENSITIVITY[settings.sensitivity].endSilenceMs + settings.silenceOffsetMs} ms. Si la frase parece
                  incompleta («quería saber…») espera un poco más automáticamente.
                </p>
              </div>
              <Range
                label="Ajuste fino del silencio"
                value={settings.silenceOffsetMs}
                min={-300}
                max={700}
                step={50}
                format={(v) => `${v > 0 ? "+" : ""}${v} ms`}
                onChange={(v) => set("silenceOffsetMs", v)}
              />
              <Range
                label="Margen antieco tras hablar"
                value={settings.antiEchoMs}
                min={0}
                max={1200}
                step={50}
                format={(v) => `${v} ms`}
                onChange={(v) => set("antiEchoMs", v)}
              />
              <Range
                label="Pausa automática sin conversación"
                value={settings.autoPauseMin}
                min={0}
                max={30}
                step={1}
                format={(v) => (v === 0 ? "nunca" : `${v} min`)}
                onChange={(v) => set("autoPauseMin", v)}
              />
            </Section>

            <Section title="Modo manual">
              <div className="py-2">
                <Segmented
                  value={settings.manualStyle}
                  onChange={(v) => set("manualStyle", v)}
                  options={[
                    { value: "toggle", label: "Pulsar / pulsar" },
                    { value: "hold", label: "Mantener pulsado" },
                  ]}
                />
              </div>
              <Toggle
                checked={settings.manualReview}
                onChange={(v) => set("manualReview", v)}
                label="Revisar el texto antes de reproducir"
                hint="Muestra el texto reconocido para corregirlo y el botón «Traducir y reproducir»."
              />
            </Section>

            <Section title="Voz">
              <div className="py-2">
                <Segmented
                  value={ctrl.neuralAvailable ? settings.ttsEngine : "native"}
                  onChange={(v) => ctrl.neuralAvailable && set("ttsEngine", v)}
                  options={[
                    { value: "native", label: "Voz del iPhone (gratis)" },
                    { value: "neural", label: ctrl.neuralAvailable ? "Neural (de pago)" : "Neural (desactivada)" },
                  ]}
                />
                <p className="mt-2 text-[12px] text-muted">
                  La voz del iPhone es instantánea, gratuita y funciona sin datos. La voz neural de OpenAI tiene coste y está desactivada en el
                  servidor salvo que la autorices expresamente (variable ENABLE_NEURAL_TTS en Vercel). Consejo: en Ajustes del iPhone › Accesibilidad ›
                  Contenido leído › Voces puedes descargar voces «mejoradas» en inglés (Reino Unido) y español (España).
                </p>
              </div>
              <Toggle
                checked={settings.neuralFallback && ctrl.neuralAvailable}
                onChange={(v) => ctrl.neuralAvailable && set("neuralFallback", v)}
                label="Respaldo con voz neural si falla la del iPhone"
                hint={ctrl.neuralAvailable ? "De pago. Desactivado por defecto." : "No disponible: la voz neural está desactivada en el servidor."}
              />
              <Range label="Velocidad" value={settings.speechRate} min={0.7} max={1.3} step={0.05} format={(v) => `${v.toFixed(2)}×`} onChange={(v) => set("speechRate", v)} />
            </Section>

            <Section title="Pantalla">
              <Toggle checked={settings.showOriginal} onChange={(v) => set("showOriginal", v)} label="Mostrar también el texto original" />
              <Toggle
                checked={settings.faceToFace}
                onChange={(v) => set("faceToFace", v)}
                label="Modo cara a cara"
                hint="Divide la pantalla: la mitad superior, girada, para tu interlocutor."
              />
            </Section>

            <Section title="Audio avanzado">
              <Toggle
                checked={settings.releaseMicWhileSpeaking}
                onChange={(v) => set("releaseMicWhileSpeaking", v)}
                label="Más volumen (soltar el micrófono al hablar)"
                hint="Si la voz suena baja en el iPhone, actívalo. La app suelta el micrófono mientras habla y lo recupera después (unas décimas más de espera)."
              />
              <Toggle
                checked={settings.echoCancellation}
                onChange={(v) => set("echoCancellation", v)}
                label="Cancelación de eco del sistema"
                hint="Recomendado. Si la voz suena muy baja con el micrófono activo, prueba a desactivarlo: la app sigue sin escuchar mientras habla."
              />
            </Section>

            <Section title="Vocabulario técnico (opcional)">
              <textarea
                value={settings.glossary}
                onChange={(e) => set("glossary", e.target.value)}
                rows={3}
                placeholder="Una palabra o expresión por línea: nombres de máquinas, empresa, clientes…"
                className="my-2 w-full resize-none rounded-xl border border-line bg-ink/60 p-3 text-[16px] outline-none focus:border-brand"
              />
            </Section>

            <Section title="Comprobación">
              <button className="my-2 flex w-full items-center gap-2 rounded-xl bg-raised px-4 py-3 text-[15px]" onClick={onPreflight}>
                <Icon name="check" size={18} /> Comprobar micrófono, altavoz y conexión
              </button>
            </Section>

            <Section title="Datos">
              <button className="my-2 w-full rounded-xl bg-raised px-4 py-3 text-left text-[15px]" onClick={() => ctrl.clearHistory()}>
                Borrar historial de esta sesión
              </button>
              <button className="my-2 w-full rounded-xl bg-raised px-4 py-3 text-left text-[15px]" onClick={onChangeCode}>
                Cambiar código de acceso
              </button>
              <p className="py-2 text-[12px] text-muted">
                El historial solo existe en la memoria de esta pantalla y desaparece al cerrar la app. No se guarda audio ni texto en ningún servidor
                propio.
              </p>
            </Section>
          </>
        ) : (
          <>
            <Section title="Tiempos (mediana · percentil 95)">
              <table className="my-2 w-full text-[13px]">
                <tbody>
                  {keys.map((k) => {
                    const s = m.summary(k);
                    return (
                      <tr key={k} className="border-b border-line/60 last:border-0">
                        <td className="py-2 pr-2 text-muted">{METRIC_LABEL[k]}</td>
                        <td className="whitespace-nowrap py-2 text-right tabular-nums">{fmt(s.p50)}</td>
                        <td className="whitespace-nowrap py-2 pl-3 text-right tabular-nums text-muted">{fmt(s.p95)}</td>
                        <td className="whitespace-nowrap py-2 pl-2 text-right tabular-nums text-muted/70">n={s.n}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="pb-2 text-[11px] text-muted">El percentil 95 aparece con 10 muestras o más.</p>
            </Section>
            <Section title="Contadores y consumo">
              <ul className="my-2 space-y-1 text-[13px]">
                <li>Intervenciones: {m.data.turns} · traducciones: {m.data.translations}</li>
                <li>Audio enviado a reconocimiento: {(m.data.audioSeconds / 60).toFixed(1)} min</li>
                <li>Caracteres con voz neural: {m.data.ttsChars}</li>
                <li>Errores: {m.data.errors} · reconexiones: {m.data.reconnects} · reintentos: {m.data.retries}</li>
                <li>Ruidos descartados: {m.data.discardedNoise} · ecos descartados: {m.data.discardedEcho}</li>
              </ul>
              <p className="pb-2 text-[11px] text-muted">
                Los silencios no se envían a ningún servicio: solo se paga el audio de cada intervención. Para un tope estricto, fija un límite de
                gasto en tu cuenta de OpenAI.
              </p>
              <button
                className="mb-2 rounded-lg bg-raised px-3 py-2 text-[13px]"
                onClick={() => {
                  m.reset();
                  force((x) => x + 1);
                }}
              >
                Reiniciar métricas
              </button>
            </Section>
            <Section title="Dispositivo (comprobado en tiempo real)">
              <ul className="my-2 space-y-1 text-[13px]">
                <li>HTTPS: {view.caps.secureContext ? "sí" : "no"} · App en pantalla de inicio: {view.caps.standalone ? "sí" : "no"}</li>
                <li>AudioWorklet: {view.caps.audioWorklet ? "sí" : "no"} · Voz nativa: {view.caps.speechSynthesis ? "sí" : "no"}</li>
                <li>Pantalla siempre encendida: {view.caps.wakeLock ? "disponible" : "no disponible"} · Sesión de audio: {view.caps.audioSession ? "sí" : "no"}</li>
                <li>AudioContext: {ctrl.engine.contextState} · {view.caps.contextSampleRate ?? "—"} Hz</li>
                {view.caps.mic ? (
                  <li>
                    Micrófono: {view.caps.mic.label} · {view.caps.mic.sampleRate ?? "—"} Hz · eco {String(view.caps.mic.echoCancellation)} · ruido{" "}
                    {String(view.caps.mic.noiseSuppression)} · ganancia {String(view.caps.mic.autoGainControl)}
                  </li>
                ) : (
                  <li>Micrófono: sin iniciar</li>
                )}
                <li>Ruido ambiente estimado: {ctrl.engine.vad.noiseFloorDb.toFixed(0)} dBFS</li>
                <li>Estado: {view.state} · transiciones rechazadas: {ctrl.fsm.rejected}</li>
              </ul>
            </Section>
            <Section title="Últimas transiciones">
              <ol className="my-2 space-y-0.5 font-mono text-[11px] text-muted">
                {ctrl.fsm.log
                  .slice(-14)
                  .reverse()
                  .map((t, i) => (
                    <li key={i}>
                      {new Date(t.at).toLocaleTimeString("es-ES")} {t.from}→{t.to} {t.reason && `(${t.reason})`}
                    </li>
                  ))}
              </ol>
            </Section>
          </>
        )}
      </div>
    </div>
  );
}
