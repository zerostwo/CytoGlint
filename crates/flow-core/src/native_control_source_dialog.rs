//! Individual source dialogs retain a sample draft independently of the owner.
//! Calibration and source flags are shared; residual publication is scope-specific.
use super::*;
use crate::{
    auto_compensation_live::FitStatus,
    compensation::CompensationState,
    native_owner_residual::NativeOwnerResidual,
    spectral_native_selection::{NativeControlSourceRow, NativeSpectralSourceRegistry},
    spectral_specimen::{MemberAssembly, SpectralControl},
};
use std::collections::BTreeSet;

pub(super) fn registry(group: &SpectralSpecimen) -> Result<&NativeSpectralSourceRegistry, String> {
    group
        .config
        .native_projection
        .as_ref()
        .and_then(|n| n.rebuild.as_ref())
        .and_then(|r| r.source_registry.as_ref())
        .ok_or_else(|| {
            "Native control dialog requires the complete original source registry".into()
        })
}
pub(super) fn row<'a>(
    registry: &'a NativeSpectralSourceRegistry,
    id: &str,
) -> Result<&'a NativeControlSourceRow, String> {
    registry
        .controls
        .iter()
        .find(|r| r.sample_id == id)
        .ok_or_else(|| "Native control dialog target is not a native single-stain control".into())
}
pub(super) fn descriptor<'a>(
    registry: &'a NativeSpectralSourceRegistry,
    selection: &SourceSelection,
) -> Result<(&'a str, &'a str), String> {
    match selection {
        SourceSelection::Control { sample_id } => {
            let r = row(registry, sample_id)?;
            Ok((&r.dye, &r.source_name))
        }
        SourceSelection::Library { setup_id } => registry
            .libraries
            .iter()
            .find(|r| r.sources.values().any(|id| id == setup_id))
            .map(|r| (r.dye.as_str(), r.source_name.as_str()))
            .ok_or_else(|| "Native control dialog library row is missing".into()),
        SourceSelection::OwnerBaseline => {
            Err("Native control dialog requires a control or library row".into())
        }
    }
}
pub(super) fn from_model(model: &CompensationState) -> Result<NativeOwnerResidual, String> {
    let names: Vec<_> = model
        .source_channels
        .as_ref()
        .ok_or("Native control dialog requires an accepted spectral model")?
        .iter()
        .map(|c| c.name.clone())
        .collect();
    let n = names.len();
    Ok(NativeOwnerResidual {
        disabled_parameters: vec![],
        hidden_parameters: vec![],
        source_names: names,
        matrix: model.residual_matrix.clone().unwrap_or_else(|| {
            (0..n)
                .map(|i| (0..n).map(|j| f64::from(i == j)).collect())
                .collect()
        }),
        full_matrix: model.residual_full_matrix,
    })
}
pub(super) fn extend_axes(matrix: &mut NativeOwnerResidual, names: impl Iterator<Item = String>) {
    matrix.extend_domain(names);
}
/// Replace only the numerical domain, retaining independently saved latent cells.
pub(super) fn overlay_residual(full: &mut NativeOwnerResidual, active: &NativeOwnerResidual) {
    extend_axes(full, active.source_names.iter().cloned());
    for (i, receiver) in full.source_names.iter().enumerate() {
        for (j, source) in full.source_names.iter().enumerate() {
            if active.source_names.contains(source)
                && active.source_names.contains(receiver)
                && !full.masked(source)
                && !full.masked(receiver)
            {
                full.matrix[i][j] = active.value(source, receiver);
            }
        }
    }
    full.full_matrix |= active.full_matrix;
}
pub(super) fn copy_columns(
    draft: &mut NativeOwnerResidual,
    sources: &[String],
    donor: Option<&SpectralControl>,
) {
    extend_axes(draft, sources.iter().cloned());
    draft.full_matrix |= donor
        .and_then(|c| c.source_model.as_ref())
        .is_some_and(|m| m.residual_full_matrix);
    for source in sources {
        let j = draft.source_names.iter().position(|n| n == source).unwrap();
        for (i, receiver) in draft.source_names.iter().enumerate() {
            draft.matrix[i][j] = crate::spectral_specimen::published_residual(
                donor
                    .and_then(|c| c.residual_columns.get(source))
                    .and_then(|c| c.get(receiver))
                    .copied(),
                i == j,
            );
        }
    }
}
pub(super) fn overlay(model: &mut CompensationState, draft: &NativeOwnerResidual) {
    if let Some(names) = &model.source_channels {
        model.residual_matrix = Some(
            names
                .iter()
                .map(|target| {
                    names
                        .iter()
                        .map(|source| draft.execution_value(&source.name, &target.name))
                        .collect()
                })
                .collect(),
        );
        model.residual_full_matrix |= draft.full_matrix;
    }
}
pub(super) fn write_local(
    control: &mut SpectralControl,
    own: &[String],
    draft: &NativeOwnerResidual,
) {
    for source in own {
        control.residual_columns.insert(
            source.clone(),
            draft
                .source_names
                .iter()
                .map(|target| (target.clone(), draft.value(source, target)))
                .collect(),
        );
    }
    if let Some(model) = &mut control.source_model {
        if let Some(names) = &model.source_channels {
            model.residual_matrix = Some(
                names
                    .iter()
                    .enumerate()
                    .map(|(i, target)| {
                        names
                            .iter()
                            .enumerate()
                            .map(|(j, source)| {
                                if own.contains(&source.name) {
                                    draft.value(&source.name, &target.name)
                                } else {
                                    f64::from(i == j)
                                }
                            })
                            .collect()
                    })
                    .collect(),
            );
            model.residual_full_matrix |= draft.full_matrix;
        }
    }
}
pub(super) fn accept_model(state: &mut CompensationSnapshot, model: Option<CompensationState>) {
    state.model = model;
    state.legacy = false;
    if let Some(control) = &mut state.spectral {
        control.pending_model = None;
        control.empty_result = state.model.is_none();
        control.needs_update = control.manual_unmix_required;
        control.status = if control.empty_result {
            FitStatus::Invalid
        } else {
            FitStatus::Valid
        };
        control.error = control
            .empty_result
            .then(|| "No active spectral sources remain for this specimen member".into());
    }
}

