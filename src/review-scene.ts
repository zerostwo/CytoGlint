import { axisLimitText } from "./axis-ticks";
import { plotFont, type PlotFormat } from "./plot-format";
import type { PlotScene } from "./plot-paint";
import type { windowSeries } from "./qc-windows";

export const windowColors = ["#25897d", "#e8ab58", "#bd500a"];
const linear = { type: "linear" } as const;
type Painter = CanvasRenderingContext2D;

function style(ctx: Painter, f: PlotFormat, width: number, height: number) {
  ctx.fillStyle = f.background;
  ctx.fillRect(0, 0, width, height);
  ctx.font = plotFont(f);
  ctx.textBaseline = "middle";
  ctx.fillStyle = f.text;
  ctx.strokeStyle = f.text;
  ctx.lineWidth = 1;
}

export function timelineScene(
  f: PlotFormat,
  series: ReturnType<typeof windowSeries>,
  title: string,
  metric: string,
  focus: number,
  current: string,
  events: string,
  zh: boolean,
): PlotScene {
  const step = Math.ceil(f.size * 1.6) + 6;
  const width = Math.max(720, step * 28),
    height = step * 6 + 108;
  const top = step * 2.5,
    left = step * 4,
    w = width - left - 18;
  const x = (n: number) => left + (w * n) / 1000,
    y = (n: number) => top + n * 2.7;
  return {
    width,
    height,
    list: [
      {
        paint(ctx) {
          style(ctx, f, width, height);
          ctx.fillText(title, 12, step * 0.65, width - 24);
          ctx.fillText(metric, 12, step * 1.7, width - 24);
          // The same glyphs drive the interactive SVG and each export. Joining
          // adjacent bands avoids seams and keeps long acquisition reports small.
          for (let i = 0; i < series.values.length;) {
            const a = series.glyph(i++);
            let end = a.end;
            while (i < series.values.length) {
              const b = series.glyph(i);
              if (a.state !== b.state || b.x !== end) break;
              end = b.end;
              i++;
            }
            ctx.fillStyle = windowColors[a.state];
            ctx.fillRect(x(a.x), y(a.top), x(end) - x(a.x), y(40) - y(a.top));
          }
          if (series.trace) {
            ctx.beginPath();
            let connected = false;
            for (let i = 0; i < series.values.length; i++) {
              const g = series.glyph(i);
              if (g.y === null) {
                connected = false;
                continue;
              }
              if (connected) ctx.lineTo(x(g.x), y(g.y));
              else ctx.moveTo(x(g.x), y(g.y));
              ctx.lineTo(x(g.end), y(g.y));
              connected = true;
            }
            ctx.strokeStyle = f.point;
            ctx.lineWidth = 1.4;
            ctx.stroke();
            ctx.fillStyle = f.text;
            ctx.textAlign = "right";
            const [min, max] = axisLimitText(linear, [series.min, series.max]);
            if (min === max) ctx.fillText(min, left - 6, y(16), left - 10);
            else {
              ctx.fillText(max, left - 6, y(2), left - 10);
              ctx.fillText(min, left - 6, y(30), left - 10);
            }
          }
          const selected = series.glyph(focus);
          ctx.strokeStyle = f.text;
          ctx.lineWidth = 1;
          ctx.strokeRect(x(selected.x), top, Math.max(1, x(selected.end) - x(selected.x)), 108);
          ctx.fillStyle = f.text;
          ctx.textAlign = "left";
          ctx.fillText("1", left, y(40) + step * 0.65);
          ctx.textAlign = "center";
          ctx.fillText(zh ? "事件序号" : "Event number", left + w / 2, y(40) + step * 0.65);
          ctx.textAlign = "right";
          ctx.fillText(events, width - 18, y(40) + step * 0.65);
          ctx.textAlign = "left";
          ctx.fillText(current, 12, y(40) + step * 1.7, width - 24);
          const legend = zh
            ? ["未标记", "其他标记", "当前指标异常"]
            : ["Unflagged", "Other flags", "Signal / rate flag"];
          legend.forEach((label, i) => {
            const start = 12 + (i * width) / 3;
            ctx.fillStyle = windowColors[i];
            ctx.fillRect(start, height - step * 0.78, step * 0.48, step * 0.48);
            ctx.fillStyle = f.text;
            ctx.fillText(label, start + step * 0.72, height - step * 0.54, width / 3 - step);
          });
        },
      },
    ],
  };
}

