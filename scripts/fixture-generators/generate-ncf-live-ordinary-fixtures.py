#!/usr/bin/env python3
"""Independent ordinary live-import NCF inputs and explicit numeric oracles.

No vendor execution, copied vendor bytes, or FlowForge decoder is used. These
minimal archives model saved fields, not complete vendor-loadable projects.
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
spec = importlib.util.spec_from_file_location(
    'controls', ROOT / 'scripts/generate-ncf-control-setup-fixtures.py')
controls = importlib.util.module_from_spec(spec)
spec.loader.exec_module(controls)
groups, models, events = controls.groups, controls.models, controls.events
Object, Primitive, Writer = controls.Object, controls.Primitive, controls.Writer
NAMES = ['BL1-H', 'BL2-H', 'BL3-H']
OWNER = [[1., 0., .2], [0., 1., .1], [0., 0., 1.]]
DONOR1_APPLIED = [[1., 0., 0.], [.25, 1., 0.], [.125, 0., 1.]]
DONOR1_AUTO = [[1., 0., 0.], [.5, 1., 0.], [.25, 0., 1.]]
DONOR2_APPLIED = [[1., .375, 0.], [0., 1., 0.], [0., .25, 1.]]
DONOR2_AUTO = [[1., .125, 0.], [0., 1., 0.], [0., .5, 1.]]
RECIPIENT_APPLIED = [[1., .0625, 0.], [0., 1., 0.], [0., 0., 1.]]
RECIPIENT_AUTO = [[1., .03125, 0.], [0., 1., .0625], [0., 0., 1.]]
# Deliberately authored independently of the splice implementation under test.
PUBLISHED = [[1., .375, .2], [.25, 1., .1], [.125, .25, 1.]]
PUBLISHED_AUTO = [[1., .125, .2], [.5, 1., .1], [.25, .5, 1.]]


def compensation(applied, auto, identity, *, expired=False, link=True):
    applied_matrix, _ = models.matrix(NAMES, applied)
    auto_matrix, _ = models.matrix(NAMES, auto)
    result = models.compensation(applied_matrix, identity=identity, link=link)
    result.fields['_autoCalCompMatrix'] = auto_matrix
    result.fields['_expired'] = Primitive(1, False)
    result.fields['_linkExpired'] = Primitive(1, expired)
    return result


def sample(sc_id, sd_id, applied, auto, *, expired=False, name=None):
    graph = events.graph(NAMES + ['Time'], floating=True, a10=False)
    graph.fields['_assayType'] = events.enum('NovoCyte.ExpClass.AnalysisType', 0)
    graph.fields['_flChannelConfig'] = Object('NovoCyte.ExpClass.FLChannelConfig',
        Null=Primitive(1, False), _isDyeSourceType=Primitive(1, False),
        _list=models.list_of([], 'NovoCyte.ExpClass.FLChannel'))
    for parameter in graph.fields['_parameters'].fields['List`1+_items']:
        if isinstance(parameter, Object):
            parameter.fields['_flChannelID'] = events.enum('NovoCyte.ExpClass.FLChannelID',
                {'BL1-H': 1, 'BL2-H': 2, 'BL3-H': 3}.get(parameter.fields['_name'], 0))
    graph.fields['_compensation'] = compensation(applied, auto, 1000 + sc_id, expired=expired)
    # The time channel is intentionally left to the event-format scale oracle.
    result = events.sample(sc_id, sd_id, NAMES + ['Time'],
        [[20., -8., 0.], [10., -4., 2.], [30., 6., -3.], [.2, .4, .6]],
        [1, 2], kind='f32', graph_value=graph, a10=False,
        label=name or 'Synthetic live sample ' + str(sc_id))
    result['expected_applied'] = applied
    result['expected_auto'] = auto
    return result


def ordinary_row(sc_id, channel, *, general, manual=False, negative=False):
    parameter = ('Universal Negative' if negative else NAMES[channel - 1]) if general else None
    return controls.control_row(0, sc_id, parameter, 0 if general or negative else channel,
        _flagManualCal=Primitive(1, manual),
        _itemType=events.enum('NovoCyte.ExpClass.CompSetupItem+ItemType_e', 0),
        _controlType=events.enum('NovoCyte.ExpClass.CompSetupItem+ControlType_e', 0),
        _selectedSpectralSourceIDForSelf=Primitive(8, 0),
        _selectedCompensationSourceIDForSelf=Primitive(8, 0),
        _useAsSource=Primitive(1, False), _useAsCompensationSource=Primitive(1, False))


def fixture(*, general=True, negative=True, stable_owner=True, link_expired=False):
    saved_owner = PUBLISHED if stable_owner else OWNER
    saved_owner_auto = PUBLISHED_AUTO if stable_owner else OWNER
    root, folder, owner, regular = groups.tree(compensation(saved_owner, saved_owner_auto, 501))
    owner.fields['_compensation'].fields['_linkExpired'] = Primitive(1, link_expired)
    owner.fields['_controlType'] = events.enum('NovoCyte.ExpClass.Specimen+ControlType_e', 2 if general else 1)
    owner.fields['_flagManualUpdateCompensationMode'] = Primitive(1, False)
    regular.fields['_flagManualUpdateCompensationMode'] = Primitive(1, False)
    rows = [ordinary_row(7, 1, general=general, manual=True),
            ordinary_row(8, 2, general=general)]
    samples = [sample(7, 91, DONOR1_APPLIED, DONOR1_AUTO, name='Synthetic manual donor'),
               sample(8, 92, DONOR2_APPLIED, DONOR2_AUTO, name='Synthetic auto donor')]
    memberships = [101, 101]
    if negative:
        rows.append(ordinary_row(9, 0, general=general, negative=True))
        samples.append(sample(9, 93, OWNER, OWNER,
                              name='Synthetic universal negative' if general else 'Unstained'))
        memberships.append(101)
    samples.extend([sample(10, 94, RECIPIENT_APPLIED, RECIPIENT_AUTO,
                           name='Synthetic current recipient'),
                    sample(11, 95, RECIPIENT_APPLIED, RECIPIENT_AUTO, expired=True,
                           name='Synthetic expired recipient')])
    memberships.extend([102, 102])
    owner.fields['_compSetup'] = controls.setup(rows)
    return dict(root=root, folder=folder, owner=owner, regular=regular,
                rows=rows, samples=samples, memberships=memberships,
                saved_owner=saved_owner, saved_owner_auto=saved_owner_auto,
                owner_changed=not stable_owner, owner_link_expired=link_expired,
                expected_control_type=2 if general else 1)


def write_fixture(out, manifest, name, data, *, expectation='eligible', reason=None,
                  excluded_samples=None, nested_owner=None):
    path = out / (name + '.ncf')
    records = events.create(path, data['samples'])
    blob = Writer().encode(Object('NovoCyte.ExpClass.ExpGraph', _rootSampleGroup=data['root']))
    with sqlite3.connect(path) as db:
        db.execute('DELETE FROM SampleConfig WHERE rowid NOT IN '
                   '(SELECT min(rowid) FROM SampleConfig GROUP BY SC_ID)')
        db.execute('ALTER TABLE SampleConfig ADD COLUMN GroupID INTEGER')
        for source, membership in zip(data['samples'], data['memberships']):
            db.execute('UPDATE SampleConfig SET GroupID=? WHERE SC_ID=?', (membership, source['sc_id']))
        for source in data.get('unacquired_samples', []):
            graph = Writer().encode(source['graph'])
            db.execute('INSERT INTO SampleConfig VALUES(?,?,?,?,?,?,?)',
                       (source['sc_id'], 1, 'B01', source['name'], 'WRONG-FALLBACK', graph, 101))
        if not data.get('omit_expgraph', False):
            db.execute('CREATE TABLE ExpDoc(FldOrder INTEGER, FldValue BLOB)')
            db.execute('INSERT INTO ExpDoc VALUES(0,?)', (blob,))
        assert db.execute('PRAGMA integrity_check').fetchone() == ('ok',)
    sample_expected = []
    for source, record, group_id in zip(data['samples'], records, data['memberships']):
        comp = source['graph'].fields['_compensation'].fields
        link_expired = comp['_linkExpired'].value
        refresh_recipient = (source['sc_id'] in (10, 11)
            and source['sc_id'] not in (excluded_samples or [])
            and expectation == 'eligible'
            and (link_expired or data['owner_changed'] or data['owner_link_expired']))
        initial = PUBLISHED if refresh_recipient else source['expected_applied']
        sample_expected.append(dict(sc_id=source['sc_id'], sd_id=source['sd_id'], group_id=group_id,
            saved_expired=comp['_expired'].value, saved_link_expired=link_expired,
            saved_applied=source['expected_applied'],
            saved_auto=source['expected_auto'],
            initial_recipient=initial if source['sc_id'] in (10, 11) else None,
            applied_calculation=models.expected(record, NAMES, source['expected_applied']),
            auto_calculation=models.expected(record, NAMES, source['expected_auto']),
            published_calculation=models.expected(record, NAMES, PUBLISHED),
            published_auto_calculation=models.expected(record, NAMES, PUBLISHED_AUTO),
            source=record))
    blob_name = name + '-expgraph.nrbf'
    if data.get('omit_expgraph', False):
        (out / blob_name).unlink(missing_ok=True)
    else:
        (out / blob_name).write_bytes(blob)
    manifest['fixtures'][path.name] = dict(sha256=events.sha(path.read_bytes()),
        exp_graph_blob=None if data.get('omit_expgraph', False) else
            dict(file=blob_name, sha256=events.sha(blob)),
        expected=dict(status=expectation, reason=reason, owner_group_id=101,
            control_type=data['expected_control_type'], owner_seed=data['saved_owner'],
            owner_auto_seed=data['saved_owner_auto'], owner_changed=data['owner_changed'],
            owner_link_expired=data['owner_link_expired'], published=PUBLISHED, published_auto=PUBLISHED_AUTO,
            owned_columns=[dict(sc_id=7, column='BL1-H', flag_manual_cal=True,
                                applied_matrix='saved_applied', auto_matrix='saved_auto'),
                           dict(sc_id=8, column='BL2-H', flag_manual_cal=False,
                                applied_matrix='saved_applied', auto_matrix='saved_auto')],
            unowned_columns=['BL3-H'], excluded_samples=excluded_samples or [], nested_owner=nested_owner,
            unacquired_sc_ids=[source['sc_id'] for source in data.get('unacquired_samples', [])],
            rows=[dict(row_index=i, stored_fields=controls.stored(row)) for i, row in enumerate(data['rows'])],
            samples=sample_expected))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ROOT / 'fixtures/ncf-live-ordinary')
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    manifest = dict(origin='Independent SQLite/NRBF authored fields and stdlib numeric oracles',
        generator_sha256=events.sha(Path(__file__).read_bytes()),
        writer_dependencies={Path(module.__file__).name: events.sha(Path(module.__file__).read_bytes())
                             for module in (controls, groups, groups.spectral, models, events)},
        comparison=dict(absolute_tolerance=0.00002, relative_tolerance=0.000002),
        limitations=['Not a vendor runtime equivalence or load-time migration validation',
            'Primary samples contain one acquisition and only normal streams',
            'Known matrices are authored inputs; calibration gates and event-derived automatic fitting are not modeled',
            'Expected published matrix is handwritten; numerical inverses use independent Python Gauss-Jordan elimination',
            'Rejected cases retain raw saved matrices and original events'], fixtures={})
    write_fixture(out, manifest, 'general-controls', fixture())
    write_fixture(out, manifest, 'native-controls', fixture(general=False))
    write_fixture(out, manifest, 'without-negative', fixture(negative=False))
    write_fixture(out, manifest, 'changed-owner', fixture(stable_owner=False))
    write_fixture(out, manifest, 'owner-link-expired', fixture(link_expired=True))
    for flag in ['_needManualUpdate', '_needManualValidate', '_needManualUnmix']:
        data = fixture()
        data['samples'][0]['graph'].fields['_compensation'].fields[flag] = Primitive(1, True)
        ordinary_blocker = flag in ('_needManualUpdate', '_needManualValidate')
        write_fixture(out, manifest, 'stale-' + flag[1:], data,
                      expectation='reject' if ordinary_blocker else 'eligible',
                      reason='donor SC_ID 7 has ' + flag +
                          (' which blocks ordinary load' if ordinary_blocker else
                           ' alone, which does not block ordinary load'))
    data = fixture()
    repeated = copy.deepcopy(data['samples'][0])
    repeated['sd_id'] = 96
    data['samples'].append(repeated)
    data['memberships'].append(101)
    write_fixture(out, manifest, 'ambiguous-acquisition', data, expectation='reject',
                  reason='donor SC_ID 7 has two normal acquisitions SD_ID 91 and 96')
    data = fixture()
    data['rows'].append(ordinary_row(99, 3, general=True))
    # Rebuild the List active count after extending the independent row oracle.
    data['owner'].fields['_compSetup'] = controls.setup(data['rows'])
    data['unacquired_samples'] = [sample(99, 199, OWNER, OWNER, name='Synthetic unacquired donor')]
    write_fixture(out, manifest, 'unacquired-roster-member', data, expectation='reject',
                  reason='assigned donor SC_ID 99 has a SampleConfig but no acquired stream')
    data = fixture()
    next(s['graph'] for s in data['samples'] if s['sc_id'] == 10).fields.pop('_flChannelConfig')
    write_fixture(out, manifest, 'missing-recipient-channel-config', data, excluded_samples=[10],
                  reason='recipient SC_ID 10 has unknown whole FLChannelConfig, not proven native eligibility')
    data = fixture()
    data['rows'][1].fields['_parameter'] = 'BL1-H'
    write_fixture(out, manifest, 'overlapping-donor-columns', data, expectation='reject',
                  reason='two distinct donors both own BL1-H; do not choose a winner from iteration order')
    data = fixture()
    data['omit_expgraph'] = True
    write_fixture(out, manifest, 'missing-expgraph', data, expectation='import_error',
                  reason='live restoration has no saved hierarchy; fail without leaving destination')
    for label, assay, third_party in [('forbidden-hla', 1, False), ('forbidden-novoplex', 4, False),
                                      ('third-party-recipient', 0, True)]:
        data = fixture()
        graph = next(s['graph'] for s in data['samples'] if s['sc_id'] == 10)
        graph.fields['_assayType'] = events.enum('NovoCyte.ExpClass.AnalysisType', assay)
        graph.fields['_flChannelConfig'].fields['Null'] = Primitive(1, third_party)
        write_fixture(out, manifest, label, data, excluded_samples=[10],
                      reason='recipient SC_ID 10 cannot link ordinary compensation')
    data = fixture()
    nested = groups.group(20, 'Synthetic nested folder', data['folder'])
    nested_owner = groups.group(201, 'Synthetic nested owner', nested, specimen=9201, control=1,
                               comp=compensation(RECIPIENT_AUTO, RECIPIENT_AUTO, 601))
    nested_regular = groups.group(202, 'Synthetic nested regular', nested, specimen=9202,
                                 comp=compensation(RECIPIENT_AUTO, RECIPIENT_AUTO, 602))
    groups.children(nested, [nested_owner, nested_regular])
    groups.children(data['folder'], [data['owner'], data['regular'], nested])
    data['samples'].append(sample(12, 96, RECIPIENT_APPLIED, RECIPIENT_AUTO))
    data['memberships'].append(202)
    write_fixture(out, manifest, 'nested-owner', data, excluded_samples=[12],
                  reason='SC_ID 12 resolves nearer owner 201 rather than selected owner 101',
                  nested_owner=dict(sample_sc_id=12, group_id=202, selected_owner_group_id=201))
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n')
    print(json.dumps(dict(fixtures=len(manifest['fixtures']), output=str(out)), sort_keys=True))


if __name__ == '__main__':
    main()
