//! Independent reconstruction of the managed per-event spectral WLS path.
//!
//! Solve y=A*x with detector-by-source A. The managed caller scales both A rows
//! and the signed measured y by 1/(10+sqrt(abs(y))), or a detector-specific model.
//! These are row multipliers, not inverse variances. This is not the native DLL's
//! no-weight fallback. Explicit background helpers solve y-b and add c in f64;
//! the old entry point retains zero background/addback behavior.
//! Reference entries <=0 become zero in this mode only; measured/output values
//! retain their signs. Square systems use the caller's unweighted LS fallback.
use crate::{
    model::{MAX_CHANNELS, MAX_VALUES},
    numerics::{self, MatrixDiagnostics, UnmixResult},
};
use nalgebra::DMatrix;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EventWeightModel {
    pub mfi0: f64,
    pub sd0: f64,
    /// A fraction, not the percentage displayed by the original editor.
    pub cv_limit: f64,
    pub alpha: f64,
    pub beta: f64,
}
impl Default for EventWeightModel {
    fn default() -> Self {
        Self {
            mfi0: 0.,
            sd0: 10.,
            cv_limit: 0.,
            alpha: 1.,
            beta: 0.5,
        }
    }
}
impl EventWeightModel {
    /// Original numeric-editor lower bounds; CSV/model setters did not enforce
    /// all of them. Enforcing finite values here is independent hardening.
    pub fn validate(&self) -> Result<(), String> {
        if [self.mfi0, self.sd0, self.cv_limit, self.alpha, self.beta]
            .iter()
            .any(|x| !x.is_finite())
            || self.mfi0 < 0.
            || self.sd0 < 1.
            || self.cv_limit < 0.
            || self.alpha < 0.
            || self.beta < 0.
        {
            return Err("Event weight model requires finite mfi0 >= 0, sd0 >= 1, cv_limit >= 0, alpha >= 0 and beta >= 0".into());
        }
        Ok(())
    }
    pub fn row_multiplier(&self, signed_value: f64) -> Result<f64, String> {
        self.validate()?;
        if !signed_value.is_finite() {
            return Err("Event weighting requires a finite detector value".into());
        }
        self.multiplier_validated(signed_value)
    }
    fn multiplier_validated(&self, value: f64) -> Result<f64, String> {
        let signal = value.abs();
        // Preserve 0^0 = 1 for beta=0, as in the recovered Math.Pow path.
        let denominator = self.sd0
            + self.cv_limit * signal
            + self.alpha * (signal - self.mfi0).max(0.).powf(self.beta);
        let multiplier = 1. / denominator;
        if !denominator.is_finite()
            || denominator <= 0.
            || !multiplier.is_finite()
            || multiplier <= 0.
        {
            return Err(
                "Event weight denominator overflowed or produced a nonpositive multiplier".into(),
            );
        }
        Ok(multiplier)
    }
}

/// `models`, when supplied, must have one entry per detector row. A missing list
/// or a None entry uses the managed default, independently for each event.
///
/// Diagnostics report minimum weighted rank and maximum weighted 2-norm
/// condition number across events. Residual RMS uses the *unweighted* signed
/// observations and effective (nonnegative) reference matrix. Empty datasets
/// instead report the effective reference matrix's unweighted diagnostics.
///
/// All models are validated even for the square LS fallback, a deliberate
/// stricter persisted-model contract than the original caller's early branch.
pub fn unmix_event_weighted(
    columns: &[Vec<f32>],
    mixing: &[Vec<f64>],
    models: Option<&[Option<EventWeightModel>]>,
) -> Result<UnmixResult, String> {
    unmix_event_weighted_with_background(
        columns,
        mixing,
        models,
        &vec![0.; mixing.len()],
        &vec![0.; mixing.first().map_or(0, Vec::len)],
    )
}

