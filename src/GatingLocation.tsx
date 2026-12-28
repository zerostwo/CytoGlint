import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Download, FolderOpen, RefreshCw } from "lucide-react";
import {
  downloadGatingFile, pickGatingFolder, readGatingFile, writeGatingFolder,
  type SavedGateFile,
} from "./gate-file-output";
import type { GateFile } from "./gate-archive";

export function useGatingLocation(zh: boolean, close: () => void, batch = false) {
  const [directory, setDirectory] = useState<FileSystemDirectoryHandle>();
  const [saved, setSaved] = useState<SavedGateFile[]>([]);
  const [show, setShow] = useState<"form" | "ask" | "files">("form");
  const open = () => setShow("files");
  const back = () => setShow("form");
  function reset(folder?: FileSystemDirectoryHandle) {
    setDirectory(folder);
    setSaved([]);
    back();
  }
  async function choose() {
    reset(await pickGatingFolder());
  }
  async function write(files: (Pick<GateFile,"id"|"name"|"xml"|"error"> & {source?: string})[], recorded?: (id: string) => void) {
    if (!directory) throw Error("No destination folder");
    const done: SavedGateFile[] = [];
    try {
      await writeGatingFolder(directory, files, (file, name) => {
        done.push({id: file.id, name, xml: file.xml!, source:file.source});
        recorded?.(file.id);
      });
    } finally {
      // A failed batch may have committed a prefix. Keep exactly those files
      // available, leaving any failed and remaining rows checked for retry.
      if (done.length) setSaved(previous => {
        const byName = new Map(previous.map(file => [file.name, file]));
        for (const file of done) byName.set(file.name, file);
        return [...byName.values()];
      });
    }
    setShow("ask");
  }
  const prompt = show === "ask" && (
    <footer className="ga-location-prompt">
      <strong role="status">{zh ? "已保存。要在网页中打开导出文件夹吗？" : "Saved. Open the export folder here?"}</strong>
      <button className="secondary ga-location-no" onClick={batch ? back : close}>{zh ? "否" : "No"}</button>
      <button className="ga-location-yes" autoFocus onClick={open}><FolderOpen size={13}/>{zh ? "是" : "Yes"}</button>
    </footer>
  );
  const view = show === "files" && directory && (
    <GatingLocation zh={zh} directory={directory} files={saved} back={batch ? back : undefined} close={close}/>
  );
  return {directory, saved, reset, choose, write, open, prompt, view};
}

type FileInfo = Omit<Awaited<ReturnType<typeof readGatingFile>>, "blob">;
type Props = {
  zh: boolean;
  directory: FileSystemDirectoryHandle;
  files: SavedGateFile[];
  close: () => void;
  back?: () => void;
};

function GatingLocation({zh, directory, files, close, back}: Props) {
  const l = (en: string, cn: string) => zh ? cn : en;
  const [info, setInfo] = useState<Map<string, FileInfo>>(new Map());
  const [revision, refresh] = useState(0);
  const [checking, check] = useState(true);
  const [reading, read] = useState("");
  const mounted = useRef(false);
  const date = new Intl.DateTimeFormat(l("en-GB","zh-CN"), {dateStyle:"short", timeStyle:"short"});
  const issues = {
    missing: l("Missing","已移走"),
    changed: l("Changed","已更改"),
    unavailable: l("Can't read","无法读取"),
  };

  useEffect(() => {
    let cancelled = false;
    mounted.current = true;
    check(true);
    void (async () => {
      const next = new Map<string, FileInfo>();
      // Read one at a time. No retained file bytes, even for large batches.
      for (const file of files) {
        const {blob: _, ...metadata} = await readGatingFile(directory, file);
        if (cancelled) return;
        next.set(file.name, metadata);
      }
      setInfo(next);
      check(false);
    })();
    return () => {cancelled = true; mounted.current = false;};
  }, [directory, files, revision]);

  async function download(file: SavedGateFile) {
    if (reading || checking) return;
    read(file.name);
    try {
      const {blob, ...metadata} = await readGatingFile(directory, file);
      if (!mounted.current) return;
      setInfo(previous => new Map(previous).set(file.name, metadata));
      if (blob) downloadGatingFile(blob, file.name);
    } finally {read("");}
  }
  return <>
    <section className="ga-location-view" aria-label={l("Export folder","导出文件夹")} aria-busy={checking}>
      <div className="ga-fields">
        <FolderOpen size={15}/>
        <strong title={directory.name}>{directory.name}</strong>
        <span role="status">{checking ? l("Checking…","正在核对…") : l("This export","本次导出")+" · "+files.length}</span>
      </div>
      <div className="ga-location-list">
        {files.map(file => {
          const row = info.get(file.name);
          const size = row?.size;
          const stamp = row?.modified;
          return <div className="ga-location-row" data-file={file.name} key={file.name}>
            <span title={file.name}>{file.name}
              {file.source && <small className="ga-file-source">{file.source}</small>}
            </span>
            {row && row.status !== "ok"
              ? <strong role="alert" className="ga-location-issue">{issues[row.status]}</strong>
              : <small>{size !== undefined && size.toLocaleString(l("en-US","zh-CN"))+" B"}
                {stamp !== undefined && " · "+date.format(stamp)}</small>}
            <button className="ga-location-download" title={l("Download","下载")}
              aria-label={l("Download ","下载 ")+file.name} disabled={checking || !!reading || row?.status !== "ok"}
              onClick={()=>void download(file)}><Download size={14}/></button>
          </div>;
        })}
      </div>
    </section>
    <footer>
      <button className="ga-location-refresh secondary" autoFocus disabled={checking || !!reading}
        onClick={()=>refresh(n => n+1)}><RefreshCw size={13}/>{l("Refresh","刷新")}</button>
      {back && <button className="ga-location-back secondary" onClick={back}>
        <ArrowLeft size={13}/>{l("Back","返回")}
      </button>}
      <button className="ga-location-close" onClick={close}>{l("Close","关闭")}</button>
    </footer>
  </>;
}
