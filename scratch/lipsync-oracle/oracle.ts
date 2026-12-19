// Phase 1 oracle: how far the shipping band-driven mouth is from Rhubarb's
// text-aware mouth shapes, and whether grapheme clamps (mouth.ts) close the gap.
//
// For each corpus utterance (make-corpus.sh wrote WAV + text; Rhubarb wrote the
// A-H cues into .json):
//  1. bands per 10 ms frame from the WAV (FFT -> octaveBands, the app's own fold),
//  2. the shipping face driver (createFaceDriver) at 100 fps, speaking state,
//  3. word onsets by placeWords (the app's source of truth when the engine times
//     nothing), -> mouthSpans -> mouthAt as the clamp overlay,
//  4. per Rhubarb cue class: the driver's mouth before and after the clamp.
//
// The analyser emulation is RELATIVE: per utterance the peak bin magnitude is
// 0 dB and the floor -60 dB (AnalyserNode-style byte conversion). The app's
// absolute calibration comes from its room-denoise step, which a file-based
// oracle does not have, so the sensitivity line repeats the closure numbers at
// other floors and the report only trusts conclusions that survive them.
//
// Run: pnpm exec tsx scratch/lipsync-oracle/oracle.ts

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { octaveBands } from "../../apps/web/src/lib/live/spectrum";
import { createFaceDriver } from "../../apps/web/src/lib/orbFace";
import { normalizeAligned } from "../../packages/shared/src/speech/normalize";
import { captionOnsets, placeWords, spokenWords } from "../../packages/shared/src/speech/timing";
import { mouthAt, mouthSpans, timedWords } from "../../packages/shared/src/speech/mouth";

const N = 1024, HOP_MS = 10;

function readWav(path: string): { rate: number; samples: Float32Array } {
  const b = readFileSync(path);
  let off = 12, rate = 0, data: Buffer | null = null;
  while (off + 8 <= b.length) {
    const id = b.toString("ascii", off, off + 4), size = b.readUInt32LE(off + 4);
    if (id === "fmt ") rate = b.readUInt32LE(off + 12);
    if (id === "data") { data = b.subarray(off + 8, off + 8 + size); break; }
    off += 8 + size + (size & 1);
  }
  if (!rate || !data) throw new Error(`not PCM WAV: ${path}`);
  const n = Math.floor(data.length / 2), samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = data.readInt16LE(i * 2) / 32768;
  return { rate, samples };
}

/** In-place radix-2 FFT; `re`/`im` lengths must be a power of two. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; [im[i], im[j]] = [im[j]!, im[i]!]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ar = re[i + k]!, ai = im[i + k]!;
        const br = re[i + k + len / 2]! * cr - im[i + k + len / 2]! * ci;
        const bi = re[i + k + len / 2]! * ci + im[i + k + len / 2]! * wr;
        re[i + k] = ar + br; im[i + k] = ai + bi;
        re[i + k + len / 2] = ar - br; im[i + k + len / 2] = ai - bi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

const hann = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
const hannSum = hann.reduce((s, v) => s + v, 0);

/** Byte-spectrum frames, AnalyserNode-style: magnitude in dB over a floor, 0..255. */
function spectrogram(samples: Float32Array, dbMin: number): Uint8Array[] {
  const frames: Uint8Array[] = [];
  let peak = 0;
  const mags: Float64Array[] = [];
  for (let at = 0; at + N <= samples.length; at += (HOP_MS * 16000) / 1000) {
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
    for (let k = 0; k < m.length; k++) {
      const db = 20 * Math.log10(m[k]! / ref + 1e-12);
      bytes[k] = Math.max(0, Math.min(255, Math.round((255 * (db - dbMin)) / -dbMin)));
    }
    frames.push(bytes);
  }
  return frames;
}

// Rhubarb's documented mouth shapes as (open, width) targets: A is the M/B/P
// closure, B/C/D open wider in that order, E/F round and pucker, G is F/V,
// H is L. The numbers are this script's judgement, not Rhubarb's.
const SHAPE: Record<string, { open: number; width: number }> = {
  A: { open: 0.05, width: 1.0 }, B: { open: 0.35, width: 1.15 }, C: { open: 0.55, width: 1.1 },
  D: { open: 0.85, width: 1.15 }, E: { open: 0.4, width: 0.8 }, F: { open: 0.3, width: 0.7 },
  G: { open: 0.15, width: 0.95 }, H: { open: 0.4, width: 1.0 }, X: { open: 0, width: 1 },
};

/** What a class makes visually wrong: a closure that gapes, rounding that
 *  spreads, a wide-open vowel with a shut jaw. */
function fails(cue: string, open: number, width: number): boolean {
  if (cue === "A") return open > 0.2;
  if (cue === "E" || cue === "F") return width > 0.95;
  if (cue === "D") return open < 0.4;
  return false;
}

