#!/usr/bin/env python3
"""Generate independent synthetic NRBF snapshots and spectral FCS inputs.

No vendor executable, serializer, model output or serialized bytes are used.
Only the independently authored spectral fixture metadata is reused. Default
outputs are ignored artifacts; --out can select an explicit output directory.
The JSON manifest includes scalar expected acquisition gains and original bits.
"""
import argparse
import base64
import hashlib
import json
import struct
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

@dataclass
class Primitive:
    kind: int
    value: object

@dataclass
class Object:
    name: str
    fields: list

@dataclass
class PrimitiveArray:
    kind: int
    values: list

BOOL = lambda v: Primitive(1, v)
INT = lambda v: Primitive(8, v)
FLOAT = lambda v: Primitive(11, v)
F32 = lambda v: struct.unpack('<f', struct.pack('<f', v))[0]

class Writer:
    """Small data-only NRBF writer; reuse class metadata and encode typed fields."""
    def __init__(self):
        self.data = bytearray()
        self.next_id = 1
        self.classes = {}

    def i32(self, value):
        self.data.extend(struct.pack('<i', value))

    def string(self, value):
        encoded = value.encode('utf-8')
        size = len(encoded)
        while size >= 128:
            self.data.append((size & 127) | 128)
            size >>= 7
        self.data.append(size)
        self.data.extend(encoded)

    def new_id(self):
        result = self.next_id
        self.next_id += 1
        return result

    def raw(self, primitive):
        formats = {1: '<?', 8: '<i', 11: '<f'}
        self.data.extend(struct.pack(formats[primitive.kind], primitive.value))

    def node(self, value):
        if value is None:
            self.data.append(10)
        elif isinstance(value, Primitive):
            self.data.extend([8, value.kind])
            self.raw(value)
        elif isinstance(value, str):
            self.data.append(6)
            self.i32(self.new_id())
            self.string(value)
        elif isinstance(value, PrimitiveArray):
            self.data.append(15)
            self.i32(self.new_id())
            self.i32(len(value.values))
            self.data.append(value.kind)
            for item in value.values:
                self.raw(Primitive(value.kind, item))
        elif isinstance(value, list):
            self.data.append(16)
            self.i32(self.new_id())
            self.i32(len(value))
            for item in value:
                self.node(item)
        elif isinstance(value, Object):
            object_id = self.new_id()
            signature = (value.name, tuple((name, member.kind if isinstance(member, Primitive) else None) for name, member in value.fields))
            if signature in self.classes:
                self.data.append(1)
                self.i32(object_id)
                self.i32(self.classes[signature])
            else:
                self.classes[signature] = object_id
                self.data.append(5)
                self.i32(object_id)
                self.string(value.name)
                self.i32(len(value.fields))
                for name, _ in value.fields:
                    self.string(name)
                for _, member in value.fields:
                    self.data.append(0 if isinstance(member, Primitive) else 2)
                for _, member in value.fields:
                    if isinstance(member, Primitive):
                        self.data.append(member.kind)
                self.i32(1)
            for _, member in value.fields:
                self.raw(member) if isinstance(member, Primitive) else self.node(member)
        else:
            raise TypeError(type(value))

    def encode(self, root):
        self.data.append(0)
        for number in [1, -1, 1, 0]:
            self.i32(number)
        self.data.append(12)
        self.i32(1)
        self.string('FlowForge.Synthetic.Fixtures, Version=1.0.0.0')
        self.node(root)
        self.data.append(11)
        return bytes(self.data)


def obj(name, **fields):
    return Object('NovoCyte.SysClass.' + name, list(fields.items()))


def enum(name, value, namespace='NovoCyte.SysClass'):
    return Object(namespace + '.' + name, [('value__', INT(value))])


