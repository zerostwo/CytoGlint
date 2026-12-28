//! Independent fluorescence staircase bounds reconstructed from retained static contracts.
use crate::{
    model::Dataset,
    numerics::Transform,
    spectrum_plot::{is_detector, SpectrumFamily},
};
use serde::{Deserialize, Serialize};

pub const MFI_RANGE: f64 = 16_777_216.;
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpectrumAutoRange {
    #[default]
    FullExtent,
    FluorescenceStaircase,
}
impl SpectrumAutoRange {
    pub fn is_full_extent(&self) -> bool {
        *self == Self::FullExtent
    }
}

/// Strict half-decade steps, with a 0.3 decade headroom check.
fn upper_decade(log_value: f64) -> f64 {
    let ceiling = log_value.ceil();
    if log_value < ceiling - 0.5 {
        ceiling - 0.5
    } else {
        ceiling
    }
}
fn lower_decade(log_value: f64) -> f64 {
    let floor = log_value.floor();
    if log_value > floor + 0.5 {
        floor + 0.5
    } else {
        floor
    }
}
pub fn detector_range(min: f64, max: f64, range: f64, log: bool) -> Result<[f64; 2], String> {
    if !min.is_finite() || !max.is_finite() || min > max || !range.is_finite() || range <= 0. {
        return Err("Invalid finite detector range for Spectrum autoscale".into());
    }
    if min == 0. && max == 0. {
        return Ok([0., 0.]);
    }
    let cap = if log {
        10_f64.powf(upper_decade(range.log10()))
    } else {
        range
    }
    .min(MFI_RANGE);
    let tail_floor = if log { 100_000_f64.min(cap) } else { 0. };
    let mut tail = max;
    if tail > 0. {
        tail = if log {
            let exponent = tail.log10();
            let mut step = upper_decade(exponent);
            if step - exponent < 0.3 {
                step = upper_decade(exponent + 0.3);
            }
            10_f64.powf(step)
        } else {
            tail + tail / 3.
        };
    }
    if tail_floor > 0. {
        tail = tail.max(tail_floor);
    }
    if tail > cap {
        tail = cap.round_ties_even();
    }
    if !log {
        tail = tail.round_ties_even();
    }
    let width = if log { 10_000. } else { 0. };
    let mut head = min;
    if head > 0. {
        head = if log {
            let exponent = head.log10();
            let mut step = lower_decade(exponent);
            if exponent - step < 0.3 {
                step = lower_decade(exponent - 0.3);
            }
            step = step.min(tail.log10() - 4.);
            10_f64.powf(step)
        } else {
            head - head / 3.
        };
        head = head.min(tail - width).max(0.);
    } else {
        head += head / 3.;
    }
    if !log {
        head = head.round_ties_even();
    }
    Ok([head, tail])
}

