"""Byte-for-byte compatibility without a vendor fixture."""
import gzip
import tempfile
import threading
import unittest
from unittest.mock import patch
import zlib

from sample_wire import POINTS, ROWS, layout, stream


class SampleWireTest(unittest.TestCase):
    def test_parallel_stream_is_one_member_with_exact_partial_tail_and_cancel(self):
        stride = 136
        events = ROWS * 8 + 19
        header = b"FCS3.1".ljust(479)
        block = bytes(range(251)) * ((ROWS * stride + 250) // 251)
        block = block[:ROWS * stride]

        def source():
            fp = tempfile.TemporaryFile()
            fp.write(header)
            for _ in range(8):
                fp.write(block)
            fp.write(block[:19 * stride])
            fp.seek(0)
            return fp

        slot = threading.BoundedSemaphore(1)
        with patch("sample_wire._parallel", slot):
            fp = source()
            reader = stream(fp, len(header), stride, events)
            next(reader)
            next(reader)
            self.assertFalse(slot.acquire(blocking=False))
            reader.close()
            self.assertTrue(fp.closed)
            self.assertTrue(slot.acquire(blocking=False))
            # A busy compression pool falls back to the original serial wire.
            expected = gzip.decompress(b"".join(stream(source(), len(header), stride, events)))
            slot.release()
            decoder = zlib.decompressobj(31)
            parts = iter(stream(source(), len(header), stride, events))
            preview = decoder.decompress(next(parts))
            self.assertEqual(len(preview), POINTS * 8)
            output = preview + b"".join(decoder.decompress(chunk) for chunk in parts) + decoder.flush()
            self.assertTrue(decoder.eof)
            self.assertFalse(decoder.unused_data)
            self.assertEqual(output, expected)

    def test_large_writer_offsets_use_end_of_text_only_for_exact_payloads(self):
        events = 14_000_000
        row = {"channels": ["A", "B"], "events": events}
        size = 512 + events * 8
        with tempfile.TemporaryFile() as fp:
            fp.write(b"FCS3.1    " + b"      58     511       0       0".ljust(48))
            fp.truncate(size)
            self.assertEqual(layout(fp, size, row), (512, 8))
            self.assertEqual(fp.tell(), 0)
            self.assertIsNone(layout(fp, size - 4, row))
            self.assertIsNone(layout(fp, 512 + 8_000_000, dict(row, events=1_000_000)))
            fp.seek(34)
            fp.write(b"       1")
            self.assertIsNone(layout(fp, size, row))
            self.assertEqual(fp.tell(), 0)

    def test_blocks_and_preview(self):
        stride = 72
        events = ROWS * 4 + 11
        header = b"FCS3.1".ljust(26) + b"    1429"
        header = header.ljust(1429)
        size = events * stride
        original = header + (bytes(range(251)) * (size // 251 + 1))[:size]
        record = {"channels": ["D"] * 18, "events": events}
        with tempfile.TemporaryFile() as fp:
            fp.write(original)
            self.assertIsNone(layout(fp, len(original) - 1, record))
            info = layout(fp, len(original), record)
            self.assertEqual(info, (len(header), stride))
            decoded = gzip.decompress(b"".join(stream(fp, *info, events)))
        expected = []
        for i in range(POINTS):
            offset = len(header) + i * events // POINTS * stride
            expected.append(original[offset:offset+8])
        self.assertEqual(decoded[:POINTS*8], b"".join(expected))
        body = decoded[POINTS*8:]
        restored = bytearray()
        for offset in range(0, len(body), ROWS * stride):
            planes = body[offset:offset + ROWS * stride]
            block = bytearray(len(planes))
            start = 0
            for col in range(stride):
                end = start + len(block[col::stride])
                block[col::stride] = planes[start:end]
                start = end
            restored.extend(block)
        self.assertEqual(original, restored)

    def test_no_match_falls_back_to_original_position(self):
        with tempfile.TemporaryFile() as fp:
            fp.write(b"not FCS")
            self.assertIsNone(layout(fp, 5000000, {"channels": ["X","Y"]}))
            self.assertEqual(fp.tell(), 0)
