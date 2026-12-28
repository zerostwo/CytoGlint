import type { BatchSample, BatchSource, Cell } from "./batch-data";
import { readDrop, itemMime } from "./batch-grid.ts";
import { gateNames, uniquePopulation } from "./batch-data.ts";
import { heatMetricStatus } from "./heat-fits.ts";
import { cycleSettingKeys, type BatchFit } from "./batch-fits.ts";
import {
  defaults,
  palettes,
  mapPlate,
  type HeatTubes,
  type HeatOptions,
  type heatSeries,
} from "./heat-map.ts";
import { plateTypes, dimensions, type PlateType, wells96 } from "./plate-view.ts";

export function validHeatLayout(samples: BatchSample[], plate: string, layout: PlateType, tubes?: HeatTubes) {
  if (!plateTypes.includes(layout)) return false;
  if (tubes === undefined) return true;
  if (
    !Array.isArray(tubes) ||
    tubes.length > 384 ||
    tubes.some(
      (t) =>
        !Array.isArray(t) ||
        t.length !== 2 ||
        typeof t[0] !== "string" ||
        !Number.isSafeInteger(t[1]) ||
        t[1] < 1,
    )
  )
    return false;
  const grid = mapPlate(samples, plate, dimensions(layout), tubes);
  return (
    new Map(tubes).size === tubes.length &&
    tubes.every(([id]) => grid.wells.some((w) => w.id === id && w.samples.length > 1 && w.selected))
  );
}

export function heatDefault(samples: BatchSample[], plate: string): PlateType {
  return samples.some((s) => s.plate === plate && s.well && !wells96.includes(s.well)) ? 384 : 96;
}

