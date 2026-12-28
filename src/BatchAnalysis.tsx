import type { FitRecord } from "./fit-record";
import type { FitMode } from "./batch-fits";
import { useState, useRef, useLayoutEffect, useMemo, useImperativeHandle, type Ref } from "react";
import { Download, Grid3x3, Table2, Copy, X, PanelRight, PanelLeft, Maximize2 } from "lucide-react";
import { useI18n } from "./i18n";
import { TemplateEditor } from "./AnalysisTemplates";
import type { useAbsolute } from "./AbsoluteSettings";
import { downloadStatistics } from "./bridge";
import { gateTableCsv } from "./population-table";
import { liveSource, savedSource, type Metric } from "./batch-data";
import { ViewScope } from "./BatchViews";
import { experimentScope } from "./batch-views";
import { useTableInfo } from "./TableInfo";
import { useBatchStatistics } from "./BatchStatistics";
import HeatWorkspace, { type HeatActions } from "./HeatWorkspace";
import type { ViewLink } from "./BatchTree";
import BatchTable from "./BatchTable";
import { useTableDraft } from "./BatchTableDraft";
import { tableBinding } from "./batch-views-draft";
import MergeFcs from "./MergeFcs";
import type { Sample, Workspace } from "./types";
import type { Snapshot } from "./ncf-data";
import "./styles/BatchAnalysis.css";

export type BatchCommands = { open: (link: ViewLink | "heat" | true) => void };

