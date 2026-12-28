import test from 'node:test';
import assert from 'node:assert/strict';
import type { Workspace, Sample } from '../src/types';
import { gainRows, gainScope } from '../src/ordinary-gain-check.ts';

const channels = (...names: string[]) =>
  names.map((name) => ({ name, label: 'Same marker', range: 1e6 }));
const tube = (id: string) =>
  ({
    id,
    name: id,
    original_channels: channels('D1-A', 'D2-H'),
    compensation_state: { channels: [0, 1], method: 'compensation' },
  }) as Sample;
const native = (gain: number, detector = 'D1', linear = true) =>
  ({
    detector_channels: { 'D1-A': detector },
    channel_gains: { status: 'decoded', value: { [detector]: gain } },
    linear_gain: { status: 'decoded', value: linear },
    provenance: {
      recipe: 'ncf-native-acquisition-v1',
      diagnostics: [],
      layout: {
        gain_channels: {
          status: 'decoded',
          value: [{ name: detector, pmt_gain: { status: 'decoded', value: gain } }],
        },
      },
    },
  }) as unknown as Sample['native_acquisition'];
const record = (sample_id: string, keywords: Record<string, string> = {}) => ({ sample_id, keywords });
const pair = () => {
  const a = tube('S'),
    b = tube('T');
  const w = { samples: [a, b] } as Workspace;
  return { a, b, w, q: gainScope(w, a, undefined, ['T']) };
};
test('An exact detector mapping and decoded gain mode are required. Differences outrank unknown rows', () => {
  const { a, b, w, q } = pair();
  a.native_acquisition = native(400);
  b.native_acquisition = native(400);
  let rows = gainRows(w, q, []);
  assert.equal(rows.find((r) => r.parameter === 'D1-A')?.unknown, false);
  assert.equal(rows.find((r) => r.parameter === 'D2-H')?.unknown, true);
  for (const n of [native(401), native(400, 'D9'), native(400, 'D1', false)]) {
    b.native_acquisition = n;
    rows = gainRows(w, q, []);
    assert.equal(rows[0].parameter, 'D1-A');
    assert.equal(rows[0].different, true);
  }
});
test('No inferred physical detector or replacement with QC, calibration, defaults or aliases', () => {
  const { a, b, w, q } = pair();
  a.native_acquisition = native(400);
  b.native_acquisition = native(400);
  b.native_acquisition!.detector_channels = {};
  b.acquisition_calibration = { gains: { D1: 400 }, qc_gains: { D1: 400 } };
  assert.equal(gainRows(w, q, [])[0].to.gain, undefined);
  b.native_acquisition = native(0);
  assert.equal(gainRows(w, q, [])[0].to.gain, undefined);
  b.native_acquisition = native(200);
  b.native_acquisition!.channel_gains = { status: 'invalid', error: 'unverified' };
  assert.equal(gainRows(w, q, [])[0].to.gain, undefined);
});
test('FCS order is per source file, never active channel order or response order', () => {
  const { a, b, w, q } = pair();
  b.original_channels = channels('D2-H', 'D1-A');
  const rows = gainRows(w, q, [
    record(b.id, { $p2n: 'D1-A', $p2g: '2e0', $P2V: '310' }),
    record(a.id, { $P1N: 'D1-A', $P1G: '2', $P1V: '320' }),
  ]);
  assert.equal(rows[0].parameter, 'D1-A');
  assert.equal(rows[0].different, true);
  assert.equal(rows[0].from.voltage, 320);
  assert.equal(rows[0].to.voltage, 310);
  assert.equal(rows[0].to.gain, undefined);
  assert.equal(rows[0].unknown, true);
  assert.equal(rows[0].to.amplifier, 2);
});
test('Reject stale, missing, duplicate or extra records regardless of ordering', () => {
  const { w, q } = pair();
  for (const data of [
    [record('T')],
    [record('S'), record('S')],
    [record('T'), record('X')],
    [record('S'), record('T'), record('X')],
  ])
    assert.throws(() => gainRows(w, q, data), /Invalid sample detail scope/);
});
test('Restored basis, duplicate names, conflicting FCS keys and nonnumbers never produce invented gains', () => {
  const { a, b, w, q } = pair();
  const tags = { $P1N: 'D1-A', $P1G: '2', $P1V: '450' };
  a.source_original_channels = channels('Alias', 'D2-H');
  b.source_original_channels = channels('D1-A', 'D1-A');
  const raw = [record(a.id, tags), record(b.id, tags)];
  assert.ok(gainRows(w, q, raw).every((r) => r.from.voltage === undefined && r.to.voltage === undefined));
  delete a.source_original_channels;
  for (const extra of [
    { $p1g: '3' },
    { $P1G: '0x42' },
    { $P1G: 'Infinity' },
    { $P1G: '0' },
    { $P1N: 'Other' },
  ] as Record<string, string>[]) {
    assert.equal(
      gainRows(w, q, [record(a.id, { ...tags, ...extra }), record(b.id)])[0].from.amplifier,
      undefined,
    );
  }
});
test('Ordinary specimen copy follows the registered authority plus its single-stain and common negative samples', () => {
  const { a, b, w } = pair();
  w.samples.push(tube('donor'), tube('negative'));
  w.experiment_hierarchy = {
    name: 'x',
    nodes: [
      {
        id: 'node',
        kind: 'specimen',
        parent_id: null,
        name: 'C',
        control: { kind: 'ordinary', source_id: a.id },
        sample_ids: ['donor', a.id],
      },
    ],
  };
  a.auto_compensation = {
    input: { controls: [{ sample_id: 'donor' }], universal_negative: { sample_id: 'negative' } },
  } as Sample['auto_compensation'];
  const q = gainScope(w, undefined, 'node', [b.id]);
  assert.deepEqual(q.sources, ['S', 'donor', 'negative']);
  assert.deepEqual(q.parameters, ['D1-A', 'D2-H']);
  assert.equal(q.incomplete, false);
  assert.ok(gainScope(w, undefined, 'missing', [b.id]).incomplete);
});
test('A linked recipient includes the real source and each distinct ordinary specimen control', () => {
  const { w, a, b } = pair();
  const owner = tube('owner');
  a.compensation_source_id = 'owner';
  owner.ordinary_source = { specimen_id: 'O' };
  w.samples.push(owner, tube('A'), tube('B'));
  w.ordinary_specimens = [
    {
      id: 'O',
      aggregate: { parameters: ['D2-H', 'D1-A'] },
      config: {},
      donors: [{ sample_id: 'A' }, { sample_id: 'A' }, { sample_id: 'B' }],
    },
  ] as Workspace['ordinary_specimens'];
  const q = gainScope(w, a, undefined, [b.id]);
  assert.deepEqual(q.sources, ['S', 'owner', 'A', 'B']);
  assert.equal(gainRows(w, q, []).length, 8);
});

