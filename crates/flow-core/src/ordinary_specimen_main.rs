//! A control specimen publishes a scope; a sample subscribes to a source.
//! Replay validated preview operations on a disposable session so final Apply
//! retains source operation order without trusting a client-supplied graph.
use crate::{
    compensation::CompensationState,
    compensation_session::CompensationSnapshot,
    experiment_hierarchy::{ControlBinding, HierarchyNode},
    main_compensation_draft::{sample_context, Change},
    session::Session,
};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Opening {
    sample_id: String,
    specimen_node_id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ModeOpening {
    sample_id: String,
    specimen_node_id: String,
    base: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Resolve {
    sample_id: String,
    specimen_node_id: String,
    base: String,
    model: CompensationState,
    link: Option<bool>,
    auto_calculate: Option<bool>,
    action: Action,
}
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    Edit,
    Link,
    Automatic,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    sample_id: String,
    specimen_node_id: String,
    base: String,
    #[serde(default)]
    preview_steps: Vec<Change>,
    change: Change,
}

impl Session {
    fn ordinary_main_owner(&self, sample_id: &str, node_id: &str) -> Result<HierarchyNode, String> {
        let h = self.resolved_experiment_hierarchy();
        h.validate(
            &self
                .samples
                .iter()
                .map(|s| s.id.clone())
                .collect::<Vec<_>>(),
        )?;
        let node = h
            .nodes
            .iter()
            .find(|n| n.id == node_id)
            .ok_or("Ordinary compensation specimen does not exist")?;
        if !matches!(&node.control, Some(ControlBinding::Ordinary { source_id }) if source_id == sample_id)
            || node.sample_ids != [sample_id]
        {
            return Err("Ordinary specimen owner does not match its registered source".into());
        }
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == sample_id)
            .ok_or("Ordinary compensation source does not exist")?;
        if !sample.compensation_control
            || sample.spectral_control.is_some()
            || sample.reference_spectra.is_some()
            || !sample.declared_spectral_channels.is_empty()
            || sample
                .compensation_state
                .as_ref()
                .is_none_or(|m| m.method != "compensation")
            || CompensationSnapshot::from_sample(sample).legacy
        {
            return Err(
                "Ordinary specimen editor requires a reproducible ordinary control model".into(),
            );
        }
        Ok(node.clone())
    }

    fn ordinary_specimen_base(&self, sample_id: &str, node_id: &str) -> Result<String, String> {
        self.ordinary_main_owner(sample_id, node_id)?;
        // Include the actual background selection and complete editable workspace,
        // even though numeric helpers temporarily address the aggregate source.
        Ok(json!({"specimen_node_id":node_id,"sample_id":sample_id,
            "workspace":self.main_compensation_owner_base(sample_id)?})
        .to_string())
    }
    fn validate_ordinary_specimen_base(
        &self,
        sample_id: &str,
        node_id: &str,
        base: &str,
    ) -> Result<(), String> {
        if self.ordinary_specimen_base(sample_id, node_id)? != base {
            return Err("Main compensation draft is stale; reopen the editor".into());
        }
        Ok(())
    }
    fn ordinary_publication_mode(&self, sample_id: &str, node_id: &str) -> Result<Value, String> {
        let node = self.ordinary_main_owner(sample_id, node_id)?;
        let h = self.resolved_experiment_hierarchy();
        // Eligibility begins ABOVE this parent group. Same-parent competitors
        // can be replaced; a child cannot enable over an active ancestor here.
        let mut parent = node.parent_id.as_deref();
        let mut ancestor_enabled = false;
        while let Some(group) = parent {
            parent = h
                .nodes
                .iter()
                .find(|n| n.id == group)
                .ok_or("Compensation scope parent does not exist")?
                .parent_id
                .as_deref();
            if h.nodes
                .iter()
                .any(|n| n.scope_enabled && n.parent_id.as_deref() == parent)
            {
                ancestor_enabled = true;
                break;
            }
        }
        let can_enable = node.scope_enabled || !ancestor_enabled;
        let scope_name = node
            .parent_id
            .as_deref()
            .and_then(|id| h.nodes.iter().find(|n| n.id == id))
            .map_or(h.name.as_str(), |n| n.name.as_str());
        Ok(json!({"checked":node.scope_enabled,"can_enable":can_enable,
            "reason":(!can_enable).then_some("An ancestor scope already publishes compensation"),
            "source_id":sample_id,"source_name":scope_name,"model":null,
            "scope_kind":if node.parent_id.is_some(){"group"}else{"experiment"}}))
    }
    fn check_ordinary_publication(
        &self,
        sample_id: &str,
        node_id: &str,
        link: Option<bool>,
    ) -> Result<bool, String> {
        let link = link.ok_or("Ordinary specimen requires an explicit publication choice")?;
        let mode = self.ordinary_publication_mode(sample_id, node_id)?;
        if link && mode["can_enable"] != true {
            return Err("An ancestor scope already publishes compensation".into());
        }
        Ok(link)
    }

    pub(crate) fn ordinary_specimen_main_modes(
        &self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        if command == "main_compensation_modes" {
            let r: ModeOpening = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            self.validate_ordinary_specimen_base(&r.sample_id, &r.specimen_node_id, &r.base)?;
            let mut numeric = self.clone();
            numeric.active_id = Some(r.sample_id.clone());
            let mut result = numeric.main_compensation_modes(
                command,
                json!({"sample_id":r.sample_id,
                "base":numeric.main_compensation_base(&r.sample_id)?}),
            )?;
            result["link"] = self.ordinary_publication_mode(&r.sample_id, &r.specimen_node_id)?;
            return Ok(result);
        }
        let r: Resolve = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        self.validate_ordinary_specimen_base(&r.sample_id, &r.specimen_node_id, &r.base)?;
        let link = self.check_ordinary_publication(&r.sample_id, &r.specimen_node_id, r.link)?;
        let mut numeric = self.clone();
        numeric.active_id = Some(r.sample_id.clone());
        // A specimen checkbox has no upstream cached model and numerical edits
        // do not uncheck publication. Automatic intent retains its own resolver.
        let action = if matches!(r.action, Action::Automatic) {
            "automatic"
        } else {
            "edit"
        };
        let mut result = numeric.main_compensation_modes(
            "resolve_main_compensation_mode",
            json!({
            "sample_id":r.sample_id,"base":numeric.main_compensation_base(&r.sample_id)?,
            "model":r.model,"link":null,"auto_calculate":r.auto_calculate,"action":action}),
        )?;
        result["link"] = json!(link);
        Ok(result)
    }

    // This helper runs exclusively on a disposable projection. Source order is
    // revoke -> numeric/control helper -> (final-only) activation.
    fn stage_ordinary_specimen_change(
        &mut self,
        opening: &Session,
        sample_id: &str,
        node_id: &str,
        change: Change,
        final_apply: bool,
        had_preview: bool,
    ) -> Result<(), String> {
        let current = self.ordinary_main_owner(sample_id, node_id)?;
        let (model, link, automatic) = match change {
            Change::Ordinary {
                model,
                link,
                auto_calculate,
                ..
            } => (model, link, auto_calculate),
            Change::Model { model } => (model, Some(current.scope_enabled), None),
            Change::Restore {} => {
                let original = opening.ordinary_main_owner(sample_id, node_id)?;
                let sample = opening.samples.iter().find(|s| s.id == sample_id).unwrap();
                let automatic = sample
                    .auto_compensation
                    .as_ref()
                    .map(|p| p.manual_parameters.is_empty());
                (
                    sample.compensation_state.clone().unwrap(),
                    Some(original.scope_enabled),
                    automatic,
                )
            }
            _ => {
                return Err(
                    "Ordinary specimen drafts cannot contain spectral or residual edits".into(),
                )
            }
        };
        let link = self.check_ordinary_publication(sample_id, node_id, link)?;
        if !link && current.scope_enabled {
            self.dispatch_experiment_hierarchy(
                "set_compensation_scope",
                json!({"source_id":sample_id,"enabled":false}),
            )?;
        }
        let active = self.active_id.clone();
        self.active_id = Some(sample_id.into());
        self.stage_main_compensation_modes(
            model,
            None,
            automatic,
            final_apply && had_preview,
            final_apply,
        )?;
        self.active_id = active;
        if final_apply && link && !self.ordinary_main_owner(sample_id, node_id)?.scope_enabled {
            self.dispatch_experiment_hierarchy(
                "set_compensation_scope",
                json!({"source_id":sample_id,"enabled":true}),
            )?;
        }
        Ok(())
    }

    pub(crate) fn reset_specimen_projection_history(&mut self, opening: &Session) {
        self.compensation_history = opening.compensation_history.clone();
        self.compensation_future = opening.compensation_future.clone();
        self.edit_history = opening.edit_history.clone();
        self.edit_future = opening.edit_future.clone();
        self.edit_window_history = opening.edit_window_history.clone();
        self.edit_window_future = opening.edit_window_future.clone();
        self.edit_sequence = opening.edit_sequence;
    }

    pub(crate) fn ordinary_specimen_main(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        if command == "open_main_compensation_draft" {
            let r: Opening = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            let base = self.ordinary_specimen_base(&r.sample_id, &r.specimen_node_id)?;
            return Ok(
                json!({"sample_id":r.sample_id,"specimen_node_id":r.specimen_node_id,"base":base}),
            );
        }
        let r: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        self.validate_ordinary_specimen_base(&r.sample_id, &r.specimen_node_id, &r.base)?;
        let apply = command == "apply_main_compensation_draft";
        let mut staged = self.clone();
        let had_preview = !r.preview_steps.is_empty();
        for step in r.preview_steps {
            // A trace is a sequence of requested operations, not evidence of a
            // state. Recompute every transition, including invalid-step rejection.
            staged.stage_ordinary_specimen_change(
                self,
                &r.sample_id,
                &r.specimen_node_id,
                step,
                false,
                false,
            )?;
            staged.reset_specimen_projection_history(self);
        }
        staged.stage_ordinary_specimen_change(
            self,
            &r.sample_id,
            &r.specimen_node_id,
            r.change,
            apply,
            had_preview,
        )?;
        if !apply {
            staged.reset_specimen_projection_history(self);
            let affected: Vec<_> = self
                .samples
                .iter()
                .zip(&staged.samples)
                .filter(|(a, b)| sample_context(a) != sample_context(b))
                .map(|(_, b)| b.id.clone())
                .collect();
            return Ok(json!({"workspace":staged.view()?,"affected_sample_ids":affected}));
        }
        // Collapse all numerical and topology steps into ONE accepted change.
        // Retain only final snapshots, never the projection's intermediate Undo.
        let changes: Vec<_> = self
            .samples
            .iter()
            .zip(&staged.samples)
            .filter_map(|(a, b)| {
                let after = CompensationSnapshot::from_sample(b);
                (after != CompensationSnapshot::from_sample(a)).then_some(after)
            })
            .collect();
        let mut committed = self.clone();
        committed.apply_compensation_metadata_with_hierarchy(
            &changes,
            true,
            &staged.spectral_specimens,
            &staged.spectral_library,
            staged.experiment_hierarchy.as_ref(),
        )?;
        let view = committed.view()?;
        *self = committed;
        Ok(view)
    }
}
