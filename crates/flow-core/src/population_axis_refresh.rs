//! Population dependency changes invalidate control-only Logicle settings.
use crate::{
    control_axis_refresh::{self, RefreshRequest},
    control_gates::ControlGatePurpose,
    edit_history::EditSnapshot,
    plots::{self, PlotState},
    session::{Gate, Sample, Session},
};
use std::collections::{BTreeMap, HashSet};

fn population_changed(plot: &PlotState, before: &EditSnapshot, gates: &[Gate]) -> bool {
    let Some(previous) = before.plots.iter().find(|p| p.id == plot.id) else {
        // New plots retain their explicit initialization contract.
        return false;
    };
    if plot.population_gate_id != previous.population_gate_id {
        return true;
    }
    let mut pending: Vec<_> = plot.population_gate_id.as_deref().into_iter().collect();
    let mut seen = HashSet::new();
    while let Some(id) = pending.pop() {
        if !seen.insert(id) {
            continue;
        }
        let current = gates.iter().find(|g| g.id == id);
        let previous = before.gates.iter().find(|g| g.id == id);
        let (Some(current), Some(previous)) = (current, previous) else {
            return true;
        };
        if current.parent_id != previous.parent_id || current.definition != previous.definition {
            return true;
        }
        pending.extend(current.parent_id.as_deref());
        if let Some(logic) = current.logic() {
            pending.extend(logic.operands());
        }
    }
    false
}

/// Hidden ancestors of visible populations must resolve before their consumers.
fn needed_plots(plots: &[PlotState], gates: &[Gate]) -> HashSet<String> {
    let mut needed: HashSet<_> = plots
        .iter()
        .filter(|p| p.visible)
        .map(|p| p.id.clone())
        .collect();
    let mut pending: Vec<_> = plots
        .iter()
        .filter(|p| p.visible)
        .filter_map(|p| p.population_gate_id.as_deref())
        .collect();
    let mut seen = HashSet::new();
    while let Some(id) = pending.pop() {
        if !seen.insert(id) {
            continue;
        }
        if let Some(gate) = gates.iter().find(|g| g.id == id) {
            pending.extend(gate.parent_id.as_deref());
            if let Some(logic) = gate.logic() {
                pending.extend(logic.operands());
            }
            if let Some(owner) = gate
                .owner_plot_id()
                .and_then(|id| plots.iter().find(|p| p.id == id))
            {
                needed.insert(owner.id.clone());
                pending.extend(owner.population_gate_id.as_deref());
            }
        }
    }
    needed
}

fn stain_plot(sample: &Sample, id: &str) -> bool {
    sample.control_gate_groups.iter().any(|group| {
        group.input.purpose != ControlGatePurpose::SpectralUnstained
            && group
                .plot_ids
                .get(group.stain_plot_index())
                .is_some_and(|p| p == id)
    })
}

impl Session {
    pub(crate) fn refresh_population_axes(&mut self, before: &EditSnapshot) -> Result<(), String> {
        let index = self
            .samples
            .iter()
            .position(|s| s.id == before.sample_id)
            .ok_or("Sample does not exist")?;
        let sample = &self.samples[index];
        let spectral = sample
            .control_gate_groups
            .iter()
            .any(|g| !g.input.purpose.is_ordinary())
            || self.spectral_specimens.iter().any(|g| {
                g.config
                    .members
                    .iter()
                    .any(|m| m.sample_id == sample.id && !m.own_sources.is_empty())
            });
        let traditional = !spectral
            && (sample.compensation_control
                || sample
                    .control_gate_groups
                    .iter()
                    .any(|g| g.input.purpose.is_ordinary())
                || self
                    .samples
                    .iter()
                    .filter_map(|s| s.auto_compensation.as_ref())
                    .any(|plan| {
                        plan.input.controls.iter().any(|c| c.sample_id == sample.id)
                            || plan
                                .input
                                .universal_negative
                                .as_ref()
                                .is_some_and(|n| n.sample_id == sample.id)
                    }));
        if !traditional && !spectral {
            return Ok(());
        }
        let data = sample.data();
        let mut plots = sample.plots.clone();
        let mut gates = sample.gates.clone();
        let needed = needed_plots(&plots, &gates);
        // Each successful refresh may alter owned ellipses. Inspect dependencies
        // again in topological order so descendants see that newly changed gate.
        for pos in control_axis_refresh::plot_order(&plots, &gates)? {
            if plots[pos].kind == "spectrum" {
                continue;
            }
            let changed = population_changed(&plots[pos], before, &gates);
            let immediate = stain_plot(sample, &plots[pos].id);
            let revealed = needed.contains(&plots[pos].id)
                && before
                    .plots
                    .iter()
                    .find(|p| p.id == plots[pos].id)
                    .is_some_and(|p| !p.visible);
            if !changed && !revealed {
                continue;
            }
            crate::plot_logicle::remember_current(&mut plots[pos]);
            let visible_axes = if plots[pos].kind == "histogram" {
                vec![plots[pos].settings.x]
            } else {
                vec![plots[pos].settings.x, plots[pos].settings.y]
            };
            let channels: HashSet<_> = plots[pos]
                .logicle_settings
                .keys()
                .copied()
                .filter(|c| {
                    traditional
                        || immediate
                        || (visible_axes.contains(c) && *c >= sample.original.channels.len())
                })
                .collect();
            if changed {
                for channel in &channels {
                    plots[pos]
                        .logicle_settings
                        .get_mut(channel)
                        .unwrap()
                        .expired = true;
                }
            }
            let expired: HashSet<_> = channels
                .into_iter()
                .filter(|c| plots[pos].logicle_settings[c].expired)
                .collect();
            if expired.is_empty() || (!immediate && !needed.contains(&plots[pos].id)) {
                continue;
            }
            let requests = BTreeMap::from([(
                pos,
                RefreshRequest {
                    channels: expired,
                    immediate,
                    positive_min: true,
                    all_axes: immediate,
                },
            )]);
            control_axis_refresh::refresh_axes(
                sample,
                data,
                &mut plots,
                &mut gates,
                &requests,
                Some((&before.plots, &before.gates)),
            )?;
        }
        plots::validate_metadata(data, &gates, &plots, sample.active_plot_id.as_deref())?;
        self.samples[index].plots = plots;
        self.samples[index].gates = gates;
        self.samples[index].sync_active_plot_aliases();
        Ok(())
    }
}
