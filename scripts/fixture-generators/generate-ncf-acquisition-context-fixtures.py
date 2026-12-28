#!/usr/bin/env python3
"""Author acquisition settings and independent calibrated spectral oracles.

Only independently authored SQLite/NRBF helpers are imported. No vendor bytes,
vendor runtime, or production parser/solver contributes expected results.
"""
import argparse
import copy
import importlib.util
import json
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('metadata', ROOT / 'scripts/generate-ncf-spectral-metadata-fixtures.py')
metadata = importlib.util.module_from_spec(spec)
spec.loader.exec_module(metadata)
events, spectral, models, groups = metadata.events, metadata.spectral, metadata.models, metadata.groups
Object, Primitive = metadata.Object, metadata.Primitive


class Writer(events.Writer):
    def primitive(self, value):
        if value.kind == 11:
            self.data.extend(struct.pack('<f', value.value))
        else:
            super().primitive(value)


events.Writer = Writer


def boolean(value):
    return Primitive(1, value)


def instrument(kind, firmware='5.2.0'):
    ids = [19, 20, 21] if kind == 'a10' else [0, 1, 5]
    pmts = []
    for i, identity in enumerate(ids):
        pmts.append(Object('NovoCyte.SysClass.PMTInfo',
            _id=Primitive(8, identity), _defaultVoltage=Primitive(11, [.125, .25, .5][i]),
            _defaultVoltageForCyte2=spectral.Array(11, [5. + i]),
            _minVoltageForCyte2=spectral.Array(11, [0.]),
            _maxVoltageForCyte2=spectral.Array(11, [10.]),
            _defaultGainForA10=spectral.Array(11, [256. * (i + 1)])))
    lasers = [Object('NovoCyte.SysClass.LaserInfo', _id=Primitive(8, 1), _location=Primitive(8, 1),
                     _power=Primitive(11, 143.))]
    return Object('NovoCyte.SysClass.CytometerInfo',
        _forCyte2=boolean(kind != 'legacy'),
        _novoCyteType=Primitive(8, {'legacy': 1, 'modern': 2, 'a10': 5}[kind]),
        _systemInformation=['synthetic', '', '', '', '', '', firmware],
        _pmtConfig=Object('NovoCyte.SysClass.PMTConfig', _list=pmts),
        _laserConfig=Object('NovoCyte.SysClass.LaserConfig', _list=lasers),
        _fscTriggerLaserLocation=Primitive(8, 1), _sscTriggerLaserLocation=Primitive(8, 1))


def laser(identity, maximum, percentage):
    return Object('NovoCyte.ExpClass.LaserPowerSetting', _id=Primitive(8, identity),
        _maxPower=Primitive(6, maximum), _powerPercentage=Primitive(6, percentage))


def qc_row(parameter, coefficient, nan_ratio=False):
    ratio = float('nan') if nan_ratio else 2.
    return Object('NovoCyte.ExpClass.QcGainCoefInfoItem', _channelPara=parameter,
        _gain=Primitive(6, 100.), _mfi=Primitive(6, coefficient * (100. if nan_ratio else 200.)),
        _lotRatio=Primitive(6, ratio))