export default function BatchAnalysis({
  commands,
  onDock,
  samples,
  absolute,
  source,
  close,
  run,
  busy,
  error,
  workspace,
  scope,
  session,
  initialView,
  fitRecords,
  fitViews,
  initialFit,
  onShowFits,
  snapshot,
  initialTab = "table",
  initialPlate,
  initialMetric,
  initialGate,
  allowMerge = false,
  onMerge,
}: {
  commands?: Ref<BatchCommands>;
  onDock?: (value: boolean) => void;
  samples: Sample[];
  absolute?: ReturnType<typeof useAbsolute>;
  source: Sample;
  close: () => void;
  busy: boolean;
  error: string;
  run: (action: () => Promise<Workspace>) => Promise<boolean>;
  workspace?: Workspace;
  scope?: string;
  session?: object;
  initialView?: import("./BatchTree").ViewLink;
  fitRecords?: readonly FitRecord[];
  fitViews?: import("./fit-views").ViewIndex;
  initialFit?: FitMode;
  onShowFits?: () => void;
  snapshot?: Snapshot;
  initialTab?: "table" | "heat";
  initialPlate?: string;
  initialMetric?: Metric;
  initialGate?: string;
  allowMerge?: boolean;
  onMerge?: (ids: string[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [dock, setDock] = useState<"left" | "right">();
  const heat = useRef<HeatActions>(null);
  const [heatStart, setHeatStart] = useState(initialView?.type === "heat" ? initialView : undefined);
  const [hasHeat, visitHeat] = useState(initialTab === "heat");
  const zh = useI18n().locale === "zh-CN";
  const l = (en: string, cn: string) => (zh ? cn : en);
  const [tab, setTab] = useState<"table" | "heat" | "template" | "merge">(initialTab);
  const [saved, setSaved] = useState(initialView?.saved ?? (!initialFit && !!snapshot?.samples.length));
  const [opening, setOpening] = useState(
    initialView?.type === "table" && initialView.name ? initialView : undefined,
  );
  const [tableStart, setTableStart] = useState(initialView);
  // Docking keeps the table mounted behind the maps. A new table must
  // start with sample rows and clear the previous filters, even on the same source.
  const [tableNumber, nextTable] = useState(0);
  const docked = tab === "heat" || tab === "table" ? dock : undefined;
  useLayoutEffect(() => {
    const target = dialog.current!;
    if (docked) target.show();
    else target.showModal();
    onDock?.(!!docked);
    return () => {
      target.close();
      onDock?.(false);
    };
  }, [!!docked, onDock]);
  useImperativeHandle(commands, () => ({
    open(link) {
      if (link === "heat" || (link !== true && link.type === "heat")) {
        const view = link === "heat" ? undefined : link;
        if (heat.current) heat.current.add(view);
        else {
          setHeatStart(view);
          visitHeat(true);
        }
        setTab("heat");
        return;
      }
      if (link === true) {
        setTab("table");
        setDock(undefined);
        return;
      }
      draft.leave(() => {
        setTab("table");
        setDock(undefined);
        setSaved(link.saved);
        setTableStart(link);
        if (!link.name) nextTable((n) => n + 1);
        setOpening(link.name ? link : undefined);
      });
    },
  }));
  const channel = useBatchStatistics(samples, workspace, !saved && !busy && tab === "table", l);
  const { info, pending, status } = useTableInfo(workspace, snapshot, !saved && tab === "table");
  const data = useMemo(
    () =>
      saved && snapshot
        ? savedSource(snapshot)
        : liveSource(samples, workspace, channel.results, channel.cancelled, fitRecords, absolute?.get, info, fitViews),
    [
      saved,
      snapshot,
      samples,
      workspace,
      channel.results,
      channel.cancelled,
      fitRecords,
      fitViews,
      absolute?.get,
      info,
    ],
  );
  // Editing a gate while docked must not discard any open maps. A change
  // of experiment, sample identities or channel schema is a different input.
  const heatKey = JSON.stringify([snapshot?.sha, samples.map((s) => [s.id, s.channels.map((c) => c.name)])]);
  const request = data.saved ? undefined : channel.controller;
  const canMerge = allowMerge && !snapshot && !("__TAURI_INTERNALS__" in window);

  const viewSession = session ?? samples;
  const viewScope = experimentScope(data, snapshot, scope);
  const previousTable = useRef<ReturnType<typeof tableBinding>>(undefined);
  const binding = useMemo(() => tableBinding(data, viewSession, viewScope, previousTable.current),
    [data, viewSession, viewScope]);
  useLayoutEffect(() => { previousTable.current = binding; }, [binding]);
  const draft = useTableDraft(tableStart, data, viewSession, viewScope, binding.draft,
    () => setTableStart(undefined), l);
  const title = l("Sample statistics", "跨样本统计");
  return (
    <dialog
      className="batch-analysis bt-dialog"
      ref={dialog}
      data-heat-dock={tab === "heat" ? docked : undefined}
      data-table-dock={tab === "table" ? docked : undefined}
      data-heat-tab={tab === "heat"}
      onKeyDown={(e) => {
        if (
          docked &&
          e.key === "Escape" &&
          !e.defaultPrevented &&
          (e.target as HTMLElement).closest("dialog") === e.currentTarget &&
          !e.currentTarget.querySelector(".bt-heat-menu")
        ) {
          e.preventDefault();
          e.stopPropagation();
          if (!busy) setDock(undefined);
        }
      }}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (e.target === e.currentTarget && !busy) draft.leave(close);
      }}
    >
      <header>
        <b>{docked && tab === "heat" ? l("Heat maps", "热图") : title}</b>
        {tab === "table" && <span className="bt-draft-slot" key={tableNumber}>{draft.header}</span>}
        <span className="bt-gap" />
        {(tab === "heat" || tab === "table") && onDock && (
          <>
            {docked && (
              <button
                onClick={() => setDock(docked === "right" ? "left" : "right")}
                aria-label={l("Switch side", "切换停靠侧")}
                title={l("Switch side", "切换停靠侧")}
              >
                {docked === "right" ? <PanelLeft size={14} /> : <PanelRight size={14} />}
              </button>
            )}
            <button
              className={tab === "heat" ? "hm-dock" : "bt-dock"}
              onClick={() => setDock(docked ? undefined : tab === "table" ? "left" : "right")}
              title={
                docked
                  ? l("Restore full window", "还原窗口")
                  : tab === "table"
                    ? l("Dock beside plots to drop gates and samples", "停靠到工作区，拖入门和样本")
                    : l("Dock beside plots to drop gates", "停靠到工作区，直接拖入门")
              }
            >
              {docked ? <Maximize2 size={13} /> : tab === "table" ? <PanelLeft size={14} /> : <PanelRight size={14} />}
              {docked ? l("Restore", "还原") : l("Dock", "停靠")}
            </button>
          </>
        )}
        <button className="bt-close" disabled={busy || draft.saving} onClick={() => draft.leave(close)} aria-label={l("Close", "关闭")}>
          <X size={15} />
        </button>
      </header>
      {draft.warning}
      {!docked && (
        <nav className="bt-tools" inert={draft.saving}>
          <button aria-pressed={tab === "table"} onClick={() => setTab("table")}>
            <Table2 size={14} />
            {l("Statistics table", "统计表")}
          </button>
          <button
            aria-pressed={tab === "heat"}
            onClick={() => {
              visitHeat(true);
              setTab("heat");
            }}
          >
            <Grid3x3 size={14} />
            {l("Heat map", "热图")}
          </button>
          <button aria-pressed={tab === "template"} onClick={() => setTab("template")}>
            <Copy size={13} />
            {l("Analysis template", "分析模板")}
          </button>
          {absolute && !data.saved && tab === "table" && (
            <button disabled={busy} onClick={() => absolute.edit(source.id)}>
              {l("Absolute count", "绝对计数")}
            </button>
          )}
          {canMerge && (
            <button aria-pressed={tab === "merge"} onClick={() => setTab("merge")}>
              {l("Merge FCS", "合并 FCS")}
            </button>
          )}
          <span className="bt-gap" />
          {tab === "table" && (
            <>
              <label>
                {l("Source", "数据来源")}{" "}
                <select
                  aria-label={l("Data source", "数据来源")}
                  value={data.saved ? "saved" : "live"}
                  onChange={(e) => {
                    const next = e.target.value === "saved";
                    draft.leave(() => {
                      setSaved(next);
                      if (tableStart?.type === "table" && !tableStart.name) {
                        setTableStart({ type: "table", saved: next });
                        nextTable(n => n + 1);
                      }
                    });
                  }}
                >
                  {snapshot && (
                    <option value="saved">
                      {l("NCF · saved", "NCF · 文件原值")} ({snapshot.samples.length})
                    </option>
                  )}
                  <option value="live">
                    {l("Workspace · current", "工作区 · 当前值")} ({samples.length})
                  </option>
                </select>
              </label>
              {!data.saved && (
                <button
                  disabled={busy || !samples.some((s) => s.gates.length)}
                  onClick={() => downloadStatistics(gateTableCsv(samples), "samples", "gates")}
                >
                  <Download size={13} />
                  {l("Export gate counts", "导出门统计")} CSV
                </button>
              )}
            </>
          )}
        </nav>
      )}
      {error && <p role="alert">{error}</p>}
      {tab === "table" && snapshot && (
        <p className="bt-note" title={data.id}>
          {data.saved
            ? l(
                "NCF file only. Percentages use saved counts. Session edits are excluded.",
                "仅用 NCF 文件原值，比例由原计数计算，不含工作区编辑。",
              )
            : l(
                "Loaded samples only. No other wells are recalculated.",
                "仅展示当前已加载的样本，未重算其他孔。",
              )}{" "}
          · {snapshot.name}
        </p>
      )}
      {!data.saved && tab === "table" && channel.view}
      {status(l)}
      <ViewScope.Provider
        value={{
          session: viewSession,
          scope: viewScope,
          draft: draft.actions,
          opening,
          done: () => setOpening(undefined),
        }}
      >
        <main key={binding.window} inert={draft.saving} hidden={tab !== "table" || pending}>
          <BatchTable
            key={tableNumber}
            docked={!!docked && tab === "table"}
            busy={busy}
            newTable={tableStart?.type === "table" && !tableStart.name}
            nodes={data.saved ? undefined : workspace?.experiment_hierarchy?.nodes}
            fitPlots={!data.saved && fitViews ? { samples, views:fitViews } : undefined}
            initialFit={data.saved || tableNumber ? undefined : initialFit}
            onShowFits={onShowFits}
            request={tab === "table" ? request : undefined}
            source={data}
            l={l}
          />
        </main>
      </ViewScope.Provider>
      {hasHeat && (
        <main key={"heat-" + heatKey} hidden={tab !== "heat"} className="hm-main">
          <HeatWorkspace
            actions={heat}
            enabled={tab === "heat" && !busy}
            session={session ?? samples}
            scope={scope}
            samples={samples}
            workspace={workspace}
            snapshot={snapshot}
            fitRecords={fitRecords}
            fitViews={fitViews}
            setting={absolute?.get}
            initialView={heatStart}
            initialSaved={heatStart?.saved ?? saved}
            initialPlate={initialPlate ?? source.location?.plate}
            initialMetric={initialMetric}
            initialGate={initialGate}
            onShowFits={onShowFits}
            l={l}
          />
        </main>
      )}
      {canMerge && (
        <main hidden={tab !== "merge"}>
          <MergeFcs workspace={workspace} onMerge={onMerge} l={l} busy={busy} samples={samples} run={run} />
        </main>
      )}
      {tab === "template" && (
        <TemplateEditor
          action={{ source: source.id }}
          samples={samples}
          run={run}
          busy={busy}
          error={error}
          zh={zh}
        />
      )}
    </dialog>
  );
}
