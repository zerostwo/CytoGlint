//! Inspect embedded FCS spillover without mutating the imported measurements.
//! Linear ordinary compensation supports source-bound gain/scale restoration.
//! Spectral and prior-processing markers remain explicit unsupported evidence.
use crate::{compensation::CompensationState, fcs_basis::FcsImportBasis, model::Dataset};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FcsCompensationStatus {
    Applied,
    Invalid,
    Unsupported,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FcsCompensationImport {
    pub keyword: String,
    pub status: FcsCompensationStatus,
    pub message: String,
}

impl FcsCompensationImport {
    pub(crate) fn validate(&self) -> Result<(), String> {
        if self.keyword.trim().is_empty()
            || self.keyword.len() > 4096
            || self.message.trim().is_empty()
            || self.message.len() > 8192
        {
            return Err("Invalid FCS compensation import report".into());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Default)]
pub struct ImportCompensation {
    pub report: Option<FcsCompensationImport>,
    pub model: Option<CompensationState>,
    pub basis: Option<FcsImportBasis>,
    pub unmixed_basis: Option<crate::fcs_unmixed::FcsUnmixedBasis>,
    pub spectral_basis: Option<crate::fcs_spectral_basis::FcsSpectralBasis>,
    pub palette: Option<crate::copy_palette::CompensationPalette>,
    pub acquisition: Option<crate::spectral_library::Calibration>,
}

fn report(keyword: &str, status: FcsCompensationStatus, message: &str) -> ImportCompensation {
    ImportCompensation {
        report: Some(FcsCompensationImport {
            keyword: keyword.into(),
            status,
            message: message.into(),
        }),
        model: None,
        basis: None,
        unmixed_basis: None,
        ..Default::default()
    }
}

/// Prefix priority is separate from alias priority. An empty winning prefix
/// means skip this alias; it never unmasks a lower-priority prefix of that alias.
pub(crate) fn lookup<'a>(
    metadata: &'a BTreeMap<String, String>,
    alias: &str,
) -> Result<Option<(&'a str, &'a str)>, String> {
    for prefix in ["$", "#", ""] {
        let key = format!("{prefix}{alias}");
        let mut matches = metadata
            .iter()
            .filter(|(k, _)| k.eq_ignore_ascii_case(&key));
        if let Some((name, value)) = matches.next() {
            if matches.next().is_some() {
                return Err(key);
            }
            return Ok(Some((name, value)));
        }
    }
    Ok(None)
}
pub(crate) fn normalized_key(key: &str) -> String {
    key.strip_prefix('$')
        .or_else(|| key.strip_prefix('#'))
        .unwrap_or(key)
        .to_ascii_uppercase()
}
pub(crate) fn indexed(key: &str, prefix: &str, suffix: &str) -> bool {
    key.strip_prefix(prefix)
        .and_then(|s| s.strip_suffix(suffix))
        .is_some_and(|index| !index.is_empty() && index.bytes().all(|c| c.is_ascii_digit()))
}

fn unsupported(dataset: &Dataset) -> Option<ImportCompensation> {
    // Inspect every present marker, not just its highest-priority alias: a
    // lower-priority processing marker still describes input units.
    for (key, value) in &dataset.metadata {
        let normalized = normalized_key(key);
        let value = value.trim();
        let message = if normalized == "FLOWFORGE_PROCESSING" {
            Some("Embedded compensation was not applied because the file declares prior FlowForge processing")
        } else if normalized == "NCUNMIXED" && !value.eq_ignore_ascii_case("false") {
            Some("Embedded compensation was not applied because NCUnmixed is true or is not a recognized boolean")
        } else if !value.is_empty()
            && (normalized == "NCFLUOROCHROMES"
                || normalized.starts_with("NCUNMIX") && normalized != "NCUNMIXED"
                || matches!(
                    normalized.as_str(),
                    "NCREFERENCESPECTRA"
                        | "NCSPECTRAINFO"
                        | "NCSPECTRA"
                        | "NCSPILLOVERFORDYEINFO"
                        | "NCSPILLOVERFORDYE"
                        | "NCSPILLOVERFORDYEUNMIXED"
                        | "NCRESIDUALSPILLOVER"
                        | "NCSPECTRALMATRIX"
                        | "SPECTRALMATRIX"
                        | "UNMIXINGMATRIX"
                ))
        {
            Some("Embedded compensation was not applied because spectral metadata requires a separate unmixing import")
        } else if normalized == "CYT" && value.to_ascii_uppercase().contains("FACSDISCOVER S8") {
            Some("Embedded compensation was not applied because FACSDiscover S8 processing semantics are not supported")
        } else if indexed(&normalized, "P", "E") {
            let pieces: Vec<_> = value.split(',').collect();
            let linear = pieces.len() == 2
                && pieces.iter().all(|p| {
                    p.trim()
                        .parse::<f64>()
                        .is_ok_and(|v| v.is_finite() && v == 0.)
                });
            (!linear).then_some("Embedded compensation was not applied because parameter amplifier metadata is nonlinear or malformed")
        } else {
            None
        };
        if let Some(message) = message {
            return Some(report(key, FcsCompensationStatus::Unsupported, message));
        }
    }
    None
}

fn decode(
    dataset: &Dataset,
    text: &str,
    canonical: Option<&[String]>,
) -> Result<CompensationState, &'static str> {
    // Bound token storage before allocating an n*n matrix. Excess input is
    // rejected, including extra trailing delimiters, rather than truncated.
    let tokens: Vec<_> = text
        .split(',')
        .take(1 + 255 + 255 * 255 + 1)
        .map(str::trim)
        .collect();
    let n = tokens
        .first()
        .ok_or("Spillover dimension is missing")?
        .parse::<usize>()
        .map_err(|_| "Spillover dimension must be a positive integer")?;
    if n == 0 || n > 255 || n > dataset.channels.len() {
        return Err("Spillover dimension exceeds the supported channel bounds");
    }
    if tokens.len() != 1 + n + n * n {
        return Err("Spillover token count does not match its declared dimension");
    }
    let labels = &tokens[1..1 + n];
    if labels.iter().any(|label| label.is_empty()) {
        return Err("Spillover channel labels must be nonempty");
    }
    let integer_like = |label: &str| {
        let unsigned = label
            .strip_prefix('+')
            .or_else(|| label.strip_prefix('-'))
            .unwrap_or(label);
        !unsigned.is_empty() && unsigned.bytes().all(|b| b.is_ascii_digit())
    };
    let numeric = integer_like(labels[0]);
    let ports = canonical.map(|_| crate::fcs_native_identity::port_names(dataset));
    let mut selected = HashSet::new();
    let mut channels = Vec::with_capacity(n);
    for label in labels {
        let channel = if numeric {
            let index = label
                .parse::<usize>()
                .map_err(|_| "Spillover index labels must all be positive integers")?;
            if index == 0 || index > dataset.channels.len() {
                return Err("Spillover parameter index is out of range");
            }
            index - 1
        } else {
            let mut matches = dataset.channels.iter().enumerate().filter(|(i, c)| {
                ports
                    .as_ref()
                    .map_or(c.name.as_str(), |names| names[*i].as_str())
                    == *label
            });
            if let Some((index, _)) = matches.next() {
                if matches.next().is_some() {
                    return Err("Spillover channel name is ambiguous in the imported parameters");
                }
                index
            } else {
                canonical
                    .and_then(|names| names.iter().position(|name| name == label))
                    .ok_or("Spillover channel name does not match an imported parameter")?
            }
        };
        if !selected.insert(channel) {
            return Err("Spillover channel selection contains duplicates");
        }
        channels.push(channel);
    }
    dataset
        .require_channels(&channels)
        .map_err(|_| "Spillover refers to an unavailable event channel")?;
    let mut matrix = vec![vec![0.; n]; n];
    for (source, row) in tokens[1 + n..].chunks_exact(n).enumerate() {
        for (detector, text) in row.iter().enumerate() {
            let value = text
                .parse::<f64>()
                .map_err(|_| "Spillover coefficients must be finite numbers")?;
            if !value.is_finite() {
                return Err("Spillover coefficients must be finite numbers");
            }
            matrix[detector][source] = value;
        }
    }
    let model = CompensationState {
        channels,
        matrix,
        method: "compensation".into(),
        weights: None,
        event_weight_models: None,
        source_channels: None,
        residual_matrix: None,
        spectral_background: None,
        residual_full_matrix: false,
        spectral_bases: None,
    };
    model
        .validate(dataset.channels.len())
        .map_err(|_| "Spillover matrix is singular or fails numerical validation")?;
    Ok(model)
}

