export interface MatrixDetector {id:string;name:string;parameters:[number|null,number|null,number|null]}
export interface DetectorMatrixLayout {third_party:boolean;detectors:MatrixDetector[];limitations?:string[]}
export interface DetectorCellPair {source:number;target:number;source_channel:number;target_channel:number}

/** Row eligibility belongs to the imported detector configuration, not the
 * current matrix domain or plot family. Missing dimensions still display the
 * getter defaults and have no writable pair. */
export function detectorsInMatrix(layout:DetectorMatrixLayout|null,_indices:ReadonlyMap<number,number>):MatrixDetector[]{
 return layout?.detectors??[];
}
/** Vendor-style display fallback uses exact zero, then applies the display
 * threshold only after H/A/bare lookup has selected the first nonzero value. */
export function detectorCellRatio(source:MatrixDetector,target:MatrixDetector,matrix:number[][],indices:ReadonlyMap<number,number>):number{
 const diagonal=source.id===target.id;
 let value=diagonal?1:0;
 for(let pulse=0;pulse<3;pulse++){
  const s=source.parameters[pulse],t=target.parameters[pulse];
  const sourceIndex=s===null?undefined:indices.get(s),targetIndex=t===null?undefined:indices.get(t);
  const candidate=sourceIndex===undefined||targetIndex===undefined?undefined:matrix[targetIndex]?.[sourceIndex];
  // H and A reads return defaults when missing. Bare is conditional on both
  // names existing, so an absent bare pair retains the Area reader's result.
  if(pulse<2||candidate!==undefined)value=candidate??(diagonal?1:0);
  if(candidate!==undefined&&candidate!==(diagonal?-1:0))break;
 }
 return Math.abs(value)<1e-10?0:value;
}
/** A displayed fallback may differ from the write pair: e.g. H=0/A=20 shows
 * 20, and confirming that displayed text writes through the complete H pair. */
export function detectorCellPair(source:MatrixDetector,target:MatrixDetector,layout:DetectorMatrixLayout,indices:ReadonlyMap<number,number>,editable:(target:number,source:number)=>boolean=()=>true):DetectorCellPair|null{
 if(source.id===target.id)return null;
 for(let pulse=0;pulse<(layout.third_party?3:2);pulse++){
  const source_channel=source.parameters[pulse],target_channel=target.parameters[pulse];if(source_channel===null||target_channel===null)continue;
  const s=indices.get(source_channel),t=indices.get(target_channel);if(s===undefined||t===undefined||!editable(t,s))continue;
  return {source:s,target:t,source_channel,target_channel};
 }
 return null;
}
export const detectorCellKey=(source:MatrixDetector,target:MatrixDetector)=>JSON.stringify([source.id,target.id]);

/** Labels may repeat; stable identities remain visible and never become keys. */
export function detectorDisplayNames(detectors:MatrixDetector[]):Map<string,string>{
 return new Map(detectors.map(detector=>[detector.id,detector.name!==detector.id||detectors.some(other=>other.id!==detector.id&&other.name===detector.name)?`${detector.name} (${detector.id})`:detector.name]));
}
