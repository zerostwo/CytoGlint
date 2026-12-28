import { TemplateShelf } from "./TemplateShelf";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, ExternalLink, FileStack, Save, X } from "lucide-react";
import { hierarchyPath } from "./experiment-hierarchy";
import { useI18n } from "./i18n";
import { buildExperimentCopy, type ExperimentCopyOptions } from "./experiment-copy";
import { copySource, type CopySource } from "./experiment-source";
import { launchCopy } from "./experiment-window";
import { MatrixCells } from "./MatrixImportReview";
import type { BlankRow } from "./plate-plans";
import "./styles/ExperimentCopy.css";

type Input = Awaited<ReturnType<typeof copySource>>;
type Output = Awaited<ReturnType<typeof buildExperimentCopy>> & { rows: BlankRow[] };

export default function ExperimentCopy({source, close}: {source:CopySource; close:()=>void}) {
  const {locale,diagnostic} = useI18n();
  const zh = locale === "zh-CN";
  const l = (en:string,cn:string) => zh ? cn : en;
  const exporting = source.kind === "current" && !!source.scope;
  const importing = source.kind === "file" && !!source.template;
  const dialog = useRef<HTMLDialogElement>(null);
  const [input,setInput] = useState<Input>();
  const [problem,setProblem] = useState("");
  const [options,change] = useState<ExperimentCopyOptions>({analysis:true,notes:importing,keywords:importing||exporting,compensation:importing});
  const [preview,previewRow]=useState<string>();
  const [result,display] = useState<Output>();
  const [status,report] = useState("");
  const [retry,attempt] = useState(0);
  const [shelf,openShelf]=useState(false);
  const [opening,setOpening] = useState(false);
  const launch = useRef<AbortController | undefined>(undefined);
  const title = exporting ? l("Export experiment template","导出为实验模板") :
    importing ? l("New from template","从模板新建") : l("New experiment","从实验新建");
  const label = source.kind === "file" ? source.file.name :
    source.kind === "version" ? source.revision.name :
    input?.name || source.workspace.experiment_hierarchy?.name || l("Current experiment","当前实验");
  useLayoutEffect(()=>{
    const panel = dialog.current!;
    panel.showModal();
    return ()=>{panel.close();launch.current?.abort();};
  },[]);
  useEffect(()=>{
    const abort = new AbortController();
    // Defer reading a large project until the dialog has painted.
    const timer = window.setTimeout(()=>{
      void copySource(source,abort.signal,zh).then(loaded=>{
        if (abort.signal.aborted) return;
        if (importing) change(opts=>({...opts,compensation:loaded.rows.some(r=>!!r.plannedMatrix)}));
        setInput(loaded);
      },e=>{
        if (!abort.signal.aborted) setProblem(importing ? l(
          "Select a CytoGlint experiment template (.json) without events.",
          "请选择不含事件的 CytoGlint 实验模板（.json）。") :
          exporting && e instanceof Error ? diagnostic(e.message) || e.message :
          l("Cannot read this CytoGlint experiment. Check the file and its sample plan.",
          "无法读取 CytoGlint 实验，请检查文件和样本预排。"));
      });
    },0);
    return ()=>{clearTimeout(timer);abort.abort()};
  },[source,zh,importing,exporting]);
  useEffect(()=>{
    if (!input) return;
    let current = true;
    async function build(data:Input) {
      const next = await buildExperimentCopy(data.workspace,data.rows,data.layout,options,id=>{
        if(!current)throw Error("Cancelled");
        return data.read(id);
      },zh,data.details,data.plateIdentities);
      if (!current) return;
      const rows = await data.verify(next.text);
      if (current) display({...next,rows});
    }
    const timer = window.setTimeout(()=>void build(input).catch(e=>{
      if (current) report(diagnostic(e instanceof Error ? e.message : String(e)) || l("Cannot create this experiment.","无法新建实验。"));
    }),60);
    return ()=>{clearTimeout(timer);current=false};
  },[input,options,zh,retry]);
  const update = (next:ExperimentCopyOptions) => {
    display(undefined);previewRow(undefined);report("");change(next);
  };
  const issue = problem || status;
  const available = input && !("__TAURI_INTERNALS__" in window) &&
    (input.workspace.samples.some(s=>s.compensation_state?.method==="compensation") ||
      input.rows.some(r=>r.plannedMatrix));
  const current = result?.rows.find(r=>r.id===preview);
  const ready = result && !opening;
  const download = () => {
    if(!ready || !result)return;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([result.text],{type:"application/json"}));
    link.download = exporting ? "CytoGlint-" + label.replace(/[\\/:*?"<>|\x00-\x1f]/g,"_").slice(0,64) + "-template.json" :
      "CytoGlint-template.json";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    close();
  };
  const open = () => {
    if (!result || opening || launch.current) return;
    const ctl = launch.current = new AbortController();
    report("");setOpening(true);
    void launchCopy(result.text,ctl.signal,zh).then(()=>{
      if (!ctl.signal.aborted)close();
    },e=>{
      if(ctl.signal.aborted)return;
      launch.current=undefined;
      setOpening(false);report(e instanceof Error?e.message:String(e));
    });
  };
  const option = (name:keyof ExperimentCopyOptions,en:string,cn:string) =>
    <label><input type="checkbox" name={name} checked={options[name]} disabled={!input||opening}
      onChange={e=>update({...options,[name]:e.target.checked})}/>{l(en,cn)}</label>;
  const plates = new Map(input?.plateIdentities.map(p=>[p.plate,p]));
  const hierarchy = input?.workspace.experiment_hierarchy;
  const owners = new Map(hierarchy?.nodes.map(n=>[n.id,n]));
  const grouped = exporting || importing;
  const paths = new Map<string,string>();
  const ownerPath = (row:BlankRow) => {
    const owner = owners.get(row.specimen_id ?? row.parent_id ?? "");
    if (hierarchy && owner && !paths.has(owner.id)) paths.set(owner.id,hierarchyPath(hierarchy,owner));
    const prefix = owner && paths.get(owner.id);
    return [prefix,row.specimen_name].filter(Boolean).join(" / ") || "—";
  };
  return createPortal(<dialog className="tree-command-dialog experiment-copy" ref={dialog}
    data-template-mode={exporting ? "export" : importing ? "import" : undefined}
    aria-label={title} onCancel={e=>{e.preventDefault();close()}}>
    <header><strong><FileStack size={14}/>{title}</strong>
      <button type="button" aria-label={l("Close","关闭")} onClick={close}><X size={14}/></button></header>
    <section>
      <div className="copy-origin"><span>{l("Source","来源")}</span><b title={label}>{label}</b>
        {(exporting||importing)&&<small>CytoGlint JSON</small>}</div>
      <fieldset><legend>{l("Include","沿用")}</legend>
        {option("analysis","Plots & gates","图和门")}
        {option("notes","Sample notes","样本备注")}
        {option("keywords","Custom keywords","自定义关键字")}
        {available&&option("compensation","Compensation","补偿矩阵")}
      </fieldset>
      {result&&<>
        <div className="copy-summary" role="status">
          <span>{l("Groups","组")} <b>{result.groups}</b></span>
          <span>{l("Pending","待填")} <b>{result.rows.length}</b></span>
          {options.keywords&&<span>{l("Keywords","关键字")} <b>{result.keywords}</b></span>}
          <span>{l("Wells","已排孔")} <b>{result.placed}</b></span>
          <span>{l("Templates","带模板")} <b>{result.templates}</b></span>
          <span>{l("Events","事件")} <b>0</b></span>
        </div>
        {!!result.rows.length&&<div className="copy-preview">
          <table><thead><tr>{!grouped&&<th>{l("Specimen","标本")}</th>}<th>{l("Sample","样本")}</th>
            <th>{l("Position","位置")}</th><th>{l("Plots / gates","图 / 门")}</th>
            {options.compensation&&<th>{l("Matrix","矩阵")}</th>}</tr></thead>
            <tbody>{result.rows.map((r,i)=>{
              const owner = ownerPath(r);
              const info = r.location && plates.get(r.location.plate);
              const well = r.location && info ? [info.id,r.location.well,info.name].filter(Boolean).join(" · ") : "—";
              return <Fragment key={r.id}>
                {grouped&&(!i || owner!==ownerPath(result.rows[i-1]))&&<tr className="copy-owner">
                  <th colSpan={options.compensation ? 4 : 3}>{owner}</th>
                </tr>}
                <tr data-copy-owner={owner}>{!grouped&&<td title={owner}>{owner}</td>}<td title={r.name}>{r.name}</td>
                <td title={well}>{well}</td><td>{r.template ? r.template.plots.length + " / " + r.template.gates.length : "—"}</td>
                {options.compensation&&<td>{r.plannedMatrix?<button type="button" className="copy-matrix"
                  aria-pressed={preview===r.id} aria-label={r.name+" · "+l("Matrix","矩阵")}
                  onClick={()=>previewRow(preview===r.id?undefined:r.id)}>
                  {r.plannedMatrix.parameters.length} × {r.plannedMatrix.parameters.length}
                </button>:"—"}</td>}</tr></Fragment>
            })}</tbody></table>
        </div>}
        {current?.plannedMatrix&&<MatrixCells value={current.plannedMatrix}/>}
      </>}
      {!issue && (!result || opening) && <p role="status" className="copy-wait">
        {opening ? l("Opening a new tab…","正在新标签页打开…") : l("Checking experiment…","正在检查实验…")}</p>}
      {issue&&<p role="alert">{issue} {input&&!result&&<button type="button"
        onClick={()=>{report("");attempt(n=>n+1)}}>{l("Retry","重试")}</button>}</p>}
      {result && result.excluded>0 && <p className="copy-hint">{l("Reserved and statistical fields skipped","已跳过保留字段及统计关键字")} · {result.excluded}</p>}
      <p className="copy-hint">{exporting && !options.compensation ? l(
        "No events or results. Right-click the experiment → New from template.",
        "不含事件或结果。右键实验根节点 → 从模板新建。") : options.compensation ? l("Review each matrix when importing FCS files. Events and results are excluded.",
        "不复制事件与结果，填入 FCS 时逐管确认矩阵。") : l("Keeps the sample plan. Excludes events, compensation, statistics and reports.",
        "保留实验层级和排孔，不带入事件、补偿、统计或报告。")}</p>
    </section>
    <footer>
      <button type="button" onClick={close}>{l("Cancel","取消")}</button>
      <button type="button" className="copy-local" disabled={!ready} onClick={()=>openShelf(true)}>
        <Save size={13}/>{l("Save locally…","存到模板库…")}</button>
      {shelf&&result&&<TemplateShelf draft={{kind:"experiment",name:label,text:result.text}}
        kind="experiment" close={()=>openShelf(false)}/>}
      {(!importing||!!status)&&<button type="button" className="copy-download" disabled={!ready} onClick={download}>
        <Download size={13}/>{l("Download JSON","下载 JSON")}</button>}
      {!exporting&&<button type="button" className="copy-open" disabled={!ready} onClick={open}>
        <ExternalLink size={13}/>{l("Open in new tab","在新标签页打开")}</button>}
    </footer>
  </dialog>,document.body);
}
