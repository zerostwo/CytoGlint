import test from "node:test";
import assert from "node:assert/strict";
import type {Sample} from "../src/types";
import {gainRecord, linkedGainTube, studioGain} from "../src/studio-gains.ts";
import type {Entry, Tube} from "../src/library";
import {studioParameterTable, studioParameters} from "../src/studio-parameters.ts";
import {studioDots} from "../src/studio-density.ts";

function rows(...names:string[]) {
  return studioParameters({channels:names.map(name=>({name,label:name,range:262144}))});
}

test("detector groups retain source indices and recognize long pulse names",()=>{
  const result=rows("SSC-H", "Time", "FSC Height", "SSC-A", "FSC_area", "FSC-WIDTH");
  assert.deepEqual(result.map(r=>r.name),["SSC","Time","FSC"]);
  assert.deepEqual(result[0].channels,[{index:0,measure:"H"},{index:3,measure:"A"}]);
  assert.deepEqual(result[2].channels,[{index:2,measure:"H"},{index:4,measure:"A"},{index:5,measure:"W"}]);
});

test("a bare detector and duplicate pulses keep independent channel identities",()=>{
  const result=rows("PE-Cy7","PE-Cy7-A","PE-Cy7-A","PE-Cy7-H","Time");
  assert.deepEqual(result.map(r=>r.channels.map(c=>c.index)),[[0],[1,3],[2],[4]]);
  assert.equal(result[0].channels[0].measure,"");
});

for (const dark of [false,true]) {
  test("density dots preserve positions, draw dense bins last and leave counts intact in "+(dark?"dark":"light")+" mode",()=>{
    const dots=studioDots(4);
    dots.add(12,8,2);
    dots.add(5,2,0);
    dots.add(7,3,2);
    const bins=new Uint32Array([1,0,7]);
    const points:unknown[]=[];
    const ctx={fillStyle:"",beginPath(){},fill(){},moveTo(){},arc(x:number,y:number){points.push([x,y,this.fillStyle])}};
    dots.paint(ctx as unknown as CanvasRenderingContext2D,bins,7,["a","b","c","d"],256,dark);
    assert.deepEqual(points,[[5,2,"b"],[12,8,"d"],[7,3,"d"]]);
    assert.deepEqual([...bins],[1,0,7]);
  });
}

const labelled = (...pairs: [string, string][]) => ({
  channels: pairs.map(([name, label]) => ({ name, label, range: 262144 })),
});

test("V8 splits NCF stains into dye, marker and distinct swatches without rewriting channels", () => {
  const sample = labelled(["BL2-H", "PE IFNG"], ["BL5-H", "PE-Cy7 NK1.1"],
    ["BL2-A", "PE IFNG"], ["BL5-A", "PE-Cy7 NK1.1"]);
  const before = structuredClone(sample);
  const result = studioParameters(sample);
  assert.deepEqual(result.map(r => [r.name, r.alias]), [["PE", "IFNG"], ["PE-Cy7", "NK1.1"]]);
  assert.equal(result[0].tone, rows("PE-A")[0].tone);
  assert.ok(result[1].tone);
  assert.notEqual(result[0].tone, result[1].tone);
  assert.deepEqual(result[0].channels, [{index: 0, measure: "H"}, {index: 2, measure: "A"}]);
  assert.deepEqual(result[1].channels, [{index: 1, measure: "H"}, {index: 3, measure: "A"}]);
  assert.deepEqual(sample, before);
});

test("recognize vendor spellings, dye suffixes, repeated detectors and pulse labels", () => {
  const result = studioParameters(labelled(["BL2-A", "BL2-A: pe IFNG"], ["BL5-H", "NK1.1 (PE Cy7)"],
    ["FL1-A", "CD3 FITC-A"], ["FL2-H", "Brilliant Violet 421 CD4"], ["FL3-A", "Alexa Fluor 488 CD8"],
    ["FL4-H", "PE-Cy7-H CD3 (clone)"], ["FL5-A", "CD45 PerCP-Cy5.5"], ["FL6-A", "BV510"]));
  assert.deepEqual(result.map(r => [r.name, r.alias]), [
    ["PE", "IFNG"], ["PE-Cy7", "NK1.1"], ["FITC", "CD3"], ["BV421", "CD4"],
    ["AF488", "CD8"], ["PE-Cy7", "CD3 (clone)"], ["PerCP-Cy5.5", "CD45"], ["BV510", ""],
  ]);
  assert.ok(result.every(r => r.tone));
});

