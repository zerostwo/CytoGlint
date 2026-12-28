import { useCallback, useState } from "react";
import { useI18n } from "./i18n";
import { plotScale, minimumTile, maximumTile } from "./view-scale";
export type PlotScale = ReturnType<typeof plotScale>;

// Automatic columns can resize without a window resize, for example when a
// side panel opens. Track just the active tile's border box in auto mode.
export function usePlotWidth() {
  const [width, setWidth] = useState(0);
  const observe = useCallback((tile: HTMLElement | null) => {
    if (!tile) return;
    const measure = () => setWidth(tile.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(tile, { box: "border-box" });
    return () => observer.disconnect();
  }, []);
  return { width, observe };
}

export function PlotSize({ scale, resize, disabled }: {
  scale: PlotScale;
  resize: (px: number) => void;
  disabled: boolean;
}) {
  const zh = useI18n().locale === "zh-CN";
  const title = zh ? "图大小" : "Plot size";
  const auto = zh ? "自动" : "Auto";
  const reset = zh ? "恢复自动大小" : "Restore automatic plot size";
  const { manual, percent, pixels, thumb, larger, smaller } = scale;
  const caption = manual ? percent + "% ↺" : auto + (pixels ? " " + percent + "%" : "");
  const detail = (manual ? "" : auto + " · ") + (pixels ? percent + "% · " + pixels + " px" : "");
  return (
    <div className="tile-scale" role="group" aria-label={title}>
      <span>{title}</span>
      <input type="range" aria-label={title} min={minimumTile} max={maximumTile} step="1"
        value={thumb} aria-valuetext={pixels ? detail : auto} title={pixels ? detail : auto}
        disabled={disabled} onChange={event => resize(Number(event.target.value))}
        onKeyDown={event => {
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          const increase = event.key === "ArrowUp" || event.key === "ArrowRight";
          if (!increase && event.key !== "ArrowDown" && event.key !== "ArrowLeft") return;
          event.preventDefault();
          event.stopPropagation();
          const next = increase ? larger : smaller;
          if (next !== undefined) resize(next);
        }} />
      <button type="button" aria-label={reset} title={reset} disabled={disabled || !manual}
        onClick={() => resize(0)}>{caption}</button>
    </div>
  );
}
