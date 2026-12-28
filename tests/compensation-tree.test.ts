import test from "node:test";
import assert from "node:assert/strict";
import type { Sample, Workspace } from "../src/types";
import {
  aggregateClip,
  aggregateClipMatches,
  canCopyMatrix,
  copyFreezesFit,
  sharingSelection,
  checkedTransfer,
  clipMatches,
  compensationTargets,
  controlScope,
  linkSource,
  linkState,
  matrixClip,
  transferInput,
  type TransferRow,
} from "../src/compensation-tree.ts";
import { translateDiagnostic } from "../src/i18n-core.ts";
const make = () => {
  const samples = ["source", "receiver", "raw", "sub", "outside", "spectral", "donor"].map((id) => ({
    id,
    events: 23,
    name: "Tube A",
    compensation_control: id === "source",
    compensation_group: id === "outside" ? "G2" : "G1",
    compensation_source_id: id === "receiver" ? "source" : null,
    effective_compensation_source_id: ["receiver", "raw", "sub"].includes(id) ? "source" : null,
    original_channels: [{ name: "A" }, { name: "B" }],
    compensation_state:
      id === "raw"
        ? null
        : {
            method: "compensation",
            matrix: [
              [1, 0.11],
              [0.03, 1],
            ],
            channels: [0, 1],
            weights: null,
          },
    fcs_detector_spectral: id === "spectral",
    ordinary_control: id === "donor" ? {} : undefined,
  }));
  return {
    samples,
    explicit_experiment_hierarchy: true,
    experiment_hierarchy: {
      nodes: [
        {
          id: "control",
          kind: "specimen",
          sample_ids: ["source"],
          parent_id: "top",
          scope_enabled: true,
          control: { kind: "ordinary", source_id: "source" },
        },
        { id: "top", kind: "group", sample_ids: [] },
        { id: "inner", parent_id: "top", kind: "group", sample_ids: [] },
        { id: "a", kind: "specimen", sample_ids: ["raw", "receiver"], parent_id: "top" },
        { id: "b", kind: "specimen", sample_ids: ["sub", "spectral"], parent_id: "inner" },
        { id: "outsideNode", kind: "specimen", sample_ids: ["outside"] },
        {
          id: "donorNode",
          kind: "specimen",
          sample_ids: ["donor"],
          control: { kind: "ordinary_specimen", specimen_id: "other" },
        },
      ],
    },
  } as unknown as Workspace;
};
test("source snapshot freezes the accepted model and all original detector identities only", () => {
  const w = make(),
    s = w.samples[0],
    clip = matrixClip(s)!;
  assert.deepEqual(Object.keys(clip).sort(), ["channels", "model", "source"]);
  assert(clipMatches(clip, s));
  s.original_channels.reverse();
  assert(!clipMatches(clip, s));
  assert.throws(() => transferInput(w, { kind: "paste", clip, ids: ["raw"] }, "copy"), /source changed/);
  s.original_channels.reverse();
  s.compensation_state!.matrix[0][1] = 0.2;
  assert(!clipMatches(clip, s));
  assert.equal(clip.model.matrix[0][1], 0.11);
  assert(!canCopyMatrix(w.samples[2]));
  assert(!canCopyMatrix(w.samples[5]));
  assert(!canCopyMatrix({ ...s, compensation_copy: { can_copy: false } } as Sample));
});
test("structural filtering retains incomplete ordinary samples for explicit validation", () => {
  const w = make(),
    ids = w.samples.map((s) => s.id);
  w.samples[2].original_channels.length = 1;
  assert.deepEqual(compensationTargets(w, [...ids, "raw", "gone"], "sub"), ["receiver", "raw", "outside"]);
  assert.deepEqual(controlScope(w, "source"), ["raw", "receiver", "sub"]);
  assert.equal(linkSource(w, ["raw", "sub"]), "source");
  assert.equal(linkSource(w, ["raw", "outside"]), undefined);
  assert.equal(linkSource(w, ["raw", "source"]), undefined);
  assert.equal(linkSource(w, []), undefined);
  w.samples[2].effective_compensation_source_id = null;
  assert.equal(linkSource(w, ["raw", "sub"]), undefined);
});
test("legacy groups link through same group only, including raw targets", () => {
  const w = make();
  w.explicit_experiment_hierarchy = false;
  delete w.experiment_hierarchy;
  assert.equal(linkSource(w, ["raw", "sub"]), "source");
  assert.equal(linkSource(w, ["outside"]), undefined);
  assert.deepEqual(controlScope(w, "source"), ["receiver", "raw", "sub"]);
});
test("link counts exclude controls and count donors separately from recipients", () => {
  const w = make();
  const all = w.samples.map((s) => s.id);
  assert.deepEqual(linkState(w, all), { linked: 1, total: 4, status: "partial" });
  assert.deepEqual(linkState(w, ["receiver"]), { linked: 1, total: 1, status: "all" });
  assert.deepEqual(linkState(w, ["source", "spectral"]), { linked: 0, total: 0, status: "none" });
  w.samples[3].ordinary_source = { specimen_id: "other" };
  assert.equal(linkState(w, all).linked, 2);
  assert.equal(linkState(w, all, "source").linked, 1);
});
test("unlink never sends a source, publication delegates the full scope to the engine", () => {
  const w = make(),
    ids = ["receiver", "raw"],
    source = "source";
  assert.deepEqual(transferInput(w, { kind: "unlink", ids }, "unlink"), {
    mode: "unlink",
    target_ids: ids,
  });
  for (const mode of ["publish", "unpublish"] as const) {
    const v = transferInput(w, { kind: mode, source, ids }, mode);
    assert.deepEqual(v, {
      mode,
      source_id: source,
      expected_model: w.samples[0].compensation_state,
      target_ids: [],
    });
  }
  for (const mode of ["copy", "independent", "link"] as const) {
    const plan = transferInput(w, { kind: "paste", ids, clip: matrixClip(w.samples[0]) }, mode);
    assert.deepEqual(plan, {
      mode,
      source_id: source,
      target_ids: ids,
      expected_model: w.samples[0].compensation_state,
    });
  }
  for (const wrong of [[], ["raw", "raw"], ["source"]])
    assert.throws(() => transferInput(w, { kind: "paste", ids: wrong, source }, "copy"));
});
test("changed or incomplete target identities never receive a usable confirmation", () => {
  const w = make(),
    plan = transferInput(w, { kind: "link", ids: ["receiver", "raw"], source: "source" }, "link");
  const rows = (...ids: string[]) => ids.map((sample_id) => ({ sample_id }) as TransferRow);
  const valid = { base: "snapshot", rows: rows("raw", "receiver") };
  assert.equal(checkedTransfer(plan, valid, w), valid);
  for (const x of [
    rows("raw"),
    rows("raw", "sub"),
    rows("raw", "raw"),
    rows("source", "receiver"),
    rows("missing", "raw"),
  ])
    assert.throws(() => checkedTransfer(plan, { ...valid, rows: x }, w));
  assert.throws(() => checkedTransfer(plan, { ...valid, base: "" }, w));
});
test("Chinese and English compensation messages distinguish stale, overlap and missing channels", () => {
  for (const [raw, match] of [
    ["Compensation transfer changed. Preview again.", /重新预览/],
    ["Published compensation scopes must not overlap", /重叠/],
    ["Source compensation changed. Copy the matrix again.", /重新复制/],
  ] as const) {
    assert.match(translateDiagnostic(raw, "zh-CN"), match);
    assert.equal(translateDiagnostic(raw, "en-US"), raw);
  }
  assert.match(translateDiagnostic("目标样本 Mix 缺少补偿模型所需原始通道 FL9-A", "en-US"), /Mix.*FL9-A/);
});

