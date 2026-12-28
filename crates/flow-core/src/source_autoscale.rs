//! Independent reconstruction of the retained histogram/staircase autoscale
//! contract (post-gain one). This is not a sorted percentile estimator or a
//! vendor runtime comparison. The 1024 histogram positions and their adjacent
//! cumulative-count boundaries are observable parts of the calculation.
//!
//! Returned limits are raw proposal values. They can be equal or nonpositive
//! even in logarithmic mode; axis setters must apply their own domain/minimum
//! span rules. No Logicle negative-tail correction is added here.

const BINS: usize = 1024;
const CUT: f64 = 0.005;
const MAX_TAIL_COUNT: f64 = 100.0;
const MAX_RANGE: f64 = 16_777_216.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ParameterKind {
    Fluorescence,
    Scatter,
    /// Parameters outside the source fluorescence/scatter autoscale path use
    /// their observed extrema, without trimming or staircase confinement.
    Other,
}

/// Source fluorescence staircase proposal with 0.5% head/tail removal and at
/// most 100 tail events. Empty/nonfinite input and invalid acquisition ranges
/// are explicit errors. Linear all-zero input has no autoscale proposal; log
/// all-zero input follows the source threshold-one histogram path instead.
pub fn fluorescence_range(
    values: &[f32],
    acquisition_range: f64,
    logarithmic: bool,
) -> Result<[f64; 2], String> {
    parameter_range(
        values,
        acquisition_range,
        logarithmic,
        ParameterKind::Fluorescence,
    )
}

pub fn parameter_range(
    values: &[f32],
    acquisition_range: f64,
    logarithmic: bool,
    kind: ParameterKind,
) -> Result<[f64; 2], String> {
    if values.is_empty() {
        return Err("Autoscale requires a nonempty population".into());
    }
    if values.iter().any(|v| !v.is_finite()) {
        return Err("Autoscale input contains nonfinite events".into());
    }
    if !acquisition_range.is_finite() || acquisition_range <= 0.0 {
        return Err("Autoscale acquisition range must be finite and positive".into());
    }
    let extrema = values
        .iter()
        .fold([f64::INFINITY, f64::NEG_INFINITY], |r, v| {
            [r[0].min(*v as f64), r[1].max(*v as f64)]
        });
    if kind == ParameterKind::Other {
        return Ok(extrema);
    }
    let [head, tail] = histogram_limits(values, extrema, logarithmic);
    if head == 0.0 && tail == 0.0 {
        return Err("Autoscale population has no nonzero head/tail extent".into());
    }
    let limits = staircase(head, tail, acquisition_range, logarithmic, kind);
    if limits.iter().all(|v| v.is_finite()) {
        Ok(limits)
    } else {
        Err("Autoscale staircase produced nonfinite limits".into())
    }
}

fn histogram_limits(values: &[f32], extrema: [f64; 2], logarithmic: bool) -> [f64; 2] {
    let mut head_count = values.len() as f64 * CUT;
    let tail_count = head_count.min(MAX_TAIL_COUNT);
    let mut below_threshold_head = None;
    if logarithmic && extrema[0] < 1.0 {
        let mut below: Vec<_> = values.iter().copied().filter(|v| *v < 1.0).collect();
        below.sort_by(f32::total_cmp);
        if head_count < below.len() as f64 {
            below_threshold_head = Some(below[head_count as usize] as f64);
        } else {
            head_count -= below.len() as f64;
        }
    }
    let domain = if logarithmic {
        [extrema[0].max(1.0).log10(), extrema[1].max(1.0).log10()]
    } else {
        extrema
    };
    let mut counts = [0_usize; BINS];
    let span = domain[1] - domain[0];
    if span > 0.0 {
        for value in values {
            let raw = *value as f64;
            if logarithmic && raw <= 0.0 {
                continue;
            }
            let coordinate = if logarithmic { raw.log10() } else { raw };
            let position = ((coordinate - domain[0]) * (BINS - 1) as f64 / span).trunc();
            // Truncation permits (-1,0) to land in bin zero. Integer positions
            // outside the histogram are discarded; undefined/platform-specific
            // unchecked floating-to-uint overflow is deliberately not emulated.
            if position >= 0.0 && position < BINS as f64 {
                counts[position as usize] += 1;
            }
        }
    }
    let position_value = |position: usize| {
        let coordinate = span / (BINS - 1) as f64 * position as f64 + domain[0];
        if logarithmic {
            10.0_f64.powf(coordinate)
        } else {
            coordinate
        }
    };
    [
        below_threshold_head
            .unwrap_or_else(|| position_value(cumulative_position(&counts, head_count, false))),
        position_value(cumulative_position(&counts, tail_count, true)),
    ]
}

