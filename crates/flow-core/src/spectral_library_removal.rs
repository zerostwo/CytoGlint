//! Local-library deletion stages configuration and dependent view cleanup before
//! the caller publishes its single compensation transaction.
use crate::{
    session::Session,
    spectral_specimen::{
        MemberAssembly, ResidualSelection, SourceRole, SourceSelection, SpecimenConfig,
        UnstainedOwner,
    },
};
use std::collections::HashSet;

pub(crate) fn remove_local_library(
    config: &mut SpecimenConfig,
    setup_id: &str,
) -> Result<Vec<String>, String> {
    let resolved = crate::spectral_native_selection::resolve_library_removal(config, setup_id)?;
    let setup_id = resolved.as_str();
    let original_sources: Vec<_> = config
        .sources
        .iter()
        .map(|s| s.source_name.clone())
        .collect();
    if config.native_projection.is_some() {
        crate::spectral_native_selection::prepare_library_removal(config, setup_id)?;
    }
    let mut deleted = HashSet::from([setup_id.to_string()]);
    if let Some(native) = &config.native_projection {
        if let Some(group) = native.library_groups.get(setup_id) {
            deleted.extend(
                native
                    .library_groups
                    .iter()
                    .filter(|(_, id)| *id == group)
                    .map(|(id, _)| id.clone()),
            );
        }
    }
    if !config.local_library.iter().any(|l| l.setup_id == setup_id) {
        return Err("Local library snapshot does not exist".into());
    }
    let removed_selection = |selection: &SourceSelection| {
        matches!(selection,
        SourceSelection::Library { setup_id } if deleted.contains(setup_id))
    };
    if config
        .sources
        .iter()
        .any(|s| s.role == SourceRole::Af && removed_selection(&s.selection))
    {
        return Err(
            "Remove or replace selected AF source before deleting its library owner".into(),
        );
    }
    let native_rebuild = config.native_projection.is_some();
    config
        .local_library
        .retain(|l| !deleted.contains(&l.setup_id));
    if let Some(native) = &mut config.native_projection {
        native.libraries.retain(|id, _| !deleted.contains(id));
        native.library_groups.retain(|id, _| !deleted.contains(id));
        // Explicit source-dialog Apply rebuilds all selected spectra; unlike
        // document hydration it must not preserve any loaded owner/library row.
        native.saved_library_sources.clear();
    }
    if let Some(automatic) = config
        .calibration_workflow
        .as_mut()
        .and_then(|w| w.automatic_basis.as_mut())
    {
        automatic.libraries.retain(|id| !deleted.contains(id));
    }
    let mut removed = Vec::new();
    for source in &mut config.sources {
        if native_rebuild && matches!(source.selection, SourceSelection::OwnerBaseline) {
            removed.push(source.source_name.clone());
            continue;
        }
        if !removed_selection(&source.selection) {
            continue;
        }
        let replacement = config
            .members
            .iter()
            .find(|m| m.own_sources.contains(&source.source_name))
            .map(|m| SourceSelection::Control {
                sample_id: m.sample_id.clone(),
            })
            .or_else(|| {
                config
                    .local_library
                    .iter()
                    .find(|l| {
                        l.entry.role == "dye"
                            && l.entry
                                .spectra
                                .iter()
                                .any(|s| s.source.name == source.source_name)
                    })
                    .map(|l| SourceSelection::Library {
                        setup_id: l.setup_id.clone(),
                    })
            });
        match replacement {
            Some(selection) => source.selection = selection,
            None => removed.push(source.source_name.clone()),
        }
    }
    config.sources.retain(|s| !removed.contains(&s.source_name));
    if native_rebuild {
        crate::spectral_native_projection::rebuild_after_library_removal(config)?;
    }
    let removed: Vec<_> = original_sources
        .into_iter()
        .filter(|name| !config.sources.iter().any(|s| &s.source_name == name))
        .collect();
    for member in &mut config.members {
        let removed_self: Vec<_> = member
            .overrides
            .iter()
            .filter(|o| removed_selection(&o.selection))
            .map(|o| o.source_name.clone())
            .collect();
        // Native CompSetup ownership is independent of the current owner output
        // domain. In particular local-only controls keep their raw dye model.
        if !native_rebuild {
            member.own_sources.retain(|name| !removed.contains(name));
        }
        member
            .disabled_sources
            .retain(|name| !removed.contains(name));
        member
            .overrides
            .retain(|o| !removed.contains(&o.source_name) && !removed_selection(&o.selection));
        member.residual_overrides.retain(|o| {
            !removed.contains(&o.source_name)
                && !(native_rebuild
                    && removed_self.contains(&o.source_name)
                    && matches!(o.selection, ResidualSelection::Identity))
        });
        if matches!(&member.active_unstained_owner, Some(UnstainedOwner::Library { setup_id }) if deleted.contains(setup_id))
        {
            let automatic =
                member.background_policy() == crate::spectral_choices::BackgroundPolicy::Automatic;
            member.active_unstained_owner = None;
            if !automatic {
                member.background_policy = Some(crate::spectral_choices::BackgroundPolicy::None);
            }
        }
    }
    Ok(removed)
}

