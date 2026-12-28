import { useChannelAliases, useDisplayChannels } from "./AliasContext";
import { aliasValues } from "./channel-aliases";
import type { VisibleLayer } from "./overlay-paint";
import { axisGainRows, gainStar, gainText, gainTitle, postGainFactor } from "./gain-indicator";
import { Fragment, type Ref, useImperativeHandle, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Tags, Check, ChevronDown, ChevronLeft, ChevronRight, ListFilter, RotateCcw, Search, SlidersHorizontal, X, ZoomIn, ZoomOut } from "lucide-react";
import { useI18n } from "./i18n";
import { axisParameterChange, parameterGroups, parameterVisible } from "./parameter-visibility";
import { studioParameters } from "./studio-parameters";
import { transformDefaults } from "./AxisControls";
import AxisLimitForm from "./AxisLimitForm";
import "./styles/PlotAxes.css";
import "./styles/AxisPopup.css";
import { automaticLogicle, resetHint } from "./axis-reset";
import { axisIdentitySuffix, axisLimitText } from "./axis-ticks";
import { pointerZoom, preserveCountRange, type ZoomBox, type ZoomPoint, type ZoomTool } from "./range-actions";
import {
  belowZeroAnchor,
  belowZeroDrag,
  belowZeroSource,
  logicleScale,
  maxBelowZero,
  previewBelowZero,
  type AxisPreview,
} from "./axis-preview";
import type {
  AxisRanges,
  Channel,
  PlotState,
  Sample,
  PlotData,
  PlotAxisChange,
  PlotSettings,
  Transform,
} from "./types";

type Axis = "x" | "y";
type Direction = Axis | "both";
type Limits = [number, number];
export type OpenPlotAxis = (axis: Axis, mode: "channel" | "scale") => void;
export type AxisActions = {
  openAxis?: Ref<OpenPlotAxis>;
  // A menu for an interactive plot inside a modal must stay in its top layer.
  popupRoot?: () => HTMLElement | null;
  compact?: boolean;
  sample: Sample;
  plot: PlotState;
  busy: boolean;
  pan: boolean;
  zoomTool?: ZoomTool;
  onExitTool?: () => void;
  changeKind?: (kind:"histogram"|"scatter", settings:PlotSettings) => void;
  editAliases?: (index:number)=>void;
  clearPostGain?: (sample: Sample, channel: number) => void;
  apply: (
    settings: PlotSettings,
    ranges?: AxisRanges,
    edit?: PlotAxisChange,
    display?: Partial<AxisRanges>,
  ) => false | void | Promise<false | void>;
};
export function channelTitle(c: Channel, gain?: number) {
  const name = c.name + gainStar(gain);
  return c.label?.trim() && c.label.trim() !== c.name ? name + " · " + c.label : name;
}
function changeRange([a, b]: Limits, delta: number, factor: number, counts: boolean): Limits {
  const size = (b - a) * factor;
  const start = (a + b - size) / 2 - delta * (b - a);
  const low = counts ? Math.max(0, start) : start;
  return [low, low + size];
}

// Keep the disambiguating detector visible when the stain name overflows.
function AxisName({ label }: { label: string }) {
  const suffix = axisIdentitySuffix(label);
  if (!suffix) return <strong>{label}</strong>;
  return (
    <strong className="axis-identifier">
      <span>{label.slice(0, -suffix.length)}</span>
      <span>{suffix}</span>
    </strong>
  );
}

const studioForAxis = (target: Element) =>
  target.closest(".plots-grid .plot-tile")?.closest<HTMLElement>(".ff-studio");

