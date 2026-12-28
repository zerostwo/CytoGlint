import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Grid3X3, Unlink, X } from "lucide-react";
import { useI18n } from "./i18n";
import type { Workspace } from "./types";
import type { BlankRow } from "./plate-plans";
import { plateTypes, typeLabel, wellNames, type Direction, type PlateType } from "./plate-view";
import { assignPlannedWells, type Assignment } from "./work-plan-assignment";
import "./styles/PlatePlanDialog.css";
import "./styles/WorkPlanAssignment.css";

type Props = {
  workspace: Workspace;
  rows: BlankRow[];
  selected: string[];
  plate: string;
  labels?: ReadonlyMap<string, string>;
  type: PlateType;
  direction: Direction;
  disabled: boolean;
  apply: (next: BlankRow[]) => void;
};

export default function WorkPlanAssignment(props: Props) {
  const { locale } = useI18n();
  const [open, show] = useState(false);
  return <>
    <button type="button" data-work-assign="" disabled={props.disabled || !props.selected.length}
      onClick={() => show(true)}>
      <Grid3X3 size={13} />{locale === "zh-CN" ? "分配孔位…" : "Assign wells…"}
    </button>
    {open && <AssignmentDialog {...props} close={() => show(false)} />}
  </>;
}

function AssignmentDialog({ workspace, rows, selected, plate, labels, type, direction, disabled, apply, close }:
  Props & { close: () => void }) {
  const { locale, diagnostic } = useI18n();
  const l = (en: string, zh: string) => locale === "zh-CN" ? zh : en;
  const title = useId(), plates = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  const [options, setOptions] = useState<Assignment>({
    plate, type, direction, first: "A1", tail: false, unassign: false,
  });
  const [error, setError] = useState("");
  const [offset, setOffset] = useState(0);
  const update = (patch: Partial<Assignment>) => {
    setOptions({ ...options, ...patch });
    setError("");
    setOffset(0);
  };
  const { issue, preview, next, skipped, changed } = assignPlannedWells(workspace, rows, selected, options, l);
  const submit = () => {
    if (disabled || issue || !changed) return;
    try {
      apply(next);
      close();
    } catch (cause) {
      setError(diagnostic(cause instanceof Error ? cause.message : String(cause)));
    }
  };
  // Keep the location ID as the input value. Display names are not unique.
  const choices = new Set(labels?.keys());
  for (const row of [...workspace.samples, ...rows]) if (row.location) choices.add(row.location.plate);
  if (plate) choices.add(plate);
  const names = new Map(workspace.experiment_hierarchy?.nodes.map(n => [n.id, n.name]));
  const position = (r: BlankRow) => {
    if (!r.location) return l("Unassigned", "未分配");
    const {plate, well} = r.location;
    return (labels?.get(plate) ?? plate) + " · " + well;
  };
  const page = 64;
  const start = Math.min(offset, Math.max(0, Math.floor((preview.length - 1) / page) * page));
  const end = Math.min(preview.length, start + page);
  return createPortal(
    <dialog className="ff-preferences plate-plan-dialog work-assign" ref={dialog} aria-labelledby={title}
      onKeyDown={e => e.stopPropagation()} onCancel={e => { e.stopPropagation(); e.preventDefault(); close(); }}>
      <header>
        <strong id={title}><Grid3X3 size={14} />{l("Assign wells", "分配孔位")}</strong>
        <span>{l("Checked", "勾选")} · {selected.length}</span>
        <button type="button" onClick={close} aria-label={l("Close", "关闭")}><X size={14} /></button>
      </header>
      <fieldset className="pp-settings" disabled={disabled || options.unassign}>
        <label>{l("Plate key", "板标识")}
          <input className="wa-plate" list={plates} value={options.plate} title={labels?.get(options.plate.trim())}
            onChange={e => update({ plate: e.target.value })} />
          <datalist id={plates}>{[...choices].map(p => <option key={p} value={p} label={labels?.get(p)} />)}</datalist>
        </label>
        <label>{l("Layout", "板型")}
          <select className="wa-type" value={options.type} onChange={e => {
            const value = plateTypes.find(t => String(t) === e.target.value)!;
            update({ type: value, first: wellNames(value).includes(options.first) ? options.first : "A1" });
          }}>
            {plateTypes.map(t => <option key={t} value={t}>{typeLabel(t, l)}</option>)}
          </select>
        </label>
        <label>{l("First well", "起始孔")}
          <select className="wa-first" value={options.first} onChange={e => update({ first: e.target.value })}>
            {wellNames(options.type, options.direction).map(w => <option key={w}>{w}</option>)}
          </select>
        </label>
        <label>{l("Direction", "方向")}
          <select className="wa-direction" value={options.direction}
            onChange={e => update({ direction: e.target.value as Direction })}>
            <option value="horizontal">{l("By row", "横向")}</option>
            <option value="vertical">{l("By column", "纵向")}</option>
          </select>
        </label>
      </fieldset>
      <div className="pp-settings wa-actions">
        <label>
          <input className="wa-tail" type="checkbox" checked={options.tail} disabled={disabled || options.unassign}
            onChange={e => update({ tail: e.target.checked })} />
          {l("Include all rows after the first checked sample", "从首个勾选样本起，重排全部后续预排")}
        </label>
        <button className="pp-picker wa-unassign" type="button" aria-pressed={options.unassign} disabled={disabled}
          onClick={() => update({ unassign: !options.unassign, tail: false })}>
          <Unlink size={13} />{l("Unassign checked", "取消勾选样本的孔位")}
        </button>
        {preview.length > page && <div className="wa-pages">
          <button className="pp-picker" type="button" disabled={!start} onClick={() => setOffset(start-page)}>{l("Previous", "上一页")}</button>
          {start+1}–{end} / {preview.length}
          <button className="pp-picker" type="button" disabled={end >= preview.length} onClick={() => setOffset(end)}>{l("Next", "下一页")}</button>
        </div>}
      </div>
      <div className="pp-scroll" key={start}>
        <table>
          <thead><tr>
            <th>{l("Specimen", "标本")}</th><th>{l("Sample", "样本")}</th>
            <th>{l("Current", "原孔位")}</th><th>{l("Preview", "目标孔位")}</th>
          </tr></thead>
          <tbody className="wa-rows pp-rows">
            {preview.slice(start, end).map(({ before, after }) => {
              const specimen = before.specimen_id ? names.get(before.specimen_id) : before.specimen_name;
              return <tr key={before.id} data-work-id={before.id}>
                <td title={specimen}>{specimen}</td><td title={before.name}>{before.name}</td>
                <td title={position(before)}>{position(before)}</td>
                <td title={position(after)}>{before === after ? position(after) : <b>{position(after)}</b>}</td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
      <footer>
        <span role={error || issue ? "alert" : "status"}>
          {error || issue || (l("Changes", "变更") + " · " + changed + (skipped ? l(" · Occupied skipped ", " · 跳过占用孔 ") + skipped : ""))}
        </span>
        <button type="button" className="pp-close" onClick={close}>{l("Cancel", "取消")}</button>
        <button type="button" className="wa-apply" onClick={submit} disabled={disabled || !!issue || !changed}>
          {options.unassign ? l("Unassign", "确认取消孔位") : l("Apply", "应用")}
        </button>
      </footer>
    </dialog>, document.body,
  );
}
