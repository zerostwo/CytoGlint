import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Copy, Redo2, RotateCcw, Tags, Undo2, X } from "lucide-react";
import { useI18n } from "./i18n";
import { studioParameter } from "./studio-parameters";
import { useChannelAliases } from "./AliasContext";
import { aliasIdentity, aliasValues, applyAliases, canAlias, MAX_ALIAS_LENGTH, planAliases,
  type AliasIssue, type AliasPlan, type ChannelAliases } from "./channel-aliases";
import type { Sample, Workspace } from "./types";
import "./styles/ChannelAliasesDialog.css";

type Props = {
  source: Sample;
  focus?: number;
  workspace: Workspace;
  previous?: ChannelAliases;
  next?: ChannelAliases;
  commit: (state: ChannelAliases) => void;
  close: () => void;
};
export default function ChannelAliasesDialog({ source, focus, workspace, previous, next, commit, close }: Props) {
  const { locale } = useI18n(), zh = locale === "zh-CN";
  const l = (en: string, cn: string) => zh ? cn : en;
  const aliases = useChannelAliases();
  const [base] = useState(() => ({identity:aliasIdentity(source), aliases}));
  const [draft, edit] = useState(() => new Map<number,string>());
  const [targets, select] = useState<string[]>([]);
  const [copy, expand] = useState(false);
  const [preview, review] = useState<AliasPlan>();
  const [failed, fail] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const initial = aliasValues(aliases, source);
  const other = workspace.samples.filter(s => s.id !== source.id);
  const specimen = workspace.experiment_hierarchy?.nodes.find(n =>
    n.kind === "specimen" && n.sample_ids.includes(source.id));
  const peers = other.filter(s => specimen?.sample_ids.includes(s.id));
  const byId = useMemo(() => new Map(workspace.samples.map(s => [s.id, s.name])), [workspace]);
  const title = l("Channel aliases", "通道别名");
  const reasons: Record<AliasIssue,string> = {
    sample: l("Missing or duplicate sample","样本缺失或重复"),
    target: l("Duplicate target","目标重复"),
    missing: l("No matching detector","没有同名通道"),
    ambiguous: l("Ambiguous detector","通道名称重复"),
    ineligible: l("Unavailable for editing","此通道不可编辑"),
    invalid: l("Invalid name","名称无效"),
    conflict: l("Name in use","名称重复"),
    stale: l("Sample changed. Reopen the editor.","样本已变化，请重新打开"),
  };
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  useLayoutEffect(() => {
    if (!preview) {
      const d = dialog.current!;
      (d.querySelector<HTMLInputElement>(`[data-alias-index="${focus}"]`) ??
        d.querySelector<HTMLInputElement>("input[data-alias-index]"))?.focus();
    }
  }, [focus, preview]);
  // Copy only explicit working names and the cells edited here. Never
  // replace a target's own metadata with a default label from the source.
  const values = new Map(targets.length ? initial : []);
  for (const [i, value] of draft) values.set(i,value);
  const plan = preview ?? planAliases(workspace,aliases,source.id,values,targets);
  const changes = plan.rows.filter(r => r.changed);
  const stale = base.identity !== aliasIdentity(source) || base.aliases !== aliases;
  const issue = plan.errors[0];
  const problem = stale ? reasons.stale : issue ?
    [byId.get(issue.sampleId),issue.name,reasons[issue.reason]].filter(Boolean).join(" · ") : failed;
  function update(i: number, value: string) {
    const next = new Map(draft);
    if (value === (initial.get(i) ?? "")) next.delete(i);
    else next.set(i,value);
    edit(next);
    fail("");
  }
  function change(newAliases?: ChannelAliases) {
    if (problem) return;
    try {
      commit(newAliases ?? applyAliases(workspace, aliases, plan));
      close();
    } catch (e) {
      fail(String(e).includes("1 MiB") ? l("Project settings exceed 1 MiB","项目设置超过 1 MiB") : reasons.stale);
    }
  }
  const empty = !changes.length || !!problem;
  const history = previous ?? next;
  const historyTitle = previous ? l("Undo last alias change", "撤销上次别名修改") : l("Redo alias change", "重做别名修改");
  const submit = () => {
    if (empty) return;
    if (targets.length && !preview) review(plan);
    else change();
  };
  const cancel = () => preview ? review(undefined) : close();
  return <dialog ref={dialog} aria-labelledby="alias-title" className="ff-preferences channel-aliases"
    onCancel={e=>{ e.preventDefault(); cancel(); }}
    onKeyDown={e=>{
      if (e.key === "Enter" && !e.nativeEvent.isComposing && e.target instanceof HTMLInputElement && e.target.type==="text") {
        e.preventDefault(); submit();
      }
      e.stopPropagation();
    }}>
    <header><Tags size={15}/><strong id="alias-title">{title}</strong>
      <span title={source.name}>{source.name}</span>
      <button aria-label={l("Close","关闭")} onClick={close}><X size={15}/></button></header>
    {!preview && <nav>
      <button disabled={!initial.size&&!draft.size} onClick={()=>{
        edit(new Map([...initial.keys()].map(i => [i,""]))); fail("");
      }}><RotateCcw size={13}/>{l("Reset all","全部复原")}</button>
      {history && <button title={historyTitle} disabled={!!draft.size||!!targets.length||!!problem}
        onClick={()=>change(history)}>{previous?<Undo2 size={13}/>:<Redo2 size={13}/>}{historyTitle}</button>}
      {!!other.length && <button aria-pressed={copy} onClick={()=>{expand(!copy);select([]);}}>
        <Copy size={13}/>{l("Copy to…","复制到…")}{targets.length ? " "+targets.length : ""}</button>}
    </nav>}
    <section className="alias-body">
      <article>
      {preview ? <table data-alias-preview=""><thead><tr>
        <th>{l("Sample","样本")}</th><th>{l("Channel","通道")}</th><th>{l("Before","原名称")}</th><th>{l("After","新名称")}</th>
      </tr></thead><tbody>{changes.map(r=><tr key={JSON.stringify([r.sampleId,r.index])}>
        <td>{byId.get(r.sampleId)} <small>{r.sampleId}</small></td><td>{r.name}</td><td>{r.before||r.name}</td><td>{r.after||r.name}</td>
      </tr>)}</tbody></table> : <table><thead><tr>
        <th>{l("Channel","通道")}</th><th>{l("Source label","原标签")}</th><th>{l("Alias","别名")}</th>
      </tr></thead><tbody>{source.channels.map((ch,i)=>{
        const editable = canAlias(source,i);
        const value = draft.get(i) ?? initial.get(i) ?? "";
        const invalid = plan.errors.some(e=>e.name===ch.name);
        return <tr key={i} data-modified={draft.has(i)} data-error={invalid}>
          <td>{ch.name}</td><td>{ch.label||"—"}</td>
          <td>{editable?<section>
            <input type="text" data-alias-index={i} maxLength={MAX_ALIAS_LENGTH} spellCheck={false}
              aria-invalid={invalid} aria-label={ch.name+" "+l("alias","别名")}
              value={value} placeholder={studioParameter(source, i).alias} onFocus={e=>e.target.select()}
              onChange={e=>update(i,e.target.value)}/>
            <button aria-label={l("Reset ","复原 ")+ch.name} disabled={!value} onClick={()=>update(i,"")}><RotateCcw size={12}/></button>
          </section>:<small>{l("Read only","只读")}</small>}</td>
        </tr>;
      })}</tbody></table>}
      </article>
      {copy&&!preview&&<aside>
        <nav>
          {!!peers.length && <button onClick={()=>select(peers.map(s=>s.id))}>{l("Specimen","同标本")}</button>}
          <button onClick={()=>select(other.map(s=>s.id))}>{l("All","全选")}</button>
          <button onClick={()=>select([])}>{l("None","清空")}</button>
        </nav>
        {other.map(s=><label key={s.id} title={s.name}>
          <input type="checkbox" data-alias-target={s.id} checked={targets.includes(s.id)}
            onChange={e=>select(e.target.checked?[...targets,s.id]:targets.filter(id=>id!==s.id))}/>
          <span>{s.name}</span><small>{s.location?.well||s.id}</small>
        </label>)}
      </aside>}
    </section>
    <footer>
      {problem?<span role="alert">{problem}</span>:
        <span role="status">{changes.length?changes.length+l(" changes"," 项修改"):l("Clear an alias to restore the default","清空别名可恢复默认显示")}</span>}
      <button className="secondary" onClick={cancel}>{preview?l("Back","返回"):l("Cancel","取消")}</button>
      <button data-alias-submit="" disabled={empty} onClick={submit}>{targets.length&&!preview?l("Preview","预览"):l("Apply","应用")}</button>
    </footer>
  </dialog>;
}
