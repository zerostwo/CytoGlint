import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { FileDown, X } from "lucide-react";
import { reportPageImage } from "./report-copy";
import { singleReportName } from "./report-batch";
import { reportPlotKey } from "./report-bindings";
import { downloadDocuments, reportPDF, type RasterPage } from "./report-pdf";
import { useExportFolder } from "./ExportFolder";
import type { WriteOutput } from "./export-destination";
import "./styles/SingleReportPDF.css";

const settle = () => new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));

// Use the same A4 renderer as project batch output, on the editor's live
// document. This includes unsaved edits, continued tables and appended reports.
async function savePages(
  dialog: HTMLDialogElement, name: string, zh: boolean, job: AbortController,
  progress: (status: string)=>void, write?: WriteOutput,
) {
  const l = (en:string,cn:string)=>zh?cn:en;
  const missing = l("Missing report content. Check the sources.", "报告内容缺失，请检查来源。");
  const changed = l("Report changed. Save again.", "报告已变化，请重新保存。");
  const large = l("Reduce the page count and retry.", "请减少页数后重试。");
  const stage = dialog.querySelector<HTMLElement>(".report-editor .report-stage");
  if (!stage) throw Error(missing);
  const papers = Array.from(stage.querySelectorAll<HTMLElement>(":scope > .report-paper"));
  if (!papers.length || !stage.querySelector(".paper-item, .report-band-item:not([data-kind=text])")) throw Error(missing);
  if (papers.length>200) throw Error(large);
  const keys = new Set(Array.from(stage.querySelectorAll<HTMLElement>("[data-pdf-plot]"),e=>e.dataset.pdfPlot!));
  function check() {
    job.signal.throwIfAborted();
    if (!dialog.open || !stage?.isConnected || !dialog.contains(stage)) throw Error(changed);
    const issue = stage.querySelector<HTMLElement>("[data-report-blocked]")?.dataset.reportBlocked;
    if (issue==="overflow" || issue==="text")
      throw Error(l("Text or table overflow. Adjust the layout.", "文字或表格超出版面，请调整版式。"));
    if (issue || dialog.querySelector("[data-table-error], [data-pdf-missing]")) throw Error(missing);
    const found = new Set<string>();
    for (const tile of document.querySelectorAll<HTMLElement>(".plot-tile[data-plot-id][data-sample-id]")) {
      const key = reportPlotKey(tile.dataset.sampleId!,tile.dataset.plotId!);
      if (!keys.has(key)) continue;
      if (found.has(key) || tile.matches('[aria-busy=true],[data-report-unavailable=true]')) throw Error(missing);
      found.add(key);
    }
    if (found.size!==keys.size) throw Error(missing);
  }
  const observer = new MutationObserver(()=>job.abort(Error(changed)));
  stage.setAttribute("data-pdf-render","");
  try {
    await document.fonts.ready;
    await settle();
    check();
    observer.observe(stage, {subtree:true, childList:true, characterData:true, attributes:true,
      attributeFilter:["style","src","data-report-blocked","data-pdf-plot","data-direction"]});
    const pages: RasterPage[]=[];
    let bytes=0;
    for (const [i,paper] of papers.entries()) {
      job.signal.throwIfAborted();
      progress((i+1)+" / "+papers.length);
      await Promise.all(Array.from(paper.querySelectorAll("img"),img=>img.decode()));
      check();
      const page=await reportPageImage(paper, job.signal);
      check();
      if ((bytes+=page.bytes.length)>128*1024*1024) throw Error(large);
      pages.push(page);
      await new Promise(resolve=>setTimeout(resolve,0));
    }
    check();
    if (write) await write(new Blob([reportPDF(pages)], {type:"application/pdf"}));
    else await downloadDocuments([{filename:singleReportName(name),pages}], "", job.signal, ()=>{});
  } finally {
    observer.disconnect();
    stage.removeAttribute("data-pdf-render");
  }
}

