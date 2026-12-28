//! Ordinary import and donor domain expansion from ValidateForChannels semantics.
//!
//! This copies a local fit between pulse domains through detector identities;
//! it never fits Area independently from Height (or vice versa). Return names
//! remain the sample's analysis-channel names. Import disables the donor-only
//! long-pulse fallback and can discard non-fluorescence matrix dimensions.
use crate::{
    ordinary_control_ownership::NamedOrdinaryMatrix,
    quick_pulse_identity::{ordinary_domain_parameters, OrdinaryDomainParameter},
    session::Sample,
};
use std::collections::HashSet;

const EPSILON: f64 = 1e-10;

fn identity_value(receiver: &str, source: &str) -> f64 {
    f64::from(receiver == source)
}

/// Literal source blocks, deliberately not the broader Parameter.Type family.
fn same_block(receiver: &str, source: &str) -> bool {
    const SUFFIXES: [&str; 7] = ["-A", "-H", "-W", "_Area", "_Height", "-Area", "-Height"];
    ["-A", "-H", "_Area", "_Height"]
        .iter()
        .any(|suffix| receiver.ends_with(suffix) && source.ends_with(suffix))
        || (receiver.ends_with("-W") && receiver == source)
        || ![receiver, source].iter().any(|name| {
            name.split(' ')
                .any(|token| SUFFIXES.iter().any(|suffix| token.ends_with(suffix)))
        })
}

fn lookup(local: &NamedOrdinaryMatrix, receiver: &str, source: &str) -> (f64, bool) {
    match (
        local.parameters.iter().position(|p| p == receiver),
        local.parameters.iter().position(|p| p == source),
    ) {
        (Some(r), Some(c)) => (local.matrix[r][c], false),
        _ => (identity_value(receiver, source), true),
    }
}

fn fallback(value: f64, missing: bool, same_detector: bool) -> bool {
    missing || value == if same_detector { -1. } else { 0. }
}

fn long_stem(name: &str, area: bool) -> Option<&str> {
    let suffixes = if area {
        ["-Area", "_Area"]
    } else {
        ["-Height", "_Height"]
    };
    suffixes
        .into_iter()
        .find_map(|suffix| name.strip_suffix(suffix))
}

/// Exact scientific ratio getter: zeros trigger a fallback, tiny nonzeros do not.
fn detector_ratio(
    local: &NamedOrdinaryMatrix,
    receiver: &str,
    source: &str,
    flag_control: bool,
) -> f64 {
    let diagonal = receiver == source;
    let (mut value, mut missing) = lookup(local, &format!("{receiver}-H"), &format!("{source}-H"));
    if fallback(value, missing, diagonal) {
        (value, missing) = lookup(local, &format!("{receiver}-A"), &format!("{source}-A"));
    }
    if fallback(value, missing, diagonal)
        && local.parameters.iter().any(|p| p == receiver)
        && local.parameters.iter().any(|p| p == source)
    {
        (value, missing) = lookup(local, receiver, source);
    }
    // Source flagControl=true: a donor can refer to the opposite long-name
    // family. The fallback emits underscores even for a hyphenated input name.
    if flag_control && fallback(value, missing, diagonal) {
        if let (Some(r), Some(c)) = (long_stem(receiver, true), long_stem(source, true)) {
            value = lookup(local, &format!("{r}_Height"), &format!("{c}_Height")).0;
        } else if let (Some(r), Some(c)) = (long_stem(receiver, false), long_stem(source, false)) {
            value = lookup(local, &format!("{r}_Area"), &format!("{c}_Area")).0;
        }
    }
    value
}

/// ValidateForChannels changes coefficients only when the ordered domain
/// changes. Ordinary imported samples do not use the control-only long-name
/// cross-family fallback.
fn expanded_matrix(
    local: &NamedOrdinaryMatrix,
    target: &[&OrdinaryDomainParameter],
    flag_control: bool,
) -> Result<Vec<Vec<f64>>, String> {
    let names: Vec<_> = target.iter().map(|p| p.effective_name.clone()).collect();
    if local.parameters == names {
        return Ok(local.matrix.clone());
    }
    if operator_empty(local)? {
        return Ok(NamedOrdinaryMatrix::identity(names)?.matrix);
    }
    Ok(target
        .iter()
        .map(|receiver| {
            target
                .iter()
                .map(|source| {
                    if same_block(&receiver.effective_name, &source.effective_name) {
                        detector_ratio(
                            local,
                            receiver.detector.as_deref().expect("fluorescence identity"),
                            source.detector.as_deref().expect("fluorescence identity"),
                            flag_control,
                        )
                    } else {
                        identity_value(&receiver.effective_name, &source.effective_name)
                    }
                })
                .collect()
        })
        .collect())
}

