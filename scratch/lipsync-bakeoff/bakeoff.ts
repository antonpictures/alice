// Phase 2 bake-off: which mouth source gets closest to the Rhubarb oracle on the
// same 8-utterance / 1682-frame corpus as the Phase 1 report?
//
//   arm 0  band driver (shipping)
//   arm 1  band driver + hysteresis gate + word-level clamp (mouth.ts, Option 1)
//   arm 2  band driver + gate + token-level clamp (Parakeet 110M timestamps)
//   arm 3  audio-only viseme model (@interviewflowai/talking-avatar, MIT, 1 MB)
//
// Metrics, per oracle class:
//   A  coverage: a frame Rhubarb marks M/B/P should read closed  (open <= 0.2)
//   E/F coverage: rounded/puckered frames should read narrow      (width <= 0.95)
//   X  stability: silence frames should read shut                 (open <= 0.05)
// plus latency (ms per utterance, realtime factor) against the 10 ms/frame budget.
//
// Run: pnpm exec tsx scratch/lipsync-bakeoff/bakeoff.ts

import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createFaceDriver } from "../../apps/web/src/lib/orbFace";
import { octaveBands } from "../../apps/web/src/lib/live/spectrum";
import { normalizeAligned } from "../../packages/shared/src/speech/normalize";
import { captionOnsets, placeWords, spokenWords } from "../../packages/shared/src/speech/timing";
import { mouthAt, mouthSpans, timedWords, type MouthSpan } from "../../packages/shared/src/speech/mouth";
import { parseVisemeModel, VisemeStream } from "./viseme-src/visemeModel";

const HERE = dirname(fileURLToPath(import.meta.url));
const CORPUS = join(HERE, "..", "lipsync-oracle", "corpus");
const ROOT = join(HERE, "..", "..");
// sherpa-onnx-node is the agent service's dependency (pnpm keeps it isolated there).
const require = createRequire(join(ROOT, "services", "agent", "package.json"));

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

// ── the viseme model (MIT; source extracted from the package's source map) ──
const OCULUS = ["sil", "aa", "aa", "O", "E", "E", "I", "U", "O", "aa", "O", "aa", "kk", "RR", "nn", "SS", "CH", "TH", "FF", "DD", "kk", "PP"];
const VISEME_SHAPE: Record<string, { open: number; width: number }> = {
  sil: { open: 0, width: 1 }, PP: { open: 0.05, width: 1 }, FF: { open: 0.15, width: 0.95 },
  O: { open: 0.4, width: 0.8 }, U: { open: 0.3, width: 0.7 }, aa: { open: 0.85, width: 1.15 },
  E: { open: 0.5, width: 1.1 }, I: { open: 0.35, width: 1.15 },
  kk: { open: 0.35, width: 1.05 }, RR: { open: 0.4, width: 1.05 }, nn: { open: 0.3, width: 1.0 }, SS: { open: 0.2, width: 1.25 }, CH: { open: 0.25, width: 1.2 }, TH: { open: 0.25, width: 1.1 }, DD: { open: 0.3, width: 1.05 },
};

interface Tally { n: number; aOk: number; efOk: number; xOk: number }
const tally = (): Tally => ({ n: 0, aOk: 0, efOk: 0, xOk: 0 });
const names = ["driver", "driver+gate+word clamp", "driver+gate+token clamp", "viseme model"];

const tallies = [tally(), tally(), tally(), tally()];
let frames = 0;

// ── set up the three engines ────────────────────────────────────────────────
const sherpa = require("sherpa-onnx-node") as { OfflineRecognizer: { createAsync(cfg: unknown): Promise<Asr> } };
interface Asr { createStream(): { acceptWaveform(a: { sampleRate: number; samples: Float32Array }): void }; decodeAsync(s: unknown): Promise<{ text: string; tokens: string[]; timestamps: number[] }> }
const pdir = join(ROOT, "data", "data", "models", "parakeet-110m-int8");
const rss0 = process.memoryUsage().rss;
const asrT0 = performance.now();
const asr = await sherpa.OfflineRecognizer.createAsync({
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    transducer: { encoder: join(pdir, "encoder.int8.onnx"), decoder: join(pdir, "decoder.int8.onnx"), joiner: join(pdir, "joiner.int8.onnx") },
    tokens: join(pdir, "tokens.txt"), modelType: "nemo_transducer", numThreads: 2, provider: "cpu",
  },
});
const asrLoadMs = performance.now() - asrT0;
const asrRss = process.memoryUsage().rss - rss0;
const modelBuf = readFileSync(join(ROOT, "scratch", "talking-avatar-proto", "node_modules", "@interviewflowai", "talking-avatar", "dist", "viseme-model.bin"));
const visemeModel = parseVisemeModel(modelBuf.buffer.slice(modelBuf.byteOffset, modelBuf.byteOffset + modelBuf.byteLength));
const visemeStream = new VisemeStream(visemeModel);

let asrMs = 0, visemeMs = 0, audioMs = 0;
const tokenExamples: string[] = [];

