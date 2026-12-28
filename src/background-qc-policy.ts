import type {BackgroundQcFamily} from './spectral-library-types';
export const BACKGROUND_QC_FAMILIES:BackgroundQcFamily[]=['height','area'];
export function backgroundQcFamilies(detectors:string[]):BackgroundQcFamily[]{
 if(!detectors.length||detectors.some(name=>!/^.+-[HA]$/.test(name)))return [];
 return BACKGROUND_QC_FAMILIES.filter(family=>detectors.some(name=>name.endsWith(family==='height'?'-H':'-A')));
}
