import { test } from 'node:test';
import { autoGatePlan, matchesAutoGates } from '../src/auto-gates.ts';
import type { AutoGatePreview, AutoCompensationInput } from '../src/auto-compensation-types';
import assert from 'node:assert/strict';
import {
  acceptCandidates,
  matchedPreview,
  controlGateMatch,
  controlMatchPlan,
  controlReadiness,
  emptyControl,
  fileMatches,
  importControls,
  missingChannels,
  pulseOf,
  reviewCandidates,
  selectParameters,
  type ImportRow,
} from '../src/auto-control-import.ts';
import type { Sample, Workspace } from '../src/types';

const names = ['B525-A', 'Y585-A'];
const sample = (id: string, name: string, channels = names) =>
  ({
    id,
    name,
    events: 42,
    original_channels: channels.map((name) => ({ name, label: '', range: 65536 })),
  }) as Sample;
const rows = names.map((parameter) => emptyControl(parameter));
const one = sample('s1', 'control-B525.fcs'),
  two = sample('s2', 'Control_y585_A.FCS', names.slice().reverse());

test('detector tokens are pulse-specific and never match substrings, unstained or related tandems', () => {
  const parameters = ['FL1-A', 'FL1-H', 'FL11-A', 'PE-A', 'PE-Cy7-A'];
  assert.deepEqual(fileMatches('sample-FL1.fcs', parameters), ['FL1-A', 'FL1-H']);
  assert.deepEqual(fileMatches('S01-FL1_HEIGHT.FCS', parameters), ['FL1-H']);
  assert.deepEqual(fileMatches('FL11.fcs', parameters), ['FL11-A']);
  assert.deepEqual(fileMatches('PE-Cy7.fcs', parameters), ['PE-Cy7-A']);
  assert.deepEqual(fileMatches('PE-Cy7.fcs', ['PE-A']), []);
  for (const name of [
    'Unstained_FL1.fcs',
    '未染-FL1.fcs',
    'sample-FL123.fcs',
    'FMO-PE.fcs',
    'sample-APC.fcs',
  ])
    assert.deepEqual(fileMatches(name, parameters), []);
});
test('only a unique, compatible, unassigned donor is suggested; original names survive display renames', () => {
  const missing = sample('missing', 'B525.fcs', ['B525-A']);
  const duplicate = sample('dup', 'B525.fcs', ['B525-A', 'Y585-A', 'Y585-A']);
  assert.deepEqual(missingChannels(duplicate, names), ['Y585-A']);
  const donors = [
    missing,
    duplicate,
    { ...one, sourceName: one.name, name: 'Renamed' },
    two,
    sample('target', 'Y585.fcs'),
    { ...two, id: 'unmixed', fcs_only_unmixed: true },
  ];
  const review = reviewCandidates(donors, rows, 'target');
  assert.deepEqual(
    review.map((row) => row.initial),
    ['s1', 's2'],
  );
  assert.deepEqual(
    rows.map((row) => row.sample_id),
    ['', ''],
  );
  const accepted = acceptCandidates(rows, review, { 'B525-A': 's1', 'Y585-A': 'missing' });
  assert.deepEqual(
    accepted.map((row) => [row.sample_id, row.negative_gate_id, row.positive_gate_id]),
    [
      ['s1', null, ''],
      ['', null, ''],
    ],
  );
  assert.deepEqual(
    reviewCandidates(donors, accepted, 'target', 's2').map((row) => row.initial),
    [''],
  );
  assert.deepEqual(acceptCandidates(accepted, review, { 'B525-A': 's2' }), accepted);
});
test('several files per channel or several channels in one file require an explicit decision', () => {
  const mixed = sample('both', 'B525-Y585.fcs');
  assert.deepEqual(
    reviewCandidates([mixed], rows, 'target').map((row) => row.initial),
    ['', ''],
  );
  assert.deepEqual(
    reviewCandidates([one, { ...one, id: 's3' }, two], rows, 'target').map((row) => row.initial),
    ['', 's2'],
  );
  assert.deepEqual(
    reviewCandidates(
      [sample('d', 'FL1.fcs', ['FL1-A', 'FL1-H'])],
      ['FL1-A', 'FL1-H'].map((n) => emptyControl(n)),
      't',
    ).map((row) => row.initial),
    ['', ''],
  );
});
test('A/H selection retains exact rows without cross-assigning pulse or population IDs', () => {
  assert.deepEqual(['Y-H', 'Y height', 'Y_A', 'Y-Area', 'Y-W'].map(pulseOf), [
    'height',
    'height',
    'area',
    'area',
    undefined,
  ]);
  const row = { ...rows[0], sample_id: 's1', positive_gate_id: 'p', negative_gate_id: 'n' };
  const saved = new Map([[row.parameter, row]]);
  assert.deepEqual(selectParameters(['B525-H'], saved, 'mean'), [emptyControl('B525-H', 'mean')]);
  assert.deepEqual(selectParameters(['B525-A'], saved, 'mean'), [row]);
});
const files = ['s1.fcs', 'bad.fcs', 's2.FCS'].map((name) => new File([], name));
const workspace = { active_id: 'target', samples: [sample('target', 'sample.fcs')] } as Workspace;
test('a malformed file does not stop later atomic appends; restore the target only after the last file', async () => {
  const order: string[] = [],
    updates: ImportRow[][] = [];
  let view = workspace;
  const result = await importControls(
    files,
    workspace,
    'target',
    async (file) => {
      order.push(file.name);
      if (file === files[1]) throw Error('Invalid FCS');
      const added = file === files[0] ? one : two;
      view = { ...view, active_id: added.id, samples: [...view.samples, added] };
      return view;
    },
    async (id) => {
      order.push(id);
      return { ...view, active_id: id };
    },
    (rows) => updates.push(rows),
    () => false,
  );
  assert.deepEqual(order, ['s1.fcs', 'bad.fcs', 's2.FCS', 'target']);
  assert.deepEqual(
    result.rows.map((r) => r.state),
    ['loaded', 'failed', 'loaded'],
  );
  assert.deepEqual(
    result.rows.map((r) => r.sampleId),
    ['s1', undefined, 's2'],
  );
  assert.equal(result.rows[1].error, 'Invalid FCS');
  assert.deepEqual(
    updates[0].map((r) => r.state),
    ['reading', 'queued', 'queued'],
  );
  assert.deepEqual(result.view.samples, [...workspace.samples, one, two]);
  assert.equal(result.view.active_id, 'target');
  assert.equal(workspace.samples.length, 1);
});
test('stop between files preserves successes; a failed target restoration still returns the current workspace', async () => {
  let stopped = false;
  const result = await importControls(
    files,
    workspace,
    'target',
    async () => {
      stopped = true;
      return { ...workspace, active_id: one.id, samples: [...workspace.samples, one] };
    },
    async () => {
      throw Error('unavailable');
    },
    () => {},
    () => stopped,
  );
  assert.deepEqual(
    result.rows.map((r) => r.state),
    ['loaded', 'skipped', 'skipped'],
  );
  assert.equal(result.restoreError, 'unavailable');
  assert.equal(result.view.active_id, one.id);
});
test('unsupported extensions and unidentifiable inserts cannot become proposed files', async () => {
  const result = await importControls(
    [new File([], 'bad.txt'), ...files.slice(0, 1)],
    workspace,
    'target',
    async () => workspace,
    async () => {
      throw Error('no selection expected');
    },
    () => {},
    () => false,
  );
  assert.deepEqual(
    result.rows.map((r) => r.error),
    ['autoComp.notFcs', 'autoComp.unresolvedImport'],
  );
  assert.equal(result.restoreError, '');
  assert.equal(result.view, workspace);
});

