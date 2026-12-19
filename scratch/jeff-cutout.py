"""Cut the dark background out of Jeff's four portrait frames.

Flood fill from the border over dark, smoothly varying pixels (the background
is a near-black vignette), then feather the mask. Writes RGBA PNGs into the
web app's portraits folder, named like the other characters' ladders.
"""
from collections import deque
from pathlib import Path

from PIL import Image, ImageFilter

SRC = Path("/Users/ioanganton/Music/Imperial Daily/ai faces/Jeffs Inception")
OUT = Path("/Users/ioanganton/Music/Imperial Daily/apps/web/public/portraits")
CAP = 110        # a background pixel's brightest channel never exceeds this
STEP = 26        # how much a neighbour may differ and still be background
FEATHER = 1.6    # px of softness on the cut edge
ERODE = 1        # px pulled in before feathering, so no dark halo rides along

SOURCES = [
    ("1 Jeff Image_e87b24bfa20b7a83.jpeg", "inception-1.png"),
    ("2 Jeff Image.jpeg", "inception-2.png"),
    ("3 Jeff Image-2.jpeg", "inception-3.png"),
    ("4 Jeff Image-3.jpeg", "inception-4.png"),
]


def cut(path: Path) -> Image.Image:
    im = Image.open(path).convert("RGB")
    w, h = im.size
    px = im.load()
    bg = bytearray(w * h)
    q: deque[tuple[int, int]] = deque()

    def push(x: int, y: int, from_rgb: tuple[int, int, int] | None) -> None:
        i = y * w + x
        if bg[i]:
            return
        c = px[x, y]
        if max(c) > CAP:
            return
        if from_rgb is not None and max(abs(c[k] - from_rgb[k]) for k in range(3)) > STEP:
            return
        bg[i] = 1
        q.append((x, y))

    for x in range(w):
        push(x, 0, None)
        push(x, h - 1, None)
    for y in range(h):
        push(0, y, None)
        push(w - 1, y, None)
    while q:
        x, y = q.popleft()
        c = px[x, y]
        if x > 0: push(x - 1, y, c)
        if x + 1 < w: push(x + 1, y, c)
        if y > 0: push(x, y - 1, c)
        if y + 1 < h: push(x, y + 1, c)

    mask = Image.frombytes("L", (w, h), bytes(0 if b else 255 for b in bg))
    if ERODE:
        mask = mask.filter(ImageFilter.MinFilter(ERODE * 2 + 1))
    if FEATHER:
        mask = mask.filter(ImageFilter.GaussianBlur(FEATHER))

    out = im.convert("RGBA")
    out.putalpha(mask)
    return out


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    for src, name in SOURCES:
        img = cut(SRC / src)
        img.save(OUT / name)
        a = img.getchannel("A")
        opaque = sum(1 for v in a.getdata() if v > 127)
        print(f"{name}: {img.size[0]}x{img.size[1]}, {opaque * 100 // (img.size[0] * img.size[1])}% kept")
