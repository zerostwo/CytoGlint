//! Independent autofluorescence reference calculation from full raw populations.
//!
//! Unlike an ordinary single-stain control, this path has no stain-index or SD
//! acceptance check. It always normalizes at the first maximal detector. Source:
//! retained RefSpectraCalculator.cs:66–168, described in the research documents.
//! Rejecting nonfinite inputs instead of imputing NaNs is deliberate hardening.
pub use crate::auto_compensation::CenterMethod;
use crate::model::{MAX_CHANNELS, MAX_VALUES};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutofluorescenceRejection {
    EmptyPositivePopulation,
    PositiveBelowThreshold,
    DifferenceBelowThreshold,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AutofluorescenceResult {
    pub valid: bool,
    pub positive_count: usize,
    /// Zero for an omitted negative population or one with zero events.
    pub negative_count: usize,
    pub method: CenterMethod,
    /// Detector-ordered centers; empty only for an omitted/empty population.
    pub positive_center: Vec<f64>,
    pub negative_center: Vec<f64>,
    /// Empty when positive-population acceptance failed before subtraction.
    pub raw_difference: Vec<f64>,
    pub clipped_difference: Vec<f64>,
    /// No candidate column is returned when scientific acceptance fails.
    pub spectrum: Option<Vec<f64>>,
    pub normalize_detector: Option<usize>,
    /// True only when a nonempty negative center vector was entirely <=0.
    pub negative_discarded: bool,
    pub rejection: Option<AutofluorescenceRejection>,
}

fn population_centers(
    columns: &[Vec<f32>],
    method: CenterMethod,
) -> Result<(usize, Vec<f64>), String> {
    let count = columns[0].len();
    if count
        .checked_mul(columns.len())
        .is_none_or(|n| n > MAX_VALUES)
        || columns
            .iter()
            .any(|c| c.len() != count || c.iter().any(|v| !v.is_finite()))
    {
        return Err("Autofluorescence populations require equal finite detector columns within the dataset size limit".into());
    }
    let centers = if count == 0 {
        Vec::new()
    } else {
        columns
            .iter()
            .map(|c| crate::reference_spectrum::center(c, method))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| "Autofluorescence population statistic overflowed")?
    };
    Ok((count, centers))
}

/// Build one AF dye column from explicitly selected raw detector populations.
/// Columns within each population must contain the same events in detector order;
/// positive and negative event counts may differ. A missing or zero-event negative
/// population is permitted. Even a single constant event can yield a valid AF
/// reference: there is no ordinary-control count>=2, SD or stain-index condition.
///
/// Negative centers are discarded as a whole if all are <=0. Otherwise signed
/// centers are subtracted, then negative differences become zero. Positive and
/// difference vectors each require at least one value >=1 before normalization.
pub fn calculate_autofluorescence(
    positive: &[Vec<f32>],
    negative: Option<&[Vec<f32>]>,
    method: CenterMethod,
) -> Result<AutofluorescenceResult, String> {
    if positive.is_empty()
        || positive.len() > MAX_CHANNELS
        || negative.is_some_and(|n| n.len() != positive.len())
    {
        return Err(
            "Autofluorescence requires between 1 and 1024 matching detector columns".into(),
        );
    }
    let (positive_count, positive_center) = population_centers(positive, method)?;
    let (negative_count, negative_center) = match negative {
        Some(columns) => population_centers(columns, method)?,
        None => (0, Vec::new()),
    };
    let mut result = AutofluorescenceResult {
        valid: false,
        positive_count,
        negative_count,
        method,
        positive_center,
        negative_center,
        raw_difference: Vec::new(),
        clipped_difference: Vec::new(),
        spectrum: None,
        normalize_detector: None,
        negative_discarded: false,
        rejection: None,
    };
    if positive_count == 0 {
        result.rejection = Some(AutofluorescenceRejection::EmptyPositivePopulation);
        return Ok(result);
    }
    if result.positive_center.iter().all(|v| *v < 1.) {
        result.rejection = Some(AutofluorescenceRejection::PositiveBelowThreshold);
        return Ok(result);
    }
    result.negative_discarded =
        negative_count > 0 && result.negative_center.iter().all(|v| *v <= 0.);
    result.raw_difference = if negative_count == 0 || result.negative_discarded {
        result.positive_center.clone()
    } else {
        result
            .positive_center
            .iter()
            .zip(&result.negative_center)
            .map(|(p, n)| p - n)
            .collect()
    };
    result.clipped_difference = result.raw_difference.iter().map(|v| v.max(0.)).collect();
    if result.clipped_difference.iter().all(|v| *v < 1.) {
        result.rejection = Some(AutofluorescenceRejection::DifferenceBelowThreshold);
        return Ok(result);
    }
    let peak = (1..positive.len()).fold(0, |best, i| {
        if result.clipped_difference[i] > result.clipped_difference[best] {
            i
        } else {
            best
        }
    });
    let maximum = result.clipped_difference[peak];
    result.spectrum = Some(
        result
            .clipped_difference
            .iter()
            .map(|v| v / maximum)
            .collect(),
    );
    result.normalize_detector = Some(peak);
    result.valid = true;
    Ok(result)
}
