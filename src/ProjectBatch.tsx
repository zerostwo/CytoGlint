import { useLayoutEffect, useRef } from "react";
import ReportEditor, { type ReportEditorScope } from "./ReportEditor";
import { reportPageImage } from "./report-copy";
import { scopeMembers } from "./scope-transfer";
import { scopeTitle, type ScopeDoc } from "./scope-book";
import { scopeLayout } from "./scope-layout";
import { sampleOptionKey } from "./report-preferences";
import { automaticReport } from "./report-transfer";
import { choosePlots } from "./report-selection";
import { reportPlotKey } from "./report-bindings";
import { reportView, type ReportOutput, type ReportUnit } from "./report-batch";
import type { PlotStatisticsState } from "./PlotStatistics";
import type { ReportLayout } from "./report-layout";
import { prepareFileTable } from "./FileReportTable";
import { readReportCatalogs, type ReportTablesOptions } from "./ReportTables";
import type { StoredFit } from "./fit-record";
import type { Workspace, Sample } from "./types";
import type { Preview, Page } from "./report-pages";
import type { ReportPlotOptions } from "./report-plot-options";

export type ProjectBook = {
  layout: (id: string) => ReportLayout | undefined;
  read: (key: string) => ScopeDoc;
  layouts?: object;
  options?: object;
  tables: ReportTablesOptions;
  fitRecords: readonly StoredFit[];
  plotStats: PlotStatisticsState;
};
export type ProjectCapture = {
  id: string;
  sample: Sample;
  workspace: Workspace;
  scope?: ReportEditorScope;
  doc: ReportLayout;
  appearance?: ReportPlotOptions;
  book: ProjectBook;
  ready: (root: HTMLElement) => void;
};

export function projectDocument(book: ProjectBook, unit: ReportUnit) {
  const { level, key } = unit.project!;
  if (level !== "sample") return book.read(key);
  return { options: book.read(sampleOptionKey(key)).options, manual: book.layout(key) };
}

// Mount a single document at a time. The regular editor owns the exact page
// geometry, source bindings, fit charts, table computations and overflow checks.
export function ProjectPaper({ capture }: { capture: ProjectCapture }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => capture.ready(root.current!), [capture]);
  return (
    <div className="br-project-paper ff-report" ref={root} inert aria-hidden="true">
      <ReportEditor batchLayout={capture.doc} scope={capture.scope} appearance={capture.appearance}
        workspace={capture.workspace} sample={capture.sample} fitRecords={capture.book.fitRecords}
        tables={capture.book.tables} plotStats={capture.book.plotStats} onBlocked={ignore}
        enabled paused={false} />
    </div>
  );
}