def snapshot(kind):
    a10 = kind in ('a10', 'a10-gain', 'a10-old')
    cyte2 = kind != 'legacy'
    ids = [19, 20, 21] if a10 else [0, 1, 5]
    pmts = []
    for index, physical_id in enumerate(ids):
        defaults = [5.0, 4.0, 3.0][index]
        pmts.append(obj('PMTInfo',
            _id=enum('DetectionChannel', physical_id, 'NovoCyte.ExpClass'),
            _location=INT(index + 1), _defaultVoltage=FLOAT([.65, .7, .8][index]),
            _defaultVoltageForCyte2=PrimitiveArray(11, [defaults] * 3),
            _minVoltageForCyte2=PrimitiveArray(11, [0.] * 3),
            _maxVoltageForCyte2=PrimitiveArray(11, [10.] * 3),
            _defaultGainForA10=PrimitiveArray(11, [[600., 500., 400.][index]] * 3),
            _mPPCExists=PrimitiveArray(1, [True] * 3)))
    lasers = [obj('LaserInfo', _id=enum('Laser', i, 'NovoCyte.ExpClass'),
                  _location=INT(i + 1), _power=FLOAT(power))
              for i, power in enumerate([130., 100., 120.])]
    fields = dict(
        _forCyte2=BOOL(cyte2),
        _novoCyteType=enum('NovoCyteType', 5 if a10 else (2 if cyte2 else 1)),
        _systemInformation=['SYNTHETIC', 'Synthetic instrument', '', 'SYNTHETIC-NOT-A-DEVICE', '', '',
                            '5.1.9' if kind == 'a10-old' else ('5.2.0' if a10 else '2.4.0')],
        _pmtConfig=obj('PMTConfig', _layout=enum('PMTConfig+Layout', 4 if a10 else (3 if cyte2 else 0)), _list=pmts),
        _laserConfig=obj('LaserConfig', _list=lasers, _fscTriggerLaserLocation=INT(2), _sscTriggerLaserLocation=INT(2)),
        _flEnable=Object('System.Collections.BitArray', [('m_array', PrimitiveArray(8, [-1] * 4)), ('m_length', INT(128)), ('_version', INT(0))]),
        _chLx=PrimitiveArray(8, [2, 2, 2]), _chFx=PrimitiveArray(8, [1, 2, 3]),
        _orderedMPPCID=PrimitiveArray(8, [0, 1, 2]), _orderedADChannelID=PrimitiveArray(8, [0, 1, 2]),
        _blockedFLDueQCFail=PrimitiveArray(8, []))
    return obj('CytometerInfo', **fields)


def metadata_for(kind, carrier):
    data = json.loads((ROOT / 'fixtures/fcs-raw-spectral-metadata.json').read_text())
    linear = kind in ('a10', 'a10-gain')
    if linear:
        volts, gains = [600.5, 501.5, 400.], [600., 502., 400.]
        if kind == 'a10-gain':
            volts = [1., 1., 1.]
    elif kind == 'legacy':
        volts = [.6504, .7015, .8005]
        gains = [F32(F32(round(F32(value), 3)) * 1000.) for value in volts]
    else:
        volts, gains = [5., 6., 3.], [500., 600., 300.]
    data.update({'#NCCytometerInfo': carrier, '$CYT': 'NovoCyte synthetic',
        '#NCFLConfig': 'BL1\nFITC\nB\nBL2\nPE\nB\nBL3\n\nB',
        '$PAR': '8', '$MODE': 'L', '$DATATYPE': 'F', '$BYTEORD': '1,2,3,4', '$NEXTDATA': '0', '$TIMESTEP': '0.005'})
    info = data['#NCSpectraInfo'].replace('IsLinearGain,False', 'IsLinearGain,' + str(linear))
    info = info.replace('\r\nChannelGains,\r\n', '\r\nChannelGains,3\r\nBL1,BL2,BL3\r\n' + ','.join(map(str, gains)) + '\r\n')
    data['#NCSpectraInfo'] = info
    names = ['BL1-H', 'BL2-H', 'BL3-H', 'BL1-A', 'BL2-A', 'BL3-A', 'Time', 'FSC-A']
    for i, name in enumerate(names, 1):
        for suffix, value in [('N', name), ('B', '32'), ('R', '262144'), ('E', '0,0')]:
            data[f'$P{i}{suffix}'] = value
        data[f'#NCPostGainP{i}G'] = '2' if i <= 6 else '1'
        data[f'#NCP{i}Scale'] = '4' if i <= 6 else '1'
        if i <= 6:
            data[f'#NCP{i-1}C'] = str((i-1) % 3 + 1)
            data[f'$P{i}V'] = str(volts[(i-1) % 3])
            if kind == 'a10-gain':
                data[f'#NCP{i}G'] = str([600.5, 501.5, 400.][(i-1) % 3])
    return data, gains, linear


