import assert from "node:assert/strict";
import test from "node:test";
import { checkReplacement, replacementTargets, sampleDrop } from "../src/template-drop.ts";

import { aliasIdentity } from "../src/channel-aliases.ts";
import type { ExperimentHierarchy, Sample } from "../src/types.ts";
import { translateDiagnostic } from "../src/i18n-core.ts";

const workspace = { active_id: "s1", samples: ["s1", "s2", "s3"].map((id) => ({ id })) };
const plain = { ctrlKey: false, metaKey: false, altKey: false };
test("a plain sample drop on the canvas never applies a reverse template", () => {
  assert.equal(sampleDrop(workspace, "s2", undefined, plain, "s2"), undefined);
  for (const [id, local] of [
    ["s1", "s1"],
    ["s2", undefined],
    ["s2", "s3"],
    ["foreign", "foreign"],
    ["", ""],
  ]) {
    assert.equal(sampleDrop(workspace, id!, undefined, plain, local), undefined);
    if (id !== local) assert.equal(sampleDrop(workspace, id!, undefined, { ...plain, altKey: true }, local), undefined);
  }
});
test("Ctrl and Cmd add layers, Alt and unmodified multi-selection open the overlay editor", () => {
  const marked = JSON.stringify(["s3", "s2"]);
  for (const keys of [
    { ...plain, ctrlKey: true },
    { ...plain, metaKey: true },
    { ...plain, ctrlKey: true, altKey: true },
  ]) {
    assert.deepEqual(sampleDrop(workspace, "s2", undefined, keys, "s2"), { kind: "quick", ids: ["s2"] });
    assert.deepEqual(sampleDrop(workspace, "s2", marked, keys, "s2"), { kind: "quick", ids: ["s2", "s3"] });
  }
  assert.deepEqual(sampleDrop(workspace, "s2", undefined, { ...plain, altKey: true }, "s2"), {
    kind: "editor",
    ids: ["s2"],
  });
  assert.deepEqual(sampleDrop(workspace, "s2", marked, plain, "s2"), { kind: "editor", ids: ["s2", "s3"] });
});
test("unknown, partial, duplicate and malformed selections cannot fall back to an analysis replacement", () => {
  for (const payload of [
    "",
    "{",
    "null",
    "42",
    "[]",
    '["s2"]',
    '["s1","s3"]',
    '["s2","s2"]',
    '["s2","s9"]',
    '["s2",2]',
  ]) {
    assert.equal(sampleDrop(workspace, "s2", payload, plain, "s2"), undefined);
    assert.equal(sampleDrop(workspace, "s2", payload, { ...plain, ctrlKey: true }, "s2"), undefined);
  }
});

const hierarchy: ExperimentHierarchy = { name: "Experiment", nodes: [
  { kind:"group", id:"root", name:"Group", parent_id:null, control:null, sample_ids:[] },
  { kind:"specimen", id:"a", name:"Same", parent_id:"root", control:null, sample_ids:["s1","s2","s3"] },
  { kind:"specimen", id:"b", name:"Same", parent_id:null, control:null, sample_ids:["s4","s5"] },
  { kind:"specimen", id:"empty", name:"Empty", parent_id:null, control:null, sample_ids:[] },
] };
test("sample and specimen centers use only the dropped ID, including a sibling, another specimen or repeated names", () => {
  const center = (kind: "sample" | "node", id: string) =>
    replacementTargets("s2", {kind,id}, hierarchy, 10, 20);
  assert.deepEqual(center("sample","s3"), ["s3"]);
  assert.deepEqual(center("sample","s4"), ["s4"]);
  assert.deepEqual(center("node","a"), ["s1","s3"]);
  assert.deepEqual(center("node","b"), ["s4","s5"]);
  assert.deepEqual(center("node","empty"), []);
  assert.equal(center("node","root"), undefined);
  assert.equal(center("node","missing"), undefined);
  assert.equal(center("sample","s2"), undefined);
  assert.equal(replacementTargets("s2", {kind:"root"}, hierarchy, 10, 20), undefined);
  assert.equal(replacementTargets("s2", {kind:"other",id:"s1"}, hierarchy, 10, 20), undefined);
});
test("invalid and sibling insertion edges can never become analysis replacements", () => {
  for (const y of [-1,0,1,4,16,19,20,21,NaN]) for (const target of [
    {kind:"sample",id:"s3"}, {kind:"sample",id:"s4"}, {kind:"node",id:"a"},
  ] as const) assert.equal(replacementTargets("s2", target, hierarchy, y, 20), undefined);
});

