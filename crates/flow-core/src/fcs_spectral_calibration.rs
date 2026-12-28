//! Source-bound calibration for detector FCS imports.
//!
//! Acquisition coordinates come from either the bounded native snapshot decoder
//! or the fresh default non-A10 path. Unknown snapshots are never treated as
//! default instruments or silently equated with reference gains.
use crate::{
    fcs_spectral_wire::SpectralImportMetadata, model::Dataset, spectral_library::Calibration,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone)]
pub(crate) struct ImportedCalibration {
    pub reference: Option<Calibration>,
    /// Observed acquisition record. Missing/partial QC remains missing/partial.
    pub source_acquisition: Option<Calibration>,
    /// Effective current-reference adapter, including the documented QC fallback.
    pub acquisition: Option<Calibration>,
    /// False covers both the source-defined nonpositive-gain gate and equality.
    pub adapt_gains: bool,
    pub diagnostics: Vec<String>,
    pub provenance: Value,
}

fn positive(value: f64) -> bool {
    value.is_finite() && value > 0.
}

/// Reconstruct the immutable numeric reference basis solely from archived wire
/// metadata. Used on reopen and every frozen-source edit, including a no-op gain
/// stage, so a forged reference calibration cannot authorize a later copy.
pub(crate) fn reference_from_wire(
    wire: &SpectralImportMetadata,
    detectors: &[String],
) -> Result<Option<Calibration>, String> {
    let info = wire
        .spectra_info
        .as_ref()
        .ok_or("Spectral calibration info is missing")?;
    let spectra = wire
        .spectra
        .as_ref()
        .ok_or("Spectral calibration spectra are missing")?;
    let mut physical = BTreeMap::new();
    let mut qc = BTreeMap::new();
    for family in [&spectra.height, &spectra.area] {
        for (parameter, channel) in family.channel_parameters.iter().zip(&family.channels) {
            if physical
                .insert(parameter.clone(), channel.clone())
                .is_some()
            {
                return Err("Duplicate spectral detector calibration identity".into());
            }
        }
        for (name, value) in family.qc_gain_coefficients.iter().flatten() {
            if qc.insert(name.clone(), *value).is_some() {
                return Err("Duplicate spectral QC calibration identity".into());
            }
        }
    }
    if detectors.is_empty()
        || detectors.iter().collect::<BTreeSet<_>>().len() != detectors.len()
        || detectors.iter().any(|d| !physical.contains_key(d))
    {
        return Err("Spectral calibration detector domain is invalid".into());
    }
    let expand = |map: &BTreeMap<String, f64>| -> Result<BTreeMap<String, f64>, String> {
        detectors
            .iter()
            .map(|d| {
                map.get(&physical[d])
                    .copied()
                    .map(|v| (d.clone(), v))
                    .ok_or_else(|| {
                        format!("Spectral calibration is missing gain for {}", physical[d])
                    })
            })
            .collect()
    };
    let old_gains = info.channel_gains.as_ref().map(expand).transpose()?;
    // Incomplete historical origin maps remain in provenance and cannot prevent
    // execution of a complete *current* reference gain map.
    let origin_gains = info
        .origin_channel_gains
        .as_ref()
        .and_then(|g| expand(g).ok());
    if old_gains.iter().flatten().any(|(_, v)| !v.is_finite()) {
        return Err("Non-finite spectral reference gain".into());
    }
    let reference = old_gains
        .as_ref()
        .filter(|g| {
            g.values().all(|v| positive(*v))
                && info
                    .channel_gains
                    .as_ref()
                    .is_some_and(|all| all.values().all(|v| positive(*v)))
        })
        .map(|g| Calibration {
            instrument_type: wire
                .source_keywords
                .get("$CYT")
                .filter(|s| !s.trim().is_empty())
                .cloned(),
            laser_powers: info.laser_powers.clone(),
            gain_mode: Some(
                if info.is_linear_gain.unwrap_or(true) {
                    "linear"
                } else {
                    "nonlinear"
                }
                .into(),
            ),
            gains: Some(g.clone()),
            // Historical acquisition values are provenance, never the numerical basis.
            origin_gains: origin_gains.filter(|g| g.values().all(|v| positive(*v))),
            qc_gains: (!qc.is_empty()).then_some(qc.clone()),
        });
    if let Some(reference) = &reference {
        reference.validate(detectors)?;
    }
    Ok(reference)
}

