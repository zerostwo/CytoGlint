import type {BackgroundSelection} from './reference-types';
import type {Sample} from './types';

/** Encoded choices keep automatic mode distinct even from a gate named control_main. */
export function backgroundOption(selection:BackgroundSelection):string {
 return selection.mode==='control_main'?'control_main':selection.gate_id?`gate:${selection.gate_id}`:'';
}
export function backgroundSelection(sample_id:string,option:string):BackgroundSelection {
 return option==='control_main'?{sample_id,gate_id:null,mode:'control_main'}:{sample_id,gate_id:option.startsWith('gate:')?option.slice(5):''};
}
export function validBackgroundSelection(selection:BackgroundSelection,sample:Sample|undefined):boolean {
 if(!sample||sample.id!==selection.sample_id)return false;
 return selection.mode==='control_main'?selection.gate_id===null:!!selection.gate_id&&sample.gates.some(gate=>gate.id===selection.gate_id);
}
