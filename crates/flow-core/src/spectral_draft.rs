//! Ordered, metadata-only previews and one-transaction application of an
//! independent copied spectral setup. Raw events never enter the draft payload.
use crate::{
    compensation::CompensationState,
    compensation_session::CompensationSnapshot,
    copy_palette::CompensationPalette,
    frozen_references::{ApplyCopiedReferences, FrozenReferenceSetup, SelectionChange},
    session::Session,
    spectral_library::Calibration,
};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Baseline {
    model: CompensationState,
    palette: CompensationPalette,
    acquisition_calibration: Option<Calibration>,
}
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Family {
    Height,
    Area,
    Other,
}
impl Family {
    fn contains(&self, name: &str) -> bool {
        match self {
            Self::Height => name.ends_with("-H"),
            Self::Area => name.ends_with("-A"),
            Self::Other => !name.ends_with("-H") && !name.ends_with("-A"),
        }
    }
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Operation {
    ImportSources {
        entries: Vec<crate::native_copied_import::ImportedRecord>,
        options: crate::native_import_compatibility::ImportOptions,
        confirm_gain_difference: bool,
        target_fingerprint: String,
    },
    RemoveSource {
        identity: crate::native_copied_calibration::inventory::NativeSetupIdentity,
    },
    Outputs {
        active_owner: Option<String>,
        disabled_sources: Vec<String>,
    },
    References {
        active_owner: Option<String>,
        disabled_sources: Vec<String>,
        #[serde(default)]
        selections: Vec<SelectionChange>,
    },
    Clear {
        family: Family,
    },
    Restore {
        family: Family,
    },
    Residual {
        source_names: Vec<String>,
        matrix: Vec<Vec<f64>>,
    },
    ResetResidual,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    sample_id: String,
    base: Baseline,
    operations: Vec<Operation>,
}

fn restore_sources(frozen: &FrozenReferenceSetup) -> Vec<String> {
    // The saved schema retains declared axes even for an empty fit. Only
    // nonempty selected references belong to the current numerical domain;
    // display, owner activation, and enabled state do not restrict Restore.
    frozen
        .sources
        .iter()
        .filter(|source| {
            source.options.iter().any(|option| {
                frozen.selected.get(&source.name) == Some(&option.id) && option.values.is_some()
            })
        })
        .map(|source| source.name.clone())
        .collect()
}

// Opaque provenance contains JSON numbers. JavaScript round trips 1.0 as 1,
// while serde_json distinguishes their representations. Permit that exact
// numeric equivalence only within the safe integer domain; never approximate
// coefficients or collapse different large integer identities.
fn same_wire_value(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) if a != b => {
            (a.is_f64() || b.is_f64())
                && a.as_f64()
                    .zip(b.as_f64())
                    .is_some_and(|(a, b)| a == b && a.abs() <= 9_007_199_254_740_991.0)
        }
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same_wire_value(a, b))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(key, a)| b.get(key).is_some_and(|b| same_wire_value(a, b)))
        }
        _ => a == b,
    }
}