/// The source aggregates every raw FL detector in the family, not merely displayed columns.
/// Imported data currently identifies that catalog by suffix and excludes FSC/SSC/Time.
pub fn raw_bounds(
    raw: &Dataset,
    family: SpectrumFamily,
    transform: &Transform,
    mask: Option<&[bool]>,
    log_floor: f64,
) -> Result<[f64; 2], String> {
    if mask.is_some_and(|m| m.len() != raw.events()) {
        return Err("Spectrum autoscale mask length differs from events".into());
    }
    if matches!(transform, Transform::Asinh { .. }) {
        return Err("Fluorescence staircase requires Linear, Log10 or Logicle; choose full extent for Asinh".into());
    }
    if !log_floor.is_finite() || log_floor <= 0. || log_floor > MFI_RANGE {
        return Err(
            "Spectrum Log10 floor must be finite, positive and within the MFI range".into(),
        );
    }
    let log = !matches!(transform, Transform::Linear);
    let mut low = f64::INFINITY;
    let mut high = f64::NEG_INFINITY;
    let mut negative: f64 = 0.;
    for (i, c) in raw
        .channels
        .iter()
        .enumerate()
        .filter(|(_, c)| is_detector(&c.name, family))
    {
        let values: Vec<f32> = raw.columns[i]
            .iter()
            .enumerate()
            .filter(|(e, v)| mask.is_none_or(|m| m[*e]) && v.is_finite())
            .map(|(_, v)| *v)
            .collect();
        if values.is_empty() {
            continue;
        }
        let min = values.iter().copied().fold(f32::INFINITY, f32::min) as f64;
        let max = values.iter().copied().fold(f32::NEG_INFINITY, f32::max) as f64;
        let bounds = detector_range(min, max, c.range, log)?;
        if bounds[1] - bounds[0] > 1. {
            low = low.min(bounds[0]);
            high = high.max(bounds[1]);
        }
        if matches!(transform, Transform::Logicle { .. }) {
            // This existing routine separately returns the source negative-tail visible minimum.
            negative = negative.min(crate::auto_gate_histogram::source_negative_axis_min(
                &values,
            ));
        }
    }
    if !low.is_finite() {
        low = 0.;
        high = MFI_RANGE;
    }
    if negative < 0. {
        low = negative;
    }
    if matches!(transform, Transform::Log10) {
        low = low.max(log_floor);
    }
    low = low.min(MFI_RANGE);
    high = high.min(MFI_RANGE);
    if high - low < 1. {
        high = low + 1.;
    }
    Ok([low, high])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn linear_stairs_round_even_cap_and_keep_zero_special() {
        assert_eq!(detector_range(3., 9., 262144., false).unwrap(), [2., 12.]);
        assert_eq!(detector_range(-3., 9., 262144., false).unwrap(), [-4., 12.]);
        assert_eq!(detector_range(0., 0., 262144., false).unwrap(), [0., 0.]);
        assert_eq!(
            detector_range(3.75, 9.375, 262144., false).unwrap(),
            [2., 12.]
        );
        assert_eq!(
            detector_range(1e30, 1e30, 1e30, false).unwrap(),
            [MFI_RANGE, MFI_RANGE]
        );
    }
    #[test]
    fn nonlinear_stairs_have_minimum_tail_and_dynamic_range() {
        assert_eq!(
            detector_range(100., 1000., 262144., true).unwrap(),
            [10., 100000.]
        );
        assert_eq!(
            detector_range(-30., 1000., 262144., true).unwrap(),
            [-40., 100000.]
        );
        assert_eq!(
            detector_range(1., 1e6, 262144., true).unwrap(),
            [10_f64.powf(-0.5), 316228.]
        );
        assert_eq!(detector_range(100., 500., 512., true).unwrap(), [0., 1000.]);
    }
    #[test]
    fn strict_half_decade_and_headroom_boundaries() {
        assert_eq!(upper_decade(2.5), 3.);
        assert_eq!(lower_decade(2.5), 2.);
        assert_eq!(upper_decade(2.499), 2.5);
        assert_eq!(lower_decade(2.501), 2.5);
        assert_eq!(
            detector_range(1., 10_f64.powf(5.19), 1e7, true).unwrap()[1],
            10_f64.powf(5.5)
        );
        assert_eq!(
            detector_range(1., 10_f64.powf(5.21), 1e7, true).unwrap()[1],
            1e6
        );
    }
}

