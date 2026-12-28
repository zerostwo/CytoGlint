import { allowsGateLabel, defaultFormat, plotFont, textStyle, type PlotFormat } from "./plot-format";
import { postGainFactor } from "./gain-indicator";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { GateMenu, GateChoice, type GateMenuPoint } from "./GateManagerMenu";
import type { Sample, PlotState, Workspace } from "./types";
import { overlayChoices } from "./overlay-query";
import { useLayerData } from "./overlay-layers";
import { overlayHistogram } from "./overlay-data";
import { fillMarker, type VisibleLayer } from "./overlay-paint";
import { OverlayLayerChoices } from "./OverlayMenu";
import { legendLabels, switchOverlayLayer, type AppliedOverlay } from "./overlay-workspace";
import { left, right, top, bottom } from "./overlay-geometry";
import "./styles/WorkspaceLayers.css";

export type LayerDrawing = {
  config: AppliedOverlay;
  visible: VisibleLayer[];
  labels?: Map<string, string>;
  format?: PlotFormat;
  change: (value: AppliedOverlay) => void;
  histogram?: ReturnType<typeof overlayHistogram>;
};
type Result = {
  config: AppliedOverlay;
  drawing?: LayerDrawing;
  errors: string[];
  retry: () => void;
  change: LayerDrawing["change"];
};
type Props = {
  config?: AppliedOverlay;
  format?: PlotFormat;
  sample: Sample;
  plot: PlotState;
  workspace: Workspace;
  change: LayerDrawing["change"];
  zh: boolean;
  children: (state?: Result) => ReactNode;
};
const empty: never[] = [];
export default function WorkspaceLayers({ config, sample, plot, workspace, zh, children, change, format }: Props) {
  const choices = useMemo(
    () => (config ? overlayChoices(workspace, sample, plot) : empty),
    [workspace, sample, plot, !!config],
  );
  const query = useLayerData(
    workspace,
    sample,
    plot,
    choices,
    config?.layers ?? empty,
    config?.gates ?? empty,
    !!config,
  );
  if (!config) return children();
  const { errors, retry } = query;
  if (errors.length || query.pending) return children({ config, change, errors, retry });
  const visible: VisibleLayer[] = [];
  const labels = new Map<string, string>();
  for (const layer of config.layers) {
    const choice = choices.find((c) => c.id === layer.id);
    if (!choice && !layer.visible) continue;
    if (!choice)
      return children({ config, change, errors: [layer.id], retry });
    const s = choice.sample;
    const duplicate = workspace.samples.some(
      (o) => o.id !== s.id && o.name === s.name && o.location?.well === s.location?.well,
    );
    const gateId =
      choice.gateId &&
      s.gates.some((g) => g.id !== choice.gateId && g.name === choice.gate) &&
      choice.gateId;
    const title = [
      s.location?.well,
      duplicate && s.id,
      s.name,
      choice.gate ?? (zh ? "全部" : "All"),
      gateId,
      choice.variant,
    ]
      .filter(Boolean)
      .join(" · ");
    labels.set(layer.id, title + layerStar(choice));
    if (!layer.visible) continue;
    const source = query.source(choice);
    if (!source || !!source.data.histogram !== (plot.kind === "histogram"))
      return children({ config, change, errors: [layer.id], retry });
    visible.push({ ...layer, source, title });
  }
  const drawing: LayerDrawing = { config, visible, change, labels, format };
  if (plot.kind === "histogram") {
    drawing.histogram = overlayHistogram(visible.map(l => l.source.data.histogram!), config);
  }
  return children({ config, drawing, change, errors, retry });
}

type Rect = { left: number; top: number; width: number; height: number };
export function legendRect(area: Rect, drawing: LayerDrawing) {
  const pos = drawing.config.position;
  const width = Math.min(area.width - 4, Math.max(78, Math.min(224, area.width * 0.55)));
  const font = drawing.format ?? defaultFormat;
  // Range handles are halfway up the histogram, but their names sit at
  // the top. Leave that row clear when automatically placing the legend.
  const clearance = !pos && drawing.histogram && allowsGateLabel(font, "name") &&
    drawing.config.gates.some(g => g.shape.type === "range")
    ? Math.ceil(textStyle(font, "gateLabel").size * 4 / 3) + 2 : 0;
  const step = Math.min(Math.max(15, Math.ceil(font.size * 4 / 3) + 4), (area.height - 8) / drawing.visible.length);
  const height = step * drawing.visible.length + 4;
  const x = pos ? ((pos.x - left) / (right - left)) * area.width : area.width - width - 4;
  const y = pos ? ((pos.y - top) / (bottom - top)) * area.height : 4 + clearance;
  return {
    left: area.left + Math.max(1, Math.min(area.width - width - 1, x)),
    top: area.top + Math.max(1, Math.min(area.height - height - 1, y)),
    width,
    height,
    step,
  };
}

const layerStar = ({sample, plot}: Pick<VisibleLayer["source"], "sample" | "plot">) =>
  postGainFactor(sample, plot.settings.x) ||
  (plot.kind !== "histogram" && postGainFactor(sample, plot.settings.y)) ? "*" : "";