/// Do not turn absent acquisition metadata into an identity acquisition record.
pub(crate) fn decode(
    original: &Dataset,
    wire: &SpectralImportMetadata,
    detectors: &[String],
) -> Result<ImportedCalibration, String> {
    let metadata = &original.metadata;
    let info = wire
        .spectra_info
        .as_ref()
        .ok_or("Spectral calibration info is missing")?;
    let spectra = wire
        .spectra
        .as_ref()
        .ok_or("Spectral calibration spectra are missing")?;
    let mut physical = BTreeMap::new();
    let mut qc = BTreeMap::new();
    for family in [&spectra.height, &spectra.area] {
        for (parameter, channel) in family.channel_parameters.iter().zip(&family.channels) {
            if physical
                .insert(parameter.clone(), channel.clone())
                .is_some()
            {
                return Err("Duplicate spectral detector calibration identity".into());
            }
        }
        for (name, value) in family.qc_gain_coefficients.iter().flatten() {
            if qc.insert(name.clone(), *value).is_some() {
                return Err("Duplicate spectral QC calibration identity".into());
            }
        }
    }
    if detectors.is_empty()
        || detectors.iter().collect::<BTreeSet<_>>().len() != detectors.len()
        || detectors.iter().any(|d| !physical.contains_key(d))
    {
        return Err("Spectral calibration detector domain is invalid".into());
    }
    let physical_names: BTreeSet<_> = detectors.iter().map(|d| physical[d].clone()).collect();
    // GetFlChannelGains selects fluorescence channel names by these prefixes.
    if physical_names.iter().any(|n| {
        !["UV", "U", "V", "B", "YG", "Y", "R"]
            .iter()
            .any(|p| n.starts_with(p))
    }) {
        return Err("Unsupported third-party spectral detector gain identity".into());
    }
    let expand = |map: &BTreeMap<String, f64>| -> Result<BTreeMap<String, f64>, String> {
        detectors
            .iter()
            .map(|d| {
                map.get(&physical[d])
                    .copied()
                    .map(|v| (d.clone(), v))
                    .ok_or_else(|| {
                        format!("Spectral calibration is missing gain for {}", physical[d])
                    })
            })
            .collect()
    };
    let reference = reference_from_wire(wire, detectors)?;

    let native = crate::fcs_native_acquisition::decode(original, &physical_names)?;
    // FileManager initializes PMTGain=0 for default non-Cyte2 instruments. A
    // zero setting reads the default PMT voltage -1. Repeated H/A records write
    // the same physical gain in DATA-column order; the last present value wins.
    let mut settings: BTreeMap<String, f32> =
        physical_names.iter().map(|n| (n.clone(), 0.)).collect();
    let mut records = Vec::new();
    let parameter_names = crate::fcs_native_identity::channel_names(original)?
        .unwrap_or_else(|| crate::fcs_native_identity::port_names(original));
    for (index, parameter) in parameter_names
        .iter()
        .enumerate()
        .filter(|_| native.is_none())
    {
        let name = parameter
            .strip_suffix("-H")
            .or_else(|| parameter.strip_suffix("-A"))
            .or_else(|| parameter.strip_suffix("-W"))
            .unwrap_or(parameter);
        if !settings.contains_key(name) {
            continue;
        }
        let key = format!("$P{}V", index + 1);
        let Some(value) = metadata.get(&key) else {
            continue;
        };
        let value = value
            .trim()
            .parse::<f32>()
            .map_err(|_| format!("Invalid acquisition voltage {key}"))?;
        if !value.is_finite() {
            return Err(format!("Non-finite acquisition voltage {key}"));
        }
        settings.insert(name.into(), value);
        records.push(json!({"keyword":key,"physical_channel":name,"parsed_f32":value}));
    }
    let effective: BTreeMap<String, f64> =
        native.as_ref().map(|n| n.gains.clone()).unwrap_or_else(|| {
            settings
                .iter()
                .map(|(name, setting)| {
                    let voltage = if *setting == 0. { -1. } else { *setting };
                    // Both GetPMTGain and GetChannelGain return float, including this product.
                    (name.clone(), (voltage * 1000_f32) as f64)
                })
                .collect()
        });
    if effective.values().any(|v| !v.is_finite()) {
        return Err("Acquisition voltage conversion overflow".into());
    }
    let acquisition_qc = parse_qc(metadata.get("#NCQcGainCoefInfo").map(String::as_str))?;
    let qc_complete = acquisition_qc
        .as_ref()
        .is_some_and(|q| physical.keys().all(|d| q.contains_key(d)));
    let effective_qc = if qc_complete {
        acquisition_qc.clone()
    } else {
        (!qc.is_empty()).then_some(qc)
    };
    // Acquisition belongs to the measured detector data, independently of
    // whether this file carries a usable reference gain map. Preserve it for
    // a later reference paste even when the initial import cannot adapt.
    let acquisition_known = effective.values().all(|v| positive(*v));
    let gate_open = reference.is_some() && acquisition_known;
    let acquisition = if acquisition_known || native.is_some() {
        Some(Calibration {
            instrument_type: wire
                .source_keywords
                .get("$CYT")
                .filter(|s| !s.trim().is_empty())
                .cloned(),
            // Only reconstructed A10 acquisition settings supply laser powers.
            laser_powers: native.as_ref().and_then(|n| n.laser_powers.clone()),
            gain_mode: Some(
                if native.as_ref().is_some_and(|n| n.linear) {
                    "linear"
                } else {
                    "nonlinear"
                }
                .into(),
            ),
            gains: acquisition_known.then(|| expand(&effective)).transpose()?,
            origin_gains: None,
            qc_gains: effective_qc,
        })
    } else {
        None
    };
    if let Some(acquisition) = &acquisition {
        acquisition.validate(detectors)?;
    }
    let source_acquisition = acquisition.as_ref().map(|effective| {
        let mut observed = effective.clone();
        observed.qc_gains = acquisition_qc.clone();
        observed
    });
    let adapt_gains = match (&reference, &acquisition) {
        (Some(old), Some(new)) => {
            gate_open
                && (old.gain_mode != new.gain_mode
                    || old.gains != new.gains
                    || old.qc_gains != new.qc_gains)
        }
        _ => false,
    };
    let reason = if !gate_open {
        "nonpositive_or_missing_gain_gate"
    } else if adapt_gains {
        "explicit_acquisition_gain_change"
    } else {
        "observed_gain_and_qc_equality"
    };
    let diagnostics = if gate_open {
        vec![]
    } else {
        vec!["Imported reference values retained: acquisition gain adaptation is disabled by missing or nonpositive gains".into()]
    };
    Ok(ImportedCalibration {
        reference,
        source_acquisition,
        acquisition,
        adapt_gains,
        diagnostics,
        provenance: json!({
            "version":2,"instrument_path":native.as_ref().map_or("fresh_default_non_a10",|n|n.source_kind),
            "native_acquisition":native.as_ref().map(|n| &n.provenance),
            "instrument_snapshot_present":native.as_ref().is_some_and(|n|n.source_kind=="decoded_native_snapshot"),"effective_gain_mode":if native.as_ref().is_some_and(|n| n.linear) {"linear"} else {"nonlinear"},
            "gain_records":records,"effective_physical_gains":effective,
            "gain_conversion":if native.is_some() {"instrument_bound_native_rules"} else {"parse_f32_PnV_then_multiply_1000_f32"},
            "gain_adaptation":reason,"target_calibration_verified":acquisition_known,
            "laser_settings":native.as_ref().and_then(|n| n.laser_powers.as_ref()),
            "acquisition_qc":acquisition_qc,"qc_fallback_to_reference":!qc_complete,
            "source_origin_gains":info.origin_channel_gains,
        }),
    })
}

