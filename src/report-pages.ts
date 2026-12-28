import { encodeReportPage } from "./report-page-image";
import type { ReportPlot } from "./report-plot-list";
import { gainStar, plotGain } from "./gain-indicator";
import type { Workspace, PlotState } from "./types";
import { analysisOptions } from "./analysis-options";
import { makeReader, columns, displayCell, gridRows, populations, requests, type Source } from "./PlotStatisticsData";
import { populationStatistics, sampleDetails } from "./bridge";
import { bindSubjects } from "./sample-details";
import { originalFields, reportPlate, sourceFields, type TextFields } from "./report-fields";
import { annotationCells, annotationFields } from "./annotation-fields";
import type { Snapshot } from "./ncf-data";
import { formatNumber } from "./display-number";
import { spilloverSources, spilloverTable } from "./report-spillover";
import { reportTable, type ReportTable } from "./report-assets";
import { renderReportPlot } from "./plot-paint";
import {
  levelName,
  reportView,
  type ReportMember,
  type ReportOutput,
  type ReportOptions,
} from "./report-batch";
import type { RasterPage } from "./report-pdf";

export type Page = RasterPage & { label: string; units: string[] };
export type PrintFile = { filename: string; pages: Page[] };
export type Preview = { files: PrintFile[]; missing: string[]; plots: number; captured: ReportPlot[] };
type Label = (en: string, cn: string) => string;
const yieldUI = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const teal = "#006d65",
  ink = "#163953",
  muted = "#486379",
  pad = 36;
function tableParts(table: ReportTable) {
  const result: ReportTable[] = [];
  for (let i = 1; i < table.columns.length; i += 5) {
    const section = (row: string[]) => [row[0], ...row.slice(i, i + 5)];
    result.push({ name: table.name, columns: section(table.columns), rows: table.rows.map(section) });
  }
  return result;
}

function capture(w: Workspace, member: ReportMember, plot: PlotState, tiles: HTMLElement[], well?: WellRender) {
  const { sample } = member;
  const view = reportView(w, sample, plot);
  if (!view) return;
  if (well) {
    const image = well.paint(sample, plot, view);
    if (!image?.width || !image.height) return;
    return { source: { sample, plot, view }, image, layers: undefined, recent: false };
  }
  const match = tiles.filter((t) => t.dataset.sampleId === sample.id && t.dataset.plotId === plot.id);
  const tile = match[0];
  if (
    match.length !== 1 ||
    !tile.isConnected ||
    tile.dataset.reportUnavailable === "true" ||
    tile.getAttribute("aria-busy") === "true"
  )
    return;
  const image = renderReportPlot(tile);
  if (!image?.width || !image.height) return;
  return {
    source: { sample, plot, view },
    image,
    layers: tile.dataset.overlayLayers,
    recent: !!tile.querySelector(".recent-events"),
  };
}

// Each NCF acquisition has its own session, detached plot rendering and
// page offset. Never fall back to the active worker or worksheet in this mode.
export type WellRender = {
  offset: number;
  caption: string;
  paint: (sample: ReportMember["sample"], plot: PlotState, view: NonNullable<ReturnType<typeof reportView>>) => HTMLCanvasElement | undefined;
  statistics: typeof populationStatistics;
  details: typeof sampleDetails;
};

