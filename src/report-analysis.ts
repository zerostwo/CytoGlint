import { gainStar, postGainFactor } from "./gain-indicator.ts";
import { checkedFit, reviewFit, type StoredFit } from "./fit-record.ts";
import { reviewable } from "./fit-panel.ts";
import type { Sample } from "./types";
import type { ReportItem } from "./report-layout";

import { axes, requests, switchStatisticAxis, type HiddenStatistics } from "./PlotStatisticsData.ts";
import { reportGateKey } from "./report-bindings.ts";

export const gateFields = ["gate", "parent", "count", "percentParent", "percentTotal"];
export function gateKeys(sample: Sample) {
  return sample.gates.map((g) => reportGateKey(sample.id, g.id, g.parent_id));
}
// Iterative traversal keeps deeply nested gates safe. A damaged parent
// reference or cycle must never make a row disappear from the report.
export function gateRowOrder(sample: Sample, flat = false) {
  const gates = sample.gates;
  if (flat) return gates.map((_, index) => ({ index, depth: 0 }));
  const children = new Map<string, number[]>();
  const available = new Set(gates.map(g => g.id));
  const roots: number[] = [];
  gates.forEach((gate, index) => {
    if (!gate.parent_id || !available.has(gate.parent_id)) roots.push(index);
    else {
      if (!children.has(gate.parent_id)) children.set(gate.parent_id, []);
      children.get(gate.parent_id)!.push(index);
    }
  });
  const seen = new Set<number>();
  const result: { index: number; depth: number }[] = [];
  for (const root of roots.concat(gates.map((_, index) => index))) {
    if (seen.has(root)) continue;
    const pending = [{ index: root, depth: 0 }];
    while (pending.length) {
      const row = pending.pop()!;
      if (seen.has(row.index)) continue;
      result.push(row);
      seen.add(row.index);
      const list = children.get(gates[row.index].id) ?? [];
      for (let i = list.length - 1; i >= 0; i--)
        pending.push({ index: list[i], depth: row.depth + 1 });
    }
  }
  return result;
}

export function withGateParents(sample: Sample, current: string[]) {
  const keys = gateKeys(sample);
  const byId = new Map(sample.gates.map((g, i) => [g.id, i]));
  const chosen = new Set(current);
  const seen = new Set<number>();
  for (let i = 0; i < keys.length; i++) {
    if (!chosen.has(keys[i])) continue;
    let next: number | undefined = i;
    while (next !== undefined && !seen.has(next)) {
      chosen.add(keys[next]);
      seen.add(next);
      next = byId.get(sample.gates[next].parent_id ?? "");
    }
  }
  return keys.filter(key => chosen.has(key));
}

// Keep a matched gate in its actual branch. Search changes visibility only,
// independent of the rows selected for inclusion in the report.
export function searchGateRows(sample: Sample, flat: boolean, query: string) {
  const rows = gateRowOrder(sample, flat);
  const term = query.trim().toLowerCase();
  if (!term) return rows;
  const matches = rows.filter(({ index }) => sample.gates[index].name.toLowerCase().includes(term));
  if (flat || !matches.length) return matches;
  const keys = gateKeys(sample);
  const visible = new Set(withGateParents(sample, matches.map(({ index }) => keys[index])));
  return rows.filter(({ index }) => visible.has(keys[index]));
}

export function filterGateRows(
  sample: Sample,
  current: string[] | undefined,
  index: number,
  checked: boolean,
  flat = false,
) {
  const keys = gateKeys(sample);
  const result = new Set(current ?? keys);
  const byId = new Map(sample.gates.map((g, i) => [g.id, i]));
  // Show a checked gate's ancestors. Clearing an ancestor clears its whole subtree.
  const pending = [index],
    seen = new Set<number>();
  while (pending.length) {
    const i = pending.pop()!;
    if (seen.has(i)) continue;
    seen.add(i);
    const g = sample.gates[i];
    if (!g) continue;
    if (checked) {
      result.add(keys[i]);
      if (!flat && g.parent_id && byId.has(g.parent_id)) pending.push(byId.get(g.parent_id)!);
    } else {
      result.delete(keys[i]);
      if (!flat) sample.gates.forEach((child, j) => {
        if (child.parent_id === g.id) pending.push(j);
      });
    }
  }
  return keys.filter((k) => result.has(k));
}

// The same rows drive the report toolbar and the contextual column menu.
// Absolute counts and their unit are a single control in both places.
export function reportColumnChoices(fields: { id: string; title: string }[], selected: string[]) {
  const visible = new Set(selected);
  return fields.filter(({ id }) => id !== "unit").map(({ id, title }) => {
    const checked = visible.has(id);
    const next = fields.map(field => field.id).filter(key =>
      key === id || (id === "absolute" && key === "unit") ? !checked : visible.has(key));
    return { id, title, checked, next };
  });
}

// Report columns include the gate label and count units. Keep those alongside
// the workspace's per-axis fields without changing the source plot.
export function reportAxisChoices(selected: string[], hidden: HiddenStatistics, histogram: boolean) {
  return axes.map(axis => {
    const checked = selected.some(id => id.startsWith(axis + "."));
    const { fields, hidden: saved } = switchStatisticAxis(selected, hidden, axis);
    const valid = (!histogram || axis === "x") &&
      reportPlotColumnsFor(fields, histogram)?.length === fields.length &&
      requests(fields).percentiles.length <= 16;
    return { axis, checked, next: valid ? fields : undefined, hidden: saved };
  });
}

