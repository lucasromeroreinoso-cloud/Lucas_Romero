"use client";

import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type MouseEvent as RMouseEvent } from "react";
import type { Controller, Turn } from "@/lib/core/controller";
import type { State } from "@/lib/core/machine";
import type { Lang } from "@/lib/shared/types";
import { Icon } from "./Icon";
import { statusFor, TONE_BG, TONE_TEXT } from "./status";

/* --------------------------------------------------------------- Orbe de estado */
export function StatusOrb({
  ctrl,
  state,
  manualLang,
  size = 132,
  onTap,
}: {
  ctrl: Controller;
  state: State;
  manualLang: Lang | null;
  size?: number;
  onTap?: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const s = statusFor(state, manualLang);
  const capturing = state === "LISTENING" || state === "SPEECH_DETECTED" || state === "WAITING_FOR_END_OF_SPEECH" || state === "MANUAL_RECORDING";

  useEffect(() => {
    let raf = 0;
    let smooth = 0;
    const loop = () => {
      const target = capturing ? ctrl.level : 0;
      smooth = smooth * 0.6 + target * 0.4;
      ref.current?.style.setProperty("--lvl", smooth.toFixed(3));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [ctrl, capturing]);

  const busy = s.tone === "work";
  const icon = state === "SPEAKING" ? "speaker" : state === "PAUSED" ? "pause" : "mic";
  return (
    <button
      ref={ref}
      type="button"
      onClick={onTap}
      aria-label={s.es}
      className="orb relative grid place-items-center rounded-full outline-none"
      style={{ width: size, height: size }}
    >
      <span className={`orb-ring absolute inset-0 rounded-full ${TONE_BG[s.tone]} opacity-30`} />
      {(s.tone === "listen" || s.tone === "speak") && (
        <span className={`absolute inset-[-10px] rounded-full ${TONE_BG[s.tone]} opacity-20 animate-breathe`} />
      )}
      {busy && (
        <span className="absolute inset-[-6px] rounded-full border-2 border-transparent border-t-violet animate-spin-slow" />
      )}
      <span
        className={`relative grid place-items-center rounded-full ${TONE_BG[s.tone]} shadow-[0_10px_40px_-10px_rgba(59,130,246,.6)]`}
        style={{ width: size * 0.72, height: size * 0.72 }}
      >
        {state === "SPEAKING" ? (
          <span className="flex h-8 items-center gap-1">
            {[0, 1, 2, 3, 4].map((i) => (
              <span key={i} className="wave-bar block h-8 w-1.5 rounded-full bg-white" style={{ animationDelay: `${i * 0.12}s` }} />
            ))}
          </span>
        ) : (
          <Icon name={icon} size={size * 0.28} className="text-white" />
        )}
      </span>
    </button>
  );
}

export function StatusText({ state, manualLang, english = false }: { state: State; manualLang: Lang | null; english?: boolean }) {
  const s = statusFor(state, manualLang);
  return (
    <p className={`text-center text-[15px] font-semibold tracking-tight ${TONE_TEXT[s.tone]}`} aria-live="polite">
      {english ? s.en : s.es}
    </p>
  );
}

/* --------------------------------------------------------------- Tarjeta de intervención */
const FLAG: Record<string, string> = { es: "ES", en: "EN" };

export function TurnCard({
  turn,
  speaking,
  showOriginal,
  onReplay,
  onCorrect,
}: {
  turn: Turn;
  speaking: boolean;
  showOriginal: boolean;
  onReplay: () => void;
  onCorrect: (l: Lang) => void;
}) {
  const fromMe = turn.sourceLang === "es";
  const pending = turn.status === "transcribing" || turn.status === "translating";
  const align = fromMe ? "items-end" : "items-start";
  const bubble = fromMe ? "bg-brand/15 border-brand/30" : "bg-teal/12 border-teal/30";
  const other: Lang = turn.sourceLang === "es" ? "en" : "es";

  return (
    <div className={`flex flex-col ${align}`}>
      <div className={`w-[92%] rounded-2xl border px-4 py-3 ${bubble} ${speaking ? "ring-2 ring-ok/70" : ""}`}>
        <div className="mb-1 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-muted">
          <span className="rounded-md bg-white/8 px-1.5 py-0.5">{FLAG[turn.sourceLang] ?? "¿?"}</span>
          <span>→</span>
          <span className="rounded-md bg-white/8 px-1.5 py-0.5">{FLAG[turn.targetLang] ?? "—"}</span>
          {turn.mode === "manual" && <span className="text-muted/70">manual</span>}
          {turn.segmented && <span className="text-warn">continúa…</span>}
        </div>

        {pending && !turn.original && <p className="text-[15px] italic text-muted">Reconociendo…</p>}
        {turn.original && showOriginal && <p className="text-[14px] leading-snug text-muted">{turn.original}</p>}
        {turn.status === "translating" && <p className="mt-1 text-[15px] italic text-violet">Traduciendo…</p>}
        {turn.translation && (
          <p className="mt-1 text-[19px] font-semibold leading-snug text-fg">{turn.translation}</p>
        )}
        {turn.status === "unintelligible" && <p className="mt-1 text-[15px] text-warn">No he entendido la última frase.</p>}
        {turn.status === "failed" && <p className="mt-1 text-[15px] text-bad">{turn.error || "No se ha podido traducir."}</p>}
        {turn.status === "text_only" && <p className="mt-1 text-[12px] text-warn">Sin voz · solo texto</p>}
        {turn.notes && <p className="mt-1 text-[12px] text-warn">⚠︎ {turn.notes}</p>}

        {turn.status === "ambiguous" && (
          <div className="mt-3 rounded-xl bg-warn/12 p-3">
            <p className="mb-2 text-[13px] text-warn">No estoy seguro del idioma. ¿Quién ha hablado?</p>
            <div className="flex gap-2">
              <button className="flex-1 rounded-lg bg-brand px-3 py-2.5 text-[14px] font-semibold" onClick={() => onCorrect("es")}>
                Yo (español)
              </button>
              <button className="flex-1 rounded-lg bg-teal px-3 py-2.5 text-[14px] font-semibold text-ink" onClick={() => onCorrect("en")}>
                English
              </button>
            </div>
          </div>
        )}

        {!pending && turn.status !== "ambiguous" && turn.status !== "review" && (turn.original || turn.translation) && (
          <div className="mt-2 flex justify-end gap-1">
            {turn.translation && (
              <button className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12px] text-muted active:bg-white/10" onClick={onReplay}>
                <Icon name="replay" size={16} /> Repetir
              </button>
            )}
            {(turn.sourceLang === "es" || turn.sourceLang === "en") && (
              <button
                className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12px] text-muted active:bg-white/10"
                onClick={() => onCorrect(other)}
                title="Corregir idioma"
              >
                <Icon name="swap" size={16} /> Era {other === "es" ? "español" : "inglés"}
              </button>
            )}
            {turn.status === "unintelligible" && (
              <>
                <button className="rounded-lg px-2.5 py-1.5 text-[12px] text-muted active:bg-white/10" onClick={() => onCorrect("es")}>
                  Era español
                </button>
                <button className="rounded-lg px-2.5 py-1.5 text-[12px] text-muted active:bg-white/10" onClick={() => onCorrect("en")}>
                  Era inglés
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- Botón manual (pulsar o mantener) */
export function ManualButton({
  lang,
  style,
  recording,
  disabled,
  onPress,
  onRelease,
}: {
  lang: Lang;
  style: "toggle" | "hold";
  recording: boolean;
  disabled?: boolean;
  onPress: () => void;
  onRelease: () => void;
}) {
  const label = lang === "es" ? "Hablar en español" : "Speak in English";
  const sub =
    lang === "es"
      ? recording
        ? style === "hold" ? "Suelta para traducir" : "Pulsa para terminar"
        : style === "hold" ? "Mantén pulsado" : "Pulsa para hablar"
      : recording
        ? style === "hold" ? "Release to translate" : "Tap to finish"
        : style === "hold" ? "Press and hold" : "Tap to speak";
  const base = lang === "es" ? "bg-brand" : "bg-teal text-ink";
  const handlers =
    style === "hold"
      ? {
          onPointerDown: (e: RPointerEvent<HTMLButtonElement>) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            onPress();
          },
          onPointerUp: () => onRelease(),
          onPointerCancel: () => onRelease(),
          onContextMenu: (e: RMouseEvent) => e.preventDefault(),
        }
      : { onClick: () => onPress() };
  return (
    <button
      type="button"
      disabled={disabled}
      {...handlers}
      className={`no-callout relative flex min-h-[84px] flex-1 flex-col items-center justify-center rounded-3xl px-3 py-4 font-semibold shadow-lg transition active:scale-[0.98] disabled:opacity-40 ${base} ${
        recording ? "ring-4 ring-bad animate-none" : ""
      }`}
    >
      {recording && <span className="absolute right-3 top-3 h-3 w-3 animate-pulse rounded-full bg-bad" />}
      <Icon name="mic" size={24} />
      <span className="mt-1 text-center text-[17px] leading-tight">{label}</span>
      <span className="mt-1 text-[12px] font-medium opacity-80">{sub}</span>
    </button>
  );
}

/* --------------------------------------------------------------- Revisión antes de traducir */
export function ReviewPanel({ turn, onSubmit, onCancel }: { turn: Turn; onSubmit: (t: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(turn.original);
  useEffect(() => setText(turn.original), [turn.id, turn.original]);
  return (
    <div className="glass rounded-3xl border border-line p-4">
      <div className="mb-2 flex items-center gap-2 text-[13px] text-muted">
        <Icon name="edit" size={16} /> Revisa o corrige el texto reconocido ({turn.forcedLang === "en" ? "inglés" : "español"})
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        className="w-full resize-none rounded-2xl border border-line bg-ink/60 p-3 text-[17px] text-fg outline-none focus:border-brand"
      />
      <div className="mt-3 flex gap-2">
        <button className="rounded-2xl px-4 py-3 text-[15px] text-muted active:bg-white/10" onClick={onCancel}>
          Descartar
        </button>
        <button className="flex-1 rounded-2xl bg-brand px-4 py-3.5 text-[17px] font-semibold" onClick={() => onSubmit(text)}>
          Traducir y reproducir
        </button>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- Controles pequeños */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex rounded-2xl bg-surface p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={`flex-1 rounded-xl px-3 py-2 text-[14px] font-semibold transition ${
            value === o.value ? "bg-raised text-fg shadow" : "text-muted"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <button type="button" onClick={() => onChange(!checked)} className="flex w-full items-center justify-between gap-3 py-2.5 text-left">
      <span>
        <span className="block text-[15px] text-fg">{label}</span>
        {hint && <span className="block text-[12px] text-muted">{hint}</span>}
      </span>
      <span className={`relative h-7 w-12 shrink-0 rounded-full transition ${checked ? "bg-ok" : "bg-line"}`}>
        <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition ${checked ? "left-[22px]" : "left-0.5"}`} />
      </span>
    </button>
  );
}
