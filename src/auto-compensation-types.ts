import type {CompensationState} from './types';

export interface AutoCompensationControl {
  parameter: string;
  sample_id: string;
  negative_gate_id: string | null;
  positive_gate_id: string;
  statistic: 'median' | 'mean';
}
export interface AutoCompensationInput {
  empty_population_policy?: 'require_events' | 'zero_statistics';
  target_sample_id: string;
  controls: AutoCompensationControl[];
  universal_negative?: {sample_id: string; gate_id: string} | null;
}
export interface AutoCompensationContribution {
  sample_id:string;
  parameter:string;
  owned_parameters:string[];
  /** Raw S[receiver][source] column; receiver names are canonical. */
  automatic_column:{parameter:string;receivers:string[];values:number[]};
}
export interface AutoGroupPreview {
  source_id:string;
  registered:boolean;
  scope:string|null;
  base:string;
  rows:import("./compensation-tree").TransferRow[];
  following:string[];
  excluded:string[];
}
export interface AutoCompensationReport {
  group_links?:AutoGroupPreview;
  contributions?:AutoCompensationContribution[];
  empty_population_policy?: 'require_events' | 'zero_statistics';
  channels: string[];
  /** Detector rows and source columns; the dialog transposes for display. */
  matrix: number[][];
  model: CompensationState;
  pairs: unknown[];
  populations: {
    parameter: string;
    sample_id: string;
    negative_sample_id: string;
    negative_gate_id: string;
    positive_gate_id: string;
    negative_events: number;
    positive_events: number;
  }[];
  warnings: string[];
}

export interface LiveAutoCompensation {
  input: AutoCompensationInput;
  automatic_model: CompensationState | null;
  manual_parameters: string[];
  status: 'valid' | 'invalid';
  error: string | null;
  report: AutoCompensationReport | null;
}

/** A read-only candidate. Generated IDs become valid only after confirming base. */
export interface AutoGatePreview {
  base: string;
  input: AutoCompensationInput;
  report: AutoCompensationReport;
  rows: {
    sample_id: string;
    /** null denotes the explicitly chosen unstained tube. */
    parameter: string | null;
    /** null when all needed gate roles are already bound. */
    proposal: import('./control-gate-types').ControlGateProposal | null;
  }[];
}
