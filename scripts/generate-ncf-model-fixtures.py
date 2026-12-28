#!/usr/bin/env python3
"""Independent NCF serialized matrix fixtures and arithmetic oracle.

No vendor byte stream, vendor code, or FlowForge decoder is loaded. The earlier
independent event fixture author supplies only explicit NRBF/SQLite writers.
"""
import argparse
import copy
import importlib.util
import json
import math
import sqlite3
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('events', ROOT / 'scripts/generate-ncf-fixtures.py')
events = importlib.util.module_from_spec(spec)
spec.loader.exec_module(events)
Object, Primitive = events.Object, events.Primitive


class Matrix:
    def __init__(self, rows, dimensions=None):
        self.rows = rows
        self.dimensions = dimensions or [len(rows), len(rows[0]) if rows else 0]


class Writer(events.Writer):
    def node(self, value):
        if isinstance(value, Matrix):
            self.data.append(7)  # BinaryArray, Rectangular, Primitive Double.
            self.identity()
            self.data.append(2)
            self.i32(2)
            for n in value.dimensions:
                self.i32(n)
            self.data.extend([0, 6])
            for row in value.rows:
                for number in row:
                    self.data.extend(struct.pack('<d', number))
        else:
            super().node(value)


events.Writer = Writer


def list_of(values, generic='System.String'):
    return Object('System.Collections.Generic.List`1[[' + generic + ', mscorlib]]',
                  _items=list(values) + ['unused-capacity'],
                  _size=Primitive(8, len(values)), _version=Primitive(8, 1))


def inverse(rows):
    n = len(rows)
    a = [list(row) + [float(i == j) for j in range(n)] for i, row in enumerate(rows)]
    for k in range(n):
        pivot = max(range(k, n), key=lambda i: abs(a[i][k]))
        if abs(a[pivot][k]) < 1e-14:
            raise ValueError('singular synthetic matrix')
        a[k], a[pivot] = a[pivot], a[k]
        scale = a[k][k]
        a[k] = [x / scale for x in a[k]]
        for i in range(n):
            if i != k:
                scale = a[i][k]
                a[i] = [x - scale * y for x, y in zip(a[i], a[k])]
    return [row[n:] for row in a]


def matrix(names, spillover, disabled=(), hidden=()):
    c = [[-x for x in row] for row in inverse(spillover)]
    return Object('NovoCyte.ExpClass.CompMatrix', _paras=list_of(names),
                  _value=Matrix(c), _disableParas=list_of(disabled),
                  _notVisibleParas=list_of(hidden)), c


def compensation(ordinary=None, residual=None, method=0, identity=10, link=False):
    return Object('NovoCyte.ExpClass.Compensation', _id=Primitive(8, identity),
        _unmixType=events.enum('NovoCyte.ExpClass.Compensation+UnmixTypee', method),
        _compMatrix=ordinary, _compMatrixForUnmixed=residual,
        _enableLink=Primitive(1, link), _expired=Primitive(1, False),
        _needManualUpdate=Primitive(1, False), _needManualValidate=Primitive(1, False),
        _needManualUnmix=Primitive(1, False), _unmixExpired=Primitive(1, False))


def sample(names, columns, comp, *, kind='f32', a10=False, only=None, legacy=0):
    g = events.graph(names if only is None else ['BL1-H', 'BL2-H', 'Time'],
                     floating=kind == 'f32', a10=a10, only=only)
    g.fields['_compensation'] = comp
    g.fields['_compensationID'] = Primitive(8, legacy)
    filtered = [[column[-1], column[0]] for column in columns]
    return events.sample(7, 91, names, columns, [1, len(columns[0]) - 1],
        kind=kind, graph_value=g, a10=a10, only=only is not None, filtered=filtered)