def event_rows(count):
    rows = []
    for i in range(count):
        u, v = (15., 25.) if i == 0 else (float(i % 97 - 10), float(i % 71 - 7))
        h = [u + .1*v, .2*u + v, .4*u + .3*v]
        rows.append([F32(x*8) for x in h] + [F32(x*16) for x in h] + [float(i), float(i % 83)])
    if count > 1:
        rows[1][-1] = -0.
    return rows


def fcs(metadata, rows):
    metadata = dict(metadata, **{'$TOT': str(len(rows))})
    text = ('|' + '|'.join(value.replace('|', '||') for pair in sorted(metadata.items()) for value in pair) + '|').encode()
    values = b''.join(struct.pack('<8f', *row) for row in rows)
    start = 58 + len(text)
    header = bytearray(b' ' * 58)
    header[:6] = b'FCS3.1'
    for offset, value in [(10, 58), (18, start-1), (26, start), (34, start+len(values)-1), (42, 0), (50, 0)]:
        header[offset:offset+8] = f'{value:>8}'.encode()
    return bytes(header) + text + values


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ROOT / 'artifacts/validation/instrument-fixtures')
    parser.add_argument('--events', type=int, default=512)
    args = parser.parse_args()
    if not 2 <= args.events <= 1_000_000:
        parser.error('--events must be between 2 and 1000000')
    args.out.mkdir(parents=True, exist_ok=True)
    rows = event_rows(args.events)
    manifest = {'origin': 'Independently generated synthetic data; no vendor serialized bytes or runtime.',
                'generator_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                'events': args.events, 'fixtures': {},
                'first_raw_row': rows[0], 'first_expected_dyes': [10., 20., 30., 50.],
                'source_bits_sha256': hashlib.sha256(b''.join(struct.pack('<8f', *row) for row in rows)).hexdigest()}
    for kind in ['a10', 'a10-gain', 'a10-old', 'quanteon', 'legacy']:
        payload = Writer().encode(snapshot(kind))
        carrier = base64.b64encode(payload).decode().replace('/', '.')
        metadata, gains, linear = metadata_for(kind, carrier)
        files = {f'instrument-{kind}.nrbf': payload,
                 f'instrument-fcs-{kind}.fcs': fcs(metadata, rows),
                 f'instrument-{kind}-metadata.json': (json.dumps(metadata, indent=2) + '\n').encode()}
        hashes = {}
        for filename, content in files.items():
            (args.out / filename).write_bytes(content)
            hashes[filename] = hashlib.sha256(content).hexdigest()
        manifest['fixtures'][kind] = {'files': hashes, 'expected_gains': dict(zip(['BL1', 'BL2', 'BL3'], gains)), 'expected_linear': linear}
    (args.out / 'instrument-fixtures.json').write_text(json.dumps(manifest, indent=2) + '\n')
    print(json.dumps({'output': str(args.out.resolve()), 'fixtures': len(manifest['fixtures']), 'events': args.events}))

if __name__ == '__main__':
    main()
