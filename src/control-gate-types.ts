import type {Workspace} from './types';

export type ControlGatePurpose='ordinary'|'spectral_stain'|'spectral_unstained';
export type SpectralGateProfile={kind:'generic'}|{kind:'novo_cyte_a10';third_party:boolean};
export interface ControlGateInput {
  purpose?:ControlGatePurpose;
  spectral_profile?:SpectralGateProfile;
  sample_id:string;
  source_parameter:string;
  mode:'area'|'height';
  shared_negative:boolean;
  inspection_parameters?:string[];
  regenerate_group_id?:string;
}
export interface ControlGateGroup {
  id:string;
  input:ControlGateInput;
  generator_version:string;
  scatter_channels?:string[]|null;
  plot_ids:string[];
  main_gate_id:string|null;
  negative_gate_id:string|null;
  positive_gate_id:string|null;
  manual_gate_ids:string[];
}
export interface ControlGateProposal {
  input:ControlGateInput;
  resolved_source:string;
  scatter_channels:string[]|null;
  main:{status:string;raw_vertices:[number,number][]|null;report:unknown;error:string|null};
  stain:{status:string;negative:[number,number]|null;positive:[number,number]|null;report:unknown;error:string|null};
  input_events:number;
  parent_events:number;
  negative_events:number;
  positive_events:number;
  warnings:string[];
  preview?:{scatter_points?:[number,number][];histogram?:{x:number[];counts:number[];negative:[number,number]|null;positive:[number,number]|null}|null};
}
export interface GeneratedControlGates {
  purpose?:ControlGatePurpose;
  group_id:string;
  sample_id:string;
  source_parameter:string;
  main_gate_id:string|null;
  negative_gate_id:string|null;
  positive_gate_id:string|null;
  plot_ids:string[];
}
export type ControlGateApplication=Workspace&{generated_control_gates:GeneratedControlGates};
