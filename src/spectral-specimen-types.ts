import type {BackgroundSelection} from './reference-types';
import type {CompensationState,EventWeightModel,ExperimentHierarchy,NativeSavedField} from './types';
import type {BackgroundQcFamily,LibraryCalibration,LibrarySnapshot,SpectralSelection,UnstainedOwner} from './spectral-library-types';
export interface SpectralSpecimenSource {source_name:string;selection:SpectralSelection;role:'dye'|'af';unstained_owner?:UnstainedOwner|null}
export type ControlMaterial='cells'|'beads'|'unknown';
export type BackgroundPolicy='automatic'|'none'|'explicit';
export type SpectralResidualSelection={kind:'control';sample_id:string}|{kind:'identity'};
export interface SpectralSpecimenMember {sample_id:string;assembly?:'aggregate'|'local_only';implicit_self_sources?:boolean;residual_overrides?:{source_name:string;selection:SpectralResidualSelection}[];background_policy?:BackgroundPolicy|null;own_sources:string[];overrides?:{source_name:string;selection:SpectralSelection}[];auto_update:boolean;active_unstained_owner?:UnstainedOwner|null;disabled_sources:string[]}
export type CommonCalibrationSource={kind:'sample';sample_id:string}|{kind:'planned';id:string}|{kind:'library';setup_id:string};
export type CommonCalibrationControl={kind:'sample';sample_id:string;detectors:string[]}|{kind:'planned';id:string;name:string;detectors:string[];calibration:LibraryCalibration};
export interface AutomaticCalibrationBasis {controls:CommonCalibrationControl[];libraries:string[]}
export interface CommonCalibrationReport {mode:'explicit'|'automatic';calibration:LibraryCalibration|null;detectors:string[];base:CommonCalibrationSource|null;gains:CommonCalibrationSource|null;lasers:CommonCalibrationSource|null;qc_candidate:CommonCalibrationSource|null;qc:CommonCalibrationSource|null;diagnostics:string[];error:string|null}
export interface SpecimenCalibrationWorkflow {automatic_basis?:AutomaticCalibrationBasis|null;samples:Record<string,LibraryCalibration>;qc_sources:Record<string,string[]>;qc_backgrounds:string[];qc_background_families?:Record<string,BackgroundQcFamily[]>}
export interface SavedSpectralBaseline {model:CompensationState}
/** Immutable native calibration payloads are interpreted by the Rust engine. */
export interface NativeSpectralContext {gains:Record<string,unknown>;lasers:Record<string,unknown>}
export interface NativeUnstainedControl {sample_id:string;name:string;selected:boolean;af_sources:string[]}
export interface NativeAfBinding {dye:string;sources:string[];positive_sample_id:string;positive_gate_name:string;negative_sample_id?:string|null;negative_gate_name?:string|null}
export interface NativeAfProfile {unstained_controls:NativeUnstainedControl[];bindings:NativeAfBinding[];spectral_background_enabled:boolean;explicit_empty_active_samples?:string[]}
export interface NativeSourceDialogContext {kind:'specimen'|'dye'|'unstained';source_choices_enabled:boolean;unstained_controls:NativeUnstainedControl[];owned_sources:string[]}
export interface NativeSpectralProjection {af_profile?:NativeAfProfile|null;owner_residual?:{source_names:string[];matrix:number[][];full_matrix:boolean}|null;library_groups?:Record<string,string>;rebuild?:(Record<string,unknown>&{source_registry?:NativeSourceRegistry|null})|null;saved_library_sources?:Record<string,string>;owner_reference:Record<string,unknown>;sources:Record<string,Record<string,unknown>>;libraries:Record<string,Record<string,unknown>>;common:NativeSpectralContext;recipients:Record<string,NativeSpectralContext>}
export interface SpectralSpecimenConfig {native_projection?:NativeSpectralProjection|null;saved_baseline?:SavedSpectralBaseline|null;residual_sparse_publication?:boolean;paired?:boolean;calibration_workflow?:SpecimenCalibrationWorkflow|null;name:string;control_materials?:Record<string,ControlMaterial>;detectors:string[];sources:SpectralSpecimenSource[];members:SpectralSpecimenMember[];backgrounds?:BackgroundSelection[];local_library?:LibrarySnapshot[];target_calibration?:LibraryCalibration;solver:{method:'ls'|'wls'|'wls_event';weights?:number[]|null;event_weight_models?:(EventWeightModel|null)[]|null}}
export interface SpecimenReferenceControl {sample_id:string;needs_update:boolean;status:'valid'|'invalid';error:string|null;empty_result:boolean}
export interface SpectralSpecimen {common_calibration?:CommonCalibrationReport;reference_controls?:SpecimenReferenceControl[];id:string;config:SpectralSpecimenConfig;status:'valid'|'invalid';error:string|null;needs_update:boolean}
export interface NativeReferencePending {need_manual_update:boolean;need_manual_validate:boolean;manual_validate_parameters:NativeSavedField<string[]>}
export interface SpectralControl {native_reference_pending?:NativeReferencePending|null;manual_unmix_required?:boolean;saved_assembly?:{last_model:CompensationState|null;last_auto_update:boolean}|null;empty_result?:boolean;excluded_sources?:string[];specimen_id:string;source_model:CompensationState|null;residual_columns:Record<string,Record<string,number>>;pending_model:CompensationState|null;needs_update:boolean;status:'valid'|'invalid';error:string|null}
export type SpectralOrganization = {mode:'bind';node_id?:string|null;parent_id?:string|null;name:string;sample_ids:string[];release_specimen_id?:string|null} | {mode:'unbind'};
export interface SpectralOrganizationPreview {hierarchy:ExperimentHierarchy;node_id:string|null;moves:{sample_id:string;from_specimen_id:string;to_specimen_id:string}[];unbound:boolean}
export type ConfigureSpectralSpecimen=SpectralSpecimenConfig&{organization?:SpectralOrganization;id?:string;library_imports?:{catalog_id:string;setup_id:string}[]};

