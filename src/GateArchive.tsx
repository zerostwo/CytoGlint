import { GateBoundaryMode, hasPolygon } from "./GateBoundaryMode";
import { useEffect, useMemo, useRef, useState } from "react";
import { X, FolderOpen } from "lucide-react";
import {downloadGatingFile, filePickers} from "./gate-file-output";
import {useGatingLocation} from "./GatingLocation";
import { gateFiles, nameGateFiles, gateZip, type GateSuffix } from "./gate-archive";
import type { GateArchiveScope } from "./gate-archive-scope";
import type { Workspace } from "./types";
import "./styles/GateArchive.css";

type Props = { workspace: Workspace; scope: GateArchiveScope; zh: boolean; close: () => void };

export default function GateArchive({ workspace, scope, zh, close }: Props) {
  const { ids, planned, paths } = scope;
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const [specimen, setSpecimen] = useState(false);
  const [well, setWell] = useState(false);
  const [error, setError] = useState("");
  const [suffix, setSuffix] = useState<GateSuffix>(".GatingML");
  const location = useGatingLocation(zh, close, true);
  const {directory, prompt, view} = location;
  const [pending, saving] = useState(false);
  const busy = pending || !!prompt;
  const saved = new Map(location.saved.map(file => [file.id, file.name]));
  const [closedPolygons, setClosedPolygons] = useState(true);
  const hasPolygons = useMemo(() => {
    const scope = new Set(ids);
    return workspace.samples.some(s=>scope.has(s.id) && hasPolygon(s));
  },[workspace,ids]);
  const data = useMemo(() => gateFiles(workspace.samples, workspace.experiment_hierarchy, ids, zh, closedPolygons), [workspace, ids, zh, closedPolygons]);
  const files = useMemo(() => nameGateFiles(data, specimen, well, suffix), [data, specimen, well, suffix]);
  const [marked, mark] = useState(() => new Set(data.filter(f => !!f.xml).map(f => f.id)));
  const selected = files.filter(f => !!f.xml && marked.has(f.id));
  const helpers = selected.reduce((total,f)=>total+(f.helpers??0),0);
  const eligible = files.filter(f => !!f.xml);
  const all = eligible.length > 0 && selected.length === eligible.length;
  const title = zh ? "批量导出 Gating-ML" : "Batch export Gating-ML";
  const l=(en:string,cn:string)=>zh?cn:en;
  const picker=filePickers();
  const unavailable = files.length - eligible.length + planned.length;
  const numbered = selected.filter(f => f.numbered).length;
  const source = (id: string, name: string, well: string, owner: string) => {
    const location = [well || id, owner].filter(Boolean).join(" · ");
    return <td title={[name, location, well && id].filter(Boolean).join(" · ")} className="ga-source">
      <span>{name}</span><small>{location}</small>
    </td>;
  };
  async function pickFolder() {
    if(!picker.showDirectoryPicker || busy)return;
    saving(true);
    setError("");
    try {
      await location.choose();
    } catch(e) {
      if(!(e instanceof DOMException && e.name==="AbortError"))
        setError(l("Folder unavailable. Use ZIP.","无法使用该文件夹，请导出 ZIP。"));
    } finally {saving(false);}
  }
  async function download() {
    if(busy || !selected.length)return;
    saving(true);
    setError("");
    try {
      if(directory) {
        const done=new Set<string>();
        try {
          const outputs = selected.map(f => ({
            ...f, source: [f.sample, f.well, paths.get(f.id), f.id].filter(Boolean).join(" · "),
          }));
          await location.write(outputs, id=>done.add(id));
        } finally {
          mark(old=>new Set([...old].filter(id=>!done.has(id))));
        }
      } else {
        downloadGatingFile(new Blob([new Uint8Array(gateZip(selected))], {type:"application/zip"}),"Gating-ML.zip");
        close();
      }
    } catch {
      setError(directory
        ? l("Write failed. Check the remaining files.","写入失败，请核对剩余文件。")
        : l("ZIP creation failed. Retry with fewer samples.","无法生成 ZIP，请减少选择后重试。"));
    } finally {saving(false);}
  }
  return <dialog ref={dialog} className="ff-preferences gate-archive" aria-label={title}
    onKeyDown={e=>e.stopPropagation()}
    onCancel={e=>{e.preventDefault();if(!pending)close();}}>
    <header><strong>{title}</strong><button disabled={pending} aria-label={l("Close","关闭")} onClick={close}><X size={15}/></button></header>
    {view || <>
    <div className="ga-summary" role="status">
      <b title={scope.title}>{scope.title || l("Samples","样本")}</b>
      <span>{selected.length} / {files.length + planned.length} {l("selected","已选")}</span>
      {!!unavailable && <span className="ga-error">{unavailable} {l("unavailable","不可用")}</span>}
      {!!numbered && <span className="ga-numbered">{numbered} {l("auto-numbered","个重名已编号")}</span>}
    </div>
    <div className="ga-fields">
      <span>{l("File name","文件名")}</span>
      <label><input type="checkbox" disabled={busy||!eligible.some(f => f.specimen)} checked={specimen}
        onChange={e => setSpecimen(e.target.checked)}/>{l("Specimen","标本")}</label>
      <b>{l("Sample","样本")}</b>
      <label><input type="checkbox" disabled={busy||!eligible.some(f => f.well)} checked={well}
        onChange={e => setWell(e.target.checked)}/>{l("Well","孔位")}</label>
      <select className="ga-suffix" disabled={busy||!eligible.length} value={suffix} aria-label={l("Extension","扩展名")}
        onChange={e=>setSuffix(e.target.value as GateSuffix)}>
        <option>.GatingML</option><option>.gating.xml</option>
      </select>
    </div>
    <div className="ga-list">
      <table>
        <thead><tr><th><input type="checkbox" checked={all} disabled={busy||!eligible.length}
          ref={el => { if (el) el.indeterminate = selected.length > 0 && !all; }}
          onChange={() => mark(new Set(all ? [] : eligible.map(f => f.id)))} aria-label={zh ? "全选" : "Select all"}/></th>
          <th>{zh ? "样本" : "Sample"}</th><th>{zh ? "门" : "Gates"}</th><th>{zh ? "导出文件" : "Output file"}</th></tr></thead>
        <tbody>{files.map(f => <tr key={"file:"+f.id}>
          <td><input type="checkbox" checked={!!f.xml && marked.has(f.id)} disabled={busy||!f.xml}
            aria-label={f.sample} aria-description={[f.well, paths.get(f.id), f.id, f.error].filter(Boolean).join(" · ")} onChange={e => {
              const next = new Set(marked);
              if (e.target.checked) next.add(f.id); else next.delete(f.id);
              mark(next);
            }}/></td>
          {source(f.id, f.sample, f.well, paths.get(f.id) ?? "")}<td>{f.unloaded ? "—" : f.count}</td>
          <td title={f.error ?? (marked.has(f.id) ? f.name : saved.get(f.id) ?? f.name)}
            className={f.error ? "ga-error" : saved.has(f.id)&&!marked.has(f.id) ? "ga-done":""}>
            {f.error ?? ((saved.has(f.id)&&!marked.has(f.id)) ? "✓ "+saved.get(f.id) : f.name)}
          </td>
        </tr>)}
        {planned.map(row => <tr key={"plan:"+row.id} className="ga-planned">
          <td><input type="checkbox" disabled aria-label={row.name}/></td>
          {source(row.id, row.name, row.well, row.path)}<td>—</td>
          <td className="ga-error">{l("Pending import","待导入")}</td>
        </tr>)}</tbody>
      </table>
    </div>
    {!!eligible.length && <p>{zh ? "每个样本搭配对应分析层的全事件 FCS。" : "Pair each file with its full current-layer FCS."}</p>}
    {hasPolygons ? <GateBoundaryMode zh={zh} limited={selected.some(f=>f.limited)} closed={closedPolygons} disabled={busy} helpers={helpers}
      change={value=>{setClosedPolygons(value);setError("");}}/> : !!helpers && <p className="ga-helpers">{zh
      ? `倾斜象限 · ${helpers} 个辅助门。统计时使用原门 ID。`
      : `Tilted quadrants · ${helpers} helper gates. Use original gate IDs for statistics.`}</p>}
    {directory && <p role="status" className="ga-folder" title={directory.name}>{directory.name} · {location.saved.length}
      {l(" saved · Existing names get a number"," 个已保存 · 同名文件自动加序号")}</p>}
    {error && <p role="alert" className="ga-error">{error}</p>}
    {prompt}
    <footer hidden={!!prompt}>
      {picker.showDirectoryPicker && <button className="secondary ga-picker" disabled={busy||!selected.length} onClick={()=>void pickFolder()}>
        <FolderOpen size={13}/>{l("Folder…","选择文件夹…")}
      </button>}
      {directory && !!saved.size && <button className="secondary ga-open-saved" disabled={busy}
        onClick={location.open}>{l("Open folder","打开文件夹")}</button>}
      {directory && <button className="secondary ga-zip-mode" disabled={busy}
        onClick={()=>{location.reset();setError("");}}>ZIP</button>}
      <button className="secondary" disabled={busy} onClick={close}>
        {saved.size?l("Close","关闭"):l("Cancel","取消")}
      </button>
      <button disabled={busy||!selected.length} className="ga-save" onClick={()=>void download()}>
        {directory?l("Save","保存"):l("Export ZIP","导出 ZIP")} ({selected.length})
      </button>
    </footer>
    </>}
  </dialog>;
}
