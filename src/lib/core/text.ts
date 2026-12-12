/** Heurísticas de texto: artefactos de reconocimiento, frases incompletas y eco. Lógica pura. */

export function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Frases típicas que los modelos de voz "alucinan" con ruido o silencio. Siempre se descartan. */
const ALWAYS_HALLUCINATION = [
  "subtitulos realizados por la comunidad de amara org",
  "subtitulos por la comunidad de amara org",
  "gracias por ver el video",
  "gracias por ver",
  "suscribete",
  "suscribete al canal",
  "thanks for watching",
  "thank you for watching",
  "please subscribe",
  "like and subscribe",
  "amara org",
];

/** Muy cortas y ambiguas: solo se descartan si casi no hubo voz real (tos, golpe). */
const WEAK_HALLUCINATION = ["you", "bye", "uh", "um", "hmm", "mm", "eh", "ah", "oh", "the", "music", "musica"];

export type Rejection = "empty" | "noise" | "hallucination" | null;

export function rejectTranscript(text: string, voicedMs: number): Rejection {
  // Quita marcas de no-habla: [música], (tos), *cough*
  const stripped = text.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, " ");
  const n = normalize(stripped);
  if (!n) return "empty";
  if (ALWAYS_HALLUCINATION.some((h) => n === h || (n.includes(h) && h.length > 12))) return "hallucination";
  if (WEAK_HALLUCINATION.includes(n) && voicedMs < 450) return "noise";
  return null;
}

const INCOMPLETE_ES = new Set([
  "y", "o", "pero", "que", "de", "del", "a", "al", "en", "con", "para", "por", "porque", "si", "cuando",
  "como", "el", "la", "los", "las", "un", "una", "mi", "tu", "su", "muy", "mas", "entonces", "pues",
  "bueno", "este", "esta", "sea", "quería", "queria", "saber", "decir", "sin", "sobre", "hasta", "desde",
  "aunque", "mientras", "donde", "nos", "le", "les", "se", "lo",
]);
const INCOMPLETE_EN = new Set([
  "and", "or", "but", "that", "the", "a", "an", "to", "of", "in", "on", "at", "for", "with", "because",
  "if", "when", "so", "my", "your", "our", "their", "um", "uh", "erm", "er", "would", "could", "should",
  "is", "are", "was", "were", "about", "from", "into", "than", "then", "which", "who", "whether", "like",
]);

/** ¿El texto parcial parece una frase claramente incompleta? */
export function looksIncomplete(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (/(\.\.\.|…|,|;|:|-)\s*$/.test(t)) return true;
  if (/[.?!¿¡]\s*$/.test(t)) return false;
  const words = normalize(t).split(" ");
  if (words.length < 2) return false; // "Vale", "Yes": completas
  const last = words[words.length - 1] ?? "";
  return INCOMPLETE_ES.has(last) || INCOMPLETE_EN.has(last);
}

/** Similitud de Jaccard sobre bigramas de palabras (0..1). */
export function similarity(a: string, b: string): number {
  const grams = (s: string) => {
    const w = normalize(s).split(" ").filter(Boolean);
    const g = new Set<string>();
    if (w.length === 1 && w[0]) g.add(w[0]);
    for (let i = 0; i < w.length - 1; i++) g.add(`${w[i]} ${w[i + 1]}`);
    return g;
  };
  const A = grams(a);
  const B = grams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  A.forEach((x) => {
    if (B.has(x)) inter++;
  });
  return inter / (A.size + B.size - inter);
}

/** ¿El texto reconocido es la propia reproducción de la app captada por el micrófono? */
export function isEchoOfRecent(text: string, recentOutputs: { text: string; at: number }[], now: number, windowMs = 8000): boolean {
  const n = normalize(text);
  if (n.split(" ").length < 3) return false; // respuestas cortas legítimas nunca se tratan como eco
  return recentOutputs.some((o) => now - o.at <= windowMs && similarity(text, o.text) >= 0.6);
}