/// `Applied` describes a validated initial model. The caller owns application
/// to events and must downgrade the report if that separate application fails.
pub fn inspect(dataset: &Dataset) -> ImportCompensation {
    if crate::fcs_unmixed::is_only_unmixed(dataset) {
        return match crate::fcs_unmixed::inspect(dataset) {
            Ok(Some((basis, model))) => ImportCompensation {
                report: Some(FcsCompensationImport {
                    keyword: "NCUnmixed".into(), status: FcsCompensationStatus::Applied,
                    message: "Pre-residual dye input was validated; residual compensation selected without a detector solve".into(),
                }), model: Some(model), basis: None, unmixed_basis: Some(basis), ..Default::default()
            },
            Ok(None) => unreachable!("stage marker was checked"),
            Err(error) => report("NCUnmixed", if error.starts_with("Unsupported") { FcsCompensationStatus::Unsupported } else { FcsCompensationStatus::Invalid }, &error),
        };
    }
    // The spectral source stage is independent of ordinary compensated-input
    // reconstruction. Never forward-remix detector observations through SPILL.
    if let Some(result) = inspect_spectral(dataset) {
        return result;
    }
    inspect_with_domain(dataset, true)
}

fn inspect_spectral(dataset: &Dataset) -> Option<ImportCompensation> {
    use crate::fcs_spectral_wire::SpectralMethod;
    let decoded = match crate::fcs_spectral_wire::decode(&dataset.metadata) {
        Ok(Some(decoded)) => decoded,
        // Ordinary/unsupported metadata retains the established diagnostic path.
        Ok(None) | Err(_) => return None,
    };
    if !matches!(
        decoded.method,
        SpectralMethod::Ls | SpectralMethod::EventWeightedLs
    ) {
        return None;
    }
    let result = (|| {
        let basis = crate::fcs_spectral_basis::FcsSpectralBasis::derive(dataset)?;
        let input = basis.rebuild(dataset)?;
        let imported = crate::fcs_spectral_model::build(dataset, &input)?;
        Ok::<_, String>(ImportCompensation {
            report: Some(FcsCompensationImport {
                keyword: "NCSpectra".into(),
                status: FcsCompensationStatus::Applied,
                message: "Detector spectral input was validated; reference spectra, background and residual setup were restored".into(),
            }),
            model: Some(imported.model),
            spectral_basis: Some(basis),
            palette: Some(imported.palette),
            acquisition: imported.acquisition,
            ..Default::default()
        })
    })();
    Some(result.unwrap_or_else(|error| {
        report(
            "NCSpectra",
            if error.starts_with("Unsupported") {
                FcsCompensationStatus::Unsupported
            } else {
                FcsCompensationStatus::Invalid
            },
            &error,
        )
    }))
}

