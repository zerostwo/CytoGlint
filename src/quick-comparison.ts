import { postGainFactor } from "./gain-indicator.ts";
import type { Gate, PlotSettings, PlotView, Sample, Statistic, Workspace } from "./types";
import { isGeometricGate } from "./types.ts";
import { quadrant, quadrantGroup } from "./quadrant-gates.ts";
import { quickPercent, type QuickInput, type QuickPreviewInput } from "./quick-compensation.ts";
import { gateMatches, transformMatches } from "./plot-math.ts";
import { populationKey, validatedResult } from "./batch-statistics.ts";
import { metricValue, requests, type Population, type Results } from "./PlotStatisticsData.ts";

export type TargetAxis = "x" | "y";
export type ComparisonRow = Population & { gate: Gate; count: number };
export const comparisonRequest = requests(["x.mean", "x.median", "y.mean", "y.median"]);

// A complete partition may include zero-event gates. The two selectors still
// require populated gates. Never infer a partition from labels, colors or order.
export function comparisonQuadrant(all: ComparisonRow[], a: ComparisonRow, b: ComparisonRow) {
  if (a.key === b.key || !isGeometricGate(a.gate)) return;
  const first = quadrant(a.gate.shape);
  const group = quadrantGroup(a.gate.id, first);
  if (!group || !first) return;
  const rows: ComparisonRow[] = [];
  const shape = JSON.stringify([first.center, first.rays]);
  for (const row of all) {
    if (!isGeometricGate(row.gate)) continue;
    const q = quadrant(row.gate.shape);
    if (!q || quadrantGroup(row.gate.id, q) !== group) continue;
    if (row.sample !== a.sample || row.plot !== a.plot || row.view !== a.view ||
        row.gate.parent_id !== a.gate.parent_id || row.gate.owner_plot_id !== a.gate.owner_plot_id ||
        !Number.isInteger(q.part) || q.part < 0 || q.part > 3 || rows[q.part] ||
        JSON.stringify([q.center, q.rays]) !== shape) return;
    rows[q.part] = row;
  }
  if (rows.filter(Boolean).length === 4 && rows.includes(a) && rows.includes(b)) return rows;
}

// A pair chosen outside a partition must not hide the other partitions on
// this plot. Validate each bucket independently, including its empty sectors.
export function comparisonGroups(all: ComparisonRow[]) {
  const buckets = new Map<string, ComparisonRow[]>();
  for (const row of all) {
    if (!isGeometricGate(row.gate)) continue;
    const key = quadrantGroup(row.gate.id, quadrant(row.gate.shape));
    if (!key) continue;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(row);
    else buckets.set(key, [row]);
  }
  const groups = new Map<string, ComparisonRow[]>();
  for (const [key, bucket] of buckets) {
    if (bucket.length !== 4) continue;
    const [first, second] = bucket.filter(row => row.count > 0);
    if (!second) continue;
    const sectors = comparisonQuadrant(bucket, first, second);
    if (sectors) groups.set(key, sectors);
  }
  return groups;
}

const directions = [
  [1, 2, "↗", "↙"], [0, 3, "↖", "↘"], [1, 0, "→", "←"],
  [3, 2, "→", "←"], [0, 2, "↑", "↓"], [1, 3, "↑", "↓"],
] as const;

export function comparisonPairs(groups: Map<string, ComparisonRow[]>, a: ComparisonRow, b: ComparisonRow) {
  return Array.from(groups, ([id, rows]) => ({
    id,
    rows,
    pairs: directions.map(([i, j, arrow, reverse]) => {
      // Keep the selected option in A − B order after a manual swap.
      const swapped = rows[i] === b && rows[j] === a;
      const first = swapped ? rows[j] : rows[i], second = swapped ? rows[i] : rows[j];
      return {
        value: JSON.stringify([first.gate.id, second.gate.id]),
        first, second, arrow: swapped ? reverse : arrow,
        disabled: !first.count || !second.count,
      };
    }),
  }));
}

export function comparisonKey({ sample, plot }: ComparisonRow) {
  const { x, y, x_transform, y_transform } = plot.settings;
  return JSON.stringify([
    sample.id, plot.id, plot.population_gate_id, x, y, x_transform, y_transform,
    sample.channels[x].name, sample.channels[y].name,
  ]);
}

