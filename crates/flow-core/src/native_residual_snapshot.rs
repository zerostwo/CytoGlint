//! Independent native residual authority for detached accepted copies.
//! Full spillover coefficients, execution masks and display flags have distinct
//! lifecycles. A frozen reference palette is optional and cannot own this state.
use crate::{
    compensation::CompensationState,
    compensation_session::CompensationSnapshot,
    native_owner_residual::NativeOwnerResidual,
    native_parameter_visibility::NativeParameterVisibilityMap,
    session::{Sample, Session},
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeCopiedState {
    pub residual: NativeOwnerResidual,
    pub parameter_visibility: Option<NativeParameterVisibilityMap>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_parameter_order: Option<Vec<String>>,
}

impl NativeOwnerResidual {
    pub(crate) fn from_model(model: &CompensationState) -> Result<Self, String> {
        let names: Vec<_> = model
            .source_channels
            .as_ref()
            .ok_or("Native residual snapshot requires derived spectral outputs")?
            .iter()
            .map(|c| c.name.clone())
            .collect();
        let n = names.len();
        Ok(Self {
            source_names: names,
            matrix: model.residual_matrix.clone().unwrap_or_else(|| {
                (0..n)
                    .map(|i| (0..n).map(|j| f64::from(i == j)).collect())
                    .collect()
            }),
            full_matrix: model.residual_full_matrix,
            disabled_parameters: vec![],
            hidden_parameters: vec![],
        })
    }
    pub(crate) fn project_model(&self, model: &mut CompensationState) -> Result<(), String> {
        let names = model
            .source_channels
            .as_ref()
            .ok_or("Native residual snapshot requires derived spectral outputs")?;
        model.residual_matrix = Some(
            names
                .iter()
                .map(|target| {
                    names
                        .iter()
                        .map(|source| self.execution_value(&source.name, &target.name))
                        .collect()
                })
                .collect(),
        );
        model.residual_full_matrix = self.full_matrix;
        Ok(())
    }
    pub(crate) fn extend_domain(&mut self, names: impl Iterator<Item = String>) {
        let mut next = self.source_names.clone();
        for name in names {
            if !next.contains(&name) {
                next.push(name);
            }
        }
        self.matrix = next
            .iter()
            .map(|target| {
                next.iter()
                    .map(|source| self.value(source, target))
                    .collect()
            })
            .collect();
        self.source_names = next;
    }
    /// Native validation preserves all coefficients only for the same ordered
    /// full parameter domain. A changed domain retains same-family spillover.
    pub(crate) fn adapt_parameter_domain(&mut self, names: Vec<String>) {
        if names == self.source_names {
            return;
        }
        let family = |name: &str| {
            if name.ends_with("-H") {
                Some('H')
            } else if name.ends_with("-A") {
                Some('A')
            } else if name.ends_with("_Height") {
                Some('h')
            } else if name.ends_with("_Area") {
                Some('a')
            } else if name.ends_with("-W") {
                Some('W')
            } else {
                None
            }
        };
        self.matrix = names
            .iter()
            .map(|target| {
                names
                    .iter()
                    .map(|source| {
                        let a = family(target);
                        let b = family(source);
                        if a == b && a != Some('W') || source == target {
                            self.value(source, target)
                        } else {
                            0.
                        }
                    })
                    .collect()
            })
            .collect();
        self.disabled_parameters.retain(|n| names.contains(n));
        self.hidden_parameters.retain(|n| names.contains(n));
        self.source_names = names;
    }
    pub(crate) fn validate_target_masks(
        &mut self,
        flags: Option<&NativeParameterVisibilityMap>,
        disabled: &[String],
    ) {
        self.disabled_parameters = self
            .source_names
            .iter()
            .filter(|n| disabled.contains(n))
            .cloned()
            .collect();
        self.hidden_parameters = self
            .source_names
            .iter()
            .filter(|n| flags.is_some_and(|f| f.get(*n).is_some_and(|p| !p.available)))
            .cloned()
            .collect();
    }
}
impl Sample {
    pub(crate) fn native_residual_state(&self) -> Option<&NativeOwnerResidual> {
        self.spectral_control
            .as_ref()
            .and_then(|c| c.native_accepted_residual.as_ref())
            .or_else(|| self.native_residual_snapshot.as_ref().map(|s| &s.residual))
    }
    pub(crate) fn validate_native_residual_snapshot(&self) -> Result<(), String> {
        let Some(state) = &self.native_residual_snapshot else {
            return Ok(());
        };
        if self.spectral_control.is_some() {
            return Err("Native residual snapshot cannot overlap spectral membership".into());
        }
        state.validate(self.compensation_state.as_ref())
    }
}
impl NativeCopiedState {
    pub(crate) fn validate(&self, model: Option<&CompensationState>) -> Result<(), String> {
        let state = self;
        state.residual.validate()?;
        if let Some(flags) = &state.parameter_visibility {
            crate::native_parameter_visibility::validate_order(
                flags,
                state.native_parameter_order.as_deref(),
            )?;
        }
        let model = model
            .filter(|m| m.source_channels.is_some())
            .ok_or("Native residual snapshot requires an accepted spectral model")?;
        if model.source_channels.as_ref().unwrap().iter().any(|c| {
            !state.residual.source_names.contains(&c.name)
                && state
                    .parameter_visibility
                    .as_ref()
                    .is_none_or(|f| f.contains_key(&c.name))
        }) {
            return Err("Native residual snapshot does not cover accepted outputs".into());
        }
        let mut projected = model.clone();
        state.residual.project_model(&mut projected)?;
        let equal = projected
            .residual_matrix
            .as_ref()
            .zip(model.residual_matrix.as_ref())
            .is_some_and(|(a, b)| {
                a.iter()
                    .flatten()
                    .zip(b.iter().flatten())
                    .all(|(a, b)| (a - b).abs() <= 1e-10 * a.abs().max(1.))
            });
        if !equal || projected.residual_full_matrix != model.residual_full_matrix {
            return Err(
                "Native residual snapshot differs from its accepted execution model".into(),
            );
        }
        Ok(())
    }
}
impl CompensationSnapshot {
    pub(crate) fn native_residual_state(&self) -> Option<&NativeOwnerResidual> {
        self.spectral
            .as_ref()
            .and_then(|c| c.native_accepted_residual.as_ref())
            .or_else(|| self.native_residual_snapshot.as_ref().map(|s| &s.residual))
    }
    pub(crate) fn retain_detached_native_residual(&mut self) {
        if let Some(control) = &self.spectral {
            if let Some(full) = &control.native_accepted_residual {
                self.native_residual_snapshot = Some(NativeCopiedState {
                    residual: full.clone(),
                    parameter_visibility: control.native_parameter_visibility.clone(),
                    native_parameter_order: control.native_parameter_order.clone(),
                });
            }
        }
    }
    pub(crate) fn set_native_residual_state(&mut self, full: NativeOwnerResidual) {
        if let Some(c) = &mut self.spectral {
            c.native_accepted_residual = Some(full);
        } else if let Some(c) = &mut self.native_residual_snapshot {
            c.residual = full;
        }
    }
}
fn reference_domain(sample: &Sample) -> Vec<String> {
    if let Some(full) = sample.native_residual_state() {
        return full.source_names.clone();
    }
    if let Some(frozen) = sample
        .compensation_palette
        .as_ref()
        .and_then(|p| p.frozen.as_ref())
    {
        return frozen
            .sources
            .iter()
            .filter(|s| {
                frozen
                    .selected
                    .get(&s.name)
                    .and_then(|id| s.options.iter().find(|o| &o.id == id))
                    .is_some_and(|o| o.values.is_some() || o.unavailable_reason.is_some())
            })
            .map(|s| s.name.clone())
            .collect();
    }
    sample
        .compensation_state
        .as_ref()
        .and_then(|m| m.source_channels.as_ref())
        .map(|s| s.iter().map(|c| c.name.clone()).collect())
        .unwrap_or_default()
}
fn ordered_domain(order: Option<&[String]>, refs: &[String]) -> Vec<String> {
    order.map_or_else(
        || refs.to_vec(),
        |o| o.iter().filter(|n| refs.contains(n)).cloned().collect(),
    )
}
impl Session {
    /// Copy raw residuals, then validate against the receiving parameter roster.
    /// The copied reference palette remains independent and may be unavailable.
    pub(crate) fn stage_native_sample_copy(
        &self,
        source: &Sample,
        target: &Sample,
        state: &mut CompensationSnapshot,
        scope: &str,
    ) -> Result<(), String> {
        let donor = if scope == "reference" { target } else { source };
        if donor.native_residual_state().is_none()
            && target.native_residual_state().is_none()
            && source.native_residual_state().is_none()
        {
            state.native_residual_snapshot = None;
            return Ok(());
        }
        let Some(model) = state.model.as_mut().filter(|m| m.source_channels.is_some()) else {
            state.native_residual_snapshot = None;
            return Ok(());
        };
        let mut full = donor
            .native_residual_state()
            .cloned()
            .or_else(|| {
                donor
                    .compensation_state
                    .as_ref()
                    .and_then(|m| NativeOwnerResidual::from_model(m).ok())
            })
            .unwrap_or(NativeOwnerResidual::from_model(model)?);
        let roster = if scope == "residual" { target } else { source };
        let mut flags = roster.native_parameter_visibility().cloned();
        let parameter_order = roster.native_parameter_order().map(<[String]>::to_vec);
        full.adapt_parameter_domain(ordered_domain(
            parameter_order.as_deref(),
            &reference_domain(roster),
        ));
        let disabled = if let Some((group, member)) =
            self.specimen_member(&self.spectral_specimens, &roster.id)
        {
            if let Some(flags) = flags.as_mut().filter(|_| scope != "residual") {
                let fresh = crate::native_parameter_visibility::generated(&group.config, member);
                for (name, flag) in flags {
                    flag.available = fresh.get(name).is_some_and(|p| p.available);
                    flag.skip = false;
                }
            }
            member.disabled_sources.clone()
        } else {
            roster
                .compensation_palette
                .as_ref()
                .map(|p| p.disabled_sources.clone())
                .unwrap_or_else(|| {
                    roster
                        .native_residual_state()
                        .map(|r| r.disabled_parameters.clone())
                        .unwrap_or_default()
                })
        };
        if scope != "residual" {
            if let Some(flags) = &mut flags {
                for p in flags.values_mut() {
                    p.skip = false;
                }
            }
        }
        full.validate_target_masks(flags.as_ref(), &disabled);
        full.project_model(model)?;
        // Only after residual validation does accepted Apply refresh Available.
        if scope == "residual" {
            if let (Some(flags), Some((group, member))) = (
                &mut flags,
                self.specimen_member(&self.spectral_specimens, &target.id),
            ) {
                let refreshed =
                    crate::native_parameter_visibility::generated(&group.config, member);
                for (name, p) in flags {
                    p.available = refreshed.get(name).is_some_and(|f| f.available);
                }
            }
        }
        state.native_residual_snapshot = Some(NativeCopiedState {
            native_parameter_order: parameter_order,
            residual: full,
            parameter_visibility: flags,
        });
        state.sync_native_palette_residual();
        Ok(())
    }
}

impl Session {
    pub(crate) fn stage_native_residual_edit(
        &self,
        sample: &Sample,
        snapshot: &mut CompensationSnapshot,
        model: &mut CompensationState,
        clear_sources: &[String],
    ) -> Result<(), String> {
        let Some(mut full) = snapshot.native_residual_state().cloned() else {
            return Ok(());
        };
        let Some(old) = sample
            .compensation_state
            .as_ref()
            .filter(|m| m.reference_matches(model))
        else {
            snapshot.native_residual_snapshot = None;
            return Ok(());
        };
        if clear_sources.is_empty() && old.residual_matrix == model.residual_matrix {
            return Ok(());
        }
        let names: Vec<_> = model
            .source_channels
            .as_ref()
            .ok_or("Native residual edit requires spectral outputs")?
            .iter()
            .map(|c| c.name.clone())
            .collect();
        full.extend_domain(names.iter().cloned());
        for source in clear_sources {
            let Some(j) = full.source_names.iter().position(|n| n == source) else {
                continue;
            };
            for (i, row) in full.matrix.iter_mut().enumerate() {
                row[j] = f64::from(i == j);
            }
        }
        for (i, receiver) in names.iter().enumerate() {
            for (j, source) in names.iter().enumerate() {
                let before = old
                    .residual_matrix
                    .as_ref()
                    .map_or(f64::from(i == j), |r| r[i][j]);
                let after = model
                    .residual_matrix
                    .as_ref()
                    .map_or(f64::from(i == j), |r| r[i][j]);
                if before == after {
                    continue;
                }
                if (!sample.native_dye_visible(source) || !sample.native_dye_visible(receiver))
                    && !clear_sources.contains(source)
                {
                    return Err("Native residual cell is hidden or skipped".into());
                }
                let row = full
                    .source_names
                    .iter()
                    .position(|n| n == receiver)
                    .unwrap();
                let col = full.source_names.iter().position(|n| n == source).unwrap();
                full.matrix[row][col] = after;
            }
        }
        let disabled = self
            .specimen_member(&self.spectral_specimens, &sample.id)
            .map(|(_, m)| m.disabled_sources.clone())
            .unwrap_or_else(|| {
                sample
                    .compensation_palette
                    .as_ref()
                    .map(|p| p.disabled_sources.clone())
                    .unwrap_or_else(|| full.disabled_parameters.clone())
            });
        full.adapt_parameter_domain(ordered_domain(
            sample.native_parameter_order(),
            &reference_domain(sample),
        ));
        full.validate_target_masks(sample.native_parameter_visibility(), &disabled);
        full.project_model(model)?;
        snapshot.set_native_residual_state(full);
        Ok(())
    }
}

impl Session {
    /// Main/BiVariate residual edits publish only residual state. Preserve each
    /// recipient's accepted references and separately held pending reference set.
    pub(crate) fn commit_native_residual_edit(
        &mut self,
        changed: &CompensationSnapshot,
    ) -> Result<bool, String> {
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == changed.sample_id)
            .ok_or("Sample does not exist")?;
        let Some((group, _)) = self
            .specimen_member(&self.spectral_specimens, &sample.id)
            .filter(|(g, _)| crate::native_af::profile(&g.config).is_some())
        else {
            return Ok(false);
        };
        if sample.native_residual_state().is_none()
            || !sample
                .compensation_state
                .as_ref()
                .zip(changed.model.as_ref())
                .is_some_and(|(old, new)| old.reference_matches(new))
        {
            return Ok(false);
        }
        if *changed == CompensationSnapshot::from_sample(sample) {
            return Ok(true);
        }
        if !sample
            .spectral_control
            .as_ref()
            .zip(changed.spectral.as_ref())
            .is_some_and(|(before, after)| {
                let same_refs = match (&before.source_model, &after.source_model) {
                    (Some(a), Some(b)) => a.reference_matches(b),
                    (None, None) => true,
                    _ => false,
                };
                same_refs
                    && (before.residual_columns != after.residual_columns
                        || before.native_accepted_residual != after.native_accepted_residual)
            })
        {
            return Ok(false);
        }
        let group_id = group.id.clone();
        let mut states: Vec<_> = self
            .samples
            .iter()
            .map(CompensationSnapshot::from_sample)
            .collect();
        *states
            .iter_mut()
            .find(|s| s.sample_id == changed.sample_id)
            .unwrap() = changed.clone();
        let groups = self
            .native_owner_publication(&self.spectral_specimens, &states)
            .into_owned();
        let group = groups.iter().find(|g| g.id == group_id).unwrap();
        for member in &group.config.members {
            if member.assembly != crate::spectral_specimen::MemberAssembly::Aggregate {
                continue;
            }
            let i = states
                .iter()
                .position(|s| s.sample_id == member.sample_id)
                .unwrap();
            let canonical = self.build_specimen_model(group, member, &states)?;
            states[i] = self.residual_only_snapshot(group, member, &states, canonical)?;
        }
        self.finish_native_parameter_apply(&mut states, &groups, &group_id)?;
        let changes: Vec<_> = states
            .into_iter()
            .zip(&self.samples)
            .filter_map(|(s, old)| (s != CompensationSnapshot::from_sample(old)).then_some(s))
            .collect();
        self.apply_native_dialog_metadata(&changes, &groups)?;
        Ok(true)
    }
}

