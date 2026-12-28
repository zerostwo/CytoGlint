import { test } from "node:test";
import assert from "node:assert/strict";
import { reportDestinations } from "../src/report-drop.ts";
import type { Workspace } from "../src/types";

function fixture() {
  return {
    samples: ["a", "b"].map(id => ({
      id, name:"Tube",
      plots:[{id:"p", kind:"scatter", visible:true, name:"Overview",population_gate_id:null}],
      gates:[{id:"g", parent_id:"root"}, {id:"root", parent_id:null}],
    })),
    experiment_hierarchy: { nodes: ["a","b"].map(id => ({
      kind:"specimen", id:"s"+id, name:"Group", sample_ids:[id],
    })) },
    plot_views:["a","b"].map(sample_id=>({id:"p", sample_id, data:{plot_id:"p",sample_id}})),
  } as unknown as Workspace;
}
const image = {kind:"plot" as const,sampleId:"b",plotId:"p"};
const row = {kind:"gates" as const,sampleId:"b",gateId:"g"};
const targets = [{type:"sample",id:"b"},{type:"scope",id:"@file"},{type:"scope",id:"sb"}];

test("only the matching sample, specimen and file accept a report object, even for repeated names and plot IDs",()=>{
  for (const item of [image,{...image,kind:"plotStats" as const},row]) {
    const w=fixture();
    assert.deepEqual(reportDestinations(w,item), targets);
    w.samples.push(w.samples[1]);
    assert.deepEqual(reportDestinations(w,item), []);
  }
});
test("missing, duplicate, mismatched and hidden views cannot insert the other tube's plot",()=>{
  const w=fixture(), v=w.plot_views[1];
  w.plot_views.pop();
  assert.deepEqual(reportDestinations(w,image),[]);
  w.plot_views.push(v,v);
  assert.deepEqual(reportDestinations(w,image),[]);
  w.plot_views.pop();
  v.data.sample_id="a";
  assert.deepEqual(reportDestinations(w,image),[]);
  v.data.sample_id="b";
  w.samples[1].plots[0].visible=false;
  assert.deepEqual(reportDestinations(w,image),[]);
});
test("discard unavailable or ambiguous gate ancestry and invalid specimen membership",()=>{
  const w=fixture(), gates=w.samples[1].gates;
  const specimen=w.experiment_hierarchy!.nodes[1];
  specimen.sample_ids.push("missing");
  assert.deepEqual(reportDestinations(w,row),targets.slice(0,2));
  gates[1].parent_id="g";
  assert.deepEqual(reportDestinations(w,row),[]);
  gates[1].parent_id="missing";
  assert.deepEqual(reportDestinations(w,row),[]);
  gates[1].parent_id=null;
  gates[1].available=false;
  assert.deepEqual(reportDestinations(w,row),[]);
  gates[1].available=true;
  gates.push(gates[0]);
  assert.deepEqual(reportDestinations(w,row),[]);
});

test("external matrix drops require an eligible tube, validated detector labels and unique membership", () => {
  const w = fixture();
  const sample = w.samples[1];
  const request = { kind: "matrix" as const, sampleId: sample.id };
  assert.deepEqual(reportDestinations(w, request), []);
  Object.assign(sample, {
    original_channels: [{name: "FL1"}, {name: "FL2"}],
    compensation_state: { method: "compensation", channels: [0,1], matrix: [[1, 0.03], [0.17, 1]] },
  });
  assert.deepEqual(reportDestinations(w, request), targets);
  assert.deepEqual(reportDestinations(w, {kind: "gains", sampleId: sample.id}), []);
  Object.assign(sample, {compensation_copy: {can_copy: false}});
  assert.deepEqual(reportDestinations(w, request), []);
  Object.assign(sample, {compensation_copy: undefined});
  sample.compensation_state!.channels[1] = 0;
  assert.deepEqual(reportDestinations(w, request), []);
  sample.compensation_state!.channels[1] = 1;
  sample.compensation_state!.matrix[0][0] = Infinity;
  assert.deepEqual(reportDestinations(w, request), []);
  sample.compensation_state!.matrix[0][0] = 1;
  w.samples.push(sample);
  assert.deepEqual(reportDestinations(w, request), []);
});