test('marker differences require a manual choice even for one exact detector name', () => {
  const target = sample('target', 'panel.fcs');
  target.original_channels[0].label = 'CD3';
  const donor = sample('s1', 'B525.FCS');
  donor.original_channels[0].label = 'CD4';
  const [proposed] = reviewCandidates([donor], rows, 'target', undefined, target);
  assert.equal(proposed.initial, '');
  assert.equal(proposed.marker, 'CD3');
  assert.equal(proposed.options[0].label, 'CD4');
  assert.equal(proposed.options[0].markerMismatch, true);
  donor.original_channels[0].label = 'CD3';
  assert.equal(reviewCandidates([donor], rows, 'target', undefined, target)[0].initial, 's1');
});

function gated(base: Sample): Sample {
  const parameter = base === one ? names[0] : names[1];
  return {
    ...base,
    // Names and order deliberately contradict the explicit roles.
    gates: [
      { id:'p', name:'Negative', count:20 },
      { id:'n', name:'Positive', count:19 },
      { id:'other', name:'Positive 2', count:1 },
    ] as Sample['gates'],
    control_gate_groups: [{
      id:'set',
      input:{ sample_id:base.id, source_parameter:parameter, mode:'area', shared_negative:false },
      generator_version:'test', plot_ids:['plot'], manual_gate_ids:['p'], main_gate_id:null,
      negative_gate_id:'n', positive_gate_id:'p',
    }],
  };
}

