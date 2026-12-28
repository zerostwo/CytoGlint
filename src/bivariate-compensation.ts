import {validGrid} from './event-grid.ts';
import type {AxisRanges,PlotData, PlotLogicleSetting, Transform} from './types';

export type BiVariateFamily = 'height' | 'area' | 'other';
export type BiVariateMode = 'editing' | 'pre_editing' | 'blank';
export interface BiVariateAxis {
  index:number; matrix_index:number|null; name:string; label:string;
  family:BiVariateFamily; is_af:boolean; visible?:boolean; always_visible?:boolean;
}
export interface BiVariateAxisView {transform:Transform;range:[number,number]|null;logicle_setting?:PlotLogicleSetting}
export interface BiVariateSampleView {gate_name:string|null;axes:Record<string,BiVariateAxisView>}
export interface BiVariateDraft {
  view:BiVariateSampleView;
  /** Present on plot-only drafts from engines that resolve repeated names by ID. */
  create_by_gate_id?:boolean;
  sample_id:string; name:string; base:string; spectral:boolean;
  /** Ratios in detector/receiver rows and source columns. */
  matrix:number[][]; axes:BiVariateAxis[];
  editable:boolean[][]; clearable:boolean[][];
}
export interface BiVariateApplyRequest {sample_id:string; base:string; matrix:number[][];view?:BiVariateSampleView}
export interface BiVariateCreatePanel {x:number;y:number;axis_ranges:AxisRanges}
export interface BiVariateCreateRequest extends BiVariateApplyRequest {
  plots_only?:boolean;
  diagonal_histograms?:boolean;
  gate_id:string|null;panels:BiVariateCreatePanel[];
  x_transform:Transform;y_transform:Transform;kind:'density'|'scatter'|'contour';contour_percent?:2|5|10;
}
export const biVariatePanelKey=(panel:{x:number;y:number}):string=>`${panel.x}:${panel.y}`;
/** Only the engine's inverse-transformed bounds may become persistent raw axis ranges. */
export function biVariateViewport(data:PlotData|undefined,xTransform:Transform,yTransform:Transform):AxisRanges|null {
  if(!data||data.available===false||!data.raw_bounds||data.raw_bounds.length!==4)return null;
  const values=data.raw_bounds;
  if(data.histogram){
    const [lo,hi]=values;
    if(lo===null||hi===null||!Number.isFinite(lo)||!Number.isFinite(hi)||lo>=hi||(xTransform.type==='log10'&&lo<=0))return null;
    return {x:[lo,hi],y:null};
  }
  if(!values.every(value=>typeof value==='number'&&Number.isFinite(value)))return null;
  const [x0,x1,y0,y1]=values as [number,number,number,number];
  if(x0>=x1||y0>=y1||(xTransform.type==='log10'&&x0<=0)||(yTransform.type==='log10'&&y0<=0))return null;
  return {x:[x0,x1],y:[y0,y1]};
}
export function biVariateRectangleKeys(panels:{x:number;y:number}[],rows:number[],columns:number[],anchor:{x:number;y:number},end:{x:number;y:number}):string[]{
  const x0=rows.indexOf(anchor.x),x1=rows.indexOf(end.x),y0=columns.indexOf(anchor.y),y1=columns.indexOf(end.y);
  if([x0,x1,y0,y1].some(index=>index<0))return [];
  return panels.filter(panel=>{const x=rows.indexOf(panel.x),y=columns.indexOf(panel.y);return x>=Math.min(x0,x1)&&x<=Math.max(x0,x1)&&y>=Math.min(y0,y1)&&y<=Math.max(y0,y1);}).map(biVariatePanelKey);
}
export function biVariateAnchorRectangleKeys(panels:{x:number;y:number}[],anchor:{x:number;y:number},end:{x:number;y:number},columns=3):string[]{
  const first=panels.findIndex(panel=>biVariatePanelKey(panel)===biVariatePanelKey(anchor)),last=panels.findIndex(panel=>biVariatePanelKey(panel)===biVariatePanelKey(end));
  if(first<0||last<0)return [];
  const top=Math.min(Math.floor(first/columns),Math.floor(last/columns)),bottom=Math.max(Math.floor(first/columns),Math.floor(last/columns));
  const left=Math.min(first%columns,last%columns),right=Math.max(first%columns,last%columns);
  return panels.filter((_,index)=>Math.floor(index/columns)>=top&&Math.floor(index/columns)<=bottom&&index%columns>=left&&index%columns<=right).map(biVariatePanelKey);
}
/** Use the full display order, including rows and columns on other pages.
 * The fixed-X layout has three columns and six panels per page. */