fn validate_offsets(b: &[f64], c: &[f64], rows: usize, sources: usize) -> Result<(), String> {
    if b.len() != rows || c.len() != sources {
        return Err(
            "Spectral background and addback lengths must match detector and source counts".into(),
        );
    }
    if b.iter().chain(c).any(|v| !v.is_finite()) {
        return Err("Spectral background and addback values must be finite".into());
    }
    Ok(())
}

/// Event weights depend on original signed y, BEFORE subtracting detector_background.
/// Solve (y-b) in f64 and add output_addback before the final float32 conversion.
/// RMS describes A*x0-(y-b), where x0 is the solution before addback. Neither this
/// diagnostic nor the solver applies the separate dye residual compensation stage.
/// Arrays are explicit: choosing source-workflow versus custom addback is the caller's job.
pub fn unmix_event_weighted_with_background(
    columns: &[Vec<f32>],
    mixing: &[Vec<f64>],
    models: Option<&[Option<EventWeightModel>]>,
    detector_background: &[f64],
    output_addback: &[f64],
) -> Result<UnmixResult, String> {
    let rows = mixing.len();
    let sources = mixing.first().map_or(0, Vec::len);
    if rows == 0
        || sources == 0
        || rows < sources
        || columns.len() != rows
        || rows > MAX_CHANNELS
        || sources > MAX_CHANNELS
    {
        return Err("Event WLS requires 1..=1024 detector rows >= source columns and matching input channels".into());
    }
    if mixing
        .iter()
        .any(|r| r.len() != sources || r.iter().any(|x| !x.is_finite()))
    {
        return Err("Event WLS reference matrix must be rectangular and finite".into());
    }
    let events = columns[0].len();
    if events.checked_mul(rows).is_none_or(|n| n > MAX_VALUES)
        || columns
            .iter()
            .any(|c| c.len() != events || c.iter().any(|v| !v.is_finite()))
    {
        return Err(
            "Event WLS requires equal finite detector columns within the dataset size limit".into(),
        );
    }
    if let Some(models) = models {
        if models.len() != rows {
            return Err("Event weight model count must match detector rows".into());
        }
        for model in models.iter().flatten() {
            model.validate()?;
        }
    }
    validate_offsets(detector_background, output_addback, rows, sources)?;
    let clipped = mixing.iter().flatten().any(|v| *v < 0.);
    let effective: Vec<Vec<f64>> = mixing
        .iter()
        .map(|r| r.iter().map(|v| v.max(0.)).collect())
        .collect();
    let clipping_warning =
        "Event-weighted WLS clipped negative reference entries to zero before solving";
    // Reuse the established SVD LS implementation exactly for square systems.
    // An empty input also validates reference rank/conditioning instead of
    // returning fabricated successful diagnostics without examining the matrix.
    if rows == sources || events == 0 {
        let mut result = unmix_with_background(
            columns,
            &effective,
            None,
            detector_background,
            output_addback,
        )?;
        if clipped {
            result.diagnostics.warnings.push(clipping_warning.into());
        }
        if rows == sources {
            result.diagnostics.warnings.push("Square spectral systems use the unweighted least-squares fallback; event weights are not applied".into());
        }
        if events == 0 {
            result.diagnostics.warnings.push("No events: rank and condition number describe the unweighted effective reference matrix".into());
        }
        return Ok(result);
    }
    // Rank and conditioning are checked on each actual weighted system.
    let mut qr = vec![0.; rows * sources];
    let mut rhs = vec![0.; rows];
    let mut reflector = vec![0.; rows];
    let mut solution = vec![0.; sources];
    let mut values = vec![0.; sources];
    let mut weights = vec![0.; rows];
    let mut output = vec![vec![0.; events]; sources];
    let mut max_condition = 0_f64;
    let mut minimum_rank = sources;
    let mut residual_scale = 0.;
    let mut residual_squares = 1.;
    for event in 0..events {
        let mut matrix_scale = 0_f64;
        let mut rhs_scale = 0_f64;
        for r in 0..rows {
            let y = columns[r][event] as f64;
            let weight = match models.and_then(|m| m[r].as_ref()) {
                Some(model) => model
                    .multiplier_validated(y)
                    .map_err(|e| format!("Event {event}, detector {r}: {e}"))?,
                None => 1. / (10. + y.abs().sqrt()),
            };
            weights[r] = weight;
            rhs_scale = rhs_scale.max(((y - detector_background[r]) * weight).abs());
            for c in 0..sources {
                let v = effective[r][c] * weight;
                qr[r * sources + c] = v;
                matrix_scale = matrix_scale.max(v.abs());
            }
        }
        if !matrix_scale.is_finite() || matrix_scale == 0. {
            return Err(format!(
                "Event {event}: weighted reference matrix is zero or nonfinite"
            ));
        }
        // A common positive scale protects Householder norms without changing LS.
        for v in &mut qr {
            *v /= matrix_scale;
        }
        // Scale the right side separately to prevent overflow in Qᵀy even for
        // tiny reference magnitudes. Recover physical units after backsolve.
        if rhs_scale == 0. {
            rhs_scale = 1.;
        }
        for r in 0..rows {
            rhs[r] = ((columns[r][event] as f64 - detector_background[r]) * weights[r]) / rhs_scale;
        }
        if rhs.iter().any(|v| !v.is_finite()) {
            return Err(format!("Event {event}: scaled observations overflowed"));
        }
        householder_qr(&mut qr, &mut rhs, &mut reflector, rows, sources);
        // Orthogonal transforms preserve singular values. SVD of the small R
        // diagnoses the actual weighted system, not a diagonal-ratio heuristic.
        // Only this n×n diagnostic decomposition allocates per event; m×n solve
        // and vector buffers above are reused. No normal equations are formed.
        let r = DMatrix::from_fn(sources, sources, |i, j| {
            if j >= i {
                qr[i * sources + j]
            } else {
                0.
            }
        });
        let svd = r
            .try_svd(false, false, f64::EPSILON, 10000)
            .ok_or_else(|| {
                format!("Event {event}: weighted condition diagnostic did not converge")
            })?;
        let largest = svd.singular_values.iter().copied().fold(0., f64::max);
        let smallest = svd
            .singular_values
            .iter()
            .copied()
            .fold(f64::INFINITY, f64::min);
        let tolerance = largest * rows as f64 * f64::EPSILON;
        let rank = svd
            .singular_values
            .iter()
            .filter(|v| **v > tolerance)
            .count();
        minimum_rank = minimum_rank.min(rank);
        if rank < sources {
            return Err(format!(
                "Event {event}: rank-deficient weighted reference matrix, rank {rank}/{sources}"
            ));
        }
        let condition = largest / smallest;
        if !condition.is_finite() || condition > 1e12 {
            return Err(format!(
                "Event {event}: weighted reference matrix is too ill-conditioned (>1e12)"
            ));
        }
        max_condition = max_condition.max(condition);
        for c in (0..sources).rev() {
            let tail = (c + 1..sources)
                .map(|j| qr[c * sources + j] * solution[j])
                .sum::<f64>();
            solution[c] = (rhs[c] - tail) / qr[c * sources + c];
            let value = (solution[c] * rhs_scale) / matrix_scale;
            let with_addback = value + output_addback[c];
            if !value.is_finite()
                || !with_addback.is_finite()
                || with_addback.abs() > f32::MAX as f64
            {
                return Err(format!(
                    "Event {event}: unmixed result exceeds float32 range"
                ));
            }
            values[c] = value;
            output[c][event] = with_addback as f32;
        }
        for r in 0..rows {
            let residual = ((0..sources)
                .map(|c| effective[r][c] * values[c])
                .sum::<f64>()
                - (columns[r][event] as f64 - detector_background[r]))
                .abs();
            if !residual.is_finite() {
                return Err(format!("Event {event}: unweighted residual overflowed"));
            }
            // Scaled sum of squares, avoiding overflow of individual squares.
            if residual != 0. {
                if residual_scale < residual {
                    residual_squares = 1. + residual_squares * (residual_scale / residual).powi(2);
                    residual_scale = residual;
                } else {
                    residual_squares += (residual / residual_scale).powi(2);
                }
            }
        }
    }
    let residual_rms = residual_scale * (residual_squares / (rows as f64 * events as f64)).sqrt();
    if !residual_rms.is_finite() {
        return Err("Event WLS residual RMS is nonfinite".into());
    }
    let mut warnings=vec!["Event WLS diagnostics: rank is the minimum weighted rank; condition number is the maximum weighted 2-norm condition across events; residual RMS is unweighted".into()];
    if clipped {
        warnings.push(clipping_warning.into());
    }
    if max_condition > 1e6 {
        warnings
            .push("Event WLS condition number >1e6: results may amplify measurement noise".into());
    }
    Ok(UnmixResult {
        columns: output,
        diagnostics: MatrixDiagnostics {
            rank: minimum_rank,
            rows,
            columns: sources,
            condition_number: max_condition,
            residual_rms,
            warnings,
        },
    })
}

