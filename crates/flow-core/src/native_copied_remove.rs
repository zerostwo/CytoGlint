//! Normal copied-source removal. Declarations, the complete editor inventory,
//! accepted aggregate and nonempty residual domain have separate lifetimes.
use super::{
    inventory::{self, NativeSetupIdentity, NativeSetupRow},
    NativeFrozenCalibration,
};
use crate::{
    compensation_session::CompensationSnapshot,
    copy_palette::CompensationPalette,
    frozen_references::{FrozenOption, FrozenReferenceSetup},
    native_owner_residual::NativeOwnerResidual,
    ncf_saved_state::SavedField,
    ncf_spectral::{SavedReferenceSpectra, SavedSpectrum},
    session::Session,
    spectral_specimen::{SourceRole, SourceSelection},
};
use std::collections::BTreeSet;

pub(super) const VACANT_ID: &str = "native:vacant";
fn vacant_option() -> FrozenOption {
    FrozenOption {
        id: VACANT_ID.into(),
        title: "No remaining reference source".into(),
        origin: SourceSelection::OwnerBaseline,
        source: None,
        values: None,
        normalization_index: None,
        unavailable_reason: None,
        provenance: serde_json::json!({"kind":"native_vacant_declaration","version":1}),
        adaptation: None,
    }
}

pub(super) fn validate_vacant(
    setup: &FrozenReferenceSetup,
    rows: &[NativeSetupRow],
    vacant: &[String],
) -> Result<(), String> {
    let canonical: Vec<_> = setup
        .sources
        .iter()
        .filter(|s| vacant.contains(&s.name))
        .map(|s| s.name.clone())
        .collect();
    if canonical != vacant || vacant.iter().collect::<BTreeSet<_>>().len() != vacant.len() {
        return Err("Native vacant declarations have invalid identities or order".into());
    }
    for source in &setup.sources {
        let marked = source
            .options
            .iter()
            .any(|o| o.id == VACANT_ID || o.provenance["kind"] == "native_vacant_declaration");
        if vacant.contains(&source.name) {
            if source.role != SourceRole::Dye
                || source.owner.is_some()
                || source.options != [vacant_option()]
                || setup.selected.get(&source.name).map(String::as_str) != Some(VACANT_ID)
                || rows
                    .iter()
                    .any(|r| r.bindings.iter().any(|b| b.source_name == source.name))
            {
                return Err(
                    "Native vacant declaration is not a strict empty ordinary source".into(),
                );
            }
        } else if marked {
            return Err("Native vacant option lacks an explicit vacant declaration".into());
        }
    }
    Ok(())
}

/// v3 retained an accepted frame on each raw authority, but no independent
/// aggregate. Migration is sound only where those outer facts agree.
fn coherent_frame(a: &SavedReferenceSpectra, b: &SavedReferenceSpectra) -> bool {
    a.calibration == b.calibration
        && [(&a.height, &b.height), (&a.area, &b.area)]
            .into_iter()
            .all(|(a, b)| match (a, b) {
                (Some(a), Some(b)) => {
                    a.channels == b.channels
                        && a.channel_parameters == b.channel_parameters
                        && a.channel_use_flags == b.channel_use_flags
                        && a.channel_parameter_qc_gain_coefficients
                            == b.channel_parameter_qc_gain_coefficients
                }
                (None, None) => true,
                _ => false,
            })
}

pub(crate) fn nonempty(reference: &SavedReferenceSpectra) -> bool {
    [&reference.height, &reference.area]
        .into_iter()
        .flatten()
        .any(|p| {
            !p.channels.is_empty()
                && !p.channel_parameters.is_empty()
                && (p
                    .spectra
                    .iter()
                    .any(|s| s.values.as_ref().is_some_and(|v| !v.is_empty()))
                    || p.backgrounds
                        .iter()
                        .any(|s| s.values.as_ref().is_some_and(|v| !v.is_empty())))
        })
}

