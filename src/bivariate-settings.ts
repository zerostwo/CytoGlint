export interface BiVariateSettings {
  is_height:boolean;show_matrix:boolean;hide_af:boolean;max_events:number;quick:boolean;
  plot_type:'density'|'scatter'|'contour';contour_percent?:2|5|10;layout:'all'|'anchor';live:boolean;zoom:number;
}
// One available channel is required, so no input dataset can exceed MAX_VALUES.
export const MAX_WINDOW_EVENTS=100_000_000;
export const BIVARIATE_PROFILE_KEY='flowforge.bivariate-settings.v1';
export const DEFAULT_BIVARIATE_SETTINGS:BiVariateSettings={is_height:true,show_matrix:true,hide_af:true,max_events:50000,quick:false,plot_type:'density',layout:'all',live:true,zoom:.5};
// The vendor minimum and 400px base are recovered; 100% is our explicit upper bound.
export const BIVARIATE_ZOOM_MIN=.2,BIVARIATE_ZOOM_MAX=1;
export function validBiVariateSettings(value:unknown):value is BiVariateSettings {
  if(!value||typeof value!=='object')return false;
  const v=value as Record<string,unknown>;
  if(Object.keys(DEFAULT_BIVARIATE_SETTINGS).some(key=>!Object.hasOwn(v,key))||Object.keys(v).some(key=>key!=='contour_percent'&&!Object.hasOwn(DEFAULT_BIVARIATE_SETTINGS,key)))return false;
  if(Object.hasOwn(v,'contour_percent')&&![2,5,10].includes(v.contour_percent as number))return false;
  return ['is_height','show_matrix','hide_af','quick','live'].every(key=>typeof v[key]==='boolean')&&
    typeof v.max_events==='number'&&Number.isInteger(v.max_events)&&v.max_events>=0&&v.max_events<=MAX_WINDOW_EVENTS&&
    (v.plot_type==='density'||v.plot_type==='scatter'||v.plot_type==='contour')&&(v.layout==='all'||v.layout==='anchor')&&
    typeof v.zoom==='number'&&Number.isFinite(v.zoom)&&v.zoom>=BIVARIATE_ZOOM_MIN&&v.zoom<=BIVARIATE_ZOOM_MAX;
}
export function readBiVariateProfile(storage:Pick<Storage,'getItem'>,key=BIVARIATE_PROFILE_KEY):{settings:BiVariateSettings|undefined;unavailable:boolean} {
  try{const raw=storage.getItem(key);if(!raw)return {settings:undefined,unavailable:false};const value=JSON.parse(raw);return {settings:value?.version===1&&validBiVariateSettings(value.settings)?{...value.settings}:undefined,unavailable:false};}
  catch{return {settings:undefined,unavailable:true};}
}
export function writeBiVariateProfile(storage:Pick<Storage,'setItem'>,settings:BiVariateSettings,key=BIVARIATE_PROFILE_KEY):boolean {
  try{storage.setItem(key,JSON.stringify({version:1,settings}));return true;}catch{return false;}
}
export function closingBiVariateSettings(settings:BiVariateSettings,spectral:boolean,openingHideAF:boolean):BiVariateSettings {
  return {...settings,hide_af:spectral?settings.hide_af:openingHideAF};
}
/** One metadata write in flight; newer edits replace pending values, never overtake a write.
 * A failure keeps the latest value for explicit flush/retry, without an automatic retry loop. */
export class BiVariateSettingsWriter {
  private pending:BiVariateSettings|null=null;
  private running:Promise<void>|null=null;
  private failure:unknown=null;
  private send:(value:BiVariateSettings)=>Promise<BiVariateSettings>;
  private failed:(error:unknown)=>void;
  private saved:()=>void;
  constructor(send:(value:BiVariateSettings)=>Promise<BiVariateSettings>,failed:(error:unknown)=>void,saved:()=>void){this.send=send;this.failed=failed;this.saved=saved;}
  push(value:BiVariateSettings){this.pending={...value};if(!this.failure)this.start();}
  private start(){
    if(this.running||!this.pending)return;
    this.running=this.drain().finally(()=>{this.running=null;if(this.pending&&!this.failure)this.start();});
  }
  private async drain(){
    while(this.pending){
      const value=this.pending;this.pending=null;
      try{await this.send(value);this.failure=null;this.saved();}
      catch(error){this.pending??=value;this.failure=error;this.failed(error);return;}
    }
  }
  async flush():Promise<boolean>{
    // Finish the current attempt, then permit at most one explicit retry.
    while(this.running)await this.running;
    if(this.failure)this.failure=null;
    this.start();
    while(this.running)await this.running;
    return !this.failure&&!this.pending;
  }
}

/** Plot-only preferences must never activate compensation tools or change the
 * compensation editor's layout, even when the browser retained an older profile. */
export function plotGridSettings(saved?:BiVariateSettings):BiVariateSettings {
  return {...DEFAULT_BIVARIATE_SETTINGS, zoom:.45, ...saved, layout:'all', quick:false, show_matrix:false};
}

// Plot displays are browser preferences. Persist an edit before the user can
// reload the tab. Never copy the editor's draft matrix or the user's data here.
type DisplayPatch = Partial<BiVariateSettings> & {grid?:boolean};
type DisplayState = {settings:BiVariateSettings;grid?:boolean;unavailable:boolean};

export class PlotGridDisplay {
  private pending?:DisplayPatch;
  private storage:Pick<Storage,'getItem'|'setItem'>;
  private key:string;
  constructor(storage:Pick<Storage,'getItem'|'setItem'>,profileKey:string) {
    this.storage=storage;
    this.key=profileKey+'.display';
  }
  read():DisplayState {
    try {
      const raw=this.storage.getItem(this.key);
      if(!raw)return {settings:plotGridSettings(),unavailable:false};
      const value=JSON.parse(raw);
      if(value?.version===1 && validBiVariateSettings(value.settings)){
        return {settings:plotGridSettings(value.settings),unavailable:false,
          ...(typeof value.grid==='boolean'?{grid:value.grid}:{})};
      }
    } catch { /* Storage denied or malformed profile. */ }
    return {settings:plotGridSettings(),unavailable:true};
  }
  save(change?:DisplayPatch):boolean {
    if(change)this.pending={...this.pending,...change};
    if(!this.pending)return true;
    // Merge just the changed controls with the latest stored values. Closing
    // an unchanged view must not replace edits already saved from another tab.
    const latest=this.read();
    if(latest.unavailable)return false;
    const {grid,...patch}=this.pending;
    const settings=plotGridSettings({...latest.settings,...patch});
    if(!validBiVariateSettings(settings))return false;
    try {
      this.storage.setItem(this.key,JSON.stringify({version:1,settings,
        grid:Object.hasOwn(this.pending,'grid')?grid:latest.grid}));
      this.pending=undefined;
      return true;
    } catch {return false;}
  }
}
