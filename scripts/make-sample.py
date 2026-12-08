#!/usr/bin/env python3
"""Generate the fictional sample photo and the byte fixtures used by the tests.

Everything here is made up: the scene is drawn with Pillow (a cartoon face,
a toy car with a fictional plate, an abstract landscape) and the metadata is
written by hand so the tests know exactly which bytes to expect.

Outputs:
  public/sample.jpg            sample shown in the app (EXIF + GPS + XMP + thumbnail)
  test/fixtures/sample.jpg     same file, used by the tests
  test/fixtures/small.jpg      tiny progressive JPEG, little-endian EXIF, orientation 6,
                               IPTC, ICC, COM and bytes after EOI
  test/fixtures/sample.png     PNG with eXIf, tEXt, zTXt, iTXt (XMP), tIME, iCCP, gAMA, pHYs
  test/fixtures/sample.webp    extended WebP (VP8X) with ICCP, EXIF and XMP chunks

Run: python3 scripts/make-sample.py   (needs Pillow only)
"""
import io
import os
import struct
import zlib

from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIX = os.path.join(ROOT, "test", "fixtures")
PUB = os.path.join(ROOT, "public")
os.makedirs(FIX, exist_ok=True)
os.makedirs(PUB, exist_ok=True)

# ---------------------------------------------------------------- TIFF / EXIF


ASCII, SHORT, LONG, RATIONAL, UNDEFINED = 2, 3, 4, 5, 7
SIZES = {ASCII: 1, SHORT: 2, LONG: 4, RATIONAL: 8, UNDEFINED: 1}


def build_tiff(ifds, endian=">"):
    """Build a TIFF blob.

    ifds: dict with keys 'ifd0', 'exif', 'gps', 'ifd1' (optional) mapping to
    lists of (tag, type, value). 'thumb' may hold JPEG bytes for IFD1.
    Pointer tags (0x8769, 0x8825, 0x0201) are filled in automatically.
    """
    order = ["ifd0", "exif", "gps", "ifd1"]
    present = [k for k in order if k in ifds]

    def enc_value(typ, value):
        if typ == ASCII:
            b = value.encode("utf-8") + b"\0"
            return b, len(b)
        if typ == UNDEFINED:
            return value, len(value)
        if typ == SHORT:
            vals = value if isinstance(value, (list, tuple)) else [value]
            return b"".join(struct.pack(endian + "H", v) for v in vals), len(vals)
        if typ == LONG:
            vals = value if isinstance(value, (list, tuple)) else [value]
            return b"".join(struct.pack(endian + "I", v) for v in vals), len(vals)
        if typ == RATIONAL:
            vals = value if isinstance(value[0], (list, tuple)) else [value]
            return b"".join(struct.pack(endian + "II", n, d) for n, d in vals), len(vals)
        raise ValueError(typ)

    # Two passes: first compute layout with placeholder pointers.
    def layout(pointers):
        out = bytearray()
        out += (b"MM" if endian == ">" else b"II") + struct.pack(endian + "HI", 42, 8)
        offsets = {}
        for idx, key in enumerate(present):
            entries = list(ifds[key])
            if key == "ifd0":
                if "exif" in ifds:
                    entries.append((0x8769, LONG, pointers.get("exif", 0)))
                if "gps" in ifds:
                    entries.append((0x8825, LONG, pointers.get("gps", 0)))
            if key == "ifd1":
                entries.append((0x0201, LONG, pointers.get("thumb", 0)))
                entries.append((0x0202, LONG, len(ifds.get("thumb", b""))))
            entries.sort(key=lambda e: e[0])
            offsets[key] = len(out)
            n = len(entries)
            table_end = len(out) + 2 + n * 12 + 4
            data = bytearray()
            table = bytearray(struct.pack(endian + "H", n))
            for tag, typ, value in entries:
                raw, count = enc_value(typ, value)
                table += struct.pack(endian + "HHI", tag, typ, count)
                if len(raw) <= 4:
                    table += raw + b"\0" * (4 - len(raw))
                else:
                    table += struct.pack(endian + "I", table_end + len(data))
                    data += raw
                    if len(data) % 2:
                        data += b"\0"
            nxt = 0
            if key == "ifd0" and "ifd1" in ifds:
                nxt = pointers.get("ifd1", 0)
            table += struct.pack(endian + "I", nxt)
            out += table + data
        if "thumb" in ifds:
            offsets["thumb"] = len(out)
            out += ifds["thumb"]
        return bytes(out), offsets

    blob, offs = layout({})
    blob, offs2 = layout(offs)
    assert offs == offs2
    return blob


def dms(value):
    value = abs(value)
    d = int(value)
    m = int((value - d) * 60)
    s = round(((value - d) * 60 - m) * 60 * 100)
    return [(d, 1), (m, 1), (s, 100)]


