import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { gainControl, gainText } from "./gain-indicator";
import { gainAxis, peakAt, peakPath } from "./peak-gain";
import { smoothBins } from "./plot-format";
import type { PlotData, PlotSettings, Sample } from "./types";
import type { LayerDrawing } from "./WorkspaceLayers";
import "./styles/PeakGain.css";

export function GainIcon({size = 14}: {size?: number}) {
  return <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor"
      strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1 14c4 0 4-7 7-7s3 7 7 7M2 3.5h12M4 1.5l-2 2 2 2M12 1.5l2 2-2 2"/>
    </svg>;
}

export function GainButton({ active, disabled, toggle, zh }: {
  active: boolean; disabled: boolean; toggle: () => void; zh: boolean;
}) {
  const label = zh ? "拖峰调整后增益" : "Adjust post gain";
  return <button type="button" className="button compact" data-peak-tool=""
    aria-label={label} title={label + (zh ? " · 拖动直方图，Esc 退出" : " · Drag a histogram peak, Esc to exit")}
    aria-pressed={active} disabled={disabled} onClick={toggle}>
    <GainIcon />
    {zh ? "拖峰" : "Align peaks"}
  </button>;
}

export type ApplyGain = (sample: Sample, channel: number, gain: number) => void;
type Props = {
  area: { left: number; top: number; width: number; height: number };
  bounds: number[];
  settings: PlotSettings;
  sample: Sample;
  data: PlotData;
  layers?: LayerDrawing;
  smooth: boolean;
  color: string;
  zh: boolean;
  apply: ApplyGain;
};

function profiles({ layers, area, data, sample, color, settings, bounds, smooth }: Props, pixel: (u: number) => number) {
  const profile = layers?.histogram;
  const span = area.height / (profile?.factor ?? 1);
  const rows = layers ? layers.visible.map(({source, color, title}) => ({
    sample: source.sample, channel: source.plot.settings.x, data: source.data, color, title,
  })) : [{ sample, channel: settings.x, data, color, title: sample.name }];
  return rows.map(({sample: s, channel, data, color, title}, index) => {
    const offset = index * (profile?.shift ?? 0) * span;
    const top = area.height - span - offset;
    const y = (v: number) => area.height * (1 - (v - bounds[2]) / (bounds[3] - bounds[2])) - offset;
    const histogram = data.histogram!;
    const counts = profile?.profiles[index].values ?? histogram.bins.map(b => b.count);
    // Overlay values have already been filtered, but their stroke still
    // follows the layer setting (bin centers for a smoothed histogram).
    const smoothed = layers?.config.smooth ?? smooth;
    const heights = !profile && smoothed ? smoothBins(counts, counts.length) : counts;
    const locked = gainControl(s);
    return {
      ...peakPath(histogram, heights, smoothed, pixel, y),
      top, sample: s, channel, title, color, locked,
      target: JSON.stringify([s.id, channel]),
      original: s.post_gain?.[channel] ?? 1,
    };
  });
}

type Curve = ReturnType<typeof profiles>[number];
type Drag = { curve: Curve; id: number; start: number };
type Hover = { curve?: Curve; x: number; y: number; gain?: number; warning?: string };

// An independent hit surface above the gate canvas. A drag only moves an
// outline. On release the engine rebins the complete population once.
export default function PeakGain(props: Props) {
  const { area, bounds, settings, data, sample, layers, apply, zh } = props;
  const { width, height } = area;
  const axis = useMemo(() => gainAxis(settings.x_transform, bounds[0], bounds[1], width),
    [settings.x_transform, bounds[0], bounds[1], width]);
  const curves = useMemo(() => profiles(props, axis.pixel), [axis, data, layers, height, sample, settings, props.color, props.smooth]);
  const drag = useRef<Drag | undefined>(undefined);
  const [hover, setHover] = useState<Hover>();
  useLayoutEffect(() => {
    const cancel = () => { drag.current = undefined; setHover(undefined); };
    cancel();
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, [sample, data, settings, layers?.config, width, height, props.smooth]);
  const inspect = (event: PointerEvent<HTMLDivElement>): Hover => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(width, (event.clientX - box.left) / box.width * width));
    const y = (event.clientY - box.top) / box.height * height;
    const d = drag.current;
    const curve = d?.curve ?? peakAt(curves, x, y);
    if (curve === "ambiguous") return {x, y, warning: zh ? "曲线重叠，请改用错开" : "Use offset to separate peaks"};
    if (!curve) return {x, y};
    if (curve.locked) return {x, y, warning: zh ? "补偿对照不可调整" : "Compensation control"};
    const gain = axis.factor(curve.original, d?.start ?? x, x);
    if (!gain) return {x, y, warning: zh ? "请在零点同侧拖动" : "Keep on one side of zero"};
    return {curve, x, y, gain};
  };
  const cancel = (e: PointerEvent) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = undefined;
    setHover(undefined);
  };
  const target = hover?.curve;
  const ratio = hover?.gain && target ? hover.gain / target.original : 1;
  const dragging = !!drag.current;
  const locked = !!curves.length && curves.every(c => c.locked);
  return <div className="peak-gain" aria-label={zh ? "拖动峰调整后增益" : "Drag peaks to adjust post gain"}
    aria-disabled={locked}
    style={{...area, cursor: locked || hover?.warning ? "not-allowed" : dragging ? "grabbing" : target ? "grab" : "default"}}
    onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0 || e.ctrlKey || e.metaKey || drag.current) return;
      e.preventDefault();
      const info = inspect(e);
      setHover(info);
      if (!info.curve) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = {curve: info.curve, start: info.x, id: e.pointerId};
    }}
    onPointerMove={e => {
      if (e.isPrimary && (!drag.current || drag.current.id === e.pointerId)) setHover(inspect(e));
    }}
    onPointerLeave={() => { if (!drag.current) setHover(undefined); }}
    onPointerUp={e => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      const {gain, x} = inspect(e);
      cancel(e);
      if (gain && gain !== d.curve.original && Math.abs(x - d.start) >= 2)
        apply(d.curve.sample, d.curve.channel, gain);
    }}
    onLostPointerCapture={cancel} onPointerCancel={cancel}
    onContextMenu={e => {
      if (!drag.current) return;
      e.preventDefault();
      e.stopPropagation();
      drag.current = undefined;
      setHover(undefined);
    }}
    onDoubleClick={e => e.stopPropagation()}>
    {target && hover && <svg width={width} height={height} aria-hidden="true">
      {curves.filter(c => c.target === target.target).map((c, i) =>
        <polyline key={i} points={c.points.map(([px, py]) => {
          const x = ratio === 1 ? px : axis.project(px, ratio);
          return (Number.isFinite(x) ? x : px) + "," + py;
        }).join(" ")} stroke={c.color} strokeWidth={2} fill="none" />)}
      <line x1={hover.x} x2={hover.x} y1={0} y2={height} stroke={target.color} strokeDasharray="3 2"/>
    </svg>}
    {locked ? <div className="peak-readout" role="status" style={{ bottom: 4 }}>
      {zh ? "补偿对照不可调整" : "Post gain unavailable for controls"}
    </div> : hover && (hover.warning || target) &&
      <div className="peak-readout" style={hover.y < height / 2 ? {bottom: 4} : {top: 4}}>
        {hover.warning || <><span style={{borderColor:target!.color}}>{target!.title}</span>
          <b>×{gainText(hover.gain!)}</b></>}
      </div>}
  </div>;
}
