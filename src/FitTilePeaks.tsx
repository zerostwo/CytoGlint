import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { formatNumber } from "./display-number";
import { movedInput, peakLocked } from "./fit-edits";
import { movePeak, peakTools, type Handle, type Peak, type PeakID } from "./fit-panel";
import type { FitInput } from "./fit-record";
import type { FitView } from "./fit-views";

export type FitArea = { left: number; top: number; span: number; height: number; maxCount: number };
type Drag = { pointer: number; x: number; handle: Handle; peak: Peak; next: Peak; view: FitView; area: FitArea };

// These controls are a DOM overlay. No guide, hit target or draft value
// is painted into the two canvases used for clipboard, reports and files.
export default function FitTilePeaks({ view, area, edit, zh, disabled }: {
  view: FitView; area: FitArea; edit: (input: FitInput) => void; zh: boolean; disabled: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [chosen, choose] = useState<PeakID>();
  const [drag, show] = useState<Drag>();
  const active = useRef<Drag | undefined>(undefined);
  const cancel = () => { active.current = undefined; show(undefined); };
  useLayoutEffect(() => {
    const stop = () => { cancel(); choose(undefined); };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || (!active.current && !chosen)) return;
      e.preventDefault();
      e.stopPropagation();
      if (active.current) cancel();
      else choose(undefined);
    };
    const away = (e: globalThis.PointerEvent) => {
      if (e.target instanceof Node && !host.current?.contains(e.target)) stop();
    };
    window.addEventListener("blur", stop);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("pointerdown", away, true);
    return () => {
      window.removeEventListener("blur", stop);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("pointerdown", away, true);
    };
  }, [chosen]);
  useLayoutEffect(() => { cancel(); }, [area, disabled, view]);

  const input = view.record.input, result = view.record.result!;
  const { min, max, counts } = result;
  const scale = area.span / (max - min);
  const peaks = peakTools(input, result).filter(p => p.mean > min && p.mean < max && p.sd > 0);
  const x = (value: number) => (value - min) * scale;
  const source = peaks.find(p => p.id === chosen);
  const current = drag?.next ?? source;
  const label = (p: Peak) => p.id === "parent" ? (zh ? "亲代" : "Parent") : p.id.toUpperCase();
  const width = (p: Peak) => p.id === "parent" ? p.sd : 100 * p.sd / p.mean;
  const widthLabel = (p: Peak) => p.id === "parent" ? "SD" : "CV";
  const meanLabel = (p: Peak) => p.id === "parent" ? "log₁₀" : zh ? "均值" : "Mean";
  const peakY = (p: Peak) => {
    const bin = Math.min(counts.length - 1, Math.floor(x(p.mean) / area.span * counts.length));
    const height = Math.max(0, counts[bin]);
    return Math.min(area.height - 20, Math.max(8, area.height * (1 - height / area.maxCount)));
  };
  const submit = (peak: Peak, handle: Handle, dx: number) => {
    const next = movedInput(view, peaks, peak, handle, dx);
    if (next && !disabled) edit(next);
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    const start = active.current;
    if (!start || start.pointer !== event.pointerId || disabled) return;
    if (start.view !== view || start.area !== area) return cancel();
    const dx = event.clientX - start.x;
    if (event.type === "pointerup") {
      cancel();
      const original = peaks.find(p => p.id === start.peak.id);
      if (original && Math.abs(dx) >= 1) submit(original, start.handle, dx / scale);
    } else {
      show({ ...start, next: movePeak(start.peak, start.handle, dx / scale, peaks, result) });
    }
  };
  const summary = current && [label(current), meanLabel(current), formatNumber(current.mean, 3),
    "·", widthLabel(current), formatNumber(width(current), 3) + (current.id === "parent" ? "" : "%")].join(" ");
  return <div ref={host} className="fit-tile-peaks" data-fit-tools=""
    style={{ left: area.left, top: area.top, width: area.span, height: area.height }}
    onPointerMove={move} onPointerUp={move} onPointerCancel={cancel} onLostPointerCapture={cancel}>
    {peaks.map(p => {
      const name = label(p);
      return <button key={p.id} type="button" className="fit-tile-peak"
        data-fit-peak={p.id} aria-pressed={chosen === p.id} disabled={disabled}
        title={name + (zh ? " · 调整峰位与峰宽" : " · Adjust peak position and width")}
        aria-label={name + (zh ? " 调整峰" : " Adjust peak")}
        style={{ left: x(p.mean), top: 0, width: Math.max(15, Math.min(38, 2 * x(min + p.sd))), height: area.height }}
        onClick={() => choose(p.id)}
      />;
    })}
    {source && current && <>
      <span className="fit-peak-guide" style={{left:x(current.mean)}} />
      <span className="fit-width-guide" style={{
        left:Math.max(0, x(current.mean - current.sd)),
        width:Math.min(area.span, x(current.mean + current.sd)) - Math.max(0, x(current.mean - current.sd))
      }} />
      {(["mean","left","right"] as const).map(handle => {
        const centre = handle === "mean", left = handle === "left";
        const blocked = centre && peakLocked(input, source);
        const name = label(current) + " " + (centre ? meanLabel(current) :
          widthLabel(current) + (left ? (zh ? " 左" : " left") : (zh ? " 右" : " right")));
        const val = centre ? current.mean : width(current);
        const px = x(current.mean) + (centre ? 0 : (left ? -1 : 1) * Math.max(8, current.sd * scale));
        return <button key={handle} type="button" className="fit-peak-handle"
          data-fit-handle={handle} role="slider" aria-label={name}
          aria-valuenow={val} aria-valuetext={formatNumber(val, 4)}
          aria-valuemin={centre ? source.lower ?? min : 0}
          aria-valuemax={centre ? source.upper ?? max : current.id === "parent" ? max - min : 100 * (max-min) / current.mean}
          disabled={disabled || blocked}
          title={blocked ? (zh ? "请先解除比值或另一均值约束" : "Release ratio or other fixed mean first") : summary}
          style={{left: Math.min(area.span, Math.max(0, px)), top: centre ? peakY(source) : area.height - 7}}
          onClick={e => e.stopPropagation()}
          onPointerDown={e => {
            if (!e.isPrimary || e.button !== 0 || active.current || disabled || blocked) return;
            e.preventDefault();
            e.currentTarget.focus({ preventScroll:true });
            e.currentTarget.setPointerCapture(e.pointerId);
            active.current = { pointer: e.pointerId, x: e.clientX, handle, peak: source, next: source, view, area };
            show(active.current);
          }}
          onKeyDown={e => {
            if (active.current || e.altKey || e.ctrlKey || e.metaKey ||
                !["ArrowLeft","ArrowRight","ArrowDown","ArrowUp"].includes(e.key)) return;
            e.preventDefault();
            e.stopPropagation();
            const sign = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 :
              (e.key === "ArrowUp" ? 1 : -1) * (left ? -1 : 1);
            submit(source, handle, sign * (max - min) / counts.length / (e.shiftKey ? 1 : 8));
          }} />;
      })}
      {drag && <span className="fit-peak-readout" role="status">{summary}</span>}
    </>}
  </div>;
}