/// LS or fixed inverse-variance WLS with explicit detector background and source
/// addback. Reference entries keep their signs, matching numerics::unmix. SVD is
/// performed once; every event is solved in f64 and receives c before f32 output.
/// The separate dye residual matrix must be applied to these returned columns.
pub fn unmix_with_background(
    columns: &[Vec<f32>],
    mixing: &[Vec<f64>],
    weights: Option<&[f64]>,
    detector_background: &[f64],
    output_addback: &[f64],
) -> Result<UnmixResult, String> {
    let rows = mixing.len();
    let sources = mixing.first().map_or(0, Vec::len);
    validate_offsets(detector_background, output_addback, rows, sources)?;
    // Preserve the exact established numerical path when no offsets are used.
    if detector_background
        .iter()
        .chain(output_addback)
        .all(|v| *v == 0.)
    {
        return numerics::unmix(columns, mixing, weights);
    }
    if rows == 0
        || sources == 0
        || rows < sources
        || columns.len() != rows
        || rows > MAX_CHANNELS
        || sources > MAX_CHANNELS
    {
        return Err("Background unmixing requires matching detector rows >= source columns within the channel limit".into());
    }
    if mixing
        .iter()
        .any(|r| r.len() != sources || r.iter().any(|v| !v.is_finite()))
    {
        return Err("Background unmixing reference matrix must be rectangular and finite".into());
    }
    let events = columns[0].len();
    if events.checked_mul(rows).is_none_or(|n| n > MAX_VALUES)
        || columns
            .iter()
            .any(|c| c.len() != events || c.iter().any(|v| !v.is_finite()))
    {
        return Err("Background unmixing requires equal finite detector columns within the dataset size limit".into());
    }
    let scale = match weights {
        Some(w) => {
            if w.len() != rows || w.iter().any(|v| !v.is_finite() || *v <= 0.) {
                return Err(
                    "Background unmixing weights must be finite, positive and match detector rows"
                        .into(),
                );
            }
            w.iter().map(|v| v.sqrt()).collect::<Vec<_>>()
        }
        None => vec![1.; rows],
    };
    let matrix = DMatrix::from_fn(rows, sources, |r, c| mixing[r][c] * scale[r]);
    if matrix.iter().any(|v| !v.is_finite()) {
        return Err("Background unmixing weighted matrix overflowed".into());
    }
    let svd = matrix
        .try_svd(true, true, f64::EPSILON, 10000)
        .ok_or("Background unmixing SVD did not converge")?;
    let largest = svd.singular_values.iter().copied().fold(0., f64::max);
    let tolerance = largest * rows as f64 * f64::EPSILON;
    let rank = svd
        .singular_values
        .iter()
        .filter(|v| **v > tolerance)
        .count();
    if rank < sources {
        return Err(format!(
            "Background unmixing reference matrix is rank-deficient: rank {rank}/{sources}"
        ));
    }
    let smallest = svd
        .singular_values
        .iter()
        .copied()
        .fold(f64::INFINITY, f64::min);
    let condition_number = largest / smallest;
    if !condition_number.is_finite() || condition_number > 1e12 {
        return Err("Background unmixing reference matrix is too ill-conditioned (>1e12)".into());
    }
    let inverse = svd.pseudo_inverse(tolerance).map_err(|e| e.to_string())?;
    let operator = DMatrix::from_fn(sources, rows, |s, r| inverse[(s, r)] * scale[r]);
    if operator.iter().any(|v| !v.is_finite()) {
        return Err("Background unmixing operator overflowed".into());
    }
    let mut output = vec![vec![0_f32; events]; sources];
    let mut centered = vec![0.; rows];
    let mut solved = vec![0.; sources];
    let mut residual_scale = 0_f64;
    let mut residual_squares = 1.;
    for event in 0..events {
        for r in 0..rows {
            centered[r] = columns[r][event] as f64 - detector_background[r];
        }
        for s in 0..sources {
            let value = (0..rows)
                .map(|r| operator[(s, r)] * centered[r])
                .sum::<f64>();
            let final_value = value + output_addback[s];
            if !value.is_finite() || !final_value.is_finite() || final_value.abs() > f32::MAX as f64
            {
                return Err(format!(
                    "Event {event}: background-corrected result exceeds float32 range"
                ));
            }
            solved[s] = value;
            output[s][event] = final_value as f32;
        }
        for r in 0..rows {
            let residual =
                ((0..sources).map(|s| mixing[r][s] * solved[s]).sum::<f64>() - centered[r]).abs();
            if !residual.is_finite() {
                return Err(format!(
                    "Event {event}: background-corrected residual overflowed"
                ));
            }
            if residual != 0. {
                if residual_scale < residual {
                    residual_squares = 1. + residual_squares * (residual_scale / residual).powi(2);
                    residual_scale = residual;
                } else {
                    residual_squares += (residual / residual_scale).powi(2);
                }
            }
        }
    }
    let residual_rms = if events == 0 {
        0.
    } else {
        residual_scale * (residual_squares / (rows as f64 * events as f64)).sqrt()
    };
    if !residual_rms.is_finite() {
        return Err("Background unmixing residual RMS is nonfinite".into());
    }
    let mut warnings = Vec::new();
    if condition_number > 1e6 {
        warnings.push("condition number >1e6: results may amplify measurement noise".into());
    }
    Ok(UnmixResult {
        columns: output,
        diagnostics: MatrixDiagnostics {
            rank,
            rows,
            columns: sources,
            condition_number,
            residual_rms,
            warnings,
        },
    })
}

