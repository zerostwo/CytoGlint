import { useState } from "react";
import { Bold, ChevronRight, Italic, RotateCcw } from "lucide-react";
import { useI18n } from "./i18n";
import { allowsGateLabel, fontFamilies, plotFont, type PlotFormat } from "./plot-format";
import { gateAppearance, inheritGateAppearance, type GateAppearance } from "./gate-appearance";
import { formatNumber, styleNumberOptions } from "./display-number";
import { formatAvailableNumber } from "./availability";
import type { GateStyle } from "./GateStyle";
import type { GeometricGate } from "./types";

export function GateLabelOptions({ gate, format, draft, ink, change }: {
  gate: GeometricGate;
  format: PlotFormat;
  draft: GateStyle;
  ink: string;
  change: (next: GateStyle) => void;
}) {
  const zh = useI18n().locale === "zh-CN";
  const [open, expand] = useState(false);
  const label = zh ? "标签与线条" : "Label and line";
  const reset = zh ? "标签与线条跟随图形" : "Inherit label and line from plot";
  const text = zh ? "文字颜色" : "Text color";
  const base = gateAppearance(format, ink);
  const style = gateAppearance(format, ink, draft);
  const mode = draft.text === undefined ? "" : draft.text === "gate" ? "gate" : "custom";
  const preview = [
    allowsGateLabel(format, "name") && draft.name !== false && gate.name,
    allowsGateLabel(format, "percent") && draft.percent !== false &&
      formatAvailableNumber(gate.percent_parent, gate.available, style.digits, "%"),
  ].filter(Boolean).join(" · ");
  function edit<K extends keyof GateAppearance>(key: K, value: GateAppearance[K]) {
    const next = { ...draft };
    if (value === undefined) delete next[key];
    else Object.assign(next, { [key]: value });
    change(next);
  }
  function numeric(key: "size" | "lineWidth" | "digits", label: string, values: number[]) {
    const value = draft[key];
    const unit = key === "size" ? " pt" : "";
    const options = styleNumberOptions(values, value ?? base[key], unit);
    return <select aria-label={label} name={key} value={value ?? ""}
      onChange={e => edit(key, e.target.value === "" ? undefined : Number(e.target.value))}>
      <option value="">{zh ? "图" : "Plot"} · {formatNumber(base[key])}</option>
      {options.map(o => <option key={o.value} value={o.value} title={o.title}>{o.label}</option>)}
    </select>;
  }
  return <section className="gate-caption">
    <button type="button" className="gate-caption-toggle" aria-expanded={open} onClick={() => expand(!open)}>
      <ChevronRight size={14} />{label}
    </button>
    {open && <>
      <div className="gate-caption-type">
        <select aria-label={zh ? "字体" : "Font"} name="font" value={draft.font ?? ""}
          onChange={e => edit("font", e.target.value || undefined)}>
          <option value="">{zh ? "图" : "Plot"} · {base.font}</option>
          {fontFamilies.map(f => <option key={f} value={f}>{f}</option>)}
        </select>
        {numeric("size", zh ? "字号 (pt)" : "Size (pt)", [6, 7, 8, 8.25, 9, 10, 11, 12, 14, 16, 18, 20])}
        {(["bold", "italic"] as const).map(key => {
          const title = key === "bold" ? (zh ? "加粗" : "Bold") : (zh ? "斜体" : "Italic");
          return <button key={key} type="button" aria-label={title} title={title}
            aria-pressed={style[key]} onClick={() => edit(key, !style[key])}>
            {key === "bold" ? <Bold size={13}/> : <Italic size={13}/>}
          </button>;
        })}
      </div>
      <div className="gate-caption-color">
        <label>{text}
          <select name="text" value={mode} onChange={e =>
            edit("text", e.target.value === "custom" ? style.text : e.target.value || undefined)}>
            <option value="">{zh ? "跟随图形" : "From plot"}</option>
            <option value="gate">{zh ? "跟随门色" : "Gate color"}</option>
            <option value="custom">{zh ? "自定义" : "Custom"}</option>
          </select>
        </label>
        {mode === "custom" && <input type="color" aria-label={zh ? "自定义文字颜色" : "Custom text color"}
          value={style.text} onChange={e => edit("text", e.target.value)}/>}
      </div>
      <div className="gate-caption-values">
        <label>{zh ? "线宽" : "Line"}{numeric("lineWidth", zh ? "线宽" : "Line width", [0.5, 1, 1.5, 2, 2.5, 3, 4])}</label>
        <label>{zh ? "小数位" : "Decimals"}{numeric("digits", zh ? "小数位" : "Decimals", [0, 1, 2, 3, 4])}</label>
      </div>
      <div className="gate-caption-preview">
        <output title={preview} style={{ font: plotFont(style), color: style.text,
          background: format.background, borderLeft: style.lineWidth + "px solid " + ink }}>
          {preview}
        </output>
        <button type="button" title={reset} aria-label={reset} onClick={() => change(inheritGateAppearance(draft))}>
          <RotateCcw size={13}/>
        </button>
      </div>
    </>}
  </section>;
}
