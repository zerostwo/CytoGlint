#!/usr/bin/env python3
"""Independent source-word fixtures, no app parser or vendor bytes."""
import hashlib
import json
from pathlib import Path
import sys

out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / 'fixtures/typed-fcs'
out.mkdir(parents=True, exist_ok=True)
cases = [
    ('f32-le', 'F', [32, 32], True, [
        [0, 0x80000000, 0x7fc12345, 0x7f812345, 0x7f800000, 0xff800000, 0x3f800001, 0x00000001, 0xffc01234],
        [0x40800000 + i for i in range(9)]]),
    ('f64-be', 'D', [64, 64], False, [
        [0, 1 << 63, 0x7ff8123456789abc, 0x7ff0123456789abc, 0x7ff0000000000000,
         0xfff0000000000000, 0x3ff0000000000001, 1, 0x7fefffffffffffff],
        [0x4010000000000000 + i for i in range(9)]]),
    ('i32-le', 'I', [32, 32], True, [
        [0, 1, 16777217, 4294967295, 2147483648, 65537, 42, 123456789, 4294967294],
        [0xf0000000 + i for i in range(9)]]),
    ('mixed-int-be', 'I', [8, 16, 24, 32], False, [
        [0, 255, 128], [65535, 256, 1], [16777215, 65536, 16777214], [16777217, 4294967295, 2147483648]]),
    ('empty', 'D', [64, 64], True, [[], []]),
]
manifest = {'generator_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(), 'cases': {}}
for name, kind, widths, little, columns in cases:
    n = len(columns[0])
    meta = {'$MODE': 'L', '$PAR': str(len(columns)), '$TOT': str(n), '$DATATYPE': kind,
            '$BYTEORD': '1,2,3,4' if little else '4,3,2,1', '$NEXTDATA': '0', 'comment': 'typed | source'}
    for p, bits in enumerate(widths, 1):
        meta.update({f'$P{p}B': str(bits), f'$P{p}N': 'Duplicate name', f'$P{p}S': f'标签 {p}',
                     f'$P{p}R': '16' if kind == 'I' else '262144', f'$P{p}E': '0,0'})
    text = ('|' + '|'.join(x.replace('|', '||') for kv in meta.items() for x in kv) + '|').encode()
    start = 58 + len(text)
    data = b''.join(columns[c][row].to_bytes(widths[c] // 8, 'little' if little else 'big')
                    for row in range(n) for c in range(len(columns)))
    header = bytearray(b' ' * 58)
    header[:6] = b'FCS3.1'
    for offset, value in [(10, 58), (18, start-1), (26, start if n else 0),
                          (34, start+len(data)-1 if n else 0), (42, 0), (50, 0)]:
        header[offset:offset+8] = f'{value:>8}'.encode()
    raw = header + text + data
    path = out / f'{name}.fcs'
    path.write_bytes(raw)
    manifest['cases'][name] = {'sha256': hashlib.sha256(raw).hexdigest(), 'events': n,
        'kind': kind, 'widths': widths, 'expected_le_hex': [
            b''.join(v.to_bytes(4 if bits == 24 else bits // 8, 'little') for v in column).hex()
            for column, bits in zip(columns, widths)]}
(out / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
print(f'{len(cases)} independent typed FCS fixtures written to {out}')
