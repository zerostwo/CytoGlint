import type { ReportItem, ReportLayout } from "./report-layout";
import type { PlotState, Sample, Workspace } from "./types";
import { reportView } from "./report-batch.ts";

// Live layouts, clipboard, and undo history must track the same objects through
// renames, changes of channel and reordering. These keys never enter templates.
export const reportPlotKey = (sampleId: string, plotId: string) => JSON.stringify([sampleId, plotId]);

export const reportGateKey = (sampleId: string, id: string, parentId: string | null) =>
  JSON.stringify([sampleId, id, parentId]);

export function reportPlotLinks(sample: Sample) {
  const names = new Map<string, number>();
  const fields = sample.plots.map((plot) => {
    const channel = (axis: "x" | "y") => {
      const c = sample.channels[plot.settings[axis]];
      return c ? [c.name, c.label] : null;
    };
    const signature = JSON.stringify([
      plot.kind,
      plot.name,
      channel("x"),
      plot.kind === "histogram" ? null : channel("y"),
      sample.gates.find((g) => g.id === plot.population_gate_id)?.name ?? null,
    ]);
    names.set(signature, (names.get(signature) ?? 0) + 1);
    return { plot, signature };
  });
  return fields.map(({ plot, signature }) => ({
    key: reportPlotKey(sample.id, plot.id),
    // Preserve the portable v1 form when it names a unique plot. Ambiguous
    // templates must never select the next visible duplicate by ordinal.
    portable: signature + (names.get(signature) === 1 ? "#0" : "#plot=" + plot.id),
  }));
}

export function bindReport(
  layout: ReportLayout,
  sample: Sample,
  direction: "import" | "export",
): ReportLayout {
  const links = new Map(
    reportPlotLinks(sample).map(({ key, portable }) =>
      direction === "import" ? [portable, key] : [key, portable],
    ),
  );
  const gateLinks = new Map(
    sample.gates.map((g) => {
      const key = reportGateKey(sample.id, g.id, g.parent_id);
      const portable = JSON.stringify([g.id, g.name, g.parent_id]);
      return direction === "import" ? [portable, key] : [key, portable];
    }),
  );
  const mapItem = (r: ReportItem) => {
    if (r.kind === "gates" && r.gateRows)
      return { ...r, gateRows: r.gateRows.map((key, i) => gateLinks.get(key) ?? "@unavailable:" + i) };
    if (r.kind !== "plot" && r.kind !== "plotStats") return r;
    return { ...r, text: links.get(r.text) ?? "" };
  };
  return { ...layout, pages: layout.pages.map((page) => page.map(mapItem)) };
}

// The same source can be placed several times. A live editor must still
// belong to its original item, including after a source update or a reflow.
export function sameReportPlot(
  item: ReportItem | undefined,
  live: { itemId: string; sampleId: string; plotId: string },
) {
  return item?.kind === "plot" && item.id === live.itemId &&
    (item.ownerId === undefined || item.ownerId === live.sampleId) &&
    item.text === reportPlotKey(live.sampleId, live.plotId);
}

export function reportEditTarget(
  sample: Sample,
  plot: PlotState,
  sourceSampleId: string,
  activeSampleId: string | null,
  scopedOwnerId?: string,
) {
  // Single-tube documents remain restricted to the active tube. Multi-tube
  // documents carry an explicit owner on every plot and statistics box.
  return sample.id === (scopedOwnerId ?? activeSampleId) &&
    sample.id === sourceSampleId &&
    plot.visible &&
    plot.kind !== "spectrum" &&
    sample.plots.some((p) => p.id === plot.id)
    ? plot.id
    : undefined;
}

// activate_plot resolves a global plot ID. Check both identities against
// the complete workspace before issuing that command from a filtered report.
export function scopeEditTarget(
  w: Workspace,
  members: ReadonlySet<string>,
  sampleId: string,
  plotId: string,
) {
  if (!sampleId || !plotId || !members.has(sampleId)) return;
  const owners = w.samples.filter((s) => s.id === sampleId);
  if (owners.length !== 1) return;
  const sample = owners[0];
  const plots = sample.plots.filter((p) => p.id === plotId);
  if (plots.length !== 1 || w.samples.some((s) => s !== sample && s.plots.some((p) => p.id === plotId)))
    return;
  const plot = plots[0];
  if (!reportView(w, sample, plot)) return;
  return { sampleId, plotId, sample, plot };
}

export function pasteOffset(
  rows: ReportItem[],
  at: { x: number; y: number } | undefined,
  size: { w: number; h: number },
) {
  const minX = Math.min(...rows.map((i) => i.x)),
    minY = Math.min(...rows.map((i) => i.y));
  const right = Math.max(...rows.map((i) => i.x + i.w)),
    bottom = Math.max(...rows.map((i) => i.y + i.h));
  return {
    x: Math.max(12 - minX, Math.min(at ? at.x - minX : 12, size.w - 12 - right)),
    y: Math.max(46 - minY, Math.min(at ? at.y - minY : 12, size.h - 46 - bottom)),
  };
}