#[cfg(test)]
mod population_tests {
    use super::*;
    use crate::model::Channel;
    fn dataset(columns: Vec<Vec<f32>>) -> Dataset {
        let names = ["D1-H", "D2-H", "D1-A", "FSC-H"];
        Dataset {
            name: "axis fixture".into(),
            channels: names
                .iter()
                .take(columns.len())
                .map(|n| Channel {
                    name: (*n).into(),
                    label: (*n).into(),
                    range: MFI_RANGE,
                })
                .collect(),
            columns,
            metadata: Default::default(),
            unavailable_channels: Default::default(),
        }
    }
    fn logicle() -> Transform {
        Transform::Logicle {
            t: 262144.,
            w: 0.5,
            m: 4.5,
            a: 0.,
        }
    }
    #[test]
    fn family_union_uses_mask_excludes_other_families_and_scatter() {
        let raw = dataset(vec![
            vec![30., 90., 3000.],
            vec![300., 900., 9000.],
            vec![3., 9., 30000.],
            vec![3e6, 9e6, 1e7],
        ]);
        let mask = [true, true, false];
        assert_eq!(
            raw_bounds(
                &raw,
                SpectrumFamily::Height,
                &Transform::Linear,
                Some(&mask),
                1.
            )
            .unwrap(),
            [20., 1200.]
        );
        assert_eq!(
            raw_bounds(
                &raw,
                SpectrumFamily::Area,
                &Transform::Linear,
                Some(&mask),
                1.
            )
            .unwrap(),
            [2., 12.]
        );
        assert!(raw_bounds(
            &raw,
            SpectrumFamily::Height,
            &Transform::Linear,
            Some(&mask[..2]),
            1.
        )
        .is_err());
    }
    #[test]
    fn empty_zero_and_small_constant_have_fallback_but_larger_constant_has_stairs() {
        for column in [vec![], vec![0., 0.], vec![1., 1.]] {
            assert_eq!(
                raw_bounds(
                    &dataset(vec![column]),
                    SpectrumFamily::Height,
                    &Transform::Linear,
                    None,
                    1.
                )
                .unwrap(),
                [0., MFI_RANGE]
            );
        }
        let raw = dataset(vec![vec![3., 3.]]);
        assert_eq!(
            raw_bounds(&raw, SpectrumFamily::Height, &Transform::Linear, None, 1.).unwrap(),
            [2., 4.]
        );
        assert_eq!(
            raw_bounds(
                &raw,
                SpectrumFamily::Height,
                &Transform::Linear,
                Some(&[false, false]),
                1.
            )
            .unwrap(),
            [0., MFI_RANGE]
        );
    }
    #[test]
    fn log_floor_is_explicit_and_does_not_affect_logicle_negatives() {
        let mut raw = dataset(vec![vec![-30., 100.]]);
        raw.channels[0].range = 1000.;
        for floor in [1., 10.] {
            assert_eq!(
                raw_bounds(&raw, SpectrumFamily::Height, &Transform::Log10, None, floor).unwrap(),
                [floor, 1000.]
            );
            assert_eq!(
                raw_bounds(&raw, SpectrumFamily::Height, &logicle(), None, floor).unwrap(),
                [-60., 1000.]
            );
        }
        for floor in [0., -1., f64::NAN, f64::INFINITY, MFI_RANGE + 1.] {
            assert!(
                raw_bounds(&raw, SpectrumFamily::Height, &Transform::Log10, None, floor).is_err()
            );
        }
    }
    #[test]
    fn negative_tail_uses_full_population_count_and_independent_percent_rounding() {
        let mut column = vec![100.; 10000];
        column[0] = -100.;
        // k=2>=K: no replacement, so original negative staircase remains.
        let mut raw = dataset(vec![column]);
        let a = raw_bounds(&raw, SpectrumFamily::Height, &logicle(), None, 1.).unwrap();
        assert!((a[0] + 400. / 3.).abs() < 1e-10);
        raw.columns[0][1] = -50.;
        raw.columns[0][2] = -10.;
        assert_eq!(
            raw_bounds(&raw, SpectrumFamily::Height, &logicle(), None, 1.).unwrap(),
            [-20., 100000.]
        );
        let mut a = vec![100.; 100];
        for (i, v) in a.iter_mut().take(20).enumerate() {
            *v = i as f32 - 20.;
        }
        let mut b = vec![100.; 100];
        b[..10].fill(-123.);
        assert_eq!(
            raw_bounds(
                &dataset(vec![a.clone()]),
                SpectrumFamily::Height,
                &logicle(),
                None,
                1.
            )
            .unwrap(),
            [-40., 100000.]
        );
        assert_eq!(
            raw_bounds(
                &dataset(vec![a, b]),
                SpectrumFamily::Height,
                &logicle(),
                None,
                1.
            )
            .unwrap(),
            [-246., 100000.]
        );
    }
    #[test]
    fn finite_only_policy_and_range_limits_are_explicit() {
        let raw = dataset(vec![vec![30., 90., f32::NAN, f32::INFINITY]]);
        assert_eq!(
            raw_bounds(&raw, SpectrumFamily::Height, &Transform::Linear, None, 1.).unwrap(),
            [20., 120.]
        );
        assert!(raw_bounds(
            &raw,
            SpectrumFamily::Height,
            &Transform::Asinh { cofactor: 150. },
            None,
            1.
        )
        .is_err());
        assert!(detector_range(1., 2., 0., true).is_err());
        assert_eq!(
            detector_range(1., 1000., 10_f64.powf(2.5), true).unwrap()[1],
            1000.
        );
        assert_eq!(
            detector_range(1., 1000., 10_f64.powf(2.499), true).unwrap()[1],
            316.
        );
    }
}
