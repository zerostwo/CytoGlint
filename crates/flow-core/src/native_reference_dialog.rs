//! Read-only reference-page projection. Window opening and temporary source
//! selection use different frames; neither projection publishes scientific state.
use super::*;
use crate::{
    compensation::CompensationState,
    ncf_saved_state::SavedField,
    ncf_spectral::{SavedReferencePulse, SavedReferenceSpectra},
    ncf_spectral_transition::{validate_gains, SavedGainTarget},
    session::Sample,
};
use std::collections::BTreeSet;

#[path = "native_reference_overlay.rs"]
mod overlay;

fn unavailable(reason: &str) -> Value {
    json!({"available":false,"read_only":true,"reason":reason})
}

fn display(
    sources: Vec<String>,
    detectors: Vec<String>,
    matrix: Vec<Vec<f64>>,
    method: &str,
    basis: &str,
) -> Result<Value, String> {
    if matrix.len() != detectors.len()
        || matrix.iter().any(|row| row.len() != sources.len())
        || matrix.iter().flatten().any(|v| !v.is_finite())
    {
        return Err("Native reference display has invalid matrix dimensions or values".into());
    }
    let matrix: Vec<Vec<_>> = matrix
        .into_iter()
        .map(|row| row.into_iter().map(|v| v.max(0.)).collect())
        .collect();
    Ok(
        json!({"available":true,"read_only":true,"source_names":sources,
        "detector_names":detectors,"matrix":matrix,"method":method,"basis":basis,
        "value_unit":"coefficient","value_kind":"display_coefficients",
        "display_scale":100,"force_positive":true,"detector_order":"reference_layout"}),
    )
}

