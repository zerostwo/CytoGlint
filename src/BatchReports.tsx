import {preferences as spacePreferences} from "./space-context.ts";
import { ProjectPaper, prepareProject, projectDocument, type ProjectCapture, type ProjectBook } from "./ProjectBatch";
import ReportPlotExport from "./ReportPlotExport";
import type { ReportPlotExport as ExportPlots } from "./report-plot-list";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FolderOpen, ChevronDown, ChevronLeft, ChevronRight, Printer, RefreshCw, Download, X, ZoomIn, ZoomOut } from "lucide-react";
import { useI18n } from "./i18n";
import type { Workspace } from "./types";
import {
  type BatchRequest,
  type ReportOptions,
  type ReportUnit,
  type ReportLevel,
  levelName,
  reportLevels,
  visualDefaults,
  defaultsKey,
  planReports,
  reportMembers,
  reportBranches,
  distinctReportFiles,
  reportListLabels,
  reportUnits,
  projectUnits,
  reportTimestamp,
} from "./report-batch";
import { prepareReports, type Preview, type Page } from "./report-pages";
import { chooseOutputFolder } from "./export-destination";
import { filePickers } from "./gate-file-output";
import { useExportFolder } from "./ExportFolder";
import { pageURL, downloadDocuments, printDocuments, reportPDF } from "./report-pdf";
import { originalFields, reportPlate } from "./report-fields";
import { annotationFields } from "./annotation-fields";
import type { Snapshot } from "./ncf-data";
import { reportWells, wellName, wellPlan, type WellMerge } from "./ncf-reports";
import { prepareWells } from "./WellReports";
import "./styles/BatchReports.css";

export type { BatchRequest } from "./report-batch";
type Props = { book?: ProjectBook; session?: object; onExportPlots?: ExportPlots; snapshot?: Snapshot; workspace: Workspace; ready: boolean; request: BatchRequest; close: () => void };
type Stage = { done: number; total: number; name: string };
const checkedReports = (units: ReportUnit[], ids: string[]) =>
  new Set(
    units.filter((u) => !ids.length || u.members.some((m) => ids.includes(m.sample.id))).map((u) => u.id),
  );

function ReportBranch({ label, checked, rows, toggle, children }: {
  label?: string; checked: number; rows: ReportUnit[];
  toggle: (rows: ReportUnit[], value: boolean) => void; children: ReactNode;
}) {
  const [open, show] = useState(true);
  if (!label) return <>{children}</>;
  const partial = checked > 0 && checked < rows.length;
  return <div className="br-branch">
    <div className="br-branch-header">
      <input type="checkbox" aria-label={label} checked={checked===rows.length}
        ref={el=>{if(el)el.indeterminate=partial}} onChange={e=>toggle(rows,e.target.checked)}/>
      <button type="button" aria-expanded={open} title={label} onClick={()=>show(!open)}>
        {open ? <ChevronDown size={12}/> : <ChevronRight size={12}/>}
        <span>{label}</span><small>{checked}/{rows.length}</small>
      </button>
    </div>
    {open && children}
  </div>;
}

function Sheet({ page, zoom }: { page: Page; zoom: boolean }) {
  const ref = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const url = pageURL(page);
    ref.current!.src = url;
    return () => URL.revokeObjectURL(url);
  }, [page]);
  return (
    <img ref={ref} data-expanded={zoom} width={page.width / 2} height={page.height / 2} alt={page.label} />
  );
}

