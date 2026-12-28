import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { filterGateRows, gateKeys, withGateParents } from "./report-analysis";
import { gateFilterResult, gateFilterView, reportGateHints } from "./report-gate-filter";
import type { ReportItem } from "./report-layout";
import type { Sample } from "./types";
import "./styles/ReportGateFilter.css";

function navigate(e: KeyboardEvent<HTMLDivElement>) {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.nativeEvent.isComposing) return;
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(".rg-node")];
  const node = (e.target as Element).closest<HTMLElement>(".rg-node");
  if (!node) return;
  const i = rows.indexOf(node);
  const arrow = node.querySelector<HTMLButtonElement>("button[aria-expanded]");
  const expanded = arrow?.getAttribute("aria-expanded") === "true";
  const depth = Number(node.dataset.depth);
  let next = i;
  if (e.key === "ArrowDown") next++;
  else if (e.key === "ArrowUp") next--;
  else if (e.key === "Home") next = 0;
  else if (e.key === "End") next = rows.length - 1;
  else if (e.key === "ArrowRight") {
    if (arrow && !expanded) arrow.click();
    else if (expanded) next++;
  } else if (e.key === "ArrowLeft") {
    if (expanded) arrow?.click();
    else while (next > 0 && Number(rows[next].dataset.depth) >= depth) next--;
  } else return;
  e.preventDefault();
  rows[next]?.querySelector("input")?.focus();
}

export default function ReportGateFilter({ sample, item, zh, apply, close }: {
  sample: Sample;
  item: ReportItem;
  zh: boolean;
  apply: (change: Partial<ReportItem>) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [flat, setFlat] = useState(!!item.flatGates);
  const [query, setQuery] = useState("");
  const [folded, fold] = useState(new Set<string>());
  const [searchFolds, foldSearch] = useState(new Set<string>());
  const [ack, acknowledge] = useState<string>();
  const keys = gateKeys(sample);
  const [chosen, choose] = useState(() => item.gateRows ?? keys);
  const on = new Set(chosen);
  const { available, missing, token, withinLimit, allowed, change } = gateFilterResult(sample, item, chosen, flat, ack);
  const term = query.trim().toLowerCase();
  const closed = term ? searchFolds : folded;
  const visible = gateFilterView(sample, flat, query, closed);
  const hints = useMemo(() => reportGateHints(sample), [sample.gates]);
  const title = zh ? "筛选行" : "Filter rows";
  const source = sample.name + " · " + sample.id;
  const toggle = (id: string, name: string) => {
    const expanded = !closed.has(id);
    const Icon = expanded ? ChevronDown : ChevronRight;
    const label = (expanded ? zh ? "收起" : "Collapse" : zh ? "展开" : "Expand") + " · " + name;
    return <button type="button" title={label} aria-label={label} aria-expanded={expanded} onClick={() => {
      const next = new Set(closed);
      if (expanded) next.add(id); else next.delete(id);
      if (term) foldSearch(next); else fold(next);
    }}><Icon size={14} aria-hidden/></button>;
  };

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  return <dialog className="ff-gate-filter report-gate-rows" ref={dialog} aria-label={title}
    onCancel={e => { e.preventDefault(); e.stopPropagation(); close(); }}
    onKeyDown={e => e.stopPropagation()}>
    <form onSubmit={e => {
      e.preventDefault();
      if (!allowed) return;
      if (change) apply(change);
      close();
    }}>
      <header><strong>{title}</strong><span title={source}>{sample.id}</span></header>
      <div className="ff-filter-toolbar">
        <label><input type="checkbox" checked={!flat} onChange={e => {
          setFlat(!e.target.checked);
          if (e.target.checked) choose(withGateParents(sample, available));
        }}/>{zh ? "显示门层级" : "Show gate hierarchy"}</label>
        <button type="button" onClick={() => choose(keys)}>{term ? (zh ? "全选所有门" : "All gates") : (zh ? "全选" : "All")}</button>
        <button type="button" onClick={() => choose([])}>{term ? (zh ? "全部清空" : "Clear all") : (zh ? "清空" : "Clear")}</button>
      </div>
      <input type="search" autoFocus aria-label={zh ? "搜索门" : "Find gate"} placeholder={zh ? "搜索门" : "Find gate"}
        value={query} onChange={e => { setQuery(e.target.value); foldSearch(new Set()); }} />
      <div className="ff-filter-rows" data-flat={flat} onKeyDown={navigate} role="group" aria-label={source}>
        <div className="rg-node rg-root" data-depth="-1">
          {toggle("", source)}
          <label title={source}>
            <input type="checkbox" checked={keys.length > 0 && available.length === keys.length}
              disabled={!keys.length} aria-label={(zh ? "全部门" : "All gates") + " · " + source}
              ref={el => { if (el) el.indeterminate = available.length > 0 && available.length < keys.length; }}
              onChange={e => choose(e.target.checked ? keys : [])}/>
            <span>{sample.name}</span>
          </label>
        </div>
        {!closed.has("") && visible.map(({ index, depth, branch }) => {
          const gate = sample.gates[index], hint = hints[index];
          const label = hint ? [gate.name, hint.path, hint.id].filter(Boolean).join(" · ") : gate.name;
          return <div key={keys[index]} className="rg-node" data-depth={depth} data-gate={gate.id}
            style={{paddingInlineStart: 5 + Math.min(depth + 1, 10) * 13}}>
            {branch ? toggle(gate.id, label) : <i aria-hidden/>}
            <label title={label} data-match={term && gate.name.toLowerCase().includes(term) || undefined}>
              <input type="checkbox" checked={on.has(keys[index])} aria-label={label}
                onChange={e => choose(filterGateRows(sample, available, index, e.target.checked, flat))}/>
              <span>{gate.name}</span>
              {hint && <small>{flat && hint.path ? hint.path + " · " : ""}{hint.id}</small>}
            </label>
          </div>;
        })}
        {!closed.has("") && !visible.length && <div>{zh ? "无匹配门" : "No matches"}</div>}
      </div>
      {token && <label className="rg-missing">
        <input type="checkbox" checked={ack === token} onChange={e => acknowledge(e.target.checked ? token : undefined)} />
        {zh ? "移除 " + missing.length + " 条失效门引用" : "Remove " + missing.length + (missing.length === 1 ? " missing gate reference" : " missing gate references")}
      </label>}
      <footer><output>{!available.length ? (zh ? "至少选一个门" : "Choose a gate")
        : !withinLimit ? (zh ? "最多选择 1,000 个门或全选" : "Choose up to 1,000 or all")
        : available.length + " / " + keys.length}</output>
        <button type="button" onClick={close}>{zh ? "取消" : "Cancel"}</button>
        <button type="submit" disabled={!allowed}>{zh ? "确定" : "OK"}</button>
      </footer>
    </form>
  </dialog>;
}
