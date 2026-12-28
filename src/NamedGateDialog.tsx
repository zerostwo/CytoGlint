import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ClipboardPaste, X } from "lucide-react";
import type { GateCopy } from "./gate-transfer";
import type { NamedGateRow } from "./named-gate";
import "./styles/NamedGateDialog.css";

type Props = {
  item: GateCopy;
  rows: NamedGateRow[];
  zh: boolean;
  busy: boolean;
  onApply: (sampleIds: string[]) => void;
  onClose: () => void;
};

export default function NamedGateDialog({ item, rows, zh, busy, onApply, onClose }: Props) {
  const l = (en: string, cn: string) => zh ? cn : en;
  const dialog = useRef<HTMLDialogElement>(null);
  const all = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const eligible = rows.filter(row => row.action !== "skip");
  const [checked, setChecked] = useState(() => new Set(eligible.map(row => row.sample.id)));
  const selected = eligible.filter(row => checked.has(row.sample.id));
  const replacements = selected.filter(row => row.action === "replace");
  // A decision to replace must only cover the gate and targets actually reviewed.
  const scope = JSON.stringify([item.source, item.gate.id, selected.map(row =>
    [row.sample.id, row.plot?.id, row.action, row.gate?.id, row.groupKey])]);
  const [approval, approve] = useState("");
  const disabled = busy || !selected.length || (!!replacements.length && approval !== scope);
  function choose(ids: string[]) {
    approve("");
    setChecked(new Set(ids));
  }
  function apply() {
    if (disabled || pending.current) return;
    pending.current = true;
    onApply(selected.map(row => row.sample.id));
  }
  useLayoutEffect(() => {
    if (!busy) pending.current = false;
  }, [busy]);
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  useLayoutEffect(() => {
    all.current!.indeterminate = selected.length > 0 && selected.length < eligible.length;
  }, [selected.length, eligible.length]);

  const members = item.partitionMembers;
  const title = members ? l("Paste group", "粘贴整组门") : l("Paste gate", "粘贴门");
  const source = members ? item.partition?.kind === "quadrant"
    ? l("Quadrant", "象限门") : l("Bi-range", "双区间门") : item.gate.name;
  const plot = item.source?.plotName;
  const actions = { add: l("Add", "新增"), replace: l("Replace", "替换"), skip: l("Skip", "跳过") };
  return createPortal(
    <dialog className="ff-preferences named-gate-dialog" ref={dialog}
      aria-label={title} aria-busy={busy}
      onCancel={e => {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) onClose();
      }}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
          e.preventDefault();
          if (!e.repeat) apply();
        }
      }}>
      <header>
        <strong><ClipboardPaste size={14} />{title}</strong>
        <button type="button" aria-label={l("Close", "关闭")} disabled={busy} onClick={onClose}><X size={15}/></button>
      </header>
      <section className="ng-source">
        <b title={source}>{source}</b>
        {plot && <span title={plot}>{l("Source plot", "来源图")} · {plot}</span>}
        <output>{l("Selected", "已选")} {selected.length} / {rows.length}</output>
      </section>
      {members && <ol className="ng-members" aria-label={l("Gate names", "门名称")}>
        {members.map(({ id, name }, i) => <li key={id} title={name}>
          <span>{members.length === 2 ? "M" : "Q"}{i+1}</span> {name}
        </li>)}
      </ol>}
      <section className="ng-scroll">
        <table aria-label={l("Target samples", "目标样本")}>
          <thead>
            <tr>
              <th scope="col"><input type="checkbox" className="ng-all" ref={all}
                aria-label={l("Select all eligible samples", "全选可用样本")}
                disabled={busy || !eligible.length} checked={!!eligible.length && selected.length === eligible.length}
                onChange={e => choose(e.target.checked ? eligible.map(row => row.sample.id) : [])}/></th>
              <th scope="col">{l("Sample", "样本")}</th>
              <th scope="col">{l("Plot", "图")}</th>
              <th scope="col">{l("Action", "操作")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ sample, plot, gate, action, reason }) => {
              const id = sample.id;
              const name = sample.display_name || sample.name;
              const info = [sample.location?.well, id].filter(Boolean).join(" · ");
              const enabled = action !== "skip";
              const active = enabled && checked.has(id);
              const parentId = gate ? gate.parent_id : plot?.population_gate_id;
              const parent = parentId ? sample.gates.find(g => g.id === parentId)?.name ?? parentId : l("All events", "全部事件");
              return (
                <tr key={id} data-id={id} data-action={action} data-selected={active}>
                  <td><input type="checkbox" disabled={busy || !enabled} checked={active}
                    aria-label={name + " · " + info}
                    onChange={e => choose(e.target.checked ? [...checked, id] : [...checked].filter(s => s !== id))}/></td>
                  <td>{name}<small>{info}</small></td>
                  <td>{plot?.name ?? "—"}{plot && enabled && <small>{parent}</small>}</td>
                  <td><b>{actions[action]}</b>{reason && <small>{reason}</small>}</td>
                </tr>
              );
            })}
            {!rows.length && <tr><td colSpan={4}>{l("No target samples", "没有目标样本")}</td></tr>}
          </tbody>
        </table>
      </section>
      <section className="ng-review">
        <span>{l("Keep each target’s parent population. Undo one sample at a time.", "沿用目标父群，可按样本逐个撤销。")}</span>
        {!!replacements.length && <label>
          <input className="ng-confirm" type="checkbox" disabled={busy}
            checked={approval === scope} onChange={e => approve(e.target.checked ? scope : "")}/>
          {members ? l("Replace entire groups in selected samples", "确认整组替换所选样本的同名门")
            : l("Replace same-named gates in selected samples", "确认替换所选样本中的同名门")} · {replacements.length}
        </label>}
      </section>
      <footer>
        <span>{actions.add} {selected.length - replacements.length} · {actions.replace} {replacements.length} · {actions.skip} {rows.length - eligible.length}</span>
        <button type="button" className="ng-cancel" disabled={busy} onClick={onClose}>{l("Cancel", "取消")}</button>
        <button type="button" className="ng-apply" disabled={disabled} onClick={apply}>
          {busy ? l("Applying…", "应用中…") : l("Apply", "应用")}
        </button>
      </footer>
    </dialog>, document.body,
  );
}
