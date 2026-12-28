import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ChartSpline, Table2, X } from "lucide-react";
import type { Sample } from "./types";
import { reportCells } from "./fit-report";
import type { ReportFit } from "./report-analysis";
import { resolveTable, type Registry } from "./ReportTables";
import { reportFields, parseBinding, type TableBinding } from "./report-tables";
import { choicesFor, sameTable, sameTarget, type LinkSlot, type LinkTarget } from "./report-link";
import "./styles/ReportLinkDialog.css";

// A fit name is a label, not its identity. The population must be unambiguous
// all the way up to the root, even when another branch has a hidden gate.
function population(sample: Sample, id: string | null) {
  const path: string[] = [];
  const seen = new Set<string>();
  while (id !== null) {
    if (seen.has(id)) return;
    seen.add(id);
    const rows = sample.gates.filter(g => g.id === id);
    const g = rows[0];
    if (rows.length !== 1 || !g.name || g.available === false ||
        sample.gates.some(b => b !== g && b.parent_id === g.parent_id && b.name === g.name)) return;
    path.unshift(g.name);
    id = g.parent_id;
  }
  return path;
}

export function localReportLinks(sample: Sample, fits: ReportFit[], registry: Pick<Registry,"catalogs"|"l">, scopeTables?: TableBinding[]): LinkTarget[] {
  const choices: LinkTarget[] = [];
  for (const {key,record,label,result} of fits) {
    const input = record.input;
    const c = sample.channels[input.channel];
    const path = population(sample, input.gate_id);
    if (!path || !c?.name || input.sample_id !== sample.id ||
        sample.unavailable_channels?.[input.channel] != null ||
        sample.channels.some((b,i) => i !== input.channel && b.name === c.name && (b.label ?? "") === (c.label ?? ""))) continue;
    const model = input.kind === "proliferation" ? input.model ?? "standard"
      : input.kind === "djf" && input.synchronous_s ? "djf-sync" : input.kind;
    if (model === "histogram") continue;
    choices.push({kind:"fit", key, label,
      fields:reportCells(result,false).map(c => ({id:c.key,title:c.key})),
      description:{kind:"fit",model,parameter:c.name,marker:c.label ?? "",path,name:record.name}});
  }
  for (const catalog of registry.catalogs ?? []) {
    for (const view of catalog.storage?.views ?? []) {
      if (!view.uid || view.settings.type !== "table") continue;
      const binding = {saved:catalog.source.saved, scope:catalog.linked, uid:view.uid};
      const draft = resolveTable(registry,binding);
      if (!draft?.initial || draft.view !== view) continue;
      const settings = draft.initial;
      // Use the invariant field title instead of a sample-specific column ID.
      try {
        const fields = reportFields(catalog.source, settings, en => en);
        const ref = scopeTables && { saved: binding.saved, scope: catalog.independent, settings };
        const independent = ref && resolveTable(registry,ref)?.initial ? parseBinding(ref) : undefined;
        choices.push({kind:"table",binding,independent,temporary:!catalog.storage?.persistent,label:view.name + " · " + catalog.label,fields,
          description:{kind:"table",name:view.name,saved:binding.saved,mode:settings.mode,metric:settings.metric}});
      } catch { /* Invalid saved views cannot supply an object. */ }
    }
  }
  // Only the source editor may describe an independent table. Its settings
  // never leave the project. A template always requires a new target view.
  let count = 0;
  for (const ref of scopeTables ?? []) {
    if (!ref.settings || choices.some(t=>t.kind==="table" && sameTable(t.binding,ref))) continue;
    const draft=resolveTable(registry,ref);
    if(!draft?.initial) continue;
    const {catalog,initial}=draft;
    const label=registry.l("Report table","独立表")+" "+(++count);
    choices.push({kind:"table",binding:ref,label,fields:reportFields(catalog.source,initial,en=>en),
      description:{kind:"table",name:label,saved:ref.saved,mode:initial.mode,metric:initial.metric}});
  }
  return choices;
}

