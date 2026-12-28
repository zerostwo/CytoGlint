import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import type { PlotView, Sample } from "./types";
import { windowList } from "./plot-windows";
import "./styles/MaximizedPlotNav.css";

type Props = {
  compact?:boolean;
  samples: Sample[];
  views: PlotView[];
  current: string;
  disabled: boolean;
  zh: boolean;
  activate: (id: string) => void;
  position: (s: Sample) => string;
};

export default function MaximizedPlotNav({ samples, views, current, disabled, zh, activate, position, compact }: Props) {
  const windows = views.length ? windowList(samples, views) : [];
  const index = windows.findIndex(w => w.plot.id === current);
  if (index < 0 && !compact) return null;
  const labels = windows.map(({ sample, plot }, i) => {
    const gate = sample.gates.find(g => g.id === plot.population_gate_id);
    return ["#" + (i + 1), position(sample), sample.name, plot.name, gate?.name].filter(Boolean).join(" · ");
  });
  const step = (n: -1 | 1) => {
    const target = index < 0 ? undefined : windows[index + n];
    const Icon = n < 0 ? ChevronLeft : ChevronRight;
    const label = n < 0 ? (zh ? "上一张图" : "Previous plot") : zh ? "下一张图" : "Next plot";
    return <button type="button" data-studio-step={compact?n:undefined} className={compact?"button compact":"icon-button " + (n < 0 ? "tile-previous" : "tile-next")}
      disabled={disabled || !target} aria-label={label}
      title={target ? label + " · " + labels[index + n] : label + (index < 0 ? (zh?" · 请先最大化图":" · Maximize a plot first"):"")}
      onClick={() => target && activate(target.plot.id)}>
      <Icon size={14}/>
    </button>;
  };
  return <>
    {step(-1)}
    {!compact && windows.length > 1 && (
      <label className="tile-jump" title={labels[index]}>
        <span aria-hidden="true">{index+1}/{windows.length}</span><ChevronDown aria-hidden="true" size={11}/>
        <select aria-label={zh ? "切换已打开的图" : "Switch open plot"} value={current} disabled={disabled}
          onChange={e => { if (!disabled) activate(e.currentTarget.value); }}>
          {windows.map(({plot},i) => <option key={plot.id} value={plot.id}>{labels[i]}</option>)}
        </select>
      </label>
    )}
    {step(1)}
  </>;
}
