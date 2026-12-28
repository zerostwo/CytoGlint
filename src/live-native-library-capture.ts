import {nativeArchiveJson} from './native-archive-json';
import type {LiveNativeLibraryCandidates,LiveNativeLibraryTarget,NativeLibraryRecord} from './native-library-types';
import type {Workspace} from './types';

export interface LiveNativeLibraryOption {target:LiveNativeLibraryTarget;name:string;controls:{id:string;name:string}[]}
/** Picker membership is navigation only. Backend extraction decides eligibility. */
export function liveNativeLibraryOptions(workspace?:Workspace):LiveNativeLibraryOption[] {
 return (workspace?.spectral_specimens??[]).filter(group=>!!group.config.native_projection).map(group=>({
  target:{specimen_id:group.id},name:group.config.name,
  controls:(workspace?.samples??[]).filter(sample=>sample.spectral_control?.specimen_id===group.id||group.config.members.some(member=>member.sample_id===sample.id)).map(sample=>({id:sample.id,name:sample.name})),
 }));
}
export interface LiveNativeCaptureState {target:LiveNativeLibraryTarget|null;report:LiveNativeLibraryCandidates|null;picked:string[];busy:boolean;error:string}
const clone=<T,>(value:T):T=>JSON.parse(nativeArchiveJson(value));
export class LiveNativeLibraryCapture {
 private epoch=0;
 private listeners=new Set<()=>void>();
 private state:LiveNativeCaptureState={target:null,report:null,picked:[],busy:false,error:''};
 constructor(private readonly fetch:(target:LiveNativeLibraryTarget)=>Promise<LiveNativeLibraryCandidates>){}
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
 getSnapshot=()=>this.state;
 private update(patch:Partial<LiveNativeCaptureState>){this.state={...this.state,...patch};this.listeners.forEach(listener=>listener());}
 select(target:LiveNativeLibraryTarget|null){this.epoch++;this.update({target:target?clone(target):null,report:null,picked:[],busy:false,error:''});}
 reset(){this.select(null);}
 dispose(){this.epoch++;}
 async prepare(){
  if(!this.state.target)return;
  const epoch=++this.epoch,target=clone(this.state.target);
  this.update({report:null,picked:[],busy:true,error:''});
  try{
   const report=clone(await this.fetch(target));
   if(epoch!==this.epoch)return;
   if(report.scope.specimen_id!==target.specimen_id||(report.scope.sample_id??null)!==(target.sample_id??null))throw Error('Prepared references do not match the selected scope');
   if(!Array.isArray(report.entries)||!Array.isArray(report.unavailable)||!Array.isArray(report.limitations)||typeof report.scope.name!=='string'||report.limitations.some(item=>typeof item!=='string')||report.unavailable.some(item=>typeof item.source_key!=='string'||typeof item.reason!=='string'))throw Error('Invalid native reference preparation report');
   const ids=report.entries.map(entry=>entry.id);
   if(ids.some(id=>typeof id!=='string'||!id)||new Set(ids).size!==ids.length)throw Error('Prepared reference identities are invalid or duplicated');
   this.update({report,busy:false});
  }catch(error){if(epoch===this.epoch)this.update({report:null,picked:[],busy:false,error:error instanceof Error?error.message:String(error)});}
 }
 pick(id:string,checked:boolean){
  if(this.state.busy||!this.state.report?.entries.some(entry=>entry.id===id))return;
  this.update({picked:checked?[...new Set([...this.state.picked,id])]:this.state.picked.filter(value=>value!==id)});
 }
 /** Detached signed snapshots: parent review must not mutate prepared candidates. */
 selected():NativeLibraryRecord[]{return clone((this.state.report?.entries??[]).filter(entry=>this.state.picked.includes(entry.id)));}
}

