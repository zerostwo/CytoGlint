//! Hydration of independent saved spectral owner, local and accepted models.
//! No population fitting or implicit owner-to-member publication occurs here.
use crate::{
    auto_compensation_live::FitStatus,
    compensation::{BackgroundAddback, CompensationState},
    experiment_hierarchy::ExperimentHierarchy,
    session::Session,
    spectral_specimen::{SourceSelection, SpecimenConfig, SpectralControl, SpectralSpecimen},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedSpectralBaseline {
    /// Detector row/channel indices are exactly 0..config.detectors.len().
    /// The full named residual is retained even when some outputs are disabled.
    pub model: CompensationState,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedSpectralAssembly {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interrupted_publication: Option<SavedSpectralPublication>,
    pub last_auto_update: bool,
    /// Last *assembled* value, independent of accepted and pending member state.
    /// An unchanged assembly must not publish merely because a project reopened.
    pub last_model: Option<CompensationState>,
}

/// A transient failed assembly must not discard a previously pending result or
/// turn an intentionally retained accepted model into a new publication.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedSpectralPublication {
    pub pending_model: Option<CompensationState>,
    pub empty_result: bool,
    pub needs_update: bool,
    pub status: FitStatus,
    pub error: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedSpectralRegistry {
    pub hierarchy: ExperimentHierarchy,
    pub specimens: Vec<SpectralSpecimen>,
    pub members: Vec<SavedSpectralMember>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedSpectralMember {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_reference_pending: Option<crate::native_reference_pending::NativeReferencePending>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub manual_unmix_required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_parameter_order: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_parameter_visibility:
        Option<crate::native_parameter_visibility::NativeParameterVisibilityMap>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_accepted_residual: Option<crate::native_owner_residual::NativeOwnerResidual>,
    pub sample_id: String,
    /// Accepted saved model, after any independently established native load trigger.
    pub applied: Option<CompensationState>,
    /// Independent local source model; never inferred from accepted state here.
    pub local_source: Option<CompensationState>,
    pub residual_columns: BTreeMap<String, BTreeMap<String, f64>>,
}

pub(crate) fn normalization_index(model: &CompensationState, col: usize) -> Option<usize> {
    if let Some(background) = &model.spectral_background {
        if let BackgroundAddback::SourceWorkflow {
            normalization_indices,
        } = &background.addback
        {
            return normalization_indices[col];
        }
    }
    model
        .matrix
        .iter()
        .enumerate()
        .max_by(|(ia, a), (ib, b)| a[col].total_cmp(&b[col]).then_with(|| ib.cmp(ia)))
        .map(|(i, _)| i)
}

pub(crate) fn validate_baseline(cfg: &SpecimenConfig) -> Result<(), String> {
    let Some(saved) = &cfg.saved_baseline else {
        return Ok(());
    };
    let model = &saved.model;
    model.validate(cfg.detectors.len())?;
    if model.channels != (0..cfg.detectors.len()).collect::<Vec<_>>()
        || !matches!(model.method.as_str(), "ls" | "wls" | "wls_event")
        || model.source_channels.is_none()
    {
        return Err("Saved owner baseline must use named spectral outputs and the canonical detector domain".into());
    }
    if cfg.calibration_workflow.is_some() || cfg.target_calibration.is_some() {
        return Err("Saved owner baseline must be projected to its common acquisition context before hydration".into());
    }
    if crate::native_af::profile(cfg).is_none()
        && model
            .spectral_background
            .as_ref()
            .is_some_and(|b| matches!(b.addback, BackgroundAddback::Explicit { .. }))
    {
        return Err(
            "Saved owner baseline currently requires source-workflow background addback".into(),
        );
    }
    if crate::native_af::profile(cfg).is_none()
        && cfg.sources.iter().any(|s| {
            matches!(s.selection, SourceSelection::OwnerBaseline)
                && s.role != crate::spectral_specimen::SourceRole::Dye
        })
    {
        return Err("Saved owner AF columns require explicit unstained ownership; baseline-only AF hydration is unsupported".into());
    }
    Ok(())
}

impl Session {
    /// Replace the spectral registry atomically and undoably. Input models must
    /// already be projected to their declared detector domains. Saved members
    /// are not fitted, published or given pending candidates during installation.
    pub fn install_saved_spectral_registry(
        &mut self,
        registry: SavedSpectralRegistry,
    ) -> Result<(), String> {
        let mut states = self.ordinary_candidates(&[]);
        for state in &mut states {
            if state.spectral.take().is_some() {
                Self::pause_detached_recipe(state);
            }
        }
        let expected: Vec<_> = registry
            .specimens
            .iter()
            .flat_map(|g| g.config.members.iter().map(move |m| (g, m)))
            .collect();
        let expected_ids: HashSet<_> = expected.iter().map(|(_, m)| m.sample_id.as_str()).collect();
        if expected.len() != expected_ids.len() || registry.members.len() != expected.len() {
            return Err("Saved spectral members must match the registry exactly".into());
        }
        if registry
            .specimens
            .iter()
            .any(|g| g.config.saved_baseline.is_none())
        {
            return Err("Saved spectral hydration requires an explicit owner baseline".into());
        }
        let mut seen = HashSet::new();
        for member in &registry.members {
            if !seen.insert(&member.sample_id) {
                return Err("Duplicate saved spectral member".into());
            }
            let (group, member_config) = expected
                .iter()
                .find(|(_, m)| m.sample_id == member.sample_id)
                .ok_or("Unexpected saved spectral member")?;
            let state = states
                .iter_mut()
                .find(|s| s.sample_id == member.sample_id)
                .ok_or("Saved spectral member sample does not exist")?;
            // Saved numbers do not authorize executing a pre-existing fitting plan.
            if state.reference.is_some()
                || state.auto.is_some()
                || state.ordinary_control.is_some()
                || state.ordinary_source.is_some()
            {
                return Err("Saved spectral hydration cannot replace an existing fitting plan or ordinary ownership".into());
            }
            state.model = member.applied.clone();
            state.legacy = false;
            state.spectral = Some(SpectralControl {
                native_parameter_order: member.native_parameter_order.clone(),
                native_source_publication: false,
                native_parameter_visibility: member.native_parameter_visibility.clone(),
                native_accepted_residual: member.native_accepted_residual.clone(),
                native_reference_pending: member.native_reference_pending.clone(),
                manual_unmix_required: member.manual_unmix_required,
                saved_assembly: Some(SavedSpectralAssembly {
                    last_model: None,
                    interrupted_publication: None,
                    last_auto_update: member_config.auto_update,
                }),
                specimen_id: group.id.clone(),
                source_model: member.local_source.clone(),
                residual_columns: member.residual_columns.clone(),
                pending_model: None,
                empty_result: false,
                needs_update: false,
                status: FitStatus::Valid,
                error: None,
            });
        }
        let states = self.normalized_hierarchy_states(&registry.hierarchy, &states, false);
        let mut states = states;
        self.validate_spectral_specimens(&registry.specimens, &states)?;
        for (group, member) in expected {
            let last_model = self.build_specimen_model(group, member, &states)?;
            states
                .iter_mut()
                .find(|s| s.sample_id == member.sample_id)
                .unwrap()
                .spectral
                .as_mut()
                .unwrap()
                .saved_assembly
                .as_mut()
                .unwrap()
                .last_model = last_model;
        }
        let mut committed = self.clone();
        committed.apply_compensation_transaction(
            &states,
            true,
            &registry.specimens,
            &self.spectral_library,
            Some(&registry.hierarchy),
            &self.ordinary_specimens,
            None,
        )?;
        committed.view()?;
        *self = committed;
        Ok(())
    }
}

/// Also recognizes detached frozen owner options, which can outlive a registry.
pub(crate) fn has_owner_baseline_selection(value: &serde_json::Value) -> bool {
    match value {
        serde_json::Value::Object(map) => {
            map.get("kind").and_then(serde_json::Value::as_str) == Some("owner_baseline")
                || map.values().any(has_owner_baseline_selection)
        }
        serde_json::Value::Array(rows) => rows.iter().any(has_owner_baseline_selection),
        _ => false,
    }
}
