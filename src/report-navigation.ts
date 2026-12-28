import type { ReportLayout } from "./report-layout";
import type { ExperimentHierarchy } from "./types";

export type PageMove = { from: number; to: number };
export type ReportHistory = { layout: ReportLayout; move?: PageMove };

export function editReportPage(layout: ReportLayout, from: number, action: "before" | "after" | "delete") {
  if (!Number.isInteger(from) || from < 0 || from >= layout.pages.length) return;
  const pages = layout.pages.slice();
  const index = from + Number(action === "after");
  if (action === "delete") {
    if (pages.length === 1) return;
    pages.splice(from, 1);
  } else {
    if (pages.length >= 200) return;
    pages.splice(index, 0, []);
  }
  return { layout: { ...layout, pages }, move: { from, to: Math.min(index, pages.length - 1) } };
}

// Both sides of a page edit belong to the action. Navigating elsewhere
// before undo/redo must not accidentally move to a neighbouring sample.
export function historyDestination(step: ReportHistory, redo: boolean, current: number) {
  const requested = step.move ? (redo ? step.move.to : step.move.from) : current;
  return Math.max(0, Math.min(requested, step.layout.pages.length - 1));
}

export function parsePageIndex(raw: string, count: number) {
  const text = raw.trim();
  if (!/^[0-9]+$/.test(text)) return;
  const n = Number(text);
  if (Number.isSafeInteger(n) && n >= 1 && n <= count) return n - 1;
}

// The menu uses the original IDs. Add a visible ordinal and group path only
// for ambiguous titles, without changing paper titles or template bindings.
export function reportScopeLabels(options: { id: string; label: string }[], tree?: ExperimentHierarchy) {
  const nodes = new Map(tree?.nodes.map(n => [n.id, n]));
  const seen = new Set<string>(), duplicates = new Set<string>();
  for (const { label } of options) {
    if (seen.has(label)) duplicates.add(label);
    seen.add(label);
  }
  return options.map(({id, label}, index) => {
    if (!duplicates.has(label)) return {id, label};
    const groups: string[] = [], visited = new Set<string>([id]);
    let parent = nodes.get(id)?.parent_id;
    while (parent && !visited.has(parent)) {
      visited.add(parent);
      const group = nodes.get(parent);
      if (!group || group.kind !== "group") break;
      groups.unshift(group.name);
      parent = group.parent_id;
    }
    return { id, label: [index || id, label, groups.join(" / ") || id].join(" · ") };
  });
}
