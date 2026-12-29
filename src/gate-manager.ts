import type { Gate, Sample } from "./types";
import { absoluteCount, type AbsoluteSetting } from "./absolute-count.ts";
import { populationKey } from "./batch-statistics.ts";
import { parsePercentiles, rankName, requests, type Population } from "./PlotStatisticsData.ts";

// Match the engine's logical-name constraints. Ordinary names may be
// repeated, but cannot shadow an existing logical gate.
export function gateNameIssue(gates: readonly Gate[], gate: Gate, value: string, zh: boolean) {
  const name = value.trim();
  if (!name) return "shape" in gate ? "" : zh ? "请输入门名。" : "Enter a gate name.";
  if (gate.logic && name.length > 32)
    return zh ? "逻辑门名称最长 32 个字符。" : "Logical gate names are limited to 32 characters.";
  if (gates.some(other => other.id !== gate.id && (gate.logic || other.logic) && other.name === name))
    return zh ? "逻辑门不能与其他门同名。" : "A logical gate needs a unique name.";
  return "";
}

function currentCount(gate: Gate | undefined, events: number) {
  const n = gate?.count;
  return gate?.available !== false &&
    n != null &&
    Number.isSafeInteger(n) &&
    Number.isSafeInteger(events) &&
    n >= 0 &&
    n <= events
    ? n
    : null;
}

// All events is the grandparent of a second-level gate, not a root gate.
// Never substitute a saved NCF count for a missing current population.
export function grandparentPercent(gate: Gate, gates: ReadonlyMap<string, Gate>, events: number) {
  const parent = gate.parent_id == null ? undefined : gates.get(gate.parent_id);
  if (!parent || parent.id === gate.id) return null;
  const n = currentCount(gate, events),
    p = currentCount(parent, events);
  if (n == null || p == null || n > p) return null;
  const id = parent.parent_id;
  if (id === gate.id || id === parent.id) return null;
  const base = id == null ? events : currentCount(gates.get(id), events);
  return base != null && base > 0 && p <= base ? (100 * n) / base : null;
}

export function gateAbsolute(gate: Gate, events: number, setting?: AbsoluteSetting) {
  return absoluteCount(currentCount(gate, events), setting);
}

// The plot reader keys direct requests by sample + gate. Include folded and
// logical rows for sorting and copying, independent of the current selection.
export function gateSignalJobs(sample: Sample): Population[] {
  if (!sample.plots.length) return [];
  const owners = new Map(sample.plots.map((plot) => [plot.id, plot]));
  return sample.gates.map((gate) => ({
    sample,
    gate,
    plot: owners.get(gate.owner_plot_id ?? "") ?? sample.plots[0],
    key: populationKey(sample.id, gate.id),
    count: currentCount(gate, sample.events),
    other: false,
  }));
}

/**
 * Highest first. Take the newest remaining gate that no other gate depends
 * on. Imported gates need not appear after their parents or logical operands.
 * Custom precedence affects drawing only and never reorders the sample.
 */
export function gatePriority(gates: readonly Gate[], order: readonly string[] = []): string[] {
  const index = new Map(gates.map((g, i) => [g.id, i]));
  const consumers = new Uint32Array(gates.length);
  const dependencies = gates.map((g) => {
    const refs = new Set<number>();
    for (const id of [g.parent_id, g.logic?.left_id, g.logic?.right_id]) {
      const i = id == null ? undefined : index.get(id);
      if (i != null) refs.add(i);
    }
    for (const i of refs) consumers[i]++;
    return refs;
  });
  const pending: number[] = [];
  consumers.forEach((count, i) => {
    if (!count) pending.push(i);
  });
  const priority: string[] = [];
  while (pending.length) {
    const i = pending.pop()!;
    priority.push(gates[i].id);
    for (const dependency of dependencies[i]) {
      if (--consumers[dependency]) continue;
      let lo = 0,
        hi = pending.length;
      while (lo < hi) {
        const middle = Math.floor((lo + hi) / 2);
        if (pending[middle] < dependency) lo = middle + 1;
        else hi = middle;
      }
      pending.splice(lo, 0, dependency);
    }
  }
  // Keep rows visible even when a legacy snapshot contains a broken cycle.
  for (let i = gates.length - 1; i >= 0; --i) if (consumers[i]) priority.push(gates[i].id);
  if (!order.length) return priority;
  const current = new Set(order.filter((id) => index.has(id)));
  return [...priority.filter((id) => !current.has(id)), ...current];
}

export type PriorityMove = "top" | "up" | "down" | "bottom" | { at: string; after: boolean };