test('only exact, unique ordinary gate roles are reused, never names, positions or stale references', () => {
  const s = gated(one);
  const check = (d: Sample) => controlGateMatch(d,names[0],[d]);
  assert.deepEqual(check(s), {kind:'generated', pair:{negative_gate_id:'n',positive_gate_id:'p'}});
  assert.equal(check({...s, control_gate_groups:[]}).kind,'review');
  const group = s.control_gate_groups![0];
  for (const patch of [
    {sample_id:'s2'}, {source_parameter:'B525-H'}, {mode:'height' as const},
    {purpose:'spectral_stain' as const}, {shared_negative:true},
  ]) assert.equal(check({...s,control_gate_groups:[{...group,input:{...group.input,...patch}}]}).kind,'review');
  for (const patch of [
    {positive_gate_id:'gone'}, {negative_gate_id:'p'}, {negative_gate_id:null},
  ]) assert.equal(check({...s,control_gate_groups:[{...group,...patch}]}).kind,'review');
  assert.equal(check({...s,gates:s.gates.map(g => ({...g,available:false}))}).kind,'review');
  assert.equal(check({...s,gates:s.gates.map(g => ({...g,count:0}))}).kind,'review');
  assert.equal(check({...s,fcs_detector_spectral:true}).kind,'review');
  assert.equal(check({...s,control_gate_groups:[group,{...group,id:'more',positive_gate_id:'other'}]}).kind,'review');
});

test('a prior setup must refer to the exact donor and parameter and agree with other role evidence', () => {
  const d = {...gated(one),control_gate_groups:[]};
  const binding = {...rows[0],sample_id:d.id,positive_gate_id:'p',negative_gate_id:'n'};
  const source: Sample = {
    ...sample('owner','Owner.fcs'),
    auto_compensation:{input:{target_sample_id:'owner',controls:[binding]},status:'valid',report:null,
      automatic_model:null,error:null,manual_parameters:[]},
  };
  const check = () => controlGateMatch(d,names[0],[source,d]);
  assert.deepEqual(check(), {kind:'setup',pair:{positive_gate_id:'p',negative_gate_id:'n'}});
  const prior = source.auto_compensation!;
  prior.status = 'invalid';
  assert.equal(check().kind,'review');
  prior.status = 'valid';
  prior.input.universal_negative = {sample_id:'blank',gate_id:'main'};
  assert.equal(check().kind,'review');
  assert.deepEqual(controlGateMatch(d,names[0],[source,d],prior.input.universal_negative),
    {kind:'setup',pair:{positive_gate_id:'p',negative_gate_id:null}});
  prior.input.universal_negative = null;
  binding.parameter = names[1];
  assert.equal(check().kind,'review');
  binding.parameter = names[0];
  binding.positive_gate_id = 'other';
  assert.equal(controlGateMatch(gated(one),names[0],[source,d]).kind,'review');
  binding.sample_id = 'other';
  assert.equal(check().kind,'review');
});

test('proposed preview uses matching exact controls, keeps manual rows and stops on repeated or partial choices', () => {
  const donors = [gated(one),gated(two)];
  const manual = {...rows[0], sample_id:'s1', positive_gate_id:'other', negative_gate_id:'n',statistic:'mean' as const};
  const base = [manual, rows[1]];
  const candidates = reviewCandidates(donors,base,'target',undefined,undefined,true);
  const plan = (id:string) => controlMatchPlan(base,candidates,{[names[1]]:id},donors,names);
  const accepted = plan('s2');
  assert.ok(accepted.canPreview);
  assert.equal(accepted.next[0],manual);
  assert.deepEqual(accepted.next[1],{...rows[1],sample_id:'s2',negative_gate_id:'n',positive_gate_id:'p'});
  assert.equal(base[1].sample_id,'');
  assert.equal(plan('s1').canConfirm,false);
  assert.equal(plan('s1').canPreview,false);
  assert.equal(plan('missing').canPreview,false);
  assert.equal(plan('').canConfirm,false);
  assert.equal(controlReadiness(accepted.next,donors,names,{sample_id:'blank',gate_id:'gone'}).valid,false);
  assert.equal(controlReadiness(accepted.next,donors,names.slice(1)).valid,false);
  assert.equal(controlReadiness(accepted.next.slice(0,1),donors,names).valid,false);
});

