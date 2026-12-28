//! Independent spectral control histogram refinement from static behavioral evidence.
//! See SPECTRAL-CONTROL-GATES-RESEARCH.md; synthetic tests are not vendor runtime parity.
use crate::auto_gate_histogram::{
    propose_stain_with_bounds, scan_peaks, Peak, ProposalStatus, StainProposal, BINS, HEIGHT,
};
use crate::numerics::Transform;
use serde::{Deserialize, Serialize};

/// Select only from explicit instrument metadata or an explicit user selection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Default)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum SpectralGateProfile {
    #[default]
    Generic,
    NovoCyteA10 {
        third_party: bool,
    },
}

// Serde unit variants silently ignore extra internally tagged fields even with
// deny_unknown_fields. Deserialize through a zero-field struct variant instead.
impl<'de> Deserialize<'de> for SpectralGateProfile {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
        enum Wire {
            Generic {},
            NovoCyteA10 { third_party: bool },
        }
        Ok(match Wire::deserialize(deserializer)? {
            Wire::Generic {} => Self::Generic,
            Wire::NovoCyteA10 { third_party } => Self::NovoCyteA10 { third_party },
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HalfPeakEstimate {
    pub bins: usize,
    pub density_bounds: [f64; 2],
    pub center: f64,
    pub standard_deviation: f64,
    pub used_half_height: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeakRefinement {
    pub input_count: usize,
    /// Coordinates use the source transform's units (decades for Logicle).
    pub original_bounds: [f64; 2],
    pub refined_bounds: [f64; 2],
    pub percentiles: Option<[f64; 5]>,
    pub robust_bounds: [Option<f64>; 2],
    pub half_peak: Option<HalfPeakEstimate>,
    pub half_peak_unavailable: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpectralStainProposal {
    #[serde(flatten)]
    pub proposal: StainProposal,
    pub profile: SpectralGateProfile,
    pub refinements: Vec<PeakRefinement>,
    pub valley_merged: bool,
}

#[derive(Clone)]
struct RefinedPeak {
    indices: Peak,
    raw: [f32; 3],
    refinement: PeakRefinement,
}

/// All parent events participate. Detection Logicle parameters must already have
/// the source's below-zero restriction applied by the caller. The original
/// display transform is needed for the A10 positive-only screen midpoint.
#[allow(clippy::too_many_arguments)]
pub fn propose_spectral_stain_with_bounds(
    values: &[f32],
    detection_transform: &Transform,
    mut detection_bounds: [f64; 2],
    display_bounds: [f64; 2],
    shared_negative: bool,
    profile: SpectralGateProfile,
    display_transform: Option<&Transform>,
) -> Result<SpectralStainProposal, String> {
    if !detection_bounds.iter().all(|v| v.is_finite()) || detection_bounds[0] >= detection_bounds[1]
    {
        return Err("spectral detection bounds must be finite and increasing".into());
    }
    if matches!(
        profile,
        SpectralGateProfile::NovoCyteA10 { third_party: false }
    ) {
        detection_bounds[1] = detection_bounds[1].max(100000.0);
    }
    let mut proposal = propose_stain_with_bounds(
        values,
        detection_transform,
        detection_bounds,
        display_bounds,
        shared_negative,
    )?;
    // Keep histogram/input diagnostics, but never inherit ordinary gate geometry
    // or the ordinary one-peak interpretation before spectral refinement.
    proposal.status = ProposalStatus::Unchanged;
    proposal.negative = None;
    proposal.positive = None;
    proposal.negative_count = None;
    proposal.positive_count = None;
    proposal.histogram.negative = None;
    proposal.histogram.positive = None;
    proposal
        .warnings
        .retain(|s| s.starts_with("log10 excluded") || s.contains("outside the histogram bounds"));
    let mut result = SpectralStainProposal {
        proposal,
        profile,
        refinements: Vec::new(),
        valley_merged: false,
    };
    if values.is_empty()
        || result.proposal.transformed_bounds[1] - result.proposal.transformed_bounds[0] < 1e-7
    {
        return Ok(result);
    }
    let prepared = detection_transform.prepare()?;
    let (scale, offset) = source_units(detection_transform);
    let coordinates: Vec<f32> = values
        .iter()
        .filter(|&&v| !matches!(detection_transform, Transform::Log10) || v > 0.0)
        .map(|&v| {
            prepared
                .forward(v as f64)
                .map(|v| (v * scale - offset) as f32)
        })
        .collect::<Result<_, _>>()?;
    let x: Vec<f64> = result
        .proposal
        .histogram
        .x
        .iter()
        .map(|v| v * scale - offset)
        .collect();
    let curve = &result.proposal.histogram.smoothed;
    let refine = |peak: Peak| -> Result<RefinedPeak, String> {
        let bounds = [x[peak.left], x[peak.right]];
        let subset: Vec<f32> = coordinates
            .iter()
            .copied()
            .filter(|&v| v as f64 > bounds[0] && (v as f64) < bounds[1])
            .collect();
        let refinement = refine_type_three(&subset, bounds)?;
        let raw = [
            refinement.refined_bounds[0],
            x[peak.top],
            refinement.refined_bounds[1],
        ]
        .map(|v| prepared.inverse((v + offset) / scale).map(|v| v as f32));
        let [left, top, right] = raw;
        let raw = [left?, top?, right?];
        if raw.iter().any(|v| !v.is_finite()) {
            return Err("spectral gate endpoint exceeds float32 range".into());
        }
        Ok(RefinedPeak {
            indices: peak,
            raw,
            refinement,
        })
    };
    let (mut peaks, merged) = find_spectral_peaks(curve, refine)?;
    result.valley_merged = merged;
    if peaks.len() == 2 && shallow_pair(&peaks, curve) {
        let second = peaks.pop().unwrap();
        peaks[0].raw[2] = second.raw[2];
        if second.raw[1] >= peaks[0].raw[1] {
            peaks[0].raw[1] = second.raw[1];
        }
        // Retain both original refinements: outer bounds are merged without a
        // second density fit, as in the inspected caller.
        result.refinements.push(peaks[0].refinement.clone());
        result.refinements.push(second.refinement);
        result.valley_merged = true;
    } else {
        result.refinements = peaks.iter().map(|p| p.refinement.clone()).collect();
    }
    result.proposal.peak_count = peaks.len();
    if peaks.is_empty() || peaks.len() > 2 {
        result.proposal.reason = Some(
            if peaks.is_empty() {
                "no_accepted_peaks"
            } else {
                "too_many_peaks"
            }
            .into(),
        );
        return Ok(result);
    }
    let rectangle = |p: &RefinedPeak| [p.raw[0], p.raw[0] + (p.raw[2] - p.raw[0])];
    let first = rectangle(&peaks[0]);
    let [axis_min, axis_max] = display_bounds;
    let (negative, positive) = if peaks.len() == 2 {
        (first, rectangle(&peaks[1]))
    } else if matches!(profile, SpectralGateProfile::NovoCyteA10 { .. }) {
        const SPLIT: f32 = 10000.0;
        if peaks[0].raw[1] > SPLIT && first[1] > SPLIT {
            let display = display_transform.unwrap_or(detection_transform).prepare()?;
            let left = first[0].min(SPLIT) as f64;
            let midpoint = display
                .inverse((display.forward(axis_min)? + display.forward(left)?) / 2.0)?
                as f32;
            ([midpoint, SPLIT], [first[0].max(SPLIT), first[1]])
        } else {
            (
                [first[0], first[1].min(SPLIT)],
                [
                    SPLIT,
                    ((first[1].max(SPLIT) as f64 + axis_max) as f32) / 2.0,
                ],
            )
        }
    } else if shared_negative {
        result.proposal.warnings.push(
            "single peak interpreted as positive because a shared negative is assigned".into(),
        );
        (
            [((axis_min + first[0] as f64) as f32) / 2.0, first[0]],
            first,
        )
    } else {
        result.proposal.warnings.push(
            "single peak interpreted as negative; the proposed positive range may be empty".into(),
        );
        (
            first,
            [first[1], ((first[1] as f64 + axis_max) as f32) / 2.0],
        )
    };
    let negative = negative.map(f64::from);
    let positive = positive.map(f64::from);
    if [negative, positive]
        .iter()
        .any(|r| !r.iter().all(|v| v.is_finite()) || r[0] >= r[1])
    {
        result.proposal.reason = Some("degenerate_proposed_ranges".into());
        return Ok(result);
    }
    let count = |r: [f64; 2]| {
        values
            .iter()
            .filter(|&&v| v as f64 >= r[0] && v as f64 <= r[1])
            .count()
    };
    let preview = |r: [f64; 2]| -> Option<[f64; 2]> {
        Some([prepared.forward(r[0]).ok()?, prepared.forward(r[1]).ok()?])
    };
    result.proposal.negative = Some(negative);
    result.proposal.positive = Some(positive);
    result.proposal.negative_count = Some(count(negative));
    result.proposal.positive_count = Some(count(positive));
    result.proposal.histogram.negative = preview(negative);
    result.proposal.histogram.positive = preview(positive);
    if result.proposal.histogram.negative.is_none() || result.proposal.histogram.positive.is_none()
    {
        result
            .proposal
            .warnings
            .push("a raw gate endpoint cannot be shown on the histogram transform".into());
    }
    if result.proposal.negative_count == Some(0) || result.proposal.positive_count == Some(0) {
        result
            .proposal
            .warnings
            .push("a proposed range contains no parent-population events".into());
    }
    result.proposal.reason = None;
    result.proposal.status = ProposalStatus::Proposed;
    Ok(result)
}

fn source_units(transform: &Transform) -> (f64, f64) {
    match transform {
        Transform::Logicle { m, a, .. } => (m + a, *a),
        _ => (1.0, 0.0),
    }
}

fn shallow_pair(peaks: &[RefinedPeak], curve: &[f64]) -> bool {
    if peaks.len() != 2 {
        return false;
    }
    let (a, b) = (&peaks[0], &peaks[1]);
    if (a.raw[0] - a.raw[1]).abs() < 1e-7 || (b.raw[1] - b.raw[2]).abs() < 1e-7 {
        return false;
    }
    // PointF heights and subtraction happen at float32 before comparison.
    let left_top = curve[a.indices.top] as f32;
    let right_top = curve[b.indices.top] as f32;
    ((left_top - curve[a.indices.right] as f32) as f64) < left_top as f64 * 0.1
        || ((right_top - curve[b.indices.left] as f32) as f64) < right_top as f64 * 0.1
}

fn find_spectral_peaks<F>(curve: &[f64], refine: F) -> Result<(Vec<RefinedPeak>, bool), String>
where
    F: Fn(Peak) -> Result<RefinedPeak, String>,
{
    let reverse: Vec<f64> = curve.iter().rev().copied().collect();
    let maximum = reverse.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let detect = |coefficient: f64| -> Result<Vec<RefinedPeak>, String> {
        scan_peaks(&reverse, (coefficient * maximum).max(HEIGHT))
            .into_iter()
            .rev()
            .map(|p| {
                refine(Peak {
                    left: BINS - 1 - p.right,
                    top: BINS - 1 - p.top,
                    right: BINS - 1 - p.left,
                })
            })
            .collect()
    };
    let initial = detect(0.02)?;
    if initial.len() == 2 {
        return Ok((initial, false));
    }
    let mut current = initial.clone();
    let (mut lower, mut upper, mut coefficient) = (0.0, 1.0, 0.02);
    for _ in 0..20 {
        if current.len() == 2 {
            return Ok((current, false));
        }
        let lowering = current.len() < 2;
        if lowering {
            upper = coefficient;
        } else {
            lower = coefficient;
        }
        coefficient = (lower + upper) / 2.0;
        let next = detect(coefficient)?;
        if lowering && current.len() == 1 && shallow_pair(&next, curve) {
            return Ok((current, true));
        }
        current = next;
    }
    Ok((initial, false))
}

fn percentile(sorted: &[f32], fraction: f64) -> f64 {
    let index = (sorted.len() - 1) as f64 * fraction;
    let lower = index.floor() as usize;
    let upper = index.ceil() as usize;
    sorted[lower] as f64 + (sorted[upper] - sorted[lower]) as f64 * (index - lower as f64)
}

fn refine_type_three(values: &[f32], bounds: [f64; 2]) -> Result<PeakRefinement, String> {
    let mut report = PeakRefinement {
        input_count: values.len(),
        original_bounds: bounds,
        refined_bounds: bounds,
        percentiles: None,
        robust_bounds: [None, None],
        half_peak: None,
        half_peak_unavailable: None,
    };
    if values.is_empty() {
        report.half_peak_unavailable = Some("empty_peak_population".into());
        return Ok(report);
    }
    let mut sorted = values.to_vec();
    sorted.sort_by(f32::total_cmp);
    let quantiles = [0.005, 0.25, 0.5, 0.75, 0.995].map(|q| percentile(&sorted, q));
    let [tail_low, q1, median, q3, tail_high] = quantiles;
    report.percentiles = Some(quantiles);
    if median > q1 {
        report.robust_bounds[0] = Some((median - (0.75 * (median - q1) * 2.0) * 3.0).max(tail_low));
    }
    if q3 > median {
        report.robust_bounds[1] =
            Some((median + (0.75 * (q3 - median) * 2.0) * 3.0).min(tail_high));
    }
    match half_peak_estimate(&sorted)? {
        Ok(estimate) => {
            let lower = estimate.center - 5.0 * estimate.standard_deviation;
            let upper = estimate.center + 5.0 * estimate.standard_deviation;
            report.refined_bounds[0] =
                bounds[0].max(report.robust_bounds[0].map_or(lower, |r| lower.min(r)));
            report.refined_bounds[1] =
                bounds[1].min(report.robust_bounds[1].map_or(upper, |r| upper.max(r)));
            report.half_peak = Some(estimate);
        }
        Err(reason) => report.half_peak_unavailable = Some(reason.into()),
    }
    if let Some(lower) = report.robust_bounds[0] {
        report.refined_bounds[0] = report.refined_bounds[0].max(lower);
    }
    if let Some(upper) = report.robust_bounds[1] {
        report.refined_bounds[1] = report.refined_bounds[1].min(upper);
    }
    Ok(report)
}

// A resource limit rejects the proposal explicitly; it never changes bandwidth,
// truncates events, or silently substitutes a coarser histogram.
const MAX_HALF_PEAK_BINS: usize = 1_000_000;
fn half_peak_estimate(sorted: &[f32]) -> Result<Result<HalfPeakEstimate, &'static str>, String> {
    if sorted.len() < 2 {
        return Ok(Err("insufficient_peak_population"));
    }
    let mean = (sorted.iter().map(|&v| v as f64).sum::<f64>() / sorted.len() as f64) as f32 as f64;
    let sd = (sorted
        .iter()
        .map(|&v| (v as f64 - mean).powi(2))
        .sum::<f64>()
        / (sorted.len() - 1) as f64)
        .sqrt();
    if mean <= 0.0 || sd <= 0.0 || !sd.is_finite() {
        return Ok(Err("nonpositive_peak_mean_or_spread"));
    }
    let first = sorted[0] as f64;
    let last = sorted[sorted.len() - 1] as f64;
    let low = first - (last - first) / 2.0;
    // Sequential source update intentionally expands upper by 0.75 original span.
    let high = last + (last - low) / 2.0;
    let bandwidth = 1.06 * sd * (sorted.len() as f64).powf(-0.2);
    if bandwidth < 1e-7 {
        return Ok(Err("bandwidth_below_resolution"));
    }
    let bin_count = ((high - low) / bandwidth).trunc() * 4.0;
    if !bin_count.is_finite() || bin_count > MAX_HALF_PEAK_BINS as f64 {
        return Err("spectral half-peak histogram exceeds the 1000000-bin resource limit".into());
    }
    let bins = bin_count as usize;
    if bins <= 1 || high - low < 1e-7 {
        return Ok(Err("degenerate_half_peak_histogram"));
    }
    let step = (high - low) / (bins - 1) as f64;
    let mut counts = vec![0.0; bins];
    for &v in sorted {
        let i = (((v as f64 - low) / (high - low) * (bins - 1) as f64) as usize).min(bins - 1);
        counts[i] += 1.0;
    }
    let density = gaussian_density(&counts);
    let mut mode = 0;
    for i in 1..bins {
        if density[i] > density[mode] {
            mode = i;
        }
    }
    if mode == 0 || mode == bins - 1 {
        return Ok(Err("half_peak_at_boundary"));
    }
    let (left, _) = crossing(&density, mode, 0, bins - 1, 0.6, true);
    let (right, _) = crossing(&density, mode, 0, bins - 1, 0.6, false);
    let approximate_sd = (right - left) / 2.0;
    let window_low = (mode as f64 - 4.0 * approximate_sd).max(0.0) as usize;
    let window_high = ((mode as f64 + 4.0 * approximate_sd) as usize).min(bins - 1);
    let (left, found_left) = crossing(&density, mode, window_low, window_high, 0.5, true);
    let (right, found_right) = crossing(&density, mode, window_low, window_high, 0.5, false);
    let used_half_height = found_left && found_right;
    let deviation = if used_half_height {
        (right - left) * step / 2.36
    } else {
        approximate_sd * step
    };
    let center = low + mode as f64 * step;
    // The source computes deviation/center and multiplies back in refinement.
    // Preserve that operation, while making zero-center failure explicit.
    if center == 0.0 {
        return Ok(Err("zero_half_peak_center"));
    }
    let standard_deviation = deviation / center * center;
    Ok(Ok(HalfPeakEstimate {
        bins,
        density_bounds: [low, high],
        center,
        standard_deviation,
        used_half_height,
    }))
}

fn gaussian_density(counts: &[f64]) -> Vec<f64> {
    let kernel: Vec<f64> = (-6_i32..=6)
        .map(|i| {
            (-0.5 * (i as f64 / 2.0).powi(2)).exp() / (2.0 * (2.0 * std::f64::consts::PI).sqrt())
        })
        .collect();
    (0..counts.len())
        .map(|i| {
            kernel
                .iter()
                .enumerate()
                .map(|(j, &w)| {
                    let index = i as isize + j as isize - 6;
                    let n = counts.len() as isize;
                    let reflected = if index < 0 {
                        -index - 1
                    } else if index >= n {
                        2 * n - index - 1
                    } else {
                        index
                    };
                    // The source reflects once and leaves extra padding zero when bins<6.
                    if reflected < 0 || reflected >= n {
                        0.0
                    } else {
                        counts[reflected as usize] * w
                    }
                })
                .sum()
        })
        .collect()
}

fn crossing(
    curve: &[f64],
    mode: usize,
    low: usize,
    high: usize,
    fraction: f64,
    left: bool,
) -> (f64, bool) {
    let target = curve[mode] * fraction;
    let hit = if left {
        (low..=mode).rev().find(|&i| curve[i] <= target)
    } else {
        (mode..=high).find(|&i| curve[i] <= target)
    };
    let Some(i) = hit else {
        return ((if left { low } else { high }) as f64, false);
    };
    let (a, b) = if left {
        (i, (i + 1).min(high))
    } else {
        (i.saturating_sub(1).max(low), i)
    };
    let difference = curve[b] - curve[a];
    let position = if difference.abs() > 1e-7 {
        a as f64 + (target - curve[a]) / difference * (b - a) as f64
    } else {
        i as f64
    };
    (position, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auto_gate_histogram::propose_stain;

    fn population(centers: &[usize]) -> Vec<f32> {
        let mut data = Vec::new();
        for &center in centers {
            for offset in -8_i32..=8 {
                let value =
                    10_f64.powf(((center as i32 + offset) as f64 + 0.25) / 255.0 * 5.0) as f32;
                data.extend(std::iter::repeat_n(
                    value,
                    ((9 - offset.abs()) * 20) as usize,
                ));
            }
        }
        data
    }
    fn propose(data: &[f32], shared: bool, profile: SpectralGateProfile) -> SpectralStainProposal {
        propose_spectral_stain_with_bounds(
            data,
            &Transform::Log10,
            [1.0, 100000.0],
            [1.0, 100000.0],
            shared,
            profile,
            None,
        )
        .unwrap()
    }
    #[test]
    fn spectral_refinement_keeps_gap_and_all_events() {
        let data = population(&[55, 190]);
        let original = data.clone();
        let spectral = propose(&data, false, SpectralGateProfile::Generic);
        let ordinary = propose_stain(&data, &Transform::Log10, 1.0, 100000.0, false).unwrap();
        let p = &spectral.proposal;
        assert_eq!(p.status, ProposalStatus::Proposed);
        assert_eq!(p.peak_count, 2);
        assert!(p.negative.unwrap()[1] < p.positive.unwrap()[0]);
        assert_eq!(ordinary.negative.unwrap()[1], ordinary.positive.unwrap()[0]);
        assert_eq!(p.histogram.counts, ordinary.histogram.counts);
        assert_eq!(p.in_range_count, data.len());
        assert_eq!(data, original);
        for r in &spectral.refinements {
            assert!(r.half_peak.is_some());
            assert!(r.refined_bounds[0] >= r.original_bounds[0]);
            assert!(r.refined_bounds[1] <= r.original_bounds[1]);
        }
    }
    #[test]
    fn percentile_refinement_has_independent_expected_values() {
        let values: Vec<f32> = (0..=1000).map(|v| v as f32 / 100.0 + 10.0).collect();
        let p = refine_type_three(&values, [9.0, 21.0]).unwrap();
        let q = p.percentiles.unwrap();
        for (observed, expected) in q.into_iter().zip([10.05, 12.5, 15.0, 17.5, 19.95]) {
            assert!((observed - expected).abs() < 1e-6);
        }
        assert_eq!(p.refined_bounds, [q[0], q[4]]);
        let h = p.half_peak.unwrap();
        assert_eq!(h.density_bounds, [5.0, 27.5]);
        // Sequential expansion, sample variance, bandwidth truncation before x4.
        let expected_sd = (1001.0 * 1002.0 / 12.0_f64).sqrt() / 100.0;
        let expected_bins =
            (22.5 / (1.06 * expected_sd * 1001_f64.powf(-0.2))).trunc() as usize * 4;
        assert_eq!(h.bins, expected_bins);
    }
    #[test]
    fn half_peak_gaussian_width_is_measured_from_density() {
        let mut data = Vec::new();
        for i in -100_i32..=100 {
            let x = i as f64 / 20.0;
            let count = (1000.0 * (-x * x / 2.0).exp()).round() as usize;
            data.extend(std::iter::repeat_n((10.0 + x) as f32, count));
        }
        let h = half_peak_estimate(&data).unwrap().unwrap();
        assert!((h.center - 10.0).abs() < 0.1);
        assert!((h.standard_deviation - 1.0).abs() < 0.05);
        assert!(h.used_half_height);
    }
    #[test]
    fn half_peak_handles_degenerate_quartiles_and_nonpositive_mean() {
        let constant = refine_type_three(&[2.0; 100], [1.0, 3.0]).unwrap();
        assert_eq!(constant.refined_bounds, [1.0, 3.0]);
        assert_eq!(
            constant.half_peak_unavailable.as_deref(),
            Some("nonpositive_peak_mean_or_spread")
        );
        let data: Vec<f32> = (0..=100).map(|i| -10.0 + i as f32 / 100.0).collect();
        let negative = refine_type_three(&data, [-11.0, -8.0]).unwrap();
        assert!(negative.half_peak.is_none());
        assert!(negative.refined_bounds[0] > -10.0 && negative.refined_bounds[1] < -9.0);
        let mut tied = vec![2.0; 80];
        tied.extend([2.1, 2.2, 2.3, 2.4, 2.5]);
        let h = refine_type_three(&tied, [1.0, 3.0]).unwrap();
        assert_eq!(h.robust_bounds, [None, None]);
        assert!(h.half_peak.is_some());
        assert!(h.refined_bounds[0] > 1.0 && h.refined_bounds[1] < 3.0);
    }
    #[test]
    fn generic_one_peak_uses_shared_negative_and_display_bounds() {
        let data = population(&[128]);
        let negative = propose(&data, false, SpectralGateProfile::Generic);
        let positive = propose(&data, true, SpectralGateProfile::Generic);
        assert_eq!(negative.proposal.peak_count, 1);
        assert_eq!(negative.proposal.negative, positive.proposal.positive);
        // Robust clipping leaves a few tail events in the fallback opposite gate.
        assert_eq!(negative.proposal.positive_count, Some(20));
        assert_eq!(positive.proposal.negative_count, Some(20));
    }
    #[test]
    fn a10_threshold_and_positive_midpoint_use_display_transform() {
        let positive = propose(
            &population(&[235]),
            false,
            SpectralGateProfile::NovoCyteA10 { third_party: true },
        );
        let p = &positive.proposal;
        assert_eq!(p.peak_count, 1);
        assert_eq!(p.negative.unwrap()[1], 10000.0);
        assert_eq!(p.negative.unwrap()[0], 100.0); // log midpoint of1 and10000
        assert!(p.positive.unwrap()[0] > 10000.0);
        let linear_display = propose_spectral_stain_with_bounds(
            &population(&[235]),
            &Transform::Log10,
            [1.0, 100000.0],
            [1.0, 100000.0],
            false,
            SpectralGateProfile::NovoCyteA10 { third_party: true },
            Some(&Transform::Linear),
        )
        .unwrap();
        assert_eq!(linear_display.proposal.negative.unwrap()[0], 5000.5);
        assert_eq!(linear_display.proposal.positive, p.positive);
        let negative = propose(
            &population(&[90]),
            true,
            SpectralGateProfile::NovoCyteA10 { third_party: true },
        );
        assert_eq!(negative.proposal.positive.unwrap(), [10000.0, 55000.0]);
        let generic = propose(&population(&[235]), false, SpectralGateProfile::Generic);
        assert_ne!(generic.proposal.negative, p.negative);
        let data = population(&[90]);
        let native = propose_spectral_stain_with_bounds(
            &data,
            &Transform::Log10,
            [1.0, 10000.0],
            [1.0, 100000.0],
            false,
            SpectralGateProfile::NovoCyteA10 { third_party: false },
            None,
        )
        .unwrap();
        let thirdparty = propose_spectral_stain_with_bounds(
            &data,
            &Transform::Log10,
            [1.0, 10000.0],
            [1.0, 100000.0],
            false,
            SpectralGateProfile::NovoCyteA10 { third_party: true },
            None,
        )
        .unwrap();
        assert_eq!(native.proposal.detection_bounds, [1.0, 100000.0]);
        assert_eq!(thirdparty.proposal.detection_bounds, [1.0, 10000.0]);
    }
    #[test]
    fn unchanged_no_peak_multimodal_and_validation() {
        for values in [vec![], vec![1.0; 100], population(&[40, 120, 200])] {
            let p = propose(&values, false, SpectralGateProfile::Generic);
            assert_eq!(p.proposal.status, ProposalStatus::Unchanged);
            assert!(p.proposal.negative.is_none() && p.proposal.positive.is_none());
        }
        assert!(propose_spectral_stain_with_bounds(
            &[f32::NAN],
            &Transform::Log10,
            [1.0, 10.0],
            [1.0, 10.0],
            false,
            SpectralGateProfile::Generic,
            None
        )
        .is_err());
    }
    #[test]
    fn interpolation_and_folded_gaussian_preserve_source_conventions() {
        let (x, found) = crossing(&[0.0, 2.0, 10.0, 6.0, 0.0], 2, 0, 4, 0.5, true);
        assert!(found);
        assert_eq!(x, 1.375);
        let (x, found) = crossing(&[0.0, 2.0, 10.0, 6.0, 0.0], 2, 0, 4, 0.5, false);
        assert!(found);
        assert!((x - 19.0 / 6.0).abs() < 1e-14);
        assert_eq!(
            crossing(&[9.0, 10.0, 9.0], 1, 0, 2, 0.5, true),
            (0.0, false)
        );
        let density = gaussian_density(&vec![10.0; 20]);
        assert!(density.windows(2).all(|w| (w[0] - w[1]).abs() < 1e-13));
        assert!(density[0] < 10.0 && density[0] > 9.98); // truncated Gaussian unnormalized
    }
    #[test]
    fn source_units_logicle_and_large_parent_population() {
        let transform = Transform::Logicle {
            t: 262144.0,
            w: 0.5,
            m: 4.5,
            a: 0.0,
        };
        let data: Vec<f32> = population(&[60, 190])
            .iter()
            .map(|v| transform.inverse((*v as f64).log10() / 5.0).unwrap() as f32)
            .collect();
        let p = propose_spectral_stain_with_bounds(
            &data,
            &transform,
            [transform.inverse(0.0).unwrap(), 262144.0],
            [transform.inverse(0.0).unwrap(), 262144.0],
            false,
            SpectralGateProfile::Generic,
            None,
        )
        .unwrap();
        assert_eq!(p.proposal.peak_count, 2);
        assert!(p.refinements[1].percentiles.unwrap()[2] > 3.0); // source decades, not normalized0..1
        let mut large = population(&[55, 190]);
        large.extend(std::iter::repeat_n(large[0], 150000));
        let p = propose(&large, false, SpectralGateProfile::Generic);
        assert_eq!(p.proposal.input_count, large.len());
        assert_eq!(
            p.proposal.histogram.counts.iter().sum::<f64>(),
            large.len() as f64
        );
    }
    #[test]
    fn shallow_valley_guard_uses_raw_refined_outer_widths() {
        let mut curve = vec![0.0; 256];
        curve[40] = 1000.0;
        curve[100] = 950.0;
        curve[160] = 1000.0;
        let fake = |left, top, right| RefinedPeak {
            indices: Peak { left, top, right },
            raw: [left as f32, top as f32, right as f32],
            refinement: refine_type_three(&[], [left as f64, right as f64]).unwrap(),
        };
        let mut peaks = vec![fake(10, 40, 100), fake(100, 160, 220)];
        assert!(shallow_pair(&peaks, &curve));
        curve[100] = 899.0;
        assert!(!shallow_pair(&peaks, &curve));
        curve[100] = 950.0;
        peaks[0].raw[0] = peaks[0].raw[1];
        assert!(!shallow_pair(&peaks, &curve));
    }
    #[test]
    fn shallow_two_peak_population_merges_without_filling_a_deep_valley() {
        let data_for = |valley: f64| {
            let anchors = [
                (5, 0.0),
                (70, 1000.0),
                (127, valley),
                (185, 1000.0),
                (249, 0.0),
            ];
            let mut values = Vec::new();
            for pair in anchors.windows(2) {
                let [(lo, a), (hi, b)] = [pair[0], pair[1]];
                for i in lo..hi {
                    let n = (a + (b - a) * (i - lo) as f64 / (hi - lo) as f64).round() as usize;
                    values.extend(std::iter::repeat_n(
                        10_f64.powf((i as f64 + 0.25) / 255.0 * 5.0) as f32,
                        n,
                    ));
                }
            }
            values
        };
        let shallow = propose(&data_for(970.0), false, SpectralGateProfile::Generic);
        assert!(shallow.valley_merged);
        assert_eq!(shallow.proposal.peak_count, 1);
        let deep = propose(&data_for(700.0), false, SpectralGateProfile::Generic);
        assert!(!deep.valley_merged);
        assert_eq!(deep.proposal.peak_count, 2);
        assert!(deep.proposal.negative.unwrap()[1] < deep.proposal.positive.unwrap()[0]);
    }
    #[test]
    fn profile_does_not_mask_invalid_axis_and_refuses_unknown_keys() {
        assert!(propose_spectral_stain_with_bounds(
            &[10.0; 30],
            &Transform::Log10,
            [1.0, f64::NAN],
            [1.0, 100.0],
            false,
            SpectralGateProfile::NovoCyteA10 { third_party: false },
            None
        )
        .is_err());
        assert!(serde_json::from_value::<SpectralGateProfile>(
            serde_json::json!({"kind":"generic","guess":true})
        )
        .is_err());
        let profile = SpectralGateProfile::NovoCyteA10 { third_party: true };
        assert_eq!(
            serde_json::to_value(profile).unwrap(),
            serde_json::json!({"kind":"novo_cyte_a10","third_party":true})
        );
    }
}
