//! A native specimen's applied residual is independent of its reference winner.
//! Single-control publication updates owned columns; a full rebuild is explicit.
use crate::{
    compensation_session::CompensationSnapshot,
    session::Session,
    spectral_specimen::{published_residual, SpectralSpecimen},
};
use serde::{Deserialize, Serialize};
use std::{borrow::Cow, collections::HashSet};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeOwnerResidual {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub disabled_parameters: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden_parameters: Vec<String>,
    pub source_names: Vec<String>,
    pub matrix: Vec<Vec<f64>>,
    pub full_matrix: bool,
}

impl NativeOwnerResidual {
    pub(crate) fn validate(&self) -> Result<(), String> {
        let n = self.source_names.len();
        let mut seen = HashSet::new();
        if n > 1024
            || self.matrix.len() != n
            || self
                .source_names
                .iter()
                .any(|s| s.is_empty() || s.len() > 1024 || !seen.insert(s))
            || self
                .matrix
                .iter()
                .any(|r| r.len() != n || r.iter().any(|v| !v.is_finite()))
        {
            return Err("Invalid native owner residual matrix".into());
        }
        for mask in [&self.disabled_parameters, &self.hidden_parameters] {
            if mask.len() > 1024
                || mask.iter().collect::<HashSet<_>>().len() != mask.len()
                || mask.iter().any(|name| !self.source_names.contains(name))
            {
                return Err("Invalid native residual execution mask".into());
            }
        }
        Ok(())
    }
    pub(crate) fn masked(&self, name: &str) -> bool {
        self.disabled_parameters
            .iter()
            .chain(&self.hidden_parameters)
            .any(|n| n == name)
    }
    pub(crate) fn execution_value(&self, source: &str, target: &str) -> f64 {
        if self.masked(source) || self.masked(target) {
            f64::from(source == target)
        } else {
            self.value(source, target)
        }
    }
    pub(crate) fn finalize_data(
        &self,
        data: &mut crate::model::Dataset,
        raw_channels: usize,
    ) -> Result<(), String> {
        if self.disabled_parameters.is_empty() && self.hidden_parameters.is_empty() {
            return Ok(());
        }
        let n = self.source_names.len();
        let classification = nalgebra::DMatrix::from_fn(n, n, |i, j| {
            if self.masked(&self.source_names[j]) {
                f64::from(i == j)
            } else {
                self.matrix[i][j]
            }
        })
        .try_inverse()
        .ok_or("Native residual classification matrix is singular")?;
        for (i, name) in self
            .source_names
            .iter()
            .enumerate()
            .filter(|(_, name)| self.masked(name))
        {
            let nonempty = (0..n).any(|j| {
                let value = classification[(i, j)];
                value.abs() > 1e-10
                    && if i == j {
                        (value - 1.).abs() > 1e-10
                    } else {
                        true
                    }
            });
            if nonempty {
                if let Some(index) = data
                    .channels
                    .iter()
                    .enumerate()
                    .skip(raw_channels)
                    .find_map(|(i, c)| (c.name == *name).then_some(i))
                {
                    data.columns[index].clear();
                    data.unavailable_channels.insert(
                        index,
                        "Native residual output is unavailable after hidden-parameter projection"
                            .into(),
                    );
                }
            }
        }
        data.validate()
    }
    pub(crate) fn value(&self, source: &str, target: &str) -> f64 {
        let col = self.source_names.iter().position(|n| n == source);
        let row = self.source_names.iter().position(|n| n == target);
        row.zip(col)
            .map_or(f64::from(source == target), |(i, j)| self.matrix[i][j])
    }
}

