import assert from "node:assert/strict";
import test from "node:test";
import type { Channel, Sample, Workspace } from "../src/types";
import {
  boundPresentation,
  embedPresentation,
  presentationFor,
  splitPresentation,
} from "../src/project-presentation.ts";
import {
  cytometerTemplate,
  planCytometer,
  readCytometerTemplate,
  aliasIdentity,
  aliasLabel,
  aliasValues,
  applyAliases,
  canAlias,
  MAX_ALIAS_LENGTH,
  planAliases,
  reconcileAliases,
  restoreAliases,
  saveAliases,
  type ChannelAliases,
} from "../src/channel-aliases.ts";

const channel = (name: string, label = ""): Channel => ({ name, label, range: 65536 });
function fixture() {
  function sample(id: string, channels: Channel[]) {
    return {
      id,
      name: id + ".fcs",
      events: 10,
      channels,
      original_channels: structuredClone(channels),
      source_original_channels: structuredClone(channels),
    } as Sample;
  }
  const a = sample("a", [
    channel("FSC-A"),
    channel("FL1-A", "FITC"),
    channel("FL1-H", "FITC"),
    channel("FL2-A"),
    channel("Time"),
  ]);
  const b = sample("b", [
    channel("Time"),
    channel("FL2-A", "PE"),
    channel("FL1-H"),
    channel("FL1-A", "Green"),
  ]);
  const c = sample("c", [channel("FL2-A"), channel("FL1-A")]);
  const w = {
    samples: [a, b, c],
    active_id: a.id,
    experiment_hierarchy: {
      name: "Synthetic",
      nodes: [
        {
          id: "v",
          kind: "specimen",
          sample_ids: ["b", "c"],
          name: "Recipients",
          parent_id: null,
          control: null,
        },
      ],
    },
  } as Workspace;
  return { w, a, b, c };
}
const none: ChannelAliases = new Map();
const edits = (...pairs: [number, string][]) => new Map(pairs);

test("one sample: immutable working overrides, sparse restoration and independent original metadata", () => {
  const { w, a, b } = fixture();
  const original = structuredClone(w);
  const input = edits([1, "  CD3  "], [3, "CD4 荧光"]);
  const p = planAliases(w, none, a.id, input);
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.rows[0], {
    sampleId: "a",
    index: 1,
    name: "FL1-A",
    before: "FITC",
    after: "CD3",
    changed: true,
  });
  input.set(1, "unexpected later change");
  const saved = applyAliases(w, none, p);
  assert.equal(aliasLabel(saved, a, 1), "CD3");
  assert.equal(aliasLabel(saved, a, 2), "FITC");
  assert.equal(aliasLabel(saved, b, 3), "Green");
  assert.equal(aliasValues(saved, a).size, 2);
  assert.strictEqual(applyAliases(w, saved, planAliases(w, saved, a.id, aliasValues(saved, a))), saved);
  const back = applyAliases(w, saved, planAliases(w, saved, a.id, edits([1, ""], [3, "FL2-A"])));
  assert.equal(back.size, 0);
  assert.equal(aliasLabel(back, a, 1), "FITC");
  assert.equal(aliasLabel(saved, a, 1), "CD3");
  assert.equal(none.size, 0);
  assert.deepEqual(w, original);
});

test("preview and copy by exact acquisition name across reordered tubes, preserving unedited overrides", () => {
  const { w, a, b, c } = fixture();
  const start = applyAliases(w, none, planAliases(w, none, b.id, edits([2, "CD3 height"])));
  const plan = planAliases(w, start, a.id, edits([1, "CD3"], [3, "CD4"]), [c.id, b.id]);
  assert.deepEqual(plan.errors, []);
  assert.deepEqual(
    plan.rows.map((r) => [r.sampleId, r.index]),
    [
      ["a", 1],
      ["a", 3],
      ["c", 1],
      ["c", 0],
      ["b", 3],
      ["b", 1],
    ],
  );
  const next = applyAliases(w, start, plan);
  assert.equal(aliasLabel(next, b, 3), "CD3");
  assert.equal(aliasLabel(next, b, 2), "CD3 height");
  assert.equal(aliasLabel(next, c, 0), "CD4");
  assert.deepEqual(aliasValues(start, b), edits([2, "CD3 height"]));
  const reset = applyAliases(w, next, planAliases(w, next, a.id, edits([1, ""]), [b.id]));
  assert.equal(aliasLabel(reset, a, 1), "FITC");
  assert.equal(aliasLabel(reset, b, 3), "Green");
  assert.equal(aliasLabel(reset, c, 1), "CD3");
});

