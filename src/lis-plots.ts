import { exportEntries, imagePaths, verifiedPlot, type PlotEntry } from "./export-plots.ts";
import { LisSaveError } from "./lis-save.ts";
import { reportView } from "./report-batch.ts";
import { reportPlotKey } from "./report-bindings.ts";
import { reportPlotIds } from "./report-plot-list.ts";
import { sampleOptionId, sampleOptionKey } from "./report-preferences.ts";
import { choosePlots } from "./report-selection.ts";
import { scopeMembers } from "./scope-transfer.ts";
import { fileScope } from "./scope-tree.ts";
import type { ArchivedReports } from "./report-library";
import type { ScopeArchive } from "./scope-book";
import type { ScopeOptions } from "./scope-layout";
import type { Sample, Workspace } from "./types";

export type LisImageFormat = "png" | "jpeg" | "bmp" | "gif" | "tiff";
export type LisPlotStatus = {
  count: number;
  samples: number;
  sources: number;
  previews: number;
  error?: string;
};
type StoredLayout = ArchivedReports["items"][number]["layout"];

function uniqueIndex<T>(items: readonly T[], key: (item: T) => string) {
  const index = new Map(items.map(item => [key(item), item]));
  if (index.size !== items.length) throw Error("Ambiguous report binding");
  return index;
}

// The archives are already validated by the report libraries. Resolve only
// live plot bindings. Pictures, plot statistics, file reports and table
// filters outside the requested samples must not add unrelated images.
export function lisPlotPlan(
  workspace: Workspace,
  session: object,
  sampleIds: readonly string[],
  layouts?: ArchivedReports,
  options?: ScopeArchive,
) {
  const included = new Set(sampleIds);
  const samples = uniqueIndex(workspace.samples, s => s.id);
  if (included.size !== sampleIds.length || sampleIds.some(id => !samples.has(id)))
    throw Error("Invalid sample selection");
  const manualSamples = uniqueIndex(layouts?.items ?? [], r => r.id);
  const manualScopes = uniqueIndex(options?.manual?.items ?? [], r => r.id);
  const rules = uniqueIndex(options?.rules ?? [], r => r.key);
  const covered = new Set<string>();
  const plots = new Map<string, Set<string>>();
  let sources = 0, previews = 0;

  function collect(members: Sample[], scoped: boolean, layout?: StoredLayout, rule?: ScopeOptions) {
    if (!layout && !rule) return;
    const owners = new Set(members.map(s => s.id));
    if (!members.some(s => included.has(s.id))) return;
    for (const id of owners) covered.add(id);
    let used = false;

    function add(key: string, owner?: string) {
      const pair = JSON.parse(key);
      if (!Array.isArray(pair) || pair.length !== 2 ||
          !pair.every(v => typeof v === "string" && v.length) ||
          !owners.has(pair[0]) || (owner !== undefined && owner !== pair[0]) ||
          reportPlotKey(pair[0], pair[1]) !== key)
        throw Error("Wrong plot owner");
      const [id, plot] = pair;
      if (!included.has(id)) return;
      const ids = plots.get(id) ?? new Set<string>();
      ids.add(plot);
      plots.set(id, ids);
      used = true;
    }

    if (layout) {
      // Even an empty manual layout supersedes this report's automatic rules.
      for (const page of layout.pages) for (const item of page) {
        if (item.kind !== "plot") continue;
        if (scoped && !item.ownerId) throw Error("Missing specimen plot owner");
        add(item.text, item.ownerId);
      }
    } else if (rule?.plots) {
      if (rule.selection?.plots) {
        // Keep specific IDs until validation so deleted references are errors.
        for (const key of rule.selection.plots) add(key);
      } else {
        for (const sample of members) {
          if (!included.has(sample.id)) continue;
          const chosen = choosePlots(sample, rule.selection);
          for (const plot of sample.plots) {
            const key = reportPlotKey(sample.id, plot.id);
            if (chosen(key)) add(key, sample.id);
          }
        }
      }
    }
    if (used) sources++;
  }

  for (const id of sampleIds) {
    collect([samples.get(id)!], false, manualSamples.get(id)?.layout, rules.get(sampleOptionKey(id))?.options);
  }
  const scopes = new Set([...manualScopes.keys(), ...rules.keys()]);
  for (const key of scopes) {
    if (key === fileScope || sampleOptionId(key) !== undefined) continue;
    const spec = workspace.experiment_hierarchy?.nodes.find(n => n.kind === "specimen" && n.id === key);
    if (!spec?.sample_ids.some(id => included.has(id))) continue;
    const members = scopeMembers(workspace, key);
    const manual = manualScopes.get(key);
    if (!members.length || (manual && manual.kind !== "specimen")) throw Error("Invalid specimen");
    collect(members, true, manual?.layout, rules.get(key)?.options);
  }

  // Only a session with an actual completed report preview may supply a
  // fallback. An explicit empty/disabled selection must stay empty.
  for (const [id, remembered] of reportPlotIds(session, workspace)) {
    if (included.has(id) && !covered.has(id) && remembered.size) {
      plots.set(id, remembered);
      previews++;
      sources++;
    }
  }
  const items = sampleIds.flatMap(sampleId =>
    Array.from(plots.get(sampleId) ?? [], plotId => ({ sampleId, plotId })),
  );
  const entries = items.length
    ? exportEntries(workspace, { ids: [...plots.keys()], items }, plots)
    : [];
  const ordered = new Map(sampleIds.map((id, i) => [id, i]));
  entries.sort((a, b) => ordered.get(a.sample.id)! - ordered.get(b.sample.id)!);
  const rows = entries.map(entry => {
    const { sample, plot } = entry;
    const view = reportView(workspace, sample, plot);
    if (!view) throw Error("Report plot unavailable");
    return { entry, view: verifiedPlot(entry, view) };
  });
  return { rows, status: { count: rows.length, samples: plots.size, sources, previews } };
}

export type LisPlotFile = { name: string; blob: Blob };
export async function lisImageFiles(
  entries: PlotEntry[],
  format: LisImageFormat,
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
  paint: (index: number) => Promise<Blob>,
  zip = true,
): Promise<LisPlotFile[]> {
  signal.throwIfAborted();
  if (!entries.length || !["png", "jpeg", "bmp", "gif", "tiff"].includes(format)) throw Error("Invalid selection");
  // The CSV needs a separate ZIP entry. Stop as soon as the image bytes
  // alone exceed ZIP32. lisZip checks the final paths, headers and CSV too.
  if (zip && entries.length + 1 >= 65535) throw new LisSaveError("limit");
  let bytes = 0;
  const paths = imagePaths(entries, format, true, true);
  const files: LisPlotFile[] = [];
  progress(0, entries.length);
  for (const [index, name] of paths.entries()) {
    signal.throwIfAborted();
    const blob = await paint(index);
    signal.throwIfAborted();
    if (!blob.size || blob.type !== "image/" + format) throw Error("Invalid image");
    bytes += blob.size;
    if (zip && bytes >= 0xffffffff) throw new LisSaveError("limit");
    files.push({ name, blob });
    progress(files.length, entries.length);
  }
  signal.throwIfAborted();
  return files;
}