test('offer gate generation only on confirmed new empty rows, leave unrelated gate sets for manual review', () => {
  const d1 = {...one,gates:[]}, d2 = {...two,gates:[]};
  const choices = {[names[0]]:'s1',[names[1]]:'s2'};
  const plan = (donors:Sample[]) => controlMatchPlan(rows,reviewCandidates(donors,rows,'target'),choices,donors,names);
  const blank = plan([d1,d2]);
  assert.ok(!blank.canPreview && blank.canConfirm);
  assert.deepEqual(blank.generate,[{sampleId:'s1',parameter:names[0]},{sampleId:'s2',parameter:names[1]}]);
  assert.equal(plan([d1,{...gated(two),control_gate_groups:[]}]).generate.length,1);
  assert.ok(plan([gated(one),gated(two)]).canPreview);
  const renamed = {...d2,name:'Custom.fcs'};
  const manual = reviewCandidates([d1,renamed],rows,'target',undefined,undefined,true);
  assert.equal(manual[1].initial,'');
  assert.equal(manual[0].initial,'s1');
  assert.equal(controlMatchPlan(rows,manual,choices,[d1,renamed],names).generate.length,2);
});

test('batch plans combine assigned tubes and explicit roles, never guess an unrelated gate or overwrite a manual side', () => {
  const assigned = rows.map((r,i)=>({...r,sample_id:[one.id,two.id][i]}));
  const a = gated(one), b = {...two,gates:[]};
  const auto = autoGatePlan(assigned,[a,b], names)!;
  assert.equal(auto.missing,1);
  assert.deepEqual(auto.rows[0],{...assigned[0],negative_gate_id:'n',positive_gate_id:'p'});
  assert.equal(assigned[0].positive_gate_id,'');
  const unrelated = {...a,control_gate_groups:[]};
  assert.equal(autoGatePlan(assigned,[unrelated,b],names),undefined);
  const manual = {...assigned[0],statistic:'mean' as const,positive_gate_id:'other'};
  const half = autoGatePlan([manual,assigned[1]],[unrelated,b],names)!;
  assert.equal(half.missing,2);
  assert.deepEqual(half.rows[0],manual);
  assert.equal(autoGatePlan([manual,assigned[1]],[a,b],names),undefined);
  assert.equal(autoGatePlan([{...manual,positive_gate_id:'gone'},assigned[1]],[unrelated,b],names),undefined);
  assert.equal(autoGatePlan([assigned[0],{...assigned[1],sample_id:one.id}],[a,b],names),undefined);
  assert.equal(autoGatePlan([assigned[0],rows[1]],[a,b],names),undefined);
  assert.equal(autoGatePlan(assigned,[a,gated(two)],names)?.missing,0);
});

test('batch Main is requested only for an explicitly selected empty shared tube, hidden negatives stay in the draft', () => {
  const assigned = rows.map((r,i)=>({...r,sample_id:[one.id,two.id][i], negative_gate_id:'manual'}));
  const blank = {...sample('s3','Unstained.fcs'),gates:[]};
  const shared = {sample_id:blank.id,gate_id:''};
  const donors = [{...one,gates:[]},{...two,gates:[]},blank];
  const plan = autoGatePlan(assigned,donors,names,shared)!;
  assert.equal(plan.missing,3);
  assert.deepEqual(plan.rows.map(r=>r.negative_gate_id),[null,null]);
  assert.deepEqual(assigned.map(r=>r.negative_gate_id),['manual','manual']);
  assert.equal(autoGatePlan(assigned,donors,names,{...shared,sample_id:''}),undefined);
  assert.equal(autoGatePlan(assigned,donors,names,{...shared,sample_id:one.id}),undefined);
  const existing = [...donors.slice(0,2),{...blank,gates:gated(one).gates}];
  assert.equal(autoGatePlan(assigned,existing,names,shared),undefined);
  assert.equal(autoGatePlan(assigned,existing,names,{...shared,gate_id:'p'})?.missing,2);
});

