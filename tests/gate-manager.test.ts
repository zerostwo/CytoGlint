import assert from "node:assert/strict";
import test from "node:test";
import {
  gateAbsolute,
  gateEditKey,
  gateNameIssue,
  addGatePercentile,
  gateSignalChannels,
  gatePriority,
  gateRows,
  gateSignalJobs,
  gateText,
  gateNumericCell,
  grandparentPercent,
  movePriority,
} from "../src/gate-manager.ts";
import { makeReader, requests } from "../src/PlotStatisticsData.ts";
import type { Gate, GeometricGate, PlotState, Sample, Statistic } from "../src/types";
import type { MultiGateImpact } from "../src/bridge";
import { gateRemovalReview } from "../src/gate-manager-delete.ts";

function gate(id: string, parent_id: string | null = null, count: number | null = 1): GeometricGate {
  return {
    id,
    parent_id,
    name: id,
    count,
    percent_parent: null,
    percent_total: null,
    x: 0,
    y: 1,
    shape: { type: "range", min: 0, max: 10 },
    x_transform: { type: "linear" },
    y_transform: { type: "linear" },
  };
}
const logic: Gate = {
  id: "L",
  name: "A or B",
  count: 1,
  percent_parent: null,
  percent_total: null,
  parent_id: null,
  logic: { op: "or", left_id: "A", right_id: "B" },
};

test("name-only edits mirror logical uniqueness and UTF-16 limits without changing dependencies", () => {
  const a = gate("A"), b = gate("B","A");
  const gates = [a,b,logic], before = structuredClone(gates);
  assert.equal(gateNameIssue(gates,logic,"  A or B ",false),"");
  assert.equal(gateNameIssue(gates,logic,"a",false),"");
  assert.equal(gateNameIssue(gates,logic,"语".repeat(32),true),"");
  assert.match(gateNameIssue(gates,logic,"𠮷".repeat(17),true),/32/);
  assert.match(gateNameIssue(gates,logic,"  A ",false),/unique/);
  assert.match(gateNameIssue(gates,b,"A or B",true),/不能/);
  assert.equal(gateNameIssue(gates,b,"   ",false),"");
  assert.equal(gateNameIssue([{...a,name:""},b,logic],b,"",true),"");
  assert.match(gateNameIssue(gates,logic,"   ",false),/Enter/);
  assert.equal(gateNameIssue(gates,b,"A",false),"");
  assert.equal(gateNameIssue(gates,b,"r".repeat(64),false),"");
  assert.deepEqual(gates,before);
});

test("manager uses all events only for level two, and the actual grandparent at deeper levels", () => {
  const root = gate("root", null, 80),
    child = gate("child", root.id, 40),
    nested = gate("nested", child.id, 12),
    zero = gate("zero", child.id, 0);
  const gates = new Map([root, child, nested, zero].map((g) => [g.id, g]));
  const value = (g: Gate) => grandparentPercent(g, gates, 200);
  assert.equal(value(root), null);
  assert.equal(value(child), 20);
  assert.equal(value(nested), 15);
  assert.equal(value(zero), 0);
  assert.equal(value({ ...logic, parent_id: child.id, count: 8 }), 10);
  for (const g of [root, child, nested]) {
    gates.delete(g.id);
    if (g !== nested) assert.equal(value(nested), null);
    gates.set(g.id, g);
    g.available = false;
    assert.equal(value(nested), null);
    g.available = true;
  }
  assert.equal(value({ ...nested, count: 41 }), null);
  assert.equal(value({ ...nested, count: null }), null);
  child.parent_id = nested.id;
  assert.equal(value(nested), null);
  child.parent_id = root.id;
  root.count = child.count = 0;
  assert.equal(value(zero), null);
});

