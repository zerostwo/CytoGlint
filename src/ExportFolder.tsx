import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Download, FolderOpen, RefreshCw, X } from "lucide-react";
import { filePickers, downloadGatingFile } from "./gate-file-output";
import {
  chooseOutputFolder, folderIssue, readOutput, saveOutputs,
  type ExportRecord, type FolderIssue, type GenerateOutput,
} from "./export-destination";
import "./styles/ExportFolder.css";

type Receipt = {
  directory?: FileSystemDirectoryHandle;
  files: ExportRecord[];
  total: number;
  issue?: FolderIssue;
  pending?: string;
};

export function useExportFolder(zh: boolean, target: "plots" | "reports") {
  const [result, show] = useState<Receipt>();
  const label = target === "plots"
    ? zh ? "导出到文件夹…" : "Export to folder…"
    : zh ? "保存 PDF 到文件夹…" : "Save PDFs to folder…";
  const button = (disabled: boolean, click: () => void, compact = false) =>
    typeof filePickers().showDirectoryPicker === "function" && (
      <button type="button" className="secondary export-folder" disabled={disabled}
        title={label} aria-label={label} onClick={click}>
        <FolderOpen size={14} aria-hidden />
        {!compact && <bdi>{zh ? "文件夹…" : "Folder…"}</bdi>}
      </button>
    );
  const save = async (paths: string[], signal: AbortSignal, generate: GenerateOutput,
      directory?: FileSystemDirectoryHandle) => {
    const receipt: Receipt = { files: [], total: paths.length };
    try {
      // Invoke the picker directly in the button event, before rendering.
      receipt.directory = directory ?? await chooseOutputFolder(target);
      await saveOutputs(receipt.directory, paths, signal, generate, receipt.files, path=>{receipt.pending=path;});
    } catch (error) {
      if (!receipt.directory && error instanceof DOMException && error.name === "AbortError") return;
      receipt.issue = signal.aborted ? "cancelled" : folderIssue(error);
    }
    show(receipt);
  };
  const view = result && createPortal(
    <ExportedFiles zh={zh} receipt={result} listStopped={target === "reports" && result.total > 1} close={() => show(undefined)} />,
    document.body,
  );
  return { save, button, view };
}

function ExportedFiles({zh, receipt, listStopped, close}: {zh:boolean; receipt:Receipt; listStopped:boolean; close:()=>void}) {
  const l = (en:string, cn:string) => zh ? cn : en;
  const {directory, files, issue, total} = receipt;
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, expand] = useState(listStopped && !!issue && files.length > 0);
  const [checking, check] = useState(false);
  type Status = Awaited<ReturnType<typeof readOutput>>["status"];
  const [issues, mark] = useState(new Map<string, Status>());
  const count = files.length - Array.from(issues.values()).filter(s=>s !== "ok").length;
  const title = count < files.length ? l("Check files","检查文件") : issue ? l("Export stopped", "导出已停止") : l("Saved", "保存成功");
  const messages: Record<FolderIssue, string> = {
    permission: l("Folder access denied. Try another folder or download.", "无法访问文件夹，请更换目录或使用下载。"),
    verify: l("File verification failed. Check the destination.", "文件校验失败，请检查目标文件夹。"),
    invalid: l("Check file and folder names.", "请检查文件名和目录名。"),
    save: l("Export failed. Check the selection, folder and available space.", "导出失败，请检查所选内容、文件夹及可用空间。"),
    collision: l("File in use. Choose another folder.", "文件被占用，请更换文件夹。"),
    cancelled: l("Cancelled", "已取消"),
  };
  const warnings = {
    missing: l("Moved", "已移走"),
    changed: l("Changed", "已更改"),
    unavailable: l("Can't read", "无法读取"),
  };
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  async function inspect(file?: ExportRecord) {
    if (checking || !directory) return;
    check(true);
    try {
      const next = new Map(issues);
      for (const f of file ? [file] : files) {
        const result = await readOutput(directory, f);
        if (!dialog.current?.open) return;
        next.set(f.path, result.status);
        if (file && result.blob) downloadGatingFile(result.blob, f.path.split("/").at(-1)!);
      }
      mark(next);
    } finally { check(false); }
  }
  return (
    <dialog ref={dialog} aria-label={title} className="ff-preferences export-receipt"
      onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.stopPropagation();close();}}>
      <header>
        <strong>{title}</strong>
        {directory && <span title={directory.name}><FolderOpen size={14}/>{directory.name}</span>}
        <button type="button" aria-label={l("Close","关闭")} onClick={close}><X size={14}/></button>
      </header>
      {issue && <p role="alert">{messages[issue]}</p>}
      {receipt.pending && <p className="export-pending">{l("Unverified file","未校验文件")} · {receipt.pending}</p>}
      {directory && <p role="status">{count > 0 && <Check size={14}/>}
        {l("Verified files","已校验文件")} · {count} / {total}</p>}
      {expanded && <div className="export-list" aria-busy={checking}>
        {files.map(f=>{
          const problem = issues.get(f.path);
          const blocked = !!problem && problem !== "ok";
          return <div key={f.path} data-file={f.path}>
            <bdi title={f.path}>{f.path}</bdi>
            {blocked ? <strong role="alert">{warnings[problem]}</strong> :
              <small>{f.bytes.toLocaleString()} B</small>}
            <button type="button" aria-label={l("Download ","下载 ") + f.path} disabled={blocked || checking}
              onClick={()=>void inspect(f)}><Download size={14}/></button>
          </div>;
        })}
      </div>}
      <footer>
        {!!files.length && (expanded ?
          <button type="button" className="secondary export-refresh" disabled={checking} onClick={()=>void inspect()}>
            <RefreshCw size={13}/>{checking ? l("Checking…","核对中…") : l("Refresh","刷新")}
          </button> :
          <button type="button" className="secondary export-show" onClick={()=>{expand(true);void inspect();}}>
            <FolderOpen size={13}/>{l("View exported files","查看本次导出")}
          </button>)}
        <button type="button" className="export-done" onClick={close}>{l("Done","完成")}</button>
      </footer>
    </dialog>
  );
}
