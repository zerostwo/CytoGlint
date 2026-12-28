import { useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { axisMultiplier, layoutAxisTickLabels, linearPreviewTicks } from "./axis-ticks";
import { previewPostGain } from "./bridge";
import { formatNumber } from "./display-number";
import { gainFrames, gainTrial, gainProfile } from "./gain-drag";
import type { PeakPair } from "./PeakAlignment";
import { gainText } from "./gain-indicator";
import { plotFont, textStyle, type PlotFormat, type TextStyle } from "./plot-format";
import { gainAxis } from "./peak-gain";
import type { GainPreview, GainRequest } from "./post-gain";

type Drag = { pointer: number; anchor: number; frame: number; factor?: number };
export type Trial = { data?: GainPreview; error?: boolean };

function metrics(style: TextStyle) {
  const context = document.createElement("canvas").getContext("2d")!;
  context.font = plotFont(style);
  return (text: string) => ({ width: context.measureText(text).width, height: style.size * 4 / 3 });
}

export function GainHistogram({ source, request, trial, onTrial, pointer, mark, name, disabled, format, zh, apply }: {
  source: GainPreview;
  request: GainRequest;
  trial?: Trial;
  onTrial: (trial?: Trial) => void;
  pointer?: PeakPair;
  mark: (pair?: PeakPair) => void;
  name: string;
  disabled: boolean;
  format: PlotFormat;
  zh: boolean;
  apply: (value: number) => void;
}) {
  const id = useId();
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | undefined>(undefined);
  const reads = useMemo(() => gainFrames(previewPostGain), []);
  const [width, resize] = useState(576);
  const host = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [position, open] = useState<{ x: number; y: number }>();
  const canClear = !disabled && !trial && source.gain !== 1;
  const dismiss = () => {
    open(undefined);
    host.current?.focus({ preventScroll: true });
  };
  const data = trial?.data ?? source;
  const [lo, hi] = source.domain;
  const outside = data.after.valid_count - data.adjusted.reduce((n, v) => n + v, 0);
  const maximum = Math.max(...source.reference, ...source.adjusted, ...data.adjusted, 1);
  const xStyle = textStyle(format, "xTicks"), yStyle = textStyle(format, "yTicks");
  const measure = useMemo(() => ({ x: metrics(textStyle(format,"xTicks")), y: metrics(textStyle(format,"yTicks")) }), [format]);
  const height = 194, left = Math.ceil(50 + Math.max(0, yStyle.size - 8) * 3);
  const right = Math.max(left + 1, width - 12), top = 8 + yStyle.size * .75;
  const bottom = height - 11 - xStyle.size * 1.6;
  const x = (value: number) => left + (right - left) * (value - lo) / (hi - lo);
  const y = (count: number) => bottom - (bottom - top) * count / maximum;
  const ticks = linearPreviewTicks(lo, hi, width < 450 ? 3 : 5);
  const unit = axisMultiplier(source.domain, true);
  const horizontal = layoutAxisTickLabels({
    ticks, bounds: source.domain, sourceBounds: source.domain, pixels: [left, right],
    scale: 1, extent: [left - 4, width - 2], factor: unit.factor, measure: measure.x,
  });
  const vertical = layoutAxisTickLabels({
    ticks: [...new Set([0, Math.round(maximum / 2), maximum])].map(value => ({value,position:value,major:true})),
    bounds: [0, maximum], pixels: [bottom, top], extent: [0, bottom + 12],
    scale: 1, vertical: true, maxWidth: left - 8, measure: measure.y,
  });
  const profile = gainProfile(data.adjusted, maximum, left, right, top, bottom);
  const reference = gainProfile(data.reference, maximum, left, right, top, bottom);
  const axis = gainAxis({ type: "linear" }, lo, hi, right - left);
  function pixel(e: PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    return (e.clientX - box.left) * width / box.width - left;
  }
  const clippedPixel = (e: PointerEvent<SVGSVGElement>) => Math.min(right - left, Math.max(0, pixel(e)));
  function cancel() {
    const active = drag.current;
    if (!active) return;
    drag.current = undefined;
    cancelAnimationFrame(active.frame);
    reads.cancel();
    mark(undefined);
    onTrial();
    if (svg.current?.hasPointerCapture(active.pointer)) svg.current.releasePointerCapture(active.pointer);
  }
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) resize(entry.contentRect.width);
    });
    observer.observe(svg.current!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !drag.current) return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, [source, width, disabled, reads]);
  useLayoutEffect(() => {
    const panel = menu.current;
    if (!position) return;
    if (!canClear || !panel) return open(undefined);
    const close = () => open(undefined);
    const away = (e: Event) => {
      if (!(e.target instanceof Node && panel.contains(e.target))) close();
    };
    panel.style.left = Math.max(4, Math.min(position.x, innerWidth - panel.offsetWidth - 4)) + "px";
    panel.style.top = Math.max(4, Math.min(position.y, innerHeight - panel.offsetHeight - 4)) + "px";
    panel.querySelector("button")?.focus({ preventScroll: true });
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("focusin", away, true);
    document.addEventListener("scroll", away, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("focusin", away, true);
      document.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [position, canClear]);
  const strokeX = xStyle.weight ?? format.weight, strokeY = yStyle.weight ?? format.weight;
  return (
    <div className="pg-chart" ref={host} data-dragging={!!trial || undefined}
      role="group" aria-label={name} tabIndex={canClear ? 0 : undefined}
      aria-haspopup={canClear ? "menu" : undefined}
      aria-keyshortcuts={canClear ? "Shift+F10 ContextMenu" : undefined}
      onContextMenu={e => {
        e.preventDefault();
        if (canClear) open({ x: e.clientX, y: e.clientY });
      }}
      onKeyDown={e => {
        if (e.key === "Escape" && position) {
          e.preventDefault();
          e.stopPropagation();
          dismiss();
        } else if (canClear && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) {
          e.preventDefault();
          const rect = e.currentTarget.getBoundingClientRect();
          open({ x: rect.left + 8, y: rect.top + 24 });
        }
      }}>
      <div className="pg-legend">
        <b title={name}>{name}{data.gain !== 1 && "*"}</b>
        {xStyle.visible && unit.caption && <i>{unit.caption}</i>}
        <i className="pg-gap" aria-hidden="true"/>
        {outside > 0 && <small>{zh ? "范围外 " : "Outside "}{formatNumber(outside, 0)}</small>}
        <span>{zh ? "增益前" : "Before gain"}</span>
        <strong>{zh ? "后增益" : "Post gain"} ×{gainText(data.gain)}</strong>
      </div>
      <svg ref={svg} height={height} aria-label={zh ? "拖动直方图峰调整后增益" : "Drag histogram peak to adjust post gain"}
        role="img" aria-disabled={disabled} style={{background:format.background}}
        onPointerDown={e=>{
          if (disabled || e.button !== 0 || !e.isPrimary || drag.current || !source.after.valid_count) return;
          const py = e.clientY - e.currentTarget.getBoundingClientRect().top;
          const anchor = pixel(e);
          if (!profile.hit(anchor + left, py) || !axis.factor(source.gain, anchor, anchor)) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { pointer: e.pointerId, anchor, frame: 0 };
          onTrial({});
          mark({start:axis.raw(anchor), end:axis.raw(anchor)});
        }}
        onPointerMove={e=>{
          const current = drag.current;
          if (!current || e.pointerId !== current.pointer) return;
          const position = clippedPixel(e);
          const factor = axis.factor(source.gain, current.anchor, position);
          mark({start:axis.raw(current.anchor), end:axis.raw(position)});
          if (factor && factor === current.factor) return;
          current.factor = factor;
          cancelAnimationFrame(current.frame);
          if (!factor) {
            reads.cancel();
            onTrial({error:true});
            return;
          }
          current.frame = requestAnimationFrame(() => {
            reads.move(gainTrial(request, source, factor), value => onTrial(value ? {data:value} : {error:true}));
          });
        }}
        onPointerUp={e=>{
          const current = drag.current;
          if (!current || e.pointerId !== current.pointer) return;
          const next = axis.factor(source.gain, current.anchor, clippedPixel(e));
          cancel();
          if (next && next !== source.gain) apply(next);
        }}
        onPointerCancel={cancel} onLostPointerCapture={cancel}>
        <defs><clipPath id={id}><rect x={left} y={top} width={right-left} height={bottom-top}/></clipPath></defs>
        {format.grid && <g className="pg-grid" stroke={format.gridColor}>
          {ticks.filter(t=>t.major).map(t=><path key={t.value} d={`M${x(t.value)} ${top}V${bottom}`}/>)}
          {vertical.map(t=><path key={t.tick.value} d={`M${left} ${y(t.tick.value)}H${right}`}/>)}
        </g>}
        <g clipPath={`url(#${id})`}>
          <path d={reference.path} fill="#c9dbf4" fillOpacity={.65} stroke="#587fb2"/>
          <path className="pg-adjusted" d={profile.path} fill="#009688" fillOpacity={.14} stroke="#007c75" strokeWidth={1.4}/>
          {pointer && <>
            <line x1={x(pointer.start)} x2={x(pointer.start)} y1={top} y2={bottom} stroke="#3765a2" strokeDasharray="2 2"/>
            <line x1={x(pointer.end)} x2={x(pointer.end)} y1={top} y2={bottom} stroke={trial?.error ? "#ad3718" : "#008074"} strokeDasharray="4 2"/>
          </>}
        </g>
        <path d={`M${left} ${bottom}H${right}` + (format.frame ? `M${left} ${top}H${right}` : "")} stroke={xStyle.text} strokeWidth={strokeX}/>
        <path d={`M${left} ${top}V${bottom}` + (format.frame ? `M${right} ${top}V${bottom}` : "")} stroke={yStyle.text} strokeWidth={strokeY}/>
        {xStyle.visible && <g className="pg-x" fill={xStyle.text} style={{font:plotFont(xStyle)}}>
          {ticks.map(t=><path key={t.position} d={`M${x(t.position)} ${bottom}v${t.major?4:2}`} stroke={xStyle.text} strokeWidth={strokeX}/>)}
          {horizontal.map(t=><text key={t.tick.value} x={t.pixel} y={bottom+6+xStyle.size*1.33} textAnchor="middle">{t.label}</text>)}
        </g>}
        {yStyle.visible && <g className="pg-y" fill={yStyle.text} style={{font:plotFont(yStyle)}}>
          {vertical.map(t=><g key={t.tick.value}>
            <path d={`M${left} ${y(t.tick.value)}h-4`} stroke={yStyle.text} strokeWidth={strokeY}/>
            <text textAnchor={t.rotated?"middle":"end"} dominantBaseline="central"
              transform={`translate(${left-(t.rotated?yStyle.size+5:7)},${t.pixel}) rotate(${t.rotated?-90:0})`}>{t.label}</text>
          </g>)}
        </g>}
      </svg>
      {canClear && position && <div className="pg-menu" role="menu" aria-label={name} ref={menu}>
        <button type="button" role="menuitem" onClick={() => { dismiss(); apply(1); }}>
          {zh ? "清除后增益" : "Clear post gain"}
          <span title={name}>{name} ×{gainText(source.gain)}</span>
        </button>
      </div>}
    </div>
  );
}
