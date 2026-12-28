#!/usr/bin/env python3
"""Independent scalar-status FCS fixtures with a nonlinear recipient gain change."""
import hashlib
import importlib.util
import json
from pathlib import Path
import sys

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('synthetic_writer', ROOT / 'scripts/generate-instrument-fixtures.py')
writer = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = writer
spec.loader.exec_module(writer)


def main():
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'fixtures/legacy-status'
    out.mkdir(parents=True, exist_ok=True)
    metadata = json.loads((ROOT / 'fixtures/instrument/instrument-legacy-metadata.json').read_text())
    metadata.pop('#NCCytometerInfo')
    for i in range(1, 7):
        metadata.pop(f'$P{i}V', None)
    for i, value in enumerate(['130', '100', '120', '-Infinity', '50'], 1):
        metadata[f'#NCStatusLaser{i}'] = value
    for i, value in enumerate(['0.65', '0.701', '0.7', '0.8', '0.6', '0.8'], 1):
        metadata[f'#NCStatusPMT{i}'] = value
    rows = writer.event_rows(512)
    manifest = {'origin': 'Independent synthetic fixtures; no vendor serialized bytes or runtime.',
                'generator_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                'writer_sha256': hashlib.sha256((ROOT / 'scripts/generate-instrument-fixtures.py').read_bytes()).hexdigest(),
                'nonlinear_BL1_factor': 10 ** ((750-650)/500), 'fixtures': {}}
    for kind in ['source', 'target']:
        current = dict(metadata)
        current_rows = rows
        if kind == 'target':
            current['#NCStatusPMT1'] = '0.75'
            current['#NCStatusLaser4'] = '90'
            current_rows = [[writer.F32(value * manifest['nonlinear_BL1_factor']) if c in (0, 3) else value
                             for c, value in enumerate(row)] for row in rows]
        files = {f'legacy-status-{kind}.fcs': writer.fcs(current, current_rows),
                 f'legacy-status-{kind}-metadata.json': (json.dumps(current, indent=2) + '\n').encode()}
        manifest['fixtures'][kind] = {'gains': [750 if kind == 'target' else 650, 701, 800], 'files': {}}
        for name, data in files.items():
            (out / name).write_bytes(data)
            manifest['fixtures'][kind]['files'][name] = hashlib.sha256(data).hexdigest()
    (out / 'legacy-status-fixtures.json').write_text(json.dumps(manifest, indent=2) + '\n')
    print(json.dumps({'output': str(out), 'fixtures': 2, 'events': 512}))


if __name__ == '__main__':
    main()
