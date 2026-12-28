//! Ordinary single-stain spillover estimation from explicitly selected raw events.
//! Uses a ratio of centers and, for medians, up to ten residual-median corrections.
//! Matrix assembly, population selection and provenance belong to the session layer.
use serde::{Deserialize, Serialize};

const FLOOR: f64 = 1e-6;
const REFINEMENT_LIMIT: f64 = 3.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CenterMethod {
    Mean,
    Median,
}

/// Saved scientific behavior. Older projects required events on both sides.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EmptyPopulationPolicy {
    #[default]
    RequireEvents,
    ZeroStatistics,
}
impl EmptyPopulationPolicy {
    pub fn is_require_events(&self) -> bool {
        *self == Self::RequireEvents
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PairTermination {
    MeanRatio,
    InsufficientSeparation,
    ClippedToZero,
    InitialAtOrAboveRefinementLimit,
    ResidualConverged,
    DeltaConverged,
    RefinementLimitReached,
    IterationLimit,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PairEstimate {
    pub method: CenterMethod,
    pub negative_count: usize,
    pub positive_count: usize,
    pub negative_x: f64,
    pub negative_y: f64,
    pub positive_x: f64,
    pub positive_y: f64,
    pub delta_x: f64,
    pub delta_y: f64,
    /// Ratio after the vendor's nonpositive/tiny-value rule, before refinement.
    pub initial_coefficient: f64,
    pub coefficient: f64,
    pub iterations: usize,
    pub termination: PairTermination,
    /// Residual medians evaluated at the coefficient BEFORE the final update.
    pub last_negative_residual: Option<f64>,
    pub last_positive_residual: Option<f64>,
    pub last_delta: Option<f64>,
}

// MathNet's float MedianInplace averages the middle pair with float addition and
// division. Preserve that rounding (including overflow detection), not f64 averaging.
fn median(values: &mut [f32]) -> f32 {
    let even = values.len().is_multiple_of(2);
    let middle = values.len() / 2;
    let (lower, pivot, _) = values.select_nth_unstable_by(middle, f32::total_cmp);
    let upper = *pivot;
    if even {
        let lower = *lower.iter().max_by(|a, b| a.total_cmp(b)).unwrap();
        (lower + upper) / 2.0_f32
    } else {
        upper
    }
}
fn center(values: &[f32], method: CenterMethod) -> f64 {
    if values.is_empty() {
        return 0.;
    }
    let result = match method {
        // Enumerable.Average(IEnumerable<float>) accumulates in double and returns float.
        CenterMethod::Mean => {
            (values.iter().map(|v| *v as f64).sum::<f64>() / values.len() as f64) as f32
        }
        CenterMethod::Median => median(&mut values.to_vec()),
    };
    result as f64
}
fn residual_median(
    x: &[f32],
    y: &[f32],
    coefficient: f64,
    scratch: &mut [f32],
) -> Result<f64, String> {
    if scratch.is_empty() {
        return Ok(0.);
    }
    for ((x, y), out) in x.iter().zip(y).zip(scratch.iter_mut()) {
        // Explicit two rounding steps match the float-array expression in the artifact.
        let spill = (*x as f64 * coefficient) as f32;
        *out = *y - spill;
        if !out.is_finite() {
            return Err(
                "Automatic compensation residual overflowed; no coefficient was produced".into(),
            );
        }
    }
    let value = median(scratch) as f64;
    if !value.is_finite() {
        return Err("Automatic compensation median overflowed; no coefficient was produced".into());
    }
    Ok(value)
}

/// Estimate one matrix[target][source] coefficient. Paired axes must contain the
/// same selected events in the same order within each population. Negative and
/// positive populations may have different event counts or come from different samples.
/// Reject empty/nonfinite populations rather than interpreting absent evidence as zero.
pub fn estimate_pair(
    negative_x: &[f32],
    negative_y: &[f32],
    positive_x: &[f32],
    positive_y: &[f32],
    method: CenterMethod,
) -> Result<PairEstimate, String> {
    estimate_pair_with_policy(
        negative_x,
        negative_y,
        positive_x,
        positive_y,
        method,
        EmptyPopulationPolicy::RequireEvents,
    )
}

/// Source-compatible empty gates contribute zero centers and zero residual
/// medians. This is a numerical fallback, not evidence of a measured population.
pub fn estimate_pair_with_policy(
    negative_x: &[f32],
    negative_y: &[f32],
    positive_x: &[f32],
    positive_y: &[f32],
    method: CenterMethod,
    empty_population_policy: EmptyPopulationPolicy,
) -> Result<PairEstimate, String> {
    if negative_x.len() != negative_y.len() || positive_x.len() != positive_y.len() {
        return Err("Automatic compensation axes must contain paired events".into());
    }
    if empty_population_policy.is_require_events()
        && (negative_x.is_empty() || positive_x.is_empty())
    {
        return Err(
            "Automatic compensation requires nonempty negative and positive populations".into(),
        );
    }
    if [negative_x, negative_y, positive_x, positive_y]
        .iter()
        .any(|values| values.iter().any(|v| !v.is_finite()))
    {
        return Err("Automatic compensation populations contain nonfinite values".into());
    }
    let nx = center(negative_x, method);
    let ny = center(negative_y, method);
    let px = center(positive_x, method);
    let py = center(positive_y, method);
    if [nx, ny, px, py].iter().any(|v| !v.is_finite()) {
        return Err("Automatic compensation population statistic overflowed".into());
    }
    let dx = px - nx;
    let dy = py - ny;
    let initial = if dx < FLOOR {
        0.0
    } else {
        let ratio = dy / dx;
        if ratio < FLOOR {
            0.0
        } else {
            ratio
        }
    };
    let mut result = PairEstimate {
        method,
        negative_count: negative_x.len(),
        positive_count: positive_x.len(),
        negative_x: nx,
        negative_y: ny,
        positive_x: px,
        positive_y: py,
        delta_x: dx,
        delta_y: dy,
        initial_coefficient: initial,
        coefficient: initial,
        iterations: 0,
        termination: PairTermination::MeanRatio,
        last_negative_residual: None,
        last_positive_residual: None,
        last_delta: None,
    };
    if dx < FLOOR {
        result.termination = PairTermination::InsufficientSeparation;
        return Ok(result);
    }
    if initial == 0.0 {
        result.termination = PairTermination::ClippedToZero;
        return Ok(result);
    }
    if method == CenterMethod::Mean {
        return Ok(result);
    }
    if initial >= REFINEMENT_LIMIT {
        result.termination = PairTermination::InitialAtOrAboveRefinementLimit;
        return Ok(result);
    }
    let mut negative_scratch = vec![0.0_f32; negative_x.len()];
    let mut positive_scratch = vec![0.0_f32; positive_x.len()];
    result.termination = PairTermination::IterationLimit;
    for iteration in 1..=10 {
        let negative = residual_median(
            negative_x,
            negative_y,
            result.coefficient,
            &mut negative_scratch,
        )?;
        let positive = residual_median(
            positive_x,
            positive_y,
            result.coefficient,
            &mut positive_scratch,
        )?;
        let difference = positive - negative;
        let correction = difference / dx;
        result.coefficient += correction;
        result.iterations = iteration;
        result.last_negative_residual = Some(negative);
        result.last_positive_residual = Some(positive);
        result.last_delta = Some(correction);
        if result.coefficient < FLOOR {
            result.coefficient = 0.0;
            result.termination = PairTermination::ClippedToZero;
            break;
        }
        // A zero negative residual intentionally yields Inf or NaN in this ratio;
        // the independent absolute-correction condition remains available.
        if difference.abs() / negative.abs() < 1e-4 {
            result.termination = PairTermination::ResidualConverged;
            break;
        }
        if correction.abs() < FLOOR {
            result.termination = PairTermination::DeltaConverged;
            break;
        }
        if result.coefficient >= REFINEMENT_LIMIT {
            result.termination = PairTermination::RefinementLimitReached;
            break;
        }
    }
    Ok(result)
}
