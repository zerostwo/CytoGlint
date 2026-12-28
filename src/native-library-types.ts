import type {NativeAcquisition, NativeCopiedSetupRow, NativeSavedField, NativeSetupEmission, NativeSourceReference} from './types';

/** Archive payloads are passed through intact; this is not a generic LibraryEntry. */
export interface NativeLibraryRecord {
  catalog?:{source:NativeSavedField<NativeLibrarySourceMetadata>;serial_number?:NativeSavedField<string>;is_standard:boolean;created_at?:string|null}|null;
  id:string; revision:number; title:string; dye:string; source_name:string; is_unstained:boolean;
  reference:NativeSourceReference & Record<string,unknown>;
  emission:NativeSavedField<NativeSetupEmission>;
  import_instrument?:NativeSavedField<import('./types').NativeImportInstrumentContext>|null;
  instrument:NativeSavedField<{
    novo_cyte_type:NativeSavedField<number>; configuration_name:NativeSavedField<string>;
    advanteon_type:NativeSavedField<number>; serial_number:NativeSavedField<string>; lasers:NativeSavedField<number[]>;
  }>;
  origin:{sample_id?:string;sample_name?:string;specimen?:{specimen_id:string;name:string};identity:NativeCopiedSetupRow['identity'];owner_acquisition:NativeAcquisition|null};
}
export interface NativeLibraryTransfer {format:'flowforge-native-reference-library';version:1|2|3;entries:NativeLibraryRecord[]}
export interface NativeLibraryCandidates {entries:NativeLibraryRecord[];unavailable:{sample_id:string;reason:string}[]}
export interface NativeLibraryMergeChoice {incoming_id:string;action:'replace'|'skip'|'keep_both';new_id?:string}
export interface NativeLibraryMergeReport {
  entries:NativeLibraryRecord[];unresolved:number;
  review:{incoming:NativeLibraryRecord;existing:NativeLibraryRecord|null;status:'new'|'exact_duplicate'|'id_conflict';action:string;same_dye_candidates:string[]}[];
}

/** Read-only extraction from current native controls, distinct from copied snapshots. */
export type LiveNativeLibraryTarget = {specimen_id:string;sample_id?:string}|{specimen_id?:never;sample_id:string};
export interface LiveNativeLibraryCandidates {
  entries:NativeLibraryRecord[];
  unavailable:{source_key:string;reason:string}[];
  scope:LiveNativeLibraryTarget & {name:string};
  limitations:string[];
}

export interface NativeLibraryTimestamp {
 wall_ticks:string;kind:'unspecified'|'utc'|'local'|'local_ambiguous';
 carrier:{kind:'nrbf';date_data_hex:string}|{kind:'sqlite_text';raw:string};
}
export interface NativeLibrarySourceMetadata {
 source_name:NativeSavedField<string>;acquisition_time:NativeSavedField<NativeLibraryTimestamp>;
 display_name:NativeSavedField<string>;marker:NativeSavedField<string>;control_type:NativeSavedField<number>;note:NativeSavedField<string>;
}
export interface NativeLibraryAddCandidate {candidate_id:string;record:NativeLibraryRecord}
export interface NativeLibraryAddDecision {candidate_id:string;replace:boolean;apply_to_similar:boolean}
export interface NativeLibraryAddRequest {
 existing:NativeLibraryRecord[];candidates:NativeLibraryAddCandidate[];scope:'specimen'|'sample';decisions:NativeLibraryAddDecision[];created_at:string;
 profile?:{edition:'research'|'clinical_chinese'|'clinical_other';culture:'en_us'|'zh_cn'};
}
export interface NativeLibraryAddReport {
 entries:NativeLibraryRecord[];
 actions:{candidate_id:string;kind:'ordinary'|'unstained';outcome:'add'|'replace'|'skip'|'needs_decision'|'unavailable';matched_id?:string|null;reason?:string|null}[];
 next_prompt?:{candidate_id:string;kind:'ordinary'|'unstained';existing:NativeLibraryRecord;incoming:NativeLibraryRecord}|null;
 unresolved:number;blocked:number;
}
