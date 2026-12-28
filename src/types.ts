export type Transform =
  | { type: "linear" }
  | { type: "log10" }
  | { type: "asinh"; cofactor: number }
  | { type: "logicle"; t: number; w: number; m: number; a: number };
export type Shape =
  | {
      type: "quadrant";
      center: [number, number];
      /** Right, up, left, down in transformed coordinates. */
      rays: [[number, number], [number, number], [number, number], [number, number]];
      part: number;
    }
  | {
      type: "rectangle";
      x_min: number;
      x_max: number;
      y_min: number;
      y_max: number;
    }
  | { type: "polygon"; vertices: [number, number][] }
  | {
      type: "ellipse";
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      angle: number;
    }
  | { type: "range"; min: number; max: number };
export interface Channel {
  name: string;
  label: string;
  range: number;
}
export interface EventWeightModel {
  mfi0: number; sd0: number; cv_limit: number; alpha: number; beta: number;
}
export interface SpectralBackground {
  detector_values:number[];
  addback:{mode:'source_workflow';normalization_indices:(number|null)[]}|{mode:'explicit';values:number[]};
}
export interface SpectralBasis {basis:'height'|'area';detector_indices:number[];source_indices:number[]}
export interface CompensationState {
  channels: number[];
  matrix: number[][];
  method: "compensation" | "ls" | "wls" | "wls_event" | "unmixed";
  weights: number[] | null;
  event_weight_models?: (EventWeightModel | null)[] | null;
  source_channels?: Channel[] | null;
  residual_matrix?: number[][] | null;
  /** Saved full output residual operator; reference H/A solves remain partitioned. */
  residual_full_matrix?: boolean;
  spectral_background?: SpectralBackground | null;
  spectral_bases?: SpectralBasis[] | null;
}
export interface FrozenReferenceOption {
  adaptation?:{normalization:"fixed"|"peak";use_qc_gain:boolean}|null;
  id:string; title:string; origin:import("./spectral-library-types").SpectralSelection;
  source:Channel|null; values:number[]|null; normalization_index:number|null;
  unavailable_reason:string|null; provenance:unknown;
}
export interface FrozenReferenceSource {name:string;role:"dye"|"af";owner:string|null;options:FrozenReferenceOption[]}
export interface FrozenCalibrationContext {
  reference_basis:import("./spectral-library-types").LibraryCalibration;
  recipient_basis:import("./spectral-library-types").LibraryCalibration;
  target_verified:boolean;
  qc_fallback?:boolean;
}
export interface FrozenReferenceSetup {
  native_calibration?:{version:number;accepted_template?:Record<string,unknown>|null;vacant_sources?:string[];assembly_qc?:[Record<string,number>|null,Record<string,number>|null]|null;alternative_setup?:FrozenReferenceSetup|null;setup_inventory?:NativeCopiedSetupRow[]|null;sources:{source_name:string;option_id:string;reference:Record<string,unknown>}[];backgrounds:Record<string,Record<string,unknown>>;recipient:import('./spectral-specimen-types').NativeSpectralContext|null;recipient_provenance:unknown}|null;
  residual_full_matrix?:boolean;
  calibration_context?:FrozenCalibrationContext|null;
  detectors:string[];paired:boolean;sources:FrozenReferenceSource[];
  backgrounds:{owner:string;families:{detector_indices:number[];values:number[]|null;unavailable_reason:string|null;use_qc_gain?:boolean|null}[]}[];
  selected:Record<string,string>;residual_names:string[];residual_matrix:number[][];calibration:unknown;
}
export type SpectralDraftOperation =
  | import('./native-source-import').NativeSourceImportOperation
  | {kind:'remove_source';identity:NativeCopiedSetupRow['identity']}
  | {kind:'references';active_owner:string|null;disabled_sources:string[];selections:{source_name:string;option_id:string}[]}
  | {kind:'outputs';active_owner:string|null;disabled_sources:string[]}
  | {kind:'clear'|'restore';family:'height'|'area'|'other'}
  | {kind:'reset_residual'}
  | {kind:'residual';source_names:string[];matrix:number[][]};
