//! Compute, register and link as a single undoable compensation edit.
//! Use the ordinary registration and transfer planners on an isolated
//! candidate. Only their final snapshots are eligible for publication.
use crate::{
    auto_compensation_session::AutoCompensationInput, compensation_session::CompensationSnapshot,
    session::Session,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    input: AutoCompensationInput,
    base: Option<String>,
}

impl Session {
    pub(crate) fn auto_group_command(
        &mut self,
        payload: Value,
        apply: bool,
    ) -> Result<Value, String> {
        let Request { input, base } = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        if apply != base.is_some() {
            return Err("Preview group links before applying".into());
        }
        let id = &input.target_sample_id;
        let source = self
            .samples
            .iter()
            .find(|s| s.id == *id)
            .ok_or("Automatic compensation target does not exist")?;
        if self.active_id.as_ref() != Some(id)
            || source.compensation_source_id.is_some()
            || source.ordinary_control.is_some()
            || source.ordinary_source.is_some()
            || source.spectral_control.is_some()
            || source.is_only_unmixed()
        {
            return Err("Choose an independent ordinary compensation source".into());
        }
        let (model, mut report) = self.calculate_auto_compensation(&input)?;
        // Bind both sides of the change. In particular, a different prior
        // manual edit can produce exactly the same proposed matrix.
        let mut digest = Sha256::new();
        digest.update(b"auto-group-v1\0");
        serde_json::to_writer(
            &mut digest,
            &(
                &input,
                &report,
                &self.experiment_hierarchy,
                &self.ordinary_specimens,
            ),
        )
        .map_err(|e| e.to_string())?;
        for s in &self.samples {
            serde_json::to_writer(
                &mut digest,
                &(
                    CompensationSnapshot::from_sample(s),
                    &s.gates,
                    &s.original.name,
                    &s.display_name,
                    &s.original.metadata,
                    &s.base_data().channels,
                    s.original.events(),
                    &s.post_gain,
                    &s.manual_location,
                ),
            )
            .map_err(|e| e.to_string())?;
        }
        let mut staged = self.clone();
        staged.install_auto_compensation(input.clone(), model.clone(), report.clone())?;
        // Materialize the implicit groups so a published scope applies to
        // future compatible acquisitions, including when no recipient exists yet.
        if staged.experiment_hierarchy.is_none() {
            let hierarchy = staged.resolved_experiment_hierarchy();
            staged.commit_hierarchy(hierarchy, &[])?;
        }
        staged.register_hierarchy_control(json!({"source_id":id}))?;
        let mut h = staged.resolved_experiment_hierarchy();
        let control = h
            .control_for(id)
            .ok_or("Choose a registered compensation control")?
            .clone();
        if h.nodes.iter().any(|n| {
            n.scope_enabled
                && n.id != control.id
                && h.scopes_overlap(control.parent_id.as_deref(), n.parent_id.as_deref())
        }) {
            return Err("Published compensation scopes must not overlap".into());
        }
        if !control.scope_enabled {
            h.nodes
                .iter_mut()
                .find(|n| n.id == control.id)
                .unwrap()
                .scope_enabled = true;
            staged.commit_hierarchy(h.clone(), &[])?;
        }
        let mut inputs: HashSet<_> = input.controls.iter().map(|r| &r.sample_id).collect();
        if let Some(negative) = &input.universal_negative {
            inputs.insert(&negative.sample_id);
        }
        let mut targets = Vec::new();
        let mut excluded = Vec::new();
        let mut following = Vec::new();
        for sample in &staged.samples {
            if h.effective_source(&sample.id) != Some(id) {
                continue;
            }
            if sample.compensation_source_id.as_ref() == Some(id) {
                following.push(&sample.id);
            } else if inputs.contains(&sample.id)
                || !crate::plots::gate_removal::references(&staged, sample).is_empty()
            {
                excluded.push(&sample.id);
            } else {
                targets.push(sample.id.clone());
            }
        }
        let mut transfer =
            json!({"mode":"link","source_id":id,"target_ids":targets,"expected_model":model});
        let preview = if targets.is_empty() {
            json!({"rows":[]})
        } else {
            staged.preview_compensation_transfer(transfer.clone())?
        };
        serde_json::to_writer(&mut digest, &(&h, &preview, &excluded, &following))
            .map_err(|e| e.to_string())?;
        let signature = format!("{:x}", digest.finalize());
        if !apply {
            report["group_links"] = json!({
                "source_id":id,"base":signature,"rows":preview["rows"],
                "registered":source.compensation_control,"scope":control.parent_id,"excluded":excluded,"following":following
            });
            return Ok(report);
        }
        if base.as_ref() != Some(&signature) {
            return Err("Compensation transfer changed. Preview again.".into());
        }
        if !targets.is_empty() {
            transfer["base"] = preview["base"].clone();
            staged.apply_compensation_transfer(transfer)?;
        }
        let mut changes = Vec::new();
        for (before, after) in self.samples.iter().zip(&staged.samples) {
            if before.id != after.id
                || (targets.contains(&after.id)
                    && after.compensation_source_id.as_ref() != Some(id))
            {
                return Err("Compensation dependencies changed. Review the controls.".into());
            }
            let next = CompensationSnapshot::from_sample(after);
            if next != CompensationSnapshot::from_sample(before) {
                changes.push(next);
            }
        }
        let view = self.commit_ordinary_transfer(&changes, Some(&h))?;
        self.select_edit_sample(Some(id.clone()));
        Ok(view)
    }
}