test('batch results must resolve the exact target, row roles, aggregation and proposal identity',()=>{
  const a = {...rows[0],sample_id:one.id,positive_gate_id:'manual',negative_gate_id:'n'};
  const b = {...rows[1],sample_id:two.id};
  const input:AutoCompensationInput={target_sample_id:'target',controls:[a,b]};
  const resolved = [a,{...b,positive_gate_id:'newPos',negative_gate_id:'newNeg'}];
  const result = {
    base:'example',input:{...input,controls:resolved},
    rows:[{sample_id:one.id,parameter:a.parameter,proposal:null},
      {sample_id:two.id,parameter:b.parameter,proposal:{input:{sample_id:two.id,source_parameter:b.parameter}}}],
    report:{channels:names,matrix:[[1,.1],[.2,1]],
      populations:resolved.map(r=>({...r,negative_sample_id:r.sample_id}))},
  } as unknown as AutoGatePreview;
  assert.ok(matchesAutoGates(input,result));
  for (const patch of [
    (r:AutoGatePreview)=>{r.base='';},
    (r:AutoGatePreview)=>{r.input.target_sample_id='other';},
    (r:AutoGatePreview)=>{r.input.controls[0].positive_gate_id='newPos';},
    (r:AutoGatePreview)=>{r.rows[1].proposal=null;},
    (r:AutoGatePreview)=>{r.report.populations[0].negative_sample_id='other';},
    (r:AutoGatePreview)=>{r.report.matrix[0][0]=NaN;},
    (r:AutoGatePreview)=>{r.rows[1].proposal!.input.source_parameter='Other';},
    (r:AutoGatePreview)=>{r.input.controls[1].statistic='mean';},
  ]) {
    const stale=structuredClone(result);
    patch(stale);
    assert.equal(matchesAutoGates(input,stale),false);
  }
});

test('shared Main replies cannot substitute a negative gate from a stained sample',()=>{
  const controls=rows.map((r,i)=>({...r,sample_id:[one.id,two.id][i],positive_gate_id:'selected'}));
  const blank={sample_id:'blank',gate_id:''};
  const input:AutoCompensationInput={target_sample_id:'target',controls,universal_negative:blank};
  const result = {
    base:'example',input:{...input,universal_negative:{sample_id:'blank',gate_id:'main'}},
    rows:[...controls.map(c=>({sample_id:c.sample_id,parameter:c.parameter,proposal:null})),
      {sample_id:'blank',parameter:null,proposal:{input:{sample_id:'blank'},main:{raw_vertices:[[0,0],[0,2],[2,0]]}}}],
    report:{channels:names,matrix:[[1,.1],[.2,1]],
      populations:controls.map(r=>({...r,negative_gate_id:'main',negative_sample_id:'blank'}))},
  } as unknown as AutoGatePreview;
  assert.ok(matchesAutoGates(input,result));
  result.report.populations[1].negative_sample_id=one.id;
  assert.equal(matchesAutoGates(input,result),false);
  result.report.populations[1].negative_sample_id='blank';
  result.rows[2].proposal=null;
  assert.equal(matchesAutoGates(input,result),false);
});

test('matching shortcut only previews complete explicit roles on a fresh target', () => {
  const target=sample("target","untreated.fcs");
  const a=gated(one), b=gated(two);
  const original=structuredClone([target,a,b]);
  const preview=matchedPreview(target,[target,a,b],names);
  assert.deepEqual(preview?.map(c=>[c.sample_id,c.positive_gate_id,c.negative_gate_id]),[["s1","p","n"],["s2","p","n"]]);
  assert.deepEqual([target,a,b],original);
  for (const list of [[target,a],[target,a,a,b],[a,b],[target,a,b,{...a,id:"another"}],
      [target,a,{...b,control_gate_groups:[]}],[target,a,{...b,gates:[]}],
      [target,a,{...b,name:"Control_B525_Y585.fcs"}]]) {
    assert.equal(matchedPreview(target,list,names),undefined);
  }
  for (const protectedTarget of [{...target,compensation_source_id:"s2"},
    {...target,auto_compensation:{status:"invalid"} as Sample["auto_compensation"]}]) {
    assert.equal(matchedPreview(protectedTarget,[protectedTarget,a,b],names),undefined);
  }
});

