import { askConfirmation } from "./ask-confirmation";
import { useState } from "react";
import { Columns3, RotateCcw, X } from "lucide-react";
import ReportOptions from "./ReportOptions";
import { AuditColumns } from "./AuditTable";
import { fileScope } from "./scope-tree";
import {
  clearDefaultFilters, clearOptionDefault, loadOptionDefault, optionKind,
  readDefaultAuditColumns, sampleOptionKey, saveDefaultAuditColumns, saveOptionDefault,
} from "./report-preferences";
import type { ScopeOptions } from "./scope-layout";
import "./styles/ReportPreferences.css";

const types = [
  [fileScope, "File", "文件"],
  ["specimen", "Specimen", "标本"],
  [sampleOptionKey("sample"), "Sample", "样本"],
] as const;

function DefaultOptions({ scope, zh }: {scope:string; zh:boolean}) {
  const l = (en:string, cn:string) => zh ? cn : en;
  const [saved, setSaved] = useState(() => loadOptionDefault(scope));
  const [columns, filter] = useState(false);
  const [audit, updateAudit] = useState(readDefaultAuditColumns);
  const [error, fail] = useState("");
  const unavailable = l("Could not save browser preferences", "无法写入浏览器设置");
  const persist = (value?: ScopeOptions) => {
    try {
      // Another tab may have edited the defaults after this view opened.
      const current = loadOptionDefault(scope);
      if (JSON.stringify(current) !== JSON.stringify(saved)) {
        setSaved(current);
        fail(l("Defaults changed elsewhere. Review and retry.", "默认设置已变更，请核对后重试。"));
        return;
      }
      if (value) setSaved(saveOptionDefault(scope, value, false, zh));
      else {
        clearOptionDefault(scope);
        setSaved(loadOptionDefault(scope));
      }
      fail("");
    } catch {
      fail(unavailable);
    }
  };
  const filtered = saved.selection?.gatePaths || saved.selection?.plotNames || saved.selection?.plots;
  const reset = l("Reset report defaults", "还原报告默认值");
  return <>
    <ReportOptions kind={optionKind(scope)} manual={false} zh={zh} value={saved} change={persist}/>
    <div className="rp-actions">
      {scope === fileScope && <>
        <button type="button" className="rp-audit" onClick={() => filter(true)}
          title={l("Columns shown when opening an audit trail", "打开文件审计轨迹时默认显示的列")}>
          <Columns3 size={13}/>{l("File audit columns…", "文件审计列…")} ({audit.length})
        </button>
        {columns && <AuditColumns value={audit} close={() => filter(false)} onChange={next=>{
          try {
            saveDefaultAuditColumns(next);
            updateAudit(next);
            fail("");
          } catch { fail(unavailable); }
        }}/>}
      </>}
      {filtered && <button type="button" className="rp-clear" onClick={()=>persist(clearDefaultFilters(saved))}>
        <X size={13}/>{l("Clear plot and gate filters", "清除图和门筛选")}
      </button>}
      <button type="button" className="rp-reset" onClick={async (e) => {
        const owner = e.currentTarget;
        if (await askConfirmation(l("Reset defaults for this report type?", "还原此类报告的默认值？"),
          { zh, owner, title: reset, action: l("Reset", "还原"), danger: true }) && owner.isConnected) persist();
      }}>
        <RotateCcw size={13}/>{reset}
      </button>
    </div>
    {error && <div role="alert">{error}</div>}
  </>;
}

export default function ReportPreferences({zh}:{zh:boolean}) {
  const [scope, select] = useState<string>(fileScope);
  const title = zh ? "报告类型" : "Report type";
  return <section className="report-preferences" aria-label={title}>
    <div className="rp-target" role="group" aria-label={title}>
      <strong>{title}</strong>
      {types.map(([key, en, cn])=><button type="button" key={key}
        data-report-default={optionKind(key)} aria-pressed={scope===key} onClick={()=>select(key)}>
        {zh ? cn : en}
      </button>)}
    </div>
    <DefaultOptions key={scope} scope={scope} zh={zh}/>
  </section>;
}
