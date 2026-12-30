use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Statistics {
    /// All selected events, including non-finite values.
    pub count: usize,
    /// Selected finite values used by the numerical summaries.
    pub valid_count: usize,
    pub mean: Option<f64>,
    pub median: Option<f64>,
    pub sd: Option<f64>,
    pub cv: Option<f64>,
    pub robust_sd: Option<f64>,
    pub robust_cv: Option<f64>,
    pub p05: Option<f64>,
    pub p25: Option<f64>,
    pub p75: Option<f64>,
    pub p95: Option<f64>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub geometric_mean: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ncf_156: Option<crate::ncf_statistics::NcfStatistics>,
}

/// Sample SD (n-1); CV is a ratio, not a percentage. Robust SD=0.75*IQR.
/// Geometric mean is undefined if any selected finite value is <=0.
pub fn compute_stats(values: &[f32], mask: Option<&[bool]>) -> Result<Statistics, String> {
    if mask.is_some_and(|m| m.len() != values.len()) {
        return Err("mask length must match values".into());
    }
    Ok(match mask {
        None => summarize(values.iter().copied()),
        Some(mask) => summarize(values.iter().zip(mask).filter_map(|(&v, &keep)| keep.then_some(v))),
    })
}

// Shared indices let sparse gates avoid scanning every event for every channel.
// The iteration order, including non-finite observations, is unchanged.
pub(crate) fn compute_rows(values: &[f32], rows: &[usize]) -> Statistics {
    summarize(rows.iter().map(|&i| values[i]))
}

fn summarize(values: impl Iterator<Item = f32>) -> Statistics {
    summarize_population(values, false)
}

pub(crate) fn ncf_rows(values: &[f32], rows: Option<&[usize]>, mask: &[bool]) -> Result<Statistics, String> {
    if mask.len()!=values.len() { return Err("mask length must match values".into()); }
    Ok(match rows {
        Some(rows) => summarize_population(rows.iter().map(|&i| values[i]), true),
        None => summarize_population(values.iter().zip(mask).filter_map(|(&v, &keep)| keep.then_some(v)), true),
    })
}

pub(crate) fn summarize_population(values: impl Iterator<Item = f32>, ncf: bool) -> Statistics {
    let mut result = Statistics::default();
    let mut sorted = Vec::with_capacity(values.size_hint().0);
    let mut mean = 0.0;
    let mut m2 = 0.0;
    let mut log_sum = 0.0;
    let mut positive = true;
    // Count high bits during the required pass over the observations. Leave
    // small groups on the direct selection path to avoid the fixed overhead.
    let mut bins = if values.size_hint().0 >= 65_536 {
        vec![0usize; 1 << RANK_BITS]
    } else {
        Vec::new()
    };
    for value in values {
        result.count += 1;
        if !value.is_finite() {
            continue;
        }
        result.valid_count += 1;
        // Retain the original finite f32 for rank selection. Widen before
        // all arithmetic, including differences between quantile endpoints.
        sorted.push(value);
        if !bins.is_empty() {
            bins[rank_bin(value)] += 1;
        }
        let value = value as f64;
        let delta = value - mean;
        mean += delta / result.valid_count as f64;
        m2 += delta * (value - mean);
        if positive && value > 0.0 {
            log_sum += value.ln();
        } else {
            positive = false;
        }

    }
    if sorted.is_empty() {
        return result;
    }
    // Only the order statistics bracketing the five interpolated quantiles
    // and the two extrema are read below. Partition a scratch copy, preserving
    // observation order for the moments and every input bit in the dataset.
    if sorted.len() < 256 {
        sorted.sort_unstable_by(f32::total_cmp);
    } else {
        let last = sorted.len() - 1;
        let mut ranks = vec![0];
        for p in [0.05, 0.25, 0.5, 0.75, 0.95] {
            let index = last as f64 * p;
            ranks.extend([index.floor() as usize, index.ceil() as usize]);
        }
        ranks.push(last);
        if ncf { crate::ncf_statistics::add_ranks(sorted.len(), &mut ranks); }
        ranks.dedup();
        if bins.is_empty() || !select_in_bins(&mut sorted, &ranks, bins) {
            select_ranks(&mut sorted, &ranks, 0);
        }
    }
    let q = |p: f64| {
        let index = (sorted.len() - 1) as f64 * p;
        let lo = index.floor() as usize;
        let hi = index.ceil() as usize;
        let a = f64::from(sorted[lo]);
        a + (f64::from(sorted[hi]) - a) * (index - lo as f64)
    };
    let median = q(0.5);
    let robust_sd = 0.75 * (q(0.75) - q(0.25));
    result.mean = Some(mean);
    result.median = Some(median);
    result.sd = (sorted.len() > 1).then(|| (m2.max(0.0) / (sorted.len() - 1) as f64).sqrt());
    result.cv = result.sd.filter(|_| mean != 0.0).map(|sd| sd / mean);
    result.robust_sd = Some(robust_sd);
    result.robust_cv = (median != 0.0).then_some(robust_sd / median);
    result.p05 = Some(q(0.05));
    result.p25 = Some(q(0.25));
    result.p75 = Some(q(0.75));
    result.p95 = Some(q(0.95));
    result.min = sorted.first().copied().map(f64::from);
    result.max = sorted.last().copied().map(f64::from);
    if ncf {
        result.ncf_156 = crate::ncf_statistics::calculate(&sorted, mean, result.sd, median);
    }
    result.geometric_mean = positive.then(|| (log_sum / sorted.len() as f64).exp());
    result
}

