import {formatAvailableNumber} from './availability';
import {useLayoutEffect, useRef, useState} from 'react';
import {GitMerge, RotateCcw, X} from 'lucide-react';
import './styles/LogicalGateEditor.css';
import {gateColor} from './GateStyle';
import type {PlotFormat} from './plot-format';
import {useI18n} from './i18n';
import type {LogicalGate, LogicalExpression, Sample} from './types';
import {availableLogicalOperands, logicalName, logicalParent, otherOperand} from './logical-expression';
export {availableLogicalOperands, logicalOperands} from './logical-expression';

export default function LogicalGateEditor({sample,gate,color,paletteColor,blackDefault,format,busy,error,onClose,onSave}:{
  sample:Sample;
  gate?:LogicalGate;
  color?:string;
  paletteColor?:string;
  blackDefault?:boolean;
  format:PlotFormat;
  busy:boolean;
  error:string;
  onClose:()=>void;
  onSave:(name:string,logic:LogicalExpression,color?:string)=>void;
}){
  const {t,diagnostic,locale}=useI18n();
  const labels = {and:t('logic.and'), or:t('logic.or'), not:t('logic.not')};
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector("input")?.select();
    return () => element.close();
  }, []);
  const candidates=availableLogicalOperands(sample.gates,gate?.id);
  const [op,setOp]=useState<LogicalExpression['op']>(gate?.logic.op??(candidates.length>1?'and':'not'));
  const [right,setRight]=useState(gate?.logic.right_id??candidates[candidates.length>1?1:0]?.id??'');
  const [left,setLeft]=useState(()=>otherOperand(candidates, right, gate?.logic.left_id));
  const names=new Map(sample.gates.map(g=>[g.id,g.name]));
  const taken=new Set(sample.gates.filter(g=>g.id!==gate?.id).map(g=>g.name));
  const duplicates=new Set<string>(), seen=new Set<string>();
  for (const g of candidates) {
    if (seen.has(g.name)) duplicates.add(g.name);
    seen.add(g.name);
  }
  const labelFor=(id:string)=>{
    const name=names.get(id)??'—';
    if (!name) return id;
    return duplicates.has(name) ? name+" · "+id : name;
  };
  const suggestion=logicalName(op,names.get(left)??'',names.get(right)??'',taken);
  // Projects store the label only. Follow the expression when the saved
  // label matches its generated form exactly. Keep all hand-edited drafts.
  const [customName,setCustomName]=useState<string | undefined>(
    () => gate?.name===suggestion ? undefined : gate?.name,
  );
  const name=customName??suggestion;
  const nameError=!name.trim()?'logic.missingName':taken.has(name.trim())?'logic.duplicateName':'';
  // An empty draft keeps the automatic, per-plot color. Do not create an
  // explicit override just because the dialog was opened or submitted.
  const [ink,setInk]=useState(color??"");
  const hex=ink.trim()?"#"+ink.trim().replace(/^#/,"").toLowerCase():"";
  const validInk=!hex || /^#[0-9a-f]{6}$/.test(hex);
  const fallback=blackDefault ? "#000000" : gate ? gateColor(gate.id,format,{paletteColor}) : format.gateColor;
  const parent=logicalParent(sample.gates,op,left,right);
  const valid=validInk&&!nameError&&name.trim().length<=32&&candidates.some(g=>g.id===right)
    &&(op==='not'||(left!==right&&candidates.some(g=>g.id===left)));
  const choose=(label:string,value:string,setValue:(value:string)=>void)=>(
    <label>{t(label)}
      <select aria-label={t(label)} value={value} disabled={busy} title={labelFor(value)}
        onChange={e=>setValue(e.target.value)}>
        {candidates.map(g=><option key={g.id} value={g.id}>
          {labelFor(g.id)} · {formatAvailableNumber(g.count,g.available,0)}
        </option>)}
      </select>
    </label>
  );
  return <dialog ref={dialog} className="ff-preferences logical-gate-dialog" aria-labelledby="logical-gate-title"
    onCancel={e=>{e.preventDefault(); if (!busy) onClose();}}>
    <header>
      <strong id="logical-gate-title"><GitMerge size={14}/>{t(gate?'logic.editTitle':'logic.createTitle')}</strong>
      <button type="button" aria-label={locale==="zh-CN"?"关闭":"Close"} disabled={busy} onClick={onClose}><X size={15}/></button>
    </header>
    {!candidates.length?<p>{t('logic.noGates')}</p>:<form id="logical-gate-form"
      onSubmit={e=>{
        e.preventDefault();
        if(valid&&!busy) onSave(name.trim(),{op,left_id:op==='not'?null:left,right_id:right},hex||undefined);
      }}>
      <div className="logical-gate-name">
        <label htmlFor="logic-name">{t('app.gateName')}</label>
        <div>
          <input id="logic-name" maxLength={32} aria-label={t('app.gateName')} value={name} title={name}
            aria-invalid={!!nameError} onChange={e=>setCustomName(e.target.value)} disabled={busy}/>
          <button type="button" data-logic-name-auto="" aria-label={t('logic.resetName')} title={t('logic.resetName')}
            disabled={busy||customName===undefined} onClick={()=>setCustomName(undefined)}><RotateCcw size={13}/></button>
        </div>
      </div>
      <div className="logical-gate-color">
        <label htmlFor="logic-color">{t('logic.color')}</label>
        <div>
          <input id="logic-color" type="color" disabled={busy}
            value={hex&&validInk?hex:fallback} onChange={e=>setInk(e.target.value)}/>
          <input data-logic-hex="" type="text" onFocus={e=>e.target.select()} autoComplete="off" spellCheck={false}
            disabled={busy} aria-label={t('logic.hex')} aria-invalid={!validInk} placeholder={t('logic.auto')}
            value={ink} onChange={e=>setInk(e.target.value)}/>
          <button type="button" data-logic-auto="" aria-label={t('logic.resetColor')} title={t('logic.resetColor')}
            disabled={busy||!ink} onClick={()=>setInk("")}><RotateCcw size={13}/></button>
        </div>
      </div>
      <label>{t('logic.operator')}<select aria-label={t('logic.operator')} value={op} onChange={e=>{
        const value=e.target.value as LogicalExpression['op'];
        if(op==='not'&&value!=='not') setLeft(otherOperand(candidates,right,left));
        setOp(value);
      }} disabled={busy} title={labels[op]}>
        {(['and','or','not'] as const).map(value=>
          <option key={value} value={value} disabled={value!=='not'&&candidates.length<2}>
            {labels[value]}
          </option>)}
      </select></label>
      {op!=='not'&&choose('logic.left',left,setLeft)}
      {choose(op==='not'?'logic.operand':'logic.right',right,setRight)}
      <div className="logical-gate-preview"><strong>{t('logic.expression')}</strong><span>{op==='not'?`NOT ${labelFor(right)}`:`${labelFor(left)} ${op.toUpperCase()} ${labelFor(right)}`}</span><span>{t('logic.parentScope',{name:parent?labelFor(parent):t('app.allEvents')})}</span></div>
      {!valid&&<p className="inline-error" role="alert">{t(!validInk?'logic.invalidColor':nameError||(op!=='not'&&left===right?'logic.same':'logic.invalid'))}</p>}
      {error&&<p className="inline-error" role="alert">{diagnostic(error)}</p>}
      <details>
        <summary>{locale==="zh-CN"?"计算说明":"How gates combine"}</summary>
        {t("logic.explanation")}
      </details>
    </form>}
    <footer>
      <button className="secondary" type="button" disabled={busy} onClick={onClose}>{t('plots.cancel')}</button>
      {!!candidates.length&&<button type="submit" form="logical-gate-form" disabled={busy||!valid}>{t('edit.apply')}</button>}
    </footer>
  </dialog>;
}
