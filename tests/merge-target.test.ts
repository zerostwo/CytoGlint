import test from "node:test";
import assert from "node:assert/strict";
import {
  initialMergeTarget,
  mergedName,
  mergePlacement,
  mergeSourceError,
  mergeDestinations,
  nextMergedName,
} from "../src/merge-target.ts";
import type { Workspace, Sample, ExperimentNode } from "../src/types";
const en = (s: string) => s;
const zh = (_: string, s: string) => s;
function node(id: string, parent_id: string | null, ids?: string[]): ExperimentNode {
  return {
    id,
    parent_id,
    kind: ids ? "specimen" : "group",
    name: id,
    sample_ids: ids ?? [],
    control: null,
  };
}
function example() {
  const control = node("control", "group", ["e"]);
  control.control = { kind: "ordinary_specimen", specimen_id: "control" };
  const nodes = [
    node("group", null),
    node("first", "group", ["a", "b"]),
    node("Merged samples", "group", ["c"]),
    node("root", null, ["d"]),
    control,
  ];
  const samples = ["a", "b", "c", "d", "e"].map((id) => ({ id, name: id + ".fcs", events: 77 }) as Sample);
  return {
    samples,
    active_id: "c",
    experiment_hierarchy: { name: "Test", nodes },
  } as Workspace;
}
const file = new File(["sample"], "Merged.fcs");
test("common specimen, explicit placement and active default for external files", () => {
  const w = example(),
    target = initialMergeTarget(w, ["a", "b"], en);
  assert.equal(target.specimen, "first");
  assert.deepEqual(mergePlacement(w, target, en, file).input, {
    files: [file],
    paths: [[]],
    parent_id: null,
    specimen_id: "first",
  });
  assert.equal(initialMergeTarget(w, [], en).specimen, "Merged samples");
  assert.deepEqual(
    mergeDestinations(w).specimens.map((s) => s.path),
    ["group / first", "group / Merged samples", "root"],
  );
});
test("different specimens retain shared group, multiple groups use root, no implicit reparenting", () => {
  const w = example(),
    target = initialMergeTarget(w, ["b", "c"], en);
  assert.deepEqual(target, {
    parent: "group",
    specimen: null,
    name: "Merged samples 2",
    organize: false,
  });
  assert.deepEqual(mergePlacement(w, target, en, file).input, {
    files: [file],
    paths: [[]],
    parent_id: "group",
    specimen_name: "Merged samples 2",
  });
  assert.equal(initialMergeTarget(w, ["a", "d"], en).parent, null);
  delete w.experiment_hierarchy;
  assert.equal(mergePlacement(w, target, en, file).input, undefined);
  assert.deepEqual(initialMergeTarget(w, ["a", "d"], zh), {
    parent: null,
    specimen: null,
    name: "合并样本",
    organize: false,
  });
});
test("reject controls, stale or moved destinations, collisions and invalid names", () => {
  const w = example(),
    target = initialMergeTarget(w, ["b", "c"], en);
  for (const change of [
    { specimen: "control" },
    { specimen: "gone" },
    { specimen: "root" },
    { parent: "first" },
    { name: "" },
    { name: "fIRst " },
    { name: "a/b" },
    { name: "文".repeat(33) },
  ]) {
    for (const input of [undefined, file]) {
      const plan = mergePlacement(w, { ...target, ...change }, en, input);
      assert.ok(plan.error, JSON.stringify(change));
      assert.equal(plan.input, undefined);
    }
  }
  assert.equal(mergePlacement(w, { ...target, name: "文".repeat(32) }, en, file).error, "");
});
test("too-deep groups and circular hierarchy are excluded even before generating a file", () => {
  const w = example();
  for (let i = 1; i <= 10; i++)
    w.experiment_hierarchy!.nodes.push(node("G" + i, i === 1 ? null : "G" + (i - 1)));
  w.experiment_hierarchy!.nodes.push(node("loop", "loop"));
  for (const parent of ["G10", "loop"]) {
    assert.ok(!mergeDestinations(w).groups.some((g) => g.node.id === parent));
    assert.ok(mergePlacement(w, { parent, specimen: null, name: "new", organize: false }, en).error);
  }
});
test("check the on-disk name and human-readable labels without silently renaming conflicts", () => {
  const w = example();
  Object.assign(w.samples[0], {
    display_name: "Merged",
    sourceName: "MErged 2.FCS",
  });
  w.samples[1].display_name = "Café";
  assert.equal(nextMergedName(w.samples, en), "Merged 3");
  for (const name of [
    "",
    ".fcs",
    ".",
    "..",
    "nul",
    "CON.txt",
    "a/b",
    "A.FCS",
    "merged",
    "merged 2",
    "cafe\u0301",
    "文".repeat(65),
  ])
    assert.ok(mergedName(name, w.samples, en).error, name);
  assert.deepEqual(mergedName(" 试验一.FCS  ", w.samples, zh), {
    file: "试验一.fcs",
    error: "",
  });
});
test("reject changed, duplicated, control, missing or empty sources", () => {
  const w = example();
  assert.equal(mergeSourceError(w, ["a", "b"], en), "");
  for (const ids of [[], ["a"], ["a", "missing"], ["b", "b"], ["b", "e"]])
    assert.ok(mergeSourceError(w, ids, zh));
  w.samples[0].events = 0;
  assert.match(mergeSourceError(w, ["a", "b"], en), /No events/);
});

test("trim once before planning and preserve implicit groups until the user requests organization", () => {
  const w = example();
  w.explicit_experiment_hierarchy = false;
  const target = initialMergeTarget(w, ["a", "b"], en);
  const flat = mergePlacement(w, target, en, file);
  assert.ok(flat.flat && !flat.error && !flat.input);
  const named = { ...target, flat: false, specimen: null, name: "  Additional samples   " };
  assert.equal(mergePlacement(w, named, en).error, "");
  assert.equal(mergePlacement(w, named, en, file).input?.specimen_name, "Additional samples");
  w.explicit_experiment_hierarchy = true;
  assert.ok(mergePlacement(w, target, en, file).error);
});
