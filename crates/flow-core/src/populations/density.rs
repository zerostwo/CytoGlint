//! Deterministic density estimates on a bounded sample of parent events.
//! Only the fit is sampled. Session masks determine every reported count.
use crate::gates::Shape;
use serde::Serialize;

pub(super) const COFACTOR: f64 = 150.;
pub(super) fn display(x: f64) -> f64 {
    (x / COFACTOR).asinh()
}
fn raw(t: f64) -> f64 {
    t.sinh() * COFACTOR
}

#[derive(Serialize)]
pub(super) struct Fit {
    pub cut: Option<f64>,
    pub manual: bool,
    pub bounds: [f64; 2],
    pub bins: Vec<usize>,
    pub n: usize,
}

fn span(v: &mut [f64]) -> [f64; 2] {
    v.sort_unstable_by(f64::total_cmp);
    if v.is_empty() {
        return [0., 0.];
    }
    let trim = v.len() / 500;
    [v[trim], v[v.len() - 1 - trim]]
}
fn bin(x: f64, [l, h]: [f64; 2], n: usize) -> usize {
    (((x - l) / (h - l) * n as f64) as usize).min(n - 1)
}
fn smooth(line: &[f64]) -> Vec<f64> {
    (0..line.len())
        .map(|i| {
            (line[i.saturating_sub(1)] + 2. * line[i] + line[(i + 1).min(line.len() - 1)]) / 4.
        })
        .collect()
}

pub(super) fn fit(mut values: Vec<f64>, manual: Option<f64>) -> Fit {
    const N: usize = 96;
    let bounds = span(&mut values);
    let [l, h] = bounds;
    let mut bins = vec![0; N];
    for &x in &values {
        bins[bin(x, bounds, N)] += 1;
    }
    let mut out = Fit {
        cut: manual,
        manual: manual.is_some(),
        bounds,
        bins,
        n: values.len(),
    };
    if manual.is_some() || out.n < 100 || h - l < 0.25 {
        return out;
    }
    let mut y: Vec<_> = out.bins.iter().map(|&v| v as f64).collect();
    for _ in 0..10 {
        y = smooth(&y);
    }
    let peaks: Vec<_> = (0..N)
        .filter(|&i| y[i] >= 3. && (i == 0 || y[i] > y[i - 1]) && (i == N - 1 || y[i] >= y[i + 1]))
        .collect();
    let mut best = 0.;
    for pair in peaks.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        if b - a < 14 {
            continue;
        }
        let floor = y[a..=b].iter().copied().fold(f64::INFINITY, f64::min);
        let weak = y[a].min(y[b]);
        if floor > weak * 0.45 {
            continue;
        }
        // Choose the middle of a flat valley, avoiding a gate on a peak's shoulder.
        let low: Vec<_> = (a..=b).filter(|&i| y[i] <= floor + weak * 0.04).collect();
        let k = low[low.len() / 2];
        let left: usize = out.bins[..k].iter().sum();
        if left.min(out.n - left) < 20.max(out.n / 100) {
            continue;
        }
        let score = (weak - floor) * (b - a) as f64;
        if score > best {
            best = score;
            out.cut = Some(raw(l + (h - l) * (k as f64 + 0.5) / N as f64));
        }
    }
    out
}

fn hull(mut points: Vec<[f64; 2]>) -> Vec<[f64; 2]> {
    points.sort_unstable_by(|a, b| a.partial_cmp(b).unwrap());
    points.dedup();
    let mut path: Vec<[f64; 2]> = vec![];
    for _ in 0..2 {
        let start = path.len();
        for &[x, y] in &points {
            while path.len() >= start + 2 {
                let [u, v] = path[path.len() - 2];
                let [p, q] = path[path.len() - 1];
                if (p - u) * (y - v) > (q - v) * (x - u) {
                    break;
                }
                path.pop();
            }
            path.push([x, y]);
        }
        path.pop();
        points.reverse();
    }
    path
}

pub(super) fn islands(points: &[[f64; 2]]) -> Vec<Shape> {
    const N: usize = 64;
    if points.len() < 100 {
        return vec![];
    }
    let [x, y] = [0, 1].map(|i| span(&mut points.iter().map(|p| p[i]).collect::<Vec<_>>()));
    if x[1] <= x[0] || y[1] <= y[0] {
        return vec![];
    }
    let mut grid = vec![0.; N * N];
    for &[u, v] in points {
        if u >= x[0] && u <= x[1] && v >= y[0] && v <= y[1] {
            grid[bin(u, x, N) + N * bin(v, y, N)] += 1.;
        }
    }
    let mut z = grid.clone();
    for _ in 0..8 {
        // Blur one axis then transpose. Each pair performs a 2D binomial blur.
        let mut tmp = vec![0.; N * N];
        for (j, row) in z.chunks(N).enumerate() {
            for (i, v) in smooth(row).into_iter().enumerate() {
                tmp[i * N + j] = v;
            }
        }
        z = tmp;
    }
    let peak = z.iter().copied().fold(0., f64::max);
    let mean = points.len() as f64 / (N * N) as f64;
    if peak < 3. * mean {
        return vec![];
    }
    let level = (0.08 * peak).max(1.3 * mean).max(0.3);
    let mut hot: Vec<_> = z.iter().map(|&v| v >= level).collect();
    let mut groups = vec![];
    for k in 0..hot.len() {
        if !hot[k] {
            continue;
        }
        hot[k] = false;
        let mut queue = vec![k];
        let mut mass = 0.;
        let mut corners = vec![];
        while let Some(i) = queue.pop() {
            mass += grid[i];
            let (a, b) = (i % N, i / N);
            for u in a..=a + 1 {
                for v in b..=b + 1 {
                    corners.push([
                        x[0] + (x[1] - x[0]) * u as f64 / N as f64,
                        y[0] + (y[1] - y[0]) * v as f64 / N as f64,
                    ]);
                }
            }
            for u in a.saturating_sub(1)..=(a + 1).min(N - 1) {
                for v in b.saturating_sub(1)..=(b + 1).min(N - 1) {
                    let j = u + N * v;
                    if hot[j] {
                        hot[j] = false;
                        queue.push(j);
                    }
                }
            }
        }
        if mass >= 20f64.max(points.len() as f64 * 0.02) {
            groups.push((
                mass,
                Shape::Polygon {
                    vertices: hull(corners),
                },
            ));
        }
    }
    groups.sort_by(|a, b| b.0.total_cmp(&a.0));
    groups.into_iter().take(5).map(|(_, shape)| shape).collect()
}
