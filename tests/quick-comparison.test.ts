import { test } from "node:test";
import assert from "node:assert/strict";
import type { GeometricGate, PlotState, PlotView, Sample, Statistic, Workspace } from "../src/types";
import { comparisonParent, comparisonPercent, comparisonTable, compareValues, comparisonRows, comparisonRequest, compareDraft, comparisonGroups, comparisonPairs, comparisonQuadrant } from "../src/quick-comparison.ts";
import { resetQuadrant } from "../src/quadrant-gates.ts";
import { makeReader, type ReadPopulation } from "../src/PlotStatisticsData.ts";

function example() {
  const linear = { type: "linear" as const };
  const settings = { x: 0, y: 1, x_transform: linear, y_transform: linear, max_points: 128 };
  const plot: PlotState = {
    id: "plot",
    name: "Two signals",
    visible: true,
    order: 1,
    kind: "density",
    population_gate_id: null,
    selected_gate_id: null,
    settings,
  };
  const gates = ["A", "B"].map((id, i) => ({
    id,
    name: "Gate",
    owner_plot_id: plot.id,
    parent_id: null,
    ...settings,
    shape: { type: "rectangle", x_min: i * 4, x_max: i * 4 + 4, y_min: 0, y_max: 8 },
    count: 300 + i,
    percent_total: null,
    percent_parent: null,
  }));
  const sample = {
    id: "sample",
    active_plot_id: plot.id,
    events: 1800,
    plots: [plot],
    gates,
    channels: [{ name: "FL-A" }, { name: "PE-A" }],
  } as unknown as Sample;
  const view = {
    id: plot.id,
    sample_id: sample.id,
    gates: sample.gates,
    data: { shown: 128, total: 1800 },
  } as PlotView;
  return { sample, plot, view, settings };
}
const payload: ReadPopulation = async (sample_id, gate_id) => {
  const n = gate_id === "A" ? 300 : 301;
  const stat = (channel: string, mean: number, median: number) =>
    ({
      channel,
      count: n,
      valid_count: n,
      mean,
      median,
      ncf_156: { mean: 123 },
    }) as Statistic;
  return {
    sample_id,
    gate_id,
    count: n,
    available: true,
    unavailable_reason: null,
    statistics: [stat("FL-A", -n, 10 * n), stat("PE-A", n * 2, -n)],
  };
};
test("Comparison identifies all four matching sectors independent of order and labels, even with an empty sector", () => {
  const { sample, view, plot, settings } = example();
  const first = sample.gates[0] as GeometricGate;
  view.gates = sample.gates = [1, 2, 3, 0].map(part => ({
    ...first,
    id: "g99_Q" + (part + 1),
    name: "Renamed",
    count: part === 3 ? 0 : 5 + part,
    shape: resetQuadrant({ center: [12, 54], part }),
  }));
  const all = comparisonRows(sample, plot.id, settings, view, true);
  const [a, b, empty] = all;
  assert.deepEqual(comparisonQuadrant(all, a, b)?.map(r => r.count), [5, 6, 7, 0]);
  assert.equal(comparisonRows(sample, plot.id, settings, view).length, 3);
  assert.equal(comparisonQuadrant(all, a, a), undefined);
  assert.equal(comparisonQuadrant(all, a, { ...b }), undefined);
  assert.equal(comparisonQuadrant([...all, empty], a, b), undefined);
  for (const change of [
    { view: { ...view } },
    { sample: { ...sample } },
    { gate: { ...empty.gate, parent_id: "g1" } },
    { gate: { ...empty.gate, id: "g100_Q4" } },
    { gate: { ...empty.gate as GeometricGate, shape: resetQuadrant({ center: [12, 55], part: 3 }) } },
  ]) {
    const mixed = all.map(row => row === empty ? { ...row, ...change } : row);
    assert.equal(comparisonQuadrant(mixed, a, b), undefined);
  }
});
test("Only the current sample's visible, same-parent, nonempty gates match the exact axis transforms", () => {
  const { sample, plot, view, settings } = example();
  const gate = sample.gates[0];
  sample.gates.push(
    ...[
      { owner_plot_id: "other" },
      { x: 2 },
      { parent_id: "A" },
      { count: 0 },
      { count: null },
      { count: 1801 },
      { available: false },
      { y_transform: { type: "asinh", cofactor: 2 } },
    ].map(
      (change, i) =>
        ({
          ...gate,
          id: "fake" + i,
          ...change,
        }) as typeof gate,
    ),
  );
  const rows = comparisonRows(sample, plot.id, settings, view);
  assert.deepEqual(
    rows.map((r) => [r.gate.id, r.count]),
    [
      ["A", 300],
      ["B", 301],
    ],
  );
  assert.equal(
    comparisonRows(sample, plot.id, { ...settings, y_transform: { type: "asinh", cofactor: 5 } }, view)
      .length,
    0,
  );
  assert.equal(comparisonRows(sample, plot.id, settings, { ...view, sample_id: "other" }).length, 0);
  assert.equal(comparisonRows(sample, plot.id, settings, { ...view, id: "other" }).length, 0);
  assert.equal(
    comparisonRows(sample, plot.id, settings, { ...view, gates: [{ ...gate, count: 1 }] }).length,
    0,
  );
  assert.equal(
    comparisonRows({ ...sample, unavailable_channels: { 1: "unavailable" } }, plot.id, settings, view).length,
    0,
  );
  assert.equal(comparisonRows({ ...sample, active_plot_id: "other" }, plot.id, settings, view).length, 0);
  assert.equal(
    comparisonRows(
      { ...sample, compensation_state: { method: "ls" } as Sample["compensation_state"] },
      plot.id,
      settings,
      view,
    ).length,
    0,
  );
});
test("Comparison uses complete working signals for each direction without NCF compatibility overrides", async () => {
  const { sample, plot, settings, view } = example();
  const [a, b] = comparisonRows(sample, plot.id, settings, view);
  const read = makeReader(payload, () => true);
  const results = (await read([a, b], comparisonRequest))!;
  assert.deepEqual(compareValues(a, b, "y", results), {
    first: { mean: 600, median: -300 },
    second: { mean: 602, median: -301 },
    delta: { mean: -2, median: 1 },
  });
  assert.deepEqual(compareValues(a, b, "x", results)?.delta, { mean: 1, median: -10 });
  assert.equal(compareValues(a, a, "y", results), undefined);
  assert.equal(compareValues(a, { ...b, sample: { ...sample } }, "y", results), undefined);
  assert.equal(compareValues(a, { ...b, plot: { ...plot } }, "y", results), undefined);
  assert.equal(compareValues(a, { ...b, view: { ...view } }, "y", results), undefined);
});
test("Failed, stale or partial responses cannot contribute a value or delta", async () => {
  const { sample, plot, settings, view } = example();
  const [a, b] = comparisonRows(sample, plot.id, settings, view);
  for (const patch of [
    { mean: NaN },
    { median: null },
    { valid_count: 123 },
    { channel: "FL-A" },
    { available: false },
    { count: 12 },
  ]) {
    const read = makeReader(
      async (id, gate) => {
        const r = await payload(id, gate);
        if (gate === "A") Object.assign(r.statistics[1], patch);
        return r;
      },
      () => true,
    );
    const result = await read([a, b], comparisonRequest);
    assert.equal(compareValues(a, b, "y", result!), undefined);
  }
  let current = true,
    reads = 0;
  const expired = makeReader(
    async (id, gate) => {
      reads++;
      current = false;
      return payload(id, gate);
    },
    () => current,
  );
  assert.equal(await expired([a, b], comparisonRequest), undefined);
  assert.equal(reads, 1);
});

