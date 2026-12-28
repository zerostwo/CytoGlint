#!/usr/bin/env python3
"""Independent saved-local control load fixtures; no vendor runtime or bytes.

The normal-equation oracle is authored independently of the Rust implementation.
Local and applied spectra and residual matrices deliberately produce different
numbers. These are source-local load branches, not owner assembly/subscription.
"""
import argparse
import copy
import importlib.util
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('metadata', ROOT / 'scripts/generate-ncf-spectral-metadata-fixtures.py')
metadata = importlib.util.module_from_spec(spec)
spec.loader.exec_module(metadata)
events, models, spectral, groups = metadata.events, metadata.models, metadata.spectral, metadata.groups
Object, Primitive = metadata.Object, metadata.Primitive


def set_state(holder, field, state, invalid_class):
    if state == 'missing':
        holder.fields.pop(field, None)
    elif state == 'null':
        holder.fields[field] = None
    elif state == 'invalid':
        holder.fields[field] = Object(invalid_class)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ROOT / 'fixtures/ncf-spectral-control-load')
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    manifest = dict(origin='Independent NRBF/SQLite carriers and Python normal-equation oracle',
        generator_sha256=events.sha(Path(__file__).read_bytes()),
        writer_dependencies={Path(m.__file__).name: events.sha(Path(m.__file__).read_bytes())
            for m in (metadata, metadata.controls, groups, spectral, models, events)},
        limitations=['Synthetic artifacts are not proof of vendor runtime compatibility',
            'Source-local saved-load preparation only; no control refitting or owner assembly',
            'Ordinary EnableLink does not establish spectral subscriptions'], fixtures={})

    def add(name, refs='explicit', residual='explicit', all_dyes=False, control_type=3):
        sample, saved = metadata.spectral_sample(7, 91)
        comp = sample['graph'].fields['_compensation']
        comp.fields['_refSpectras'].fields['_originChannelGains'] = None
        comp.fields['_refSpectras'].fields['_flagSpectraNormalToDataPeak'] = Primitive(1, False)
        # A true ordinary link flag is deliberately irrelevant to local spectral
        # source selection and must not turn a detached source into a subscriber.
        comp.fields['_enableLink'] = Primitive(1, True)
        set_state(comp, '_controlRefSpectras', refs, 'Synthetic.InvalidLocalReferences')
        set_state(comp, '_controlCompMatrixForUnmixed', residual, 'Synthetic.InvalidLocalResidual')
        owner_sample, _ = metadata.spectral_sample(31, 131)
        root, _, owner, _ = groups.tree(owner_sample['graph'].fields['_compensation'])
        owner.fields['_controlType'] = events.enum('NovoCyte.ExpClass.Specimen+ControlType_e', control_type)
        owner.fields['_flagControlSampleWithAllDyes'] = Primitive(1, all_dyes)
        owner.fields['_flagSpectraNormalToDataPeak'] = Primitive(1, True)
        owner.fields['_compSetup'] = metadata.controls.setup([
            metadata.controls.control_row(1, 7, 'X-H', 1, _fluorochrome=metadata.fluorochrome('X'))])
        sample['name'] = 'Control load ' + name
        path = out / (name + '.ncf')
        source = events.create(path, [copy.deepcopy(sample)])[0]
        document = events.Writer().encode(Object('NovoCyte.ExpClass.ExpGraph', _rootSampleGroup=root))
        with sqlite3.connect(path) as db:
            db.execute('ALTER TABLE SampleConfig ADD COLUMN GroupID INTEGER')
            db.execute('UPDATE SampleConfig SET GroupID=101')
            db.execute('CREATE TABLE ExpDoc(FldOrder INTEGER,FldValue BLOB)')
            db.execute('INSERT INTO ExpDoc VALUES(0,?)', (document,))
            assert db.execute('PRAGMA integrity_check').fetchone() == ('ok',)
        selected_refs = 'local' if refs == 'explicit' else 'invalid' if refs == 'invalid' else 'none' if all_dyes else 'applied'
        selected_residual = 'local' if residual == 'explicit' else 'applied' if residual == 'null' else 'empty' if residual == 'missing' else 'invalid'
        case = dict(sha256=events.sha(path.read_bytes()), document_sha256=events.sha(document), source=source,
            owner_group_id=101, control_type=control_type, all_dyes=all_dyes,
            saved_local_references=refs, saved_local_residual=residual,
            selected_references=selected_refs, selected_residual=selected_residual,
            applied_original_peak=False, applied_after_peak=True,
            applied_original_origin=None, applied_after_origin=saved['applied']['calibration']['channel_gains']['value'],
            local_peak=False, local_origin=(saved['control']['calibration']['origin_channel_gains']['value'] if selected_refs == 'local' else None),
            expected_applied={p: spectral.expected_pulse(saved['applied_recipe'][p], suffix, saved['applied_recipe'], source)
                for p, suffix in [('height', '-H'), ('area', '-A')]})
        if control_type not in (3, 4):
            case['status'] = 'ordinary_owner_rejected'
        elif selected_refs in ('none', 'invalid'):
            case['status'] = 'absent' if selected_refs == 'none' else 'invalid'
        else:
            case['status'] = 'ready'
            recipe = saved['control_recipe' if selected_refs == 'local' else 'applied_recipe']
            case['selected_recipe'] = recipe
            case['expected_spectral'] = {p: spectral.expected_pulse(recipe[p], suffix, recipe, source)
                for p, suffix in [('height', '-H'), ('area', '-A')]}
            if selected_residual in ('local', 'applied'):
                matrix = saved['control_residual' if selected_residual == 'local' else 'applied_residual']
                case['expected_residual'] = groups.residual_oracle(case['expected_spectral'], source,
                    saved['residual_parameters'], matrix)
        manifest['fixtures'][path.name] = case

    add('explicit-local')
    add('explicit-local-all-dyes', all_dyes=True)
    add('fallback-null', refs='null', residual='null')
    add('fallback-missing', refs='missing', residual='missing')
    add('all-dyes-null', refs='null', residual='null', all_dyes=True)
    add('all-dyes-missing', refs='missing', residual='missing', all_dyes=True)
    add('invalid-local-references', refs='invalid')
    add('invalid-local-residual', residual='invalid')
    add('general-spectral-control', control_type=4)
    add('ordinary-owner', control_type=1)
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True, allow_nan=False) + '\n')
    print(json.dumps(dict(fixtures=len(manifest['fixtures']), output=str(out))))


if __name__ == '__main__':
    main()
