import { eventWindow } from './bivariate-grid.ts';
import { MAX_WINDOW_EVENTS } from './bivariate-settings.ts';
import { resolvedBiVariateAxes, type BiVariatePreview, type BiVariatePreviewRequest } from './bivariate-compensation.ts';

export type WindowDraft = { unit:'count'|'percent'; count:string; percent:string };
export type WindowChoice = { unit:'count'|'percent'; value:number };

export function windowChoice(draft:WindowDraft):WindowChoice|null {
  const {unit}=draft;
  const text=draft[unit].trim();
  if (!text) return null;
  const value=Number(text);
  if (unit==='count') return Number.isSafeInteger(value)&&value>=0&&value<=MAX_WINDOW_EVENTS ? {unit,value} : null;
  return value>0&&value<=100&&Math.round(value*100)/100===value ? {unit,value} : null;
}

export function windowEvents(total:number, choice:WindowChoice) {
  return eventWindow(total,choice.value,choice.unit==='percent'?choice.value:null);
}

// Work from the painted request. When Live is off a different gate, page or plot
// type can already be waiting for Update. Never publish trial axes to that draft.
export async function previewWindow(
  painted:BiVariatePreviewRequest, result:BiVariatePreview, names:Record<number,string>,
  events:number, overlay:boolean, preview:(request:BiVariatePreviewRequest)=>Promise<BiVariatePreview>,
  active:()=>boolean,
) {
  const check=(request:BiVariatePreviewRequest,data:BiVariatePreview)=>{
    resolvedBiVariateAxes(request,data,names);
    if (data.sample_total!==result.sample_total||data.population_total!==result.population_total)
      throw Error('Bivariate preview did not return the requested plot viewports');
  };
  const input={...painted,max_events:events};
  const data=await preview(input);
  if (!active()) return;
  check(input,data);
  if (!overlay) return {data};
  const rawInput={...input,mode:'blank' as const,plot_type:'scatter' as const};
  const raw=await preview(rawInput);
  if (!active()) return;
  check(rawInput,raw);
  return {data,raw};
}
