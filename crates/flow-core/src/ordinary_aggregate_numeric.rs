//! Numeric recipes for the registry-owned aggregate. Detector metadata is read
//! from its representative donor; no donor is ever installed as the aggregate.
use crate::{
    matrix_cell::{self, Scope},
    ordinary_control_ownership::NamedOrdinaryMatrix,
    ordinary_specimen::OrdinarySpecimen,
    session::{Sample, Session},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Base {
    Opening,
    Automatic,
    Cleared,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CellScope {
    Parameter,
    Detector,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Edit {
    pub source: String,
    pub target: String,
    pub percent: f64,
    pub scope: CellScope,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PasteEdit {
    pub paste: crate::matrix_clipboard::Paste,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(untagged)]
pub(crate) enum Step {
    Cell(Edit),
    Clipboard(PasteEdit),
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Plan {
    pub base: Base,
    pub edits: Vec<Step>,
}
#[derive(Serialize)]
pub(crate) struct Resolution {
    pub model: NamedOrdinaryMatrix,
    pub failures: Vec<Value>,
    pub attempted: usize,
    pub applied: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clipboard: Option<Value>,
}
impl Session {
    fn aggregate_metadata<'a>(&'a self, group: &OrdinarySpecimen) -> Result<&'a Sample, String> {
        let first = group
            .config
            .controls
            .first()
            .ok_or("Ordinary specimen has no controls")?;
        self.samples
            .iter()
            .find(|s| s.id == first.sample_id)
            .ok_or_else(|| "Ordinary donor does not exist".into())
    }
    pub(crate) fn aggregate_detector_layout(
        &self,
        group: &OrdinarySpecimen,
    ) -> Result<Value, String> {
        let sample = self.aggregate_metadata(group)?;
        let layout = crate::quick_pulse_identity::matrix_layout(sample.base_data())?;
        let mut value = serde_json::to_value(layout).map_err(|e| e.to_string())?;
        for detector in value["detectors"].as_array_mut().unwrap() {
            for index in detector["parameters"].as_array_mut().unwrap() {
                *index = index
                    .as_u64()
                    .and_then(|i| sample.base_data().channels.get(i as usize))
                    .and_then(|c| group.parameters.iter().position(|p| p == &c.name))
                    .map_or(Value::Null, |i| json!(i));
            }
        }
        Ok(value)
    }
    pub(crate) fn resolve_aggregate_numeric(
        &self,
        group: &OrdinarySpecimen,
        plan: &Plan,
    ) -> Result<Resolution, String> {
        if plan.edits.len() > 1024 {
            return Err("Too many aggregate numeric edits".into());
        }
        let clipboard_bytes: usize = plan
            .edits
            .iter()
            .map(|step| match step {
                Step::Cell(_) => 0,
                Step::Clipboard(edit) => edit.paste.text.len(),
            })
            .sum();
        if clipboard_bytes > 1_048_576 {
            return Err("Aggregate clipboard history exceeds 1 MiB".into());
        }
        let states = self.ordinary_candidates(&[]);
        let baseline = match plan.base {
            Base::Cleared => NamedOrdinaryMatrix::identity(group.parameters.clone())?,
            _ => self.ordinary_matrices(group, &states, matches!(plan.base, Base::Automatic))?,
        };
        let sample = self.aggregate_metadata(group)?;
        let mut model = baseline.to_sample_model(sample.base_data())?;
        let mut result = Resolution {
            model: baseline,
            failures: vec![],
            attempted: 0,
            applied: 0,
            clipboard: None,
        };
        let primary: Vec<_> = group
            .config
            .controls
            .iter()
            .map(|c| c.parameter.as_str())
            .collect();
        for step in &plan.edits {
            result.clipboard = None;
            let edit = match step {
                Step::Cell(edit) => edit,
                Step::Clipboard(edit) => {
                    use crate::matrix_clipboard::{self, Grid};
                    let mut paste = edit.paste.clone();
                    let parameter = matches!(paste.grid, Grid::Parameter { .. });
                    let allowed: Vec<bool> = match &mut paste.grid {
                        Grid::Parameter { indices } => {
                            if *indices != (0..model.channels.len()).collect::<Vec<_>>() {
                                return Err("Aggregate clipboard parameters must match the complete canonical grid".into());
                            }
                            *indices = model.channels.clone();
                            model
                                .channels
                                .iter()
                                .map(|i| {
                                    primary.contains(&sample.base_data().channels[*i].name.as_str())
                                })
                                .collect()
                        }
                        Grid::Detector { .. } => {
                            let layout =
                                crate::quick_pulse_identity::matrix_layout(sample.base_data())?;
                            model
                                .channels
                                .iter()
                                .map(|index| {
                                    layout.detectors.iter().any(|d| {
                                        d.parameters.contains(&Some(*index))
                                            && d.parameters.iter().flatten().any(|i| {
                                                primary.contains(
                                                    &sample.base_data().channels[*i].name.as_str(),
                                                )
                                            })
                                    })
                                })
                                .collect()
                        }
                    };
                    let editable: Vec<Vec<bool>> = allowed
                        .iter()
                        .enumerate()
                        .map(|(r, receiver)| {
                            allowed
                                .iter()
                                .enumerate()
                                .map(|(s, source)| r != s && *receiver && *source)
                                .collect()
                        })
                        .collect();
                    let resolved =
                        matrix_clipboard::resolve(&model, sample.base_data(), paste, &editable)?;
                    result.attempted += resolved.attempted;
                    result.applied += resolved.applied;
                    result.failures.extend(resolved.failures.into_iter().map(|f| json!({
                        "source":sample.base_data().channels[f.source].name,"target":sample.base_data().channels[f.target].name,
                        "percent":f.percent,"reason":f.reason})));
                    let receivers: Vec<String> = if parameter {
                        resolved
                            .placed_receivers
                            .into_iter()
                            .map(|id| {
                                id.parse::<usize>()
                                    .ok()
                                    .and_then(|i| sample.base_data().channels.get(i))
                                    .map(|c| c.name.clone())
                                    .ok_or_else(|| {
                                        "Aggregate clipboard receiver is unavailable".to_string()
                                    })
                            })
                            .collect::<Result<_, _>>()?
                    } else {
                        resolved.placed_receivers
                    };
                    result.clipboard = Some(json!({"placed_cells":resolved.placed_cells,
                        "placed_receivers":receivers,"skipped_cells":resolved.skipped_cells,"replayed":resolved.replayed}));
                    model = resolved.model;
                    continue;
                }
            };
            if edit.source == edit.target {
                return Err("Aggregate diagonal cells are read only".into());
            }
            let index = |name: &str| {
                model
                    .channels
                    .iter()
                    .copied()
                    .find(|i| sample.base_data().channels[*i].name == name)
                    .ok_or_else(|| {
                        "Numeric compensation parameters are absent from the draft matrix"
                            .to_string()
                    })
            };
            let source = index(&edit.source)?;
            let target = index(&edit.target)?;
            let scope = match edit.scope {
                CellScope::Parameter => {
                    if !primary.contains(&edit.source.as_str())
                        || !primary.contains(&edit.target.as_str())
                    {
                        return Err("Aggregate edit changes an unassigned parameter".into());
                    }
                    Scope::Parameter
                }
                CellScope::Detector => {
                    let layout = crate::quick_pulse_identity::matrix_layout(sample.base_data())?;
                    let allowed = |index| {
                        layout.detectors.iter().any(|d| {
                            d.parameters.contains(&Some(index))
                                && d.parameters.iter().flatten().any(|i| {
                                    primary.contains(&sample.base_data().channels[*i].name.as_str())
                                })
                        })
                    };
                    if !allowed(source) || !allowed(target) {
                        return Err("Aggregate edit changes an unassigned detector".into());
                    }
                    Scope::Detector
                }
            };
            // Preflight identity, modern numeric bounds and all participating
            // dimensions before numerical attempts. Reuse H/A/bare ordering.
            let resolved = matrix_cell::resolve_sequence(
                &model,
                sample.base_data(),
                source,
                target,
                edit.percent,
                scope,
            )?;
            result.attempted += resolved.attempted;
            result.applied += resolved.applied;
            result.failures.extend(resolved.failures.into_iter().map(|f|json!({
                "source":sample.base_data().channels[f.source].name,"target":sample.base_data().channels[f.target].name,
                "percent":f.percent,"reason":f.reason})));
            model = resolved.model;
        }
        result.model = NamedOrdinaryMatrix::from_sample_model(&model, sample.base_data())?;
        Ok(result)
    }
    pub(crate) fn ordinary_aggregate_numeric(&self, payload: Value) -> Result<Value, String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Request {
            specimen_id: String,
            base: String,
            numeric: Plan,
        }
        let r: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let group = self.aggregate_owner(&r.specimen_id)?;
        if self.ordinary_base(&group.config.node_id)? != r.base {
            return Err("Ordinary aggregate draft is stale; reopen the editor".into());
        }
        serde_json::to_value(self.resolve_aggregate_numeric(&group, &r.numeric)?)
            .map_err(|e| e.to_string())
    }
}