function draftPair(selected: string | null = "A") {
  const {sample,plot,view,settings}=example();
  plot.selected_gate_id=selected;
  const [a,b]=comparisonRows(sample,plot.id,settings,view);
  const next=structuredClone(sample);
  next.compensation_state={method:"compensation", channels:[0,1], matrix:[[1,0],[0.17,1]], weights:null};
  // Equal counts deliberately cannot identify which gate owns the statistics.
  next.gates[0].count=next.gates[1].count=312;
  const active={...view,gates:structuredClone(next.gates)};
  const workspace={
    samples:[next],active_id:next.id,active_plot_id:plot.id,selected_gate:selected,
    plot_views:[active],plots:next.plots,gates:next.gates,settings,
    statistics:next.channels.map(({name},i)=>({
      channel:name,count:312,valid_count:312,mean:10+i,median:20+i,available:true,
    })),
  } as unknown as Workspace;
  const move={source:0,target:1,percent:17,interaction:{previous_percent:16,expected_model:null}};
  const draft={workspace,input:{...move,plot_id:plot.id,comparison_gate_ids:["A","B"] as [string,string]}};
  return { a,b,move,draft,workspace,next,active };
}

test("Legacy quick preview uses the new counts, and only the selected gate's own complete axis statistics",()=>{
  for(const selected of ["A","B",null]){
    const {a,b,move,draft}=draftPair(selected);
    const expected=(id:string)=>({count:312,values:id===selected?{mean:11,median:21}:undefined});
    assert.deepEqual(compareDraft(a,b,"y",draft,move),{percent:17,first:expected("A"),second:expected("B")});
    assert.equal(compareDraft(b,a,"y",draft,move),undefined);
    draft.input.comparison_gate_ids=["B","A"];
    assert.deepEqual(compareDraft(b,a,"y",draft,move),{percent:17,first:expected("B"),second:expected("A")});
    assert.equal(a.count,300);
    assert.equal(b.count,301);
  }
});

