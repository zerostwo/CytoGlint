import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Grid2X2, Plus, X } from "lucide-react";
import { useI18n } from "./i18n";
import { pulseOf } from "./auto-control-import";
import { fluorescenceEligibility } from "./quick-compensation";
import { descendantNodeIds, hierarchyPath, sampleIsSpectral } from "./experiment-hierarchy";
import { maxRows, suggestedSpecimen, type BlankRow } from "./plate-plans";
import { pairedPlanChannels, type PlanChannel as Choice, planIssue, planSlotNames, reviseControlPlan, type ControlPlan, type ControlPlanInput } from "./control-plan";
import type { Sample, Workspace } from "./types";
import "./styles/ControlPlanDialog.css";

type Props = {
  workspace: Workspace;
  rows: BlankRow[];
  parentId: string | null;
  editPlan?: ControlPlan;
  initialLink?: boolean;
  busy: boolean;
  error?: string;
  onClose: () => void;
  onCreate: (draft: ControlPlanInput) => Promise<boolean>;
};
type Pulse = ControlPlanInput["pulse"];
const matches = (name: string, pulse: Pulse) =>
  pulseOf(name) === (pulse === "A" ? "area" : "height") &&
  fluorescenceEligibility({ name, label: "", range: 0 }) !== "excluded";

// Suggest only unambiguous original names from one acquisition. Never form
// a synthetic panel by merging similarly labelled channels from other tubes.
function channels(sample: Sample | undefined, pulse: Pulse): Choice[] {
  if (!sample) return [];
  const counts = new Map<string,number>();
  for (const c of sample.original_channels) counts.set(c.name,(counts.get(c.name) ?? 0) + 1);
  return sample.original_channels.flatMap(({name,label},i) =>
    matches(name,pulse) && counts.get(name) === 1 && !sample.unavailable_channels?.[i]
      ? [{parameter:name,name,label,selected:false}] : []);
}