def exif_blob(endian, orientation=1, thumb=None, lat=48.858370, lon=2.294481):
    ifds = {
        "ifd0": [
            (0x010E, ASCII, "Sample photo for Photo Scrub (fictional)"),
            (0x010F, ASCII, "Fictional Optics"),
            (0x0110, ASCII, "FO-Mark II"),
            (0x0112, SHORT, orientation),
            (0x0131, ASCII, "SnapEdit 4.2 (fictional)"),
            (0x0132, ASCII, "2026:03:14 09:26:53"),
            (0x013B, ASCII, "Alex Example"),
        ],
        "exif": [
            (0x9000, UNDEFINED, b"0232"),
            (0x9003, ASCII, "2026:03:14 09:26:53"),
            (0x9004, ASCII, "2026:03:14 09:26:53"),
            (0x9011, ASCII, "+01:00"),
            (0x927C, UNDEFINED, b"FICTIONAL-MAKERNOTE-0001"),
            (0xA430, ASCII, "Alex Example"),
            (0xA431, ASCII, "SN-0042-7781-FAKE"),
            (0xA434, ASCII, "FO 24-70mm f/2.8"),
            (0xA435, ASCII, "LENS-99-123-FAKE"),
        ],
        "gps": [
            (0x0000, UNDEFINED, b"\x02\x03\x00\x00"),
            (0x0001, ASCII, "N" if lat >= 0 else "S"),
            (0x0002, RATIONAL, dms(lat)),
            (0x0003, ASCII, "E" if lon >= 0 else "W"),
            (0x0004, RATIONAL, dms(lon)),
            (0x0005, UNDEFINED, b"\x00"),
            (0x0006, RATIONAL, (35, 1)),
            (0x001D, ASCII, "2026:03:14"),
        ],
    }
    if thumb is not None:
        ifds["ifd1"] = [(0x0103, SHORT, 6)]
        ifds["thumb"] = thumb
    return build_tiff(ifds, endian)


XMP = (
    '<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>'
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
    '<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" '
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:exif="http://ns.adobe.com/exif/1.0/" '
    'xmp:CreatorTool="SnapEdit 4.2 (fictional)" exif:GPSLatitude="48,51.502N" exif:GPSLongitude="2,17.669E">'
    "<dc:creator><rdf:Seq><rdf:li>Alex Example</rdf:li></rdf:Seq></dc:creator>"
    "</rdf:Description></rdf:RDF></x:xmpmeta>"
    '<?xpacket end="w"?>'
).encode("utf-8")


def fake_icc():
    """A syntactically plausible (not colour-accurate) ICC profile blob."""
    body = b"acsp" + b"\0" * 88 + b"desc" + b"Photo Scrub test profile".ljust(40, b"\0")
    size = 128 + len(body)
    header = struct.pack(">I", size) + b"none" + b"\x02\x10\0\0" + b"mntrRGB XYZ "
    header = header.ljust(36, b"\0")
    return (header + body)[:size].ljust(size, b"\0")


def iptc_app13():
    # Photoshop 3.0 IRB with an IPTC-NAA (0x0404) resource holding a byline and city.
    def ds(tag, text):
        b = text.encode()
        return b"\x1c\x02" + bytes([tag]) + struct.pack(">H", len(b)) + b

    iptc = ds(80, "Alex Example") + ds(90, "Example City")
    if len(iptc) % 2:
        iptc += b"\0"
    res = b"8BIM" + struct.pack(">H", 0x0404) + b"\0\0" + struct.pack(">I", len(iptc)) + iptc
    return b"Photoshop 3.0\0" + res


# ---------------------------------------------------------------- JPEG utils


def seg(marker, payload):
    return bytes([0xFF, marker]) + struct.pack(">H", len(payload) + 2) + payload


def insert_after_soi_app0(jpeg, segments):
    assert jpeg[:2] == b"\xff\xd8"
    pos = 2
    # keep JFIF APP0 first if present
    if jpeg[2:4] == b"\xff\xe0":
        ln = struct.unpack(">H", jpeg[4:6])[0]
        pos = 4 + ln
    return jpeg[:pos] + b"".join(segments) + jpeg[pos:]


# ---------------------------------------------------------------- scene