fn validate_template_metadata(reference: &SavedReferenceSpectra) -> Result<(), String> {
    super::validate_signed_layout(reference)?;
    let finite = |field: &SavedField<std::collections::BTreeMap<String, f64>>| match field {
        SavedField::Decoded { value } => {
            value.len() <= 10000
                && value
                    .iter()
                    .all(|(key, value)| !key.is_empty() && value.is_finite())
        }
        _ => true,
    };
    let c = &reference.calibration;
    if [
        &c.laser_powers,
        &c.laser_power_percentages,
        &c.origin_channel_gains,
        &c.channel_gains,
    ]
    .into_iter()
    .any(|v| !finite(v))
    {
        return Err("Native accepted template calibration values are invalid".into());
    }
    for pulse in [&reference.height, &reference.area].into_iter().flatten() {
        if !finite(&pulse.channel_parameter_qc_gain_coefficients)
            || pulse
                .channel_use_flags
                .as_ref()
                .is_some_and(|v| v.len() != pulse.channels.len())
            || pulse
                .channels
                .iter()
                .chain(&pulse.channel_parameters)
                .any(String::is_empty)
            || pulse
                .spectra
                .iter()
                .map(|s| &s.calibration)
                .chain(pulse.backgrounds.iter().map(|s| &s.calibration))
                .any(|c| !finite(&c.origin_channel_gains))
        {
            return Err("Native accepted template pulse metadata is invalid".into());
        }
    }
    if !nonempty(reference)
        && (c.linear_gain != SavedField::Decoded { value: false }
            || c.origin_gain_custom != SavedField::Decoded { value: false }
            || c.origin_channel_gains != SavedField::Null
            || c.channel_gains != SavedField::Null)
    {
        return Err("Native empty accepted template must clear gain calibration".into());
    }
    Ok(())
}

/// Reconstitute selected aggregate data from accepted raw authorities, not an
/// arbitrary donor's spectra. Template-only metadata is retained independently.
pub(crate) fn aggregate(
    setup: &FrozenReferenceSetup,
    seed: Option<&SavedReferenceSpectra>,
) -> Result<SavedReferenceSpectra, String> {
    let context = setup
        .native_calibration
        .as_ref()
        .ok_or("Native copied reference context is missing")?;
    let seed = seed
        .or(context.accepted_template.as_ref())
        .or_else(|| context.sources.first().map(|r| &r.reference))
        .or_else(|| context.backgrounds.values().next())
        .ok_or("Native source removal requires an accepted aggregate template")?;
    if context.version < 4
        && context
            .sources
            .iter()
            .map(|r| &r.reference)
            .chain(context.backgrounds.values())
            .any(|r| !coherent_frame(seed, r))
    {
        return Err("Native historical accepted aggregate frame is ambiguous".into());
    }
    let mut result = seed.clone();
    result.unstained_controls.clear();
    for pulse in [&mut result.height, &mut result.area].into_iter().flatten() {
        pulse.spectra.clear();
        pulse.backgrounds.clear();
    }
    for source in &setup.sources {
        let id = setup
            .selected
            .get(&source.name)
            .ok_or("Frozen source selection is missing")?;
        let raw = context
            .sources
            .iter()
            .find(|r| r.source_name == source.name && &r.option_id == id);
        for height in [true, false] {
            if source.name.ends_with("-H") != height {
                continue;
            }
            let target = if height {
                &mut result.height
            } else {
                &mut result.area
            };
            let Some(target) = target else { continue };
            let spectrum = raw
                .and_then(|r| {
                    if height {
                        r.reference.height.as_ref()
                    } else {
                        r.reference.area.as_ref()
                    }
                })
                .and_then(|p| {
                    p.spectra
                        .iter()
                        .find(|s| s.parameter.as_ref() == Some(&source.name))
                })
                .cloned();
            if let Some(spectrum) = spectrum {
                target.spectra.push(spectrum);
            } else {
                let prior = if height {
                    seed.height.as_ref()
                } else {
                    seed.area.as_ref()
                }
                .and_then(|p| {
                    p.spectra
                        .iter()
                        .find(|s| s.parameter.as_ref() == Some(&source.name))
                });
                target.spectra.push(SavedSpectrum {
                    calibration: crate::ncf_spectral_calibration::SavedSpectrumCalibration {
                        origin_channel_gains: SavedField::Null,
                        origin_gain_custom: SavedField::Decoded { value: false },
                        use_qc_gain_coefficients: SavedField::Decoded { value: false },
                    },
                    dye: prior.and_then(|s| s.dye.clone()).or_else(|| {
                        Some(
                            source
                                .name
                                .strip_suffix("-H")
                                .or_else(|| source.name.strip_suffix("-A"))
                                .unwrap_or(&source.name)
                                .into(),
                        )
                    }),
                    parameter: Some(source.name.clone()),
                    values: None,
                    normalize_channel: None,
                    emission_channel: None,
                    auto_fluorescence: Some(source.role == SourceRole::Af),
                    unstained_owner: source.owner.clone(),
                    archived_metadata_fields: vec![],
                });
            }
        }
    }
    for background in &setup.backgrounds {
        if let Some(raw) = context.backgrounds.get(&background.owner) {
            if let Some(kind) = raw.unstained_controls.get(&background.owner) {
                result
                    .unstained_controls
                    .insert(background.owner.clone(), *kind);
            }
            for height in [true, false] {
                let from = if height { &raw.height } else { &raw.area };
                let to = if height {
                    &mut result.height
                } else {
                    &mut result.area
                };
                if let (Some(from), Some(to)) = (from, to) {
                    to.backgrounds.extend(
                        from.backgrounds
                            .iter()
                            .filter(|b| b.unstained_owner.as_ref() == Some(&background.owner))
                            .cloned(),
                    );
                }
            }
        }
    }
    if result
        .active_unstained_owner
        .as_ref()
        .is_some_and(|o| !result.unstained_controls.contains_key(o))
    {
        result.active_unstained_owner = None;
    }
    super::validate_signed_layout(&result)?;
    Ok(result)
}

