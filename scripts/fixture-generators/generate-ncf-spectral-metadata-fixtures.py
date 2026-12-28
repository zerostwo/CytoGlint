#!/usr/bin/env python3
"""Author inert NCF spectral calibration and source-identity fixtures.

No vendor runtime, vendor bytes or production decoder supplies the oracles.
Applied numeric outputs use independent Python normal equations; saved gain
contexts and selector facts are metadata, never instructions to recalibrate.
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
spec = importlib.util.spec_from_file_location('controls', ROOT / 'scripts/generate-ncf-control-setup-fixtures.py')
controls = importlib.util.module_from_spec(spec)
spec.loader.exec_module(controls)
groups, spectral, models, events = controls.groups, controls.groups.spectral, controls.models, controls.events
Object, Primitive, Writer = controls.Object, controls.Primitive, controls.Writer
GLOBAL_FIELDS = {
    'spectra_normal_to_data_peak': '_flagSpectraNormalToDataPeak',
    'laser_powers': '_laserPowers', 'laser_power_percentages': '_laserPowerPercentages',
    'linear_gain': '_isLinearGain', 'origin_channel_gains': '_originChannelGains',
    'origin_gain_custom': '_isOriginGainCustom', 'channel_gains': '_channelGains'}
ROW_FIELDS = {'origin_channel_gains': '_originChannelGains',
              'origin_gain_custom': '_isOriginGainCustom', 'use_qc_gain_coefficients': '_flagUseQcGainCoef'}


def dictionary(values, mode='decoded'):
    generic = 'System.String, mscorlib],[System.Double, mscorlib'
    pairs = [(key, Primitive(6, value)) for key, value in values.items()]
    if mode == 'duplicate-key':
        pairs.append(pairs[0])
    elif mode == 'integer-value':
        pairs[0] = (pairs[0][0], Primitive(8, 7))
    elif mode == 'nonfinite':
        pairs[0] = (pairs[0][0], Primitive(6, float('nan')))
    elif mode == 'wrong-generic':
        generic = 'System.String, mscorlib],[System.Single, mscorlib'
    entries = [Object('System.Collections.Generic.KeyValuePair`2[[' + generic + ']]', key=k, value=v)
               for k, v in pairs]
    return Object('System.Collections.Generic.Dictionary`2[[' + generic + ']]',
                  Version=Primitive(8, 1), Comparer=None,
                  HashSize=Primitive(8, len(entries)), KeyValuePairs=entries)


def leaf(holder, raw, value, mode):
    if mode == 'missing':
        holder.fields.pop(raw, None)
        return dict(status='missing')
    if mode == 'null':
        holder.fields[raw] = None
        return dict(status='null')
    if isinstance(value, dict):
        holder.fields[raw] = dictionary(value, mode)
        return dict(status='decoded', value=value) if mode == 'decoded' else dict(status='invalid')
    holder.fields[raw] = Primitive(1, value)
    return dict(status='decoded', value=value)


def calibrate(refs, seed, mode):
    values = dict(spectra_normal_to_data_peak=seed >= 300, laser_powers={'Blue': seed + .25},
        laser_power_percentages={'Blue': seed / 10. + .5}, linear_gain=seed < 200,
        origin_channel_gains={'BL1': seed + 1., 'BL2': seed + 2., 'BL3': seed + 3.},
        origin_gain_custom=seed >= 200,
        channel_gains={'BL1': seed + 11., 'BL2': seed + 12., 'BL3': seed + 13.})
    expected = dict(calibration={key: leaf(refs, raw, values[key], mode) for key, raw in GLOBAL_FIELDS.items()})
    for pulse, suffix in [('height', '-H'), ('area', '-A')]:
        wire = refs.fields['_' + pulse + 'RefSpectra']
        qc = {channel + suffix: seed / 100. + index / 10. for index, channel in enumerate(['BL1', 'BL2', 'BL3'], 1)}
        p = dict(channel_parameter_qc_gain_coefficients=leaf(wire, '_channelParaQcGainCoefs', qc, mode))
        for collection, output in [('_spectra', 'spectra'), ('_backgroundSpectra', 'backgrounds')]:
            members = wire.fields[collection].fields['_items'][:wire.fields[collection].fields['_size'].value]
            p[output] = []
            for index, item in enumerate(members):
                offset = seed + 30 + index + (20 if output == 'backgrounds' else 0)
                values = dict(origin_channel_gains={'BL1': offset + .1, 'BL2': offset + .2},
                              origin_gain_custom=index % 2 == 0, use_qc_gain_coefficients=index % 2 != 0)
                p[output].append(dict(calibration={key: leaf(item, raw, values[key], mode)
                                                   for key, raw in ROW_FIELDS.items()}))
        expected[pulse] = p
    return expected


def spectral_sample(sc_id, sd_id, *, mode='decoded'):
    def recipe(scale):
        return dict(height=spectral.pulse(['BL1', 'BL2', 'BL3'], [
            spectral.dye('X', [1., 0., scale]), spectral.dye('Y', [0., 1., 1.], 'BL2')],
            backgrounds=[dict(name='Background', owner='Cells', values=[1., 2., 3.])]),
            area=spectral.pulse(['BL1', 'BL2', 'BL3'], [
            spectral.dye('X', [1., 0., 1.]), spectral.dye('Y', [0., 1., scale], 'BL2')],
            backgrounds=[dict(name='Background', owner='Cells', values=[4., 5., 6.])]))
    sample, applied_recipe = spectral.make(**recipe(1.), owners=['Cells', 'Cells2'])
    local, local_recipe = spectral.make(**recipe(2.), owners=['Cells', 'Cells2'])
    comp = sample['graph'].fields['_compensation']
    local_refs = local['graph'].fields['_compensation'].fields['_refSpectras']
    applied_meta = calibrate(comp.fields['_refSpectras'], 100 + sc_id, mode)
    local_meta = calibrate(local_refs, 200 + sc_id, mode)
    comp.fields['_controlRefSpectras'] = local_refs
    names = ['X-H', 'Y-H', 'X-A', 'Y-A']
    applied_residual = [[1., .1, 0., 0.], [.2, 1., 0., 0.], [0., 0., 1., .05], [0., 0., .15, 1.]]
    local_residual = [[2., 0., 0., 0.], [.25, 1., 0., 0.], [.125, 0., 1., 0.], [0., 0., 0., 1.]]
    comp.fields['_compMatrixForUnmixed'] = models.matrix(names, applied_residual)[0]
    comp.fields['_controlCompMatrixForUnmixed'] = models.matrix(names, local_residual)[0]
    sample.update(sc_id=sc_id, sd_id=sd_id, filtered=[], name='Synthetic spectral ' + str(sc_id))
    return sample, dict(applied=applied_meta, control=local_meta,
        applied_recipe=applied_recipe, control_recipe=local_recipe,
        residual_parameters=names, applied_residual=applied_residual, control_residual=local_residual)


def fluorochrome(name, *, af=False, owner=None):
    fields = dict(_name=name, _disPlayName='Display ' + name, _marker='Marker ' + name,
                  _unstainName=owner, _isAutoFluor=Primitive(1, af), _isDisable=Primitive(1, False))
    return Object('NovoCyte.ExpClass.Fluorochrome', **fields)


def source_rows():
    rows = []
    for identity, sc_id, name in [(1, 7, 'X'), (2, 8, 'X'), (1, 9, 'Y')]:
        rows.append(controls.control_row(identity, sc_id, name + '-H', 1,
            _fluorochrome=fluorochrome(name), _dyeParameter=name + '-H',
            _dyeDisplayName='Alias ' + name,
            _selectedSpectralSourceIDForSelf=Primitive(8, 2 if sc_id == 7 else 1),
            _selectedCompensationSourceIDForSelf=Primitive(8, 2 if sc_id == 7 else 1),
            _useAsSource=Primitive(1, sc_id != 7),
            _useAsCompensationSource=Primitive(1, sc_id != 8)))
    for sc_id in (10, 12):
        rows.append(controls.control_row(1, sc_id, None, 0,
            _itemType=events.enum('NovoCyte.ExpClass.CompSetupItem+ItemType_e', 2),
            _fluorochrome=None))
    rows.append(controls.control_row(1, 0, 'AF-H', 0,
        _itemType=events.enum('NovoCyte.ExpClass.CompSetupItem+ItemType_e', 3),
        _fluorochrome=fluorochrome('AF', af=True, owner='Cells'),
        _posSampleID=Primitive(8, 10), _negSampleID=Primitive(8, 12)))
    return rows


def palette(*, library, malformed=False):
    items, expected = [], []
    source_class = 'NovoCyte.ExpClass.' + ('SpectralLibSetupItem' if library else 'SpectralSetupItem')
    for identity in (1, 2, 3):
        sample, reference_expected = spectral_sample(40 + identity, 140 + identity)
        comp = sample['graph'].fields['_compensation']
        slot = '_refSpectras' if identity == 1 else '_controlRefSpectras'
        refs = comp.fields[slot]
        context = calibrate(refs, (700 if library else 500) + identity, 'decoded')
        fields = dict(_id=Primitive(8, identity), _dye='X',
            _useAsSource=Primitive(1, identity == 2), _isUnstained=Primitive(1, False),
            _sourceName='Independent library' if library else 'Detached recipient source',
            _refSpectras=refs)
        oracle = dict(row_index=identity-1, source_class=source_class,
            id=dict(status='decoded', value=identity), dye=dict(status='decoded', value='X'),
            use_as_source=dict(status='decoded', value=identity == 2),
            is_unstained=dict(status='decoded', value=False),
            source_name=dict(status='decoded', value=fields['_sourceName']))
        if library:
            fields.update(_note='Library alternative ' + str(identity),
                _controlType=events.enum('NovoCyte.ExpClass.CompSetupItem+ControlType_e', 2))
            oracle.update(notes=dict(status='decoded', value=fields['_note']),
                control_type=dict(status='decoded', value=2), marker=dict(status='missing'),
                display_name=dict(status='missing'), emission_channel=dict(status='missing'))
        else:
            fields.update(_notes='Detached alternative ' + str(identity), _marker='Marker X',
                _displayName='Palette X', _emissionChannel=events.enum('NovoCyte.ExpClass.FLChannelID', 1))
            oracle.update(notes=dict(status='decoded', value=fields['_notes']),
                control_type=dict(status='missing'), marker=dict(status='decoded', value='Marker X'),
                display_name=dict(status='decoded', value='Palette X'), emission_channel=dict(status='decoded', value=1))
        if identity == 3:
            fields['_refSpectras'] = Object('Synthetic.InvalidReferences')
            oracle['references'] = dict(status='invalid')
        else:
            oracle['references'] = dict(status='decoded', value=context)
            oracle['reference_recipe'] = reference_expected['applied_recipe' if identity == 1 else 'control_recipe']
        items.append(Object(source_class, **fields))
        expected.append(oracle)
    if library:
        wire = models.list_of(items, 'NovoCyte.ExpClass.SpectralLibSetupItem')
        size_field = '_size'
    else:
        wire = Object('NovoCyte.ExpClass.SpectralSetupItems', **{
            'List`1+_items': items + ['inactive spare capacity'], 'List`1+_size': Primitive(8, len(items)),
            'List`1+_version': Primitive(8, 1)})
        size_field = 'List`1+_size'
    if malformed:
        wire.fields[size_field] = Primitive(8, 100)
    return wire, dict(status='invalid') if malformed else dict(status='decoded', value=expected)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ROOT / 'fixtures/ncf-spectral-metadata')
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    manifest = dict(origin='Independent SQLite/NRBF metadata and normal-equation numeric fixtures',
        generator_sha256=events.sha(Path(__file__).read_bytes()),
        writer_dependencies={Path(m.__file__).name: events.sha(Path(m.__file__).read_bytes())
                             for m in (controls, groups, spectral, models, events)},
        comparison=dict(absolute_tolerance=0.00002, relative_tolerance=0.000002),
        limitations=['No live hydration, gain conversion, calibration application or vendor execution',
            'Auxiliary calibration metadata does not alter the already-saved applied numerical model',
            'Same-dye self selectors differ from specimen source enable flags; IDs are not globally unique'], fixtures={})

    def add(name, *, mode='decoded', control_type=3, fluor_mode='decoded', full_roster=False, palette_mode=None):
        samples, expected = [], []
        for sc_id in ([7, 8, 9, 10, 12, 13] if full_roster else [7]):
            sample, meta = spectral_sample(sc_id, sc_id + 84, mode=mode)
            if sc_id in (10, 12):
                sample['name'] = 'Cells' if sc_id == 10 else 'Cells2'
            meta['saved_setup'] = dict(status='missing')
            if palette_mode is not None and sc_id == 13:
                sample['graph'].fields['_spectralSetupItems'], meta['saved_setup'] = palette(
                    library=False, malformed=palette_mode == 'invalid')
            samples.append(sample)
            expected.append(dict(sc_id=sc_id, sd_id=sc_id + 84, **meta))
        owner_sample, owner_expected = spectral_sample(31, 131, mode=mode)
        owner_comp = owner_sample['graph'].fields['_compensation']
        owner_expected['applied'] = calibrate(owner_comp.fields['_refSpectras'], 331, mode)
        owner_expected['control'] = calibrate(owner_comp.fields['_controlRefSpectras'], 431, mode)
        root, _, owner, _ = groups.tree(owner_comp)
        owner.fields['_controlType'] = events.enum('NovoCyte.ExpClass.Specimen+ControlType_e', control_type)
        owner.fields['_flagControlSampleWithAllDyes'] = Primitive(1, True)
        owner_expected['saved_setup'] = dict(status='missing')
        if palette_mode is not None:
            owner.fields['_spectralLibSetup'], owner_expected['saved_setup'] = palette(
                library=True, malformed=palette_mode == 'invalid')
        rows = source_rows()
        if fluor_mode == 'missing':
            rows[0].fields.pop('_fluorochrome')
        elif fluor_mode == 'null':
            rows[0].fields['_fluorochrome'] = None
        elif fluor_mode == 'wrong-class':
            rows[0].fields['_fluorochrome'] = Object('Synthetic.NotFluorochrome', _name='X')
        elif fluor_mode == 'wrong-name-type':
            rows[0].fields['_fluorochrome'].fields['_name'] = Primitive(8, 7)
        owner.fields['_compSetup'] = controls.setup(rows)
        path = out / (name + '.ncf')
        records = events.create(path, copy.deepcopy(samples))
        document = Writer().encode(Object('NovoCyte.ExpClass.ExpGraph', _rootSampleGroup=root))
        with sqlite3.connect(path) as db:
            db.execute('ALTER TABLE SampleConfig ADD COLUMN GroupID INTEGER')
            db.execute('UPDATE SampleConfig SET GroupID=CASE WHEN SC_ID=13 THEN 102 ELSE 101 END')
            db.execute('CREATE TABLE ExpDoc(FldOrder INTEGER, FldValue BLOB)')
            db.execute('INSERT INTO ExpDoc VALUES(0,?)', (document,))
            assert db.execute('PRAGMA integrity_check').fetchone() == ('ok',)
        for item, record in zip(expected, records):
            item['source'] = record
            item['expected_spectral'] = {p: spectral.expected_pulse(item['applied_recipe'][p], suffix,
                item['applied_recipe'], record) for p, suffix in [('height', '-H'), ('area', '-A')]}
            item['expected_residual'] = groups.residual_oracle(item['expected_spectral'], record,
                                                              item['residual_parameters'], item['applied_residual'])
        blob_name = name + '-expgraph.nrbf'
        (out / blob_name).write_bytes(document)
        manifest['fixtures'][path.name] = dict(sha256=events.sha(path.read_bytes()),
            exp_graph_blob=dict(file=blob_name, sha256=events.sha(document)),
            samples=expected, owner=owner_expected, control_type=control_type,
            rows=[dict(row_index=i, stored_fields=controls.stored(row)) for i, row in enumerate(rows)],
            first_fluorochrome_status={'decoded': 'decoded', 'missing': 'missing', 'null': 'null'}.get(fluor_mode, 'invalid'))

    add('native-distinct-calibration', full_roster=True)
    add('general-distinct-calibration', full_roster=True, control_type=4)
    for mode in ['missing', 'null', 'duplicate-key', 'integer-value', 'nonfinite', 'wrong-generic']:
        add('calibration-' + mode, mode=mode)
    for mode in ['missing', 'null', 'wrong-class', 'wrong-name-type']:
        add('fluorochrome-' + mode, fluor_mode=mode, full_roster=True)
    add('saved-palettes-distinct', full_roster=True, palette_mode='decoded')
    add('saved-palettes-invalid-list', full_roster=True, palette_mode='invalid')
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True, allow_nan=False) + '\n')
    print(json.dumps(dict(fixtures=len(manifest['fixtures']), output=str(out))))


if __name__ == '__main__':
    main()
