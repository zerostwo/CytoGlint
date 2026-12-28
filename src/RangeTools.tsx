import { ChevronDown, Move, ZoomIn, ZoomOut } from "lucide-react";
import { useI18n } from "./i18n";
import type { RangeCommand, ViewTool } from "./range-actions";

// Toolbar and plot context menu share the same modes and pointer behavior.
export function RangeTools({
  current, onSelect, menu, disabled, limits,
}: {
  limits?: React.ReactNode;
  current?: ViewTool;
  onSelect: (mode: RangeCommand) => void;
  menu?: boolean;
  disabled?: boolean;
}) {
  const zh = useI18n().locale === "zh-CN";
  const buttons = [
    ["pan", Move, zh ? "平移" : "Pan", "Ctrl+M",
      zh ? "拖动本样本任一图或单轴平移" : "Drag any plot or axis in this sample"],
    ["in", ZoomIn, zh ? "放大" : "Zoom in", "Ctrl++",
      zh ? "框选或点击本样本任一图或单轴放大" : "Drag or click any plot or axis in this sample"],
    ["out", ZoomOut, zh ? "缩小" : "Zoom out", "Ctrl+−",
      zh ? "点击本样本任一图或单轴，范围扩大 20%" : "Click any plot or axis in this sample to widen by 20%"],
  ] as const;
  const centered = zh ? "居中缩放" : "Centered zoom";
  const render = ([mode, Icon, label, key, hint]: typeof buttons[number]) => (
        <button
          type="button"
          key={mode}
          data-range-tool={mode}
          data-axis-zoom={menu || mode === "pan" ? undefined : mode}
          className={menu ? undefined : "button compact range-icon"}
          disabled={disabled}
          title={label + " · " + key + " · " + hint + " · Esc"}
          aria-label={label}
          aria-pressed={current === mode}
          onClick={() => onSelect(mode)}
        >
          <Icon size={14} />
        </button>
  );
  return (
    <>
      {limits?<>{render(buttons[1])}{render(buttons[2])}{limits}{render(buttons[0])}</>:buttons.map(render)}
      {!menu && (
        <label className="range-presets" title={centered}>
          <ChevronDown size={13} aria-hidden />
          <select aria-label={centered} value="" disabled={disabled}
            onChange={e => {
              const value = e.target.value;
              if (value === "center-in" || value === "center-out") onSelect(value);
            }}>
            <option value="" disabled>{centered}</option>
            <option value="center-in">{zh ? "居中放大" : "Zoom in at center"} · 2×</option>
            <option value="center-out">{zh ? "居中缩小" : "Zoom out at center"} · ½×</option>
          </select>
        </label>
      )}
    </>
  );
}
