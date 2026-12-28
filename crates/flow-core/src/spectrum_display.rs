//! Versioned Spectrum event quantization, separate from continuous marker coordinates.
//! Independently reconstructed from the retained static display contract. No vendor runtime
//! or bitwise equality of the continuous Logicle solvers is implied.
use crate::numerics::{PreparedTransform, Transform};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpectrumDisplayPolicy {
    #[default]
    ContinuousF64V1,
    SourceGridF32V1,
}
impl SpectrumDisplayPolicy {
    pub fn is_continuous(&self) -> bool {
        *self == Self::ContinuousF64V1
    }
}

fn finite_f32(value: f64) -> Result<f64, String> {
    let rounded = value as f32;
    if rounded.is_finite() {
        Ok(rounded as f64)
    } else {
        Err("Spectrum display value exceeds finite float32 range".into())
    }
}

/// A source-centered form of the application's Logicle curve. A shifts normalized
/// coordinates only; avoiding `(s+A)/(M+A)` preserves threshold deltas near zero.
#[derive(Clone, Debug)]
struct SourceLogicle {
    t: f64,
    w: f64,
    m: f64,
    beta: f64,
    p2: f64,
    coefficient: f64,
}
impl SourceLogicle {
    fn new(t: f64, w: f64, m: f64) -> Result<Self, String> {
        let alpha = std::f64::consts::LN_10;
        let beta = if w == 0. {
            alpha
        } else {
            let (mut lo, mut hi) = (0., alpha);
            for _ in 0..128 {
                let mid = (lo + hi) / 2.;
                if 2. * (mid / alpha).ln() + w * (alpha + mid) > 0. {
                    hi = mid;
                } else {
                    lo = mid;
                }
            }
            (lo + hi) / 2.
        };
        let p2 = (alpha / beta).powi(2);
        let coefficient = t / ((alpha * (m - w)).exp_m1() - p2 * (-beta * (m - w)).exp_m1());
        if !coefficient.is_finite() || coefficient <= 0. || !p2.is_finite() {
            return Err("Spectrum source Logicle parameters exceed numerical range".into());
        }
        Ok(Self {
            t,
            w,
            m,
            beta,
            p2,
            coefficient,
        })
    }
    fn positive_inverse(&self, delta: f64) -> f64 {
        self.coefficient
            * ((std::f64::consts::LN_10 * delta).exp_m1() - self.p2 * (-self.beta * delta).exp_m1())
    }
    fn inverse(&self, source: f64) -> f64 {
        let delta = source - self.w;
        if self.w == 0. {
            self.t * (source * std::f64::consts::LN_10).sinh()
                / (self.m * std::f64::consts::LN_10).sinh()
        } else {
            self.positive_inverse(delta.abs()).copysign(delta)
        }
    }
    fn forward(&self, raw: f64) -> f64 {
        if raw == 0. {
            return self.w;
        }
        let value = raw.abs();
        if value == self.t {
            return self.w + (self.m - self.w).copysign(raw);
        }
        if self.w == 0. {
            let factor = (self.m * std::f64::consts::LN_10).sinh();
            let argument = value / self.t * factor;
            let result = if argument.is_finite() {
                argument.asinh()
            } else {
                value.ln() - self.t.ln() + factor.ln() + std::f64::consts::LN_2
            };
            return (result / std::f64::consts::LN_10).copysign(raw);
        }
        let (mut lo, mut hi) = (0., 1.);
        while self.positive_inverse(hi) < value {
            hi *= 2.;
        }
        // The positive inverse is convex: its tangent at zero gives an upper
        // estimate of the root. Start there so tiny signals do not first lose
        // their Newton correction to cancellation at an order-one coordinate.
        let linear = (value / self.coefficient) / (std::f64::consts::LN_10 + self.p2 * self.beta);
        if linear == 0. {
            // The root is smaller still by convexity. Its positive delta is
            // unrepresentable; falling back to a unit bracket invents signal.
            return self.w;
        }
        let mut x = if linear < hi { linear } else { (lo + hi) / 2. };
        for iteration in 0..256 {
            let y = self.positive_inverse(x);
            if y == value {
                return self.w + x.copysign(raw);
            }
            if y < value {
                lo = x;
            } else {
                hi = x;
            }
            let derivative = self.coefficient
                * (std::f64::consts::LN_10 * (std::f64::consts::LN_10 * x).exp()
                    + self.p2 * self.beta * (-self.beta * x).exp());
            let candidate = x - (y - value) / derivative;
            if candidate == x && derivative.is_finite() {
                return self.w + x.copysign(raw);
            }
            // An in-bracket Newton step can still take hundreds of nearly
            // constant steps along the exponential tail. Periodic bisection
            // guarantees bracket progress without discarding tiny root guesses.
            let next = if iteration % 4 != 3 && candidate > lo && candidate < hi {
                candidate
            } else {
                (lo + hi) / 2.
            };
            // Convergence is relative to the positive delta, not to a unit
            // coordinate; tiny widths may have meaningful deltas far below ε.
            if next == x || hi - lo < 4. * f64::EPSILON * x.abs() {
                return self.w + next.copysign(raw);
            }
            x = next;
        }
        // Never expose an unconverged estimate as a valid display coordinate.
        f64::NAN
    }
}

