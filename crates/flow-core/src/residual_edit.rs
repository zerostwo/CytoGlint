//! Dialog residual edits are drafts until one atomic apply. A scoped Clear
//! resets source columns, including hidden receiver rows, not reference spectra.
use crate::{
    compensation_session::CompensationSnapshot,
    session::{Sample, Session},
    spectral_specimen::SourceRole,
};
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ResidualEdit {
    sample_id: String,
    residual_matrix: Vec<Vec<f64>>,
    #[serde(default)]
    clear_sources: Vec<String>,
}

impl Session {
    pub(crate) fn residual_edit_sources(&self, sample: &Sample) -> Result<Vec<String>, String> {
        let Some(model) = sample
            .compensation_state
            .as_ref()
            .filter(|m| m.method != "compensation")
        else {
            return Ok(vec![]);
        };
        if let Some((_, member)) = self.specimen_member(&self.spectral_specimens, &sample.id) {
            // Control-sample Clear addresses owned source columns, independently
            // of the currently displayed/disabled output subset.
            return Ok(member.own_sources.clone());
        }
        if model.method == "unmixed" {
            return Ok(model
                .channels
                .iter()
                .map(|i| sample.original.channels[*i].name.clone())
                .collect());
        }
        Self::independent_residual_edit_sources(model, sample.compensation_palette.as_ref())
    }

    pub(crate) fn independent_residual_edit_sources(
        model: &crate::compensation::CompensationState,
        palette: Option<&crate::copy_palette::CompensationPalette>,
    ) -> Result<Vec<String>, String> {
        if let Some(palette) = palette {
            if let Some(frozen) = &palette.frozen {
                let effective = if frozen.calibration_context.is_some() {
                    frozen.adapted_snapshot()?
                } else {
                    frozen.clone()
                };
                return Ok(effective
                    .sources
                    .iter()
                    .filter(|source| {
                        (source.role == SourceRole::Dye || source.owner == palette.active_owner)
                            && effective
                                .selected
                                .get(&source.name)
                                .and_then(|id| source.options.iter().find(|o| &o.id == id))
                                .is_some_and(|option| {
                                    option.values.is_some() && option.unavailable_reason.is_none()
                                })
                    })
                    .map(|source| source.name.clone())
                    .collect());
            }
        }
        // Legacy models without executable alternatives only establish their
        // actual accepted axis domain; do not invent missing hidden references.
        Ok(model
            .source_channels
            .as_ref()
            .map(|v| v.iter().map(|c| c.name.clone()).collect())
            .unwrap_or_default())
    }

    pub(crate) fn apply_residual_edit(&mut self, payload: Value) -> Result<(), String> {
        let request: ResidualEdit = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == request.sample_id)
            .ok_or("Sample does not exist")?;
        let current = sample
            .compensation_state
            .as_ref()
            .filter(|m| m.method != "compensation")
            .ok_or("Residual edits require a spectral model")?;
        let eligible = self.residual_edit_sources(sample)?;
        let clear: BTreeSet<_> = request.clear_sources.iter().collect();
        if clear.len() != request.clear_sources.len()
            || clear.iter().any(|name| !eligible.contains(name))
        {
            return Err("Residual Clear requires unique editable source names".into());
        }
        let mut model = current.clone();
        model.residual_matrix = Some(request.residual_matrix);
        model.validate(sample.original.channels.len())?;
        let mut changed = CompensationSnapshot::from_sample(sample);
        self.stage_spectral_model_edit(&mut changed, sample, Some(model.clone()))?;
        if let Some(frozen) = changed.palette.as_mut().and_then(|p| p.frozen.as_mut()) {
            frozen.overlay_residual(current)?;
            for (j, source) in frozen.residual_names.iter().enumerate() {
                if clear.contains(source) {
                    for (i, row) in frozen.residual_matrix.iter_mut().enumerate() {
                        row[j] = if i == j { 1. } else { 0. };
                    }
                }
            }
            // Manual edits after Clear win for visible cells; hidden receivers
            // remain cleared. Source arrays and selection metadata are untouched.
            frozen.overlay_residual(&model)?;
        }
        if let Some((group, member)) = self.specimen_member(&self.spectral_specimens, &sample.id) {
            let control = changed
                .spectral
                .as_mut()
                .ok_or("Spectral member has no local source state")?;
            let output_names: Vec<_> = model
                .source_channels
                .as_ref()
                .unwrap()
                .iter()
                .map(|c| &c.name)
                .collect();
            for source in &request.clear_sources {
                let column = control.residual_columns.entry(source.clone()).or_default();
                for target in &group.config.sources {
                    column.insert(
                        target.source_name.clone(),
                        if &target.source_name == source {
                            1.
                        } else {
                            0.
                        },
                    );
                }
                if let Some(j) = output_names.iter().position(|name| *name == source) {
                    for (i, name) in output_names.iter().enumerate() {
                        column.insert(
                            (*name).clone(),
                            model.residual_matrix.as_ref().unwrap()[i][j],
                        );
                    }
                }
            }
            // Retain local donor references while making hidden residual edits
            // available to future source/owner reactivation and shared assembly.
            if let Some(local) = &mut control.source_model {
                let names: Vec<_> = local
                    .source_channels
                    .as_ref()
                    .unwrap()
                    .iter()
                    .map(|c| c.name.clone())
                    .collect();
                let mut matrix = local.residual_matrix.clone().unwrap_or_else(|| {
                    names
                        .iter()
                        .enumerate()
                        .map(|(i, _)| {
                            names
                                .iter()
                                .enumerate()
                                .map(|(j, _)| if i == j { 1. } else { 0. })
                                .collect()
                        })
                        .collect()
                });
                for (j, source) in names
                    .iter()
                    .enumerate()
                    .filter(|(_, n)| member.own_sources.contains(n))
                {
                    for (i, target) in names.iter().enumerate() {
                        matrix[i][j] = control
                            .residual_columns
                            .get(source)
                            .and_then(|c| c.get(target))
                            .copied()
                            .unwrap_or(if i == j { 1. } else { 0. });
                    }
                }
                local.residual_matrix = Some(matrix);
            }
        }
        if !request.clear_sources.is_empty() && changed.native_residual_state().is_some() {
            // Reapply the original edit delta together with explicit full-column Clear.
            self.stage_native_residual_edit(
                sample,
                &mut changed,
                &mut model,
                &request.clear_sources,
            )?;
            changed.model = Some(model.clone());
        }
        changed.legacy = false;
        if changed.model != sample.compensation_state {
            changed.source_id = None;
        }
        crate::auto_compensation_live::mark_manual_change(&mut changed, sample.base_data())?;
        crate::reference_spectra_session::sync_reference_solver(&mut changed, sample)?;
        if self.commit_native_residual_edit(&changed)? {
            return Ok(());
        }
        let changes = self.reconcile_auto_candidates(vec![changed], &[], false)?;
        self.apply_compensation_snapshots(&changes, true)
    }
}
