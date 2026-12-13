"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Controller, type View, type Turn } from "@/lib/core/controller";
import { loadSettings, saveSettings, loadAccessCode, saveAccessCode, loadPreflightDone, type Settings, type Mode } from "@/lib/core/settings";
import { setAccessCode, checkHealth, ApiError } from "@/lib/core/api";
import type { Lang } from "@/lib/shared/types";
import { Icon, Logo } from "./Icon";
import { StatusOrb, StatusText, TurnCard, ManualButton, ReviewPanel, Segmented } from "./Parts";
import { SettingsSheet } from "./SettingsSheet";
import { Preflight } from "./Preflight";

const EMPTY = () => () => {};

/* ------------------------------------------------------------------ Código de acceso */
function AccessGate({ onDone }: { onDone: (code: string) => void }) {
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setErr("");
    setAccessCode(code.trim());
    try {
      await checkHealth();
      saveAccessCode(code.trim());
      onDone(code.trim());
    } catch (e) {
      setErr(e instanceof ApiError ? e.userMessage : "No se puede contactar con el servidor.");
      setAccessCode("");
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="safe-top safe-bottom flex min-h-dvh flex-col items-center justify-center px-6">
      <Logo size={64} />
      <h1 className="mt-5 font-[family-name:var(--font-display)] text-[30px] font-bold tracking-tight">TalkBridge</h1>
      <p className="mt-1 text-center text-[15px] text-muted">Intérprete de voz · Español ⇄ English (UK)</p>
      <a className="mt-5 rounded-2xl bg-surface px-5 py-3 text-center" href="/frases.html">Frases de viaje · Sin clave</a>
      <div className="mt-5 w-full max-w-sm">
        <label className="mb-2 block text-[13px] text-muted">Código de acceso</label>
        <input
          type="password"
          autoComplete="current-password"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && code && void submit()}
          className="w-full rounded-2xl border border-line bg-surface px-4 py-3.5 text-[17px] outline-none focus:border-brand"
          placeholder="El que configuraste en Vercel"
        />
        {err && <p className="mt-2 text-[14px] text-bad">{err}</p>}
        <button
          disabled={!code || busy}
          onClick={() => void submit()}
          className="mt-4 w-full rounded-2xl bg-brand py-3.5 text-[17px] font-semibold disabled:opacity-40"
        >
          {busy ? "Comprobando…" : "Entrar"}
        </button>
        <p className="mt-4 text-center text-[12px] text-muted">Se guarda solo en este iPhone. La conversación envía voz y texto a Groq. Usa solo su plan gratuito.</p>
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ App */
export default function TalkBridgeApp() {
  const [ctrl, setCtrl] = useState<Controller | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showPreflight, setShowPreflight] = useState(false);

  useEffect(() => {
    const s = loadSettings();
    const c = new Controller(s);
    c.applySettings(s);
    const saved = loadAccessCode();
    setAccessCode(saved);
    setSettings(s);
    setCode(saved);
    setCtrl(c);
    setShowPreflight(!loadPreflightDone());
    return () => c.dispose();
  }, []);

  const view = useSyncExternalStore(ctrl?.subscribe ?? EMPTY, () => ctrl?.getView() ?? null, () => null);

  const update = useCallback(
    (s: Settings) => {
      setSettings(s);
      saveSettings(s);
      ctrl?.applySettings(s);
    },
    [ctrl],
  );

  if (!ctrl || !settings || code === null || !view) {
    return (
      <main className="grid min-h-dvh place-items-center">
        <Logo size={56} />
      </main>
    );
  }
  if (!code) {
    return (
      <AccessGate
        onDone={(c) => {
          setCode(c);
          setShowPreflight(!loadPreflightDone());
        }}
      />
    );
  }

  return (
    <>
      <Main
        ctrl={ctrl}
        view={view}
        settings={settings}
        update={update}
        openSettings={() => setShowSettings(true)}
        onAccess={() => {
          saveAccessCode("");
          setAccessCode("");
          void ctrl.stop();
          setCode("");
        }}
      />
      {showSettings && (
        <SettingsSheet
          ctrl={ctrl}
          view={view}
          settings={settings}
          onChange={update}
          onClose={() => setShowSettings(false)}
          onPreflight={() => {
            setShowSettings(false);
            setShowPreflight(true);
          }}
          onChangeCode={() => {
            setShowSettings(false);
            saveAccessCode("");
            setAccessCode("");
            void ctrl.stop();
            setCode("");
          }}
        />
      )}
      {showPreflight && <Preflight ctrl={ctrl} settings={settings} onChange={update} onClose={() => setShowPreflight(false)} />}
    </>
  );
}