test('Effective gain defaults without an explicit acquisition record remain unknown', () => {
  const { w, a, b, q } = pair();
  a.native_acquisition = native(500);
  b.native_acquisition = native(500);
  const recorded = {
    kind: 'fcs_native_acquisition_v1',
    instrument_path: 'decoded_native_snapshot',
    acquisition: { gain_records: [{ stored_setting: 500, affected_detectors: ['D1'] }] },
  };
  a.native_acquisition!.provenance = recorded;
  b.native_acquisition!.provenance = { ...recorded, acquisition: { gain_records: [] } };
  let row = gainRows(w, q, []).find((r) => r.parameter === 'D1-A')!;
  assert.equal(row.from.gain, 500);
  assert.equal(row.to.gain, undefined);
  assert.ok(row.unknown);
  b.native_acquisition!.provenance = {
    recipe: 'ncf-native-acquisition-v1',
    diagnostics: ['linear gain mode: serialized field absent'],
    layout: {
      gain_channels: { status: 'decoded', value: [{ name: 'D1', pmt_gain: { status: 'missing' } }] },
    },
  };
  row = gainRows(w, q, []).find((r) => r.parameter === 'D1-A')!;
  assert.equal(row.to.gain, undefined);
  assert.equal(row.to.linear, undefined);
});