export default function SingleReportPDF({dialog, zh, name, requested, ready, blocked, disabled = false, hidden}:{
  dialog:RefObject<HTMLDialogElement|null>; zh:boolean; name:string;
  requested:boolean; ready:boolean; blocked:boolean; disabled?:boolean; hidden?:boolean;
}) {
  const folder = useExportFolder(zh, "reports");
  const active = useRef<AbortController|undefined>(undefined);
  const consumed = useRef(false);
  const deadline = useRef(0);
  const [progress, update] = useState("");
  const [error, fail] = useState("");
  const label = zh?"保存 PDF":"Save PDF";
  const cancel = zh?"取消保存 PDF":"Cancel PDF";
  const unavailable=zh?"报告尚未就绪，请检查来源或版面。":"Check report sources and layout.";
  function stop() {
    const job=active.current;
    active.current=undefined;
    job?.abort();
    update("");
  }
  async function start(toFolder = false) {
    if (active.current || !dialog.current || hidden || !ready || blocked || disabled) return;
    consumed.current=true;
    const job=active.current=new AbortController();
    update("…");
    fail("");
    try {
      const owner = dialog.current;
      if (toFolder) await folder.save([singleReportName(name)],job.signal,
        write=>savePages(owner,name,zh,job,update,write));
      else await savePages(owner,name,zh,job,update);
    } catch (e) {
      if (active.current===job)
        fail(e instanceof Error && e.constructor===Error ? e.message :
          zh?"无法生成 PDF，请重新尝试。":"Could not render PDF. Retry.");
    } finally {
      if (active.current===job) {
        active.current=undefined;
        update("");
      }
    }
  }
  useLayoutEffect(()=>{
    if (!ready || hidden) stop();
    return ()=>{active.current?.abort();active.current=undefined;};
  },[ready,hidden]);
  useLayoutEffect(()=>{
    if (!requested || consumed.current || hidden || !ready) return;
    // A tree command runs once, after asynchronous fields have settled.
    // A user edit while waiting supersedes that command.
    const node=dialog.current;
    if (!node) return;
    if (!deadline.current) deadline.current=Date.now()+120000;
    let timer:ReturnType<typeof setTimeout>;
    const attempt=()=>{
      if (consumed.current || !node.open) return;
      // ReportEditor publishes the stage's blockers from a MutationObserver.
      // A paint can run after the last pending marker was removed but before
      // React committed onBlocked(false). Keep the tree request during that gap.
      const stage = node.querySelector(".report-stage");
      const pending = !stage?.querySelector(".report-paper") ||
        stage.querySelector('[data-report-blocked="pending"]') ||
        (blocked && !stage.querySelector("[data-report-blocked]"));
      if (pending && Date.now()<deadline.current) {
        timer=setTimeout(attempt,100);
        return;
      }
      consumed.current=true;
      if (pending || disabled || blocked) fail(unavailable);
      else void start();
    };
    const supersede=()=>{consumed.current=true;};
    const frame=requestAnimationFrame(attempt);
    node.addEventListener("pointerdown",supersede,true);
    node.addEventListener("keydown",supersede,true);
    return ()=>{
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      node.removeEventListener("pointerdown",supersede,true);
      node.removeEventListener("keydown",supersede,true);
    };
  });
  useLayoutEffect(()=>{
    if (!error) return;
    const timer=setTimeout(()=>fail(""),7500);
    return ()=>clearTimeout(timer);
  },[error]);
  if (hidden) return null;
  return <>
    {folder.view}
    {folder.button(!!progress || !ready || blocked || disabled, () => void start(true), true)}
    {error && <span className="report-pdf-error" role="alert">{error}</span>}
    <button type="button" className="report-save-pdf" title={progress?cancel:label}
      aria-label={progress?cancel:label} aria-busy={!!progress}
      disabled={!progress && (!ready || blocked || disabled)}
      onClick={()=>progress?stop():void start()}>
      {progress ? <X size={14} aria-hidden/> : <FileDown size={14} aria-hidden/>}
      {progress || "PDF"}
    </button>
  </>;
}
