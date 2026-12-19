"""Re-frame Maria's four portraits: zoom 20% in on her face.

The source PNGs are already cut out (the owner removed the background), so this
only crops around the detected face and scales back to the original size.
Resizing happens on premultiplied alpha, so no dark fringe appears at the cut
edge.
"""
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

SRC = Path("/Users/ioanganton/Music/Imperial Daily/ai faces/3 Jensen's Girlfriend Free nvidia")
OUT = Path("/Users/ioanganton/Music/Imperial Daily/apps/web/public/portraits")
ZOOM = 1.2  # 20% closer than the current framing
cascade = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")


def face_center(rgb: np.ndarray) -> tuple[int, int]:
    gray = cv2.cvtColor(rgb[:, :, ::-1], cv2.COLOR_BGR2GRAY)
    faces = cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=5, minSize=(40, 40))
    if len(faces):
        x, y, w, h = max(faces, key=lambda f: f[2] * f[3])
        return x + w // 2, y + h // 2
    h, w = gray.shape
    return w // 2, h // 3  # no face found: center, a little high


def zoom(path: Path) -> Image.Image:
    im = Image.open(path).convert("RGBA")
    w, h = im.size
    a = np.asarray(im.getchannel("A"), dtype=np.float32) / 255.0
    rgb = np.asarray(im.convert("RGB"), dtype=np.float32)
    cx, cy = face_center(np.asarray(im.convert("RGB")))
    cw, ch = round(w / ZOOM), round(h / ZOOM)
    left = min(max(cx - cw // 2, 0), w - cw)
    top = min(max(cy - ch // 2, 0), h - ch)

    pre = Image.fromarray(np.dstack([rgb * a[..., None]]).clip(0, 255).astype(np.uint8), "RGB")
    pre = pre.crop((left, top, left + cw, top + ch)).resize((w, h), Image.LANCZOS)
    alpha = Image.fromarray((a * 255).astype(np.uint8), "L").crop((left, top, left + cw, top + ch)).resize((w, h), Image.LANCZOS)

    out = np.asarray(pre, dtype=np.float32)
    af = np.asarray(alpha, dtype=np.float32) / 255.0
    out = np.where(af[..., None] > 1e-3, out / np.maximum(af[..., None], 1e-3), 0)
    res = Image.fromarray(np.dstack([out.clip(0, 255), af * 255]).astype(np.uint8), "RGBA")
    print(f"{path.name}: face at {cx},{cy} -> crop {left},{top} {cw}x{ch}, back to {w}x{h}")
    return res


if __name__ == "__main__":
    for i in range(1, 5):
        zoom(SRC / f"Jensen G -{i}.png").save(OUT / f"maria-{i}.png", optimize=True)
