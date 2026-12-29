//! Bounded sample edit histories and the currently selected window chronology.
//! Only edit metadata and channel names are retained, never event arrays.
use crate::{
    compensation::CompensationState,
    gates::Shape,
    plots::{self, PlotState},
    session::{Gate, PlotSettings, Sample, Session},
};
use serde_json::{json, Value};

#[derive(Clone, Debug)]
pub struct EditSnapshot {
    pub sample_id: String,
    pub(crate) plots: Vec<PlotState>,
    pub(crate) gates: Vec<Gate>,
    pub(crate) control_gate_groups: Vec<crate::control_gates::ControlGateGroup>,
    active_plot_id: Option<String>,
    settings: PlotSettings,
    selected_gate: Option<String>,
    annotations: Option<crate::annotations::Annotations>,
    pub(crate) post_gain: Option<Vec<f64>>,
    channel_names: Vec<String>,
}
impl EditSnapshot {
    pub(crate) fn capture(sample: &Sample) -> Self {
        Self {
            sample_id: sample.id.clone(),
            annotations: sample.annotations.clone(),
            post_gain: sample.post_gain.clone(),
            plots: sample.plots.clone(),
            gates: sample.gates.clone(),
            control_gate_groups: sample.control_gate_groups.clone(),
            active_plot_id: sample.active_plot_id.clone(),
            settings: sample.settings.clone(),
            selected_gate: sample.selected_gate.clone(),
            channel_names: sample
                .data()
                .channels
                .iter()
                .map(|c| c.name.clone())
                .collect(),
        }
    }
    pub(crate) fn restore_metadata(&self, sample: &mut Sample) {
        sample.annotations = self.annotations.clone();
        sample.control_gate_groups = self.control_gate_groups.clone();
        self.restore_analysis(sample);
    }
    pub(crate) fn restore_analysis(&self, sample: &mut Sample) {
        sample.plots = self.plots.clone();
        sample.gates = self.gates.clone();
        sample.active_plot_id = self.active_plot_id.clone();
        sample.settings = self.settings.clone();
        sample.selected_gate = self.selected_gate.clone();
    }
    fn unchanged(&self, other: &Self) -> bool {
        self.plots == other.plots
            && self.annotations == other.annotations
            && self.post_gain == other.post_gain
            && self.gates == other.gates
            && self.control_gate_groups == other.control_gate_groups
    }
}
// Only a sample drop owns both kinds of state. Ordinary plot edits must
// never capture (or later restore) an unrelated compensation model.
#[derive(Clone, Debug)]
pub(crate) struct MatrixEdit {
    pub sample_id: String,
    pub before: Option<CompensationState>,
    pub after: Option<CompensationState>,
}
#[derive(Clone, Debug)]
pub struct EditTransaction {
    pub sequence: u64,
    pub label: String,
    pub visibility: bool,
    pub before: EditSnapshot,
    pub after: EditSnapshot,
    pub emission: Option<crate::control_emission_session::EmissionEdit>,
    matrices: Vec<MatrixEdit>,
    // Other samples from the same batch. One sequence
    // is visible in each affected tube's history, never a partial operation.
    peers: Vec<(EditSnapshot, EditSnapshot)>,
}
impl EditTransaction {
    fn owners(&self) -> impl Iterator<Item = &str> {
        std::iter::once(self.before.sample_id.as_str())
            .chain(self.peers.iter().map(|(s, _)| s.sample_id.as_str()))
    }
    fn owns(&self, id: &str) -> bool {
        self.owners().any(|s| s == id)
    }
}

