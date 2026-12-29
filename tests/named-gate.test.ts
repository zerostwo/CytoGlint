import assert from "node:assert/strict";
import test from "node:test";
import { copiedGateInput, gateForCopy, gateForRow, type GateCopy } from "../src/gate-transfer.ts";
import { namedGateRows } from "../src/named-gate.ts";
import type { Gate, GeometricGate, PlotState, Sample, Workspace } from "../src/types.ts";

function plot(id: string): PlotState {
  return {
    id, name: "Scatter A", order: 0, visible: true, kind: "scatter",
    population_gate_id: null, selected_gate_id: null,
    settings: { x: 0, y: 1, x_transform: {type: "linear"}, y_transform: {type: "linear"}, max_points: 512 },
  };
}
function gate(id: string, owner: PlotState): GeometricGate {
  return {
    ...owner.settings, id, name: "P1", dynamic_axes: true, owner_plot_id: owner.id,
    parent_id: owner.population_gate_id, shape: {type: "rectangle", x_min: 0, x_max: 1, y_min: 2, y_max: 3},
    count: 4, percent_parent: 40, percent_total: 40,
  };
}
function sample(id: string, p: PlotState, ...gates: Gate[]): Sample {
  return {
    id, name: id, plots: [p], gates, active_plot_id: p.id,
    channels: [{name: "A", label: "Alpha", range: 100}, {name: "B", label: "Beta", range: 100}],
  } as Sample;
}
function fixture() {
  const a = plot("p1"), b = plot("p2"), g = gate("g1", a);
  a.selected_gate_id = g.id;
  const source = sample("s1", a, g), target = sample("s2", b);
  const w = { named_partitions:true, samples: [source, target] } as Workspace;
  const item = gateForCopy(a, source)!;
  const row = (clip: GateCopy = item, direct?: string) => namedGateRows(w, clip, [target.id], direct, false)[0];
  return { a, b, g, source, target, w, item, row };
}

test("copy snapshots plot identity without changing ordinary duplicate names or geometry", () => {
  const {a,b,source,g,item} = fixture();
  assert.deepEqual(item.source, {sampleId: source.id, plotId: a.id, plotName: a.name});
  assert.deepEqual(gateForRow(source,g), item);
  assert.deepEqual(copiedGateInput(b,item), {plot_id:b.id, parent_id:null, shape:g.shape, name:"P1 (copy)"});
});

test("resolve each destination once, preserve input order, skip source and ambiguous or missing plots", () => {
  const {w,item,source,target} = fixture();
  const missing = sample("s3", {...plot("p3"), name:"scatter A"});
  const ambiguous = sample("s4",plot("p4"));
  ambiguous.plots.push(plot("p5"));
  w.samples.push(missing, ambiguous);
  const before = structuredClone(w);
  const rows = namedGateRows(w,item,[target.id,source.id,"s4","s3",target.id],undefined,true);
  assert.deepEqual(rows.map(r=>[r.sample.id,r.action]),[["s2","add"],["s1","skip"],["s4","skip"],["s3","skip"]]);
  assert.deepEqual(rows.slice(1).map(r=>r.reason),["来源图","同名图不唯一","没有同名图"]);
  assert.deepEqual(w,before);
});

test("only the named gate owned by the destination plot is replaceable; keep the destination ID", () => {
  const {target,row,b} = fixture();
  const other = {...plot("p3"),name:"other"};
  target.plots.push(other);
  target.gates.push(gate("g3",other));
  assert.equal(row().action,"add");
  const local = gate("g2",b);
  target.gates.push(local);
  assert.match(row().reason!,/unchanged/i);
  local.shape = {type:"rectangle",x_min:0,x_max:1.0000000000001,y_min:2,y_max:3};
  assert.equal(row().action,"replace");
  assert.equal(row().gate,local);
  target.gates.push(gate("g4",b));
  assert.match(row().reason!,/ambiguous/i);
});

