/**
 * Correcciones de sonido en iPhone y de reconocimiento con acentos.
 * Groq está SIMULADO (fetch sustituido): sin clave real y sin gastar cuota.
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { POST as transcribePOST } from "../src/app/api/transcribe/route";
import { STT_MODEL, STT_FALLBACK_MODEL, GROQ_ENDPOINTS, retryLangFor, whisperLang, isModelUnavailable } from "../src/lib/server/groq";
import { migrateSettings, sanitizeSettings, DEFAULT_SETTINGS } from "../src/lib/core/settings";
import { Speaker, pickVoice } from "../src/lib/audio/tts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "SpeechSynthesisUtterance");
});

interface Call {
  url: string;
  model: string;
  language: string | null;
}
function mockGroq(reply: (c: Call, n: number) => Response): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const fd = init?.body as FormData;
    const c = { url: String(input), model: String(fd.get("model")), language: fd.get("language") as string | null };
    calls.push(c);
    return reply(c, calls.length);
  }) as typeof fetch;
  return calls;
}
function audioRequest(lang = "auto"): Request {
  process.env.APP_ACCESS_CODE = "codigo-de-prueba";
  process.env.GROQ_API_KEY = "gsk_clave_simulada_para_pruebas";
  const fd = new FormData();
  fd.append("audio", new Blob([new Uint8Array(8000)], { type: "audio/wav" }), "speech.wav");
  fd.append("lang", lang);
  return new Request("https://talkbridge-neon.vercel.app/api/transcribe", {
    method: "POST",
    headers: { "x-tb-access": "codigo-de-prueba" },
    body: fd,
  });
}

test("idiomas de Whisper: solo ES/EN; lenguas románicas → español, el resto → inglés", () => {
  assert.equal(whisperLang("Spanish"), "es");
  assert.equal(whisperLang("english"), "en");
  assert.equal(retryLangFor("spanish"), null);
  assert.equal(retryLangFor("portuguese"), "es");
  assert.equal(retryLangFor("galician"), "es");
  assert.equal(retryLangFor("catalan"), "es");
  assert.equal(retryLangFor("italian"), "es");
  assert.equal(retryLangFor("welsh"), "en");
  assert.equal(retryLangFor("dutch"), "en");
  assert.equal(retryLangFor(""), null);
  assert.equal(isModelUnavailable(404, ""), true);
  assert.equal(isModelUnavailable(400, '{"error":{"code":"model_not_found"}}'), true);
  assert.equal(isModelUnavailable(429, "model"), false);
});

test("español detectado como portugués: una segunda transcripción forzando español", async () => {
  const calls = mockGroq((c) =>
    c.language === "es"
      ? Response.json({ text: "Necesito apretar los tornillos a cuarenta newton metro.", language: "spanish" })
      : Response.json({ text: "Necessito apertar os parafusos a quarenta newton metro.", language: "portuguese" }),
  );
  const res = await transcribePOST(audioRequest());
  const body = (await res.json()) as { text: string; languages: string[]; model: string };
  assert.equal(res.status, 200);
  assert.equal(body.text, "Necesito apretar los tornillos a cuarenta newton metro.");
  assert.deepEqual(body.languages, ["es"]);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c.url === GROQ_ENDPOINTS.transcriptions && c.model === STT_MODEL));
});

test("inglés detectado bien: una sola petición", async () => {
  const calls = mockGroq(() => Response.json({ text: "Could you show me the control panel?", language: "english" }));
  const body = (await (await transcribePOST(audioRequest())).json()) as { languages: string[] };
  assert.deepEqual(body.languages, ["en"]);
  assert.equal(calls.length, 1);
});

test("si la cuenta no tiene Whisper Large V3 se usa Turbo (también gratis en Groq)", async () => {
  const calls = mockGroq((c) =>
    c.model === STT_MODEL
      ? Response.json({ error: { code: "model_not_found", message: "The model does not exist" } }, { status: 404 })
      : Response.json({ text: "Hola", language: "spanish" }),
  );
  const res = await transcribePOST(audioRequest("es"));
  const body = (await res.json()) as { model: string; languages: string[] };
  assert.equal(res.status, 200);
  assert.equal(body.model, STT_FALLBACK_MODEL);
  assert.deepEqual(
    calls.map((c) => c.model),
    [STT_MODEL, STT_FALLBACK_MODEL],
  );
  assert.ok(calls.every((c) => c.url.startsWith("https://api.groq.com/")));
});

test("ajustes antiguos: se fuerza liberar el micrófono al hablar (voz audible en iPhone)", () => {
  const old = { ...DEFAULT_SETTINGS, releaseMicWhileSpeaking: false, mode: "manual" };
  const m = migrateSettings(old);
  assert.equal(m.releaseMicWhileSpeaking, true);
  assert.equal(m.mode, "manual");
  assert.equal(sanitizeSettings({}).releaseMicWhileSpeaking, true);
});

function fakeSpeech(voices: { name: string; lang: string; localService: boolean }[], state: { speaking: boolean; pending: boolean }) {
  const log: string[] = [];
  class Utt {
    text: string;
    lang = "";
    voice: unknown = null;
    rate = 1;
    volume = 1;
    onstart: () => void = () => {};
    onend: () => void = () => {};
    onerror: (e: { error: string }) => void = () => {};
    constructor(t: string) {
      this.text = t;
    }
  }
  const ss = {
    ...state,
    paused: false,
    getVoices: () => voices,
    resume: () => log.push("resume"),
    cancel: () => {
      log.push("cancel");
      ss.speaking = false;
      ss.pending = false;
    },
    speak(u: Utt) {
      log.push(`speak:${u.text}`);
      u.onstart();
      setTimeout(() => u.onend(), 120);
    },
  };
  Object.assign(globalThis, { window: { speechSynthesis: ss }, SpeechSynthesisUtterance: Utt });
  return log;
}

test("voz: se evitan las voces de efectos de iOS", () => {
  fakeSpeech(
    [
      { name: "Eddy (English (UK))", lang: "en-GB", localService: true },
      { name: "Daniel", lang: "en-GB", localService: true },
    ],
    { speaking: false, pending: false },
  );
  assert.equal(pickVoice("en")?.name, "Daniel");
});

test("voz: si la cola de iOS tenía algo pendiente, se vacía y se espera antes de hablar", async () => {
  const log = fakeSpeech([], { speaking: false, pending: true });
  const sp = new Speaker(() => null);
  const t0 = Date.now();
  const r = await sp.play("Good morning", "en", { rate: 1, boost: 1 });
  assert.equal(r.ok, true);
  assert.ok(Date.now() - t0 >= 140);
  assert.deepEqual(log.slice(0, 3), ["cancel", "resume", "speak:Good morning"]);
});
