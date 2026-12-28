import type {NativeResidualCell,NativeResidualView,NativeSourceAction,NativeSourceDialogPreview,NativeSourceDialogRequest} from './spectral-specimen-types';
import {sameNativeSourceScope} from './native-source-scope';

export function nativeResidualFamily(name:string):'height'|'area'|null {
  return /-H$/.test(name)?'height':/-A$/.test(name)?'area':null;
}
export function nativeResidualEditable(view:NativeResidualView,source:string,receiver:string):boolean {
  return source!==receiver&&view.visible_source_names.includes(source)&&view.visible_source_names.includes(receiver)&&view.editable_sources.includes(source)&&
    nativeResidualFamily(source)!==null&&nativeResidualFamily(source)===nativeResidualFamily(receiver);
}
export function nativeResidualCopy(view:NativeResidualView,family:'height'|'area') {
  const labels=view.visible_source_names.filter(name=>nativeResidualFamily(name)===family);
  return {labels,values:labels.map(source=>labels.map(receiver=>String(view.matrix[view.source_names.indexOf(receiver)][view.source_names.indexOf(source)]*100)))};
}
/** Named, visible-cell paste. Invalid/protected cells are skipped individually;
 * numerical acceptance remains an ordered backend operation, never a matrix replacement. */
export function nativeResidualPaste(text:string,view:NativeResidualView,family:'height'|'area',row:number,column:number):NativeResidualCell[] {
  const number=(value:string)=>value.trim()!==''&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())?Number(value):NaN;
  let rows=text.replace(/\r\n?/g,'\n').split('\n').map(line=>line.split('\t'));
  if(rows[0]?.every(value=>!Number.isFinite(number(value))))rows=rows.slice(1);
  if(rows.length&&rows.every(values=>!Number.isFinite(number(values[0]??''))))rows=rows.map(values=>values.slice(1));
  const names=view.visible_source_names.filter(name=>nativeResidualFamily(name)===family),cells:NativeResidualCell[]=[];
  rows.forEach((values,r)=>values.forEach((text,c)=>{
    const source=names[Math.max(0,row)+r],receiver=names[Math.max(0,column)+c],percent=number(text);
    if(source&&receiver&&Number.isFinite(percent)&&percent>=-100&&percent<=100&&nativeResidualEditable(view,source,receiver))cells.push({source,receiver,coefficient:percent/100});
  }));
  if(cells.length>4096)throw Error('nativeSources.pasteLimit');
  return cells;
}

/** Every successful private operation is replayed in order; late/cancelled
 * previews cannot publish, and explicit review is independent of live matrix refresh. */
export class NativeSourceDraft {
  actions:NativeSourceAction[]=[];
  view:NativeSourceDialogPreview|null=null;
  revision=0;
  reviewedRevision:number|null=null;
  private generation=0;
  private tail:Promise<NativeSourceDialogPreview|null>=Promise.resolve(null);
  private queued=0;
  constructor(private opening:Omit<NativeSourceDialogRequest,'actions'|'base'>,
    private preview:(request:NativeSourceDialogRequest)=>Promise<NativeSourceDialogPreview>,
    private publish:(view:NativeSourceDialogPreview)=>void,
    private pending:(value:boolean)=>void,
    private review:(view:NativeSourceDialogPreview,firstAction:number,action?:NativeSourceAction)=>Promise<void>){}
  get canApply(){return this.queued===0&&!!this.actions.length&&this.view!==null&&this.reviewedRevision===this.revision;}
  invalidateReview(){this.reviewedRevision=null;}
  cancel(){this.generation++;this.queued=0;this.tail=Promise.resolve(null);this.pending(false);this.invalidateReview();}
  request():NativeSourceDialogRequest {return {...this.opening,actions:structuredClone(this.actions),base:this.view?.base};}
  run(action?:NativeSourceAction,explicitReview=false):Promise<NativeSourceDialogPreview|null> {
    const token=this.generation;
    if(action)this.invalidateReview();
    this.queued++;this.pending(true);
    const task=this.tail.catch(()=>null).then(async()=>{
      if(token!==this.generation)return null;
      const next=action?[...this.actions,action]:[...this.actions];
      if(next.length>512)throw Error('Native source Apply requires one to 512 operations');
      const result=await this.preview({...this.opening,actions:next});
      if(token!==this.generation)return null;
      if(!sameNativeSourceScope(this.opening.scope??{kind:'specimen'},result.scope))throw Error('nativeSources.scopeMismatch');
      await this.review(result,this.actions.length,action);
      if(token!==this.generation)return null;
      this.actions=structuredClone(next);this.view=result;if(action)this.revision++;
      if(explicitReview)this.reviewedRevision=this.revision;
      this.publish(result);return result;
    }).finally(()=>{if(token===this.generation){this.queued--;this.pending(this.queued>0);}});
    this.tail=task;return task;
  }
}
