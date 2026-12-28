import test from "node:test";
import assert from "node:assert/strict";
import type { Workspace } from "../src/types";
import type { AnalysisTemplate } from "../src/template-file";
import { type BlankRow, archivePlatePlans, plannedIssue, readUnplaced } from "../src/plate-plans.ts";
import {
  parseSpecimens,
  readSpecimens,
  serializeSpecimens,
  specimenNodes,
  specimenTargets,
  specimenNames,
  specimenBlanks,
  specimenPlan, wholeSpecimens, replicateSpecimens, readSpecimenCopies, wholePendingSpecimens, canDuplicateSpecimen,
} from "../src/specimen-template.ts";
const w = {
  experiment_hierarchy: {
    name: "X",
    nodes: [
      { kind: "group", name: "Panel", id: "group", sample_ids: [] },
      { kind: "group", name: "Set", id: "nested", parent_id: "group", sample_ids: [] },
      { kind: "specimen", id: "a", name: "Alpha", sample_ids: ["s2", "s1"], parent_id: "group" },
      { kind: "specimen", id: "b", name: "Beta", sample_ids: ["s4", "s3"], parent_id: "nested" },
      { kind: "specimen", id: "c", name: "Beta", sample_ids: ["s5"] },
      {
        kind: "specimen",
        id: "ctrl",
        name: "Unstained",
        sample_ids: ["s6"],
        control: { kind: "ordinary" },
      },
      { kind: "specimen", id: "empty", name: "Empty", sample_ids: [] },
    ],
  },
  samples: Array.from({ length: 6 }, (_, i) => ({
    id: "s" + (i + 1),
    name: "Tube " + (i + 1),
    events: 10,
    annotations: { note: "NOT FOR EXPORT", keywords: { Marker: "K" + i } },
  })),
} as unknown as Workspace;
const sample = (id: string) =>
  ({
    version: 3,
    format: "flowforge-analysis-template",
    labels: ["X"],
    channels: ["A"],
    keywords: { Marker: "tag-" + id },
    plots: [{ id: "p", name: "plot-" + id }],
    gates: [],
    active_plot_id: "p",
  }) as unknown as AnalysisTemplate;
const read = async () =>
  (
    await readSpecimens(w, "a", async (id, keys) => {
      assert.deepEqual(keys, ["Marker"]);
      return sample(id);
    })
  )[0];