test("absolute count uses only valid current events and a per-sample measured volume", () => {
  const setting = { unit: "mL", volume: 50, dilution: 2 } as const;
  const g = gate("A", null, 30);
  assert.equal(gateAbsolute(g, 32), null);
  assert.equal(gateAbsolute(g, 32, setting), 1200);
  assert.equal(gateAbsolute(g, 32, { ...setting, unit: "uL" }), 1.2);
  assert.equal(gateAbsolute(g, 32, { ...setting, volume: 0 }), null);
  assert.equal(gateAbsolute({ ...g, available: false }, 32, setting), null);
  assert.equal(gateAbsolute({ ...g, count: 0 }, 32, setting), 0);
  for (const count of [null, -1, 0.5, 33, NaN, Infinity])
    assert.equal(gateAbsolute({ ...g, count }, 32, setting), null);
});

test("manager reads one bound population per available gate including logical and off-plot rows", async () => {
  const A = { ...gate("A", null, 6), owner_plot_id: "secondary" };
  const sample = {
    id: "sample",
    events: 10,
    channels: [{ name: "A" }],
    gates: [A, gate("B", "A", 0), logic, { ...gate("missing"), available: false }],
    plots: [{ id: "active" }, { id: "secondary" }],
  } as Sample;
  const jobs = gateSignalJobs(sample);
  assert.deepEqual(
    jobs.map((j) => [j.gate?.id, j.plot.id, j.count]),
    [
      ["A", "secondary", 6],
      ["B", "active", 0],
      ["L", "active", 1],
      ["missing", "active", null],
    ],
  );
  const calls: (string | null)[] = [];
  const read = makeReader(
    async (sample_id, gate_id) => {
      calls.push(gate_id);
      const count = jobs.find((j) => j.gate?.id === gate_id)!.count!;
      return {
        sample_id,
        gate_id: gate_id === "L" ? "A" : gate_id,
        count,
        available: true,
        unavailable_reason: null,
        statistics: [{ channel: "A", count, valid_count: count } as Statistic],
      };
    },
    () => true,
  );
  const results = await read(jobs, requests(["x.mean"]));
  assert.deepEqual(calls, ["A", "B", "L"]);
  assert.deepEqual(
    jobs.map((job) => results?.get(job.key)?.status),
    ["ready", "ready", "stale", "unavailable"],
  );

  let visible = true;
  const interrupted = makeReader(
    async () => {
      visible = false;
      throw Error("changed");
    },
    () => true,
  );
  assert.equal(await interrupted(jobs, requests(["x.median"]), () => visible), undefined);
});

test("newest available gates first, but logical consumers and descendants precede dependencies", () => {
  const normal = [gate("A"), gate("B"), logic, gate("C", "A"), gate("D", "C")];
  assert.deepEqual(gatePriority(normal), ["D", "C", "L", "B", "A"]);
  const imported = [logic, gate("C", "A"), gate("A"), gate("B"), gate("E")];
  const before = structuredClone(imported);
  assert.deepEqual(gatePriority(imported), ["E", "C", "L", "B", "A"]);
  assert.deepEqual(imported, before);
});

test("custom priority drops deleted and duplicate ids, adds new gates and resets without editing the sample", () => {
  const sample = [gate("A"), gate("B"), logic, gate("new")];
  const custom = ["stale", "A", "A", "B", "L"];
  assert.deepEqual(gatePriority(sample, custom), ["new", "A", "B", "L"]);
  assert.deepEqual(gatePriority(sample, []), ["new", "L", "B", "A"]);
  assert.deepEqual(custom, ["stale", "A", "A", "B", "L"]);
});

