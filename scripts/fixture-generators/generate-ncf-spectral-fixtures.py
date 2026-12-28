#!/usr/bin/env python3
"""Independent synthetic NCF spectral records and stdlib normal-equation oracle.

No FlowForge numerical implementation, vendor code, or vendor bytes are loaded.
NRBF/SQLite writers are reused from independently authored fixture generators.
This is a saved-model calculation contract, not a native load-time calibration.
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
spec = importlib.util.spec_from_file_location('models', ROOT / 'scripts/generate-ncf-model-fixtures.py')
models = importlib.util.module_from_spec(spec)
spec.loader.exec_module(models)
events = models.events
Object, Primitive = events.Object, events.Primitive


class Array:
    def __init__(self, kind, values):
        self.kind, self.values = kind, values


class Writer(models.Writer):
    def node(self, value):
        if isinstance(value, Array):
            self.data.append(15)  # ArraySinglePrimitive.
            self.identity()
            self.i32(len(value.values))
            self.data.append(value.kind)
            for item in value.values:
                self.primitive(Primitive(value.kind, item))
        else:
            super().node(value)


events.Writer = Writer


def list_of(values, generic='System.String', kind=None):
    items = Array(kind, list(values) + [False if kind == 1 else 987.]) if kind else list(values) + [None]
    return Object('System.Collections.Generic.List`1[[' + generic + ', mscorlib]]',
                  _items=items, _size=Primitive(8, len(values)), _version=Primitive(8, 1))


def doubles(values):
    return list_of(values, 'System.Double', 6)


def unstains(names):
    generic = 'System.String, mscorlib],[NovoCyte.ExpClass.RefSpectras+ControlType_e, NovoExpress'
    pairs = [Object('System.Collections.Generic.KeyValuePair`2[[' + generic + ']]',
        key=name, value=events.enum('NovoCyte.ExpClass.RefSpectras+ControlType_e', 2)) for name in names]
    return Object('System.Collections.Generic.Dictionary`2[[' + generic + ']]',
        Version=Primitive(8, 1), Comparer=None, HashSize=Primitive(8, len(names)), KeyValuePairs=pairs)


def dye(name, values, normalize='BL1', af=False, owner=None):
    return dict(name=name, values=values, normalize=normalize, af=af, owner=owner)


def pulse(channels, dyes, mask=None, backgrounds=()):
    return dict(channels=channels, dyes=dyes, mask=mask, backgrounds=list(backgrounds))


def wire_pulse(p, suffix):
    if p is None:
        return None
    spectra = [Object('NovoCyte.ExpClass.RefSpectrum', _dye=d['name'],
        _dyePara=d['name'] + suffix, _dyeDisplayName=d['name'],
        _spectrum=None if d['values'] is None else doubles(d['values']),
        _normalizeChannel=d['normalize'], _emissionChannel=d['normalize'],
        _isAutoFluor=Primitive(1, d['af']), _unstainName=d['owner'],
        _flagUseQcGainCoef=Primitive(1, False)) for d in p['dyes']]
    backgrounds = [Object('NovoCyte.ExpClass.BackgroundSpectrum', _bgName=b['name'],
        _bgParaName=b['name'] + suffix, _unstainName=b['owner'],
        _spectrum=doubles(b['values']), _flagUseQcGainCoef=Primitive(1, False)) for b in p['backgrounds']]
    return Object('NovoCyte.ExpClass.RefSpectra', _channels=list_of(p['channels']),
        _channelParas=list_of([c + suffix for c in p['channels']]),
        _channelUseFlags=None if p['mask'] is None else list_of(p['mask'], 'System.Boolean', 1),
        _spectra=list_of(spectra, 'NovoCyte.ExpClass.RefSpectrum'),
        _backgroundSpectra=list_of(backgrounds, 'NovoCyte.ExpClass.BackgroundSpectrum'),
        _channelParaQcGainCoefs=None)


def wire_weights(option, entries):
    def collection(suffix):
        items = []
        for name, vals in entries.items():
            if name != 'All' and not name.endswith(suffix):
                continue
            model = None if vals is None else Object('NovoCyte.Algorithm.Unmixings.WeightModel', **{
                '_' + key: Primitive(6, value) for key, value in zip(['mfi0', 'sd0', 'cvLimit', 'alpha', 'beta'], vals)})
            items.append(Object('NovoCyte.ExpClass.ChannelWeightModel', _channel=name.removesuffix(suffix),
                                _channelPara=name, _weightModel=model))
        return Object('NovoCyte.ExpClass.ChannelWeightModels', **{'List`1+_items': items + [None],
            'List`1+_size': Primitive(8, len(items)), 'List`1+_version': Primitive(8, 1)})
    return Object('NovoCyte.ExpClass.ChannelWeightModelss',
        _useOption=events.enum('NovoCyte.ExpClass.ChannelWeightModelss+UseOption_ee', option),
        _heightChannelWeightModels=collection('-H'), _areaChannelWeightModels=collection('-A'))


def make(height=None, area=None, *, mode=2, disabled=(), owners=(), active=None,
         weight_option=0, weights=None, only=False, residual=None, mutate=None):
    refs = Object('NovoCyte.ExpClass.RefSpectras',
        _heightRefSpectra=wire_pulse(height, '-H'), _areaRefSpectra=wire_pulse(area, '-A'),
        _disableDyes=list_of(disabled), _unstainControlTypes=unstains(owners),
        _activeUnstainName=active, _flagSpectraNormalToDataPeak=Primitive(1, False),
        _isLinearGain=Primitive(1, True), _channelGains=None, _originChannelGains=None,
        _laserPowers=None, _laserPowerPercentages=None)
    comp = models.compensation(None, residual, mode)
    comp.fields['_refSpectras'] = refs
    comp.fields['_channelWeightModelss'] = wire_weights(weight_option, weights or {})
    channels, columns = [], []
    authored = [[11.25, -2.5, 43.125, 7.75], [4.5, 17.25, -8.5, 2.125], [9.25, -5.75, 6.5, 21.25], [3.75, 7.125, 19.5, -4.25]]
    for p, suffix in [(height, '-H'), (area, '-A')]:
        if p:
            for i, c in enumerate(p['channels']):
                channels.append(c + suffix)
                columns.append([x * (1.25 if suffix == '-A' else 1.) for x in authored[i]])
    channels.append('Time')
    columns.append([.2, .4, .6, .8])
    sample = models.sample(channels, columns, comp, only=channels if only else None)
    if mutate:
        mutate(refs, comp)
    recipe = dict(height=height, area=area, mode=mode, disabled=list(disabled), owners=list(owners), active=active,
                  weight_option=weight_option, weights=weights or {}, only=only)
    return sample, recipe


def weight(y, model):
    y = abs(y)
    if model is None:
        return 1. / (10. + math.sqrt(y))
    mfi, sd, cv, alpha, beta = model
    return 1. / (sd + cv * y + alpha * max(0., y - mfi) ** beta)


def solve(rows, signal, weights):
    # Independent normal-equation oracle for these small, full-rank fixtures.
    n = len(rows[0])
    normal = [[sum(w*w*r[i]*r[j] for r, w in zip(rows, weights)) for j in range(n)] for i in range(n)]
    rhs = [sum(w*w*r[i]*y for r, w, y in zip(rows, weights, signal)) for i in range(n)]
    inverse = models.inverse(normal)
    return [sum(c*y for c, y in zip(row, rhs)) for row in inverse]


def expected_pulse(p, suffix, recipe, sample_record):
    if p is None:
        return {'status': 'absent'}
    if recipe['only']:
        return {'status': 'not_applicable'}
    selected = [i for i in range(len(p['channels'])) if p['mask'] is None or p['mask'][i]]
    active_dyes = [d for d in p['dyes'] if (not recipe['owners'] or not d['af'] or d['owner'] == recipe['active'])
                  and d['name'] not in recipe['disabled'] and d['values']
                  and any(d['values'][i] > 1e-7 for i in selected)]
    if not selected or not active_dyes:
        return {'status': 'empty'}
    norms = []
    for d in active_dyes:
        original = p['channels'].index(d['normalize']) if d['normalize'] in p['channels'] else -1
        norms.append(selected.index(original) if original in selected else
                     max(range(len(selected)), key=lambda i: d['values'][selected[i]]))
    background = None
    if recipe['owners'] and recipe['active'] is not None and not any(
        d['af'] and d['owner'] == recipe['active'] and d['name'] not in recipe['disabled'] and d['values']
        for d in p['dyes']):
        background = next((b['values'] for b in p['backgrounds'] if b['owner'] == recipe['active']), None)
    bg = [background[i] for i in selected] if background else [0.] * len(selected)
    weighted = recipe['mode'] in (1, 3) and len(selected) > len(active_dyes)
    rows = [[d['values'][i] for d in active_dyes] for i in selected]
    # Retained static default forcePositive is true for both LS and WLS matrix preparation.
    rows = [[max(0., x) for x in row] for row in rows]
    offsets = [0. if weighted else bg[i] for i in norms]
    channels = [p['channels'][i] + suffix for i in selected]
    result = {'status': 'ready', 'parameters': [d['name'] + suffix for d in active_dyes],
        'selected_channels': channels, 'normalization_indices': norms, 'spectra_detector_by_dye': rows,
        'background': bg if background else None, 'output_addback': offsets,
        'effective_method': 'WLS' if weighted else 'LS', 'streams': []}
    for stream in sample_record['streams']:
        cols = {c['name']: [struct.unpack('<f', bytes.fromhex(v))[0] for v in c['restored_f32_le_words']] for c in stream['columns']}
        answers = []
        for e in range(stream['events']):
            y = [cols[c][e] for c in channels]
            wm = []
            for c in channels:
                opt, configured = recipe['weight_option'], recipe['weights']
                wm.append(None if opt == 0 else configured.get('All') if opt == 1 else configured.get(c, configured.get('All')))
            w = [weight(v, m) for v, m in zip(y, wm)] if weighted else [1.] * len(y)
            answers.append([x + o for x, o in zip(solve(rows, [v-b for v,b in zip(y,bg)], w), offsets)])
        result['streams'].append({'table': stream['table'], 'columns': [
            {'name': name, 'f64_values': [x[i] for x in answers],
             'f32_le_words': [struct.pack('<f', x[i]).hex() for x in answers]} for i, name in enumerate(result['parameters'])]})
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ROOT / 'fixtures/ncf-spectral')
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    manifest = {'origin': 'Independent authored SQLite/NRBF and Python stdlib normal-equation oracle',
        'generator_sha256': events.sha(Path(__file__).read_bytes()),
        'writer_dependencies': {Path(m.__file__).name: events.sha(Path(m.__file__).read_bytes()) for m in (models, events)},
        'comparison': {'absolute_tolerance': 0.00002, 'relative_tolerance': 0.000002,
            'note': 'SVD implementation versus independent normal equations; f32 words are oracle targets, not a bitwise parity claim'},
        'limitations': ['Synthetic records, no real acquisition or vendor runtime parity',
            'Saved model only; no gain/calibration/specimen load-time migration',
            'Residual inputs are rounded to f32 after spectral solution, then accumulated in f64',
            'Static forcePositive=true matrix preparation clamps nonpositive references for LS and WLS; no live setting observation'], 'fixtures': {}}

    def add(name, data, statuses=None, residual_spec=None):
        sample, recipe = data
        path = out / (name + '.ncf')
        records = events.create(path, [copy.deepcopy(sample)])
        blob = Writer().encode(sample['graph'])
        graph_name = name + '-sample-0.nrbf'
        (out / graph_name).write_bytes(blob)
        entry = {'sha256': events.sha(path.read_bytes()), 'samples': records,
            'graph_blobs': [{'file': graph_name, 'sha256': events.sha(blob)}], 'expected_spectral': {}}
        for key, suffix in [('height','-H'),('area','-A')]:
            status = (statuses or {}).get(key)
            entry['expected_spectral'][key] = {'status': status} if status else expected_pulse(recipe[key], suffix, recipe, records[0])
        if residual_spec:
            names, spillover = residual_spec
            operator = models.inverse(spillover)
            final = {'status': 'ready', 'parameters': names, 'operator': operator, 'streams': []}
            for stream in records[0]['streams']:
                source = {}
                for p in entry['expected_spectral'].values():
                    for st in p.get('streams', []):
                        if st['table'] == stream['table']:
                            source.update({c['name']: [struct.unpack('<f', bytes.fromhex(v))[0] for v in c['f32_le_words']] for c in st['columns']})
                inputs = [source[n] for n in names]
                cols = []
                for name, row in zip(names, operator):
                    vals = [sum(c*v[i] for c,v in zip(row, inputs)) for i in range(stream['events'])]
                    cols.append({'name': name, 'f64_values': vals, 'f32_le_words': [struct.pack('<f', x).hex() for x in vals]})
                final['streams'].append({'table': stream['table'], 'columns': cols})
            entry['expected_residual'] = final
        manifest['fixtures'][path.name] = entry

    base = pulse(['BL1','BL2','BL3'], [dye('FITC',[1.,.2,.35]), dye('PE',[.15,1.,.55], 'BL2')])
    add('ls-rectangular-height', make(height=base))
    add('wls-default-height', make(height=base, mode=3))
    signed = copy.deepcopy(base)
    signed['dyes'][0]['values'] = [1.,-.2,.35]
    add('wls-negative-reference-clamp', make(height=signed, mode=3))
    add('ls-negative-reference-clamp', make(height=signed))
    signed_square = copy.deepcopy(signed)
    signed_square['mask'] = [True,True,False]
    add('wls-square-negative-reference-clamp', make(height=signed_square, mode=3))
    add('wls-legacy-mode-one', make(height=base, mode=1))
    custom = {'All': [2.,3.,.08,.6,.5], 'BL2-H': [1.,2.,.12,.4,.75]}
    add('wls-custom-channel-fallback', make(height=base, mode=3, weight_option=2, weights=custom))
    add('wls-one-ignores-channel', make(height=base, mode=3, weight_option=1, weights=custom))
    add('wls-default-ignores-custom', make(height=base, mode=3, weight_option=0, weights=custom))
    both = copy.deepcopy(base)
    both['dyes'][0]['values'] = [1.,-.2,.35]
    rn = ['FITC-H','PE-H','FITC-A','PE-A']
    rs = [[1.,.1,.07,0.],[.2,1.,0.,.04],[0.,.03,1.,.15],[.02,0.,.1,1.]]
    residual, _ = models.matrix(rn, rs)
    add('ls-height-area-cross-residual', make(height=base, area=both, residual=residual), residual_spec=(rn,rs))
    bg = copy.deepcopy(base)
    bg['backgrounds'] = [dict(name='BG', owner='Cells1', values=[3.,5.,7.])]
    add('ls-background-addback', make(height=bg, owners=['Cells1'], active='Cells1'))
    add('wls-background-zero-addback', make(height=bg, mode=3, owners=['Cells1'], active='Cells1'))
    masked = copy.deepcopy(bg)
    masked['mask'] = [False,True,True]
    add('wls-square-mask-fallback', make(height=masked, mode=3, owners=['Cells1'], active='Cells1'))
    disabled = copy.deepcopy(base)
    disabled['dyes'].extend([dye('Disabled',[.3,.8,1.], 'BL3'), dye('Zero',[0.,0.,0.]), dye('Empty',None)])
    add('ls-disabled-empty-zero', make(height=disabled, disabled=['Disabled']))
    af = copy.deepcopy(bg)
    af['dyes'] = [af['dyes'][0], dye('AF1',[.1,.2,1.], 'BL3', True, 'Cells1'), dye('AF2',[.8,.7,.6], 'BL2', True, 'Cells2')]
    add('af-active-suppresses-background', make(height=af, owners=['Cells1','Cells2'], active='Cells1'))
    add('af-disabled-restores-background', make(height=af, disabled=['AF1'], owners=['Cells1','Cells2'], active='Cells1'))
    add('only-unmixed-no-detector-rerun', make(height=base, only=True))
    add('invalid-spectrum-width', make(height=base, mutate=lambda r,c: r.fields['_heightRefSpectra'].fields['_spectra'].fields['_items'][0].fields.update(_spectrum=doubles([1.,.2]))), {'height':'invalid'})
    add('invalid-mask-width', make(height=base, mutate=lambda r,c: r.fields['_heightRefSpectra'].fields.update(_channelUseFlags=list_of([True], 'System.Boolean', 1))), {'height':'invalid'})
    add('invalid-nonfinite-reference', make(height=base, mutate=lambda r,c: r.fields['_heightRefSpectra'].fields['_spectra'].fields['_items'][0].fields.update(_spectrum=doubles([1.,float('nan'),.2]))), {'height':'invalid'})
    add('invalid-partial-reference', make(height=base, mutate=lambda r,c: r.fields['_heightRefSpectra'].fields.pop('_channelParas')), {'height':'invalid'})
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2, allow_nan=False) + '\n')
    print(json.dumps({'out': str(out), 'fixtures': len(manifest['fixtures'])}))


if __name__ == '__main__':
    main()
