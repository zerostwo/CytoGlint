import { useLayoutEffect, useRef } from "react";
import { useI18n } from "./i18n";
import AfDeletionNotice from "./AfDeletionNotice";
import type { Sample } from "./types";
import type { SinglePlotReview } from "./single-plot-deletion";
import { sampleOptionKey } from "./report-preferences";
import "./styles/SinglePlotDeletion.css";

type Props = {
  review: SinglePlotReview;
  samples: Sample[];
  busy: boolean;
  error: string;
  cancel: () => void;
  confirm: () => void;
};

export function SinglePlotDeletion({review, samples, busy, error, cancel, confirm}: Props) {
  const {locale,t} = useI18n();
  const l = (en:string, cn:string) => locale === "zh-CN" ? cn : en;
  const dialog = useRef<HTMLDialogElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    back.current?.focus();
    return () => node.close();
  }, []);
  const group = (title:string, rows:string[]) => rows.length > 0 && <section>
    <h3>{title}</h3>
    <ul>{rows.map((row,i) => <li key={i}>{row}</li>)}</ul>
  </section>;
  const label = (row:{id:string; name:string}) => row.name + " · " + row.id;
  const scope = (key:string) => key === review.sample.id || key === sampleOptionKey(review.sample.id)
    ? review.sample.name : key === "@file" ? l("File report","文件报告") : key;
  return <dialog ref={dialog} className="plot-delete-dialog ff-confirmation" data-destructive=""
    aria-labelledby="plot-delete-title" aria-describedby="plot-delete-target" aria-busy={busy}
    onCancel={e=>{e.preventDefault();if(!busy)cancel()}}
    onKeyDown={e=>{e.stopPropagation();if(e.repeat && (e.key==="Enter" || e.key===" "))e.preventDefault()}}>
    <h2 id="plot-delete-title">{t("plots.deleteTitle")}</h2>
    <div className="plot-deletion-details" tabIndex={0}>
      <strong id="plot-delete-target">{review.sample.name} · {label(review.plot)}</strong>
      {review.limit && <p>{l("Recent-event display limit to remove","将移除最近事件显示限制")} · {
        "count" in review.limit ? review.limit.count + l(" events"," 个事件") : review.limit.percent + "%"
      }</p>}
      {group(t("plots.removedGates"),review.removed.map(g => label(g) +
        (g.logical ? l(" (logical)","（逻辑门）") : g.legacy ? l(" (descendant)","（下级门）") : "")))}
      {group(t("plots.resetPopulations"),review.reset.map(label))}
      {group(l("Gates kept with possible changes in membership","保留但事件归属可能改变的门"),review.retained.map(label))}
      {group(l("Downstream plots to recheck","需复核的下游图"),review.downstream.map(label))}
      {group(l("Other gates displayed here will be kept","此图显示的其他门会保留"),review.displayed.map(label))}
      {group(l("Report items that may change or lose their source","内容可能变化或失去来源的报告对象"),
        review.reports.map(r=>scope(r.id) + " · " + l("Page ","第 ") + r.page + l(""," 页") + " × " + r.count))}
      {group(l("Affected report selections","受影响的报告选图规则"),review.rules.map(scope))}
      {group(l("Overlays that may lose a source","可能失去来源的叠加图"),review.overlays)}
      {group(l("Fit views or results to recheck","需复核的拟合视图或结果"),review.fits)}
      {group(l("Affected compensation controls","受影响的补偿对照"),review.controls)}
      {group(l("Samples with linked compensation or spectral references","关联补偿或光谱参考的样本"),review.linkedControls)}
      {group(l("Saved tables to recheck","需复核的已保存表格"),review.tables)}
      {group(l("Saved heatmaps to recheck","需复核的已保存热图"),review.heat)}
      {!!review.removed.length && <p>{l(
        "Recheck downstream gates, statistics and linked tables. Minimize the plot to keep all links.",
        "请复核下游门、统计和关联表格。若要保留全部关联，可改用最小化。")}</p>}
      <AfDeletionNotice samples={samples} sampleId={review.sample.id} removedGateIds={review.removed.map(g=>g.id)}/>
      {error && <p role="alert">{error}</p>}
    </div>
    <footer className="modal-footer">
      <button type="button" ref={back} data-ff-cancel="" disabled={busy} onClick={cancel}>{t("plots.cancel")}</button>
      <button type="button" className="button danger" data-ff-accept="" disabled={busy||!!error}
        onClick={confirm}>{t("plots.confirmDelete")}</button>
    </footer>
  </dialog>;
}
