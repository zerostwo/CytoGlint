#!/usr/bin/env python3
"""Author source-scoped NCF control setup fixtures without vendor execution.

These small SQLite/NRBF archives are independent parser inputs, not complete
vendor-loadable projects. Expected associations are derived from authored SC_ID,
GroupID and row fields, never from the Rust decoder under test.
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
    'groups', ROOT / 'scripts/generate-ncf-group-fixtures.py')
groups = importlib.util.module_from_spec(spec)
spec.loader.exec_module(groups)
events, models = groups.events, groups.models
Object, Primitive, Writer = groups.Object, groups.Primitive, groups.Writer
MISSING = object()


def control_row(identity, sample_id, parameter, channel, **overrides):
    """Construct a serialized row; override keys are exact stored field names."""
    fields = dict(
        _id=Primitive(8, identity),
        _selectedSpectralSourceIDForSelf=Primitive(8, identity),
        _selectedCompensationSourceIDForSelf=Primitive(8, identity),
        _controlType=events.enum('NovoCyte.ExpClass.CompSetupItem+ControlType_e', 2),
        _itemType=events.enum('NovoCyte.ExpClass.CompSetupItem+ItemType_e', 1),
        _useAsSource=Primitive(1, True),
        _useAsCompensationSource=Primitive(1, True),
        _fluorochrome=None, _dyeParameter=None, _dyeDisplayName=None,
        _parameter=parameter,
        _fLChannelID=events.enum('NovoCyte.ExpClass.FLChannelID', channel),
        _sampleID=Primitive(8, sample_id),
        _negSampleID=Primitive(8, 0), _posSampleID=Primitive(8, 0),
        _negGateName=None, _posGateName=None,
        _flagManualCal=Primitive(1, False),
        _posNegGateForOneChannel=None, _posNegGateForMutiChannel=None,
        _backupActiveUnstains_ForSpectralUnmix=None)
    fields.update(overrides)
    return Object('NovoCyte.ExpClass.CompSetupItem', **fields)


def setup(rows):
    """Actual List<CompSetupItem> shape with deliberately invalid spare capacity."""
    return models.list_of(rows, 'NovoCyte.ExpClass.CompSetupItem')


def ordinary_rows():
    return [
        control_row(11, 7, 'BL1-H', 1, _flagManualCal=Primitive(1, True)),
        control_row(12, 8, 'BL2-H', 2),
        control_row(13, 9, None, 0,
                    _itemType=events.enum('NovoCyte.ExpClass.CompSetupItem+ItemType_e', 2))]


def stored(value):
    if isinstance(value, Primitive):
        return value.value
    if isinstance(value, Object):
        if set(value.fields) == {'value__'}:
            return stored(value.fields['value__'])
        return {key: stored(item) for key, item in value.fields.items()}
    if isinstance(value, list):
        return [stored(item) for item in value]
    return value


def add_fixture(out, manifest, name, rows, *, samples=None, memberships=None,
                setup_value=MISSING, include_setup=True, status='ready',
                reason=None, control_type=1, label='Synthetic controls'):
    """Write one source document and independent row/stream identity oracle."""
    samples = copy.deepcopy(samples if samples is not None else [
        groups.base_sample(7, 91), groups.base_sample(8, 92),
        groups.base_sample(9, 93), groups.base_sample(10, 94)])
    # Actual serialized enum ownership is ExpClass. Keep the older helper and
    # its historical fixtures unchanged; enrich only these new sample graphs.
    for sample in samples:
        parameters = sample['graph'].fields['_parameters'].fields['List`1+_items']
        for parameter in parameters:
            if isinstance(parameter, Object):
                channel = {'BL1-H': 1, 'BL2-H': 2}.get(parameter.fields['_name'], 0)
                parameter.fields['_flChannelID'] = events.enum(
                    'NovoCyte.ExpClass.FLChannelID', channel)
    memberships = memberships or [101, 101, 101, 102]
    matrix, _ = models.matrix(['BL1-H', 'BL2-H'], [[1., .25], [.125, 1.]])
    root, _, owner, _ = groups.tree(models.compensation(matrix, identity=501))
    owner.fields['SampleGroup+_name'] = label
    owner.fields['_controlType'] = events.enum(
        'NovoCyte.ExpClass.Specimen+ControlType_e', control_type)
    if include_setup:
        owner.fields['_compSetup'] = setup(rows) if setup_value is MISSING else setup_value
    blob = Writer().encode(Object('NovoCyte.ExpClass.ExpGraph', _rootSampleGroup=root))
    path = out / (name + '.ncf')
    records = events.create(path, samples)
    with sqlite3.connect(path) as db:
        db.execute('DELETE FROM SampleConfig WHERE rowid NOT IN '
                   '(SELECT min(rowid) FROM SampleConfig GROUP BY SC_ID)')
        db.execute('ALTER TABLE SampleConfig ADD COLUMN GroupID INTEGER')
        for sample, group_id in zip(samples, memberships):
            db.execute('UPDATE SampleConfig SET GroupID=? WHERE SC_ID=?',
                       (group_id, sample['sc_id']))
        db.execute('CREATE TABLE ExpDoc(FldOrder INTEGER, FldValue BLOB)')
        db.execute('INSERT INTO ExpDoc VALUES(0,?)', (blob,))
        assert db.execute('PRAGMA integrity_check').fetchone() == ('ok',)
    sources = []
    for record, group_id in zip(records, memberships):
        sources.append(dict(sc_id=record['sc_id'], sd_id=record['sd_id'],
            group_id=group_id, streams=[dict(table=stream['table'], events=stream['events'])
                                       for stream in record['streams']]))

    expected_rows = []
    row_objects = {}
    for row_index, row in enumerate(rows):
        if not isinstance(row, Object):
            continue
        fields = stored(row)
        associations = {}
        for role, key in [('sample', '_sampleID'), ('negative', '_negSampleID'),
                          ('positive', '_posSampleID')]:
            value = fields.get(key)
            matches = [item for item in sources if item['sc_id'] == value]
            associations[role] = dict(sc_id=value,
                state='none' if value == 0 else 'missing' if not matches else
                    'same_specimen' if all(item['group_id'] == 101 for item in matches)
                    else 'different_specimen', acquisitions=matches)
        expected = dict(row_index=row_index, stored_fields=fields, associations=associations)
        if id(row) in row_objects:
            expected['object_reference_to_row_index'] = row_objects[id(row)]
        else:
            row_objects[id(row)] = row_index
        expected_rows.append(expected)
    blob_name = name + '-expgraph.nrbf'
    (out / blob_name).write_bytes(blob)
    manifest['fixtures'][path.name] = dict(sha256=events.sha(path.read_bytes()),
        source_document_label=label,
        exp_graph_blob=dict(file=blob_name, sha256=events.sha(blob)),
        expected_control_setup=dict(group_id=101, specimen_id=9001, status=status,
                                    reason=reason, rows=expected_rows),
        sources=sources)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ROOT / 'fixtures/ncf-control-setup')
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    manifest = dict(
        origin='Independently authored SQLite/NRBF; explicit stored-field and SC_ID association oracles',
        generator_sha256=events.sha(Path(__file__).read_bytes()),
        writer_dependencies={Path(module.__file__).name: events.sha(Path(module.__file__).read_bytes())
                             for module in (groups, groups.spectral, models, events)},
        limitations=[
            'Synthetic archives are not evidence of vendor runtime equivalence or real acquisition compatibility',
            'Sample references select SampleConfig.SC_ID, not SampleData.SD_ID or display names',
            'SC_ID, setup row ID and GroupID have meaning only inside their original source document',
            'Row IDs are stored source selectors, not unique list keys; row positions and repeated object references are preserved',
            'Each acquisition retains separate normal and filtered streams; a row does not choose one',
            'Stored selected-source IDs and flags are preserved facts, not proof of a restored live model',
            'List spare capacity is deliberately invalid and must not be interpreted as active rows'],
        fixtures={})

    def add(name, rows=None, **kwargs):
        add_fixture(out, manifest, name, ordinary_rows() if rows is None else rows, **kwargs)

    add('ordinary-valid')
    add('ordinary-multi-acquisition', samples=[groups.base_sample(7, 91),
        groups.base_sample(7, 95), groups.base_sample(8, 92), groups.base_sample(9, 93),
        groups.base_sample(10, 94)], memberships=[101, 101, 101, 101, 102])
    add('missing-setup', [], include_setup=False, status='absent')
    add('null-setup', [], setup_value=None, status='absent')
    add('empty-setup', [])
    add('malformed-list-type', [], setup_value='not-a-list', status='invalid', reason='setup is not a list')
    invalid = setup(ordinary_rows())
    invalid.fields['_size'] = Primitive(8, 100)
    add('malformed-list-size', [], setup_value=invalid, status='invalid', reason='active size exceeds capacity')
    add('malformed-row-type', ['not-a-row'], status='invalid', reason='active row is not CompSetupItem')
    add('null-active-row', [None], status='invalid', reason='active row is null')
    rows = ordinary_rows()
    rows[0].fields['_sampleID'] = '7'
    add('malformed-row-field', rows, status='invalid', reason='sample ID has string type')
    rows = ordinary_rows()
    rows[1].fields['_id'] = Primitive(8, 11)
    add('duplicate-row-id', rows, reason='two active rows legitimately retain ID 11')
    rows = ordinary_rows()
    for row in rows:
        for key in ('_id', '_selectedSpectralSourceIDForSelf', '_selectedCompensationSourceIDForSelf'):
            row.fields[key] = Primitive(8, 0)
    add('ordinary-default-row-ids', rows,
        reason='ordinary rows can retain repeated zero IDs and zero source selectors')
    rows = ordinary_rows()
    add('repeated-object-row', [rows[0], rows[0], rows[1], rows[2]],
        reason='active list position 1 references the same serialized row object as position 0')
    rows = ordinary_rows()
    rows[0].fields['_sampleID'] = Primitive(8, 999)
    add('dangling-sample', rows, reason='row 11 references absent SampleConfig.SC_ID 999')
    rows = ordinary_rows()
    rows[0].fields['_sampleID'] = Primitive(8, 10)
    add('wrong-specimen', rows, reason='row 11 references SC_ID 10 in GroupID 102')
    add('source-a', label='Independent document A')
    rows = ordinary_rows()
    rows[0].fields['_parameter'] = 'BL2-H'
    rows[0].fields['_fLChannelID'] = events.enum('NovoCyte.ExpClass.FLChannelID', 2)
    rows[1].fields['_parameter'] = 'BL1-H'
    rows[1].fields['_fLChannelID'] = events.enum('NovoCyte.ExpClass.FLChannelID', 1)
    add('source-b', rows, label='Independent document B')
    rows = [control_row(31, 7, 'BL1-H', 1,
        _dyeParameter='Synthetic-X-H', _dyeDisplayName='Synthetic X',
        _posSampleID=Primitive(8, 8), _negSampleID=Primitive(8, 9),
        _posGateName='Synthetic positive', _negGateName='Synthetic negative',
        _selectedSpectralSourceIDForSelf=Primitive(8, 41),
        _selectedCompensationSourceIDForSelf=Primitive(8, 51),
        _useAsSource=Primitive(1, True), _useAsCompensationSource=Primitive(1, False),
        _flagManualCal=Primitive(1, True))]
    add('spectral-distinct', rows, control_type=3)
    manifest['cross_source_expectation'] = dict(files=['source-a.ncf', 'source-b.ncf'],
        shared_numeric_ids=dict(row_ids=[11, 12, 13], sc_ids=[7, 8, 9, 10],
                                group_ids=[0, 10, 101, 102]),
        requirement='Associations remain inside each source; document B reverses donor channels deliberately')
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n')
    print(json.dumps(dict(fixtures=len(manifest['fixtures']), output=str(out)), sort_keys=True))


if __name__ == '__main__':
    main()
