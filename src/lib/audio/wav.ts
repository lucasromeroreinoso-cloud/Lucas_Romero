/** Codificación WAV PCM 16 bits mono y utilidades de conversión. Sin dependencias. */

export function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const bytes = samples.length * 2;
  const buf = new ArrayBuffer(44 + bytes);
  const v = new DataView(buf);
  const w = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  w(0, "RIFF");
  v.setUint32(4, 36 + bytes, true);
  w(8, "WAVE");
  w(12, "fmt ");
  v.setUint32(16, 16, true); // tamaño del bloque fmt
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, "data");
  v.setUint32(40, bytes, true);
  let o = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    o += 2;
  }
  return buf;
}

/** Normaliza suavemente el pico a ~-3 dBFS para mejorar el reconocimiento con voces bajas. */
export function normalizePeak(samples: Float32Array, target = 0.7): Float32Array {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i] ?? 0));
  if (peak < 1e-4 || peak >= target) return samples;
  const g = Math.min(8, target / peak);
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = (samples[i] ?? 0) * g;
  return out;
}

/**
 * Convierte bytes PCM s16le a Float32. Devuelve también el byte sobrante si el trozo
 * llega con longitud impar (frecuente en streaming).
 */
export function pcm16ToFloat32(chunk: Uint8Array, carry: number | null): { samples: Float32Array; carry: number | null } {
  let bytes = chunk;
  if (carry !== null) {
    const merged = new Uint8Array(chunk.length + 1);
    merged[0] = carry;
    merged.set(chunk, 1);
    bytes = merged;
  }
  const even = bytes.length - (bytes.length % 2);
  const out = new Float32Array(even / 2);
  const v = new DataView(bytes.buffer, bytes.byteOffset, even);
  for (let i = 0; i < out.length; i++) out[i] = v.getInt16(i * 2, true) / 0x8000;
  return { samples: out, carry: bytes.length % 2 ? (bytes[bytes.length - 1] ?? 0) : null };
}
