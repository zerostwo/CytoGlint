import assert from "node:assert/strict";
import test from "node:test";
import { partitionNaming } from "../src/partition-rename.ts";
import { appliedGateBlock, copiedGateInput, gatePlotKeys, gatePlotShortcut, duplicateTarget, gateDrop, gateForCopy, gateForRow, gateTargets, signature } from "../src/gate-transfer.ts";
import type { Gate, GeometricGate, PlotState, Sample } from "../src/types";
test("gate creation uses only physical Ctrl+1 through Ctrl+6, in menu order", () => {
  const ctrl = { ctrlKey: true, altKey: false, metaKey: false, shiftKey: false, isComposing: false, code: "Digit2" };
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(n => gatePlotShortcut({ ...ctrl, code: "Digit" + n })),
    ["scatter", "density", "histogram", "contour", "djf", "proliferation"]);
  assert.equal(gatePlotKeys, "Control+1 Control+2 Control+3 Control+4 Control+5 Control+6");
  for (const override of [{ctrlKey:false}, {altKey:true}, {metaKey:true}, {shiftKey:true}, {isComposing:true},
      {code:"Digit0"}, {code:"Digit7"}, {code:"Numpad3"}, {code:"KeyD"}, {code:"Digit10"}])
    assert.equal(gatePlotShortcut({ ...ctrl, ...override }), undefined);
});

const axes = {
  x: 0,
  y: 1,
  x_transform: { type: "asinh" as const, cofactor: 150 },
  y_transform: { type: "linear" as const },
};
const plot = (id: string, order: number): PlotState => ({
  id,
  name: id,
  order,
  settings: { ...axes, max_points: 1024 },
  visible: true,
  population_gate_id: null,
  selected_gate_id: null,
  kind: "scatter",
});
const gate = (id: string, owner_plot_id: string, parent_id: string | null = null): GeometricGate => ({
  id,
  name: id,
  owner_plot_id,
  parent_id,
  dynamic_axes: true,
  ...axes,
  shape: { type: "rectangle", x_min: 0, x_max: 12, y_min: 1, y_max: 20 },
  percent_parent: null,
  percent_total: null,
  count: 12,
});
function fixture() {
  const source = { ...plot("a", 2), selected_gate_id: "A" },
    before = plot("b", 0),
    target = plot("c", 4),
    later = { ...plot("d", 5), visible: false };
  const first = gate("A", "a");
  const second = gate("B", "c", "A");
  const logical: Gate = {
    id: "L",
    name: "union",
    parent_id: null,
    logic: { op: "or", left_id: "A", right_id: "B" },
    count: 12,
    percent_parent: null,
    percent_total: null,
  };
  const sample = {
    id: "s1",
    channels: [{ name: "A" }, { name: "B" }, { name: "C" }],
    gates: [first, second, logical],
    plots: [later, target, source, before],
  } as Sample;
  return { sample, source, before, target, later, first, second, logical };
}
test("a tree row uses its own owner and ignores the active gate, stale rows and logical gates", () => {
  const {sample, first, second, source, target, logical} = fixture();
  target.visible = false;
  const before = structuredClone(sample);
  assert.equal(gateForRow(sample, second)?.gate, second);
  assert.equal(gateForRow(sample, first)?.gate, first);
  assert.equal(gateForRow(sample, {...first}), undefined);
  assert.equal(gateForRow(sample, logical), undefined);
  assert.deepEqual(sample, before);
  second.available = false;
  assert.equal(gateForRow(sample, second), undefined);
  source.kind = "spectrum";
  assert.equal(gateForRow(sample, first), undefined);
});

