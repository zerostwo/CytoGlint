import { gateKeys, searchGateRows } from "./report-analysis.ts";
import type { ReportItem } from "./report-layout";
import type { Sample } from "./types";

// A label is a hint, never a binding. Include the stable ID even when names
// and paths coincide, and keep deep or cyclic hierarchies bounded.
export function reportGateHints(sample: Sample) {
  const byId = new Map(sample.gates.map(g => [g.id, g]));
  const names = new Set<string>(), duplicates = new Set<string>();
  for (const g of sample.gates) {
    if (names.has(g.name)) duplicates.add(g.name);
    names.add(g.name);
  }
  return sample.gates.map(g => {
    if (!duplicates.has(g.name)) return;
    const trail: string[] = [];
    let parent = g.parent_id;
    while (parent && trail.length < 8) {
      const row = byId.get(parent);
      if (!row) break;
      trail.push(row.name);
      parent = row.parent_id;
    }
    if (parent) trail.push("…");
    return { path: trail.reverse().join(" › "), id: g.id };
  });
}

// Keep the complete selection independent of rows hidden by search or folding.
export function gateFilterView(sample: Sample, flat: boolean, query: string, folded: ReadonlySet<string>) {
  const ordered = searchGateRows(sample, flat, query);
  let hiddenBelow = Infinity;
  return ordered.flatMap(({ index, depth }, i) => {
    if (depth > hiddenBelow) return [];
    const branch = (ordered[i + 1]?.depth ?? 0) > depth;
    const expanded = branch && !folded.has(sample.gates[index].id);
    hiddenBelow = branch && !expanded ? depth : Infinity;
    return [{ index, depth, branch }];
  });
}

// Only an explicit acknowledgement for these exact missing references may
// remove them. Selection changes and switching to flat mode cannot hide them.
export function gateFilterResult(
  sample: Sample, item: ReportItem, chosen: string[], flat: boolean, acknowledgement?: string,
) {
  const keys = gateKeys(sample);
  const valid = new Set(keys), checked = new Set(chosen);
  const missing = item.gateRows?.filter(key => !valid.has(key)) ?? [];
  const token = missing.length ? JSON.stringify(missing) : undefined;
  const available = keys.filter(key => checked.has(key));
  const all = available.length === keys.length;
  const withinLimit = available.length > 0 && (available.length <= 1000 || all);
  const allowed = withinLimit && (!token || token === acknowledgement);
  const same = item.gateRows
    ? available.length === item.gateRows.length && item.gateRows.every(key => checked.has(key) && valid.has(key))
    : all;
  let change: Partial<ReportItem> | undefined;
  if (allowed && !same) {
    // Repairing a stale subset must not silently subscribe it to future gates.
    const explicit = !all || (missing.length > 0 && available.length <= 1000);
    change = { flatGates: flat || undefined, gateRows: explicit ? available : undefined, start: 0, followGates: true };
  } else if (allowed && !!item.flatGates !== flat) {
    change = { flatGates: flat || undefined };
  }
  return { available, missing, token, withinLimit, allowed, change };
}
