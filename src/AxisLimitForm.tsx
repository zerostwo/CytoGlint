import { useLayoutEffect, useState } from "react";
import type { AxisRanges, PlotData, PlotState, PlotAxisChange, Sample } from "./types";
import {
  axisDialogPlan,
  belowChanged,
  rangeChanged,
  startBelow,
  fullLimits,
  limitHint,
  rangeProblem,
  startLimits,
  switchUnits,
  typeLimit,
  type AxisDraft,
} from "./axis-limits";
import { useI18n } from "./i18n";
import { maxBelowZero } from "./axis-preview";
import { resetHint } from "./axis-reset";
import { RotateCcw, Undo2 } from "lucide-react";
import NumberField from "./NumberField";

type Axis = keyof AxisRanges;

export default function AxisLimitForm({
  plot,
  sample,
  data,
  axis,
  labels,
  profileAxis,
  zh,
  onDraft,
  cancel,
  apply,
}: {
  plot: PlotState;
  sample: Sample;
  data: PlotData;
  axis: Axis;
  labels: Record<Axis, string>;
  profileAxis?: boolean;
  zh: boolean;
  onDraft: (pending: boolean) => void;
  cancel: () => void;
  apply: (stay: boolean, next?: AxisRanges, edit?: PlotAxisChange) => void;
}) {
  const [draft, setDraft] = useState(() => ({
    x: startLimits(plot, "x", data.raw_bounds),
    y: startLimits(plot, "y", data.raw_bounds),
  }));
  const axes: Axis[] = profileAxis ? ["x"] : ["x", "y"];
  const { t } = useI18n();
  const [below, setBelow] = useState(() => ({
    x: startBelow(plot, "x"),
    y: startBelow(plot, "y", profileAxis),
  }));
  const [reset, stageReset] = useState<Partial<Record<Axis,boolean>>>({});
  const editing = axes.find(a => reset[a] || belowChanged(below[a]));
  const shared = !!below.x && !!below.y && plot.settings.x === plot.settings.y;
  const plan = axisDialogPlan(plot,draft,!!profileAxis,below,reset);
  const {dirty} = plan;
  const problem = plan.invalidBi
    ? plan.invalidBi.toUpperCase() + " · " + (zh ? "请输入 0 至 2,147,483,647 的整数" : "Enter an integer from 0 to 2,147,483,647")
    : plan.invalid ? plan.invalid.toUpperCase() + " · " + limitHint(plan.issue,zh) : "";
  const pending = dirty || !!problem;
  useLayoutEffect(() => onDraft(pending), [onDraft, pending]);
  const proceed = (stay: boolean) => {
    if (problem) return;
    if (!dirty) { if (!stay) cancel(); return; }
    const next = plan.resolve(data);
    if (next) apply(stay, next.ranges, next.edit);
  };
  const nextStep = shared && editing
    ? zh ? "同一通道的两轴共用零以下值" : "Both axes share this channel’s Below Zero Value."
    : "";
  return (
    <form
      className="axis-limits" noValidate
      onSubmit={(event) => {
        event.preventDefault();
        proceed(false);
      }}
    >
      {axes.map((a) => {
        const row = draft[a];
        const update = (next: AxisDraft) => setDraft({ ...draft, [a]: next });
        const counts = a === "y" && plot.kind === "histogram";
        const lower = row.factor === "log" ? 1 : 0;
        const upper = sample.channels[plot.settings[a]]?.range;
        const full = !counts && Number.isFinite(upper) && upper > lower;
        const mode = row.mode;
        const resetting = !!reset[a];
        const pendingAuto = resetting || (mode === "auto" && !!plot.axis_ranges?.[a]);
        const item = below[a];
        const locked = shared && !!editing && editing !== a;
        const changed = rangeChanged(plot, a, row);
        const resetName = zh ? `重置 ${a.toUpperCase()} 轴零以下值` : `Reset ${a.toUpperCase()} Below Zero Value`;
        const revert = zh ? `还原 ${a.toUpperCase()} 轴草稿` : `Revert ${a.toUpperCase()} axis draft`;
        const resetTitle = locked ? nextStep : changed ?
          zh ? "先应用或还原本轴范围" : "Apply or revert this axis range first"
          : resetHint(zh, plot, data);
        const name = a.toUpperCase();
        const invalid = row.mode !== "auto" && !!rangeProblem(plot, a, row.raw);
        return (
          <div
            key={a}
            role="group"
            aria-label={name + " · " + labels[a]}
            className="axis-limit-row"
            data-limit-axis={a}
            data-primary={a === axis}
            data-range={mode}
          >
            <strong title={labels[a]}>
              <b>{name}</b> {labels[a]}
            </strong>
            <select
              aria-label={name + (zh ? " 范围" : " range")}
              disabled={resetting}
              value={resetting ? "auto" : mode}
              onChange={(e) => {
                if (e.target.value === "full") update(fullLimits(row, upper));
                else if (e.target.value === "manual") update({ ...row, mode: "manual" });
                else if (plot.axis_ranges?.[a]) update({ ...row, mode: "auto" });
                else update(switchUnits(startLimits(plot, a, data.raw_bounds), row.unit));
              }}
            >
              <option value="auto">{zh ? "自动" : "Auto"}</option>
              <option value="manual">{zh ? "手动" : "Manual"}</option>
              {full && <option value="full">{zh ? "完整" : "Full"}</option>}
            </select>
            {row.caption ? (
              <select
                aria-label={name + (zh ? " 单位" : " units")}
                disabled={resetting}
                value={row.unit}
                onChange={(e) => update(switchUnits(row, e.target.value === "scaled" ? "scaled" : "raw"))}
              >
                <option value="raw">{zh ? "原始值" : "Raw"}</option>
                <option value="scaled">{row.caption}</option>
              </select>
            ) : (
              <span>{counts ? (zh ? "计数" : "Counts") : zh ? "原始值" : "Raw"}</span>
            )}
            <div className="axis-bound-pair">
              {([0, 1] as const).map((end) => {
                const label = end === 0 ? (zh ? "最小值" : "Minimum") : zh ? "最大值" : "Maximum";
                return (
                  <label key={end}>
                    {zh ? label : end === 0 ? "Min" : "Max"}
                    <NumberField
                      step="any"
                      aria-label={a === axis ? label : name + " " + label}
                      aria-invalid={invalid}
                      value={pendingAuto ? "" : row.text[end]}
                      peer={row.text[1 - end]}
                      precision={row.unit === "scaled" ? 4 : undefined}
                      disabled={pendingAuto}
                      placeholder={pendingAuto ? (zh ? "自动" : "Auto") : undefined}
                      onChange={(event) => update(typeLimit(row, end, event.target.value))}
                    />
                  </label>
                );
              })}
            </div>
            {item && <div className="axis-bi-editor" title={locked ? nextStep : undefined}>
              <label>
                {t("app.logicleBelowZero")}
                <NumberField
                  aria-label={t("app.axisBelowZero", { axis: name })}
                  aria-invalid={plan.invalidBi === a}
                  disabled={locked || resetting}
                  min={0} max={maxBelowZero} step={1} precision={0}
                  value={resetting ? "" : item.text}
                  placeholder={resetting ? (zh ? "自动" : "Auto") : t("app.logicleCustom")}
                  onChange={event => setBelow({...below, [a]: {
                    ...item, text:event.currentTarget.value, badInput:event.currentTarget.validity.badInput,
                  }})}
                />
              </label>
              <button type="button" className="axis-bi-reset" aria-label={resetName}
                title={resetTitle} aria-pressed={resetting} disabled={locked || changed}
                onClick={() => stageReset({...reset,[a]:!resetting})}>
                <RotateCcw size={12}/>{zh ? "重置" : "Reset"}
              </button>
              {(changed || resetting || belowChanged(item)) && <button type="button" className="axis-revert" title={revert}
                aria-label={revert} onClick={() => {
                  if (resetting) stageReset({...reset,[a]:false});
                  setBelow({...below, [a]: startBelow(plot, a, profileAxis)});
                  update(startLimits(plot, a, data.raw_bounds));
                }}><Undo2 size={13}/></button>}
            </div>}
          </div>
        );
      })}
      {problem ? <span className="axis-limit-error" role="alert">{problem}</span>
        : nextStep && <span className="axis-edit-note" role="status">{nextStep}</span>}
      <div className="axis-limits-action">
        <button type="button" className="axis-cancel" onClick={cancel}>{zh ? "取消" : "Cancel"}</button>
        <button type="button" className="axis-apply" disabled={!dirty || !!problem} onClick={() => proceed(true)}>
          {zh ? "应用" : "Apply"}
        </button>
        <button type="submit" disabled={!!problem}>{zh ? "确定" : "OK"}</button>
      </div>
    </form>
  );
}