fn accepted(sample: &Sample, model: &CompensationState) -> Result<Value, String> {
    let Some(sources) = &model.source_channels else {
        return Ok(unavailable(
            "Accepted sample reference spectra are unavailable",
        ));
    };
    let detectors = model
        .channels
        .iter()
        .map(|&i| {
            sample
                .original
                .channels
                .get(i)
                .map(|c| c.name.clone())
                .ok_or_else(|| "Accepted reference detector is missing".to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    display(
        sources.iter().map(|c| c.name.clone()).collect(),
        detectors,
        model.matrix.clone(),
        &model.method,
        "accepted_sample",
    )
}

fn from_references(
    refs: &SavedReferenceSpectra,
    method: &str,
    basis: &str,
) -> Result<Value, String> {
    if refs.height.is_none() && refs.area.is_none() {
        return Ok(unavailable("Saved owner reference spectra are unavailable"));
    }
    let mut sources = Vec::new();
    let mut detectors = Vec::new();
    let mut columns: Vec<BTreeMap<String, f64>> = Vec::new();
    for pulse in [&refs.height, &refs.area].into_iter().flatten() {
        if pulse.channels.len() != pulse.channel_parameters.len()
            || pulse
                .channel_use_flags
                .as_ref()
                .is_some_and(|flags| flags.len() != pulse.channels.len())
        {
            return Err("Native reference display detector layout is invalid".into());
        }
        for (i, name) in pulse.channel_parameters.iter().enumerate() {
            if pulse.channel_use_flags.as_ref().is_none_or(|f| f[i]) {
                if detectors.contains(name) {
                    return Err("Native reference display detector identity is duplicated".into());
                }
                detectors.push(name.clone());
            }
        }
        for row in &pulse.spectra {
            let Some(name) = &row.parameter else {
                continue;
            };
            let Some(values) = &row.values else {
                return Ok(unavailable("Saved reference source values are unavailable"));
            };
            if values.is_empty() {
                continue;
            }
            if values.len() != pulse.channels.len() || sources.contains(name) {
                return Err("Native reference display source dimensions are invalid".into());
            }
            sources.push(name.clone());
            columns.push(
                pulse
                    .channel_parameters
                    .iter()
                    .cloned()
                    .zip(values.iter().copied())
                    .collect(),
            );
        }
    }
    let matrix = detectors
        .iter()
        .map(|detector| {
            columns
                .iter()
                // H and A are disjoint reference systems; these cross-family
                // cells are structural zeros, not missing donor measurements.
                .map(|column| column.get(detector).copied().unwrap_or(0.))
                .collect()
        })
        .collect();
    display(sources, detectors, matrix, method, basis)
}

fn qc(pulse: Option<&SavedReferencePulse>) -> Result<Option<BTreeMap<String, f64>>, String> {
    match pulse.map(|p| &p.channel_parameter_qc_gain_coefficients) {
        None | Some(SavedField::Null | SavedField::Missing) => Ok(None),
        Some(SavedField::Decoded { value }) => Ok(Some(value.clone())),
        Some(SavedField::Invalid { error }) => Err(format!("Invalid source QC map: {error}")),
    }
}

fn opening_conversion(
    refs: &SavedReferenceSpectra,
    target: Option<&SavedGainTarget>,
) -> Result<SavedReferenceSpectra, String> {
    let Some(target) = target else {
        return Ok(refs.clone());
    };
    let mut target = target.clone();
    if target.height_qc.is_none() && target.area_qc.is_none() {
        target.height_qc = qc(refs.height.as_ref())?;
        target.area_qc = qc(refs.area.as_ref())?;
    }
    Ok(validate_gains(refs, &target)?.references)
}

fn current_control_refs(
    sample: &Sample,
    refs: &SavedReferenceSpectra,
) -> Result<SavedReferenceSpectra, String> {
    let mut refs = refs.clone();
    let model = sample
        .spectral_control
        .as_ref()
        .and_then(|c| c.source_model.as_ref())
        .ok_or("Native reference control local model is missing")?;
    let outputs = model
        .source_channels
        .as_ref()
        .ok_or("Native reference control local source domain is missing")?;
    for pulse in [&mut refs.height, &mut refs.area].into_iter().flatten() {
        for spectrum in &mut pulse.spectra {
            let Some(col) = outputs
                .iter()
                .position(|c| Some(&c.name) == spectrum.parameter.as_ref())
            else {
                continue;
            };
            let Some(values) = &mut spectrum.values else {
                continue;
            };
            for (i, name) in pulse.channel_parameters.iter().enumerate() {
                let Some(row) = model
                    .channels
                    .iter()
                    .position(|&index| sample.original.channels[index].name == *name)
                else {
                    continue;
                };
                let old = values
                    .get_mut(i)
                    .ok_or("Native reference source dimensions differ")?;
                let value = model.matrix[row][col];
                // An unchanged effective cell must not erase negative archived
                // values before opening gain/QC adaptation.
                if value != old.max(0.) {
                    *old = value;
                }
            }
        }
    }
    Ok(refs)
}

fn add_source(
    draft: &mut SavedReferenceSpectra,
    donor: &SavedReferenceSpectra,
    source: &str,
) -> Result<(), String> {
    for (target, input) in [
        (&mut draft.height, &donor.height),
        (&mut draft.area, &donor.area),
    ] {
        let (Some(target), Some(input)) = (target, input) else {
            continue;
        };
        let Some(row) = input
            .spectra
            .iter()
            .find(|row| row.parameter.as_deref() == Some(source))
        else {
            continue;
        };
        if input.channels != target.channels {
            return Err(
                "Native reference draft requires matching physical channel sequences".into(),
            );
        }
        crate::native_af::insert_reference_row(target, row.clone());
    }
    Ok(())
}

impl Session {
    pub(super) fn native_dialog_reference(
        &self,
        old: &SpectralSpecimen,
        scope: &NativeDialogScope,
        dialog: &DialogDraft,
        allow_gains: bool,
    ) -> Result<Value, String> {
        let mut reference = self.native_dialog_reference_values(old, scope, dialog, allow_gains)?;
        if reference["available"] == true {
            reference["overlay"] =
                self.native_reference_overlay(old, scope, dialog, allow_gains, &reference);
        }
        Ok(reference)
    }

    fn native_dialog_reference_values(
        &self,
        old: &SpectralSpecimen,
        scope: &NativeDialogScope,
        dialog: &DialogDraft,
        allow_gains: bool,
    ) -> Result<Value, String> {
        let Some(native) = &old.config.native_projection else {
            return Ok(unavailable("Native reference metadata are unavailable"));
        };
        let method = match scope {
            NativeDialogScope::Specimen => old.config.solver.method.as_str(),
            NativeDialogScope::Control { sample_id } => {
                let Some(sample) = self.samples.iter().find(|s| &s.id == sample_id) else {
                    return Err("Native reference sample is missing".into());
                };
                let Some(model) = &sample.compensation_state else {
                    return Ok(unavailable(
                        "Accepted sample reference spectra are unavailable",
                    ));
                };
                if !dialog.source_changed() {
                    return accepted(sample, model);
                }
                model.method.as_str()
            }
        };
        if !dialog.source_changed() {
            return from_references(&native.owner_reference, method, "accepted_owner");
        }
        if [&native.owner_reference.height, &native.owner_reference.area]
            .into_iter()
            .flatten()
            .any(|pulse| pulse.channels.is_empty())
            && !dialog.config.sources.is_empty()
        {
            // A source Apply can recover an emptied owner's instrument layout
            // from acquisition metadata. That later layout is not evidence for
            // the reference page's pre-Apply accepted shell.
            return Ok(unavailable(
                "Temporary reference display requires an accepted physical detector layout",
            ));
        }
        let ctx = native
            .rebuild
            .as_ref()
            .ok_or("Native reference draft requires the acquisition context")?;
        let target = match scope {
            NativeDialogScope::Specimen => &ctx.first_acquired.gains,
            NativeDialogScope::Control { sample_id } => {
                &ctx.acquired_recipients
                    .get(sample_id)
                    .ok_or("Native reference draft requires the target acquisition context")?
                    .gains
            }
        };
        let mut controls = BTreeMap::new();
        for (id, refs) in &native.sources {
            let sample = self
                .samples
                .iter()
                .find(|s| &s.id == id)
                .ok_or("Native reference control sample is missing")?;
            let refs = if crate::native_af::profile(&old.config)
                .and_then(|p| p.control(id))
                .is_some_and(|r| r.af_sources.is_empty())
            {
                refs.clone()
            } else {
                current_control_refs(sample, refs)?
            };
            controls.insert(
                id.clone(),
                opening_conversion(&refs, allow_gains.then_some(target))?,
            );
        }
        let mut libraries = BTreeMap::new();
        for (id, refs) in &native.libraries {
            libraries.insert(
                id.clone(),
                opening_conversion(refs, allow_gains.then_some(target))?,
            );
        }
        // The initial accepted sample has the same physical reference layout,
        // but may retain a different active detector mask from the owner.
        let mut draft = native.owner_reference.clone();
        if let NativeDialogScope::Control { sample_id } = scope {
            let sample = self.samples.iter().find(|s| &s.id == sample_id).unwrap();
            let model = sample.compensation_state.as_ref().unwrap();
            let active: BTreeSet<_> = model
                .channels
                .iter()
                .map(|&i| sample.original.channels[i].name.as_str())
                .collect();
            for pulse in [&mut draft.height, &mut draft.area].into_iter().flatten() {
                pulse.channel_use_flags = Some(
                    pulse
                        .channel_parameters
                        .iter()
                        .map(|n| active.contains(n.as_str()))
                        .collect(),
                );
            }
        }
        for pulse in [&mut draft.height, &mut draft.area].into_iter().flatten() {
            pulse.spectra.clear();
            pulse.backgrounds.clear();
        }
        let registry = dialog
            .config
            .native_projection
            .as_ref()
            .unwrap()
            .rebuild
            .as_ref()
            .unwrap()
            .source_registry
            .as_ref()
            .unwrap();
        let original_registry = control::registry(old)?;
        // Retain the window's original VM order, not final Apply's regrouped IDs.
        for id in &original_registry.sample_order {
            if let Some(row) = registry
                .controls
                .iter()
                .find(|r| &r.sample_id == id && r.selected)
            {
                let donor = controls
                    .get(id)
                    .ok_or("Native reference control metadata are missing")?;
                for source in &row.sources {
                    add_source(&mut draft, donor, source)?;
                }
            }
        }
        if let Some(profile) = crate::native_af::profile(&old.config) {
            for row in profile.unstained_controls.iter().filter(|r| r.selected) {
                let donor = controls
                    .get(&row.sample_id)
                    .ok_or("Native unstained display source is missing")?;
                for source in &row.af_sources {
                    add_source(&mut draft, donor, source)?;
                }
            }
        }
        for original in &original_registry.libraries {
            if let Some(row) = registry
                .libraries
                .iter()
                .find(|r| r.group_id == original.group_id && r.selected)
            {
                for (source, id) in &row.sources {
                    let donor = libraries
                        .get(id)
                        .ok_or("Native reference library metadata are missing")?;
                    add_source(&mut draft, donor, source)?;
                }
            }
        }
        if let NativeDialogScope::Control { sample_id } = scope {
            if crate::native_af::profile(&old.config)
                .and_then(|p| p.control(sample_id))
                .is_some()
            {
                return from_references(&draft, method, "temporary_sources");
            }
            let own = control::row(registry, sample_id)?;
            let member = dialog
                .config
                .members
                .iter()
                .find(|m| &m.sample_id == sample_id)
                .ok_or("Native reference target member is missing")?;
            for pulse in [&mut draft.height, &mut draft.area].into_iter().flatten() {
                pulse.spectra.retain(|r| r.dye.as_deref() != Some(&own.dye));
            }
            for source in &own.sources {
                let selection = member
                    .overrides
                    .iter()
                    .find(|o| &o.source_name == source)
                    .map(|o| o.selection.clone())
                    .or_else(|| {
                        member
                            .implicit_self_sources
                            .then(|| SourceSelection::Control {
                                sample_id: sample_id.clone(),
                            })
                    });
                let donor = match selection {
                    Some(SourceSelection::Control { sample_id }) => controls.get(&sample_id),
                    Some(SourceSelection::Library { setup_id }) => libraries.get(&setup_id),
                    _ => None,
                };
                if let Some(donor) = donor {
                    add_source(&mut draft, donor, source)?;
                }
            }
        }
        from_references(&draft, method, "temporary_sources")
    }
}
