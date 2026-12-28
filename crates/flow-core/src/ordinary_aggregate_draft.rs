//! Registry-owned aggregate editing. No sample stands in for the aggregate.
use crate::{
    auto_compensation_live::{mark_manual_change, FitStatus},
    compensation_session::CompensationSnapshot,
    ordinary_control_ownership::{project_owned, NamedOrdinaryMatrix},
    ordinary_specimen::OrdinarySpecimen,
    session::Session,
};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    model: NamedOrdinaryMatrix,
    link: bool,
    auto_calculate: bool,
    #[serde(default)]
    restore: bool,
    #[serde(default)]
    numeric: Option<crate::ordinary_aggregate_numeric::Plan>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Opening {
    specimen_id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    specimen_id: String,
    base: String,
    #[serde(default)]
    preview_steps: Vec<Change>,
    change: Change,
}
impl Session {
    pub(crate) fn aggregate_owner(&self, id: &str) -> Result<OrdinarySpecimen, String> {
        self.ordinary_specimens
            .iter()
            .find(|g| g.id == id)
            .cloned()
            .ok_or_else(|| "Ordinary specimen does not exist".into())
    }
    fn aggregate_publication(&self, group: &OrdinarySpecimen) -> Result<(bool, bool), String> {
        let h = self
            .experiment_hierarchy
            .as_ref()
            .ok_or("Ordinary specimen requires organization")?;
        let node = h
            .nodes
            .iter()
            .find(|n| n.id == group.config.node_id)
            .ok_or("Ordinary specimen node does not exist")?;
        let mut parent = node.parent_id.as_deref();
        let mut ancestor = false;
        while let Some(id) = parent {
            parent = h
                .nodes
                .iter()
                .find(|n| n.id == id)
                .ok_or("Compensation scope parent does not exist")?
                .parent_id
                .as_deref();
            if h.nodes
                .iter()
                .any(|n| n.scope_enabled && n.parent_id.as_deref() == parent)
            {
                ancestor = true;
                break;
            }
        }
        Ok((node.scope_enabled, node.scope_enabled || !ancestor))
    }
    fn aggregate_opening(&self, group: &OrdinarySpecimen) -> Result<Value, String> {
        let states = self.ordinary_candidates(&[]);
        let (published, can_enable) = self.aggregate_publication(group)?;
        let automatic = self.ordinary_matrices(group, &states, true).ok();
        let layout = self.aggregate_detector_layout(group);
        let all_auto = group.config.controls.iter().all(|c| {
            states
                .iter()
                .find(|s| s.sample_id == c.sample_id)
                .and_then(|s| s.ordinary_control.as_ref())
                .is_some_and(|c| !c.manual)
        });
        Ok(
            json!({"specimen_id":group.id,"base":self.ordinary_base(&group.config.node_id)?,
            "model":self.ordinary_matrices(group,&states,false)?,"automatic_model":automatic,
            "auto_calculate":all_auto,"link":published,"can_enable":can_enable,
            "detector_layout":layout.as_ref().ok(),"detector_layout_error":layout.as_ref().err(),
            "editable_parameters":group.config.controls.iter().map(|c|&c.parameter).collect::<Vec<_>>() }),
        )
    }
    fn validate_aggregate_edit(
        &self,
        group: &OrdinarySpecimen,
        change: &Change,
        restoring: bool,
        numeric_verified: bool,
    ) -> Result<(), String> {
        change.model.validate()?;
        if change.model.parameters != group.parameters {
            return Err("Aggregate editor must retain the specimen parameter order".into());
        }
        let states = self.ordinary_candidates(&[]);
        let current = self.ordinary_matrices(group, &states, false)?;
        // Native parameter grids only expose assigned sources/receivers; diagonal
        // and unrelated parameters cannot be changed through a bulk payload.
        let editable: Vec<_> = group.config.controls.iter().map(|c| &c.parameter).collect();
        for (r, receiver) in group.parameters.iter().enumerate() {
            for (c, source) in group.parameters.iter().enumerate() {
                if (r == c || !editable.contains(&receiver) || !editable.contains(&source))
                    && change.model.matrix[r][c] != current.matrix[r][c]
                {
                    // Automatic return can legitimately restore all owned H/A
                    // columns; its entire matrix is checked against the baseline.
                    if !change.auto_calculate && !restoring && !numeric_verified {
                        return Err(
                            "Aggregate edit changes a protected source, receiver or diagonal"
                                .into(),
                        );
                    }
                }
            }
        }
        if change.auto_calculate {
            if group.requires_saved_populations() {
                return Err(crate::ordinary_saved::POPULATIONS_REQUIRED.into());
            }
            let automatic = self
                .ordinary_matrices(group, &states, true)
                .map_err(|_| "Automatic aggregate baseline is unavailable")?;
            if !change.model.display_equal(&automatic)? {
                return Err("Auto Calculate draft must use its automatic baseline".into());
            }
        }
        if change.link && !self.aggregate_publication(group)?.1 {
            return Err("An ancestor scope already publishes compensation".into());
        }
        Ok(())
    }
    fn stage_aggregate_change(
        &mut self,
        opening: &Session,
        group: &OrdinarySpecimen,
        change: &Change,
        final_apply: bool,
        had_preview: bool,
    ) -> Result<(), String> {
        if change.restore {
            let saved = opening.aggregate_opening(group)?;
            if serde_json::to_value(&change.model).map_err(|e| e.to_string())? != saved["model"]
                || json!(change.link) != saved["link"]
                || json!(change.auto_calculate) != saved["auto_calculate"]
            {
                return Err("Restore must use the opening aggregate and modes".into());
            }
        }
        let numeric_verified = if let Some(plan) = &change.numeric {
            let resolved = opening.resolve_aggregate_numeric(group, plan)?;
            if resolved.model != change.model {
                return Err("Aggregate matrix differs from its numeric edit recipe".into());
            }
            true
        } else {
            false
        };
        self.validate_aggregate_edit(group, change, change.restore, numeric_verified)?;
        let (published, _) = self.aggregate_publication(group)?;
        // Revocation happens before the numerical edit. Existing receivers
        // retain the operator from that precise point in the preview sequence.
        if published && !change.link {
            self.dispatch_ordinary_specimen(
                "publish_ordinary_specimen",
                json!({"specimen_id":group.id,"enabled":false}),
            )?;
        }
        let mut states = self.ordinary_candidates(&[]);
        let current = self.ordinary_matrices(group, &states, false)?;
        let automatic = self.ordinary_matrices(group, &states, true).ok();
        if !change.model.operator_equal(&current)? || final_apply && had_preview {
            let use_auto = change.auto_calculate
                || automatic
                    .as_ref()
                    .is_some_and(|a| change.model.display_equal(a).unwrap_or(false));
            for control in &group.config.controls {
                let state = states
                    .iter_mut()
                    .find(|s| s.sample_id == control.sample_id)
                    .ok_or("Ordinary donor does not exist")?;
                let sample = self
                    .samples
                    .iter()
                    .find(|s| s.id == control.sample_id)
                    .unwrap();
                let owner = state
                    .ordinary_control
                    .as_mut()
                    .ok_or("Ordinary donor ownership is missing")?;
                let accepted = NamedOrdinaryMatrix::from_sample_model(
                    state
                        .model
                        .as_ref()
                        .ok_or("Ordinary donor requires a current matrix")?,
                    sample.base_data(),
                )?;
                if use_auto {
                    let baseline = owner
                        .automatic_model
                        .as_ref()
                        .filter(|_| owner.status == FitStatus::Valid)
                        .ok_or("Automatic aggregate baseline is unavailable")?;
                    state.model = Some(baseline.to_sample_model(sample.base_data())?);
                    owner.manual = false;
                } else {
                    let candidate = project_owned(
                        &accepted.parameters,
                        &change.model,
                        &owner.owned_parameters,
                    )?;
                    if !candidate.operator_equal(&accepted)? {
                        let baseline = automatic
                            .as_ref()
                            .map(|a| {
                                project_owned(&accepted.parameters, a, &owner.owned_parameters)
                            })
                            .transpose()?;
                        let candidate = match baseline {
                            Some(auto) if candidate.display_equal(&auto)? => auto,
                            _ => candidate,
                        };
                        state.model = Some(candidate.to_sample_model(sample.base_data())?);
                    }
                }
                mark_manual_change(state, sample.base_data())?;
            }
            // A matrix install does not recursively refit the donor populations.
            let changes = self.reconcile_auto_candidates(states, &[], false)?;
            self.apply_compensation_snapshots(&changes, false)?;
        }
        if final_apply && change.link && !self.aggregate_publication(group)?.0 {
            self.dispatch_ordinary_specimen(
                "publish_ordinary_specimen",
                json!({"specimen_id":group.id,"enabled":true}),
            )?;
        }
        Ok(())
    }
    pub(crate) fn ordinary_aggregate_draft(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        if command == "open_ordinary_aggregate_draft" {
            let r: Opening = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            return self.aggregate_opening(&self.aggregate_owner(&r.specimen_id)?);
        }
        let r: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let group = self.aggregate_owner(&r.specimen_id)?;
        if self.ordinary_base(&group.config.node_id)? != r.base {
            return Err("Ordinary aggregate draft is stale; reopen the editor".into());
        }
        if r.preview_steps.len() > 1024 {
            return Err("Too many aggregate preview steps".into());
        }
        let apply = command == "apply_ordinary_aggregate_draft";
        let mut staged = self.clone();
        for step in &r.preview_steps {
            staged.stage_aggregate_change(self, &group, step, false, false)?;
            staged.reset_specimen_projection_history(self);
        }
        staged.stage_aggregate_change(
            self,
            &group,
            &r.change,
            apply,
            !r.preview_steps.is_empty(),
        )?;
        staged.reset_specimen_projection_history(self);
        let changes: Vec<_> = self
            .samples
            .iter()
            .zip(&staged.samples)
            .filter_map(|(old, new)| {
                let after = CompensationSnapshot::from_sample(new);
                (after != CompensationSnapshot::from_sample(old)).then_some(after)
            })
            .collect();
        if !apply {
            return Ok(
                json!({"workspace":staged.view()?,"state":staged.aggregate_opening(&group)?,
                "affected_sample_ids":changes.iter().map(|s|&s.sample_id).collect::<Vec<_>>()}),
            );
        }
        let mut committed = self.clone();
        committed.apply_compensation_transaction(
            &changes,
            true,
            &staged.spectral_specimens,
            &staged.spectral_library,
            staged.experiment_hierarchy.as_ref(),
            &staged.ordinary_specimens,
            None,
        )?;
        let view = committed.view()?;
        *self = committed;
        Ok(view)
    }
}
