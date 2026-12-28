import type { PlotScene } from "./plot-paint.ts";
import { defaultFormat } from "./plot-format.ts";
import { spectrumPalette } from "./spectrum-plot.ts";
import type { SpectrumData } from "./types.ts";

// SpectrumPlot has a canvas under a separate SVG overlay. Use its exact
// frame, engine palette indices and tick/marker positions. No pixel readback.
export function spectrumScene(tile: Element, data: SpectrumData, format = defaultFormat): PlotScene {
  const svg = tile.querySelector<SVGSVGElement>(".spectrum-overlay");
  const frame = svg?.querySelector<SVGRectElement>(":scope > rect");
  const cols = data.detectors.length,
    edges = data.y_edges;
  if (
    !svg ||
    !frame ||
    !cols ||
    edges.length < 2 ||
    edges.some((v, i) => !Number.isFinite(v) || (i > 0 && v <= edges[i - 1]))
  )
    throw Error("Unavailable spectrum");
  const { width, height } = svg.viewBox.baseVal;
  const x = frame.x.baseVal.value,
    top = frame.y.baseVal.value;
  const w = frame.width.baseVal.value,
    h = frame.height.baseVal.value;
  const colors = spectrumPalette(format);
  return {
    width, height,
    axisDescription: data.detectors.join(" · "),
    list: [{ paint(ctx) {
      const y = (i: number) => top + h - ((edges[i] - edges[0]) / (edges.at(-1)! - edges[0])) * h;
      ctx.fillStyle = colors[0];
      ctx.fillRect(0, 0, width, height);
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, top, w, h);
      ctx.clip();
      for (let col = 0; col < cols; col++) {
        const bins = data.color_indices[col];
        if (!bins || bins.length !== edges.length - 1) throw Error("Invalid spectrum bins");
        for (let i = 0; i < bins.length;) {
          const index = bins[i],
            first = i++;
          // Coalesce equal neighbouring bins without merging distinct levels.
          while (i < bins.length && bins[i] === index) i++;
          if (index <= 0) continue;
          if (!colors[index]) throw Error("Invalid spectrum level");
          ctx.fillStyle = colors[index];
          ctx.fillRect(x + (col * w) / cols, y(i), w / cols + 0.2, y(first) - y(i) + 0.2);
        }
      }
      ctx.restore();
      // The four edges are individual axis paths in the overlay.
      ctx.fillStyle = "#000000";
      ctx.font = "11px Arial, sans-serif";
      for (const node of svg.querySelectorAll("path,text")) {
        if (node instanceof SVGPathElement) {
          // The tick and marker strokes are single horizontal/vertical segments.
          if (!/^M[-+.\deE]+,[-+.\deE]+[HhVv][-+.\deE]+$/.test(node.getAttribute("d") ?? ""))
            throw Error("Unsupported spectrum path");
          const p = node.getPointAtLength(0),
            q = node.getPointAtLength(node.getTotalLength());
          ctx.strokeStyle = node.getAttribute("stroke") ?? "black";
          ctx.lineWidth = Number(node.getAttribute("stroke-width") ?? 1);
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(q.x, q.y);
          ctx.stroke();
        } else if (node instanceof SVGTextElement) {
          if (node.style.display === "none") continue;
          ctx.save();
          if (node.style.font) ctx.font = node.style.font;
          if (node.style.fill) ctx.fillStyle = node.style.fill;
          const list = node.transform.baseVal;
          for (let i = 0; i < list.numberOfItems; i++) {
            const { a, b, c, d, e, f } = list.getItem(i).matrix;
            ctx.transform(a, b, c, d, e, f);
          }
          const anchor = node.getAttribute("text-anchor");
          ctx.textAlign = anchor === "end" ? "right" : anchor === "middle" ? "center" : "left";
          ctx.fillText(node.textContent ?? "", Number(node.getAttribute("x")), Number(node.getAttribute("y")));
          ctx.restore();
        } else throw Error("Unsupported spectrum annotation");
      }
    } }],
  };
}
