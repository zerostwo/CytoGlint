import { askConfirmation } from "./ask-confirmation";
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Workspace } from "./types";
import type { StoredFit } from "./fit-record";
import type { Snapshot } from "./ncf-data";
import type { AbsoluteSetting } from "./absolute-count";
import type { ReportItem } from "./report-layout";
import type { ReportTable } from "./report-assets";
import { liveSource, savedSource, type BatchSource, type Label } from "./batch-data";
import { loadSettings, saveSettings, type TableSettings } from "./batch-settings";
import { experimentScope, localViews, newViewId, type View } from "./batch-views";
import {
  tableScopes,
  type TableBinding,
  linkedView,
  parseBinding,
  projectedTable,
  tableRequests,
} from "./report-tables";
import { readTableInfo, useTableInfo } from "./TableInfo";
import { batchMetadataFields } from "./batch-metadata";
import { useBatchStatistics } from "./BatchStatistics";
import { populations, readPopulations } from "./batch-statistics";
import { populationStatistics } from "./bridge";
import { requestOptions } from "./batch-extras";
import BatchTable from "./BatchTable";
import { ViewScope } from "./BatchViews";
import { ReportGrid } from "./ReportAnalysis";
import { analysisOptions } from "./analysis-options";
import "./styles/BatchAnalysis.css";

export interface ReportTablesOptions {
  session: object;
  snapshot?: Snapshot;
  scope?: string;
  setting?: (id: string) => AbsoluteSetting | undefined;
}
type Catalog = {
  source: BatchSource;
  label: string;
  scope?: string;
  storage?: Awaited<ReturnType<typeof localViews>>;
  linked: string;
  independent: string;
  read: (key: string) => Promise<BatchSource>;
};
export type TableDraft = { catalog: Catalog; initial?: TableSettings; view?: View; target?: string };

// Metadata-only reports should not request every population's channel
// statistics, or print empty source fields when no numeric read was needed.
export function reportReadKey(settings: TableSettings) {
  const metrics = tableRequests(settings);
  if (metrics.length) return JSON.stringify(requestOptions(metrics));
  const ids = new Set([...settings.shown, settings.sort?.id]);
  for (const copy of settings.copies ?? []) if (ids.has(copy.id)) ids.add(copy.of);
  return batchMetadataFields.some(([id]) => ids.has(id)) ? "metadata" : "";
}

// Editor and project batch rendering must resolve the same scoped roster,
// view identity and full-event statistics. Share one computation per request.
export async function readReportCatalogs(
  workspace: Workspace,
  { session, scope, snapshot, setting }: ReportTablesOptions,
  fitRecords: readonly StoredFit[] | undefined,
  l: Label,
  current: () => boolean,
  reportScope?: string,
) {
  const data = [liveSource(workspace.samples, workspace, new Map(), false, fitRecords, setting)];
  if (snapshot?.samples.length) data.push(savedSource(snapshot));
  return Promise.all(
    data.map(async (source): Promise<Catalog> => {
      const stable = experimentScope(source, snapshot, scope);
      const keys = await tableScopes(source, session, stable);
      // Standalone tables inside a specimen/file report live in the project
      // itself. A temporary session token would invalidate them on reopen.
      // Bind their settings to the exact scoped roster and original channels,
      // in addition to the gate/measurement schema checked by tableScopes.
      // Linked views keep the original workspace/session identity.
      if (reportScope && !source.saved) {
        const roster = workspace.samples.map(s => [
          s.id, s.sourceName ?? s.name, s.events, s.location?.plate, s.location?.well,
          (s.source_original_channels ?? s.original_channels).map(c => [c.name, c.range]),
        ]);
        keys.independent = (await tableScopes(source, session,
          JSON.stringify(["scope-report-schema-v1", reportScope, roster]))).independent;
      }
      const storage = await localViews(source, "table", session, stable, l).catch(() => undefined);
      // More than one page may refer to the same table. Bind all pages to
      // one validated full-event read per workspace revision and request.
      const cache = new Map<string, Promise<BatchSource>>();
      let fields: ReturnType<typeof readTableInfo> | undefined;
      const compute = async (key: string) => {
        if (key === "metadata") {
          fields ??= readTableInfo(workspace, snapshot, current);
          return liveSource(workspace.samples, workspace, new Map(), false, fitRecords, setting, await fields);
        }
        const results = await readPopulations(
          populations(workspace.samples),
          populationStatistics,
          current,
          () => {},
          JSON.parse(key),
        );
        if (!results || [...results.values()].some((r) => r.status === "stale" || r.status === "failed"))
          throw Error(l("Statistics failed or stale. Refresh to retry.", "计算失败或已过期，请刷新重试。"));
        fields ??= readTableInfo(workspace, snapshot, current);
        return liveSource(workspace.samples, workspace, results, false, fitRecords, setting, await fields);
      };
      return {
        read: (key) => {
          if (!cache.has(key)) cache.set(key, compute(key));
          return cache.get(key)!;
        },
        source,
        label: source.saved ? l("NCF file", "NCF 文件原值") : l("Workspace", "当前工作区"),
        scope: stable,
        storage,
        ...keys,
      };
    }),
  );
}

