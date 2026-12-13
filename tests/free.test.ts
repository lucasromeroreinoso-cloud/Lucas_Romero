/**
 * Pruebas de la versión gratuita: solo Groq, modelos fijos, voz del iPhone y ningún proveedor de pago.
 * Todas las respuestas de Groq están SIMULADAS (fetch sustituido): no se usa ninguna clave ni se gasta cuota.
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  GROQ_ENDPOINTS,
  STT_MODEL,
  TRANSLATE_MODEL,
  assertGroqUrl,
  readQuota,
  retryAfterSeconds,
  isDailyLimit,
} from "../src/lib/server/groq";
import { providerError } from "../src/lib/server/guard";
import { interpretOutput, failedGeneration } from "../src/lib/server/interpret";
import { sanitizeSettings, DEFAULT_SETTINGS } from "../src/lib/core/settings";
import { transcribe, translate, setAccessCode, ApiError } from "../src/lib/core/api";
import { QUOTA_CODES } from "../src/lib/core/controller";
import { POST as translatePOST } from "../src/app/api/translate/route";
import { POST as transcribePOST } from "../src/app/api/transcribe/route";

const ROOT = join(__dirname, "..");
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}
const SOURCES = [...files(join(ROOT, "src")), ...files(join(ROOT, "public")).filter((f) => /\.(js|html)$/.test(f))];

/** Sustituye fetch y registra cada URL llamada. */
function mockFetch(handler: (url: string, init?: RequestInit) => Response): string[] {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    return handler(url, init);
  }) as typeof fetch;
  return calls;
}

function serverEnv(): void {
  process.env.APP_ACCESS_CODE = "codigo-de-prueba";
  process.env.GROQ_API_KEY = "gsk_clave_simulada_para_pruebas";
}
function authed(body: BodyInit, contentType?: string): Request {
  const headers: Record<string, string> = { "x-tb-access": "codigo-de-prueba" };
  if (contentType) headers["Content-Type"] = contentType;
  return new Request("https://talkbridge-neon.vercel.app/api/x", { method: "POST", headers, body });
}
const DAILY_429 =
  '{"error":{"message":"Rate limit reached for model `openai/gpt-oss-20b` on requests per day (RPD): Limit 1000, Used 1000, Requested 1. Please try again in 1m26.4s.","type":"requests","code":"rate_limit_exceeded"}}';

test("modelos y endpoints: Whisper Large V3 Turbo y GPT-OSS 20B, solo en api.groq.com", () => {
  assert.equal(STT_MODEL, "whisper-large-v3-turbo");
  assert.equal(TRANSLATE_MODEL, "openai/gpt-oss-20b");
  for (const u of Object.values(GROQ_ENDPOINTS)) assert.ok(u.startsWith("https://api.groq.com/openai/v1/"), u);
  assert.doesNotThrow(() => assertGroqUrl(GROQ_ENDPOINTS.chat));
  assert.throws(() => assertGroqUrl("https://api.openai.com/v1/chat/completions"));
  assert.throws(() => assertGroqUrl("http://api.groq.com/openai/v1/models"));
});

test("el código no contiene OpenAI de pago, voz neural ni otros hosts", () => {
  for (const f of SOURCES) {
    const s = readFileSync(f, "utf8");
    assert.ok(!/api\.openai\.com|OPENAI_API_KEY|ENABLE_NEURAL_TTS|\/api\/tts|playNeural|neuralFallback|ttsEngine/.test(s), f);
    if (f.includes(`${join("src", "app", "api")}`) || f.includes(join("src", "lib", "server"))) {
      for (const m of s.matchAll(/https:\/\/[a-z0-9.-]+/gi)) assert.equal(m[0], "https://api.groq.com", `${f}: ${m[0]}`);
    }
  }
  assert.equal(existsSync(join(ROOT, "src", "app", "api", "tts")), false);
});

