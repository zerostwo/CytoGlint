import { saveBatchFile } from "./batch-file-output";
import { TemplateShelf } from "./TemplateShelf";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { createPortal } from "react-dom";
import { Grid3x3, Printer, Table2 } from "lucide-react";
import { liveSource, savedSource, plateNames, type BatchSource } from "./batch-data";
import { saveBatchTemplate, readBatchTemplate, applyBatchTemplate, type BatchTemplate } from "./batch-template";
import { experimentScope, localViews, nextName, validName, type View } from "./batch-views";
import { changeViews, initialViewSettings, type ViewMutation } from "./batch-views-tree";
import { TableDefaultsContext } from "./TablePreferences";
import { newAnalysisView } from "./home-analysis";
import { loadSettings, saveSettings, limit } from "./batch-settings";
import type { FitRecord } from "./fit-record";
import type { Snapshot } from "./ncf-data";
import type { Workspace } from "./types";
import { BatchTemplateTargets } from "./BatchTemplateTargets";
import { sourceSlots, templateTargets, type TargetSelection } from "./batch-template-targets";
import "./styles/BatchTree.css";

export interface ViewLink {
  type: "table" | "heat";
  saved: boolean;
  name?: string;
  uid?: string;
  draftName?: string;
}
type Kind = ViewLink["type"];
type Group = { type: Kind; source: BatchSource; model: Awaited<ReturnType<typeof localViews>> };
type Entry = { group: Group; view: View };
type Action = { group: Group; change: ViewMutation; title: string; name: string; template?: BatchTemplate; exporting?: Entry; portable?: boolean };
type Context = { type: Kind; entry?: Entry; x: number; y: number; button: HTMLButtonElement };