type Menu = {
  mode: "channel" | "scale";
  studio?: HTMLElement | null;
  field?: "limits" | "bi";
  axis: Axis;
  left: number;
  top: number;
};
export default function PlotAxes({
  gainLayers,
  actions,
  bottom,
  data,
  width,
  height,
  left,
  top,
  xLabel,
  yLabel,
  multipliers,
  profileAxis,
  viewport,
  preview,
}: {
  actions: AxisActions;
  bottom?:number;
  data: PlotData;
  width: number;
  height: number;
  left: number;
  top: number;
  xLabel: string;
  yLabel: string;
  profileAxis?: boolean;
  gainLayers?: VisibleLayer[];
  multipliers: Record<Axis, string>;
  viewport: AxisPreview | null;
  preview: (ranges: AxisPreview | null) => void;
}) {
  const { plot, sample, apply, busy } = actions;
  const captions = useDisplayChannels(sample);
  const { settings } = plot;
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
  const [menu, open] = useState<Menu | null>(null);
  const appliedMenu = useRef<Menu | null>(null);
  const axisButtons = useRef<Partial<Record<Axis, HTMLButtonElement | null>>>({});
  const [selection, setSelection] = useState<ZoomBox>();
  const zoomTool = actions.zoomTool;
  const frame = useRef(0);
  const gesture = useRef<
    | {
        pointer: number;
        x: number;
        y: number;
        dir: Direction;
        zoom: boolean;
        pan: boolean;
        target?: { tool: ZoomTool; start: ZoomPoint; dragged: boolean };
        end?: "lower" | "upper";
        below?: number;
      }
    | undefined
  >(undefined);
  const suppress = useRef(false);
  const histogram = plot.kind === "histogram";
  const range = (a: Axis): Limits =>
    a === "x" ? [data.bounds[0], data.bounds[1]] : [data.bounds[2], data.bounds[3]];
  async function commitView(ranges: Partial<AxisRanges>) {
    if (profileAxis && !ranges.x) return;
    const display = preserveCountRange(data, ranges, profileAxis);
    // A declined gate warning never starts a job, so no busy/data change
    // will retire the temporary pointer projection for us.
    if (await apply(settings, undefined, undefined, display) === false) preview(null);
  }
  function reset() {
    if (!gesture.current) return;
    if (gesture.current.target) {
      suppress.current = true;
      setSelection(undefined);
    }
    cancelAnimationFrame(frame.current);
    gesture.current = undefined;
    preview(null);
  }
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        reset();
        open(null);
      }
    };
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", reset);
      reset();
    };
  }, []);
  useLayoutEffect(() => {
    reset();
  }, [busy, width, height, left, top, data, actions.pan, zoomTool, profileAxis]);
  useLayoutEffect(() => {
    // Apply keeps only this menu through the resulting edit. An unrelated
    // job, focus change or plot switch must not reopen a stale editor.
    if (!busy) return;
    const retained = appliedMenu.current;
    appliedMenu.current = null;
    open(current => current === retained ? current : null);
  }, [busy]);
  useLayoutEffect(() => { open(null); }, [sample.id, plot.id]);
  function zoomAt(e: React.PointerEvent) {
    const g = gesture.current!;
    const { tool, start, dragged } = g.target!;
    const end = { x: start.x + e.clientX - g.x, y: start.y + e.clientY - g.y };
    return pointerZoom(data, tool, g.dir, start, end, width, height, dragged, profileAxis);
  }
  function adjust(a: Axis, fraction: number, zoom: number): Limits {
    const g = gesture.current!;
    const [lo, hi] = range(a),
      span = hi - lo,
      counts = a === "y" && histogram;
    if (!g.end) return changeRange([lo, hi], g.zoom ? 0 : fraction, g.zoom ? 1 / zoom : 1, counts);
    const size = span * Math.exp(Math.max(-3, Math.min(3, (g.end === "lower" ? 1 : -1) * fraction)));
    return g.end === "upper" ? [lo, lo + size] : [counts ? Math.max(0, hi - size) : hi - size, hi];
  }
  function proposal(dx: number, dy: number): Partial<AxisRanges> {
    const { dir, zoom } = gesture.current!;
    const scale = zoomFactor(dx, dy);
    const result: Partial<AxisRanges> = {};
    // A pure horizontal or vertical pan must not pin or broadcast the
    // untouched Auto axis. A two-axis zoom intentionally moves both.
    if (dir !== "y" && (zoom || dx !== 0)) result.x = adjust("x", dx / width, scale);
    if (!profileAxis && dir !== "x" && (zoom || dy !== 0)) result.y = adjust("y", -dy / height, scale);
    return result;
  }
  function dragBelow(axis: Axis, initial: number, dx: number, dy: number) {
    const transform = settings[axis === "x" ? "x_transform" : "y_transform"];
    if (transform.type !== "logicle") return initial;
    const [lo, hi] = range(axis);
    const delta = (axis === "x" ? dx / width : -dy / height) * (hi - lo);
    const inset = ((hi - lo) * 22) / (axis === "x" ? width : height);
    return belowZeroDrag(transform, initial, delta, [lo + inset, hi - inset]);
  }
  function applyBelow(axis: Axis, magnitude?: number) {
    open(null);
    // A below-zero edit is a transform change, never a local viewport edit.
    // Keep the existing affected-gates confirmation and undo transaction.
    apply(
      settings,
      undefined,
      magnitude === undefined ? automaticLogicle(axis, plot, data) : { axis, mode: "below_zero", magnitude },
    );
  }
  const channelTarget = (dir: Axis, target: Element, keyboard=false) =>
    (keyboard || (!!target.closest(".axis-caption") && !target.closest("small,.axis-multiplier"))) &&
    (!(dir === "y" && histogram) || !!actions.changeKind);
  const events = (dir: Direction) => ({
    onContextMenu: (e: React.MouseEvent) => {
      if (dir === "both") return;
      e.preventDefault();
      e.stopPropagation();
      if (busy) return;
      const studio = studioForAxis(e.currentTarget);
      const target = e.target as Element;
      const caption = studio && target.closest(".axis-caption");
      open({
        axis: dir, studio,
        mode: channelTarget(dir, caption ?? target) ? "channel" : "scale",
        field: target.closest(".axis-below-zero") ? "bi" : undefined,
        left: e.clientX,
        top: e.clientY,
      });
    },
    onClick: (e: React.MouseEvent) => {
      if (dir === "both" || (suppress.current && e.detail !== 0) || busy) return;
      if ((e.target as Element).closest(".axis-below-zero")) {
        if (e.detail === 2) applyBelow(dir);
        return;
      }
      const r = e.currentTarget.getBoundingClientRect();
      if (e.detail && (e.target as Element).closest(".axis-limit")) {
        if (e.detail === 2) {
          open(null);
          apply(settings, {
            ...plot.axis_ranges,
            x: plot.axis_ranges?.x ?? null,
            y: plot.axis_ranges?.y ?? null,
            [dir]: null,
          });
        }
        return;
      }
      // Pointer capture for axis dragging retargets caption clicks to the axis.
      const hit = e.detail ? document.elementFromPoint(e.clientX, e.clientY) : null;
      const target = hit && e.currentTarget.contains(hit) ? hit : e.target as Element;
      const studio = studioForAxis(e.currentTarget);
      // A short label's center may land on the power-of-ten suffix. Treat
      // the entire caption as one target. The tick strip opens scale actions.
      const caption = studio && target.closest(".axis-caption");
      const channel = channelTarget(dir, caption ?? target, !e.detail);
      open({
        axis: dir,
        mode: channel ? "channel" : "scale",
        studio,
        field: channel || studio ? undefined : "limits",
        left: e.detail ? e.clientX : r.left,
        top: e.detail ? e.clientY : r.bottom,
      });
    },
    onPointerDown: (e: React.PointerEvent) => {
      if (busy || e.button !== 0 || e.ctrlKey || !e.isPrimary) return;
      suppress.current = false;
      const handle = (e.target as Element).closest(".axis-limit");
      const below = (e.target as Element).closest(".axis-below-zero");
      // The label and tick strip move just this coordinate without changing
      // tools. Endpoints, the Bi triangle and explicit zoom retain priority.
      const pan = e.altKey || (actions.pan && !handle) ||
        (dir !== "both" && !handle && !below && !zoomTool && !e.shiftKey && data.available !== false);
      const target = zoomTool && !handle && !below && !pan && !e.shiftKey;
      // The hit region for a single axis has the same left or top edge as
      // the event viewport. The perpendicular coordinate is never applied.
      const rect = target ? e.currentTarget.getBoundingClientRect() : undefined;
      gesture.current = {
        target: target && rect ? {
          tool: zoomTool,
          start: { x: e.clientX - rect.left, y: e.clientY - rect.top },
          dragged: false,
        } : undefined,
        below: below ? Number(below.getAttribute("aria-valuenow")) : undefined,
        end:
          handle && !pan && !e.shiftKey ? (handle.classList.contains("low") ? "lower" : "upper") : undefined,
        pointer: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        dir,
        pan,
        zoom: e.shiftKey,
      };
      // Capture the handle itself so its double-click can restore auto range.
      (handle ?? e.currentTarget).setPointerCapture(e.pointerId);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const g = gesture.current;
      if (!g || g.pointer !== e.pointerId) return;
      if (g.target) {
        if (!g.target.dragged && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 4) return;
        g.target.dragged = true;
        const box = zoomAt(e)?.box;
        cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(() => setSelection(box));
        return;
      }
      const dx = dir === "y" ? 0 : e.clientX - g.x,
        dy = dir === "x" ? 0 : e.clientY - g.y;
      if (Math.hypot(dx, dy) < 4 && !suppress.current) return;
      suppress.current = true;
      if (g.below !== undefined && dir !== "both") {
        const initial = g.below;
        cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(() => {
          const magnitude = dragBelow(dir, initial, dx, dy);
          preview(
            magnitude === initial
              ? null
              : previewBelowZero(
                  dir,
                  magnitude,
                  sample.channels[settings[dir]].range,
                  settings,
                  data.bounds,
                  dir === "x" ? width : height,
                  histogram,
                ),
          );
        });
        return;
      }
      if (!g.end && !g.zoom && !g.pan) return;
      // Preview transformed bounds only. Never scale a canvas, label or control.
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => {
        const next: AxisPreview = proposal(dx, dy);
        if (g.end && dir !== "both") next.tip = { axis: dir, end: g.end };
        preview(next);
      });
    },
    onPointerCancel: reset,
    onLostPointerCapture: reset,
    onPointerUp: (e: React.PointerEvent) => {
      const g = gesture.current;
      if (!g || e.pointerId !== g.pointer) return;
      if (g.target) {
        const next = zoomAt(e);
        reset();
        if (next && !busy && data.available !== false) {
          preview(next.ranges);
          commitView(next.ranges);
        }
        return;
      }
      if (!suppress.current || busy) return reset();
      if (g.below !== undefined && dir !== "both") {
        const magnitude = dragBelow(dir, g.below, e.clientX - g.x, e.clientY - g.y);
        reset();
        if (Number.isFinite(magnitude) && magnitude !== g.below) applyBelow(dir, magnitude);
        return;
      }
      if (!g.end && !g.zoom && !g.pan) return reset();
      const dx = dir === "y" ? 0 : e.clientX - g.x,
        dy = dir === "x" ? 0 : e.clientY - g.y;
      const ranges = proposal(dx, dy);
      const changed = (["x", "y"] as const).some((a) => ranges[a]?.some((v, i) => v !== range(a)[i]));
      if (!changed || (!dx && !dy)) return reset();
      cancelAnimationFrame(frame.current);
      gesture.current = undefined;
      preview(ranges);
      commitView(ranges);
    },
  });
  function zoomFactor(dx: number, dy: number) {
    return Math.min(8, Math.max(1 / 8, Math.exp(2 * (dx / width - dy / height))));
  }
  const zoomHelp = profileAxis
    ? zoomTool === "in"
      ? (zh ? "点击或水平框选放大 X 轴 · Esc 退出" : "Click or drag horizontally to zoom in on X · Esc to exit")
      : (zh ? "每次点击扩大 X 轴范围 20% · Esc 退出" : "Click to widen X by 20% · Esc to exit")
    : zoomTool === "in"
      ? (zh ? "点击定点放大或拖框放大 · 拖动轴标题只放大该轴 · Esc 退出" : "Click or drag a box to zoom in · Drag an axis to zoom it alone · Esc to exit")
      : (zh ? "每次点击增加 20% 范围 · 点击轴标题只缩小该轴 · Esc 退出" : "Click to widen by 20% · Click an axis to zoom it alone · Esc to exit");
  const controls = useRef<HTMLDivElement>(null);
  useImperativeHandle(actions.openAxis, () => (axis, mode) => {
    if (busy || gesture.current) return;
    const target = controls.current?.querySelector<HTMLButtonElement>('button[data-axis="' + axis + '"]');
    if (!target) return;
    target.scrollIntoView({block:"nearest", inline:"nearest"});
    target.focus({preventScroll:true});
    const { left, bottom } = target.getBoundingClientRect();
    open({
      axis, mode, left, top: bottom,
      field: mode === "scale" ? "limits" : undefined,
      studio: studioForAxis(target),
    });
  }, [busy]);

  function editKey(event: React.KeyboardEvent<HTMLElement>, axis: Axis, field: "limits" | "bi") {
    if (event.ctrlKey || event.metaKey || event.altKey ||
      !(event.key === "F2" || event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return false;
    event.preventDefault();
    event.stopPropagation();
    if (!busy && !event.repeat && !gesture.current) {
      const r = event.currentTarget.getBoundingClientRect();
      const studio = studioForAxis(event.currentTarget);
      open({axis, mode:"scale", studio, left:r.left, top:r.bottom,
        field: studio && event.key !== "F2" && field === "limits" ? undefined : field});
    }
    return true;
  }
  const help = zoomTool ? zoomHelp : zh
    ? "点标题换通道，点刻度调范围 · 拖箭头调范围 · 拖轴平移 · Shift 拖动缩放"
    : "Click the label for channels or the ticks for scale · Drag tips for limits · Drag axis to pan · Shift-drag to zoom";
  return (
    <div
      ref={controls}
      className="axis-controls"
      data-axes=""
      data-zoom-tool={zoomTool}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !zoomTool || !actions.onExitTool) return;
        event.preventDefault();
        reset();
        actions.onExitTool();
      }}
    >
      {(actions.pan || zoomTool) && (
        <div
          className={zoomTool ? "zoom-surface" : "pan-surface"}
          style={{ left, top, width, height }}
          title={zoomTool ? zoomHelp : undefined}
          {...events("both")}
        />
      )}
      {selection && (
        <div className="zoom-selection" aria-hidden
          style={{ ...selection, left: left + selection.left, top: top + selection.top }}
        />
      )}
      {(["x", "y"] as const).map((a) => {
        const horizontal = a === "x";
        const caption = horizontal ? xLabel : yLabel;
        if (!horizontal && profileAxis) return (
          <div key={a} className="plot-axis plot-axis-y" style={{top,left:0,width:left,height,pointerEvents:"none"}}>
            <span className="axis-caption" style={{width:height}}>
              <strong>{caption}</strong>
              {multipliers.y && <span className="axis-multiplier">{multipliers.y}</span>}
            </span>
          </div>
        );
        const gain = horizontal || !histogram ? postGainFactor(sample, settings[a]) : undefined;
        const fullName =
          (horizontal || !histogram) && sample.channels[settings[a]]
            ? channelTitle(captions[settings[a]], gain)
            : caption;
        const transform = settings[(a + "_transform") as "x_transform" | "y_transform"];
        const label = caption;
        const detail = horizontal || !histogram ? fullName + " / " + t(`app.${transform.type}`) : caption;
        const title = gainTitle(gain, zh, detail + (multipliers[a] ? " " + multipliers[a] : ""));
        const span = horizontal ? width : height;
        const compact = span < Math.min(220, 75 + 6 * (label.length + multipliers[a].length));
        const channel = sample.channels[settings[a]];
        const setting = plot.logicle_settings?.[settings[a]];
        const bi =
          transform.type === "logicle" &&
          (horizontal || !histogram) &&
          channel?.range > 1 &&
          data.available !== false
            ? transform
            : undefined;
        const active = viewport?.bi?.axis === a ? viewport.bi : undefined;
        const magnitude = active?.magnitude ?? (bi ? belowZeroAnchor(bi, setting) : 0);
        const [lo, hi] = viewport?.bi ? range(a) : (viewport?.[a] ?? range(a));
        const tip = viewport?.tip?.axis === a ? viewport.tip.end : undefined;
        const limits = tip ? axisLimitText(transform, [lo, hi], !horizontal && histogram) : undefined;
        const fraction = bi && hi > lo ? (logicleScale(bi).forward(magnitude) - lo) / (hi - lo) : 0;
        const marker = Math.max(22, Math.min(span - 22, span * fraction));
        const anchorText =
          (active || belowZeroSource(transform, setting) ? "" : "≈") + magnitude.toLocaleString(locale);
        const sliderName = t("app.axisBelowZero", { axis: a.toUpperCase() });
        return (
          <Fragment key={a}>
            <button
              type="button"
              {...events(a)}
              disabled={busy}
              data-axis={a}
              ref={button => { axisButtons.current[a] = button; }}
              className={"plot-axis plot-axis-" + a}
              style={
                horizontal
                  ? { top: top + height, left, width, height: bottom ?? (actions.compact ? 42 : 57) }
                  : { top, left: 0, width: left, height }
              }
              aria-keyshortcuts="F2 Shift+F10"
              onKeyDown={event => editKey(event,a,"limits")}
              aria-label={a.toUpperCase() + " · " + title}
              aria-haspopup="dialog"
              aria-expanded={menu?.axis === a}
              title={title + " — " + help + (zh ? " · F2 输入范围" : " · F2 to edit limits")}
            >
              {["low", "high"].map((end, i) => (
                <span
                  key={end}
                  className={"axis-limit " + end}
                  title={zh ? "拖动调整范围 · 双击自动范围" : "Drag limit · Double-click for auto range"}
                  aria-hidden="true"
                >
                  {tip === (i ? "upper" : "lower") && limits?.[i] && (
                    <span className="axis-tip-value">{limits[i]}</span>
                  )}
                </span>
              ))}
              <span className="axis-caption" data-short={compact} style={{ width: span }}>
                <AxisName label={label} />
                {multipliers[a] && <span className="axis-multiplier">{multipliers[a]}</span>}
                <ChevronDown size={12} />
              </span>
            </button>
            {bi && (
              <span
                {...events(a)}
                role="slider"
                tabIndex={busy ? -1 : 0}
                aria-disabled={busy}
                aria-label={sliderName}
                aria-haspopup="dialog"
                aria-keyshortcuts="F2 Shift+F10"
                aria-valuemin={0}
                aria-valuemax={maxBelowZero}
                aria-valuenow={magnitude}
                aria-valuetext={anchorText}
                aria-orientation={horizontal ? "horizontal" : "vertical"}
                className={"axis-below-zero axis-below-" + a}
                data-active={active ? true : undefined}
                title={
                  sliderName +
                  " " +
                  anchorText +
                  " · " +
                  (zh ? "拖动调整，双击自动计算" : "Drag to adjust, double-click to reset") +
                  (zh ? " · F2 输入数值" : " · F2 to edit") +
                  " · " + resetHint(zh, plot, data)
                }
                style={
                  horizontal
                    ? { left: left + marker, top: top + height }
                    : { left, top: top + height - marker }
                }
                onKeyDown={(e) => {
                  if (editKey(e,a,"bi") || busy || e.ctrlKey || e.metaKey || e.altKey) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    applyBelow(a);
                    return;
                  }
                  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const step = Math.max(1, Math.round(magnitude * (e.shiftKey ? 0.1 : 0.01)));
                  const next = Math.max(
                    0,
                    Math.min(
                      maxBelowZero,
                      magnitude + (e.key === "ArrowUp" || e.key === "ArrowRight" ? step : -step),
                    ),
                  );
                  if (next !== magnitude) applyBelow(a, next);
                }}
              >
                {active && <span aria-hidden="true">{anchorText}</span>}
              </span>
            )}
          </Fragment>
        );
      })}
      {menu &&
        createPortal(
          <AxisMenu
            gainLayers={gainLayers}
            key={menu.axis}
            menu={menu}
            profileAxis={profileAxis}
            data={data}
            actions={actions}
            close={() => {
              // A gate warning can open before React unmounts the menu.
              // Capture the persistent axis as its return target, not a menu item.
              if (document.activeElement?.closest(".plot-axis-menu"))
                axisButtons.current[menu.axis]?.focus({ preventScroll: true });
              open(null);
            }}
            continueEditing={() => { appliedMenu.current = menu; }}
            zoom={(factor) =>
              commitView({
                [menu.axis]: changeRange(range(menu.axis), 0, factor, menu.axis === "y" && histogram),
              })
            }
          />,
          actions.popupRoot?.() ?? menu.studio ?? document.body,
        )}
    </div>
  );
}

