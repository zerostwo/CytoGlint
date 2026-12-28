import { fitPlotTitle } from "./analysis-options";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChartNoAxesCombined, ChevronDown, RotateCcw, Settings2, Table2, X } from "lucide-react";
import type { FitInput } from "./fit-record";
import FitTilePeaks, { type FitArea } from "./FitTilePeaks";
import type { Sample } from "./types";
import { useI18n } from "./i18n";
import { curves, isLog, tailRegions } from "./fit-panel";
import { fitLabel, hasFit, type FitView } from "./fit-views";
import { displayOptions } from "./FitSettings";
import { fitModel, reportCells } from "./fit-report";
import { fitAxis, fitHeight, fitHistogram, fitText, lineHeight } from "./fit-appearance";
import { plotFont, textStyle, type PlotFormat } from "./plot-format";
import { formatNumber } from "./display-number";
import { postGainFactor } from "./gain-indicator";
import { useDisplayChannels } from "./AliasContext";
import { channelTitle } from "./PlotAxes";
import { fitAxisTitle, fitDescription } from "./fit-caption";
import { axisCaptionText } from "./axis-ticks";
import { paintLayer } from "./plot-paint";
import "./styles/FitView.css";

export function FitGlyph({ cycle }: { cycle: boolean }) {
  return (
    <svg width="15" height="15" aria-hidden="true" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M1 1v15h16" />
      <path d={cycle ? "M2 14C5 14 4 3 6 3s1 10 4 10 2-6 4-6 1 7 3 7" :
        "M2 14Q4 5 6 14Q8 1 10 14Q13-8 16 14"} />
    </svg>
  );
}

function inlineMetric(m: ReturnType<typeof reportCells>[number]) {
  if (!m.label.endsWith(" %")) return m.label + " " + m.value;
  const label = m.label.slice(0, -2);
  return label + " " + (m.raw == null ? m.value : m.value.replace(/([0-9])([^0-9]*)$/, "$1%$2"));
}

// Keep the compact chart summary printable. The full values are an on-screen
// disclosure, outside both paint layers, with the same metrics as the editor.
const disclosureWidth = 17;
function FitReadout({ view, gain, title, channel, population, zh, line }: {
  view: FitView; gain?: number; title: string; channel: string; population: string; zh: boolean; line: number;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const id = useId();
  const label = zh ? "查看全部拟合指标" : "View all fit metrics";
  const result = view.record.result!;
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    const node = panel.current, button = trigger.current;
    if (!open || !node || !button) return;
    const position = () => {
      const box = button.getBoundingClientRect();
      const chart = button.parentElement!.getBoundingClientRect();
      const w = node.offsetWidth;
      // In a narrow worksheet stay inside the chart when possible so the
      // title, population selector, both summary rows and tools remain usable.
      const edge = Math.min(box.top, chart.bottom - 2 * line) - 4;
      const above = edge - Math.max(4, chart.top);
      const below = window.innerHeight - box.bottom - 8;
      const right = chart.right + w + 8 <= window.innerWidth;
      const left = chart.left - w >= 8;
      const beside = right || left;
      const overChart = above >= 126 || above >= below;
      const room = beside ? window.innerHeight - 8 : overChart ? Math.max(above, Math.min(126, edge - 4)) : below;
      node.style.maxHeight = Math.max(0, Math.min(room, 428)) + "px";
      const x = right ? chart.right + 4 : left ? chart.left - w - 4 : box.right - w;
      const y = beside ? chart.top : overChart ? edge - node.offsetHeight : box.bottom + 4;
      node.style.left = Math.max(4, Math.min(x, window.innerWidth - w - 4)) + "px";
      node.style.top = Math.max(4, Math.min(y, window.innerHeight - node.offsetHeight - 4)) + "px";
    };
    const leave = (event: Event) => {
      if (event.target instanceof Node && (node.contains(event.target) || button.contains(event.target))) return;
      setOpen(false);
    };
    const resize = new ResizeObserver(position);
    resize.observe(button.parentElement!);
    position();
    body.current?.focus({ preventScroll: true });
    window.addEventListener("resize", position);
    document.addEventListener("pointerdown", leave, true);
    document.addEventListener("focusin", leave, true);
    document.addEventListener("scroll", leave, true);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", position);
      document.removeEventListener("pointerdown", leave, true);
      document.removeEventListener("focusin", leave, true);
      document.removeEventListener("scroll", leave, true);
    };
  }, [open, line]);

  return <>
    <button type="button" ref={trigger} className="fit-expand" title={label} aria-label={label}
      aria-expanded={open} aria-controls={open ? id : undefined}
      style={{ width: disclosureWidth }}
      onKeyDown={e => { if (open && e.key === "Escape") { e.stopPropagation(); close(); } }}
      onClick={e => { e.stopPropagation(); setOpen(v => !v); }}>
      <ChevronDown size={13} aria-hidden/>
    </button>
    {open && createPortal(
      <div ref={panel} className="fit-readout" id={id} role="region" aria-label={title}
        onClick={e => e.stopPropagation()} onContextMenu={e => e.stopPropagation()}
        onKeyDown={e => {
          e.stopPropagation();
          if (e.key === "Escape" || (e.key === "Tab" &&
              (e.shiftKey ? e.target !== body.current : e.target === body.current))) {
            e.preventDefault(); close();
          }
        }}>
        <header><strong title={title}>{title}</strong>
          <button type="button" aria-label={zh ? "关闭" : "Close"} onClick={close}><X size={14} aria-hidden/></button>
        </header>
        <div className="fit-readout-source" title={channel + " · " + population}>{channel} · {population}</div>
        <div ref={body} className="fit-readout-body" tabIndex={0}>
          <table aria-label={zh ? "拟合结果" : "Fitting results"}><tbody>
            {reportCells(result, zh, gain).map(cell =>
              <tr key={cell.key} data-metric={cell.key}>
                <th scope="row" title={cell.hint}>{cell.label}</th>
                <td title={cell.raw == null ? undefined : String(cell.raw)}>{cell.value}</td>
              </tr>
            )}
          </tbody></table>
        </div>
      </div>, trigger.current?.closest(".ff-studio") ?? document.body
    )}
  </>;
}

