//! Saved native reference metadata remains separate from editable raw local
//! numerical models. Every assembly adapts a fresh source, never a recipient.
use crate::{
    compensation::{BackgroundAddback, CompensationState},
    ncf_spectral::{SavedReferencePulse, SavedReferenceSpectra},
    ncf_spectral_transition::{validate_gains, validate_lasers, SavedGainTarget, SavedLaserTarget},
    session::Sample,
    spectral_specimen::{SourceSelection, SpecimenConfig, SpecimenMember},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[path = "spectral_native_rebuild.rs"]
mod rebuild;
pub(crate) use rebuild::{
    rebuild_after_library_removal, rebuild_after_source_apply, rebuild_for_control_dialog,
};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeSpectralContext {
    pub gains: SavedGainTarget,
    pub lasers: SavedLaserTarget,
}
/// Acquisition evidence before any library QC fallback. The saved common frame
/// alone cannot recover this information after its QC supplier is deleted.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeSpectralRebuildContext {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_registry: Option<crate::spectral_native_selection::NativeSpectralSourceRegistry>,
    /// Exact CompSetup order excluding AutoFluor rows. Dye and unstained rows
    /// are interleaved here; GetSamples order cannot reconstruct this list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup_control_order: Option<Vec<String>>,
    /// A newly imported setup can support live analysis without having a
    /// representable complete copy inventory. This is not historical absence.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup_inventory_unavailable: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup_source_names: Option<BTreeMap<String, String>>,
    /// Source-backed native enum/display maps, keyed by control:<sample UUID>
    /// or library:<native group identity>. Missing instrument data stays unknown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup_emissions: Option<
        BTreeMap<
            String,
            crate::ncf_saved_state::SavedField<crate::ncf_setup_emission::SavedSetupEmission>,
        >,
    >,
    /// Exact source graph instrument for controls; saved setup instrument for libraries.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::ncf_import_instrument::deserialize_archive_map"
    )]
    pub setup_import_instruments: Option<
        BTreeMap<
            String,
            crate::ncf_saved_state::SavedField<
                crate::ncf_import_instrument::SavedImportInstrumentContext,
            >,
        >,
    >,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[serde(deserialize_with = "crate::ncf_library_metadata::deserialize_archive_map")]
    pub setup_library_metadata: Option<
        BTreeMap<
            String,
            crate::ncf_saved_state::SavedField<
                crate::ncf_library_metadata::NativeLibrarySourceMetadata,
            >,
        >,
    >,
    pub first_acquired: NativeSpectralContext,
    pub acquired_owner: crate::ncf_spectral_owner::OwnerCalibrationContext,
    pub acquired_recipients: BTreeMap<String, NativeSpectralContext>,
    pub library_order: Vec<String>,
    pub selected_libraries: Vec<String>,
    /// Last projected selections; preserve multiple native selected rows until
    /// an explicit choice for their dye changes.
    pub source_selections: BTreeMap<String, SourceSelection>,
    #[serde(default)]
    pub owner_rebuilt: bool,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeSpectralProjection {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub af_profile: Option<crate::native_af::NativeAfProfile>,
    /// Applied dialog residual, independent of the selected reference spectra.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_residual: Option<crate::native_owner_residual::NativeOwnerResidual>,
    /// The merged owner reference, already in the common acquisition frame.
    pub owner_reference: SavedReferenceSpectra,
    /// Source-local saved references, still in their original acquisition frame.
    pub sources: BTreeMap<String, SavedReferenceSpectra>,
    pub libraries: BTreeMap<String, SavedReferenceSpectra>,
    /// Multiple pulse snapshots can belong to one native library row.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub library_groups: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rebuild: Option<NativeSpectralRebuildContext>,
    /// Saved library selections do not merge into the owner during native load.
    /// Keep their existing owner columns until the selection changes or the user
    /// explicitly refreshes the specimen. Member self selections remain live.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub saved_library_sources: BTreeMap<String, String>,
    pub common: NativeSpectralContext,
    pub recipients: BTreeMap<String, NativeSpectralContext>,
}