def expected(sample_record, names, spillover, *, residual=False, disabled=(), hidden=()):
    excluded = set(disabled) | set(hidden)
    active = [i for i, name in enumerate(names) if name not in excluded]
    if residual:
        output_names = [names[i] for i in active]
        effective = [[spillover[i][j] for j in active] for i in active]
    else:
        output_names = names
        effective = [[float(i == j) if names[j] in excluded else x
                      for j, x in enumerate(row)] for i, row in enumerate(spillover)]
    operator = inverse(effective)
    result = {'parameters': output_names, 'effective_spillover': effective,
              'operator': operator, 'input_prefix': 'Unmix-' if residual else '', 'streams': []}
    for stream in sample_record['streams']:
        by_name = {c['name']: c for c in stream['columns']}
        prefix = result['input_prefix']
        inputs = [[struct.unpack('<f', bytes.fromhex(v))[0]
                   for v in by_name[prefix + name]['restored_f32_le_words']]
                  for name in output_names]
        outputs = []
        for row, name in zip(operator, output_names):
            values = [sum(coef * column[i] for coef, column in zip(row, inputs))
                      for i in range(stream['events'])]
            outputs.append({'name': name, 'f64_values': values,
                            'f32_le_words': [struct.pack('<f', x).hex() for x in values]})
        result['streams'].append({'table': stream['table'], 'columns': outputs})
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ROOT / 'fixtures/ncf-models')
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    manifest = {'origin': 'Independent authored NRBF/SQLite and stdlib Gauss-Jordan oracle',
        'generator_sha256': events.sha(Path(__file__).read_bytes()),
        'writer_dependency_sha256': events.sha(Path(events.__file__).read_bytes()),
        'limitations': ['No vendor runtime or real acquisition NCF compatibility claim',
            'OnlyUnmixed stages are column-name-specific; raw recovery is always independent',
            'f64 results compare with tolerance; f32 words record the independent rounding target'],
        'fixtures': {}}

    def add(name, samples, outcome='ready', oracle=None, legacy_models=None, reason=None):
        path = out / (name + '.ncf')
        records = events.create(path, copy.deepcopy(samples))
        expgraph = None
        if legacy_models is not None:
            collection = Object('NovoCyte.ExpClass.Compensations', **{
                'Collection`1+items': list_of(legacy_models, 'NovoCyte.ExpClass.Compensation')})
            expgraph = Writer().encode(Object('NovoCyte.ExpClass.ExpGraph', _compensations=collection))
            with sqlite3.connect(path) as db:
                db.execute('CREATE TABLE ExpDoc(FldOrder INTEGER, FldValue BLOB)')
                db.execute('INSERT INTO ExpDoc VALUES(0,?)', (expgraph,))
        entry = {'sha256': events.sha(path.read_bytes()), 'expected_model': outcome,
                 'reason': reason, 'samples': records,
                 'exp_graph_sha256': events.sha(expgraph) if expgraph else None}
        # Portable core tests read these inert records without a SQLite dependency.
        blobs = []
        for index, value in enumerate(samples):
            raw = Writer().encode(value['graph'])
            filename = name + '-sample-' + str(index) + '.nrbf'
            (out / filename).write_bytes(raw)
            blobs.append({'file': filename, 'sha256': events.sha(raw)})
        if expgraph is not None:
            filename = name + '-expgraph.nrbf'
            (out / filename).write_bytes(expgraph)
            entry['exp_graph_blob'] = {'file': filename, 'sha256': events.sha(expgraph)}
        entry['graph_blobs'] = blobs
        if oracle:
            entry['expected_operator'] = expected(records[0], **oracle)
        manifest['fixtures'][path.name] = entry

    names = ['BL1-H', 'BL2-H']
    s = [[1., .25], [.125, 1.]]
    ordinary, c = matrix(names, s)
    columns = [[10., 20., -3.], [4., -6., 8.], [.2, .4, .6]]
    basic = sample(names + ['Time'], columns, compensation(ordinary))
    add('ordinary-nonsymmetric', [basic], oracle={'names': names, 'spillover': s})
    disabled, _ = matrix(names, s, disabled=['BL2-H'])
    add('ordinary-disabled', [sample(names + ['Time'], columns, compensation(disabled))],
        oracle={'names': names, 'spillover': s, 'disabled': ['BL2-H']})
    hidden, _ = matrix(names, s, hidden=['BL1-H'])
    add('ordinary-hidden', [sample(names + ['Time'], columns, compensation(hidden))],
        oracle={'names': names, 'spillover': s, 'hidden': ['BL1-H']})
    integer = sample(names + ['Time'], [[16777217, -16777217, 3], [4, 5, 6], [2147483647, -1, 0]],
                     compensation(ordinary), kind='i32')
    add('ordinary-integer-precision', [integer], oracle={'names': names, 'spillover': s})
    saturated = sample(names + ['Time'], [[20000002., 20000000., 10.], [20000004., 2., -3.], [.2,.4,.6]],
                       compensation(ordinary), a10=True)
    add('ordinary-a10-saturation', [saturated], oracle={'names': names, 'spillover': s})
    shared = copy.deepcopy(basic)
    shared['sc_id'], shared['sd_id'], shared['name'] = 8, 92, 'Second independently stored sample'
    basic_shared = copy.deepcopy(basic)
    for value in [basic_shared, shared]:
        value['graph'].fields['_compensationID'] = Primitive(8, 42)
        local, _ = matrix(names, [[1.,0.],[0.,1.]])
        value['graph'].fields['_compensation'] = compensation(local, identity=8, link=True)
    add('legacy-shared-ordinary', [basic_shared, shared], oracle={'names': names, 'spillover': s},
        legacy_models=[compensation(ordinary, identity=42)])
    add('legacy-unresolved', [basic_shared],
        oracle={'names': names, 'spillover': [[1.,0.],[0.,1.]]},
        reason='Legacy ID 42 absent: vendor lookup leaves embedded identity matrix unchanged')
    absent_legacy = copy.deepcopy(basic_shared)
    absent_legacy['graph'].fields['_compensation'].fields['_compMatrix'] = None
    add('legacy-missing-embedded-absent', [absent_legacy], outcome='absent',
        reason='No legacy match and embedded ordinary matrix absent')
    zero_id = copy.deepcopy(basic_shared)
    zero_id['graph'].fields['_compensationID'] = Primitive(8, 0)
    add('legacy-zero-id-match', [zero_id], oracle={'names': names, 'spillover': s},
        legacy_models=[compensation(ordinary, identity=0)],
        reason='Lookup matches explicit shared model ID zero, including default source reference zero')
    add('legacy-duplicate-id', [basic_shared], outcome='invalid',
        legacy_models=[compensation(ordinary, identity=42), compensation(ordinary, identity=42)])

    dyes = ['FITC-H', 'PE-H']
    residual, _ = matrix(dyes, s)
    only_names = ['Unmix-FITC-H', 'Unmix-PE-H', 'Time']
    only = sample(only_names, columns, compensation(None, residual, 2), only=only_names)
    add('only-unmixed-residual', [only], oracle={'names': dyes, 'spillover': s, 'residual': True})
    only['graph'].fields['_compensation'].fields['_unmixType'] = events.enum('NovoCyte.ExpClass.Compensation+UnmixTypee', 3)
    add('only-unmixed-wls-residual', [only], oracle={'names': dyes, 'spillover': s, 'residual': True},
        reason='Residual-only math does not rerun WLS')
    hidden_r, _ = matrix(dyes, s, hidden=['PE-H'])
    add('only-unmixed-hidden-residual', [sample(only_names, columns, compensation(None, hidden_r, 2), only=only_names)],
        oracle={'names': dyes, 'spillover': s, 'residual': True, 'hidden': ['PE-H']})
    final_names = ['Comp-Unmix-FITC-H', 'Comp-Unmix-PE-H', 'Time']
    add('only-final-residual', [sample(final_names, columns, compensation(None, residual, 2), only=final_names)],
        outcome='not_applicable', reason='Already Comp-Unmix columns must not receive residual again')
    mixed_names = ['Unmix-FITC-H', 'Comp-Unmix-PE-H', 'Time']
    add('only-mixed-stages', [sample(mixed_names, columns, compensation(None, residual, 2), only=mixed_names)],
        outcome='not_applicable', reason='Residual input lacks complete Unmix domain')
    add('detector-spectral-deferred', [sample(names + ['Time'], columns, compensation(None, residual, 2))],
        outcome='not_applicable', reason='No reference spectra; detector data cannot become unmixed by residual alone')
    empty, _ = matrix([], [])
    add('empty-matrix', [sample(names + ['Time'], columns, compensation(empty))], outcome='empty')
    add('null-matrix', [sample(names + ['Time'], columns, compensation(None))], outcome='absent')
    add('null-compensation', [sample(names + ['Time'], columns, None)], outcome='absent')
    missing_names = names + ['ABSENT-H']
    missing_matrix, _ = matrix(missing_names, [[1.,0.,0.],[0.,1.,0.],[0.,0.,1.]])
    missing_source = sample(names + ['Time'], columns, compensation(missing_matrix))
    add('missing-zero-contributor', [missing_source], outcome='partial',
        oracle={'names': names, 'spillover': [[1.,0.],[0.,1.]]},
        reason='BL1/BL2 outputs require no absent contributor; ABSENT-H output unavailable')
    for label, change in [
        ('nonfinite', lambda m: setattr(m.fields['_value'], 'rows', [[math.nan,0.],[0.,-1.]])),
        ('nonsquare', lambda m: setattr(m.fields['_value'], 'dimensions', [1,4])),
        ('duplicate-name', lambda m: m.fields.update(_paras=list_of(['BL1-H','BL1-H']))),
        ('singular', lambda m: setattr(m.fields['_value'], 'rows', [[-1.,-1.],[-1.,-1.]])),
    ]:
        invalid = copy.deepcopy(ordinary)
        change(invalid)
        add('bad-matrix-' + label, [sample(names + ['Time'], columns, compensation(invalid))], outcome='invalid')
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2, allow_nan=False) + '\n')
    print(json.dumps({'output': str(out.resolve()), 'fixtures': len(manifest['fixtures'])}))


if __name__ == '__main__':
    main()
