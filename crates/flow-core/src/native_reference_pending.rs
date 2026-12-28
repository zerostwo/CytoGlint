//! Mutable native reference work, separate from numerical assembly/publication.
//! Original NCF metadata is provenance, never the current value after an edit.
use crate::ncf_saved_state::SavedField;
use crate::{session::Session, spectral_specimen::SpecimenConfig};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeReferencePending {
    pub need_manual_update: bool,
    pub need_manual_validate: bool,
    pub manual_validate_parameters: SavedField<Vec<String>>,
}

/// Native source synchronization validates selected controls and unselected
/// ordinary controls used by any same-dye self choice. Unselected unstained
/// controls do not take that branch. Selection is by native ID, not UI name.
pub(crate) fn validation_participants(config: &SpecimenConfig) -> Vec<String> {
    let Some(native) = &config.native_projection else {
        return vec![];
    };
    let Some(registry) = native
        .rebuild
        .as_ref()
        .and_then(|r| r.source_registry.as_ref())
    else {
        return vec![];
    };
    let mut participants = control_validation_participants(registry);
    if let Some(profile) = &native.af_profile {
        participants.extend(
            profile
                .unstained_controls
                .iter()
                .filter(|r| r.selected)
                .map(|r| r.sample_id.clone()),
        );
    }
    participants
}

fn control_validation_participants(
    registry: &crate::spectral_native_selection::NativeSpectralSourceRegistry,
) -> Vec<String> {
    registry
        .controls
        .iter()
        .filter(|row| {
            row.selected
                || registry.controls.iter().any(|other| {
                    other.dye == row.dye && other.selected_self_native_id == Some(row.native_id)
                })
        })
        .map(|row| row.sample_id.clone())
        .collect()
}

impl Session {
    pub(crate) fn require_native_source_validation_available(
        &self,
        config: &SpecimenConfig,
    ) -> Result<(), String> {
        let pending = |id: &str| {
            self.samples
                .iter()
                .find(|s| s.id == id)
                .and_then(|s| s.spectral_control.as_ref())
                .and_then(|c| c.native_reference_pending.as_ref())
                .is_some_and(|p| p.need_manual_validate)
        };
        if let Some(native) = &config.native_projection {
            let registry = native
                .rebuild
                .as_ref()
                .and_then(|r| r.source_registry.as_ref());
            if let Some(registry) = registry {
                for row in registry
                    .controls
                    .iter()
                    .filter(|row| !row.selected && pending(&row.sample_id))
                {
                    if registry.controls.iter().any(|other| {
                        other.dye == row.dye && other.selected_self_native_id.is_none()
                    }) {
                        return Err("Native local validation participation is unknown because this project lacks raw self-source IDs; restore the original NCF or explicitly set self sources".into());
                    }
                }
            } else if config.members.iter().any(|m| pending(&m.sample_id)) {
                return Err(
                    "Native local validation participation requires the original source registry"
                        .into(),
                );
            }
        }
        for id in validation_participants(config) {
            if self
                .samples
                .iter()
                .find(|s| s.id == id)
                .and_then(|s| s.spectral_control.as_ref())
                .and_then(|c| c.native_reference_pending.as_ref())
                .is_some_and(|p| p.need_manual_validate)
            {
                return Err("Native source change requires local reference validation; the complete native local matrix and parameter context is not yet available".into());
            }
        }
        Ok(())
    }
}

impl NativeReferencePending {
    pub fn has_reference_work(&self) -> bool {
        self.need_manual_update || self.need_manual_validate
    }

    pub fn validate(&self) -> Result<(), String> {
        if let SavedField::Decoded { value } = &self.manual_validate_parameters {
            if value.len() > crate::model::MAX_CHANNELS
                || value.iter().any(|name| name.len() > 4096)
            {
                return Err("Native manual validation parameters exceed supported bounds".into());
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spectral_native_selection::NativeSpectralSourceRegistry;
    use serde_json::json;

    #[test]
    fn participants_use_raw_ids_including_duplicates_not_effective_fallbacks() {
        let row = |id: i32, sample: &str, raw: Option<i32>, selected: bool| {
            json!({
                "native_id":id,"sample_id":sample,"dye":"D","source_name":sample,
                "selected":selected,"sources":["D-H"],"selected_self_native_id":raw
            })
        };
        let registry: NativeSpectralSourceRegistry = serde_json::from_value(json!({
            "controls":[row(1,"unused",Some(999),false),row(2,"first",Some(2),false),
                row(2,"duplicate",Some(999),false),row(3,"selected",None,true)],
            "sample_order":["unused","first","duplicate","selected"],"libraries":[]
        }))
        .unwrap();
        assert_eq!(
            control_validation_participants(&registry),
            vec!["first", "duplicate", "selected"]
        );
        let mut unknown = registry;
        unknown.controls[1].selected_self_native_id = None;
        assert_eq!(control_validation_participants(&unknown), vec!["selected"]);
    }
}