def acquire(sample, kind, defaults, firmware, qc_mode, visibility, changed_laser):
    graph = sample['graph']
    graph.fields['_cytometerInfo'] = instrument(kind, firmware)
    sample['a10'] = kind == 'a10'
    graph.fields.update(_isLinearGain=boolean(kind != 'legacy'), _pmtGainInVolts=boolean(True),
        _pmtGainIsGain=boolean(True))
    values = ([0., 0., 0.] if defaults else [.25, .5, .75]) if kind == 'legacy' else (
        [-1., -1., -1.] if defaults else [236., 119., 120.])
    rows = [Object('NovoCyte.ExpClass.FLChannel', _id=Primitive(8, i + 1),
        _name=None if i == 0 else 'BL' + str(i + 1), _sourceType=Primitive(8, 0),
        _pmtGain=Primitive(11, value), _enableHeight=boolean(True), _enableWidth=boolean(True),
        _skip=boolean(False)) for i, value in enumerate(values)]
    graph.fields['_flChannelConfig'] = Object('NovoCyte.ExpClass.FLChannelConfig',
        Null=boolean(False), _isDyeSourceType=boolean(False),
        _list=models.list_of(rows, 'NovoCyte.ExpClass.FLChannel'),
        _unCheckedLasers=models.list_of([events.enum('NovoCyte.ExpClass.Laser', 0)], 'NovoCyte.ExpClass.Laser'))
    parameters = graph.fields['_parameters'].fields['List`1+_items']
    for p in parameters:
        if not isinstance(p, Object):
            continue
        name = p.fields['_name']
        identity = int(name[2]) if name.startswith('BL') else 0
        p.fields['_flChannelID'] = Primitive(8, identity)
        if name.startswith('BL3') and visibility in ('hidden', 'skipped'):
            p.fields['_available' if visibility == 'hidden' else '_skip'] = boolean(visibility != 'hidden')
    laser_rows = [laser(1, 143., .5 if changed_laser else .75), laser(0, 99., .2), laser(-1, 88., .3)]
    graph.fields['_laserPowerSettings'] = Object('NovoCyte.ExpClass.LaserPowerSettings', **{
        'List`1+_items': laser_rows + [None], 'List`1+_size': Primitive(8, len(laser_rows))})
    qc_values = {f'BL{i + 1}-{suffix}': float(v) for suffix, vals in [('H', [2, 3, 4]), ('A', [4, 3, 2])]
                 for i, v in enumerate(vals)}
    qc_rows = [qc_row(name, coef, nan_ratio=index % 2 == 0) for index, (name, coef) in enumerate(qc_values.items())]
    if qc_mode == 'incomplete':
        qc_rows.pop()
    elif qc_mode == 'duplicate':
        qc_rows.append(copy.deepcopy(qc_rows[0]))
    elif qc_mode == 'zero-gain':
        qc_rows[0].fields['_gain'] = Primitive(6, 0.)
    graph.fields['_qcGainCoefInfo'] = None if qc_mode == 'null' else Object('NovoCyte.ExpClass.QcGainCoefInfo',
        _qcLotId='Independently authored lot', _qcGainCoefInfoItems=models.list_of(qc_rows, 'NovoCyte.ExpClass.QcGainCoefInfoItem'))
    if kind == 'legacy':
        gains = [125., 250., 500.] if defaults else [250., 500., 750.]
    elif not defaults:
        gains = [236., 119., 120.]
    elif kind == 'a10' and firmware >= '5.2.0':
        gains = [256., 512., 768.]
    else:
        gains = [500., 600., 700.]
    gains = {f'BL{i + 1}': v for i, v in enumerate(gains) if i != 2 or visibility == 'all'}
    selected = {p: [f'BL{i}-{s}' for i in range(1, 4) if i != 3 or visibility != 'skipped']
                for p, s in [('height', 'H'), ('area', 'A')]}
    qc = None if qc_mode in ('null', 'incomplete') else {
        pulse: {name: qc_values[name] for name in names} for pulse, names in selected.items()}
    return dict(linear_gain=kind != 'legacy', channel_gains=gains, selected_parameters=selected,
        qc=qc, qc_fallback=qc is None,
        laser_powers={'nm488': 71.5 if changed_laser else 107.25},
        laser_power_percentages={'nm488': .5 if changed_laser else .75})