test("matching scatter, density and contour accept a copy without mutating the source", () => {
  const { sample, source, first, target } = fixture(),
    initial = structuredClone(first);
  for (const kind of ["scatter", "density", "contour"] as const) {
    target.kind = kind;
    assert.equal(gateDrop(sample, source, first.id, sample.id, target.id, false), "paste");
    assert.equal(gateDrop(sample, source, first.id, sample.id, target.id, true), "apply");
    assert.equal(gateForCopy(source, sample)?.axes, signature(target, sample));
  }
  assert.deepEqual(first, initial);
});
test("NCF copies, duplicates and drops retain exact vertices and the gate-level rule", () => {
  const { sample, source, first, target } = fixture();
  first.shape = { type: "polygon", vertices: [[0, 0], [256.0000000001, 256], [0, 256]] };
  target.population_gate_id = "B";
  const plain = copiedGateInput(target, gateForCopy(source, sample)!);
  assert.deepEqual(plain, {
    name: "A (copy)", plot_id: "c", parent_id: "B", shape: structuredClone(first.shape),
  });
  first.polygon_rule = "ncf_grid_v1";
  const original = structuredClone(first);
  const item = gateForCopy(source, sample)!;
  assert.deepEqual(gateForRow(sample, first), item);
  const duplicate = duplicateTarget(source, sample);
  assert.equal(duplicate.kind, "gate");
  assert.deepEqual(copiedGateInput(source, duplicate.item), {
    ...plain, plot_id: "a", parent_id: null, polygon_rule: "ncf_grid_v1",
  });
  for (const kind of ["scatter", "density", "contour"] as const) {
    target.kind = kind;
    assert.equal(gateDrop(sample, source, first.id, sample.id, target.id, false), "paste");
    assert.deepEqual(copiedGateInput(target, item), { ...plain, polygon_rule: "ncf_grid_v1" });
  }
  // Reordered sample channels preserve X and Y identities. Swapping axes
  // on the plot itself is different, because raster ties are asymmetric.
  const other = { ...sample, id: "other", channels: [sample.channels[1], sample.channels[0]] };
  target.settings = { ...source.settings, x: 1, y: 0 };
  assert.equal(signature(target, other), item.axes);
  assert.notEqual(signature(target, sample), item.axes);
  assert.equal(gateDrop(sample, source, first.id, sample.id, target.id, false), "axes");
  assert.deepEqual(first, original);
});

test("malformed or fixed grid polygons cannot turn into continuous copies", () => {
  for (const patch of [
    { polygon_rule: "unknown" }, { polygon_rule: null }, { dynamic_axes: false },
    { shape: { type: "polygon", vertices: [[0, 0], [2, 1]] } },
    { shape: { type: "polygon", vertices: [[NaN, 0], [2, 1], [1, 0]] } },
    { shape: { type: "polygon", polygon_rule: "ncf_grid_v1", vertices: [[0, 0], [2, 1], [1, 0]] } },
    { owner_plot_id: "other" },
  ]) {
    const { sample, source, first, target } = fixture();
    Object.assign(first, {
      polygon_rule: "ncf_grid_v1", shape: { type: "polygon", vertices: [[0, 0], [2, 1], [1, 0]] },
    }, patch);
    assert.equal(gateForCopy(source, sample), undefined);
    assert.equal(duplicateTarget(source, sample).kind, "blocked");
    assert.equal(gateDrop(sample, source, first.id, sample.id, target.id, false), "shape");
  }
  const { sample, source, first } = fixture();
  source.kind = "histogram";
  first.shape = { type: "polygon", vertices: [[0, 0], [2, 1], [1, 0]] };
  first.polygon_rule = "ncf_grid_v1";
  assert.equal(gateForCopy(source, sample), undefined);
});

