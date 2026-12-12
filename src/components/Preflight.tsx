"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Controller } from "@/lib/core/controller";
import type { Settings } from "@/lib/core/settings";
import { savePreflightDone } from "@/lib/core/settings";
import { checkHealth, ApiError, type Health } from "@/lib/core/api";
import { pickVoice, waitForVoices } from "@/lib/audio/tts";
import { Icon, Logo } from "./Icon";

type Status = "idle" | "running" | "ok" | "warn" | "fail";

function Row({ title, status, children }: { title: string; status: Status; children?: ReactNode }) {
  const badge =
    status === "ok" ? (
      <span className="grid h-7 w-7 place-items-center rounded-full bg-ok text-ink">
        <Icon name="check" size={16} />
      </span>
    ) : status === "fail" ? (
      <span className="grid h-7 w-7 place-items-center rounded-full bg-bad">
        <Icon name="close" size={16} />
      </span>
    ) : status === "warn" ? (
      <span className="grid h-7 w-7 place-items-center rounded-full bg-warn text-ink">
        <Icon name="alert" size={15} />
      </span>
    ) : status === "running" ? (
      <span className="h-7 w-7 rounded-full border-2 border-line border-t-brand animate-spin-slow" />
    ) : (
      <span className="h-7 w-7 rounded-full border-2 border-line" />
    );
  return (
    <div className="rounded-2xl border border-line bg-surface p-4">
      <div className="flex items-center gap-3">
        {badge}
        <p className="flex-1 text-[16px] font-semibold">{title}</p>
      </div>
      {children && <div className="mt-3 text-[14px] leading-snug text-muted">{children}</div>}
    </div>
  );
}