test("A new move immediately invalidates a queued result, even at the same percentage",()=>{
  const {a,b,move,draft,next,active,workspace}=draftPair();
  const read=()=>compareDraft(a,b,"y",draft,move);
  assert.equal(compareDraft(a,b,"y",draft,structuredClone(move)),undefined);
  assert.equal(compareDraft(a,b,"y",draft,{...move,percent:23}),undefined);
  assert.equal(compareDraft(a,b,"y",draft,{...move,source:1,target:0}),undefined);
  assert.equal(compareDraft(a,a,"y",draft,move),undefined);
  assert.equal(compareDraft(a,b,"y",{...draft,input:{...draft.input,plot_id:"other"}},move),undefined);
  workspace.active_id="other";assert.equal(read(),undefined);workspace.active_id=next.id;
  next.compensation_state!.matrix[1][0]=0.21;assert.equal(read(),undefined);
  next.compensation_state!.matrix[1][0]=0.17;
  active.gates[1].count=313;assert.equal(read(),undefined);active.gates[1].count=312;
  next.plots[0].selected_gate_id="B";assert.equal(read(),undefined);next.plots[0].selected_gate_id="A";
  next.plots[0].settings.y=0;assert.equal(read(),undefined);
});

test("Empty gates keep explicit zero counts and incomplete draft channels have no preview metrics",()=>{
  const {a,b,move,draft,active,next,workspace}=draftPair();
  active.gates[1].count=next.gates[1].count=0;
  workspace.statistics[1].valid_count=311;
  const live=compareDraft(a,b,"y",draft,move);
  assert.deepEqual(live?.first,{count:312,values:undefined});
  assert.deepEqual(live?.second,{count:0,values:undefined});
  assert.deepEqual(compareDraft(a,b,"x",draft,move)?.first.values,{mean:10,median:20});
  workspace.statistics[0].channel="other";
  assert.equal(compareDraft(a,b,"x",draft,move)?.first.values,undefined);
});

function fullPair() {
  const pair = draftPair(null);
  const { workspace } = pair;
  const entries = ["A", "B"].map((gate_id, i) => ({
    gate_id, count: 312,
    statistics: workspace.statistics.map((s, j) => ({
      ...s, mean: 1 + j + i * 0.006, median: j - i * 0.004,
    })),
  }));
  workspace.quick_comparison = entries;
  return { ...pair, entries };
}