fn has_effective_background(model: &CompensationState) -> bool {
    model
        .spectral_background
        .as_ref()
        .is_some_and(|background| {
            background.detector_values.iter().any(|v| *v != 0.0)
                || matches!(&background.addback,
                crate::compensation::BackgroundAddback::Explicit { values }
                if values.iter().any(|v| *v != 0.0))
        })
}

impl Session {
    pub(crate) fn validate_native_control_dialog(
        &self,
        group: &SpectralSpecimen,
        sample_id: &str,
        actions: &[NativeSourceAction],
    ) -> Result<(), String> {
        let registry = registry(group)?;
        let af = crate::native_af::profile(&group.config).and_then(|p| p.control(sample_id));
        let own = if af.is_none() {
            Some(row(registry, sample_id)?)
        } else {
            None
        };
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == sample_id)
            .ok_or("Native control dialog sample is missing")?;
        let member = group
            .config
            .members
            .iter()
            .find(|m| m.sample_id == sample_id)
            .ok_or("Native control dialog sample is outside the specimen")?;
        let native = group.config.native_projection.as_ref().unwrap();
        // Empty previews validate the same acquired ownership as Apply. AF and
        // background metadata require an explicit, complete native profile.
        native.validate(&group.config)?;
        if native.af_profile.is_none()
            && (!group.config.backgrounds.is_empty()
                || group.config.sources.iter().any(|source| {
                    source.role != crate::spectral_specimen::SourceRole::Dye
                        || source.unstained_owner.is_some()
                })
                || group
                    .config
                    .members
                    .iter()
                    .any(|member| member.active_unstained_owner.is_some())
                || sample
                    .compensation_state
                    .as_ref()
                    .is_some_and(has_effective_background)
                || sample
                    .spectral_control
                    .as_ref()
                    .and_then(|control| control.source_model.as_ref())
                    .is_some_and(has_effective_background))
        {
            return Err("Native control dialog requires dye-only models without effective backgrounds or unstained sources".into());
        }
        let own_sources = af
            .map(|r| &r.af_sources)
            .unwrap_or_else(|| &own.unwrap().sources);
        let own_names: BTreeSet<_> = own_sources.iter().collect();
        if sample.original.events() == 0
            || member.assembly != MemberAssembly::Aggregate
            || member.own_sources.iter().collect::<BTreeSet<_>>() != own_names
            || (own_names.is_empty() && af.is_none())
            || !native.sources.contains_key(sample_id)
            || !native
                .rebuild
                .as_ref()
                .unwrap()
                .acquired_recipients
                .contains_key(sample_id)
            || sample
                .compensation_state
                .as_ref()
                .is_none_or(|m| !matches!(m.method.as_str(), "ls" | "wls" | "wls_event"))
            || sample
                .spectral_control
                .as_ref()
                .and_then(|c| c.source_model.as_ref())
                .is_none()
                && !own_names.is_empty()
        {
            return Err(if af.is_some() { "Native unstained dialog requires an acquired all-dyes control with an accepted model and owned AF references" } else { "Native control dialog requires an acquired single-stain control with all-dyes assembly and independent accepted/local models" }.into());
        }
        if af.is_some() {
            if !actions.is_empty() {
                return Err(
                    "Native unstained controls do not expose main or self source choices".into(),
                );
            }
            return Ok(());
        }
        let own = own.unwrap();
        let count = registry
            .controls
            .iter()
            .filter(|r| r.dye == own.dye)
            .count()
            + registry
                .libraries
                .iter()
                .filter(|r| r.dye == own.dye)
                .count();
        for action in actions {
            let selection = match action {
                NativeSourceAction::MainSource { selection, .. } => selection,
                NativeSourceAction::SelfSource {
                    sample_id: id,
                    selection,
                } => {
                    if id != sample_id {
                        return Err("Individual source choices may change only the target control's self source".into());
                    }
                    selection
                }
            };
            if descriptor(registry, selection)?.0 != own.dye || count < 2 {
                return Err("Individual source choices require multiple candidates for the target control's own dye".into());
            }
        }
        Ok(())
    }

    pub(super) fn stage_native_control_dialog(
        &self,
        old: &SpectralSpecimen,
        sample_id: &str,
        dialog: &DialogDraft,
        allow_gains: bool,
    ) -> Result<(Session, Vec<String>, Value), String> {
        let mut diagnostic = dialog.diagnostic();
        diagnostic["sample_id"] = json!(sample_id);
        if !dialog.source_changed() && !dialog.residual_changed() {
            return Ok((self.clone(), vec![], diagnostic));
        }
        let registry = registry(old)?;
        let af = crate::native_af::profile(&old.config).and_then(|p| p.control(sample_id));
        let own = if af.is_none() {
            Some(row(registry, sample_id)?)
        } else {
            None
        };
        let own_sources = af
            .map(|r| &r.af_sources)
            .unwrap_or_else(|| &own.unwrap().sources);
        let own_selected = af.map_or_else(|| own.unwrap().selected, |r| r.selected);
        let draft = &dialog.matrix;
        let self_owned = dialog.self_owned;
        let main_changed = dialog.main_changed;
        let mut config = dialog.config.clone();
        if dialog.source_changed() {
            self.require_native_source_validation_available(&config)?;
            crate::spectral_native_projection::rebuild_for_control_dialog(
                &mut config,
                allow_gains,
                sample_id,
            )?;
        }
        let removed: Vec<_> = old
            .config
            .sources
            .iter()
            .filter(|s| {
                !config
                    .sources
                    .iter()
                    .any(|n| n.source_name == s.source_name)
            })
            .map(|s| s.source_name.clone())
            .collect();
        for member in &mut config.members {
            member.disabled_sources.retain(|n| !removed.contains(n));
            member
                .overrides
                .retain(|o| !removed.contains(&o.source_name));
            member
                .residual_overrides
                .retain(|o| !removed.contains(&o.source_name));
        }
        let mut setup = self.clone();
        if dialog.source_changed() {
            // Only a source action runs global source/QC preparation. The
            // sample's residual-only Apply leaves reference metadata untouched.
            let (_, mut owner) = self.native_dialog_residuals(old, &config, &[])?;
            extend_axes(
                &mut owner,
                config.sources.iter().map(|s| s.source_name.clone()),
            );
            config.native_projection.as_mut().unwrap().owner_residual = Some(owner);
            let mut group = old.clone();
            group.config = config;
            self.refresh_native_owner_residual(&mut group);
            let mut payload = serde_json::to_value(&group.config).map_err(|e| e.to_string())?;
            payload["id"] = json!(group.id);
            setup.apply_rebuilt_native_source_dialog(payload, &BTreeMap::new())?;
        }
        let mut states: Vec<_> = setup
            .samples
            .iter()
            .map(CompensationSnapshot::from_sample)
            .collect();
        let target_index = states
            .iter()
            .position(|s| s.sample_id == sample_id)
            .unwrap();
        let mut applied_draft = draft.clone();
        if let Some(flags) = states[target_index]
            .spectral
            .as_ref()
            .and_then(|c| c.native_parameter_visibility.as_ref())
        {
            let group = setup
                .spectral_specimens
                .iter()
                .find(|g| g.id == old.id)
                .unwrap();
            let member = group
                .config
                .members
                .iter()
                .find(|m| m.sample_id == sample_id)
                .unwrap();
            crate::native_parameter_visibility::residual_masks(
                &mut applied_draft,
                member,
                Some(flags),
                states[target_index]
                    .spectral
                    .as_ref()
                    .and_then(|c| c.native_parameter_order.as_deref()),
            );
        }
        let mut target_model = states[target_index].model.clone();
        if let Some(model) = &mut target_model {
            overlay(model, &applied_draft);
        }
        if crate::native_af::profile(&old.config).is_some() {
            states[target_index]
                .spectral
                .as_mut()
                .unwrap()
                .native_accepted_residual = Some(applied_draft);
        }
        if self_owned {
            write_local(
                states[target_index].spectral.as_mut().unwrap(),
                own_sources,
                draft,
            );
        }
        if dialog.source_changed() {
            accept_model(&mut states[target_index], target_model);
        } else {
            // The subsequent residual fanout retains pending source metadata;
            // a coefficient edit does not accept pending reference changes.
            states[target_index].model = target_model;
        }
        let mut groups = setup.spectral_specimens.clone();
        let group = groups.iter_mut().find(|g| g.id == old.id).unwrap();
        // Type/reference editing is excluded from this endpoint. Native Apply
        // therefore reaches its residual-comparison operand after source setup.
        let residual_changed = self_owned && dialog.residual_changed();
        if main_changed || residual_changed {
            let mut publication = setup.clone();
            publication
                .samples
                .iter_mut()
                .find(|s| s.id == sample_id)
                .unwrap()
                .spectral_control = states[target_index].spectral.clone();
            if main_changed {
                publication.refresh_native_owner_residual(group);
            } else if own_selected {
                if group
                    .config
                    .native_projection
                    .as_ref()
                    .unwrap()
                    .owner_residual
                    .is_none()
                {
                    let (_, owner) = self.native_dialog_residuals(old, &group.config, &[])?;
                    group
                        .config
                        .native_projection
                        .as_mut()
                        .unwrap()
                        .owner_residual = Some(owner);
                }
                let owner = group
                    .config
                    .native_projection
                    .as_mut()
                    .unwrap()
                    .owner_residual
                    .as_mut()
                    .unwrap();
                copy_columns(owner, own_sources, states[target_index].spectral.as_ref());
            }
            for member in &group.config.members {
                if member.assembly != MemberAssembly::Aggregate {
                    continue;
                }
                let i = states
                    .iter()
                    .position(|s| s.sample_id == member.sample_id)
                    .unwrap();
                let model = setup.build_specimen_model(group, member, &states)?;
                if !dialog.source_changed() {
                    states[i] = setup.residual_only_snapshot(group, member, &states, model)?;
                    continue;
                }
                let full = if crate::native_af::profile(&group.config).is_some() {
                    Some(setup.native_full_member_residual(group, member, &states)?)
                } else {
                    None
                };
                accept_model(&mut states[i], model.clone());
                if let Some(full) = full {
                    states[i]
                        .spectral
                        .as_mut()
                        .unwrap()
                        .native_accepted_residual = Some(full);
                }
                if let Some(saved) = states[i]
                    .spectral
                    .as_mut()
                    .and_then(|s| s.saved_assembly.as_mut())
                {
                    saved.last_model = model;
                    saved.interrupted_publication = None;
                    saved.last_auto_update = member.auto_update;
                }
            }
        }
        setup.finish_native_parameter_apply(&mut states, &groups, &old.id)?;
        let changes: Vec<_> = states
            .into_iter()
            .zip(&self.samples)
            .filter_map(|(state, sample)| {
                (state != CompensationSnapshot::from_sample(sample)).then_some(state)
            })
            .collect();
        let mut committed = self.clone();
        committed.apply_native_dialog_metadata(&changes, &groups)?;
        if dialog.source_changed() {
            crate::spectral_library_removal::cleanup_native_plots(
                &mut committed,
                self,
                &old.id,
                &removed,
            )?;
        }
        Ok((committed, removed, diagnostic))
    }
}
