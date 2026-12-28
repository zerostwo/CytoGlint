#!/usr/bin/env python3
"""Author independent NCF compensation lifecycle snapshots and field oracles.

Only independent NRBF/SQLite writers and the stdlib matrix oracle are imported.
No vendor bytes, decoder, implementation or runtime is loaded. These archives
exercise saved fields, not native load-time adaptation or workflow transitions.
"""
import argparse
import copy
import importlib.util
import json
import sqlite3
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('groups', ROOT / 'scripts/generate-ncf-group-fixtures.py')
groups = importlib.util.module_from_spec(spec)
spec.loader.exec_module(groups)
spectral, models, events = groups.spectral, groups.models, groups.events
Object, Primitive, Writer = events.Object, events.Primitive, groups.Writer

FIELDS = {
    'ordinary': '_compMatrix',
    'residual': '_compMatrixForUnmixed',
    'references': '_refSpectras',
    'auto_calculated': '_autoCalCompMatrix',
    'control_ordinary': '_controlCompMatrix',
    'control_auto_calculated': '_controlAutoCalCompMatrix',
    'control_residual': '_controlCompMatrixForUnmixed',
    'control_references': '_controlRefSpectras',
    'manual_validate_parameters': '_needManualValidateDiffParas',
}
AUXILIARY = tuple(FIELDS)[3:]
NAMES = ['BL1-H', 'BL2-H']
DYES = ['FITC-H', 'PE-H']
FLAG_FIELDS = {
    'enable_link': '_enableLink', 'expired': '_expired', 'link_expired': '_linkExpired',
    'need_manual_update': '_needManualUpdate', 'need_manual_validate': '_needManualValidate',
    'need_manual_unmix': '_needManualUnmix', 'unmix_expired': '_unmixExpired',
    'sync_expired_from_specimen_to_control_sample': '_syncExpiredFromSpecimenToControlSample',
    'need_manual_sync_from_specimen_to_control_sample': '_needManualSyncFromSpecimenToControlSample',
    'need_manual_sync_from_sample_to_control_specimen': '_needManualSyncFromSampleToControlSpecimen',
}


def matrix_slot(names, amount):
    spillover = [[1., amount], [amount / 2., 1.]] if names else []
    wire, inverse = models.matrix(names, spillover)
    return wire, dict(status='ready' if names else 'empty', parameters=names,
        negative_inverse=inverse, spillover=spillover, disabled_parameters=[], hidden_parameters=[])


def references_slot(amount=None, empty=False):
    pulse = None if empty else spectral.pulse(['BL1', 'BL2'], [
        spectral.dye('FITC', [1., amount]), spectral.dye('PE', [amount / 2., 1.], 'BL2')])
    sample, recipe = spectral.make(height=pulse)
    wire = sample['graph'].fields['_compensation'].fields['_refSpectras']
    return wire, dict(status='empty' if empty else 'ready', recipe=recipe)


def full_state(seed=0):
    comp = models.compensation(identity=501 + seed, link=True)
    slots = {}
    for key, names, amount in [
        ('ordinary', NAMES, .10), ('residual', DYES, .12),
        ('auto_calculated', NAMES, .20), ('control_ordinary', NAMES, .30),
        ('control_auto_calculated', NAMES, .40), ('control_residual', DYES, .22),
    ]:
        wire, expected = matrix_slot(names, amount + seed * .01)
        comp.fields[FIELDS[key]], slots[key] = wire, expected
    for key, amount in [('references', .11), ('control_references', .33)]:
        comp.fields[FIELDS[key]], slots[key] = references_slot(amount + seed * .01)
    comp.fields[FIELDS['manual_validate_parameters']] = models.list_of(NAMES)
    slots['manual_validate_parameters'] = dict(status='ready', values=NAMES)
    flags = {key: key == 'enable_link' for key in FLAG_FIELDS}
    for key, field in FLAG_FIELDS.items():
        comp.fields[field] = Primitive(1, flags[key])
    return comp, dict(id=501 + seed, unmix_type=0, flags=flags, slots=slots)


