import { GateBoundaryMode, hasPolygon } from "./GateBoundaryMode";
import {useLayoutEffect, useMemo, useRef, useState} from "react";
import {createPortal} from "react-dom";
import {Download, FileOutput, FolderOpen, Save, X} from "lucide-react";
import type {Workspace, Gate, Sample} from "./types";
import {gatingDocument} from "./gating-ml";
import {gateFileName, type GateSuffix} from "./gate-archive";
import {downloadGatingFile, filePickers, pickGatingFile} from "./gate-file-output";
import {useGatingLocation} from "./GatingLocation";
import "./styles/GateArchive.css";

type Request = {sample: Sample; ids?: string[]};

export function useGatingExport(workspace: Workspace | null | undefined, zh: boolean) {
  const [target, show] = useState<Request>();
  function open(sample: Sample, gate?: Gate | Gate[]) {
    const ids = gate === undefined ? undefined : (Array.isArray(gate) ? gate : [gate]).map(g=>g.id);
    show({sample,ids});
  }
  const current = target && workspace?.samples.find(s=>s.id===target.sample.id);
  const specimen = target && workspace?.experiment_hierarchy?.nodes.find(n=>
    n.kind==="specimen" && n.sample_ids.includes(target.sample.id))?.name;
  const dialog = target && createPortal(
    <GatingExport {...target} stale={current!==target.sample} zh={zh}
      specimen={specimen ?? ""} close={()=>show(undefined)} />, document.body,
  );
  return {open,dialog};
}

type Props = Request & {zh:boolean; stale:boolean; specimen:string; close:()=>void};

