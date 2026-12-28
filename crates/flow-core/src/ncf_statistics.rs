//! Additional figures for the imported NCF 1.5.6 review. Standard FlowForge
//! summaries remain available on the same events. These are empirical display
//! conventions, not general-purpose quantile definitions.
use serde::{Deserialize, Serialize};

const P: [f64; 9] = [0.05, 0.10, 0.20, 0.25, 0.75, 0.80, 0.84, 0.90, 0.95];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NcfStatistics {
    pub mean: f64,
    pub cv: Option<f64>,
    pub robust_sd: f64,
    pub robust_cv: Option<f64>,
    pub p05: f64,
    pub p10: f64,
    pub p20: f64,
    pub p25: f64,
    pub p75: f64,
    pub p80: f64,
    pub p84: f64,
    pub p90: f64,
    pub p95: f64,
}

// The .9 offset and the use of n (not n-1) for the weight reproduce the
// recorded values, even when a high percentile extrapolates below its lower
// neighbor. Do not substitute these for the conventional FlowForge quantiles.
fn ranks(n: usize, p: f64) -> [usize; 2] {
    let position = (n - 1) as f64 * p;
    [position as usize, ((position + 0.9) as usize).min(n - 1)]
}

fn middle_pairs(n: usize) -> [[usize; 2]; 2] {
    let m = n / 2;
    let (a, b) = ((m - 1) / 2, m / 2);
    [[a, b], [n - m + a, n - m + b]]
}

pub(crate) fn add_ranks(n: usize, out: &mut Vec<usize>) {
    for p in P {
        out.extend(ranks(n, p));
    }
    out.extend(middle_pairs(n).into_iter().flatten());
    out.sort_unstable();
}

pub(crate) fn calculate(
    sorted: &[f32],
    mean: f64,
    sd: Option<f64>,
    median: f64,
) -> Option<NcfStatistics> {
    let n = sorted.len();
    if n < 2 {
        return None;
    }
    let mean = mean as f32 as f64;
    let [lower, upper] = middle_pairs(n).map(|[a, b]| (sorted[a] as f64 + sorted[b] as f64) / 2.);
    let robust_sd = 0.75 * (upper - lower);
    let [p05, p10, p20, p25, p75, p80, p84, p90, p95] = P.map(|p| {
        let [i, j] = ranks(n, p);
        let a = sorted[i] as f64;
        a + (sorted[j] as f64 - a) * (1. + i as f64 - n as f64 * p)
    });
    Some(NcfStatistics {
        mean,
        cv: sd.filter(|_| mean != 0.).map(|sd| sd / mean),
        robust_sd,
        robust_cv: (median != 0.).then(|| robust_sd / median),
        p05,
        p10,
        p20,
        p25,
        p75,
        p80,
        p84,
        p90,
        p95,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn median_of_exclusive_halves_and_percentile_weights() {
        let a = calculate(&[1., 2., 3., 7., 10.], 4.6, Some(3.), 3.).unwrap();
        assert_eq!(a.robust_sd, 5.25);
        assert_eq!(a.mean, 4.6_f32 as f64);
        assert!((a.p05 - 1.75).abs() < 1e-12);
        assert_eq!(a.p75, 7.);
        let b = calculate(&[1., 2., 4., 9.], 4., None, 3.).unwrap();
        assert_eq!(b.robust_sd, 3.75);
        assert_eq!(b.p25, 1.);
        assert_eq!(b.p75, 4.);
        assert!(calculate(&[1.], 1., None, 1.).is_none());
    }
}
