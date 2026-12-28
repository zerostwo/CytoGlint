import { useLayoutEffect, useRef } from "react";
import { Clipboard, Copy, CopyPlus, Download, Grid3X3, ImageDown, ListFilter, Shapes, SlidersHorizontal } from "lucide-react";
import { heatSwatch, palettes, type HeatOptions } from "./heat-map";
import type { Label } from "./batch-data";
import { heatFormats, type HeatFormat } from "./heat-output";

export type HeatAction = "image" | "copy" | "csv" | "vector" | HeatFormat;
export default function HeatMapMenu({
  x,
  y,
  disabled,
  l,
  close,
  run,
  duplicate,
  gates,
  showGates,
  stat,
  statistics,
}: {
  statistics?: {
    trigger: HTMLButtonElement;
    items: { index: number; name: string; available: boolean }[];
    copy: (index?: number) => void;
  };
  x: number;
  y: number;
  disabled: boolean;
  l: Label;
  close: () => void;
  run: (action: HeatAction) => void;
  duplicate?: () => void;
  gates: boolean;
  showGates?: () => void;
  stat?: {
    label: string;
    cfg: HeatOptions;
    names: Record<HeatOptions["palette"], string>;
    edit?: () => void;
    change: (palette: HeatOptions["palette"]) => void;
    grid?: () => void;
    well?: string;
    value?: () => void;
  };
}) {
  const ref = useRef<HTMLDivElement>(null);
  const buttons = () => Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? []);
  const trigger = statistics?.trigger;
  useLayoutEffect(() => {
    const menu = ref.current!;
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = Math.max(4, Math.min(x, innerWidth - width - 4)) + "px";
    menu.style.top = Math.max(4, Math.min(y, innerHeight - height - 4)) + "px";
    const dismiss = (e: Event) => {
      if (!(e.target instanceof Node && (menu.contains(e.target) || trigger?.contains(e.target)))) close();
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    (buttons()[0] ?? menu).focus({ preventScroll: true });
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [x, y, close, trigger]);
  return (
    <div
      ref={ref}
      role="menu"
      tabIndex={-1}
      className="bt-heat-menu"
      aria-label={statistics ? l("Copy options", "复制选项") : l("Heat map", "热图")}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        const items = buttons();
        if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "c") {
          e.preventDefault();
          e.stopPropagation();
          if (!disabled && !e.repeat) run(e.shiftKey ? "copy" : "image");
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
        if (items.length && ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
          e.preventDefault();
          e.stopPropagation();
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          const next =
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? items.length - 1
                : (index + items.length + (e.key === "ArrowDown" ? 1 : -1)) % items.length;
          items[next].focus();
        }
      }}
    >
      {statistics && (
        <>
          <button role="menuitem" disabled={disabled}
            title={l("All visible statistics as plate grids", "按孔板矩阵复制所有可见指标")}
            onClick={() => statistics.copy()}>
            <Grid3X3 size={14} />
            {l("Copy statistics", "复制统计量")}
          </button>
          {statistics.items.length > 1 && statistics.items.map(({ index, name, available }) => (
            <button key={index} role="menuitem" data-heat-copy-grid={index}
              title={l("Copy plate grid", "复制孔板矩阵") + " · " + name}
              disabled={disabled || !available} onClick={() => statistics.copy(index)}>
              <Grid3X3 size={14} />
              <span>{name}</span>
            </button>
          ))}
          <hr />
        </>
      )}
      <button
        role="menuitem"
        aria-keyshortcuts="Control+C Meta+C"
        disabled={disabled}
        onClick={() => run("image")}
      >
        <Copy size={14} />
        {l("Copy image", "复制图片")}
        <kbd aria-hidden="true">Ctrl/⌘ C</kbd>
      </button>
      <button
        role="menuitem"
        aria-keyshortcuts="Control+Shift+C Meta+Shift+C"
        disabled={disabled}
        onClick={() => run("copy")}
      >
        <Clipboard size={14} />
        {l("Copy table", "复制表格")}
        <kbd aria-hidden="true">Ctrl/⌘ ⇧ C</kbd>
      </button>
      <button role="menuitem" disabled={disabled} onClick={() => run("vector")} title="SVG + PNG">
        <Shapes size={14} />
        {l("Copy vector plot", "复制矢量图")}
      </button>
      {!statistics && (
        <>
          <button role="menuitem" disabled={!duplicate} onClick={duplicate}>
            <CopyPlus size={14} />
            {l("Duplicate heat map", "复制热图窗口")}
          </button>
          {stat && (
            <>
              <hr />
              <button
                role="menuitem"
                disabled={!stat.edit}
                onClick={stat.edit}
                aria-label={l("Edit statistic", "编辑统计量")}
                title={l("Edit statistic", "编辑统计量") + " · " + stat.label}
              >
                <SlidersHorizontal size={14} />
                <span>{stat.label}</span>
              </button>
              <div className="bt-heat-palette" role="group" aria-label={l("Palette", "配色")}>
                {(Object.keys(palettes) as HeatOptions["palette"][]).map((key) => (
                  <button
                    key={key}
                    role="menuitemradio"
                    aria-checked={key === stat.cfg.palette}
                    aria-label={stat.names[key]}
                    title={stat.names[key]}
                    onClick={() => stat.change(key)}
                  >
                    <i style={{ backgroundImage: heatSwatch(key, stat.cfg.mode) }} />
                  </button>
                ))}
              </div>
              <button role="menuitem" disabled={disabled || !stat.grid} onClick={stat.grid}>
                <Grid3X3 size={14} />
                {l("Copy plate grid", "复制孔板矩阵")}
              </button>
              {stat.well && (
                <button role="menuitem" disabled={disabled || !stat.value} onClick={stat.value}>
                  <Clipboard size={14} />
                  {l("Copy value", "复制数值")} · {stat.well}
                </button>
              )}
            </>
          )}
          <hr />
          <div className="bt-heat-caption">
            <ImageDown size={14} />
            {l("Save image as", "图片另存为")}
          </div>
          <div className="bt-heat-formats">
            {heatFormats.map((format) => (
              <button key={format} role="menuitem" disabled={disabled} onClick={() => run(format)}
                title={format === "pptx" ? l("Save PowerPoint", "保存 PowerPoint") : undefined}>
                {format.toUpperCase()}
              </button>
            ))}
          </div>
          <button role="menuitem" disabled={disabled} onClick={() => run("csv")}>
            <Download size={14} />
            {l("Save CSV", "保存 CSV")}
          </button>
          {showGates && (
            <>
              <hr />
              <button role="menuitem" onClick={showGates}>
                <ListFilter size={14} />
                {gates ? l("Hide gates", "隐藏门列表") : l("Show gates", "显示门列表")}
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}
