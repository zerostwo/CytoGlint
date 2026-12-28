"""Reversible byte transposition for large, server-generated F32 FCS files."""
import mmap
import zlib

ROWS = 16384
POINTS = 2048


def layout(fp, size, tube):
    # Never interpret arbitrary uploaded FCS files as the CLI's F32 writer.
    stride = len(tube.get("channels", [])) * 4
    if not (4 * 1024**2 <= size <= 500 * 1024**2 and 8 <= stride <= 512):
        return None
    fp.seek(0)
    header = fp.read(58)
    fp.seek(0)
    if not header.startswith(b"FCS3.1") or not header[26:34].strip().isdigit():
        return None
    start = int(header[26:34])
    if start < 58 or start + tube["events"] * stride != size:
        return None
    return start, stride


def stream(fp, start, stride, events):
    # The first two parameters are a read-only, evenly spaced overview.
    # The following byte planes cover *all* FCS bytes including the header.
    with fp, mmap.mmap(fp.fileno(), 0, access=mmap.ACCESS_READ) as src:
        compressor = zlib.compressobj(1, zlib.DEFLATED, 31, 8, zlib.Z_RLE)
        offsets = (start + (i * events // POINTS) * stride for i in range(POINTS))
        preview = b"".join(src[j:j+8] for j in offsets)
        yield compressor.compress(preview) + compressor.flush(zlib.Z_SYNC_FLUSH)
        block_size = ROWS * stride
        for off in range(0, len(src), block_size):
            block = src[off:off+block_size]
            planes = b"".join(block[i::stride] for i in range(stride))
            yield compressor.compress(planes)
        yield compressor.flush()
