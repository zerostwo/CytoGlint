//! Saved native display flags, independent of reference and residual execution.
use crate::{
    session::{Sample, Session},
    spectral_specimen::{SourceRole, SpecimenConfig, SpecimenMember},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeParameterVisibility {
    pub available: bool,
    pub skip: bool,
}
pub type NativeParameterVisibilityMap = BTreeMap<String, NativeParameterVisibility>;

pub(crate) fn validate(flags: &NativeParameterVisibilityMap) -> Result<(), String> {
    if flags.len() > 1024
        || flags
            .keys()
            .any(|name| name.is_empty() || name.len() > 1024 || name.contains('\0'))
    {
        return Err("Invalid native parameter visibility identities".into());
    }
    Ok(())
}

pub(crate) fn validate_order(
    flags: &NativeParameterVisibilityMap,
    order: Option<&[String]>,
) -> Result<(), String> {
    validate(flags)?;
    let order = order.ok_or("Native parameter visibility requires its saved parameter order")?;
    if order.len() != flags.len()
        || order
            .iter()
            .collect::<std::collections::BTreeSet<_>>()
            .len()
            != order.len()
        || order.iter().any(|n| !flags.contains_key(n))
    {
        return Err("Native parameter order differs from its visibility identities".into());
    }
    Ok(())
}

pub(crate) fn generated(
    config: &SpecimenConfig,
    member: &SpecimenMember,
) -> NativeParameterVisibilityMap {
    let no_unstained = config
        .native_projection
        .as_ref()
        .is_none_or(|n| n.owner_reference.unstained_controls.is_empty());
    config
        .sources
        .iter()
        .map(|source| {
            let available = source.role != SourceRole::Af
                || no_unstained
                || source.unstained_owner.is_none()
                || source.unstained_owner == member.active_unstained_owner;
            (
                source.source_name.clone(),
                NativeParameterVisibility {
                    available,
                    skip: false,
                },
            )
        })
        .collect()
}
impl Sample {
    pub(crate) fn native_parameter_visibility(&self) -> Option<&NativeParameterVisibilityMap> {
        self.spectral_control
            .as_ref()
            .and_then(|c| c.native_parameter_visibility.as_ref())
            .or_else(|| {
                self.native_residual_snapshot
                    .as_ref()
                    .and_then(|s| s.parameter_visibility.as_ref())
            })
    }
    pub(crate) fn native_parameter_order(&self) -> Option<&[String]> {
        self.spectral_control
            .as_ref()
            .and_then(|c| c.native_parameter_order.as_deref())
            .or_else(|| {
                self.native_residual_snapshot
                    .as_ref()
                    .and_then(|s| s.native_parameter_order.as_deref())
            })
    }
    pub(crate) fn native_dye_visible(&self, name: &str) -> bool {
        self.native_parameter_visibility()
            .is_none_or(|flags| flags.get(name).is_some_and(|f| f.available && !f.skip))
    }
    pub(crate) fn native_plot_axis_available(&self, index: usize) -> bool {
        index < self.base_data().channels.len()
            || self.data().channels.get(index).is_some_and(|c| {
                self.native_parameter_visibility()
                    .is_none_or(|flags| flags.get(&c.name).is_some_and(|f| f.available))
            })
    }
    pub(crate) fn native_channel_selectable(&self, index: usize) -> bool {
        index < self.base_data().channels.len()
            || self
                .data()
                .channels
                .get(index)
                .is_some_and(|c| self.native_dye_visible(&c.name))
    }
    pub(crate) fn native_hidden_channel_indices(&self) -> Vec<usize> {
        (self.base_data().channels.len()..self.data().channels.len())
            .filter(|i| !self.native_channel_selectable(*i))
            .collect()
    }
}
impl Session {
    /// Regenerated current parameter metadata; independent of manual accepted
    /// numerical domains and of separately saved residual execution masks.
    pub fn generated_native_parameter_visibility(
        &self,
        sample_id: &str,
    ) -> Result<Option<NativeParameterVisibilityMap>, String> {
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == sample_id)
            .ok_or("Sample does not exist")?;
        if sample.native_parameter_visibility().is_none() {
            return Ok(None);
        }
        let (group, member) = self
            .spectral_specimens
            .iter()
            .find_map(|g| {
                g.config
                    .members
                    .iter()
                    .find(|m| m.sample_id == sample_id)
                    .map(|m| (g, m))
            })
            .ok_or("Native parameter visibility requires spectral membership")?;
        Ok(Some(generated(&group.config, member)))
    }
}

pub(crate) fn residual_masks(
    residual: &mut crate::native_owner_residual::NativeOwnerResidual,
    member: &SpecimenMember,
    flags: Option<&NativeParameterVisibilityMap>,
    parameter_order: Option<&[String]>,
) {
    if let Some(order) = parameter_order {
        residual.adapt_parameter_domain(
            order
                .iter()
                .filter(|n| residual.source_names.contains(n))
                .cloned()
                .collect(),
        );
    }
    residual.disabled_parameters = residual
        .source_names
        .iter()
        .filter(|name| member.disabled_sources.contains(name))
        .cloned()
        .collect();
    residual.hidden_parameters = residual
        .source_names
        .iter()
        .filter(|name| flags.is_some_and(|f| f.get(*name).is_some_and(|p| !p.available)))
        .cloned()
        .collect();
}

impl Session {
    pub(crate) fn finish_native_parameter_apply(
        &self,
        states: &mut [crate::compensation_session::CompensationSnapshot],
        groups: &[crate::spectral_specimen::SpectralSpecimen],
        specimen_id: &str,
    ) -> Result<(), String> {
        for group in groups.iter().filter(|g| g.id == specimen_id) {
            for member in &group.config.members {
                let Some(state) = states.iter_mut().find(|s| s.sample_id == member.sample_id)
                else {
                    continue;
                };
                let Some(flags) = state
                    .spectral
                    .as_mut()
                    .and_then(|c| c.native_parameter_visibility.as_mut())
                else {
                    continue;
                };
                let generated = generated(&group.config, member);
                for (name, flags) in flags {
                    flags.available = generated.get(name).is_some_and(|v| v.available);
                }
            }
        }
        // Native Apply may leave old masks together with refreshed Available.
        // Mark the new canonical assembly as observed, without publishing it.
        for group in groups.iter().filter(|g| g.id == specimen_id) {
            for member in &group.config.members {
                let Some(index) = states.iter().position(|s| s.sample_id == member.sample_id)
                else {
                    continue;
                };
                if states[index]
                    .spectral
                    .as_ref()
                    .is_none_or(|c| c.native_parameter_visibility.is_none())
                {
                    continue;
                }
                let canonical = self.build_specimen_model(group, member, states)?;
                if let Some(saved) = states[index]
                    .spectral
                    .as_mut()
                    .and_then(|c| c.saved_assembly.as_mut())
                {
                    saved.last_model = canonical;
                }
            }
        }
        Ok(())
    }
}