test("429 de Groq: cuota diaria y límite por minuto, sin reintento automático", async () => {
  const daily = providerError(429, DAILY_429, new Headers({ "retry-after": "87" }));
  assert.equal(daily.status, 429);
  const d = (await daily.json()) as { error: string; retryable: boolean; retryAfterSec?: number; message: string };
  assert.equal(d.error, "provider_quota");
  assert.equal(d.retryable, false);
  assert.equal(d.retryAfterSec, 87);
  assert.match(d.message, /No se activa ningún servicio de pago/);

  const minute = (await providerError(429, "Rate limit reached on requests per minute (RPM). Please try again in 2.5s.").json()) as {
    error: string;
    retryable: boolean;
    retryAfterSec?: number;
  };
  assert.equal(minute.error, "provider_rate");
  assert.equal(minute.retryable, false);
  assert.equal(minute.retryAfterSec, 3);
  for (const c of ["provider_quota", "provider_rate", "daily_limit", "burst_limit"]) assert.ok(QUOTA_CODES.includes(c));
});

test("utilidades de cuota", () => {
  assert.deepEqual(readQuota(new Headers({ "x-ratelimit-remaining-requests": "97", "x-ratelimit-limit-requests": "100" })), {
    remaining: 97,
    limit: 100,
  });
  assert.equal(readQuota(new Headers()), null);
  assert.equal(retryAfterSeconds(null, "Please try again in 1h2m3s."), 3723);
  assert.equal(retryAfterSeconds(null, "sin pista"), null);
  assert.equal(isDailyLimit(DAILY_429), true);
  assert.equal(isDailyLimit("requests per minute (RPM)"), false);
});

test("/api/translate: un 429 de Groq se devuelve tal cual, con una sola llamada y solo a Groq", async () => {
  serverEnv();
  const calls = mockFetch(() => new Response(DAILY_429, { status: 429, headers: { "retry-after": "60" } }));
  const res = await translatePOST(authed(JSON.stringify({ text: "Hola", sourceHint: "es", forced: true, context: [], glossary: [] }), "application/json"));
  assert.equal(res.status, 429);
  assert.equal(((await res.json()) as { error: string }).error, "provider_quota");
  assert.deepEqual(calls, [GROQ_ENDPOINTS.chat]);
});

test("/api/translate: petición a GPT-OSS 20B con JSON estricto y cuota reenviada", async () => {
  serverEnv();
  let sent: Record<string, unknown> = {};
  const calls = mockFetch((_u, init) => {
    sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const content = JSON.stringify({
      source_lang: "es",
      target_lang: "en",
      translation: "Could we start at half past seven tomorrow?",
      ambiguous: false,
      unintelligible: false,
      notes: "",
    });
    return Response.json(
      { choices: [{ message: { content } }] },
      { headers: { "x-ratelimit-remaining-requests": "99", "x-ratelimit-limit-requests": "100" } },
    );
  });
  const res = await translatePOST(
    authed(JSON.stringify({ text: "¿Podríamos empezar mañana a las siete y media?", sourceHint: "auto", context: [], glossary: [] }), "application/json"),
  );
  const body = (await res.json()) as { translation: string; targetLang: string; quota: { remaining: number } };
  assert.equal(res.status, 200);
  assert.equal(body.translation, "Could we start at half past seven tomorrow?");
  assert.equal(body.targetLang, "en");
  assert.equal(body.quota.remaining, 99);
  assert.equal(sent.model, "openai/gpt-oss-20b");
  assert.equal(sent.include_reasoning, false);
  assert.equal((sent.response_format as { json_schema: { strict: boolean } }).json_schema.strict, true);
  assert.deepEqual(calls, [GROQ_ENDPOINTS.chat]);
});

test("/api/translate: 400 json_validate_failed se aprovecha sin segunda petición", async () => {
  serverEnv();
  const fg = '{"source_lang":"en","target_lang":"es","translation":"¿Dónde está la estación?","ambiguous":false,"unintelligible":false,"notes":""}';
  const calls = mockFetch(() =>
    Response.json({ error: { code: "json_validate_failed", message: "x", failed_generation: fg } }, { status: 400 }),
  );
  const res = await translatePOST(authed(JSON.stringify({ text: "Where is the station?", sourceHint: "auto", context: [], glossary: [] }), "application/json"));
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { translation: string }).translation, "¿Dónde está la estación?");
  assert.equal(calls.length, 1);
});

