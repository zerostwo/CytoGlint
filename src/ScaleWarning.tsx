import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { scaleAlert, scaleExclusions, type ScaleData } from "./scale-warning";
import { validWarningLimit, warningPatch, type AnalysisOptions } from "./analysis-options";
import { formatNumber } from "./display-number";
import NumberField from "./NumberField";
import type { ScaleDetail } from "./types";

type Props = {
  options: AnalysisOptions;
  patch: (patch: Partial<AnalysisOptions>) => void;
  zh: boolean;
};

export function WarningSettings({ options, patch, zh, close, children }: Props & {
  close: () => void;
  children?: ReactNode;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const [mode, choose] = useState(options.warning);
  const [fields, write] = useState({
    count: String(options.warningLimits.count),
    percent: String(options.warningLimits.percent),
  });
  const valid = mode === "none" || validWarningLimit(mode, Number(fields[mode]));
  const l = (en: string, cn: string) => zh ? cn : en;
  const label = l("Off-scale warning", "超出坐标范围提醒");
  useLayoutEffect(() => {
    const dialog = panel.current!;
    dialog.showModal();
    dialog.querySelector<HTMLInputElement>('input[type="number"]:enabled, input[value="none"]:checked')?.focus();
    return () => dialog.close();
  }, []);
  return createPortal(
    <dialog className="tree-command-dialog scale-dialog" ref={panel} aria-label={label}
      onCancel={e => { e.preventDefault(); close(); }}
      onKeyDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
      onContextMenu={e => e.stopPropagation()}>
      <form noValidate onSubmit={e => {
        e.preventDefault();
        if (!valid) return;
        const limits = { ...options.warningLimits };
        for (const unit of ["percent", "count"] as const) {
          const n = Number(fields[unit]);
          if (validWarningLimit(unit, n)) limits[unit] = n;
        }
        patch(warningPatch(mode, limits));
        close();
      }}>
        <header>
          <strong>{label}</strong>
          <button type="button" aria-label={l("Close", "关闭")} onClick={close}><X size={15}/></button>
        </header>
        {children ?? <p className="scale-criteria">{warningCriteria(zh)}</p>}
        <fieldset>
          <legend>{l("Threshold for all plots", "所有图的提醒阈值")}</legend>
          {(["percent", "count", "none"] as const).map(unit => {
            const text = unit === "count" ? l("Events", "事件数")
              : unit === "percent" ? l("Percent", "百分比") : l("Off", "关闭");
            return <div key={unit}>
              <label>
                <input type="radio" name="warning" value={unit} checked={mode === unit}
                  onChange={() => choose(unit)} />
                {text}
              </label>
              {unit !== "none" && <>
                <NumberField name={unit} disabled={mode !== unit} value={fields[unit]}
                  aria-label={unit === "count" ? l("Event threshold", "事件数阈值") : l("Percent threshold", "百分比阈值")}
                  precision={unit === "count" ? 0 : 3} aria-invalid={mode === unit && !valid}
                  min={unit === "count" ? 1 : 0} max={unit === "percent" ? 100 : undefined}
                  step={unit === "count" ? 1 : "any"}
                  onFocus={e => e.target.select()}
                  onChange={e => write({ ...fields, [unit]: e.target.value })}/>
                {unit === "percent" && "%"}
              </>}
            </div>;
          })}
          {!valid && <p role="alert">{mode === "count"
            ? l("Enter a positive whole number.", "请输入正整数。")
            : l("Enter a percentage above 0 and up to 100.", "请输入大于 0 且不超过 100 的百分比。")}</p>}
        </fieldset>
        <footer>
          <button type="button" onClick={close}>{l("Cancel", "取消")}</button>
          <button type="submit" disabled={!valid}>{l("OK", "确定")}</button>
        </footer>
      </form>
    </dialog>, document.body,
  );
}

export function warningCriteria(zh: boolean) {
  return zh
    ? "越界、无法变换、原值达上限或有饱和标记的事件，每个只计一次。"
    : "Counts each event once across axis exclusions, raw upper limits and saturation flags.";
}

const count = (n: number | null) => formatNumber(n, 0);
const limit = (n: number | null) => formatNumber(n, Number.isInteger(n) ? 0 : 2);
function percentage(n: number, total: number) {
  const percent = 100 * n / total;
  if (percent > 0 && percent < 0.01) return "<0.01%";
  if (percent > 99.99 && percent < 100) return ">99.99%";
  return formatNumber(percent, 2) + "%";
}

function reasons(zh: boolean) {
  return [
    ["below", zh ? "低于范围" : "Below"],
    ["above", zh ? "高于范围" : "Above"],
    ["invalid", zh ? "无法变换" : "Cannot transform"],
    ["upper", zh ? "原值达上限" : "Raw ≥ limit"],
    ["saturated", zh ? "饱和标记" : "Saturation flag"],
  ] as const;
}

function AxisBreakdown({ detail, zh }: { detail: ScaleDetail; zh: boolean }) {
  const axes = detail.y ? [detail.x, detail.y] : [detail.x];
  const rows = [...reasons(zh), ["limit", zh ? "原始上限" : "Raw limit"] as const];
  return <section className="scale-breakdown">
    <table className="scale-detail" aria-label={zh ? "各轴提醒明细" : "Warning by axis"}>
      <thead><tr>
        <th scope="col">{zh ? "原因" : "Reason"}</th>
        <th scope="col">X</th>
        {detail.y && <th scope="col">Y</th>}
      </tr></thead>
      <tbody>
        {rows.map(([key, title]) => <tr data-reason={key} key={key}>
          <th scope="row">{title}</th>
          {axes.map((axis, index) => {
            const n = axis[key];
            const label = index ? "y" : "x";
            if (key === "limit") return <td data-axis={label} key={label} title={n?.toString()}>{limit(n)}</td>;
            return <td data-axis={label} key={label} data-count={n ?? undefined}>
              {count(n)}{n !== null && <small>{percentage(n, detail.total)}</small>}
            </td>;
          })}
        </tr>)}
      </tbody>
    </table>
    <small className="scale-note">
      {zh ? "合计已去重。达上限不代表饱和。— 表示无数据。"
        : "Each event counts once. Raw limit ≠ saturation. — means unavailable."}
    </small>
  </section>;
}

export default function ScaleWarning({ data, options, zh, patch, grid }: Props & {
  data: ScaleData;
  grid?: { title: string; overlay: boolean };
}) {
  const [open, show] = useState(false);
  const hit = scaleAlert(data, options);
  if (!hit) return null;
  const l = (en: string, cn: string) => zh ? cn : en;
  const scope = grid ? l("Preview window", "预览窗口") : hit.preview ? l("Preview only", "仅预览点") : data.full_population_total != null
    ? l("Recent events", "最近事件") : l("Current population", "当前群体");
  const split = scaleExclusions(data);
  const outside = data.contour ? l("Outside contour grid", "超出等高线网格") : l("Outside X range", "超出 X 轴范围");
  const invalid = l("Cannot transform", "无法变换");
  const reason = split
    ? outside + " " + count(split.range) + " · " + invalid + " " + count(split.transform)
    : l("Outside axes or transform domain", "超出坐标范围或无法变换");
  const { detail, affected, total } = hit;
  const counts = count(affected) + " / " + count(total) + " (" + percentage(affected, total) + ")";
  const info = [scope + " · " + counts, reason];
  const summary = [];
  if (detail) {
    summary.push(l("Off-scale", "越界或无效") + " " + count(detail.outside));
    if (detail.upper !== null) summary.push(l("Raw ≥ limit", "原值达上限") + " " + count(detail.upper));
    if (detail.saturated !== null) summary.push(l("Saturation flag", "饱和标记") + " " + count(detail.saturated));
    if (!split) info[1] += " " + count(detail.outside);
    if (summary.length > 1) info.push(summary.slice(1).join(" · "));
    for (const [name, axis] of [["X", detail.x], ["Y", detail.y]] as const) {
      if (axis) info.push([name, ...reasons(zh).map(([key, label]) => label + " " + count(axis[key]))].join(" · "));
    }
    info.push(l("Each event counts once. — means unavailable.", "合计已去重。— 表示无数据。"));
  }
  const note = grid && [
    grid.title,
    l("Population", "群体事件") + " " + count(data.full_population_total ?? total),
    grid.overlay && l("Orange overlay excluded", "不计橙色叠加层"),
    !detail && l("Display exclusions only", "仅统计显示排除"),
  ].filter(Boolean).join(" · ");
  if (note) info.unshift(note);
  const title = info.join("\n");
  return <>
    <button type="button" className="ff-scale-warning" aria-haspopup="dialog" aria-label={title} title={title}
      data-affected={affected} data-outside={hit.outside} data-upper={detail?.upper ?? undefined}
      data-saturated={detail?.saturated ?? undefined} data-preview={hit.preview} onClick={() => show(true)}>!</button>
    {open && <WarningSettings options={options} patch={patch} zh={zh} close={() => show(false)}>
      <section className="scale-summary">
        {note && <span className="scale-context">{note}</span>}
        <strong>{scope}</strong>
        <b>{counts}</b>
        <span>{detail ? summary.join(" · ") : reason}</span>
      </section>
      {detail && <AxisBreakdown detail={detail} zh={zh}/>}
    </WarningSettings>}
  </>;
}