pub(super) fn validate_v4(
    setup: &FrozenReferenceSetup,
    context: &NativeFrozenCalibration,
) -> Result<(), String> {
    let template = context
        .accepted_template
        .as_ref()
        .ok_or("Native v4 copied references require an accepted aggregate template")?;
    validate_template_metadata(template)?;
    validate_vacant(
        setup,
        context
            .setup_inventory
            .as_ref()
            .ok_or("Native complete setup inventory is missing")?,
        &context.vacant_sources,
    )?;
    if aggregate(setup, Some(template))? != *template {
        return Err(
            "Native accepted aggregate template disagrees with selected reference authority".into(),
        );
    }
    Ok(())
}

/// One opening prepares the private master and captures its accepted baseline.
pub(crate) fn prepare_editor(setup: &mut FrozenReferenceSetup) -> Result<(), String> {
    let Some(context) = &setup.native_calibration else {
        return Ok(());
    };
    let Some(rows) = &context.setup_inventory else {
        return Ok(());
    };
    if context.editor_prepared {
        return Ok(());
    }
    let template = super::adapt(&aggregate(setup, None)?, context.recipient.as_ref())?;
    let rows = inventory::prepared_for_apply(rows, context.recipient.as_ref())?;
    let context = setup.native_calibration.as_mut().unwrap();
    context.setup_inventory = Some(rows);
    context.editor_prepared = true;
    context.editor_template = Some(Box::new(template));
    super::refresh_inventory_cache(setup)
}

pub(crate) fn update_template(
    setup: &mut FrozenReferenceSetup,
    palette: Option<&CompensationPalette>,
) -> Result<(), String> {
    if !setup
        .native_calibration
        .as_ref()
        .is_some_and(|c| c.version == 4)
    {
        return Ok(());
    }
    let seed = setup
        .native_calibration
        .as_ref()
        .unwrap()
        .accepted_template
        .clone();
    let mut template = aggregate(setup, seed.as_ref())?;
    // The newly assembled raw sources carry common QC even when the original
    // accepted baseline had a different supplier. Empty assembly keeps the
    // explicitly supplied frame from commit_editor_setup instead.
    if let Some(raw) = setup.native_calibration.as_ref().unwrap().sources.first() {
        template.calibration = raw.reference.calibration.clone();
        for (to, from) in [
            (&mut template.height, &raw.reference.height),
            (&mut template.area, &raw.reference.area),
        ] {
            if let (Some(to), Some(from)) = (to, from) {
                to.channel_parameter_qc_gain_coefficients =
                    from.channel_parameter_qc_gain_coefficients.clone();
            }
        }
    }
    if let Some(palette) = palette {
        template.active_unstained_owner = palette
            .active_owner
            .clone()
            .filter(|o| template.unstained_controls.contains_key(o));
        template.disabled_dyes = palette
            .disabled_sources
            .iter()
            .map(|s| {
                s.strip_suffix("-H")
                    .or_else(|| s.strip_suffix("-A"))
                    .unwrap_or(s)
                    .to_owned()
            })
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
    }
    if !nonempty(&template) {
        template.calibration.linear_gain = SavedField::Decoded { value: false };
        template.calibration.origin_channel_gains = SavedField::Null;
        template.calibration.origin_gain_custom = SavedField::Decoded { value: false };
        template.calibration.channel_gains = SavedField::Null;
    }
    if let Some(recipient) = setup
        .native_calibration
        .as_ref()
        .unwrap()
        .recipient
        .as_ref()
    {
        template = crate::ncf_spectral_transition::validate_lasers(&template, &recipient.lasers)?
            .references;
    }
    setup.native_calibration.as_mut().unwrap().accepted_template = Some(template);
    Ok(())
}