test("PerCP-eFluor 710 is a whole dye, with no implied marker, on every pulse", () => {
  const dye = "PerCP-eFluor 710";
  const sample = labelled(["BL7-H", dye + "-H"], ["BL1-A", "FITC cd4"], ["BL7-A", dye],
    ["BL7-W", "BL7-W: PerCP eFluor 710-WIDTH"], ["BL2-A", "percp‑efluor710 · CD8"],
    ["BL3-H", "CD45 (PerCP-eFluor 710)"], ["BL4-A", "PerCP-eFluor 710-AREA CD3"],
    ["BL5-A", "APC-eFluor 780 CD62L"], ["BL6-A", "PerCP"], ["BL8-A", ""],
    ["PerCP-eFluor 710-A", "CD25"]);
  const before = structuredClone(sample);
  const result = studioParameters(sample);
  assert.deepEqual(result.map(r => [r.name,r.alias]), [
    [dye,""], ["FITC","cd4"], [dye,"CD8"], [dye,"CD45"], [dye,"CD3"],
    ["APC-eFluor 780","CD62L"], ["PerCP",""], ["BL8",""], [dye,"CD25"],
  ]);
  assert.deepEqual(result[0].channels, [{index:0,measure:"H"},{index:2,measure:"A"},{index:3,measure:"W"}]);
  assert.ok(result[0].tone);
  assert.notEqual(result[0].tone, result[6].tone);
  const edited = studioParameters(sample, new Map([[2,"PE custom"]]));
  assert.deepEqual(edited.slice(0,3).map(r => [r.name,r.alias,r.channels.map(c=>c.index)]),
    [[dye,"",[0,3]],["FITC","cd4",[1]],[dye,"PE custom",[2]]]);
  assert.deepEqual(sample, before);
});

test("unknown tandems, contradictory pulses and multiple dyes stay intact", () => {
  for (const label of ["PerCP-eFluor 711 CD3", "UnknownDye 981", "PerCP-eFluor 710-H CD3",
    "PerCP-eFluor 710-W", "BL7-H: PerCP-eFluor 710", "APC-eFluor 780-HEIGHT",
    "PerCP-eFluor 710 / Alexa Fluor 700 CD4", "PerCP-eFluor 710 / PE-Cy7",
    "BV 421 CD3 PerCP-eFluor 710", "BL6-A: PerCP-eFluor 710", "PerCP-eFluor 710 BL7-H CD4"]) {
    const [row] = studioParameters(labelled(["BL7-A",label]));
    assert.deepEqual([row.name,row.alias,row.tone], ["BL7",label,undefined], label);
  }
});

test("H in H-2 markers is not a repeated or contradictory pulse", () => {
  const result = studioParameters(labelled(["BL1-A","FITC H-2Kd"], ["BL7-H","PerCP-eFluor 710 H-2Kb"]));
  assert.deepEqual(result.map(r => [r.name,r.alias]), [["FITC","H-2Kd"],["PerCP-eFluor 710","H-2Kb"]]);
});

test("restored FCS detectors use an explicit source dye only for the same acquisition column", () => {
  const dye = "PerCP-eFluor 710";
  const sample = {
    ...labelled(["BL7-A","CD8"]), original_channels: labelled(["BL7-A","CD8"]).channels,
    source_original_channels: labelled([dye+"-A","CD8"]).channels, fcs_native_identity_restored:true,
  };
  const [row] = studioParameters(sample);
  assert.deepEqual([row.name,row.alias,row.channels], [dye,"CD8",[{index:0,measure:"A"}]]);
  for (const label of ["FITC CD4", dye+"-H CD8", "CD8 ("+dye+"-H)", "BL7-H", dye+" / PE-Cy7"]) {
    const current = labelled(["BL7-A",label]).channels;
    const [r] = studioParameters({...sample, channels:current, original_channels:current,
      source_original_channels:labelled([dye+"-A",label]).channels});
    assert.deepEqual([r.name,r.alias],["BL7",label]);
  }
  for (const variant of [{fcs_native_identity_restored:false}, {original_channels:[]},
    labelled(["BL5-A","CD8"]), {source_original_channels:labelled([dye+"-H","CD8"]).channels},
    {source_original_channels:labelled([dye+"-A","Other"]).channels}]) {
    const [r] = studioParameters({...sample,...variant});
    assert.equal(r.name, "channels" in variant ? "BL5" : "BL7");
  }
});

