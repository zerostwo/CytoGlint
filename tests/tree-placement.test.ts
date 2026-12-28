import { test } from "node:test";
import assert from "node:assert/strict";
import type { Workspace, ExperimentNode } from "../src/types";
import {
  insertion,
  branchInsertion,
  adjacent,
  treeEdge,
  fitsSpecimen,
  newGroup,
  newSpecimen,
  commonParent,
  labelIssue,
} from "../src/tree-placement.ts";
const create = () => {
  const node = (id: string, parent_id: string | null, ids?: string[]) => ({
    id,
    name: id,
    parent_id,
    sample_ids: ids ?? [],
    kind: ids ? "specimen" : "group",
    control: null,
  });
  return {
    active_id: "x",
    samples: ["x", "y", "z", "out"].map((id) => ({ id })),
    can_undo_organization: false,
    experiment_hierarchy: {
      name: "Research",
      nodes: [
        node("Top", null, ["out"]),
        node("A", null),
        node("B", null),
        node("C", null),
        node("First", "A", ["x", "y", "z"]),
        node("Second", "A", []),
      ],
    },
  } as unknown as Workspace;
};
const sample = (id: string) => ({ kind: "sample" as const, id });
const node = (id: string) => ({ kind: "node" as const, id });
const children = (w: Workspace) => w.experiment_hierarchy!.nodes;
const get = (w: Workspace, id: string) => children(w).find((n) => n.id === id)!;
const makeGroup = (): ExperimentNode => ({
  name: "Review",
  id: "new",
  parent_id: "C",
  kind: "group",
  sample_ids: [],
  control: null,
});
test("only the top and bottom edges reorder items, center preserves template actions", () => {
  assert.equal(treeEdge(1, 24), "before");
  assert.equal(treeEdge(6, 24), "before");
  assert.equal(treeEdge(12, 24), undefined);
  assert.equal(treeEdge(23, 24), "after");
  assert.equal(treeEdge(30, 24), undefined);
});
test("index after removal includes the specimen prefix for group moves", () => {
  const h = create().experiment_hierarchy!;
  assert.deepEqual(insertion(h, node("A"), node("C"), "after"), { item: node("A"), parent: null, index: 3 });
  assert.deepEqual(insertion(h, node("C"), node("A"), "before"), { item: node("C"), parent: null, index: 1 });
  assert.deepEqual(insertion(h, node("First"), node("Second"), "after"), {
    item: node("First"),
    parent: "A",
    index: 1,
  });
  assert.deepEqual(adjacent(h, node("B"), -1), { item: node("B"), parent: null, index: 1 });
  assert.equal(adjacent(h, node("A"), -1), undefined);
  assert.equal(insertion(h, node("C"), node("Top"), "before"), undefined);
  assert.equal(insertion(h, node("First"), node("Top"), "before"), undefined);
});
test("cross-parent edges use target sibling indices and keep the center available for templates", () => {
  const h = create().experiment_hierarchy!;
  const nested = makeGroup();
  h.nodes.push(nested);
  assert.deepEqual(branchInsertion(h, node("First"), node("Top"), "before", []),
    { item:node("First"), parent:null, index:0 });
  assert.deepEqual(branchInsertion(h, node("First"), node("Top"), "after", []),
    { item:node("First"), parent:null, index:1 });
  assert.deepEqual(branchInsertion(h, node("Top"), node("Second"), "after", []),
    { item:node("Top"), parent:"A", index:2 });
  assert.deepEqual(branchInsertion(h, node("new"), node("A"), "after", []),
    { item:node("new"), parent:null, index:2 });
  assert.deepEqual(branchInsertion(h, node("A"), node("new"), "after", []),
    { item:node("A"), parent:"C", index:1 });
  assert.equal(branchInsertion(h, node("A"), node("B"), "before", []), undefined);
  assert.equal(branchInsertion(h, node("A"), node("Top"), "before", []), undefined);
  assert.equal(branchInsertion(h, sample("x"), sample("out"), "after", []), undefined);
});
test("cross-parent moves reject cycles, pending and existing duplicates, controls and stale targets", () => {
  const w = create(), h = w.experiment_hierarchy!;
  h.nodes.push(makeGroup());
  const move = () => branchInsertion(h, node("A"), node("new"), "before", []);
  assert.equal(branchInsertion(h, node("C"), node("new"), "after", []), undefined);
  assert.equal(branchInsertion(h, node("First"), node("missing"), "before", []), undefined);
  assert.equal(branchInsertion(h, node("First"), node("Top"), "before", [
    {id:"planned", name:"Planned", unplaced:true, specimen_name:"FIRST"},
  ]), undefined);
  get(w,"Top").name = "first";
  assert.equal(branchInsertion(h, node("First"), node("Top"), "after", []), undefined);
  get(w,"First").control = {kind:"ordinary",source_id:"x"};
  assert.equal(move(), undefined);
  get(w,"First").control = null;
  get(w,"new").name = "a";
  assert.equal(move(), undefined);
});
test("branch depth accounts for both descendants and virtual pending specimens", () => {
  const h = create().experiment_hierarchy!;
  for (let i=1;i<=9;i++) h.nodes.push({...makeGroup(), name:"D"+i,id:"D"+i,parent_id:i>1?"D"+(i-1):"C"});
  const move=(id:string,to:string) => branchInsertion(h,node(id),node(to),"after",[]);
  assert.equal(move("A","D8")?.parent,"D7");
  assert.equal(move("A","D9"),undefined);
  assert.equal(move("B","D9")?.parent,"D8");
  assert.equal(branchInsertion(h,node("B"),node("D9"),"after",[
    {id:"planned", name:"Planned", unplaced:true, parent_id:"B", specimen_name:"Pending"},
  ]),undefined);
});

