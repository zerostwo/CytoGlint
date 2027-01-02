import { createPortal } from "react-dom";
import { ResumeProgress } from "./LibraryProgress";
import { askConfirmation } from "./ask-confirmation";
import { acquisitionList, emptyChoice, openAnalysis, type AcquisitionChoice } from "./acquisition-selection";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  Cloud,
  HardDrive,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  Upload,
  ChevronRight,
  FileChartColumn,
  Search,
  Trash2,
  RefreshCw,
  CloudDownload,
  Link2,
  Unlink,
  Database,
} from "lucide-react";
import {
  api,
  type Drive,
  type Entry,
  type Library,
  type Progress,
  type Space,
} from "./library";
import { importStatus, fileSize as size, type ImportStatus } from "./import-progress";
import { importWindow } from "./ImportWindow";
import { SpaceImport, runSpaceImport, useImporting, type ImportJob } from "./SpaceImport";
import { deviceMemory, ncfOpening, useSinglePreference } from "./ncf-opening";
import { finishTransfer, openSavedCopy, uploadToSpace } from "./space-transfer";
import "./styles/SpaceBrowser.css";

const drives = {
  google: "Google Drive",
  onedrive: "OneDrive",
  nextcloud: "Nextcloud",
};
type Remote = { ticket: string; name: string; folder: boolean; size: number; savedId?: string };
type SortKey = "name"|"count"|"events"|"size";
type Row = { name:string; folder:boolean; file?:Entry; remote?:Remote;
  stats?: { count:number; events:number; onDemand:boolean } };
const byName = new Intl.Collator(undefined, {numeric:true});
function fileRow(file:Entry, single:boolean):Row {
  const records = file.samples.filter(sample => !sample.error);
  const events = records.reduce((sum, row)=>sum+row.events,0);
  return { name:leaf(file.path), folder:false, file, stats:{
    count:records.length, events, onDemand:ncfOpening(records,deviceMemory(),single).onDemand,
  }};
}
function numberFor(row:Row,key:Exclude<SortKey,"name">) {
  return key==="size" ? (row.file?.size ?? row.remote?.size ?? 0) : row.stats?.[key] ?? 0;
}
const leaf = (path: string) => path.split("/").at(-1)!;
const parent = (path: string) => path.split("/").slice(0, -1).join("/");
export type SpaceSelection = {
  choice: AcquisitionChoice;
  change: (next: AcquisitionChoice) => void;
  close: () => void;
  resume?: { run: () => void; disabled: boolean };
};
type Props = {
  lib: Library;
  space: Space;
  zh: boolean;
  busy: boolean;
  refresh: () => Promise<void>;
  details: (file: Entry, shared: SpaceSelection) => ReactNode;
  onLegacy: () => void;
  locations: HTMLElement | null;
  deviceActions: (busy: boolean) => ReactNode;
  progress: ReadonlyMap<Entry, Progress>;
  resume: (item: Progress) => void;
};