export function useReportTables(
  workspace: Workspace,
  options: ReportTablesOptions | undefined,
  fitRecords: readonly StoredFit[] | undefined,
  zh: boolean,
  enabled: boolean,
  refresh: number,
  reportScope?: string,
) {
  const local = useRef({});
  const { session = local.current, scope, snapshot, setting } = options ?? {};
  const l = useMemo<Label>(() => (en, cn) => (zh ? cn : en), [zh]);
  const [revision, reload] = useReducer((n) => n + 1, 0);
  const epoch = useMemo(
    () => ({ enabled }),
    [workspace, session, scope, snapshot, setting, fitRecords, l, revision, enabled, refresh, reportScope],
  );
  const [loaded, finish] = useState<{ epoch: typeof epoch; catalogs: Catalog[] }>();
  useEffect(() => {
    if (!enabled) return;
    const changed = () => reload();
    const stored = (e: StorageEvent) => {
      if (!e.key || /^[0-9a-f]{64}$/.test(e.key)) reload();
    };
    window.addEventListener("flowforge-batch-views", changed);
    window.addEventListener("storage", stored);
    return () => {
      window.removeEventListener("flowforge-batch-views", changed);
      window.removeEventListener("storage", stored);
    };
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    readReportCatalogs(workspace, { session, scope, snapshot, setting }, fitRecords, l,
      () => current, reportScope).then(
      (catalogs) => {
        if (current) finish({ epoch, catalogs });
      },
      () => {
        if (current) finish({ epoch, catalogs: [] });
      },
    );
    return () => {
      current = false;
    };
  }, [epoch]);
  const catalogs = loaded?.epoch === epoch ? loaded.catalogs : undefined;
  return { catalogs, l, zh, workspace, session, setting, fitRecords, reload, snapshot };
}
export type Registry = ReturnType<typeof useReportTables>;

export function resolveTable(registry: Pick<Registry,"l"|"catalogs">, ref?: TableBinding): TableDraft | undefined {
  const catalog = registry.catalogs?.find((c) => c.source.saved === ref?.saved);
  if (!ref || !catalog) return;
  const { storage, source } = catalog;
  try {
    if (ref.uid !== undefined) {
      if (ref.scope !== catalog.linked || !storage) return;
      const view = linkedView(storage.views, ref.uid);
      if (!view) return;
      const initial = storage.validate(view);
      if (initial.type === "table") return { catalog, view, initial };
    } else {
      if (ref.scope !== catalog.independent) return;
      const initial = loadSettings(saveSettings(source, ref.settings), source, "table", registry.l);
      if (initial.type === "table") return { catalog, initial };
    }
  } catch {
    return;
  }
}