// Flipping the sign bit on positive floats and inverting negative floats
// makes unsigned integer order agree with total_cmp, including -0 before +0.
const RANK_BITS: u32 = 15;
fn rank_bin(value: f32) -> usize {
    let bits = value.to_bits();
    let sign = ((bits as i32 >> 31) as u32) | 0x8000_0000;
    ((bits ^ sign) >> (32 - RANK_BITS)) as usize
}

// Only the requested slots are defined on return. Keep all original f32
// values in each relevant bin and select the exact ranks inside it. No
// rounding, interpolation across bins, or change to the moment reductions.
fn select_in_bins(values: &mut [f32], ranks: &[usize], mut bins: Vec<usize>) -> bool {
    let mut groups = Vec::with_capacity(ranks.len());
    let (mut base, mut next_rank, mut size) = (0, 0, 0);
    for bin in &mut bins {
        let first = next_rank;
        let end = base + *bin;
        while next_rank < ranks.len() && ranks[next_rank] < end {
            next_rank += 1;
        }
        if first < next_rank {
            let start = size;
            size += *bin;
            // Highly concentrated populations are cheaper to partition
            // directly. Limit the extra scratch space to 1 MiB.
            if size > (values.len() / 4).min(262_144) {
                return false;
            }
            groups.push((&ranks[first..next_rank], base, start..size));
            *bin = start;
        } else {
            *bin = usize::MAX;
        }
        base = end;
    }

    let mut selected = vec![0.0f32; size];
    for &value in values.iter() {
        let slot = &mut bins[rank_bin(value)];
        if *slot != usize::MAX {
            selected[*slot] = value;
            *slot += 1;
        }
    }
    for (ranks, base, range) in groups {
        let group = &mut selected[range];
        select_ranks(group, ranks, base);
        for &rank in ranks {
            values[rank] = group[rank - base];
        }
    }
    true
}

