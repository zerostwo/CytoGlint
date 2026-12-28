//! Pure fitting and named assembly for ordinary multi-control specimens.
//!
//! Membership follows each donor's explicitly supplied current ordinary operator;
//! statistics always read immutable original events. Session publication, ownership
//! lifecycle, manual flags and transaction policy belong to the caller.

use crate::{
    auto_compensation::{estimate_pair_with_policy, EmptyPopulationPolicy},
    auto_compensation_live::FitStatus,
    auto_compensation_session::{channel, ControlSelection, NegativeSelection},
    compensation::CompensationState,
    ordinary_control_ownership::{
        assemble_owned_columns, merge_owned_many, owned_parameters, NamedOrdinaryColumn,
        NamedOrdinaryMatrix, OwnedContribution,
    },
    session::{Gate, Sample},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OrdinarySpecimen {
    pub id: String,
    pub parameters: Vec<String>,
    pub config: OrdinarySpecimenConfig,
    /// Exact saved owner bases. Until populations are configured, no fit runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved_baseline: Option<OrdinarySavedBaseline>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OrdinarySavedBaseline {
    pub applied_seed: NamedOrdinaryMatrix,
    pub automatic_seed: NamedOrdinaryMatrix,
    #[serde(default)]
    pub populations_configured: bool,
}

impl OrdinarySpecimen {
    pub fn requires_saved_populations(&self) -> bool {
        self.saved_baseline
            .as_ref()
            .is_some_and(|saved| !saved.populations_configured)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OrdinarySpecimenConfig {
    pub node_id: String,
    pub controls: Vec<ControlSelection>,
    pub universal_negative: Option<NegativeSelection>,
    #[serde(default)]
    pub empty_population_policy: EmptyPopulationPolicy,
    /// Direct universal-negative removal continues with the native missing-gate
    /// reset rule. Older setups keep their original invalid-fit behavior.
    #[serde(default, skip_serializing_if = "is_false")]
    pub reset_missing_negative: bool,
}
fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OrdinaryControlState {
    pub specimen_id: String,
    pub parameter: String,
    pub owned_parameters: Vec<String>,
    pub automatic_model: Option<NamedOrdinaryMatrix>,
    pub manual: bool,
    pub status: FitStatus,
    pub error: Option<String>,
    pub report: Value,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OrdinarySpecimenReference {
    pub specimen_id: String,
    /// Last published source, separate from the recipient's accepted applied model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_source: Option<NamedOrdinaryMatrix>,
}

fn validate_parameters(parameters: &[String]) -> Result<(), String> {
    let mut names = HashSet::new();
    if parameters.is_empty()
        || parameters.len() > crate::model::MAX_CHANNELS
        || parameters
            .iter()
            .any(|name| name.trim().is_empty() || !names.insert(name))
    {
        return Err("Ordinary specimen parameters must be nonempty and exactly unique".into());
    }
    Ok(())
}

fn effective_population(
    sample: &Sample,
    gate_id: &str,
    candidate_model: Option<&CompensationState>,
) -> Result<Vec<bool>, String> {
    if sample.legacy_working {
        return Err("Ordinary specimen fitting does not support legacy working data".into());
    }
    if candidate_model.is_some_and(|model| model.method != "compensation") {
        return Err("Ordinary specimen populations require an ordinary compensation model".into());
    }
    let mut pending = vec![gate_id];
    let mut seen = HashSet::new();
    while let Some(id) = pending.pop() {
        if !seen.insert(id) {
            continue;
        }
        let gate = sample
            .gates
            .iter()
            .find(|g| g.id == id)
            .ok_or("Ordinary specimen control population does not exist in its sample")?;
        pending.extend(gate.parent_id.as_deref());
        if let Some(logic) = gate.logic() {
            pending.extend(logic.operands());
        }
        if let Some(geometry) = gate.geometry() {
            let uses_y = !matches!(geometry.shape, crate::gates::Shape::Range { .. });
            if geometry.x >= sample.original.channels.len()
                || (uses_y && geometry.y >= sample.original.channels.len())
            {
                return Err("Ordinary specimen control populations cannot use derived axes".into());
            }
        }
    }
    let gates: Vec<Gate> = sample
        .gates
        .iter()
        .filter(|g| seen.contains(g.id.as_str()))
        .cloned()
        .collect();
    let selected = gates
        .iter()
        .position(|g| g.id == gate_id)
        .ok_or("Ordinary specimen control population does not exist in its sample")?;
    let working = candidate_model
        .map(|model| model.apply(sample.base_data()))
        .transpose()?;
    let effective = working
        .as_ref()
        .map_or(sample.base_data(), |(data, _)| data);
    let masks = crate::plots::gate_masks(effective, &gates)?;
    Ok(masks[selected].as_slice()?.to_vec())
}

fn uncompensated_values(
    sample: &Sample,
    mask: &[bool],
    parameter: &str,
) -> Result<Vec<f32>, String> {
    let index = channel(sample, parameter)?;
    sample.base_data().require_channels(&[index])?;
    let values: Vec<_> = sample.base_data().columns[index]
        .iter()
        .zip(mask)
        .filter_map(|(value, keep)| keep.then_some(*value))
        .collect();
    if values.iter().any(|v| !v.is_finite()) {
        return Err(
            "Ordinary specimen control populations contain nonfinite uncompensated values".into(),
        );
    }
    Ok(values)
}

/// Fit only the primary source column. `None` explicitly means an identity/raw
/// membership operator, rather than an implicit fallback to the accepted model.
#[allow(clippy::too_many_arguments)]
pub fn fit_donor(
    sample: &Sample,
    negative: &Sample,
    control: &ControlSelection,
    negative_gate_id: &str,
    parameters: &[String],
    candidate_model: Option<&CompensationState>,
    negative_model: Option<&CompensationState>,
    policy: EmptyPopulationPolicy,
) -> Result<(NamedOrdinaryMatrix, Value), String> {
    validate_parameters(parameters)?;
    if control.sample_id != sample.id {
        return Err("Ordinary control selection must name its donor sample".into());
    }
    if !parameters.contains(&control.parameter) {
        return Err("Ordinary control primary parameter is absent from the specimen domain".into());
    }
    if sample.id == negative.id && control.positive_gate_id == negative_gate_id {
        return Err("Negative and positive populations must be different".into());
    }
    let positive_mask = effective_population(sample, &control.positive_gate_id, candidate_model)?;
    let negative_mask = effective_population(negative, negative_gate_id, negative_model)?;
    let positive_x = uncompensated_values(sample, &positive_mask, &control.parameter)?;
    let negative_x = uncompensated_values(negative, &negative_mask, &control.parameter)?;
    if policy.is_require_events() && (positive_x.is_empty() || negative_x.is_empty()) {
        return Err("Control populations must contain events".into());
    }
    let mut column = NamedOrdinaryColumn {
        parameter: control.parameter.clone(),
        receivers: parameters.to_vec(),
        values: vec![0.; parameters.len()],
    };
    let mut pairs = vec![];
    let mut warnings = vec![];
    if positive_x.is_empty() {
        warnings.push("Positive control population is empty; zero statistics were used");
    }
    if negative_x.is_empty() {
        warnings.push("Negative control population is empty; zero statistics were used");
    }
    for (receiver, parameter) in parameters.iter().enumerate() {
        if parameter == &control.parameter {
            column.values[receiver] = 1.;
            continue;
        }
        let positive_y = uncompensated_values(sample, &positive_mask, parameter)?;
        let negative_y = uncompensated_values(negative, &negative_mask, parameter)?;
        let estimate = estimate_pair_with_policy(
            &negative_x,
            &negative_y,
            &positive_x,
            &positive_y,
            control.statistic,
            policy,
        )?;
        column.values[receiver] = estimate.coefficient;
        pairs.push(json!({"source":control.parameter,"target":parameter,"estimate":estimate}));
    }
    let model = assemble_owned_columns(
        &NamedOrdinaryMatrix::identity(parameters.to_vec())?,
        &[column],
    )?;
    let report = json!({
        "sample_id": sample.id, "parameter": control.parameter,
        "negative_sample_id": negative.id, "negative_gate_id": negative_gate_id,
        "positive_gate_id": control.positive_gate_id,
        "negative_events": negative_x.len(), "positive_events": positive_x.len(),
        "empty_population_policy": policy, "pairs": pairs, "warnings": warnings,
    });
    Ok((model, report))
}

/// Assemble applied or automatic donor matrices chosen by the caller. Donors are
/// keyed by sample ID; each sample may fill only one control setup item.
pub fn aggregate(
    specimen: &OrdinarySpecimen,
    donors: &[(String, NamedOrdinaryMatrix)],
) -> Result<NamedOrdinaryMatrix, String> {
    aggregate_with_seed(
        specimen,
        donors,
        specimen
            .saved_baseline
            .as_ref()
            .map(|saved| &saved.applied_seed),
    )
}

pub(crate) fn aggregate_with_seed(
    specimen: &OrdinarySpecimen,
    donors: &[(String, NamedOrdinaryMatrix)],
    seed: Option<&NamedOrdinaryMatrix>,
) -> Result<NamedOrdinaryMatrix, String> {
    validate_parameters(&specimen.parameters)?;
    let mut samples = HashSet::new();
    let mut primaries = HashSet::new();
    for control in &specimen.config.controls {
        if control.sample_id.trim().is_empty()
            || !samples.insert(&control.sample_id)
            || !primaries.insert(&control.parameter)
            || !specimen.parameters.contains(&control.parameter)
        {
            return Err("Ordinary specimen controls require distinct donor samples and primary parameters in the specimen domain".into());
        }
    }
    let mut supplied = HashSet::new();
    if donors.len() != samples.len()
        || donors
            .iter()
            .any(|(id, _)| !samples.contains(id) || !supplied.insert(id))
    {
        return Err(
            "Ordinary specimen donor models must match the configured samples exactly".into(),
        );
    }
    let mut contributions = Vec::with_capacity(donors.len());
    let mut owned = HashSet::new();
    for control in &specimen.config.controls {
        let (_, model) = donors
            .iter()
            .find(|(id, _)| id == &control.sample_id)
            .ok_or("Ordinary specimen donor model is missing")?;
        model.validate()?;
        let parameters =
            owned_parameters(&control.parameter, &model.parameters, &specimen.parameters)?;
        if parameters
            .iter()
            .any(|parameter| !owned.insert(parameter.clone()))
        {
            return Err(
                "Ordinary specimen controls cannot have overlapping owned parameters".into(),
            );
        }
        contributions.push(OwnedContribution {
            owned_parameters: parameters,
            model: model.clone(),
        });
    }
    let identity;
    let base = if let Some(seed) = seed {
        if seed.parameters != specimen.parameters {
            return Err("Saved ordinary seed domain must match specimen parameters".into());
        }
        seed
    } else {
        identity = NamedOrdinaryMatrix::identity(specimen.parameters.clone())?;
        &identity
    };
    merge_owned_many(base, &contributions)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        auto_compensation::CenterMethod,
        model::{Channel, Dataset},
        session::Session,
    };
    use std::collections::BTreeMap;

    fn names(values: &[&str]) -> Vec<String> {
        values.iter().map(|name| (*name).into()).collect()
    }
    fn sample(id: &str, values: &[&[f32]]) -> Sample {
        let mut session = Session::default();
        session
            .add_dataset(Dataset {
                name: id.into(),
                channels: values
                    .iter()
                    .enumerate()
                    .map(|(i, _)| Channel {
                        name: format!("FL{}-A", i + 1),
                        label: String::new(),
                        range: 1024.,
                    })
                    .collect(),
                columns: values.iter().map(|column| column.to_vec()).collect(),
                unavailable_channels: BTreeMap::new(),
                metadata: BTreeMap::new(),
            })
            .unwrap();
        let mut sample = session.samples.remove(0);
        sample.id = id.into();
        sample
    }
    fn range(id: &str, x: usize, min: f64, max: f64, parent: Option<&str>) -> Gate {
        serde_json::from_value(json!({
            "id":id,"name":id,"parent_id":parent,"shape":{"type":"range","min":min,"max":max},
            "x":x,"y":x,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},
        }))
        .unwrap()
    }
    fn control(sample: &Sample) -> ControlSelection {
        ControlSelection {
            sample_id: sample.id.clone(),
            parameter: "FL1-A".into(),
            positive_gate_id: "positive".into(),
            negative_gate_id: Some("negative".into()),
            statistic: CenterMethod::Mean,
        }
    }
    fn setup() -> (Sample, ControlSelection, Vec<String>) {
        let mut s = sample("donor", &[&[0., 10., 20., 30.], &[0., 2., 12., 30.]]);
        s.gates = vec![
            range("negative", 0, -1., 1., None),
            range("positive", 0, 5., 25., None),
        ];
        let c = control(&s);
        (s, c, names(&["FL1-A", "FL2-A"]))
    }
    fn model(sample: &Sample, upper: f64, lower: f64) -> CompensationState {
        NamedOrdinaryMatrix {
            parameters: names(&["FL1-A", "FL2-A"]),
            matrix: vec![vec![1., upper], vec![lower, 1.]],
        }
        .to_sample_model(&sample.original)
        .unwrap()
    }
    fn fit(
        sample: &Sample,
        control: &ControlSelection,
        candidate: Option<&CompensationState>,
    ) -> (NamedOrdinaryMatrix, Value) {
        fit_donor(
            sample,
            sample,
            control,
            "negative",
            &names(&["FL1-A", "FL2-A"]),
            candidate,
            candidate,
            EmptyPopulationPolicy::RequireEvents,
        )
        .unwrap()
    }

    #[test]
    fn own_source_gate_fits_raw_statistics_under_identity_source_row() {
        let (sample, mut control, _) = setup();
        let candidate = model(&sample, 0., 0.5);
        let before = format!("{sample:?}");
        for method in [CenterMethod::Mean, CenterMethod::Median] {
            control.statistic = method;
            let (fitted, report) = fit(&sample, &control, Some(&candidate));
            assert!((fitted.matrix[1][0] - 7. / 15.).abs() < 1e-7);
            assert_eq!(fitted.matrix[0], vec![1., 0.]);
            assert_eq!(fitted.matrix[1][1], 1.);
            assert_eq!(report["positive_events"], 2);
            assert_eq!(report["negative_events"], 1);
            assert_eq!(report["pairs"][0]["estimate"]["positive_x"], 15.);
            assert_eq!(report["pairs"][0]["estimate"]["positive_y"], 7.);
        }
        assert!(
            crate::auto_compensation_session::raw_population(&sample, "positive", Some(&candidate))
                .is_err(),
            "The existing explicit raw calculator must retain its stricter rule"
        );
        assert_eq!(format!("{sample:?}"), before);
    }

    #[test]
    fn full_current_operator_changes_membership_but_not_values_used_for_fit() {
        let (sample, control, _) = setup();
        let candidate = model(&sample, 0.5, 0.);
        let (raw, raw_report) = fit(&sample, &control, None);
        let (changed, report) = fit(&sample, &control, Some(&candidate));
        assert_eq!(raw_report["positive_events"], 2);
        assert_eq!(report["positive_events"], 3);
        assert_eq!(report["pairs"][0]["estimate"]["positive_x"], 20.);
        // Effective X is [9,14,15], but the fit uses selected original X [10,20,30].
        let expected_y = f64::from((44. / 3.) as f32);
        assert_eq!(report["pairs"][0]["estimate"]["positive_y"], expected_y);
        assert!((changed.matrix[1][0] - expected_y / 20.).abs() < 1e-12);
        assert!((raw.matrix[1][0] - 7. / 15.).abs() < 1e-12);
        assert!((changed.matrix[1][0] - expected_y / (38. / 3.)).abs() > 0.1);
    }

    #[test]
    fn independent_negative_sample_uses_its_own_membership_operator() {
        let mut positive = sample("positive-donor", &[&[20., 40.], &[10., 20.]]);
        positive.gates = vec![range("positive", 0, 1., 100., None)];
        let mut negative = sample("negative-donor", &[&[0., 4., 10.], &[0., 4., 2.]]);
        negative.gates = vec![range("negative", 0, -0.1, 3., None)];
        let negative_model = model(&negative, 1., 0.);
        let control = control(&positive);
        let parameters = names(&["FL1-A", "FL2-A"]);
        let (raw_negative, _) = fit_donor(
            &positive,
            &negative,
            &control,
            "negative",
            &parameters,
            None,
            None,
            EmptyPopulationPolicy::RequireEvents,
        )
        .unwrap();
        let (fitted, report) = fit_donor(
            &positive,
            &negative,
            &control,
            "negative",
            &parameters,
            None,
            Some(&negative_model),
            EmptyPopulationPolicy::RequireEvents,
        )
        .unwrap();
        assert_eq!(raw_negative.matrix[1][0], 0.5);
        assert!((fitted.matrix[1][0] - 13. / 28.).abs() < 1e-12);
        assert_eq!(report["negative_events"], 2);
        assert_eq!(report["pairs"][0]["estimate"]["negative_x"], 2.);
        assert_eq!(report["pairs"][0]["estimate"]["negative_y"], 2.);
        assert_eq!(report["negative_sample_id"], "negative-donor");
    }

    #[test]
    fn selected_population_preserves_parent_and_logical_dependency_closure() {
        let (mut sample, control, _) = setup();
        sample.gates = vec![
            range("negative", 0, -1., 1., None),
            range("parent", 1, 0., 15., None),
            range("child", 0, 5., 35., Some("parent")),
            range("exclude", 0, 15., 25., None),
            serde_json::from_value(json!({"id":"positive","name":"positive","parent_id":"child","logic":{"op":"not","left_id":null,"right_id":"exclude"}})).unwrap(),
            // Unrelated derived-axis metadata must not enter this fit's dependency closure.
            range("unrelated-derived", 8, 0., 1., None),
        ];
        let (fitted, report) = fit(&sample, &control, None);
        assert_eq!(report["positive_events"], 1);
        assert_eq!(fitted.matrix[1][0], 0.2);
        sample
            .gates
            .iter_mut()
            .find(|g| g.id == "parent")
            .unwrap()
            .geometry_mut()
            .unwrap()
            .x = 8;
        assert!(fit_donor(
            &sample,
            &sample,
            &control,
            "negative",
            &names(&["FL1-A", "FL2-A"]),
            None,
            None,
            EmptyPopulationPolicy::RequireEvents
        )
        .unwrap_err()
        .contains("derived axes"));
    }

    #[test]
    fn single_channel_empty_and_invalid_inputs_are_explicit() {
        let mut sample = sample("single", &[&[0., 10., 20.]]);
        sample.gates = vec![
            range("negative", 0, -1., 1., None),
            range("positive", 0, 5., 25., None),
        ];
        let control = control(&sample);
        let parameters = names(&["FL1-A"]);
        let (fitted, report) = fit_donor(
            &sample,
            &sample,
            &control,
            "negative",
            &parameters,
            None,
            None,
            EmptyPopulationPolicy::RequireEvents,
        )
        .unwrap();
        assert_eq!(fitted.matrix, vec![vec![1.]]);
        assert_eq!(report["positive_events"], 2);
        sample.gates[1].geometry_mut().unwrap().shape =
            crate::gates::Shape::Range { min: 30., max: 40. };
        assert!(fit_donor(
            &sample,
            &sample,
            &control,
            "negative",
            &parameters,
            None,
            None,
            EmptyPopulationPolicy::RequireEvents
        )
        .is_err());
        let (empty, report) = fit_donor(
            &sample,
            &sample,
            &control,
            "negative",
            &parameters,
            None,
            None,
            EmptyPopulationPolicy::ZeroStatistics,
        )
        .unwrap();
        assert_eq!(empty.matrix, vec![vec![1.]]);
        assert_eq!(report["positive_events"], 0);
        assert_eq!(report["warnings"].as_array().unwrap().len(), 1);
        let mut wrong_control = control.clone();
        wrong_control.sample_id = "foreign".into();
        assert!(fit_donor(
            &sample,
            &sample,
            &wrong_control,
            "negative",
            &parameters,
            None,
            None,
            EmptyPopulationPolicy::ZeroStatistics
        )
        .is_err());
        sample.legacy_working = true;
        assert!(fit_donor(
            &sample,
            &sample,
            &control,
            "negative",
            &parameters,
            None,
            None,
            EmptyPopulationPolicy::ZeroStatistics
        )
        .unwrap_err()
        .contains("legacy"));
    }

    #[test]
    fn unsupported_models_and_nonfinite_selected_raw_values_reject_without_mutation() {
        let (mut sample, control, parameters) = setup();
        let mut spectral = model(&sample, 0., 0.);
        spectral.method = "ls".into();
        let before = format!("{sample:?}");
        assert!(fit_donor(
            &sample,
            &sample,
            &control,
            "negative",
            &parameters,
            Some(&spectral),
            None,
            EmptyPopulationPolicy::RequireEvents
        )
        .unwrap_err()
        .contains("ordinary compensation"));
        assert_eq!(format!("{sample:?}"), before);
        sample.original.columns[1][1] = f32::NAN;
        assert!(fit_donor(
            &sample,
            &sample,
            &control,
            "negative",
            &parameters,
            None,
            None,
            EmptyPopulationPolicy::RequireEvents
        )
        .unwrap_err()
        .contains("nonfinite uncompensated"));
        sample.original.columns[1][1] = 2.;
        sample
            .original
            .unavailable_channels
            .insert(1, "missing".into());
        sample.original.columns[1].clear();
        assert!(fit_donor(
            &sample,
            &sample,
            &control,
            "negative",
            &parameters,
            None,
            None,
            EmptyPopulationPolicy::RequireEvents
        )
        .is_err());
    }

    fn specimen() -> OrdinarySpecimen {
        OrdinarySpecimen {
            saved_baseline: None,
            id: "specimen".into(),
            parameters: names(&["FL1-H", "FL2-H", "FL1-A", "FL2-A"]),
            config: OrdinarySpecimenConfig {
                reset_missing_negative: false,
                node_id: "node".into(),
                universal_negative: None,
                empty_population_policy: EmptyPopulationPolicy::RequireEvents,
                controls: ["FL1-H", "FL2-H"]
                    .iter()
                    .enumerate()
                    .map(|(i, name)| ControlSelection {
                        parameter: (*name).into(),
                        sample_id: format!("donor{i}"),
                        negative_gate_id: Some("n".into()),
                        positive_gate_id: "p".into(),
                        statistic: CenterMethod::Mean,
                    })
                    .collect(),
            },
        }
    }

    #[test]
    fn aggregation_maps_sample_ids_and_transfers_owned_ha_columns_only() {
        let specimen = specimen();
        let mut a = NamedOrdinaryMatrix::identity(specimen.parameters.clone()).unwrap();
        a.matrix[1][0] = 0.2;
        a.matrix[3][2] = 0.4;
        a.matrix[0][1] = 0.9; // Unrelated source columns are not this donor's authority.
        let mut b =
            NamedOrdinaryMatrix::identity(names(&["FL2-A", "FL1-A", "FL2-H", "FL1-H"])).unwrap();
        b.matrix[1][0] = 0.3;
        b.matrix[3][2] = 0.1;
        b.matrix[2][3] = 0.8;
        let donors = vec![("donor1".into(), b), ("donor0".into(), a)];
        let before = donors.clone();
        let result = aggregate(&specimen, &donors).unwrap();
        assert_eq!(
            result.matrix,
            vec![
                vec![1., 0.1, 0., 0.],
                vec![0.2, 1., 0., 0.],
                vec![0., 0., 1., 0.3],
                vec![0., 0., 0.4, 1.]
            ]
        );
        assert_eq!(donors, before);
        assert_eq!(
            serde_json::from_value::<OrdinarySpecimen>(serde_json::to_value(&specimen).unwrap())
                .unwrap(),
            specimen
        );
    }

    #[test]
    fn aggregate_rejects_ambiguous_or_missing_donor_rosters_and_singular_final() {
        let specimen = specimen();
        let identity = NamedOrdinaryMatrix::identity(specimen.parameters.clone()).unwrap();
        assert!(aggregate(&specimen, &[("donor0".into(), identity.clone())]).is_err());
        assert!(aggregate(
            &specimen,
            &[
                ("donor0".into(), identity.clone()),
                ("donor0".into(), identity.clone())
            ]
        )
        .is_err());
        let mut duplicate = specimen.clone();
        duplicate.config.controls[1].sample_id = "donor0".into();
        assert!(aggregate(
            &duplicate,
            &[
                ("donor0".into(), identity.clone()),
                ("donor1".into(), identity.clone())
            ]
        )
        .is_err());
        let mut overlap = specimen.clone();
        overlap.config.controls[1].parameter = "FL1-A".into();
        assert!(aggregate(
            &overlap,
            &[
                ("donor0".into(), identity.clone()),
                ("donor1".into(), identity.clone())
            ]
        )
        .unwrap_err()
        .contains("overlapping owned parameters"));
        let mut a = identity.clone();
        a.matrix[1][0] = 1.;
        let mut b = identity;
        b.matrix[0][1] = 1.;
        let donors = vec![("donor0".into(), a), ("donor1".into(), b)];
        let before = donors.clone();
        assert!(aggregate(&specimen, &donors).is_err());
        assert_eq!(donors, before);
    }
}