export function TableChooser({
  registry,
  currentReport,
  replace,
  sampleId,
  edit,
  bind,
  error,
}: {
  registry: Registry;
  currentReport?: () => boolean;
  replace?: string;
  sampleId?: string;
  edit: (d: TableDraft) => void;
  bind: (b: TableBinding) => void;
  error: (s: string) => void;
}) {
  const { catalogs, l, zh } = registry;
  const [waiting, wait] = useState(false);
  const live = useRef({ catalogs, sampleId, replace });
  useLayoutEffect(() => { live.current = { catalogs, sampleId, replace }; }, [catalogs, sampleId, replace]);
  const choices = (catalogs ?? []).flatMap((catalog) => [
    { catalog, view: undefined },
    ...(catalog.storage?.views ?? []).map((view) => ({ catalog, view })),
  ]);
  const choose = async (i: number, owner: HTMLSelectElement) => {
    const option = choices[i];
    if (!option) return;
    const { catalog, view } = option;
    if (!view) {
      if (!sampleId) return edit({ catalog, target: replace });
      // Initially select the insertion sample, but keep all scoped rows
      // available in the table editor. Linked views retain their own filters.
      const samples = catalog.source.samples;
      if (catalog.source.saved || samples.filter(s => s.id === sampleId).length !== 1)
        return error(l("Sample unavailable.", "来源样本不可用。"));
      return edit({ catalog, target: replace, initial: {
        type: "table", mode: "samples", metric: "count", query: "", plate: "", gate: "",
        shown: ["sample", "id", ...(samples.some(s => s.well) ? ["well"] : []), "events"],
        excluded: samples.filter(s => s.id !== sampleId).map(s => s.id), only: false, autoAdd: false,
      } });
    }
    const { storage } = catalog;
    if (!storage) return;
    try {
      storage.validate(view);
      let uid = view.uid;
      if (!uid) {
        const targetCurrent = () => owner.isConnected && (!currentReport || currentReport()) &&
          live.current.sampleId === sampleId &&
          live.current.replace === replace && owner.closest("dialog")?.open !== false;
        const current = () => targetCurrent() && live.current.catalogs === catalogs;
        if (!await askConfirmation(
          l("Add a permanent ID to this older view to link it?", "为此旧视图保存永久编号以建立链接？"),
          { zh, owner, title: l("Link saved view", "链接已存视图"), action: l("Add ID", "添加编号") },
        ) || !current()) return;
        // Keep the triggering select focusable until the confirmation closes.
        wait(true);
        storage.validate(view);
        uid = newViewId();
        await storage.commit(storage.views.map((v) => (v === view ? { ...v, uid } : v)), current);
        // Committing refreshes the catalog itself. The insertion target must still be the same.
        if (!targetCurrent()) return;
      }
      bind({ saved: catalog.source.saved, scope: catalog.linked, uid });
    } catch (e) {
      error(e instanceof Error ? e.message : String(e));
      registry.reload();
    } finally {
      wait(false);
    }
  };
  const title = replace ? l("Replace table", "替换统计表") : l("Insert statistical table", "插入统计表");
  return (
    <select
      aria-label={title}
      className="rt-add"
      value=""
      disabled={waiting || !catalogs?.length}
      onChange={(e) => void choose(Number(e.target.value), e.currentTarget)}
    >
      <option disabled value="">
        {replace ? l("Replace", "替换表") : l("Stats table", "统计表")}
      </option>
      {choices.map(({ catalog, view }, i) => (
        <option key={i} value={i}>
          {view ? l("Linked", "链接表") + " · " + view.name : l("New report table", "新建独立表")} ·{" "}
          {catalog.label}
        </option>
      ))}
      {catalogs?.some((c) => !c.storage) && (
        <option disabled>{l("Saved views unavailable", "已存视图不可用")}</option>
      )}
    </select>
  );
}

function Warning({ text, pending = false }: { text: string; pending?: boolean }) {
  return (
    <div
      data-report-blocked={pending ? "pending" : "unavailable"}
      className={pending ? "report-data" : "report-missing"}
    >
      {text}
    </div>
  );
}
export function ReportTableItem({ registry, item }: { registry: Registry; item: ReportItem }) {
  const { catalogs, l } = registry;
  const draft = useMemo(() => resolveTable(registry, item.table), [catalogs, item.table]);
  if (!catalogs) return <Warning pending text={l("Reading tables…", "正在读取表格…")} />;
  if (!draft?.initial)
    return (
      <Warning
        text={l(
          "Source changed, missing or incompatible. Replace the table.",
          "来源已更改、缺失或不兼容。请替换统计表。",
        )}
      />
    );
  return <DataGrid registry={registry} draft={draft} settings={draft.initial} item={item} />;
}
function DataGrid({
  registry,
  draft,
  settings,
  item,
}: {
  registry: Registry;
  draft: TableDraft;
  settings: TableSettings;
  item: ReportItem;
}) {
  const { l, zh } = registry;
  const { catalog, view } = draft;
  const key = catalog.source.saved ? "" : reportReadKey(settings);
  const [ready, setReady] = useState<{ catalog: Catalog; key: string; value: BatchSource | string }>();
  useEffect(() => {
    if (!key) return;
    let active = true;
    catalog.read(key).then(
      (value) => {
        if (active) setReady({ catalog, key, value });
      },
      (e) => {
        if (active) setReady({ catalog, key, value: String(e instanceof Error ? e.message : e) });
      },
    );
    return () => {
      active = false;
    };
  }, [catalog, key]);
  const source = key
    ? ready?.catalog === catalog && ready.key === key
      ? ready.value
      : undefined
    : catalog.source;
  const table = useMemo(() => {
    if (!source || typeof source === "string") return source;
    try {
      const title = [
        view ? l("Linked", "链接表") + " · " + view.name : l("Report table", "独立表"),
        catalog.label,
      ].join(" · ");
      return projectedTable(source, settings, l, analysisOptions().decimals, title, item.columns);
    } catch (e) {
      return e instanceof Error ? e.message : l("Invalid statistics", "统计无效");
    }
  }, [draft, source, item.columns]);
  if (!table) return <Warning pending text={l("Computing table…", "正在计算统计表…")} />;
  if (typeof table === "string") return <Warning text={table} />;
  const end = Math.min(table.rows.length, item.start + item.limit);
  if (item.start >= end) return <Warning text={l("Check the first row.", "请调整起始行。")} />;
  const total = table.rows.length;
  const name = item.start + 1 + "–" + end + " / " + total + " · " + table.name;
  return <TableFrame item={item} table={{ ...table, name }} zh={zh} />;
}

