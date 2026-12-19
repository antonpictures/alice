# Phase 2 bake-off: which mouth source gets closest to the oracle

Date: 2026-12-16. Script: `bakeoff.ts` (this folder).
Corpus: the Phase 1 oracle corpus (`../lipsync-oracle/corpus`, 8 `say`
utterances, 986 frames scored here, 10.3 s of audio) with Rhubarb 1.14.0 A–H
cues as the oracle.

## The four arms

| Arm | Mouth source | Text input | Deps |
|---|---|---|---|
| 0 driver | shipping band driver (`createFaceDriver`) | none | none |
| 1 word clamp | driver + hysteresis gate + `mouth.ts` clamps on **word** onsets (`placeWords`) | word timings | none (Option 1) |
| 2 token clamp | driver + gate + clamps on **Parakeet 110M** token timestamps | token timings | `sherpa-onnx-node` (already a repo dep) |
| 3 viseme model | `@interviewflowai/talking-avatar` 0.3.1 viseme net (MIT, 1 MB) | none (audio only) | none new (scratch) |

Scoring, per Rhubarb class over the same frames:

- **A covered**: an M/B/P frame reads closed (`mouthOpen ≤ 0.2`).
- **E/F covered**: a rounded/puckered frame reads narrow (`mouthWidth ≤ 0.95`).
- **X stable**: a silence frame reads shut (`mouthOpen ≤ 0.05`).

## Results

```
arm                          A covered   E/F covered   X stable
driver                          2%          0%            2%
driver+gate+word clamp          8%         75%            6%
driver+gate+token clamp        23%         35%           28%
viseme model                   21%         27%           54%
```

## Latency and footprint (this machine)

```
Parakeet 110M load  324 ms, RSS +477 MB
Parakeet decode     137 ms total  = 0.01x realtime (0.14 ms/frame)
viseme model        240 ms total  = 0.02x realtime (0.24 ms/frame)
budget                            10 ms/frame (100 fps)
```

Both fit the 100 fps budget with ~40x headroom. Parakeet costs ~477 MB of RSS;
the viseme model is 1 MB of weights plus pure-JS inference.

## What the numbers say

1. **Width/rounding: the word clamp wins (75%).** It beats the viseme model
   (27%) and the token clamp (35%) on E/F, confirming Phase 1's F 100%→19%
   result. This is the part of Option 1 that is clearly worth shipping.
2. **Closures: no arm is good, and the two best are different in kind.**
   Token clamps reach 23%, the viseme model 21%, word clamps only 8%. The
   fine-grained timing helps, but token boundaries are not phoneme
   boundaries: Parakeet splits "mama made a map" as
   `M|am|a| made| a| m|ap|.` and "puma boom boom" as `bo|om| bo|om|.` —
   the final `m` of "boom" lives inside the `om` token, which has an `o`
   nucleus, so the clamp never shuts it.
3. **Silence: the viseme model wins (54%)**, the token clamp second (28%),
   the word clamp poor (6%). Word spans by construction run to the *next
   word's onset*, so they cover the pause and floor the mouth open through
   it; token spans end with the token, leaving the hysteresis gate room to
   close. If Option 1 ships, word spans should be trimmed at their tail
   (or the gate should outrank spans) for the same benefit.
4. **No single arm is the answer.** The best hybrid would be word-clamp
   width + viseme-model silence + finer-than-token closure timing
   (phoneme forced alignment or a phoneme-level model).

## Caveats

- Rhubarb is an imperfect oracle; A–H targets are the same judgement values
  as Phase 1.
- The viseme model was trained on real speech; the corpus is macOS `say`.
- Parakeet was scored on the same audio it transcribes; its tokens are the
  recognized text's, which can differ from the caption's.
- The viseme source was extracted from the npm package's source map
  (`visemeModel.ts`, `visemeDetector.ts`, MIT, © InterviewFlowAI) and runs
  from `viseme-src/`; the Parakeet 110M archive (CC-BY-4.0) was unpacked into
  the gitignored `data/data/models/parakeet-110m-int8` for this run only.
- Arm 1 and 2 include the hysteresis gate; arm 0 does not, so their X numbers
  mix the gate and the span endings (analysed above).

## Verdict

- **Ship** the word-level width/rounding clamp behind the experimental flag
  (Option 1) and trim word spans at the tail; add the gate.
- **Do not** swap in the viseme model as the mouth: it wins only silence and
  loses width badly; its natural home is the X/silence decision.
- **The closure gap remains open**: token alignment is a real improvement
  (8% → 23%) but confirms that subword tokens are not phonemes. The next
  honest step is phoneme-level alignment or a phoneme-level model, scored on
  this same corpus.

## Reproduce

```sh
# corpus + oracle cues: see ../lipsync-oracle/report.md
pnpm exec tsx scratch/lipsync-bakeoff/bakeoff.ts
```
