import { askConfirmation } from "./ask-confirmation";
import { readReportCatalogs, type ReportTablesOptions } from "./ReportTables";
import { localReportLinks, modelName } from "./ReportLinkDialog";
import { reportFits } from "./report-analysis";
import type { StoredFit } from "./fit-record";
import { hasResults, type Catalog, type ResultRow, type ScopeResults } from "./scope-linked";
import { spilloverLinks, spilloverSources } from "./report-spillover";
import { matrixDetail, sameTarget, type LinkTarget } from "./report-link";
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, FileText } from "lucide-react";
import type { Workspace } from "./types";
import {
  builtInOptions,
  clearOptionDefault,
  knownOptionKey,
  loadOptionDefault,
  optionDefaultRevision,
  planAllOptions,
  sampleOptionId,
  saveOptionDefault,
} from "./report-preferences";
import type { ScopeOptions } from "./scope-layout";
import { scopeMembers, type ScopeTube } from "./scope-transfer";
import { fileScope, nextTreeCopy, type ScopeTools } from "./scope-tree";
import {
  archiveBook,
  readBook,
  scopeHistory,
  defaultDoc,
  updateScopeBook,
  travelScopes,
  scopeSource,
  importScopeSource,
  planScopes,
  matchTubes,
  type TubeChoices,
  scopeTitle,
  type ScopeArchive,
  type ScopeHistory,
  type ScopeSource,
  type ScopeDoc,
} from "./scope-book";
import "./styles/ReportTools.css";
import "./styles/ScopeReport.css";

export type RequestReport = { audit?: import("./NcfAudit").FileAuditSource; key: string; print: boolean | "pdf"; insert?: import("./report-insert").ReportInsert };
type Props = {
  tables: ReportTablesOptions;
  fitRecords: readonly StoredFit[];
  workspace?: Workspace | null;
  well?: string;
  zh: boolean;
  open: (request: RequestReport | undefined) => void;
  notify: (message: string) => void;
  fail: (message: string) => void;
  validate: (archive?: ScopeArchive) => void;
};
type Pending = ReturnType<typeof planScopes> & {
  source?: ScopeSource;
  links?: ScopeResults;
  fresh?: () => boolean;
  w: Workspace;
  before: ScopeHistory;
  well?: string;
  error?: string;
  accept?: (doc: ScopeDoc) => void;
};
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function assignments(rows: Pending["rows"]) {
  const choices = new Map<string, ReadonlyMap<string, string>>();
  for (const row of rows) if (row.choices) choices.set(row.key, row.choices);
  return choices;
}

const tubeLabel = (t: ScopeTube) => "#" + (t.index + 1) + " · " + t.name;

