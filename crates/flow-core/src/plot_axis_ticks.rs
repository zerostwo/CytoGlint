//! Raw measurement labels and transformed positions for ordinary plot axes.
//! Candidate policies follow retained PlotAxis/PlotCtrl static observations;
//! text layout belongs to the platform renderer. No event or gate is changed.
use crate::numerics::Transform;
use serde::Serialize;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct AxisTick {
    pub value: f64,
    pub position: f64,
    pub major: bool,
}

const MAX_CANDIDATES: usize = 2048;

/// `bounds` are display coordinates, not raw values. `count` is three for a
/// compact chart or five otherwise. Invalid/overflowing label domains are empty
/// rather than being mislabelled with display-coordinate numbers.
pub fn ticks(transform: &Transform, bounds: [f64; 2], count: usize) -> Vec<AxisTick> {
    let [lo, hi] = bounds;
    if !lo.is_finite() || !hi.is_finite() || lo >= hi || count == 0 {
        return Vec::new();
    }
    let Ok(prepared) = transform.prepare() else {
        return Vec::new();
    };
    let (Ok(minimum), Ok(maximum)) = (prepared.inverse(lo), prepared.inverse(hi)) else {
        return Vec::new();
    };
    // A finite inverse can still underflow or lose the entire raw interval.
    // In particular, zero cannot label a logarithmic measurement axis.
    if minimum >= maximum || matches!(transform, Transform::Log10) && minimum <= 0. {
        return Vec::new();
    }
    let mut majors = vec![(minimum, lo), (maximum, hi)];
    let mut minors = Vec::new();
    let position = |value| prepared.forward(value).ok().map(|p| (value, p));
    match *transform {
        Transform::Linear => {
            let step = linear_interval(minimum, maximum, count);
            if step.is_finite() && step > 0. {
                append_grid(&mut majors, minimum, maximum, step, &position);
                append_grid(&mut minors, minimum, maximum, step / 5., &position);
            }
        }
        Transform::Log10 | Transform::Logicle { .. } => {
            // The native source uses decade-like Logicle units; our normalized
            // coordinates span 0..1. General A extends the existing histogram
            // mapping; only source-derived A=0 is vendor-grounded.
            let (scale, offset) = match *transform {
                Transform::Logicle { m, a, .. } => (m + a, a),
                _ => (1., 0.),
            };
            let view_min = lo * scale - offset;
            let view_max = hi * scale - offset;
            let span = view_max - view_min;
            if span >= 1. {
                let start = if minimum == 0. {
                    0.
                } else if minimum > 0. {
                    minimum.log10().floor()
                } else {
                    -(-minimum).log10().ceil()
                };
                for i in 0..MAX_CANDIDATES {
                    let exponent = start + i as f64;
                    let value = if minimum <= 0. && exponent < 0. {
                        -10_f64.powf(-exponent)
                    } else {
                        10_f64.powf(exponent)
                    };
                    if !value.is_finite() || value > maximum || value > i32::MAX as f64 {
                        break;
                    }
                    if value >= minimum {
                        if let Some(candidate) = position(value) {
                            majors.push(candidate);
                        }
                    }
                }
                // Source minor marks are multiples of preceding major values;
                // include the explicit near-zero integers as a separate set.
                let mut values: Vec<_> = majors.iter().map(|p| p.0).collect();
                if minimum < 0. && maximum > 0. {
                    values.push(0.);
                }
                values.sort_by(f64::total_cmp);
                values.dedup();
                for i in 1..values.len() {
                    let base = if i == 1 {
                        values[i] / 10.
                    } else {
                        values[i - 1]
                    };
                    for multiple in 1..10 {
                        let value = base * multiple as f64;
                        if value >= minimum && value <= maximum {
                            if let Some(candidate) = position(value) {
                                minors.push(candidate);
                            }
                        }
                    }
                }
                for value in -10..=1 {
                    let value = value as f64;
                    if value > minimum && value < maximum {
                        if let Some(candidate) = position(value) {
                            minors.push(candidate);
                        }
                    }
                }
            } else {
                let step = if span >= 0.2 { 0.2 } else { 0.05 };
                let inverse_position = |view: f64| {
                    let p = (view + offset) / scale;
                    prepared.inverse(p).ok().map(|raw| (raw, p))
                };
                append_grid(&mut majors, view_min, view_max, step, &inverse_position);
            }
            if matches!(transform, Transform::Logicle { .. }) && minimum < 0. && maximum > 0. {
                if let Some(candidate) = position(0.) {
                    majors.push(candidate);
                }
            }
        }
        Transform::Asinh { .. } => {
            // Explicit modern extension: evenly spaced display candidates with
            // inverse-derived raw labels, and zero when visible.
            for i in 1..count.min(32) {
                let p = lo + (hi - lo) * i as f64 / count as f64;
                if let Ok(value) = prepared.inverse(p) {
                    majors.push((value, p));
                }
            }
            if minimum < 0. && maximum > 0. {
                majors.push((0., 0.));
            }
        }
    }
    let mut result: Vec<_> = majors
        .into_iter()
        .map(|(value, position)| AxisTick {
            value,
            position,
            major: true,
        })
        .chain(minors.into_iter().map(|(value, position)| AxisTick {
            value,
            position,
            major: false,
        }))
        .filter(|tick| {
            tick.value.is_finite()
                && tick.position.is_finite()
                && tick.position >= lo
                && tick.position <= hi
        })
        .collect();
    result.sort_by(|a, b| {
        a.position
            .total_cmp(&b.position)
            .then(b.major.cmp(&a.major))
    });
    result.dedup_by(|a, b| a.position == b.position);
    result
}

fn linear_interval(minimum: f64, maximum: f64, count: usize) -> f64 {
    let quotient = (maximum - minimum) / count as f64;
    if !quotient.is_finite() || quotient <= 0. {
        return f64::NAN;
    }
    let power = 10_f64.powf(quotient.log10().trunc());
    let mantissa = (quotient / power + 0.6).trunc();
    let rounded = if [3., 7., 9.].contains(&mantissa) {
        mantissa + 1.
    } else {
        mantissa
    };
    (rounded * power).max(1.)
}

fn append_grid(
    output: &mut Vec<(f64, f64)>,
    lo: f64,
    hi: f64,
    step: f64,
    map: &impl Fn(f64) -> Option<(f64, f64)>,
) {
    if !step.is_finite() || step <= 0. {
        return;
    }
    let first = (lo / step).floor() * step;
    for i in 1..=MAX_CANDIDATES {
        let value = first + i as f64 * step;
        if !value.is_finite() || value > hi {
            break;
        }
        if value >= lo {
            if let Some(candidate) = map(value) {
                output.push(candidate);
            }
        }
    }
}