// The workbench may be displaying an overlay, a preview or just the most
// recent events. Use only the accepted plot's own geometric populations.
export function comparisonRows(
  sample: Sample,
  plotId: string | null,
  settings: PlotSettings,
  view?: PlotView,
  includeEmpty = false,
): ComparisonRow[] {
  const plot = sample.plots.find((p) => p.id === plotId);
  if (
    !plot ||
    !plot.visible ||
    sample.active_plot_id !== plot.id ||
    !view ||
    view.id !== plot.id ||
    view.sample_id !== sample.id ||
    view.data.available === false ||
    (view.data.plot_id != null && view.data.plot_id !== plot.id) ||
    (view.data.sample_id != null && view.data.sample_id !== sample.id) ||
    plot.kind === "histogram" ||
    plot.kind === "spectrum" ||
    (sample.compensation_state && sample.compensation_state.method !== "compensation") ||
    settings.x === settings.y ||
    !sample.channels[settings.x] ||
    !sample.channels[settings.y] ||
    sample.unavailable_channels?.[settings.x] ||
    sample.unavailable_channels?.[settings.y] ||
    settings.x !== plot.settings.x ||
    settings.y !== plot.settings.y ||
    !transformMatches(settings.x_transform, plot.settings.x_transform) ||
    !transformMatches(settings.y_transform, plot.settings.y_transform)
  )
    return [];

  const onPlot = (g: Gate) =>
    gateMatches(g, settings) &&
    (g.owner_plot_id == null || g.owner_plot_id === plot.id) &&
    g.parent_id === plot.population_gate_id &&
    g.available !== false;
  const visible = new Map(view.gates.filter(onPlot).map((g) => [g.id, g]));
  return sample.gates.flatMap((gate) => {
    const count = gate.count;
    if (
      !onPlot(gate) ||
      count == null ||
      !Number.isSafeInteger(count) ||
      count < (includeEmpty ? 0 : 1) ||
      count > sample.events ||
      visible.get(gate.id)?.count !== count
    )
      return [];
    return [{ sample, plot, view, gate, count, key: populationKey(sample.id, gate.id), other: false }];
  });
}

function measures(row: ComparisonRow, axis: TargetAxis, statistics: Statistic[]) {
  const index = row.plot.settings[axis];
  const stat = statistics[index];
  // Suppress partial or non-finite channels instead of implying that a
  // subset summary was computed from every event in the gate.
  if (
    !row.count ||
    !stat ||
    stat.channel !== row.sample.channels[index]?.name ||
    stat.count !== row.count ||
    stat.valid_count !== row.count
  )
    return;
  const mean = metricValue(stat, "mean", comparisonRequest);
  const median = metricValue(stat, "median", comparisonRequest);
  if (mean === null || median === null) return;
  return { mean, median };
}

type Measures = NonNullable<ReturnType<typeof measures>>;
export function comparisonMeasure(row: ComparisonRow, axis: TargetAxis, results: Results) {
  const reply = results.get(row.key);
  return reply?.status === "ready" ? measures(row, axis, reply.statistics) : undefined;
}
function difference(first: Measures, second: Measures) {
  return { mean: first.mean - second.mean, median: first.median - second.median };
}

export function compareValues(a: ComparisonRow, b: ComparisonRow, axis: TargetAxis, results: Results) {
  if (a.key === b.key || a.sample !== b.sample || a.plot !== b.plot || a.view !== b.view) return;
  const first = comparisonMeasure(a, axis, results),
    second = comparisonMeasure(b, axis, results);
  if (!first || !second) return;
  return { first, second, delta: difference(first, second) };
}

// Population size is taken from the same sample snapshot as the gate count.
// The plotted subset and the two selected gate counts are not denominators.
export function comparisonParent(row: ComparisonRow, sample: Sample | undefined) {
  if (!sample || row.sample.id !== sample.id || row.gate.parent_id !== row.plot.population_gate_id) return;
  const id = row.gate.parent_id;
  const parent = id == null ? undefined : sample.gates.find(g => g.id === id);
  if (id != null && (!parent || parent.available === false)) return;
  const total = parent ? parent.count : sample.events;
  if (total == null || !Number.isSafeInteger(total) || total <= 0 || total > sample.events) return;
  return { total, name: parent?.name };
}

export function comparisonPercent(count: number | undefined, total: number | undefined) {
  if (count == null || !Number.isSafeInteger(count) || count < 0 ||
    total == null || !Number.isSafeInteger(total) || total <= 0 || count > total) return null;
  return count * 100 / total;
}

// Only committed, complete results can enter the table. A zero-count sector
// is a known empty population, not a measurement of zero.
export function comparisonTable(
  a: ComparisonRow, b: ComparisonRow, target: TargetAxis, both: boolean,
  full: ComparisonRow[] | undefined, results: Results, zh: boolean,
) {
  const { sample, plot } = a;
  const axes: TargetAxis[] = both ? ["x", "y"] : [target];
  const rows = [a, b, ...(full?.filter(r => r !== a && r !== b) ?? [])];
  const header = zh
    ? ["样本", "图", "比较", "门", "门 ID", "事件数", "目标轴"]
    : ["Sample", "Plot", "Role", "Gate", "Gate ID", "Events", "Target"];
  const prefix = [sample.name || sample.id, plot.name || plot.id];
  const body: (number | string | null)[][] = rows.map(({ gate, count }, i) =>
    [...prefix, ["A", "B"][i] ?? "", gate.name, gate.id, count, target.toUpperCase()]);
  const delta: (number | string | null)[] = [...prefix, "Δ · A − B", "", "", null, target.toUpperCase()];
  for (const axis of axes) {
    const index = plot.settings[axis];
    const pair = compareValues(a, b, axis, results);
    if (!pair || !Number.isFinite(pair.delta.mean) || !Number.isFinite(pair.delta.median)) return;
    const labels = zh ? ["通道", "后增益", "均值", "中位数"] : ["Channel", "Post gain", "Mean", "Median"];
    header.push(...labels.map(label => axis.toUpperCase() + " · " + label));
    const channel = [sample.channels[index].name, postGainFactor(sample, index) ?? 1];
    for (const [i, row] of rows.entries()) {
      const values = i === 0 ? pair.first : i === 1 ? pair.second : comparisonMeasure(row, axis, results);
      if (row.count && !values) return;
      body[i].push(...channel, values?.mean ?? null, values?.median ?? null);
    }
    delta.push(...channel, pair.delta.mean, pair.delta.median);
  }
  // Append so existing clipboard column positions, units and precision stay intact.
  header.push(zh ? "占父群 %" : "% Parent");
  for (const [i, row] of rows.entries()) {
    body[i].push(comparisonPercent(row.count, comparisonParent(row, sample)?.total));
  }
  delta.push(null);
  return { header, body: [...body, delta] };
}