export interface SpectralDraftRequest {
  sample_id:string;
  base:{model:CompensationState;palette:CompensationPalette;acquisition_calibration:import('./spectral-library-types').LibraryCalibration|null};
  operations:SpectralDraftOperation[];
}
export interface SpectralDraftPreview {native_source_table?:NativeSourceTable|null;editor_frozen?:FrozenReferenceSetup|null;model:CompensationState;palette:CompensationPalette;residual_edit_sources:string[];residual_restore_sources:string[]}
export interface ApplyResidualEdit {
  sample_id:string;residual_matrix:number[][];clear_sources:string[];
}
export interface ApplyCopiedReferences {
  sample_id:string;active_owner:string|null;disabled_sources:string[];selections:{source_name:string;option_id:string}[];
}
export interface CompensationPalette {
  frozen?:FrozenReferenceSetup|null;
  revision:number;
  origin:{kind:'sample'|'spectral_specimen';id:string;name:string};
  owners:{name:string;af:string[]}[];
  dyes:string[];
  active_owner:string|null;
  disabled_sources:string[];
  available_sources:string[];
}
export interface FcsCompensationImportReport {
  keyword: string;
  status: "applied" | "invalid" | "unsupported";
  message: string;
}
export type NativeSavedField<T> = {status:'missing'|'null'} | {status:'invalid';error:string} | {status:'decoded';value:T};
export interface NativeImportInstrument {
  kind:'full'|'lite'; novo_cyte_type:NativeSavedField<number>; advanteon_type:NativeSavedField<number>;
  config_name:NativeSavedField<string>; for_cyte2:NativeSavedField<boolean>;
  system_information:NativeSavedField<(string|null)[]>; serial_number:NativeSavedField<string>;
  laser_config:NativeSavedField<{rows:NativeSavedField<NativeSavedField<{id:NativeSavedField<number>;location:NativeSavedField<number>;power:NativeSavedField<{kind:'finite';value:number}|{kind:'nan'}>;unprojected_fields:string[]}>[]>;unprojected_fields:string[]}>;
  unprojected_fields:string[];
}
export interface NativeImportInstrumentContext {full:NativeSavedField<NativeImportInstrument>;lite:NativeSavedField<NativeImportInstrument>}
export interface NativeSetupEmission {
  channel_id:number;
  channels:{rows:{id:number;display_name:string|null}[];missing_is_null:boolean};
}
export interface NativeCopiedSetupRow {
  identity:{kind:'control';sample_id:string}|{kind:'library';group_id:string}|{kind:'imported_library';instance_id:string};
  dye:string;source_name:string;is_unstained:boolean;selected:boolean;
  emission:NativeSavedField<NativeSetupEmission>;
  import_instrument?:NativeSavedField<NativeImportInstrumentContext>|null;
  imported_from?:import('./native-library-types').NativeLibraryRecord|null;
  reference:Record<string,unknown>;
  origins:import("./spectral-library-types").SpectralSelection[];
  bindings:{source_name:string;option_id:string}[];
}
/** Read-only editor projection. Saved source payloads stay independently retained. */
export interface NativeSourceTable {
  rows:NativeSourceTableRow[];
  order:'native_editor'|'stored_inventory'|'unavailable';
  unavailable_reason:string|null;
}
export interface NativeSourceTableRow {
  identity:NativeCopiedSetupRow['identity'];
  dye:string;source_name:string;selected:boolean;is_unstained:boolean;
  emission_display:string|null;emission_unavailable_reason:string|null;
  reference:NativeSourceReference|null;reference_unavailable_reason:string|null;
  selection:{bindings:NativeCopiedSetupRow['bindings'];available:boolean;reason:string|null};
  remove?:{available:boolean;reason:string|null};
  similarity:number|null;
  similarity_status:'available'|'selected'|'not_applicable'|'unavailable';
  similarity_unavailable_reason:string|null;
}
export interface NativeSourceReference {
  calibration:{channel_gains:NativeSavedField<Record<string,number>>};
  height:NativeSourcePulse|null;area:NativeSourcePulse|null;
}
export interface NativeSourcePulse {
  channels:string[];channel_parameters:string[];
  spectra:{dye:string|null;parameter:string|null;unstained_owner:string|null;auto_fluorescence:boolean|null;values:number[]|null}[];
  backgrounds:{name:string|null;parameter:string|null;unstained_owner:string|null;values:number[]|null}[];
}
export interface NativeAcquisition {
  detector_channels:Record<string,string>;
  linear_gain:NativeSavedField<boolean>;
  channel_gains:NativeSavedField<Record<string,number>>;
  height_qc:NativeSavedField<Record<string,number>>;
  area_qc:NativeSavedField<Record<string,number>>;
  laser_powers:NativeSavedField<Record<string,number>>;
  laser_power_percentages:NativeSavedField<Record<string,number>>;
  provenance:unknown;
}
export interface Sample {
  editable_fcs_available?: boolean;
  editable_fcs_restored?: boolean;
  display_name?: string;
  /** Available in the UI projection when the sample has been renamed. */
  sourceName?: string;
  /** Work list display field for live tables and reports, never a source identifier. */
  projectSpecimenNo?: string;
  /** Report display only. Neither the source plate identity nor a saved assignment. */
  project_plate?: { id: number; name: string };
  location?: {plate:string;well:string}|null;
  manual_location?:boolean;
  annotations?: import("./sample-details").LocalNotes;
  /** Transient values for the current report/export only. Never persist in the project. */
  statistical_keywords?: Record<string, string>;
  post_gain?: number[];
  native_acquisition?:NativeAcquisition|null;
  hidden_channel_indices?: number[];
  native_parameter_visibility?: Record<string,{available:boolean;skip:boolean}> | null;
  fcs_compensation_import?: FcsCompensationImportReport | null;
  fcs_only_unmixed?: boolean;
  fcs_detector_spectral?: boolean;
  fcs_import_basis_restored?: boolean;
  fcs_native_identity_restored?: boolean;
  residual_edit_sources?:string[];
  acquisition_calibration?:import("./spectral-library-types").LibraryCalibration|null;
  compensation_palette?: CompensationPalette|null;
  unavailable_channels?: Record<number,string>;
  id: string;
  name: string;
  events: number;
  channels: Channel[];
  compensated: boolean;
  compensation_state: CompensationState | null;
  compensation_copy?: {can_copy:boolean;copy_error:string|null;can_receive:boolean;receive_error:string|null;can_receive_residual?:boolean;can_receive_reference?:boolean;can_receive_full?:boolean};
  can_undo_compensation: boolean;
  can_redo_compensation: boolean;
  original_channels: Channel[]; source_original_channels?: Channel[];
  compensation_source_id: string | null;
  effective_compensation_source_id?: string | null;
  ordinary_control?: Omit<import('./ordinary-specimen-types').OrdinaryControlView,'sample_id'|'current_model'> | null;
  ordinary_source?: {specimen_id:string} | null;
  spectral_control?: import('./spectral-specimen-types').SpectralControl | null;
  reference_spectra?: import('./reference-types').LiveReference | null;
  auto_compensation?: import('./auto-compensation-types').LiveAutoCompensation | null;
  control_gate_groups?: import('./control-gate-types').ControlGateGroup[];
  compensation_control: boolean;
  compensation_group: string;
  plots: PlotState[];
  active_plot_id: string | null;
  gates: Gate[];
}
export interface GateBase {
  can_rename?: boolean;
  can_delete?: boolean;
  available?: boolean;
  unavailable_reason?: string | null;
  id: string;
  name: string;
  parent_id: string | null;
  count: number | null;
  percent_parent: number | null;
  percent_total: number | null;
}
export interface LogicalExpression {
  op:'and'|'or'|'not';
  left_id:string|null;
  right_id:string;
}
export interface GeometricGate extends GateBase {
  polygon_rule?: "ncf_grid_v1";
  logic?:never;
  shape: Shape;
  x: number;
  y: number;
  x_transform: Transform;
  y_transform: Transform;
  owner_plot_id?: string | null;
  dynamic_axes?: boolean;
}
export interface LogicalGate extends GateBase {
  logic:LogicalExpression;
  owner_plot_id?:never;
  dynamic_axes?:never;
}
export interface QualityGate extends GateBase { quality:{events:number;flagged:boolean;ranges:[number,number,number][];report:Record<string,unknown>}; logic?:never; shape?:never; owner_plot_id?:never; dynamic_axes?:never; }
export type Gate = GeometricGate | LogicalGate | QualityGate;
export const isGeometricGate=(gate:Gate):gate is GeometricGate=>'shape' in gate;
export const isLogicalGate=(gate:Gate):gate is LogicalGate=>'logic' in gate && !!gate.logic;
export interface PlotSettings {
  x: number;
  y: number;
  x_transform: Transform;
  y_transform: Transform;
  max_points: number;
}
export interface SpectrumConfig {
  detectors:string[];
  family:'height'|'area';
  mode:'original'|'smooth';
  y_transform:Transform;
  /** Raw intensity endpoints; null asks the engine to choose the display range. */
  y_range:[number,number]|null;
  auto_range?:'full_extent'|'fluorescence_staircase';
  log_floor?:number;
  display_policy?:'continuous_f64_v1'|'source_grid_f32_v1';
  markers?:{emission_detector:string;negative_gate_id:string|null;positive_gate_id:string|null}|null;
}
export interface SpectrumMarker {
  gate_id:string;
  role:'negative'|'positive';
  detector_index:number;
  range:[number,number]|null;
  available:boolean;
  unavailable_reason:string|null;
}
export interface SpectrumData {
  emission?:{group_id:string;detector:string;control_count:number}|null;
  display_exclusions?:{nonfinite_input:number;transform_domain:number;outside_grid:number;outside_density:number}[];
  display_policy?:SpectrumConfig['display_policy'];
  coordinate_space?:string;
  density_bounds?:[number,number];
  grid_size?:number;
  detectors:string[];
  y_edges:number[];
  counts:number[][];
  color_indices:number[][];
  included:number[];
  excluded:number[];
  markers:SpectrumMarker[];
  ticks:{value:number;label:string}[];
}
/** Value is in raw units; position uses the transformed plot coordinate space. */
export interface AxisTick { value:number; position:number; major:boolean }
export interface ContourData {
  grid_size:number;levels:number[];
  lines:{level:number;closed:boolean;points:[number,number][]}[];
  outliers:[number,number][];included:number;excluded:number;input_count?:number;population_total?:number;transform_excluded?:number;
}
export interface ScaleAxisDetail {
  below: number;
  above: number;
  invalid: number;
  /** Counts require an original channel or an explicit acquisition flag, respectively. */
  upper: number | null;
  limit: number | null;
  saturated: number | null;
}
export interface ScaleDetail {
  total: number;
  outside: number;
  x: ScaleAxisDetail;
  y: ScaleAxisDetail | null;
  upper: number | null;
  saturated: number | null;
  /** Union of outside, upper and saturated within the displayed population/window. */
  affected: number;
}
export interface PlotData {
  scale_detail?: ScaleDetail;
  population_total_is_preview?: boolean;
  event_grid?:import("./event-grid").EventGrid;
  scale_counts?:{outside:number;total:number};
  full_population_total?:number;
  contour?:ContourData;
  axis_ticks?: {x:AxisTick[];y:AxisTick[]};
  compact_axis_ticks?: {x:AxisTick[];y:AxisTick[]};
  spectrum?:SpectrumData|null;
  available?: boolean;
  unavailable_reason?: string | null;
  points: [number, number, boolean][];
  total: number;
  shown: number;
  bounds: [number, number, number, number];
  raw_bounds?: [number|null,number|null,number|null,number|null];
  bounds_is_preview?:boolean;
  sample_total?: number;
  population_total?: number | null;
  plot_id?: string;
  sample_id?: string;
  indices?: number[];
  histogram?: {
    bins: { x0: number; x1: number; count: number }[];
    included: number;
    excluded: number;
  } | null;
}
export interface Statistic {
  percentiles?: (number|null)[];
  hpcv?: number|null;
  ncf_156?: Record<"mean" | "cv" | "robust_sd" | "robust_cv" |
    "p05" | "p10" | "p20" | "p25" | "p75" | "p80" | "p84" | "p90" | "p95", number | null>;
  available?: boolean;
  unavailable_reason?: string | null;
  channel: string;
  count: number | null;
  valid_count: number | null;
  mean: number | null;
  median: number | null;
  sd: number | null;
  cv: number | null;
  robust_sd: number | null;
  robust_cv: number | null;
  p05: number | null;
  p25: number | null;
  p75: number | null;
  p95: number | null;
  min: number | null;
  max: number | null;
  geometric_mean: number | null;
}
export interface ExperimentNode {
  id: string;
  parent_id: string | null;
  name: string;
  kind: 'group' | 'specimen';
  sample_ids: string[];
  scope_enabled?: boolean;
  control: {kind:'ordinary';source_id:string} | {kind:'ordinary_specimen';specimen_id:string} | {kind:'spectral';specimen_id:string} | null;
}
export interface ExperimentHierarchy { name: string; nodes: ExperimentNode[]; }
export interface CompensationCopySource {kind:'ordinary_specimen'|'spectral_specimen';id:string;name:string;method:string;can_copy:boolean;copy_error:string|null}
export interface Workspace {
  /** This engine accepts ordered names in add_partition. Absent on older engines. */
  named_partitions?: boolean;
  /** Transient, full-population measurements for one requested quick-preview pair. */
  quick_comparison?: {gate_id:string; count:number; statistics:Statistic[]}[];
  compensation_inheritance?: import('./compensation-inheritance').ImportLink[];
  can_undo_inheritance?: boolean;
  can_undo_organization?:boolean;
  native_library_add?: import('./native-library-entry').NativeLibraryEntryInventory;
  ncf_spectral_restoration?: {
    recipe:string;
    owners:{owner_group_id:number;status:string;reason:string|null;controls:number;controls_updated_on_load:number;updated_sample_ids:string[]}[];
    limitations:string[];
  };
  ncf_ordinary_restoration?: {
    recipe: string;
    owners: {owner_group_id:number;status:string;reason:string|null;donors:number;recipients:number;recipients_updated_on_load:number}[];
    skipped_recipients: Record<string,string>;
    limitations: string[];
  };
  fcs_compensation_import?: FcsCompensationImportReport | null;
  fcs_only_unmixed?: boolean;
  fcs_detector_spectral?: boolean;
  fcs_import_basis_restored?: boolean;
  fcs_native_identity_restored?: boolean;
  compensation_copy_sources?: CompensationCopySource[];
  emission_axis_preferences?: {reuse_across_populations:boolean};
  can_undo_compensation?: boolean;
  can_redo_compensation?: boolean;
  experiment_hierarchy?: ExperimentHierarchy;
  explicit_experiment_hierarchy?: boolean;
  spectral_library?: import('./spectral-library-types').LibraryEntry[];
  ordinary_specimens?: import('./ordinary-specimen-types').OrdinarySpecimenView[];
  spectral_specimens?: import('./spectral-specimen-types').SpectralSpecimen[];
  edit_history?: {can_undo:boolean;can_redo:boolean;undo_label:string|null;redo_label:string|null;undo_sample_id?:string|null;redo_sample_id?:string|null};
  samples: Sample[];
  active_id: string | null;
  gates: Gate[];
  selected_gate: string | null;
  settings: PlotSettings;
  plot: PlotData | null;
  statistics: Statistic[];
  warnings: string[];
  elapsed_ms: number;
  plots: PlotState[];
  active_plot_id: string | null;
  plot_views: PlotView[];
}
export interface GateInput {
  polygon_rule?: GeometricGate["polygon_rule"];
  name: string;
  parent_id: string | null;
  shape: Shape;
  plot_id?: string;
}
export interface CompensationInput {
  channels: number[];
  matrix: number[][];
  method: "compensation" | "ls" | "wls" | "wls_event" | "unmixed";
  weights?: number[];
  event_weight_models?: (EventWeightModel | null)[] | null;
  source_channels?: Channel[] | null;
  residual_matrix?: number[][] | null;
  /** Saved full output residual operator; reference H/A solves remain partitioned. */
  residual_full_matrix?: boolean;
  spectral_background?: SpectralBackground | null;
  spectral_bases?: SpectralBasis[] | null;
}
export interface QuickCompensationInput {
  finalize_pulses?:boolean;
  interaction?:import('./quick-compensation').QuickInteraction;
  source: number;
  target: number;
  percent: number;
  plot_id?: string;
}

