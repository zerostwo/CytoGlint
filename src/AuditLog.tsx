import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Columns3, Download, FolderOpen, History, Search, X } from "lucide-react";
import { useI18n } from "./i18n";
import { downloadBlob } from "./fit-report";
import { lastMonth, logCsv, LogError, logResults, maxLogBytes, parseLog, type LogFilters, type LogKey, type LogSheet } from "./audit-log";
import "./styles/FileAudit.css";
import "./styles/AuditLog.css";

type Kind = "system" | "file";
type Source = { name:string; table:LogSheet };
type Props = { disabled?:boolean; initial?:Kind; local?:()=>Source };

export function AuditLogButton({disabled, initial="system", local}:Props) {
  const zh = useI18n().locale==="zh-CN";
  const [source,open] = useState<Source | Kind>();
  const [invalid, warn] = useState(false);
  const title = local ? (zh?"查询与导出":"Query & export") : (zh?"审计轨迹":"Audit trails");
  return <>
    <button type="button" className="al-launch" aria-haspopup="dialog" disabled={disabled}
      title={local?title:zh?"系统与文件审计轨迹 · 打开 CSV":"System and file audit trails · Open CSV"}
      onClick={()=>{
        try { open(local ? local() : initial); warn(false); }
        catch { warn(true); }
      }}><History size={14}/>{title}</button>
    {invalid && <span role="alert">{zh?"请先缩小范围，检查时间和记录数（最多 50,000 条）。":"Check timestamps or narrow the search to 50,000 records."}</span>}
    {source && <AuditLog source={source} close={()=>open(undefined)}/>}
  </>;
}

