import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Grid2X2, Printer, X } from "lucide-react";
import { useI18n } from "./i18n";
import { overviewPage, type Overview } from "./plate-overview";
import { dimensions, typeLabel, type PlateType } from "./plate-view";
import "./styles/PlateOverview.css";

type Props = {
  data: Overview;
  labels?: ReadonlyMap<string,string>;
  preferred?: string;
  layouts?: ReadonlyMap<string, PlateType>;
  draft?: boolean;
  close: () => void;
};

export function PlateViewButton({ open, disabled }: { open: () => void; disabled: boolean }) {
  const label = useI18n().locale === "zh-CN" ? "孔板视图" : "Plate view";
  return <button type="button" className="plate-view-open" aria-label={label}
    title={label} aria-haspopup="dialog" onClick={open} disabled={disabled}><Grid2X2 size={14}/></button>;
}

// Print only the visible plate, with no editable workspace or other wells.
// Cloning text nodes preserves literal sample names even when they contain HTML.
function printPlate(table: HTMLTableElement, caption: string, dense: boolean) {
  const frame = document.createElement("iframe");
  frame.className = "pv-print";
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  document.body.appendChild(frame);
  try {
    const target = frame.contentWindow!, doc = target.document;
    const css = doc.createElement("style");
    css.textContent = `
      @page { size: landscape; margin: 9mm }
      body { margin:0; color:black; font: ${dense ? 7 : 9}pt Arial,sans-serif }
      table { border-collapse:collapse; table-layout:fixed; width:100% }
      caption { font-weight:bold; text-align:left; padding-bottom:6pt; overflow-wrap:anywhere }
      th,td { padding:2pt; border:.5pt solid #7990a0; overflow-wrap:anywhere; text-align:center }
      th:first-child { width:16pt }
      td { height:${dense ? 21 : 38}pt }
      tr { break-inside:avoid }
      td div+div { border-top:.5pt solid #aabcc5 }
      span,small { display:block; font-size:inherit }
      span { font-weight:bold }
    `;
    doc.head.append(css);
    const clone = table.cloneNode(true) as HTMLTableElement;
    clone.removeAttribute("style");
    clone.createCaption().textContent = caption;
    doc.body.append(clone);
    const cleanup = () => window.setTimeout(() => frame.remove(), 0);
    target.addEventListener("afterprint", cleanup, {once:true});
    window.setTimeout(cleanup, 120000);
    target.print();
  } catch (e) {
    frame.remove();
    throw e;
  }
}

export default function PlateOverview({data, preferred, layouts, labels, draft, close}: Props) {
  const zh = useI18n().locale === "zh-CN";
  const l = (en:string, cn:string) => zh ? cn : en;
  const title = l("Plate view","孔板视图");
  const [id, select] = useState(preferred);
  const [specimens, showNames] = useState(true);
  const [events, showEvents] = useState(true);
  const [error, fail] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const { plate, type, visible, count, total } = overviewPage(data, id, layouts, events);
  const [rows, cols] = dimensions(type);
  const label = (p:string) => labels?.get(p) || p || l("No plate ID", "无板号");
  const status = draft ? l("Preview", "草稿预览") : l("Read only","只读");
  const summary = l("Samples","样本")+" "+count+" / "+total;
  const specimenLabel = l("Show specimen name","显示标本名");
  const recordedLabel = l("Show samples with data","显示有数据的样本");
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const print = () => {
    if (!table.current) return;
    fail(false);
    try {
      const text = [title, status, label(plate), typeLabel(type,l), summary,
        ...(!events ? [l("Samples with data hidden","已隐藏有数据的样本")] : [])].join(" · ");
      printPlate(table.current, text, cols > 12);
    } catch { fail(true); }
  };
  return createPortal(<dialog className="plate-overview" ref={dialog} aria-label={title}
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.preventDefault();e.stopPropagation();close()}}>
    <header><Grid2X2 size={15}/><strong>{title}</strong><span>{status}</span>
      <button type="button" onClick={close} aria-label={l("Close","关闭")}><X size={15}/></button>
    </header>
    <div className="pv-strip">
      <label>{l("Plate","板号")}<select value={plate} onChange={e=>select(e.target.value)}
        disabled={!data.plates.size} title={label(plate)}>
        {[...data.plates.keys()].map(p=><option key={p} value={p}>{label(p)}</option>)}
      </select></label>
      <label><input type="checkbox" checked={specimens} onChange={e=>showNames(e.target.checked)}/>{specimenLabel}</label>
      <label><input type="checkbox" checked={events} onChange={e=>showEvents(e.target.checked)}/>{recordedLabel}</label>
      <button type="button" onClick={print} disabled={!total} className="pv-print-button">
        <Printer size={14}/>{l("Print","打印")}</button>
    </div>
    <div className="pv-scroll" key={plate} tabIndex={0}>
      {!total ? <p>{l("No well assignments.","尚未分配孔位。")}</p> :
        <table ref={table} style={{minWidth:26+cols*78}} aria-label={label(plate)}>
          <thead><tr><th/>{Array.from({length:cols}, (_, c)=><th scope="col" key={c}>{c+1}</th>)}</tr></thead>
          <tbody>{Array.from({length:rows}, (_, r)=>{
            const letter=String.fromCharCode(65+r);
            return <tr key={letter}><th scope="row">{letter}</th>
              {Array.from({length:cols},(_,c)=>{
                const well=letter+(c+1);
                return <td key={well} data-slot={well}>
                  {visible.get(well)?.map((entry,i)=>{
                    const detail = entry.events===null ? l("Planned","预排") :
                      (entry.acquisition ? "SD "+entry.acquisition+" · " : "")+entry.events.toLocaleString("en-US");
                    return <div key={i} data-active={entry.active} data-planned={entry.events===null}
                      title={[well, specimens && entry.specimen, entry.name, detail].filter(Boolean).join(" · ")}>
                      {specimens && entry.specimen && <span>{entry.specimen}</span>}
                      <b>{entry.name}</b><small>{detail}</small>
                    </div>;
                  })}
                </td>;
              })}</tr>;
          })}</tbody>
        </table>}
    </div>
    <footer>
      {error ? <span role="alert">{l("Unable to open print dialog.","无法打开打印窗口。")}</span> :
        <span role="status">{total>0 && typeLabel(type,l)+" · "}{summary}
          {!!data.unmapped && " · "+l("Unplaced","未排孔")+" "+data.unmapped}</span>}
      <button type="button" onClick={close}>{l("OK","确定")}</button>
    </footer>
  </dialog>, document.body);
}