fn select_ranks(values: &mut [f32], ranks: &[usize], offset: usize) {
    if ranks.is_empty() {
        return;
    }
    let mid = ranks.len() / 2;
    let rank = ranks[mid];
    let (left, _, right) = values.select_nth_unstable_by(rank - offset, f32::total_cmp);
    select_ranks(left, &ranks[..mid], offset);
    select_ranks(right, &ranks[mid + 1..], rank + 1);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn high_bit_selection_matches_sorted_ranks_without_quantizing_values() {
        let mut seed = 1729u32;
        let mut values: Vec<_> = (0..130_000)
            .map(|_| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                f32::from_bits(seed)
            })
            .filter(|x| x.is_finite() && *x != 0.0)
            .collect();
        let zeros = values.iter().filter(|x| **x < 0.0).count();
        values.extend([-0.0, 0.0, f32::MAX, f32::from_bits(1)]);
        let mut sorted = values.clone();
        sorted.sort_unstable_by(f32::total_cmp);
        let mut ranks = vec![0, zeros, zeros + 1, values.len() - 1];
        crate::ncf_statistics::add_ranks(values.len(), &mut ranks);
        ranks.dedup();
        let mut bins = vec![0; 1 << RANK_BITS];
        for &value in &values {
            bins[rank_bin(value)] += 1;
        }
        assert!(select_in_bins(&mut values, &ranks, bins));
        for rank in ranks {
            assert_eq!(values[rank].to_bits(), sorted[rank].to_bits());
        }
    }

    #[test]
    fn large_population_moments_and_ncf_summaries_match_direct_selection() {
        for input in [
            (0..131_072)
                .map(|i| ((i * 137) % 100_003 + 1) as f32 / 23.0)
                .collect(),
            (0..131_072)
                .map(|i| match i % 35 {
                    0 => f32::NAN,
                    1 => f32::NEG_INFINITY,
                    2 => 0.0,
                    3 => -0.0,
                    _ => ((i * 137) % 100_003) as f32 - 42_336.0,
                })
                .collect(),
            vec![1.5f32; 131_072],
        ] {
            for ncf in [true, false] {
                let actual = summarize_population(input.iter().copied(), ncf);
                // A filter with no lower size hint forces direct rank selection.
                let direct = summarize_population(input.iter().copied().filter(|_| true), ncf);
                assert_eq!(
                    serde_json::to_string(&actual).unwrap(),
                    serde_json::to_string(&direct).unwrap()
                );
            }
        }
    }

    #[test]
    fn partition_matches_full_sort_for_masked_finite_values() {
        for n in [0, 1, 2, 255, 256, 257, 399, 511, 997, 50_001] {
            let mut values: Vec<f32> = (0..n)
                .map(|i| match i % 97 {
                    0 => f32::NAN,
                    1 => f32::INFINITY,
                    2 => -0.,
                    _ => ((i * 73) % 301) as f32 / 7. - 10.,
                })
                .collect();
            for _ in 0..2 {
                values.reverse();
                let mask = (0..n).map(|i| i % 5 != 0).collect::<Vec<_>>();
                for subset in [None, Some(mask.as_slice())] {
                    let stats = compute_stats(&values, subset).unwrap();
                    let rows: Vec<_> = (0..n).filter(|&i| subset.is_none_or(|m| m[i])).collect();
                    assert_eq!(serde_json::to_value(&stats).unwrap(),
                               serde_json::to_value(compute_rows(&values, &rows)).unwrap());
                    let mut sorted: Vec<_> = values
                        .iter()
                        .enumerate()
                        .filter(|(i, v)| v.is_finite() && subset.is_none_or(|m| m[*i]))
                        .map(|(_, v)| *v as f64)
                        .collect();
                    sorted.sort_unstable_by(f64::total_cmp);
                    assert_eq!(stats.min, sorted.first().copied());
                    assert_eq!(stats.max, sorted.last().copied());
                    assert_eq!(stats.valid_count, sorted.len());
                    if sorted.is_empty() {
                        continue;
                    }
                    for (p, result) in [
                        (0.05, stats.p05),
                        (0.25, stats.p25),
                        (0.5, stats.median),
                        (0.75, stats.p75),
                        (0.95, stats.p95),
                    ] {
                        let r = p * (sorted.len() - 1) as f64;
                        let a = sorted[r.floor() as usize];
                        let b = sorted[r.ceil() as usize];
                        assert_eq!(result, Some(a + (b - a) * (r - r.floor())));
                    }
                }
            }
        }
    }
}

// Additional ranks use the same (n - 1) * p interpolation as the fixed summary.
// The scratch slice contains only finite observations from the selected group.
pub(crate) fn percentiles(values: &mut [f32], requests: &[f64]) -> Vec<Option<f64>> {
    if values.is_empty() {
        return vec![None; requests.len()];
    }
    let positions: Vec<_> = requests.iter().map(|p| (values.len() - 1) as f64 * (p / 100.)).collect();
    let mut ranks: Vec<_> = positions.iter().flat_map(|p| [p.floor() as usize, p.ceil() as usize]).collect();
    ranks.sort_unstable();
    ranks.dedup();
    select_ranks(values, &ranks, 0);
    positions.iter().map(|p| {
        let a = f64::from(values[p.floor() as usize]);
        let b = f64::from(values[p.ceil() as usize]);
        Some(a + (b - a) * p.fract())
    }).collect()
}

// HPCV is a percentage. Require a single connected peak at half height,
// bracketed on both sides. Interpolate crossings between adjacent bin centers.
pub(crate) fn half_peak_cv(values: &[f32], mean: f64) -> Option<f64> {
    const BINS: usize = 256;
    if values.len() < BINS || mean <= 0. || !mean.is_finite() {
        return None;
    }
    let (min, max) = values.iter().fold((f32::INFINITY, f32::NEG_INFINITY),
        |(lo,hi), &v| (lo.min(v), hi.max(v)));
    let width = (f64::from(max) - f64::from(min)) / BINS as f64;
    if width <= 0. { return None; }
    let mut bins = [0u32; BINS];
    for &v in values {
        let i = ((f64::from(v) - f64::from(min)) / width) as usize;
        bins[i.min(BINS - 1)] += 1;
    }
    let half = f64::from(*bins.iter().max()?) / 2.;
    if half < 1.5 { return None; }
    let above = |&n: &u32| f64::from(n) >= half;
    let left = bins.iter().position(above)?;
    let right = bins.iter().rposition(above)?;
    if left == 0 || right == BINS - 1 || !bins[left..=right].iter().all(above) {
        return None;
    }
    let crossing = |i: usize| {
        let a = f64::from(bins[i]);
        i as f64 + (half - a) / (f64::from(bins[i + 1]) - a)
    };
    Some((crossing(right) - crossing(left - 1)) * width / (2.36 * mean) * 100.)
}
