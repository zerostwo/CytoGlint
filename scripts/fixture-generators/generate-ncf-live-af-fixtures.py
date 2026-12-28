#!/usr/bin/env python3
"""Independent acquired AF/unstained NCF archives with saved-spectrum oracles.

Only independent fixture authors are reused. No product decoder/solver or vendor
bytes are used. Positive gate All is the native built-in population; no missing
custom gate is invented. These fixtures request saved-state restoration, not
population refitting or instrument/runtime compatibility.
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
spec = importlib.util.spec_from_file_location('live', ROOT / 'scripts/generate-ncf-live-spectral-fixtures.py')
live = importlib.util.module_from_spec(spec)
spec.loader.exec_module(live)
acquisition, metadata = live.acquisition, live.metadata
events, models, spectral, groups, controls = live.events, live.models, live.spectral, live.groups, live.controls
Object, Primitive = events.Object, events.Primitive
CHANNELS = ['BL1', 'BL2', 'BL3']
DETECTORS = [c + suffix for suffix in ['-H', '-A'] for c in CHANNELS]
GAINS = dict.fromkeys(CHANNELS, 100.)
AF_OWNER = 'AF cells'
NEGATIVE_OWNER = 'AF negative cells'


def identity(size):
    return [[float(i == j) for j in range(size)] for i in range(size)]


def recipe(multiple, disabled=False):
    pulses = {}
    for name, shift, bg in [('height', 0., [2., 3., 5.]), ('area', .05, [4., 6., 8.])]:
        dyes = [spectral.dye('X', [1., 0., .2 + shift])]
        if multiple:
            dyes += [spectral.dye('AF1', [.1, 1., .15 + shift], 'BL2', True, AF_OWNER),
                     spectral.dye('AF2', [.2 + shift, .1, 1.], 'BL3', True, AF_OWNER)]
        else:
            dyes += [spectral.dye('Y', [0., 1., .3 + shift], 'BL2'),
                     spectral.dye('AF', [.1 + shift, .2, 1.], 'BL3', True, AF_OWNER)]
        pulses[name] = spectral.pulse(CHANNELS, dyes, backgrounds=[
            dict(name='Bg-' + AF_OWNER, owner=AF_OWNER, values=bg),
            dict(name='Bg-' + NEGATIVE_OWNER, owner=NEGATIVE_OWNER, values=[x + 3. for x in bg])])
    _, value = spectral.make(**pulses, owners=[AF_OWNER, NEGATIVE_OWNER], active=AF_OWNER,
        disabled=(['AF1', 'AF2'] if multiple else ['AF']) if disabled else [])
    return value


def local_recipe(value, sc, owned):
    value = copy.deepcopy(value)
    for pulse in ['height', 'area']:
        value[pulse]['dyes'] = [d for d in value[pulse]['dyes'] if d['name'] in owned]
        if sc in (9, 10):
            owner = AF_OWNER if sc == 9 else NEGATIVE_OWNER
            value[pulse]['backgrounds'] = [b for b in value[pulse]['backgrounds'] if b['owner'] == owner]
        else:
            value[pulse]['backgrounds'] = []
    if sc in (9, 10):
        value['owners'] = [AF_OWNER if sc == 9 else NEGATIVE_OWNER]
        value['active'] = value['owners'][0]
    else:
        value['owners'], value['active'] = [], None
    # A disabled output is a recipient setting, not deletion of local AF evidence.
    value['disabled'] = []
    return value


def comp(value, names):
    sample, _ = spectral.make(height=value['height'], area=value['area'],
        disabled=value['disabled'], owners=value['owners'], active=value['active'], mode=value['mode'])
    refs = sample['graph'].fields['_compensation'].fields['_refSpectras']
    live.context(refs, GAINS)
    for pulse in ['height', 'area']:
        for bg in refs.fields['_' + pulse + 'RefSpectra'].fields['_backgroundSpectra'].fields['_items']:
            if isinstance(bg, Object):
                bg.fields.update(_originChannelGains=metadata.dictionary(GAINS),
                    _isOriginGainCustom=Primitive(1, False), _flagUseQcGainCoef=Primitive(1, False))
    excluded = [name for name in names if name[:-2] in value['disabled']]
    residual = identity(len(names))
    if 'latent_af1' in value:
        residual[names.index('X-H')][names.index('AF1-H')] = value['latent_af1']
    result = models.compensation(models.matrix(DETECTORS, identity(6))[0],
        models.matrix(names, residual, disabled=excluded, hidden=excluded)[0], value['mode'])
    if value['mode'] == 3:
        result.fields['_channelWeightModelss'] = spectral.wire_weights(value['weight_option'], value['weights'])
    result.fields.update(_refSpectras=refs,
        _autoCalCompMatrix=models.matrix(DETECTORS, identity(6))[0],
        _controlCompMatrix=models.matrix(DETECTORS, identity(6))[0],
        _controlAutoCalCompMatrix=models.matrix(DETECTORS, identity(6))[0],
        _syncExpiredFromSpecimenToControlSample=Primitive(1, False),
        _needManualSyncFromSpecimenToControlSample=Primitive(1, False),
        _needManualSyncFromSampleToControlSpecimen=Primitive(1, False),
        _needManualValidateDiffParas=models.list_of([], 'System.String'))
    return result


def wire_sample(sc, label, value, names, owned):
    sample, _ = spectral.make(height=value['height'], area=value['area'],
        owners=value['owners'], active=value['active'], disabled=value['disabled'])
    sample.update(sc_id=sc, sd_id=100 + sc, filtered=[], name=label)
    acquisition.acquire(sample, 'modern', False, '5.2.0', 'null', 'all', False)
    graph = sample['graph']
    graph.fields['_SampleOrder'] = Primitive(8, sc - 6)
    for row in graph.fields['_flChannelConfig'].fields['_list'].fields['_items']:
        if isinstance(row, Object): row.fields['_pmtGain'] = Primitive(11, 100.)
    dyes = [d['name'] for d in value['height']['dyes']]
    graph.fields['_dyeFlChannelConfig'] = Object('NovoCyte.ExpClass.FLChannelConfig',
        Null=Primitive(1, False), _isDyeSourceType=Primitive(1, True),
        _list=models.list_of([Object('NovoCyte.ExpClass.FLChannel',
            _id=events.enum('NovoCyte.ExpClass.FLChannelID', i), _name=dye, _dye=dye,
            _sourceType=Primitive(8, 1), _enableHeight=Primitive(1, True), _skip=Primitive(1, False))
            for i, dye in enumerate(dyes, 1)], 'NovoCyte.ExpClass.FLChannel'))
    graph.fields['_dyeParameters'] = Object('NovoCyte.ExpClass.Parameters', **{
        'List`1+_items': [Object('NovoCyte.ExpClass.Parameter', _name=dye + suffix,
            _flChannelID=events.enum('NovoCyte.ExpClass.FLChannelID', i), _sourceType=Primitive(8, 1),
            _uncompType=Primitive(8, 0), _available=Primitive(1, dye not in value['disabled']),
            _skip=Primitive(1, False)) for suffix in ['-H', '-A'] for i, dye in enumerate(dyes, 1)],
        'List`1+_size': Primitive(8, len(names))})
    fluor = [metadata.fluorochrome(d['name'], af=d['af'], owner=d['owner']) for d in value['height']['dyes']]
    for row in fluor: row.fields['_isDisable'] = Primitive(1, row.fields['_name'] in value['disabled'])
    graph.fields['_fluorochromes'] = Object('NovoCyte.ExpClass.Fluorochromes',
        _list=models.list_of(fluor, 'NovoCyte.ExpClass.Fluorochrome'),
        _unstainNames=models.list_of(value['owners'], 'System.String'), _activeUnstainName=value['active'])
    local = local_recipe(value, sc, owned)
    if sc == 11:
        for pulse, third in [('height', .4), ('area', .45)]:
            next(d for d in local[pulse]['dyes'] if d['name'] == 'X')['values'] = [1., 0., third]
    accepted_value = copy.deepcopy(value)
    if sc == 11:
        live.replace_dye(accepted_value, local, 'X')
    accepted = comp(accepted_value, names)
    accepted.fields['_controlRefSpectras'] = comp(local, names).fields['_refSpectras']
    excluded = [name for name in names if name[:-2] in value['disabled']]
    local_residual = identity(len(names))
    if 'latent_af1' in value:
        local_residual[names.index('X-H')][names.index('AF1-H')] = (
            value['local_latent_af1'] if sc == 9 else value['latent_af1'])
    accepted.fields['_controlCompMatrixForUnmixed'] = models.matrix(
        names, local_residual, disabled=excluded, hidden=excluded)[0]
    accepted.fields['_enableLink'] = Primitive(1, True)
    graph.fields['_compensation'] = accepted
    return sample, local


def generate(out):
    out.mkdir(parents=True, exist_ok=True)
    manifest = dict(origin='Independent acquired SQLite/NRBF authoring; Python normal-equation and Gauss-Jordan oracle',
        generator_sha256=events.sha(Path(__file__).read_bytes()),
        writer_dependencies={Path(m.__file__).name: events.sha(Path(m.__file__).read_bytes())
            for m in (live, acquisition, metadata, controls, groups, spectral, models, events)},
        limitations=['Synthetic saved spectra, not vendor runtime or real instrument parity',
            'No gate derivation/refitting; built-in All population supplies explicit existing provenance',
            'LS and saved default mode3 weights only; AF setup/import/rename/delete are not modeled'],
        comparison=dict(absolute_tolerance=.00003, relative_tolerance=.000003), fixtures={})
    for name, multiple, disabled, selected, manual in [
        ('single-af-enabled', False, False, True, False),
        ('single-af-disabled-background', False, True, True, False),
        ('single-af-unselected', False, False, False, False),
        ('multi-af-enabled', True, False, True, False),
        ('multi-af-manual', True, False, True, True),
        ('single-af-alternate-dye', False, False, True, False),
        ('single-af-disabled-alternate-dye', False, True, True, False),
        ('single-af-disabled-background-flag-off', False, True, True, False),
        ('single-af-disabled-signed-background', False, True, True, False),
        ('invalid-af-positive-owner', False, False, True, False),
        ('unsupported-af-visibility', False, False, True, False),
        ('multi-af-partial-disabled', True, False, True, False),
        ('multi-af-partial-disabled-unselected', True, False, False, False),
        ('mode3-square-background', False, False, True, False),
        ('mode3-mixed-background', False, False, True, False),
        ('single-af-unselected-alternate-dye', False, False, False, False)]:
        value = recipe(multiple, disabled)
        pure_background = name.startswith('mode3-')
        if pure_background:
            value['mode'] = 3
            for pulse in ['height', 'area']:
                value[pulse]['dyes'] = [d for d in value[pulse]['dyes'] if not d['af']]
                if name == 'mode3-square-background':
                    value[pulse]['dyes'].append(spectral.dye('Z', [.1, .2, 1.], 'BL3'))
            if name == 'mode3-mixed-background':
                value['height']['mask'] = [True, True, False]
        if 'partial-disabled' in name:
            value['disabled'] = ['AF1']
            value['latent_af1'] = .37
            value['local_latent_af1'] = .37 if selected else .41
        background_enabled = 'flag-off' not in name
        invalid_owner = name == 'invalid-af-positive-owner'
        if 'signed-background' in name:
            value['height']['backgrounds'][0]['values'] = [-2., 3., -5.]
            value['area']['backgrounds'][0]['values'] = [4., -6., -8.]
        dyes = [d['name'] for d in value['height']['dyes']]
        names = [d + suffix for suffix in ['-H', '-A'] for d in dyes]
        af = [] if pure_background else ['AF1', 'AF2'] if multiple else ['AF']
        ordinary = [(7, 'X')] if multiple else [(7, 'X'), (8, 'Y')]
        if name == 'mode3-square-background':
            ordinary.append((12, 'Z'))
        descriptions = [(sc, 'AF control ' + str(sc), [dye]) for sc, dye in ordinary]
        descriptions += [(9, AF_OWNER, af), (10, NEGATIVE_OWNER, [])]
        alternate = 'alternate-dye' in name
        if alternate: descriptions.append((11, 'AF alternate X', ['X']))
        samples, locals_, ownership = [], {}, {}
        for sc, label, owned in descriptions:
            sample, local = wire_sample(sc, label, value, names, owned)
            if name == 'unsupported-af-visibility':
                for parameter in sample['graph'].fields['_dyeParameters'].fields['List`1+_items']:
                    if parameter.fields['_name'] == 'AF-H':
                        parameter.fields['_available'] = Primitive(1, False)
            samples.append(sample); locals_[str(sc)] = local
            ownership[str(sc)] = [d + suffix for suffix in ['-H', '-A'] for d in owned]
        setup = [controls.control_row(1, sc, dye + '-H', dyes.index(dye) + 1,
            _fluorochrome=metadata.fluorochrome(dye), _dyeParameter=dye + '-H') for sc, dye in ordinary]
        for sc in (9, 10):
            setup.append(controls.control_row(1, sc, None, 0,
                _itemType=events.enum('NovoCyte.ExpClass.CompSetupItem+ItemType_e', 2),
                _useAsSource=Primitive(1, selected if sc == 9 else True)))
        if alternate:
            setup.append(controls.control_row(2, 11, 'X-H', 1,
                _fluorochrome=metadata.fluorochrome('X'), _dyeParameter='X-H',
                _useAsSource=Primitive(1, False), _useAsCompensationSource=Primitive(1, False)))
        bindings = []
        for index, dye in enumerate(af):
            neg = 10 if multiple and index == 1 else 0
            fluor = metadata.fluorochrome(dye, af=True, owner=AF_OWNER)
            fluor.fields['_isDisable'] = Primitive(1, dye in value['disabled'])
            setup.append(controls.control_row(index + 1, 0, dye + '-H', dyes.index(dye) + 1,
                _itemType=events.enum('NovoCyte.ExpClass.CompSetupItem+ItemType_e', 3),
                _fluorochrome=fluor, _dyeParameter=dye + '-H',
                _posSampleID=Primitive(8, 10 if invalid_owner else 9), _posGateName='All',
                _negSampleID=Primitive(8, neg), _negGateName='All' if neg else None))
            bindings.append(dict(dye=dye, sources=[dye + '-H', dye + '-A'], positive_sc_id=10 if invalid_owner else 9,
                positive_gate_name='All', negative_sc_id=neg or None, negative_gate_name='All' if neg else None))
        root, _, owner, _ = groups.tree(comp(value, names))
        owner.fields.update(_controlType=events.enum('NovoCyte.ExpClass.Specimen+ControlType_e', 3),
            _flagControlSampleWithAllDyes=Primitive(1, True), _flagAreaControl=Primitive(1, True),
            _flagManualUpdateCompensationMode=Primitive(1, manual),
            _flagUseBackgroundWhenSpectralUnmixNoAF=Primitive(1, background_enabled),
            _flagUseBackgroundWhenDyeCompensation=Primitive(1, False), _compSetup=controls.setup(setup))
        path = out / (name + '.ncf')
        records = events.create(path, samples)
        document = events.Writer().encode(Object('NovoCyte.ExpClass.ExpGraph', _rootSampleGroup=root))
        with sqlite3.connect(path) as db:
            db.execute('ALTER TABLE SampleConfig ADD COLUMN GroupID INTEGER')
            db.execute('UPDATE SampleConfig SET GroupID=101')
            db.execute('CREATE TABLE ExpDoc(FldOrder INTEGER,FldValue BLOB)')
            db.execute('INSERT INTO ExpDoc VALUES(0,?)', (document,))
            assert db.execute('PRAGMA integrity_check').fetchone() == ('ok',)
        case = dict(sha256=events.sha(path.read_bytes()), document_sha256=events.sha(document),
            group_id=101, all_dyes=True, manual=manual, background_enabled=background_enabled, material='cells',
            expected_status='snapshot_only' if invalid_owner or name == 'unsupported-af-visibility' else 'restored',
            active_owner=AF_OWNER, disabled_af=value['disabled'], af_bindings=bindings,
            expected_owned_sources=ownership, source_sample_order=[d[0] for d in descriptions],
            unstained=[dict(sc_id=9,name=AF_OWNER,selected=selected,af_sources=ownership['9']),
                dict(sc_id=10,name=NEGATIVE_OWNER,selected=True,af_sources=[])],
            detector_names=DETECTORS, saved_source_names=names, owner_recipe=value,
            owner_residual=identity(len(names)), samples={})
        if 'latent_af1' in value:
            case['owner_residual'][names.index('X-H')][names.index('AF1-H')] = value['latent_af1']
        for record in records:
            sc = str(record['sc_id'])
            expected_value = copy.deepcopy(value)
            if int(sc) == 11:
                live.replace_dye(expected_value, locals_[sc], 'X')
            pulses = {pulse: spectral.expected_pulse(expected_value[pulse], suffix, expected_value, record)
                for pulse, suffix in [('height', '-H'), ('area', '-A')]}
            active_names = [n for p in pulses.values() for n in p.get('parameters', [])]
            # Native unstained sync removes owned AF then inserts at first-AF+1;
            # no existing AF gives index zero. Residual axes are independent.
            live_dyes = af + [d for d in dyes if d not in af] if selected else dyes
            live_names = [d + suffix for suffix in ['-H', '-A']
                for d in live_dyes if d not in value['disabled']]
            case['samples'][sc] = dict(source=record, local_recipe=locals_[sc],
                expected_live_source_names=live_names,
                expected_spectral=pulses, expected_residual=groups.residual_oracle(
                    pulses, record, active_names, identity(len(active_names))))
        if alternate:
            changed = copy.deepcopy(value)
            for pulse, third in [('height', .4), ('area', .45)]:
                next(d for d in changed[pulse]['dyes'] if d['name'] == 'X')['values'] = [1., 0., third]
            if not selected:
                for pulse in ['height', 'area']:
                    changed[pulse]['dyes'] = [d for d in changed[pulse]['dyes'] if not d['af']]
                    changed[pulse]['backgrounds'] = [b for b in changed[pulse]['backgrounds'] if b['owner'] == NEGATIVE_OWNER]
                changed['owners'], changed['active'] = [NEGATIVE_OWNER], NEGATIVE_OWNER
            case['post_select_alternate_x'] = dict(recipe=changed, samples={})
            for record in records:
                expected_value = copy.deepcopy(value if selected and record['sc_id'] == 7 else changed)
                if not selected:
                    if record['sc_id'] == 7:
                        live.replace_dye(expected_value, value, 'X')
                    if record['sc_id'] in (9, 10):
                        expected_value['active'] = AF_OWNER
                pulses = {pulse: spectral.expected_pulse(expected_value[pulse], suffix, expected_value, record)
                    for pulse, suffix in [('height', '-H'), ('area', '-A')]}
                active_names = [n for p in pulses.values() for n in p.get('parameters', [])]
                case['post_select_alternate_x']['samples'][str(record['sc_id'])] = dict(
                    expected_spectral=pulses, expected_residual=groups.residual_oracle(
                        pulses, record, active_names, identity(len(active_names))))
        manifest['fixtures'][path.name] = case
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True, allow_nan=False) + '\n')
    (out / 'README.md').write_text("# Acquired AF fixtures\n\nIndependent SQLite/NRBF inputs; no vendor bytes or production solver oracle.\nAll use three physical detectors per H/A pulse and explicit gain/QC/laser\nprovenance. SC9 owns AF via AutoFluor PosSampleID=9, positive population All.\nSC10 is a separate selected pure-background unstained control with no owned AF\ncolumns. In multi-AF inputs SC10 is also AF2 negative population All; that does\nnot make it an AF owner. Both controls are cells. Ordinary SC7 owns X; SC8 owns\nY in single-AF cases. Every sample has acquired raw events.\n\n`single-af-enabled` and `multi-af-enabled` suppress active-owner background\nbecause enabled AF is present. `single-af-disabled-background` retains the AF\nsnapshot/provenance but excludes its outputs: detector background is subtracted\nbefore independent LS, and each output receives the background at its own\nnormalization channel. `single-af-unselected` retains the owner's saved AF and\nmakes the unstained donor unselected to test residual publication distinctions.\n`multi-af-manual` supplies manual-mode persistence tests. Alternate-dye variants\nadd unselected SC11 X with distinct H/A .4/.45 third-detector coefficients. Their\npost-selection oracle independently rebuilds X while retaining AF/backgrounds.\nMode3-square-background uses three ordinary dyes and three detectors per pulse;\nmode3-mixed-background uses two dyes with two Height and three Area detectors,\nso Height falls back to LS/addback while Area remains WLS/zero-addback.\nUnselected-alternate-dye drops the unselected active AF donor on source Apply;\nordinary cells fall back to selected negative cells, while unstained recipients\nretain their old identity and receive no missing-owner background.\nPartial-disabled multi-AF cases disable AF1 while AF2 remains enabled, preserving\nlatent full-matrix AF1-H to X-H=.37; unselected SC9 local differs at .41 so an\nindividual draft must use its accepted full matrix, not the local donor matrix.\nBackground-flag-off retains saved backgrounds despite disabled generation; signed\nbackground preserves negative saved coefficients. Invalid-positive-owner deliberately\nbinds PosSampleID10 while saved AF spectra claim SC9; live adoption must fail closed\nand preserve the independently evaluable saved snapshot. Unsupported-AF-visibility\nsets only AF-H.Available=false while numerical references remain enabled; it\nmust remain snapshot-only without silently changing disabled_dyes. No fixture requests AF\nrefitting, setup changes, library migration or dynamic WLS support.\n\nThe manifest records exact source words, independent expected event values,\nsource ownership and population provenance. Its expected matrices are\n[detector][source]; residuals are [receiver][source]. Numeric comparisons use\ntolerances for independent normal equations versus the product solver.\n")
    print(json.dumps(dict(fixtures=len(manifest['fixtures']),output=str(out))))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ROOT / 'fixtures/ncf-live-af')
    generate(parser.parse_args().out)