// Short labels wrap within the table. If the rendered rows exceed the box,
// prompt the editor to adjust the selection before producing a clipped print.
export function TableFrame({ item, table, zh, total }: { item: ReportItem; table: ReportTable; zh: boolean; total?: number }) {
  const frame = useRef<HTMLDivElement>(null);
  const [overflow, change] = useState(false);
  useLayoutEffect(() => {
    const node = frame.current?.querySelector<HTMLElement>(".report-data");
    if (!node) {
      change(false);
      return;
    }
    const check = () => {
      if (node.clientHeight) change(node.scrollHeight > node.clientHeight + 2);
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(node);
    const content = node.querySelector("table");
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [item, table]);
  return (
    <div
      className="rt-frame"
      data-rt-total={total ?? table.rows.length}
      data-report-blocked={overflow ? "overflow" : undefined}
    >
      <ReportGrid table={table} item={item} zh={zh} />
      {overflow && (
        <span className="report-missing">
          {zh ? "表格溢出，请增高或减少行数。" : "Table overflow. Increase height or show fewer rows."}
        </span>
      )}
    </div>
  );
}

export function ReportTableEdit({
  registry,
  draft,
  close,
  accept,
}: {
  registry: Registry;
  draft: TableDraft;
  close: () => void;
  accept: (ref: TableBinding) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const { catalog, view } = draft;
  const { l, workspace: w, fitRecords, setting, session } = registry;
  const { source, storage } = catalog;
  const { info, pending, status } = useTableInfo(w, registry.snapshot, !source.saved);
  const [busy, saving] = useState(false);
  const [error, fail] = useState("");
  const stats = useBatchStatistics(w.samples, w, !source.saved, l);
  const current = useMemo(
    () =>
      source.saved ? source : liveSource(w.samples, w, stats.results, stats.cancelled, fitRecords, setting, info),
    [source, w, stats.results, stats.cancelled, fitRecords, setting, info],
  );
  // Keep the original view manager while editing. validate/commit reject
  // concurrent changes instead of overwriting a newer version in another tab.
  const apply = async (settings: TableSettings) => {
    if (busy) return;
    try {
      saving(true);
      if (!registry.catalogs?.some((c) => c.independent === catalog.independent))
        throw Error(l("Source changed. Reopen this table.", "来源已更改，请重新打开。"));
      const checked = loadSettings(saveSettings(current, settings), current, "table", l);
      if (checked.type !== "table") throw Error();
      const saved = source.saved;
      if (view) {
        if (!view.uid || !storage) throw Error();
        storage.validate({ ...view, settings: checked });
        await storage.commit(storage.views.map((v) => (v === view ? { ...v, settings: checked } : v)));
        accept({ saved, scope: catalog.linked, uid: view.uid });
      } else accept(parseBinding({ saved, scope: catalog.independent, settings: checked }));
      close();
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
      saving(false);
    }
  };
  const label = view
    ? l("Update source & return", "更新来源并返回")
    : draft.target
      ? l("Apply to report", "应用到报告")
      : l("Insert table", "插入表格");
  const title = view
    ? l("Edit source table", "编辑来源表") + " · " + view.name
    : l("Report table", "独立统计表");
  return createPortal(
    <dialog
      className="batch-analysis bt-dialog rt-editor"
      ref={dialog}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) close();
      }}
    >
      <header>
        <b>{title}</b>
        <span>{catalog.label}</span>
        <button disabled={busy} onClick={close}>
          {l("Cancel", "取消")}
        </button>
      </header>
      <p className="bt-note">
        {view
          ? l(
              "Updating changes the saved view and all linked reports. Report undo does not revert the source.",
              "更新会修改已存视图和全部链接，报告撤销不影响来源。",
            )
          : l(
              "Report only. Templates include filters, formulas and column names.",
              "仅修改报告。模板将含筛选、公式与列名。",
            )}{" "}
        · {l("Checked rows only", "仅使用勾选行")}
      </p>
      {error && <p role="alert">{error}</p>}
      {!source.saved && stats.view}
      {status(l)}
      <ViewScope.Provider value={{ session, scope: catalog.scope }}>
        <main hidden={pending}>
          <BatchTable
            source={current}
            nodes={source.saved ? undefined : w.experiment_hierarchy?.nodes}
            request={source.saved ? undefined : stats.controller}
            newTable
            l={l}
            report={{ initial: draft.initial, label, busy, apply }}
          />
        </main>
      </ViewScope.Provider>
    </dialog>,
    document.body,
  );
}