interface Row { n: number; open: number; clampOpen: number; width: number; clampWidth: number; bad: number; badClamp: number }
const row = (): Row => ({ n: 0, open: 0, clampOpen: 0, width: 0, clampWidth: 0, bad: 0, badClamp: 0 });

function run(dbMin: number, dir: string): { byShape: Map<string, Row>; silence: Row } {
  const byShape = new Map<string, Row>(), silence = row();
  for (const wav of readdirSync(dir).filter((f) => f.endsWith(".wav")).sort()) {
    const base = join(dir, wav.replace(/\.wav$/, ""));
    const text = readFileSync(`${base}.txt`, "utf8").trim();
    const cues = (JSON.parse(readFileSync(`${base}.json`, "utf8")) as { mouthCues: { start: number; end: number; value: string }[] }).mouthCues;
    const { rate, samples } = readWav(join(dir, wav));
    const frames = spectrogram(samples, dbMin);

    // The clamp overlay's input: word onsets from the audio, as the app places them.
    const { said, from } = normalizeAligned(text, "en");
    const words = spokenWords(text, said, from);
    const onsets = captionOnsets(text, words, placeWords(words, samples, rate));
    const spans = mouthSpans(timedWords(text, onsets, (samples.length / rate) * 1000));

    const driver = createFaceDriver(() => 0.5);
    const dt = HOP_MS / 1000;
    frames.forEach((bytes, i) => {
      const b5 = octaveBands(bytes, 5);
      // waveOrb's fold of five octave bands into the orb's three plus a level.
      const avg = b5.reduce((s, v) => s + v, 0) / b5.length;
      const pose = driver.pose({ dt, low: (b5[0]! + b5[1]!) / 2, mid: b5[2]!, high: (b5[3]! + b5[4]!) / 2, all: avg, state: "speaking", mood: null, reduced: false });
      const ms = i * HOP_MS + HOP_MS / 2;
      const clamped = mouthAt(spans, ms, pose);
      const cue = cues.find((c) => ms >= c.start * 1000 && ms < c.end * 1000)?.value ?? "X";
      const r = cue === "X" ? silence : byShape.get(cue) ?? (byShape.set(cue, row()), byShape.get(cue)!);
      r.n++; r.open += pose.mouthOpen; r.clampOpen += clamped.mouthOpen;
      r.width += pose.mouthWidth; r.clampWidth += clamped.mouthWidth;
      if (fails(cue, pose.mouthOpen, pose.mouthWidth)) r.bad++;
      if (fails(cue, clamped.mouthOpen, clamped.mouthWidth)) r.badClamp++;
    });
  }
  return { byShape, silence };
}

const pct = (x: number) => (100 * x).toFixed(0).padStart(3) + "%";
const mean = (s: number, n: number) => (n ? s / n : 0);
const what: Record<string, string> = { A: "jaw should be shut", B: "", C: "", D: "jaw should be wide", E: "lips should be round", F: "lips should be puckered", G: "", H: "" };

const CORPUS = join(dirname(fileURLToPath(import.meta.url)), "corpus");
const primary = run(-60, CORPUS);
console.log("shape frames  open→clamp   width→clamp  fails→after  oracle");
for (const k of ["A", "B", "C", "D", "E", "F", "G", "H"]) {
  const r = primary.byShape.get(k);
  if (!r) continue;
  console.log(`${k}     ${String(r.n).padStart(5)}  ${mean(r.open, r.n).toFixed(2)}→${mean(r.clampOpen, r.n).toFixed(2)}      ${mean(r.width, r.n).toFixed(2)}→${mean(r.clampWidth, r.n).toFixed(2)}     ${pct(r.bad / r.n)}→${pct(r.badClamp / r.n)}    ${what[k] ?? ""}`);
}
const s = primary.silence;
console.log(`X     ${String(s.n).padStart(5)}  ${mean(s.open, s.n).toFixed(2)}→${mean(s.clampOpen, s.n).toFixed(2)}      ${mean(s.width, s.n).toFixed(2)}→${mean(s.clampWidth, s.n).toFixed(2)}     ${pct(s.bad / s.n)}→${pct(s.badClamp / s.n)}    (silence)`);
// Sensitivity: the closure verdict at other dB floors.
for (const dbMin of [-45, -75]) {
  const a = run(dbMin, CORPUS).byShape.get("A");
  if (a) console.log(`A at ${dbMin} dB floor: open ${mean(a.open, a.n).toFixed(2)}→${mean(a.clampOpen, a.n).toFixed(2)}, fails ${pct(a.bad / a.n)}→${pct(a.badClamp / a.n)}, n=${a.n}`);
}
