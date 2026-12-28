//! Detector identity for conventional linked-pulse quick compensation.
//!
//! Independently reconstructed from retained REA evidence ev_66e9220e99e136197a93f8cb621e50978dd9029717f48e10c853cbbeabc24a0e:
//! FileManager 1399–1650, Parameter 234–242/603–663, FLChannelID and
//! CompMatrix 1269–1296. Static evidence does not establish runtime parity.
//! Generic imported detector identity uses exact names, not CLR hash codes;
//! unknown native IDs fail explicitly instead of inventing detector mappings.
use crate::model::Dataset;
use std::collections::BTreeMap;

#[derive(serde::Serialize)]
pub(crate) struct DetectorMatrixLayout {
    pub(crate) third_party: bool,
    pub(crate) detectors: Vec<DetectorMatrixRow>,
    limitations: Vec<String>,
}

#[derive(serde::Serialize)]
pub(crate) struct DetectorMatrixRow {
    pub(crate) id: String,
    name: String,
    /// Original channel indices, in H, A, unsuffixed getter order. They are
    /// identities only: availability and the current matrix domain are checked
    /// independently when a numeric edit is resolved.
    pub(crate) parameters: [Option<usize>; 3],
}

/// Project the immutable imported detector identities, not the current plot's
/// pulse family. The ordinary non-A10 grid's rows include detectors with either
/// a Height or an Area parameter. An unsuffixed parameter can supply the getter
/// fallback but cannot by itself create a third-party detector row.
pub(crate) fn matrix_layout(data: &Dataset) -> Result<DetectorMatrixLayout, String> {
    let native = native_config(data)?;
    let parameters = parameters(data, native)?;
    let mut order = Vec::<String>::new();
    let mut eligible = std::collections::BTreeSet::new();
    for (index, parameter) in parameters.iter().enumerate() {
        let Some(detector) = &parameter.detector else {
            continue;
        };
        if !order.contains(detector) {
            order.push(detector.clone());
        }
        if parameter.fluorescence
            && !data.unavailable_channels.contains_key(&index)
            && matches!(
                parameter_type(&parameter.name),
                ParameterType::Height | ParameterType::Area
            )
        {
            eligible.insert(detector.clone());
        }
    }
    let detectors = order
        .into_iter()
        .filter(|id| eligible.contains(id))
        .map(|id| {
            let members = [format!("{id}-H"), format!("{id}-A"), id.clone()]
                .map(|name| parameters.iter().position(|p| p.name == name));
            // Import assigns the first nonempty marker label to the detector;
            // later pulses do not rename it. A display label is never identity.
            let label = (!native)
                .then(|| {
                    parameters.iter().enumerate().find_map(|(index, p)| {
                        if p.detector.as_ref() != Some(&id) {
                            return None;
                        }
                        let name = short_suffix(data.channels[index].label.trim()).0;
                        (!name.is_empty()).then(|| name.to_owned())
                    })
                })
                .flatten();
            DetectorMatrixRow {
                name: label.unwrap_or_else(|| id.clone()),
                id,
                parameters: members,
            }
        })
        .collect();
    Ok(DetectorMatrixLayout {
        third_party: !native,
        detectors,
        limitations: if native {
            vec!["Native detector rows use imported parameter identities and order; instrument enable/skip settings, configured display names and instrument ordering are not fully available.".into()]
        } else {
            Vec::new()
        },
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ParameterType {
    Height,
    Area,
    Other,
    Utility,
}

fn parameter_type(name: &str) -> ParameterType {
    if matches!(name, "MFI-H" | "MFI-A" | "Channels" | "Width")
        || ["Ref-L", "Weight", "Pressure"]
            .iter()
            .any(|p| name.starts_with(p))
    {
        ParameterType::Utility
    } else if name.ends_with("-Area") || name.ends_with("_Area") {
        ParameterType::Area
    } else if name.ends_with("-Height") || name.ends_with("_Height") {
        ParameterType::Height
    } else if name.contains("EventWidth") || name.ends_with("-W") {
        ParameterType::Utility
    } else if name.ends_with("-H") {
        ParameterType::Height
    } else if name.ends_with("-A") {
        ParameterType::Area
    } else if matches!(name, "Time" | "Count") {
        ParameterType::Utility
    } else {
        ParameterType::Other
    }
}

fn short_suffix(name: &str) -> (&str, &str) {
    for suffix in ["-H", "-A", "-W"] {
        if let Some(base) = name.strip_suffix(suffix) {
            return (base, suffix);
        }
    }
    (name, "")
}

fn name_excludes_fluorescence(name: &str) -> bool {
    matches!(name.split(' ').next(), Some("FS" | "SS"))
        || [
            "FSC",
            "SSC",
            "BSSC",
            "VSSC",
            "LightLoss (Imaging)",
            "LightLoss (Violet)",
        ]
        .iter()
        .any(|p| name.starts_with(p))
        || name
            .get(..4)
            .is_some_and(|p| p.eq_ignore_ascii_case("TIME"))
}

/// Declared native enum values; deliberately not a contiguous detector number.
pub(crate) fn native_name(id: i32) -> Option<String> {
    const EARLY: [&str; 34] = [
        "NonFL", "BL1", "BL2", "BL3", "BL4", "BL5", "RL1", "RL2", "VL1", "VL2", "VL3", "VL4",
        "VL5", "VL6", "YL1", "YL2", "YL3", "YL4", "YL5", "BL6", "RL3", "VL7", "BL7", "VL8", "RL4",
        "YL6", "UV1", "UV2", "UV3", "UV4", "UV5", "UV6", "UV7", "UV8",
    ];
    Some(match id {
        -3 => "VSSC".into(),
        -2 => "FSC".into(),
        -1 => "SSC".into(),
        0..=33 => EARLY[id as usize].into(),
        108..=114 => format!("BL{}", id - 100),
        205..=208 => format!("RL{}", id - 200),
        309..=318 => format!("VL{}", id - 300),
        407..=411 => format!("YL{}", id - 400),
        509..=519 => format!("UV{}", id - 500),
        _ => return None,
    })
}

fn known_enum_name(value: &str) -> bool {
    (-3..=519).any(|id| native_name(id).is_some_and(|name| name == value))
}

// FCSData.GetKeywordValue checks these exact prefixes in this order.
fn keyword<'a>(data: &'a Dataset, name: &str) -> Option<&'a str> {
    [format!("${name}"), format!("#{name}"), name.into()]
        .iter()
        .find_map(|key| data.metadata.get(key).map(String::as_str))
}

pub(crate) fn native_config(data: &Dataset) -> Result<bool, String> {
    let cyt = keyword(data, "CYT").unwrap_or("");
    let entries: Vec<_> = keyword(data, "NCFLConfig")
        .unwrap_or("")
        .split('\n')
        .collect();
    if !(cyt.contains("NovoCyte") || cyt == "Quanteon")
        || entries.len() < 3
        || !entries.len().is_multiple_of(3)
    {
        return Ok(false);
    }
    for entry in entries.chunks_exact(3) {
        let id = entry[0].trim();
        // Enum.Parse also permits comma-combined names. Their bitwise identity
        // is not a detector declaration supported by this imported-data API.
        if id.contains(',') {
            return Err("Unsupported combined native detector configuration".into());
        }
        // A numeric undefined enum parses but finds no configured detector;
        // unknown textual enum names trigger the source's third-party fallback.
        if id.parse::<i32>().is_err() && !known_enum_name(id) {
            return Ok(false);
        }
    }
    Ok(true)
}

#[derive(Debug)]
struct Parameter {
    name: String,
    detector: Option<String>,
    fluorescence: bool,
}

fn parameters(data: &Dataset, native: bool) -> Result<Vec<Parameter>, String> {
    parameters_for_import(data, native, false)
}

fn parameters_for_import(
    data: &Dataset,
    native: bool,
    allow_unknown_third_party: bool,
) -> Result<Vec<Parameter>, String> {
    let mut seen = BTreeMap::new();
    let mut detectors: BTreeMap<String, bool> = BTreeMap::new();
    let (mut fsc_assigned, mut ssc_assigned) = (false, false);
    let mut result = Vec::with_capacity(data.channels.len());
    for (index, channel) in data.channels.iter().enumerate() {
        let mut name = channel.name.clone();
        let mut native_id = 0;
        // The native import's parameter-ID branch is gated by original $PnR.
        if data.metadata.contains_key(&format!("$P{}R", index + 1)) {
            if let Some(value) = data.metadata.get(&format!("#NCP{index}C")) {
                native_id = value
                    .trim()
                    .parse::<i32>()
                    .map_err(|_| format!("Invalid native detector ID for channel {index}"))?;
                if let Some(canonical) = native_name(native_id) {
                    if native_id != 0 {
                        name = format!("{canonical}{}", short_suffix(&name).1);
                    }
                } else if native || !allow_unknown_third_party {
                    return Err(format!(
                        "Unsupported native detector ID {native_id} for channel {index}"
                    ));
                }
            }
        }
        if let Some(previous) = seen.insert(name.clone(), index) {
            return Err(format!(
                "Ambiguous effective parameter name {name:?} at channels {previous} and {index}"
            ));
        }
        let (detector, identity_fluorescence) = if native {
            (
                native_name(native_id).filter(|_| native_id != 0),
                native_id > 0,
            )
        } else {
            let base = short_suffix(&name).0;
            if base.is_empty() {
                (None, false)
            } else if let Some(fluorescence) = detectors.get(base) {
                (Some(base.into()), *fluorescence)
            } else if matches!(
                base,
                "Time" | "TIME" | "Index" | "Width" | "Count" | "#" | "Event #"
            ) {
                (None, false)
            } else {
                let token = base.split(' ').next().unwrap_or("");
                let fluorescence =
                    if !fsc_assigned && (matches!(base, "FSC" | "ForSc") || token == "FS") {
                        fsc_assigned = true;
                        false
                    } else if !ssc_assigned && (matches!(base, "SSC" | "OrthSc") || token == "SS") {
                        ssc_assigned = true;
                        false
                    } else {
                        true
                    };
                detectors.insert(base.into(), fluorescence);
                (Some(base.into()), fluorescence)
            }
        };
        let fluorescence = identity_fluorescence && !name_excludes_fluorescence(&name);
        result.push(Parameter {
            name,
            detector,
            fluorescence,
        });
    }
    Ok(result)
}

/// Identity-only projection for ordinary donor domain expansion. Unlike the
/// display grid, this keeps bare and width channels and preserves raw order.
pub(crate) struct OrdinaryDomainParameter {
    pub(crate) original_index: usize,
    pub(crate) effective_name: String,
    pub(crate) detector: Option<String>,
    pub(crate) fluorescence: bool,
}

/// Ordinary file import uses third-party fallback when no complete native
/// configuration exists. Missing native parameter IDs remain NonFL; the donor
/// setup API's stricter all-parameter identity requirement does not apply here.
pub(crate) fn imported_domain_parameters(
    data: &Dataset,
) -> Result<Vec<OrdinaryDomainParameter>, String> {
    if keyword(data, "CYT").unwrap_or("").contains("A10") {
        return Err("Ordinary channel expansion does not support native A10 dye domains".into());
    }
    Ok(parameters_for_import(data, native_config(data)?, true)?
        .into_iter()
        .enumerate()
        .map(|(original_index, p)| OrdinaryDomainParameter {
            original_index,
            effective_name: p.name,
            detector: p.detector,
            fluorescence: p.fluorescence,
        })
        .collect())
}

pub(crate) fn ordinary_domain_parameters(
    data: &Dataset,
) -> Result<Vec<OrdinaryDomainParameter>, String> {
    let cyt = keyword(data, "CYT").unwrap_or("");
    if cyt.contains("A10") {
        return Err("Ordinary channel expansion does not support native A10 dye domains".into());
    }
    let advertises_native = cyt.contains("NovoCyte") || cyt == "Quanteon";
    let native = native_config(data)?;
    if advertises_native && !native {
        return Err(
            "Native ordinary expansion requires a recognized complete detector configuration"
                .into(),
        );
    }
    if native {
        for index in 0..data.channels.len() {
            if !data.metadata.contains_key(&format!("$P{}R", index + 1))
                || !data.metadata.contains_key(&format!("#NCP{index}C"))
            {
                return Err(format!(
                    "Native ordinary expansion requires original range and detector ID for channel {index}"
                ));
            }
        }
    }
    Ok(parameters(data, native)?
        .into_iter()
        .enumerate()
        .map(|(original_index, p)| OrdinaryDomainParameter {
            original_index,
            effective_name: p.name,
            detector: p.detector,
            fluorescence: p.fluorescence,
        })
        .collect())
}

fn valid_pair(parameters: &[Parameter], source: usize, target: usize) -> Result<(), String> {
    let (a, b) = (&parameters[source], &parameters[target]);
    if !a.fluorescence || !b.fluorescence {
        return Err(
            "Linked-pulse compensation requires two identified fluorescence detectors".into(),
        );
    }
    let kind = parameter_type(&a.name);
    if kind == ParameterType::Utility || kind != parameter_type(&b.name) {
        return Err(
            "Linked-pulse compensation requires matching non-utility parameter types".into(),
        );
    }
    if a.detector == b.detector {
        return Err("Linked-pulse compensation requires different detector identities".into());
    }
    Ok(())
}

/// Return original channel indices in Height, Area, third-party unsuffixed order.
/// Missing counterpart pairs are skipped; ambiguous or unavailable participants
/// fail the entire operation. Raw names, labels, values and metadata are untouched.
pub(crate) fn linked_pairs(
    data: &Dataset,
    source: usize,
    target: usize,
) -> Result<Vec<(usize, usize)>, String> {
    pairs_in_domain(data, source, target, None)
}

/// Numeric grid setters leave missing matrix dimensions alone. In particular,
/// an unavailable original channel outside that domain is not a participant.
pub(crate) fn matrix_pairs(
    data: &Dataset,
    source: usize,
    target: usize,
    channels: &[usize],
) -> Result<Vec<(usize, usize)>, String> {
    pairs_in_domain(data, source, target, Some(channels))
}

fn pairs_in_domain(
    data: &Dataset,
    source: usize,
    target: usize,
    domain: Option<&[usize]>,
) -> Result<Vec<(usize, usize)>, String> {
    if source == target || source >= data.channels.len() || target >= data.channels.len() {
        return Err("Linked-pulse compensation requires two different original channels".into());
    }
    data.require_channels(&[source, target])?;
    let native = native_config(data)?;
    let parameters = parameters(data, native)?;
    valid_pair(&parameters, source, target)?;
    let a = parameters[source].detector.as_deref().unwrap();
    let b = parameters[target].detector.as_deref().unwrap();
    let by_name: BTreeMap<_, _> = parameters
        .iter()
        .enumerate()
        .map(|(i, p)| (p.name.as_str(), i))
        .collect();
    let mut pairs = Vec::new();
    for suffix in if native {
        &['H', 'A'][..]
    } else {
        &['H', 'A', '\0'][..]
    } {
        let key = |base: &str| {
            if *suffix == '\0' {
                base.to_owned()
            } else {
                format!("{base}-{suffix}")
            }
        };
        if let (Some(&x), Some(&y)) = (by_name.get(key(a).as_str()), by_name.get(key(b).as_str())) {
            if domain.is_some_and(|channels| !channels.contains(&x) || !channels.contains(&y)) {
                continue;
            }
            valid_pair(&parameters, x, y)?;
            data.require_channels(&[x, y])?;
            pairs.push((x, y));
        }
    }
    if !pairs.contains(&(source, target)) {
        return Err(
            "Selected parameters have no supported linked-pulse identity in this configuration"
                .into(),
        );
    }
    Ok(pairs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Channel;

    fn data(names: &[&str]) -> Dataset {
        Dataset {
            name: "pulse identities".into(),
            channels: names
                .iter()
                .map(|n| Channel {
                    name: (*n).into(),
                    label: "shared marker".into(),
                    range: 1000.,
                })
                .collect(),
            columns: names.iter().map(|_| vec![1., 2.]).collect(),
            metadata: Default::default(),
            unavailable_channels: Default::default(),
        }
    }
    fn id(d: &mut Dataset, index: usize, value: &str) {
        d.metadata
            .insert(format!("$P{}R", index + 1), "1000".into());
        d.metadata.insert(format!("#NCP{index}C"), value.into());
    }
    fn native(d: &mut Dataset) {
        d.metadata.insert("$CYT".into(), "NovoCyte Quanteon".into());
        d.metadata.insert(
            "#NCFLConfig".into(),
            "BL1\nmarker\nH\nBL2\nmarker\nA".into(),
        );
    }

    #[test]
    fn family_order_is_independent_of_parameter_order_and_labels() {
        let mut d = data(&["B-A", "A", "A-H", "B", "A-A", "B-H"]);
        d.channels[0].label = "A-H".into();
        let before = format!("{d:?}");
        assert_eq!(
            linked_pairs(&d, 4, 0).unwrap(),
            vec![(2, 5), (4, 0), (1, 3)]
        );
        assert_eq!(
            linked_pairs(&d, 0, 4).unwrap(),
            vec![(5, 2), (0, 4), (3, 1)]
        );
        assert_eq!(format!("{d:?}"), before);
    }
    #[test]
    fn missing_counterpart_skips_only_that_family_and_unavailable_participants_reject() {
        let mut d = data(&["A-H", "B-H", "A-A", "A", "B"]);
        assert_eq!(linked_pairs(&d, 0, 1).unwrap(), vec![(0, 1), (3, 4)]);
        d.unavailable_channels
            .insert(2, "unpaired unavailable".into());
        assert!(linked_pairs(&d, 0, 1).is_ok());
        d.unavailable_channels
            .insert(4, "participating unavailable".into());
        assert!(linked_pairs(&d, 0, 1)
            .unwrap_err()
            .contains("participating"));
    }
    #[test]
    fn ordered_scatter_alias_assignment_is_not_a_stateless_alias_rule() {
        let first = data(&["ForSc-H", "ForSc-A", "FSC-H", "Dye-H"]);
        assert!(linked_pairs(&first, 0, 3).is_err());
        let second = data(&["FSC-H", "ForSc-H", "Dye-H", "ForSc-A", "Dye-A"]);
        assert_eq!(linked_pairs(&second, 1, 2).unwrap(), vec![(1, 2), (3, 4)]);
        let orth = data(&["SS Area", "OrthSc-H", "Dye-H"]);
        assert_eq!(linked_pairs(&orth, 1, 2).unwrap(), vec![(1, 2)]);
        for name in [
            "FSCX-H",
            "BSSC-H",
            "VSSC-H",
            "FS pulse-H",
            "LightLoss (Imaging)-H",
            "TIME-H",
        ] {
            assert!(
                linked_pairs(&data(&[name, "Dye-H"]), 0, 1).is_err(),
                "{name}"
            );
        }
    }
    #[test]
    fn long_suffixes_have_types_but_do_not_share_short_suffix_detector_identity() {
        let d = data(&["A_Height", "B_Height", "A_Area", "B_Area", "A-H", "B-H"]);
        assert_eq!(linked_pairs(&d, 0, 1).unwrap(), vec![(0, 1)]);
        assert_eq!(linked_pairs(&d, 2, 3).unwrap(), vec![(2, 3)]);
        assert_eq!(linked_pairs(&d, 4, 5).unwrap(), vec![(4, 5)]);
        assert!(linked_pairs(&d, 0, 2).is_err());
        assert_eq!(
            linked_pairs(&data(&["A-h", "B-h"]), 0, 1).unwrap(),
            vec![(0, 1)]
        );
    }
    #[test]
    fn native_ids_create_effective_names_without_rewriting_original_channels() {
        let mut d = data(&["alias1-A", "alias2-H", "alias3-H", "alias4-A", "BL1", "BL2"]);
        for (index, value) in ["1", "2", "1", "2", "1", "2"].into_iter().enumerate() {
            id(&mut d, index, value);
        }
        native(&mut d);
        let before = format!("{d:?}");
        assert_eq!(linked_pairs(&d, 2, 1).unwrap(), vec![(2, 1), (0, 3)]);
        assert!(linked_pairs(&d, 4, 5).is_err());
        assert_eq!(format!("{d:?}"), before);
    }
    #[test]
    fn native_enum_mapping_is_noncontiguous_and_labels_are_never_identity() {
        let mut d = data(&["a-H", "b-H", "c-A", "d-A"]);
        for (i, value) in ["19", "309", "19", "309"].into_iter().enumerate() {
            id(&mut d, i, value);
        }
        native(&mut d);
        assert_eq!(linked_pairs(&d, 0, 1).unwrap(), vec![(0, 1), (2, 3)]);
        assert_eq!(native_name(19).as_deref(), Some("BL6"));
        assert_eq!(native_name(309).as_deref(), Some("VL9"));
        id(&mut d, 0, "-2");
        assert!(linked_pairs(&d, 0, 1).is_err());
    }
    #[test]
    fn native_parameter_ids_require_range_metadata_and_native_config_requires_instrument() {
        let mut d = data(&["BL1-H", "BL2-H"]);
        native(&mut d);
        assert!(linked_pairs(&d, 0, 1).is_err());
        d.metadata.insert("#NCP0C".into(), "1".into());
        d.metadata.insert("#NCP1C".into(), "2".into());
        assert!(linked_pairs(&d, 0, 1).is_err());
        id(&mut d, 0, "1");
        id(&mut d, 1, "2");
        assert_eq!(linked_pairs(&d, 0, 1).unwrap(), vec![(0, 1)]);
        d.metadata.insert("$CYT".into(), "Other vendor".into());
        // Renaming is independent of instrument; fallback overwrites identity.
        assert_eq!(linked_pairs(&d, 0, 1).unwrap(), vec![(0, 1)]);
    }
    #[test]
    fn malformed_config_names_fall_back_but_numeric_undefined_entries_do_not() {
        let mut d = data(&["A-H", "B-H"]);
        native(&mut d);
        d.metadata
            .insert("#NCFLConfig".into(), "not-an-enum\nx\nH".into());
        assert_eq!(linked_pairs(&d, 0, 1).unwrap(), vec![(0, 1)]);
        d.metadata.insert("#NCFLConfig".into(), "9999\nx\nH".into());
        assert!(linked_pairs(&d, 0, 1).is_err());
        d.metadata
            .insert("#NCFLConfig".into(), "BL1\nx\nH\n".into());
        assert_eq!(linked_pairs(&d, 0, 1).unwrap(), vec![(0, 1)]);
    }
    #[test]
    fn undefined_invalid_and_duplicate_effective_identities_fail_closed() {
        for bad in ["9999", "BL1", "1.5", "2147483648"] {
            let mut d = data(&["A-H", "B-H"]);
            id(&mut d, 0, bad);
            assert!(linked_pairs(&d, 0, 1).is_err(), "{bad}");
        }
        let mut d = data(&["A-H", "B-H"]);
        id(&mut d, 0, "1");
        id(&mut d, 1, "1");
        assert!(linked_pairs(&d, 0, 1).unwrap_err().contains("Ambiguous"));
        assert!(linked_pairs(&data(&["A-H", "B-H", "A-H"]), 0, 1).is_err());
    }
    #[test]
    fn utility_types_mismatched_types_and_invalid_indices_cannot_form_a_pair() {
        for name in [
            "MFI-H",
            "Channels",
            "Width",
            "Ref-L1-H",
            "Weight-H",
            "Pressure-H",
            "EventWidth-H",
            "A-W",
            "Index",
            "#",
            "Event #",
        ] {
            assert!(linked_pairs(&data(&[name, "B-H"]), 0, 1).is_err(), "{name}");
        }
        let d = data(&["A-H", "B-A"]);
        assert!(linked_pairs(&d, 0, 1).is_err());
        assert!(linked_pairs(&d, 0, 0).is_err());
        assert!(linked_pairs(&d, 0, 99).is_err());
    }
}
