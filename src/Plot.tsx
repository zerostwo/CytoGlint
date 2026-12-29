import { fitIdentifier } from "./fit-identifier.ts";
import { fitPlotTitle } from "./analysis-options";
import type { QuickMotion } from "./quick-motion";
import {occupiedCells, stackedOpacity} from "./event-grid";
import {plotFrame, thumbnailFrame} from "./plot-frame";
import PeakGain, { type ApplyGain } from "./PeakGain";
import {drawLayers} from "./overlay-paint";
import {placeLegend} from "./overlay-workspace";
import {LegendHandle,drawLegend,legendRect,type LayerDrawing} from "./WorkspaceLayers";
import { finishFreehand, rectangleGrips, resizeRectangleEdge, scaleGrips, scalePolygon } from "./gate-tools";
import { gateDropFeedback, registerPlotTitle } from "./gate-drop";
import {
  armSegment, dividerAt, quadrant, quadrantGroup, quadrantHandles,
  sectorAnchor, sectorArms, sectorVertices, slideDivider, tiltArm,
} from "./quadrant-gates";
import { ellipsePoint, gateHit, plotOverlayHit, polygonVertexAction } from "./gate-pointer";
import { gatePlotShortcut } from "./gate-transfer";
import { visibleGateShape } from "./partition-gates";
import {
  defaultFormat,
  textStyle,
  allowsGateLabel,
  plotFont,
  drawHistogram,
  drawAxisFrame,
  densityRamp,
  smoothBins,
  type PlotFormat,
} from "./plot-format";
import { gateAppearance } from "./gate-appearance";
import { paintLayer } from "./plot-paint";
import { studioPalette, useStudioPalette } from "./studio-theme";
import { studioDots } from "./studio-density";
import { gateColor, showsEventColor, type GateStyles } from "./GateStyle";
import { drawContour } from "./contour-renderer";
import { formatAvailableNumber } from "./availability";
import {
  draggedOffset,
  labelAt,
  labelBox,
  hitsGateName,
  fitGateLabel,
  compactGateLabel,
  layoutLabels,
  type LabelBox,
  type LabelDrag,
  type LabelOffsets,
} from "./gate-labels";
import { useI18n } from "./i18n";
import PlotAxes, { type AxisActions } from "./PlotAxes";
import {
  memo,
  useSyncExternalStore,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  axisMultiplier,
  plotAxisMultiplier,
  axisCaptionText,
  overlayHistogramTicks,
  axisTickPixel,
  axisTicksForPlot,
  previewAxisTicks,
  layoutAxisTickLabels,
} from "./axis-ticks";
import type { AxisPreview } from "./axis-preview";
import type {
  GeometricGate as Gate,
  PlotData,
  PlotSettings,
  Shape,
} from "./types";
import {
  gateMatches,
  formatNumber,
  dataToPixel,
  pixelToData,
  translateShape,
  gateHandles,
  resizeGate,
} from "./plot-math";
export { gateMatches, formatNumber } from "./plot-math";

const StableAxes = memo(PlotAxes);

type GateEditor = { box: LabelBox; font: string; color: string; value: string };
type RenameGate = (gate: Gate, name: string) => Promise<boolean>;

function GateNameEditor({ gate, editor, rename, close, background }: {
  gate: Gate; editor: GateEditor; rename: RenameGate; close: () => void; background: string;
}) {
  const { t, locale } = useI18n();
  const [name, setName] = useState(gate.name);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { box, font, color, value } = editor;
  const trimmed = name.trim();
  useLayoutEffect(() => {
    if (saving) return;
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, [saving]);
  async function accept() {
    if (saving) return;
    if (trimmed === gate.name) return close();
    setSaving(true);
    if (await rename(gate, trimmed)) close();
    else setSaving(false);
  }
  return <span className="gate-name-editor"
    style={{ left: box.left, top: box.top, maxWidth: `calc(100% - ${box.left + 2}px)`,
      height: box.height, font, color, background }}
    onDoubleClick={event => event.stopPropagation()}>
    <input ref={input} value={name} readOnly={saving} aria-label={t("app.gateName")}
      title={locale === "zh-CN" ? "Enter 保存 · Esc 取消" : "Enter to save · Esc to cancel"}
      size={Math.max(3, Array.from(name).length + 1)}
      onChange={event => setName(event.target.value)}
      onBlur={() => {
        if (saving) return;
        if (!trimmed) void accept();
        else close();
      }}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || saving) return;
        if (event.key === "Escape" || event.key === "Enter") {
          event.preventDefault();
          if (event.key === "Escape") close();
          else void accept();
        }
      }} />
    {value && <span>{trimmed && " · "}{value}</span>}
  </span>;
}

// A second press can begin a drag, rename, child plot or plot maximize.
// Avoid firing a selection command until the user's intent is clear.
function deferSelection(select: (key?:KeyboardEvent) => void, changingGate:boolean) {
  const pending = new AbortController();
  const cancel = () => {
    clearTimeout(timer);
    pending.abort();
  };
  const timer = window.setTimeout(() => {
    cancel();
    select();
  }, 300);
  window.addEventListener("keydown", key=>{
    // A shortcut may arrive before the double-click interval ends. Select
    // first so a new plot or duplicate cannot inherit the previous gate.
    if(["Shift","Control","Meta","Alt"].includes(key.key))return;
    cancel();
    const target=key.target;
    const plotCommand = gatePlotShortcut(key) ||
      (key.ctrlKey && !key.shiftKey && !key.altKey && !key.metaKey && key.code === "KeyD");
    const edit = !key.altKey && !key.metaKey && !key.ctrlKey &&
      ["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","F2","Delete"].includes(key.code);
    if(!changingGate || key.isComposing || key.repeat || key.defaultPrevented || !(plotCommand || edit) ||
        !(target instanceof Element) || (target!==document.body && !target.closest(".analysis-workspace")) ||
        target.closest("button,input,select,textarea,[contenteditable=true],[role=slider],[role=menuitem]"))return;
    key.preventDefault();
    key.stopPropagation();
    select(key);
  },{signal:pending.signal,capture:true});
  for (const event of ["pointerdown", "contextmenu", "blur"]) {
    window.addEventListener(event, cancel, {
      signal: pending.signal,
      capture: event !== "blur",
    });
  }
  return cancel;
}

export type DrawingTool =
  | "gain"
  | "select"
  | "quadrant"
  | "bi-range"
  | "freehand"
  | "rectangle"
  | "polygon"
  | "ellipse"
  | "range";
type Point = [number, number];
type GatePress = {
  id: string;
  target: "label" | "edge" | "area";
  selected: boolean;
  name?: boolean;
  moved: boolean;
};

const noMotion = () => () => {};

// One cell of the default two-column portrait report. Reproject the events
// and gates together, independent of the current worksheet tile width.
const reportBox = { width: 351, height: 351, displayWidth: 351, displayHeight: 351 };

