import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Link2, Redo2, Undo2, X } from "lucide-react";
import { publishedGroups, linkedTo, reasonLabel, type Receipt, type ImportLink } from "./compensation-inheritance";
import { undoCompensation, redoCompensation, linkOrdinarySpecimen } from "./bridge";
import { useOrdinaryGainCheck } from "./OrdinaryGainCheck";
import TransferDialog from "./TransferDialog";
import { useI18n } from "./i18n";
import { formatNumber } from "./display-number";
import type { Workspace } from "./types";
import "./styles/InheritanceSummary.css";

type Props = {
  workspace: Workspace;
  receipt: Receipt;
  busy: boolean;
  run: (action: () => Promise<Workspace>) => Promise<boolean>;
};
type History = { token: WeakRef<Workspace>; redo: boolean };
const n = (count: number) => formatNumber(count, 0);
export default function InheritanceSummary({ workspace: w, receipt, busy, run }: Props) {
  const { locale, diagnostic } = useI18n();
  const zh = locale === "zh-CN";
  const l = (en: string, cn: string) => zh ? cn : en;
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, show] = useState(false);
  const [selected, select] = useState<ImportLink>();
  const [transfer, preview] = useState<ImportLink>();
  const [navigation, remember] = useState<History>();
  const [error, fail] = useState("");
  const { forSample, samples } = useMemo(() => publishedGroups(w), [w]);
  const { rows } = receipt;
  const name = (id: string) => {
    const sample = samples.get(id);
    return sample?.display_name || sample?.name || id;
  };
  const follows = (r: ImportLink) => linkedTo(samples.get(r.sample_id)) === r.source_id;
  const active = rows.filter(follows).length;
  const unknown = rows.filter(r=>r.unknown && follows(r)).length;
  const count = n(active) + "/" + n(rows.length);
  const summary = l("Group links ", "组内链接 ") + count +
    (unknown ? " · " + l("Check gain ", "增益待核 ") + n(unknown) : "");
  const pending = rows.length !== active || unknown > 0;
  const nav = navigation?.token.deref() === w ? navigation :
    receipt.initial?.deref() === w ? { token: receipt.initial, redo: false } : undefined;
  const current = selected && forSample(selected.sample_id);
  const aggregate = current?.node.control?.kind === "ordinary_specimen" ? current.node.control.specimen_id : undefined;
  const targets = useMemo(()=>selected ? [selected.sample_id] : [],[selected]);
  const gains = useOrdinaryGainCheck(w, open && !!current && current.id === selected?.source_id,
    current && !aggregate ? samples.get(current.id) : undefined, aggregate && current?.node.id, targets);

  useLayoutEffect(() => {
    if (!open || !dialog.current) return;
    const d = dialog.current;
    d.showModal();
    return () => d.close();
  }, [open]);
  function close() {
    if (busy || transfer) return;
    show(false);
    select(undefined);
    fail("");
  }
  async function execute(command: () => Promise<Workspace>, history?: History) {
    fail("");
    let next:Workspace|undefined;
    let message="";
    const ok=await run(async () => {
      try {
        next=await command();
        return next;
      } catch (e) {
        message=diagnostic(e instanceof Error ? e.message : String(e));
        throw e;
      }
    });
    if (!ok || !next) {
      fail(message || l("No changes applied.", "未应用更改。"));
      return;
    }
    select(undefined);
    remember(history ? { token:new WeakRef(next), redo:!history.redo } : undefined);
  }
  return <>
    <button type="button" className="inheritance-summary" data-attention={pending} disabled={busy}
      aria-haspopup="dialog" onClick={()=>show(true)} title={l("Compensation on last import", "上次导入的补偿")}>
      <Link2 size={13}/><span aria-live="polite">{summary}</span><ChevronRight size={13}/>
    </button>
    {open && createPortal(
      <dialog ref={dialog} className="ff-preferences inheritance-review" aria-labelledby="inheritance-heading"
        onCancel={e=>{e.preventDefault();close()}} onKeyDown={e=>e.stopPropagation()}>
        <header>
          <strong id="inheritance-heading">{l("Compensation on last import", "上次导入的补偿")}</strong>
          <button aria-label={l("Close","关闭")} disabled={busy} onClick={close}><X size={15}/></button>
        </header>
        <div className="ih-content">
          <div className="ih-scroll">
            <table>
              <thead><tr>
                <th>{l("Sample", "样本")}</th><th>{l("Control", "对照")}</th>
                <th>{l("Current link", "当前链接")}</th><th>{l("Import check", "导入检查")}</th>
                <th>{l("Review", "核对")}</th>
              </tr></thead>
              <tbody>{rows.map(row=>{
                const s = samples.get(row.sample_id);
                const owner = forSample(row.sample_id);
                const same = !!owner && owner.id === row.source_id;
                const linked = follows(row);
                const other = !linked && !!linkedTo(s);
                const check = row.reason === "gain" || row.reason === "matrix" || row.status === "linked";
                const isAggregate=owner?.node.control?.kind==="ordinary_specimen";
                const canLink = !linked && !other && same && check;
                const label = (s?.location?.well ? s.location.well + " · " : "") + name(row.sample_id);
                return <tr key={row.sample_id} data-inherited-id={row.sample_id} data-current={linked}
                  data-status={row.status} data-reason={row.reason ?? ""} data-unknown={row.unknown}
                  data-selected={row === selected}>
                  <td title={label + " · " + row.sample_id}>{label}</td>
                  <td>{same ? owner.name : name(row.source_id)}</td>
                  <td>{linked ? l("Linked","已链接") : other ? l("Other","其他对照") : l("Independent","独立")}</td>
                  <td className="ih-result">{reasonLabel(row,zh)}</td>
                  <td><div className="ih-tools">
                    {same && check && <button type="button" disabled={busy} aria-expanded={row===selected}
                      onClick={()=>{fail("");select(row === selected ? undefined : row)}}>
                      {l("Gains","增益")}
                    </button>}
                    {canLink && <button type="button" data-inheritance-link="" disabled={busy}
                      onClick={()=>isAggregate ? select(row) : preview(row)}>{l("Link…","链接…")}</button>}
                  </div></td>
                </tr>
              })}</tbody>
            </table>
          </div>
          {selected && current && current.id === selected.source_id && <section className="sharing-settings ih-gains">
            <strong>{current.name} → {name(selected.sample_id)}</strong>
            {gains.panel}
            {aggregate && !linkedTo(samples.get(selected.sample_id)) && <div className="ih-aggregate">
              <span>{l("Replace the current matrix and follow the control specimen.", "替换当前矩阵并跟随对照标本。")}</span>
              <button type="button" className="button compact" disabled={busy||gains.blocked}
                onClick={()=>void execute(()=>linkOrdinarySpecimen(aggregate, targets))}>{l("Confirm link","确认链接")}</button>
            </div>}
          </section>}
          {error && <p role="alert">{error}</p>}
        </div>
        <footer>
          <span>{summary}</span>
          {nav && (nav.redo ?
            <button type="button" className="ih-history" data-inheritance-redo="" disabled={busy}
              onClick={()=>void execute(redoCompensation,nav)}><Redo2 size={13}/>{l("Redo links","重做自动链接")}</button> :
            <button type="button" className="ih-history" data-inheritance-undo="" disabled={busy}
              title={l("Keep the imported samples and their locations.", "保留新导入的样本和位置。")}
              onClick={()=>void execute(undoCompensation,nav)}><Undo2 size={13}/>{l("Undo links","撤销自动链接")}</button>)}
          <button type="button" disabled={busy} onClick={close}>{l("Done","完成")}</button>
        </footer>
      </dialog>, document.body)}
    {transfer && <TransferDialog workspace={w} busy={busy} run={run}
      action={{kind:"link",source:transfer.source_id,ids:[transfer.sample_id]}}
      close={()=>preview(undefined)}/>}
  </>;
}