export const liveNativeCaptureLabels={
 en:{title:'Current native control references',description:'Prepare references from a control sample or an entire native specimen. Extraction uses current control references in their own acquisition frame; specimen library references restore their recorded origin gain. Preparation does not modify the project or catalog.',specimen:'Native specimen',choose:'Choose a native specimen',control:'Capture scope',all:'Whole native specimen',prepare:'Prepare current references',preparing:'Preparing references…',empty:'No native spectral specimens available.',review:'Review selected captures',pick:'Capture prepared reference',unavailable:'Unavailable sources',limits:'Preparation limitations',none:'No references available for this scope.',scope:'Prepared scope',workflow:'Review selected captures, stage the reviewed import, then Apply native archive to save. Archive conflicts use entry IDs. Use Add to Library for native metadata matching.'},
 'zh-CN':{title:'当前原生对照参考',description:'从对照样本或整个原生标本准备参考。提取采用对照自身采集坐标下的当前参考；标本库参考恢复其记录的原始增益。准备操作不会修改项目或参考库。',specimen:'原生标本',choose:'选择原生标本',control:'捕获范围',all:'整个原生标本',prepare:'准备当前参考',preparing:'正在准备参考…',empty:'没有可用的原生光谱标本。',review:'预览所选捕获',pick:'捕获已准备参考',unavailable:'不可用来源',limits:'准备限制',none:'此范围没有可用参考。',scope:'已准备范围',workflow:'预览所选捕获、暂存已复核导入，再应用原生归档以保存。归档冲突按条目 ID 处理。使用“添加到参考库”进行原生元数据匹配。'},
};
export function liveNativeCaptureDiagnostic(message:string,locale:string){
 if(locale!=='zh-CN')return message;
 const known:Record<string,string>={'Prepared references do not match the selected scope':'准备的参考与所选范围不一致','Invalid native reference preparation report':'原生参考准备报告无效','Prepared reference identities are invalid or duplicated':'准备的参考身份无效或重复'};
 const backend:Record<string,string>={
  'Native Add to Library associated control setup is unavailable':'缺少此来源关联的对照设置，无法添加到原生参考库',
  'Native Add to Library requires acquired control data':'添加到原生参考库需要已采集的对照数据',
  'Native Add to Library requires control update or validation first':'请先更新或验证对照，再添加到原生参考库',
  'Native Add to Library is unavailable in compensation-matrix mode':'补偿矩阵模式不支持添加到原生参考库',
  'Native Add to Library acquisition provenance is unavailable':'缺少原生参考采集来源信息',
  'Native Add to Library channel provenance is unavailable':'缺少原生参考通道来源信息',
  'Native Add to Library is unavailable for third-party data':'第三方数据不支持添加到原生参考库',
  'Native Add to Library third-party acquisition flag is unavailable':'缺少第三方采集标记',
  'Native Add to Library source has no nonempty reference spectra':'此来源没有非空参考光谱',
  'Native Add to Library requires an existing spectral control specimen':'添加到原生参考库需要现有光谱对照标本',
  'Native Add to Library requires a source-owned native control specimen':'添加到原生参考库需要保留来源信息的原生对照标本',
  'Native Add to Library source context is unavailable':'缺少原生参考来源上下文',
  'Native Add to Library original setup order is unavailable':'缺少原生参考原始设置顺序',
  'Native Add to Library source registry is unavailable':'缺少原生参考来源注册信息',
  'Native Add to Library sample must be an owned control of this specimen':'所选样本必须是此标本所属的对照',
  'Native Add to Library owned control is missing':'此标本所属对照缺失',
  'Native Add to Library control identity is ambiguous':'原生对照身份不明确',
  'Native Add to Library setup identity is unavailable':'缺少原生库设置身份',
  'Native control source references are unavailable':'缺少原生对照来源参考',
  'Native library original-gain restoration requires non-null current gains':'恢复原始增益需要非空的当前增益',
  'Native library original-gain restoration requires non-null original gains':'恢复原始增益需要非空的原始增益',
  'Native library source coefficients are invalid':'原生库来源系数无效',
  'Native library source parameter is ambiguous':'原生库来源参数不明确',
  'Native library source coefficients are unavailable':'缺少原生库来源系数',
  'Native library source detector dimensions differ':'原生库来源探测器维度不一致',
  'Native library source has nonzero coefficients outside its saved pulse':'原生库来源在已保存脉冲范围之外含有非零系数',
  'Native library source parameter is absent from saved references':'已保存参考中缺少原生库来源参数',
  'Native library control source model is unavailable':'缺少原生库对照来源模型',
  'Native library control source identities are unavailable':'缺少原生库对照来源身份',
  'Native library setup reference is unavailable':'缺少原生库设置参考',
  'Native library setup pulse snapshots disagree':'原生库设置脉冲快照不一致',
  'Native library setup numerical source is unavailable':'缺少原生库设置数值来源',
  'Gain-map equality uses retained keys and values; original dictionary iteration order is unavailable.':'增益映射按保留的键和值比较；原始字典遍历顺序不可用。',
  'Preparation is read-only. Original-gain restoration affects the candidate snapshot, not the live specimen or library setup.':'准备操作为只读。原始增益恢复仅作用于候选快照，不修改当前标本或库设置。',
 };
 if(known[message]||backend[message])return known[message]??backend[message];
 const prefix='Native library preparation requires known ';
 if(message.startsWith(prefix))return '原生参考准备需要已知的'+({'source QC coefficients':'来源 QC 系数','current gains':'当前增益','original gains':'原始增益'}[message.slice(prefix.length)]??message.slice(prefix.length));
 return message;
}