def data(comp, sc=7, sd=91, legacy=0):
    result = models.sample(NAMES + ['Time'],
        [[10., 20., -3.], [4., -6., 8.], [.2, .4, .6]], comp, legacy=legacy)
    result.update(sc_id=sc, sd_id=sd, name='Independent saved-state sample ' + str(sc))
    return result


def saved_matrix_oracle(slot, record, *, only=False, mode=0, residual=False):
    """Direct negative-saved-matrix multiplication, independent of Rust readers."""
    status = slot['status']
    if status in ('missing', 'null', 'invalid'):
        return dict(status=status, streams=[])
    if (residual and (not only or mode not in (1, 2, 3))) or (not residual and (only or mode != 0)):
        return dict(status='not_applicable', streams=[])
    if status == 'empty':
        return dict(status='empty', streams=[])
    names = slot['parameters']
    prefix = 'Unmix-' if residual else ''
    required = [prefix + name for name in names]
    available = {c['name'] for c in record['streams'][0]['columns']}
    if not all(name in available for name in required):
        return dict(status='not_applicable', reason='Complete pre-residual input domain is absent', streams=[])
    operator = [[-value for value in row] for row in slot['negative_inverse']]
    result = dict(status='ready', parameters=names, operator=operator, input_prefix=prefix,
        output_names=[('Comp-Unmix-' if residual else 'Comp-') + name for name in names], streams=[])
    for stream in record['streams']:
        by_name = {c['name']: c for c in stream['columns']}
        inputs = [[struct.unpack('<f', bytes.fromhex(word))[0]
                   for word in by_name[name]['restored_f32_le_words']] for name in required]
        columns = []
        for name, row in zip(names, operator):
            values = [sum(coef * column[i] for coef, column in zip(row, inputs))
                      for i in range(stream['events'])]
            columns.append(dict(name=name, f64_values=values,
                f32_le_words=[struct.pack('<f', value).hex() for value in values]))
        result['streams'].append(dict(table=stream['table'], columns=columns))
    return result