function LevelBar({ ctrl, active }: { ctrl: Controller; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    const loop = () => {
      if (ref.current) ref.current.style.width = `${Math.round(ctrl.level * 100)}%`;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [ctrl, active]);
  return (
    <div className="mt-3 h-3 w-full overflow-hidden rounded-full bg-ink">
      <div ref={ref} className="h-full w-0 rounded-full bg-linear-to-r from-brand to-teal transition-[width] duration-75" />
    </div>
  );
}

export function Preflight({
  ctrl,
  settings,
  onChange,
  onClose,
  onHealth,
}: {
  ctrl: Controller;
  settings: Settings;
  onChange: (s: Settings) => void;
  onClose: () => void;
  onHealth: (h: Health) => void;
}) {
  const [net, setNet] = useState<{ st: Status; msg: string; health?: Health }>({ st: "idle", msg: "" });
  const [mic, setMic] = useState<{ st: Status; msg: string }>({ st: "idle", msg: "" });
  const [spk, setSpk] = useState<{ st: Status; msg: string; asked: boolean }>({ st: "idle", msg: "", asked: false });
  const [voices, setVoices] = useState<string>("");
  const [boostTried, setBoostTried] = useState(settings.releaseMicWhileSpeaking);

  // 1) Conexión: se comprueba sola al abrir (no necesita toque y no tiene coste).
  useEffect(() => {
    let alive = true;
    (async () => {
      setNet({ st: "running", msg: "" });
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setNet({ st: "fail", msg: "El iPhone no tiene conexión a internet." });
        return;
      }
      try {
        const h = await checkHealth(true);
        if (!alive) return;
        onHealth(h);
        const bad = h.models.filter((m) => m.ok === false);
        setNet({
          st: bad.length ? "fail" : "ok",
          health: h,
          msg: bad.length
            ? bad.map((m) => `${m.role} (${m.id}): ${m.detail}`).join(" · ")
            : `Servidor y OpenAI correctos · ${h.models.map((m) => `${m.role}: ${m.id}`).join(" · ")}`,
        });
      } catch (e) {
        if (!alive) return;
        setNet({ st: "fail", msg: e instanceof ApiError ? e.userMessage : "No se puede contactar con el servidor." });
      }
      const n = await waitForVoices(2000);
      if (!alive) return;
      const en = pickVoice("en");
      const es = pickVoice("es");
      setVoices(
        n === 0
          ? "No se han encontrado voces del sistema."
          : `Voz inglesa: ${en ? `${en.name} (${en.lang})` : "no encontrada"} · Voz española: ${es ? `${es.name} (${es.lang})` : "no encontrada"}`,
      );
    })();
    return () => {
      alive = false;
    };
  }, [onHealth]);

  const testMic = async () => {
    setMic({ st: "running", msg: "Di en voz alta, a unos 40 cm: «Hola, esto es una prueba de TalkBridge»." });
    const r = await ctrl.preflightMic(3500);
    if (r.error) return setMic({ st: "fail", msg: r.error });
    if (r.ok) setMic({ st: "ok", msg: `Te oigo bien (pico ${r.peakDb.toFixed(0)} dBFS, ${(r.voicedMs / 1000).toFixed(1)} s de voz).` });
    else if (r.peakDb > -55)
      setMic({ st: "warn", msg: `Te oigo muy bajo (pico ${r.peakDb.toFixed(0)} dBFS). Acércate o habla más fuerte y repite.` });
    else setMic({ st: "fail", msg: "No llega sonido del micrófono. Comprueba que no haya una funda tapándolo y repite." });
  };

  const testSpeaker = async (release: boolean) => {
    setSpk({ st: "running", msg: "Escucha: una frase en inglés y otra en español…", asked: false });
    const r = await ctrl.preflightSpeaker(release);
    const events = r.every((x) => x.ok && (x.endReason === "event" || x.endReason === "poll"));
    if (!r.every((x) => x.ok)) {
      setSpk({
        st: "fail",
        asked: false,
        msg: `iOS no ha reproducido la voz (${r.map((x) => x.endReason).join(", ")}). Pulsa otra vez «Probar altavoz».`,
      });
      return;
    }
    setSpk({
      st: "running",
      asked: true,
      msg: events
        ? "La voz ha empezado y terminado correctamente (eventos reales de iOS). ¿Cómo se ha oído?"
        : "La voz se ha reproducido, pero iOS no avisó del final (se usó el vigilante). ¿Cómo se ha oído?",
    });
  };

  const answer = (a: "good" | "low" | "none") => {
    if (a === "good") {
      setSpk({ st: "ok", asked: false, msg: settings.releaseMicWhileSpeaking ? "Altavoz correcto (modo «Más volumen» activado)." : "Altavoz correcto." });
      return;
    }
    if (!boostTried) {
      onChange({ ...settings, releaseMicWhileSpeaking: true });
      setBoostTried(true);
      setSpk({
        st: "warn",
        asked: false,
        msg: "He activado «Más volumen»: la app soltará el micrófono mientras habla (añade unas décimas de segundo). Pulsa «Probar altavoz» otra vez.",
      });
      return;
    }
    setSpk({
      st: "warn",
      asked: false,
      msg:
        "Revisa: 1) el interruptor lateral de silencio (sin naranja), 2) volumen al máximo con los botones laterales, 3) que no haya auriculares Bluetooth conectados. Luego repite. Puedes continuar igualmente: las traducciones también aparecen escritas.",
    });
  };

  const finish = () => {
    ctrl.endPreflight();
    savePreflightDone(net.st === "ok" && mic.st === "ok" && spk.st === "ok");
    onClose();
  };

  const allOk = net.st === "ok" && mic.st === "ok" && spk.st === "ok";

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-ink">
      <header className="safe-top flex items-center gap-3 border-b border-line px-4 pb-3">
        <Logo size={30} />
        <h2 className="flex-1 text-[19px] font-bold tracking-tight">Comprobación inicial</h2>
        <button className="rounded-full px-3 py-1.5 text-[14px] text-muted" onClick={finish}>
          {allOk ? "Cerrar" : "Saltar"}
        </button>
      </header>
      <div className="safe-bottom flex-1 space-y-3 overflow-y-auto px-4 pt-4">
        <p className="text-[14px] text-muted">
          Antes de empezar: sube el volumen al máximo y comprueba que el interruptor lateral de silencio no esté activado. Ninguna de estas
          pruebas consume saldo de OpenAI.
        </p>

        <Row title="1. Conexión y modelos de OpenAI" status={net.st}>
          {net.st === "running" ? "Comprobando servidor y modelos…" : net.msg}
        </Row>

        <Row title="2. Micrófono" status={mic.st}>
          {mic.msg && <p>{mic.msg}</p>}
          <LevelBar ctrl={ctrl} active={mic.st === "running"} />
          <button
            disabled={mic.st === "running"}
            onClick={() => void testMic()}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-3 text-[16px] font-semibold text-fg disabled:opacity-50"
          >
            <Icon name="mic" size={18} /> {mic.st === "idle" ? "Probar micrófono" : "Repetir prueba"}
          </button>
        </Row>

        <Row title="3. Altavoz (con el micrófono activo)" status={spk.st}>
          {spk.msg && <p>{spk.msg}</p>}
          {voices && <p className="mt-2 text-[12px]">{voices}</p>}
          {spk.asked ? (
            <div className="mt-3 grid grid-cols-3 gap-2">
              <button className="rounded-xl bg-ok py-3 text-[14px] font-semibold text-ink" onClick={() => answer("good")}>
                Bien
              </button>
              <button className="rounded-xl bg-warn py-3 text-[14px] font-semibold text-ink" onClick={() => answer("low")}>
                Bajo
              </button>
              <button className="rounded-xl bg-bad py-3 text-[14px] font-semibold text-fg" onClick={() => answer("none")}>
                No se oye
              </button>
            </div>
          ) : (
            <button
              disabled={spk.st === "running" || mic.st === "running"}
              onClick={() => void testSpeaker(settings.releaseMicWhileSpeaking)}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-teal py-3 text-[16px] font-semibold text-ink disabled:opacity-50"
            >
              <Icon name="speaker" size={18} /> {spk.st === "idle" ? "Probar altavoz" : "Probar altavoz otra vez"}
            </button>
          )}
        </Row>

        <button
          onClick={finish}
          className={`mt-2 w-full rounded-3xl py-4 text-[18px] font-bold ${allOk ? "bg-linear-to-r from-brand to-teal" : "bg-surface text-muted"}`}
        >
          {allOk ? "Todo listo · Empezar a usar TalkBridge" : "Continuar sin completar"}
        </button>
        <p className="pb-4 text-center text-[12px] text-muted">Puedes repetir esta comprobación cuando quieras desde Ajustes.</p>
      </div>
    </div>
  );
}
