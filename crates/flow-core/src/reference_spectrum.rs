//! Ordinary single-stain reference columns from full raw positive/negative populations.
//! No gain/QC transfer, background addback or autofluorescence inference is performed.
//! Finite inputs are required deliberately; malformed values are never imputed.
pub use crate::auto_compensation::CenterMethod;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Normalization {
    DataPeak,
    Detector(usize),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReferenceRejection {
    InsufficientPositiveEvents,
    InsufficientNegativeEvents,
    InvalidNegativeSd,
    InsufficientStainIndex,
    PositiveBelowThreshold,
    DifferenceBelowThreshold,
    NormalizationBelowThreshold,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ControlQuality {
    pub positive_count: usize,
    pub negative_count: usize,
    /// LINQ-compatible f32-rounded means, widened for serialization.
    pub positive_mean: Option<f64>,
    pub negative_mean: Option<f64>,
    pub negative_sd: f64,
    pub stain_index: Option<f64>,
    pub valid: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ReferenceSpectrumResult {
    pub valid: bool,
    pub method: CenterMethod,
    pub normalization: Normalization,
    /// Detector order matches the input column order. None means unusable reference.
    pub spectrum: Option<Vec<f64>>,
    pub normalize_detector: Option<usize>,
    /// Empty only if the corresponding population is empty.
    pub positive_center: Vec<f64>,
    pub negative_center: Vec<f64>,
    /// Difference before/after force-positive; empty if quality failed.
    pub raw_difference: Vec<f64>,
    pub clipped_difference: Vec<f64>,
    pub negative_discarded: bool,
    pub quality: ControlQuality,
    pub rejection_reasons: Vec<ReferenceRejection>,
    pub warnings: Vec<String>,
}

fn validation_mean(values: &[f32]) -> Option<f64> {
    (!values.is_empty()).then(|| {
        (values.iter().map(|v| f64::from(*v)).sum::<f64>() / values.len() as f64) as f32 as f64
    })
}

pub(crate) fn center(values: &[f32], method: CenterMethod) -> Result<f64, String> {
    let result = match method {
        CenterMethod::Mean => {
            // MathNet StreamingStatistics updates a double running mean.
            values.iter().enumerate().fold(0.0, |mean, (i, value)| {
                mean + (f64::from(*value) - mean) / (i + 1) as f64
            })
        }
        CenterMethod::Median => {
            let mut scratch = values.to_vec();
            let midpoint = scratch.len() / 2;
            let (lower, pivot, _) = scratch.select_nth_unstable_by(midpoint, f32::total_cmp);
            let upper = *pivot;
            let median = if values.len().is_multiple_of(2) {
                let lower = lower.iter().copied().max_by(f32::total_cmp).unwrap();
                (lower + upper) / 2.0_f32
            } else {
                upper
            };
            f64::from(median)
        }
    };
    if !result.is_finite() {
        return Err("Reference spectrum population statistic overflowed".into());
    }
    Ok(result)
}

/// Construct one ordinary dye reference column. Detector-major populations may
/// have different event counts. Quality axes must contain the same selected
/// events as their corresponding population, but may be another raw parameter.
/// Structural/nonfinite errors return Err; scientifically rejected controls return
/// a serializable valid=false report and no spectrum. No input is mutated.
pub fn calculate_reference_spectrum(
    positive: &[Vec<f32>],
    negative: &[Vec<f32>],
    quality_positive: &[f32],
    quality_negative: &[f32],
    method: CenterMethod,
    normalization: Normalization,
) -> Result<ReferenceSpectrumResult, String> {
    if positive.is_empty() || positive.len() != negative.len() || positive.len() > 1024 {
        return Err(
            "Reference spectrum requires matching detector counts between 1 and 1024".into(),
        );
    }
    if let Normalization::Detector(index) = normalization {
        if index >= positive.len() {
            return Err("Reference spectrum normalization detector is out of range".into());
        }
    }
    for (columns, quality) in [(positive, quality_positive), (negative, quality_negative)] {
        if columns.iter().any(|column| column.len() != quality.len()) {
            return Err(
                "Reference spectrum detector and quality populations must contain paired events"
                    .into(),
            );
        }
        if quality
            .iter()
            .chain(columns.iter().flatten())
            .any(|v| !v.is_finite())
        {
            return Err("Reference spectrum populations contain nonfinite values".into());
        }
    }
    let positive_mean = validation_mean(quality_positive);
    let negative_mean = validation_mean(quality_negative);
    let negative_sd = if quality_negative.len() > 1 {
        let mean = negative_mean.unwrap();
        (quality_negative
            .iter()
            .map(|v| (f64::from(*v) - mean).powi(2))
            .sum::<f64>()
            / (quality_negative.len() - 1) as f64)
            .sqrt()
    } else {
        0.0
    };
    let stain_index = positive_mean.zip(negative_mean).and_then(|(pos, neg)| {
        (pos > neg && negative_sd > 0.0).then(|| (pos - neg) / (2.0 * negative_sd))
    });
    let mut rejection_reasons = Vec::new();
    if quality_positive.is_empty() {
        rejection_reasons.push(ReferenceRejection::InsufficientPositiveEvents);
    }
    if quality_negative.len() < 2 {
        rejection_reasons.push(ReferenceRejection::InsufficientNegativeEvents);
    }
    if negative_sd <= 0.0 {
        rejection_reasons.push(ReferenceRejection::InvalidNegativeSd);
    }
    if !stain_index.is_some_and(|si| si >= 2.0) {
        rejection_reasons.push(ReferenceRejection::InsufficientStainIndex);
    }
    let quality = ControlQuality {
        positive_count: quality_positive.len(),
        negative_count: quality_negative.len(),
        positive_mean,
        negative_mean,
        negative_sd,
        stain_index,
        valid: rejection_reasons.is_empty(),
    };
    let centers = |columns: &[Vec<f32>]| -> Result<Vec<f64>, String> {
        if columns[0].is_empty() {
            Ok(Vec::new())
        } else {
            columns
                .iter()
                .map(|column| center(column, method))
                .collect()
        }
    };
    let mut result = ReferenceSpectrumResult {
        valid: false,
        method,
        normalization,
        spectrum: None,
        normalize_detector: None,
        positive_center: centers(positive)?,
        negative_center: centers(negative)?,
        raw_difference: Vec::new(),
        clipped_difference: Vec::new(),
        negative_discarded: false,
        quality,
        rejection_reasons,
        warnings: Vec::new(),
    };
    if !result.quality.valid {
        return Ok(result);
    }
    if result.positive_center.iter().all(|v| *v < 1.0) {
        result
            .rejection_reasons
            .push(ReferenceRejection::PositiveBelowThreshold);
        return Ok(result);
    }
    result.negative_discarded = result.negative_center.iter().all(|v| *v <= 0.0);
    if result.negative_discarded {
        result.warnings.push("The entirely nonpositive negative spectrum was discarded; positive centers were used directly".into());
    }
    result.raw_difference = result
        .positive_center
        .iter()
        .zip(&result.negative_center)
        .map(|(p, n)| if result.negative_discarded { *p } else { p - n })
        .collect();
    result.clipped_difference = result.raw_difference.iter().map(|v| v.max(0.0)).collect();
    if result.raw_difference.iter().any(|v| *v < 0.0) {
        result.warnings.push(
            "Negative reference differences were clipped to zero before normalization".into(),
        );
    }
    if result.clipped_difference.iter().all(|v| *v < 1.0) {
        result
            .rejection_reasons
            .push(ReferenceRejection::DifferenceBelowThreshold);
        return Ok(result);
    }
    let index = match normalization {
        Normalization::Detector(index) => index,
        Normalization::DataPeak => {
            // First maximal detector wins ties; no unstable reorder of detector identity.
            (1..positive.len()).fold(0, |best, i| {
                if result.clipped_difference[i] > result.clipped_difference[best] {
                    i
                } else {
                    best
                }
            })
        }
    };
    result.normalize_detector = Some(index);
    let denominator = result.clipped_difference[index];
    if denominator < 1.0 {
        result
            .rejection_reasons
            .push(ReferenceRejection::NormalizationBelowThreshold);
        return Ok(result);
    }
    result.spectrum = Some(
        result
            .clipped_difference
            .iter()
            .map(|v| v / denominator)
            .collect(),
    );
    result.valid = true;
    Ok(result)
}
