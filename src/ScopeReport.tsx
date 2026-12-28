import { askConfirmation } from "./ask-confirmation";
import { printableReport } from "./ReportFields";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  ArrowRight,
  ClipboardPaste,
  Copy,
  Download,
  Files,
  FolderOpen,
  Printer,
  Save,
  Settings2,
  X,
} from "lucide-react";
import { useI18n } from "./i18n";
import { reportScopeLabels } from "./report-navigation";
import { scopeMembers, unavailableScopeItems } from "./scope-transfer";
import { fileScope, scopeTargets } from "./scope-tree";
import { scopeTitle, type ScopeDoc } from "./scope-book";
import { usePreparedTable } from "./FileReportTable";
import { useReportTables } from "./ReportTables";
import ReportOptions from "./ReportOptions";
import ReportMode from "./ReportMode";
import { carryAppearance } from "./report-preferences";
import { scopeLayout, autoRules } from "./scope-layout";
import type { RequestReport, useScopeTools } from "./ScopeTools";
import type { ReportLayout } from "./report-layout";
import SingleReportPDF from "./SingleReportPDF";
import { useReportPrint } from "./useReportPrint";
import ReportEditor, {type ReportView} from "./ReportEditor";
import type { Workspace } from "./types";
import type { BatchRequest } from "./report-batch";
import type { ReportPlotExport } from "./report-plot-list";
import type { StoredFit } from "./fit-record";
import type { ReportTablesOptions } from "./ReportTables";
import type { PlotStatisticsState } from "./PlotStatistics";
import "./styles/ScopeReport.css";

type Props = {
  workspace: Workspace;
  ready: boolean;
  paused: boolean;
  onEditPlot: (sampleId: string, plotId: string) => void;
  pendingInsert?: import("./report-insert").ReportInsert;
  onInsertHandled?: () => void;
  request: RequestReport;
  library: ReturnType<typeof useScopeTools>;
  close: () => void;
  navigate: (request: RequestReport) => void;
  onBatch: (request: BatchRequest) => void;
  onExportPlots: ReportPlotExport;
  fitRecords: readonly StoredFit[];
  tables: ReportTablesOptions;
  plotStats: PlotStatisticsState;
};

