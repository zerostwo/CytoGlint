//! Independent adaptive density contour proposal, informed by retained managed-code research.
//! All events contribute; memory for density/contours is bounded by a 256-square grid.
//! See docs/AUTO-SCATTER-IMPLEMENTATION.md for intentional differences and evidence limits.
use serde::Serialize;
use std::f64::consts::PI;

const GRID: usize = 256;
const BORDER: usize = 16;
const EXT: usize = GRID + BORDER * 2;

#[derive(Clone, Debug, Serialize)]
pub struct ScatterPassReport {
    /// Raw coordinates: xmin, xmax, ymin, ymax.
    pub bounds: [f64; 4],
    pub grid_size: usize,
    pub grid_events: usize,
    pub density_levels: usize,
    pub threshold: f64,
    pub lower_mass_fraction: f64,
    pub contour_components: usize,
    pub selected_mass_fraction: f64,
    pub closed: bool,
    pub bandwidth_radius_min: usize,
    pub bandwidth_radius_max: usize,
}
#[derive(Clone, Debug, Serialize)]
pub struct ScatterProposal {
    pub method: String,
    pub raw_vertices: Vec<[f64; 2]>,
    /// Final simplified polygon bounds in raw coordinates.
    pub bounds: [f64; 4],
    pub input_events: usize,
    pub finite_events: usize,
    /// Exact membership of all finite input pairs in the returned polygon.
    pub included_events: usize,
    pub passes: Vec<ScatterPassReport>,
    pub warnings: Vec<String>,
}

/// Ranges are the raw channel upper limits (post-gain must already be applied by caller).
/// A Main polygon is a dominant scatter population proposal, not a singlet classifier.
pub fn propose_scatter(
    x: &[f32],
    y: &[f32],
    x_range: f64,
    y_range: f64,
) -> Result<ScatterProposal, String> {
    if x.len() != y.len() || x.len() <= 10 {
        return Err("Scatter auto gate requires equal columns and more than 10 events".into());
    }
    if !x_range.is_finite() || !y_range.is_finite() || x_range <= 1. || y_range <= 1. {
        return Err("Scatter auto gate requires finite channel ranges greater than one".into());
    }
    let finite_events = x
        .iter()
        .zip(y)
        .filter(|(a, b)| a.is_finite() && b.is_finite())
        .count();
    if finite_events <= 10 {
        return Err("Scatter auto gate requires more than 10 finite event pairs".into());
    }
    let bx = autoscale(x, y, x_range)?;
    let by = autoscale(y, x, y_range)?;
    let mut bounds = [bx[0], bx[1], by[0], by[1]];
    let mut passes = Vec::with_capacity(2);
    let mut polygon = vec![];
    let mut warnings=vec!["Independent adaptive-density contour proposal; vendor numerical equivalence is unverified; Main does not establish singlet purity".into()];
    if finite_events != x.len() {
        warnings.push(format!(
            "Excluded {} nonfinite event pairs from scatter auto gating",
            x.len() - finite_events
        ));
    }
    for pass in 0..2 {
        let (contour, report) = density_pass(x, y, bounds)?;
        if !report.closed {
            warnings.push(format!(
                "Scatter pass {} selected an open boundary contour, closed with a straight segment",
                pass + 1
            ));
        }
        polygon = contour;
        passes.push(report);
        if pass == 0 {
            let b = polygon_bounds(&polygon);
            let w = b[1] - b[0];
            let h = b[3] - b[2];
            bounds = [
                (b[0] - w).max(1.),
                (b[1] + w).min(x_range),
                (b[2] - h).max(1.),
                (b[3] + h).min(y_range),
            ];
        }
    }
    let (raw_vertices, fallback) = simplify(&polygon)?;
    if fallback {
        warnings.push("Polygon simplification used the eight-point uniform fallback".into());
    }
    let included_events = x
        .iter()
        .zip(y)
        .filter(|(a, b)| {
            a.is_finite() && b.is_finite() && contains(&raw_vertices, [**a as f64, **b as f64])
        })
        .count();
    if included_events == 0 {
        return Err("Scatter contour contains no input events after simplification".into());
    }
    Ok(ScatterProposal {
        method: "adaptive_scatter_256_v1".into(),
        bounds: polygon_bounds(&raw_vertices),
        raw_vertices,
        input_events: x.len(),
        finite_events,
        included_events,
        passes,
        warnings,
    })
}

