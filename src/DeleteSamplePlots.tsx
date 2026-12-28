import { useLayoutEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { EyeOff, LockKeyhole, Trash2, X } from "lucide-react";
import { useI18n } from "./i18n";
import { describePlotDeletion, type PlotLinks } from "./plot-deletion";
import type { SamplePlotsImpact, Workspace } from "./types";
import "./styles/DeleteSamplePlots.css";

type Props = PlotLinks & {
  plan: SamplePlotsImpact;
  workspace: Workspace;
  busy: boolean;
  error: string;
  confirm: () => void;
  close: () => void;
};

export default function DeleteSamplePlots({ plan, workspace, busy, error, confirm, close, reports, scope, overlay }: Props) {
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
  const title = zh ? "删除所有图" : "Delete all plots";
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const review = useMemo(() => describePlotDeletion(workspace.samples, plan, { reports, scope, overlay }),
    [workspace.samples, plan, reports, scope, overlay]);
  const disabled = busy || !!error || !review || review.blocked.size > 0;
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    cancel.current?.focus();
    return () => node.close();
  }, []);
  const changed = zh ? "图或门已变化，请重新打开菜单。" : "Plots or gates changed. Reopen the menu.";
  return createPortal(
    <dialog ref={dialog} className="tree-command-dialog delete-sample-plots"
      data-delete-sample-id={plan.sample_id} aria-label={title} aria-busy={busy}
      onCancel={e => {e.preventDefault(); if (!busy) close()}}>
      <header>
        <strong>{title}</strong>
        <button type="button" disabled={busy} aria-label={zh ? "关闭" : "Close"} onClick={close}><X size={14}/></button>
      </header>
      <section>
        {review && <>
          <div className="deletion-source">
            <b>{review.sample.name}</b>
            <span>{[review.sample.location?.plate, review.sample.location?.well, review.sample.id].filter(Boolean).join(" · ")}</span>
          </div>
          <div className="deletion-lists">
            <div>
              <strong data-delete-plot-count={review.plots.length}>{zh ? "图" : "Plots"} · {review.plots.length}</strong>
              <ul>
                {review.plots.map(p => <li key={p.id} data-delete-plot-id={p.id} title={p.name + " · " + p.id}>
                  <span>{p.name}</span>
                  {review.blocked.has(p.id) && <LockKeyhole size={12} aria-label={zh ? "受保护" : "Protected"}/>}
                  {!p.visible && <EyeOff size={12} aria-label={zh ? "已最小化" : "Minimized"}/>}
                  <small>{t(`plots.kind.${p.kind}`)}</small>
                </li>)}
              </ul>
            </div>
            <div>
              <strong data-delete-gate-count={review.gates.length}>{zh ? "关联门" : "Linked gates"} · {review.gates.length}</strong>
              <ul>
                {review.gates.map(g => <li key={g.id} data-delete-gate-id={g.id} title={g.name + " · " + g.id}>
                  <span>{g.name}</span>
                  <small>{g.logic ? (zh ? "逻辑门" : "Logical") : g.owner_plot_id
                    ? review.plotNames.get(g.owner_plot_id)
                    : (zh ? "下级门" : "Dependent")}</small>
                </li>)}
                {!review.gates.length && <li>{t("plots.none")}</li>}
              </ul>
            </div>
          </div>
          {review.blocked.size ? <p role="alert">{zh
            ? "含受保护的对照图或引用门，无法整组删除。可改用「关闭所有图」。"
            : "A control plot or referenced gate is protected. Use Close plots to minimize instead."}</p> : <>
            {!!(review.references || review.overlays) && <p role="alert">{zh
              ? "以下引用将失去来源" : "Links that will lose their source"} · {[
              review.references && (zh ? "报告对象 " : "Report items ") + review.references,
              review.overlays && (zh ? "叠加图 " : "Overlays ") + review.overlays,
            ].filter(Boolean).join(" · ")}</p>}
            <p>{zh ? "保留样本及原始事件。可一次撤销。" : "Sample and raw events stay intact. Undo restores the whole set."}</p>
          </>}
        </>}
        {(!review || error) && <p role="alert">{!review ? changed : error}</p>}
      </section>
      <footer>
        <button ref={cancel} type="button" data-cancel-delete-plots disabled={busy} onClick={close}>{t("plots.cancel")}</button>
        <button type="button" data-confirm-delete-plots disabled={disabled} onClick={confirm}>
          <Trash2 size={13}/>{title}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}
