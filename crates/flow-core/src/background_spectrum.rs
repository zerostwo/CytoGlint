//! Raw detector background centers; no normalization, gain transfer or inference.
pub use crate::auto_compensation::CenterMethod;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BackgroundRejection {
    EmptyPopulation,
    AllBelowThreshold,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BackgroundSpectrumResult {
    pub valid: bool,
    pub count: usize,
    pub method: CenterMethod,
    pub raw_centers: Vec<f64>,
    pub clipped_values: Vec<f64>,
    pub rejection: Option<BackgroundRejection>,
}

/// Full-population MathNet-style f64 means or f32-rounded medians, followed by
/// negative-to-zero clipping. At least one detector center must be >=1.
/// The caller selects raw detector columns and the gate; no subsampling occurs.
/// Nonfinite input is rejected rather than silently imputing missing information.
pub fn calculate_background_spectrum(
    columns: &[Vec<f32>],
    method: CenterMethod,
) -> Result<BackgroundSpectrumResult, String> {
    if columns.is_empty() || columns.len() > crate::model::MAX_CHANNELS {
        return Err("Background spectrum requires between 1 and 1024 detector columns".into());
    }
    let count = columns[0].len();
    if count
        .checked_mul(columns.len())
        .is_none_or(|n| n > crate::model::MAX_VALUES)
        || columns
            .iter()
            .any(|c| c.len() != count || c.iter().any(|v| !v.is_finite()))
    {
        return Err("Background spectrum requires equal finite detector columns within the dataset size limit".into());
    }
    let raw_centers = if count == 0 {
        Vec::new()
    } else {
        columns
            .iter()
            .map(|c| crate::reference_spectrum::center(c, method))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| "Background spectrum population statistic overflowed")?
    };
    let clipped_values: Vec<f64> = raw_centers.iter().map(|v| v.max(0.)).collect();
    let rejection = if count == 0 {
        Some(BackgroundRejection::EmptyPopulation)
    } else if clipped_values.iter().all(|v| *v < 1.) {
        Some(BackgroundRejection::AllBelowThreshold)
    } else {
        None
    };
    Ok(BackgroundSpectrumResult {
        valid: rejection.is_none(),
        count,
        method,
        raw_centers,
        clipped_values,
        rejection,
    })
}
