import { useEffect, useMemo, useState } from "react";
import { Pencil } from "lucide-react";
import { tableData } from "./batch-data";
import { analysisOptions } from "./analysis-options";
import { projectedTable, type TableBinding } from "./report-tables";
import { defaultFileTable, fileTableSection, type FileTable, type PreparedTable } from "./file-table";
import type { ReportItem } from "./report-layout";
import type { TableSettings } from "./batch-settings";
import {
  ReportTableEdit, TableChooser, TableFrame, resolveTable, reportReadKey,
  type Registry, type TableDraft,
} from "./ReportTables";
import "./styles/FileReportTable.css";

type Source = Pick<Registry,"catalogs"|"l">;

// Presets are portable instructions. Resolve them against this file on every
// refresh, and freeze them as an ordinary independent binding on manual edit.
function presetTable({catalogs,l}: Source, preset: FileTable["preset"]) {
  const catalog = catalogs?.find(c=>!c.source.saved);
  if (!catalog) return;
  const { columns } = tableData({ source: catalog.source, l },preset,"count");
  const keep = preset==="rows" ? ["sample","group","gate","count","percentParent","percentTotal"] : undefined;
  const shown=columns.filter(c=>!c.hidden && (!keep || keep.includes(c.id))).map(c=>c.id);
  const settings: TableSettings = {
    type:"table", mode:preset, metric:"count", query:"", plate:"", gate:"",
    shown, excluded:[], only:false, autoAdd:true,
  };
  return {saved:false,scope:catalog.independent,settings};
}

export async function prepareFileTable(registry: Source, config: FileTable): Promise<PreparedTable> {
  const { l } = registry;
  const ref=config.binding ?? presetTable(registry,config.preset);
  const draft=resolveTable(registry,ref);
  if (!ref || !draft?.initial || draft.catalog.source.saved)
    throw Error(l("Table missing or incompatible. Select another table.", "表格缺失或不兼容，请重新选择。"));
  const { catalog, initial:settings, view }=draft;
  const key=reportReadKey(settings);
  const source=key ? await catalog.read(key) : catalog.source;
  const title=view ? l("Linked","链接表")+" · "+view.name
    : config.binding ? l("Report table","独立表") : l("Statistics table","统计表");
  return {ref, settings, table:projectedTable(source,settings,l,analysisOptions().decimals,title)};
}

export function usePreparedTable(registry: Registry, config?: FileTable):{loading:boolean; error?:string; prepared?:PreparedTable} {
  const {catalogs,l}=registry;
  const preset=config?.preset, binding=config?.binding;
  const request=useMemo(()=>catalogs && preset ? {catalogs,l,preset,binding}:undefined,
    [catalogs,l,preset,binding]);
  const [result,finish]=useState<{request:typeof request; prepared?:PreparedTable; error?:string}>();
  useEffect(()=>{
    if (!request) return;
    let current=true;
    prepareFileTable(request,{...defaultFileTable,preset:request.preset,binding:request.binding}).then(
      prepared=>{if(current)finish({request,prepared});},
      err=>{if(current)finish({request,error:err instanceof Error?err.message:String(err)});},
    );
    return ()=>{current=false;};
  },[request]);
  if (!config) return {loading:false};
  // Link changes, roster edits and scope changes all invalidate the old
  // result immediately, even if the next request is still waiting for data.
  return request && result?.request===request ? {...result,loading:false} :
    {loading:true,error:l("Loading statistics table…","正在读取统计表…")};
}

export function FileTableItem({item,prepared,zh}:{
  item:ReportItem; prepared:PreparedTable; zh:boolean;
}) {
  const table=useMemo(()=>{
    const section=fileTableSection(prepared,item);
    const total=prepared.table.rows.length;
    const name=(item.start+1)+"–"+Math.min(total,item.start+item.limit)+" / "+total+" · "+section.name;
    return {...section,name};
  },[prepared,item]);
  return <TableFrame item={{...item,start:0}} table={table} zh={zh} total={prepared.table.rows.length}/>;
}

export function FileTableControls({value,registry,change,zh}:{
  value?:FileTable; change:(next?:FileTable)=>void;
} & ({ registry:Registry; zh?:never } | { registry?:undefined; zh:boolean })) {
  const l = registry?.l ?? ((en:string, cn:string) => zh ? cn : en);
  const [draft,edit]=useState<TableDraft>();
  const [error,fail]=useState("");
  const [previous,remember]=useState<FileTable>();
  const data=value ?? previous ?? defaultFileTable;
  const resolved=useMemo(()=>registry && value?.binding ? resolveTable(registry,value.binding) : undefined,
    [registry?.catalogs,value?.binding]);
  const bind=(binding:TableBinding)=>{
    fail("");
    change({...data,binding});
  };
  return <>
    <label><input type="checkbox" data-option="statTable" checked={!!value}
      onChange={e=>{
        if (value) remember(value);
        change(e.target.checked?data:undefined);
        fail("");
      }}/>
      {l("Statistics table","统计表")}
    </label>
    {value && <div className="file-table-options" role="group" aria-label={l("Statistics table settings","统计表设置")}>
      <select data-table-preset aria-label={l("Table content","表格内容")}
        value={value.binding?"custom":value.preset}
        onChange={e=>{
          const {binding:_,...style}=value;
          change({...style,preset:e.target.value as FileTable["preset"]});
          fail("");
        }}>
        <option value="samples">{l("Samples","样本表")}</option>
        <option value="rows">{l("Gates as rows","门为行")}</option>
        <option value="gates">{l("Gates as columns","门为列")}</option>
        {value.binding && <option disabled value="custom">{value.binding.uid
          ? l("Linked","链接表")+" · "+(resolved?.view?.name ?? "—")
          : l("Report table","独立表")}</option>}
      </select>
      {registry && <><TableChooser registry={registry} replace="file-table" edit={edit} bind={bind} error={fail}/>
      <button type="button" data-table-edit disabled={value.binding ? !resolved : !registry.catalogs?.length}
        onClick={()=>{
          const current=resolved ?? resolveTable(registry,presetTable(registry,value.preset));
          if (current) edit({...current,target:"file-table"});
        }}>
        <Pencil size={12}/>{value.binding?.uid ? l("Edit source","编辑来源表") : l("Edit table","编辑表格")}
      </button></>}
      <label>{l("Size","字号")}
        <select data-table-size value={value.size} onChange={e=>change({...value,size:Number(e.target.value)})}>
          {Array.from({length:11},(_,i)=><option key={i}>{i+8}</option>)}
        </select>
      </label>
      <input type="color" data-table-color aria-label={l("Table color","表格颜色")}
        value={value.color} onChange={e=>change({...value,color:e.target.value})}/>
      <label><input type="checkbox" data-table-bold checked={value.bold}
        onChange={e=>change({...value,bold:e.target.checked})}/>{l("Bold","粗体")}</label>
      {error && <span role="alert">{error}</span>}
      {registry && draft && <ReportTableEdit registry={registry} draft={draft} close={()=>edit(undefined)} accept={bind}/>}
    </div>}
  </>;
}
