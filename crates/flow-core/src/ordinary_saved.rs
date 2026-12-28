//! Source-independent hydration of explicitly saved ordinary compensation state.
//! This API never fits populations or changes immutable event observations.
use crate::{
    auto_compensation_live::FitStatus,
    experiment_hierarchy::ExperimentHierarchy,
    ordinary_control_ownership::{owned_parameters, NamedOrdinaryMatrix},
    ordinary_specimen::{OrdinaryControlState, OrdinarySpecimen, OrdinarySpecimenReference},
    session::{Sample, Session},
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub(crate) const POPULATIONS_REQUIRED: &str =
    "Configure actual control populations before recalculating saved ordinary compensation";

pub(crate) const LINK_INELIGIBLE: &str =
    "Saved acquisition is not eligible for live ordinary compensation linking";

pub(crate) fn has_link_eligibility_policy(provenance: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(provenance)
        .is_ok_and(|value| value.get("ordinary_link_eligibility").is_some())
}

impl Sample {
    pub(crate) fn has_ordinary_link_policy(&self) -> bool {
        self.original
            .metadata
            .get("$FLOWFORGE_NCF_SNAPSHOT")
            .is_some_and(|value| has_link_eligibility_policy(value))
    }

    /// Persistent acquisition restrictions remain independent of mutable control
    /// roles and hierarchy. Older inputs without a policy retain their behavior.
    pub fn allows_ordinary_link(&self) -> bool {
        let Some(text) = self.original.metadata.get("$FLOWFORGE_NCF_SNAPSHOT") else {
            return true;
        };
        let Ok(provenance) = serde_json::from_str::<serde_json::Value>(text) else {
            return false;
        };
        let Some(policy) = provenance.get("ordinary_link_eligibility") else {
            return true;
        };
        policy.get("status").and_then(serde_json::Value::as_str) == Some("eligible")
            && policy
                .get("reasons")
                .and_then(serde_json::Value::as_array)
                .is_some_and(|reasons| reasons.iter().all(serde_json::Value::is_string))
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedOrdinaryRegistry {
    pub hierarchy: ExperimentHierarchy,
    pub specimens: Vec<OrdinarySpecimen>,
    pub donors: Vec<SavedOrdinaryDonor>,
    pub recipients: Vec<SavedOrdinaryRecipient>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedOrdinaryDonor {
    pub sample_id: String,
    pub applied: NamedOrdinaryMatrix,
    /// An explicitly absent saved automatic matrix initializes from applied.
    pub automatic: Option<NamedOrdinaryMatrix>,
    pub manual: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedOrdinaryRecipient {
    pub sample_id: String,
    pub specimen_id: String,
    pub applied: NamedOrdinaryMatrix,
}

impl Session {
    /// Atomically replace the ordinary registry/hierarchy with supplied saved
    /// states. Existing ordinary associations are released; unrelated models,
    /// raw observations, and other analysis ownership are preserved. The entire
    /// transition is undoable. All supplied donors/recipients must exist already.
    pub fn install_saved_ordinary_registry(
        &mut self,
        registry: SavedOrdinaryRegistry,
    ) -> Result<(), String> {
        let mut draft = self.clone();
        let mut states = self.ordinary_candidates(&[]);
        for state in &mut states {
            state.ordinary_control = None;
            state.ordinary_source = None;
        }
        let expected: Vec<_> = registry
            .specimens
            .iter()
            .flat_map(|g| g.config.controls.iter().map(move |c| (g, c)))
            .collect();
        let expected_ids: HashSet<_> = expected.iter().map(|(_, c)| c.sample_id.as_str()).collect();
        if expected.len() != expected_ids.len() || registry.donors.len() != expected.len() {
            return Err("Saved ordinary donors must match the registry exactly".into());
        }
        for group in &registry.specimens {
            if group
                .saved_baseline
                .as_ref()
                .is_none_or(|saved| saved.populations_configured)
            {
                return Err(
                    "Saved ordinary hydration requires saved baselines without fitted populations"
                        .into(),
                );
            }
        }
        let mut seen = HashSet::new();
        for donor in &registry.donors {
            if !seen.insert(donor.sample_id.as_str()) {
                return Err("Saved ordinary donor samples must be unique".into());
            }
            let (group, control) = expected
                .iter()
                .find(|(_, c)| c.sample_id == donor.sample_id)
                .ok_or("Saved ordinary donors must match the registry exactly")?;
            let sample = self
                .samples
                .iter()
                .find(|s| s.id == donor.sample_id)
                .ok_or("Saved ordinary donor sample does not exist")?;
            let state = states
                .iter_mut()
                .find(|s| s.sample_id == donor.sample_id)
                .unwrap();
            let automatic = donor
                .automatic
                .clone()
                .unwrap_or_else(|| donor.applied.clone());
            let model = donor.applied.to_sample_model(sample.base_data())?;
            automatic.to_sample_model(sample.base_data())?;
            state.model = Some(model);
            state.ordinary_control = Some(OrdinaryControlState {
                specimen_id: group.id.clone(),
                parameter: control.parameter.clone(),
                owned_parameters: owned_parameters(
                    &control.parameter,
                    &donor.applied.parameters,
                    &group.parameters,
                )?,
                automatic_model: Some(automatic),
                manual: donor.manual,
                status: FitStatus::Valid,
                error: None,
                // A saved model is not evidence of a population fit.
                report: serde_json::Value::Null,
            });
        }
        draft.ordinary_specimens = registry.specimens.clone();
        for recipient in &registry.recipients {
            if !seen.insert(recipient.sample_id.as_str()) {
                return Err(
                    "Saved ordinary recipients must be unique and separate from donors".into(),
                );
            }
            let group = registry
                .specimens
                .iter()
                .find(|g| g.id == recipient.specimen_id)
                .ok_or("Saved ordinary recipient specimen does not exist")?;
            let sample = self
                .samples
                .iter()
                .find(|s| s.id == recipient.sample_id)
                .ok_or("Saved ordinary recipient sample does not exist")?;
            let last_source = draft.ordinary_matrices(group, &states, false)?;
            let state = states
                .iter_mut()
                .find(|s| s.sample_id == recipient.sample_id)
                .unwrap();
            state.model = Some(recipient.applied.to_sample_model(sample.base_data())?);
            state.ordinary_source = Some(OrdinarySpecimenReference {
                specimen_id: group.id.clone(),
                last_source: Some(last_source),
            });
        }
        // Work on a private Session so even a late cache/view validation failure
        // cannot modify the caller's history or accepted models.
        let states = self.normalized_hierarchy_states(&registry.hierarchy, &states, false);
        let mut committed = self.clone();
        committed.apply_compensation_transaction(
            &states,
            true,
            &self.spectral_specimens,
            &self.spectral_library,
            Some(&registry.hierarchy),
            &registry.specimens,
            None,
        )?;
        committed.view()?;
        *self = committed;
        Ok(())
    }
}