/// Recipes written before full-domain import must retain their original
/// numerical meaning when reopened; metadata is not a migration instruction.
pub(crate) fn inspect_legacy(dataset: &Dataset) -> ImportCompensation {
    inspect_with_domain(dataset, false)
}

fn inspect_with_domain(dataset: &Dataset, expand_domain: bool) -> ImportCompensation {
    let mut candidate = None;
    for alias in ["SPILLOVER", "SPILL", "NCPostGainSPILLOVER"] {
        match lookup(&dataset.metadata, alias) {
            Err(key) => {
                return report(
                    &key,
                    FcsCompensationStatus::Invalid,
                    "Compensation keyword is ambiguous because multiple case variants are present",
                )
            }
            Ok(Some((key, value))) if !value.trim().is_empty() => {
                candidate = Some((key, value));
                break;
            }
            _ => {}
        }
    }
    if let Some(unsupported) = unsupported(dataset) {
        return unsupported;
    }
    let canonical = match crate::fcs_native_identity::channel_names(dataset) {
        Ok(names) => names,
        Err(message) => {
            return report(
                "NCP detector identity",
                FcsCompensationStatus::Invalid,
                &message,
            )
        }
    };
    if let Some((keyword, text)) = candidate {
        if normalized_key(keyword) == "NCPOSTGAINSPILLOVER"
            && !crate::fcs_basis::has_markers(dataset)
        {
            return report(keyword, FcsCompensationStatus::Unsupported,
                "Embedded compensation was not applied because instrument post-gain or scale metadata requires an unsupported unit conversion");
        }
        return match decode(dataset, text, canonical.as_deref()) {
            Ok(decoded) => {
                let model = if expand_domain {
                    match crate::ordinary_domain::expand_import(dataset, &decoded) {
                        Ok(model) => model,
                        Err(message) => {
                            return report(keyword, FcsCompensationStatus::Unsupported, &message)
                        }
                    }
                } else {
                    Some(decoded.clone())
                };
                let changed_domain = model.as_ref() != Some(&decoded);
                let mut basis = match crate::fcs_basis::derive(
                    dataset,
                    model.as_ref().map(|model| (model, text)),
                ) {
                    Ok(basis) => basis,
                    Err((key, status, message)) => return report(&key, status, &message),
                };
                if changed_domain {
                    if let Some(basis) = &mut basis {
                        basis.version = 3;
                    }
                }
                ImportCompensation {
                    report: Some(FcsCompensationImport {
                        keyword: keyword.into(),
                        status: FcsCompensationStatus::Applied,
                        message: if model.is_none() {
                            "Embedded compensation has no eligible fluorescence parameters"
                        } else if changed_domain {
                            "Embedded ordinary compensation was expanded to the imported fluorescence domain"
                        } else {
                            "Embedded ordinary compensation was validated and selected for import"
                        }.into(),
                    }),
                    model,
                    basis,
                    unmixed_basis: None,
                    ..Default::default()
                }
            }
            Err(message) => report(keyword, FcsCompensationStatus::Invalid, message),
        };
    }
    for alias in ["COMP", "DFC"] {
        match lookup(&dataset.metadata, alias) {
            Err(key) => {
                return report(
                    &key,
                    FcsCompensationStatus::Invalid,
                    "Compensation keyword is ambiguous because multiple case variants are present",
                )
            }
            Ok(Some((key, _))) => {
                return report(
                    key,
                    FcsCompensationStatus::Unsupported,
                    "Legacy COMP or DFC compensation requires an unsupported import convention",
                )
            }
            _ => {}
        }
    }
    if let Some((key, _)) = dataset.metadata.iter().find(|(key, _)| {
        let normalized = normalized_key(key);
        normalized
            .strip_prefix("DFC")
            .and_then(|rest| rest.split_once("TO"))
            .is_some_and(|(a, b)| {
                !a.is_empty()
                    && !b.is_empty()
                    && a.bytes().chain(b.bytes()).all(|c| c.is_ascii_digit())
            })
    }) {
        return report(
            key,
            FcsCompensationStatus::Unsupported,
            "Legacy COMP or DFC compensation requires an unsupported import convention",
        );
    }
    match crate::fcs_basis::derive(dataset, None) {
        Err((key, status, message)) => report(&key, status, &message),
        Ok(basis) => ImportCompensation {
            report: basis.as_ref().map(|_| FcsCompensationImport {
                keyword: "NCPostGain/NCPScale".into(),
                status: FcsCompensationStatus::Applied,
                message: if basis.as_ref().is_some_and(|b| b.channel_names.is_some()) {
                    "Native detector import basis was validated; no embedded compensation matrix"
                } else { "Instrument gain/scale import basis was validated; no embedded compensation matrix" }.into(),
            }),
            model: None,
            basis,
            unmixed_basis: None,
            ..Default::default()
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Channel;
    fn dataset() -> Dataset {
        Dataset {
            name: "embedded compensation test".into(),
            channels: ["FSC-A", "FL2-A", "FL1-A"]
                .into_iter()
                .map(|name| Channel {
                    name: name.into(),
                    label: format!("label {name}"),
                    range: 100_000.,
                })
                .collect(),
            // Source truth FL1=10, FL2=20; source-major .1 and .2 spillover.
            columns: vec![vec![123.], vec![21.], vec![14.]],
            metadata: BTreeMap::new(),
            unavailable_channels: BTreeMap::new(),
        }
    }
    fn with(value: &str) -> Dataset {
        let mut d = dataset();
        d.metadata.insert("$SPILLOVER".into(), value.into());
        d
    }
    fn assert_status(data: &Dataset, status: FcsCompensationStatus) -> FcsCompensationImport {
        let inspected = inspect(data);
        assert_eq!(inspected.report.as_ref().map(|r| r.status), Some(status));
        assert_eq!(
            inspected.model.is_some(),
            status == FcsCompensationStatus::Applied
        );
        inspected.report.unwrap()
    }
    const GOOD: &str = "2,FL1-A,FL2-A,1,0.1,0.2,1";

    #[test]
    fn source_major_order_is_transposed_and_maps_permuted_parameter_names() {
        let data = with(GOOD);
        let before = serde_json::to_value(&data).unwrap();
        let parsed = decode(&data, GOOD, None).unwrap();
        assert_eq!(parsed.channels, vec![2, 1]);
        assert_eq!(parsed.matrix, vec![vec![1., 0.2], vec![0.1, 1.]]);
        let selected = inspect(&data);
        let model = selected.model.unwrap();
        // The imported model is subsequently rebuilt in measured FL order.
        assert_eq!(model.channels, vec![1, 2]);
        assert_eq!(model.matrix, vec![vec![1., 0.1], vec![0.2, 1.]]);
        let (output, _) = model.apply(&data).unwrap();
        assert!((output.columns[2][0] - 10.).abs() < 1e-5);
        assert!((output.columns[1][0] - 20.).abs() < 1e-5);
        assert_eq!(output.columns[0], data.columns[0]);
        assert_eq!(serde_json::to_value(&data).unwrap(), before);
    }
    #[test]
    fn integer_parameter_positions_are_one_based_and_keep_nonunit_diagonals() {
        let data = with("2,3,2,2,0.1,0.2,3");
        let model = inspect(&data).model.unwrap();
        assert_eq!(model.channels, vec![1, 2]);
        assert_eq!(model.matrix, vec![vec![3., 0.1], vec![0.2, 2.]]);
        assert!(model.validate(3).is_ok());
        for value in [
            "2,0,2,1,0,0,1",
            "2,-1,2,1,0,0,1",
            "2,4,2,1,0,0,1",
            "2,3,FL2-A,1,0,0,1",
        ] {
            assert_status(&with(value), FcsCompensationStatus::Invalid);
        }
    }
    #[test]
    fn alias_and_prefix_priority_do_not_fallback_from_malformed_winners() {
        let mut data = with(GOOD);
        data.metadata.insert("#SPILLOVER".into(), "bad".into());
        data.metadata.insert("SPILLOVER".into(), "bad".into());
        data.metadata.insert("$SPILL".into(), "bad".into());
        assert_eq!(
            assert_status(&data, FcsCompensationStatus::Applied).keyword,
            "$SPILLOVER"
        );
        data.metadata.insert("$SPILLOVER".into(), "bad".into());
        data.metadata.insert("$SPILL".into(), GOOD.into());
        assert_eq!(
            assert_status(&data, FcsCompensationStatus::Invalid).keyword,
            "$SPILLOVER"
        );
        data.metadata.insert("$SPILLOVER".into(), "  ".into());
        assert_eq!(
            assert_status(&data, FcsCompensationStatus::Applied).keyword,
            "$SPILL"
        );
        data.metadata.remove("$SPILLOVER");
        assert_eq!(
            assert_status(&data, FcsCompensationStatus::Invalid).keyword,
            "#SPILLOVER"
        );
        data.metadata.clear();
        data.metadata
            .insert("ncpostgainspillover".into(), GOOD.into());
        assert_status(&data, FcsCompensationStatus::Unsupported);
        data.metadata.insert("#Spill".into(), GOOD.into());
        assert_eq!(
            assert_status(&data, FcsCompensationStatus::Applied).keyword,
            "#Spill"
        );
    }
    #[test]
    fn duplicate_case_keywords_and_ambiguous_or_duplicate_channel_labels_fail() {
        let mut data = with(GOOD);
        data.metadata.insert("$spillover".into(), GOOD.into());
        assert_status(&data, FcsCompensationStatus::Invalid);
        let mut data = with(GOOD);
        data.channels[0].name = "FL1-A".into();
        assert_status(&data, FcsCompensationStatus::Invalid);
        for value in [
            "2,FL1-A,FL1-A,1,0,0,1",
            "2,3,3,1,0,0,1",
            "2,fl1-a,FL2-A,1,0,0,1",
            "2,label FL1-A,FL2-A,1,0,0,1",
        ] {
            assert_status(&with(value), FcsCompensationStatus::Invalid);
        }
    }
    #[test]
    fn dimensions_counts_nonfinite_and_singular_values_fail_without_models() {
        for value in [
            "0",
            "256",
            "4",
            "-2",
            "x",
            "2,,FL2-A,1,0,0,1",
            "2,FL1-A,FL2-A,1,0,0",
            "2,FL1-A,FL2-A,1,0,0,1,",
            "2,FL1-A,FL2-A,1,NaN,0,1",
            "2,FL1-A,FL2-A,1,inf,0,1",
            "2,FL1-A,FL2-A,1,1,1,1",
            "2,FL1-A,FL2-A,1e999,0,0,1",
        ] {
            assert_status(&with(value), FcsCompensationStatus::Invalid);
        }
        let mut data = with(GOOD);
        data.unavailable_channels.insert(1, "absent".into());
        data.columns[1].clear();
        assert_status(&data, FcsCompensationStatus::Invalid);
    }
    #[test]
    fn instrument_and_processing_markers_are_explicit_unsupported_results() {
        for (key, value) in [
            ("#NCP2Scale", ""),
            ("NCUnmixed", "True"),
            ("NCUnmixed", "0"),
            ("NCFluorochromes", "FL1"),
            ("NCUnmixMethod", "LS"),
            ("NCSpectraInfo", "x"),
            ("NCSpectra", "x"),
            ("NCSpilloverForDyeInfo", "x"),
            ("NCSpilloverForDye", "x"),
            ("NCSpilloverForDyeUnmixed", "x"),
            ("$CYT", "BD FACSDiscover S8 cytometer"),
            ("$P1E", "1,0"),
            ("$P1E", "0,1"),
            ("$P1E", "bad"),
            ("$P1E", "0,NaN"),
            ("FLOWFORGE_PROCESSING", "compensation"),
        ] {
            let mut data = with(GOOD);
            data.metadata.insert(key.into(), value.into());
            let report = assert_status(&data, FcsCompensationStatus::Unsupported);
            assert_eq!(report.keyword, key, "{key}");
        }
        let mut incomplete = with(GOOD);
        incomplete
            .metadata
            .insert("$NCPostGainP1G".into(), "1".into());
        assert_status(&incomplete, FcsCompensationStatus::Invalid);
        let mut data = with(GOOD);
        data.metadata.insert("NCUnmixed".into(), " fAlSe ".into());
        data.metadata.insert("$P1E".into(), "0, 0".into());
        data.metadata.insert("$P2E".into(), "0.0,-0.0".into());
        data.metadata.insert("NCSpectra".into(), "".into());
        assert_status(&data, FcsCompensationStatus::Applied);
    }
    #[test]
    fn legacy_and_markers_only_inputs_are_reported_without_invented_matrix() {
        let data = dataset();
        assert!(inspect(&data).report.is_none());
        for key in [
            "$COMP",
            "#DFC1TO2",
            "DFC",
            "NCUnmixed",
            "FLOWFORGE_PROCESSING",
        ] {
            let mut data = dataset();
            data.metadata.insert(key.into(), "true".into());
            assert_eq!(
                assert_status(&data, FcsCompensationStatus::Unsupported).keyword,
                key
            );
        }
        let mut data = with(GOOD);
        data.metadata.insert("$COMP".into(), "bad".into());
        data.metadata.insert("$DFC1TO2".into(), "bad".into());
        assert_status(&data, FcsCompensationStatus::Applied);
    }
    #[test]
    fn inspection_preserves_all_event_bits_and_metadata_and_report_schema_is_closed() {
        let mut data = with(GOOD);
        data.columns[0][0] = f32::from_bits(0x7fc0_1234);
        let before = serde_json::to_value(&data).unwrap();
        let selected = inspect(&data);
        assert_eq!(serde_json::to_value(&data).unwrap(), before);
        let mut report = serde_json::to_value(selected.report.unwrap()).unwrap();
        assert_eq!(report.as_object().unwrap().len(), 3);
        report["extra"] = serde_json::json!(true);
        assert!(serde_json::from_value::<FcsCompensationImport>(report).is_err());
    }
}
