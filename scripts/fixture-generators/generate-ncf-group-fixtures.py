#!/usr/bin/env python3
"""Independent NCF specimen/group archives and explicit saved-owner oracles.

Only the independent SQLite/NRBF fixture writers and stdlib numeric oracle are
loaded. No vendor runtime or FlowForge decoder is used. These are not complete
vendor-loadable NCF projects and do not model native load-time synchronization.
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
spec = importlib.util.spec_from_file_location('spectral', ROOT / 'scripts/generate-ncf-spectral-fixtures.py')
spectral = importlib.util.module_from_spec(spec)
spec.loader.exec_module(spectral)
models, events = spectral.models, spectral.events
Object, Primitive = events.Object, events.Primitive


class Writer(spectral.Writer):
    """Extend the independent writer with actual shared/cyclic object references."""
    def __init__(self):
        super().__init__()
        self.objects = {}

    def node(self, value):
        if isinstance(value, (Object, list)):
            key = id(value)
            if key in self.objects:
                self.data.append(9)  # MemberReference
                self.i32(self.objects[key])
                return
            self.objects[key] = self.serial + 1
        super().node(value)


events.Writer = Writer


def collection(children):
    return Object('NovoCyte.ExpClass.SampleGroups', **{'Collection`1+items':
        models.list_of(children, 'NovoCyte.ExpClass.SampleGroup')})


def group(identity, name, parent=None, *, specimen=None, control=0, comp=None):
    prefix = '' if specimen is None else 'SampleGroup+'
    fields = {prefix + '_id': Primitive(8, identity), prefix + '_name': name,
              prefix + '_parent': parent, prefix + '_children': collection([])}
    if specimen is not None:
        fields.update(_specimenID=Primitive(8, specimen),
            _controlType=events.enum('NovoCyte.ExpClass.Specimen+ControlType_e', control),
            _flagControl=Primitive(1, control != 0),
            _flagAreaControl=Primitive(1, False), _flagMedianControl=Primitive(1, True),
            _flagVsscControl=Primitive(1, False), _flagControlSampleWithAllDyes=Primitive(1, False),
            _flagManualUpdateCompensationMode=Primitive(1, True),
            _flagSpectraNormalToDataPeak=Primitive(1, False),
            _flagUseBackgroundWhenSpectralUnmixNoAF=Primitive(1, True),
            _flagUseBackgroundWhenDyeCompensation=Primitive(1, False), _compensation=comp)
    return Object('NovoCyte.ExpClass.' + ('SampleGroup' if specimen is None else 'Specimen'), **fields)


def children(node, values):
    prefix = 'SampleGroup+' if node.name.endswith('.Specimen') else ''
    node.fields[prefix + '_children'] = collection(values)


def tree(comp=None, spectral_comp=None):
    root = group(0, 'Synthetic experiment')
    folder = group(10, 'Synthetic subgroup', root)
    control = group(101, 'Synthetic controls', folder, specimen=9001, control=1, comp=comp)
    regular = group(102, 'Synthetic regular', folder, specimen=9002, comp=spectral_comp or comp)
    children(root, [folder])
    children(folder, [control, regular])
    return root, folder, control, regular


def base_sample(sc=7, sd=91, link=True):
    ordinary, _ = models.matrix(['BL1-H', 'BL2-H'], [[1., 0.], [0., 1.]])
    value = models.sample(['BL1-H', 'BL2-H', 'Time'],
        [[10., 20., -3.], [4., -6., 8.], [.2, .4, .6]],
        models.compensation(ordinary, identity=1000 + sc, link=link))
    value.update(sc_id=sc, sd_id=sd, name='Synthetic sample ' + str(sc))
    return value


def nodes_expected(root):
    output, seen = [], set()
    def visit(node, parent):
        if id(node) in seen:
            return
        seen.add(id(node))
        specimen = node.name.endswith('.Specimen')
        prefix = 'SampleGroup+' if specimen else ''
        identity = node.fields[prefix + '_id'].value
        entry = dict(id=identity, parent_id=parent, name=node.fields[prefix + '_name'],
                     kind='specimen' if specimen else 'group')
        if specimen:
            control_type = node.fields['_controlType'].fields['value__'].value
            legacy_control = node.fields['_flagControl'].value
            effective_control = 1 if control_type == 0 and legacy_control else control_type
            comp = node.fields['_compensation']
            entry.update(specimen_id=node.fields['_specimenID'].value,
                         control_type=control_type, effective_control_type=effective_control,
                         legacy_flag_control=legacy_control,
                         flag_control=effective_control in (1, 2, 3, 4),
                         owner_enable_link=comp.fields['_enableLink'].value if comp else None)
        output.append(entry)
        for child in node.fields[prefix + '_children'].fields['Collection`1+items'].fields['_items']:
            if isinstance(child, Object):
                visit(child, identity)
    if root is not None:
        visit(root, None)
    by_id = {entry['id']: entry for entry in output}
    for entry in output:
        if entry['kind'] != 'specimen':
            continue
        ancestor, candidate, unknown = entry['parent_id'], None, False
        while ancestor is not None:
            for child in output:
                if child['parent_id'] != ancestor or child['kind'] != 'specimen' or not child['flag_control']:
                    continue
                if child['owner_enable_link'] is None:
                    unknown = True
                    break
                if child['owner_enable_link']:
                    candidate = child['id']
                    break
            if candidate is not None or unknown:
                break
            ancestor = by_id[ancestor]['parent_id']
        entry['linked_control_specimen_id'] = candidate
        entry['linked_control_selection'] = 'unknown' if unknown else 'resolved'
    return output


def residual_oracle(spectral_expected, sample_record, names, spillover):
    operator = models.inverse(spillover)
    result = dict(status='ready', parameters=names, operator=operator, streams=[])
    for stream in sample_record['streams']:
        values = {}
        for pulse in spectral_expected.values():
            for candidate in pulse.get('streams', []):
                if candidate['table'] == stream['table']:
                    values.update({c['name']: [struct.unpack('<f', bytes.fromhex(v))[0]
                        for v in c['f32_le_words']] for c in candidate['columns']})
        columns = []
        for name, row in zip(names, operator):
            out = [sum(coef * values[key][i] for coef, key in zip(row, names))
                   for i in range(stream['events'])]
            columns.append(dict(name=name, f64_values=out,
                f32_le_words=[struct.pack('<f', v).hex() for v in out]))
        result['streams'].append(dict(table=stream['table'], columns=columns))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ROOT / 'fixtures/ncf-groups')
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    manifest = dict(origin='Independent authored SQLite/NRBF, parent references and stdlib numeric oracles',
        generator_sha256=events.sha(Path(__file__).read_bytes()),
        writer_dependencies={Path(m.__file__).name: events.sha(Path(m.__file__).read_bytes())
                             for m in (spectral, models, events)},
        comparison=dict(absolute_tolerance=0.00002, relative_tolerance=0.000002),
        limitations=['Synthetic archives do not establish native runtime or real acquisition compatibility',
            'SampleConfig.GroupID selects SampleGroup.ID, not Specimen.SpecimenID',
            'Explicit saved-owner calculations do not assert native live-link, gain migration or automatic synchronization',
            'Ordinary/residual f32 words are independent targets; spectral SVD uses tolerance against normal-equation oracle'],
        fixtures={})

    def add(name, samples, root, group_ids, *, outcome='ready', reason=None,
            document=True, root_field=True, group_column=True, ordinary=None,
            spectral_recipe=None, residual=None, selected_owner=101):
        path = out / (name + '.ncf')
        records = events.create(path, copy.deepcopy(samples))
        doc = None
        if document:
            doc = Writer().encode(Object('NovoCyte.ExpClass.ExpGraph',
                **({'_rootSampleGroup': root} if root_field else {})))
        with sqlite3.connect(path) as db:
            # Several acquisitions may belong to one configuration; the earlier
            # event writer emits one row per acquisition, so retain one config.
            db.execute('DELETE FROM SampleConfig WHERE rowid NOT IN (SELECT min(rowid) FROM SampleConfig GROUP BY SC_ID)')
            if group_column:
                db.execute('ALTER TABLE SampleConfig ADD COLUMN GroupID INTEGER')
                for sample, gid in zip(samples, group_ids):
                    db.execute('UPDATE SampleConfig SET GroupID=? WHERE SC_ID=?', (gid, sample['sc_id']))
            if document:
                db.execute('CREATE TABLE ExpDoc(FldOrder INTEGER, FldValue BLOB)')
                db.execute('INSERT INTO ExpDoc VALUES(0,?)', (doc,))
            assert db.execute('PRAGMA integrity_check').fetchone() == ('ok',)
        expected_nodes = nodes_expected(root) if outcome == 'ready' else []
        by_id = {n['id']: n for n in expected_nodes}
        for record, gid, sample in zip(records, group_ids, samples):
            record['source_group_id'] = gid if group_column else None
            member = by_id.get(gid) if group_column else None
            record['expected_membership'] = (member['kind'] if member else
                'absent' if gid is None or not group_column else 'unresolved') if outcome == 'ready' else outcome
            record['sample_enable_link'] = sample['graph'].fields['_compensation'].fields['_enableLink'].value
        entry = dict(sha256=events.sha(path.read_bytes()), expected_groups=outcome, reason=reason,
                     samples=records, expected_nodes=expected_nodes,
                     exp_graph_sha256=events.sha(doc) if doc else None, graph_blobs=[])
        for index, sample in enumerate(samples):
            blob = Writer().encode(sample['graph'])
            filename = name + '-sample-' + str(index) + '.nrbf'
            (out / filename).write_bytes(blob)
            entry['graph_blobs'].append(dict(file=filename, sha256=events.sha(blob)))
        if doc:
            filename = name + '-expgraph.nrbf'
            (out / filename).write_bytes(doc)
            entry['exp_graph_blob'] = dict(file=filename, sha256=events.sha(doc))
        if ordinary or spectral_recipe:
            entry['selected_owner_id'] = selected_owner
            entry['expected_owner_calculations'] = []
            for record in records:
                calc = dict(sc_id=record['sc_id'], sd_id=record['sd_id'])
                if ordinary:
                    calc['ordinary'] = models.expected(record, **ordinary)
                if spectral_recipe:
                    calc['spectral'] = {key: spectral.expected_pulse(spectral_recipe[key], suffix,
                        spectral_recipe, record) for key, suffix in [('height', '-H'), ('area', '-A')]}
                    if residual:
                        calc['residual'] = residual_oracle(calc['spectral'], record, *residual)
                entry['expected_owner_calculations'].append(calc)
        manifest['fixtures'][path.name] = entry

    names, spillover = ['BL1-H', 'BL2-H'], [[1., .25], [.125, 1.]]
    matrix, _ = models.matrix(names, spillover)
    comp = models.compensation(matrix, identity=501)
    ordinary = dict(names=names, spillover=spillover)
    root, folder, control, regular = tree(comp)
    add('ordinary-linked-independent', [base_sample(), base_sample(8, 92, False),
        base_sample(7, 93), base_sample(9, 94)], root, [101, 101, 101, 102], ordinary=ordinary)
    for name, gid in [('group-id-not-specimen-id', 9001), ('dangling-group-id', 9999),
                      ('non-specimen-group', 10), ('null-group-id', None)]:
        add(name, [base_sample()], root, [gid])
    add('missing-group-column', [base_sample()], root, [101], group_column=False)
    add('missing-document', [base_sample()], None, [101], document=False, outcome='absent')
    add('missing-root-field', [base_sample()], None, [101], root_field=False, outcome='absent')
    add('null-root', [base_sample()], None, [101], outcome='absent')
    for name, mutation in [
        ('duplicate-group-id', lambda r,f,c,s: s.fields.update({'SampleGroup+_id': Primitive(8, 101)})),
        ('child-cycle', lambda r,f,c,s: children(c, [r])),
        ('repeated-child', lambda r,f,c,s: children(f, [c,c,s])),
        ('parent-mismatch', lambda r,f,c,s: c.fields.update({'SampleGroup+_parent': r})),
        ('wrong-child-kind', lambda r,f,c,s: children(f, [Object('System.NotAGroup')]))]:
        nodes = tree(copy.deepcopy(comp))
        mutation(*nodes)
        add(name, [base_sample()], nodes[0], [101], outcome='invalid', reason=name)
    empty = group(0, 'Synthetic empty root')
    add('empty-tree', [base_sample()], empty, [101])
    nodes = tree(None)
    add('null-owner-compensation', [base_sample()], nodes[0], [101])

    # Parent search must follow saved child order, not numeric IDs. The sampled
    # regular specimen's own EnableLink is false and must not gate discovery.
    for label, local_enabled, outer_enabled in [('nearest', True, True),
            ('ancestor-fallback', False, True), ('none-enabled', False, False)]:
        parent_comp = copy.deepcopy(comp)
        parent_comp.fields['_enableLink'] = Primitive(1, outer_enabled)
        root, folder, control, regular = tree(parent_comp)
        nested = group(20, 'Nested group', folder)
        local_comp = copy.deepcopy(comp)
        local_comp.fields['_enableLink'] = Primitive(1, local_enabled)
        first = group(305, 'First local control', nested, specimen=9100, control=2, comp=local_comp)
        second = group(201, 'Second local control smaller ID', nested, specimen=9101,
                       control=3, comp=copy.deepcopy(local_comp))
        independent_comp = copy.deepcopy(comp)
        independent_comp.fields['_enableLink'] = Primitive(1, False)
        destination = group(103, 'Independent local regular', nested, specimen=9102, comp=independent_comp)
        children(folder, [control, regular, nested])
        children(nested, [first, second, destination])
        add('linked-control-' + label, [base_sample()], root, [103])
    for label, control_type, legacy_flag in [('legacy-control-flag', 0, True),
            ('control-type-over-stale-flag', 4, False), ('unknown-control-type', 99, True)]:
        linked = copy.deepcopy(comp)
        linked.fields['_enableLink'] = Primitive(1, True)
        nodes = tree(linked)
        nodes[2].fields['_controlType'] = events.enum('NovoCyte.ExpClass.Specimen+ControlType_e', control_type)
        nodes[2].fields['_flagControl'] = Primitive(1, legacy_flag)
        add(label, [base_sample()], nodes[0], [102])

    pulse = spectral.pulse(['BL1','BL2','BL3'],
        [spectral.dye('FITC', [1., .2, .35]), spectral.dye('PE', [.15, 1., .55], 'BL2')])
    residual_names, residual_spillover = ['FITC-H', 'PE-H'], [[1., .12], [.07, 1.]]
    residual_matrix, _ = models.matrix(residual_names, residual_spillover)
    for mode, label in [(2, 'ls'), (3, 'wls')]:
        sample, recipe = spectral.make(height=pulse, mode=mode, residual=residual_matrix)
        owner_comp = copy.deepcopy(sample['graph'].fields['_compensation'])
        # Persist a deliberately different embedded sample model. An owner read
        # must use the selected specimen's spectra and residual, not this one.
        local = sample['graph'].fields['_compensation']
        local.fields['_refSpectras'] = None
        local.fields['_compMatrixForUnmixed'] = None
        local.fields['_enableLink'] = Primitive(1, True)
        nodes = tree(None, owner_comp)
        nodes[3].fields['_controlType'] = events.enum('NovoCyte.ExpClass.Specimen+ControlType_e', 3)
        nodes[3].fields['_flagControl'] = Primitive(1, True)
        add('spectral-owner-' + label, [sample], nodes[0], [102],
            spectral_recipe=recipe, residual=(residual_names, residual_spillover), selected_owner=102)
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2, allow_nan=False) + '\n')
    print(json.dumps({'out': str(out), 'fixtures': len(manifest['fixtures'])}))


if __name__ == '__main__':
    main()
