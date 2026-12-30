import { plateCaption, type PlateInfo } from "./plate-identity";
import PlateIdentity from "./PlateIdentity";
import { plateWriteLayouts } from "./plate-display";
import ActiveSample from "./ActiveSample";
import { usePanelToggle } from "./StudioPanels";
import { plateSpecimens } from "./plate-edit";
import PlateOverview, { PlateViewButton } from "./PlateOverview";
import { experimentOverview } from "./plate-overview";
import { Children, useMemo, useImperativeHandle, useLayoutEffect, useState, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Ellipsis, Pencil, Undo2, ClipboardList, GitMerge, Copy, ClipboardPaste, CalendarDays, CopyPlus, FilePlus2, File, Grid2X2Plus, ListPlus, Trash2 } from "lucide-react";
import PlannedNames, { type NameSelection } from "./PlannedNames";
import PlatePlanDialog from "./PlatePlanDialog";
import { capturePlateCopies, plateEventTarget, reviewPlateCopies } from "./plate-replication";
import { canCopyEvents, canDuplicateSample } from "./blank-sample";
import { ownerKey, workNumbers } from "./work-list";
import type { PlatePlans, PlanAction } from "./plate-plans";
import { planUndo } from "./plate-plan-undo";
import PlateTemplateDialog from "./PlateTemplateDialog";
import { copyPlateTemplates, type PlateSource } from "./plate-template-api";
import {
  readPlateSources,
  orderedPlateSelection,
  platePlanSelection,
  plateTemplateActions,
  type PlateMapping,
} from "./plate-template";
import BatchAnalysis from "./BatchAnalysis";
import { formatNumber } from "./display-number";
import { useI18n } from "./i18n";
import {
  hasPlateTarget,
  metricValue,
  plateWells,
  displaySample,
  specimenNumbers,
  wellNames,
  wells96,
  canonicalWell,
  validPlate,
  defaultType, typeLabel,
  type Direction,
  type PlateType,
} from "./plate-view";
import { gateTableCsv } from "./population-table";
import { downloadStatistics, organizeSamples, undoOrganizeSamples } from "./bridge";
import PlateWorkList, { type PlateAction, type PlateRun, type PlateDraft } from "./PlateWorkList";
import PlateGrid, { LayoutPicker, type PlateMenuTarget } from "./PlateGrid";
import type { Workspace, Sample } from "./types";
import "./styles/PlateManager.css";
import "./styles/PlateTemplateTheme.css";

export function locationName(s?: Sample, labels?: ReadonlyMap<string,string>) {
  return s?.location ? (labels?.get(s.location.plate) ?? s.location.plate) + " · " + s.location.well : "";
}

