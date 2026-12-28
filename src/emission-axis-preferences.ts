import {preferences as spacePreferences} from "./space-context.ts";
const key='flowforge.emissionAxisPreferences';
export interface EmissionAxisPreferences {reuse_across_populations:boolean}
export function loadEmissionAxisPreferences():EmissionAxisPreferences {
  try {
    const value=JSON.parse(spacePreferences.getItem(key)??'null');
    if(value&&typeof value.reuse_across_populations==='boolean')
      return {reuse_across_populations:value.reuse_across_populations};
  } catch { /* Unavailable or invalid storage uses the default for this session. */ }
  return {reuse_across_populations:true};
}
export function rememberEmissionAxisPreferences(value:EmissionAxisPreferences):void {
  try {spacePreferences.setItem(key,JSON.stringify(value));}
  catch { /* The applied preference remains usable for this session. */ }
}
