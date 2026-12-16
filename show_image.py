"""The editor normalizes raster artwork to 8-bit RGB(A) canvas PNGs."""
import re
import struct
import zlib

MAX_IMAGE = 2 * 1024 * 1024
MAX_SIDE = 1024


def check_image(meta, size):
    if (not isinstance(meta, dict) or not 57 <= size <= MAX_IMAGE or meta.get("bytes") != size
            or not all(type(meta.get(k)) is int and 1 <= meta[k] <= MAX_SIDE for k in ("width", "height"))
            or not isinstance(meta.get("originalName"), str) or not 1 <= len(meta["originalName"]) <= 255
            or not isinstance(meta.get("sha256"), str) or not re.fullmatch("[0-9a-f]{64}", meta["sha256"])):
        raise ValueError("Invalid image metadata or size")
    return {k: meta[k] for k in ("width", "height", "originalName", "bytes", "sha256")}


def validate_png(data, meta):
    """Bound inflation by the actual pixel count and reject animated or concatenated files."""
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("Expected canvas PNG")
    pos, stride = 8, 0
    packed = bytearray()
    while pos + 12 <= len(data):
        length, name = struct.unpack_from(">I4s", data, pos)
        end = pos + 8 + length
        if end + 4 > len(data) or zlib.crc32(data[pos+4:end]) != int.from_bytes(data[end:end+4], "big"):
            raise ValueError("Invalid PNG length or CRC")
        content = data[pos+8:end]
        if pos == 8:
            if name != b"IHDR" or length != 13:
                raise ValueError("Invalid PNG header")
            width, height, depth, color, codec, filters, interlace = struct.unpack(">IIBBBBB", content)
            if ((width, height) != (meta["width"], meta["height"]) or depth != 8
                    or color not in (2, 6) or codec or filters or interlace):
                raise ValueError("Expected non-interlaced RGB(A) at the declared dimensions")
            stride = 1 + width * (4 if color == 6 else 3)
        elif name == b"IDAT":
            packed.extend(content)
        elif name == b"IEND":
            if length or end + 4 != len(data):
                raise ValueError("Invalid PNG trailer")
            break
        elif packed or name not in (b"sRGB", b"gAMA", b"cHRM", b"pHYs"):
            raise ValueError("Unsupported PNG chunk")
        pos = end + 4
    else:
        raise ValueError("Missing PNG trailer")
    expected = stride * meta["height"]
    decoder = zlib.decompressobj()
    try:
        rows = decoder.decompress(packed, expected + 1)
    except zlib.error as error:
        raise ValueError("Invalid PNG data") from error
    if (len(rows) != expected or not decoder.eof or decoder.unused_data
            or any(value > 4 for value in rows[::stride])):
        raise ValueError("Invalid PNG scanlines")


def image_slots(show):
    opening = show.get("opening", {})
    yield "/opening/logo", opening.get("logo")
    for key in ("portrait", "signature"):
        yield "/opening/artist/" + key, opening.get("artist", {}).get(key)
    for index, page in enumerate(opening.get("pages", [])):
        yield f"/opening/pages/{index}/image", page.get("image")
