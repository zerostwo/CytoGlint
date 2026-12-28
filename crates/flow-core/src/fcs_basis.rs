//! Immutable, source-bound interpretation of processed ordinary FCS values.
//! Reconstructed measurements are derived data; original DATA values stay intact.
use crate::{
    compensation::CompensationState,
    fcs_compensation::{indexed, lookup, normalized_key, FcsCompensationStatus},
    model::Dataset,
};
use serde::{Deserialize, Serialize};

type BasisError = (String, FcsCompensationStatus, String);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FcsImportBasis {
    pub version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel_names: Option<Vec<String>>,
    pub post_gains: Vec<f64>,
    pub scales: Vec<f64>,
    pub time_multipliers: Vec<f64>,
    pub channels: Vec<usize>,
    pub remix_matrix: Option<Vec<Vec<f64>>>,
    pub ranges: Vec<f64>,
}

pub(crate) fn has_markers(data: &Dataset) -> bool {
    data.metadata.keys().any(|key| {
        let key = normalized_key(key);
        indexed(&key, "NCPOSTGAINP", "G") || indexed(&key, "NCP", "SCALE")
    })
}
fn invalid(key: &str, message: &str) -> BasisError {
    (key.into(), FcsCompensationStatus::Invalid, message.into())
}
fn unsupported(key: &str, message: &str) -> BasisError {
    (
        key.into(),
        FcsCompensationStatus::Unsupported,
        message.into(),
    )
}
fn value<'a>(data: &'a Dataset, key: &str) -> Result<Option<&'a str>, BasisError> {
    lookup(&data.metadata, key)
        .map(|v| v.map(|(_, value)| value.trim()))
        .map_err(|key| invalid(&key, "Import-basis keyword has ambiguous case variants"))
}
fn positive(data: &Dataset, key: &str) -> Result<f64, BasisError> {
    value(data, key)?
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.)
        .ok_or_else(|| {
            invalid(
                key,
                "Import-basis values must be complete, finite and positive",
            )
        })
}
fn vector(data: &Dataset, prefix: &str, suffix: &str) -> Result<Option<Vec<f64>>, BasisError> {
    let active = (1..=data.channels.len())
        .map(|i| value(data, &format!("{prefix}{i}{suffix}")))
        .collect::<Result<Vec<_>, _>>()?
        .iter()
        .any(|v| v.is_some_and(|v| !v.is_empty()));
    if !active {
        return Ok(None);
    }
    (1..=data.channels.len())
        .map(|i| positive(data, &format!("{prefix}{i}{suffix}")))
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}

// Static parameter type/range conventions, independently expressed from the
// retained import trace. No instrument runtime calibration is inferred.
pub(crate) fn native_detector(name: &str) -> bool {
    let Some(base) = ["-A", "-H", "-W"]
        .iter()
        .find_map(|suffix| name.strip_suffix(suffix))
    else {
        return false;
    };
    if matches!(base, "FSC" | "SSC" | "VSSC") {
        return true;
    }
    if let Some(index) = base.strip_prefix("FL").and_then(|s| s.parse::<i32>().ok()) {
        return (-3..=13).contains(&index) && index != 0;
    }
    [("BL", 14), ("RL", 8), ("VL", 18), ("YL", 11), ("UV", 19)]
        .iter()
        .any(|(prefix, max)| {
            base.strip_prefix(prefix)
                .and_then(|s| s.parse::<u32>().ok())
                .is_some_and(|i| i > 0 && i <= *max && format!("{prefix}{i}") == base)
        })
}
pub(crate) fn native_range(name: &str) -> f64 {
    if name.eq_ignore_ascii_case("Time") {
        return 4_294_967.;
    }
    if name == "Channels" {
        return 70.;
    }
    if name.starts_with("Ref-L") {
        return 65_536.;
    }
    if name.starts_with("Weight") {
        return 5_000.;
    }
    if name.starts_with("Pressure") {
        return 200.;
    }
    if name == "Count" {
        return 2_147_483_647.;
    }
    // Area/Height aliases are classified before EventWidth.
    if ["-Area", "_Area", "-Height", "_Height"]
        .iter()
        .any(|s| name.ends_with(s))
    {
        return 16_777_216.;
    }
    if name == "Width" || name.ends_with("-W") || name.contains("EventWidth") {
        return 500.;
    }
    16_777_216.
}