export function biVariateRangeKeys(
  domain:{x:number;y:number}[], fixedX:boolean,
  start:{x:number;y:number}, end:{x:number;y:number},
):string[] {
  if (fixedX) return biVariateAnchorRectangleKeys(domain,start,end);
  const order=[...new Set(domain.map(p=>p.x))];
  return biVariateRectangleKeys(domain,order,order,start,end);
}

export function moveGridFocus(index:number, columns:number, total:number, key:string) {
  if (columns<1 || index<0 || index>=total) return index;
  switch(key) {
    case 'ArrowLeft': return index%columns ? index-1 : index;
    case 'ArrowRight': return (index+1)%columns && index+1<total ? index+1 : index;
    case 'ArrowUp': return index>=columns ? index-columns : index;
    case 'ArrowDown': return index+columns<total ? index+columns : index;
    case 'Home': return index-index%columns;
    case 'End': return Math.min(total,index-index%columns+columns)-1;
    default: return index;
  }
}
export function selectBiVariatePanels(previous:Record<string,BiVariateCreatePanel>,available:Record<string,BiVariateCreatePanel>,keys:string[],selected:boolean):Record<string,BiVariateCreatePanel>{
  const next={...previous};for(const key of keys){if(selected){if(available[key])next[key]=available[key];}else delete next[key];}return next;
}
export interface BiVariatePreviewRequest extends BiVariateApplyRequest {
  plots_only?:boolean;
  diagonal_histograms?:boolean;
  plot_type?:'density'|'scatter'|'contour';contour_percent?:2|5|10;
  mode:BiVariateMode; gate_id:string|null; panels:{x:number;y:number}[];
  max_events:number; x_transform:Transform; y_transform:Transform;axis_views?:Record<string,BiVariateAxisView>;resolve_axes?:boolean;initialize_axes?:number[];
}
export interface BiVariatePreview {
  sample_id:string; mode:BiVariateMode;
  panels:{x:number;y:number;data:PlotData}[];
  population_total:number; sample_total:number; preview_events:number;
  axis_views?:Record<string,BiVariateAxisView>;
}
export interface BiVariateAutoScaleRequest extends BiVariatePreviewRequest {auto_scale_axes:number[]}
export interface BiVariateBelowZeroAxis {index:number;maximum:number;minimum?:number}
export interface BiVariateBelowZeroRequest extends BiVariatePreviewRequest {below_zero_axes:BiVariateBelowZeroAxis[]}
export interface BiVariateBelowZeroPlan {axes:{index:number;maximum:number|null;minimum:number|null}[];panels:{x:number;y:number}[]}
export interface BiVariateAutoScaleResult {
  sample_id:string;mode:BiVariateMode;axis_views:Record<string,BiVariateAxisView>;
  updated_parameters:string[];unavailable_parameters:string[];
  preview_events:number;population_total:number;sample_total:number;
}
/** An unselected initiating plot acts alone; a selected plot propagates on the same axis. */
function biVariateAxisActionPanels(clicked:{x:number;y:number},selected:{x:number;y:number}[]):{x:number;y:number}[]{
  const key=biVariatePanelKey(clicked);
  return selected.some(panel=>biVariatePanelKey(panel)===key)?[clicked,...selected.filter(panel=>biVariatePanelKey(panel)!==key)]:[clicked];
}
export function biVariateAutoScaleAxes(clicked:{x:number;y:number},orientation:'x'|'y',selected:{x:number;y:number}[]):number[]{
  return [...new Set(biVariateAxisActionPanels(clicked,selected).filter(p=>orientation==='x'||p.x!==p.y).map(panel=>panel[orientation]))];
}
/** Automatic ranges need a current viewport; missing ones are explicitly preflighted, never guessed. */
export function biVariateBelowZeroPlan(clicked:{x:number;y:number},orientation:'x'|'y',selected:{x:number;y:number}[],views:Record<string,BiVariateAxisView>,names:Record<number,string>,viewports:Record<string,BiVariateCreatePanel>):BiVariateBelowZeroPlan|null {
  const axes:BiVariateBelowZeroPlan['axes']=[],panels:BiVariateBelowZeroPlan['panels']=[],seen=new Set<number>();
  for(const panel of biVariateAxisActionPanels(clicked,selected)){
    if(orientation==='y'&&panel.x===panel.y)continue;
    const index=panel[orientation];if(seen.has(index))continue;seen.add(index);
    const view=views[names[index]];if(!view||view.transform.type!=='logicle')return null;
    const bounds=view.range??viewports[biVariatePanelKey(panel)]?.axis_ranges[orientation];
    const valid=!!bounds&&bounds.every(Number.isFinite)&&bounds[0]<bounds[1];
    axes.push({index,minimum:valid?bounds![0]:null,maximum:valid?bounds![1]:null});
    if(!valid)panels.push({x:panel.x,y:panel.y});
  }
  return {axes,panels};
}
/** Paging bounds drawing, not the first-use axis domain of the configured plot grid. */
export function biVariateInitializationAxes(panels:{x:number;y:number}[]):number[]{
  return [...new Set(panels.flatMap(panel=>[panel.x,panel.y]))];
}
/** Auto Scale may change requested raw endpoints, never transforms, metadata, or other axes. */
export function validateBiVariateAutoScaleResult(request:BiVariateAutoScaleRequest,result:BiVariateAutoScaleResult,names:Record<number,string>):void {
  const before=request.axis_views??{},after=result.axis_views;
  const requested=new Set(request.auto_scale_axes.map(index=>names[index]));
  const updated=new Set(result.updated_parameters),unavailable=new Set(result.unavailable_parameters);
  const fail=()=>{throw Error('Bivariate Auto Scale returned inconsistent axis settings');};
  if(result.sample_id!==request.sample_id||result.mode!==request.mode||!after||Object.keys(before).length!==Object.keys(after).length||updated.size!==result.updated_parameters.length||unavailable.size!==result.unavailable_parameters.length)fail();
  if([...requested].some(name=>!name||!before[name]||(!updated.has(name)&&!unavailable.has(name)))||[...updated,...unavailable].some(name=>!requested.has(name))||[...updated].some(name=>unavailable.has(name)))fail();
  for(const [name,view] of Object.entries(before)){
    const fitted=after[name];
    if(!fitted||!validBiVariateAxisView(fitted)||!sameBiVariateValue(fitted.transform,view.transform)||!sameBiVariateValue(fitted.logicle_setting,view.logicle_setting))fail();
    if(updated.has(name)?fitted.range===null:!sameBiVariateValue(fitted.range,view.range))fail();
  }
}
/** Below-zero fitting may refit Logicle, retain conflicting bounds, or be a true numeric no-op. */
export function validateBiVariateBelowZeroResult(request:BiVariateBelowZeroRequest,result:BiVariateAutoScaleResult,names:Record<number,string>,gateName:string|null):void {
  const before=request.axis_views??{},after=result.axis_views;
  const requested=new Map(request.below_zero_axes.map(axis=>[names[axis.index],axis]));
  const updated=new Set(result.updated_parameters),unavailable=new Set(result.unavailable_parameters);
  const fail=()=>{throw Error('Bivariate Auto Below Zero returned inconsistent axis settings');};
  if(result.sample_id!==request.sample_id||result.mode!==request.mode||!after||Object.keys(before).length!==Object.keys(after).length||requested.size!==request.below_zero_axes.length||updated.size!==result.updated_parameters.length||unavailable.size!==result.unavailable_parameters.length)fail();
  if([...requested].some(([name])=>!name||before[name]?.transform.type!=='logicle'||(!updated.has(name)&&!unavailable.has(name)))||[...updated,...unavailable].some(name=>!requested.has(name))||[...updated].some(name=>unavailable.has(name)))fail();
  for(const [name,view] of Object.entries(before)){
    const fitted=after[name];
    if(!fitted||!validBiVariateAxisView(fitted))fail();
    if(!updated.has(name)){if(!sameBiVariateValue(fitted,view))fail();continue;}
    if(sameBiVariateValue(fitted,view))continue;
    const setting=fitted.logicle_setting,source=setting?.source,axis=requested.get(name)!;
    if(fitted.transform.type!=='logicle'||!fitted.range)fail();
    const retainedSetting=sameBiVariateValue(fitted.transform,view.transform)&&sameBiVariateValue(setting,view.logicle_setting);
    if(!retainedSetting&&(!setting||!sameBiVariateValue(setting.transform,fitted.transform)||setting.expired===true||!source||!Number.isFinite(source.range)||source.range<=0||!Number.isFinite(source.below_zero)||source.below_zero<0||!source.automatic_population||source.automatic_population.gate_name!==gateName))fail();
    const original=view.range??[axis.minimum,axis.maximum];
    if(!sameBiVariateValue(fitted.range,original)&&fitted.range![1]!==Math.max(axis.maximum,fitted.range![0]+1))fail();
  }
}
/** Bounds-only edits retain the fitted setting even when transport reorders transform keys. */
export function editedBiVariateAxisView(value:BiVariateAxisView,transform:Transform,range:[number,number]|null):BiVariateAxisView {
  const sameTransform=sameBiVariateValue(transform,value.transform);
  if(sameTransform&&sameBiVariateValue(range,value.range))return value;
  return {transform,range,...(sameTransform&&value.logicle_setting?{logicle_setting:value.logicle_setting}:{})};
}
function sameBiVariateValue(left:unknown,right:unknown):boolean {
  if(left===right)return true;
  if(!left||!right||typeof left!=='object'||typeof right!=='object')return false;
  const a=left as Record<string,unknown>,b=right as Record<string,unknown>;
  return Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(key=>Object.hasOwn(b,key)&&sameBiVariateValue(a[key],b[key]));
}
/** Accept only newly requested endpoints; saved/dormant/existing values remain untouched. */
export function resolvedBiVariateAxes(request:BiVariatePreviewRequest,response:BiVariatePreview,names:Record<number,string>):Record<string,BiVariateAxisView>{
  const returned=new Set(response.panels.map(biVariatePanelKey));
  if(response.sample_id!==request.sample_id||response.mode!==request.mode||response.panels.length!==request.panels.length||returned.size!==request.panels.length||request.panels.some(panel=>!returned.has(biVariatePanelKey(panel))))throw Error('Bivariate preview did not return the requested plot viewports');
  if(request.diagonal_histograms&&response.panels.some(({x,y,data})=>(x===y)!==!!data.histogram))throw Error('Bivariate preview did not return the requested plot viewports');
  if (!Number.isSafeInteger(response.sample_total) || !Number.isSafeInteger(response.population_total) || response.population_total < 0 ||
      response.population_total > response.sample_total ||
      response.preview_events !== Math.min(request.max_events,response.population_total) ||
      response.panels.some(({data}) => {
        const grid=data.event_grid;
        if(grid) return !!data.histogram || !!data.contour || !validGrid(grid,response.preview_events);
        const limit=Math.min(50000,Math.floor(80000 / request.panels.length));
        return data.available!==false && !data.histogram && !data.contour && response.preview_events>limit;
      })) throw Error('Bivariate preview did not return the requested plot viewports');
  const previous=request.axis_views??{};
  if(!request.resolve_axes)return previous;
  const axes=response.axis_views,endpoints=new Set((request.initialize_axes??biVariateInitializationAxes(request.panels)).map(index=>names[index]));
  if(!axes||Object.entries(previous).some(([name,view])=>!sameBiVariateValue(view,axes[name]))||[...endpoints].some(name=>!name||!axes[name])||Object.entries(axes).some(([name,view])=>!validBiVariateAxisView(view)||(!Object.hasOwn(previous,name)&&(!endpoints.has(name)||view.range===null))))throw Error('Bivariate preview returned inconsistent parameter axes');
  return axes;
}
/** In-flight initialization must never overwrite unrendered edits made with Live disabled. */
export function mergeResolvedBiVariateAxes(pending:Record<string,BiVariateAxisView>,requested:Record<string,BiVariateAxisView>,resolved:Record<string,BiVariateAxisView>):Record<string,BiVariateAxisView>{
  // Keep the accepted map's order: sorting UTF-16 keys can differ from the engine's order.
  const merged={...resolved,...pending};
  for(const [name,view] of Object.entries(resolved))if(!Object.hasOwn(pending,name)||sameBiVariateValue(pending[name],requested[name]))merged[name]=view;
  return merged;
}
export interface BiVariateRefreshedViewports {panels:BiVariateCreatePanel[];axis_views:Record<string,BiVariateAxisView>}
/** Refresh every selected viewport atomically, carrying first-use axes through bounded batches. */
export async function refreshBiVariateViewportsWithAxes(request:BiVariatePreviewRequest,send:(input:BiVariatePreviewRequest)=>Promise<BiVariatePreview>,cancelled:()=>boolean,axisNames:Record<number,string>={}):Promise<BiVariateRefreshedViewports|null>{
  const refreshed:BiVariateCreatePanel[]=[];let axis_views=request.axis_views??{};
  for(let offset=0;offset<request.panels.length;offset+=64){
    if(cancelled())return null;
    const panels=request.panels.slice(offset,offset+64),input={...request,panels,...(request.resolve_axes?{axis_views}:{})},response=await send(input);
    if(cancelled())return null;
    axis_views=resolvedBiVariateAxes(input,response,axisNames);
    const returned=new Map(response.panels.map(panel=>[biVariatePanelKey(panel),panel]));
    for(const panel of panels){
      const ranges=biVariateViewport(returned.get(biVariatePanelKey(panel))?.data,axis_views[axisNames[panel.x]]?.transform??request.x_transform,axis_views[axisNames[panel.y]]?.transform??request.y_transform);
      if(!ranges)throw Error('Bivariate preview has no valid raw axis range');
      refreshed.push({...panel,axis_ranges:ranges});
    }
  }
  return {panels:refreshed,axis_views};
}
/** Legacy callers retain the panel-only result. */
export async function refreshBiVariateViewports(request:BiVariatePreviewRequest,send:(input:BiVariatePreviewRequest)=>Promise<BiVariatePreview>,cancelled:()=>boolean,axisNames:Record<number,string>={}):Promise<BiVariateCreatePanel[]|null>{
  return (await refreshBiVariateViewportsWithAxes(request,send,cancelled,axisNames))?.panels??null;
}

