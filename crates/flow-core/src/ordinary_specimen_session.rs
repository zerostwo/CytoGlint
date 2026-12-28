//! Ordinary specimen ownership, publication and atomic model transitions.
use crate::{
    auto_compensation_live::FitStatus,
    compensation_session::CompensationSnapshot,
    experiment_hierarchy::{ControlBinding, ExperimentHierarchy, HierarchyKind, HierarchyNode},
    ordinary_control_ownership::{owned_parameters, NamedOrdinaryMatrix},
    ordinary_specimen::{
        self, OrdinaryControlState, OrdinarySpecimen, OrdinarySpecimenConfig,
        OrdinarySpecimenReference,
    },
    session::Session,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

impl Session {
    pub(crate) fn ordinary_candidates(
        &self,
        changes: &[CompensationSnapshot],
    ) -> Vec<CompensationSnapshot> {
        self.samples
            .iter()
            .map(|s| {
                changes
                    .iter()
                    .find(|c| c.sample_id == s.id)
                    .cloned()
                    .unwrap_or_else(|| CompensationSnapshot::from_sample(s))
            })
            .collect()
    }
    pub(crate) fn ordinary_matrices(
        &self,
        specimen: &OrdinarySpecimen,
        candidates: &[CompensationSnapshot],
        automatic: bool,
    ) -> Result<NamedOrdinaryMatrix, String> {
        let donors = specimen
            .config
            .controls
            .iter()
            .map(|control| {
                let state = candidates
                    .iter()
                    .find(|s| s.sample_id == control.sample_id)
                    .ok_or("Ordinary donor does not exist")?;
                let sample = self
                    .samples
                    .iter()
                    .find(|s| s.id == control.sample_id)
                    .ok_or("Ordinary donor does not exist")?;
                let matrix = if automatic {
                    state
                        .ordinary_control
                        .as_ref()
                        .and_then(|c| c.automatic_model.clone())
                        .ok_or("Ordinary automatic contribution is unavailable")?
                } else {
                    NamedOrdinaryMatrix::from_sample_model(
                        state
                            .model
                            .as_ref()
                            .ok_or("Ordinary donor requires a current matrix")?,
                        sample.base_data(),
                    )?
                };
                Ok((control.sample_id.clone(), matrix))
            })
            .collect::<Result<Vec<_>, String>>()?;
        ordinary_specimen::aggregate_with_seed(
            specimen,
            &donors,
            specimen.saved_baseline.as_ref().map(|saved| {
                if automatic {
                    &saved.automatic_seed
                } else {
                    &saved.applied_seed
                }
            }),
        )
    }
    pub(crate) fn ordinary_specimen_views(&self) -> Result<Vec<Value>, String> {
        let candidates = self.ordinary_candidates(&[]);
        self.ordinary_specimens
            .iter()
            .map(|g| self.ordinary_specimen_view(g, &candidates))
            .collect()
    }
    pub(crate) fn ordinary_specimen_view(
        &self,
        g: &OrdinarySpecimen,
        candidates: &[CompensationSnapshot],
    ) -> Result<Value, String> {
        let aggregate = self.ordinary_matrices(g, candidates, false)?;
        let automatic = self.ordinary_matrices(g, candidates, true).ok();
        let donors = g
            .config
            .controls
            .iter()
            .map(|c| {
                let state = candidates
                    .iter()
                    .find(|s| s.sample_id == c.sample_id)
                    .ok_or("Ordinary donor does not exist")?;
                let sample = self.samples.iter().find(|s| s.id == c.sample_id).unwrap();
                let mut value = serde_json::to_value(
                    state
                        .ordinary_control
                        .as_ref()
                        .ok_or("Ordinary donor ownership is missing")?,
                )
                .map_err(|e| e.to_string())?;
                value["sample_id"] = json!(c.sample_id);
                value["current_model"] = json!(NamedOrdinaryMatrix::from_sample_model(
                    state
                        .model
                        .as_ref()
                        .ok_or("Ordinary donor requires a current matrix")?,
                    sample.base_data()
                )?);
                Ok(value)
            })
            .collect::<Result<Vec<_>, String>>()?;
        Ok(
            json!({"id":g.id,"config":g.config,"saved_baseline":g.saved_baseline,"parameters":g.parameters,"aggregate":aggregate,"automatic_aggregate":automatic,"donors":donors,"published":self.experiment_hierarchy.as_ref().is_some_and(|h|h.nodes.iter().any(|n|n.id==g.config.node_id&&n.scope_enabled))}),
        )
    }
    pub(crate) fn validate_ordinary_registry(
        &self,
        groups: &[OrdinarySpecimen],
        changes: &[CompensationSnapshot],
        hierarchy: Option<&ExperimentHierarchy>,
    ) -> Result<(), String> {
        let states = self.ordinary_candidates(changes);
        let mut ids = HashSet::new();
        let mut members = HashSet::new();
        for g in groups {
            if let Some(saved) = &g.saved_baseline {
                saved.applied_seed.validate()?;
                saved.automatic_seed.validate()?;
                if saved.applied_seed.parameters != g.parameters
                    || saved.automatic_seed.parameters != g.parameters
                {
                    return Err("Saved ordinary seed domain must match specimen parameters".into());
                }
            }
            if g.id.trim().is_empty()
                || !ids.insert(&g.id)
                || self.samples.iter().any(|s| {
                    s.id == g.id
                        || s.gates.iter().any(|x| x.id == g.id)
                        || s.plots.iter().any(|x| x.id == g.id)
                        || s.control_gate_groups.iter().any(|x| x.id == g.id)
                })
                || self.spectral_specimens.iter().any(|s| s.id == g.id)
                || self.spectral_library.iter().any(|s| s.id == g.id)
            {
                return Err("Ordinary specimen IDs must be globally unique".into());
            }
            let h = hierarchy.ok_or("Ordinary specimen requires experiment organization")?;
            if h.nodes.iter().any(|n| n.id == g.id) {
                return Err("Ordinary specimen ID collides with hierarchy".into());
            }
            let node = h
                .nodes
                .iter()
                .find(|n| n.id == g.config.node_id)
                .ok_or("Ordinary specimen node does not exist")?;
            if !matches!(&node.control, Some(ControlBinding::OrdinarySpecimen{specimen_id}) if specimen_id==&g.id)
            {
                return Err("Ordinary specimen binding does not match registry".into());
            }
            let mut roster: HashSet<_> = g
                .config
                .controls
                .iter()
                .map(|c| c.sample_id.as_str())
                .collect();
            if let Some(n) = &g.config.universal_negative {
                if !roster.insert(&n.sample_id) {
                    return Err("Universal negative must be separate from stained donors".into());
                }
            }
            if roster != node.sample_ids.iter().map(String::as_str).collect() {
                return Err("Ordinary specimen node must contain its exact control roster".into());
            }
            for id in &roster {
                if !members.insert(*id) {
                    return Err("Ordinary control belongs to more than one specimen".into());
                }
                let state = states
                    .iter()
                    .find(|s| &s.sample_id == id)
                    .ok_or("Ordinary control sample does not exist")?;
                if state.control
                    || state.source_id.is_some()
                    || state.ordinary_source.is_some()
                    || state.spectral.is_some()
                    || state.reference.is_some()
                    || state.auto.is_some()
                    || state.legacy
                    || state
                        .model
                        .as_ref()
                        .is_some_and(|m| m.method != "compensation")
                {
                    return Err("Ordinary controls require independent ordinary models and no other live setup".into());
                }
            }
            for c in &g.config.controls {
                let state = states.iter().find(|s| s.sample_id == c.sample_id).unwrap();
                let owned = state
                    .ordinary_control
                    .as_ref()
                    .ok_or("Ordinary donor ownership is missing")?;
                if owned.specimen_id != g.id || owned.parameter != c.parameter {
                    return Err("Ordinary donor ownership does not match setup".into());
                }
                let sample = self.samples.iter().find(|s| s.id == c.sample_id).unwrap();
                if g.saved_baseline
                    .as_ref()
                    .is_some_and(|saved| saved.populations_configured)
                    && owned.status == FitStatus::Valid
                {
                    let negative = g
                        .config
                        .universal_negative
                        .as_ref()
                        .map(|n| (n.sample_id.as_str(), Some(n.gate_id.as_str())))
                        .unwrap_or((c.sample_id.as_str(), c.negative_gate_id.as_deref()));
                    if !sample
                        .gates
                        .iter()
                        .any(|gate| gate.id == c.positive_gate_id)
                        || (!(g.config.reset_missing_negative
                            && g.config.universal_negative.is_none())
                            && !self
                                .samples
                                .iter()
                                .find(|s| s.id == negative.0)
                                .is_some_and(|s| {
                                    s.gates
                                        .iter()
                                        .any(|gate| Some(gate.id.as_str()) == negative.1)
                                }))
                    {
                        return Err(crate::ordinary_saved::POPULATIONS_REQUIRED.into());
                    }
                }
                let current = NamedOrdinaryMatrix::from_sample_model(
                    state
                        .model
                        .as_ref()
                        .ok_or("Ordinary donor requires a current matrix")?,
                    sample.base_data(),
                )?;
                if owned.owned_parameters
                    != owned_parameters(&c.parameter, &current.parameters, &g.parameters)?
                {
                    return Err("Ordinary donor owned parameters do not match its domain".into());
                }
                if let Some(auto) = &owned.automatic_model {
                    auto.to_sample_model(sample.base_data())?;
                }
                if g.requires_saved_populations()
                    && (owned.automatic_model.is_none()
                        || owned.status != FitStatus::Valid
                        || owned.error.is_some())
                {
                    return Err(
                        "Saved ordinary donors require valid applied and automatic baselines"
                            .into(),
                    );
                }
            }
            self.ordinary_matrices(g, &states, false)?;
            if g.requires_saved_populations() {
                self.ordinary_matrices(g, &states, true)?;
            }
        }
        if let Some(h) = hierarchy {
            for n in &h.nodes {
                if let Some(ControlBinding::OrdinarySpecimen { specimen_id }) = &n.control {
                    if !groups
                        .iter()
                        .any(|g| &g.id == specimen_id && g.config.node_id == n.id)
                    {
                        return Err("Hierarchy ordinary specimen is not registered".into());
                    }
                }
            }
        }
        for state in &states {
            if let Some(c) = &state.ordinary_control {
                if !groups.iter().any(|g| {
                    g.id == c.specimen_id
                        && g.config
                            .controls
                            .iter()
                            .any(|d| d.sample_id == state.sample_id)
                }) {
                    return Err("Orphan ordinary donor ownership".into());
                }
            }
            if let Some(link) = &state.ordinary_source {
                if !self
                    .samples
                    .iter()
                    .find(|sample| sample.id == state.sample_id)
                    .is_some_and(|sample| sample.allows_ordinary_link())
                {
                    return Err(crate::ordinary_saved::LINK_INELIGIBLE.into());
                }
                let group = groups
                    .iter()
                    .find(|g| g.id == link.specimen_id)
                    .ok_or("Linked ordinary specimen does not exist")?;
                if state.source_id.is_some()
                    || state.control
                    || state.ordinary_control.is_some()
                    || state.spectral.is_some()
                    || state.reference.is_some()
                    || state.auto.is_some()
                {
                    return Err(
                        "Ordinary specimen recipients cannot have another live compensation owner"
                            .into(),
                    );
                }
                if hierarchy.and_then(|h| h.effective_ordinary_specimen(&state.sample_id))
                    != Some(group.id.as_str())
                {
                    return Err("Ordinary specimen is not published for this recipient".into());
                }
                let sample = self
                    .samples
                    .iter()
                    .find(|s| s.id == state.sample_id)
                    .unwrap();
                let aggregate = self.ordinary_matrices(group, &states, false)?;
                let expected = aggregate.to_sample_model(sample.base_data())?;
                if let Some(last_source) = &link.last_source {
                    last_source.validate()?;
                    if group.saved_baseline.is_none() || last_source != &aggregate {
                        return Err(
                            "Saved ordinary recipient source does not match its aggregate".into(),
                        );
                    }
                    NamedOrdinaryMatrix::from_sample_model(
                        state
                            .model
                            .as_ref()
                            .ok_or("Saved ordinary recipient requires an applied matrix")?,
                        sample.base_data(),
                    )?;
                } else if state.model.as_ref() != Some(&expected) {
                    return Err(
                        "Recipient model differs from its ordinary specimen aggregate".into(),
                    );
                }
            }
        }
        Ok(())
    }
    /// Called once before downstream recipes. Installing a fit never triggers itself.
    pub(crate) fn reconcile_ordinary_candidates(
        &self,
        states: &mut [CompensationSnapshot],
        force: &[String],
    ) -> Result<(), String> {
        if self.ordinary_specimens.is_empty() {
            return Ok(());
        }
        for (state, old) in states.iter_mut().zip(&self.samples) {
            if !self.ordinary_replaying
                && state.ordinary_source == old.ordinary_source
                && state.ordinary_source.is_some()
                && state.model != old.compensation_state
            {
                let equivalent = match (&state.model, &old.compensation_state) {
                    (Some(a), Some(b))
                        if a.method == "compensation" && b.method == "compensation" =>
                    {
                        crate::sharing::ordinary_models_equal(a, b)
                    }
                    _ => false,
                };
                if equivalent {
                    state.model = old.compensation_state.clone();
                } else {
                    state.ordinary_source = None;
                }
            }
            if state.source_id.is_some()
                || state.spectral.is_some()
                || state.reference.is_some()
                || state.auto.is_some()
            {
                state.ordinary_source = None;
            }
            if !self.ordinary_replaying
                && state.model != old.compensation_state
                && state.ordinary_control == old.ordinary_control
            {
                crate::auto_compensation_live::mark_manual_change(state, old.base_data())?;
            }
        }
        for g in &self.ordinary_specimens {
            // The negative population is evaluated in its own current coordinates.
            // Capture external model edits before installing any donor fits, so
            // installation cannot recursively trigger the same calculation.
            let negative_changed = !self.ordinary_replaying
                && g.config.universal_negative.as_ref().is_some_and(|n| {
                    states.iter().zip(&self.samples).any(|(state, old)| {
                        state.sample_id == n.sample_id && state.model != old.compensation_state
                    })
                });
            let primary: Vec<_> = g
                .config
                .controls
                .iter()
                .map(|c| c.parameter.clone())
                .collect();
            for control in &g.config.controls {
                let i = states
                    .iter()
                    .position(|s| s.sample_id == control.sample_id)
                    .ok_or("Ordinary donor does not exist")?;
                let sample = &self.samples[i];
                let mut owner = states[i]
                    .ordinary_control
                    .clone()
                    .ok_or("Ordinary donor ownership is missing")?;
                // Compensation history already contains the accepted current and
                // automatic snapshots. Refitting through today's current operator
                // can change membership and destroy the state being restored.
                if !self.ordinary_replaying
                    && !g.requires_saved_populations()
                    && (force.contains(&control.sample_id)
                        || negative_changed
                        || owner.automatic_model.is_none() && owner.error.is_none())
                {
                    let (neg_id, neg_gate) = if let Some(n) = &g.config.universal_negative {
                        (&n.sample_id, Some(n.gate_id.as_str()))
                    } else {
                        (&control.sample_id, control.negative_gate_id.as_deref())
                    };
                    let ni = states
                        .iter()
                        .position(|s| &s.sample_id == neg_id)
                        .ok_or("Ordinary negative sample does not exist")?;
                    let missing_negative = g.config.universal_negative.is_none()
                        && neg_gate.is_none_or(|id| !sample.gates.iter().any(|gate| gate.id == id));
                    let fit = if missing_negative && g.config.reset_missing_negative
                        && sample.gates.iter().any(|gate|gate.id == control.positive_gate_id) {
                        NamedOrdinaryMatrix::identity(primary.clone()).map(|matrix| (matrix, json!({
                            "sample_id":sample.id,"parameter":control.parameter,
                            "negative_sample_id":sample.id,"negative_gate_id":null,
                            "positive_gate_id":control.positive_gate_id,
                            "negative_events":null,"positive_events":null,"pairs":[],
                            "empty_population_policy":g.config.empty_population_policy,
                            "reset_reason":"missing_negative_population",
                            "warnings":["Local negative population is missing; automatic compensation was reset to identity"]
                        })))
                    } else if let Some(neg_gate) = neg_gate { ordinary_specimen::fit_donor(
                        sample,
                        &self.samples[ni],
                        control,
                        neg_gate,
                        &primary,
                        states[i].model.as_ref(),
                        states[ni].model.as_ref(),
                        g.config.empty_population_policy,
                    ) } else { Err("Select a negative population for every control".into()) }
                    .and_then(|(matrix, report)| {
                        Ok((
                            crate::ordinary_domain::expand_for_sample(&matrix, sample)?,
                            report,
                        ))
                    });
                    match fit {
                        Ok((automatic, report)) => {
                            if !owner.manual {
                                states[i].model =
                                    Some(automatic.to_sample_model(sample.base_data())?);
                                states[i].legacy = false;
                            }
                            owner.owned_parameters = owned_parameters(
                                &control.parameter,
                                &automatic.parameters,
                                &g.parameters,
                            )?;
                            owner.automatic_model = Some(automatic);
                            owner.report = report;
                            owner.status = FitStatus::Valid;
                            owner.error = None;
                            if g.config.reset_missing_negative && owner.manual {
                                let current = NamedOrdinaryMatrix::from_sample_model(
                                    states[i]
                                        .model
                                        .as_ref()
                                        .ok_or("Ordinary donor requires a current matrix")?,
                                    sample.base_data(),
                                )?;
                                let automatic = owner.automatic_model.as_ref().unwrap();
                                owner.manual = !current.display_equal(automatic)?;
                                if !owner.manual {
                                    states[i].model =
                                        Some(automatic.to_sample_model(sample.base_data())?);
                                }
                            }
                        }
                        Err(error) => {
                            owner.automatic_model = None;
                            owner.report = Value::Null;
                            owner.status = FitStatus::Invalid;
                            owner.error = Some(error);
                        }
                    }
                }
                states[i].ordinary_control = Some(owner);
            }
            let aggregate = self.ordinary_matrices(g, states, false)?;
            for (state, sample) in states.iter_mut().zip(&self.samples) {
                if state
                    .ordinary_source
                    .as_ref()
                    .is_some_and(|r| r.specimen_id == g.id)
                {
                    let link = state.ordinary_source.as_mut().unwrap();
                    let source_changed = match &link.last_source {
                        Some(previous) => {
                            aggregate.parameters != previous.parameters
                                || !aggregate.operator_equal(previous)?
                        }
                        None => true,
                    };
                    if g.saved_baseline.is_none() || source_changed {
                        state.model = Some(aggregate.to_sample_model(sample.base_data())?);
                        state.legacy = false;
                    }
                    // Native Sync compares the new inverse against the previous
                    // inverse tolerance, but stores the exact new source even
                    // when no recipient publication is required.
                    link.last_source = g.saved_baseline.as_ref().map(|_| aggregate.clone());
                }
            }
        }
        Ok(())
    }
    pub(crate) fn ordinary_base(&self, node_id: &str) -> Result<String, String> {
        let h = self.resolved_experiment_hierarchy();
        if !h
            .nodes
            .iter()
            .any(|n| n.id == node_id && n.kind == HierarchyKind::Specimen)
        {
            return Err("Ordinary setup requires an existing specimen node".into());
        }
        serde_json::to_string(&json!({"node":node_id,"hierarchy":h,"registry":self.ordinary_specimens,"samples":self.samples.iter().map(crate::main_compensation_draft::sample_context).collect::<Vec<_>>(),"next_id":self.next_id,"edit_sequence":self.edit_sequence})).map_err(|e|e.to_string())
    }
    fn prepare_ordinary_setup(
        &self,
        node_id: &str,
        base: &str,
        config: OrdinarySpecimenConfig,
    ) -> Result<(Self, Vec<Value>), String> {
        if self.ordinary_base(node_id)? != base {
            return Err("Ordinary specimen setup changed; reopen the editor".into());
        }
        if config.node_id != node_id || config.controls.is_empty() {
            return Err("Ordinary setup requires matching node and control assignments".into());
        }
        let mut draft = self.clone();
        let mut h = draft.resolved_experiment_hierarchy();
        let node = h.nodes.iter().find(|n| n.id == node_id).unwrap();
        let existing = match &node.control {
            None => None,
            Some(ControlBinding::OrdinarySpecimen { specimen_id }) => Some(specimen_id.clone()),
            _ => return Err("Specimen already has another compensation owner".into()),
        };
        let id = existing.unwrap_or_else(|| draft.id("ordinary-specimen-"));
        let primary: Vec<_> = config
            .controls
            .iter()
            .map(|c| c.parameter.clone())
            .collect();
        let seed = self
            .samples
            .iter()
            .find(|s| s.id == config.controls[0].sample_id)
            .ok_or("Ordinary donor does not exist")?;
        let seed_domain = crate::ordinary_domain::expand_for_sample(
            &NamedOrdinaryMatrix::identity(primary)?,
            seed,
        )?;
        let saved_baseline = self
            .ordinary_specimens
            .iter()
            .find(|g| g.id == id)
            .and_then(|g| g.saved_baseline.clone())
            .map(|mut saved| {
                // Setup-dialog Apply is the native force-reset path. Keep the
                // canonical domain, but retire saved owner coefficients before
                // fitting the explicitly configured populations.
                saved.applied_seed =
                    NamedOrdinaryMatrix::identity(saved.applied_seed.parameters.clone())?;
                saved.automatic_seed =
                    NamedOrdinaryMatrix::identity(saved.automatic_seed.parameters.clone())?;
                saved.populations_configured = true;
                Ok::<_, String>(saved)
            })
            .transpose()?;
        let group = OrdinarySpecimen {
            id: id.clone(),
            parameters: saved_baseline
                .as_ref()
                .map_or(seed_domain.parameters, |saved| {
                    saved.applied_seed.parameters.clone()
                }),
            config,
            saved_baseline,
        };
        let mut roster: Vec<_> = group
            .config
            .controls
            .iter()
            .map(|c| c.sample_id.clone())
            .collect();
        if let Some(n) = &group.config.universal_negative {
            roster.push(n.sample_id.clone());
        }
        if roster.iter().collect::<HashSet<_>>().len() != roster.len() {
            return Err("Each ordinary control sample may have only one assignment".into());
        }
        let mut moves = vec![];
        for sample_id in &roster {
            let old = h
                .specimen_for(sample_id)
                .ok_or("Ordinary donor has no specimen")?;
            if old.id != node_id && old.control.is_some() {
                return Err(
                    "Move or release existing control ownership before assigning this donor".into(),
                );
            }
            if old.id != node_id {
                moves.push(
                    json!({"sample_id":sample_id,"from_node_id":old.id,"to_node_id":node_id}),
                );
            }
        }
        let leftover: Vec<_> = h
            .nodes
            .iter()
            .find(|n| n.id == node_id)
            .unwrap()
            .sample_ids
            .iter()
            .filter(|s| !roster.contains(s))
            .cloned()
            .collect();
        if !leftover.is_empty() {
            let new_id = draft.hierarchy_id(&h);
            let parent = h
                .nodes
                .iter()
                .find(|n| n.id == node_id)
                .unwrap()
                .parent_id
                .clone();
            for sample_id in &leftover {
                moves.push(
                    json!({"sample_id":sample_id,"from_node_id":node_id,"to_node_id":new_id}),
                );
            }
            h.nodes.push(HierarchyNode {
                id: new_id.clone(),
                parent_id: parent,
                name: format!("Detached controls {new_id}"),
                kind: HierarchyKind::Specimen,
                sample_ids: leftover,
                control: None,
                scope_enabled: false,
            });
        }
        for node in &mut h.nodes {
            if node.id == node_id {
                node.sample_ids = roster.clone();
                node.control = Some(ControlBinding::OrdinarySpecimen {
                    specimen_id: id.clone(),
                });
            } else {
                node.sample_ids.retain(|s| !roster.contains(s));
            }
        }
        for s in &mut draft.samples {
            if s.ordinary_control
                .as_ref()
                .is_some_and(|c| c.specimen_id == id)
            {
                s.ordinary_control = None;
            }
        }
        draft.ordinary_specimens.retain(|g| g.id != id);
        draft.ordinary_specimens.push(group.clone());
        draft.experiment_hierarchy = Some(h.clone());
        for c in &group.config.controls {
            let sample = draft
                .samples
                .iter_mut()
                .find(|s| s.id == c.sample_id)
                .ok_or("Ordinary donor does not exist")?;
            if sample.compensation_control
                || sample.compensation_source_id.is_some()
                || sample.ordinary_source.is_some()
                || sample.auto_compensation.is_some()
                || sample.reference_spectra.is_some()
                || sample.spectral_control.is_some()
            {
                return Err(
                    "Release existing compensation ownership before configuring an ordinary donor"
                        .into(),
                );
            }
            if sample.compensation_state.is_none() {
                sample.compensation_state = Some(
                    crate::ordinary_domain::expand_for_sample(
                        &NamedOrdinaryMatrix::identity(group.parameters.clone())?,
                        sample,
                    )?
                    .to_sample_model(sample.base_data())?,
                );
            }
            sample.ordinary_control = Some(OrdinaryControlState {
                specimen_id: id.clone(),
                parameter: c.parameter.clone(),
                owned_parameters: vec![],
                automatic_model: None,
                manual: self
                    .ordinary_specimens
                    .iter()
                    .find(|g| g.id == id)
                    .and_then(|g| {
                        g.config.controls.iter().find(|old| {
                            old.sample_id == c.sample_id
                                && old.parameter == c.parameter
                                && old.statistic == c.statistic
                        })
                    })
                    .and_then(|_| self.samples.iter().find(|s| s.id == c.sample_id))
                    .and_then(|s| s.ordinary_control.as_ref())
                    .is_some_and(|owner| owner.manual),
                status: FitStatus::Invalid,
                error: None,
                report: Value::Null,
            });
        }
        let states = draft.ordinary_candidates(&[]);
        let force: Vec<_> = group
            .config
            .controls
            .iter()
            .map(|c| c.sample_id.clone())
            .collect();
        let states = draft.normalized_hierarchy_states(&h, &states, true);
        let states = draft.reconcile_auto_candidates(states, &force, false)?;
        for state in &states {
            if let Some(owner) = state
                .ordinary_control
                .as_ref()
                .filter(|c| c.specimen_id == id)
            {
                if let Some(error) = &owner.error {
                    return Err(error.clone());
                }
            }
        }
        let states = draft.normalized_hierarchy_states(&h, &states, true);
        draft.apply_compensation_transaction(
            &states,
            false,
            &draft.spectral_specimens.clone(),
            &draft.spectral_library.clone(),
            Some(&h),
            &draft.ordinary_specimens.clone(),
            None,
        )?;
        Ok((draft, moves))
    }
    pub(crate) fn dispatch_ordinary_specimen(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Node {
            node_id: String,
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Setup {
            node_id: String,
            base: String,
            config: OrdinarySpecimenConfig,
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Action {
            specimen_id: String,
            #[serde(default)]
            sample_id: Option<String>,
            #[serde(default)]
            enabled: Option<bool>,
            #[serde(default)]
            target_ids: Vec<String>,
        }
        if command == "open_ordinary_specimen" {
            let request: Node = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            let base = self.ordinary_base(&request.node_id)?;
            let group = self
                .ordinary_specimens
                .iter()
                .find(|g| g.config.node_id == request.node_id);
            return Ok(
                json!({"base":base,"config":group.map(|g|&g.config),"state":group.map(|g|self.ordinary_specimen_view(g,&self.ordinary_candidates(&[]))).transpose()?}),
            );
        }
        if matches!(
            command,
            "preview_ordinary_specimen" | "configure_ordinary_specimen"
        ) {
            let request: Setup = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            let (draft, moves) =
                self.prepare_ordinary_setup(&request.node_id, &request.base, request.config)?;
            let group = draft
                .ordinary_specimens
                .iter()
                .find(|g| g.config.node_id == request.node_id)
                .unwrap();
            if command == "preview_ordinary_specimen" {
                return Ok(
                    json!({"state":draft.ordinary_specimen_view(group,&draft.ordinary_candidates(&[]))?,"moves":moves}),
                );
            }
            let states = draft.ordinary_candidates(&[]);
            self.apply_compensation_transaction(
                &states,
                true,
                &draft.spectral_specimens,
                &draft.spectral_library,
                draft.experiment_hierarchy.as_ref(),
                &draft.ordinary_specimens,
                None,
            )?;
            self.next_id = draft.next_id;
            return self.view();
        }
        let request: Action = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let mut draft = self.clone();
        let g = draft
            .ordinary_specimens
            .iter()
            .find(|g| g.id == request.specimen_id)
            .ok_or("Ordinary specimen does not exist")?
            .clone();
        let mut states = draft.ordinary_candidates(&[]);
        let mut h = draft
            .experiment_hierarchy
            .clone()
            .ok_or("Ordinary specimen requires organization")?;
        let mut force = vec![];
        match command {
            "refresh_ordinary_specimen" => {
                if g.requires_saved_populations() {
                    return Err(crate::ordinary_saved::POPULATIONS_REQUIRED.into());
                }
                force = g
                    .config
                    .controls
                    .iter()
                    .map(|c| c.sample_id.clone())
                    .collect();
            }
            "resume_ordinary_control" => {
                if g.requires_saved_populations() {
                    return Err(crate::ordinary_saved::POPULATIONS_REQUIRED.into());
                }
                let id = request.sample_id.ok_or("Select an ordinary donor")?;
                if !g.config.controls.iter().any(|c| c.sample_id == id) {
                    return Err("Sample is not a donor in this specimen".into());
                }
                states
                    .iter_mut()
                    .find(|s| s.sample_id == id)
                    .unwrap()
                    .ordinary_control
                    .as_mut()
                    .unwrap()
                    .manual = false;
                force.push(id);
            }
            "clear_ordinary_specimen" => {
                draft.ordinary_specimens.retain(|v| v.id != g.id);
                let n = h
                    .nodes
                    .iter_mut()
                    .find(|n| n.id == g.config.node_id)
                    .unwrap();
                n.control = None;
                n.scope_enabled = false;
                for s in &mut states {
                    if s.ordinary_control
                        .as_ref()
                        .is_some_and(|c| c.specimen_id == g.id)
                    {
                        s.ordinary_control = None;
                    }
                    if s.ordinary_source
                        .as_ref()
                        .is_some_and(|c| c.specimen_id == g.id)
                    {
                        s.ordinary_source = None;
                    }
                }
            }
            "publish_ordinary_specimen" => {
                let enabled = request
                    .enabled
                    .ok_or("Specify ordinary publication state")?;
                let parent = h
                    .nodes
                    .iter()
                    .find(|n| n.id == g.config.node_id)
                    .unwrap()
                    .parent_id
                    .clone();
                if enabled {
                    for n in &mut h.nodes {
                        if n.parent_id == parent && n.id != g.config.node_id {
                            n.scope_enabled = false;
                        }
                    }
                }
                h.nodes
                    .iter_mut()
                    .find(|n| n.id == g.config.node_id)
                    .unwrap()
                    .scope_enabled = enabled;
                for s in &mut states {
                    if !enabled
                        && s.ordinary_source
                            .as_ref()
                            .is_some_and(|c| c.specimen_id == g.id)
                    {
                        s.ordinary_source = None;
                    } else if enabled
                        && h.effective_ordinary_specimen(&s.sample_id) == Some(g.id.as_str())
                        && self
                            .samples
                            .iter()
                            .find(|sample| sample.id == s.sample_id)
                            .is_some_and(|sample| sample.allows_ordinary_link())
                    {
                        self.validate_ordinary_recipient(s)?;
                        s.source_id = None;
                        s.ordinary_source = Some(OrdinarySpecimenReference {
                            specimen_id: g.id.clone(),
                            last_source: None,
                        });
                    }
                }
            }
            "link_ordinary_specimen" => {
                let mut seen = HashSet::new();
                for id in request.target_ids {
                    if !seen.insert(id.clone())
                        || h.effective_ordinary_specimen(&id) != Some(g.id.as_str())
                    {
                        return Err(
                            "Target is not eligible for this published ordinary specimen".into(),
                        );
                    }
                    let s = states
                        .iter_mut()
                        .find(|s| s.sample_id == id)
                        .ok_or("Recipient does not exist")?;
                    self.validate_ordinary_recipient(s)?;
                    s.source_id = None;
                    s.ordinary_source = Some(OrdinarySpecimenReference {
                        specimen_id: g.id.clone(),
                        last_source: None,
                    });
                }
            }
            _ => return Err("Unknown ordinary specimen command".into()),
        }
        draft.experiment_hierarchy = Some(h.clone());
        let states = draft.normalized_hierarchy_states(&h, &states, true);
        let states = draft.reconcile_auto_candidates(states, &force, false)?;
        if command == "resume_ordinary_control"
            && states.iter().any(|s| {
                force.contains(&s.sample_id)
                    && s.ordinary_control
                        .as_ref()
                        .is_some_and(|c| c.status == FitStatus::Invalid)
            })
        {
            return Err("Cannot return to automatic while control populations are invalid".into());
        }
        let states = draft.normalized_hierarchy_states(&h, &states, true);
        self.apply_compensation_transaction(
            &states,
            true,
            &draft.spectral_specimens,
            &draft.spectral_library,
            Some(&h),
            &draft.ordinary_specimens,
            None,
        )?;
        self.view()
    }

    pub(crate) fn validate_ordinary_recipient(&self, state: &CompensationSnapshot) -> Result<(), String> {
        if !self
            .samples
            .iter()
            .find(|sample| sample.id == state.sample_id)
            .is_some_and(|sample| sample.allows_ordinary_link())
        {
            return Err(crate::ordinary_saved::LINK_INELIGIBLE.into());
        }
        if state.control
            || state.ordinary_control.is_some()
            || state.spectral.is_some()
            || state.reference.is_some()
            || state.auto.is_some()
        {
            return Err("Release the recipient's existing compensation ownership before linking to an ordinary specimen".into());
        }
        Ok(())
    }
}
