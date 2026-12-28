//! Explicit saved-reference calibration transitions reconstructed from static
//! evidence. These pure operations neither refit events nor activate a registry.
//! Unknown projected fields are not silently treated as serializer defaults.
use crate::{
    ncf_saved_state::SavedField,
    ncf_spectral::{SavedBackground, SavedReferencePulse, SavedReferenceSpectra, SavedSpectrum},
    ncf_spectral_calibration::SavedSpectrumCalibration,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

type Map = BTreeMap<String, f64>;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedGainTarget {
    pub linear_gain: bool,
    #[serde(deserialize_with = "explicit_map")]
    pub channel_gains: Option<Map>,
    #[serde(deserialize_with = "explicit_map")]
    pub height_qc: Option<Map>,
    #[serde(deserialize_with = "explicit_map")]
    pub area_qc: Option<Map>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedLaserTarget {
    #[serde(deserialize_with = "explicit_map")]
    pub laser_powers: Option<Map>,
    #[serde(deserialize_with = "explicit_map")]
    pub laser_power_percentages: Option<Map>,
}

fn explicit_map<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Map>, D::Error> {
    Option::<Map>::deserialize(deserializer)
}

#[derive(Debug, Clone, Serialize)]
pub struct CalibrationTransition {
    pub references: SavedReferenceSpectra,
    /// Native outer validator's change flag, not necessarily changed numbers.
    pub changed: bool,
    pub diagnostics: Vec<String>,
}

fn known<'a, T>(field: &'a SavedField<T>, name: &str) -> Result<Option<&'a T>, String> {
    match field {
        SavedField::Decoded { value } => Ok(Some(value)),
        SavedField::Null => Ok(None),
        SavedField::Missing => Err(format!("Unknown saved calibration field: {name}")),
        SavedField::Invalid { error } => Err(format!("Invalid saved calibration {name}: {error}")),
    }
}
fn boolean(field: &SavedField<bool>, name: &str) -> Result<bool, String> {
    known(field, name)?
        .copied()
        .ok_or_else(|| format!("Null saved calibration boolean: {name}"))
}
fn saved<T>(value: Option<T>) -> SavedField<T> {
    match value {
        Some(value) => SavedField::Decoded { value },
        None => SavedField::Null,
    }
}
fn check_map(map: Option<&Map>) -> Result<(), String> {
    if map.is_some_and(|m| m.len() > 10_000 || m.values().any(|v| !v.is_finite())) {
        return Err("Calibration maps require at most 10000 finite values".into());
    }
    Ok(())
}
fn spectrum_present(s: &SavedSpectrum) -> bool {
    s.dye.as_ref().is_some_and(|v| !v.is_empty())
        && s.parameter.as_ref().is_some_and(|v| !v.is_empty())
        && s.values.as_ref().is_some_and(|v| !v.is_empty())
}
fn background_present(s: &SavedBackground) -> bool {
    [&s.name, &s.parameter, &s.unstained_owner]
        .iter()
        .all(|v| v.as_ref().is_some_and(|v| !v.is_empty()))
        && s.values.as_ref().is_some_and(|v| !v.is_empty())
}
fn pulse_empty(p: &SavedReferencePulse) -> bool {
    p.channels.is_empty()
        || p.channel_parameters.is_empty()
        || (!p.spectra.iter().any(spectrum_present)
            && !p.backgrounds.iter().any(background_present))
}
fn pulse_qc(pulse: &Option<SavedReferencePulse>) -> Result<Option<&Map>, String> {
    match pulse {
        Some(p) => known(&p.channel_parameter_qc_gain_coefficients, "pulse QC"),
        None => Ok(None),
    }
}
fn validate_shape(p: &SavedReferencePulse) -> Result<(), String> {
    let n = p.channels.len();
    if n > 512
        || p.channels
            .iter()
            .chain(&p.channel_parameters)
            .any(|n| n.is_empty())
        || p.spectra.len() > 512
        || p.backgrounds.len() > 512
        || p.channel_parameters.len() != n
        || p.channels.iter().collect::<BTreeSet<_>>().len() != n
        || p.channel_parameters.iter().collect::<BTreeSet<_>>().len() != n
    {
        return Err("Unsupported saved calibration pulse shape or duplicate identities".into());
    }
    for values in p
        .spectra
        .iter()
        .filter(|s| spectrum_present(s))
        .filter_map(|s| s.values.as_ref())
        .chain(
            p.backgrounds
                .iter()
                .filter(|s| background_present(s))
                .filter_map(|s| s.values.as_ref()),
        )
    {
        if values.len() != n || values.iter().any(|v| !v.is_finite()) {
            return Err("Calibration requires finite vectors matching the saved channels".into());
        }
    }
    Ok(())
}
fn clear_origin(cal: &mut SavedSpectrumCalibration) {
    cal.origin_channel_gains = SavedField::Null;
    cal.origin_gain_custom = SavedField::Decoded { value: false };
    cal.use_qc_gain_coefficients = SavedField::Decoded { value: false };
}