/// In-place thin Householder QR and Qᵀy, with unit-leading reflectors. A diagonal
/// singularity remains in R and is handled by its bounded SVD before backsolve.
fn householder_qr(a: &mut [f64], b: &mut [f64], v: &mut [f64], rows: usize, cols: usize) {
    for c in 0..cols {
        let norm = (c..rows).fold(0_f64, |n, r| n.hypot(a[r * cols + c]));
        if norm == 0. {
            continue;
        }
        let first = a[c * cols + c];
        let diagonal = -norm.copysign(first);
        let divisor = first - diagonal;
        v[c] = 1.;
        for r in c + 1..rows {
            v[r] = a[r * cols + c] / divisor;
        }
        let tau = (diagonal - first) / diagonal;
        for j in c + 1..cols {
            let dot = tau
                * (a[c * cols + j] + (c + 1..rows).map(|r| v[r] * a[r * cols + j]).sum::<f64>());
            a[c * cols + j] -= dot;
            for r in c + 1..rows {
                a[r * cols + j] -= v[r] * dot;
            }
        }
        let dot = tau * (b[c] + (c + 1..rows).map(|r| v[r] * b[r]).sum::<f64>());
        b[c] -= dot;
        for r in c + 1..rows {
            b[r] -= v[r] * dot;
        }
        a[c * cols + c] = diagonal;
        for r in c + 1..rows {
            a[r * cols + c] = 0.;
        }
    }
}