/// Produces a bounded canonical recipe. Never evaluates event values here.
pub(crate) fn derive(
    data: &Dataset,
    model: Option<(&CompensationState, &str)>,
) -> Result<Option<FcsImportBasis>, BasisError> {
    let channel_names = crate::fcs_native_identity::channel_names(data)
        .map_err(|e| invalid("NCP detector identity", &e))?;
    if !has_markers(data) && channel_names.is_none() {
        return Ok(None);
    }
    data.validate()
        .map_err(|e| invalid("NCPostGain/NCPScale", &e))?;
    for key in data.metadata.keys() {
        let k = normalized_key(key);
        if indexed(&k, "NCPOSTGAINP", "G") || indexed(&k, "NCP", "SCALE") {
            let digits = if let Some(s) = k.strip_prefix("NCPOSTGAINP") {
                s.strip_suffix('G').unwrap()
            } else {
                k.strip_prefix("NCP")
                    .unwrap()
                    .strip_suffix("SCALE")
                    .unwrap()
            };
            if digits.parse::<usize>().is_err()
                || digits
                    .parse::<usize>()
                    .is_ok_and(|i| i == 0 || i > data.channels.len())
            {
                return Err(invalid(
                    key,
                    "Import-basis parameter index is outside the imported channel domain",
                ));
            }
        }
        if matches!(k.as_str(), "COMP" | "DFC") || k.starts_with("DFC") && k.contains("TO") {
            return Err(unsupported(
                key,
                "Processed import with legacy hardware compensation is not supported",
            ));
        }
        if k == "@BASELINEOFFSET" && data.metadata[key].trim().eq_ignore_ascii_case("ON") {
            return Err(unsupported(
                key,
                "Random baseline restoration cannot be reconstructed deterministically",
            ));
        }
    }
    // Parse vectors before format restrictions so malformed active recipes have
    // actionable diagnostics even when other required FCS metadata is absent.
    let gains = vector(data, "NCPostGainP", "G")?;
    let scales = vector(data, "NCP", "Scale")?;
    let processed = gains.is_some() || scales.is_some();
    if !processed && channel_names.is_none() {
        return Err(unsupported(
            data.metadata
                .keys()
                .find(|key| {
                    let key = normalized_key(key);
                    indexed(&key, "NCPOSTGAINP", "G") || indexed(&key, "NCP", "SCALE")
                })
                .unwrap(),
            "Empty post-gain/scale markers do not define an import basis",
        ));
    }
    let datatype = value(data, "DATATYPE")?.unwrap_or("");
    if !matches!(datatype, "F" | "D") && !(datatype == "I" && !processed) {
        return Err(unsupported(
            "DATATYPE",
            "Gain/scale reconstruction currently requires floating-point FCS data",
        ));
    }
    for i in 1..=data.channels.len() {
        if let Some(t) = value(data, &format!("P{i}DATATYPE"))? {
            if !matches!(t, "F" | "D" | "") && !(t == "I" && !processed) {
                return Err(unsupported(
                    &format!("P{i}DATATYPE"),
                    "Integer parameter reconstruction is not supported",
                ));
            }
        }
    }
    let cyt = value(data, "CYT")?.unwrap_or("");
    let native = cyt.contains("NovoCyte") || cyt == "Quanteon";
    if cyt.contains("MoFlo") {
        return Err(unsupported("CYT", "Instrument-specific parameter ranges and decoder conventions require a separate import path"));
    }
    let n = data.channels.len();
    let scaled = scales.is_some();
    let post_gains = gains.unwrap_or_else(|| vec![1.; n]);
    let scales = scales.unwrap_or_else(|| vec![1.; n]);
    for (gain, scale) in post_gains.iter().zip(&scales) {
        if !(gain * scale).is_finite() || gain * scale <= 0. {
            return Err(invalid(
                "NCPostGain/NCPScale",
                "Combined gain and scale divisor overflows or underflows",
            ));
        }
    }
    let mut time_multipliers = vec![1.; n];
    let mut time_range_multiplier = 1.;
    // Vendor decoder selects the final case-insensitive Time parameter.
    if let Some(time) = data
        .channels
        .iter()
        .rposition(|c| c.name.eq_ignore_ascii_case("Time"))
    {
        let timestep = match value(data, "TIMESTEP")? {
            None | Some("") => 1.,
            Some(_) => positive(data, "TIMESTEP")?,
        };
        let factor = timestep * 1000.;
        if !factor.is_finite() {
            return Err(invalid("TIMESTEP", "Time conversion overflows"));
        }
        time_multipliers[time] = factor;
        time_range_multiplier = factor;
    }
    let ranges: Vec<f64> = data
        .channels
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let name = channel_names
                .as_ref()
                .map_or(c.name.as_str(), |names| names[i].as_str());
            if native && (scaled || native_detector(name)) {
                native_range(name)
            } else {
                c.range
                    * if c.name.eq_ignore_ascii_case("Time") {
                        time_range_multiplier
                    } else {
                        1.
                    }
                    / scales[i]
            }
        })
        .collect();
    if ranges.iter().any(|r| !r.is_finite() || *r <= 0.) {
        return Err(invalid(
            "NCPScale",
            "Reconstructed parameter range is not finite and positive",
        ));
    }
    let (channels, remix_matrix) = match model {
        Some((model, text)) => {
            let label = text.split(',').nth(1).unwrap_or("").trim();
            let unsigned = label
                .strip_prefix('+')
                .or_else(|| label.strip_prefix('-'))
                .unwrap_or(label);
            let indexed = !unsigned.is_empty() && unsigned.bytes().all(|b| b.is_ascii_digit());
            (
                model.channels.clone(),
                (processed && !indexed).then(|| model.matrix.clone()),
            )
        }
        None => (vec![], None),
    };
    Ok(Some(FcsImportBasis {
        version: if channel_names.is_some() { 2 } else { 1 },
        channel_names,
        post_gains,
        scales,
        time_multipliers,
        channels,
        remix_matrix,
        ranges,
    }))
}

