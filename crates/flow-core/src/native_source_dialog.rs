//! Source-dialog events and numerical publication are staged together. The
//! browser never submits replacement native reference metadata or calculated
//! event values; preview and Apply execute the same engine path.
use crate::{
    compensation_session::CompensationSnapshot,
    session::Session,
    spectral_native_selection::{prepare_source_apply, NativeSourceAction},
    spectral_specimen::{SourceSelection, SpecimenConfig, SpectralSpecimen},
};
use serde::{Deserialize, Serialize};

#[path = "native_control_source_dialog.rs"]
mod control;
#[path = "native_reference_dialog.rs"]
mod reference;
#[path = "native_residual_dialog.rs"]
mod residual;
use residual::{DialogDraft, NativeDialogAction};
use serde_json::{json, Value};
use std::collections::BTreeMap;

type ResidualColumn = BTreeMap<String, f64>;
type ResidualColumns = BTreeMap<String, ResidualColumn>;
pub(crate) type ResidualChanges = BTreeMap<String, ResidualColumns>;

pub(crate) struct PreparedNativeSources {
    pub config: SpecimenConfig,
    pub residuals: ResidualChanges,
    pub removed: Vec<String>,
}

fn yes() -> bool {
    true
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum NativeDialogScope {
    #[default]
    Specimen,
    Control {
        sample_id: String,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    #[serde(default)]
    scope: NativeDialogScope,
    id: String,
    expected_config: SpecimenConfig,
    actions: Vec<NativeDialogAction>,
    #[serde(default)]
    base: Option<String>,
    /// Native personal preference defaults to true; it is not NCF metadata.
    #[serde(default = "yes")]
    allow_different_control_gains: bool,
}

impl Session {
    /// Native group dialogs carry an independent spillover draft. Even an
    /// unchecked main-source event copies/resets that dye's columns; final
    /// selected controls receive those columns on Apply. Self-only group events
    /// do not edit this draft (individual-sample dialogs are a separate path).
    pub(crate) fn native_dialog_residuals(
        &self,
        old: &SpectralSpecimen,
        config: &SpecimenConfig,
        actions: &[NativeSourceAction],
    ) -> Result<
        (
            ResidualChanges,
            crate::native_owner_residual::NativeOwnerResidual,
        ),
        String,
    > {
        let registry = old
            .config
            .native_projection
            .as_ref()
            .and_then(|n| n.rebuild.as_ref())
            .and_then(|r| r.source_registry.as_ref())
            .ok_or("Native source dialog requires the complete original source registry")?;
        let first = registry
            .controls
            .first()
            .ok_or("Native source dialog has no control sample")?;
        let target = self
            .samples
            .iter()
            .find(|s| s.id == first.sample_id)
            .ok_or("Native source dialog control sample is missing")?;
        let (names, residual_matrix, mut full_matrix) = if let Some(owner) = old
            .config
            .native_projection
            .as_ref()
            .and_then(|n| n.owner_residual.as_ref())
        {
            (
                owner.source_names.clone(),
                Some(owner.matrix.clone()),
                owner.full_matrix,
            )
        } else {
            let candidates: Vec<_> = self
                .samples
                .iter()
                .map(CompensationSnapshot::from_sample)
                .collect();
            let model = self
                .build_specimen_copy_model(old, target, None, &[], &candidates)?
                .ok_or("Native source dialog owner model is unavailable")?;
            (
                model
                    .source_channels
                    .as_deref()
                    .unwrap_or_default()
                    .iter()
                    .map(|c| c.name.clone())
                    .collect(),
                model.residual_matrix,
                model.residual_full_matrix,
            )
        };
        let mut draft: ResidualColumns = names
            .iter()
            .enumerate()
            .map(|(col, source)| {
                (
                    source.clone(),
                    names
                        .iter()
                        .enumerate()
                        .map(|(row, detector)| {
                            (
                                detector.clone(),
                                residual_matrix
                                    .as_ref()
                                    .map_or(f64::from(row == col), |matrix| matrix[row][col]),
                            )
                        })
                        .collect(),
                )
            })
            .collect();
        for action in actions {
            let NativeSourceAction::MainSource { selection, .. } = action else {
                continue;
            };
            let (dye, name) = match selection {
                SourceSelection::Control { sample_id } => {
                    let row = registry
                        .controls
                        .iter()
                        .find(|c| &c.sample_id == sample_id)
                        .ok_or("Native source dialog control row is missing")?;
                    (&row.dye, &row.source_name)
                }
                SourceSelection::Library { setup_id } => {
                    let row = registry
                        .libraries
                        .iter()
                        .find(|l| l.sources.values().any(|id| id == setup_id))
                        .ok_or("Native source dialog library row is missing")?;
                    (&row.dye, &row.source_name)
                }
                SourceSelection::OwnerBaseline => {
                    return Err("Native source dialog requires a control or library row".into())
                }
            };
            let control = registry.sample_order.iter().find_map(|id| {
                registry
                    .controls
                    .iter()
                    .find(|c| &c.sample_id == id && &c.dye == dye && &c.source_name == name)
            });
            full_matrix |= control
                .and_then(|c| self.samples.iter().find(|s| s.id == c.sample_id))
                .and_then(|s| s.spectral_control.as_ref())
                .and_then(|c| c.source_model.as_ref())
                .is_some_and(|m| m.residual_full_matrix);
            let output_names: Vec<_> = registry
                .controls
                .iter()
                .filter(|c| &c.dye == dye)
                .flat_map(|c| c.sources.iter())
                .chain(
                    registry
                        .libraries
                        .iter()
                        .filter(|l| &l.dye == dye)
                        .flat_map(|l| l.sources.keys()),
                )
                .cloned()
                .collect();
            for output in output_names {
                let owned = control
                    .and_then(|c| self.samples.iter().find(|s| s.id == c.sample_id))
                    .and_then(|s| s.spectral_control.as_ref())
                    .and_then(|c| c.residual_columns.get(&output));
                let rows: std::collections::BTreeSet<_> = names
                    .iter()
                    .cloned()
                    .chain(owned.into_iter().flat_map(|col| col.keys().cloned()))
                    .chain(std::iter::once(output.clone()))
                    .collect();
                let column = rows
                    .into_iter()
                    .map(|row| {
                        let value = crate::spectral_specimen::published_residual(
                            owned.and_then(|col| col.get(&row)).copied(),
                            row == output,
                        );
                        (row, value)
                    })
                    .collect();
                draft.insert(output, column);
            }
        }
        let final_registry = config
            .native_projection
            .as_ref()
            .unwrap()
            .rebuild
            .as_ref()
            .unwrap()
            .source_registry
            .as_ref()
            .unwrap();
        let mut changes = BTreeMap::new();
        let rows = final_registry
            .controls
            .iter()
            .filter(|c| c.selected)
            .map(|r| (&r.sample_id, &r.sources))
            .chain(
                crate::native_af::profile(config)
                    .into_iter()
                    .flat_map(|p| &p.unstained_controls)
                    .map(|r| (&r.sample_id, &r.af_sources)),
            );
        for (sample_id, sources) in rows {
            let control = self
                .samples
                .iter()
                .find(|s| &s.id == sample_id)
                .and_then(|s| s.spectral_control.as_ref())
                .ok_or("Native source dialog control state is missing")?;
            let mut columns = control.residual_columns.clone();
            for output in sources {
                let column = draft
                    .get(output)
                    .cloned()
                    .unwrap_or_else(|| BTreeMap::from([(output.clone(), 1.)]));
                columns.insert(output.clone(), column);
            }
            changes.insert(sample_id.clone(), columns);
        }
        let source_names: Vec<_> = names
            .iter()
            .cloned()
            .chain(draft.keys().cloned())
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect();
        let matrix = source_names
            .iter()
            .map(|target| {
                source_names
                    .iter()
                    .map(|source| {
                        draft
                            .get(source)
                            .and_then(|col| col.get(target))
                            .copied()
                            .unwrap_or(f64::from(source == target))
                    })
                    .collect()
            })
            .collect();
        Ok((
            changes,
            crate::native_owner_residual::NativeOwnerResidual {
                disabled_parameters: vec![],
                hidden_parameters: vec![],
                source_names,
                matrix,
                full_matrix,
            },
        ))
    }

    /// Shared preparation for the ordered dialog and explicit main choices in
    /// the general editor. Both must rebuild the registry, residual draft and
    /// calibrated references before publishing any recipient.
    pub(crate) fn prepare_native_sources(
        &self,
        old: &SpectralSpecimen,
        mut config: SpecimenConfig,
        actions: &[NativeSourceAction],
        allow_different_control_gains: bool,
    ) -> Result<PreparedNativeSources, String> {
        prepare_source_apply(&mut config, actions)?;
        // Validate participants before rebuilding/pruning the visible output
        // domain: an unselected control can still be a same-dye self source.
        self.require_native_source_validation_available(&config)?;
        crate::spectral_native_projection::rebuild_after_source_apply(
            &mut config,
            allow_different_control_gains,
        )?;
        let removed: Vec<_> = old
            .config
            .sources
            .iter()
            .filter(|s| {
                !config
                    .sources
                    .iter()
                    .any(|new| new.source_name == s.source_name)
            })
            .map(|s| s.source_name.clone())
            .collect();
        // Ownership survives owner-domain changes; stale optional selections do
        // not. The source helper resolves self references before this pruning.
        for member in &mut config.members {
            member.disabled_sources.retain(|s| !removed.contains(s));
            member
                .overrides
                .retain(|s| !removed.contains(&s.source_name));
            member
                .residual_overrides
                .retain(|s| !removed.contains(&s.source_name));
        }
        let (residuals, owner) = self.native_dialog_residuals(old, &config, actions)?;
        config.native_projection.as_mut().unwrap().owner_residual = Some(owner);
        Ok(PreparedNativeSources {
            config,
            residuals,
            removed,
        })
    }

    pub(crate) fn prepare_native_config_sources(
        &self,
        old: &SpectralSpecimen,
        config: SpecimenConfig,
    ) -> Result<Option<PreparedNativeSources>, String> {
        if old
            .config
            .native_projection
            .as_ref()
            .and_then(|n| n.rebuild.as_ref())
            .and_then(|r| r.source_registry.as_ref())
            .is_none()
        {
            return Ok(None);
        }
        let actions: Vec<_> = config
            .sources
            .iter()
            .filter(|source| {
                old.config
                    .sources
                    .iter()
                    .find(|s| s.source_name == source.source_name)
                    .map(|s| &s.selection)
                    != Some(&source.selection)
            })
            .map(|source| NativeSourceAction::MainSource {
                selection: source.selection.clone(),
                checked: true,
            })
            .collect();
        if actions.is_empty() {
            return Ok(None);
        }
        self.prepare_native_sources(old, config, &actions, true)
            .map(Some)
    }

    pub(crate) fn native_source_dialog(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        let request: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let apply = command == "apply_native_source_dialog";
        if request.actions.len() > 512 || (apply && request.actions.is_empty()) {
            return Err("Native source Apply requires one to 512 operations".into());
        }
        let base = json!({"scope":request.scope,"id":request.id,"actions":request.actions,
            "allow_different_control_gains":request.allow_different_control_gains,
            "state":self.aggregate_draft_base()})
        .to_string();
        if (apply && request.base.as_deref() != Some(base.as_str()))
            || request.base.as_ref().is_some_and(|old| old != &base)
        {
            return Err("Native source preview is stale; preview the changes again".into());
        }
        let old = self
            .spectral_specimens
            .iter()
            .find(|g| g.id == request.id)
            .ok_or("Spectral specimen does not exist")?;
        if old.config != request.expected_config {
            return Err("Native source configuration changed; reopen the source dialog".into());
        }
        if old
            .config
            .native_projection
            .as_ref()
            .and_then(|n| n.rebuild.as_ref())
            .and_then(|r| r.source_registry.as_ref())
            .is_none()
        {
            return Err(
                "Native source dialog requires the complete original source registry".into(),
            );
        }
        let dialog = self.interpret_native_dialog(old, &request.scope, &request.actions)?;
        let (staged, removed, target_residual) = match &request.scope {
            NativeDialogScope::Control { sample_id } => self.stage_native_control_dialog(
                old,
                sample_id,
                &dialog,
                request.allow_different_control_gains,
            )?,
            NativeDialogScope::Specimen => {
                let (staged, removed) = self.publish_native_residual_group(
                    old,
                    &dialog,
                    request.allow_different_control_gains,
                )?;
                (staged, removed, dialog.diagnostic())
            }
        };
        if apply {
            let view = staged.view()?;
            *self = staged;
            return Ok(view);
        }
        let reference = self.native_dialog_reference(
            old,
            &request.scope,
            &dialog,
            request.allow_different_control_gains,
        )?;
        let config = &staged
            .spectral_specimens
            .iter()
            .find(|g| g.id == request.id)
            .unwrap()
            .config;
        let pending: Vec<_> = staged
            .samples
            .iter()
            .filter(|s| {
                s.spectral_control
                    .as_ref()
                    .is_some_and(|c| c.specimen_id == request.id && c.manual_unmix_required)
            })
            .map(|s| s.id.clone())
            .collect();
        let affected: Vec<_> = staged
            .samples
            .iter()
            .zip(&self.samples)
            .filter(|(a, b)| {
                CompensationSnapshot::from_sample(a) != CompensationSnapshot::from_sample(b)
            })
            .map(|(s, _)| s.id.clone())
            .collect();
        Ok(json!({"config":config,"base":base,"scope":request.scope,
            "affected_samples":affected,"manual_pending":pending,"removed_sources":removed,
            "residual":dialog.diagnostic(),"target_residual":target_residual,"reference":reference,
            "context":crate::native_af::dialog_context(&old.config, match &request.scope { NativeDialogScope::Specimen=>None,NativeDialogScope::Control{sample_id}=>Some(sample_id) })}))
    }
}
