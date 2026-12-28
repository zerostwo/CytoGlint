import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ClipboardPaste, X } from "lucide-react";
import { useI18n } from "./i18n";
import { plannedNames } from "./planned-names";
import type { PlannedWell, PlatePlans } from "./plate-plans";
import type { Direction } from "./plate-view";
import type { Workspace } from "./types";
import "./styles/PlatePlanDialog.css";

export type NameSelection = { targets: PlannedWell[]; direction: Direction; trigger: HTMLElement };

export default function PlannedNames({ workspace, plans, selection, busy, close, applied }: {
  workspace: Workspace; plans: PlatePlans; selection: NameSelection; busy: boolean;
  close: () => void; applied: (next: PlannedWell[]) => void;
}) {
  const { locale, diagnostic } = useI18n();
  const l = (en: string, cn: string) => locale === "zh-CN" ? cn : en;
  const initial = useRef({ workspace, plans }).current;
  const stale = initial.workspace !== workspace || initial.plans.rows !== plans.rows ||
    initial.plans.other !== plans.other;
  const ref = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState("");
  const [error, fail] = useState("");
  const { targets, direction, trigger } = selection;
  const preview = plannedNames(workspace, plans, targets, text, l);
  const issue = stale ? l("Work list changed. Reopen the menu.", "清单已变化，请重新选择。") : error || preview.issue;
  const locked = stale || busy;
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector("textarea")?.focus();
    return () => {
      dialog.close();
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [trigger]);
  const apply = () => {
    if (locked || issue || !preview.next) return;
    try {
      plans.validate?.(preview.next);
      plans.replace(preview.next);
      applied(preview.next);
    } catch (e) {
      fail(diagnostic(e instanceof Error ? e.message : String(e)));
    }
  };
  return createPortal(
    <dialog ref={ref} className="ff-preferences plate-plan-dialog pp-rename"
      aria-labelledby="pp-rename-title" onCancel={e => { e.preventDefault(); close(); }}
      onKeyDown={e => {
        e.stopPropagation();
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing && !e.repeat) {
          e.preventDefault();
          apply();
        }
      }}>
      <header>
        <strong id="pp-rename-title"><ClipboardPaste size={14}/>{l("Paste sample names", "粘贴样本名")}</strong>
        <span title={targets[0].location.plate}>{targets[0].location.plate}</span>
        <button aria-label={l("Close", "关闭")} onClick={close}><X size={14}/></button>
      </header>
      <div className="pp-settings">
        <b>{l("Planned", "预排")} · {targets.length}</b>
        <span>{preview.names && /^\s*\t/.test(text) ? l("Matched by well", "按孔位匹配")
          : direction === "horizontal" ? l("By row", "逐行") : l("By column", "逐列")}</span>
        <textarea rows={4} spellCheck={false} aria-label={l("Sample names", "样本名")} disabled={locked} value={text}
          aria-invalid={!!issue && !preview.next}
          placeholder={l("List or plate block. With headers, leave the top left blank. Name only selected wells.", "粘贴列表或孔板区域。含标题时左上角留空，只填选中孔。")}
          onChange={e => {
            setText(e.target.value);
            fail("");
            if ((e.nativeEvent as InputEvent).inputType === "insertFromPaste") {
              const input = e.currentTarget;
              requestAnimationFrame(() => input.scrollTo(0, 0));
            }
          }}/>
      </div>
      <div className="pp-scroll">
        <table>
          <thead><tr>
            <th>{l("Well", "孔位")}</th><th>{l("Current name", "原名称")}</th><th>{l("New name", "新名称")}</th>
          </tr></thead>
          <tbody className="pp-rows">
            {targets.map(({ id, location, name }, i) => {
              const proposed = preview.names?.[i];
              return <tr data-well={location.well} key={id}>
                <td>{location.well}</td><td title={name}>{name}</td>
                <td title={proposed} data-changed={proposed != null && proposed !== name}>{proposed ?? "—"}</td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
      <footer>
        <span role={issue ? "alert" : "status"}>{issue || (preview.count
          ? l("Changed", "更改") + " · " + preview.count + " / " + targets.length
          : l("Names only", "仅修改样本名"))}</span>
        <button className="pp-close" onClick={close}>{l("Cancel", "取消")}</button>
        <button className="pp-apply" disabled={locked || !!issue || !preview.next} onClick={apply}
          title="Ctrl / ⌘ + Enter">{l("Apply", "应用")}</button>
      </footer>
    </dialog>, trigger.closest(".ff-studio") ?? document.body,
  );
}
