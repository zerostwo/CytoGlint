import type {NativeLibraryRecord} from './native-library-types';
import {nativeArchiveJson} from './native-archive-json';
import type {FrozenReferenceSetup,NativeSourceTableRow} from './types';

export type NativeImportStatus = 'pass'|'incompatible'|'unavailable'|'filtered_out'|'confirmation_required'|'not_requested';
export interface NativeSourceImportOptions {
  edition?:'research'|'clinical_chinese'|'clinical_other'|null;
  serial_number?:string|null;
  exact_gains?:boolean;
}
export interface NativeSourceImportCompatibility {
  outcome:NativeImportStatus;
  checks:{code:string;status:NativeImportStatus;detail:string}[];
}
export interface NativeSourceImportReport {
  target_fingerprint:string;
  records:{id:string;revision:number;compatibility:NativeSourceImportCompatibility}[];
}
export interface NativeSourceImportOperation {
  kind:'import_sources';
  target_fingerprint:string;
  entries:{instance_id:string;record_json:string}[];
  options:NativeSourceImportOptions;
  confirm_gain_difference:boolean;
}
export interface NativeSourceImportStaged {
  instance_id:string;
  record_json:string;
  record:NativeLibraryRecord;
  compatibility:NativeSourceImportCompatibility;
}
export interface NativeSourceImportSnapshot {
  catalog:NativeLibraryRecord[];
  generation:number|null;
  report:NativeSourceImportReport|null;
  options:NativeSourceImportOptions;
  picked:string[];
  staged:NativeSourceImportStaged[];
  warningAccepted:boolean;
  busy:'loading'|'checking'|'confirming'|'committing'|null;
  error:string;
  closed:boolean;
  targetFingerprint:string|null;
}
export interface NativeSourceImportAdapter {
  loadCatalog:()=>Promise<{generation:number;native_entries?:NativeLibraryRecord[]}>;
  evaluate:(records:NativeLibraryRecord[],options:NativeSourceImportOptions)=>Promise<NativeSourceImportReport>;
  onConfirm:(operation:NativeSourceImportOperation)=>Promise<void>;
  onCancel:()=>void;
  createId?:()=>string;
}
export const nativeImportRecordKey=(record:Pick<NativeLibraryRecord,'id'|'revision'>)=>nativeArchiveJson([record.id,record.revision]);
export const nativeImportCanAdd=(status:NativeImportStatus|undefined)=>status==='pass'||status==='confirmation_required';
/** Exact archived Dye identities, including declarations whose last donor was
 * removed in the current outer draft. Output parameter labels are not dyes. */
export function existingNativeDyes(frozen:FrozenReferenceSetup|null|undefined,rows:NativeSourceTableRow[]):string[]{
  const names=new Set(rows.filter(row=>!row.is_unstained).map(row=>row.dye));
  const declared=new Set(frozen?.sources.filter(source=>source.role==='dye').map(source=>source.name)??[]);
  const template=frozen?.native_calibration?.accepted_template;
  for(const family of ['height','area']){
    const pulse=template?.[family];
    if(!pulse||typeof pulse!=='object'||!('spectra' in pulse)||!Array.isArray(pulse.spectra))continue;
    for(const spectrum of pulse.spectra)if(spectrum&&typeof spectrum==='object'&&typeof spectrum.parameter==='string'&&declared.has(spectrum.parameter)&&typeof spectrum.dye==='string'&&spectrum.dye)names.add(spectrum.dye);
  }
  return [...names];
}
const message=(error:unknown)=>error instanceof Error?error.message:String(error);

/** The backend alone decides compatibility. This controller owns only the
 * child dialog's isolated request/selection lifecycle and immutable payloads. */