export const matrixToDraftCells = (matrix:number[][]):string[][] => matrix.map(row=>row.map(value=>String(value*100)));
export function draftCellsToMatrix(cells:string[][],baseline?:number[][]):number[][]|null {
  const matrix=cells.map((row,r)=>row.map((value,c)=>{
    if(value.trim()==='')return NaN;
    const percent=Number(value),original=baseline?.[r]?.[c];
    return original!==undefined&&percent===original*100?original:percent/100;
  }));
  return matrix.every(row=>row.every(Number.isFinite))?matrix:null;
}
export function biVariateDirty(cells:string[][],baseline:number[][]):boolean {
  const matrix=draftCellsToMatrix(cells,baseline);
  return !matrix || matrix.length!==baseline.length || matrix.some((row,r)=>row.length!==baseline[r]?.length || row.some((value,c)=>value!==baseline[r][c]));
}
export const visibleBiVariateAxes=(draft:BiVariateDraft,family:BiVariateFamily,hideAF:boolean):BiVariateAxis[] => draft.axes.filter(axis=>axis.visible!==false&&(axis.family===family||axis.always_visible)&&(!hideAF||!axis.is_af));

/** Scope is the entire displayed family, independent of the grid's parameter filter. */
export function changeBiVariateScope(draft:BiVariateDraft,cells:string[][],axes:BiVariateAxis[],
  action:'clear'|'restore_all'|'restore_current',current:number|null|number[]):string[][] {
  const next=cells.map(row=>[...row]);
  const indices=axes.flatMap(axis=>axis.matrix_index===null?[]:[axis.matrix_index]);
  for(const target of indices)for(const source of indices){
    if(source===target)continue;
    const selected=Array.isArray(current)?current:current===null?[]:[current];
    if(action==='restore_current'&&!selected.includes(source)&&!selected.includes(target))continue;
    if(!(action==='clear'?draft.clearable:draft.editable)[target]?.[source])continue;
    next[target][source]=action==='clear'?'0':String(draft.matrix[target][source]*100);
  }
  return next;
}

