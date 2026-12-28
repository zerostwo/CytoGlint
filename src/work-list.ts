import type { Workspace } from "./types";
import { specimenNumbers, type PlateLabel } from "./plate-view.ts";
import { duplicateNames, duplicateRows, reservedField, type DuplicateSource } from "./blank-planning.ts";
import { maxRows, planSpecimens, type BlankRow } from "./plate-plans.ts";
import { specimenNames } from "./specimen-template.ts";

// An insertion beside acquired data is a view position, never a reorder of events.
// Keep these optional fields outside platePlans so earlier readers still restore all wells.
export type WorkLayout = { before: Map<string, string>; numbers: Map<string, string> };
export const emptyLayout = (): WorkLayout => ({ before: new Map(), numbers: new Map() });
export type Destination = Pick<BlankRow, "specimen_id" | "specimen_name" | "parent_id">;
export const ownerKey = (r: Destination) =>
  r.specimen_id ? "node:" + r.specimen_id : JSON.stringify([r.parent_id ?? null, r.specimen_name]);
// A checked row identifies an owner, not a template source. Never copy the
// row's well, annotations, linked settings or event data into a new sample.
// null denotes a mixed/unavailable selection that requires an explicit choice.
export function importOwner(ids: string[], resolve: (id: string) => Destination | undefined): Destination | null | undefined {
  let owner: Destination | undefined;
  for (const id of ids) {
    const row = resolve(id);
    if (!row || (!row.specimen_id && !row.specimen_name) || (owner && ownerKey(row) !== ownerKey(owner))) return null;
    owner = row.specimen_id ? { specimen_id: row.specimen_id }
      : { specimen_name: row.specimen_name, ...(row.parent_id ? { parent_id: row.parent_id } : {}) };
  }
  return owner;
}
export function workLayoutFor(w: Workspace, rows: BlankRow[], layout: WorkLayout) {
  const ids = new Set(w.samples.map((s) => s.id));
  const pending = new Set(rows.map((r) => r.id));
  const keys = new Set([
    ...rows.map(ownerKey),
    ...(w.experiment_hierarchy?.nodes ?? []).filter((n) => n.kind === "specimen").map((n) => "node:" + n.id),
  ]);
  const before = [...layout.before].filter(([id, ref]) => pending.has(id) && ids.has(ref));
  const numbers = [...layout.numbers].filter(([key]) => keys.has(key));
  return before.length || numbers.length ? { before, numbers } : undefined;
}
// Use the tree ordinal only as the fallback for existing specimens. Pending
// names have no tree position, and must not borrow one from a sibling group.
export function workNumbers(owners: ReturnType<typeof specimenNumbers>, layout?: WorkLayout) {
  const numbers = new Map(layout?.numbers);
  owners.ordered.forEach((node, index) => {
    const key = ownerKey({ specimen_id: node.id });
    if (!numbers.has(key)) numbers.set(key, String(index + 1));
  });
  return numbers;
}

// The work list and tree share one project-local number per owner. Clearing
// the override restores tree order. Keep leading zeroes and the original FCS.
export function withWorkNumber(layout: WorkLayout, key: string, value: string) {
  const numbers = new Map(layout.numbers);
  if (!value) numbers.delete(key);
  else {
    if (!validWorkNumber(value)) throw Error("Invalid specimen number");
    numbers.set(key, value);
  }
  return { ...layout, numbers };
}

// Project numbers are display fields. Do not put them in the event metadata,
// a saved report template, a device identifier or the worker session.
export function withSpecimenNumbers(w: Workspace, layout: WorkLayout): Workspace {
  const nodes = w.experiment_hierarchy?.nodes;
  if (!nodes?.length) return w;
  const owners = specimenNumbers(nodes);
  const labels = workNumbers(owners, layout);
  const used = new Set<string>(), ambiguous = new Set<string>();
  for (const n of nodes) if (n.kind === "specimen") for (const id of n.sample_ids) {
    if (used.has(id)) ambiguous.add(id);
    used.add(id);
  }
  return { ...w, samples: w.samples.map(s => {
    const owner = owners.get(s.id);
    if (!owner || ambiguous.has(s.id)) return s;
    const projectSpecimenNo = labels.get(ownerKey({ specimen_id: owner.node.id }));
    return projectSpecimenNo ? { ...s, projectSpecimenNo } : s;
  }) };
}

// Just as afterFilling binds remaining rows, move the display override to the
// committed node. Match both parent and name and never guess among duplicates.
export function reconcileLayout(w: Workspace, rows: BlankRow[], layout: WorkLayout, filled: BlankRow[] = []) {
  if (!layout.before.size && !layout.numbers.size) return layout;
  const numbers = new Map(layout.numbers);
  if (filled.length && numbers.size) {
    const targets = new Map<string,string|null>();
    for (const node of planSpecimens(w)) {
      const key = ownerKey({parent_id:node.parent_id ?? undefined,specimen_name:node.name});
      targets.set(key, targets.has(key) ? null : ownerKey({specimen_id:node.id}));
    }
    for (const row of filled) {
      if (!row.specimen_name) continue;
      const key = ownerKey(row), label = numbers.get(key), target = targets.get(key);
      if (target && label && !numbers.has(target)) numbers.set(target,label);
    }
  }
  const next=workLayoutFor(w,rows,{...layout,numbers});
  return {before:new Map(next?.before),numbers:new Map(next?.numbers)};
}

export const validWorkNumber = (text: string) =>
  !!text && text === text.trim() && Array.from(text).length <= 32 && !/[\x00-\x1f\x7f-\x9f]/.test(text);