impl crate::frozen_references::FrozenReferenceSetup {
    pub(crate) fn overlay_native_residual(&mut self, full: &NativeOwnerResidual) {
        self.residual_full_matrix = full.full_matrix;
        for (i, target) in self.residual_names.iter().enumerate() {
            for (j, source) in self.residual_names.iter().enumerate() {
                self.residual_matrix[i][j] = full.value(source, target);
            }
        }
    }
}
fn palette_flags(
    palette: &crate::copy_palette::CompensationPalette,
) -> Option<NativeParameterVisibilityMap> {
    palette.frozen.as_ref().map(|f| {
        f.sources
            .iter()
            .map(|s| {
                (
                    s.name.clone(),
                    crate::native_parameter_visibility::NativeParameterVisibility {
                        available: s.role != crate::spectral_specimen::SourceRole::Af
                            || palette.owners.is_empty()
                            || s.owner.is_none()
                            || s.owner == palette.active_owner,
                        skip: false,
                    },
                )
            })
            .collect()
    })
}
impl CompensationSnapshot {
    pub(crate) fn sync_native_palette_residual(&mut self) {
        let full = self.native_residual_state().cloned();
        if let (Some(full), Some(frozen)) =
            (full, self.palette.as_mut().and_then(|p| p.frozen.as_mut()))
        {
            frozen.overlay_native_residual(&full);
        }
    }
    pub(crate) fn rebuild_native_frozen_state(&mut self) -> Result<(), String> {
        if self.native_residual_snapshot.is_none() {
            return Ok(());
        }
        let palette = self
            .palette
            .as_ref()
            .ok_or("Native frozen residual requires a copied palette")?;
        let frozen = palette
            .frozen
            .as_ref()
            .ok_or("Native frozen residual requires reference state")?;
        let mut full = NativeOwnerResidual {
            source_names: frozen.residual_names.clone(),
            matrix: frozen.residual_matrix.clone(),
            full_matrix: frozen.residual_full_matrix,
            disabled_parameters: vec![],
            hidden_parameters: vec![],
        };
        let flags = palette_flags(palette);
        let parameter_order: Vec<_> = frozen.sources.iter().map(|s| s.name.clone()).collect();
        let names = frozen
            .sources
            .iter()
            .filter(|s| {
                frozen
                    .selected
                    .get(&s.name)
                    .and_then(|id| s.options.iter().find(|o| &o.id == id))
                    .is_some_and(|o| o.values.is_some() || o.unavailable_reason.is_some())
            })
            .map(|s| s.name.clone())
            .collect();
        full.adapt_parameter_domain(names);
        full.validate_target_masks(flags.as_ref(), &palette.disabled_sources);
        full.project_model(
            self.model
                .as_mut()
                .ok_or("Native frozen residual requires a model")?,
        )?;
        self.native_residual_snapshot = Some(NativeCopiedState {
            native_parameter_order: flags.as_ref().map(|_| parameter_order),
            residual: full,
            parameter_visibility: flags,
        });
        Ok(())
    }
}
impl Session {
    pub(crate) fn stage_native_specimen_copy(
        &self,
        group: &crate::spectral_specimen::SpectralSpecimen,
        target: &Sample,
        state: &mut CompensationSnapshot,
        scope: &str,
    ) -> Result<(), String> {
        let owner = group
            .config
            .native_projection
            .as_ref()
            .and_then(|p| p.owner_residual.as_ref());
        if owner.is_none() && target.native_residual_state().is_none() {
            state.native_residual_snapshot = None;
            return Ok(());
        }
        let model = state
            .model
            .as_mut()
            .ok_or("Native specimen copy requires a spectral model")?;
        let mut full = if scope == "reference" {
            target.native_residual_state().cloned().or_else(|| {
                target
                    .compensation_state
                    .as_ref()
                    .and_then(|m| NativeOwnerResidual::from_model(m).ok())
            })
        } else {
            owner.cloned()
        }
        .unwrap_or(NativeOwnerResidual::from_model(model)?);
        let mut flags = if scope == "residual" {
            target.native_parameter_visibility().cloned()
        } else {
            state.palette.as_ref().and_then(palette_flags)
        };
        let parameter_order = if scope == "residual" {
            target.native_parameter_order().map(<[String]>::to_vec)
        } else {
            flags.as_ref().map(|_| {
                group
                    .config
                    .sources
                    .iter()
                    .map(|s| s.source_name.clone())
                    .collect()
            })
        };
        let refs = if scope == "residual" {
            reference_domain(target)
        } else {
            state
                .palette
                .as_ref()
                .and_then(|p| p.frozen.as_ref())
                .map(|f| {
                    f.sources
                        .iter()
                        .filter(|s| {
                            f.selected
                                .get(&s.name)
                                .and_then(|id| s.options.iter().find(|o| &o.id == id))
                                .is_some_and(|o| {
                                    o.values.is_some() || o.unavailable_reason.is_some()
                                })
                        })
                        .map(|s| s.name.clone())
                        .collect()
                })
                .unwrap_or_else(|| {
                    model
                        .source_channels
                        .as_ref()
                        .unwrap()
                        .iter()
                        .map(|c| c.name.clone())
                        .collect()
                })
        };
        full.adapt_parameter_domain(ordered_domain(parameter_order.as_deref(), &refs));
        let disabled = state
            .palette
            .as_ref()
            .map(|p| p.disabled_sources.clone())
            .unwrap_or_else(|| {
                target
                    .native_residual_state()
                    .map(|r| r.disabled_parameters.clone())
                    .unwrap_or_default()
            });
        full.validate_target_masks(flags.as_ref(), &disabled);
        full.project_model(model)?;
        if scope == "residual" {
            if let (Some(current), Some(refreshed)) =
                (&mut flags, state.palette.as_ref().and_then(palette_flags))
            {
                for (name, flag) in current {
                    flag.available = refreshed.get(name).is_some_and(|p| p.available);
                }
            }
        }
        state.native_residual_snapshot = Some(NativeCopiedState {
            native_parameter_order: parameter_order,
            residual: full,
            parameter_visibility: flags,
        });
        state.sync_native_palette_residual();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn full() -> NativeOwnerResidual {
        NativeOwnerResidual {
            source_names: ["X-H", "AF-H", "X-A", "AF-A"].map(str::to_owned).to_vec(),
            matrix: vec![
                vec![1., 0.2, 0.07, 0.],
                vec![0.3, 1., 0., 0.],
                vec![0., 0., 1., 0.25],
                vec![0., 0., 0., 1.],
            ],
            full_matrix: true,
            disabled_parameters: vec![],
            hidden_parameters: vec!["AF-H".into()],
        }
    }
    #[test]
    fn identical_order_preserves_cross_family_but_reordering_filters_it() {
        let mut value = full();
        value.adapt_parameter_domain(value.source_names.clone());
        assert_eq!(value.value("X-A", "X-H"), 0.07);
        value.adapt_parameter_domain(["AF-H", "X-H", "X-A", "AF-A"].map(str::to_owned).to_vec());
        assert_eq!(value.value("X-A", "X-H"), 0.);
        assert_eq!(value.value("AF-H", "X-H"), 0.2);
        assert_eq!(value.hidden_parameters, ["AF-H"]);
    }
    #[test]
    fn subset_domain_drops_absent_axes_and_identity_initializes_new_axes() {
        let mut value = full();
        value.adapt_parameter_domain(["X-H", "Y-H", "X-A"].map(str::to_owned).to_vec());
        assert_eq!(value.source_names, ["X-H", "Y-H", "X-A"]);
        assert!(value.hidden_parameters.is_empty());
        assert_eq!(value.value("Y-H", "Y-H"), 1.);
        assert_eq!(value.value("Y-H", "X-H"), 0.);
        assert_eq!(value.value("X-A", "X-H"), 0.);
    }
    #[test]
    fn execution_mask_does_not_destroy_raw_coefficients() {
        let value = full();
        assert_eq!(value.value("AF-H", "X-H"), 0.2);
        assert_eq!(value.execution_value("AF-H", "X-H"), 0.);
        assert_eq!(value.execution_value("AF-H", "AF-H"), 1.);
        assert_eq!(value.execution_value("AF-A", "X-A"), 0.25);
    }
    #[test]
    fn classification_hides_bidirectional_output_but_retains_one_way_raw_fallback() {
        let mut value = full();
        let channel = |name: &str| crate::model::Channel {
            name: name.into(),
            label: name.into(),
            range: 100.,
        };
        let original = crate::model::Dataset {
            name: "test".into(),
            channels: vec![channel("raw"), channel("X-H"), channel("AF-H")],
            columns: vec![vec![1.], vec![10.], vec![20.]],
            metadata: Default::default(),
            unavailable_channels: Default::default(),
        };
        let mut data = original.clone();
        value.finalize_data(&mut data, 1).unwrap();
        assert!(data.columns[2].is_empty());
        assert!(data.unavailable_channels.contains_key(&2));
        assert_eq!(data.columns[1], [10.]);
        value.matrix[1][0] = 0.;
        let mut data = original;
        value.finalize_data(&mut data, 1).unwrap();
        assert_eq!(data.columns[2], [20.]);
        assert!(data.unavailable_channels.is_empty());
    }
}