export class NativeSourceImportController {
  private snapshot:NativeSourceImportSnapshot={catalog:[],generation:null,report:null,options:{exact_gains:false},picked:[],staged:[],warningAccepted:false,busy:null,error:'',closed:false,targetFingerprint:null};
  private epoch=0;
  private listeners=new Set<()=>void>();
  constructor(private adapter:NativeSourceImportAdapter) {}
  getSnapshot=()=>this.snapshot;
  subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>this.listeners.delete(listener);};
  private update(patch:Partial<NativeSourceImportSnapshot>){this.snapshot={...this.snapshot,...patch};for(const notify of this.listeners)notify();}
  private current(epoch:number){return !this.snapshot.closed&&epoch===this.epoch;}
  // React StrictMode may run effect cleanup then setup without remounting.
  // Invalidate pending work without permanently closing the draft controller.
  dispose(){this.epoch++;}
  async load(){
    if(this.snapshot.closed||this.snapshot.busy==='committing')return;
    const epoch=++this.epoch;this.update({busy:'loading',report:null,picked:[],error:''});
    try{
      const catalog=await this.adapter.loadCatalog();if(!this.current(epoch))return;
      const entries=catalog.native_entries??[];
      if(new Set(entries.map(nativeImportRecordKey)).size!==entries.length)throw new Error('Duplicate native library identities');
      // Freeze the exact signed snapshot at this catalog generation. Subsequent
      // catalog writes cannot change references already staged in this dialog.
      const copied=JSON.parse(nativeArchiveJson(entries)) as NativeLibraryRecord[];
      this.update({catalog:copied,generation:catalog.generation});
      const report=await this.adapter.evaluate(copied,this.snapshot.options);if(!this.current(epoch))return;
      this.validateReport(copied,report);this.update({report,busy:null});
    }catch(error){if(this.current(epoch))this.update({error:message(error),busy:null,report:null});}
  }
  private validateReport(records:NativeLibraryRecord[],report:NativeSourceImportReport){
    if(!report.target_fingerprint||this.snapshot.targetFingerprint!==null&&report.target_fingerprint!==this.snapshot.targetFingerprint)throw new Error('The target changed. Close and reopen Import from Library');
    const wanted=new Set(records.map(nativeImportRecordKey));
    const got=report.records.map(nativeImportRecordKey);
    if(got.length!==wanted.size||new Set(got).size!==got.length||got.some(key=>!wanted.has(key)))throw new Error('Native import compatibility report does not match requested references');
    if(this.snapshot.targetFingerprint===null)this.update({targetFingerprint:report.target_fingerprint});
  }
  async setOptions(options:NativeSourceImportOptions){
    if(this.snapshot.closed||this.snapshot.busy==='committing'||this.snapshot.busy==='loading')return;
    const epoch=++this.epoch;this.update({options:{...options},busy:'checking',report:null,picked:[],error:''});
    try{
      const report=await this.adapter.evaluate(this.snapshot.catalog,options);if(!this.current(epoch))return;
      this.validateReport(this.snapshot.catalog,report);this.update({report,busy:null});
    }catch(error){if(this.current(epoch))this.update({error:message(error),busy:null,report:null});}
  }
  pick(key:string,checked:boolean){
    if(this.snapshot.busy||this.snapshot.closed)return;
    const row=this.snapshot.report?.records.find(row=>nativeImportRecordKey(row)===key);
    if(!nativeImportCanAdd(row?.compatibility.outcome))return;
    this.update({picked:checked?[...new Set([...this.snapshot.picked,key])]:this.snapshot.picked.filter(k=>k!==key)});
  }
  add(keys:string[]=this.snapshot.picked){
    if(this.snapshot.busy||this.snapshot.closed)return;
    const staged=[...this.snapshot.staged];
    for(const record of this.snapshot.catalog){
      const key=nativeImportRecordKey(record);if(!keys.includes(key))continue;
      const compatibility=this.snapshot.report?.records.find(row=>nativeImportRecordKey(row)===key)?.compatibility;
      if(!compatibility||!nativeImportCanAdd(compatibility.outcome))continue;
      if(record.is_unstained&&staged.some(entry=>entry.record.is_unstained&&nativeImportRecordKey(entry.record)===key))continue;
      const instance_id=(this.adapter.createId??(()=>crypto.randomUUID()))();
      if(staged.some(entry=>entry.instance_id===instance_id)){this.update({error:'Duplicate native import instance identity'});return;}
      staged.push({instance_id,record_json:nativeArchiveJson(record),record,compatibility});
    }
    this.update({staged,picked:[],warningAccepted:false,error:''});
  }
  remove(instance:string){if(!this.snapshot.busy&&!this.snapshot.closed)this.update({staged:this.snapshot.staged.filter(row=>row.instance_id!==instance),warningAccepted:false,error:''});}
  acceptWarning(accepted:boolean){if(!this.snapshot.busy&&!this.snapshot.closed)this.update({warningAccepted:accepted});}
  cancel(){
    if(this.snapshot.closed||this.snapshot.busy==='committing')return false;
    this.epoch++;this.update({closed:true,busy:null});this.adapter.onCancel();return true;
  }
  async confirm(){
    if(this.snapshot.closed||this.snapshot.busy||!this.snapshot.staged.length)return;
    const epoch=++this.epoch;this.update({busy:'confirming',error:''});
    try{
      const staged=this.snapshot.staged;
      const records=[...new Map(staged.map(row=>[nativeImportRecordKey(row.record),JSON.parse(row.record_json) as NativeLibraryRecord])).values()];
      // Catalog display filters do not retroactively remove already added rows.
      const options:NativeSourceImportOptions={exact_gains:false,...(this.snapshot.options.edition?{edition:this.snapshot.options.edition}:{})};
      const report=await this.adapter.evaluate(records,options);if(!this.current(epoch))return;
      this.validateReport(records,report);
      const refreshed=staged.map(row=>({...row,compatibility:report.records.find(r=>nativeImportRecordKey(r)===nativeImportRecordKey(row.record))!.compatibility}));
      this.update({staged:refreshed});
      if(refreshed.some(row=>!nativeImportCanAdd(row.compatibility.outcome)))throw new Error('Some staged references are no longer available for import');
      const warning=refreshed.some(row=>row.compatibility.outcome==='confirmation_required');
      if(warning&&!this.snapshot.warningAccepted){this.update({busy:null,error:'Confirm the gain difference before continuing'});return;}
      this.update({busy:'committing'});
      await this.adapter.onConfirm({kind:'import_sources',target_fingerprint:this.snapshot.targetFingerprint!,entries:refreshed.map(({instance_id,record_json})=>({instance_id,record_json})),options,confirm_gain_difference:warning&&this.snapshot.warningAccepted});
      if(this.current(epoch))this.update({closed:true,busy:null});
    }catch(error){if(this.current(epoch))this.update({busy:null,error:message(error)});}
  }
}

export function nativeImportVisibleRecords(state:NativeSourceImportSnapshot,tab:'single'|'unstained',existingDyes:string[],existingOnly:boolean,showUnavailable:boolean){
  return state.catalog.filter(record=>record.is_unstained===(tab==='unstained'))
    .filter(record=>record.is_unstained||!existingOnly||existingDyes.includes(record.dye))
    .filter(record=>showUnavailable||nativeImportCanAdd(state.report?.records.find(row=>nativeImportRecordKey(row)===nativeImportRecordKey(record))?.compatibility.outcome));
}