test("do not infer stains from detector IDs, ambiguous labels, scatter or other measurements", () => {
  const result = studioParameters(labelled(["BL2-A", "IFNG"], ["BL5-H", "BL5-H"], ["FL1-A", "PE/APC CD3"],
    ["FL2-A", "PE-Cy9 CD4"], ["SSC-H", "PE"], ["Time", "FITC"], ["APC-H", "PE CD8"]));
  assert.deepEqual(result.map(r => [r.name, r.alias]), [
    ["BL2", "IFNG"], ["BL5", ""], ["FL1", "PE/APC CD3"], ["FL2", "PE-Cy9 CD4"],
    ["SSC", "PE"], ["Time", "FITC"], ["APC", "PE CD8"],
  ]);
  assert.equal(result[0].tone, undefined);
});

test("keep explicit aliases literal and duplicate stains tied to their original detectors", () => {
  const sample = labelled(["BL2-A", "PE IFNG"], ["BL2-H", "PE IFNG"], ["FL1-H", "PE IFNG"]);
  const result = studioParameters(sample, new Map([[0, "APC custom"]]));
  assert.deepEqual(result.map(r => [r.name, r.alias, r.channels[0].index]), [
    ["PE", "APC custom", 0], ["PE · BL2-H", "IFNG", 1], ["PE · FL1-H", "IFNG", 2],
  ]);
  assert.equal(result[0].tone, result[1].tone);
});

function acquisition(...names:string[]) {
  const channels = names.map(name => ({name, label:"", range:262144}));
  return {id:"test", name:"Synthetic", channels, original_channels:channels, events:4} as Sample;
}

test("W follows available visible widths only, keeping indices and aliases intact", () => {
  for (const name of ["FSC-W", "FSC WIDTH", "FL1_width"]) {
    const sample = acquisition("FSC-A", name, "SSC-H");
    const table = studioParameterTable(sample);
    assert.deepEqual(table.pulses,["A","H","W"]);
    assert.equal(table.rows.flatMap(r=>r.valid).find(c=>c.measure==="W")?.index,1);
    sample.unavailable_channels = {1:"Unavailable"};
    assert.deepEqual(studioParameterTable(sample).pulses,["A","H"]);
  }
  const plain = acquisition("FSC-A", "SSC-H", "Weight");
  plain.channels[1].label = "PE-W";
  assert.deepEqual(studioParameterTable(plain,new Map([[0,"FSC-W"]])).pulses,["A","H"]);
  const hidden = acquisition("FSC-A", "SSC-H", "Derived-W");
  hidden.original_channels = hidden.channels.slice(0,2);
  hidden.hidden_channel_indices = [2];
  assert.deepEqual(studioParameterTable(hidden).pulses,["A","H"]);
});

test("event Width remains an independent parameter with or without detector widths", () => {
  const sample = acquisition("FSC-H","BL1-H","FSC-A","BL1-A","Width","Time");
  sample.channels[4].label = "Width";
  const table = studioParameterTable(sample);
  assert.deepEqual(table.pulses,["A","H"]);
  assert.deepEqual(table.rows.map(r=>r.name),["FSC","BL1","Width","Time"]);
  assert.deepEqual(table.rows[2].valid,[{index:4,measure:""}]);
  const both = studioParameterTable(acquisition("Width","FSC-W","FSC-H"));
  assert.deepEqual(both.pulses,["A","H","W"]);
  assert.deepEqual(both.rows.flatMap(r=>r.valid).filter(c=>c.measure==="W"),[{index:1,measure:"W"}]);
});

test("gain is per pulse, with a detector value only when a stored setting supports it", () => {
  const sample = acquisition("FL1-A", "FL1-H");
  const record = gainRecord("test",[{sample_id:"test",keywords:{$P1N:"FL1-A", $P1G:"2.25", $P1V:"450", $P2N:"FL1-H"}}]);
  const both = [{index:0},{index:1}];
  const lookup = () => studioGain(sample,record,false)(both);
  assert.equal(lookup().value,"Varies");
  assert.match(lookup().title,/FL1-A .*Amplifier gain 2.25.*Detector voltage 450\nFL1-H .*unavailable/);
  const acq = sample.native_acquisition = {
    detector_channels:{"FL1-A":"D1","FL1-H":"D1"},
    channel_gains:{status:"decoded", value:{D1:431}},
    linear_gain:{status:"decoded",value:true}, area_qc:{status:"missing"}, height_qc:{status:"missing"},
    laser_powers:{status:"missing"}, laser_power_percentages:{status:"missing"},
    provenance:{kind:"fcs_native_acquisition_v1", acquisition:{gain_records:[{stored_setting:431,affected_detectors:["D1"]}]}}
  } as NonNullable<Sample["native_acquisition"]>;
  assert.equal(lookup().value,"Varies"); // Effective settings alone may come from voltage.
  record.detector_gains = {D1:431};
  assert.equal(lookup().value,"431");
  assert.equal(studioGain(sample,record,false,true)(both).value,"—");
  assert.match(lookup().title,/Detector gain 431.*Amplifier gain 2.25/);
  delete record.detector_gains;
  acq.provenance = {kind:"fcs_native_acquisition_v1", acquisition:{gain_records:[]}};
  assert.equal(lookup().value,"Varies");
  acq.channel_gains = {status:"invalid",error:"synthetic"};
  assert.match(lookup().title,/could not be decoded/);
  assert.equal(studioGain(sample,null,true)([{index:1}]).value,"—");
  assert.match(studioGain(sample,null,true)([{index:1}]).title,/无法读取 FCS/);
});