test("/api/transcribe: Whisper Large V3 Turbo en Groq y 429 sin otro proveedor", async () => {
  serverEnv();
  let model = "";
  const calls = mockFetch((_u, init) => {
    model = String((init?.body as FormData).get("model"));
    return new Response(DAILY_429.replace("openai/gpt-oss-20b", "whisper-large-v3-turbo"), { status: 429 });
  });
  const fd = new FormData();
  fd.append("audio", new Blob([new Uint8Array(4000)], { type: "audio/wav" }), "speech.wav");
  fd.append("lang", "auto");
  const res = await transcribePOST(authed(fd));
  assert.equal(res.status, 429);
  assert.equal(model, "whisper-large-v3-turbo");
  assert.deepEqual(calls, [GROQ_ENDPOINTS.transcriptions]);
});

test("cliente: un 429 no se reintenta (una sola petición)", async () => {
  setAccessCode("codigo-de-prueba");
  const quota = { error: "provider_quota", message: "Cuota agotada", retryable: false };
  let calls = mockFetch(() => Response.json(quota, { status: 429 }));
  await assert.rejects(
    transcribe(new ArrayBuffer(100), "auto", [], undefined, () => {}),
    (e: unknown) => e instanceof ApiError && e.code === "provider_quota" && !e.retryable,
  );
  assert.deepEqual(calls, ["/api/transcribe"]);
  calls = mockFetch(() => Response.json(quota, { status: 429 }));
  await assert.rejects(translate({ text: "Hola", sourceHint: "auto", forced: false, context: [], glossary: [] }, undefined, () => {}));
  assert.deepEqual(calls, ["/api/translate"]);
});

test("interpretación de la salida del modelo", () => {
  const out = '{"source_lang":"en","target_lang":"es","translation":"Hola","ambiguous":true,"unintelligible":false,"notes":""}';
  assert.equal(interpretOutput(out, { forced: false, sourceHint: "auto" })?.ambiguous, true);
  // Idioma forzado por el usuario: manda sobre lo que diga el modelo y anula la ambigüedad.
  const f = interpretOutput(out, { forced: true, sourceHint: "es" });
  assert.equal(f?.sourceLang, "es");
  assert.equal(f?.targetLang, "en");
  assert.equal(f?.ambiguous, false);
  assert.equal(interpretOutput("no es json", { forced: false, sourceHint: "auto" }), null);
  assert.equal(interpretOutput('{"translation":""}', { forced: false, sourceHint: "auto" })?.unintelligible, true);
  assert.equal(failedGeneration('{"error":{"code":"other"}}'), null);
});

test("ajustes antiguos de voz neural se descartan; ahorro de cuota activado por defecto", () => {
  const s = sanitizeSettings({ ttsEngine: "neural", neuralFallback: true, mode: "manual", speechRate: "rápido" });
  assert.equal(s.mode, "manual");
  assert.equal(s.speechRate, DEFAULT_SETTINGS.speechRate);
  assert.ok(!("ttsEngine" in s) && !("neuralFallback" in s));
  assert.equal(DEFAULT_SETTINGS.saveQuota, true);
  assert.equal(sanitizeSettings(null).mode, "auto");
});

test("frases.html: 56 frases bilingües, sin API ni clave", () => {
  const html = readFileSync(join(ROOT, "public", "frases.html"), "utf8");
  const data = html.split("const data=`")[1]?.split("`;")[0] ?? "";
  const rows = data.split("\n").filter((l) => l && !l.startsWith("@"));
  assert.equal(rows.length, 56);
  for (const r of rows) {
    const [es, en] = r.split("|");
    assert.ok(es && en && r.split("|").length === 2, r);
  }
  assert.ok(!/fetch\(|\/api\/|x-tb-access/.test(html));
  assert.ok(html.includes("speechSynthesis"));
});
