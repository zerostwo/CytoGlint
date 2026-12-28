import { ChevronLeft, ChevronRight, Filter, Folder, FolderOpen, TestTube, X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Label, Row } from "./batch-data";
import type { ExperimentNode } from "./types";
import { gateRowGroups, rowScopes } from "./batch-row-scopes";
import "./styles/BatchTableActions.css";

type FilterProps = {
  rows: Row[];
  nodes?: ExperimentNode[];
  removed: Set<string>;
  auto?: boolean;
  specimen: boolean;
  groupGates: boolean;
  l: Label;
  apply: (hidden: Set<string>, auto: boolean) => void;
};

export function BatchRowFilter(props: FilterProps) {
  const [open, show] = useState(false);
  const title = props.l("Filter rows…", "筛选行…");
  return <>
    <button className="bt-filter-open" title={title} aria-label={title} aria-haspopup="dialog"
      disabled={!props.rows.length} onClick={() => show(true)}><Filter size={13}/></button>
    {open && createPortal(<FilterDialog {...props} close={() => show(false)}/>, document.body)}
  </>;
}

const pageSize = 100;
function FilterDialog({ rows, nodes, removed, auto, specimen, groupGates, l, apply, close }: FilterProps & {close: () => void}) {
  const title = l("Filter rows", "筛选行");
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(() => new Set(removed));
  const [initial] = useState(() => rows.map(r => r.id));
  const changed = rows.length !== initial.length || rows.some((r, i) => initial[i] !== r.id);
  const [query, search] = useState("");
  const [page, go] = useState(0);
  const [automatic, toggle] = useState(auto ?? false);
  const anchor = useRef<number | undefined>(undefined);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  const needle = query.trim().toLowerCase();
  const [scope, setScope] = useState("");
  const [byGate, setByGate] = useState(false);
  const scopes = useMemo(() => nodes ? rowScopes(rows, nodes, specimen) : [], [nodes, rows, specimen]);
  const current = scopes.find(s => s.id === scope);
  const matching = rows.map(({id, cells: c}) => {
    const name = (specimen ? c.group : c.sample) ?? "—";
    const info = [c.fitName, c.gate, c.parameter, c.well, specimen ? c.specimenId : c.id, !specimen && c.group,
      c.plate, c.fitId, c.plot, c.axis].filter(Boolean).join(" · ");
    // A tube is already selected on the left. Put the gate or fit first
    // so narrow screens distinguish its rows even when the file name is long.
    const detail = c.fitName || c.gate;
    if (current?.kind === "sample" && detail) {
      const short = [c.fitName && c.gate, c.parameter, c.fitId, c.plot, c.axis, name].filter(Boolean).join(" · ");
      return {id, name: detail, info:short, search:name + " " + info};
    }
    return {id, name, info, search:name + " " + info};
  }).filter(x => !needle || x.search.toLowerCase().includes(needle));
  const found = new Set(matching.map(r => r.id));
  const matches = current ? matching.filter(r => current.rows.has(r.id)) : matching;
  const choices = byGate ? gateRowGroups(rows, matches) : matches;
  const last = Math.max(0, Math.ceil(choices.length / pageSize) - 1);
  const start = Math.min(last, page) * pageSize;
  const select = (value: boolean | "invert", list: {id:string}[] = matches) => {
    // All, None and Invert replace the range anchor, even on another page.
    if (list === matches) anchor.current = undefined;
    const next = new Set(draft);
    for (const {id} of list) {
      if (value === "invert" ? next.has(id) : value) next.delete(id);
      else next.add(id);
    }
    setDraft(next);
  };
  const count = rows.reduce((total, row) => total + Number(!draft.has(row.id)), 0);
  return <dialog ref={dialog} className="ff-preferences bt-row-filter" aria-label={title}
    onKeyDown={e => e.stopPropagation()} onCancel={e => e.stopPropagation()}
    onClose={e => {e.stopPropagation(); close();}}>
    <header>
      <strong>{title}</strong>
      <button aria-label={l("Close", "关闭")} onClick={() => dialog.current?.close()}><X size={16}/></button>
    </header>
    <div className="bt-filter-panel">
      <div className="bt-filter-tools">
        <input type="search" value={query} aria-label={l("Find rows", "查找行")}
          placeholder={l("Find rows", "查找行")}
          onChange={e => {search(e.target.value); go(0); anchor.current = undefined;}}/>
        <button disabled={!matches.length} onClick={() => select(true)}>{l("All", "全选")}</button>
        <button disabled={!matches.length} onClick={() => select(false)}>{l("None", "全不选")}</button>
        <button disabled={!matches.length} onClick={() => select("invert")}>{l("Invert", "反选")}</button>
        {groupGates && <button type="button" data-filter-gates="" aria-pressed={byGate}
          title={l("Group matching rows by gate name", "按门名合并勾选当前匹配行")}
          onClick={() => { setByGate(!byGate); go(0); anchor.current = undefined; }}>
          {l("By gate", "按门")}
        </button>}
      </div>
      <div className="bt-filter-body">
        {scopes.length > 1 && <div className="bt-filter-scopes" role="group" aria-label={l("Row sources", "行来源")}>
          {[{ id:"", name:l("All rows", "全部行"), kind:"root", depth:0, rows:found }, ...scopes].map(s => {
            const ids = needle ? Array.from(s.rows).filter(id => found.has(id)) : Array.from(s.rows);
            const selected = ids.reduce((count, id) => count + Number(!draft.has(id)), 0);
            const Icon = s.kind === "sample" ? TestTube : s.kind === "specimen" ? FolderOpen : Folder;
            const kind = s.kind === "root" ? "" : (s.kind === "sample" ? l("Sample", "样本")
              : s.kind === "specimen" ? l("Specimen", "标本") : l("Group", "分组")) + " · ";
            const label = kind + s.name;
            return <div key={s.id} data-bt-scope={s.id} title={label}
              style={{ paddingInlineStart: (s.id ? Math.min(s.depth + 1, 6) : 0) * 10 + 4 }}>
              <input type="checkbox" disabled={!ids.length} checked={!!ids.length && selected === ids.length}
                ref={el => {if (el) el.indeterminate = selected > 0 && selected < ids.length;}}
                aria-label={label} onChange={e => {
                  anchor.current = undefined;
                  select(e.target.checked, ids.map(id => ({id})));
                }}/>
              <button aria-pressed={(current?.id ?? "") === s.id} aria-label={label}
                onClick={() => { setScope(s.id); go(0); anchor.current = undefined; }}>
                <Icon size={12}/><span>{s.name}</span><small>{selected}/{ids.length}</small>
              </button>
            </div>;
          })}
        </div>}
        <div key={JSON.stringify([scope, start, needle, byGate])} className="bt-filter-list" onMouseDown={e => {
          if (e.shiftKey) e.preventDefault();
        }}>
          {choices.slice(start, start + pageSize).map((item, i) => {
            const members = "members" in item ? item.members : [item];
            const selected = members.reduce((n, r) => n + Number(!draft.has(r.id)), 0);
            const info = "info" in item ? item.info : selected + "/" + members.length;
            return <label key={item.id} title={item.name + " · " + info}>
              <input type="checkbox" checked={selected === members.length}
                ref={el => { if (el) el.indeterminate = selected > 0 && selected < members.length; }}
                onChange={e => {
                  const index = start + i;
                  const first = (e.nativeEvent as MouseEvent).shiftKey ? anchor.current ?? index : index;
                  const range = choices.slice(Math.min(first,index), Math.max(first,index)+1);
                  select(e.target.checked, range.flatMap(r => "members" in r ? r.members : [r]));
                  anchor.current = index;
                }}/>
              <strong>{item.name}</strong><small>{info}</small>
            </label>;
          })}
          {!matches.length && <small>{l("No matching rows", "无匹配行")}</small>}
        </div>
      </div>
      {last > 0 && <div className="bt-filter-pages">
        <button disabled={!page} aria-label={l("Previous", "上页")} onClick={() => go(page-1)}><ChevronLeft size={13}/></button>
        {page + 1} / {last + 1}
        <button disabled={page >= last} aria-label={l("Next", "下页")} onClick={() => go(page+1)}><ChevronRight size={13}/></button>
      </div>}
      {auto !== undefined && <label>
        <input type="checkbox" checked={automatic} onChange={e => toggle(e.target.checked)} />
        {specimen ? l("Auto-add new specimens","自动添加新标本") : l("Auto-add new samples","自动添加新样本")}
      </label>}
      {changed && <small role="alert">{l("Rows changed. Reopen this window.", "数据行已变化，请重新打开。")}</small>}
    </div>
    <footer>
      <span>{count} / {rows.length} {l("included", "行已选")}</span>
      <button onClick={() => dialog.current?.close()}>{l("Cancel", "取消")}</button>
      <button className="primary" disabled={changed} onClick={() => {
        apply(draft, automatic);
        dialog.current?.close();
      }}>{l("OK","确定")}</button>
    </footer>
  </dialog>;
}
