//! Independent, recipient-basis spectral setup snapshots. Historical donor IDs
//! are provenance, never live links used to reconstruct a copied sample.
use crate::{
    compensation::{BackgroundAddback, CompensationState, SpectralBackground},
    compensation_session::CompensationSnapshot,
    copy_palette::CompensationPalette,
    model::Channel,
    session::Session,
    spectral_specimen::{SourceRole, SourceSelection},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FrozenReferenceSetup {
    pub detectors: Vec<String>,
    pub paired: bool,
    pub sources: Vec<FrozenSource>,
    pub backgrounds: Vec<FrozenBackground>,
    pub selected: BTreeMap<String, String>,
    /// Full declared-output matrix, including currently disabled/hidden axes.
    pub residual_names: Vec<String>,
    pub residual_matrix: Vec<Vec<f64>>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub residual_full_matrix: bool,
    /// Captured target/common gain, QC and laser context. Never live-resolved.
    pub calibration: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calibration_context: Option<crate::copied_calibration::FrozenCalibrationContext>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_calibration: Option<crate::native_copied_calibration::NativeFrozenCalibration>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FrozenSource {
    pub name: String,
    pub role: SourceRole,
    pub owner: Option<String>,
    pub options: Vec<FrozenOption>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FrozenOption {
    pub id: String,
    pub title: String,
    pub origin: SourceSelection,
    pub source: Option<Channel>,
    pub values: Option<Vec<f64>>,
    pub normalization_index: Option<usize>,
    /// None values and None error mean a successfully fitted empty source.
    pub unavailable_reason: Option<String>,
    pub provenance: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adaptation: Option<crate::copied_calibration::FrozenSpectrumPolicy>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FrozenBackground {
    pub owner: String,
    pub families: Vec<FrozenBackgroundFamily>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FrozenBackgroundFamily {
    pub detector_indices: Vec<usize>,
    pub values: Option<Vec<f64>>,
    pub unavailable_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub use_qc_gain: Option<bool>,
}

fn unique(names: &[String]) -> bool {
    names.len() <= 4096
        && names
            .iter()
            .all(|n| !n.trim().is_empty() && n.len() <= 4096)
        && names.iter().collect::<BTreeSet<_>>().len() == names.len()
}

fn base(name: &str, paired: bool) -> &str {
    if paired {
        name.strip_suffix("-H")
            .or_else(|| name.strip_suffix("-A"))
            .unwrap_or(name)
    } else {
        name
    }
}

#[cfg(test)]
#[path = "frozen_reference_order_tests.rs"]
mod order_tests;

/// A native library row can retain distinct H/A snapshot IDs. Only explicit
/// complete-inventory membership establishes that they are one logical source.
/// Names, suffixes and numerical equality never establish this relationship.
fn same_origin(
    inventory: Option<&[crate::native_copied_calibration::inventory::NativeSetupRow]>,
    a: &SourceSelection,
    b: &SourceSelection,
) -> bool {
    if a == b {
        return true;
    }
    if !matches!(
        (a, b),
        (
            SourceSelection::Library { .. },
            SourceSelection::Library { .. }
        )
    ) {
        return false;
    }
    inventory.is_some_and(|rows| {
        rows.iter().any(|row| {
            matches!(
                row.identity,
                crate::native_copied_calibration::inventory::NativeSetupIdentity::Library { .. } | crate::native_copied_calibration::inventory::NativeSetupIdentity::ImportedLibrary { .. }
            ) && row.origins.contains(a)
                && row.origins.contains(b)
        })
    })
}

impl FrozenReferenceSetup {
    pub(crate) fn same_source_origin(&self, a: &SourceSelection, b: &SourceSelection) -> bool {
        same_origin(
            self.native_calibration
                .as_ref()
                .and_then(|c| c.setup_inventory.as_deref()),
            a,
            b,
        )
    }
    pub(crate) fn paired_origin_option<'a>(
        &self,
        source: &'a FrozenSource,
        origin: &SourceSelection,
    ) -> Result<&'a FrozenOption, String> {
        if let Some(exact) = source.options.iter().find(|o| &o.origin == origin) {
            return Ok(exact);
        }
        let mut matching = source
            .options
            .iter()
            .filter(|o| self.same_source_origin(&o.origin, origin));
        let option = matching
            .next()
            .ok_or("Frozen reference option is missing its paired family")?;
        if matching.next().is_some() {
            return Err(
                "Frozen reference logical source has ambiguous paired family options".into(),
            );
        }
        Ok(option)
    }

    /// Capture order follows the current specimen, which need not match a
    /// member's accepted output order. This only permutes identities: no panel
    /// validation, coefficient reset, or replacement of accepted numbers occurs.
    pub(crate) fn align_accepted_outputs(
        &mut self,
        model: &CompensationState,
    ) -> Result<(), String> {
        let outputs = model
            .source_channels
            .as_ref()
            .ok_or("Frozen references require spectral outputs")?;
        let names: Vec<_> = self.sources.iter().map(|s| s.name.clone()).collect();
        let accepted: Vec<_> = outputs.iter().map(|s| s.name.clone()).collect();
        if !unique(&names)
            || !unique(&accepted)
            || self.residual_names != names
            || self.residual_matrix.len() != names.len()
            || self
                .residual_matrix
                .iter()
                .any(|row| row.len() != names.len())
        {
            return Err("Invalid frozen reference identities or dimensions".into());
        }
        let mut order = accepted
            .iter()
            .map(|name| {
                names
                    .iter()
                    .position(|saved| saved == name)
                    .ok_or("Frozen residual output identity is missing")
            })
            .collect::<Result<Vec<_>, _>>()?;
        // Disabled, empty and alternate-owner outputs remain available to later
        // selection changes, in their previous relative order.
        order.extend((0..names.len()).filter(|i| !accepted.contains(&names[*i])));
        let sources = order.iter().map(|i| self.sources[*i].clone()).collect();
        let residual = order
            .iter()
            .map(|i| order.iter().map(|j| self.residual_matrix[*i][*j]).collect())
            .collect();
        self.sources = sources;
        self.residual_names = order.iter().map(|i| names[*i].clone()).collect();
        self.residual_matrix = residual;
        if let Some(alternatives) = self
            .native_calibration
            .as_mut()
            .and_then(|c| c.alternative_setup.as_mut())
        {
            alternatives.align_accepted_outputs(model)?;
        }
        crate::native_copied_calibration::refresh_inventory_cache(self)?;
        Ok(())
    }

    pub(crate) fn write_residual(&self, model: &mut CompensationState) -> Result<(), String> {
        let names = model
            .source_channels
            .as_ref()
            .ok_or("Frozen references require spectral outputs")?;
        // Project an already accepted latent operator onto its enabled outputs.
        // This is not a panel remap: hidden coefficients remain in this snapshot.
        let indices = names
            .iter()
            .map(|name| {
                self.residual_names
                    .iter()
                    .position(|saved| saved == &name.name)
                    .ok_or("Frozen residual output identity is missing")
            })
            .collect::<Result<Vec<_>, _>>()?;
        model.residual_full_matrix = self.residual_full_matrix;
        model.residual_matrix = Some(
            indices
                .iter()
                .map(|i| {
                    indices
                        .iter()
                        .map(|j| {
                            self.residual_matrix
                                .get(*i)
                                .and_then(|row| row.get(*j))
                                .copied()
                                .ok_or("Invalid frozen residual dimensions")
                        })
                        .collect::<Result<Vec<_>, _>>()
                })
                .collect::<Result<Vec<_>, _>>()?,
        );
        Ok(())
    }

    /// Copy onto a different panel uses the source validator's remap contract,
    /// unlike enabled-output projection within an existing latent domain.
    pub(crate) fn write_remapped_residual(
        &self,
        model: &mut CompensationState,
    ) -> Result<(), String> {
        let names = model
            .source_channels
            .as_ref()
            .ok_or("Frozen references require spectral outputs")?;
        model.residual_full_matrix = self.residual_full_matrix;
        model.residual_matrix = crate::sharing::remap_residual(
            Some(&self.residual_matrix),
            &self
                .residual_names
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>(),
            &names.iter().map(|n| n.name.as_str()).collect::<Vec<_>>(),
        )?;
        Ok(())
    }

    /// Reference-only paste retains the recipient's complete residual domain,
    /// including disabled/hidden axes. Newly declared identities start at identity.
    pub(crate) fn inherit_residual(
        &mut self,
        prior: Option<&Self>,
        model: Option<&CompensationState>,
    ) -> Result<(), String> {
        let same_domain = prior
            .map(|p| p.residual_names == self.residual_names)
            .unwrap_or_else(|| {
                model
                    .and_then(|m| m.source_channels.as_ref())
                    .is_some_and(|outputs| {
                        outputs
                            .iter()
                            .map(|c| &c.name)
                            .eq(self.residual_names.iter())
                    })
            });
        if prior.is_some() || model.is_some() {
            self.residual_full_matrix = prior.is_some_and(|p| p.residual_full_matrix)
                || model.is_some_and(|m| m.residual_full_matrix);
        }
        for (i, name) in self.residual_names.iter().enumerate() {
            for (j, other) in self.residual_names.iter().enumerate() {
                self.residual_matrix[i][j] = prior
                    .and_then(|p| {
                        p.residual_names
                            .iter()
                            .position(|n| n == name)
                            .zip(p.residual_names.iter().position(|n| n == other))
                            .map(|(r, c)| p.residual_matrix[r][c])
                    })
                    .unwrap_or(if i == j { 1. } else { 0. });
                if self.paired
                    && (!self.residual_full_matrix || !same_domain)
                    && name.ends_with("-H") != other.ends_with("-H")
                {
                    self.residual_matrix[i][j] = 0.;
                }
            }
        }
        if let Some(model) = model.filter(|m| m.source_channels.is_some()) {
            let outputs = model.source_channels.as_ref().unwrap();
            for (i, source) in outputs.iter().enumerate() {
                for (j, receiver) in outputs.iter().enumerate() {
                    if let Some((row, col)) = self
                        .residual_names
                        .iter()
                        .position(|n| n == &source.name)
                        .zip(self.residual_names.iter().position(|n| n == &receiver.name))
                    {
                        if (self.residual_full_matrix && same_domain)
                            || !self.paired
                            || source.name.ends_with("-H") == receiver.name.ends_with("-H")
                        {
                            self.residual_matrix[row][col] = model
                                .residual_matrix
                                .as_ref()
                                .map_or(if i == j { 1. } else { 0. }, |r| r[i][j]);
                        }
                    }
                }
            }
        }
        Ok(())
    }

    pub(crate) fn overlay_residual(&mut self, model: &CompensationState) -> Result<(), String> {
        self.residual_full_matrix = model.residual_full_matrix;
        let outputs = model
            .source_channels
            .as_ref()
            .ok_or("Frozen references require spectral outputs")?;
        let positions = outputs
            .iter()
            .map(|c| {
                self.residual_names
                    .iter()
                    .position(|n| n == &c.name)
                    .ok_or("Frozen residual output identity is missing")
            })
            .collect::<Result<Vec<_>, _>>()?;
        for (i, &row) in positions.iter().enumerate() {
            for (j, &col) in positions.iter().enumerate() {
                self.residual_matrix[row][col] = model
                    .residual_matrix
                    .as_ref()
                    .map_or(if i == j { 1. } else { 0. }, |m| m[i][j]);
            }
        }
        Ok(())
    }

    pub(crate) fn validate(
        &self,
        palette: &CompensationPalette,
        model: &CompensationState,
    ) -> Result<(), String> {
        self.validate_model(palette, model, true, None)
    }

    fn validate_model(
        &self,
        palette: &CompensationPalette,
        model: &CompensationState,
        compare_model: bool,
        parent_inventory: Option<&[crate::native_copied_calibration::inventory::NativeSetupRow]>,
    ) -> Result<(), String> {
        // The derived v1 alternative cache intentionally has no own inventory.
        // Its owner validates identical option identities before passing this
        // read-only logical-source relation down; no new persisted authority.
        let inventory = self
            .native_calibration
            .as_ref()
            .and_then(|c| c.setup_inventory.as_deref())
            .or(parent_inventory);
        if self.residual_full_matrix != model.residual_full_matrix
            || (self.residual_full_matrix && !self.paired)
        {
            return Err(
                "Frozen residual profile does not match the partitioned spectral model".into(),
            );
        }
        let names: Vec<_> = self.sources.iter().map(|s| s.name.clone()).collect();
        self.validate_calibration_context()?;
        if let Some(template) = self
            .native_calibration
            .as_ref()
            .filter(|c| c.version == 4)
            .and_then(|c| c.accepted_template.as_ref())
        {
            let active = palette
                .active_owner
                .clone()
                .filter(|o| template.unstained_controls.contains_key(o));
            let disabled: Vec<_> = palette
                .disabled_sources
                .iter()
                .map(|s| {
                    s.strip_suffix("-H")
                        .or_else(|| s.strip_suffix("-A"))
                        .unwrap_or(s)
                        .to_owned()
                })
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect();
            if template.active_unstained_owner != active || template.disabled_dyes != disabled {
                return Err(
                    "Native accepted template output flags disagree with the copied palette".into(),
                );
            }
        }
        let declared: BTreeSet<_> = palette
            .dyes
            .iter()
            .chain(palette.owners.iter().flat_map(|o| &o.af))
            .collect();
        if self.detectors.is_empty()
            || self.detectors.len() > 1024
            || !unique(&self.detectors)
            || !unique(&names)
            || names.iter().collect::<BTreeSet<_>>() != declared
            || self.residual_names != names
            || self.selected.len() != names.len()
            || self.residual_matrix.len() != names.len()
            || self
                .residual_matrix
                .iter()
                .any(|r| r.len() != names.len() || r.iter().any(|v| !v.is_finite()))
            || (!self.residual_full_matrix
                && (0..names.len()).any(|i| self.residual_matrix[i][i] != 1.))
            || model.channels.len() != self.detectors.len()
            || self.paired != model.spectral_bases.is_some()
        {
            return Err("Invalid frozen reference identities or dimensions".into());
        }
        if self.paired {
            if self
                .detectors
                .iter()
                .chain(&names)
                .any(|n| !n.ends_with("-H") && !n.ends_with("-A"))
            {
                return Err("Frozen paired references require H/A identities".into());
            }
            for (i, a) in names.iter().enumerate() {
                for (j, b) in names.iter().enumerate() {
                    if !self.residual_full_matrix
                        && a.ends_with("-H") != b.ends_with("-H")
                        && self.residual_matrix[i][j] != 0.
                    {
                        return Err("Frozen residual coefficients cannot cross H/A families".into());
                    }
                }
            }
        }
        let mut choices: BTreeMap<&str, &SourceSelection> = BTreeMap::new();
        for s in &self.sources {
            let role_valid = match s.role {
                SourceRole::Dye => s.owner.is_none() && palette.dyes.contains(&s.name),
                SourceRole::Af => palette
                    .owners
                    .iter()
                    .any(|o| Some(&o.name) == s.owner.as_ref() && o.af.contains(&s.name)),
            };
            let ids: Vec<_> = s.options.iter().map(|o| o.id.clone()).collect();
            let origins: BTreeSet<_> = s
                .options
                .iter()
                .map(|o| serde_json::to_string(&o.origin).unwrap())
                .collect();
            if !role_valid || ids.is_empty() || !unique(&ids) || origins.len() != ids.len() {
                return Err("Invalid frozen source role or options".into());
            }
            for o in &s.options {
                let origin_id: &str = match &o.origin {
                    SourceSelection::OwnerBaseline => "owner_baseline",
                    SourceSelection::Control { sample_id } => sample_id,
                    SourceSelection::Library { setup_id } => setup_id,
                };
                if origin_id.is_empty()
                    || origin_id.len() > 4096
                    || o.title.len() > 4096
                    || o.source.is_some() != o.values.is_some()
                    || o.unavailable_reason
                        .as_ref()
                        .is_some_and(|e| e.is_empty() || o.values.is_some())
                    || o.normalization_index
                        .is_some_and(|i| i >= self.detectors.len() || o.values.is_none())
                {
                    return Err("Invalid frozen reference option".into());
                }
                if let Some(values) = &o.values {
                    let c = o.source.as_ref().unwrap();
                    if c.name != s.name
                        || !c.range.is_finite()
                        || c.range <= 0.
                        || values.len() != self.detectors.len()
                        || values.iter().any(|v| !v.is_finite())
                        || values.iter().all(|v| *v == 0.)
                        || (self.paired
                            && values.iter().zip(&self.detectors).any(|(v, d)| {
                                d.ends_with("-H") != s.name.ends_with("-H") && *v != 0.
                            }))
                        || (self.paired
                            && o.normalization_index.is_some_and(|i| {
                                self.detectors[i].ends_with("-H") != s.name.ends_with("-H")
                            }))
                    {
                        return Err("Invalid frozen reference values or normalization".into());
                    }
                }
            }
            let chosen = s
                .options
                .iter()
                .find(|o| self.selected.get(&s.name) == Some(&o.id))
                .ok_or("Frozen source selection is missing")?;
            let key = base(&s.name, self.paired);
            if choices
                .insert(key, &chosen.origin)
                .is_some_and(|prior| !same_origin(inventory, prior, &chosen.origin))
            {
                return Err("Frozen H/A source selections must use the same origin".into());
            }
        }
        let owners: Vec<_> = self.backgrounds.iter().map(|b| b.owner.clone()).collect();
        if !unique(&owners)
            || owners.iter().collect::<BTreeSet<_>>()
                != palette.owners.iter().map(|o| &o.name).collect()
        {
            return Err("Frozen background owners do not match the palette".into());
        }
        for bg in &self.backgrounds {
            let mut covered = BTreeSet::new();
            for family in &bg.families {
                // Native backgrounds retain signed calibrated values. Permit
                // those only when the exact owner authority proves every cell.
                let signed_authority = self
                    .native_calibration
                    .as_ref()
                    .and_then(|c| c.backgrounds.get(&bg.owner))
                    .and_then(|raw| {
                        let detectors = family
                            .detector_indices
                            .iter()
                            .map(|i| self.detectors.get(*i).cloned())
                            .collect::<Option<Vec<_>>>()?;
                        crate::native_af::background_values(raw, &bg.owner, &detectors).ok()
                    })
                    .is_some_and(|values| values == family.values);
                if family.detector_indices.is_empty()
                    || family
                        .detector_indices
                        .iter()
                        .any(|i| *i >= self.detectors.len() || !covered.insert(*i))
                    || family.values.as_ref().is_some_and(|v| {
                        v.len() != family.detector_indices.len()
                            || v.iter()
                                .any(|x| !x.is_finite() || (*x < 0. && !signed_authority))
                    })
                    || family
                        .unavailable_reason
                        .as_ref()
                        .is_some_and(|e| e.is_empty() || family.values.is_some())
                {
                    return Err("Invalid frozen background values or detector mapping".into());
                }
                if self.paired
                    && family.detector_indices.iter().any(|i| {
                        self.detectors[*i].ends_with("-H")
                            != self.detectors[family.detector_indices[0]].ends_with("-H")
                    })
                {
                    return Err("Frozen backgrounds cannot mix H/A families".into());
                }
            }
            if covered.len() != self.detectors.len() || (!self.paired && bg.families.len() != 1) {
                return Err("Frozen backgrounds must cover each detector once".into());
            }
        }
        if let Some(context) = &self.native_calibration {
            if let Some(alternatives) = &context.alternative_setup {
                let authority = alternatives
                    .native_calibration
                    .as_ref()
                    .ok_or("Native alternative setup authority is missing")?;
                if !matches!(context.version, 2..=4)
                    || authority.version != 1
                    || authority.alternative_setup.is_some()
                    || authority.recipient.is_some()
                    || authority.recipient_provenance.is_some()
                    || authority.assembly_qc.is_some()
                    || authority.setup_inventory.is_some()
                    || authority.accepted_template.is_some()
                    || !authority.vacant_sources.is_empty()
                    || alternatives.detectors != self.detectors
                    || alternatives.paired != self.paired
                    || alternatives.sources.len() != self.sources.len()
                    || alternatives
                        .sources
                        .iter()
                        .zip(&self.sources)
                        .any(|(a, b)| {
                            a.name != b.name
                                || a.role != b.role
                                || a.owner != b.owner
                                || a.options.len() != b.options.len()
                                || a.options
                                    .iter()
                                    .zip(&b.options)
                                    .any(|(a, b)| a.id != b.id || a.origin != b.origin)
                        })
                {
                    return Err("Native alternative setup identity or authority is invalid".into());
                }
                let mut alternative_model = model.clone();
                alternative_model.residual_full_matrix = alternatives.residual_full_matrix;
                alternatives.validate_model(palette, &alternative_model, false, inventory)?;
            }
        }
        let rebuilt = self.rebuild(palette, model)?;
        if compare_model
            && (rebuilt.matrix != model.matrix
                || rebuilt.source_channels != model.source_channels
                || rebuilt.spectral_bases != model.spectral_bases
                || rebuilt.spectral_background != model.spectral_background)
        {
            return Err("Frozen reference selection does not match the accepted model".into());
        }
        Ok(())
    }

    pub(crate) fn validate_basis(
        &self,
        model: &CompensationState,
        raw: &crate::model::Dataset,
    ) -> Result<(), String> {
        if self.detectors.len() != model.channels.len()
            || self
                .detectors
                .iter()
                .zip(&model.channels)
                .any(|(name, i)| raw.channels.get(*i).is_none_or(|c| &c.name != name))
        {
            return Err("Frozen reference detector basis does not match the sample".into());
        }
        Ok(())
    }

    pub(crate) fn rebuild(
        &self,
        palette: &CompensationPalette,
        current: &CompensationState,
    ) -> Result<CompensationState, String> {
        if self.native_calibration.is_some() {
            return crate::native_copied_calibration::adapted_snapshot(self)?
                .rebuild(palette, current);
        }
        if crate::fcs_spectral_model::has_import_context(self) {
            return crate::fcs_spectral_model::adapt_frozen(self)?.rebuild(palette, current);
        }
        if self.calibration_context.is_some() {
            return self.adapted_snapshot()?.rebuild(palette, current);
        }
        let mut chosen = vec![];
        for source in &self.sources {
            if palette.disabled_sources.contains(&source.name)
                || (source.role == SourceRole::Af && source.owner != palette.active_owner)
            {
                continue;
            }
            let option = source
                .options
                .iter()
                .find(|o| self.selected.get(&source.name) == Some(&o.id))
                .ok_or("Frozen source selection is missing")?;
            if let Some(error) = &option.unavailable_reason {
                return Err(format!(
                    "Frozen reference is unavailable: {}: {error}",
                    source.name
                ));
            }
            if option.values.is_some() {
                chosen.push((source, option));
            }
        }
        let outputs: Vec<_> = chosen
            .iter()
            .map(|(_, o)| o.source.as_ref().unwrap().clone())
            .collect();
        let mut model = current.clone();
        model.residual_full_matrix = self.residual_full_matrix;
        model.matrix = (0..self.detectors.len())
            .map(|i| {
                chosen
                    .iter()
                    .map(|(_, o)| o.values.as_ref().unwrap()[i])
                    .collect()
            })
            .collect();
        model.source_channels = Some(outputs.clone());
        model.spectral_bases = if self.paired {
            Some(crate::compensation::paired_bases(
                &self.detectors,
                &outputs,
            )?)
        } else {
            None
        };
        model.spectral_background = None;
        if let Some(bg) = self
            .backgrounds
            .iter()
            .find(|b| Some(&b.owner) == palette.active_owner.as_ref())
        {
            let mut values = vec![0.; self.detectors.len()];
            let mut any = false;
            for family in &bg.families {
                let applies = |source: &FrozenSource| {
                    !self.paired
                        || source.name.ends_with("-H")
                            == self.detectors[family.detector_indices[0]].ends_with("-H")
                };
                if !chosen.iter().any(|(s, _)| applies(s))
                    || crate::fcs_spectral_model::suppresses_background(
                        self,
                        palette,
                        family.detector_indices[0],
                    )
                    || chosen
                        .iter()
                        .any(|(s, _)| s.role == SourceRole::Af && applies(s))
                {
                    continue;
                }
                if let Some(error) = &family.unavailable_reason {
                    return Err(format!(
                        "Frozen background is unavailable: {}: {error}",
                        bg.owner
                    ));
                }
                if let Some(background) = &family.values {
                    for (i, value) in family.detector_indices.iter().zip(background) {
                        values[*i] = *value;
                    }
                    any = true;
                }
            }
            if any {
                model.spectral_background = Some(SpectralBackground {
                    detector_values: values,
                    addback: BackgroundAddback::SourceWorkflow {
                        normalization_indices: chosen
                            .iter()
                            .map(|(_, o)| o.normalization_index)
                            .collect(),
                    },
                });
            }
        }
        let indices: Vec<_> = outputs
            .iter()
            .map(|o| {
                self.residual_names
                    .iter()
                    .position(|n| n == &o.name)
                    .unwrap()
            })
            .collect();
        model.residual_matrix = Some(
            indices
                .iter()
                .map(|i| {
                    indices
                        .iter()
                        .map(|j| self.residual_matrix[*i][*j])
                        .collect()
                })
                .collect(),
        );
        Ok(model)
    }
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SelectionChange {
    pub(crate) source_name: String,
    pub(crate) option_id: String,
}
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ApplyCopiedReferences {
    pub(crate) sample_id: String,
    pub(crate) active_owner: Option<String>,
    pub(crate) disabled_sources: Vec<String>,
    #[serde(default)]
    pub(crate) selections: Vec<SelectionChange>,
}

impl Session {
    pub(crate) fn reset_copied_residual(&mut self, model: CompensationState) -> Result<(), String> {
        let sample = self.active()?;
        let mut snapshot = CompensationSnapshot::from_sample(sample);
        let frozen = snapshot
            .palette
            .as_mut()
            .and_then(|p| p.frozen.as_mut())
            .ok_or("No frozen reference snapshot is available")?;
        frozen.inherit_residual(None, None)?;
        snapshot.model = Some(model);
        snapshot.source_id = None;
        snapshot.legacy = false;
        crate::auto_compensation_live::mark_manual_change(&mut snapshot, sample.base_data())?;
        crate::reference_spectra_session::sync_reference_solver(&mut snapshot, sample)?;
        let changes = self.reconcile_auto_candidates(vec![snapshot], &[], false)?;
        self.apply_compensation_snapshots(&changes, true)
    }

    pub(crate) fn apply_copied_references(&mut self, payload: Value) -> Result<(), String> {
        let request: ApplyCopiedReferences =
            serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let mut snapshot = self.stage_copied_references(request, None)?;
        crate::native_copied_calibration::finish_editor_draft(&mut snapshot);
        let changes = self.reconcile_auto_candidates(vec![snapshot], &[], false)?;
        self.apply_compensation_snapshots(&changes, true)
    }

    pub(crate) fn stage_copied_references(
        &self,
        request: ApplyCopiedReferences,
        draft: Option<CompensationSnapshot>,
    ) -> Result<CompensationSnapshot, String> {
        self.stage_copied_configuration(request, draft, true)
    }

    /// Output availability and active background select from the accepted
    /// reference basis. Native fluorochrome settings do not publish the stored
    /// source alternatives, even when a toggle returns to its opening state.
    pub(crate) fn stage_copied_outputs(
        &self,
        sample_id: String,
        active_owner: Option<String>,
        disabled_sources: Vec<String>,
        draft: Option<CompensationSnapshot>,
    ) -> Result<CompensationSnapshot, String> {
        self.stage_copied_configuration(
            ApplyCopiedReferences {
                sample_id,
                active_owner,
                disabled_sources,
                selections: Vec::new(),
            },
            draft,
            false,
        )
    }

    fn stage_copied_configuration(
        &self,
        request: ApplyCopiedReferences,
        draft: Option<CompensationSnapshot>,
        commit_sources: bool,
    ) -> Result<CompensationSnapshot, String> {
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == request.sample_id)
            .ok_or("Sample does not exist")?;
        if sample.spectral_control.is_some() || sample.compensation_source_id.is_some() {
            return Err("Frozen references require an independent sample".into());
        }
        let mut snapshot = draft.unwrap_or_else(|| CompensationSnapshot::from_sample(sample));
        let current = snapshot
            .model
            .as_ref()
            .ok_or("Frozen references require a spectral model")?;
        let mut palette = snapshot
            .palette
            .clone()
            .ok_or("No frozen reference snapshot is available")?;
        let mut frozen = palette
            .frozen
            .take()
            .ok_or("No frozen reference snapshot is available")?;
        frozen.validate(&palette, current)?;
        frozen.validate_basis(current, sample.base_data())?;
        if let Some(full) = snapshot.native_residual_state() {
            frozen.overlay_native_residual(full);
        } else {
            frozen.overlay_residual(current)?;
        }
        if commit_sources {
            crate::native_copied_calibration::commit_editor_setup(&mut frozen)?;
        }
        let mut changed = BTreeMap::<String, SourceSelection>::new();
        let mut explicit = BTreeMap::<&str, &str>::new();
        let mut seen = BTreeSet::new();
        for selection in &request.selections {
            if !seen.insert(&selection.source_name) {
                return Err("Duplicate frozen source selection".into());
            }
            let source = frozen
                .sources
                .iter()
                .find(|s| s.name == selection.source_name)
                .ok_or("Unknown frozen source")?;
            let option = source
                .options
                .iter()
                .find(|o| o.id == selection.option_id)
                .ok_or("Unknown frozen reference option")?;
            explicit.insert(&selection.source_name, &selection.option_id);
            let key = base(&source.name, frozen.paired).to_owned();
            if changed
                .insert(key, option.origin.clone())
                .is_some_and(|old| !frozen.same_source_origin(&old, &option.origin))
            {
                return Err("Frozen H/A source selections must use the same origin".into());
            }
        }
        for source in &frozen.sources {
            if let Some(origin) = changed.get(base(&source.name, frozen.paired)) {
                let option = if let Some(id) = explicit.get(source.name.as_str()) {
                    source
                        .options
                        .iter()
                        .find(|o| o.id == *id)
                        .ok_or("Unknown frozen reference option")?
                } else {
                    frozen.paired_origin_option(source, origin)?
                };
                if option.values.is_none() && option.unavailable_reason.is_none() {
                    // An actually absent reference axis is removed, unlike a
                    // hidden/disabled output whose coefficients remain stored.
                    let index = frozen
                        .residual_names
                        .iter()
                        .position(|n| n == &source.name)
                        .unwrap();
                    for j in 0..frozen.residual_names.len() {
                        frozen.residual_matrix[index][j] = if index == j { 1. } else { 0. };
                        frozen.residual_matrix[j][index] = if index == j { 1. } else { 0. };
                    }
                }
                frozen
                    .selected
                    .insert(source.name.clone(), option.id.clone());
            }
        }
        if commit_sources {
            crate::native_copied_calibration::sync_inventory_selection(&mut frozen, &changed)?;
            if let Some(alternatives) = frozen
                .native_calibration
                .as_mut()
                .and_then(|context| context.alternative_setup.as_mut())
            {
                alternatives.selected = frozen.selected.clone();
            }
        }
        if !unique(&request.disabled_sources)
            || request
                .disabled_sources
                .iter()
                .any(|n| !frozen.sources.iter().any(|s| &s.name == n))
        {
            return Err("Invalid disabled frozen reference outputs".into());
        }
        // One fluorochrome toggle affects both available pulse families.
        let disabled_bases: BTreeSet<_> = request
            .disabled_sources
            .iter()
            .map(|n| base(n, frozen.paired))
            .collect();
        palette.disabled_sources = frozen
            .sources
            .iter()
            .filter(|s| disabled_bases.contains(base(&s.name, frozen.paired)))
            .map(|s| s.name.clone())
            .collect();
        palette.active_owner = request.active_owner;
        if palette
            .active_owner
            .as_ref()
            .is_some_and(|n| !palette.owners.iter().any(|o| &o.name == n))
        {
            return Err("Unknown frozen background owner".into());
        }
        crate::native_copied_calibration::remove::update_template(&mut frozen, Some(&palette))?;
        let model = frozen.rebuild(&palette, current)?;
        model.validate(sample.original.channels.len())?;
        palette.set_available(&model);
        palette.revision = palette
            .revision
            .checked_add(1)
            .ok_or("Copied selection revision exhausted")?;
        palette.frozen = Some(frozen);
        palette.validate(Some(&model))?;
        snapshot.model = Some(model);
        snapshot.palette = Some(palette);
        snapshot.rebuild_native_frozen_state()?;
        Self::protect_copied_model(&mut snapshot, "reference");
        crate::reference_spectra_session::sync_reference_solver(&mut snapshot, sample)?;
        Ok(snapshot)
    }
}
