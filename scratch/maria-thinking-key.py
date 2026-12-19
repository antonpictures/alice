"""Key the studio backdrop out of Maria's thinking loop and install it.

The source GIF (ai faces/3 Jensen's Girlfriend Free nvidia/jensen_thinking.gif)
has no transparency: a flat light studio surround around her bust. In the orb it
is drawn over the face at 85% opacity, so that surround hides the portrait and
the glass underneath. Here every frame is flood-filled from the border over the
light neutral backdrop (only pixels CONNECTED to the edge: her hair, brows and
eye whites stay), a one-pixel light fringe is cleared, and the frames are
re-quantized with GIF's single transparent index.

GIF has binary transparency, so the matte is hard-edged by format, not choice.
"""
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "ai faces/3 Jensen's Girlfriend Free nvidia/jensen_thinking.gif"
OUT = ROOT / "apps/web/public/portraits/maria-thinking.gif"

# Backdrop material: light and near-neutral. Her skin and lips are far more
# saturated, her hair much darker, so neither qualifies.
LIGHT = 195
NEUTRAL = 30


def keyed(rgba: np.ndarray) -> np.ndarray:
    """RGBA -> RGBA with the border-connected light backdrop made transparent."""
    rgb = rgba[:, :, :3].astype(np.int16)
    lum = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    sat = rgb.max(axis=2) - rgb.min(axis=2)
    bg = (lum > LIGHT) & (sat < NEUTRAL)
    h, w = bg.shape
    seen = np.zeros((h, w), bool)
    q: deque[tuple[int, int]] = deque()
    for x in range(w):
        for y in (0, h - 1):
            if bg[y, x] and not seen[y, x]:
                seen[y, x] = True
                q.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if bg[y, x] and not seen[y, x]:
                seen[y, x] = True
                q.append((y, x))
    while q:
        y, x = q.popleft()
        for ny, nx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
            if 0 <= ny < h and 0 <= nx < w and bg[ny, nx] and not seen[ny, nx]:
                seen[ny, nx] = True
                q.append((ny, nx))
    # One-pixel light fringe: antialiased backdrop that survived the fill. It
    # would read as a pale halo against the orb's dark glass.
    edge = np.zeros_like(seen)
    edge[1:, :] |= seen[:-1, :]
    edge[:-1, :] |= seen[1:, :]
    edge[:, 1:] |= seen[:, :-1]
    edge[:, :-1] |= seen[:, 1:]
    seen |= edge & (lum > 205)
    out = rgba.copy()
    out[seen, 3] = 0
    return out


def main() -> None:
    im = Image.open(SRC)
    frames = []
    for f in range(im.n_frames):
        im.seek(f)
        frames.append(keyed(np.array(im.convert("RGBA"))))
    saved = []
    for rgba in frames:
        clear = rgba[:, :, 3] < 128
        src = np.dstack([rgba[:, :, :3], np.full(clear.shape, 255, np.uint8)])
        p = Image.fromarray(src, "RGBA").convert("P", palette=Image.ADAPTIVE, colors=255)
        palette = p.getpalette()
        idx = np.array(p)
        idx[clear] = 255  # the spare index, reserved for transparency
        p = Image.fromarray(idx, "P")
        p.putpalette(palette)
        saved.append(p)
    saved[0].save(OUT, save_all=True, append_images=saved[1:], duration=im.info.get("duration", 100),
                  loop=0, transparency=255, disposal=2, optimize=False)
    print(f"wrote {OUT} ({OUT.stat().st_size / 1e6:.2f} MB, {len(saved)} frames)")


if __name__ == "__main__":
    main()
