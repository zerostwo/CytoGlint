import type {AutoCompensationControl,AutoCompensationInput} from './auto-compensation-types';
export interface NamedOrdinaryMatrix {parameters:string[];matrix:number[][]}
export interface OrdinarySpecimenConfig {node_id:string;controls:AutoCompensationControl[];universal_negative:NonNullable<AutoCompensationInput['universal_negative']>|null;empty_population_policy:'require_events'|'zero_statistics';reset_missing_negative?:boolean}
export interface OrdinaryControlReport {sample_id:string;parameter:string;negative_sample_id:string;negative_gate_id:string|null;positive_gate_id:string;negative_events:number|null;positive_events:number|null;reset_reason?:string;pairs:{source:string;target:string;estimate:unknown}[];warnings:string[];empty_population_policy:'require_events'|'zero_statistics'}
export interface OrdinaryControlView {sample_id:string;specimen_id:string;parameter:string;owned_parameters:string[];automatic_model:NamedOrdinaryMatrix|null;current_model:NamedOrdinaryMatrix;manual:boolean;status:'valid'|'invalid';error:string|null;report:OrdinaryControlReport|null}
export interface OrdinarySpecimenView {id:string;config:OrdinarySpecimenConfig;parameters:string[];aggregate:NamedOrdinaryMatrix;automatic_aggregate:NamedOrdinaryMatrix|null;donors:OrdinaryControlView[];published:boolean}
export interface OrdinarySpecimenOpening {base:unknown;config:OrdinarySpecimenConfig|null;state:OrdinarySpecimenView|null}
export interface OrdinarySpecimenRequest {node_id:string;base:unknown;config:OrdinarySpecimenConfig}
export interface OrdinarySpecimenPreview {state:OrdinarySpecimenView;moves:{sample_id:string;from_node_id:string;to_node_id:string}[]}
export function ordinaryNamedCoefficient(model:NamedOrdinaryMatrix|null,source:string,receiver:string):number|undefined {if(!model)return undefined;const row=model.parameters.indexOf(receiver),column=model.parameters.indexOf(source);return row<0||column<0?undefined:model.matrix[row]?.[column];}
export function ordinarySetupComplete(config:OrdinarySpecimenConfig):boolean {
 const gate=(id:string|null|undefined)=>!!id?.trim();
 return config.controls.length>0&&new Set(config.controls.map(row=>row.sample_id)).size===config.controls.length&&new Set(config.controls.map(row=>row.parameter)).size===config.controls.length&&(!config.universal_negative||(gate(config.universal_negative.sample_id)&&gate(config.universal_negative.gate_id)))&&config.controls.every(row=>gate(row.sample_id)&&gate(row.parameter)&&gate(row.positive_gate_id)&&(config.universal_negative?config.universal_negative.sample_id!==row.sample_id||config.universal_negative.gate_id!==row.positive_gate_id:gate(row.negative_gate_id)&&row.negative_gate_id!==row.positive_gate_id));
}

export interface OrdinaryRemovalRequest {specimen_id:string;sample_id:string;base:unknown}
export interface OrdinaryRemovalPreview {state:OrdinarySpecimenView;removed_sample_id:string;detached_node_id:string;attempted:number;applied:number;failures:{sample_id:string;baseline:'automatic'|'current';source:string;target:string;percent:number;reason:string}[];affected_sample_ids:string[]}

export interface OrdinaryNegativeRemovalPreview {state:OrdinarySpecimenView;removed_sample_id:string;detached_node_id:string;affected_sample_ids:string[];gate_updates:{sample_id:string;changed_gate_ids:string[];reasons?:string[]}[]}