test("no gain from aliases, duplicates, voltage-only, project post gain or stale records", () => {
  const s = acquisition("FL1-A", "FL2-A");
  const rec = {sample_id:s.id, keywords:{$P1N:"FL1-A", $P1V:"200", $P2N:"FL2-A", $P2G:"1.5", User:"unrelated"}};
  for (const rows of [[], [rec,rec], [{...rec,sample_id:"other"}]])
    assert.throws(()=>gainRecord(s.id,rows),/Invalid sample scope/);
  const record = gainRecord(s.id,[rec]);
  assert.ok(!("User" in record.keywords));
  s.post_gain = [3,1];
  s.channels[0].label = "FL2-A";
  const first = studioGain(s,record,true)([{index:0}]);
  assert.equal(first.value,"—");
  assert.match(first.title,/\$P1V 检测器电压 200/);
  s.channels = [...s.channels, {...s.channels[1]}];
  assert.equal(studioGain(s,record,true)([{index:2}]).value,"—");
  assert.equal(studioGain(s,undefined,false)([{index:0}]).value,"…");
});


test("a source well never borrows gain or voltage from its FCS carrier", () => {
  const sample = acquisition("FL1-A");
  const record = gainRecord(sample.id,[{sample_id:sample.id, keywords:{$P1N:"FL1-A", $P1G:"2.25", $P1V:"450"}}]);
  const result = studioGain(sample,record,false,true)([{index:0}]);
  assert.equal(result.value,"—");
  assert.match(result.title,/No verified detector gain/);
  assert.doesNotMatch(result.title,/2.25|450|Amplifier|voltage/);
});

test("NCF gains stay bound to the selected well, digest and complete source order", () => {
  const sample = acquisition("BL1-H","BL1-A","Width","Time");
  const a = {id:"8", sc:"1", events:4, channels:sample.channels.map(c=>c.name),
    detectorGains:[335,335,null,null]};
  const b = {...a, id:"9", sc:"2", detectorGains:[411,411,null,null]};
  const file = {id:"doc", digest:"exact", samples:[a,b]} as Entry;
  const origins = [a,b].map(t=>({id:"doc",sample:t.id,sha:"exact"}));
  const loaded = new Map([["doc/8","s2"],["doc/9","s1"]]);
  const read = (tube?: Tube) => studioGain(sample, undefined, false, true, tube);
  const both = [{index:0},{index:1}];
  // An older native snapshot can lack the stored gain/voltage flags and
  // resolve an effective value from defaults or a voltage conversion.
  sample.native_acquisition = {
    detector_channels:{"BL1-H":"BL1","BL1-A":"BL1"},
    channel_gains:{status:"decoded",value:{BL1:520}}, linear_gain:{status:"decoded",value:true},
    provenance:{recipe:"ncf-native-acquisition-v1",diagnostics:[],layout:{
      gain_channels:{status:"decoded",value:[{name:"BL1",pmt_gain:{status:"decoded",value:0.52}}]}}},
  } as unknown as Sample["native_acquisition"];
  assert.equal(read()(both).value,"—");
  const linked = linkedGainTube(file,origins,loaded,"s1");
  assert.equal(read(linked)(both).value,"411");
  assert.match(read(linked)(both).title,/NCF _pmtGain/);
  assert.equal(read(linked)([{index:2}]).value,"—");
  assert.equal(read(linkedGainTube(file,origins,loaded,"s2"))(both).value,"335");
  assert.equal(linkedGainTube({...file,digest:"stale"},origins,loaded,"s2"),undefined);
  assert.equal(linkedGainTube(file,origins,new Map([["doc/8","s1"],["doc/9","s1"]]),"s1"),undefined);
  for (const tube of [{...a,events:5},{...a,channels:[...a.channels].reverse()},
    {...a,detectorGains:[-1,0,null,null]},{...a,detectorGains:[335]},undefined])
    assert.equal(read(tube)(both).value,"—");
});
