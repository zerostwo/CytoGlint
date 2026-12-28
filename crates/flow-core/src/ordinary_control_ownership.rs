//! Named ordinary matrices and control-owned source-column transfer.
//!
//! These operations contain no event data or publication/manual-state policy.
//! Rows are receivers, columns are sources. Applied and calculated matrices are
//! independent values; callers decide which value a control contributes.

use crate::{compensation::CompensationState, model::Dataset};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet};

const SPARSE_EPSILON: f64 = 1e-10;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NamedOrdinaryMatrix {
    pub parameters: Vec<String>,
    pub matrix: Vec<Vec<f64>>,
}

/// One owned source column, without an otherwise unused dense donor matrix.
/// Receiver names and values have matching order; omitted receivers use identity.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NamedOrdinaryColumn {
    pub parameter: String,
    pub receivers: Vec<String>,
    pub values: Vec<f64>,
}

impl NamedOrdinaryColumn {
    pub fn validate(&self) -> Result<(), String> {
        if self.parameter.trim().is_empty() {
            return Err("Ordinary source parameter must be nonempty".into());
        }
        validate_names(&self.receivers)?;
        if self.receivers.len() != self.values.len() || self.values.iter().any(|v| !v.is_finite()) {
            return Err("Ordinary source column requires one finite value per receiver".into());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct OwnedContribution {
    pub owned_parameters: Vec<String>,
    pub model: NamedOrdinaryMatrix,
}

fn validate_names(names: &[String]) -> Result<(), String> {
    let mut seen = HashSet::new();
    for name in names {
        if name.trim().is_empty() || !seen.insert(name) {
            return Err("Ordinary parameter names must be nonempty and exactly unique".into());
        }
    }
    Ok(())
}

fn ordinary(channels: Vec<usize>, matrix: Vec<Vec<f64>>) -> CompensationState {
    CompensationState {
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
    }
}

impl NamedOrdinaryMatrix {
    pub fn identity(parameters: Vec<String>) -> Result<Self, String> {
        let n = parameters.len();
        let value = Self {
            parameters,
            matrix: (0..n)
                .map(|r| (0..n).map(|c| f64::from(r == c)).collect())
                .collect(),
        };
        value.validate()?;
        Ok(value)
    }

    pub fn validate(&self) -> Result<(), String> {
        self.validate_structure()?;
        ordinary((0..self.parameters.len()).collect(), self.matrix.clone())
            .validate(self.parameters.len())
    }

    fn validate_structure(&self) -> Result<(), String> {
        validate_names(&self.parameters)?;
        let n = self.parameters.len();
        if !(1..=crate::model::MAX_CHANNELS).contains(&n)
            || self.matrix.len() != n
            || self
                .matrix
                .iter()
                .any(|row| row.len() != n || row.iter().any(|v| !v.is_finite()))
        {
            return Err(
                "Ordinary matrix must be a finite square matrix in its parameter domain".into(),
            );
        }
        Ok(())
    }

    /// Map selected original indices to their exact names; labels are not identities.
    pub fn from_sample_model(model: &CompensationState, data: &Dataset) -> Result<Self, String> {
        if model.method != "compensation" {
            return Err("Named ordinary matrices require ordinary compensation".into());
        }
        model.validate(data.channels.len())?;
        let names: Vec<_> = data.channels.iter().map(|c| c.name.clone()).collect();
        let value = Self {
            parameters: model.channels.iter().map(|i| names[*i].clone()).collect(),
            matrix: model.matrix.clone(),
        };
        for parameter in &value.parameters {
            if names.iter().filter(|name| *name == parameter).count() != 1 {
                return Err(format!(
                    "Ordinary parameter is ambiguous in source: {parameter}"
                ));
            }
        }
        value.validate()?;
        Ok(value)
    }

    /// Preserve matrix ordering while resolving names into the destination dataset.
    pub fn to_sample_model(&self, data: &Dataset) -> Result<CompensationState, String> {
        self.validate()?;
        let names: Vec<_> = data.channels.iter().map(|c| c.name.clone()).collect();
        let channels =
            self.parameters
                .iter()
                .map(|name| {
                    if names.iter().filter(|candidate| *candidate == name).count() > 1 {
                        return Err(format!(
                            "Ordinary parameter is ambiguous in destination: {name}"
                        ));
                    }
                    names.iter().position(|n| n == name).ok_or_else(|| {
                        format!("Ordinary parameter is absent from destination: {name}")
                    })
                })
                .collect::<Result<Vec<_>, _>>()?;
        let model = ordinary(channels, self.matrix.clone());
        model.validate(data.channels.len())?;
        Ok(model)
    }

    /// Source form display equality requires the same ordered domain, then F6 ratios.
    pub fn display_equal(&self, other: &Self) -> Result<bool, String> {
        self.validate()?;
        other.validate()?;
        Ok(self.parameters == other.parameters
            && self
                .matrix
                .iter()
                .flatten()
                .zip(other.matrix.iter().flatten())
                .all(|(a, b)| crate::auto_compensation_live::same_display_ratio(*a, *b)))
    }

    /// Compare inverse operators in a shared exact-name domain with identity extension.
    /// `self` is the proposed operator and sets the relative comparison tolerance.
    pub fn operator_equal(&self, other: &Self) -> Result<bool, String> {
        self.validate()?;
        other.validate()?;
        let domain: BTreeSet<_> = self.parameters.iter().chain(&other.parameters).collect();
        let indices: HashMap<_, _> = domain
            .into_iter()
            .enumerate()
            .map(|(i, n)| (n, i))
            .collect();
        let map = |value: &Self| {
            ordinary(
                value.parameters.iter().map(|n| indices[n]).collect(),
                value.matrix.clone(),
            )
        };
        Ok(crate::sharing::ordinary_models_equal(
            &map(self),
            &map(other),
        ))
    }
}

/// Resolve ownership using the source parameter type and stem, never marker labels.
/// The primary is retained even when the destination has no corresponding column.
pub fn owned_parameters(
    primary: &str,
    sample_parameter_names: &[String],
    destination_parameter_names: &[String],
) -> Result<Vec<String>, String> {
    validate_names(sample_parameter_names)?;
    validate_names(destination_parameter_names)?;
    if primary.trim().is_empty() || !sample_parameter_names.iter().any(|n| n == primary) {
        return Err("Ordinary primary parameter must exist uniquely in its sample".into());
    }
    let mut owned = vec![primary.to_owned()];
    if let Some((stem, height)) = pulse_stem(primary) {
        if let Some(opposite) = sample_parameter_names.iter().find(|name| {
            pulse_stem(name).is_some_and(|(other_stem, other_height)| {
                other_stem == stem && other_height != height
            })
        }) {
            if destination_parameter_names.contains(opposite) {
                owned.push(opposite.clone());
            }
        }
    }
    Ok(owned)
}

fn pulse_stem(name: &str) -> Option<(&str, bool)> {
    if matches!(name, "MFI-H" | "MFI-A" | "Channels" | "Width")
        || ["Ref-L", "Weight", "Pressure"]
            .iter()
            .any(|prefix| name.starts_with(prefix))
    {
        return None;
    }
    for (suffix, height) in [
        ("-Area", false),
        ("_Area", false),
        ("-Height", true),
        ("_Height", true),
    ] {
        if let Some(stem) = name.strip_suffix(suffix) {
            return Some((stem, height));
        }
    }
    if name.contains("EventWidth") || name.len() <= 2 {
        return None;
    }
    name.strip_suffix("-H")
        .map(|stem| (stem, true))
        .or_else(|| name.strip_suffix("-A").map(|stem| (stem, false)))
}

fn copy_owned_columns(
    destination: &mut NamedOrdinaryMatrix,
    donor: &NamedOrdinaryMatrix,
    owned: &[String],
) {
    for source in owned {
        let Some(column) = destination.parameters.iter().position(|p| p == source) else {
            continue;
        };
        let donor_column = donor.parameters.iter().position(|p| p == source);
        for (row, receiver) in destination.parameters.iter().enumerate() {
            let value = donor_column.and_then(|c| {
                donor
                    .parameters
                    .iter()
                    .position(|p| p == receiver)
                    .map(|r| donor.matrix[r][c])
            });
            destination.matrix[row][column] = value
                .filter(|v| v.abs() > SPARSE_EPSILON)
                .unwrap_or(f64::from(row == column));
        }
    }
}

pub fn merge_owned(
    base: &NamedOrdinaryMatrix,
    donor: &NamedOrdinaryMatrix,
    owned: &[String],
) -> Result<NamedOrdinaryMatrix, String> {
    base.validate()?;
    donor.validate()?;
    validate_names(owned)?;
    let mut result = base.clone();
    copy_owned_columns(&mut result, donor, owned);
    result.validate()?;
    Ok(result)
}

/// Apply ordered contributions and validate the final matrix, not intermediate states.
/// Overlapping ownership follows input order: the last contribution wins.
pub fn merge_owned_many(
    base: &NamedOrdinaryMatrix,
    contributions: &[OwnedContribution],
) -> Result<NamedOrdinaryMatrix, String> {
    base.validate()?;
    for contribution in contributions {
        contribution.model.validate()?;
        validate_names(&contribution.owned_parameters)?;
    }
    let mut result = base.clone();
    for contribution in contributions {
        copy_owned_columns(
            &mut result,
            &contribution.model,
            &contribution.owned_parameters,
        );
    }
    result.validate()?;
    Ok(result)
}

/// Assemble compact owned columns with one final invertibility check.
///
/// Every input is checked before transfer, even columns absent from the destination.
/// Duplicate source ownership is rejected. The base need only be structurally valid:
/// a singular base or intermediate matrix may become invertible after all columns.
pub fn assemble_owned_columns(
    base: &NamedOrdinaryMatrix,
    columns: &[NamedOrdinaryColumn],
) -> Result<NamedOrdinaryMatrix, String> {
    base.validate_structure()?;
    let mut sources = HashSet::new();
    for column in columns {
        column.validate()?;
        if !sources.insert(&column.parameter) {
            return Err("Ordinary source columns must have unique ownership".into());
        }
    }
    let destination: HashMap<_, _> = base
        .parameters
        .iter()
        .enumerate()
        .map(|(i, n)| (n, i))
        .collect();
    let mut result = base.clone();
    for column in columns {
        let Some(&source) = destination.get(&column.parameter) else {
            continue;
        };
        for (receiver, row) in result.matrix.iter_mut().enumerate() {
            row[source] = f64::from(receiver == source);
        }
        for (name, value) in column.receivers.iter().zip(&column.values) {
            if value.abs() > SPARSE_EPSILON {
                if let Some(&receiver) = destination.get(name) {
                    result.matrix[receiver][source] = *value;
                }
            }
        }
    }
    result.validate()?;
    Ok(result)
}

/// Build the control's local view without importing any unrelated source columns.
pub fn project_owned(
    donor_domain: &[String],
    aggregate: &NamedOrdinaryMatrix,
    owned: &[String],
) -> Result<NamedOrdinaryMatrix, String> {
    merge_owned(
        &NamedOrdinaryMatrix::identity(donor_domain.to_vec())?,
        aggregate,
        owned,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Channel;
    use std::collections::BTreeMap;

    fn names(values: &[&str]) -> Vec<String> {
        values.iter().map(|s| (*s).to_owned()).collect()
    }
    fn matrix(parameters: &[&str], values: &[&[f64]]) -> NamedOrdinaryMatrix {
        NamedOrdinaryMatrix {
            parameters: names(parameters),
            matrix: values.iter().map(|r| r.to_vec()).collect(),
        }
    }
    fn data(parameters: &[&str]) -> Dataset {
        Dataset {
            name: "ownership oracle".into(),
            channels: parameters
                .iter()
                .map(|name| Channel {
                    name: (*name).into(),
                    label: "identical marker".into(),
                    range: 1024.,
                })
                .collect(),
            columns: parameters
                .iter()
                .enumerate()
                .map(|(i, _)| vec![14. + i as f32 * 7., 28. + i as f32 * 14.])
                .collect(),
            unavailable_channels: BTreeMap::new(),
            metadata: BTreeMap::new(),
        }
    }

    #[test]
    fn column_transfer_has_independent_inverse_and_does_not_mutate_inputs() {
        let base = matrix(&["X-H", "Y-H"], &[&[1., 0.2], &[0.1, 1.]]);
        let donor = matrix(&["Y-H", "X-H"], &[&[1., 0.3], &[0.8, 1.]]);
        let before = (base.clone(), donor.clone());
        let merged = merge_owned(&base, &donor, &names(&["X-H"])).unwrap();
        assert_eq!(merged.matrix, vec![vec![1., 0.2], vec![0.3, 1.]]);
        assert_eq!((base, donor), before);
        let original = data(&["X-H", "Y-H"]);
        let raw_bits: Vec<_> = original
            .columns
            .iter()
            .flatten()
            .map(|v| v.to_bits())
            .collect();
        let (working, _) = merged
            .to_sample_model(&original)
            .unwrap()
            .apply(&original)
            .unwrap();
        for event in 0..2 {
            let x = f64::from(original.columns[0][event]);
            let y = f64::from(original.columns[1][event]);
            let expected = [(x - 0.2 * y) / 0.94, (y - 0.3 * x) / 0.94];
            for (channel, value) in expected.into_iter().enumerate() {
                assert!((f64::from(working.columns[channel][event]) - value).abs() < 2e-6);
            }
        }
        assert_eq!(
            raw_bits,
            original
                .columns
                .iter()
                .flatten()
                .map(|v| v.to_bits())
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn adapters_preserve_order_and_exact_names_without_using_labels_or_events() {
        let original = data(&["Y", "unused", "X"]);
        let named = matrix(&["X", "Y"], &[&[1., 0.2], &[0.3, 1.]]);
        let model = named.to_sample_model(&original).unwrap();
        assert_eq!(model.channels, vec![2, 0]);
        assert_eq!(
            NamedOrdinaryMatrix::from_sample_model(&model, &original).unwrap(),
            named
        );
        let mut no_events = original.clone();
        no_events.columns.clear();
        assert_eq!(named.to_sample_model(&no_events).unwrap(), model);
        // Unselected parameters do not participate in ordinary name resolution.
        let unrelated_duplicates = data(&["X", "unused", "Y", "unused"]);
        let selected = named.to_sample_model(&unrelated_duplicates).unwrap();
        assert_eq!(
            NamedOrdinaryMatrix::from_sample_model(&selected, &unrelated_duplicates).unwrap(),
            named
        );
        assert!(named.to_sample_model(&data(&["x", "Y"])).is_err());
        assert!(named.to_sample_model(&data(&["X", "Y", "Y"])).is_err());
        let mut spectral = model;
        spectral.method = "ls".into();
        assert!(NamedOrdinaryMatrix::from_sample_model(&spectral, &original).is_err());
    }

    #[test]
    fn ownership_uses_first_opposite_named_stem_in_sample_order() {
        let sample = names(&["FL1-H", "FL1_Area", "FL1-A", "FL1", "FL1-W"]);
        assert_eq!(
            owned_parameters("FL1-H", &sample, &sample).unwrap(),
            names(&["FL1-H", "FL1_Area"])
        );
        assert_eq!(
            owned_parameters("FL1_Area", &sample, &sample).unwrap(),
            names(&["FL1_Area", "FL1-H"])
        );
        assert_eq!(
            owned_parameters("FL1", &sample, &sample).unwrap(),
            names(&["FL1"])
        );
        assert_eq!(
            owned_parameters("FL1-W", &sample, &sample).unwrap(),
            names(&["FL1-W"])
        );
        assert_eq!(
            owned_parameters("FL1-H", &sample, &names(&["FL1-A"])).unwrap(),
            names(&["FL1-H"])
        );
        assert_eq!(
            owned_parameters("FL1-H", &sample, &names(&["FL1_Area"])).unwrap(),
            names(&["FL1-H", "FL1_Area"])
        );
        assert!(owned_parameters("absent", &sample, &sample).is_err());
        assert!(owned_parameters("FL1-H", &sample, &names(&["X", "X"])).is_err());
    }

    #[test]
    fn special_type_precedence_and_case_are_preserved() {
        for pair in [
            ["MFI-H", "MFI-A"],
            ["Ref-L1-H", "Ref-L1-A"],
            ["Weight1-H", "Weight1-A"],
            ["Pressure-H", "Pressure-A"],
            ["EventWidth-H", "EventWidth-A"],
            ["-H", "-A"],
            ["X-h", "X-A"],
        ] {
            let parameters = names(&pair);
            assert_eq!(
                owned_parameters(pair[0], &parameters, &parameters).unwrap(),
                names(&[pair[0]])
            );
        }
        let parameters = names(&["EventWidth-Height", "EventWidth_Area"]);
        assert_eq!(
            owned_parameters(&parameters[0], &parameters, &parameters).unwrap(),
            parameters
        );
        let parameters = names(&["X_Height", "X-Area", "x-A"]);
        assert_eq!(
            owned_parameters(&parameters[0], &parameters, &parameters).unwrap(),
            names(&["X_Height", "X-Area"])
        );
    }

    #[test]
    fn projection_keeps_only_owned_columns_and_missing_sources_become_identity() {
        let aggregate = matrix(
            &["Y", "X", "Z"],
            &[&[1., 0.3, 0.7], &[0.2, 1., 0.8], &[0.4, 0.5, 1.]],
        );
        let projected = project_owned(
            &names(&["X", "Y", "absent"]),
            &aggregate,
            &names(&["X", "absent", "not-in-destination"]),
        )
        .unwrap();
        assert_eq!(
            projected.matrix,
            vec![vec![1., 0., 0.], vec![0.3, 1., 0.], vec![0., 0., 1.]]
        );
        let base = matrix(&["X", "Y"], &[&[1., 0.2], &[0.4, 1.]]);
        let donor = NamedOrdinaryMatrix::identity(names(&["Y"])).unwrap();
        assert_eq!(
            merge_owned(&base, &donor, &names(&["X"])).unwrap().matrix,
            vec![vec![1., 0.2], vec![0., 1.]]
        );
        assert_eq!(
            merge_owned(&base, &donor, &names(&["absent"])).unwrap(),
            base
        );
    }

    #[test]
    fn sparse_getter_threshold_is_strict_and_does_not_normalize_unowned_values() {
        let base = matrix(&["X", "Y"], &[&[1., 5e-12], &[0.4, 1.]]);
        for (coefficient, expected) in [
            (1e-10, 0.),
            (-1e-10, 0.),
            (1.0000000001e-10, 1.0000000001e-10),
            (-1.0000000001e-10, -1.0000000001e-10),
        ] {
            let donor = matrix(&["X", "Y"], &[&[1., 0.9], &[coefficient, 1.]]);
            let merged = merge_owned(&base, &donor, &names(&["X"])).unwrap();
            assert_eq!(merged.matrix, vec![vec![1., 5e-12], vec![expected, 1.]]);
        }
        let zero_diagonal_donor = matrix(&["X", "Y"], &[&[0., 1.], &[1., 1.]]);
        assert_eq!(
            merge_owned(&base, &zero_diagonal_donor, &names(&["X"]))
                .unwrap()
                .matrix[0][0],
            1.
        );
    }

    #[test]
    fn batch_validates_only_final_aggregate_and_last_owner_wins() {
        let base = matrix(&["X", "Y"], &[&[1., 1.], &[0., 1.]]);
        let first = OwnedContribution {
            owned_parameters: names(&["X"]),
            model: matrix(&["X", "Y"], &[&[1., 0.], &[1., 1.]]),
        };
        let second = OwnedContribution {
            owned_parameters: names(&["Y"]),
            model: NamedOrdinaryMatrix::identity(names(&["X", "Y"])).unwrap(),
        };
        assert!(merge_owned(&base, &first.model, &first.owned_parameters).is_err());
        let final_matrix = merge_owned_many(&base, &[first.clone(), second.clone()]).unwrap();
        assert_eq!(final_matrix.matrix, vec![vec![1., 0.], vec![1., 1.]]);
        let replacement = OwnedContribution {
            owned_parameters: names(&["X"]),
            model: second.model.clone(),
        };
        assert_eq!(
            merge_owned_many(&base, &[first, second, replacement])
                .unwrap()
                .matrix,
            vec![vec![1., 0.], vec![0., 1.]]
        );
    }

    #[test]
    fn failures_leave_inputs_exact_and_validate_all_matrix_boundaries() {
        let good = NamedOrdinaryMatrix::identity(names(&["X", "Y"])).unwrap();
        let before = good.clone();
        for invalid in [
            matrix(&["X", "X"], &[&[1., 0.], &[0., 1.]]),
            matrix(&["", "Y"], &[&[1., 0.], &[0., 1.]]),
            matrix(&["X", "Y"], &[&[1.], &[0., 1.]]),
            matrix(&["X", "Y"], &[&[1., f64::NAN], &[0., 1.]]),
            matrix(&["X", "Y"], &[&[1., f64::INFINITY], &[0., 1.]]),
            matrix(&["X", "Y"], &[&[1., 1.], &[1., 1.]]),
        ] {
            assert!(invalid.validate().is_err());
            assert!(merge_owned(&good, &invalid, &names(&["X"])).is_err());
        }
        assert!(NamedOrdinaryMatrix::identity(vec![]).is_err());
        assert!(merge_owned(&good, &good, &names(&["X", "X"])).is_err());
        assert_eq!(good, before);
    }

    #[test]
    fn display_and_operator_comparison_have_distinct_domain_and_precision_rules() {
        let original = matrix(&["X", "Y"], &[&[1., 0.2], &[0.1, 1.]]);
        let reordered = matrix(&["Y", "X"], &[&[1., 0.1], &[0.2, 1.]]);
        let expanded = matrix(
            &["Z", "Y", "X"],
            &[&[1., 0., 0.], &[0., 1., 0.1], &[0., 0.2, 1.]],
        );
        for equivalent in [&reordered, &expanded] {
            assert!(equivalent.operator_equal(&original).unwrap());
            assert!(!equivalent.display_equal(&original).unwrap());
        }
        let mut tiny = original.clone();
        tiny.matrix[0][1] += 1e-8;
        assert!(tiny.display_equal(&original).unwrap());
        assert!(!tiny.operator_equal(&original).unwrap());
        tiny.matrix[0][1] = original.matrix[0][1] + 1e-12;
        assert!(tiny.operator_equal(&original).unwrap());
        let near_singular = matrix(&["X", "Y"], &[&[1., 1.], &[0.9999, 1.]]);
        let mut perturbed = near_singular.clone();
        perturbed.matrix[0][1] += 1e-12;
        assert!(!perturbed.operator_equal(&near_singular).unwrap());
    }

    #[test]
    fn compact_columns_match_full_donor_transfer_across_reordered_domains() {
        let base = matrix(
            &["X", "Y", "Z"],
            &[&[1., 0.2, 0.03], &[0.1, 1., 0.04], &[0.05, 0.06, 1.]],
        );
        let donor = matrix(
            &["Z", "Y", "X"],
            &[&[1., 0.6, 0.5], &[0.7, 1., 0.3], &[0.8, 0.4, 1.]],
        );
        let columns = vec![
            NamedOrdinaryColumn {
                parameter: "X".into(),
                receivers: names(&["Y", "X", "Z", "outside"]),
                values: vec![0.3, 1., 0.5, 999.],
            },
            NamedOrdinaryColumn {
                parameter: "Y".into(),
                receivers: names(&["X", "Z", "Y"]),
                values: vec![0.4, 0.6, 1.],
            },
        ];
        let before = (base.clone(), columns.clone());
        let assembled = assemble_owned_columns(&base, &columns).unwrap();
        let full = merge_owned(&base, &donor, &names(&["X", "Y"])).unwrap();
        assert_eq!(assembled, full);
        assert_eq!(
            assembled.matrix,
            vec![vec![1., 0.4, 0.03], vec![0.3, 1., 0.04], vec![0.5, 0.6, 1.]]
        );
        assert_eq!((base, columns.clone()), before);
        let json = serde_json::to_string(&columns).unwrap();
        assert_eq!(
            serde_json::from_str::<Vec<NamedOrdinaryColumn>>(&json).unwrap(),
            columns
        );
        assert!(
            serde_json::from_value::<NamedOrdinaryColumn>(serde_json::json!({
                "parameter":"X", "receivers":[], "values":[], "unexpected":true
            }))
            .is_err()
        );
    }

    #[test]
    fn compact_missing_receivers_and_sparse_values_use_identity_defaults() {
        let base = matrix(
            &["X", "Y", "Z"],
            &[&[1., 0.2, 5e-12], &[0.3, 1., 0.4], &[0.5, 0.6, 1.]],
        );
        let columns = vec![
            NamedOrdinaryColumn {
                parameter: "X".into(),
                receivers: names(&["X", "Y", "Z"]),
                values: vec![0., -1e-10, 1.0000000001e-10],
            },
            NamedOrdinaryColumn {
                parameter: "Y".into(),
                receivers: vec![],
                values: vec![],
            },
            NamedOrdinaryColumn {
                parameter: "absent".into(),
                receivers: names(&["X"]),
                values: vec![100.],
            },
        ];
        let assembled = assemble_owned_columns(&base, &columns).unwrap();
        assert_eq!(
            assembled.matrix,
            vec![
                vec![1., 0., 5e-12],
                vec![0., 1., 0.4],
                vec![1.0000000001e-10, 0., 1.]
            ]
        );
        let incomplete = NamedOrdinaryColumn {
            parameter: "X".into(),
            receivers: names(&["Y"]),
            values: vec![-0.3],
        };
        let assembled = assemble_owned_columns(&base, &[incomplete]).unwrap();
        assert_eq!(
            assembled.matrix,
            vec![vec![1., 0.2, 5e-12], vec![-0.3, 1., 0.4], vec![0., 0.6, 1.]]
        );
    }

    #[test]
    fn compact_assembly_checks_only_final_three_by_three_invertibility() {
        let base = matrix(
            &["X", "Y", "Z"],
            &[&[1., 1., 0.], &[0., 1., 0.], &[0., 0., 1.]],
        );
        let x = NamedOrdinaryColumn {
            parameter: "X".into(),
            receivers: names(&["X", "Y"]),
            values: vec![1., 1.],
        };
        let y = NamedOrdinaryColumn {
            parameter: "Y".into(),
            receivers: names(&["Y", "Z"]),
            values: vec![1., 0.25],
        };
        assert!(assemble_owned_columns(&base, std::slice::from_ref(&x)).is_err());
        let assembled = assemble_owned_columns(&base, &[x, y.clone()]).unwrap();
        assert_eq!(
            assembled.matrix,
            vec![vec![1., 0., 0.], vec![1., 1., 0.], vec![0., 0.25, 1.]]
        );
        // This triangular result has the independent inverse x=u, y=v-u,
        // z=w-(v-u)/4, unlike the singular partial first two columns.
        let original = data(&["X", "Y", "Z"]);
        let (working, _) = assembled
            .to_sample_model(&original)
            .unwrap()
            .apply(&original)
            .unwrap();
        for event in 0..2 {
            let [u, v, w] = std::array::from_fn(|i| original.columns[i][event]);
            assert_eq!(working.columns[0][event], u);
            assert_eq!(working.columns[1][event], v - u);
            assert_eq!(working.columns[2][event], w - (v - u) / 4.);
        }
        let singular_base = matrix(
            &["X", "Y", "Z"],
            &[&[1., 1., 0.], &[1., 1., 0.], &[0., 0., 1.]],
        );
        assert!(singular_base.validate().is_err());
        assert_eq!(
            assemble_owned_columns(&singular_base, &[y]).unwrap(),
            assembled
        );
    }

    #[test]
    fn compact_invalid_columns_reject_atomically_even_when_source_is_absent() {
        let base = NamedOrdinaryMatrix::identity(names(&["X", "Y"])).unwrap();
        let before = base.clone();
        let good = NamedOrdinaryColumn {
            parameter: "X".into(),
            receivers: names(&["Y"]),
            values: vec![0.2],
        };
        for bad in [
            NamedOrdinaryColumn {
                parameter: " ".into(),
                receivers: vec![],
                values: vec![],
            },
            NamedOrdinaryColumn {
                parameter: "Y".into(),
                receivers: names(&[""]),
                values: vec![1.],
            },
            NamedOrdinaryColumn {
                parameter: "Y".into(),
                receivers: names(&["X", "X"]),
                values: vec![0.1, 0.2],
            },
            NamedOrdinaryColumn {
                parameter: "Y".into(),
                receivers: names(&["X"]),
                values: vec![],
            },
            NamedOrdinaryColumn {
                parameter: "absent".into(),
                receivers: names(&["X"]),
                values: vec![f64::NAN],
            },
            NamedOrdinaryColumn {
                parameter: "absent".into(),
                receivers: names(&["X"]),
                values: vec![f64::INFINITY],
            },
            good.clone(),
        ] {
            let columns = vec![good.clone(), bad];
            let snapshot = format!("{columns:?}");
            assert!(assemble_owned_columns(&base, &columns).is_err());
            assert_eq!(format!("{columns:?}"), snapshot);
            assert_eq!(base, before);
        }
        let malformed = matrix(&["X", "Y"], &[&[1.], &[0., 1.]]);
        assert!(assemble_owned_columns(&malformed, &[good]).is_err());
    }
}
