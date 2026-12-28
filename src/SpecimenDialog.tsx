import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Folders, X } from "lucide-react";
import { useI18n } from "./i18n";
import { applySpecimenTemplates, previewSpecimenTemplates, exportTemplate } from "./bridge";
import { maxRows, plannedIssue, type BlankRow } from "./plate-plans";
import { maxTemplateBytes, type Mode } from "./template-file";
import type { Pairing, SpecimenReview } from "./specimen-bundle";
import { canCopyMatrix } from "./compensation-tree";
import { hierarchyPath } from "./experiment-hierarchy";
import type { Workspace } from "./types";
import type { PlateRun } from "./PlateWorkList";
import {
  readSpecimens, readSpecimenCopies, draftKeywords, type SpecimenDraft,
  replicateSpecimens,
  parseSpecimens,
  serializeSpecimens,
  specimenBlanks,
  specimenNames,
  specimenNodes,
  specimenPlan,
  specimenTargets,
  type SpecimenAction,
  type SpecimenClip,
  type SpecimenPlan,
  type SpecimenPreview,
} from "./specimen-template";
import "./styles/BlankDialog.css";
import "./styles/SpecimenDialog.css";

type Props = {
  workspace: Workspace;
  rows: BlankRow[];
  busy: boolean;
  run: PlateRun;
  action: SpecimenAction;
  bind: (clip:SpecimenClip)=>SpecimenClip;
  prepare: (clip:SpecimenClip,pairs:Pairing[])=>Promise<SpecimenReview>;
  close: () => void;
  validate: (next: BlankRow[]) => void;
  replace: (next: BlankRow[]) => void;
};
export default function SpecimenDialog(props: Props) {
  const { locale, diagnostic } = useI18n();
  const l = (en: string, zh: string) => (locale === "zh-CN" ? zh : en);
  const { workspace: w, rows, action: a } = useRef(props).current;
  const { busy, close, run } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const loading = a.kind === "load",
    saving = a.kind === "export",
    duplicate = a.kind === "duplicate";
  const workInsert = loading ? a.workInsert : undefined;
  const h = w.experiment_hierarchy;
  const node = h?.nodes.find((n) => n.id === a.node);
  const [drafts, setDrafts] = useState<SpecimenDraft[]>([]);
  const [notes, copyNotes] = useState(false);
  const parents = duplicate ? drafts.map(c => c.parent ?? undefined) : undefined;
  const multiplePaths = new Set(parents).size > 1;
  const group = parents ? (parents.every(id => id === parents[0]) ? parents[0] : undefined)
    : duplicate ? (node?.parent_id ?? undefined) : node?.kind === "group" ? node.id : undefined;
  const owner =
    !saving && !duplicate && node?.kind === "specimen" && !node.sample_ids.length ? node.id : undefined;
  const creating =
    !saving && (!!owner || duplicate || a.kind === "new" || (loading && node?.kind !== "specimen"));
  const applying = !saving && !creating;
  const canFollow=creating && !loading && !duplicate && !!(a.clip?.source||a.source);
  const [follow, setFollow]=useState(canFollow);
  const path = duplicate ? h?.nodes.find((n) => n.id === group) : node;
  const destination = multiplePaths ? l("Original groups","原组") : h && path ? hierarchyPath(h, path) : h?.name;
  const [clips, setClips] = useState<SpecimenClip[]>([]);
  const [names, setNames] = useState<string[]>([]);
  const [page, setPage] = useState(0);
  const [repeats, setRepeats] = useState("1");
  const [choice, choose] = useState(-1);
  const [file, filename] = useState("");
  const [pending, wait] = useState(!loading);
  const [failure, fail] = useState("");
  const [include, withKeys] = useState(false);
  const [rename, setRename] = useState(false);
  const [mode, setMode] = useState<Mode | "bundle">("replace");
  const [complete, setComplete] = useState<SpecimenReview>();
  const staged=useRef<SpecimenReview|undefined>(undefined);
  const mounted=useRef(false);
  function discard(){
    staged.current?.cancel();
    staged.current=undefined;
  }
  const full=mode==="bundle" && applying;
  const numbers=new Intl.NumberFormat(locale);
  const [mapping, map] = useState<Map<string, string>>(new Map());
  const [review, preview] = useState<{ plan: SpecimenPlan; result: SpecimenPreview }>();
  const stale = w !== props.workspace || rows !== props.rows;
  const locked = pending || busy || stale;
  const error = (e: unknown) => diagnostic(e instanceof Error ? e.message : String(e));
  const all = choice === -1;
  const chosen = useMemo<SpecimenDraft[]>(() => duplicate ? drafts : all ? clips : clips.slice(choice, choice + 1),
    [duplicate, drafts, all, clips, choice]);
  const templateClip = clips[all ? 0 : choice];
  const liveBundle=useMemo(()=>canFollow && templateClip ? props.bind(templateClip).bundle : undefined,
    [canFollow,templateClip,props.bind]);
  const canAll = creating && !owner;
  const sourceSize = chosen.reduce((sum, c) => sum + c.samples.length, 0);
  const maxCopies = sourceSize ? Math.floor((maxRows - rows.length) / sourceSize) : 0;
  const copies = canAll ? Number(repeats) : 1;
  const badCount = canAll && !!sourceSize && (!Number.isSafeInteger(copies) || copies < 1 || copies > maxCopies);
  const fieldBytes = useMemo(() => {
    if (!creating || (!include && !notes)) return 0;
    const encoder = new TextEncoder();
    const size = (v:unknown) => v ? encoder.encode(JSON.stringify(v)).length : 0;
    return chosen.reduce((total,c) => total + c.samples.reduce((n, s) =>
      n + size(include && draftKeywords(s)) + size(notes && s.note), 0), 0);
  }, [chosen, creating, include, notes]);
  const oversized = fieldBytes * copies > 1024 * 1024;
  const selected = useMemo(() => (!canAll || !sourceSize || badCount || copies === 1)
    ? chosen : replicateSpecimens(chosen, copies, rows.length), [chosen, copies, rows.length, badCount, canAll, sourceSize]);
  const ids = useMemo(() => creating ? selected.flatMap(c => c.samples.map(() => crypto.randomUUID())) : [], [creating, selected]);
  const current = selected[0];
  const count = selected.reduce((n, s) => n + s.samples.length, 0);
  const keys = chosen.some(c => c.samples.some(s => !!draftKeywords(s)));
  const hasNotes = duplicate && chosen.some(c => c.samples.some(s => !!s.note));
  const targets = useMemo(
    () =>
      applying && templateClip ? specimenTargets(w, specimenNodes(w, a.node, templateClip.source), templateClip) : [],
    [templateClip, a.node, w, applying],
  );
  const mapped = targets.map((t) => ({ ...t, index: mapping.get(t.id) ?? t.index }));
  const unassigned = mapped.filter((t) => !t.index).length;
  function edit() {
    discard();
    setComplete(undefined);
    preview(undefined);
    fail("");
  }
  function resetNames(data: SpecimenDraft[], index: number) {
    const sources = index === -1 ? data : data.slice(index, index + 1);
    setNames(specimenNames(w, rows, group, sources));
    setPage(0);
    setRepeats("1");
    choose(index);
  }
  function changeCount(value: string) {
    setRepeats(value);
    setPage(0);
    const n = Number(value);
    if (Number.isSafeInteger(n) && n > 0 && n <= maxCopies) {
      const next = specimenNames(w, rows, group, replicateSpecimens(chosen, n, rows.length));
      setNames(old => next.map((name, i) => old[i] ?? name));
    }
    edit();
  }
  function accept(data: SpecimenClip[]) {
    if((applying||canFollow) && !loading && !a.clip)data=data.map(props.bind);
    setMode(applying && data[0]?.bundle ? "bundle" : "replace");
    setClips(data);
    resetNames(data, !workInsert && (canAll || saving) ? -1 : 0);
    map(new Map());
    withKeys(!!workInsert);
    setRename(false);
    edit();
  }
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    mounted.current=true;
    let active = true;
    if (!loading) {
      const source = saving ? a.node : a.source;
      const read = duplicate
        ? readSpecimenCopies(w, rows, a, id => exportTemplate(id)).then(data => {
            if (!active) return;
            setDrafts(data);
            resetNames(data, -1);
            withKeys(true);
          })
        : (a.clip
          ? Promise.resolve([a.clip])
          : !source && !saving
            ? Promise.reject(Error("No specimen"))
            : readSpecimens(w, source, (id, names) => exportTemplate(id, undefined, names))
        ).then(data => { if (active) accept(data); });
      void read
        .catch((e) => {
          if (active) fail(error(e));
        })
        .finally(() => {
          if (active) wait(false);
        });
    }
    return () => {
      active = false;
      mounted.current=false;
      discard();
      d.close();
    };
  }, []);
  async function load(f?: File) {
    accept([]);
    filename(f?.name ?? "");
    if (!f) return;
    wait(true);
    try {
      if (f.size > maxTemplateBytes) throw Error("1.9 MB");
      accept(parseSpecimens(await f.text()));
    } catch {
      fail(
        l(
          "Select a CytoGlint specimen JSON file (≤1.9 MB).",
          "请选择 CytoGlint 标本模板 JSON 文件（≤1.9 MB）。",
        ),
      );
    } finally {
      wait(false);
    }
  }
  let issue = "",
    added: BlankRow[] = [];
  if (stale) issue = l("The workspace changed. Reopen this dialog.", "工作区已变更，请重新打开。");
  else if ((a.node && !node) || node?.control) issue = l("Unavailable destination.", "目标不可用。");
  else if (badCount) issue = maxCopies
    ? l("Enter 1–" + maxCopies + " copies.", "份数范围 1–" + maxCopies + "。")
    : l("No room for these samples.", "预排空间不足。");
  else if (oversized && notes) issue = l("Notes and keywords exceed 1 MiB. Reduce copies or omit fields.", "备注和关键字超过 1 MiB，请减少副本或取消勾选。");
  else if (oversized) issue = l("Keywords exceed 1 MiB. Reduce copies or omit keywords.", "关键字超过 1 MiB，请减少副本或取消勾选。");
  else if (current && creating) {
    try {
      added = specimenBlanks(selected, names, group, owner, include, ids, notes);
      if(follow && canFollow){
        const source=templateClip.source && h?.nodes.find(n=>n.id===templateClip.source);
        const current=liveBundle;
        if(!source||!templateClip.bundle||!("stamp" in templateClip.bundle)||!current||
          !("stamp" in current)||current.stamp!==templateClip.bundle.stamp){
          issue=l("Copy again or choose analysis only.","请重新复制或只保留分析。");
        }else{
          const byId=new Map(w.samples.map(s=>[s.id,s]));
          for(const [i,item] of added.entries()){
            const member=byId.get(source.sample_ids[i%source.sample_ids.length]);
            if(!member)throw Error("Missing source");
            const matrix=canCopyMatrix(member);
            item.follow={source:member.id,matrix,report:true,skipGroup:matrix&&!member.compensation_source_id&&!member.ordinary_source};
          }
        }
      }
      issue ||= plannedIssue(w, added, l, rows);
    } catch {
      issue = l("Choose distinct specimen names.", "请使用不同的标本名。");
    }
  } else if (current && applying) {
    if (full && templateClip.bundle && "error" in templateClip.bundle) issue=templateClip.bundle.error;
    else if (!mapped.length) issue = l("No other loaded specimens.", "没有其他已载入的标本。");
    else if (unassigned) issue = l("Choose a source for each sample.", "请为每个样本指定来源。");
  }
  const disabled = locked || !!issue || !current;
  const working = useRef(false);
  async function submit() {
    if (disabled || working.current) return;
    working.current = true;
    wait(true);
    fail("");
    try {
      if (saving) {
        const data = serializeSpecimens(clips, include);
        const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
        const anchor = document.createElement("a");
        anchor.download = "CytoGlint-specimens.json";
        anchor.href = url;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      } else if (workInsert && creating) {
        workInsert(added);
      } else if (creating) {
        const next = [...rows, ...added];
        props.validate(next);
        props.replace(next);
      } else if (mode==="bundle") {
        if(!complete){
          const candidate=await props.prepare(templateClip,mapped);
          if(!mounted.current){candidate.cancel();return;}
          staged.current=candidate;
          setComplete(candidate);
          return;
        }
        let message="";
        staged.current=undefined;
        const ok=await run(async()=>{
          try{return await complete.commit();}
          catch(e){message=error(e);throw e;}
        });
        if(!ok){
          complete.cancel();
          setComplete(undefined);
          fail(message||l("Review the specimen again.","请重新预览标本。"));
          return;
        }
      } else if (!review) {
        const plan = specimenPlan(templateClip, mapped, mode, include, rename);
        const result = await previewSpecimenTemplates(plan);
        if (
          result.rows.length !== mapped.length ||
          result.rows.some((r, i) => r.sample_id !== mapped[i].id)
        )
          throw Error("Unexpected specimen mapping");
        preview({ plan, result });
        return;
      } else {
        let message = "";
        const ok = await run(async () => {
          try {
            return await applySpecimenTemplates(review.plan);
          } catch (e) {
            message = error(e);
            throw e;
          }
        });
        if (!ok) {
          preview(undefined);
          fail(message || l("Cannot apply templates.", "无法套用模板。"));
          return;
        }
      }
      close();
    } catch (e) {
      fail(error(e));
    } finally {
      working.current = false;
      wait(false);
    }
  }
  const title = duplicate ? l("Duplicate specimen", "创建标本副本") : saving
    ? l("Export specimen template", "导出标本模板")
    : creating
      ? l("New from specimen template", "从模板新建标本")
      : l("Apply specimen template", "套用标本模板");
  const warning = failure || issue;
  const reviewed=!!review || !!complete;
  const action = saving
    ? l("Export", "导出")
    : creating
      ? l("Create", "创建")
      : reviewed
        ? l("Apply", "套用")
        : l("Preview", "预览");
  const dismiss = () => {
    if (!busy && !pending) close();
  };
  const pageSize = 32;
  const first = canAll ? page * pageSize : 0;
  const visible = canAll ? selected.slice(first, first + pageSize) : selected;
  let start = selected.slice(0,first).reduce((n, c) => n+c.samples.length, 0);
  return createPortal(
    <dialog
      ref={dialog}
      className="ff-preferences blank-dialog specimen-dialog"
      aria-labelledby="specimen-title"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
    >
      <header>
        <strong id="specimen-title">
          <Folders size={14} />
          {title}
        </strong>
        <span title={destination}>{destination}</span>
        <button disabled={busy || pending} aria-label={l("Close", "关闭")} onClick={dismiss}>
          <X size={14} />
        </button>
      </header>
      <fieldset className="bs-settings" disabled={locked}>
        {loading && (
          <label>
            {l("Template", "模板")}
            <span className="bs-picker">
              <span>{l("Choose file", "选择文件")}</span>
              <span>{file || "JSON"}</span>
              <input
                className="bs-file"
                type="file"
                accept=".json,application/json"
                onChange={(e) => {
                  void load(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </span>
          </label>
        )}
        {loading && clips.length > 1 && (
          <label>
            {l("Source", "来源")}
            <select
              value={choice}
              onChange={(e) => {
                resetNames(clips, Number(e.target.value));
                edit();
                map(new Map());
                if (!workInsert) withKeys(false);
                setRename(false);
              }}
            >
              {canAll && <option value={-1}>{l("All specimens", "全部标本")}</option>}
              {clips.map((s, i) => (
                <option key={i} value={i}>
                  {i + 1} · {s.name} ({s.samples.length})
                </option>
              ))}
            </select>
          </label>
        )}
        {current && (
          <>
            {canAll && <label>
              {l("Copies", "份数")}
              <input type="number" data-specimen-copies="" min="1" max={maxCopies}
                value={repeats} onChange={e => changeCount(e.target.value)} />
            </label>}
            <div className="bs-overview">
              <b>
                {selected.length === 1 ? current.name : selected.length + l(" specimens", " 个标本")} ·{" "}
                {count}
                {l(" samples", " 个样本")}
              </b>
              <span>
                {saving
                  ? l("No events", "不含事件")
                  : creating
                    ? l("Blank samples · no events", "空样本 · 不复制事件")
                    : mapped.length + l(" loaded targets", " 个已载入的目标样本")}
              </span>
            </div>
            {applying && (
              <label>
                {l("Paste", "粘贴")}
                <select
                  data-specimen-mode=""
                  value={mode}
                  onChange={(e) => {
                    setMode(e.target.value as Mode | "bundle");
                    edit();
                  }}
                >
                  {templateClip.bundle && <option value="bundle">{l("Analysis, compensation & reports","分析、补偿及报告")}</option>}
                  <option value="replace">{l("Replace plots and gates", "替换图与门")}</option>
                  <option value="match">{l("Match by name", "按名称匹配")}</option>
                  <option value="append">{l("Append", "追加")}</option>
                </select>
              </label>
            )}
            {canFollow && <label className="bs-check">
              <input type="checkbox" data-specimen-follow="" checked={follow}
                onChange={e=>{setFollow(e.target.checked);edit();}}/>
              {l("Review sample reports and compensation after filling","填入空样本后核对各管报告和补偿")}
            </label>}
            {hasNotes && (
              <label className="bs-check">
                <input data-specimen-notes="" type="checkbox" checked={notes}
                  onChange={e => { copyNotes(e.target.checked); edit(); }} />
                {l("Copy notes","复制备注")}
              </label>
            )}
            {keys && !full && (
              <div className="sp-options">
                <label className="bs-check">
                  <input
                    data-specimen-keys=""
                    type="checkbox"
                    checked={include}
                    onChange={(e) => {
                      withKeys(e.target.checked);
                      edit();
                    }}
                  />
                  {l("User keywords", "自定义关键字")}
                </label>
                {include && applying && (
                  <label className="bs-check">
                    <input
                      data-specimen-rename=""
                      type="checkbox"
                      checked={rename}
                      onChange={(e) => {
                        setRename(e.target.checked);
                        edit();
                      }}
                    />
                    {l("Rename conflicts", "重名时加序号")}
                  </label>
                )}
                {include && applying && !rename && <span>{l("Skip conflicts", "跳过重名")}</span>}
              </div>
            )}
            {complete && <div className="sp-summary" data-specimen-report="">
              <span>{l("Specimen reports","标本报告")} × {complete.specimens}</span>
              <span>{complete.pages ? complete.pages+l(" pages each"," 页 / 份") : l("Automatic","自动排版")}</span>
              {complete.fixed && <small>{l("Check fixed labels and images.","请核对固定文字和图片。")}</small>}
            </div>}
            {applying && (
              <div className="sp-columns">
                <strong>{l("Target", "目标")}</strong>
                <strong>{l("Source", "来源")}</strong>
              </div>
            )}
            {canAll && selected.length > pageSize && (
              <div className="sp-options">
                <button type="button" disabled={!page} onClick={()=>setPage(page-1)}>{l("Previous","上一页")}</button>
                {first+1}–{first+visible.length} / {selected.length}
                <button type="button" disabled={first+visible.length>=selected.length} onClick={()=>setPage(page+1)}>{l("Next","下一页")}</button>
              </div>
            )}
            <div className="sp-list" key={page}>
              {applying
                ? mapped.map((t, i) => {
                    const r = review?.result.rows[i];
                    const incoming=complete?.rows[i];
                    const prev=incoming && w.samples.find(s=>s.id===t.id);
                    const slot = t.index ? templateClip.samples[Number(t.index)] : undefined;
                    return (
                      <section key={t.id}>
                        {mapped[i - 1]?.path !== t.path && <b>{t.path}</b>}
                        <div className="sp-columns">
                          <span title={t.id}>{t.name}</span>
                          <select
                            data-specimen-target={t.id}
                            aria-label={t.path + " / " + t.name}
                            value={t.index}
                            onChange={(e) => {
                              map(new Map(mapping).set(t.id, e.target.value));
                              edit();
                            }}
                          >
                            <option value="">{l("Select…", "选择…")}</option>
                            {templateClip.samples.map((slot, j) => (
                              <option key={j} value={j}>
                                {j + 1} · {slot.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        {incoming && prev && <div className="sp-diff" data-specimen-bundle={t.id}>
                          <small>
                            {l("Plots ","图 ")}{prev.plots.length} → {incoming.plots} · {l("Gates ","门 ")}{prev.gates.length} → {incoming.gates}
                            {" · "}{numbers.format(incoming.events)}{l(" events"," 个事件")}
                          </small>
                          <small>
                            {incoming.matrix ? l("Matrix ","矩阵 ")+incoming.matrix+" × "+incoming.matrix : l("No matrix","无补偿矩阵")}
                            {" · "}{l("Sample report ","样本报告 ")}{incoming.pages}{l(" pages"," 页")}
                          </small>
                        </div>}
                        {!full && include && slot?.template.version === 3 && (
                          <small>
                            {Object.entries(slot.template.keywords)
                              .map(([k, v]) => k + " = " + v)
                              .join(" · ")}
                          </small>
                        )}
                        {r && (
                          <div className="sp-diff" data-specimen-result={t.id}>
                            <small>
                              {l("Plots ", "图 ")}
                              {r.plots_before} → {r.plots_after} · {l("Gates ", "门 ")}
                              {r.gates_before} → {r.gates_after}
                            </small>
                            {r.label_mismatches.map((m) => (
                              <small className="sp-caution" key={m.channel}>
                                {m.channel} · {l("Source", "来源")} {m.source_label} ≠ {l("target", "目标")}{" "}
                                {m.target_label}
                              </small>
                            ))}
                            {r.gain_changes?.map((g) => (
                              <small className="sp-caution" key={g.channel}>
                                {g.channel} · {l("Gain", "增益")} {+g.before.toPrecision(5)} →{" "}
                                {+g.after.toPrecision(5)}
                              </small>
                            ))}
                            {r.keyword_changes?.length ? (
                              <small>
                                {r.keyword_changes
                                  .map((k) => k.key + " → " + (k.after ?? l("skip", "跳过")))
                                  .join(" · ")}
                              </small>
                            ) : null}
                          </div>
                        )}
                      </section>
                    );
                  })
                : visible.map((c, i) => {
                    const j = first + i;
                    const offset = start;
                    const parent = multiplePaths && h?.nodes.find(n => n.id === c.parent);
                    start += c.samples.length;
                    return (
                      <section key={j}>
                        {multiplePaths && <small>{parent && h ? hierarchyPath(h,parent) : h?.name}</small>}
                        {creating && !owner ? (
                          <label className="sp-columns">
                            {l("New specimen", "新标本")}
                            <input
                              data-specimen-name=""
                              value={names[j] ?? ""}
                              onChange={(e) => {
                                setNames(names.map((n, index) => (index === j ? e.target.value : n)));
                                edit();
                              }}
                            />
                          </label>
                        ) : (
                          <b>{c.name}</b>
                        )}
                        {c.samples.map((s, k) => (
                          <div key={k} data-pending-slot={s.pending || undefined}>
                            <div className="bs-member">
                              {added[offset + k]?.name ?? s.name}
                              <span>
                                {s.pending && l("Pending · ", "预排 · ")}
                                {s.template ? <>
                                  {s.template.plots.length}
                                  {l(" plots", " 图")} · {s.template.gates.length}
                                  {l(" gates", " 门")}
                                  {s.template.post_gain && l(" · gain", " · 增益")}
                                </> : l("No plots","无图")}
                              </span>
                            </div>
                            {include && !oversized && draftKeywords(s) && (
                              <small>
                                {Object.entries(draftKeywords(s)!)
                                  .map(([key, v]) => key + " = " + v)
                                  .join(" · ")}
                              </small>
                            )}
                          </div>
                        ))}
                      </section>
                    );
                  })}
            </div>
          </>
        )}
      </fieldset>
      <footer>
        <span role={warning ? "alert" : "status"}>
          {warning ||
            (pending
              ? l("Working…", "处理中…")
              : complete
                ? l("Events retained. Undo before the next edit.","保留事件。下次编辑前可整批撤销。")
              : review
                ? l("Review changes before applying.", "请核对变更。")
                : !current
                  ? ""
                  : saving
                    ? l("Includes display names.", "包含显示名称。")
                    : creating
                      ? l("Fill later from the tree.", "稍后在树中填入。")
                      : l("Events stay unchanged.", "原始事件保持不变。"))}
        </span>
        <button className="bs-cancel" disabled={busy || pending} onClick={dismiss}>
          {l("Cancel", "取消")}
        </button>
        <button
          className="bs-confirm"
          data-specimen-preview={applying && !reviewed ? "" : undefined}
          data-specimen-submit={applying && !reviewed ? undefined : ""}
          disabled={disabled}
          onClick={() => void submit()}
        >
          {action}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}