export async function prepareReports(
  w: Workspace,
  plan: ReportOutput[],
  options: ReportOptions,
  zh: boolean,
  signal: AbortSignal,
  progress: (current: number, total: number, name: string) => void,
  snapshot?: Snapshot,
  well?: WellRender,
): Promise<Preview> {
  const l: Label = (en, cn) => (zh ? cn : en);
  const read = makeReader(well ? well.statistics : populationStatistics, () => !signal.aborted);
  const chosen = new Set(options.sampleFields);
  const additional = [...annotationFields(w.samples), ...originalFields].filter(([id]) =>
    chosen.has(id) && !(options.acquisition && ["runTime", "cytometer"].includes(id)),
  );
  const sourceRequested = originalFields.some(([id]) => chosen.has(id));
  const tiles = well ? [] : Array.from(
    document.querySelectorAll<HTMLElement>(".plot-tile[data-sample-id][data-plot-id]"),
  );
  const preview: Preview = { files: [], missing: [], plots: 0, captured: [] };
  const total = plan.reduce((n, d) => n + d.units.reduce((m, u) => m + u.members.length, 0), 0);
  let done = 0,
    encoded = 0;
  const { decimals } = analysisOptions();
  const fields = ["count", "parent", "x.mean", "y.mean"],
    req = requests(fields);
  async function means(source: Source): Promise<ReportTable> {
    const rows = populations([source]),
      cols = columns(source, fields, l);
    const results = await read(rows, req);
    signal.throwIfAborted();
    const grid = gridRows(rows, cols, results!, req, false, l);
    if (grid.some((g) => g.status === "stale"))
      throw Error(l("Statistics changed. Refresh the preview.", "统计已变化，请刷新预览。"));
    if (grid.some((g) => g.status === "failed" || g.status === "missing"))
      throw Error(
        l(
          "Cannot read plot statistics. Retry or disable plot statistics.",
          "图统计读取失败，请重试或关闭图统计。",
        ),
      );
    return {
      name: source.plot.name,
      columns: cols.map((c) => c.title + gainStar(plotGain(source, c.id))),
      rows: grid.map((g) =>
        g.cells.map((v, i) =>
          displayCell(v, cols[i], decimals) + (v == null ? "" : gainStar(plotGain(g.population, cols[i].id))),
        ),
      ),
    };
  }
  const width = options.landscape ? 1123 : 794,
    height = options.landscape ? 794 : 1123;
  const body = width - 2 * pad,
    limit = height - 55;
  const canvas = document.createElement("canvas");
  canvas.width = width * 2;
  canvas.height = height * 2;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(2, 2);
  const fill = (x: number, y: number, b: number, h: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, b, h);
  };
  const text = (
    str: string,
    x: number,
    y: number,
    max: number,
    size = 12,
    color = ink,
    weight = 400,
    align: "left" | "right" | "center" = "left",
  ) => {
    ctx.fillStyle = color;
    ctx.font = weight + " " + size + "px Arial, sans-serif";
    ctx.textBaseline = "middle";
    ctx.textAlign = align;
    let value = str.replace(/\s+/g, " ");
    if (ctx.measureText(value).width > max) {
      const chars = Array.from(value);
      let a = 0,
        b = chars.length;
      while (a < b) {
        const m = Math.ceil((a + b) / 2);
        if (ctx.measureText(chars.slice(0, m).join("") + "…").width <= max) a = m;
        else b = m - 1;
      }
      value = chars.slice(0, a).join("") + "…";
    }
    ctx.fillText(value, x, y);
  };
  try {
    for (const file of plan) {
      const pages: Page[] = [];
      let y = 0,
        label = "",
        unitKeys = new Set<string>(),
        unitId = "",
        title = "",
        previous: string | undefined;
      const flush = async () => {
        if (!y) return;
        signal.throwIfAborted();
        fill(pad, height - 45, body, 1, "#bbccd6");
        text(options.footer, pad, height - 27, body - 110, 11, muted);
        text(
          l("Page ", "第 ") + (pages.length + 1 + (well?.offset ?? 0)) + (zh ? " 页" : ""),
          width - pad,
          height - 27,
          104,
          11,
          teal,
          600,
          "right",
        );
        const blob = await encodeReportPage(canvas, signal);
        encoded += blob.size;
        if (encoded > 128 * 1024 * 1024)
          throw Error(
            l("Large output. Select fewer reports per batch.", "文件较大，请减少单次选择的报告数。"),
          );
        pages.push({
          label,
          units: [...unitKeys],
          width: canvas.width,
          height: canvas.height,
          bytes: new Uint8Array(await blob.arrayBuffer()),
        });
        y = 0;
        unitKeys.clear();
        await yieldUI();
        signal.throwIfAborted();
      };
      let sampleTitle = "";
      function banner() {
        unitKeys.add(unitId);
        fill(pad, y, body, 25, "#e4f1f2");
        fill(pad, y, 3, 25, teal);
        text(sampleTitle, pad + 9, y + 13, body - 18, 13, teal, 600);
        y += 31;
      }
      function start() {
        label = title;
        fill(0, 0, width, height, "#fff");
        text(options.header || l("Analysis report", "分析报告"), pad, 27, body - 140, 17, ink, 600);
        text(levelName(options.level, zh), width - pad, 27, 136, 12, muted, 600, "right");
        text(title, pad, 51, body, 12, muted);
        fill(pad, 64, body, 1, teal);
        y = 75;
        banner();
      }
      async function room(space: number) {
        if (y + space > limit) await flush();
        if (!y) start();
      }
      const line = async (value: string, color = muted) => {
        await room(19);
        text(value, pad + 2, y + 8, body - 4, 12, color);
        y += 19;
      };
      // Keep long notes legible across page breaks. Split on code points
      // before drawing, maintaining the same font and canvas width as line().
      async function field(value: string) {
        for (const paragraph of value.split(/\r\n|\n|\r/)) {
          const chars = Array.from(paragraph.replace(/\s+/g, " "));
          if (!chars.length) await line("");
          let i = 0;
          while (i < chars.length) {
            ctx.font = "400 12px Arial, sans-serif";
            let a = 1, b = chars.length - i;
            while (a < b) {
              const m = Math.ceil((a + b) / 2);
              if (ctx.measureText(chars.slice(i, i + m).join("")).width <= body - 6) a = m;
              else b = m - 1;
            }
            await line(chars.slice(i, i + a).join(""));
            i += a;
          }
        }
      }
      async function table(t: ReportTable) {
        if (!t.rows.length) return;
        for (const part of tableParts(t)) {
          const size = part.columns.length;
          const first = Math.min(210, body * 0.28),
            rest = (body - first) / (size - 1);
          function row(cells: string[], header: boolean) {
            cells.forEach((v, j) => {
              const x = j === 0 ? pad + 7 : pad + first + rest * j - 7;
              text(
                v,
                x,
                y + 10,
                (j ? rest : first) - 14,
                11.5,
                header ? ink : muted,
                header ? 600 : 400,
                j ? "right" : "left",
              );
            });
            y += 20;
          }
          for (let k = 0; k < part.rows.length;) {
            await room(65);
            text(part.name, pad, y + 11, body, 12, teal, 600);
            y += 23;
            fill(pad, y, body, 20, "#eaf0f6");
            row(part.columns, true);
            while (k < part.rows.length && y + 20 <= limit) {
              if (k % 2) fill(pad, y, body, 20, "#f4f7fa");
              row(part.rows[k++], false);
            }
            y += 8;
          }
        }
      }
      for (const unit of file.units) {
        // Each source report starts clean when reports are merged into one PDF.
        await flush();
        unitId = unit.id;
        previous = undefined;
        if (options.level === "file" && options.autoMatrix) {
          const summary = spilloverSources(w, unit.members.map(m => m.sample));
          if (summary.missing) throw Error(l("Auto compensation unavailable", "自动补偿不可用"));
          title = unit.name;
          sampleTitle = l("Auto compensation", "自动补偿");
          start();
          for (const source of summary.sources) {
            await table(spilloverTable(source,false,zh));
            if (source.edited) await table(spilloverTable(source,true,zh));
          }
          if (!options.plots && !options.gates && !options.matrix && !options.gains &&
              !options.acquisition && !chosen.size) {
            done += unit.members.length;
            progress(done,total,title);
            continue;
          }
        }
        for (const member of unit.members) {
          signal.throwIfAborted();
          const s = member.sample;
          progress(done, total, s.name);
          await yieldUI();
          signal.throwIfAborted();
          const specimen = member.specimen?.id ?? s.id;
          if (
            options.breaks === "sample" ||
            (options.breaks === "specimen" && specimen !== previous) ||
            y > limit - 135
          )
            await flush();
          previous = specimen;
          // A page can span multiple specimens. Its running header must
          // identify the report, not the first tube that happened to fit.
          const fileReport = options.level === "file";
          const grouped = fileReport || options.level === "group";
          title = [member.file, !fileReport && member.groupPath, !grouped && member.specimen?.name]
            .filter(Boolean)
            .join("   /   ");
          sampleTitle = well?.caption ?? [
            s.id,
            s.name,
            fileReport && member.groupPath,
            grouped && member.specimen?.name,
            reportPlate(s),
            s.location?.well,
            formatNumber(s.events, 0) + l(" events", " 个事件"),
          ]
            .filter(Boolean)
            .join("   ·   ");
          if (!y) start();
          else banner();
          let values: TextFields = {};
          if (options.acquisition || sourceRequested) {
            try {
              const [subject] = bindSubjects(w, [s.id], await (well ? well.details : sampleDetails)([s.id]));
              values = sourceFields(w, s, subject.record, snapshot);
            } catch {
              if (well || sourceRequested)
                throw Error(l("Cannot read sample fields. Refresh the preview.", "样本字段读取失败，请刷新预览。"));
            }
            signal.throwIfAborted();
          }
          if (options.acquisition)
            await line(
              l("Run ", "采集时间 ") + (values.runTime || "—") + "     ·     " +
              l("Cytometer ", "仪器 ") + (values.cytometer || "—") + "     ·     CytoGlint",
            );
          if (additional.length) {
            const cells: TextFields = { ...values, ...annotationCells(s) };
            for (const [id, en, cn] of additional)
              await field(l(en, cn) + "   ·   " + (cells[id] || "—"));
          }
          if (well) {
            await line(l(
              "Original NCF · Recalculated independently. Excludes edits and saved versions.",
              "原始 NCF · 单独重算，不含编辑及保存版本。",
            ));
          } else if (window.__ncf)
            await line(
              l(
                "Read-only NCF · Recalculated counts may differ from saved values.",
                "只读 NCF · 重算计数可能与保存值不同。",
              ),
            );
          const plots = options.plots
            ? s.plots
                .filter((p) => options.plotNames === null || options.plotNames.includes(p.name))
                .sort((a, b) => a.order - b.order)
            : [];
          const missing: string[] = [];
          const gap = 13,
            perRow = Math.max(1, Math.min(plots.length, options.perRow)),
            box = (body - gap * (perRow - 1)) / perRow;
          const edge = Math.min(box, options.landscape ? 320 : 460);
          const sources: Source[] = [];
          let n = 0;
          for (const plot of plots) {
            signal.throwIfAborted();
            const captured = capture(w, member, plot, tiles, well);
            if (!captured) {
              missing.push(plot.name);
              continue;
            }
            const { source, image, recent, layers } = captured;
            if (!n) await room(edge + 56);
            const x = pad + (box + gap) * n,
              center = x + box / 2;
            const population = s.gates.find((g) => g.id === plot.population_gate_id);
            text(
              plot.name +
                " · " +
                (layers
                  ? l("Layers ", "叠加层 ") + layers
                  : (population?.name ?? l("All events", "全部事件"))),
              center,
              y + 12,
              box - 5,
              12,
              ink,
              600,
              "center",
            );
            const scale = Math.min(box / image.width, edge / image.height);
            ctx.drawImage(
              image,
              center - (image.width * scale) / 2,
              y + 24 + (edge - image.height * scale) / 2,
              image.width * scale,
              image.height * scale,
            );
            image.width = 0;
            const count = population ? population.count : s.events;
            text(
              layers
                ? l("Overlay · See layer statistics separately", "叠加图 · 各层统计请在原图查看")
                : (recent ? l("Recent events", "最近事件") : l("Plot preview", "绘图预览")) +
                    " · " +
                    l("Population ", "群体 ") +
                    formatNumber(count, 0),
              center,
              y + edge + 36,
              box - 4,
              11,
              muted,
              400,
              "center",
            );
            if (!layers) sources.push(source);
            preview.captured.push({ sampleId: s.id, plotId: plot.id });
            preview.plots++;
            if (++n === perRow) {
              n = 0;
              y += edge + 53;
            }
            await yieldUI();
          }
          if (n) y += edge + 53;
          if (options.plots && !plots.length) missing.push(l("No matching plots", "无匹配图"));
          for (const name of missing) {
            preview.missing.push(s.name + " · " + name);
            await line(l("Not captured · ", "未捕获 · ") + name, "#904e0c");
          }
          if (options.plotStats) for (const source of sources) await table(await means(source));
          for (const kind of ["gates", "matrix", "gains"] as const)
            if (options[kind]) {
              const data = reportTable(s, kind, zh);
              if (data?.rows.length) await table(data);
              else if (kind !== "gates")
                await line(
                  (kind === "matrix"
                    ? l("Spillover matrix", "溢出矩阵")
                    : l("Detector gains", "检测器增益")) + " · —",
                );
            }
          y += 12;
          progress(++done, total, s.name);
        }
      }
      await flush();
      if (!pages.length) throw Error(l("No report pages", "无报告页"));
      preview.files.push({ filename: file.filename, pages });
    }
  } finally {
    canvas.width = 0;
  }
  signal.throwIfAborted();
  return preview;
}