/** A rectangular page preserves N×N row/column meaning; all axis pairs stay reachable. */
export function biVariateGridPage(axes:BiVariateAxis[],rowPage:number,columnPage:number,pageSize=3) {
  const pages=Math.max(1,Math.ceil((axes.length-1)/pageSize));
  const rows=axes.slice(0,-1).slice(Math.min(rowPage,pages-1)*pageSize,(Math.min(rowPage,pages-1)+1)*pageSize);
  const columns=axes.slice(1).slice(Math.min(columnPage,pages-1)*pageSize,(Math.min(columnPage,pages-1)+1)*pageSize);
  return {rows,columns,pages,panels:rows.flatMap(x=>columns.filter(y=>axes.indexOf(y)>axes.indexOf(x)).map(y=>({x:x.index,y:y.index})))};
}

type PlotGridGate = { id:string; name:string; available?:boolean };

// The plot-only selector distinguishes an explicit All (null) from a
// name-only carry that needs a user choice (undefined). Never round-trip a
// resolved ID through the legacy view, which stores only the gate name.
export function plotGridGateId(
  gates:readonly PlotGridGate[], saved:string|null|undefined, carry:string|null, pending=false,
):string|null|undefined {
  if(saved!==undefined)return gates.some(g=>g.id===saved&&g.available!==false)?saved:null;
  if(pending)return undefined;
  if(carry===null)return null;
  const matches=gates.filter(g=>g.name===carry&&g.available!==false);
  return matches.length>1?undefined:matches[0]?.id??null;
}