test("axis, sample and scale mismatches never fall back to a geometry edit", () => {
  const { source, sample, target, first } = fixture();
  const drop = (apply = false, sampleId = "s1") =>
    gateDrop(sample, source, first.id, sampleId, target.id, apply);
  assert.equal(drop(true, "other"), "sample");
  assert.equal(drop(false, "other"), "sample");
  target.settings.x = 2;
  assert.equal(drop(), "axes");
  assert.equal(drop(true), "apply");
  sample.channels[2].name = sample.channels[0].name;
  assert.equal(drop(), "axes", "identical labels do not identify the same channel");
  target.settings.x = 0;
  target.settings.x_transform = { type: "asinh", cofactor: 151 };
  assert.equal(drop(), "axes");
  target.settings.x_transform = { type: "log10" };
  assert.equal(drop(), "axes");
  target.kind = "histogram";
  assert.equal(drop(), "axes");
  target.kind = "spectrum";
  assert.equal(drop(), "plot");
  assert.equal(drop(true), "plot");
  assert.equal(gateDrop(sample, source, first.id, sample.id, source.id, false), "plot");
});
test("protected definitions can still be applied but not pasted as independent shapes", () => {
  const { source, sample, target, first } = fixture();
  for (const gate of [
    { ...first, dynamic_axes: false },
    { ...first, polygon_rule: "ncf_grid_v1" as const },
    { ...first, shape: { type: "range" as const, min: -Number.MAX_VALUE, max: 1 } },
  ]) {
    sample.gates[0] = gate;
    assert.equal(gateForCopy(source, sample), undefined);
    assert.equal(gateDrop(sample, source, gate.id, sample.id, target.id, false), "shape");
    assert.equal(gateDrop(sample, source, gate.id, sample.id, target.id, true), "apply");
  }
  sample.gates[0] = { ...first, available: false };
  assert.equal(gateDrop(sample, source, first.id, sample.id, target.id, false), "unavailable");
  assert.equal(gateDrop(sample, source, first.id, sample.id, target.id, true), "unavailable");
});
test("multi-plot choices follow worksheet order and exclude cycles, logical dependencies, spectrum and no-ops", () => {
  const { sample, source, first, target, later, logical } = fixture();
  sample.plots.push({ ...plot("e", 6), kind: "spectrum" });
  const current = JSON.stringify(sample);
  assert.equal(appliedGateBlock(sample.gates, logical, source), "cycle");
  assert.equal(appliedGateBlock(sample.gates, logical, target), "cycle");
  const following = (g: Gate) =>
    gateTargets(sample, g)
      .filter((row) => row.following && !row.blocked)
      .map((row) => row.plot.id);
  assert.deepEqual(following(first), ["c", "d"]);
  assert.deepEqual(following(logical), ["d"]);
  assert.deepEqual(
    gateTargets(sample, logical)
      .filter((row) => !row.blocked)
      .map((r) => r.plot.id),
    ["b", "d"],
  );
  assert.equal(JSON.stringify(sample), current);
  later.population_gate_id = first.id;
  assert.equal(appliedGateBlock(sample.gates, first, later), "already");
  assert.deepEqual(following(first), ["c"]);
});
test("histogram paste uses only x identity, transform and shape", () => {
  const { source, sample, target, first } = fixture();
  first.shape = { type: "range", min: 2, max: 3 };
  target.kind = "histogram";
  source.kind = "histogram";
  target.settings.y = 2;
  assert.equal(gateDrop(sample, source, first.id, sample.id, target.id, false), "paste");
  target.settings.x = 2;
  assert.equal(gateDrop(sample, source, first.id, sample.id, target.id, false), "axes");
});

function linked(kind: "straight" | "tilted" | "bi-range") {
  const fixtureData = fixture(),
    { source, sample } = fixtureData;
  const edge = Number.MAX_VALUE,
    m = kind === "bi-range";
  // Distinct IDs and arbitrary labels. The first upper/left parts end one
  // representable value before the zero and negative thresholds.
  const members = Array.from({ length: m ? 2 : 4 }, (_, part): GeometricGate => ({
    ...gate("g8_" + (m ? "M" : "Q") + (part + 1), source.id),
    name: "renamed",
    shape: m
      ? part === 0
        ? { type: "range", min: -edge, max: 1 - Number.EPSILON / 2 }
        : { type: "range", min: 1, max: edge }
      : kind === "straight"
        ? {
            type: "rectangle",
            x_min: part % 2 ? 0 : -edge,
            x_max: part % 2 ? edge : -Number.MIN_VALUE,
            y_min: part < 2 ? -1 : -edge,
            y_max: part < 2 ? edge : -1 - Number.EPSILON,
          }
        : {
            type: "quadrant",
            center: [3, -1],
            rays: [
              [4, 1],
              [-2, 5],
              [-1, -1],
              [1, -4],
            ],
            part,
          },
  }));
  source.selected_gate_id = members[0].id;
  sample.gates = [...sample.gates, ...members.slice().reverse()];
  return { ...fixtureData, members };
}

test("CD naming follows the current aliases and partition order, independent of clicked member or row order", () => {
  for (const kind of ["straight", "tilted", "bi-range"] as const) {
    const { sample, source, members } = linked(kind);
    members.forEach((g, i) => { g.name = "old " + i; });
    const aliases = sample.channels.map((c, i) => ({ ...c, label: i ? "APC CD8a" : "FITC CD3" }));
    const bi = kind === "bi-range";
    if (bi) source.kind = "histogram";
    const names = bi ? ["CD3−", "CD3+"] : ["CD3− CD8a+", "CD3+ CD8a+", "CD3− CD8a−", "CD3+ CD8a−"];
    const original = structuredClone(sample);
    for (const [i, gate] of members.entries()) {
      assert.equal(partitionNaming(sample, gate, sample.channels, true), undefined);
      const option = partitionNaming(sample, gate, aliases, false);
      assert.equal(option?.name, names[i]);
      assert.equal(option?.group?.disabled, false);
      assert.equal(option?.group?.title, names.join(" · "));
      assert.deepEqual(option?.group?.payload, {
        sample_id: sample.id, plot_id: source.id,
        markers: bi ? ["CD3"] : ["CD3", "CD8a"],
        channels: bi ? [0] : [0, 1],
        previous: members.map((g) => g.name),
      });
    }
    assert.deepEqual(sample, original);
    members.forEach((g, i) => { g.name = names[i]; });
    assert.equal(partitionNaming(sample, members[0], aliases, true)?.group?.disabled, true);
  }
});

