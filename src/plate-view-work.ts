import type { Sample, ExperimentNode } from "./types";
import { wellNames, validPlate, type Direction, type PlateLabel, type PlateType } from "./plate-view.ts";

export interface OrganizationRow {
  sample_id: string;
  location?: { plate: string; well: string } | null;
  name?: string;
  specimen_id?: string;
  new_specimen?: string;
}
export interface WorkPlan {
  type: PlateType;
  direction: Direction;
  targets: string[];
  plate: string;
  position: "keep" | "assign" | "preserve" | "restore";
  naming: "keep" | "prefix" | "paste" | "custom";
  names: string;
  edits: Map<string, string>;
  samplePrefix: string;
  specimen: "keep" | "new" | "move";
  specimenPrefix: string;
  perSpecimen: number;
  existing: string;
  parent: string;
  start: number;
}

const coordinates = new Set(wellNames(384));
const validName = (s: string) => !!s.trim() && [...s].length <= 120 && !/[\x00-\x1F\x7F-\x9F]/.test(s);
export function orderedTargets(type: PlateType, direction: Direction, selected: string[], limit: number) {
  const options = wellNames(type, direction);
  if (selected.length === 1) {
    const offset = options.indexOf(selected[0]);
    return offset < 0 ? [] : options.slice(offset, offset + limit);
  }
  return (selected.length ? options.filter((w) => selected.includes(w)) : options).slice(0, limit);
}

// A pasted spreadsheet can escape a cell's quotes by doubling them. Refuse
// wrapped fields split across lines or tabs, which aren't legal sample names.
function sheetName(cell: string) {
  if (!cell.startsWith('"')) return cell;
  if (!/^"(?:[^"]|"")*"$/.test(cell)) return undefined;
  return cell.slice(1, -1).replaceAll('""', '"').trim();
}

// One-dimensional lists follow the work list. Blocks map by address, even
// when the work list runs down columns or the spreadsheet reorders headers.
export function pastedNames(text: string, locations: Sample["location"][]) {
  const grid = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n")
    .map(row => row.split("\t").map(cell => cell.trim()));
  const width = grid[0].length;
  if (!locations.length || grid.some(row => row.length !== width)) return;
  if (width === 1 || grid.length === 1) {
    if (width * grid.length !== locations.length) return;
    const names = grid.flat().map(sheetName);
    return names.every((name): name is string => !!name && validName(name)) ? names : undefined;
  }

  if (locations.some(loc => !loc || !coordinates.has(loc.well)) ||
      new Set(locations.map(loc => loc?.plate)).size !== 1) return;
  const wells = locations.map(loc => loc!.well);
  const selected = new Set(wells);
  if (selected.size !== wells.length) return;
  const offset = grid[0][0] === "" ? 1 : 0;
  const top = Math.min(...wells.map(w => w.charCodeAt(0)));
  const left = Math.min(...wells.map(w => Number(w.slice(1))));
  const columns = offset ? grid[0].slice(1) : grid[0].map((_, i) => String(left + i));
  const rows = offset ? grid.slice(1).map(row => row[0].toUpperCase())
    : grid.map((_, i) => String.fromCharCode(top + i));
  if (new Set(columns).size !== columns.length || new Set(rows).size !== rows.length ||
      columns.some(c => !/^[1-9]\d?$/u.test(c) || Number(c) > 24) || rows.some(r => !/^[A-P]$/u.test(r))) return;
  if (!offset && (Math.max(...wells.map(w => w.charCodeAt(0))) !== top + rows.length - 1 ||
      Math.max(...wells.map(w => Number(w.slice(1)))) !== left + columns.length - 1)) return;

  // Only unselected wells may be empty. Never silently drop a value or
  // compress the gaps into a row of sequential assignments.
  const byWell = new Map<string, string>();
  for (const [r, row] of rows.entries()) {
    for (const [c, col] of columns.entries()) {
      const well = row + col;
      const name = sheetName(grid[r + offset][c + offset]);
      if (name === undefined || selected.has(well) !== !!name) return;
      if (!name) continue;
      if (!validName(name)) return;
      byWell.set(well, name);
    }
  }
  if (byWell.size !== selected.size) return;
  return wells.map(well => byWell.get(well)!);
}

