import { test } from "node:test";
import assert from "node:assert/strict";
import { looksIncomplete, rejectTranscript, isEchoOfRecent, similarity } from "../src/lib/core/text";
import { StateMachine, TRANSITIONS, type State } from "../src/lib/core/machine";
import { encodeWav, pcm16ToFloat32 } from "../src/lib/audio/wav";
import { percentile } from "../src/lib/core/metrics";
import { vadTiming, DEFAULT_SETTINGS } from "../src/lib/core/settings";

test("frases incompletas", () => {
  assert.equal(looksIncomplete("Perdona, quería saber..."), true);
  assert.equal(looksIncomplete("Perdona, quería saber si"), true);
  assert.equal(looksIncomplete("I was wondering if we could"), true);
  assert.equal(looksIncomplete("¿Podríamos empezar mañana a las siete y media?"), false);
  assert.equal(looksIncomplete("Vale"), false);
  assert.equal(looksIncomplete("Yes"), false);
  assert.equal(looksIncomplete("No"), false);
});

test("artefactos de reconocimiento y respuestas cortas legítimas", () => {
  assert.equal(rejectTranscript("Subtítulos realizados por la comunidad de Amara.org", 2000), "hallucination");
  assert.equal(rejectTranscript("Thanks for watching!", 900), "hallucination");
  assert.equal(rejectTranscript("[música]", 900), "empty");
  assert.equal(rejectTranscript("   ", 900), "empty");
  assert.equal(rejectTranscript("you", 200), "noise");
  assert.equal(rejectTranscript("Yes.", 250), null);
  assert.equal(rejectTranscript("No.", 250), null);
  assert.equal(rejectTranscript("Sí", 250), null);
  assert.equal(rejectTranscript("Vale.", 250), null);
  assert.equal(rejectTranscript("Thank you.", 400), null);
});

test("detección de eco de la propia reproducción", () => {
  const now = 100_000;
  const outs = [{ text: "Could we start at half past seven tomorrow?", at: now - 2000 }];
  assert.equal(isEchoOfRecent("could we start at half past seven tomorrow", outs, now), true);
  assert.equal(isEchoOfRecent("Yes, half past seven is fine for me", outs, now), false);
  assert.equal(isEchoOfRecent("Yes", outs, now), false); // las respuestas cortas nunca son eco
  assert.equal(isEchoOfRecent("could we start at half past seven tomorrow", outs, now + 20_000), false);
  assert.ok(similarity("hola qué tal", "hola que tal") === 1);
});

test("máquina de estados: solo transiciones válidas", () => {
  let t = 0;
  const m = new StateMachine(() => t);
  assert.equal(m.go("SPEAKING"), false);
  assert.equal(m.state, "IDLE");
  const path: State[] = [
    "INITIALIZING", "REQUESTING_PERMISSION", "CALIBRATING", "LISTENING", "SPEECH_DETECTED",
    "WAITING_FOR_END_OF_SPEECH", "PROCESSING", "TRANSLATING", "SPEAKING", "RESUMING", "LISTENING",
  ];
  for (const s of path) {
    t += 10;
    assert.equal(m.go(s), true, `→ ${s}`);
  }
  // No se puede saltar de LISTENING a PROCESSING sin detectar voz
  assert.equal(m.go("PROCESSING"), false);
  // SPEAKING no puede volver directamente a LISTENING (debe pasar por RESUMING: margen antieco)
  assert.ok(!TRANSITIONS.SPEAKING.includes("LISTENING"));
  m.forceStop();
  assert.equal(m.state, "STOPPED");
  t += 500;
  assert.equal(m.age, 500);
});

test("todas las transiciones apuntan a estados existentes", () => {
  const states = Object.keys(TRANSITIONS);
  for (const [from, tos] of Object.entries(TRANSITIONS)) {
    for (const to of tos) assert.ok(states.includes(to), `${from} → ${to}`);
  }
});

test("WAV: cabecera y duración correctas", () => {
  const pcm = new Float32Array(16000).map((_, i) => Math.sin(i / 10) * 0.5);
  const buf = encodeWav(pcm, 16000);
  const v = new DataView(buf);
  assert.equal(String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3)), "RIFF");
  assert.equal(v.getUint32(24, true), 16000);
  assert.equal(buf.byteLength, 44 + 32000);
});

test("PCM16 en streaming con trozos de longitud impar", () => {
  const bytes = new Uint8Array([0x00, 0x40, 0x00, 0xc0, 0xff]);
  const a = pcm16ToFloat32(bytes, null);
  assert.equal(a.samples.length, 2);
  assert.equal(a.samples[0], 0.5);
  assert.equal(a.samples[1], -0.5);
  assert.equal(a.carry, 0xff);
  const b = pcm16ToFloat32(new Uint8Array([0x7f]), a.carry);
  assert.equal(b.samples.length, 1);
  assert.equal(b.carry, null);
});

test("percentiles y perfiles de sensibilidad", () => {
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(percentile(Array.from({ length: 20 }, (_, i) => i + 1), 95), 19);
  assert.equal(vadTiming(DEFAULT_SETTINGS).endSilenceMs, 1050);
  assert.equal(vadTiming({ ...DEFAULT_SETTINGS, sensitivity: "fast" }).endSilenceMs, 500);
  assert.equal(vadTiming({ ...DEFAULT_SETTINGS, sensitivity: "patient" }).endSilenceMs, 1300);
});

