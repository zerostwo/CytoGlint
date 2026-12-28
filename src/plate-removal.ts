import type { BlankRow, PlannedWell } from "./plate-plans.ts";
import type { Sample, Workspace } from "./types";
import { canonicalWell, validPlate } from "./plate-view.ts";

// The plate manager chooses exactly one visible tube per occupied well.
// Hand the project controller explicit identities, including the empty cells,
// so it can reject the whole selection if a well has changed since preview.
export type PlateRemovalRequest = {
  plate: string;
  cells: { well: string; sample?: string; planned?: string }[];
};

export function plateRemoval(
  workspace: Workspace, rows: BlankRow[], request: PlateRemovalRequest,
  controls: ReadonlyMap<string, unknown>, zh: boolean,
) {
  const fail = (): never => { throw Error(zh ? "孔位已变化，请重新选择。" : "Wells changed. Select again."); };
  const {plate, cells} = request;
  if (!validPlate(plate) || !cells.length || cells.length > 384 ||
      workspace.ncf_ordinary_restoration || workspace.ncf_spectral_restoration) return fail();
  const selection = new Set(cells.map(c => c.well));
  if (selection.size !== cells.length) return fail();
  const tubes = new Map<string, Sample[]>();
  for (const sample of workspace.samples) {
    const loc = sample.location;
    if (loc?.plate !== plate || !selection.has(loc.well)) continue;
    const entries = tubes.get(loc.well) ?? [];
    entries.push(sample);
    tubes.set(loc.well, entries);
  }
  const slots = new Map<string, PlannedWell>();
  const ids = new Set<string>();
  for (const row of rows) {
    if (!row.id || ids.has(row.id)) return fail();
    ids.add(row.id);
    if (!row.location || row.location.plate !== plate || !selection.has(row.location.well)) continue;
    if (slots.has(row.location.well)) return fail();
    slots.set(row.location.well, row);
  }
  const planned: PlannedWell[] = [], targets: Sample[] = [];
  const items: Array<{well: string; id: string; name: string; events?: number}> = [];
  let empty = 0, hidden = 0;
  for (const cell of cells) {
    if (canonicalWell(cell.well, 384) !== cell.well) return fail();
    const loaded = tubes.get(cell.well);
    const plan = slots.get(cell.well);
    if (plan && loaded || cell.planned !== plan?.id) return fail();
    if (loaded) {
      const match = loaded.filter(s => s.id === cell.sample);
      if (match.length !== 1) return fail();
      const [s] = match;
      targets.push(s);
      hidden += loaded.length - 1;
      items.push({well: cell.well, id: s.id, name: s.name, events: s.events});
      continue;
    }
    if (cell.sample !== undefined) return fail();
    if (!plan) { empty++; continue; }
    if (controls.has(plan.id)) throw Error(zh ? "请取消选择补偿对照预排孔。" : "Deselect reserved compensation controls.");
    planned.push(plan);
    items.push({well: cell.well, name: plan.name, id: plan.id});
  }
  // Loaded-only removal retains the ordinary sample and event commands.
  const gone = new Set<BlankRow>(planned);
  if (!planned.length || new Set(targets.map(s => s.id)).size !== targets.length) return fail();
  return { plate, items, targets, planned, empty, hidden, remaining: rows.filter(row => !gone.has(row)) };
}
export type PlateRemoval = ReturnType<typeof plateRemoval>;
