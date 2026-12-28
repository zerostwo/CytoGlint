//! Explicit gated-control calculation; live instrument control specimens are separate.
use crate::{
    auto_compensation::{estimate_pair_with_policy, CenterMethod, EmptyPopulationPolicy},
    compensation::CompensationState,
    ordinary_control_ownership::{
        assemble_owned_columns, NamedOrdinaryColumn, NamedOrdinaryMatrix,
    },
    session::{Sample, Session},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ControlSelection {
    pub parameter: String,
    pub sample_id: String,
    pub negative_gate_id: Option<String>,
    pub positive_gate_id: String,
    pub statistic: CenterMethod,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NegativeSelection {
    pub sample_id: String,
    pub gate_id: String,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AutoCompensationInput {
    pub target_sample_id: String,
    pub controls: Vec<ControlSelection>,
    pub universal_negative: Option<NegativeSelection>,
    #[serde(
        default,
        skip_serializing_if = "EmptyPopulationPolicy::is_require_events"
    )]
    pub empty_population_policy: EmptyPopulationPolicy,
}

pub(crate) fn channel(sample: &Sample, name: &str) -> Result<usize, String> {
    if sample.is_only_unmixed() {
        return Err("Only-unmixed input has no detector observations for control fitting".into());
    }
    let found: Vec<_> = sample
        .base_data()
        .channels
        .iter()
        .enumerate()
        .filter(|(_, c)| c.name == name)
        .map(|(i, _)| i)
        .collect();
    if found.len() != 1 {
        return Err(
            "Automatic compensation requires unique matching original channel names".into(),
        );
    }
    Ok(found[0])
}

/// Check the entire gate dependency closure before using any membership masks.
pub(crate) fn raw_population(
    sample: &Sample,
    gate_id: &str,
    model: Option<&CompensationState>,
) -> Result<Vec<bool>, String> {
    let mask = raw_population_allow_empty(sample, gate_id, model)?;
    if !mask.iter().any(|v| *v) {
        return Err("Control populations must contain events".into());
    }
    Ok(mask)
}
pub(crate) fn raw_population_allow_empty(
    sample: &Sample,
    gate_id: &str,
    model: Option<&CompensationState>,
) -> Result<Vec<bool>, String> {
    if sample.is_only_unmixed() {
        return Err("Only-unmixed input has no detector observations for control fitting".into());
    }
    let selected = sample
        .gates
        .iter()
        .position(|g| g.id == gate_id)
        .ok_or("Control population does not exist in its sample")?;
    let mut pending = vec![gate_id];
    let mut seen = HashSet::new();
    let processed: HashSet<usize> = model
        .map(|m| {
            m.output_indices(sample.base_data().channels.len())
                .into_iter()
                .collect()
        })
        .unwrap_or_default();
    while let Some(id) = pending.pop() {
        if !seen.insert(id) {
            continue;
        }
        let gate = sample
            .gates
            .iter()
            .find(|g| g.id == id)
            .ok_or("Control population does not exist in its sample")?;
        pending.extend(gate.parent_id.as_deref());
        if let Some(logic) = gate.logic() {
            pending.extend(logic.operands());
        }
        if let Some(g) = gate.geometry() {
            let uses_y = !matches!(g.shape, crate::gates::Shape::Range { .. });
            if sample.legacy_working
                || g.x >= sample.base_data().channels.len()
                || (uses_y && g.y >= sample.base_data().channels.len())
                || processed.contains(&g.x)
                || (uses_y && processed.contains(&g.y))
            {
                return Err("Control populations must not depend on compensated parameters".into());
            }
        }
    }
    let closure: Vec<_> = sample
        .gates
        .iter()
        .filter(|g| seen.contains(g.id.as_str()))
        .cloned()
        .collect();
    let selected = closure
        .iter()
        .position(|g| g.id == sample.gates[selected].id)
        .unwrap();
    let masks = crate::plots::gate_masks(sample.base_data(), &closure)?;
    Ok(masks[selected].as_slice()?.to_vec())
}
fn values(sample: &Sample, mask: &[bool], index: usize) -> Vec<f32> {
    sample.base_data().columns[index]
        .iter()
        .zip(mask)
        .filter_map(|(v, keep)| keep.then_some(*v))
        .collect()
}

impl Session {
    pub(crate) fn calculate_auto_compensation(
        &self,
        input: &AutoCompensationInput,
    ) -> Result<(CompensationState, Value), String> {
        self.calculate_auto_compensation_candidate(input, &[])
    }
    pub(crate) fn calculate_auto_compensation_candidate(
        &self,
        input: &AutoCompensationInput,
        candidates: &[crate::compensation_session::CompensationSnapshot],
    ) -> Result<(CompensationState, Value), String> {
        let target = self
            .samples
            .iter()
            .find(|s| s.id == input.target_sample_id)
            .ok_or("Automatic compensation target does not exist")?;
        if target.is_only_unmixed() {
            return Err(
                "Only-unmixed input has no detector observations for control fitting".into(),
            );
        }
        if input.controls.len() < 2 || input.controls.len() > 1024 {
            return Err("Automatic compensation requires at least two distinct parameters".into());
        }
        let model_for = |sample: &Sample| -> Option<CompensationState> {
            candidates
                .iter()
                .find(|s| s.sample_id == sample.id)
                .map_or_else(|| sample.compensation_state.clone(), |s| s.model.clone())
        };
        if model_for(target)
            .as_ref()
            .is_some_and(|s| s.method != "compensation")
        {
            return Err(
                "Clear the spectral model before applying ordinary automatic compensation".into(),
            );
        }
        let mut names = HashSet::new();
        for c in &input.controls {
            if c.parameter.trim().is_empty() || !names.insert(c.parameter.as_str()) {
                return Err(
                    "Automatic compensation requires at least two distinct parameters".into(),
                );
            }
        }
        let parameters: Vec<_> = input.controls.iter().map(|c| c.parameter.clone()).collect();
        for name in &parameters {
            channel(target, name)?;
        }
        let mut columns = Vec::with_capacity(parameters.len());
        let mut contributions = Vec::with_capacity(parameters.len());
        let mut pairs = vec![];
        let mut populations = vec![];
        let mut warnings = vec![];
        for (source, control) in input.controls.iter().enumerate() {
            let mut column = NamedOrdinaryColumn {
                parameter: control.parameter.clone(),
                receivers: parameters.clone(),
                values: vec![0.; parameters.len()],
            };
            let positive = self
                .samples
                .iter()
                .find(|s| s.id == control.sample_id)
                .ok_or("Control sample does not exist")?;
            let (negative_id, negative_gate) = match &input.universal_negative {
                Some(n) => (n.sample_id.as_str(), n.gate_id.as_str()),
                None => (
                    control.sample_id.as_str(),
                    control
                        .negative_gate_id
                        .as_deref()
                        .ok_or("Select a negative population for every control")?,
                ),
            };
            let negative = self
                .samples
                .iter()
                .find(|s| s.id == negative_id)
                .ok_or("Control sample does not exist")?;
            if negative.id == positive.id && negative_gate == control.positive_gate_id {
                return Err("Negative and positive populations must be different".into());
            }
            let population = if input.empty_population_policy.is_require_events() {
                raw_population
            } else {
                raw_population_allow_empty
            };
            let positive_mask = population(
                positive,
                &control.positive_gate_id,
                model_for(positive).as_ref(),
            )?;
            let negative_mask = population(negative, negative_gate, model_for(negative).as_ref())?;
            let pos_x = values(
                positive,
                &positive_mask,
                channel(positive, &control.parameter)?,
            );
            let neg_x = values(
                negative,
                &negative_mask,
                channel(negative, &control.parameter)?,
            );
            if neg_x.is_empty() {
                warnings.push(format!(
                    "Control {} has an empty negative population; zero statistics were used",
                    control.parameter
                ));
            }
            if pos_x.is_empty() {
                warnings.push(format!(
                    "Control {} has an empty positive population; zero statistics were used",
                    control.parameter
                ));
            }
            populations.push(json!({"parameter":control.parameter,"sample_id":positive.id,"negative_sample_id":negative.id,"negative_gate_id":negative_gate,"positive_gate_id":control.positive_gate_id,"negative_events":neg_x.len(),"positive_events":pos_x.len()}));
            for (detector, value) in column.values.iter_mut().enumerate() {
                if detector == source {
                    *value = 1.;
                    continue;
                }
                let name = &input.controls[detector].parameter;
                let neg_y = values(negative, &negative_mask, channel(negative, name)?);
                let pos_y = values(positive, &positive_mask, channel(positive, name)?);
                let estimate = estimate_pair_with_policy(
                    &neg_x,
                    &neg_y,
                    &pos_x,
                    &pos_y,
                    control.statistic,
                    input.empty_population_policy,
                )?;
                if estimate.delta_x < 1e-6 {
                    warnings.push(format!("Control {} has insufficient positive-negative separation; spillover is zero",control.parameter));
                }
                *value = estimate.coefficient;
                pairs.push(json!({"source":control.parameter,"target":name,"estimate":estimate}));
            }
            // Explicit calculator selections own exactly one source. Native specimen
            // H/A ownership is a separate setup contract, not inferred here.
            contributions.push(
                json!({"sample_id":positive.id,"parameter":control.parameter,
                "owned_parameters":[control.parameter],"automatic_column":column}),
            );
            columns.push(column);
        }
        warnings.sort();
        warnings.dedup();
        let aggregate = assemble_owned_columns(
            &NamedOrdinaryMatrix::identity(parameters.clone())?,
            &columns,
        )?;
        let model = aggregate.to_sample_model(target.base_data())?;
        let report = json!({"target_sample_id":target.id,"empty_population_policy":input.empty_population_policy,"channels":parameters,"matrix":aggregate.matrix,"model":model,"pairs":pairs,"populations":populations,"contributions":contributions,"warnings":warnings});
        Ok((model, report))
    }
    pub(crate) fn dispatch_auto_compensation(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        let input: AutoCompensationInput =
            serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let (model, report) = self.calculate_auto_compensation(&input)?;
        if command == "calculate_auto_compensation" {
            return Ok(report);
        }
        self.install_auto_compensation(input, model, report)?;
        self.view()
    }
}