function AxisMenu({
  gainLayers,
  menu,
  profileAxis,
  actions,
  data,
  close,
  continueEditing,
  zoom,
}: {
  menu: Menu;
  profileAxis?: boolean;
  gainLayers?: VisibleLayer[];
  actions: AxisActions;
  data: PlotData;
  close: () => void;
  continueEditing: () => void;
  zoom: (factor: number) => void;
}) {
  const { locale, t } = useI18n(),
    zh = locale === "zh-CN";
  const { sample, plot, apply } = actions;
  const captions = useDisplayChannels(sample);
  const { axis } = menu,
    { settings } = plot;
  const key = axis === "x" ? "x_transform" : "y_transform",
    current = settings[key],
    index = settings[axis];
  const counts = plot.kind === "histogram" && axis === "y";
  const gain = counts ? undefined : postGainFactor(sample, index);
  const adjusted = actions.clearPostGain ? axisGainRows(sample, plot, axis, gainLayers) : [];
  const clearGain = zh ? "清除后增益" : "Clear post gain";
  const resetName = zh ? "重置零以下范围" : "Reset Below Zero Value";
  const original = plot.axis_ranges ?? { x: null, y: null };
  // Keep the draft mounted across collapse/reopen, without loading a
  // hidden form when the user only wants the channel list.
  const [settingsOpen, showSettings] = useState<boolean | undefined>(menu.field ? true : undefined);
  const [pending, onDraft] = useState(false);
  // Both mouse buttons use the same picker in the worksheet. Keep the
  // grouped signal browser available without mixing it with range edits.
  const studio = !!menu.studio;
  const [page, setPage] = useState(menu.mode);
  const [grouped, group] = useState(false);
  const channelPicker = studio ? page === "channel" : menu.mode === "channel" && !settingsOpen;
  const matrix = studio && channelPicker && !grouped;
  const canPickChannel = !counts || !!actions.changeKind;
  const aliases = !counts && actions.editAliases && channelPicker;
  const scaleLabel = counts ? (zh ? "范围" : "Range") : (zh ? "刻度" : "Scale");
  const switchLabel = channelPicker ? (zh ? "坐标轴设置" : "Axis settings") : (zh ? "选择通道" : "Channels");
  const groupLabel = zh ? "按信号类型分组" : "Group by signal type";
  const aliasLabel = zh ? "通道别名…" : "Channel aliases…";
  const resetBelow = !counts && current.type === "logicle" && (
    <button
      type="button" disabled={pending}
      aria-label={resetName}
      title={resetName + " · " + resetHint(zh, plot, data)}
      onClick={() => {
        close();
        apply(settings, undefined, automaticLogicle(axis, plot, data));
      }}
    >
      <RotateCcw size={15} />
    </button>
  );
  const axisName = (a: Axis) => a === "y" && plot.kind === "histogram"
    ? t("plots.eventCount")
    : channelTitle(captions[settings[a]], postGainFactor(sample, settings[a]));
  const box = useRef<HTMLDivElement>(null);
  const handoff = useRef<{ next?: Axis; previous?: PlotState }>(undefined);
  const [revision, refresh] = useState(0);
  useLayoutEffect(() => {
    const request = handoff.current;
    if (actions.busy || !request) return;
    // A successful automatic fit can have the same numeric result. Clear
    // that submitted draft, but keep an edit if no new plot was returned.
    if (request.previous && request.previous !== plot) {
      handoff.current = { next: request.next };
      refresh(n => n + 1);
      return;
    }
    handoff.current = undefined;
    const other = request.next && box.current?.querySelector<HTMLInputElement>(
      '[data-limit-axis="' + request.next + '"] .axis-bi-editor input:enabled');
    const field = other ?? box.current?.querySelector<HTMLInputElement>(
      request.next ? '.axis-bi-editor input:enabled' : '[data-limit-axis="' + axis + '"] .axis-bound-pair input:enabled');
    field?.focus({preventScroll: true});
    field?.select();
  }, [actions.busy, plot, axis, revision]);
  useLayoutEffect(() => {
    const node = box.current!;
    const position = () => {
      node.style.left = Math.max(8, Math.min(menu.left, window.innerWidth - node.offsetWidth - 10)) + "px";
      node.style.top = Math.max(8, Math.min(menu.top, window.innerHeight - node.offsetHeight - 10)) + "px";
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(node);
    const outside = (e: Event) => {
      if (!node.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", position);
    const trigger = document.activeElement;
    return () => {
      if (trigger instanceof HTMLElement && node.contains(document.activeElement))
        trigger.focus({ preventScroll: true });
      observer.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", position);
    };
  }, [menu]);
  useLayoutEffect(() => {
    const node = box.current!;
    node.scrollTop = 0;
    const field = !channelPicker && settingsOpen ? node.querySelector<HTMLInputElement>(
      '[data-limit-axis="' + axis + '"] ' +
      (menu.field === "bi" ? ".axis-bi-editor" : ".axis-bound-pair") + " input:enabled") : null;
    const target = field ?? (channelPicker
      ? node.querySelector<HTMLElement>('section:not([hidden]) input[type="search"]') ??
        node.querySelector<HTMLElement>('section:not([hidden]) button[aria-pressed="true"]:enabled')
      : node.querySelector<HTMLElement>('.scale-choices button[aria-pressed="true"]:enabled, footer > div button:enabled')) ??
      node.querySelector<HTMLElement>("header button:enabled");
    target?.focus({preventScroll:true});
    if (field) field.select();
    if (target) target.scrollIntoView({block:"nearest", inline:"nearest"});
  }, [menu, axis, channelPicker, settingsOpen, grouped]);
  const change = (transform: Transform) => {
    close();
    if (transform.type === current.type) return;
    apply(
      { ...settings, [key]: transform },
      undefined,
      transform.type === "logicle" ? { axis, mode: "restore" } : undefined,
    );
  };
  function chooseChannel(value:number|"count") {
    const edit=axisParameterChange(plot,axis,value,sample);
    close();
    if(!edit)return;
    if(edit.kind)actions.changeKind?.(edit.kind,edit.settings);
    else apply(edit.settings,undefined,edit.settings[key].type==="logicle" ? {axis,mode:"restore"} : undefined);
  }
  return (
    <div
      ref={box}
      role="dialog"
      aria-label={axis.toUpperCase() + (zh ? " 轴设置" : " axis settings")}
      data-mode={studio ? page : menu.mode}
      data-axis-context={studio ? channelPicker ? (grouped ? "groups" : "channels") : "scale" : undefined}
      aria-busy={actions.busy}
      inert={actions.busy}
      className={matrix ? "plot-axis-menu ff-axis-matrix" : "plot-axis-menu"}
      data-axes=""
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) {event.stopPropagation(); return;}
        if (studio && event.key === "F2" && !pending && !event.repeat &&
            !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          event.stopPropagation();
          setPage("scale");
          showSettings(true);
          return;
        }
        if (event.key === "Tab") {
          const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("button:enabled, input:enabled, select:enabled")]
            .filter(el => el.getClientRects().length);
          const index = controls.indexOf(document.activeElement as HTMLElement);
          if (index < 0 || (event.shiftKey ? index === 0 : index === controls.length - 1)) {
            event.stopPropagation();
            close();
          }
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <header>
        <b>
          {axis.toUpperCase()} {zh ? "轴" : "axis"}
        </b>
        <strong title={gainTitle(gain, zh, axisName(axis))}>{axisName(axis)}</strong>
        {studio && (channelPicker || canPickChannel) && <button type="button" className="axis-switch"
          title={switchLabel} aria-label={switchLabel} disabled={pending}
          onClick={() => setPage(channelPicker ? "scale" : "channel")}>
          {channelPicker ? <><SlidersHorizontal size={13}/>{scaleLabel}</> : <><ChevronLeft size={13}/>{switchLabel}</>}
        </button>}
        {studio && channelPicker && <button type="button" title={groupLabel} aria-label={groupLabel}
          aria-pressed={grouped} disabled={pending} onClick={() => group(!grouped)}><ListFilter size={14}/></button>}
        {studio && aliases && <button type="button" title={aliasLabel} aria-label={aliasLabel}
          disabled={pending} onClick={()=>{close();actions.editAliases?.(index)}}><Tags size={14}/></button>}
        <button aria-label={zh ? "关闭" : "Close"} onClick={close}>
          <X size={15} />
        </button>
      </header>
      {!studio && menu.mode === "channel" && (
        <div className="axis-menu-tools">
          <button className="axis-clear-gain" disabled={pending} aria-expanded={!!settingsOpen} onClick={() => showSettings(!settingsOpen)}>
            <ChevronDown size={13} />{switchLabel}
          </button>
          {aliases &&
            <button className="axis-clear-gain" disabled={actions.busy || pending}
              onClick={()=>{close();actions.editAliases?.(index)}}>
              <Tags size={13}/>{aliasLabel}
            </button>}
          {channelPicker && resetBelow}
        </div>
      )}
      {adjusted.length > 0 && (!studio || channelPicker || settingsOpen) && (
        <div className="axis-gain-rows" role="group" aria-label={clearGain}>
          {gainLayers && <b>{clearGain}</b>}
          {adjusted.map(row => {
            const title = gainTitle(row.value, zh, row.label);
            return (
              <button
                key={row.key}
                className="axis-clear-gain"
                data-gain-sample={row.sample.id}
                disabled={actions.busy || pending}
                aria-label={gainLayers ? clearGain + " · " + title : undefined}
                title={title}
                onClick={() => {
                  close();
                  actions.clearPostGain?.(row.sample, row.index);
                }}
              >
                <RotateCcw size={13} />
                <span className="axis-gain-owner" style={row.color ? { borderLeft: "3px solid " + row.color } : undefined}>
                  {gainLayers ? row.label : clearGain}
                </span>
                <span>×{gainText(row.value)}</span>
              </button>
            );
          })}
        </div>
      )}
      {(!studio || !channelPicker) && !counts && (
        <>
          <div className="scale-choices" role="group" aria-label={scaleLabel}
            onKeyDown={event=>{
              if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
              if (!["Home","End","ArrowLeft","ArrowRight"].includes(event.key)) return;
              const choices = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")];
              const i = choices.indexOf(event.target as HTMLButtonElement);
              if (i < 0) return;
              event.preventDefault();
              event.stopPropagation();
              const next = event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1 :
                (i + choices.length + (event.key === "ArrowLeft" ? -1 : 1)) % choices.length;
              choices[next].focus();
            }}>
            {(["linear", "log10", "logicle", "asinh"] as const).map((type) => (
              <button
                key={type}
                data-scale={type}
                disabled={pending}
                title={t(`app.${type}`)}
                aria-label={t(`app.${type}`)}
                aria-pressed={current.type === type}
                onClick={() => change(transformDefaults(type))}
              >
                {type === "logicle" ? (zh ? "双指数" : "Bi") : t(`app.${type}`)}
              </button>
            ))}
          </div>
        </>
      )}
      {(studio ? canPickChannel : menu.mode === "channel") && (
        <section hidden={!channelPicker}>
          {studio && !grouped
            ? <StudioParameters actions={actions} axis={axis} zh={zh} choose={chooseChannel} />
            : <AxisParameters actions={actions} axis={axis} zh={zh} choose={chooseChannel} />}
        </section>
      )}
      {(!channelPicker || settingsOpen !== undefined) && (
        <footer hidden={channelPicker}>
          <div>
            <button
              disabled={pending}
              onClick={() => {
                close();
                zoom(0.5);
              }}
              aria-label={zh ? "放大" : "Zoom in"}
              title={zh ? "此轴范围缩小一半" : "Halve this axis range"}
            >
              <ZoomIn size={16} />
            </button>
            <button
              disabled={pending}
              onClick={() => {
                close();
                zoom(1.2);
              }}
              aria-label={zh ? "缩小" : "Zoom out"}
              title={zh ? "此轴范围扩大 20%" : "Widen this axis by 20%"}
            >
              <ZoomOut size={16} />
            </button>
            <button
              disabled={pending}
              onClick={() => {
                close();
                apply(settings, { ...original, [axis]: null });
              }}
            >
              {zh ? "自动范围" : "Auto Range"}
            </button>
            {!counts && (
              <button
                disabled={pending || !(sample.channels[index].range > (current.type === "log10" ? 1 : 0))}
                onClick={() => {
                  close();
                  apply(settings, {
                    ...original,
                    [axis]: [current.type === "log10" ? 1 : 0, sample.channels[index].range],
                  });
                }}
              >
                {zh ? "完整范围" : "Full Range"}
              </button>
            )}
            {!settingsOpen && resetBelow}
            {(studio || menu.mode === "scale") && (
              <button type="button" className="axis-settings" disabled={pending} aria-expanded={!!settingsOpen}
                title={zh ? "精确输入范围 · F2" : "Edit limits · F2"} onClick={() => showSettings(!settingsOpen)}>
                {zh ? "设置" : "Settings"}
              </button>
            )}
          </div>
          {settingsOpen !== undefined && (
            <section hidden={!settingsOpen}>
              <AxisLimitForm plot={plot} sample={sample} data={data} axis={axis}
                key={revision}
                labels={{ x: axisName("x"), y: axisName("y") }}
                profileAxis={profileAxis} zh={zh}
                onDraft={onDraft} cancel={close}
                apply={async (stay, ranges, edit) => {
                  if (await apply(settings, ranges, edit) === false) return;
                  if (stay) {
                    handoff.current = { previous: plot, next: edit?.mode === "pair" ? axis : edit && (edit.axis === "x" ? "y" : "x") };
                    continueEditing();
                  } else close();
                }}
              />
            </section>
          )}
        </footer>
      )}
    </div>
  );
}

type ParameterProps = {
  actions: AxisActions;
  axis: Axis;
  zh: boolean;
  choose: (value: number | "count") => void;
};

function StudioParameters({ actions, axis, zh, choose }: ParameterProps) {
  const { sample, plot, changeKind } = actions;
  const captions = useDisplayChannels(sample);
  const counts = axis === "y" && plot.kind === "histogram";
  const current = counts ? undefined : plot.settings[axis];
  const disabled = (i: number) => !!sample.unavailable_channels?.[i] ||
    (counts && !!plot.allowed_kinds && !plot.allowed_kinds.includes("scatter"));
  const [filter, search] = useState("");
  const term = filter.trim().toLowerCase();
  const values = aliasValues(useChannelAliases(), sample);
  const rows = studioParameters(sample, values).map(row => ({
    ...row,
    channels: row.channels.filter(({ index }) => index === current || parameterVisible(sample, index)),
  })).filter(row => row.channels.length);
  const pulse = rows.flatMap(row => row.channels).find(c => c.index === current)?.measure;
  const visible = rows.filter(({ name, alias, channels }) => !term ||
    [name, alias].some(value => value.toLowerCase().includes(term)) || channels.some(({ index }) =>
      [sample.channels[index], captions[index]].some(c => channelTitle(c).toLowerCase().includes(term))));
  const showCount = axis === "y" && changeKind &&
    ["count", "events", "计数", "事件数"].some(s => s.includes(term));
  const signals = { A: zh ? "面积" : "Area", H: zh ? "高度" : "Height", W: zh ? "宽度" : "Width" };
  const description = (i: number) => {
    const status = !parameterVisible(sample, i) ? zh ? "隐藏" : "Hidden"
      : sample.unavailable_channels?.[i] ? zh ? "不可用" : "Unavailable" : "";
    return gainTitle(postGainFactor(sample, i), zh, [channelTitle(captions[i]), status].filter(Boolean).join(" · "));
  };
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({block:"nearest"});
  }, []);
  function navigate(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing || !e.key.startsWith("Arrow")) return;
    const target = e.target as HTMLElement;
    const vertical = e.key === "ArrowUp" || e.key === "ArrowDown";
    if (!vertical && target.tagName === "INPUT") return;
    const groups = [...e.currentTarget.querySelectorAll<HTMLElement>(".ff-channel-row:has(button:enabled)")];
    const currentRow = target.closest<HTMLElement>(".ff-channel-row");
    const step = e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 1;
    if (!groups.length) return;
    e.preventDefault();
    e.stopPropagation();
    if (!currentRow || vertical) {
      const from = currentRow ? groups.indexOf(currentRow) : step > 0 ? -1 : 0;
      const row = groups[(from + step + groups.length) % groups.length];
      (row.querySelector<HTMLButtonElement>('button[data-signal="' + target.dataset.signal + '"]:enabled') ??
        row.querySelector<HTMLButtonElement>("button:enabled"))?.focus();
    } else {
      const cells = [...currentRow.querySelectorAll<HTMLButtonElement>("button:enabled")];
      cells[(cells.indexOf(target as HTMLButtonElement) + step + cells.length) % cells.length]?.focus();
    }
  }
  return <div className="ff-axis-picker" onKeyDown={navigate}>
    {rows.length > 11 && <input type="search" value={filter} onChange={e => search(e.target.value)}
      aria-label={zh ? "搜索通道" : "Search channels"} placeholder={zh ? "搜索通道" : "Search channels"} />}
    <div className="ff-channel-row ff-channel-columns">
      <span className="ff-param"><span>{zh ? "参数" : "Parameter"}</span><span>{zh ? "别名" : "Alias"}</span></span>
      <span>{zh ? "信号" : "Signal"}</span>
    </div>
    <div ref={list} className="ff-channel-list">
      {visible.map(({ name, alias, tone, channels }) => {
        const selected = channels.some(c => c.index === current);
        // Prefer the current pulse. Never map a missing pulse to a fabricated column.
        const available = channels.filter(c => !disabled(c.index));
        const { index, measure } = available.find(c => c.measure === pulse)
          ?? available.find(c => c.measure === "A") ?? available[0] ?? channels[0];
        return <div key={channels[0].index} className="ff-channel-row" data-selected={selected}>
          <button className="ff-param" title={description(index)}
            data-channel={!measure ? index : undefined} aria-pressed={!measure ? selected : undefined}
            disabled={disabled(index)} onClick={() => choose(index)}>
            <span><i style={{background: tone ?? "var(--ff-hair)"}} />{name}{gainStar(postGainFactor(sample, index))}</span>
            <span>{alias || "—"}</span>
          </button>
          {(["A", "H", "W"] as const).map(signal => {
            const channel = channels.find(c => c.measure === signal);
            if (!channel) return <span key={signal} />;
            const i = channel.index;
            const title = description(i) + " · " + signals[signal];
            return <button key={signal} data-channel={i} data-signal={signal}
              title={title} aria-label={title} aria-pressed={i === current}
              disabled={disabled(i)} onClick={() => choose(i)}>{signal}{gainStar(postGainFactor(sample,i))}</button>;
          })}
        </div>;
      })}
      {showCount && <div className="ff-channel-row" data-selected={counts}>
        <button data-parameter="count" aria-pressed={counts} onClick={() => choose("count")}
          disabled={!counts && !!plot.allowed_kinds && !plot.allowed_kinds.includes("histogram")}>
          {zh ? "计数" : "Count"}
        </button>
      </div>}
      {!visible.length && !showCount && <p>{zh ? "无匹配通道" : "No matching channels"}</p>}
    </div>
  </div>;
}

