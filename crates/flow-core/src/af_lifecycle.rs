//! Structural AF removal and optional negative reset after actual gate deletion.
//! A numerically empty population leaves its reference declaration intact.
use crate::{
    compensation_session::CompensationSnapshot,
    edit_history::EditSnapshot,
    session::Session,
    spectral_specimen::{SourceRole, SourceSelection, SpectralSpecimen},
};
use std::collections::{HashMap, HashSet};

impl Session {
    pub(crate) fn stage_deleted_af(
        &self,
        before: &EditSnapshot,
    ) -> (
        Vec<CompensationSnapshot>,
        Vec<SpectralSpecimen>,
        Vec<String>,
    ) {
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == before.sample_id)
            .unwrap();
        let removed: HashSet<_> = before
            .gates
            .iter()
            .filter(|g| !sample.gates.iter().any(|next| next.id == g.id))
            .map(|g| g.id.as_str())
            .collect();
        let mut candidates: Vec<_> = self
            .samples
            .iter()
            .map(CompensationSnapshot::from_sample)
            .collect();
        let mut retired: HashMap<String, HashSet<String>> = HashMap::new();
        let mut force = vec![];
        for candidate in &mut candidates {
            if candidate
                .spectral
                .as_ref()
                .zip(sample.spectral_control.as_ref())
                .is_some_and(|(a, b)| a.specimen_id != b.specimen_id)
            {
                continue;
            }
            let Some(plan) = candidate.reference.as_mut() else {
                continue;
            };
            let mut cleared_negative = false;
            plan.input.autofluorescence.retain_mut(|af| {
                let negative = af
                    .negative
                    .as_ref()
                    .filter(|n| n.sample_id == sample.id && removed.contains(n.gate_id.as_str()))
                    .and_then(|n| before.gates.iter().find(|g| g.id == n.gate_id));
                // Logical removal retires a related AF item, whereas drawing
                // removal clears only its optional negative association.
                if (af.sample_id == sample.id && removed.contains(af.positive_gate_id.as_str()))
                    || negative.is_some_and(|g| g.logic().is_some())
                {
                    retired
                        .entry(candidate.sample_id.clone())
                        .or_default()
                        .insert(af.source.name.clone());
                    false
                } else {
                    if negative.is_some_and(|g| g.geometry().is_some()) {
                        af.negative = None;
                        cleared_negative = true;
                    }
                    true
                }
            });
            if cleared_negative || retired.contains_key(&candidate.sample_id) {
                // Also permits the accepted model's removed AF names while a
                // manual recipe awaits refresh. No event arrays are mutated here.
                plan.needs_update = true;
                force.push(candidate.sample_id.clone());
            }
        }
        let mut groups = self.spectral_specimens.clone();
        for group in &mut groups {
            let deleted: HashSet<_> = group.config.sources.iter().filter(|source| {
                source.role == SourceRole::Af && matches!(&source.selection,
                    SourceSelection::Control { sample_id } if retired.get(sample_id).is_some_and(|names| names.contains(&source.source_name)))
            }).map(|source| source.source_name.clone()).collect();
            group
                .config
                .sources
                .retain(|source| !deleted.contains(&source.source_name));
            for member in &mut group.config.members {
                // Local ownership cannot outlive the corresponding AF setup,
                // even when another donor still supplies the global definition.
                let local = retired.get(&member.sample_id);
                member.own_sources.retain(|name| {
                    !deleted.contains(name) && !local.is_some_and(|names| names.contains(name))
                });
                member
                    .disabled_sources
                    .retain(|name| !deleted.contains(name));
                member
                    .overrides
                    .retain(|o| member.own_sources.contains(&o.source_name));
                if let Some(control) = candidates
                    .iter_mut()
                    .find(|c| c.sample_id == member.sample_id)
                    .and_then(|c| c.spectral.as_mut())
                {
                    control
                        .residual_columns
                        .retain(|name, _| member.own_sources.contains(name));
                    for column in control.residual_columns.values_mut() {
                        column.retain(|target, _| !deleted.contains(target));
                    }
                }
            }
        }
        candidates.retain(|candidate| {
            self.samples
                .iter()
                .find(|s| s.id == candidate.sample_id)
                .is_some_and(|sample| *candidate != CompensationSnapshot::from_sample(sample))
        });
        (candidates, groups, force)
    }
}