// Retain both the map identifier and its copy number within the export budget.
function heatNamePart(input: string, keepEnd = false) {
  const chars = Array.from(
    input.trim().normalize()
      .replace(/[<>:"/\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, "_")
      .replace(/^\.+|\.+$/g, ""),
  );
  return keepEnd && chars.length > 20
    ? chars.slice(0, 10).join("") + "…" + chars.slice(-9).join("")
    : chars.slice(0, 20).join("");
}

export function heatDuplicateName(title: string, copy: string, names: string[]) {
  const key = (s: string) => heatNamePart(s, true).toLowerCase();
  const used = new Set(names.map(key));
  for (let n = 1; ; n++) {
    const suffix = " " + copy + (n === 1 ? "" : " " + n);
    // Match the 64 UTF-16 unit input limit without splitting a surrogate pair.
    const base = title.slice(0, 64 - suffix.length).replace(/[\ud800-\udbff]$/, "").trimEnd();
    const name = base + suffix;
    if (!used.has(key(name))) return name;
  }
}

export function heatFilePrefix(source: BatchSource, map: string, plate: string, experimentName?: string) {
  const fallback = source.saved
    ? source.id
        .replace(/^NCF · /, "")
        .replace(/ · [^·]+$/, "")
        .replace(/\.ncf$/i, "")
    : "Workspace";
  const name = experimentName?.trim().replace(/\.ncf$/i, "") || fallback;
  return [heatNamePart(name) || "Workspace", heatNamePart(map, true) || "Heat-map", heatNamePart(plate)]
    .filter(Boolean)
    .join("_");
}

// A rectangular selection for pasting one visible statistic into a spreadsheet.
// Use the same row-major values as the rendered plate, including empty wells.
export function heatMatrix(
  grid: ReturnType<typeof mapPlate>,
  series: ReturnType<typeof heatSeries>,
  heading: string,
): Cell[][] {
  const { rows, columns } = grid;
  return [
    [heading, ...Array.from({ length: columns }, (_, i) => i + 1)],
    ...Array.from({ length: rows }, (_, i) => [
      String.fromCharCode(65 + i),
      ...series.values.slice(i * columns, (i + 1) * columns),
    ]),
  ];
}

export function heatRows(
  source: BatchSource,
  plate: string,
  layout: PlateType,
  grid: ReturnType<typeof mapPlate>,
  stats: HeatOptions[],
  data: ReturnType<typeof heatSeries>[],
  title: (c: HeatOptions) => string,
  indices?: number[],
  plots?: ReadonlyMap<BatchFit, string>,
) {
  const prefix = (i: number) => (indices?.[i] ?? i) + 1 + " · ";
  const fitStats = stats.flatMap((c, i) => c.fit ? [i] : []);
  const cycleStats = stats.flatMap((c, i) => c.fit?.mode === "cycle" ? [i] : []);
  const rows: Cell[][] = [
    [
      "source",
      "plate",
      "well",
      "sample_id",
      "sample",
      "status",
      ...stats.flatMap((c, i) => [
        prefix(i) + title(c),
        ...(c.fit ? [prefix(i) + "fit_id", prefix(i) + "fit_status", prefix(i) + "gate_id"] : []),
      ]),
      "layout",
      "rows",
      "columns",
      "outside_samples",
      "tube",
      "tube_count",
      "sample_ids_in_source_order",
      ...stats.flatMap((_, i) =>
        ["scale", "palette", "low", "high", "threshold", "color"].map((n) => prefix(i) + n),
      ),
      ...cycleStats.flatMap((i) => cycleSettingKeys.map((key) => prefix(i) + key)),
      ...fitStats.flatMap((i) => [prefix(i) + "fit_plot", prefix(i) + "metric_status"]),
    ],
  ];
  grid.wells.forEach((w, i) => {
    rows.push([
      source.id,
      plate,
      w.id,
      w.selected?.id ?? null,
      w.selected?.name ?? null,
      w.status,
      ...data.flatMap((s, j) => {
        const m = s.matches[i];
        return [
          s.values[i],
          ...(stats[j].fit ? [m?.record?.id ?? null, m?.status ?? null, m?.record?.gateId ?? null] : []),
        ];
      }),
      layout,
      grid.rows,
      grid.columns,
      grid.outside,
      w.tube,
      w.samples.length,
      JSON.stringify(w.samples.map((t) => t.id)),
      ...data.flatMap((s, j) => {
        const c = stats[j],
          threshold = c.mode === "threshold";
        return [
          c.mode,
          c.palette,
          threshold ? null : s.low,
          threshold ? null : s.high,
          threshold ? s.threshold : null,
          s.paint(s.values[i]).fill,
        ];
      }),
      ...cycleStats.flatMap((j) => {
        const recipe = data[j].matches[i]?.record?.cycle;
        return cycleSettingKeys.map((key) => {
          const value = recipe?.[key];
          return typeof value === "boolean" ? String(value) : value ?? null;
        });
      }),
      ...fitStats.flatMap((j) => {
        const match = data[j].matches[i];
        return [
          match?.record ? plots?.get(match.record) ?? null : null,
          match ? heatMetricStatus(match, data[j].values[i], !!stats[j].formula) : null,
        ];
      }),
    ]);
  });
  return rows;
}

export const heatGateMime = "application/x-flow-heat-gate";
export const workspaceGateMime = "application/x-flow-heat-source";
export const heatGateTypes = [heatGateMime, workspaceGateMime, itemMime, "application/x-flow-gate"];

type GateRef = { id: string; name: string; available?: boolean };

// The workspace and immutable NCF snapshot have distinct gate ID spaces.
// Resolve the exact owner and unique gate name before selecting the statistic.
// A renamed, newly created or copied gate cannot silently select an NCF value.
export function workspaceHeatGate(source: BatchSource, sampleId: string, gate: GateRef) {
  if (!sampleId || !gate.id || !gate.name || gate.available === false) return;
  const owners = source.samples.filter((s) =>
    source.saved ? gate.id.startsWith("ncf-" + s.id + "-g") : s.id === sampleId,
  );
  if (owners.length !== 1) return;
  const owner = owners[0];
  const matches = owner.populations.filter((p) =>
    source.saved ? "ncf-" + owner.id + "-g" + p.id === gate.id : p.id === gate.id,
  );
  return matches.length === 1 && matches[0] === uniquePopulation(owner, gate.name) ? gate.name : undefined;
}

// Keep gate names and sample IDs out of the transfer. The copy-only marker
// coexists with the tree's report drag or Gate Manager's link-to-plot drag.
let activeGate: { token: string; sampleId: string; gate: GateRef } | undefined;
export function startHeatGateDrag(transfer: Pick<DataTransfer, "setData">, sampleId: string, gate: GateRef) {
  const token = crypto.getRandomValues(new Uint32Array(4)).join("-");
  transfer.setData(workspaceGateMime, token);
  activeGate = { token, sampleId, gate: { id: gate.id, name: gate.name, available: gate.available } };
}
/** Native gate drags carry only a same-window token. Recheck the exact
 * gate ID, name and owning sample at drop, even across project changes. */
export function droppedWorkspaceGate(transfer: Pick<DataTransfer, "getData">, owner: { id: string; gates: GateRef[] }) {
  const token = transfer.getData(workspaceGateMime);
  if (!token || !activeGate || token !== activeGate.token || owner.id !== activeGate.sampleId) return;
  const { gate } = activeGate;
  return owner.gates.find(g => g.id === gate.id && g.name === gate.name &&
    g.available !== false && gate.available !== false)?.id;
}
export function endHeatGateDrag() {
  activeGate = undefined;
}


// Resolve the gate against the current source. External data never supplies
// measurements, a formula or the name of an unknown gate.
export function droppedHeatGate(source: BatchSource, get: (mime: string) => string) {
  const token = get(workspaceGateMime);
  if (token) {
    if (token !== activeGate?.token) return;
    return workspaceHeatGate(source, activeGate.sampleId, activeGate.gate);
  }
  const gates = gateNames(source.samples);
  const named = get(heatGateMime);
  if (named) return gates.includes(named) ? named : undefined;
  const item = readDrop(
    get,
    source,
    gates.map((gate) => ({ id: "gate:" + gate, name: gate, section: "", gate })),
  );
  return item && "gate" in item ? item.gate : undefined;
}

export function heatCountChange(stats: HeatOptions[], target: number, gate: string, append: boolean) {
  const add = append || !stats.length;
  if (!gate || (add ? stats.length >= 4 : !stats[target])) return;
  const index = add ? stats.length : target;
  const count: HeatOptions = {
    ...defaults,
    metric: "count",
    gate,
    palette: add ? (Object.keys(palettes) as HeatOptions["palette"][])[index] : stats[index].palette,
  };
  const next = [...stats];
  next[index] = count;
  return { stats: next, index };
}

// A plate change affects only this heat map. Offer it only when every
// omitted sample can be placed, including all tubes in shared wells.
export function heatOutsideLayout(
  samples: readonly Pick<BatchSample, "plate" | "well">[],
  plate: string,
  layout: PlateType,
) {
  const [rows, columns] = dimensions(layout);
  let needRows: number = rows, needColumns: number = columns, unknown = 0;
  const outside = new Set<string>();
  for (const sample of samples) {
    if (sample.plate !== plate) continue;
    const id = sample.well;
    if (!/^[A-P]([1-9]|1[0-9]|2[0-4])$/.test(id)) {
      unknown++;
      continue;
    }
    const r = id.charCodeAt(0) - 64, c = Number(id.slice(1));
    if (r <= rows && c <= columns) continue;
    outside.add(id);
    needRows = Math.max(needRows, r);
    needColumns = Math.max(needColumns, c);
  }
  const fit = !unknown && outside.size > 0 ? plateTypes.find(t => {
    const [r, c] = dimensions(t);
    return typeof t === "number" && r >= needRows && c >= needColumns;
  }) : undefined;
  return { wells: Array.from(outside), fit };
}