type CanvasProps = { view: FitView; sample: Sample; format: PlotFormat; width?: number; titleText?: string;
  edit?: (input: FitInput) => void; disabled?: boolean;
};
export function FitCanvas({ view, sample, format, width, titleText, edit, disabled }: CanvasProps) {
  const [area, setArea] = useState<FitArea>();
  const interactive = !!edit && !width;
  const zh = useI18n().locale === "zh-CN";
  const host = useRef<HTMLDivElement>(null);
  const { record, display } = view;
  const { input, result } = record;
  const channel = useDisplayChannels(sample)[input.channel];
  const gain = postGainFactor(sample, input.channel);
  const name = channel ? channelTitle(channel,gain) : record.channel;
  const title = fitLabel(input, zh) + " · " + fitModel(view, zh);
  const population = input.gate_id ? record.population : zh ? "全部事件" : "All events";
  const ready = hasFit(view);
  useLayoutEffect(() => {
    const el = host.current;
    if (!ready || !el || !result) return;
    const [data, axes] = el.querySelectorAll("canvas");
    const log = isLog(input);
    const series = curves(result, display, zh).filter(c => c.id === "total" ? display.sum : display.components);
    const { min, max, counts } = result;
    const tails = display.components ? tailRegions(result) : [];
    const maxCount = fitHeight(counts,series);
    const metrics = reportCells(result, zh, gain);
    const phases = metrics.slice(0, 3);
    const extra = input.kind === "proliferation"
      ? metrics.filter(m => ["generations", "ratio", "rms"].includes(m.key))
      : metrics.filter(m => ["freq_sub_g1", "freq_super_g2", "freq_sync_s"].includes(m.key));
    const observation = fitHistogram(format, display);
    const {xTicks, yTicks, xLabel, yLabel} = fitText(format);
    const paint = () => {
      const w = width ?? el.clientWidth, h = width ?? el.clientHeight;
      if (!w || !h) return;
      const size = { width: w, height: h };
      const line = Math.max(13, lineHeight(format));
      const showExtra = display.stats && extra.length > 0 && h >= 10 * line && w >= 200;
      const heading = textStyle(format, "title");
      // Keep the fitted area usable in small tiles with large custom fonts.
      const xTickH = xTicks.visible ? lineHeight(xTicks) : 0;
      const xLabelH = xLabel.visible ? lineHeight(xLabel) : 0;
      const extraRows = showExtra ? 2 : display.stats ? 1 : 0;
      const headroom = h - (1 + extraRows) * line - xTickH - xLabelH - 14;
      const captionHeight = titleText && heading.visible && headroom >= 32 + lineHeight(heading)
        ? lineHeight(heading) : 0;
      const yLabelW = yLabel.visible ? lineHeight(yLabel) : 0;
      const left = Math.min(w * .39, yLabelW + (yTicks.visible ? Math.max(38, 6 * yTicks.size) : 8));
      const right = w - 12, top = 6 + line + captionHeight;
      const bottom = Math.max(top + 20, h - extraRows * line - xTickH - xLabelH - 8);
      const span = right - left, height = bottom - top;
      if (span < 24 || height < 20) { setArea(undefined); return; }
      const dx = span / counts.length;
      if (interactive) setArea(last => last && last.left === left && last.top === top &&
        last.span === span && last.height === height && last.maxCount === maxCount ? last :
        { left, top, span, height, maxCount });
      const y = (v:number) => bottom - height * v / maxCount;
      const measure = data.getContext("2d");
      if (!measure) return;
      const widthOf = (s: Parameters<typeof plotFont>[0], label: string) => {
        measure.font = plotFont(s);
        return measure.measureText(label).width;
      };
      const horizontal = fitAxis(format,false,[min,max],[left,right],[Math.max(0,left-20),w-1],log,widthOf);
      const vertical = fitAxis(format,true,[0,maxCount],[bottom,top],[top-4,bottom+4],log,widthOf,left-yLabelW-8);
      const xTitle = fitAxisTitle(name, log, zh, horizontal.caption, span, label => widthOf(xLabel, label));
      const events = zh ? "事件数" : "Events";
      const description = fitDescription(xLabel.visible ? xTitle.full : "", yLabel.visible ? events : "");
      const total = "n=" + formatNumber(result.selected_events, 0);
      const header = title + " · " + population + " · " + total;
      const fitsHeader = (text: string) => widthOf(format, text) <= w - 12;
      const summary = fitsHeader(header) ? header : fitsHeader(title + " · … · " + total)
        ? title + " · … · " + total : axisCaptionText(title, total, w - 12, text => widthOf(format, text));
      // Preserve every digit in a crowded cell. Reduce the point size only
      // when necessary, equally in both directions, never stretch glyphs.
      const draw = (ctx: CanvasRenderingContext2D, text: string, x: number, y: number, room: number, style: Parameters<typeof plotFont>[0] = format) => {
        const length = widthOf(style, text);
        ctx.font = plotFont(length > room ? { ...style, size: style.size * room / length } : style);
        ctx.fillText(text, x, y);
      };
      paintLayer(data, size, ctx => {
        ctx.fillStyle = format.background;
        ctx.fillRect(0, 0, w, h);
        if (format.grid) {
          ctx.strokeStyle = format.gridColor;
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (const {pixel, major} of horizontal.marks) if (major) {
            ctx.moveTo(pixel,top);ctx.lineTo(pixel,bottom);
          }
          for (const {pixel, major} of vertical.marks) if (major) {
            ctx.moveTo(left,pixel);ctx.lineTo(right,pixel);
          }
          ctx.stroke();
        }
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.lineWidth = format.weight;
        ctx.fillStyle = observation.color;
        const bins = () => {
          ctx.beginPath();
          ctx.moveTo(left,bottom);
          counts.forEach((v,i) => {ctx.lineTo(left+dx*i,y(v));ctx.lineTo(left+dx*(i+1),y(v));});
          ctx.lineTo(right,bottom);
        };
        bins();
        if (observation.opacity) {
          ctx.globalAlpha = observation.opacity;
          ctx.fill();
          ctx.globalAlpha = 1;
        }
        ctx.strokeStyle = observation.color;
        ctx.stroke();
        for (const tail of tails) {
          const x = (v: number) => left + (v - min) / (max - min) * span;
          const start = x(tail.start), extent = x(tail.end) - start;
          ctx.save();
          ctx.fillStyle = ctx.strokeStyle = tail.color;
          ctx.globalAlpha = .06;
          ctx.fillRect(start, top, extent, height);
          ctx.globalAlpha = 1;
          ctx.lineCap = "round";
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(x(tail.edge), top);
          ctx.lineTo(x(tail.edge), bottom);
          ctx.stroke();
          ctx.font = plotFont(format);
          if (ctx.measureText(tail.label).width + 4 <= extent && height > 3 * line)
            ctx.fillText(tail.label, start + extent / 2, top + line * .7);
          ctx.restore();
        }
        for (const c of series) {
          ctx.beginPath();
          c.values.forEach((v,i) => {
            const x = left+dx*(i+.5);
            if (i) ctx.lineTo(x,y(v)); else ctx.moveTo(x,y(v));
          });
          // Vector replay emits the dash pattern for round-capped strokes.
          ctx.lineCap = c.id === "sync_s" ? "round" : "butt";
          ctx.setLineDash(c.id === "sync_s" ? [5, 3] : []);
          ctx.lineWidth = c.id === "total" ? 2 : 1.5;
          ctx.strokeStyle = c.color;ctx.globalAlpha = 1;ctx.stroke();
          if (display.fill && c.id !== "total" && c.id !== "sync_s") {
            ctx.lineTo(right-dx/2,bottom);ctx.lineTo(left+dx/2,bottom);
            ctx.closePath();ctx.globalAlpha = .28;ctx.fillStyle = c.color;ctx.fill();
          }
        }
      }, description);
      paintLayer(axes, size, (ctx, _printing, report) => {
        ctx.textAlign = "center";ctx.textBaseline = "middle";
        ctx.strokeStyle = xTicks.text;ctx.lineWidth = horizontal.weight;
        ctx.beginPath();ctx.moveTo(left,bottom);ctx.lineTo(right,bottom);
        if (format.frame) {ctx.moveTo(left,top);ctx.lineTo(right,top);}
        for (const {pixel,major} of horizontal.marks) {
          ctx.moveTo(pixel,bottom);ctx.lineTo(pixel,bottom+(major ? 4 : 2));
        }
        ctx.stroke();
        ctx.font = plotFont(xTicks);ctx.fillStyle = xTicks.text;
        for (const {pixel,label} of horizontal.labels) ctx.fillText(label,pixel,bottom+5+xTickH*.5);
        ctx.strokeStyle = yTicks.text;ctx.lineWidth = vertical.weight;
        ctx.beginPath();ctx.moveTo(left,bottom);ctx.lineTo(left,top);
        if (format.frame) {ctx.moveTo(right,top);ctx.lineTo(right,bottom);}
        for (const {pixel,major} of vertical.marks) {
          ctx.moveTo(left,pixel);ctx.lineTo(left-(major ? 4 : 2),pixel);
        }
        ctx.stroke();
        ctx.font = plotFont(yTicks);ctx.fillStyle = yTicks.text;
        ctx.textAlign = "right";
        for (const {pixel,label,rotated} of vertical.labels) {
          if (!rotated) ctx.fillText(label,left-6,pixel);
          else {
            ctx.save();
            ctx.translate(left-7-lineHeight(yTicks)/2,pixel);
            ctx.rotate(-Math.PI/2);ctx.textAlign = "center";ctx.fillText(label,0,0);
            ctx.restore();
          }
        }
        if (yLabel.visible) {
          ctx.save();ctx.translate(yLabelW*.5,(top+bottom)/2);ctx.rotate(-Math.PI/2);
          ctx.font = plotFont(yLabel);ctx.fillStyle = yLabel.text;ctx.textAlign = "center";
          draw(ctx, events, 0, 0, height, yLabel);
          ctx.restore();
        }
        ctx.font = plotFont(format);ctx.fillStyle = format.text;
        ctx.textAlign = "center";ctx.textBaseline = "middle";
        draw(ctx, summary, w/2, line*.55, w-12);
        if (!report && titleText && captionHeight) {
          ctx.font = plotFont(heading);
          ctx.fillStyle = heading.text;
          ctx.fillText(fitPlotTitle(titleText, w-12, label => widthOf(heading, label)), w/2, line+captionHeight*.55);
        }
        if (xLabel.visible) {
          ctx.fillStyle = xLabel.text;ctx.font = plotFont(xLabel);
          draw(ctx, xTitle.label, (left+right)/2, bottom+5+xTickH+xLabelH*.5, span, xLabel);
        }
        if (display.stats) {
          ctx.font = plotFont(format);
          const summaryWidth = w - 4 - (interactive ? disclosureWidth : 0);
          const step = summaryWidth / 3;
          phases.forEach((m,i) => {
            const component = input.kind === "proliferation" ? "total" : ["g1","s","g2"][i];
            ctx.fillStyle = series.find(c => c.id===component)?.color ?? format.text;
            draw(ctx, inlineMetric(m),2+step*(i+.5),h-line*(showExtra ? 1.5 : .5),step-4);
          });
          if (showExtra) {
            const cellWidth = summaryWidth / extra.length;
            extra.forEach((m,i) => {
              const id = m.key.startsWith("freq_") ? m.key.slice(5) : "";
              ctx.fillStyle = tails.find(t => t.id === id)?.color ?? series.find(c => c.id === id)?.color ?? format.text;
              const text = m.key === "generations" ? (zh ? "峰数 " : "Peaks ") + m.value
                : m.key === "rms" ? "RMS " + m.value : inlineMetric(m);
              draw(ctx, text,2+cellWidth*(i+.5),h-line*.5,cellWidth-4);
            });
          }
        }
      });
    };
    paint();
    if (width) return;
    const resize = new ResizeObserver(paint);
    resize.observe(el);
    return () => resize.disconnect();
  }, [ready, result, input, display, view, zh, gain, name, population, title, titleText, width, format, interactive]);
  if (!ready) return <div className="fit-view-missing" role="status">
    {zh ? "拟合不可用，请重新拟合" : "Fit unavailable. Refit to update."}
  </div>;
  return (
    <div className="plot-frame fit-view-frame" ref={host} style={width ? {width,height:width} : undefined}>
      <canvas role="img" aria-label={title+" · "+name+" · "+population}/>
      <canvas aria-hidden="true"/>
      {interactive && display.stats && !disabled && <FitReadout key={"metrics-" + view.link} view={view}
        gain={gain} title={title} channel={name} population={population} zh={zh} line={Math.max(13, lineHeight(format))} />}
      {interactive && area && <FitTilePeaks key={view.link} view={view} area={area} edit={edit} zh={zh} disabled={!!disabled} />}
    </div>
  );
}