test("read in hierarchy order, never alphabetical or project order", async () => {
  const clip = await read();
  assert.deepEqual(
    clip.samples.map((s) => s.name),
    ["Tube 2", "Tube 1"],
  );
  assert.deepEqual(
    specimenNodes(w, "group", "a").map((n) => n.id),
    ["b"],
  );
  assert.deepEqual(
    specimenNodes(w, undefined, "a").map((n) => n.id),
    ["b", "c"],
  );
  assert.deepEqual(specimenNodes(w, "unknown"), []);
  assert.deepEqual(
    specimenTargets(w, specimenNodes(w, "group", "a"), clip).map((t) => [t.id, t.index, t.path]),
    [
      ["s4", "0", "Panel / Set / Beta"],
      ["s3", "1", "Panel / Set / Beta"],
    ],
  );
});
test("file excludes node IDs, events, notes and all unselected user fields", async () => {
  const clip = await read();
  for (const include of [true, false]) {
    const text = serializeSpecimens([clip], include);
    assert.doesNotMatch(text, /NOT FOR EXPORT|events|"source"|sample_ids/);
    assert.equal(text.includes("Marker"), include);
    const parsed = parseSpecimens("\ufeff" + text)[0];
    assert.equal(parsed.source, undefined);
    assert.equal(parsed.samples[0].template.version, include ? 3 : 1);
    assert.equal(parsed.samples[1].template.plots[0].name, "plot-s1");
  }
  assert.equal(clip.samples[0].template.version, 3);
});
test("reject forged node IDs, nested sets, missing plot, oversized input and template keywords", async () => {
  const c = await read();
  const valid = JSON.parse(serializeSpecimens([c], true));
  for (const patch of [
    (v: any) => (v.specimens[0].source = "a"),
    (v: any) => (v.specimens[0].samples[0].events = 2),
    (v: any) => (v.specimens[0].samples[0].template.plots = []),
    (v: any) => (v.specimens[0].samples[0].template.keywords.Marker = 42),
    (v: any) =>
      (v.specimens[0].samples[0].template = {
        format: "flowforge-analysis-set",
        version: 1,
        samples: [sample("1")],
      }),
    (v: any) => (v.specimens[0].name = "  "),
    (v: any) => (v.version = 2),
  ]) {
    const obj = structuredClone(valid);
    patch(obj);
    assert.throws(() => parseSpecimens(JSON.stringify(obj)));
  }
  assert.throws(() => parseSpecimens(" ".repeat(1900001)), /1.9 MB/);
  await assert.rejects(readSpecimens(w, "empty", async (id) => sample(id)));
});
test("unequal target sizes require explicit choices and cannot silently cycle", async () => {
  const clip = await read();
  const t = specimenTargets(w, specimenNodes(w, undefined, clip.source), clip);
  assert.deepEqual(
    t.map((r) => r.index),
    ["0", "1", ""],
  );
  assert.throws(() => specimenPlan(clip, t, "replace", false, true));
  t[2].index = "1";
  const chosen = specimenPlan(clip, t, "match", true, true);
  assert.deepEqual(
    chosen.rows.map((r) => [r.sample_id, r.template.keywords?.Marker, r.rename_conflicts]),
    [
      ["s4", "tag-s2", true],
      ["s3", "tag-s1", true],
      ["s5", "tag-s1", true],
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(specimenPlan(clip, t, "append", false, true)),
    /Marker|rename_conflicts|keyword_names/,
  );
  assert.throws(() => specimenPlan(clip, [t[0], t[0]], "append", false, false));
  assert.throws(() => specimenTargets(w, specimenNodes(w), clip));
});
test("duplicate uses distinct sibling names, splits analysis and annotations, and survives presentation restore", async () => {
  const clip = await read();
  const clips = [clip, clip];
  const names = specimenNames(w, [], "group", clips);
  assert.deepEqual(names, ["Alpha 2", "Alpha 3"]);
  const rows = specimenBlanks(clips, names, "group", undefined, true, ["q1", "q2", "q3", "q4"]);
  assert.equal(
    plannedIssue(w, rows, (en) => en),
    "",
  );
  assert.deepEqual(
    rows.map((t) => t.keywords?.Marker),
    ["tag-s2", "tag-s1", "tag-s2", "tag-s1"],
  );
  assert(rows.every((r) => r.parent_id === "group" && r.unplaced && !r.template?.keywords));
  assert.deepEqual(readUnplaced(archivePlatePlans(rows)), rows);
  assert.throws(() => specimenBlanks(clips, ["ABC", "abc"], undefined, undefined, false, []));
});
test("empty destination receives reservations only and deduplicates long names", async () => {
  const clip = await read();
  for (const row of clip.samples) row.name = "测".repeat(128);
  const rows = specimenBlanks([clip], ["Alpha"], undefined, "empty", false, ["q1", "q2"]);
  assert(
    rows.every(
      (r) => r.specimen_id === "empty" && !r.specimen_name && !r.keywords && r.name.length === 120,
    ),
  );
  assert.equal(
    plannedIssue(w, rows, (en) => en),
    "",
  );
  assert.equal(rows[1].name.slice(-2), " 2");
});

test("work list duplicates only complete specimens and reads each in tree order", async () => {
  const included = wholeSpecimens(w, ["s3","s2","s1","s4"]);
  assert.deepEqual(included, ["a","b"]);
  for (const ids of [[], ["s1"], ["s2","s1","s4"], ["s6"], ["s1","s1","s2"], ["s2","s1","missing"]])
    assert.deepEqual(wholeSpecimens(w, ids), []);
  const readIds: string[] = [];
  const clips = await readSpecimens(w, undefined, async id => {readIds.push(id);return sample(id)}, ["b","a"]);
  assert.deepEqual(clips.map(c=>c.source), included);
  assert.deepEqual(readIds, ["s2","s1","s4","s3"]);
  for (const ids of [[], ["a","a"], ["a","ctrl"], ["a","empty"], ["missing"]])
    await assert.rejects(readSpecimens(w, undefined, async id=>sample(id), ids));
});

test("work list template copies preserve slots and independent metadata without duplicating event data", async () => {
  const source = await read();
  const clips = replicateSpecimens([source], 3, 4090);
  assert.equal(clips.length, 3);
  const names = specimenNames(w, [], "group", clips);
  assert.deepEqual(names, ["Alpha 2","Alpha 3","Alpha 4"]);
  const result = specimenBlanks(clips,names,"group",undefined,true,Array.from({length:6},(_,i)=>"W"+i));
  assert.deepEqual(result.map(r=>r.keywords?.Marker), ["tag-s2","tag-s1","tag-s2","tag-s1","tag-s2","tag-s1"]);
  assert.equal(archivePlatePlans(result)?.templates.length, 2);
  result[0].keywords!.Marker="independent";
  assert.equal(result[2].keywords?.Marker,"tag-s2");
  assert.equal(source.samples[0].template.keywords?.Marker,"tag-s2");
  assert.deepEqual(readUnplaced(archivePlatePlans(result)),result);
  assert.doesNotMatch(JSON.stringify(result),/column_bits|events|annotations|NOT FOR EXPORT/);
  for (const copies of [0,-1,4,2.1,Number.NaN, Number.MAX_SAFE_INTEGER])
    assert.throws(()=>replicateSpecimens([source],copies,4090));
});

test("duplication strips acquisition IDs and values bound to statistics",async()=>{
  const mixed=structuredClone(w);
  Object.assign(mixed.samples[0].annotations!,{keywords:{GUID:"old",Live:"2%",Marker:"test"},statistics:{Live:{}}});
  await readSpecimens(mixed,"a",async(id,fields)=>{
    assert.deepEqual(fields,["Marker"]);
    return sample(id);
  },undefined,true);
  const clip=await read();
  const names=specimenNames(w,[],"group",replicateSpecimens([clip],2048,0));
  assert.equal(new Set(names).size,2048);
  assert.equal(names[2047],"Alpha 2049");
});

const reserved: BlankRow[] = [
  {id:"p0", specimen_id:"empty", name:"Held", location:{plate:"P",well:"A1"}, keywords:{Lot:"A"}},
  {id:"p1", specimen_name:"Solo", parent_id:"group", name:"Tube A", unplaced:true, note:"sample note",
    keywords:{Keep:"X",GUID:"PRIVATE"}, follow:{source:"s1",matrix:true,report:true,skipGroup:false}},
  {id:"p2", specimen_name:"Solo", parent_id:"group", name:"Tube B", location:{plate:"P",well:"B1"}},
  {id:"p3", specimen_name:"Solo", parent_id:"nested", name:"Tube C", unplaced:true},
  {id:"p4", specimen_id:"a", name:"Run later", unplaced:true, note:"later"},
];
const noRead = async () => { throw Error("unexpected event read"); };
test("whole pending specimens stay within their own parent and require complete valid selections",async()=>{
  const ids = ["p0","p1","p2","p3"];
  const w2 = structuredClone(w);
  const entry=w2.experiment_hierarchy!.nodes.find(n=>n.id==="empty");
  assert.ok(canDuplicateSpecimen(w2,reserved,entry));
  assert.equal(canDuplicateSpecimen(w2,[],entry),false);
  for (const partial of [["p1"], ["p3","p1"], ["p2","p2"], ["p0","unknown"], ["p4"]]) {
    assert.deepEqual(wholePendingSpecimens(w2,reserved,partial),[]);
    await assert.rejects(readSpecimenCopies(w2,reserved,{kind:"duplicate",pendingIds:partial},noRead));
  }
  const chosen = await readSpecimenCopies(w2,reserved,{kind:"duplicate",pendingIds:ids},noRead);
  const copies = replicateSpecimens(chosen,2,reserved.length);
  const names = specimenNames(w2,reserved,undefined,copies);
  assert.deepEqual(names,["Empty 2","Solo 2","Solo 2","Empty 3","Solo 3","Solo 3"]);
  const rows = specimenBlanks(copies,names,undefined,undefined,true,Array.from({length:8},(_,i)=>"copy"+i));
  assert.equal(plannedIssue(w2,rows,en=>en,reserved),"");
  assert.deepEqual(rows.slice(0,4).map(row=>row.parent_id),[undefined,"group","group","nested"]);
  assert.deepEqual(rows[1].keywords,{Keep:"X"});
  assert.ok(rows.every(r=>!r.specimen_id && r.unplaced && !r.note && !r.location && !r.follow && !r.template));
  assert.doesNotMatch(JSON.stringify(rows),/PRIVATE|sample note|GUID|source|column_bits|events/);
  assert.deepEqual(readUnplaced(archivePlatePlans(rows)),rows);
  rows[1].keywords!.Keep="Y";
  assert.equal(rows[5].keywords!.Keep,"X");
  assert.equal(reserved[1].keywords!.Keep,"X");
  const onlyBlank = await readSpecimenCopies(w2,reserved,{kind:"duplicate",node:"empty"},noRead);
  assert.deepEqual(onlyBlank,[chosen[0]]);
});

test("mixed specimen copies retain loaded then pending order and allow notes independently from keywords",async()=>{
  const w2=structuredClone(w);
  const source = (id:string) => {
    const { keywords, ...value } = sample(id);
    return {...value,version:1} as AnalysisTemplate;
  };
  for (const s of w2.samples) Object.assign(s,{plots:source(s.id).plots,gates:[]});
  const originals=structuredClone(reserved);
  const mixed=originals.map(r=>r.id==="p4"?{...r,template:source("held")}:r);
  const seen:string[]=[];
  const draft=await readSpecimenCopies(w2,mixed,{kind:"duplicate",node:"a"},async id=>{
    seen.push(id);return source(id);
  });
  assert.deepEqual(seen,["s2","s1"]);
  const copies=specimenBlanks(draft,["Set 2"],undefined,undefined,false,["d0","d1","d2"],true);
  assert.deepEqual(copies.map(r=>r.name),["Tube 2","Tube 1","Run later"]);
  assert.deepEqual(copies.map(r=>r.template?.plots[0].name),["plot-s2","plot-s1","plot-held"]);
  assert.deepEqual(copies.map(r=>r.note),["NOT FOR EXPORT","NOT FOR EXPORT","later"]);
  assert.ok(copies.every(r=>r.unplaced&&!r.keywords&&!r.location&&!r.follow&&r.parent_id==="group"));
  assert.equal(plannedIssue(w2,copies,en=>en,mixed),"");
  assert.deepEqual(readUnplaced(archivePlatePlans(copies)),copies);
  for(const sources of [["a","ctrl"],["a","missing"],["a","a"],[]])
    await assert.rejects(readSpecimenCopies(w2,mixed,{kind:"duplicate",sources},noRead));
  Object.assign(w2.samples[0],{ordinary_control:true});
  await assert.rejects(readSpecimenCopies(w2,mixed,{kind:"duplicate",node:"a"},noRead));
});
