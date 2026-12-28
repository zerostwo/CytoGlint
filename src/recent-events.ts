import type { PlotData, PlotState, PlotView, Workspace, Sample } from "./types";
export type EventWindow = { count: number } | { percent: number };
export type WindowMode = "all" | "count" | "percent";
export function eligibleWindow(kind: PlotState["kind"]) {
  return kind === "scatter" || kind === "density" || kind === "contour";
}
export function parseWindow(
  mode: WindowMode,
  value: string,
): EventWindow | null | undefined {
  if (mode === "all") return null;
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value.trim())) return;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return;
  if (mode === "count")
    return Number.isSafeInteger(n) && n <= 0xffffffff
      ? { count: n }
      : undefined;
  return n <= 100 ? { percent: n } : undefined;
}
// Only a limit is persisted. Event coordinates and membership always come
// from the current engine and population, including after a gate edit.
export function readEventWindow(raw: unknown): EventWindow | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length !== 1) return;
  if ("count" in raw && typeof raw.count === "number" && Number.isSafeInteger(raw.count)
      && raw.count > 0 && raw.count <= 0xffffffff) return { count: raw.count };
  if ("percent" in raw && typeof raw.percent === "number" && raw.percent > 0 && raw.percent <= 100)
    return { percent: raw.percent };
}

// Numeric inputs are parsed as decimal strings, including below 0.000001.
export function percentInput(percent: number) {
  const [base, exponent] = String(percent).split("e-");
  return exponent ? "0." + "0".repeat(Number(exponent) - 1) + base.replace(".", "") : base;
}

export type WellWindows = Map<string | undefined, Map<string, EventWindow>>;
export function replaceWindows(old: WellWindows, well: string | undefined, limits: Map<string, EventWindow>) {
  const next: WellWindows = well === undefined ? new Map() : new Map(old);
  if (limits.size) next.set(well, limits);
  else next.delete(well);
  return next;
}

export function latestSize(total: number, win: EventWindow) {
  return "count" in win
    ? Math.min(win.count, total)
    : Math.min(total, Math.max(1, Math.ceil((total * win.percent) / 100)));
}
export function validWindow(
  view: PlotView,
  win: EventWindow,
  result: PlotData,
) {
  const total = view.data.population_total ?? view.data.total;
  if (
    result.available === false ||
    result.plot_id !== view.id ||
    result.sample_id !== view.sample_id ||
    result.full_population_total !== total ||
    result.population_total !== latestSize(total, win) ||
    result.total !== view.data.total ||
    !Array.isArray(result.bounds) ||
    result.bounds.length !== 4 ||
    !result.bounds.every(
      (v, i) => Number.isFinite(v) && v === view.data.bounds[i],
    )
  )
    return false;
  if (view.data.contour) return !!result.contour;
  const indices = result.indices;
  return (
    Array.isArray(indices) &&
    indices.length === result.shown &&
    Array.isArray(result.points) &&
    result.points.length === result.shown &&
    result.shown <= result.population_total &&
    indices.every(
      (id, i) =>
        Number.isSafeInteger(id) &&
        id >= 0 &&
        id < result.total &&
        (!i || id > indices[i - 1]),
    )
  );
}


export type WindowTarget = {
  kind: PlotState["kind"];
  plot: string;
  sample: string;
  name: string;
  total: number;
};
export type WindowPreview = {
  id: string; win: EventWindow | null;
  target?: WindowTarget; scope?: "current" | "same" | "all";
};
export type WindowJobs = [string, EventWindow][];

// Focus and maximize change the drawing surface, not which plots are open.
// Minimized plots, inactive samples outside comparison mode and overlays are
// not part of this selection. Jobs are deferred until a target is on screen.
export function windowTargets(
  workspace: Workspace | undefined | null,
  open: PlotView[],
  overlaid?: (s: Sample, p: PlotState) => boolean,
): WindowTarget[] {
  if (!workspace) return [];
  const samples = new Map(workspace.samples.map(s => [s.id,s]));
  const targets: WindowTarget[] = [];
  for (const view of open) {
    const sample = samples.get(view.sample_id);
    const plot = sample?.plots.find(p => p.id === view.id);
    if (!sample || !plot?.visible || !eligibleWindow(plot.kind) ||
        view.data.available === false || overlaid?.(sample, plot)) continue;
    targets.push({
      kind: plot.kind, plot: plot.id, sample: sample.id, name: plot.name,
      total: view.data.population_total ?? view.data.total,
    });
  }
  return targets;
}

export function windowJobs(
  targets: WindowTarget[], visible: PlotView[],
  limits: ReadonlyMap<string, EventWindow>, preview?: WindowPreview,
): WindowJobs {
  const drawn = new Map(visible.map(v => [v.id, v.sample_id]));
  const jobs: WindowJobs = [];
  const projected = preview?.target
    ? updateWindows(limits, targets, preview.target, preview.win, preview.scope ?? "current")
    : limits;
  for (const t of targets) {
    if (drawn.get(t.plot) !== t.sample) continue;
    const win = !preview?.target && preview?.id === t.plot ? preview.win : projected.get(t.plot);
    if (win) jobs.push([t.plot, win]);
  }
  return jobs;
}

export function updateWindows(
  limits: ReadonlyMap<string, EventWindow>, targets: WindowTarget[], target: WindowTarget,
  win: EventWindow | null, scope: "current" | "same" | "all",
) {
  const next = new Map(limits);
  if (!targets.some(t => t.plot === target.plot && t.sample === target.sample && t.kind === target.kind))
    return next;
  for (const t of targets) {
    if (scope === "current" && t.plot !== target.plot) continue;
    if (scope === "same" && t.kind !== target.kind) continue;
    if (win) next.set(t.plot, win);
    else next.delete(t.plot);
  }
  return next;
}
