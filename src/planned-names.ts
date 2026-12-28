import { plannedIssue, type PlatePlans, type PlannedWell } from "./plate-plans.ts";
import { pastedNames } from "./plate-view-work.ts";
import type { PlateLabel } from "./plate-view";
import type { Workspace } from "./types";

// Validate the whole replacement before publishing any name. In particular,
// a swap must not collide with the other well's previous name.
export function plannedNames(
  workspace: Workspace, plans: Pick<PlatePlans, "rows" | "other">, targets: PlannedWell[],
  text: string, l: PlateLabel,
) {
  const names = pastedNames(text, targets.map(row => row.location));
  const unchanged = l("Names unchanged", "名称未改变");
  if (!names) return { issue: text ? l("Enter a name for every selected well. Leave other wells blank.", "请填写每个选中孔，其余孔留空。") : "" };
  const edit = new Set(targets);
  const others = plans.rows.filter(row => !edit.has(row));
  if (edit.size !== targets.length || others.length + targets.length !== plans.rows.length ||
      new Set(targets.map(row => row.location.plate)).size !== 1)
    return { issue: l("Selection changed. Reopen the menu.", "选区已变化，请重新选择。") };
  const candidates = targets.map((row, i) => row.name === names[i] ? row : { ...row, name: names[i] });
  const count = candidates.filter((row, i) => row !== targets[i]).length;
  const issue = count ? plannedIssue(workspace, candidates, l, [...others, ...(plans.other ?? [])], true) : unchanged;
  const replacement = new Map(targets.map((row, i) => [row, candidates[i]]));
  const next = issue ? undefined : plans.rows.map(row => replacement.get(row) ?? row);
  return { issue, names, count, next };
}
