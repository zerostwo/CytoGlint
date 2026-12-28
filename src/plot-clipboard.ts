import { fitTitleLines } from "./fit-caption";
import { clipboardFormatError, copyVector, supportsSvgClipboard } from "./vector-clipboard";
import {
  columns as statColumns,
  sortedRows,
  signalLabel,
  statisticCell,
  type Column,
  type SortOrder,
} from "./display-statistics";
import { gainStar, channelGain } from "./gain-indicator";
import { encodeImage, imageExtension, type ImageFormat } from "./image-formats";
import { plotSVG } from "./plot-svg";
import { plotEMF } from "./plot-emf";
import { captionFileName, captionScene, readPlotCaption } from "./plot-clipboard-caption";
import { plotPptx } from "./plot-pptx";
import { formatAvailableNumber as display } from "./availability";
import type { Gate, PlotState, Sample, Statistic } from "./types";
import { spectrumScene } from "./spectrum-scene";
import { plotLayers, renderPlot, type PlotSource, type PlotScene } from "./plot-paint";
import { copyBorderPadding, drawCopyBorder, plotFont, type PlotFormat } from "./plot-format";

export type CopyMode = "image" | "caption" | "pptx-caption" | "with-stats" | "text" | "channels" | ImageFormat | "svg" | "vector" | "pptx" | "pptx-stats";
type Options = {
  fields: Column[];
  sort?: SortOrder;
  spectrum?: import("./types").SpectrumData | null;
  sample: Sample;
  plot: PlotState;
  scope?: Gate | null;
  statistics: Statistic[];
  useNcf: boolean;
  zh: boolean;
  style: PlotFormat;
  copyBorder?: boolean;
  withHeader?: boolean;
  current?: () => boolean;
  plotTable?: () => Promise<{ table: string[][]; ncf: boolean; caption?: string[] } | undefined>;
};
function channelRows({ sample, plot, scope, statistics, useNcf, zh, fields, sort }: Options) {
  const group = scope?.name ?? (zh ? "全部事件" : "All events");
  const header = [
    sample.name,
    plot.name,
    group,
    display(scope ? scope.count : sample.events, scope?.available, 0) +
      " / " +
      display(sample.events, true, 0),
    useNcf ? "NCF 1.5.6" : "CytoGlint",
  ];
  const table = [[zh ? "通道" : "Channel", ...fields.map((k) => statColumns[k][zh ? 1 : 0])]];
  for (const { stat, i } of sortedRows(statistics, sort, useNcf)) {
    const gain = channelGain(sample, i, stat);
    table.push([
      stat.channel + gainStar(gain) + signalLabel(stat, sample.channels[i]),
      ...fields.map((k) => statisticCell(stat, k, useNcf, gain).text),
    ]);
  }
  return { header, table };
}
// Use one measured layout for bitmap copies and both Office representations.
// The chart is replayed at its original aspect ratio above the visible table.
type StatsTable = { table: string[][]; ncf: boolean; caption?: string[] };
function statisticsScene(
  chart: PlotScene, attached: StatsTable, title: string[], f: PlotFormat,
): PlotScene {
  const {table, ncf} = attached;
  const header = attached.caption ?? (ncf ? [...title, "† NCF 1.5.6"] : title);
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) throw Error("Canvas");
  const line = Math.ceil(f.size * 1.85) + 5;
  const font = plotFont(f);
  ctx.font = font;
  const columns = table[0].map(
    (_, i) => Math.ceil(Math.max(...table.map((row) => ctx.measureText(row[i]).width))) + 15,
  );
  const w = Math.max(chart.width, columns.reduce((a, b) => a + b, 0) + 8);
  const headings = fitTitleLines(header.join(" · "), w - 16, text => ctx.measureText(text).width);
  const h = chart.height + (table.length + headings.length) * line + 8;
  function paint(ctx: CanvasRenderingContext2D) {
    ctx.fillStyle = f.background;
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.translate((w - chart.width) / 2, 0);
    for (const layer of chart.list) {
      ctx.save();
      layer.paint(ctx, true);
      ctx.restore();
    }
    ctx.restore();
    ctx.translate(0, chart.height);
    ctx.font = font;
    ctx.fillStyle = f.text;
    ctx.textBaseline = "middle";
    headings.forEach((text, i) => {
      if (i) ctx.translate(0, line);
      ctx.fillText(text, 8, line / 2);
    });
    table.forEach((row, i) => {
      ctx.translate(0, line);
      if (i % 2 === 0) {
        ctx.fillStyle = f.text + (!attached.caption && i === 0 ? "19" : "08");
        ctx.fillRect(3, 0, w - 6, line);
      }
      ctx.fillStyle = f.text;
      let x = 4;
      row.forEach((cell, j) => {
        const label = attached.caption ? j % 2 === 0 : j === 0;
        ctx.textAlign = label ? "left" : "right";
        ctx.fillText(cell, x + (label ? 5 : columns[j] - 5), line / 2);
        x += columns[j];
      });
    });
  }
  return {
    width: w, height: h, list: [{ paint }],
    axisDescription: [...header, chart.axisDescription].filter(Boolean).join(" · "),
  };
}
function save(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name.replace(/[\\/:*?"<>|]/g, "_");
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
// A newer command may already own the clipboard when an earlier encoder
// finishes or a browser rejects one of the optional representations.
function ensureCurrent(zh: boolean, current?: () => boolean) {
  if (current && !current()) throw Error(zh ? "图表已变化，请重新复制" : "Plot changed. Copy again.");
}
export async function copyPlotText(tsv: string, name: string, success: string, zh: boolean, current?: () => boolean) {
  try {
    await navigator.clipboard.writeText(tsv);
    return success;
  } catch {
    ensureCurrent(zh, current);
    save(new Blob([tsv], { type: "text/tab-separated-values" }), name + ".tsv");
    return zh ? "剪贴板不可用，已下载 TSV" : "Clipboard unavailable. Downloaded TSV";
  }
}
export async function copyPlot(mode: Exclude<CopyMode, "text">, opts: Options) {
  const { zh, sample, plot } = opts;
  const name = sample.name + " - " + plot.name;
  if (mode === "channels") {
    const { header, table } = channelRows(opts);
    // The sample/plot caption and the column labels are both header rows.
    const tsv = (opts.withHeader === false ? table.slice(1) : [header, ...table])
      .map((row) =>
        row
          .map((v) => {
            const cell = v.replace(/[\t\r\n]+/g, " ");
            return /^\s*[=+@-]/.test(cell) && !Number.isFinite(Number(cell.replaceAll(",", "")))
              ? "'" + cell
              : cell;
          })
          .join("\t"),
      )
      .join("\n");
    return copyPlotText(tsv, name, zh ? "已复制通道汇总" : "Channel summary copied", zh, opts.current);
  }
  const tile = document.querySelector(".plot-tile.active");
  if (!tile || tile.getAttribute("data-plot-id") !== plot.id || tile.getAttribute("data-sample-id") !== sample.id)
    throw Error(zh ? "请先显示当前图" : "Show the active plot first");
  const current = () => tile.isConnected && tile.matches(".plot-tile.active") &&
    tile.getAttribute("data-plot-id") === plot.id && tile.getAttribute("data-sample-id") === sample.id &&
    tile.getAttribute("data-report-unavailable") !== "true" && (opts.current?.() ?? true);
  if (mode === "with-stats" || mode === "pptx-stats") {
    // Keep the original vector drawing operations. Never read the current
    // tile again to paint a different plot after a slow statistics query.
    const chart = plotLayers(tile);
    if (!chart || !opts.plotTable || !current() || plot.kind === "spectrum")
      throw Error(zh ? "图下统计未就绪，请重试" : "Plot statistics are not ready. Retry.");
    return writePlotTable(chart, mode, name + (zh ? " - 图及统计" : " - with stats"),
      [sample.name, plot.name], zh, opts.style, !!opts.copyBorder, opts.plotTable, current);
  }
  let source: PlotSource = tile;
  if (plot.kind === "spectrum") {
    if (!opts.spectrum ||
        tile.querySelector(".gate-drag-notice") || tile.matches('[data-report-unavailable="true"]'))
      throw Error(zh ? "请等待光谱图更新完成" : "Wait for the spectrum to finish updating");
    source = spectrumScene(tile, opts.spectrum, opts.style);
  }
  if (mode === "caption" || mode === "pptx-caption") {
    const chart = plotLayers(source);
    if (!chart || !current()) throw Error(zh ? "图尚未就绪，请重试" : "Plot is not ready. Retry.");
    const caption = readPlotCaption(tile, sample.name);
    const scene = captionScene(chart, caption, opts.style);
    const frame = mode === "caption" && opts.copyBorder ? opts.style : undefined;
    const image = renderPlot(scene, 3, frame);
    if (!image) throw Error("Canvas");
    const file = captionFileName(caption, zh);
    if (mode === "pptx-caption") return saveSlide(scene, image, file, zh, current);
    return copyCompositeImage(Promise.resolve({scene, image}), file, zh, frame, current, "caption");
  }
  return writePlotImage(source, mode, name, zh, opts.copyBorder ? opts.style : undefined, current);
}

// Chromium can defer canvas encoding until an idle period, even on small
// tiles. Use the same detached frame if a clipboard operation stalls. Bound
// the synchronous work and temporary base64 allocation to small figures.
export function plotPng(canvas: HTMLCanvasElement, interactive: boolean): Promise<Blob> {
  return new Promise((resolve, reject) => {
    let timer: number | undefined;
    canvas.toBlob(blob => {
      window.clearTimeout(timer);
      if (blob) resolve(blob);
      else reject(new Error("PNG"));
    }, "image/png");
    // A three-layer overlay with its table is about 2.4 MP at 3x.
    if (interactive && canvas.width * canvas.height <= 3_000_000) {
      timer = window.setTimeout(() => {
        try {
          const url = canvas.toDataURL("image/png");
          const prefix = "data:image/png;base64,";
          if (!url.startsWith(prefix)) return;
          const data = atob(url.slice(prefix.length));
          const bytes = new Uint8Array(data.length);
          for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
          resolve(new Blob([bytes], { type: "image/png" }));
        } catch {
          // The original encoder can still resolve or reject this promise.
        }
      }, 250);
    }
  });
}

export type ImageMode = Exclude<CopyMode, "channels" | "text" | "with-stats" | "pptx-stats">;

// A preview can differ from the active workspace tile. Its caller supplies
// the exact projection and visible layer set that were captured on activation.
export async function writePlotTable(
  chart: PlotScene, mode: "with-stats" | "pptx-stats", name: string, title: string[],
  zh: boolean, style: PlotFormat, border: boolean,
  read: () => Promise<StatsTable | undefined>, current: () => boolean,
) {
  const unavailable = zh ? "图下统计已变化或未就绪，请重试" : "Plot statistics changed or are not ready. Retry.";
  const frame = border && mode === "with-stats" ? style : undefined;
  const drawing = read().then(data => {
    if (!data || !current()) throw Error(unavailable);
    const scene = statisticsScene(chart, data, title, style);
    const margin = frame ? 2 * copyBorderPadding : 0;
    const w = scene.width + margin, h = scene.height + margin;
    // Retain the table-copy limits even when the chart is much narrower.
    const scale = Math.min(3, 10000 / w, 10000 / h, Math.sqrt(24000000 / (w * h)));
    if (scale < 1)
      throw Error(zh ? "表格太大，请复制统计文本" : "Table too large. Copy statistics as text.");
    // Apply the frame after rasterization so shifting the plot does not
    // change subpixel rounding. Keep a single canvas for oversized tables.
    const outer = frame && scale === 3 && w * h * scale ** 2 <= 4_000_000;
    const image = renderPlot(scene, scale, outer ? undefined : frame, undefined, 10000);
    if (!image) throw Error("Canvas");
    if (outer) {
      const framed = document.createElement("canvas");
      const pad = copyBorderPadding * scale;
      framed.width = image.width + 2 * pad;
      framed.height = image.height + 2 * pad;
      const ctx = framed.getContext("2d");
      if (!ctx) throw Error("Canvas");
      ctx.scale(scale, scale);
      drawCopyBorder(ctx, w, h, frame);
      ctx.resetTransform();
      ctx.drawImage(image, pad, pad);
      return { scene, image: framed };
    }
    return { scene, image };
  });
  if (mode === "pptx-stats") {
    const { scene, image } = await drawing;
    return saveSlide(scene, image, name, zh, current);
  }
  return copyCompositeImage(drawing, name, zh, frame, current);
}

// Request clipboard access within the click. Both formats settle from the
// same scene and wait for the same final currency check, even with slow PNG
// encoding or a population query that outlives its original plot.
export { copyCompositeImage as copyStatisticsImage };
async function copyCompositeImage(
  drawing: Promise<{ scene: PlotScene; image: HTMLCanvasElement }>,
  name: string, zh: boolean, frame: PlotFormat | undefined, current: () => boolean,
  content: "statistics" | "caption" = "statistics",
) {
  const check = () => {
    if (!current()) throw Error(zh ? "图表已变化，请重新复制" : "Plot changed. Copy again.");
  };
  const vector = supportsSvgClipboard();
  const prepared = drawing.then(async ({ scene, image }) => {
    check();
    const bitmap = plotPng(image, true);
    let svg: Blob | undefined;
    if (vector) {
      try {
        svg = plotSVG(scene, frame);
      } catch {
        // A drawing operation not supported by the SVG writer still has a bitmap.
      }
    }
    const png = await bitmap;
    check();
    return { png, svg };
  });
  const png = prepared.then(result => result.png);
  if (vector) {
    const svg = prepared.then(result => {
      if (!result.svg) throw new TypeError("SVG unavailable");
      return result.svg;
    });
    // A browser may reject before consuming either deferred representation.
    void Promise.allSettled([png, svg]);
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png, "image/svg+xml": svg })]);
      if (content === "caption") return zh ? "已复制图及题注（PNG、SVG）" : "Plot copied with caption (PNG, SVG)";
      return zh ? "图已复制 · 图及统计（PNG、SVG）" : "Plot copied with statistics (PNG, SVG)";
    } catch (error) {
      const result = await prepared;
      check();
      // Retry only an unsupported representation. Never repeat a permission
      // request or let a cancelled operation overwrite a more recent copy.
      if (!clipboardFormatError(error))
        return downloadPng(result.png, name, zh, true);
    }
  }
  return writePng(png, name, zh, true, check);
}