export default function ScopeReport({
  workspace: live,
  ready,
  paused,
  onEditPlot,
  pendingInsert,
  onInsertHandled,
  request,
  library,
  close,
  navigate,
  onBatch,
  onExportPlots,
  fitRecords,
  tables,
  plotStats,
}: Props) {
  const { locale } = useI18n(),
    zh = locale === "zh-CN",
    l = (en: string, cn: string) => (zh ? cn : en);
  // Keep the same editor, layout history and source identities while the
  // workspace owns the focus. Only rebind once the plot canvases are ready.
  const parked = useRef(live);
  useLayoutEffect(() => {
    if (!paused) parked.current = live;
  }, [live, paused]);
  const w = paused ? parked.current : live;
  const key = request.key,
    file = key === fileScope;
  const audit=file ? request.audit : undefined;
  const name = audit ? audit.name+" · "+audit.well : scopeTitle(w,key,zh);
  const title = file ? l("File report", "文件报告") : l("Specimen report", "标本报告");
  const keys = useMemo(
    () => [
      fileScope,
      ...(scopeTargets(w.experiment_hierarchy, new Map(w.samples.map((s) => [s.id, s]))).get(null) ?? []),
    ],
    [w],
  );
  const index = keys.indexOf(key);
  const choices = useMemo(() => reportScopeLabels(keys.map(id => ({
    id,
    label: (id === fileScope ? (zh ? "文件" : "File") + " · " : "") + scopeTitle(w, id, zh),
  })), w.experiment_hierarchy), [keys, w, zh]);
  const members = useMemo(() => scopeMembers(w, key), [w, key]);
  const workspace = useMemo(() => {
    const ids = new Set(members.map((m) => m.id));
    return { ...w, samples: members, plot_views: w.plot_views.filter((v) => ids.has(v.sample_id)) };
  }, [w, members]);
  // Opening a trail starts with the full source table. Reopening a saved
  // layout never overrides its chosen columns with the viewer's filters.
  const [original, setOriginal]=useState<ScopeDoc>(()=>{
    const doc=library.read(key);
    if(!audit || !audit.rows.length || library.hasSaved(key))return doc;
    return {options:{
      ...autoRules, plots:false, stats:false, gates:false,
      audit:[...audit.columns], header:"{reportTitle}",
      ...(doc.options.appearance ? {appearance:doc.options.appearance}:{})
    }};
  });
  const [draft, replace] = useState(original);
  // Manual editing remounts the editor with fresh history. Resume only when
  // converting this same automatic document, never a replacement template.
  const reading = useRef<ReportView | undefined>(undefined);
  const [startView, resume] = useState<ReportView>();
  const rememberView = useCallback((view: ReportView) => { reading.current = view; }, []);
  const [provisional, stageInsert] = useState<ReportLayout>();
  const [revision, bump] = useState(0),
    [settings, configure] = useState(false),
    [blocked, block] = useState(true);
  const [loaded, attach] = useState(false);
  const manual = !!draft.manual;
  const dialog = useRef<HTMLDialogElement>(null);
  const editor = useRef<(() => ReportLayout) | undefined>(undefined);
  const register = useCallback((get: () => ReportLayout) => {
    editor.current = get;
    return () => {
      if (editor.current === get) editor.current = undefined;
    };
  }, []);
  const tableConfig = file && !manual ? draft.options.statTable : undefined;
  const registry = useReportTables(workspace, {...tables,snapshot:undefined}, fitRecords, zh,
    file && !manual && !paused && (settings || !!tableConfig), revision, key);
  const {prepared, error:tableError, loading:tableLoading} = usePreparedTable(registry, tableConfig);
  const auto = useMemo(
    () => scopeLayout(workspace, members, file, draft.options, prepared, audit?.rows),
    [workspace, members, file, draft.options, prepared,audit],
  );
  const initial = draft.manual ?? auto.doc;
  const tooLarge = initial.pages.length > 200;
  const current = (): ScopeDoc => {
    if (!manual) return draft;
    const edited = editor.current?.() ?? initial;
    // A pending placement alone is not a manual edit. Navigation, Save
    // and Close must all see the original automatic document until it changes.
    if (edited === provisional) {
      const { manual: _, ...automatic } = draft;
      return automatic;
    }
    return { ...draft, manual: edited };
  };
  const swap = (doc: ScopeDoc) => {
    resume(!manual && doc.manual === initial ? reading.current : undefined);
    if (pendingInsert) onInsertHandled?.();
    stageInsert(undefined);
    library.say("");
    configure(false);
    replace(doc);
    bump((v) => v + 1);
  };
  const save = () => library.change(key, current());
  const go = (target: string) => {
    if (target !== key && keys.includes(target) && save()) navigate({ key: target, print: false });
  };
  const liveReport = useRef({ workspace, draft, ready });
  useLayoutEffect(() => { liveReport.current = { workspace, draft, ready }; }, [workspace, draft, ready]);
  // A manual edit can change the registered layout without replacing the parent draft.
  const captureReport = () => {
    const layout = editor.current?.();
    return () => !!dialog.current?.open && liveReport.current.workspace === workspace &&
      liveReport.current.draft === draft && liveReport.current.ready === ready && editor.current?.() === layout;
  };
  const revert = async () => {
    const unchanged = captureReport();
    if (await askConfirmation(
      l("Replace this manual layout with the automatic report?", "将当前手动版式换成自动报告？"),
      { zh, owner: dialog.current, title: l("Automatic report", "自动报告"), action: l("Replace", "替换"), danger: true },
    ) && unchanged()) swap({ options: draft.options });
  };
  const optionsChanged = draft.options !== original.options &&
    JSON.stringify(draft.options) !== JSON.stringify(original.options);
  const dirty = () => {
    const doc = current();
    return doc.manual !== original.manual || optionsChanged;
  };
  const cancel = async () => {
    if (!dirty()) return close();
    const unchanged = captureReport();
    if (await askConfirmation(l("Discard unsaved changes to this report?", "放弃当前报告未保存的更改？"), {
      zh, owner: dialog.current, title: l("Close report", "关闭报告"), action: l("Discard", "放弃更改"), danger: true,
    }) && unchanged()) close();
  };
  const scroll = useRef(0);
  useLayoutEffect(() => {
    const d = dialog.current!;
    if (paused) return;
    d.showModal();
    d.scrollTop = scroll.current;
    return () => {
      scroll.current = d.scrollTop;
      d.close();
    };
  }, [paused]);
  useReportPrint(dialog, !paused);
  // The main grid needs a paint before capturing previously hidden plots.
  // Never reset a manual draft when a child preview finishes asynchronously.
  useLayoutEffect(() => {
    if (!ready || loaded) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => attach(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, loaded]);
  useLayoutEffect(() => {
    const stage = dialog.current?.querySelector<HTMLElement>(".report-stage");
    if (stage) stage.scrollTop = 0;
  }, [draft.options.landscape, draft.options.perRow, draft.options.pageBreak]);
  const missingAudit=!manual && !!draft.options.audit && !audit?.rows.length;
  const valid = !missingAudit && !paused && ready && loaded && members.length > 0 && !tooLarge && !tableError && (manual || !auto.noAutoMatrix);
  // Dropping onto an automatic report starts a manual draft. In contrast
  // to navigation and Save, insertion must not persist the draft here.
  useLayoutEffect(() => {
    if (!pendingInsert || paused || !ready || !loaded || tableLoading) return;
    if (!valid || !members.some((s) => s.id === pendingInsert.sampleId)) {
      library.say(zh ? "无法插入，请检查报告范围和页数。" : "Cannot insert. Check the report scope and page count.");
      onInsertHandled?.();
    } else if (!manual) {
      resume(reading.current);
      stageInsert(auto.doc);
      replace((doc) => ({ ...doc, manual: auto.doc }));
      bump((v) => v + 1);
    }
  }, [pendingInsert, paused, ready, loaded, tableLoading, valid, members, manual, auto.doc, library, onInsertHandled, zh]);
  useLayoutEffect(() => {
    if (pendingInsert || !provisional) return;
    // The child registers the committed layout in its own layout effect.
    // Read after that commit, since placement and dismissal can be batched.
    const doc = current();
    stageInsert(undefined);
    replace(doc);
    if (!doc.manual) { resume(undefined); bump((v) => v + 1); }
  }, [pendingInsert, provisional]);
  const emptySelection = !manual && !!draft.options.selection && initial.pages.every((p) => p.length === 0);
  const printable = valid && !blocked && !emptySelection;
  const printRequested = useRef(request.print===true);
  async function print() {
    const d = dialog.current;
    if (!d || !printable) return;
    await document.fonts.ready;
    try {
      await Promise.all(
        Array.from(d.querySelectorAll<HTMLImageElement>(".report-paper img"), (img) => img.decode()),
      );
    } catch {
      library.say(l("Could not load a report image.", "报告图像加载失败。"));
      return;
    }
    if (!printableReport(d)) return;
    printRequested.current = false;
    window.print();
  }
  useLayoutEffect(() => {
    if (!printRequested.current || !printable) return;
    const id = requestAnimationFrame(() => void print());
    return () => cancelAnimationFrame(id);
  }, [printable, initial]);
  const icon = (
    cls: string,
    en: string,
    cn: string,
    action: () => void,
    content: React.ReactNode,
    disabled = false,
  ) => (
    <button className={cls} title={l(en, cn)} aria-label={l(en, cn)} onClick={action} disabled={disabled}>
      {content}
    </button>
  );
  const missing =
    !manual &&
    [
      tableError,
      missingAudit && l("Open the original file to load its audit trail.", "请打开原文件读取审计轨迹。"),
      !tableError && emptySelection && l("No matching content", "没有符合条件的内容"),
      auto.noData && l("Unavailable plots", "不可用图") + " · " + auto.noData,
      auto.noAutoMatrix && l("Auto compensation unavailable", "自动补偿不可用") + " · " + auto.noAutoMatrix,
      auto.noMatrix && l("No matrix", "无矩阵") + " · " + auto.noMatrix,
      auto.noGains && l("No gain data", "无增益") + " · " + auto.noGains,
    ]
      .filter(Boolean)
      .join("   ");
  const unavailable = draft.manual ? unavailableScopeItems(workspace, key, draft.manual) : 0;
  const warning = unavailable ? l("Unavailable objects", "来源不可用的对象") + " · " + unavailable : missing;
  const canEdit = valid || tooLarge;
  return createPortal(
    <dialog
      ref={dialog}
      className={paused ? "report-paused" : "ff-report sample-report scope-report"}
      data-scope={key}
      data-editor="true"
      aria-label={title + " · " + name}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void cancel();
      }}
    >
      <header className="report-actions report-titlebar">
        <b>{title}</b>
        {audit ? <span className="sr-count" title={name}>{l("Audit · entire file","审计 · 整个文件")} ({audit.rows.length}){ "  ·  " }
          {l("Analysis","分析")} · {audit.well}</span> : <>
        <div className="sr-navigation" role="group" aria-label={l("Report navigation", "报告导航")}>
          {icon(
            "sr-prev",
            "Previous specimen",
            "上一标本",
            () => go(keys[index - 1]),
            <ArrowLeft size={14} />,
            index <= 1,
          )}
          <select
            className="sr-target"
            title={choices[index]?.label}
            aria-label={l("Select report", "选择报告")}
            value={key}
            onChange={(e) => go(e.target.value)}
          >
            {choices.map(({id, label}) => <option key={id} value={id}>{label}</option>)}
          </select>
          {icon(
            "sr-next",
            "Next specimen",
            "下一标本",
            () => go(keys[index + 1]),
            <ArrowRight size={14} />,
            index < 0 || index === keys.length - 1,
          )}
        </div>
        <span className="sr-count">
          {members.length} {l(members.length === 1 ? "sample" : "samples", "管")}
        </span></>}
        <ReportMode zh={zh} auto={!manual} canEdit={valid} onAuto={revert}
          onManual={() => swap({ ...draft, manual: initial })}/>
        <button
          className="sr-options"
          aria-pressed={settings}
          onClick={() => configure((v) => !v)}
          title={l("Report options", "报告选项")}
          aria-label={l("Report options", "报告选项")}
        >
          <Settings2 size={14} />
        </button>
        <div className="sr-commands">
          {!file &&
            icon(
              "sr-copy",
              "Copy specimen report",
              "复制标本报告",
              () => library.copy(key, current()),
              <Copy size={14} />,
              !canEdit,
            )}
          {!file &&
            icon(
              "sr-paste",
              "Paste specimen report",
              "粘贴标本报告",
              () => library.paste([key], undefined, swap),
              <ClipboardPaste size={14} />,
              !library.canPaste(key),
            )}
          {icon(
            "sr-import",
            "Import template…",
            "导入模板…",
            () => library.importFile([key], swap),
            <FolderOpen size={14} />,
          )}
          {icon(
            "sr-export",
            "Export template",
            "导出模板",
            () => library.exportFile(key, current()),
            <Download size={14} />,
            !canEdit,
          )}
        </div>
        {!audit && icon(
          "sr-batch",
          "Batch print…",
          "批量打印…",
          async () => {
            if (dirty()) {
              const unchanged = captureReport();
              if (!await askConfirmation(l(
                "Save these report changes to the current project before batch printing?",
                "批量打印前，先将本报告的修改保存到当前项目？",
              ), { zh, owner: dialog.current, title: l("Batch print", "批量打印"), action: l("Save and continue", "保存并继续") })
                || !unchanged() || !save()) return;
            }
            onBatch({ level: file ? "file" : "specimen", ids: members.map((s) => s.id) });
          },
          <Files size={14} />,
          !ready || !members.length,
        )}
        <SingleReportPDF dialog={dialog} zh={zh} name={name} requested={request.print==="pdf"}
          ready={ready && loaded && !paused && !tableLoading} blocked={blocked} disabled={!valid || emptySelection || !!warning}/>
        <button className="sr-print report-print" disabled={!printable} onClick={() => void print()}>
          <Printer size={14} />
          {l("Print", "打印")}
        </button>
        <button
          className="sr-save"
          disabled={!canEdit}
          title={l("Save layout in project and close", "保留版式到项目并关闭")}
          onClick={() => save() && close()}
        >
          <Save size={14} />
          {l("Save", "保存")}
        </button>
        {icon("sr-close report-close", "Close", "关闭", cancel, <X size={15} />)}
      </header>
      {settings && (
        <ReportOptions
          w={w}
          samples={members}
          kind={file ? "file" : "specimen"}
          fileTables={file ? registry : undefined}
          auditDefaults={audit ? audit.rows.length ? audit.columns : [] : undefined}
          manual={manual}
          zh={zh}
          value={draft.options}
          change={(options) => {
            library.say("");
            replace({ ...draft, options });
          }}
          onSaveDefault={() => library.saveDefault(key, draft.options, manual)}
          onRestoreDefault={() => {
            const stored = library.readDefault(key);
            library.say("");
            replace({ ...draft, options: manual ? carryAppearance(stored, draft.options) : stored });
          }}
          onFactory={async () => {
            const unchanged = captureReport();
            if (await library.saveDefault(key, draft.options, manual, true, unchanged) && unchanged()) {
              const factory = library.readDefault(key);
              replace({ ...draft, options: manual ? carryAppearance(factory, draft.options) : factory });
            }
          }}
          onApplyAll={async () => {
            const unchanged = captureReport();
            // Applying options commits the saved layout only. Keep any pending manual edits dirty.
            const applied = await library.applyAll(key, { options: draft.options }, manual, unchanged);
            if (applied && unchanged()) setOriginal(applied);
          }}
        />
      )}
      {(library.feedback || warning) && (
        <aside className="sr-status report-actions" role="status" data-table-error={tableError?true:undefined}>
          {tableError ? warning : library.feedback || warning}
        </aside>
      )}
      {!members.length ? (
        <p role="alert">{l("No samples available", "没有可用样本")}</p>
      ) : tooLarge ? (
        <p role="alert">
          {l(
            "Over 200 pages. Adjust the options or use batch print.",
            "超过 200 页，请调整选项或使用批量打印。",
          )}
        </p>
      ) : !loaded ? (
        <p role="status">{l("Preparing report…", "正在生成报告…")}</p>
      ) : (
        <div>
          <ReportEditor
            key={revision}
            workspace={workspace}
            sample={members[0]}
            enabled={!paused}
            paused={paused}
            onEditPlot={manual && !audit ? (sampleId, plotId) => {
              // The live draft normally stays in ReportEditor. Retain it
              // here too if its last sample moves out during source edits.
              replace(current());
              onEditPlot(sampleId, plotId);
            } : undefined}
            pendingInsert={manual && valid ? pendingInsert : undefined}
            onInsertHandled={onInsertHandled}
            appearance={draft.options.appearance}
            scope={{
              key,
              name,
              initial,
              startView,
              rememberView,
              readOnly: !manual,
              draft: optionsChanged || draft.manual !== original.manual,
              preparedTable: prepared,
              auditRows: audit?.rows,
              auditDefaults: audit?.columns,
              register,
              save: (doc) => library.change(key, { ...draft, manual: doc }),
            }}
            tables={tables}
            plotStats={plotStats}
            fitRecords={fitRecords}
            onBlocked={block}
            onExportPlots={onExportPlots}
          />
        </div>
      )}
    </dialog>,
    document.body,
  );
}
