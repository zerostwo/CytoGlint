import BatchColumnTabs from "./BatchColumnTabs";
import { columnScope } from "./batch-column-options";
import { gainStar, gainTitle } from "./gain-indicator";
import { markedColumns } from "./batch-gain";
import { TableDefaultsContext } from "./TablePreferences";
import BatchTableOptions from "./BatchTableOptions";
import { newTableColumns } from "./new-table-columns";
import { tableDefaults } from "./table-defaults";
import { BatchRowFilter } from "./BatchTableActions";
import { liveRowFilters } from "./batch-row-scopes";
import { batchPageSize } from "./batch-navigation";
import { BatchSources, useBatchGrid } from "./BatchGrid";
import BatchGridMenu from "./BatchGridMenu";
import {
  StatisticsCopyHeader,
  copyIncludesHeaders,
  statisticsCopyHint,
  statisticsCopyKeys,
} from "./statistics-copy";
import BatchMultiFields from "./BatchMultiFields";
import { dependentNames } from "./batch-column-draft";
import "./styles/BatchColumnEditor.css";
import { ViewScope } from "./BatchViews";
import {
  columnPrefs,
  moveGridColumns,
  gridColumnOrder,
  gridText,
  metadataColumn,
  sourceItems,
  matchingRows,
  includeNamedFits,
  nextField,
  type SourceItem,
} from "./batch-grid";
import { acceptsTableDrop, tableDropItem, tableGateItem, type FitPlotSources } from "./batch-table-drop";
import { tableFieldEdit } from "./batch-table-edit";
import { useTableGateTarget } from "./gate-drop";
import type { ExperimentNode } from "./types";
import { maxFields } from "./batch-statistics";
import { formulaLimit, compileFormulas, type Formula } from "./batch-formula";
import { useMemo, useContext } from "react";
import { analysisOptions } from "./analysis-options";
import { extraRank, rankId, validAliases, type Alias } from "./batch-extras";
import BatchPercentile from "./BatchPercentile";
import { Copy, Eye, EyeOff, ListChecks, ListTree, Pencil, Trash2, X } from "lucide-react";
import { isFitMode, fitSeries, type FitMode } from "./batch-fits";
import { useLayoutEffect } from "react";
import type { TableSettings } from "./batch-settings";
import { tableColumns, tableSelection, tableRequests, displayTableCell } from "./report-tables";
import BatchSettingsFile from "./BatchSettingsFile";
import BatchFormulaEditor from "./BatchFormulaEditor";
import BatchChannelPicker from "./BatchChannelPicker";
import { type ChannelField, fieldInputs, fieldId, parameterNames } from "./batch-statistics";
import { useStatisticsRequest, type StatisticsRequest } from "./BatchStatistics";
import { useState, useRef, useEffect } from "react";
import { ArrowDown, ArrowUp, Clipboard, Columns3, Download } from "lucide-react";
import { formatNumber } from "./display-number";
import { saveBatchFile } from "./batch-file-output";
import {
  delimited,
  gateNames,
  plateNames,
  tableData,
  type BatchSource,
  type ColumnCopy,
  type Label,
  type Metric,
  type Mode,
} from "./batch-data";

const context = (mode: Mode, metric: Metric) =>
  mode === "gates" || mode === "specimens" ? mode + "-" + metric : mode;

