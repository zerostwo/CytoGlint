//! Independent detector-column density and color levels for Spectrum heatmaps.
//! This returns indices for an application-owned palette, never vendor RGB assets.
use serde::{Deserialize, Serialize};

pub const SPECTRUM_BINS: usize = 128;
pub const SPECTRUM_COLORS: usize = 51;
const MAX_BINS: usize = 4096;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpectrumDensityStyle {
    #[default]
    Original,
    Smooth,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpectrumDensity {
    pub bounds: [f64; 2],
    pub bins: usize,
    pub style: SpectrumDensityStyle,
    /// Full-population counts before optional tail removal and smoothing.
    pub counts: Vec<u64>,
    pub densities: Vec<f64>,
    /// Per-column continuous palette positions, before renderer rounding.
    pub color_levels: Vec<f64>,
    /// Fifty-one palette entries: zero is empty/background, 1..=50 are colors.
    pub color_indices: Vec<u8>,
    pub input_count: usize,
    pub finite_count: usize,
    /// Accepted integer-bin indices, which may include a fractional bin outside bounds.
    pub in_range_count: usize,
    pub below_bound_included: usize,
    pub above_bound_included: usize,
    pub trimmed_count: u64,
    pub smoothing_span: usize,
}

/// Process one detector over an already-transformed, complete population.
/// The caller owns transform/post-gain conversion and detector/population selection.
/// Nonfinite events are skipped, counted in input_count but not finite_count.
/// Binning truncates toward zero: finite points in the fractional bin immediately
/// below/above the endpoint interval can contribute, matching the static contract.
pub fn spectrum_density(
    values: &[f64],
    bounds: [f64; 2],
    bins: usize,
    style: SpectrumDensityStyle,
) -> Result<SpectrumDensity, String> {
    let [low, high] = bounds;
    let span = high - low;
    if !bounds.iter().all(|v| v.is_finite()) || !span.is_finite() || span < 1e-7 {
        return Err(
            "Spectrum density bounds must be finite with an increasing span of at least 1e-7"
                .into(),
        );
    }
    if !(2..=MAX_BINS).contains(&bins) {
        return Err("Spectrum density requires between 2 and 4096 bins".into());
    }
    let mut result = SpectrumDensity {
        bounds,
        bins,
        style,
        counts: vec![0; bins],
        densities: Vec::new(),
        color_levels: Vec::new(),
        color_indices: Vec::new(),
        input_count: values.len(),
        finite_count: 0,
        in_range_count: 0,
        below_bound_included: 0,
        above_bound_included: 0,
        trimmed_count: 0,
        smoothing_span: 1,
    };
    for &value in values {
        if !value.is_finite() {
            continue;
        }
        result.finite_count += 1;
        let bin = ((value - low) / span * (bins - 1) as f64).trunc();
        if bin >= 0.0 && bin < bins as f64 {
            result.counts[bin as usize] += 1;
            result.in_range_count += 1;
            result.below_bound_included += usize::from(value < low);
            result.above_bound_included += usize::from(value > high);
        }
    }
    let original: Vec<f64> = result.counts.iter().map(|&n| n as f64).collect();
    match style {
        SpectrumDensityStyle::Original => {
            result.color_levels = original_levels(&original);
            result.densities = original;
        }
        SpectrumDensityStyle::Smooth => {
            let mut trimmed = original;
            result.trimmed_count = trim_tails(&mut trimmed);
            result.smoothing_span = moving_span(bins);
            result.densities = moving_average(&trimmed, result.smoothing_span);
            let peak = result.densities.iter().copied().fold(0.0, f64::max);
            result.color_levels = result
                .densities
                .iter()
                .map(|&v| {
                    if peak > 0.0 {
                        v / peak * (SPECTRUM_COLORS - 1) as f64
                    } else {
                        0.0
                    }
                })
                .collect();
        }
    }
    result.color_indices = result
        .color_levels
        .iter()
        .map(|&level| {
            level
                .round_ties_even()
                .clamp(0.0, (SPECTRUM_COLORS - 1) as f64) as u8
        })
        .collect();
    Ok(result)
}

// Cumulative mass is over sorted bin heights. Each input bin advances at most
// one of 50 thresholds; this is intentionally not a while-loop quantile sampler.
fn original_levels(counts: &[f64]) -> Vec<f64> {
    let mut sorted = counts.to_vec();
    sorted.sort_by(f64::total_cmp);
    let total: f64 = sorted.iter().sum();
    if total <= 0.0 {
        return vec![0.0; counts.len()];
    }
    let mut cumulative = 0.0;
    let mut threshold = 1;
    let mut last_selected = 0.0;
    let mut knots: Vec<(f64, f64)> = Vec::new();
    for height in sorted {
        cumulative += height;
        if height <= 1e-7 || cumulative < total * (threshold as f64 / 50.0) {
            continue;
        }
        if height != last_selected {
            // A lone occupied bin spans the full mass and receives the final
            // color; the zero anchor prevents a one-point minimum-color scale.
            if knots.is_empty() && cumulative == total {
                knots.push((0.0, (cumulative - height) / total));
                knots.push((height, cumulative / total));
                break;
            }
            knots.push((height, cumulative / total));
        }
        last_selected = height;
        threshold += 1;
        if threshold > 50 {
            break;
        }
    }
    if knots.is_empty() {
        return vec![0.0; counts.len()];
    }
    let low = knots[0].1;
    let high = knots[knots.len() - 1].1;
    for (_, mass) in &mut knots {
        *mass = if high == low {
            0.02
        } else {
            (*mass - low) / (high - low) * (1.0 - 0.02) + 0.02
        };
    }
    counts
        .iter()
        .map(|&value| {
            if value <= 0.0 {
                return 0.0;
            }
            if value <= knots[0].0 {
                return knots[0].1 * 50.0;
            }
            for pair in knots.windows(2) {
                let [(left, a), (right, b)] = [pair[0], pair[1]];
                if value < right {
                    return (a + (value - left) / (right - left) * (b - a)) * 50.0;
                }
            }
            knots[knots.len() - 1].1 * 50.0
        })
        .collect()
}

fn trim_tails(counts: &mut [f64]) -> u64 {
    let quota = (0.02 * counts.iter().sum::<f64>()).trunc();
    if quota <= 0.0 {
        return 0;
    }
    let peak_threshold = counts.iter().copied().fold(0.0, f64::max) * 0.1;
    let mut removed = 0.0;
    for reverse in [false, true] {
        let mut cumulative = 0.0;
        for offset in 0..counts.len() {
            let i = if reverse {
                counts.len() - 1 - offset
            } else {
                offset
            };
            cumulative += counts[i];
            if cumulative > quota || counts[i] >= peak_threshold {
                break;
            }
            removed += counts[i];
            counts[i] = 0.0;
        }
    }
    removed as u64
}

fn moving_span(bins: usize) -> usize {
    if bins < 3 {
        return 1;
    }
    let candidate = (0.03 * bins as f64) as usize;
    (candidate | 1).max(1)
}

fn moving_average(values: &[f64], span: usize) -> Vec<f64> {
    if span < 3 {
        return values.to_vec();
    }
    let radius = (span / 2) as isize;
    let n = values.len() as isize;
    let weight = 1.0 / span as f64;
    (0..n)
        .map(|center| {
            (-radius..=radius)
                .map(|offset| {
                    let index = center + offset;
                    let folded = if index < 0 {
                        -index - 1
                    } else if index >= n {
                        2 * n - index - 1
                    } else {
                        index
                    };
                    values[folded as usize] * weight
                })
                .sum()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn events(counts: &[(usize, usize)], bins: usize) -> Vec<f64> {
        let mut values = Vec::new();
        for &(bin, count) in counts {
            values.extend(std::iter::repeat_n(bin as f64, count));
        }
        assert!(counts.iter().all(|&(bin, _)| bin < bins));
        values
    }
    fn calculate(counts: &[(usize, usize)], style: SpectrumDensityStyle) -> SpectrumDensity {
        spectrum_density(&events(counts, 128), [0.0, 127.0], 128, style).unwrap()
    }

    #[test]
    fn endpoint_binning_truncates_both_fractional_outside_bins_and_skips_nonfinite() {
        let values = [
            -1.0,
            -0.999,
            -0.001,
            0.0,
            0.999,
            1.0,
            126.999,
            127.0,
            127.999,
            128.0,
            f64::NAN,
            f64::INFINITY,
            f64::NEG_INFINITY,
        ];
        let original: Vec<u64> = values.iter().map(|v| v.to_bits()).collect();
        let p =
            spectrum_density(&values, [0.0, 127.0], 128, SpectrumDensityStyle::Original).unwrap();
        assert_eq!(p.input_count, 13);
        assert_eq!(p.finite_count, 10);
        assert_eq!(p.in_range_count, 8);
        assert_eq!(p.below_bound_included, 2);
        assert_eq!(p.above_bound_included, 1);
        assert_eq!(p.counts[0], 4);
        assert_eq!(p.counts[1], 1);
        assert_eq!(p.counts[126], 1);
        assert_eq!(p.counts[127], 2);
        assert_eq!(p.counts.iter().sum::<u64>(), 8);
        assert_eq!(
            values.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            original
        );
    }

    #[test]
    fn original_colors_follow_mass_levels_not_peak_normalization() {
        let p = calculate(&[(10, 1), (20, 2), (30, 7)], SpectrumDensityStyle::Original);
        assert_eq!(
            (
                p.color_indices[10],
                p.color_indices[20],
                p.color_indices[30]
            ),
            (1, 12, 50)
        );
        assert!((p.color_levels[20] - (1.0 + 49.0 * (0.3 - 0.1) / 0.9)).abs() < 1e-12);
        assert_eq!(p.color_indices[11], 0);
        assert_eq!(p.densities[30], 7.0);
        assert_eq!(p.trimmed_count, 0);
        assert_eq!(p.smoothing_span, 1);
        let singleton = calculate(&[(64, 100)], SpectrumDensityStyle::Original);
        assert_eq!(singleton.color_indices[64], 50);
        let equal = calculate(&[(63, 100), (64, 100)], SpectrumDensityStyle::Original);
        assert_eq!((equal.color_indices[63], equal.color_indices[64]), (1, 1));
    }

    #[test]
    fn each_detector_normalizes_independently_and_preserves_order() {
        for style in [SpectrumDensityStyle::Original, SpectrumDensityStyle::Smooth] {
            let a = calculate(&[(20, 100), (30, 200), (40, 700)], style);
            let b = calculate(&[(20, 200), (30, 400), (40, 1400)], style);
            assert_eq!(a.color_indices, b.color_indices);
            for (x, y) in a.color_levels.iter().zip(&b.color_levels) {
                assert!((x - y).abs() < 1e-12);
            }
            assert_eq!(b.in_range_count, 2 * a.in_range_count);
        }
    }

    #[test]
    fn smooth_trims_exact_tail_quota_then_averages_without_changing_counts() {
        let p = calculate(
            &[(0, 1), (1, 1), (64, 100), (126, 1), (127, 1)],
            SpectrumDensityStyle::Smooth,
        );
        assert_eq!(p.trimmed_count, 4);
        assert_eq!(p.in_range_count, 104);
        assert_eq!(p.counts.iter().sum::<u64>(), 104);
        assert_eq!(p.smoothing_span, 3);
        assert_eq!(p.densities[0], 0.0);
        assert_eq!(p.densities[127], 0.0);
        for i in 63..=65 {
            assert!((p.densities[i] - 100.0 / 3.0).abs() < 1e-12);
            assert_eq!(p.color_indices[i], 50);
        }
        assert!((p.densities.iter().sum::<f64>() - 100.0).abs() < 1e-12);
    }

    #[test]
    fn ten_percent_peak_stops_tail_trim_and_small_population_has_no_trim() {
        let mut counts = vec![(0, 100)];
        counts.extend((1..=10).map(|i| (i, 1000)));
        let threshold = calculate(&counts, SpectrumDensityStyle::Smooth);
        assert_eq!(threshold.trimmed_count, 0);
        counts[0].1 = 99;
        assert_eq!(
            calculate(&counts, SpectrumDensityStyle::Smooth).trimmed_count,
            99
        );
        let small = calculate(&[(0, 1), (64, 47), (127, 1)], SpectrumDensityStyle::Smooth);
        assert_eq!(small.trimmed_count, 0); // floor(49*.02) ==0
    }

    #[test]
    fn moving_average_reflects_endpoints_instead_of_padding_with_zero() {
        let p = calculate(&[(0, 90)], SpectrumDensityStyle::Smooth);
        assert_eq!(p.densities[0], 60.0);
        assert_eq!(p.densities[1], 30.0);
        assert_eq!(p.color_indices[0], 50);
        assert_eq!(p.color_indices[1], 25);
        assert_eq!(p.densities.iter().sum::<f64>(), 90.0);
        let p = calculate(&[(127, 90)], SpectrumDensityStyle::Smooth);
        assert_eq!(p.densities[127], 60.0);
        assert_eq!(p.densities[126], 30.0);
    }

    #[test]
    fn supported_sizes_empty_data_and_invalid_bounds_are_explicit() {
        for bins in [2, 3, 128, 256, 4096] {
            let p = spectrum_density(&[], [0.0, 1.0], bins, SpectrumDensityStyle::Smooth).unwrap();
            assert_eq!(p.counts.len(), bins);
            assert!(p.color_indices.iter().all(|&v| v == 0));
            assert_eq!(p.finite_count, 0);
        }
        assert_eq!(moving_span(128), 3);
        assert_eq!(moving_span(256), 7);
        assert_eq!(moving_span(4096), 123);
        for bins in [0, 1, 4097, usize::MAX] {
            assert!(
                spectrum_density(&[], [0.0, 1.0], bins, SpectrumDensityStyle::Original).is_err()
            );
        }
        for bounds in [
            [0.0, 0.0],
            [1.0, 0.0],
            [0.0, 1e-8],
            [0.0, f64::INFINITY],
            [f64::NAN, 1.0],
            [-f64::MAX, f64::MAX],
        ] {
            assert!(spectrum_density(&[], bounds, 128, SpectrumDensityStyle::Original).is_err());
        }
    }

    #[test]
    fn full_population_has_no_render_preview_cap() {
        let mut values = vec![20.0; 150000];
        values.extend(std::iter::repeat_n(80.0, 80000));
        let p =
            spectrum_density(&values, [0.0, 127.0], 128, SpectrumDensityStyle::Original).unwrap();
        assert_eq!(p.input_count, 230000);
        assert_eq!(p.in_range_count, 230000);
        assert_eq!(p.counts[20], 150000);
        assert_eq!(p.counts[80], 80000);
    }

    #[test]
    fn renderer_color_indices_round_halfway_to_even() {
        let values = events(&[(0, 1), (1, 3), (2, 20)], 3);
        let p = spectrum_density(&values, [0.0, 2.0], 3, SpectrumDensityStyle::Smooth).unwrap();
        assert_eq!(p.smoothing_span, 1);
        assert_eq!(p.color_levels, vec![2.5, 7.5, 50.0]);
        assert_eq!(p.color_indices, vec![2, 8, 50]);
    }
}