fn cumulative_position(counts: &[usize; BINS], target: f64, reverse: bool) -> usize {
    let mut accumulated = 0_usize;
    for step in 0..BINS {
        let position = if reverse { BINS - 1 - step } else { step };
        accumulated += counts[position];
        if accumulated as f64 >= target {
            return if accumulated as f64 == target {
                position
            } else if reverse {
                (position + 1).min(BINS - 1)
            } else {
                position.saturating_sub(1)
            };
        }
    }
    // The retained routine leaves its initially-zero position unchanged when
    // the histogram never reaches the requested count (e.g. all-negative log).
    0
}

/// Strict half-decade boundary rule: an exponent exactly at n+0.5 advances to
/// n+1. This differs from ceil(2*x)/2 at those boundary values.
fn upper_step(exponent: f64) -> f64 {
    let integer = exponent.ceil();
    if exponent < integer - 0.5 {
        integer - 0.5
    } else {
        integer
    }
}

fn lower_step(exponent: f64) -> f64 {
    let integer = exponent.floor();
    if exponent > integer + 0.5 {
        integer + 0.5
    } else {
        integer
    }
}

fn staircase(
    mut head: f64,
    mut tail: f64,
    range: f64,
    logarithmic: bool,
    kind: ParameterKind,
) -> [f64; 2] {
    let fluorescence = kind == ParameterKind::Fluorescence;
    let logarithmic = fluorescence && logarithmic;
    let range = if logarithmic {
        10.0_f64.powf(upper_step(range.log10()))
    } else {
        range
    };
    let range = range.min(MAX_RANGE);
    let tail_floor = if logarithmic || !fluorescence {
        100_000.0_f64.min(range)
    } else {
        0.0
    };
    if tail > 0.0 {
        if logarithmic {
            let exponent = tail.log10();
            let first = upper_step(exponent);
            tail = 10.0_f64.powf(if first - exponent < 0.3 {
                upper_step(exponent + 0.3)
            } else {
                first
            });
        } else {
            tail += tail / 3.0;
        }
    }
    if tail_floor > 0.0 {
        tail = tail.max(tail_floor);
    }
    if tail > range {
        // Convert.ToInt32 uses ties-to-even. The range was capped at 2^24,
        // so this conversion cannot require a saturating integer cast.
        tail = range.round_ties_even();
    }
    if !logarithmic {
        tail = tail.round_ties_even();
    }

    let minimum_span = if logarithmic { 10_000.0_f64 } else { 0.0 };
    if head > 0.0 {
        if logarithmic {
            let exponent = head.log10();
            let first = lower_step(exponent);
            let expanded = if exponent - first < 0.3 {
                lower_step(exponent - 0.3)
            } else {
                first
            };
            head = 10.0_f64.powf(expanded.min(tail.log10() - minimum_span.log10()));
        } else {
            head -= head / 3.0;
        }
        head = head.min(tail - minimum_span).max(0.0);
    } else {
        head += head / 3.0;
    }
    if !logarithmic {
        head = head.round_ties_even();
    }
    [head, tail]
}

#[cfg(test)]
mod tests {
    use super::*;
    fn close(actual: f64, expected: f64) {
        assert!(
            (actual - expected).abs() <= 1e-12 * expected.abs().max(1.0),
            "{actual} != {expected}"
        );
    }

    #[test]
    fn linear_fluorescence_extrema_expand_by_one_third() {
        assert_eq!(
            fluorescence_range(&[0., 1023.], 100_000., false).unwrap(),
            [0., 1364.]
        );
        assert_eq!(
            fluorescence_range(&[100., 200.], 1000., false).unwrap(),
            [67., 267.]
        );
        assert_eq!(
            fluorescence_range(&[-3., -1.], 1000., false).unwrap(),
            [-4., -1.]
        );
    }

    #[test]
    fn exact_count_and_fractional_count_choose_different_bin_boundaries() {
        let mut values = vec![1023.; 198];
        values.extend([0., 2046.]);
        // N=200: target one exactly equals the extreme-bin count.
        assert_eq!(
            fluorescence_range(&values, 10_000., false).unwrap(),
            [0., 2728.]
        );
        values.push(1023.);
        // N=201: target 1.005 crosses the middle bin (index511).
        // Positions510 and512 correspond to raw1020 and1024, not data quantiles.
        assert_eq!(
            fluorescence_range(&values, 10_000., false).unwrap(),
            [680., 1365.]
        );
    }

    #[test]
    fn tail_cut_is_capped_at_one_hundred_events() {
        let mut values = vec![1023.; 39_898];
        values.push(0.);
        values.extend([2046.; 101]);
        // Head cut200 crosses bin511. Tail cut100 stays in the101-event last
        // bin; an uncapped0.5% cut would incorrectly move tail to bin512.
        assert_eq!(
            fluorescence_range(&values, 10_000., false).unwrap(),
            [680., 2728.]
        );
    }

