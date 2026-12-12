import { test } from "node:test";
import assert from "node:assert/strict";
import { Vad, FRAME_SAMPLES, SAMPLE_RATE, type VadEvent } from "../src/lib/audio/vad";

// Generador determinista de ruido
let seed = 12345;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff - 0.5;
};

type Seg = { kind: "noise" | "speech" | "thump" | "hiss"; ms: number; amp?: number };

function synth(segs: Seg[]): Float32Array {
  const total = segs.reduce((a, s) => a + Math.round((s.ms / 1000) * SAMPLE_RATE), 0);
  const out = new Float32Array(total);
  let o = 0;
  for (const s of segs) {
    const n = Math.round((s.ms / 1000) * SAMPLE_RATE);
    for (let i = 0; i < n; i++, o++) {
      const t = o / SAMPLE_RATE;
      let x = rnd() * 0.004; // ruido ambiente ≈ -55 dBFS
      if (s.kind === "speech") {
        // Voz sintética: F0 140 Hz con armónicos y modulación silábica de 4 Hz
        const env = 0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t);
        let v = 0;
        for (let h = 1; h <= 18; h++) v += Math.sin(2 * Math.PI * 140 * h * t) / h;
        x += (s.amp ?? 0.12) * env * v * 0.5;
      } else if (s.kind === "thump") {
        // Golpe grave: 50 Hz con caída rápida
        x += 0.5 * Math.exp(-i / 300) * Math.sin(2 * Math.PI * 50 * t);
      } else if (s.kind === "hiss") {
        x += rnd() * 0.25; // soplido/respiración de banda ancha
      }
      out[o] = x;
    }
  }
  return out;
}

function run(vad: Vad, pcm: Float32Array): { events: VadEvent["type"][]; at: number[] } {
  const events: VadEvent["type"][] = [];
  const at: number[] = [];
  for (let i = 0; i + FRAME_SAMPLES <= pcm.length; i += FRAME_SAMPLES) {
    for (const e of vad.push(pcm.slice(i, i + FRAME_SAMPLES))) {
      events.push(e.type);
      at.push((i / SAMPLE_RATE) * 1000);
    }
  }
  return { events, at };
}

test("frase normal: inicio, pausa especulativa y candidato de fin", () => {
  const vad = new Vad({ endSilenceMs: 800, speculativeMs: 440 });
  const r = run(vad, synth([{ kind: "noise", ms: 600 }, { kind: "speech", ms: 1500 }, { kind: "noise", ms: 1200 }]));
  assert.deepEqual(r.events, ["start", "pause", "endCandidate"]);
  const u = vad.commit();
  assert.ok(u);
  // pre-roll (≈340 ms) + voz (1500) + cola (200)
  assert.ok(u.durationMs >= 1800 && u.durationMs <= 2300, `duración ${u.durationMs}`);
});

test("el pre-roll conserva el audio previo a la detección (primera palabra)", () => {
  const vad = new Vad({ prerollMs: 340 });
  const pcm = synth([{ kind: "noise", ms: 600 }, { kind: "speech", ms: 800 }, { kind: "noise", ms: 1200 }]);
  run(vad, pcm);
  const u = vad.commit();
  assert.ok(u);
  // Las primeras muestras deben ser ruido previo (silencio), no voz: el inicio de la voz no se ha perdido.
  const first = u.pcm.slice(0, 1600);
  const rms = Math.sqrt(first.reduce((a, x) => a + x * x, 0) / first.length);
  assert.ok(rms < 0.01, `el comienzo debería ser el pre-roll silencioso, rms=${rms}`);
});

test("pausa breve a mitad de frase no corta la intervención", () => {
  const vad = new Vad({ endSilenceMs: 800, speculativeMs: 440 });
  const r = run(
    vad,
    synth([
      { kind: "noise", ms: 600 },
      { kind: "speech", ms: 900 },
      { kind: "noise", ms: 600 }, // "Perdona, quería saber..."
      { kind: "speech", ms: 900 },
      { kind: "noise", ms: 1200 },
    ]),
  );
  assert.deepEqual(r.events, ["start", "pause", "resume", "pause", "endCandidate"]);
});

test("prórroga: extend() retrasa el fin de frase", () => {
  const vad = new Vad({ endSilenceMs: 500, speculativeMs: 280 });
  const pcm = synth([{ kind: "noise", ms: 600 }, { kind: "speech", ms: 800 }, { kind: "noise", ms: 2000 }]);
  let candidates = 0;
  let extended = false;
  for (let i = 0; i + FRAME_SAMPLES <= pcm.length; i += FRAME_SAMPLES) {
    for (const e of vad.push(pcm.slice(i, i + FRAME_SAMPLES))) {
      if (e.type === "endCandidate") {
        candidates++;
        if (!extended) {
          vad.extend(700);
          extended = true;
        }
      }
    }
  }
  assert.equal(candidates, 2);
});

test("respuesta corta legítima ('Yes', ~300 ms) no se descarta", () => {
  const vad = new Vad();
  const r = run(vad, synth([{ kind: "noise", ms: 600 }, { kind: "speech", ms: 300 }, { kind: "noise", ms: 1200 }]));
  assert.ok(r.events.includes("start"));
  assert.ok(r.events.includes("endCandidate"));
  assert.ok(!r.events.includes("discard"));
});

test("un golpe grave no inicia una intervención", () => {
  const vad = new Vad();
  const r = run(vad, synth([{ kind: "noise", ms: 600 }, { kind: "thump", ms: 120 }, { kind: "noise", ms: 1200 }]));
  assert.ok(!r.events.includes("endCandidate"), r.events.join(","));
});

test("un soplido breve de banda ancha no produce intervención", () => {
  const vad = new Vad();
  const r = run(vad, synth([{ kind: "noise", ms: 600 }, { kind: "hiss", ms: 100 }, { kind: "noise", ms: 1200 }]));
  assert.ok(!r.events.includes("endCandidate"), r.events.join(","));
});

test("modo manual: graba entre beginManual y endManual sin eventos automáticos", () => {
  const vad = new Vad();
  vad.setManual(true);
  const pcm = synth([{ kind: "noise", ms: 600 }, { kind: "speech", ms: 1000 }, { kind: "noise", ms: 300 }]);
  const half = Math.floor((600 / 1000) * SAMPLE_RATE / FRAME_SAMPLES) * FRAME_SAMPLES;
  const r1 = run(vad, pcm.slice(0, half));
  vad.beginManual();
  const r2 = run(vad, pcm.slice(half));
  const u = vad.endManual();
  assert.equal(r1.events.length + r2.events.length, 0);
  assert.ok(u && u.voicedMs > 500 && u.durationMs >= 1300);
});

test("resetUtterance (antieco) descarta audio pendiente y pre-roll", () => {
  const vad = new Vad();
  run(vad, synth([{ kind: "noise", ms: 600 }, { kind: "speech", ms: 600 }]));
  assert.ok(vad.inSpeech);
  vad.resetUtterance();
  assert.equal(vad.inSpeech, false);
  assert.equal(vad.commit(), null);
});
