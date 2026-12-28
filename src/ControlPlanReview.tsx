import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {askConfirmation} from "./ask-confirmation";
import {createPortal} from 'react-dom';
import {FilePlus2, Settings2, X} from 'lucide-react';
import type {Workspace} from './types';
import type {AutoCompensationInput} from './auto-compensation-types';
import {useI18n} from './i18n';
import {applyControlPlan, importOrganized, previewControlPlan} from './bridge';
import {afterFilling, reassignFile, type BlankRow} from './plate-plans';
import {controlPlanRequest, matchPlanFiles, type ControlPlan, type ControlPlanInput, type PlanPreview} from './control-plan';
import {useOrdinaryGainCheck} from './OrdinaryGainCheck';
import {AutoGateReview} from './AutoGateReview';
import {formatNumber} from './display-number';
import ControlPlanDialog from './ControlPlanDialog';
import './styles/ControlPlanReview.css';

type Props={
  plan:ControlPlan; workspace:Workspace; rows:BlankRow[]; busy:boolean; error?:string;
  run:(action:()=>Promise<Workspace|void>)=>Promise<boolean>;
  replace:(rows:BlankRow[],filled:BlankRow[],next:Workspace)=>void;
  initialSetup?:boolean;
  onEdit:(draft:ControlPlanInput)=>Promise<boolean>;
  onDrop:()=>void; onClose:()=>void; onApplied:()=>void;
  onManual:(input:AutoCompensationInput,link:boolean)=>Promise<void>;
};

