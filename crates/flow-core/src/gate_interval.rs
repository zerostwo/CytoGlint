//! Monotone interval tests, plot extrema and histogram bins.
//! Bounds refer to the current analysis layer, never to the original acquisition.
use crate::numerics::{PreparedTransform, Transform};

pub(super) struct Interval<'a> {
    kernel: &'a PreparedTransform,
    min: f64,
    max: f64,
    outer: [f64; 2],
    inner: [f64; 2],
    positive_only: bool,
}

impl<'a> Interval<'a> {
    pub fn new(
        transform: &Transform,
        kernel: &'a PreparedTransform,
        min: f64,
        max: f64,
    ) -> Option<Self> {
        // Only use the monotone shortcut in the normal numerical domain.
        // Extreme parameters and overflow fall back to the original evaluator.
        if !regular(transform) {
            return None;
        }
        // A guard *in display space* also covers values close to the Logicle
        // zero where the rounded solve may return the same coordinate for many
        // distinct f32 events. Never round an inclusive edge to a raw f32.
        let margin = (1.0 + min.abs().max(max.abs())) * 1e-10;
        let outer = [
            kernel.inverse(min - margin).ok()?,
            kernel.inverse(max + margin).ok()?,
        ];
        let inner = [
            kernel.inverse(min + margin).ok()?,
            kernel.inverse(max - margin).ok()?,
        ];
        if outer[0] >= inner[0] || inner[1] >= outer[1] {
            return None;
        }
        Some(Self {
            kernel,
            min,
            max,
            outer,
            inner,
            positive_only: matches!(transform, Transform::Log10),
        })
    }

    #[inline]
    fn position(&self, value: f32) -> Position {
        let x = value as f64;
        if !value.is_finite() || (self.positive_only && x <= 0.0) {
            return Position::Invalid;
        }
        if x < self.outer[0] {
            return Position::Below;
        }
        if x > self.outer[1] {
            return Position::Above;
        }
        if x > self.inner[0] && x < self.inner[1] {
            return Position::Inside;
        }
        Position::display(self.kernel.forward(x).ok(), self.min, self.max)
    }

    #[inline]
    pub fn contains(&self, value: f32) -> bool {
        self.position(value) == Position::Inside
    }
}

/// One axis has exactly one reason for exclusion. A failed transform
/// (including nonpositive input on Log10) is never counted as a low value.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Position {
    Inside,
    Below,
    Above,
    Invalid,
}

impl Position {
    #[inline]
    pub(crate) fn display(x: Option<f64>, lo: f64, hi: f64) -> Self {
        match x {
            None => Self::Invalid,
            Some(v) if v < lo => Self::Below,
            Some(v) if v > hi => Self::Above,
            _ => Self::Inside,
        }
    }
}

// Bounds depend on joint transform validity, including the other channel's
// positivity for Log10. Reduction walks the complete population in source order.
pub(super) fn regular(transform: &Transform) -> bool {
    match *transform {
        Transform::Asinh { cofactor } => (1e-30..=1e30).contains(&cofactor),
        Transform::Logicle { t, m, a, .. } => {
            (1.0..=1e20).contains(&t) && (1.0..=12.0).contains(&(m + a))
        }
        _ => true,
    }
}

#[inline]
pub(super) fn accepts(t: &Transform, x: f32) -> bool {
    x.is_finite() && (!matches!(t, Transform::Log10) || x > 0.)
}

// Skip extrema reduction near cancellation at Logicle zero. Here the last
// few bits can depend on the solver's stopping point, so use the full scan.
fn projected(t: &Transform, kernel: &PreparedTransform, x: f32) -> Option<f64> {
    let value = kernel.forward(x as f64).ok()?;
    if matches!(t, Transform::Logicle { .. })
        && x != 0.0
        && (value - kernel.forward(0.).ok()?).abs() < 1e-5
    {
        return None;
    }
    Some(value)
}

pub(super) type Axis<'a> = (&'a Transform, &'a PreparedTransform, &'a [f32]);

pub(super) fn positions<'a>(
    axis: Axis<'a>,
    lo: f64,
    hi: f64,
) -> impl Fn(usize) -> Position + 'a {
    let (transform, kernel, values) = axis;
    let interval = Interval::new(transform, kernel, lo, hi);
    move |i| {
        let raw = values[i];
        if matches!(transform, Transform::Linear) {
            Position::display(raw.is_finite().then_some(raw as f64), lo, hi)
        } else if let Some(bounds) = &interval {
            bounds.position(raw)
        } else {
            Position::display(kernel.forward(raw as f64).ok(), lo, hi)
        }
    }
}

// One sample in one render pass. A detector often occurs on several axes.
// Extrema may be reduced independently only when every event is valid on
// both axes. Otherwise the joint scan below must exclude the same rows.
#[derive(Default)]
pub(super) struct Extents(std::collections::HashMap<usize, Option<[f32; 2]>>);

