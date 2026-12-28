import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Trash2, X } from "lucide-react";
import { useI18n } from "./i18n";
import { platePosition } from "./plate-edit";
import { formatNumber } from "./display-number";
import type { Gate, Sample, Workspace } from "./types";
import type { BranchRemoval } from "./branch-removal";
import type { BlankRow } from "./plate-plans";
import type { branchImpact } from "./removal-presentation";
import "./styles/RemoveSampleDialog.css";

export type RemovalChoice = { mode: "inside" | "outside" | "all" | "sample"; gate?: string };

type Props = {
  workspace: Workspace;
  sample: Sample;
  samples?: Sample[];
  plateLabels?: ReadonlyMap<string, string>;
  action: "events" | "sample";
  busy: boolean;
  error?: string;
  blocked?: (choice: RemovalChoice) => string | undefined;
  close: () => void;
  apply: (choice: RemovalChoice) => void;
};

function available(g: Gate, total: number): g is Gate & { count: number } {
  return g.available !== false && g.count != null && Number.isSafeInteger(g.count) && g.count >= 0 && g.count <= total;
}

const location = (s: Sample, labels?: ReadonlyMap<string, string>) =>
  [platePosition(s.location, labels), s.id].filter(Boolean).join(" · ");
const count = (value: number | undefined) => formatNumber(value, 0);

