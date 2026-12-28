import {spaceFetch} from "./space-context.ts";
import { AuditLogButton } from "./AuditLog";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Columns3, Download, FileText, History, Search, X } from "lucide-react";
import { useI18n } from "./i18n";
import { downloadBlob } from "./fit-report";
import {
  auditColumns, auditCsv, auditLabel, auditResults, defaultAuditColumns, parseAudit,
  type AuditColumn, type AuditFilter, type AuditRow, type AuditSort,
} from "./file-audit";
import { readDefaultAuditColumns } from "./report-preferences";
import "./styles/FileAudit.css";

export async function loadAudit(key: string, sha: string, signal: AbortSignal): Promise<AuditRow[]> {
  if (!/^[a-f0-9]{64}$/.test(key) || !/^[a-f0-9]{64}$/.test(sha)) throw new Error("Invalid audit source");
  const response = await spaceFetch("/api/ncf-audit/" + key + "?sha=" + sha, {
    credentials: "same-origin", cache: "no-store", signal,
  });
  if (!response.ok) throw Object.assign(new Error("File audit request failed"), { status: response.status });
  const bytes = await response.arrayBuffer();
  signal.throwIfAborted();
  if (bytes.byteLength > 4 * 1024 * 1024) throw Object.assign(new Error("File audit too large"), { status: 413 });
  return parseAudit(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)), key, sha);
}

type Props = {
  name: string;
  rows: AuditRow[];
  close: () => void;
  report: (columns: AuditColumn[]) => void;
};

const pageSize = 100;
const initial: AuditFilter = { search: "" };
const newest: AuditSort = { column: "time", descending: true };

