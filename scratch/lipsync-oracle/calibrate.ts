// Calibration for the hysteresis silence gate in orbFace.ts (Option 1).
// Prints, per Rhubarb cue and per word, the distribution of the orb's `all`
// band level so close/open thresholds can be picked without clipping soft
// fricatives (s, f, th, sh). Run: pnpm exec tsx scratch/lipsync-oracle/calibrate.ts
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { octaveBands } from "../../apps/web/src/lib/live/spectrum";
import { voiceBands } from "../../apps/web/src/lib/waveOrb";
import { normalizeAligned } from "../../packages/shared/src/speech/normalize";
import { captionOnsets, placeWords, spokenWords } from "../../packages/shared/src/speech/timing";
import { mouthSpans, timedWords } from "../../packages/shared/src/speech/mouth";

const N = 1024, HOP_MS = 10;
function readWav(path: string): { rate: number; samples: Float32Array } {
  const b = readFileSync(path); let off = 12, rate = 0, data: Buffer | null = null;
  while (off + 8 <= b.length) { const id = b.toString("ascii", off, off + 4), size = b.readUInt32LE(off + 4); if (id === "fmt ") rate = b.readUInt32LE(off + 12); if (id === "data") { data = b.subarray(off + 8, off + 8 + size); break; } off += 8 + size + (size & 1); }
  if (!rate || !data) throw new Error(`not WAV: ${path}`);
  const n = Math.floor(data.length / 2), samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = data.readInt16LE(i * 2) / 32768;
  return { rate, samples };
}
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; [im[i], im[j]] = [im[j]!, im[i]!]; } }
  for (let len = 2; len <= n; len <<= 1) { const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang); for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < len / 2; k++) { const ar = re[i + k]!, ai = im[i + k]!; const br = re[i + k + len / 2]! * cr - im[i + k + len / 2]! * ci; const bi = re[i + k + len / 2]! * ci + im[i + k + len / 2]! * wr; re[i + k] = ar + br; im[i + k] = ai + bi; re[i + k + len / 2] = ar - br; im[i + k + len / 2] = ai - bi; const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr; } } }
}
const hann = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
const hannSum = hann.reduce((s, v) => s + v, 0);
function spectrogram(samples: Float32Array): Uint8Array[] {
  const frames: Uint8Array[] = []; let peak = 0; const mags: Float64Array[] = [];
  const step = Math.round(16000 * HOP_MS / 1000);
  for (let at = 0; at + N <= samples.length; at += step) {
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = samples[at + i]! * hann[i]!;
    fft(re, im);
    const m = new Float64Array(N / 2);
    for (let k = 0; k < N / 2; k++) { m[k] = (2 * Math.hypot(re[k]!, im[k]!)) / hannSum; peak = Math.max(peak, m[k]!); }
    mags.push(m);
  }
  const ref = peak || 1;
  for (const m of mags) {
    const bytes = new Uint8Array(m.length);
    for (let k = 0; k < m.length; k++) { const db = 20 * Math.log10(m[k]! / ref + 1e-12); bytes[k] = Math.max(0, Math.min(255, Math.round((255 * (db + 60)) / 60))); }
    frames.push(bytes);
  }
  return frames;
}
function stats(arr: number[]): { n: number; min: number; p10: number; med: number; p90: number; max: number } {
  if (!arr.length) return { n: 0, min: 0, p10: 0, med: 0, p90: 0, max: 0 };
  const s = [...arr].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))];
  return { n: s.length, min: s[0], p10: q(0.1), med: q(0.5), p90: q(0.9), max: s.at(-1)! };
}

const dir = join(dirname(fileURLToPath(import.meta.url)), "corpus");
const byCue = new Map<string, number[]>();
const byWord = new Map<string, number[]>();
for (const wav of readdirSync(dir).filter((f) => f.endsWith(".wav")).sort()) {
  const base = join(dir, wav.replace(/\.wav$/, ""));
  const text = readFileSync(`${base}.txt`, "utf8").trim();
  const cues = (JSON.parse(readFileSync(`${base}.json`, "utf8")) as { mouthCues: { start: number; end: number; value: string }[] }).mouthCues;
  const { rate, samples } = readWav(join(dir, wav));
  const frames = spectrogram(samples);
  const { said, from } = normalizeAligned(text, "en");
  const words = spokenWords(text, said, from);
  const onsets = captionOnsets(text, words, placeWords(words, samples, rate));
  const spans = mouthSpans(timedWords(text, onsets, (samples.length / rate) * 1000));
  const driver = null;
  frames.forEach((bytes, i) => {
    const b5 = octaveBands(bytes, 5);
    const bands = voiceBands(b5, b5.reduce((s, v) => s + v, 0) / b5.length);
    const ms = i * HOP_MS + HOP_MS / 2;
    const cue = cues.find((c) => ms >= c.start * 1000 && ms < c.end * 1000)?.value ?? "X";
    const arr = byCue.get(cue) ?? []; arr.push(bands.all); byCue.set(cue, arr);
    const span = spans.find((s) => ms >= s.startMs && ms < s.endMs);
    if (span) { const warr = byWord.get(span.word.toLowerCase()) ?? []; warr.push(bands.all); byWord.set(span.word.toLowerCase(), warr); }
  });
}
console.log("=== by Rhubarb cue ===");
for (const k of ["A", "B", "C", "D", "E", "F", "G", "H", "X"]) {
  const s = stats(byCue.get(k) ?? []);
  if (s.n) console.log(`${k}: n=${s.n} min=${s.min.toFixed(3)} p10=${s.p10.toFixed(3)} med=${s.med.toFixed(3)} p90=${s.p90.toFixed(3)} max=${s.max.toFixed(3)}`);
}
console.log("\n=== soft-fricative / rounding words (lowest medians) ===");
[...byWord.entries()].sort((a, b) => stats(a[1]).med - stats(b[1]).med).slice(0, 18).forEach(([w, a]) => {
  const s = stats(a); console.log(`${w.padEnd(12)} n=${String(s.n).padStart(4)} med=${s.med.toFixed(3)} p10=${s.p10.toFixed(3)} p90=${s.p90.toFixed(3)}`);
});
console.log("\n=== words with A-cue overlap (closure candidates) ===");
// print words whose spans overlap any A cue frame
const closureWords = new Set<string>();
for (const wav of readdirSync(dir).filter((f) => f.endsWith(".wav")).sort()) {
  const base = join(dir, wav.replace(/\.wav$/, ""));
  const text = readFileSync(`${base}.txt`, "utf8").trim();
  const cues = (JSON.parse(readFileSync(`${base}.json`, "utf8")) as { mouthCues: { start: number; end: number; value: string }[] }).mouthCues;
  const { rate, samples } = readWav(join(dir, wav));
  const frames = spectrogram(samples);
  const { said, from } = normalizeAligned(text, "en");
  const words = spokenWords(text, said, from);
  const onsets = captionOnsets(text, words, placeWords(words, samples, rate));
  const spans = mouthSpans(timedWords(text, onsets, (samples.length / rate) * 1000));
  frames.forEach((_, i) => {
    const ms = i * HOP_MS + HOP_MS / 2;
    const cue = cues.find((c) => ms >= c.start * 1000 && ms < c.end * 1000)?.value;
    if (cue === "A") {
      const sp = spans.find((s) => ms >= s.startMs && ms < s.endMs);
      if (sp) closureWords.add(sp.word.toLowerCase());
    }
  });
}
console.log([...closureWords].sort().join(", "));