// Both panels use all three columns of the same preview. Independent
// autoscaling would visually exaggerate small differences between residuals.
export function residualScene(
  f: PlotFormat,
  points: [number, number, number][],
  title: string,
  labels: [string, string],
  xLabel: string,
  yLabel: string,
): PlotScene {
  const xs = points.map((p) => p[0]),
    ys = points.flatMap((p) => [p[1], p[2]]);
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minY = Math.min(...ys),
    maxY = Math.max(...ys);
  const [x0, x1] = axisLimitText(linear, [minX, maxX]);
  const [y0, y1] = axisLimitText(linear, [minY, maxY]);
  const u = Math.max(14, Math.ceil(f.size * 1.62));
  const width = u * 43,
    height = u * 14,
    top = u * 2.9,
    h = u * 8.4;
  const pad = Math.max(3, f.dotSize);
  const norm = (v: number, lo: number, hi: number) => (lo === hi ? 0.5 : (v - lo) / (hi - lo));
  return {
    width,
    height,
    list: [
      {
        paint(ctx) {
          style(ctx, f, width, height);
          ctx.fillText(title, 6, u * 0.72, width - 12);
          ctx.save();
          ctx.translate(u * 0.72, top + h / 2);
          ctx.rotate(-Math.PI / 2);
          ctx.textAlign = "center";
          ctx.fillText(yLabel, 0, 0, h);
          ctx.restore();
          for (const k of [0, 1] as const) {
            const left = u * (k ? 24.5 : 5.8),
              w = u * 17.3;
            ctx.fillStyle = f.text;
            ctx.textAlign = "center";
            ctx.fillText(labels[k], left + w / 2, u * 1.98, w);
            ctx.fillText(xLabel, left + w / 2, height - u * 0.63, w);
            ctx.textAlign = "left";
            if (minX === maxX) ctx.textAlign = "center";
            ctx.fillText(x0, left + (minX === maxX ? w / 2 : 0), top + h + u * 0.77, w * 0.48);
            ctx.textAlign = "right";
            if (minX !== maxX) ctx.fillText(x1, left + w, top + h + u * 0.77, w * 0.48);
            if (k === 0) {
              ctx.fillText(y0, left - 4, top + (minY === maxY ? h / 2 : h), u * 4);
              if (minY !== maxY) ctx.fillText(y1, left - 4, top, u * 4);
            }
            ctx.strokeStyle = f.text;
            ctx.strokeRect(left, top, w, h);
            if (f.grid) {
              ctx.strokeStyle = f.gridColor;
              ctx.beginPath();
              for (const frac of [0.25, 0.5, 0.75]) {
                ctx.moveTo(left + frac * w, top);
                ctx.lineTo(left + frac * w, top + h);
                ctx.moveTo(left, top + frac * h);
                ctx.lineTo(left + w, top + frac * h);
              }
              ctx.stroke();
            }
            ctx.fillStyle = k ? f.point : "#bc610e";
            ctx.globalAlpha = f.opacity / 100;
            for (const p of points) {
              const x = left + pad + norm(p[0], minX, maxX) * (w - 2 * pad);
              const y = top + h - pad - norm(p[k + 1], minY, maxY) * (h - 2 * pad);
              if (f.pointShape === "square")
                ctx.fillRect(x - f.dotSize / 2, y - f.dotSize / 2, f.dotSize, f.dotSize);
              else {
                ctx.beginPath();
                ctx.arc(x, y, f.dotSize / 2, 0, Math.PI * 2);
                ctx.fill();
              }
            }
            ctx.globalAlpha = 1;
          }
        },
      },
    ],
  };
}
