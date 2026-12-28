//! Removing the universal negative is a gate/refit transition, not a donor
//! coefficient cleanup. Raw samples remain independently available.
use crate::{
    control_metadata_history::ControlMetadataEdit,
    experiment_hierarchy::{HierarchyKind, HierarchyNode},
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
    pub(crate) fn ordinary_negative_removal(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        let r: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let group = self.aggregate_owner(&r.specimen_id)?;
        if group.requires_saved_populations() {
            return Err(crate::ordinary_saved::POPULATIONS_REQUIRED.into());
        }
        if self.ordinary_base(&group.config.node_id)? != r.base {
            return Err("Ordinary specimen setup changed; reopen the editor".into());
        }
        if group
            .config
            .universal_negative
            .as_ref()
            .is_none_or(|n| n.sample_id != r.sample_id)
        {
            return Err("Select the universal negative in this ordinary specimen".into());
        }
        let mut draft = self.clone();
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
        node.sample_ids.retain(|id| id != &r.sample_id);
        let parent_id = node.parent_id.clone();
        hierarchy.nodes.push(HierarchyNode {
            id: detached.clone(),
            parent_id,
            name: format!("Detached controls {detached}"),
            kind: HierarchyKind::Specimen,
            sample_ids: vec![r.sample_id.clone()],
            control: None,
            scope_enabled: false,
        });
        let updated = draft
            .ordinary_specimens
            .iter_mut()
            .find(|g| g.id == group.id)
            .unwrap();
        updated.config.universal_negative = None;
        updated.config.reset_missing_negative = true;
        let donors: Vec<_> = updated
            .config
            .controls
            .iter()
            .map(|c| c.sample_id.clone())
            .collect();
        // The registry may have used only the shared negative until now. Resolve
        // the existing registered local role; never invent a gate from its name.
        for control in &mut updated.config.controls {
            let sample = draft
                .samples
                .iter()
                .find(|s| s.id == control.sample_id)
                .unwrap();
            if control
                .negative_gate_id
                .as_ref()
                .is_none_or(|id| !sample.gates.iter().any(|g| &g.id == id))
            {
                control.negative_gate_id = sample
                    .control_gate_groups
                    .iter()
                    .find(|g| {
                        g.input.purpose.is_ordinary()
                            && g.positive_gate_id.as_deref()
                                == Some(control.positive_gate_id.as_str())
                    })
                    .and_then(|g| g.negative_gate_id.clone());
            }
        }
        draft.experiment_hierarchy = Some(hierarchy.clone());
        let gate_updates = crate::ordinary_negative_gates::prepare(&mut draft, &donors)?;
        let states = draft.ordinary_candidates(&[]);
        let states = draft.normalized_hierarchy_states(&hierarchy, &states, true);
        let states = draft.reconcile_auto_candidates(states, &donors, false)?;
        let states = draft.normalized_hierarchy_states(&hierarchy, &states, true);

        // Prepare the operation against the ORIGINAL registry and matrices so
        // history captures the real before state. Only staged donor metadata is
        // installed ahead of the model transaction, all on a private clone.
        let mut committed = self.clone();
        for id in &donors {
            let source = draft.samples.iter().find(|s| &s.id == id).unwrap();
            let target = committed.samples.iter_mut().find(|s| &s.id == id).unwrap();
            target.plots = source.plots.clone();
            target.gates = source.gates.clone();
            target.control_gate_groups = source.control_gate_groups.clone();
            target.sync_active_plot_aliases();
        }
        committed.apply_compensation_transaction(
            &states,
            true,
            &draft.spectral_specimens,
            &draft.spectral_library,
            Some(&hierarchy),
            &draft.ordinary_specimens,
            None,
        )?;
        committed.next_id = draft.next_id;
        let edits: Vec<_> = donors
            .iter()
            .filter_map(|id| {
                ControlMetadataEdit::capture(
                    self.samples.iter().find(|s| &s.id == id).unwrap(),
                    committed.samples.iter().find(|s| &s.id == id).unwrap(),
                )
            })
            .collect();
        let tx = committed
            .compensation_history
            .last_mut()
            .ok_or("Control removal could not record compensation history")?;
        // These full control deltas already include the matrix-induced axes.
        tx.axis_edits
            .retain(|edit| !edits.iter().any(|e| e.sample_id == edit.sample_id));
        tx.control_edits = edits;
        let affected: Vec<_> = committed
            .samples
            .iter()
            .zip(&self.samples)
            .filter(|(a, b)| a.compensation_state != b.compensation_state)
            .map(|(s, _)| s.id.clone())
            .collect();
        let group = committed.aggregate_owner(&r.specimen_id)?;
        let preview = json!({"state":committed.ordinary_specimen_view(&group,&committed.ordinary_candidates(&[]))?,"removed_sample_id":r.sample_id,"detached_node_id":detached,"affected_sample_ids":affected,"gate_updates":gate_updates});
        let view = committed.view()?;
        if command == "preview_ordinary_negative_removal" {
            return Ok(preview);
        }
        *self = committed;
        Ok(view)
    }
}