export function AuditLog({source,close}:{source:Source|Kind;close:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const zh = useI18n().locale === "zh-CN";
  const l = (en:string,cn:string)=>zh?cn:en;
  const local = typeof source !== "string";
  const [kind, switchKind] = useState<Kind>(local ? "system" : source);
  const [loaded,setLoaded] = useState<Partial<Record<Kind,Source>>>({});
  const [error, fail] = useState("");
  const [busy, reading] = useState(false);
  const current = local ? source : loaded[kind];
  const title = local ? l("Browser history","浏览器操作记录") : l("Audit trails · Local CSV","审计轨迹 · 本机 CSV");
  const load = l("Open CSV…","打开 CSV…");
  const tabs = { system:l("System audit trail","系统审计轨迹"), file:l("File audit trail","文件审计轨迹") };
  useLayoutEffect(()=>{
    const d = dialog.current!;
    d.showModal();
    return ()=>d.close();
  },[]);
  async function read(file:File) {
    reading(true);
    fail("");
    setLoaded(prev=>({...prev,[kind]:undefined}));
    try {
      if (file.size > maxLogBytes) throw new LogError("limit");
      const table = parseLog(new Uint8Array(await file.arrayBuffer()),kind);
      setLoaded(prev=>({...prev,[kind]:{name:file.name,table}}));
    } catch (e) {
      const reason = e instanceof LogError ? e.message : "read";
      const at = e instanceof LogError && e.line ? l("Record ","第 ")+e.line+l(" · "," 条 · ") : "";
      fail(at + (reason === "limit" ? l("Limit of 16 MiB, 50,000 records, 64 columns or 32,768 characters per field exceeded.","最多 16 MiB、50,000 条、64 列，每格 32,768 字符。") :
        reason === "headers" ? l("Use unique headers including Time and Action.","列名须唯一，且包含时间和操作。") :
        reason === "time" ? l("Check the date and time. Use YYYY-MM-DD HH:mm:ss.","请检查日期和时间，格式为 YYYY-MM-DD HH:mm:ss。") :
        reason === "format" ? l("Check the quotes and number of fields.","请检查引号和列数。") :
        l("Cannot read this file. Use UTF-8 or UTF-16 with BOM.","无法读取，请使用 UTF-8 或带 BOM 的 UTF-16。")));
    } finally {reading(false)}
  }
  return createPortal(<dialog ref={dialog} className="ff-preferences file-audit audit-log" aria-label={title}
    onCancel={e=>{e.stopPropagation();e.preventDefault();close()}}
    onKeyDown={e=>{
      e.stopPropagation();
      const d = dialog.current;
      if ((e.metaKey||e.ctrlKey) && e.key.toLowerCase()==="f" && !d?.querySelector("dialog[open]")) {
        e.preventDefault();
        const search = d?.querySelector<HTMLInputElement>(".fa-search");
        search?.focus(); search?.select();
      }
    }}>
    <header><History size={15}/><strong>{title}</strong><span dir="auto" title={current?.name}>{current?.name}</span>
      <button aria-label={l("Close","关闭")} onClick={close}><X size={15}/></button></header>
    {!local && <nav className="al-tabs">
      {(["system","file"] as const).map(k=><button key={k} className={"al-"+k} aria-pressed={k===kind}
        disabled={busy} onClick={()=>{switchKind(k);fail("")}}>{tabs[k]}</button>)}
      <input hidden type="file" ref={input} accept=".csv,.tsv,text/csv" onChange={e=>{
        const file=e.currentTarget.files?.[0]; e.currentTarget.value="";
        if (file) void read(file);
      }}/>
      <button className="al-open" disabled={busy} onClick={()=>input.current?.click()}><FolderOpen size={14}/>{load}</button>
    </nav>}
    {current ? <LogGrid key={kind} source={current} close={close} zh={zh}/> :
      <div className="al-empty">
        <History size={24}/>
        <strong>{busy ? l("Reading…","读取中…") : l("Open an exported CSV","打开导出的 CSV")}</strong>
        {error ? <span role="alert">{error}</span> :
          <span>{l("Include Time and Action. Files stay in this tab.","请保留时间和操作列。文件仅在当前标签页读取。")}</span>}
      </div>}
  </dialog>,document.body);
}

const pageSize = 100;
const blank:LogFilters = {from:"",to:"",search:"",selected:{}};
function LogGrid({source:{name,table},close,zh}:{source:Source;close:()=>void;zh:boolean}) {
  const l=(en:string,cn:string)=>zh?cn:en;
  const picker = useRef<HTMLDialogElement>(null);
  const scroll = useRef<HTMLElement>(null);
  const isFile = table.kind === "file";
  const labels:Partial<Record<LogKey,string>> = {
    group:l("User group","用户组"), user:l("User","用户"), category:l("Category","类别"),
    action:l("Action","操作"), rank:l("Rank","级别"), status:l("Status","状态"),
  };
  const [query,setQuery] = useState<LogFilters>(()=>isFile ? blank : {...blank,...lastMonth()});
  const [draft,edit] = useState(query);
  const [sort,order] = useState({column:table.index.time!,desc:true});
  const all = table.headers.map((_,i)=>i);
  const [shown,show] = useState(all);
  const [page,move] = useState(0);
  const pending = draft !== query;
  const invalid = !!draft.from && !!draft.to && draft.from>draft.to;
  const rows = useMemo(()=>logResults(table,query,sort.column,sort.desc),[table,query,sort]);
  const pages = Math.max(1,Math.ceil(rows.length/pageSize));
  const choices = useMemo(()=>{
    const fields:LogKey[] = table.kind==="local" ? ["status","action"] :
      table.kind==="file" ? ["group","user","category","action"] : ["rank","group","user","category","action"];
    return fields.filter(k=>table.index[k]!==undefined).map(k=>{
      const col = table.index[k]!;
      return {k,values:[...new Set(table.lines.map(line=>line.cells[col]))].sort()};
    });
  },[table]);
  useLayoutEffect(()=>{scroll.current?.closest("dialog")?.querySelector<HTMLInputElement>(".fa-search")?.focus()},[]);
  useLayoutEffect(()=>{scroll.current?.scrollTo(0,0)},[rows,page]);
  function apply(q:LogFilters) {move(0);edit(q);setQuery(q)}
  function change(next:number[]) {
    if (!next.length) return;
    if (!next.includes(sort.column)) {order({column:next[0],desc:false});move(0)}
    show(next);
  }
  function save() {
    const base = name.split(/[\\/]/).pop()?.replace(/\.(csv|tsv)$/i,"").replace(/[<>:"|?*\p{Cc}]/gu,"_");
    downloadBlob(new Blob([logCsv(table,rows,shown)],{type:"text/csv;charset=utf-8"}),
      (base?.slice(0,80)||"CytoGlint")+"-"+table.kind+"-records.csv");
  }
  const filter = l("Filter columns","筛选列");
  const record = l("Records","记录");
  function choice({k,values}:typeof choices[number]) {
    const selected = draft.selected[k];
    return <label key={k}>{labels[k]}
      <select className={"fa-"+k} value={selected===undefined?"":values.indexOf(selected)}
        onChange={e=>edit({...draft,selected:{...draft.selected,[k]:e.target.value===""?undefined:values[Number(e.target.value)]}})}>
        <option value="">{l("All","全部")}</option>
        {values.map((v,i)=><option key={i} value={i}>{v||l("(blank)","（空白）")}</option>)}
      </select></label>;
  }
  return <>
    <form className="fa-controls" onSubmit={e=>{e.preventDefault();e.stopPropagation();if(!invalid)apply(draft)}}>
      {!isFile && <>
        {(["from","to"] as const).map(k=><label key={k}>{k==="from"?l("From","起始"):l("To","截止")}
          <input type="date" className={"al-"+k} value={draft[k]} aria-invalid={invalid} max="9999-12-31"
            onChange={e=>edit({...draft,[k]:e.target.value})}/></label>)}
        {choices.filter(c=>c.k==="rank"||c.k==="status").map(choice)}
        <button type="button" onClick={()=>apply({...draft,...lastMonth()})}>{l("Past month","近一个月")}</button>
        <button type="button" className="al-all" onClick={()=>apply({...draft,from:"",to:""})}>{l("All dates","全部日期")}</button>
      </>}
      <input className="fa-search" type="search" placeholder={l("Search all fields","搜索全部字段")}
        aria-label={l("Search all fields","搜索全部字段")} value={draft.search} onChange={e=>edit({...draft,search:e.target.value})}/>
      {!isFile && <i/>}
      {choices.filter(c=>c.k!=="rank"&&c.k!=="status").map(choice)}
      <button type="submit" className="fa-query" disabled={invalid}><Search size={13}/>{l("Query","查询")}</button>
      <button type="button" className="fa-clear" onClick={()=>apply(blank)}>{l("Clear","清除")}</button>
      <button type="button" className="fa-columns" aria-haspopup="dialog" onClick={()=>picker.current?.showModal()}><Columns3 size={13}/>{filter}</button>
    </form>
    <section className="fa-scroll" tabIndex={0} ref={scroll} aria-label={record}>
      <table aria-label={record}><thead onContextMenu={e=>{e.preventDefault();picker.current?.showModal()}}
        onKeyDown={e=>{if(e.key==="ContextMenu"||e.shiftKey&&e.key==="F10"){e.preventDefault();picker.current?.showModal()}}}>
        <tr>{shown.map(i=><th scope="col" key={i} aria-sort={i===sort.column?sort.desc?"descending":"ascending":undefined}>
          <button onClick={()=>{order({column:i,desc:i===sort.column&&!sort.desc});move(0)}}>{table.headers[i]}
            {i===sort.column?(sort.desc?" ▾":" ▴"):""}</button></th>)}</tr>
      </thead>
      <tbody>{rows.slice(page*pageSize,(page+1)*pageSize).map(({cells},n)=><tr key={n}>
        {shown.map(i=><td key={i} dir="auto" data-column={i===table.index.time?"time":i===table.index.id?"id":i===table.index.description?"comments":undefined}>{cells[i]}</td>)}
      </tr>)}
      {!rows.length && <tr><td colSpan={shown.length} className="fa-empty">
        {table.lines.length ? l("No matches. Check the filters and dates.","没有匹配记录，请检查筛选条件和日期。") : l("No records","没有记录")}
      </td></tr>}</tbody></table>
    </section>
    <footer>
      <output className="fa-count">{invalid ? l("Check date range","请核对日期范围") : pending ? l("Query to apply filters","点查询应用筛选") :
        record+" "+rows.length.toLocaleString()+" / "+table.lines.length.toLocaleString()}</output>
      {pages>1 && <nav>
        <button className="fa-prev" aria-label={l("Previous page","上一页")} disabled={!page} onClick={()=>move(page-1)}><ChevronLeft size={14}/></button>
        {page+1} / {pages}
        <button className="fa-next" aria-label={l("Next page","下一页")} disabled={page+1===pages} onClick={()=>move(page+1)}><ChevronRight size={14}/></button>
      </nav>}
      <button className="fa-export" disabled={!rows.length||pending} onClick={save}
        title={l("All matching rows and visible columns","全部匹配记录和当前显示列")}><Download size={14}/>{l("Export CSV","导出 CSV")}</button>
      <button className="fa-close" onClick={close}>{l("Close","关闭")}</button>
    </footer>
    <dialog ref={picker} className="ff-preferences column-options fa-picker" aria-label={filter} onCancel={e=>e.stopPropagation()}>
      <header><strong>{filter}</strong><button aria-label={l("Close","关闭")} onClick={()=>picker.current?.close()}><X size={15}/></button></header>
      <div>{table.headers.map((head,i)=>{
        const checked = shown.includes(i);
        return <label key={i}><input type="checkbox" checked={checked} disabled={shown.length===1&&checked}
          onChange={()=>change(all.filter(k=>k===i?!checked:shown.includes(k)))}/>{head}</label>;
      })}</div>
      <footer><button onClick={()=>change(all)}>{l("All","全选")}</button>
        <button onClick={()=>picker.current?.close()}>{l("Done","完成")}</button></footer>
    </dialog>
  </>;
}
