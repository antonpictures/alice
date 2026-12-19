# Phase 1 oracle: band-driven mouth vs Rhubarb lip sync

Date: 2026-12-16. Repo: Imperial Daily @ `1b22f90e`.
Script: `oracle.ts` (this folder). Corpus builder: `make-corpus.sh`.
Rhubarb Lip Sync 1.14.0 (MIT), macOS release, unpacked OUTSIDE the repo
(`$TMPDIR/rhubarb/...`, 87 MB zip) — nothing was added to repo dependencies.

## What ran

For 8 `say` utterances (16 kHz mono WAV + exact text, `corpus/`):

1. Rhubarb, `-f json --dialogFile <text>` → A–H mouth cues with times (the oracle).
2. Offline bands per 10 ms frame: FFT 1024 Hann → `octaveBands` (the app's own
   fold, `apps/web/src/lib/live/spectrum.ts`) → the 5→3 fold from
   `waveOrb.voiceBands`. AnalyserNode-style byte conversion, per-utterance peak
   = 0 dB, floor −60 dB (relative: a file has no room-denoise calibration).
3. The shipping face driver, `createFaceDriver()` from `orbFace.ts`, 100 fps,
   state `speaking`, no mood, no reduced motion.
4. Word onsets exactly as the app places them when the engine times nothing:
   `placeWords` on the WAV (`timing.ts`) → `captionOnsets` →
   `timedWords` → `mouthSpans` (the new `mouth.ts`) → `mouthAt` clamp per frame.

Utterances: "mama made a map", "puma boom boom", "ship shape sushi",
"wow the moon moves", "hmm hmm", "banana and apple", "Peter put a big book on
the table", "she says yes thanks okay".

## Results (1682 frames; A–H = Rhubarb class, X = silence)

```
shape frames  open→clamp   width→clamp  fails→after  oracle
A       168  0.91→0.86      1.15→1.08      98%→ 92%    jaw should be shut (M/B/P)
B       218  0.81→0.82      1.13→1.10       0%→  0%    slightly open
C       220  0.92→0.89      1.16→1.13       0%→  0%    open
D        26  0.86→0.86      1.14→0.91       0%→  0%    wide open
E        21  0.88→0.88      1.16→1.08     100%→ 67%    lips should be round
F       150  0.90→0.90      1.14→0.92     100%→ 19%    lips should be puckered
G         7  0.97→0.97      1.11→0.85       0%→  0%    F/V
H        28  0.91→0.91      1.14→1.14       0%→  0%    L
X       148  0.39→0.42      1.02→0.96       0%→  0%    silence
```

Fail = per-frame: A open > 0.2; E/F width > 0.95; D open < 0.4.
"→after" = the same frame with the `mouth.ts` clamp applied.

Sensitivity to the relative calibration (closure class A only):

```
floor  mean open (drive→clamp)   fails (drive→clamp)
−45 dB      0.66→0.63              96%→92%
−60 dB      0.91→0.86              98%→92%
−75 dB      0.94→0.88              98%→92%
```

The closure verdict does not depend on the dB window: at every floor the band
driver keeps a bilabial/nasal closure essentially wide open.

## What this says

1. **The band driver is good at what it was built for.** Open and mid shapes
   (B, C, D, H) match the oracle's expectations; nothing fails there. It is
   not broken as a mouth.
2. **Closures are the real gap.** 98% of M/B/P time has the jaw open
   (mean `mouthOpen` 0.91). Voiced nasals carry energy, so energy alone cannot
   tell "mmm" from "ahh". This confirms the common lip-sync wisdom that
   closures are the #1 giveaway.
3. **Word-level clamps are not enough for closures.** `mouth.ts` only knows a
   word's graphemes, so it fixes vowel-less words ("hmm hmm" → full shut) but
   cannot shut the 'm' inside "mama"/"map"/"boom" (nucleus 'a'/'o' floors the
   jaw). 98% → 92%.
4. **Width is where the word-level clamp pays.** Rounding/puckering fail 100%
   today; the clamp takes F to 19% and E to 67%. Cheap, measurable win.
5. **Silence leaks open.** During Rhubarb X frames the mouth averages 0.39
   open (spring release + quiet consonant tails). Not addressed by clamps.

## Caveats

- Relative analyser calibration (above); conclusions that survive the
  sensitivity line are the ones to trust.
- Rhubarb is itself an imperfect oracle (its own recognition can slip), and
  the A–H → (open, width) targets are this script's judgement, not Rhubarb's.
- Corpus is 8 `say` utterances, not the app's TTS engines (Kokoro/Supertonic).
  Same shapes, but voice spectra differ; a voice-regress pass with real TTS
  WAVs is the stronger version of this test.
- `placeWords` onsets stand in for a real aligner; the in-app code path has the
  same onsets plus, on some engines, true token timestamps.

## Verdict

The overlay is worth shipping **for width/rounding** (F 100%→19% is a real
improvement) and **for vowel-less words**, but word-level graphemes cannot fix
the closure gap, which is the biggest visual error. To close it, the next gate
is finer-than-word timing: CTC forced alignment against the known text, or the
viseme model already sitting in `scratch/talking-avatar-proto` as a bake-off
oracle. Both are Phase 2/3 work with their own measurement gates.

## Reproduce

```sh
cd scratch/lipsync-oracle
./make-corpus.sh
# with Rhubarb unpacked somewhere:
for w in corpus/*.wav; do n="${w%.wav}"; "$RHUBARB" -f json -d "$n.txt" -o "$n.json" "$w"; done
cd ../..
pnpm exec tsx scratch/lipsync-oracle/oracle.ts
```
