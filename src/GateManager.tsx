import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Calculator,
  Check,
  X,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns3,
  Ellipsis,
  Copy,
  Table2,
  ListChecks,
  GitMerge,
  List,
  ListTree,
  Palette,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { setGate } from "./bridge";
import { startHeatGateDrag, endHeatGateDrag } from "./batch-heat";
import { useI18n } from "./i18n";
import { formatAvailableNumber } from "./availability";
import type { AbsoluteSetting } from "./absolute-count";
import {
  isLogicalGate,
  type Gate,
  type GeometricGate,
  type PlotState,
  type Sample,
  type Workspace,
} from "./types";
import type { Acquisition } from "./ncf-data";
import type { PlotFormat } from "./plot-format";
import { gateColor, showsEventColor, type GateStyle, type GateStyles } from "./GateStyle";
import {
  gateAbsolute,
  gateEditKey,
  gateNameIssue,
  gatePriority,
  gateRows,
  gateNumericCell,
  gateText,
  grandparentPercent,
  movePriority,
  type PriorityMove,
} from "./gate-manager";
import GatePalette from "./GatePalette";
import { GateActions, GateChoice, GateMenu, type GateMenuPoint } from "./GateManagerMenu";
import { useGateDeletion } from "./GateManagerDelete";
import { copyIncludesHeaders, isStatisticsCopy, statisticsCopyHint, statisticsCopyKeys } from "./statistics-copy";
import { useGateSignals, type GateStatistics, type SignalMenu } from "./GateManagerSignals";
import { gatePlotKeys, gatePlotShortcut, type GatePlotKind } from "./gate-transfer";
import { managerShortcut, managerTransfer } from "./gate-manager-transfer";
import { pasteGate } from "./PlotMenu";
import "./styles/GateManager.css";

export type GateManagerProps = {
  sample: Sample;
  samples: Sample[];
  onRun: (action: () => Promise<Workspace | void>) => Promise<boolean>;
  tube?: Acquisition | null;
  absolute?: AbsoluteSetting;
  stats?: GateStatistics;
  selected?: Gate | null;
  plotPicked?: string[];
  onPick: (ids: string[]) => void;
  hosted: boolean;
  busy: boolean;
  styles?: GateStyles;
  format: (gate: Gate) => PlotFormat;
  order?: readonly string[];
  onOrder: (ids: string[]) => void;
  onStyle: (ids: string[], patch: GateStyle) => void;
  onEditStyle: (gate: Gate) => void;
  onPlotFormat?: (id: string) => void;
  onSelect: (gate: Gate) => void;
  onCreate: (gate: Gate, kind?: GatePlotKind) => void;
  gateBatch?: (gate: Gate) => import("./gate-plot-targets").GateBatch | undefined;
  onApplyMany?: (gate: Gate) => void;
  onRename: (gate: Gate, name?: string) => void;
  onDelete: (gate: Gate) => void;
  onApply: (gateId: string, plotId: string) => void;
  onCopy?: (gate: GeometricGate, plot: PlotState) => void;
  onExport?: (gate: Gate) => void;
  onGatingML?: (gate?: Gate | Gate[]) => void;
};

type Column = {
  key: string;
  label: string;
  title?: string;
  value: (g: Gate) => string | number | null | undefined;
  numeric?: boolean;
  display?: (g: Gate) => string;
};
type Menu = GateMenuPoint & (
  | { kind: SignalMenu }
  | { kind: "actions"; toolbar?: boolean }
  | { kind: "values" }
  | { kind: "ink"; gate: Gate }
);
const priorityMime = "application/x-flow-gate-priority";