def calibrated_recipe(recipe, expected, source_calibration):
    result = copy.deepcopy(recipe)
    old = source_calibration['calibration']['channel_gains']['value']
    for pulse in ['height', 'area']:
        old_qc = source_calibration[pulse]['channel_parameter_qc_gain_coefficients'].get('value')
        new_qc = old_qc if expected['qc_fallback'] else expected['qc'][pulse]
        channels = result[pulse]['channels']
        suffix = '-H' if pulse == 'height' else '-A'
        complete_qc = expected['linear_gain'] and old_qc is not None and new_qc is not None and all(c + suffix in new_qc for c in channels)
        raw_factors = []
        qc_factors = []
        for c in channels:
            if c not in expected['channel_gains']:
                raw_factors.append(0.)
                qc_factors.append(0.)
                continue
            new = expected['channel_gains'][c]
            raw_factors.append(new / old[c] if expected['linear_gain'] else 10. ** ((new - old[c]) / 500.))
            qc_factors.append(new * new_qc[c + suffix] / (old[c] * old_qc[c + suffix]) if complete_qc else 0.)
        for index, dye in enumerate(result[pulse]['dyes']):
            use_qc = source_calibration[pulse]['spectra'][index]['calibration']['use_qc_gain_coefficients']['value'] and complete_qc
            factors = qc_factors if use_qc else raw_factors
            vals = [x * f for x, f in zip(dye['values'], factors)]
            normalize = channels.index(dye['normalize'])
            dye['values'] = [x / vals[normalize] for x in vals]
        for background in result[pulse]['backgrounds']:
            background['values'] = [x * f for x, f in zip(background['values'], raw_factors)]
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ROOT / 'fixtures/ncf-acquisition-context')
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    manifest = dict(origin='Independent acquisition carriers and Python normal-equation oracle',
        generator_sha256=events.sha(Path(__file__).read_bytes()),
        writer_dependencies={Path(m.__file__).name: events.sha(Path(m.__file__).read_bytes()) for m in
                             (metadata, metadata.controls, groups, spectral, models, events)},
        limitations=['Synthetic archives do not demonstrate native runtime or real acquisition compatibility',
            'Physical laser power is maximum times saved fractional percentage, with no division by 100',
            'No caller or machine instrument context is substituted for missing source evidence'], fixtures={})

    def add(name, kind='modern', defaults=False, firmware='5.2.0', qc_mode='complete', visibility='all', changed_laser=False, reference_missing=None):
        sample, source_model = metadata.spectral_sample(7, 91)
        effective = acquire(sample, kind, defaults, firmware, qc_mode, visibility, changed_laser)
        # Match saved calibration to physical laser identity; old metadata's
        # arbitrary display label would correctly invalidate the spectrum.
        for slot in ['_refSpectras', '_controlRefSpectras']:
            refs = sample['graph'].fields['_compensation'].fields[slot]
            refs.fields['_laserPowers'] = metadata.dictionary({'nm488': 107.25})
            refs.fields['_laserPowerPercentages'] = metadata.dictionary({'nm488': .75})
            refs.fields['_isLinearGain'] = boolean(kind != 'legacy')
            if reference_missing == 'qc':
                for pulse in ['height', 'area']:
                    refs.fields['_' + pulse + 'RefSpectra'].fields.pop('_channelParaQcGainCoefs')
            elif reference_missing == 'lasers':
                refs.fields.pop('_laserPowers')
                refs.fields.pop('_laserPowerPercentages')
            elif reference_missing == 'gains':
                refs.fields.pop('_channelGains')
        source_model['applied']['calibration']['linear_gain']['value'] = kind != 'legacy'
        if reference_missing == 'qc':
            for pulse in ['height', 'area']:
                source_model['applied'][pulse]['channel_parameter_qc_gain_coefficients'] = dict(status='missing')
        sample['name'] = 'Acquisition ' + name
        path = out / (name + '.ncf')
        record = events.create(path, [sample])[0]
        case = dict(sha256=events.sha(path.read_bytes()), source=record,
            authored=dict(kind=kind, defaults=defaults, firmware=firmware, qc_mode=qc_mode, visibility=visibility,
                          reference_missing=reference_missing),
            effective=effective, status='error' if qc_mode in ('duplicate', 'zero-gain') else 'unavailable' if changed_laser else 'ready')
        if case['status'] == 'ready':
            recipe = copy.deepcopy(source_model['applied_recipe']) if reference_missing == 'gains' else calibrated_recipe(
                source_model['applied_recipe'], effective, source_model['applied'])
            case['calibrated_recipe'] = recipe
            case['expected_spectral'] = {p: spectral.expected_pulse(recipe[p], suffix, recipe, record)
                for p, suffix in [('height', '-H'), ('area', '-A')]}
            case['expected_residual'] = groups.residual_oracle(case['expected_spectral'], record,
                source_model['residual_parameters'], source_model['applied_residual'])
        manifest['fixtures'][path.name] = case

    add('modern-explicit-qc')
    add('modern-default-qc', defaults=True)
    add('a10-new-default-qc', kind='a10', defaults=True)
    add('a10-old-default-qc', kind='a10', defaults=True, firmware='5.1.9')
    add('a10-explicit-qc', kind='a10')
    add('legacy-explicit-qc', kind='legacy')
    add('legacy-default-qc', kind='legacy', defaults=True)
    for mode in ['null', 'incomplete', 'duplicate', 'zero-gain']:
        add('qc-' + mode, qc_mode=mode)
    add('parameters-hidden', visibility='hidden')
    add('parameters-skipped', visibility='skipped')
    add('physical-laser-changed', changed_laser=True)
    add('reference-qc-missing', reference_missing='qc', qc_mode='null')
    add('reference-lasers-missing', reference_missing='lasers')
    add('reference-gains-missing', reference_missing='gains')
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True, allow_nan=False) + '\n')
    print(json.dumps(dict(fixtures=len(manifest['fixtures']), output=str(out))))


if __name__ == '__main__':
    main()