function Main({
  ctrl,
  view,
  settings,
  update,
  openSettings,
  onAccess,
}: {
  ctrl: Controller;
  view: View;
  settings: Settings;
  update: (s: Settings) => void;
  openSettings: () => void;
  onAccess: () => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const st = view.state;
  const manual = settings.mode === "manual";
  const reviewTurn = view.reviewTurnId ? view.turns.find((t) => t.id === view.reviewTurnId) : undefined;
  const visibleTurns = useMemo(() => view.turns.filter((t) => t.status !== "review"), [view.turns]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [visibleTurns.length, view.turns, view.partial]);

  const setMode = (m: Mode) => update({ ...settings, mode: m });
  const openPhrases = () => {
    void ctrl.stop();
    window.location.href = "/frases.html";
  };

  const onBanner = () => {
    const a = view.banner?.action;
    if (!a) return ctrl.setBanner(null);
    if (a === "manual") {
      ctrl.setBanner(null);
      setMode("manual");
      return;
    }
    if (a === "access") return onAccess();
    if (a === "phrases") return openPhrases();
    void ctrl.handleBannerAction(a);
  };

  const orbTap = () => {
    if (st === "SPEAKING") ctrl.interrupt();
    else if (st === "PAUSED") void ctrl.resume();
  };

  const press = (l: Lang) => void ctrl.manualPress(l);
  const release = () => {
    ctrl.engine.unlockInGesture();
    void ctrl.manualRelease(false);
  };
  const recordingLang = st === "MANUAL_RECORDING" ? view.manualLang : null;
  const manualDisabled = view.running && !["MANUAL_READY", "MANUAL_RECORDING", "SPEAKING", "RESUMING", "PAUSED", "REVIEWING", "ERROR"].includes(st);

  const header = (
    <header className="safe-top flex items-center justify-between px-4 pb-2">
      <div className="flex items-center gap-2.5">
        <Logo size={30} />
        <div className="leading-tight">
          <p className="font-[family-name:var(--font-display)] text-[18px] font-bold tracking-tight">TalkBridge</p>
          <p className="text-[11px] text-muted">Español (España) ⇄ English (UK)</p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <a
          className="rounded-full bg-surface px-3 py-2 text-[13px] font-semibold text-teal"
          href="/frases.html"
          onClick={() => void ctrl.stop()}
        >
          Frases
        </a>
        {!view.online && <span className="rounded-full bg-bad/20 px-2 py-1 text-[11px] text-bad">Sin conexión</span>}
        <button
          className={`rounded-full p-2.5 ${settings.faceToFace ? "bg-brand/25 text-brand" : "bg-surface text-muted"}`}
          onClick={() => update({ ...settings, faceToFace: !settings.faceToFace })}
          aria-label="Modo cara a cara"
        >
          <Icon name={settings.faceToFace ? "list" : "faces"} size={20} />
        </button>
        <button className="rounded-full bg-surface p-2.5 text-muted" onClick={openSettings} aria-label="Ajustes">
          <Icon name="gear" size={20} />
        </button>
      </div>
    </header>
  );

  const banner = view.banner && (
    <div
      className={`mx-4 mb-2 flex items-center gap-3 rounded-2xl border px-4 py-3 text-[14px] ${
        view.banner.kind === "error" ? "border-bad/40 bg-bad/15" : view.banner.kind === "warning" ? "border-warn/40 bg-warn/15" : "border-line bg-surface"
      }`}
      role="alert"
    >
      <Icon name="alert" size={18} className={view.banner.kind === "error" ? "text-bad" : "text-warn"} />
      <p className="flex-1">{view.banner.message}</p>
      {view.banner.action ? (
        <button className="shrink-0 rounded-xl bg-white/12 px-3 py-2 text-[13px] font-semibold" onClick={onBanner}>
          {view.banner.actionLabel ?? "Aceptar"}
        </button>
      ) : (
        <button className="shrink-0 p-1 text-muted" onClick={() => ctrl.setBanner(null)} aria-label="Cerrar aviso">
          <Icon name="close" size={16} />
        </button>
      )}
    </div>
  );

  const autoControls = (
    <div className="flex flex-col items-center gap-3">
      {!view.running ? (
        <button
          onClick={() => void ctrl.start()}
          className="w-full rounded-3xl bg-linear-to-r from-brand to-teal py-5 text-[19px] font-bold shadow-[0_12px_40px_-12px_rgba(20,184,166,.7)] active:scale-[0.99]"
        >
          Iniciar conversación
        </button>
      ) : (
        <div className="flex w-full items-center justify-between gap-3">
          <button
            onClick={() => (st === "PAUSED" ? void ctrl.resume() : ctrl.pause())}
            className="flex h-14 flex-1 items-center justify-center gap-2 rounded-2xl bg-surface text-[15px] font-semibold"
          >
            <Icon name={st === "PAUSED" ? "play" : "pause"} size={20} /> {st === "PAUSED" ? "Reanudar" : "Pausa"}
          </button>
          <StatusOrb ctrl={ctrl} state={st} manualLang={view.manualLang} size={92} onTap={orbTap} />
          <button onClick={() => void ctrl.stop()} className="flex h-14 flex-1 items-center justify-center gap-2 rounded-2xl bg-surface text-[15px] font-semibold text-bad">
            <Icon name="stop" size={18} /> Terminar
          </button>
        </div>
      )}
      {st === "SPEAKING" && (
        <button onClick={() => ctrl.interrupt()} className="rounded-full bg-ok/20 px-4 py-2 text-[13px] font-semibold text-ok">
          Interrumpir y volver a escuchar
        </button>
      )}
    </div>
  );

  const manualControls = (
    <div className="flex flex-col gap-3">
      <div className="flex gap-3">
        <ManualButton lang="es" style={settings.manualStyle} recording={recordingLang === "es"} disabled={manualDisabled || recordingLang === "en"} onPress={() => press("es")} onRelease={release} />
        <ManualButton lang="en" style={settings.manualStyle} recording={recordingLang === "en"} disabled={manualDisabled || recordingLang === "es"} onPress={() => press("en")} onRelease={release} />
      </div>
      {view.running && (
        <div className="flex justify-center gap-3">
          {st === "SPEAKING" && (
            <button onClick={() => ctrl.interrupt()} className="rounded-full bg-ok/20 px-4 py-2 text-[13px] font-semibold text-ok">
              Interrumpir
            </button>
          )}
          <button onClick={() => void ctrl.stop()} className="rounded-full bg-surface px-4 py-2 text-[13px] font-semibold text-bad">
            Terminar
          </button>
        </div>
      )}
    </div>
  );

  const remaining = [view.quota.stt?.remaining, view.quota.translate?.remaining].filter((x): x is number => typeof x === "number");
  const left = remaining.length ? Math.min(...remaining) : null;
  const quotaNote = left !== null && left <= 20 && (
    <p className={`mx-4 mb-2 text-center text-[12px] ${left <= 5 ? "text-bad" : "text-warn"}`}>
      Quedan unas {left} frases gratuitas hoy en Groq. Después, usa Frases.
    </p>
  );

  const review = reviewTurn && (
    <div className="px-4 pb-3">
      <ReviewPanel turn={reviewTurn} onSubmit={(txt) => void ctrl.submitReview(reviewTurn.id, txt)} onCancel={() => ctrl.cancelReview(reviewTurn.id)} />
    </div>
  );

  if (settings.faceToFace) {
    return (
      <FaceToFace
        review={review}
        quotaNote={quotaNote}
        ctrl={ctrl}
        view={view}
        settings={settings}
        header={header}
        banner={banner}
        autoControls={autoControls}
        onPress={press}
        onRelease={release}
        manualDisabled={manualDisabled}
        recordingLang={recordingLang}
        onMode={setMode}
      />
    );
  }

  return (
    <main className="flex h-dvh flex-col">
      {header}
      <div className="px-4 pb-3">
        <Segmented<Mode>
          value={settings.mode}
          onChange={setMode}
          options={[
            { value: "auto", label: "Automático" },
            { value: "manual", label: "Manual" },
          ]}
        />
      </div>

      <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 pb-4">
        {visibleTurns.length === 0 && !view.partial && !reviewTurn && (
          <div className="mt-10 text-center text-muted">
            <p className="text-[17px] text-fg">Coloca el teléfono entre los dos.</p>
            <p className="mt-2 text-[14px]">
              {manual
                ? "Pulsa el botón del idioma de quien va a hablar."
                : "Pulsa «Iniciar conversación» una vez. Después, habla con normalidad: detecto el idioma, traduzco y lo digo en voz alta."}
            </p>
          </div>
        )}
        {visibleTurns.map((t: Turn) => (
          <TurnCard
            key={t.id}
            turn={t}
            speaking={view.speakingTurnId === t.id}
            showOriginal={settings.showOriginal}
            onReplay={() => void ctrl.replay(t.id)}
            onCorrect={(l) => void ctrl.correctLanguage(t.id, l)}
          />
        ))}
        {view.partial && <p className="px-2 text-center text-[15px] italic text-muted">«{view.partial}»</p>}
      </div>

      {quotaNote}
      {banner}
      {review}
      <footer className="safe-bottom glass border-t border-line px-4 pt-3 pb-2">
        <div className="mb-3">
          <StatusText state={st} manualLang={view.manualLang} />
        </div>
        {manual ? manualControls : autoControls}
      </footer>
    </main>
  );
}

/* ------------------------------------------------------------------ Cara a cara */
function FaceToFace({
  review,
  quotaNote,
  ctrl,
  view,
  settings,
  header,
  banner,
  autoControls,
  onPress,
  onRelease,
  manualDisabled,
  recordingLang,
  onMode,
}: {
  review: ReactNode;
  quotaNote: ReactNode;
  ctrl: Controller;
  view: View;
  settings: Settings;
  header: ReactNode;
  banner: ReactNode;
  autoControls: ReactNode;
  onPress: (l: Lang) => void;
  onRelease: () => void;
  manualDisabled: boolean;
  recordingLang: Lang | null;
  onMode: (m: Mode) => void;
}) {
  const last = [...view.turns].reverse().find((t) => t.original || t.translation);
  const textFor = (lang: Lang): string => {
    if (!last) return lang === "en" ? "Hello! Please speak normally — I will translate." : "Habla con normalidad. Yo traduzco.";
    if (last.sourceLang === lang) return last.original;
    if (last.targetLang === lang) return last.translation || (lang === "en" ? "…" : "…");
    return "";
  };
  const manual = settings.mode === "manual";
  return (
    <main className="flex h-dvh flex-col">
      {/* Mitad superior: interlocutor (girada 180°) */}
      <section className="flex flex-1 rotate-180 flex-col justify-between bg-teal/8 px-5 pb-4 pt-[max(env(safe-area-inset-bottom),14px)]">
        <div>
          <StatusText state={view.state} manualLang={view.manualLang} english />
          <p className="mt-3 text-center font-[family-name:var(--font-display)] text-[26px] font-semibold leading-tight">{textFor("en")}</p>
        </div>
        {manual && (
          <div className="flex">
            <ManualButton lang="en" style={settings.manualStyle} recording={recordingLang === "en"} disabled={manualDisabled || recordingLang === "es"} onPress={() => onPress("en")} onRelease={onRelease} />
          </div>
        )}
      </section>

      <div className="relative border-y border-line bg-ink">
        <div className="absolute inset-x-0 -top-3 flex justify-center">
          <span className="rounded-full bg-surface px-3 py-1 text-[11px] text-muted">ES ⇅ EN</span>
        </div>
      </div>

      {/* Mitad inferior: usuario */}
      <section className="flex flex-1 flex-col bg-brand/8">
        {header}
        <div className="px-5">
          <Segmented<Mode>
            value={settings.mode}
            onChange={onMode}
            options={[
              { value: "auto", label: "Automático" },
              { value: "manual", label: "Manual" },
            ]}
          />
        </div>
        <div className="flex flex-1 flex-col justify-center px-5">
          <p className="text-center font-[family-name:var(--font-display)] text-[24px] font-semibold leading-tight">{textFor("es")}</p>
          {last && (last.status === "ambiguous" || last.status === "unintelligible") && (
            <div className="mt-3 flex justify-center gap-2">
              <button className="rounded-xl bg-brand px-3 py-2 text-[14px] font-semibold" onClick={() => void ctrl.correctLanguage(last.id, "es")}>
                Era español
              </button>
              <button className="rounded-xl bg-teal px-3 py-2 text-[14px] font-semibold text-ink" onClick={() => void ctrl.correctLanguage(last.id, "en")}>
                Era inglés
              </button>
            </div>
          )}
          {last?.translation && last.status !== "ambiguous" && (
            <div className="mt-3 flex justify-center">
              <button className="flex items-center gap-1 rounded-xl px-3 py-2 text-[13px] text-muted active:bg-white/10" onClick={() => void ctrl.replay(last.id)}>
                <Icon name="replay" size={16} /> Repetir
              </button>
            </div>
          )}
        </div>
        {quotaNote}
        {banner}
        {review}
        <div className="safe-bottom px-5">
          <div className="mb-2">
            <StatusText state={view.state} manualLang={view.manualLang} />
          </div>
          {manual ? (
            <div className="flex flex-col gap-2">
              <div className="flex">
                <ManualButton lang="es" style={settings.manualStyle} recording={recordingLang === "es"} disabled={manualDisabled || recordingLang === "en"} onPress={() => onPress("es")} onRelease={onRelease} />
              </div>
              {view.running && (
                <button onClick={() => void ctrl.stop()} className="self-center rounded-full bg-surface px-4 py-2 text-[13px] font-semibold text-bad">
                  Terminar
                </button>
              )}
            </div>
          ) : (
            autoControls
          )}
        </div>
      </section>
    </main>
  );
}