fn no_backgrounds(refs: &SavedReferenceSpectra) -> Result<(), String> {
    if [&refs.height, &refs.area].into_iter().flatten().any(|p| {
        !p.backgrounds.is_empty() || p.spectra.iter().any(|s| s.auto_fluorescence != Some(false))
    }) || !refs.unstained_controls.is_empty()
        || refs.active_unstained_owner.is_some()
    {
        return Err("Native live projection currently requires explicit dye-only references without AF/background".into());
    }
    Ok(())
}
pub(crate) fn adapt(
    refs: SavedReferenceSpectra,
    target: &NativeSpectralContext,
) -> Result<SavedReferenceSpectra, String> {
    let refs = validate_lasers(&refs, &target.lasers)?.references;
    Ok(validate_gains(&refs, &target.gains)?.references)
}
fn pulse_for<'a>(
    refs: &'a SavedReferenceSpectra,
    source: &str,
) -> Result<(&'a SavedReferencePulse, usize), String> {
    let rows: Vec<_> = [&refs.height, &refs.area]
        .into_iter()
        .flatten()
        .flat_map(|p| {
            p.spectra.iter().enumerate().filter_map(move |(i, s)| {
                (s.parameter.as_deref() == Some(source)).then_some((p, i))
            })
        })
        .collect();
    if rows.len() != 1 {
        return Err(format!(
            "Native reference source {source} must have one exact pulse identity"
        ));
    }
    Ok(rows[0])
}
impl NativeSpectralProjection {
    pub(crate) fn validate(&self, config: &SpecimenConfig) -> Result<(), String> {
        if let Some(profile) = &self.af_profile {
            profile.validate(self, config)?;
        }
        if let Some(owner) = &self.owner_residual {
            owner.validate()?;
        }
        if self.sources.len() > 10_000
            || self.libraries.len() > 10_000
            || self.recipients.len() > 10_000
        {
            return Err("Native projection registry is too large".into());
        }
        for refs in std::iter::once(&self.owner_reference)
            .chain(self.sources.values())
            .chain(self.libraries.values())
        {
            if self.af_profile.is_none() {
                no_backgrounds(refs)?;
            }
        }
        for library in &config.local_library {
            let refs = self
                .libraries
                .get(&library.setup_id)
                .ok_or("Native library source metadata is missing")?;
            for row in &library.entry.spectra {
                pulse_for(refs, &row.source.name)?;
            }
        }
        if self
            .libraries
            .keys()
            .any(|id| !config.local_library.iter().any(|l| &l.setup_id == id))
        {
            return Err("Native library metadata points to a missing local snapshot".into());
        }
        if self.library_groups.iter().any(|(id, group)| {
            !self.libraries.contains_key(id) || group.is_empty() || group.len() > 1024
        }) {
            return Err("Native library row identity is invalid".into());
        }
        if let Some(ctx) = &self.rebuild {
            crate::spectral_native_selection::validate_for_config(config)?;
            use std::collections::BTreeSet;
            if ctx
                .setup_inventory_unavailable
                .as_ref()
                .is_some_and(|reason| {
                    reason.is_empty()
                        || reason.len() > 4096
                        || ctx.setup_control_order.is_some()
                        || ctx.setup_emissions.is_some()
                        || ctx.setup_source_names.is_some()
                        || ctx.setup_import_instruments.is_some()
                        || ctx.setup_library_metadata.is_some()
                })
            {
                return Err("Native setup inventory availability is inconsistent".into());
            }
            if let Some(order) = &ctx.setup_control_order {
                let registry = ctx
                    .source_registry
                    .as_ref()
                    .ok_or("Native setup order requires a complete source registry")?;
                let controls: BTreeSet<_> = registry
                    .controls
                    .iter()
                    .map(|r| &r.sample_id)
                    .chain(
                        self.af_profile
                            .iter()
                            .flat_map(|p| &p.unstained_controls)
                            .map(|r| &r.sample_id),
                    )
                    .collect();
                if order.len() > 10000
                    || order.len() != controls.len()
                    || order.iter().collect::<BTreeSet<_>>() != controls
                {
                    return Err(
                        "Native setup order does not cover the exact control inventory".into(),
                    );
                }
            }
            if ctx.setup_emissions.is_some()
                || ctx.setup_source_names.is_some()
                || ctx.setup_import_instruments.is_some()
                || ctx.setup_library_metadata.is_some()
            {
                let controls = ctx
                    .setup_control_order
                    .as_ref()
                    .ok_or("Native setup emission mapping requires the original control order")?;
                let expected: BTreeSet<_> = controls
                    .iter()
                    .map(|id| format!("control:{id}"))
                    .chain(ctx.library_order.iter().map(|id| format!("library:{id}")))
                    .collect();
                if let Some(metadata) = &ctx.setup_library_metadata {
                    if metadata.keys().collect::<BTreeSet<_>>() != expected.iter().collect() {
                        return Err(
                            "Native library metadata identities do not match the inventory".into(),
                        );
                    }
                    for value in metadata.values() {
                        crate::ncf_library_metadata::validate_archive(value)?;
                    }
                }
                if let Some(instruments) = &ctx.setup_import_instruments {
                    if instruments.keys().collect::<BTreeSet<_>>() != expected.iter().collect() {
                        return Err(
                            "Native setup instrument identities do not match the inventory".into(),
                        );
                    }
                    for instrument in instruments.values() {
                        crate::ncf_import_instrument::validate_archive(instrument)?;
                    }
                }
                if ctx.setup_emissions.as_ref().is_some_and(|emissions| {
                    emissions.keys().collect::<BTreeSet<_>>() != expected.iter().collect()
                }) || ctx.setup_source_names.as_ref().is_some_and(|names| {
                    names.keys().collect::<BTreeSet<_>>() != expected.iter().collect()
                        || names
                            .values()
                            .any(|name| name.is_empty() || name.len() > 4096)
                }) {
                    return Err(
                        "Native setup emission identities do not match the inventory".into(),
                    );
                }
            }
            let groups: BTreeSet<_> = self.library_groups.values().collect();
            if self.library_groups.len() != self.libraries.len()
                || ctx.library_order.len() != groups.len()
                || ctx.library_order.iter().collect::<BTreeSet<_>>() != groups
                || ctx.selected_libraries.len() > groups.len()
                || ctx.selected_libraries.iter().collect::<BTreeSet<_>>().len()
                    != ctx.selected_libraries.len()
                || ctx.selected_libraries.iter().any(|g| !groups.contains(g))
                || ctx.acquired_recipients.keys().collect::<Vec<_>>()
                    != self.recipients.keys().collect::<Vec<_>>()
                || ctx.source_selections.len() > 1024
            {
                return Err("Native rebuild acquisition registry is inconsistent".into());
            }
            for group in groups {
                let mut rows = self
                    .library_groups
                    .iter()
                    .filter(|(_, g)| *g == group)
                    .map(|(key, _)| &self.libraries[key]);
                if let Some(first) = rows.next() {
                    if rows.any(|row| row != first) {
                        return Err(
                            "Native paired library snapshots disagree about their row metadata"
                                .into(),
                        );
                    }
                }
            }
            let contexts =
                std::iter::once(&ctx.first_acquired).chain(ctx.acquired_recipients.values());
            for context in contexts {
                for map in [
                    &context.gains.channel_gains,
                    &context.gains.height_qc,
                    &context.gains.area_qc,
                    &context.lasers.laser_powers,
                    &context.lasers.laser_power_percentages,
                ]
                .into_iter()
                .flatten()
                {
                    if map.len() > 10_000 || map.values().any(|v| !v.is_finite()) {
                        return Err(
                            "Native acquired calibration requires bounded finite maps".into()
                        );
                    }
                }
            }
        }
        for (source, id) in &self.saved_library_sources {
            if !config.sources.iter().any(|s| {
                &s.source_name == source
                    && s.selection
                        == (SourceSelection::Library {
                            setup_id: id.clone(),
                        })
            }) || !self.libraries.contains_key(id)
            {
                return Err(
                    "Saved native library selection does not match the specimen source".into(),
                );
            }
            pulse_for(&self.owner_reference, source)?;
            if !config
                .saved_baseline
                .as_ref()
                .and_then(|b| b.model.source_channels.as_ref())
                .is_some_and(|rows| rows.iter().any(|r| &r.name == source))
            {
                return Err("Saved native library selection has no owner baseline column".into());
            }
        }
        Ok(())
    }
    pub(crate) fn uses_saved_library(
        &self,
        selection: &SourceSelection,
        source: &str,
        self_override: bool,
    ) -> bool {
        !self_override
            && matches!(selection, SourceSelection::Library { setup_id }
            if self.saved_library_sources.get(source) == Some(setup_id))
    }
    /// The optional edited vector is in source acquisition coordinates. Negative
    /// archived cells remain intact when the clipped numerical view is unchanged.
    pub(crate) fn reference_for_column(
        &self,
        selection: &SourceSelection,
        source: &str,
        edited: Option<(&[String], &[f64])>,
        recipient: Option<&str>,
        self_override: bool,
    ) -> Result<SavedReferenceSpectra, String> {
        let baseline = matches!(selection, SourceSelection::OwnerBaseline)
            || self.uses_saved_library(selection, source, self_override);
        let mut refs = if baseline {
            self.owner_reference.clone()
        } else {
            match selection {
                SourceSelection::OwnerBaseline => self.owner_reference.clone(),
                SourceSelection::Control { sample_id } => self
                    .sources
                    .get(sample_id)
                    .ok_or("Native control source metadata is missing")?
                    .clone(),
                SourceSelection::Library { setup_id } => self
                    .libraries
                    .get(setup_id)
                    .ok_or("Native library source metadata is missing")?
                    .clone(),
            }
        };
        if self.af_profile.is_none() {
            no_backgrounds(&refs)?;
        }
        pulse_for(&refs, source)?;
        if let Some((names, values)) = edited.filter(|_| !baseline) {
            if names.len() != values.len() || values.iter().any(|v| !v.is_finite()) {
                return Err("Invalid edited native source vector".into());
            }
            for pulse in [&mut refs.height, &mut refs.area].into_iter().flatten() {
                let Some(row) = pulse
                    .spectra
                    .iter_mut()
                    .find(|s| s.parameter.as_deref() == Some(source))
                else {
                    continue;
                };
                let cells = row
                    .values
                    .as_mut()
                    .ok_or("Native source has no saved values")?;
                if cells.len() != pulse.channel_parameters.len() {
                    return Err("Native source detector dimensions differ".into());
                }
                for (name, value) in names.iter().zip(values) {
                    let i = pulse
                        .channel_parameters
                        .iter()
                        .position(|n| n == name)
                        .ok_or("Edited native detector is absent from the saved source")?;
                    if *value != cells[i].max(0.) {
                        cells[i] = *value;
                    }
                }
            }
        }
        if !baseline {
            if !self_override {
                let flags = crate::ncf_spectral_owner::owner_use_flags(&self.owner_reference)?;
                refs = crate::ncf_spectral_owner::apply_use_flags(&refs, flags.as_ref())?;
                refs = validate_lasers(&refs, &self.common.lasers)?.references;
            }
            refs = validate_gains(&refs, &self.common.gains)?.references;
            // Native AddRefSpectra copies rows into the existing owner. It does
            // not transfer the donor's outer gain/QC/laser/normalization context,
            // even when donor gain conversion was a null-map no-op.
            let (source_pulse, index) = pulse_for(&refs, source)?;
            let row = source_pulse.spectra[index].clone();
            let target = if source.ends_with("-H") {
                self.owner_reference.height.as_ref()
            } else if source.ends_with("-A") {
                self.owner_reference.area.as_ref()
            } else {
                return Err("Native source requires exact height/area parameter identity".into());
            };
            let target = target.ok_or("Native owner has no matching pulse layout")?;
            if target.channels != source_pulse.channels {
                return Err(
                    "Native AddRefSpectra invalidates different physical channel sequences".into(),
                );
            }
            let mut owner = self.owner_reference.clone();
            let pulse = if source.ends_with("-H") {
                owner.height.as_mut().unwrap()
            } else {
                owner.area.as_mut().unwrap()
            };
            if let Some(index) = pulse
                .spectra
                .iter()
                .position(|s| s.parameter.as_deref() == Some(source))
            {
                pulse.spectra[index] = row;
            } else {
                pulse.spectra.push(row);
            }
            refs = owner;
        }
        if let Some(id) = recipient {
            refs = adapt(
                refs,
                self.recipients
                    .get(id)
                    .ok_or("Native recipient acquisition context is missing")?,
            )?;
        }
        Ok(refs)
    }

