//! Adaptive binned Gaussian contours in the plot's transformed coordinates.
//!
//! The numerical choices follow independently documented observations of the
//! reference application: nearest-node binning, reflected data, a pilot estimate,
//! nine density-dependent bandwidths, mass thresholds, and unsmoothed isolines.
//! This module contains no application-specific gate or compensation state.
use serde::Serialize;
use std::f64::consts::PI;

pub const GRID_SIZE: usize = 256;

pub fn default_percent() -> u8 {
    10
}

pub fn is_default_percent(value: &u8) -> bool {
    *value == default_percent()
}

pub fn validate_percent(percent: u8) -> Result<(), String> {
    if [2, 5, 10].contains(&percent) {
        Ok(())
    } else {
        Err("Contour interval must be 2, 5, or 10 percent".into())
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ContourLine {
    pub level: f64,
    pub closed: bool,
    pub points: Vec<[f64; 2]>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ContourResult {
    pub grid_size: usize,
    pub levels: Vec<f64>,
    pub lines: Vec<ContourLine>,
    /// One point per occupied low-density grid node, not one point per event.
    pub outliers: Vec<[f64; 2]>,
    pub included: usize,
    pub excluded: usize,
}

/// Stream a population into bounded grid storage. Input and output coordinates
/// already have the plot's axis transforms applied. Near-edge points follow the
/// source's nearest-node rule: acceptance is determined after rounding.
pub fn contour(
    points: impl IntoIterator<Item = [f64; 2]>,
    bounds: [f64; 4],
    percent: u8,
) -> Result<ContourResult, String> {
    validate_percent(percent)?;
    let spans = [bounds[1] - bounds[0], bounds[3] - bounds[2]];
    if !bounds.iter().all(|v| v.is_finite()) || !spans.iter().all(|v| v.is_finite() && *v > 0.) {
        return Err("Contour bounds must have finite positive spans".into());
    }
    let n = GRID_SIZE;
    let mut counts = vec![0.; n * n];
    let mut result = ContourResult {
        grid_size: n,
        levels: vec![],
        lines: vec![],
        outliers: vec![],
        included: 0,
        excluded: 0,
    };
    for point in points {
        if let Some([x, y]) = grid_position(point, bounds, n) {
            counts[y * n + x] += 1.;
            result.included += 1;
        } else {
            result.excluded += 1;
        }
    }
    if result.included == 0 {
        return Ok(result);
    }
    let density = adaptive_density(&counts, n);
    result.levels = mass_heights(&density, 100 / percent as usize - 1);
    // Source display uses node/N, despite binning with N-1. The final grid node
    // is consequently one display pixel inside the upper bound at native size.
    let map = |point: [f64; 2], divisor: usize| {
        [
            bounds[0] + point[0] / divisor as f64 * spans[0],
            bounds[2] + point[1] / divisor as f64 * spans[1],
        ]
    };
    if let Some(&lowest) = result.levels.first() {
        for (i, &count) in counts.iter().enumerate() {
            if count >= 1. && density[i] < lowest {
                // The density raster spans both boundary nodes; its outlier
                // mapping is different from the contour polyline mapping.
                result
                    .outliers
                    .push(map([(i % n) as f64, (i / n) as f64], n - 1));
            }
        }
    }
    for &level in &result.levels {
        for mut line in isolines(&density, n, level) {
            let minimum = n as f64 / if line.closed { 20. } else { 60. };
            if (line.points.len() as f64) < minimum {
                continue;
            }
            for point in &mut line.points {
                *point = map(*point, n);
            }
            result.lines.push(line);
        }
    }
    Ok(result)
}

// Both the contours and their per-axis warning must include the same
// half-bin margin, with exact half ties rounded away from the grid.
pub(crate) fn grid_bin(point: f64, lo: f64, hi: f64, n: usize) -> Option<usize> {
    let position = ((point - lo) / (hi - lo) * (n - 1) as f64).round();
    (position.is_finite() && position >= 0. && position <= (n - 1) as f64)
        .then_some(position as usize)
}

fn grid_position(point: [f64; 2], bounds: [f64; 4], n: usize) -> Option<[usize; 2]> {
    Some([
        grid_bin(point[0], bounds[0], bounds[1], n)?,
        grid_bin(point[1], bounds[2], bounds[3], n)?,
    ])
}

/// Ascending mass scan, advancing at most one requested threshold per cell.
/// This deliberately retains the observed scan's behavior when one cell crosses
/// several targets; replacing the `if` with `while` changes sparse populations.
fn mass_heights(values: &[f64], requested: usize) -> Vec<f64> {
    if requested == 0 {
        return vec![];
    }
    let mut sorted = values.to_vec();
    sorted.sort_unstable_by(f64::total_cmp);
    let first = sorted.partition_point(|v| *v <= 1e-7);
    let mut cumulative: f64 = sorted[..first].iter().sum();
    let mut total = cumulative;
    for &value in &sorted[first..] {
        total += value;
    }
    if total <= 0. {
        return vec![];
    }
    let step = total / (requested + 1) as f64;
    let mut target = 1;
    let mut previous = 0.;
    let mut heights = Vec::with_capacity(requested);
    for &value in &sorted[first..] {
        cumulative += value;
        if cumulative >= step * target as f64 {
            if value != previous {
                heights.push(value);
            }
            previous = value;
            target += 1;
            if target > requested {
                break;
            }
        }
    }
    heights
}

fn reflected(index: usize, n: usize, pad: usize) -> usize {
    if index < pad {
        pad - index - 1
    } else if index >= pad + n {
        2 * n + pad - index - 1
    } else {
        index - pad
    }
}

fn adaptive_density(counts: &[f64], n: usize) -> Vec<f64> {
    let classes = mass_heights(counts, 9).len();
    if classes == 0 {
        return vec![0.; n * n];
    }
    let wide = n as f64 / 48.;
    let narrow = n as f64 / 112.;
    let widths: Vec<_> = (0..9)
        .map(|i| wide + (narrow - wide) * i as f64 / 8.)
        .collect();
    let pad = (3. * wide) as usize;
    let size = n + 2 * pad;
    let mut padded = vec![0.; size * size];
    for y in 0..size {
        for x in 0..size {
            padded[y * size + x] = counts[reflected(y, n, pad) * n + reflected(x, n, pad)];
        }
    }
    // The reference computes the first bandwidth using integer division.
    let pilot_sigma = ((n / 16 / 4) as f64).max(widths[classes - 1]);
    let pilot = pilot_density(&padded, size, pad, pilot_sigma);
    let mut center = Vec::with_capacity(n * n);
    for row in pad..pad + n {
        center.extend_from_slice(&pilot[row * size + pad..row * size + pad + n]);
    }
    let mut thresholds = mass_heights(&center, classes);
    // The source ignores the second scan's distinct-count return. Preserve its
    // zero-filled trailing slots rather than silently choosing a different fit.
    thresholds.resize(classes, 0.);
    let min_radius = (3. * widths[classes - 1]) as usize;
    let kernels: Vec<Vec<f64>> = (min_radius..=pad)
        .map(|radius| {
            let sigma = radius as f64 / 3.;
            let width = radius * 2 + 1;
            let mut kernel = Vec::with_capacity(width * width);
            for y in -(radius as isize)..=radius as isize {
                for x in -(radius as isize)..=radius as isize {
                    kernel.push(
                        (-((x as f64 / sigma).powi(2) + (y as f64 / sigma).powi(2)) / 2.).exp()
                            / (2. * PI * sigma * sigma),
                    );
                }
            }
            kernel
        })
        .collect();
    let mut density = vec![0.; n * n];
    for sy in 0..size {
        for sx in 0..size {
            let count = padded[sy * size + sx];
            if count < 1. {
                continue;
            }
            let width = bandwidth(&thresholds, &widths[..classes], pilot[sy * size + sx]);
            let radius = ((3. * width) as usize).clamp(min_radius, pad);
            let kernel = &kernels[radius - min_radius];
            let diameter = 2 * radius + 1;
            // Accumulate only the eventual crop: outside contributions cannot
            // influence another kernel, so no second padded output is needed.
            let x0 = sx.saturating_sub(radius).max(pad);
            let x1 = (sx + radius + 1).min(pad + n);
            let y0 = sy.saturating_sub(radius).max(pad);
            let y1 = (sy + radius + 1).min(pad + n);
            for y in y0..y1 {
                let ky = y + radius - sy;
                for x in x0..x1 {
                    let kx = x + radius - sx;
                    density[(y - pad) * n + x - pad] += count * kernel[ky * diameter + kx];
                }
            }
        }
    }
    density
}

fn bandwidth(thresholds: &[f64], widths: &[f64], value: f64) -> f64 {
    let right = thresholds.iter().position(|&t| value < t);
    match right {
        Some(0) => widths[0],
        None => widths[widths.len() - 1],
        Some(i) => {
            let fraction = (value - thresholds[i - 1]) / (thresholds[i] - thresholds[i - 1]);
            widths[i - 1] + fraction * (widths[i] - widths[i - 1])
        }
    }
}

fn pilot_density(values: &[f64], n: usize, pad: usize, sigma: f64) -> Vec<f64> {
    let radius = (3. * sigma) as usize;
    if radius == 0 {
        return values.to_vec();
    }
    let kernel: Vec<_> = (0..2 * radius + 1)
        .map(|i| {
            let z = (i as f64 - radius as f64) / sigma;
            (-z * z / 2.).exp() / ((2. * PI).sqrt() * sigma)
        })
        .collect();
    let mut horizontal = vec![0.; n * n];
    let mut result = vec![0.; n * n];
    // Reflecting the original data and then clamping the extended convolution
    // are separate operations. The left padding strip also preserves an observed
    // offset asymmetry when its padding is wider than the pilot kernel radius.
    let input_index = |position: usize, k: usize| {
        let start = position as isize - radius as isize;
        let start = if position < pad { start.min(0) } else { start };
        (start + k as isize).clamp(0, n as isize - 1) as usize
    };
    for y in 0..n {
        for x in 0..n {
            for (k, weight) in kernel.iter().enumerate() {
                horizontal[y * n + x] += values[y * n + input_index(x, k)] * weight;
            }
        }
    }
    for y in 0..n {
        for x in 0..n {
            for (k, weight) in kernel.iter().enumerate() {
                result[y * n + x] += horizontal[input_index(y, k) * n + x] * weight;
            }
        }
    }
    result
}

/// Each grid edge owns a vertex, avoiding coordinate-based joins at threshold
/// ties. Connections form disjoint paths or cycles, each visited exactly once.
fn isolines(density: &[f64], n: usize, level: f64) -> Vec<ContourLine> {
    let horizontal = n * (n - 1);
    let mut positions = vec![None; 2 * horizontal];
    let mut adjacent = vec![[usize::MAX; 2]; 2 * horizontal];
    let mut degrees = vec![0usize; 2 * horizontal];
    for y in 0..n {
        for x in 0..n - 1 {
            let (a, b) = (density[y * n + x], density[y * n + x + 1]);
            if (a >= level) != (b >= level) {
                positions[y * (n - 1) + x] = Some([x as f64 + (level - a) / (b - a), y as f64]);
            }
        }
    }
    for y in 0..n - 1 {
        for x in 0..n {
            let (a, b) = (density[y * n + x], density[(y + 1) * n + x]);
            if (a >= level) != (b >= level) {
                positions[horizontal + y * n + x] =
                    Some([x as f64, y as f64 + (level - a) / (b - a)]);
            }
        }
    }
    let mut connect = |a: usize, b: usize| {
        adjacent[a][degrees[a]] = b;
        adjacent[b][degrees[b]] = a;
        degrees[a] += 1;
        degrees[b] += 1;
    };
    for y in 0..n - 1 {
        for x in 0..n - 1 {
            let edges = [
                y * (n - 1) + x,
                horizontal + y * n + x + 1,
                (y + 1) * (n - 1) + x,
                horizontal + y * n + x,
            ];
            let mut active = [0; 4];
            let mut count = 0;
            for edge in edges {
                if positions[edge].is_some() {
                    active[count] = edge;
                    count += 1;
                }
            }
            if count == 2 {
                connect(active[0], active[1]);
            } else if count == 4 {
                let a = density[y * n + x];
                let center = (a
                    + density[y * n + x + 1]
                    + density[(y + 1) * n + x]
                    + density[(y + 1) * n + x + 1])
                    / 4.;
                if (center >= level) == (a >= level) {
                    connect(edges[0], edges[1]);
                    connect(edges[2], edges[3]);
                } else {
                    connect(edges[0], edges[3]);
                    connect(edges[1], edges[2]);
                }
            }
        }
    }
    let mut visited = vec![false; positions.len()];
    let mut lines = vec![];
    // Boundary endpoints first; starting inside an open path would split it.
    for degree in [1, 2] {
        for start in 0..positions.len() {
            if visited[start] || degrees[start] != degree {
                continue;
            }
            let mut line = ContourLine {
                level,
                closed: false,
                points: vec![],
            };
            let mut at = start;
            let mut previous = usize::MAX;
            loop {
                visited[at] = true;
                line.points
                    .push(positions[at].expect("connected edge must cross the level"));
                let next = adjacent[at]
                    .iter()
                    .copied()
                    .find(|&v| v != usize::MAX && v != previous);
                let Some(next) = next else { break };
                if next == start {
                    line.closed = true;
                    break;
                }
                if visited[next] {
                    break;
                }
                previous = at;
                at = next;
            }
            lines.push(line);
        }
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nearest_node_rounding_includes_half_bin_margin_but_rejects_half_ties_outside() {
        let b = [0., 255., 0., 255.];
        assert_eq!(grid_position([-0.49, 255.49], b, 256), Some([0, 255]));
        assert_eq!(grid_position([-0.5, 0.], b, 256), None);
        assert_eq!(grid_position([255.5, 0.], b, 256), None);
        assert_eq!(grid_position([0.5, 1.5], b, 256), Some([1, 2]));
        assert_eq!(grid_position([f64::NAN, 1.], b, 256), None);
    }

    #[test]
    fn mass_scan_uses_cell_mass_distinct_levels_and_single_target_advance() {
        assert_eq!(mass_heights(&[0., 1., 1., 2., 10.], 3), vec![2., 10.]);
        assert_eq!(mass_heights(&[0., 1., 1., 1., 1.], 9), vec![1.]);
        assert_eq!(mass_heights(&[1., 2., 3., 4.], 3), vec![2., 3., 4.]);
        assert!(mass_heights(&[0.; 9], 9).is_empty());
    }

    #[test]
    fn isolated_node_matches_continuous_gaussian_without_discrete_renormalization() {
        let n = 256;
        let mut counts = vec![0.; n * n];
        counts[128 * n + 128] = 17.;
        let actual = adaptive_density(&counts, n);
        let sigma = 16. / 3.;
        for dy in -17i32..=17 {
            for dx in -17i32..=17 {
                let expected = if dx.abs() <= 16 && dy.abs() <= 16 {
                    17. * (-((dx * dx + dy * dy) as f64) / (2. * sigma * sigma)).exp()
                        / (2. * PI * sigma * sigma)
                } else {
                    0.
                };
                let found = actual[(128 + dy) as usize * n + (128 + dx) as usize];
                assert!((found - expected).abs() < 1e-15);
            }
        }
        let mass: f64 = actual.iter().sum();
        assert!(mass < 17. && mass > 16.8);
    }

    #[test]
    fn reflected_corner_is_sum_of_four_edge_inclusive_image_sources() {
        let n = 256;
        let mut counts = vec![0.; n * n];
        counts[0] = 3.;
        let actual = adaptive_density(&counts, n);
        let sigma = 16. / 3.;
        for y in 0..18 {
            for x in 0..18 {
                let mut expected = 0.;
                for sx in [-1i32, 0] {
                    for sy in [-1i32, 0] {
                        let dx = x as i32 - sx;
                        let dy = y as i32 - sy;
                        if dx <= 16 && dy <= 16 {
                            expected += 3.
                                * (-((dx * dx + dy * dy) as f64) / (2. * sigma * sigma)).exp()
                                / (2. * PI * sigma * sigma);
                        }
                    }
                }
                assert!((actual[y * n + x] - expected).abs() < 1e-15);
            }
        }
    }

    #[test]
    fn adaptive_bandwidth_interpolates_density_classes_and_clamps_both_tails() {
        for (density, expected) in [
            (0., 5.),
            (1., 5.),
            (2., 4.5),
            (3., 4.),
            (5., 3.),
            (7., 2.),
            (9., 2.),
        ] {
            assert_eq!(bandwidth(&[1., 3., 7.], &[5., 4., 2.], density), expected);
        }
        assert_eq!(bandwidth(&[2.], &[5.], 0.), 5.);
        assert_eq!(bandwidth(&[2.], &[5.], 9.), 5.);
    }

    #[test]
    fn three_bandwidth_classes_match_independent_analytic_python_oracle() {
        // Independent reference: sum isolated analytical Gaussian supports,
        // pilot sigma32/7 (radius13), thresholds .0062847117598652125,
        // .01608096085818806, .04719538786431436. The five source bins imply
        // raw classes[1,2,10] and adaptive radii[15,15,14,14,13]. No product
        // fitter or density implementation was used to generate these numbers.
        let n = 256;
        let mut counts = vec![0.; n * n];
        for (x, y, count) in [
            (70, 70, 1.),
            (115, 70, 1.),
            (160, 70, 2.),
            (70, 160, 2.),
            (160, 160, 10.),
        ] {
            counts[y * n + x] = count;
        }
        let density = adaptive_density(&counts, n);
        let expected = [
            (
                70,
                70,
                [
                    0.006366197723675813,
                    0.006240138562755518,
                    0.0017700404292420925,
                    0.0004921372626394842,
                ],
            ),
            (
                160,
                70,
                [
                    0.014616270283949571,
                    0.014284515630749773,
                    0.0033627112093214694,
                    0.0007736465225135864,
                ],
            ),
            (
                160,
                160,
                [
                    0.08475707028562475,
                    0.08253000705140305,
                    0.015419719173678815,
                    0.002805285017448801,
                ],
            ),
        ];
        for (x, y, values) in expected {
            for ((dx, dy), expected) in [(0, 0), (1, 0), (-8, 0), (8, 8)].into_iter().zip(values) {
                let actual = density[(y + dy) as usize * n + (x + dx) as usize];
                assert!(
                    (actual - expected).abs() < 1e-12,
                    "({x},{y})+({dx},{dy}): {actual} != {expected}"
                );
            }
        }
        let levels = mass_heights(&density, 9);
        let expected = [
            0.002328910629737013,
            0.0046228083468679146,
            0.007510627253371094,
            0.011617858899473131,
            0.01670200568234471,
            0.03164506041545747,
            0.04355866693378711,
            0.05535426243883933,
            0.07419175855412673,
        ];
        assert_eq!(levels.len(), expected.len());
        for (actual, expected) in levels.into_iter().zip(expected) {
            assert!(
                (actual - expected).abs() < 1e-12,
                "level {actual} != {expected}"
            );
        }
    }

    #[test]
    fn pilot_keeps_continuous_normalization_and_observed_left_padding_offset() {
        let n = 40;
        let ramp: Vec<_> = (0..n * n).map(|i| (i % n) as f64).collect();
        let actual = pilot_density(&ramp, n, 5, 1.);
        let mass: f64 = (-3i32..=3)
            .map(|i| (-(i * i) as f64 / 2.).exp() / (2. * PI).sqrt())
            .sum();
        // Pilot radius3 is smaller than pad5: source convolution pins the two
        // extra positions in the left strip to the same window0..6.
        for x in [3, 4] {
            assert!((actual[20 * n + x] - 3. * mass * mass).abs() < 1e-14);
        }
        assert!((actual[20 * n + 5] - 5. * mass * mass).abs() < 1e-14);
        assert!((actual[20 * n + 20] - 20. * mass * mass).abs() < 1e-14);
        assert!(mass < 1.);
    }

    #[test]
    fn saddle_uses_arithmetic_center_with_high_on_equality() {
        let lines = isolines(&[3., 1., 1., 3.], 2, 2.);
        assert_eq!(lines.len(), 2);
        assert!(lines.iter().all(|l| !l.closed));
        assert!(lines
            .iter()
            .any(|l| l.points.contains(&[0.5, 0.]) && l.points.contains(&[1., 0.5])));
        assert!(lines
            .iter()
            .any(|l| l.points.contains(&[0., 0.5]) && l.points.contains(&[0.5, 1.])));
        let below = isolines(&[3., 0., 0., 3.], 2, 2.);
        assert!(below
            .iter()
            .any(|l| l.points.iter().any(|p| p[0] == 0.) && l.points.iter().any(|p| p[1] == 0.)));
    }

    #[test]
    fn paths_have_exact_linear_intersections_and_closed_loop_without_duplicate_endpoint() {
        let plane = vec![0., 1., 2., 0., 1., 2., 0., 1., 2.];
        let lines = isolines(&plane, 3, 0.25);
        assert_eq!(lines.len(), 1);
        assert!(!lines[0].closed);
        assert_eq!(lines[0].points, vec![[0.25, 0.], [0.25, 1.], [0.25, 2.]]);
        let ring = isolines(&[0., 0., 0., 0., 2., 0., 0., 0., 0.], 3, 1.);
        assert_eq!(ring.len(), 1);
        assert!(ring[0].closed);
        assert_eq!(ring[0].points.len(), 4);
        assert_ne!(ring[0].points.first(), ring[0].points.last());
    }

    #[test]
    fn public_contract_handles_empty_invalid_and_streamed_populations() {
        assert!(contour([], [0., 1., 0., 1.], 10).unwrap().lines.is_empty());
        assert!(contour([], [0., 0., 0., 1.], 10).is_err());
        assert!(contour([], [0., 1., 0., 1.], 3).is_err());
        let r = contour(
            [[0.5, 0.5], [f64::INFINITY, 0.], [2., 2.]],
            [0., 1., 0., 1.],
            10,
        )
        .unwrap();
        assert_eq!((r.included, r.excluded), (1, 2));
        assert_eq!(r.levels.len(), 9);
        assert!(!r.lines.is_empty());
        assert!(r.lines.iter().all(|l| l.closed && l.points.len() >= 13));
        assert!(r
            .lines
            .iter()
            .flat_map(|l| &l.points)
            .flatten()
            .all(|v| v.is_finite() && (0. ..=1.).contains(v)));
        serde_json::to_string(&r).unwrap();
    }
}