// Dropping a shared entry must also discard any snapshots that require it.
// Entries after the cutoff are unaffected (e.g. newer edits past the limit).
fn discard_branch(
    list: &mut Vec<EditTransaction>,
    window: &mut Vec<u64>,
    end: usize,
    mut owners: std::collections::HashSet<String>,
) {
    let mut discard = std::collections::HashSet::new();
    for tx in list[..end].iter().rev() {
        if tx.owners().any(|id| owners.contains(id)) {
            owners.extend(tx.owners().map(str::to_owned));
            discard.insert(tx.sequence);
        }
    }
    list.retain(|tx| !discard.contains(&tx.sequence));
    window.retain(|seq| !discard.contains(seq));
}
impl Session {
    pub(crate) fn select_edit_sample(&mut self, new_id: Option<String>) {
        if self.active_id == new_id {
            return;
        }
        let old = self.active_id.clone();
        let keep = |t: &EditTransaction| {
            !(t.visibility
                && (Some(&t.before.sample_id) == old.as_ref()
                    || Some(&t.before.sample_id) == new_id.as_ref()))
        };
        self.edit_history.retain(keep);
        self.edit_future.retain(keep);
        self.active_id = new_id;
        self.edit_window_history = self
            .edit_history
            .iter()
            .filter(|t| self.active_id.as_deref().is_some_and(|id| t.owns(id)))
            .map(|t| t.sequence)
            .collect();
        self.edit_window_future = self
            .edit_future
            .iter()
            .filter(|t| self.active_id.as_deref().is_some_and(|id| t.owns(id)))
            .map(|t| t.sequence)
            .collect();
    }
    pub(crate) fn record_edit(&mut self, before: EditSnapshot, label: &str, visibility: bool) {
        self.record_edit_kind(before, label, visibility, None, vec![], vec![]);
    }
    pub(crate) fn record_control_batch(&mut self, opening: Vec<EditSnapshot>) {
        self.record_edit_batch(opening, "apply_control_gates", vec![]);
    }
    pub(crate) fn record_edit_batch(
        &mut self,
        opening: Vec<EditSnapshot>,
        label: &str,
        matrices: Vec<MatrixEdit>,
    ) {
        let mut snapshots = opening.into_iter();
        let Some(before) = snapshots.next() else {
            return;
        };
        let peers = snapshots
            .map(|snapshot| {
                let sample = self
                    .samples
                    .iter()
                    .find(|s| s.id == snapshot.sample_id)
                    .unwrap();
                (snapshot, EditSnapshot::capture(sample))
            })
            .collect();
        self.record_edit_kind(before, label, false, None, peers, matrices);
    }
    pub(crate) fn record_emission_edit(
        &mut self,
        before: EditSnapshot,
        emission: crate::control_emission_session::EmissionEdit,
    ) {
        self.record_edit_kind(
            before,
            "set_control_emission",
            false,
            Some(emission),
            vec![],
            vec![],
        );
    }
    fn record_edit_kind(
        &mut self,
        before: EditSnapshot,
        label: &str,
        visibility: bool,
        emission: Option<crate::control_emission_session::EmissionEdit>,
        peers: Vec<(EditSnapshot, EditSnapshot)>,
        matrices: Vec<MatrixEdit>,
    ) {
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == before.sample_id)
            .unwrap();
        let after = EditSnapshot::capture(sample);
        if before.unchanged(&after) && matrices.is_empty() {
            return;
        }
        let sample_id = before.sample_id.clone();
        // The experiment tree can delete every plot on an inactive sample.
        // Keep that action immediately undoable even though it has no visible plots.
        let joins_window = matches!(
            label,
            "set_post_gain" | "set_sample_annotations" | "delete_plots" | "replace_sample_analysis"
        ) || self.active_id.as_ref() == Some(&sample_id)
            || sample.plots.iter().any(|p| p.visible)
            || self.edit_history.iter().chain(&self.edit_future).any(|t| {
                t.owns(&sample_id)
                    && (self.edit_window_history.contains(&t.sequence)
                        || self.edit_window_future.contains(&t.sequence))
            });
        // Sample managers discard only their own redo branch. Other owners' redo
        // commands can remain in the window after a new command is inserted.
        let owners: Vec<_> = std::iter::once(sample_id)
            .chain(peers.iter().map(|(s, _)| s.sample_id.clone()))
            .collect();
        let len = self.edit_future.len();
        if len > 0 {
            discard_branch(
                &mut self.edit_future,
                &mut self.edit_window_future,
                len,
                owners.iter().cloned().collect(),
            );
        }
        self.edit_sequence += 1;
        let sequence = self.edit_sequence;
        self.edit_history.push(EditTransaction {
            sequence,
            label: label.into(),
            visibility,
            before,
            after,
            emission,
            peers,
            matrices,
        });
        if joins_window {
            self.edit_window_history.push(sequence);
        }
        for id in owners {
            if let Some((i, _)) = self
                .edit_history
                .iter()
                .enumerate()
                .rev()
                .filter(|(_, t)| t.owns(&id))
                .nth(100)
            {
                discard_branch(
                    &mut self.edit_history,
                    &mut self.edit_window_history,
                    i + 1,
                    [id].into_iter().collect(),
                );
            }
        }
    }
    pub(crate) fn edit_history_view(&self) -> Value {
        let undo = self
            .edit_window_history
            .last()
            .and_then(|id| self.edit_history.iter().find(|t| &t.sequence == id));
        let redo = self
            .edit_window_future
            .last()
            .and_then(|id| self.edit_future.iter().find(|t| &t.sequence == id));
        json!({"can_undo":undo.is_some(),"can_redo":redo.is_some(),"undo_label":undo.map(|t|&t.label),"redo_label":redo.map(|t|&t.label),"undo_sample_id":undo.map(|t|&t.before.sample_id),"redo_sample_id":redo.map(|t|&t.before.sample_id)})
    }
    pub(crate) fn navigate_edit(&mut self, undo: bool) -> Result<(), String> {
        let sequence = *(if undo {
            &self.edit_window_history
        } else {
            &self.edit_window_future
        })
        .last()
        .ok_or("No edit history available")?;
        let list = if undo {
            &self.edit_history
        } else {
            &self.edit_future
        };
        let position = list
            .iter()
            .position(|t| t.sequence == sequence)
            .ok_or("Edit history entry is unavailable")?;
        let transaction = list[position].clone();
        if let Some(edit) = &transaction.emission {
            self.replay_control_emission(&transaction.before.sample_id, edit, undo)?;
            self.finish_edit_navigation(position, transaction, undo);
            return Ok(());
        }
        let snapshot = if undo {
            &transaction.before
        } else {
            &transaction.after
        };
        if transaction.label == "replace_sample_analysis" {
            if list[position + 1..].iter()
                .any(|later| later.owners().any(|id| transaction.owns(id)))
            {
                return Err("Undo newer edits on the other target samples first".into());
            }
            let targets = std::iter::once(snapshot).chain(transaction.peers.iter().map(
                |(before, after)| if undo { before } else { after },
            ));
            self.replay_sample_replacement(targets, &transaction.matrices, undo)?;
        } else if transaction.peers.is_empty() {
            self.restore_edit_snapshot(snapshot, &transaction, undo)?;
        } else {
            // Another tube may have acquired newer edits since the user switched
            // windows. Never erase them by restoring the whole older batch.
            if list[position + 1..]
                .iter()
                .any(|later| later.owners().any(|id| transaction.owns(id)))
            {
                return Err("Undo newer edits on the other control samples first".into());
            }
            let mut staged = self.clone();
            staged.restore_edit_snapshot(snapshot, &transaction, undo)?;
            for (before, after) in &transaction.peers {
                staged.restore_edit_snapshot(
                    if undo { before } else { after },
                    &transaction,
                    undo,
                )?;
            }
            *self = staged;
        }
        self.finish_edit_navigation(position, transaction, undo);
        Ok(())
    }

    // Compensation has a separate history. Crossing a replacement in that
    // history would restore a pre-drop matrix while leaving the new gates.
    pub(crate) fn has_matrix_edit(&self, id: &str) -> bool {
        self.edit_history.iter().chain(&self.edit_future)
            .any(|tx| tx.matrices.iter().any(|edit| edit.sample_id == id))
    }

    fn restore_edit_snapshot(
        &mut self,
        snapshot: &EditSnapshot,
        transaction: &EditTransaction,
        undo: bool,
    ) -> Result<(), String> {
        let index = self
            .samples
            .iter()
            .position(|s| s.id == snapshot.sample_id)
            .ok_or("Edit history sample does not exist")?;
        let sample = &self.samples[index];
        // Compensation links can be created between Undo and Redo in a
        // separate history. Recheck them before removing the drawings.
        if !undo
            && transaction.label == "delete_plots"
            && !plots::plot_removal::protected_owners(self, sample).is_empty()
        {
            return Err("Control or linked reference plots cannot be deleted together".into());
        }
        let data = sample.data();
        let same_channels = snapshot
            .channel_names
            .iter()
            .map(String::as_str)
            .eq(data.channels.iter().map(|c| c.name.as_str()));
        let map = |index: usize| -> Option<usize> {
            if same_channels {
                return (index < data.channels.len()).then_some(index);
            }
            let name = snapshot.channel_names.get(index)?;
            let mut candidates = data
                .channels
                .iter()
                .enumerate()
                .filter(|(_, c)| &c.name == name);
            let candidate = candidates.next()?.0;
            if candidates.next().is_some() {
                None
            } else {
                Some(candidate)
            }
        };
        let mut plots = snapshot.plots.clone();
        let mut gates = snapshot.gates.clone();
        let remap_settings = |settings: &mut PlotSettings| {
            settings.x = map(settings.x).unwrap_or(0);
            settings.y = map(settings.y).unwrap_or(usize::from(data.channels.len() > 1));
        };
        let mut settings = snapshot.settings.clone();
        remap_settings(&mut settings);
        for p in &mut plots {
            remap_settings(&mut p.settings);
            // Open/close history is discarded at a sample switch. Other commands
            // must not silently restore that discarded visibility from snapshots.
            if !transaction.visibility {
                if let Some(current) = sample.plots.iter().find(|q| q.id == p.id) {
                    p.visible = current.visible;
                }
            }
        }
        for gate in gates.iter_mut().filter_map(|g| g.geometry_mut()) {
            gate.x =
                map(gate.x).ok_or("Cannot restore gate: its channel is missing or ambiguous")?;
            gate.y = if matches!(gate.shape, Shape::Range { .. }) {
                if gate.dynamic_axes {
                    plots
                        .iter()
                        .find(|p| Some(&p.id) == gate.owner_plot_id.as_ref())
                        .map(|p| p.settings.y)
                        .unwrap_or(gate.x)
                } else {
                    map(gate.y).unwrap_or(gate.x)
                }
            } else {
                map(gate.y).ok_or("Cannot restore gate: its channel is missing or ambiguous")?
            };
        }
        let active = snapshot
            .active_plot_id
            .clone()
            .filter(|id| plots.iter().any(|p| p.visible && &p.id == id))
            .or_else(|| {
                plots
                    .iter()
                    .filter(|p| p.visible)
                    .min_by_key(|p| p.order)
                    .map(|p| p.id.clone())
            });
        plots::validate_metadata(data, &gates, &plots, active.as_deref())?;
        // IDs are never rewound. Still validate against other samples before replay.
        if self
            .samples
            .iter()
            .filter(|s| s.id != snapshot.sample_id)
            .any(|s| {
                plots.iter().any(|p| {
                    s.id == p.id
                        || s.plots.iter().any(|q| q.id == p.id)
                        || s.gates.iter().any(|g| g.id == p.id)
                }) || gates.iter().any(|g| {
                    s.id == g.id
                        || s.plots.iter().any(|p| p.id == g.id)
                        || s.gates.iter().any(|h| h.id == g.id)
                })
            })
        {
            return Err("Restored edit IDs conflict with another sample".into());
        }
        let rollback = EditSnapshot::capture(&self.samples[index]);
        let changed_gain = rollback.post_gain != snapshot.post_gain;
        let old_cache = self.samples[index].gained.clone();
        if changed_gain {
            if !same_channels && snapshot.post_gain.is_some() {
                return Err("Cannot restore post gain after a channel change".into());
            }
            self.replace_post_gain(&snapshot.sample_id, snapshot.post_gain.clone())?;
        }
        let sample = &mut self.samples[index];
        sample.annotations = snapshot.annotations.clone();
        sample.plots = plots;
        sample.gates = gates;
        sample.control_gate_groups = snapshot.control_gate_groups.clone();
        sample.active_plot_id = active;
        sample.settings = settings;
        sample.selected_gate = snapshot
            .selected_gate
            .clone()
            .filter(|id| sample.gates.iter().any(|g| &g.id == id));
        sample.sync_active_plot_aliases();
        // The edit already carries the resolved axis state for its population.
        // Refit changed scientific models, but do not overwrite those saved axes
        // merely because navigating history changes the population again.
        if let Err(error) = self.refresh_models_after_metadata(&rollback) {
            rollback.restore_metadata(&mut self.samples[index]);
            self.samples[index].post_gain = rollback.post_gain;
            self.samples[index].gained = old_cache;
            return Err(error);
        }
        Ok(())
    }
    fn finish_edit_navigation(
        &mut self,
        position: usize,
        transaction: EditTransaction,
        undo: bool,
    ) {
        // Undo selects its owner without restarting the window chronology.
        self.active_id = Some(transaction.before.sample_id.clone());
        let sequence = transaction.sequence;
        if undo {
            self.edit_window_history.pop();
            self.edit_window_future.push(sequence);
            self.edit_history.remove(position);
            self.edit_future.push(transaction);
        } else {
            self.edit_window_future.pop();
            self.edit_window_history.push(sequence);
            self.edit_future.remove(position);
            self.edit_history.push(transaction);
        }
    }
}
