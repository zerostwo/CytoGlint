#!/usr/bin/env python3
"""Independently author small SQLite/NRBF NCF event fixtures, without vendor bytes.

This is an event-recovery test subset, not a vendor-loadable NCF project writer.
The manifest records source words, chunk boundaries, identities and independent
numeric expectations. No FlowForge reader/decoder/model is imported or run.
"""
import argparse
import copy
import hashlib
import json
import sqlite3
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def sha(data):
    return hashlib.sha256(data).hexdigest()


class Primitive:
    def __init__(self, kind, value):
        self.kind, self.value = kind, value


class Object:
    def __init__(self, name, **fields):
        self.name, self.fields = name, fields


def enum(name, value):
    return Object(name, value__=Primitive(8, value))


class Writer:
    """Minimal explicit NRBF record writer; never loads .NET classes."""
    def __init__(self):
        self.data = bytearray()
        self.serial = 0

    def i32(self, value):
        self.data.extend(struct.pack('<i', value))

    def identity(self):
        self.serial += 1
        self.i32(self.serial)

    def text(self, value):
        raw = value.encode('utf-8')
        n = len(raw)
        while n >= 128:
            self.data.append((n & 127) | 128)
            n >>= 7
        self.data.append(n)
        self.data.extend(raw)

    def primitive(self, value):
        self.data.extend(struct.pack({1: '<?', 6: '<d', 8: '<i'}[value.kind], value.value))

    def node(self, value):
        if value is None:
            self.data.append(10)
        elif isinstance(value, str):
            self.data.append(6)
            self.identity()
            self.text(value)
        elif isinstance(value, list):
            self.data.append(16)
            self.identity()
            self.i32(len(value))
            for member in value:
                self.node(member)
        elif isinstance(value, Object):
            self.data.append(5)
            self.identity()
            self.text(value.name)
            self.i32(len(value.fields))
            for name in value.fields:
                self.text(name)
            for member in value.fields.values():
                self.data.append(0 if isinstance(member, Primitive) else 2)
            for member in value.fields.values():
                if isinstance(member, Primitive):
                    self.data.append(member.kind)
            self.i32(1)
            for member in value.fields.values():
                self.primitive(member) if isinstance(member, Primitive) else self.node(member)
        else:
            raise TypeError(type(value))

    def encode(self, root):
        self.data.append(0)
        for value in [1, -1, 1, 0]:
            self.i32(value)
        self.data.append(12)
        self.i32(1)
        self.text('FlowForge.Independent.NcfFixtures, Version=1.0.0.0')
        self.node(root)
        self.data.append(11)
        return bytes(self.data)


def parameter(name):
    return Object('NovoCyte.ExpClass.Parameter',
        _name=name, _displayName='Synthetic ' + name,
        _range=Primitive(6, 262144.0), _lowRange=Primitive(6, -1000.0),
        _postGain=Primitive(6, 1.0), _available=Primitive(1, True),
        _skip=Primitive(1, False),
        _sourceType=enum('NovoCyte.ExpClass.Parameter+ParaSourceType', 0),
        _uncompType=enum('NovoCyte.ExpClass.Parameter+ParaUncompTypee', 0))


def graph(names, *, floating=True, only=None, a10=True, inherited=True):
    # Non-null spare capacity is deliberate: only the active _size is a layout.
    prefix = 'List`1+' if inherited else ''
    parameters = Object('NovoCyte.ExpClass.Parameters', **{
        prefix + '_items': [parameter(name) for name in names] + [parameter('SPARE-NOT-A-CHANNEL'), None],
        prefix + '_size': Primitive(8, len(names)),
        prefix + '_version': Primitive(8, 0)})
    instrument = (Object('NovoCyte.SysClass.CytometerInfo',
        _novoCyteType=enum('NovoCyte.SysClass.NovoCyteType', 5 if a10 else 1),
        _forCyte2=Primitive(1, bool(a10))) if a10 is not None else None)
    return Object('NovoCyte.ExpClass.SampleGraph', _parameters=parameters,
        _floatSampleData=Primitive(1, floating),
        _onlyUnmixedData=Primitive(1, only is not None),
        _onlyUnmixedParamters=only, _cytometerInfo=instrument,
        _widthFiltered=Primitive(8, 2), _overlapFiltered=Primitive(8, -1),
        _distanceFiltered=Primitive(8, 0), _showFilteredEvents=Primitive(1, True))


def word(value, kind):
    # f32 source words can be supplied as exact hex to retain NaN payloads.
    return bytes.fromhex(value) if isinstance(value, str) else struct.pack('<i' if kind == 'i32' else '<f', value)


def rounded(value):
    return struct.unpack('<f', struct.pack('<f', value))[0]