test("explicit target in the same sample uses its own population; name-based targets check population paths", () => {
  const {a,b,source,target,w,item,g,row} = fixture();
  const local = {...plot("p3"),name:"other",population_gate_id:g.id};
  source.plots.push(local);
  assert.equal(namedGateRows(w,item,[source.id],local.id,false)[0].action,"add");
  assert.equal(namedGateRows(w,item,[source.id],a.id,false)[0].action,"skip");
  assert.equal(row(item,"not-present").action,"skip");
  const parentPlot = {...plot("p4"),name:"prior"};
  const parent = {...gate("g4",parentPlot),name:"All live"};
  target.plots.push(parentPlot); target.gates.push(parent); b.population_gate_id = parent.id;
  assert.equal(row().action,"skip");
  assert.equal(row(item,b.id).action,"add");
  const sourceParentPlot = {...plot("p5"),name:"prior"};
  const sourceParent = {...gate("g5",sourceParentPlot),name:parent.name};
  source.plots.push(sourceParentPlot); source.gates.push(sourceParent);
  a.population_gate_id = sourceParent.id; g.parent_id = sourceParent.id;
  assert.equal(row(gateForCopy(a,source)!).action,"add");
  sourceParent.name = parent.name = "";
  assert.equal(row(gateForCopy(a,source)!).action,"skip");
  assert.equal(row(gateForCopy(a,source)!, b.id).action,"add");
  sourceParent.name = parent.name = "All live";
  const destination = gate("g2",b);
  target.gates.push(destination); destination.parent_id=null;
  assert.match(row(item,b.id).reason!,/parent/i);
  target.gates.pop(); parent.available = false;
  assert.equal(row(item,b.id).action,"skip");
  parent.available = true; parent.parent_id = parent.id;
  assert.equal(row(item,b.id).action,"skip");
  target.gates.length=0;
  assert.equal(row(item,b.id).action,"skip");
});

test("source copy is checked against current plot, gate, geometry and membership, not transient counts", () => {
  const {w,item,a,g,source,row} = fixture();
  const clip = structuredClone(item);
  g.count = 45;
  assert.equal(row(clip).action,"add");
  assert.equal(row({...clip,source:undefined}).action,"skip");
  assert.equal(row({...clip,additional:[clip]}).action,"skip");
  assert.equal(row({...clip,partition:{kind:"bi-range",point:[0,0]}}).action,"skip");
  a.name = "Renamed"; assert.equal(row(clip).action,"skip"); a.name = clip.source!.plotName;
  g.name = "Other"; assert.equal(row(clip).action,"skip"); g.name = clip.gate.name;
  source.gates = [{...g,shape:{type:"range",min:0,max:1}}]; assert.equal(row(clip).action,"skip");
  source.gates = []; assert.equal(row(clip).action,"skip");
  w.samples.shift(); assert.equal(row(clip).action,"skip");
});

test("reordered physical channels and marker aliases are safe; ambiguous names, scales and unavailable axes are not", () => {
  const {target,b,row} = fixture();
  target.channels.reverse(); b.settings.x=1; b.settings.y=0;
  target.channels[1].label="Changed alias"; b.visible=false; b.kind="density";
  assert.equal(row().action,"add");
  b.settings.x_transform = {type:"log10"}; assert.equal(row().action,"skip");
  b.settings.x_transform = {type:"linear"}; target.unavailable_channels = {0:"missing"};
  assert.equal(row().action,"skip");
  target.unavailable_channels = {}; target.channels.push({...target.channels[1]});
  assert.equal(row().action,"skip");
});

test("histogram accepts ordinary ranges; partitions and logical or protected gates are never overwritten", () => {
  const {a,b,g,source,target,row} = fixture();
  b.kind = "histogram"; assert.equal(row().action,"skip");
  a.kind = "histogram"; assert.equal(row().action,"skip");
  g.shape={type:"range",min:0,max:10};
  const clip=gateForCopy(a,source)!;
  assert.equal(row(clip).action,"add");
  target.gates=[{...gate("g9_M1",b),shape:{type:"range",min:-Number.MAX_VALUE,max:-Number.MIN_VALUE}},
    {...gate("g9_M2",b),name:"right",shape:{type:"range",min:0,max:Number.MAX_VALUE}}];
  assert.equal(row(clip).action,"skip");
  target.gates=[{name:g.name,id:"logical",count:0,percent_parent:null,percent_total:null,parent_id:null,
    logic:{op:"not",left_id:null,right_id:"other"}}];
  assert.equal(row(clip).action,"skip");
  for (const change of [{can_delete:false},{can_rename:false},{available:false},{dynamic_axes:false}]) {
    target.gates=[{...gate("g2",b),shape:{type:"range",min:1,max:10},...change}];
    assert.equal(row(clip).action,"skip");
  }
});