async function saveSlide(
  source: PlotSource, image: HTMLCanvasElement, name: string, zh: boolean, current?: () => boolean,
) {
  const svg = plotSVG(source);
  const png = await plotPng(image, true);
  const file = await plotPptx([{ name, svg, png, width: image.width, height: image.height }]);
  if (current && !current())
    throw Error(zh ? "图表已变化，请重新导出" : "Plot changed. Export again.");
  save(file, name + ".pptx");
  return zh ? "已下载 PowerPoint" : "PowerPoint downloaded";
}

export async function writePlotImage(
  tile: PlotSource, mode: ImageMode, name: string, zh: boolean,
  frame?: PlotFormat, current?: () => boolean,
) {
  if (mode === "caption" || mode === "pptx-caption")
    throw Error(zh ? "请先显示当前图" : "Show the active plot first");
  if (mode === "emf") {
    save(plotEMF(tile), name + ".emf");
    return zh ? "已下载矢量 EMF" : "Vector EMF downloaded";
  }
  if (mode === "svg") {
    save(plotSVG(tile), name + ".svg");
    return zh ? "已下载 SVG" : "SVG downloaded";
  }
  // The combined copy gets one frame around the final image and statistics.
  const border = mode === "image" || mode === "vector" ? frame : undefined;
  const image = renderPlot(tile, 3, border);
  if (!image) throw Error(zh ? "请先显示当前图" : "Show the active plot first");
  if (mode === "bmp" || mode === "gif" || mode === "jpeg" || mode === "tiff") {
    save(await encodeImage(image,mode), name + "." + imageExtension(mode));
    return (zh ? "已下载 " : "Downloaded ") + mode.toUpperCase();
  }
  if (mode === "pptx") return saveSlide(tile, image, name, zh, current);
  const check = () => ensureCurrent(zh, current);
  const png = plotPng(image, mode !== "png").then(blob => {
    if (mode !== "png") check();
    return blob;
  });
  // The browser can reject the write before reading the PNG promise.
  void png.catch(() => undefined);
  if (mode === "vector") {
    const svg = plotSVG(tile, border);
    try {
      const message = await copyVector(svg, png, zh, () => plotEMF(tile, undefined, border), current);
      if (message) return message;
    } catch {
      // A failed vector copy must never silently become bitmap-only.
    }
    await png.catch(() => undefined);
    check();
    save(svg, name + ".svg");
    return zh ? "无法复制矢量图，已下载 SVG" : "Vector clipboard unavailable. Downloaded SVG";
  }
  return writePng(png, name, zh, mode !== "png", mode === "png" ? undefined : check);
}

async function writePng(png: Promise<Blob>, name: string, zh: boolean, copy: boolean, check?: () => void) {
  if (copy)
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      return zh ? "图已复制，可粘贴到 PowerPoint" : "Plot copied. Paste into PowerPoint";
    } catch {
      /* Browser permissions or clipboard format limitations. Save the same rendered image. */
    }
  const blob = await png;
  check?.();
  return downloadPng(blob, name, zh, copy);
}

function downloadPng(blob: Blob, name: string, zh: boolean, copy: boolean) {
  save(blob, name + ".png");
  if (!copy) return zh ? "已下载 PNG" : "PNG downloaded";
  return zh ? "剪贴板不可用，已下载 PNG" : "Clipboard unavailable. Downloaded PNG";
}