def draw_scene(w, h):
    img = Image.new("RGB", (w, h))
    px = ImageDraw.Draw(img)
    # sky gradient
    for y in range(h):
        t = y / h
        px.line([(0, y), (w, y)], fill=(int(120 + 90 * t), int(170 + 50 * t), int(230 - 40 * t)))
    # sun
    px.ellipse([w * 0.72, h * 0.08, w * 0.86, h * 0.29], fill=(255, 214, 120))
    # hills
    px.polygon([(0, h * 0.62), (w * 0.25, h * 0.45), (w * 0.55, h * 0.6), (w * 0.8, h * 0.48), (w, h * 0.58), (w, h), (0, h)], fill=(96, 150, 110))
    px.polygon([(0, h * 0.75), (w * 0.35, h * 0.63), (w * 0.7, h * 0.74), (w, h * 0.66), (w, h), (0, h)], fill=(70, 125, 95))
    # road
    px.rectangle([0, h * 0.86, w, h], fill=(80, 84, 92))
    for x in range(0, w, int(w * 0.08)):
        px.rectangle([x, h * 0.925, x + w * 0.04, h * 0.935], fill=(235, 235, 220))

    # toy car with a fictional plate
    cx, cy = w * 0.62, h * 0.70
    px.rounded_rectangle([cx, cy + h * 0.06, cx + w * 0.3, cy + h * 0.17], radius=int(h * 0.03), fill=(214, 82, 72))
    px.rounded_rectangle([cx + w * 0.05, cy, cx + w * 0.23, cy + h * 0.08], radius=int(h * 0.03), fill=(196, 70, 62))
    px.rectangle([cx + w * 0.07, cy + h * 0.015, cx + w * 0.13, cy + h * 0.06], fill=(190, 220, 240))
    px.rectangle([cx + w * 0.15, cy + h * 0.015, cx + w * 0.21, cy + h * 0.06], fill=(190, 220, 240))
    for wx in (cx + w * 0.06, cx + w * 0.22):
        px.ellipse([wx - h * 0.045, cy + h * 0.13, wx + h * 0.045, cy + h * 0.22], fill=(30, 30, 34))
        px.ellipse([wx - h * 0.02, cy + h * 0.155, wx + h * 0.02, cy + h * 0.195], fill=(170, 170, 176))
    plate = [cx + w * 0.105, cy + h * 0.105, cx + w * 0.195, cy + h * 0.145]
    px.rectangle(plate, fill=(250, 250, 245), outline=(20, 20, 20), width=3)
    px.text((plate[0] + 10, plate[1] + 8), "SCRUB 26", fill=(20, 20, 20), font_size=int(h * 0.026))

    # friendly painted face (a drawing, not a real person)
    fx, fy, r = w * 0.27, h * 0.42, h * 0.2
    px.ellipse([fx - r * 1.05, fy - r * 1.25, fx + r * 1.05, fy + r * 0.2], fill=(70, 45, 35))  # hair
    px.rectangle([fx - r * 0.35, fy + r * 0.8, fx + r * 0.35, fy + r * 1.4], fill=(222, 170, 135))  # neck
    px.ellipse([fx - r * 1.3, fy + r * 1.2, fx + r * 1.3, fy + r * 2.6], fill=(60, 110, 170))  # shoulders
    px.ellipse([fx - r * 0.82, fy - r, fx + r * 0.82, fy + r], fill=(232, 184, 150))  # face
    px.ellipse([fx - r * 0.95, fy - r * 0.15, fx - r * 0.75, fy + r * 0.25], fill=(222, 170, 135))  # ears
    px.ellipse([fx + r * 0.75, fy - r * 0.15, fx + r * 0.95, fy + r * 0.25], fill=(222, 170, 135))
    for sx in (-1, 1):
        ex = fx + sx * r * 0.35
        ey = fy - r * 0.12
        px.ellipse([ex - r * 0.2, ey - r * 0.1, ex + r * 0.2, ey + r * 0.1], fill=(250, 250, 250))
        px.ellipse([ex - r * 0.09, ey - r * 0.09, ex + r * 0.09, ey + r * 0.09], fill=(80, 55, 40))
        px.ellipse([ex - r * 0.04, ey - r * 0.04, ex + r * 0.04, ey + r * 0.04], fill=(10, 10, 10))
        px.line([ex - r * 0.22, ey - r * 0.25, ex + r * 0.2, ey - r * 0.28], fill=(60, 40, 30), width=int(r * 0.06))
    px.polygon([(fx, fy - r * 0.02), (fx - r * 0.1, fy + r * 0.28), (fx + r * 0.1, fy + r * 0.28)], fill=(212, 160, 128))
    px.chord([fx - r * 0.32, fy + r * 0.3, fx + r * 0.32, fy + r * 0.62], 0, 180, fill=(170, 60, 70))
    px.ellipse([fx - r * 0.5, fy + r * 0.2, fx - r * 0.3, fy + r * 0.35], fill=(240, 160, 150))
    px.ellipse([fx + r * 0.3, fy + r * 0.2, fx + r * 0.5, fy + r * 0.35], fill=(240, 160, 150))
    return img.filter(ImageFilter.GaussianBlur(1.2))


def jpeg_bytes(img, **kw):
    buf = io.BytesIO()
    img.save(buf, "JPEG", **kw)
    return buf.getvalue()