export default function GateManager(p: GateManagerProps) {
  const { sample, tube, selected, busy } = p;
  const { locale, t, diagnostic } = useI18n(),
    zh = locale === "zh-CN";
  const [tree, setTree] = useState(true);
  const [priority, prioritize] = useState(false);
  const [selectMultiple, setSelectMultiple] = useState(false);
  const [sort, setSort] = useState<{ key: string; descending: boolean }>();
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [hidden, hide] = useState(new Set(["total", "grandparent", "absolute"]));
  const [menu, popup] = useState<Menu>();
  const close = useCallback(() => popup(undefined), []);
  const picked = p.plotPicked ?? (selected ? [selected.id] : []);
  const localPick = useRef<string[]>(undefined);
  const pick = (ids: string[]) => {
    localPick.current = ids;
    p.onPick(ids);
  };
  const anchor = useRef(selected?.id);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const table = useRef<HTMLTableElement>(null);
  // Color precedence adds a separate, content-sized column before the name.
  useLayoutEffect(() => {
    const node = table.current;
    const first = node?.tHead?.rows[0]?.cells[0];
    if (!priority || !node || !first) return;
    const measure = () => node.style.setProperty("--gm-color-width", first.getBoundingClientRect().width + "px");
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(first);
    return () => {
      observer.disconnect();
      node.style.removeProperty("--gm-color-width");
    };
  }, [priority]);
  const [drag, dragging] = useState<string[]>([]);
  const [drop, setDrop] = useState<{ at: string; after: boolean }>();
  const [message, notify] = useState("");
  const [copyFallback, setCopyFallback] = useState<{ text: string; label: string; trigger?: HTMLElement | null }>();
  const copyRequest = useRef(0);
  useLayoutEffect(() => {
    if (p.plotPicked && p.plotPicked === localPick.current) return;
    // A Home selection supersedes a pending single-click activation. Reveal
    // its ancestors without opening unrelated collapsed branches.
    clearTimeout(timer.current);
    anchor.current = p.plotPicked ? p.plotPicked[0] : selected?.id;
    if (!p.plotPicked?.length) return;
    const parents = new Map(sample.gates.map(g => [g.id, g.parent_id]));
    const ancestors = new Set<string>();
    for (const id of p.plotPicked) {
      let next = parents.get(id);
      while (next && !ancestors.has(next)) {
        ancestors.add(next);
        next = parents.get(next);
      }
    }
    setCollapsed(old => {
      const next = new Set([...old].filter(id => !ancestors.has(id)));
      return next.size === old.size ? old : next;
    });
  }, [p.plotPicked, sample, selected?.id]);
  useEffect(() => {
    clearTimeout(timer.current);
    if (busy) close();
    return () => clearTimeout(timer.current);
  }, [busy, close]);
  useEffect(() => {
    if (!message) return;
    const id = setTimeout(() => notify(""), 2200);
    return () => clearTimeout(id);
  }, [message]);

  const data = useMemo(() => {
    const gates = new Map(sample.gates.map((g) => [g.id, g]));
    const owners = new Map(sample.plots.map((plot) => [plot.id, plot.name]));
    const saved = new Map(tube?.gates.map((g) => ["ncf-" + tube.id + "-g" + g.id, g.stat.inGate]));
    const grandparent = (g: Gate) => grandparentPercent(g, gates, sample.events);
    const absolute = (g: Gate) => gateAbsolute(g, sample.events, p.absolute);
    const unit = p.absolute?.unit;
    const columns: Column[] = [
      { key: "name", label: t("app.gateName"), value: (g) => g.name },
      {
        key: "owner",
        label: t("plots.owner"),
        value: (g) =>
          isLogicalGate(g)
            ? t("logic.folder")
            : (owners.get(g.owner_plot_id ?? "") ?? t("plots.legacyGates")),
      },
      {
        key: "parent",
        label: t("app.parent"),
        value: (g) => (g.parent_id ? (gates.get(g.parent_id)?.name || g.parent_id) : t("app.allEvents")),
      },
    ];
    if (tube)
      columns.push({
        key: "saved",
        label: zh ? "原始事件数" : "Saved events",
        numeric: true,
        value: (g) => saved.get(g.id),
        display: (g) => saved.get(g.id)?.toLocaleString(locale) ?? "—",
      });
    columns.push(
      {
        key: "count",
        label: tube ? (zh ? "当前事件数" : "Live events") : t("plots.eventCount"),
        numeric: true,
        value: (g) => (g.available === false ? null : g.count),
        display: (g) => formatAvailableNumber(g.count, g.available, 0),
      },
      {
        key: "absolute",
        label: (zh ? "绝对计数" : "Abs. count") + (unit ? " /" + (unit === "uL" ? "µL" : unit) : ""),
        numeric: true,
        value: absolute,
        display: (g) => formatAvailableNumber(absolute(g), true),
      },
      {
        key: "parentPercent",
        label: t("plots.percentParent"),
        numeric: true,
        value: (g) => (g.available === false ? null : g.percent_parent),
        display: (g) => formatAvailableNumber(g.percent_parent, g.available, 2, "%"),
      },
      {
        key: "grandparent",
        label: zh ? "占上两级 %" : "% Grandparent",
        numeric: true,
        value: grandparent,
        display: (g) => formatAvailableNumber(grandparent(g), true, 2, "%"),
      },
      {
        key: "total",
        label: zh ? "占总群体" : "% of total",
        numeric: true,
        value: (g) => (g.available === false ? null : g.percent_total),
        display: (g) => formatAvailableNumber(g.percent_total, g.available, 2, "%"),
      },
    );
    const order = gatePriority(sample.gates, p.order);
    const ranking = new Map(order.map((id, i) => [id, i + 1]));
    return { columns, gates, order, ranking };
  }, [sample, tube, locale, t, zh, p.order, p.absolute]);
  const { columns, gates, order, ranking } = data;
  const signals = useGateSignals(sample, p.stats, busy, zh);
  const displayed: Column[] = [...columns.filter((col) => !hidden.has(col.key)), ...signals.columns];
  const columnMenu = menu && menu.kind !== "actions" && menu.kind !== "values" && menu.kind !== "ink"
    ? menu : undefined;
  // Keep the swatch bound to its own row even during a multiple selection.
  // A gate id can be reused in another sample or well.
  const ink = priority && !busy && menu?.kind === "ink" && gates.get(menu.gate.id) === menu.gate ? menu : undefined;
  const changeColor = zh ? "更改颜色" : "Change color";
  function dismissInk() {
    close();
    ink?.trigger.focus({ preventScroll: true });
  }
  const canCopy = !busy && !!sample.gates.length && !signals.pending && !signals.failed;
  useEffect(() => {
    if (sort?.key.startsWith("signal.") && !signals.columns.some((col) => col.key === sort.key))
      setSort(undefined);
  }, [sort, signals.columns]);
  const sorting = displayed.find((col) => col.key === sort?.key);
  const rows = useMemo(
    () =>
      priority
        ? gateRows(
            order.map((id) => gates.get(id)!),
            false,
            collapsed,
          )
        : gateRows(
            sample.gates,
            tree,
            collapsed,
            sorting && sort ? { value: sorting.value, descending: sort.descending, locale } : undefined,
          ),
    [sample, priority, tree, collapsed, sort, sorting, locale, order, gates],
  );
  const visible = rows.filter((row) => !row.hidden);
  const selectedSet = new Set(picked);
  const chosen = visible.filter((row) => selectedSet.has(row.gate.id)).map((row) => row.gate);
  const ids = chosen.map((g) => g.id);
  const single = p.hosted && picked.length === 1 ? chosen[0] : undefined;
  const rowTransfer = useMemo(() => single ? managerTransfer(sample, [single]) : undefined, [sample, single]);
  // Clipboard permission can resolve long after the user has changed gates,
  // the visible statistics, or their order. Never open an obsolete modal.
  const copyView = JSON.stringify([ids, displayed.map(col => col.label)]);
  useLayoutEffect(() => {
    setCopyFallback(undefined);
    return () => { copyRequest.current++; };
  }, [sample, p.stats?.revision, p.stats?.preferNcf, p.stats?.withHeader, p.absolute, p.order,
    tree, priority, sort, canCopy, copyView]);
  function dismissCopy(event: React.SyntheticEvent<HTMLElement>) {
    event.preventDefault();
    event.currentTarget.closest("dialog")?.close();
    setCopyFallback(undefined);
    copyFallback?.trigger?.focus({ preventScroll: true });
  }
  const deletion = useGateDeletion(p, () => {
    pick([]);
    anchor.current = undefined;
    notify(zh ? "已删除 · 可撤销" : "Gates deleted · Undo available");
  });
  function fold(next: Set<string>) {
    clearTimeout(timer.current);
    setCollapsed(next);
    if (!p.plotPicked?.length) return;
    const hidden = new Set(gateRows(sample.gates, true, next).filter(row => row.hidden).map(row => row.gate.id));
    if (picked.some(id => hidden.has(id))) pick(picked.filter(id => !hidden.has(id)));
  }
  function reviewSelected() {
    clearTimeout(timer.current);
    if (ids.length > 1 && !busy) void deletion.open(ids);
  }
  const branches = rows.filter((row) => row.branch).map((row) => row.gate.id);
  const value = (col: Column, g: Gate) => col.display?.(g) ?? String(col.value(g) ?? "—");
  const toggle = (current: Set<string>, id: string) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };
  function choose(id: string, extend = false, add = false) {
    clearTimeout(timer.current);
    const first = visible.findIndex((r) => r.gate.id === anchor.current);
    if (extend && first !== -1) {
      const last = visible.findIndex((r) => r.gate.id === id);
      pick(visible.slice(Math.min(first, last), Math.max(first, last) + 1).map((row) => row.gate.id));
    } else {
      anchor.current = id;
      pick(add ? [...toggle(new Set(ids), id)] : [id]);
    }
  }
  const [editing, edit] = useState<{gate:Gate; value:string; failed?:boolean}>();
  const savingName = useRef(false);
  const edited = useRef<{id:string; name:string}[]>(undefined);
  const nameError = editing && (editing.failed
    ? (zh ? "未能保存，请重试。" : "Could not save. Try again.")
    : gateNameIssue(sample.gates,editing.gate,editing.value,zh));
  function focusName(id: string) {
    const row = [...(table.current?.tBodies[0]?.rows ?? [])].find(r => r.dataset.gateId === id);
    row?.querySelector<HTMLButtonElement>(".table-link")?.focus({preventScroll:true});
  }
  useEffect(() => {
    // The worker returns fresh sample objects. Rebind only renamed or newly
    // created rows, without changing the active plot or its population.
    const targets = edited.current;
    edited.current = undefined;
    edit(undefined);
    if (targets?.length && targets.every(target => gates.get(target.id)?.name === target.name)) {
      // Allow the parent selection hook to release its old sample first.
      let current = true;
      queueMicrotask(() => {
        if (!current) return;
        const [target] = targets;
        anchor.current = target.id;
        pick(targets.map(g => g.id));
        focusName(target.id);
        table.current?.querySelector(".table-link:focus")?.closest("tr")?.scrollIntoView({ block: "nearest" });
      });
      return () => { current = false; };
    }
  }, [sample]);
  function rename(g: Gate) {
    clearTimeout(timer.current);
    if (busy || g.can_rename === false || savingName.current || !sample.gates.includes(g)) return;
    choose(g.id);
    edit({gate:g,value:g.name});
  }
  function cancelName(focus: boolean) {
    if (!editing || savingName.current) return;
    edit(undefined);
    if (focus) requestAnimationFrame(() => focusName(editing.gate.id));
  }
  async function saveName() {
    if (!editing || busy || savingName.current || nameError) return;
    const { gate } = editing, name = editing.value.trim();
    if (gate.can_rename === false || !sample.gates.includes(gate)) return;
    if (name === gate.name) return cancelName(true);
    savingName.current = true;
    const ok = await p.onRun(async () => {
      const result = await setGate(gate.id,{name});
      edited.current = [{id:gate.id,name}];
      return result;
    });
    savingName.current = false;
    if (!ok) {
      edited.current = undefined;
      edit(old=>old === editing ? {...old,failed:true} : old);
    }
  }
  function transfer(action: "copy" | "duplicate") {
    clearTimeout(timer.current);
    if (busy || editing || !p.hosted) return;
    const plan = single ? rowTransfer : chosen.length === picked.length ? managerTransfer(sample, chosen) : undefined;
    if (action === "copy" && plan?.copy && p.onCopy) {
      copyRequest.current++;
      p.onCopy(plan.copy.gate, plan.owner);
      return;
    }
    const item = plan?.duplicate;
    if (action !== "duplicate" || !plan || !item) {
      notify(zh ? "请选择同一图上的可复制门" : "Select copyable gates on one plot");
      return;
    }
    const { owner } = plan;
    void p.onRun(async () => {
      const next = await pasteGate(owner, item);
      // The new engine IDs are authoritative, including all linked siblings.
      const added = next.samples.find(s => s.id === sample.id)?.gates.filter(g =>
        g.owner_plot_id === owner.id && !gates.has(g.id));
      edited.current = added?.map(({id, name}) => ({id, name}));
      return next;
    });
  }
  function transferKey(e: React.KeyboardEvent, onName: boolean, focused = true) {
    if (!p.hosted || e.defaultPrevented || e.nativeEvent.isComposing) return false;
    const command = managerShortcut(e, onName && focused && !!p.onCopy && !!rowTransfer?.copy);
    if (!command) return false;
    e.preventDefault();
    e.stopPropagation();
    if (!busy && !e.repeat && focused) transfer(command);
    return true;
  }
  function setPriority(enabled: boolean) {
    clearTimeout(timer.current);
    prioritize(enabled);
    if (enabled) {
      // A collapsed child must not join a visible multi-selection on mode change.
      pick(ids);
      setTree(false);
      requestAnimationFrame(() =>
        table.current?.querySelector("tbody tr.selected")?.scrollIntoView({ block: "nearest" }),
      );
    }
  }
  function updateOrder(next: string[]) {
    const command = document.activeElement;
    p.onOrder(next);
    requestAnimationFrame(() => {
      const focused = table.current?.contains(command) && command?.closest("tr.selected");
      const row = focused || table.current?.querySelector("tbody tr.selected");
      row?.scrollIntoView({ block: "nearest", inline: "nearest" });
      // At an end of the list the command disables itself. Keep the keyboard
      // on the moved gate so Alt+Up/Down can continue from its new position.
      if (command instanceof HTMLButtonElement && (command.disabled || !command.isConnected) &&
          (document.activeElement === document.body || document.activeElement === command)) {
        const target = row?.querySelector<HTMLButtonElement>(".table-link") ??
          table.current?.parentElement?.querySelector<HTMLButtonElement>(".gm-tools button:enabled");
        target?.focus({ preventScroll: true });
      }
    });
  }
  function move(action: PriorityMove, selection = ids) {
    if (!selection.length || busy || !priority) return;
    const next = movePriority(order, selection, action);
    if (next.some((id, i) => order[i] !== id)) updateOrder(next);
  }
  function context(g: Gate, point: GateMenuPoint) {
    clearTimeout(timer.current);
    if (busy) return;
    if (!selectedSet.has(g.id)) choose(g.id);
    popup({ ...point, kind: "actions" });
  }
  const actionLabel = zh ? "门操作" : "Gate actions";
  const actionMenu = menu?.kind === "actions" && menu.toolbar;
  function selectionActions(trigger: HTMLButtonElement) {
    clearTimeout(timer.current);
    if (!ids.length || busy || actionMenu) return close();
    const rect = trigger.getBoundingClientRect();
    popup({ kind: "actions", toolbar: true, x: rect.left, y: rect.top, trigger, aboveTrigger: true });
  }
  const withHeader = p.stats?.withHeader ?? true;
  const copyHint = statisticsCopyHint(zh,withHeader);
  const copyLabel = zh ? "复制文本" : "Copy text";
  const valuesLabel = zh ? "复制完整精度数值" : "Copy full-precision values";
  const allLabel = zh ? "全部门" : "All gates";
  const selectedLabel = zh ? "所选门" : "Selected gates";
  function showColumns(trigger: HTMLButtonElement) {
    if (columnMenu) return close();
    const rect = trigger.getBoundingClientRect();
    popup({ kind: "columns", x: rect.left, y: rect.bottom, trigger, aboveTrigger: true });
  }
  const copyOptions = (event: React.SyntheticEvent<HTMLButtonElement>) => {
    if (!canCopy || menu?.kind === "values") return close();
    const trigger = event.currentTarget;
    const rect = trigger.getBoundingClientRect();
    popup({ kind: "values", x: rect.left, y: rect.bottom, trigger, aboveTrigger: true });
  };
  async function copyText(event: React.MouseEvent | React.KeyboardEvent, mode: "text" | "all" | "selected" = "text") {
    if (!canCopy) return;
    const targets = mode === "selected" ? chosen : rows.map(row => row.gate);
    if (!targets.length) return;
    const names = displayed.map((col) => col.label);
    const color = zh ? "颜色优先级" : "Color precedence";
    const text = gateText([
      ...(copyIncludesHeaders(withHeader, event) ? [priority ? [color, ...names] : names] : []),
      ...targets.map((g) => {
        const cells = displayed.map((col) => mode !== "text" && col.numeric
          ? gateNumericCell(col.value(g)) : value(col, g));
        return priority ? [ranking.get(g.id)!, ...cells] : cells;
      }),
    ]);
    const label = mode === "text" ? copyLabel : valuesLabel + " · " + targets.length;
    clearTimeout(timer.current);
    const request = ++copyRequest.current;
    const trigger = menu?.kind === "values" ? menu.trigger :
      event.target instanceof Element ? event.target.closest<HTMLElement>("button,input") : null;
    if (menu?.kind === "values") {
      close();
      menu.trigger.focus({preventScroll:true});
    }
    try {
      await navigator.clipboard.writeText(text);
      if (copyRequest.current === request)
        notify(mode === "text" ? (zh ? "已复制全部门" : "All gates copied")
          : (zh ? "已复制数值 · " : "Values copied · ") + targets.length);
    } catch {
      if (copyRequest.current === request) setCopyFallback({ text, label, trigger });
    }
  }
  const tool = (
    label: string,
    icon: ReactNode,
    click: () => void,
    disabled = false,
    pressed?: boolean,
    caption?: string,
  ) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled || busy}
      onClick={click}
    >
      {icon}
      {caption && <span>{caption}</span>}
    </button>
  );
  const list = zh ? "列表" : "List";
  const hierarchy = zh ? "显示门层级" : "Show gate hierarchy";
  const colorOrder = zh ? "调整颜色优先级" : "Modify color precedence";
  const columnsLabel = zh ? "显示列" : "Show columns";
  const anyPicked = ids.length > 0;
  const canMove = (where: PriorityMove) =>
    anyPicked && movePriority(order, ids, where).some((id, i) => order[i] !== id);
  return (
    <>
      <div
        className="gm-tools"
        role="toolbar"
        aria-label={zh ? "门管理工具" : "Gate manager tools"}
        onKeyDown={(e) => {
          if (transferKey(e, false)) return;
          // Focus on the local toolbar must never delete a different active plot gate.
          if (e.key === "Delete" || e.key === "F2") e.preventDefault();
          if (gateEditKey(e) === "Delete" && !e.repeat && !e.nativeEvent.isComposing) reviewSelected();
          if (isStatisticsCopy(e)) {
            e.preventDefault();
            if (!busy && rows.length) copyText(e);
          }
        }}
      >
        {tool(
          hierarchy,
          <ListTree size={14} />,
          () => {
            fold(collapsed);
            setTree(true);
            setPriority(false);
          },
          false,
          tree,
          zh ? "树状" : "Tree",
        )}
        {tool(
          list,
          <List size={14} />,
          () => {
            setTree(false);
            setPriority(false);
          },
          false,
          !tree && !priority,
          list,
        )}
        {tree && (
          <>
            {tool(
              zh ? "全部展开" : "Expand all",
              <ChevronsUpDown size={14} />,
              () => fold(new Set()),
              !collapsed.size,
            )}
            {tool(
              zh ? "全部折叠" : "Collapse all",
              <ChevronsDownUp size={14} />,
              () => fold(new Set(branches)),
              !branches.some((id) => !collapsed.has(id)),
            )}
          </>
        )}
        <button
          type="button"
          disabled={busy}
          aria-label={columnsLabel}
          title={columnsLabel}
          aria-haspopup="menu"
          aria-expanded={!!columnMenu}
          onClick={e => showColumns(e.currentTarget)}
          onKeyDown={e => {
            if (e.key === "ArrowDown" && !e.repeat) {
              e.preventDefault();
              showColumns(e.currentTarget);
            }
          }}
        >
          <Columns3 size={14} />
          <span>{zh ? "列" : "Columns"}</span>
          <ChevronDown size={12} />
        </button>
        <i />
        {tool(
          colorOrder,
          <Palette size={14} />,
          () => setPriority(!priority),
          !rows.length,
          priority,
          zh ? "颜色优先级" : "Color precedence",
        )}
        {(priority || !!p.order?.length) && tool(
          zh ? "恢复默认颜色优先级" : "Reset to default color precedence",
          <RotateCcw size={14} />,
          () => updateOrder([]),
          !p.order?.length,
        )}
        {priority && (
          <>
            {tool(zh ? "置顶" : "To top", <ArrowUpToLine size={14} />, () => move("top"), !canMove("top"))}
            {tool(zh ? "上移" : "Up", <ArrowUp size={14} />, () => move("up"), !canMove("up"))}
            {tool(zh ? "下移" : "Down", <ArrowDown size={14} />, () => move("down"), !canMove("down"))}
            {tool(
              zh ? "置底" : "To bottom",
              <ArrowDownToLine size={14} />,
              () => move("bottom"),
              !canMove("bottom"),
            )}
          </>
        )}
        <i />
        <button type="button" aria-label={copyLabel} aria-keyshortcuts={statisticsCopyKeys}
          title={copyLabel+" · "+copyHint.title} disabled={!canCopy} onClick={e => void copyText(e)}>
          <Copy size={13} />
        </button>
        <button type="button" className="gm-copy-options" disabled={!canCopy}
          aria-label={valuesLabel} aria-haspopup="menu" aria-expanded={menu?.kind === "values"}
          title={valuesLabel} onClick={copyOptions}
          onKeyDown={event => {
            if (event.key === "ArrowDown" && !event.repeat) {
              event.preventDefault();
              copyOptions(event);
            }
          }}>
          <ChevronDown size={12} />
        </button>
        {!hidden.has("absolute") &&
          p.stats?.openSetting &&
          tool(
            zh ? "绝对计数设置" : "Absolute count settings",
            <Calculator size={13} />,
            () => p.stats?.openSetting?.(sample.id),
            false,
            undefined,
            zh ? "体积" : "Volume",
          )}
        {signals.failed &&
          tool(
            zh ? "重试通道统计" : "Retry channel statistics",
            <RotateCcw size={13} />,
            signals.retry,
            false,
            undefined,
            zh ? "重试" : "Retry",
          )}
        <i />
        {tool(
          zh ? "多选门" : "Select multiple gates",
          <ListChecks size={14} />,
          () => {
            clearTimeout(timer.current);
            setSelectMultiple(!selectMultiple);
          },
          !rows.length,
          selectMultiple,
          zh ? "多选" : "Multi-select",
        )}
        <button type="button" className="gm-selection-actions" disabled={busy || !anyPicked}
          aria-label={actionLabel} title={actionLabel + " · " + ids.length}
          aria-haspopup="menu" aria-expanded={!!actionMenu}
          onClick={e => selectionActions(e.currentTarget)}
          onKeyDown={e => {
            if (e.key === "ArrowDown" && !e.repeat) {
              e.preventDefault();
              selectionActions(e.currentTarget);
            }
          }}>
          <Ellipsis size={14} /><span>{actionLabel}</span>
        </button>
        {ids.length > 1 &&
          tool(
            zh ? "删除所选门" : "Delete selected gates",
            <Trash2 size={13} />,
            reviewSelected,
            false,
            undefined,
            zh ? "删除所选" : "Delete selected",
          )}
        <small role="status">
          {signals.pending
            ? zh
              ? "计算通道统计…"
              : "Calculating channel statistics…"
            : signals.failed
              ? zh
                ? "通道统计未完成"
                : "Incomplete channel statistics"
              : message ||
                (ids.length > 1
                  ? zh
                    ? `已选 ${ids.length} 个门`
                    : `${ids.length} gates selected`
                  : selectMultiple
                    ? zh ? "点按行选择或取消" : "Tap rows to toggle selection"
                  : priority
                    ? zh
                      ? "1 为最高 · 拖动排序，勾选着色"
                      : "1 is highest · Drag to reorder · Check to color"
                    : zh
                      ? "Ctrl / Shift 多选"
                      : "Ctrl / Shift to select gates")}
        </small>
      </div>
      <table
        className="gm-table"
        ref={table}
        aria-busy={signals.pending}
        data-view={priority ? "precedence" : tree ? "tree" : "list"}
      >
        <thead>
          <tr>
            {priority && <th scope="col">{zh ? "颜色" : "Color"}</th>}
            {displayed.map((col) => (
              <th
                key={col.key}
                scope="col"
                data-column={col.key}
                title={col.title}
                className={col.numeric ? "gm-number" : undefined}
                aria-sort={
                  !priority && sort?.key === col.key ? (sort.descending ? "descending" : "ascending") : "none"
                }
              >
                {priority ? (
                  col.label
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      setSort(
                        sort?.key !== col.key
                          ? { key: col.key, descending: false }
                          : sort.descending
                            ? undefined
                            : { ...sort, descending: true },
                      )
                    }
                  >
                    {col.label}
                    {sort?.key === col.key ? (
                      sort.descending ? (
                        <ArrowDown size={12} />
                      ) : (
                        <ArrowUp size={12} />
                      )
                    ) : null}
                  </button>
                )}
              </th>
            ))}
            <th scope="col">{t("plots.actions")}</th>
          </tr>
        </thead>
        <tbody>
          {visible.map(({ gate: g, branch, depth }, index) => {
            const active = selectedSet.has(g.id);
            const style = p.styles?.get(g.id),
              f = p.format(g);
            const colored = showsEventColor(f, style),
              color = gateColor(g.id, f, style);
            const displayName = g.name || g.id;
            const editStyle = (priority ? changeColor : zh ? "门格式" : "Gate format") + " · " + displayName;
            const swatch = (
              <button
                className="gate-swatch"
                title={editStyle}
                aria-label={editStyle}
                disabled={busy}
                style={{ backgroundColor: priority && !colored ? "#151515" : color }}
                aria-haspopup={priority ? "menu" : "dialog"}
                aria-expanded={priority ? ink?.gate === g : undefined}
                onClick={(e) => {
                  if (!priority) return p.onEditStyle(g);
                  if (ink?.gate === g) return close();
                  const trigger = e.currentTarget;
                  const rect = trigger.getBoundingClientRect();
                  popup({ kind: "ink", gate: g, x: rect.left, y: rect.bottom, trigger, aboveTrigger: true });
                }}
              />
            );
            const naming = editing?.gate === g;
            const activate = () => {
              if (isLogicalGate(g)) p.onRename(g);
              else if (g.available !== false) p.onCreate(g);
            };
            return (
              <tr
                key={g.id}
                data-gate-id={g.id}
                tabIndex={busy ? undefined : -1}
                className={active ? "selected" : undefined}
                aria-selected={active}
                data-drop={drop?.at === g.id ? (drop.after ? "after" : "before") : undefined}
                title={g.unavailable_reason ? diagnostic(g.unavailable_reason) : undefined}
                draggable={!busy && !naming && (priority || (p.hosted && g.available !== false))}
                onDragStart={(e) => {
                  if (busy || (!priority && (!p.hosted || g.available === false))) {
                    e.preventDefault();
                    return;
                  }
                  clearTimeout(timer.current);
                  if (priority) {
                    if (!e.currentTarget.contains(document.activeElement)) e.currentTarget.focus({ preventScroll: true });
                    if (!active) choose(g.id);
                    dragging(active ? ids : [g.id]);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData(priorityMime, sample.id);
                  } else {
                    e.dataTransfer.effectAllowed = "copyLink";
                    e.dataTransfer.setData("application/x-flow-gate", g.id);
                    startHeatGateDrag(e.dataTransfer, sample.id, g);
                  }
                }}
                onDragOver={(e) => {
                  if (!priority || !drag.length || !e.dataTransfer.types.includes(priorityMime)) return;
                  e.preventDefault();
                  if (drag.includes(g.id)) {
                    e.dataTransfer.dropEffect = "none";
                    if (drop) setDrop(undefined);
                    return;
                  }
                  e.dataTransfer.dropEffect = "move";
                  const r = e.currentTarget.getBoundingClientRect();
                  const after = e.clientY > r.top + r.height / 2;
                  if (drop?.at !== g.id || drop.after !== after) setDrop({ at: g.id, after });
                }}
                onDragLeave={(e) => {
                  if (!priority || !drag.length || (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) return;
                  setDrop(current => current?.at === g.id ? undefined : current);
                }}
                onDrop={(e) => {
                  if (!priority || !drag.length || e.dataTransfer.getData(priorityMime) !== sample.id) return;
                  e.preventDefault();
                  const r = e.currentTarget.getBoundingClientRect();
                  move({ at: g.id, after: e.clientY > r.top + r.height / 2 }, drag);
                  dragging([]);
                  setDrop(undefined);
                }}
                onDragEnd={() => {
                  endHeatGateDrag();
                  dragging([]);
                  setDrop(undefined);
                }}
                onClick={(e) => {
                  clearTimeout(timer.current);
                  if (busy || (e.target as Element).closest("button:not(.table-link),input")) return;
                  // A value cell owns statistics shortcuts. Leaving focus on the body
                  // would route the very next arrow key to the plot's gate geometry.
                  const onName = (e.target as Element).closest(".table-link");
                  if (!onName) e.currentTarget.focus({ preventScroll: true });
                  choose(g.id, e.shiftKey, selectMultiple || e.ctrlKey || e.metaKey);
                  if (
                    !selectMultiple &&
                    !e.shiftKey &&
                    !e.ctrlKey &&
                    !e.metaKey &&
                    !priority &&
                    onName
                  ) {
                    const editName = active && ids.length === 1 && e.detail === 1 && g.can_rename !== false;
                    timer.current = editName
                      ? setTimeout(() => rename(g), 420)
                      : setTimeout(() => p.onSelect(g), 220);
                  }
                }}
                onDoubleClick={(e) => {
                  clearTimeout(timer.current);
                  if (!busy && !selectMultiple && !priority && !(e.target as Element).closest("button:not(.table-link),input"))
                    activate();
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  context(g, {
                    x: e.clientX,
                    y: e.clientY,
                    trigger: (e.target as Element).closest<HTMLElement>(".table-link") ?? e.currentTarget,
                  });
                }}
                onKeyDown={(e) => {
                  const ctrl = e.ctrlKey || e.metaKey;
                  const onName = (e.target as Element).matches(".table-link");
                  if (transferKey(e, onName, active)) return;
                  const kind = p.hosted && gatePlotShortcut(e.nativeEvent);
                  if (kind && !e.defaultPrevented && onName) {
                    e.preventDefault();
                    e.stopPropagation();
                    clearTimeout(timer.current);
                    // Focus identifies the row even before its selection timer
                    // fires. A multi-selection has no single child population.
                    if (!busy && !editing && !e.repeat && picked.length <= 1 && g.available !== false)
                      p.onCreate(g, kind);
                    return;
                  }
                  if (busy) return;
                  if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
                    e.preventDefault();
                    const rect = e.currentTarget.getBoundingClientRect();
                    context(g, {
                      x: rect.left + 30,
                      y: rect.top,
                      trigger: e.target === e.currentTarget ? e.currentTarget : e.currentTarget.querySelector(".table-link")!,
                    });
                  } else if (ctrl && e.key.toLowerCase() === "a") {
                    e.preventDefault();
                    clearTimeout(timer.current);
                    pick(visible.map((r) => r.gate.id));
                  } else if (isStatisticsCopy(e)) {
                    e.preventDefault();
                    copyText(e);
                  } else if (e.key === "Delete" || e.key === "F2") {
                    e.preventDefault();
                    clearTimeout(timer.current);
                    if (e.repeat || e.nativeEvent.isComposing || !gateEditKey(e)) return;
                    if (ids.length > 1) {
                      if (e.key === "Delete") reviewSelected();
                      return;
                    }
                    const target = p.plotPicked ? chosen[0] : g;
                    if (!target) return;
                    if (e.key === "Delete" && target.can_delete !== false) p.onDelete(target);
                    if (e.key === "F2") rename(target);
                  } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                    e.preventDefault();
                    const direction = e.key === "ArrowUp" ? -1 : 1;
                    if (priority && e.altKey && active) {
                      move(direction === 1 ? "down" : "up");
                      return;
                    }
                    const next = visible[index + direction];
                    if (next) {
                      // In multi-select, moving focus must not discard the other rows.
                      // Space/Enter toggles the focused name, Shift extends the range.
                      if (!selectMultiple || e.shiftKey) choose(next.gate.id, e.shiftKey);
                      const nextRow = table.current?.tBodies[0]?.rows[index + direction];
                      const target = e.target === e.currentTarget && !selectMultiple
                        ? nextRow : nextRow?.querySelector<HTMLButtonElement>(".table-link");
                      target?.focus({ preventScroll: true });
                      nextRow?.scrollIntoView({ block: "nearest", inline: "nearest" });
                    }
                  } else if (branch && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
                    e.preventDefault();
                    const hideChildren = e.key === "ArrowLeft";
                    if (hideChildren !== collapsed.has(g.id)) fold(toggle(collapsed, g.id));
                  }
                }}
              >
                {priority && (
                  <td className="gm-color">
                    <span>{ranking.get(g.id)}</span>
                    <input
                      type="checkbox"
                      checked={colored}
                      disabled={busy}
                      aria-label={(zh ? "门着色 · " : "Show color · ") + displayName}
                      onChange={(e) => p.onStyle(active ? ids : [g.id], { colorMembers: e.target.checked })}
                    />
                    {swatch}
                  </td>
                )}
                <td>
                  <div className="gm-name" title={displayName} style={{ paddingInlineStart: Math.min(depth, 18) * 13 }}>
                    {tree && branch ? (
                      <button
                        type="button"
                        className="gm-fold"
                        disabled={busy}
                        aria-label={
                          (collapsed.has(g.id) ? (zh ? "展开" : "Expand") : zh ? "折叠" : "Collapse") +
                          " · " +
                          displayName
                        }
                        aria-expanded={!collapsed.has(g.id)}
                        onClick={() => fold(toggle(collapsed, g.id))}
                      >
                        {collapsed.has(g.id) ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                      </button>
                    ) : tree ? (
                      <span />
                    ) : null}
                    {!priority && swatch}
                    {naming ? <form className="gm-rename" onSubmit={e=>{e.preventDefault();void saveName()}}
                      onBlur={e=>{
                        if (e.currentTarget.contains(e.relatedTarget)) return;
                        if (!editing.value.trim() && !nameError && g.name) void saveName();
                        else cancelName(false);
                      }}
                      onMouseDown={e=>{if ((e.target as Element).closest("button")) e.preventDefault()}}
                      onClick={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}
                      onContextMenu={e=>e.stopPropagation()}
                      onKeyDown={e=>{
                        e.stopPropagation();
                        if (e.nativeEvent.isComposing) return;
                        if (e.key==="Escape") { e.preventDefault(); cancelName(true); }
                      }}>
                      <input autoFocus onFocus={e=>{
                        e.currentTarget.select();
                        e.currentTarget.closest("tr")?.scrollIntoView({block:"nearest", inline:"nearest"});
                      }} disabled={busy}
                        aria-label={t("app.gateName")} aria-invalid={!!nameError}
                        value={editing.value} onChange={e=>edit({gate:g,value:e.target.value})}/>
                      <button type="submit" disabled={busy || !!nameError} aria-label={t("edit.apply")}><Check size={13}/></button>
                      <button type="button" disabled={busy} aria-label={t("plots.cancel")} onClick={()=>cancelName(true)}><X size={13}/></button>
                      {nameError && <small role="alert">{nameError}</small>}
                    </form> : <button
                      className="table-link"
                      aria-keyshortcuts={"F2 Shift+F10" + (priority ? " Alt+ArrowUp Alt+ArrowDown" : "") +
                        (p.hosted && g.available !== false && picked.length <= 1 ? " " + gatePlotKeys : "") +
                        (active && rowTransfer?.duplicate ? " Control+D Meta+D" : "") +
                        (active && rowTransfer?.copy && p.onCopy ? " Control+C Meta+C" : "")}
                      disabled={busy}
                      title={
                        displayName +
                        (active && rowTransfer?.copy && p.onCopy ? (zh ? " · Ctrl+C 复制门" : " · Ctrl+C Copy gate") : "") +
                        (active && rowTransfer?.duplicate ? (zh ? " · Ctrl+D 创建副本" : " · Ctrl+D Duplicate") : "") +
                        " · " +
                        (priority
                          ? zh
                            ? "拖动调整颜色优先级 · Alt+↑/↓"
                            : "Drag to change color precedence · Alt+↑/↓"
                          : selectMultiple ? zh ? "点按选择或取消" : "Toggle selection"
                          : isLogicalGate(g)
                            ? zh
                              ? "双击编辑逻辑门"
                              : "Double-click to edit logical gate"
                            : zh
                              ? "拖到目标图标题应用此门，双击建子图"
                              : "Drag to a plot title to gate it. Double-click for child plot.")
                      }
                    >
                      {displayName}
                    </button>}
                  </div>
                </td>
                {displayed.slice(1).map((col) => (
                  <td key={col.key} data-column={col.key}
                    title={col.numeric ? String(gateNumericCell(col.value(g))) || undefined : undefined}
                    className={col.numeric ? "gm-number" : undefined}>
                    {value(col, g)}
                  </td>
                ))}
                <td className="gm-actions">
                  <button
                    className="icon-button"
                    disabled={busy || g.can_rename === false}
                    title={g.can_rename === false ? t("controlGates.protectedName") : undefined}
                    aria-label={t(isLogicalGate(g) ? "logic.editNamed" : "edit.rename", { name: displayName })}
                    onClick={() => p.onRename(g)}
                  >
                    {isLogicalGate(g) ? <GitMerge size={12} /> : <Pencil size={12} />}
                  </button>
                  <button
                    className="icon-button"
                    disabled={busy || g.available === false}
                    aria-label={t("plots.fromNamedGate", { name: displayName })}
                    onClick={() => p.onCreate(g)}
                  >
                    <Plus size={12} />
                  </button>
                  <button
                    className="icon-button destructive"
                    disabled={busy || g.can_delete === false}
                    title={g.can_delete === false ? t("controlGates.protectedGate") : undefined}
                    aria-label={t("app.deleteGate", { name: displayName })}
                    onClick={() => p.onDelete(g)}
                  >
                    <Trash2 size={12} />
                  </button>
                </td>
              </tr>
            );
          })}
          {!rows.length && (
            <tr>
              <td colSpan={displayed.length + (priority ? 2 : 1)}>{t("plots.noGates")}</td>
            </tr>
          )}
        </tbody>
      </table>
      {menu?.kind === "values" && canCopy && (
        <GateMenu point={menu} close={close} label={valuesLabel}>
          <strong>{valuesLabel}</strong>
          <button type="button" role="menuitem" data-gm-values="all" title={copyHint.click}
            onClick={e => void copyText(e, "all")}>
            <Table2 size={13}/><span>{allLabel} · {rows.length}</span>
          </button>
          <button type="button" role="menuitem" data-gm-values="selected" title={copyHint.click}
            disabled={!chosen.length} onClick={e => void copyText(e, "selected")}>
            <ListChecks size={13}/><span>{selectedLabel} · {chosen.length}</span>
          </button>
          <small className="gm-copy-hint">{zh ? "百分比列省略 % 符号" : "Percent columns omit the % sign"}</small>
        </GateMenu>
      )}
      {ink && (
        <GateMenu palette key={ink.gate.id} point={ink} close={close} label={changeColor + " · " + ink.gate.name}>
          <div className="gm-ink-header">
            <strong title={ink.gate.name}>{ink.gate.name}</strong>
            <button type="button" onClick={() => {
              dismissInk();
              p.onEditStyle(ink.gate);
            }}>{zh ? "门格式…" : "Gate format…"}</button>
          </div>
          <GatePalette
            color={gateColor(ink.gate.id, p.format(ink.gate), p.styles?.get(ink.gate.id))}
            back={dismissInk}
            apply={(color) => {
              dismissInk();
              p.onStyle([ink.gate.id], { color });
            }}
          />
        </GateMenu>
      )}
      {columnMenu && (
        <GateMenu key={columnMenu.kind} point={columnMenu} close={close} label={columnsLabel}>
          {columnMenu.kind === "columns" &&
            columns.slice(1).map((col) => (
              <GateChoice
                key={col.key}
                label={col.label}
                checked={!hidden.has(col.key)}
                action={() => {
                  hide(toggle(hidden, col.key));
                  if (sort?.key === col.key) setSort(undefined);
                }}
              />
            ))}
          {p.stats && signals.menu(columnMenu.kind, (kind) => popup({ ...columnMenu, kind }))}
        </GateMenu>
      )}
      {menu?.kind === "actions" && chosen.length > 0 && !busy && (
        <GateActions
          manager={{ ...p, onOrder: updateOrder }}
          transfer={transfer}
          gates={chosen}
          point={menu}
          close={close}
          prioritize={() => setPriority(true)}
          reviewSelected={reviewSelected}
          rename={rename}
        />
      )}
      {deletion.dialog}
      {copyFallback && (
        <dialog
          className="gm-copy"
          aria-label={zh ? "手动复制" : "Copy manually"}
          ref={(d) => {
            if (d && !d.open) {
              d.showModal();
              d.querySelector("textarea")?.select();
            }
          }}
          onCancel={dismissCopy}
        >
          <label>
            {copyFallback.label} · Ctrl/⌘+C
            <textarea readOnly value={copyFallback.text} />
          </label>
          <button type="button" onClick={dismissCopy}>
            {zh ? "关闭" : "Close"}
          </button>
        </dialog>
      )}
    </>
  );
}