export type LegendBounds = ReturnType<typeof legendRect>;
export function drawLegend(ctx: CanvasRenderingContext2D, bounds: LegendBounds, drawing: LayerDrawing, printedLabels?: string[]) {
  const { left: x, top: y, width, height, step } = bounds;
  ctx.save();
  const format = drawing.format ?? defaultFormat;
  ctx.fillStyle = format.background + "ee";
  ctx.fillRect(x, y, width, height);
  ctx.strokeStyle = "#b8c9d6";
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, width, height);
  ctx.font = plotFont({ ...format, size: Math.min(format.size, step * 0.6) });
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const labels = printedLabels ?? legendLabels(
    drawing.visible.map(({source, title}) => ({title, gate: source.gate ?? undefined, star: layerStar(source)})),
    text => ctx.measureText(text).width <= width - 21,
  );
  drawing.visible.forEach(({ color, marker, weight }, i) => {
    const middle = y + 2 + (i + 0.5) * step;
    ctx.fillStyle = color;
    if (drawing.histogram) ctx.fillRect(x + 4, middle - 1, 10, weight ?? 2);
    else fillMarker(ctx, marker, x + 9, middle, Math.min(step - 2, 7));
    ctx.fillStyle = format.text;
    ctx.fillText(labels[i], x + 17, middle);
  });
  ctx.restore();
  return labels;
}

export function useLegendMenu(
  zh: boolean, toggle: () => void,
  items?: (close: () => void, onChart: boolean) => ReactNode,
  shown = true,
  reset?: () => void,
) {
  const [point, setPoint] = useState<GateMenuPoint & { chart?: boolean }>();
  const close = useCallback(() => setPoint(undefined), []);
  const hint = zh
    ? "拖动或用方向键移动图例 · 右键或 Shift+F10 打开菜单"
    : "Drag legend or use arrow keys · Right-click or Shift+F10 for menu";
  function context(e: React.MouseEvent<HTMLElement>, chart = false) {
    e.stopPropagation();
    e.preventDefault();
    setPoint({ trigger: e.currentTarget, x: e.clientX, y: e.clientY, chart });
  }
  function keyboard(e: React.KeyboardEvent<HTMLElement>, anchor?: { x: number; y: number }) {
    if (e.key !== "ContextMenu" && !(e.key === "F10" && e.shiftKey)) return false;
    e.stopPropagation();
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    setPoint({ trigger: e.currentTarget, x: r.left + (anchor?.x ?? 0), y: r.top + (anchor?.y ?? r.height) });
    return true;
  }
  const content = point && (
    // Keep portal context events out of the containing plot's own menu.
    <span className="legend-menu-slot" onContextMenu={(e) => e.stopPropagation()}>
      <GateMenu label={point.chart || !shown ? zh ? "叠加图" : "Overlays" : zh ? "图例" : "Legend"}
        point={point} close={close}>
        <GateChoice
          label={zh ? "显示图例" : "Show legend"}
          checked={shown}
          action={() => {
            close();
            toggle();
          }}
        />
        {reset && shown && !point.chart && (
          <GateChoice label={zh ? "重置图例位置" : "Reset legend position"}
            action={() => { close(); reset(); point.trigger.focus({preventScroll:true}); }} />
        )}
        {items?.(close, !!point.chart || !shown)}
      </GateMenu>
    </span>
  );
  return { hint, context, keyboard, close, content, open: !!point };
}

export function LegendHandle({ drawing, area, bounds, zh }: { drawing: LayerDrawing; area: Rect; bounds: LegendBounds; zh: boolean }) {
  const { change, config, visible } = drawing;
  const { left: x, top: y, width, height } = bounds;
  const drag = useRef<{ dx: number; dy: number } | undefined>(undefined);
  function move(u: number, v: number) {
    const px = Math.max(0, Math.min(area.width - width, u - area.left));
    const py = Math.max(0, Math.min(area.height - height, v - area.top));
    change({
      ...config,
      position: {
        x: left + (px / area.width) * (right - left),
        y: top + (py / area.height) * (bottom - top),
      },
    });
  }
  const menu = useLegendMenu(zh, () => change({ ...config, legend: false }), close => (
    <OverlayLayerChoices zh={zh} layers={config.layers} label={id => drawing.labels?.get(id)}
      toggle={id => {
        close();
        change({ ...config, layers: switchOverlayLayer(config.layers, id) });
      }}/>
  ), true, config.position ? () => change({ ...config, position: undefined }) : undefined);
  return (
    <>
      <button
        className="workspace-legend"
        type="button"
        title={visible.map((v) => v.title + layerStar(v.source)).join("\n") + "\n" + menu.hint}
        aria-label={menu.hint}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        style={{ left: x, top: y, width, height }}
        onContextMenu={menu.context}
        onPointerDown={(e) => {
          if (e.button === 0) {
            e.stopPropagation();
            menu.close();
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { dx: e.clientX - x, dy: e.clientY - y };
          }
        }}
        onPointerMove={(e) => {
          if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId))
            move(e.clientX - drag.current.dx, e.clientY - drag.current.dy);
        }}
        onLostPointerCapture={() => {
          drag.current = undefined;
        }}
        onKeyDown={(e) => {
          if (menu.keyboard(e)) return;
          const dir = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].indexOf(e.key);
          if (dir < 0) return;
          e.preventDefault();
          e.stopPropagation();
          move(x + [-4, 4, 0, 0][dir], y + [0, 0, -4, 4][dir]);
        }}
      />
      {menu.content}
    </>
  );
}
