import {nativeArchiveJson} from './native-archive-json';
import type {LiveNativeLibraryCandidates,LiveNativeLibraryTarget,NativeLibraryAddCandidate,NativeLibraryAddDecision,NativeLibraryAddReport,NativeLibraryAddRequest,NativeLibraryRecord} from './native-library-types';
import type {NativeSavedField} from './types';
import type {UserLibrary} from './user-library-store';
const clone=<T,>(value:T):T=>JSON.parse(nativeArchiveJson(value));
export const nativeAddDecoded=<T,>(field:NativeSavedField<T>|undefined):T|undefined=>field?.status==='decoded'?field.value:undefined;
export const nativeAddMetadata=(record:NativeLibraryRecord)=>nativeAddDecoded(record.catalog?.source);
export function nativeAddName(record:NativeLibraryRecord):string {
 const metadata=nativeAddMetadata(record),name=nativeAddDecoded(metadata?.source_name);
 if(record.is_unstained)return record.dye;
 if(name!==undefined)return name;
 return [nativeAddDecoded(metadata?.marker),nativeAddDecoded(metadata?.display_name)||record.dye].filter(Boolean).join(' ');
}
export function nativeAddSerial(record:NativeLibraryRecord):string|undefined {
 const archived=nativeAddDecoded(record.catalog?.serial_number);
 return archived??(record.instrument.status==='decoded'?nativeAddDecoded(record.instrument.value.serial_number):undefined);
}
export function nativeAddAcquisition(record:NativeLibraryRecord):string {
 const value=nativeAddDecoded(nativeAddMetadata(record)?.acquisition_time);
 if(!value)return '';
 try{return new Date(Number((BigInt(value.wall_ticks)/10000000n-62135596800n)*1000n)).toISOString().slice(0,19).replace('T',' ');}catch{return '';}
}
/** Display order only. The controller always submits original capture order. */
export function nativeAddDisplayRows(candidates:NativeLibraryAddCandidate[],kind:'ordinary'|'unstained'){
 return candidates.filter(candidate=>candidate.record.is_unstained===(kind==='unstained')).slice().sort((left,right)=>{
  const dye=left.record.dye.localeCompare(right.record.dye,'en');if(dye)return dye;
  const time=(record:NativeLibraryRecord)=>nativeAddDecoded(nativeAddMetadata(record)?.acquisition_time)?.wall_ticks??'';
  const a=time(left.record),b=time(right.record);return a.length-b.length||a.localeCompare(b,'en');
 });
}
export interface NativeAddState {
 phase:'loading'|'picker'|'reviewing'|'prompt'|'blocked'|'committing'|'saved';
 candidates:NativeLibraryAddCandidate[];picked:string[];catalog:UserLibrary|null;
 report:NativeLibraryAddReport|null;capture:LiveNativeLibraryCandidates|null;
 decisions:NativeLibraryAddDecision[];emptyConfirmation:boolean;error:string;closed:boolean;reloadRequired:boolean;
}
export interface NativeAddAdapter {
 extract:(target:LiveNativeLibraryTarget)=>Promise<LiveNativeLibraryCandidates>;
 loadCatalog:()=>Promise<UserLibrary>;
 preview:(input:NativeLibraryAddRequest)=>Promise<NativeLibraryAddReport>;
 commit:(generation:number,entries:NativeLibraryRecord[])=>Promise<UserLibrary>;
 uuid:()=>string;now:()=>string;onSaved?:(catalog:UserLibrary)=>void;
}
export class NativeAddToLibraryController {
 private epoch=0;
 private listeners=new Set<()=>void>();
 private createdAt='';
 private submitted:NativeLibraryAddCandidate[]=[];
 private state:NativeAddState={phase:'loading',candidates:[],picked:[],catalog:null,report:null,capture:null,decisions:[],emptyConfirmation:false,error:'',closed:false,reloadRequired:false};
 constructor(readonly target:LiveNativeLibraryTarget,private adapter:NativeAddAdapter){}
 getSnapshot=()=>this.state;
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
 private update(patch:Partial<NativeAddState>){this.state={...this.state,...patch};this.listeners.forEach(listener=>listener());}
 private busy(){return ['loading','reviewing','committing'].includes(this.state.phase);}
 dispose(){this.epoch++;}
 cancel(){if(this.state.phase==='committing')return false;this.epoch++;this.update({closed:true});return true;}
 async load(){
  const epoch=++this.epoch;this.update({phase:'loading',error:'',closed:false});
  try{
   const [captured,catalog]=await Promise.all([this.adapter.extract(clone(this.target)),this.adapter.loadCatalog()]);
   if(epoch!==this.epoch||this.state.closed)return;
   const capture=clone(captured);
   if(capture.scope.specimen_id!==this.target.specimen_id||(capture.scope.sample_id??null)!==(this.target.sample_id??null))throw Error('Prepared references do not match the selected scope');
   const candidates=capture.entries.map(record=>{
    const metadata=nativeAddMetadata(record);
    // Native specimen picker initializes an empty saved SourceName from known
    // marker/display metadata. The direct-control path does not enter this VM.
    if(!this.target.sample_id&&!record.is_unstained&&metadata&&
     (metadata.source_name.status==='null'||metadata.source_name.status==='decoded'&&!metadata.source_name.value)&&
     [metadata.marker,metadata.display_name].every(field=>field.status==='decoded'||field.status==='null')){
     const name=[nativeAddDecoded(metadata.marker),nativeAddDecoded(metadata.display_name)||record.dye].filter(Boolean).join(' ');metadata.source_name={status:'decoded',value:name};
    }
    return {candidate_id:this.adapter.uuid(),record};
   });
   this.createdAt='';this.submitted=[];
   this.update({phase:'picker',candidates,picked:this.target.sample_id?candidates.map(candidate=>candidate.candidate_id):[],catalog:clone(catalog),capture,report:null,decisions:[],emptyConfirmation:false,reloadRequired:false});
   if(this.target.sample_id&&candidates.length)await this.add();
  }catch(error){if(epoch===this.epoch&&!this.state.closed)this.update({phase:'picker',error:String(error instanceof Error?error.message:error)});}
 }
 pick(id:string,checked:boolean){
  if(this.state.phase!=='picker'||this.state.closed||this.target.sample_id||!this.state.candidates.some(candidate=>candidate.candidate_id===id))return;
  this.update({picked:checked?[...new Set([...this.state.picked,id])]:this.state.picked.filter(value=>value!==id),report:null,decisions:[],emptyConfirmation:false,error:''});
 }
 edit(id:string,field:'source_name'|'note',value:string){
  if(this.state.phase!=='picker'||this.state.closed||this.target.sample_id)return;
  const candidate=this.state.candidates.find(candidate=>candidate.candidate_id===id),metadata=candidate&&nativeAddMetadata(candidate.record);
  if(!candidate||!metadata||(field==='source_name'&&candidate.record.is_unstained))return;
  if(value.length>(field==='source_name'?64:256)){this.update({error:field==='source_name'?'Source names are limited to 64 characters':'Notes are limited to 256 characters'});return;}
  const changed=clone(candidate),source=nativeAddMetadata(changed.record)!;
  source[field]={status:'decoded',value};
  this.update({candidates:this.state.candidates.map(row=>row.candidate_id===id?changed:row),report:null,decisions:[],error:''});
 }
 async add(){
  if(this.state.phase!=='picker'||this.state.closed||!this.state.catalog||this.state.reloadRequired)return;
  this.submitted=clone(this.state.candidates.filter(candidate=>this.state.picked.includes(candidate.candidate_id)));
  if(!this.submitted.length){this.update({emptyConfirmation:true});return;}
  this.createdAt=this.adapter.now();this.update({decisions:[],emptyConfirmation:false});await this.review();
 }
 dismissEmpty(){this.update({emptyConfirmation:false});}
 back(){if(this.busy()||this.state.closed)return;this.update({phase:'picker',report:null,decisions:[],emptyConfirmation:false,error:''});}
 async answer(replace:boolean,applyToSimilar:boolean){
  const prompt=this.state.report?.next_prompt;
  if(this.state.phase!=='prompt'||!prompt||this.state.closed)return;
  this.update({decisions:[...this.state.decisions,{candidate_id:prompt.candidate_id,replace,apply_to_similar:applyToSimilar}]});
  await this.review();
 }
 private async review(){
  const epoch=++this.epoch,catalog=this.state.catalog!;
  this.update({phase:'reviewing',error:''});
  try{
   const report=clone(await this.adapter.preview({existing:clone(catalog.native_entries??[]),candidates:clone(this.submitted),scope:this.target.sample_id?'sample':'specimen',decisions:clone(this.state.decisions),created_at:this.createdAt}));
   if(epoch!==this.epoch||this.state.closed)return;
   const ids=new Set(this.submitted.map(row=>row.candidate_id)),actions=report.actions;
   if(!Array.isArray(actions)||actions.some(row=>!ids.has(row.candidate_id))||new Set(actions.map(row=>row.candidate_id)).size!==actions.length||!Number.isSafeInteger(report.blocked)||report.blocked<0||!Number.isSafeInteger(report.unresolved)||report.unresolved<0)throw Error('Native Add review does not match the submitted references');
   if(report.blocked){this.update({report,phase:'blocked'});return;}
   if(report.next_prompt){
    const prompt=report.next_prompt,original=this.submitted.find(row=>row.candidate_id===prompt.candidate_id);
    if(!original||prompt.kind!==(original.record.is_unstained?'unstained':'ordinary')||!actions.some(row=>row.candidate_id===prompt.candidate_id&&row.outcome==='needs_decision')||!(catalog.native_entries??[]).some(row=>row.id===prompt.existing.id)||!report.unresolved)throw Error('Native Add review does not match the submitted references');
    this.update({report,phase:'prompt'});return;
   }
   if(report.unresolved||actions.length!==this.submitted.length||actions.some(row=>!['add','replace','skip'].includes(row.outcome)))throw Error('Native Add review does not match the submitted references');
   this.update({report,phase:'committing'});
   const saved=clone(await this.adapter.commit(catalog.generation,report.entries));
   this.update({catalog:saved,phase:'saved'});
   try{this.adapter.onSaved?.(saved);}catch(error){this.update({error:String(error instanceof Error?error.message:error)});}
  }catch(error){if(epoch===this.epoch&&!this.state.closed){const committing=this.state.phase==='committing';this.update({phase:'picker',error:String(error instanceof Error?error.message:error),reloadRequired:committing});}}
 }
 async reloadCatalog(){
  if(this.busy()||this.state.closed)return;
  const epoch=++this.epoch;this.update({phase:'loading',error:''});
  try{
   const catalog=clone(await this.adapter.loadCatalog());if(epoch!==this.epoch||this.state.closed)return;
   const picked=new Set(this.state.picked),candidates=this.state.candidates.map(row=>({...row,candidate_id:this.adapter.uuid()}));
   this.update({catalog,candidates,picked:candidates.filter((_,index)=>picked.has(this.state.candidates[index].candidate_id)).map(row=>row.candidate_id),phase:'picker',report:null,decisions:[],reloadRequired:false});
  }catch(error){if(epoch===this.epoch&&!this.state.closed)this.update({phase:'picker',error:String(error instanceof Error?error.message:error)});}
 }
}

export function nativeAddDiagnostic(message:string,locale:string){
 if(locale!=='zh-CN')return message;
 const labels:Record<string,string>={
  'Source names are limited to 64 characters':'来源名称最多 64 个字符',
  'Notes are limited to 256 characters':'备注最多 256 个字符',
  'Native Add review does not match the submitted references':'原生添加复核结果与提交参考不一致',
 };
 return labels[message]??message;
}