test("one incompatible recipient blocks all writes, including the source", () => {
  const { w, a, b, c } = fixture();
  for (const [targets, reason] of [
    [["b", "c"], "missing"],
    [["c", "c"], "target"],
    [["a"], "target"],
    [["d"], "sample"],
  ] as const) {
    const p = planAliases(w, none, a.id, edits([2, "CD5"]), targets);
    assert.ok(p.errors.some((e) => e.reason === reason));
    assert.throws(() => applyAliases(w, none, p));
  }
  c.channels[1].name = "fl1-a";
  c.channels[1].label = "FL1-A";
  assert.equal(planAliases(w, none, a.id, edits([1, "CD3"]), ["c"]).errors[0].reason, "missing");
  b.channels.push(channel("fl1-a"));
  assert.equal(planAliases(w, none, a.id, edits([1, "CD3"]), ["b"]).errors[0].reason, "ambiguous");
  a.original_channels.push(channel("FL1-A"));
  assert.equal(canAlias(a, 1), false);
  assert.equal(planAliases(w, none, a.id, edits([1, "CD3"])).errors[0].reason, "ambiguous");
  w.samples.push(structuredClone(a));
  assert.equal(planAliases(w, none, a.id, edits([1, "CD3"])).errors[0].reason, "sample");
});

test("reject technical, unavailable and derived channels; reject formatting controls and invalid labels", () => {
  const { w, a } = fixture();
  a.channels.push(channel("Dye-A"));
  assert.equal(canAlias(a, 5), false);
  for (const name of [
    "FSC-H",
    "VSSC-A",
    "Time",
    "FS Lin",
    "EventWidth",
    "MFI-A",
    "FL1-W",
    "Weight",
    "Ref-L1",
  ]) {
    a.channels[0].name = a.original_channels[0].name = name;
    assert.equal(canAlias(a, 0), false, name);
  }
  a.unavailable_channels = { 1: "Missing" };
  assert.equal(planAliases(w, none, a.id, edits([1, "CD3"])).errors[0].reason, "ineligible");
  for (const value of [
    "x\t",
    "x\n",
    "x\0",
    "\u200B",
    "\u202E",
    "\uD800",
    "A".repeat(MAX_ALIAS_LENGTH + 1),
  ]) {
    const p = planAliases(w, none, a.id, edits([3, value]));
    assert.equal(p.errors[0].reason, "invalid");
  }
});

test("prevent collisions with original names, labels or overrides, but allow simultaneous swaps", () => {
  const { w, a, b } = fixture();
  for (const value of ["fl1-h", "ｆｌ１-ｈ", " time ", "fItC"]) {
    const p = planAliases(w, none, a.id, edits([3, value]));
    assert.equal(p.errors[0].reason, "conflict");
  }
  const clash = planAliases(w, none, a.id, edits([1, "pe"]), [b.id]);
  assert.equal(clash.errors[0].sampleId, b.id);
  assert.throws(() => applyAliases(w, none, clash));
  const duplicate = planAliases(w, none, a.id, edits([1, "CD3"], [3, "cd3"]));
  assert.equal(duplicate.errors.length, 2);
  const state = applyAliases(w, none, planAliases(w, none, b.id, edits([1, "CD4"], [3, "CD8"])));
  const swap = planAliases(w, state, b.id, edits([1, "CD8"], [3, "CD4"]));
  assert.equal(aliasLabel(applyAliases(w, state, swap), b, 3), "CD4");
});

test("stale sample, channel, specimen membership and in-flight label changes invalidate preview", () => {
  const { w, a, b, c } = fixture();
  const p = planAliases(w, none, a.id, edits([1, "CD3"]), [b.id, c.id]);
  for (const change of [
    (x: Workspace) => x.samples[0].channels.reverse(),
    (x: Workspace) => x.samples[1].events++,
    (x: Workspace) => (x.samples[2].name = "other.fcs"),
    (x: Workspace) => (x.samples[1].source_original_channels![1].name = "renamed"),
    (x: Workspace) => x.samples[0].original_channels[0].range++,
    (x: Workspace) => x.experiment_hierarchy!.nodes[0].sample_ids.pop(),
  ]) {
    const fresh = structuredClone(w);
    change(fresh);
    assert.throws(() => applyAliases(fresh, none, p));
  }
  const revised = applyAliases(w, none, planAliases(w, none, b.id, edits([2, "CD1"])));
  assert.throws(() => applyAliases(w, revised, p));
  const switched = { ...w, active_id: c.id };
  assert.equal(applyAliases(switched, none, p).size, 3);
  p.rows[0].after = "tampered";
  assert.throws(() => applyAliases(w, none, p));
});

test("presentation section round-trips sparse edits, survives display rename, never rebinds reused IDs", () => {
  const { w, a, b } = fixture();
  assert.equal(saveAliases(w, none), undefined);
  assert.equal(restoreAliases(w, undefined).size, 0);
  const state = applyAliases(w, none, planAliases(w, none, a.id, edits([1, "CD4"]), [b.id]));
  const body = '{"events":[1.0,9007199254740993]}';
  const settings = presentationFor(w, { channelAliases: saveAliases(w, state) })!;
  const project = splitPresentation(embedPresentation(body, settings));
  assert.equal(project.text, body);
  const raw = boundPresentation(w, project.presentation)!.channelAliases;
  assert.deepEqual(restoreAliases(w, raw), state);
  assert.strictEqual(reconcileAliases(w, state), state);
  const original = aliasIdentity(a);
  a.sourceName = a.name;
  a.name = "custom";
  assert.equal(aliasIdentity(a), original);
  assert.deepEqual(restoreAliases(w, raw), state);
  b.events++;
  assert.equal(aliasValues(state, b).size, 0);
  assert.equal(planAliases(w, state, b.id, edits([3, "CD3"])).errors[0].reason, "stale");
  assert.throws(() => saveAliases(w, state));
  assert.throws(() => restoreAliases(w, raw));
  const kept = reconcileAliases(w, state);
  assert.equal(kept.size, 1);
  assert.equal(aliasLabel(kept, a, 1), "CD4");
});