test("ordinary unlink is independent of the source and rejects mixed target types", () => {
  const w = make();
  w.samples[3].ordinary_source = { specimen_id: "other" };
  assert.deepEqual(sharingSelection(w, ["receiver", "raw", "sub"]), {
    allOrdinary: true, mixed: false, linked: ["receiver", "sub"],
  });
  for (const type of ["source", "donor", "spectral", "stale"]) {
    assert.equal(sharingSelection(w, ["receiver", type]).mixed, true);
  }
  assert.equal(sharingSelection(w, ["spectral"]).mixed, false);
});

test("show a manual override even for unchanged copied coefficients", () => {
  const sample = make().samples[1];
  assert.equal(copyFreezesFit(sample, "copy"), false);
  sample.auto_compensation = {
    input: { controls: [{ parameter: "A" }, { parameter: "B" }] },
    manual_parameters: ["B"],
  } as Sample["auto_compensation"];
  for (const mode of ["copy", "independent"] as const) assert.equal(copyFreezesFit(sample, mode), true);
  for (const mode of ["link", "unlink", "publish", "unpublish"] as const) assert.equal(copyFreezesFit(sample, mode), false);
  sample.auto_compensation!.manual_parameters.push("A");
  assert.equal(copyFreezesFit(sample, "copy"), false);
});