export default function ControlPlanReview({plan,onEdit,initialSetup,workspace,rows,busy,error,run,replace,onDrop,onClose,onApplied,onManual}:Props){
  const {locale,diagnostic}=useI18n(),zh=locale==="zh-CN";
  const l=(en:string,cn:string)=>zh?cn:en;
  const [setup,edit]=useState<"direct"|"review"|undefined>(initialSetup?"direct":undefined);
  const [files,setFiles]=useState<File[]>([]);
  const [choices,choose]=useState(new Map<string,number>());
  const [link,enable]=useState(plan.link);
  const [problem,fail]=useState("");
  const [waiting,wait]=useState(false);
  const autoPreview=useRef(false);
  const [result,review]=useState<{request:ReturnType<typeof controlPlanRequest>; value:PlanPreview}>();
  const lock=useRef(false),panel=useRef<HTMLDialogElement>(null),picker=useRef<HTMLInputElement>(null);
  const specimen=workspace.experiment_hierarchy!.nodes.find(n=>n.id===plan.node_id)!;
  const byId=new Map(workspace.samples.map(s=>[s.id,s]));
  const pending=new Map(rows.filter(r=>r.specimen_id===plan.node_id).map(r=>[r.id,r]));
  const parameters=plan.slots.flatMap(s=>s.parameter?[s.parameter]:[]);
  const count=plan.slots.filter(s=>s.sample_id&&specimen.sample_ids.includes(s.sample_id)).length;
  const request=useMemo(()=>controlPlanRequest({...plan,link},workspace,rows),[workspace,rows,plan,link]);
  const preview=request&&request===result?.request?result.value:undefined;
  const gain=useMemo(()=>{
    if(!preview)return;
    const state=preview.state;
    const nodes=workspace.experiment_hierarchy!.nodes.map(node=>node.id!==plan.node_id?node:
      {...node,control:{kind:"ordinary_specimen" as const,specimen_id:state.id}});
    const controls=[...state.donors.map(d=>d.sample_id)];
    if(state.config.universal_negative)controls.push(state.config.universal_negative.sample_id);
    return {view:{...workspace,experiment_hierarchy:{...workspace.experiment_hierarchy!,nodes},
      ordinary_specimens:[...(workspace.ordinary_specimens??[]),state]},
      targets:[...new Set([...controls,...preview.recipients])]};
  },[preview,workspace,plan]);
  const gains=useOrdinaryGainCheck(gain?.view??workspace,!!gain,undefined,plan.node_id,gain?.targets??[]);
  const blocked=busy||waiting;
  const dismiss=()=>{if(!busy&&!lock.current&&!setup)onClose()};
  useLayoutEffect(()=>{if(setup)return;const d=panel.current!;d.showModal();return ()=>d.close()},[setup]);
  const perform=async(fn:()=>Promise<void>)=>{
    if(blocked||lock.current)return;
    lock.current=true;wait(true);fail("");
    try{await fn()}catch(e){fail(diagnostic(e instanceof Error?e.message:String(e)))}
    finally{lock.current=false;wait(false)}
  };
  const upload=()=>perform(async()=>{
    const chosen=plan.slots.filter(s=>pending.has(s.id)&&choices.has(s.id)&&!s.sample_id);
    if(!chosen.length||new Set(choices.values()).size!==chosen.length)return;
    const selected=chosen.map(s=>files[choices.get(s.id)!]);
    const planned=chosen.map(s=>{
      const {follow,plannedMatrix,...rest}=pending.get(s.id)!;
      return {...rest,control_parameters:parameters};
    });
    const ok=await run(async()=>{
      const next=await importOrganized({files:selected,skip_inheritance:true,paths:selected.map(()=>[]),parent_id:null,planned});
      replace(afterFilling(rows,planned,next),planned,next);
      return next;
    });
    if(ok){autoPreview.current=chosen.length===selectable.length;choose(new Map());setFiles([]);review(undefined)}
  });
  const calculate=()=>perform(async()=>{
    if(!request)return;
    await run(async()=>{
      const value=await previewControlPlan(request);
      if(value.state.config.node_id!==plan.node_id||value.state.published!==link||
        value.state.config.controls.length!==parameters.length)throw Error("Control setup changed. Preview again.");
      review({request,value});
    });
  });
  useEffect(()=>{
    if(blocked||!autoPreview.current)return;
    autoPreview.current=false;
    if(request)void calculate();
  },[request,blocked]);
  const apply=()=>perform(async()=>{
    if(!request||!preview||gains.blocked)return;
    if(await run(()=>applyControlPlan(request,preview.base)))onApplied();
  });
  const missing=plan.slots.some(s=>s.sample_id?!specimen.sample_ids.includes(s.sample_id):!pending.has(s.id));
  const selectable=plan.slots.filter(s=>pending.has(s.id)&&!s.sample_id);
  const warning=missing?l("A tube was moved or removed. Check the specimen.","对照管已移动或删除，请核对标本。"):
    count===plan.slots.length&&!request?l("Check the specimen roster, channels and existing links.","请核对标本成员、通道及现有链接。"):"";
  return createPortal(<dialog className="tree-command-dialog control-plan-review" ref={panel} aria-labelledby="plan-review-title"
      data-step={preview?"review":"import"} onCancel={e=>{e.preventDefault();dismiss()}} onKeyDown={e=>e.stopPropagation()}>
    <header><strong id="plan-review-title">{l("Compensation controls","自动补偿对照")} · {specimen.name}</strong>
      <button data-plan-close="" aria-label={l("Close","关闭")} disabled={blocked} onClick={dismiss}><X size={15}/></button>
    </header>
    <div className="cpr-body">
      <div className="cpr-tools">
        <strong>{count} / {plan.slots.length}</strong>
        {!preview&&<button data-plan-edit="" disabled={blocked} onClick={()=>{fail("");edit("review");}}>
          <Settings2 size={13}/>{l("Setup…","设置…")}</button>}
        <span>{plan.pulse==="A"?l("Area","面积"):l("Height","高度")} · {plan.statistic==="median"?l("Median","中位数"):l("Mean","均值")}</span>
        <label data-link-scope={specimen.parent_id?"group":"file"}><input type="checkbox" disabled={blocked||!!preview} checked={link} onChange={e=>enable(e.target.checked)}/>
          {specimen.parent_id ? l("Link group samples","链接组内样本") : l("Link experiment samples","链接实验样本")}</label>
        {!!selectable.length&&<>
          <input hidden type="file" multiple accept=".fcs" ref={picker} aria-label={l("Control FCS files","对照 FCS 文件")}
            onChange={e=>{
              const all=Array.from(e.target.files??[]);e.target.value="";
              if(!all.length)return;
              if(all.some(f=>!f.size||!/\.fcs$/i.test(f.name))){
                setFiles([]);choose(new Map());fail(l("Select nonempty FCS files.","请选择非空 FCS 文件。"));return;
              }
              fail("");setFiles(all);choose(matchPlanFiles(plan.slots,all));
            }}/>
          <button data-plan-files="" disabled={blocked} onClick={()=>picker.current?.click()}>
            <FilePlus2 size={14}/>{l("Select FCS…","选择 FCS…")}
          </button>
        </>}
      </div>
      {!preview&&<>
        <div className="cpr-list"><table>
          <thead><tr><th>{l("Channel","通道")}</th><th>{l("Tube","管名")}</th><th>{l("File","文件")}</th><th>{l("Events","事件数")}</th></tr></thead>
          <tbody>{plan.slots.map(s=>{
            const sample=s.sample_id?byId.get(s.sample_id):undefined;
            const selected=choices.get(s.id);
            return <tr key={s.id} data-plan-slot={s.parameter??"Unstained"}>
              <td>{s.parameter??l("Unstained","未染")}</td><td>{sample?.display_name??pending.get(s.id)?.name??s.name}</td>
              <td>{sample?(sample.sourceName??sample.name):pending.has(s.id)&&!s.sample_id?
                <select disabled={blocked||!files.length} aria-label={s.name} value={selected??-1}
                  onChange={e=>choose(reassignFile(choices,s.id,Number(e.target.value)))}>
                  <option value={-1}>{l("Unassigned","待分配")}</option>
                  {files.map((f,i)=><option key={i} value={i}>{i+1} · {f.name}</option>)}
                </select>:"—"}</td>
              <td>{sample?formatNumber(sample.events,0):"—"}</td>
            </tr>
          })}</tbody></table></div>
        {files.length>0&&<span>{l("Check assignments","核对文件分配")} · {choices.size} / {files.length}</span>}
      </>}
      {preview&&request&&<><AutoGateReview request={request.input} preview={preview.gates} samples={workspace.samples}/>
        {link&&<div className="cpr-links">
          <strong>{l("New links","新增链接")} · {preview.recipients.length}</strong>
          <span>{l("Future compatible samples inherit this matrix.","后续导入的兼容样本也会继承此矩阵。")}</span>
          <div>{preview.recipients.map(id=>byId.get(id)?.display_name||byId.get(id)?.name||id).join(" · ")}</div>
        </div>}
        <div className="sharing-settings">{gains.panel}</div>
      </>}
      {!!(problem||warning||error)&&<p role="alert">{problem||warning||diagnostic(error??"")}</p>}
    </div>
    <footer>
      {!preview&&<button data-plan-drop="" disabled={blocked} onClick={async event=>{
        const button=event.currentTarget;
        const remove=await askConfirmation(
          l("This removes the plan and its unfilled controls. Loaded samples and the specimen will stay.",
            "将移除本计划及未填对照管。已载入的样本和标本节点会保留。"),
          {zh, owner:button, danger:true, title:l("Remove compensation plan?", "移除补偿计划？"),
            action:l("Remove plan","移除计划"),cancel:l("Cancel","返回")}
        );
        if(remove && !button.disabled && !lock.current)onDrop();
      }}>{l("Remove plan","移除计划")}</button>}
      <span role="status">{blocked?l("Working…","处理中…"):""}</span>
      {preview?<><button disabled={blocked} onClick={()=>review(undefined)}>{l("Back","返回")}</button>
        <button className="primary" data-plan-apply="" disabled={blocked||gains.blocked} onClick={apply}>
          {link?l("Apply and link","应用并链接"):l("Apply to specimen","应用到标本")}
        </button></>:<>
        <button disabled={blocked} onClick={dismiss}>{l("Close","关闭")}</button>
        {request&&<button data-plan-manual="" disabled={blocked} onClick={()=>void perform(()=>onManual(request.input,link))}>
          {l("Single-sample setup…","单样本设置…")}</button>}
        {selectable.length>0?<button className="primary" data-plan-import="" disabled={blocked||!choices.size} onClick={upload}>
          {l("Import","导入")} ({choices.size})</button>:
        <button className="primary" data-plan-open="" disabled={blocked||!request} onClick={calculate}>
          {l("Preview gates & matrix","预览门和矩阵")}</button>}
      </>}
    </footer>
    {setup&&<ControlPlanDialog workspace={workspace} rows={rows}
      editPlan={plan} initialLink={link} parentId={specimen.parent_id}
      busy={blocked} onClose={()=>setup==="direct"?onClose():edit(undefined)}
      onCreate={async draft=>{
        if(!await onEdit(draft))return false;
        const active=new Set<string|null>(draft.controls.map(c=>c.parameter));
        if(draft.unstained)active.add(null);
        const ids=new Set(plan.slots.filter(s=>active.has(s.parameter)).map(s=>s.id));
        choose(prev=>new Map([...prev].filter(([id])=>ids.has(id))));
        review(undefined);enable(draft.link);edit(undefined);return true;
      }}/>}
  </dialog>,document.body);
}
