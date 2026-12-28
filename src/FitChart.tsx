import { useEffect, useRef, useState, type RefObject } from "react";
import { fitMetricDigits } from "./batch-fit-metrics";
import { peakLocked } from "./fit-edits";
import { fitAxis, fitHeight, fitHistogram, fitText, lineHeight } from "./fit-appearance";
import { fitAxisTitle, fitDescription } from "./fit-caption";
import { plotFont, readFormat, type PlotFormat, type TextStyle } from "./plot-format";
import { formatNumber } from "./display-number";
import type { FitInput, FitResult } from "./fit-record";
import {
  applyMove,
  isLog,
  movePeak,
  peakTools,
  reviewable,
  setConstraint,
  tailRegions,
  type Curve,
  type Display,
  type Handle,
  type Peak,
  type PeakID,
} from "./fit-panel";
import { useI18n } from "./i18n";

type Drag = { pointer: number; x: number; handle: Handle; source: Peak; next: Peak };
const W = 688,
  H = 332,
  R = W - 18;

function font(style: TextStyle) {
  return {
    fontSize: style.size + "pt",
    fontFamily: style.font + ", sans-serif",
    fontWeight: style.bold ? "bold" : "normal",
    fontStyle: style.italic ? "italic" : "normal",
    fill: style.text,
  };
}
type Props = {
  format?: PlotFormat;
  svg: RefObject<SVGSVGElement | null>;
  input: FitInput;
  result: FitResult;
  display: Display;
  series: Curve[];
  channel: string;
  status: string;
  disabled: boolean;
  pending?: boolean;
  onEdit: (input: FitInput) => void;
};

