//! Effective acquisition inputs reconstructed from an archived SampleGraph.
//! Source defaults are applied only to freshly projected archive fields and
//! recorded explicitly; this is not a machine-global instrument fallback.
use crate::{
    ncf_acquisition_calibration::{self, NcfAcquisitionLaser, NcfAcquisitionQc, SavedQcLotRatio},
    ncf_acquisition_instrument::{self, ResolvedChannelGain, SavedAcquisitionInstrument},
    ncf_acquisition_selection::{self, NcfAcquisitionSelection},
    ncf_saved_state::SavedField,
    ncf_spectral_transition::SavedLaserTarget,
};
use serde::Serialize;
use std::collections::BTreeMap;

type Map = BTreeMap<String, f64>;

#[derive(Debug, Clone, Serialize)]
pub struct AcquisitionQcMaps {
    pub height: Option<Map>,
    pub area: Option<Map>,
    pub diagnostics: Vec<String>,
}
#[derive(Debug, Clone, Serialize)]
pub struct AcquisitionLaserMaps {
    pub target: SavedLaserTarget,
    pub diagnostics: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AcquisitionGainMaps {
    pub channel_gains: Map,
    pub channels: Vec<ResolvedChannelGain>,
    pub diagnostics: Vec<String>,
}
#[derive(Debug, Clone, Serialize)]
pub struct NcfEffectiveAcquisition {
    pub selection: NcfAcquisitionSelection,
    pub instrument: SavedField<SavedAcquisitionInstrument>,
    /// Raw full/Lite identity evidence, separate from gain calibration.
    pub import_instrument: SavedField<crate::ncf_import_instrument::SavedImportInstrumentContext>,
    /// Enabled physical membership for library compatibility, not plot order.
    pub import_channels: SavedField<crate::ncf_import_channels::NativeImportChannels>,
    pub linear_gain: SavedField<bool>,
    pub gains: SavedField<AcquisitionGainMaps>,
    pub qc: SavedField<AcquisitionQcMaps>,
    /// The unfiltered acquisition dictionary used by setup assembly. Unlike
    /// reference adaptation, assembly does not require complete H/A coverage.
    pub source_qc: SavedField<Map>,
    pub lasers: SavedField<AcquisitionLaserMaps>,
    pub diagnostics: Vec<String>,
}
fn projected<T>(result: Result<T, String>) -> SavedField<T> {
    match result {
        Ok(value) => SavedField::Decoded { value },
        Err(error) => SavedField::Invalid { error },
    }
}

/// Resolve each independent context from fresh source bytes. A failed gain
/// lookup does not erase inspectable QC/laser information, or vice versa.
pub fn resolve_graph(bytes: &[u8]) -> Result<NcfEffectiveAcquisition, String> {
    let doc = crate::nrbf::parse(bytes)?;
    let graph = doc.root()?.as_class().ok_or("Expected SampleGraph")?;
    let raw = ncf_acquisition_calibration::inspect(&doc, graph)?;
    let selection = ncf_acquisition_selection::inspect(&doc, graph, &raw)?;
    let instrument = ncf_acquisition_instrument::inspect(&doc, graph)?;
    let import_instrument = crate::ncf_import_instrument::inspect_graph(&doc)?;
    let import_channels = projected(crate::ncf_import_channels::resolve(&raw, &instrument));
    let mut diagnostics = vec![
        "Saved acquired-stream context only; no machine-global instrument substitution".into(),
    ];
    let linear_gain = projected(scalar(
        &raw.linear_gain,
        false,
        "linear gain mode",
        &mut diagnostics,
    ));
    let gains = projected((|| {
        let selected = required(&selection.gain_channels, "selected gain channels")?;
        let mut result = AcquisitionGainMaps {
            channel_gains: Map::new(),
            channels: vec![],
            diagnostics: vec![],
        };
        if selected.is_empty() {
            return Ok(result);
        }
        let instrument = required(&instrument, "source instrument")?;
        let gain_is_gain = scalar(
            &raw.pmt_gain_is_gain,
            false,
            "PMT gain representation",
            &mut result.diagnostics,
        )?;
        for channel in selected {
            let pmt = scalar(&channel.pmt_gain, 0., "PMT gain", &mut result.diagnostics)?;
            let resolved = ncf_acquisition_instrument::resolve_channel_gain(
                instrument,
                channel.id,
                pmt,
                gain_is_gain,
            )?;
            if !resolved.gain.is_finite() {
                return Err(format!("Nonfinite channel gain: {}", channel.name));
            }
            if result
                .channel_gains
                .insert(channel.name.clone(), resolved.gain)
                .is_some()
            {
                return Err(format!("Duplicate effective gain key: {}", channel.name));
            }
            result.channels.push(resolved);
        }
        Ok(result)
    })());
    let qc = projected((|| {
        qc_maps(
            &raw.qc_gain_info,
            required(&selection.height_parameters, "height parameters")?,
            required(&selection.area_parameters, "area parameters")?,
        )
    })());
    let source_qc = match qc_dictionary(&raw.qc_gain_info) {
        Ok(Some(value)) => SavedField::Decoded { value },
        Ok(None) => SavedField::Null,
        Err(error) => SavedField::Invalid { error },
    };
    let lasers = projected((|| {
        let channels = required(
            &raw.channels,
            "FL channel configuration for laser exclusions",
        )?;
        let unchecked = match &channels.unchecked_lasers {
            SavedField::Missing | SavedField::Null => None,
            _ => Some(required(&channels.unchecked_lasers, "unchecked lasers")?.as_slice()),
        };
        let synthesized;
        let mut callback = false;
        let rows = match &raw.laser_settings {
            SavedField::Missing | SavedField::Null => {
                synthesized = ncf_acquisition_instrument::synthesized_laser_settings(required(
                    &instrument,
                    "source instrument for laser defaults",
                )?)?;
                callback = true;
                synthesized.as_deref()
            }
            _ => Some(required(&raw.laser_settings, "laser settings")?.as_slice()),
        };
        let mut result = laser_maps(rows, unchecked)?;
        if callback {
            result.diagnostics.push("Absent/null laser settings resolved using saved-instrument deserialization defaults".into());
        }
        if matches!(channels.unchecked_lasers, SavedField::Missing) {
            result
                .diagnostics
                .push("Unchecked lasers absent; native CLR null exclusion list applied".into());
        }
        Ok(result)
    })());
    Ok(NcfEffectiveAcquisition {
        import_instrument,
        import_channels,
        selection,
        instrument,
        linear_gain,
        gains,
        qc,
        source_qc,
        lasers,
        diagnostics,
    })
}

fn required<'a, T>(field: &'a SavedField<T>, name: &str) -> Result<&'a T, String> {
    match field {
        SavedField::Decoded { value } => Ok(value),
        SavedField::Invalid { error } => Err(format!("Invalid acquisition {name}: {error}")),
        SavedField::Missing => Err(format!("Missing acquisition {name}")),
        SavedField::Null => Err(format!("Null acquisition {name}")),
    }
}
fn scalar<T: Copy>(
    field: &SavedField<T>,
    default: T,
    name: &str,
    notes: &mut Vec<String>,
) -> Result<T, String> {
    if matches!(field, SavedField::Missing) {
        notes.push(format!(
            "{name}: serialized field absent; native CLR default applied"
        ));
        Ok(default)
    } else {
        required(field, name).copied()
    }
}