// Legacy engines verify the first matching label, counting unavailable gates.
// Preserve the full ordinal in the selector and never silently substitute an ID.
export function plotGridDuplicateGates(gates:readonly PlotGridGate[]) {
  const totals=new Map<string,number>();
  for(const {name} of gates)totals.set(name,(totals.get(name)??0)+1);
  const ordinals=new Map<string,number>(),duplicates=new Map<string,number>();
  for(const {name,id} of gates){
    if(totals.get(name)===1)continue;
    const ordinal=(ordinals.get(name)??0)+1;
    ordinals.set(name,ordinal);
    duplicates.set(id,ordinal);
  }
  return duplicates;
}

/** Name carry is explicit: null (All) overrides an incoming saved gate too. */
export function biVariateGateId(gates:{id:string;name:string;available?:boolean}[],name:string|null):string|null {
  return name===null?null:gates.find(gate=>gate.name===name&&gate.available!==false)?.id??null;
}
export function biVariateGateName(gates:{id:string;name:string}[],id:string|null):string|null {
  return gates.find(gate=>gate.id===id)?.name??null;
}
export function validBiVariateAxisView(view:BiVariateAxisView):boolean {
  const transform=view.transform;
  if(transform.type==='asinh'&&(!Number.isFinite(transform.cofactor)||transform.cofactor<=0))return false;
  if(transform.type==='logicle'&&(![transform.t,transform.w,transform.m,transform.a].every(Number.isFinite)||transform.t<=0||transform.m<=0||transform.w<0||2*transform.w>transform.m||transform.a < -transform.w||transform.a>transform.m-2*transform.w||transform.m+transform.a>100))return false;
  return view.range===null||(view.range.every(Number.isFinite)&&view.range[0]<view.range[1]&&(transform.type!=='log10'||view.range[0]>0));
}

export interface BiVariateQuickRequest {sample_id:string;base:string;matrix:number[][];source:number;target:number;percent:number;finalize_pulses?:boolean;finalize_only?:boolean}
export interface BiVariateQuickResolution {requested_percent:number;percent:number;retried:boolean;matrix:number[][];operator_changed?:boolean}