export function modelName(value: string, zh: boolean) {
    if (value === "djf-sync") return zh ? "DJF · 同步 S" : "DJF · Sync S";
    if (value === "standard") return zh ? "标准增殖" : "Standard proliferation";
    if (value === "floating") return zh ? "浮动增殖" : "Floating proliferation";
    return value === "watson" ? "Watson" : "DJF";
}

export function ReportLinkDialog({slots, targets, zh, owner, cancel, insert}: {
  slots: LinkSlot[]; targets: LinkTarget[]; zh: boolean; owner: string;
  cancel: () => void; insert: (selected: LinkTarget[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selection,select] = useState<Map<number,LinkTarget>>(() => new Map());
  const options = useMemo(() => choicesFor(slots,targets),[slots,targets]);
  const ready = options.every((choices,i) => selection.has(i) && choices.includes(selection.get(i)!));
  const l = (en:string,cn:string) => zh ? cn : en;
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    d.querySelector<HTMLSelectElement>("select:enabled")?.focus();
    return () => d.close();
  },[]);
  return <dialog className="report-link-dialog" ref={dialog} aria-labelledby="rl-heading"
    onCancel={e=>{e.preventDefault();e.stopPropagation();cancel();}} onKeyDown={e=>e.stopPropagation()}>
    <header><strong id="rl-heading">{l("Link report objects","指定报告数据")}</strong>
      <button onClick={cancel} aria-label={l("Close","关闭")}><X size={15}/></button></header>
    <div className="rl-owner" title={owner}>{l("Target","目标")} · {owner}</div>
    <div className="rl-list">
      {slots.map(({description:d},i)=>{
        const matches=options[i];
        const value=selection.get(i);
        const fit=d.kind==="fit";
        const detail=fit ? [modelName(d.model,zh),d.parameter,d.marker,d.path.join(" › ")||l("All events","全部事件")].filter(Boolean).join(" · ")
          : l("Linked table","链接表") + " · " + (d.kind==="table" && d.saved ? l("Saved data","已保存数据") : l("Workspace","工作区"));
        const title=(i+1)+" · "+d.name;
        return <label key={i} data-link-kind={d.kind}>
          <span><strong>{fit?<ChartSpline size={14}/>:<Table2 size={14}/>}{title}</strong><small>{detail}</small></span>
          <ArrowRight size={14}/>
          <select aria-label={title} title={value?.label} disabled={!matches.length} value={value?String(matches.indexOf(value)):""}
            onChange={e=>{
              const n=e.currentTarget.value;
              const next=new Map(selection);
              if(n==="")next.delete(i);else next.set(i,matches[Number(n)]);
              select(next);
            }}>
            <option value="">{!matches.length ? (fit ? l("No compatible fit","没有匹配的拟合") : l("No compatible table","没有匹配的表"))
              : (fit ? l("Choose fit…","选择拟合…") : l("Choose linked table…","选择链接表…"))}</option>
            {matches.map((choice,j)=><option key={j} value={j}
              disabled={[...selection].some(([k,t])=>k!==i && sameTarget(t,choice))}>
              {(matches.length>1 ? (j+1)+" · ":"")+choice.label}</option>)}
          </select>
        </label>;
      })}
    </div>
    <small role="status">{options.some(group=>!group.length)
      ? l("Check the target model, gate path, channel or saved table columns.","请核对目标模型、门路径、通道或已保存的表列。")
      : l("Uses target results. Text and pictures stay as saved.","使用目标结果，文字和图片原样保留。")}</small>
    <footer><button onClick={cancel}>{l("Cancel","取消")}</button>
      <button className="rl-apply" disabled={!ready} onClick={()=>insert(slots.map((_,i)=>selection.get(i)!))}>
        {l("Insert","插入")}</button></footer>
  </dialog>;
}