function GatingExport({sample,ids,zh,stale,specimen,close}:Props) {
  const dialog=useRef<HTMLDialogElement>(null);
  const l=(en:string,cn:string)=>zh?cn:en;
  const title=l("Export Gating-ML","导出 Gating-ML");
  const well=sample.location?.well ?? "";
  const label=sample.display_name ?? sample.name;
  const [base,rename]=useState(label);
  const [suffix,setSuffix]=useState<GateSuffix>(".GatingML");
  const [withSpecimen,setSpecimen]=useState(false);
  const [withWell,setWell]=useState(false);
  const [scope,setScope]=useState(ids?"selected":"all");
  const [picked, pick]=useState(()=>new Set(ids));
  const [closedPolygons,setClosedPolygons]=useState(true);
  const all=scope==="all", custom=scope==="custom";
  const requested=useMemo(()=>all?undefined:custom
    ? sample.gates.filter(g=>picked.has(g.id)).map(g=>g.id)
    : ids,[sample,all,custom,picked,ids]);
  const polygons=useMemo(()=>hasPolygon(sample),[sample]);
  const location=useGatingLocation(zh, close);
  const {directory, prompt, view}=location;
  const [pending,saving]=useState(false);
  const busy=pending || !!prompt;
  const [failure,fail]=useState("");
  const result=useMemo(()=>{
    if(requested && !requested.length)
      return {issue:zh?"请选择要导出的门。":"Select gates to export."};
    try {return {doc:gatingDocument(sample,requested,zh,closedPolygons)};}
    catch (e) {return {issue:e instanceof Error?e.message:String(e)};}
  },[sample,requested,zh,closedPolygons]);
  const name=gateFileName(base,withSpecimen?specimen:"",withWell?well:"",suffix);
  const displayedName=prompt ? location.saved[0]?.name ?? name : name;
  const issue=stale ? l("Sample changed. Reopen export.","样本已更改，请重新打开导出窗口。")
    : result.issue || (!name ? l("Enter a file name.","请填写文件名。") : "");
  const rows=result.doc?.rows ?? [];
  const included=new Map(rows.map(row=>[row.id,row]));
  const choices=custom ? sample.gates.map(g=>included.get(g.id) ??
    {id:g.id,name:g.name,dependency:false,xmlId:""}) : rows;
  const helpers=result.doc?.helpers ?? [];
  const extra=rows.filter(row=>row.dependency).length;
  useLayoutEffect(()=>{
    const modal=dialog.current!;
    modal.showModal();
    modal.querySelector<HTMLInputElement>(".gml-name")?.select();
    return ()=>modal.close();
  },[]);
  async function chooseFolder() {
    if (busy) return;
    saving(true);
    fail("");
    try {await location.choose();}
    catch (error) {
      if(!(error instanceof DOMException && error.name==="AbortError"))
        fail(l("Folder unavailable. Try Download.","无法使用该文件夹，请尝试下载。"));
    } finally {saving(false);}
  }
  async function save(mode: "folder"|"picker"|"download"=directory?"folder":"download") {
    if(!result.doc || issue || busy)return;
    saving(true);
    fail("");
    try {
      if(mode==="folder") {
        await location.write([{id:sample.id, name, xml:result.doc.xml}]);
        return;
      }
      if(mode==="picker")await pickGatingFile(name,result.doc.xml);
      else downloadGatingFile(new Blob([result.doc.xml], {type:"application/xml"}),name);
      close();
    } catch(error) {
      if(mode!=="picker" || !(error instanceof DOMException && error.name==="AbortError"))
        fail(l("Save failed. Try Download.","保存失败，请尝试下载。"));
    } finally {saving(false);}
  }
  return <dialog className="ff-preferences gate-archive gml-single" aria-label={title} ref={dialog}
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.preventDefault(); e.stopPropagation(); if(!pending)close();}}>
    <header>
      <strong><FileOutput size={14}/>{title}</strong>
      <span title={label}>{label}</span>
      <button disabled={pending} aria-label={l("Close","关闭")} onClick={close}><X size={15}/></button>
    </header>
    {view || <>
    <fieldset className="gml-settings" disabled={busy}>
      <div className="ga-fields">
        <label>{l("Gates","门")}
          <select className="gml-scope" value={scope} onChange={e=>{setScope(e.target.value);fail("");}}>
            {ids && <option value="selected">{l("Selected + dependencies","所选门及依赖")}</option>}
            <option value="all">{l("All gates","全部门")}</option>
            <option value="custom">{l("Choose gates…","选择门…")}</option>
          </select>
        </label>
        <span className="gml-count" aria-live="polite">
          {all ? l("Gates ","门 ") + sample.gates.length : l("Selected ","选中 ") + requested?.length}
          {extra>0 && (" · "+l("Dependencies ","依赖 ")+extra)}
        </span>
      </div>
      {!!choices.length && <div className="ga-list">
        <table>
          <thead><tr><th>{custom
            ? <input type="checkbox" aria-label={l("Select all gates","全选门")}
                checked={picked.size===choices.length}
                ref={e=>{if(e)e.indeterminate=picked.size>0 && picked.size<choices.length;}}
                onChange={e=>{pick(new Set(e.target.checked?choices.map(r=>r.id):[]));fail("");}}/>
            : "#"}</th><th>{l("Gate","门")}</th><th>{l("Scope","范围")}</th><th>Gating-ML ID</th></tr></thead>
          <tbody>{choices.map((row,i)=><tr key={row.id} data-gml-id={row.id} data-dependency={row.dependency}>
            <td>{custom
              ? <input type="checkbox" aria-label={row.name+" · "+row.id} checked={picked.has(row.id)}
                  ref={e=>{if(e)e.indeterminate=row.dependency;}}
                  onChange={e=>{
                    const next=new Set(picked);
                    if(e.target.checked)next.add(row.id);else next.delete(row.id);
                    pick(next);fail("");
                  }}/>
              : i+1}</td>
            <td title={row.name}>{row.name}</td>
            <td>{row.dependency?l("Dependency","依赖"):all?l("Included","包含"):
              !custom||picked.has(row.id)?l("Selected","选中"):""}</td>
            <td title={row.xmlId}>{row.xmlId}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {polygons && <GateBoundaryMode zh={zh} limited={result.doc?.limited} closed={closedPolygons} disabled={busy} helpers={helpers}
        change={value=>{setClosedPolygons(value);fail("");}}/>}
      <div className="gml-file">
        <label>{l("File name","文件名")}
          <input className="gml-name" type="text" value={base} maxLength={240}
            onChange={e=>{rename(e.target.value); fail("");}}
            onKeyDown={e=>{if(e.key==="Enter" && !e.nativeEvent.isComposing){e.preventDefault();void save();}}}/>
        </label>
        <select value={suffix} className="ga-suffix" aria-label={l("Extension","扩展名")}
          onChange={e=>setSuffix(e.target.value as GateSuffix)}>
          <option>.GatingML</option><option>.gating.xml</option>
        </select>
      </div>
      <div className="ga-fields">
        <label title={specimen}><input type="checkbox" className="gml-specimen" disabled={!specimen}
          checked={withSpecimen} onChange={e=>setSpecimen(e.target.checked)}/>{l("Specimen","标本")}</label>
        <label title={well}><input type="checkbox" className="gml-well" disabled={!well}
          checked={withWell} onChange={e=>setWell(e.target.checked)}/>{l("Well","孔位")}</label>
        <output title={displayedName} className="gml-preview">{displayedName}</output>
      </div>
    </fieldset>
    {issue ? <p className="ga-error" role="alert">{issue}</p>
      : failure ? <p className="ga-error" role="alert">{failure}</p>
      : <p>{l("Use with full current-layer FCS.","请搭配当前分析层的全事件 FCS。")}</p>}
    {!polygons && !!helpers.length && <p className="ga-helpers" title={helpers.join(", ")}>{zh
      ? `倾斜象限 · ${helpers.length} 个辅助门。统计时使用原门 ID。`
      : `Tilted quadrants · ${helpers.length} helper gates. Use original gate IDs for statistics.`}</p>}
    {directory && <p role="status" className="ga-folder" title={directory.name}>{directory.name}
      {l(" · Existing names get a number"," · 同名文件自动加序号")}</p>}
    {prompt || <footer>
      {filePickers().showDirectoryPicker && <button className="secondary ga-picker" disabled={busy}
        onClick={()=>void chooseFolder()}><FolderOpen size={13}/>{l("Folder…","选择文件夹…")}</button>}
      <button className="secondary" disabled={busy} onClick={close}>{l("Cancel","取消")}</button>
      {!directory && filePickers().showSaveFilePicker && <button className="secondary gml-pick" disabled={busy || !!issue}
        onClick={()=>void save("picker")}><Save size={13}/>{l("Save as…","另存为…")}</button>}
      <button className={directory ? "secondary gml-download" : "gml-download"} disabled={busy || !!issue} onClick={()=>void save("download")}>
        <Download size={13}/>{l("Download","下载")}
      </button>
      {directory && <button className="gml-folder-save" disabled={busy || !!issue}
        onClick={()=>void save("folder")}><Save size={13}/>{l("Save","保存")}</button>}
    </footer>}
    </>}
  </dialog>;
}