// Turning the hierarchy on may require extra rows. Keep existing page bounds
// when the selected set is unchanged, and never silently drop an unbound gate.
export function toggleReportHierarchy(sample: Sample, item: ReportItem): Partial<ReportItem> | undefined {
  if (!item.flatGates) return { flatGates: true };
  if (!item.gateRows) return { flatGates: undefined };
  const valid = new Set(gateKeys(sample));
  if (item.gateRows.some(key => !valid.has(key))) return;
  const selected = withGateParents(sample, item.gateRows);
  if (selected.length === item.gateRows.length) return { flatGates: undefined };
  const all = selected.length === valid.size;
  if (selected.length > 1000 && !all) return;
  return { flatGates: undefined, gateRows: all ? undefined : selected, start: 0, followGates: true };
}

export function reportPlotColumnsFor(selected: string[], histogram: boolean) {
  const next = selected.filter(id => !histogram || !id.startsWith("y."));
  return next.length && next.includes("absolute") === next.includes("unit") ? next : undefined;
}

// Fit IDs are allocated by useFits and can be reused after a page reload.
// New projects preserve each fit's opaque identity. Legacy records lacking one
// remain runtime-scoped. Never match by ordinal or name alone.
const fitSession = crypto.getRandomValues(new Uint32Array(4)).join("-");

// A fit can only bind to this sample's current, reviewed population and channel.
// Layouts store a reference, never histogram arrays or a previous result.
export function reportFits(sample: Sample, records: readonly StoredFit[], zh = false) {
  return records.flatMap((record) => {
    if (
      record.input.sample_id !== sample.id ||
      record.status !== "ok" ||
      !record.result ||
      !reviewable(record.result)
    )
      return [];
    try {
      const fit = reviewFit(record, sample);
      if (fit.status !== "ok" || !fit.result || !fit.result.metrics) return [];
      const result = checkedFit(fit.input, fit.result, fit.source);
      const model = result.kind === "proliferation" ? result.result?.model?.type : result.kind;
      if (result.kind === "proliferation" && (fit.input.model ?? "standard") !== model) return [];
      const key = JSON.stringify([
        fit.linkId ?? fitSession,
        sample.id,
        fit.id,
        fit.input.gate_id,
        fit.input.channel,
        model,
      ]);
      const modelLabel =
        model === "djf"
          ? fit.input.synchronous_s
            ? zh ? "DJF · 同步 S" : "DJF · Sync S"
            : "Dean–Jett–Fox"
          : model === "watson"
            ? "Watson"
            : model === "floating"
              ? zh
                ? "浮动增殖"
                : "Floating proliferation"
              : zh
                ? "标准增殖"
                : "Standard proliferation";
      const gain = postGainFactor(sample, fit.input.channel);
      const label = [
        fit.name,
        modelLabel,
        fit.channel + gainStar(gain),
        fit.input.gate_id === null && zh ? "全部事件" : fit.population,
      ].join(" · ");
      return [{ key, label, record: fit, result, gain }];
    } catch {
      return [];
    }
  });
}
export type ReportFit = ReturnType<typeof reportFits>[number];

export function reorderItems(
  items: ReportItem[],
  selected: string[],
  action: "front" | "forward" | "backward" | "back",
) {
  const ids = new Set(selected);
  const result = items.slice();
  if (action === "front" || action === "back") {
    const sign = action === "front" ? 1 : -1;
    return result.sort((a, b) => sign * (Number(ids.has(a.id)) - Number(ids.has(b.id))));
  }
  const step = action === "forward" ? 1 : -1;
  for (
    let i = step === 1 ? result.length - 2 : 1;
    i >= 0 && i < result.length && result[i + step];
    i -= step
  ) {
    if (ids.has(result[i].id) && !ids.has(result[i + step].id))
      [result[i], result[i + step]] = [result[i + step], result[i]];
  }
  return result;
}
export type Box = { x: number; y: number; w: number; h: number };
export function enclosed(items: ReportItem[], box: Box) {
  const left = Math.min(box.x, box.x + box.w),
    top = Math.min(box.y, box.y + box.h);
  return items
    .filter(
      (r) =>
        r.x >= left &&
        r.y >= top &&
        r.x + r.w <= left + Math.abs(box.w) &&
        r.y + r.h <= top + Math.abs(box.h),
    )
    .map((r) => r.id);
}

// Draw guides at actual page coordinates. Do not move a positioned object on release.
export function alignmentGuides(items: ReportItem[], selected: string[]) {
  const chosen = new Set(selected);
  const axis = (position: "x" | "y", length: "w" | "h") => {
    const edges = (r: ReportItem) => [r[position], r[position] + r[length] / 2, r[position] + r[length]];
    const targets = new Set(items.filter((i) => !chosen.has(i.id)).flatMap(edges));
    return [
      ...new Set(
        items
          .filter((i) => chosen.has(i.id))
          .flatMap(edges)
          .filter((v) => targets.has(v)),
      ),
    ];
  };
  return { x: axis("x", "w"), y: axis("y", "h") };
}
