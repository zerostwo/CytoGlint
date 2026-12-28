import { useState } from "react";
import { ArrowRight } from "lucide-react";
import NumberField from "./NumberField";
import { gainFromDrag } from "./post-gain";
import { gainText } from "./gain-indicator";

export type PeakPair = { start: number; end: number };

// Use full data coordinates, independent of the tick label multiplier.
// Keep the draft local. Align only changes the factor in the preview.
export function PeakAlignment({ gain, drag, disabled, setFactor, zh }: {
  gain: number;
  drag?: PeakPair;
  disabled: boolean;
  setFactor: (gain: string) => void;
  zh: boolean;
}) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const source = drag ? String(drag.start) : from;
  const target = drag ? String(drag.end) : to;
  const next = gainFromDrag(gain, Number(source), Number(target));
  const invalid = !!source && !!target && !next;
  const unavailable = disabled || !next || next === gain;
  const hint = invalid
    ? zh ? "峰值须同号且非零，所得倍数须为有限正数" : "Use nonzero peaks of the same sign and a finite positive factor"
    : zh ? "用当前峰值和目标值预览后增益，输入完整数值" : "Preview gain using full current and target peak values";
  return <form className="pg-align" aria-label={zh ? "峰值对齐" : "Peak alignment"} title={hint}
    onSubmit={e => {
      e.preventDefault();
      if (!unavailable && next) setFactor(String(next));
    }}>
    <span className="pg-align-caption" aria-live={drag ? "off" : "polite"}>
      {invalid ? (zh ? "需同号、非零且倍数有效" : "Check sign, zero and range")
        : next ? (zh ? "目标倍数" : "Target gain") + " ×" + gainText(next)
        : zh ? "峰值对齐 · 输入完整数值" : "Align peaks · Use full values"}
    </span>
    <NumberField value={source} peer={target} disabled={disabled} type="number" step="any"
      aria-label={zh ? "当前峰值" : "Current peak"} placeholder={zh ? "当前峰值" : "Peak"}
      aria-invalid={invalid} onChange={e => setFrom(e.target.value)}/>
    <ArrowRight size={13} aria-hidden="true"/>
    <NumberField value={target} peer={source} disabled={disabled} type="number" step="any"
      aria-label={zh ? "目标峰值" : "Target peak"} placeholder={zh ? "目标峰值" : "Target"}
      aria-invalid={invalid} onChange={e => setTo(e.target.value)}/>
    <button type="submit" disabled={unavailable}
      title={next ? hint + " · ×" + gainText(next) : hint}>{zh ? "对齐" : "Align"}</button>
  </form>;
}
