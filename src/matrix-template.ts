import { bindPlannedMatrix, copyPlannedMatrix, validPlannedMatrix, type PlannedMatrix } from "./planned-matrix.ts";
import { compensationInverse } from "./ordinary-inverse.ts";
import type { SampleDetail } from "./sample-details";
import type { CompensationState, Sample } from "./types";

// A portable template describes the physical spillover basis in engine order.
// Neither acquired events nor a donor's analysis or links are serialized.
const format = "flowforge-compensation-template";
const axes = "receiver-by-source";
const instrumentTags = { model:"$CYT", serial:"$CYTSN", optics:"OPTICAL_CONFIGURATION" } as const;
type InstrumentKey = keyof typeof instrumentTags;
type Instrument = Partial<Record<InstrumentKey,string>>;
const keys = Object.keys(instrumentTags) as InstrumentKey[];
export type MatrixTemplate = { spillover: PlannedMatrix; instrument: Instrument; linearEncoding?: true };
export type MatchIssue = "source"|"channel"|"gain"|"protected"|"already"|"file"|"instrument"|"unstable"|"selection"|"encoding";
export type MatrixMatch = {
  issue?: MatchIssue;
  parameter?: string;
  model?: CompensationState;
  unknown?: boolean;
  changes?: number;
  indices?: number[];
};

function validId(v:unknown):v is string {
  return typeof v === "string" && v.length <= 256 && !!v && v.trim() === v && !/[\u0000-\u001f\u007f]/.test(v);
}

function instrumentOf(detail:SampleDetail):Instrument {
  const result:Instrument = {};
  for(const k of keys) {
    const values = Object.entries(detail.keywords).filter(([name])=>name.toUpperCase()===instrumentTags[k]);
    if(values.length===1 && validId(values[0][1])) result[k]=values[0][1];
  }
  return result;
}

function validInstrument(value:unknown):value is Instrument {
  return !!value && typeof value==="object" && !Array.isArray(value) &&
    Object.entries(value).every(([k,v])=>Object.hasOwn(instrumentTags,k)&&validId(v));
}

// Raw FCS values are not linearized on import. $PnE describes the file
// parameter, independent of detector gain mode and current matrix order.
function encoding(sample:Sample,detail:SampleDetail,m:PlannedMatrix) {
  const file=sample.source_original_channels??sample.original_channels;
  const tags=new Map<string,string>();
  const ambiguous=new Set<string>();
  for(const [name,value] of Object.entries(detail.keywords)) {
    const key=name.trim().toUpperCase();
    if(!/^\$P\d+[NE]$/.test(key))continue;
    if(tags.has(key))ambiguous.add(key);
    tags.set(key,value);
  }
  let known=true;
  for(const {name} of m.parameters) {
    const i=file.findIndex(c=>c.name===name);
    if(i<0||file.some((c,j)=>j!==i&&c.name===name))return {invalid:name};
    const n="$P"+(i+1)+"N",e="$P"+(i+1)+"E";
    if(ambiguous.has(n)||ambiguous.has(e)||(tags.has(n)&&tags.get(n)!==name))return {invalid:name};
    const raw=tags.get(e);
    if(!tags.has(n)||raw===undefined)known=false;
    if(raw!==undefined) {
      const parts=raw.split(",");
      if(parts.length!==2||parts.some(v=>!/^[-+]?(?:0+\.?0*|\.0+)(?:e[+-]?\d+)?$/i.test(v.trim())))
        return {invalid:name};
    }
  }
  return {known};
}

export function serializeMatrixTemplate({spillover,instrument,linearEncoding}:MatrixTemplate) {
  if((linearEncoding!==undefined&&linearEncoding!==true)||!validInstrument(instrument)||!validPlannedMatrix(spillover)||!compensationInverse(spillover.matrix).ok)
    throw Error("invalid");
  return JSON.stringify({format,version:1,axes,unit:"ratio",instrument,spillover,linearEncoding});
}

