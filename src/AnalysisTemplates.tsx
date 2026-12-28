import { WorkspaceGroupDialog } from "./GroupGates";
import { TemplateShelf } from "./TemplateShelf";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Download, Files, FolderOpen, Save, X } from "lucide-react";
import { exportTemplate, previewTemplate, importTemplate } from "./bridge";
import {
  parseTemplate,
  parseTemplateFile,
  selectedTemplate,
  exportTemplateSet,
  maxTemplateBytes,
  type AnalysisTemplate,
  type AnalysisMode as Mode,
  type TemplateAction,
  type TemplatePlan,
  type TemplatePreview,
} from "./template-file";
import type { Sample, Workspace } from "./types";
import { formatFieldValue } from "./display-number";
import { translateDiagnostic } from "./i18n-core";
import { matchesSwitchPreview } from "./template-drop";
import { matchesPlotPreview, plotProblem } from "./plot-template";
import { hierarchyPath } from "./experiment-hierarchy";
import { distributionIssue, distributionTargets, matchesDistribution } from "./sample-distribution";
import "./styles/AnalysisTemplates.css";

const noNames: string[] = [];
type Props = {
  samples: Sample[];
  hierarchy?: Workspace["experiment_hierarchy"];
  action: TemplateAction;
  busy: boolean;
  error: string;
  zh: boolean;
  run: (action: () => Promise<Workspace>) => Promise<boolean>;
  close?: () => void;
};
export default function AnalysisTemplates(props: Props) {
  return props.action.group!==undefined ? <WorkspaceGroupDialog {...props}/> : <TemplateDialog {...props}/>;
}
function TemplateDialog(props:Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const modal = ref.current!;
    modal.showModal();
    return () => modal.close(); // Restore focus to the invoking tree node before removing the dialog.
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!props.busy) props.close?.();
      }}
      className="ff-preferences ff-analysis-dialog"
      data-template-switch={props.action.switchTo}
      aria-labelledby="template-title"
    >
      <header>
        <b id="template-title">{props.action.distribute
          ? (props.zh ? "将图和门应用到其他样本" : "Apply plots and gates to other samples")
          : (props.zh ? "分析模板" : "Analysis template")}</b>
        <button onClick={props.close} disabled={props.busy} aria-label={props.zh ? "关闭" : "Close"}>
          <X size={15} />
        </button>
      </header>
      <TemplateEditor {...props} />
    </dialog>
  );
}
export function TemplateEditor({ samples, hierarchy, action, busy, error, zh, run, close }: Props) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  const source = samples.find((s) => s.id === action.source) ?? samples[0];
  const { switchTo, distribute } = action;
  const opened = useRef(samples);
  const destination = switchTo ? samples.find((s) => s.id === switchTo) : undefined;
  const [plot, choose] = useState(action.plot ?? "");
  const [fromFile, load] = useState(!!action.load);
  const single = !!plot && !fromFile;
  const stale = (!!switchTo || single || distribute) && (
    opened.current !== samples || source.id !== action.source ||
    (!!switchTo && (!destination || source.id === switchTo)) ||
    (single && !source.plots.some(p => p.id === plot && p.kind !== "spectrum"))
  );
  const [exported, setExported] = useState<AnalysisTemplate>();
  const [sourceError, setSourceError] = useState("");
  const [copyGain, setCopyGain] = useState(false);
  useEffect(() => {
    if (!distribute || stale) return;
    let valid = true;
    exportTemplate(action.source).then(data => {
      if (valid) setExported(data);
    }).catch(e => { if (valid) setSourceError(String(e)); });
    return () => { valid = false; };
  }, [distribute, action.source, stale]);
  const [file, setFile] = useState<{ name: string; entries: AnalysisTemplate[]; index: number }>();
  const entry = file?.entries[file.index];
  const [targets, select] = useState<string[]>(
    switchTo ? [switchTo] : (action.targets ?? (action.load ? [source.id] : [])),
  );
  const [mode, setMode] = useState<Mode>(switchTo ? "replace" : (action.mode ?? "append"));
  const owner = fromFile ? "file" : source.id;
  const byId = useMemo(() => new Map(samples.map((s) => [s.id, s])), [samples]);
  const keywordGroups = useMemo(() => action.collection
    ? action.collection.map((id) => ({
        id,
        title: byId.get(id)?.name ?? id,
        fields: byId.get(id)?.annotations?.keywords,
      }))
    : [
        {
          id: owner,
          title: source.name,
          fields: fromFile ? entry?.keywords : plot || switchTo ? undefined : source.annotations?.keywords,
        },
      ], [action.collection, byId, owner, source, fromFile, entry, plot, switchTo]);
  // Default whole templates to user fields only. An explicit empty map opts out.
  const allKeywords = useMemo(
    () => new Map(keywordGroups.map(({ id, fields }) => [id, Object.keys(fields ?? {})])),
    [keywordGroups],
  );
  const [selection, pick] = useState<Map<string, string[]>>();
  const picked = selection ?? allKeywords;
  const [rename, setRename] = useState(false);
  const resetKeywords = () => {
    pick(undefined);
    setRename(false);
  };
  const names = (distribute || (!fromFile && plot) ? undefined : picked.get(owner)) ?? noNames;
  const [review, show] = useState<{ plan: TemplatePlan; data?: TemplatePreview; problem?: string }>();
  const [confirmed, confirm] = useState<TemplatePreview>();
  const [pending, setPending] = useState(false);
  const [warning, warn] = useState("");
  const [notice, tell] = useState("");
  const [failed, fail] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const [scope, setScope] = useState("");
  const options = distribute ? distributionTargets(samples, source.id, hierarchy, scope)
    : samples.filter((s) => (switchTo ? s.id === switchTo : fromFile || s.id !== source.id));
  const issues = useMemo(() => new Map(samples.map(s => [
    s.id, exported && distributionIssue(exported, s, zh),
  ])), [samples, exported, zh]);
  const sourceProblem = distribute && (issues.get(source.id) || (source.gates.some(g=>g.available === false) &&
    l("The source contains unavailable gates.", "来源样本含不可用的门。")));
  const incompatible = targets.filter(id => issues.get(id)).length;
  const plan = useMemo<TemplatePlan | undefined>(() => {
    if (stale || !targets.length || (fromFile && !entry)) return;
    if (distribute) {
      const eligible = new Set(options.map(s => s.id));
      if (!exported || sourceProblem || incompatible || targets.some(id => !eligible.has(id))) return;
      const { format, channels, labels, plots, gates, active_plot_id } = exported;
      const template: AnalysisTemplate = copyGain ? exported :
        { format, version: 1, channels, labels, plots, gates, active_plot_id };
      return { targets, mode, template };
    }
    if (switchTo) return { source_id: action.source, targets: [switchTo], mode: "replace" };
    return {
      targets,
      mode,
      ...(fromFile
        ? { template: selectedTemplate(entry!, names) }
        : { source_id: source.id, plot_id: plot || undefined }),
      ...(names.length ? { keyword_names: names, rename_conflicts: rename } : {}),
    };
  }, [targets, fromFile, entry, source, plot, mode, samples, names, rename, switchTo, action.source, stale, distribute, exported, sourceProblem, incompatible, copyGain, hierarchy, scope]);
  useEffect(() => {
    show(undefined);
    confirm(undefined);
    if (!plan) return;
    let valid = true;
    const timer = setTimeout(() => {
      previewTemplate(plan)
        .then((data) => {
          if (valid) show({ plan, data });
        })
        .catch((e) => {
          if (valid) show({ plan, problem: e instanceof Error && e.message ? e.message : String(e) });
        });
    }, 100);
    return () => {
      valid = false;
      clearTimeout(timer);
    };
  }, [plan]);
  const current = review?.plan === plan ? review : undefined;
  const previewProblem = current?.problem && (
    (mode === "plot" && plotProblem(current.problem, zh)) || translateDiagnostic(current.problem, zh ? "zh-CN" : "en-US")
  );
  const wrongPreview = current?.data && plan && (
    (distribute && !matchesDistribution(plan,current.data,source,byId)) ||
    (switchTo && !matchesSwitchPreview(plan, current.data, source, destination)) ||
    (mode === "plot" && !matchesPlotPreview(plan, current.data, samples))
  );
  const preview = wrongPreview ? undefined : current?.data;
  const changedGains = preview?.targets.some((t) => t.gain_changes?.length);
  const missingLabels = fromFile && entry && !entry.labels;
  const changedMarkers = missingLabels || preview?.targets.some((t) => t.label_mismatches?.length);
  const changedKeywords = preview?.targets.some((t) => t.keyword_changes?.some((k) => k.after !== null));
  const replacesPlots = mode === "plot" && preview?.targets.some(t => !!t.plot_change?.target);
  const guarded = distribute || replacesPlots || mode === "replace" || changedMarkers || changedGains || changedKeywords;
  const hasGains = distribute ? copyGain : fromFile ? !!entry?.post_gain : !plot && !!source.post_gain;
  const disabled = busy || pending || stale || !!wrongPreview;
  const clear = () => {
    warn("");
    tell("");
    fail(false);
  };
  const available = keywordGroups.reduce((n, g) => n + Object.keys(g.fields ?? {}).length, 0);
  const selected = keywordGroups.reduce((n, g) => n + (picked.get(g.id)?.length ?? 0), 0);
  const picker = available > 0 && (
    <details className="ff-template-fields">
      <summary>
        {l("User keywords", "自定义关键字")} · {selected} / {available}
        <small>{l("Selected values only · no notes", "只带入勾选的值，不含备注")}</small>
      </summary>
      <div className="ff-analysis-controls">
        <button data-keywords="all" disabled={disabled || selected === available}
          onClick={() => { clear(); pick(allKeywords); }}>{l("Select all", "全选")}</button>
        <button data-keywords="none" disabled={disabled || !selected}
          onClick={() => { clear(); pick(new Map()); }}>{l("Clear", "清空")}</button>
      </div>
      <div className="ff-analysis-list">
        <table>
          <thead>
            <tr>
              {action.collection && <th>{l("Sample", "样本")}</th>}
              <th>{l("Keyword", "关键字")}</th>
              <th>{l("Value", "值")}</th>
            </tr>
          </thead>
          <tbody>
            {keywordGroups.map(({ id, title, fields }, i) =>
              Object.entries(fields ?? {}).map(([key, value]) => {
                const list = picked.get(id) ?? noNames;
                return (
                  <tr key={JSON.stringify([id, key])}>
                    {action.collection && (
                      <td>
                        {i + 1} · {title}
                      </td>
                    )}
                    <td>
                      <label>
                        <input
                          type="checkbox"
                          aria-label={action.collection ? i + 1 + " · " + title + " · " + key : key}
                          checked={list.includes(key)}
                          disabled={disabled}
                          onChange={(e) => {
                            clear();
                            pick(
                              new Map(picked).set(
                                id,
                                e.target.checked ? [...list, key] : list.filter((k) => k !== key),
                              ),
                            );
                          }}
                        />
                        {key}
                      </label>
                    </td>
                    <td>{value || "—"}</td>
                  </tr>
                );
              }),
            )}
          </tbody>
        </table>
      </div>
    </details>
  );
  const [shelf,openShelf]=useState<string>();
  async function save(local=false) {
    clear();
    setPending(true);
    try {
      const data = action.collection
        ? await exportTemplateSet(action.collection, (id) => exportTemplate(id, undefined, picked.get(id)?.length ? picked.get(id) : undefined))
        : JSON.stringify(
            await exportTemplate(source.id, plot || undefined, names.length ? names : undefined),
          );
      parseTemplate(data);
      if (local) return openShelf(data);
      const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
      const a = document.createElement("a");
      a.download = "CytoGlint-" + (action.collection ? "analysis-set" : plot ? "plot" : "analysis") + ".json";
      a.href = url;
      a.click();
      tell(l("Saved", "已导出"));
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e) {
      warn(
        e instanceof Error && e.message === "1.9 MB"
          ? l("Over 1.9 MB. Select fewer samples.", "超过 1.9 MB，请减少样本数。")
          : String(e),
      );
    } finally {
      setPending(false);
    }
  }
  async function read(f: File) {
    clear();
    setPending(true);
    resetKeywords();
    setFile(undefined);
    if (mode === "plot") setMode("append");
    load(true);
    if (!targets.length) select([source.id]);
    try {
      if (f.size > maxTemplateBytes) throw new Error("1.9 MB");
      setFile({ name: f.name, entries: parseTemplateFile(await f.text()), index: 0 });
    } catch {
      warn(
        l(
          "Choose a CytoGlint analysis template (.json, up to 1.9 MB).",
          "请选择 CytoGlint 分析模板（.json，最大 1.9 MB）。",
        ),
      );
    } finally {
      setPending(false);
    }
  }
  useEffect(()=>{
    if (action.localFile && action.load) void read(action.localFile);
  },[action.localFile]);
  const set = (ids: string[]) => {
    clear();
    select(ids);
  };
  const localSave=<button type="button" disabled={disabled||fromFile} aria-label={l("Save locally…","存到模板库…")}
    title={l("Save locally…","存到模板库…")} onClick={()=>void save(true)}><Save size={14}/></button>;
  const catalog=shelf!==undefined&&<TemplateShelf kind="analysis" close={()=>openShelf(undefined)}
    draft={shelf?{kind:"analysis",name:action.collection?l("Sample set","多样本模板"):
      source.plots.find(p=>p.id===plot)?.name??source.name,text:shelf}:undefined}
    pick={action.collection?undefined:f=>void read(f)}/>;
  if (action.collection) {
    return (
      <div className="ff-analysis-content">
        <div className="ff-analysis-list">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>{l("Sample", "样本")}</th>
                <th>{l("Plots", "图")}</th>
                <th>{l("Gates", "门")}</th>
                <th>{l("Post gain", "后增益")}</th>
              </tr>
            </thead>
            <tbody>
              {action.collection.map((id, index) => {
                const s = byId.get(id);
                return (
                  <tr key={id}>
                    <td>{index + 1}</td>
                    <td>{s?.name ?? id}</td>
                    <td>{s?.plots.length}</td>
                    <td>{s?.gates.length}</td>
                    <td>{s?.post_gain?.filter((v) => v !== 1).length ?? "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {picker}
        <div className="ff-analysis-controls">
          <span role="status">{notice || l("Import starts with sample 1", "导入时默认选择首个样本")}</span>
          {catalog}{localSave}
          <button className="primary" disabled={disabled} onClick={()=>void save()}>
            <Download size={14} />
            {l("Save sample set", "保存多样本模板")} ({action.collection.length})
          </button>
        </div>
        {warning && <div role="alert">{warning}</div>}
      </div>
    );
  }
  return (
    <div className="ff-analysis-content">
      {distribute ? <>
        <strong>{source.name} · {source.id} → {l("Selected", "已选")} {targets.length} / {options.length} {l("other loaded samples", "（不含来源样本）")}</strong>
        <div>{l("Transfer plots, axis settings and gates. Keep target events, compensation and annotations.",
          "套用图、坐标设置和门。保留各样本的事件、补偿与注释。")}</div>
        <div>{l("No signatures or audit history are copied. Review gate placement on each target.",
          "不继承签名或审计记录。请逐样本复核圈门。")}</div>
        {exported?.post_gain && <label className="ff-template-gain">
          <input type="checkbox" disabled={disabled} checked={copyGain} onChange={e=>{clear();setCopyGain(e.target.checked);}}/>
          {l("Also apply post gain on template channels", "同时套用模板通道的后增益")}
        </label>}
      </> : switchTo ? (
        <div className="ff-template-switch" data-source-id={action.source} data-target-id={switchTo}>
          <bdi>
            {source.name} · {action.source}
          </bdi>
          <span aria-hidden="true">→</span>
          <bdi>
            {destination?.name} · {switchTo}
          </bdi>
        </div>
      ) : (
        <div className="ff-analysis-controls">
          <select
            disabled={disabled}
            aria-label={l("Template source", "模板来源")}
            title={fromFile ? file?.name : (source.display_name || source.name) +
              (plot ? " · " + (source.plots.find(p => p.id === plot)?.name || plot) : "")}
            value={fromFile ? "file" : plot ? "plot:" + plot : "all"}
            onChange={(e) => {
              const id = e.target.value;
              clear();
              resetKeywords();
              if (id.startsWith("plot:") && !single) setMode("plot");
              if (!id.startsWith("plot:") && mode === "plot") setMode("append");
              if (id === "file") {
                load(true);
                if (!targets.length) select([source.id]);
              } else {
                load(false);
                choose(id === "all" ? "" : id.slice(5));
                select(targets.filter((id) => id !== source.id));
              }
            }}
          >
            <option value="all">
              {source.name} · {l("All plots", "全部图")}
            </option>
            {source.plots
              .filter((p) => p.kind !== "spectrum")
              .map((p) => (
                <option key={p.id} value={"plot:" + p.id}>
                  {p.name} · {source.display_name || source.name}
                </option>
              ))}
            <option value="file">{file?.name ?? l("From file…", "从文件导入…")}</option>
          </select>
          <button disabled={disabled || fromFile} onClick={()=>void save()}
            className="ff-file-action" title={l("Save template", "保存模板")} aria-label={l("Save template", "保存模板")}>
            <Download size={14} />
            {l("Save template", "保存模板")}
          </button>
          <button disabled={disabled} onClick={() => input.current?.click()}
            className="ff-file-action" title={l("Load template", "导入模板")} aria-label={l("Load template", "导入模板")}>
            <FolderOpen size={14} />
            {l("Load template", "导入模板")}
          </button>
          {catalog}{localSave}
          <button type="button" disabled={disabled} title={l("Local templates","本地模板库")}
            aria-label={l("Local templates","本地模板库")} onClick={()=>openShelf("")}><Files size={14}/></button>
          <input
            ref={input}
            type="file"
            hidden
            accept=".json,application/json"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void read(f);
              e.target.value = "";
            }}
          />
        </div>
      )}
      <div className="ff-analysis-controls">
        {fromFile && file && file.entries.length > 1 && (
          <select
            aria-label={l("Sample in template", "模板内样本")}
            disabled={disabled}
            value={file.index}
            onChange={(e) => {
              clear();
              resetKeywords();
              setFile({ ...file, index: Number(e.target.value) });
            }}
          >
            {file.entries.map((_, index) => (
              <option key={index} value={index}>
                {l("Sample", "样本")} {index + 1} / {file.entries.length}
              </option>
            ))}
          </select>
        )}
        {!switchTo && (
          <select
            disabled={disabled}
            aria-label={l("Apply mode", "套用方式")}
            value={mode}
            onChange={(e) => {
              clear();
              setMode(e.target.value as Mode);
            }}
          >
            {single && <option value="plot">{l("Add or replace by plot name", "按图名新增或替换")}</option>}
            <option value="append">{l("Append", "追加")}</option>
            {!distribute && <option value="match">{l("Match by name", "按名称匹配")}</option>}
            <option value="replace">{l("Replace analysis", "替换分析")}</option>
          </select>
        )}
        <span>
          {preview
            ? preview.plot_count +
              " " +
              l(preview.plot_count === 1 ? "plot" : "plots", "张图") +
              " · " +
              preview.gate_count +
              " " +
              l(preview.gate_count === 1 ? "gate" : "gates", "个门")
            : l("Compensation unchanged", "补偿保持不变")}
          {hasGains && " · " + l("Includes post gain", "含后增益")}
        </span>
      </div>
      {distribute && <div className="ff-analysis-controls">
        <select aria-label={l("Target scope", "目标范围")} value={scope} disabled={disabled}
          onChange={e=>{setScope(e.target.value);set([]);}}>
          <option value="">{l("Workspace · loaded samples", "工作区 · 已载入样本")}</option>
          {hierarchy?.nodes.map(node=><option key={node.id} value={node.id}>
            {node.kind === "group" ? l("Group", "组") : l("Specimen", "标本")} · {hierarchyPath(hierarchy, node)}
          </option>)}
        </select>
        <button disabled={disabled || !options.length} onClick={()=>set(options.map(s=>s.id))}>
          {scope ? l("All in scope", "范围内全选") : l("All other samples", "全部其他样本")}
        </button>
        <button disabled={disabled || !exported} onClick={()=>set(options.filter(s=>!issues.get(s.id)).map(s=>s.id))}>
          {l("Select matching channels", "选择通道匹配的样本")}
        </button>
        <button disabled={disabled || !targets.length} onClick={()=>set([])}>{l("Clear", "清空")}</button>
        {incompatible > 0 && <span role="alert">{incompatible} {l("incompatible. No changes applied.", "个不兼容，未应用。")}</span>}
      </div>}
      {!switchTo && !distribute && picker}
      {!!names.length && !!targets.length && (
        <label className="ff-template-rename">
          <input
            type="checkbox"
            checked={rename}
            disabled={disabled}
            onChange={(e) => {
              clear();
              setRename(e.target.checked);
            }}
          />
          {l("Use (1), (2)… for conflicts · default skip", "重名时添加 (1)、(2)… 后缀，默认跳过")}
        </label>
      )}
      {options.length > 0 ? (
        <div className="ff-analysis-list">
          <table>
            <thead>
              <tr>
                <th>
                  <label>
                    {!switchTo && (
                      <input
                        type="checkbox"
                        aria-label={l("All / none", "全选 / 清空")}
                        disabled={disabled}
                        checked={targets.length === options.length}
                        onChange={(e) => set(e.target.checked ? options.map((s) => s.id) : [])}
                      />
                    )}
                    {l("Target", "目标样本")}
                  </label>
                </th>
                <th>{l("Plots", "图")}</th>
                <th>{l("Gates", "门")}</th>
                {!!names.length && <th>{l("User keywords", "自定义关键字")}</th>}
                {changedGains && <th>{l("Post gain", "后增益")}</th>}
                {(changedMarkers || !single) && <th>{distribute ? l("Channel check", "通道核对") : l("Marker changes", "标记差异")}</th>}
              </tr>
            </thead>
            <tbody>
              {options.map((s) => {
                const row = preview?.targets.find((t) => t.sample_id === s.id);
                const change = mode === "plot" ? row?.plot_change : undefined;
                return (
                  <tr key={s.id} data-sample-id={s.id}>
                    <td>
                      <label>
                        {!switchTo && (
                          <input
                            type="checkbox"
                            disabled={disabled}
                            checked={targets.includes(s.id)}
                            onChange={(e) =>
                              set(e.target.checked ? [...targets, s.id] : targets.filter((id) => id !== s.id))
                            }
                          />
                        )}
                        {s.display_name || s.name} · {s.id}
                      </label>
                      {change && (
                        <div className="ff-plot-plan" data-action={change.target ? "replace" : "add"}>
                          <b>{change.target ? l("Replace", "替换") : l("Add", "新增")} · {change.plot}</b>
                          {!!change.updated.length && <span>{l("Update gates", "更新门")} · {change.updated.join(", ")}</span>}
                          {!!change.removed.length && <span className="ff-mismatch">{l("Remove gates", "移除门")} · {change.removed.join(", ")}</span>}
                          {!!change.downstream.length && <span>{l("Linked plots", "关联图")} · {change.downstream.join(", ")}</span>}
                        </div>
                      )}
                    </td>
                    <td>
                      {s.plots.length}
                      {row && " → " + row.plots_after}
                    </td>
                    <td>
                      {s.gates.length}
                      {row && " → " + row.gates_after}
                    </td>
                    {!!names.length && (
                      <td>
                        {row?.keyword_changes?.map(({ key, after }) => (
                          <div key={key} className={after !== key ? "ff-mismatch" : undefined}>
                            {after === key ? "+ " + key : key + " → " + (after ?? l("Skip", "跳过"))}
                          </div>
                        ))}
                      </td>
                    )}
                    {changedGains && (
                      <td>
                        {row?.gain_changes?.map(({ channel, before, after }) => (
                          <div
                            className="ff-mismatch"
                            key={channel}
                            title={channel + " ×" + before + " → ×" + after}
                          >
                            {channel} ×{formatFieldValue(String(before), String(after), 4)}
                            {" → ×"}
                            {formatFieldValue(String(after), String(before), 4)}
                          </div>
                        ))}
                      </td>
                    )}
                    {(changedMarkers || !single) && <td>
                      {distribute && <span className={issues.get(s.id) ? "ff-mismatch" : undefined}>
                        {issues.get(s.id) || (row ? l("Verified", "已核对") : "—")}
                      </span>}
                      {row?.label_mismatches?.map((m) => (
                        <div className="ff-mismatch" key={m.channel}>
                          {m.channel} · {m.source_label || "—"} → {m.target_label || "—"}
                        </div>
                      ))}
                    </td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div>
          {distribute ? l("No other loaded samples in this scope.", "当前范围内没有其他已载入样本。") : l(
            "Load another sample or import a template for this sample.",
            "载入其他样本，或从文件导入模板到当前样本。",
          )}
        </div>
      )}
      {guarded && preview && (
        <label className="ff-mismatch">
          <input
            type="checkbox"
            checked={confirmed === preview}
            disabled={disabled}
            onChange={(e) => confirm(e.target.checked ? preview : undefined)}
          />
          {distribute && (zh ? "确认应用到已选 "+targets.length+" 个样本。" : "Confirm applying to "+targets.length+" selected samples. ")}
          {missingLabels && l("Missing marker labels. ", "模板缺少标记。")}
          {changedMarkers && l("Use matched channel names. ", "按通道名套用。")}
          {replacesPlots && l("Replace matching plots and their gates. ", "替换同名图及其所属门。")}
          {mode === "replace" && l("Replace all target plots and gates. ", "替换目标样本的全部图和门。")}
          {changedGains && l("Apply post gain to the whole sample. ", "确认后增益作用于整个样本。")}
          {changedKeywords && l("Add the selected keyword values.", "添加已勾选的关键字及其值。")}
        </label>
      )}
      {(stale || wrongPreview) && (
        <div role="alert">
          {distribute ? l("Workspace or preview changed. Reopen this dialog.", "工作区或预览已变化，请重新打开。") : single ? l("Plot preview changed. Copy the plot again.", "图模板预览已变更，请重新复制图。")
            : l("Workspace changed. Drag the sample again.", "工作区已变更，请重新拖入样本。")}
        </div>
      )}
      {(sourceProblem || sourceError || warning || previewProblem || (failed && error)) && (
        <div role="alert">{sourceProblem || sourceError || warning || previewProblem || error}</div>
      )}
      <div className="ff-analysis-controls">
        <span role="status">
          {notice || ((plan && !current) || (distribute && !exported && !sourceError) ? l("Checking…", "核对中…")
            : distribute ? l("Undo per target sample", "可按目标样本逐个撤销") : l("Undo per sample", "可按样本撤销"))}
        </span>
        <button
          className={switchTo ? "primary ff-switch-apply" : "primary"}
          disabled={disabled || !plan || !preview || (!!guarded && confirmed !== preview)}
          onClick={async () => {
            if (!plan || !preview) return;
            clear();
            if (await run(() => importTemplate(plan))) {
              select([]);
              resetKeywords();
              tell(l("Applied", "已套用") + " × " + targets.length);
              close?.();
            } else fail(true);
          }}
        >
          {distribute ? l("Apply", "应用") + " (" + targets.length + ")" : switchTo ? (
            l("Apply & switch", "套用并切换")
          ) : (
            <>
              {mode === "append" ? l("Append template", "追加模板") : l("Apply template", "套用模板")} (
              {targets.length})
            </>
          )}
        </button>
      </div>
    </div>
  );
}