/// Reproduce the explicit gain validator, not the acquisition-wrapper fallbacks.
/// Caller supplies an effective target; null gains deliberately give a no-op.
pub fn validate_gains(
    source: &SavedReferenceSpectra,
    target: &SavedGainTarget,
) -> Result<CalibrationTransition, String> {
    let mut out = CalibrationTransition {
        references: source.clone(),
        changed: false,
        diagnostics: vec![],
    };
    let old = known(&source.calibration.channel_gains, "channel_gains")?;
    check_map(old)?;
    check_map(target.channel_gains.as_ref())?;
    check_map(target.height_qc.as_ref())?;
    check_map(target.area_qc.as_ref())?;
    let (Some(old), Some(new)) = (old, target.channel_gains.as_ref()) else {
        out.diagnostics
            .push("Null gain map: native validator leaves the reference state unchanged".into());
        return Ok(out);
    };
    if old.values().chain(new.values()).any(|v| *v <= 0.) {
        out.diagnostics.push(
            "Nonpositive gain map: native validator leaves the reference state unchanged".into(),
        );
        return Ok(out);
    }
    let old_linear = boolean(&source.calibration.linear_gain, "linear_gain")?;
    if old_linear == target.linear_gain
        && old == new
        && pulse_qc(&source.height)? == target.height_qc.as_ref()
        && pulse_qc(&source.area)? == target.area_qc.as_ref()
    {
        return Ok(out);
    }
    for (name, pulse, qc) in [
        ("height", &mut out.references.height, &target.height_qc),
        ("area", &mut out.references.area, &target.area_qc),
    ] {
        if let Some(p) = pulse {
            adapt_pulse(
                p,
                old_linear,
                target.linear_gain,
                old,
                new,
                qc.as_ref(),
                &source.calibration.spectra_normal_to_data_peak,
                name,
                &mut out.diagnostics,
            )?;
        }
    }
    out.references.calibration.linear_gain = SavedField::Decoded {
        value: target.linear_gain,
    };
    out.references.calibration.channel_gains = SavedField::Decoded { value: new.clone() };
    out.changed = true;
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
fn adapt_pulse(
    p: &mut SavedReferencePulse,
    old_linear: bool,
    new_linear: bool,
    old: &Map,
    new: &Map,
    new_qc: Option<&Map>,
    normal_peak: &SavedField<bool>,
    name: &str,
    notes: &mut Vec<String>,
) -> Result<(), String> {
    if pulse_empty(p) {
        return Ok(());
    }
    if old_linear != new_linear {
        p.channels.clear();
        p.channel_parameters.clear();
        p.channel_use_flags = None;
        p.spectra.clear();
        p.backgrounds.clear();
        p.channel_parameter_qc_gain_coefficients = SavedField::Null;
        notes.push(format!("{name}: gain representation changed; pulse reset"));
        return Ok(());
    }
    validate_shape(p)?;
    let old_qc = known(&p.channel_parameter_qc_gain_coefficients, "pulse QC")?;
    check_map(old_qc)?;
    let qc = new_qc.filter(|m| {
        new_linear && old_qc.is_some() && p.channel_parameters.iter().all(|k| m.contains_key(k))
    });
    let mut plain = vec![0.; p.channels.len()];
    let mut corrected = qc.map(|_| vec![0.; p.channels.len()]);
    for (i, (channel, parameter)) in p.channels.iter().zip(&p.channel_parameters).enumerate() {
        let (Some(a), Some(b)) = (old.get(channel), new.get(channel)) else {
            notes.push(format!(
                "{name}/{channel}: missing gain key retains native zero factor"
            ));
            continue;
        };
        plain[i] = if (a - b).abs() <= 1e-7 {
            1.
        } else if new_linear {
            if a.abs() <= 1e-7 {
                1.
            } else {
                b / a
            }
        } else {
            10_f64.powf((b - a) / 500.)
        };
        if let (Some(q), Some(factors)) = (qc, &mut corrected) {
            let a = a * old_qc
                .unwrap()
                .get(parameter)
                .ok_or("Old QC map is incomplete for saved channel parameters")?;
            let b = b * q[parameter];
            factors[i] = if (a - b).abs() > 1e-7 {
                if a.abs() <= 1e-7 {
                    1.
                } else {
                    b / a
                }
            } else {
                1.
            };
        }
    }
    if plain.iter().all(|r| (r - 1.).abs() < 1e-7)
        && corrected
            .as_ref()
            .is_none_or(|v| v.iter().all(|r| (r - 1.).abs() < 1e-7))
    {
        notes.push(format!(
            "{name}: unit factors retain pulse QC and row flags"
        ));
        return Ok(());
    }
    let use_peak = if p.spectra.iter().any(spectrum_present) {
        boolean(normal_peak, "spectra_normal_to_data_peak")?
    } else {
        false
    };
    for row in &mut p.spectra {
        if !spectrum_present(row) {
            continue;
        }
        let use_qc = boolean(&row.calibration.use_qc_gain_coefficients, "spectrum use_qc")?
            && corrected.is_some();
        let factors = if use_qc {
            corrected.as_ref().unwrap()
        } else {
            &plain
        };
        let mut values: Vec<_> = row
            .values
            .as_ref()
            .unwrap()
            .iter()
            .zip(factors)
            .map(|(v, f)| v * f)
            .collect();
        let auto = row
            .auto_fluorescence
            .ok_or("Unknown saved autofluorescence flag")?;
        let fixed = if use_peak || auto {
            None
        } else {
            row.normalize_channel
                .as_ref()
                .and_then(|n| p.channels.iter().position(|c| c == n))
        };
        // Finite source values and finite factors imply no NaN except an
        // overflowing product (0 * infinity). Such a spectrum is unavailable.
        let index = fixed.or_else(|| {
            if values.iter().any(|v| !v.is_finite()) {
                return None;
            }
            values
                .iter()
                .enumerate()
                .fold(None, |best: Option<usize>, (i, v)| {
                    if best.is_none_or(|j| *v > values[j]) {
                        Some(i)
                    } else {
                        best
                    }
                })
        });
        if let Some(i) = index {
            let denominator = values[i];
            for v in &mut values {
                *v /= denominator;
            }
        }
        if let Some(index) = index.filter(|_| values.iter().all(|v| v.is_finite())) {
            row.values = Some(values);
            row.normalize_channel = Some(p.channels[index].clone());
            row.calibration.use_qc_gain_coefficients = SavedField::Decoded { value: use_qc };
        } else {
            row.values = None;
            row.normalize_channel = None;
            clear_origin(&mut row.calibration);
            notes.push(format!("{name}/{}: normalization invalidated the spectrum; archived metadata remains provenance", row.dye.as_deref().unwrap_or("")));
        }
    }
    for row in &mut p.backgrounds {
        if !background_present(row) {
            continue;
        }
        let use_qc = boolean(
            &row.calibration.use_qc_gain_coefficients,
            "background use_qc",
        )? && corrected.is_some();
        let factors = if use_qc {
            corrected.as_ref().unwrap()
        } else {
            &plain
        };
        let values: Vec<_> = row
            .values
            .as_ref()
            .unwrap()
            .iter()
            .zip(factors)
            .map(|(v, f)| v * f)
            .collect();
        if values.iter().any(|v| !v.is_finite()) {
            row.values = None;
            clear_origin(&mut row.calibration);
            notes.push(format!(
                "{name}/{}: nonfinite scaling invalidated the background",
                row.name.as_deref().unwrap_or("")
            ));
        } else {
            row.values = Some(values);
            row.calibration.use_qc_gain_coefficients = SavedField::Decoded { value: use_qc };
        }
    }
    p.channel_parameter_qc_gain_coefficients = saved(qc.map(|m| {
        p.channel_parameters
            .iter()
            .map(|k| (k.clone(), m[k]))
            .collect()
    }));
    Ok(())
}

/// Laser validation is separate so callers retain native operation ordering.
pub fn validate_lasers(
    source: &SavedReferenceSpectra,
    target: &SavedLaserTarget,
) -> Result<CalibrationTransition, String> {
    let mut out = CalibrationTransition {
        references: source.clone(),
        changed: false,
        diagnostics: vec![],
    };
    let old = known(&source.calibration.laser_powers, "laser_powers")?;
    let percentages = known(
        &source.calibration.laser_power_percentages,
        "laser_power_percentages",
    )?;
    for map in [
        old,
        percentages,
        target.laser_powers.as_ref(),
        target.laser_power_percentages.as_ref(),
    ] {
        check_map(map)?;
    }
    if old == target.laser_powers.as_ref() && percentages == target.laser_power_percentages.as_ref()
    {
        return Ok(out);
    }
    let invalidates = old.is_some_and(|old| {
        target.laser_powers.as_ref().is_some_and(|new| {
            new.iter()
                .any(|(k, v)| old.get(k).is_none_or(|a| (a - v).abs() > 1e-4))
        })
    });
    if invalidates {
        for p in [&mut out.references.height, &mut out.references.area]
            .into_iter()
            .flatten()
        {
            p.spectra.clear();
            p.backgrounds.clear();
        }
        out.diagnostics.push("Changed physical laser powers cleared reference and background rows; channel/QC context retained".into());
    } else {
        out.diagnostics
            .push("Laser metadata updated without clearing reference rows".into());
    }
    out.references.calibration.laser_powers = saved(target.laser_powers.clone());
    out.references.calibration.laser_power_percentages =
        saved(target.laser_power_percentages.clone());
    out.changed = true;
    Ok(out)
}