export function FitSummary({ view, sample }: Pick<CanvasProps, "view" | "sample">) {
  const zh = useI18n().locale === "zh-CN";
  const { result, input } = view.record;
  const channel=useDisplayChannels(sample)[input.channel];
  if (!hasFit(view) || !result) return null;
  const cells = reportCells(result, zh, postGainFactor(sample, input.channel));
  return <>
    <h3>{fitLabel(input,zh)} · {fitModel(view,zh)} · {channel?channelTitle(channel,postGainFactor(sample,input.channel)):view.record.channel}</h3>
    <table className="report-statistics fit-view-summary"><tbody>
      {Array.from({length:Math.ceil(cells.length/3)},(_,i)=><tr key={i}>
        {cells.slice(i*3,i*3+3).map(c=><td title={c.hint} key={c.key}>{inlineMetric(c)}</td>)}
      </tr>)}
    </tbody></table>
  </>;
}

export function FitCommands({view,sample,edit,restore,results,toggle,disabled,menu,compact}:{
  compact?:boolean;
  view:FitView;sample:Sample;edit:()=>void;restore:()=>void;results:()=>void;toggle:()=>void;disabled?:boolean;menu?:boolean;
}){
  const zh=useI18n().locale==="zh-CN";
  const label=fitLabel(view.record.input,zh);
  const statsLabel=displayOptions(zh).stats;
  const channel=useDisplayChannels(sample)[view.record.input.channel];
  if(compact) {
    const editTitle=zh?label+"设置…":label+" settings…";
    const resultTitle=zh?"拟合结果…":"Fit results…";
    const restoreTitle=zh?"还原原图":"Restore original";
    return <>
      <button title={editTitle} aria-label={editTitle} disabled={disabled} data-fit-action="edit" onClick={edit}><Settings2/></button>
      <button title={resultTitle} aria-label={resultTitle} disabled={disabled} data-fit-action="results" onClick={results}><ChartNoAxesCombined/></button>
      <button title={statsLabel} aria-label={statsLabel} disabled={disabled||!hasFit(view)} data-fit-action="stats" aria-pressed={view.display.stats} onClick={toggle}><Table2/></button>
      <button title={restoreTitle} aria-label={restoreTitle} disabled={disabled} data-fit-action="restore" onClick={restore}><RotateCcw/></button>
    </>;
  }
  return <div className="fit-view-tools">
    {!menu&&<><strong>{label}</strong><span>{channel?channelTitle(channel,postGainFactor(sample,view.record.input.channel)):view.record.channel} · {view.record.input.gate_id?view.record.population:zh?"全部事件":"All events"}</span></>}
    <button className="button compact" data-fit-action="edit" disabled={disabled} onClick={edit}>
      {menu?(zh?label+"设置…":label+" settings…"):(zh?"拟合设置…":"Fit settings…")}
    </button>
    <button className="button compact" data-fit-action="results" disabled={disabled} onClick={results}>{zh?"拟合结果…":"Fit results…"}</button>
    <button className="button compact" data-fit-action="stats" disabled={disabled||!hasFit(view)} onClick={toggle}
      aria-label={statsLabel} title={statsLabel}
      aria-pressed={view.display.stats}>{menu ? statsLabel : zh?"显示结果":"Show results"}</button>
    <button className="button compact" data-fit-action="restore" disabled={disabled} onClick={restore}>{zh?"还原原图":"Restore original"}</button>
  </div>;
}
