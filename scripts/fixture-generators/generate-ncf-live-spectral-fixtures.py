#!/usr/bin/env python3
"""Independent source-local spectral restoration archives and numeric oracles.

Only authored fixture writers are imported. No production solver, decoder,
vendor bytes, or vendor runtime contributes expected matrices or event values.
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
spec = importlib.util.spec_from_file_location('acquisition', ROOT / 'scripts/generate-ncf-acquisition-context-fixtures.py')
acquisition = importlib.util.module_from_spec(spec)
spec.loader.exec_module(acquisition)
metadata = acquisition.metadata
events, models, spectral, groups, controls = metadata.events, metadata.models, metadata.spectral, metadata.groups, metadata.controls
Object, Primitive = metadata.Object, metadata.Primitive
NAMES = [name + suffix for suffix in ['-H', '-A'] for name in ['X', 'Y', 'Z']]
DETECTORS = [name + suffix for suffix in ['-H', '-A'] for name in ['BL1', 'BL2', 'BL3']]


def identity():
    return [[float(r == c) for c in range(6)] for r in range(6)]


def recipe(x, y, z=(.05, .025, 1.)):
    return spectral.make(**{pulse: spectral.pulse(['BL1', 'BL2', 'BL3'], [
        spectral.dye('X', [1., 0., x + shift]),
        spectral.dye('Y', [0., 1., y + shift], 'BL2'),
        spectral.dye('Z', list(z), 'BL3')])
        for pulse, shift in [('height', 0.), ('area', .05)]})


def context(refs, gains):
    refs.fields.update(_channelGains=metadata.dictionary(gains),
        _originChannelGains=metadata.dictionary(gains), _isLinearGain=Primitive(1, True),
        _isOriginGainCustom=Primitive(1, False),
        _laserPowers=metadata.dictionary({'nm488': 107.25}),
        _laserPowerPercentages=metadata.dictionary({'nm488': .75}))
    for pulse in ['height', 'area']:
        for row in refs.fields['_' + pulse + 'RefSpectra'].fields['_spectra'].fields['_items']:
            if isinstance(row, Object):
                row.fields.update(_originChannelGains=metadata.dictionary(gains),
                    _isOriginGainCustom=Primitive(1, False), _flagUseQcGainCoef=Primitive(1, False))


def calibrated(value, old, new):
    value = copy.deepcopy(value)
    for pulse in ['height', 'area']:
        for row in value[pulse]['dyes']:
            raw = [x * new[c] / old[c] for c, x in zip(value[pulse]['channels'], row['values'])]
            normal = raw[value[pulse]['channels'].index(row['normalize'])]
            row['values'] = [x / normal for x in raw]
    return value


def replace_dye(target, source, dye):
    for pulse in ['height', 'area']:
        target[pulse]['dyes'] = [copy.deepcopy(next(d for d in source[pulse]['dyes'] if d['name'] == dye))
            if d['name'] == dye else d for d in target[pulse]['dyes']]


def replace_columns(target, source, dye):
    for col, name in enumerate(NAMES):
        if name.startswith(dye + '-'):
            for row in range(6):
                target[row][col] = source[row][col]


def make_comp(value, residual, gains):
    sample, saved = recipe(.02, .03)
    refs = sample['graph'].fields['_compensation'].fields['_refSpectras']
    for pulse, suffix in [('height', '-H'), ('area', '-A')]:
        refs.fields['_' + pulse + 'RefSpectra'] = spectral.wire_pulse(value[pulse], suffix)
    context(refs, gains)
    comp = models.compensation(models.matrix(DETECTORS, identity())[0], models.matrix(NAMES, residual)[0], 2)
    comp.fields.update(_refSpectras=refs, _autoCalCompMatrix=models.matrix(DETECTORS, identity())[0],
        _controlCompMatrix=models.matrix(DETECTORS, identity())[0],
        _controlAutoCalCompMatrix=models.matrix(DETECTORS, identity())[0],
        _syncExpiredFromSpecimenToControlSample=Primitive(1, False),
        _needManualSyncFromSpecimenToControlSample=Primitive(1, False),
        _needManualSyncFromSampleToControlSpecimen=Primitive(1, False),
        _needManualValidateDiffParas=models.list_of([], 'System.String'))
    return comp


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ROOT / 'fixtures/ncf-live-spectral')
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    manifest = dict(origin='Independent SQLite/NRBF authoring and Python normal-equation oracle',
        generator_sha256=events.sha(Path(__file__).read_bytes()),
        writer_dependencies={Path(m.__file__).name: events.sha(Path(m.__file__).read_bytes())
            for m in (acquisition, metadata, controls, groups, spectral, models, events)},
        comparison=dict(absolute_tolerance=.00003, relative_tolerance=.000003),
        limitations=['Synthetic archives do not establish native runtime compatibility',
            'No event refitting is requested: source-local saved spectra and residuals are restored',
            'Expected publication decisions encode retained static load branches; numeric oracles are independent'], fixtures={})

    def add(name, *, all_dyes=True, blocked=False, mismatch=False, shuffled=False, stale=False, unsupported=None, manual=False, laser_percent_only=False, later_setup_row=False, local_ordinary_null=False, owner_load_defaults=False, library_mode=None):
        common = dict(BL1=100., BL2=100., BL3=100.)
        gains = {sc: dict(common, BL1=200. if shuffled and sc == 8 else 100.) for sc in [7, 8, 9, 13]}
        local, applied, residuals, accepted_residuals, samples = {}, {}, {}, {}, {}
        for sc, x, y in [(7, .2, .1), (8, .4, .15), (9, .1, .3), (13, .7, .6)]:
            sample, applied[sc] = recipe(.6 + sc / 100., .4 + sc / 100., (.03, .02, 1.))
            _, local[sc] = recipe(x, y, (.2, .1, 1.))
            residuals[sc] = identity()
            # Distinct full named spillover columns, including cross-pulse terms.
            for c, vec in [(0, [1., sc / 70., .02, .03, 0., 0.]),
                           (3, [0., 0., .04, 1., sc / 70., .02]),
                           (1, [.12, 1., sc / 110., .04, 0., 0.]),
                           (4, [0., .03, .05, .06, 1., sc / 450.])]:
                for r, v in enumerate(vec): residuals[sc][r][c] = v
            accepted_residuals[sc] = identity()
            accepted_residuals[sc][1][0] = .4 + sc / 100.
            accepted_residuals[sc][4][3] = .3 + sc / 100.
            comp = make_comp(applied[sc], accepted_residuals[sc], gains[sc])
            comp.fields['_controlRefSpectras'] = make_comp(local[sc], residuals[sc], gains[sc]).fields['_refSpectras']
            comp.fields['_controlCompMatrixForUnmixed'] = models.matrix(NAMES, residuals[sc])[0]
            if local_ordinary_null:
                comp.fields['_controlCompMatrix'] = None
                comp.fields['_controlAutoCalCompMatrix'] = None
            comp.fields['_enableLink'] = Primitive(1, True)
            if blocked and sc == 7: comp.fields['_needManualUpdate'] = Primitive(1, True)
            if mismatch and sc == 7: comp.fields['_unmixType'] = events.enum('NovoCyte.ExpClass.Compensation+UnmixTypee', 3)
            if stale and sc == 8: comp.fields['_needManualSyncFromSpecimenToControlSample'] = Primitive(1, True)
            sample['graph'].fields['_compensation'] = comp
            sample['graph'].fields['_SampleOrder'] = Primitive(8, ({8: 1, 7: 2, 9: 3, 13: 4} if shuffled else {7: 1, 8: 2, 9: 3, 13: 4})[sc])
            sample.update(sc_id=sc, sd_id=sc + 84, filtered=[], name='Live spectral control ' + str(sc))
            acquisition.acquire(sample, 'modern', False, '5.2.0', 'null', 'all', False)
            sample['graph'].fields['_dyeFlChannelConfig'] = Object('NovoCyte.ExpClass.FLChannelConfig',
                Null=Primitive(1, False), _isDyeSourceType=Primitive(1, True),
                _list=models.list_of([Object('NovoCyte.ExpClass.FLChannel',
                    _id=events.enum('NovoCyte.ExpClass.FLChannelID', i), _name=dye, _dye=dye,
                    _sourceType=Primitive(8, 1), _enableHeight=Primitive(1, True),
                    _skip=Primitive(1, False)) for i, dye in enumerate(['X', 'Y', 'Z'], 1)], 'NovoCyte.ExpClass.FLChannel'))
            sample['graph'].fields['_dyeParameters'] = Object('NovoCyte.ExpClass.Parameters', **{
                'List`1+_items': [Object('NovoCyte.ExpClass.Parameter', _name=dye + suffix,
                    _flChannelID=events.enum('NovoCyte.ExpClass.FLChannelID', i),
                    _sourceType=Primitive(8, 1), _uncompType=Primitive(8, 0),
                    _available=Primitive(1, True), _skip=Primitive(1, False))
                    for suffix in ['-H', '-A'] for i, dye in enumerate(['X', 'Y', 'Z'], 1)],
                'List`1+_size': Primitive(8, 6)})
            rows = sample['graph'].fields['_flChannelConfig'].fields['_list'].fields['_items']
            for row, gain in zip(rows, gains[sc].values()): row.fields['_pmtGain'] = Primitive(11, gain)
            if sc == 8:
                if unsupported == 'missing-emission':
                    comp.fields['_controlRefSpectras'].fields['_heightRefSpectra'].fields['_spectra'].fields['_items'][0].fields.pop('_emissionChannel')
                elif unsupported == 'missing-sample-order':
                    sample['graph'].fields.pop('_SampleOrder')
                elif unsupported == 'comparison-metadata':
                    comp.fields['_controlRefSpectras'].fields['_heightRefSpectra'].fields['_spectra'].fields['_items'][0].fields['_cytometerSN'] = 'Independently authored serial identity'
                elif unsupported == 'dye-id-mismatch':
                    sample['graph'].fields['_dyeFlChannelConfig'].fields['_list'].fields['_items'][0].fields['_id'] = events.enum('NovoCyte.ExpClass.FLChannelID', 2)
                if laser_percent_only:
                    for slot in ['_refSpectras', '_controlRefSpectras']:
                        comp.fields[slot].fields['_laserPowerPercentages'] = metadata.dictionary({'nm488': .5})
            samples[sc] = sample
        _, baseline = recipe(.02, .03)
        baseline_residual = identity()
        for c, vec in [(2, [.02, .03, 1., .04, 0., 0.]), (5, [0., 0., .05, .06, .07, 1.])]:
            for r, v in enumerate(vec): baseline_residual[r][c] = v
        assembled, assembled_residual = copy.deepcopy(baseline), copy.deepcopy(baseline_residual)
        for sc, dye in [(7, 'X'), (9, 'Y')]:
            replace_dye(assembled, calibrated(local[sc], gains[sc], common), dye)
            replace_columns(assembled_residual, residuals[sc], dye)
        if stale:
            baseline, baseline_residual = copy.deepcopy(assembled), copy.deepcopy(assembled_residual)
        owner_comp = make_comp(baseline, baseline_residual, common)
        if owner_load_defaults:
            # Loading restores these owner defaults before comparing models.
            # They must not manufacture publication to unchanged SC9.
            owner_comp.fields['_refSpectras'].fields['_flagSpectraNormalToDataPeak'] = Primitive(1, True)
            owner_comp.fields['_refSpectras'].fields['_originChannelGains'] = None
        root, _, owner, _ = groups.tree(owner_comp)
        owner.fields.update(_controlType=events.enum('NovoCyte.ExpClass.Specimen+ControlType_e', 3),
            _flagControlSampleWithAllDyes=Primitive(1, all_dyes),
            _flagManualUpdateCompensationMode=Primitive(1, manual))
        setup = [controls.control_row(i, sc, dye + '-H', 1 if dye == 'X' else 2,
            _fluorochrome=metadata.fluorochrome(dye), _dyeParameter=dye + '-H',
            _selectedSpectralSourceIDForSelf=Primitive(8, 2 if sc == 7 else 1),
            _selectedCompensationSourceIDForSelf=Primitive(8, 1 if sc == 7 else 2 if sc == 8 else 1),
            _useAsSource=Primitive(1, sc != 8), _useAsCompensationSource=Primitive(1, sc == 8))
            for i, sc, dye in [(1, 7, 'X'), (2, 8, 'X'), (1, 9, 'Y')]]
        if later_setup_row:
            # Native sample ownership uses its first applicable setup row.
            # This later SC7/Y row must not add Y ownership to the SC7/X source.
            setup.append(controls.control_row(2, 7, 'Y-H', 2,
                _fluorochrome=metadata.fluorochrome('Y'), _dyeParameter='Y-H',
                _useAsSource=Primitive(1, True), _useAsCompensationSource=Primitive(1, True)))
        if unsupported == 'af':
            setup.append(controls.control_row(1, 0, 'AF-H', 0,
                _itemType=events.enum('NovoCyte.ExpClass.CompSetupItem+ItemType_e', 3),
                _fluorochrome=metadata.fluorochrome('AF', af=True, owner='Cells'),
                _posSampleID=Primitive(8, 7), _negSampleID=Primitive(8, 8)))
        owner.fields['_compSetup'] = controls.setup(setup)
        library_rows, library_expected, library_self, frozen_library = [], [], {}, {}
        library_qc = None
        def library(dye, source_id, *, active=False, partial=False, x=.55, null_first=False):
            _, value = recipe(x, .45, (.35, .15, 1.))
            refs = make_comp(value, identity(), common).fields['_refSpectras']
            if library_mode == 'stale-lasers':
                refs.fields['_laserPowers'] = metadata.dictionary({'nm488': 45.})
                refs.fields['_laserPowerPercentages'] = metadata.dictionary({'nm488': .25})
            if library_mode in ('qc-complete', 'qc-partial-first'):
                for pulse, suffix, coefs in [('height', '-H', [2., 3., 4.]), ('area', '-A', [4., 3., 2.])]:
                    refs.fields['_' + pulse + 'RefSpectra'].fields['_channelParaQcGainCoefs'] = metadata.dictionary(
                        {channel + suffix: coef for channel, coef in zip(['BL1', 'BL2', 'BL3'], coefs)})
            if partial:
                # Keep the physical detector layout valid but omit BL3 from
                # QC maps, so the candidate cannot calibrate the full frame.
                for pulse, suffix in [('height', '-H'), ('area', '-A')]:
                    refs.fields['_' + pulse + 'RefSpectra'].fields['_channelParaQcGainCoefs'] = metadata.dictionary(
                        {'BL1' + suffix: 8., 'BL2' + suffix: 9.})
            row_index = len(library_rows)
            library_rows.append(Object('NovoCyte.ExpClass.SpectralLibSetupItem',
                _id=Primitive(8, source_id), _dye=dye, _useAsSource=Primitive(1, active),
                _isUnstained=Primitive(1, False), _sourceName='Authored library ' + dye,
                _fluorochromes=Object('NovoCyte.ExpClass.Fluorochromes',
                    _list=models.list_of(([None] if null_first else []) + [metadata.fluorochrome(dye)], 'NovoCyte.ExpClass.Fluorochrome')),
                _refSpectras=refs, _controlType=events.enum('NovoCyte.ExpClass.CompSetupItem+ControlType_e', 2)))
            library_expected.append(dict(row_index=row_index, dye=dye, id=source_id,
                active=active, recipe=copy.deepcopy(value), stale_lasers=library_mode == 'stale-lasers',
                partial=partial, eligible=not null_first))
            if active:
                for suffix in ['-H', '-A']:
                    frozen_library[dye + suffix] = f'ncf-library-101-{row_index}-{dye}{suffix}'
            return value
        if library_mode:
            if library_mode == 'aggregate':
                library('Z', 3, active=True)
            elif library_mode == 'precedence':
                library('X', 2)
            elif library_mode == 'duplicate-id':
                x = library('X', 3)
                y = library('Y', 3)
                setup[0].fields['_selectedSpectralSourceIDForSelf'] = Primitive(8, 3)
                setup[2].fields['_selectedSpectralSourceIDForSelf'] = Primitive(8, 3)
                library_self = {7: ('X', x), 9: ('Y', y)}
            elif library_mode in ('qc-complete', 'qc-partial-first'):
                if library_mode == 'qc-partial-first':
                    library('Z', 4, active=True, partial=True)
                library('Z', 3, active=True)
            elif library_mode == 'duplicate-same-key':
                x = library('X', 3)
                library('X', 3, x=.75)
                setup[0].fields['_selectedSpectralSourceIDForSelf'] = Primitive(8, 3)
                library_self = {7: ('X', x)}
            elif library_mode == 'null-first-fluor':
                library('X', 3, x=.75, null_first=True)
                x = library('X', 3)
                setup[0].fields['_selectedSpectralSourceIDForSelf'] = Primitive(8, 3)
                library_self = {7: ('X', x)}
            elif library_mode == 'control-no-acquisition':
                library('X', 3)
                setup[0].fields['_selectedSpectralSourceIDForSelf'] = Primitive(8, 3)
                setup.append(controls.control_row(3, 0, 'X-H', 1,
                    _fluorochrome=metadata.fluorochrome('X'), _dyeParameter='X-H',
                    _useAsSource=Primitive(1, False), _useAsCompensationSource=Primitive(1, False)))
                # The serialized list was constructed before this appended
                # row, so author a new container with the correct active size.
                owner.fields['_compSetup'] = controls.setup(setup)
            else:
                x = library('X', 3)
                setup[0].fields['_selectedSpectralSourceIDForSelf'] = Primitive(8, 3)
                library_self = {7: ('X', x)}
            owner.fields['_spectralLibSetup'] = models.list_of(library_rows, 'NovoCyte.ExpClass.SpectralLibSetupItem')
            if library_mode in ('qc-complete', 'qc-partial-first'):
                library_qc = {pulse: {c + suffix: q for c, q in zip(['BL1', 'BL2', 'BL3'], coefs)}
                    for pulse, suffix, coefs in [('height', '-H', [2., 3., 4.]), ('area', '-A', [4., 3., 2.])]}
        path = out / (name + '.ncf')
        order = [9, 8, 7, 13] if shuffled else [7, 8, 9, 13]
        sources = events.create(path, [samples[sc] for sc in order])
        document = events.Writer().encode(Object('NovoCyte.ExpClass.ExpGraph', _rootSampleGroup=root))
        with sqlite3.connect(path) as db:
            db.execute('ALTER TABLE SampleConfig ADD COLUMN GroupID INTEGER')
            db.execute('UPDATE SampleConfig SET GroupID=CASE WHEN SC_ID=13 THEN 102 ELSE 101 END')
            db.execute('CREATE TABLE ExpDoc(FldOrder INTEGER,FldValue BLOB)')
            db.execute('INSERT INTO ExpDoc VALUES(0,?)', (document,))
            assert db.execute('PRAGMA integrity_check').fetchone() == ('ok',)
        entered = not blocked or mismatch
        # Identity ordinary matrices still acquire laser metadata before the
        # owner merge. Copying that new context marks the owner changed even
        # when every reference and spillover coefficient was already equal.
        # Explicit null local matrices in all-dyes mode bypass that transition.
        updated = [7, 8] if stale and local_ordinary_null else [7, 8, 9] if all_dyes and entered and unsupported is None else []
        case = dict(sha256=events.sha(path.read_bytes()), document_sha256=events.sha(document),
            status='snapshot_only' if unsupported else 'restored', unsupported=unsupported,
            all_dyes=all_dyes, manual_update=manual, entered_load_sync=entered, mode_mismatch=mismatch,
            laser_percent_only=laser_percent_only,
            later_setup_row=later_setup_row,
            libraries=library_expected, frozen_library_sources=frozen_library,
            expected_common_library_qc=library_qc,
            stable_owner_spectral=stale, local_ordinary_null=local_ordinary_null,
            expected_owned_sources={7: ['X-H', 'X-A'], 8: ['X-H', 'X-A'], 9: ['Y-H', 'Y-A']},
            controls_updated_on_load=updated, source_physical_order=order,
            source_sample_order=[8, 7, 9, 13] if shuffled else [7, 8, 9, 13],
            control_update_order=[sc for sc in ([8, 7, 9, 13] if shuffled else [7, 8, 9, 13]) if sc in updated],
            common_gains=common, acquisition_gains=gains, owner_group_id=101,
            unowned_dye='Z', non_subscriber_sc_id=13,
            owner_saved_recipe=baseline, owner_saved_residual=baseline_residual,
            owner_expected_recipe=assembled if entered else baseline,
            owner_expected_residual=assembled_residual if entered else baseline_residual, samples={})
        for source in sources:
            sc = source['sc_id']
            selected, residual = copy.deepcopy(applied[sc]), copy.deepcopy(accepted_residuals[sc])
            if sc in updated:
                selected, residual = copy.deepcopy(assembled), copy.deepcopy(assembled_residual)
                own_dye, alternative = ('X', 8) if sc == 7 else ('X', 7) if sc == 8 else ('Y', 9)
                replace_dye(selected, calibrated(local[alternative], gains[alternative], common), own_dye)
                replace_columns(residual, residuals[alternative], own_dye)
                if sc in library_self:
                    library_dye, library_recipe = library_self[sc]
                    replace_dye(selected, library_recipe, library_dye)
                    replace_columns(residual, identity(), library_dye)
                selected = calibrated(selected, common, gains[sc])
            pulses = {p: spectral.expected_pulse(selected[p], suffix, selected, source)
                for p, suffix in [('height', '-H'), ('area', '-A')]}
            case['samples'][sc] = dict(source=source, local_recipe=local[sc], local_residual=residuals[sc],
                saved_applied_recipe=applied[sc], saved_applied_residual=accepted_residuals[sc],
                expected_recipe=selected, expected_residual_matrix=residual,
                expected_spectral=pulses, expected_residual=groups.residual_oracle(pulses, source, NAMES, residual))
        if name in ('all-dyes-publish', 'manual-publication'):
            # A later explicit local edit to inactive source SC8 only changes
            # SC7, which selected it by Dye+ID. It must not replace owner X.
            edited = copy.deepcopy(case['samples'][7]['expected_recipe'])
            for pulse, third in [('height', .6), ('area', .65)]:
                edited[pulse]['dyes'][0]['values'][2] = third
            record = case['samples'][7]['source']
            pulses = {p: spectral.expected_pulse(edited[p], suffix, edited, record)
                for p, suffix in [('height', '-H'), ('area', '-A')]}
            case['post_edit'] = dict(source_sc_id=8, target_sc_id=7, height_x_third=.6, area_x_third=.65,
                expected_recipe=edited, expected_residual_matrix=case['samples'][7]['expected_residual_matrix'],
                expected_residual=groups.residual_oracle(pulses, record, NAMES, case['samples'][7]['expected_residual_matrix']))
        manifest['fixtures'][path.name] = case

    add('all-dyes-false', all_dyes=False)
    add('all-dyes-publish')
    add('manual-publication', manual=True)
    add('manual-update-guard', blocked=True)
    add('mode-mismatch-override', blocked=True, mismatch=True)
    add('source-order-calibration', shuffled=True)
    add('stable-owner-stale-control', stale=True)
    add('stable-owner-null-local-ordinary', stale=True, local_ordinary_null=True)
    add('stable-owner-load-defaults', stale=True, local_ordinary_null=True, owner_load_defaults=True)
    # Retain the historical archive name while advancing its expected status:
    # a valid dye library is now restored, with its owner columns frozen on load.
    add('unsupported-library', library_mode='aggregate')
    add('library-inactive-self', library_mode='self')
    add('library-control-id-precedence', library_mode='precedence')
    add('library-duplicate-id-per-dye', library_mode='duplicate-id')
    add('library-stale-laser-self', library_mode='stale-lasers')
    add('library-local-only', all_dyes=False, library_mode='self')
    add('library-qc-complete', library_mode='qc-complete')
    add('library-qc-partial-first', library_mode='qc-partial-first')
    add('library-duplicate-same-key-first', library_mode='duplicate-same-key')
    add('library-null-first-fluor-skipped', library_mode='null-first-fluor')
    add('unsupported-first-control-no-acquisition', library_mode='control-no-acquisition', unsupported='first-control-no-acquisition')
    add('unsupported-autofluorescence', unsupported='af')
    add('unsupported-missing-emission', unsupported='missing-emission')
    add('unsupported-missing-sample-order', unsupported='missing-sample-order')
    add('unsupported-comparison-metadata', unsupported='comparison-metadata')
    add('unsupported-dye-id-mismatch', unsupported='dye-id-mismatch')
    add('laser-percentage-metadata-only', laser_percent_only=True)
    add('first-setup-row-ownership', later_setup_row=True)
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True, allow_nan=False) + '\n')
    print(json.dumps(dict(fixtures=len(manifest['fixtures']), output=str(out))))


if __name__ == '__main__':
    main()
