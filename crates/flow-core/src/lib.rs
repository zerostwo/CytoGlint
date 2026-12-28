mod acquisition_match;
mod workbench;
mod organization;
mod sample_details;
mod gate_interval;
pub mod advanced;
pub mod analysis;
mod bivariate_draft;
pub mod bivariate_settings;
pub mod bivariate_view;
pub mod calibration;
pub mod cell_models;
pub mod compensation;
mod compensation_copy;
mod compensation_transfer;
pub mod contour;
pub mod copied_calibration;
pub mod copy_palette;
pub mod experiment_hierarchy;
mod experiment_hierarchy_session;
pub mod fcs;
mod editable_wire;
mod editable_fcs;
pub mod fcs_basis;
pub mod fcs_compensation;
pub mod fcs_instrument;
mod fcs_native_acquisition;
mod fcs_native_identity;
mod fcs_native_recipient;
pub mod fcs_spectral_basis;
mod fcs_spectral_calibration;
pub mod fcs_spectral_inspection;
pub mod fcs_spectral_model;
pub mod fcs_spectral_wire;
mod frozen_reference_capture;
pub mod frozen_references;
pub mod gates;
mod main_compensation_draft;
mod main_compensation_modes;
mod matrix_cell;
mod matrix_clipboard;
pub mod model;
pub mod native_acquisition;
pub mod native_copied_calibration;
pub mod native_reference_pending;
pub mod ncf_acquisition_calibration;
pub mod ncf_acquisition_effective;
pub mod ncf_acquisition_instrument;
pub mod ncf_acquisition_selection;
pub mod ncf_compensation;
pub mod ncf_control_setup;
pub mod ncf_groups;
pub mod ncf_import_channels;
pub mod ncf_import_instrument;
mod acquisition_limits;
pub mod ncf_layout;
pub mod ncf_library_metadata;
pub mod ncf_link_eligibility;
pub mod ncf_saved_state;
pub mod ncf_setup_emission;
pub mod ncf_spectral;
pub mod ncf_spectral_calibration;
pub mod ncf_spectral_load;
pub mod ncf_spectral_owner;
pub mod ncf_spectral_palette;
pub mod ncf_spectral_transition;
mod new_plot_selection;
pub mod nrbf;
pub mod numerics;
pub mod ordinary_domain;
pub mod ordinary_saved;
mod ordinary_specimen_main;
mod plot_axis_initialization;
mod quick_pulse;
mod quick_pulse_identity;
mod quick_retry;
pub mod session;
pub mod smart;
mod populations;
mod specimen_copy;
mod spectral_library_removal;
pub mod stats;
#[cfg(all(feature = "server-channels", target_arch = "wasm32"))]
mod server_channels;
pub mod typed_events;
pub mod typed_fcs;
#[cfg(feature = "wasm")]
pub mod wasm;

pub mod compensation_session;
pub mod sharing;

pub mod plot_axis_ticks;
pub mod plots;
mod overlay_query;
mod event_export;
mod partition_gates;
pub mod annotations;
mod post_gain;
pub mod ncf_polygon;
pub mod ncf_statistics;
pub mod spectrum_axis;
pub mod spectrum_density;
pub mod spectrum_display;
pub mod spectrum_plot;

pub mod edit_history;

pub mod logical_gates;

pub mod auto_compensation;
pub mod auto_compensation_session;
mod auto_group;

pub mod auto_compensation_live;

pub mod auto_gate_histogram;
pub mod auto_gate_spectral;

pub mod auto_gate_scatter;
pub mod control_emission;
pub mod control_emission_session;
pub mod control_gate_records;
pub mod control_gates;
mod control_plan;

pub mod event_unmix;
pub mod reference_spectra_session;
pub mod reference_spectrum;

pub mod background_selection;
pub mod background_spectrum;

mod af_lifecycle;
pub mod autofluorescence;
mod negative_binding;

pub mod common_calibration;
mod native_source_dialog;
pub mod spectral_calibration;
pub mod spectral_choices;
pub mod spectral_library;
pub mod spectral_native_projection;
pub mod spectral_native_selection;
mod spectral_organization;
pub mod spectral_saved;
pub mod spectral_specimen;

pub mod native_copied_import;
pub mod native_import_compatibility;
pub mod native_import_preparation;
pub mod native_import_target;
pub mod native_library;
pub mod native_library_add;
pub mod native_library_capture;
pub mod native_library_entry;
pub mod user_library;

pub mod axis_minima;
pub mod axis_ranges;
pub mod control_axis_history;
pub mod control_axis_refresh;
pub mod ellipse_frame;
pub mod plot_logicle;
pub mod population_axis_refresh;
pub mod source_autoscale;

pub mod residual_edit;

pub mod aggregate_spectral_draft;
pub mod ordinary_control_ownership;
pub mod ordinary_specimen;
pub mod spectral_draft;

mod control_metadata_history;
mod ordinary_control_removal;
mod ordinary_negative_gates;
mod ordinary_negative_removal;
mod ordinary_specimen_session;

mod ordinary_aggregate_draft;

mod ordinary_aggregate_numeric;

pub mod fcs_unmixed;

mod native_manual_unmix;

pub mod native_af;
pub mod native_owner_residual;
pub mod native_parameter_visibility;
pub mod native_residual_snapshot;

#[cfg(any(all(feature = "wasm", not(feature = "server-channels")), test))]
mod draft;