/// Native QC dictionary construction and all-or-nothing H/A coverage selection.
/// A missing saved root is the CLR null default, not missing historical metadata:
/// callers must use a projection freshly read from the original archive.
pub fn qc_maps(
    raw: &SavedField<NcfAcquisitionQc>,
    height: &[String],
    area: &[String],
) -> Result<AcquisitionQcMaps, String> {
    let mut out = AcquisitionQcMaps {
        height: None,
        area: None,
        diagnostics: vec![],
    };
    let root = match raw {
        SavedField::Missing | SavedField::Null => {
            out.diagnostics
                .push("No saved acquisition QC object; both pulse maps are unavailable".into());
            return Ok(out);
        }
        _ => required(raw, "QC object")?,
    };
    let rows = match &root.rows {
        SavedField::Missing | SavedField::Null => &[][..],
        _ => required(&root.rows, "QC rows")?.as_slice(),
    };
    if rows.len() > 10_000 || height.len() > 4096 || area.len() > 4096 {
        return Err("Acquisition QC collection exceeds bounds".into());
    }
    let mut indexed = BTreeMap::new();
    for row in rows {
        let key = required(&row.channel_parameter, "QC channel parameter")?;
        if indexed.insert(key, row).is_some() {
            return Err(format!("Duplicate acquisition QC key: {key}"));
        }
    }
    if height.iter().chain(area).any(|p| !indexed.contains_key(p)) {
        out.diagnostics.push("Acquisition QC does not cover both complete pulse parameter sets; both maps are unavailable".into());
        return Ok(out);
    }
    let mut compute = |parameters: &[String]| -> Result<Map, String> {
        let mut result = Map::new();
        for key in parameters {
            let row = indexed[key];
            let gain = scalar(&row.gain, 0., "QC gain", &mut out.diagnostics)?;
            let mfi = scalar(&row.mfi, 0., "QC MFI", &mut out.diagnostics)?;
            let ratio = if matches!(row.lot_ratio, SavedField::Missing) {
                out.diagnostics.push(
                    "QC lot ratio: serialized field absent; native CLR zero default applied".into(),
                );
                &SavedQcLotRatio::Finite { value: 0. }
            } else {
                required(&row.lot_ratio, "QC lot ratio")?
            };
            let coefficient = match ratio {
                SavedQcLotRatio::Nan => mfi / gain,
                SavedQcLotRatio::Finite { value } => mfi / value / gain,
            };
            if !coefficient.is_finite() {
                return Err(format!(
                    "Nonfinite effective acquisition QC coefficient: {key}"
                ));
            }
            if result.insert(key.clone(), coefficient).is_some() {
                return Err(format!("Duplicate selected QC parameter: {key}"));
            }
        }
        Ok(result)
    };
    out.height = Some(compute(height)?);
    out.area = Some(compute(area)?);
    Ok(out)
}