impl Session {
    pub(crate) fn refresh_native_owner_residual(&self, group: &mut SpectralSpecimen) {
        let Some(native) = &mut group.config.native_projection else {
            return;
        };
        let Some(owner) = &mut native.owner_residual else {
            return;
        };
        let Some(registry) = native
            .rebuild
            .as_ref()
            .and_then(|r| r.source_registry.as_ref())
        else {
            return;
        };
        for id in &registry.sample_order {
            for row in registry
                .controls
                .iter()
                .filter(|r| &r.sample_id == id && r.selected)
            {
                let control = self
                    .samples
                    .iter()
                    .find(|s| s.id == row.sample_id)
                    .and_then(|s| s.spectral_control.as_ref());
                for source in &row.sources {
                    let Some(j) = owner.source_names.iter().position(|n| n == source) else {
                        continue;
                    };
                    for (i, target) in owner.source_names.iter().enumerate() {
                        owner.matrix[i][j] = published_residual(
                            control
                                .and_then(|c| c.residual_columns.get(source))
                                .and_then(|c| c.get(target))
                                .copied(),
                            i == j,
                        );
                    }
                }
            }
        }
        if let Some(profile) = &native.af_profile {
            for row in profile.unstained_controls.iter().filter(|r| r.selected) {
                let control = self
                    .samples
                    .iter()
                    .find(|s| s.id == row.sample_id)
                    .and_then(|s| s.spectral_control.as_ref());
                for source in &row.af_sources {
                    let Some(j) = owner.source_names.iter().position(|n| n == source) else {
                        continue;
                    };
                    for (i, target) in owner.source_names.iter().enumerate() {
                        owner.matrix[i][j] = published_residual(
                            control
                                .and_then(|c| c.residual_columns.get(source))
                                .and_then(|c| c.get(target))
                                .copied(),
                            i == j,
                        );
                    }
                }
            }
        }
        // A full source sync resets every selected library dye, even when a
        // selected control for that dye was just published above.
        for row in registry.libraries.iter().filter(|r| r.selected) {
            for source in row.sources.keys() {
                let Some(j) = owner.source_names.iter().position(|n| n == source) else {
                    continue;
                };
                for (i, values) in owner.matrix.iter_mut().enumerate() {
                    values[j] = f64::from(i == j);
                }
            }
        }
    }

    /// Used both before recipient assembly and at transaction publication so the
    /// same owner state reaches numerical outputs, history and native storage.
    /// Explicit dialog replacement/refresh wins over incremental donor updates.
    pub(crate) fn native_owner_publication<'a>(
        &self,
        groups: &'a [SpectralSpecimen],
        changes: &[CompensationSnapshot],
    ) -> Cow<'a, [SpectralSpecimen]> {
        if self.ordinary_replaying
            || !groups.iter().any(|g| {
                g.config
                    .native_projection
                    .as_ref()
                    .is_some_and(|n| n.owner_residual.is_some())
            })
        {
            return Cow::Borrowed(groups);
        }
        let mut result = Cow::Borrowed(groups);
        for (index, group) in groups.iter().enumerate() {
            let Some(native) = &group.config.native_projection else {
                continue;
            };
            let Some(owner) = &native.owner_residual else {
                continue;
            };
            let old = self
                .spectral_specimens
                .iter()
                .find(|g| g.id == group.id)
                .and_then(|g| g.config.native_projection.as_ref());
            if old.and_then(|n| n.owner_residual.as_ref()) != Some(owner) {
                continue;
            }
            let Some(registry) = native
                .rebuild
                .as_ref()
                .and_then(|r| r.source_registry.as_ref())
            else {
                continue;
            };
            let mut next = owner.clone();
            let contributions = registry
                .controls
                .iter()
                .filter(|c| c.selected)
                .map(|r| (&r.sample_id, &r.sources))
                .chain(
                    native
                        .af_profile
                        .iter()
                        .flat_map(|p| &p.unstained_controls)
                        .filter(|r| r.selected)
                        .map(|r| (&r.sample_id, &r.af_sources)),
                );
            for (sample_id, sources) in contributions {
                let before = self
                    .samples
                    .iter()
                    .find(|s| &s.id == sample_id)
                    .and_then(|s| s.spectral_control.as_ref());
                let after = changes
                    .iter()
                    .find(|s| &s.sample_id == sample_id)
                    .and_then(|s| s.spectral.as_ref());
                let (Some(before), Some(after)) = (before, after) else {
                    continue;
                };
                if before.residual_columns == after.residual_columns {
                    continue;
                }
                next.full_matrix |= after
                    .source_model
                    .as_ref()
                    .is_some_and(|m| m.residual_full_matrix);
                for source in sources {
                    let Some(j) = next.source_names.iter().position(|n| n == source) else {
                        continue;
                    };
                    for (i, target) in next.source_names.iter().enumerate() {
                        next.matrix[i][j] = published_residual(
                            after
                                .residual_columns
                                .get(source)
                                .and_then(|col| col.get(target))
                                .copied(),
                            i == j,
                        );
                    }
                }
            }
            if &next != owner {
                result.to_mut()[index]
                    .config
                    .native_projection
                    .as_mut()
                    .unwrap()
                    .owner_residual = Some(next);
            }
        }
        result
    }
}