#[derive(Clone, Debug)]
pub struct SpectrumCoordinates {
    transform: PreparedTransform,
    policy: SpectrumDisplayPolicy,
    source_logicle: Option<SourceLogicle>,
    logicle: bool,
    zero: f64,
}
impl SpectrumCoordinates {
    pub fn new(transform: &Transform, policy: SpectrumDisplayPolicy) -> Result<Self, String> {
        if !policy.is_continuous() && matches!(transform, Transform::Asinh { .. }) {
            return Err("Spectrum float32 grid display requires Linear, Log10 or Logicle; choose continuous display for Asinh".into());
        }
        let prepared = transform.prepare()?;
        let (source_logicle, zero) = match *transform {
            Transform::Logicle { t, m, w, .. } if !policy.is_continuous() => {
                (Some(SourceLogicle::new(t, w, m)?), w)
            }
            _ => (None, 0.),
        };
        Ok(Self {
            transform: prepared,
            policy,
            source_logicle,
            logicle: matches!(transform, Transform::Logicle { .. }),
            zero,
        })
    }
    pub fn coordinate_space(&self) -> &'static str {
        if self.logicle && !self.policy.is_continuous() {
            "source_decades"
        } else if self.logicle {
            "normalized_logicle"
        } else {
            "transform_units"
        }
    }
    /// Continuous coordinates; these are also used to prepare the threshold table.
    pub fn forward(&self, raw: f64) -> Result<f64, String> {
        if !raw.is_finite() {
            return Err("Spectrum display coordinate is not finite".into());
        }
        let value = match &self.source_logicle {
            Some(curve) => curve.forward(raw),
            None => self.transform.forward(raw)?,
        };
        if value.is_finite() {
            Ok(value)
        } else {
            Err("Spectrum display coordinate is not finite".into())
        }
    }
    pub fn inverse(&self, coordinate: f64) -> Result<f64, String> {
        if !coordinate.is_finite() {
            return Err("Spectrum display coordinate is not finite".into());
        }
        let raw = match &self.source_logicle {
            Some(curve) => curve.inverse(coordinate),
            None => self.transform.inverse(coordinate)?,
        };
        if raw.is_finite() {
            Ok(raw)
        } else {
            Err("Spectrum display inverse exceeds numerical range".into())
        }
    }
    /// Markers have float32 signal endpoints under the new policy but never use grid lookup.
    pub fn marker_forward(&self, raw: f64) -> Result<f64, String> {
        if self.policy.is_continuous() {
            return self.forward(raw);
        }
        let coordinate = self.forward(finite_f32(raw)?)?;
        if self.logicle {
            finite_f32(coordinate)
        } else {
            Ok(coordinate)
        }
    }
    pub fn marker_inverse(&self, coordinate: f64) -> Result<f64, String> {
        if self.policy.is_continuous() {
            return self.inverse(coordinate);
        }
        let coordinate = if self.logicle {
            finite_f32(coordinate)?
        } else {
            coordinate
        };
        finite_f32(self.inverse(coordinate)?)
    }
    pub fn prepare_density(
        &self,
        bounds: [f64; 2],
        bins: usize,
    ) -> Result<SpectrumDisplay, String> {
        let span = bounds[1] - bounds[0];
        if !bounds.iter().all(|v| v.is_finite()) || !span.is_finite() || span < 1e-7 {
            return Err("Spectrum display bounds must have a finite increasing span".into());
        }
        if !(2..=4096).contains(&bins) {
            return Err("Spectrum display requires between 2 and 4096 bins".into());
        }
        let density_bounds = if self.policy.is_continuous() {
            bounds
        } else {
            [finite_f32(bounds[0])?, finite_f32(bounds[1])?]
        };
        if density_bounds[1] - density_bounds[0] < 1e-7 {
            return Err("Spectrum float32 density bounds collapse; widen the Y range or choose continuous display".into());
        }
        let grid = if self.logicle && !self.policy.is_continuous() {
            let step = span / (bins - 1) as f64;
            let left = bounds[0] - 2. * step;
            let right = bounds[1] + 2. * step;
            let length = ((right - left) / step).ceil() + 1.;
            if !length.is_finite() || length < 2. || length > (bins + 8) as f64 {
                return Err("Spectrum Logicle grid size is not representable".into());
            }
            let mut thresholds = Vec::with_capacity(length as usize);
            let mut representatives = Vec::with_capacity(length as usize);
            for i in 0..length as usize {
                // Preserve operation order at float32 rounding boundaries.
                let q = left + i as f64 * span / (bins - 1) as f64 - step / 2.;
                thresholds.push(finite_f32(self.inverse(q)?)? as f32);
                representatives.push(finite_f32(q + (step / 2. + step / 3.))? as f32);
            }
            if thresholds.windows(2).any(|w| w[0] >= w[1])
                || representatives.windows(2).any(|w| w[0] >= w[1])
            {
                return Err("Spectrum float32 Logicle grid collapses; widen the Y range or choose continuous display".into());
            }
            Some(LogicleGrid {
                thresholds,
                representatives,
            })
        } else {
            None
        };
        Ok(SpectrumDisplay {
            coordinates: self.clone(),
            density_bounds,
            grid,
        })
    }
}

