//! Persisted ordinary fitting plans. Histories retain metadata/models, never event arrays.
use crate::{
    auto_compensation_session::{channel, AutoCompensationInput},
    compensation::CompensationState,
    compensation_session::CompensationSnapshot,
    edit_history::EditSnapshot,
    model::Dataset,
    session::Session,
    sharing,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AutoCompensationSetup {
    pub input: AutoCompensationInput,
    pub automatic_model: Option<CompensationState>,
    pub manual_parameters: Vec<String>,
    pub status: FitStatus,
    pub error: Option<String>,
    pub report: Value,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FitStatus {
    Valid,
    Invalid,
}
fn coefficient(model: Option<&CompensationState>, source: usize, target: usize) -> f64 {
    model
        .filter(|m| m.method == "compensation")
        .and_then(|m| {
            Some(
                m.matrix[m.channels.iter().position(|i| *i == target)?]
                    [m.channels.iter().position(|i| *i == source)?],
            )
        })
        .unwrap_or(if source == target { 1. } else { 0. })
}
/// Six fixed decimals of RAW spillover ratios, not percentages or absolute tolerance.
/// Rust midpoint formatting is explicitly not claimed bit-identical to vendor CLR formatting.
pub fn same_display_ratio(left: f64, right: f64) -> bool {
    format!("{left:.6}") == format!("{right:.6}")
}
fn differs(model: Option<&CompensationState>, baseline: &CompensationState, source: usize) -> bool {
    let channels: HashSet<_> = baseline
        .channels
        .iter()
        .copied()
        .chain(model.into_iter().flat_map(|m| m.channels.iter().copied()))
        .collect();
    channels.into_iter().any(|target| {
        !same_display_ratio(
            coefficient(model, source, target),
            coefficient(Some(baseline), source, target),
        )
    })
}
pub(crate) fn mark_manual_change(
    snapshot: &mut CompensationSnapshot,
    original: &Dataset,
) -> Result<(), String> {
    if let Some(owner) = &mut snapshot.ordinary_control {
        owner.manual = match (snapshot.model.as_ref(), owner.automatic_model.as_ref()) {
            (Some(current), Some(automatic)) if current.method == "compensation" => {
                !crate::ordinary_control_ownership::NamedOrdinaryMatrix::from_sample_model(
                    current, original,
                )?
                .display_equal(automatic)?
            }
            _ => true,
        };
    }
    let Some(plan) = snapshot.auto.as_mut() else {
        return Ok(());
    };
    let held = snapshot
        .model
        .as_ref()
        .is_none_or(|m| m.method != "compensation");
    plan.manual_parameters = plan
        .input
        .controls
        .iter()
        .filter_map(|c| {
            let source = original
                .channels
                .iter()
                .position(|v| v.name == c.parameter)?;
            (held
                || plan
                    .automatic_model
                    .as_ref()
                    .is_none_or(|baseline| differs(snapshot.model.as_ref(), baseline, source)))
            .then(|| c.parameter.clone())
        })
        .collect();
    Ok(())
}
fn merge_automatic(
    applied: Option<&CompensationState>,
    baseline: &CompensationState,
    manual: &[String],
    original: &Dataset,
) -> CompensationState {
    let mut channels = applied
        .filter(|m| m.method == "compensation")
        .map(|m| m.channels.clone())
        .unwrap_or_default();
    for channel in &baseline.channels {
        if !channels.contains(channel) {
            channels.push(*channel)
        }
    }
    let protected: HashSet<_> = manual.iter().map(String::as_str).collect();
    let matrix = channels
        .iter()
        .map(|target| {
            channels
                .iter()
                .map(|source| {
                    if baseline.channels.contains(source)
                        && !protected.contains(original.channels[*source].name.as_str())
                    {
                        coefficient(Some(baseline), *source, *target)
                    } else {
                        coefficient(applied, *source, *target)
                    }
                })
                .collect()
        })
        .collect();
    CompensationState {
        channels,
        matrix,
        method: "compensation".into(),
        weights: None,
        event_weight_models: None,
        source_channels: None,
        residual_full_matrix: false,
        spectral_bases: None,
        spectral_background: None,
        residual_matrix: None,
    }
}
impl Session {
    fn validate_plan_structure(
        &self,
        plan: &AutoCompensationSetup,
        target: &str,
        allow_missing_gates: bool,
    ) -> Result<(), String> {
        if plan.input.target_sample_id != target {
            return Err("Automatic setup target does not match its owning sample".into());
        }
        if !(2..=1024).contains(&plan.input.controls.len()) {
            return Err("Automatic compensation requires at least two distinct parameters".into());
        }
        let target = self
            .samples
            .iter()
            .find(|s| s.id == target)
            .ok_or("Automatic compensation target does not exist")?;
        let mut parameters = HashSet::new();
        for control in &plan.input.controls {
            if control.parameter.trim().is_empty() || !parameters.insert(control.parameter.as_str())
            {
                return Err(
                    "Automatic compensation requires at least two distinct parameters".into(),
                );
            }
            channel(target, &control.parameter)?;
            let sample = self
                .samples
                .iter()
                .find(|s| s.id == control.sample_id)
                .ok_or("Control sample does not exist")?;
            for parameter in &plan.input.controls {
                channel(sample, &parameter.parameter)?;
            }
            let check = |id: &str| -> Result<(), String> {
                if id.is_empty()
                    || (!allow_missing_gates && !sample.gates.iter().any(|g| g.id == id))
                {
                    Err("Control population does not exist in its sample".into())
                } else {
                    Ok(())
                }
            };
            check(&control.positive_gate_id)?;
            if let Some(negative) = &control.negative_gate_id {
                check(negative)?;
            } else if plan.input.universal_negative.is_none() {
                return Err("Select a negative population for every control".into());
            }
        }
        if let Some(negative) = &plan.input.universal_negative {
            let sample = self
                .samples
                .iter()
                .find(|s| s.id == negative.sample_id)
                .ok_or("Control sample does not exist")?;
            for parameter in &plan.input.controls {
                channel(sample, &parameter.parameter)?;
            }
            if negative.gate_id.is_empty()
                || (!allow_missing_gates && !sample.gates.iter().any(|g| g.id == negative.gate_id))
            {
                return Err("Control population does not exist in its sample".into());
            }
        }
        let mut manual = HashSet::new();
        if plan
            .manual_parameters
            .iter()
            .any(|p| !parameters.contains(p.as_str()) || !manual.insert(p))
        {
            return Err(
                "Manual automatic-compensation parameters must be unique setup parameters".into(),
            );
        }
        Ok(())
    }
    /// Stage all live fits and linked models before the existing transaction prepares arrays.
    /// `force` contains targets affected by semantic gate changes or explicit refresh/replay.
    pub(crate) fn reconcile_auto_candidates(
        &self,
        initial: Vec<CompensationSnapshot>,
        force: &[String],
        reconcile_flags: bool,
    ) -> Result<Vec<CompensationSnapshot>, String> {
        self.reconcile_auto_candidates_for_specimens(
            initial,
            force,
            reconcile_flags,
            &self.spectral_specimens,
            &[],
        )
    }
    pub(crate) fn reconcile_auto_candidates_for_specimens(
        &self,
        initial: Vec<CompensationSnapshot>,
        force: &[String],
        reconcile_flags: bool,
        specimens: &[crate::spectral_specimen::SpectralSpecimen],
        refresh: &[String],
    ) -> Result<Vec<CompensationSnapshot>, String> {
        let mut candidates: Vec<_> = self
            .samples
            .iter()
            .map(CompensationSnapshot::from_sample)
            .collect();
        for change in initial {
            let pos = candidates
                .iter()
                .position(|s| s.sample_id == change.sample_id)
                .ok_or("Automatic compensation target does not exist")?;
            candidates[pos] = change;
        }
        self.reconcile_ordinary_candidates(&mut candidates, force)?;
        let native_groups = self.native_owner_publication(specimens, &candidates);
        let specimens = native_groups.as_ref();
        self.validate_spectral_specimens(specimens, &candidates)?;
        // If a later prospective dependency invalidates a fit, retain the applied
        // model entering this transaction, never an intermediate staged fit.
        let retained_models: Vec<_> = candidates.iter().map(|s| s.model.clone()).collect();
        let mut evaluated = HashSet::new();
        let mut refreshed_references = HashSet::new();
        let mut settled = false;
        for _pass in 0..self.samples.len() + 2 {
            self.propagate_auto_links(&mut candidates)?;
            let changed: HashSet<_> = candidates
                .iter()
                .zip(&self.samples)
                .filter(|(c, s)| c.model != s.compensation_state)
                .map(|(c, _)| c.sample_id.clone())
                .collect();
            let mut did_evaluate = false;
            for i in 0..candidates.len() {
                let Some(mut plan) = candidates[i].auto.clone() else {
                    continue;
                };
                let old = &self.samples[i];
                let refit = force.contains(&old.id)
                    || plan
                        != old
                            .auto_compensation
                            .clone()
                            .unwrap_or_else(|| plan.clone())
                    || changed.contains(&old.id)
                    || plan
                        .input
                        .controls
                        .iter()
                        .any(|c| changed.contains(&c.sample_id))
                    || plan
                        .input
                        .universal_negative
                        .as_ref()
                        .is_some_and(|n| changed.contains(&n.sample_id));
                if !refit {
                    continue;
                }
                let eligibility: Vec<_> = plan
                    .input
                    .controls
                    .iter()
                    .map(|c| c.sample_id.as_str())
                    .chain(
                        plan.input
                            .universal_negative
                            .iter()
                            .map(|n| n.sample_id.as_str()),
                    )
                    .map(|id| {
                        let state = candidates.iter().find(|s| s.sample_id == id);
                        let original_len = self
                            .samples
                            .iter()
                            .find(|s| s.id == id)
                            .map_or(0, |s| s.original.channels.len());
                        (
                            id,
                            state
                                .and_then(|s| s.model.as_ref())
                                .map(|m| m.output_indices(original_len)),
                        )
                    })
                    .collect();
                let signature = serde_json::to_string(&(
                    i,
                    &plan.input,
                    &plan.manual_parameters,
                    &candidates[i].source_id,
                    candidates[i].model.as_ref().map(|m| m.method.as_str()),
                    eligibility,
                ))
                .map_err(|e| e.to_string())?;
                if !evaluated.insert(signature) {
                    continue;
                }
                did_evaluate = true;
                self.validate_plan_structure(&plan, &old.id, true)?;
                let calculated = if candidates[i].source_id.is_some() {
                    Err("Automatic setup is held while this sample links to another compensation control".into())
                } else {
                    self.calculate_auto_compensation_candidate(&plan.input, &candidates)
                };
                match calculated {
                    Ok((baseline, report)) => {
                        if reconcile_flags
                            && candidates[i]
                                .model
                                .as_ref()
                                .is_some_and(|m| m.method == "compensation")
                        {
                            plan.manual_parameters.retain(|parameter| {
                                channel(old, parameter).is_ok_and(|source| {
                                    differs(candidates[i].model.as_ref(), &baseline, source)
                                })
                            });
                        }
                        let all_manual = plan
                            .input
                            .controls
                            .iter()
                            .all(|c| plan.manual_parameters.contains(&c.parameter));
                        // Fully manual models retain their exact detector
                        // domain as well as coefficients. A dormant recipe
                        // must not expand a copied subset into extra processed
                        // channels. Clearing likewise retains None until resume.
                        if !all_manual {
                            candidates[i].model = Some(merge_automatic(
                                candidates[i].model.as_ref(),
                                &baseline,
                                &plan.manual_parameters,
                                old.base_data(),
                            ));
                            candidates[i].legacy = false;
                        }
                        plan.automatic_model = Some(baseline);
                        plan.report = report;
                        plan.status = FitStatus::Valid;
                        plan.error = None;
                    }
                    Err(error) => {
                        if candidates[i].source_id.is_none() {
                            candidates[i].model = retained_models[i].clone();
                        }
                        plan.automatic_model = None;
                        plan.report = Value::Null;
                        plan.status = FitStatus::Invalid;
                        plan.error = Some(error);
                    }
                }
                candidates[i].auto = Some(plan);
            }
            did_evaluate |= self.reconcile_reference_pass(
                &mut candidates,
                force,
                &mut evaluated,
                &mut refreshed_references,
                &retained_models,
            )?;
            if !did_evaluate {
                settled = true;
                break;
            }
        }
        if !settled {
            return Err("Automatic compensation dependency updates did not stabilize".into());
        }
        self.propagate_auto_links(&mut candidates)?;
        self.aggregate_spectral_candidates(&mut candidates, specimens, refresh)?;
        Ok(candidates
            .into_iter()
            .zip(&self.samples)
            .filter_map(|(c, s)| (c != CompensationSnapshot::from_sample(s)).then_some(c))
            .collect())
    }
    fn propagate_auto_links(&self, candidates: &mut [CompensationSnapshot]) -> Result<(), String> {
        // Model changes at an authority propagate with all targets validated together.
        for i in 0..candidates.len() {
            let Some(source_id) = candidates[i].source_id.clone() else {
                continue;
            };
            let source_index = candidates
                .iter()
                .position(|s| s.sample_id == source_id)
                .ok_or("Linked compensation source does not exist")?;
            let source = &candidates[source_index];
            if source.control
                && source
                    .model
                    .as_ref()
                    .is_some_and(|m| m.method == "compensation")
            {
                candidates[i].model = Some(sharing::remap_compensation(
                    source.model.as_ref().unwrap(),
                    self.samples[source_index].base_data(),
                    self.samples[i].base_data(),
                )?);
            } else {
                candidates[i].source_id = None;
            }
        }
        Ok(())
    }
    pub(crate) fn install_auto_compensation(
        &mut self,
        input: AutoCompensationInput,
        model: CompensationState,
        report: Value,
    ) -> Result<(), String> {
        let target = input.target_sample_id.clone();
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == target)
            .ok_or("Automatic compensation target does not exist")?;
        let mut snapshot = CompensationSnapshot::from_sample(sample);
        // Setup source/statistic changes intentionally return assigned rows to automatic.
        snapshot.auto = Some(AutoCompensationSetup {
            input,
            automatic_model: Some(model.clone()),
            manual_parameters: vec![],
            status: FitStatus::Valid,
            error: None,
            report,
        });
        snapshot.model = Some(model);
        snapshot.legacy = false;
        snapshot.source_id = None;
        self.validate_plan_structure(snapshot.auto.as_ref().unwrap(), &target, false)?;
        let changes =
            self.reconcile_auto_candidates(vec![snapshot], std::slice::from_ref(&target), false)?;
        if let Some(plan) = changes
            .iter()
            .find(|s| s.sample_id == target)
            .and_then(|s| s.auto.as_ref())
        {
            if plan.status == FitStatus::Invalid {
                return Err(plan
                    .error
                    .clone()
                    .unwrap_or("Automatic setup is invalid".into()));
            }
        }
        self.apply_compensation_snapshots(&changes, true)?;
        self.select_edit_sample(Some(target));
        Ok(())
    }
    pub(crate) fn dispatch_live_auto_compensation(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Request {
            target_sample_id: String,
            parameters: Option<Vec<String>>,
        }
        let request: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == request.target_sample_id)
            .ok_or("Automatic compensation target does not exist")?;
        let mut snapshot = CompensationSnapshot::from_sample(sample);
        let plan = snapshot
            .auto
            .as_mut()
            .ok_or("This sample has no persistent automatic compensation setup")?;
        if command == "clear_auto_compensation_setup" {
            snapshot.auto = None;
        } else if command == "resume_auto_compensation" {
            let parameters = request.parameters.unwrap_or_else(|| {
                plan.input
                    .controls
                    .iter()
                    .map(|c| c.parameter.clone())
                    .collect()
            });
            let mut seen = HashSet::new();
            if parameters
                .iter()
                .any(|p| !seen.insert(p) || !plan.input.controls.iter().any(|c| &c.parameter == p))
            {
                return Err(
                    "Return-to-automatic parameters must be unique setup parameters".into(),
                );
            }
            plan.manual_parameters.retain(|p| !parameters.contains(p));
        }
        let force = if command == "clear_auto_compensation_setup" {
            vec![]
        } else {
            vec![request.target_sample_id.clone()]
        };
        let changes = self.reconcile_auto_candidates(
            vec![snapshot],
            &force,
            command == "refresh_auto_compensation",
        )?;
        if command == "resume_auto_compensation"
            && changes
                .iter()
                .find(|s| s.sample_id == request.target_sample_id)
                .and_then(|s| s.auto.as_ref())
                .or(sample.auto_compensation.as_ref())
                .is_some_and(|p| p.status == FitStatus::Invalid)
        {
            return Err("Cannot return to automatic while control populations are invalid".into());
        }
        self.apply_compensation_snapshots(&changes, true)?;
        self.view()
    }
    /// Collect fits affected by candidate gate metadata, including ancestor and
    /// logical-gate dependencies. Shared by ordinary edits and batch preparation.
    pub(crate) fn auto_targets_after_metadata(
        &self,
        before: &EditSnapshot,
    ) -> Result<Option<Vec<String>>, String> {
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == before.sample_id)
            .ok_or("Sample does not exist")?;
        let changed: HashSet<_> = before
            .gates
            .iter()
            .chain(&sample.gates)
            .filter(|g| {
                let previous = before.gates.iter().find(|old| old.id == g.id);
                let next = sample.gates.iter().find(|new| new.id == g.id);
                match (previous, next) {
                    (Some(a), Some(b)) => {
                        a.parent_id != b.parent_id || a.definition != b.definition
                    }
                    _ => true,
                }
            })
            .map(|g| g.id.as_str())
            .collect();
        if changed.is_empty() {
            return Ok(None);
        }
        let depends = |sample_id: &str, gate_id: &str| -> bool {
            if sample_id != sample.id {
                return false;
            }
            let mut pending = vec![gate_id];
            let mut visited = HashSet::new();
            while let Some(id) = pending.pop() {
                if !visited.insert(id) {
                    continue;
                }
                if changed.contains(id) {
                    return true;
                }
                if let Some(g) = sample.gates.iter().find(|g| g.id == id) {
                    pending.extend(g.parent_id.as_deref());
                    if let Some(logic) = g.logic() {
                        pending.extend(logic.operands())
                    }
                }
            }
            false
        };
        Ok(Some(
            self.samples
                .iter()
                .filter_map(|s| {
                    s.auto_compensation
                        .as_ref()
                        .filter(|plan| {
                            plan.input.controls.iter().any(|c| {
                                depends(&c.sample_id, &c.positive_gate_id)
                                    || c.negative_gate_id
                                        .as_ref()
                                        .is_some_and(|g| depends(&c.sample_id, g))
                            }) || plan
                                .input
                                .universal_negative
                                .as_ref()
                                .is_some_and(|n| depends(&n.sample_id, &n.gate_id))
                        })
                        .map(|_| s.id.clone())
                        .or_else(|| {
                            s.reference_spectra
                                .as_ref()
                                .filter(|p| {
                                    p.population_dependencies(self)
                                        .into_iter()
                                        .any(|(sample, gate)| depends(sample, gate))
                                })
                                .map(|_| s.id.clone())
                        })
                })
                .collect(),
        ))
    }
    /// Called after candidate metadata is installed but before edit history changes.
    pub(crate) fn refresh_auto_after_metadata(
        &mut self,
        before: &EditSnapshot,
    ) -> Result<(), String> {
        self.refresh_population_axes(before)?;
        self.refresh_models_after_metadata(before)
    }
    pub(crate) fn refresh_models_after_metadata(
        &mut self,
        before: &EditSnapshot,
    ) -> Result<(), String> {
        let changed_populations = self.auto_targets_after_metadata(before)?;
        let mut targets = changed_populations.clone().unwrap_or_default();
        targets.extend(
            self.ordinary_specimens
                .iter()
                .flat_map(|g| g.config.controls.iter().map(|c| c.sample_id.clone())),
        );
        let (mut initial, groups, removed_targets) = self.stage_deleted_af(before);
        self.stage_negative_bindings(before, &mut initial, &mut targets);
        if changed_populations.is_none() && initial.is_empty() && targets.is_empty() {
            return Ok(());
        }
        for id in removed_targets {
            if !targets.contains(&id) {
                targets.push(id);
            }
        }
        if targets.is_empty()
            && self.spectral_specimens.is_empty()
            && self.ordinary_specimens.is_empty()
        {
            return Ok(());
        }
        let changes =
            self.reconcile_auto_candidates_for_specimens(initial, &targets, false, &groups, &[])?;
        self.apply_compensation_snapshots_with_specimens(&changes, false, &groups)
    }
    pub(crate) fn rebuild_imported_auto_compensation(&mut self) -> Result<(), String> {
        let targets: Vec<_> = self
            .samples
            .iter()
            .filter(|s| {
                s.auto_compensation.is_some()
                    || s.reference_spectra.is_some()
                    || s.ordinary_control.is_some()
            })
            .map(|s| s.id.clone())
            .collect();
        for sample in &self.samples {
            if let Some(plan) = &sample.auto_compensation {
                self.validate_plan_structure(plan, &sample.id, plan.status == FitStatus::Invalid)?;
            }
        }
        let changes =
            self.reconcile_auto_candidates(self.imported_reference_candidates()?, &targets, false)?;
        // Native plans recompute from raw controls. Explicit saved ordinary
        // baselines remain authoritative until populations are configured.
        self.apply_compensation_snapshots(&changes, false)
    }
}