export function RemoveSampleDialog({ workspace, sample, samples, plateLabels, action, busy, error, blocked, close, apply }: Props) {
  const { locale } = useI18n();
  const l = (en: string, cn: string) => locale === "zh-CN" ? cn : en;
  const removal = action === "sample";
  const targets = samples ?? [sample];
  const multiple = targets.length > 1;
  const title = removal
    ? l(multiple ? "Delete samples" : "Delete sample", "删除样本")
    : l("Delete events", "删除事件");
  const total = targets.reduce((sum, s) => sum + s.events, 0);
  const live = new Map(workspace.samples.map(s => [s.id, s]));
  const stale = !targets.length || new Set(targets.map(s => s.id)).size !== targets.length ||
    targets.some(s => live.get(s.id)?.events !== s.events);
  const gates = sample.gates;
  const byId = new Map(gates.map(g => [g.id, g]));
  const first = gates.find(g => available(g, sample.events));
  const [limits, setLimits] = useState(() => {
    const selected = workspace.active_id === sample.id && workspace.selected_gate;
    const g = selected && byId.get(selected);
    const id = g && available(g, sample.events) ? g.id : first?.id ?? "";
    return { inside: id, outside: id };
  });
  const [side, setSide] = useState<RemovalChoice["mode"]>(first ? "inside" : "all");
  const mode = removal ? "sample" : multiple ? "all" : side;
  const byGate = mode === "inside" || mode === "outside";
  const gateId = byGate ? limits[mode] : "";
  const gate = byId.get(gateId);
  const gateLabel = (g: Gate) => {
    const names = [g.name], seen = new Set([g.id]);
    let parent = g.parent_id;
    while (parent && !seen.has(parent)) {
      const ancestor = byId.get(parent);
      if (!ancestor) break;
      names.push(ancestor.name);
      seen.add(parent);
      parent = ancestor.parent_id;
    }
    return [names.reverse().join(" / "), g.id, available(g, total) ? count(g.count) : l("Unavailable", "不可用")].join(" · ");
  };
  const choice: RemovalChoice = byGate ? { mode, gate: gateId } : { mode };
  const removed = !byGate ? total : gate && available(gate, total)
    ? mode === "inside" ? gate.count : total - gate.count
    : undefined;
  const remaining = removed == null ? undefined : total - removed;
  const currentGate = byGate && live.get(sample.id)?.gates.find(g => g.id === gateId);
  const changed = byGate && (!currentGate || currentGate.count !== gate?.count || currentGate.available !== gate?.available);
  const reason = error || (
    stale || changed ? l("Sample changed. Reopen this dialog.", "样本已更新，请重新打开。")
    : removed == null ? l("Select an available gate.", "请选择可用的门。")
    : byGate && removed === 0 ? l("No events match this selection.", "此选择中没有事件。")
    : byGate && !remaining ? l("Choose All events to clear this sample.", "将清空此样本，请明确选择「全部事件」。")
    : blocked?.(choice)
  );
  return (
    <RemovalFrame title={title} sampleId={sample.id} action={action} totalSamples={targets.length}
      busy={busy} reason={reason} close={close} confirm={() => apply(choice)}>
        {multiple ? <>
          <b>{l("Samples", "样本")} · {count(targets.length)}</b>
          <ul>
            {targets.map(s => <li key={s.id}>
              <span>{s.name} <small>{location(s, plateLabels)}</small></span>
              <span>{count(s.events)}</span>
            </li>)}
          </ul>
        </> : <div className="removal-source"><b>{sample.name}</b><small>{location(sample, plateLabels)}</small></div>}
        {!removal && <>
          <div role="radiogroup" aria-label={l("Delete", "删除")}>
            <label>
              <input type="radio" name="mode" value="all" checked={mode === "all"}
                disabled={busy} onChange={() => setSide("all")}/>
              {multiple ? l("All events in each selected sample", "各样本的全部事件") : l("All events", "全部事件")}
            </label>
            {!multiple && <>
              <label title={l("No recorded event boundary for the last acquisition change.", "无可核实的采集调整事件分界。")}>
                <input type="radio" name="mode" value="prior" checked={false} disabled readOnly/>
                {l("Before last threshold or gain change", "上次调整阈值或增益之前")}
              </label>
              {(["outside", "inside"] as const).map(value => {
                const label = value === "inside" ? l("Inside gate", "门内") : l("Outside gate", "门外");
                const selected = byId.get(limits[value]);
                return (
                  <div key={value} className="removal-gate" data-side={value}>
                    <label>
                      <input type="radio" name="mode" value={value} checked={mode === value}
                        disabled={busy || !first} onChange={() => setSide(value)}/>
                      {label}
                    </label>
                    <select name={mode === value ? "gate" : undefined} aria-label={label} disabled={busy || mode !== value || !first}
                      value={limits[value]} title={selected && gateLabel(selected)}
                      onChange={e => setLimits({ ...limits, [value]: e.target.value })}>
                      {!first && <option value="">{l("No available gates", "没有可用门")}</option>}
                      {gates.map(g => <option key={g.id} value={g.id} disabled={!available(g, total)}>
                        {gateLabel(g)}
                      </option>)}
                    </select>
                  </div>
                );
              })}
            </>}
          </div>
        </>}
        <dl aria-live="polite" aria-atomic="true">
          <div><dt>{l("Events", "总事件数")}</dt><dd>{count(total)}</dd></div>
          <div><dt>{l("Delete", "将删除")}</dt><dd data-removed={removed}>{count(removed)}</dd></div>
          <div><dt>{l("Keep", "将保留")}</dt><dd data-remaining={remaining}>{count(remaining)}</dd></div>
        </dl>
        {reason ? <p role="alert">{reason}</p> : removal ?
          <p>{l(
            multiple ? "Remove these samples and their plots and gates from this project." : "Remove this sample and its plots and gates from this project.",
            "从项目中移除所选样本及其图和门。",
          )}</p>
        : mode === "all" ?
          <p>{l(
            "Keep names, wells, reusable templates and notes on blank samples. Statistical keywords and manual compensation matrices are excluded.",
            "空白样本保留名称、孔位、可复用模板和备注。统计关键字与手动补偿矩阵不随预排复制。",
          )}</p>
        : mode === "outside" ?
          <p>{gate?.parent_id
            ? l("Delete all events outside this gate, including those outside its parent.", "仅保留此门内的事件，父群体以外的事件也将删除。")
            : l("Keep only events inside this gate.", "仅保留此门内的事件。")}</p>
        : null}
    </RemovalFrame>
  );
}