export interface SpecimenChoicePreview {resolved_sources?:SpectralSpecimenSource[];resolved_members?:SpectralSpecimenMember[];organization?:SpectralOrganizationPreview;common_calibration?:CommonCalibrationReport;members:{sample_id:string;policy:BackgroundPolicy;owner:UnstainedOwner|null;reset:boolean;reenabled_sources:string[];disabled_sources:string[]}[];sources:{source_name:string;basis:string;candidates:{selection:SpectralSelection;title:string;selected:boolean;score:number|null;reason:string|null}[]}[]}

export type AggregateSpectralOperation =
 | {kind:'select';source_name:string;selection:SpectralSelection;paired_selection?:SpectralSelection}
 | {kind:'residual';source_names:string[];matrix:number[][]}
 | {kind:'clear'|'restore';family:'height'|'area'|'other'};
export interface AggregateSpectralDraftView {
 specimen_id:string;base:unknown;config:SpectralSpecimenConfig;
 source_names:string[];matrix:number[][];editable_sources:string[];restore_sources:string[];
 residual_full_matrix?:boolean;full_residual_sources?:string[];
 members:{sample_id:string;auto_update:boolean;needs_update:boolean;model:CompensationState|null;pending_model:CompensationState|null}[];
}
export interface AggregateSpectralDraftRequest {specimen_id:string;base:unknown;operations:AggregateSpectralOperation[]}

export interface NativeControlSourceRow {native_id:number;sample_id:string;dye:string;source_name:string;selected:boolean;sources:string[]}
export interface NativeLibrarySourceRow {native_id:number;group_id:string;dye:string;source_name:string;selected:boolean;sources:Record<string,string>}
export interface NativeSourceRegistry {controls:NativeControlSourceRow[];sample_order:string[];libraries:NativeLibrarySourceRow[]}
export type NativeSourceSelection=Exclude<SpectralSelection,{kind:'owner_baseline'}>;
export interface NativeResidualCell {source:string;receiver:string;coefficient:number}
export type NativeSourceAction={kind:'main';selection:NativeSourceSelection;checked:boolean}|{kind:'self';sample_id:string;selection:NativeSourceSelection}|({kind:'cell'}&NativeResidualCell)|{kind:'clear'|'restore';family:'height'|'area'}|{kind:'paste';cells:NativeResidualCell[]};
export interface NativeResidualDiagnostic {action_index:number;cell_index?:number;source?:string;receiver?:string;message:string}
export interface NativeResidualView {visible_source_names:string[];source_names:string[];matrix:number[][];comparison_source_names:string[];comparison_matrix:number[][];editable_sources:string[];library_readonly_sources:string[];self_owned:boolean;source_changed:boolean;main_changed:boolean;residual_changed:boolean;can_clear:boolean;can_restore:boolean;diagnostics:NativeResidualDiagnostic[]}
export type NativeSourceScope={kind:'specimen'}|{kind:'control';sample_id:string};
export interface NativeSourceDialogRequest {id:string;base?:string;allow_different_control_gains?:boolean;scope?:NativeSourceScope;expected_config:SpectralSpecimenConfig;actions:NativeSourceAction[]}
export type NativeReferenceCandidate={id:string;source_key:string;label:string;selection:NativeSourceSelection;main_selected:boolean;is_primary:boolean}&(
 {available:false;reason:string}|{available:true;detector_names:string[];values:number[];basis:'displayed_reference'|'opening_source'});
export interface NativeReferenceOverlayGroup {source_name:string;dye:string;family:'height'|'area';primary_candidate_id:string|null;candidates:NativeReferenceCandidate[]}
export type NativeReferenceOverlay={available:false;reason:string}|{available:true;default_enabled:false;detector_names:string[];groups:NativeReferenceOverlayGroup[]};
export type NativeReferenceView={available:false;read_only:true;reason:string}|{
 available:true;read_only:true;source_names:string[];detector_names:string[];matrix:number[][];method:string;
 basis:'accepted_owner'|'accepted_sample'|'temporary_sources';value_kind:'display_coefficients';
 display_scale:100;force_positive:true;detector_order:'reference_layout';overlay?:NativeReferenceOverlay;
};
export interface NativeSourceDialogPreview {context?:NativeSourceDialogContext;reference:NativeReferenceView;residual:NativeResidualView;scope:NativeSourceScope;affected_samples:string[];target_residual?:{sample_id:string;source_names:string[];matrix:number[][];comparison_matrix:number[][];self_owned:boolean;main_changed:boolean}|null;base:string;config:SpectralSpecimenConfig;manual_pending:string[];removed_sources:string[]}
