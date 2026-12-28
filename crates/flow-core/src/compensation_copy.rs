//! Copy eligibility and authority-aware ordinary paste. Direct model editing
//! remains a separate operation from pasting into a control role.
use crate::{
    auto_compensation_live::FitStatus,
    compensation::CompensationState,
    compensation_session::CompensationSnapshot,
    experiment_hierarchy::ControlBinding,
    session::{Sample, Session},
    sharing,
};
use serde_json::{json, Value};

impl Session {
    pub(crate) fn protect_copied_model(snapshot: &mut CompensationSnapshot, scope: &str) {
        // Copy accepts an entire ordinary matrix, including rows that happen
        // to equal the previous fit. Preserve the recipe as a diagnostic and
        // explicit Return-to-automatic option, never as an implicit writer.
        if let Some(plan) = &mut snapshot.auto {
            plan.manual_parameters = plan
                .input
                .controls
                .iter()
                .map(|c| c.parameter.clone())
                .collect();
        }
        // Residual-only copy intentionally retains the target reference stage,
        // including its automatic fitting preference. Full/reference copies
        // replace that stage and must not be undone by the old local recipe.
        if scope != "residual" {
            if let Some(plan) = &mut snapshot.reference {
                plan.input.auto_update = false;
                plan.needs_update = true;
                plan.pending_empty = false;
                plan.refresh_requested = false;
                plan.rebuild_only = false;
            }
        }
    }
    fn copy_control_roster<'a>(&'a self, sample: &'a Sample) -> Option<Vec<&'a Sample>> {
        if let Some(hierarchy) = &self.experiment_hierarchy {
            if let Some(node) = hierarchy
                .specimen_for(&sample.id)
                .filter(|n| n.control.is_some())
            {
                return Some(
                    self.samples
                        .iter()
                        .filter(|s| node.sample_ids.contains(&s.id))
                        .collect(),
                );
            }
        }
        if sample.compensation_control {
            return Some(vec![sample]);
        }
        self.specimen_member(&self.spectral_specimens, &sample.id)
            .filter(|(_, member)| !member.own_sources.is_empty())
            .map(|(group, _)| {
                self.samples
                    .iter()
                    .filter(|s| {
                        group
                            .config
                            .members
                            .iter()
                            .any(|m| m.sample_id == s.id && !m.own_sources.is_empty())
                    })
                    .collect()
            })
    }

    pub(crate) fn compensation_copy_error(&self, sample: &Sample) -> Option<&'static str> {
        if sample.compensation_state.is_none() {
            return Some("Source sample has no compensation model to copy");
        }
        let controls = self.copy_control_roster(sample)?;
        // Manual recipient synchronization alone is not a pending source fit.
        // Failed fits retain old models in FlowForge, so they require repair
        // before those models can be published as control results.
        Self::pending_copy_controls(&controls)
    }

    pub(crate) fn pending_copy_controls(controls: &[&Sample]) -> Option<&'static str> {
        if controls.iter().any(|s| {
            s.reference_spectra.as_ref().is_some_and(|p| {
                // A detached recipe is retained for an explicit future Apply;
                // it is not a pending fit in the current control setup.
                !p.detached_from_specimen
                    && (p.needs_update
                        || (p.status == FitStatus::Invalid && p.report["outcome"] != "empty"))
            }) || (s
                .compensation_state
                .as_ref()
                .is_none_or(|m| m.method == "compensation")
                && s.auto_compensation
                    .as_ref()
                    // Ordinary recipes cannot run while a spectral model is
                    // applied. Their held status does not invalidate that model.
                    .is_some_and(|p| p.status == FitStatus::Invalid))
        }) {
            return Some(
                "Refresh or repair all pending control references before copying compensation",
            );
        }
        None
    }

    pub(crate) fn compensation_paste_error(&self, sample: &Sample) -> Option<&'static str> {
        self.copy_control_roster(sample).map(|_| {
            "Control samples cannot receive pasted compensation; edit their control setup instead"
        })
    }

    pub(crate) fn compensation_copy_view(&self, sample: &Sample) -> Value {
        let source_error = self.compensation_copy_error(sample);
        let target_error = self.compensation_paste_error(sample);
        json!({"can_copy":source_error.is_none(),"copy_error":source_error,
            "can_receive":target_error.is_none(),"receive_error":target_error,
            "can_receive_residual":target_error.is_none() && sample.compensation_state.as_ref().is_some_and(|m| m.supports_residual()),
            "can_receive_reference":target_error.is_none() && !sample.is_only_unmixed(),
            "can_receive_full":target_error.is_none() && !sample.is_only_unmixed(),
            "reference_error":sample.is_only_unmixed().then_some("Only-unmixed input has no detector observations for reference replacement")})
    }

    pub(crate) fn copied_ordinary_link(
        &self,
        source: &Sample,
        target: &Sample,
        proposed: &CompensationState,
    ) -> Result<Option<(String, CompensationState)>, String> {
        if !target.allows_ordinary_link() {
            return Ok(None);
        }

        if proposed.method != "compensation" {
            return Ok(None);
        }
        proposed.validate(target.base_data().channels.len())?;
        target.base_data().validate()?;
        target.base_data().require_channels(&proposed.channels)?;
        let hierarchy = self.resolved_experiment_hierarchy();
        let enabled_control = |id: &str| {
            hierarchy.nodes.iter().any(|n| n.scope_enabled
            && matches!(&n.control, Some(ControlBinding::Ordinary {source_id}) if source_id == id))
        };
        let source_authority = source.compensation_source_id.as_deref().or_else(|| {
            (source.compensation_control && enabled_control(&source.id))
                .then_some(source.id.as_str())
        });
        let Some(source_authority) = source_authority.filter(|id| enabled_control(id)) else {
            return Ok(None);
        };
        let effective = hierarchy.effective_source(&target.id);
        let authority_id = if effective == Some(source_authority) {
            Some(source_authority)
        } else {
            target
                .compensation_source_id
                .as_deref()
                .filter(|id| effective == Some(*id))
        };
        let Some(authority_id) = authority_id else {
            return Ok(None);
        };
        let authority = self
            .samples
            .iter()
            .find(|s| s.id == authority_id)
            .ok_or("Compensation authority does not exist")?;
        let Some(model) = &authority.compensation_state else {
            return Ok(None);
        };
        let mapped = sharing::remap_compensation(model, authority.base_data(), target.base_data())?;
        if sharing::ordinary_models_equal(proposed, &mapped) {
            Ok(Some((authority.id.clone(), mapped)))
        } else {
            Ok(None)
        }
    }
}
