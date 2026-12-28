import { hasFit, viewKey } from "./fit-views";
import { plotFrame } from "./plot-frame";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Download, X } from "lucide-react";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { useI18n } from "./i18n";
import { useExportFolder } from "./ExportFolder";
import type { WriteOutput } from "./export-destination";
import { plotView, recentPlot } from "./bridge";
import { eligibleWindow, validWindow } from "./recent-events";
import { reportPlotIds } from "./report-plot-list";
import { imageFormats, printTiffDpi, printTiffScale, printTiffSize } from "./image-formats";
import { plotPptx, PPTX_MAX_SLIDES, PPTX_MAX_BYTES, type PlotPptxSlide } from "./plot-pptx";
import {
  exportEntries,
  imagePaths,
  imageSampleName,
  verifiedPlot,
  type PlotExportScope,
  type PlotOutput,
} from "./export-plots";
import PlotImageStage, { type Job, type Rendering } from "./PlotImageStage";
import "./styles/PlotExport.css";

type Props = Rendering & {
  session: object;
  scope: PlotExportScope;
  close: () => void;
};
const formats = [...imageFormats, "svg", "pptx"] as const;
type Destination = PlotOutput | "pptx";

function saveImage(data: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(data);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

export default function PlotExport(props: Props) {
  const { session, workspace, scope, close } = props;
  const { locale } = useI18n(),
    zh = locale === "zh-CN";
  const l = (en: string, cn: string) => (zh ? cn : en);
  const outputFolder = useExportFolder(zh, "plots");
  const saving = useRef(false);
  const list = useMemo(() => {
    try {
      return exportEntries(workspace, scope, reportPlotIds(session, workspace));
    } catch {
      return null;
    }
  }, [session, workspace, scope]);
  const rows = list ?? [];
  const [report, onlyReport] = useState(false),
    [folders, folder] = useState(true),
    [well, addWell] = useState(true);
  const [width, resize] = useState(420),
    [multiplier, zoom] = useState(3),
    [tiffPrint, setTiffPrint] = useState(false),
    [format, change] = useState<Destination>("png");
  const printing = format === "tiff" && tiffPrint;
  const scale = printing ? printTiffScale : multiplier;
  // The engine can resolve a minimized base but refuses overlay queries against it.
  // Keep the unavailable row visible and never substitute an unlayered image.
  const unavailable = useMemo(() => {
    const blocked = new Map<string, string>();
    for (const { key, sample, plot } of rows) {
      const fit=props.fitViews?.get(viewKey(sample.id,plot.id));
      if (fit) {
        if (!hasFit(fit)) blocked.set(key,l("Fit unavailable. Refit first.","拟合不可用，请重新拟合"));
      } else if (!plot.visible && props.overlays(sample, plot)) {
        blocked.set(key, l("Restore the overlay plot first", "请先还原叠加图"));
      } else if (
        workspace.plot_views.some(
          (v) =>
            v.id === plot.id &&
            v.sample_id === sample.id &&
            v.data.available === false,
        )
      ) {
        blocked.set(key, l("Plot unavailable", "图不可用"));
      }
    }
    return blocked;
  }, [rows, workspace, props.overlays, props.fitViews, zh]);
  const [checked, select] = useState(
    () =>
      new Set(rows.filter((r) => !unavailable.has(r.key)).map((r) => r.key)),
  );
  const [progress, tick] = useState(""),
    [error, fail] = useState(""),
    [job, render] = useState<Job>();
  const dialog = useRef<HTMLDialogElement>(null),
    all = useRef<HTMLInputElement>(null);
  const current = useRef<AbortController | null>(null);
  const original = useRef(workspace),
    stale = original.current !== workspace || !list;
  const visible = report ? rows.filter((r) => r.report) : rows;
  const available = visible.filter((r) => !unavailable.has(r.key));
  const selected = available.filter((r) => checked.has(r.key));
  const fullLayerNote = selected.some(
    (r) => props.recent(r.plot.id) && props.overlays(r.sample, r.plot),
  );
  const dimensions = useMemo(() => {
    const sizes = new Set<string>();
    const targets = new Map<string, { width: number; height: number }>();
    for (const { sample, plot, key } of selected) {
      const box = { width, height: width };
      const size =
        plot.kind === "spectrum" || props.fitViews?.has(viewKey(sample.id,plot.id))
          ? box
          : plotFrame(box, props.appearance(plot.id), true, true).size;
      if (printing) {
        const target = printTiffSize(size);
        if (!target) return;
        targets.set(key, target);
      }
      sizes.add(Math.round(size.width * scale) + " × " + Math.round(size.height * scale) + " px");
      if (!printing && sizes.size > 1) break;
    }
    const pixels = sizes.size > 1 ? l("Mixed sizes", "多种尺寸") : [...sizes][0] ?? "";
    const first = targets.values().next().value;
    const mm = (n: number) => (n * 25.4 / printTiffDpi).toFixed(1);
    const paper = first && sizes.size === 1 ? mm(first.width) + " × " + mm(first.height) + " mm" : "";
    return { targets, pixels, paper };
  }, [props.appearance, props.fitViews, checked, rows, report, width, scale, printing, zh]);
  const presentation = format === "pptx";
  const vector = presentation || format === "svg" || format === "emf";
  const paths = imagePaths(selected, presentation ? "png" : format, !presentation && folders, well);
  const captions = paths.map(path => path.slice(0, -4));
  const names = new Map(selected.map((r, i) => [r.key, presentation ? String(i + 1) : paths[i]]));
  const busy = !!progress,
    canRun = !busy && !stale && !!dimensions && selected.length > 0;
  const title = l("Export plots", "导出图");
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => {
      current.current?.abort();
      node.close();
    };
  }, []);
  useLayoutEffect(() => {
    if (all.current)
      all.current.indeterminate =
        selected.length > 0 && selected.length < available.length;
    if (stale) current.current?.abort();
  }, [selected.length, available.length, stale]);
  function toggle(keys: string[], on: boolean) {
    if (busy || stale) return;
    const next = new Set(checked);
    for (const k of keys) {
      if (on && !unavailable.has(k)) next.add(k);
      else next.delete(k);
    }
    select(next);
    fail("");
  }
  function dismiss() {
    current.current?.abort();
    if (!saving.current) close();
  }
  async function run(toFolder = false) {
    if (!canRun || current.current) return;
    fail("");
    const control = new AbortController(),
      { signal } = control;
    current.current = control;
    saving.current = toFolder;
    const slides: PlotPptxSlide[] = [];
    const parts: BlobPart[] = [];
    let archiveError: Error | undefined;
    const zip =
      !toFolder && !presentation && selected.length > 1
        ? new Zip((err, part) => {
            if (err) archiveError = err;
            else parts.push(new Uint8Array(part));
          })
        : null;
    let size = 0,
      failed = "",
      tooLarge = false;
    const slideName = (selected.length === 1 ? captions[0] : "CytoGlint-" + selected.length) + ".pptx";
    const generate = async (write?: WriteOutput) => {
      for (const [i, entry] of selected.entries()) {
        signal.throwIfAborted();
        const { sample, plot } = entry;
        failed = sample.name + " · " + plot.name;
        tick(i + 1 + " / " + selected.length + " · " + failed);
        const cached = workspace.plot_views.find(
          (v) => v.sample_id === sample.id && v.id === plot.id,
        );
        let view = verifiedPlot(entry, cached ?? (await plotView(plot.id)));
        signal.throwIfAborted();
        const win = props.fitViews?.has(viewKey(sample.id,plot.id)) || props.overlays(sample, plot)
          ? undefined
          : props.recent(plot.id);
        if (win && eligibleWindow(plot.kind)) {
          const data = await recentPlot(sample.id, plot.id, win);
          signal.throwIfAborted();
          if (!validWindow(view, win, data)) throw Error("Window");
          view = { ...view, data };
        }
        const capture = async (kind:PlotOutput) => {
          signal.throwIfAborted();
          const blob = await new Promise<Blob | undefined>((resolve) => {
            const abort = () => resolve(undefined);
            signal.addEventListener("abort", abort, { once: true });
            render({
              entry,
              view,
              format:kind,
              width,
              scale:presentation ? 3 : vector ? 1 : scale,
              printPixels: dimensions.targets.get(entry.key),
              finish: (b) => {
                signal.removeEventListener("abort", abort);
                resolve(b);
              },
            });
          });
          signal.throwIfAborted();
          render(undefined);
          if (!blob?.size) throw Error("Render");
          return blob;
        };
        if (presentation) {
          const svg = await capture("svg");
          const png = await capture("png");
          size += png.size + svg.size;
          if (size > PPTX_MAX_BYTES) {
            tooLarge = true;
            throw Error("Slide size");
          }
          // Use the actual PNG dimensions, including plot-specific aspect ratios.
          const header = new DataView(await png.slice(0,24).arrayBuffer());
          slides.push({ name:captions[i], svg, png, width:header.getUint32(16), height:header.getUint32(20) });
          continue;
        }
        const blob = await capture(format);
        if (!zip) {
          if (write) await write(blob);
          else saveImage(blob, paths[i]);
          continue;
        }
        size += blob.size + 2048;
        if (size >= 0xff000000 || selected.length >= 65535) {
          tooLarge = true;
          throw Error("ZIP");
        }
        const bytes = new Uint8Array(await blob.arrayBuffer());
        signal.throwIfAborted();
        const file = ["png", "jpeg", "gif"].includes(format)
          ? new ZipPassThrough(paths[i])
          : new ZipDeflate(paths[i], { level: 3 });
        zip.add(file);
        file.push(bytes, true);
        if (archiveError) throw archiveError;
      }
      signal.throwIfAborted();
      if (presentation) {
        const file = await plotPptx(slides);
        signal.throwIfAborted();
        if (write) await write(file);
        else saveImage(file, slideName);
      } else if (zip) {
        zip.end();
        if (archiveError || !parts.length) throw Error("ZIP");
        saveImage(
          new Blob(parts, { type: "application/zip" }),
          "CytoGlint-" + selected.length + "-" + format + ".zip",
        );
      }
    };
    try {
      if (presentation && selected.length > PPTX_MAX_SLIDES) {
        tooLarge = true;
        throw Error("Slides");
      }
      if (toFolder) {
        tick(l("Choose folder…", "选择文件夹…"));
        await outputFolder.save(presentation ? [slideName] : paths, signal, generate);
      } else {
        await generate();
        close();
      }
    } catch {
      zip?.terminate();
      if (!signal.aborted)
        fail(
          tooLarge
            ? presentation
              ? l("PowerPoint too large. Select fewer plots.", "演示文稿过大，请减少图数。")
              : l(
                "ZIP too large. Select fewer plots.",
                "压缩包过大，请减少图数。",
              )
            : failed +
                " · " +
                l(
                  "Export failed. Retry or deselect this plot.",
                  "导出失败，请重试或取消勾选此图。",
                ),
        );
    } finally {
      current.current = null;
      saving.current = false;
      if (toFolder || !signal.aborted) {
        render(undefined);
        tick("");
      }
    }
  }
  return (
    <dialog
      className="ff-preferences plot-export"
      ref={dialog}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          void run();
        }
      }}
    >
      <header>
        <strong>{title}</strong>
        <span className="px-count">
          {selected.length} / {visible.length}
        </span>
        <button aria-label={l("Close", "关闭")} onClick={dismiss}>
          <X size={14} />
        </button>
      </header>
      <fieldset disabled={busy || stale}>
        <div className="px-choices">
          <label>
            {l("Format", "格式")}
            <select
              className="px-format"
              value={format}
              onChange={(e) => {change(e.target.value as Destination); fail("")}}
            >
              {formats.map((f) => (
                <option key={f} value={f}>
                  {f==="pptx" ? "PowerPoint (.pptx)" : f.toUpperCase()}
                </option>
              ))}
            </select>
          </label>
          <label>
            {l("Width", "图宽")}
            <select
              className="px-width"
              value={width}
              onChange={(e) => {resize(Number(e.target.value)); fail("")}}
            >
              {[320, 420, 640, 840].map((n) => (
                <option key={n} value={n}>
                  {n} px
                </option>
              ))}
            </select>
          </label>
          {!vector && (
            <label>
              {l("Scale", "倍率")}
              <select
                className="px-scale"
                value={printing ? "600dpi" : multiplier}
                onChange={(e) => {
                  const print = e.target.value === "600dpi";
                  setTiffPrint(print);
                  if (!print) zoom(Number(e.target.value));
                  fail("");
                }}
              >
                {[1, 2, 3, 4, 6].map((n) => (
                  <option key={n} value={n}>
                    {n}×
                  </option>
                ))}
                {format === "tiff" && <option value="600dpi">{printTiffDpi} dpi</option>}
              </select>
            </label>
          )}
          <small className={printing ? "px-paper" : undefined}>
            {format === "emf"
              ? l("Vector · approximate transparency", "矢量 · 透明度按底色近似")
              : presentation
                ? l("One plot per slide", "每张图一页")
                : format === "svg"
                  ? l("Vector graphics", "矢量图")
                  : dimensions?.pixels}
            {dimensions?.paper && <span>{dimensions.paper}</span>}
          </small>
        </div>
        <div className="px-options">
          {!scope.items && (
            <label>
              <input
                type="checkbox"
                className="px-report"
                checked={report}
                onChange={(e) => onlyReport(e.target.checked)}
              />
              {l("Report plots only", "仅样本报告中的图")}
            </label>
          )}
          {!presentation && rows.length > 1 && (
            <label>
              <input
                type="checkbox"
                className="px-folders"
                checked={folders}
                onChange={(e) => folder(e.target.checked)}
              />
              {l("Group by sample", "按样本分目录")}
            </label>
          )}
          {rows.some((r) => r.sample.location?.well) && (
            <label>
              <input
                type="checkbox"
                checked={well}
                onChange={(e) => addWell(e.target.checked)}
              />
              {l("Include well", "包含孔位")}
            </label>
          )}
        </div>
        <div className="px-files">
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    ref={all}
                    disabled={!available.length}
                    type="checkbox"
                    aria-label={l("Select all", "全选")}
                    checked={
                      !!selected.length && selected.length === available.length
                    }
                    onChange={(e) =>
                      toggle(
                        available.map((r) => r.key),
                        e.target.checked,
                      )
                    }
                  />
                </th>
                <th>{l("Sample", "样本")}</th>
                <th>{l("Plot", "图")}</th>
                <th>{presentation ? l("Slide","页码") : l("File", "文件")}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map(({ key, sample: s, plot: p }) => (
                <tr
                  key={key}
                  data-sample-id={s.id}
                  data-plot-id={p.id}
                  aria-disabled={unavailable.has(key) || undefined}
                  onClick={() => {
                    if (!unavailable.has(key)) toggle([key], !checked.has(key));
                  }}
                >
                  <td>
                    <input
                      type="checkbox"
                      disabled={unavailable.has(key)}
                      checked={!unavailable.has(key) && checked.has(key)}
                      aria-label={s.name + " · " + p.name}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => toggle([key], e.target.checked)}
                    />
                  </td>
                  <td title={s.name}>
                    {s.location?.well && s.location.well + " · "}
                    {imageSampleName(s)}
                  </td>
                  <td title={p.name}>
                    {p.name}
                    {!p.visible && <small>{l("Minimized", "已最小化")}</small>}
                  </td>
                  <td title={unavailable.get(key) ?? names.get(key)}>
                    <bdi>{unavailable.get(key) ?? names.get(key) ?? "—"}</bdi>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!visible.length && (
            <p className="px-empty">
              {report
                ? l(
                    "No report plots for this selection.",
                    "当前选择没有样本报告图。",
                  )
                : l("No plots", "没有可导出的图")}
            </p>
          )}
        </div>
      </fieldset>
      <footer>
        <span role={error || stale || !dimensions ? "alert" : "status"}>
          {stale
            ? l(
                "Selection changed. Reopen Export plots.",
                "选择已改变，请重新打开导出图。",
              )
            : !dimensions
              ? l("600 dpi exceeds 6,000 px. Reduce width.", "600 dpi 超出 6,000 像素上限，请减小图宽。")
              : error ||
              progress ||
              [
                presentation ? "PowerPoint · " + selected.length : selected.length > 1 ? "ZIP · " + selected.length : "",
                visible.length > available.length
                  ? l(
                      visible.length - available.length + " unavailable",
                      "不可导出 " + (visible.length - available.length) + " 张",
                    )
                  : "",
                fullLayerNote
                  ? l("Overlays use full populations", "叠加图按完整群体显示")
                  : "",
              ]
                .filter(Boolean)
                .join(" · ")}
        </span>
        <button className="secondary px-cancel" onClick={dismiss}>
          {l("Cancel", "取消")}
        </button>
        {outputFolder.button(!canRun, () => void run(true))}
        <button className="px-start" onClick={() => void run()} disabled={!canRun}>
          <Download size={13} />
          {l("Export", "导出")}
        </button>
      </footer>
      {outputFolder.view}
      {job && <PlotImageStage key={job.entry.key + ":" + job.format} settings={props} job={job} />}
    </dialog>
  );
}