/// Rebuild an imported ordinary matrix over every eligible measured FL
/// parameter, retaining event indices. A source matrix can include scatter or
/// utility parameters; these are not members of the resulting fluorescence
/// domain. An empty eligible domain has no editable compensation model.
pub(crate) fn expand_import(
    data: &crate::model::Dataset,
    model: &crate::compensation::CompensationState,
) -> Result<Option<crate::compensation::CompensationState>, String> {
    let descriptors = crate::quick_pulse_identity::imported_domain_parameters(data)?;
    let target: Vec<_> = descriptors.iter().filter(|p| p.fluorescence).collect();
    if target.is_empty() {
        return Ok(None);
    }
    let local = NamedOrdinaryMatrix {
        parameters: model
            .channels
            .iter()
            .map(|i| descriptors[*i].effective_name.clone())
            .collect(),
        matrix: model.matrix.clone(),
    };
    let mut expanded = model.clone();
    expanded.channels = target.iter().map(|p| p.original_index).collect();
    expanded.matrix = expanded_matrix(&local, &target, false)?;
    expanded.validate(data.channels.len())?;
    Ok(Some(expanded))
}

fn operator_empty(local: &NamedOrdinaryMatrix) -> Result<bool, String> {
    let n = local.parameters.len();
    let inverse = nalgebra::DMatrix::from_fn(n, n, |r, c| local.matrix[r][c])
        .try_inverse()
        .ok_or("Ordinary local matrix is singular")?;
    Ok((0..n).all(|r| {
        (0..n).all(|c| {
            let value = -inverse[(r, c)];
            // GetCompensation omits tiny values before IsCompVectorEmpty checks
            // the source's negative-inverse identity representation.
            value.abs() <= EPSILON || (r == c && (value + 1.).abs() <= EPSILON)
        })
    }))
}