export function planChanges(
  input: WorkPlan,
  chosen: Sample[],
  all: Sample[],
  nodes: ExperimentNode[],
  l: PlateLabel,
  pending: readonly {location?: Sample["location"]}[] = [],
) {
  const p = input;
  const errors: string[] = [];
  const targets = orderedTargets(p.type, p.direction, p.targets, chosen.length);
  const valid = new Set(wellNames(p.type));
  const plate = p.plate.trim();
  const existing = nodes.find((n) => n.kind === "specimen" && n.id === p.existing && !n.control);
  if (!chosen.length) errors.push(l("Select samples in the list.", "请在清单中勾选样本。"));
  if (
    new Set(chosen.map((s) => s.id)).size !== chosen.length ||
    chosen.some((s) => !all.some((t) => t.id === s.id))
  )
    errors.push(l("Sample list changed. Reopen the work list.", "样本列表已变化，请重新打开工作清单。"));
  if (p.position === "assign" && targets.length < chosen.length)
    errors.push(l("Too few selected or remaining wells.", "选中或剩余孔位不足。"));
  if ((p.position === "assign" || p.position === "preserve") && !validPlate(p.plate))
    errors.push(l("Enter a plate key (up to 160 bytes).", "请填写板标识，最多 160 字节。"));
  if (p.position === "preserve" && chosen.some((s) => !s.location || !valid.has(s.location.well)))
    errors.push(l("Each sample needs a well within this layout.", "原孔位为空或不在当前板型内。"));
  if (p.specimen === "move" && !existing)
    errors.push(l("Choose a destination specimen.", "请选择目标标本。"));
  if (p.specimen === "new" && (!Number.isSafeInteger(p.perSpecimen) || p.perSpecimen < 1))
    errors.push(l("Samples per specimen must be a positive integer.", "每标本样本数必须为正整数。"));
  if (
    (p.naming === "prefix" || p.specimen === "new") &&
    (!Number.isSafeInteger(p.start) || p.start < 1 || p.start > 999999)
  )
    errors.push(l("First number must be 1–999999.", "起始序号应为 1–999999。"));
  const locked = new Set(
    nodes.filter((n) => n.kind === "specimen" && n.control).flatMap((n) => n.sample_ids),
  );
  if (
    p.specimen !== "keep" &&
    chosen.some(
      (s) =>
        locked.has(s.id) ||
        s.compensation_control ||
        s.compensation_source_id ||
        s.ordinary_source ||
        s.ordinary_control ||
        s.spectral_control,
    )
  )
    errors.push(l("Control and linked samples cannot be moved here.", "不能在此移动对照或关联样本。"));
  if (p.specimen === "new" && p.parent && !nodes.some((n) => n.id === p.parent && n.kind === "group"))
    errors.push(l("Choose an existing group.", "请重新选择分组。"));
  const oldNames = new Set(
    nodes.filter((n) => n.parent_id === (p.parent || null)).map((n) => n.name.trim().toLowerCase()),
  );
  const rows = chosen.map((s, i) => {
    const row: OrganizationRow = { sample_id: s.id };
    if (p.position === "restore" && s.manual_location) row.location = null;
    if (p.position === "assign" || p.position === "preserve") {
      const well = p.position === "assign" ? targets[i] : s.location?.well;
      if (well && (s.location?.well !== well || s.location?.plate !== plate)) row.location = { plate, well };
    }
    if (p.specimen === "move" && existing && !existing.sample_ids.includes(s.id))
      row.specimen_id = p.existing;
    if (p.specimen === "new")
      row.new_specimen = (p.specimenPrefix + (p.start + Math.floor(i / p.perSpecimen))).trim();
    return row;
  });
  const location = (row: OrganizationRow, i: number) =>
    row.location === undefined ? chosen[i].location : row.location;
  const names = p.naming === "paste" ? pastedNames(p.names, rows.map(location)) : undefined;
  if (p.naming === "paste" && !names)
    errors.push(
      l(
        "Enter a name for every selected well. Leave other wells blank.",
        "请填写每个选中孔，其余孔留空。",
      ),
    );
  rows.forEach((row, i) => {
    const sample = chosen[i];
    const name =
      p.naming === "prefix"
        ? (p.samplePrefix + (p.start + i)).trim()
        : p.naming === "custom"
          ? p.edits.get(sample.id)?.trim()
          : names?.[i];
    if (name !== undefined && name !== sample.name) row.name = name;
  });
  if (
    rows.some(
      (r) =>
        (r.name !== undefined && !validName(r.name)) ||
        (r.new_specimen !== undefined && !validName(r.new_specimen)),
    )
  )
    errors.push(l("Names need 1–120 characters without controls.", "名称需为 1–120 个字符，不含控制字符。"));
  if (rows.some((r) => r.new_specimen && [...r.new_specimen].length > 32))
    errors.push(l("Specimen names have a 32-character limit.", "标本名称最多 32 个字符。"));
  if (rows.some((r) => r.new_specimen && oldNames.has(r.new_specimen.toLowerCase())))
    errors.push(
      l(
        "Specimen name already exists here. Change the prefix or first number.",
        "该层级已有同名标本，请修改前缀或起始序号。",
      ),
    );
  const byId = new Map(rows.map((row) => [row.sample_id, row]));
  const key = (loc: NonNullable<Sample["location"]>) => JSON.stringify([loc.plate, loc.well]);
  // A reservation is an import destination. Allowing shared acquired tubes
  // cannot make it safe to put a loaded tube into that slot.
  const reserved = new Set(pending.flatMap(r => r.location ? [key(r.location)] : []));
  const conflict = rows.find(r => r.location && reserved.has(key(r.location)))?.location;
  if (conflict) errors.push(conflict.well + " · " +
    l("Reserved for a pending sample.", "此孔已预排样本。"));
  const counts = new Map<string, number>();
  for (const s of all) {
    const row = byId.get(s.id);
    const loc = row?.location === undefined ? s.location : row.location;
    if (loc) counts.set(key(loc), (counts.get(key(loc)) ?? 0) + 1);
  }
  const shared = Array.from(
    new Set(
      rows.flatMap((r) => (r.location && (counts.get(key(r.location)) ?? 0) > 1 ? [r.location.well] : [])),
    ),
  );
  const changes = rows.filter((r) => Object.keys(r).length > 1);
  const proposed = rows.map((row, i) => ({ row, location: location(row, i), sample: chosen[i] }));
  return { rows: proposed, changes, shared, errors };
}
