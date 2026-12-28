//! Restore archived detector-input reference spectra without fitting new references.
//! The immutable wire tables remain provenance; disabled and missing outputs retain
//! their identities in the frozen palette and residual domain.
use crate::{
    compensation::CompensationState,
    copy_palette::{CompensationPalette, PaletteOrigin, PaletteOriginKind, PaletteOwner},
    fcs_spectral_wire::{self, PulseSpectra, SpectralImportMetadata, SpectralMethod, SpectrumRow},
    frozen_references::{
        FrozenBackground, FrozenBackgroundFamily, FrozenOption, FrozenReferenceSetup, FrozenSource,
    },
    model::{Channel, Dataset},
    spectral_library::Calibration,
    spectral_specimen::{SourceRole, SourceSelection},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug)]
pub struct ImportedSpectralModel {
    pub model: CompensationState,
    pub palette: CompensationPalette,
    pub acquisition: Option<Calibration>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct FrozenFcsCalibration {
    kind: String,
    #[serde(default = "version_one", skip_serializing_if = "is_version_one")]
    version: u32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    references_invalidated: bool,
    source: SpectralImportMetadata,
    reference: Option<Calibration>,
    acquisition: Option<Calibration>,
    adapt_gains: bool,
    provenance: Value,
    diagnostics: Vec<String>,
}

fn version_one() -> u32 {
    1
}
fn is_version_one(version: &u32) -> bool {
    *version == 1
}

pub(crate) fn needs_instrument_contract(setup: &FrozenReferenceSetup) -> bool {
    has_import_context(setup)
        && setup
            .calibration
            .get("version")
            .and_then(Value::as_u64)
            .is_some_and(|v| v >= 2)
}

fn invalidates_references(context: &FrozenFcsCalibration) -> bool {
    let mode_changed = context
        .reference
        .as_ref()
        .zip(context.acquisition.as_ref())
        .is_some_and(|(old, new)| {
            old.gains.is_some() && new.gains.is_some() && old.gain_mode != new.gain_mode
        });
    let old_lasers = context
        .source
        .spectra_info
        .as_ref()
        .and_then(|s| s.laser_powers.as_ref());
    let new_lasers = context
        .acquisition
        .as_ref()
        .and_then(|a| a.laser_powers.as_ref());
    let powers_changed = old_lasers.zip(new_lasers).is_some_and(|(old, new)| {
        new.iter().any(|(name, power)| {
            old.get(name)
                .is_none_or(|previous| (previous - power).abs() > 0.0001)
        })
    });
    mode_changed || powers_changed
}

pub(crate) fn has_import_context(setup: &FrozenReferenceSetup) -> bool {
    setup.calibration.get("kind").and_then(Value::as_str) == Some("fcs_spectral_import")
}

fn context(setup: &FrozenReferenceSetup) -> Result<FrozenFcsCalibration, String> {
    let context: FrozenFcsCalibration = serde_json::from_value(setup.calibration.clone())
        .map_err(|e| format!("Invalid imported spectral calibration: {e}"))?;
    if !matches!(context.version, 1 | 2)
        || (context.version == 1 && context.references_invalidated)
        || context.kind != "fcs_spectral_import"
        || detector_names(&context.source)? != setup.detectors
        || context.source.only_unmixed == Some(true)
        || !matches!(
            context.source.method,
            SpectralMethod::Ls | SpectralMethod::EventWeightedLs
        )
        || setup.calibration_context.is_some()
    {
        return Err("Imported spectral calibration does not match its detector basis".into());
    }
    if fcs_spectral_wire::decode(&context.source.source_keywords)?.as_ref() != Some(&context.source)
        || crate::fcs_spectral_calibration::reference_from_wire(&context.source, &setup.detectors)?
            != context.reference
    {
        return Err(
            "Imported spectral calibration disagrees with its immutable source metadata".into(),
        );
    }
    for basis in [&context.reference, &context.acquisition]
        .into_iter()
        .flatten()
    {
        basis.validate(&setup.detectors)?;
    }
    if context.adapt_gains
        && (context.reference.as_ref().is_none_or(|c| c.gains.is_none())
            || context
                .acquisition
                .as_ref()
                .is_none_or(|c| c.gains.is_none()))
    {
        return Err("Imported spectral gain adaptation requires both numerical gain bases".into());
    }
    let gate_open = context
        .reference
        .as_ref()
        .is_some_and(|c| c.gains.is_some())
        && context
            .acquisition
            .as_ref()
            .is_some_and(|c| c.gains.is_some());
    let changed = match (&context.reference, &context.acquisition) {
        (Some(old), Some(new)) if gate_open => {
            if context.version == 1 && old.gain_mode != new.gain_mode {
                return Err("Changing gain mode invalidates the imported reference".into());
            }
            old.gain_mode != new.gain_mode || old.gains != new.gains || old.qc_gains != new.qc_gains
        }
        _ => false,
    };
    if context.adapt_gains != changed {
        return Err("Imported spectral adaptation gate disagrees with its gain records".into());
    }
    if context.version >= 2 && invalidates_references(&context) && !context.references_invalidated {
        return Err("Imported instrument change requires invalidated references".into());
    }
    Ok(context)
}

/// Reopen and edits may change selection and residual coefficients, never the
/// source vectors or their original normalization/calibration provenance.
pub(crate) fn validate_import_context(setup: &FrozenReferenceSetup) -> Result<(), String> {
    let context = context(setup)?;
    let spectra = context.source.spectra.as_ref().unwrap();
    let mut offset = 0;
    let mut count = 0;
    for pulse in [&spectra.height, &spectra.area] {
        for row in &pulse.spectra.rows {
            let source = setup
                .sources
                .iter()
                .find(|s| s.name == row.parameter)
                .ok_or("Imported reference identity is missing from frozen palette")?;
            if source.options.len() != 1 {
                return Err("Imported references require their exact archived option".into());
            }
            let option = &source.options[0];
            let declared = context
                .source
                .fluorochromes
                .as_ref()
                .and_then(|f| f.rows.iter().find(|d| d.name == row.name));
            let af = declared
                .and_then(|d| d.is_auto_fluor)
                .or(row.is_auto_fluor)
                .unwrap_or(false);
            let owner = if af {
                declared
                    .and_then(|d| d.unstain_name.clone())
                    .or_else(|| row.unstain_name.clone())
            } else {
                None
            };
            if source.role != if af { SourceRole::Af } else { SourceRole::Dye }
                || source.owner != owner
                || option.id != "imported"
                || option.origin
                    != (SourceSelection::Library {
                        setup_id: format!("fcs-source:{}", row.name),
                    })
            {
                return Err(
                    "Imported spectral source role or selection identity was altered".into(),
                );
            }
            let usable = row
                .spectrum
                .as_ref()
                .is_some_and(|v| v.iter().any(|x| *x > 1e-7));
            let expected = if usable {
                let local = row.spectrum.as_ref().unwrap();
                if local.len() != pulse.channel_parameters.len() {
                    return Err("Invalid imported spectrum dimensions".into());
                }
                let mut v = vec![0.; setup.detectors.len()];
                v[offset..offset + local.len()].copy_from_slice(local);
                Some(v)
            } else {
                None
            };
            if option.values != expected
                || option.normalization_index
                    != usable
                        .then(|| normalization_index(row, pulse).map(|i| i + offset))
                        .flatten()
                || option.adaptation.is_some()
                || option.unavailable_reason.is_some()
                || option
                    .source
                    .as_ref()
                    .is_some_and(|s| s.name != row.parameter || s.range != 16_777_216.)
                || option.provenance.get("source")
                    != Some(&serde_json::to_value(row).map_err(|e| e.to_string())?)
            {
                return Err(
                    "Imported reference values must retain their archived source basis".into(),
                );
            }
            count += 1;
        }
        for owner in &setup.backgrounds {
            if pulse.channel_parameters.is_empty() {
                continue;
            }
            let family = owner
                .families
                .iter()
                .find(|f| f.detector_indices.first() == Some(&offset))
                .ok_or("Imported background family is missing")?;
            let row = pulse
                .background
                .rows
                .iter()
                .find(|r| r.unstain_name.as_ref() == Some(&owner.owner));
            if family.detector_indices
                != (offset..offset + pulse.channel_parameters.len()).collect::<Vec<_>>()
                || family.values != row.and_then(|r| r.spectrum.clone())
                || family.use_qc_gain.is_some()
                || family.unavailable_reason.is_some()
            {
                return Err("Imported backgrounds must retain their archived source basis".into());
            }
        }
        offset += pulse.channel_parameters.len();
    }
    if count != setup.sources.len() {
        return Err("Imported reference domain differs from its source tables".into());
    }
    Ok(())
}

/// Materialize a disposable numerical view. Keep every frozen option in its
/// immutable file basis so subsequent recipient changes never compound gains.
pub(crate) fn adapt_frozen(setup: &FrozenReferenceSetup) -> Result<FrozenReferenceSetup, String> {
    validate_import_context(setup)?;
    let context = context(setup)?;
    let mut result = setup.clone();
    if context.references_invalidated {
        for source in &mut result.sources {
            for option in &mut source.options {
                option.values = None;
                option.source = None;
                option.normalization_index = None;
            }
        }
        for owner in &mut result.backgrounds {
            for family in &mut owner.families {
                family.values = None;
            }
        }
        result.calibration = json!({"kind":"resolved_fcs_spectral_import", "nonempty_af":[]});
        return Ok(result);
    }
    let spectra = context.source.spectra.as_ref().unwrap();
    let mut nonempty_af = vec![];
    let mut offset = 0;
    for pulse in [&spectra.height, &spectra.area] {
        for row in &pulse.spectra.rows {
            let source = result
                .sources
                .iter_mut()
                .find(|s| s.name == row.parameter)
                .unwrap();
            let af = source.role == SourceRole::Af;
            let option = &mut source.options[0];
            if !context.adapt_gains {
                if af && row.spectrum.is_some() {
                    nonempty_af.push(row.parameter.clone());
                }
                continue;
            }
            if row.spectrum.is_none() {
                continue;
            }
            let fixed = !af
                && context
                    .source
                    .spectra_info
                    .as_ref()
                    .is_none_or(|i| i.normalize_to_data_peak != Some(true))
                && row
                    .normalize_channel
                    .as_ref()
                    .is_some_and(|n| pulse.channels.contains(n));
            let (values, normalization) = match adapt_row(
                row,
                pulse,
                fixed,
                af,
                false,
                context.reference.as_ref(),
                context.acquisition.as_ref(),
            ) {
                Ok(value) => value,
                Err(error) if error == "Library adaptation produced an invalid normalization" => {
                    option.values = None;
                    option.source = None;
                    option.normalization_index = None;
                    continue;
                }
                Err(error) => return Err(error),
            };
            if af {
                nonempty_af.push(row.parameter.clone());
            }
            if !values.iter().any(|v| *v > 1e-7) {
                option.values = None;
                option.source = None;
                option.normalization_index = None;
                continue;
            }
            let mut full = vec![0.; setup.detectors.len()];
            full[offset..offset + values.len()].copy_from_slice(&values);
            option.values = Some(full);
            if option.source.is_none() {
                option.source = Some(Channel {
                    name: row.parameter.clone(),
                    label: row.display_name.clone().unwrap_or_else(|| row.name.clone()),
                    range: 16_777_216.,
                });
            }
            option.normalization_index = normalization.map(|i| i + offset);
        }
        for owner in &mut result.backgrounds {
            if pulse.channel_parameters.is_empty() {
                continue;
            }
            let family = owner
                .families
                .iter_mut()
                .find(|f| f.detector_indices.first() == Some(&offset))
                .unwrap();
            if let Some(row) = pulse.background.rows.iter().find(|r| {
                context.adapt_gains
                    && r.unstain_name.as_ref() == Some(&owner.owner)
                    && r.spectrum.is_some()
            }) {
                family.values = Some(
                    adapt_row(
                        row,
                        pulse,
                        false,
                        true,
                        true,
                        context.reference.as_ref(),
                        context.acquisition.as_ref(),
                    )?
                    .0,
                );
            }
        }
        offset += pulse.channel_parameters.len();
    }
    result.calibration = json!({"kind":"resolved_fcs_spectral_import", "nonempty_af":nonempty_af});
    Ok(result)
}

pub(crate) fn suppresses_background(
    setup: &FrozenReferenceSetup,
    palette: &CompensationPalette,
    detector: usize,
) -> bool {
    if setup.calibration.get("kind").and_then(Value::as_str) != Some("resolved_fcs_spectral_import")
    {
        return false;
    }
    setup
        .calibration
        .get("nonempty_af")
        .and_then(Value::as_array)
        .is_some_and(|names| {
            setup.sources.iter().any(|s| {
                s.role == SourceRole::Af
                    && s.owner == palette.active_owner
                    && !palette.disabled_sources.contains(&s.name)
                    && s.name.ends_with("-H") == setup.detectors[detector].ends_with("-H")
                    && names.iter().any(|n| n.as_str() == Some(s.name.as_str()))
            })
        })
}

/// Install a recipient record while retaining the source reference coordinate
/// basis. With absent source gain records the observed vendor gate skips gain
/// migration; the explicit recipient is still stored and shown in provenance.
pub(crate) fn set_recipient(
    setup: &mut FrozenReferenceSetup,
    recipient: &Calibration,
) -> Result<(), String> {
    validate_import_context(setup)?;
    recipient.validate(&setup.detectors)?;
    let mut context = context(setup)?;
    let mut effective = recipient.clone();
    if effective.qc_gains.as_ref().is_none_or(BTreeMap::is_empty) {
        effective.qc_gains = context
            .acquisition
            .as_ref()
            .and_then(|c| c.qc_gains.clone())
            .or_else(|| context.reference.as_ref().and_then(|c| c.qc_gains.clone()));
    }
    let gate_open = context
        .reference
        .as_ref()
        .is_some_and(|old| old.gains.is_some())
        && effective.gains.is_some();
    // A new recipient operation uses current instrument invalidation rules.
    context.version = 2;
    context.adapt_gains = gate_open
        && context.reference.as_ref().is_some_and(|old| {
            old.gain_mode != effective.gain_mode
                || old.gains != effective.gains
                || old.qc_gains != effective.qc_gains
        });
    context.acquisition = Some(effective);
    context.references_invalidated |= invalidates_references(&context);
    context.provenance = json!({"import":context.provenance,"recipient":recipient,"adaptation_gate":context.adapt_gains});
    let mut candidate = setup.clone();
    candidate.calibration = serde_json::to_value(context).map_err(|e| e.to_string())?;
    adapt_frozen(&candidate)?;
    *setup = candidate;
    Ok(())
}

/// Inputs must be the immutable FCS dataset and its source-bound interpreted
/// detector basis. This function never modifies either dataset.
pub fn build(original: &Dataset, basis: &Dataset) -> Result<ImportedSpectralModel, String> {
    let wire = fcs_spectral_wire::decode(&original.metadata)?
        .ok_or("Raw spectral FCS has no source metadata")?;
    let detectors = detector_names(&wire)?;
    let calibration = crate::fcs_spectral_calibration::decode(original, &wire, &detectors)?;
    build_decoded(original, basis, &wire, &calibration)
}

fn detector_names(wire: &SpectralImportMetadata) -> Result<Vec<String>, String> {
    let spectra = wire
        .spectra
        .as_ref()
        .ok_or("Raw spectral FCS requires reference spectra")?;
    let mut names = vec![];
    for (pulse, suffix) in [(&spectra.height, "-H"), (&spectra.area, "-A")] {
        if pulse.channels.len() != pulse.channel_parameters.len()
            || pulse
                .channel_parameters
                .iter()
                .any(|n| !n.ends_with(suffix))
            || pulse
                .spectra
                .rows
                .iter()
                .any(|r| !r.parameter.ends_with(suffix))
        {
            return Err("Raw spectral pulse identities must match their H/A section".into());
        }
        names.extend(pulse.channel_parameters.iter().cloned());
    }
    if names.is_empty() || names.iter().collect::<BTreeSet<_>>().len() != names.len() {
        return Err("Raw spectral detector identities must be nonempty and unique".into());
    }
    Ok(names)
}

fn build_decoded(
    original: &Dataset,
    basis: &Dataset,
    wire: &SpectralImportMetadata,
    calibration: &crate::fcs_spectral_calibration::ImportedCalibration,
) -> Result<ImportedSpectralModel, String> {
    original.validate()?;
    basis.validate()?;
    if wire.only_unmixed == Some(true) {
        return Err("Pre-unmixed FCS must use the stored-dye import path".into());
    }
    let method = match wire.method {
        SpectralMethod::Ls => "ls",
        SpectralMethod::EventWeightedLs => "wls_event",
        _ => {
            return Err(
                "Raw spectral FCS requires an explicit LS or event-weighted LS method".into(),
            )
        }
    };
    let detectors = detector_names(wire)?;
    let spectra = wire.spectra.as_ref().unwrap();
    let mut channels = vec![];
    for name in &detectors {
        let matches: Vec<_> = basis
            .channels
            .iter()
            .enumerate()
            .filter(|(_, c)| &c.name == name)
            .collect();
        if matches.len() != 1 {
            return Err(format!(
                "Raw spectral detector {name} must resolve to exactly one input column"
            ));
        }
        channels.push(matches[0].0);
    }
    basis.require_channels(&channels)?;
    if basis.channels.iter().any(|c| {
        !detectors.contains(&c.name)
            && !c.name.eq_ignore_ascii_case("Time")
            && !matches!(c.name.as_str(), "Width" | "Count" | "Channels")
            && !["FSC-", "SSC-", "VSSC-", "Ref-L", "Weight", "Pressure"]
                .iter()
                .any(|p| c.name.starts_with(p))
    }) {
        return Err("Unsupported raw spectral detector domain: fluorescence input is absent from reference spectra".into());
    }
    let info = wire
        .spectra_info
        .as_ref()
        .ok_or("Raw spectral FCS requires common spectra metadata")?;
    let mut owner_names: Vec<String> = wire
        .fluorochromes_info
        .as_ref()
        .map(|f| f.unstain_names.clone())
        .unwrap_or_else(|| info.unstain_control_types.keys().cloned().collect());
    if owner_names.iter().collect::<BTreeSet<_>>().len() != owner_names.len() {
        return Err("Duplicate raw spectral unstained owner identity".into());
    }
    let active_owner = wire
        .fluorochromes_info
        .as_ref()
        .and_then(|f| f.active_unstain_name.clone())
        .or_else(|| {
            (!info.active_unstain_name.is_empty()).then(|| info.active_unstain_name.clone())
        });
    if active_owner
        .as_ref()
        .is_some_and(|n| !owner_names.contains(n))
    {
        return Err("Raw spectral active unstained owner is undeclared".into());
    }
    // Deterministic source table order is retained independently of active outputs.
    let rows: Vec<_> = spectra
        .height
        .spectra
        .rows
        .iter()
        .chain(&spectra.area.spectra.rows)
        .collect();
    if rows
        .iter()
        .map(|r| &r.parameter)
        .collect::<BTreeSet<_>>()
        .len()
        != rows.len()
    {
        return Err("Duplicate raw spectral source parameter identity".into());
    }
    if let Some(declared) = &wire.fluorochromes {
        if rows
            .iter()
            .any(|r| !declared.rows.iter().any(|d| d.name == r.name))
            || declared
                .rows
                .iter()
                .any(|d| !rows.iter().any(|r| r.name == d.name))
        {
            return Err(
                "Raw spectral fluorochrome declarations and reference identities disagree".into(),
            );
        }
    }
    let mut palette = CompensationPalette {
        revision: 1,
        origin: PaletteOrigin {
            kind: PaletteOriginKind::Sample,
            id: "fcs-source".into(),
            name: original.name.clone(),
        },
        owners: owner_names
            .drain(..)
            .map(|name| PaletteOwner { name, af: vec![] })
            .collect(),
        dyes: vec![],
        active_owner,
        disabled_sources: vec![],
        available_sources: vec![],
        frozen: None,
    };
    let mut sources = vec![];
    let mut selected = BTreeMap::new();
    let mut offset = 0;
    for pulse in [&spectra.height, &spectra.area] {
        for row in &pulse.spectra.rows {
            let declaration = wire
                .fluorochromes
                .as_ref()
                .and_then(|f| f.rows.iter().find(|d| d.name == row.name));
            if declaration.is_some_and(|d| {
                d.is_auto_fluor
                    .zip(row.is_auto_fluor)
                    .is_some_and(|(a, b)| a != b)
                    || d.unstain_name
                        .as_ref()
                        .zip(row.unstain_name.as_ref())
                        .is_some_and(|(a, b)| a != b)
            }) {
                return Err("Conflicting raw spectral AF source metadata".into());
            }
            let af = declaration
                .and_then(|d| d.is_auto_fluor)
                .or(row.is_auto_fluor)
                .unwrap_or(false);
            let owner = if af {
                declaration
                    .and_then(|d| d.unstain_name.clone())
                    .or_else(|| row.unstain_name.clone())
            } else {
                None
            };
            if af {
                let target = palette
                    .owners
                    .iter_mut()
                    .find(|o| Some(&o.name) == owner.as_ref())
                    .ok_or("Raw spectral AF source requires a declared unstained owner")?;
                target.af.push(row.parameter.clone());
            } else {
                palette.dyes.push(row.parameter.clone());
            }
            if info.disabled_dyes.contains(&row.name)
                || declaration.is_some_and(|d| d.is_disabled == Some(true))
            {
                palette.disabled_sources.push(row.parameter.clone());
            }
            let usable = row
                .spectrum
                .as_ref()
                .is_some_and(|v| v.iter().any(|x| *x > 1e-7));
            // Frozen references encode omitted solver axes as absent vectors. The
            // original zero/subthreshold vector is retained in provenance below.
            let normalization = normalization_index(row, pulse).map(|i| i + offset);
            let values = if usable {
                let local = row.spectrum.as_ref().unwrap();
                if local.len() != pulse.channel_parameters.len() {
                    return Err(
                        "Raw spectral reference has inconsistent detector dimensions".into(),
                    );
                }
                let mut values = vec![0.; detectors.len()];
                values[offset..offset + local.len()].copy_from_slice(local);
                Some(values)
            } else {
                None
            };
            let source = values.as_ref().map(|_| Channel {
                name: row.parameter.clone(),
                label: declaration
                    .and_then(|d| d.display_name.clone())
                    .or_else(|| row.display_name.clone())
                    .unwrap_or_else(|| row.name.clone()),
                range: 16_777_216.,
            });
            let option_id = "imported".to_owned();
            selected.insert(row.parameter.clone(), option_id.clone());
            sources.push(FrozenSource {
                name: row.parameter.clone(), role: if af {SourceRole::Af} else {SourceRole::Dye}, owner,
                options: vec![FrozenOption {
                    id: option_id, title: "Imported reference".into(),
                    origin: SourceSelection::Library {setup_id: format!("fcs-source:{}", row.name)},
                    source, values, normalization_index: usable.then_some(normalization).flatten(),
                    unavailable_reason: None,
                    provenance: json!({"kind":"fcs_spectral_reference", "source":row, "parameter":row.parameter}),
                    adaptation: None,
                }],
            });
        }
        offset += pulse.channel_parameters.len();
    }
    let mut backgrounds = vec![];
    for owner in &palette.owners {
        let mut families = vec![];
        let mut offset = 0;
        for pulse in [&spectra.height, &spectra.area] {
            let n = pulse.channel_parameters.len();
            if n > 0 {
                let matches: Vec<_> = pulse
                    .background
                    .rows
                    .iter()
                    .filter(|r| r.unstain_name.as_ref() == Some(&owner.name))
                    .collect();
                if matches.len() > 1 {
                    return Err("Ambiguous raw spectral background owner".into());
                }
                let row = matches.first().copied();
                let values = row.and_then(|r| r.spectrum.clone());
                families.push(FrozenBackgroundFamily {
                    detector_indices: (offset..offset + n).collect(),
                    values,
                    unavailable_reason: None,
                    use_qc_gain: None,
                });
            }
            offset += n;
        }
        backgrounds.push(FrozenBackground {
            owner: owner.name.clone(),
            families,
        });
    }
    let residual_names: Vec<_> = sources.iter().map(|s| s.name.clone()).collect();
    let mut residual_matrix = vec![vec![0.; residual_names.len()]; residual_names.len()];
    for (i, row) in residual_matrix.iter_mut().enumerate() {
        row[i] = 1.;
    }
    if let Some(residual) = &wire.residual {
        let indices = residual
            .parameters
            .iter()
            .map(|n| {
                residual_names
                    .iter()
                    .position(|x| x == n)
                    .ok_or_else(|| format!("Raw spectral residual contains undeclared output {n}"))
            })
            .collect::<Result<Vec<_>, _>>()?;
        for (i, target) in indices.iter().enumerate() {
            for (j, source) in indices.iter().enumerate() {
                residual_matrix[*target][*source] = residual.spillover[i][j];
            }
        }
    }
    let frozen = FrozenReferenceSetup {
        native_calibration: None,
        residual_full_matrix: false,
        detectors,
        paired: true,
        sources,
        backgrounds,
        selected,
        residual_names,
        residual_matrix,
        calibration: serde_json::to_value({
            let mut context = FrozenFcsCalibration {
                kind: "fcs_spectral_import".into(),
                version: 2,
                references_invalidated: false,
                source: wire.clone(),
                reference: calibration.reference.clone(),
                acquisition: calibration.acquisition.clone(),
                adapt_gains: calibration.adapt_gains,
                provenance: calibration.provenance.clone(),
                diagnostics: calibration.diagnostics.clone(),
            };
            context.references_invalidated = invalidates_references(&context);
            context
        })
        .map_err(|e| e.to_string())?,
        calibration_context: None,
    };
    let initial = CompensationState {
        channels,
        matrix: vec![],
        method: method.into(),
        weights: None,
        event_weight_models: None,
        source_channels: Some(vec![]),
        residual_matrix: None,
        spectral_background: None,
        residual_full_matrix: false,
        spectral_bases: Some(vec![]),
    };
    let model = frozen.rebuild(&palette, &initial)?;
    palette.set_available(&model);
    palette.frozen = Some(frozen);
    palette.validate(Some(&model))?;
    model.validate(basis.channels.len())?;
    Ok(ImportedSpectralModel {
        model,
        palette,
        acquisition: calibration.source_acquisition.clone(),
    })
}

fn normalization_index(row: &SpectrumRow, pulse: &PulseSpectra) -> Option<usize> {
    row.normalize_channel
        .as_ref()
        .and_then(|name| pulse.channels.iter().position(|n| n == name))
        .or_else(|| {
            row.spectrum
                .as_ref()?
                .iter()
                .enumerate()
                .max_by(|(ia, a), (ib, b)| a.total_cmp(b).then_with(|| ib.cmp(ia)))
                .map(|(i, _)| i)
        })
}

fn adapt_row(
    row: &SpectrumRow,
    pulse: &PulseSpectra,
    fixed: bool,
    af: bool,
    background: bool,
    reference: Option<&Calibration>,
    acquisition: Option<&Calibration>,
) -> Result<(Vec<f64>, Option<usize>), String> {
    let values = row
        .spectrum
        .clone()
        .ok_or("Missing reference cannot be gain adapted")?;
    let mut normalization = normalization_index(row, pulse);
    let old = reference.ok_or("Missing reference gain basis")?;
    let new = acquisition.ok_or("Missing recipient gain basis")?;
    old.validate(&pulse.channel_parameters)?;
    new.validate(&pulse.channel_parameters)?;
    if old
        .instrument_type
        .as_ref()
        .zip(new.instrument_type.as_ref())
        .is_some_and(|(a, b)| a != b)
    {
        return Err("Library instrument type is incompatible".into());
    }
    if old
        .laser_powers
        .as_ref()
        .zip(new.laser_powers.as_ref())
        .is_some_and(|(a, b)| {
            b.iter()
                .any(|(k, v)| a.get(k).is_none_or(|prior| (v - prior).abs() > 0.0001))
        })
    {
        return Err("Changed laser powers invalidate the library reference".into());
    }
    if old.gain_mode != new.gain_mode {
        return Err("Changing gain mode invalidates the imported reference".into());
    }
    let linear = old.gain_mode.as_deref() == Some("linear");
    let old_gains = old
        .gains
        .as_ref()
        .ok_or("Missing reference detector gains")?;
    let new_gains = new
        .gains
        .as_ref()
        .ok_or("Missing recipient detector gains")?;
    let mut plain = vec![];
    let mut qc = vec![];
    let qc_enabled = linear
        && old.qc_gains.is_some()
        && new
            .qc_gains
            .as_ref()
            .is_some_and(|q| pulse.channel_parameters.iter().all(|n| q.contains_key(n)));
    for name in &pulse.channel_parameters {
        let a = old_gains[name];
        let b = new_gains[name];
        plain.push(if (a - b).abs() <= 1e-7 {
            1.
        } else if linear {
            if a.abs() <= 1e-7 {
                1.
            } else {
                b / a
            }
        } else {
            10_f64.powf((b - a) / 500.)
        });
        if qc_enabled {
            let old_qc = old
                .qc_gains
                .as_ref()
                .unwrap()
                .get(name)
                .ok_or("Incomplete reference QC gain basis")?;
            let x = a * old_qc;
            let y = b * new.qc_gains.as_ref().unwrap()[name];
            qc.push(if (x - y).abs() <= 1e-7 || x.abs() <= 1e-7 {
                1.
            } else {
                y / x
            });
        }
    }
    // The vendor's family gate precedes any multiply or normalization. Even
    // tiny nonidentity factors must leave the stored vector's exact bits alone.
    if plain.iter().chain(&qc).all(|v| (v - 1.).abs() < 1e-7) {
        return Ok((values, normalization));
    }
    let factors = if row.use_qc_gain_coefficient == Some(true) && qc_enabled {
        &qc
    } else {
        &plain
    };
    let mut adjusted: Vec<_> = values.iter().zip(factors).map(|(v, f)| v * f).collect();
    if !background {
        if !fixed || af {
            normalization = adjusted
                .iter()
                .enumerate()
                .max_by(|(ia, a), (ib, b)| a.total_cmp(b).then_with(|| ib.cmp(ia)))
                .map(|(i, _)| i);
        }
        let denominator = normalization
            .and_then(|i| adjusted.get(i))
            .copied()
            .ok_or("Invalid imported reference normalization")?;
        for v in &mut adjusted {
            *v /= denominator;
        }
    }
    if adjusted.iter().any(|v| !v.is_finite()) {
        return Err(if background {
            "Imported background gain adaptation is non-finite"
        } else {
            "Library adaptation produced an invalid normalization"
        }
        .into());
    }
    Ok((adjusted, normalization))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Dataset {
        let metadata = serde_json::from_str(include_str!(
            "../../../fixtures/fcs-raw-spectral-metadata.json"
        ))
        .unwrap();
        Dataset {
            name: "Raw spectral synthetic".into(),
            channels: ["BL1-H", "BL2-H", "BL3-H", "BL1-A", "BL2-A", "BL3-A"]
                .iter()
                .map(|n| Channel {
                    name: (*n).into(),
                    label: (*n).into(),
                    range: 262144.,
                })
                .collect(),
            columns: vec![
                vec![17.5, 0.],
                vec![28., 0.],
                vec![13.5, 0.],
                vec![35., 0.],
                vec![56., 0.],
                vec![27., 0.],
            ],
            unavailable_channels: BTreeMap::new(),
            metadata,
        }
    }
    fn close(actual: f32, expected: f32) {
        assert!((actual - expected).abs() < 0.0001, "{actual} != {expected}");
    }
    fn edit_wire(
        data: &Dataset,
        edit: impl FnOnce(&mut SpectralImportMetadata),
    ) -> ImportedSpectralModel {
        let mut wire = fcs_spectral_wire::decode(&data.metadata).unwrap().unwrap();
        edit(&mut wire);
        let mut data = data.clone();
        serialize_fixture(&mut data, &wire);
        build(&data, &data).unwrap()
    }
    // Test fixture authoring is intentionally separate from production import.
    fn serialize_fixture(data: &mut Dataset, wire: &SpectralImportMetadata) {
        let mut lines = vec![];
        for (family, pulse) in [
            ("Height", &wire.spectra.as_ref().unwrap().height),
            ("Area", &wire.spectra.as_ref().unwrap().area),
        ] {
            lines.push(format!(
                "{family} Channels,{},{}",
                pulse.channels.len(),
                pulse.channels.join(",")
            ));
            for (title, table, background) in [
                ("Spectra", &pulse.spectra, false),
                ("Background", &pulse.background, true),
            ] {
                let headers = if background {
                    vec![
                        "BgName",
                        "BgParaName",
                        "UnstainName",
                        "AcquisitionTime",
                        "ControlType",
                        "IsOriginGainCustom",
                        "CytometerSN",
                        "FlagUseQcGcGainCoef",
                    ]
                } else {
                    vec![
                        "Dye",
                        "DyePara",
                        "DyeDisplayName",
                        "EmissionChannel",
                        "NormalizeChannel",
                        "IsAutoFluor",
                        "UnstainName",
                        "AcquisitionTime",
                        "ControlType",
                        "IsOriginGainCustom",
                        "CytometerSN",
                        "FlagUseQcGcGainCoef",
                    ]
                };
                lines.push(format!(
                    "{family} {title},{},{},{}",
                    table.rows.len(),
                    headers.len() + pulse.channels.len(),
                    headers.len()
                ));
                lines.push(
                    headers
                        .iter()
                        .map(|s| s.to_string())
                        .chain(pulse.channel_parameters.clone())
                        .collect::<Vec<_>>()
                        .join(","),
                );
                for row in &table.rows {
                    let mut fields = vec![row.name.clone(), row.parameter.clone()];
                    if !background {
                        fields.extend([
                            row.display_name.clone().unwrap_or_default(),
                            row.emission_channel.clone().unwrap_or_default(),
                            row.normalize_channel.clone().unwrap_or_default(),
                            row.is_auto_fluor.unwrap_or(false).to_string(),
                        ]);
                    }
                    fields.extend([
                        row.unstain_name.clone().unwrap_or_default(),
                        row.acquisition_time.clone().unwrap_or_default(),
                        row.control_type.clone().unwrap_or_default(),
                        row.is_origin_gain_custom.unwrap_or(false).to_string(),
                        row.cytometer_serial.clone().unwrap_or_default(),
                        row.use_qc_gain_coefficient.unwrap_or(false).to_string(),
                    ]);
                    fields.extend((0..pulse.channels.len()).map(|i| {
                        row.spectrum
                            .as_ref()
                            .map(|v| v[i].to_string())
                            .unwrap_or_default()
                    }));
                    lines.push(fields.join(","));
                }
            }
        }
        data.metadata
            .insert("#NCSpectra".into(), lines.join("\r\n"));
        data.metadata.insert(
            "#NCUnmixMethod".into(),
            match wire.method {
                SpectralMethod::EventWeightedLs => "SpectralUnmix_Hi-Fi LS",
                _ => "SpectralUnmix_LS",
            }
            .into(),
        );
        let info = wire.spectra_info.as_ref().unwrap();
        let mut lines = vec![format!(
            "Unstains,{},2,UnstainName,Cell Type",
            info.unstain_control_types.len()
        )];
        lines.extend(
            info.unstain_control_types
                .iter()
                .map(|(k, v)| format!("{k},{v}")),
        );
        lines.push(format!("ActiveUnstainName,{}", info.active_unstain_name));
        for (name, value) in [
            ("IsLinearGain", info.is_linear_gain),
            ("IsOriginGainCustom", info.is_origin_gain_custom),
            ("FlagSpectraNormalToDataPeak", info.normalize_to_data_peak),
        ] {
            if let Some(value) = value {
                lines.push(format!("{name},{value}"));
            }
        }
        for (name, map) in [
            ("OriginChannelGains", &info.origin_channel_gains),
            ("ChannelGains", &info.channel_gains),
            ("LaserPowers", &info.laser_powers),
            ("LaserPowerPercentages", &info.laser_power_percentages),
        ] {
            if name == "LaserPowers" {
                lines.push(if info.disabled_dyes.is_empty() {
                    "DisableDyes,0".into()
                } else {
                    format!(
                        "DisableDyes,{},{}",
                        info.disabled_dyes.len(),
                        info.disabled_dyes.join(",")
                    )
                });
            }
            if let Some(map) = map {
                lines.push(format!("{name},{}", map.len()));
                lines.push(map.keys().cloned().collect::<Vec<_>>().join(","));
                lines.push(
                    map.values()
                        .map(ToString::to_string)
                        .collect::<Vec<_>>()
                        .join(","),
                );
            } else {
                lines.push(format!("{name},"));
            }
        }
        data.metadata
            .insert("#NCSpectraInfo".into(), lines.join("\r\n"));
    }
    #[test]
    fn rectangular_pulses_and_residual_are_independent_and_source_bits_survive() {
        let data = fixture();
        let original = serde_json::to_value(&data).unwrap();
        let restored = build(&data, &data).unwrap();
        let (working, _) = restored.model.apply(&data).unwrap();
        for (i, expected) in [10., 20., 30., 50.].iter().enumerate() {
            close(working.columns[6 + i][0], *expected);
        }
        assert_eq!(
            restored.model.matrix,
            vec![
                vec![1., 0.1, 0., 0.],
                vec![0.2, 1., 0., 0.],
                vec![0.4, 0.3, 0., 0.],
                vec![0., 0., 1., 0.1],
                vec![0., 0., 0.2, 1.],
                vec![0., 0., 0.4, 0.3]
            ]
        );
        assert_eq!(serde_json::to_value(&data).unwrap(), original);
        assert!(restored.acquisition.is_none());
        assert_eq!(working.channels[6].range, 16_777_216.);
    }
    #[test]
    fn disabling_a_dye_retains_its_frozen_residual_domain() {
        let data = fixture();
        let restored = edit_wire(&data, |w| {
            w.spectra_info.as_mut().unwrap().disabled_dyes = vec!["PE".into()]
        });
        assert_eq!(restored.palette.available_sources, ["FITC-H", "FITC-A"]);
        let frozen = restored.palette.frozen.as_ref().unwrap();
        assert_eq!(frozen.residual_names, ["FITC-H", "PE-H", "FITC-A", "PE-A"]);
        assert_eq!(frozen.residual_matrix[0][1], 0.25);
        assert_eq!(frozen.residual_matrix[1][0], 0.5);
        let mut palette = restored.palette.clone();
        palette.disabled_sources.clear();
        let model = frozen.rebuild(&palette, &restored.model).unwrap();
        let (working, _) = model.apply(&data).unwrap();
        close(working.columns[6][0], 10.);
        close(working.columns[7][0], 20.);
    }
    #[test]
    fn missing_and_subthreshold_spectra_are_omitted_without_zero_references() {
        let data = fixture();
        let restored = edit_wire(&data, |w| {
            w.spectra.as_mut().unwrap().height.spectra.rows[1].spectrum = None;
            w.spectra.as_mut().unwrap().area.spectra.rows[1].spectrum = Some(vec![0., 1e-8, -1.]);
        });
        assert_eq!(restored.palette.available_sources, ["FITC-H", "FITC-A"]);
        let frozen = restored.palette.frozen.as_ref().unwrap();
        assert!(frozen.sources[1].options[0].values.is_none());
        assert!(frozen.sources[3].options[0].values.is_none());
        assert!(frozen.sources[3].options[0].provenance["source"]["spectrum"].is_array());
    }
    #[test]
    fn event_weighted_method_installs_existing_default_event_model() {
        let data = fixture();
        let restored = edit_wire(&data, |w| w.method = SpectralMethod::EventWeightedLs);
        assert_eq!(restored.model.method, "wls_event");
        assert!(restored.model.event_weight_models.is_none());
        let (working, _) = restored.model.apply(&data).unwrap();
        close(working.columns[6][0], 10.);
    }
    fn gains(data: &mut Dataset, second: f64) {
        let info = data.metadata.get_mut("#NCSpectraInfo").unwrap();
        *info = info.replace(
            "ChannelGains,\r\nDisableDyes",
            "ChannelGains,3\r\nBL1,BL2,BL3\r\n1000,1000,1000\r\nDisableDyes",
        );
        for i in 1..=6 {
            data.metadata.insert(
                format!("$P{i}V"),
                if i == 2 || i == 5 {
                    second.to_string()
                } else {
                    "1".into()
                },
            );
        }
    }
    #[test]
    fn explicit_voltage_gain_migration_uses_current_gain_and_fixed_normalization() {
        let mut data = fixture();
        gains(&mut data, 1.);
        let unchanged = build(&data, &data).unwrap();
        assert_eq!(unchanged.model.matrix[1][0], 0.2);
        data.metadata
            .insert("$P2V".into(), "1.1505149978319906".into());
        data.metadata
            .insert("$P5V".into(), "1.1505149978319906".into());
        let adapted = build(&data, &data).unwrap();
        let factor = 10_f64.powf(((1.150515_f32 * 1000.) as f64 - 1000.) / 500.);
        assert!((adapted.model.matrix[1][0] - 0.2 * factor).abs() < 1e-8);
        assert!((adapted.model.matrix[0][1] - 0.1 / factor).abs() < 1e-8);
        let frozen = adapted.palette.frozen.as_ref().unwrap();
        assert_eq!(
            frozen.sources[0].options[0].values.as_ref().unwrap()[1],
            0.2
        );
        assert_eq!(
            adapt_frozen(frozen).unwrap().sources[0].options[0]
                .values
                .as_ref()
                .unwrap()[1],
            adapted.model.matrix[1][0]
        );
    }
    #[test]
    fn recipient_gain_edits_always_start_from_immutable_reference_basis() {
        let mut data = fixture();
        gains(&mut data, 1.);
        let mut restored = build(&data, &data).unwrap();
        let mut cal = restored.acquisition.clone().unwrap();
        for n in ["BL2-H", "BL2-A"] {
            cal.gains.as_mut().unwrap().insert(n.into(), 1500.);
        }
        let frozen = restored.palette.frozen.as_mut().unwrap();
        set_recipient(frozen, &cal).unwrap();
        let changed = adapt_frozen(frozen).unwrap();
        assert_eq!(
            changed.sources[0].options[0].values.as_ref().unwrap()[1],
            2.
        );
        for n in ["BL2-H", "BL2-A"] {
            cal.gains.as_mut().unwrap().insert(n.into(), 1000.);
        }
        set_recipient(frozen, &cal).unwrap();
        assert_eq!(
            adapt_frozen(frozen).unwrap().sources[0].options[0]
                .values
                .as_ref()
                .unwrap()[1],
            0.2
        );
        assert_eq!(
            frozen.sources[0].options[0].values.as_ref().unwrap()[1],
            0.2
        );
    }
    #[test]
    fn altered_frozen_values_and_unrepresented_detector_columns_are_rejected() {
        let mut data = fixture();
        let mut restored = build(&data, &data).unwrap();
        restored.palette.frozen.as_mut().unwrap().sources[0].options[0]
            .values
            .as_mut()
            .unwrap()[0] = 2.;
        assert!(validate_import_context(restored.palette.frozen.as_ref().unwrap()).is_err());
        data.channels.push(Channel {
            name: "BL4-H".into(),
            label: "BL4-H".into(),
            range: 262144.,
        });
        data.columns.push(vec![1., 2.]);
        assert!(build(&data, &data).unwrap_err().contains("detector domain"));
    }
    #[test]
    fn owner_af_selection_suppresses_only_its_pulse_background_and_can_be_disabled() {
        let data = fixture();
        let restored = edit_wire(&data, |w| {
            {
                let pulse = &mut w.spectra.as_mut().unwrap().height;
                pulse.background.rows[0].spectrum = Some(vec![3., 7., 11.]);
                let mut af = pulse.spectra.rows[0].clone();
                af.name = "AF".into();
                af.parameter = "AF-H".into();
                af.is_auto_fluor = Some(true);
                af.spectrum = Some(vec![0., 0., 1.]);
                af.normalize_channel = Some("BL3".into());
                pulse.spectra.rows.push(af);
            }
            w.spectra.as_mut().unwrap().area.background.rows[0].spectrum = Some(vec![6., 14., 22.]);
        });
        assert_eq!(
            restored.palette.available_sources,
            ["FITC-H", "PE-H", "AF-H", "FITC-A", "PE-A"]
        );
        assert_eq!(
            restored
                .model
                .spectral_background
                .as_ref()
                .unwrap()
                .detector_values,
            [0., 0., 0., 6., 14., 22.]
        );
        let frozen = restored.palette.frozen.as_ref().unwrap();
        let mut disabled = restored.palette.clone();
        disabled.disabled_sources.push("AF-H".into());
        let model = frozen.rebuild(&disabled, &restored.model).unwrap();
        assert_eq!(
            model.spectral_background.unwrap().detector_values,
            [3., 7., 11., 6., 14., 22.]
        );
    }
    #[test]
    fn background_gain_migration_does_not_normalize_its_amplitude() {
        let mut data = fixture();
        gains(&mut data, 1.5);
        let restored = edit_wire(&data, |w| {
            w.spectra.as_mut().unwrap().height.background.rows[0].spectrum =
                Some(vec![3., 7., 11.]);
            w.spectra.as_mut().unwrap().area.background.rows[0].spectrum = Some(vec![6., 14., 22.]);
        });
        assert_eq!(
            restored
                .model
                .spectral_background
                .as_ref()
                .unwrap()
                .detector_values,
            [3., 70., 11., 6., 140., 22.]
        );
        let frozen = restored.palette.frozen.as_ref().unwrap();
        assert_eq!(
            frozen.backgrounds[0].families[0].values.as_ref().unwrap(),
            &[3., 7., 11.]
        );
    }
    #[test]
    fn equal_gain_basis_preserves_non_normalized_file_values() {
        let mut data = fixture();
        gains(&mut data, 1.);
        let restored = edit_wire(&data, |w| {
            for v in w.spectra.as_mut().unwrap().height.spectra.rows[0]
                .spectrum
                .as_mut()
                .unwrap()
            {
                *v *= 2.;
            }
        });
        assert_eq!(restored.model.matrix[0][0], 2.);
        assert_eq!(restored.model.matrix[1][0], 0.4);
    }
    #[test]
    fn explicit_recipient_without_source_gains_is_recorded_without_inventing_a_basis() {
        let data = fixture();
        let mut restored = build(&data, &data).unwrap();
        let frozen = restored.palette.frozen.as_mut().unwrap();
        let recipient = Calibration {
            gain_mode: Some("nonlinear".into()),
            gains: Some(
                frozen
                    .detectors
                    .iter()
                    .map(|n| (n.clone(), 1500.))
                    .collect(),
            ),
            ..Calibration::default()
        };
        set_recipient(frozen, &recipient).unwrap();
        let context = context(frozen).unwrap();
        assert!(!context.adapt_gains);
        assert_eq!(context.acquisition, Some(recipient));
        assert_eq!(
            adapt_frozen(frozen).unwrap().sources[0].options[0].values,
            frozen.sources[0].options[0].values
        );
    }
    #[test]
    fn nonempty_zero_af_suppresses_background_without_creating_a_solver_axis() {
        for missing in [false, true] {
            let data = fixture();
            let restored = edit_wire(&data, |w| {
                let pulse = &mut w.spectra.as_mut().unwrap().height;
                pulse.background.rows[0].spectrum = Some(vec![3., 7., 11.]);
                let mut af = pulse.spectra.rows[0].clone();
                af.name = "AF".into();
                af.parameter = "AF-H".into();
                af.is_auto_fluor = Some(true);
                af.spectrum = (!missing).then(|| vec![0.; 3]);
                pulse.spectra.rows.push(af);
                w.spectra.as_mut().unwrap().area.background.rows[0].spectrum =
                    Some(vec![6., 14., 22.]);
            });
            assert_eq!(
                restored.palette.available_sources,
                ["FITC-H", "PE-H", "FITC-A", "PE-A"]
            );
            let expected = if missing {
                [3., 7., 11., 6., 14., 22.]
            } else {
                [0., 0., 0., 6., 14., 22.]
            };
            assert_eq!(
                restored
                    .model
                    .spectral_background
                    .as_ref()
                    .unwrap()
                    .detector_values,
                expected
            );
            let mut palette = restored.palette.clone();
            palette.disabled_sources.push("AF-H".into());
            let model = palette
                .frozen
                .as_ref()
                .unwrap()
                .rebuild(&palette, &restored.model)
                .unwrap();
            assert_eq!(
                model.spectral_background.unwrap().detector_values,
                [3., 7., 11., 6., 14., 22.]
            );
        }
    }
    #[test]
    fn explicit_equal_recipient_preserves_non_normalized_source_vectors() {
        let mut data = fixture();
        gains(&mut data, 1.);
        let mut restored = edit_wire(&data, |w| {
            for v in w.spectra.as_mut().unwrap().height.spectra.rows[0]
                .spectrum
                .as_mut()
                .unwrap()
            {
                *v *= 2.;
            }
        });
        let recipient = restored.acquisition.clone().unwrap();
        let frozen = restored.palette.frozen.as_mut().unwrap();
        set_recipient(frozen, &recipient).unwrap();
        assert!(!context(frozen).unwrap().adapt_gains);
        assert_eq!(
            adapt_frozen(frozen).unwrap().sources[0].options[0]
                .values
                .as_ref()
                .unwrap()[0],
            2.
        );
    }
    #[test]
    fn source_wire_reference_gain_and_gate_tampering_are_rejected() {
        let mut data = fixture();
        gains(&mut data, 1.);
        let restored = build(&data, &data).unwrap();
        let original = restored.palette.frozen.unwrap();
        for field in ["wire", "reference", "gate", "role"] {
            let mut altered = original.clone();
            match field {
                "wire" => {
                    altered.calibration["source"]["spectra"]["height"]["spectra"]["rows"][0]
                        ["spectrum"][0] = json!(2.)
                }
                "reference" => altered.calibration["reference"]["gains"]["BL1-H"] = json!(2000.),
                "gate" => altered.calibration["adapt_gains"] = json!(true),
                _ => altered.sources[0].role = SourceRole::Af,
            }
            assert!(validate_import_context(&altered).is_err(), "{field}");
        }
    }
    #[test]
    fn nonlinear_qc_only_and_subthreshold_factor_changes_preserve_exact_values() {
        let mut data = fixture();
        gains(&mut data, 1.);
        let restored = edit_wire(&data, |w| {
            for v in w.spectra.as_mut().unwrap().height.spectra.rows[0]
                .spectrum
                .as_mut()
                .unwrap()
            {
                *v *= 2.;
            }
        });
        for qc_only in [true, false] {
            let mut frozen = restored.palette.frozen.clone().unwrap();
            let mut recipient = restored.acquisition.clone().unwrap();
            if qc_only {
                recipient.qc_gains =
                    Some(frozen.detectors.iter().map(|n| (n.clone(), 2.)).collect());
            } else {
                recipient
                    .gains
                    .as_mut()
                    .unwrap()
                    .insert("BL2-H".into(), 1000. + 1e-6);
            }
            set_recipient(&mut frozen, &recipient).unwrap();
            assert!(context(&frozen).unwrap().adapt_gains);
            assert_eq!(
                adapt_frozen(&frozen).unwrap().sources[0].options[0].values,
                frozen.sources[0].options[0].values
            );
        }
    }
    #[test]
    fn zero_af_invalidated_by_gain_normalization_releases_background_suppression() {
        let mut data = fixture();
        gains(&mut data, 1.5);
        let restored = edit_wire(&data, |w| {
            let pulse = &mut w.spectra.as_mut().unwrap().height;
            pulse.background.rows[0].spectrum = Some(vec![3., 7., 11.]);
            let mut af = pulse.spectra.rows[0].clone();
            af.name = "AF".into();
            af.parameter = "AF-H".into();
            af.is_auto_fluor = Some(true);
            af.spectrum = Some(vec![0.; 3]);
            pulse.spectra.rows.push(af);
        });
        assert!(!restored.palette.available_sources.contains(&"AF-H".into()));
        assert_eq!(
            restored
                .model
                .spectral_background
                .as_ref()
                .unwrap()
                .detector_values[..3],
            [3., 70., 11.]
        );
    }
}
