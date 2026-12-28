//! Offline cell-cycle/proliferation models with explicit convergence and scope.
pub(crate) mod population;
use crate::advanced::{proliferation_indices, ProliferationIndices};
use nalgebra::{DMatrix, DVector};
use serde::{Deserialize, Serialize};

fn gaussian(x: f64, mean: f64, sd: f64) -> f64 {
    (-0.5 * ((x - mean) / sd).powi(2)).exp() / (sd * (2.0 * std::f64::consts::PI).sqrt())
}
/// Normal CDF approximation, absolute error <8e-8; exact at zero.
pub fn normal_cdf(x: f64) -> f64 {
    if x == 0.0 {
        return 0.5;
    }
    if x.is_nan() {
        return f64::NAN;
    }
    let z = x.abs();
    let t = 1.0 / (1.0 + 0.2316419 * z);
    let tail = gaussian(z, 0.0, 1.0)
        * t
        * (0.319381530
            + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    if x < 0.0 {
        tail
    } else {
        1.0 - tail
    }
}
fn inverse_cdf(p: f64) -> f64 {
    let mut low = -10.0;
    let mut high = 10.0;
    for _ in 0..70 {
        let mid = (low + high) / 2.0;
        if normal_cdf(mid) < p {
            low = mid;
        } else {
            high = mid;
        }
    }
    (low + high) / 2.0
}
fn histogram_contract(x: &[f64], counts: &[f64]) -> Result<f64, String> {
    if x.len() < 16
        || x.len() > 2048
        || x.len() != counts.len()
        || x.iter().chain(counts).any(|v| !v.is_finite())
        || counts.iter().any(|v| *v < 0.0)
    {
        return Err(
            "models require 16..=2048 finite equally spaced bins and nonnegative counts".into(),
        );
    }
    let width = x[1] - x[0];
    if width <= 0.0
        || !width.is_finite()
        || x.windows(2)
            .any(|p| ((p[1] - p[0]) - width).abs() > width * 1e-6)
    {
        return Err("bin centres must be equally spaced and increasing".into());
    }
    let total = counts.iter().sum::<f64>();
    if !total.is_finite() || total <= 0.0 {
        return Err("positive finite count total required".into());
    }
    Ok(width)
}

struct Optimization {
    parameters: Vec<f64>,
    converged: bool,
    iterations: usize,
}
fn bounded_fit(
    initial: Vec<f64>,
    lower: &[f64],
    upper: &[f64],
    residual: impl Fn(&[f64]) -> Result<Vec<f64>, String>,
    max_iterations: usize,
    tolerance: f64,
    constrained: bool,
) -> Result<Optimization, String> {
    if initial.len() != lower.len()
        || initial.len() != upper.len()
        || max_iterations == 0
        || max_iterations > 1000
        || !tolerance.is_finite()
        || !(1e-14..=1e-2).contains(&tolerance)
        || initial.iter().enumerate().any(|(i, v)| {
            !v.is_finite()
                || !lower[i].is_finite()
                || !upper[i].is_finite()
                || lower[i] > upper[i]
                || *v < lower[i]
                || *v > upper[i]
        })
    {
        return Err("invalid model optimizer bounds/options".into());
    }
    let checked = |p: &[f64]| -> Result<DVector<f64>, String> {
        let v = residual(p)?;
        if v.is_empty() || v.iter().any(|x| !x.is_finite()) {
            return Err("non-finite or empty model residual".into());
        }
        Ok(DVector::from_vec(v))
    };
    let mut parameters = initial;
    let mut r = checked(&parameters)?;
    let mut objective = r.norm_squared();
    let mut damping = 1e-3;
    let mut iterations = 0;
    let mut converged = false;
    let n = parameters.len();
    for iteration in 0..max_iterations {
        iterations = iteration + 1;
        if objective < tolerance * tolerance {
            converged = true;
            break;
        }
        let mut j = DMatrix::zeros(r.len(), n);
        for col in 0..n {
            if lower[col] == upper[col] {
                continue;
            }
            let h = 1e-5 * (1.0 + parameters[col].abs());
            let mut p = parameters.clone();
            if constrained {
                // Coupled CV, ratio and shape bounds can make one side of a
                // finite difference infeasible. Use both sides where possible,
                // falling back to a one-sided derivative on a boundary.
                let mut evaluate = |delta: f64| {
                    let x = (parameters[col] + delta).clamp(lower[col], upper[col]);
                    if x == parameters[col] {
                        return None;
                    }
                    p[col] = x;
                    checked(&p).ok().map(|y| (x, y))
                };
                let left = evaluate(-h);
                let right = evaluate(h);
                if left.is_none() && right.is_none() {
                    return Err("No feasible step inside peak constraints".into());
                }
                let (lo, a) = left
                    .as_ref()
                    .map(|(t, v)| (*t, v))
                    .unwrap_or((parameters[col], &r));
                let (hi, b) = right
                    .as_ref()
                    .map(|(t, v)| (*t, v))
                    .unwrap_or((parameters[col], &r));
                for row in 0..r.len() {
                    j[(row, col)] = (b[row] - a[row]) / (hi - lo);
                }
                let slope = j.column(col).dot(&r);
                if (parameters[col] == lower[col] && slope > 0.)
                    || (parameters[col] == upper[col] && slope < 0.)
                {
                    j.column_mut(col).fill(0.);
                }
                continue;
            }
            p[col] = (p[col] + h).min(upper[col]);
            if p[col] == parameters[col] {
                p[col] = (p[col] - h).max(lower[col]);
            }
            if let Ok(r2) = checked(&p) {
                if r2.len() != r.len() {
                    return Err("model residual changed length".into());
                }
                let h = p[col] - parameters[col];
                if h != 0.0 {
                    for row in 0..r.len() {
                        j[(row, col)] = (r2[row] - r[row]) / h;
                    }
                }
            }
        }
        let gradient = j.transpose() * &r;
        if gradient.amax() < tolerance {
            converged = true;
            break;
        }
        let mut hessian = j.transpose() * j;
        for i in 0..n {
            hessian[(i, i)] += damping * (hessian[(i, i)].abs() + 1.0);
        }
        let Some(step) = hessian.lu().solve(&(-gradient)) else {
            damping *= 10.0;
            continue;
        };
        let proposal = (0..n)
            .map(|i| (parameters[i] + step[i]).clamp(lower[i], upper[i]))
            .collect::<Vec<_>>();
        let change = proposal
            .iter()
            .zip(&parameters)
            .map(|(a, b)| (a - b).powi(2))
            .sum::<f64>()
            .sqrt();
        if let Ok(r2) = checked(&proposal) {
            let next = r2.norm_squared();
            if next < objective {
                let improvement = objective - next;
                parameters = proposal;
                r = r2;
                objective = next;
                damping = (damping / 3.0).max(1e-12);
                if improvement < tolerance * (1.0 + objective) && change < tolerance.sqrt() {
                    converged = true;
                    break;
                }
                continue;
            }
        }
        damping *= 10.0;
        if damping > 1e16 {
            break;
        }
    }
    if !objective.is_finite() {
        return Err("model objective overflowed".into());
    }
    Ok(Optimization {
        parameters,
        converged,
        iterations,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GaussianPeak {
    pub area: f64,
    pub mean: f64,
    pub sd: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatsonParameters {
    pub g1: GaussianPeak,
    pub g2: GaussianPeak,
    pub shift1: f64,
    pub shift2: f64,
}
impl WatsonParameters {
    pub fn validate(&self) -> Result<(), String> {
        if [
            self.g1.area,
            self.g2.area,
            self.g1.mean,
            self.g2.mean,
            self.g1.sd,
            self.g2.sd,
            self.shift1,
            self.shift2,
        ]
        .iter()
        .any(|v| !v.is_finite())
            || self.g1.area < 0.0
            || self.g2.area < 0.0
            || self.g1.mean <= 0.0
            || self.g2.mean <= self.g1.mean
            || self.g2.mean / self.g1.mean > 3.8
            || self.g1.sd <= 0.0
            || self.g2.sd <= 0.0
            || self.g1.mean + 2.0 * self.g1.sd >= self.g2.mean
            || self.g2.mean - 2.0 * self.g2.sd <= self.g1.mean
        {
            Err(
                "Watson requires finite, separated positive G1/G2 peaks and mean ratio <=3.8"
                    .into(),
            )
        } else {
            Ok(())
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CellCycleCurves {
    pub g1: Vec<f64>,
    pub g2: Vec<f64>,
    pub s: Vec<f64>,
    pub total: Vec<f64>,
}
/// Watson Pragmatic S estimate is H(x) times a shifted normal-CDF difference;
/// it is data-dependent and cannot be represented as an independent third peak.
pub fn watson_model(
    x: &[f64],
    counts: &[f64],
    p: &WatsonParameters,
) -> Result<CellCycleCurves, String> {
    let width = histogram_contract(x, counts)?;
    p.validate()?;
    let g1 = x
        .iter()
        .map(|&x| p.g1.area * gaussian(x, p.g1.mean, p.g1.sd) * width)
        .collect::<Vec<_>>();
    let g2 = x
        .iter()
        .map(|&x| p.g2.area * gaussian(x, p.g2.mean, p.g2.sd) * width)
        .collect::<Vec<_>>();
    let s = x
        .iter()
        .zip(counts)
        .map(|(&x, &h)| {
            h * (normal_cdf((x - p.g1.mean) / p.g1.sd + p.shift1)
                - normal_cdf((x - p.g2.mean) / p.g2.sd + p.shift2))
            .clamp(0.0, 1.0)
        })
        .collect::<Vec<_>>();
    let total = (0..x.len())
        .map(|i| g1[i] + g2[i] + s[i])
        .collect::<Vec<_>>();
    if total.iter().any(|v| !v.is_finite()) {
        return Err("Watson model overflowed".into());
    }
    Ok(CellCycleCurves { g1, g2, s, total })
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatsonOptions {
    pub max_iterations: usize,
    pub tolerance: f64,
    pub estimate_tail_shifts: bool,
}
impl Default for WatsonOptions {
    fn default() -> Self {
        Self {
            max_iterations: 50,
            tolerance: 1e-5,
            estimate_tail_shifts: true,
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatsonFit {
    pub parameters: WatsonParameters,
    pub curves: CellCycleCurves,
    pub converged: bool,
    pub iterations: usize,
    pub rms: f64,
    pub warnings: Vec<String>,
}
fn estimate_shifts(x: &[f64], counts: &[f64], width: f64, p: &mut WatsonParameters) {
    // Estimate inner S baseline robustly, then use continuous normal tail
    // integration. Vendor stepwise overlap/line extrapolation differs.
    let mut inner = x
        .iter()
        .zip(counts)
        .filter(|(x, _)| **x > p.g1.mean + 2.0 * p.g1.sd && **x < p.g2.mean - 2.0 * p.g2.sd)
        .map(|(_, c)| *c)
        .collect::<Vec<_>>();
    if !inner.is_empty() {
        inner.sort_unstable_by(f64::total_cmp);
        let baseline = inner[inner.len() / 2];
        let height1 = p.g1.area * width / (p.g1.sd * (2.0 * std::f64::consts::PI).sqrt());
        let height2 = p.g2.area * width / (p.g2.sd * (2.0 * std::f64::consts::PI).sqrt());
        p.shift1 = inverse_cdf(
            (baseline / height1.max(1e-12) / (2.0 * (2.0 * std::f64::consts::PI).sqrt()))
                .clamp(0.00135, 0.5),
        );
        p.shift2 = -inverse_cdf(
            (baseline / height2.max(1e-12) / (2.0 * (2.0 * std::f64::consts::PI).sqrt()))
                .clamp(0.00135, 0.5),
        );
    }
}

/// Iteratively recompute S, subtract it, then refit two Gaussian peaks.
/// Independent initialization is explicit; automatic vendor peak/history/tail
/// heuristics are not silently reproduced. Nonnegative S is a deliberate policy.
pub fn fit_watson(
    x: &[f64],
    counts: &[f64],
    initial: &WatsonParameters,
    options: &WatsonOptions,
) -> Result<WatsonFit, String> {
    let width = histogram_contract(x, counts)?;
    initial.validate()?;
    if options.max_iterations == 0
        || options.max_iterations > 200
        || !options.tolerance.is_finite()
        || !(1e-10..=1e-2).contains(&options.tolerance)
    {
        return Err("invalid Watson options".into());
    }
    let area = counts.iter().sum::<f64>();
    let span = x[x.len() - 1] - x[0];
    let gap = initial.g2.mean - initial.g1.mean;
    let lower = vec![
        0.0,
        0.0,
        (initial.g1.mean - gap * 0.25).max(width * 0.01) / span,
        (initial.g2.mean - gap * 0.25) / span,
        width * 0.25 / span,
        width * 0.25 / span,
    ];
    let upper = vec![
        2.0,
        2.0,
        (initial.g1.mean + gap * 0.25) / span,
        (initial.g2.mean + gap * 0.25) / span,
        gap * 0.4 / span,
        gap * 0.4 / span,
    ];
    let mut p = initial.clone();
    let mut converged = false;
    let mut iterations = 0;
    let mut any_inner_failure = false;
    for iteration in 0..options.max_iterations {
        iterations = iteration + 1;
        if options.estimate_tail_shifts {
            estimate_shifts(x, counts, width, &mut p);
        }
        let curves = watson_model(x, counts, &p)?;
        let remainder = counts
            .iter()
            .zip(&curves.s)
            .map(|(h, s)| (h - s).max(0.0))
            .collect::<Vec<_>>();
        let v = vec![
            p.g1.area / area,
            p.g2.area / area,
            p.g1.mean / span,
            p.g2.mean / span,
            p.g1.sd / span,
            p.g2.sd / span,
        ];
        let loss = |v: &[f64]| -> Result<Vec<f64>, String> {
            let peak1 = GaussianPeak {
                area: v[0] * area,
                mean: v[2] * span,
                sd: v[4] * span,
            };
            let peak2 = GaussianPeak {
                area: v[1] * area,
                mean: v[3] * span,
                sd: v[5] * span,
            };
            let check = WatsonParameters {
                g1: peak1,
                g2: peak2,
                shift1: p.shift1,
                shift2: p.shift2,
            };
            check.validate()?;
            Ok(x.iter()
                .zip(&remainder)
                .map(|(&x, &h)| {
                    (check.g1.area * gaussian(x, check.g1.mean, check.g1.sd) * width
                        + check.g2.area * gaussian(x, check.g2.mean, check.g2.sd) * width
                        - h)
                        / h.max(1.0).sqrt()
                })
                .collect())
        };
        let fitted = bounded_fit(v.clone(), &lower, &upper, loss, 80, 1e-8, false)?;
        any_inner_failure |= !fitted.converged;
        let change = v
            .iter()
            .zip(&fitted.parameters)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0, f64::max);
        let v = fitted.parameters;
        p.g1 = GaussianPeak {
            area: v[0] * area,
            mean: v[2] * span,
            sd: v[4] * span,
        };
        p.g2 = GaussianPeak {
            area: v[1] * area,
            mean: v[3] * span,
            sd: v[5] * span,
        };
        if change < options.tolerance {
            converged = fitted.converged;
            break;
        }
    }
    let curves = watson_model(x, counts, &p)?;
    let rms = (curves
        .total
        .iter()
        .zip(counts)
        .map(|(a, b)| (a - b).powi(2))
        .sum::<f64>()
        / counts.len() as f64)
        .sqrt();
    let mut warnings=vec!["Watson CDF-tail iterative model with independent median tail baseline; vendor automatic/manual heuristics and equivalence unverified".into()];
    if !converged {
        warnings
            .push("Watson iteration did not converge; do not accept as a successful fit".into());
    }
    if any_inner_failure {
        warnings.push("At least one inner peak fit reached a limit; inspect residuals".into());
    }
    Ok(WatsonFit {
        parameters: p,
        curves,
        converged,
        iterations,
        rms,
        warnings,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ProliferationModel {
    Standard {
        areas: Vec<f64>,
        parent_mean: f64,
        spacing: f64,
        sigma: f64,
    },
    Floating {
        areas: Vec<f64>,
        means: Vec<f64>,
        sigma: f64,
    },
}
impl ProliferationModel {
    pub fn components(&self) -> Result<(Vec<f64>, Vec<f64>, f64), String> {
        let (areas, means, sigma) = match self {
            Self::Standard {
                areas,
                parent_mean,
                spacing,
                sigma,
            } => {
                if !parent_mean.is_finite() || !spacing.is_finite() || *spacing <= 0.0 {
                    return Err("positive finite log generation spacing required".into());
                }
                (
                    areas.clone(),
                    (0..areas.len())
                        .map(|i| parent_mean - i as f64 * spacing)
                        .collect(),
                    *sigma,
                )
            }
            Self::Floating {
                areas,
                means,
                sigma,
            } => (areas.clone(), means.clone(), *sigma),
        };
        if areas.is_empty()
            || areas.len() > 16
            || areas.len() != means.len()
            || areas.iter().any(|v| !v.is_finite() || *v < 0.0)
            || means.iter().any(|v| !v.is_finite())
            || means.windows(2).any(|v| v[0] <= v[1])
            || !sigma.is_finite()
            || sigma <= 0.0
        {
            return Err("proliferation requires 1..=16 descending log-mean peaks, nonnegative areas and positive shared sigma".into());
        }
        Ok((areas, means, sigma))
    }
}
/// Components as densities per log10-intensity unit (not raw fluorescence).
pub fn proliferation_model(
    log_x: &[f64],
    model: &ProliferationModel,
) -> Result<Vec<Vec<f64>>, String> {
    if log_x.len() > 65536 || log_x.iter().any(|v| !v.is_finite()) {
        return Err("finite log10 coordinates required".into());
    }
    let (areas, means, sigma) = model.components()?;
    let result = areas
        .iter()
        .zip(means)
        .map(|(&area, mean)| {
            log_x
                .iter()
                .map(|&x| area * gaussian(x, mean, sigma))
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    if result.iter().flatten().any(|v| !v.is_finite()) {
        return Err("proliferation density overflowed".into());
    }
    Ok(result)
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProliferationFitOptions {
    pub max_iterations: usize,
    pub tolerance: f64,
    pub ratio_bounds: [f64; 2],
    pub mean_drift: f64,
}
impl Default for ProliferationFitOptions {
    fn default() -> Self {
        Self {
            max_iterations: 150,
            tolerance: 1e-8,
            ratio_bounds: [0.45, 0.55],
            mean_drift: 0.12,
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProliferationFit {
    pub model: ProliferationModel,
    pub components: Vec<Vec<f64>>,
    pub predicted_counts: Vec<f64>,
    pub indices: ProliferationIndices,
    pub converged: bool,
    pub iterations: usize,
    pub rms: f64,
    pub warnings: Vec<String>,
}
/// Fit shared-sigma Standard or Floating peaks to a log10 histogram. Number of
/// generations and initial means are explicit; automatic peak detection omitted.
pub fn fit_proliferation(
    log_x: &[f64],
    counts: &[f64],
    initial: &ProliferationModel,
    options: &ProliferationFitOptions,
) -> Result<ProliferationFit, String> {
    fit_proliferation_impl(log_x, counts, initial, options, None)
}

fn fit_proliferation_impl(
    log_x: &[f64],
    counts: &[f64],
    initial: &ProliferationModel,
    options: &ProliferationFitOptions,
    locks: Option<[bool; 3]>,
) -> Result<ProliferationFit, String> {
    let width = histogram_contract(log_x, counts)?;
    let (areas, means, sigma) = initial.components()?;
    if !options.mean_drift.is_finite()
        || options.mean_drift <= 0.0
        || !options.ratio_bounds.iter().all(|r| r.is_finite())
        || options.ratio_bounds[0] <= 0.0
        || options.ratio_bounds[1] >= 1.0
        || options.ratio_bounds[0] >= options.ratio_bounds[1]
    {
        return Err("require positive mean drift and 0<ratio bounds<1".into());
    }
    let n = areas.len();
    let total = counts.iter().sum::<f64>();
    let span = log_x[log_x.len() - 1] - log_x[0];
    let mut v = areas.iter().map(|v| v / total).collect::<Vec<_>>();
    let mut lower = vec![0.0; n];
    let mut upper = vec![2.0; n];
    let standard = matches!(initial, ProliferationModel::Standard { .. });
    if let ProliferationModel::Standard {
        parent_mean,
        spacing,
        ..
    } = initial
    {
        v.extend([parent_mean / span, spacing / span]);
        lower.extend([
            (parent_mean - options.mean_drift) / span,
            -options.ratio_bounds[1].log10() / span,
        ]);
        upper.extend([
            (parent_mean + options.mean_drift) / span,
            -options.ratio_bounds[0].log10() / span,
        ]);
    } else {
        for i in 0..n {
            v.push(means[i] / span);
            let lo = if i + 1 < n {
                (means[i] + means[i + 1]) / 2.0
            } else {
                means[i] - options.mean_drift
            };
            let hi = if i > 0 {
                (means[i] + means[i - 1]) / 2.0
            } else {
                means[i] + options.mean_drift
            };
            lower.push((means[i] - options.mean_drift).max(lo) / span);
            upper.push((means[i] + options.mean_drift).min(hi) / span);
        }
    }
    v.push(sigma / span);
    lower.push(width * 0.25 / span);
    upper.push((span / 2.0).max(sigma * 2.0) / span);
    if let Some([parent, spacing, width]) = locks {
        // Locked parameters are removed from the numerical Jacobian, not
        // overwritten after fitting. A single peak has no spacing parameter.
        for (i, locked) in [
            (n, parent),
            (n + 1, standard && (spacing || n == 1)),
            (v.len() - 1, width),
        ] {
            if locked {
                lower[i] = v[i];
                upper[i] = v[i];
            }
        }
    }
    let free = lower.iter().zip(&upper).filter(|(lo, hi)| lo != hi).count();
    if log_x.len() <= free {
        return Err("proliferation fit needs more histogram bins than free parameters".into());
    }
    let decode = |v: &[f64]| -> ProliferationModel {
        let areas = v[..n].iter().map(|a| a * total).collect();
        let sigma = v[v.len() - 1] * span;
        if standard {
            ProliferationModel::Standard {
                areas,
                parent_mean: v[n] * span,
                spacing: v[n + 1] * span,
                sigma,
            }
        } else {
            ProliferationModel::Floating {
                areas,
                means: v[n..n + n].iter().map(|m| m * span).collect(),
                sigma,
            }
        }
    };
    let residual = |v: &[f64]| -> Result<Vec<f64>, String> {
        let components = proliferation_model(log_x, &decode(v))?;
        Ok((0..log_x.len())
            .map(|i| components.iter().map(|c| c[i] * width).sum::<f64>() - counts[i])
            .collect())
    };
    let fit = bounded_fit(
        v,
        &lower,
        &upper,
        residual,
        options.max_iterations,
        options.tolerance,
        locks.is_some(),
    )?;
    let model = decode(&fit.parameters);
    let mut components = proliferation_model(log_x, &model)?;
    for value in components.iter_mut().flatten() {
        *value *= width;
    }
    let predicted_counts = (0..log_x.len())
        .map(|i| components.iter().map(|c| c[i]).sum())
        .collect::<Vec<f64>>();
    let rms = (predicted_counts
        .iter()
        .zip(counts)
        .map(|(a, b)| (a - b).powi(2))
        .sum::<f64>()
        / counts.len() as f64)
        .sqrt();
    let generation_areas = components
        .iter()
        .map(|c| c.iter().sum::<f64>())
        .collect::<Vec<_>>();
    let indices = proliferation_indices(&generation_areas)?;
    let mut warnings=vec!["Explicit generation count/initialization; shared sigma in log10 space; no automatic peak/background selection; vendor parity unverified".into()];
    let (fitted_areas, fitted_means, fitted_sigma) = model.components()?;
    if fitted_means
        .windows(2)
        .any(|m| m[0] - m[1] < 2.0 * fitted_sigma)
        || fitted_areas.iter().any(|a| *a < total * 1e-5)
    {
        warnings.push("Overlapping or negligible peaks may be unidentifiable; convergence does not establish generation assignments".into());
    }
    if !fit.converged {
        warnings.push("Proliferation fit did not converge; do not accept as successful".into());
    }
    if (0..fit.parameters.len())
        .filter(|&i| lower[i] != upper[i])
        .any(|i| {
            (fit.parameters[i] - lower[i]).abs() < 1e-7
                || (fit.parameters[i] - upper[i]).abs() < 1e-7
        })
    {
        warnings.push("A parameter is at its bound; inspect identifiability and range".into());
    }
    Ok(ProliferationFit {
        model,
        components,
        predicted_counts,
        indices,
        converged: fit.converged,
        iterations: fit.iterations,
        rms,
        warnings,
    })
}