fn qc_dictionary(raw: &SavedField<NcfAcquisitionQc>) -> Result<Option<Map>, String> {
    let root = match raw {
        SavedField::Missing | SavedField::Null => return Ok(None),
        _ => required(raw, "QC object")?,
    };
    let rows = match &root.rows {
        SavedField::Missing | SavedField::Null => return Ok(Some(Map::new())),
        _ => required(&root.rows, "QC rows")?,
    };
    if rows.len() > 10_000 {
        return Err("Acquisition QC collection exceeds bounds".into());
    }
    let keys = rows
        .iter()
        .map(|r| required(&r.channel_parameter, "QC channel parameter").cloned())
        .collect::<Result<Vec<_>, _>>()?;
    Ok(qc_maps(raw, &keys, &[])?.height)
}

pub fn laser_maps(
    rows: Option<&[NcfAcquisitionLaser]>,
    unchecked: Option<&[i32]>,
) -> Result<AcquisitionLaserMaps, String> {
    let mut out = AcquisitionLaserMaps {
        target: SavedLaserTarget {
            laser_powers: None,
            laser_power_percentages: None,
        },
        diagnostics: vec![],
    };
    let Some(rows) = rows else {
        return Ok(out);
    };
    if rows.len() > 10_000 || unchecked.is_some_and(|v| v.len() > 10_000) {
        return Err("Acquisition laser collection exceeds bounds".into());
    }
    let mut powers = Map::new();
    let mut percentages = Map::new();
    for row in rows {
        let id = scalar(&row.id, 0, "laser ID", &mut out.diagnostics)?;
        if id == -1 || unchecked.is_some_and(|v| v.contains(&id)) {
            continue;
        }
        let name = match id {
            0 => "nm405",
            1 => "nm488",
            2 => "nm640",
            3 => "nm561",
            4 => "nm349",
            5 => "Count",
            _ => return Err(format!("Unknown acquisition laser enum: {id}")),
        };
        let max = scalar(
            &row.max_power,
            0.,
            "laser maximum power",
            &mut out.diagnostics,
        )?;
        let percentage = scalar(
            &row.power_percentage,
            0.,
            "laser percentage",
            &mut out.diagnostics,
        )?;
        let power = max * percentage;
        if !max.is_finite() || !percentage.is_finite() || !power.is_finite() {
            return Err(format!("Nonfinite effective laser power: {name}"));
        }
        if powers.insert(name.into(), power).is_some() {
            return Err(format!("Duplicate selected laser: {name}"));
        }
        percentages.insert(name.into(), percentage);
    }
    if !powers.is_empty() {
        out.target.laser_powers = Some(powers);
        out.target.laser_power_percentages = Some(percentages);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ncf_acquisition_calibration::NcfAcquisitionQcRow;

    fn d<T>(value: T) -> SavedField<T> {
        SavedField::Decoded { value }
    }
    fn invalid<T>() -> SavedField<T> {
        SavedField::Invalid {
            error: "authored malformed field".into(),
        }
    }
    fn names(values: &[&str]) -> Vec<String> {
        values.iter().map(|s| (*s).into()).collect()
    }
    fn row(key: &str, gain: f64, mfi: f64, ratio: SavedQcLotRatio) -> NcfAcquisitionQcRow {
        NcfAcquisitionQcRow {
            row_index: 0,
            channel_parameter: d(key.into()),
            gain: d(gain),
            mfi: d(mfi),
            lot_ratio: d(ratio),
            unprojected_fields: vec![],
        }
    }
    fn qc(rows: SavedField<Vec<NcfAcquisitionQcRow>>) -> SavedField<NcfAcquisitionQc> {
        d(NcfAcquisitionQc {
            lot_id: SavedField::Missing,
            rows,
            unprojected_fields: vec![],
        })
    }
    fn laser(id: i32, max: f64, fraction: f64) -> NcfAcquisitionLaser {
        NcfAcquisitionLaser {
            row_index: 0,
            id: d(id),
            max_power: d(max),
            power_percentage: d(fraction),
            unprojected_fields: vec![],
        }
    }

    // QcGainCoefInfo.GetQcGainCoefs returns an empty dictionary for a present
    // object with null/empty rows. RefSpectras coverage with no parameters is
    // then vacuously complete, unlike a null QC object.
    #[test]
    fn present_empty_qc_and_absent_qc_have_distinct_empty_selection_results() {
        for rows in [SavedField::Missing, SavedField::Null, d(vec![])] {
            let raw = qc(rows);
            let empty = qc_maps(&raw, &[], &[]).unwrap();
            assert_eq!(empty.height, Some(Map::new()));
            assert_eq!(empty.area, Some(Map::new()));
            let incomplete = qc_maps(&raw, &names(&["BL1-H"]), &[]).unwrap();
            assert!(incomplete.height.is_none() && incomplete.area.is_none());
        }
        for raw in [SavedField::Missing, SavedField::Null] {
            let absent = qc_maps(&raw, &[], &[]).unwrap();
            assert!(absent.height.is_none() && absent.area.is_none());
            assert!(!absent.diagnostics.is_empty());
        }
    }

    #[test]
    fn duplicate_unselected_qc_keys_fail_before_coverage_selection() {
        let one = row("not-selected", 2., 10., SavedQcLotRatio::Nan);
        let raw = qc(d(vec![one.clone(), one]));
        assert!(qc_maps(&raw, &[], &[])
            .unwrap_err()
            .contains("Duplicate acquisition QC key"));
        assert!(qc_maps(&raw, &names(&["missing-H"]), &[])
            .unwrap_err()
            .contains("Duplicate acquisition QC key"));
        let valid = qc(d(vec![row("BL1-H", 2., 10., SavedQcLotRatio::Nan)]));
        assert!(qc_maps(&valid, &names(&["BL1-H", "BL1-H"]), &[])
            .unwrap_err()
            .contains("Duplicate selected QC parameter"));
    }

    #[test]
    fn qc_coverage_requires_both_pulses_but_does_not_require_unselected_coefficients() {
        let mut extra = row("extra", 0., 0., SavedQcLotRatio::Nan);
        extra.gain = invalid();
        extra.lot_ratio = invalid();
        let raw = qc(d(vec![row("BL1-H", 4., 20., SavedQcLotRatio::Nan), extra]));
        let result = qc_maps(&raw, &names(&["BL1-H"]), &[]).unwrap();
        assert_eq!(result.height.unwrap()["BL1-H"], 5.);
        assert_eq!(result.area, Some(Map::new()));
        let incomplete = qc_maps(&raw, &names(&["BL1-H"]), &names(&["BL1-A"])).unwrap();
        assert!(incomplete.height.is_none() && incomplete.area.is_none());
    }

    #[test]
    fn assembly_dictionary_retains_partial_qc_before_coverage_filtering() {
        let raw = qc(d(vec![row("BL1-H", 4., 20., SavedQcLotRatio::Nan)]));
        let effective = qc_maps(&raw, &names(&["BL1-H"]), &names(&["BL1-A"])).unwrap();
        assert!(effective.height.is_none() && effective.area.is_none());
        assert_eq!(
            qc_dictionary(&raw).unwrap(),
            Some(Map::from([("BL1-H".into(), 5.)]))
        );
        assert_eq!(qc_dictionary(&SavedField::Null).unwrap(), None);
        assert_eq!(qc_dictionary(&qc(d(vec![]))).unwrap(), Some(Map::new()));
        let bad = qc(d(vec![row("extra", 0., 1., SavedQcLotRatio::Nan)]));
        assert!(qc_dictionary(&bad).is_err());
    }

    // Native GainCoef is mfi / lotRatio / gain, in this order. An algebraically
    // rearranged denominator can change overflow/underflow and the result.
    #[test]
    fn qc_nan_sentinel_and_finite_ratio_preserve_arithmetic_order() {
        let raw = qc(d(vec![
            row("nan", 1e308, 1e308, SavedQcLotRatio::Nan),
            row("finite", 4., 20., SavedQcLotRatio::Finite { value: 2. }),
            row(
                "underflow",
                1e-308,
                1e-308,
                SavedQcLotRatio::Finite { value: 1e308 },
            ),
        ]));
        let actual = qc_maps(&raw, &names(&["nan", "finite", "underflow"]), &[])
            .unwrap()
            .height
            .unwrap();
        assert_eq!(actual["nan"], 1.);
        assert_eq!(actual["finite"], 2.5);
        assert_eq!(actual["underflow"], 0.);
        let raw = qc(d(vec![row(
            "overflow",
            1e308,
            1e308,
            SavedQcLotRatio::Finite { value: 1e-308 },
        )]));
        assert!(qc_maps(&raw, &names(&["overflow"]), &[])
            .unwrap_err()
            .contains("Nonfinite effective acquisition QC"));
        let raw = qc(d(vec![row(
            "zero",
            4.,
            20.,
            SavedQcLotRatio::Finite { value: 0. },
        )]));
        assert!(qc_maps(&raw, &names(&["zero"]), &[]).is_err());
    }

    #[test]
    fn qc_missing_numeric_fields_apply_clr_zero_without_hiding_unusable_ratios() {
        let mut item = row("BL1-H", 2., 7., SavedQcLotRatio::Nan);
        item.mfi = SavedField::Missing;
        let result = qc_maps(&qc(d(vec![item.clone()])), &names(&["BL1-H"]), &[]).unwrap();
        assert_eq!(result.height.unwrap()["BL1-H"], 0.);
        assert!(result
            .diagnostics
            .iter()
            .any(|s| s.contains("QC MFI") && s.contains("CLR default")));
        item.mfi = d(7.);
        item.gain = SavedField::Missing;
        assert!(qc_maps(&qc(d(vec![item.clone()])), &names(&["BL1-H"]), &[]).is_err());
        item.gain = d(2.);
        item.lot_ratio = SavedField::Missing;
        assert!(qc_maps(&qc(d(vec![item.clone()])), &names(&["BL1-H"]), &[]).is_err());
        item.lot_ratio = d(SavedQcLotRatio::Nan);
        item.mfi = SavedField::Null;
        assert!(qc_maps(&qc(d(vec![item])), &names(&["BL1-H"]), &[])
            .unwrap_err()
            .contains("Null acquisition QC MFI"));
    }

    // UnmixManager filters NotExist/unchecked rows before projecting powers or
    // constructing dictionary keys. Excluded duplicates must not poison input.
    #[test]
    fn excluded_lasers_skip_invalid_power_and_duplicate_keys() {
        let mut excluded = laser(1, 100., 1.);
        excluded.max_power = invalid();
        excluded.power_percentage = SavedField::Null;
        let mut absent = excluded.clone();
        absent.id = d(-1);
        let rows = vec![excluded.clone(), excluded, absent, laser(2, 120., 0.5)];
        let actual = laser_maps(Some(&rows), Some(&[1])).unwrap();
        assert_eq!(
            actual.target.laser_powers.unwrap(),
            Map::from([("nm640".into(), 60.)])
        );
        assert_eq!(
            actual.target.laser_power_percentages.unwrap(),
            Map::from([("nm640".into(), 0.5)])
        );
        assert!(laser_maps(Some(&rows), None).is_err());
        // Even an otherwise unknown enum is removed by explicit exclusion first.
        assert!(laser_maps(Some(&[laser(999, 1., 1.)]), Some(&[999]))
            .unwrap()
            .target
            .laser_powers
            .is_none());
    }

    #[test]
    fn selected_laser_duplicates_are_errors_and_fraction_is_not_percent_units() {
        let rows = [laser(1, 100., 0.25), laser(1, 200., 0.5)];
        assert!(laser_maps(Some(&rows), None)
            .unwrap_err()
            .contains("Duplicate selected laser"));
        let actual = laser_maps(Some(&rows[..1]), None).unwrap();
        assert_eq!(actual.target.laser_powers.unwrap()["nm488"], 25.);
        assert_eq!(
            actual.target.laser_power_percentages.unwrap()["nm488"],
            0.25
        );
        let count = laser_maps(Some(&[laser(5, 2., 3.)]), None).unwrap();
        assert_eq!(count.target.laser_powers.unwrap()["Count"], 6.);
    }

    #[test]
    fn absent_empty_and_fully_excluded_laser_targets_are_null_not_empty_maps() {
        for result in [
            laser_maps(None, None),
            laser_maps(Some(&[]), None),
            laser_maps(Some(&[laser(-1, 1., 1.)]), None),
            laser_maps(Some(&[laser(0, 1., 1.), laser(1, 1., 1.)]), Some(&[0, 1])),
        ] {
            let actual = result.unwrap();
            assert!(actual.target.laser_powers.is_none());
            assert!(actual.target.laser_power_percentages.is_none());
        }
    }

    #[test]
    fn laser_missing_defaults_and_nonfinite_products_are_explicit() {
        let row = NcfAcquisitionLaser {
            row_index: 0,
            id: SavedField::Missing,
            max_power: SavedField::Missing,
            power_percentage: SavedField::Missing,
            unprojected_fields: vec![],
        };
        let actual = laser_maps(Some(&[row]), None).unwrap();
        assert_eq!(actual.target.laser_powers.unwrap()["nm405"], 0.);
        assert_eq!(actual.target.laser_power_percentages.unwrap()["nm405"], 0.);
        assert_eq!(actual.diagnostics.len(), 3);
        let mut row = laser(1, 10., 1.);
        row.max_power = SavedField::Null;
        assert!(laser_maps(Some(&[row]), None)
            .unwrap_err()
            .contains("Null acquisition laser maximum power"));
        assert!(laser_maps(Some(&[laser(1, 1e308, 2.)]), None)
            .unwrap_err()
            .contains("Nonfinite effective laser power"));
        assert!(laser_maps(Some(&[laser(1, f64::NAN, 1.)]), None).is_err());
        // Finite saved values are not constrained by a newly invented positivity rule.
        assert_eq!(
            laser_maps(Some(&[laser(1, -10., 0.5)]), None)
                .unwrap()
                .target
                .laser_powers
                .unwrap()["nm488"],
            -5.
        );
    }

    #[test]
    fn effective_helpers_enforce_collection_bounds() {
        let rows = vec![laser(-1, 1., 1.); 10_001];
        assert!(laser_maps(Some(&rows), None)
            .unwrap_err()
            .contains("exceeds bounds"));
        assert!(laser_maps(Some(&[]), Some(&vec![0; 10_001])).is_err());
        let raw = qc(d(vec![row("unused", 1., 1., SavedQcLotRatio::Nan); 10_001]));
        assert!(qc_maps(&raw, &[], &[])
            .unwrap_err()
            .contains("exceeds bounds"));
        assert!(qc_maps(&qc(d(vec![])), &vec!["x".into(); 4097], &[]).is_err());
    }
}