export default function Plot({
  previewLayer,
  layers,
  quickMotion,
  onGain,
  data,
  settings,
  gates,
  selected: engineSelection,
  marked,
  tool,
  density,
  format: appearance = defaultFormat,
  plotFormat,
  gateStyles,
  eventColors,
  showOutliers = true,
  xLabel,
  yLabel,
  titleText,
  prepareDraw,
  onDraw,
  onPartition,
  onSelect,
  onGateDoubleClick,
  onRenameGate,
  labelOffsets,
  onMoveLabel,
  onGateMove,
  gatePreview,
  onApplyGate,
  onPasteGate,
  onGateContext,
  onTitleContext,
  disabled,
  retainSelection,
  axes,
  thumbnail = false,
  exportWidth,
}: {
  layers?:LayerDrawing;
  previewLayer?: (area:{left:number;top:number;width:number;height:number})=>React.ReactNode;
  quickMotion?: QuickMotion;
  onGain?: ApplyGain;
  data: PlotData | null;
  settings: PlotSettings;
  gates: Gate[];
  selected: string | null;
  marked?: readonly string[];
  tool: DrawingTool;
  density: boolean;
  format?: PlotFormat;
  plotFormat?: (plot: string) => PlotFormat;
  gateStyles?: GateStyles;
  eventColors?: readonly (string | undefined)[];
  showOutliers?: boolean;
  xLabel: string;
  yLabel: string;
  titleText?: string;
  prepareDraw?: (pointerId:number)=>void;
  onDraw: (shape: Shape) => void | Promise<void>;
  onPartition?: (kind: "quadrant" | "bi-range", point: Point) => void;
  onSelect: (id: string | null, key?:KeyboardEvent) => void;
  onGateDoubleClick?: (id: string) => void;
  onRenameGate?: RenameGate;
  labelOffsets?: LabelOffsets;
  onMoveLabel?: (id: string, offset: readonly [number, number]) => void;
  onApplyGate?: (gate: string, target: string) => void;
  onPasteGate?: (gate: string, target: string) => void;
  onTitleContext?: (point: { x: number; y: number }) => void;
  onGateContext?: (gate: string, point: { x: number; y: number }) => void;
  gatePreview?: {
    move:(id:string,shape:Shape)=>void;
    cancel:()=>void;
    hint?:string;
  };
  onGateMove?: (id: string, shape: Shape) => Promise<boolean>;
  disabled: boolean;
  /** A temporary worker lock must not change the visible selection or label placement. */
  retainSelection?: boolean;
  /** Scale the complete noninteractive preview, including its axes, to its host. */
  axes?: AxisActions;
  thumbnail?: boolean;
  exportWidth?: number;
}) {
  const { t, locale, diagnostic } = useI18n();
  const motionPoints = useSyncExternalStore(
    quickMotion?.subscribe ?? noMotion,
    () => axes && quickMotion?.read(axes.plot.id),
    () => undefined,
  );
  disabled = disabled || data?.available === false;
  if (tool === "gain" && axes?.plot.kind !== "histogram") tool = "select";
  // A UI multi-selection is not an event mask. Keep membership and export
  // data bound to the committed engine selection, and hide single-gate grips.
  const markedSet = useMemo(() => marked && new Set(marked), [marked]);
  const selected = !marked || (marked.length === 1 && marked[0] === engineSelection)
    ? engineSelection : null;
  const scaledThumbnail = thumbnail && disabled;
  const canvas = useRef<HTMLCanvasElement>(null),
    overlay = useRef<HTMLCanvasElement>(null),
    host = useRef<HTMLDivElement>(null);
  // The desktop, reports, thumbnails and detached export stages use the saved
  // plot format. Only live worksheet plots follow the hosted appearance.
  const [studio, setStudio] = useState<"light" | "dark">();
  const palette = useStudioPalette(!!studio);
  useLayoutEffect(() => {
    const root = !thumbnail && !exportWidth && host.current?.closest(".plots-grid .plot-tile")?.closest<HTMLElement>(".ff-studio");
    if (!root) {
      setStudio(undefined);
      return;
    }
    const update = () => setStudio(root.dataset.theme === "dark" ? "dark" : "light");
    update();
    const observer = new MutationObserver(update);
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, [exportWidth, thumbnail]);
  const saved = appearance;
  const dark = studio === "dark" && saved.background === defaultFormat.background;
  const screenAppearance = useMemo(() => !dark ? saved : {
    ...saved,
    background: "#22272e",
    text: saved.text === defaultFormat.text ? "#c9d4df" : saved.text,
    point: saved.point === defaultFormat.point ? "#78bdff" : saved.point,
    histogram: saved.histogram === defaultFormat.histogram ? "#8ac8ff" : saved.histogram,
    contour: saved.contour === defaultFormat.contour ? "#80c6eb" : saved.contour,
    gridColor: saved.gridColor === defaultFormat.gridColor ? "#394653" : saved.gridColor,
    gateColor: saved.gateColor === defaultFormat.gateColor ? "#83c8ff" : saved.gateColor,
  }, [saved, dark]);
  const studioRamp = useMemo(() => studio && saved.gradient === "spectral"
    ? studioPalette(palette, dark) : undefined, [studio, saved.gradient, palette, dark]);
  const frame = useRef(0),
    last = useRef<Point | null>(null);
  const stopFrame = () => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    last.current = null;
  };
  useEffect(() => stopFrame, []);
  const track = (point: Point) => {
    last.current = point;
    if (!frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        if (last.current) setCursor(last.current);
      });
  };
  const [box, setSize] = useState(
    exportWidth ? { width: exportWidth, height: exportWidth, displayWidth: exportWidth, displayHeight: exportWidth } :
    scaledThumbnail
      ? { width: 200, height: 200, displayWidth: 200, displayHeight: 200 }
      : { width: 180, height: 140, displayWidth: 180, displayHeight: 140 },
  );
  // The worksheet mounts at a provisional size. Its layout effect supplies
  // the actual size synchronously, before the first frame or observer callback.
  const [measured, setMeasured] = useState(!axes || !!exportWidth);
  const [start, setStart] = useState<Point | null>(null),
    [cursor, setCursor] = useState<Point | null>(null),
    [vertices, setVertices] = useState<Point[]>([]);
  const [pending, setPending] = useState<{ id: string; shape: Shape } | null>(
    null,
  );
  // Hold the provisional outline until the gate and its full statistics arrive.
  function submitShape(shape: Shape) {
    const result = onDraw(shape);
    if (!result) return;
    setPending({id:"",shape});
    void result.finally(() => setPending(null));
  }
  const [moving, setMoving] = useState<Gate | null>(null);
  const stopPreview = gatePreview?.cancel;
  useLayoutEffect(() => {
    if (moving) return () => stopPreview?.();
  }, [moving, stopPreview]);
  const labelBoxes = useRef<LabelBox[]>([]);
  const [editingGate, editName] = useState<string>();
  const [editor, placeEditor] = useState<GateEditor>();
  const drawnHandles = useRef<Point[]>([]);
  const titleBounds = useRef<{ x: number; y: number; w: number; h: number } | undefined>(undefined);
  const labelDrag = useRef<LabelDrag | null>(null);
  // A captured pointer can still generate click and dblclick after pointerup.
  const gatePress = useRef<GatePress | null>(null);
  const firstPress = useRef<GatePress | null>(null);
  const clickStart = useRef<Point | null>(null);
  const drawingPress = useRef(false);
  const cancelClick = useRef<(() => void) | undefined>(undefined);
  const handle = useRef(-1);
  const applying = useRef(false);
  const drop = useMemo(gateDropFeedback, []);
  useEffect(() => drop.clear, [drop]);
  const destination = (
    e: React.PointerEvent<HTMLCanvasElement>,
    preview: boolean,
  ) => {
    const id = moving?.id ?? labelDrag.current?.box.id;
    if (!axes || !id || (!onApplyGate && !onPasteGate)) return;
    return drop.hit(
      e,
      axes,
      id,
      applying.current || e.ctrlKey || e.metaKey,
      !!moving && handle.current >= 0,
      locale === "zh-CN",
      preview,
    );
  };
  const closingPolygon = tool === "polygon" && !!cursor && polygonVertexAction(vertices, cursor) === "close";
  function closePolygon() {
    if (vertices.length < 3) return;
    stopFrame();
    setVertices([]);
    setCursor(null);
    submitShape({ type: "polygon", vertices: vertices.map(fromPixel) });
  }
  const stroke = useRef<Point[]>([]);
  const floatingStroke = useRef(false);
  function closeStroke() {
    const path = finishFreehand(stroke.current);
    stroke.current = [];
    floatingStroke.current = false;
    setStart(null);
    setCursor(null);
    if (path) submitShape({ type: "polygon", vertices: path.map(fromPixel) });
  }
  function appendStroke(p: Point) {
    const last = stroke.current.at(-1);
    if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < 3) return;
    if (stroke.current.length >= 240)
      stroke.current = stroke.current.filter((_, i) => i % 2 === 0);
    stroke.current.push(p);
  }
  const {xCaption,yCaption,xNumbers,yNumbers,extra,pad,size} =
    scaledThumbnail ? thumbnailFrame(box, appearance) : plotFrame(box, appearance, !!axes, !!axes?.compact);
  // The title and histogram bins represent the applied population, independent
  // of the gate being edited. Its owner can have a different gate palette.
  const counts = !!data?.histogram;
  const parentId = axes?.plot.population_gate_id;
  const parent = parentId && (counts || appearance.objects?.title?.autoColor)
    ? axes?.sample.gates.find(g => g.id === parentId) : undefined;
  const parentFormat = parent?.owner_plot_id && plotFormat ? plotFormat(parent.owner_plot_id) : appearance;
  const titleStyle = textStyle(appearance, "title", parent && gateColor(parent.id, parentFormat, gateStyles?.get(parent.id))),
    gateLabel = textStyle(appearance, "gateLabel");
  const width = size.width - pad.left - pad.right,
    height = size.height - pad.top - pad.bottom;
  // Keep committed data untouched while dragging. Event points, ticks and gates
  // all project through the same preview bounds inside the fixed drawing area.
  const [viewport, setViewport] = useState<AxisPreview | null>(null);
  useLayoutEffect(() => {
    if (!axes?.busy) setViewport(null);
  }, [data, axes?.busy, width, height]);
  const raw = data?.bounds ?? [0, 1, 0, 1];
  const [x0, x1] = viewport?.x ?? [raw[0], raw[1]];
  const profile=layers?.histogram;
  const [y0, y1] = profile?[0,profile.peak*profile.factor]:viewport?.y ?? [raw[2], raw[3]];
  const bounds = [x0, x1 === x0 ? x0 + 1 : x1, y0, y1 === y0 ? y0 + 1 : y1];
  const group = counts ? parentId : engineSelection ?? parentId;
  const groupStyle = group ? gateStyles?.get(group) : undefined;
  const memberColor =
    group && showsEventColor(appearance, groupStyle)
      ? gateColor(group, counts ? parentFormat : appearance, groupStyle)
      : undefined;
  const xUnit = plotAxisMultiplier([x0, x1], settings.x_transform);
  const percentAxis = !!(profile && layers?.config.normalize);
  const yUnit = profile ? axisMultiplier([0, profile.peak], !percentAxis)
    : counts ? axisMultiplier([y0, y1], true)
    : plotAxisMultiplier([y0, y1], settings.y_transform);
  const multipliers = useMemo(
    () => ({
      x: xNumbers.visible ? xUnit.caption : "",
      y: yNumbers.visible ? yUnit.caption : "",
    }),
    [xNumbers.visible, yNumbers.visible, xUnit.caption, yUnit.caption],
  );
  function projection(frame: { size: typeof size; pad: typeof pad }) {
    const { size: dimensions, pad: margins } = frame;
    const width = dimensions.width - margins.left - margins.right;
    const height = dimensions.height - margins.top - margins.bottom;
    const area = { left: margins.left, top: margins.top, width, height };
    const toPixel = (point: Point): Point =>
      dataToPixel(viewport?.bi ? viewport.bi.project(point) : point, bounds, area);
    const handles = (shape: Shape) => {
      const q = quadrant(shape);
      return q ? quadrantHandles(q, bounds, toPixel)
        : gateHandles(shape, (bounds[2] + bounds[3]) / 2).map(toPixel);
    };
    return { size: dimensions, pad: margins, width, height, area, toPixel, handles };
  }
  const screen = projection({ size, pad });
  const { area, toPixel, handles } = screen;
  const fromPixel = (point: Point): Point => pixelToData(point, bounds, area);
  const paper = axes && !thumbnail && !exportWidth && !viewport
    ? plotFrame(reportBox, appearance, true, false) : undefined;
  const edited = (shape: Shape, origin: Point, end: Point) => {
    const a = fromPixel(origin),
      b = fromPixel(end);
    if (quadrant(shape)) {
      const i = handle.current;
      if (Math.hypot(end[0]-origin[0],end[1]-origin[1]) <= 4) return shape;
      const delta: Point = [b[0]-a[0],b[1]-a[1]];
      if (i >= 5)
        return slideDivider(shape,i-5,delta,width/(bounds[1]-bounds[0]),height/(bounds[3]-bounds[2]));
      if (i > 0) return tiltArm(shape,i-1,b);
      return translateShape(shape,...delta);
    }
    if (shape.type === "polygon" && handle.current >= shape.vertices.length) {
      const vertices = scalePolygon(shape.vertices, handle.current - shape.vertices.length,
        [b[0] - a[0], b[1] - a[1]]);
      return vertices === shape.vertices ? shape : { ...shape, vertices };
    }
    if (shape.type === "rectangle" && handle.current >= 4) {
      const grip = handle.current - 4, axis = grip < 2 ? 0 : 1;
      if (Math.abs(end[axis] - origin[axis]) <= 4) return shape;
      return resizeRectangleEdge(shape, grip, [b[0] - a[0], b[1] - a[1]]);
    }
    return handle.current < 0
      ? translateShape(shape, b[0] - a[0], b[1] - a[1])
      : resizeGate(shape, handle.current, b);
  };
  function nearestHandle([x, y]: Point, shape?: Shape) {
    let best = -1, distance = 8.01, cornerRadius = distance;
    // Keep the interior of tiny rectangles draggable between their corners.
    if (shape?.type === "rectangle" && drawnHandles.current.length === 8) {
      const [a,,b] = drawnHandles.current;
      cornerRadius = Math.hypot(a[0]-b[0], a[1]-b[1]) / 3;
    }
    for (const [i, [a, b]] of drawnHandles.current.entries()) {
      if (a < pad.left || b < pad.top || a > pad.left + width || b > pad.top + height) continue;
      const d = Math.hypot(a - x, b - y);
      if (i < 4 && d > cornerRadius) continue;
      if (d < distance) { distance = d; best = i; }
    }
    return best;
  }
  const canvasPoint = (event: React.MouseEvent<HTMLCanvasElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  };
  function overlayAt(node: HTMLCanvasElement, clientX: number, clientY: number) {
    const rect = node.getBoundingClientRect();
    const point: Point = [
      (clientX - rect.left) * size.width / rect.width,
      (clientY - rect.top) * size.height / rect.height,
    ];
    return plotOverlayHit(point, titleBounds.current, labelBoxes.current, drawnHandles.current);
  }
  useLayoutEffect(() => {
    const node = canvas.current;
    if (!node || !onTitleContext) return;
    return registerPlotTitle(node, (x, y) =>
      !!titleBounds.current && overlayAt(node, x, y)?.kind === "title");
  }, [!!onTitleContext, size.width, size.height]);
  const pointer = (event: React.MouseEvent<HTMLCanvasElement>): Point => {
    const [x, y] = canvasPoint(event);
    return [
      Math.max(pad.left, Math.min(size.width - pad.right, x)),
      Math.max(pad.top, Math.min(size.height - pad.bottom, y)),
    ];
  };
  useLayoutEffect(() => {
    const node = host.current;
    if (!node || exportWidth) return;
    function measure(displayWidth: number, displayHeight: number) {
      const width = Math.max(scaledThumbnail ? 200 : 180, displayWidth);
      const height = Math.max(scaledThumbnail ? 200 : 140, displayHeight);
      setSize((box) =>
        box.width === width && box.height === height &&
        box.displayWidth === displayWidth && box.displayHeight === displayHeight
          ? box
          : { width, height, displayWidth, displayHeight },
      );
    }
    // A report can capture remounted tiles before the first observer delivery.
    // Read the borderless, unpadded host in CSS pixels, independent of page zoom.
    if (node.getClientRects().length) {
      const style = getComputedStyle(node);
      measure(parseFloat(style.width) || 0, parseFloat(style.height) || 0);
    }
    setMeasured(true);
    const obs = new ResizeObserver(([{ contentRect }]) =>
      measure(contentRect.width, contentRect.height),
    );
    obs.observe(node);
    return () => obs.disconnect();
  }, [scaledThumbnail, exportWidth]);
  // Reset before a new gesture can start, never after its pointer-down.
  // The host may resize without changing the square drawing area.
  useLayoutEffect(() => {
    stopFrame();
    drop.clear();
    applying.current = false;
    labelDrag.current = null;
    editName(undefined);
    clickStart.current = null;
    if (canvas.current) {
      canvas.current.style.cursor = tool === "select" ? "default" : "crosshair";
      canvas.current.removeAttribute("title");
    }
    stroke.current = [];
    floatingStroke.current = false;
    setStart(null);
    setCursor(null);
    setVertices((old) => (old.length ? [] : old));
    setMoving(null);
    return () => cancelClick.current?.();
  }, [
    tool,
    axes?.pan,
    axes?.zoomTool,
    settings.x,
    settings.y,
    axes?.plot.id,
    axes?.sample.id,
    axes?.plot.name,
    selected,
    marked,
    JSON.stringify(settings.x_transform),
    JSON.stringify(settings.y_transform),
    JSON.stringify(data?.bounds),
    disabled,
    size.width,
    size.height,
  ]);
  useLayoutEffect(() => {
    const cancel = () => {
      firstPress.current = null;
      if (gatePress.current) gatePress.current.moved = true;
      stopFrame();
      drop.clear();
      applying.current = false;
      labelDrag.current = null;
      clickStart.current = null;
      if (
        canvas.current?.style.cursor &&
        ["move", "grabbing", "copy", "alias", "not-allowed"].includes(
          canvas.current.style.cursor,
        )
      )
        canvas.current.style.cursor = "default";
      stroke.current = [];
      floatingStroke.current = false;
      setVertices([]);
      setStart(null);
      setCursor(null);
      setMoving(null);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancel();
    };
    // A label drag only holds a pointer capture. No geometry preview starts,
    // but releasing over another plot after focus loss must still be harmless.
    const blur = () => {
      if (moving || labelDrag.current) cancel();
    };
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", blur);
    };
  }, [moving, drop]);
  // A resize of the host's longer side can leave the drawing square unchanged.
  // Retain bottom trim for short tiles and the CSS scale used by thumbnails.
  const frameInputs = [
    measured,
    globalThis.devicePixelRatio,
    size.width,
    size.height,
    pad.bottom,
    scaledThumbnail,
    !!axes,
    axes?.compact,
    viewport,
  ];
  const eventInputs = [
    ...frameInputs,
    appearance,
    screenAppearance,
    studioRamp,
    layers,
    motionPoints,
    JSON.stringify(settings.x_transform),
    JSON.stringify(settings.y_transform),
    !!engineSelection,
    memberColor,
    eventColors,
    axes?.plot.name,
    titleStyle.text,
    titleText,
    thumbnail,
    scaledThumbnail && size.displayWidth,
    scaledThumbnail && size.displayHeight,
    density,
    showOutliers,
    xLabel,
    yLabel,
    locale,
  ];
  useLayoutEffect(() => {
    const node = canvas.current;
    if (!node || !measured) return;
    paintLayer(node, size, (ctx, printing, report, onPaper) => {
      const appearance = printing ? saved : screenAppearance;
      const ink = (color: string) => !printing && dark && color === defaultFormat.text ? "#e3e9ee" : color;
      if (!printing) titleBounds.current = undefined;
      const { size, pad, width, height, toPixel } = onPaper && paper ? projection(paper) : screen;
      ctx.font = plotFont(appearance);
      ctx.fillStyle = appearance.background;
      ctx.fillRect(0, 0, size.width, size.height);
      // CSS display scale differs from internal size for thumbnails below 200px.
      const scaleX = scaledThumbnail ? size.displayWidth / size.width : 1;
      const scaleY = scaledThumbnail ? size.displayHeight / size.height : 1;
      const tickSet =
        size.width * scaleX < 230
          ? (data?.compact_axis_ticks ?? data?.axis_ticks)
          : data?.axis_ticks;
      const tickCount = size.width * scaleX < 230 ? 3 : 5;
      const xTransform =
        viewport?.bi && viewport.x
          ? viewport.bi.transform
          : settings.x_transform;
      const yTransform =
        viewport?.bi && viewport.y
          ? viewport.bi.transform
          : settings.y_transform;
      const xTicks = viewport?.x
        ? previewAxisTicks(xTransform, x0, x1, tickCount)
        : axisTicksForPlot(tickSet?.x, settings.x_transform, [
            bounds[0],
            bounds[1],
          ], false, tickCount);
      const yTicks = profile
        ? overlayHistogramTicks(profile)
        : viewport?.y
        ? previewAxisTicks(yTransform, y0, y1, tickCount, counts)
        : axisTicksForPlot(
            tickSet?.y,
            settings.y_transform,
            [bounds[2], bounds[3]],
            counts,
            tickCount,
          );
      const measure = (text: string) => {
        const metric = ctx.measureText(text);
        return {
          width: metric.width,
          height:
            metric.actualBoundingBoxAscent + metric.actualBoundingBoxDescent ||
            11,
        };
      };
      for (const [ticks, vertical] of [
        [xTicks, false],
        [yTicks, true],
      ] as const) {
        const numbers = vertical ? yNumbers : xNumbers;
        ctx.font = plotFont(numbers);
        const axisBounds: [number, number] = vertical
          ? [bounds[2], bounds[3]]
          : [bounds[0], bounds[1]];
        const transform = vertical ? yTransform : xTransform;
        const small = !printing && axes?.compact && width < 150;
        const labels = layoutAxisTickLabels({
          gap: small ? 12 : 6,
          factor: vertical ? yUnit.factor : xUnit.factor,
          logarithmic:
            !(vertical && counts) &&
            (transform.type === "log10" || transform.type === "logicle"),
          asinh: !(vertical && counts) && transform.type === "asinh",
          sourceBounds: (vertical && profile) || (!(vertical && counts) && transform.type === "log10")
            ? undefined : axisBounds,
          percent: vertical && percentAxis && !yCaption.visible,
          maxWidth: vertical ? pad.left - 34 - extra : undefined,
          ticks,
          bounds: axisBounds,
          pixels: vertical
            ? [pad.top + height, pad.top]
            : [pad.left, pad.left + width],
          extent: vertical
            ? [pad.top - 10, pad.top + height + 10]
            : [2, size.width - 2],
          vertical,
          scale: vertical ? scaleY : scaleX,
          measure,
        });
        const labelled = new Set(labels.map((item) => item.tick));
        // Near zero, different logicle tick values can land on the same pixel.
        let lastMark = -Infinity;
        for (const tick of ticks) {
          if (
            !Number.isFinite(tick.position) ||
            !Number.isFinite(tick.value) ||
            tick.position < axisBounds[0] ||
            tick.position > axisBounds[1]
          )
            continue;
          const p = axisTickPixel(
            tick.position,
            axisBounds,
            vertical
              ? [pad.top + height, pad.top]
              : [pad.left, pad.left + width],
          );
          const major = labelled.has(tick);
          if (!major && Math.abs(p - lastMark) < (small ? 5 : 2)) continue;
          // Keep full-size labels and exact major positions on the smallest
          // live tiles. Thin only minor marks that would merge with a major.
          if (!major && small && labels.some(label => Math.abs(p - label.pixel) < 5)) continue;
          lastMark = p;
          if (major && appearance.grid) {
            ctx.lineWidth = 1;
            ctx.strokeStyle = appearance.gridColor;
            ctx.beginPath();
            if (vertical) {
              ctx.moveTo(pad.left, p);
              ctx.lineTo(pad.left + width, p);
            } else {
              ctx.moveTo(p, pad.top);
              ctx.lineTo(p, pad.top + height);
            }
            ctx.stroke();
          }
          ctx.strokeStyle = ink(numbers.text);
          ctx.lineWidth = numbers.weight ?? appearance.weight;
          ctx.beginPath();
          const length = major ? 4 : 2;
          if (vertical) {
            ctx.moveTo(pad.left - length, p);
            ctx.lineTo(pad.left, p);
          } else {
            ctx.moveTo(p, pad.top + height);
            ctx.lineTo(p, pad.top + height + length);
          }
          ctx.stroke();
        }
        ctx.fillStyle = ink(numbers.text);
        ctx.textAlign = vertical ? "right" : "center";
        ctx.textBaseline = vertical ? "middle" : "alphabetic";
        if (numbers.visible)
          for (const item of labels) {
            if (item.rotated) {
              ctx.save();
              ctx.translate(pad.left - 17, item.pixel);
              ctx.rotate(-Math.PI / 2);
              ctx.textAlign = "center";
              ctx.fillText(item.label, 0, 0);
              ctx.restore();
              continue;
            }
            ctx.fillText(
              item.label,
              vertical ? pad.left - 11 : item.pixel,
              vertical
                ? item.pixel
                : pad.top + height + (!onPaper && axes?.compact ? 18 : 20) + 1.2 * extra,
            );
          }
      }
      ctx.textBaseline = "alphabetic";
      ctx.lineWidth = 1;
      ctx.save();
      ctx.beginPath();
      ctx.rect(pad.left, pad.top, width, height);
      ctx.clip();
      // Avoid allocating a pair for every scatter dot. Bi gestures also
      // reproject the underlying coordinates through the preview transform.
      const spanX = bounds[1] - bounds[0],
        spanY = bounds[3] - bounds[2];
      const pixelX = (x: number) =>
        pad.left + ((x - bounds[0]) / spanX) * width;
      const pixelY = (y: number) =>
        pad.top + height - ((y - bounds[2]) / spanY) * height;
      const cells = data?.event_grid && thumbnail ? data.event_grid : undefined;
      // Motion ordinals (including thinned rows) are valid only for their
      // opening drawing, never for a different event window or later solve.
      const frame = !printing && !cells && motionPoints?.basis === data?.points
        ? motionPoints : undefined;
      const points: [number,number,boolean,number?][] = cells && data
        ? Array.from(occupiedCells(cells,data.bounds))
        : frame?.points ?? data?.points ?? [];
      if(layers){
        const xp=(x:number)=>viewport?.bi&&viewport.x?pixelX(viewport.bi.project([x,0])[0]):pixelX(x);
        const yp=(y:number)=>viewport?.bi&&viewport.y?pixelY(viewport.bi.project([0,y])[1]):pixelY(y);
        drawLayers(ctx,layers.visible,layers.config,profile?.profiles??[],profile?.shift??0,
          height/(profile?.factor??1),xp,yp,pad.left,pad.left+width,pad.top+height);
      } else if (data?.histogram) {
        drawHistogram(
          ctx,
          data.histogram.bins,
          toPixel,
          memberColor ? { ...appearance, histogram: memberColor } : appearance,
        );
      } else if (data?.contour) {
        drawContour(
          ctx,
          data.contour,
          toPixel,
          showOutliers,
          appearance.contour,
          appearance.weight,
        );
      } else if (density) {
        const cell = appearance.binSize,
          cols = Math.ceil(width / cell) + 1,
          rows = Math.ceil(height / cell) + 1;
        const bins = new Uint32Array(cols * rows);
        // Smooth and aggregated maps represent cells rather than individual
        // positions. Keep their full area; print replays always use the saved style.
        const dots = !printing && studioRamp && !appearance.smoothDensity && !cells
          ? studioDots(points.length) : undefined;
        let max = 1;
        for (let i = 0; i < points.length; i++) {
          const point = points[i], member = point[2], weight = point[3] ?? 1;
          const x = frame?.x?.[i] ?? point[0], y = frame?.y?.[i] ?? point[1];
          if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
          const projected = viewport?.bi?.project([x, y]);
          const px = pixelX(projected ? projected[0] : x),
            py = pixelY(projected ? projected[1] : y);
          if (
            !Number.isFinite(px) || !Number.isFinite(py) ||
            px < pad.left ||
            px > pad.left + width ||
            py < pad.top ||
            py > pad.top + height
          )
            continue;
          if (engineSelection && !member) {
            ctx.fillStyle = appearance.outside + "60";
            ctx.fillRect(px, py, 1.3, 1.3);
            continue;
          }
          const index =
            Math.floor((py - pad.top) / cell) * cols +
            Math.floor((px - pad.left) / cell);
          bins[index]+=weight;
          dots?.add(px, py, index);
          max = Math.max(max, bins[index]);
        }
        const ramp = (!printing && studioRamp) || densityRamp(appearance);
        const values = appearance.smoothDensity
          ? smoothBins(bins, cols, rows)
          : bins;
        if (appearance.smoothDensity) {
          max = 0;
          for (const v of values) max = Math.max(max, v);
        }
        if (dots) dots.paint(ctx, bins, max, ramp, width, dark);
        else for (let i = 0; i < values.length; i++) {
          if (!values[i]) continue;
          const t = Math.log1p(values[i]) / Math.log1p(max);
          ctx.fillStyle = ramp[Math.round((ramp.length - 1) * t)];
          ctx.globalAlpha = 0.35 + 0.65 * t;
          ctx.fillRect(
            pad.left + (i % cols) * cell,
            pad.top + Math.floor(i / cols) * cell,
            cell,
            cell,
          );
        }
      } else {
        const d = appearance.dotSize;
        // Draw membership colors above the uncoloured cloud. Mask lookup is
        // by original event index, independent of the plot's two channels.
        for (const pass of eventColors ? [0, 1, 2] : [0, 1]) {
          const inside = !engineSelection || pass !== 0;
          ctx.fillStyle = inside
            ? eventColors
              ? appearance.point
              : (memberColor ?? appearance.point)
            : appearance.outside;
          ctx.globalAlpha = (appearance.opacity / 100) * (inside ? 1 : 0.45);
          for (let i = 0; i < points.length; i++) {
            const point = points[i],
              color = eventColors?.[frame && data
                ? Math.floor(i * data.points.length / points.length) : i];
            if ((color ? 2 : Number(point[2])) !== pass) continue;
            const x = frame?.x?.[i] ?? point[0], y = frame?.y?.[i] ?? point[1];
            if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
            if (cells) ctx.globalAlpha = stackedOpacity(appearance.opacity/100, point[3] ?? 1);
            if (color) ctx.fillStyle = color;
            const projected = viewport?.bi?.project([x, y]);
            const px = pixelX(projected ? projected[0] : x),
              py = pixelY(projected ? projected[1] : y);
            if (appearance.pointShape === "circle") {
              ctx.beginPath();
              ctx.arc(px, py, d / 2, 0, 2 * Math.PI);
              ctx.fill();
            } else ctx.fillRect(px - d / 2, py - d / 2, d, d);
          }
        }
      }
      ctx.restore();
      drawAxisFrame(ctx, appearance, pad.left, pad.top,
        pad.left + width, pad.top + height,
        { ...xNumbers, text: ink(xNumbers.text) }, { ...yNumbers, text: ink(yNumbers.text) });
      ctx.fillStyle = appearance.text;
      ctx.font = plotFont(appearance);
      ctx.textAlign = "center";
      // Configured reports draw their own caption outside the plot image.
      if (!report && titleStyle.visible && axes) {
        ctx.font = plotFont(titleStyle);
        const title = fitPlotTitle(titleText ?? axes.plot.name, width - 8, t => ctx.measureText(t).width);
        const tw = ctx.measureText(title).width;
        ctx.fillStyle = appearance.background + "e8";
        const rect = {
          x: pad.left + (width - tw) / 2 - 3, y: pad.top + 2,
          w: tw + 6, h: titleStyle.size * 1.8,
        };
        ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
        if (!printing && title) titleBounds.current = rect;
        ctx.fillStyle = ink(titleStyle.text);
        ctx.fillText(
          title,
          pad.left + width / 2,
          pad.top + titleStyle.size * 1.5,
        );
      }
      if (printing && !layers && data?.full_population_total !== undefined) {
        const note =
          (locale === "zh-CN" ? "最近 " : "Last ") +
          (data.population_total ?? 0).toLocaleString() +
          " / " +
          data.full_population_total.toLocaleString();
        ctx.save();
        ctx.font = '8pt "Arial", sans-serif';
        ctx.textAlign = "right";
        ctx.textBaseline = "bottom";
        const tw = Math.min(ctx.measureText(note).width, width - 10);
        ctx.fillStyle = appearance.background + "ed";
        ctx.fillRect(
          pad.left + width - tw - 7,
          pad.top + height - 17,
          tw + 6,
          16,
        );
        ctx.fillStyle = appearance.text;
        ctx.fillText(note, pad.left + width - 4, pad.top + height - 3, tw);
        ctx.restore();
      }
      if (!axes || printing) {
        // The bitmap, EMF and SVG writers otherwise compress the entire caption,
        // including its multiplier, to fit the width passed to fillText.
        const caption = (title: string, unit: string, span: number, x: number, y: number) => {
          const text = axisCaptionText(title, unit, span, value => ctx.measureText(value).width);
          if (text) ctx.fillText(text, x, y);
        };
        ctx.font = plotFont(xCaption);
        ctx.fillStyle = ink(xCaption.text);
        caption(
          xCaption.visible ? xLabel : "", multipliers.x,
          size.width - Math.abs(pad.left - pad.right) - 8,
          pad.left + width / 2, size.height - 9 - extra * 0.6,
        );
        ctx.save();
        ctx.translate(18 + extra, pad.top + height / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.font = plotFont(yCaption);
        ctx.fillStyle = ink(yCaption.text);
        caption(
          yCaption.visible ? yLabel : "", multipliers.y,
          size.height - Math.abs(pad.top - pad.bottom) - 8, 0, 0,
        );
        ctx.restore();
      }
    }, [
      xCaption.visible && xLabel ? ["X", xLabel, multipliers.x].filter(Boolean).join(" ") : "",
      yCaption.visible && yLabel ? ["Y", yLabel, multipliers.y].filter(Boolean).join(" ") : "",
    ].filter(Boolean).join(" · "), paper?.size, axes?.compact && data ? {
      data, inputs: eventInputs,
    } : undefined);
  }, [data, ...eventInputs]);
  // Each response includes fresh gate objects for all tiles, even those with
  // unchanged overlays. Compare the visible drawing inputs, not the workspace
  // identity. All displayed labels and shapes remain server-authoritative.
  const visibleGates = useMemo(
    () => gates.filter((g) => gateMatches(g, settings)),
    [gates, settings],
  );
  // Keep the painted legend and its hit target together. Only committed
  // geometry affects automatic placement, so it stays still during a drag.
  const titleClearance = titleStyle.visible && axes ? Math.ceil(titleStyle.size * 1.8) : 0;
  function legendFor({ area, handles }: typeof screen, report = false) {
    if (!layers?.config.legend) return;
    if (layers.config.position) return legendRect(area, layers);
    // A configured report has its own title outside the canvas. On the
    // worksheet leave the title row free for reading and context clicks.
    const offset = !report && area.height > titleClearance + 16 ? titleClearance : 0;
    const room = { ...area, top: area.top + offset, height: area.height - offset };
    return placeLegend(room, legendRect(room, layers), [
      ...visibleGates.flatMap(g => handles(g.shape)),
      ...layers.config.gates.flatMap(g => handles(g.shape)),
    ]);
  }
  const screenLegend = legendFor(screen);
  const gateDrawing = useMemo(
    () =>
      JSON.stringify(
        visibleGates.map((g) => [
          g.id,
          g.name,
          g.shape,
          g.percent_parent,
          g.available,
          gateColor(g.id, appearance, gateStyles?.get(g.id)),
          gateStyles?.get(g.id),
        ]),
      ),
    [visibleGates, gateStyles, appearance],
  );
  const showHandles = !!(
    selected &&
    onGateMove &&
    (!disabled || (retainSelection && data?.available !== false)) &&
    tool === "select" &&
    !axes?.pan &&
    !axes?.zoomTool
  );
  // Gate motion never repaints the event layer or reinitializes its bitmap.
  useLayoutEffect(() => {
    const node = overlay.current;
    if (!node || !measured) return;
    labelBoxes.current = [];
    drawnHandles.current = [];
    // Reuse this frame's measured text during replay. Detached export
    // canvases can resolve a different fallback font for Chinese.
    let legendText: string[] | undefined;
    paintLayer(node, size, (ctx, printing, report, onPaper) => {
      const appearance = printing ? saved : screenAppearance;
      const night = !printing && dark;
      const frame = onPaper && paper ? projection(paper) : screen;
      const { pad, width, height, area, handles, toPixel } = frame;
      const legendBounds = onPaper || report ? legendFor(frame, !!report) : screenLegend;
      ctx.save();
      ctx.beginPath();
      ctx.rect(pad.left, pad.top, width, height);
      ctx.clip();
      // A contrasting keyline keeps a temporary blue stroke visible across dense blue events.
      const underlay = () => {
        ctx.save();
        ctx.lineWidth += 2;
        ctx.strokeStyle = night ? "#161b21" : "#ffffff";
        ctx.stroke();
        ctx.restore();
      };
      const drawShape = (shape: Shape, color: string, fill: boolean, weight = appearance.gateWidth, draft = false) => {
        ctx.lineWidth = weight;
        const q = quadrant(shape);
        if (q) {
          if (fill) {
            ctx.beginPath();
            sectorVertices(q, bounds).forEach((p,i) => i ? ctx.lineTo(...toPixel(p)) : ctx.moveTo(...toPixel(p)));
            ctx.closePath();
            ctx.fillStyle = color + "0e";
            ctx.fill();
          }
          ctx.beginPath();
          for (const i of sectorArms(q)) {
            const segment = armSegment(q, i, bounds);
            if (!segment) continue;
            ctx.moveTo(...toPixel(segment[0]));
            ctx.lineTo(...toPixel(segment[1]));
          }
          ctx.strokeStyle = color;
          ctx.stroke();
          return;
        }
        shape = visibleGateShape(shape, bounds);
        ctx.beginPath();
        if (shape.type === "rectangle") {
          const a = toPixel([shape.x_min, shape.y_max]),
            b = toPixel([shape.x_max, shape.y_min]);
          ctx.rect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
        } else if (shape.type === "polygon") {
          shape.vertices.forEach((p, i) => {
            const q = toPixel(p);
            i ? ctx.lineTo(...q) : ctx.moveTo(...q);
          });
          ctx.closePath();
        } else if (shape.type === "ellipse") {
          for (let i = 0; i <= 100; i++) {
            const p = toPixel(ellipsePoint(shape, i));
            i ? ctx.lineTo(...p) : ctx.moveTo(...p);
          }
          ctx.closePath();
        } else if (shape.type === "range") {
          const a = toPixel([shape.min, bounds[3]]),
            b = toPixel([shape.max, bounds[2]]);
          ctx.rect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
        }
        ctx.strokeStyle = color;
        if (fill) {
          ctx.fillStyle = color + "0e";
          ctx.fill();
        }
        if (draft) underlay();
        ctx.stroke();
      };
      if (layers && layers.config.gates.length) {
        ctx.save();
        ctx.setLineDash([4,2]);
        ctx.font=plotFont(gateLabel);
        ctx.textBaseline="top";
        const guide = night ? "#b3dfff" : "#063950";
        // Reference gates are drawn on top of the plot. Keep long names
        // clear of the title, legend and one another in all three projections.
        const top = pad.top + 3 + (report ? 0 : titleClearance);
        const space = { left: pad.left + 3, top, width: width - 6, height: pad.top + height - top };
        const line = Math.ceil(gateLabel.size * 4 / 3);
        const refs: { text: string; fixed: boolean; box: LabelBox }[] = [];
        for(const g of layers.config.gates){
          const shape=g.shape;
          drawShape(shape,guide,false);
          // Overlay guides do not have a population count of their own.
          if (!(report?.gateName ?? allowsGateLabel(appearance, "name"))) continue;
          const first:Point=shape.type==="range"?[shape.min,bounds[3]]:
            shape.type==="rectangle"?[shape.x_min,shape.y_max]:
            shape.type==="ellipse"?[shape.cx,shape.cy+shape.ry]:shape.vertices[0];
          const [x,y]=toPixel(first);
          if (!(x >= pad.left && x <= pad.left + width && y >= pad.top && y <= pad.top + height)) continue;
          const text = fitIdentifier(g.name, space.width, t => ctx.measureText(t).width, true);
          if (!text || space.height < line) continue;
          const tw = ctx.measureText(text).width;
          const left = Math.max(space.left, Math.min(x + 3, space.left + space.width - tw));
          const yText = Math.max(top, Math.min(y + 3, top + space.height - line));
          refs.push({ text, fixed: false, box: {
            id: g.name, anchor: [x, y], left, top: yText, width: tw, height: line,
          } });
        }
        ctx.fillStyle = gateLabel.autoColor ? guide : night && gateLabel.text === defaultFormat.text ? "#e3e9ee" : gateLabel.text;
        layoutLabels(refs, space, [], legendBounds).forEach(({ left, top }, i) => {
          ctx.fillText(refs[i].text, left, top);
        });
        ctx.restore();
      }
      const captions: { box: LabelBox; fixed: boolean; text: string; name: string; value: string; font: string; color: string; outline: string }[] = [];
      const motion = printing ? null : moving && cursor && start
        ? {id:moving.id,shape:edited(moving.shape,start,cursor)} : pending;
      const live = motion && quadrant(motion.shape);
      const groupId = motion && live && quadrantGroup(motion.id,live);
      // Render all linked sectors from one transient center and set of rays. Exports
      // intentionally skip this preview and use committed geometry, without handles.
      const geometry = (gate: Gate): Shape => {
        if (!motion) return gate.shape;
        if (gate.id === motion.id) return motion.shape;
        if (!groupId || !live) return gate.shape;
        const q = quadrant(gate.shape);
        return q && quadrantGroup(gate.id,q) === groupId ? {...live,part:q.part} : gate.shape;
      };
      visibleGates.forEach((g) => {
        if (g.id === motion?.id && !live) return;
        const active = markedSet ? markedSet.has(g.id) : g.id === selected,
          style = gateStyles?.get(g.id),
          color = night && !style?.color && (appearance.sourceColors || style?.blackOnCreate)
            ? active ? "#83c8ff" : "#e6ecf3" : gateColor(g.id, appearance, style),
          labelStyle = gateAppearance(appearance, color, style),
          showName = report?.gateName ?? (allowsGateLabel(appearance, "name") && style?.name !== false),
          showPercent = report?.gatePercent ?? (allowsGateLabel(appearance, "percent") && style?.percent !== false);
        const outline = geometry(g);
        const sector = quadrant(outline);
        if (!printing && markedSet?.has(g.id)) {
          ctx.save();
          ctx.setLineDash([5, 2]);
          drawShape(outline, color, true, labelStyle.lineWidth);
          ctx.restore();
        } else drawShape(outline, color, active && !printing, labelStyle.lineWidth);
        const shape = visibleGateShape(outline, bounds);
        let p: Point | undefined;
        if (sector) p = sectorAnchor(sector,bounds);
        else if (shape.type === "rectangle") p = [shape.x_min, shape.y_max];
        else if (shape.type === "ellipse") p = [shape.cx, shape.cy + shape.ry];
        else if (shape.type === "polygon") p = shape.vertices[0];
        else if (shape.type === "range") p = [shape.min, bounds[3]];
        if (p && (showName || showPercent)) {
          const q = toPixel(p);
          if (
            q[1] > pad.top + height ||
            q[1] < pad.top ||
            q[0] < pad.left ||
            q[0] > pad.left + width
          )
            return;
          ctx.font = plotFont(
            active && !printing && style?.italic === undefined ? { ...labelStyle, italic: true } : labelStyle,
          );
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          const measure = (text: string) => ctx.measureText(text).width;
          const name = showName ? g.name : "";
          const value = showPercent ? formatAvailableNumber(g.percent_parent, g.available, labelStyle.digits, "%") : "";
          const label = fitGateLabel(name, value, width - 12, measure);
          if (!label.text) return;
          const tw = measure(label.text), th = labelStyle.size * 1.5 + 6;
          // Exports use the committed layout and never modify pointer targets.
          const drag = labelDrag.current;
          const preview =
            !printing && drag?.box.id === g.id && cursor
              ? draggedOffset(drag, cursor, area)
              : undefined;
          const box = labelBox(
            g.id,
            sector ? [q[0]-tw/2-9,q[1]-th/2-4] : q,
            tw,
            th,
            area,
            preview ?? labelOffsets?.get(g.id),
          );
          if (active && label.name && !printing) box.nameWidth = measure(label.name);
          if (label.full) box.fullLabel = label.full;
          captions.push({
            box, name, value, text: label.text, font: ctx.font,
            color: night && labelStyle.text === defaultFormat.text ? "#e3e9ee" : labelStyle.text, outline: color,
            fixed: !!preview || !!labelOffsets?.has(g.id),
          });
        }
      });
      const selectedGate = !printing && showHandles && visibleGates.find(g => g.id === selected);
      const shape = selectedGate ? geometry(selectedGate) : undefined;
      const points = shape ? handles(shape) : [];
      if (shape) {
        const grips = shape.type === "polygon" ? scaleGrips(points)
          : shape.type === "rectangle" && !quadrant(shape) ? rectangleGrips(points) : [];
        drawnHandles.current = [...points, ...grips];
      }
      const placed = layoutLabels(captions, area, shape ? drawnHandles.current : [], legendBounds,
        printing ? undefined : (i, width) => {
          const { box, name, value, font } = captions[i];
          ctx.font = font;
          return compactGateLabel(box, name, value, width, text => ctx.measureText(text).width);
        });
      if (!printing) {
        labelBoxes.current = placed;
        // Use the final collision-resolved box, including manual offsets.
        // Replayed exports continue to draw the committed label and value.
        if (editingGate) {
          const i = placed.findIndex(box => box.id === editingGate);
          if (i < 0) editName(undefined);
          else {
            const { font, color, value } = captions[i];
            placeEditor({box: placed[i], font, color, value});
          }
        }
        const description = placed.map((box, i) => box.fullLabel ?? captions[i].text).join(" · ");
        if (description) canvas.current?.setAttribute("aria-description", description);
        else canvas.current?.removeAttribute("aria-description");
      }
      placed.forEach((box, i) => {
        if (!printing && box.id === editingGate) return;
        const label = captions[i];
        ctx.font = label.font;
        ctx.fillStyle = appearance.background + "e8";
        ctx.fillRect(box.left, box.top, box.width, box.height);
        if (!printing && markedSet?.has(box.id)) {
          ctx.strokeStyle = label.color;
          ctx.lineWidth = 1;
          ctx.strokeRect(box.left + 0.5, box.top + 0.5, box.width - 1, box.height - 1);
        }
        if (!label.fixed && box !== label.box) {
          ctx.fillStyle = label.outline;
          ctx.fillRect(box.left + 1, box.top + 3, 2, box.height - 6);
        }
        ctx.fillStyle = label.color;
        ctx.fillText(box.compactLabel ?? label.text, box.left + 5, box.top + box.height / 2);
      });
      if (printing) {
        if (layers && legendBounds) drawLegend(ctx, legendBounds, layers, onPaper ? undefined : legendText);
        ctx.restore();
        return;
      }
      // Screen-only drawing aids. Saved gate strokes and exports use the plot format.
      const editColor = night ? "#92c7ff" : "#0759aa";
      if (selectedGate) {
        ctx.lineWidth = 1.3;
        for (const [i, [x, y]] of drawnHandles.current.entries()) {
          if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
          const extra = shape?.type === "polygon" && i >= points.length;
          ctx.fillStyle = extra ? "#a5afbc" : "#fff";
          ctx.strokeStyle = extra ? "#43586d" : "#0759aa";
          ctx.fillRect(x - 3, y - 3, 6, 6);
          ctx.strokeRect(x - 3, y - 3, 6, 6);
        }
      }
      if (cursor && (tool === "quadrant" || tool === "bi-range")) {
        ctx.strokeStyle = appearance.gateColor;
        ctx.lineWidth = appearance.gateWidth;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(cursor[0], pad.top);
        ctx.lineTo(cursor[0], pad.top + height);
        if (tool === "quadrant") {
          ctx.moveTo(pad.left, cursor[1]);
          ctx.lineTo(pad.left + width, cursor[1]);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (motion && !live) drawShape(motion.shape, editColor, true, gateStyles?.get(motion.id)?.lineWidth, true);
      if (
        start &&
        cursor &&
        (tool === "rectangle" || tool === "ellipse" || tool === "range")
      ) {
        ctx.setLineDash([5, 4]);
        const a = fromPixel(start),
          b = fromPixel(cursor);
        const shape: Shape =
          tool === "range"
            ? {
                type: "range",
                min: Math.min(a[0], b[0]),
                max: Math.max(a[0], b[0]),
              }
            : tool === "rectangle"
              ? {
                  type: "rectangle",
                  x_min: Math.min(a[0], b[0]),
                  x_max: Math.max(a[0], b[0]),
                  y_min: Math.min(a[1], b[1]),
                  y_max: Math.max(a[1], b[1]),
                }
              : {
                  type: "ellipse",
                  cx: (a[0] + b[0]) / 2,
                  cy: (a[1] + b[1]) / 2,
                  rx: Math.abs(a[0] - b[0]) / 2,
                  ry: Math.abs(a[1] - b[1]) / 2,
                  angle: 0,
                };
        drawShape(shape, editColor, true, appearance.gateWidth, true);
        ctx.setLineDash([]);
      }
      if (tool === "freehand" && start && stroke.current.length > 1) {
        ctx.strokeStyle = editColor;
        ctx.fillStyle = editColor + "1a";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        stroke.current.forEach((p, i) =>
          i ? ctx.lineTo(...p) : ctx.moveTo(...p),
        );
        underlay();
        ctx.stroke();
        ctx.closePath();
        ctx.fill();
      }
      if (vertices.length) {
        ctx.strokeStyle = editColor;
        ctx.fillStyle = editColor;
        ctx.lineWidth = appearance.gateWidth;
        ctx.beginPath();
        vertices.forEach((p, i) => (i ? ctx.lineTo(...p) : ctx.moveTo(...p)));
        if (closingPolygon) ctx.closePath();
        else if (cursor) ctx.lineTo(...cursor);
        underlay();
        ctx.stroke();
        if (vertices.length >= 3) {
          ctx.beginPath();
          ctx.arc(...vertices[0], 6, 0, Math.PI * 2);
          ctx.fillStyle = "#fff";
          ctx.fill();
          ctx.lineWidth = closingPolygon ? 2.5 : 1;
          ctx.stroke();
          ctx.fillStyle = editColor;
        }
        vertices.forEach((p) => {
          ctx.beginPath();
          ctx.arc(...p, 3, 0, Math.PI * 2);
          ctx.fill();
        });
      }
      if (layers && legendBounds) {
        // Only the live worksheet legend follows the theme. Its position
        // and measured labels are shared with saved-color replay.
        legendText = drawLegend(ctx, legendBounds, night ? { ...layers, format: appearance } : layers);
      }
      ctx.restore();
    }, undefined, paper?.size);
  }, [
    appearance,
    screenAppearance,
    layers,
    gateDrawing,
    editingGate,
    markedSet,
    labelOffsets,
    showHandles,
    bounds[0],
    bounds[1],
    bounds[2],
    bounds[3],
    selected,
    ...frameInputs,
    start,
    cursor,
    vertices,
    closingPolygon,
    tool,
    locale,
    moving,
    pending,
  ]);
  function gateAt(point: Point) {
    const [x, y] = point;
    if (
      x < pad.left ||
      x > pad.left + width ||
      y < pad.top ||
      y > pad.top + height
    )
      return;
    return gateHit(visibleGates, selected, point, fromPixel(point), bounds, toPixel);
  }
  function quadrantLine(gate: Gate | undefined, point: Point) {
    const q = gate && quadrant(gate.shape);
    return q ? dividerAt(q,bounds,toPixel,point) : -1;
  }
  const nameTarget = editingGate && visibleGates.find(g =>
    g.id === editingGate && g.can_rename !== false && g.available !== false);
  return (
    <div
      className={axes ? "plot-canvas-host has-axes" : "plot-canvas-host"}
      ref={host}
      data-gates-selected={marked?.length ?? (selected ? 1 : undefined)}
    >
      <div
        className="plot-frame"
        data-dark-canvas={dark || undefined}
        data-labels={xCaption.visible}
        data-labels-y={yCaption.visible}
        style={
          {
            "--plot-font": plotFont(xCaption),
            "--plot-y-font": plotFont(yCaption),
            "--plot-y-color": dark && yCaption.text === "#000000" ? "#e3e9ee" : yCaption.text,
            "--axis-title-left":
              (axes?.compact ? 11 + extra * 0.65 : 13 + extra * 0.65) + "px",
            "--plot-text": dark && xCaption.text === "#000000" ? "#e3e9ee" : xCaption.text,
            backgroundColor: screenAppearance.background,
            position: "relative",
            width: scaledThumbnail ? "100%" : size.width,
            height: scaledThumbnail ? "100%" : size.height,
          } as React.CSSProperties
        }
      >
        <canvas
          aria-label={t("plot.canvas")}
          ref={canvas}
          style={{
            width: scaledThumbnail ? "100%" : size.width,
            height: scaledThumbnail ? "100%" : size.height,
            cursor: closingPolygon ? "pointer" : tool === "select" ? "default" : "crosshair",
            touchAction: "none",
          }}
          onContextMenu={(e) => {
            if (
              !onGateContext ||
              disabled ||
              !data ||
              tool !== "select" ||
              axes?.pan
            )
              return;
            const hit = overlayAt(e.currentTarget, e.clientX, e.clientY);
            if (onTitleContext && hit?.kind === "title") {
              e.preventDefault();
              e.stopPropagation();
              onTitleContext({ x: e.clientX, y: e.clientY });
              return;
            }
            const id = hit?.kind === "label" ? hit.id :
              hit?.kind === "handle" ? selected : gateAt(canvasPoint(e))?.gate.id;
            if (!id) return;
            e.preventDefault();
            e.stopPropagation();
            onGateContext(id, { x: e.clientX, y: e.clientY });
          }}
          onPointerDown={(e) => {
            if (!e.isPrimary) return;
            drawingPress.current = tool !== "select";
            clickStart.current = null;
            gatePress.current = null;
            if (
              disabled ||
              !data ||
              tool === "gain" ||
              e.button !== 0 ||
              (e.ctrlKey && (!onApplyGate || tool !== "select"))
            )
              return;
            applying.current =
              e.ctrlKey || (e.metaKey && !!onApplyGate && tool === "select");
            const p = pointer(e);
            if (tool === "select") {
              if (axes?.pan || axes?.zoomTool) return;
              if (onMoveLabel) {
                const start = canvasPoint(e);
                const box = labelAt(
                  labelBoxes.current,
                  start,
                  drawnHandles.current,
                );
                if (box) {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  labelDrag.current = { box, start, pointerId: e.pointerId };
                  gatePress.current = {
                    id: box.id, target: "label", selected: box.id === selected,
                    moved: false, name: hitsGateName(box, start[0], visibleGates.find(g => g.id === box.id)?.name === ""),
                  };
                  if (!applying.current) clickStart.current = start;
                  e.currentTarget.style.cursor = "grabbing";
                  return;
                }
              }
              const active = visibleGates.find((g) => g.id === selected);
              const pos = canvasPoint(e);
              handle.current = nearestHandle(pos, active?.shape);
              const hit = handle.current < 0 ? gateAt(pos) : undefined;
              const gate = handle.current >= 0 ? active : hit?.gate;
              if (gate && hit?.divider !== undefined) {
                const grip = handles(gate.shape).findIndex(([x,y]) => Math.hypot(x-pos[0],y-pos[1]) <= 8);
                handle.current = grip >= 0 ? grip : 5+hit.divider;
              }
              if (gate) {
                gatePress.current = {
                  id: gate.id, selected: gate.id === selected, moved: false,
                  target: handle.current >= 0 || hit?.edge ? "edge" : "area",
                };
                if (!applying.current) clickStart.current = pos;
              }
              if (gate && onGateMove) {
                e.currentTarget.setPointerCapture(e.pointerId);
                e.currentTarget.style.cursor =
                  handle.current < 0 ? "move" : "grabbing";
                setMoving(gate);
                setStart(p);
                setCursor(p);
              } else if (!gate && (selected || marked) && !applying.current) {
                const [x, y] = canvasPoint(e);
                if (x === p[0] && y === p[1]) clickStart.current = p;
              }
            } else if (tool !== "polygon") {
              if (tool === "freehand") {
                if (floatingStroke.current) {
                  appendStroke(p);
                  setCursor(p);
                  return;
                }
                stroke.current = [p];
              }
              e.currentTarget.setPointerCapture(e.pointerId);
              setStart(p);
              setCursor(p);
            }
          }}
          onPointerMove={(e) => {
            if (disabled || !e.isPrimary) return;
            if (clickStart.current) {
              const [x, y] = canvasPoint(e);
              if (Math.hypot(x - clickStart.current[0], y - clickStart.current[1]) > 4) {
                clickStart.current = null;
                if (gatePress.current) gatePress.current.moved = true;
              }
            }
            if (moving || labelDrag.current) {
              const target = destination(e, true);
              if (target && target.action !== "local") {
                stopPreview?.();
                // Restore the committed outline once. External feedback is DOM-only.
                stopFrame();
                if (cursor) setCursor(null);
                e.currentTarget.style.cursor =
                  target.action === "cancel" || ("allowed" in target && !target.allowed)
                    ? "not-allowed"
                    : target.action === "apply"
                      ? "alias"
                      : "copy";
                return;
              }
              e.currentTarget.style.cursor =
                moving && handle.current < 0 ? "move" : "grabbing";
            }
            if (
              !disabled &&
              e.isPrimary &&
              tool === "select" &&
              onMoveLabel &&
              !axes?.pan
            ) {
              const point = canvasPoint(e);
              if (labelDrag.current?.pointerId === e.pointerId) {
                track(point);
                return;
              }
              if (!start) {
                const hit = labelAt(
                  labelBoxes.current,
                  point,
                  drawnHandles.current,
                );
                const node = e.currentTarget;
                const active = visibleGates.find((g) => g.id === selected);
                const n = nearestHandle(point, active?.shape);
                const grip = active?.shape.type === "polygon" ? n - active.shape.vertices.length : -1;
                const q = active && quadrant(active.shape);
                const divider = q && !hit && n < 0 ? quadrantLine(active,point) : -1;
                const canMove = active && !hit && n < 0 && divider < 0 &&
                  !axes?.zoomTool && gateAt(point)?.gate.id === selected;
                const cursor = canMove || (q && n === 0) ? "move" : divider >= 0
                  ? divider % 2 ? "ew-resize" : "ns-resize"
                  : !q && active?.shape.type === "rectangle" && n >= 4
                  ? n < 6 ? "ew-resize" : "ns-resize"
                  : grip >= 0
                  ? ["nwse-resize", "ns-resize", "nesw-resize", "ew-resize"][grip % 4]
                  : n >= 0 ? "crosshair" : hit ? "grab" : "default";
                if (node.style.cursor !== cursor) node.style.cursor = cursor;
                if (q && !hit && (n >= 0 || divider >= 0)) {
                  node.title = locale === "zh-CN"
                    ? "拖动中心移动象限，拖动端点调整倾斜，拖动分界线平移"
                    : "Drag the center to move, an endpoint to tilt, or a line to shift the divider";
                } else if (hit) {
                  const locked =
                    visibleGates.find((g) => g.id === hit.id)?.can_rename ===
                    false;
                  const hint = t(locked ? "controlGates.protectedName" : "edit.labelHint");
                  const title = hit.fullLabel ? hit.fullLabel + "\n" + hint : hint;
                  if (node.title !== title) node.title = title;
                } else if (node.title) node.removeAttribute("title");
              }
            }
            if (
              !disabled &&
              e.isPrimary &&
              (start || (tool === "polygon" && vertices.length))
            ) {
              const pos = pointer(e);
              if (moving && start && gatePreview) {
                const shape = edited(moving.shape,start,pos);
                if (shape !== moving.shape && Math.hypot(pos[0]-start[0],pos[1]-start[1]) > 4)
                  gatePreview.move(moving.id, shape);
                else stopPreview?.();
              }
              if (prepareDraw && start && e.currentTarget.hasPointerCapture(e.pointerId) &&
                  (tool==="range"||tool==="rectangle"||tool==="ellipse") &&
                  Math.abs(pos[0]-start[0])>4 && (tool==="range"||Math.abs(pos[1]-start[1])>4))
                prepareDraw(e.pointerId);
              if (tool === "freehand") appendStroke(pos);
              track(pos);
            }
          }}
          onPointerLeave={() => {
            if (tool === "polygon") {
              stopFrame();
              setCursor(null);
            }
          }}
          onPointerUp={(e) => {
            if (disabled || e.button !== 0 || !e.isPrimary) return;
            stopFrame();
            const drag = labelDrag.current;
            if (moving || drag) {
              const target = destination(e, false);
              const id = moving?.id ?? drag?.box.id;
              applying.current = false;
              e.currentTarget.style.cursor = "default";
              if (target && target.action !== "local") {
                labelDrag.current = null;
                if (gatePress.current) gatePress.current.moved = true;
                setMoving(null);
                setStart(null);
                setCursor(null);
                if ("commit" in target) target.commit();
                if (id && target.action === "apply")
                  onApplyGate?.(id, target.plot);
                if (id && target.action === "paste")
                  onPasteGate?.(id, target.plot);
                return;
              }
            }
            if (drag && drag.pointerId === e.pointerId) {
              labelDrag.current = null;
              const offset = draggedOffset(drag, canvasPoint(e), area);
              if (offset) {
                if (gatePress.current) gatePress.current.moved = true;
                onMoveLabel?.(drag.box.id, offset);
              }
              setCursor(null);
              e.currentTarget.style.cursor = "grab";
              return;
            }
            const p = pointer(e);
            if (moving && start) {
              if (
                Math.hypot(p[0] - start[0], p[1] - start[1]) > 4 &&
                onGateMove
              ) {
                if (gatePress.current) gatePress.current.moved = true;
                const shape = edited(moving.shape, start, p);
                if (shape !== moving.shape) {
                  setPending({ id: moving.id, shape });
                  void onGateMove(moving.id, shape).finally(() => setPending(null));
                }
              }
              setMoving(null);
              setStart(null);
              setCursor(null);
              return;
            }
            if (!start) return;
            if (tool === "quadrant" || tool === "bi-range") {
              setStart(null);
              setCursor(null);
              onPartition?.(tool, fromPixel(p));
              return;
            }
            if (tool === "freehand") {
              appendStroke(p);
              if (floatingStroke.current) return;
              if (stroke.current.length <= 2 && Math.hypot(start[0]-p[0], start[1]-p[1]) <= 4) {
                floatingStroke.current = true;
                return;
              }
              closeStroke();
              return;
            }
            const a = fromPixel(start),
              b = fromPixel(p);
            if (tool === "range" && Math.abs(start[0] - p[0]) > 4)
              submitShape({
                type: "range",
                min: Math.min(a[0], b[0]),
                max: Math.max(a[0], b[0]),
              });
            if (
              Math.abs(start[0] - p[0]) > 4 &&
              Math.abs(start[1] - p[1]) > 4
            ) {
              if (tool === "rectangle")
                submitShape({
                  type: "rectangle",
                  x_min: Math.min(a[0], b[0]),
                  x_max: Math.max(a[0], b[0]),
                  y_min: Math.min(a[1], b[1]),
                  y_max: Math.max(a[1], b[1]),
                });
              if (tool === "ellipse")
                submitShape({
                  type: "ellipse",
                  cx: (a[0] + b[0]) / 2,
                  cy: (a[1] + b[1]) / 2,
                  rx: Math.abs(a[0] - b[0]) / 2,
                  ry: Math.abs(a[1] - b[1]) / 2,
                  angle: 0,
                });
            }
            setStart(null);
            setCursor(null);
          }}
          onPointerCancel={(event) => {
            if (!event.isPrimary) return;
            clickStart.current = null;
            stopFrame();
            drop.clear();
            applying.current = false;
            stroke.current = [];
            floatingStroke.current = false;
            if (labelDrag.current || moving)
              event.currentTarget.style.cursor = "default";
            labelDrag.current = null;
            setMoving(null);
            setStart(null);
            setCursor(null);
          }}
          onLostPointerCapture={(event) => {
            if (labelDrag.current?.pointerId !== event.pointerId && !moving)
              return;
            clickStart.current = null;
            stopFrame();
            drop.clear();
            applying.current = false;
            labelDrag.current = null;
            setMoving(null);
            setStart(null);
            setCursor(null);
            event.currentTarget.style.cursor = "default";
          }}
          onClick={(event) => {
            if (tool === "polygon") {
              event.stopPropagation();
              // Only the first click contributes a coordinate. The second
              // completes it via dblclick, even in repeat drawing mode.
              if (disabled || !data || event.detail !== 1 || event.button !== 0) return;
              const p = pointer(event);
              const action = polygonVertexAction(vertices, p);
              if (action === "close") closePolygon();
              else if (action === "append") {
                setVertices([...vertices, p]);
                setCursor(null);
              }
              return;
            }
            const press = gatePress.current;
            // A gate action activates its own tile. Avoid racing the tile's
            // background click handler while a second click is possible.
            // Esc can switch tools before pointerup. The synthetic click at
            // the end of a cancelled draw must not re-activate that plot.
            if (press || drawingPress.current) event.stopPropagation();
            const start = clickStart.current;
            clickStart.current = null;
            if (event.detail === 1) firstPress.current = null;
            const [x, y] = canvasPoint(event);
            if (!start || Math.hypot(x - start[0], y - start[1]) > 4) {
              if (press) press.moved = true;
              return;
            }
            if (press?.moved || event.detail !== 1 || disabled || tool !== "select") return;
            // Background clicks on another plot activate it via the tile handler.
            // Preserve that plot's selection instead of firing a delayed deselect.
            if (!press && event.currentTarget.closest(".plot-tile:not(.active)")) return;
            firstPress.current = press;
            const rename = press?.name && press.selected && onRenameGate &&
              !event.shiftKey && !event.altKey &&
              visibleGates.find((g) => g.id === selected && g.can_rename !== false && g.available !== false);
            if (!rename && press?.selected && event.currentTarget.closest(".plot-tile.active")) return;
            cancelClick.current = deferSelection(key => {
              if (rename) editName(rename.id);
              else onSelect(press?.id ?? null,key);
            },!rename && !press?.selected);
          }}
          onDoubleClick={(event) => {
            cancelClick.current?.();
            const press = gatePress.current, first = firstPress.current;
            firstPress.current = null;
            if (tool === "select" && (press || first || disabled)) {
              event.stopPropagation();
              if (disabled || axes?.pan || axes?.zoomTool || event.ctrlKey || event.metaKey ||
                  !press || press.moved || !first || first.moved || first.id !== press.id ||
                  first.target !== press.target) return;
              const gate = visibleGates.find(g => g.id === press.id);
              if (!gate || gate.available === false) return;
              if (press.target === "label") {
                if (onRenameGate && gate.can_rename !== false) editName(gate.id);
              } else if (press.target === "edge" || !quadrant(gate.shape)) {
                // A slow double-click may arrive after the selection timer.
                // Only build a child if this gate was selected before both clicks.
                if (first.selected && selected === gate.id) onGateDoubleClick?.(gate.id);
                else if (selected !== gate.id) onSelect(gate.id);
              }
              return;
            }
            if (tool !== "select") event.stopPropagation();
            if (tool === "freehand" && floatingStroke.current && !disabled) {
              closeStroke();
              return;
            }
            if (tool === "polygon" && !disabled) closePolygon();
          }}
        />
        <canvas
          ref={overlay}
          className="gate-overlay"
          aria-hidden="true"
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            pointerEvents: "none",
          }}
        />
        {onRenameGate && nameTarget && editor?.box.id === nameTarget.id &&
          <GateNameEditor key={nameTarget.id} gate={nameTarget} editor={editor} rename={onRenameGate}
            close={() => editName(undefined)} background={screenAppearance.background} />}
        {previewLayer && disabled && !axes && width>0 && height>0 && previewLayer(area)}
        {tool === "gain" && onGain && !disabled && !viewport && axes && !axes.pan && !axes.zoomTool &&
          data?.histogram && width > 0 && height > 0 &&
          <PeakGain area={area} bounds={bounds} data={data} settings={settings} sample={axes.sample}
            smooth={appearance.smoothHistogram} color={memberColor ?? screenAppearance.histogram}
            layers={layers} zh={locale === "zh-CN"} apply={onGain}/>}
        {layers&&screenLegend&&<LegendHandle drawing={layers} bounds={screenLegend} area={area} zh={locale==="zh-CN"}/>}
        {axes && data && (
          <StableAxes
            gainLayers={layers?.visible}
            profileAxis={!!profile}
            actions={axes}
            bottom={pad.bottom}
            data={data}
            width={width}
            height={height}
            left={pad.left}
            top={pad.top}
            xLabel={xLabel}
            yLabel={yLabel}
            multipliers={multipliers}
            viewport={viewport}
            preview={setViewport}
          />
        )}
      </div>
      {closingPolygon && (
        <div className="gate-drag-notice" role="status">
          {locale === "zh-CN" ? "单击首点闭合多边形" : "Click the first point to close"}
        </div>
      )}
      {moving && cursor && (
        <div className="gate-drag-notice" data-moving-gate={moving.id} role="status">
          {gatePreview?.hint ?? (quadrant(moving.shape) && handle.current >= 0
            ? (handle.current > 0 && handle.current < 5
              ? locale === "zh-CN" ? "拖动端点调整倾斜，分界线不可交叉" : "Tilt this arm without crossing an adjacent arm"
              : locale === "zh-CN" ? "移动象限分界" : "Move quadrant divider")
            : t("edit.dragHint"))}
        </div>
      )}
      {data?.available === false && (
        <div className="plot-empty" role="status">
          <div>
            <strong>{t("availability.unavailable")}</strong>
            {data.unavailable_reason && (
              <p>{diagnostic(data.unavailable_reason)}</p>
            )}
          </div>
        </div>
      )}
      {!data && <div className="plot-empty">{t("plot.empty")}</div>}
    </div>
  );
}
