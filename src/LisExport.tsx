import { useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { FileOutput, FolderOpen, X } from "lucide-react";
import LisTable, { type LisResult } from "./LisTable";
import LisPlots, { type LisPlotApi, type LisPlotStatus } from "./LisPlots";
import {
  LisSaveError,
  lisFiles,
  lisFilename,
  lisFolderSupported,
  lisRememberedFolder,
  lisZip,
  pickLisFolder,
  saveLisFolder,
} from "./lis-save";

import "./styles/LisExport.css";

type Props = Omit<ComponentProps<typeof LisTable>, "disabled" | "onChange"> &
  Omit<ComponentProps<typeof LisPlots>, "api" | "onStatus" | "sampleIds"> & {
    pending: boolean;
    close: () => void;
  };
type Output = "zip" | "folder" | "reuse";
type Format = "png" | "jpeg" | "bmp" | "gif" | "tiff";
type Message = { text: string; files?: string[]; error?: boolean };
const formats: Format[] = ["png", "jpeg", "bmp", "gif", "tiff"];

function download(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
}

// LIS is a local file export. Reading a table or opening a folder never sends a sample to an external service.
export default function LisExport(props: Props) {
  const { workspace, snapshot, session, scope, absolute, fitRecords, zh, pending, close, ...rendering } =
    props;
  const l = (en: string, cn: string) => (zh ? cn : en);
  const dialog = useRef<HTMLDialogElement>(null);
  const api = useRef<LisPlotApi>(null);
  const operation = useRef<AbortController | undefined>(undefined);
  const [table, setTable] = useState<LisResult>();
  const [status, setStatus] = useState<LisPlotStatus>();
  const [include, setInclude] = useState(false);
  const [format, setFormat] = useState<Format>("png");
  const [output, setOutput] = useState<Output>("zip");
  const [folder, setFolder] = useState(() => lisRememberedFolder());
  const [progress, update] = useState<string>();
  const [notice, notify] = useState<Message>();
  const busy = progress !== undefined;
  const experiment =
    snapshot?.name?.replace(/\.ncf$/i, "").trim() ||
    workspace.experiment_hierarchy?.name.trim() ||
    l("Experiment", "实验");
  const filename = lisFilename(experiment);
  const eligible = !!table && !table.saved && table.sampleIds.length > 0;
  const available = eligible && !!status?.count && !status.error;
  const images = eligible && include;
  const ready = !pending && !busy && !!table && table.rows > 0 && (!images || available);

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => {
      operation.current?.abort();
      operation.current = undefined;
      node.close();
    };
  }, []);
  useLayoutEffect(() => {
    operation.current?.abort();
    if (!table || table.saved || !table.sampleIds.length) setStatus(undefined);
    setInclude(false);
    notify(undefined);
  }, [table, workspace, session]);
  useLayoutEffect(() => {
    if (pending) operation.current?.abort();
  }, [pending]);

  function stop() {
    if (operation.current) operation.current.abort();
    else close();
  }

  async function run() {
    if (!table || !ready || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    const { signal } = controller;
    const tick = (s: string) => {
      if (operation.current === controller) update(s);
    };
    notify(undefined);
    let phase = "folder";
    try {
      tick(l("Preparing…", "正在准备…"));
      // Open the browser's picker directly from the user's click, before starting async captures.
      const target = output === "zip" ? undefined : output === "reuse" ? folder : await pickLisFolder();
      signal.throwIfAborted();
      if (output !== "zip" && !target) throw Error();
      if (target) setFolder(target);
      phase = "image";
      const items = images
        ? await api.current?.render(
            format,
            signal,
            (n, total) => tick(l("Plots", "报告图") + " " + n + " / " + total),
            !target,
          )
        : [];
      signal.throwIfAborted();
      if (!items || (images && items.length !== status?.count)) throw Error();
      phase = "pack";
      const files = lisFiles(experiment, table.csv, items);
      if (target) {
        phase = "folder";
        const paths = await saveLisFolder(target, files, signal, (n, total) =>
          tick(l("Saving", "正在保存") + " " + n + " / " + total),
        );
        if (operation.current === controller)
          notify({
            text: l("Saved to ", "已保存至 ") + target.name,
            files: paths,
          });
      } else {
        tick(l("Creating ZIP…", "正在打包…"));
        const blob = await lisZip(files, signal);
        signal.throwIfAborted();
        const archive = filename.slice(0, -4) + "-LIS.zip";
        download(blob, archive);
        notify({
          text: l("Download started", "已开始下载") + " · " + archive,
          files: files.map((file) => file.path),
        });
      }
    } catch (e) {
      if (operation.current !== controller) return;
      const failure = e instanceof LisSaveError ? e : undefined;
      const cancelled =
        signal.aborted || failure?.code === "cancelled" || (e instanceof Error && e.name === "AbortError");
      const text = cancelled
        ? l("Cancelled", "已取消")
        : failure?.code === "limit"
          ? l("Export too large. Use fewer plots.", "导出过大，请减少报告图。")
          : failure?.code === "permission"
            ? l(
                "Folder access denied. Choose a folder or use ZIP.",
                "无法访问该文件夹，请重新选择或下载 ZIP。",
              )
            : failure?.code === "invalid" || failure?.code === "collision"
              ? l("Check the export names.", "请检查导出文件名。")
              : phase === "image"
                ? l("Plot unavailable. Check the reports and retry.", "报告图不可用，请检查后重试。")
                : phase === "folder"
                  ? l(
                      "Could not save. Check the folder and available space.",
                      "保存失败，请检查目录和剩余空间。",
                    )
                  : l("Could not create ZIP.", "无法生成 ZIP。");
      const files = failure?.written;
      const partial = files?.length ? " · " + l("Already saved", "已写入") + " " + files.length : "";
      notify({ text: text + partial, error: !cancelled || !!partial, files });
    } finally {
      if (operation.current === controller) {
        operation.current = undefined;
        update(undefined);
      }
    }
  }

  const exportLabel = l("Export to LIS", "导出到 LIS");
  const info = table?.saved
    ? l("Choose workspace data to include report plots.", "要导出报告图，请切换到工作区数据。")
    : !table
      ? ""
      : !eligible
        ? l("No linked samples", "无关联样本")
        : status?.error ||
          (!status
            ? l("Checking reports…", "正在检查报告…")
            : !status.count
              ? l("No plots in saved or previewed reports", "已保存或预览的报告中没有图")
              : l(
                  status.count + " plots · " + status.samples + "/" + table.sampleIds.length + " samples",
                  status.count + " 张图 · " + status.samples + "/" + table.sampleIds.length + " 个样本",
                ) +
                (status.previews
                  ? l(" · " + status.previews + " from previews", " · " + status.previews + " 个来自预览")
                  : ""));
  return (
    <dialog
      className="ff-preferences lis-export"
      aria-labelledby="lis-title"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        stop();
      }}
    >
      <header>
        <FileOutput size={15} />
        <strong id="lis-title">{exportLabel}</strong>
        <span>CSV · UTF-8</span>
        <button aria-label={l("Close", "关闭")} disabled={busy} onClick={close}>
          <X size={15} />
        </button>
      </header>
      <section className="lis-body">
        <LisTable
          {...{ workspace, snapshot, session, scope, absolute, fitRecords, zh }}
          disabled={busy}
          onChange={setTable}
        />
        <fieldset disabled={busy} className="lis-outputs" onChange={() => notify(undefined)}>
          <div className="lis-row">
            <label
              className="lis-check"
              title={l("Include plots from sample and specimen reports", "附加样本和标本报告中的图")}
            >
              <input
                type="checkbox"
                data-lis-images
                checked={images}
                disabled={!available && !images}
                onChange={(e) => setInclude(e.target.checked)}
              />
              {l("Report plots", "报告图片")}
            </label>
            <select
              data-lis-format
              aria-label={l("Image file format", "图片格式")}
              disabled={!images}
              value={format}
              onChange={(e) => setFormat(e.target.value as Format)}
            >
              {formats.map((f) => (
                <option key={f} value={f}>
                  {f.toUpperCase()}
                </option>
              ))}
            </select>
            <small data-lis-plots>{info}</small>
          </div>
          <div className="lis-row">
            <label htmlFor="lis-output">{l("Destination", "保存到")}</label>
            <select
              data-lis-destination
              id="lis-output"
              value={output}
              onChange={(e) => setOutput(e.target.value as Output)}
            >
              <option value="zip">{l("Download ZIP", "下载 ZIP")}</option>
              {lisFolderSupported() && <option value="folder">{l("Choose folder…", "选择文件夹…")}</option>}
              {lisFolderSupported() && folder && (
                <option value="reuse">{l("Reuse", "复用") + " · " + folder.name}</option>
              )}
            </select>
            <small data-lis-path title={filename}>
              LIS Results/{filename}
              {images && " · LIS Plots/"}
            </small>
          </div>
        </fieldset>
        {notice && (
          <section className="lis-result" role={notice.error ? "alert" : "status"}>
            {notice.text}
            {!!notice.files?.length && (
              <details>
                <summary>
                  {l("Files", "文件")} · {notice.files.length}
                </summary>
                <ol>
                  {notice.files.map((path) => (
                    <li key={path} dir="auto">
                      {path}
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </section>
        )}
      </section>
      <footer>
        <span role="status">
          {progress ?? (pending ? l("Updating…", "更新中…") : l("Local files only", "仅保存本地文件"))}
        </span>
        <button className="secondary" onClick={stop}>
          {busy ? l("Cancel", "取消") : l("Close", "关闭")}
        </button>
        <button data-lis-export disabled={!ready} onClick={run}>
          {output !== "zip" && <FolderOpen size={14} />}
          {l("Export", "导出")}
          {output === "folder" ? "…" : ""}
        </button>
      </footer>
      {eligible && (
        <LisPlots
          {...rendering}
          workspace={workspace}
          session={session}
          sampleIds={table.sampleIds}
          zh={zh}
          api={api}
          onStatus={setStatus}
        />
      )}
    </dialog>
  );
}
