//! Full-workspace main-editor previews use the real application pipeline on a
//! disposable session. Only a successful final Apply publishes state/history.
use crate::{
    compensation::CompensationState,
    compensation_session::CompensationSnapshot,
    session::{Sample, Session},
};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Opening {
    sample_id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    sample_id: String,
    base: String,
    change: Change,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Change {
    Ordinary {
        model: CompensationState,
        link: Option<bool>,
        auto_calculate: Option<bool>,
        #[serde(default)]
        finalize: bool,
    },
    Model {
        model: CompensationState,
    },
    Residual {
        residual_matrix: Vec<Vec<f64>>,
        #[serde(default)]
        clear_sources: Vec<String>,
    },
    Spectral {
        draft: Value,
    },
    Restore {},
}

// Raw event arrays are immutable within a loaded session. Bind all editable
// metadata and all samples (including linked recipients/control dependencies),
// without serializing event arrays on every keystroke. This is a stale-state
// guard for a live editor, not a portable or cryptographic project identity.
pub(crate) fn sample_context(sample: &Sample) -> Value {
    json!({
        "compensation": CompensationSnapshot::from_sample(sample),
        "import_basis":sample.fcs_import_basis,
        "base_channels":sample.base_data().channels,
        "raw": {"name":sample.original.name,"channels":sample.original.channels,
            "events":sample.original.events(),"metadata":sample.original.metadata,
            "unavailable":sample.original.unavailable_channels},
        "bivariate":sample.bivariate_view,"groups":sample.control_gate_groups,
        "plots":sample.plots,"active_plot":sample.active_plot_id,
        "gates":sample.gates,"selected_gate":sample.selected_gate,
        "settings":sample.settings,"warnings":sample.warnings
    })
}

impl Session {
    pub(crate) fn main_compensation_base(&self, sample_id: &str) -> Result<String, String> {
        let sample = self.active()?;
        if sample.id != sample_id {
            return Err("Main compensation draft requires the active sample".into());
        }
        self.main_compensation_owner_base(sample_id)
    }

    pub(crate) fn main_compensation_owner_base(&self, sample_id: &str) -> Result<String, String> {
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == sample_id)
            .ok_or("Main compensation owner sample does not exist")?;
        if CompensationSnapshot::from_sample(sample).legacy {
            return Err("Main compensation draft requires a reproducible model".into());
        }
        serde_json::to_string(&json!({
            "samples":self.samples.iter().map(sample_context).collect::<Vec<_>>(),
            "active":self.active_id,"next_id":self.next_id,
            "hierarchy":self.experiment_hierarchy,"library":self.spectral_library,
            "ordinary_specimens":self.ordinary_specimens,"specimens":self.spectral_specimens,"audit":self.smart_comp_audit,
            "bivariate":self.bivariate_settings,"axis_preferences":self.emission_axis_preferences,
            "edit_sequence":self.edit_sequence
        }))
        .map_err(|e| e.to_string())
    }

    pub(crate) fn main_compensation_draft(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        if payload.get("specimen_node_id").is_some() {
            return self.ordinary_specimen_main(command, payload);
        }
        if command == "open_main_compensation_draft" {
            let request: Opening = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            let base = self.main_compensation_base(&request.sample_id)?;
            return Ok(json!({"sample_id":request.sample_id,"base":base}));
        }
        let request: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        if self.main_compensation_base(&request.sample_id)? != request.base {
            return Err("Main compensation draft is stale; reopen the editor".into());
        }
        let mut staged = self.clone();
        match request.change {
            Change::Ordinary {
                model,
                link,
                auto_calculate,
                finalize,
            } => {
                staged.stage_main_compensation_modes(
                    model,
                    link,
                    auto_calculate,
                    finalize && command == "apply_main_compensation_draft",
                    command == "apply_main_compensation_draft",
                )?;
            }
            Change::Restore {} => (),
            Change::Model { model } => {
                let accepted = self.active()?.compensation_state.as_ref();
                let spectral = accepted.is_some_and(|m| m.method != "compensation");
                if spectral != (model.method != "compensation") {
                    return Err("Main compensation draft cannot change the analysis method".into());
                }
                if spectral && !model.reference_matches(accepted.unwrap()) {
                    return Err("Main residual edit must preserve the reference model".into());
                }
                model.validate(self.active()?.original.channels.len())?;
                if accepted != Some(&model) {
                    staged.commit_compensation_model(Some(model))?;
                }
            }
            Change::Residual {
                residual_matrix,
                clear_sources,
            } => {
                staged.apply_residual_edit(json!({"sample_id":request.sample_id,
                    "residual_matrix":residual_matrix,"clear_sources":clear_sources}))?;
            }
            Change::Spectral { draft } => {
                if draft.get("sample_id").and_then(Value::as_str) != Some(&request.sample_id) {
                    return Err("Main spectral draft sample does not match the editor".into());
                }
                staged.spectral_draft(draft, true)?;
            }
        }
        let affected: Vec<_> = self
            .samples
            .iter()
            .zip(&staged.samples)
            .filter(|(before, after)| sample_context(before) != sample_context(after))
            .map(|(_, after)| after.id.clone())
            .collect();
        if command == "preview_main_compensation_draft" {
            // Candidate calculations may create a transaction in the clone.
            // Preview must not advertise that transaction as an accepted Undo.
            staged.compensation_history = self.compensation_history.clone();
            staged.compensation_future = self.compensation_future.clone();
            staged.edit_history = self.edit_history.clone();
            staged.edit_future = self.edit_future.clone();
            staged.edit_window_history = self.edit_window_history.clone();
            staged.edit_window_future = self.edit_window_future.clone();
            staged.edit_sequence = self.edit_sequence;
            return Ok(json!({"workspace":staged.view()?,"affected_sample_ids":affected}));
        }
        // Compute the view before publishing as even a late view error must
        // leave accepted models, working values, gates and history untouched.
        let workspace = staged.view()?;
        *self = staged;
        Ok(workspace)
    }
}