export default function ControlPlanDialog(props: Props) {
  const { workspace, rows, parentId, busy, error, onClose, onCreate, editPlan } = props;
  const { locale, diagnostic } = useI18n();
  const zh = locale === "zh-CN";
  const l = (en:string,cn:string) => zh ? cn : en;
  const panel = useRef<HTMLDialogElement>(null);
  const channelInput = useRef<HTMLInputElement>(null);
  const locked = useRef(false);
  const [saving,save] = useState(false);
  const [failure,fail] = useState("");
  const basis = useRef({workspace,parentId,rows,editPlan}).current;
  const specimen = workspace.experiment_hierarchy?.nodes.find(n=>n.id===editPlan?.node_id);
  const saved = useMemo(()=>editPlan?planSlotNames(editPlan,workspace,rows):[],[editPlan,workspace,rows]);
  const loaded = saved.filter(s=>s.sample_id);
  const [approved,approve] = useState("");
  const h = workspace.experiment_hierarchy;
  const parent = h?.nodes.find(n => n.kind === "group" && n.id === parentId);
  const path = parent && h ? hierarchyPath(h,parent) : h?.name || l("Experiment","实验");
  const [name,rename] = useState(() => specimen?.name ?? suggestedSpecimen(workspace,rows,
    l("Compensation","补偿标本"),parentId ?? undefined));
  const candidates = useMemo(() => workspace.samples.filter(s =>
    !s.fcs_detector_spectral && !sampleIsSpectral(s) && s.original_channels.some(c =>
      fluorescenceEligibility(c) !== "excluded")), [workspace.samples]);
  const [sourceId,choose] = useState(() => {
    const branch=h && parent ? descendantNodeIds(h,parent.id) : undefined;
    const members=new Set(h?.nodes.filter(n=>branch?.has(n.id)).flatMap(n=>n.sample_ids));
    const local=candidates.filter(s=>members.has(s.id));
    const pool=local.length ? local : candidates;
    return (candidates.find(s=>s.id===loaded[0]?.sample_id) ?? pool.find(s=>s.id===workspace.active_id) ?? pool[0])?.id ?? "";
  });
  const source = candidates.find(s => s.id === sourceId);
  const [pulse,measure] = useState<Pulse>(() =>
    editPlan?.pulse ?? (channels(source,"A").length < 2 && channels(source,"H").length >= 2 ? "H" : "A"));
  const [statistic,stat] = useState<ControlPlanInput["statistic"]>(editPlan?.statistic ?? "median");
  const [unstained,negative] = useState(()=>saved.some(s=>s.parameter===null));
  const [link,suggest] = useState(props.initialLink ?? editPlan?.link ?? false);
  // Pulse changes keep separate channel selections and tube names.
  // A typed channel must be added or cleared before changing source.
  const [drafts,setDrafts] = useState(new Map<string,Choice[]>());
  const key = JSON.stringify([sourceId,pulse]);
  const available = useMemo<Choice[]>(() => {
    const choices=channels(source,pulse);
    if (!editPlan || pulse!==editPlan.pulse) return choices;
    const byParameter=new Map(choices.map(c=>[c.parameter,c]));
    const assigned=saved.flatMap(({parameter,name,sample_id})=>{
      if (!parameter) return [];
      const entry=byParameter.get(parameter);
      byParameter.delete(parameter);
      return [{parameter,name,label:entry?.label,selected:true,loaded:!!sample_id}];
    });
    return [...assigned,...byParameter.values()];
  },[source,pulse,saved,editPlan]);
  const fields = drafts.get(key) ?? available;
  const changePulse = (value:Pulse) => {
    const dest=JSON.stringify([sourceId,value]);
    // Return to exactly the choices the user left, including a cleared list.
    setDrafts(prev=>{
      const next=new Map(prev).set(key,fields);
      if(!editPlan && !next.has(dest))next.set(dest,pairedPlanChannels(fields,channels(source,value)));
      return next;
    });
    measure(value);
    warn("");
  };
  const write = (next: Choice[]) => setDrafts(previous => new Map(previous).set(key,next));
  const edit = (index: number, patch: Partial<Choice>) =>
    write(fields.map((item,i) => i === index ? {...item,...patch} : item));
  const [custom,setCustom] = useState("");
  const [problem,warn] = useState("");
  const controls = fields.filter(c => c.selected).map(c => ({parameter:c.parameter,name:c.name.trim()}));
  const draft: ControlPlanInput = {name:name.trim(),parent_id:parentId,pulse,statistic,unstained,link,controls};
  const stale = editPlan!==basis.editPlan || (editPlan && rows!==basis.rows) || workspace !== basis.workspace || parentId !== basis.parentId || (!!parentId && !parent);
  let issue = stale ? l("Experiment changed. Reopen this window.","实验已变化，请重新打开。") : undefined;
  let removed:BlankRow[]=[];
  if(!issue && editPlan){
    let i=0;
    try {
      removed=reviseControlPlan(workspace,rows,editPlan,draft,zh,()=>"edit-preview-"+(++i)).removed;
    } catch(e) {issue=e instanceof Error?e.message:String(e);}
  } else if(!issue) issue=planIssue(workspace,rows,draft,zh);
  const removalKey=removed.length?JSON.stringify(removed.map(r=>r.id)):"";
  const needsConfirmation=!!removalKey && removalKey!==approved;
  const inputPending = !!custom.trim();
  const blocked = busy || saving;
  const dismiss = () => { if (!locked.current && !busy) onClose(); };
  const add = () => {
    if (!inputPending || blocked) return;
    const names = custom.split(/[,;，；、\t\r\n]+/).map(name=>name.trim()).filter(Boolean);
    const invalid = names.find(name => !matches(name,pulse));
    if (invalid || !names.length) {
      warn(l("Enter full fluorescence channels ending in ","请输入荧光通道全名，后缀为 ") + "-" + pulse);
      return;
    }
    if (names.length > maxRows || names.some(name => [...name].length > 256)) {
      warn(l("Up to 4,096 channels, 256 characters per name.","最多 4,096 个通道，每个名称最长 256 字符。"));
      return;
    }
    const normalize = (s:string) => s.normalize("NFC").toUpperCase();
    const used = new Set(fields.map(c=>normalize(c.parameter)));
    for (const parameter of names) {
      if (used.has(normalize(parameter))) {
        warn(l("Duplicate channel","通道重复") + " · " + parameter);
        return;
      }
      used.add(normalize(parameter));
    }
    write([...fields,...names.map(parameter=>({parameter,name:parameter,custom:true,selected:true}))]);
    setCustom("");warn("");channelInput.current?.focus();
  };
  useLayoutEffect(()=>{
    const dialog=panel.current!;
    dialog.showModal();
    if (!source) channelInput.current?.focus();
    return ()=>dialog.close();
  },[]);
  async function create() {
    if (blocked || issue || needsConfirmation || inputPending || locked.current) return;
    locked.current=true;save(true);fail("");
    try {
      const ok = await onCreate(draft);
      if (!ok) fail(editPlan?l("Check the updated plan.","请核对更新后的计划。"):l("Unable to create controls.","未能创建对照。"));
    } catch(cause) {
      fail(diagnostic(cause instanceof Error ? cause.message : String(cause)));
    } finally {
      locked.current=false;save(false);
    }
  }
  return createPortal(<dialog className="tree-command-dialog control-plan" aria-labelledby="control-plan-title" data-edit-plan={editPlan?.node_id}
    ref={panel} onCancel={e=>{e.preventDefault();dismiss();}} onKeyDown={e=>e.stopPropagation()}>
    <header>
      <strong id="control-plan-title"><Grid2X2 size={14}/>{editPlan ? l("Auto compensation setup","自动补偿设置") : l("New auto compensation","新建自动补偿")}</strong>
      <button type="button" aria-label={l("Close","关闭")} disabled={blocked} onClick={dismiss}><X size={15}/></button>
    </header>
    <section onChange={()=>fail("")}>
      <div className="cp-fields">
        <label>{l("Specimen","标本")}<input name="specimen" disabled={blocked||!!editPlan} value={name} onChange={e=>rename(e.target.value)}/></label>
        <span className="cp-path" title={path}>{path}</span>
      </div>
      {candidates.length > 0 && <label className="cp-source">{l("Channels from","通道来源")}
        <select name="source" value={sourceId} disabled={blocked || inputPending} onChange={e=>choose(e.target.value)}>
          {candidates.map(s=><option key={s.id} value={s.id}>{s.display_name ?? s.name} · {s.id}</option>)}
        </select>
      </label>}
      <div className="cp-options">
        <fieldset disabled={blocked||inputPending||loaded.length>0}>
          <legend>{l("Measurement","测量方式")}</legend>
          {(["A","H"] as const).map(v=><label key={v}>
            <input name="pulse" type="radio" value={v} checked={pulse===v} onChange={()=>changePulse(v)}/>
            {v==="A" ? l("Area","面积") : l("Height","高度")}
          </label>)}
        </fieldset>
        <fieldset disabled={blocked}>
          <legend>{l("Statistic","统计量")}</legend>
          {(["median","mean"] as const).map(v=><label key={v}>
            <input name="statistic" type="radio" value={v} checked={statistic===v} onChange={()=>stat(v)}/>
            {v==="median" ? l("Median","中位数") : l("Mean","均值")}
          </label>)}
        </fieldset>
        <label><input type="checkbox" name="unstained" checked={unstained} disabled={blocked||loaded.some(s=>s.parameter===null)}
          onChange={e=>negative(e.target.checked)}/>{l("Unstained","未染对照")}</label>
      </div>
      <div className="cp-channels">
        <input name="channels" ref={channelInput} value={custom} disabled={blocked}
          aria-label={l("Custom channels","自定义通道")} aria-invalid={!!problem}
          placeholder={l("Channel names","通道名")+" · D1-"+pulse+", D2-"+pulse}
          onPaste={e=>{
            // A single-line input would silently join rows copied from a spreadsheet.
            const text=e.clipboardData.getData("text/plain");
            if(!/[\r\n\t]/.test(text))return;
            e.preventDefault();
            const input=e.currentTarget;
            input.setRangeText(text.replace(/[\r\n\t]+/g,", "),input.selectionStart??0,input.selectionEnd??0,"end");
            setCustom(input.value);warn("");
          }}
          onChange={e=>{setCustom(e.target.value);warn("");}}
          onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing){e.preventDefault();add();}}}/>
        <button type="button" disabled={blocked || !inputPending} data-plan-add="" onClick={add}>
          <Plus size={13}/>{l("Add","添加")}
        </button>
      </div>
      {fields.length>0 && <div className="cp-rows" data-paired={fields.length>=8||undefined}>
        <table>
          <thead><tr><th><label><input type="checkbox" aria-label={l("All channels","全部通道")}
            disabled={blocked||fields.every(c=>c.loaded)} checked={controls.length===fields.length}
            ref={el=>{if(el)el.indeterminate=controls.length>0&&controls.length<fields.length;}}
            onChange={e=>write(fields.map(c=>c.loaded?c:{...c,selected:e.target.checked}))}/>{l("All","全选")}
            <small>{controls.length} / {fields.length}</small></label></th>
            <th>{l("Control name","对照管名")}</th>
            {fields.length>=8 && <><th aria-hidden="true">{l("Channel","通道")}</th>
              <th aria-hidden="true">{l("Control name","对照管名")}</th></>}
          </tr></thead>
          <tbody>{fields.map((field,i)=><tr key={field.parameter} data-parameter={field.parameter} data-loaded={field.loaded||undefined}>
            <td><label title={field.label && field.label!==field.parameter ? field.parameter+" · "+field.label : field.parameter}>
              <input type="checkbox" aria-label={field.parameter} disabled={blocked||field.loaded} checked={field.selected}
                onChange={e=>edit(i,{selected:e.target.checked})}/>
              <span>{field.parameter}{field.label && field.label!==field.parameter && <small> · {field.label}</small>}</span>
            </label></td>
            <td><div>
              <input type="text" title={field.name} value={field.name} disabled={!field.selected||blocked||field.loaded}
                aria-label={l("Control name","对照管名")+" · "+field.parameter} onChange={e=>edit(i,{name:e.target.value})}/>
              {field.loaded && <small>{l("Loaded","已载入")}</small>}
              {field.custom && <button type="button" disabled={blocked} aria-label={l("Remove","移除")+" · "+field.parameter}
                onClick={()=>{write(fields.filter((_,j)=>i!==j));warn("");}}><X size={13}/></button>}
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>}
      <label><input type="checkbox" name="link" checked={link} disabled={blocked} onChange={e=>suggest(e.target.checked)}/>
        {parentId ? l("Suggest linking this group after review","复核后建议链接此组样本")
          : l("Suggest linking experiment samples after review","复核后建议链接实验样本")}
      </label>
      {!!removed.length && <div className="cp-removal">
        <label><input type="checkbox" data-plan-confirm="" checked={!needsConfirmation} disabled={blocked}
          onChange={e=>approve(e.target.checked?removalKey:"")}/>
          {l("Remove blanks and their settings","移除空管及其设置")} · {removed.length}</label>
        <div>{removed.map(r=>[r.location?.plate,r.location?.well,r.name].filter(Boolean).join(" / ")).join(" · ")}</div>
      </div>}
      {(problem || error || failure) && <p role="alert">{problem || (error && diagnostic(error)) || failure}</p>}
    </section>
    <footer>
      <span role="status">{inputPending ? l("Add the typed channels first","请先添加输入的通道") : issue ||
        (controls.length+Number(unstained)) + (editPlan ? l(" controls"," 个对照") : l(" blank controls"," 个空白对照"))}</span>
      <button type="button" disabled={blocked} onClick={dismiss}>{l("Cancel","取消")}</button>
      <button type="submit" disabled={blocked || inputPending || !!issue || needsConfirmation} data-plan-create={editPlan?undefined:""} data-plan-save={editPlan?"":undefined} onClick={()=>void create()}>
        {editPlan?l("Save","保存"):l("Create","创建")}
      </button>
    </footer>
  </dialog>,document.body);
}