test("reject cross-specimen, no-op, mixed and stale drops", () => {
  const h = create().experiment_hierarchy!;
  assert.equal(insertion(h, sample("z"), sample("x"), "after")?.index, 1);
  assert.equal(insertion(h, sample("x"), sample("y"), "before"), undefined);
  assert.equal(insertion(h, sample("x"), sample("out"), "after"), undefined);
  assert.equal(insertion(h, sample("x"), node("First"), "after"), undefined);
  assert.equal(insertion(h, sample("x"), sample("lost"), "after"), undefined);
  assert.equal(adjacent(h, sample("y"), 1)?.index, 2);
  assert.equal(commonParent(h, ["x", "z"]), "A");
  assert.equal(commonParent(h, ["x", "out"]), null);
});
test("depth and name checks also apply at the new parent", () => {
  const w = create(),
    h = w.experiment_hierarchy!;
  let parent = "A";
  for (let i = 2; i <= 9; i++) {
    const id = "level-" + i;
    h.nodes.push({ ...makeGroup(), parent_id: parent, id });
    parent = id;
  }
  assert.equal(fitsSpecimen(h, parent), true);
  assert.equal(fitsSpecimen(h, parent, true), false);
  assert.equal(fitsSpecimen(h, "missing"), false);
  assert.equal(labelIssue(h, "specimen", null, "Top", { ...get(w, "First"), name: "Top" }), "duplicate");
});
test("prevent hidden suffixes, candidate collisions and silent 32-character truncation", () => {
  const w = create(),
    h = w.experiment_hierarchy!;
  assert.equal(labelIssue(h, "specimen", "A", " first "), "duplicate");
  assert.equal(labelIssue(h, "specimen", "A", " FIRST ", get(w, "First")), undefined);
  assert.equal(labelIssue(h, "specimen", "B", "First"), undefined);
  assert.equal(labelIssue(h, "specimen", "A", "🟩".repeat(32)), undefined);
  assert.equal(labelIssue(h, "specimen", "A", "🟩".repeat(33)), "invalid");
  assert.equal(
    labelIssue(h, "specimen", "A", "waiting", undefined, [
      { parent_id: "A", id: "123", unplaced: true, name: "Row", specimen_name: "Waiting" },
    ]),
    "pending",
  );
});
test("one atomic request creates and moves in selection order, even on lost success response", async () => {
  const w = create(),
    after = structuredClone(w);
  get(after, "First").sample_ids = ["y"];
  children(after).push({ ...makeGroup(), kind: "specimen", sample_ids: ["z", "x"] });
  let called = 0;
  const result = await newSpecimen(w, ["z", "x"], "C", "Review", {
    async organizeSamples(input) {
      called++;
      assert.deepEqual(input, {
        parent_id: "C",
        rows: [
          { sample_id: "z", new_specimen: "Review" },
          { sample_id: "x", new_specimen: "Review" },
        ],
      });
      throw Error("lost acknowledgment");
    },
    async initialize() {
      return after;
    },
  });
  assert.equal(called, 1);
  assert.equal(result.workspace, after);
  assert.equal(result.created, "new");
  assert.equal(result.error, undefined);
});
test("new specimen is possible with only one existing specimen and rejects duplicate or bound samples", async () => {
  const w = create();
  w.experiment_hierarchy!.nodes = children(w).filter((n) => n.id === "First");
  get(w, "First").parent_id = null;
  w.samples = w.samples.slice(0, 3);
  const api = {
    async initialize() {
      return w;
    },
    async organizeSamples() {
      throw Error("limit");
    },
  };
  assert.equal((await newSpecimen(w, ["y"], null, "Second", api)).restored, true);
  await assert.rejects(newSpecimen(w, ["x", "x"], null, "Second", api));
  w.samples[1].compensation_source_id = "donor";
  await assert.rejects(newSpecimen(w, ["x", "y"], null, "Second", api));
});
function mock(mode: "fail" | "stale" | "lost" | "createLost" | "undoLost" | "occupied") {
  const w = create();
  let state = w,
    token = "initial",
    undos = 0;
  const api = {
    async initialize() {
      return state;
    },
    async createExperimentNode() {
      state = structuredClone(w);
      children(state).push(makeGroup());
      state.can_undo_compensation = true;
      token = "created";
      if (mode === "createLost") throw Error("no creation acknowledgment");
      return state;
    },
    async moveExperimentNode() {
      state = structuredClone(state);
      if (mode === "stale") token = "another edit";
      if (mode === "lost") get(state, "First").parent_id = "new";
      if (mode === "occupied") get(state, "Second").parent_id = "new";
      throw Error("no move acknowledgment");
    },
    async openMainCompensationDraft() {
      return { base: token };
    },
    async undoCompensation() {
      undos++;
      state = w;
      if (mode === "undoLost") throw Error("lost");
      return state;
    },
  };
  return { w, api, undo: () => undos };
}
test("failed second step only reverses the exact verified creation and re-reads lost undo", async () => {
  for (const mode of ["fail", "undoLost"] as const) {
    const { w, api, undo } = mock(mode);
    const result = await newGroup(w, "First", "C", "Review", api);
    assert.equal(result.restored, true);
    assert.equal(undo(), 1);
    assert.equal(result.workspace, w);
  }
});
test("lost completed move is recognized, subsequent edits or unknown creation are never undone", async () => {
  for (const mode of ["stale", "lost", "occupied", "createLost"] as const) {
    const { w, api, undo } = mock(mode);
    const result = await newGroup(w, "First", "C", "Review", api);
    assert.equal(undo(), 0);
    assert.equal(result.workspace, await api.initialize());
    if (mode === "lost") assert.equal(result.created, "new");
    else assert.equal(result.restored, false);
  }
});
