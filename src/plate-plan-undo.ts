import type { PlateInfo } from "./plate-identity";
import type { PlannedWell, PlatePlans } from "./plate-plans";
import type { Workspace } from "./types";
import type { WorkLayout } from "./work-list";

type Change = "names" | "templates" | "create" | "copies" | "plate";
const sameRows = (a: readonly unknown[] = [], b: readonly unknown[] = []) =>
  a.length === b.length && a.every((row, i) => row === b[i]);
const sameMap = (a?: Map<string, string>, b?: Map<string, string>) =>
  a === b || (!!a && !!b && a.size === b.size && [...a].every(([key, value]) => b.get(key) === value));

// Planning has no engine undo entry. Only restore a snapshot while the project,
// reservations, numbering and plate identities still match the committed edit.
export function planUndo(
  workspace: Workspace, plans: PlatePlans, after: PlannedWell[], kind: Change,
  layout?: WorkLayout, created?: PlateInfo[],
) {
  const before = plans.rows, other = plans.other;
  const original = plans.identities?.records;
  function available(current: Workspace, live: PlatePlans, work?: WorkLayout) {
    if (workspace !== current || !sameRows(after, live.rows) || !sameRows(other, live.other) ||
        !sameMap(layout?.before, work?.before) || !sameMap(layout?.numbers, work?.numbers)) return false;
    const records = live.identities?.records;
    // The atomic new-plate writer validates and reconstructs each record.
    if (!created) return records === original;
    return !!original && !!live.identities?.create && !!records && records.length === created.length &&
      records.every((row, i) => {
        const check = created[i];
        return row.plate === check.plate && row.id === check.id && row.name === check.name && row.type === check.type;
      });
  }
  return {
    kind,
    available,
    restore(current: Workspace, live: PlatePlans, work?: WorkLayout) {
      if (!available(current, live, work)) throw Error("Plate selection changed");
      if (created) {
        live.identities!.create!(original!, before);
      } else {
        live.validate?.(before);
        live.replace(before);
      }
    },
  };
}
