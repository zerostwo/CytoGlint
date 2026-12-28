import {preferences as spacePreferences} from "./space-context.ts";
export type NewPlotFamily='height'|'area';
const key='flowforge.newPlotParameterFamily';
export function loadNewPlotFamily():NewPlotFamily {
  try { return spacePreferences.getItem(key)==='area'?'area':'height'; }
  catch { return 'height'; }
}
export function rememberNewPlotFamily(value:NewPlotFamily):void {
  try { spacePreferences.setItem(key,value); }
  catch { /* Keep the selected session preference when storage is unavailable. */ }
}