function tube(id: string) {
  const channels = ["A","B","C","D","E"].map(name => ({name, label:"Marker "+name, range:200}));
  return {
    id, name:id, channels, original_channels:channels, events:12, plots:[{settings:{x:0,y:1}}],
    gates:[{id:"g1", name:"", shape:{}, x:0,y:2}], compensation_state:{channels:[1,3]}, post_gain:[1,1,1,1,2],
  } as Sample;
}
test("working aliases on plot, gate or matrix channels block the entire drop, gain-only channels stay local", () => {
  const samples = ["s1","s2","s3"].map(tube);
  const target = samples[2];
  target.channels.reverse();
  for (const i of [0,1,2,3,4]) {
    const aliases = new Map([["s3", {identity:aliasIdentity(target), values:new Map([[i,"Other"]])}]]);
    const check = () => checkReplacement({samples},"s1",["s2","s3"],aliases,{},false);
    if (i === 0) assert.doesNotThrow(check);
    else assert.throws(check, /Channel aliases differ.*s3/);
  }
});
test("matching aliases cannot obscure different marker labels on linked channels", () => {
  const samples = ["s1","s2","s3"].map(tube);
  const target = samples[2];
  target.channels[3].label = "Different";
  const aliases = new Map([["s3", {identity:aliasIdentity(target), values:new Map([[3,"Marker D"]])}]]);
  const check = (zh:boolean) => checkReplacement({samples},"s1",["s2","s3"],aliases,{},zh);
  assert.throws(() => check(false), /Marker labels differ.*s3.*D.*Different/);
  assert.throws(() => check(true), /标记不匹配.*s3.*D.*Different/);
});
test("missing and ambiguous matrix axes name the affected target and detector", () => {
  const samples = ["s1","s2","s3"].map(tube);
  const channels = samples[2].channels;
  const check = (zh:boolean) => checkReplacement({samples},"s1",["s2","s3"],new Map(),{},zh);
  channels.push(channels[3]);
  assert.throws(() => check(false), /Ambiguous compensation channel.*s3.*D/);
  channels.splice(3);
  assert.throws(() => check(true), /补偿通道缺失.*s3.*D/);
});
test("stale scopes and external references cannot be silently dropped", () => {
  const samples = ["s1","s2","s3"].map(tube);
  const check = (targets:string[], links:Parameters<typeof checkReplacement>[4] = {}) =>
    checkReplacement({samples}, "s1", targets, new Map(), links, false);
  for (const targets of [[], ["s1"], ["s1","s3"], ["s3","s3"], ["gone","s2"]]) assert.throws(() => check(targets));
  const scope = {version:1, rules:[{key:"root", options:{selection:{plots:['["s3","plot-1"]']}}}]} as const;
  const links = {scope} as unknown as Parameters<typeof checkReplacement>[4];
  assert.doesNotThrow(() => check(["s2"],links));
  assert.throws(() => check(["s2","s3"], links), /reports/);
  const overlay = () => ({layers:[{id:'["s3","g1"]'}]});
  assert.throws(() => check(["s3"], {overlay} as unknown as Parameters<typeof checkReplacement>[4]), /overlays/);
});
test("marker errors identify the exact sample, channel and matrix in both languages", () => {
  for (const matrix of [false,true]) {
    const en = "s3: marker labels differ on " + (matrix?"compensation ":"") + "channel PE-A";
    const zh = translateDiagnostic(en, "zh-CN");
    assert.match(zh, /s3.*PE-A.*标记/);
    if (matrix) assert.match(zh, /补偿/);
    assert.equal(translateDiagnostic(zh, "en-US"), en);
  }
});