function TubeMapping({ tubes, targets, choices, results, select, update, zh }: {
  results?: ResultRow[];
  select: (slot: string,value?: LinkTarget) => void;
  tubes: readonly ScopeTube[];
  targets: readonly ScopeTube[];
  choices: ReadonlyMap<string, string>;
  update: (choices: ReadonlyMap<string, string>) => void;
  zh: boolean;
}) {
  const l = (en: string, cn: string) => zh ? cn : en;
  const used = new Set<string>(), repeated = new Set<string>();
  for (const target of choices.values()) {
    if (used.has(target)) repeated.add(target);
    used.add(target);
  }
  // Large file reports should not mount an entire plate of options per row.
  const [expanded, expand] = useState<string>();
  const large = tubes.length * targets.length > 4_096;
  const byId = new Map(targets.map(t => [t.id, t]));
  return (
    <div className="sr-map">
      <div className="sr-map-actions">
        <span>{l("Source → target", "来源管 → 目标管")}</span>
        <button data-map-mode="name" title={l("Match unique names", "仅匹配唯一同名管")}
          onClick={() => update(matchTubes(tubes, targets, "name"))}>{l("By name", "按名称")}</button>
        <button data-map-mode="order" onClick={() => update(matchTubes(tubes, targets, "order"))}>
          {l("By order", "按顺序")}
        </button>
      </div>
      {tubes.map(tube => {
        const id = choices.get(tube.id) ?? "";
        const selected = byId.get(id);
        const label = tubeLabel(tube);
        const options = large && expanded !== tube.id ? (selected ? [selected] : []) : targets;
        return (
          <Fragment key={tube.id}><label>
            <span title={label}>{label}</span>
            <span aria-hidden="true">→</span>
            <select data-map-source={tube.id} aria-label={label}
              aria-invalid={!selected || repeated.has(id)}
              title={selected ? tubeLabel(selected) + " · " + id : l("Choose a target sample", "请选择目标管")}
              onFocus={() => expand(tube.id)} onPointerDown={() => expand(tube.id)}
              value={id} onChange={e => update(new Map(choices).set(tube.id, e.target.value))}>
              <option value="">{l("Select sample…", "选择目标管…")}</option>
              {options.map(t => <option key={t.id} value={t.id}>{tubeLabel(t)}</option>)}
            </select>
          </label>
          {results?.filter(r=>r.source===tube.id).map(({id:slot,slot:{description:d},candidates,pick})=>{
            const detail = d.kind==="fit" ? [modelName(d.model,zh),d.parameter,d.marker,...d.path].filter(Boolean).join(" · ") :
              d.kind==="matrix" ? matrixDetail(d,zh) : l("Linked table","链接表");
            return <label key={slot} data-result-kind={d.kind}>
              <span title={d.name+" · "+detail}>{d.name}<small>{detail}</small></span>
              <span aria-hidden="true">→</span>
              <select aria-invalid={!pick} disabled={!candidates.length || repeated.has(id)}
                value={pick ? candidates.indexOf(pick) : ""} title={pick?.label}
                onChange={e=>select(slot,e.currentTarget.value===""?undefined:candidates[Number(e.currentTarget.value)])}>
                <option value="">{!selected ? l("Select sample first","先选择样本") :
                  !candidates.length ? l("No match","无匹配") :
                  d.kind==="matrix" ? l("Choose matrix…","选择矩阵…") : d.kind==="fit" ? l("Choose fit…","选择拟合…") : l("Choose table…","选择链接表…")}</option>
                {candidates.map((t,i)=><option key={i} value={i} title={t.label}
                  disabled={results.some(r=>r.source===tube.id && r.id!==slot && r.pick && sameTarget(r.pick,t))}>
                  {candidates.length>1 ? (i+1)+" · " : ""}{t.description.name}</option>)}
              </select>
            </label>;
          })}</Fragment>
        );
      })}
    </div>
  );
}