for (const wav of readdirSync(CORPUS).filter((f) => f.endsWith(".wav")).sort()) {
  const base = join(CORPUS, wav.replace(/\.wav$/, ""));
  const text = readFileSync(`${base}.txt`, "utf8").trim();
  const cues = (JSON.parse(readFileSync(`${base}.json`, "utf8")) as { mouthCues: { start: number; end: number; value: string }[] }).mouthCues;
  const { rate, samples } = readWav(join(CORPUS, wav));
  audioMs += (samples.length / rate) * 1000;
  const framesBytes = spectrogram(samples);

  // word onsets from the audio (what the app places), spans for arm 1
  const { said, from } = normalizeAligned(text, "en");
  const words = spokenWords(text, said, from);
  const wordAt = captionOnsets(text, words, placeWords(words, samples, rate));
  const wordSpans = mouthSpans(timedWords(text, wordAt, (samples.length / rate) * 1000));

  // Parakeet on the same audio -> token spans for arm 2
  const st = asr.createStream();
  st.acceptWaveform({ sampleRate: rate, samples });
  const at0 = performance.now();
  const res = await asr.decodeAsync(st);
  asrMs += performance.now() - at0;
  const tokWords: { startMs: number; endMs: number; text: string }[] = [];
  for (let i = 0; i < res.tokens.length; i++) {
    const t = (res.tokens[i] ?? "").replace(/^▁/, "").trim();
    if (!t) continue;
    const startMs = (res.timestamps[i] ?? 0) * 1000;
    const endMs = (res.timestamps[i + 1] ?? res.timestamps[i]!) * 1000;
    tokWords.push({ startMs, endMs, text: t });
  }
  const tokenSpans = mouthSpans(tokWords);
  if (tokenExamples.length < 3) tokenExamples.push(`${text} → ${res.tokens.join("|")}`);

  // viseme ids for arm 3
  const ids: number[] = [];
  const v0 = performance.now();
  visemeStream.push(samples, (id) => ids.push(id));
  visemeMs += performance.now() - v0;

  // one driver per arm, run over the frames
  const drivers = [createFaceDriver(() => 0.5), createFaceDriver(() => 0.5), createFaceDriver(() => 0.5)];
  framesBytes.forEach((bytes, i) => {
    frames++;
    const b5 = octaveBands(bytes, 5);
    const avg = b5.reduce((s, v) => s + v, 0) / b5.length;
    const bands = { low: (b5[0]! + b5[1]!) / 2, mid: b5[2]!, high: (b5[3]! + b5[4]!) / 2, all: avg };
    const ms = i * HOP_MS + HOP_MS / 2;
    const cue = cues.find((c) => ms >= c.start * 1000 && ms < c.end * 1000)?.value ?? "X";
    const poses = [
      drivers[0]!.pose({ dt: HOP_MS / 1000, ...bands, state: "speaking", mood: null, reduced: false }),
      mouthAt(wordSpans, ms, drivers[1]!.pose({ dt: HOP_MS / 1000, ...bands, state: "speaking", mood: null, reduced: false, gate: true })),
      mouthAt(tokenSpans, ms, drivers[2]!.pose({ dt: HOP_MS / 1000, ...bands, state: "speaking", mood: null, reduced: false, gate: true })),
      (({ open, width }) => ({ mouthOpen: open, mouthWidth: width }))(VISEME_SHAPE[OCULUS[ids[i] ?? 0] ?? "sil"]!),
    ];
    poses.forEach((p, arm) => {
      const t = tallies[arm]!;
      t.n++;
      if (cue === "A" && p.mouthOpen <= 0.2) t.aOk++;
      if ((cue === "E" || cue === "F") && p.mouthWidth <= 0.95) t.efOk++;
      if (cue === "X" && p.mouthOpen <= 0.05) t.xOk++;
    });
  });
}

// ── the oracle counts for each class, to turn tallies into coverage ─────────
const classCount = { A: 0, EF: 0, X: 0 };
for (const wav of readdirSync(CORPUS).filter((f) => f.endsWith(".wav"))) {
  const base = join(CORPUS, wav.replace(/\.wav$/, ""));
  const cues = (JSON.parse(readFileSync(`${base}.json`, "utf8")) as { mouthCues: { start: number; end: number; value: string }[] }).mouthCues;
  const { samples } = readWav(join(CORPUS, wav));
  const F = Math.floor(samples.length / Math.round(16000 * HOP_MS / 1000));
  for (let i = 0; i < F; i++) {
    const ms = i * HOP_MS + HOP_MS / 2;
    const cue = cues.find((c) => ms >= c.start * 1000 && ms < c.end * 1000)?.value ?? "X";
    if (cue === "A") classCount.A++;
    if (cue === "E" || cue === "F") classCount.EF++;
    if (cue === "X") classCount.X++;
  }
}

const pct = (x: number) => (100 * x).toFixed(0).padStart(3) + "%";
console.log(`${frames} frames, ${(audioMs / 1000).toFixed(1)} s of audio`);
console.log(`oracle frames: A ${classCount.A}, E/F ${classCount.EF}, X ${classCount.X}`);
console.log("\narm                          A covered   E/F covered   X stable");
names.forEach((name, arm) => {
  const t = tallies[arm]!;
  console.log(`${name.padEnd(28)} ${pct(t.aOk / classCount.A)}        ${pct(t.efOk / classCount.EF)}         ${pct(t.xOk / classCount.X)}`);
});
console.log("\nlatency (this machine):");
console.log(`  Parakeet 110M load ${asrLoadMs.toFixed(0)} ms, RSS +${(asrRss / 1e6).toFixed(0)} MB`);
console.log(`  Parakeet decode   ${asrMs.toFixed(0)} ms total, ${(asrMs / audioMs).toFixed(2)}x realtime (${(asrMs / frames).toFixed(2)} ms/frame)`);
console.log(`  viseme model      ${visemeMs.toFixed(0)} ms total, ${(visemeMs / audioMs).toFixed(3)}x realtime (${(visemeMs / frames).toFixed(3)} ms/frame)`);
console.log(`  budget            10 ms/frame (100 fps)`);
console.log("\nParakeet tokens (why token clamps do or do not close a bilabial):");
for (const t of tokenExamples) console.log(`  ${t}`);
