//! Positional clipboard overlay followed by source-row ordered full-grid replay.
//! See MATRIX-CLIPBOARD-RESEARCH.md; this is a pure draft operation.
use crate::{
    compensation::CompensationState, matrix_cell::Failure, model::Dataset, session::Session,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Grid {
    Detector { ids: Vec<String> },
    Parameter { indices: Vec<usize> },
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Paste {
    pub grid: Grid,
    pub row: usize,
    pub column: usize,
    pub text: String,
}

#[derive(Serialize)]
pub(crate) struct PlacedCell {
    row: usize,
    column: usize,
}

#[derive(Serialize)]
pub(crate) struct Result {
    pub model: CompensationState,
    pub failures: Vec<Failure>,
    pub attempted: usize,
    pub applied: usize,
    pub placed_cells: Vec<PlacedCell>,
    pub placed_receivers: Vec<String>,
    pub skipped_cells: usize,
    pub replayed: bool,
}

struct Axis {
    id: String,
    parameters: [Option<usize>; 3],
}

fn identity(n: usize) -> Vec<Vec<f64>> {
    (0..n)
        .map(|r| (0..n).map(|c| if r == c { 1. } else { 0. }).collect())
        .collect()
}

pub(crate) fn matrix(model: &CompensationState) -> Vec<Vec<f64>> {
    if model.method == "compensation" {
        model.matrix.clone()
    } else {
        model.residual_matrix.clone().unwrap_or_else(|| {
            identity(
                model
                    .source_channels
                    .as_ref()
                    .map_or(model.channels.len(), Vec::len),
            )
        })
    }
}

/// Rust's invariant decimal/exponent parser deliberately does not use UI locale.
/// NaN/Infinity participate in header detection but are never valid placements.
fn number(text: &str) -> Option<f64> {
    text.trim().parse().ok()
}

fn parse(text: &str) -> Vec<Vec<&str>> {
    // LF is an explicit cross-platform extension of the source CRLF parser.
    let mut rows: Vec<Vec<_>> = text
        .split('\n')
        .map(|row| row.strip_suffix('\r').unwrap_or(row).split('\t').collect())
        .collect();
    let remove_column = rows.iter().all(|row| number(row[0]).is_none());
    if rows[0].iter().all(|cell| number(cell).is_none()) {
        rows.remove(0);
    }
    if remove_column {
        for row in &mut rows {
            row.remove(0);
        }
    }
    rows
}

/// `editable[target][source]` controls placement and changes during replay.
/// Unchanged protected terms still participate, while ordinary diagonals can
/// replay the displayed existing value. No caller-supplied permission flags.
pub(crate) fn resolve(
    model: &CompensationState,
    original: &Dataset,
    paste: Paste,
    editable: &[Vec<bool>],
) -> std::result::Result<Result, String> {
    model.validate(original.channels.len())?;
    if paste.text.len() > 1_048_576 {
        return Err("Matrix clipboard text exceeds 1 MiB".into());
    }
    let spectral = model.method != "compensation";
    let indices = if spectral {
        model.output_indices(original.channels.len())
    } else {
        model.channels.clone()
    };
    let positions: HashMap<_, _> = indices.iter().enumerate().map(|(p, i)| (*i, p)).collect();
    let baseline = matrix(model);
    let n = indices.len();
    if editable.len() != n || editable.iter().any(|row| row.len() != n) {
        return Err("Matrix clipboard permission dimensions are invalid".into());
    }
    let (axes, detector, pulses) = match paste.grid {
        Grid::Detector { ids } => {
            if spectral {
                return Err("Spectral matrix clipboard requires parameter scope".into());
            }
            let layout = crate::quick_pulse_identity::matrix_layout(original)?;
            if ids
                != layout
                    .detectors
                    .iter()
                    .map(|d| d.id.clone())
                    .collect::<Vec<_>>()
            {
                return Err("Matrix clipboard detector rows do not match the current grid".into());
            }
            (
                layout
                    .detectors
                    .into_iter()
                    .map(|d| Axis {
                        id: d.id,
                        parameters: d.parameters,
                    })
                    .collect::<Vec<_>>(),
                true,
                if layout.third_party { 3 } else { 2 },
            )
        }
        Grid::Parameter { indices: displayed } => {
            if displayed.iter().collect::<HashSet<_>>().len() != displayed.len()
                || displayed.iter().any(|i| !positions.contains_key(i))
            {
                return Err(
                    "Matrix clipboard parameters must be distinct current matrix axes".into(),
                );
            }
            (
                displayed
                    .into_iter()
                    .map(|i| Axis {
                        id: i.to_string(),
                        parameters: [Some(i), None, None],
                    })
                    .collect(),
                false,
                1,
            )
        }
    };
    if axes.is_empty() || paste.row >= axes.len() || paste.column >= axes.len() {
        return Err("Matrix clipboard focus is outside the displayed grid".into());
    }
    let pairs = |source: usize, target: usize| {
        (0..pulses)
            .filter_map(|pulse| {
                let s = axes[source].parameters[pulse]?;
                let t = axes[target].parameters[pulse]?;
                Some((s, t, *positions.get(&s)?, *positions.get(&t)?))
            })
            .collect::<Vec<_>>()
    };
    // Freeze every grid value before overlay or numerical attempts. Display
    // values include the source tiny-value threshold and percent conversion.
    let mut displayed = Vec::with_capacity(axes.len());
    for source in 0..axes.len() {
        let mut row = Vec::with_capacity(axes.len());
        for target in 0..axes.len() {
            let diagonal = source == target;
            let mut value = if diagonal { 1. } else { 0. };
            for pulse in 0..if detector { 3 } else { 1 } {
                let term = axes[source].parameters[pulse]
                    .and_then(|s| positions.get(&s))
                    .zip(axes[target].parameters[pulse].and_then(|t| positions.get(&t)))
                    .map(|(s, t)| baseline[*t][*s]);
                if pulse < 2 || term.is_some() {
                    value = term.unwrap_or(if diagonal { 1. } else { 0. });
                }
                if term.is_some_and(|v| v != if diagonal { -1. } else { 0. }) {
                    break;
                }
            }
            if value.abs() < 1e-10 {
                value = 0.;
            }
            let percent = value * 100.;
            if !percent.is_finite() {
                return Err("Matrix clipboard display contains a non-finite percentage".into());
            }
            row.push(percent);
        }
        displayed.push(row);
    }
    let mut result = Result {
        model: model.clone(),
        failures: Vec::new(),
        attempted: 0,
        applied: 0,
        placed_cells: Vec::new(),
        placed_receivers: Vec::new(),
        skipped_cells: 0,
        replayed: false,
    };
    let rows = parse(&paste.text);
    if rows.is_empty() {
        return Ok(result);
    }
    for (r, row) in rows.iter().enumerate() {
        for (c, text) in row.iter().enumerate() {
            let (source, target) = (paste.row + r, paste.column + c);
            let value = number(text);
            let permitted = source < axes.len()
                && target < axes.len()
                && source != target
                && pairs(source, target)
                    .iter()
                    .any(|(_, _, s, t)| editable[*t][*s]);
            if permitted
                && value.is_some_and(|v| {
                    v.is_finite()
                        && (if spectral {
                            -100.0..=100.0
                        } else {
                            0.0..=800.0
                        })
                        .contains(&v)
                })
            {
                displayed[source][target] = value.unwrap();
                result.placed_cells.push(PlacedCell {
                    row: source,
                    column: target,
                });
                result.placed_receivers.push(axes[target].id.clone());
            } else {
                result.skipped_cells += 1;
            }
        }
    }
    let mut plan = Vec::new();
    for (source, row) in displayed.iter().enumerate() {
        for (target, percent) in row.iter().enumerate() {
            let value = percent / 100.;
            for (s, t, sp, tp) in pairs(source, target) {
                // Source replays all cells. Preserve established product source
                // ownership on actual changes; do not infer new native roles.
                if !editable[tp][sp] && value != baseline[tp][sp] && !(sp == tp && !spectral) {
                    continue;
                }
                if !spectral {
                    original.require_channels(&[s, t])?;
                }
                plan.push((s, t, sp, tp, *percent, value));
            }
        }
    }
    result.replayed = true;
    result.attempted = plan.len();
    if spectral && result.model.residual_matrix.is_none() {
        result.model.residual_matrix = Some(baseline);
    }
    for (source, target, s, t, percent, value) in plan {
        let mut candidate = result.model.clone();
        let values = if spectral {
            candidate.residual_matrix.as_mut().unwrap()
        } else {
            &mut candidate.matrix
        };
        let unchanged = values[t][s] == value;
        values[t][s] = value;
        match if unchanged {
            Ok(())
        } else {
            candidate.validate(original.channels.len())
        } {
            Ok(()) => {
                result.model = candidate;
                result.applied += 1;
            }
            Err(reason) => result.failures.push(Failure {
                source,
                target,
                percent,
                reason,
            }),
        }
    }
    Ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    sample_id: String,
    #[serde(deserialize_with = "required_model")]
    expected_model: Option<CompensationState>,
    model: CompensationState,
    paste: Paste,
    spectral_draft: Option<Value>,
}
fn required_model<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<CompensationState>, D::Error> {
    Option::deserialize(d)
}

impl Session {
    pub(crate) fn resolve_matrix_clipboard(
        &mut self,
        payload: Value,
    ) -> std::result::Result<Value, String> {
        let request: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let preview = if let Some(draft) = request.spectral_draft {
            if draft["sample_id"].as_str() != Some(&request.sample_id) {
                return Err("Matrix clipboard spectral draft belongs to another sample".into());
            }
            Some(self.spectral_draft(draft, false)?)
        } else {
            None
        };
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == request.sample_id)
            .ok_or("Matrix clipboard sample is unavailable")?;
        if sample.is_only_unmixed()
            && (sample.fcs_unmixed_basis.is_none() || request.model.method != "unmixed")
        {
            return Err(
                "Only-unmixed input requires a supported stored dye basis for residual editing"
                    .into(),
            );
        }
        if sample.compensation_state != request.expected_model {
            return Err("Matrix clipboard draft is stale; reopen the editor".into());
        }
        if sample.legacy_working
            || (sample.working.is_some() && sample.compensation_state.is_none())
        {
            return Err("Matrix clipboard requires a reproducible compensation model".into());
        }
        let model = &request.model;
        let spectral = model.method != "compensation";
        if sample
            .compensation_state
            .as_ref()
            .is_some_and(|m| (m.method != "compensation") != spectral)
            || (!spectral && preview.is_some())
        {
            return Err("Matrix clipboard cannot change the processing method".into());
        }
        model.validate(sample.base_data().channels.len())?;
        let indices = if spectral {
            model.output_indices(sample.base_data().channels.len())
        } else {
            model.channels.clone()
        };
        let eligible = if spectral {
            let reference: CompensationState = if let Some(p) = &preview {
                serde_json::from_value(p["model"].clone()).map_err(|e| e.to_string())?
            } else {
                sample
                    .compensation_state
                    .clone()
                    .ok_or("Spectral clipboard requires an accepted model")?
            };
            if !reference.reference_matches(model) {
                return Err(
                    "Matrix clipboard cannot change reference spectra or solver settings".into(),
                );
            }
            if let Some(p) = &preview {
                serde_json::from_value::<Vec<String>>(p["residual_edit_sources"].clone())
                    .map_err(|e| e.to_string())?
            } else if sample.spectral_control.is_some() {
                self.residual_edit_sources(sample)?
            } else if model.source_channels.is_none() {
                indices
                    .iter()
                    .map(|i| sample.base_data().channels[*i].name.clone())
                    .collect()
            } else {
                self.residual_edit_sources(sample)?
            }
        } else {
            Vec::new()
        };
        let names: Vec<_> = if spectral {
            model
                .source_channels
                .as_ref()
                .map(|v| v.iter().map(|c| c.name.clone()).collect())
                .unwrap_or_else(|| {
                    indices
                        .iter()
                        .map(|i| sample.base_data().channels[*i].name.clone())
                        .collect()
                })
        } else {
            Vec::new()
        };
        let editable: Vec<Vec<_>> = (0..indices.len())
            .map(|t| {
                (0..indices.len())
                    .map(|s| {
                        s != t
                            && (model.method != "unmixed"
                                || !((names[s].ends_with("-H") && names[t].ends_with("-A"))
                                    || (names[s].ends_with("-A") && names[t].ends_with("-H"))))
                            && (!spectral
                                || (eligible.contains(&names[s])
                                    && (model.residual_full_matrix
                                        || model.spectral_bases.as_ref().is_none_or(|bases| {
                                            bases.iter().any(|b| {
                                                b.source_indices.contains(&s)
                                                    && b.source_indices.contains(&t)
                                            })
                                        }))))
                    })
                    .collect()
            })
            .collect();
        if spectral {
            // The incoming local residual draft must also preserve protected
            // source columns, not only the new pasted positions.
            let reference = if let Some(p) = preview {
                serde_json::from_value(p["model"].clone()).map_err(|e| e.to_string())?
            } else {
                sample.compensation_state.clone().unwrap()
            };
            let before = matrix(&reference);
            let incoming = matrix(model);
            if incoming.iter().enumerate().any(|(t, row)| {
                row.iter()
                    .enumerate()
                    .any(|(s, v)| !editable[t][s] && *v != before[t][s])
            }) {
                return Err(
                    "Matrix clipboard draft changes a protected residual coefficient".into(),
                );
            }
            if incoming.iter().enumerate().any(|(t, row)| {
                row.iter()
                    .enumerate()
                    .any(|(s, v)| *v != before[t][s] && !(-1.0..=1.0).contains(v))
            }) {
                return Err(
                    "Matrix clipboard residual draft is outside -100 to 100 percent".into(),
                );
            }
        }
        serde_json::to_value(resolve(
            model,
            sample.base_data(),
            request.paste,
            &editable,
        )?)
        .map_err(|e| e.to_string())
    }
}
