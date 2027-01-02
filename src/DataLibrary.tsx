import "./styles/studio-library.css";
import { askConfirmation } from "./ask-confirmation";
import { acquisitionList, emptyChoice, openAnalysis, tubeId } from "./acquisition-selection";
import {deviceMemory, ncfOpening, useSinglePreference} from "./ncf-opening";
import SpaceBrowser, { type SpaceSelection } from "./SpaceBrowser";
import { Autosaves, ResumeProgress } from "./LibraryProgress";
import { progressListing } from "./library-progress";
import {spaceKey,spaceId,accountChannel,preferences} from "./space-context.ts";
import { fileSize } from "./import-progress";
import { StudioMenu, type Command } from "./StudioCommands";
import { AuditLog } from "./AuditLog";
import LocalFolderButton from "./LocalBrowser";
import { SampleTransfer, type Transfer } from "./SampleTransfer";
import { useI18n } from "./i18n";
import { getLocale } from "./locale-store";
import { libraryLabel as l } from "./library-labels";
import { preparationStatus } from "./library-preparation";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  Activity,
  ArrowRight,
  Cloud,
  Database,
  FileSpreadsheet,
  FlaskConical,
  FileStack,
  FolderOpen,
  History,
  Info,
  LogOut,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Upload,
  ChevronRight,
  FileChartColumn,
  X,
  Plus,
  BookOpen,
  ExternalLink,
} from "lucide-react";
import {
  api,
  libraryListing,
  linkedSources,
  type Edit,
  type Tube,
  type Entry,
  type Revision,
  type Progress,
  type Library,
} from "./library";
import type { Workspace } from "./types";
import {SpaceImport,useImporting} from "./SpaceImport";

const fields = {
  project: "课题 / 实验名",
  date: "实验日期",
  subject: "样本 / 动物编号",
  tissue: "组织",
  group: "实验分组",
  panel: "抗体面板",
  batch: "批次",
  operator: "操作人",
  tags: "标签",
  status: "处理状态",
  custom: "自定义字段（键=值，每行一项）",
  notes: "实验条件与备注",
};
const units = ["B", "KB", "MB", "GB"];
function canCompute(r:Revision,lib:Library){
  const s=r.sources[0];
  return lib.server_compute&&r.sources.length===1&&s.server_well&&!!s.sha&&
    lib.files.some(f=>f.id===s.id&&f.digest===s.sha&&f.cached);
}
function openSavedAnalysis(r:Revision){
  const source=r.sources[0];
  const route=new URLSearchParams({ncf:source.id,sd:source.sample,sha:source.sha!,revision:r.id});
  window.open("/?"+route.toString(),"_blank","noopener");
}
function isNcf(file: Entry) {
  return file.path.toLowerCase().endsWith(".ncf");
}
function bytes(n: number) {
  const i = Math.max(0, Math.min(3, Math.floor(Math.log(n || 1) / Math.log(1024))));
  return (
    (n / 1024 ** i).toLocaleString(getLocale(), { maximumFractionDigits: i ? 1 : 0 }) + " " + units[i]
  );
}
const stamp = (t: number) => new Date(t * 1000).toLocaleString(getLocale(), { hour12: false });
const modified = (f: Entry) =>
  /^\d+$/.test(f.modified) ? Number(f.modified) * 1000 : Date.parse(f.modified) || 0;
const basename = (s: string) => s.split("/").at(-1) || s;
function directory(file: Entry) {
  const root = file.origin ? (getLocale() === "zh-CN" ? "我的空间" : "My space") : "NovoExpress";
  return [root, ...file.path.split("/").slice(0, -1)].join(" / ");
}
const find = (lib: Library, f: Entry, s = "file") =>
  lib.edits.find((x) => x.id === f.id && x.sample === s);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
