//! Native copied references retain signed spectra and native calibration fields.
//! The effective displayed coefficients never become a substitute for evidence.
use crate::{
    compensation_session::CompensationSnapshot,
    frozen_references::FrozenReferenceSetup,
    ncf_saved_state::SavedField,
    ncf_spectral::SavedReferenceSpectra,
    session::{Sample, Session},
    spectral_native_projection::{project_reference_column, NativeSpectralContext},
    spectral_specimen::{SourceSelection, SpecimenConfig},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[path = "native_copied_inventory.rs"]
pub mod inventory;
#[path = "native_copied_remove.rs"]
pub(crate) mod remove;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeFrozenSource {
    pub source_name: String,
    pub option_id: String,
    pub reference: SavedReferenceSpectra,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeFrozenCalibration {
    pub version: u32,
    pub sources: Vec<NativeFrozenSource>,
    pub backgrounds: BTreeMap<String, SavedReferenceSpectra>,
    pub recipient: Option<NativeSpectralContext>,
    pub recipient_provenance: Option<Value>,
    /// Independent native SpectralSetupItems. Only source-editor Apply commits
    /// gain adaptation; ordinary copies only validate destination laser power.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alternative_setup: Option<Box<FrozenReferenceSetup>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assembly_qc: Option<crate::native_acquisition::AssemblyQc>,
    /// Version 3 retains every native setup row in its persisted order,
    /// including unselected, empty and background-only rows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup_inventory: Option<Vec<inventory::NativeSetupRow>>,
    /// v4 aggregate authority survives removal of the last source row.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accepted_template: Option<SavedReferenceSpectra>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub vacant_sources: Vec<String>,
    /// One private editor lifetime; never serialized or accepted into a sample.
    #[serde(skip)]
    pub(crate) editor_prepared: bool,
    #[serde(skip)]
    pub(crate) editor_template: Option<Box<SavedReferenceSpectra>>,
}

pub(crate) fn finish_editor_draft(snapshot: &mut CompensationSnapshot) {
    if let Some(context) = snapshot
        .palette
        .as_mut()
        .and_then(|p| p.frozen.as_mut())
        .and_then(|f| f.native_calibration.as_mut())
    {
        context.editor_prepared = false;
        context.editor_template = None;
    }
}

fn qc(field: &SavedField<BTreeMap<String, f64>>) -> Result<Option<BTreeMap<String, f64>>, String> {
    match field {
        SavedField::Decoded { value } => Ok(Some(value.clone())),
        SavedField::Null => Ok(None),
        _ => Err("Native copied reference QC evidence is unavailable".into()),
    }
}
fn adapt(
    refs: &SavedReferenceSpectra,
    target: Option<&NativeSpectralContext>,
) -> Result<SavedReferenceSpectra, String> {
    let Some(target) = target else {
        return Ok(refs.clone());
    };
    let mut target = target.clone();
    // The sample overload falls back only when both actual target families are null.
    if target.gains.height_qc.is_none() && target.gains.area_qc.is_none() {
        target.gains.height_qc = refs
            .height
            .as_ref()
            .map(|p| qc(&p.channel_parameter_qc_gain_coefficients))
            .transpose()?
            .flatten();
        target.gains.area_qc = refs
            .area
            .as_ref()
            .map(|p| qc(&p.channel_parameter_qc_gain_coefficients))
            .transpose()?
            .flatten();
    }
    crate::spectral_native_projection::adapt(refs.clone(), &target)
}

fn project(
    setup: &FrozenReferenceSetup,
    refs: &SavedReferenceSpectra,
    name: &str,
) -> Result<(Vec<f64>, Option<usize>), String> {
    let rows: Vec<_> = setup
        .detectors
        .iter()
        .enumerate()
        .filter(|(_, d)| d.ends_with("-H") == name.ends_with("-H"))
        .collect();
    let detectors: Vec<_> = rows.iter().map(|(_, d)| (*d).clone()).collect();
    let (values, normal) = project_reference_column(refs, name, &detectors)?;
    let mut result = vec![0.; setup.detectors.len()];
    for ((index, _), value) in rows.iter().zip(values) {
        result[*index] = value;
    }
    Ok((result, normal.map(|i| rows[i].0)))
}

pub(crate) fn validate_signed_layout(refs: &SavedReferenceSpectra) -> Result<(), String> {
    for pulse in [&refs.height, &refs.area].into_iter().flatten() {
        if pulse.channels.len() > 1024
            || pulse.channel_parameters.len() != pulse.channels.len()
            || pulse.channels.iter().collect::<BTreeSet<_>>().len() != pulse.channels.len()
            || pulse
                .channel_parameters
                .iter()
                .collect::<BTreeSet<_>>()
                .len()
                != pulse.channel_parameters.len()
            || pulse.spectra.len() > 10000
            || pulse.backgrounds.len() > 10000
            || pulse
                .spectra
                .iter()
                .filter_map(|r| r.values.as_ref())
                .chain(pulse.backgrounds.iter().filter_map(|r| r.values.as_ref()))
                .any(|v| v.len() != pulse.channels.len() || v.iter().any(|v| !v.is_finite()))
        {
            return Err("Native signed reference detector dimensions or values are invalid".into());
        }
    }
    Ok(())
}

pub(crate) fn adapted_snapshot(
    setup: &FrozenReferenceSetup,
) -> Result<FrozenReferenceSetup, String> {
    let context = setup
        .native_calibration
        .as_ref()
        .ok_or("Native copied reference context is missing")?;
    if !matches!(context.version, 1..=4)
        || (context.version == 1
            && (context.alternative_setup.is_some() || context.assembly_qc.is_some()))
        || (context.version >= 2 && context.alternative_setup.is_none())
        || (context.version >= 3) != context.setup_inventory.is_some()
        || (context.version == 4) != context.accepted_template.is_some()
        || (context.version < 4 && !context.vacant_sources.is_empty())
        || setup.calibration_context.is_some()
        || context.sources.len() > 10000
        || context.backgrounds.len() > 10000
    {
        return Err("Native copied reference calibration context is invalid".into());
    }
    if context.version >= 3 {
        inventory::validate_cache(setup)?;
    }
    if context.version == 4 {
        remove::validate_v4(setup, context)?;
    } else if context.version >= 2 {
        // A v4 derived cache uses v1 raw numeric authority internally; its
        // explicit vacancy contract is validated against the outer context.
        remove::validate_vacant(setup, &[], &[])?;
    }
    let mut seen = BTreeSet::new();
    let mut out = setup.clone();
    out.native_calibration = None;
    for source in &context.sources {
        validate_signed_layout(&source.reference)?;
        if !seen.insert((&source.source_name, &source.option_id)) {
            return Err("Native copied reference identity is duplicated".into());
        }
        let option = setup
            .sources
            .iter()
            .find(|s| s.name == source.source_name)
            .and_then(|s| s.options.iter().find(|o| o.id == source.option_id))
            .ok_or("Native copied reference identity is missing")?;
        let (values, normal) = project(setup, &source.reference, &source.source_name)?;
        if option.values.as_ref() != Some(&values) || option.normalization_index != normal {
            return Err(
                "Native copied reference disagrees with its immutable source spectrum".into(),
            );
        }
        let refs = adapt(&source.reference, context.recipient.as_ref())?;
        let cleared = ![&refs.height, &refs.area]
            .into_iter()
            .flatten()
            .flat_map(|p| &p.spectra)
            .any(|r| {
                r.parameter.as_deref() == Some(&source.source_name)
                    && r.values.as_ref().is_some_and(|v| !v.is_empty())
            });
        let projected = if cleared {
            None
        } else {
            Some(project(setup, &refs, &source.source_name))
        };
        let option = out
            .sources
            .iter_mut()
            .find(|s| s.name == source.source_name)
            .unwrap()
            .options
            .iter_mut()
            .find(|o| o.id == source.option_id)
            .unwrap();
        match projected {
            Some(Ok((values, normal))) => {
                option.values = Some(values);
                option.normalization_index = normal;
            }
            Some(Err(error)) => {
                option.values = None;
                option.source = None;
                option.normalization_index = None;
                option.unavailable_reason = Some(error);
            }
            None => {
                option.values = None;
                option.source = None;
                option.normalization_index = None;
                option.unavailable_reason = None;
            }
        }
    }
    if setup.sources.iter().any(|s| {
        s.options
            .iter()
            .any(|o| o.values.is_some() && !seen.contains(&(&s.name, &o.id)))
    }) {
        return Err("Native copied reference calibration is incomplete".into());
    }
    for background in &mut out.backgrounds {
        let Some(raw) = context.backgrounds.get(&background.owner) else {
            if background.families.iter().any(|f| f.values.is_some()) {
                return Err("Native copied background calibration is incomplete".into());
            }
            continue;
        };
        validate_signed_layout(raw)?;
        let adapted = adapt(raw, context.recipient.as_ref())?;
        for family in &mut background.families {
            let names: Vec<_> = family
                .detector_indices
                .iter()
                .map(|i| {
                    setup
                        .detectors
                        .get(*i)
                        .cloned()
                        .ok_or("Invalid native alternative detector index")
                })
                .collect::<Result<Vec<_>, _>>()?;
            let old = crate::native_af::background_values(raw, &background.owner, &names)?;
            if old != family.values {
                return Err("Native copied background disagrees with its source spectrum".into());
            }
            match crate::native_af::background_values(&adapted, &background.owner, &names) {
                Ok(values) => family.values = values,
                Err(error) => {
                    family.values = None;
                    family.unavailable_reason = Some(error);
                }
            }
        }
    }
    Ok(out)
}

/// Re-project signed authoritative rows after an explicit state transition.
fn refresh_raw_options(setup: &mut FrozenReferenceSetup) -> Result<(), String> {
    let mut raw = setup
        .native_calibration
        .take()
        .ok_or("Native alternative setup authority is missing")?;
    for row in &raw.sources {
        let cleared = ![&row.reference.height, &row.reference.area]
            .into_iter()
            .flatten()
            .flat_map(|p| &p.spectra)
            .any(|r| {
                r.parameter.as_deref() == Some(&row.source_name)
                    && r.values.as_ref().is_some_and(|v| !v.is_empty())
            });
        let projection = if cleared {
            None
        } else {
            Some(project(setup, &row.reference, &row.source_name)?)
        };
        let option = setup
            .sources
            .iter_mut()
            .find(|s| s.name == row.source_name)
            .and_then(|s| s.options.iter_mut().find(|o| o.id == row.option_id))
            .ok_or("Native alternative setup identity is missing")?;
        match projection {
            Some((values, normal)) => {
                option.values = Some(values);
                option.normalization_index = normal;
            }
            None => {
                option.values = None;
                option.source = None;
                option.normalization_index = None;
                option.unavailable_reason = None;
            }
        }
    }
    raw.sources.retain(|r| {
        setup
            .sources
            .iter()
            .find(|s| s.name == r.source_name)
            .and_then(|s| s.options.iter().find(|o| o.id == r.option_id))
            .is_some_and(|o| o.values.is_some())
    });
    for bg in &mut setup.backgrounds {
        if let Some(refs) = raw.backgrounds.get(&bg.owner) {
            for family in &mut bg.families {
                let names = family
                    .detector_indices
                    .iter()
                    .map(|i| {
                        setup
                            .detectors
                            .get(*i)
                            .cloned()
                            .ok_or("Invalid native alternative detector index")
                    })
                    .collect::<Result<Vec<_>, _>>()?;
                family.values = crate::native_af::background_values(refs, &bg.owner, &names)?;
                family.unavailable_reason = None;
            }
        }
    }
    setup.native_calibration = Some(raw);
    Ok(())
}

/// Opening the editor adapts disposable copies of every alternative. It must
/// not mutate accepted references or the persisted alternative gain basis.
pub(crate) fn editor_snapshot(
    setup: &FrozenReferenceSetup,
) -> Result<FrozenReferenceSetup, String> {
    let Some(context) = &setup.native_calibration else {
        return Ok(setup.clone());
    };
    let Some(alternatives) = &context.alternative_setup else {
        return Ok(setup.clone());
    };
    if let Some(rows) = &context.setup_inventory {
        let prepared = if context.editor_prepared {
            rows.clone()
        } else {
            inventory::prepared(rows, context.recipient.as_ref())?
        };
        let mut out = if context.version == 4 {
            inventory::cache_v4(&prepared, alternatives, &context.vacant_sources)?
        } else {
            inventory::cache(&prepared, alternatives)?
        };
        out.selected = setup.selected.clone();
        out.residual_names = setup.residual_names.clone();
        out.residual_matrix = setup.residual_matrix.clone();
        out.residual_full_matrix = setup.residual_full_matrix;
        return Ok(out);
    }
    let mut out = (**alternatives).clone();
    out.selected = setup.selected.clone();
    out.residual_names = setup.residual_names.clone();
    out.residual_matrix = setup.residual_matrix.clone();
    out.residual_full_matrix = setup.residual_full_matrix;
    let raw = out
        .native_calibration
        .as_mut()
        .ok_or("Native alternative setup authority is missing")?;
    for row in &mut raw.sources {
        row.reference = adapt(&row.reference, context.recipient.as_ref())?;
    }
    for refs in raw.backgrounds.values_mut() {
        *refs = adapt(refs, context.recipient.as_ref())?;
    }
    refresh_raw_options(&mut out)?;
    Ok(out)
}

/// Source Apply stores the adapted editor inventory, then assembles selected
/// rows into the accepted reference's common gain/QC frame.
pub(crate) fn commit_editor_setup(setup: &mut FrozenReferenceSetup) -> Result<(), String> {
    remove::prepare_editor(setup)?;
    let Some(context) = setup.native_calibration.clone().filter(|c| c.version >= 2) else {
        return Ok(());
    };
    if context.recipient.is_some() && context.assembly_qc.is_none() {
        return Err("Native source editing requires recorded raw acquisition QC evidence".into());
    }
    let mut staged = editor_snapshot(setup)?;
    let prepared_inventory = context
        .setup_inventory
        .as_ref()
        .map(|rows| {
            if context.editor_prepared {
                let mut rows = rows.clone();
                inventory::save_emissions(&mut rows)?;
                Ok(rows)
            } else {
                inventory::prepared_for_apply(rows, context.recipient.as_ref())
            }
        })
        .transpose()?;
    let alternative_setup = Box::new(staged.clone());
    let raw = staged.native_calibration.as_mut().unwrap();
    if let Some(mut common) = context.recipient.clone() {
        // CreateRefSpectras starts from the accepted reference's outer gain
        // frame, which may differ from acquisition after native no-op gates.
        let template = if let Some(template) = &context.editor_template {
            Some((**template).clone())
        } else if let Some(template) = &context.accepted_template {
            Some(adapt(template, context.recipient.as_ref())?)
        } else {
            context
                .sources
                .first()
                .map(|r| adapt(&r.reference, context.recipient.as_ref()))
                .transpose()?
        };
        if let Some(template) = &template {
            common.gains.linear_gain = match template.calibration.linear_gain {
                SavedField::Decoded { value } => value,
                _ => return Err("Native accepted gain mode is unavailable".into()),
            };
            common.gains.channel_gains = qc(&template.calibration.channel_gains)?;
        }
        if let Some((height, area)) = &context.assembly_qc {
            common.gains.height_qc = height.clone();
            common.gains.area_qc = area.clone();
        }
        // Native CreateRefSpectras uses the first nonempty setup QC per pulse
        // when the acquired sample carries no effective QC coefficients.
        if common.gains.height_qc.is_none() && common.gains.area_qc.is_none() {
            for height in [true, false] {
                let first = if let Some(rows) = &prepared_inventory {
                    inventory::first_qc(rows, height)?
                } else {
                    raw.sources
                        .iter()
                        .filter_map(|row| {
                            let pulse = if height {
                                &row.reference.height
                            } else {
                                &row.reference.area
                            };
                            pulse.as_ref().and_then(|p| {
                                match &p.channel_parameter_qc_gain_coefficients {
                                    SavedField::Decoded { value } if !value.is_empty() => {
                                        Some(value.clone())
                                    }
                                    _ => None,
                                }
                            })
                        })
                        .next()
                };
                let retained = if prepared_inventory.is_some() && first.is_none() {
                    template
                        .as_ref()
                        .and_then(|r| {
                            if height {
                                r.height.as_ref()
                            } else {
                                r.area.as_ref()
                            }
                        })
                        .map(|p| qc(&p.channel_parameter_qc_gain_coefficients))
                        .transpose()?
                        .flatten()
                } else {
                    None
                };
                if height {
                    common.gains.height_qc = first.or(retained);
                } else {
                    common.gains.area_qc = first.or(retained);
                }
            }
        }
        for row in &mut raw.sources {
            row.reference =
                crate::spectral_native_projection::adapt(row.reference.clone(), &common)?;
            if let Some(template) = &template {
                row.reference.calibration = template.calibration.clone();
                for (pulse, value) in [
                    (&mut row.reference.height, &common.gains.height_qc),
                    (&mut row.reference.area, &common.gains.area_qc),
                ] {
                    if let Some(pulse) = pulse {
                        pulse.channel_parameter_qc_gain_coefficients = value
                            .clone()
                            .map_or(SavedField::Null, |value| SavedField::Decoded { value });
                    }
                }
            }
        }
        // AddBackgroundSpectra copies the editor's background values directly;
        // only dye/AF rows receive the second common-frame gain conversion.
        for refs in raw.backgrounds.values_mut() {
            if let Some(template) = &template {
                refs.calibration = template.calibration.clone();
            }
            for (pulse, value) in [
                (&mut refs.height, &common.gains.height_qc),
                (&mut refs.area, &common.gains.area_qc),
            ] {
                if let Some(pulse) = pulse {
                    pulse.channel_parameter_qc_gain_coefficients = value
                        .clone()
                        .map_or(SavedField::Null, |value| SavedField::Decoded { value });
                }
            }
        }
        if context.version == 4 {
            let mut template =
                template.ok_or("Native source removal requires an accepted aggregate template")?;
            for (pulse, value) in [
                (&mut template.height, &common.gains.height_qc),
                (&mut template.area, &common.gains.area_qc),
            ] {
                if let Some(pulse) = pulse {
                    pulse.channel_parameter_qc_gain_coefficients = value
                        .clone()
                        .map_or(SavedField::Null, |value| SavedField::Decoded { value });
                }
            }
            raw.accepted_template = Some(template);
        }
    }
    if let Some(rows) = &prepared_inventory {
        inventory::omit_unselected_unstained(rows, raw);
    }
    refresh_raw_options(&mut staged)?;
    let raw = staged.native_calibration.as_mut().unwrap();
    raw.version = context.version;
    // Already assembled in its accepted frame: recipient remains acquisition
    // authority, but subsequent effective replay must be a no-op.
    raw.recipient = context.recipient;
    raw.recipient_provenance = context.recipient_provenance;
    raw.alternative_setup = Some(alternative_setup);
    raw.assembly_qc = context.assembly_qc;
    raw.setup_inventory = prepared_inventory;
    if context.version == 4 && raw.accepted_template.is_none() {
        raw.accepted_template = context.accepted_template;
    }
    raw.vacant_sources = context.vacant_sources;
    raw.editor_prepared = context.editor_prepared;
    raw.editor_template = context.editor_template;
    *setup = staged;
    remove::update_template(setup, None)?;
    Ok(())
}

pub(crate) fn sync_inventory_selection(
    setup: &mut FrozenReferenceSetup,
    changed: &BTreeMap<String, SourceSelection>,
) -> Result<(), String> {
    let Some(mut context) = setup.native_calibration.take() else {
        return Ok(());
    };
    if let Some(rows) = &mut context.setup_inventory {
        inventory::select(rows, changed, setup)?;
    }
    setup.native_calibration = Some(context);
    Ok(())
}

pub(crate) fn refresh_inventory_cache(setup: &mut FrozenReferenceSetup) -> Result<(), String> {
    let Some(context) = &mut setup.native_calibration else {
        return Ok(());
    };
    if let (Some(rows), Some(cache)) = (&context.setup_inventory, &mut context.alternative_setup) {
        **cache = if context.version == 4 {
            inventory::cache_v4(rows, cache, &context.vacant_sources)?
        } else {
            inventory::cache(rows, cache)?
        };
    }
    Ok(())
}

impl Session {
    pub(crate) fn capture_native_calibration(
        &self,
        cfg: &SpecimenConfig,
        target: &Sample,
        candidates: &[CompensationSnapshot],
        frozen: &FrozenReferenceSetup,
    ) -> Result<Option<NativeFrozenCalibration>, String> {
        let Some(native) = &cfg.native_projection else {
            return Ok(None);
        };
        let mut sources = Vec::new();
        let mut alternatives = Vec::new();
        let mut unadapted_alternatives = Vec::new();
        let source_context = target
            .native_acquisition
            .as_ref()
            .map(|a| a.resolve(&frozen.detectors))
            .transpose()?
            .or_else(|| native.recipients.get(&target.id).cloned())
            .unwrap_or_else(|| native.common.clone());
        for source in &frozen.sources {
            let detectors: Vec<_> = cfg
                .detectors
                .iter()
                .filter(|d| d.ends_with("-H") == source.name.ends_with("-H"))
                .cloned()
                .collect();
            for option in &source.options {
                if option.values.is_none() {
                    continue;
                }
                let edited = match &option.origin {
                    SourceSelection::OwnerBaseline => None,
                    SourceSelection::Library { setup_id } => {
                        let entry = &cfg
                            .local_library
                            .iter()
                            .find(|l| &l.setup_id == setup_id)
                            .ok_or("Native library snapshot is missing")?
                            .entry;
                        let row = entry
                            .spectra
                            .iter()
                            .find(|r| r.source.name == source.name)
                            .ok_or("Native library source is missing")?;
                        Some((entry.detectors.clone(), row.values.clone()))
                    }
                    SourceSelection::Control { sample_id } => {
                        let sample = self
                            .samples
                            .iter()
                            .find(|s| &s.id == sample_id)
                            .ok_or("Native donor sample is missing")?;
                        let model = candidates
                            .iter()
                            .find(|s| &s.sample_id == sample_id)
                            .and_then(|s| s.spectral.as_ref())
                            .and_then(|s| s.source_model.as_ref())
                            .ok_or("Native donor source model is missing")?;
                        let col = model
                            .source_channels
                            .as_ref()
                            .and_then(|c| c.iter().position(|c| c.name == source.name))
                            .ok_or("Native donor source identity is missing")?;
                        let values = detectors
                            .iter()
                            .map(|name| {
                                let raw = sample
                                    .base_data()
                                    .channels
                                    .iter()
                                    .position(|c| &c.name == name)
                                    .ok_or("Native donor detector is missing")?;
                                let row = model
                                    .channels
                                    .iter()
                                    .position(|i| *i == raw)
                                    .ok_or("Native donor model detector is missing")?;
                                Ok(model.matrix[row][col])
                            })
                            .collect::<Result<Vec<_>, String>>()?;
                        Some((detectors.clone(), values))
                    }
                };
                let reference = native.reference_for_column(
                    &option.origin,
                    &source.name,
                    edited.as_ref().map(|(n, v)| (n.as_slice(), v.as_slice())),
                    Some(&target.id),
                    false,
                )?;
                let raw = native.setup_reference_for_column(
                    &option.origin,
                    &source.name,
                    edited.as_ref().map(|(n, v)| (n.as_slice(), v.as_slice())),
                )?;
                // Native copies from a control use that control's acquired gain
                // frame, preserving donor QC fallback and outer reference data.
                let mut gain_context = source_context.clone();
                gain_context.lasers = crate::ncf_spectral_transition::SavedLaserTarget {
                    laser_powers: qc(&raw.calibration.laser_powers)?,
                    laser_power_percentages: qc(&raw.calibration.laser_power_percentages)?,
                };
                let alternative = adapt(&raw, Some(&gain_context))?;
                unadapted_alternatives.push(NativeFrozenSource {
                    source_name: source.name.clone(),
                    option_id: option.id.clone(),
                    reference: raw,
                });
                alternatives.push(NativeFrozenSource {
                    source_name: source.name.clone(),
                    option_id: option.id.clone(),
                    reference: alternative,
                });
                sources.push(NativeFrozenSource {
                    source_name: source.name.clone(),
                    option_id: option.id.clone(),
                    reference,
                });
            }
        }
        let mut backgrounds = BTreeMap::new();
        for bg in &frozen.backgrounds {
            let refs = crate::spectral_native_projection::adapt(
                native.owner_reference.clone(),
                native
                    .recipients
                    .get(&target.id)
                    .ok_or("Native recipient acquisition context is missing")?,
            )?;
            backgrounds.insert(bg.owner.clone(), refs);
        }
        let mut alternative_setup = frozen.clone();
        alternative_setup.native_calibration = Some(NativeFrozenCalibration {
            version: 1,
            sources: alternatives,
            backgrounds: backgrounds.clone(),
            recipient: None,
            recipient_provenance: None,
            alternative_setup: None,
            assembly_qc: None,
            setup_inventory: None,
            accepted_template: None,
            vacant_sources: vec![],
            editor_prepared: false,
            editor_template: None,
        });
        refresh_raw_options(&mut alternative_setup)?;
        let setup_inventory = inventory::capture(
            cfg,
            frozen,
            &unadapted_alternatives,
            &source_context,
            &target.id,
        )?;
        if let Some(rows) = &setup_inventory {
            alternative_setup = inventory::cache(rows, &alternative_setup)?;
        }
        Ok(Some(NativeFrozenCalibration {
            version: if setup_inventory.is_some() { 3 } else { 2 },
            sources,
            backgrounds,
            recipient: None,
            recipient_provenance: None,
            alternative_setup: Some(Box::new(alternative_setup)),
            assembly_qc: None,
            setup_inventory,
            accepted_template: None,
            vacant_sources: vec![],
            editor_prepared: false,
            editor_template: None,
        }))
    }

    pub(crate) fn calibrate_native_copy(
        &self,
        target: &Sample,
        change: &mut CompensationSnapshot,
    ) -> Result<bool, String> {
        finish_editor_draft(change);
        let Some(frozen) = change
            .palette
            .as_mut()
            .and_then(|p| p.frozen.as_mut())
            .filter(|f| f.native_calibration.is_some())
        else {
            return Ok(false);
        };
        let acquisition = target
            .native_acquisition
            .as_ref()
            .ok_or("Native copied references require source-bound recipient acquisition")?;
        let recipient = acquisition.resolve(&frozen.detectors)?;
        // Physical channel aliases cannot be inferred from merely equal labels.
        let authority = frozen.native_calibration.as_ref().unwrap();
        for reference in authority
            .sources
            .iter()
            .map(|row| &row.reference)
            .chain(
                authority
                    .setup_inventory
                    .iter()
                    .flatten()
                    .map(|row| &row.reference),
            )
            .chain(authority.accepted_template.iter())
        {
            for pulse in [&reference.height, &reference.area].into_iter().flatten() {
                for (parameter, physical) in pulse.channel_parameters.iter().zip(&pulse.channels) {
                    if frozen.detectors.contains(parameter)
                        && acquisition.detector_channels.get(parameter) != Some(physical)
                    {
                        return Err(
                            "Native recipient physical detector identity is incompatible".into(),
                        );
                    }
                }
            }
        }
        // Onward copy starts from the source's effective native reference frame,
        // retaining any invalidation; it cannot resurrect an earlier raw option.
        if frozen
            .native_calibration
            .as_ref()
            .unwrap()
            .recipient
            .is_some()
        {
            let mut rebased = adapted_snapshot(frozen)?;
            let mut context = frozen.native_calibration.clone().unwrap();
            for row in &mut context.sources {
                row.reference = adapt(&row.reference, context.recipient.as_ref())?;
            }
            context.sources.retain(|row| {
                rebased
                    .sources
                    .iter()
                    .find(|s| s.name == row.source_name)
                    .and_then(|s| s.options.iter().find(|o| o.id == row.option_id))
                    .is_some_and(|o| o.values.is_some())
            });
            for refs in context.backgrounds.values_mut() {
                *refs = adapt(refs, context.recipient.as_ref())?;
            }
            if let Some(template) = &mut context.accepted_template {
                *template = adapt(template, context.recipient.as_ref())?;
            }
            context.recipient = None;
            context.recipient_provenance = None;
            rebased.native_calibration = Some(context);
            *frozen = rebased;
        }
        let context = frozen.native_calibration.as_mut().unwrap();
        if let Some(rows) = &mut context.setup_inventory {
            for row in rows.iter_mut() {
                row.reference = crate::ncf_spectral_transition::validate_lasers(
                    &row.reference,
                    &recipient.lasers,
                )?
                .references;
            }
            let alternatives = context
                .alternative_setup
                .as_mut()
                .ok_or("Native alternative setup cache is missing")?;
            **alternatives = if context.version == 4 {
                inventory::cache_v4(rows, alternatives, &context.vacant_sources)?
            } else {
                inventory::cache(rows, alternatives)?
            };
        } else if let Some(alternatives) = &mut context.alternative_setup {
            let raw = alternatives
                .native_calibration
                .as_mut()
                .ok_or("Native alternative setup authority is missing")?;
            for row in &mut raw.sources {
                row.reference = crate::ncf_spectral_transition::validate_lasers(
                    &row.reference,
                    &recipient.lasers,
                )?
                .references;
            }
            for refs in raw.backgrounds.values_mut() {
                *refs = crate::ncf_spectral_transition::validate_lasers(refs, &recipient.lasers)?
                    .references;
            }
            refresh_raw_options(alternatives)?;
        }
        context.assembly_qc = if context.version >= 2 {
            acquisition.assembly_qc()?
        } else {
            None
        };
        context.recipient = Some(recipient);
        context.recipient_provenance = Some(acquisition.provenance.clone());
        let palette = change.palette.as_mut().unwrap();
        change.model = Some(
            palette
                .frozen
                .as_ref()
                .unwrap()
                .rebuild(palette, change.model.as_ref().unwrap())?,
        );
        palette.set_available(change.model.as_ref().unwrap());
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ncf_spectral::{SavedBackground, SavedReferencePulse, SavedSpectrum};
    use crate::ncf_spectral_calibration::{SavedSpectralCalibration, SavedSpectrumCalibration};
    use crate::ncf_spectral_transition::{SavedGainTarget, SavedLaserTarget};

    pub(super) fn d<T>(value: T) -> SavedField<T> {
        SavedField::Decoded { value }
    }
    pub(super) fn numbers(entries: &[(&str, f64)]) -> BTreeMap<String, f64> {
        entries.iter().map(|(k, v)| ((*k).into(), *v)).collect()
    }
    pub(super) fn refs() -> SavedReferenceSpectra {
        let row = SavedSpectrumCalibration {
            origin_channel_gains: SavedField::Null,
            origin_gain_custom: d(false),
            use_qc_gain_coefficients: d(false),
        };
        SavedReferenceSpectra {
            calibration: SavedSpectralCalibration {
                spectra_normal_to_data_peak: d(false),
                linear_gain: d(true),
                origin_channel_gains: SavedField::Null,
                origin_gain_custom: d(false),
                channel_gains: d(numbers(&[("C1", 100.), ("C2", 100.)])),
                laser_powers: d(numbers(&[("Blue", 20.)])),
                laser_power_percentages: d(numbers(&[("Blue", 50.)])),
            },
            height: Some(SavedReferencePulse {
                channel_parameter_qc_gain_coefficients: SavedField::Null,
                channels: vec!["C1".into(), "C2".into()],
                channel_parameters: vec!["C1-H".into(), "C2-H".into()],
                channel_use_flags: Some(vec![true, true]),
                spectra: vec![SavedSpectrum {
                    calibration: row.clone(),
                    dye: Some("X".into()),
                    parameter: Some("X-H".into()),
                    values: Some(vec![-0.5, 1.]),
                    normalize_channel: Some("C1".into()),
                    emission_channel: None,
                    auto_fluorescence: Some(false),
                    unstained_owner: None,
                    archived_metadata_fields: vec![],
                }],
                backgrounds: vec![SavedBackground {
                    calibration: row,
                    name: Some("Bg-cells".into()),
                    parameter: Some("Bg-cells-H".into()),
                    unstained_owner: Some("cells".into()),
                    values: Some(vec![-2., 3.]),
                    archived_metadata_fields: vec![],
                }],
                archived_metadata_fields: vec![],
            }),
            area: None,
            disabled_dyes: vec![],
            unstained_controls: BTreeMap::from([("cells".into(), 1)]),
            active_unstained_owner: Some("cells".into()),
            archived_metadata_fields: vec![],
        }
    }
    pub(super) fn target() -> NativeSpectralContext {
        NativeSpectralContext {
            gains: SavedGainTarget {
                linear_gain: true,
                channel_gains: Some(numbers(&[("C1", 200.), ("C2", 100.)])),
                height_qc: None,
                area_qc: None,
            },
            lasers: SavedLaserTarget {
                laser_powers: Some(numbers(&[("Blue", 20.)])),
                laser_power_percentages: Some(numbers(&[("Blue", 75.)])),
            },
        }
    }
    #[test]
    fn signed_reference_and_background_are_adapted_before_display_clipping() {
        let input = refs();
        let output = adapt(&input, Some(&target())).unwrap();
        let names = ["C1-H".into(), "C2-H".into()];
        assert_eq!(
            project_reference_column(&input, "X-H", &names).unwrap().0,
            vec![0., 1.]
        );
        // Raw [-.5,1] * [2,1], then divide by fixed C1=-1 => [1,-1].
        assert_eq!(
            output.height.as_ref().unwrap().spectra[0].values,
            Some(vec![1., -1.])
        );
        assert_eq!(
            project_reference_column(&output, "X-H", &names).unwrap().0,
            vec![1., 0.]
        );
        assert_eq!(
            crate::native_af::background_values(&output, "cells", &names).unwrap(),
            Some(vec![-4., 3.])
        );
        assert_eq!(input, refs());
        assert_eq!(
            output.calibration.laser_power_percentages,
            d(numbers(&[("Blue", 75.)]))
        );
    }
    #[test]
    fn laser_invalidation_precedes_gain_and_is_not_resurrected_onward() {
        let mut changed = target();
        changed.lasers.laser_powers = Some(numbers(&[("Blue", 21.)]));
        let cleared = adapt(&refs(), Some(&changed)).unwrap();
        assert!(cleared.height.as_ref().unwrap().spectra.is_empty());
        assert!(cleared.height.as_ref().unwrap().backgrounds.is_empty());
        let onward = adapt(&cleared, Some(&target())).unwrap();
        assert!(onward.height.as_ref().unwrap().spectra.is_empty());
        assert!(onward.height.as_ref().unwrap().backgrounds.is_empty());
    }

    #[test]
    fn both_null_qc_falls_back_but_partial_target_does_not_fill_missing_family() {
        let mut input = refs();
        let h = input.height.as_mut().unwrap();
        h.channel_parameter_qc_gain_coefficients = d(numbers(&[("C1-H", 1.), ("C2-H", 2.)]));
        h.spectra[0].values = Some(vec![1., 0.5]);
        h.spectra[0].calibration.use_qc_gain_coefficients = d(true);
        let mut area = h.clone();
        area.channel_parameters = vec!["C1-A".into(), "C2-A".into()];
        area.channel_parameter_qc_gain_coefficients = d(numbers(&[("C1-A", 3.), ("C2-A", 4.)]));
        area.spectra[0].parameter = Some("X-A".into());
        area.backgrounds.clear();
        input.area = Some(area);
        let fallback = adapt(&input, Some(&target())).unwrap();
        assert_eq!(
            fallback.height.as_ref().unwrap().spectra[0].values,
            Some(vec![1., 0.25])
        );
        assert_eq!(
            fallback.height.as_ref().unwrap().spectra[0]
                .calibration
                .use_qc_gain_coefficients,
            d(true)
        );
        let mut partial = target();
        partial.gains.area_qc = Some(numbers(&[("C1-A", 6.), ("C2-A", 1.)]));
        let output = adapt(&input, Some(&partial)).unwrap();
        assert_eq!(
            output.height.as_ref().unwrap().spectra[0]
                .calibration
                .use_qc_gain_coefficients,
            d(false)
        );
        assert_eq!(
            output.area.as_ref().unwrap().spectra[0].values,
            Some(vec![1., 0.03125])
        );
        assert_eq!(
            output
                .height
                .as_ref()
                .unwrap()
                .channel_parameter_qc_gain_coefficients,
            SavedField::Null
        );
    }

    #[test]
    fn known_nonpositive_and_null_gain_maps_keep_native_reference_numbers() {
        let input = refs();
        let mut recipient = target();
        recipient.lasers.laser_power_percentages = Some(numbers(&[("Blue", 50.)]));
        recipient.gains.channel_gains = Some(numbers(&[("C1", 0.), ("C2", 100.)]));
        assert_eq!(adapt(&input, Some(&recipient)).unwrap(), input);
        recipient.gains.channel_gains = None;
        assert_eq!(adapt(&input, Some(&recipient)).unwrap(), input);
    }
}

#[cfg(test)]
mod lifecycle_tests {
    use super::tests::{d, numbers, refs, target};
    use super::*;
    use crate::{compensation::CompensationState, copy_palette::CompensationPalette};
    use serde_json::json;

    pub(super) fn fixture() -> (FrozenReferenceSetup, CompensationPalette, CompensationState) {
        let mut reference = refs();
        let pulse = reference.height.as_mut().unwrap();
        pulse.spectra[0].values = Some(vec![1., 0.5]);
        pulse.spectra[0].normalize_channel = Some("C1".into());
        pulse.backgrounds.clear();
        reference.unstained_controls.clear();
        reference.active_unstained_owner = None;
        let mut other = reference.clone();
        other.height.as_mut().unwrap().spectra[0].values = Some(vec![1., 0.8]);
        let option = |id: &str, value: f64| {
            json!({"id":id,"title":id,"origin":{"kind":"control","sample_id":id},
            "source":{"name":"X-H","label":"X","range":4096.}, "values":[1.,value],"normalization_index":0,
            "unavailable_reason":null,"provenance":{}})
        };
        let mut setup: FrozenReferenceSetup = serde_json::from_value(json!({
            "detectors":["C1-H","C2-H"],"paired":false,
            "sources":[{"name":"X-H","role":"dye","owner":null,"options":[option("first",0.5),option("second",0.8)]}],
            "backgrounds":[],"selected":{"X-H":"first"},"residual_names":["X-H"],"residual_matrix":[[1.]],"calibration":{}
        })).unwrap();
        let raw = NativeFrozenCalibration {
            version: 1,
            sources: vec![
                NativeFrozenSource {
                    source_name: "X-H".into(),
                    option_id: "first".into(),
                    reference,
                },
                NativeFrozenSource {
                    source_name: "X-H".into(),
                    option_id: "second".into(),
                    reference: other,
                },
            ],
            backgrounds: BTreeMap::new(),
            recipient: None,
            recipient_provenance: None,
            alternative_setup: None,
            assembly_qc: None,
            setup_inventory: None,
            accepted_template: None,
            vacant_sources: vec![],
            editor_prepared: false,
            editor_template: None,
        };
        setup.native_calibration = Some(raw.clone());
        let alternatives = setup.clone();
        let mut accepted = raw;
        accepted.version = 2;
        accepted.alternative_setup = Some(Box::new(alternatives));
        accepted.recipient = Some(target());
        accepted.assembly_qc = Some((None, None));
        setup.native_calibration = Some(accepted);
        let palette: CompensationPalette = serde_json::from_value(json!({"revision":1,
            "origin":{"kind":"sample","id":"s","name":"source"},"owners":[],"dyes":["X-H"],
            "active_owner":null,"disabled_sources":[],"available_sources":["X-H"]}))
        .unwrap();
        let template: CompensationState =
            serde_json::from_value(json!({"channels":[0,1],"method":"wls","weights":[1.,1.],
            "matrix":[[1.],[0.25]],"source_channels":[{"name":"X-H","label":"X","range":4096.}]}))
            .unwrap();
        let model = setup.rebuild(&palette, &template).unwrap();
        (setup, palette, model)
    }

    #[test]
    fn editor_prepares_both_options_without_mutation_and_apply_commits_unselected_gain_frame() {
        let (mut setup, palette, model) = fixture();
        setup.validate(&palette, &model).unwrap();
        let before = setup.clone();
        let editor = editor_snapshot(&setup).unwrap();
        assert_eq!(setup, before);
        assert_eq!(editor.sources[0].options[0].values, Some(vec![1., 0.25]));
        assert_eq!(editor.sources[0].options[1].values, Some(vec![1., 0.4]));
        commit_editor_setup(&mut setup).unwrap();
        let alternatives = setup
            .native_calibration
            .as_ref()
            .unwrap()
            .alternative_setup
            .as_ref()
            .unwrap();
        assert_eq!(
            alternatives.sources[0].options[1].values,
            Some(vec![1., 0.4])
        );
        for row in &alternatives.native_calibration.as_ref().unwrap().sources {
            assert_eq!(
                row.reference.calibration.channel_gains,
                d(numbers(&[("C1", 200.), ("C2", 100.)]))
            );
        }
        setup.selected.insert("X-H".into(), "second".into());
        let updated = setup.rebuild(&palette, &model).unwrap();
        assert_eq!(updated.matrix, vec![vec![1.], vec![0.4]]);
        setup.validate(&palette, &updated).unwrap();
    }

    #[test]
    fn positive_qc_onward_copy_and_source_apply_have_distinct_numeric_frames() {
        let (mut setup, palette, model) = fixture();
        let context = setup.native_calibration.as_mut().unwrap();
        let alternatives = context.alternative_setup.as_mut().unwrap();
        for row in &mut alternatives.native_calibration.as_mut().unwrap().sources {
            let p = row.reference.height.as_mut().unwrap();
            p.channel_parameter_qc_gain_coefficients = d(numbers(&[("C1-H", 1.), ("C2-H", 2.)]));
            p.spectra[0].calibration.use_qc_gain_coefficients = d(true);
        }
        let mut middle = target();
        middle.gains.channel_gains = Some(numbers(&[("C1", 100.), ("C2", 100.)]));
        middle.gains.height_qc = Some(numbers(&[("C1-H", 2.), ("C2-H", 8.)]));
        context.sources = alternatives
            .native_calibration
            .as_ref()
            .unwrap()
            .sources
            .clone();
        for row in &mut context.sources {
            row.reference = adapt(&row.reference, Some(&middle)).unwrap();
        }
        middle.gains.height_qc = None;
        context.recipient = Some(middle);
        refresh_raw_options(&mut setup).unwrap();
        let accepted = setup.rebuild(&palette, &model).unwrap();
        assert_eq!(accepted.matrix, vec![vec![1.], vec![1.]]);
        let before = setup.clone();
        assert_eq!(
            editor_snapshot(&setup).unwrap().sources[0].options[0].values,
            Some(vec![1., 0.5])
        );
        assert_eq!(setup, before);
        commit_editor_setup(&mut setup).unwrap();
        let edited = setup.rebuild(&palette, &model).unwrap();
        assert_eq!(edited.matrix, vec![vec![1.], vec![0.5]]);
        setup.validate(&palette, &edited).unwrap();
    }

    #[test]
    fn nested_alternative_authority_and_dimensions_are_validated() {
        let (setup, palette, model) = fixture();
        for variant in 0..4 {
            let mut bad = setup.clone();
            let alternatives = bad
                .native_calibration
                .as_mut()
                .unwrap()
                .alternative_setup
                .as_mut()
                .unwrap();
            match variant {
                0 => alternatives.detectors[0] = "foreign".into(),
                1 => alternatives.sources[0].options[0]
                    .values
                    .as_mut()
                    .unwrap()
                    .push(3.),
                2 => alternatives.native_calibration.as_mut().unwrap().version = 2,
                _ => alternatives.native_calibration.as_mut().unwrap().recipient = Some(target()),
            }
            assert!(bad.validate(&palette, &model).is_err());
        }
    }
    #[test]
    fn source_apply_copies_editor_background_without_second_common_qc_scaling() {
        let (mut setup, mut palette, model) = fixture();
        let family = crate::frozen_references::FrozenBackgroundFamily {
            detector_indices: vec![0, 1],
            values: Some(vec![2., 3.]),
            unavailable_reason: None,
            use_qc_gain: None,
        };
        let bg = crate::frozen_references::FrozenBackground {
            owner: "cells".into(),
            families: vec![family],
        };
        setup.backgrounds = vec![bg.clone()];
        palette.owners = serde_json::from_value(json!([{"name":"cells","af":[]}])).unwrap();
        palette.active_owner = Some("cells".into());
        let context = setup.native_calibration.as_mut().unwrap();
        let mut background = refs();
        let pulse = background.height.as_mut().unwrap();
        pulse.backgrounds[0].values = Some(vec![2., 3.]);
        pulse.backgrounds[0].calibration.use_qc_gain_coefficients = d(true);
        pulse.channel_parameter_qc_gain_coefficients = d(numbers(&[("C1-H", 2.), ("C2-H", 2.)]));
        context
            .backgrounds
            .insert("cells".into(), background.clone());
        context.recipient.as_mut().unwrap().gains.channel_gains =
            Some(numbers(&[("C1", 100.), ("C2", 100.)]));
        let alternatives = context.alternative_setup.as_mut().unwrap();
        alternatives.backgrounds = vec![bg];
        let raw = alternatives.native_calibration.as_mut().unwrap();
        raw.backgrounds.insert("cells".into(), background);
        for row in &mut raw.sources {
            row.reference
                .height
                .as_mut()
                .unwrap()
                .channel_parameter_qc_gain_coefficients = d(numbers(&[("C1-H", 1.), ("C2-H", 1.)]));
        }
        commit_editor_setup(&mut setup).unwrap();
        let result = setup.rebuild(&palette, &model).unwrap();
        assert_eq!(
            result.spectral_background.as_ref().unwrap().detector_values,
            vec![2., 3.]
        );
        let refs = &setup.native_calibration.as_ref().unwrap().backgrounds["cells"];
        assert_eq!(
            refs.height
                .as_ref()
                .unwrap()
                .channel_parameter_qc_gain_coefficients,
            d(numbers(&[("C1-H", 1.), ("C2-H", 1.)]))
        );
        setup.validate(&palette, &result).unwrap();
    }
}

#[cfg(test)]
#[path = "native_copied_import_tests.rs"]
mod import_tests;
