//! Pure, ordered Bi Clear/Restore plans. Evidence and numerical representation
//! limits are recorded in DETECTOR-MATRIX-ACTIONS-RESEARCH.md.
use super::{Context, Session};
use crate::{
    matrix_cell::{Failure, Scope},
    model::Dataset,
    quick_pulse_identity::{DetectorMatrixLayout, DetectorMatrixRow},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    Clear,
    RestoreAll,
    RestoreCurrent,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    sample_id: String,
    base: String,
    matrix: Vec<Vec<f64>>,
    action: Action,
    scope: Scope,
    displayed_parameters: Vec<usize>,
    selected_parameters: Vec<usize>,
}

fn detector(layout: &DetectorMatrixLayout, parameter: usize) -> Option<&DetectorMatrixRow> {
    layout
        .detectors
        .iter()
        .find(|d| d.parameters.contains(&Some(parameter)))
}

/// The scientific getter's exact H/A/bare fallback. The grid's tiny display
/// threshold is deliberately absent. Native getters can read bare parameters
/// even though native setters only visit H and A.
fn ratio(
    source: &DetectorMatrixRow,
    target: &DetectorMatrixRow,
    matrix: &[Vec<f64>],
    positions: &HashMap<usize, usize>,
) -> f64 {
    let diagonal = source.id == target.id;
    let mut value = if diagonal { 1. } else { 0. };
    for pulse in 0..3 {
        let term = source.parameters[pulse]
            .and_then(|s| positions.get(&s))
            .zip(target.parameters[pulse].and_then(|t| positions.get(&t)))
            .map(|(s, t)| matrix[*t][*s]);
        if pulse < 2 || term.is_some() {
            value = term.unwrap_or(if diagonal { 1. } else { 0. });
        }
        if term.is_some_and(|v| v != if diagonal { -1. } else { 0. }) {
            break;
        }
    }
    value
}

/// A finite allowlist for bulk-generated ordinary values that numeric-cell
/// controls cannot enter. This permits preview and Apply of Clear's identity
/// diagonal or Restore's opening detector value, not arbitrary diagonal edits.
pub(super) fn is_action_value(
    ctx: &Context,
    original: &Dataset,
    target: usize,
    source: usize,
    value: f64,
) -> Result<bool, String> {
    if ctx.spectral {
        return Ok(ctx.model.residual_full_matrix
            && source == target
            && (value == 1.
                || value == ctx.matrix[target][source]
                || value == ctx.matrix[target][source] * 100. / 100.));
    }
    if source == target {
        if value == ctx.matrix[target][source] || value == ctx.matrix[target][source] * 100. / 100.
        {
            return Ok(true);
        }
        if value == 1. && super::fluorescence(&original.channels[ctx.model.channels[source]].name) {
            return Ok(true);
        }
    }
    let layout = crate::quick_pulse_identity::matrix_layout(original)?;
    let Some(s) = detector(&layout, ctx.model.channels[source]) else {
        return Ok(false);
    };
    let Some(t) = detector(&layout, ctx.model.channels[target]) else {
        return Ok(false);
    };
    let positions = ctx
        .model
        .channels
        .iter()
        .enumerate()
        .map(|(p, i)| (*i, p))
        .collect();
    let opening = ratio(s, t, &ctx.matrix, &positions);
    Ok((source == target && value == 1.) || value == opening || value == opening * 100. / 100.)
}

