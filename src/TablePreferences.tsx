import { Info } from "lucide-react";
import { createContext, useState } from "react";
import type { Column } from "./batch-data";
import { commonColumns, infoColumns, preferenceKey, type TableDefaults } from "./table-defaults";
import "./styles/TablePreferences.css";

export const UpdateTableDefaultsContext = createContext<((next: TableDefaults) => void) | undefined>(undefined);
export const TableDefaultsContext = createContext<TableDefaults | undefined>(undefined);

export default function TablePreferences({ zh, value, change, invalid, columns, saved = false }: {
  columns?: Column[];
  saved?: boolean;
  zh: boolean;
  value: TableDefaults;
  change: (value: TableDefaults) => void;
  invalid: boolean;
}) {
  // Freeze matches until the search changes. An alias being edited must
  // not disappear as soon as it stops matching the search text.
  const [search, setSearch] = useState({ text: "", rows: [...infoColumns] });
  function filter(text: string) {
    const key = text.trim().normalize("NFKC").toLowerCase();
    const rows = infoColumns.filter(([id, en, cn]) =>
      [en, cn, value[id]?.name].some(name => name?.normalize("NFKC").toLowerCase().includes(key)));
    setSearch({ text, rows });
  }
  function apply(next: TableDefaults) {
    change(next);
    filter("");
  }
  const hint = zh ? "筛选列名或自定义名" : "Filter columns or headers";
  const scope = zh ? "仅用于未自定义的统计表" : "Tables without custom settings only";
  return <section className="table-preferences">
    <div className="table-preference-tools">
      <input type="search" aria-label={hint} placeholder={hint} value={search.text}
        autoComplete="off" spellCheck={false} onChange={e => filter(e.target.value)} />
      <output>{search.rows.length} / {infoColumns.length}</output>
      <div className="table-preference-presets">
        <button type="button" className="layout-reset" data-table-common onClick={()=>apply(commonColumns(value))}>
          {zh ? "常用列" : "Common columns"}
        </button>
        <button type="button" className="layout-reset" data-table-reset onClick={()=>apply({})}>
          {zh ? "恢复默认" : "Reset defaults"}
        </button>
        <span role="img" aria-label={scope} title={scope}><Info size={14} /></span>
      </div>
    </div>
    <div className="table-preference-list">
      <table>
        <thead><tr>
          <th>{zh ? "信息列" : "Information"}</th>
          <th>{zh ? "自定义列名" : "Custom header"}</th>
          <th title={zh ? "样本表的初始列。其他表按适用字段显示。" : "Initial sample table columns. Other layouts use applicable fields."}>{zh ? "默认显示" : "Visible"}</th>
        </tr></thead>
        <tbody>
          {!search.rows.length && <tr><td colSpan={3}>{zh ? "没有匹配的列" : "No matching columns"}</td></tr>}
          {search.rows.map(([id,en,cn,usual]) => {
            const field = value[id];
            const current = columns?.find(c => preferenceKey(c.id, saved) === id);
            const label = zh ? cn : en;
            return <tr key={id} data-info-column={id}>
              <th scope="row" title={id === "id" || id === "specimenId"
                ? (zh ? "项目内部标识" : "Internal workspace identifier")
                : id === "caseNumber" ? (zh ? "来自原始字段 Case Number 或 Case No.，缺失或冲突时留空" :
                  "Original Case Number or Case No. field. Blank when missing or conflicting.") : undefined}>{label}</th>
              <td><input type="text" aria-label={label} value={field?.name ?? ""}
                placeholder={label.replace(/\s*[(（]NCF[)）]$/, "")}
                autoComplete="off" spellCheck={false} onFocus={e=>e.target.select()}
                onChange={e=>change({...value,[id]:{...field,name:e.target.value}})}/></td>
              <td><input type="checkbox" checked={field?.visible ?? (current ? !current.hidden : usual)}
                aria-label={(zh ? "默认显示 " : "Show by default ") + label}
                onChange={e=>change({...value,[id]:{...field,visible:e.target.checked}})}/></td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    {invalid && <p role="alert">{zh
      ? "列名须唯一，最多 64 个字符，不能包含公式或控制字符。"
      : "Use unique headers up to 64 characters without formulas or control characters."}</p>}
  </section>;
}