/// Native all-dyes publication deletes ordinary dye plots whose parameter no
/// longer exists. Control-marked plots and local-only members remain intact.
pub(crate) fn cleanup_native_plots(
    session: &mut Session,
    before: &Session,
    specimen_id: &str,
    removed: &[String],
) -> Result<(), String> {
    let group = session
        .spectral_specimens
        .iter()
        .find(|g| g.id == specimen_id)
        .ok_or("Spectral specimen does not exist")?;
    if group.config.native_projection.is_none() {
        return Ok(());
    }
    let members: HashSet<_> = group
        .config
        .members
        .iter()
        .filter(|m| m.assembly == MemberAssembly::Aggregate)
        .map(|m| m.sample_id.clone())
        .collect();
    let mut edits = Vec::new();
    for sample in session
        .samples
        .iter_mut()
        .filter(|s| members.contains(&s.id))
    {
        let old = before
            .samples
            .iter()
            .find(|s| s.id == sample.id)
            .ok_or("Control sample no longer exists")?;
        let current_outputs: HashSet<_> = sample
            .compensation_state
            .as_ref()
            .and_then(|model| model.source_channels.as_ref())
            .into_iter()
            .flatten()
            .map(|channel| channel.name.as_str())
            .collect();
        let derived: HashSet<_> = sample
            .declared_spectral_channels
            .iter()
            .chain(old.declared_spectral_channels.iter())
            .chain(
                old.compensation_state
                    .as_ref()
                    .and_then(|model| model.source_channels.as_ref())
                    .into_iter()
                    .flatten(),
            )
            .map(|channel| channel.name.as_str())
            .chain(removed.iter().map(String::as_str))
            .collect();
        let unavailable_dye = |name: &str| {
            derived.contains(name)
                && sample.native_parameter_visibility().map_or_else(
                    || !current_outputs.contains(name),
                    |flags| flags.get(name).is_none_or(|p| !p.available),
                )
                && !sample
                    .original
                    .channels
                    .iter()
                    .any(|channel| channel.name == name)
        };
        let to_delete: HashSet<_> = sample
            .plots
            .iter()
            .filter(|p| {
                let axes: &[usize] = if p.kind == "histogram" {
                    std::slice::from_ref(&p.settings.x)
                } else if p.kind == "spectrum" {
                    &[]
                } else {
                    &[p.settings.x, p.settings.y]
                };
                !crate::control_gates::protected_plot(sample, &p.id)
                    && axes.iter().any(|i| {
                        sample
                            .data()
                            .channels
                            .get(*i)
                            .is_some_and(|c| unavailable_dye(&c.name))
                    })
            })
            .map(|p| p.id.clone())
            .collect();
        if to_delete.is_empty() {
            continue;
        }
        let owned = sample
            .gates
            .iter()
            .filter(|g| g.owner_plot_id().is_some_and(|id| to_delete.contains(id)))
            .map(|g| g.id.clone())
            .collect();
        let removed_gates = crate::plots::removed_with_legacy(&sample.gates, owned);
        if removed_gates
            .iter()
            .any(|id| !crate::control_gates::gate_permissions(sample, id).1)
        {
            return Err("Native library removal would delete a protected control gate".into());
        }
        sample.gates.retain(|g| !removed_gates.contains(&g.id));
        sample.plots.retain(|p| !to_delete.contains(&p.id));
        crate::plots::reset_removed_references(&mut sample.plots, &removed_gates);
        sample.plots.sort_by_key(|p| p.order);
        for (i, p) in sample.plots.iter_mut().enumerate() {
            p.order = i;
        }
        crate::plots::next_active(&sample.plots, &mut sample.active_plot_id);
        if sample
            .selected_gate
            .as_ref()
            .is_some_and(|id| removed_gates.contains(id))
        {
            sample.selected_gate = None;
        }
        crate::plots::synchronize_dynamic(&mut sample.gates, &sample.plots)?;
        sample.sync_active_plot_aliases();
        crate::plots::validate_metadata(
            sample.data(),
            &sample.gates,
            &sample.plots,
            sample.active_plot_id.as_deref(),
        )?;
        if let Some(edit) =
            crate::control_metadata_history::ControlMetadataEdit::capture(old, sample)
        {
            edits.push(edit);
        }
    }
    if !edits.is_empty() {
        let transaction = session
            .compensation_history
            .last_mut()
            .ok_or("Native library removal has no compensation transaction")?;
        // These deltas include the matrix-induced axis changes; replay them once.
        transaction
            .axis_edits
            .retain(|edit| !edits.iter().any(|e| e.sample_id == edit.sample_id));
        transaction.control_edits.extend(edits);
    }
    Ok(())
}