export default function FileAudit({ name, rows, close, report }: Props) {
  const zh = useI18n().locale === "zh-CN";
  const l = (en: string, cn: string) => zh ? cn : en;
  const title = l("File audit trail", "文件审计轨迹");
  const filter = l("Filter columns", "筛选列");
  const hide = l("Close", "关闭");
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLElement>(null);
  const [columns, show] = useState(readDefaultAuditColumns);
  const [draft, edit] = useState(initial);
  const [query, apply] = useState(initial);
  const [sort, order] = useState(newest);
  const [page, move] = useState(0);
  const pending = draft.user !== query.user || draft.action !== query.action || draft.search !== query.search;
  const results = useMemo(() => auditResults(rows, query, sort), [rows, query, sort]);
  const pages = Math.max(1, Math.ceil(results.length / pageSize));
  const start = page * pageSize;
  const visible = results.slice(start, start + pageSize);
  const choices = useMemo(() => {
    const values = (column: "action" | "user") => Array.from(new Set(rows.map(row => row[column]))).sort();
    return { action: values("action"), user: values("user") };
  }, [rows]);

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    search.current?.focus();
    return () => node.close();
  }, []);
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [page, results]);
  function setColumns(next: AuditColumn[]) {
    if (!next.length) return;
    if (!next.includes(sort.column)) {
      order({ column: next[0], descending: next[0] === "time" });
      move(0);
    }
    show(next);
  }
  function run(next: AuditFilter) {
    apply(next);
    move(0);
  }
  function exportRows() {
    const blob = new Blob([auditCsv(results, columns, zh)], { type: "text/csv;charset=utf-8" });
    const base = name.split(/[\\/]/).pop()?.replace(/\.ncf$/i, "").replace(/[<>:"|?*\p{Cc}]/gu, "_");
    downloadBlob(blob, (base?.slice(0, 80) || "CytoGlint") + "-audit.csv");
  }
  const allRows = l("All source rows with the selected columns. Filters do not apply.",
    "使用所选列和源文件的全部记录，不受当前筛选影响。");

  return createPortal(<dialog ref={dialog} className="ff-preferences file-audit" aria-labelledby="fa-title"
    onCancel={event => { event.preventDefault(); close(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (!picker.current?.open && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        search.current?.select();
      }
    }}>
    <header>
      <History size={15}/><strong id="fa-title">{title}</strong>
      <span title={name}>{name}</span>
      <button aria-label={hide} onClick={close}><X size={15}/></button>
    </header>
    <form className="fa-controls" onSubmit={event => { event.preventDefault(); run(draft); }}>
      {(["user", "action"] as const).map(col =>
        <label key={col}>{auditLabel(col, zh)}
          <select className={"fa-" + col} value={draft[col] === undefined ? "" : choices[col].indexOf(draft[col])}
            onChange={e => edit({ ...draft, [col]: e.target.value === "" ? undefined : choices[col][Number(e.target.value)] })}>
            <option value="">{l("All", "全部")}</option>
            {choices[col].map((value, i) =>
              <option value={i} key={i}>{value || l("(blank)", "（空白）")}</option>)}
          </select>
        </label>)}
      <input ref={search} type="search" className="fa-search" aria-label={l("Search all fields", "搜索全部字段")}
        placeholder={l("Search all fields", "搜索全部字段")} value={draft.search}
        onChange={e => edit({ ...draft, search: e.target.value })}/>
      <button className="fa-query" type="submit"><Search size={13}/>{l("Query", "查询")}</button>
      <button className="fa-clear" type="button" onClick={() => { edit(initial); run(initial); }}>
        {l("Clear", "清除")}
      </button>
      <button className="fa-columns" type="button" aria-haspopup="dialog" onClick={() => picker.current?.showModal()}>
        <Columns3 size={13}/>{filter}
      </button>
    </form>
    <section className="fa-scroll" ref={scroll} tabIndex={0} aria-label={title}>
      <table aria-label={title}>
        <thead onContextMenu={event => { event.preventDefault(); picker.current?.showModal(); }}
          onKeyDown={event => {
            if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
              event.preventDefault();
              picker.current?.showModal();
            }
          }}>
          <tr>{columns.map(col => {
            const active = sort.column === col;
            return <th key={col} data-column={col} scope="col"
              aria-sort={active ? (sort.descending ? "descending" : "ascending") : undefined}>
              <button title={l("Sort · Right-click for columns", "排序 · 右键筛选列")} onClick={() => {
                order({ column: col, descending: active ? !sort.descending : false });
                move(0);
              }}>
                {auditLabel(col, zh)}{active && <span aria-hidden>{sort.descending ? " ▾" : " ▴"}</span>}
              </button>
            </th>;
          })}</tr>
        </thead>
        <tbody>
          {visible.map((row, index) =>
            <tr key={start + index}>{columns.map(col =>
              <td key={col} data-column={col} dir="auto">{row[col]}</td>)}</tr>)}
          {!visible.length && <tr><td className="fa-empty" colSpan={columns.length}>{rows.length
            ? l("No matching records", "没有符合条件的记录")
            : l("No file audit records", "源文件中没有审计记录")}</td></tr>}
        </tbody>
      </table>
    </section>
    <footer>
      <output className="fa-count">
        {pending ? l("Query to apply filters", "点查询应用筛选")
          : l("Records ", "记录 ") + results.length.toLocaleString() + " / " + rows.length.toLocaleString()}
      </output>
      {pages > 1 && <nav>
        <button className="fa-prev" aria-label={l("Previous page", "上一页")} disabled={!page}
          onClick={() => move(page - 1)}><ChevronLeft size={14}/></button>
        <span>{page + 1} / {pages}</span>
        <button className="fa-next" aria-label={l("Next page", "下一页")} disabled={page + 1 >= pages}
          onClick={() => move(page + 1)}><ChevronRight size={14}/></button>
      </nav>}
      <button className="fa-export" onClick={exportRows} disabled={pending || !results.length}
        title={l("All matching rows and displayed columns", "全部匹配记录和当前显示列")}>
        <Download size={13}/>{l("Export CSV", "导出 CSV")}
      </button>
      <AuditLogButton initial="file"/>
      <button className="fa-report" title={allRows} aria-description={allRows}
        onClick={() => report([...columns])} disabled={!rows.length}>
        <FileText size={13}/>{l("File report", "文件报告")}
      </button>
      <button className="fa-close" onClick={close}>{hide}</button>
    </footer>
    <dialog ref={picker} className="ff-preferences column-options fa-picker" aria-label={filter}
      onCancel={event => event.stopPropagation()}>
      <header>
        <strong>{filter}</strong>
        <button aria-label={hide} onClick={() => picker.current?.close()}><X size={15}/></button>
      </header>
      <div>{auditColumns.map(col => {
        const checked = columns.includes(col);
        return <label key={col}>
          <input type="checkbox" value={col} checked={checked} disabled={checked && columns.length === 1}
            onChange={() => setColumns(auditColumns.filter(k => k === col ? !checked : columns.includes(k)))}/>
          {auditLabel(col, zh)}
        </label>;
      })}</div>
      <footer>
        <button onClick={() => setColumns([...auditColumns])}>{l("All", "全选")}</button>
        <button onClick={() => { show(defaultAuditColumns); order(newest); move(0); }}>{l("Reset", "恢复默认")}</button>
        <button onClick={() => picker.current?.close()}>{l("Done", "完成")}</button>
      </footer>
    </dialog>
  </dialog>, document.body);
}