impl Extents {
    fn axis(&mut self, channel: usize, (t, kernel, values): Axis<'_>) -> Option<[f64; 2]> {
        if !regular(t) || values.is_empty() {
            return None;
        }
        let [lo, hi] = (*self.0.entry(channel).or_insert_with(|| {
            let mut lo = f32::INFINITY;
            let mut hi = f32::NEG_INFINITY;
            for &v in values {
                if !v.is_finite() {
                    return None;
                }
                lo = lo.min(v);
                hi = hi.max(v);
            }
            Some([lo, hi])
        }))?;
        accepts(t, lo).then_some(())?;
        Some([projected(t, kernel, lo)?, projected(t, kernel, hi)?])
    }

    pub(super) fn full(&mut self, x: usize, y: usize, a: Axis<'_>, b: Axis<'_>) -> Option<([f64; 4], usize)> {
        let [left, right] = self.axis(x, a)?;
        let [bottom, top] = self.axis(y, b)?;
        Some(([left, right, bottom, top], a.2.len()))
    }
}

pub(super) fn extent(
    x: Axis<'_>,
    y: Option<Axis<'_>>,
    population: Option<&[bool]>,
) -> Option<([f64; 4], usize)> {
    extent_rows(x, y, (0..x.2.len()).filter(|&i| population.is_none_or(|mask| mask[i])))
}

pub(super) fn extent_rows(
    x: Axis<'_>, y: Option<Axis<'_>>, rows: impl Iterator<Item = usize>,
) -> Option<([f64; 4], usize)> {
    if !regular(x.0) || y.is_some_and(|axis| !regular(axis.0)) {
        return None;
    }
    let mut lo = f32::INFINITY;
    let mut hi = f32::NEG_INFINITY;
    let mut bottom = lo;
    let mut top = hi;
    let mut count = 0;
    for i in rows {
        let a = x.2[i];
        if !accepts(x.0, a) {
            continue;
        }
        if let Some((transform, _, column)) = y {
            let b = column[i];
            if !accepts(transform, b) {
                continue;
            }
            bottom = bottom.min(b);
            top = top.max(b);
        }
        lo = lo.min(a);
        hi = hi.max(a);
        count += 1;
    }
    if count == 0 {
        return Some((
            [
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
            ],
            0,
        ));
    }
    let mut bounds = [
        projected(x.0, x.1, lo)?,
        projected(x.0, x.1, hi)?,
        f64::INFINITY,
        f64::NEG_INFINITY,
    ];
    if let Some((t, kernel, _)) = y {
        bounds[2] = projected(t, kernel, bottom)?;
        bounds[3] = projected(t, kernel, top)?;
    }
    Some((bounds, count))
}

// Guard bands around every bin boundary. Away from a boundary only the
// monotone ordering matters. Otherwise use the original f64 division and cast.
pub(super) struct HistogramCuts(Vec<[f64; 2]>);
impl HistogramCuts {
    pub fn new(t: &Transform, kernel: &PreparedTransform, lo: f64, hi: f64) -> Option<Self> {
        if !regular(t) || matches!(t, Transform::Linear) {
            return None;
        }
        let width = (hi - lo) / 128.;
        let margin = (1. + lo.abs().max(hi.abs())) * 1e-10;
        if width <= margin * 2. {
            return None;
        }
        let mut cuts = Vec::with_capacity(129);
        for n in 0..=128 {
            let edge = if n == 128 { hi } else { lo + n as f64 * width };
            let before = kernel.inverse(edge - margin).ok()?;
            let after = kernel.inverse(edge + margin).ok()?;
            if before >= after || cuts.last().is_some_and(|v: &[f64; 2]| v[1] >= before) {
                return None;
            }
            cuts.push([before, after]);
        }
        Some(Self(cuts))
    }

    // Only grid consumers need the bin index and an outside sentinel.
    #[inline]
    pub fn bin(&self, x: f32) -> Option<usize> {
        self.classify(x).map(|bin| bin.unwrap_or(128))
    }