/// 1024 endpoint bins, outward bin choice when a tail crosses its target count.
fn autoscale(values: &[f32], partner: &[f32], range: f64) -> Result<[f64; 2], String> {
    let mut min = f64::INFINITY;
    let mut max = f64::NEG_INFINITY;
    let mut count = 0;
    for (&a, &b) in values.iter().zip(partner) {
        if a.is_finite() && b.is_finite() {
            min = min.min(a as f64);
            max = max.max(a as f64);
            count += 1;
        }
    }
    if max - min <= 1e-7 {
        return Err("Scatter auto gate cannot fit a constant or degenerate axis".into());
    }
    let mut hist = [0usize; 1024];
    for (&a, &b) in values.iter().zip(partner) {
        if a.is_finite() && b.is_finite() {
            let bin = (((a as f64 - min) / (max - min) * 1023.) as usize).min(1023);
            hist[bin] += 1;
        }
    }
    let target = count as f64 * 0.02;
    let tail = |reverse: bool| {
        let mut cumulative = 0;
        let mut result = if reverse { 1023 } else { 0 };
        for j in 0..1024 {
            let i = if reverse { 1023 - j } else { j };
            cumulative += hist[i];
            if cumulative as f64 >= target {
                result = if cumulative as f64 == target {
                    i
                } else if reverse {
                    (i + 1).min(1023)
                } else {
                    i.saturating_sub(1)
                };
                break;
            }
        }
        min + result as f64 * (max - min) / 1023.
    };
    let lo = tail(false);
    let hi = tail(true);
    let width = hi - lo;
    let result = [(lo - width).max(1.), (hi + width).min(range)];
    if !result[0].is_finite() || !result[1].is_finite() || result[1] - result[0] <= 1e-7 {
        return Err("Scatter auto gate autoscale is empty after channel-range confinement".into());
    }
    Ok(result)
}
fn grid_events(x: &[f32], y: &[f32], b: [f64; 4]) -> Result<(Vec<f64>, usize), String> {
    if b[1] - b[0] <= 1e-7 || b[3] - b[2] <= 1e-7 {
        return Err("Scatter auto gate refinement produced a degenerate range".into());
    }
    let mut grid = vec![0.; GRID * GRID];
    let mut count = 0;
    for (&a, &c) in x.iter().zip(y) {
        if !a.is_finite() || !c.is_finite() {
            continue;
        }
        let xx = ((a as f64 - b[0]) / (b[1] - b[0]) * 255.).round();
        let yy = ((c as f64 - b[2]) / (b[3] - b[2]) * 255.).round();
        if (0. ..=255.).contains(&xx) && (0. ..=255.).contains(&yy) {
            grid[yy as usize * GRID + xx as usize] += 1.;
            count += 1;
        }
    }
    if count <= 10 {
        return Err("Scatter auto gate has too few events within its density grid".into());
    }
    Ok((grid, count))
}
/// One target advancement per sorted cell, matching the recovered mass-level scan.
fn mass_levels(values: &[f64], number: usize) -> Vec<f64> {
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    let total: f64 = sorted.iter().sum();
    let mut cumulative = 0.;
    let mut target = 1;
    let mut levels = vec![];
    for value in sorted {
        cumulative += value;
        if value > 1e-7 && cumulative >= total * target as f64 / (number + 1) as f64 {
            if levels.last() != Some(&value) {
                levels.push(value);
            }
            target += 1;
            if target > number {
                break;
            }
        }
    }
    levels
}
fn fold(i: isize, n: usize) -> usize {
    if i < 0 {
        (-i - 1) as usize
    } else if i >= n as isize {
        2 * n - 1 - i as usize
    } else {
        i as usize
    }
}
fn reflected(grid: &[f64]) -> Vec<f64> {
    let mut ext = vec![0.; EXT * EXT];
    for y in 0..EXT {
        for x in 0..EXT {
            ext[y * EXT + x] = grid[fold(y as isize - BORDER as isize, GRID) * GRID
                + fold(x as isize - BORDER as isize, GRID)];
        }
    }
    ext
}
fn gaussian_1d(sigma: f64, radius: usize) -> Vec<f64> {
    (0..=2 * radius)
        .map(|i| {
            let z = (i as f64 - radius as f64) / sigma;
            (-0.5 * z * z).exp() / ((2. * PI).sqrt() * sigma)
        })
        .collect()
}
/// The extended array has constant exterior boundaries, not a second reflected halo.
fn preliminary(ext: &[f64], sigma: f64) -> Vec<f64> {
    let r = (3. * sigma) as usize;
    let k = gaussian_1d(sigma, r);
    let mut temp = vec![0.; EXT * EXT];
    let mut out = vec![0.; EXT * EXT];
    for y in 0..EXT {
        for x in 0..EXT {
            temp[y * EXT + x] = k
                .iter()
                .enumerate()
                .map(|(i, w)| {
                    ext[y * EXT
                        + (x as isize + i as isize - r as isize).clamp(0, EXT as isize - 1)
                            as usize]
                        * w
                })
                .sum();
        }
    }
    for y in 0..EXT {
        for x in 0..EXT {
            out[y * EXT + x] = k
                .iter()
                .enumerate()
                .map(|(i, w)| {
                    temp[(y as isize + i as isize - r as isize).clamp(0, EXT as isize - 1) as usize
                        * EXT
                        + x]
                        * w
                })
                .sum();
        }
    }
    out
}
fn interpolate(levels: &[f64], widths: &[f64], value: f64) -> f64 {
    if levels.len() == 1 || value <= levels[0] {
        return widths[0];
    }
    for i in 1..levels.len() {
        if value < levels[i] {
            let t = (value - levels[i - 1]) / (levels[i] - levels[i - 1]);
            return widths[i - 1] + t * (widths[i] - widths[i - 1]);
        }
    }
    widths[levels.len() - 1]
}
fn adaptive_density(grid: &[f64]) -> Result<(Vec<f64>, usize, usize, usize), String> {
    let n = mass_levels(grid, 9).len();
    if n == 0 {
        return Err("Scatter density has no positive mass levels".into());
    }
    let widths: Vec<_> = (0..9)
        .map(|i| 256. / 12. / 4. + (256. / 28. / 4. - 256. / 12. / 4.) * i as f64 / 8.)
        .collect();
    let ext = reflected(grid);
    let pilot = preliminary(&ext, 4_f64.max(widths[n - 1]));
    let interior: Vec<_> = (0..GRID)
        .flat_map(|y| (0..GRID).map(move |x| (y + BORDER) * EXT + x + BORDER))
        .map(|i| pilot[i])
        .collect();
    let levels = mass_levels(&interior, n);
    if levels.len() != n {
        return Err("Scatter pilot density has collapsed adaptive mass levels".into());
    }
    let min_radius = (widths[n - 1] * 3.) as usize;
    let max_radius = (widths[0] * 3.) as usize;
    let kernels: Vec<_> = (min_radius..=max_radius)
        .map(|r| gaussian_1d(r as f64 / 3., r))
        .collect();
    let mut density = vec![0.; GRID * GRID];
    // Deposit occupied reflected bins. Each source gets its own quantized bandwidth;
    // no event list is copied and no per-event convolution is performed.
    for sy in 0..EXT {
        for sx in 0..EXT {
            let i = sy * EXT + sx;
            let count = ext[i];
            if count < 1. {
                continue;
            }
            let r = ((interpolate(&levels, &widths, pilot[i]) * 3.) as usize)
                .clamp(min_radius, max_radius);
            let k = &kernels[r - min_radius];
            let y0 = sy.saturating_sub(r).max(BORDER);
            let y1 = (sy + r).min(BORDER + GRID - 1);
            let x0 = sx.saturating_sub(r).max(BORDER);
            let x1 = (sx + r).min(BORDER + GRID - 1);
            if y0 > y1 || x0 > x1 {
                continue;
            }
            for dy in y0..=y1 {
                let scale = count * k[dy + r - sy];
                let row = (dy - BORDER) * GRID;
                for dx in x0..=x1 {
                    density[row + dx - BORDER] += scale * k[dx + r - sx];
                }
            }
        }
    }
    Ok((density, n, min_radius, max_radius))
}
fn threshold(density: &[f64]) -> Result<(f64, f64, f64), String> {
    let mut sorted = density.to_vec();
    sorted.sort_by(f64::total_cmp);
    let total: f64 = sorted.iter().sum();
    if !total.is_finite() || total <= 1e-7 {
        return Err("Scatter density mass is empty or nonfinite".into());
    }
    let mut cumulative = 0.;
    for v in sorted {
        cumulative += v;
        if v > 1e-7 && cumulative >= 0.1 * total {
            return Ok((v, cumulative / total, total));
        }
    }
    Err("Scatter density has no valid mass threshold".into())
}
#[derive(Clone)]
struct Path {
    points: Vec<[f64; 2]>,
    integer_points: Vec<[f64; 2]>,
    closed: bool,
}
/// Marching squares uses stable grid-edge IDs, linear edge interpolation and mean
/// cell value for diagonal ambiguity. Traversal order is deliberately deterministic.
fn contours(density: &[f64], level: f64) -> Vec<Path> {
    let horizontal = GRID * (GRID - 1);
    let mut nodes = vec![[0.; 2]; 2 * horizontal];
    let mut adj = vec![Vec::<(usize, usize)>::new(); 2 * horizontal];
    let mut segment_cells = Vec::new();
    let mut segments = 0;
    for y in 0..GRID - 1 {
        for x in 0..GRID - 1 {
            let values = [
                density[y * GRID + x],
                density[y * GRID + x + 1],
                density[(y + 1) * GRID + x + 1],
                density[(y + 1) * GRID + x],
            ];
            let high = values.map(|v| v >= level);
            let ids = [
                y * (GRID - 1) + x,
                horizontal + y * GRID + x + 1,
                (y + 1) * (GRID - 1) + x,
                horizontal + y * GRID + x,
            ];
            let positions = [
                [x as f64, y as f64],
                [x as f64 + 1., y as f64],
                [x as f64 + 1., y as f64 + 1.],
                [x as f64, y as f64 + 1.],
            ];
            let mut crossed = vec![];
            for edge in 0..4 {
                let next = (edge + 1) % 4;
                if high[edge] != high[next] {
                    let t = ((level - values[edge]) / (values[next] - values[edge])).clamp(0., 1.);
                    nodes[ids[edge]] = [
                        positions[edge][0] + t * (positions[next][0] - positions[edge][0]),
                        positions[edge][1] + t * (positions[next][1] - positions[edge][1]),
                    ];
                    crossed.push(edge);
                }
            }
            let pairs = if crossed.len() == 2 {
                vec![(crossed[0], crossed[1])]
            } else if crossed.len() == 4 {
                let centre = values.iter().sum::<f64>() / 4. >= level;
                if high[0] == centre {
                    vec![(0, 1), (2, 3)]
                } else {
                    vec![(0, 3), (1, 2)]
                }
            } else {
                vec![]
            };
            for (a, b) in pairs {
                adj[ids[a]].push((ids[b], segments));
                adj[ids[b]].push((ids[a], segments));
                segment_cells.push([x as f64, y as f64]);
                segments += 1;
            }
        }
    }
    let mut visited = vec![false; segments];
    let mut result = vec![];
    // Boundary paths first, then interior closed loops. A path uses each edge once.
    let starts = (0..nodes.len())
        .filter(|i| adj[*i].len() == 1)
        .chain((0..nodes.len()).filter(|i| adj[*i].len() == 2));
    for start in starts {
        if adj[start].iter().all(|(_, s)| visited[*s]) {
            continue;
        }
        let mut points = vec![nodes[start]];
        let mut integer_points = vec![];
        let mut current = start;
        let mut closed = false;
        while let Some(&(next, segment)) = adj[current].iter().find(|(_, s)| !visited[*s]) {
            visited[segment] = true;
            integer_points.push(segment_cells[segment]);
            current = next;
            points.push(nodes[current]);
            if current == start {
                closed = true;
                break;
            }
        }
        if !closed {
            if let Some(last) = integer_points.last().copied() {
                integer_points.push(last);
            }
        }
        let minimum = if closed { 13 } else { 5 };
        if integer_points.len() >= minimum {
            result.push(Path {
                points,
                integer_points,
                closed,
            });
        }
    }
    result
}
fn contains_strict(poly: &[[f64; 2]], p: [f64; 2]) -> bool {
    let mut inside = false;
    let mut previous = poly[poly.len() - 1];
    for &next in poly {
        if (previous[1] > p[1]) != (next[1] > p[1])
            && p[0]
                < (next[0] - previous[0]) * (p[1] - previous[1]) / (next[1] - previous[1])
                    + previous[0]
        {
            inside = !inside;
        }
        previous = next;
    }
    inside
}
fn contains(poly: &[[f64; 2]], p: [f64; 2]) -> bool {
    let mut inside = false;
    let mut prev = poly[poly.len() - 1];
    for &next in poly {
        let cross = (next[0] - prev[0]) * (p[1] - prev[1]) - (next[1] - prev[1]) * (p[0] - prev[0]);
        if cross == 0.
            && p[0] >= prev[0].min(next[0])
            && p[0] <= prev[0].max(next[0])
            && p[1] >= prev[1].min(next[1])
            && p[1] <= prev[1].max(next[1])
        {
            return true;
        }
        if (prev[1] > p[1]) != (next[1] > p[1])
            && p[0] < (next[0] - prev[0]) * (p[1] - prev[1]) / (next[1] - prev[1]) + prev[0]
        {
            inside = !inside;
        }
        prev = next;
    }
    inside
}
fn polygon_bounds(poly: &[[f64; 2]]) -> [f64; 4] {
    poly.iter().fold(
        [
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
        ],
        |b, p| {
            [
                b[0].min(p[0]),
                b[1].max(p[0]),
                b[2].min(p[1]),
                b[3].max(p[1]),
            ]
        },
    )
}
fn density_pass(
    x: &[f32],
    y: &[f32],
    bounds: [f64; 4],
) -> Result<(Vec<[f64; 2]>, ScatterPassReport), String> {
    let (grid, grid_events) = grid_events(x, y, bounds)?;
    let (density, density_levels, rmin, rmax) = adaptive_density(&grid)?;
    let (level, fraction, total) = threshold(&density)?;
    let paths = contours(&density, level);
    if paths.is_empty() {
        return Err("Scatter density has no usable contour".into());
    }
    let mut best = None;
    let mut best_mass = 0.;
    for (i, path) in paths.iter().enumerate() {
        let b = polygon_bounds(&path.integer_points);
        let mut mass = 0.;
        for y in (b[2].floor().max(0.) as usize)..=(b[3].ceil().min(255.) as usize) {
            for x in (b[0].floor().max(0.) as usize)..=(b[1].ceil().min(255.) as usize) {
                let v = density[y * GRID + x];
                if v >= level && contains_strict(&path.integer_points, [x as f64, y as f64]) {
                    mass += v;
                }
            }
        }
        if mass > best_mass {
            best = Some(i);
            best_mass = mass;
        }
    }
    let path = &paths[best.ok_or("Scatter contours enclose no thresholded density mass")?];
    let polygon: Vec<_> = path
        .points
        .iter()
        .map(|p| {
            [
                bounds[0] + (p[0] + 1.) * (bounds[1] - bounds[0]) / GRID as f64,
                bounds[2] + (p[1] + 1.) * (bounds[3] - bounds[2]) / GRID as f64,
            ]
        })
        .collect();
    Ok((
        polygon,
        ScatterPassReport {
            bounds,
            grid_size: GRID,
            grid_events,
            density_levels,
            threshold: level,
            lower_mass_fraction: fraction,
            contour_components: paths.len(),
            selected_mass_fraction: best_mass / total,
            closed: path.closed,
            bandwidth_radius_min: rmin,
            bandwidth_radius_max: rmax,
        },
    ))
}
fn distance(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let norm = dx * dx + dy * dy;
    let t = if norm == 0. {
        0.
    } else {
        (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / norm).clamp(0., 1.)
    };
    (p[0] - a[0] - t * dx).hypot(p[1] - a[1] - t * dy)
}
fn rdp(poly: &[[f64; 2]], epsilon: f64) -> Vec<[f64; 2]> {
    let mut keep = vec![false; poly.len()];
    keep[0] = true;
    keep[poly.len() - 1] = true;
    let mut stack = vec![(0, poly.len() - 1)];
    while let Some((start, end)) = stack.pop() {
        let mut farthest = None;
        let mut max = epsilon;
        for i in start + 1..end {
            let d = distance(poly[i], poly[start], poly[end]);
            if d > max {
                farthest = Some(i);
                max = d;
            }
        }
        if let Some(i) = farthest {
            keep[i] = true;
            stack.push((start, i));
            stack.push((i, end));
        }
    }
    poly.iter()
        .zip(keep)
        .filter_map(|(p, k)| k.then_some(*p))
        .collect()
}
fn simplify(poly: &[[f64; 2]]) -> Result<(Vec<[f64; 2]>, bool), String> {
    let mut points = poly.to_vec();
    if points.first() == points.last() {
        points.pop();
    }
    points.dedup();
    if points.len() < 3 {
        return Err("Scatter contour is degenerate".into());
    }
    let mut selected = points.clone();
    let mut epsilon = 0.1;
    while selected.len() > 8 && epsilon < 1000. {
        let candidate = rdp(&points, epsilon);
        if candidate.len() <= 8 {
            selected = candidate;
            break;
        }
        epsilon *= 1.2;
    }
    let fallback = selected.len() > 8;
    if fallback {
        selected = (0..8)
            .map(|i| points[(i as f64 * (points.len() - 1) as f64 / 7.).round_ties_even() as usize])
            .collect();
    }
    if selected.len() < 3 {
        return Err("Scatter contour collapsed during simplification".into());
    }
    crate::gates::Shape::Polygon {
        vertices: selected.clone(),
    }
    .validate()
    .map_err(|_| "Scatter contour has invalid simplified geometry".to_string())?;
    Ok((selected, fallback))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reflection_repeats_the_edge_and_nearest_bins_use_half_away_rounding() {
        assert_eq!(
            (fold(-1, 256), fold(-2, 256), fold(256, 256), fold(257, 256)),
            (0, 1, 255, 254)
        );
        let x = vec![0.5, 1.5, 2.5, 255.49, 255.5, -0.5];
        let y = vec![30.; 6];
        let mut xx = x.clone();
        let mut yy = y.clone();
        xx.extend([10.; 12]);
        yy.extend([30.; 12]);
        let (g, n) = grid_events(&xx, &yy, [0., 255., 0., 255.]).unwrap();
        assert_eq!(n, 16);
        assert_eq!(g[30 * GRID + 1], 1.);
        assert_eq!(g[30 * GRID + 2], 1.);
        assert_eq!(g[30 * GRID + 3], 1.);
        assert_eq!(g[30 * GRID + 255], 1.);
    }
    #[test]
    fn gaussian_kernel_is_continuous_density_not_discrete_renormalization() {
        let k = gaussian_1d(4., 12);
        assert!((k[12] - 1. / ((2. * PI).sqrt() * 4.)).abs() < 1e-15);
        let mass: f64 = k.iter().sum();
        assert!(mass < 1. && mass > 0.99);
        assert_eq!(interpolate(&[2., 4., 8.], &[5., 4., 3.], 3.), 4.5);
        assert_eq!(interpolate(&[2., 4., 8.], &[5., 4., 3.], 20.), 3.);
    }
    #[test]
    fn contour_threshold_is_mass_weighted_and_saddle_pairing_uses_cell_mean() {
        let (t, f, total) = threshold(&[0., 1., 1., 8.]).unwrap();
        assert_eq!(t, 1.);
        assert_eq!(total, 10.);
        assert_eq!(f, 0.1);
        // The standard four-corner ambiguity is resolved before graph stitching;
        // two isolated diagonal peaks form two components if the centre is below level.
        let mut density = vec![0.; GRID * GRID];
        for y in 20..30 {
            for x in 20..30 {
                density[y * GRID + x] = 2.;
            }
        }
        for y in 30..40 {
            for x in 30..40 {
                density[y * GRID + x] = 2.;
            }
        }
        let separate = contours(&density, 1.1);
        let joined = contours(&density, 0.9);
        assert_eq!(separate.len(), 2);
        assert_eq!(joined.len(), 1);
        assert!(separate
            .iter()
            .all(|p| p.closed && !p.integer_points.is_empty()));
    }
}