pub(super) fn remove_row(
    setup: &mut FrozenReferenceSetup,
    palette: &mut CompensationPalette,
    identity: &NativeSetupIdentity,
) -> Result<(), String> {
    let context = setup
        .native_calibration
        .as_ref()
        .ok_or("Native source removal requires complete copied setup inventory")?;
    if context.version < 3 {
        return Err("Native source removal requires complete copied setup inventory".into());
    }
    if !context
        .setup_inventory
        .as_ref()
        .is_some_and(|rows| rows.iter().any(|r| &r.identity == identity))
    {
        return Err("Unknown native copied source row".into());
    }
    prepare_editor(setup)?;
    let template = aggregate(setup, None)?;
    let mut context = setup.native_calibration.take().unwrap();
    context.version = 4;
    context.accepted_template = Some(template);
    let rows = context.setup_inventory.as_mut().unwrap();
    let index = rows.iter().position(|r| &r.identity == identity).unwrap();
    let removed = rows.remove(index);
    if removed.selected && !removed.is_unstained {
        if let Some(first) = rows.iter_mut().find(|r| r.dye == removed.dye) {
            first.selected = true;
        }
    }
    if removed.is_unstained {
        setup
            .sources
            .retain(|s| s.owner.as_ref() != Some(&removed.dye));
        setup.backgrounds.retain(|b| b.owner != removed.dye);
        palette.owners.retain(|o| o.name != removed.dye);
        if palette.active_owner.as_ref() == Some(&removed.dye) {
            palette.active_owner = None;
        }
    }
    context.vacant_sources.clear();
    for source in &mut setup.sources {
        source.options.retain(|o| {
            rows.iter().any(|r| {
                r.bindings
                    .iter()
                    .any(|b| b.source_name == source.name && b.option_id == o.id)
            })
        });
        if source.options.is_empty() {
            if source.role != SourceRole::Dye {
                return Err("Native removal cannot retain an ownerless AF source".into());
            }
            source.options = vec![vacant_option()];
            setup.selected.insert(source.name.clone(), VACANT_ID.into());
            context.vacant_sources.push(source.name.clone());
        } else {
            let selected = rows
                .iter()
                .filter(|r| r.selected)
                .flat_map(|r| &r.bindings)
                .find(|b| {
                    b.source_name == source.name
                        && source.options.iter().any(|o| o.id == b.option_id)
                })
                .ok_or("Native removal leaves a retained dye without a selected source")?;
            setup
                .selected
                .insert(source.name.clone(), selected.option_id.clone());
        }
    }
    let names: Vec<_> = setup.sources.iter().map(|s| s.name.clone()).collect();
    setup.selected.retain(|n, _| names.contains(n));
    palette.disabled_sources.retain(|n| names.contains(n));
    let mut residual = NativeOwnerResidual {
        source_names: setup.residual_names.clone(),
        matrix: setup.residual_matrix.clone(),
        full_matrix: setup.residual_full_matrix,
        disabled_parameters: vec![],
        hidden_parameters: vec![],
    };
    let actual: Vec<_> = names
        .iter()
        .filter(|n| !context.vacant_sources.contains(n))
        .cloned()
        .collect();
    residual.adapt_parameter_domain(actual);
    residual.adapt_parameter_domain(names.clone());
    setup.residual_names = names;
    setup.residual_matrix = residual.matrix;
    context.sources.retain(|r| {
        setup
            .sources
            .iter()
            .any(|s| s.name == r.source_name && s.options.iter().any(|o| o.id == r.option_id))
    });
    context
        .backgrounds
        .retain(|o, _| setup.backgrounds.iter().any(|b| &b.owner == o));
    context.alternative_setup = Some(Box::new(inventory::cache_v4(
        rows,
        setup,
        &context.vacant_sources,
    )?));
    setup.native_calibration = Some(context);
    super::commit_editor_setup(setup)?;
    update_template(setup, Some(palette))
}