export default function FitChart({
  format = readFormat(),
  svg,
  input,
  result,
  display,
  series,
  channel,
  status,
  disabled,
  pending,
  onEdit,
}: Props) {
  const { locale, t } = useI18n(),
    zh = locale === "zh-CN";
  const [selected, select] = useState<PeakID | null>(null),
    [drag, setDrag] = useState<Drag | null>(null);
  const active = useRef<Drag | null>(null);
  const log = isLog(input),
    { min, max, counts } = result;
  const {xLabel, yLabel, xTicks, yTicks} = fitText(format);
  const L = yTicks.visible ? Math.min(140, Math.max(52, yTicks.size * 7.5)) : 18;
  const T = 26 + Math.max(17, lineHeight(format), yLabel.visible ? lineHeight(yLabel) : 0);
  const B = H - 12 - (xLabel.visible ? lineHeight(xLabel) : 0) - (xTicks.visible ? lineHeight(xTicks) : 0);
  const xmax = (value: number) => L + ((R - L) * (value - min)) / (max - min);
  const n = counts.length,
    bin = (R - L) / n;
  const shown = series.filter((s) => (s.id === "total" ? display.sum : display.components));
  const height = fitHeight(counts, shown);
  const y = (count: number) => B - ((B - T) * Math.max(0, count)) / height;
  const observation = fitHistogram(format, display);
  const peaks = peakTools(input, result).filter((p) => p.mean > min && p.mean < max);
  // Measure with the same pt font that will be written into the standalone SVG.
  const ctx = useRef<CanvasRenderingContext2D | null>(null);
  const measure = (s: TextStyle, label: string) => {
    const m = ctx.current ??= document.createElement("canvas").getContext("2d");
    if (!m) return label.length * s.size;
    m.font = plotFont(s);
    return m.measureText(label).width;
  };
  const horizontal = fitAxis(format, false, [min, max], [L,R], [L - 18, W - 2], log, measure);
  const vertical = fitAxis(format, true, [0, height], [B,T], [T-3, B+4], log, measure, L-10);
  const xTitle = fitAxisTitle(channel, log, zh, horizontal.caption, R-L, label => measure(xLabel, label));
  const description = fitDescription(xLabel.visible ? xTitle.full : "", yLabel.visible ? (zh ? "事件数" : "Events") : "");
  const statusWidth = W - 30 - (yLabel.visible ? measure(yLabel, zh ? "事件数" : "Events") : 0);
  const statusLength = measure({...format,visible:true}, status);
  const plotPoint = (event: React.PointerEvent<SVGElement>) => {
    const matrix = svg.current?.getScreenCTM();
    return matrix ? new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()).x : L;
  };
  const cancel = () => {
    active.current = null;
    setDrag(null);
  };
  useEffect(() => {
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, []);
  const moved = (event: React.PointerEvent<SVGElement>) => {
    const state = active.current;
    if (!state || state.pointer !== event.pointerId) return;
    const dx = plotPoint(event) - state.x;
    const next = movePeak(state.source, state.handle, (dx * (max - min)) / (R - L), peaks, result);
    const now = { ...state, next };
    if (event.type === "pointerup") {
      cancel();
      if (!disabled && Math.abs(dx) >= 0.5 && (state.source.mean !== next.mean || state.source.sd !== next.sd))
        onEdit(applyMove(input, next, state.handle));
    } else {
      active.current = now;
      setDrag(now);
    }
  };
  const chosenPeak = peaks.find(p => p.id === selected);
  const focusPeak = (id: PeakID) => {
    svg.current?.querySelector<SVGTextElement>('[data-peak="' + id + '"] text[role=button]')?.focus({ preventScroll: true });
  };
  const resetPeak = (peak: Peak) => {
    if (disabled || active.current) return;
    focusPeak(peak.id);
    // Keep the other peak, fixed ratio, bounds, model and display settings intact.
    onEdit(setConstraint(setConstraint(input, peak.key), peak.width));
  };
  const activePeak = drag?.next ?? chosenPeak;
  const peakName = activePeak?.id === "parent" ? (zh ? "亲代" : "Parent") : activePeak?.id.toUpperCase();
  const resetLabel = zh
    ? "恢复" + peakName + "峰的自动均值和峰宽"
    : "Restore automatic mean and width for " + peakName;
  const tails = display.components && !pending && !drag ? tailRegions(result) : [];
  const step = counts.map((count, i) => "H" + (L + i * bin) + "V" + y(count) + "h" + bin).join("");
  return (
    <div className="fit-chart">
      <svg
        ref={svg}
        width={W}
        height={H}
        viewBox={"0 0 " + W + " " + H}
        role="group"
        data-adjusting={drag ? "true" : undefined}
        aria-label={t("analysis.chart")}
        {...font({...format, visible: true})}
        onPointerMove={moved}
        onPointerUp={moved}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onKeyDown={(e) => {
          if (e.key === "Escape" && (drag || selected)) {
            e.stopPropagation();
            e.preventDefault();
            if (drag) cancel();
            else if (selected) {
              focusPeak(selected);
              select(null);
            }
          }
        }}
      >
        {description && <desc>{description}</desc>}
        <rect width={W} height={H} fill={format.background} />
        {yLabel.visible && <text data-fit-label="y" x="8" y={T-24} {...font(yLabel)}>
          {zh ? "事件数" : "Events"}
        </text>}
        <text
          x={W - 8} y={T - 24} textAnchor="end"
          fontSize={statusLength > statusWidth ? format.size * statusWidth / statusLength + "pt" : undefined}
          fill={result.kind !== "histogram" && result.status !== "ok" ? "#973e0d" : format.text}
        >
          {status}
        </text>
        {format.grid && <g data-fit-grid="" stroke={format.gridColor} fill="none">
          {horizontal.marks.filter(m => m.major).map(({pixel}, i) =>
            <path key={"x"+i} d={"M"+pixel+" "+T+"V"+B} />)}
          {vertical.marks.filter(m => m.major).map(({pixel}, i) =>
            <path key={"y"+i} d={"M"+L+" "+pixel+"H"+R} />)}
        </g>}
        <g data-fit-axis="x" stroke={xTicks.text} strokeWidth={horizontal.weight} fill="none">
          <path d={"M"+L+" "+B+"H"+R+(format.frame ? "M"+L+" "+T+"H"+R : "")}/>
          {horizontal.marks.map(({pixel, major}, i) => (
            <path key={i} d={"M" + pixel + " " + B + "v" + (major ? 4 : 2)} />
          ))}
        </g>
        <g data-fit-axis="y" stroke={yTicks.text} strokeWidth={vertical.weight} fill="none">
          <path d={"M"+L+" "+T+"V"+B+(format.frame ? "M"+R+" "+T+"V"+B : "")}/>
          {vertical.marks.map(({pixel, major}, i) => (
            <path key={i} d={"M" + L + " " + pixel + "h" + (major ? -4 : -2)} />
          ))}
        </g>
        <g data-fit-ticks="x" {...font(xTicks)} textAnchor="middle">
          {horizontal.labels.map(({pixel, label}) =>
            <text key={pixel} x={pixel} y={B + 5 + lineHeight(xTicks)*.8}>{label}</text>)}
        </g>
        <g data-fit-ticks="y" {...font(yTicks)}>
          {vertical.labels.map(({pixel,label,rotated}) =>
            <text key={pixel} transform={rotated ? "translate("+(L-8)+","+pixel+") rotate(-90)" : undefined}
              x={rotated ? 0 : L - 7} y={rotated ? 0 : pixel + yTicks.size * .5}
              textAnchor={rotated ? "middle" : "end"}>{label}</text>)}
        </g>
        {xLabel.visible && <text data-fit-label="x" x={(L+R)/2} y={H-7} {...font(xLabel)} textAnchor="middle">
          {xTitle.label}
        </text>}
        <path data-fit-observed=""
          d={"M" + L + " " + B + step + "V" + B + "Z"}
          fill={observation.color}
          fillOpacity={observation.opacity}
          stroke={observation.color}
          strokeWidth={format.weight}
        />
        {tails.map(tail => {
          const start = xmax(tail.start), width = xmax(tail.end) - start;
          const edge = xmax(tail.edge);
          const label = tail.label + " " + formatNumber(tail.freq, 2) + "%";
          return (
            <g key={tail.id} data-tail={tail.id} pointerEvents="none" fill={tail.color}>
              <title>{label} · {formatNumber(tail.count, 0)} / {formatNumber(result.included, 0)}</title>
              <rect x={start} width={width} y={T} height={B-T} fillOpacity=".06" />
              <path d={"M" + edge + " " + T + "V" + B} stroke={tail.color} strokeLinecap="round" strokeDasharray="2 3" />
              {width > measure({...format,visible:true},tail.label) + 4 &&
                <text x={start + width / 2} y={T + lineHeight(format)} textAnchor="middle">
                {display.stats && width > measure({...format,visible:true},label) + 4 ? label : tail.label}
              </text>}
            </g>
          );
        })}
        {shown.map((s) => {
          const total = s.id === "total";
          const path = s.values.map((v, i) => (i ? "L" : "M") + (L + bin * (i + 0.5)) + " " + y(v)).join("");
          return (
            <g key={s.id} data-series={s.id}>
              {!total && s.id !== "sync_s" && display.fill && (
                <path d={path + "V" + B + "H" + (L + 0.5 * bin) + "Z"} fill={s.color} fillOpacity=".28" />
              )}
              <path d={path} fill="none" stroke={s.color} strokeWidth={total ? 2 : 1.5}
                strokeLinecap={s.id === "sync_s" ? "round" : undefined}
                strokeDasharray={s.id === "sync_s" ? "5 3" : undefined} />
            </g>
          );
        })}
        <g data-fit-tools="" fontSize="12px" fontWeight="normal" fontStyle="normal" fontFamily="Arial, sans-serif">
          {peaks.length > 0 && (
            <rect
              x={L}
              width={R - L}
              y={T}
              height={B - T}
              fill="transparent"
              style={{ cursor: "crosshair" }}
              onPointerDown={(e) => {
                if (e.button !== 0 || disabled) return;
                const x = plotPoint(e);
                const nearest = peaks.reduce((a, b) =>
                  Math.abs(xmax(a.mean) - x) < Math.abs(xmax(b.mean) - x) ? a : b,
                );
                const near = Math.abs(xmax(nearest.mean) - x) < Math.max(23, xmax(nearest.sd) - xmax(0)) * 1.6;
                select(near ? nearest.id : null);
                if (near) {
                  // Keep Esc and Tab within this peak after a hit on the curve.
                  e.preventDefault();
                  e.stopPropagation();
                  focusPeak(nearest.id);
                }
              }}
            />
          )}
          {peaks.map((source) => {
            const p = drag?.source.id === source.id ? drag.next : source;
            const id = p.id,
              chosen = selected === id;
            const caption = id === "parent" ? (zh ? "亲代" : "Parent") : id.toUpperCase();
            const col = Math.min(n - 1, Math.max(0, Math.floor((n * (source.mean - min)) / (max - min))));
            const component = series.find((s) => s.id === (id === "parent" ? "gen0" : id));
            const peakY = Math.min(B - 24, y(component?.values[col] ?? counts[col]));
            const centre = xmax(p.mean),
              width = xmax(p.sd) - xmax(0);
            const widthValue = id === "parent" ? p.sd : (100 * p.sd) / p.mean;
            const ratioLock = peakLocked(input, source);
            return (
              <g key={id} data-peak={id}>
                <path
                  d={"M" + centre + " " + T + "V" + B}
                  stroke={chosen ? "#087a77" : "#6c9caa"}
                  strokeDasharray={chosen ? "" : "4 3"}
                  pointerEvents="none"
                />
                <text
                  x={centre}
                  y={T - 6}
                  textAnchor="middle"
                  fontWeight="bold"
                  fill={chosen ? "#004f4c" : "#43697b"}
                  role="button"
                  aria-label={caption}
                  aria-pressed={chosen}
                  aria-disabled={disabled}
                  tabIndex={0}
                  onClick={() => { if (!disabled) select(id); }}
                  style={{ cursor: "pointer" }}
                  onKeyDown={(e) => {
                    if (!disabled && (e.key === "Enter" || e.key === " ")) {
                      e.preventDefault();
                      select(id);
                    }
                  }}
                >
                  {caption}
                </text>
                {chosen && (
                  <>
                    <path
                      d={
                        "M" + Math.max(L, centre - width) + " " + (B - 7) + "H" + Math.min(R, centre + width)
                      }
                      stroke="#142b35"
                      pointerEvents="none"
                    />
                    {(["mean", "left", "right"] as const).map((handle) => {
                      const axis = handle === "mean",
                        side = handle === "left" ? -1 : 1;
                      const x = axis ? centre : Math.min(R, Math.max(L, centre + side * Math.max(8, width)));
                      const yy = axis ? peakY : B - 7;
                      const blocked = disabled || (axis && ratioLock);
                      const name =
                        caption +
                        " " +
                        (axis
                          ? zh
                            ? "均值"
                            : "mean"
                          : (id === "parent" ? "SD" : "CV %") +
                            (handle === "left" ? (zh ? " 左" : " left") : zh ? " 右" : " right"));
                      return (
                        <g
                          key={handle}
                          role="slider"
                          tabIndex={blocked ? -1 : 0}
                          aria-label={name}
                          aria-valuenow={axis ? p.mean : widthValue}
                          aria-valuetext={formatNumber(axis ? p.mean : widthValue, 4) + (!axis && id !== "parent" ? "%" : "")}
                          aria-valuemin={axis ? Math.max(min, p.lower ?? min) : 0}
                          aria-valuemax={
                            axis ? Math.min(max, p.upper ?? max) : id === "parent" ? max - min : (100 * (max - min)) / p.mean
                          }
                          aria-disabled={blocked}
                          data-handle={handle}
                          style={{ cursor: blocked ? "not-allowed" : "ew-resize", touchAction: "none" }}
                          onPointerDown={(e) => {
                            if (e.button !== 0 || blocked || active.current) return;
                            e.preventDefault();
                            e.currentTarget.focus();
                            e.currentTarget.setPointerCapture(e.pointerId);
                            const state = {
                              pointer: e.pointerId,
                              x: plotPoint(e),
                              handle,
                              source,
                              next: source,
                            };
                            active.current = state;
                            setDrag(state);
                          }}
                          onKeyDown={(e) => {
                            if (
                              blocked || active.current || e.ctrlKey || e.metaKey || e.altKey ||
                              !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)
                            )
                              return;
                            e.preventDefault();
                            const dir =
                              e.key === "ArrowLeft"
                                ? -1
                                : e.key === "ArrowRight"
                                  ? 1
                                  : (e.key === "ArrowUp" ? 1 : -1) * (axis ? 1 : side);
                            const next = movePeak(
                              source,
                              handle,
                              (dir * (max - min)) / (n * (e.shiftKey ? 1 : 8)),
                              peaks,
                              result,
                            );
                            if (source.mean !== next.mean || source.sd !== next.sd)
                              onEdit(applyMove(input, next, handle));
                          }}
                        >
                          <title>
                            {axis && ratioLock
                              ? zh
                                ? "先解除 G2/G1 或另一均值约束"
                                : "Release G2/G1 or the other fixed mean first"
                              : name + " · " + formatNumber(axis ? p.mean : widthValue, 4)}
                          </title>
                          <rect x={x - 7} y={yy - 8} height="16" width="14" fill="transparent" />
                          <rect
                            x={x - 4}
                            y={yy - 4}
                            width="8"
                            height="8"
                            stroke="white"
                            fill={blocked ? "#7993a7" : "#111"}
                          />
                        </g>
                      );
                    })}
                  </>
                )}
              </g>
            );
          })}
        </g>
      </svg>
      {peaks.length > 0 && (
        <div className="fit-drag-help">
          {activePeak ? (
            <span className="fit-peak-info">
              <b>{peakName}</b>
              {(drag || pending || !reviewable(result)) && <span>{zh ? "编辑参考" : "Guide"}</span>}
              {activePeak.id === "parent" && <span>log₁₀</span>}
              <span>{zh ? "均值 " : "Mean "}{formatNumber(activePeak.mean, fitMetricDigits(activePeak.key))}</span>
              <span>SD {formatNumber(activePeak.sd, fitMetricDigits(activePeak.width))}</span>
              {activePeak.id !== "parent" && <span>CV {formatNumber(100 * activePeak.sd / activePeak.mean, fitMetricDigits(activePeak.width))}%</span>}
              {(input[activePeak.key] != null || input[activePeak.width] != null) && (
                <button type="button" data-peak-auto={activePeak.id}
                  title={resetLabel} aria-label={resetLabel} disabled={disabled || !!drag}
                  onKeyDown={e => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      focusPeak(activePeak.id);
                      select(null);
                    }
                  }}
                  onClick={() => resetPeak(activePeak)}>
                  {zh ? "恢复自动" : "Reset peak"}
                </button>
              )}
            </span>
          ) : result.kind === "histogram" ? (
            zh ? (
              "标线仅供编辑。拖动中点设定均值，拖动两侧设定峰宽。"
            ) : (
              "Guides are for editing only. Drag the centre for mean or either side for width."
            )
          ) : zh ? (
            "点选峰，拖中点调均值、两侧调峰宽。方向键微调。"
          ) : (
            "Select a peak · Drag centre for mean, sides for width · Arrows fine-tune"
          )}
        </div>
      )}
    </div>
  );
}
