/* TalkBridge — AudioWorklet de captura.
 * Convierte la señal del micrófono (frecuencia real del dispositivo, normalmente 48 kHz en iPhone)
 * a 16 kHz mono con filtro paso bajo anti-aliasing y envía tramas de 20 ms (320 muestras)
 * al hilo principal. El VAD y la lógica de turnos viven en el hilo principal (testeables).
 */
const TARGET_RATE = 16000;
const FRAME = 320; // 20 ms a 16 kHz

class TbCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / TARGET_RATE; // p. ej. 3.0 a 48 kHz, 2.75625 a 44.1 kHz
    this.pos = 0;
    this.prev = 0;
    this.frame = new Float32Array(FRAME);
    this.fi = 0;
    // Biquad paso bajo (RBJ) a 7 kHz, Q 0.707, aplicado a la frecuencia de entrada.
    const fc = Math.min(7000, sampleRate * 0.45);
    const w0 = (2 * Math.PI * fc) / sampleRate;
    const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
    const cos = Math.cos(w0);
    const a0 = 1 + alpha;
    this.b0 = (1 - cos) / 2 / a0;
    this.b1 = (1 - cos) / a0;
    this.b2 = (1 - cos) / 2 / a0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
    this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0;
    this.port.postMessage({ type: "ready", sampleRate });
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) return true;
    const ch0 = input[0];
    const ch1 = input.length > 1 ? input[1] : null;
    for (let i = 0; i < ch0.length; i++) {
      const x = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
      const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
      this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
      // Remuestreo por interpolación lineal entre la muestra anterior (prev) y la actual (y).
      while (this.pos <= 1) {
        const s = this.prev + (y - this.prev) * this.pos;
        this.frame[this.fi++] = s;
        if (this.fi === FRAME) {
          this.port.postMessage({ type: "frame", data: this.frame }, [this.frame.buffer]);
          this.frame = new Float32Array(FRAME);
          this.fi = 0;
        }
        this.pos += this.step;
      }
      this.pos -= 1;
      this.prev = y;
    }
    return true;
  }
}

registerProcessor("tb-capture", TbCaptureProcessor);