export function restoreLayout(w: Workspace, rows: BlankRow[], raw: unknown): WorkLayout {
  if (raw === undefined) return emptyLayout();
  function entries(v: unknown) {
    if (
      !Array.isArray(v) ||
      v.some((p) => !Array.isArray(p) || p.length !== 2 || p.some((x) => typeof x !== "string"))
    )
      throw Error("Invalid work list");
    const map = new Map<string, string>(v);
    if (map.size !== v.length) throw Error("Duplicate work list reference");
    return map;
  }
  const data = raw as { before: unknown; numbers: unknown };
  const layout = { before: entries(data.before), numbers: entries(data.numbers) };
  const result = workLayoutFor(w, rows, layout);
  if (
    (result?.before.length ?? 0) !== layout.before.size ||
    (result?.numbers.length ?? 0) !== layout.numbers.size ||
    [...layout.numbers.values()].some((value) => !validWorkNumber(value))
  )
    throw Error("Invalid work list reference");
  return layout;
}

// Duplicate as Sample appends to the last specimen in the complete planned
// list. A search or page only restricts the sources. Unlike Insert Copied
// Samples, this command neither reads nor replaces the row clipboard.
export function duplicatePlannedSamples(
  w: Workspace, rows: BlankRow[], ids: string[], seed: string, l: PlateLabel,
) {
  const chosen = new Set(ids);
  const sources = rows.filter(r => chosen.has(r.id));
  const last = rows.at(-1);
  if (!last || !ids.length || chosen.size !== ids.length || sources.length !== ids.length)
    throw Error(l("Check the selected samples.", "请核对勾选的样本。"));
  if (rows.length + sources.length > maxRows)
    throw Error(l("Up to 4,096 pending wells.", "最多可预排 4,096 个孔。"));
  const names = duplicateNames(w, rows, last, sources.map(r => r.name));
  const copies = sources.map(({ name, template, keywords }) => ({
    name, template, origin: "", excluded: 0,
    keywords: Object.fromEntries(Object.entries(keywords ?? {}).filter(([key]) => !reservedField(key))),
  }));
  // duplicateRows copies the owner only. Positions, notes, linked settings
  // and matrices stay with the originals, just as in the specimen preview.
  return duplicateRows(copies, last, names, seed, true);
}

export type WorkSource = DuplicateSource & { group: string; specimen: string };
export function copyInto(
  w: Workspace,
  rows: BlankRow[],
  sources: WorkSource[],
  dest: Destination,
  asSpecimens: boolean,
  parent: string | undefined,
  seed: string,
) {
  if (!sources.length || rows.length + sources.length > maxRows) throw Error("Up to 4,096 pending wells.");
  if (!asSpecimens) {
    const names = duplicateNames(
      w,
      rows,
      dest,
      sources.map((s) => s.name),
    );
    return duplicateRows(sources, dest, names, seed, true);
  }
  const groups = [...new Map(sources.map((s) => [s.group, { name: s.specimen, samples: [] }])).entries()];
  const names = specimenNames(
    w,
    rows,
    parent,
    groups.map(([, s]) => s),
  );
  const groupName = new Map(groups.map(([key], i) => [key, names[i]]));
  return sources.map(
    (s, i) =>
      duplicateRows(
        [s],
        { parent_id: parent, specimen_name: groupName.get(s.group) },
        [s.name],
        seed + "-" + i,
        true,
      )[0],
  );
}

// Insert above a row. Interleaved placed / unplaced rows retain their common order.
export function insertWork(w: Workspace, rows: BlankRow[], layout: WorkLayout, add: BlankRow[], at?: string) {
  const before = new Map(layout.before);
  const index = at ? rows.findIndex((r) => r.id === at) : -1;
  const anchor = at && (index < 0 ? at : before.get(at));
  let pos = index < 0 ? rows.length : index;
  if (anchor) {
    const order = new Map(w.samples.map((s, i) => [s.id, i]));
    if (!order.has(anchor)) throw Error("Sample no longer available");
    if (index < 0) {
      const next = rows.findIndex(
        (r) => (order.get(before.get(r.id) ?? "") ?? Infinity) > order.get(anchor)!,
      );
      if (next >= 0) pos = next;
    }
    for (const r of add) before.set(r.id, anchor);
  }
  return { rows: [...rows.slice(0, pos), ...add, ...rows.slice(pos)], layout: { ...layout, before } };
}
export function renamePlanned(rows: BlankRow[], layout: WorkLayout, row: BlankRow, name: string) {
  const from = ownerKey(row),
    to = ownerKey({ ...row, specimen_name: name });
  if (row.specimen_id || (from !== to && rows.some((r) => ownerKey(r) === to)))
    throw Error("Specimen name in use.");
  const numbers = new Map(layout.numbers);
  const value = numbers.get(from);
  numbers.delete(from);
  if (value) numbers.set(to, value);
  return {
    rows: rows.map((r) => (ownerKey(r) === from ? { ...r, specimen_name: name } : r)),
    layout: { ...layout, numbers },
  };
}

// Work-list name cells represent a single visible column. Never extend the
// selection through hidden rows, truncate the clipboard, or move a well.
export function nameColumnPaste(ids: string[], text: string) {
  if (!ids.length || new Set(ids).size !== ids.length || text.length > ids.length * 512) return;
  const values = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  if (values.length !== ids.length || values.some(value =>
    !value.trim() || /[\x00-\x1f\x7f-\x9f]/.test(value) || Array.from(value.trim()).length > 120
  )) return;
  return new Map(ids.map((id, i) => [id, values[i].trim()]));
}