    // None requests the full transform. Preserve which edge was crossed when excluded.
    #[inline]
    pub fn classify(&self, x: f32) -> Option<Result<usize, Position>> {
        let x = x as f64;
        let n = self.0.partition_point(|edge| edge[1] < x);
        if n < self.0.len() && x >= self.0[n][0] {
            return None;
        }
        Some(if n == 0 {
            Err(Position::Below)
        } else if n == self.0.len() {
            Err(Position::Above)
        } else {
            Ok(n - 1)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_forward_on_boundaries_subnormals_and_random_bits() {
        for transform in [
            Transform::Linear,
            Transform::Log10,
            Transform::Asinh { cofactor: 150. },
            Transform::Logicle {
                t: 262144.,
                m: 4.5,
                w: 0.5,
                a: 0.,
            },
            Transform::Logicle {
                t: 1.,
                m: 12.,
                w: 0.,
                a: 0.,
            },
            Transform::Logicle {
                t: 1e20,
                m: 6.,
                w: 3.,
                a: -3.,
            },
        ] {
            let kernel = transform.prepare().unwrap();
            let mut seed = 42u32;
            let values: Vec<_> = (0..16384)
                .map(|_| {
                    seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                    f32::from_bits(seed)
                })
                .collect();
            for edge in [
                -5000f32, -1., -1e-12, -0., 0., 1e-30, 0.1, 1., 155., 100_000.,
            ] {
                let Ok(bound) = kernel.forward(edge as f64) else {
                    continue;
                };
                for (lo, hi) in [
                    (bound, bound + 0.25),
                    (bound - 0.5, bound),
                    (bound.next_down(), bound.next_up()),
                ] {
                    let Some(interval) = Interval::new(&transform, &kernel, lo, hi) else {
                        continue;
                    };
                    for x in [
                        edge,
                        edge.next_up(),
                        edge.next_down(),
                        f32::INFINITY,
                        f32::NEG_INFINITY,
                        f32::NAN,
                    ]
                    .into_iter()
                    .chain(values.iter().copied())
                    {
                        let reference = kernel.forward(x as f64).is_ok_and(|v| v >= lo && v <= hi);
                        assert_eq!(
                            interval.contains(x),
                            reference,
                            "{transform:?} {lo} {hi} {x}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn shared_bounds_keep_joint_validity_and_sparse_row_order() {
        let linear = Transform::Linear;
        let log = Transform::Log10;
        let l = linear.prepare().unwrap();
        let k = log.prepare().unwrap();
        let mut cache = Extents::default();
        let xs = [-1., 3., 11., 0., 8.];
        let ys = [1., 10., 3., 7., 4.];
        let x = (&linear, &l, xs.as_slice());
        let xlog = (&log, &k, xs.as_slice());
        let y = (&log, &k, ys.as_slice());
        assert_eq!(cache.full(0, 1, x, y), extent(x, Some(y), None));
        assert_eq!(cache.full(1, 0, y, x), extent(y, Some(x), None));
        assert!(cache.full(0, 1, xlog, y).is_none());
        let bad = [1., 10., f32::NAN, 7., 4.];
        let z = (&linear, &l, bad.as_slice());
        assert!(cache.full(0, 2, x, z).is_none());
        let mask = [true, false, true, false, true];
        assert_eq!(extent_rows(xlog, Some(z), [0, 2, 4].into_iter()),
            extent(xlog, Some(z), Some(&mask)));
    }

    #[test]
    fn bounds_and_histogram_match_projecting_every_observation() {
        let logicle = Transform::Logicle {
            t: 262144.,
            m: 4.5,
            w: 0.5,
            a: 0.,
        };
        for t in [
            logicle,
            Transform::Asinh { cofactor: 150. },
            Transform::Log10,
        ] {
            let k = t.prepare().unwrap();
            let y = Transform::Log10;
            let ky = y.prepare().unwrap();
            let lo = -0.25;
            let hi = 1.25;
            let w = (hi - lo) / 128.;
            let cuts = HistogramCuts::new(&t, &k, lo, hi).unwrap();
            let mut xs = vec![f32::NAN, f32::NEG_INFINITY, f32::INFINITY, -0., 0.];
            for i in 0..=128 {
                let raw = k.inverse(lo + w * (i as f64)).unwrap() as f32;
                xs.extend([raw, raw.next_up(), raw.next_down()]);
            }
            xs.extend((0..20000).map(|i| (i as f32 - 10000.) * 12.345));
            let ys: Vec<_> = (0..xs.len()).map(|i| (i % 17) as f32 - 6.).collect();
            let mask: Vec<_> = (0..xs.len()).map(|i| i % 5 != 0).collect();
            let mut expected = [
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
            ];
            let mut n = 0;
            for (i, &x) in xs.iter().enumerate() {
                let display = k.forward(x as f64);
                assert_eq!(display.is_ok(), accepts(&t, x));
                if let Ok(a) = display {
                    let bin = if a < lo {
                        Err(Position::Below)
                    } else if a > hi {
                        Err(Position::Above)
                    } else {
                        Ok((((a - lo) / w) as usize).min(127))
                    };
                    if let Some(actual) = cuts.classify(x) {
                        assert_eq!(actual, bin);
                        assert_eq!(cuts.bin(x), Some(bin.unwrap_or(128)));
                    }
                    if mask[i] {
                        if let Ok(b) = ky.forward(ys[i] as f64) {
                            expected[0] = expected[0].min(a);
                            expected[1] = expected[1].max(a);
                            expected[2] = expected[2].min(b);
                            expected[3] = expected[3].max(b);
                            n += 1;
                        }
                    }
                }
            }
            assert_eq!(
                extent((&t, &k, &xs), Some((&y, &ky, &ys)), Some(&mask)),
                Some((expected, n))
            );
        }
    }
}