impl Session {
    pub(crate) fn spectral_draft(&mut self, payload: Value, apply: bool) -> Result<Value, String> {
        let request: Draft = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        if request.operations.len() > 512 || (apply && request.operations.is_empty()) {
            return Err("Spectral draft requires one to 512 operations when applied".into());
        }
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == request.sample_id)
            .ok_or("Sample does not exist")?;
        if sample.spectral_control.is_some()
            || sample.compensation_source_id.is_some()
            || sample
                .compensation_palette
                .as_ref()
                .is_none_or(|p| p.frozen.is_none())
        {
            return Err("Spectral drafts require independent frozen references".into());
        }
        // Exact structural comparison, rather than an approximate value hash or
        // only the palette revision (latent residual edits need not change it).
        if sample.compensation_state.as_ref() != Some(&request.base.model)
            || !same_wire_value(
                &serde_json::to_value(&sample.compensation_palette).map_err(|e| e.to_string())?,
                &serde_json::to_value(&request.base.palette).map_err(|e| e.to_string())?,
            )
            || sample.acquisition_calibration != request.base.acquisition_calibration
        {
            return Err("Spectral draft is stale; reopen the compensation dialog".into());
        }
        let mut staged = CompensationSnapshot::from_sample(sample);
        crate::native_copied_calibration::finish_editor_draft(&mut staged);
        // Opening baseline includes invisible/disabled sources. Ordinary
        // reference changes remap the working matrix, never this baseline.
        let mut restore = request.base.palette.frozen.as_ref().unwrap().clone();
        restore.overlay_residual(&request.base.model)?;
        let baseline_sources = restore_sources(&restore);
        for operation in request.operations {
            match operation {
                Operation::ImportSources {
                    entries,
                    options,
                    confirm_gain_difference,
                    target_fingerprint,
                } => {
                    staged = self.stage_native_library_import(
                        &request.sample_id,
                        crate::native_copied_import::Batch {
                            entries,
                            options,
                            confirm_gain_difference,
                            target_fingerprint,
                        },
                        Some(staged),
                    )?;
                }
                Operation::RemoveSource { identity } => {
                    staged = self.stage_copied_removal(
                        request.sample_id.clone(),
                        identity,
                        Some(staged),
                    )?;
                }
                Operation::Outputs {
                    active_owner,
                    disabled_sources,
                } => {
                    staged = self.stage_copied_outputs(
                        request.sample_id.clone(),
                        active_owner,
                        disabled_sources,
                        Some(staged),
                    )?;
                }
                Operation::References {
                    active_owner,
                    disabled_sources,
                    selections,
                } => {
                    staged = self.stage_copied_references(
                        ApplyCopiedReferences {
                            sample_id: request.sample_id.clone(),
                            active_owner,
                            disabled_sources,
                            selections,
                        },
                        Some(staged),
                    )?;
                }
                operation => {
                    let current = staged
                        .model
                        .as_ref()
                        .ok_or("Frozen references require a spectral model")?;
                    let eligible =
                        Self::independent_residual_edit_sources(current, staged.palette.as_ref())?;
                    let mut model = current.clone();
                    let palette = staged.palette.as_mut().unwrap();
                    let frozen = palette.frozen.as_mut().unwrap();
                    frozen.overlay_residual(current)?;
                    match operation {
                        Operation::Restore { family } => {
                            let numeric = restore_sources(frozen);
                            if !numeric.iter().any(|n| family.contains(n)) {
                                return Err(
                                    "No restorable residual sources in the selected family".into(),
                                );
                            }
                            let original_axes: Vec<_> = frozen
                                .residual_names
                                .iter()
                                .map(|name| {
                                    baseline_sources
                                        .contains(name)
                                        .then(|| {
                                            restore.residual_names.iter().position(|n| n == name)
                                        })
                                        .flatten()
                                })
                                .collect();
                            for (j, source) in frozen.residual_names.iter().enumerate() {
                                if family.contains(source) && numeric.contains(source) {
                                    for (i, row) in frozen.residual_matrix.iter_mut().enumerate() {
                                        if !numeric.contains(&frozen.residual_names[i]) {
                                            continue;
                                        }
                                        row[j] = original_axes[i]
                                            .zip(original_axes[j])
                                            .map_or(if i == j { 1. } else { 0. }, |(a, b)| {
                                                restore.residual_matrix[a][b]
                                            });
                                    }
                                }
                            }
                            frozen.write_residual(&mut model)?;
                        }
                        Operation::Clear { family } => {
                            let chosen: Vec<_> = eligible
                                .iter()
                                .filter(|name| family.contains(name))
                                .collect();
                            if chosen.is_empty() {
                                return Err(
                                    "No editable residual sources in the selected family".into()
                                );
                            }
                            for (j, source) in frozen.residual_names.iter().enumerate() {
                                if chosen.contains(&source) {
                                    for (i, row) in frozen.residual_matrix.iter_mut().enumerate() {
                                        row[j] = if i == j { 1. } else { 0. };
                                    }
                                }
                            }
                            frozen.write_residual(&mut model)?;
                        }
                        Operation::ResetResidual => {
                            frozen.inherit_residual(None, None)?;
                            frozen.write_residual(&mut model)?;
                        }
                        Operation::Residual {
                            source_names,
                            matrix,
                        } => {
                            let expected: Vec<_> = model
                                .source_channels
                                .as_ref()
                                .unwrap()
                                .iter()
                                .map(|c| c.name.clone())
                                .collect();
                            if source_names != expected {
                                return Err(
                                    "Spectral draft residual axes do not match its current outputs"
                                        .into(),
                                );
                            }
                            model.residual_matrix = Some(matrix);
                            model.validate(sample.original.channels.len())?;
                            frozen.overlay_residual(&model)?;
                        }
                        Operation::References { .. }
                        | Operation::Outputs { .. }
                        | Operation::RemoveSource { .. }
                        | Operation::ImportSources { .. } => unreachable!(),
                    }
                    model.validate(sample.original.channels.len())?;
                    palette.validate(Some(&model))?;
                    staged.model = Some(model);
                    // Residual edits change both the execution matrix and its
                    // complete native carrier. Keep that carrier current before
                    // a later References operation reads it from this draft.
                    staged.rebuild_native_frozen_state()?;
                }
            }
        }
        let model = staged.model.as_ref().unwrap();
        if !apply {
            let mut table = crate::native_copied_calibration::inventory::source_table(
                staged.palette.as_ref().unwrap().frozen.as_ref().unwrap(),
            );
            if sample.is_only_unmixed() {
                for row in &mut table.rows {
                    row.remove.available = false;
                    row.remove.reason =
                        Some("Native source removal requires detector observations".into());
                }
            }
            return Ok(json!({"model":model,
                "native_source_table":table,
                "editor_frozen":crate::native_copied_calibration::editor_snapshot(staged.palette.as_ref().unwrap().frozen.as_ref().unwrap())?,
                "palette":staged.palette,
                "residual_restore_sources":restore_sources(staged.palette.as_ref().unwrap().frozen.as_ref().unwrap()),
                "residual_edit_sources":Self::independent_residual_edit_sources(model, staged.palette.as_ref())?}));
        }
        crate::native_copied_calibration::finish_editor_draft(&mut staged);
        staged.legacy = false;
        crate::auto_compensation_live::mark_manual_change(&mut staged, sample.base_data())?;
        crate::reference_spectra_session::sync_reference_solver(&mut staged, sample)?;
        let changes = self.reconcile_auto_candidates(vec![staged], &[], false)?;
        self.apply_compensation_snapshots(&changes, true)?;
        self.view()
    }
}