test("Draft pair measures both gates on both axes even with equal counts and no selected gate", () => {
  const { a, b, move, draft, entries } = fullPair();
  for (const axis of ["x", "y"] as const) {
    const i = axis === "x" ? 0 : 1;
    const read = (j: number) => {
      const { mean, median } = entries[j].statistics[i];
      return { count: 312, values: { mean, median } };
    };
    const first = read(0), second = read(1);
    const delta = { mean: first.values.mean - second.values.mean, median: first.values.median - second.values.median };
    assert.deepEqual(compareDraft(a, b, axis, draft, move), { percent: 17, first, second, delta });
  }
  assert.equal(compareDraft(b, a, "y", draft, move), undefined);
  draft.input.comparison_gate_ids = ["B", "A"];
  assert.equal(compareDraft(b, a, "y", draft, move), undefined);
  entries.reverse();
  assert.ok(compareDraft(b, a, "y", draft, move)!.delta!.mean > 0);
});

test("Stale, misbound or malformed comparison replies never fall back to selected statistics", () => {
  const { a, b, move, draft, entries, workspace } = fullPair();
  const read = () => compareDraft(a, b, "y", draft, move);
  const [one, two] = entries;
  for (const broken of [
    null, [], [one], [one, two, one], [one, one], [two, one], [one, null],
    [one, { ...two, count: 300 }], [one, { ...two, statistics: two.statistics.slice(1) }],
    [one, { ...two, statistics: [...two.statistics].reverse() }],
    [one, { ...two, statistics: two.statistics.map(s => ({ ...s, count: 1 })) }],
    [one, { ...two, statistics: two.statistics.map(s => ({ ...s, valid_count: 313 })) }],
  ]) {
    Object.assign(workspace, {quick_comparison: broken});
    assert.equal(read(), undefined);
  }
  workspace.quick_comparison = entries;
  assert.ok(read()?.delta);
  workspace.settings = { ...workspace.settings, x: 1, y: 0 };
  assert.equal(read(), undefined);
});

test("An incomplete or empty draft gate suppresses its measures and differences, retaining the other gate", () => {
  const { a, b, move, draft, entries, next, active } = fullPair();
  const read = () => compareDraft(a, b, "y", draft, move);
  const two = entries[1];
  two.statistics[1].valid_count = 311;
  assert.equal(read()?.second.values, undefined);
  assert.equal(read()?.delta, undefined);
  assert.ok(read()?.first.values);
  assert.ok(compareDraft(a, b, "x", draft, move)?.delta);
  active.gates[1].count = next.gates[1].count = two.count = 0;
  two.statistics.forEach(s => {s.count = s.valid_count = 0;});
  assert.deepEqual(read()?.second, {count: 0, values: undefined});
  assert.equal(read()?.delta, undefined);
  assert.ok(read()?.first.values);
});

test("the group selector stays available with ordinary gates first, reordered and renamed quadrants", () => {
  const { sample, view, plot, settings } = example();
  const base = sample.gates[0] as GeometricGate;
  const partition = (id: string, counts: number[]) => [2, 1, 0, 3].map(part => ({
    ...base, id: id + "_Q" + (part + 1), name: "Same", count: counts[part],
    shape: resetQuadrant({ center: [2, 6], part }),
  }));
  sample.gates = view.gates = [
    ...sample.gates,
    ...partition("g20", [0, 4, 9, 0]),
    ...partition("g21", [1, 2, 3, 4]),
    ...partition("g22", [1, 0, 0, 0]),
    ...partition("g23", [2, 4, 6, 0]).slice(0, 3),
  ];
  const all = comparisonRows(sample, plot.id, settings, view, true);
  const groups = comparisonGroups(all);
  assert.deepEqual([...groups.keys()], ["g20", "g21"]);
  const [first, second] = comparisonPairs(groups, all[0], all[1]);
  assert.deepEqual(first.pairs.filter(p => !p.disabled).map(p => JSON.parse(p.value)),
    [["g20_Q2", "g20_Q3"]]);
  assert.equal(new Set(second.pairs.map(p => p.value)).size, 6);
  for (const item of second.pairs) {
    const flipped = comparisonPairs(groups, item.second, item.first)[1].pairs;
    const active = flipped.find(p => p.first === item.second && p.second === item.first);
    assert.ok(active && !active.disabled && active.arrow !== item.arrow);
    assert.deepEqual(JSON.parse(active.value), [item.second.gate.id, item.first.gate.id]);
  }
  const duplicated = comparisonGroups([...all, first.rows[0]]);
  assert.deepEqual([...duplicated.keys()], ["g21"]);
  const changed = all.map(row => row === second.rows[2] ? { ...row, view: { ...view } } : row);
  assert.deepEqual([...comparisonGroups(changed).keys()], ["g20"]);
});