export default function BatchTable({
  source,
  nodes,
  fitPlots,
  request,
  initialFit,
  newTable,
  docked = false,
  busy = false,
  onShowFits,
  report,
  l,
}: {
  source: BatchSource;
  nodes?: ExperimentNode[];
  fitPlots?: FitPlotSources;
  request?: StatisticsRequest;
  initialFit?: FitMode;
  newTable?: boolean;
  docked?: boolean;
  busy?: boolean;
  onShowFits?: () => void;
  report?: { initial?: TableSettings; label: string; busy: boolean; apply: (s: TableSettings) => void };
  l: Label;
}) {
  const tableScroll = useRef<HTMLElement>(null);
  const [mode, setMode] = useState<Mode>(initialFit ?? (newTable ? "samples" : "rows"));
  const [sources, setSources] = useState(false);
  const [removed, hideRows] = useState(new Set<string>());
  const [autoAdd, setAuto] = useState(true);
  const [duplicate, setDuplicate] = useState<Record<string, ColumnCopy[]>>({});
  const [multi, setMulti] = useState<"add" | "change">();
  const [formulaId, setFormulaId] = useState<string>();
  const [draftMetrics, setDraftMetrics] = useState<string[]>([]);
  const multiTrigger = useRef<HTMLButtonElement>(null);
  const formulaTrigger = useRef<HTMLButtonElement>(null);
  const [series, setSeries] = useState("");
  const [validOnly, setValidOnly] = useState(false);
  const [metric, setMetric] = useState<Metric>("count");
  const [query, setQuery] = useState("");
  const [plate, setPlate] = useState("");
  const [gate, setGate] = useState("");
  const [parameter, setParameter] = useState("");
  const [page, setPage] = useState(0);
  const [picker, setPicker] = useState(false);
  const [extra, setExtra] = useState<Record<string, ChannelField[]>>({});
  const [showColumns, toggleColumns] = useState(false);
  const [shown, setShown] = useState<string[]>();
  const [sort, setSort] = useState<{ id: string; dir: 1 | -1 }>();
  const [excluded, setExcluded] = useState(new Set<string>());
  const anchor = useRef<string | undefined>(undefined);
  const [summary, setSummary] = useState(false);
  const [only, setOnly] = useState(false);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [editing, edit] = useState(false);
  const [custom, setCustom] = useState<Record<string, Formula[]>>({});
  const contextKey = context(mode, metric);
  const formulas = custom[contextKey] ?? [];
  const fields = extra[contextKey] ?? [];
  const copies = duplicate[contextKey] ?? [];
  const [ranks, setRanks] = useState<number[]>([]);
  const [text, setText] = useState("");
  const [namesByKey, rename] = useState<Record<string, Alias[]>>({});
  const [editingName, setEditingName] = useState<Alias>();
  const decimals = analysisOptions().decimals;
  const channelRanks = mode === "channels" ? ranks : [];
  const fitting = isFitMode(mode);
  const specimen = mode === "specimens";
  const seriesOptions = isFitMode(mode) ? fitSeries(source, mode, l) : [];
  const {
    columns: schema,
    rows,
    inputs,
  } = useMemo(
    () => tableData({ source, l, fields, series, ranks: channelRanks, copies }, mode, metric, formulas),
    [source, l, extra, series, ranks, duplicate, mode, metric, custom],
  );
  const original = useMemo(() => newTable && !report
    ? newTableColumns(schema, source, mode) : schema, [schema, newTable, report, source, mode]);
  const previousOwners = useRef<{ specimen: boolean; ids: Set<string> }>(undefined);
  useLayoutEffect(() => {
    if (source.saved || report) return;
    const ids = new Set(source.samples.flatMap(s => specimen ? s.specimenId ? [s.specimenId] : [] : [s.id]));
    const prior = previousOwners.current;
    previousOwners.current = { specimen, ids };
    if (!prior || prior.specimen !== specimen ||
        (prior.ids.size === ids.size && [...ids].every(id => prior.ids.has(id)))) return;
    const next = liveRowFilters(rows, prior.ids, specimen, autoAdd, removed, excluded);
    hideRows(next.hidden);
    setExcluded(next.unchecked);
    setMessage("");
  }, [source, specimen, report]);
  const viewScope = useContext(ViewScope);
  const prefs = columnPrefs(viewScope?.session ?? source, source, mode);
  // Saved tables and per-experiment defaults take precedence. Browser
  // preferences never capture an alias entered inside a project.
  const configured = useContext(TableDefaultsContext);
  const fallback = useMemo(() => tableDefaults(original, source.saved, configured),
    [original, source.saved, configured]);
  const metadata = prefs.value ?? fallback;
  const activeNames = namesByKey[contextKey] ?? metadata.aliases;
  const originalById = new Map(original.map((c) => [c.id, c]));
  const matching = activeNames.filter((a) => originalById.has(a.id));
  const aliases = validAliases(matching, original) ? matching : [];
  const columns = tableColumns(original, aliases, copies, decimals);
  const nameColumn = editingName && originalById.get(editingName.id);
  const proposed = !editingName
    ? []
    : [
        ...aliases.filter((a) => a.id !== editingName.id),
        ...(editingName.name.trim() && editingName.name.trim() !== nameColumn?.name
          ? [{ id: editingName.id, name: editingName.name.trim() }]
          : []),
      ];
  const validName = validAliases(proposed, original);
  const nameTrigger = useRef<HTMLButtonElement | null>(null);
  const closeName = () => {
    setEditingName(undefined);
    const trigger = nameTrigger.current;
    nameTrigger.current = null;
    if (!trigger) toggleColumns(false);
    (trigger?.isConnected ? trigger : tableScroll.current)?.focus({ preventScroll: true });
  };
  const changeName = () => {
    if (validName) {
      rename({ ...namesByKey, [contextKey]: proposed });
      closeName();
    }
  };
  const openName = (id: string, trigger?: HTMLButtonElement) => {
    nameTrigger.current = trigger ?? null;
    setMulti(undefined);
    setEditingName({ id, name: aliases.find((a) => a.id === id)?.name ?? "" });
    edit(false);
    setPicker(false);
    toggleColumns(true);
  };
  const defaults = columns.filter((c) =>
    metadataColumn(c.id) ? metadata.visible.includes(c.id) : !c.hidden,
  );
  const visible = (
    shown ?? (defaults.length ? defaults : columns.filter((c) => c.id === "events")).map((c) => c.id)
  ).flatMap((id) => columns.filter((c) => c.id === id));
  const ids = visible.map((c) => c.id);
  // Global defaults can hide columns while this table is still open.
  const visibleKey = JSON.stringify(ids);
  const dragColumn = useRef<{ id: string; order: string } | null>(null);
  const lastOrder = useRef<{ context: string; ids: string[] } | null>(null);
  const allIds = columns.map((c) => c.id);
  const order = gridColumnOrder(allIds, ids,
    lastOrder.current?.context === contextKey ? lastOrder.current.ids : []);
  useLayoutEffect(() => { lastOrder.current = { context: contextKey, ids: order }; });
  // Most layouts (including moved visible columns) round-trip through shown
  // alone. Only store an order when hiding a column would lose its position.
  const implicit = gridColumnOrder(allIds, ids, []);
  const hidden = columns.filter(c => !ids.includes(c.id));
  const showHidden = (id: string) => {
    const next = order.filter(k => id === "*" || k === id || ids.includes(k));
    setShown(next);
    if (id === "*") return;
    requestAnimationFrame(() => {
      tableScroll.current?.querySelector('th[data-bt-col="' + next.indexOf(id) + '"]')
        ?.scrollIntoView({block: "nearest", inline: "center"});
    });
  };
  // Keep the sample/specimen label visible when scrolling across statistics.
  // The row selector also contains summary labels and can grow with pagination.
  const pinIdentity = ids[0] === (specimen ? "group" : "sample");
  useLayoutEffect(() => {
    const el = tableScroll.current;
    const selector = el?.querySelector("thead th");
    if (!el || !selector || !pinIdentity) return;
    const update = () => el.style.setProperty("--bt-first", selector.getBoundingClientRect().width + "px");
    const observer = new ResizeObserver(update);
    observer.observe(selector);
    update();
    return () => observer.disconnect();
  }, [pinIdentity]);
  const channelIds = channelRanks.map(rankId);
  const settings: TableSettings = {
    type: "table",
    copies: copies.length ? copies : undefined,
    autoAdd: source.saved ? undefined : autoAdd,
    knownSpecimens: specimen && !autoAdd ? rows.map((r) => r.sample.specimenId!) : undefined,
    removed: removed.size ? [...removed] : undefined,
    ranks: channelRanks.length ? channelRanks : undefined,
    aliases: aliases.length ? aliases : undefined,
    formulas,
    fields,
    parameter,
    mode,
    metric,
    plate,
    query,
    gate,
    shown: ids,
    columnOrder: order.some((id, i) => id !== implicit[i]) ? order : undefined,
    sort,
    only,
    summary,
    series: fitting ? series : undefined,
    validOnly: fitting ? validOnly : undefined,
    excluded: [...excluded],
  };
  useLayoutEffect(() => {
    if (!report) viewScope?.draft?.capture(settings);
  });
  const required = tableRequests(settings);
  const pending = useStatisticsRequest(request, editing ? [...required, ...draftMetrics] : required);
  const names = gateNames(source.samples);
  const plates = plateNames(source.samples);
  const { ordered, selected, valid, mixed, footer } = tableSelection(rows, visible, settings, pending, l);
  const shownRows = only ? selected : ordered;
  const zh = l("en", "zh") === "zh";
  // In channel-row tables the header is generic. Only mark explicit parameter columns.
  const marked = new Set([...markedColumns(shownRows)].filter((id) => id.startsWith("stat:")));
  const summaryMarks = footer.length ? markedColumns(valid) : new Set<string>();
  const size = batchPageSize;
  const lastPage = Math.max(0, Math.ceil(shownRows.length / size) - 1);
  const at = Math.min(page, lastPage);
  const grid = useBatchGrid(tableScroll, shownRows, visible, l, pending, setMessage, at, setPage);
  const withHeader = useContext(StatisticsCopyHeader);
  const copyHint = statisticsCopyHint(zh, withHeader);
  const canCopy = !pending && !grid.dragging && (grid.active || !!selected.length);
  const selectedCols = new Set(grid.selectedCols);
  const selectedFields = fields.filter((f) => selectedCols.has(fieldId(f)));
  const single = grid.selectedCols.length === 1 ? originalById.get(grid.selectedCols[0]) : undefined;
  const items = useMemo(() => sourceItems(source, nodes ?? [], mode, l), [nodes, source, mode, l]);
  const sourceMatches = useMemo(
    () => new Map((sources ? items : []).map((item) => [item, matchingRows(rows, item, mode)])),
    [items, rows, sources, mode],
  );
  const gateColumns = mode === "samples" || specimen;
  useEffect(() => {
    grid.clear();
    setMulti(current => current === "change" ? undefined : current);
  }, [mode, metric, query, plate, gate, parameter, only, series, validOnly, shown, removed, visibleKey]);
  useEffect(() => setPage(0), [mode, query, plate, gate, parameter, sort, only, series, validOnly]);
  // Shift ranges can span pages, but not different filters or sort orders.
  useLayoutEffect(() => {
    anchor.current = undefined;
  }, [mode, query, plate, gate, parameter, sort, only, series, validOnly, removed]);
  const setIncluded = (list: typeof rows, value: boolean) => {
    grid.clear();
    const next = new Set(excluded);
    for (const r of list)
      if (value) next.delete(r.id);
      else next.add(r.id);
    setExcluded(next);
    setMessage("");
  };
  const move = (from: number, to: number) => {
    if (!Number.isInteger(from) || from < 0 || from >= ids.length) return;
    const order = ids.slice();
    order.splice(to, 0, ...order.splice(from, 1));
    setShown(order);
  };
  const canExport = !saving && !pending && !grid.dragging;
  const canExportRows = canExport && grid.selectedRows.length > 0;
  const canExportCells = canExport && grid.active && grid.selection?.kind !== "rows";
  const saveCSV = async (suffix: "" | "highlighted" | "selection", text: () => string | undefined) => {
    if (saving) return;
    const name = [source.saved ? "NCF" : "workspace", mode, ...(suffix ? [suffix] : []), "statistics.csv"].join("-");
    setMessage("");
    setSaving(true);
    try {
      const result = await saveBatchFile(name, () => {
        const data = text();
        if (data === undefined) throw Error("Empty CSV selection");
        return new Blob([data], { type: "text/csv;charset=utf-8" });
      });
      if (result === "busy") setMessage(l("Another export is in progress.", "其他文件正在导出。"));
    } catch {
      setMessage(l("Could not save CSV. Try again.", "CSV 保存失败，请重试。"));
    } finally {
      setSaving(false);
    }
  };
  const exportCells = () => {
    const selection = grid.selection;
    if (!canExportCells || !selection) return;
    void saveCSV("selection", () => gridText(shownRows, visible, selection, true, ","));
  };
  const output = async (csv: boolean, headers = true, highlighted = false) => {
    if (highlighted && !canExportRows) return;
    const records = highlighted ? shownRows.filter((r) => grid.selection?.rows.has(r.id)) : selected;
    // Summary values describe the checked rows, not the independent highlight.
    const totals = highlighted ? [] : footer;
    const text = () => delimited(
      [
        ...(csv || headers ? [[l("Source", "数据来源"), ...visible.map((c) => c.name)]] : []),
        ...records.map((r) => [source.id, ...visible.map((c) => r.cells[c.id])]),
        ...totals.map((row) => [l("Selected rows", "已选行") + " · " + row.title, ...row.cells]),
      ],
      csv ? "," : "\t",
    );
    if (!csv) return grid.write(text(), String(selected.length));
    return saveCSV(highlighted ? "highlighted" : "", text);
  };
  const copyCells = (headers: boolean) => {
    if (canCopy) void (grid.active ? grid.copy(headers) : output(false, headers));
  };
  const copyTable = (event: React.MouseEvent | React.KeyboardEvent) =>
    copyCells(copyIncludesHeaders(withHeader, event));
  const resetColumns = (base: typeof metadata) => {
    lastOrder.current = null;
    setShown(undefined);
    const next = { ...namesByKey };
    const authored = aliases.filter((a) => !metadataColumn(a.id));
    // A reset table should follow later changes in Statistical Table Options.
    // Keep custom statistic labels and never overwrite a loaded view implicitly.
    if (authored.length) next[contextKey] = [...authored, ...base.aliases];
    else delete next[contextKey];
    rename(next);
    if (sort && metadataColumn(sort.id) && !base.visible.includes(sort.id)) setSort(undefined);
  };
  const changeMode = (value: Mode) => {
    lastOrder.current = null;
    anchor.current = undefined;
    setMode(value);
    hideRows(new Set());
    setAuto(true);
    setMulti(undefined);
    setFormulaId(undefined);
    grid.clear();
    setEditingName(undefined);
    setSeries("");
    setValidOnly(false);
    if (value === "specimens") setPlate("");
    edit(false);
    setShown(undefined);
    setSort(undefined);
    setExcluded(new Set());
    setOnly(false);
    setGate("");
    setParameter("");
    setPicker(false);
    setMessage("");
  };
  const closeTools = () => {
    edit(false);
    setFormulaId(undefined);
    setPicker(false);
    toggleColumns(false);
    setEditingName(undefined);
    setMulti(undefined);
    setMessage("");
  };
  const scrollEnd = () =>
    requestAnimationFrame(() => {
      if (tableScroll.current) tableScroll.current.scrollLeft = tableScroll.current.scrollWidth;
    });
  const changeRows = (list: typeof rows, include: boolean, expanded?: ReturnType<typeof includeNamedFits>) => {
    const next = new Set(expanded?.hidden ?? removed);
    const before = next.size;
    list.forEach((r) => (include ? next.delete(r.id) : next.add(r.id)));
    hideRows(next);
    grid.clear();
    if (include) {
      setQuery("");
      setGate("");
      setParameter("");
      setPlate("");
      setOnly(false);
      if (!expanded) setValidOnly(false);
      setPage(0);
    }
    if (expanded) {
      setSeries("");
      setExcluded(expanded.excluded);
      setMessage(l("Matching fits across series", "跨系列匹配拟合") + " · " + list.length);
      return;
    }
    const changed = Math.abs(before - next.size);
    setMessage(include && !changed ? l("Already included", "已在表中") :
      (include ? l("Included", "已加入") : l("Removed from table", "已从表格移除")) + " · " + changed);
  };
  const addFields = (changes: ChannelField[], name?: string, stay = false) => {
    const fresh = changes.filter((f) => !fields.some((old) => fieldId(old) === fieldId(f)));
    if (fields.length + fresh.length > maxFields) {
      setMessage(l("Up to 64 custom columns.", "最多 64 个自定义列。"));
      return;
    }
    // Never invalidate all aliases by adding an automatically named column
    // that would shadow an existing alias.
    const proposedAliases = fresh.length === 1 && name?.trim()
      ? [...aliases, { id: fieldId(fresh[0]), name: name.trim() }]
      : aliases;
    if (!validAliases(proposedAliases, [...original, ...fieldInputs(fresh, source.saved, l)])) {
      setMessage(l("Choose a unique column name.", "请使用不重复的列名。"));
      return;
    }
    if (!stay) closeTools();
    if (proposedAliases !== aliases) rename({ ...namesByKey, [contextKey]: proposedAliases });
    setMessage("");
    setExtra({ ...extra, [contextKey]: [...fields, ...fresh] });
    setShown([...new Set([...ids, ...changes.map(fieldId)])]);
    scrollEnd();
  };
  const applyItem = (item: SourceItem, include: boolean) => {
    if (gateColumns && "gate" in item) {
      addFields([
        { gate: item.gate, metric: "parent", parameter: "", ...(specimen ? { sampleName: "" } : {}) },
      ]);
      return;
    }
    if (include && series && isFitMode(mode) && "fit" in item && item.mode === mode) {
      const all = tableData({ source, l }, mode, metric).rows;
      const wider = includeNamedFits(rows, all, item, removed, excluded);
      if (wider) return changeRows(wider.matches, true, wider);
    }
    const matches = matchingRows(rows, item, mode);
    if (!matches.length) return setMessage(l("No matching rows.", "无匹配行。"));
    if (include && mode === "gates" && "gate" in item && !ids.includes("gate:" + item.gate))
      showHidden("gate:" + item.gate);
    changeRows(matches, include);
  };
  const dropGateLabel = gateColumns ? l("Add parent % column", "添加占父群 % 列")
    : l("Include matching gate rows", "加入同名门的行");
  const dropItem = (item?: SourceItem) => {
    if (!item) return setMessage(l("Source mismatch.", "来源不匹配。"));
    applyItem(item, true);
  };
  useTableGateTarget(tableScroll, docked && !busy && !fitting ? {
    source, command: dropGateLabel,
    accept: (name) => dropItem(tableGateItem(items, name)),
  } : undefined);
  const canDrop = (e: React.DragEvent) => !busy && acceptsTableDrop(e.dataTransfer.types, source.saved, fitting);
  const hideColumns = (hiding: ReadonlySet<string>) => {
    setShown(ids.filter((id) => !hiding.has(id)));
    if (sort && hiding.has(sort.id)) setSort(undefined);
  };
  const hide = () => {
    hideColumns(selectedCols);
    closeTools();
  };
  const reads = useMemo(() => compileFormulas(formulas, inputs), [formulas, inputs]);
  const whyBlocked = (selected: Set<string>) => {
    const names = dependentNames(selected, formulas, reads, copies, columns);
    return names.length ? l("Used by ", "被以下列引用 · ") + names.join(", ") : "";
  };
  const blockedReason = whyBlocked(selectedCols);
  const blocked = !!blockedReason;
  const removable = (id: string) =>
    fields.some((f) => fieldId(f) === id) ||
    copies.some((c) => c.id === id) ||
    formulas.some((f) => f.id === id) ||
    channelIds.some((k) => k === id);
  const canDelete = grid.selectedCols.length > 0 && grid.selectedCols.every(removable) && !blocked;
  const remove = () => {
    if (grid.selectedRows.length) {
      changeRows(
        shownRows.filter((r) => grid.selection?.rows.has(r.id)),
        false,
      );
      return;
    }
    if (!canDelete) {
      setMessage(
        blocked
          ? blockedReason
          : l("Use Hide for built-in columns.", "内置列可以隐藏。"),
      );
      return;
    }
    closeTools();
    setExtra({ ...extra, [contextKey]: fields.filter((f) => !selectedCols.has(fieldId(f))) });
    setDuplicate({ ...duplicate, [contextKey]: copies.filter((c) => !selectedCols.has(c.id)) });
    setCustom({ ...custom, [contextKey]: formulas.filter((f) => !selectedCols.has(f.id)) });
    rename({ ...namesByKey, [contextKey]: aliases.filter((a) => !selectedCols.has(a.id)) });
    if (mode === "channels") setRanks(ranks.filter((n) => !selectedCols.has(rankId(n))));
    const next = ids.filter((id) => !selectedCols.has(id));
    setShown(next.length ? next : undefined);
    if (sort && selectedCols.has(sort.id)) setSort(undefined);
  };
  const clone = () => {
    const next = [...copies],
      stats = [...fields],
      calcs = [...formulas],
      added: string[] = [];
    const used = new Set(original.map((c) => c.id));
    const labels = new Set([...columns, ...original, ...formulas].map((c) => c.name.toLowerCase()));
    const unused = (prefix: string) => {
      let n = 1;
      while (used.has(prefix + n)) n++;
      used.add(prefix + n);
      return prefix + n;
    };
    for (const id of grid.selectedCols) {
      const field = fields.find((f) => fieldId(f) === id);
      const formula = formulas.find((f) => f.id === id);
      if (field) {
        const duplicate = nextField(field, used);
        stats.push(duplicate);
        added.push(fieldId(duplicate));
      } else if (formula) {
        const name = formula.name.slice(0, 54).trim();
        let n = 2;
        while (labels.has((name + " (" + n + ")").toLowerCase())) n++;
        const copy = { ...formula, id: unused("formula"), name: name + " (" + n + ")" };
        labels.add(copy.name.toLowerCase());
        calcs.push(copy);
        added.push(copy.id);
      } else {
        const copy = { id: unused("copy"), of: copies.find((d) => d.id === id)?.of ?? id };
        next.push(copy);
        added.push(copy.id);
      }
      if (next.length > 64 || stats.length > maxFields || calcs.length > formulaLimit) {
        setMessage(l("Column limit reached.", "已达到列数上限。"));
        return;
      }
    }
    closeTools();
    setExtra({ ...extra, [contextKey]: stats });
    setDuplicate({ ...duplicate, [contextKey]: next });
    setCustom({ ...custom, [contextKey]: calcs });
    setShown([...ids, ...added]);
    scrollEnd();
  };
  const canEdit = selectedCols.size > 0 && (!!single || selectedFields.length === selectedCols.size);
  const canHide = selectedCols.size > 0 && selectedCols.size < ids.length;
  const editColumns = () => {
    closeTools();
    if (selectedFields.length === selectedCols.size) setMulti("change");
    else if (single?.formula) {
      setFormulaId(single.id);
      edit(true);
    } else if (single) openName(single.id);
  };
  const changeFields = (values: ChannelField[], name?: string) => {
    try {
      const { replace, updated, names, calculations } = tableFieldEdit(
        fields, selectedFields, values, original, aliases, formulas, source.saved, l, name,
      );
      closeTools();
      setExtra({ ...extra, [contextKey]: updated });
      rename({ ...namesByKey, [contextKey]: names });
      setCustom({ ...custom, [contextKey]: calculations });
      if (sort) setSort({ ...sort, id: replace(sort.id) });
      setShown(ids.map(replace));
      tableScroll.current?.focus({ preventScroll: true });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  };
  function restore(s: TableSettings) {
    grid.clear();
    setMulti(undefined);
    setFormulaId(undefined);
    hideRows(new Set(s.removed ?? []));
    setAuto(s.autoAdd ?? true);
    setDuplicate({ ...duplicate, [context(s.mode, s.metric)]: s.copies ?? [] });
    setPicker(false);
    setEditingName(undefined);
    rename({ ...namesByKey, [context(s.mode, s.metric)]: s.aliases ?? [] });
    if (s.mode === "channels") setRanks(s.ranks ?? []);
    setExtra({ ...extra, [context(s.mode, s.metric)]: s.fields ?? [] });
    setParameter(s.parameter ?? "");
    setCustom({ ...custom, [context(s.mode, s.metric)]: s.formulas ?? [] });
    edit(false);
    setMode(s.mode);
    setSeries(s.series ?? "");
    setValidOnly(s.validOnly ?? false);
    setMetric(s.metric);
    setPlate(s.plate);
    setGate(s.gate);
    setQuery(s.query);
    // Do not let a previously open layout leak its slots into an old file.
    lastOrder.current = { context: context(s.mode, s.metric), ids: s.columnOrder ?? [] };
    setShown(s.shown);
    setExcluded(new Set(s.excluded));
    setOnly(s.only);
    setSummary(s.summary ?? false);
    setPage(0);
    anchor.current = undefined;
    setSort(s.sort);
    setMessage("");
    toggleColumns(false);
  }
  // Initialize once on entry. Asynchronous channel reads must not discard edits.
  useLayoutEffect(() => {
    if (report?.initial) restore(report.initial);
  }, []);
  const addingColumns = multi === "add" || (editing && !formulaId);
  const columnKey = useMemo(() => addingColumns ? columnScope(source, contextKey) : "",
    [addingColumns, source, contextKey]);
  const statisticsEditor = (
    <BatchMultiFields
      key={multi === "change" ? JSON.stringify(grid.selectedCols) : "add"}
      l={l}
      source={source}
      fields={fields}
      specimen={specimen}
      editing={multi === "change" ? selectedFields : []}
      otherMetrics={channelIds}
      initialName={multi === "change" && single ? aliases.find((a) => a.id === single.id)?.name ?? "" : undefined}
      columns={columns}
      apply={multi === "change" ? changeFields : (changes, name) => addFields(changes, name, true)}
      close={() => {
        setMulti(undefined);
        (multi === "add" ? multiTrigger : tableScroll).current?.focus({ preventScroll: true });
      }}
    />
  );
  const formulaEditor = (
    <BatchFormulaEditor
      key={JSON.stringify([formulaId, formulas.length])}
      initialId={formulaId}
      columns={columns}
      requestMetrics={editing ? setDraftMetrics : undefined}
      pending={pending}
      l={l}
      otherMetrics={channelIds}
      aliases={aliases}
      formulas={formulas}
      inputs={specimen ? inputs : inputs.filter((i) => !i.id.startsWith("stat:"))}
      fields={fields}
      source={specimen ? undefined : source}
      exampleSample={specimen ? undefined : (only ? selected : ordered)[0]?.sample}
      example={
        fitting && (only ? selected : ordered)[0]?.fitStatus !== "ok"
          ? undefined
          : (only ? selected : ordered)[0]?.cells
      }
      onClose={() => {
        edit(false);
        (formulaId ? tableScroll : formulaTrigger).current?.focus({ preventScroll: true });
      }}
      onChange={(next, referenced) => {
        const fresh = referenced.filter((f) => !fields.some((old) => fieldId(old) === fieldId(f)));
        if (fresh.length) setExtra({ ...extra, [contextKey]: [...fields, ...fresh] });
        const nextIds = ids.filter(
          (id) => !formulas.some((f) => f.id === id) || next.some((f) => f.id === id),
        );
        nextIds.push(...fresh.map(fieldId));
        for (const f of next) if (!formulas.some((old) => old.id === f.id)) nextIds.push(f.id);
        setCustom({ ...custom, [contextKey]: next });
        setShown(nextIds.length ? nextIds : undefined);
        if (sort && !nextIds.includes(sort.id)) setSort(undefined);
        const added = next.length > formulas.length;
        const keepOpen = added && next.length < formulaLimit;
        setFormulaId(undefined);
        edit(keepOpen);
        setMessage("");
        if (added) scrollEnd();
        if (!keepOpen) tableScroll.current?.focus({ preventScroll: true });
      }}
    />
  );
  return (
    <>
      <div className="bt-tools bt-table-filters">
        <select
          aria-label={l("Table type", "表格类型")}
          value={mode}
          onChange={(e) => changeMode(e.target.value as Mode)}
        >
          <option value="samples">{l("Default · Samples", "默认 · 样本表")}</option>
          <option value="rows">{l("Gate column", "门列")}</option>
          {!source.saved && (
            <>
              <option value="cycle">{l("Cell cycle results", "细胞周期结果")}</option>
              <option value="proliferation">{l("Proliferation results", "增殖结果")}</option>
              <option value="specimens">{l("Specimen table", "标本表")}</option>
            </>
          )}
          <optgroup label={l("Additional layouts", "更多布局")}>
            <option value="gates">{l("Gates as columns", "门为列")}</option>
            <option value="channels">{l("Channel statistics", "通道统计")}</option>
          </optgroup>
        </select>
        {mode === "gates" || specimen ? (
          <select
            aria-label={l("Measurement", "统计量")}
            value={metric}
            onChange={(e) => {
              setMetric(e.target.value as Metric);
              setMulti(undefined);
              setEditingName(undefined);
              setShown(undefined);
              setSort(undefined);
              edit(false);
            }}
          >
            <option value="count">{l("Count", "事件数")}</option>
            <option value="parent">{l("Parent %", "占父群 %")}</option>
            <option value="grandparent">{l("Grandparent %", "占上两级 %")}</option>
            <option value="total">{l("Total %", "占总群 %")}</option>
          </select>
        ) : (
          mode !== "samples" && (
            <select
              aria-label={l("Filter gate", "筛选门")}
              value={gate}
              onChange={(e) => setGate(e.target.value)}
            >
              <option value="">{l("All populations", "所有群体")}</option>
              <option value="all">{l("All events", "全部事件")}</option>
              {names.map((n) => (
                <option key={n} value={"#" + n}>
                  {n}
                </option>
              ))}
            </select>
          )
        )}
        {(mode === "channels" || fitting) && (
          <select
            value={parameter}
            aria-label={l("Filter channel", "筛选通道")}
            onChange={(e) => setParameter(e.target.value)}
          >
            <option value="">{l("All channels", "全部通道")}</option>
            {(fitting
              ? Array.from(new Set(seriesOptions.map((o) => o.fit.parameter)))
              : parameterNames(source)
            ).map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        )}
        {!specimen && plates.length > 0 && (
          <select
            aria-label={l("Filter plate", "筛选孔板")}
            value={plate}
            onChange={(e) => setPlate(e.target.value)}
          >
            <option value="">{l("All plates", "全部孔板")}</option>
            {plates.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        )}
        <input
          type="search"
          aria-label={l("Search rows", "搜索行")}
          value={query}
          placeholder={l("Sample, well, gate…", "样本、孔位、门…")}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          aria-expanded={showColumns}
          onClick={() => {
            setMulti(undefined);
            edit(false);
            setPicker(false);
            setEditingName(undefined);
            toggleColumns(!showColumns);
          }}
        >
          <Columns3 size={13} />
          {l("Columns", "列")} ({ids.length})
        </button>
        <button
          aria-expanded={picker}
          onClick={() => {
            setMulti(undefined);
            setFormulaId(undefined);
            toggleColumns(false);
            edit(false);
            setPicker(!picker);
          }}
        >
          + {specimen ? l("Statistic column", "统计列") : l("Channel column", "通道列")}
        </button>
        <button
          ref={formulaTrigger}
          aria-expanded={editing}
          onClick={() => {
            setMulti(undefined);
            setFormulaId(undefined);
            toggleColumns(false);
            setPicker(false);
            edit(!editing);
          }}
        >
          ƒx {l("Formula", "公式")}
        </button>
        <span className="bt-gap" />
        <button
          data-copy-table="batch"
          aria-label={grid.active ? l("Copy selection", "复制选区") : l("Copy", "复制")}
          title={(grid.active ? l("Copy selection", "复制选区") : l("Copy", "复制")) + " · " + copyHint.title}
          disabled={!canCopy}
          onClick={copyTable}
        >
          <Clipboard size={13} />
          {l("Copy", "复制")}
        </button>
        <span className="bt-csv">
          <button disabled={saving || pending || !selected.length || grid.dragging}
            title={l("Export checked rows", "导出勾选行") + " · " + selected.length}
            onClick={() => void output(true)}>
            <Download size={13} />
            CSV
          </button>
          <select className="bt-csv-options" value=""
            aria-label={l("CSV export range", "CSV 导出范围")}
            title={l("Export checked rows, highlighted rows or selected cells", "导出勾选行、高亮行或选中单元格")}
            disabled={!canExport || (!grid.active && !selected.length)}
            onChange={(e) => {
              if (e.target.value === "selection") exportCells();
              if (e.target.value === "rows") void output(true, true, true);
              if (e.target.value === "checked" && selected.length) void output(true);
            }}>
            <option value="" disabled>{l("CSV export range", "CSV 导出范围")}</option>
            <option value="checked" disabled={!selected.length}>
              {l("Checked rows", "勾选行")} · {selected.length}
            </option>
            <option value="rows" disabled={!canExportRows}>
              {l("Highlighted rows only", "仅高亮行")} · {grid.selectedRows.length}
              {!!footer.length && l(" (no summary)", "（不含汇总）")}
            </option>
            <option value="selection" disabled={!canExportCells}>
              {l("Selected cells only", "仅选中单元格")}
              {canExportCells && grid.selection && " · " + grid.selection.rows.size + " × " + grid.selection.columns.size}
            </option>
          </select>
        </span>
        <BatchTableOptions zh={zh} columns={original} saved={source.saved} />
      </div>
      {fitting && (
        <div className="bt-tools bt-fit-controls">
          <label>
            {l("Fit", "拟合")}
            <select
              aria-label={l("Filter fit", "筛选拟合")}
              value={series}
              onChange={(e) => {
                setSeries(e.target.value);
                hideRows(new Set());
                setExcluded(new Set());
                anchor.current = undefined;
              }}
            >
              <option value="">{l("All fits", "所有拟合")}</option>
              {seriesOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <input type="checkbox" checked={validOnly} onChange={(e) => setValidOnly(e.target.checked)} />
            {l("Valid only", "仅有效")}
          </label>
          {onShowFits && <button onClick={onShowFits}>{l("Manage fits", "管理拟合")}</button>}
          <small>
            {seriesOptions.length
              ? l("Valid selected fits", "已选有效拟合") + " " + valid.length + " / " + selected.length
              : l("No matching analyses in this workspace.", "当前工作区暂无此类分析。")}
            {mixed
              ? " · " + l("Summarize one series, one fit per sample.", "仅汇总同组且每样本唯一的拟合。")
              : ""}
          </small>
        </div>
      )}
      {specimen && (
        <p className="bt-note">
          {rows.length
            ? l(
                "One row per specimen. All = mean across samples. Missing or conflicting values and mixed absolute count units stay blank.",
                "按标本 ID 分行。全部取各样本统计值的平均，缺失、冲突或绝对计数单位不同时留空。",
              )
            : l(
                "No explicit specimens. Assign samples in Experiment manager.",
                "暂无已定义的标本，请在实验管理中分配样本。",
              )}
        </p>
      )}
      <div className="bt-tools bt-grid-tools">
        <button aria-expanded={sources}
          title={l("Row sources", "行来源") + " · " + (rows.length - removed.size) + "/" + rows.length}
          aria-label={l("Rows", "行来源") + " (" + (rows.length - removed.size) + "/" + rows.length + ")"}
          onClick={() => setSources(!sources)}>
          <ListTree size={13} />
          <span className="bt-multi-label">{l("Rows", "行来源")} ({rows.length - removed.size}/{rows.length})</span>
        </button>
        <BatchRowFilter groupGates={mode === "rows"} nodes={nodes} rows={rows} removed={removed} auto={source.saved ? undefined : autoAdd}
          specimen={specimen} l={l} apply={(hidden, automatic) => {
            hideRows(hidden);
            setAuto(automatic);
            setPage(0);
            setMessage("");
            grid.clear();
          }}/>
        <button type="button" className="bt-pick-many" aria-pressed={grid.multiple}
          disabled={grid.dragging} onClick={grid.toggleMultiple}
          aria-label={l("Select multiple rows or columns", "多选行或列")}
          title={l("Select multiple rows or columns", "多选行或列") + " · " +
            l("Click row numbers or column headers", "点选行号或表头")}>
          <ListChecks size={13}/>
          <span className="bt-multi-label">{l("Multi-select", "多选")}</span>
        </button>
        <button
          ref={multiTrigger}
          aria-expanded={multi === "add"}
          aria-label={l("Multiple columns", "批量添加列")}
          title={l("Multiple columns", "批量添加列")}
          onClick={() => {
            closeTools();
            if (multi !== "add") setMulti("add");
          }}
        >
          + <span className="bt-multi-label">{l("Multiple columns", "批量添加列")}</span>
        </button>
        <button
          disabled={!canEdit}
          aria-label={l("Edit", "编辑列")}
          aria-keyshortcuts="F2"
          title={l("Edit column", "编辑列") + " · F2"}
          onClick={editColumns}
        >
          <Pencil size={13} />
          {!docked && <span className="bt-range-label">{l("Edit", "编辑列")}</span>}
        </button>
        <button disabled={!selectedCols.size} onClick={clone}
          aria-label={l("Duplicate", "重复列")} title={l("Duplicate columns", "重复列")}>
          <Copy size={13} />
          {!docked && <span className="bt-range-label">{l("Duplicate", "重复列")}</span>}
        </button>
        <button disabled={!canHide} onClick={hide}
          aria-label={l("Hide", "隐藏列")} title={l("Hide columns", "隐藏列")}>
          <EyeOff size={13} />
          {!docked && <span className="bt-range-label">{l("Hide", "隐藏列")}</span>}
        </button>
        <label className="bt-show-columns" title={l("Show columns", "显示列")}>
          <Eye size={13} aria-hidden="true"/>
          <select aria-label={l("Show columns","显示列")} value="" disabled={!hidden.length}
            onChange={e => showHidden(e.target.value)}>
            <option value="" disabled>{l("Show columns", "显示列")}</option>
            <option value="*">{l("Show all columns", "显示全部列")}</option>
            {hidden.map(c => <option value={c.id} key={c.id}>{c.name}</option>)}
          </select>
        </label>
        <button
          className="bt-remove-range"
          disabled={grid.dragging || (!grid.selectedRows.length && !canDelete)}
          aria-label={grid.selectedRows.length ? l("Remove rows", "移除行") : l("Delete columns", "删除列")}
          title={
            grid.selectedRows.length ? l("Remove rows", "移除行") + " · Delete"
            : canDelete ? l("Delete columns", "删除列") + " · Delete"
            : blocked
              ? blockedReason
              : l("Built-in columns can be hidden", "内置列可以隐藏")
          }
          onClick={remove}
        >
          <Trash2 size={13} />
          {!docked && <span className="bt-range-label">{(grid.selectedRows.length ? l("Remove rows", "移除行") : l("Delete columns", "删除列"))}</span>}
        </button>
        <div className="bt-range-info">
          {grid.selection ? (
            <>
              <small title={copyHint.title} aria-live={grid.dragging ? "off" : "polite"}>
                {grid.selection.rows.size} × {grid.selection.columns.size}
              </small>
              <button type="button" title={l("Clear selection", "取消选区") + " · Esc"}
                aria-label={l("Clear selection", "取消选区")}
                onClick={() => {
                  grid.clear();
                  setMulti(undefined);
                  tableScroll.current?.focus({preventScroll:true});
                }}>
                <X size={13} />
              </button>
            </>
          ) : grid.multiple ? (
            <small>{l("Pick rows or headers", "点选行号或表头")}</small>
          ) : docked ? (
            <span className="bt-drop-guide">
              {fitting ? l("Drop fits or samples", "拖入拟合图或样本") : (source.saved ? "" : l("Drop samples · ", "拖入样本 · ")) + dropGateLabel}
            </span>
          ) : (
            <small>{l("Drag top to select", "拖表头上半部选列")}</small>
          )}
        </div>
      </div>
      {addingColumns ? (
        <BatchColumnTabs key={columnKey} l={l} active={editing ? "formula" : "statistics"}
          statistics={statisticsEditor} formula={formulaEditor}
          select={tab => {
            if ((tab === "formula") === editing) return;
            setMulti(tab === "statistics" ? "add" : undefined);
            edit(tab === "formula");
          }}
          close={() => {
            closeTools();
            (editing ? formulaTrigger : multiTrigger).current?.focus({preventScroll:true});
          }}/>
      ) : editing ? formulaEditor
        : multi === "change" && !!selectedFields.length && selectedFields.length === selectedCols.size
          ? statisticsEditor : null}
      {picker && (
        <BatchChannelPicker
          otherMetrics={channelIds}
          specimen={specimen}
          source={source}
          l={l}
          fields={fields}
          add={(f) => {
            setExtra({ ...extra, [contextKey]: [...fields, f] });
            setShown([...ids, fieldId(f)]);
            setMessage("");
            requestAnimationFrame(() => {
              if (tableScroll.current) tableScroll.current.scrollLeft = tableScroll.current.scrollWidth;
            });
          }}
        />
      )}
      {showColumns && (
        <div className="bt-tools bt-column-settings">
          {mode === "channels" && !source.saved && (
            <BatchPercentile
              l={l}
              text={text}
              set={setText}
              used={required}
              apply={(id) => {
                const n = extraRank(id);
                if (n !== undefined && !ranks.includes(n)) setRanks([...ranks, n]);
                if (!ids.includes(id)) setShown([...ids, id]);
                setText("");
                requestAnimationFrame(() => {
                  if (tableScroll.current) tableScroll.current.scrollLeft = tableScroll.current.scrollWidth;
                });
              }}
            />
          )}
          {editingName && nameColumn && (
            <>
              <label>
                {l("Column name", "列名")}
                <input
                  aria-label={l("Column name", "列名")}
                  maxLength={64}
                  autoFocus
                  value={editingName.name}
                  placeholder={nameColumn.name}
                  title={nameColumn.name}
                  onChange={(e) => setEditingName({ ...editingName, name: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Enter") changeName();
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      e.preventDefault();
                      closeName();
                    }
                  }}
                />
              </label>
              <button disabled={!validName} onClick={changeName}>
                {l("Apply", "应用")}
              </button>
              <button onClick={closeName}>{l("Cancel", "取消")}</button>
              <small>
                {validName
                  ? l("Leave blank to restore the original name.", "留空可恢复原列名。")
                  : l("Choose a unique column name.", "请使用不重复的列名。")}
              </small>
            </>
          )}
        </div>
      )}
      {showColumns && (
        <div className="bt-columns">
          {[...visible, ...columns.filter((c) => !ids.includes(c.id))].map((c) => {
            const i = ids.indexOf(c.id);
            const customColumn = fields.some((f) => fieldId(f) === c.id) || channelIds.some(k => k === c.id);
            const reason = customColumn ? whyBlocked(new Set([c.id])) : "";
            return (
              <div key={c.id}>
                <label data-bt-field={c.id}>
                  <input
                    type="checkbox"
                    checked={i >= 0}
                    disabled={i >= 0 && ids.length === 1}
                    onChange={(e) =>
                      e.target.checked ? showHidden(c.id) : hideColumns(new Set([c.id]))
                    }
                  />
                  {c.name}
                </label>
                {!c.formula && (
                  <button
                    title={l("Rename column", "重命名列")}
                    aria-label={l("Rename column", "重命名列") + " " + c.name}
                    onClick={(e) => openName(c.id, e.currentTarget)}
                  >
                    <Pencil size={11} />
                  </button>
                )}
                {customColumn && (
                  <button
                    aria-label={l("Remove column", "移除列") + " " + c.name}
                    disabled={!!reason}
                    title={reason || l("Remove column", "移除列")}
                    onClick={() => {
                      setExtra({ ...extra, [contextKey]: fields.filter((f) => fieldId(f) !== c.id) });
                      if (channelIds.some((k) => k === c.id))
                        setRanks(ranks.filter((n) => rankId(n) !== c.id));
                      rename({ ...namesByKey, [contextKey]: aliases.filter((a) => a.id !== c.id) });
                      setEditingName(undefined);
                      const remaining = ids.filter((id) => id !== c.id);
                      setShown(remaining.length ? remaining : undefined);
                      if (sort?.id === c.id) setSort(undefined);
                    }}
                  >
                    ×
                  </button>
                )}
                {i >= 0 && (
                  <>
                    <button
                      aria-label={l("Move earlier", "前移") + " " + c.name}
                      disabled={i === 0}
                      onClick={() => move(i, i - 1)}
                    >
                      ←
                    </button>
                    <button
                      aria-label={l("Move later", "后移") + " " + c.name}
                      disabled={i === ids.length - 1}
                      onClick={() => move(i, i + 1)}
                    >
                      →
                    </button>
                  </>
                )}
              </div>
            );
          })}
          <button onClick={() => resetColumns(metadata)}>
            {l("Reset columns", "恢复默认列")}
          </button>
          <button
            title={l(
              "Reuse metadata names and visibility for this table type in this experiment session.",
              "本次实验会话中，同类型表格沿用样本、标本、孔板、门等信息列的名称和可见性。",
            )}
            onClick={() => {
              prefs.save(aliases, ids);
              rename({ ...namesByKey, [contextKey]: aliases });
              setMessage(l("Metadata defaults set for this session.", "本次实验已设置信息列默认值。"));
            }}
          >
            {l("Set metadata defaults", "设为信息列默认值")}
          </button>
          {prefs.value && (
            <button
              onClick={() => {
                prefs.remove();
                resetColumns(fallback);
                setMessage(l("Defaults cleared.", "已清除默认值。"));
              }}
            >
              {l("Clear defaults", "清除默认值")}
            </button>
          )}
        </div>
      )}
      {mode === "channels" && source.saved && (
        <p className="bt-note">
          {l(
            "Saved per plot and axis. Empty or stale populations are omitted.",
            "仅列文件中按图与坐标轴保存的通道统计，空群体与过期结果省略。",
          )}
        </p>
      )}
      {(mode === "gates" || (!specimen && fields.length > 0)) && (
        <p className="bt-note">
          {l(
            "Matching uses exact gate names. Ambiguous or missing gates are blank.",
            "按门名精确匹配，重名或缺失的门留空。",
          )}
        </p>
      )}
      <div className="bt-grid-body">
        {sources && (
          <BatchSources
            items={items}
            l={l}
            rowsFor={(item) => sourceMatches.get(item) ?? []}
            apply={applyItem}
            removed={removed}
            auto={source.saved ? undefined : autoAdd}
            toggle={setAuto}
            all={(show) => changeRows(rows, show)}
            columns={gateColumns}
          />
        )}
        <article
          className="bt-scroll"
          data-pin={pinIdentity || undefined}
          ref={tableScroll}
          tabIndex={0}
          aria-label={l("Statistical table", "跨样本统计表")}
          aria-keyshortcuts={statisticsCopyKeys+" Control+A Meta+A Shift+Space Control+Space Control+Home Control+End Shift+F10 F2 Delete"}
          data-selecting={grid.dragging || undefined}
          {...grid.handlers}
          onKeyDown={(e) => {
            if (e.target === e.currentTarget && !grid.dragging && e.key === "F2" && canEdit && !e.nativeEvent.isComposing && !e.defaultPrevented) {
              e.preventDefault();
              e.stopPropagation();
              editColumns();
            } else grid.key(e, remove, copyTable);
          }}
          onDragOver={(e) => {
            if (!canDrop(e)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            e.currentTarget.dataset.dropping = "true";
          }}
          onDragLeave={(e) => {
            if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))
              delete e.currentTarget.dataset.dropping;
          }}
          onDrop={(e) => {
            delete e.currentTarget.dataset.dropping;
            if (!canDrop(e)) return;
            e.preventDefault();
            dropItem(tableDropItem((k) => e.dataTransfer.getData(k), source, items, fitPlots));
          }}
        >
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label={l("Select filtered rows", "全选筛选结果")}
                    disabled={!ordered.length}
                    checked={!!ordered.length && selected.length === ordered.length}
                    ref={(n) => {
                      if (n) n.indeterminate = !!selected.length && selected.length < ordered.length;
                    }}
                    onChange={(e) => {
                      anchor.current = undefined;
                      setIncluded(ordered, e.target.checked);
                    }}
                  />
                </th>
                {visible.map((c, i) => (
                  <th
                    key={c.id}
                    data-bt-field={c.id}
                    data-bt-col={i}
                    data-bt-selected={grid.selection?.kind === "columns" && selectedCols.has(c.id)}
                    title={[l("Drag top to select, bottom to move", "拖表头上半部多选，下半部换列"), gainTitle(marked.has(c.id) || undefined, zh, c.formula?.expression ?? originalById.get(c.id)?.name),
                      l("Double-click to sort", "双击排序")].filter(Boolean).join(" · ")}
                    onContextMenu={(e) => {
                      // Keep single-column rename and formula editing. A selected
                      // member of a multi-column block acts on the entire block.
                      if (selectedCols.size > 1 && selectedCols.has(c.id)) return grid.openSelectionMenu(e);
                      e.preventDefault();
                      if (!c.formula) return openName(c.id);
                      closeTools();
                      setFormulaId(c.id);
                      edit(true);
                    }}
                    onDoubleClick={() => {
                      grid.clear();
                      setSort({ id: c.id, dir: sort?.id === c.id && sort.dir === 1 ? -1 : 1 });
                    }}
                    aria-sort={sort?.id === c.id ? (sort.dir === 1 ? "ascending" : "descending") : "none"}
                    draggable
                    onDragStart={(e) => {
                      if (
                        e.clientY <
                        e.currentTarget.getBoundingClientRect().top + e.currentTarget.offsetHeight / 2
                      ) {
                        e.preventDefault();
                        return;
                      }
                      dragColumn.current = {id: c.id, order: visibleKey};
                      e.dataTransfer.setData("application/x-flow-column", String(i));
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragEnd={() => { dragColumn.current = null; }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const raw = e.dataTransfer.getData("application/x-flow-column");
                      const drag = dragColumn.current;
                      if (!drag || drag.order !== visibleKey || raw === "" || ids[Number(raw)] !== drag.id) return;
                      dragColumn.current = null;
                      const next = moveGridColumns(ids, selectedCols, Number(raw), i);
                      if (next !== ids) setShown(next);
                    }}
                  >
                    <button
                      onClick={(e) => {
                        if (e.detail === 0) {
                          grid.clear();
                          setSort({ id: c.id, dir: sort?.id === c.id && sort.dir === 1 ? -1 : 1 });
                        }
                      }}
                    >
                      {c.name}{marked.has(c.id) && "*"}
                      {sort?.id === c.id &&
                        (sort.dir === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shownRows.slice(at * size, (at + 1) * size).map((r, rowIndex) => (
                <tr
                  key={r.id}
                  data-sample={specimen ? undefined : r.sample.id}
                  data-fit-status={r.fitStatus}
                  data-specimen={r.cells.specimenId ?? undefined}
                  data-gate={r.gate?.id || undefined}
                  aria-selected={!excluded.has(r.id)}
                >
                  <td
                    className="bt-row-label"
                    data-bt-row={at * size + rowIndex}
                    data-bt-selected={grid.selection?.kind === "rows" && grid.selection.rows.has(r.id)}
                  >
                    <span title={l("Drag or Ctrl-click to select rows", "拖选或按 Ctrl 多选行")}>
                      {at * size + rowIndex + 1}
                    </span>
                    <input
                      type="checkbox"
                      aria-label={[
                        r.cells.sample,
                        r.cells.id,
                        r.cells.gate,
                        r.cells.parameter,
                        r.cells.axis,
                        r.cells.fitName,
                        r.cells.fitId,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      checked={!excluded.has(r.id)}
                      title={l("Shift-click another row to select a range", "按住 Shift 连续选择多行")}
                      onChange={(e) => {
                        const i = shownRows.findIndex((x) => x.id === anchor.current),
                          j = shownRows.indexOf(r);
                        const range = (e.nativeEvent as MouseEvent).shiftKey && i !== -1;
                        setIncluded(
                          range ? shownRows.slice(Math.min(i, j), Math.max(i, j) + 1) : [r],
                          e.target.checked,
                        );
                        anchor.current = r.id;
                      }}
                    />
                  </td>
                  {visible.map((c, colIndex) => {
                    const v = r.cells[c.id];
                    const gain = r.gains?.get(c.id);
                    return (
                      <td
                        key={c.id}
                        data-bt-row={at * size + rowIndex}
                        data-bt-col={colIndex}
                        data-bt-focus={grid.focus?.row === at * size + rowIndex && grid.focus.column === colIndex || undefined}
                        data-bt-selected={grid.selection?.rows.has(r.id) && grid.selection?.columns.has(c.id)}
                        title={gainTitle(gain, zh, v == null ? "" : String(v))}
                        data-number={typeof v === "number"}
                      >
                        {displayTableCell(v, c, decimals)}{gainStar(gain)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
            {footer.length > 0 && (
              <tfoot>
                {footer.map((row, i) => (
                  <tr key={i}>
                    <th scope="row">{row.title}</th>
                    {row.cells.map((v, j) => {
                      const gain = i > 0 && v != null && summaryMarks.has(visible[j].id) || undefined;
                      return (
                        <td key={visible[j].id} title={gainTitle(gain, zh, v == null ? "" : String(v))} data-number={v != null}>
                          {displayTableCell(v, visible[j], decimals, i)}{gainStar(gain)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tfoot>
            )}
          </table>
          {!(only ? selected : ordered).length && (
            <p className="bt-note">{l("No matching rows", "无匹配行")}</p>
          )}
        </article>
        {grid.menu && <BatchGridMenu
          point={grid.menu} close={grid.closeMenu} l={l}
          selection={grid.selection} withHeader={withHeader}
          copy={canCopy ? copyCells : undefined}
          selectAll={shownRows.length ? grid.selectAll : undefined}
          clear={() => { grid.clear(); setMulti(undefined); }}
          csv={canExportRows ? () => void output(true, true, true) : canExportCells ? exportCells : undefined}
          edit={canEdit ? editColumns : undefined}
          duplicate={clone} hide={canHide ? hide : undefined}
          remove={grid.selectedRows.length || canDelete ? remove : undefined}
          blockedReason={blocked ? blockedReason : undefined}
        />}
      </div>
      <div className="bt-tools">
        <label>
          <input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />
          {l("Selected only", "只看已选")}
        </label>
        <label
          title={l(
            "Equal weight per selected row across all pages. Ignores missing values. Included in exports.",
            "所有页已勾选行等权，忽略缺失值。汇总行随结果一起导出。",
          )}
        >
          <input
            type="checkbox"
            checked={summary && !mixed}
            disabled={mixed}
            onChange={(e) => setSummary(e.target.checked)}
          />
          {l("Summary rows", "汇总行")}
        </label>
        <span>
          {l("Export", "导出")} {selected.length} / {ordered.length} {l("rows", "行")}
        </span>
        <button
          onClick={() => {
            setSummary(false);
            setQuery("");
            setPlate("");
            changeMode(mode);
          }}
        >
          {l("Reset table", "重置表格")}
        </button>
        {lastPage > 0 && (
          <>
            <button disabled={!at} onClick={() => setPage(at - 1)}>
              {l("Previous", "上页")}
            </button>
            <span>
              {at + 1} / {lastPage + 1}
            </span>
            <button disabled={at === lastPage} onClick={() => setPage(at + 1)}>
              {l("Next", "下页")}
            </button>
          </>
        )}
        {report ? (
          <button
            className="rt-apply"
            disabled={
              report.busy || pending || !selected.length || !ids.length || editing || !!editingName || !!multi
            }
            onClick={() => report.apply(settings)}
          >
            {report.label}
          </button>
        ) : (
          <BatchSettingsFile
            source={source}
            l={l}
            settings={settings}
            restore={(s) => {
              if (s.type === "table") restore(s);
            }}
          />
        )}
        {grid.manual && (
          <dialog className="gm-copy bt-manual" aria-label={l("Copy cells", "复制单元格")}
            ref={node => {
              if (node && !node.open) {
                node.showModal();
                node.querySelector("textarea")?.select();
              }
            }}
            onCancel={grid.dismissManual}
          >
            <label>
              {l("Press Ctrl/⌘+C to copy the selected cells", "按 Ctrl/⌘+C 复制所选单元格")}
              <textarea readOnly value={grid.manual} />
            </label>
            <button type="button" onClick={grid.dismissManual}>{l("Close", "关闭")}</button>
          </dialog>
        )}
        {message && <span role="status">{message}</span>}
        <span className="bt-gap" />
        <small>
          {summary && !mixed
            ? l(
                "Equal weight per selected row · Missing values excluded · Included in exports",
                "全页已勾选行等权 · 忽略缺失值 · 随表导出",
              )
            : l("— Unavailable · Check rows for CSV and summary", "— 无可用值 · 勾选行用于 CSV 和汇总")}
        </small>
      </div>
    </>
  );
}
