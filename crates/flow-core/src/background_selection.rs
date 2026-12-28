//! Background population identity is distinct from single-stain negatives.
use crate::session::Sample;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BackgroundPopulationMode {
    #[default]
    Gate,
    ControlMain,
}
impl BackgroundPopulationMode {
    pub(crate) fn is_gate(&self) -> bool {
        *self == Self::Gate
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BackgroundSelection {
    pub sample_id: String,
    #[serde(deserialize_with = "required_gate_id")]
    pub gate_id: Option<String>,
    #[serde(default, skip_serializing_if = "BackgroundPopulationMode::is_gate")]
    pub mode: BackgroundPopulationMode,
}
fn required_gate_id<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Option::<String>::deserialize(d)
}
impl BackgroundSelection {
    pub(crate) fn validate(&self) -> Result<(), String> {
        // Legacy inactive gate drafts may retain empty strings. Population
        // existence/nonempty identity is checked when that explicit gate is used.
        if match self.mode {
            BackgroundPopulationMode::Gate => self.gate_id.is_none(),
            BackgroundPopulationMode::ControlMain => {
                self.sample_id.is_empty() || self.gate_id.is_some()
            }
        } {
            return Err("Background population mode and gate selection disagree".into());
        }
        Ok(())
    }
    pub(crate) fn resolved_gate<'a>(
        &'a self,
        sample: &'a Sample,
    ) -> Result<Option<&'a str>, String> {
        self.validate()?;
        if self.mode.is_gate() {
            return Ok(self.gate_id.as_deref());
        }
        Ok(sample.control_gate_groups.iter().find_map(|group| {
            group.scatter_channels.as_ref()?;
            let id = group.main_gate_id.as_deref()?;
            sample
                .gates
                .iter()
                .find(|gate| {
                    gate.id == id
                        && gate.name == "Main"
                        && gate
                            .geometry()
                            .is_some_and(|g| g.owner_plot_id.as_ref() == group.plot_ids.first())
                })
                .map(|gate| gate.id.as_str())
        }))
    }
}