test("manager edit actions accept only plain F2 and Delete in a row or its menu", () => {
  for (const key of ["F2", "Delete"]) {
    const event = { key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
    assert.equal(gateEditKey(event), key);
    for (const mod of ["altKey", "ctrlKey", "metaKey", "shiftKey"])
      assert.equal(gateEditKey({ ...event, [mod]: true }), undefined);
    for (const other of ["Backspace", "Enter", "F10", "ArrowDown", "c", "d"])
      assert.equal(gateEditKey({ ...event, key: other }), undefined);
  }
});

test("selected priority blocks keep their order under drag, one-step and endpoint moves", () => {
  const order = ["A", "B", "C", "D", "E", "F"],
    selected = ["E", "B", "C"];
  assert.deepEqual(movePriority(order, selected, "top"), ["B", "C", "E", "A", "D", "F"]);
  assert.deepEqual(movePriority(order, selected, "bottom"), ["A", "D", "F", "B", "C", "E"]);
  assert.deepEqual(movePriority(order, selected, "up"), ["B", "C", "A", "E", "D", "F"]);
  assert.deepEqual(movePriority(order, selected, "down"), ["A", "D", "B", "C", "F", "E"]);
  assert.deepEqual(movePriority(order, selected, { at: "D", after: true }), ["A", "D", "B", "C", "E", "F"]);
  assert.deepEqual(movePriority(order, selected, { at: "A", after: false }), ["B", "C", "E", "A", "D", "F"]);
  assert.deepEqual(movePriority(order, selected, { at: "B", after: false }), order);
  assert.deepEqual(movePriority(order, selected, { at: "missing", after: false }), order);
  assert.deepEqual(movePriority(order, order, "up"), order);
  assert.deepEqual(order, ["A", "B", "C", "D", "E", "F"]);
});

test("tree sort orders siblings, never promotes a child, and includes folded descendants in text export", () => {
  const gates = [gate("P10", "P2"), gate("P8"), gate("P2"), gate("P4", "P2"), gate("P3", "P4")];
  const sort = { value: (g: Gate) => g.name, locale: "en-US", descending: false };
  const tree = gateRows(gates, true, new Set(["P4"]), sort);
  assert.deepEqual(
    tree.map((r) => [r.gate.id, r.depth, r.branch, r.hidden]),
    [
      ["P2", 0, true, false],
      ["P4", 1, true, false],
      ["P3", 2, false, true],
      ["P10", 1, false, false],
      ["P8", 0, false, false],
    ],
  );
  assert.deepEqual(
    gateRows(gates, false, new Set(["P4"]), sort).map((r) => r.gate.id),
    ["P2", "P3", "P4", "P8", "P10"],
  );
  assert.deepEqual(
    gateRows(gates, true, new Set(["P2"]), sort)
      .filter((r) => !r.hidden)
      .map((r) => r.gate.id),
    ["P2", "P8"],
  );
});

test("list sorting is numeric, stable and keeps unavailable counts last", () => {
  const gates = [gate("P3", null, null), gate("P4", null, 2), gate("P5", null, 145), gate("P1", null, 2)];
  for (const descending of [false, true]) {
    const rows = gateRows(gates, false, new Set(), { value: (g) => g.count, locale: "zh-CN", descending });
    assert.deepEqual(
      rows.map((r) => r.gate.id),
      descending ? ["P5", "P4", "P1", "P3"] : ["P4", "P1", "P5", "P3"],
    );
  }
});

test("missing parents, cycles and extremely deep trees do not drop rows or overflow the stack", () => {
  const gates = [gate("A", "B"), gate("B", "A"), gate("C", "missing")];
  assert.deepEqual(
    gateRows(gates, true, new Set()).map((r) => r.gate.id),
    ["C", "A", "B"],
  );
  assert.deepEqual(new Set(gatePriority(gates)), new Set(["A", "B", "C"]));
  const chain = Array.from({ length: 15000 }, (_, i) => gate(String(i), i ? String(i - 1) : null));
  assert.equal(gateRows(chain, true, new Set(["1"])).at(-1)?.depth, 14999);
  assert.equal(gatePriority(chain)[0], "14999");
});

test("copy text contains one row per gate and quotes spreadsheet-like names", () => {
  assert.equal(
    gateText([
      ["Name", "Count"],
      [" =T()\tP1\nX", 0],
      ["@cc", 25],
    ]),
    "Name\tCount\n' =T() P1 X\t0\n'@cc\t25",
  );
});

function deletionFixture() {
  const plot: PlotState = {
    id: "reset",
    name: "Reset",
    kind: "scatter",
    order: 0,
    visible: false,
    selected_gate_id: null,
    population_gate_id: "L",
    settings: {
      x: 0,
      y: 1,
      x_transform: { type: "linear" },
      y_transform: { type: "linear" },
      max_points: 100,
    },
  };
  const sample = {
    id: "sample",
    gates: [gate("A"), gate("B"), gate("child", "A"), logic],
    plots: [
      plot,
      {
        ...plot,
        id: "selection",
        name: "Selection",
        population_gate_id: null,
        visible: true,
        order: 1,
        selected_gate_id: "A",
      },
    ],
  };
  const impact: MultiGateImpact = {
    sample_id: sample.id,
    gate_id: "B",
    gate_ids: ["B", "A"],
    removed_gate_ids: ["A", "B", "child", "L"],
    dependent_logical_gate_ids: ["L"],
    protected_gate_ids: [],
    affected_reference_gate_ids: ["A"],
    dependent_plot_ids: ["reset"],
    affected_plot_ids: ["selection", "reset"],
    can_delete: true,
  };
  return { sample, impact };
}
test("bulk deletion groups selected and dependent gates, labels references and lists hidden reset plots once", () => {
  const { sample, impact } = deletionFixture();
  const before = structuredClone({ sample, impact });
  const report = gateRemovalReview(sample, ["B", "A"], impact);
  assert.equal(report?.canDelete, true);
  assert.deepEqual(
    report.rows.map((r) => [r.gate.id, r.selected, r.logical, r.reference]),
    [
      ["B", true, false, false],
      ["A", true, false, true],
      ["child", false, false, false],
      ["L", false, true, false],
    ],
  );
  assert.deepEqual(
    report.plots.map((p) => [p.plot.id, p.reset]),
    [
      ["reset", true],
      ["selection", false],
    ],
  );
  assert.deepEqual({ sample, impact }, before);
});
test("bulk deletion will not enable confirmation for protected dependencies, direct gates or a denied preview", () => {
  const { sample, impact } = deletionFixture();
  const review = (patch: Partial<MultiGateImpact>) =>
    gateRemovalReview(sample, ["B", "A"], { ...impact, ...patch });
  assert.equal(review({ can_delete: false })?.canDelete, false);
  assert.equal(review({ protected_gate_ids: ["child"] })?.canDelete, false);
  assert.deepEqual(
    review({ protected_gate_ids: ["child"] })?.protectedRows.map((r) => r.gate.id),
    ["child"],
  );
  sample.gates[0].can_delete = false;
  assert.equal(review({})?.canDelete, false);
});
test("bulk deletion rejects stale or malformed previews instead of inferring affected gates", () => {
  const { sample, impact } = deletionFixture();
  const review = (patch: Partial<MultiGateImpact>) =>
    gateRemovalReview(sample, ["B", "A"], { ...impact, ...patch });
  const patches: Partial<MultiGateImpact>[] = [
    { sample_id: "different" },
    { gate_id: "wrong" },
    { gate_ids: ["B", "B"] },
    { gate_ids: ["B", "child"] },
    { removed_gate_ids: ["B", "child", "L"] },
    { removed_gate_ids: ["B", "A", "child", "L", "unknown"] },
    { dependent_plot_ids: ["wrong"] },
    { affected_plot_ids: ["unknown"] },
    { protected_gate_ids: undefined },
    { affected_reference_gate_ids: ["unknown"] },
    { dependent_logical_gate_ids: ["unknown"] },
    { can_delete: undefined },
  ];
  for (const patch of patches) assert.equal(review(patch), undefined);
  assert.equal(gateRemovalReview(sample, ["B", "B"], impact), undefined);
  assert.equal(gateRemovalReview(sample, ["B"], impact), undefined);
});

test("dynamic gates survive when their owning plot resets; removed legacy and selected dynamic gates stay in the removal list", () => {
  const { sample, impact } = deletionFixture();
  sample.gates.push({ ...gate("kept", "L"), dynamic_axes: true, owner_plot_id: "reset" });
  sample.gates.push({ ...gate("unrelated", "A"), dynamic_axes: true, owner_plot_id: "selection" });
  const review = gateRemovalReview(sample, ["B", "A"], impact);
  assert.deepEqual(
    review?.retained.map((g) => g.id),
    ["kept"],
  );
  const all = gateRemovalReview(sample, ["B", "A", "kept"], {
    ...impact,
    gate_ids: ["B", "A", "kept"],
    removed_gate_ids: [...impact.removed_gate_ids, "kept"],
  });
  assert.deepEqual(all?.retained, []);
});

test("logical group accepts a single member and rejects partial, stale or mixed selections", () => {
  const { sample, impact } = deletionFixture();
  const preview = {
    ...impact,
    gate_id: "L",
    gate_ids: ["L"],
    removed_gate_ids: ["L"],
    dependent_logical_gate_ids: [],
    affected_reference_gate_ids: [],
  };
  assert.equal(gateRemovalReview(sample, ["L"], preview, "logical")?.canDelete, true);
  assert.equal(gateRemovalReview(sample, ["L"], preview), undefined);
  assert.equal(gateRemovalReview(sample, ["L"], { ...preview, sample_id: "other" }, "logical"), undefined);
  assert.equal(gateRemovalReview(sample, ["B", "A"], impact, "logical"), undefined);
  sample.gates.push({ ...logic, id: "other" });
  assert.equal(gateRemovalReview(sample, ["L"], preview, "logical"), undefined);
  const pair = { ...preview, gate_ids: ["L", "other"], removed_gate_ids: ["L", "other"] };
  assert.equal(gateRemovalReview(sample, pair.gate_ids, pair, "logical")?.canDelete, true);
  assert.equal(gateRemovalReview(sample, ["L", "other", "A"], pair, "logical"), undefined);
  sample.gates = [];
  assert.equal(gateRemovalReview(sample, [], preview, "logical"), undefined);
});

test("gate statistics show each available detector once, with the primary first",()=>{
  const sample={channels:[{name:"A"},{name:"A"},{name:"B"}],unavailable_channels:[null,"missing",null]} as unknown as Sample;
  assert.deepEqual(gateSignalChannels(sample,2,[2,1,0,0,3,-1,1.5]),[2,0]);
  assert.deepEqual(gateSignalChannels(sample,1,[1,2]),[2]);
  assert.deepEqual(gateSignalChannels(sample,1,[]),[]);
});
test("gate percentiles use the plot and report limits for built-in and additional ranks",()=>{
  assert.deepEqual(addGatePercentile([95,0],"12.5"),[0,12.5,95]);
  assert.deepEqual(addGatePercentile([0,12.5],"12.50"),[0,12.5]);
  for (const invalid of [""," ","-1","100.01","Inf","NaN"]) assert.equal(addGatePercentile([],invalid),"invalid");
  const ranks=Array.from({length:16},(_,i)=>i+30);
  assert.equal(addGatePercentile(ranks,"100"),"limit");
  for (const builtin of [5,25,75,95]) assert.ok(Array.isArray(addGatePercentile(ranks,String(builtin))));
  assert.ok(Array.isArray(addGatePercentile(ranks,"38")));
});

test("multiple pasted percentiles update gate statistics atomically",()=>{
  const existing=[25,75];
  assert.deepEqual(addGatePercentile(existing,"10.50\t25\n95,60.25"),[10.5,25,60.25,75,95]);
  assert.equal(addGatePercentile(existing,"12 101 45"),"invalid");
  assert.equal(addGatePercentile(existing,Array.from({length:24},(_,i)=>i).join(",")),"limit");
  assert.deepEqual(existing,[25,75]);
});

test("gate values preserve negative measurements, fractional percents and true zeros without evaluating names", () => {
  const raw = [-0.0000031256, 0, 1003, 1003 / 2317 * 100].map(gateNumericCell);
  assert.equal(gateText([["=G1", ...raw]]), ["'=G1", ...raw.map(String)].join("\t"));
});
test("gate values leave missing measurements empty, including trailing columns", () => {
  const invalid = [undefined, null, NaN, Infinity, "100"].map(gateNumericCell);
  assert.equal(gateText([["A\tB", ...invalid]]), "A B" + "\t".repeat(invalid.length));
});