function AxisParameters({
  actions,
  axis,
  zh,
  choose,
}: ParameterProps) {
  const { sample, plot, changeKind } = actions;
  const captions = useDisplayChannels(sample);
  const counts = axis === "y" && plot.kind === "histogram";
  const countChoice = axis === "y" && !!changeKind;
  const current = counts ? undefined : plot.settings[axis];
  const groups = parameterGroups(sample, current === undefined ? [] : [current], zh);
  const families = [...new Map(groups.map((g) => [g.family, g])).values()];
  const initial =
    groups.find((g) => g.items.some((item) => item.index === current))?.family ?? families[0]?.family;
  const [family, select] = useState(initial);
  const [filter, search] = useState("");
  const term = filter.trim().toLowerCase();
  const disableSignals = counts && !!plot.allowed_kinds && !plot.allowed_kinds.includes("scatter");
  const disabled = (i: number) => disableSignals || !!sample.unavailable_channels?.[i];
  const disableCount = !counts && !!plot.allowed_kinds && !plot.allowed_kinds.includes("histogram");
  const countLabel = zh ? "计数" : "Count";
  const showCount = countChoice && (!term || ["count", "events", "计数", "事件数"].some((v) => v.includes(term)));
  const shown = term
    ? groups
        .map((group) => ({
          ...group,
          items: group.items.filter(({ channel, index }) =>
            [channelTitle(channel), channelTitle(captions[index]), group.label].some((v) =>
              v.toLowerCase().includes(term),
            ),
          ),
        }))
        .filter((g) => g.items.length)
    : groups.filter((g) => g.family === family);
  // Keep the flyout anchored while moving across pulse families. Otherwise
  // a longer channel list near the bottom edge moves the hovered item away.
  const listHeight = Math.max(
    0,
    ...families.map((f) =>
      groups.reduce((height, g) => height + (g.family === f.family ? 19 + 23 * g.items.length : 0), 4),
    ),
  );
  const list = useRef<HTMLDivElement>(null);
  const hover = useRef<number | undefined>(undefined);
  const stopHover = () => window.clearTimeout(hover.current);
  useEffect(() => stopHover, []);
  useLayoutEffect(() => {
    const container = list.current;
    if (!container) return;
    container.scrollTop = 0;
    if (!term) {
      const selected = container.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (selected)
        container.scrollTop = Math.max(
          0,
          selected.getBoundingClientRect().bottom - container.getBoundingClientRect().bottom + 2,
        );
    }
  }, [family, term]);

  function navigate(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "ArrowLeft") {
      e.currentTarget.parentElement?.querySelector<HTMLButtonElement>('[data-family="' + family + '"]')?.focus();
      return;
    }
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
    const n = buttons.indexOf(e.target as HTMLButtonElement);
    if (n !== -1) buttons[(n + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus();
  }

  const countButton = showCount && (
    <button
      type="button"
      data-parameter="count"
      aria-pressed={counts}
      disabled={disableCount}
      onClick={() => choose("count")}
      title={zh ? "事件数 · 直方图" : "Event count · Histogram"}
    >
      {countLabel}
      {counts && <Check size={13} />}
    </button>
  );
  return (
    <>
      <label className="axis-search">
        <Search size={14} />
        <input
          type="search"
          placeholder={zh ? "搜索通道、荧光或标记" : "Find channel, dye or marker"}
          aria-label={zh ? "搜索通道、荧光或标记" : "Find channel, dye or marker"}
          value={filter}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              list.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus();
            }
            if (e.key !== "Enter" || !term) return;
            const matches = shown.flatMap((g) => g.items);
            if (!matches.length && showCount && !disableCount) choose("count");
            else if (matches.length === 1 && !showCount && !disabled(matches[0].index)) choose(matches[0].index);
          }}
        />
      </label>
      <div className="axis-parameter-panel">
        {!term && (
          <div className="axis-families" onKeyDown={navigate}>
            {families.map((group) => {
              const { family: key, familyLabel, items } = group;
              const direct = (key === "width" || key === "time") && items.length === 1;
              const item = items[0];
              const active = direct ? item.index === current : family === key;
              return (
                <button
                  type="button"
                  key={key}
                  data-family={key}
                  aria-pressed={direct ? active : undefined}
                  aria-current={direct ? undefined : active}
                  disabled={direct && disabled(item.index)}
                  title={direct ? channelTitle(captions[item.index]) : familyLabel}
                  onPointerEnter={(e) => {
                    stopHover();
                    if (!direct && e.pointerType === "mouse")
                      hover.current = window.setTimeout(() => select(key), 130);
                  }}
                  onPointerLeave={stopHover}
                  onClick={() => (direct ? choose(item.index) : select(key))}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowRight" && !direct) {
                      e.preventDefault();
                      select(key);
                      requestAnimationFrame(() =>
                        list.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus(),
                      );
                    }
                  }}
                >
                  {familyLabel}
                  {direct ? active && <Check size={13} /> : <ChevronRight size={13} />}
                </button>
              );
            })}
            {countButton}
          </div>
        )}
        <div
          className="axis-choices"
          ref={list}
          onKeyDown={navigate}
          style={term ? undefined : { minHeight: "min(39dvh, 310px, " + listHeight + "px)" }}
        >
          {shown.map((g) => (
            <div key={g.id} role="group" aria-label={g.label} data-parameters={g.id}>
              <div className="axis-parameter-heading">{term ? g.label : g.heading}</div>
              {g.items.map(({ index: i, visible }) => {
                const channel = captions[i];
                const gain = postGainFactor(sample, i);
                const marked = i === current;
                const label = channel.label !== channel.name ? channel.label : "";
                const status = !visible
                  ? zh
                    ? " · 隐藏"
                    : " · Hidden"
                  : sample.unavailable_channels?.[i]
                    ? zh
                      ? " · 不可用"
                      : " · Unavailable"
                    : "";
                return (
                  <button
                    key={i}
                    type="button"
                    data-channel={i}
                    aria-pressed={marked}
                    disabled={disabled(i)}
                    title={gainTitle(gain, zh, channelTitle(channel) + status)}
                    onClick={() => choose(i)}
                  >
                    <span>
                      {channel.name}
                      {gainStar(gain)}
                    </span>
                    <strong>
                      {label}
                      {status}
                    </strong>
                    {marked && <Check size={14} />}
                  </button>
                );
              })}
            </div>
          ))}
          {term && countButton}
          {!shown.length && !countButton && <span>{zh ? "没有匹配通道" : "No matching channels"}</span>}
        </div>
      </div>
    </>
  );
}