test("untrusted archive rejects duplicates, foreign columns, non-canonical values and unsupported sections", () => {
  const { w, a } = fixture();
  const state = applyAliases(w, none, planAliases(w, none, a.id, edits([1, "CD4"])));
  const raw = saveAliases(w, state)!;
  const row = raw.rows[0];
  for (const bad of [
    null,
    {},
    [],
    { ...raw, version: 2 },
    { ...raw, events: [] },
    { ...raw, rows: [] },
    { ...raw, rows: [row, row] },
    { ...raw, rows: [{ ...row, id: "b" }] },
    { ...raw, rows: [{ ...row, identity: "" }] },
    { ...raw, rows: [{ ...row, values: [] }] },
    ...[
      [1, "CD4"],
      [-1, "CD3"],
      [3, "cd4"],
      [3, ""],
      [3, null],
      [0, "new"],
      [3, "\u0000"],
      [3, " CD3 "],
      ["3", "CD3"],
    ].map((pair) => ({ ...raw, rows: [{ ...row, values: [...row.values, pair] }] })),
  ])
    assert.throws(() => restoreAliases(w, bad));
});

test("collected cytometer settings transfer only aliases on named editable parameters", () => {
  const {w,a,b} = fixture();
  const original = structuredClone(w);
  const edited = applyAliases(w, none, planAliases(w, none, a.id, edits([1,"Marker A"],[3,"Marker B"])));
  const prior = applyAliases(w, edited, planAliases(w, edited, b.id, edits([2,"Old"])));
  const file = cytometerTemplate(a,prior);
  assert.deepEqual(file, {
    format:"flowforge-cytometer-aliases",
    version:1,
    parameters:[["FL1-A","Marker A"],["FL1-H",""],["FL2-A","Marker B"]]
  });
  const loaded = readCytometerTemplate(JSON.stringify(file));
  assert.deepEqual(loaded,file);
  const plan = planCytometer(w, prior, loaded, [b.id]);
  assert.deepEqual(plan.errors,[]);
  assert.deepEqual(plan.rows.map(r=>[r.sampleId,r.index,r.before,r.after]), [
    ["b",3,"Green","Marker A"],["b",2,"Old",""],["b",1,"PE","Marker B"],
  ]);
  const next = applyAliases(w,prior,plan);
  assert.deepEqual([...aliasValues(next,b)],[[3,"Marker A"],[1,"Marker B"]]);
  assert.equal(aliasValues(next,a),aliasValues(prior,a));
  assert.equal(aliasValues(prior,b).get(2),"Old");
  assert.deepEqual(w,original);
});

test("cytometer file rejects foreign data, non-alias settings, invalid channel names and oversized aliases", () => {
  const {a} = fixture();
  const file = cytometerTemplate(a,none);
  for (const invalid of [
    null, {}, {...file,version:2}, {...file,format:"other"}, {...file,gains:{A:123}},
    ...[[],[["ZZ","A"],["zz","B"]],[["FL1",null]],[["FL1"," A "]],[["FL1","A".repeat(81)]],
      [["","A"]],[["FL1\n","A"]],[["a","a",3]]].map(parameters=>({...file,parameters}))
  ]) assert.throws(()=>readCytometerTemplate(JSON.stringify(invalid)));
  assert.throws(()=>readCytometerTemplate(" ".repeat(1024*1024)+JSON.stringify(file)));
});

test("cytometer batch blocks unknown, noneditable or duplicate targets and changed aliases", () => {
  const {w,a,b,c} = fixture();
  const file = cytometerTemplate(a,none);
  for (const ids of [[c.id,b.id],[b.id,c.id],[b.id,b.id],[a.id,"missing"]]) {
    const plan = planCytometer(w,none,file,ids);
    assert.ok(plan.errors.length);
    assert.throws(()=>applyAliases(w,none,plan));
  }
  const readOnly = planCytometer(w,none,{...file,parameters:[["Time","T"]]},[a.id,b.id]);
  assert.ok(readOnly.errors.every(e=>e.reason==="ineligible"));
  assert.throws(()=>applyAliases(w,none,readOnly));
  const stale = planCytometer(w,none,file,[b.id]);
  const changed = applyAliases(w,none,planAliases(w,none,b.id,edits([2,"Marker"])));
  assert.throws(()=>applyAliases(w,changed,stale));
});