test("CD naming blocks conflicts and protected peers and keeps individual naming on partial groups", () => {
  const { sample, first, members } = linked("straight");
  sample.channels[0].label = "CD3";
  sample.channels[1].label = "CD4";
  const menu = (i: number) => partitionNaming(sample, members[i], sample.channels, true);
  first.name = "cd3+ CD4-";
  assert.match(menu(3)?.issue ?? "", /已存在/);
  assert.equal(menu(0)?.issue, undefined);
  assert.equal(menu(0)?.group?.disabled, true);
  assert.match(menu(0)?.group?.title ?? "", /已存在/);
  first.name = "other";
  members[2].can_rename = false;
  assert.equal(menu(0)?.group?.disabled, true);
  members[2].can_rename = true;
  assert.equal(menu(0)?.group?.disabled, false);
  sample.gates = sample.gates.filter((g) => g !== members[2]);
  assert.equal(menu(0)?.group, undefined);
  assert.equal(menu(0)?.name, "CD3− CD4+");
  sample.channels[1].label = "Control";
  assert.equal(menu(0), undefined);
});

test("any partition member copies the exact split and arm vectors as one group", () => {
  for (const kind of ["straight", "tilted", "bi-range"] as const) {
    const { sample, source, target, members } = linked(kind);
    target.population_gate_id = "B";
    const expected =
      kind === "bi-range"
        ? { kind, point: [1, 0] }
        : kind === "straight"
          ? { kind: "quadrant", point: [0, -1] }
          : {
              kind: "quadrant",
              point: [3, -1],
              rays: [
                [4, 1],
                [-2, 5],
                [-1, -1],
                [1, -4],
              ],
            };
    for (const member of members) {
      source.selected_gate_id = member.id;
      const before = JSON.stringify(sample);
      assert.deepEqual(gateForCopy(source, sample)?.partition, expected);
      assert.equal(gateDrop(sample, source, member.id, sample.id, target.id, false), "paste");
      assert.equal(gateDrop(sample, source, member.id, sample.id, target.id, true), "apply");
      assert.equal(JSON.stringify(sample), before);
    }
  }
});

test("partial, ambiguous and incompatible partitions never copy as independent gates", () => {
  for (const kind of ["straight", "tilted", "bi-range"] as const) {
    const changes: Partial<GeometricGate>[] = [
      { available: false },
      { dynamic_axes: false },
      { owner_plot_id: "b" },
      { parent_id: "A" },
      { id: "g9_Q2" },
      { id: "g9_M2" },
      { x: 2 },
      { x_transform: { type: "asinh", cofactor: 11 } },
      { polygon_rule: "ncf_grid_v1" },
      { shape: { type: "range", min: 1, max: 2 } },
    ];
    for (const change of changes) {
      const { source, sample, target, members } = linked(kind);
      Object.assign(members[1], change);
      assert.equal(gateForCopy(source, sample), undefined);
      assert.equal(gateDrop(sample, source, members[0].id, sample.id, target.id, false), "shape");
    }
    const { source, sample, members } = linked(kind);
    sample.gates.push({ ...members[0] });
    assert.equal(gateForCopy(source, sample), undefined);
    sample.gates = members.slice(0, 1);
    assert.equal(gateForCopy(source, sample), undefined);
    members[0].shape = { type: "range", min: 2, max: 10 };
    assert.equal(gateForCopy(source, sample), undefined, "edited member cannot detach");
  }
});

test("inconsistent thresholds, tilted sectors, crossed rays and mixed geometries are rejected", () => {
  for (const kind of ["straight", "tilted", "bi-range"] as const) {
    const { source, sample, members } = linked(kind);
    const shape = members[0].shape;
    if (shape.type === "rectangle") shape.x_max = 0;
    if (shape.type === "range") shape.max = 1;
    if (shape.type === "quadrant") shape.part = 1;
    assert.equal(gateForCopy(source, sample), undefined);
  }
  const { source, sample, members } = linked("tilted");
  const item = gateForCopy(source, sample);
  for (const member of members) {
    if (member.shape.type === "quadrant") member.shape.rays[0][0] = -4;
    assert.equal(gateForCopy(source, sample), undefined);
  }
  assert.deepEqual(item?.partition?.rays?.[0], [4, 1], "clipboard owns its copy of the rays");
  members[1].shape = linked("straight").members[1].shape;
  assert.equal(gateForCopy(source, sample), undefined);
});