export default function SpaceBrowser({
  lib,
  space,
  zh,
  busy,
  refresh,
  details,
  onLegacy,
  locations,
  deviceActions,
  progress,
  resume,
}: Props) {
  const label = (cn: string, en: string) => (zh ? cn : en);
  const mine = label("我的空间", "My space");
  const [drive, setDrive] = useState<Drive>(),
    [folder, go] = useState(""),
    [selected, setSelected] = useState(""),
    [trail, setTrail] = useState<Remote[]>([]),
    [remote, list] = useState<Remote[]>([]),
    [next, page] = useState(""),
    [query, search] = useState(""),
    [pending, work] = useState(""),
    [error, fail] = useState(""),
    [moving, move] = useState<Entry>(),
    [newFolder, create] = useState(false),
    [reading, setReading] = useState(""),
    [waiting, wait] = useState<Drive>();
  const importing=useImporting();
  const [records, setRecords] = useState<{ id: string; digest: string; choice: AcquisitionChoice }>();
  const pick = (id: string) => {
    if (id !== selected) setRecords(undefined);
    setSelected(id);
  };
  const listing = useRef<AbortController | undefined>(undefined);
  const table = useRef<HTMLDivElement>(null);
  const path = useRef<HTMLDivElement>(null);
  const [chosen, choose] = useState("");
  const [approval, setApproval] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const link = drive && space.providers[drive];
  const disabled = busy || !!pending || importing;
  const current = lib.files.find(
    (f) => f.id === selected && f.origin && parent(f.path) === folder,
  );
  const draft = current && progress.get(current);
  useLayoutEffect(() => {
    // The acquisition pane reduces the list's viewport when a file opens.
    if (current && !drive) {
      table.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: "nearest" });
    }
  }, [current?.id, drive, query]);
  useLayoutEffect(() => {
    if (path.current) path.current.scrollLeft = path.current.scrollWidth;
  }, [drive, folder, trail]);
  const choice = records && current?.id === records.id && current.digest === records.digest ? records.choice : emptyChoice;
  const act = async (fn: () => Promise<void>) => {
    work(label("处理中…", "Working…"));
    fail("");
    try {
      await fn();
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      work("");
    }
  };
  // Only update the breadcrumb, rows and cursor together. The previous
  // folder stays usable while a request is in flight or if it fails.
  const browse = async (provider: Drive, target: Remote[], cursor?: string) => {
    listing.current?.abort();
    const controller = listing.current = new AbortController();
    const {signal} = controller;
    setReading(target.at(-1)?.name || drives[provider]);
    fail("");
    try {
      const ticket = cursor || target.at(-1)?.ticket;
      const data = await (await api("cloud/" + provider + "/list", {ticket}, signal)).json();
      if (signal.aborted) return;
      if (!cursor) {
        setTrail(target);
        search("");
        choose("");
        table.current?.scrollTo(0, 0);
      }
      list(old => cursor ? [...old, ...data.items] : data.items);
      page(data.next || "");
    } catch(e) {
      if (!signal.aborted) fail(e instanceof Error ? e.message : String(e));
    } finally {
      if (!signal.aborted) setReading("");
    }
  };
  const navigate = (path: string, source?: Drive, crumbs: Remote[] = []) => {
    if (source && source === drive && link?.linked) {
      void browse(source, crumbs);
      return;
    }
    listing.current?.abort();
    setReading("");
    setApproval("");
    wait(undefined);
    move(undefined);
    setDrive(source);
    go(path);
    setTrail([]);
    search("");
    pick("");
    choose("");
    list([]);
    page("");
    fail("");
    create(false);
  };
  useEffect(() => {
    if (drive && link?.linked) {
      wait(undefined);
      void browse(drive, []);
    }
    return () => listing.current?.abort();
  }, [drive, link?.linked]);
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("flow-drives");
    channel.onmessage = ({data}) => {
      if (data?.failed && data.failed === waiting) {
        wait(undefined);
        fail(label("授权未完成，请重试。","Sign-in did not complete. Please retry."));
      }
      if (data === "refresh") void refresh().catch((e) => fail(String(e)));
    };
    return () => channel.close();
  }, [refresh, waiting]);
  const upload = (files: File[]) => {
    if(disabled || !files.length)return;
    fail("");
    void runSpaceImport(zh,async job=>{
      for (const file of files) {
        job.start(file.name,importStatus(zh, "uploading", 0, file.size));
        const saved = await uploadToSpace(api, file, folder, zh, job.show, job.signal);
        pick(saved.id);
        search("");
      }
    });
  };
  useEffect(() => {
    if (!approval) return;
    let active = true;
    let timer: number;
    const poll = async () => {
      try {
        const state = await (
          await api("cloud/nextcloud/poll", { ref: approval })
        ).json();
        if (!active) return;
        if (state.pending) timer = window.setTimeout(poll, 2500);
        else {
          setApproval("");
          await refresh();
        }
      } catch {
        if (active) {
          setApproval("");
          fail(
            label(
              "授权未完成或已过期，请重试。",
              "Authorization expired or failed. Please retry.",
            ),
          );
        }
      }
    };
    timer = window.setTimeout(poll, 1200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [approval]);
  const connect = async (data: Record<string, string>) => {
    if (!drive) return;
    const browser = drive !== "nextcloud" || data.method === "browser";
    const popup = browser ? window.open("about:blank", "_blank") : null;
    if (popup) popup.opener = null;
    try {
      if (browser && !popup)
        throw Error(label("请允许弹出窗口", "Allow pop-ups to connect"));
      const result = await (
        await api("cloud/" + drive + "/connect", data)
      ).json();
      if (popup) {
        popup.location.replace(result.url);
        if (result.ref) setApproval(result.ref);
        else wait(drive);
      } else await refresh();
    } catch (e) {
      popup?.close();
      throw e;
    }
  };
  const credentialsForm = (
    e: React.FormEvent<HTMLFormElement>,
    setup: boolean,
  ) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = Object.fromEntries(new FormData(form)) as Record<
      string,
      string
    >;
    form.reset();
    void act(async () => {
      if (!setup) return connect(data);
      await api("cloud/" + drive + "/setup", data);
      await refresh();
    });
  };
  const importFile = (item: Remote, open = false, copy?: Entry) => {
    if (!drive || disabled) return;
    fail("");
    void runSpaceImport(zh,job=>copyFile(job,drive,item,open,copy));
  };
  const copyFile = async (job:ImportJob, drive:Drive, item:Remote, open:boolean, copy?:Entry) => {
    // Acquire the tab during the user gesture. Do not transfer anything
    // if the browser has blocked the window.
    const tab = open ? window.open("about:blank", "_blank") : null;
    if (open && !tab) throw Error(label("请允许弹出窗口","Allow pop-ups to open NCF"));
    const view = tab ? importWindow(tab, table.current ?? document.body, item.name, drives[drive], zh) : undefined;
    const show = (status: ImportStatus) => {
      job.show(status);
      view?.show(status);
    };
    const connecting=importStatus(zh, copy ? "reuse" : "connecting");
    job.start(item.name,connecting);
    view?.show(connecting);
    let committed = false;
    try {
      const saved = copy
        ? await openSavedCopy(api, drive, item.ticket, copy, zh, job.signal)
        : await finishTransfer(api, "space/import/" + drive,
            {ticket:item.ticket, parent:folder, open}, zh, show, job.signal);
      committed = true;
      view?.open("/?" + new URLSearchParams({ncf:saved.id, sha:saved.sha, sd:saved.sd}));
      if (open) {
        // The original drive pane stays open in this tab. Bind the badge to
        // this ticket only, even if the user browsed elsewhere during copy.
        list(rows=>rows.map(r=>r.ticket===item.ticket ? {...r,savedId:saved.id} : r));
      } else {
        navigate(saved.reused && typeof saved.parent==="string" ? saved.parent : folder);
        pick(saved.id);
      }
    } catch (e) {
      if (!committed) view?.fail(e instanceof DOMException && e.name === "AbortError");
      throw e;
    }
  };
  const listingState = useRef({lib, space, drive, folder, disabled});
  useLayoutEffect(() => {
    listingState.current = {lib, space, drive, folder, disabled};
  }, [lib, space, drive, folder, disabled]);
  const remove = async (row: Row, owner: HTMLButtonElement) => {
    if (disabled || drive || !(await askConfirmation(
      label("从个人空间删除？", "Delete from personal space?") + " " + row.name,
      {
        title: row.file ? label("删除文件", "Delete file") : label("删除文件夹", "Delete folder"),
        action: label("删除", "Delete"), zh, danger: true, owner,
      },
    ))) return;
    // Library polling can refresh rows while the confirmation is open.
    const latest = listingState.current;
    const path = [folder, row.name].filter(Boolean).join("/");
    const file = row.file;
    const now = file && latest.lib.files.find(f => f.id === file.id);
    if (!owner.isConnected || latest.disabled || latest.drive || latest.folder !== folder ||
        latest.lib.owner !== lib.owner || (file
          ? !now || now.path !== path || now.origin !== file.origin ||
            now.version !== file.version || now.digest !== file.digest
          : !latest.space.folders.includes(path))) {
      fail(label("列表已变化，请重新选择。", "The list changed. Select the item again."));
      return;
    }
    await act(async () => {
      await api("space/remove", file ? { id: file.id } : { folder: path });
      if (file?.id === selected) pick("");
      await refresh();
    });
  };
  const [sort, sortBy] = useState<{key:SortKey; descending:boolean}>({key:"name",descending:false});
  const single=useSinglePreference();
  const savedCopies=useMemo(()=>{
    const copies=new Map<string,Entry>();
    if(drive)for(const f of lib.files){
      if(f.origin===drive && f.cached && f.samples.length && f.digest)copies.set(f.id,f);
    }
    return copies;
  },[drive,lib.files]);
  // Progress ticks must not walk every acquisition or rebuild the sort order.
  const items = useMemo<Row[]>(()=>drive
    ? remote.map((r) => ({ ...r, remote: r }))
    : [
        ...space.folders
          .filter((p) => parent(p) === folder)
          .map((path) => ({ name: leaf(path), folder: true })),
        ...lib.files
          .filter((f) => f.origin && parent(f.path) === folder)
          .map(file=>fileRow(file,single)),
      ],[space.folders,lib.files,folder,remote,drive,single]);
  const order = drive && sort.key !== "size" ? "name" : sort.key;
  const rows = useMemo(()=>{
    const needle = query.toLowerCase();
    return items.filter(row=>row.name.toLowerCase().includes(needle)).sort((a,b)=>{
      if(a.folder !== b.folder) return a.folder ? -1 : 1;
      const name = byName.compare(a.name,b.name);
      const orderBy = order === "name" ? name : numberFor(a,order)-numberFor(b,order);
      return (sort.descending ? -orderBy : orderBy) || name;
    });
  },[items,query,order,sort.descending]);
  const heading=(key:SortKey,title:string,help?:string)=>{
    const sorted=order===key;
    const Arrow=sort.descending?ArrowDown:ArrowUp;
    const action=sorted? !sort.descending : key!=="name";
    return <span className={"sort-"+key}><button type="button" title={help || title}
      aria-label={title+" · "+(action?label("降序排列","Sort descending"):label("升序排列","Sort ascending"))}
      onClick={()=>sortBy({key,descending:action})}>
      {title}{sorted&&<Arrow size={12} aria-hidden="true"/>}
    </button></span>;
  };
  const showProgress = items.some(row => row.file && progress.has(row.file));
  const fileCount = rows.filter(row => !row.folder).length;
  const folderSearch = (
    <label className="ff-search">
      <Search />
      <input
        type="search"
        value={query}
        onChange={(e) => search(e.target.value)}
        aria-label={label("搜索当前文件夹", "Search this folder")}
        placeholder={label("搜索当前文件夹", "Search this folder")}
      />
    </label>
  );
  const crumbs = drive
    ? trail.map((r) => r.name)
    : folder.split("/").filter(Boolean);
  return (
    <div className="space-browser">
      {locations && createPortal(<>
        <h2>{label("位置", "Locations")}</h2>
        <button
          aria-current={!drive}
          disabled={disabled}
          onClick={() => navigate("")}
        >
          <HardDrive />
          {mine}
        </button>
        {space.legacy && (
          <button disabled={disabled} onClick={onLegacy}>
            <Database />
            NovoExpress
          </button>
        )}
        {deviceActions(disabled)}
        <h2>{label("云存储", "Cloud storage")}</h2>
        {(Object.keys(drives) as Drive[]).map((d) => (
          <button
            key={d}
            aria-current={drive === d}
            aria-label={space.providers[d].linked ? drives[d] + label(" · 已连接", " · Connected") : drives[d]}
            disabled={disabled}
            onClick={() => navigate(folder, d)}
          >
            <Cloud />
            {drives[d]}
            {space.providers[d].linked && <Link2 />}
          </button>
        ))}
      </>, locations)}
      <div className="space-content">
        <div className="space-header">
          <div className="space-path" ref={path}>
            <button
              disabled={disabled}
              onClick={() => navigate(drive ? folder : "", drive)}
            >
              {drive ? drives[drive] : mine}
            </button>
            {crumbs.map((name, i) => (
              <span key={i}>
                <ChevronRight size={13} />
                <button
                  disabled={disabled}
                  onClick={() =>
                    drive
                      ? navigate(folder, drive, trail.slice(0, i + 1))
                      : navigate(crumbs.slice(0, i + 1).join("/"))
                  }
                >
                  {name}
                </button>
              </span>
            ))}
            {!drive && <small>{zh ? fileCount+" 个文件" : fileCount+(fileCount===1 ? " file" : " files")}</small>}
          </div>
          {!drive && (
            <div className="space-tools">
              <button
                className="primary"
                disabled={disabled}
                onClick={() => picker.current?.click()}
              >
                <Upload />
                {label("上传文件", "Upload files")}
              </button>
              <input
                type="file"
                hidden
                multiple
                accept=".fcs,.ncf"
                ref={picker}
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  e.target.value = "";
                  upload(files);
                }}
              />
              <button
                disabled={disabled}
                aria-expanded={newFolder}
                onClick={() => {
                  move(undefined);
                  create(!newFolder);
                }}
              >
                <FolderPlus />
                {label("新建文件夹", "New folder")}
              </button>
              {folderSearch}
            </div>
          )}
          {reading && <small className="folder-loading" role="status">{label("读取中","Loading")} · {reading}</small>}
          <button
            title={label("刷新", "Refresh")}
            disabled={disabled}
            onClick={() => drive && link?.linked ? void browse(drive, trail) : void act(refresh)}
          >
            <RefreshCw />
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        <SpaceImport zh={zh}/>
        {pending && <p className="ff-info" role="status">{pending}</p>}
        {drive && link && !link.linked ? (
          <div className="space-link" key={drive}>
            <Cloud size={32} />
            <h2>{drives[drive]}</h2>
            {!link.enabled ? (
              space.legacy && drive !== "nextcloud" ? (
                <>
                <p>{label("启用后，成员可直接登录授权。","Enable once so members can sign in directly.")}</p>
                <details>
                <summary>{label("管理员 · 一次性配置","Administrator · One-time setup")}</summary>
                <form
                  onSubmit={(e) => credentialsForm(e, true)}
                  autoComplete="off"
                >
                  <p>
                    {label(
                      "管理员首次配置后，成员即可一键授权。",
                      "Complete setup once for all members.",
                    )}
                  </p>
                  <a
                    href={
                      drive === "google"
                        ? "https://console.cloud.google.com/auth/clients"
                        : "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade"
                    }
                    target="_blank"
                    rel="noreferrer"
                  >
                    {label("注册 Web 应用", "Register a web application")} ↗
                  </a>
                  <div>
                    {label("回调地址", "Redirect URI")}{" "}
                    <code>
                      {location.origin}/oauth/{drive}
                    </code>
                  </div>
                  <small>
                    {drive === "google"
                      ? label(
                          "启用 Google Drive API，添加 drive.readonly 范围",
                          "Enable Google Drive API and add drive.readonly",
                        )
                      : label(
                          "允许个人和组织帐户，添加委托权限 Files.Read、offline_access",
                          "Allow personal and organizational accounts with Files.Read and offline_access",
                        )}
                  </small>
                  <label>
                    Client ID
                    <input
                      name="client_id"
                      required
                      maxLength={1024}
                      autoComplete="off"
                    />
                  </label>
                  <label>
                    Client secret
                    <input
                      name="client_secret"
                      required
                      maxLength={1024}
                      type="password"
                      autoComplete="new-password"
                    />
                  </label>
                  <label>
                    {label("管理员密码", "Admin password")}
                    <input
                      name="password"
                      type="password"
                      required
                      maxLength={512}
                      autoComplete="off"
                    />
                  </label>
                  <button disabled={disabled} className="primary">
                    {label("保存应用配置", "Save configuration")}
                  </button>
                </form>
                </details>
                </>
              ) : (
                <p>
                  {label(
                    "管理员尚未配置此连接。",
                    "This connection has not been configured by the administrator.",
                  )}
                </p>
              )
            ) : (
              <>
                <p>
                  {label(
                    "只读浏览，所选文件将复制到个人空间。",
                    "Read-only browsing. Selected files are copied to your space.",
                  )}
                </p>
                {drive === "nextcloud" && <strong>{link.server}</strong>}
                {waiting === drive && (
                  <p role="status">{label("在弹窗中完成授权，或","Finish signing in in the pop-up or")}
                    <button onClick={() => void act(async () => {wait(undefined); await refresh()})}>
                      {label("重新检查连接","Check connection")}
                    </button>
                  </p>
                )}
                {approval ? (
                  <>
                    <p role="status">
                      {label(
                        "请在 Nextcloud 中确认授权，完成后自动显示文件。",
                        "Approve in Nextcloud. Files will appear automatically.",
                      )}
                    </p>
                    <button
                      disabled={disabled}
                      onClick={() => {
                        setApproval("");
                        void act(async () => {
                          await api("cloud/nextcloud/disconnect", {});
                          await refresh();
                        });
                      }}
                    >
                      {label("取消授权请求", "Cancel request")}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      className="primary"
                      disabled={disabled}
                      onClick={() =>
                        void act(() => connect({ method: "browser" }))
                      }
                    >
                      <Link2 />
                      {drive === "nextcloud" ? label("连接","Connect") : label("登录并授权","Sign in with")} {drives[drive]}
                    </button>
                    {drive === "nextcloud" && (
                      <details>
                        <summary>
                          {label("使用应用密码连接", "Use an app password")}
                        </summary>
                        <form onSubmit={(e) => credentialsForm(e, false)}>
                          <label>
                            {label("账号", "Username")}
                            <input required name="login" autoComplete="off" />
                          </label>
                          <label>
                            {label("应用密码", "App password")}
                            <input
                              required
                              name="password"
                              type="password"
                              autoComplete="new-password"
                            />
                          </label>
                          <button disabled={disabled}>
                            {label("确认连接", "Confirm connection")}
                          </button>
                        </form>
                      </details>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        ) : (
          <>
            {drive && (
              <div className="space-tools">
                <label>
                  {label("复制到", "Copy to")}{" "}
                  <select
                    value={folder}
                    disabled={disabled}
                    onChange={(e) => go(e.target.value)}
                  >
                    <option value="">{mine}</option>
                    {space.folders.map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </select>
                </label>
                <small>{label("双击 NCF 打开整份文件，源文件只读，副本保存在个人空间。","Double-click NCF to open. A copy stays in your space. Source is read-only.")}</small>
                <button
                  disabled={disabled}
                  onClick={() =>
                    void act(async () => {
                      listing.current?.abort();
                      await api("cloud/" + drive + "/disconnect", {});
                      await refresh();
                      navigate(folder);
                    })
                  }
                >
                  <Unlink />
                  {label("断开", "Disconnect")}
                </button>
                {folderSearch}
              </div>
            )}
            {newFolder && (
              <form
                className="space-tools"
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = new FormData(e.currentTarget).get("folder");
                  void act(async () => {
                    await api("space/folder", { parent: folder, name });
                    await refresh();
                    create(false);
                    search("");
                  });
                }}
              >
                <input
                  name="folder"
                  required
                  autoFocus
                  maxLength={200}
                  aria-label={label("文件夹名称", "Folder name")}
                  placeholder={label("文件夹名称", "Folder name")}
                />
                <button disabled={disabled} className="primary">
                  {label("创建", "Create")}
                </button>
                <button type="button" onClick={() => create(false)}>
                  {label("取消", "Cancel")}
                </button>
              </form>
            )}
            {moving && (
              <form
                key={moving.id}
                className="space-tools"
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = new FormData(e.currentTarget);
                  const target = String(form.get("parent"));
                  void act(async () => {
                    await api("space/move", {
                      id: moving.id,
                      previous: moving.path,
                      parent: target,
                      name: form.get("name"),
                    });
                    await refresh();
                    navigate(target);
                    pick(moving.id);
                  });
                }}
              >
                <input
                  aria-label={label("名称", "Name")}
                  name="name"
                  required
                  autoFocus
                  maxLength={200}
                  defaultValue={leaf(moving.path)}
                />
                <select
                  aria-label={label("目标文件夹", "Destination")}
                  name="parent"
                  defaultValue={folder}
                >
                  <option value="">{mine}</option>
                  {space.folders.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
                <button className="primary" disabled={disabled}>
                  {label("保存", "Save")}
                </button>
                <button type="button" onClick={() => move(undefined)}>
                  {label("取消", "Cancel")}
                </button>
              </form>
            )}
            <div className="space-list" data-local={!drive || undefined} ref={table} aria-busy={!!reading} data-progress={showProgress || undefined}>
              <div className="space-row headings">
                {heading("name",label("名称", "Name"))}
                <span>{label("来源", "Source")}</span>
                {heading("size",label("大小", "Size"))}
                {!drive && <>
                  {heading("count",label("采集数","Acquisitions"),label("可读取的采集数 / 全部采集数","Readable acquisitions / total acquisitions"))}
                  {heading("events",label("事件数","Events"),label("可读取采集中的事件总数","Total events across readable acquisitions"))}
                </>}
                {showProgress && <span className="space-progress">{label("自动保存", "Autosave")}</span>}
                <span />
              </div>
              {rows.map((row) => {
                const { file, remote: r, name } = row;
                const linked = r?.savedId && savedCopies.get(r.savedId);
                const copy = linked && linked.size===r?.size ? linked : undefined;
                const locate = () => {
                  if(disabled || !copy)return;
                  navigate(parent(copy.path));
                  pick(copy.id);
                };
                const draft = file && progress.get(file);
                const ncf = !row.folder && /[.]ncf$/i.test(name);
                const openNcf = () => {
                  if (disabled || !ncf) return;
                  if (r) importFile(r, true, copy);
                  if (file) {
                    const { start } = acquisitionList(file, lib, file === current ? choice : emptyChoice);
                    if (start) openAnalysis(file, start, lib.server_compute);
                  }
                };
                const Icon = row.folder ? Folder : FileChartColumn;
                const active = r ? chosen === r.ticket : file?.id === selected;
                const open = () =>
                  row.folder
                    ? r
                      ? navigate(folder, drive, [...trail, r])
                      : navigate([folder, name].filter(Boolean).join("/"))
                    : file
                      ? pick(file.id)
                      : r && choose(r.ticket);
                return (
                  <div
                    className="space-row"
                    key={file?.id || r?.ticket || name}
                    data-selected={active}
                    onDoubleClick={e => {
                      if (!(e.target as HTMLElement).closest(".space-actions,.space-progress")) {
                        if (ncf) openNcf();
                        else if (copy) locate();
                      }
                    }}
                  >
                    <button
                      disabled={disabled}
                      onKeyDown={e => {
                        if ((ncf || copy) && e.key === "Enter") {
                          e.preventDefault();
                          if (!e.repeat) ncf ? openNcf() : locate();
                        }
                      }}
                      onClick={open}
                      aria-pressed={row.folder ? undefined : active}
                      title={name}
                    >
                      <Icon className={row.folder ? "space-folder" : ""} />
                      <span>{name}</span>
                      {copy && <small className="space-in-library" title={copy.path}>
                        {label("已导入","In My space")}
                      </small>}
                      {row.stats?.onDemand && <small className="space-on-demand" title={label("先打开所选采集，其他孔按需读取","Load the selected acquisition first, then other wells on demand")}>{label("按需读取","On demand")}</small>}
                    </button>
                    <span>
                      {row.folder
                        ? ""
                        : drive
                          ? drives[drive]
                          : drives[file?.origin as Drive] ||
                            label("本机上传", "Upload")}
                    </span>
                    <span>
                      {row.folder ? "—" : size(file?.size || r?.size || 0)}
                    </span>
                    {!drive && <>
                      <span className="sort-count">{file && row.stats ? row.stats.count===file.samples.length
                        ? row.stats.count : row.stats.count+" / "+file.samples.length : ""}</span>
                      <span className="sort-events">{row.stats?.count && Number.isSafeInteger(row.stats.events)
                        ? row.stats.events.toLocaleString() : file ? "—" : ""}</span>
                    </>}
                    {showProgress && <div className="space-progress">
                      {draft && <ResumeProgress item={draft} busy={disabled} resume={resume}/>}
                    </div>}
                    {r ? (
                      row.folder ? (
                        <span />
                      ) : (
                        <div className="space-actions">
                          {ncf && <button className="primary" disabled={disabled} onClick={openNcf}
                            aria-label={label("打开", "Open") + " " + name}>
                            {label("打开", "Open")}
                          </button>}
                          {copy ? <button disabled={disabled} onClick={locate}
                            aria-label={label("在个人空间中查看","Show in My space") + " " + name}
                            title={label("在个人空间中查看","Show in My space") + " · " + copy.path}>
                            <FolderOpen />{!ncf && label("查看","Show")}
                          </button> : <button disabled={disabled} onClick={() => importFile(r)}
                            aria-label={label("导入","Import") + " " + name} title={label("导入到个人空间", "Import to your space")}>
                            <CloudDownload />{!ncf && label("导入", "Import")}
                          </button>}
                        </div>
                      )
                    ) : (
                      <div className="space-actions">
                        {file && (
                          <button
                            aria-label={label("重命名或移动", "Rename or move") + " " + name}
                            title={label("重命名或移动", "Rename or move")}
                            disabled={disabled}
                            onClick={() => {
                              create(false);
                              move(file);
                            }}
                          >
                            <Pencil />
                          </button>
                        )}
                        <button
                          disabled={disabled}
                          className="space-remove"
                          aria-label={label("删除", "Delete") + " " + name}
                          title={label("删除", "Delete")}
                          onClick={event => void remove(row, event.currentTarget)}
                        >
                          <Trash2 />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
              {!rows.length && !reading && !pending && (
                <div className="space-empty">
                  <Folder size={32} />
                  <strong>
                    {query
                      ? label("无匹配文件", "No matching files")
                      : label("此处暂无文件", "No files here")}
                  </strong>
                  {!query && !drive && (
                    <span>
                      {label(
                        "上传 FCS、NCF 或从云盘导入",
                        "Upload FCS or NCF files, or import from a cloud drive",
                      )}
                    </span>
                  )}
                </div>
              )}
              {drive && next && (
                <button
                  disabled={disabled}
                  onClick={() => void browse(drive, trail, next)}
                >
                  {label("加载更多", "Load more")}
                </button>
              )}
            </div>
            {current && !drive && rows.some(row => row.file === current) && (
              <article className="ff-detail" key={current.id + ":" + current.digest}>
                {details(current, {
                  choice,
                  change: next => setRecords({ id: current.id, digest: current.digest, choice: next }),
                  close: () => pick(""),
                  resume: draft && { run: () => resume(draft), disabled },
                })}
              </article>
            )}
          </>
        )}
      </div>
    </div>
  );
}