def describe(columns, names, kind, a10, only):
    result = []
    for name, values in zip(names, columns):
        raw = b''.join(word(v, kind) for v in values)
        words = [raw[i:i+4] for i in range(0, len(raw), 4)]
        restored, saturated = [], []
        for item in words:
            value = struct.unpack('<i' if kind == 'i32' else '<f', item)[0]
            multiplier = 5 if name.lower() == 'time' else 1
            # C# int * uint promotes to Int64; List<float> then rounds to f32.
            value = rounded(value * multiplier)
            height = name.endswith('-H') and name != 'MFI-H' and not name.startswith(('Ref-L', 'Weight', 'Pressure'))
            flag = bool(kind == 'f32' and a10 and not only and height and value > 20000000)
            if flag:
                value = rounded(value - 20000000)
            restored.append(struct.pack('<f', value).hex())
            saturated.append(flag if a10 is not None or kind == 'i32' or only else None)
        result.append({'name': name, 'source_type': kind, 'source_raw_le_hex': raw.hex(),
                       'restored_f32_le_words': restored, 'saturation': saturated,
                       'time_multiplier': 5 if name.lower() == 'time' else 1})
    return result


def sample(sc, sd, names, columns, chunks, *, kind='i32', graph_value=None,
           filtered=None, a10=None, only=False, label=None):
    return dict(sc_id=sc, sd_id=sd, names=names, columns=columns, chunks=chunks,
                kind=kind, graph=graph_value, filtered=filtered or [], a10=a10,
                only=only, name=label or 'Synthetic sample ' + str(sc))


