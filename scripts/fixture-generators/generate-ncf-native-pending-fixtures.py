#!/usr/bin/env python3
"""Independent NCF carriers for update/validate/unmix flag hydration.

Uses only independently authored SQLite/NRBF primitives. No product decoder,
solver or vendor artifact creates expected state or numerical values.
"""
import argparse
import copy
import importlib.util
import itertools
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('live', ROOT / 'scripts/generate-ncf-live-spectral-fixtures.py')
live = importlib.util.module_from_spec(spec)
spec.loader.exec_module(live)
events, models, metadata, acquisition = live.events, live.models, live.metadata, live.acquisition
Object, Primitive = live.Object, live.Primitive


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ROOT / 'fixtures/ncf-native-pending')
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    manifest = dict(origin='Independent SQLite/NRBF authoring; static state-transition oracle, no vendor runtime',
                    generator_sha256=events.sha(Path(__file__).read_bytes()),
                    writer_dependencies={Path(module.__file__).name: events.sha(Path(module.__file__).read_bytes())
                        for module in [live, acquisition, metadata, live.controls, live.groups, live.spectral, models, events]},
                    fixtures={})

    def add(name, flags=(False, False, False), diff='empty', mismatch=False, sync=False):
        update, validate, unmix = flags
        gains = dict(BL1=100., BL2=100., BL3=100.)
        sample, applied = live.recipe(.47, .31)
        _, local = live.recipe(.19, .13)
        comp = live.make_comp(applied, live.identity(), gains)
        comp.fields['_controlRefSpectras'] = live.make_comp(local, live.identity(), gains).fields['_refSpectras']
        comp.fields['_controlCompMatrixForUnmixed'] = models.matrix(live.NAMES, live.identity())[0]
        comp.fields.update(_needManualUpdate=Primitive(1, update), _needManualValidate=Primitive(1, validate),
                           _needManualUnmix=Primitive(1, unmix))
        if diff == 'missing':
            comp.fields.pop('_needManualValidateDiffParas')
        elif diff == 'null':
            comp.fields['_needManualValidateDiffParas'] = None
        else:
            comp.fields['_needManualValidateDiffParas'] = models.list_of(['X-H'] if diff == 'nonempty' else [], 'System.String')
        if mismatch:
            comp.fields['_unmixType'] = events.enum('NovoCyte.ExpClass.Compensation+UnmixTypee', 3)
        graph = sample['graph']
        graph.fields['_compensation'] = comp
        graph.fields['_SampleOrder'] = Primitive(8, 1)
        sample.update(sc_id=7, sd_id=91, filtered=[], name='Pending ' + name)
        acquisition.acquire(sample, 'modern', False, '5.2.0', 'null', 'all', False)
        graph.fields['_dyeFlChannelConfig'] = Object('NovoCyte.ExpClass.FLChannelConfig',
            Null=Primitive(1, False), _isDyeSourceType=Primitive(1, True),
            _list=models.list_of([Object('NovoCyte.ExpClass.FLChannel',
                _id=events.enum('NovoCyte.ExpClass.FLChannelID', i), _name=dye, _dye=dye,
                _sourceType=Primitive(8, 1), _enableHeight=Primitive(1, True), _skip=Primitive(1, False))
                for i, dye in enumerate(['X', 'Y', 'Z'], 1)], 'NovoCyte.ExpClass.FLChannel'))
        graph.fields['_dyeParameters'] = Object('NovoCyte.ExpClass.Parameters', **{
            'List`1+_items': [Object('NovoCyte.ExpClass.Parameter', _name=dye + suffix,
                _flChannelID=events.enum('NovoCyte.ExpClass.FLChannelID', i),
                _sourceType=Primitive(8, 1), _uncompType=Primitive(8, 0),
                _available=Primitive(1, True), _skip=Primitive(1, False))
                for suffix in ['-H', '-A'] for i, dye in enumerate(['X', 'Y', 'Z'], 1)],
            'List`1+_size': Primitive(8, 6)})
        for row, gain in zip(graph.fields['_flChannelConfig'].fields['_list'].fields['_items'], gains.values()):
            row.fields['_pmtGain'] = Primitive(11, gain)
        _, owner_recipe = live.recipe(.02, .03)
        owner_comp = live.make_comp(owner_recipe, live.identity(), gains)
        root, _, owner, _ = live.groups.tree(owner_comp)
        owner.fields.update(_controlType=events.enum('NovoCyte.ExpClass.Specimen+ControlType_e', 3),
                            _flagControlSampleWithAllDyes=Primitive(1, sync),
                            _flagManualUpdateCompensationMode=Primitive(1, False))
        owner.fields['_compSetup'] = live.controls.setup([live.controls.control_row(1, 7, 'X-H', 1,
            _fluorochrome=metadata.fluorochrome('X'), _dyeParameter='X-H',
            _selectedSpectralSourceIDForSelf=Primitive(8, 1), _useAsSource=Primitive(1, True))])
        path = out / (name + '.ncf')
        source = events.create(path, [copy.deepcopy(sample)])[0]
        document = events.Writer().encode(Object('NovoCyte.ExpClass.ExpGraph', _rootSampleGroup=root))
        with sqlite3.connect(path) as db:
            db.execute('ALTER TABLE SampleConfig ADD COLUMN GroupID INTEGER')
            db.execute('UPDATE SampleConfig SET GroupID=101')
            db.execute('CREATE TABLE ExpDoc(FldOrder INTEGER,FldValue BLOB)')
            db.execute('INSERT INTO ExpDoc VALUES(0,?)', (document,))
            assert db.execute('PRAGMA integrity_check').fetchone() == ('ok',)
        updated = sync and (mismatch or not (update or validate))
        expected_recipe = copy.deepcopy(owner_recipe if updated else applied)
        if updated:
            live.replace_dye(expected_recipe, local, 'X')
        expected_diff = dict(status='null') if updated and not validate else (
            dict(status=diff) if diff in ['missing', 'null'] else
            dict(status='decoded', value=['X-H'] if diff == 'nonempty' else []))
        manifest['fixtures'][path.name] = dict(sha256=events.sha(path.read_bytes()), source=source,
            input_flags=dict(need_manual_update=update, need_manual_validate=validate, manual_unmix_required=unmix),
            expected_flags=dict(need_manual_update=update or mismatch, need_manual_validate=validate, manual_unmix_required=unmix),
            input_diff=diff, expected_diff=expected_diff, mode_mismatch=mismatch, controls_updated_on_load=int(updated),
            expected_recipe=expected_recipe, expected_residual=live.identity(),
            expected_outputs={p: live.spectral.expected_pulse(expected_recipe[p], suffix, expected_recipe, source)
                for p, suffix in [('height', '-H'), ('area', '-A')]})

    for flags in itertools.product([False, True], repeat=3):
        add('flags-' + ''.join(str(int(v)) for v in flags), flags)
    add('diff-null', diff='null')
    add('diff-missing', diff='missing')
    add('diff-retained', diff='nonempty')
    add('mode-mismatch-retained', (False, True, True), diff='nonempty', mismatch=True)
    add('all-dyes-pending', (True, True, False), diff='nonempty', sync=True)
    add('sync-diff-cleared', diff='nonempty', sync=True)
    add('sync-validate-preserved', (False, True, True), diff='nonempty', mismatch=True, sync=True)
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True, allow_nan=False) + '\n')
    (out / 'README.md').write_text('# Native pending flags fixtures\n\nIndependent NCF files exercise all eight update/validate/unmix combinations,\nmissing/null/empty/nonempty validation lists, mode mismatch and completed load\nsynchronization. No product decoder or vendor runtime generates expected state.\nSee manifest for exact input hashes and independent numerical recipes.\n')
    print(json.dumps(dict(fixtures=len(manifest['fixtures']), output=str(out))))

if __name__ == '__main__':
    main()