function exportSheet(lib: Library, files: Entry[]) {
  const quote = (s: unknown) => {
    let v = String(s ?? "");
    if (/^[\s=+@-]/.test(v)) v = "'" + v;
    return '"' + v.replaceAll('"', '""') + '"';
  };
  const rows: unknown[][] = [
    [
      "source_path",
      "sha256",
      "version",
      "sample_id",
      "source_name",
      "events",
      "filtered_events_excluded",
      "source_dtype",
      "inventory_error",
      "channels",
      "labels",
      "acquired",
      "file_metadata_rev",
      "sample_metadata_rev",
      ...Object.keys(fields),
    ],
  ];
  for (const f of files) {
    const file = find(lib, f);
    for (const s of f.samples.length ? f.samples : [null]) {
      const tube = s && find(lib, f, s.id);
      const data = { ...file?.data, ...tube?.data };
      rows.push([
        f.path,
        f.digest,
        f.version,
        s?.id,
        s?.name,
        s?.events,
        s?.filtered,
        s?.dtype,
        s?.error,
        s?.channels?.join("|"),
        s?.labels?.join("|"),
        s?.time,
        file?.rev,
        tube?.rev,
        ...Object.keys(fields).map((k) => data[k]),
      ]);
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob(["\uFEFF" + rows.map((r) => r.map(quote).join(",")).join("\r\n")], {
      type: "text/csv;charset=utf-8",
    }),
  );
  a.download = "CytoGlint-metadata.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

function Metadata({
  lib,
  file,
  tube,
  close,
  refresh,
}: {
  lib: Library;
  file: Entry;
  tube?: Tube;
  close: () => void;
  refresh: () => Promise<void>;
}) {
  const sample = tube?.id ?? "file",
    prev = find(lib, file, sample);
  const [data, set] = useState(prev?.data ?? ({} as Record<string, string>)),
    [rev] = useState(prev?.rev || 0),
    [history, show] = useState<Edit[]>([]),
    [error, fail] = useState(""),
    [busy, lock] = useState(false);
  const path = "metadata/" + file.id + "/" + sample;
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    api(path)
      .then((r) => r.json())
      .then(show)
      .catch((e) => fail(message(e)));
  }, [path]);
  return (
    <dialog
      ref={dialog}
      className="ff-meta"
      aria-labelledby="ff-meta-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          lock(true);
          try {
            await api(path, { data, rev });
            await refresh();
            close();
          } catch (e) {
            fail(message(e));
          } finally {
            lock(false);
          }
        }}
      >
        <header className="ff-strip">
          <h2 id="ff-meta-title">{l(tube ? "样本元数据" : "实验文件元数据")}</h2>
          <button type="button" disabled={busy} aria-label={l("取消")} onClick={close}>
            <X />
          </button>
        </header>
        <p>
          {tube && <>{tubeId(tube)} · </>}
          {tube?.name || basename(file.path)} {tube ? l("· 空白项沿用文件记录，仅覆盖填写的字段") : ""}
        </p>
        <div className="ff-fields">
          {Object.entries(fields).map(([k, label]) => {
            const props = {
              value: data[k] || "",
              placeholder: tube ? find(lib, file)?.data[k] : "",
              onChange: (e: { target: { value: string } }) => {
                const next = { ...data };
                if (e.target.value) next[k] = e.target.value;
                else delete next[k];
                set(next);
              },
            };
            return (
              <label key={k}>
                {l(label)}
                {k === "status" ? (
                  <select {...props}>
                    <option value="">{l("未指定")}</option>
                    {["待分析", "分析中", "已复核", "已归档"].map((x) => (
                      <option key={x} value={x}>
                        {l(x)}
                      </option>
                    ))}
                  </select>
                ) : ["notes", "custom"].includes(k) ? (
                  <textarea {...props} maxLength={5000} />
                ) : (
                  <input {...props} type={k === "date" ? "date" : "text"} maxLength={300} />
                )}
              </label>
            );
          })}
        </div>
        {!!history.length && (
          <details>
            <summary>
              {l("历史记录")} · {history.length}
            </summary>
            {history.map((h) => (
              <p key={h.rev}>
                v{h.rev} · {stamp(h.stamp)} · {h.owner}{" "}
                <button type="button" onClick={() => set(h.data)}>
                  {l("载入此版本")}
                </button>
              </p>
            ))}
          </details>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={busy} onClick={close}>
            {l("取消")}
          </button>
          <button className="primary" disabled={busy}>
            {l("保存元数据")}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

type Props = {
  settings: React.ReactNode;
  openAccount?: () => void;
  instrument: () => void;
  comfortable?: boolean;
  traditionalIcons?: boolean;
  transfer: Transfer | null;
  loaded: Map<string, string>;
  workspace: Workspace | null;
  busy: boolean;
  error: string;
  back: () => void;
  add: (f: Entry, s: Tube) => void;
  restore: (r: Revision) => void;
  resume: (item: Progress, source?: Entry) => void;
  openLocal?:import("./local-file-session").OpenLocal;
  fileMenu: React.ReactNode;
  openFiles: () => void;
  local: () => void;
  folder?: () => void;
  demo: () => void;
  project: () => void;
  fromExperiment?: (source: import("./experiment-source").CopySource) => void;
};
function Acquisitions({
  shared,
  file,
  lib,
  busy,
  add,
  loaded,
  editing,
  hasSamples,
}: Pick<Props, "busy" | "add" | "loaded"> & {
  shared?: SpaceSelection;
  file: Entry;
  lib: Library;
  editing: (tube: Tube) => void;
  hasSamples: boolean;
}) {
  const zh = getLocale() === "zh-CN";
  const ncf = isNcf(file);
  const [local, setLocal] = useState(emptyChoice);
  const { choice, change } = shared ?? { choice: local, change: setLocal };
  const { needle } = choice;
  const select = (selected: string) => change({ ...choice, selected });
  const { tubes, start, visible, page, pages, offset } = useMemo(
    () => acquisitionList(file, lib, choice), [file,lib.edits,choice],
  );
  const single = useSinglePreference();
  const onDemand = useMemo(() => ncf && ncfOpening(file.samples,deviceMemory(),single).onDemand,
    [ncf,file.samples,single]);
  const search = useRef<HTMLInputElement>(null);
  const selectedRow = useRef<HTMLTableRowElement>(null);
  const open = () => {
    if (ncf && start && !busy) openAnalysis(file, start, lib.server_compute);
  };
  const [expanded, expand] = useState("");
  const edits = useMemo(() => {
    const bySample = new Map<string, Library["edits"][number]>();
    for (const edit of lib.edits)
      if (edit.id === file.id && !bySample.has(edit.sample)) bySample.set(edit.sample,edit);
    return bySample;
  }, [lib.edits,file.id]);
  const fileGroup = edits.get("file")?.data.group;
  const group = (s: Tube) => edits.get(s.id)?.data.group || fileGroup;
  const grouped = file.samples.some(group);
  const labels = {
    sample: zh ? "样本" : "Sample",
    events: zh ? "事件" : "Events",
    excluded: zh ? "已排除" : "Excluded",
    channels: zh ? "通道" : "Channels",
    type: zh ? "数据类型" : "Type",
    acquired: zh ? "采集时间" : "Acquired",
    open: zh ? "打开 NCF" : "Open NCF",
    raw: zh ? "单管原始事件" : "Raw sample",
    activate: zh ? "切换样本" : "Activate",
    actions: zh ? "操作" : "Actions",
  };
  const openNcfButton = ncf && (
    <button className={shared?.resume ? "open-source-ncf" : "primary open-source-ncf"} disabled={busy || !start} aria-label={labels.open}
      aria-description={start ? tubeId(start) : undefined}
      title={start ? (zh ? "起始记录" : "Start at") + " · " + tubeId(start)
        : (zh ? "没有可打开的记录" : "No available record")}
      onClick={open}>
      <ExternalLink />{labels.open}
      {start && <span className="ff-start-id">{tubeId(start)}</span>}
    </button>
  );
  return (
    <>
      <div className="ff-strip ff-tube-search">
        {shared && <h2 title={file.path}>{basename(file.path)}</h2>}
        <h3>
          {l("采集样本")}{" "}
          <span>
            {needle ? tubes.length + " / " : ""}
            {file.samples.length}
          </span>
        </h3>
        {!shared && openNcfButton}
        {file.samples.length > 1 && (
          <label className="ff-search">
            <Search />
            <input
              type="search"
              aria-label={l("查找管号或样本名")}
              value={needle}
              ref={search}
              onChange={e => change({ ...choice, page:undefined, needle:e.target.value })}
              onKeyDown={e => {
                if (!ncf || e.nativeEvent.isComposing || busy || !start) return;
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  selectedRow.current?.focus();
                } else if (e.key === "Enter" && !e.repeat && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  open();
                }
              }}
              aria-keyshortcuts={ncf ? "Control+Enter Meta+Enter" : undefined}
              title={ncf ? (zh ? "↓ 定位记录 · Ctrl/⌘ + Enter 打开" : "↓ Focus record · Ctrl/⌘ + Enter to open") : undefined}
              placeholder={shared && !zh ? "Sample, SD or marker" : l("查找样本、SD 编号或标记")}
            />
          </label>
        )}
        {shared && openNcfButton}
        {shared?.resume && (
          <button className="primary" disabled={shared.resume.disabled} onClick={shared.resume.run}>
            <History />{zh ? "继续分析" : "Resume analysis"}
          </button>
        )}
        {shared && (
          <button className="space-close" aria-label={zh ? "收起" : "Close"} title={zh ? "收起" : "Close"} onClick={shared.close}>
            <X />
          </button>
        )}
      </div>
      {ncf && (
        <p className="ff-info">
          {shared && <Info size={14} aria-hidden />}
          {onDemand ? (zh
            ? "先打开所选采集，其他孔按需读取。单管原始事件不含原门和补偿。"
            : "Open the selected acquisition first and load other wells on demand. Raw events omit saved gates and compensation.")
          : zh
            ? "打开 NCF 将导入所有可用样本。选行指定起始记录。原始事件不含原门和补偿。"
            : "Open NCF imports all available samples. Select the starting row. Raw events omit saved gates and compensation."}
        </p>
      )}
      {pages>1 && <div className="ff-acquisition-pager">
        <button type="button" disabled={page===0} onClick={()=>change({...choice,page:page-1})}>{zh?"上一页":"Previous"}</button>
        <span role="status">{offset+1}–{offset+visible.length} / {tubes.length}</span>
        <button type="button" disabled={page===pages-1} onClick={()=>change({...choice,page:page+1})}>{zh?"下一页":"Next"}</button>
      </div>}
      {!tubes.length ? (
        <p className="ff-empty">{l("没有匹配的采集样本")}</p>
      ) : (
        <div className="ff-table-scroll" key={page}>
          <table aria-label={l("采集样本")}>
            <thead>
              <tr>
                <th>ID</th>
                <th>{labels.sample}</th>
                {grouped && <th>{l("实验分组")}</th>}
                <th className="number">{labels.events}</th>
                <th className="number">{labels.excluded}</th>
                <th>{labels.channels}</th>
                <th>{labels.type}</th>
                <th>{labels.acquired}</th>
                <th>{labels.actions}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((s) => {
                const disabled = !!s.error || busy;
                const isLoaded = loaded.has(file.id + "/" + s.id);
                const show = s.id === expanded;
                const addLabel = isLoaded
                  ? labels.activate
                  : ncf
                    ? labels.raw
                    : hasSamples
                      ? l("加入分析")
                      : l("打开分析");
                return (
                  <Fragment key={s.id}>
                    <tr
                      className="ff-tube"
                      ref={ncf && s === start ? selectedRow : undefined}
                      aria-selected={ncf ? s === start : undefined}
                      tabIndex={ncf && !disabled ? 0 : undefined}
                      onClick={e => {
                        if (ncf && !disabled && !(e.target as HTMLElement).closest("button")) select(s.id);
                      }}
                      onKeyDown={e => {
                        if (e.target !== e.currentTarget || disabled || !ncf || e.nativeEvent.isComposing) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          if (e.repeat) return;
                          select(s.id);
                          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) openAnalysis(file, s, lib.server_compute);
                        } else if (e.key === "Escape" && search.current) {
                          e.preventDefault();
                          search.current.focus();
                        } else if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
                          e.preventDefault();
                          const rows = Array.from(e.currentTarget.parentElement!.querySelectorAll<HTMLTableRowElement>("tr.ff-tube[tabindex]"));
                          const index = rows.indexOf(e.currentTarget);
                          const next = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : index + (e.key === "ArrowDown" ? 1 : -1);
                          rows[next]?.focus();
                        }
                      }}
                      onDoubleClick={(e) => {
                        if (!disabled && !(e.target as HTMLElement).closest("button"))
                          ncf ? openAnalysis(file, s, lib.server_compute) : add(file, s);
                      }}
                    >
                      <td>{tubeId(s)}</td>
                      <td className="ff-sample-name">
                        <strong title={s.name}>{edits.get(s.id)?.displayName || s.name || basename(file.path)}</strong>
                      </td>
                      {grouped && (
                        <td data-label={l("实验分组")} className="ff-sample-group">
                          {group(s) || "—"}
                        </td>
                      )}
                      <td data-label={labels.events} className="number">
                        {s.events?.toLocaleString(getLocale()) ?? "—"}
                      </td>
                      <td data-label={labels.excluded} className="number">
                        {s.filtered?.toLocaleString(getLocale()) ?? "—"}
                      </td>
                      <td data-label={labels.channels}>
                        {s.channels?.length ? (
                          <button
                            type="button"
                            className="ff-channel-count"
                            aria-expanded={show}
                            title={l("通道与标记")}
                            aria-label={l("通道与标记") + " · " + tubeId(s) + " · " + s.channels.length}
                            onClick={() => expand(show ? "" : s.id)}
                          >
                            <ChevronRight />
                            {s.channels.length}
                          </button>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td data-label={labels.type}>{s.dtype || "—"}</td>
                      <td data-label={labels.acquired}>{s.time || "—"}</td>
                      <td>
                        <div className="ff-row-actions">
                          <button
                            type="button"
                            className={ncf ? "" : "primary"}
                            disabled={disabled}
                            title={ncf&&!isLoaded?(zh?"仅将这一管的原始事件加入工作区":"Add only this sample’s raw events to the workspace"):undefined}
                            onClick={() => add(file, s)}
                          >
                            {hasSamples && !isLoaded ? <Plus /> : <ArrowRight />}
                            {addLabel}
                          </button>
                          <button
                            type="button"
                            title={l("样本元数据")}
                            aria-label={l("元数据") + " · " + tubeId(s)}
                            onClick={() => editing(s)}
                          >
                            <SlidersHorizontal />
                          </button>
                        </div>
                      </td>
                    </tr>
                    {(s.error || show) && (
                      <tr className="ff-tube-detail">
                        <td colSpan={grouped ? 9 : 8}>
                          {s.error && <p role="alert">{l(s.error)}</p>}
                          {show && (
                            <div className="ff-channels">
                              {s.channels?.map((c, i) => (
                                <div key={i}>
                                  <strong>{c}</strong> {s.labels?.[i] !== c ? s.labels?.[i] : ""}
                                </div>
                              ))}
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export default function DataLibrary(p: Props) {
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
  const importing=useImporting();
  const [locations, setLocations] = useState<HTMLDivElement | null>(null);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const [audit, showAudit] = useState(false);
  const [narrow, setNarrow] = useState(() => matchMedia("(max-width: 680px)").matches);
  const [expanded, setExpanded] = useState(false);
  const [hidden, setHidden] = useState(() => preferences.getItem("ff.locations") === "hidden");
  const collapsed = narrow ? !expanded : hidden;
  const toggleSidebar = () => {
    if (narrow) setExpanded(!expanded);
    else {
      setHidden(!hidden);
      preferences.setItem("ff.locations", hidden ? "visible" : "hidden");
    }
  };
  useLayoutEffect(() => {
    const screen = matchMedia("(max-width: 680px)");
    const resize = () => { setNarrow(screen.matches); setExpanded(false); };
    screen.addEventListener("change", resize);
    return () => screen.removeEventListener("change", resize);
  }, []);
  const [lib, setLib] = useState<Library>(),
    [section, select] = useState(spaceId&&!new URLSearchParams(location.search).has("folder")?"空间":"实验文件"),
    [filter, search] = useState(""),
    [folder, setFolder] = useState(() => new URLSearchParams(location.search).get("folder") || ""),
    [type, choose] = useState("全部"),
    [active, focus] = useState(() => sessionStorage.getItem(spaceKey("ff-file")) || ""),
    [showMeta, edit] = useState<{ file: Entry; tube?: Tube }>(),
    [error, fail] = useState(""),
    [auth, connect] = useState("");
  useLayoutEffect(() => {
    const open = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "o" || event.defaultPrevented ||
          event.altKey || event.shiftKey || event.isComposing ||
          (event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable=true]")) ||
          document.querySelector("dialog[open],[role=menu]") || showMeta) return;
      event.preventDefault();
      if (!event.repeat && !p.busy) p.openFiles();
    };
    window.addEventListener("keydown", open);
    return () => window.removeEventListener("keydown", open);
  }, [p.busy, p.openFiles, showMeta]);
  const listing = useRef(0);
  const refresh = async () => {
    // A slow background poll must not overwrite the result of a retry.
    const id = ++listing.current;
    const next = await libraryListing();
    if (id === listing.current) setLib(next);
  };
  const act = async (fn: () => Promise<void>) => {
    fail("");
    try {
      await fn();
    } catch (e) {
      fail(message(e));
    }
  };
  const signOutRevision = useRef(0);
  useLayoutEffect(() => {
    signOutRevision.current++;
  }, [p.workspace, p.busy, lib?.owner, importing]);
  const signingOut = useRef(false);
  const signOut = async (owner: HTMLButtonElement) => {
    if (signingOut.current || p.busy || importing) return;
    const revision = signOutRevision.current;
    if (p.workspace?.samples.length && !(await askConfirmation(
      l("退出会清空未保存的分析，继续吗？"),
      {title: l("退出登录"), action: l("退出登录"), zh, danger: true, owner},
    ))) return;
    if (revision !== signOutRevision.current || !owner.isConnected || signingOut.current) return;
    signingOut.current = true;
    try {
      await act(async () => {
        await api("logout", {});
        accountChannel?.postMessage(null);
        location.replace("/login");
      });
    } finally {
      signingOut.current = false;
    }
  };
  // Stop following this tab’s preparation without cancelling the shared server job.
  const [stopped, setStopped] = useState(new Set<string>());
  const loading = lib?.scan.running || lib?.files.some((f) => f.job?.state === "loading" && !stopped.has(f.id)) || !!auth;
  useEffect(() => {
    const update = () => void act(refresh);
    update();
    const t = setInterval(update, loading ? 1800 : 20000);
    window.addEventListener("cytoglint-progress", update);
    window.addEventListener("cytoglint-profile", update);
    window.addEventListener("cytoglint-space", update);
    window.addEventListener("focus", update);
    return () => {
      clearInterval(t);
      window.removeEventListener("cytoglint-progress", update);
      window.removeEventListener("cytoglint-profile", update);
      window.removeEventListener("cytoglint-space", update);
      window.removeEventListener("focus", update);
    };
  }, [!!loading]);
  const progress = useMemo(() => progressListing(lib), [lib]);
  const accountName = lib?.displayName || lib?.owner || "";
  const resume = (item: Progress) => p.resume(item, progress.first(item));
  useEffect(() => {
    if (lib && !lib.connecting) connect("");
  }, [lib?.connecting, lib?.connected]);
  const folders = new Map(lib?.files.map((f) => [f.folder, directory(f)]));
  const openFolder = (value: string) => {
    setFolder(value);
    history.replaceState(null, "", value && value !== "legacy" ? "?folder=" + value : location.pathname);
  };
  const files =
    lib?.files
      .filter((f) => {
        const archived = find(lib, f)?.data.status === "已归档" || !f.online;
        return (
          (!folder || (folder === "legacy" ? !f.origin : folder === f.folder)) &&
          archived === (section === "归档与旧版") &&
          (type === "全部" || f.path.toUpperCase().endsWith("." + type)) &&
          (!filter ||
            [
              f.path,
              ...f.samples.flatMap((s) => [
                s.name,
                tubeId(s),
                ...(s.channels || []),
                ...(s.labels || []),
              ]),
              ...lib.edits
                .filter((m) => m.id === f.id)
                .flatMap((m) => [m.displayName, ...Object.values(m.data), l(m.data.status || "待分析")]),
            ]
              .join(" ")
              .toLowerCase()
              .includes(filter.toLowerCase()))
        );
      })
      .sort((a, b) => modified(b) - modified(a)) ?? [];
  const current = files.find((f) => f.id === active) ?? files[0];
  const paused = current?.job?.state === "loading" && stopped.has(current.id);
  const fromFile = useRef<HTMLInputElement>(null);
  const selectedFile = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    selectedFile.current?.scrollIntoView({ block: "nearest" });
  }, [current?.id, section]);
  const meta = lib && current && find(lib, current);
  const samples = p.workspace?.samples.length ?? 0;
  const emptyLibrary = section === "实验文件" && !!lib && !lib.files.length &&
    !lib.space && !folder && !filter && type === "全部" && !lib.scan.running && !error;
  const chooseSection = (x: string) => {
    select(x);
    search("");
    choose("全部");
    setExpanded(false);
    if (x !== section || x === "实验文件") openFolder("");
  };
  const sidebarLabel = collapsed ? (zh ? "展开侧边栏" : "Show sidebar") : (zh ? "收起侧边栏" : "Hide sidebar");
  const deviceActions = (busy: boolean) => <>
    <h2>{zh ? "本机" : "This device"}</h2>
    <button disabled={busy} onClick={p.local}><Monitor />{zh ? "打开 FCS" : "Open FCS"}</button>
    <LocalFolderButton lib={lib} busy={busy} open={p.openLocal} />
    <button disabled={busy} onClick={p.project}><FileChartColumn />{zh ? "打开项目" : "Open project"}</button>
  </>;
  const dataCommands: Command[] = [];
  if (p.fromExperiment) dataCommands.push({
    title: zh ? "从实验新建…" : "New from experiment…", icon: <FileStack size={14}/>,
    hint: zh ? "从本地项目 JSON 新建，不带事件" : "Use a local project JSON without its events",
    disabled: p.busy, run: () => fromFile.current?.click(),
  });
  if (section === "实验文件" || section === "归档与旧版") dataCommands.push({
    title: l("导出元数据"), icon: <FileSpreadsheet size={14}/>,
    disabled: !files.length, run: () => lib && exportSheet(lib, files),
  });
  if (lib?.connected) dataCommands.push({
    title: lib.scan.running ? l("同步中…") : l("同步目录"), icon: <RefreshCw size={14}/>,
    hint: zh ? "只同步 NovoExpress 目录" : "Sync NovoExpress folder only",
    disabled: lib.scan.running, run: () => void act(async () => {
      await api("sync", {});
      await refresh();
      setTimeout(() => void act(refresh), 900);
    }),
  });
  else if (lib && (!lib.space || lib.space.legacy)) dataCommands.push({
    title: zh ? "连接 NovoExpress 目录…" : "Connect NovoExpress folder…", icon: <Cloud size={14}/>,
    run: () => { chooseSection("实验文件"); openFolder("legacy"); },
  });
  return (
    <main className="ff-library" data-icons={p.traditionalIcons?"traditional":"standard"} data-density={p.comfortable ? "comfortable" : "compact"}>
      <header className="library-header">
        {p.settings}
        <nav className="studio-menus" aria-label={zh ? "菜单栏" : "Menu bar"}>
          {p.fileMenu}
          <StudioMenu name={zh ? "视图" : "View"} items={[
            {title: zh ? "侧边栏" : "Sidebar", checked: !collapsed, run: toggleSidebar},
            {title: zh ? "刷新实验库" : "Refresh library", icon: <RefreshCw size={14}/>, run: () => void act(refresh)},
          ]}/>
          {!!dataCommands.length && <StudioMenu name={zh ? "数据" : "Data"} items={dataCommands}/>}
          <StudioMenu name={zh ? "工具" : "Tools"} items={[
            ...(p.openAccount ? [{ title:zh?"个人账号…":"My account…", run:p.openAccount }] : []),
            ...(spaceId === "owner" ? [{
              title: zh ? "网站管理…" : "Site administration…",
              run: () => window.open(zh ? "/admin?lang=zh" : "/admin?lang=en", "_blank", "noopener"),
            }] : []),
            {title: zh ? "仪器质控…" : "Instrument QC…", icon: <Activity size={14}/>, disabled: p.busy, run: p.instrument},
            {title: zh ? "审计轨迹…" : "Audit trails…", icon: <History size={14}/>, disabled: p.busy, run: () => showAudit(true)},
            null,
            {title: t("app.demo"), icon: <BookOpen size={14}/>, disabled: p.busy, run: p.demo},
          ]}/>
        </nav>
        {p.fromExperiment && <input ref={fromFile} type="file" accept=".json" hidden onChange={e=>{
          const file=e.currentTarget.files?.[0];
          e.currentTarget.value="";
          if(file)p.fromExperiment?.({kind:"file",file});
        }}/>}
      </header>
      {audit && <AuditLog source="system" close={() => showAudit(false)}/>}
      <div className="library-body" data-collapsed={collapsed}
        onKeyDown={e => {
          if (e.key === "Escape" && expanded && !e.defaultPrevented && !document.querySelector("dialog[open]")) {
            setExpanded(false);
            sidebarToggle.current?.focus();
          }
        }}
        onClick={e => {
          if (!expanded || !(e.target instanceof Element)) return;
          if (e.target.closest("#file-locations button")) {
            setExpanded(false);
            sidebarToggle.current?.focus();
          } else if (e.target.closest(".ff-main")) setExpanded(false);
        }}>
        <aside className="library-sidebar" aria-label={l("实验库")}>
          <div className="sidebar-scroll">
            <div className="sidebar-heading">
              <button ref={sidebarToggle} aria-label={sidebarLabel} title={sidebarLabel} aria-expanded={!collapsed}
                aria-controls="file-locations" onClick={toggleSidebar}>
                {collapsed ? <PanelLeftOpen/> : <PanelLeftClose/>}
              </button>
            </div>
            <nav aria-label={l("数据管理")}>
              {([["空间", FolderOpen], ["实验文件", Database], ["分析版本", History], ["归档与旧版", Archive]] as const).map(([x, Icon]) => {
                if (x === "空间" && !spaceId) return null;
                const title = x === "空间" ? (zh ? "文件" : "Files") : l(x);
                return <button key={x} aria-current={section === x ? "page" : undefined} aria-label={title} title={title}
                  onClick={() => chooseSection(x)}><Icon/><span>{title}</span></button>;
              })}
              <button className="library-workspace" aria-label={l("分析工作区")} title={l("分析工作区")} disabled={p.busy} onClick={p.back}>
                <FlaskConical/><span>{l("分析工作区")}</span>{!!samples && <small>{samples}</small>}
              </button>
            </nav>
            <div id="file-locations" ref={setLocations} hidden={collapsed}>
              {section !== "空间" && deviceActions(p.busy)}
            </div>
          </div>
          {!collapsed && section === "实验文件" && lib?.connected && (
            <div className="ff-sync" title={l("每 10 分钟检查一次")}>
              <span>NovoExpress · {l("只读")}</span>
              <span>{lib.scan.time ? l("上次同步 ") + stamp(lib.scan.time) : l("等待同步")}</span>
            </div>
          )}
          {!collapsed && lib?.space && (
            <div className="space-meter">
              <span>{fileSize(lib.space.used)} / {fileSize(lib.space.quota)}</span>
              <progress aria-label={zh ? "已用空间" : "Storage used"} value={lib.space.used} max={lib.space.quota}/>
            </div>
          )}
          <div className="ff-owner">
            {lib?.owner && (p.openAccount ?
              <button type="button" className="owner-profile" onClick={p.openAccount} aria-haspopup="dialog"
                aria-label={(zh?"个人账号":"My account")+" · "+accountName} title={accountName+" · @"+lib.owner}>
                <span className="owner-avatar" aria-hidden="true">{Array.from(accountName.trim())[0]?.toUpperCase()}</span>
                <span className="owner-name">{accountName}</span>
              </button> : <span className="owner-name" title={lib.owner}>{lib.owner}</span>)}
            <button aria-label={l("退出登录")} title={importing?(zh?"请先完成或取消导入":"Finish or cancel the import first"):l("退出登录")} disabled={p.busy||importing}
              onClick={event => void signOut(event.currentTarget)}><LogOut/></button>
          </div>
        </aside>
      <section className="ff-main" aria-label={section==="空间"?(zh?"文件":"Files"):l(section)}>
        {!lib && !error && (
          <p className="ff-info" role="status">
            {zh ? "正在读取实验库…" : "Loading library…"}
          </p>
        )}
        {(error || p.error) && <p role="alert">{error || p.error}</p>}
        {section!=="空间" && <SpaceImport zh={zh}/>}
        {p.transfer ? (
          <SampleTransfer job={p.transfer} />
        ) : (
          p.busy && (
            <p className="ff-info" role="status">
              {l("正在准备分析工作区…")}
            </p>
          )
        )}
        {section==="空间" ? (lib?.space&&<SpaceBrowser space={lib.space} lib={lib} zh={zh} busy={p.busy} refresh={refresh} onLegacy={()=>{chooseSection("实验文件");openFolder("legacy")}}
          locations={locations} deviceActions={deviceActions} progress={progress.byFile} resume={resume}
          details={(file,shared)=><Acquisitions shared={shared} file={file} lib={lib} busy={p.busy} loaded={p.loaded} add={p.add} hasSamples={!!samples} editing={tube=>edit({file,tube})}/>}/>) : section === "分析版本" ? (
          <div className="ff-versions">
            <Autosaves items={progress.all} busy={p.busy} resume={resume} refresh={refresh} fail={fail}/>
            <div className="ff-strip">
              <h2>
                {l(section)} <span>{lib?.saved.length}</span>
              </h2>
            </div>
            {lib?.saved.length ? (
              lib.saved.map((r) => (
                <article key={r.id}>
                  <div>
                    <h3>{r.name}</h3>
                    <p>
                      {stamp(r.stamp)} · {bytes(r.size)} · {r.sources.length} {l("个关联样本")}
                    </p>
                    <details>
                      <summary>{l("查看来源与校验值")}</summary>
                      <code>{r.sha}</code>
                      {r.sources.map((s, i) => (
                        <p key={i}>
                          {s.path} · {s.name} · {s.sample}
                          <br />
                          {l("文件元数据")} v{s.metadata?.file || 0} · {l("样本元数据")} v
                          {s.metadata?.[s.sample] || 0}
                          <br />
                          {s.sha}
                        </p>
                      ))}
                    </details>
                  </div>
                  {p.fromExperiment&&r.sources.every(s=>s.sample==="fcs")&&
                    <button type="button" className="new-from-version" disabled={p.busy} aria-haspopup="dialog"
                      onClick={()=>p.fromExperiment?.({kind:"version",revision:r})}>
                      <FileStack/>{zh?"从此版本新建…":"New from version…"}
                    </button>}
                  {canCompute(r,lib)&&<button className="primary" disabled={p.busy}
                    onClick={()=>openSavedAnalysis(r)}>
                    {getLocale()==="zh-CN"?"在服务器恢复":"Open on server"} <ExternalLink/>
                  </button>}
                  <button
                    disabled={p.busy}
                    onClick={() => p.restore({ ...r, sources: linkedSources(r, lib) })}
                  >
                    {canCompute(r,lib)?(getLocale()==="zh-CN"?"下载到浏览器恢复":"Restore in browser"):l("恢复版本")} <ArrowRight />
                  </button>
                </article>
              ))
            ) : (
              <div className="ff-empty">{l("在分析工作区点击「保存版本」，即可在此恢复。")}</div>
            )}
          </div>
        ) : (
          <>
            {section === "实验文件" && lib && (!lib.files.length || folder==="legacy" || auth ||
              current?.job?.code === "auth_expired") && !lib.connected && (!lib.space || lib.space.legacy) ? (
              <div className="ff-connect">
                <Cloud size={20} />
                <div>
                  <h3>{l("连接你的流式数据")}</h3>
                  <p>
                    {l(
                      "授权后自动列出 NovoExpress 目录下的 NCF 和 FCS 文件。只读取原文件，元数据与分析版本单独保存。",
                    )}
                  </p>
                </div>
                {auth ? (
                  <a href={auth} target="_blank" rel="noreferrer">
                    {l("前往 Nextcloud 确认授权")} <ExternalLink size={14} />
                  </a>
                ) : (
                  <button
                    className="primary"
                    onClick={() =>
                      void act(async () => {
                        const r = await api("connect", {});
                        const { url } = await r.json();
                        connect(url);
                        void act(refresh);
                        window.open(url, "_blank", "noopener,noreferrer");
                      })
                    }
                  >
                    {zh ? "连接 NovoExpress 目录" : "Connect NovoExpress folder"}
                  </button>
                )}
              </div>
            ) : null}
            {section === "实验文件" && lib?.scan.message && (lib.connected || lib.scan.message !== "请先连接 Nextcloud") && (
              <p role="alert">{l(lib.scan.message)}</p>
            )}
            <div className="ff-columns" data-empty={emptyLibrary || undefined}>
              <aside className="ff-files">
                <div className="ff-strip">
                  <h2>
                    {section === "实验文件" ? (zh ? "实验文件" : "Experiment files") : l(section)}{" "}
                    <span>{files.length}</span>
                  </h2>
                </div>
                <div className="ff-filter">
                  <label className="ff-search">
                    <Search />
                    <input
                      value={filter}
                      onChange={(e) => search(e.target.value)}
                      type="search"
                      aria-label={l("搜索实验、样本、通道或标签")}
                      placeholder={
                        zh ? l("搜索实验、样本、通道或标签") : "Find file, sample, channel or tag"
                      }
                    />
                  </label>
                  <select
                    aria-label={l("实验目录")}
                    value={folder}
                    title={folders.get(folder) || l("全部目录")}
                    onChange={(e) => openFolder(e.target.value)}
                  >
                    <option value="">{l("全部目录")}</option>
                    {lib?.space?.legacy && <option value="legacy">NovoExpress</option>}
                    {folder && folder!=="legacy" && !folders.has(folder) && <option value={folder}>{l("指定目录")}</option>}
                    {[...folders].map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={l("文件类型")}
                    value={type}
                    onChange={(e) => choose(e.target.value)}
                  >
                    <option value="全部">{l("全部")}</option>
                    <option>NCF</option>
                    <option>FCS</option>
                  </select>
                </div>
                <div className="ff-list">
                  {lib &&
                    files.map((f) => {
                      const draft = progress.byFile.get(f);
                      return <Fragment key={f.id}>
                      <button
                        ref={current === f ? selectedFile : null}
                        title={f.path}
                        aria-current={current === f}
                        onClick={() => {
                          focus(f.id);
                          sessionStorage.setItem(spaceKey("ff-file"), f.id);
                        }}
                      >
                        <FileChartColumn />
                        <strong>{basename(f.path)}</strong>
                        <span>{directory(f)}</span>
                        <small>
                          {bytes(f.size)} · {f.job?.state === "error" ? (zh ? "读取失败" : "Read failed") :
                            f.job?.state === "loading" ? l("准备样本") : f.cached && f.samples.length ? l("服务器已缓存") : l("按需读取")} ·{" "}
                          {l(find(lib, f)?.data.status || "待分析")}
                        </small>
                      </button>
                      {draft && <ResumeProgress item={draft} busy={p.busy} resume={resume}/>}
                      </Fragment>;
                    })}
                </div>
              </aside>
              {current && lib ? (
                <article className="ff-detail" key={current.id + ":" + current.digest}>
                  <div className="ff-strip">
                    <h2 title={current.path}>{basename(current.path)}</h2>
                    <button onClick={() => edit({ file: current })}>
                      <SlidersHorizontal />
                      {l("编辑实验元数据")}
                    </button>
                  </div>
                  <div className="ff-source-info">
                    <span>{directory(current)}</span>
                    <span>{bytes(current.size)}</span>
                    <span>
                      {current.modified.match(/^\d+$/)
                        ? stamp(Number(current.modified))
                        : current.modified}
                    </span>
                    {current.digest && (
                      <details>
                        <summary>{l("源文件 SHA-256")}</summary>
                        <code>{current.digest}</code>
                      </details>
                    )}
                  </div>
                  {meta && Object.keys(meta.data).length > 0 && (
                    <details className="ff-metadata-summary">
                      <summary>
                        {l("文件元数据")} · v{meta.rev}
                      </summary>
                      <dl>
                        {Object.entries(meta.data).map(([k, v]) => (
                          <div key={k}>
                            <dt>{l(fields[k as keyof typeof fields])}</dt>
                            <dd>{k === "status" ? l(v) : v}</dd>
                          </div>
                        ))}
                      </dl>
                    </details>
                  )}
                  {!current.cached || !current.samples.length || current.job?.state === "error" || current.job?.state === "loading" ? (
                    <div className="ff-load">
                      {current.job?.state === "loading" && !paused ? (
                        <>
                          <progress max={current.size || 1} value={current.job.bytes || undefined} />
                          <p role="status">
                            {preparationStatus(current,zh)}
                            {!!current.job.bytes && <> · {bytes(current.job.bytes)} / {bytes(current.size)}</>}
                          </p>
                          <button onClick={() => setStopped(old => new Set(old).add(current.id))}>
                            {zh ? "停止等待" : "Stop waiting"}
                          </button>
                        </>
                      ) : (
                        <>
                          <p role={current.job?.state === "error" ? "alert" : undefined}>
                            {paused ? (zh ? "已停止等待，服务器可能仍在准备文件。" : "Stopped waiting. The server may still prepare the file.") :
                              preparationStatus(current,zh) || l("首次打开时，服务器会缓存源文件并读取样本列表。")}
                          </p>
                          <button
                            className="primary"
                            disabled={!current.online}
                            onClick={() =>
                              void act(async () => {
                                if (paused) setStopped(old => {
                                  const next = new Set(old);
                                  next.delete(current.id);
                                  return next;
                                });
                                await api("prepare/" + current.id, {});
                                await refresh();
                              })
                            }
                          >
                            {l("读取样本列表")} <ArrowRight />
                          </button>
                        </>
                      )}
                    </div>
                  ) : (
                    <Acquisitions
                      file={current}
                      lib={lib}
                      busy={p.busy}
                      loaded={p.loaded}
                      add={p.add}
                      hasSamples={!!samples}
                      editing={(tube) => edit({ file: current, tube })}
                    />
                  )}
                </article>
              ) : emptyLibrary ? (
                <section className="library-start">
                  <h2>{zh ? "开始分析" : "Start an analysis"}</h2>
                  <button disabled={p.busy} onClick={p.openFiles}>
                    <Upload />{zh ? "打开本机文件" : "Open local files"}<small>FCS / JSON · Ctrl/⌘ + O</small>
                  </button>
                  {p.folder && <button disabled={p.busy} onClick={p.folder}>
                    <FolderOpen />{zh ? "批量导入" : "Batch import"}<small>{zh ? "按文件夹或标本" : "By folder or specimen"}</small>
                  </button>}
                  {samples ? (
                    <button disabled={p.busy} onClick={p.back}>
                      <FlaskConical />{zh ? "继续分析" : "Resume analysis"}<small>{samples} {zh ? "个样本" : samples === 1 ? "sample" : "samples"}</small>
                    </button>
                  ) : (
                    <button disabled={p.busy} onClick={p.demo}>
                      <FileStack />{zh ? "试用示例数据" : "Explore demo data"}<small>{zh ? "合成样本" : "Synthetic samples"}</small>
                    </button>
                  )}
                </section>
              ) : lib?.connected || lib?.space ? (
                <div className="ff-empty">{l("没有匹配的文件")}</div>
              ) : null}
            </div>
          </>
        )}
        {showMeta && lib && (
          <Metadata lib={lib} {...showMeta} close={() => edit(undefined)} refresh={refresh} />
        )}
      </section>
      </div>
    </main>
  );
}