#[derive(Debug)]
struct LogicleGrid {
    thresholds: Vec<f32>,
    representatives: Vec<f32>,
}
#[derive(Debug)]
pub struct SpectrumDisplay {
    coordinates: SpectrumCoordinates,
    pub density_bounds: [f64; 2],
    grid: Option<LogicleGrid>,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DisplayExclusion {
    NonfiniteInput,
    TransformDomain,
    OutsideGrid,
}
impl SpectrumDisplay {
    pub fn grid_size(&self) -> usize {
        self.grid.as_ref().map_or(0, |g| g.thresholds.len())
    }
    pub fn event(&self, raw: f32) -> Result<f64, DisplayExclusion> {
        if !raw.is_finite() {
            return Err(DisplayExclusion::NonfiniteInput);
        }
        if let Some(grid) = &self.grid {
            // Both +0 and -0 bypass table support clipping, as in the retained source.
            if raw == 0. {
                return Ok(self.coordinates.zero as f32 as f64);
            }
            if raw < grid.thresholds[0] || raw > *grid.thresholds.last().unwrap() {
                return Err(DisplayExclusion::OutsideGrid);
            }
            let index = match grid.thresholds.binary_search_by(|v| v.total_cmp(&raw)) {
                Ok(i) => i,
                Err(i) => i - 1,
            };
            return Ok(grid.representatives[index] as f64);
        }
        let coordinate = self
            .coordinates
            .forward(raw as f64)
            .map_err(|_| DisplayExclusion::TransformDomain)?;
        if self.coordinates.policy.is_continuous() {
            Ok(coordinate)
        } else {
            finite_f32(coordinate).map_err(|_| DisplayExclusion::TransformDomain)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const SOURCE: SpectrumDisplayPolicy = SpectrumDisplayPolicy::SourceGridF32V1;
    #[test]
    fn linear_and_log_events_and_density_bounds_round_separately() {
        let linear = SpectrumCoordinates::new(&Transform::Linear, SOURCE).unwrap();
        let display = linear
            .prepare_density([0.123456789, 100.123456789], 128)
            .unwrap();
        assert_eq!(display.event(17.25).unwrap(), 17.25);
        assert_eq!(
            display.density_bounds,
            [0.123456789_f32 as f64, 100.123456789_f32 as f64]
        );
        let log = SpectrumCoordinates::new(&Transform::Log10, SOURCE)
            .unwrap()
            .prepare_density([-1., 3.], 128)
            .unwrap();
        assert_eq!(log.event(3.).unwrap(), 3_f64.log10() as f32 as f64);
        assert_eq!(log.event(0.), Err(DisplayExclusion::TransformDomain));
        assert_eq!(log.event(f32::NAN), Err(DisplayExclusion::NonfiniteInput));
        assert_eq!(
            log.event(f32::INFINITY),
            Err(DisplayExclusion::NonfiniteInput)
        );
    }
    #[test]
    fn logicle_extended_grid_boundaries_adjacent_values_and_zero_exception() {
        let c = SpectrumCoordinates::new(
            &Transform::Logicle {
                t: 1000.,
                w: 0.,
                m: 3.,
                a: 0.,
            },
            SOURCE,
        )
        .unwrap();
        let d = c.prepare_density([1., 3.], 128).unwrap();
        let g = d.grid.as_ref().unwrap();
        for i in [0, 1, 40, g.thresholds.len() - 1] {
            let x = g.thresholds[i];
            assert_eq!(d.event(x).unwrap(), g.representatives[i] as f64);
            if i > 0 {
                assert_eq!(
                    d.event(x.next_down()).unwrap(),
                    g.representatives[i - 1] as f64
                );
            }
            if i + 1 < g.thresholds.len() {
                assert_eq!(d.event(x.next_up()).unwrap(), g.representatives[i] as f64);
            }
        }
        assert_eq!(
            d.event(g.thresholds[0].next_down()),
            Err(DisplayExclusion::OutsideGrid)
        );
        assert_eq!(
            d.event(g.thresholds.last().unwrap().next_up()),
            Err(DisplayExclusion::OutsideGrid)
        );
        assert_eq!(d.event(0.).unwrap(), 0.);
        assert_eq!(d.event(-0.).unwrap(), 0.);
        assert_eq!(
            d.event(f32::NEG_INFINITY),
            Err(DisplayExclusion::NonfiniteInput)
        );
    }
    #[test]
    fn markers_remain_continuous_across_event_grid_plateaus_and_raw_rounding_is_explicit() {
        let c = SpectrumCoordinates::new(
            &Transform::Logicle {
                t: 1000.,
                w: 0.5,
                m: 3.,
                a: 0.,
            },
            SOURCE,
        )
        .unwrap();
        let d = c.prepare_density([-1., 3.], 128).unwrap();
        let g = d.grid.as_ref().unwrap();
        let left = g.thresholds[30].next_up();
        let right = g.thresholds[31].next_down();
        assert_eq!(d.event(left).unwrap(), d.event(right).unwrap());
        assert!(c.marker_forward(left as f64).unwrap() < c.marker_forward(right as f64).unwrap());
        let raw = c.marker_inverse(1.23456789).unwrap();
        assert_eq!(raw, raw as f32 as f64);
        assert_eq!(
            c.marker_inverse(1.23456789).unwrap(),
            c.marker_inverse(1.23456789_f32 as f64).unwrap()
        );
    }
    #[test]
    fn unsupported_transforms_and_unrepresentable_grids_never_fall_back_silently() {
        assert!(SpectrumCoordinates::new(&Transform::Asinh { cofactor: 10. }, SOURCE).is_err());
        let c = SpectrumCoordinates::new(&Transform::Linear, SOURCE).unwrap();
        assert!(c.prepare_density([1e8, 1e8 + 1.], 128).is_err());
        assert!(c.prepare_density([0., 1e300], 128).is_err());
        let c = SpectrumCoordinates::new(
            &Transform::Logicle {
                t: 1000.,
                w: 0.,
                m: 3.,
                a: 0.,
            },
            SOURCE,
        )
        .unwrap();
        assert!(c.prepare_density([3., 3.000001], 128).is_err());
        assert!(c.prepare_density([0., 100.], 128).is_err());
    }
    fn check_decimal_fixture(contents: &str) {
        let oracle: serde_json::Value = serde_json::from_str(contents).unwrap();
        for case in oracle["cases"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let transform: Transform = serde_json::from_value(case["transform"].clone()).unwrap();
            let c = SpectrumCoordinates::new(&transform, SOURCE).unwrap();
            let raw_bounds: [f64; 2] =
                serde_json::from_value(case["raw_axis_bounds_post_gain"].clone()).unwrap();
            let actual_bounds = [
                c.forward(raw_bounds[0]).unwrap(),
                c.forward(raw_bounds[1]).unwrap(),
            ];
            let bounds: [f64; 2] =
                serde_json::from_value(case["continuous_source_bounds"].clone()).unwrap();
            // Isolate threshold quantization from libm's continuous endpoint rounding.
            // The full pipeline is also checked by a separate oracle using its actual bounds.
            for i in 0..2 {
                assert!(
                    (actual_bounds[i] - bounds[i]).abs() < 1e-14,
                    "{name} endpoint{i}"
                );
            }
            for probe in case["continuous_probes"].as_array().unwrap() {
                let raw = probe["raw"].as_f64().unwrap();
                let source = probe["source"].as_f64().unwrap();
                assert!(
                    (c.forward(raw).unwrap() - source).abs() < 1e-14,
                    "{name} forward {raw}"
                );
                let expected = probe["inverse_of_source"].as_f64().unwrap();
                assert!(
                    (c.inverse(source).unwrap() - expected).abs()
                        < 1e-10_f64.max(expected.abs() * 1e-13),
                    "{name} inverse {source}"
                );
            }
            let d = c.prepare_density(bounds, 128).unwrap();
            let g = d.grid.as_ref().unwrap();
            assert_eq!(
                d.grid_size(),
                case["table_size"].as_u64().unwrap() as usize,
                "{name}"
            );
            for i in 0..g.thresholds.len() {
                assert_eq!(
                    g.thresholds[i].to_bits(),
                    case["threshold_bits"][i].as_u64().unwrap() as u32,
                    "{name} threshold{i}"
                );
                assert_eq!(
                    g.representatives[i].to_bits(),
                    case["representative_bits"][i].as_u64().unwrap() as u32,
                    "{name} representative{i}"
                );
            }
            let mut values = Vec::new();
            for probe in case["probes"].as_array().unwrap() {
                let raw = f32::from_bits(probe["raw_bits"].as_u64().unwrap() as u32);
                let result = d.event(raw);
                if probe["source_view_bits"].is_null() {
                    assert!(result.is_err(), "{name} {}", probe["label"]);
                    values.push(f64::NAN);
                } else {
                    let value = result.unwrap();
                    assert_eq!(
                        (value as f32).to_bits(),
                        probe["source_view_bits"].as_u64().unwrap() as u32,
                        "{name} {}",
                        probe["label"]
                    );
                    values.push(value);
                }
            }
            let density = crate::spectrum_density::spectrum_density(
                &values,
                d.density_bounds,
                128,
                crate::spectrum_density::SpectrumDensityStyle::Original,
            )
            .unwrap();
            assert_eq!(
                serde_json::to_value(density.counts).unwrap(),
                case["counts"],
                "{name}"
            );
            assert_eq!(
                density.in_range_count,
                case["in_range_count"].as_u64().unwrap() as usize,
                "{name}"
            );
        }
    }
    #[test]
    fn independent_decimal_oracle_checks_every_threshold_neighbor_and_count() {
        check_decimal_fixture(include_str!("../../../fixtures/spectrum-grid-oracle.json"));
    }
    #[test]
    fn independent_general_width_decimal_oracle_checks_reflection_and_grid() {
        check_decimal_fixture(include_str!("../../../fixtures/spectrum-width-oracle.json"));
    }
    #[test]
    fn near_zero_forward_preserves_source_ulps_at_small_positive_width() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../../fixtures/spectrum-width-oracle.json"))
                .unwrap();
        for probe in fixture["near_zero_probes"].as_array().unwrap() {
            let tx: Transform = serde_json::from_value(probe["transform"].clone()).unwrap();
            let c = SpectrumCoordinates::new(&tx, SOURCE).unwrap();
            let raw = probe["raw"].as_f64().unwrap();
            let expected = probe["source"].as_f64().unwrap();
            let actual = c.forward(raw).unwrap();
            // All fixture source coordinates are positive; bit distance equals ULP distance.
            assert!(
                actual.to_bits().abs_diff(expected.to_bits()) <= 1,
                "{probe}: actual {actual}, expected {expected}"
            );
        }
    }
    #[test]
    fn underflowed_linear_delta_rounds_to_zero_signal_coordinate() {
        let c = SpectrumCoordinates::new(
            &Transform::Logicle {
                t: 1e300,
                w: 1e-40,
                m: 3.,
                a: 0.,
            },
            SOURCE,
        )
        .unwrap();
        for raw in [f32::from_bits(1) as f64, -(f32::from_bits(1) as f64)] {
            // |delta| < 4e-343 by the tangent bound; far below one ULP at W.
            assert_eq!(c.forward(raw).unwrap(), 1e-40);
        }
    }
    #[test]
    fn large_signal_forward_converges_within_the_safeguarded_bracket() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../../fixtures/spectrum-width-oracle.json"))
                .unwrap();
        for probe in fixture["wide_signal_probes"].as_array().unwrap() {
            let tx: Transform = serde_json::from_value(probe["transform"].clone()).unwrap();
            let c = SpectrumCoordinates::new(&tx, SOURCE).unwrap();
            let expected = probe["source"].as_f64().unwrap();
            let actual = c.forward(probe["raw"].as_f64().unwrap()).unwrap();
            assert!(
                (actual - expected).abs() < 1e-12,
                "{probe}: actual {actual}"
            );
        }
    }
    #[test]
    fn centered_source_curve_matches_existing_logicle_shape_without_a_cancellation() {
        for (w, a) in [(0., 0.), (0., 1.), (0.5, -0.25), (0.5, 1.), (1.4, 0.)] {
            let transform = Transform::Logicle {
                t: 1000.,
                w,
                m: 3.,
                a,
            };
            let c = SpectrumCoordinates::new(&transform, SOURCE).unwrap();
            for raw in [-1e6, -1000., -10., -1e-9, 0., 1e-9, 10., 1000., 1e6] {
                let s = c.forward(raw).unwrap();
                assert!(
                    (s - ((3. + a) * transform.forward(raw).unwrap() - a)).abs() < 1e-11,
                    "w{w} a{a} raw{raw}"
                );
                let restored = c.inverse(s).unwrap();
                assert!((restored - raw).abs() < 1e-7_f64.max(raw.abs() * 1e-12));
            }
        }
        let c = SpectrumCoordinates::new(
            &Transform::Logicle {
                t: 1000.,
                w: 0.,
                m: 3.,
                a: 1.,
            },
            SOURCE,
        )
        .unwrap();
        assert!(c.inverse(-4.163336342344337e-17).unwrap() < 0.);
    }
}
