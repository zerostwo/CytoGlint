import { InstrumentDataFile } from "./InstrumentDataFile";
import { useLayoutEffect, useRef, useState } from "react";
import { ExternalLink, FolderOpen, Unlink } from "lucide-react";
import { targetUrl, usable } from "./file-explorer-model";
import { inspectFcs } from "./import-fcs";
import { matchesDataName, runKey, type InstrumentReport } from "./instrument-qc";
import { api, hosted, type Library } from "./library";
import { localMatches, sendLocal } from "./local-file-session";
import type { InstrumentLink, useQcReports } from "./useQcReports";

type History = ReturnType<typeof useQcReports>;
type Label = (en: string, cn: string) => string;
type LinkChoice = Extract<InstrumentLink, { kind: "ncf" }>;
type Preview =
  | { kind: "fcs"; file: File; version?: string; events?: number }
  | { kind: "ncf"; file: File; choices: LinkChoice[] };

function linkName(link: InstrumentLink) {
  return link.kind === "fcs" ? link.file.name : [link.name, "SD " + link.sd, link.tube].filter(Boolean).join(" · ");
}

export function useInstrumentData(
  current: InstrumentReport | undefined,
  history: History,
  locked: boolean,
  l: Label,
  fail: (text: string) => void,
  reset: () => void,
) {
  const input = useRef<HTMLInputElement>(null);
  const task = useRef<AbortController | undefined>(undefined);
  const [progress, showProgress] = useState("");
  const [inspectOnly, showFile] = useState(false);
  const [preview, propose] = useState<Preview>();
  const link = current && history.instrumentLinks.get(current.readings);
  const blocked = !!progress || !!preview;

  function stop() {
    task.current?.abort();
    task.current = undefined;
  }
  useLayoutEffect(() => {
    showFile(false);
    propose(undefined);
    showProgress("");
    return stop;
  }, [current]);
  function cancel() {
    stop();
    showFile(false);
    propose(undefined);
    showProgress("");
    reset();
  }

  // An FCS stays local. Only an explicitly chosen NCF triggers a library
  // listing. Compare its entire contents locally before offering any SD.
  async function inspect(file: File) {
    if (!current || locked || task.current) return;
    reset();
    if (!matchesDataName(current.dataFile, file.name)) {
      fail(current.dataFile
        ? l("Choose the reported file", "请选择报告所列文件") + " · " + current.dataFile
        : l("Choose an FCS or NCF file.", "请选择 FCS 或 NCF 文件。"));
      return;
    }
    const controller = task.current = new AbortController();
    const { signal } = controller;
    const fcs = /\.fcs$/i.test(file.name);
    showProgress(l("Checking file…", "正在核对文件…"));
    try {
      if (fcs) {
        const { entries } = await inspectFcs([file], false, signal);
        signal.throwIfAborted();
        const entry = entries[0];
        if (!entry || entry.issue) throw Error();
        propose({ kind: "fcs", file, version: entry.version, events: entry.events });
      } else {
        const library: Library = await (await api("library", undefined, signal)).json();
        signal.throwIfAborted();
        const matches = await localMatches(file, library, signal, (done, total) => {
          if (!signal.aborted) showProgress(l("Checking file", "核对文件") + " · " + Math.floor(100 * done / total) + "%");
        });
        signal.throwIfAborted();
        const choices = matches.flatMap((source) => source.samples
          .filter((tube) => usable(source, tube) && /^\d{1,12}$/.test(tube.id))
          .map((tube): LinkChoice => ({
            kind: "ncf", name: file.name, sd: tube.id, tube: tube.name, path: source.path,
            url: targetUrl({ file: source, tube }, library),
          })));
        if (choices.length) propose({ kind: "ncf", file, choices });
        else fail(l("No matching NCF. Load this version in Library first.", "没有匹配的 NCF，请先在实验库中读取同一版本。"));
      }
    } catch {
      if (!signal.aborted) fail(fcs
        ? l("Cannot read this FCS header.", "无法读取此 FCS 文件头。")
        : l("Cannot verify this NCF. Check the file and Library.", "无法核对此 NCF，请检查文件和实验库。"));
    } finally {
      if (task.current === controller) {
        task.current = undefined;
        showProgress("");
      }
    }
  }

  async function open(target: InstrumentLink) {
    if (!current || locked || task.current) return;
    reset();
    const controller = task.current = new AbortController();
    const { signal } = controller;
    showProgress(l("Opening in new tab…", "正在新标签页打开…"));
    try {
      if (target.kind === "fcs") {
        // sendLocal acknowledges receipt only. The new tab owns import and
        // validation, never the active analysis or the report itself.
        await sendLocal(Promise.resolve(target.file), signal);
      } else {
        // Only targetUrl from a verified library match can produce this URL.
        // The new tab rechecks authorization, the digest and the selected SD.
        const tab = window.open(target.url, "_blank");
        if (!tab) throw Error("popup");
        tab.opener = null;
      }
      if (!signal.aborted) {
        history.linkInstrument(current, target);
        propose(undefined);
      }
    } catch (error) {
      if (!signal.aborted) fail(error instanceof Error && error.message === "popup"
        ? l("Allow pop-ups for this site and try again.", "请允许本站弹出窗口后重试。")
        : l("Cannot open the file. Check the new tab or choose the file again.", "无法打开文件，请检查新标签页或重选文件。"));
    } finally {
      if (task.current === controller) {
        task.current = undefined;
        showProgress("");
      }
    }
  }

  function choose() {
    reset();
    input.current?.click();
  }
  return {
    blocked, cancel,
    tools: hosted && current && <>
      <input key={runKey(current)} hidden type="file" className="iq-data-input" ref={input} accept=".fcs,.ncf"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) void inspect(file);
        }} />
      <button className="iq-data-open" disabled={locked || blocked}
        title={link ? linkName(link) : current.dataFile || "FCS / NCF"}
        onClick={() => link ? void open(link) : choose()}>
        <FolderOpen size={13} />{l("Open data file", "打开数据文件")}
      </button>
    </>,
    association: hosted && current && link && <nav className="qr-open">
      <span className="iq-data-linked" title={link.kind === "ncf" ? link.path : link.file.name}>
        {l("Linked for this session", "本次会话关联")} · {linkName(link)}
      </span>
      <i />
      <button className="iq-data-replace" disabled={locked || blocked} onClick={choose}>
        <FolderOpen size={13} />{l("Replace…", "更换…")}
      </button>
      <button className="iq-data-unlink" disabled={locked || blocked} onClick={() => {
        reset();
        history.linkInstrument(current, undefined);
      }}>
        <Unlink size={13} />{l("Unlink", "解除关联")}
      </button>
    </nav>,
    panel: blocked && <section className="iq-data-panel">
      {progress ? <strong role="status">{progress}</strong> : preview && <>
        <strong>{preview.file.name}</strong>
        {preview.kind === "fcs" ? <>
          <span>FCS {preview.version}{preview.events != null &&
            " · " + preview.events.toLocaleString() + l(" events", " 个事件")}</span>
          <span>{l("Check the file for this report. Preview opens in a new tab.", "请核对报告与文件。将在新标签页预览。")}</span>
          <button data-iq-inspect="" onClick={() => showFile(true)}>
            <FolderOpen size={13} />{l("Read-only preview", "只读预览")}
          </button>
          {inspectOnly && current && <InstrumentDataFile report={current} selected={preview.file} l={l} close={() => showFile(false)} />}
          <button className="qr-primary iq-data-confirm" onClick={() => void open({ kind: "fcs", file: preview.file })}>
            <ExternalLink size={13} />{l("Link and open", "关联并打开")}
          </button>
        </> : <>
          <span>{l("Matching library files. Select a sample to link and open in a new tab.", "以下实验库文件内容一致。请选择样本关联并在新标签页打开。")}</span>
          {preview.choices.map((choice) =>
            <button className="iq-data-tube" key={choice.url} data-sd={choice.sd}
              onClick={() => void open(choice)}>
              <ExternalLink size={13} />{[choice.path, "SD " + choice.sd, choice.tube].filter(Boolean).join(" · ")}
            </button>)}
        </>}
      </>}
      <button className="iq-data-cancel" onClick={cancel}>{l("Cancel", "取消")}</button>
    </section>,
  };
}
