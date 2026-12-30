//! Independent numerical implementation. Mixing matrices use detector rows and source columns.
use nalgebra::DMatrix;
use serde::{Deserialize, Serialize};

/// Recover a raw inclusive gate boundary without drifting from an exactly
/// represented f32 observation. Arbitrary between-event f64 thresholds stay f64.
pub(crate) fn raw_gate_boundary(transform: &Transform, coordinate: f64) -> Result<f64, String> {
    let raw = transform.inverse(coordinate)?;
    let observation = (raw as f32) as f64;
    if observation.is_finite()
        && transform
            .forward(observation)
            .is_ok_and(|v| v == coordinate)
    {
        Ok(observation)
    } else {
        Ok(raw)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Transform {
    #[default]
    Linear,
    Log10,
    Asinh {
        cofactor: f64,
    },
    Logicle {
        t: f64,
        w: f64,
        m: f64,
        a: f64,
    },
}

impl Transform {
    pub fn validate(&self) -> Result<(), String> {
        match *self {
            Self::Asinh { cofactor } if !cofactor.is_finite() || cofactor <= 0.0 => {
                Err("asinh cofactor must be finite and positive".into())
            }
            Self::Logicle { t, w, m, a } => Logicle::new(t, w, m, a).map(|_| ()),
            _ => Ok(()),
        }
    }
    pub fn forward(&self, value: f64) -> Result<f64, String> {
        self.prepare()?.forward(value)
    }
    pub fn inverse(&self, value: f64) -> Result<f64, String> {
        self.prepare()?.inverse(value)
    }
    pub fn prepare(&self) -> Result<PreparedTransform, String> {
        let kernel = match *self {
            Self::Linear => TransformKernel::Linear,
            Self::Log10 => TransformKernel::Log10,
            Self::Asinh { cofactor } => {
                self.validate()?;
                TransformKernel::Asinh(cofactor)
            }
            Self::Logicle { t, w, m, a } => TransformKernel::Logicle(Logicle::new(t, w, m, a)?),
        };
        Ok(PreparedTransform { kernel })
    }
    /// Prepare parameters once before processing a column (especially Logicle).
    pub fn forward_column(&self, values: &[f32]) -> Result<Vec<f64>, String> {
        let prepared = self.prepare()?;
        values.iter().map(|&v| prepared.forward(v as f64)).collect()
    }
}

#[derive(Debug, Clone)]
pub struct PreparedTransform {
    kernel: TransformKernel,
}
#[derive(Debug, Clone)]
enum TransformKernel {
    Linear,
    Log10,
    Asinh(f64),
    Logicle(Logicle),
}
impl PreparedTransform {
    pub fn forward(&self, value: f64) -> Result<f64, String> {
        if !value.is_finite() {
            return Err("transform input must be finite".into());
        }
        let result = match &self.kernel {
            TransformKernel::Linear => value,
            TransformKernel::Log10 if value > 0.0 => value.log10(),
            TransformKernel::Log10 => return Err("log10 requires positive values".into()),
            TransformKernel::Asinh(cofactor) => (value / cofactor).asinh(),
            TransformKernel::Logicle(logicle) => logicle.forward(value),
        };
        finite(result)
    }
    pub fn inverse(&self, value: f64) -> Result<f64, String> {
        if !value.is_finite() {
            return Err("transform input must be finite".into());
        }
        finite(match &self.kernel {
            TransformKernel::Linear => value,
            TransformKernel::Log10 => 10.0_f64.powf(value),
            TransformKernel::Asinh(cofactor) => value.sinh() * cofactor,
            TransformKernel::Logicle(logicle) => logicle.inverse(value),
        })
    }
}
fn finite(v: f64) -> Result<f64, String> {
    if v.is_finite() {
        Ok(v)
    } else {
        Err("numerical result overflowed".into())
    }
}

// Moore & Parks (2012), normalized display coordinates. The modified
// biexponential is evaluated with expm1 around its zero to avoid cancellation.
#[derive(Debug, Clone)]
struct Logicle {
    b: f64,
    d: f64,
    x1: f64,
    positive: f64,
    negative: f64,
}
impl Logicle {
    fn new(t: f64, w: f64, m: f64, a: f64) -> Result<Self, String> {
        if ![t, w, m, a].iter().all(|x| x.is_finite())
            || t <= 0.0
            || m <= 0.0
            || w < 0.0
            || w > m / 2.0
            || a < -w
            || a > m - 2.0 * w
            || m + a > 100.0
        {
            return Err("Logicle requires T>0, M>0, 0<=W<=M/2, -W<=A<=M-2W, M+A<=100".into());
        }
        let width = w / (m + a);
        let x1 = (a + w) / (m + a);
        let x0 = (a + 2.0 * w) / (m + a);
        let b = (m + a) * std::f64::consts::LN_10;
        let mut lo = 0.0;
        let mut hi = b;
        for _ in 0..100 {
            let d = (lo + hi) / 2.0;
            if 2.0 * (d / b).ln() + width * (b + d) > 0.0 {
                hi = d;
            } else {
                lo = d;
            }
        }
        let d = (lo + hi) / 2.0;
        let ratio = (x0 * (b + d)).exp();
        let pa = (b * x1).exp();
        let na = ratio * (-d * x1).exp();
        let denominator = pa * (b * (1.0 - x1)).exp_m1() - na * (-d * (1.0 - x1)).exp_m1();
        let coefficient = t / denominator;
        let result = Self {
            b,
            d,
            x1,
            positive: coefficient * pa,
            negative: coefficient * na,
        };
        if !result.positive.is_finite() || !result.negative.is_finite() || result.positive <= 0.0 {
            return Err("Logicle parameters exceed numerical range".into());
        }
        Ok(result)
    }
    fn inverse(&self, scaled: f64) -> f64 {
        let delta = scaled - self.x1;
        let u = delta.abs();
        (self.positive * (self.b * u).exp_m1() - self.negative * (-self.d * u).exp_m1())
            .copysign(delta)
    }
    fn forward(&self, value: f64) -> f64 {
        if value == 0.0 {
            return self.x1;
        }
        if value < 0.0 {
            return 2.0 * self.x1 - self.forward(-value);
        }
        let mut lo = self.x1;
        let mut hi = self.x1 + 1.0;
        while self.inverse(hi) < value {
            hi = self.x1 + 2.0 * (hi - self.x1);
        }
        // Bracketed Newton converges rapidly but cannot leave the safe bracket.
        let mut x = (lo + hi) / 2.0;
        for _ in 0..100 {
            let y = self.inverse(x);
            if y < value {
                lo = x;
            } else {
                hi = x;
            }
            let u = x - self.x1;
            let derivative = self.positive * self.b * (self.b * u).exp()
                + self.negative * self.d * (-self.d * u).exp();
            let candidate = x - (y - value) / derivative;
            let next = if candidate > lo && candidate < hi {
                candidate
            } else {
                (lo + hi) / 2.0
            };
            if next == x || hi - lo < 4.0 * f64::EPSILON * (1.0 + x.abs()) {
                return next;
            }
            x = next;
        }
        x
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MatrixDiagnostics {
    pub rank: usize,
    pub rows: usize,
    pub columns: usize,
    pub condition_number: f64,
    pub residual_rms: f64,
    pub warnings: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UnmixResult {
    pub columns: Vec<Vec<f32>>,
    pub diagnostics: MatrixDiagnostics,
}

/// Recovered native default spectral weighting rule, applied to ONE measured
/// detector vector. Returns row multipliers, NOT the inverse-variance weights
/// accepted by `unmix`; square them before that API. Negative signals use zero
/// only for weighting, and remain unchanged in the measured data.
pub fn native_default_row_weights(detector_event: &[f64]) -> Result<Vec<f64>, String> {
    if detector_event.is_empty() || detector_event.iter().any(|v| !v.is_finite()) {
        return Err("native weighting requires a nonempty finite detector vector".into());
    }
    Ok(detector_event
        .iter()
        .map(|&v| {
            let positive = v.max(0.0);
            1.0 / (positive.sqrt() + 0.02 * positive + 40.0)
        })
        .collect())
}

pub fn compensate(columns: &[Vec<f32>], mixing: &[Vec<f64>]) -> Result<UnmixResult, String> {
    if mixing.is_empty() || mixing.iter().any(|r| r.len() != mixing.len()) {
        return Err("compensation requires a square mixing matrix".into());
    }
    unmix(columns, mixing, None)
}

/// Solve y=A*x. `columns` are detector data; matrix A is detector × source.
/// Optional weights are positive inverse variances, minimizing sum(w*(A*x-y)^2).
/// No non-negativity constraint, clipping, background subtraction or implicit scaling.
pub fn unmix(
    columns: &[Vec<f32>],
    mixing: &[Vec<f64>],
    weights: Option<&[f64]>,
) -> Result<UnmixResult, String> {
    let rows = mixing.len();
    let sources = mixing.first().map_or(0, Vec::len);
    if rows > 1024 || sources > 1024 {
        return Err("mixing supports at most 1024 detector/source channels".into());
    }
    if rows == 0 || sources == 0 || rows < sources || columns.len() != rows {
        return Err(
            "mixing must have detector rows >= source columns, matching input channels".into(),
        );
    }
    if mixing
        .iter()
        .any(|r| r.len() != sources || r.iter().any(|v| !v.is_finite()))
    {
        return Err("mixing matrix must be rectangular and finite".into());
    }
    let events = columns[0].len();
    if columns
        .iter()
        .any(|c| c.len() != events || c.iter().any(|v| !v.is_finite()))
    {
        return Err("detector columns must have identical lengths and finite values".into());
    }
    let (operator, mut diagnostics) = prepare_operator(mixing, weights)?;
    // A small quick-compensation change commonly leaves most entries exactly
    // zero. Preserve SVD coefficients (including tiny nonzero terms) and
    // summation order. Dense and non-finite inputs retain the original path.
    let sparse = events >= 4096
        && rows >= 4
        && rows == sources
        && weights.is_none()
        && operator.iter().filter(|&&k| k != 0.).count() * 2 <= rows * sources;
    let terms = |row: usize, inverse: bool| {
        (0..rows)
            .filter_map(|col| {
                let k = if inverse {
                    operator[(row, col)]
                } else {
                    mixing[row][col]
                };
                (k != 0.).then_some((col, k))
            })
            .collect::<Vec<_>>()
    };
    let sparse_rows = sparse.then(|| {
        (0..rows)
            .map(|i| (terms(i, true), terms(i, false)))
            .collect::<Vec<_>>()
    });
    let mut output = vec![vec![0.0_f32; events]; sources];
    let mut residual_sum = 0.0;
    let mut values = vec![0.0; sources];
    for event in 0..events {
        for s in 0..sources {
            let dense = || {
                (0..rows)
                    .map(|r| operator[(s, r)] * columns[r][event] as f64)
                    .sum::<f64>()
            };
            let value = if let Some(terms) = &sparse_rows {
                let v = terms[s]
                    .0
                    .iter()
                    .map(|&(i, k)| k * columns[i][event] as f64)
                    .sum::<f64>();
                // Zero products can affect the sign bit of an exact zero.
                if v == 0. {
                    dense()
                } else {
                    v
                }
            } else {
                dense()
            };
            if !value.is_finite() || value.abs() > f32::MAX as f64 {
                return Err("unmixed result exceeds float32 range".into());
            }
            values[s] = value;
            output[s][event] = value as f32;
        }
        for r in 0..rows {
            let predicted = if let Some(terms) = &sparse_rows {
                terms[r].1.iter().map(|&(i, k)| k * values[i]).sum::<f64>()
            } else {
                (0..sources).map(|s| mixing[r][s] * values[s]).sum::<f64>()
            };
            residual_sum += (predicted - columns[r][event] as f64).powi(2);
        }
    }
    let residual_rms = if events == 0 {
        0.0
    } else {
        (residual_sum / (events as f64 * rows as f64)).sqrt()
    };
    if !residual_rms.is_finite() {
        return Err("residual diagnostic overflowed".into());
    }
    diagnostics.residual_rms = residual_rms;
    Ok(UnmixResult {
        columns: output,
        diagnostics,
    })
}

// Shared by the full diagnostic solve and the ordinary working layer. Both
// paths use the same SVD, rank tolerance, weighting and conditioning checks.
fn prepare_operator(
    mixing: &[Vec<f64>],
    weights: Option<&[f64]>,
) -> Result<(DMatrix<f64>, MatrixDiagnostics), String> {
    let rows = mixing.len();
    let sources = mixing[0].len();
    let scale = if let Some(weights) = weights {
        if weights.len() != rows || weights.iter().any(|v| !v.is_finite() || *v <= 0.0) {
            return Err("weights must be finite, positive and match detector rows".into());
        }
        weights.iter().map(|v| v.sqrt()).collect::<Vec<_>>()
    } else {
        vec![1.0; rows]
    };
    let matrix = DMatrix::from_fn(rows, sources, |r, c| mixing[r][c] * scale[r]);
    if matrix.iter().any(|v| !v.is_finite()) {
        return Err("weighted matrix overflow".into());
    }
    let svd = matrix.svd(true, true);
    let largest = svd.singular_values.iter().copied().fold(0.0, f64::max);
    let tolerance = largest * rows.max(sources) as f64 * f64::EPSILON;
    let rank = svd
        .singular_values
        .iter()
        .filter(|v| **v > tolerance)
        .count();
    if rank < sources {
        return Err(format!(
            "rank-deficient mixing matrix: rank {rank}/{sources}"
        ));
    }
    let smallest = svd
        .singular_values
        .iter()
        .copied()
        .fold(f64::INFINITY, f64::min);
    let condition_number = largest / smallest;
    if !condition_number.is_finite() || condition_number > 1e12 {
        return Err("mixing matrix is too ill-conditioned (>1e12)".into());
    }
    let mut warnings = Vec::new();
    if condition_number > 1e6 {
        warnings.push("condition number >1e6: results may amplify measurement noise".into());
    }
    let inverse = svd.pseudo_inverse(tolerance).map_err(|e| e.to_string())?;
    let operator = DMatrix::from_fn(sources, rows, |s, r| inverse[(s, r)] * scale[r]);
    Ok((
        operator,
        MatrixDiagnostics {
            rank,
            rows,
            columns: sources,
            condition_number,
            residual_rms: 0.,
            warnings,
        },
    ))
}

/// Apply an already validated ordinary matrix to borrowed detector columns.
/// The working layer consumes values and warnings only. Public diagnostic
/// solves still compute the complete residual in the original event order.
pub(crate) fn compensate_working(
    columns: &[&[f32]],
    mixing: &[Vec<f64>],
) -> Result<(Vec<Vec<f32>>, Vec<String>), String> {
    // Up to 1024 terms, each at most 1e100 * f32::MAX, over <= 1e8
    // observations: the sum of squared residuals is below 1e292. For
    // larger coefficients keep the diagnostic overflow check as well.
    if mixing.iter().flatten().any(|k| k.abs() > 1e100) {
        let owned: Vec<_> = columns.iter().map(|c| c.to_vec()).collect();
        let result = compensate(&owned, mixing)?;
        return Ok((result.columns, result.diagnostics.warnings));
    }
    if columns
        .iter()
        .any(|column| column.iter().any(|v| !v.is_finite()))
    {
        return Err("detector columns must have identical lengths and finite values".into());
    }
    let (operator, diagnostics) = prepare_operator(mixing, None)?;
    let events = columns[0].len();
    let mut output = Vec::with_capacity(columns.len());
    // A first slider edit creates exactly two detector columns. Write each
    // row in one contiguous pass, including both zero coefficients and tiny
    // nonzero SVD terms. Adding the two products in detector order retains
    // the signed zero of the dense solve without a second per-event branch.
    if let [x, y] = columns {
        for row in 0..2 {
            let (a, b) = (operator[(row, 0)], operator[(row, 1)]);
            let mut overflow = false;
            let values = x.iter().zip(*y).map(|(&x, &y)| {
                let sum = a * x as f64 + b * y as f64;
                overflow |= !sum.is_finite() || sum.abs() > f32::MAX as f64;
                sum as f32
            }).collect();
            if overflow {
                return Err("unmixed result exceeds float32 range".into());
            }
            output.push(values);
        }
        return Ok((output, diagnostics.warnings));
    }
    // Block over independent events so the inner loop streams contiguous
    // values. Retain detector order and every nonzero coefficient, however
    // small. Exact zeros need the dense dot product to preserve signed zero.
    let mut block = [0.0_f64; 512];
    for row in 0..columns.len() {
        let terms: Vec<_> = columns
            .iter()
            .enumerate()
            .filter_map(|(i, &column)| {
                let k = operator[(row, i)];
                (k != 0.).then_some((k, column))
            })
            .collect();
        // Skipped zero products can change the sign of a zero input. Only
        // copy an exact identity row when every observation is nonzero.
        if let [(1., column)] = terms.as_slice() {
            if !column.contains(&0.) {
                output.push(column.to_vec());
                continue;
            }
        }
        let mut values = Vec::with_capacity(events);
        for start in (0..events).step_by(block.len()) {
            let len = (events - start).min(block.len());
            let sums = &mut block[..len];
            sums.fill(-0.);
            for &(k, column) in &terms {
                for (sum, &v) in sums.iter_mut().zip(&column[start..start + len]) {
                    *sum += k * v as f64;
                }
            }
            for (offset, &sum) in sums.iter().enumerate() {
                let value = if sum == 0. {
                    columns
                        .iter()
                        .enumerate()
                        .map(|(i, c)| operator[(row, i)] * c[start + offset] as f64)
                        .sum::<f64>()
                } else {
                    sum
                };
                if !value.is_finite() || value.abs() > f32::MAX as f64 {
                    return Err("unmixed result exceeds float32 range".into());
                }
                values.push(value as f32);
            }
        }
        output.push(values);
    }
    Ok((output, diagnostics.warnings))
}

#[test]
fn sparse_quick_matches_dense_with_signed_zero_and_tiny_terms() {
    for n in [4, 12, 14] {
        let mut matrix = vec![vec![0.; n]; n];
        for (i, row) in matrix.iter_mut().enumerate() {
            row[i] = 1.;
        }
        matrix[1][0] = 0.0325;
        matrix[3][2] = 1e-15;
        let columns = (0..n)
            .map(|i| {
                (0..8192)
                    .map(|j| match j % 4 {
                        0 => -0.0,
                        1 => 0.0,
                        2 => (i * j) as f32 * 0.41,
                        _ => -(j as f32),
                    })
                    .collect::<Vec<_>>()
            })
            .collect::<Vec<_>>();
        let sparse = compensate(&columns, &matrix).unwrap();
        let dense = unmix(&columns, &matrix, Some(&vec![1.; n])).unwrap();
        assert_eq!(
            sparse.diagnostics.residual_rms.to_bits(),
            dense.diagnostics.residual_rms.to_bits()
        );
        for (a, b) in sparse
            .columns
            .iter()
            .flatten()
            .zip(dense.columns.iter().flatten())
        {
            assert_eq!(a.to_bits(), b.to_bits());
        }
    }
}
