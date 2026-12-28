//! Frozen spectral selection context. Names are historical identities here,
//! never live links to donor samples or a replacement for alternate spectra.
use crate::{
    compensation::CompensationState, compensation_session::CompensationSnapshot, session::Sample,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PaletteOriginKind {
    Sample,
    SpectralSpecimen,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PaletteOrigin {
    pub kind: PaletteOriginKind,
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PaletteOwner {
    pub name: String,
    pub af: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CompensationPalette {
    /// Distinguishes an explicit new copy from unchanged retained context.
    pub revision: u64,
    pub origin: PaletteOrigin,
    pub owners: Vec<PaletteOwner>,
    pub dyes: Vec<String>,
    pub active_owner: Option<String>,
    pub disabled_sources: Vec<String>,
    /// Accepted outputs, distinct from declarations omitted by an empty fit.
    pub available_sources: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frozen: Option<crate::frozen_references::FrozenReferenceSetup>,
}

fn unique(values: &[String]) -> bool {
    values.len() <= 4096
        && values.iter().all(|s| !s.is_empty() && s.len() <= 4096)
        && values.iter().collect::<BTreeSet<_>>().len() == values.len()
}

impl CompensationPalette {
    pub(crate) fn owner_map(&self) -> BTreeMap<String, BTreeSet<String>> {
        self.owners
            .iter()
            .map(|o| (o.name.clone(), o.af.iter().cloned().collect()))
            .collect()
    }
    pub(crate) fn set_available(&mut self, model: &CompensationState) {
        self.available_sources = model
            .source_channels
            .as_ref()
            .map(|v| v.iter().map(|c| c.name.clone()).collect())
            .unwrap_or_default();
    }
    pub(crate) fn validate(&self, model: Option<&CompensationState>) -> Result<(), String> {
        let model = model
            .filter(|m| m.method != "compensation")
            .ok_or("Copied spectral selections require a spectral model")?;
        let owners: Vec<_> = self.owners.iter().map(|o| o.name.clone()).collect();
        let names: Vec<_> = self
            .dyes
            .iter()
            .cloned()
            .chain(self.owners.iter().flat_map(|o| o.af.iter().cloned()))
            .collect();
        if !unique(&owners)
            || !unique(&names)
            || !unique(&self.disabled_sources)
            || !unique(&self.available_sources)
            || self.revision == 0
            || self.origin.id.is_empty()
            || self.origin.id.len() > 4096
            || self.origin.name.len() > 4096
            || self
                .active_owner
                .as_ref()
                .is_some_and(|owner| !owners.contains(owner))
            || self.disabled_sources.iter().any(|s| !names.contains(s))
        {
            return Err("Invalid copied spectral selection identities".into());
        }
        let active: Vec<_> = self
            .dyes
            .iter()
            .chain(
                self.owners
                    .iter()
                    .filter(|o| Some(&o.name) == self.active_owner.as_ref())
                    .flat_map(|o| o.af.iter()),
            )
            .collect();
        let applied: Vec<_> = model
            .source_channels
            .as_ref()
            .ok_or("Copied spectral selections require output identities")?
            .iter()
            .map(|c| c.name.clone())
            .collect();
        if applied != self.available_sources
            || self
                .available_sources
                .iter()
                .any(|s| !active.contains(&s) || self.disabled_sources.contains(s))
        {
            return Err("Copied spectral selections do not match accepted outputs".into());
        }
        if let Some(frozen) = &self.frozen {
            frozen.validate(self, model)?;
        }
        Ok(())
    }
}

/// Retain context across coefficient/solver/residual edits. New output roles,
/// background values, ordinary replacement and clear must not inherit it.
pub(crate) fn reconcile_context(change: &mut CompensationSnapshot, sample: &Sample) {
    if change.palette.is_none() {
        return;
    }
    if change.spectral.is_some()
        || change
            .model
            .as_ref()
            .is_none_or(|m| m.method == "compensation")
    {
        change.palette = None;
    } else if change.palette == sample.compensation_palette {
        // Explicit residual-model upgrades retain latent coefficients. A downgrade
        // must replace the complete frozen domain rather than discard its profile.
        if change
            .model
            .as_ref()
            .is_some_and(|m| m.residual_full_matrix)
        {
            if let Some(frozen) = change.palette.as_mut().and_then(|p| p.frozen.as_mut()) {
                frozen.residual_full_matrix = true;
            }
        }
        let retains = sample
            .compensation_state
            .as_ref()
            .zip(change.model.as_ref())
            .is_some_and(|(before, after)| {
                before.source_channels == after.source_channels
                    && before.spectral_bases == after.spectral_bases
                    && before.spectral_background == after.spectral_background
            });
        if !retains {
            change.palette = None;
        } else if sample
            .compensation_state
            .as_ref()
            .zip(change.model.as_ref())
            .is_some_and(|(before, after)| {
                before.matrix != after.matrix || before.channels != after.channels
            })
        {
            // A manual reference edit supersedes captured numerical options.
            // Residual/solver edits keep the snapshot and its latent axes.
            change.palette.as_mut().unwrap().frozen = None;
        }
    }
}