impl Session {
    pub(super) fn resolve_bivariate_matrix_action(&self, payload: Value) -> Result<Value, String> {
        let request: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let sample = self.bivariate_sample(&request.sample_id)?;
        let ctx = self.bivariate_context(sample)?;
        let baseline = self.bivariate_candidate(sample, &ctx, &request.base, &request.matrix)?;
        if ctx.spectral && matches!(request.scope, Scope::Detector) {
            return Err("Spectral matrix actions require parameter scope".into());
        }
        for parameters in [&request.displayed_parameters, &request.selected_parameters] {
            if parameters.iter().collect::<HashSet<_>>().len() != parameters.len()
                || parameters
                    .iter()
                    .any(|i| !ctx.axes.iter().any(|a| a.index == *i))
            {
                return Err("Matrix action parameters must be distinct available axes".into());
            }
        }
        if request
            .selected_parameters
            .iter()
            .any(|i| !request.displayed_parameters.contains(i))
        {
            return Err(
                "Matrix action selected parameters must belong to its displayed axes".into(),
            );
        }
        let indices = if ctx.spectral {
            baseline.output_indices(sample.original.channels.len())
        } else {
            baseline.channels.clone()
        };
        let positions: HashMap<_, _> = indices.iter().enumerate().map(|(p, i)| (*i, p)).collect();
        let outer = if matches!(request.action, Action::RestoreCurrent) {
            &request.selected_parameters
        } else {
            &request.displayed_parameters
        };
        let mut terms = Vec::<(usize, usize, f64)>::new();
        if matches!(request.scope, Scope::Detector) {
            let layout = crate::quick_pulse_identity::matrix_layout(sample.base_data())?;
            let mut append = |source: &DetectorMatrixRow, target: &DetectorMatrixRow| {
                let value = if matches!(request.action, Action::Clear) {
                    if source.id == target.id {
                        1.
                    } else {
                        0.
                    }
                } else {
                    ratio(source, target, &ctx.matrix, &positions)
                };
                for pulse in 0..if layout.third_party { 3 } else { 2 } {
                    if let Some((s, t)) = source.parameters[pulse].zip(target.parameters[pulse]) {
                        if positions.contains_key(&s) && positions.contains_key(&t) {
                            terms.push((s, t, value));
                        }
                    }
                }
            };
            for parameter in outer {
                let Some(current) = detector(&layout, *parameter) else {
                    continue;
                };
                for other in &layout.detectors {
                    // Detector route: incoming first, then outgoing. Preserve
                    // self and repeated attempts; source does not deduplicate.
                    append(other, current);
                    if matches!(request.action, Action::RestoreCurrent) {
                        append(current, other);
                    }
                }
            }
        } else {
            let mut append = |source: usize, target: usize| {
                if let Some((s, t)) = positions.get(&source).zip(positions.get(&target)) {
                    let value = if matches!(request.action, Action::Clear) {
                        if source == target {
                            1.
                        } else {
                            0.
                        }
                    } else {
                        ctx.matrix[*t][*s]
                    };
                    terms.push((source, target, value));
                }
            };
            for current in outer {
                for other in &request.displayed_parameters {
                    if matches!(request.action, Action::RestoreCurrent) {
                        // Parameter route has the opposite first direction.
                        append(*current, *other);
                        append(*other, *current);
                    } else {
                        append(*other, *current);
                    }
                }
            }
        }
        // Authorize the complete plan before any numerical attempt. Hidden
        // unavailable pulses cannot silently enter a partial-success result.
        let mut permitted = Vec::new();
        for (source, target, value) in terms {
            let (s, t) = (positions[&source], positions[&target]);
            let allowed = if matches!(request.action, Action::Clear) {
                ctx.clearable[t][s]
            } else {
                ctx.editable[t][s]
            };
            let unchanged = value == request.matrix[t][s];
            let diagonal = t == s
                && (!ctx.spectral || ctx.model.residual_full_matrix)
                && is_action_value(&ctx, sample.base_data(), t, s, value)?;
            if !allowed && !unchanged && !diagonal {
                continue;
            }
            if !ctx.spectral {
                sample.base_data().require_channels(&[source, target])?;
            }
            permitted.push((source, target, s, t, value));
        }
        let attempted = permitted.len();
        let mut applied = 0;
        let mut failures = Vec::new();
        let mut model = baseline;
        for (source, target, s, t, value) in permitted {
            let mut candidate = model.clone();
            let matrix = if ctx.spectral {
                candidate.residual_matrix.as_mut().unwrap()
            } else {
                &mut candidate.matrix
            };
            let unchanged = matrix[t][s] == value;
            matrix[t][s] = value;
            match if unchanged {
                Ok(())
            } else {
                candidate.validate(sample.original.channels.len())
            } {
                Ok(()) => {
                    model = candidate;
                    applied += 1;
                }
                Err(reason) => failures.push(Failure {
                    source,
                    target,
                    percent: value * 100.,
                    reason,
                }),
            }
        }
        let matrix = if ctx.spectral {
            model.residual_matrix.as_ref().unwrap()
        } else {
            &model.matrix
        };
        self.bivariate_candidate(sample, &ctx, &request.base, matrix)?;
        Ok(json!({"matrix":matrix,"failures":failures,"attempted":attempted,"applied":applied}))
    }
}