impl FcsImportBasis {
    /// Re-derive the recipe from immutable metadata before evaluating it. Project
    /// files cannot substitute arbitrary gain vectors or restoration matrices.
    pub fn rebuild(&self, original: &Dataset) -> Result<Dataset, String> {
        let inspected = if self.version >= 3 {
            crate::fcs_compensation::inspect(original)
        } else {
            crate::fcs_compensation::inspect_legacy(original)
        };
        if inspected.basis.as_ref() != Some(self) {
            return Err("FCS import basis does not match its original source metadata".into());
        }
        let mut output = original.clone();
        for (i, column) in output.columns.iter_mut().enumerate() {
            let divisor = self.post_gains[i] * self.scales[i];
            for value in column {
                // Decoder applies Time in double then casts to float; gain
                // division is a subsequent operation with its own float cast.
                let decoded = (*value as f64 * self.time_multipliers[i]) as f32;
                let adjusted = (decoded as f64 / divisor) as f32;
                if value.is_finite() && (!decoded.is_finite() || !adjusted.is_finite()) {
                    return Err(
                        "FCS import-basis conversion overflowed a finite event value".into(),
                    );
                }
                *value = adjusted;
            }
            output.channels[i].range = self.ranges[i];
            if let Some(names) = &self.channel_names {
                output.channels[i].name = names[i].clone();
            }
        }
        if let Some(matrix) = &self.remix_matrix {
            let n = self.channels.len();
            let inverse = nalgebra::DMatrix::from_fn(n, n, |r, c| matrix[r][c])
                .try_inverse()
                .ok_or("FCS import restoration matrix is singular")?;
            let snapshot: Vec<_> = self
                .channels
                .iter()
                .map(|i| output.columns[*i].clone())
                .collect();
            for (row, &channel) in self.channels.iter().enumerate() {
                let identity = (0..n).all(|col| {
                    (inverse[(row, col)] - if row == col { 1. } else { 0. }).abs() <= 1e-10
                });
                if identity {
                    continue;
                }
                for (event, target) in output.columns[channel].iter_mut().enumerate() {
                    let mut sum = 0.;
                    let mut all_finite = true;
                    for col in 0..n {
                        let coefficient = matrix[row][col];
                        if coefficient.abs() > 1e-10 {
                            all_finite &= snapshot[col][event].is_finite();
                            sum += coefficient * snapshot[col][event] as f64;
                        }
                    }
                    let result = sum as f32;
                    if all_finite && !result.is_finite() {
                        return Err(
                            "FCS import-basis restoration overflowed finite event values".into(),
                        );
                    }
                    *target = result;
                }
            }
        }
        output.metadata.retain(|key, _| {
            let k = normalized_key(key);
            !indexed(&k, "NCPOSTGAINP", "G")
                && !indexed(&k, "NCP", "SCALE")
                && !matches!(
                    k.as_str(),
                    "SPILLOVER" | "SPILL" | "NCPOSTGAINSPILLOVER" | "COMP" | "DFC" | "TIMESTEP"
                )
        });
        // Native detector IDs remain valid at unchanged parameter indices.
        // They are identity metadata, not a unit conversion: matrix grids and
        // linked-pulse/domain operations still need them with NCFLConfig.
        // Renaming an already canonical name with its same ID is idempotent.
        // Derived Time is expressed in milliseconds, not acquisition ticks.
        if original
            .channels
            .iter()
            .any(|c| c.name.eq_ignore_ascii_case("Time"))
        {
            output.metadata.insert("$TIMESTEP".into(), "0.001".into());
        }
        output.metadata.insert(
            "FLOWFORGE_PROCESSING".into(),
            format!(
                "FCS import basis v{}; source values immutable",
                self.version
            ),
        );
        output.validate()?;
        Ok(output)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Channel;
    use std::collections::BTreeMap;
    fn source() -> Dataset {
        Dataset {
            name: "processed linear FCS".into(),
            channels: ["FL1-A", "FL2-A", "Time"]
                .iter()
                .map(|name| Channel {
                    name: (*name).into(),
                    label: String::new(),
                    range: 1000.,
                })
                .collect(),
            columns: vec![vec![20., 40.], vec![80., 120.], vec![2., 3.]],
            metadata: BTreeMap::from([
                ("$DATATYPE".into(), "F".into()),
                ("$NCPostGainP1G".into(), "2".into()),
                ("$NCPostGainP2G".into(), "4".into()),
                ("$NCPostGainP3G".into(), "1".into()),
                ("$TIMESTEP".into(), "0.005".into()),
                ("$SPILLOVER".into(), "2,FL1-A,FL2-A,1,0.2,0.3,1".into()),
            ]),
            unavailable_channels: BTreeMap::new(),
        }
    }
    fn basis(data: &Dataset) -> FcsImportBasis {
        crate::fcs_compensation::inspect(data).basis.unwrap()
    }
    #[test]
    fn named_restoration_uses_snapshot_and_original_bits_are_immutable() {
        let data = source();
        let before = serde_json::to_value(&data).unwrap();
        let base = basis(&data).rebuild(&data).unwrap();
        assert_eq!(
            base.columns,
            vec![vec![16., 29.], vec![22., 34.], vec![10., 15.]]
        );
        assert_eq!(base.channels[2].range, 5000.);
        assert_eq!(base.metadata["$TIMESTEP"], "0.001");
        assert!(!base.metadata.contains_key("$SPILLOVER"));
        assert!(!base.metadata.contains_key("$NCPostGainP1G"));
        assert_eq!(serde_json::to_value(&data).unwrap(), before);
    }
    #[test]
    fn indexed_matrix_does_not_forward_remix_and_combined_vectors_use_product() {
        let mut data = source();
        data.metadata
            .insert("$SPILLOVER".into(), "2,1,2,1,0.2,0.3,1".into());
        for i in 1..=3 {
            data.metadata.insert(format!("NCP{i}Scale"), "2".into());
        }
        let recipe = basis(&data);
        assert!(recipe.remix_matrix.is_none());
        let base = recipe.rebuild(&data).unwrap();
        assert_eq!(
            base.columns,
            vec![vec![5., 10.], vec![10., 15.], vec![5., 7.5]]
        );
        assert_eq!(base.channels[0].range, 500.);
    }
    #[test]
    fn persisted_recipe_rejects_version_and_gain_matrix_and_source_tampering() {
        let data = source();
        let recipe = basis(&data);
        let mut edited = recipe.clone();
        edited.version = 2;
        assert!(edited.rebuild(&data).is_err());
        let mut edited = recipe.clone();
        edited.post_gains[0] = 3.;
        assert!(edited.rebuild(&data).is_err());
        let mut edited = recipe.clone();
        edited.remix_matrix.as_mut().unwrap()[0][1] = 0.;
        assert!(edited.rebuild(&data).is_err());
        let mut source = data.clone();
        source.metadata.insert("$NCPostGainP1G".into(), "3".into());
        assert!(recipe.rebuild(&source).is_err());
        let mut json = serde_json::to_value(&recipe).unwrap();
        json["extra"] = true.into();
        assert!(serde_json::from_value::<FcsImportBasis>(json).is_err());
    }
    #[test]
    fn gain_alias_priority_and_case_ambiguity_are_explicit() {
        let mut data = source();
        data.metadata.insert("#NCPostGainP1G".into(), "999".into());
        assert_eq!(basis(&data).post_gains[0], 2.);
        data.metadata.insert("$ncpostgainp1g".into(), "2".into());
        assert_eq!(
            crate::fcs_compensation::inspect(&data)
                .report
                .unwrap()
                .status,
            FcsCompensationStatus::Invalid
        );
    }
    #[test]
    fn native_ranges_follow_parameter_types_not_postgain() {
        let mut data = source();
        data.metadata.insert("$CYT".into(), "NovoCyte".into());
        let recipe = basis(&data);
        assert_eq!(recipe.ranges, vec![16_777_216., 16_777_216., 5000.]);
        for i in 1..=3 {
            data.metadata.insert(format!("NCP{i}Scale"), "2".into());
        }
        assert_eq!(
            basis(&data).ranges,
            vec![16_777_216., 16_777_216., 4_294_967.]
        );
        assert!(native_detector("UV19-W"));
        assert!(!native_detector("UV20-W"));
        assert_eq!(native_range("FSC-W"), 500.);
        assert_eq!(native_range("Count"), 2_147_483_647.);
    }
    #[test]
    fn finite_event_overflow_fails_instead_of_silently_producing_infinity() {
        let mut data = source();
        data.columns[2][0] = f32::MAX;
        assert!(basis(&data)
            .rebuild(&data)
            .unwrap_err()
            .contains("overflowed"));
        data.columns[2][0] = 2.;
        data.columns[0][0] = f32::MAX;
        data.metadata.insert("$NCPostGainP1G".into(), "0.1".into());
        assert!(basis(&data).rebuild(&data).is_err());
    }
    #[test]
    fn identity_row_and_tiny_coefficient_preserve_adjusted_values() {
        let mut data = source();
        data.metadata
            .insert("$SPILLOVER".into(), "2,FL1-A,FL2-A,1,0,1e-12,1".into());
        data.columns[0][0] = -0.;
        let base = basis(&data).rebuild(&data).unwrap();
        assert_eq!(base.columns[0][0].to_bits(), (-0f32).to_bits());
        assert_eq!(base.columns[1], vec![20., 30.]);
    }
    #[test]
    fn vector_only_import_normalizes_without_inventing_matrix() {
        let mut data = source();
        data.metadata.remove("$SPILLOVER");
        let result = crate::fcs_compensation::inspect(&data);
        assert!(result.model.is_none());
        assert_eq!(
            result.basis.unwrap().rebuild(&data).unwrap().columns[0],
            vec![10., 20.]
        );
    }
}