    /// A copied alternative setup keeps donor outer calibration fields. Unlike
    /// owner assembly this does not merge the row into the owner reference.
    pub(crate) fn setup_reference_for_column(
        &self,
        selection: &SourceSelection,
        source: &str,
        edited: Option<(&[String], &[f64])>,
    ) -> Result<SavedReferenceSpectra, String> {
        let mut refs = match selection {
            SourceSelection::OwnerBaseline => self.owner_reference.clone(),
            SourceSelection::Control { sample_id } => self
                .sources
                .get(sample_id)
                .ok_or("Native control source metadata is missing")?
                .clone(),
            SourceSelection::Library { setup_id } => self
                .libraries
                .get(setup_id)
                .ok_or("Native library source metadata is missing")?
                .clone(),
        };
        pulse_for(&refs, source)?;
        if let Some((names, values)) =
            edited.filter(|_| !matches!(selection, SourceSelection::OwnerBaseline))
        {
            if names.len() != values.len() || values.iter().any(|v| !v.is_finite()) {
                return Err("Invalid edited native source vector".into());
            }
            for pulse in [&mut refs.height, &mut refs.area].into_iter().flatten() {
                let Some(row) = pulse
                    .spectra
                    .iter_mut()
                    .find(|r| r.parameter.as_deref() == Some(source))
                else {
                    continue;
                };
                let cells = row
                    .values
                    .as_mut()
                    .ok_or("Native source has no saved values")?;
                if cells.len() != pulse.channel_parameters.len() {
                    return Err("Native source detector dimensions differ".into());
                }
                for (name, value) in names.iter().zip(values) {
                    let i = pulse
                        .channel_parameters
                        .iter()
                        .position(|n| n == name)
                        .ok_or("Edited native detector is absent from the saved source")?;
                    if *value != cells[i].max(0.) {
                        cells[i] = *value;
                    }
                }
            }
        }
        Ok(refs)
    }

