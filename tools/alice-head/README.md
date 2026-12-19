# Alice's 3D GNM head

How the fitted 3D head in Alice's orb is produced, and how to rebuild it.

## What ships in the web app

`apps/web/public/alice-head/` is the runtime pack `AliceHead.tsx` fetches:

| File | What |
|---|---|
| `alice-head.json` | counts + morph target names |
| `alice-head.bin` | float32 positions, uint32 indices, float32 morph deltas, colors, photo UVs |
| `alice-photo.jpg` | the portrait used as the mesh texture |
| `alice-head-track.json` | 75-frame @ 25 fps track from the GIF fit: 7 morph channels + head turn, ping-ponged in the renderer |

`apps/web/src/app/alice-head/page.tsx` is a preview route showing the head in
four call states. `apps/web/public/portraits/alice-photo.jpg` is the character
card portrait (fallback when WebGL or the pack fails).

## Rebuilding

Needs the Google GNM prediction repo and its `.venv` (Python 3.12, JAX, llvm@21).
Point `GNM_DIR` at the GNM checkout (defaults to `~/Desktop/alice/gnm`).

```sh
# 1. Head mesh + morph deltas from a portrait
.venv/bin/python tools/alice-head/export_mesh.py "ALCE PHOTO.png" apps/web/public/alice-head

# 2. Per-frame track from a video clip (GIF converted to mp4 first)
ffmpeg -i "Alice Video.gif" -vf fps=25 -pix_fmt yuv420p alice-source.mp4
.venv/bin/python tools/alice-head/export_video_track.py alice-source.mp4 alice-head-track.json 25
```

`alice-head-fit-raw.npz` is the raw video fit (expression / rotations /
translation per frame). Tweaks to the track (channel mapping, blink curve,
per-axis gains) can be recomputed from it without re-running the ~10 minute
fit; a full refit is only needed for new source footage.

## How the renderer uses it

- `AliceHead.tsx` drives morph influences from the track, live voice level and
  mood, with blinking procedural where the fit is flat.
- Head rotation is weighted per vertex (0 below the mid-neck, 1 above the jaw)
  in a shader so the shoulders stay fixed while the head turns, gated by
  `TRACK_WEIGHT` and clamped around forward gaze.
