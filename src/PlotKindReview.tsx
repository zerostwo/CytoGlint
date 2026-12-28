import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import AfDeletionNotice from "./AfDeletionNotice";
import { useI18n } from "./i18n";
import { isGeometricGate, type PlotKindImpact, type Sample } from "./types";
import "./styles/PlotKindReview.css";

type Props = {
  samples: Sample[];
  plan: PlotKindImpact;
  busy: boolean;
  error: string;
  close: () => void;
  confirm: () => void;
};

export default function PlotKindReview({ samples, plan, busy, error, close, confirm }: Props) {
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    cancel.current?.focus();
    return () => node.close();
  }, []);

  const sample = samples.find(s => s.id === plan.sample_id);
  const plot = sample?.plots.find(p => p.id === plan.plot_id);
  const logical = plan.dependent_logical_gate_ids ?? [];
  const removed = [...plan.owned_gate_ids, ...plan.legacy_descendant_gate_ids, ...logical];
  const names = new Map(sample?.gates.map(g => [g.id, g.name]));
  const targets = new Map(sample?.plots.map(p => [p.id, p.name]));
  const stale = !plot || plot.kind !== plan.from_kind || removed.some(id => !names.has(id))
    || plan.dependent_plot_ids.some(id => !targets.has(id));
  // An interval descending from a removed gate can be lost too.
  const kept = sample?.gates.filter(g => isGeometricGate(g) && g.owner_plot_id === plan.plot_id
    && g.shape?.type === "range" && !removed.includes(g.id)) ?? [];

  return createPortal(
    <dialog ref={dialog} className="tree-command-dialog plot-delete-dialog plot-kind-review"
      aria-labelledby="kind-review-title" aria-describedby="kind-review-source" aria-busy={busy}
      onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
      <header>
        <strong id="kind-review-title">{t("edit.convertTitle")}</strong>
        <button type="button" disabled={busy} aria-label={zh ? "关闭" : "Close"} onClick={close}><X size={14}/></button>
      </header>
      <section>
        <div id="kind-review-source">
          <div><span>{[sample?.location?.well, sample?.display_name ?? sample?.name, plan.sample_id].filter(Boolean).join(" · ")}</span>
            <strong>{plot?.name ?? plan.plot_id}</strong></div>
          <strong>{t(`plots.kind.${plan.from_kind}`)} → {t(`plots.kind.${plan.to_kind}`)}</strong>
        </div>
        <div className="kind-review-lists">
          <div>
            <strong>{t("plots.removedGates")} · {removed.length}</strong>
            <ul>{removed.map(id =>
              <li key={id} data-remove-gate={id} title={id}>
                <span>{names.get(id) ?? id}</span>
                {logical.includes(id) ? <small>{zh ? "逻辑门" : "Logical"}</small>
                  : plan.legacy_descendant_gate_ids.includes(id) && <small>{zh ? "下级门" : "Descendant"}</small>}
              </li>)}</ul>
          </div>
          <div>
            <strong>{t("plots.resetPopulations")} · {plan.dependent_plot_ids.length}</strong>
            <ul>{plan.dependent_plot_ids.map(id =>
              <li key={id} data-reset-plot={id} title={id}>{targets.get(id) ?? id}</li>)}
              {!plan.dependent_plot_ids.length && <li>{t("plots.none")}</li>}
            </ul>
          </div>
        </div>
        {!!kept.length && <p className="kind-review-kept">
          <strong>{zh ? "保留的范围门" : "Range gates retained"} · {kept.length}</strong>{" "}
          {kept.map(g => <span key={g.id} data-keep-gate={g.id} title={g.id}>{g.name}</span>)}
        </p>}
        <AfDeletionNotice samples={samples} sampleId={plan.sample_id} removedGateIds={removed}/>
        {stale && <p role="alert">{zh ? "图或门已变化，请重新打开菜单。" : "Plots or gates changed. Reopen the menu."}</p>}
        {error && <p role="alert">{error}</p>}
      </section>
      <footer>
        <span>{zh ? "可一步撤销" : "Undo in one step"}</span>
        <button type="button" ref={cancel} disabled={busy} onClick={close}>{t("plots.cancel")}</button>
        <button type="button" className="danger" disabled={busy || stale} onClick={confirm}>
          {t("edit.convertConfirm")}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}