/// Expand one ordinary donor's fit into its full imported raw fluorescence domain.
///
/// The caller establishes ordinary donor ownership; this uses the source's
/// control-specific getter. Native A10/dye domains and incomplete native detector
/// identities fail explicitly. Imported channels have no vendor Skip/SourceType
/// flags: available original channels are treated as raw Channel, never inferred
/// from display labels or the current matrix's selected domain.
pub fn expand_for_sample(
    local: &NamedOrdinaryMatrix,
    sample: &Sample,
) -> Result<NamedOrdinaryMatrix, String> {
    local.validate()?;
    sample.base_data().validate()?;
    if !sample.declared_spectral_channels.is_empty()
        || sample.spectral_control.is_some()
        || sample
            .compensation_state
            .as_ref()
            .is_some_and(|m| m.method != "compensation")
    {
        return Err("Ordinary domain expansion requires an ordinary raw-channel donor".into());
    }
    let mut names = HashSet::new();
    if sample
        .base_data()
        .channels
        .iter()
        .any(|c| !names.insert(c.name.as_str()))
    {
        return Err("Ordinary donor original channel names must be unique".into());
    }
    let descriptors = ordinary_domain_parameters(sample.base_data())?;
    let target: Vec<&OrdinaryDomainParameter> =
        descriptors.iter().filter(|p| p.fluorescence).collect();
    if target.is_empty() {
        return Err("Ordinary donor has no identified raw fluorescence channels".into());
    }
    sample
        .base_data()
        .require_channels(&target.iter().map(|p| p.original_index).collect::<Vec<_>>())?;
    let output_names: Vec<_> = target
        .iter()
        .map(|p| sample.base_data().channels[p.original_index].name.clone())
        .collect();
    let mut mapped = local.clone();
    for name in &mut mapped.parameters {
        let index = sample
            .base_data()
            .channels
            .iter()
            .position(|c| &c.name == name)
            .ok_or_else(|| {
                format!("Local ordinary fit parameter is absent from its donor: {name}")
            })?;
        let descriptor = &descriptors[index];
        if !descriptor.fluorescence {
            return Err(format!(
                "Local ordinary fit parameter is not identified fluorescence: {name}"
            ));
        }
        *name = descriptor.effective_name.clone();
    }
    if local.parameters == output_names {
        return Ok(local.clone());
    }
    let matrix = expanded_matrix(&mapped, &target, true)?;
    let expanded = NamedOrdinaryMatrix {
        parameters: output_names,
        matrix,
    };
    expanded.validate()?;
    Ok(expanded)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        model::{Channel, Dataset},
        session::Session,
    };
    use std::collections::BTreeMap;

    fn sample(names: &[&str]) -> Sample {
        let mut session = Session::default();
        session
            .add_dataset(Dataset {
                name: "donor".into(),
                channels: names
                    .iter()
                    .map(|name| Channel {
                        name: (*name).into(),
                        label: String::new(),
                        range: 262144.,
                    })
                    .collect(),
                columns: names.iter().map(|_| vec![1., 2.]).collect(),
                unavailable_channels: BTreeMap::new(),
                metadata: BTreeMap::new(),
            })
            .unwrap();
        session.samples.remove(0)
    }
    fn matrix(names: &[&str], upper: f64, lower: f64) -> NamedOrdinaryMatrix {
        NamedOrdinaryMatrix {
            parameters: names.iter().map(|n| (*n).into()).collect(),
            matrix: vec![vec![1., upper], vec![lower, 1.]],
        }
    }
    fn value(m: &NamedOrdinaryMatrix, receiver: &str, source: &str) -> f64 {
        m.matrix[m.parameters.iter().position(|p| p == receiver).unwrap()]
            [m.parameters.iter().position(|p| p == source).unwrap()]
    }

    #[test]
    fn height_fit_copies_to_area_and_keeps_raw_order_and_width_identity() {
        let s = sample(&[
            "FSC-A", "FL2-A", "FL1-H", "FL2-H", "FL1-A", "FL1-W", "FL2-W",
        ]);
        let local = matrix(&["FL1-H", "FL2-H"], 0., 0.2);
        let expanded = expand_for_sample(&local, &s).unwrap();
        assert_eq!(
            expanded.parameters,
            ["FL2-A", "FL1-H", "FL2-H", "FL1-A", "FL1-W", "FL2-W"]
        );
        assert_eq!(value(&expanded, "FL2-H", "FL1-H"), 0.2);
        assert_eq!(value(&expanded, "FL2-A", "FL1-A"), 0.2);
        assert_eq!(value(&expanded, "FL2-H", "FL1-A"), 0.);
        assert_eq!(value(&expanded, "FL2-W", "FL1-W"), 0.);
        assert_eq!(value(&expanded, "FL1-W", "FL1-W"), 1.);
    }

    #[test]
    fn area_fit_copies_to_height_without_refitting_events() {
        let s = sample(&["FL1-H", "FL2-H", "FL1-A", "FL2-A"]);
        let expanded = expand_for_sample(&matrix(&["FL1-A", "FL2-A"], 0.31, 0.47), &s).unwrap();
        assert_eq!(value(&expanded, "FL1-H", "FL2-H"), 0.31);
        assert_eq!(value(&expanded, "FL2-H", "FL1-H"), 0.47);
    }

    #[test]
    fn literal_long_blocks_differ_from_semantic_pulse_family() {
        let s = sample(&[
            "FL1_Area",
            "FL2_Area",
            "FL1_Height",
            "FL2_Height",
            "FL1-Area",
            "FL2-Area",
        ]);
        let expanded =
            expand_for_sample(&matrix(&["FL1_Area", "FL2_Area"], 0.13, 0.27), &s).unwrap();
        assert_eq!(value(&expanded, "FL1_Height", "FL2_Height"), 0.13);
        assert_eq!(value(&expanded, "FL2_Height", "FL1_Height"), 0.27);
        assert_eq!(value(&expanded, "FL2-Area", "FL1-Area"), 0.);
        assert_eq!(value(&expanded, "FL2-Area", "FL1_Area"), 0.);
    }

    #[test]
    fn exact_zero_height_falls_back_to_area_but_tiny_height_does_not() {
        let s = sample(&["FL1-H", "FL2-H", "FL1-A", "FL2-A", "FL1", "FL2"]);
        for (height, expected) in [(0., 0.3), (5e-11, 5e-11)] {
            let mut local = NamedOrdinaryMatrix::identity(
                s.original.channels[..4]
                    .iter()
                    .map(|c| c.name.clone())
                    .collect(),
            )
            .unwrap();
            local.matrix[1][0] = height;
            local.matrix[3][2] = 0.3;
            let expanded = expand_for_sample(&local, &s).unwrap();
            for (r, c) in [("FL2-H", "FL1-H"), ("FL2-A", "FL1-A"), ("FL2", "FL1")] {
                assert_eq!(value(&expanded, r, c), expected);
            }
        }
    }

    #[test]
    fn bare_only_domain_remains_available_and_can_expand_from_height() {
        let bare = sample(&["FL2", "FL1"]);
        let expanded = expand_for_sample(&matrix(&["FL1", "FL2"], 0.1, 0.2), &bare).unwrap();
        assert_eq!(expanded.parameters, ["FL2", "FL1"]);
        assert_eq!(expanded.matrix, vec![vec![1., 0.2], vec![0.1, 1.]]);
        let s = sample(&["FL1-H", "FL2-H", "FL1", "FL2"]);
        let expanded = expand_for_sample(&matrix(&["FL1-H", "FL2-H"], 0.1, 0.2), &s).unwrap();
        assert_eq!(value(&expanded, "FL2", "FL1"), 0.2);
    }

    #[test]
    fn same_ordered_domain_returns_exact_cross_family_matrix() {
        let s = sample(&["FL1-H", "FL2-A"]);
        let local = matrix(&["FL1-H", "FL2-A"], 0.7, 0.4);
        assert_eq!(expand_for_sample(&local, &s).unwrap(), local);
        let reordered = sample(&["FL2-A", "FL1-H"]);
        assert_eq!(
            expand_for_sample(&local, &reordered).unwrap().matrix,
            vec![vec![1., 0.], vec![0., 1.]]
        );
    }

    #[test]
    fn suffix_on_space_token_prevents_generic_bare_block() {
        assert!(!same_block("FL1-H label", "FL2"));
        assert!(same_block("FL1 label", "FL2"));
        assert!(!same_block("FL1-Height", "FL2-Height"));
    }

    #[test]
    fn identity_near_threshold_resets_changed_domain() {
        let s = sample(&["FL1-H", "FL2-H", "FL1-A", "FL2-A"]);
        let local = matrix(&["FL1-H", "FL2-H"], 0., 5e-11);
        assert_eq!(
            expand_for_sample(&local, &s).unwrap(),
            NamedOrdinaryMatrix::identity(
                s.original.channels.iter().map(|c| c.name.clone()).collect()
            )
            .unwrap()
        );
    }

    #[test]
    fn native_aliases_use_explicit_ids_and_return_immutable_raw_names() {
        let mut s = sample(&["FITC-H", "PE-H", "FITC-A", "PE-A"]);
        s.original.metadata.insert("$CYT".into(), "NovoCyte".into());
        s.original
            .metadata
            .insert("$NCFLConfig".into(), "BL1\nFITC\nAH\nBL2\nPE\nAH".into());
        for i in 0..4 {
            s.original
                .metadata
                .insert(format!("$P{}R", i + 1), "262144".into());
            s.original
                .metadata
                .insert(format!("#NCP{i}C"), (i % 2 + 1).to_string());
        }
        let expanded = expand_for_sample(&matrix(&["FITC-H", "PE-H"], 0.12, 0.24), &s).unwrap();
        assert_eq!(expanded.parameters, ["FITC-H", "PE-H", "FITC-A", "PE-A"]);
        assert_eq!(value(&expanded, "PE-A", "FITC-A"), 0.24);
        s.original.metadata.remove("#NCP2C");
        assert!(
            expand_for_sample(&matrix(&["FITC-H", "PE-H"], 0.12, 0.24), &s)
                .unwrap_err()
                .contains("detector ID")
        );
    }

    #[test]
    fn incomplete_native_a10_unknown_parameter_and_unavailable_inputs_reject() {
        let local = matrix(&["FL1-H", "FL2-H"], 0.1, 0.2);
        let mut s = sample(&["FL1-H", "FL2-H"]);
        s.original.metadata.insert("$CYT".into(), "NovoCyte".into());
        assert!(expand_for_sample(&local, &s)
            .unwrap_err()
            .contains("configuration"));
        s.original
            .metadata
            .insert("$CYT".into(), "NovoCyte A10".into());
        assert!(expand_for_sample(&local, &s).unwrap_err().contains("A10"));
        let s = sample(&["FL1-H", "FL3-H"]);
        assert!(expand_for_sample(&local, &s)
            .unwrap_err()
            .contains("absent"));
        let mut s = sample(&["FL1-H", "FL2-H"]);
        s.original
            .unavailable_channels
            .insert(1, "unavailable test channel".into());
        s.original.columns[1].clear();
        assert!(expand_for_sample(&local, &s).is_err());
    }
}