test("polygon raster rule is never lost by replacing a gate with another rule", () => {
  const {a,b,g,source,target,row}=fixture();
  g.shape = {type:"polygon",vertices:[[0,0],[4,3],[2,2]]}; g.polygon_rule="ncf_grid_v1";
  const clip=gateForCopy(a,source)!;
  const old=gate("g2",b);
  old.shape={type:"polygon",vertices:[[0,0],[5,3],[2,2]]};
  target.gates=[old];
  assert.match(row(clip).reason!,/rule/i);
  old.polygon_rule="ncf_grid_v1";
  assert.equal(row(clip).action,"replace");
});

test("control links in either direction and protected plots block the paste", () => {
  const {w,source,target,b,row}=fixture();
  b.can_delete = false; assert.equal(row().action,"skip");
  b.can_delete = true;
  target.compensation_source_id=source.id; assert.equal(row().action,"skip");
  target.compensation_source_id=null; source.compensation_control=true; assert.equal(row().action,"skip");
  source.compensation_control=false;
  const peer = sample("s3",plot("p3"));
  w.samples.push(peer);
  peer.auto_compensation={input:{controls:[{sample_id:target.id}]}} as Sample["auto_compensation"];
  assert.equal(row().action,"skip");
  peer.auto_compensation=null;
  peer.reference_spectra={input:{controls:[{sample_id:"s4",negative:{sample_id:target.id}}]}} as Sample["reference_spectra"];
  assert.equal(row().action,"skip");
  peer.reference_spectra=null;
  assert.equal(row().action,"add");
});

test("explicit plot rejects a broken parent, a downstream parent or an unavailable logical operand", () => {
  const {b,item,target,row} = fixture();
  const parent = {...gate("g2",b),name:"parent"};
  const logic: Gate = {
    id:"l",name:"not excluded",parent_id:null,logic:{op:"not",left_id:null,right_id:"g2"},
    count:0,percent_parent:null,percent_total:null,
  };
  b.population_gate_id=logic.id;
  target.gates=[logic];
  assert.equal(row(item,b.id).action,"skip");
  target.gates.push(parent);
  assert.equal(row(item,b.id).action,"skip");
  const upstream={...plot("p3"),name:"prior"};
  target.plots.push(upstream);
  parent.owner_plot_id=upstream.id;
  parent.available=false;
  assert.equal(row(item,b.id).action,"skip");
  parent.available=true;
  assert.equal(row(item,b.id).action,"add");
});

test("changing or deleting copied source partition members never falls back to adding the first half", () => {
  const {a,b,source,row}=fixture();
  a.kind="histogram";
  source.gates=[
    {...gate("g8_M1",a),shape:{type:"range",min:-Number.MAX_VALUE,max:-Number.MIN_VALUE}},
    {...gate("g8_M2",a),name:"right",shape:{type:"range",min:0,max:Number.MAX_VALUE}},
  ];
  const clip=gateForRow(source,source.gates[0])!;
  assert.equal(clip.partition?.kind,"bi-range");
  assert.match(row(clip).reason!,/Channels or scales/);
  b.kind="histogram";
  assert.equal(row(clip).action,"add");
  source.gates[1].name="modified";
  assert.equal(row(clip).action,"skip");
  source.gates[1].name="right";
  assert.equal(row(clip).action,"add");
  source.gates.pop();
  assert.equal(row(clip).action,"skip");
});

test("bi-range to a histogram uses only an unambiguous, matching X and scale",()=>{
  const {a,b,source,row,target}=fixture();
  source.gates=[
    {...gate("g8_M1",a),shape:{type:"range",min:-Number.MAX_VALUE,max:-Number.MIN_VALUE}},
    {...gate("g8_M2",a),name:"right",shape:{type:"range",min:0,max:Number.MAX_VALUE}},
  ];
  const clip=gateForRow(source,source.gates[1])!;
  b.kind="histogram";
  assert.equal(row(clip).action,"add");
  b.settings.x=1;
  assert.equal(row(clip).action,"skip");
  b.settings.x=0;
  b.settings.x_transform={type:"asinh",cofactor:150};
  assert.equal(row(clip).action,"skip");
  b.settings.x_transform={type:"linear"};
  target.channels.push({...target.channels[0]});
  assert.equal(row(clip).action,"skip");
});