test("Copy retains exact values, IDs for duplicate names and post gain per axis", async () => {
  const { sample, plot, settings, view } = example();
  sample.post_gain = [1.00001, 1];
  const [a, b] = comparisonRows(sample, plot.id, settings, view);
  const results = (await makeReader(payload, () => true)([a, b], comparisonRequest))!;
  const table = comparisonTable(b, a, "y", true, undefined, results, true)!;
  assert.equal(table.header.length, 16);
  assert.equal(table.header.at(-1), "占父群 %");
  assert.deepEqual(table.body[0], ["sample", "Two signals", "A", "Gate", "B", 301, "Y",
    "FL-A", 1.00001, -301, 3010, "PE-A", 1, 602, -301, 301 * 100 / 1800]);
  assert.deepEqual(table.body[2].slice(5), [null, "Y", "FL-A", 1.00001, -1, 10, "PE-A", 1, 2, -1, null]);
  assert.equal(comparisonTable(a, b, "x", false, undefined, results, false)?.header.length, 12);
});
test("Copy refuses missing statistics, stale views, partial extra gates and overflow", async () => {
  const { sample, plot, settings, view } = example();
  const [a, b] = comparisonRows(sample, plot.id, settings, view);
  const read = makeReader(async (id, gate) => {
    const data = await payload(id, gate);
    data.statistics[0].mean = (gate === "A" ? 1 : -1) * Number.MAX_VALUE;
    return data;
  }, () => true);
  const results = (await read([a, b], comparisonRequest))!;
  assert.equal(comparisonTable(a, b, "y", true, undefined, results, false), undefined);
  assert.equal(comparisonTable(a, b, "y", false, undefined, new Map(), false), undefined);
  assert.equal(comparisonTable(a, { ...b, view: { ...view } }, "y", false, undefined, results, false), undefined);
  const extra = { ...a, key: "extra" };
  assert.equal(comparisonTable(a, b, "y", false, [a, b, extra], results, false), undefined);
  extra.count = 0;
  assert.deepEqual(comparisonTable(a, b, "y", false, [a, b, extra], results, false)?.body[2].slice(-3), [null, null, 0]);
});

test("Quick comparison uses the current parent, including changes during a preview", () => {
  const { sample, plot, settings, view } = example();
  const [a] = comparisonRows(sample, plot.id, settings, view);
  assert.equal(comparisonParent(a, sample)?.total, 1800);
  assert.equal(comparisonPercent(300, 1800), 30000 / 1800);
  plot.population_gate_id = a.gate.parent_id = "P";
  assert.equal(comparisonParent(a, sample), undefined);
  sample.gates.push({ ...a.gate, id: "P", name: "Cells", parent_id: null, count: 600 });
  const preview = structuredClone(sample);
  preview.gates[2].count = 500;
  assert.equal(comparisonParent(a, sample)?.total, 600);
  assert.equal(comparisonParent(a, preview)?.total, 500);
  assert.equal(comparisonPercent(300, comparisonParent(a, preview)?.total), 60);
  assert.equal(comparisonPercent(0, 500), 0);
  assert.equal(comparisonPercent(0, 0), null);
  assert.equal(comparisonPercent(601, 600), null);
  assert.equal(comparisonPercent(undefined, 600), null);
  preview.gates[2].available = false;
  assert.equal(comparisonParent(a, preview), undefined);
  assert.equal(comparisonParent(a, undefined), undefined);
  assert.equal(comparisonParent(a, { ...sample, id: "Other" }), undefined);
});