    #[test]
    fn logarithmic_floor_and_four_decade_head_constraint() {
        let first = fluorescence_range(&[1., 1000.], 1e6, true).unwrap();
        close(first[0], 0.1_f64.sqrt());
        assert_eq!(first[1], 100_000.);
        assert_eq!(
            fluorescence_range(&[100., 1000.], 1e6, true).unwrap(),
            [10., 100_000.]
        );
        // A small acquisition range makes the source's final linear head
        // constraint produce zero even though this is a log proposal.
        assert_eq!(
            fluorescence_range(&[100., 1000.], 1000., true).unwrap(),
            [0., 1000.]
        );
    }

    #[test]
    fn logarithmic_below_one_head_is_sorted_separately() {
        let mut values = vec![1.; 198];
        values.extend([-10., 100.]);
        close(
            fluorescence_range(&values, 1e6, true).unwrap()[0],
            0.1_f64.sqrt(),
        );
        values.push(-5.);
        let result = fluorescence_range(&values, 1e6, true).unwrap();
        close(result[0], -20. / 3.);
        assert_eq!(result[1], 100_000.);
    }

    #[test]
    fn staircase_caps_acquisition_range_and_twenty_four_bit_range() {
        assert_eq!(
            fluorescence_range(&[0., 1000.], 500., false).unwrap(),
            [0., 500.]
        );
        assert_eq!(
            fluorescence_range(&[0., 1000.], 500.5, false).unwrap(),
            [0., 500.]
        );
        assert_eq!(
            fluorescence_range(&[0., 1000.], 501.5, false).unwrap(),
            [0., 502.]
        );
        assert_eq!(
            fluorescence_range(&[0., 20_000_000.], 1e9, false).unwrap(),
            [0., MAX_RANGE]
        );
        assert_eq!(
            fluorescence_range(&[0., 20_000_000.], 1e9, true).unwrap(),
            [0., MAX_RANGE]
        );
    }

    #[test]
    fn constant_populations_and_ties_to_even_are_explicit() {
        assert_eq!(
            fluorescence_range(&[1.875; 3], 1000., false).unwrap(),
            [1., 2.]
        );
        assert_eq!(
            fluorescence_range(&[4.125; 3], 1000., false).unwrap(),
            [3., 6.]
        );
        assert_eq!(
            fluorescence_range(&[0.2; 3], 1000., false).unwrap(),
            [0., 0.]
        );
        assert!(fluorescence_range(&[0.; 3], 1e6, false).is_err());
        assert_eq!(
            fluorescence_range(&[0.; 3], 1e6, true).unwrap(),
            [0., 100_000.]
        );
    }

    #[test]
    fn scatter_and_other_parameter_policies_are_distinct() {
        assert_eq!(
            parameter_range(&[100., 200.], 1e6, false, ParameterKind::Scatter).unwrap(),
            [67., 100_000.]
        );
        assert_eq!(
            parameter_range(&[100., 200.], 500., false, ParameterKind::Scatter).unwrap(),
            [67., 500.]
        );
        assert_eq!(
            parameter_range(&[100., 200.], 1e6, true, ParameterKind::Other).unwrap(),
            [100., 200.]
        );
        assert_eq!(
            parameter_range(&[0.; 3], 1e6, true, ParameterKind::Other).unwrap(),
            [0., 0.]
        );
    }

    #[test]
    fn strict_half_decade_boundaries_do_not_use_generic_ceiling() {
        assert_eq!(upper_step(2.5), 3.);
        assert_eq!(upper_step(2.49), 2.5);
        assert_eq!(lower_step(2.5), 2.);
        assert_eq!(lower_step(2.51), 2.5);
    }

    #[test]
    fn acquisition_range_half_decade_boundary_advances_to_next_decade() {
        // Retained CeilingToPower(value, .5) uses a strict comparison against
        // ceil(log10(value))-.5. At exponent2.5, equality selects exponent3;
        // just below it selects2.5. These low observed events ensure the final
        // tail is determined by acquisition-range confinement, not data padding.
        let boundary = 10.0_f64.powf(2.5);
        assert_eq!(boundary.log10(), 2.5);
        assert_eq!(
            fluorescence_range(&[1., 2.], boundary, true).unwrap(),
            [0., 1000.]
        );
        let below = fluorescence_range(&[1., 2.], 10.0_f64.powf(2.49), true).unwrap();
        assert_eq!(below[0], 0.);
        close(below[1], 100_000.0_f64.sqrt());
        assert_eq!(
            fluorescence_range(&[1., 2.], 100., true).unwrap(),
            [0., 100.]
        );
    }

    #[test]
    fn rejects_empty_nonfinite_and_invalid_range_without_inventing_limits() {
        assert!(fluorescence_range(&[], 1000., false).is_err());
        for value in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            assert!(fluorescence_range(&[0., value], 1000., false).is_err());
        }
        for range in [0., -1., f64::NAN, f64::INFINITY] {
            assert!(fluorescence_range(&[1., 2.], range, false).is_err());
        }
    }
}
