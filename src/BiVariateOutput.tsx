import { formatNumber } from "./display-number";
import { StatisticsCopyHeader } from "./statistics-copy";
import { gridSummary, gridTSV, type GridContext } from "./bivariate-statistics";
import { gridStatisticsImage } from "./grid-statistics-image";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { createPortal } from "react-dom";
import { type BiVariatePreview } from "./bivariate-compensation";
import { copyStatisticsImage, writePlotImage, type CopyMode } from "./plot-clipboard";
import { navigatePlotOutput, PlotOutputItems } from "./PlotShare";
import { outputPosition } from "./plot-output-position";
import { plotLayers, renderPlot } from "./plot-paint";
import type { PlotFormat } from "./plot-format";

type Target = {
  panel: HTMLElement;
  preview: BiVariatePreview;
  raw?: BiVariatePreview;
  name: string;
  title: string;
  pair: string;
  x: number;
  y: number;
};

// The workspace's active plot is unrelated to the panel under this menu.
// Only the same accepted result and raw series may be shared.
export function useBiVariateOutput(
  preview: BiVariatePreview | undefined,
  raw: BiVariatePreview | undefined,
  context: GridContext,
  zh: boolean,
  format: PlotFormat,
  copyBorder: boolean,
) {
  const { sample } = context;
  const withHeader = useContext(StatisticsCopyHeader);
  const border = copyBorder ? format : undefined;
  const [target, show] = useState<Target>();
  const [message, inform] = useState("");
  const revision = useRef(0);
  useLayoutEffect(() => () => { revision.current++; }, [preview, raw, format, copyBorder, zh, sample]);
  const popup = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const opened = target && preview === target.preview && raw === target.raw ? target : undefined;
  const stats = opened && gridSummary(opened.preview, opened.pair, context, opened.title, !!opened.raw, zh);
  const label = zh ? "复制或保存图" : "Copy or save plot";
  const unavailable = zh ? "请等待本图更新完成" : "Wait for this plot to finish updating";
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => inform(""), 2800);
    return () => window.clearTimeout(timer);
  }, [message]);

  const close = () => {
    show(undefined);
    opened?.panel.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (!opened) {
      if (target) show(undefined);
      return;
    }
    const menu = popup.current!;
    const { x, y } = opened;
    const pos = outputPosition(
      { left: x, right: x, top: y, bottom: y },
      menu.offsetWidth,
      menu.scrollHeight + 2,
      innerWidth,
      innerHeight,
      false,
    );
    Object.assign(menu.style, {
      left: pos.left + "px",
      top: pos.top + "px",
      maxHeight: pos.maxHeight + "px",
    });
    navigatePlotOutput(menu, "Home");
    const outside = (event: Event) => {
      if (!menu.contains(event.target as Node)) show(undefined);
    };
    const resize = () => show(undefined);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", resize);
    };
  }, [opened, target]);

  const share = async (mode: CopyMode, item = opened, invertHeader = false) => {
    if (!item || pending.current || mode === "channels") return;
    const tile = item.panel.querySelector<HTMLElement>(".bi-thumbnail");
    const layers = plotLayers(tile);
    close();
    if (
      !tile?.isConnected ||
      item.preview !== preview ||
      item.raw !== raw ||
      item.panel.dataset.frame !== "current" ||
      item.panel.dataset.bivariatePair !== item.pair ||
      layers?.list.length !== (raw ? 3 : 2)
    ) {
      inform(unavailable);
      return;
    }
    pending.current = true;
    inform("");
    try {
      if (mode === "with-stats" || mode === "pptx-stats" || mode === "text") {
        if (!stats || item !== opened) {
          inform(unavailable);
          return;
        }
        const name = item.name + (zh ? " - 预览统计" : " - Preview statistics");
        if (mode === "text") {
          const tsv = gridTSV(stats, zh, invertHeader ? !withHeader : withHeader);
          try {
            await navigator.clipboard.writeText(tsv);
            inform(zh ? "已复制预览统计" : "Preview statistics copied");
          } catch {
            const a = document.createElement("a");
            const url = URL.createObjectURL(
              new Blob([tsv], { type: "text/tab-separated-values;charset=utf-8" }),
            );
            a.href = url;
            a.download = name.replace(/[\\/:*?"<>|]/g, "_") + ".tsv";
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 60000);
            inform(zh ? "剪贴板不可用，已下载 TSV" : "Clipboard unavailable. Downloaded TSV");
          }
        } else {
          const scene = gridStatisticsImage(layers, stats, format, zh);
          if (mode === "pptx-stats") {
            inform(await writePlotImage(scene, "pptx", name, zh));
          } else {
            const token = revision.current;
            const current = () => token === revision.current && tile.isConnected &&
              item.panel.dataset.frame === "current" && item.panel.dataset.bivariatePair === item.pair;
            const image = renderPlot(scene, 3, border);
            if (!image) throw Error(unavailable);
            inform(await copyStatisticsImage(Promise.resolve({ scene, image }), name, zh, border, current));
          }
        }
      } else inform(await writePlotImage(tile, mode, item.name, zh, border));
    } catch {
      inform(zh ? "无法导出，请重试" : "Could not export. Retry.");
    } finally {
      pending.current = false;
    }
  };

  function fromPanel(panel: HTMLElement, title: string, x: number, y: number): Target | undefined {
    const pair = panel.dataset.bivariatePair;
    if (!preview || !pair || panel.dataset.frame !== "current") return;
    return { preview, raw, pair, title, panel, name: sample + " - " + title, x, y };
  }
  const actions = (title: string, available: boolean) => ({
    onContextMenu: (e: MouseEvent<HTMLElement>) => {
      if ((e.target as Element).closest("input,button,label,.bivariate-quick-direction")) return;
      e.preventDefault();
      if (!preview || !available) {
        inform(unavailable);
        return;
      }
      show(fromPanel(e.currentTarget, title, e.clientX, e.clientY));
    },
    onKeyDownCapture: (e: KeyboardEvent<HTMLElement>) => {
      if (e.target !== e.currentTarget) return;
      const copy = (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "c";
      if (!copy && !(e.shiftKey && e.key === "F10") && e.key !== "ContextMenu") return;
      e.preventDefault();
      e.stopPropagation();
      if (!preview || !available) {
        inform(unavailable);
        return;
      }
      const { left, top } = e.currentTarget.getBoundingClientRect();
      const item = fromPanel(e.currentTarget, title, left + 12, top + 20);
      if (!item) return;
      if (copy) share("image", item);
      else show(item);
    },
  });
  const choices = {
    image: true,
    stats: !!stats,
    zh,
    share: (mode: CopyMode, invert?: boolean) => void share(mode, opened, invert),
  };
  const menu =
    opened &&
    createPortal(
      <div
        className="plot-share-menu bi-image-menu"
        ref={popup}
        role="menu"
        aria-label={label}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            close();
          } else if (e.key === "Tab") close();
          else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) {
            e.preventDefault();
            navigatePlotOutput(e.currentTarget, e.key);
          }
        }}
      >
        {stats && (
          <div className="bi-copy-caption">
            {zh ? "预览" : "Preview"} {formatNumber(stats.window, 0)} · {zh ? "群体" : "Population"}{" "}
            {formatNumber(stats.population, 0)}
          </div>
        )}
        <PlotOutputItems group="copy" {...choices} />
        <PlotOutputItems group="save" {...choices} />
      </div>,
      document.body,
    );
  return {
    actions,
    menu,
    feedback: message && (
      <span role="status" className="bi-image-status">
        {message}
      </span>
    ),
  };
}