export function gateEditKey(event: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey">) {
  if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
  if (event.key === "F2" || event.key === "Delete") return event.key;
}

export function movePriority(order: readonly string[], selected: readonly string[], move: PriorityMove) {
  const group = new Set(selected);
  if (move === "up" || move === "down") {
    const step = move === "up" ? 1 : -1;
    const next = [...order];
    for (let i = step === 1 ? 1 : next.length - 2; i >= 0 && i < next.length; i += step) {
      if (group.has(next[i]) && !group.has(next[i - step])) {
        [next[i - step], next[i]] = [next[i], next[i - step]];
      }
    }
    return next;
  }
  const others = order.filter((id) => !group.has(id));
  const moved = order.filter((id) => group.has(id));
  if (move === "top") return [...moved, ...others];
  if (move === "bottom") return [...others, ...moved];
  const anchor = others.indexOf(move.at);
  if (anchor < 0) return [...order];
  others.splice(anchor + Number(move.after), 0, ...moved);
  return others;
}

export type GateRow = { gate: Gate; depth: number; branch: boolean; hidden: boolean };
export type GateSort = {
  value: (gate: Gate) => string | number | null | undefined;
  descending: boolean;
  locale: string;
};

export function gateRows(
  gates: readonly Gate[],
  tree: boolean,
  collapsed: ReadonlySet<string>,
  sort?: GateSort,
): GateRow[] {
  const ordered = [...gates];
  if (sort) {
    const collator = new Intl.Collator(sort.locale, { numeric: true, sensitivity: "base" });
    const values = new Map(gates.map((g) => [g.id, sort.value(g)]));
    ordered.sort((a, b) => {
      const x = values.get(a.id),
        y = values.get(b.id);
      if (x == null || y == null) return Number(x == null) - Number(y == null);
      const delta =
        typeof x === "number" && typeof y === "number" ? x - y : collator.compare(String(x), String(y));
      return sort.descending ? -delta : delta;
    });
  }
  if (!tree) return ordered.map((gate) => ({ gate, depth: 0, branch: false, hidden: false }));
  const known = new Set(gates.map((g) => g.id));
  const children = new Map<string | null, Gate[]>();
  for (const g of ordered) {
    const parent = g.parent_id != null && known.has(g.parent_id) ? g.parent_id : null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(g);
  }
  // Iterative traversal also records collapsed descendants for Copy Text.
  const rows: GateRow[] = [];
  const seen = new Set<string>();
  for (const root of [...(children.get(null) ?? []), ...ordered]) {
    if (seen.has(root.id)) continue;
    const stack = [{ gate: root, depth: 0, hidden: false }];
    while (stack.length) {
      const row = stack.pop()!;
      const { gate } = row;
      if (seen.has(gate.id)) continue;
      seen.add(gate.id);
      const nested = children.get(gate.id) ?? [];
      rows.push({ ...row, branch: nested.length > 0 });
      for (let i = nested.length - 1; i >= 0; --i)
        stack.push({ gate: nested[i], depth: row.depth + 1, hidden: row.hidden || collapsed.has(gate.id) });
    }
  }
  return rows;
}

export function gateText(rows: (string | number)[][]) {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          if (typeof cell === "number") return String(cell);
          const text = cell.replace(/[\r\n\t]+/g, " ");
          return /^\s*[=+@-]/.test(text) ? "'" + text : text;
        })
        .join("\t"),
    )
    .join("\n");
}

// A second channel never replaces the primary channel, and stale or
// unavailable channel indices are never mapped to a different channel.
export function gateSignalChannels(sample: Sample, primary: number, extra: readonly number[]) {
  return [...new Set([primary,...extra])].filter(i =>
    Number.isSafeInteger(i) && !!sample.channels[i] && sample.unavailable_channels?.[i] == null);
}

// Reuse the engine's built-in percentile fields and its single batched list
// of additional ranks, as the statistics under plots and in reports do.
export function addGatePercentile(chosen: readonly number[], raw: string) {
  const values = parsePercentiles(raw);
  if (!values) return "invalid";
  const ranks = [...new Set([...chosen,...values])].sort((a,b)=>a-b);
  return requests(ranks.map(r => "x."+rankName(r))).percentiles.length <= 16 ? ranks : "limit";
}

// Keep numbers typed until gateText serializes them. In particular a negative
// measurement must remain numeric even though formula-like names are escaped.
export function gateNumericCell(value: unknown): number | "" {
  return typeof value === "number" && Number.isFinite(value) ? value : "";
}
