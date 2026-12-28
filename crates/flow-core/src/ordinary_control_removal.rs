//! Direct stained-donor removal, distinct from replacing a control setup.
use crate::{
    auto_compensation_live::mark_manual_change,
    experiment_hierarchy::{HierarchyKind, HierarchyNode},
    matrix_cell::{resolve_sequence, Scope},
    ordinary_control_ownership::NamedOrdinaryMatrix,
    session::Session,
};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    specimen_id: String,
    sample_id: String,
    base: String,
}

impl Session {
    pub(crate) fn ordinary_control_removal(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        let request: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let group = self.aggregate_owner(&request.specimen_id)?;
        if self.ordinary_base(&group.config.node_id)? != request.base {
            return Err("Ordinary specimen setup changed; reopen the editor".into());
        }
        let removed = group
            .config
            .controls
            .iter()
            .find(|c| c.sample_id == request.sample_id)
            .ok_or("Select a stained donor in this ordinary specimen")?;
        let mut draft = self.clone();
        let mut states = draft.ordinary_candidates(&[]);
        let mut failures = Vec::new();
        let mut attempted = 0;
        let mut applied = 0;
        // Source order is automatic then current, each donor in its saved roster.
        // Each direction keeps valid partial H/A/bare results before the next.
        for automatic in [true, false] {
            for remaining in group
                .config
                .controls
                .iter()
                .filter(|c| c.sample_id != removed.sample_id)
            {
                let sample = draft
                    .samples
                    .iter()
                    .find(|s| s.id == remaining.sample_id)
                    .ok_or("Ordinary donor does not exist")?;
                let state = states
                    .iter_mut()
                    .find(|s| s.sample_id == remaining.sample_id)
                    .unwrap();
                let owner = state
                    .ordinary_control
                    .as_mut()
                    .ok_or("Ordinary donor ownership is missing")?;
                let mut model = if automatic {
                    let Some(model) = owner.automatic_model.as_ref() else {
                        continue;
                    };
                    model.to_sample_model(sample.base_data())?
                } else {
                    state
                        .model
                        .clone()
                        .ok_or("Ordinary donor requires a current matrix")?
                };
                for (source, target) in [
                    (&removed.parameter, &remaining.parameter),
                    (&remaining.parameter, &removed.parameter),
                ] {
                    let index = |name: &str| {
                        sample
                            .base_data()
                            .channels
                            .iter()
                            .position(|c| c.name == name)
                    };
                    let (Some(source), Some(target)) = (index(source), index(target)) else {
                        continue;
                    };
                    if !model.channels.contains(&source) || !model.channels.contains(&target) {
                        continue;
                    }
                    let result = resolve_sequence(
                        &model,
                        sample.base_data(),
                        source,
                        target,
                        0.,
                        Scope::Detector,
                    )?;
                    attempted += result.attempted;
                    applied += result.applied;
                    failures.extend(result.failures.into_iter().map(|f| json!({
                        "sample_id":sample.id,"baseline":if automatic {"automatic"} else {"current"},
                        "source":sample.base_data().channels[f.source].name,"target":sample.base_data().channels[f.target].name,
                        "percent":f.percent,"reason":f.reason
                    })));
                    model = result.model;
                }
                if automatic {
                    owner.automatic_model = Some(NamedOrdinaryMatrix::from_sample_model(
                        &model,
                        sample.base_data(),
                    )?);
                    // The cleanup is not a population fit. Do not display old fitted
                    // coefficients as evidence for the cleaned automatic model.
                    owner.report = Value::Null;
                } else {
                    state.model = Some(model);
                }
            }
        }
        for remaining in group
            .config
            .controls
            .iter()
            .filter(|c| c.sample_id != removed.sample_id)
        {
            let sample = draft
                .samples
                .iter()
                .find(|s| s.id == remaining.sample_id)
                .unwrap();
            let state = states
                .iter_mut()
                .find(|s| s.sample_id == remaining.sample_id)
                .unwrap();
            mark_manual_change(state, sample.base_data())?;
            let owner = state.ordinary_control.as_ref().unwrap();
            if !owner.manual {
                state.model = Some(
                    owner
                        .automatic_model
                        .as_ref()
                        .unwrap()
                        .to_sample_model(sample.base_data())?,
                );
            }
        }
        let state = states
            .iter_mut()
            .find(|s| s.sample_id == removed.sample_id)
            .unwrap();
        let removed_owned = state
            .ordinary_control
            .as_ref()
            .ok_or("Ordinary donor ownership is missing")?
            .owned_parameters
            .clone();
        state.ordinary_control = None;
        state.ordinary_source = None;
        let mut hierarchy = draft
            .experiment_hierarchy
            .clone()
            .ok_or("Ordinary specimen requires organization")?;
        let detached = draft.hierarchy_id(&hierarchy);
        let node = hierarchy
            .nodes
            .iter_mut()
            .find(|n| n.id == group.config.node_id)
            .unwrap();
        node.sample_ids.retain(|id| id != &removed.sample_id);
        let parent_id = node.parent_id.clone();
        hierarchy.nodes.push(HierarchyNode {
            id: detached.clone(),
            parent_id,
            name: format!("Detached controls {detached}"),
            kind: HierarchyKind::Specimen,
            sample_ids: vec![removed.sample_id.clone()],
            control: None,
            scope_enabled: false,
        });
        let remaining = draft
            .ordinary_specimens
            .iter_mut()
            .find(|g| g.id == group.id)
            .unwrap();
        remaining
            .config
            .controls
            .retain(|c| c.sample_id != removed.sample_id);
        if let Some(saved) = &mut remaining.saved_baseline {
            // The native removal resets the owner's former source columns,
            // rather than revealing their original saved values again.
            let identity = NamedOrdinaryMatrix::identity(remaining.parameters.clone())?;
            saved.applied_seed = crate::ordinary_control_ownership::merge_owned(
                &saved.applied_seed,
                &identity,
                &removed_owned,
            )?;
            saved.automatic_seed = crate::ordinary_control_ownership::merge_owned(
                &saved.automatic_seed,
                &identity,
                &removed_owned,
            )?;
        }
        // Retain the canonical domain and publication even for the last donor.
        // Assembly supplies identity for newly unowned columns, without refitting.
        draft.experiment_hierarchy = Some(hierarchy.clone());
        let states = draft.normalized_hierarchy_states(&hierarchy, &states, true);
        let states = draft.reconcile_auto_candidates(states, &[], false)?;
        let states = draft.normalized_hierarchy_states(&hierarchy, &states, true);
        let affected: Vec<_> = states
            .iter()
            .zip(&self.samples)
            .filter(|(state, old)| state.model != old.compensation_state)
            .map(|(state, _)| state.sample_id.clone())
            .collect();
        draft.apply_compensation_transaction(
            &states,
            false,
            &draft.spectral_specimens.clone(),
            &draft.spectral_library.clone(),
            Some(&hierarchy),
            &draft.ordinary_specimens.clone(),
            None,
        )?;
        let group = draft.aggregate_owner(&request.specimen_id)?;
        let preview = json!({"state":draft.ordinary_specimen_view(&group,&draft.ordinary_candidates(&[]))?,
            "removed_sample_id":request.sample_id,"detached_node_id":detached,
            "attempted":attempted,"applied":applied,"failures":failures,"affected_sample_ids":affected});
        if command == "preview_ordinary_control_removal" {
            return Ok(preview);
        }
        let states = draft.ordinary_candidates(&[]);
        self.apply_compensation_transaction(
            &states,
            true,
            &draft.spectral_specimens,
            &draft.spectral_library,
            Some(&hierarchy),
            &draft.ordinary_specimens,
            None,
        )?;
        self.next_id = draft.next_id;
        self.view()
    }
}
