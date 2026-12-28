//! Source-informed one-step interactive retry. Numeric edits stay strict.
use crate::{
    compensation::{CompensationState, QuickCompensation},
    model::Dataset,
};
use nalgebra::DMatrix;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Interaction {
    pub previous_percent: f64,
    #[serde(deserialize_with = "required_model")]
    pub expected_model: Option<CompensationState>,
}

fn required_model<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<CompensationState>, D::Error> {
    Option::deserialize(deserializer)
}

#[derive(Serialize)]
pub(crate) struct Resolution {
    pub requested_percent: f64,
    pub percent: f64,
    pub retried: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operator_changed: Option<bool>,
}

/// Uses the same SVD rank tolerance as the product compensation solver.
/// This is a typed numerical check, not matching an error message. The shipped
/// MathNet implementation's exact tolerance is not established by our evidence.
fn rank_rejected(model: &CompensationState, source: usize, original_count: usize) -> bool {
    let spectral = model.method != "compensation";
    let indices = if spectral {
        model.output_indices(original_count)
    } else {
        model.channels.clone()
    };
    let Some(position) = indices.iter().position(|i| *i == source) else {
        return false;
    };
    let matrix = if spectral {
        let Some(matrix) = model.residual_matrix.as_ref() else {
            return false;
        };
        matrix
    } else {
        &model.matrix
    };
    let selected: Vec<usize> = if spectral && !model.residual_full_matrix {
        model
            .spectral_bases
            .as_ref()
            .and_then(|groups| {
                groups
                    .iter()
                    .find(|g| g.source_indices.contains(&position))
                    .map(|g| g.source_indices.clone())
            })
            .unwrap_or_else(|| (0..matrix.len()).collect())
    } else {
        (0..matrix.len()).collect()
    };
    let n = selected.len();
    if n == 0 {
        return false;
    }
    let values = DMatrix::from_fn(n, n, |r, c| matrix[selected[r]][selected[c]]);
    if values.iter().any(|v| !v.is_finite()) {
        return false;
    }
    let singular = values.svd(false, false).singular_values;
    let largest = singular.iter().copied().fold(0.0, f64::max);
    let tolerance = largest * n as f64 * f64::EPSILON;
    singular.iter().filter(|v| **v > tolerance).count() < n
}

pub(crate) fn resolve(
    current: Option<&CompensationState>,
    original: &Dataset,
    request: &QuickCompensation,
    interaction: Option<&Interaction>,
) -> Result<(CompensationState, Resolution), String> {
    let Some(interaction) = interaction else {
        return Ok((
            CompensationState::quick_update(current, original, request)?,
            Resolution {
                requested_percent: request.percent,
                percent: request.percent,
                retried: false,
                operator_changed: None,
            },
        ));
    };
    if interaction.expected_model.as_ref() != current {
        return Err("Quick compensation interaction is stale; start a new adjustment".into());
    }
    if !request.percent.is_finite() || !interaction.previous_percent.is_finite() {
        return Err("Quick compensation interaction requires finite percentages".into());
    }
    let spectral = current.is_some_and(|m| m.method != "compensation");
    if !spectral && !(0.0..=800.0).contains(&request.percent) {
        return Err("快速补偿百分比须在0至800之间".into());
    }
    // Validate the preceding local draft independently. Never advance from a
    // rejected raw pointer value, and never mutate the accepted sample here.
    let previous_request = QuickCompensation {
        source: request.source,
        target: request.target,
        percent: interaction.previous_percent,
    };
    let baseline = CompensationState::quick_candidate(current, original, &previous_request, true)?;
    baseline.validate(original.channels.len())?;
    let percent = if spectral {
        request.percent.clamp(-99.0, 99.0)
    } else {
        request.percent
    };
    let build = |percent| {
        CompensationState::quick_candidate(
            Some(&baseline),
            original,
            &QuickCompensation {
                source: request.source,
                target: request.target,
                percent,
            },
            true,
        )
    };
    let candidate = build(percent)?;
    let changed = |candidate: &CompensationState| {
        (!spectral).then(|| !crate::sharing::ordinary_models_equal(candidate, &baseline))
    };
    match candidate.validate(original.channels.len()) {
        Ok(()) => {
            let operator_changed = changed(&candidate);
            // The source does not install an operator-equivalent quick
            // candidate. Keep the accepted coefficient as the next baseline.
            if operator_changed == Some(false) {
                return Ok((
                    baseline,
                    Resolution {
                        requested_percent: request.percent,
                        percent: interaction.previous_percent,
                        retried: false,
                        operator_changed,
                    },
                ));
            }
            Ok((
                candidate,
                Resolution {
                    requested_percent: request.percent,
                    percent,
                    retried: false,
                    operator_changed,
                },
            ))
        }
        Err(error) => {
            if !rank_rejected(&candidate, request.source, original.channels.len()) {
                return Err(error);
            }
            // f64::signum gives +1 for +0; the source Math.Sign returns zero.
            let direction = if percent > interaction.previous_percent {
                1.0
            } else if percent < interaction.previous_percent {
                -1.0
            } else {
                0.0
            };
            let mut retry = percent + direction * 0.1;
            if spectral && !(-100.0..=100.0).contains(&retry) {
                retry = percent - direction * 0.1;
            }
            let candidate = build(retry)?;
            candidate.validate(original.channels.len())?;
            let operator_changed = changed(&candidate);
            Ok((
                candidate,
                Resolution {
                    requested_percent: request.percent,
                    percent: retry,
                    retried: true,
                    operator_changed,
                },
            ))
        }
    }
}