function WellMenu({
  x,
  y,
  children,
  title,
  tools,
  toolsLabel,
  close,
  trigger,
}: {
  trigger: HTMLElement;
  x: number;
  y: number;
  title: string;
  toolsLabel: string;
  tools: ReactNode;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [nested, setNested] = useState(false);
  const previous = useRef(false);
  const anchor = useRef(y);
  const itemCount = Children.toArray(nested ? tools : children).length;
  useLayoutEffect(() => {
    const n = ref.current!;
    // This menu is portalled to the body, outside the workspace palette.
    const theme = getComputedStyle(trigger);
    for (const name of ["--ff-paper", "--ff-ink", "--ff-muted", "--ff-head", "--ff-hair", "--ff-chrome", "--ff-active", "--ff-blue"]) {
      const value = theme.getPropertyValue(name);
      if (value) n.style.setProperty(name, value);
    }
    n.dataset.theme = trigger.closest<HTMLElement>("[data-theme]")?.dataset.theme ?? "light";
    const b = n.getBoundingClientRect();
    // Keep the shorter submenu at the same position, even near the bottom edge.
    if (!nested) anchor.current = Math.max(6, Math.min(y, innerHeight - b.height - 6));
    n.style.top = Math.max(6, Math.min(anchor.current, innerHeight - b.height - 6)) + "px";
    n.style.left = Math.max(6, Math.min(x, innerWidth - b.width - 6)) + "px";
    const outside = (e: Event) => {
      if (!n.contains(e.target as Node)) close();
    };
    const keydown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        close();
        trigger.focus({ preventScroll: true });
      } else if ((nested && e.key === "ArrowLeft") ||
          (e.key === "ArrowRight" && document.activeElement?.matches(".pm-well-tools"))) {
        e.preventDefault();
        e.stopPropagation();
        setNested(!nested);
      } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        const buttons = Array.from(n.querySelectorAll<HTMLButtonElement>("button:enabled"));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1
          : (index + (e.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }
    };
    // A mixed selection can put Delete first. Open on a non-destructive item.
    const focus = previous.current && !nested ? ".pm-well-tools"
      : "button:enabled:not(.pm-tools-back, .pm-delete-events, .pm-delete-sample, .pm-delete-specimen)";
    const checked = !nested && !previous.current
      ? n.querySelector<HTMLButtonElement>('button[role="menuitemradio"][aria-checked="true"]:enabled')
      : null;
    previous.current = nested;
    n.scrollTop = 0;
    (checked ?? n.querySelector<HTMLButtonElement>(focus))?.focus();
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("focusin", outside, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", keydown, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("focusin", outside, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", keydown, true);
    };
  }, [x, y, itemCount, trigger, nested]);
  return createPortal(
    <div
      className="pm-context"
      ref={ref}
      role="menu"
      aria-label={nested ? title + " · " + toolsLabel : title}
      onContextMenu={e => e.preventDefault()}
      onClick={(e) => {
        const action = (e.target as HTMLElement).closest("button:enabled");
        if (!action) return;
        if (action.matches(".pm-well-tools, .pm-tools-back")) setNested(!nested);
        else {
          close();
          if (action.matches('[role="menuitemradio"]')) trigger.focus({ preventScroll: true });
        }
      }}
    >
      <strong title={title}>{title}</strong>
      {nested ? (
        <>
          <button role="menuitem" className="pm-tools-back"><ChevronLeft size={14} aria-hidden />{toolsLabel}</button>
          {tools}
        </>
      ) : (
        <>
          {children}
          <button role="menuitem" className="pm-well-tools" aria-haspopup="menu" aria-expanded={false}>
            {toolsLabel}<ChevronRight size={14} aria-hidden />
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}

export default function PlateManager({
  workspace, plateControl, numberLabels, plateInfo, studio = false,
  busy,
  select,
  onGate,
  onPlot,
  onInfo,
  onRenameSample,
  onKeywords,
  onSampleMenu,
  onMoveSamples,
  wellEvents,
  workTemplates,
  onMerge,
  templateSession,
  plans,
  onMergeInfo,
  mergedIds,
  onImages,
  run,
}: {
  workspace: Workspace;
  studio?: boolean;
  busy: boolean;
  onImages?: (scope: import("./export-plots").PlotExportScope) => void;
  onKeywords?: (ids: string[]) => void;
  onMoveSamples?: (ids: string[]) => void;
  onSampleMenu?: (
    event: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>,
    sample: Sample,
    trigger: HTMLElement,
  ) => void;
  wellEvents?: {
    source?: Sample;
    copy: (source: Sample) => void;
    paste: (id: string) => void;
    clear: () => void;
  };
  workTemplates?: import("./PlateWorkList").WorkTemplates;
  numberLabels?: ReadonlyMap<string, string>;
  onMerge?: (ids: string[]) => void;
  templateSession?: object;
  plans?: PlatePlans;
  onMergeInfo?: (ids: string[]) => void;
  mergedIds?: ReadonlySet<string>;
  onInfo?: (ids: string[]) => void;
  onRenameSample?: (sample: Sample) => void;
  onGate: (sample: Sample, gate: Sample["gates"][number]) => void;
  onPlot: (plot: Sample["plots"][number]) => void;
  select: (id: string) => void;
  run: PlateRun;
  plateControl?: import("./view-scale").PlateControl;
  plateInfo?: ReadonlyMap<string,PlateInfo>;
}) {
  const { locale, diagnostic } = useI18n();
  const zh = locale === "zh-CN";
  const l = (en: string, cn: string) => (zh ? cn : en);
  const { samples, active_id } = workspace;
  const active = samples.find((s) => s.id === active_id);
  const mapped = new Set(samples.flatMap((s) => (s.location ? [s.location.plate] : [])));
  const plates = [...new Set([...mapped, ...(plans?.rows.map((r) => r.location.plate) ?? [])])];
  const [tools, showTools] = usePanelToggle(false);
  const [heat, showHeat] = useState(false);
  const [fullHeat, showFullHeat] = useState(false);
  const [chosen, choose] = useState("");
  const plate = plates.includes(chosen)
    ? chosen
    : (active?.location?.plate ?? plates[0] ?? l("Plate 1", "孔板 1"));
  const catalog = plans?.identities;
  const known = plateInfo ? [...plateInfo.keys()] : [];
  const labels = new Map<string,string>();
  const layouts = new Map<string,PlateType>();
  const [previews, setLayouts] = useState(new Map<string, PlateType>());
  // SampleNames compares this snapshot by reference to detect a real layout change.
  const writeLayouts = useMemo(()=>plateWriteLayouts(previews,catalog?.records),[previews,catalog?.records]);
  const info = plateInfo?.get(plate);
  if (plateInfo) for (const row of plateInfo.values()) {
    labels.set(row.plate,plateCaption(row));
    if (row.type) layouts.set(row.plate,row.type);
  }
  // Previews are temporary. Only the explicit plate settings persist with the project.
  for (const [key,preview] of previews) layouts.set(key,preview);
  const loaded = samples.filter(s => s.location?.plate === plate);
  const recorded = loaded.some(s=>s.events>0);
  const reservations = new Map(
    (plans?.rows ?? []).filter((r) => r.location.plate === plate).map((r) => [r.location.well, r] as const),
  );
  const extended = [...reservations.keys()].some((w) => !wells96.includes(w));
  const format = info?.type ?? (extended ? 384 : defaultType(samples, plate));
  const type = layouts.get(plate) ?? format;
  const [planAction, plan] = useState<PlanAction>();
  const [direction, setDirection] = useState<Direction>("horizontal");
  const [order, showOrder] = useState(false);
  const [mapping, edit] = useState(false);
  const [mapPlate, changePlate] = useState("");
  const [mapWell, changeWell] = useState("");
  const panel = useRef<HTMLElement>(null);
  const wellField = useRef<HTMLInputElement>(null);
  const [shared, allow] = useState(false);
  const [selection, pick] = useState<string[]>([]);
  const [metric, setMetric] = useState("events");
  const [gate, setGate] = useState("");
  const [localOpen, setLocalOpen] = useState(true);
  const expanded=plateControl?.open ?? localOpen, expand=plateControl?.change ?? setLocalOpen;
  const [visible, setVisible] = useState(new Map<string, Map<string, string>>());
  const [menu, setMenu] = useState<PlateMenuTarget & { x: number; y: number; trigger: HTMLElement }>();
  const [work, setWork] = useState<PlateDraft>();
  const [notice, message] = useState("");
  const [clipboard, storeCopy] = useState<{
    session: object;
    sources: PlateSource[];
    wells: PlateMapping[];
  }>();
  const [targets, setTargets] = useState<PlateMapping[]>();
  const [nameSelection, selectNames] = useState<NameSelection>();
  const [lastPlan, rememberPlan] = useState<ReturnType<typeof planUndo>>();
  const workLayout = workTemplates?.blank.layout;
  const undoPlan = plans && lastPlan?.available(workspace, plans, workLayout) ? lastPlan : undefined;
  useLayoutEffect(() => {
    if (lastPlan && !undoPlan) rememberPlan(undefined);
  }, [lastPlan, undoPlan]);
  const [copying, setCopying] = useState(false);
  const pending = useRef<object | undefined>(undefined);
  const templatesEnabled = !!onMerge && !!templateSession;
  const copied = clipboard?.session === templateSession ? clipboard : undefined;
  const eventSource = wellEvents?.source;
  // Never fall back to a previous template when the event source goes stale.
  useLayoutEffect(() => {
    if (eventSource) {
      pending.current = undefined;
      setCopying(false);
      storeCopy(undefined);
      message("");
    }
  }, [eventSource]);
  useLayoutEffect(() => {
    storeCopy(undefined);
    rememberPlan(undefined);
    setTargets(undefined);
    selectNames(undefined);
    plan(undefined);
    setVisible(new Map());
    setLayouts(new Map());
    message("");
  }, [templateSession]);
  useLayoutEffect(() => {
    // A response from an old workspace must never populate a new clipboard.
    setCopying(false);
    return () => {
      pending.current = undefined;
    };
  }, [workspace, templateSession, templatesEnabled, plans?.rows, plans?.other]);
  useLayoutEffect(() => {
    if (busy) setMenu(undefined);
  }, [busy]);
  useLayoutEffect(() => {
    choose("");
    edit(false);
    setMenu(undefined);
    pick(active?.location ? [active.location.well] : []);
    if (active?.location) {
      const { plate, well } = active.location;
      setVisible((old) => new Map(old).set(plate, new Map(old.get(plate)).set(well, active.id)));
    }
  }, [active_id, active?.location?.plate, active?.location?.well, templateSession]);
  // The empty workspace and plate share one import destination. A range
  // or free well has no single target, so leave the grid selection intact.
  const pendingSlot = plans?.rows.find(row => row.id === plans.pendingId)?.location;
  useLayoutEffect(() => {
    if (active_id || !plans?.pendingId) return;
    if (pendingSlot) choose(pendingSlot.plate);
    pick(pendingSlot ? [pendingSlot.well] : []);
  }, [active_id, templateSession, plans?.pendingId, pendingSlot?.plate, pendingSlot?.well]);
  const selectWells = (names: string[]) => {
    pick(names);
    plans?.selectPending?.(names.length === 1 ? reservations.get(names[0])?.id ?? "" : "");
  };
  // Clearing the final tube leaves its plate and reservations in the project.
  // The work list is also the entry point for assigning unplaced samples.
  const [overview, showOverview] = useState(false);
  const empty = !hasPlateTarget(!!active, samples.length, !!(plans?.rows.length || plans?.other?.length));
  useImperativeHandle(plateControl?.commands, () => ({
    view: () => { if (!empty && !busy) showOverview(true); },
    list: () => { if (!empty && !busy) begin("list"); },
    renameLayout: !busy && plans && workTemplates?.blank.remove
      ? () => ({ workspace, reservations: plans.rows, layouts:writeLayouts, labels }) : undefined,
  }));
  if (empty) return null;
  const choices = visible.get(plate) ?? new Map<string, string>();
  const show = (well: string, s: Sample) =>
    setVisible((old) => new Map(old).set(plate, new Map(old.get(plate)).set(well, s.id)));
  const specimens = specimenNumbers(workspace.experiment_hierarchy?.nodes ?? []);
  const numbers = numberLabels ?? workNumbers(specimens, workTemplates?.blank.layout);
  const valid = wellNames(type, direction);
  const wells = plateWells(samples, plate, type);
  const positions = new Set([
    ...reservations.keys(),
    ...samples.flatMap((s) => (s.location?.plate === plate ? [s.location.well] : [])),
  ]);
  const hidden = [...positions].filter((w) => !valid.includes(w));
  const shown = (w: string) => displaySample(wells.get(w) ?? [], choices.get(w), active_id);
  const { selected, representatives } = orderedPlateSelection(valid, selection, shown);
  const members = selected.flatMap((w) => wells.get(w) ?? []);
  const activeWell = active?.location?.plate === plate ? active.location.well : undefined;
  const startMapping = (toActive: boolean) => {
    edit(true);
    allow(false);
    changePlate(toActive ? active?.location?.plate ?? plate : plate);
    changeWell(toActive ? active?.location?.well ?? "" : selected[0] ?? activeWell ?? "A1");
    if (toActive) requestAnimationFrame(() => {
      wellField.current?.focus();
      wellField.current?.select();
    });
  };

  const planning = plans ? platePlanSelection(selected, representatives, reservations) : undefined;
  const actions = templatesEnabled
    ? plateTemplateActions(workspace, selected, representatives, copied?.wells ?? [], l, planning, plans && {plate, plans})
    : undefined;
  const pendingReason = busy ? l("Busy", "处理中") : copying ? l("Copying…", "正在复制…") : "";
  const copyReason = pendingReason || actions?.copyReason;
  const eventTarget = (selection: string[]) => workTemplates &&
    plateEventTarget(samples, workTemplates.blank.rows, plate, selection, reservations);
  const target = eventTarget(selected);
  const pasteReason = pendingReason || (eventSource
    ? !target && l("Select one planned well without data.", "请选择一个无数据的预排孔。")
    : actions?.pasteReason);
  const importFile = (well: string) => {
    if (pendingReason || pending.current) return;
    const row = eventTarget([well]);
    if (row) workTemplates?.blank.open({ kind: "import", id: row.id });
  };
  const duplication = plans && actions
    ? reviewPlateCopies(workspace, plans, plate, valid, selected, representatives, l, info?.type)
    : undefined;
  const duplicateReason = pendingReason || duplication?.reason;
  const duplicateHere = async () => {
    if (!duplication?.copies || !plans || pending.current || duplicateReason) return;
    const request = {};
    pending.current = request;
    setCopying(true);
    message("");
    try {
      const copies = await capturePlateCopies(duplication.copies, copyPlateTemplates);
      if (pending.current !== request) return;
      plan({kind: "replicate", plate, wells: copies.free.slice(0, copies.sources.length), copies, direction});
    } catch (error) {
      if (pending.current === request)
        message(l("Copy failed", "复制失败") + " · " + diagnostic(error instanceof Error ? error.message : String(error)));
    } finally {
      if (pending.current === request) {
        pending.current = undefined;
        setCopying(false);
      }
    }
  };
  const copy = async (duplicate = false) => {
    if (!actions || !templateSession || pending.current || copyReason) return;
    const request = {};
    pending.current = request;
    const { wells } = actions;
    wellEvents?.clear();
    setCopying(true);
    storeCopy(undefined);
    message("");
    try {
      const sources = await readPlateSources(wells, copyPlateTemplates);
      if (pending.current !== request) return;
      storeCopy({ session: templateSession, sources, wells });
      if (duplicate && plans)
        plan({ kind: "duplicate", plate, wells: wells.map((w) => w.well), sources, direction });
      else message(l("Templates copied", "已复制模板") + " · " + sources.length);
    } catch (error) {
      if (pending.current === request)
        message(
          l("Copy failed", "复制失败") +
            " · " +
            diagnostic(error instanceof Error ? error.message : String(error)),
        );
    } finally {
      if (pending.current === request) {
        pending.current = undefined;
        setCopying(false);
      }
    }
  };
  const paste = () => {
    if (!actions || pending.current || pasteReason) return;
    message("");
    if (eventSource) {
      if (target) wellEvents?.paste(target.id);
      return;
    }
    if (!copied) return;
    if (planning?.free) plan({ kind: "paste", plate, wells: selected, sources: copied.sources, direction });
    else setTargets(actions.wells);
  };
  const templateButtons = (menu: boolean) => {
    if (!actions) return null;
    const duplicateLabel = l("Duplicate samples…", "创建副本…");
    const copyLabel = l("Copy templates", "复制模板"),
      pasteLabel = eventSource ? l("Paste events…", "粘贴事件…") : l("Paste templates…", "粘贴模板…");
    return (
      <>
        <button
          className="pm-copy-templates"
          role={menu ? "menuitem" : undefined}
          aria-label={copyLabel}
          title={copyLabel + " · " + (copyReason || "Ctrl/⌘+C")}
          disabled={!!copyReason}
          onClick={() => void copy()}
        >
          <Copy size={13} />
          {menu && copyLabel}
        </button>
        <button
          className={eventSource ? "pm-paste-events" : "pm-paste-templates"}
          data-count={eventSource ? 1 : copied?.sources.length ?? 0}
          role={menu ? "menuitem" : undefined}
          aria-label={pasteLabel}
          title={[pasteLabel, eventSource?.display_name ?? eventSource?.name, pasteReason || "Ctrl/⌘+V"].filter(Boolean).join(" · ")}
          disabled={!!pasteReason}
          onClick={paste}
        >
          <ClipboardPaste size={13} />
          {menu && pasteLabel}
        </button>
        {duplication && (
          <button
            className="pm-duplicate-samples"
            role={menu ? "menuitem" : undefined}
            aria-label={duplicateLabel}
            title={duplicateLabel + " · " + (duplicateReason || l("Empty wells on this plate", "本板空孔") + " · Ctrl/⌘+D")}
            disabled={!!duplicateReason}
            onClick={() => void duplicateHere()}
          >
            <CopyPlus size={13} />
            {menu && duplicateLabel}
          </button>
        )}
      </>
    );
  };

  const undoTitle = undoPlan ? {
    names: l("Undo sample name paste", "撤销粘贴样本名"),
    templates: l("Undo planned template paste", "撤销预排孔的模板粘贴"),
    create: l("Undo planned samples", "撤销创建预排"),
    copies: l("Undo duplicate samples", "撤销创建副本"),
    plate: l("Undo copy to new plate", "撤销复制到新板"),
  }[undoPlan.kind] : plans?.undoRemoval ? l("Undo deletion", "撤销删除") : l("Undo plate edit", "撤销板孔编辑");
  const listLabel = l("Planned samples…", "预排清单…");
  const blankReason = pendingReason || (!planning?.free && l("Select empty wells.", "请选择空孔。"));
  const activeReason = blankReason || (!(active?.plots.length && canDuplicateSample(active, workspace)) &&
    l("Choose an active sample with transferable analysis.", "请选择含可复制分析的当前样本。"));
  const openPlan = (kind: "new" | "names" | "list" | "import", batch = false, withActive = false) => {
    if (!plans || !planning || busy) return;
    if ((kind === "new" || kind === "names") && (blankReason || (withActive && activeReason))) return;
    if (kind === "import" && (planning.conflict || !planning.planned.length)) return;
    plan({
      kind,
      batch,
      withActive,
      plate,
      wells: kind === "import" ? planning.planned : kind === "list" ? [] : selected,
      direction,
    });
  };
  const names = [
    ...new Set(
      [...wells.values()].flatMap((list) => list.flatMap((s) => s.gates.map((g) => g.name))).filter(Boolean),
    ),
  ];
  const value = (list: Sample[]) => metricValue(list, gate, metric);
  const maximum =
    metric === "parent" || metric === "total"
      ? 100
      : Math.max(1, ...Array.from(wells.values(), (list) => value(list) ?? 0));
  const activate = (w: string) => {
    selectWells([w]);
    const s = shown(w);
    if (s) select(s.id);
    else importFile(w);
  };
  const begin = (action: PlateAction) => {
    let sources = representatives;
    if (action === "plate") sources = samples.filter((s) => s.location?.plate === plate);
    if (active && (action === "assign" || (!sources.length && action === "list"))) sources = [active];
    setWork({ action, ids: sources.map((s) => s.id), targets: selected });
    edit(false);
    setMenu(undefined);
    message("");
  };
  const mapType =
    catalog?.records.find(p=>p.plate===mapPlate.trim())?.type ?? layouts.get(mapPlate.trim()) ??
    (plates.includes(mapPlate.trim()) ? defaultType(samples, mapPlate.trim()) : (layouts.get(plate) ?? 384));
  const canonical = canonicalWell(mapWell, mapType);
  const reserved = plans?.rows.some(row =>
    row.location.plate === mapPlate.trim() && row.location.well === canonical);
  const conflict =
    !!canonical &&
    samples.some(
      (s) => s.id !== active?.id && s.location?.plate === mapPlate.trim() && s.location.well === canonical,
    );
  const assign = async (location: Sample["location"]) => {
    if (!active) return;
    if (
      await run(() =>
        organizeSamples({
          rows: [{ sample_id: active.id, location: location ?? null }],
          ...(location && conflict && shared ? { allow_shared: true } : {}),
        }),
      )
    ) {
      edit(false);
      choose("");
      if (location) {
        pick([location.well]);
        if (!plates.includes(location.plate) && layouts.has(plate))
          setLayouts(new Map(previews).set(location.plate, type));
      }
    }
  };
  const done = (target: string, nextType: PlateType, nextDirection: Direction, targets: string[]) => {
    setWork(undefined);
    choose(target);
    pick(targets);
    setDirection(nextDirection);
    setLayouts(new Map(previews).set(target, nextType));
    message(l("Applied", "已应用"));
  };
  const hasGates = members.some(s => s.gates.length);
  const gateCsv = () => downloadStatistics(gateTableCsv(members), "plate", "gates");
  const label = l("Plate Manager", "孔板管理");
  const allReady = selected.length && selected.length === representatives.length;
  const allPlanned = !!planning && selected.length > 0 && !planning.conflict && planning.planned.length === selected.length;
  const canPasteNames = !pendingReason && !planning?.conflict && (allReady || planning?.free || allPlanned);
  const single = selected.length === 1;
  // The merge includes every tube. A history lookup concerns only the displayed tube.
  const displayed = representatives.length === 1 ? representatives[0] : undefined;
  const activeOwner = displayed && specimens.get(displayed.id)?.node;
  const activeSlot = single && !displayed ? reservations.get(selected[0]) : undefined;
  const currentNumber = single && (activeOwner || activeSlot)
    ? numbers.get(ownerKey(activeOwner ? {specimen_id:activeOwner.id} : activeSlot!)) : undefined;
  const multiple = members.length > representatives.length;
  const menuWell = menu?.w;
  const menuTubes = menuWell ? wells.get(menuWell) ?? [] : [];
  const menuTube = menuWell && shown(menuWell);
  const remove = workTemplates?.blank.remove;
  const displayedIds = representatives.map(s => s.id);
  const reservedWells = planning?.planned ?? [];
  const withPlans = reservedWells.length > 0;
  const mixed = withPlans && !!displayedIds.length;
  const deleteLabel = withPlans
    ? mixed ? l("Delete selection…", "删除所选…") : l(reservedWells.length > 1 ? "Remove reservations…" : "Remove reservation…", "移除预排…")
    : l(displayedIds.length === 1 ? "Delete sample…" : "Delete samples…", "删除样本…");
  const deleteReason = pendingReason ||
    (withPlans && (!plans?.removeSelection || planning?.conflict) ? l("Check reserved wells.", "请核对预排孔。") :
      reservedWells.some(w => plans?.controlChannels?.has(reservations.get(w)!.id))
        ? l("Deselect reserved compensation controls.", "请取消选择补偿对照预排孔。") :
      !displayedIds.length && !withPlans ? l("Select wells with samples.", "请选择已有样本的孔。") : "");
  const deleteScope = deleteReason || [
    !!displayedIds.length && l("Displayed samples only", "仅删除各孔显示的样本") + " · " + displayedIds.length,
    withPlans && l("Reserved", "预排") + " · " + reservedWells.length,
    selected.length > displayedIds.length + reservedWells.length && l("Empty wells skipped", "跳过空孔"),
  ].filter(Boolean).join(" · ");
  const deleteButton = (inMenu: boolean) => remove && (
    <button className={withPlans && !mixed ? "pm-delete-sample pm-remove-blank" : "pm-delete-sample"} role={inMenu ? "menuitem" : undefined}
      aria-haspopup="dialog" aria-label={deleteLabel} aria-description={deleteScope}
      title={deleteLabel + " · " + deleteScope} disabled={!!deleteReason}
      onClick={() => {
        if (pending.current || deleteReason) return;
        if (!withPlans) return remove(displayedIds, "sample");
        plans?.removeSelection?.({
          plate, cells: selected.map(well => ({ well, sample: shown(well)?.id, planned: reservations.get(well)?.id })),
        });
      }}>
      {inMenu ? deleteLabel : <Trash2 size={13} />}
    </button>
  );
  const removeBranches = workTemplates?.blank.removeBranches;
  const branches = menu && !single && removeBranches && workTemplates && (representatives.length || planning?.planned.length)
    ? plateSpecimens(workspace, plate, selected, representatives, workTemplates.blank.rows, zh)
    : undefined;
  const displayedScope = multiple && (
    <small className="pm-scope" data-scope="displayed">
      {single ? l("Displayed tube only", "仅当前显示的样本") : l("Displayed tubes", "各孔显示的样本")} · {representatives.length}
    </small>
  );
  // A single tube's metadata is already available in the shared sample menu.
  const showDetails = members.length > 0 && !(single && onSampleMenu && members.length === 1);
  const sourceName = (s: Sample) =>
    s.sourceName && s.sourceName !== s.name ? s.name + " · " + s.sourceName : s.name;
  const newLabel = l("New samples with active analysis…", "新建样本，套用当前分析…");
  const emptyLabel = l("New samples without template…", "新建样本，不套用模板…");
  const toPlate = l("Copy to new plate…", "复制到新板…");
  const hint = order
    ? l("Italics = offline list order, not acquisition order.", "斜体为离线清单顺序，非仪器采集顺序。")
    : l("Specimen # · Underline = data · ▸ multiple", "标本序号 · 下划线表示已有事件 · ▸ 同孔多样本");
  const identity = info && catalog;
  // Keep the editable plate number, type and name on the primary row.
  // Read-only previews use the same mapped caption without a second selector.
  const summary = studio && expanded && !tools && !identity;
  const totalLabel = loaded.length + (zh ? " 个样本" : loaded.length === 1 ? " sample" : " samples");
  const plateSelector = !!plates.length && (
          <select
            value={plate}
            aria-label={l("Plate", "选择孔板")}
            title={labels.has(plate) ? labels.get(plate)+" · "+l("Mapping", "映射")+" "+plate : plate}
            disabled={busy}
            onChange={(e) => {
              choose(e.target.value);
              selectWells([]);
              edit(false);
              message("");
            }}
          >
            {plates.map((p) => (
              <option key={p} value={p}>
                {labels.get(p) ?? p}
              </option>
            ))}
          </select>
        );
  return (
    <section
      ref={panel}
      className="plate-manager pm-panel" data-tools={studio ? tools : undefined}
      aria-label={label}
      onKeyDown={(e) => {
        // Portalled dialogs (including the work-list grid) also bubble through this section.
        const el = e.target;
        if (
          !actions ||
          e.defaultPrevented ||
          e.nativeEvent.isComposing ||
          e.altKey ||
          e.shiftKey ||
          !(e.ctrlKey || e.metaKey) ||
          !(el instanceof HTMLButtonElement) ||
          document.activeElement !== el ||
          !e.currentTarget.contains(el) ||
          !el.matches(".pm-grid button[data-plate-cell]:enabled")
        )
          return;
        const key = e.key.toLowerCase();
        if (key !== "c" && key !== "v" && !(key === "d" && duplication)) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        const reason = key === "d" ? duplicateReason : key === "c" ? copyReason : pasteReason;
        if (reason) message(reason);
        else if (key === "d") void duplicateHere();
        else if (key === "c") void copy();
        else paste();
      }}
    >
      <div className="plate-heading" data-identity={!!info && expanded}>
        <button className="plate-toggle" aria-expanded={expanded} onClick={() => expand(!expanded)}>
          {studio ? <ChevronRight size={13}/> : expanded ? "▾" : "▸"} {label}
        </button>
        {studio && <><small title={!plates.length ? l("Assign wells in the work list", "在工作清单中分配孔位") :
          [labels.get(plate) ?? plate, typeLabel(type,l), totalLabel].join(" · ")}>
          {!plates.length && !expanded ? l("Unassigned", "未分配孔位") :
            identity && expanded && type === format ? totalLabel : typeLabel(type,l)}
        </small>
          {expanded && <button type="button" className="studio-plate-tools" aria-expanded={tools}
            title={l("Plate tools", "孔板工具")} aria-label={l("Plate tools", "孔板工具")}
            onClick={()=>showTools(!tools)}><Ellipsis size={14}/></button>}</>}
        <PlateViewButton disabled={busy} open={()=>showOverview(true)}/>
        {!summary && (!identity || !expanded) && plateSelector}
        {!active ? (
          <button
            className="pm-refill"
            disabled={!!pendingReason || !planning?.planned.length || planning.conflict || (single && !!workTemplates && !target)}
            onClick={() => single && target ? importFile(selected[0]) : openPlan("import")}
            title={l("Import FCS into selected planned wells", "向选中的预排孔导入 FCS")}
          >
            {l("Import FCS", "导入 FCS")}
          </button>
        ) : <button
          disabled={busy}
          aria-expanded={mapping}
          onClick={() => mapping ? edit(false) : startMapping(false)}
        >
          {l("Map", "映射")}
        </button>}
      </div>
      {summary && <div className="studio-plate-sub">
        {plates.length > 1 ? plateSelector : <b title={plate}>{labels.get(plate) ?? plate}</b>}
        <span>{plates.length ? totalLabel : l("No wells assigned", "未分配孔位")}</span>
      </div>}
      {active ? <ActiveSample plateLabel={active.location ? labels.get(active.location.plate) : undefined} sample={active} busy={busy} session={templateSession}
        specimen={specimens.get(active.id)?.node.name}
        rename={onRenameSample && (() => onRenameSample(active))}
        map={() => startMapping(true)}
        details={onInfo && (() => onInfo([active.id]))}
      /> : <div className="plate-current" title={activeSlot?.name}>
        {activeSlot ? <><b>{selected[0]}</b> · {activeSlot.name}</> :
          plans?.rows.length ? l("Select planned wells to import", "选择预排孔后导入") :
          l("Assign wells in the work list", "在工作清单中分配孔位")}
      </div>}
      {active && mapping && (
        <form
          className="plate-map"
          onSubmit={(e) => {
            e.preventDefault();
            if (validPlate(mapPlate) && canonical && !reserved && (!conflict || shared))
              void assign({ plate: mapPlate.trim(), well: canonical });
          }}
        >
          <small>
            {l("Map current sample only. File metadata stays intact.", "仅映射当前样本，保留原始文件信息。")}
          </small>
          <input
            aria-label={l("Assign plate", "指定板映射")} list="pm-current-plates"
            required
            maxLength={160}
            placeholder={l("Plate key", "板映射")}
            value={mapPlate}
            onChange={(e) => {
              changePlate(e.target.value);
              allow(false);
            }}
          />
          <datalist id="pm-current-plates">
            {plates.map(p=><option key={p} value={p} label={labels.get(p)??p}/>)}
          </datalist>
          <input
            ref={wellField}
            aria-label={l("Assign well", "指定孔位")}
            required
            placeholder="A1–P24"
            value={mapWell}
            onChange={(e) => {
              changeWell(e.target.value);
              allow(false);
            }}
          />
          <button disabled={busy || !canonical || !validPlate(mapPlate) || reserved || (conflict && !shared)}>
            {l("Apply", "应用")}
          </button>
          {(!canonical || !validPlate(mapPlate)) && (
            <small role="alert">{l("Check plate key and well range.", "请检查板标识与孔位范围。")}</small>
          )}
          {reserved && <small role="alert">{l("Reserved for a pending sample.", "此孔已预排样本。")}</small>}
          {!reserved && conflict && (
            <label>
              <input type="checkbox" checked={shared} onChange={(e) => allow(e.target.checked)} />
              {l("Allow shared well", "确认同孔多样本")}
            </label>
          )}
          {active.manual_location && (
            <button type="button" onClick={() => void assign(null)} disabled={busy}>
              {l("Use file metadata", "恢复文件映射")}
            </button>
          )}
        </form>
      )}
      {expanded && (
        <>
          {info && catalog && <PlateIdentity key={JSON.stringify([plate,info])} info={info}
            selector={plateSelector} keys={known} catalog={catalog} format={format} locked={recorded}
            occupied={[...loaded.map(s=>s.location!.well),...reservations.keys()]} l={l} busy={busy}
            onType={next=>{
              setLayouts(old=>{const restored=new Map(old);restored.delete(plate);return restored;});
              selectWells(selected.filter(w=>wellNames(next).includes(w)));
              message("");
            }}/>}
          <div className="pm-controls">
            <LayoutPicker previewFor={info ? format : undefined} hidePreview={!!catalog && !!info && !recorded && type === format}
              type={type}
              direction={direction}
              l={l}
              busy={busy}
              setType={(next) => {
                setLayouts(new Map(previews).set(plate, next));
                selectWells(selected.filter((w) => wellNames(next).includes(w)));
                message("");
              }}
              setDirection={setDirection}
              showOrder={order}
              setShowOrder={showOrder}
            />
            <button disabled={busy} title={l("Work list", "工作清单")} onClick={() => begin("list")}>
              <ClipboardList size={13} />
              {l("Work list", "工作清单")}
            </button>
          </div>
          <div className="pm-actions" data-compact={!!plans && !!actions}>
            <button disabled={busy || !active} title={l("Assign", "批量分配")} onClick={() => begin("assign")}>
              {plans && actions && <ListPlus size={13} />}
              <span>{l("Assign", "批量分配")}</span>
            </button>
            <button disabled={busy || !mapped.has(plate)} title={l("Change plate mapping", "更改整板映射")} onClick={() => begin("plate")}>
              <Pencil size={12} />
              <span>{l("Change plate mapping", "更改整板映射")}</span>
            </button>
            <button
              aria-label={l("Undo", "撤销")}
              title={undoTitle}
              disabled={busy || (!plans?.undoRemoval && !undoPlan && !workspace.can_undo_organization)}
              onClick={async () => {
                if (undoPlan && plans) {
                  try {
                    undoPlan.restore(workspace, plans, workLayout);
                    rememberPlan(undefined);
                    message(l("Undone", "已撤销"));
                  } catch (e) {
                    message(diagnostic(e instanceof Error ? e.message : String(e)));
                  }
                  return;
                }
                if (plans?.undoRemoval) return plans.undoRemoval();
                if (await run(undoOrganizeSamples)) {
                  message(l("Undone", "已撤销"));
                  choose("");
                }
              }}
            >
              <Undo2 size={13} />
              {!plans && l("Undo", "撤销")}
            </button>
            {plans && <>
              <button className="pm-add-active" disabled={!!activeReason}
                aria-label={newLabel} title={[newLabel,activeReason || active?.name].join(" · ")}
                onClick={()=>openPlan("new",false,true)}>
                <FilePlus2 size={13} />
              </button>
              <button className="pm-add-empty" disabled={!!blankReason}
                aria-label={emptyLabel} title={blankReason ? emptyLabel+" · "+blankReason : emptyLabel}
                onClick={()=>openPlan("new")}>
                <File size={13} />
              </button>
            </>}
            {deleteButton(false)}
            {templateButtons(false)}
            {plans && actions && (
              <button className="pm-copy-plate" disabled={!!copyReason}
                aria-label={toPlate} title={copyReason ? toPlate+" · "+copyReason : toPlate}
                onClick={()=>void copy(true)}>
                <Grid2X2Plus size={13} />
              </button>
            )}
            {plans && (
              <button
                className="pm-plan-list"
                data-count={plans.rows.length}
                disabled={busy}
                aria-label={listLabel}
                title={listLabel + " · " + plans.rows.length}
                onClick={() => openPlan("list")}
              >
                <CalendarDays size={13} />
              </button>
            )}
          </div>
          {hidden.length > 0 && (
            <button
              className="pm-warning"
              title={hidden.join(", ")}
              onClick={() => setLayouts(new Map(previews).set(plate, 384))}
            >
              {hidden.length} {l("outside layout · Show 384", "个孔超出板型 · 查看 384 孔")}
            </button>
          )}
          <PlateGrid
            key={JSON.stringify([plate, type])}
            type={type}
            direction={direction}
            l={l}
            busy={busy}
            wells={wells}
            plate={labels.get(plate)??plate}
            activeId={active_id ?? ""}
            specimens={specimens}
            numbers={numbers}
            choices={choices}
            order={order}
            selected={selected}
            reservations={reservations}
            pick={(s) => {
              selectWells(s);
              message("");
            }}
            open={activate}
            menu={(target, x, y, trigger) => setMenu({ ...target, x, y, trigger })}
            display={show}
            color={
              heat
                ? (list) => ({
                    value: value(list),
                    maximum,
                    digits: metric === "events" || metric === "count" ? 0 : 2,
                    eventPercent: metric === "parent" || metric === "total",
                  })
                : undefined
            }
          />
          <div className="well-summary">
            {single && multiple && displayed ? (
              <label className="pm-tube-switch">
                {selected[0]}
                <select
                  aria-label={selected[0] + " · " + l("Display in well", "孔内显示样本")}
                  title={sourceName(displayed) + " · " + displayed.id}
                  disabled={busy}
                  value={displayed.id}
                  onChange={(e) => {
                    const next = members.find(s => s.id === e.target.value);
                    if (next) show(selected[0], next);
                  }}
                >
                  {members.map((s, i) => (
                    <option key={s.id} value={s.id}>
                      {i + 1}/{members.length} · {s.name} · {s.id}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <span>
                {single ? selected[0] : selected.length + l(" wells", " 孔")} · {members.length}
                {zh ? " 管" : members.length === 1 ? " tube" : " tubes"}
              </span>
            )}
            {currentNumber && <b className="pm-current-number" data-long={currentNumber.length>8} title={l("Specimen No.","标本编号")+" · "+currentNumber}>
              #{currentNumber}
            </b>}
            <button
              data-empty={!hasGates}
              disabled={busy || !hasGates}
              title={l("All samples in selected wells", "选中孔的所有样本")}
              onClick={gateCsv}
            >
              {l("Gates CSV", "门统计 CSV")}
            </button>
          </div>
          <small
            className="pm-hint"
            title={l(
              "Double-click or Enter to open · Right-click or Shift+F10 for actions · Arrows to select · Shift for range · Ctrl/⌘ + click or Space to toggle · Drag for rectangle",
              "双击或 Enter 打开 · 右键或 Shift+F10 操作 · 方向键选孔 · Shift 连选 · Ctrl/⌘ 加单击或空格多选 · 拖动框选",
            )}
          >
            {reservations.size > 0 && (
              <span className="pm-plan-count" data-count={reservations.size}>
                {l("Planned", "预排")} {reservations.size} ·{" "}
              </span>
            )}
            {reservations.size && !order ? l("Underline = data · ▸ multiple", "下划线为数据 · ▸ 多管") : hint}
          </small>
          {notice && (
            <small className="pm-template-status" role="status" title={notice}>
              {notice}
            </small>
          )}
          <div className="well-choices">
            {members.map((s) => {
              const w = s.location!.well;
              const chosen = shown(w)?.id === s.id;
              return (
                <div key={s.id}>
                  {(wells.get(w)?.length ?? 0) > 1 && (
                    <button
                      disabled={busy}
                      title={l("Display in well", "设为孔内显示样本")}
                      aria-pressed={chosen}
                      onClick={() => show(w, s)}
                    >
                      {chosen ? "◉" : "○"}
                    </button>
                  )}
                  <button
                    disabled={busy}
                    title={sourceName(s)}
                    onClick={() => {
                      show(w, s);
                      select(s.id);
                    }}
                  >
                    {mergedIds?.has(s.id) && (
                      <GitMerge size={12} aria-label={l("Merged sample", "合并样本")} />
                    )}
                    {w} · {s.name} · {s.id} ↗
                  </button>
                  <small>
                    {s.events.toLocaleString()} · {s.plots.length}
                    {zh ? " 图" : s.plots.length === 1 ? " plot" : " plots"} · {s.gates.length}
                    {zh ? " 门" : s.gates.length === 1 ? " gate" : " gates"}
                  </small>
                  {single && chosen && (
                    <>
                      {s.plots
                        .filter((p) => p.visible)
                        .map((p) => (
                          <button key={p.id} className="well-plot" disabled={busy} onClick={() => onPlot(p)}>
                            {p.name}
                          </button>
                        ))}
                      {s.gates.map((g) => (
                        <button
                          key={g.id}
                          className="well-gate"
                          disabled={busy || g.available === false}
                          onClick={() => onGate(s, g)}
                        >
                          {g.name} · {g.count?.toLocaleString() ?? "—"}
                        </button>
                      ))}
                    </>
                  )}
                </div>
              );
            })}
          </div>
          {active && mapped.has(plate) && (
            <div className="heat-controls">
              <label>
                <input type="checkbox" checked={heat} onChange={(e) => showHeat(e.target.checked)} />
                {zh ? "热图" : "Heat map"}
              </label>
              <button disabled={busy} onClick={() => showFullHeat(true)}>
                {zh ? "编辑和导出热图" : "Edit & export heat map"}
              </button>
              {fullHeat &&
                createPortal(
                  <BatchAnalysis
                    workspace={workspace}
                    source={active}
                    samples={samples}
                    run={run}
                    busy={busy}
                    error=""
                    close={() => showFullHeat(false)}
                    initialTab="heat"
                    initialPlate={plate}
                    initialMetric={
                      heat && gate && names.includes(gate)
                        ? (metric as "events" | "count" | "parent" | "total")
                        : "events"
                    }
                    initialGate={names.includes(gate) ? gate : ""}
                  />,
                  document.body,
                )}
              {heat && (
                <>
                  <select
                    aria-label={zh ? "热图指标" : "Heat metric"}
                    value={metric}
                    onChange={(e) => setMetric(e.target.value)}
                  >
                    <option value="events">{zh ? "总事件" : "Events"}</option>
                    <option value="count">{zh ? "门内事件" : "Gate count"}</option>
                    <option value="parent">{zh ? "占父群 %" : "% parent"}</option>
                    <option value="total">{zh ? "占总群 %" : "% total"}</option>
                  </select>
                  {metric !== "events" && (
                    <select
                      aria-label={zh ? "热图门" : "Heat gate"}
                      value={names.includes(gate) ? gate : ""}
                      onChange={(e) => setGate(e.target.value)}
                    >
                      <option value="">{zh ? "选门名" : "Gate name"}</option>
                      {names.filter(Boolean).map((n) => (
                        <option key={n}>{n}</option>
                      ))}
                    </select>
                  )}
                  <small>
                    0 – {formatNumber(maximum, 0)} · {zh ? "灰色无唯一值" : "Gray = no unique value"}
                  </small>
                  {metric !== "events" && (
                    <small>
                      {zh ? "按同名门显示，请核对各管门定义" : "By gate name. Check gate definitions."}
                    </small>
                  )}
                </>
              )}
            </div>
          )}
          {menu && !busy && (
            <WellMenu
              x={menu.x}
              y={menu.y}
              trigger={menu.trigger}
              title={menu.header || menuTubes.length > 1
                ? [menu.header ?? menuWell, !single && selected.length + l(" wells", " 孔"), labels.get(plate) ?? plate].filter(Boolean).join(" · ")
                : (labels.get(plate) ?? plate) + " · " + (single ? menuWell : selected.length + l(" wells", " 孔"))}
              close={() => setMenu(undefined)}
              toolsLabel={l("Specimens & wells", "标本与孔位")}
              tools={
                <>
                  {displayedScope}
                  <button role="menuitem" disabled={!representatives.length} onClick={() => begin("rename")}>
                    {l("Rename samples…", "重命名样本…")}
                  </button>
                  <button role="menuitem" disabled={!representatives.length} onClick={() => begin("new")}>
                    {l("Create specimens…", "批量创建标本…")}
                  </button>
                  {(single || !onMoveSamples) && (
                    <button role="menuitem" disabled={!representatives.length} onClick={() => begin("move")}>
                      {l("Move to specimen…", "移入已有标本…")}
                    </button>
                  )}
                  <button role="menuitem" disabled={!representatives.length} onClick={() => begin("preserve")}>
                    {l("Move to plate · keep wells…", "移至其他板 · 保留孔号…")}
                  </button>
                  <button
                    role="menuitem"
                    disabled={!representatives.some((s) => s.manual_location)}
                    onClick={() => begin("restore")}
                  >
                    {l("Restore file locations…", "恢复文件映射…")}
                  </button>
                  <button role="menuitem" onClick={() => begin("list")}>
                    {l("Work list…", "工作清单…")}
                  </button>
                  <hr />
                  <button role="menuitem" disabled={!active} onClick={() => begin("assign")}>
                    {l("Assign samples here…", "分配样本到此处…")}
                  </button>
                  <button role="menuitem" disabled={!mapped.has(plate)} onClick={() => showFullHeat(true)}>
                    {l("Edit & export heat map", "编辑和导出热图")}
                  </button>
                </>
              }
            >
              {menuWell && menuTube && (single || menuTubes.length > 1) && (
                <div role="group" className="pm-tube-options" aria-label={menuWell + " · " + l("Display in well", "孔内显示样本")}>
                  {menuTubes.map((s) => (
                    <button
                      role="menuitemradio"
                      title={sourceName(s) + " · " + s.id + (s.id === active_id ? l(" · Active sample", " · 当前分析样本") : "")}
                      aria-checked={menuTube.id === s.id}
                      aria-current={s.id === active_id}
                      key={s.id}
                      onClick={() => show(menuWell, s)}
                    >
                      <span aria-hidden>{menuTube.id === s.id ? "✓" : ""}</span>
                      <span className="pm-tube-name">
                        {mergedIds?.has(s.id) && (
                          <GitMerge size={12} aria-label={l("Merged sample", "合并样本")} />
                        )}
                        {s.name}
                      </span>
                      <span className="pm-tube-id">{s.id}</span>
                    </button>
                  ))}
                </div>
              )}
              {planning?.free && (
                <>
                  <button role="menuitem" className="pm-plan-new" disabled={!!blankReason}
                    title={single || activeReason ? emptyLabel : newLabel}
                    onClick={() => openPlan("new", false, !single && !activeReason)}>
                    {l("New samples…", "新建样本…")}
                  </button>
                  <button role="menuitem" className="pm-plan-batch" onClick={() => openPlan("new", true)}>
                    {l("Batch create specimens…", "批量创建标本…")}
                  </button>
                </>
              )}
              {menuWell && single && planning?.planned.length === 1 && workTemplates && (
                <button
                  role="menuitem"
                  className="pm-import-file"
                  disabled={!!pendingReason || !target}
                  title={target ? target.name + " · Enter" : l("Well unavailable", "孔位不可用")}
                  onClick={() => importFile(menuWell)}
                >
                  {l("Import FCS file…", "导入 FCS 文件…")}
                </button>
              )}
              {single && target && workTemplates && (
                <button role="menuitem" className="pm-edit-blank" disabled={!!pendingReason}
                  title={target.name}
                  onClick={() => {
                    if (!pendingReason && !pending.current) workTemplates.blank.open({kind:"edit", id:target.id});
                  }}>
                  {l("Edit blank sample…", "编辑空样本…")}
                </button>
              )}
              {!!planning?.planned.length && (!single || !workTemplates) && (
                <button
                  role="menuitem"
                  className="pm-plan-import"
                  disabled={planning.conflict}
                  title={
                    planning.conflict
                      ? l("A planned well already contains a sample.", "预排孔已被样本占用。")
                      : undefined
                  }
                  onClick={() => openPlan("import")}
                >
                  {l("Batch import FCS…", "批量导入 FCS…")}
                </button>
              )}
              {displayedScope}
              {single && displayed && wellEvents && (
                <button
                  className="pm-copy-events"
                  role="menuitem"
                  disabled={!!pendingReason || !canCopyEvents(displayed, workspace)}
                  title={sourceName(displayed)}
                  onClick={() => {
                    if (pending.current || pendingReason) return;
                    wellEvents.copy(displayed);
                  }}
                >
                  <Copy size={13} />
                  {l("Copy events", "复制事件")}
                </button>
              )}
              {single && displayed && onSampleMenu && (
                <button
                  className="pm-sample-menu"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={false}
                  aria-description={sourceName(displayed)}
                  title={sourceName(displayed)}
                  onClick={event => {
                    setMenu(undefined);
                    onSampleMenu(event, displayed, menu.trigger);
                  }}
                  onKeyDown={event => {
                    if (event.key !== "ArrowRight") return;
                    setMenu(undefined);
                    onSampleMenu(event, displayed, menu.trigger);
                  }}
                >
                  {l("Sample actions", "样本操作")}<ChevronRight size={14} aria-hidden />
                </button>
              )}
              {menuWell && single && menuTube && (
                <button role="menuitem" onClick={() => activate(menuWell)}>
                  {l("Open sample", "打开样本")}
                </button>
              )}
              {onMergeInfo && displayed && mergedIds?.has(displayed.id) && (
                <button role="menuitem" onClick={() => onMergeInfo([displayed.id])}>
                  {l("View merge information…", "合并来源…")}
                </button>
              )}
              {remove && !!allReady && (
                <button className="pm-delete-events" role="menuitem" aria-haspopup="dialog"
                  disabled={!!pendingReason} onClick={() => remove(displayedIds, "events")}>
                  {l("Delete events…", "删除事件…")}
                </button>
              )}
              {(!!displayedIds.length || withPlans) && deleteButton(true)}
              {!single && onMoveSamples && representatives.length > 0 && (
                <button className="pm-move-specimen" role="menuitem" aria-haspopup="dialog"
                  disabled={!!pendingReason || !allReady || !!planning?.conflict}
                  onClick={() => onMoveSamples(displayedIds)}>
                  {l("Move to specimen…", "移动到标本…")}
                </button>
              )}
              {templateButtons(true)}
              {plans && actions && (representatives.length > 0 || withPlans) && (
                <button
                  role="menuitem"
                  className="pm-plan-duplicate"
                  disabled={!!copyReason}
                  title={copyReason || l("Displayed samples only", "仅复制孔内显示样本")}
                  onClick={() => void copy(true)}
                >
                  {toPlate}
                </button>
              )}
              <button
                role="menuitem"
                className={planning?.free || allPlanned ? "pm-plan-names" : undefined}
                disabled={!canPasteNames}
                aria-haspopup="dialog"
                title={pendingReason || (!canPasteNames
                  ? l("Select only empty, planned or loaded wells.", "空孔、预排孔和已载入孔请分开选择。")
                  : planning?.free ? l("Plan sample names in empty wells", "在空孔预排样本名")
                  : allPlanned ? l("Rename planned samples", "修改预排样本名") : undefined)}
                onClick={() => {
                  if (planning?.free) openPlan("names");
                  else if (allPlanned) selectNames({
                    targets: selected.map(w => reservations.get(w)!), direction, trigger: menu.trigger,
                  });
                  else begin("paste");
                }}
              >
                {l("Paste sample names…", "粘贴样本名…")}
              </button>
              {branches && removeBranches && (
                <>
                  <hr />
                  <button className="pm-delete-specimen" role="menuitem" aria-haspopup="dialog"
                    disabled={!!pendingReason || !branches.roots}
                    title={branches.issue || l("Includes all samples in the specimens", "包括标本下的全部样本")}
                    onClick={() => { if (branches.roots) removeBranches(branches.roots); }}>
                    {l(branches.roots?.length === 1 ? "Delete specimen…" : "Delete specimens…", "删除标本…")}
                    {branches.total != null && <small>{branches.total} {l("samples", "个样本")}</small>}
                  </button>
                </>
              )}
              {multiple ? (
                <small className="pm-scope" data-scope="all">
                  {single ? l("All tubes in this well", "本孔全部样本") : l("All tubes in selected wells", "选中孔全部样本")} · {members.length}
                </small>
              ) : members.length > 0 && <hr />}
              {onMerge && members.length > 1 && (
                <button
                  role="menuitem"
                  title={l("All samples in selected wells", "选中孔的所有样本")}
                  onClick={() => onMerge(members.map((s) => s.id))}
                >
                  {l("Merge as new sample…", "合并为新样本…")}
                </button>
              )}
              {onImages && members.some((s) => s.plots.length) && (
                <button role="menuitem" onClick={() => onImages({ ids: members.map((s) => s.id) })}>
                  {l("Export plots…", "导出图…")}
                </button>
              )}
              {onKeywords && showDetails && (
                <button role="menuitem" onClick={() => onKeywords(members.map((s) => s.id))}>
                  {l("Edit keywords…", "编辑关键字…")}
                </button>
              )}
              {onInfo && showDetails && (
                <button role="menuitem" onClick={() => onInfo(members.map((s) => s.id))}>
                  {l("Sample information…", "样本信息…")}
                </button>
              )}
              {members.length > 0 && (
                <button role="menuitem" disabled={!members.some((s) => s.gates.length)} onClick={gateCsv}>
                  {l("All gate counts CSV", "全部门统计 CSV")}
                </button>
              )}
              <hr />
              {plans && (
                <button role="menuitem" className="pm-plan-list" onClick={() => openPlan("list")}>
                  {listLabel}
                </button>
              )}
            </WellMenu>
          )}
        </>
      )}
      {expanded && samples.some((s) => !s.location) && (
        <details className="unmapped">
          <summary>
            {zh ? "未映射" : "Unmapped"} · {samples.filter((s) => !s.location).length}
          </summary>
          {samples
            .filter((s) => !s.location)
            .map((s) => (
              <button key={s.id} disabled={busy} onClick={() => select(s.id)}>
                {s.name} · {s.id}
              </button>
            ))}
        </details>
      )}

      {plans && nameSelection && (
        <PlannedNames workspace={workspace} plans={plans} selection={nameSelection}
          busy={busy || copying} close={() => selectNames(undefined)}
          applied={after => {
            rememberPlan(planUndo(workspace, plans, after, "names", workLayout));
            selectNames(undefined);
            message(l("Sample names updated", "已更新样本名"));
          }}
        />
      )}
      {plans && planAction && (
        <PlatePlanDialog
          portal={panel.current?.closest(".ff-studio")}
          copiedWells={copied?.wells}
          workspace={workspace} plateInfo={plateInfo} format={format}
          plans={plans}
          numbers={numbers}
          action={planAction}
          onCreated={(after, records) => {
            const kind = records ? "plate" : planAction.copies ? "copies" : "create";
            rememberPlan(planUndo(workspace, plans, after, kind, workLayout, records));
          }}
          busy={busy}
          run={run}
          close={() => plan(undefined)}
        />
      )}
      {templatesEnabled && copied && targets && (
        <PlateTemplateDialog
          portal={panel.current?.closest(".ff-studio")}
          workspace={workspace} labels={labels} numbers={numbers}
          sources={copied.sources}
          sourceWells={copied.wells}
          targets={targets}
          plans={plans}
          onReplaced={after => {
            if (!plans) return;
            rememberPlan(planUndo(workspace, plans, after, "templates", workLayout));
            message(l("Planned templates updated", "已更新预排模板") + " · " + targets.length);
          }}
          busy={busy}
          run={run}
          close={() => setTargets(undefined)}
        />
      )}
      {overview && <PlateOverview preferred={plate} layouts={layouts} labels={labels}
        data={experimentOverview(workspace,[...(plans?.rows??[]),...(plans?.other??[])])}
        close={()=>showOverview(false)}/>}
      {work &&
        createPortal(
          <PlateWorkList labels={labels} layouts={layouts} records={catalog?.records}
            workTemplates={workTemplates}
            onKeywords={onKeywords}
            l={l}
            workspace={workspace}
            plate={plate}
            type={type}
            direction={direction}
            draft={work}
            choices={choices}
            busy={busy}
            run={run}
            close={() => setWork(undefined)}
            done={done}
          />,
          document.body,
        )}
    </section>
  );
}
