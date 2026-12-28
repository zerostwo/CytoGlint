import { fitTitleLines } from "./fit-caption.ts";
import { plotFont, type PlotFormat } from "./plot-format.ts";
import type { PlotScene } from "./plot-paint.ts";

type Caption = { sample: string; title: string; population: string; count: string };

// Read the active tile, never a selected gate, metadata or the full sample count.
// Only the current option belongs to a fit. Overlay controls are not a count.
export function readPlotCaption(tile: Element, sample: string): Caption {
  function visible(selector: string) {
    const el = tile.querySelector<HTMLElement>(selector);
    if (!el?.getClientRects().length || getComputedStyle(el).visibility !== "visible") return "";
    const text = el instanceof HTMLSelectElement ? el.selectedOptions[0]?.textContent : el.innerText;
    return text?.replace(/\s+/g, " ").trim() ?? "";
  }
  return {
    sample: sample.trim(),
    title: visible(":scope > .plot-titlebar .plot-focus strong"),
    // An unfiltered plot omits the repeated row in the workspace. An explicit
    // copy with caption still includes the population and the rendered count.
    population: tile.getAttribute("data-caption-population") ?? visible(":scope > .plot-population :is(.plot-parent-name strong,.fit-tile-gate), " +
      ":scope > .fit-view-population > strong"),
    count: tile.getAttribute("data-caption-count") ?? visible(":scope > .plot-population > span:last-child:not(.workspace-layer-tools,.plot-parent-name)"),
  };
}

export function captionRows({sample, title, population, count}: Caption) {
  // The user's title preferences may already include the sample or gate path.
  const includes = (field: string) => (" · " + title + " · ").includes(" · " + field + " · ");
  const heading = [includes(sample) ? "" : sample, title].filter(Boolean).join(" · ");
  const hasPopulation = includes(population) || title.endsWith(" › " + population);
  const detail = [hasPopulation ? "" : population, count]
    .filter(Boolean).join(" · ");
  return [heading, detail].filter(Boolean);
}

// Keep room for the suffix and extension even with multi-byte sample names.
export function captionFileName({sample, title}: Caption, zh: boolean) {
  const [source = ""] = captionRows({sample, title, population: "", count: ""});
  const encoder = new TextEncoder();
  let name = "";
  for (const point of source) {
    if (encoder.encode(name + point).length > 200) {
      name += "…";
      break;
    }
    name += point;
  }
  return [name, zh ? "图及题注" : "With caption"].filter(Boolean).join(" - ");
}

// A footer outside the original chart preserves its dimensions, transforms and
// every drawing layer. The same measured rows are replayed for PNG and SVG.
export function captionScene(chart: PlotScene, caption: Caption, format: PlotFormat): PlotScene {
  const rows = captionRows(caption);
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) throw Error("Canvas");
  const font = plotFont(format);
  const line = Math.ceil(format.size * 1.85);
  ctx.font = font;
  const width = chart.width - 16;
  const measure = (text: string) => ctx.measureText(text).width;
  const lines = rows.flatMap(row => {
    const wrapped = fitTitleLines(row, width, measure);
    if (wrapped.length < 2 || wrapped.length >= 6) return wrapped;
    // Balance long unspaced names without creating an extra line.
    const target = Math.ceil(measure(row) / wrapped.length) + format.size * 2;
    if (target >= width) return wrapped;
    const balanced = fitTitleLines(row, target, measure);
    return balanced.length === wrapped.length ? balanced : wrapped;
  });
  const extra = lines.length * line + 8;
  function paint(ctx: CanvasRenderingContext2D) {
    ctx.fillStyle = format.background;
    ctx.fillRect(0, chart.height, chart.width, extra);
    ctx.font = font;
    ctx.fillStyle = format.text;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    lines.forEach((text, i) => ctx.fillText(text, chart.width / 2, chart.height + 4 + (i + .5) * line, width));
  }
  return {
    width: chart.width, height: chart.height + extra, list: [...chart.list, { paint }],
    axisDescription: [...rows, chart.axisDescription].filter(Boolean).join(" · "),
  };
}