    pub(crate) fn column(
        &self,
        selection: &SourceSelection,
        source: &str,
        edited: Option<(&[String], &[f64])>,
        detectors: &[String],
        recipient: Option<&str>,
        self_override: bool,
    ) -> Result<(Vec<f64>, Option<usize>), String> {
        let refs =
            self.reference_for_column(selection, source, edited, recipient, self_override)?;
        project_reference_column(&refs, source, detectors)
    }
}

pub(crate) fn project_reference_column(
    refs: &SavedReferenceSpectra,
    source: &str,
    detectors: &[String],
) -> Result<(Vec<f64>, Option<usize>), String> {
    let (pulse, col) = pulse_for(refs, source)?;
    let row = &pulse.spectra[col];
    let cells = row
        .values
        .as_ref()
        .ok_or("Native calibration invalidated the source")?;
    if cells.len() != pulse.channel_parameters.len() || pulse.channels.len() != cells.len() {
        return Err("Native reference dimensions differ".into());
    }
    let indices = detectors
        .iter()
        .map(|name| {
            pulse
                .channel_parameters
                .iter()
                .position(|n| n == name)
                .ok_or_else(|| format!("Native source detector {name} is unavailable"))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let values: Vec<_> = indices.iter().map(|i| cells[*i].max(0.)).collect();
    if values.iter().any(|v| !v.is_finite()) || values.iter().all(|v| *v <= 1e-7) {
        return Err("Native calibration left no usable source values".into());
    }
    let norm = row
        .normalize_channel
        .as_ref()
        .and_then(|name| pulse.channels.iter().position(|n| n == name))
        .and_then(|i| indices.iter().position(|k| *k == i))
        .or_else(|| {
            values
                .iter()
                .enumerate()
                .max_by(|(ia, a), (ib, b)| a.total_cmp(b).then_with(|| ib.cmp(ia)))
                .map(|(i, _)| i)
        });
    Ok((values, norm))
}

pub(crate) fn local_model(
    model: Option<&CompensationState>,
    member: &SpecimenMember,
    sample: &Sample,
) -> Result<Option<CompensationState>, String> {
    let Some(model) = model else { return Ok(None) };
    let mut out = model.clone();
    let outputs = model
        .source_channels
        .as_ref()
        .ok_or("Local-only spectral model requires named sources")?;
    let indices: Vec<_> = outputs
        .iter()
        .enumerate()
        .filter_map(|(i, s)| (!member.disabled_sources.contains(&s.name)).then_some(i))
        .collect();
    if indices.is_empty() {
        return Ok(None);
    }
    out.source_channels = Some(indices.iter().map(|i| outputs[*i].clone()).collect());
    out.matrix = model
        .matrix
        .iter()
        .map(|r| indices.iter().map(|i| r[*i]).collect())
        .collect();
    out.residual_matrix = model.residual_matrix.as_ref().map(|r| {
        indices
            .iter()
            .map(|i| indices.iter().map(|j| r[*i][*j]).collect())
            .collect()
    });
    if let Some(bg) = &mut out.spectral_background {
        match &mut bg.addback {
            BackgroundAddback::SourceWorkflow {
                normalization_indices,
            } => {
                *normalization_indices = indices.iter().map(|i| normalization_indices[*i]).collect()
            }
            BackgroundAddback::Explicit { values } => {
                *values = indices.iter().map(|i| values[*i]).collect()
            }
        }
    }
    if model.spectral_bases.is_some() {
        let detectors = model
            .channels
            .iter()
            .map(|i| sample.original.channels[*i].name.clone())
            .collect::<Vec<_>>();
        out.spectral_bases = Some(crate::compensation::paired_bases(
            &detectors,
            out.source_channels.as_ref().unwrap(),
        )?);
    }
    out.validate(sample.original.channels.len())?;
    Ok(Some(out))
}

pub(crate) fn uses_policy(cfg: &crate::spectral_specimen::SpecimenConfig) -> bool {
    cfg.native_projection.is_some()
        || cfg.members.iter().any(|m| {
            m.assembly != crate::spectral_specimen::MemberAssembly::Aggregate
                || !m.implicit_self_sources
                || !m.residual_overrides.is_empty()
        })
}
pub(crate) fn has_policy(cfg: &serde_json::Value) -> bool {
    cfg.get("native_projection").is_some_and(|v| !v.is_null())
        || cfg
            .get("members")
            .and_then(serde_json::Value::as_array)
            .is_some_and(|rows| {
                rows.iter().any(|m| {
                    m.get("assembly").is_some_and(|v| v != "aggregate")
                        || m.get("implicit_self_sources") == Some(&serde_json::Value::Bool(false))
                        || m.get("residual_overrides")
                            .and_then(serde_json::Value::as_array)
                            .is_some_and(|r| !r.is_empty())
                })
            })
}
