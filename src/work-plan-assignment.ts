import type { Workspace } from "./types";
import { plannedIssue, type BlankRow } from "./plate-plans.ts";
import { canonicalWell, validPlate, wellNames, type Direction, type PlateLabel, type PlateType } from "./plate-view.ts";

export type Assignment = {
  plate: string;
  type: PlateType;
  first: string;
  direction: Direction;
  tail: boolean;
  unassign: boolean;
};

type AssignmentPreview = {
  next: BlankRow[];
  preview: { before: BlankRow; after: BlankRow }[];
  changed: number;
  skipped: number;
  issue: string;
};

// Walk the work list, not the order in which its checkboxes were clicked.
// Release the moving rows' old positions together so a run can shift in place.
export function assignPlannedWells(
  workspace: Workspace,
  rows: BlankRow[],
  selected: string[],
  options: Assignment,
  l: PlateLabel,
): AssignmentPreview {
  const fail = (issue: string) => ({ next: rows, preview: [], changed: 0, skipped: 0, issue });
  const ids = new Set(selected);
  const checked = rows.filter(r => ids.has(r.id));
  if (!checked.length || checked.length !== ids.size || ids.size !== selected.length)
    return fail(l("Check the selected samples.", "请核对勾选的样本。"));
  // Clearing positions always stays confined to explicitly checked rows.
  const moving = options.tail && !options.unassign ? rows.slice(rows.indexOf(checked[0])) : checked;
  const plate = options.plate.trim();
  let skipped = 0;
  const targets: string[] = [];
  if (!options.unassign) {
    if (!validPlate(plate)) return fail(l("Check the plate key.", "请核对板标识。"));
    const first = canonicalWell(options.first, options.type);
    if (!first) return fail(l("Choose a starting well.", "请选择起始孔。"));
    const linked = moving.find(r => r.follow);
    if (linked)
      return fail(linked.name + l(" · Linked settings require an unassigned sample.", " · 沿用设置的样本须保持未分配。"));
    const reserved = new Set<string>();
    const movingIds = new Set(moving.map(r => r.id));
    for (const { location } of workspace.samples)
      if (location?.plate === plate) reserved.add(location.well);
    for (const { id, location } of rows)
      if (!movingIds.has(id) && location?.plate === plate) reserved.add(location.well);
    const order = wellNames(options.type, options.direction);
    for (const well of order.slice(order.indexOf(first))) {
      if (reserved.has(well)) skipped++;
      else targets.push(well);
      if (targets.length === moving.length) break;
    }
    if (targets.length < moving.length)
      return fail(l("Not enough free wells from ", "可用孔不足，起始孔 ") + first + " · " + targets.length + " / " + moving.length);
  }
  const preview: AssignmentPreview["preview"] = [];
  let changed = 0;
  const next = rows.map(before => {
    if (before !== moving[preview.length]) return before;
    const well = targets[preview.length];
    const { location, unplaced, ...fields } = before;
    let after = before;
    if (options.unassign) {
      if (!unplaced) after = { ...fields, unplaced: true };
    } else if (location?.plate !== plate || location.well !== well) {
      after = { ...fields, location: { plate, well } };
    }
    if (after !== before) changed++;
    preview.push({ before, after });
    return after;
  });
  const issue = plannedIssue(workspace, next, l);
  if (issue) return fail(issue);
  return { next, preview, changed, skipped, issue: "" };
}
