import { reportView } from "./report-batch.ts";
import { reportPlotKey } from "./report-bindings.ts";
import type { ReportLayout } from "./report-layout";
import type { Sample, Workspace } from "./types";

export type ReportPlot = import("./export-plots").PlotRef;
export type ReportPlotExport = (items: ReportPlot[]) => void;
export type ReportOrigin = "quick" | "layout" | "sample";
type Selection = { owner: string; origin: ReportOrigin; ids: string[]; appendedTo?: string };
// No bitmap or event data is retained. A project change replaces the session.
const lists = new WeakMap<object, Map<string, Selection>>();

function identity(s: Sample) {
  return JSON.stringify([
    s.sourceName ?? s.name,
    s.events,
    s.location?.plate,
    s.location?.well,
    (s.source_original_channels ?? s.original_channels).map((c) => [c.name, c.range]),
  ]);
}

// Walk actual bound report items in page order. Text, user pictures, fit charts
// and plot statistics are independent report items, not plot captures.
export function layoutPlots(
  reports: readonly {
    owner: {
      sample: { id: string };
      plots: readonly { key: string; source: { sample: { id: string }; plot: { id: string } } }[];
    };
    doc: Pick<ReportLayout, "pages">;
  }[],
): ReportPlot[] {
  const result: ReportPlot[] = [];
  for (const { owner, doc } of reports) {
    const sampleId = owner.sample.id;
    const captured = new Map(
      owner.plots
        .filter((p) => p.source.sample.id === sampleId && reportPlotKey(sampleId, p.source.plot.id) === p.key)
        .map((p) => [p.key, p.source.plot.id]),
    );
    for (const page of doc.pages)
      for (const item of page) {
        if (item.kind !== "plot") continue;
        const plotId = captured.get(item.text);
        if (plotId) {
          result.push({ sampleId, plotId });
          captured.delete(item.text);
        }
      }
  }
  return result;
}

function owners(workspace: Workspace) {
  const index = new Map<string, Sample | undefined>();
  for (const s of workspace.samples) index.set(s.id, index.has(s.id) ? undefined : s);
  return index;
}

export function currentReportPlots(workspace: Workspace, items: readonly ReportPlot[]) {
  const samples = owners(workspace);
  const seen = new Set<string>();
  return items.filter(({ sampleId, plotId }) => {
    const sample = samples.get(sampleId);
    const key = reportPlotKey(sampleId, plotId);
    if (!sample || seen.has(key)) return false;
    const matches = sample.plots.filter((p) => p.id === plotId);
    if (matches.length !== 1 || !reportView(workspace, sample, matches[0])) return false;
    seen.add(key);
    return true;
  });
}

export function rememberReportPlots(
  session: object,
  workspace: Workspace,
  origin: ReportOrigin,
  ownerIds: string[],
  items: ReportPlot[],
) {
  const samples = owners(workspace);
  const list = lists.get(session) ?? new Map<string, Selection>();
  const grouped = new Map(ownerIds.map((id) => [id, [] as string[]]));
  // An appended auto-layout belongs to this document. Removing the appendix
  // must not leave its plots selected, or replace an independent sample report.
  const primary = origin === "layout" ? ownerIds[0] : undefined;
  if (primary)
    for (const [id, entry] of list) {
      if (entry.appendedTo === primary && !grouped.has(id)) list.delete(id);
    }
  for (const item of currentReportPlots(workspace, items)) grouped.get(item.sampleId)?.push(item.plotId);
  for (const [id, ids] of grouped) {
    const sample = samples.get(id);
    if (!sample) {
      list.delete(id);
      continue;
    }
    const owner = identity(sample);
    const previous = list.get(id);
    // Opening a plot preview must not replace a manually composed report.
    if (previous?.owner === owner && origin === "quick" && previous.origin !== "quick") continue;
    const appendedTo = primary && primary !== id ? primary : undefined;
    if (appendedTo && previous?.owner === owner && !previous.appendedTo) continue;
    // Empty layouts explicitly remove the prior selection, including all plots.
    list.set(id, { owner, origin, ids, appendedTo });
  }
  lists.set(session, list);
}

export function reportPlotIds(session: object, workspace: Workspace): Map<string, Set<string>> {
  const list = lists.get(session);
  const result = new Map<string, Set<string>>();
  if (!list) return result;
  const samples = owners(workspace);
  const refs: ReportPlot[] = [];
  for (const [sampleId, entry] of list) {
    const s = samples.get(sampleId);
    if (!s || identity(s) !== entry.owner) continue;
    for (const plotId of entry.ids) refs.push({ sampleId, plotId });
  }
  for (const { sampleId, plotId } of currentReportPlots(workspace, refs)) {
    const ids = result.get(sampleId) ?? new Set<string>();
    ids.add(plotId);
    result.set(sampleId, ids);
  }
  return result;
}
