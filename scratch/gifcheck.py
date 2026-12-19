"""Minimal GIF parser: per-frame indices, palettes, GCE, and browser-like compositing."""
import sys


def parse(path):
    b = open(path, 'rb').read()
    assert b[:6] in (b'GIF87a', b'GIF89a'), 'not a gif'
    W = b[6] | (b[7] << 8)
    H = b[8] | (b[9] << 8)
    flags = b[10]
    gct = None
    pos = 13
    if flags & 0x80:
        n = 2 ** ((flags & 7) + 1)
        gct = b[pos:pos + 3 * n]
        pos += 3 * n
    frames = []
    gce = None
    while pos < len(b):
        blk = b[pos]
        if blk == 0x3B:
            break
        if blk == 0x21:
            label = b[pos + 1]
            pos += 2
            if label == 0xF9:
                size = b[pos]
                payload = b[pos + 1:pos + 1 + size]
                packed = payload[0]
                gce = dict(disposal=(packed >> 2) & 7,
                           trans=(payload[3] if packed & 1 else None),
                           delay=payload[1] | (payload[2] << 8))
                pos += 1 + size + 1
            else:
                while b[pos] != 0:
                    pos += b[pos] + 1
                pos += 1
        elif blk == 0x2C:
            x = b[pos + 1] | (b[pos + 2] << 8)
            y = b[pos + 3] | (b[pos + 4] << 8)
            w = b[pos + 5] | (b[pos + 6] << 8)
            h = b[pos + 7] | (b[pos + 8] << 8)
            lf = b[pos + 9]
            pos += 10
            pal = gct
            if lf & 0x80:
                n = 2 ** ((lf & 7) + 1)
                pal = b[pos:pos + 3 * n]
                pos += 3 * n
            interlaced = bool(lf & 0x40)
            mcs = b[pos]
            pos += 1
            data = bytearray()
            while b[pos] != 0:
                data += b[pos + 1:pos + 1 + b[pos]]
                pos += b[pos] + 1
            pos += 1
            frames.append(dict(rect=(x, y, w, h), palette=pal, mcs=mcs,
                               data=bytes(data), gce=gce, interlaced=interlaced))
        else:
            break
    return W, H, frames


def lzw_decode(mcs, data):
    clear = 1 << mcs
    end = clear + 1
    size = mcs + 1
    dic = {i: bytes([i]) for i in range(clear)}
    nxt = end + 1
    out = bytearray()
    prev = None
    bitpos = 0
    total = len(data) * 8

    def code():
        nonlocal bitpos
        if bitpos + size > total:
            return None
        v = 0
        for i in range(size):
            byte = data[(bitpos + i) >> 3]
            v |= ((byte >> ((bitpos + i) & 7)) & 1) << i
        bitpos += size
        return v

    while True:
        c = code()
        if c is None or c == end:
            break
        if c == clear:
            dic = {i: bytes([i]) for i in range(clear)}
            nxt = end + 1
            size = mcs + 1
            prev = None
            continue
        if c in dic:
            entry = dic[c]
        elif c == nxt and prev is not None:
            entry = prev + prev[:1]
        else:
            raise ValueError(f'bad code {c}')
        out += entry
        if prev is not None and nxt < 4096:
            dic[nxt] = prev + entry[:1]
            nxt += 1
            if nxt == (1 << size) and size < 12:
                size += 1
        prev = entry
    return bytes(out)


def indices(frame):
    raw = lzw_decode(frame['mcs'], frame['data'])
    x, y, w, h = frame['rect']
    rows = list(range(h))
    if frame['interlaced']:
        rows = list(range(0, h, 8)) + list(range(4, h, 8)) + list(range(2, h, 4)) + list(range(1, h, 2))
    out = [[0] * w for _ in range(h)]
    p = 0
    for r in rows:
        out[r] = list(raw[p:p + w])
        p += w
    return out


def composite(path, report_every=None, verbose=True):
    W, H, frames = parse(path)
    canvas = [[None] * W for _ in range(H)]  # None = transparent
    results = []
    saved = None
    for fi, fr in enumerate(frames):
        x, y, w, h = fr['rect']
        disp = fr['gce']['disposal'] if fr['gce'] else 0
        trans = fr['gce']['trans'] if fr['gce'] else None
        if disp == 3:
            saved = [row[:] for row in canvas]
        pal = fr['palette']
        idx = indices(fr)
        for r in range(h):
            cy = y + r
            if cy >= H:
                break
            row = idx[r]
            crow = canvas[cy]
            for c in range(w):
                cx = x + c
                if cx >= W:
                    break
                v = row[c]
                if trans is not None and v == trans:
                    pass
                else:
                    k = 3 * v
                    crow[cx] = (pal[k], pal[k + 1], pal[k + 2])
        transparent = sum(1 for row in canvas for px in row if px is None)
        results.append(dict(frame=fi, transparent=transparent, total=W * H,
                            corner=canvas[0][0], trans_index=trans, disposal=disp))
        if disp == 2:
            for r in range(h):
                for c in range(w):
                    if y + r < H and x + c < W:
                        canvas[y + r][x + c] = None
        elif disp == 3 and saved is not None:
            canvas = saved
            saved = None
    if verbose:
        print(path, W, H, 'frames', len(frames))
        step = report_every or max(1, len(results) // 8)
        for r in results[::step]:
            print(f"  frame {r['frame']:2d} transparent={r['transparent']:6d} ({r['transparent']/r['total']:5.1%}) corner={r['corner']} idx={r['trans_index']} disp={r['disposal']}")
    return results


if __name__ == '__main__':
    for p in sys.argv[1:]:
        composite(p)
