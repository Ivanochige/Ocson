"""Generate temporary PWA text-identity icons for Ocson (no invented logo).

The official organisation logo must be uploaded by the Super Administrator in
System Settings; these icons are only placeholders showing OCSON in text.
"""
import struct
import zlib
from pathlib import Path

FONT = {
    "O": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
    "C": ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
    "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
    "N": ["10001", "11001", "10101", "10101", "10011", "10001", "10001"],
}
BG = (15, 61, 62)
FG = (255, 255, 255)
ACCENT = (212, 162, 76)


def png_chunk(kind, data):
    return (struct.pack(">I", len(data)) + kind + data +
            struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF))


def make_icon(size, out_path):
    rows = []
    text = "OCSON"
    char_w, char_h = 5, 7
    gap = 1
    total_w = len(text) * char_w + (len(text) - 1) * gap
    scale = max(2, int(size * 0.62 / total_w))
    tx = (size - total_w * scale) // 2
    ty = (size - char_h * scale) // 2
    bar_h = max(2, size // 32)
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            color = BG
            if size // 10 <= y < size // 10 + bar_h:
                color = ACCENT
            gx, gy = (x - tx) // scale, (y - ty) // scale
            if 0 <= gy < char_h:
                idx = gx // (char_w + gap)
                local_x = gx % (char_w + gap)
                if 0 <= idx < len(text) and local_x < char_w and FONT[text[idx]][gy][local_x] == "1":
                    color = FG
            row.extend(color)
        rows.append(bytes(row))
    raw = b"".join(rows)
    header = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    data = b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", header) + \
           png_chunk(b"IDAT", zlib.compress(raw, 9)) + png_chunk(b"IEND", b"")
    out_path.write_bytes(data)


if __name__ == "__main__":
    target = Path(__file__).resolve().parent.parent / "assets" / "icons"
    target.mkdir(parents=True, exist_ok=True)
    for s in (192, 512):
        make_icon(s, target / f"icon-{s}.png")
    print("Generated temporary OCSON text PWA icons.")