export type PlotKind = "scatter" | "density" | "contour" | "histogram" | "spectrum";
export interface AxisRanges { x:[number,number]|null; y:[number,number]|null }
/** A pair is ordered X then Y. Each belongs to a distinct visible parameter. */
export type PlotAxisChange = PlotLogicleEdit | { mode: "pair"; edits: [PlotLogicleEdit, PlotLogicleEdit] };
export type PlotLogicleEdit = {axis:"x"|"y"} & ({mode:"restore"|"automatic"}|{mode:"below_zero";magnitude:number});
export interface PlotLogicleSetting { transform:Transform; source?:{range:number;below_zero:number;automatic_population?:{gate_name:string|null}}; expired?:boolean }
export interface PlotState {
  allowed_kinds?: PlotKind[];
  can_rename?: boolean;
  can_delete?: boolean;
  axis_ranges?:AxisRanges;
  logicle_settings?:Record<number,PlotLogicleSetting>;
  spectrum?:SpectrumConfig|null;
  id: string;
  name: string;
  kind: PlotKind;
  contour_percent?:2|5|10;
  show_outliers?:boolean;
  settings: PlotSettings;
  population_gate_id: string | null;
  selected_gate_id: string | null;
  visible: boolean;
  order: number;
}
export interface PlotView {
  id: string;
  sample_id: string;
  data: PlotData;
  gates: Gate[];
}
export interface PlotDeleteImpact {
  plot_id: string;
  sample_id: string;
  owned_gate_ids: string[];
  dependent_plot_ids: string[];
  legacy_descendant_gate_ids: string[];
  dependent_logical_gate_ids?: string[];
}
export interface SamplePlotsImpact {
  sample_id: string;
  plot_ids: string[];
  owned_gate_ids: string[];
  legacy_descendant_gate_ids: string[];
  dependent_logical_gate_ids: string[];
  protected_plot_ids: string[];
}
export interface GateDeleteImpact {
  gate_id:string;
  sample_id:string;
  removed_gate_ids:string[];
  dependent_plot_ids:string[];
}
export interface PlotKindImpact extends PlotDeleteImpact {
  from_kind: PlotKind;
  to_kind: PlotKind;
  requires_confirmation: boolean;
}
export interface CreatePlotInput {
  parameter_selection?: 'height'|'area';
  axis_initialization?: 'references'|'explicit';
  axis_ranges?: AxisRanges|null;
  spectrum?:SpectrumConfig|null;
  sample_id?: string;
  name?: string;
  kind?: PlotKind;
  contour_percent?:2|5|10;
  show_outliers?:boolean;
  settings?: PlotSettings;
  population_gate_id?: string | null;
}

export interface MatrixCellRequest {sample_id:string;expected_model:CompensationState|null;model:CompensationInput;source:number;target:number;percent:number}
export interface BiVariateMatrixCellRequest {sample_id:string;base:string;matrix:number[][];source:number;target:number;percent:number}

export type MatrixCellSequenceRequest = MatrixCellRequest & {scope:'detector'|'parameter'};
export type BiVariateMatrixCellSequenceRequest = BiVariateMatrixCellRequest & {scope:'detector'|'parameter'};
