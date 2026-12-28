//! Single-stain negative population selection and unstained Main lifecycle.
use crate::{
    compensation_session::CompensationSnapshot,
    control_gates::{ControlGateGroup, ControlGatePurpose},
    edit_history::EditSnapshot,
    reference_spectra_session::NegativePopulationMode,
    session::{Gate, Sample, Session},
};

fn main_from<'a>(groups: &'a [ControlGateGroup], gates: &'a [Gate]) -> Option<&'a str> {
    groups.iter().find_map(|group| {
        if group.scatter_channels.is_none() || group.input.purpose == ControlGatePurpose::Ordinary {
            return None;
        }
        let id = group.main_gate_id.as_deref()?;
        gates
            .iter()
            .find(|g| {
                g.id == id
                    && g.name == "Main"
                    && g.geometry()
                        .is_some_and(|geo| geo.owner_plot_id.as_ref() == group.plot_ids.first())
            })
            .map(|g| g.id.as_str())
    })
}
pub(crate) fn control_main(sample: &Sample) -> Option<&str> {
    main_from(&sample.control_gate_groups, &sample.gates)
}
impl Session {
    /// Stage alongside AF changes; the caller fits and commits all recipients atomically.
    /// History replays the lifecycle, as the vendor does; it does not resurrect a
    /// deleted custom negative selection merely because its drawing was restored.
    pub(crate) fn stage_negative_bindings(
        &self,
        before: &EditSnapshot,
        candidates: &mut Vec<CompensationSnapshot>,
        targets: &mut Vec<String>,
    ) {
        let Some(changed) = self.samples.iter().find(|s| s.id == before.sample_id) else {
            return;
        };
        let old_main = main_from(&before.control_gate_groups, &before.gates);
        let main = control_main(changed);
        let adopted = main.is_some() && main != old_main;
        let unstained = before
            .control_gate_groups
            .iter()
            .chain(&changed.control_gate_groups)
            .any(|g| g.input.purpose == ControlGatePurpose::SpectralUnstained);
        let removed: Vec<_> = before
            .gates
            .iter()
            .filter(|g| !changed.gates.iter().any(|next| next.id == g.id))
            .map(|g| g.id.as_str())
            .collect();
        let changed_population = old_main != main
            || before.gates.iter().chain(&changed.gates).any(|g| {
                let a = before.gates.iter().find(|old| old.id == g.id);
                let b = changed.gates.iter().find(|new| new.id == g.id);
                match (a, b) {
                    (Some(a), Some(b)) => {
                        a.name != b.name
                            || a.parent_id != b.parent_id
                            || a.definition != b.definition
                    }
                    _ => true,
                }
            });
        if !changed_population {
            return;
        }
        for sample in &self.samples {
            let mut candidate = candidates
                .iter()
                .find(|c| c.sample_id == sample.id)
                .cloned()
                .unwrap_or_else(|| CompensationSnapshot::from_sample(sample));
            let Some(plan) = candidate.reference.as_mut() else {
                continue;
            };
            // Standalone recipes explicitly designate their unstained owner. If
            // both samples have native specimen membership, ownership must agree.
            let same_specimen = match (&sample.spectral_control, &changed.spectral_control) {
                (Some(a), Some(b)) => a.specimen_id == b.specimen_id,
                _ => true,
            };
            let rebind = unstained
                && same_specimen
                && plan.input.unstained_owner() == Some(changed.id.as_str());
            let mut modified = false;
            let mut automatic_dependency = plan.input.background.as_ref().is_some_and(|b| {
                b.sample_id == changed.id
                    && b.mode == crate::background_selection::BackgroundPopulationMode::ControlMain
            });
            for control in &mut plan.input.controls {
                if control.negative.sample_id != changed.id {
                    continue;
                }
                automatic_dependency |= control.negative.mode == NegativePopulationMode::Automatic;
                if !rebind || control.sample_id == changed.id {
                    continue;
                }
                let selection = &mut control.negative;
                let previous = selection.clone();
                match selection.mode {
                    NegativePopulationMode::Gate
                        if selection
                            .gate_id
                            .as_deref()
                            .is_some_and(|id| removed.contains(&id)) =>
                    {
                        selection.gate_id = main.map(str::to_owned);
                        selection.mode = if main.is_some() {
                            NegativePopulationMode::Gate
                        } else {
                            NegativePopulationMode::AllEvents
                        };
                    }
                    NegativePopulationMode::Automatic
                        if old_main.is_some_and(|id| removed.contains(&id)) =>
                    {
                        selection.mode = NegativePopulationMode::AllEvents;
                        selection.gate_id = None;
                    }
                    _ => {}
                }
                if adopted && selection.mode == NegativePopulationMode::AllEvents {
                    selection.mode = NegativePopulationMode::Gate;
                    selection.gate_id = main.map(str::to_owned);
                }
                modified |= *selection != previous;
            }
            if modified {
                if let Some(existing) = candidates.iter_mut().find(|c| c.sample_id == sample.id) {
                    *existing = candidate;
                } else {
                    candidates.push(candidate);
                }
            }
            if (modified || automatic_dependency) && !targets.contains(&sample.id) {
                targets.push(sample.id.clone());
            }
        }
    }
}
