//! Independent ordinary-control histogram proposals; see AUTO-HISTOGRAM-IMPLEMENTATION.md.
use crate::numerics::Transform;
use serde::{Deserialize, Serialize};

pub(crate) const BINS: usize = 256;
pub(crate) const HEIGHT: f64 = 10.0;
const TIE: f64 = 1e-7;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProposalStatus {
    Proposed,
    Unchanged,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistogramPreview {
    pub x: Vec<f64>,
    pub counts: Vec<f64>,
    pub smoothed: Vec<f64>,
    pub negative: Option<[f64; 2]>,
    pub positive: Option<[f64; 2]>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StainProposal {
    pub status: ProposalStatus,
    pub reason: Option<String>,
    pub negative: Option<[f64; 2]>,
    pub positive: Option<[f64; 2]>,
    pub peak_count: usize,
    pub input_count: usize,
    pub in_range_count: usize,
    pub excluded_count: usize,
    pub negative_count: Option<usize>,
    pub positive_count: Option<usize>,
    pub transform: Transform,
    pub axis_bounds: [f64; 2],
    pub detection_bounds: [f64; 2],
    pub transformed_bounds: [f64; 2],
    pub histogram: HistogramPreview,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceAutoLogicle {
    pub transform: Transform,
    pub below_zero_tail: f64,
    pub below_zero_value: f64,
    pub axis_min: f64,
    pub source_range: f64,
    pub source_m: f64,
    pub source_w: f64,
    pub source_p: f64,
    pub warnings: Vec<String>,
}

/// Source-derived automatic below-zero selection, represented by the existing
/// normalized Logicle kernel. Post gain is one; callers supply raw control data.
pub fn source_auto_logicle(values: &[f32], range: f64) -> Result<SourceAutoLogicle, String> {
    if !range.is_finite() || range <= 1.0 || range > f32::MAX as f64 {
        return Err(
            "automatic Logicle range must be finite, greater than one and within float32".into(),
        );
    }
    if values.iter().any(|x| !x.is_finite()) {
        return Err("automatic Logicle input contains nonfinite events".into());
    }
    let mut negatives: Vec<f32> = values.iter().copied().filter(|x| *x < 0.0).collect();
    negatives.sort_by(f32::total_cmp);
    let index =
        ((0.05 * negatives.len() as f64) as usize).max((0.0002 * values.len() as f64) as usize);
    let tail = negatives.get(index).copied().unwrap_or(0.0) as f64;
    let source_m = range.log10();
    let mut below = tail * 2.0;
    let mut source_w = width_from_below(below, source_m, range);
    if below.abs() > 1.0 && 2.0 * source_w / source_m - 1.0 / 3.0 >= 0.01 {
        let magnitude = below.abs();
        let (mut lower, mut upper) = (source_w, source_m);
        for _ in 0..100 {
            source_w = (lower + upper) / 2.0;
            let (transform, _) = map_source_logicle(range, source_m, source_w)?;
            let Transform::Logicle {
                m: normalized_m, ..
            } = transform
            else {
                unreachable!()
            };
            let prepared = transform.prepare()?;
            let negative_y = normalized_m * prepared.forward(-magnitude)?;
            let positive_y = normalized_m * prepared.forward(magnitude)?;
            let fraction = (positive_y - negative_y) / (source_m - negative_y);
            if (fraction - 1.0 / 3.0).abs() < 0.01 {
                break;
            }
            if fraction > 1.0 / 3.0 {
                lower = source_w;
            } else {
                upper = source_w;
            }
        }
        source_w = source_w.min(source_m / 2.0);
        below = -10.0_f64.powf(2.0 * source_w) / std::f64::consts::E;
    }
    below = round_below(below).min(0.0);
    source_w = width_from_below(below, source_m, range);
    let (transform, source_p) = map_source_logicle(range, source_m, source_w)?;
    Ok(SourceAutoLogicle {
        transform,
        below_zero_tail: tail,
        below_zero_value: below,
        axis_min: round_below(tail * 2.0),
        source_range: range,
        source_m,
        source_w,
        source_p,
        warnings: Vec::new(),
    })
}

fn width_from_below(below: f64, m: f64, range: f64) -> f64 {
    if below.abs() <= 1.0 {
        0.0
    } else {
        (m - (range / (below * std::f64::consts::E).abs()).log10()) / 2.0
    }
}

/// Explicit source below-zero parameter, used by spectral detection and ordinary
/// axis editing. The caller decides whether to install it as a display transform.
pub fn source_logicle_from_below(range: f64, below: f64) -> Result<Transform, String> {
    if !range.is_finite()
        || range <= 1.
        || range > f32::MAX as f64
        || !below.is_finite()
        || below > 0.
    {
        return Err("Invalid explicit control Logicle range or below-zero value".into());
    }
    let m = range.log10();
    map_source_logicle(range, m, width_from_below(below, m, range)).map(|x| x.0)
}

/// Display minimum only: no range-dependent transform fitting or width readjustment.
pub(crate) fn source_negative_axis_min(values: &[f32]) -> f64 {
    let mut negatives: Vec<_> = values.iter().copied().filter(|v| *v < 0.).collect();
    negatives.sort_by(f32::total_cmp);
    let index =
        ((0.05 * negatives.len() as f64) as usize).max((0.0002 * values.len() as f64) as usize);
    let tail = negatives.get(index).copied().unwrap_or(0.) as f64;
    round_below(tail * 2.)
}

fn round_below(value: f64) -> f64 {
    if value == 0.0 {
        return 0.0;
    }
    let percent = if value > -100.0 { 0.1 } else { 0.01 };
    let step = 10.0_f64.powf((value * percent).abs().log10().round_ties_even());
    if step < 10.0 {
        value.round_ties_even()
    } else {
        ((value / step).round_ties_even() * step).round_ties_even()
    }
}

// Solve W=2P log10(P)/(P+1). The mapped kernel has d/b=1/P.
fn source_p(width: f64) -> f64 {
    if width == 0.0 {
        return 1.0;
    }
    let (mut lower, mut upper) = (1.0, 1024.0);
    let relation = |p: f64| 2.0 * p * p.log10() / (p + 1.0);
    while relation(upper) < width {
        upper *= 2.0;
    }
    for _ in 0..100 {
        let middle = (lower + upper) / 2.0;
        if relation(middle) < width {
            lower = middle;
        } else {
            upper = middle;
        }
    }
    (lower + upper) / 2.0
}

fn source_inverse(range: f64, m: f64, w: f64, p: f64, y: f64) -> f64 {
    let distance = (y - w).abs() * std::f64::consts::LN_10;
    let magnitude =
        range * 10.0_f64.powf(w - m) * (distance.exp_m1() - p * p * (-distance / p).exp_m1());
    magnitude.copysign(y - w)
}

fn map_source_logicle(range: f64, m: f64, w: f64) -> Result<(Transform, f64), String> {
    let p = source_p(w);
    // Width readjustment explores W>M/2, and rounding can marginally cross that
    // boundary. A larger normalization span represents the same raw function.
    let normalized_m = m.max(2.0 * w);
    let transform = Transform::Logicle {
        t: source_inverse(range, m, w, p, normalized_m),
        w,
        m: normalized_m,
        a: 0.0,
    };
    transform.validate()?;
    Ok((transform, p))
}

/// `values` is the full parent population; no subsampling or mutation occurs.
/// Axis bounds are explicit caller inputs, not inferred instrument autoscale.
/// Session callers enforce the separate >10 total sample-events requirement.
pub fn propose_stain(
    values: &[f32],
    transform: &Transform,
    axis_min: f64,
    axis_max: f64,
    shared_negative: bool,
) -> Result<StainProposal, String> {
    propose_stain_with_bounds(
        values,
        transform,
        [axis_min, axis_max],
        [axis_min, axis_max],
        shared_negative,
    )
}

/// Detection uses temporary autoscale bounds; one-peak fallback uses the
/// displayed raw axis bounds. Both are retained in the proposal provenance.
pub fn propose_stain_with_bounds(
    values: &[f32],
    transform: &Transform,
    detection_bounds: [f64; 2],
    display_axis_bounds: [f64; 2],
    shared_negative: bool,
) -> Result<StainProposal, String> {
    if !matches!(transform, Transform::Log10 | Transform::Logicle { .. }) {
        return Err("ordinary stain proposals require explicit Log10 or Logicle parameters".into());
    }
    if [detection_bounds, display_axis_bounds]
        .iter()
        .any(|r| !r.iter().all(|x| x.is_finite()) || r[0] >= r[1])
    {
        return Err("stain proposal axis bounds must be finite and increasing".into());
    }
    if values.iter().any(|x| !x.is_finite()) {
        return Err("stain proposal input contains nonfinite events".into());
    }
    let prepared = transform.prepare()?;
    let [axis_min, axis_max] = display_axis_bounds;
    let [detection_min, detection_max] = detection_bounds;
    let logarithmic = matches!(transform, Transform::Log10);
    let low = prepared.forward(if logarithmic {
        detection_min.max(1.0)
    } else {
        detection_min
    })?;
    let high = prepared.forward(if logarithmic {
        detection_max.max(1.0)
    } else {
        detection_max
    })?;
    let mut report = StainProposal {
        status: ProposalStatus::Unchanged,
        reason: None,
        negative: None,
        positive: None,
        peak_count: 0,
        input_count: values.len(),
        in_range_count: 0,
        excluded_count: values.len(),
        negative_count: None,
        positive_count: None,
        transform: transform.clone(),
        axis_bounds: [axis_min, axis_max],
        detection_bounds,
        transformed_bounds: [low, high],
        histogram: HistogramPreview {
            x: (0..BINS)
                .map(|i| low + (high - low) * i as f64 / (BINS - 1) as f64)
                .collect(),
            counts: vec![0.0; BINS],
            smoothed: vec![0.0; BINS],
            negative: None,
            positive: None,
        },
        warnings: Vec::new(),
    };
    if high - low < TIE {
        report.reason = Some("degenerate_transformed_bounds".into());
        return Ok(report);
    }
    if values.is_empty() {
        report.reason = Some("empty_parent_population".into());
        return Ok(report);
    }
    let mut counts = [0.0; BINS];
    let mut nonpositive = 0;
    for &value in values {
        if logarithmic && value <= 0.0 {
            nonpositive += 1;
            continue;
        }
        // The inspected pipeline transforms into List<float>; quantize before
        // comparing against its double-precision transformed axis bounds.
        let normalized = prepared.forward(value as f64)?;
        let (span, offset) = match transform {
            Transform::Logicle { m, a, .. } => (m + a, *a),
            _ => (1.0, 0.0),
        };
        let position = (normalized * span - offset) as f32;
        if !position.is_finite() {
            return Err("transformed stain event exceeds float32 range".into());
        }
        let position = (position as f64 + offset) / span;
        if position >= low && position <= high {
            let bin =
                (((position - low) / (high - low) * (BINS - 1) as f64) as usize).min(BINS - 1);
            counts[bin] += 1.0;
            report.in_range_count += 1;
        }
    }
    report.excluded_count = values.len() - report.in_range_count;
    if nonpositive > 0 {
        report
            .warnings
            .push(format!("log10 excluded {nonpositive} nonpositive events"));
    }
    if report.excluded_count > nonpositive {
        report.warnings.push(format!(
            "{} events are outside the histogram bounds",
            report.excluded_count - nonpositive
        ));
    }
    let smoothed = smooth_counts(&counts);
    report.histogram.counts = counts.to_vec();
    report.histogram.smoothed = smoothed.to_vec();
    let peaks = find_two(&smoothed);
    report.peak_count = peaks.len();
    if peaks.is_empty() || peaks.len() > 2 {
        report.reason = Some(
            if peaks.is_empty() {
                "no_accepted_peaks"
            } else {
                "too_many_peaks"
            }
            .into(),
        );
        return Ok(report);
    }
    let raw = |index: usize| -> Result<f32, String> {
        let value = prepared.inverse(low + (high - low) * index as f64 / (BINS - 1) as f64)? as f32;
        if value.is_finite() {
            Ok(value)
        } else {
            Err("stain gate endpoint exceeds float32 range".into())
        }
    };
    // PointF endpoints -> RectangleF width -> RectangleF.Right. Preserve each
    // established f32 stage, including the possible last-bit cancellation.
    let bounds = |peak: Peak| -> Result<[f32; 2], String> {
        let left = raw(peak.left)?;
        let right = raw(peak.right)?;
        Ok([left, left + (right - left)])
    };
    let first = bounds(peaks[0])?;
    let (negative, positive) = if peaks.len() == 2 {
        let second = bounds(peaks[1])?;
        let split = (first[1] + second[0]) / 2.0_f32;
        ([first[0], split], [split, second[1]])
    } else if shared_negative {
        report.warnings.push(
            "single peak interpreted as positive because a shared negative is assigned".into(),
        );
        (
            [((axis_min + first[0] as f64) as f32) / 2.0_f32, first[0]],
            first,
        )
    } else {
        report.warnings.push(
            "single peak interpreted as negative; the proposed positive range may be empty".into(),
        );
        (
            first,
            [first[1], ((first[1] as f64 + axis_max) as f32) / 2.0_f32],
        )
    };
    let negative = negative.map(f64::from);
    let positive = positive.map(f64::from);
    if [negative, positive]
        .iter()
        .any(|r| !r.iter().all(|v| v.is_finite()) || r[0] >= r[1])
    {
        report.reason = Some("degenerate_proposed_ranges".into());
        return Ok(report);
    }
    let count = |range: [f64; 2]| {
        values
            .iter()
            .filter(|&&v| (v as f64) >= range[0] && (v as f64) <= range[1])
            .count()
    };
    report.negative_count = Some(count(negative));
    report.positive_count = Some(count(positive));
    report.negative = Some(negative);
    report.positive = Some(positive);
    let preview_range = |range: [f64; 2]| -> Option<[f64; 2]> {
        Some([
            prepared.forward(range[0]).ok()?,
            prepared.forward(range[1]).ok()?,
        ])
    };
    report.histogram.negative = preview_range(negative);
    report.histogram.positive = preview_range(positive);
    if report.histogram.negative.is_none() || report.histogram.positive.is_none() {
        report
            .warnings
            .push("a raw gate endpoint cannot be shown on the histogram transform".into());
    }
    report.status = ProposalStatus::Proposed;
    if report.negative_count == Some(0) || report.positive_count == Some(0) {
        report
            .warnings
            .push("a proposed range contains no parent-population events".into());
    }
    Ok(report)
}

// Fixed, equally spaced 256-bin coordinates allow centered regression in bin
// units. This is invariant to the affine transformed-axis scale. The seven
// nearest bins use tricube least-squares weights (no robust iterations).
pub(crate) fn smooth_counts(counts: &[f64; BINS]) -> [f64; BINS] {
    let mut output = *counts;
    for (center, result) in output.iter_mut().enumerate() {
        let start = center.saturating_sub(3).min(BINS - 7);
        let radius = (center.abs_diff(start).max(center.abs_diff(start + 6))) as f64;
        let (mut weight, mut x, mut xx, mut y, mut xy) = (0.0, 0.0, 0.0, 0.0, 0.0);
        for (index, &value) in counts.iter().enumerate().skip(start).take(7) {
            let delta = index as f64 - center as f64;
            let w = (1.0 - (delta.abs() / radius).powi(3)).powi(3);
            weight += w;
            x += w * delta;
            xx += w * delta * delta;
            y += w * value;
            xy += w * delta * value;
        }
        let determinant = weight * xx - x * x;
        if determinant > f64::EPSILON {
            *result = (y * xx - x * xy) / determinant;
        }
    }
    output
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Peak {
    pub(crate) left: usize,
    pub(crate) top: usize,
    pub(crate) right: usize,
}

#[derive(Clone, Copy)]
struct Point {
    index: usize,
    height: f64,
}

#[derive(PartialEq)]
enum Phase {
    Initial,
    Rising,
    Falling,
}

// Hysteretic peak/valley traversal. Candidate construction and boundary
// filtering are separate; equal maxima retain the first encountered maximum.
pub(crate) fn scan_peaks(curve: &[f64], prominence: f64) -> Vec<Peak> {
    if curve.len() < 2 {
        return Vec::new();
    }
    let first = Point {
        index: 0,
        height: curve[0],
    };
    let mut initial_floor = first;
    let mut left = first;
    let mut maximum = Point {
        index: 0,
        height: curve.iter().copied().fold(f64::INFINITY, f64::min) - 1.0,
    };
    let mut valley = Point {
        index: 0,
        height: curve.iter().copied().fold(f64::NEG_INFINITY, f64::max) + 1.0,
    };
    let mut phase = Phase::Initial;
    let mut candidates: Vec<Peak> = Vec::new();
    let mut pending_left = 0;
    for (index, &height) in curve.iter().enumerate() {
        let here = Point { index, height };
        if phase == Phase::Initial {
            if height <= initial_floor.height || (height - initial_floor.height).abs() < TIE {
                initial_floor = here;
            }
            if height > maximum.height {
                left = initial_floor;
                valley = here;
            }
        }
        if height < valley.height && (height - left.height).abs() > TIE {
            valley = here;
        }
        if height > maximum.height {
            maximum = here;
            if phase == Phase::Rising {
                valley = here;
            }
        }
        match phase {
            Phase::Initial | Phase::Rising if height < maximum.height - prominence => {
                if phase == Phase::Initial {
                    pending_left = if left.height > maximum.height - prominence {
                        0
                    } else {
                        left.index
                    };
                }
                candidates.push(Peak {
                    left: pending_left,
                    top: maximum.index,
                    right: index,
                });
                valley = here;
                left = here;
                phase = Phase::Falling;
            }
            Phase::Falling => {
                if height <= left.height || (height - left.height).abs() < TIE {
                    left = here;
                }
                if height > valley.height + prominence {
                    if let Some(previous) = candidates.last_mut() {
                        previous.right = valley.index;
                    }
                    pending_left = left.index;
                    maximum = here;
                    valley = here;
                    phase = Phase::Rising;
                }
            }
            _ => {}
        }
    }
    if phase == Phase::Falling {
        if let Some(previous) = candidates.last_mut() {
            previous.right = valley.index;
        }
    } else if maximum.height > valley.height + prominence
        || maximum.height > left.height + prominence
    {
        candidates.push(Peak {
            left: if phase == Phase::Initial {
                left.index
            } else {
                pending_left
            },
            top: maximum.index,
            right: valley.index,
        });
    }
    let count = candidates.len();
    candidates
        .into_iter()
        .enumerate()
        .filter_map(|(i, peak)| {
            (curve[peak.top] > HEIGHT
                && !(i == 0 && peak.top == 0)
                && !(i + 1 == count && peak.top + 1 == curve.len()))
            .then_some(peak)
        })
        .collect()
}

fn find_two(smoothed: &[f64; BINS]) -> Vec<Peak> {
    let reversed: Vec<_> = smoothed.iter().rev().copied().collect();
    let maximum = reversed.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let detect = |coefficient: f64| {
        scan_peaks(&reversed, (coefficient * maximum).max(HEIGHT))
            .into_iter()
            .rev()
            .map(|p| Peak {
                left: BINS - 1 - p.right,
                top: BINS - 1 - p.top,
                right: BINS - 1 - p.left,
            })
            .collect::<Vec<_>>()
    };
    let initial = detect(0.02);
    if initial.len() == 2 {
        return initial;
    }
    let mut current = initial.clone();
    let (mut lower, mut upper, mut coefficient) = (0.0, 1.0, 0.02);
    for _ in 0..20 {
        if current.len() == 2 {
            return current;
        }
        if current.len() > 2 {
            lower = coefficient;
        } else {
            upper = coefficient;
        }
        coefficient = (lower + upper) / 2.0;
        current = detect(coefficient);
    }
    initial
}

#[cfg(test)]
mod tests {
    use super::*;

    fn population(centers: &[usize]) -> Vec<f32> {
        let mut data = Vec::new();
        for &center in centers {
            for offset in -8_i32..=8 {
                let bin = (center as i32 + offset) as f64 + 0.25;
                let value = 10_f64.powf(bin / 255.0 * 5.0) as f32;
                data.extend(std::iter::repeat_n(
                    value,
                    ((9 - offset.abs()) * 20) as usize,
                ));
            }
        }
        data
    }
    fn propose(data: &[f32], shared: bool) -> StainProposal {
        propose_stain(data, &Transform::Log10, 1.0, 100000.0, shared).unwrap()
    }
    #[test]
    fn bimodal_ranges_and_input_immutability() {
        let data = population(&[55, 190]);
        let before = data.clone();
        let p = propose(&data, false);
        assert_eq!(p.status, ProposalStatus::Proposed);
        assert_eq!(p.peak_count, 2);
        assert_eq!(p.in_range_count, data.len());
        assert_eq!(p.negative.unwrap()[1], p.positive.unwrap()[0]);
        assert_eq!(p.histogram.x.len(), BINS);
        assert_eq!(p.histogram.counts.iter().sum::<f64>(), data.len() as f64);
        assert_eq!(
            p.histogram.negative.unwrap()[1],
            p.histogram.positive.unwrap()[0]
        );
        assert!(p.histogram.smoothed.iter().all(|x| x.is_finite()));
        assert!(p.negative_count.unwrap() > 1000 && p.positive_count.unwrap() > 1000);
        assert_eq!(data, before);
    }
    #[test]
    fn single_peak_interpretation_tracks_shared_negative() {
        let data = population(&[128]);
        let without = propose(&data, false);
        let with = propose(&data, true);
        assert_eq!(without.peak_count, 1);
        assert_eq!(with.peak_count, 1);
        assert_eq!(without.negative, with.positive);
        assert_eq!(without.positive_count, Some(0));
        assert_eq!(with.negative_count, Some(0));
    }
    #[test]
    fn no_peak_is_unchanged_not_initializer_success() {
        let p = propose(&[], false);
        assert_eq!(p.reason.as_deref(), Some("empty_parent_population"));
        let p = propose(&vec![1.0; 100], false);
        assert_eq!(p.status, ProposalStatus::Unchanged);
        assert_eq!(p.reason.as_deref(), Some("no_accepted_peaks"));
        assert!(p.negative.is_none() && p.positive.is_none());
    }
    #[test]
    fn strict_prominence_height_edges_and_plateau() {
        assert!(scan_peaks(&[0.0, 10.0, 0.0], 10.0).is_empty());
        assert!(scan_peaks(&[50.0, 20.0, 0.0], 10.0).is_empty());
        assert!(scan_peaks(&[0.0, 20.0, 50.0], 10.0).is_empty());
        let p = scan_peaks(&[0.0, 0.0, 30.0, 30.0, 0.0, 0.0], 10.0);
        assert_eq!(
            p,
            vec![Peak {
                left: 1,
                top: 2,
                right: 4
            }]
        );
        assert!(scan_peaks(&[15.0; 30], 10.0).is_empty());
    }
    #[test]
    fn prominence_search_removes_weak_third_peak_and_preserves_initial_on_failure() {
        let mut curve = [0.0; BINS];
        curve[40] = 100.0;
        curve[120] = 30.0;
        curve[200] = 100.0;
        assert_eq!(
            find_two(&curve).iter().map(|p| p.top).collect::<Vec<_>>(),
            vec![40, 200]
        );
        curve[120] = 100.0;
        assert_eq!(find_two(&curve).len(), 3);
        let report = propose(&population(&[40, 120, 200]), false);
        assert_eq!(report.status, ProposalStatus::Unchanged);
        assert_eq!(report.reason.as_deref(), Some("too_many_peaks"));
        assert!(report.negative.is_none());
    }
    #[test]
    fn interior_constant_is_a_single_peak_but_degenerate_axis_is_not_success() {
        let report = propose(&vec![300.0; 200], true);
        assert_eq!(report.peak_count, 1);
        assert_eq!(report.status, ProposalStatus::Proposed);
        assert_eq!(report.positive_count, Some(200));
        let report = propose_stain(&[0.5; 100], &Transform::Log10, 0.1, 0.9, false).unwrap();
        assert_eq!(report.status, ProposalStatus::Unchanged);
        assert_eq!(
            report.reason.as_deref(),
            Some("degenerate_transformed_bounds")
        );
    }
    #[test]
    fn validation_log_exclusions_and_explicit_logicle() {
        assert!(propose_stain(&[f32::NAN], &Transform::Log10, 1.0, 100.0, false).is_err());
        assert!(propose_stain(&[1.0], &Transform::Linear, 1.0, 100.0, false).is_err());
        assert!(propose_stain(&[1.0], &Transform::Log10, 1.0, 1.0, false).is_err());
        let mut data = population(&[55, 190]);
        data.extend([-1.0, 0.0, 1e6]);
        assert_eq!(propose(&data, false).excluded_count, 3);
        let transform = Transform::Logicle {
            t: 262144.0,
            w: 0.5,
            m: 4.5,
            a: 0.0,
        };
        let data: Vec<f32> = population(&[60, 180])
            .iter()
            .map(|x| transform.inverse((*x as f64).log10() / 5.0).unwrap() as f32)
            .collect();
        let p = propose_stain(
            &data,
            &transform,
            transform.inverse(0.0).unwrap(),
            262144.0,
            false,
        )
        .unwrap();
        assert_eq!(p.transform, transform);
        assert_eq!(p.peak_count, 2);
    }
    #[test]
    fn every_event_is_used_without_preview_cap() {
        let mut data = population(&[60]);
        data.resize(150000, data[0]);
        data.extend(population(&[185]));
        let p = propose(&data, false);
        assert_eq!(p.input_count, data.len());
        assert_eq!(p.in_range_count, data.len());
        assert_eq!(p.excluded_count, 0);
    }

    #[test]
    fn detection_bounds_and_display_fallback_are_independent() {
        let data = population(&[128]);
        let baseline = propose(&data, true);
        let shared = propose_stain_with_bounds(
            &data,
            &Transform::Log10,
            [1.0, 100000.0],
            [0.125, 200000.0],
            true,
        )
        .unwrap();
        let separate = propose_stain_with_bounds(
            &data,
            &Transform::Log10,
            [1.0, 100000.0],
            [0.125, 200000.0],
            false,
        )
        .unwrap();
        assert_eq!(shared.histogram.counts, baseline.histogram.counts);
        assert_eq!(shared.positive, baseline.positive);
        let left = shared.positive.unwrap()[0];
        assert_eq!(
            shared.negative.unwrap()[0],
            ((0.125 + left) as f32 / 2.0) as f64
        );
        let right = separate.negative.unwrap()[1];
        assert_eq!(
            separate.positive.unwrap()[1],
            ((right + 200000.0) as f32 / 2.0) as f64
        );
        assert_eq!(shared.detection_bounds, [1.0, 100000.0]);
        assert_eq!(shared.axis_bounds, [0.125, 200000.0]);
        assert_ne!(shared.negative, baseline.negative);
    }

    #[test]
    fn float32_event_quantization_controls_histogram_bins_and_gate_storage() {
        let exact = 3.0_f64.log10();
        let quantized = exact as f32 as f64;
        assert!(quantized > exact);
        let low = (exact + quantized) / 2.0 - 40.0 / 255.0;
        let report = propose_stain(
            &[3.0; 20],
            &Transform::Log10,
            10.0_f64.powf(low),
            10.0_f64.powf(low + 1.0),
            false,
        )
        .unwrap();
        assert_eq!(report.histogram.counts[40], 20.0);
        assert_eq!(report.histogram.counts[39], 0.0);
        let report = propose(&population(&[55, 190]), false);
        for value in report
            .negative
            .unwrap()
            .into_iter()
            .chain(report.positive.unwrap())
        {
            assert_eq!(value, value as f32 as f64);
        }
    }

    #[test]
    fn source_logicle_mapping_matches_inverse_forward_and_derivative() {
        let range = 262144.0_f64;
        let m = range.log10();
        for w in [0.0, 0.5, 1.0] {
            let (transform, p) = map_source_logicle(range, m, w).unwrap();
            assert!((2.0 * p * p.log10() / (p + 1.0) - w).abs() < 1e-13);
            let coefficient = range * 10.0_f64.powf(-(m - w));
            for y in [w - 1.2, w - 0.2, w, w + 0.2, m, m + 0.5] {
                // Direct analytic expression is independent of the kernel's
                // exponent coefficients and the mapping's expm1 evaluation.
                let u = (y - w).abs();
                let expected = (coefficient
                    * (10.0_f64.powf(u) - p * p * 10.0_f64.powf(-u / p) + p * p - 1.0))
                    .copysign(y - w);
                let actual = transform.inverse(y / m).unwrap();
                assert!(
                    (actual - expected).abs() <= 2e-10 * expected.abs().max(1.0),
                    "w={w} y={y} actual={actual} expected={expected}"
                );
                assert!((transform.forward(expected).unwrap() * m - y).abs() < 1e-10);
                let h = 1e-6;
                let finite_difference = (transform.inverse((y + h) / m).unwrap()
                    - transform.inverse((y - h) / m).unwrap())
                    / (2.0 * h);
                let derivative = std::f64::consts::LN_10
                    * coefficient
                    * (10.0_f64.powf(u) + p * 10.0_f64.powf(-u / p));
                assert!((finite_difference - derivative).abs() < derivative * 2e-8);
            }
        }
    }

    #[test]
    fn source_logicle_tail_rounding_and_width_readjustment() {
        let positive = source_auto_logicle(&[10.0; 100], 262144.0).unwrap();
        assert_eq!(positive.below_zero_value, 0.0);
        let Transform::Logicle { t, w, m, a } = positive.transform else {
            panic!()
        };
        assert_eq!((w, a), (0.0, 0.0));
        assert_eq!(m, 262144.0_f64.log10());
        assert!((t - (262144.0 - 1.0 / 262144.0)).abs() < 1e-8);
        let mut values = vec![10.0; 990];
        values.extend((-10..0).map(|x| x as f32));
        let small = source_auto_logicle(&values, 262144.0).unwrap();
        assert_eq!(small.below_zero_tail, -10.0);
        assert_eq!(small.below_zero_value, -20.0);
        assert_eq!(small.axis_min, -20.0);
        let large = source_auto_logicle(&[-10000.0; 1000], 262144.0).unwrap();
        assert_eq!(large.axis_min, -20000.0);
        assert_ne!(large.below_zero_value, large.axis_min);
        assert!(large.source_w <= large.source_m / 2.0 + 0.01);
        let mut sparse = vec![1.0; 100000];
        sparse[0] = -100.0;
        assert_eq!(
            source_auto_logicle(&sparse, 262144.0)
                .unwrap()
                .below_zero_tail,
            0.0
        );
        assert_eq!(round_below(-12.5), -12.0);
        assert_eq!(round_below(-13.5), -14.0);
        assert!(source_auto_logicle(&[f32::INFINITY], 262144.0).is_err());
    }

    #[test]
    fn source_width_above_half_range_keeps_raw_curve_with_larger_normalization() {
        let range = 262144.0_f64;
        let source_m = range.log10();
        let width = source_m * 0.6;
        let (transform, p) = map_source_logicle(range, source_m, width).unwrap();
        let Transform::Logicle { m, .. } = transform else {
            panic!()
        };
        assert_eq!(m, 2.0 * width);
        let coefficient = range * 10.0_f64.powf(width - source_m);
        for y in [width - 1.0, width, source_m, m + 1.0] {
            let u = (y - width).abs();
            let expected = (coefficient
                * (10.0_f64.powf(u) - p * p * 10.0_f64.powf(-u / p) + p * p - 1.0))
                .copysign(y - width);
            let actual = transform.inverse(y / m).unwrap();
            assert!((actual - expected).abs() < 2e-9 * expected.abs().max(1.0));
            assert!((transform.forward(expected).unwrap() * m - y).abs() < 1e-9);
        }
    }
}
