import type {Channel} from './types';
export type BackgroundQcFamily='height'|'area';
export interface LibraryCalibration {instrument_type?:string;laser_powers?:Record<string,number>;gain_mode?:'linear'|'nonlinear';gains?:Record<string,number>;origin_gains?:Record<string,number>;qc_gains?:Record<string,number>}
export interface LibrarySpectrum {source:Channel;values:number[];normalization:'peak'|'fixed';normalization_detector?:string;emission_detector?:string;use_qc_gain:boolean}
export interface LibraryEntry {id:string;revision:number;title:string;role:'dye'|'unstained';material:'cells'|'beads'|'unknown';detectors:string[];spectra:LibrarySpectrum[];background?:number[];background_use_qc_gain?:boolean;background_qc_families?:BackgroundQcFamily[]|null;calibration?:LibraryCalibration;acquired_at?:string;note?:string}
export interface LibrarySnapshot {setup_id:string;catalog_id?:string;catalog_revision?:number;entry:LibraryEntry}
export interface LibraryTransfer {format:'flowforge-spectral-library';version:1;entries:LibraryEntry[]}
export interface LibraryPreview {detectors:string[];spectra:LibrarySpectrum[];background?:number[];diagnostics:string[];source_calibration?:LibraryCalibration;target_calibration?:LibraryCalibration;residual_reset_sources:string[]}
export type SpectralSelection={kind:'control';sample_id:string}|{kind:'library';setup_id:string}|{kind:'owner_baseline'};
export type UnstainedOwner={kind:'sample';sample_id:string}|{kind:'library';setup_id:string};
export const selectionKey=(value?:SpectralSelection|null)=>value?value.kind==='owner_baseline'?'owner_baseline':value.kind==='control'?`control:${value.sample_id}`:`library:${value.setup_id}`:'';
export const parseSelection=(value:string):SpectralSelection=>value==='owner_baseline'?{kind:'owner_baseline'}:value.startsWith('library:')?{kind:'library',setup_id:value.slice(8)}:{kind:'control',sample_id:value.startsWith('control:')?value.slice(8):value};
export const ownerKey=(value?:UnstainedOwner|null)=>value?value.kind==='sample'?`sample:${value.sample_id}`:`library:${value.setup_id}`:'';
export const parseOwner=(value:string):UnstainedOwner|null=>!value?null:value.startsWith('library:')?{kind:'library',setup_id:value.slice(8)}:{kind:'sample',sample_id:value.startsWith('sample:')?value.slice(7):value};
