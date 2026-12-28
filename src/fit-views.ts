import type { CreatePlotInput, PlotState, Sample, Workspace } from "./types";
import type { FitInput, StoredFit } from "./fit-record";
import { isLog, reviewable, type Display } from "./fit-panel.ts";

export type FitPlacement = "create" | "convert" | "update";
export type FitBinding = { sample: string; plot: string; link: string; display: Display };
export type FitView = FitBinding & { record: StoredFit };
export type ViewIndex = ReadonlyMap<string, FitView>;
export const viewKey = (sample: string, plot: string) => JSON.stringify([sample, plot]);
export function fitLabel(input: Pick<FitInput, "kind">, zh: boolean) {
  return input.kind === "proliferation" ? (zh ? "细胞增殖" : "Proliferation") : (zh ? "细胞周期" : "Cell cycle");
}
export function hasFit(view: FitView) {
  const { status, result } = view.record;
  return status === "ok" && !!result && reviewable(result);
}
export function fitHost(sample: Sample, input: FitInput): CreatePlotInput {
  const x = input.channel;
  let n = sample.plots.length + 1;
  while (sample.plots.some((p) => p.name === "Plot " + n)) n++;
  return {
    name: "Plot " + n, sample_id: sample.id, population_gate_id: input.gate_id,
    kind: "histogram", axis_initialization: "explicit",
    settings: {
      x, y: x === 0 && sample.channels.length > 1 ? 1 : 0,
      x_transform: { type: isLog(input) ? "log10" : "linear" }, y_transform: { type: "linear" },
      max_points: sample.plots.find((p) => p.id === sample.active_plot_id)?.settings.max_points ?? 20000,
    },
  };
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function readDisplay(raw: unknown): Display | undefined {
  if (!object(raw) || !object(raw.colors)) return;
  const { sum, components, fill, stats } = raw;
  if (typeof sum !== "boolean" || typeof components !== "boolean" || typeof fill !== "boolean" || typeof stats !== "boolean") return;
  const colors: Record<string, string> = {};
  for (const [key, val] of Object.entries(raw.colors)) {
    if (!/^(observed|total|g1|s|sync_s|g2|gen([0-9]|1[0-5]))$/.test(key) || typeof val !== "string" || !/^#[a-f0-9]{6}$/i.test(val)) return;
    colors[key] = val;
  }
  return { sum, components, fill, stats, colors };
}

// Only stable IDs and view preferences travel with the project. Restored fits
// are validated and recomputed separately; raw responses are never trusted.
export function readFitViews(raw: unknown, workspace: Workspace, records: readonly StoredFit[]) {
  const rows: FitBinding[] = [];
  if (raw === undefined) return { rows, skipped: 0 };
  if (!object(raw) || raw.version !== 1 || !Array.isArray(raw.rows) || raw.rows.length > 1024)
    return { rows, skipped: 1 };
  const hosts = new Set(workspace.samples.flatMap((s) => s.plots.filter(p => p.kind !== "spectrum").map(p => viewKey(s.id, p.id))));
  const links = new Map(records.map(r => [r.linkId, r.input.sample_id]));
  const counts = new Map<string, number>();
  for (const r of raw.rows) {
    if (!object(r) || typeof r.sample !== "string" || typeof r.plot !== "string") continue;
    const k = viewKey(r.sample, r.plot);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  for (const r of raw.rows) {
    if (!object(r)) continue;
    const { sample, plot, link } = r;
    if (typeof sample !== "string" || typeof plot !== "string" || typeof link !== "string" ||
        !/^[a-f0-9]{32}$/.test(link) || links.get(link) !== sample) continue;
    const key = viewKey(sample, plot), display = readDisplay(r.display);
    if (display && counts.get(key) === 1 && hosts.has(key)) rows.push({ sample, plot, link, display });
  }
  return { rows, skipped: raw.rows.length - rows.length };
}

export function resolveFitViews(rows: readonly FitBinding[], w: Workspace | null | undefined, records: readonly StoredFit[]) {
  const views = new Map<string, FitView>();
  if (!w || !rows.length) return views;
  const samples = new Map(w.samples.map(s => [s.id, s]));
  const fits = new Map(records.map(r => [r.linkId, r]));
  for (const r of rows) {
    const record = fits.get(r.link);
    const plot = samples.get(r.sample)?.plots.find(p => p.id === r.plot);
    if (plot && plot.kind !== "spectrum" && record && record.input.sample_id === r.sample)
      views.set(viewKey(r.sample, r.plot), { ...r, record });
  }
  return views;
}
export function archiveFitViews(views: ViewIndex) {
  if (views.size) return {
    version: 1,
    rows: Array.from(views.values(), ({ sample, plot, link, display }) => ({ sample, plot, link, display })),
  };
}

// Only the report reads this projection. The engine's plot, axes, original
// population, gates, overlays and undo history stay attached to the same ID.
export function fitReportWorkspace(w: Workspace, views: ViewIndex, zh: boolean): Workspace {
  if (!views.size) return w;
  const samples = w.samples.map(s => ({
    ...s, plots: s.plots.map((p): PlotState => {
      const v = views.get(viewKey(s.id, p.id));
      if (!v) return p;
      const { input } = v.record;
      return {
        ...p, kind: "histogram", name: p.name + " · " + fitLabel(input, zh),
        settings: fitHost(s, input).settings!, population_gate_id: input.gate_id, selected_gate_id: null,
        axis_ranges: undefined,
      };
    }),
  }));
  const plot_views = w.plot_views.map(view => {
    const v = views.get(viewKey(view.sample_id, view.id));
    if (!v) return view;
    const r = v.record.result;
    if (!r || !hasFit(v)) return { ...view, data: { ...view.data, available: false } };
    return {
      ...view, gates: [], data: {
        plot_id: view.id, sample_id: view.sample_id, available: true, points: [],
        sample_total: view.data.sample_total, total: r.selected_events, population_total: r.selected_events,
        shown: 0, bounds: [r.min, r.max, 0, Math.max(1, ...r.counts)] as [number, number, number, number],
        histogram: { included: r.included, excluded: r.excluded,
          bins: r.counts.map((count, i) => ({ count, x0:r.min+i*r.bin_width, x1:r.min+(i+1)*r.bin_width })) },
      },
    };
  });
  return { ...w, samples, plot_views, plots: samples.find(s => s.id === w.active_id)?.plots ?? w.plots };
}