export type ComparisonDraft = { workspace: Workspace; input: QuickPreviewInput };
type PreviewGate = { count: number; values?: Measures };
type Preview = {
  percent: number;
  first: PreviewGate;
  second: PreviewGate;
  delta?: Measures;
  sectors?: Map<string, number>;
};

// Only use measurements from the private solve. A population_statistics
// request would read committed events and could silently match the same count.
export function compareDraft(
  a: ComparisonRow,
  b: ComparisonRow,
  axis: TargetAxis,
  { workspace, input }: ComparisonDraft,
  settled: QuickInput,
): Preview | undefined {
  const { sample, plot } = a;
  const { source, target, interaction, comparison_gate_ids: pair } = input;
  const { x, y } = plot.settings;
  // App copies the input shallowly when adding plot_id. A new interaction
  // object identifies each resolved move, even on a return to the same %.
  if (!interaction || interaction !== settled.interaction || input.percent !== settled.percent ||
      source !== settled.source || target !== settled.target ||
      !pair || pair[0] !== a.gate.id || pair[1] !== b.gate.id ||
      !((source === x && target === y) || (source === y && target === x)) ||
      a.key === b.key || sample !== b.sample || plot !== b.plot || a.view !== b.view ||
      input.plot_id !== plot.id || workspace.active_plot_id !== plot.id || workspace.active_id !== sample.id)
    return;
  const draft = workspace.samples.find(s => s.id === sample.id);
  const view = workspace.plot_views.find(p => p.id === plot.id && p.sample_id === sample.id);
  if (!draft || draft.events !== sample.events || draft.compensation_state?.method !== "compensation" ||
      workspace.settings.x !== x || workspace.settings.y !== y ||
      !transformMatches(workspace.settings.x_transform, plot.settings.x_transform) ||
      !transformMatches(workspace.settings.y_transform, plot.settings.y_transform) ||
      ![x, y].every(index => draft.channels[index]?.name === sample.channels[index]?.name &&
        draft.compensation_state!.channels.includes(index))) return;
  const percent = quickPercent(draft, source, target);
  if (!Number.isFinite(percent) || Math.abs(percent - input.percent) > 1e-7) return;
  const rows = comparisonRows(draft, plot.id, plot.settings, view, true);
  const first = rows.find(r => r.key === a.key), second = rows.find(r => r.key === b.key);
  if (!first || !second || first.plot.population_gate_id !== plot.population_gate_id ||
      first.plot.selected_gate_id !== plot.selected_gate_id ||
      ![first, second].every(row => workspace.gates.find(g => g.id === row.gate.id)?.count === row.count))
    return;
  const entries = workspace.quick_comparison;
  if (entries !== undefined) {
    // An invalid or reordered reply is not a legacy result. In particular,
    // equal counts must never allow one gate to stand in for another.
    if (!Array.isArray(entries) || entries.length !== 2) return;
    const read = (row: ComparisonRow, i: number) => {
      const result = validatedResult(row, {
        sample_id: draft.id, available: true, unavailable_reason: null, ...entries[i],
      });
      if (result.status !== "ready") return;
      return { count: row.count, values: measures(row, axis, result.statistics) };
    };
    const left = read(first, 0), right = read(second, 1);
    if (!left || !right) return;
    const delta = left.values && right.values && difference(left.values, right.values);
    // A preview solves all gate memberships but only measures the requested
    // pair. Extra sector counts must come from this very same draft.
    const group = comparisonQuadrant(rows, first, second);
    const sectors = group?.every(row => workspace.gates.find(g => g.id === row.gate.id)?.count === row.count)
      ? new Map(group.map(row => [row.key, row.count])) : undefined;
    return { percent, first: left, second: right, delta, ...(sectors && { sectors }) };
  }
  // Legacy previews supply full statistics only for the selected population.
  // Match the active plot's statistics_scope in flow-core. Never infer the
  // population from its event count or from whichever row is first.
  const selected = first.plot.selected_gate_id ?? first.plot.population_gate_id ?? workspace.selected_gate;
  const row = (r: ComparisonRow) => ({
    count: r.count,
    values: selected === r.gate.id ? measures(r, axis, workspace.statistics) : undefined,
  });
  return { percent, first: row(first), second: row(second) };
}
