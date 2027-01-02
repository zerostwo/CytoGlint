"""Reversible byte transposition for large, server-generated F32 FCS files."""
from collections import deque
from concurrent.futures import ThreadPoolExecutor
import mmap
import struct
import threading
import zlib

ROWS = 16384
POINTS = 2048
_workers = ThreadPoolExecutor(max_workers=4, thread_name_prefix="sample-wire")
_parallel = threading.BoundedSemaphore(2)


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
    # The internal FCS writer zeros BOTH DATA offsets when the end no
    # longer fits eight digits. DATA immediately follows its TEXT segment.
    # Keep the complete header unchanged in the reversible transport.
    if (start == 0 and size - 1 > 99_999_999 and header[34:42].strip() == b"0"
            and header[10:18].strip() == b"58" and header[18:26].strip().isdigit()):
        start = int(header[18:26]) + 1
        if not 58 < start <= 58 + 16 * 1024**2:
            return None
    if start < 58 or start + tube["events"] * stride != size:
        return None
    return start, stride


def _planes(src, stride):
    step = ROWS * stride
    for offset in range(0, len(src), step):
        block = src[offset:offset + step]
        yield b"".join(block[i::stride] for i in range(stride))


def _deflate(data, last):
    compressor = zlib.compressobj(1, zlib.DEFLATED, -15, 8, zlib.Z_RLE)
    return compressor.compress(data) + compressor.flush(zlib.Z_FINISH if last else zlib.Z_SYNC_FLUSH)


def _parallel_stream(src, stride, preview):
    # One gzip member for browser DecompressionStream. Each independent
    # raw DEFLATE fragment starts on a byte boundary and only the final
    # fragment sets BFINAL. Emit results and compute the CRC in input order.
    yield b"\x1f\x8b\x08\x00\x00\x00\x00\x00\x04\xff" + _deflate(preview, False)
    crc = zlib.crc32(preview)
    size = 0
    pending = deque()
    # Queue at most 16 MiB of source blocks per stream. Backpressure from
    # the client stops the producer before it reads the next block.
    limit = min(5, 16 * 1024**2 // (ROWS * stride))
    try:
        for block in _planes(src, stride):
            size += len(block)
            pending.append(_workers.submit(_deflate, block, size == len(src)))
            crc = zlib.crc32(block, crc)
            if len(pending) >= limit:
                yield pending.popleft().result()
        while pending:
            yield pending.popleft().result()
    finally:
        for future in pending:
            future.cancel()
    yield struct.pack("<II", crc, len(preview) + size)


def stream(fp, start, stride, events):
    # The first two parameters are a read-only, evenly spaced overview.
    # The following byte planes cover *all* FCS bytes including the header.
    with fp, mmap.mmap(fp.fileno(), 0, access=mmap.ACCESS_READ) as src:
        offsets = (start + (i * events // POINTS) * stride for i in range(POINTS))
        preview = b"".join(src[j:j+8] for j in offsets)
        if len(src) >= 16 * 1024**2 and _parallel.acquire(blocking=False):
            try:
                yield from _parallel_stream(src, stride, preview)
            finally:
                _parallel.release()
            return
        compressor = zlib.compressobj(1, zlib.DEFLATED, 31, 8, zlib.Z_RLE)
        yield compressor.compress(preview) + compressor.flush(zlib.Z_SYNC_FLUSH)
        for planes in _planes(src, stride):
            yield compressor.compress(planes)
        yield compressor.flush()