# ---------------------------------------------------------------- main sample

scene = draw_scene(1600, 1067)
thumb_img = scene.copy()
thumb_img.thumbnail((160, 120))
thumb = jpeg_bytes(thumb_img, quality=70)

main = jpeg_bytes(scene, quality=86, optimize=True)
main = insert_after_soi_app0(
    main,
    [
        seg(0xE1, b"Exif\0\0" + exif_blob(">", 1, thumb)),
        seg(0xE1, b"http://ns.adobe.com/xap/1.0/\0" + XMP),
        seg(0xE2, b"ICC_PROFILE\0\x01\x01" + fake_icc()),
        seg(0xED, iptc_app13()),
        seg(0xFE, b"Shot on a fictional camera for the Photo Scrub demo"),
    ],
)
for path in (os.path.join(PUB, "sample.jpg"), os.path.join(FIX, "sample.jpg")):
    with open(path, "wb") as f:
        f.write(main)

# ---------------------------------------------------------------- small progressive JPEG

small_img = scene.resize((64, 48))
small = jpeg_bytes(small_img, quality=80, progressive=True)
small = insert_after_soi_app0(
    small,
    [
        seg(0xE1, b"Exif\0\0" + exif_blob("<", 6, None, lat=-33.856784, lon=151.215297)),
        seg(0xE2, b"ICC_PROFILE\0\x01\x01" + fake_icc()),
        seg(0xED, iptc_app13()),
        seg(0xFE, b"comment"),
    ],
)
small += b"TRAILER-AFTER-EOI"
with open(os.path.join(FIX, "small.jpg"), "wb") as f:
    f.write(small)

# ---------------------------------------------------------------- PNG


def chunk(typ, data):
    return struct.pack(">I", len(data)) + typ + data + struct.pack(">I", zlib.crc32(typ + data) & 0xFFFFFFFF)


buf = io.BytesIO()
scene.resize((80, 54)).save(buf, "PNG")
png = buf.getvalue()
sig, rest = png[:8], png[8:]
chunks = []
while rest:
    ln = struct.unpack(">I", rest[:4])[0]
    chunks.append((rest[4:8], rest[8 : 8 + ln]))
    rest = rest[12 + ln :]
ihdr = [c for c in chunks if c[0] == b"IHDR"][0]
idats = [c for c in chunks if c[0] == b"IDAT"]
icc = fake_icc()
out = sig + chunk(b"IHDR", ihdr[1])
out += chunk(b"iCCP", b"test\0\0" + zlib.compress(icc))
out += chunk(b"gAMA", struct.pack(">I", 45455))
out += chunk(b"pHYs", struct.pack(">IIB", 2835, 2835, 1))
out += chunk(b"eXIf", exif_blob(">", 1, None))
out += chunk(b"tEXt", b"Author\0Alex Example")
out += chunk(b"tEXt", b"Software\0SnapEdit 4.2 (fictional)")
out += chunk(b"zTXt", b"Comment\0\0" + zlib.compress(b"compressed fictional comment"))
out += chunk(b"iTXt", b"XML:com.adobe.xmp\0\0\0\0\0" + XMP)
out += chunk(b"tIME", struct.pack(">HBBBBB", 2026, 3, 14, 9, 26, 53))
for t, d in idats:
    out += chunk(t, d)
out += chunk(b"IEND", b"")
with open(os.path.join(FIX, "sample.png"), "wb") as f:
    f.write(out)

# ---------------------------------------------------------------- WebP (extended)

buf = io.BytesIO()
scene.resize((80, 54)).save(buf, "WEBP", quality=80)
simple = buf.getvalue()
assert simple[:4] == b"RIFF" and simple[8:12] == b"WEBP"
body = simple[12:]
assert body[:4] in (b"VP8 ", b"VP8L"), body[:4]
img_chunk = body  # one image chunk


def rchunk(fourcc, data):
    pad = b"\0" if len(data) % 2 else b""
    return fourcc + struct.pack("<I", len(data)) + data + pad


w, h = 80, 54
flags = 0x20 | 0x08 | 0x04  # ICC, EXIF, XMP
vp8x = bytes([flags, 0, 0, 0]) + (w - 1).to_bytes(3, "little") + (h - 1).to_bytes(3, "little")
payload = b"WEBP" + rchunk(b"VP8X", vp8x) + rchunk(b"ICCP", icc) + img_chunk + rchunk(b"EXIF", exif_blob("<", 1, None)) + rchunk(b"XMP ", XMP)
webp = b"RIFF" + struct.pack("<I", len(payload)) + payload
with open(os.path.join(FIX, "sample.webp"), "wb") as f:
    f.write(webp)

print("wrote sample.jpg (%d bytes), small.jpg, sample.png, sample.webp" % len(main))
