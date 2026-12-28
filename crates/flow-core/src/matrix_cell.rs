//! Confirmed numeric matrix cells. This route deliberately has no slider retry
//! or operator-equivalence early return: a confirmed value may synchronize
//! different pulse coefficients even when the addressed coefficient is equal.
use crate::{
    compensation::{CompensationState, QuickCompensation},
    model::Dataset,
    session::Session,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    sample_id: String,
    #[serde(deserialize_with = "required_model")]
    expected_model: Option<CompensationState>,
    model: CompensationState,
    source: usize,
    target: usize,
    percent: f64,
}

fn required_model<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<CompensationState>, D::Error> {
    Option::deserialize(deserializer)
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Scope {
    Detector,
    Parameter,
}

/// Sequence commands require an explicit UI scope. Remove it before parsing the
/// old strict request so unknown fields retain their existing rejection policy.
pub(crate) fn take_scope(payload: &mut Value) -> Result<Scope, String> {
    let scope = payload
        .as_object_mut()
        .and_then(|object| object.remove("scope"))
        .ok_or("Numeric cell sequence requires detector or parameter scope")?;
    serde_json::from_value(scope).map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub(crate) struct Failure {
    pub(crate) source: usize,
    pub(crate) target: usize,
    pub(crate) percent: f64,
    pub(crate) reason: String,
}

#[derive(Serialize)]
pub(crate) struct Sequence {
    pub model: CompensationState,
    pub failures: Vec<Failure>,
    pub attempted: usize,
    pub applied: usize,
}

fn check_input(model: &CompensationState, original: &Dataset, percent: f64) -> Result<(), String> {
    model.validate(original.channels.len())?;
    let spectral = model.method != "compensation";
    if !percent.is_finite()
        || !(if spectral {
            -100.0..=100.0
        } else {
            0.0..=800.0
        })
        .contains(&percent)
    {
        return Err(if spectral {
            "Numeric residual coefficient must be between -100 and 100 percent"
        } else {
            "Numeric compensation coefficient must be between 0 and 800 percent"
        }
        .into());
    }
    Ok(())
}

/// Validate identity and scope before numerical attempts. Bi callers additionally
/// check every returned pair against their ownership/axis permission mask.
pub(crate) fn sequence_pairs(
    model: &CompensationState,
    original: &Dataset,
    source: usize,
    target: usize,
    percent: f64,
    scope: Scope,
) -> Result<Vec<(usize, usize)>, String> {
    check_input(model, original, percent)?;
    if model.method == "compensation" {
        if !model.channels.contains(&source) || !model.channels.contains(&target) {
            return Err("Numeric compensation parameters are absent from the draft matrix".into());
        }
        original.require_channels(&[source, target])?;
        if matches!(scope, Scope::Detector) {
            return crate::quick_pulse_identity::matrix_pairs(
                original,
                source,
                target,
                &model.channels,
            );
        }
    }
    // quick_candidate checks structural identity and spectral bases, but does
    // not solve the edited candidate. Structural errors must not become warnings.
    CompensationState::quick_candidate(
        Some(model),
        original,
        &QuickCompensation {
            source,
            target,
            percent,
        },
        true,
    )?;
    Ok(vec![(source, target)])
}

/// Apply each existing pair to the last successful candidate. Numerical failure
/// retains that candidate and does not prevent later attempts. This pure plan
/// neither publishes accepted science nor records compensation history.
pub(crate) fn resolve_sequence(
    model: &CompensationState,
    original: &Dataset,
    source: usize,
    target: usize,
    percent: f64,
    scope: Scope,
) -> Result<Sequence, String> {
    let pairs = sequence_pairs(model, original, source, target, percent, scope)?;
    let mut result = Sequence {
        model: model.clone(),
        failures: Vec::new(),
        attempted: pairs.len(),
        applied: 0,
    };
    for (source, target) in pairs {
        let mut candidate = result.model.clone();
        if model.method == "compensation" {
            let source_position = model.channels.iter().position(|i| *i == source).unwrap();
            let target_position = model.channels.iter().position(|i| *i == target).unwrap();
            candidate.matrix[target_position][source_position] = percent / 100.0;
        } else {
            candidate = CompensationState::quick_candidate(
                Some(&result.model),
                original,
                &QuickCompensation {
                    source,
                    target,
                    percent,
                },
                true,
            )?;
        }
        match candidate.validate(original.channels.len()) {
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

/// Modern numeric-grid bounds, distinct from legacy third-party matrix input
/// and from the narrower residual quick-slider bounds. Existing matrix-domain
/// membership is authoritative: absent pulse dimensions are not materialized.
pub(crate) fn resolve(
    model: &CompensationState,
    original: &Dataset,
    source: usize,
    target: usize,
    percent: f64,
) -> Result<CompensationState, String> {
    check_input(model, original, percent)?;
    let spectral = model.method != "compensation";
    if spectral {
        let candidate = CompensationState::quick_candidate(
            Some(model),
            original,
            &QuickCompensation {
                source,
                target,
                percent,
            },
            true,
        )?;
        candidate.validate(original.channels.len())?;
        return Ok(candidate);
    }
    if !model.channels.contains(&source) || !model.channels.contains(&target) {
        return Err("Numeric compensation parameters are absent from the draft matrix".into());
    }
    let pairs =
        crate::quick_pulse_identity::matrix_pairs(original, source, target, &model.channels)?;
    let mut candidate = model.clone();
    for (source, target) in pairs {
        if let (Some(source), Some(target)) = (
            candidate.channels.iter().position(|i| *i == source),
            candidate.channels.iter().position(|i| *i == target),
        ) {
            candidate.matrix[target][source] = percent / 100.0;
        }
    }
    // One atomic draft result; never return a partially failed pulse update.
    candidate.validate(original.channels.len())?;
    Ok(candidate)
}

impl Session {
    pub(crate) fn detector_matrix_layout(&self, payload: Value) -> Result<Value, String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Request {
            sample_id: String,
        }
        let request: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let sample = self
            .samples
            .iter()
            .find(|sample| sample.id == request.sample_id)
            .ok_or("Detector matrix sample is unavailable")?;
        if sample.is_only_unmixed() {
            return Err(
                "Only-unmixed input has no detector observations for ordinary matrix editing"
                    .into(),
            );
        }
        serde_json::to_value(crate::quick_pulse_identity::matrix_layout(
            sample.base_data(),
        )?)
        .map_err(|e| e.to_string())
    }

    pub(crate) fn resolve_matrix_cell(
        &self,
        mut payload: Value,
        sequential: bool,
    ) -> Result<Value, String> {
        let scope = if sequential {
            Some(take_scope(&mut payload)?)
        } else {
            None
        };
        let request: Edit = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == request.sample_id)
            .ok_or("Numeric matrix sample is unavailable")?;
        if sample.is_only_unmixed() {
            return Err(
                "Only-unmixed input has no detector observations for ordinary matrix editing"
                    .into(),
            );
        }
        if sample.compensation_state != request.expected_model {
            return Err("Numeric matrix draft is stale; reopen the editor".into());
        }
        if request.model.method != "compensation"
            || sample
                .compensation_state
                .as_ref()
                .is_some_and(|m| m.method != "compensation")
        {
            return Err("This numeric matrix editor requires ordinary compensation".into());
        }
        if sample.legacy_working
            || (sample.working.is_some() && sample.compensation_state.is_none())
        {
            return Err("Numeric matrix editing requires a reproducible compensation model".into());
        }
        if let Some(scope) = scope {
            return serde_json::to_value(resolve_sequence(
                &request.model,
                sample.base_data(),
                request.source,
                request.target,
                request.percent,
                scope,
            )?)
            .map_err(|e| e.to_string());
        }
        let model = resolve(
            &request.model,
            sample.base_data(),
            request.source,
            request.target,
            request.percent,
        )?;
        serde_json::to_value(model).map_err(|e| e.to_string())
    }
}
