//! Independent standard curves. All inversions stay within the supplied calibration range.
use nalgebra::{DMatrix, DVector};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FitMetrics {
    /// Pearson correlation of observations and predictions; not its square.
    pub pearson_r: Option<f64>,
    /// 1 - SSE/SST, which can be negative and is not generally Pearson r squared.
    pub r_squared: Option<f64>,
    pub rmse: f64,
    pub residual_sum_squares: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CalibrationModel {
    Polynomial {
        /// Coefficients in ascending powers of z=(transformed_x-offset)/scale.
        coefficients: Vec<f64>,
        x_offset: f64,
        x_scale: f64,
        log_x: bool,
        log_y: bool,
        x_domain: [f64; 2],
    },
    Logistic {
        parameters: LogisticParameters,
        five_parameter: bool,
        x_domain: [f64; 2],
    },
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CalibrationFit {
    pub model: CalibrationModel,
    /// Metrics evaluated in original response units.
    pub metrics: FitMetrics,
    pub iterations: usize,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct LogisticParameters {
    pub a: f64,
    pub b: f64,
    pub c: f64,
    pub d: f64,
    pub g: f64,
}
impl LogisticParameters {
    pub fn as_array(self) -> [f64; 5] {
        [self.a, self.b, self.c, self.d, self.g]
    }
    fn from_array(p: [f64; 5]) -> Self {
        Self {
            a: p[0],
            b: p[1],
            c: p[2],
            d: p[3],
            g: p[4],
        }
    }
    pub fn validate(&self) -> Result<(), String> {
        if self.as_array().iter().any(|v| !v.is_finite())
            || self.b.abs() < 1e-12
            || self.c <= 0.0
            || self.g <= 0.0
            || self.a == self.d
            || !(self.a - self.d).is_finite()
        {
            Err("Logistic requires finite parameters, A != D, nonzero B, C > 0 and G > 0".into())
        } else {
            Ok(())
        }
    }
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CalibrationWeighting {
    Uniform,
    RelativeResponse,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LogisticFitOptions {
    pub five_parameter: bool,
    pub initial: LogisticParameters,
    /// [A,B,C,D,G]; G is ignored/fixed at 1 for a 4PL fit.
    pub lower: [f64; 5],
    pub upper: [f64; 5],
    pub weighting: CalibrationWeighting,
    pub max_iterations: usize,
    pub tolerance: f64,
}

fn finite(v: f64, context: &str) -> Result<f64, String> {
    if v.is_finite() {
        Ok(v)
    } else {
        Err(format!("{context} overflowed or is undefined"))
    }
}
fn paired(x: &[f64], y: &[f64], min: usize) -> Result<(), String> {
    if x.len() != y.len()
        || x.len() < min
        || x.len() > 100_000
        || x.iter().chain(y).any(|v| !v.is_finite())
    {
        Err(format!("Require {min}..=100000 paired finite observations"))
    } else {
        Ok(())
    }
}
fn domain(x: &[f64]) -> [f64; 2] {
    [
        x.iter().copied().fold(f64::INFINITY, f64::min),
        x.iter().copied().fold(f64::NEG_INFINITY, f64::max),
    ]
}
fn check_domain(d: [f64; 2]) -> Result<(), String> {
    if !d[0].is_finite() || !d[1].is_finite() || d[0] >= d[1] || !(d[1] - d[0]).is_finite() {
        Err("Calibration domain must be finite and increasing".into())
    } else {
        Ok(())
    }
}
fn logged(v: f64, log: bool) -> Result<f64, String> {
    if log {
        if v <= 0.0 {
            Err("Log-scale values must be positive".into())
        } else {
            Ok(v.ln())
        }
    } else {
        finite(v, "Value")
    }
}
fn polynomial(c: &[f64], z: f64) -> f64 {
    c.iter().rev().fold(0.0, |acc, &v| acc * z + v)
}

/// Numerically scaled Pearson r. A constant vector has no defined correlation.
pub fn pearson_r(x: &[f64], y: &[f64]) -> Result<Option<f64>, String> {
    paired(x, y, 2)?;
    let sx = x
        .iter()
        .fold(0.0_f64, |a, v| a.max(v.abs()))
        .max(f64::MIN_POSITIVE);
    let sy = y
        .iter()
        .fold(0.0_f64, |a, v| a.max(v.abs()))
        .max(f64::MIN_POSITIVE);
    let mx = x.iter().map(|v| v / sx).sum::<f64>() / x.len() as f64;
    let my = y.iter().map(|v| v / sy).sum::<f64>() / y.len() as f64;
    let (mut xx, mut yy, mut xy) = (0.0, 0.0, 0.0);
    for (&a, &b) in x.iter().zip(y) {
        let a = a / sx - mx;
        let b = b / sy - my;
        xx += a * a;
        yy += b * b;
        xy += a * b;
    }
    if xx == 0.0 || yy == 0.0 {
        Ok(None)
    } else {
        Ok(Some((xy / xx.sqrt() / yy.sqrt()).clamp(-1.0, 1.0)))
    }
}
pub fn fit_metrics(observed: &[f64], predicted: &[f64]) -> Result<FitMetrics, String> {
    paired(observed, predicted, 2)?;
    let scale = observed
        .iter()
        .chain(predicted)
        .fold(0.0_f64, |a, v| a.max(v.abs()))
        .max(f64::MIN_POSITIVE);
    let mean = observed.iter().map(|v| v / scale).sum::<f64>() / observed.len() as f64;
    let sse = observed
        .iter()
        .zip(predicted)
        .map(|(&a, &b)| (a / scale - b / scale).powi(2))
        .sum::<f64>();
    let sst = observed
        .iter()
        .map(|v| (v / scale - mean).powi(2))
        .sum::<f64>();
    let rms = finite((sse / observed.len() as f64).sqrt() * scale, "RMSE")?;
    let norm = finite(sse.sqrt() * scale, "Residual norm")?;
    let ss = finite(norm * norm, "Residual sum of squares")?;
    let r_squared = if sst == 0.0 {
        None
    } else {
        Some(finite(1.0 - sse / sst, "R squared")?)
    };
    Ok(FitMetrics {
        pearson_r: pearson_r(observed, predicted)?,
        r_squared,
        rmse: rms,
        residual_sum_squares: ss,
    })
}

impl CalibrationModel {
    pub fn x_domain(&self) -> [f64; 2] {
        match self {
            Self::Polynomial { x_domain, .. } | Self::Logistic { x_domain, .. } => *x_domain,
        }
    }
    fn validate(&self) -> Result<(), String> {
        check_domain(self.x_domain())?;
        match self {
            Self::Polynomial {
                coefficients,
                x_offset,
                x_scale,
                log_x,
                log_y: _,
                x_domain,
            } => {
                if !(2..=4).contains(&coefficients.len())
                    || coefficients.iter().any(|v| !v.is_finite())
                    || !x_offset.is_finite()
                    || !x_scale.is_finite()
                    || *x_scale <= 0.0
                    || (*log_x && x_domain[0] <= 0.0)
                {
                    return Err("Invalid polynomial calibration".into());
                }
            }
            Self::Logistic {
                parameters,
                five_parameter,
                x_domain,
            } => {
                parameters.validate()?;
                if x_domain[0] <= 0.0 || (!five_parameter && parameters.g != 1.0) {
                    return Err(
                        "4PL requires G=1 and all logistic concentrations must be positive".into(),
                    );
                }
            }
        }
        Ok(())
    }
    pub fn evaluate(&self, x: f64) -> Result<f64, String> {
        self.validate()?;
        let d = self.x_domain();
        if !x.is_finite() || x < d[0] || x > d[1] {
            return Err("Concentration lies outside calibrated domain".into());
        }
        self.evaluate_unchecked(x)
    }
    fn evaluate_unchecked(&self, x: f64) -> Result<f64, String> {
        match self {
            Self::Polynomial {
                coefficients,
                x_offset,
                x_scale,
                log_x,
                log_y,
                ..
            } => {
                let z = (logged(x, *log_x)? - *x_offset) / *x_scale;
                let y = finite(polynomial(coefficients, z), "Polynomial response")?;
                if *log_y {
                    let value = finite(y.exp(), "Exponentiated response")?;
                    if value == 0.0 {
                        Err("Exponentiated response underflowed".into())
                    } else {
                        Ok(value)
                    }
                } else {
                    Ok(y)
                }
            }
            Self::Logistic { parameters, .. } => logistic_value(x, parameters),
        }
    }
    /// Rejects non-monotonic polynomials; no arbitrary branch selection or extrapolation.
    pub fn inverse(&self, y: f64) -> Result<f64, String> {
        self.validate()?;
        if !y.is_finite() {
            return Err("Response must be finite".into());
        }
        let d = self.x_domain();
        if let Self::Polynomial {
            coefficients,
            x_offset,
            x_scale,
            log_x,
            ..
        } = self
        {
            let lo = (logged(d[0], *log_x)? - *x_offset) / *x_scale;
            let hi = (logged(d[1], *log_x)? - *x_offset) / *x_scale;
            let derivative = |z: f64| {
                coefficients
                    .iter()
                    .enumerate()
                    .skip(1)
                    .rev()
                    .fold(0.0, |a, (i, c)| a * z + i as f64 * c)
            };
            let mut derivatives = vec![derivative(lo), derivative(hi)];
            if coefficients.len() == 4 && coefficients[3] != 0.0 {
                let vertex = -coefficients[2] / (3.0 * coefficients[3]);
                if vertex > lo && vertex < hi {
                    derivatives.push(derivative(vertex));
                }
            }
            let min = derivatives.iter().copied().fold(f64::INFINITY, f64::min);
            let max = derivatives
                .iter()
                .copied()
                .fold(f64::NEG_INFINITY, f64::max);
            if (min < 0.0 && max > 0.0) || (min == 0.0 && max == 0.0) {
                return Err("Polynomial is not uniquely monotonic over calibration domain".into());
            }
        }
        let a = self.evaluate_unchecked(d[0])?;
        let b = self.evaluate_unchecked(d[1])?;
        if a == b {
            return Err("Calibration response is flat over its domain".into());
        }
        if y < a.min(b) || y > a.max(b) {
            return Err(
                "Response lies outside calibrated domain; extrapolation is disabled".into(),
            );
        }
        if y == a {
            return Ok(d[0]);
        }
        if y == b {
            return Ok(d[1]);
        }
        // Solve in log concentration when the domain is strictly positive and spans orders
        // of magnitude; bisection avoids unstable closed-form polynomial/logistic branches.
        let log_space = d[0] > 0.0;
        let (mut lo, mut hi) = if log_space {
            (d[0].ln(), d[1].ln())
        } else {
            (d[0], d[1])
        };
        let increasing = b > a;
        for _ in 0..120 {
            let mid = lo + (hi - lo) * 0.5;
            if mid == lo || mid == hi {
                break;
            }
            let x = if log_space { mid.exp() } else { mid };
            let response = self.evaluate_unchecked(x)?;
            if (response < y) == increasing {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let mid = lo + (hi - lo) * 0.5;
        finite(
            if log_space { mid.exp() } else { mid },
            "Inverse concentration",
        )
    }
}

/// Unweighted least squares in chosen transformed coordinates; natural-log scale
/// is equivalent to log10 for the represented fitted polynomial family.
pub fn fit_polynomial(
    x: &[f64],
    y: &[f64],
    degree: u8,
    log_x: bool,
    log_y: bool,
) -> Result<CalibrationFit, String> {
    if !(1..=3).contains(&degree) {
        return Err(
            "Only linear, quadratic and cubic models are supported; spline is not implemented"
                .into(),
        );
    }
    let columns = degree as usize + 1;
    paired(x, y, columns)?;
    let x_domain = domain(x);
    check_domain(x_domain)?;
    let tx = x
        .iter()
        .map(|&v| logged(v, log_x))
        .collect::<Result<Vec<_>, _>>()?;
    let ty = y
        .iter()
        .map(|&v| logged(v, log_y))
        .collect::<Result<Vec<_>, _>>()?;
    let d = domain(&tx);
    let width = finite(d[1] - d[0], "Transformed x span")?;
    if width <= 0.0 {
        return Err("Insufficient distinct concentrations".into());
    }
    let offset = d[0] + width * 0.5;
    let scale = width * 0.5;
    if scale == 0.0 {
        return Err("Concentration span underflowed".into());
    }
    let matrix = DMatrix::from_fn(x.len(), columns, |i, j| {
        ((tx[i] - offset) / scale).powi(j as i32)
    });
    let svd = matrix.svd(true, true);
    let largest = svd.singular_values.iter().copied().fold(0.0, f64::max);
    if svd.singular_values.iter().any(|s| *s <= largest * 1e-12) {
        return Err("Polynomial calibration is rank deficient".into());
    }
    let coefficients = svd
        .solve(&DVector::from_vec(ty), largest * 1e-12)
        .map_err(|_| "Polynomial solve failed".to_string())?
        .as_slice()
        .to_vec();
    let model = CalibrationModel::Polynomial {
        coefficients,
        x_offset: offset,
        x_scale: scale,
        log_x,
        log_y,
        x_domain,
    };
    let predictions = x
        .iter()
        .map(|&v| model.evaluate(v))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(CalibrationFit {
        model,
        metrics: fit_metrics(y, &predictions)?,
        iterations: 1,
    })
}

/// Generic paired MESF calibration; caller explicitly chooses paired beads.
/// No automatic brightest-five selection, blank correction or vendor thresholds.
pub fn fit_mesf(intensities: &[f64], mesf: &[f64]) -> Result<CalibrationFit, String> {
    fit_polynomial(intensities, mesf, 1, true, true)
}

/// Stable forward 4PL/5PL formula. 4PL is represented with G=1.
pub fn logistic_value(x: f64, p: &LogisticParameters) -> Result<f64, String> {
    p.validate()?;
    if !x.is_finite() || x <= 0.0 {
        return Err("Logistic concentration must be finite and positive".into());
    }
    let z = finite(p.b * (x.ln() - p.c.ln()), "Logistic exponent")?;
    let softplus = if z > 0.0 {
        z + (-z).exp().ln_1p()
    } else {
        z.exp().ln_1p()
    };
    let exponent = p.g * softplus;
    if !exponent.is_finite() {
        return Err("Logistic denominator overflowed".into());
    }
    finite(p.d + (p.a - p.d) * (-exponent).exp(), "Logistic response")
}

pub fn fit_logistic(
    x: &[f64],
    y: &[f64],
    options: &LogisticFitOptions,
) -> Result<CalibrationFit, String> {
    let k = if options.five_parameter { 5 } else { 4 };
    paired(x, y, k + 1)?;
    let x_domain = domain(x);
    check_domain(x_domain)?;
    if x_domain[0] <= 0.0
        || options.max_iterations == 0
        || options.max_iterations > 2000
        || !options.tolerance.is_finite()
        || !(1e-12..=1e-3).contains(&options.tolerance)
    {
        return Err("Logistic fit requires positive concentrations, 1..=2000 iterations and tolerance 1e-12..=1e-3".into());
    }
    options.initial.validate()?;
    let mut initial = options.initial.as_array();
    if !options.five_parameter {
        initial[4] = 1.0;
    }
    let mut widths = [0.0; 5];
    for i in 0..k {
        widths[i] = options.upper[i] - options.lower[i];
        if !options.lower[i].is_finite()
            || !options.upper[i].is_finite()
            || !widths[i].is_finite()
            || widths[i] <= 0.0
            || initial[i] < options.lower[i]
            || initial[i] > options.upper[i]
        {
            return Err(
                "Logistic bounds must be finite, increasing and contain initial parameters".into(),
            );
        }
    }
    if options.lower[2] <= 0.0
        || (options.lower[1] <= 0.0 && options.upper[1] >= 0.0)
        || (options.five_parameter && options.lower[4] <= 0.0)
    {
        return Err("Bounds must keep C/G positive and B strictly on one side of zero".into());
    }
    let y_scale = y.iter().fold(0.0_f64, |a, v| a.max(v.abs())).max(1.0);
    let weights = y
        .iter()
        .map(|&v| match options.weighting {
            CalibrationWeighting::Uniform => Ok(1.0 / y_scale),
            CalibrationWeighting::RelativeResponse => {
                if v == 0.0 {
                    Err("Relative-response weighting is undefined for zero response".to_string())
                } else {
                    finite(1.0 / v.abs(), "Relative weight")
                }
            }
        })
        .collect::<Result<Vec<_>, _>>()?;
    let parameters = |u: &DVector<f64>| {
        let mut p = initial;
        for i in 0..k {
            p[i] = options.lower[i] + u[i] * widths[i];
        }
        LogisticParameters::from_array(p)
    };
    let residual = |u: &DVector<f64>| -> Result<DVector<f64>, String> {
        let p = parameters(u);
        let values = x
            .iter()
            .zip(y)
            .zip(&weights)
            .map(|((&xx, &yy), &w)| finite((logistic_value(xx, &p)? - yy) * w, "Weighted residual"))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(DVector::from_vec(values))
    };
    let jacobian = |u: &DVector<f64>| -> Result<DMatrix<f64>, String> {
        let mut j = DMatrix::zeros(x.len(), k);
        for p in 0..k {
            let mut hi = u.clone();
            let mut lo = u.clone();
            hi[p] = (u[p] + 1e-5).min(1.0);
            lo[p] = (u[p] - 1e-5).max(0.0);
            let denom = hi[p] - lo[p];
            let difference = (residual(&hi)? - residual(&lo)?) / denom;
            if difference.iter().any(|v| !v.is_finite()) {
                return Err("Logistic Jacobian overflowed".into());
            }
            j.set_column(p, &difference);
        }
        Ok(j)
    };
    let mut u = DVector::from_iterator(
        k,
        (0..k).map(|i| (initial[i] - options.lower[i]) / widths[i]),
    );
    let mut r = residual(&u)?;
    let mut cost = finite(r.norm_squared(), "Fit loss")?;
    let mut lambda = 1e-3;
    let mut iterations = 0;
    let mut converged = false;
    for iteration in 0..options.max_iterations {
        iterations = iteration + 1;
        let j = jacobian(&u)?;
        let gradient = j.transpose() * &r;
        if gradient.iter().any(|v| !v.is_finite()) {
            return Err("Logistic gradient overflowed".into());
        }
        let projected = (0..k)
            .map(|i| {
                let g = gradient[i];
                if (u[i] <= 1e-12 && g > 0.0) || (u[i] >= 1.0 - 1e-12 && g < 0.0) {
                    0.0
                } else {
                    g.abs()
                }
            })
            .fold(0.0, f64::max);
        if cost <= options.tolerance.powi(2) * x.len() as f64
            || projected <= options.tolerance * (1.0 + cost.sqrt())
        {
            converged = true;
            break;
        }
        let mut normal = j.transpose() * j;
        for i in 0..k {
            normal[(i, i)] += lambda * normal[(i, i)].max(1e-12);
        }
        if normal.iter().any(|v| !v.is_finite()) {
            return Err("Logistic normal equations overflowed".into());
        }
        let Some(step) = normal.lu().solve(&(-gradient)) else {
            return Err("Singular logistic optimizer system".into());
        };
        if step.iter().any(|v| !v.is_finite()) {
            return Err("Logistic optimizer step is nonfinite".into());
        }
        let candidate = (&u + step).map(|v| v.clamp(0.0, 1.0));
        match residual(&candidate) {
            Ok(candidate_r) => {
                let candidate_cost = finite(candidate_r.norm_squared(), "Candidate fit loss")?;
                if candidate_cost < cost {
                    u = candidate;
                    r = candidate_r;
                    cost = candidate_cost;
                    lambda = (lambda / 3.0).max(1e-12);
                } else {
                    lambda *= 10.0;
                }
            }
            Err(_) => lambda *= 10.0,
        }
        if !lambda.is_finite() || lambda > 1e18 {
            break;
        }
    }
    if !converged {
        return Err(format!("Logistic fit did not converge in {iterations} iterations; no calibrated result returned"));
    }
    // A low loss alone does not make an unidentifiable parameter vector usable.
    let jacobian = jacobian(&u)?;
    let jacobian_scale = jacobian.iter().fold(0.0_f64, |a, v| a.max(v.abs()));
    if jacobian_scale == 0.0 {
        return Err("Logistic Jacobian has zero rank".into());
    }
    let singular = (jacobian / jacobian_scale)
        .svd(false, false)
        .singular_values;
    let largest = singular.iter().copied().fold(0.0, f64::max);
    if largest == 0.0 || singular.iter().any(|&s| s <= largest * 1e-9) {
        return Err("Logistic parameters are rank deficient or insufficiently identifiable".into());
    }
    let p = parameters(&u);
    p.validate()?;
    let model = CalibrationModel::Logistic {
        parameters: p,
        five_parameter: options.five_parameter,
        x_domain,
    };
    let predictions = x
        .iter()
        .map(|&v| model.evaluate(v))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(CalibrationFit {
        model,
        metrics: fit_metrics(y, &predictions)?,
        iterations,
    })
}