impl Session {
    pub(crate) fn stage_copied_removal(
        &self,
        sample_id: String,
        identity: NativeSetupIdentity,
        draft: Option<CompensationSnapshot>,
    ) -> Result<CompensationSnapshot, String> {
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == sample_id)
            .ok_or("Sample does not exist")?;
        if sample.is_only_unmixed() {
            return Err("Native source removal requires detector observations".into());
        }
        if sample.spectral_control.is_some() || sample.compensation_source_id.is_some() {
            return Err("Frozen references require an independent sample".into());
        }
        let mut snapshot = draft.unwrap_or_else(|| CompensationSnapshot::from_sample(sample));
        let current = snapshot
            .model
            .as_ref()
            .ok_or("Frozen references require a spectral model")?;
        let mut palette = snapshot
            .palette
            .clone()
            .ok_or("No frozen reference snapshot is available")?;
        let mut frozen = palette
            .frozen
            .take()
            .ok_or("No frozen reference snapshot is available")?;
        frozen.validate(&palette, current)?;
        frozen.validate_basis(current, sample.base_data())?;
        if let Some(full) = snapshot.native_residual_state() {
            frozen.overlay_native_residual(full);
        } else {
            frozen.overlay_residual(current)?;
        }
        remove_row(&mut frozen, &mut palette, &identity)?;
        let model = frozen.rebuild(&palette, current)?;
        model.validate(sample.original.channels.len())?;
        palette.set_available(&model);
        palette.revision = palette
            .revision
            .checked_add(1)
            .ok_or("Copied selection revision exhausted")?;
        palette.frozen = Some(frozen);
        palette.validate(Some(&model))?;
        snapshot.model = Some(model);
        snapshot.palette = Some(palette);
        snapshot.rebuild_native_frozen_state()?;
        Self::protect_copied_model(&mut snapshot, "reference");
        crate::reference_spectra_session::sync_reference_solver(&mut snapshot, sample)?;
        Ok(snapshot)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_copied_calibration::tests::{d, numbers, refs};
    #[test]
    fn independent_template_rejects_nonfinite_gain_qc_and_invalid_flags() {
        let original = refs();
        assert!(validate_template_metadata(&original).is_ok());
        let mut bad = original.clone();
        bad.calibration.channel_gains = d(numbers(&[("C1", f64::INFINITY)]));
        assert!(validate_template_metadata(&bad).is_err());
        let mut bad = original.clone();
        bad.height
            .as_mut()
            .unwrap()
            .channel_parameter_qc_gain_coefficients = d(numbers(&[("C1-H", f64::NAN)]));
        assert!(validate_template_metadata(&bad).is_err());
        let mut bad = original;
        bad.height.as_mut().unwrap().channel_use_flags = Some(vec![true]);
        assert!(validate_template_metadata(&bad).is_err());
    }
    #[test]
    fn empty_template_requires_four_cleared_gain_fields_but_retains_qc() {
        let mut empty = refs();
        let p = empty.height.as_mut().unwrap();
        p.spectra.clear();
        p.backgrounds.clear();
        p.channel_parameter_qc_gain_coefficients = d(numbers(&[("C1-H", 2.), ("C2-H", 3.)]));
        assert!(validate_template_metadata(&empty).is_err());
        empty.calibration.linear_gain = d(false);
        empty.calibration.origin_gain_custom = d(false);
        empty.calibration.channel_gains = SavedField::Null;
        empty.calibration.origin_channel_gains = SavedField::Null;
        assert!(validate_template_metadata(&empty).is_ok());
        for variant in 0..4 {
            let mut bad = empty.clone();
            match variant {
                0 => bad.calibration.linear_gain = d(true),
                1 => bad.calibration.origin_gain_custom = d(true),
                2 => bad.calibration.channel_gains = d(numbers(&[("C1", 100.)])),
                _ => bad.calibration.origin_channel_gains = d(numbers(&[("C1", 100.)])),
            }
            assert!(validate_template_metadata(&bad).is_err());
        }
    }
    #[test]
    fn historical_template_frame_agreement_is_independent_of_signed_spectra() {
        let a = refs();
        let mut b = a.clone();
        b.height.as_mut().unwrap().spectra[0].values = Some(vec![-2., 1.]);
        assert!(coherent_frame(&a, &b));
        b.height
            .as_mut()
            .unwrap()
            .channel_parameter_qc_gain_coefficients = d(numbers(&[("C1-H", 2.)]));
        assert!(!coherent_frame(&a, &b));
    }
}