export function RemoveWellsDialog({ preview, plateLabels, busy, error, close, apply, blocked }:
  Omit<Props, "workspace" | "sample" | "samples" | "action"> & { preview: import("./plate-removal").PlateRemoval }) {
  const {locale} = useI18n();
  const l = (en: string, cn: string) => locale === "zh-CN" ? cn : en;
  const {plate, items, targets, planned, hidden, empty} = preview;
  const title = targets.length ? l("Delete selection", "删除所选") :
    l(planned.length === 1 ? "Remove reservation" : "Remove reservations", "移除预排");
  const reason = error || blocked?.({mode: "sample"});
  const total = targets.reduce((sum, s) => sum + s.events, 0);
  const reservation = l("Reserved", "预排");
  return <RemovalFrame title={title} action="wells" totalSamples={items.length}
    busy={busy} reason={reason} close={close} confirm={() => apply({mode:"sample"})}>
    <b>{plateLabels?.get(plate) ?? plate}</b>
    <ul aria-label={l("Selection", "所选范围")}>
      {items.map(r => <li key={r.well} data-well={r.well} data-target={r.id}>
        <span><b>{r.well}</b> · {r.name} <small>{r.id}</small></span>
        <span>{r.events === undefined ? reservation : count(r.events)}</span>
      </li>)}
    </ul>
    <dl>
      <div><dt>{l("Loaded", "已载入")}</dt><dd data-loaded={targets.length}>{count(targets.length)}</dd></div>
      <div><dt>{reservation}</dt><dd data-pending={planned.length}>{count(planned.length)}</dd></div>
      <div><dt>{l("Events", "将删除事件")}</dt><dd data-removed={total}>{count(total)}</dd></div>
    </dl>
    {(hidden > 0 || empty > 0) && <p data-skipped={hidden+empty}>{[
      hidden && l("Other tubes kept", "保留同孔其他样本")+" · "+hidden,
      empty && l("Empty wells skipped", "跳过空孔")+" · "+empty,
    ].filter(Boolean).join("  /  ")}</p>}
    {reason ? <p role="alert">{reason}</p> : <p>{targets.length
      ? l("Includes plots, gates and reserved templates. Undo before the next edit.",
          "同时移除对应的图、门与预排模板。下次编辑前可撤销。")
      : l("Includes reserved templates. Undo before the next edit.", "同时移除对应的预排模板。下次编辑前可撤销。")}</p>}
  </RemovalFrame>;
}

export type BranchPreview = {
  plan: BranchRemoval;
  pending: BlankRow[];
  impact: ReturnType<typeof branchImpact>;
  signature: string;
};

