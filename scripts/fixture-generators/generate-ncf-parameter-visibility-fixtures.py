#!/usr/bin/env python3
"""Independent saved AF parameter flags versus residual-mask discriminators.

Reuses independent NRBF/SQLite authors, never the product decoder or solver.
Does not rewrite the historical ncf-live-af fixture set.
"""
import copy
import importlib.util
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('af', ROOT / 'scripts/generate-ncf-live-af-fixtures.py')
af = importlib.util.module_from_spec(spec)
spec.loader.exec_module(af)
events, models, controls, metadata, groups = af.events, af.models, af.controls, af.metadata, af.groups
Object, Primitive = events.Object, events.Primitive


def generate(out):
    out.mkdir(parents=True, exist_ok=True)
    manifest = dict(origin='Independent synthetic SQLite/NRBF authoring; normal-equation spectral and inverse residual oracle',
        generator_sha256=events.sha(Path(__file__).read_bytes()),
        limitations=['Static saved-state evidence, no Windows runtime or instrument equivalence',
            'Bidirectional hidden receiver has a native missing final getter despite available raw unmix; it must not be represented as equivalent raw final output'], fixtures={})
    for name in ['saved-hidden-one-way', 'parameter-hidden-stale-mask', 'skip-only',
                 'missing-defaults', 'mixed-recipient-flags', 'saved-hidden-bidirectional',
                 'load-sync-parameter-hidden-stale-mask', 'load-sync-saved-hidden-one-way',
                 'load-sync-background-change', 'load-sync-skip-only', 'cross-family-residual']:
        value = af.recipe(False)
        names = ['X-H', 'Y-H', 'AF-H', 'X-A', 'Y-A', 'AF-A']
        spill = af.identity(6)
        spill[0][2] = .2
        spill[3][5] = .25
        if name == 'saved-hidden-bidirectional':
            spill[2][0] = .3
        if name == 'cross-family-residual':
            spill[4][2] = .17
        hidden = ['AF-H'] if 'saved-hidden' in name else []
        samples, parameter_maps = [], {}
        for sc, label, owned in [(7, 'X control', ['X']), (8, 'Y control', ['Y']),
                                 (9, af.AF_OWNER, ['AF']), (10, af.NEGATIVE_OWNER, []), (11, 'Alternate X', ['X'])]:
            sample, _ = af.wire_sample(sc, label, value, names, owned)
            graph = sample['graph']
            flags = {}
            for p in graph.fields['_dyeParameters'].fields['List`1+_items']:
                parameter = p.fields['_name']
                available, skip = True, False
                if parameter == 'AF-H':
                    available = not ('saved-hidden' in name or name.endswith('parameter-hidden-stale-mask') or name.endswith('background-change') or (name == 'mixed-recipient-flags' and sc == 7))
                    skip = name.endswith('skip-only') or (name == 'mixed-recipient-flags' and sc == 8)
                if name == 'missing-defaults':
                    p.fields.pop('_available', None)
                    p.fields.pop('_skip', None)
                else:
                    p.fields['_available'] = Primitive(1, available)
                    p.fields['_skip'] = Primitive(1, skip)
                flags[parameter] = dict(available=available, skip=skip)
            accepted = graph.fields['_compensation']
            if not name.startswith('load-sync-') or name == 'load-sync-background-change':
                # Native all-dyes SyncOrdinary returns for null local matrices;
                # identity matrices with null lasers gain acquired metadata and
                # would independently force accepted publication on load.
                accepted.fields['_controlCompMatrix'] = None
                accepted.fields['_controlAutoCalCompMatrix'] = None
            accepted.fields['_compMatrixForUnmixed'] = models.matrix(names, spill, hidden=hidden)[0]
            local = af.identity(6)
            if sc == 9:
                local[0][2], local[3][5] = .2, .25
                if name == 'cross-family-residual': local[4][2] = .17
            if sc == 7 and name == 'saved-hidden-bidirectional':
                local[2][0] = .3
            accepted.fields['_controlCompMatrixForUnmixed'] = models.matrix(names, local, hidden=hidden)[0]
            samples.append(sample)
            parameter_maps[str(sc)] = flags
        setup = [controls.control_row(1, 7, 'X-H', 1, _fluorochrome=metadata.fluorochrome('X'), _dyeParameter='X-H'),
                 controls.control_row(1, 8, 'Y-H', 2, _fluorochrome=metadata.fluorochrome('Y'), _dyeParameter='Y-H')]
        for sc in [9, 10]:
            setup.append(controls.control_row(1, sc, None, 0,
                _itemType=events.enum('NovoCyte.ExpClass.CompSetupItem+ItemType_e', 2),
                _useAsSource=Primitive(1, True)))
        setup.append(controls.control_row(2, 11, 'X-H', 1,
            _fluorochrome=metadata.fluorochrome('X'), _dyeParameter='X-H',
            _useAsSource=Primitive(1, False), _useAsCompensationSource=Primitive(1, False)))
        setup.append(controls.control_row(1, 0, 'AF-H', 3,
            _itemType=events.enum('NovoCyte.ExpClass.CompSetupItem+ItemType_e', 3),
            _fluorochrome=metadata.fluorochrome('AF', af=True, owner=af.AF_OWNER),
            _dyeParameter='AF-H', _posSampleID=Primitive(8, 9), _posGateName='All',
            _negSampleID=Primitive(8, 0), _negGateName=None))
        owner_value = copy.deepcopy(value)
        if not name.startswith('load-sync-') or name == 'load-sync-background-change':
            # Stable native owner order after selected AF remove/reinsert.
            # This prevents an unrelated load-sync from regenerating flags.
            for pulse in ['height', 'area']:
                owner_value[pulse]['dyes'].sort(key=lambda d: not d['af'])
        if name == 'load-sync-background-change':
            # Same background identity with a genuinely different saved value;
            # selected local background replacement must trigger publication.
            owner_value['height']['backgrounds'][0]['values'] = [9., 9., 9.]
        owner_comp = af.comp(owner_value, names)
        owner_comp.fields['_compMatrixForUnmixed'] = models.matrix(names, spill, hidden=hidden)[0]
        root, _, owner, _ = groups.tree(owner_comp)
        owner.fields.update(_controlType=events.enum('NovoCyte.ExpClass.Specimen+ControlType_e', 3),
            _flagControlSampleWithAllDyes=Primitive(1, True), _flagAreaControl=Primitive(1, True),
            _flagManualUpdateCompensationMode=Primitive(1, False),
            _flagUseBackgroundWhenSpectralUnmixNoAF=Primitive(1, True),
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
        case = dict(sha256=events.sha(path.read_bytes()), names=names, saved_residual=spill,
            saved_hidden_parameters=hidden, parameter_maps=parameter_maps,
            load_publication=name.startswith('load-sync-'),
            local_auxiliary_matrices='null' if not name.startswith('load-sync-') or name == 'load-sync-background-change' else 'identity_with_null_lasers',
            owner_background_changed=name == 'load-sync-background-change',
            missing_final_outputs=['AF-H'] if name.endswith('bidirectional') else [], samples={})
        active = [n for n in names if n not in hidden]
        active_spill = [[spill[names.index(r)][names.index(c)] for c in active] for r in active]
        for record in records:
            expected_value = copy.deepcopy(value)
            if record['sc_id'] == 11:
                for pulse, third in [('height', .4), ('area', .45)]:
                    next(d for d in expected_value[pulse]['dyes'] if d['name'] == 'X')['values'] = [1., 0., third]
            pulses = {pulse: af.spectral.expected_pulse(expected_value[pulse], suffix, expected_value, record)
                for pulse, suffix in [('height','-H'),('area','-A')]}
            sc = str(record['sc_id'])
            publishes = name.startswith('load-sync-') or record['sc_id'] == 11
            live_map = copy.deepcopy(parameter_maps[sc])
            live_hidden = list(hidden)
            if publishes:
                live_hidden = [n for n, flags in parameter_maps[sc].items() if not flags['available']]
                for flags in live_map.values(): flags['available'] = True
            live_spill = copy.deepcopy(spill)
            if record['sc_id'] == 11:
                # Inactive alternate's explicit own self-selection publishes
                # its identity X columns, removing the owner's X→AF cross term.
                for j, parameter in enumerate(names):
                    if parameter in ['X-H', 'X-A']:
                        for i in range(len(names)): live_spill[i][j] = float(i == j)
            live_execution = [[float(i == j) if names[i] in live_hidden or names[j] in live_hidden else live_spill[i][j]
                for j in range(len(names))] for i in range(len(names))]
            live_missing = ['AF-H'] if name.endswith('bidirectional') and 'AF-H' in live_hidden and record['sc_id'] != 11 else []
            live_residual = groups.residual_oracle(pulses, record, names, live_execution)
            live_residual['parameters'] = [n for n in names if n not in live_missing]
            for stream in live_residual['streams']:
                stream['columns'] = [c for c in stream['columns'] if c['name'] not in live_missing]
            case['samples'][sc] = dict(source=record,
                expected_live_residual=live_residual,
                expected_live_missing_final_outputs=live_missing,
                expected_parameter_order=names,
                expected_live_parameter_map=live_map,
                expected_live_hidden_parameters=live_hidden,
                expected_raw_unmix=groups.residual_oracle(pulses, record, names, af.identity(6)),
                expected_masked_residual=groups.residual_oracle(pulses, record, active, active_spill),
                expected_unmasked_residual=groups.residual_oracle(pulses, record, names, spill))
        if name == 'cross-family-residual':
            subset_value = copy.deepcopy(value)
            subset_value['height']['dyes'] = [d for d in subset_value['height']['dyes'] if d['name'] != 'Y']
            subset_names = ['X-H', 'AF-H', 'X-A', 'Y-A', 'AF-A']
            subset_spill = af.identity(5)
            subset_spill[0][1], subset_spill[2][4] = .2, .25
            for record in records:
                pulses = {pulse: af.spectral.expected_pulse(subset_value[pulse], suffix, subset_value, record)
                    for pulse, suffix in [('height','-H'),('area','-A')]}
                case['samples'][str(record['sc_id'])]['expected_subset_copy'] = groups.residual_oracle(
                    pulses, record, subset_names, subset_spill)
        manifest['fixtures'][path.name] = case
    (out/'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True, allow_nan=False)+'\n')
    (out/'README.md').write_text('''# Parameter visibility and residual masks

Independent synthetic acquired all-dyes AF archives. No vendor bytes or product
solver. Original ncf-live-af archives are unchanged. SC9 owns enabled AF, SC7 X,
SC8 Y, SC10 pure background. AF suppresses background in all cases. Matrix axes
are [receiver][source]. Six stable cases have explicit null local ordinary and
automatic matrices (native early return), avoiding auxiliary laser publication.
Three load-sync cases retain identity auxiliary matrices with null laser metadata;
acquired lasers trigger publication. The background-change case keeps null
auxiliaries and instead changes an actual saved background coefficient; reorder
of unchanged backgrounds alone must not trigger publication. Cross-family-residual
adds AF-H→Y-A=.17 with all flags visible for exact full-domain copy ordering tests. AF-H→X-H=.2 and AF-A→X-A=.25 discriminate masking.

Saved-hidden-one-way masks AF-H in the saved residual but retains its reference
and raw spectral result. Parameter-hidden-stale-mask changes Available only;
its empty saved mask must remain a separate authority until native validation.
Skip-only omits AF-H from individual grid/selector but not residual computation.
Missing-defaults omits both fields and expects Available=true, Skip=false.
Mixed-recipient-flags makes SC7 unavailable and SC8 skipped while other controls
stay visible. Bidirectional adds X-H→AF-H=.3: native raw AF exists, but its final
corrected getter has no vector after hidden-axis cropping. Do not silently claim
raw AF is an equivalent final output; represent final unavailability or explicitly
reject that unsupported profile. All expected arithmetic is independently authored.
''')
    print(json.dumps(dict(fixtures=len(manifest['fixtures']),output=str(out))))

if __name__ == '__main__':
    generate(ROOT/'fixtures/ncf-parameter-visibility')