function specimenWorkspace() {
  const w = make();
  const node = w.experiment_hierarchy!.nodes.find(n => n.id === "donorNode")!;
  node.name = "Panel";
  node.sample_ids.push("second");
  const first = w.samples.find(s => s.id === "donor")!;
  const second = {...structuredClone(first),id:"second"};
  w.samples.push(second);
  const donors = [first,second].map((s,i) => {
    const parameter = i ? "B" : "A";
    const owner = {specimen_id:"other",parameter,status:"valid",error:null};
    s.ordinary_control = owner as Sample["ordinary_control"];
    return {...owner,sample_id:s.id};
  });
  w.ordinary_specimens = [{
    id:"other",
    config:{node_id:node.id, controls:donors.map(({sample_id,parameter})=>({sample_id,parameter}))},
    aggregate:{parameters:["A","B"],matrix:[[1,.37],[.45,1]]}, donors,
  }] as unknown as Workspace["ordinary_specimens"];
  return w;
}
test("Tree aggregate copy uses the accepted named model, never the first donor or automatic fit",()=>{
  const w = specimenWorkspace(),clip = aggregateClip(w,"donorNode")!;
  const action = {kind:"paste" as const,ids:["raw","receiver"],clip};
  assert.equal(clip.source,undefined);
  const plan = transferInput(w,action,"independent");
  assert.deepEqual(plan,{
    mode:"independent",specimen_id:"other",expected_aggregate:{parameters:["A","B"],matrix:[[1,.37],[.45,1]]},
    target_ids:["raw","receiver"],
  });
  for (const mode of ["copy","link","publish","unlink","unpublish"] as const)
    assert.throws(()=>transferInput(w,action,mode));
  assert.throws(()=>transferInput(w,{...action,source:"donor"},"independent"));
  for(const id of ["donor","second","missing","spectral","source"])
    assert.throws(()=>transferInput(w,{...action,ids:["raw",id]},"independent"));
  w.ordinary_specimens![0].aggregate.matrix[1][0]=.451;
  assert.equal(clip.aggregate.matrix[1][0],.45);
  assert.equal(aggregateClipMatches(w,clip),false);
  assert.throws(()=>transferInput(w,action,"independent"));
});
test("Tree aggregate copy rejects stale ownership, invalid donors, missing nodes and stale maps",()=>{
  const w = specimenWorkspace(), clip = aggregateClip(w,"donorNode")!;
  const owner=w.ordinary_specimens![0];
  assert.equal(aggregateClip(w,"control"),undefined);
  owner.donors[1].status="invalid";
  assert.equal(aggregateClip(w,"donorNode"),undefined);
  owner.donors[1].status="valid";
  owner.config.controls[0].positive_gate_id="different";
  assert.equal(aggregateClipMatches(w,clip),false);
  delete (owner.config.controls[0] as Partial<typeof owner.config.controls[0]>).positive_gate_id;
  const plan=transferInput(w,{kind:"paste",ids:["raw"],clip},"independent");
  const row={sample_id:"raw",link_after:null,blocked:null,channels:[
    {name:"A",source:0,target:0},{name:"B",source:1,target:1},
  ]} as TransferRow;
  const preview={base:"current",rows:[row]};
  assert.equal(checkedTransfer(plan,preview,w),preview);
  row.link_after="donor";
  assert.throws(()=>checkedTransfer(plan,preview,w));
  row.link_after=null;
  row.channels[1].target=0;
  assert.throws(()=>checkedTransfer(plan,preview,w));
  owner.config.node_id="otherNode";
  assert.equal(aggregateClip(w,"donorNode"),undefined);
});
