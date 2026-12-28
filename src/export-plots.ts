import { safePart } from "./event-export.ts";
import { imageExtension, type ImageFormat } from "./image-formats.ts";
import type { PlotState, PlotView, Sample, Workspace } from "./types";

export type PlotRef = { sampleId: string; plotId: string };
export type PlotExportScope = { ids: string[]; items?: PlotRef[] };
export type PlotOutput = ImageFormat | "svg";
export type PlotEntry = {
  key: string;
  sample: Sample;
  plot: PlotState;
  report: boolean;
  folder: string[];
};
export const keyOf = ({ sampleId, plotId }: PlotRef) =>
  JSON.stringify([sampleId, plotId]);

// A report or tree selection is a closed set of (sample, plot) pairs. Never
// substitute the active sample, a same-named plot, or an adjacent member.
export function exportEntries(
  w: Workspace,
  scope: PlotExportScope,
  reports: Map<string, Set<string>>,
): PlotEntry[] {
  const ids = new Set(scope.ids),
    requested = scope.items && new Set(scope.items.map(keyOf));
  if (!ids.size || ids.size !== scope.ids.length)
    throw Error("Invalid selection");
  const nodes = new Map(w.experiment_hierarchy?.nodes.map((n) => [n.id, n]));
  const specimens = new Map<string, string>();
  for (const n of nodes.values())
    if (n.kind === "specimen")
      for (const id of n.sample_ids) specimens.set(id, n.id);
  const rows: PlotEntry[] = [];
  const seen = new Set<string>();
  for (const sample of w.samples) {
    if (!ids.delete(sample.id)) continue;
    const folder: string[] = [],
      parents = new Set<string>();
    for (let id = specimens.get(sample.id); id && !parents.has(id);) {
      parents.add(id);
      const n = nodes.get(id);
      if (!n) break;
      folder.unshift(n.name);
      id = n.parent_id ?? undefined;
    }
    for (const plot of [...sample.plots].sort((a, b) => a.order - b.order)) {
      const key = keyOf({ sampleId: sample.id, plotId: plot.id });
      if (seen.has(key)) throw Error("Ambiguous plot");
      seen.add(key);
      if (requested && !requested.delete(key)) continue;
      rows.push({
        sample,
        plot,
        key,
        folder,
        report: reports.get(sample.id)?.has(plot.id) ?? false,
      });
    }
  }
  if (ids.size || requested?.size) throw Error("Stale plot selection");
  return rows;
}

export function verifiedPlot(entry: PlotEntry, view: PlotView): PlotView {
  if (
    view?.id !== entry.plot.id ||
    view.sample_id !== entry.sample.id ||
    !view.data ||
    view.data.available === false ||
    (view.data.plot_id != null && view.data.plot_id !== entry.plot.id) ||
    (view.data.sample_id != null && view.data.sample_id !== entry.sample.id) ||
    !Array.isArray(view.gates) ||
    view.gates.some(
      (g) => g.owner_plot_id != null && g.owner_plot_id !== entry.plot.id,
    ) ||
    (entry.plot.kind === "spectrum"
      ? !view.data.spectrum
      : !Array.isArray(view.data.bounds) ||
        view.data.bounds.length !== 4 ||
        !view.data.bounds.every(Number.isFinite))
  )
    throw Error("Invalid plot source");
  return view;
}

// NCF display names can already end with the well and acquisition number.
export function imageSampleName(sample: Sample) {
  const name = sample.name;
  const well = sample.location?.well;
  const match = /^(.+) · ([A-Z]+[0-9]+) · SD ([0-9]+)$/.exec(name);
  return match && match[2] === well ? match[1] + " · SD " + match[3] : name;
}

export function imagePaths(
  rows: PlotEntry[],
  format: PlotOutput,
  folders: boolean,
  well: boolean,
) {
  const ext = format === "svg" ? "svg" : imageExtension(format);
  const names = new Set<string>(),
    dirs = new Set<string>(),
    assigned = new Map<string, string>();
  return rows.map(({ sample, plot, folder }) => {
    const sampleName = safePart(
      [well && sample.location?.well, imageSampleName(sample)]
        .filter(Boolean)
        .join("_"),
      72,
    );
    const filename = sampleName + "_" + safePart(plot.name || plot.id, 72);
    let prefix = assigned.get(sample.id) ?? "";
    if (folders && rows.length > 1 && !prefix) {
      const path = [...folder.map((n) => safePart(n, 45)), sampleName].join(
        "/",
      );
      const base =
        new TextEncoder().encode(path).length <= 450 ? path : sampleName;
      prefix = base + "/";
      for (let n = 2; dirs.has(prefix.toUpperCase()); n++)
        prefix = base + " (" + n + ")/";
      dirs.add(prefix.toUpperCase());
      assigned.set(sample.id, prefix);
    }
    let path = prefix + filename + "." + ext;
    for (let n = 2; names.has(path.toUpperCase()); n++)
      path = prefix + filename + " (" + n + ")." + ext;
    names.add(path.toUpperCase());
    return path;
  });
}