def ordinary_oracles(expected, record, only):
    return {stage: saved_matrix_oracle(expected['slots'][slot], record,
                only=only, mode=expected['unmix_type']) for stage, slot in [
            ('auto-ordinary', 'auto_calculated'), ('control-ordinary', 'control_ordinary'),
            ('control-auto-ordinary', 'control_auto_calculated')]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ROOT / 'fixtures/ncf-state')
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    manifest = dict(schema='flowforge-independent-ncf-state-fixtures/1',
        origin='Independently authored SQLite/NRBF and stdlib Gauss-Jordan oracle',
        generator_sha256=events.sha(Path(__file__).read_bytes()),
        writer_dependencies={Path(m.__file__).name: events.sha(Path(m.__file__).read_bytes())
                             for m in (groups, spectral, models, events)},
        slot_fields=FIELDS, slot_statuses={
            'missing': 'Member absent from saved object; no default is inferred',
            'null': 'Member explicitly serialized as null',
            'empty': 'Successfully decoded object or list with no active values',
            'ready': 'Successfully decoded saved values, not a live synchronization claim',
            'invalid': 'Malformed field isolated from independently valid applied fields'},
        comparison=dict(absolute_tolerance=0.00002, relative_tolerance=0.000002),
        limitations=['Synthetic archive coverage does not establish vendor runtime equivalence',
            'Snapshots must remain distinct; automatic baseline or control-local state is not implicitly applied',
            'Same group IDs in distinct archives are unrelated source-local owners',
            'Manual pending flags are saved facts, not permission to auto-apply a proposal'], fixtures={})

    def add(name, sample, expected, *, legacy=None, root=None, owner_expected=None, reason=None, only=False):
        path = out / (name + '.ncf')
        records = events.create(path, [copy.deepcopy(sample)])
        doc_fields = {}
        if legacy:
            doc_fields['_compensations'] = Object('NovoCyte.ExpClass.Compensations', **{
                'Collection`1+items': models.list_of([legacy[0]], 'NovoCyte.ExpClass.Compensation')})
        if root:
            doc_fields['_rootSampleGroup'] = root
        doc = Writer().encode(Object('NovoCyte.ExpClass.ExpGraph', **doc_fields)) if doc_fields else None
        with sqlite3.connect(path) as db:
            if root:
                db.execute('ALTER TABLE SampleConfig ADD COLUMN GroupID INTEGER')
                db.execute('UPDATE SampleConfig SET GroupID=101')
            if doc:
                db.execute('CREATE TABLE ExpDoc(FldOrder INTEGER, FldValue BLOB)')
                db.execute('INSERT INTO ExpDoc VALUES(0,?)', (doc,))
            assert db.execute('PRAGMA integrity_check').fetchone() == ('ok',)
        blob = Writer().encode(sample['graph'])
        blob_name = name + '-sample-0.nrbf'
        (out / blob_name).write_bytes(blob)
        effective = copy.deepcopy(expected)
        effective['resolved_legacy_id'] = None
        if legacy:
            effective['slots']['ordinary'] = copy.deepcopy(legacy[1]['slots']['ordinary'])
            effective['resolved_legacy_id'] = legacy[1]['id']
        entry = dict(sha256=events.sha(path.read_bytes()), reason=reason, samples=records,
            graph_blobs=[dict(file=blob_name, sha256=events.sha(blob))],
            expected_samples=[dict(sc_id=sample['sc_id'], sd_id=sample['sd_id'],
                embedded=expected, after_legacy=effective)],
            expected_applied_ordinary=(dict(status='not_applicable', streams=[]) if only else
                models.expected(records[0], NAMES, effective['slots']['ordinary']['spillover'])),
            expected_saved_ordinary=ordinary_oracles(effective, records[0], only),
            expected_control_residual=saved_matrix_oracle(effective['slots']['control_residual'],
                records[0], only=only, mode=effective['unmix_type'], residual=True))
        entry['expected_applied_ordinary'].setdefault('status', 'ready')
        if doc:
            filename = name + '-expgraph.nrbf'
            (out / filename).write_bytes(doc)
            entry['exp_graph_blob'] = dict(file=filename, sha256=events.sha(doc))
        if legacy:
            entry['expected_legacy'] = [legacy[1]]
        if owner_expected:
            entry['expected_owners'] = owner_expected
            entry['source_group_id'] = 101
            entry['expected_owner_applied_ordinary'] = (dict(status='not_applicable', streams=[]) if only else
                models.expected(records[0], NAMES, owner_expected['101']['slots']['ordinary']['spillover']))
            entry['expected_owner_applied_ordinary'].setdefault('status', 'ready')
            entry['expected_owner_applied_by_id'] = {identity: saved_matrix_oracle(
                value['slots']['ordinary'], records[0], only=only, mode=value['unmix_type'])
                for identity, value in owner_expected.items()}
            entry['expected_owner_saved_ordinary'] = {identity: ordinary_oracles(value, records[0], only)
                for identity, value in owner_expected.items()}
            entry['expected_owner_control_residual'] = {identity: saved_matrix_oracle(
                value['slots']['control_residual'], records[0], only=only,
                mode=value['unmix_type'], residual=True) for identity, value in owner_expected.items()}
        manifest['fixtures'][path.name] = entry

    comp, expected = full_state()
    add('all-distinct', data(comp), expected,
        reason='Every saved matrix/reference slot is populated with a distinct independently authored value')
    for state in ('missing', 'null', 'empty'):
        comp, expected = full_state()
        for key in AUXILIARY:
            field = FIELDS[key]
            if state == 'missing':
                del comp.fields[field]
                expected['slots'][key] = dict(status=state)
            elif state == 'null':
                comp.fields[field] = None
                expected['slots'][key] = dict(status=state)
            elif key == 'manual_validate_parameters':
                comp.fields[field] = models.list_of([])
                expected['slots'][key] = dict(status=state, values=[])
            elif key == 'control_references':
                comp.fields[field], expected['slots'][key] = references_slot(empty=True)
            else:
                comp.fields[field], expected['slots'][key] = matrix_slot([], 0.)
        add('auxiliary-' + state, data(comp), expected)

    comp, expected = full_state()
    comp.fields[FIELDS['control_auto_calculated']].fields['_value'].dimensions = [1, 4]
    expected['slots']['control_auto_calculated'] = dict(status='invalid',
        reason='Two parameters with a rectangular 1x4 matrix; applied matrix remains valid')
    add('malformed-auxiliary-matrix', data(comp), expected)
    comp, expected = full_state()
    comp.fields[FIELDS['control_references']].fields['_heightRefSpectra'] = Object('Synthetic.NotRefSpectra')
    expected['slots']['control_references'] = dict(status='invalid',
        reason='Wrong class for control height references; applied references remain valid')
    add('malformed-control-references', data(comp), expected)
    for label, values in [('duplicate', ['BL1-H', 'BL1-H']),
            ('nonstring', ['BL1-H', Object('System.Int32', m_value=Primitive(8, 17))])]:
        comp, expected = full_state()
        comp.fields[FIELDS['manual_validate_parameters']] = models.list_of(values)
        expected['slots']['manual_validate_parameters'] = dict(status='invalid', reason=label)
        add('manual-parameters-' + label, data(comp), expected)

    comp, expected = full_state()
    for key, field in FLAG_FIELDS.items():
        comp.fields[field] = Primitive(1, True)
        expected['flags'][key] = True
    add('manual-pending-flags', data(comp), expected,
        reason='All expired/manual sync flags retained without applying auto/control snapshots')

    comp, expected = full_state()
    legacy, legacy_expected = full_state(9)
    legacy.fields['_id'] = Primitive(8, 42)
    legacy_expected['id'] = 42
    add('legacy-applied-only', data(comp, legacy=42), expected, legacy=(legacy, legacy_expected),
        reason='Legacy ID replaces applied ordinary only; every auxiliary/residual/reference/manual slot stays local')

    for label, seed in [('a', 3), ('b', 7)]:
        comp, expected = full_state()
        owner, owner_expected = full_state(seed)
        other, other_expected = full_state(seed + 1)
        root, _, _, _ = groups.tree(owner, other)
        add('owner-source-' + label, data(comp), expected, root=root,
            owner_expected={'101': owner_expected, '102': other_expected},
            reason='Sample-local, control owner and regular owner snapshots differ; IDs repeat across independent sources')

    for label, prefix in [('pre-unmixed', 'Unmix-'), ('already-final', 'Comp-Unmix-')]:
        comp, expected = full_state()
        owner, owner_expected = full_state(5)
        other, other_expected = full_state(7)
        for wire, oracle in [(comp, expected), (owner, owner_expected), (other, other_expected)]:
            wire.fields['_unmixType'] = events.enum('NovoCyte.ExpClass.Compensation+UnmixTypee', 2)
            oracle['unmix_type'] = 2
        names = [prefix + name for name in DYES] + ['Time']
        sample = models.sample(names, [[10., 20., -3.], [4., -6., 8.], [.2, .4, .6]], comp, only=names)
        root, _, _, _ = groups.tree(owner, other)
        add('control-residual-' + label, sample, expected, root=root, only=True,
            owner_expected={'101': owner_expected, '102': other_expected},
            reason='Control-local residual is explicit over Unmix columns; already-final Comp-Unmix columns must reject a second application')
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2, allow_nan=False) + '\n')
    print(json.dumps(dict(output=str(out.resolve()), fixtures=len(manifest['fixtures']))))


if __name__ == '__main__':
    main()
