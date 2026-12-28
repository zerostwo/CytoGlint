//! Pure preparation of a cloned native library reference for an acquired normal
//! sample. Layout authority comes from recipient acquisition parameters; this
//! operation neither imports a row nor changes its immutable library record.
use crate::{
    ncf_saved_state::SavedField,
    ncf_spectral::{SavedReferencePulse, SavedReferenceSpectra},
    ncf_spectral_transition::{validate_gains, SavedGainTarget},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

type Map = BTreeMap<String, f64>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportPulseLayout {
    pub channels: Vec<String>,
    pub channel_parameters: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportPreparationTarget {
    pub has_data: bool,
    pub is_control: bool,
    /// Enabled physical fluorescence names used by the native AddRows gate.
    /// These are not inferred from plotted columns or from candidate spectra.
    pub enabled_channels: Vec<String>,
    pub height: ImportPulseLayout,
    pub area: ImportPulseLayout,
    /// Acquired sample mode/gains and actual acquisition QC, before fallback.
    pub gains: SavedGainTarget,
}

#[derive(Clone, Debug, Serialize)]
pub struct PreparedImport {
    pub reference: SavedReferenceSpectra,
    pub channels_projected: bool,
    pub gains_changed: bool,
    pub diagnostics: Vec<String>,
}

fn err(message: impl std::fmt::Display) -> String {
    format!("Native library import preparation unavailable: {message}")
}

fn map(field: &SavedField<Map>, name: &str) -> Result<Option<Map>, String> {
    match field {
        SavedField::Null => Ok(None),
        SavedField::Decoded { value }
            if value.len() <= 10_000 && value.values().all(|x| x.is_finite()) =>
        {
            Ok(Some(value.clone()))
        }
        _ => Err(err(format!("unknown or invalid {name}"))),
    }
}

fn valid_names(names: &[String]) -> bool {
    names.len() <= 1024
        && names.iter().all(|n| !n.is_empty() && n.len() <= 4096)
        && names.iter().collect::<BTreeSet<_>>().len() == names.len()
}

fn validate_layout(layout: &ImportPulseLayout) -> Result<(), String> {
    if layout.channels.len() != layout.channel_parameters.len()
        || !valid_names(&layout.channels)
        || !valid_names(&layout.channel_parameters)
    {
        return Err(err("invalid recipient pulse layout"));
    }
    Ok(())
}

fn same_members(a: &[String], b: &[String]) -> bool {
    a.len() == b.len() && a.iter().all(|x| b.contains(x))
}

fn subset_origin(field: &mut SavedField<Map>, channels: &[String]) -> Result<(), String> {
    if let Some(old) = map(field, "per-spectrum origin gains")? {
        let projected = channels
            .iter()
            .map(|name| {
                old.get(name)
                    .copied()
                    .map(|v| (name.clone(), v))
                    .ok_or_else(|| err(format!("origin gain missing channel {name}")))
            })
            .collect::<Result<Map, _>>()?;
        *field = SavedField::Decoded { value: projected };
    }
    Ok(())
}

fn project_pulse(
    pulse: &mut Option<SavedReferencePulse>,
    target: &ImportPulseLayout,
    family: &str,
    notes: &mut Vec<String>,
) -> Result<bool, String> {
    let Some(pulse) = pulse else {
        return if target.channels.is_empty() {
            Ok(false)
        } else {
            Err(err(format!("missing {family} reference pulse container")))
        };
    };
    // Native same-content comparisons intentionally preserve the original order
    // and do not perform row cleanup when both layout sets already agree.
    if same_members(&pulse.channels, &target.channels)
        && same_members(&pulse.channel_parameters, &target.channel_parameters)
    {
        return Ok(false);
    }
    let positions: Option<Vec<_>> = target
        .channels
        .iter()
        .map(|c| pulse.channels.iter().position(|x| x == c))
        .collect();
    let positions = positions.filter(|v| !v.is_empty());
    let mut spectra = Vec::new();
    let mut backgrounds = Vec::new();
    if let Some(indices) = &positions {
        for original in &pulse.spectra {
            let auto = original
                .auto_fluorescence
                .ok_or_else(|| err("unknown autofluorescence flag"))?;
            let emission = original.emission_channel.as_deref().unwrap_or("");
            if (!auto && emission.is_empty())
                || (!emission.is_empty() && !target.channels.iter().any(|c| c == emission))
            {
                continue;
            }
            let Some(values) = &original.values else {
                continue;
            };
            let mut row = original.clone();
            let values: Vec<_> = indices.iter().map(|i| values[*i]).collect();
            subset_origin(&mut row.calibration.origin_channel_gains, &target.channels)?;
            // This predicate is signed, not abs(value) or a positivity clamp.
            if values.iter().any(|v| *v >= 1e-7) {
                row.values = Some(values);
                spectra.push(row);
            }
        }
        for original in &pulse.backgrounds {
            let Some(values) = &original.values else {
                continue;
            };
            let mut row = original.clone();
            let values: Vec<_> = indices.iter().map(|i| values[*i]).collect();
            subset_origin(&mut row.calibration.origin_channel_gains, &target.channels)?;
            if values.iter().any(|v| *v >= 1e-7) {
                row.values = Some(values);
                backgrounds.push(row);
            }
        }
    }
    let qc = map(&pulse.channel_parameter_qc_gain_coefficients, "pulse QC")?;
    pulse.channel_parameter_qc_gain_coefficients =
        match qc.filter(|m| target.channel_parameters.iter().all(|p| m.contains_key(p))) {
            Some(m) => SavedField::Decoded {
                value: target
                    .channel_parameters
                    .iter()
                    .map(|p| (p.clone(), m[p]))
                    .collect(),
            },
            None => SavedField::Null,
        };
    pulse.channels = target.channels.clone();
    pulse.channel_parameters = target.channel_parameters.clone();
    pulse.channel_use_flags = None;
    pulse.spectra = spectra;
    pulse.backgrounds = backgrounds;
    notes.push(format!(
        "{family}: projected stored vectors and QC by physical channel identity"
    ));
    Ok(true)
}

fn nonempty(value: &Option<String>) -> bool {
    value.as_ref().is_some_and(|v| !v.is_empty())
}

fn pulse_empty(p: &SavedReferencePulse) -> bool {
    p.channels.is_empty()
        || p.channel_parameters.is_empty()
        || (!p.spectra.iter().any(|r| {
            nonempty(&r.dye)
                && nonempty(&r.parameter)
                && r.values.as_ref().is_some_and(|v| !v.is_empty())
        }) && !p.backgrounds.iter().any(|r| {
            nonempty(&r.name)
                && nonempty(&r.parameter)
                && nonempty(&r.unstained_owner)
                && r.values.as_ref().is_some_and(|v| !v.is_empty())
        }))
}

/// Pure acquired-normal-sample AddRows preparation. Compatibility, gain-warning
/// acceptance, naming and final common-QC assembly are separate caller steps.
/// The result is a prepared clone; calling this on an immutable library record
/// does not change or replace that record. No laser transition runs here.
pub fn prepare_reference(
    source: &SavedReferenceSpectra,
    target: &ImportPreparationTarget,
) -> Result<PreparedImport, String> {
    if !target.has_data || target.is_control {
        return Err(err(
            "only acquired normal-sample preparation is currently supported",
        ));
    }
    if target
        .gains
        .channel_gains
        .as_ref()
        .is_none_or(|m| m.len() > 10_000 || m.values().any(|v| !v.is_finite() || *v == -1.))
    {
        return Err(err(
            "unknown recipient gains require the unresolved temporary baseline workflow",
        ));
    }
    validate_layout(&target.height)?;
    validate_layout(&target.area)?;
    if target.enabled_channels.len() > 10_000
        || target
            .enabled_channels
            .iter()
            .any(|n| n.is_empty() || n.len() > 4096)
    {
        return Err(err("invalid enabled recipient physical channels"));
    }
    crate::native_copied_calibration::validate_signed_layout(source)?;
    let mut reference = source.clone();
    let mut diagnostics = vec![];
    let channels = source
        .height
        .iter()
        .chain(source.area.iter())
        .find(|p| !p.channels.is_empty() && !p.channel_parameters.is_empty())
        .map(|p| p.channels.as_slice());
    let mut channels_projected = false;
    if channels.is_none_or(|c| !same_members(c, &target.enabled_channels)) {
        channels_projected |= project_pulse(
            &mut reference.height,
            &target.height,
            "height",
            &mut diagnostics,
        )?;
        channels_projected |=
            project_pulse(&mut reference.area, &target.area, "area", &mut diagnostics)?;
    }
    if reference
        .height
        .iter()
        .chain(reference.area.iter())
        .all(pulse_empty)
    {
        diagnostics
            .push("Empty reference: sample gain wrapper leaves calibration unchanged".into());
        return Ok(PreparedImport {
            reference,
            channels_projected,
            gains_changed: false,
            diagnostics,
        });
    }
    let mut gains = target.gains.clone();
    if gains.height_qc.is_none() && gains.area_qc.is_none() {
        gains.height_qc = reference
            .height
            .as_ref()
            .map(|p| {
                map(
                    &p.channel_parameter_qc_gain_coefficients,
                    "height QC fallback",
                )
            })
            .transpose()?
            .flatten();
        gains.area_qc = reference
            .area
            .as_ref()
            .map(|p| {
                map(
                    &p.channel_parameter_qc_gain_coefficients,
                    "area QC fallback",
                )
            })
            .transpose()?
            .flatten();
    }
    let transitioned = validate_gains(&reference, &gains)?;
    diagnostics.extend(transitioned.diagnostics);
    Ok(PreparedImport {
        reference: transitioned.references,
        channels_projected,
        gains_changed: transitioned.changed,
        diagnostics,
    })
}

#[cfg(test)]
#[path = "native_import_preparation_tests.rs"]
mod tests;
