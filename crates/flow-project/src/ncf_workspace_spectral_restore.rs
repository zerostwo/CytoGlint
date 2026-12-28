//! Explicit native spectral-control restoration from immutable archived sources.
//! Ordinary EnableLink never authorizes a spectral subscription.
use crate::{
    ncf::NcfDescriptor,
    ncf_spectral::{pulse_report, residual_report},
    Project, Result, SourceDescriptor,
};
use flow_core::{
    compensation::CompensationState,
    experiment_hierarchy::ControlBinding,
    native_af::{NativeAfBinding, NativeAfProfile, NativeUnstainedControl},
    ncf_compensation::{NcfCompensation, NcfMatrix},
    ncf_control_setup::NcfControlSetupItem,
    ncf_groups::NcfSpecimen,
    ncf_saved_state::SavedField,
    ncf_spectral::{NcfSpectral, SavedReferenceSpectra, SpectralPulse},
    ncf_spectral_load::{
        control_sync_trigger, owner_load_trigger, PreparedSpectralControlLoad, SpectralLoadChild,
    },
    ncf_spectral_owner::{context_from_acquired, merge_owner, OwnedDye, SelectedLocalDonor},
    ncf_spectral_palette::NcfSpectralPaletteItem,
    nrbf::{self, Primitive, Value},
    session::Session,
    spectral_choices::Material,
    spectral_library::{LibraryEntry, LibrarySnapshot, LibrarySpectrum},
    spectral_native_projection::{
        NativeSpectralContext, NativeSpectralProjection, NativeSpectralRebuildContext,
    },
    spectral_native_selection::{
        NativeControlSourceRow, NativeLibrarySourceRow, NativeSpectralSourceRegistry,
    },
    spectral_saved::{SavedSpectralBaseline, SavedSpectralMember, SavedSpectralRegistry},
    spectral_specimen::{
        MemberAssembly, ResidualOverride, ResidualSelection, SourceOverride, SourceRole,
        SourceSelection, SpecimenConfig, SpecimenMember, SpecimenSource, SpectralSpecimen,
        UnstainedOwner,
    },
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
mod af;

#[derive(Debug, Serialize)]
pub struct SpectralRestoreItem {
    pub owner_group_id: i32,
    pub status: String,
    pub reason: Option<String>,
    pub controls: usize,
    pub controls_updated_on_load: usize,
    pub updated_sample_ids: Vec<String>,
}
#[derive(Debug, Serialize)]
pub struct SpectralRestoreReport {
    pub recipe: String,
    pub owners: Vec<SpectralRestoreItem>,
    pub limitations: Vec<String>,
}
struct Acquisition {
    stream: String,
    sample: String,
    descriptor: NcfDescriptor,
}
struct Control<'a> {
    acquisition: &'a Acquisition,
    row: &'a NcfControlSetupItem,
    owned_dyes: Vec<String>,
    owned_sources: Vec<String>,
    model: NcfCompensation,
    parameter_visibility:
        Option<BTreeMap<String, flow_core::native_parameter_visibility::NativeParameterVisibility>>,
    parameter_order: Option<Vec<String>>,
    prepared: PreparedSpectralControlLoad,
    refs: SavedReferenceSpectra,
    local: Option<CompensationState>,
    applied: CompensationState,
    residual: NcfMatrix,
    order: i32,
    context: NativeSpectralContext,
}
struct Library<'a> {
    row: &'a NcfSpectralPaletteItem,
    dye: String,
    id: i32,
    selected: bool,
    references: SavedReferenceSpectra,
}
fn library_bool(value: &SavedField<bool>, name: &str) -> Result<bool> {
    match value {
        SavedField::Missing => Ok(false),
        _ => required(value, name).copied(),
    }
}
fn library_id(value: &SavedField<i32>) -> Result<i32> {
    match value {
        SavedField::Missing => Ok(0),
        _ => required(value, "spectral library ID").copied(),
    }
}
fn library_setup_id(owner: i32, row: usize, output: &str) -> String {
    format!("ncf-library-{owner}-{row}-{output}")
}
fn library_snapshots(
    owner: i32,
    library: &Library<'_>,
    baseline: &CompensationState,
) -> Result<Vec<LibrarySnapshot>> {
    let mut result = vec![];
    for pulse in [&library.references.height, &library.references.area]
        .into_iter()
        .flatten()
    {
        for row in pulse
            .spectra
            .iter()
            .filter(|s| s.dye.as_deref() == Some(&library.dye))
        {
            let output = row
                .parameter
                .as_deref()
                .ok_or("Library spectrum parameter is absent")?;
            let source = baseline
                .source_channels
                .as_ref()
                .and_then(|names| names.iter().find(|c| c.name == output))
                .ok_or("Library output is outside the saved owner domain")?
                .clone();
            let values = row
                .values
                .as_ref()
                .ok_or("Saved library spectrum is unavailable")?;
            let detector = |channel: &Option<String>| {
                channel.as_ref().and_then(|n| {
                    pulse
                        .channels
                        .iter()
                        .position(|c| c == n)
                        .and_then(|i| pulse.channel_parameters.get(i))
                        .cloned()
                })
            };
            let setup_id = library_setup_id(owner, library.row.row_index, output);
            let title = match &library.row.source_name {
                SavedField::Decoded { value } if !value.trim().is_empty() => value.clone(),
                _ => format!("NCF library {}", library.dye),
            };
            let entry = LibraryEntry {
                id: setup_id.clone(),
                revision: 1,
                title,
                role: "dye".into(),
                material: match library.row.control_type {
                    SavedField::Decoded { value: 1 } => "beads",
                    SavedField::Decoded { value: 2 } => "cells",
                    _ => "unknown",
                }
                .into(),
                detectors: pulse.channel_parameters.clone(),
                spectra: vec![LibrarySpectrum {
                    source,
                    values: values.iter().map(|v| v.max(0.)).collect(),
                    normalization: "fixed".into(),
                    normalization_detector: detector(&row.normalize_channel),
                    emission_detector: detector(&row.emission_channel),
                    use_qc_gain: false,
                }],
                background: None,
                background_use_qc_gain: false,
                background_qc_families: None,
                // All raw calibration, including per-pulse QC, remains in the
                // native payload. Do not synthesize a generic calibration map.
                calibration: None,
                acquired_at: None,
                note: match &library.row.notes {
                    SavedField::Decoded { value } => Some(value.clone()),
                    _ => None,
                },
            };
            entry.validate()?;
            result.push(LibrarySnapshot {
                setup_id,
                catalog_id: None,
                catalog_revision: None,
                entry,
            });
        }
    }
    if result.is_empty() {
        return Err("Saved library dye has no matching output spectra".into());
    }
    Ok(result)
}
fn required<'a, T>(value: &'a SavedField<T>, name: &str) -> Result<&'a T> {
    match value {
        SavedField::Decoded { value } => Ok(value),
        SavedField::Invalid { error } => Err(format!("Invalid {name}: {error}").into()),
        _ => Err(format!("Missing or null {name}").into()),
    }
}
fn references(model: &NcfSpectral) -> SavedReferenceSpectra {
    SavedReferenceSpectra {
        calibration: model.calibration.clone(),
        height: model.height.clone(),
        area: model.area.clone(),
        disabled_dyes: model.disabled_dyes.clone(),
        unstained_controls: model.unstained_controls.clone(),
        active_unstained_owner: model.active_unstained_owner.clone(),
        archived_metadata_fields: model.archived_metadata_fields.clone(),
    }
}
fn with_references(model: &NcfSpectral, refs: &SavedReferenceSpectra, mode: i32) -> NcfSpectral {
    NcfSpectral {
        calibration: refs.calibration.clone(),
        source_unmix_type: mode,
        height: refs.height.clone(),
        area: refs.area.clone(),
        disabled_dyes: refs.disabled_dyes.clone(),
        unstained_controls: refs.unstained_controls.clone(),
        active_unstained_owner: refs.active_unstained_owner.clone(),
        weights: model.weights.clone(),
        archived_metadata_fields: refs.archived_metadata_fields.clone(),
    }
}
fn validate_comparison_metadata(refs: &SavedReferenceSpectra, acquired_af: bool) -> Result<()> {
    if !acquired_af
        && [&refs.height, &refs.area]
            .into_iter()
            .flatten()
            .any(|p| !p.backgrounds.is_empty())
    {
        return Err("Native live background projection is not yet represented; saved snapshot remains available".into());
    }
    if [&refs.height, &refs.area]
        .into_iter()
        .flatten()
        .flat_map(|p| &p.spectra)
        .any(|s| {
            s.archived_metadata_fields.iter().any(|f| {
                matches!(
                    f.as_str(),
                    "_controlType" | "_acquisitionTime" | "_cytometerSN"
                )
            })
        })
    {
        return Err("Saved reference comparison metadata requires a complete identity projection before native live restoration".into());
    }
    Ok(())
}
fn peak_repair_is_noop(refs: &SavedReferenceSpectra) -> bool {
    [&refs.height, &refs.area]
        .into_iter()
        .flatten()
        .flat_map(|p| &p.spectra)
        .all(|s| {
            s.values.is_none()
                || (s.normalize_channel.as_ref().is_some_and(|v| !v.is_empty())
                    && s.emission_channel.as_ref().is_some_and(|v| !v.is_empty()))
        })
}
fn dye(row: &NcfControlSetupItem) -> Result<String> {
    let fluor = required(&row.fluorochrome, "saved control fluorochrome")?;
    if row.item_type != Some(1) || fluor.auto_fluorescence != Some(false) {
        return Err("Native live restoration requires single-stain dye controls; AF/unstained ownership is not yet mapped".into());
    }
    Ok(fluor
        .name
        .clone()
        .filter(|s| !s.is_empty())
        .ok_or("Saved control dye name is absent")?)
}
fn outputs(refs: &SavedReferenceSpectra, dye: &str) -> Result<Vec<String>> {
    let mut result = vec![];
    for pulse in [&refs.height, &refs.area].into_iter().flatten() {
        for row in &pulse.spectra {
            if row.dye.as_deref() == Some(dye) {
                result.push(
                    row.parameter
                        .clone()
                        .ok_or("Saved dye parameter is absent")?,
                );
            }
        }
    }
    if result.is_empty() || result.iter().collect::<BTreeSet<_>>().len() != result.len() {
        return Err("Saved dye must have unique named reference outputs".into());
    }
    Ok(result)
}
// Native reference equality excludes display/emission annotations and outer
// QC metadata; row order is matched by parameter identity. Residual equality
// uses the saved operator's relative 1e-10 tolerance, not bit equality after
// spillover inversion. These comparisons decide publication, not data storage.
fn same_references(a: &SavedReferenceSpectra, b: &SavedReferenceSpectra) -> bool {
    let ca = &a.calibration;
    let cb = &b.calibration;
    if ca.linear_gain != cb.linear_gain
        || ca.channel_gains != cb.channel_gains
        || ca.origin_channel_gains != cb.origin_channel_gains
        || ca.spectra_normal_to_data_peak != cb.spectra_normal_to_data_peak
        || ca.laser_powers != cb.laser_powers
        || ca.laser_power_percentages != cb.laser_power_percentages
        || a.unstained_controls != b.unstained_controls
    {
        return false;
    }
    for (a, b) in [(&a.height, &b.height), (&a.area, &b.area)] {
        match (a, b) {
            (None, None) => {}
            (Some(a), Some(b)) => {
                if a.channels != b.channels
                    || a.channel_parameters != b.channel_parameters
                    || a.channel_use_flags != b.channel_use_flags
                    || a.spectra.len() != b.spectra.len()
                    || a.backgrounds.len() != b.backgrounds.len()
                {
                    return false;
                }
                // RefSpectra.ValueEquals resolves backgrounds by BgParaName.
                // An unstained donor removes and reinserts its own background,
                // so collection order alone must not trigger load publication.
                for row in &a.backgrounds {
                    let Some(other) = b
                        .backgrounds
                        .iter()
                        .find(|other| other.parameter == row.parameter)
                    else {
                        return false;
                    };
                    if row != other {
                        return false;
                    }
                }
                for row in &a.spectra {
                    let Some(other) = b.spectra.iter().find(|s| s.parameter == row.parameter)
                    else {
                        return false;
                    };
                    if row.auto_fluorescence != other.auto_fluorescence
                        || row.unstained_owner != other.unstained_owner
                        || row.dye != other.dye
                        || row.normalize_channel != other.normalize_channel
                        || row.values != other.values
                        || row.calibration != other.calibration
                    {
                        return false;
                    }
                }
            }
            _ => return false,
        }
    }
    true
}
fn same_residual(a: &NcfMatrix, b: &NcfMatrix) -> bool {
    a.parameters == b.parameters
        && a.negative_inverse.len() == b.negative_inverse.len()
        && a.negative_inverse
            .iter()
            .zip(&b.negative_inverse)
            .all(|(a, b)| {
                a.len() == b.len()
                    && a.iter()
                        .zip(b)
                        .all(|(x, y)| (x - y).abs() <= 1e-10 * x.abs().max(1.))
            })
}
fn sample_order(graph: &[u8]) -> Result<i32> {
    let doc = nrbf::parse(graph)?;
    let root = doc.root()?.as_class().ok_or("Expected SampleGraph")?;
    match root
        .member("_SampleOrder")
        .map(|v| doc.resolve(v))
        .transpose()?
    {
        Some(Value::Primitive(Primitive::Int32(n))) if *n > 0 => Ok(*n),
        // Zero repair depends on the pre-arrange native collection, which SQL
        // acquisition order does not establish. Do not guess an order here.
        None | Some(Value::Primitive(Primitive::Int32(0))) => Err(
            "Saved SampleOrder needs native collection-order recovery before live restoration"
                .into(),
        ),
        _ => Err("Invalid saved SampleOrder".into()),
    }
}
fn snapshot(
    project: &Project,
    acquisition: &Acquisition,
    session: &Session,
    model: &NcfSpectral,
    residual: &NcfMatrix,
    local_source: bool,
) -> Result<CompensationState> {
    let mut report = project.ncf_spectral_report(&acquisition.stream)?;
    report.projection_status = "decoded".into();
    report.projection_error = None;
    report.model = Some(model.clone());
    report.height = pulse_report(model, SpectralPulse::Height, &acquisition.descriptor);
    report.area = pulse_report(model, SpectralPulse::Area, &acquisition.descriptor);
    let mut numerical_residual = residual.clone();
    if local_source {
        let available: BTreeSet<_> = [&report.height, &report.area]
            .into_iter()
            .filter_map(|p| p.prepared.as_ref())
            .flat_map(|p| p.output_names.iter())
            .collect();
        for name in &residual.parameters {
            if !available.contains(name) && !numerical_residual.hidden_parameters.contains(name) {
                numerical_residual.hidden_parameters.push(name.clone());
            }
        }
    }
    report.residual = residual_report(
        Ok(Some(numerical_residual)),
        &[&report.height, &report.area],
    );
    let original = &session
        .samples
        .iter()
        .find(|s| s.id == acquisition.sample)
        .ok_or("Missing imported sample")?
        .original;
    let mut state = crate::ncf_workspace_spectral::snapshot(&report, original)?;
    // Preserve nonzero subtraction and addback. Only the proven all-zero
    // numerical background is redundant; calibration stays in native refs.
    if state.spectral_background.as_ref().is_some_and(|bg| {
        bg.detector_values.iter().all(|v| *v == 0.)
            && matches!(&bg.addback, flow_core::compensation::BackgroundAddback::Explicit { values } if values.iter().all(|v| *v == 0.))
    }) { state.spectral_background = None; }
    Ok(state)
}