test("clipboard rejects unavailable axes, duplicate channel names at another index and different scales", () => {
  const { source, sample, target } = linked("tilted");
  sample.channels[2].name = sample.channels[0].name;
  const copy = gateForCopy(source, sample)!;
  assert.equal(copy.axes, signature(target, sample));
  target.settings.x = 2;
  assert.notEqual(copy.axes, signature(target, sample));
  target.settings.x = 0;
  target.settings.x_transform = { type: "asinh", cofactor: 151 };
  assert.notEqual(copy.axes, signature(target, sample));
  target.settings.x_transform = source.settings.x_transform;
  sample.unavailable_channels = { 0: "missing" };
  assert.equal(signature(target, sample), "");
  assert.equal(gateForCopy(source, sample), undefined);
  target.settings.x = 99;
  assert.equal(signature(target, sample), "");
});

test("bi-ranges copy between matching histograms while quadrants require two axes", () => {
  for (const kind of ["straight", "tilted", "bi-range"] as const) {
    const { source, sample, target, members } = linked(kind);
    target.kind = source.kind = "histogram";
    target.settings.y = 2;
    assert.equal(
      gateDrop(sample, source, members[0].id, sample.id, target.id, false),
      kind === "bi-range" ? "paste" : "shape",
    );
  }
});

test("Duplicate follows selection, explicit gate hits and explicit background clicks independently", () => {
  const { source, first, sample, logical } = fixture();
  const other = gate("Other", source.id);
  sample.gates.push(other);
  assert.equal(duplicateTarget(source, sample).kind, "gate");
  assert.equal(duplicateTarget(source, sample, other.id).item?.gate, other);
  assert.equal(duplicateTarget(source, sample, null).kind, "plot");
  assert.equal(source.selected_gate_id, first.id);
  for (const id of ["missing", logical.id, "B"])
    assert.equal(duplicateTarget(source, sample, id).kind, "blocked");
  first.available = false;
  assert.equal(duplicateTarget(source, sample).kind, "blocked");
  assert.equal(duplicateTarget({ ...source, selected_gate_id: null }, sample).kind, "plot");
});

test("Duplicate uses whole linked groups, never a lone sector or a plot fallback", () => {
  for (const kind of ["straight", "tilted", "bi-range"] as const) {
    const { source, sample, members } = linked(kind);
    if (kind === "bi-range") source.kind = "histogram";
    assert.equal(duplicateTarget(source, sample).kind, "group");
    sample.gates = sample.gates.filter(g => g.id !== members[1].id);
    assert.equal(duplicateTarget(source, sample).kind, "blocked");
  }
});

import { allPopulationTargets, populationSummary, canSetPlotPopulations } from "../src/gate-transfer.ts";
test("apply all skips direct and logical dependencies and fitted hosts, includes minimized plots",()=>{
  const {sample, before, first, later, logical, target} = fixture();
  const fit = (id:string)=>id===before.id;
  const original = structuredClone(sample);
  assert.deepEqual(allPopulationTargets(sample,logical.id,fit,()=>false),{
    ids:[later.id],dependencies:[target.name,"a"],fits:[before.name],overlays:[],unchanged:0,
  });
  assert.deepEqual(sample,original);
  first.available=false;
  assert.equal(allPopulationTargets(sample,logical.id,fit,()=>false),undefined);
  assert.equal(allPopulationTargets(sample,"stale",fit,()=>false),undefined);
  later.population_gate_id=first.id;
  before.population_gate_id=logical.id;
  assert.deepEqual(allPopulationTargets(sample,null,fit,()=>false),{
    ids:[later.id],dependencies:[],fits:[before.name],overlays:[],unchanged:2,
  });
  assert.equal(canSetPlotPopulations({...sample, compensation_source_id:"original"}),false);
  assert.equal(canSetPlotPopulations({...sample, compensation_control:true}),false);
  target.kind="spectrum";
  assert.equal(allPopulationTargets(sample,null,fit,()=>false),undefined);
});

test("apply all leaves overlays attached to their original population and reports the skipped plots",()=>{
  const {sample, later, logical} = fixture();
  const plan = allPopulationTargets(sample,logical.id,()=>false,p=>p.id===later.id);
  assert.ok(plan);
  assert.deepEqual(plan.overlays,[later.name]);
  assert.ok(!plan.ids.includes(later.id));
  assert.match(populationSummary(plan,false),/Skipped overlays 1/);
  assert.match(populationSummary(plan,true),/跳过叠加图 1/);
});
