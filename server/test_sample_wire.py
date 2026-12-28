"""Byte-for-byte compatibility without a vendor fixture."""
import gzip
import tempfile
import unittest

from sample_wire import POINTS, ROWS, layout, stream


class SampleWireTest(unittest.TestCase):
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