export function parseMatrixTemplate(text:string):MatrixTemplate {
  if(text.length>1024*1024)throw Error("invalid");
  const value=JSON.parse(text);
  if(!value || value.format!==format || value.version!==1 || value.axes!==axes || value.unit!=="ratio" ||
      (value.linearEncoding!==undefined&&value.linearEncoding!==true) ||
      Object.keys(value).length!==(value.linearEncoding?7:6) || !validInstrument(value.instrument) ||
      !validPlannedMatrix(value.spillover) || !compensationInverse(value.spillover.matrix).ok)
    throw Error("invalid");
  return {instrument:value.instrument,spillover:value.spillover,...(value.linearEncoding?{linearEncoding:true as const}:{})};
}

// effective_compensation_source_id names an available control in the hierarchy.
// This operation never copies hierarchy or creates a link. The applied link is
// compensation_source_id and remains subject to the planned matrix guards.
function matrixOnly(sample:Sample) {
  return sample.compensation_source_id===null ? {...sample,effective_compensation_source_id:null} : sample;
}

export function sampleMatrixTemplate(sample:Sample,detail:SampleDetail):MatrixTemplate {
  const spillover=copyPlannedMatrix(matrixOnly(sample),detail);
  const check=encoding(sample,detail,spillover);
  if(check.invalid)throw Error("Invalid or nonlinear $PnE");
  return {instrument:instrumentOf(detail),spillover,...(check.known?{linearEncoding:true as const}:{})};
}

// An unapplied default identity is not a saved matrix. Only an actual edit
// to an empty sample can supply a template in that case.
export function draftMatrixTemplate(sample:Sample,detail:SampleDetail,draft:CompensationState) {
  if(!sample.compensation_state && (sample.compensated || sample.compensation_copy?.can_receive===false ||
     !draft.matrix.some((r,i)=>r.some((v,j)=>i!==j && v!==0)))) throw Error("empty");
  if(sample.compensation_state && sample.compensation_state.method!=="compensation")throw Error("invalid");
  return sampleMatrixTemplate({...sample,compensation_state:draft,
    compensation_copy:sample.compensation_state?sample.compensation_copy:undefined},detail);
}

// Require the same set in the draft. The operator can explicitly change
// its parameter checkboxes first. Never drop unrelated rows, fill gaps with
// identity or silently add a pulse partner. Reindex both axes, not just one.
export function matchMatrixTemplate(
  source:MatrixTemplate,target:Sample,detail:SampleDetail,draft:CompensationState
):MatrixMatch {
  if(!validInstrument(source.instrument) || !validPlannedMatrix(source.spillover))return {issue:"source"};
  if(!compensationInverse(source.spillover.matrix).ok)return {issue:"unstable"};
  if((target.compensated&&!target.compensation_state) || draft.method!=="compensation")return {issue:"protected"};
  const binding=bindPlannedMatrix(source.spillover,matrixOnly(target),detail);
  if(binding.unavailable && binding.unavailable!=="already")
    return {issue:binding.unavailable,parameter:binding.parameter};
  const check=encoding(target,detail,source.spillover);
  if(check.invalid)return {issue:"encoding",parameter:check.invalid};
  const to=instrumentOf(detail);
  if(keys.some(k=>source.instrument[k] && to[k] && source.instrument[k]!==to[k]))
    return {issue:"instrument"};
  const indices=binding.indices;
  if(!indices || indices.length!==draft.channels.length || new Set(draft.channels).size!==indices.length ||
     draft.channels.some(i=>!indices.includes(i)))return {issue:"selection",indices};
  const order=draft.channels.map(i=>indices.indexOf(i));
  const matrix=order.map(i=>order.map(j=>source.spillover.matrix[i][j]));
  const changes=matrix.reduce((sum,row,i)=>sum+row.filter((v,j)=>draft.matrix[i]?.[j]!==v).length,0);
  if(!changes)return {issue:"already",indices};
  return {
    model:{method:"compensation",channels:[...draft.channels],matrix,weights:null},
    unknown:!source.linearEncoding || !check.known || binding.unknown || binding.unavailable==="already" || keys.some(k=>!source.instrument[k]||!to[k]),
    changes,indices
  };
}