export function RemoveBranchDialog({workspace, preview, targets, plateLabels, busy, error, close, apply, blocked}:
    Omit<Props, "sample" | "samples" | "action"> & {preview: BranchPreview; targets: Sample[]}) {
  const {locale} = useI18n();
  const l = (en: string, cn: string) => locale === "zh-CN" ? cn : en;
  const {plan, pending, impact} = preview;
  const group = plan.kind === "group";
  const title = group ? l(plan.roots.length > 1 ? "Delete groups" : "Delete group", "删除组")
    : l(plan.roots.length > 1 ? "Delete specimens" : "Delete specimen", "删除标本");
  const nodes = new Map(workspace.experiment_hierarchy?.nodes.map(n => [n.id, n]));
  const path = (id: string) => {
    const names: string[] = [];
    let node = nodes.get(id);
    while (node && names.length <= nodes.size) {
      names.push(node.name);
      node = node.parent_id ? nodes.get(node.parent_id) : undefined;
    }
    return names.reverse().join(" / ");
  };
  const specimens = plan.nodes.filter(id => nodes.get(id)?.kind === "specimen").length;
  const events = targets.reduce((sum, s) => sum + s.events, 0);
  const effects = [
    [l("Reports", "报告"), impact.reports],
    [l("Report links affected", "受影响的报告引用"), impact.links],
    [l("Tables to review", "需复核统计表"), impact.tables],
    [l("Fits", "拟合"), impact.fits],
    [l("Overlay layers", "叠图图层"), impact.layers],
  ] as const;
  const choice = {mode: "sample"} as const;
  const reason = error || blocked?.(choice);
  return (
    <RemovalFrame title={title} action={plan.kind} totalSamples={targets.length}
      busy={busy} reason={reason} close={close} confirm={() => apply(choice)}>
      <div className="removal-source">
        <b>{group && <>{l("Groups", "组")} · {count(plan.nodes.length - specimens)}　</>}
          {l("Specimens", "标本")} · {count(specimens)}</b>
        <small>{l("Including descendants", "含所有下级")}</small>
      </div>
      <ul aria-label={l("Selection", "所选范围")}>
        {plan.roots.map(id => <li key={id} title={id}><span>{path(id)}</span></li>)}
      </ul>
      <dl>
        <div><dt>{l("Loaded", "已载入样本")}</dt><dd data-loaded={targets.length}>{count(targets.length)}</dd></div>
        <div><dt>{l("Pending", "待填样本")}</dt><dd data-pending={pending.length}>{count(pending.length)}</dd></div>
        <div><dt>{l("Events", "将删除事件")}</dt><dd data-removed={events}>{count(events)}</dd></div>
      </dl>
      {(targets.length + pending.length > 0) && <details>
        <summary>{l("Affected samples", "受影响的样本")} · {count(targets.length + pending.length)}</summary>
        <ul>
          {targets.map(s => <li key={s.id}><span>{s.name} <small>{location(s, plateLabels)}</small></span>
            <span>{count(s.events)}</span></li>)}
          {pending.map(r => <li key={r.id}><span>{r.name} <small>{platePosition(r.location, plateLabels)}</small></span>
            <span>{l("Pending", "待填")}</span></li>)}
        </ul>
      </details>}
      {effects.some(([,n]) => n > 0) && <p data-branch-impact>
        {effects.filter(([,n]) => n > 0).map(([label,n]) => label + " · " + count(n)).join(" · ")}
      </p>}
      {reason ? <p role="alert">{reason}</p> : <p>{l(
        "Removes these items and their plots and gates. Undo before the next edit.",
        "同时移除所属图和门。下次编辑前可撤销。")}</p>}
    </RemovalFrame>
  );
}

function RemovalFrame({title, sampleId, action, totalSamples, busy, reason, close, confirm, children}: {
  title: string; sampleId?: string; action: Props["action"] | BranchRemoval["kind"] | "wells"; totalSamples: number;
  busy: boolean; reason?: string; close: () => void; confirm: () => void; children: React.ReactNode;
}) {
  const { locale, t } = useI18n();
  const l = (en: string, cn: string) => locale === "zh-CN" ? cn : en;
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const disabled = busy || !!reason;
  const undoTip = l(
    "The source file stays intact. Undo the latest deletion before making other project changes.",
    "原始文件不变。可在下次修改项目前撤销最近一次删除。",
  );

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    cancel.current?.focus({ preventScroll: true });
    return () => node.close();
  }, []);

  return createPortal(
    <dialog
      ref={dialog}
      className="tree-command-dialog remove-sample"
      aria-label={title}
      aria-busy={busy}
      data-removal-sample={sampleId}
      data-removal-kind={action}
      data-removal-count={totalSamples}
      onCancel={e => { e.preventDefault(); if (!busy) close(); }}
    >
      <header>
        <strong>{title}</strong>
        <button type="button" disabled={busy} aria-label={l("Close", "关闭")} onClick={close}><X size={14}/></button>
      </header>
      <section>{children}</section>
      <footer>
        <small title={undoTip}>{l("Source file unchanged", "原始文件不变")}</small>
        <button type="button" ref={cancel} disabled={busy} data-cancel-removal onClick={close}>{t("plots.cancel")}</button>
        <button type="button" data-confirm-removal title={undoTip} disabled={disabled} onClick={() => { if (!disabled) confirm(); }}>
          <Trash2 size={13}/>{title}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}
