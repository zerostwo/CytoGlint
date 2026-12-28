import type {CompensationState} from "./types";
import {sameSpectralBasis} from "./paired-spectral";
export type ResidualFamily = 'height' | 'area' | 'other';
export const residualFamily = (name: string): ResidualFamily =>
  name.endsWith('-H') ? 'height' : name.endsWith('-A') ? 'area' : 'other';

export function residualFamilies(accepted: string[], eligible: string[]): ResidualFamily[] {
  const present = new Set([...accepted, ...eligible].map(residualFamily));
  return (['height', 'area', 'other'] as const).filter(family => present.has(family));
}

/** The percentage editor displays sources in rows; stored matrices use source columns. */
export function clearResidualDraft(
  cells: string[][], accepted: string[], eligible: string[], family: ResidualFamily,
  previouslyCleared: string[],
): {cells: string[][]; clearSources: string[]} {
  const chosen = new Set(eligible.filter(name => residualFamily(name) === family));
  return {
    cells: cells.map((row, source) => chosen.has(accepted[source])
      ? row.map((_, target) => source === target ? '100' : '0') : [...row]),
    clearSources: [...new Set([...previouslyCleared, ...chosen])],
  };
}

/** Restore selected displayed source rows by identity, across every current receiver.
 * The opening baseline is immutable. Missing identities use identity defaults.
 */
export function restoreResidualDraft(
  cells: string[][], accepted: string[], eligible: string[], family: ResidualFamily,
  baseline: {names: string[]; cells: string[][]}, previouslyCleared: string[],
): {cells: string[][]; clearSources: string[]} {
  const chosen = new Set(eligible.filter(name => residualFamily(name) === family));
  const indices = new Map(baseline.names.map((name, index) => [name, index]));
  return {
    cells: cells.map((row, source) => chosen.has(accepted[source])
      ? row.map((_, target) => baseline.cells[indices.get(accepted[source]) ?? -1]?.[indices.get(accepted[target]) ?? -1]
        ?? (source === target ? '100' : '0'))
      : [...row]),
    clearSources: previouslyCleared.filter(name => !chosen.has(name)),
  };
}

/** Only an explicitly saved full operator opts out of the default family restriction.
 * This affects the residual stage, never the reference solver's basis partition.
 */
export function residualPairAllowed(state:CompensationState|null|undefined,source:number,target:number,names:string[],localSourceModel?:CompensationState|null):boolean {
  // A shared effective model may include another donor's full residual columns.
  // Live edits publish this member's own source model, which retains its profile.
  if(state?.residual_full_matrix&&(localSourceModel===undefined||localSourceModel?.residual_full_matrix))return true;
  return state?.method==='unmixed'
    ? residualFamily(names[source]??'')===residualFamily(names[target]??'')
    : sameSpectralBasis(state?.spectral_bases,source,target);
}

/** Retain the residual operator and its interpretation together on reference edits. */
export function retainedResidualState(state:CompensationState|null|undefined,names:string[],partitioned=!!state?.spectral_bases?.length):Pick<CompensationState,'residual_matrix'|'residual_full_matrix'> {
  const sameNames=JSON.stringify(state?.source_channels?.map(channel=>channel.name))===JSON.stringify(names);
  if(state?.residual_full_matrix){
    if(!partitioned)throw Error('paired.fullResidualRequiresBases');
    if(!sameNames)throw Error('paired.fullResidualIdentityChange');
  }
  return sameNames
    ? {residual_matrix:state?.residual_matrix,residual_full_matrix:state?.residual_full_matrix}
    : {residual_matrix:null};
}