const ignore = () => {};
const yieldPage = () => new Promise<void>(resolve => setTimeout(resolve, 16));
export async function prepareProject(
  workspace: Workspace, plan: ReportOutput[], book: ProjectBook, zh: boolean, signal: AbortSignal,
  mount: (capture: ProjectCapture) => void, progress: (done: number, total: number, name: string) => void,
): Promise<Preview> {
  const msg = (en: string, cn: string) => zh ? cn : en;
  const missing = msg("Missing report source. Check plots, gates and tables.", "报告来源缺失，请检查图、门和统计表。");
  const large = msg("Reduce the selection or page count.", "请减少报告选择或页数。");
  const preview: Preview = { files: [], missing: [], plots: 0, captured: [] };
  const total = plan.reduce((n, file) => n + file.units.length, 0);
  let done = 0, encoded = 0;
  for (const file of plan) {
    const pages: Page[] = [];
    preview.files.push({ filename: file.filename, pages });
    for (const unit of file.units) {
      signal.throwIfAborted();
      const { key, level } = unit.project!;
      const scoped = level !== "sample";
      const fail = (message: string) => Error(unit.name + " · " + message);
      progress(done, total, unit.name);
      await yieldPage();
      signal.throwIfAborted();
      const members = scoped ? scopeMembers(workspace, key) : workspace.samples.filter(s => s.id === key);
      const ids = new Set(members.map(s => s.id));
      if (!ids.size || ids.size !== unit.members.length || unit.members.some(m => !ids.has(m.sample.id)))
        throw fail(missing);
      const w = scoped ? {
        ...workspace, samples: members, plot_views: workspace.plot_views.filter(v => ids.has(v.sample_id)),
      } : workspace;
      const { manual, options } = projectDocument(book, unit);
      let preparedTable;
      // A detached project has no authenticated NCF. Do not silently print
      // a layout that depends on the original file's audit rows.
      if (manual ? manual.pages.some(page=>page.some(i=>i.kind==="audit")) : options.audit) throw fail(missing);
      if (!manual && level==="file" && options.statTable) {
        const catalogs=await readReportCatalogs(w, {...book.tables,snapshot:undefined}, book.fitRecords, msg,
          ()=>!signal.aborted, key);
        signal.throwIfAborted();
        preparedTable=await prepareFileTable({catalogs,l:msg},options.statTable);
        signal.throwIfAborted();
      }
      const automatic = !manual && scoped ? scopeLayout(w, members, level === "file", options, preparedTable) : undefined;
      const doc = manual ?? automatic?.doc ?? automaticReport(members[0], w, options);
      if (doc.pages.length > 200) throw fail(large);
      if (!doc.pages.length || (!manual && doc.pages.every(items => !items.length)))
        throw fail(msg("No report content. Check the selected plots and statistics.", "报告为空，请检查选图和统计设置。"));
      if (automatic?.noAutoMatrix || automatic?.noMatrix || automatic?.noGains || automatic?.noData) throw fail(missing);
      const tiles = Array.from(document.querySelectorAll<HTMLElement>(".plot-tile[data-plot-id]"));
      const plots = new Map<string, {sampleId:string;plotId:string}>();
      for (const s of members) {
        const chosen = choosePlots(s, options.selection);
        for (const p of s.plots) {
          const ref = reportPlotKey(s.id, p.id);
          if (reportView(w, s, p)) plots.set(ref, { sampleId:s.id, plotId:p.id });
          if (!manual && options.plots && chosen(ref) && !plots.has(ref)) throw fail(missing);
        }
        if (!manual && options.matrix) {
          const m = s.compensation_state;
          if (m?.method !== "compensation" || !m.channels.length || m.matrix.length !== m.channels.length ||
              m.matrix.some(row=>row.length !== m.channels.length)) throw fail(missing);
        }
        if (!manual && options.gains) {
          const g = s.native_acquisition?.channel_gains;
          if (g?.status !== "decoded" || !Object.keys(g.value).length) throw fail(missing);
        }
      }
      if (!manual && options.plots && options.selection?.plots?.some(k => !plots.has(k))) throw fail(missing);
      for (const item of doc.pages.flat()) {
        if (item.kind !== "plot" && item.kind !== "plotStats") continue;
        const ref = plots.get(item.text);
        if (!ref || !ids.has(ref.sampleId) || (scoped && ref.sampleId !== item.ownerId)) throw fail(missing);
        const matches = tiles.filter(t => t.dataset.sampleId === ref.sampleId && t.dataset.plotId === ref.plotId);
        if (matches.length !== 1 || matches[0].matches('[data-report-unavailable="true"],[aria-busy="true"]'))
          throw fail(missing);
        if (item.kind === "plot") {
          preview.plots++;
          preview.captured.push(ref);
        }
      }
      const scope = scoped ? {
        key, name: scopeTitle(w, key, zh), initial:doc, readOnly:true, preparedTable, register: () => ignore, save: () => false,
      } : undefined;
      const root = await new Promise<HTMLElement>((resolve, reject) => {
        const cancel = () => reject(signal.reason);
        signal.addEventListener("abort", cancel, {once:true});
        mount({
          id:unit.id, workspace:w, sample:members[0], doc, book, scope,
          appearance: !scoped && doc.appearance !== undefined ? doc.appearance ?? undefined : options.appearance,
          ready: element => {
            signal.removeEventListener("abort", cancel);
            resolve(element);
          },
        });
      });
      await document.fonts.ready;
      signal.throwIfAborted();
      const source = [...root.querySelectorAll<HTMLElement>(".report-paper")];
      if (source.length !== doc.pages.length) throw fail(missing);
      const start = Date.now();
      const check = () => {
        signal.throwIfAborted();
        if (!root.isConnected) throw fail(missing);
        const issues = [...root.querySelectorAll<HTMLElement>("[data-report-blocked]")];
        if (issues.some(el => ["overflow","text"].includes(el.dataset.reportBlocked!)))
          throw fail(msg("Text or table overflow. Adjust the layout.", "文字或表格超出版面，请调整版式。"));
        if (issues.some(el => el.dataset.reportBlocked !== "pending") || (issues.length && Date.now() - start > 120000))
          throw fail(missing);
        return issues.length === 0;
      };
      do { await yieldPage(); } while (!check());
      for (const [i, paper] of source.entries()) {
        try {
          await Promise.all(Array.from(paper.querySelectorAll("img"), img => img.decode()));
          await yieldPage();
          if (!check()) throw fail(missing);
          const image = await reportPageImage(paper, signal);
          signal.throwIfAborted();
          encoded += image.bytes.byteLength;
          pages.push({ ...image, label: unit.name + " · " + (i + 1) + "/" + source.length, units:[unit.id] });
        } catch {
          signal.throwIfAborted();
          throw fail(msg("Cannot render page ", "无法生成第 ") + (i+1) + (zh ? " 页" : ""));
        }
        if (encoded > 128 * 1024 * 1024) throw fail(large);
      }
      progress(++done, total, unit.name);
    }
  }
  return preview;
}