function loadDefaults() {
  try {
    return visualDefaults(JSON.parse(spacePreferences.getItem(defaultsKey) ?? "null"));
  } catch {
    return visualDefaults(null);
  }
}
export default function BatchReports({ book, session, onExportPlots, snapshot, workspace, ready, request, close }: Props) {
  const { locale } = useI18n(),
    zh = locale === "zh-CN",
    l = (en: string, cn: string) => (zh ? cn : en);
  const dialog = useRef<HTMLDialogElement>(null),
    work = useRef<AbortController | null>(null);
  const outputFolder = useExportFolder(zh, "reports");
  const canChoose = typeof filePickers().showDirectoryPicker === "function";
  const [directory, destination] = useState<FileSystemDirectoryHandle>();
  const [choosing, browse] = useState(false);
  const [stopping, stoppingNow] = useState(false);
  const writer = useRef<AbortController | null>(null);
  const [saved, mark] = useState(false);
  const [layout, set] = useState<ReportOptions>(() => ({
    ...loadDefaults(),
    level: request.level,
    breaks: request.level === "file" ? "specimen" : "sample",
  }));
  const [date] = useState(() => new Date());
  const stamp = reportTimestamp(date);
  const wells = useMemo(() => reportWells(snapshot),[snapshot]);
  const [originals, fromNCF] = useState(false), source = originals && !!snapshot && !!wells.length;
  // A specimen prefix only labels files. It must not discard a finished
  // preview, reset the current page, or restart a capture already in flight.
  // Original wells retain their explicit prepare/invalidate workflow.
  const [prefix, includePrefix] = useState(layout.prefix);
  const options = useMemo(() => layout.prefix === prefix ? layout : { ...layout, prefix }, [layout, prefix]);
  const pageOptions = source ? options : layout;
  const [chosen, check] = useState(() => new Set(wells.filter(t => t.id===snapshot?.library?.sd).map(t=>t.id)));
  const [issued, start] = useState<object>();
  const wellFiles = useMemo(() => source
    ? distinctReportFiles(wellPlan(snapshot, chosen, pageOptions.merge as WellMerge, pageOptions.prefix, date)) : [],
    [snapshot, chosen, pageOptions, date, source]);
  const wellKey = useMemo(() => ({}), [wellFiles, session, workspace, zh, ready]);
  const wellReports = useMemo(() => wellFiles.flatMap(f => f.wells.map(t => ({id:t.id,name:wellName(t)}))), [wellFiles]);
  const members = useMemo(() => reportMembers(workspace, zh), [workspace, zh]);
  const [preserve, keep] = useState(false);
  const [kind, filter] = useState<ReportLevel | "all">("all");
  const project = preserve && !!book;
  const [capture, mount] = useState<ProjectCapture>();
  const units = useMemo(() => project ? projectUnits(members) : reportUnits(options.level, members),
    [members, options.level, project]);
  const labels = useMemo(() => reportListLabels(units, options.level, zh), [units, options.level, zh]);
  const [selected, choose] = useState(() => checkedReports(units, request.ids));
  const branches = useMemo(()=>reportBranches(units,options.level),[units,options.level]);
  const selectedUnits = useMemo(() => branches.flatMap(b=>b.rows.filter(u=>selected.has(u.id))),
    [branches,selected]);
  const samples = useMemo(
    () => Array.from(new Set(selectedUnits.flatMap((u) => u.members.map((m) => m.sample)))),
    [selectedUnits],
  );
  const names = useMemo(
    () => Array.from(new Set(source ? wells.flatMap(t=>t.plots.map(p=>p.name)) :
      members.flatMap((m) => m.sample.plots.map((p) => p.name)))),
    [members,source,wells],
  );
  const plan = useMemo(() => planReports(selectedUnits, pageOptions, stamp), [pageOptions, selectedUnits, stamp]);
  const namedPlan = useMemo(() => pageOptions === options ? plan : planReports(selectedUnits, options, stamp),
    [pageOptions, options, plan, selectedUnits, stamp]);
  const reports = source ? wellReports : selectedUnits;
  const files = source ? wellFiles : namedPlan;
  const sampleCount = source ? wellReports.length : samples.length;
  const [rendered, view] = useState<{ key:object; data:Preview }>(),
    [stage, progress] = useState<Stage>(),
    [error, tell] = useState("");
  const [refresh, reload] = useState(0),
    [page, turn] = useState(0),
    [zoom, magnify] = useState(false);
  const previewKey = useMemo(() => ({}), [session, ready, workspace, plan, refresh, pageOptions, zh, snapshot,
    source, issued, wellKey, project, project && book.layouts, project && book.options]);
  useLayoutEffect(() => {
    if (!project) return;
    const changed = () => reload(n => n+1);
    window.addEventListener("flowforge-batch-views", changed);
    window.addEventListener("storage", changed);
    return () => {
      window.removeEventListener("flowforge-batch-views", changed);
      window.removeEventListener("storage", changed);
    };
  }, [project]);
  const preview = useMemo(() => {
    if (rendered?.key !== previewKey) return;
    const data = rendered.data;
    if (plan === namedPlan) return data;
    // The prefix does not affect unit membership, page order or file count.
    if (data.files.length !== namedPlan.length) return;
    return { ...data, files: data.files.map((file, i) => ({ ...file, filename: namedPlan[i].filename })) };
  }, [rendered, previewKey, plan, namedPlan]);
  const [term, search] = useState(""),
    [printing, print] = useState(false);
  const [picking, pick] = useState(false);
  const fields = useMemo(() => source ? originalFields : [...annotationFields(workspace.samples), ...originalFields], [source, workspace]);
  const selectedFields = new Set(options.sampleFields);
  const pages = useMemo(
    () => preview?.files.flatMap((file) => file.pages.map((page) => ({ file, page }))) ?? [],
    [preview],
  );
  const current = pages[page];
  const active = reports.findIndex((u) => current?.page.units.includes(u.id));
  const query = term.trim().toLowerCase();
  const filteredWells = wells.filter(t=>!query || [wellName(t),t.group,t.spec.plate]
    .some(v=>v?.toLowerCase().includes(query)));
  const selectWells = (ids: string[], enabled: boolean) => check(prev=>{
    const next = new Set(prev);
    for (const id of ids) if (enabled) next.add(id); else next.delete(id);
    return next;
  });
  const filtered = units.filter(u => !project || kind === "all" || u.project?.level === kind).filter(
    (u) =>
      !query ||
      labels.get(u.id)?.toLowerCase().includes(query) ||
      u.members.some((m) =>
        [m.sample.name, m.sample.id, reportPlate(m.sample), m.sample.location?.well, m.groupPath, m.specimen?.name]
          .some((v) => v?.toLowerCase().includes(query)),
      ),
  );
  const matching = new Set(filtered);
  const visibleBranches = branches.map(branch => ({
    ...branch, rows:branch.rows.filter(u=>matching.has(u))
  })).filter(branch=>branch.rows.length);
  const hiddenSelected = source
    ? chosen.size-filteredWells.filter(t=>chosen.has(t.id)).length
    : selectedUnits.length-filtered.filter(u=>selected.has(u.id)).length;
  const update = (patch: Partial<ReportOptions>) => {
    mark(false);
    if (patch.prefix !== undefined) includePrefix(patch.prefix);
    const { prefix: _, ...fields } = patch;
    if (Object.keys(fields).length) set((o) => ({ ...o, ...fields }));
  };
  const save = () => {
    try {
      spacePreferences.setItem(defaultsKey, JSON.stringify(visualDefaults(options)));
      mark(true);
    } catch {
      tell(l("Cannot save preferences", "无法保存设置"));
    }
  };
  const switchMode = (next: boolean) => {
    const ids = samples.map(s=>s.id);
    const level = options.level;
    const target = next ? projectUnits(members) : reportUnits(level, members);
    const same = next ? target.filter(u=>u.project?.level === (level === "group" ? "sample" : level)) : target;
    choose(ids.length ? checkedReports(same, ids) : new Set());
    keep(next);
    filter("all");
    search("");
    update({merge:"sample"});
  };
  const switchLevel = (level: ReportLevel) => {
    const ids = samples.map((s) => s.id);
    choose(ids.length ? checkedReports(reportUnits(level, members), ids) : new Set());
    update({ level, merge: "sample", breaks: level === "file" ? "specimen" : "sample" });
    search("");
  };
  const toggle = (rows: ReportUnit[], state: boolean) => {
    const next = new Set(selected);
    for (const u of rows)
      if (state) next.add(u.id);
      else next.delete(u.id);
    choose(next);
  };
  const jump = (id: string) => {
    const index = pages.findIndex((item) => item.page.units.includes(id));
    if (index >= 0) turn(index);
  };
  async function chooseDirectory() {
    if (choosing || writer.current) return;
    browse(true);
    tell("");
    try {
      const selected = await chooseOutputFolder("reports");
      if (dialog.current?.open) destination(selected);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError"))
        tell(l("Choose another folder.", "请更换输出文件夹。"));
    } finally {
      browse(false);
    }
  }
  const stop = () => {
    // Keep the dialog and preview alive until the writer has accounted for
    // each closed PDF. A pending or aborted file must not count as verified.
    if (writer.current) {
      stoppingNow(true);
      writer.current.abort();
      return;
    }
    mount(undefined);
    work.current?.abort();
    work.current = null;
    progress(undefined);
    print(false);
    view(undefined);
    turn(0);
    tell(l("Cancelled", "已取消"));
  };
  const exit = () => {
    if (writer.current) return stop();
    work.current?.abort();
    close();
  };
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  useLayoutEffect(() => {
    mount(undefined);
    view(undefined);
    turn(0);
    tell("");
    progress(undefined);
    if (!writer.current) print(false);
    if (!ready || !files.length || (source && issued !== wellKey)) return;
    const job = new AbortController();
    work.current = job;
    const onHide = () => { if (work.current === job) stop(); };
    if (source) window.addEventListener("pagehide", onHide);
    progress({ done: 0, total: project ? selectedUnits.length : sampleCount, name: l("Preparing", "准备中") });
    const timer = setTimeout(() => {
      if (job.signal.aborted) return;
      const report = (done: number, total: number, name: string) => {
        if (!job.signal.aborted) progress({ done, total, name });
      };
      const prepare = source
        ? prepareWells(snapshot,wellFiles,pageOptions,zh,job.signal,report)
        : project
        ? prepareProject(workspace,plan,book,zh,job.signal,mount,report)
        : prepareReports(workspace,plan,pageOptions,zh,job.signal,report,snapshot);
      prepare
        .then((data) => {
          if (!job.signal.aborted) view({ key:previewKey, data });
        })
        .catch((e) => {
          if (!job.signal.aborted)
            tell(e instanceof Error ? e.message : l("Preview unavailable", "预览失败"));
        })
        .finally(() => {
          if (!job.signal.aborted) { mount(undefined); progress(undefined); }
        });
    }, 230);
    return () => {
      window.removeEventListener("pagehide", onHide);
      clearTimeout(timer);
      job.abort();
    };
  }, [previewKey]);
  async function output(action: "print" | "download" | "one" | "folder") {
    if (!preview || !current || !ready || !work.current || writer.current || choosing) return;
    const owner = work.current;
    const job = writer.current = new AbortController();
    const signal = job.signal;
    const invalidate = () => job.abort();
    owner.signal.addEventListener("abort", invalidate, {once:true});
    print(true);
    tell("");
    try {
      if (action === "folder") {
        await outputFolder.save(preview.files.map(f=>f.filename), signal, async write=>{
          for (const [index, file] of preview.files.entries()) {
            signal.throwIfAborted();
            progress({done:index, total:preview.files.length, name:file.filename});
            await write(new Blob([reportPDF(file.pages)], {type:"application/pdf"}));
          }
        }, directory);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
      signal.throwIfAborted();
      if (action === "print") await printDocuments(preview.files, signal,
        (done,total,name)=>progress({done,total,name}));
      else
        await downloadDocuments(
          action === "one" ? [current.file] : preview.files,
          stamp,
          signal,
          (done, total, name) => progress({ done, total, name }),
        );
    } catch {
      if (!signal.aborted)
        tell(l("Output failed. Try a smaller selection.", "输出失败，请减少单次选择的报告数。"));
    } finally {
      owner.signal.removeEventListener("abort", invalidate);
      if (writer.current === job) {
        writer.current = null;
        stoppingNow(false);
        print(false);
        if (!owner.signal.aborted) {
          progress(undefined);
          if(signal.aborted)tell(l("Cancelled","已取消"));
        }
      }
    }
  }
  const bool = (
    key: "plots" | "plotStats" | "gates" | "matrix" | "autoMatrix" | "gains" | "acquisition" | "landscape" | "prefix",
    name: string,
    disabled = false,
  ) => (
    <label>
      <input
        type="checkbox"
        name={key}
        disabled={disabled}
        checked={options[key]}
        onChange={(e) => update({ [key]: e.target.checked })}
      />
      {name}
    </label>
  );
  const title = l("Batch print reports", "批量打印报告"),
    complete = !!preview && ready && !!current && !printing && !choosing;
  const status = !ready
    ? l("Waiting for plots…", "正在等待图形更新…")
    : !sampleCount
      ? l("Select reports", "请选择报告")
      : error;
  const locked = choosing || printing || (source && !!stage);
  const refreshPages = () => { if (source) start(wellKey); reload(n=>n+1); };
  const merges: ReportLevel[] = source ? ["group","file"] : reportLevels.slice(project ? 1 : reportLevels.indexOf(options.level) + 1);
  return createPortal(
    <dialog
      ref={dialog}
      className="batch-reports"
      aria-label={title}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") {
          e.preventDefault();
          if (complete) void output("print");
        }
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (stage || printing) stop();
        else exit();
      }}
    >
      <header>
        <strong>{title}</strong>
        {book ? <select className="br-mode" aria-label={l("Report layout", "报告版式")}
          disabled={printing || choosing} value={project ? "project" : "auto"}
          onChange={e=>switchMode(e.target.value === "project")}>
          <option value="auto">{l("Automatic layout", "自动编排")}</option>
          <option value="project">{l("Use project layouts", "沿用项目版式")}</option>
        </select> : wells.length ? <select className="br-mode" aria-label={l("Report source","报告来源")}
          value={source ? "ncf":"loaded"} disabled={locked}
          onChange={e=>{
            if (options.level !== "sample") switchLevel("sample");
            fromNCF(e.target.value==="ncf");
            start(undefined);
            search("");
            pick(false);
            update({level:"sample",merge:"sample",sampleFields:[],plotNames:null,breaks:"sample"});
          }}>
          <option value="loaded">{l("Loaded analysis","当前分析")}</option>
          <option value="ncf">{l("NCF original wells","NCF 原始孔")}</option>
        </select> : <span>{l("Automatic layout · Loaded samples", "自动编排 · 已载入样本")}</span>}
        <button aria-label={printing?l("Cancel output","取消输出"):l("Close", "关闭")}
          disabled={stopping||choosing} onClick={exit}>
          <X size={15} />
        </button>
      </header>
      <section className="batch-reports-main">
        <aside>
          <fieldset disabled={locked}>
            <legend>
              {l("Reports", "报告")} · {reports.length}/{source?wells.length:units.length}
            </legend>
            {source ? <small className="br-origin" title={snapshot.name+" · SHA-256 "+snapshot.sha}>
              <b>{snapshot.name}</b>{l("Recalculate originals · Excludes edits and saved versions","从原始数据重算 · 不含编辑及保存版本")}
            </small> : <div className="br-level">
              {project ? (["all","sample","specimen","file"] as const).map(k=>
                <button key={k} data-filter={k} aria-pressed={kind===k} onClick={()=>filter(k)}>
                  {k==="all" ? l("All types","全部类型") : levelName(k,zh)}
                </button>) : reportLevels.map((k) => (
                <button
                  key={k}
                  data-report-level={k}
                  aria-pressed={options.level === k}
                  onClick={() => switchLevel(k)}
                >
                  {levelName(k, zh)}
                </button>
              ))}
            </div>}
            <div className="br-search">
              <input
                type="search"
                value={term}
                onChange={(e) => search(e.target.value)}
                placeholder={l("Find report", "查找报告")}
                aria-label={l("Find report", "查找报告")}
              />
              <button onClick={() => source?selectWells(filteredWells.map(t=>t.id),true):toggle(filtered, true)}>{l("All", "全选")}</button>
              <button onClick={() => source?selectWells(filteredWells.map(t=>t.id),false):toggle(filtered, false)}>{l("None", "全不选")}</button>
            </div>
            {hiddenSelected>0 && <small className="br-hidden" role="status">
              {l("Selected outside filter","筛选外已选")} · {hiddenSelected}
            </small>}
            <div className="br-list">
              {source ? filteredWells.map(t=><div className="br-row" key={t.id} data-sd={t.id}
                data-current={current?.page.units.includes(t.id)}>
                <input type="checkbox" aria-label={wellName(t)} checked={chosen.has(t.id)}
                  onChange={e=>selectWells([t.id],e.target.checked)}/>
                <button title={[wellName(t),t.group,t.spec.plate].filter(Boolean).join(" · ")}
                  onClick={()=>current&&chosen.has(t.id)?jump(t.id):selectWells([t.id],!chosen.has(t.id))}>
                  <b>{t.well} · {t.name}</b>
                  <small>{[t.group,"SD "+t.id,t.events.toLocaleString()].filter(Boolean).join(" · ")}</small>
                </button>
                <button className="br-only" onClick={()=>check(new Set([t.id]))}>{l("Only","仅此项")}</button>
              </div>) : visibleBranches.map(branch=>
                <ReportBranch key={JSON.stringify([branch.id,query,kind])} label={branch.label} rows={branch.rows} toggle={toggle}
                  checked={branch.rows.filter(u=>selected.has(u.id)).length}>
                {branch.rows.map((u) => {
                const m = u.members[0];
                const level = u.project?.level ?? options.level;
                const mode = project && projectDocument(book,u).manual ? l("Manual","手动") : l("Auto","自动");
                const note =
                  level === "sample"
                    ? [!branch.label && m.groupPath, !branch.label && m.specimen?.name, reportPlate(m.sample), m.sample.location?.well, m.sample.id]
                        .filter(Boolean)
                        .join(" · ")
                    : [
                        level === "specimen" && m.groupPath,
                        u.members.length + l(u.members.length === 1 ? " sample" : " samples", " 个样本"),
                      ]
                        .filter(Boolean)
                        .join(" · ");
                const desc = project ? [levelName(level,zh), mode, note].join(" · ") : note;
                return (
                  <div key={u.id} data-source={u.project?.level} data-current={current?.page.units.includes(u.id)} className="br-row">
                    <input
                      type="checkbox"
                      checked={selected.has(u.id)}
                      aria-label={labels.get(u.id)}
                      onChange={(e) => toggle([u], e.target.checked)}
                    />
                    <button
                      title={[branch.label,u.name,desc].filter(Boolean).join(" · ")}
                      onClick={() => (selected.has(u.id) ? jump(u.id) : toggle([u], true))}
                    >
                      <b>{u.name}</b>
                      <small>{desc}</small>
                    </button>
                    <button className="br-only" aria-label={l("Only ","仅选择 ") + labels.get(u.id)} onClick={() => choose(new Set([u.id]))}>
                      {l("Only", "仅此项")}
                    </button>
                  </div>
                );
              })}
              </ReportBranch>)}
              {!(source?filteredWells:filtered).length && <small>{l("No matches", "无匹配项")}</small>}
            </div>
          </fieldset>
          {!project && <fieldset disabled={locked}>
            <legend>{l("Layout", "版式")} · A4</legend>
            <div className="br-pairs">
              {bool("landscape", l("Landscape", "横向"))}
              <label>
                {l("Row", "每行")}
                <select
                  name="perRow"
                  value={options.perRow}
                  onChange={(e) => update({ perRow: +e.target.value })}
                >
                  {[1, 2, 3, 4].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
                {l("plots", "张图")}
              </label>
              {bool("plots", l("Plots", "图表"))}
              <button className="br-names" aria-expanded={picking} onClick={() => pick(!picking)}>
                {l("By name", "按名称选图")} · {options.plotNames?.length ?? names.length}
              </button>
            </div>
            {picking && (
              <div className="br-name-list">
                <button onClick={() => update({ plotNames: null })}>{l("All", "全选")}</button>
                <button onClick={() => update({ plotNames: [] })}>{l("None", "全不选")}</button>
                {names.map((name) => (
                  <label key={name}>
                    <input
                      type="checkbox"
                      checked={options.plotNames?.includes(name) ?? true}
                      onChange={(e) => {
                        const set = new Set(options.plotNames ?? names);
                        if (e.target.checked) set.add(name);
                        else set.delete(name);
                        update({ plotNames: [...set] });
                      }}
                    />
                    {name}
                  </label>
                ))}
              </div>
            )}
            <div className="br-pairs">
              {bool("plotStats", l("Plot statistics", "图统计"), !options.plots)}
              {bool("gates", l("Gate statistics", "门统计"))}
              {bool("matrix", l("Sample compensation", "样本补偿"))}
              {options.level === "file" && bool("autoMatrix", l("Auto compensation", "自动补偿"))}
              {bool("gains", l("Detector gains", "检测器增益"))}
              {bool("acquisition", l("Acquisition", "采集信息"))}
              <button
                className="br-default"
                onClick={save}
                title={l(
                  "Save layout only, excluding titles and selections",
                  "仅保存版式选项，排除文字和选择范围",
                )}
              >
                {saved ? l("Saved", "已保存") : l("Set as default", "设为默认")}
              </button>
            </div>
            <details className="br-fields">
              <summary>{l("Sample fields", "样本字段")} · {selectedFields.size}</summary>
              <div className="br-name-list">
                {fields.map(([id, en, cn]) => (
                  <label key={id}>
                    <input type="checkbox" value={id} checked={selectedFields.has(id)}
                      onChange={(e) => {
                        const ids = new Set(selectedFields);
                        if (e.target.checked) ids.add(id);
                        else ids.delete(id);
                        update({ sampleFields: [...ids] });
                      }}
                    />
                    {l(en, cn)}
                  </label>
                ))}
              </div>
            </details>
            {options.level !== "sample" && (
              <label className="br-pair">
                {l("New page", "分页")}
                <select
                  name="breaks"
                  value={options.breaks}
                  onChange={(e) => update({ breaks: e.target.value as ReportOptions["breaks"] })}
                >
                  <option value="none">{l("When full", "满页")}</option>
                  {options.level !== "specimen" && (
                    <option value="specimen">{l("Per specimen", "按标本")}</option>
                  )}
                  <option value="sample">{l("Per sample", "按样本")}</option>
                </select>
              </label>
            )}
            <label className="br-pair">
              {l("Header", "页眉")}
              <input
                value={options.header}
                placeholder={l("Analysis report", "分析报告")}
                maxLength={80}
                onChange={(e) => update({ header: e.target.value })}
              />
            </label>
            <label className="br-pair">
              {l("Footer", "页脚")}
              <input
                value={options.footer}
                maxLength={80}
                onChange={(e) => update({ footer: e.target.value })}
              />
            </label>
          </fieldset>}
        </aside>
        <article>
          <nav>
            <button
              aria-label={l("Previous report", "上一份报告")}
              disabled={!current || active <= 0}
              onClick={() => jump(reports[active - 1].id)}
            >
              <ChevronLeft size={14} />
            </button>
            <select
              aria-label={l("Report", "报告")}
              disabled={!current}
              value={reports[active]?.id ?? ""}
              onChange={(e) => jump(e.target.value)}
            >
              {reports.map((u) => (
                <option key={u.id} value={u.id}>
                  {source ? u.name : labels.get(u.id)}
                </option>
              ))}
            </select>
            <button
              aria-label={l("Next report", "下一份报告")}
              disabled={!current || active < 0 || active + 1 === reports.length}
              onClick={() => jump(reports[active + 1].id)}
            >
              <ChevronRight size={14} />
            </button>
            <button
              aria-label={l("Previous page", "上一页")}
              disabled={!current || !page}
              onClick={() => turn(page - 1)}
            >
              <ChevronLeft size={14} />
            </button>
            <span>
              {current ? page + 1 : 0} / {pages.length}
            </span>
            <button
              aria-label={l("Next page", "下一页")}
              disabled={!current || page + 1 >= pages.length}
              onClick={() => turn(page + 1)}
            >
              <ChevronRight size={14} />
            </button>
            <button aria-label={l("Zoom", "缩放")} aria-pressed={zoom} onClick={() => magnify(!zoom)}>
              {zoom ? <ZoomOut size={14} /> : <ZoomIn size={14} />}
            </button>
            <button
              aria-label={l("Refresh", "刷新")}
              disabled={!ready || !files.length || locked}
              onClick={refreshPages}
            >
              <RefreshCw size={14} />
            </button>
          </nav>
          <div className="br-canvas" key={page}>
            {current ? (
              <Sheet page={current.page} zoom={zoom} />
            ) : (
              <div className="br-placeholder">
                {stage ? (
                  <>
                    <b>{stage.name}</b>
                    <progress max={stage.total} value={stage.done} />
                    <span>
                      {stage.done} / {stage.total}
                    </span>
                  </>
                ) : (
                  <>
                    {status}
                    {(source || !!error) && ready && !!files.length && <button className="br-download br-prepare" onClick={refreshPages}>
                      {source ? l("Prepare reports","生成报告") : l("Retry preview", "重新预览")} · {sampleCount}
                    </button>}
                  </>
                )}
              </div>
            )}
          </div>
          <fieldset className="br-output" disabled={locked}>
            <legend>
              {l("Output", "输出")} · {files.length} PDF
            </legend>
            <label className="br-pair">
              {l("Merge", "合并")}
              <select
                name="merge"
                value={options.merge}
                onChange={(e) => update({ merge: e.target.value as ReportLevel })}
              >
                <option value="sample">{l("One PDF per report", "每份报告单独保存")}</option>
                {merges.map((k) => (
                  <option key={k} value={k}>
                    {source && k==="group" ? l("By NCF group name","按 NCF 分组名") : l("By ", "按") + levelName(k, zh)}
                  </option>
                ))}
              </select>
            </label>
            {(project || options.level === "sample") &&
              bool("prefix", source ? l("Include group name","文件名含分组名") : l("Prefix with specimen name", "文件名含标本名"), options.merge !== "sample")}
            {canChoose && <button type="button" className="br-folder-choice"
              onClick={()=>void chooseDirectory()} aria-label={l("Choose PDF folder","选择 PDF 文件夹")}
              title={directory?.name || l("Choose output folder","选择输出文件夹")}>
              <FolderOpen size={14}/><bdi>{directory?.name || l("Choose folder…","选择文件夹…")}</bdi>
            </button>}
          </fieldset>
          <div className="br-file">
            <span title={current?.file.filename}>{current?.file.filename ?? files[0]?.filename}</span>
            {files.length > 1 && (
              <button disabled={!complete} onClick={() => void output("one")}>
                {l("This PDF", "仅此 PDF")}
              </button>
            )}
          </div>
          {!!preview?.missing.length && (
            <details className="br-missing">
              <summary>
                {l("Not captured", "未捕获图")} · {preview.missing.length} —{" "}
                {l("Open the original plots first", "请先打开原图")}
              </summary>
              {preview.missing.map((n, i) => (
                <div key={i}>{n}</div>
              ))}
            </details>
          )}
        </article>
      </section>
      <footer>
        <span role="status">
          {(stopping ? l("Cancelling…","正在取消…") : printing && stage
            ? (stage.done+" / "+stage.total+" · "+stage.name) : "") ||
            status ||
            [
              sampleCount + l(sampleCount === 1 ? " sample" : " samples", " 个样本"),
              (preview?.plots ?? 0) + l(preview?.plots === 1 ? " plot" : " plots", " 张图"),
              pages.length + l(pages.length === 1 ? " page" : " pages", " 页"),
            ].join(" · ")}
        </span>
        {printing && stage && <progress max={stage.total} value={stage.done} title={stage.name} />}
        {(stage || printing) && (
          <button className="br-cancel" disabled={stopping} onClick={stop}>
            {l("Cancel", "取消")}
          </button>
        )}
        {!source && <ReportPlotExport workspace={workspace} session={session} zh={zh}
          origin={!project && options.level === "sample" ? "sample" : undefined}
          ownerIds={samples.map(s=>s.id)} items={preview?.captured ?? []} enabled={complete}
          onExportPlots={onExportPlots} />}
        <button className="br-print" disabled={!complete} onClick={() => void output("print")}>
          <Printer size={14} />
          {l("Print", "打印")}
        </button>
        {canChoose && <button className={directory?"br-save export-folder":"export-folder"}
          disabled={!complete} onClick={()=>void output("folder")} title={directory?.name}
          aria-label={directory?l("Save PDFs","保存 PDF"):l("Save PDFs to folder…","保存 PDF 到文件夹…")}>
          <FolderOpen size={14}/>{l("Save PDFs","保存 PDF")}{!directory&&"…"}
        </button>}
        <button className="br-download" disabled={!complete} onClick={() => void output("download")}>
          <Download size={14} />
          {files.length > 1 ? l("Download ZIP", "下载 ZIP") : l("Download PDF", "下载 PDF")}
        </button>
      </footer>
      {outputFolder.view}
      {capture && <ProjectPaper key={capture.id} capture={capture}/>}
    </dialog>,
    document.body,
  );
}