function Confirm({
  pending,
  zh,
  assign,
  select,
  embed,
  apply,
  cancel,
}: {
  pending: Pending;
  embed:(enabled:boolean)=>void;
  select: (key:string, slot:string, value?:LinkTarget)=>void;
  assign: (key: string, choices: ReadonlyMap<string, string>) => void;
  zh: boolean;
  apply: () => void;
  cancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  const l = (en: string, cn: string) => (zh ? cn : en);
  const { source, rows, next, error } = pending;
  const tables=rows.flatMap(row=>row.results?.flatMap(r=>r.pick?.kind==="table"?[r.pick]:[]) ?? []);
  const tubes = source && "tubes" in source ? source.tubes : [];
  const names = new Set<string>(), repeated = new Set<string>();
  for (const { name } of rows) {
    if (names.has(name)) repeated.add(name);
    names.add(name);
  }
  return createPortal(
    <dialog
      ref={ref}
      className="ff-preferences report-transfer scope-preview"
      aria-labelledby="sr-confirm"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={cancel}
    >
      <header>
        <strong id="sr-confirm">
          {source ? l("Apply report template", "套用报告模板") : l("Reset report layouts", "恢复自动报告")}
        </strong>
        <button aria-label={l("Close", "关闭")} onClick={cancel}>
          <X size={14} />
        </button>
      </header>
      <div className="rt-content">
        <div className="rt-source">
          <FileText size={14} />
          <b title={source?.name}>{source?.name ?? l("Default layout", "默认版式")}</b>
          <span>{source && !("options" in source) ? l("Manual", "手动") : l("Automatic", "自动")}</span>
        </div>
        <div className="rt-scroll">
          {rows.map(row => (
            <section key={row.key} data-report-target={row.key}>
              <div className="sr-destination">
                <strong title={row.name + " · " + row.key}>
                  {row.name}{repeated.has(row.name) ? " · " + row.key : ""}
                </strong>
                {row.automatic ? (
                  <span>{l("Generate from current samples", "按当前样本重新生成")}</span>
                ) : row.pages !== undefined && (
                  <span>{row.pages} {l("pages", "页")} · {tubes.length} {l("samples", "管")}
                    {!!row.extra && " · " + row.extra + " " + l("not referenced", "管未引用")}
                  </span>
                )}
              </div>
              {row.targets && row.choices && tubes.length > 0 && (
                <TubeMapping tubes={tubes} targets={row.targets} choices={row.choices} zh={zh}
                  results={row.results} select={(slot,value)=>select(row.key,slot,value)}
                  update={choices => assign(row.key, choices)} />
              )}
              {row.error && <div role="alert">{row.error}</div>}
            </section>
          ))}
        </div>
        {tables.length>0 && <label className="sr-embed">
          <input type="checkbox" className="sr-keep-settings" checked={!!pending.links?.embed}
            onChange={e=>embed(e.currentTarget.checked)}/>
          {l("Save table settings with project","表设置随项目保存")}
          <small>{pending.links?.embed ? l("Independent copy","独立副本") :
            tables.some(t=>t.temporary) ? l("Linked for this session only","链接仅本次有效") :
            l("Linked view","随视图更新")}</small>
        </label>}
        {source?.staticContent && (
          <p>
            {l(
              "Review fixed text and images. They carry over unchanged.",
              "请核对原样保留的固定文字和插图。",
            )}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        {next && !error && (
          <p>
            {l(
              "Replaces the selected layouts. Sample analyses stay unchanged.",
              "将替换所列报告版式，样本分析保持不变。",
            )}
          </p>
        )}
      </div>
      <footer>
        <button className="sr-cancel rt-cancel" onClick={cancel}>
          {l("Cancel", "取消")}
        </button>
        <button className="sr-apply rt-apply" disabled={!next || !!error} onClick={apply}>
          {l("Apply", "应用")} ({rows.length})
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}

export function useScopeTools({ workspace: w, well, open, zh, notify, fail, validate, tables, fitRecords }: Props) {
  const [books, replace] = useState(() => new Map<string, ScopeHistory>());
  const [empty] = useState(() => scopeHistory());
  const state = books.get(well ?? "") ?? empty;
  const set = (value: ScopeHistory, key = well ?? "") => replace((old) => new Map(old).set(key, value));
  const [lastCopy, put] = useState<{ order: number; clip?: ScopeSource }>();
  const clipboard = lastCopy?.clip;
  const [pending, ask] = useState<Pending>();
  const [feedback, say] = useState("");
  const live = useRef({ w, state, well, fitRecords, tables });
  const revision = useRef(0);
  useLayoutEffect(() => {
    live.current = { w, state, well, fitRecords, tables };
  });
  useLayoutEffect(()=>{
    const invalidate=()=>{
      revision.current++;
      ask(p=>p?.links ? {...p,error:missing} : p);
    };
    const storage=(e:StorageEvent)=>{ if(!e.key || /^[0-9a-f]{64}$/.test(e.key)) invalidate(); };
    window.addEventListener("flowforge-batch-views",invalidate);
    window.addEventListener("storage",storage);
    return ()=>{
      revision.current++;
      window.removeEventListener("flowforge-batch-views",invalidate);
      window.removeEventListener("storage",storage);
    };
  },[zh]);
  const archive = useMemo(() => (w ? archiveBook(w, state.docs) : undefined), [w, state.docs]);
  const l = (en: string, cn: string) => (zh ? cn : en);
  const missing = l("Report sources changed. Reopen the report.", "报告来源已变化，请重新打开。");
  const output = (msg: string) => {
    if (document.querySelector("dialog.sample-report[open]")) say(msg);
    else notify(msg);
  };
  function check(before: ScopeHistory, next: ScopeHistory) {
    if (!w || live.current.w !== w || live.current.well !== well || live.current.state !== before)
      throw Error(missing);
    for (const key of new Set([...before.docs.keys(), ...next.docs.keys()])) {
      if (next.docs.get(key) === before.docs.get(key)) continue;
      if (sampleOptionId(key) !== undefined ? !knownOptionKey(w, key) : !scopeMembers(w, key).length)
        throw Error(missing);
    }
    const saved = archiveBook(w, next.docs);
    try {
      validate(saved);
    } catch {
      throw Error(
        l(
          "Project settings exceed 1 MiB. Reduce report images or saved views.",
          "项目设置超过 1 MiB，请缩小插图或减少视图。",
        ),
      );
    }
  }
  function commit(before: ScopeHistory, next: ScopeHistory) {
    check(before, next);
    set(next);
    say("");
  }
  const defaults = useRef(new Map<string, ScopeOptions>());
  const version = useRef(optionDefaultRevision());
  function readDefault(key: string) {
    const revision = optionDefaultRevision();
    if (version.current !== revision) {
      defaults.current.clear();
      version.current = revision;
    }
    const kind = sampleOptionId(key) !== undefined ? "sample" : key === fileScope ? "file" : "specimen";
    if (!defaults.current.has(kind)) defaults.current.set(kind, loadOptionDefault(key));
    return defaults.current.get(kind)!;
  }
  async function saveDefault(key: string, options: ScopeOptions, manual: boolean, reset = false, current?: () => boolean) {
    try {
      if (reset) {
        const before = JSON.stringify(loadOptionDefault(key));
        if (!await askConfirmation(
          l("Clear the saved default for new reports of this type?", "清除这类新报告保存的默认设置？"),
          { zh, title: l("Restore defaults", "恢复出厂默认值"), action: l("Restore", "恢复"), danger: true },
        )) return;
        if (live.current.w !== w || live.current.well !== well || live.current.state !== state ||
            (current && !current())) throw Error(missing);
        if (JSON.stringify(loadOptionDefault(key)) !== before)
          throw Error(l("Defaults changed elsewhere. Review and retry.", "默认设置已变更，请核对后重试。"));
        clearOptionDefault(key);
      } else saveOptionDefault(key, options, manual, zh);
      defaults.current.clear();
      say(
        reset
          ? l("Factory default restored", "已恢复出厂默认值")
          : l("Default saved for this report type in this browser", "本浏览器已记住此类报告的默认值"),
      );
      return true;
    } catch (e) {
      say(message(e));
    }
  }
  const read = (key: string): ScopeDoc => state.docs.get(key) ?? { options: readDefault(key) };
  async function applyAll(key: string, draft: ScopeDoc, manual: boolean, current?: () => boolean) {
    try {
      if (!w) throw Error(missing);
      const revision = optionDefaultRevision();
      const changes = planAllOptions(w, state.docs, key, draft, manual, !!well, zh, readDefault);
      const next = updateScopeBook(state, changes);
      check(state, next);
      const description = manual
        ? l("Apply plot labels and titles only?", "仅应用图标题和门标签设置？")
        : l(
            "Apply these options to all reports? Manual layouts are preserved.",
            "将选项应用到全部报告？已有手动排版会保留。",
          );
      const count = l("Reports", "报告") + " · " + changes.size;
      if (!await askConfirmation(description + "\n" + count, {
        zh, title: l("Apply report options", "应用报告选项"), action: l("Apply to all", "应用到全部"),
      })) return false;
      if (revision !== optionDefaultRevision() || (current && !current())) throw Error(missing);
      commit(state, next);
      say(l("Options applied", "已应用报告选项") + " · " + changes.size);
      return next.docs.get(key);
    } catch (e) {
      say(message(e));
      return false;
    }
  }
  function guard(key: string) {
    if (
      !w ||
      live.current.w !== w ||
      (sampleOptionId(key) !== undefined ? !knownOptionKey(w, key) : !scopeMembers(w, key).length)
    )
      throw Error(missing);
    return w;
  }
  function change(key: string, doc: ScopeDoc) {
    try {
      guard(key);
      // Pin an explicit factory layout even if this browser has a different default.
      const pin = (!!well && key===fileScope) || readDefault(key) !== builtInOptions(key);
      commit(state, updateScopeBook(state, new Map([[key, pin ? { ...doc, pinned: true } : doc]])));
      return true;
    } catch (e) {
      output(message(e));
      return false;
    }
  }
  // Catalogs are metadata only. Read them lazily for linked templates,
  // once per destination, and reject changes while the picker is open.
  function freshness() {
    const at=revision.current;
    return ()=>revision.current===at && live.current.state===state && live.current.w===w &&
      live.current.well===well && live.current.fitRecords===fitRecords &&
      live.current.tables.session===tables.session && live.current.tables.scope===tables.scope;
  }
  async function catalog(key:string, fresh:()=>boolean,doc?:ScopeDoc):Promise<Catalog> {
    if(!w || !fresh()) throw Error(missing);
    const samples=scopeMembers(w,key);
    if(!samples.length) return new Map();
    const ids=new Set(samples.map(s=>s.id));
    const scope={...w,samples,plot_views:w.plot_views.filter(v=>ids.has(v.sample_id))};
    const catalogs=await readReportCatalogs(scope,{...tables,snapshot:undefined},fitRecords,l,fresh,key);
    if(!fresh()) throw Error(missing);
    const items=doc?.manual?.pages.flat() ?? [];
    const sources=key==="@file" ? spilloverSources(w,samples).sources : [];
    return new Map(samples.map(s=>[s.id,[...localReportLinks(s,reportFits(s,fitRecords,zh),{catalogs,l},
      items.flatMap(item=>item.ownerId===s.id && item.table?.settings ? [item.table] : [])), ...spilloverLinks(sources,s.id,zh)]]));
  }
  async function linkedSource(key:string,doc:ScopeDoc) {
    const fresh=freshness();
    const result=await catalog(key,fresh,doc);
    if(!fresh()) throw Error(missing);
    return scopeSource(guard(key),key,doc,zh,result);
  }
  const latestCopy=useRef(0);
  async function copy(key: string, doc = read(key)) {
    const order = latestCopy.current = nextTreeCopy();
    try {
      const clip=hasResults(doc.manual) ? await linkedSource(key,doc) : scopeSource(guard(key), key, doc, zh);
      if(order!==latestCopy.current) return;
      put({ order, clip });
      output(l("Report template copied", "报告模板已复制") + " · " + scopeTitle(w!, key, zh));
    } catch (e) {
      if(order!==latestCopy.current) return;
      put({ order });
      output(message(e));
    }
  }
  async function exportFile(key: string, doc = read(key)) {
    try {
      const workspace = guard(key);
      const raw = (hasResults(doc.manual) ? await linkedSource(key,doc) : scopeSource(workspace, key, doc, zh)).raw;
      const a = document.createElement("a");
      const url = URL.createObjectURL(new Blob([raw], { type: "application/json" }));
      a.href = url;
      a.download =
        scopeTitle(workspace, key, zh)
          .replace(/[\\/:*?"<>|]/g, "_")
          .slice(0, 80) +
        (key === fileScope ? ".file" : ".specimen") +
        ".report.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e) {
      output(message(e));
    }
  }
  const serial = useRef(0);
  async function prepare(keys: string[], source?: ScopeSource, accept?: Pending["accept"], choices?: TubeChoices,
    links?:ScopeResults, fresh=freshness()) {
    const request=++serial.current;
    if(!fresh()) return output(missing);
    if (source && "plan" in source && !links) {
      const catalogs=new Map<string,Catalog>();
      try {
        for(const key of new Set(keys)){
          if (request!==serial.current) return;
          if (key!==source.sourceId || keys.length===1) catalogs.set(key,await catalog(key,fresh));
        }
      } catch(e) { if(request===serial.current) output(message(e)); return; }
      if(request!==serial.current) return;
      const tables=[...catalogs.values()].flatMap(c=>[...c.values()].flat()).filter(t=>t.kind==="table");
      links={catalogs,choices:new Map(),embed:tables.some(t=>t.temporary)};
    }
    if(links && !fresh()) return ask(p=>p ? {...p,error:missing}:p);
    if (!w || live.current.w !== w || live.current.well !== well || live.current.state !== state)
      return output(missing);
    const plan = planScopes(w, state, keys, source, zh, choices,links);
    if (!plan.rows.length) return output(l("No reports to change.", "没有需要更改的报告。"));
    let error;
    try {
      if (plan.next) check(state, plan.next);
    } catch (e) {
      error = message(e);
    }
    ask({ ...plan, w, well, before: state, source, error, accept, links, fresh:links?fresh:undefined });
  }
  function assign(key: string, choices: ReadonlyMap<string, string>) {
    if (!pending || pending.w !== w || pending.well !== well || pending.before !== state)
      return ask(pending && { ...pending, error: missing });
    const row=pending.rows.find(r=>r.key===key)!;
    const selections=new Map(pending.links?.choices);
    const active=new Map(selections.get(key));
    for(const result of row.results ?? []) {
      if(row.choices?.get(result.source)!==choices.get(result.source)) active.delete(result.id);
    }
    selections.set(key,active);
    prepare(pending.rows.map(r => r.key), pending.source, pending.accept, assignments(pending.rows).set(key, choices),
      pending.links && {...pending.links,choices:selections},pending.fresh);
  }
  function embed(enabled:boolean) {
    if(!pending?.links || !pending.fresh?.()) return ask(p=>p && {...p,error:missing});
    prepare(pending.rows.map(r=>r.key),pending.source,pending.accept,assignments(pending.rows),
      {...pending.links,embed:enabled},pending.fresh);
  }
  function select(key:string,slot:string,value?:LinkTarget) {
    if(!pending?.links || !pending.fresh?.()) return ask(p=>p && {...p,error:missing});
    const selections=new Map(pending.links.choices);
    const active=new Map(selections.get(key));
    if(value) active.set(slot,value); else active.delete(slot);
    selections.set(key,active);
    prepare(pending.rows.map(r=>r.key),pending.source,pending.accept,assignments(pending.rows),
      {...pending.links,choices:selections},pending.fresh);
  }
  async function paste(keys: string[], from?: string, accept?: Pending["accept"]) {
    try {
      const clip = from ? (hasResults(read(from).manual) ? await linkedSource(from,read(from)) :
        scopeSource(guard(from), from, read(from), zh)) : clipboard;
      if (!clip) return output(l("Copy a specimen report first.", "请先复制标本报告。"));
      prepare(keys, clip, accept);
    } catch (e) {
      output(message(e));
    }
  }
  function importFile(keys: string[], accept?: Pending["accept"]) {
    const request=++serial.current;
    const fresh=freshness();
    const inp = document.createElement("input");
    inp.type = "file";
    inp.accept = "application/json,.json";
    inp.onchange = async () => {
      const file = inp.files?.[0];
      if (!file) return;
      try {
        if (file.size > 16_000_000) throw Error(l("Template too large", "模板文件过大"));
        const raw=await file.text();
        if(request!==serial.current) return;
        if(!fresh()) return output(missing);
        prepare(keys, importScopeSource(raw, file.name, zh), accept);
      } catch (e) {
        output(message(e));
      }
    };
    inp.click();
  }
  function travel(redo: boolean) {
    const next = travelScopes(state, redo);
    if (!next) return;
    try {
      commit(state, next);
      notify(
        redo ? l("Report change redone", "已重做报告更改") : l("Report change undone", "已撤销报告更改"),
      );
    } catch (e) {
      fail(message(e));
    }
  }
  function apply() {
    if (!pending?.next || pending.error) return;
    try {
      if (w !== pending.w || pending.well !== well || pending.before !== state) throw Error(missing);
      if (pending.fresh && !pending.fresh()) throw Error(missing);
      const { rows, accept } = pending;
      const { next } = planScopes(w, state, rows.map(r => r.key), pending.source, zh, assignments(rows),pending.links);
      if (!next) throw Error(missing);
      if (accept) {
        check(state, next);
        accept(next.docs.get(rows[0].key) ?? defaultDoc);
      } else {
        commit(state, next);
        notify(l("Reports updated", "已更新报告") + " · " + rows.length);
      }
      ask(undefined);
    } catch (e) {
      ask({ ...pending, error: message(e) });
    }
  }
  const tools: ScopeTools = {
    source: clipboard?.sourceId,
    copyOrder: lastCopy?.order,
    has: (key) => !!state.docs.get(key)?.manual,
    canPaste: clipboard?.kind === "specimen",
    canUndo: !!state.past.length,
    canRedo: !!state.future.length,
    open: (key, print = false, insert) => {
      try {
        guard(key);
        say("");
        open({ key, print, insert });
      } catch (e) {
        fail(message(e));
      }
    },
    copy: (key) => copy(key),
    exportFile: (key) => exportFile(key),
    reset: (keys) => prepare(keys),
    importFile: (keys) => importFile(keys),
    paste,
    undo: () => travel(false),
    redo: () => travel(true),
  };
  return {
    tools,
    readDefault,
    hasSaved: (key:string)=>state.docs.has(key),
    saveDefault,
    applyAll,
    archive,
    read,
    copy,
    exportFile,
    change,
    paste,
    importFile,
    feedback,
    say,
    canPaste: (key: string) => clipboard?.kind === (key === fileScope ? "file" : "specimen"),
    dialog: pending && <Confirm pending={pending} zh={zh} assign={assign} select={select} embed={embed} apply={apply} cancel={() => ask(undefined)} />,
    clear() {
      serial.current++;
      latestCopy.current=0;
      replace(new Map());
      defaults.current.clear();
      ask(undefined);
      put(undefined);
      say("");
      open(undefined);
    },
    restore(workspace: Workspace, raw: unknown, key?: string) {
      const { docs, skipped } = readBook(workspace, raw);
      if (key) for (const k of docs.keys()) if (sampleOptionId(k) === undefined && k !== fileScope) docs.delete(k);
      set(scopeHistory(docs), key ?? "");
      ask(undefined);
      put(undefined);
      say("");
      open(undefined);
      return skipped;
    },
  };
}