pub(crate) fn parse_qc(text: Option<&str>) -> Result<Option<BTreeMap<String, f64>>, String> {
    let Some(text) = text.filter(|s| !s.trim().is_empty()) else {
        return Ok(None);
    };
    let lines: Vec<_> = text.lines().collect();
    if lines.len() < 3
        || lines.len() > 4099
        || !lines[0].starts_with("QcLotId,")
        || !lines[1].starts_with("QcTime,")
    {
        return Err("Invalid imported QC calibration table".into());
    }
    let headers: Vec<_> = lines[2].split(',').collect();
    if headers.iter().collect::<BTreeSet<_>>().len() != headers.len() {
        return Err("Duplicate imported QC calibration column".into());
    }
    let index = |name| {
        headers
            .iter()
            .position(|h| *h == name)
            .ok_or("Missing imported QC calibration column")
    };
    let channel = index("ChannelPara")?;
    let gain = index("Gain")?;
    let mfi = index("Mfi")?;
    let lot = index("LotRatio")?;
    let mut values = BTreeMap::new();
    for line in &lines[3..] {
        let cells: Vec<_> = line.split(',').collect();
        if cells.len() != headers.len() || cells[channel].is_empty() {
            return Err("Invalid imported QC calibration row".into());
        }
        let number = |i: usize| {
            cells[i]
                .trim()
                .parse::<f64>()
                .map_err(|_| "Invalid imported QC calibration value")
        };
        let gain = number(gain)?;
        let mfi = number(mfi)?;
        let lot = number(lot)?;
        if !positive(gain) || !positive(mfi) || (!lot.is_nan() && !positive(lot)) {
            return Err("Imported QC calibration values must be positive".into());
        }
        let coefficient = if lot.is_nan() {
            mfi / gain
        } else {
            (mfi / lot) / gain
        };
        if !positive(coefficient) || values.insert(cells[channel].into(), coefficient).is_some() {
            return Err("Invalid or duplicate imported QC detector calibration".into());
        }
    }
    Ok((!values.is_empty()).then_some(values))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{fcs_spectral_wire, model::Channel};

    fn fixture() -> (Dataset, SpectralImportMetadata, Vec<String>) {
        let metadata = serde_json::from_str(include_str!(
            "../../../fixtures/fcs-spectral-wire-metadata.json"
        ))
        .unwrap();
        let names: Vec<String> = ["BL1-H", "BL2-H", "BL1-A", "BL2-A"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let data = Dataset {
            name: "calibration".into(),
            channels: names
                .iter()
                .map(|name| Channel {
                    name: name.clone(),
                    label: String::new(),
                    range: 16777216.,
                })
                .collect(),
            columns: vec![vec![1.]; 4],
            metadata,
            unavailable_channels: BTreeMap::new(),
        };
        let wire = fcs_spectral_wire::decode(&data.metadata).unwrap().unwrap();
        (data, wire, names)
    }

    #[test]
    fn missing_acquisition_skips_without_fabricating_equal_basis() {
        let (data, wire, names) = fixture();
        let result = decode(&data, &wire, &names).unwrap();
        assert!(!result.adapt_gains);
        assert!(result.acquisition.is_none());
        assert_eq!(result.reference.unwrap().gains.unwrap()["BL1-H"], 150.);
        assert_eq!(
            result.provenance["gain_adaptation"],
            "nonpositive_or_missing_gain_gate"
        );
        assert_eq!(result.provenance["effective_physical_gains"]["BL1"], -1000.);
    }

    #[test]
    fn explicit_voltages_use_last_physical_record_and_f32_conversion() {
        let (mut data, wire, names) = fixture();
        data.metadata.insert("$P1V".into(), "0.15".into());
        data.metadata.insert("$P2V".into(), "0.22".into());
        data.metadata.insert("$P3V".into(), "0.300000017".into());
        let result = decode(&data, &wire, &names).unwrap();
        let gains = result.acquisition.unwrap().gains.unwrap();
        let expected = ("0.300000017".parse::<f32>().unwrap() * 1000_f32) as f64;
        assert_eq!(gains["BL1-H"], expected);
        assert_eq!(gains["BL1-A"], expected);
        assert_eq!(gains["BL2-A"], 220.);
        assert!(result.adapt_gains);
        assert_eq!(result.provenance["qc_fallback_to_reference"], true);
    }

    #[test]
    fn observed_equality_preserves_non_normalized_source_vectors() {
        let (mut data, wire, names) = fixture();
        data.metadata.insert("$P1V".into(), "0.15".into());
        data.metadata.insert("$P2V".into(), "0.22".into());
        let before = wire.spectra.clone();
        let result = decode(&data, &wire, &names).unwrap();
        assert!(!result.adapt_gains);
        assert!(result.acquisition.is_some());
        assert_eq!(
            result.provenance["gain_adaptation"],
            "observed_gain_and_qc_equality"
        );
        assert_eq!(wire.spectra, before);
    }

    #[test]
    fn zero_setting_and_incomplete_physical_coverage_close_global_gate() {
        let (mut data, wire, names) = fixture();
        data.metadata.insert("$P1V".into(), "0.3".into());
        assert!(decode(&data, &wire, &names).unwrap().acquisition.is_none());
        data.metadata.insert("$P2V".into(), "0.22".into());
        data.metadata.insert("$P3V".into(), "0".into());
        assert!(decode(&data, &wire, &names).unwrap().acquisition.is_none());
    }

    #[test]
    fn default_mode_conflict_invalidates_only_when_gain_gate_opens() {
        let (mut data, mut wire, names) = fixture();
        wire.spectra_info.as_mut().unwrap().is_linear_gain = Some(true);
        assert!(decode(&data, &wire, &names).is_ok());
        data.metadata.insert("$P1V".into(), "0.15".into());
        data.metadata.insert("$P2V".into(), "0.22".into());
        let calibration = decode(&data, &wire, &names).unwrap();
        assert!(calibration.adapt_gains);
        assert_ne!(
            calibration.reference.unwrap().gain_mode,
            calibration.acquisition.unwrap().gain_mode
        );
    }

    #[test]
    fn opaque_native_instrument_is_not_treated_as_default_instrument() {
        let (mut data, wire, names) = fixture();
        for key in ["#NCCytometerInfo", "#NCStatusLaser1", "#NCFLConfig"] {
            data.metadata.insert(key.into(), "native".into());
            assert!(decode(&data, &wire, &names).is_err());
            data.metadata.remove(key);
        }
    }

    #[test]
    fn qc_table_uses_ordered_division_nan_lot_and_complete_fallback() {
        let table="QcLotId,synthetic\r\nQcTime,2026-10-14\r\nChannelPara,Gain,Mfi,LotRatio\r\nBL1-H,2,15,3\r\nBL2-H,2,8,NaN";
        let parsed = parse_qc(Some(table)).unwrap().unwrap();
        assert_eq!(parsed["BL1-H"], 2.5);
        assert_eq!(parsed["BL2-H"], 4.);
        let (mut data, wire, names) = fixture();
        data.metadata
            .insert("#NCQcGainCoefInfo".into(), table.into());
        data.metadata.insert("$P1V".into(), "0.15".into());
        data.metadata.insert("$P2V".into(), "0.22".into());
        let result = decode(&data, &wire, &names).unwrap();
        assert_eq!(result.acquisition.unwrap().qc_gains.unwrap()["BL1-H"], 1.25);
        assert_eq!(result.provenance["qc_fallback_to_reference"], true);
        assert!(parse_qc(Some(&format!("{table}\r\nBL1-H,1,2,1"))).is_err());
    }

    #[test]
    fn complete_acquisition_qc_replaces_reference_fallback() {
        let (mut data, wire, names) = fixture();
        data.metadata.insert("$P1V".into(), "0.15".into());
        data.metadata.insert("$P2V".into(), "0.22".into());
        data.metadata.insert("#NCQcGainCoefInfo".into(),
            "QcLotId,test\nQcTime,test\nChannelPara,Gain,Mfi,LotRatio\nBL1-H,2,6,1\nBL2-H,2,8,1\nBL1-A,2,10,1\nBL2-A,2,12,1".into());
        let result = decode(&data, &wire, &names).unwrap();
        assert_eq!(result.provenance["qc_fallback_to_reference"], false);
        assert_eq!(result.acquisition.unwrap().qc_gains.unwrap()["BL1-A"], 5.);
        assert!(result.adapt_gains);
    }

    #[test]
    fn historical_origins_do_not_replace_current_gain_or_close_gate() {
        let (mut data, mut wire, names) = fixture();
        data.metadata.insert("$P1V".into(), "0.15".into());
        data.metadata.insert("$P2V".into(), "0.22".into());
        wire.spectra_info.as_mut().unwrap().origin_channel_gains =
            Some(BTreeMap::from([("BL1".into(), 999.)]));
        let result = decode(&data, &wire, &names).unwrap();
        assert!(!result.adapt_gains);
        let reference = result.reference.unwrap();
        assert_eq!(reference.gains.unwrap()["BL1-H"], 150.);
        assert!(reference.origin_gains.is_none());
        assert_eq!(result.provenance["source_origin_gains"]["BL1"], 999.);
    }

    #[test]
    fn voltage_mapping_uses_canonical_identity_at_original_parameter_index() {
        let (mut data, wire, names) = fixture();
        data.channels[0].name = "port-H".into();
        data.metadata.insert("$P1R".into(), "16777216".into());
        data.metadata.insert("#NCP0C".into(), "1".into());
        data.metadata.insert("$P1V".into(), "0.3".into());
        data.metadata.insert("$P2V".into(), "0.22".into());
        let result = decode(&data, &wire, &names).unwrap();
        let gains = result.acquisition.unwrap().gains.unwrap();
        assert_eq!(gains["BL1-H"], 300.);
        assert_eq!(gains["BL1-A"], 300.);
        assert_eq!(result.provenance["gain_records"][0]["keyword"], "$P1V");
        assert_eq!(
            result.provenance["gain_records"][0]["physical_channel"],
            "BL1"
        );
        assert!(result.adapt_gains);
    }

    #[test]
    fn source_only_reference_derivation_is_independent_of_acquisition_override() {
        let (mut data, mut wire, names) = fixture();
        wire.source_keywords
            .insert("$CYT".into(), "Archived instrument".into());
        data.metadata
            .insert("$CYT".into(), "Different current label".into());
        let source = reference_from_wire(&wire, &names).unwrap();
        let decoded = decode(&data, &wire, &names).unwrap();
        assert_eq!(decoded.reference, source);
        assert_eq!(
            source.unwrap().instrument_type.as_deref(),
            Some("Archived instrument")
        );
        assert!(!decoded.adapt_gains);
    }

    #[test]
    fn known_recipient_acquisition_survives_missing_reference_gains() {
        let (mut data, mut wire, names) = fixture();
        wire.spectra_info.as_mut().unwrap().channel_gains = None;
        wire.source_keywords
            .insert("$CYT".into(), "Recipient instrument".into());
        data.metadata.insert("$P1V".into(), "0.3".into());
        data.metadata.insert("$P2V".into(), "0.44".into());
        let result = decode(&data, &wire, &names).unwrap();
        assert!(result.reference.is_none());
        assert!(!result.adapt_gains);
        let acquisition = result.acquisition.unwrap();
        assert_eq!(
            acquisition.instrument_type.as_deref(),
            Some("Recipient instrument")
        );
        let gains = acquisition.gains.unwrap();
        assert_eq!(gains["BL1-H"], 300.);
        assert_eq!(gains["BL1-A"], 300.);
        assert_eq!(gains["BL2-H"], 440.);
        assert_eq!(result.provenance["target_calibration_verified"], true);
        assert_eq!(
            result.provenance["gain_adaptation"],
            "nonpositive_or_missing_gain_gate"
        );
    }

    #[test]
    fn absent_observed_qc_remains_absent_despite_effective_reference_fallback() {
        let (mut data, wire, names) = fixture();
        data.metadata.insert("$P1V".into(), "0.3".into());
        data.metadata.insert("$P2V".into(), "0.44".into());
        let result = decode(&data, &wire, &names).unwrap();
        let observed = result.source_acquisition.unwrap();
        let effective = result.acquisition.unwrap();
        assert!(observed.qc_gains.is_none());
        assert_eq!(effective.qc_gains.unwrap()["BL1-H"], 1.25);
        assert_eq!(observed.gains, effective.gains);
    }

    #[test]
    fn partial_observed_qc_is_preserved_without_filling_from_reference() {
        let (mut data, wire, names) = fixture();
        data.metadata.insert("$P1V".into(), "0.3".into());
        data.metadata.insert("$P2V".into(), "0.44".into());
        data.metadata.insert(
            "#NCQcGainCoefInfo".into(),
            "QcLotId,test\nQcTime,test\nChannelPara,Gain,Mfi,LotRatio\nBL1-H,2,6,1".into(),
        );
        let result = decode(&data, &wire, &names).unwrap();
        let observed = result.source_acquisition.unwrap().qc_gains.unwrap();
        let effective = result.acquisition.unwrap().qc_gains.unwrap();
        assert_eq!(observed, BTreeMap::from([("BL1-H".into(), 3.)]));
        assert_eq!(effective.len(), 4);
        assert_eq!(effective["BL1-H"], 1.25);
        assert_eq!(result.provenance["qc_fallback_to_reference"], true);
    }
}
