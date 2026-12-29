//! A drop replaces one explicit set of analysis graphs and ordinary matrices.
//! Raw acquisition data, post gain, annotations and hierarchy stay with each
//! recipient. The source is read once and is never needed to replay the edit.
use super::{distinct, EditSnapshot, Mode, Sample, Session, Template};
use crate::{
    compensation_session::CompensationSnapshot, compensation_transfer::ordinary_detector_data,
    edit_history::MatrixEdit, sharing,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    source_id: String,
    targets: Vec<String>,
}

impl Session {
    fn replacement_sample(&self, id: &str) -> Result<(usize, &Sample), String> {
        let (index, s) = self.ordinary_target(id)?;
        if !ordinary_detector_data(s)
            || self.compensation_paste_error(s).is_some()
            || self.specimen_member(&self.spectral_specimens, id).is_some()
        {
            return Err(format!("{id}: replacement requires independent detector samples without controls or spectral processing"));
        }
        Ok((index, s))
    }

    pub(crate) fn replace_sample_analysis(&mut self, payload: Value) -> Result<Value, String> {
        let Request { source_id, targets } =
            serde_json::from_value(payload).map_err(|e| e.to_string())?;
        if !distinct(&targets)
            || targets.contains(&source_id)
            || targets.len() >= self.samples.len()
        {
            return Err("Select distinct source and target samples".into());
        }
        let (_, source) = self.replacement_sample(&source_id)?;
        if source.plots.is_empty() {
            return Err("The source sample has no plots.".into());
        }
        // Exclude gains before channel discovery. A source gain on an unused
        // detector must neither change the target nor require that detector.
        let template = Template::extract(source, None, false)?;
        for (i, c) in source.data().channels.iter().enumerate() {
            if template.channels.contains(&c.name) {
                source.data().require_channels(&[i])?;
            }
        }
        let (plans, next) =
            self.plan_targets(&targets, |_| &template, Mode::Replace, None, false)?;
        let mut matrices = Vec::new();
        for plan in &plans {
            let id = &self.samples[plan.index].id;
            let (_, target) = self.replacement_sample(id)?;
            if let Some(mismatch) = plan.mismatches.first() {
                return Err(format!(
                    "{id}: marker labels differ on channel {}",
                    mismatch["channel"]
                ));
            }
            // Matrix axes may include detectors absent from every plot.
            let after = if let Some(model) = &source.compensation_state {
                let mapped =
                    sharing::remap_compensation(model, source.base_data(), target.base_data())
                        .map_err(|e| format!("{id}: {e}"))?;
                for (&i, &j) in model.channels.iter().zip(&mapped.channels) {
                    let input = &source.base_data().channels[i];
                    if input.label != target.base_data().channels[j].label {
                        return Err(format!(
                            "{id}: marker labels differ on compensation channel {}",
                            input.name
                        ));
                    }
                }
                Some(mapped)
            } else {
                None
            };
            if target.compensation_state != after {
                matrices.push(MatrixEdit {
                    sample_id: id.clone(),
                    before: target.compensation_state.clone(),
                    after,
                });
            }
        }
        let changes = self.replacement_changes(&matrices, false)?;
        let mut opening = Vec::with_capacity(plans.len());
        for plan in plans {
            let s = &mut self.samples[plan.index];
            opening.push((plan.index, EditSnapshot::capture(s)));
            s.plots = plan.plots;
            s.gates = plan.gates;
            s.active_plot_id = plan.active;
            s.sync_active_plot_aliases();
        }
        let mut view = self.publish_replacement(&changes, &opening)?;
        self.next_id = next;
        self.record_edit_batch(
            opening.into_iter().map(|(_, s)| s).collect(),
            "replace_sample_analysis",
            matrices,
        );
        view["edit_history"] = self.edit_history_view();
        Ok(view)
    }

    fn replacement_changes(
        &self,
        matrices: &[MatrixEdit],
        undo: bool,
    ) -> Result<Vec<CompensationSnapshot>, String> {
        matrices
            .iter()
            .map(|edit| {
                let (_, s) = self.replacement_sample(&edit.sample_id)?;
                let (expected, model) = if undo {
                    (&edit.after, &edit.before)
                } else {
                    (&edit.before, &edit.after)
                };
                if &s.compensation_state != expected {
                    return Err(format!(
                        "{}: restore the previous compensation before replaying this analysis edit",
                        s.id
                    ));
                }
                let mut change = CompensationSnapshot::from_sample(s);
                change.model = model.clone();
                Ok(change)
            })
            .collect()
    }

    fn publish_replacement(
        &mut self,
        changes: &[CompensationSnapshot],
        opening: &[(usize, EditSnapshot)],
    ) -> Result<Value, String> {
        // All models, downstream gains and the combined view are checked
        // before any new event buffer is installed. Roll back just the graph
        // on failure. No event arrays are cloned into history or staging.
        let hierarchy = self.experiment_hierarchy.clone();
        self.render_ordinary_transfer(changes, hierarchy.as_ref(), false)
            .inspect_err(|_| {
                for (index, snapshot) in opening {
                    snapshot.restore_analysis(&mut self.samples[*index]);
                }
            })
    }

    pub(crate) fn replay_sample_replacement<'a>(
        &mut self,
        targets: impl Iterator<Item = &'a EditSnapshot>,
        matrices: &[MatrixEdit],
        undo: bool,
    ) -> Result<(), String> {
        let changes = self.replacement_changes(matrices, undo)?;
        let mut pending = Vec::new();
        for snapshot in targets {
            let (index, sample) = self.replacement_sample(&snapshot.sample_id)?;
            // IDs are fresh on every drop, even when the two graphs look alike.
            if snapshot.plots.iter().any(|p| self.identity_in_use(&p.id))
                || snapshot.gates.iter().any(|g| self.identity_in_use(&g.id))
            {
                return Err("Restored edit IDs conflict with another sample".into());
            }
            pending.push((index, snapshot, EditSnapshot::capture(sample)));
        }
        let mut opening = Vec::with_capacity(pending.len());
        for (index, snapshot, current) in pending {
            opening.push((index, current));
            snapshot.restore_analysis(&mut self.samples[index]);
        }
        self.publish_replacement(&changes, &opening)?;
        Ok(())
    }
}