export default function BatchTree({
  workspace,
  snapshot,
  scope,
  session,
  zh,
  disabled,
  show,
  editing,
  fitRecords,
  onReports,
}: {
  workspace: Workspace;
  snapshot?: Snapshot | null;
  scope?: string;
  session: object;
  zh: boolean;
  disabled: boolean;
  show: (link: ViewLink) => void;
  editing: boolean;
  fitRecords?: readonly FitRecord[];
  onReports?: () => void;
}) {
  const configured = useContext(TableDefaultsContext);
  const [type, set] = useState<Kind>();
  const [shelf,openShelf]=useState<{group:Group; text?:string; name?:string}>();
  const [revision, reload] = useState(0);
  const [menu, context] = useState<Context>();
  const [selection, select] = useState("");
  const [action, prompt] = useState<Action>();
  const [plate, choosePlate] = useState("");
  const [selectedTargets,selectTargets] = useState<TargetSelection>({});
  const [error, fail] = useState("");
  const [saving, lock] = useState(false);
  const [copied, copy] = useState<Entry>();
  const focusSaved = useRef<Kind | undefined>(undefined);
  const drag = useRef<Entry | undefined>(undefined);
  const upload = useRef<Group | undefined>(undefined);
  const file = useRef<HTMLInputElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const section = useRef<HTMLElement>(null);
  const sourceKey = useMemo(
    () => ({ workspace, snapshot, scope, session, editing, disabled, fitRecords, zh, revision }),
    [workspace, snapshot, scope, session, editing, disabled, fitRecords, zh, revision],
  );
  const [frame, load] = useState<{ key: typeof sourceKey; type: Kind; groups: Group[] }>();
  const groups = frame?.key === sourceKey && (!type || frame.type === type) ? frame.groups : [];
  // The list refreshes after each successful paste. Only rebind to the
  // unchanged original in the same source, never a namesake or a new layout.
  const clipboard = useMemo(() => {
    if (!copied) return;
    const group = groups.find(g => g.type === copied.group.type && g.source.saved === copied.group.source.saved);
    const view = group?.model.views.find(v => v.uid === copied.view.uid && v.name === copied.view.name);
    if (group && view && JSON.stringify(view.settings) === JSON.stringify(copied.view.settings))
      return { group, view };
  }, [copied, groups]);
  const current = useRef<Group[]>([]);
  const l = (en: string, cn: string) => (zh ? cn : en);
  const message = (e: unknown) => fail(e instanceof Error ? e.message : String(e));
  const label = (t: Kind) => (t === "heat" ? l("Heat map", "热图") : l("Statistics table", "统计表"));
  const sourceLabel = (g: Group) => (g.source.saved ? "NCF" : l("Current", "当前"));
  const key = ({ group: g, view: v }: Entry) => JSON.stringify([g.type, g.source.saved, v.name, v.uid]);
  const id = (g: Group, v: View) => ({ type: g.type, saved: g.source.saved, name: v.name, uid: v.uid });

  useLayoutEffect(() => {
    current.current = groups;
    return () => {
      current.current = [];
    };
  }, [groups]);
  useEffect(() => {
    const refresh = () => reload((i) => i + 1);
    window.addEventListener("flowforge-batch-views", refresh);
    const storage = (event: StorageEvent) => {
      if (!event.key || current.current.some((g) => g.model.storageKey === event.key)) refresh();
    };
    window.addEventListener("storage", storage);
    return () => {
      window.removeEventListener("flowforge-batch-views", refresh);
      window.removeEventListener("storage", storage);
    };
  }, []);
  useEffect(() => {
    context(undefined);
    prompt(undefined);
    fail("");
    drag.current = undefined;
    upload.current = undefined;
    openShelf(undefined);
  }, [sourceKey]);
  useEffect(() => {
    copy(undefined);
    focusSaved.current = undefined;
  }, [workspace, snapshot, scope, session, editing, disabled, fitRecords, zh]);
  useLayoutEffect(() => {
    const folder = focusSaved.current;
    if (!folder || saving || !groups.length || action) return;
    focusSaved.current = undefined;
    if (type !== folder || (document.activeElement !== document.body && !section.current?.contains(document.activeElement))) return;
    const target = section.current?.querySelector<HTMLButtonElement>('[data-batch-view][aria-pressed="true"]')
      ?? section.current?.querySelector<HTMLButtonElement>('[data-view-folder="' + folder + '"]');
    target?.focus();
  }, [saving, groups, action, type, selection]);
  useEffect(() => {
    if (!type || editing || disabled || groups.length) return;
    let active = true;
    const sources = [liveSource(workspace.samples, workspace, new Map(), false, fitRecords)];
    if (snapshot) sources.push(savedSource(snapshot));
    Promise.all(
      sources.map(async (source) => ({
        type,
        source,
        model: await localViews(
          source,
          type,
          session,
          experimentScope(source, snapshot ?? undefined, scope),
          l,
        ),
      })),
    )
      .then((groups) => {
        if (active) load({ key: sourceKey, type, groups });
      })
      .catch((e) => {
        if (active) message(e);
      });
    return () => {
      active = false;
    };
  }, [sourceKey, type]);

  useLayoutEffect(() => {
    const node = popup.current;
    if (!menu || !node) return;
    const left = section.current?.getBoundingClientRect().left ?? 0;
    const x =
      menu.x + node.offsetWidth > window.innerWidth - 5 && left > node.offsetWidth + 6
        ? left - node.offsetWidth - 2
        : menu.x;
    node.style.left = Math.max(4, Math.min(x, window.innerWidth - node.offsetWidth - 5)) + "px";
    node.style.top = Math.max(4, Math.min(menu.y, window.innerHeight - node.offsetHeight - 5)) + "px";
    node.querySelector<HTMLButtonElement>("button:enabled")?.focus();
    const close = (e: Event) => {
      if (!node.contains(e.target as Node)) context(undefined);
    };
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("focusin", close, true);
    return () => {
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("focusin", close, true);
    };
  }, [menu, groups]);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (action && node) {
      node.showModal();
      node.querySelector("input")?.select();
    }
    return () => node?.close();
  }, [action]);

  function check(group: Group) {
    if (!current.current.includes(group))
      throw Error(l("Source changed. Reopen the list.", "来源已变更，请重新打开列表。"));
  }
  function open({ group, view }: Entry) {
    try {
      check(group);
      group.model.validate(view);
      fail("");
      show(id(group, view));
    } catch (e) {
      message(e);
    }
  }
  async function save({ group, change }: Action, name: string) {
    if (saving) return;
    try {
      lock(true);
      check(group);
      const { next, selected } = changeViews(group.model.views, change, name, l);
      if (selected && change.kind !== "rename") group.model.validate(selected);
      await group.model.commit(next, () => current.current.includes(group));
      if (change.kind !== "create" && change.kind !== "import") focusSaved.current = group.type;
      prompt(undefined);
      fail("");
      if (selected) {
        select(key({ group, view: selected }));
        if (change.kind === "create" || change.kind === "import") show(id(group, selected));
      } else select("");
    } catch (e) {
      message(e);
    } finally {
      lock(false);
    }
  }
  function startDraft(group: Group, raw: string) {
    try {
      check(group);
      const name = raw.trim().normalize("NFC");
      if (!validName(name, group.model.views))
        throw Error(l("Use a unique name of 1–64 characters.", "名称须唯一，限 1–64 个字符。"));
      prompt(undefined);
      fail("");
      show({ type: "table", saved: group.source.saved, draftName: name });
    } catch (e) {
      message(e);
    }
  }
  function create(g: Group) {
    try {
      check(g);
      prompt({
        group: g,
        change: { kind: "create", settings: initialViewSettings(g.type, g.source, l, { session, configured }) },
        title: l("Create", "新建") + " · " + label(g.type),
        name: nextName(g.model.views, label(g.type)),
      });
    } catch (e) {
      message(e);
    }
  }
  function duplicate({ group, view }: Entry, now = false) {
    try {
      check(group);
      const a: Action = {
        group,
        change: { kind: "duplicate", settings: group.model.validate(view) },
        title: l("Duplicate", "创建副本"),
        name: nextName(group.model.views, view.name),
      };
      if (now) void save(a, a.name);
      else prompt(a);
    } catch (e) {
      message(e);
    }
  }
  function ask({ group, view }: Entry, kind: "rename" | "delete") {
    prompt({
      group,
      change: { kind, view },
      name: view.name,
      title: kind === "rename" ? l("Rename", "重命名") : l("Delete", "删除"),
    });
  }
  async function read(f?: File,group=upload.current) {
    upload.current = undefined;
    if (!group || !f) return;
    try {
      if (f.size > limit) throw Error(l("Template exceeds 2 MiB.", "模板超过 2 MiB。"));
      const text = await f.text();
      check(group);
      const template=readBatchTemplate(text,group.type,l);
      if(template){
        if(group.source.saved)throw Error(l("Choose the current analysis for portable templates.","跨项目模板请使用当前分析。"));
        const plates=plateNames(group.source.samples);
        selectTargets({});
        choosePlate(template.usePlate&&plates.length===1?plates[0]:"");
        fail("");
        prompt({group,template,change:{kind:"import",settings:template.settings},
          title:l("Import portable template","导入跨项目模板"),name:nextName(group.model.views,label(group.type))});
        return;
      }
      const settings = loadSettings(text, group.source, group.type, l);
      prompt({
        group,
        change: { kind: "import", settings },
        title: l("New from template", "从模板新建"),
        name: nextName(group.model.views, label(group.type)),
      });
    } catch (e) {
      message(e);
    }
  }
  function exportView(entry: Entry, portable = false) {
    fail("");
    prompt({
      group: entry.group, exporting: entry, portable, name: entry.view.name,
      change: { kind: "duplicate", settings: entry.view.settings },
      title: portable ? l("Export portable template", "导出跨项目模板") : l("Export template", "导出模板"),
    });
  }
  async function download({ group, view }: Entry, fileName: string, portable = false, local = false) {
    if (saving) return;
    try {
      check(group);
      const settings = group.model.validate(view);
      const json = portable ? saveBatchTemplate(group.source, settings, l, workspace) : saveSettings(group.source, settings);
      if (local) {
        openShelf({group, text: json, name: fileName});
        prompt(undefined);
        fail("");
        return;
      }
      const blob = new Blob([json], { type: "application/json" });
      if (blob.size > limit) throw Error(l("Template exceeds 2 MiB.", "模板超过 2 MiB。"));
      const base = fileName.replace(/[\\/:*?"<>|]/g, "_");
      const suffix = portable ? ".template.json" : ".json";
      const name = base.toLowerCase().endsWith(suffix) ? base : base + suffix;
      lock(true);
      try {
        const result = await saveBatchFile(name, () => blob);
        if (result === "busy") return fail(l("Another export is in progress.", "其他文件正在导出。"));
      } catch {
        return fail(l("Could not save template. Try again.", "模板保存失败，请重试。"));
      } finally {
        lock(false);
      }
      focusSaved.current = group.type;
      prompt(undefined);
      fail("");
    } catch (e) {
      message(e);
    }
  }
  function popupAt(
    event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>,
    t: Kind,
    entry?: Entry,
  ) {
    event.preventDefault();
    event.stopPropagation();
    const button = event.currentTarget;
    const rect = button.getBoundingClientRect();
    fail("");
    if (clipboard?.group.type !== t) copy(undefined);
    set(t);
    if (entry) select(key(entry));
    context({
      type: t,
      entry,
      x: "clientX" in event ? event.clientX : rect.left,
      y: "clientY" in event ? event.clientY : rect.bottom,
      button,
    });
  }
  function keys(e: KeyboardEvent<HTMLButtonElement>, t: Kind, entry?: Entry) {
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();
    if (k === "contextmenu" || (k === "f10" && e.shiftKey)) return popupAt(e, t, entry);
    if (mod && k === "v") {
      if (clipboard && clipboard.group.type === t && (!entry || entry.group === clipboard.group)) {
        if (type !== t) set(t);
        duplicate(clipboard, true);
      } else fail(l("Copy a view of this type and source first.", "请先复制同类且同来源的视图。"));
    } else if (entry && mod && k === "c") {
      select(key(entry));
      fail("");
      copy(entry);
    } else if (entry && mod && k === "d") duplicate(entry);
    else if (entry && k === "f2") ask(entry, "rename");
    else if (entry && k === "delete") ask(entry, "delete");
    else if (entry && k === "enter") open(entry);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  useEffect(() => {
    select("");
  }, [workspace, session, snapshot, scope]);
  const blocked = disabled || saving || editing;
  const picked = menu?.entry;
  const deleting = action?.change.kind === "delete";
  const newTable = action?.group.type === "table" && action.change.kind === "create" && !action.exporting;
  const exportingNames = useMemo(()=>action?.portable && action.exporting
    ? sourceSlots(action.group.source,action.exporting.view.settings,l) : [], [action,zh]);
  const review=useMemo(()=>{
    if(!action?.template)return;
    try{
      const {source}=action.group;
      const {settings,bindings,usePlate}=action.template;
      const targets=usePlate&&!plate?[]:templateTargets(source,settings,bindings.fits,plate,l);
      if (targets.some(t=>t.choices.length&&!selectedTargets[t.key])) return {targets};
      try { return {targets,data:applyBatchTemplate(source,action.template,plate,l,workspace,selectedTargets)}; }
      catch(e) { return {targets,error:e instanceof Error?e.message:String(e)}; }
    }catch(e){
      return {error:e instanceof Error?e.message:String(e)};
    }
  },[action,plate,workspace,zh,selectedTargets]);
  function item(text: string, fn: () => void, shortcut = "", disable = false) {
    return (
      <button
        role="menuitem"
        disabled={disable || blocked}
        onClick={() => {
          menu?.button.focus();
          context(undefined);
          fn();
        }}
      >
        {text}
        {shortcut && <kbd>{shortcut}</kbd>}
      </button>
    );
  }
  return (
    <section ref={section} className="tree-views">
      <nav>
        {(["table", "heat"] as const).map((t) => (
          <button
            key={t}
            data-view-folder={t}
            disabled={blocked}
            aria-expanded={type === t}
            aria-haspopup="menu"
            title={label(t) + " · " + l("Right-click for options", "右键打开菜单")}
            onClick={() => {
              fail("");
              if (clipboard?.group.type !== t) copy(undefined);
              set(type === t ? undefined : t);
            }}
            onContextMenu={(e) => popupAt(e, t)}
            onKeyDown={(e) => keys(e, t)}
            onDragOver={(e) => {
              if (drag.current?.group.type === t) {
                e.preventDefault();
                e.dataTransfer.dropEffect = "copy";
                e.currentTarget.dataset.drop = "true";
              }
            }}
            onDragLeave={(e) => delete e.currentTarget.dataset.drop}
            onDrop={(e) => {
              delete e.currentTarget.dataset.drop;
              if (drag.current?.group.type === t) {
                e.preventDefault();
                duplicate(drag.current, true);
                drag.current = undefined;
              }
            }}
          >
            {t === "table" ? (
              <>
                <Table2 size={13} />
                {l("Tables", "统计表")}
              </>
            ) : (
              <>
                <Grid3x3 size={13} />
                {l("Heat maps", "热图")}
              </>
            )}
          </button>
        ))}
        {onReports && (
          <button disabled={blocked} title={l("Reports", "报告")} onClick={onReports}>
            <Printer size={13} />
            {l("Reports", "报告")}
          </button>
        )}
      </nav>
      <input
        type="file"
        hidden
        accept=".json,application/json"
        ref={file}
        onChange={(e) => {
          void read(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {type && (
        <div>
          <button
            disabled={blocked}
            onClick={() => show(newAnalysisView(type, snapshot))}
            onContextMenu={(e) => popupAt(e, type)}
          >
            ＋ {label(type)}
          </button>
          {groups.flatMap((group) =>
            group.model.views.map((view) => {
              const entry = { group, view };
              return (
                <button
                  key={key(entry)}
                  data-batch-view={view.name}
                  aria-pressed={selection === key(entry)}
                  draggable={!blocked}
                  disabled={blocked}
                  // This list grows upwards. Removing the alert on the first
                  // click would move a different command under the second.
                  onClick={() => select(key(entry))}
                  onDoubleClick={() => open(entry)}
                  title={
                    view.name +
                    " · " +
                    l(
                      "Double-click to open · Drag to folder to duplicate",
                      "双击打开 · 拖到同类目录创建副本",
                    )
                  }
                  onContextMenu={(e) => popupAt(e, type, entry)}
                  onKeyDown={(e) => keys(e, type, entry)}
                  onDragStart={(e) => {
                    drag.current = entry;
                    e.dataTransfer.setData("application/x-flowforge-batch-view", type);
                    e.dataTransfer.effectAllowed = "copy";
                  }}
                  onDragEnd={() => {
                    drag.current = undefined;
                    section.current
                      ?.querySelectorAll<HTMLElement>("[data-drop]")
                      .forEach((n) => delete n.dataset.drop);
                  }}
                >
                  {snapshot && <small>{sourceLabel(group)}</small>}
                  {view.name}
                </button>
              );
            }),
          )}
          {clipboard && (
            <span className="view-tree-tip" role="status">
              {l("Copied", "已复制")} · {snapshot && sourceLabel(clipboard.group) + " · "}{clipboard.view.name}
            </span>
          )}
          {!action && error && <span role="alert">{error}</span>}
        </div>
      )}
      {menu &&
        groups.length > 0 &&
        createPortal(
          <div
            role="menu"
            className="tree-context view-tree-menu"
            ref={popup}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") {
                e.preventDefault();
                context(undefined);
                menu.button.focus();
              }
              if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                e.preventDefault();
                const buttons = Array.from(
                  e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"),
                );
                buttons[
                  (buttons.indexOf(document.activeElement as HTMLButtonElement) +
                    (e.key === "ArrowUp" ? -1 : 1) +
                    buttons.length) %
                    buttons.length
                ]?.focus();
              }
            }}
          >
            {picked ? (
              <>
                {item(l("Open", "打开"), () => open(picked), "Enter")}
                {item(l("Copy", "复制"), () => copy(picked), "Ctrl+C")}
                {item(
                  l("Paste", "粘贴"),
                  () => clipboard && duplicate(clipboard, true),
                  "Ctrl+V",
                  clipboard?.group !== picked.group,
                )}
                {item(l("Duplicate…", "创建副本…"), () => duplicate(picked), "Ctrl+D")}
                {item(l("Rename…", "重命名…"), () => ask(picked, "rename"), "F2")}
                {item(l("Export template…", "导出模板…"), () => exportView(picked), "JSON")}
                {!picked.group.source.saved && item(l("Export portable template…", "导出跨项目模板…"), () => exportView(picked, true), "JSON")}
                {item(l("Delete…", "删除…"), () => ask(picked, "delete"), "Delete")}
              </>
            ) : (
              groups.map((g) => (
                <div key={String(g.source.saved)}>
                  {snapshot && <strong>{sourceLabel(g)}</strong>}
                  {item(l("Create…", "新建…"), () => create(g))}
                  {item(
                    l("New from template…", "从模板新建…"),
                    () => {
                      upload.current = g;
                      file.current?.click();
                    },
                    "JSON",
                  )}
                  {!g.source.saved&&item(l("Local templates","本地模板库"),()=>openShelf({group:g}))}
                  {item(
                    l("Paste", "粘贴"),
                    () => clipboard && duplicate(clipboard, true),
                    "Ctrl+V",
                    clipboard?.group !== g,
                  )}
                </div>
              ))
            )}
          </div>,
          section.current?.closest(".ff-studio") ?? document.body,
        )}
      {shelf&&<TemplateShelf kind={shelf.group.type} close={()=>openShelf(undefined)}
        draft={shelf.text?{kind:shelf.group.type,name:shelf.name!,text:shelf.text}:undefined}
        pick={f=>void read(f,shelf.group)}/>}
      {action &&
        createPortal(
          <dialog
            ref={dialog}
            className="tree-command-dialog view-tree-dialog"
            aria-label={action.title}
            onCancel={(e) => {
              e.preventDefault();
              if (!saving) {
                fail("");
                prompt(undefined);
              }
            }}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const name=String(new FormData(e.currentTarget).get("name") ?? "").trim();
                if(action.exporting){
                  if(!name)return fail(l("Enter a file name.","请输入文件名。"));
                  return void download(action.exporting, name, action.portable);
                }
                if(action.template){
                  if(!review?.data)return;
                  return void save({...action,change:{kind:"import",settings:review.data.settings}},name);
                }
                if (newTable) return startDraft(action.group, name);
                void save(action,name);
              }}
            >
              <header>
                {action.title} · {sourceLabel(action.group)}
              </header>
              <div>
                {deleting ? (
                  <>
                    <strong>{action.name}</strong>
                    <p>
                      {l(
                        "Linked reports will lose this view. Sample data is unchanged.",
                        "报告将无法再引用该视图。样本数据不受影响。",
                      )}
                    </p>
                  </>
                ) : (
                  <label>
                    {action.exporting ? l("File name", "文件名") : l("Name", "名称")}
                    <input name="name" disabled={saving} defaultValue={action.name} autoFocus required maxLength={64} />
                    {action.exporting && <small>{action.portable ? ".template.json" : ".json"}</small>}
                  </label>
                )}
                {(action.portable||action.template)&&<div className="view-template">
                  <small>{l("Includes labels and formulas. Search, row selection and tube choices reset.",
                    "保留标签和公式，重置搜索、行选择与管号。")}</small>
                  {!!exportingNames.length&&<details open data-template-slots="">
                    <summary>{l("Names replaced by numbers","名称将替换为编号")}</summary>
                    {exportingNames.map(name=><div key={name}>{name}</div>)}
                  </details>}
                  {action.template?.usePlate&&<label>{l("Target plate","目标孔板")}
                    <select value={plate} onChange={e=>{fail("");selectTargets({});choosePlate(e.target.value)}} disabled={saving}>
                      <option value="">{l("Choose…","请选择…")}</option>
                      {plateNames(action.group.source.samples).map(name=><option key={name} value={name}>{name}</option>)}
                    </select>
                  </label>}
                  <BatchTemplateTargets targets={review?.targets} selected={selectedTargets} disabled={saving} l={l}
                    change={values=>{fail("");selectTargets(values)}}/>
                  {review?.error&&<p role="alert">{review.error}</p>}
                  {review?.data&&<details>
                    <summary>{l("Target samples","目标样本")} · {review.data.samples} / {l("Gates","门")} · {review.data.bindings.gates.length} / {l("Channels","通道")} · {review.data.bindings.channels.length}</summary>
                    {review.data.bindings.gates.map(path=><div key={JSON.stringify(path)}>{path.join(" › ")}</div>)}
                    {review.data.bindings.channels.map(([channel,marker])=><div key={channel}>{[channel,marker].filter(Boolean).join(" · ")}</div>)}
                    <p>{review.data.names.join(" / ")}</p>
                  </details>}
                </div>}
                {newTable ? <p>{l("Drafts save on close after adding columns or setting rows.", "草稿添加列或设置行后，关闭时保存。")}</p>
                  : !action.exporting&&!action.group.model.persistent && <p>{action.group.model.project
                    ? l("Included in project JSON", "随项目 JSON 保存") : l("This session only", "仅本次会话")}</p>}
                {error && <p role="alert">{error}</p>}
              </div>
              <footer>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    fail("");
                    prompt(undefined);
                  }}
                >
                  {l("Cancel", "取消")}
                </button>
                {action.portable&&<button type="button" disabled={saving} onClick={e=>{
                  const name=String(new FormData(e.currentTarget.form!).get("name")??"").trim();
                  if(!name)return fail(l("Enter a file name.","请输入文件名。"));
                  void download(action.exporting!, name, true, true);
                }}>{l("Save locally…","存到模板库…")}</button>}
                {newTable && <button type="button" disabled={saving} onClick={e => {
                  const form = e.currentTarget.form!;
                  if (form.reportValidity()) void save(action, String(new FormData(form).get("name") ?? ""));
                }}>{l("Save and open", "保存并打开")}</button>}
                <button type="submit" disabled={saving||!!action.template&&!review?.data}
                  title={newTable ? l("Close to save added columns or row settings", "添加列或配置行后，关闭时保存") : undefined}>
                  {action.exporting?l("Export","导出"):action.template?l("Create","新建"):deleting ? l("Delete", "删除") :
                    newTable ? l("Open draft", "打开草稿") : action.change.kind === "create" ? l("Save and open", "保存并打开") : l("Save", "保存")}
                </button>
              </footer>
            </form>
          </dialog>,
          section.current?.closest(".ff-studio") ?? document.body,
        )}
    </section>
  );
}
