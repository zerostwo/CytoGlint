import { memo, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "./i18n";
import { auditColumns, auditLabel, defaultAuditColumns, readAuditColumns, type AuditColumn, type AuditRow } from "./file-audit";
import { auditSlice, auditWidths } from "./audit-table";
import type { ReportItem } from "./report-layout";
import "./styles/AuditTable.css";

export function AuditColumns({ value, onChange, close }: {
  value: AuditColumn[];
  onChange: (next: AuditColumn[]) => void;
  close: () => void;
}) {
  const zh = useI18n().locale === "zh-CN";
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, change] = useState(() => readAuditColumns(value) ?? defaultAuditColumns);
  const name = zh ? "筛选列" : "Filter columns";
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(
    <dialog className="audit-columns" aria-label={name} ref={dialog}
      onCancel={e => { e.preventDefault(); e.stopPropagation(); close(); }}
      onKeyDown={e => e.stopPropagation()}>
      <form onSubmit={e => {
        e.preventDefault();
        e.stopPropagation();
        if (!draft.length) return;
        onChange([...draft]);
        close();
      }}>
        <header><strong>{name}</strong><span>{zh ? "文件审计轨迹" : "File audit trail"}</span></header>
        <div className="audit-column-list">
          {auditColumns.map(col => (
            <label key={col}>
              <input type="checkbox" data-audit-column={col} checked={draft.includes(col)}
                onChange={e => change(e.target.checked
                  ? auditColumns.filter(key => key === col || draft.includes(key))
                  : draft.filter(key => key !== col))}/>
              {auditLabel(col, zh)}
            </label>
          ))}
        </div>
        <footer>
          <button type="button" onClick={() => change([...auditColumns])}>{zh ? "全选" : "All"}</button>
          <button type="button" onClick={() => change(defaultAuditColumns)}>{zh ? "默认" : "Default"}</button>
          <output>{draft.length} / {auditColumns.length}</output>
          <button type="button" className="audit-cancel" onClick={close}>{zh ? "取消" : "Cancel"}</button>
          <button type="submit" className="audit-apply" disabled={!draft.length}>{zh ? "确定" : "OK"}</button>
        </footer>
      </form>
    </dialog>, document.body);
}

export const AuditTable = memo(function AuditTable({ item, rows, zh }: {
  item: ReportItem;
  rows?: readonly AuditRow[];
  zh: boolean;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const part = auditSlice(item, rows);
  useLayoutEffect(() => {
    const node = frame.current;
    if (!node) return;
    const spills = () => node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1;
    let printOverflow = false;
    // A manual report can be printed while only one page is on screen.
    // Also measure each hidden page at 100% before authorizing output.
    const paper = node.closest<HTMLElement>(".report-paper");
    if (paper) {
      const original = paper.style.cssText;
      try {
        Object.assign(paper.style, { display: "block", position: "fixed", left: "-200vw", zoom: "1" });
        printOverflow = spills();
      } finally { paper.style.cssText = original; }
    }
    const check = () => setOverflow(printOverflow || (!!node.clientWidth && spills()));
    check();
    const observer = new ResizeObserver(check);
    observer.observe(node);
    observer.observe(node.firstElementChild!);
    return () => observer.disconnect();
  }, [item, rows, zh]);
  if (!rows || !part)
    return <div className="report-missing" data-report-blocked="unavailable">
      {zh ? "文件审计记录不可用，请重新载入。" : "File audit records unavailable. Reload the source."}
    </div>;

  const { columns, values } = part;
  const title = (zh ? "文件审计轨迹" : "File audit trail") + " · " +
    (item.start + 1) + "–" + (item.start + item.limit) + " / " + rows.length;
  return (
    <div ref={frame} className="audit-frame"
      data-audit-start={item.start} data-audit-count={item.limit} data-audit-total={rows.length}
      data-report-blocked={overflow ? "overflow" : undefined}>
      <div className="report-data">
        <b>{title}</b>
        <table aria-label={title}>
          <colgroup>
            {auditWidths(columns).map((width, i) => <col key={columns[i]} style={{ width: width * 100 + "%" }}/>)}
          </colgroup>
          <thead><tr>{columns.map(col =>
            <th key={col} scope="col" data-column={col}>{auditLabel(col, zh)}</th>
          )}</tr></thead>
          <tbody>{values.map((row, i) => (
            <tr key={i}>{columns.map(col => <td key={col}>{row[col]}</td>)}</tr>
          ))}</tbody>
        </table>
      </div>
      {overflow && <span className="report-missing">
        {zh ? "审计表溢出，请调整尺寸或筛选列。" : "Audit table overflow. Resize or filter columns."}
      </span>}
    </div>
  );
});
