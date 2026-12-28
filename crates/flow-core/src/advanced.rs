//! Independent advanced analysis primitives. None imply vendor-output equivalence.
use nalgebra::{DMatrix, DVector};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProliferationIndices {
    pub observed_cells: f64,
    pub precursor_cells: f64,
    pub divided_precursors: f64,
    pub frequency_divided: Option<f64>,
    pub division_index: Option<f64>,
    pub proliferation_index: Option<f64>,
    pub expansion_index: Option<f64>,
    pub replication_index: Option<f64>,
}
/// Input areas/counts are ordered generation zero, one, ...; no fitting is implicit.
pub fn proliferation_indices(generations: &[f64]) -> Result<ProliferationIndices, String> {
    if generations.is_empty()
        || generations.len() > 1024
        || generations.iter().any(|n| !n.is_finite() || *n < 0.0)
    {
        return Err(
            "generation counts must be a nonempty list of <=1024 finite nonnegative numbers".into(),
        );
    }
    let observed_cells: f64 = generations.iter().sum();
    let mut precursor_cells = 0.0;
    let mut divisions = 0.0;
    let mut divided_precursors = 0.0;
    for (i, &n) in generations.iter().enumerate() {
        let precursors = n * 2.0_f64.powi(-(i as i32));
        precursor_cells += precursors;
        divisions += precursors * i as f64;
        if i > 0 {
            divided_precursors += precursors;
        }
    }
    if ![
        observed_cells,
        precursor_cells,
        divisions,
        divided_precursors,
    ]
    .iter()
    .all(|v| v.is_finite())
    {
        return Err("generation totals overflowed".into());
    }
    let divide = |n: f64, d: f64| (d > 0.0).then(|| n / d).filter(|x| x.is_finite());
    Ok(ProliferationIndices {
        observed_cells,
        precursor_cells,
        divided_precursors,
        frequency_divided: divide(divided_precursors, precursor_cells),
        division_index: divide(divisions, precursor_cells),
        proliferation_index: divide(divisions, divided_precursors),
        expansion_index: divide(observed_cells, precursor_cells),
        replication_index: divide(generations.iter().skip(1).sum(), divided_precursors),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Histogram {
    pub edges: Vec<f64>,
    pub counts: Vec<u64>,
    pub included: usize,
    pub excluded: usize,
}
fn validate_bins(bins: usize, range: [f64; 2], maximum: usize) -> Result<(), String> {
    if bins == 0
        || bins > maximum
        || !range.iter().all(|v| v.is_finite())
        || range[0] >= range[1]
        || !(range[1] - range[0]).is_finite()
    {
        Err(format!(
            "require 1..={maximum} bins and finite increasing range"
        ))
    } else {
        Ok(())
    }
}
fn bin(value: f64, range: [f64; 2], bins: usize) -> Option<usize> {
    if !value.is_finite() || value < range[0] || value > range[1] {
        return None;
    }
    Some(
        (((value - range[0]) / (range[1] - range[0]) * bins as f64).floor() as usize).min(bins - 1),
    )
}
pub fn histogram(values: &[f32], bins: usize, min: f64, max: f64) -> Result<Histogram, String> {
    validate_bins(bins, [min, max], 65536)?;
    let mut counts = vec![0; bins];
    let mut included = 0;
    for &value in values {
        if let Some(i) = bin(value as f64, [min, max], bins) {
            counts[i] += 1;
            included += 1;
        }
    }
    let edges = (0..=bins)
        .map(|i| min + (max - min) * i as f64 / bins as f64)
        .collect();
    Ok(Histogram {
        edges,
        counts,
        included,
        excluded: values.len() - included,
    })
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DensityGrid {
    pub bins: usize,
    pub x_range: [f64; 2],
    pub y_range: [f64; 2],
    /// Row-major y then x. Sum is one if any point is included, otherwise zero.
    pub density: Vec<f64>,
    pub included: usize,
    pub excluded: usize,
}
/// Binned Gaussian density; bandwidth is in grid-cell units. Boundary kernels
/// are renormalized, so included mass is conserved. This is not vendor KDE.
pub fn density_2d(
    x: &[f32],
    y: &[f32],
    bins: usize,
    x_range: [f64; 2],
    y_range: [f64; 2],
    bandwidth: f64,
) -> Result<DensityGrid, String> {
    validate_bins(bins, x_range, 512)?;
    validate_bins(bins, y_range, 512)?;
    if x.len() != y.len() || !bandwidth.is_finite() || !(0.0..=32.0).contains(&bandwidth) {
        return Err("density requires equal columns and bandwidth in 0..=32 cells".into());
    }
    let mut density = vec![0.0; bins * bins];
    let mut included = 0;
    for (&x, &y) in x.iter().zip(y) {
        if let (Some(a), Some(b)) = (bin(x as f64, x_range, bins), bin(y as f64, y_range, bins)) {
            density[b * bins + a] += 1.0;
            included += 1;
        }
    }
    if bandwidth > 0.0 && included > 0 {
        let radius = (3.0 * bandwidth).ceil() as isize;
        let kernel = (-radius..=radius)
            .map(|i| (-0.5 * (i as f64 / bandwidth).powi(2)).exp())
            .collect::<Vec<_>>();
        for axis in [0, 1] {
            let mut smoothed = vec![0.0; bins * bins];
            for yy in 0..bins {
                for xx in 0..bins {
                    let mass = density[yy * bins + xx];
                    if mass == 0.0 {
                        continue;
                    }
                    let origin = if axis == 0 { xx } else { yy } as isize;
                    let weight_sum = (-radius..=radius)
                        .filter(|&i| origin + i >= 0 && origin + i < bins as isize)
                        .map(|i| kernel[(i + radius) as usize])
                        .sum::<f64>();
                    for delta in -radius..=radius {
                        let coordinate = origin + delta;
                        if coordinate < 0 || coordinate >= bins as isize {
                            continue;
                        }
                        let index = if axis == 0 {
                            yy * bins + coordinate as usize
                        } else {
                            coordinate as usize * bins + xx
                        };
                        smoothed[index] += mass * kernel[(delta + radius) as usize] / weight_sum;
                    }
                }
            }
            density = smoothed;
        }
    }
    if included > 0 {
        for value in &mut density {
            *value /= included as f64;
        }
    }
    Ok(DensityGrid {
        bins,
        x_range,
        y_range,
        density,
        included,
        excluded: x.len() - included,
    })
}

pub type ContourSegment = [[f64; 2]; 2];
/// Marching-squares line segments at density-cell centres; ambiguous saddle
/// connectivity is chosen using the bilinear cell-centre value.
pub fn contour_segments(grid: &DensityGrid, level: f64) -> Result<Vec<ContourSegment>, String> {
    validate_bins(grid.bins, grid.x_range, 512)?;
    validate_bins(grid.bins, grid.y_range, 512)?;
    let n = grid.bins;
    if n < 2
        || grid.density.len() != n * n
        || !level.is_finite()
        || level <= 0.0
        || grid.density.iter().any(|v| !v.is_finite() || *v < 0.0)
    {
        return Err("contours require a valid >=2 grid and positive finite level".into());
    }
    let mut segments = Vec::new();
    let point = |x: f64, y: f64| {
        [
            grid.x_range[0] + (x + 0.5) * (grid.x_range[1] - grid.x_range[0]) / n as f64,
            grid.y_range[0] + (y + 0.5) * (grid.y_range[1] - grid.y_range[0]) / n as f64,
        ]
    };
    for y in 0..n - 1 {
        for x in 0..n - 1 {
            let locations = [
                [x as f64, y as f64],
                [(x + 1) as f64, y as f64],
                [(x + 1) as f64, (y + 1) as f64],
                [x as f64, (y + 1) as f64],
            ];
            let values = [
                grid.density[y * n + x],
                grid.density[y * n + x + 1],
                grid.density[(y + 1) * n + x + 1],
                grid.density[(y + 1) * n + x],
            ];
            let mut crossed = Vec::new();
            for edge in 0..4 {
                let next = (edge + 1) % 4;
                if (values[edge] >= level) == (values[next] >= level) {
                    continue;
                }
                let t = (level - values[edge]) / (values[next] - values[edge]);
                crossed.push((
                    edge,
                    point(
                        locations[edge][0] + t * (locations[next][0] - locations[edge][0]),
                        locations[edge][1] + t * (locations[next][1] - locations[edge][1]),
                    ),
                ));
            }
            match crossed.len() {
                2 => segments.push([crossed[0].1, crossed[1].1]),
                4 => {
                    let centre_high = values.iter().sum::<f64>() / 4.0 >= level;
                    if centre_high == (values[0] >= level) {
                        segments.push([crossed[0].1, crossed[1].1]);
                        segments.push([crossed[2].1, crossed[3].1]);
                    } else {
                        segments.push([crossed[0].1, crossed[3].1]);
                        segments.push([crossed[1].1, crossed[2].1]);
                    }
                }
                _ => {}
            }
        }
    }
    Ok(segments)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DjfParameters {
    pub g1_area: f64,
    pub g2_area: f64,
    pub s_area: f64,
    pub g1_mean: f64,
    pub g2_mean: f64,
    pub g1_sd: f64,
    pub g2_sd: f64,
    /// Nonnegative quadratic Bernstein coefficients; held fixed during fitting.
    /// [1,1,1] is rectangular S synthesis; [0,1,0] is a quadratic dome.
    pub s_shape: [f64; 3],
}
impl DjfParameters {
    fn vector(&self) -> [f64; 7] {
        [
            self.g1_area,
            self.g2_area,
            self.s_area,
            self.g1_mean,
            self.g2_mean,
            self.g1_sd,
            self.g2_sd,
        ]
    }
    fn from_vector(v: &[f64], s_shape: [f64; 3]) -> Self {
        Self {
            g1_area: v[0],
            g2_area: v[1],
            s_area: v[2],
            g1_mean: v[3],
            g2_mean: v[4],
            g1_sd: v[5],
            g2_sd: v[6],
            s_shape,
        }
    }
    pub fn validate(&self) -> Result<(), String> {
        let v = self.vector();
        if v.iter().any(|v| !v.is_finite())
            || self.s_shape.iter().any(|v| !v.is_finite() || *v < 0.0)
            || self.s_shape.iter().sum::<f64>() <= 0.0
            || self.g1_area < 0.0
            || self.g2_area < 0.0
            || self.s_area < 0.0
            || self.g1_mean <= 0.0
            || self.g2_mean <= self.g1_mean
            || self.g1_sd <= 0.0
            || self.g2_sd <= 0.0
        {
            Err(
                "DJF requires nonnegative areas/shape, positive widths and 0<G1 mean<G2 mean"
                    .into(),
            )
        } else {
            Ok(())
        }
    }
}
fn gaussian(x: f64, mean: f64, sd: f64) -> f64 {
    (-0.5 * ((x - mean) / sd).powi(2)).exp() / (sd * (2.0 * std::f64::consts::PI).sqrt())
}
/// Non-synchronized Dean–Jett–Fox density: two Gaussian peaks plus an S-phase
/// polynomial convolved with a Gaussian response whose SD grows with DNA.
/// Returned density is cells/intensity, not histogram counts. Midpoint quadrature
/// uses 96 source locations between G1 and G2. No debris/aggregate component.
pub fn djf_model(x: &[f64], parameters: &DjfParameters) -> Result<Vec<f64>, String> {
    parameters.validate()?;
    if x.len() > 65536 || x.iter().any(|x| !x.is_finite()) {
        return Err("DJF coordinates must be finite and <=65536 long".into());
    }
    let mut source = Vec::with_capacity(96);
    let mut sum = 0.0;
    for i in 0..96 {
        let u = (i as f64 + 0.5) / 96.0;
        let position = parameters.g1_mean + (parameters.g2_mean - parameters.g1_mean) * u;
        let weight = parameters.s_shape[0] * (1.0 - u).powi(2)
            + 2.0 * parameters.s_shape[1] * u * (1.0 - u)
            + parameters.s_shape[2] * u * u;
        sum += weight;
        source.push((
            position,
            parameters.g1_sd * position / parameters.g1_mean,
            weight,
        ));
    }
    if !sum.is_finite() || sum <= 0.0 {
        return Err("DJF polynomial normalization overflowed".into());
    }
    x.iter()
        .map(|&coordinate| {
            let s = source
                .iter()
                .map(|&(mean, sd, weight)| gaussian(coordinate, mean, sd) * weight / sum)
                .sum::<f64>();
            let value = parameters.g1_area
                * gaussian(coordinate, parameters.g1_mean, parameters.g1_sd)
                + parameters.g2_area * gaussian(coordinate, parameters.g2_mean, parameters.g2_sd)
                + parameters.s_area * s;
            if value.is_finite() {
                Ok(value)
            } else {
                Err("DJF model overflowed".into())
            }
        })
        .collect()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DjfBounds {
    pub lower: [f64; 7],
    pub upper: [f64; 7],
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DjfFitOptions {
    pub max_iterations: usize,
    pub tolerance: f64,
    pub poisson_weighted: bool,
}
impl Default for DjfFitOptions {
    fn default() -> Self {
        Self {
            max_iterations: 100,
            tolerance: 1e-8,
            poisson_weighted: true,
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DjfFit {
    pub parameters: DjfParameters,
    pub predicted_counts: Vec<f64>,
    pub converged: bool,
    pub iterations: usize,
    pub weighted_sum_squares: f64,
    pub rms: f64,
    pub warnings: Vec<String>,
}
/// Bounded finite-difference Levenberg–Marquardt. Requires explicit initial
/// parameters/bounds; shape is fixed. A false convergence flag is not a valid fit.
pub fn fit_djf(
    x: &[f64],
    counts: &[f64],
    initial: &DjfParameters,
    bounds: &DjfBounds,
    options: &DjfFitOptions,
) -> Result<DjfFit, String> {
    initial.validate()?;
    if x.len() < 16
        || x.len() > 2048
        || counts.len() != x.len()
        || x.iter().any(|v| !v.is_finite())
        || counts.iter().any(|v| !v.is_finite() || *v < 0.0)
        || options.max_iterations == 0
        || options.max_iterations > 1000
        || !options.tolerance.is_finite()
        || !(1e-14..=1e-2).contains(&options.tolerance)
    {
        return Err("invalid DJF fit data or options".into());
    }
    let width = x[1] - x[0];
    if width <= 0.0
        || x.windows(2)
            .any(|w| ((w[1] - w[0]) - width).abs() > width.abs() * 1e-6)
    {
        return Err("DJF fit needs strictly increasing, equally spaced bin centres".into());
    }
    let initial_vector = initial.vector();
    if (0..7).any(|i| {
        !bounds.lower[i].is_finite()
            || !bounds.upper[i].is_finite()
            || bounds.lower[i] > bounds.upper[i]
            || initial_vector[i] < bounds.lower[i]
            || initial_vector[i] > bounds.upper[i]
    }) {
        return Err("DJF bounds must be finite, ordered and contain initial parameters".into());
    }
    let total = counts.iter().sum::<f64>();
    if total <= 0.0 || !total.is_finite() {
        return Err("DJF fit requires a positive finite count total".into());
    }
    let intensity = (x[x.len() - 1] - x[0]).max(width);
    let scale = [
        total, total, total, intensity, intensity, intensity, intensity,
    ];
    let lower = (0..7)
        .map(|i| bounds.lower[i] / scale[i])
        .collect::<Vec<_>>();
    let upper = (0..7)
        .map(|i| bounds.upper[i] / scale[i])
        .collect::<Vec<_>>();
    let mut vector = (0..7)
        .map(|i| initial_vector[i] / scale[i])
        .collect::<Vec<_>>();
    let weights = counts
        .iter()
        .map(|&c| {
            if options.poisson_weighted {
                1.0 / c.max(1.0).sqrt()
            } else {
                1.0
            }
        })
        .collect::<Vec<_>>();
    let evaluate = |v: &[f64]| -> Result<(Vec<f64>, DVector<f64>), String> {
        let physical = (0..7).map(|i| v[i] * scale[i]).collect::<Vec<_>>();
        let p = DjfParameters::from_vector(&physical, initial.s_shape);
        let mut predicted = djf_model(x, &p)?;
        for value in &mut predicted {
            *value *= width;
        }
        let residual = DVector::from_iterator(
            x.len(),
            predicted
                .iter()
                .zip(counts)
                .zip(&weights)
                .map(|((&p, &c), &w)| (p - c) * w),
        );
        if residual.iter().any(|v| !v.is_finite()) {
            return Err("DJF residual overflowed".into());
        }
        Ok((predicted, residual))
    };
    let (mut predicted, mut residual) = evaluate(&vector)?;
    let mut objective = residual.norm_squared();
    let mut damping = 1e-3;
    let mut converged = false;
    let mut iterations = 0;
    for iteration in 0..options.max_iterations {
        iterations = iteration + 1;
        if objective < options.tolerance.powi(2) {
            converged = true;
            break;
        }
        let mut jacobian = DMatrix::zeros(x.len(), 7);
        for c in 0..7 {
            if upper[c] == lower[c] {
                continue;
            }
            let step = 1e-5 * (1.0 + vector[c].abs());
            let mut trial = vector.clone();
            trial[c] = (vector[c] + step).min(upper[c]);
            if trial[c] == vector[c] {
                trial[c] = (vector[c] - step).max(lower[c]);
            }
            if let Ok((_, r)) = evaluate(&trial) {
                let h = trial[c] - vector[c];
                if h != 0.0 {
                    for row in 0..x.len() {
                        jacobian[(row, c)] = (r[row] - residual[row]) / h;
                    }
                }
            }
        }
        let gradient = jacobian.transpose() * &residual;
        if gradient.amax() < options.tolerance {
            converged = true;
            break;
        }
        let mut hessian = jacobian.transpose() * &jacobian;
        for i in 0..7 {
            hessian[(i, i)] += damping * (hessian[(i, i)].abs() + 1.0);
        }
        let Some(delta) = hessian.lu().solve(&(-gradient)) else {
            damping *= 10.0;
            continue;
        };
        let trial = (0..7)
            .map(|i| (vector[i] + delta[i]).clamp(lower[i], upper[i]))
            .collect::<Vec<_>>();
        let step_norm = trial
            .iter()
            .zip(&vector)
            .map(|(a, b)| (a - b).powi(2))
            .sum::<f64>()
            .sqrt();
        if let Ok((p, r)) = evaluate(&trial) {
            let next = r.norm_squared();
            if next < objective {
                let improvement = objective - next;
                vector = trial;
                predicted = p;
                residual = r;
                objective = next;
                damping = (damping / 3.0).max(1e-12);
                if improvement < options.tolerance * (1.0 + objective)
                    && step_norm < options.tolerance.sqrt()
                {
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
        return Err("DJF optimization objective overflowed".into());
    }
    let physical = (0..7).map(|i| vector[i] * scale[i]).collect::<Vec<_>>();
    let rms = (predicted
        .iter()
        .zip(counts)
        .map(|(a, b)| (a - b).powi(2))
        .sum::<f64>()
        / x.len() as f64)
        .sqrt();
    let mut warnings=vec!["Non-synchronized DJF with fixed S shape; no debris/aggregate component; vendor numerical equivalence unverified".into()];
    if !converged {
        warnings.push(
            "Optimizer did not converge; parameters must not be accepted as a successful fit"
                .into(),
        );
    }
    if (0..7).any(|i| {
        upper[i] > lower[i]
            && ((vector[i] - lower[i]).abs() < 1e-7 || (vector[i] - upper[i]).abs() < 1e-7)
    }) {
        warnings
            .push("A fitted parameter is at a bound; inspect fit quality and constraints".into());
    }
    Ok(DjfFit {
        parameters: DjfParameters::from_vector(&physical, initial.s_shape),
        predicted_counts: predicted,
        converged,
        iterations,
        weighted_sum_squares: objective,
        rms,
        warnings,
    })
}
