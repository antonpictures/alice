// Times the clone voice's ONNX LM at several intra-op thread counts, so the
// thread choice is measured on this Mac instead of guessed. Run from
// services/agent: pnpm exec tsx ../../scratch/clone-threads-bench.ts
import { readFileSync } from "node:fs";
import { loadChatterbox } from "../services/agent/src/voice/chatterbox.ts";

const MODEL = "/Users/ioanganton/Music/Imperial Daily/data/data/models/chatterbox-turbo";
const REF = "/Users/ioanganton/Music/Imperial Daily/data/data/voices/1a6f1bff-b78d-45f5-8de6-d6c6de0fdc20.wav";
const TEXT = "Are we picking up tonight?";
const RUNS = 3;

function readWav(path: string): Float32Array {
  const b = readFileSync(path);
  const ch = b.readUInt16LE(22), rate = b.readUInt32LE(24);
  let i = 12;
  while (i + 8 < b.length) {
    const id = b.toString("ascii", i, i + 4), size = b.readUInt32LE(i + 4);
    if (id === "data") {
      const pcm = new Float32Array(size / 2);
      for (let k = 0; k < pcm.length; k++) pcm[k] = b.readInt16LE(i + 8 + k * 2) / 32768;
      return pcm;
    }
    i += 8 + size + (size & 1);
  }
  throw new Error(`${path}: no data chunk (${ch} ch, ${rate} Hz)`);
}

const wav = readWav(REF);
for (const threads of [1, 2, 4, 6]) {
  const t0 = performance.now();
  const cb = await loadChatterbox(MODEL, { lm: "q4", decoder: "" }, "cpu", threads);
  const load = performance.now() - t0;
  const voice = await cb.voice(wav);
  const times: number[] = [];
  let audio = 0;
  for (let r = 0; r < RUNS + 1; r++) {
    const s = performance.now();
    const out = await cb.synth(TEXT, voice);
    const ms = performance.now() - s;
    audio = out.length / 24000;
    if (r) times.push(ms);
  }
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)]!;
  console.log(`threads ${threads}: load ${Math.round(load)} ms · synth median ${Math.round(median)} ms · audio ${audio.toFixed(2)} s · rtf ${(median / 1000 / audio).toFixed(2)}`);
  await cb.close();
}
process.exit(0);