type BuiltOwner = (SpectralSpecimen, Vec<SavedSpectralMember>, Vec<String>);
fn build_owner(
    project: &Project,
    owner_id: i32,
    specimen: &NcfSpecimen,
    acquisitions: &[Acquisition],
    session: &Session,
) -> Result<BuiltOwner> {
    let rows = required(&specimen.control_setup, "spectral control setup")?;
    let acquired_af = rows.iter().any(|r| matches!(r.item_type, Some(2 | 3)));
    for row in rows {
        match row.item_type {
            Some(1) => {
                dye(row)?;
            }
            Some(2 | 3) => {}
            _ => return Err("Unsupported native spectral control setup row".into()),
        }
    }
    if acquired_af && !specimen.flags.control_sample_with_all_dyes {
        return Err("Native acquired AF restoration requires all-dyes control samples".into());
    }
    let library_rows = match &specimen.spectral_library_setup {
        SavedField::Missing | SavedField::Null => &[][..],
        SavedField::Decoded { value } => value.as_slice(),
        SavedField::Invalid { error } => {
            return Err(format!("Invalid saved spectral library: {error}").into())
        }
    };
    let libraries = library_rows
        .iter()
        .map(|row| {
            let selected = library_bool(&row.use_as_source, "library source flag")?;
            // Native self lookup skips detached entries without references or
            // a nonnull first fluorochrome. Keep their bytes in the archive,
            // but do not expose an executable source invented from Dye alone.
            let no_refs = matches!(row.references, SavedField::Missing | SavedField::Null);
            let no_first_fluor = match &row.fluorochromes {
                SavedField::Missing | SavedField::Null => true,
                SavedField::Decoded { value } => value
                    .items
                    .first()
                    .is_none_or(|v| matches!(v, SavedField::Missing | SavedField::Null)),
                SavedField::Invalid { .. } => false,
            };
            if !selected && (no_refs || no_first_fluor) {
                return Ok(None);
            }
            if library_bool(&row.is_unstained, "library unstained flag")? {
                return Err(
                    "Native unstained library restoration requires background ownership mapping"
                        .into(),
                );
            }
            let dye = required(&row.dye, "saved library dye")?.clone();
            let fluorochromes = required(&row.fluorochromes, "saved library fluorochromes")?;
            if fluorochromes.items.is_empty()
                || fluorochromes.items.iter().any(|f| {
                    !matches!(f,
            SavedField::Decoded { value } if value.name.as_deref() == Some(&dye)
                && value.auto_fluorescence == Some(false))
                })
            {
                return Err(
                    "Native dye library requires matching saved fluorochrome identities".into(),
                );
            }
            let refs = required(&row.references, "saved library references")?.clone();
            validate_comparison_metadata(&refs, false)?;
            Ok(Some(Library {
                row,
                dye,
                id: library_id(&row.id)?,
                selected,
                references: refs,
            }))
        })
        .collect::<Result<Vec<_>>>()?
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
    let owner_comp = specimen
        .compensation
        .as_ref()
        .ok_or("Saved owner compensation is absent")?;
    let mut owner_model = specimen
        .spectral
        .clone()
        .ok_or("Saved owner references are absent")?;
    crate::ncf_acquisition::restore_reference_defaults(&mut owner_model, &mut vec![]);
    // ExpDoc initializes these owner fields before testing the owner load guard.
    // Compare against that initialized baseline, not stale serialized defaults.
    owner_model.calibration.spectra_normal_to_data_peak = SavedField::Decoded {
        value: specimen.flags.spectra_normal_to_data_peak,
    };
    if matches!(
        owner_model.calibration.origin_channel_gains,
        SavedField::Missing | SavedField::Null
    ) {
        owner_model.calibration.origin_channel_gains =
            owner_model.calibration.channel_gains.clone();
    }
    if !peak_repair_is_noop(&references(&owner_model)) {
        return Err("Legacy peak-channel repair requires saved fluorochrome mapping before live restoration".into());
    }
    let owner_residual = owner_comp
        .residual
        .as_ref()
        .ok_or("Saved owner residual is absent")?;
    validate_comparison_metadata(&references(&owner_model), acquired_af)?;
    let mut controls = vec![];
    let mut ids = BTreeSet::new();
    for a in acquisitions
        .iter()
        .filter(|a| a.descriptor.source_group_id == Some(i64::from(owner_id)))
    {
        if a.descriptor.source_table != "SampleDataData" || !ids.insert(a.descriptor.sc_id) {
            return Err("Spectral control has multiple acquisitions or filtered streams; explicit acquisition selection is required".into());
        }
        let row = rows
            .iter()
            .find(|r| {
                matches!(r.item_type, Some(1 | 2))
                    && r.sample_id.map(i64::from) == Some(a.descriptor.sc_id)
                    && a.descriptor.sc_id != 0
            })
            .ok_or("Acquired spectral control has no matching setup row")?;
        let graph = project.ncf_graph(&a.stream, &a.descriptor)?;
        let model = project
            .ncf_model_report(&a.stream)?
            .model
            .ok_or("Saved control compensation is absent")?;
        let prepared = project.ncf_control_load_report(&a.stream)?.prepared;
        let (parameter_visibility, parameter_order) = if acquired_af {
            let state =
                crate::ncf_live_source::parameter_state(&graph, &prepared.applied_after_defaults)?;
            (Some(state.visibility), Some(state.order))
        } else {
            (None, None)
        };
        let mut local = required(&prepared.local_spectral, "source-local references")?.clone();
        if prepared.may_validate_saved_models
            && (!peak_repair_is_noop(&references(&local))
                || !peak_repair_is_noop(&references(&prepared.applied_original)))
        {
            return Err("Legacy peak-channel repair requires saved fluorochrome mapping before live restoration".into());
        }
        crate::ncf_acquisition::restore_reference_defaults(&mut local, &mut vec![]);
        let residual = required(&prepared.local_residual, "source-local residual")?.clone();
        let acquired = project.ncf_effective_acquisition_report(&a.stream)?.context;
        let context = context_from_acquired(&acquired, specimen.flags.spectra_normal_to_data_peak)?;
        let refs = flow_core::ncf_spectral_transition::validate_lasers(
            &references(&local),
            &context.laser_target,
        )?
        .references;
        validate_comparison_metadata(&refs, acquired_af)?;
        local = with_references(&local, &refs, local.source_unmix_type);
        // Availability belongs to recipients. Keep an existing local AF
        // spectrum available for residual ownership even when its output is off.
        if row.item_type == Some(2) {
            local.disabled_dyes.clear();
        }
        let local = if row.item_type == Some(2)
            && [&local.height, &local.area]
                .into_iter()
                .flatten()
                .all(|p| p.spectra.is_empty())
        {
            None
        } else {
            Some(snapshot(project, a, session, &local, &residual, true)?)
        };
        let mut applied_model = prepared.applied_after_defaults.clone();
        crate::ncf_acquisition::restore_reference_defaults(&mut applied_model, &mut vec![]);
        let applied_refs = flow_core::ncf_spectral_transition::validate_lasers(
            &references(&applied_model),
            &context.laser_target,
        )?
        .references;
        applied_model = with_references(
            &applied_model,
            &applied_refs,
            applied_model.source_unmix_type,
        );
        let applied = snapshot(
            project,
            a,
            session,
            &applied_model,
            model
                .residual
                .as_ref()
                .ok_or("Saved applied residual is absent")?,
            false,
        )?;
        // Native non-unstained ownership is the first bound fluorochrome row,
        // even when later setup rows bind the same sample to another dye.
        let owned_dyes = af::owned_dyes(row, rows)?;
        let owned = crate::ncf_live_source::owned_parameters(&graph, &owned_dyes)?;
        let reference_owned = owned_dyes
            .iter()
            .map(|d| outputs(&refs, d))
            .collect::<Result<Vec<_>>>()?
            .into_iter()
            .flatten()
            .collect::<BTreeSet<_>>();
        if owned.iter().cloned().collect::<BTreeSet<_>>() != reference_owned {
            return Err("Reference ownership and actual dye-parameter ownership require separate native domains".into());
        }
        controls.push(Control {
            acquisition: a,
            row,
            owned_dyes,
            owned_sources: owned,
            model,
            parameter_visibility,
            parameter_order,
            prepared,
            refs,
            local,
            applied,
            residual,
            order: sample_order(&graph)?,
            context: NativeSpectralContext {
                gains: context.gain_target,
                lasers: context.laser_target,
            },
        });
    }
    if controls.is_empty() {
        return Err("Spectral owner has no acquired controls".into());
    }
    if rows
        .iter()
        .filter_map(|r| r.sample_id)
        .filter(|id| *id != 0)
        .any(|id| !ids.contains(&i64::from(id)))
    {
        return Err("Control setup references a sample without an unambiguous acquisition".into());
    }
    controls.sort_by_key(|c| c.order);
    if controls.windows(2).any(|c| c[0].order == c[1].order) {
        return Err(
            "Duplicate saved SampleOrder requires native collection tie-order recovery".into(),
        );
    }
    let af_profile = af::profile(
        rows,
        &controls,
        specimen.flags.use_background_when_spectral_unmix_no_af,
    )?;
    // Native common acquisition selection follows CompSetup order, not SampleOrder.
    let first = rows
        .iter()
        .find_map(|row| {
            controls
                .iter()
                .find(|c| row.sample_id.map(i64::from) == Some(c.acquisition.descriptor.sc_id))
        })
        .ok_or("No acquired setup control")?;
    let acquired = project
        .ncf_effective_acquisition_report(&first.acquisition.stream)?
        .context;
    let mut context = context_from_acquired(&acquired, specimen.flags.spectra_normal_to_data_peak)?;
    let qc_graphs = rows
        .iter()
        .filter_map(|r| {
            controls
                .iter()
                .find(|c| r.sample_id.map(i64::from) == Some(c.acquisition.descriptor.sc_id))
        })
        .map(|c| project.ncf_graph(&c.acquisition.stream, &c.acquisition.descriptor))
        .collect::<Result<Vec<_>>>()?;
    let acquired_qc = crate::ncf_live_source::select_common_qc(
        &qc_graphs.iter().map(Vec::as_slice).collect::<Vec<_>>(),
    )?;
    let mut acquired_owner = context.clone();
    acquired_owner.gain_target.height_qc = acquired_qc.height;
    acquired_owner.gain_target.area_qc = acquired_qc.area;
    let qc = crate::ncf_live_source::select_common_qc_with_libraries(
        &qc_graphs.iter().map(Vec::as_slice).collect::<Vec<_>>(),
        library_rows,
        &context
            .height_layout
            .as_ref()
            .ok_or("Common height layout is absent")?
            .channel_parameters,
        &context
            .area_layout
            .as_ref()
            .ok_or("Common area layout is absent")?
            .channel_parameters,
    )?;
    context.gain_target.height_qc = qc.height;
    context.gain_target.area_qc = qc.area;
    let common = NativeSpectralContext {
        gains: context.gain_target.clone(),
        lasers: context.laser_target.clone(),
    };
    let decision = owner_load_trigger(
        owner_comp.unmix_type,
        &controls
            .iter()
            .map(|c| SpectralLoadChild {
                unmix_type: c.prepared.effective_unmix_type,
                has_data: true,
                flags: c.model.flags.clone(),
            })
            .collect::<Vec<_>>(),
    )?;
    let original_refs = references(&owner_model);
    let donors = controls
        .iter()
        .filter(|c| c.row.use_as_source.unwrap_or(true))
        .map(|c| {
            let unstained_name = af::unstained_name(c)?;
            let owned_residual_parameters = c.owned_sources.clone();
            Ok(SelectedLocalDonor {
                source_key: c.acquisition.sample.clone(),
                references: Some(c.refs.clone()),
                residual: Some(c.residual.clone()),
                owned_residual_parameters,
                owned_dyes: c
                    .owned_dyes
                    .iter()
                    .map(|dye| OwnedDye {
                        name: dye.clone(),
                        auto_fluorescence: c.row.item_type == Some(2),
                        unstained_owner: unstained_name.clone(),
                    })
                    .collect(),
                unstained_sample_name: unstained_name,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    let mut merged_refs = original_refs.clone();
    let mut merged_residual = owner_residual.clone();
    let mut owner_changed = false;
    if decision.should_sync {
        for donor in &donors {
            let next = merge_owner(
                &merged_refs,
                &merged_residual,
                &context,
                std::slice::from_ref(donor),
            )?;
            owner_changed |= !same_references(&next.references, &merged_refs)
                || !same_residual(&next.residual, &merged_residual);
            merged_refs = next.references;
            merged_residual = next.residual;
        }
        // Ordinary and automatic matrices also contribute native sync flags.
        // Require an exact source-level early-return proof when no known
        // spectral change already establishes that flag.
        if !owner_changed {
            let document = project
                .ncf_document(&first.acquisition.stream, &first.acquisition.descriptor)?
                .ok_or("Saved owner document is absent")?;
            let mut unproven = false;
            for c in controls
                .iter()
                .filter(|c| c.row.use_as_source.unwrap_or(true))
            {
                let proof = crate::ncf_live_source::ordinary_noop(
                    &document,
                    owner_id,
                    &project.ncf_graph(&c.acquisition.stream, &c.acquisition.descriptor)?,
                    specimen.flags.control_sample_with_all_dyes,
                    &context.laser_target,
                )?;
                owner_changed |= proof.ordinary_changed || proof.automatic_changed;
                unproven |= !proof.ordinary || !proof.automatic;
            }
            if !owner_changed && unproven {
                return Err("Ordinary matrix side effects require complete native load projection before spectral publication".into());
            }
        }
    }
    let refs = &merged_refs;
    let residual = &merged_residual;
    let mut baseline = snapshot(
        project,
        first.acquisition,
        session,
        &with_references(&owner_model, refs, decision.effective_owner_mode),
        residual,
        false,
    )?;
    let original = &session
        .samples
        .iter()
        .find(|s| s.id == first.acquisition.sample)
        .unwrap()
        .original;
    let detectors: Vec<_> = baseline
        .channels
        .iter()
        .map(|i| original.channels[*i].name.clone())
        .collect();
    baseline.channels = (0..detectors.len()).collect();
    let mut sources = baseline
        .source_channels
        .as_ref()
        .unwrap()
        .iter()
        .map(|c| SpecimenSource {
            source_name: c.name.clone(),
            selection: SourceSelection::OwnerBaseline,
            role: SourceRole::Dye,
            unstained_owner: None,
        })
        .collect::<Vec<_>>();
    af::declare_sources(&mut sources, af_profile.as_ref())?;
    for donor in &donors {
        for name in &donor.owned_residual_parameters {
            let source = sources
                .iter_mut()
                .find(|s| &s.source_name == name)
                .ok_or("Control output is missing from the owner domain")?;
            source.selection = SourceSelection::Control {
                sample_id: donor.source_key.clone(),
            };
        }
    }
    let local_library = libraries
        .iter()
        .map(|library| library_snapshots(owner_id, library, &baseline))
        .collect::<Result<Vec<_>>>()?
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
    let mut saved_library_sources = BTreeMap::new();
    for library in libraries.iter().filter(|l| l.selected) {
        for name in outputs(&library.references, &library.dye)? {
            let source = sources
                .iter_mut()
                .find(|s| s.source_name == name)
                .ok_or("Library output is missing from the saved owner domain")?;
            let setup_id = library_setup_id(owner_id, library.row.row_index, &name);
            source.selection = SourceSelection::Library {
                setup_id: setup_id.clone(),
            };
            // CheckToSyncCompensationOnLoad merges controls, not library rows.
            // Keep the saved owner column until an explicit source action.
            saved_library_sources.insert(name, setup_id);
        }
    }
    let mut members = vec![];
    let mut saved = vec![];
    let mut updated = vec![];
    for (index, control) in controls.iter().enumerate() {
        let own = control.owned_sources.clone();
        let self_outputs = if control.row.item_type == Some(2) {
            vec![]
        } else {
            outputs(&control.refs, &dye(control.row)?)?
        };
        let selected_id = control
            .row
            .selected_spectral_source_id_for_self
            .unwrap_or(1);
        let self_source = rows
            .iter()
            .find(|r| r.item_type == Some(1) && r.id.unwrap_or(1) == selected_id
                && dye(r).ok() == dye(control.row).ok())
            .map(|r| controls.iter().find(|c|
                r.sample_id.map(i64::from) == Some(c.acquisition.descriptor.sc_id))
                .ok_or("First matching spectral control has no restored acquisition; library fallback is not permitted"))
            .transpose()?;
        let self_library = if self_source.is_none() {
            libraries.iter().find(|l| {
                l.id == selected_id && Some(l.dye.as_str()) == dye(control.row).ok().as_deref()
            })
        } else {
            None
        };
        let mut flags = decision.children_after_mode_check[index].flags.clone();
        if controls.iter().any(|c| {
            control.row.item_type == Some(1)
                && c.row.item_type == Some(1)
                && !c.row.use_as_source.unwrap_or(true)
                && c.row.id.unwrap_or(1) == selected_id
                && dye(c.row).ok() == dye(control.row).ok()
        }) {
            flags.need_manual_sync_from_specimen_to_control_sample = true;
        }
        let mut owner_flags = owner_comp.flags.clone();
        owner_flags.sync_expired_from_specimen_to_control_sample |= owner_changed;
        if decision.should_sync
            && control_sync_trigger(
                specimen.flags.control_sample_with_all_dyes,
                false,
                &owner_flags,
                &flags,
                &control.model.saved_states.manual_validate_parameters,
            )?
        {
            updated.push(control.acquisition.sample.clone());
        }
        members.push(SpecimenMember {
            sample_id: control.acquisition.sample.clone(),
            assembly: if specimen.flags.control_sample_with_all_dyes {
                MemberAssembly::Aggregate
            } else {
                MemberAssembly::LocalOnly
            },
            implicit_self_sources: false,
            residual_overrides: self_outputs
                .iter()
                .map(|name| ResidualOverride {
                    source_name: name.clone(),
                    selection: self_source.map_or(ResidualSelection::Identity, |c| {
                        ResidualSelection::Control {
                            sample_id: c.acquisition.sample.clone(),
                        }
                    }),
                })
                .collect(),
            own_sources: own.clone(),
            overrides: self_outputs
                .iter()
                .map(|name| SourceOverride {
                    source_name: name.clone(),
                    selection: self_library.map_or_else(
                        || SourceSelection::Control {
                            sample_id: self_source.unwrap_or(control).acquisition.sample.clone(),
                        },
                        |library| SourceSelection::Library {
                            setup_id: library_setup_id(owner_id, library.row.row_index, name),
                        },
                    ),
                })
                .collect(),
            auto_update: !specimen.flags.manual_update_compensation,
            background_policy: None,
            active_unstained_owner: af::active_owner(
                &control.prepared.applied_after_defaults,
                af_profile.as_ref(),
            )?,
            disabled_sources: af::disabled_sources(
                &control.prepared.applied_after_defaults,
                &sources,
            )?,
        });
        // Source-local residual axes include disabled/hidden outputs. Their
        // saved coefficients must survive even when no local output is usable.
        let names = &control.residual.parameters;
        let spillover = control.residual.spillover()?;
        let residual_columns = own
            .iter()
            .map(|name| {
                let col = names
                    .iter()
                    .position(|c| c == name)
                    .ok_or("Owned residual is absent from local model")?;
                Ok((
                    name.clone(),
                    names
                        .iter()
                        .enumerate()
                        .map(|(i, c)| (c.clone(), spillover[i][col]))
                        .collect(),
                ))
            })
            .collect::<Result<_>>()?;
        saved.push(SavedSpectralMember {
            native_reference_pending: Some(
                flow_core::native_reference_pending::NativeReferencePending {
                    need_manual_update: flags.need_manual_update,
                    need_manual_validate: flags.need_manual_validate,
                    manual_validate_parameters: control
                        .model
                        .saved_states
                        .manual_validate_parameters
                        .clone(),
                },
            ),
            manual_unmix_required: flags.need_manual_unmix,
            sample_id: control.acquisition.sample.clone(),
            native_parameter_visibility: control.parameter_visibility.clone(),
            native_parameter_order: control.parameter_order.clone(),
            native_accepted_residual: if acquired_af {
                let applied = control
                    .model
                    .residual
                    .as_ref()
                    .ok_or("Saved accepted residual is absent")?;
                Some(flow_core::native_owner_residual::NativeOwnerResidual {
                    source_names: applied.parameters.clone(),
                    matrix: applied.spillover()?,
                    full_matrix: true,
                    disabled_parameters: applied.disabled_parameters.clone(),
                    hidden_parameters: applied.hidden_parameters.clone(),
                })
            } else {
                None
            },
            applied: Some(control.applied.clone()),
            local_source: control.local.clone(),
            residual_columns,
        });
    }
    let recipients = controls
        .iter()
        .map(|c| {
            let mut recipient = c.context.clone();
            if recipient.gains.height_qc.is_none() && recipient.gains.area_qc.is_none() {
                recipient.gains.height_qc = common.gains.height_qc.clone();
                recipient.gains.area_qc = common.gains.area_qc.clone();
            }
            (c.acquisition.sample.clone(), recipient)
        })
        .collect();
    let library_group =
        |library: &Library<'_>| format!("ncf-library-row-{owner_id}-{}", library.row.row_index);
    let library_groups = libraries
        .iter()
        .flat_map(|library| {
            outputs(&library.references, &library.dye)
                .unwrap_or_default()
                .into_iter()
                .map(|name| {
                    (
                        library_setup_id(owner_id, library.row.row_index, &name),
                        library_group(library),
                    )
                })
        })
        .collect();
    let source_registry = (|| -> Result<NativeSpectralSourceRegistry> {
        if libraries.len() != library_rows.len() {
            return Err(
                "Skipped native library rows require complete source-dialog registry projection"
                    .into(),
            );
        }
        let control_rows = rows
            .iter()
            .filter(|row| row.item_type == Some(1))
            .filter_map(|row| controls.iter().find(|c| std::ptr::eq(c.row, row)))
            .map(|c| {
                Ok(NativeControlSourceRow {
                    selected_self_native_id: Some(
                        c.row.selected_spectral_source_id_for_self.unwrap_or(1),
                    ),
                    native_id: c.row.id.unwrap_or(1),
                    sample_id: c.acquisition.sample.clone(),
                    dye: dye(c.row)?,
                    source_name: required(
                        &c.acquisition.descriptor.source_sample_name,
                        "source sample name",
                    )?
                    .clone(),
                    selected: c.row.use_as_source.unwrap_or(true),
                    sources: outputs(&c.refs, &dye(c.row)?)?,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(NativeSpectralSourceRegistry {
            controls: control_rows,
            sample_order: controls
                .iter()
                .map(|c| c.acquisition.sample.clone())
                .collect(),
            libraries: libraries
                .iter()
                .map(|l| {
                    Ok(NativeLibrarySourceRow {
                        native_id: l.id,
                        group_id: library_group(l),
                        dye: l.dye.clone(),
                        source_name: required(&l.row.source_name, "library source name")?.clone(),
                        selected: l.selected,
                        sources: outputs(&l.references, &l.dye)?
                            .into_iter()
                            .map(|name| {
                                let id = library_setup_id(owner_id, l.row.row_index, &name);
                                (name, id)
                            })
                            .collect(),
                    })
                })
                .collect::<Result<Vec<_>>>()?,
        })
    })();
    let source_registry = if acquired_af {
        Some(source_registry?)
    } else {
        source_registry.ok()
    };
    let setup_order_result = source_registry
        .as_ref()
        .map(|_| {
            rows.iter()
                .filter(|row| row.item_type != Some(3))
                .map(|row| {
                    controls
                        .iter()
                        .find(|control| std::ptr::eq(control.row, row))
                        .map(|control| control.acquisition.sample.clone())
                        .ok_or_else(|| "Native setup row is missing its acquired control".into())
                })
                .collect::<Result<Vec<_>>>()
        })
        .transpose();
    // Native live ownership binds the first applicable setup row. Additional
    // rows can remain in the source archive even though they have no distinct
    // acquired control here. Do not reject an otherwise valid live restoration
    // or silently label that partial list a complete copy inventory.
    let (setup_control_order, setup_inventory_unavailable) = match setup_order_result {
        Ok(order) => (order, None),
        Err(_) => (
            None,
            Some(
                "Native complete setup copy requires independently mapped acquired rows".to_owned(),
            ),
        ),
    };
    let mut setup_source_names = BTreeMap::new();
    let mut setup_library_metadata = BTreeMap::new();
    let mut setup_import_instruments = BTreeMap::new();
    let setup_emissions = if setup_control_order.is_some() {
        let mut emissions = BTreeMap::new();
        for control in &controls {
            // Read the actual source control graph, never the owner or recipient.
            let graph =
                project.ncf_graph(&control.acquisition.stream, &control.acquisition.descriptor)?;
            let note = match nrbf::parse(&graph)
                .and_then(|doc| flow_core::ncf_library_metadata::sample_notes(&doc))
            {
                Ok(value) => value,
                Err(error) => SavedField::Invalid { error },
            };
            setup_library_metadata.insert(
                format!("control:{}", control.acquisition.sample),
                SavedField::Decoded {
                    value: flow_core::ncf_library_metadata::control_metadata(
                        control.row,
                        control.acquisition.descriptor.source_sample_name.clone(),
                        control
                            .acquisition
                            .descriptor
                            .source_acquisition_time
                            .clone(),
                        note,
                    ),
                },
            );
            let instrument = match nrbf::parse(&graph)
                .and_then(|doc| flow_core::ncf_import_instrument::inspect_graph(&doc))
            {
                Ok(value) => value,
                Err(error) => SavedField::Invalid { error },
            };
            setup_import_instruments.insert(
                format!("control:{}", control.acquisition.sample),
                instrument,
            );
            let emission = if control.row.item_type == Some(2) {
                // The native unstained VM always has an empty emission key.
                SavedField::Null
            } else if let Some(id) = control.row.fl_channel_id {
                let graph = project
                    .ncf_graph(&control.acquisition.stream, &control.acquisition.descriptor)?;
                match nrbf::parse(&graph)
                    .and_then(|doc| flow_core::ncf_setup_emission::inspect_graph(&doc, id))
                {
                    Ok(value) => SavedField::Decoded { value },
                    Err(error) => SavedField::Invalid { error },
                }
            } else {
                SavedField::Missing
            };
            emissions.insert(format!("control:{}", control.acquisition.sample), emission);
            setup_source_names.insert(
                format!("control:{}", control.acquisition.sample),
                required(
                    &control.acquisition.descriptor.source_sample_name,
                    "source sample name",
                )?
                .clone(),
            );
        }
        for library in &libraries {
            setup_library_metadata.insert(
                format!("library:{}", library_group(library)),
                SavedField::Decoded {
                    value: flow_core::ncf_library_metadata::library_metadata(library.row),
                },
            );
            setup_import_instruments.insert(
                format!("library:{}", library_group(library)),
                library.row.setup_instrument.clone(),
            );
            emissions.insert(
                format!("library:{}", library_group(library)),
                library.row.setup_emission.clone(),
            );
            setup_source_names.insert(
                format!("library:{}", library_group(library)),
                required(&library.row.source_name, "library source name")?.clone(),
            );
        }
        Some(emissions)
    } else {
        None
    };
    let setup_source_names = setup_control_order.as_ref().map(|_| setup_source_names);
    let setup_import_instruments = setup_control_order
        .as_ref()
        .map(|_| setup_import_instruments);
    let rebuild = Some(NativeSpectralRebuildContext {
        source_registry,
        setup_library_metadata: setup_control_order.as_ref().map(|_| setup_library_metadata),
        setup_control_order,
        setup_inventory_unavailable,
        setup_source_names,
        setup_emissions,
        setup_import_instruments,
        first_acquired: first.context.clone(),
        acquired_owner,
        acquired_recipients: controls
            .iter()
            .map(|c| (c.acquisition.sample.clone(), c.context.clone()))
            .collect(),
        library_order: libraries.iter().map(library_group).collect(),
        selected_libraries: libraries
            .iter()
            .filter(|l| l.selected)
            .map(library_group)
            .collect(),
        source_selections: sources
            .iter()
            .map(|s| (s.source_name.clone(), s.selection.clone()))
            .collect(),
        owner_rebuilt: false,
    });
    let owner_residual = if acquired_af {
        Some(flow_core::native_owner_residual::NativeOwnerResidual {
            source_names: residual.parameters.clone(),
            matrix: residual.spillover()?,
            full_matrix: true,
            disabled_parameters: residual.disabled_parameters.clone(),
            hidden_parameters: residual.hidden_parameters.clone(),
        })
    } else {
        None
    };
    let config: SpecimenConfig = serde_json::from_value(serde_json::json!({
        "name":format!("NCF spectral controls {owner_id}"), "detectors":detectors, "sources":sources, "members":members, "paired":true,
        "solver":{"method":if decision.effective_owner_mode == 3 {"wls_event"} else {"ls"}, "event_weight_models":baseline.event_weight_models},
        "residual_sparse_publication":true,
        "local_library":local_library,
        "control_materials": controls.iter().map(|c| (c.acquisition.sample.clone(), match c.row.control_type { Some(1) => Material::Beads, Some(2) => Material::Cells, _ => Material::Unknown })).collect::<BTreeMap<_,_>>(),
        "saved_baseline":SavedSpectralBaseline { model: baseline },
        "native_projection":NativeSpectralProjection { af_profile, owner_residual, owner_reference:refs.clone(), sources:controls.iter().map(|c| (c.acquisition.sample.clone(), c.refs.clone())).collect(), libraries: libraries.iter().flat_map(|library| outputs(&library.references, &library.dye).unwrap_or_default().into_iter().map(|name| (library_setup_id(owner_id, library.row.row_index, &name), library.references.clone()))).collect(), library_groups, rebuild, common, recipients, saved_library_sources }
    }))?;
    Ok((
        SpectralSpecimen {
            id: format!("ncf-spectral-{owner_id}"),
            config,
            stain_gate_records: vec![],
        },
        saved,
        updated,
    ))
}

pub(crate) fn restore(
    project: &Project,
    session: &mut Session,
    stream_samples: &BTreeMap<String, String>,
) -> Result<SpectralRestoreReport> {
    let first = stream_samples
        .keys()
        .next()
        .ok_or("No imported NCF stream")?;
    let groups = project
        .ncf_group_report(first)?
        .groups
        .ok_or("Saved NCF groups are unavailable")?;
    let acquisitions = stream_samples
        .iter()
        .map(|(stream, sample)| {
            let SourceDescriptor::Ncf(descriptor) = project.descriptor(stream)? else {
                return Err("Expected NCF stream".into());
            };
            Ok(Acquisition {
                stream: stream.clone(),
                sample: sample.clone(),
                descriptor: *descriptor,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    let mut registry = SavedSpectralRegistry {
        hierarchy: session
            .experiment_hierarchy
            .clone()
            .ok_or("Imported hierarchy is absent")?,
        specimens: vec![],
        members: vec![],
    };
    let mut report = SpectralRestoreReport { recipe:"ncf-live-spectral-controls-v1".into(), owners:vec![], limitations:vec![
        "Saved control references and residuals are restored without population refitting; gates and layouts remain unadopted".into(),
        "Ordinary EnableLink is not a spectral subscription; non-control samples retain independent saved models".into(),
        "Acquired all-dyes AF controls require explicit positive ownership and aligned parameter visibility; unstained libraries, setup refitting and unresolved acquisition contexts remain saved snapshots with explicit reasons".into(),
        "Synthetic static-contract validation does not establish vendor-runtime equivalence".into(),
    ] };
    for node in &groups.nodes {
        let Some(specimen) = node
            .specimen
            .as_ref()
            .filter(|s| matches!(s.effective_control_type, 3 | 4))
        else {
            continue;
        };
        let built = build_owner(project, node.id, specimen, &acquisitions, session).and_then(
            |(group, members, updated)| {
                let mut candidate = registry.clone();
                let count = members.len();
                let h = candidate
                    .hierarchy
                    .nodes
                    .iter_mut()
                    .find(|h| h.id == format!("ncf-group-{}", node.id))
                    .ok_or("Missing owner hierarchy node")?;
                h.control = Some(ControlBinding::Spectral {
                    specimen_id: group.id.clone(),
                });
                h.scope_enabled = false;
                candidate.specimens.push(group);
                candidate.members.extend(members);
                let mut trial = session.clone();
                trial.install_saved_spectral_registry(candidate.clone())?;
                for member in &mut candidate.members {
                    if updated.contains(&member.sample_id) {
                        // Load synchronization calls accepted Apply, which
                        // updates Available on existing parameters after
                        // validating residual masks. It does not construct
                        // new parameters or reset their saved Skip flags.
                        if let (Some(flags), Some(generated)) = (
                            &mut member.native_parameter_visibility,
                            trial.generated_native_parameter_visibility(&member.sample_id)?,
                        ) {
                            for (name, flags) in flags {
                                flags.available = generated.get(name).is_some_and(|p| p.available);
                            }
                        }
                        member.native_accepted_residual =
                            trial.assembled_native_member_residual(&member.sample_id)?;
                        member.applied = trial
                            .samples
                            .iter()
                            .find(|s| s.id == member.sample_id)
                            .and_then(|s| s.spectral_control.as_ref())
                            .and_then(|s| s.saved_assembly.as_ref())
                            .and_then(|s| s.last_model.clone());
                        // Completed native Apply preserves independent U/V/M.
                        // Its validation-parameter list clears only when V is
                        // false, after the list's forced parameter work runs.
                        if let Some(pending) = &mut member.native_reference_pending {
                            if !pending.need_manual_validate {
                                if let SavedField::Invalid { error } = &pending.manual_validate_parameters {
                                    return Err(format!("Native load Apply validation parameters are invalid: {error}").into());
                                }
                                pending.manual_validate_parameters = SavedField::Null;
                            }
                        }
                    }
                }
                trial.install_saved_spectral_registry(candidate.clone())?;
                registry = candidate;
                Ok((count, updated))
            },
        );
        report.owners.push(match built {
            Ok((controls, updated)) => SpectralRestoreItem {
                owner_group_id: node.id,
                status: "restored".into(),
                reason: None,
                controls,
                controls_updated_on_load: updated.len(),
                updated_sample_ids: updated,
            },
            Err(error) => SpectralRestoreItem {
                owner_group_id: node.id,
                status: "snapshot_only".into(),
                reason: Some(error.to_string()),
                controls: 0,
                controls_updated_on_load: 0,
                updated_sample_ids: vec![],
            },
        });
    }
    if !registry.specimens.is_empty() {
        session.install_saved_spectral_registry(registry)?;
    }
    Ok(report)
}