test('main shortcut proposes missing controls in detector order and retains an assigned pair verbatim', () => {
  const target = sample('target', 'Target.fcs');
  const a = { ...one, gates: [] }, b = { ...two, gates: [] };
  const donors = [b, target, a];
  const original = structuredClone(donors);
  // The explicit match command still opens its assignment review.
  assert.equal(matchedPreview(target, donors, names), undefined);
  const proposed = matchedPreview(target, donors, names, true)!;
  assert.deepEqual(proposed, rows.map((row, i) => ({ ...row, sample_id: [a.id, b.id][i] })));
  assert.equal(autoGatePlan(proposed, donors, names)?.missing, 2);
  assert.deepEqual(donors, original);

  const explicit = gated(one);
  const mixed = [target, explicit, b];
  const previous = structuredClone(mixed);
  const partial = matchedPreview(target, mixed, names, true)!;
  assert.deepEqual(partial, [{ ...proposed[0], positive_gate_id: 'p', negative_gate_id: 'n' }, proposed[1]]);
  assert.deepEqual(autoGatePlan(partial, mixed, names), { rows: partial, missing: 1 });
  assert.deepEqual(mixed, previous);
  const ready = [target, explicit, gated(two)];
  assert.deepEqual(matchedPreview(target, ready, names, true), matchedPreview(target, ready, names));
});

test('shortcut gate proposals reject ambiguous files, missing or unavailable channels and unresolved gate roles', () => {
  const target = sample('target', 'Target.fcs');
  const a = { ...one, gates: [] }, b = { ...two, gates: [] };
  const assigned = gated(one);
  const first = assigned.control_gate_groups![0];
  for (const donor of [
    { ...a, name: 'B525-Y585.fcs' }, { ...a, name: 'FMO_B525.fcs' }, { ...a, name: 'Unstained_B525.fcs' },
    { ...a, events: 0 }, { ...a, unavailable_channels: { 1: 'missing' } },
    { ...a, original_channels: a.original_channels.slice(1) },
    { ...a, fcs_detector_spectral: true }, { ...a, fcs_only_unmixed: true },
    { ...a, compensation_source_id: 'source' }, { ...a, compensation_control: true },
    { ...assigned, control_gate_groups: [] }, { ...assigned, gates: [] },
    { ...assigned, control_gate_groups: [{ ...first, negative_gate_id: null }] },
    { ...assigned, control_gate_groups: [first, { ...first, id: 'other', positive_gate_id: 'other' }] },
  ]) assert.equal(matchedPreview(target, [target, donor, b], names, true), undefined);
  for (const list of [[target, a], [target, a, b, { ...a, id: 'other' }], [target, a, b, a]]) {
    assert.equal(matchedPreview(target, list, names, true), undefined);
  }
  for (const current of [{ ...target, unavailable_channels: { 0: 'missing' } },
      { ...target, compensation_source_id: 'linked' }, { ...target, compensation_control: true }]) {
    assert.equal(matchedPreview(current, [current, a, b], names, true), undefined);
  }
  const marked = sample('target', 'Target.fcs');
  marked.original_channels[0].label = 'CD3';
  const altered = { ...sample('a', 'B525.fcs'), gates: [] };
  altered.original_channels[0].label = 'CD4';
  assert.equal(matchedPreview(marked, [marked, altered, b], names, true), undefined);
});

test('an ungated donor still bound by a stale or shared setup requires manual review', () => {
  const target = sample('target', 'Target.fcs');
  const a = { ...one, gates: [] }, b = { ...two, gates: [] };
  const owner: Sample = {
    ...sample('owner', 'Panel.fcs'),
    auto_compensation: {
      input: { target_sample_id: 'owner', controls: [{ ...rows[0], sample_id: a.id, positive_gate_id: 'lost' }] },
      status: 'invalid', report: null, automatic_model: null, error: null, manual_parameters: [],
    },
  };
  const shortcut = () => matchedPreview(target, [target, a, b, owner], names, true);
  assert.equal(shortcut(), undefined);
  owner.auto_compensation!.input.controls = [];
  owner.auto_compensation!.input.universal_negative = { sample_id: b.id, gate_id: 'main' };
  assert.equal(shortcut(), undefined);
});