def create(path, samples, mutation=None):
    if path.exists():
        path.unlink()
    db = sqlite3.connect(path)
    # Independent minimal schema names/types needed for event recovery only.
    db.executescript("""
    CREATE TABLE SampleConfig(SC_ID INTEGER, R_ID INTEGER, WellID TEXT,
        SampleName TEXT, ParameterNames TEXT, Graph BLOB);
    CREATE TABLE SampleData(SD_ID INTEGER, SC_ID INTEGER, Events INTEGER,
        AcquisitionTime TEXT, Duration INTEGER, Volume INTEGER, Operator TEXT);
    CREATE TABLE SampleDataData(SD_ID INTEGER, "Order" INTEGER, Data BLOB);
    CREATE TABLE SampleFilteredData(SD_ID INTEGER, "Order" INTEGER, Data BLOB);
    """)
    manifest = []
    for s in samples:
        payload = Writer().encode(s['graph']) if s['graph'] is not None else None
        # Deliberately wrong fallback when a Graph exists: Graph wins.
        fallback = 'WRONG-FALLBACK' if payload else '\t'.join(s['names']) + '\t'
        db.execute('INSERT INTO SampleConfig VALUES(?,?,?,?,?,?)',
                   (s['sc_id'], 1, 'A01', s['name'], fallback, payload))
        count = len(s['columns'][0])
        assert all(len(c) == count for c in s['columns'])
        db.execute('INSERT INTO SampleData VALUES(?,?,?,?,?,?,?)',
                   (s['sd_id'], s['sc_id'], count, '2026-01-01 00:00:00', 1234, 567, 'Synthetic'))
        streams = []
        for table, columns, chunks in [('SampleDataData', s['columns'], s['chunks']),
                ('SampleFilteredData', s['filtered'], [len(s['filtered'][0])] if s['filtered'] else [])]:
            if not columns:
                continue
            assert sum(chunks) == len(columns[0])
            offset, blocks = 0, []
            for index, length in enumerate(chunks):
                order = 10 + index * 7
                blob = b''.join(word(v, s['kind']) for c in columns for v in c[offset:offset+length])
                blocks.append({'order': order, 'event_offset': offset, 'events': length,
                               'source_raw_le_hex': blob.hex(), 'sha256': sha(blob)})
                offset += length
            # Insert in reverse physical row order; ORDER BY must restore it.
            for block in reversed(blocks):
                db.execute('INSERT INTO ' + table + ' VALUES(?,?,?)',
                           (s['sd_id'], block['order'], bytes.fromhex(block['source_raw_le_hex'])))
            streams.append({'table': table, 'events': len(columns[0]), 'blocks': blocks,
                            'columns': describe(columns, s['names'], s['kind'], s['a10'], s['only'])})
        manifest.append({'sc_id': s['sc_id'], 'sd_id': s['sd_id'], 'name': s['name'],
            'graph_sha256': sha(payload) if payload else None,
            'stored_stage': 'only_unmixed' if s['only'] else 'detector',
            'source_type': s['kind'], 'stored_names': s['names'], 'a10': s['a10'],
            'streams': streams})
    if mutation:
        mutation(db)
    db.commit()
    assert db.execute('PRAGMA integrity_check').fetchone() == ('ok',)
    db.close()
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ROOT / 'fixtures/ncf')
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    i = sample(7, 91, ['FSC-A', 'BL1-H', 'Time'],
        [[16777217, -16777217, 2147483647, -2147483648, 0],
         [-5, 0, 20000001, -20000001, 42],
         [0, 1, -1, 2147483647, -2147483648]], [2, 3],
        filtered=[[77, -88], [99, 100], [3, 4]])
    names = ['BL1-H', 'BL1-A', 'Time', 'MFI-H']
    f = sample(91, 7, names,
        [[20000000., 20000002., '00000080', '01000000', '0000807f', '4523c17f'],
         [20000002., -2.5, 1.25, '000080ff', '00000080', 7.],
         [0., .2, -0., 1.5, 2., 3.],
         [20000002., 20000004., 1., 2., 3., 4.]], [1, 3, 2], kind='f32',
        graph_value=graph(names), a10=True,
        filtered=[[20000004., -1.], [17., 18.], [.4, .6], [20000006., 7.]])
    names_only = ['Unmix-PE-H', 'Time', 'BL1-A', 'Unmix-FITC-H']
    u = sample(3, 800, names_only,
        [[20000002., -3.], [.2, .4], [5., 6.], [9., 10.]], [1, 1], kind='f32',
        graph_value=graph(['BL1-H', 'BL1-A', 'Time'], only=names_only),
        a10=True, only=True)
    manifest = {'origin': 'Independent synthetic SQLite and NRBF; no vendor serialized bytes or runtime',
        'limitations': ['Minimal event-recovery schema, not a complete vendor-loadable project',
                       'No real acquisition NCF available; synthetic success does not establish vendor parity',
                       'Stored integer words are exact; vendor f32 view may round them',
                       'NRBF inherited List fields follow Microsoft reference-source formatter naming'],
        'generator_sha256': sha(Path(__file__).read_bytes()), 'fixtures': {}}

    def add(name, samples, expected='recover', mutation=None, reason=None):
        filename = name + '.ncf'
        records = create(args.out / filename, copy.deepcopy(samples), mutation)
        manifest['fixtures'][filename] = {'sha256': sha((args.out / filename).read_bytes()),
            'expected': expected, 'reason': reason, 'samples_before_mutation': records}

    add('legacy-i32', [i])
    add('graph-f32-a10', [f])
    add('mixed-identities', [f, i])
    add('only-unmixed-f32', [u])
    g = copy.deepcopy(i)
    g['graph'] = graph(g['names'], floating=False, a10=False)
    del g['graph'].fields['_floatSampleData']
    add('graph-legacy-default-i32', [g])
    g = copy.deepcopy(f)
    g['graph'] = graph(g['names'], a10=None)
    g['a10'] = None
    add('graph-unknown-instrument', [g], reason='Raw recovery allowed; A10 interpretation unknown')
    add('bad-chunk-remainder', [i], 'reject',
        lambda db: db.execute('UPDATE SampleDataData SET Data=substr(Data,1,length(Data)-1) WHERE "Order"=10'), 'non-divisible block')
    add('bad-event-count', [i], 'reject',
        lambda db: db.execute('UPDATE SampleData SET Events=Events+1'), 'declared event count mismatch')
    add('bad-duplicate-order', [i], 'reject',
        lambda db: db.execute('UPDATE SampleDataData SET "Order"=10'), 'duplicate chunk order within stream')
    add('bad-orphan-data', [i], 'reject',
        lambda db: db.execute('UPDATE SampleData SET SC_ID=999'), 'missing SampleConfig reference')
    add('bad-graph-bytes', [f], 'reject',
        lambda db: db.execute('UPDATE SampleConfig SET Graph=?', (b'not NRBF',)), 'invalid Graph cannot fall back')
    g = copy.deepcopy(f)
    del g['graph'].fields['_parameters']
    add('bad-graph-missing-parameters', [g], 'reject', reason='missing required graph layout')
    g = copy.deepcopy(f)
    g['graph'] = graph(['BL1-H', 'Comp-BL1-H', 'Time', 'MFI-H'])
    add('bad-graph-name-collision', [g], 'reject', reason='Comp normalization collision')
    g = copy.deepcopy(u)
    del g['graph'].fields['_onlyUnmixedParamters']
    add('bad-only-unmixed-missing-order', [g], 'reject', reason='missing final-value order')
    g = copy.deepcopy(i)
    g['names'][1] = g['names'][0]
    add('bad-legacy-duplicate-names', [g], 'reject', reason='duplicate stored column names')
    (args.out / 'ncf-fixtures.json').write_text(json.dumps(manifest, indent=2, allow_nan=False) + '\n')
    print(json.dumps({'output': str(args.out.resolve()), 'fixtures': len(manifest['fixtures'])}))


if __name__ == '__main__':
    main()
