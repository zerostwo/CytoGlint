#!/usr/bin/env python3
"""Author distinguishable source instruments using existing independent NRBF writers.

No vendor bytes or production decoder/solver participates. Reuses the complete
setup fixture, but each graph gets a distinct serial/configuration. Source row
SC8 has malformed configuration; SC11 has explicit null. Recipient SC21 must
never overwrite source-owned evidence when the setup is copied onward.
"""
import importlib.util
import json
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location(
    "inventory", ROOT / "scripts/generate-ncf-copied-setup-inventory-fixtures.py")
inventory = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inventory)
events = inventory.events
original_create = events.create
expected = {}


def create(path, samples):
    for sample in samples:
        sc = sample['sc_id']
        instrument = sample['graph'].fields['_cytometerInfo']
        # Retain firmware metadata required by numeric acquisition resolution.
        information = list(instrument.fields['_systemInformation'])
        information[3] = f'authored-instrument-SC{sc}'
        instrument.fields['_systemInformation'] = information
        config = None if sc == 11 else events.Primitive(8, 99) if sc == 8 else f'authored-config-SC{sc}'
        instrument.fields['_configName'] = config
        expected[str(sc)] = dict(serial=information[3], config_status='null' if sc == 11 else 'invalid' if sc == 8 else 'decoded',
            config=None if sc in (8, 11) else config)
    return original_create(path, samples)


def main():
    out = ROOT / 'fixtures/ncf-native-import-carriers'
    out.mkdir(parents=True, exist_ok=True)
    events.create = create
    with tempfile.TemporaryDirectory() as staging:
        inventory.ROOT = Path(staging)
        inventory.generate()
        source = Path(staging) / 'fixtures/ncf-copied-setup-inventory/split-qc-independent-backgrounds.ncf'
        target = out / 'source-owned-instruments.ncf'
        shutil.copyfile(source, target)
    manifest = dict(origin='Independent SQLite/NRBF fixture; no vendor bytes or production solver',
        generator_sha256=events.sha(Path(__file__).read_bytes()),
        writer_dependencies={Path(m.__file__).name: events.sha(Path(m.__file__).read_bytes()) for m in
            (inventory, inventory.acq, inventory.af, events, inventory.models, inventory.metadata, inventory.acquisition)},
        sha256=events.sha(target.read_bytes()), instruments=expected,
        limitations=['Synthetic source-ownership and persistence validation; not Windows runtime parity',
            'No reference extraction or numerical fit is performed'])
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n')


if __name__ == '__main__':
    main()
