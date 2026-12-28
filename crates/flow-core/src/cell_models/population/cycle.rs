//! Constrained peaks share the same parameterization in both cycle models.
//! Fixed CVs and mean ratios are identities in every residual evaluation.
use super::{Fit, Histogram, Request};
use crate::advanced::{djf_model, DjfParameters};
use crate::cell_models::{
    bounded_fit, estimate_shifts, gaussian, watson_model, CellCycleCurves, GaussianPeak,
    WatsonParameters,
};
use serde_json::json;

fn seeds(h: &Histogram, r: &Request) -> Result<(f64, f64), String> {
    let ratio = r.g2_g1_ratio;
    let peaks = h
        .peaks()
        .into_iter()
        .filter(|&i| h.x[i] > 0.)
        .collect::<Vec<_>>();
    let nearest = |expected: f64| {
        peaks
            .iter()
            .map(|&i| h.x[i])
            .filter(|x| (x - expected).abs() < expected * 0.30)
            .min_by(|a, b| (a - expected).abs().total_cmp(&(b - expected).abs()))
    };
    let msg =
        "Two positive peaks were not resolved. Specify G1 and G2 means or one mean and a ratio.";
    let pair = match (r.g1_mean, r.g2_mean, ratio) {
        (Some(m1), Some(m2), Some(q)) if (m2 - m1 * q).abs() > 1e-8 * m2.abs() => {
            if r.fixed("g1_mean") && r.fixed("g2_mean") && r.fixed("g2_g1_ratio") {
                return Err("Fixed G1, G2 and G2/G1 conflict".into());
            }
            if r.fixed("g2_mean") && !r.fixed("g1_mean") {
                (m2 / q, m2)
            } else if r.fixed("g2_g1_ratio") || !r.fixed("g2_mean") {
                (m1, m1 * q)
            } else {
                (m1, m2)
            }
        }
        (Some(m1), Some(m2), _) => (m1, m2),
        (Some(m1), None, q) => (
            m1,
            q.map(|v| m1 * v).or_else(|| nearest(2. * m1)).ok_or(msg)?,
        ),
        (None, Some(m2), q) => (
            q.map(|v| m2 / v).or_else(|| nearest(m2 * 0.5)).ok_or(msg)?,
            m2,
        ),
        (None, None, q) => {
            let expected = q.unwrap_or(2.);
            let smooth = h.smoothed();
            let mut best = None;
            let mut score = 0.;
            for (k, &a) in peaks.iter().enumerate() {
                for &b in &peaks[k + 1..] {
                    let distance = (h.x[b] / h.x[a] / expected - 1.).abs();
                    let support = (smooth[a] * smooth[b]).sqrt() / (1. + 100. * distance.powi(2));
                    if distance < 0.30 && support > score {
                        score = support;
                        best = Some((h.x[a], q.map_or(h.x[b], |v| h.x[a] * v)));
                    }
                }
            }
            best.ok_or(msg)?
        }
    };
    Ok(pair)
}

const CONFLICT: &str = "G1 and G2 limits conflict with peak positions or a fixed ratio";

#[derive(Clone, Copy)]
struct Limits {
    low: f64,
    high: f64,
}

impl Limits {
    fn checked(
        h: &Histogram,
        low: Option<f64>,
        high: Option<f64>,
        seed: Option<f64>,
    ) -> Result<Self, String> {
        let lo = low.unwrap_or(h.min);
        let hi = high.unwrap_or(h.max);
        if !lo.is_finite() || !hi.is_finite() || lo < h.min || hi > h.max || lo >= hi || hi <= 0. {
            return Err("Peak limits must be finite and ordered within the fit range".into());
        }
        if seed.is_some_and(|m| m < lo || m > hi || m <= 0.) {
            return Err(CONFLICT.into());
        }
        Ok(Self {
            low: lo.max(0.),
            high: hi,
        })
    }

    // Include boundaries even if the requested interval lies between bin centres.
    fn candidates(&self, h: &Histogram, specified: Option<f64>) -> Vec<f64> {
        if let Some(m) = specified {
            return vec![m];
        }
        let mut x =
            h.x.iter()
                .map(|v| v.clamp(self.low, self.high))
                .collect::<Vec<_>>();
        x.dedup();
        x
    }
}

fn constrained_seeds(h: &Histogram, r: &Request) -> Result<(f64, f64), String> {
    let left = Limits::checked(h, r.g1_min, r.g1_max, r.g1_mean)?;
    let right = Limits::checked(h, r.g2_min, r.g2_max, r.g2_mean)?;
    let expected = r.g2_g1_ratio.unwrap_or(2.);
    let coupled = r.fixed("g2_g1_ratio");
    let (a, b) = if coupled {
        // Search the intersection in G1 coordinates so a clipped G2 interval
        // also constrains G1. A fixed G2 takes precedence over a movable G1.
        let range = Limits {
            low: left.low.max(right.low / expected),
            high: left.high.min(right.high / expected),
        };
        if range.low > range.high {
            return Err(CONFLICT.into());
        }
        if r.fixed("g1_mean") && r.fixed("g2_mean") {
            return seeds(h, r);
        }
        if r.fixed("g2_mean") {
            let m2 = r.g2_mean.unwrap();
            let m1 = m2 / expected;
            return if m1 < left.low || m1 > left.high {
                Err(CONFLICT.into())
            } else {
                Ok((m1, m2))
            };
        }
        if r.fixed("g1_mean") && r.g1_mean.is_some_and(|m| m < range.low || m > range.high) {
            return Err(CONFLICT.into());
        }
        let seed = r
            .g1_mean
            .or_else(|| r.g2_mean.map(|m| m / expected))
            .map(|m| m.clamp(range.low, range.high));
        (range.candidates(h, seed), vec![])
    } else {
        (
            left.candidates(h, r.g1_mean),
            right.candidates(h, r.g2_mean),
        )
    };
    // Use observed support inside the constrained windows, even for a narrow
    // shoulder that was not among the automatically resolved local maxima.
    let smooth = h.smoothed();
    let mut best = None;
    let mut score = -1.;
    for m1 in a {
        let derived = [m1 * expected];
        let choices: &[f64] = if coupled { &derived } else { &b };
        for &m2 in choices {
            if m1 <= h.min || m1 <= 0. || m2 >= h.max || m2 - m1 < h.width * 0.625 || m2 / m1 > 3.8
            {
                continue;
            }
            let distance = m2 / m1 / expected - 1.;
            let support = (smooth[h.nearest(m1)] * smooth[h.nearest(m2)]).sqrt()
                / (1. + 100. * distance.powi(2));
            if support > score {
                best = Some((m1, m2));
                score = support;
            }
        }
    }
    best.ok_or_else(|| CONFLICT.into())
}

// Fit an extra Gaussian *inside* S phase. Its centre and width follow the
// evolving separation of the two main peaks throughout the joint fit. The
// area parameter is in units of the observed in-range count, like G1/G2.
fn sync_peak(v: &[f64], h: &Histogram, p: &DjfParameters) -> Result<GaussianPeak, String> {
    let gap = p.g2_mean - p.g1_mean;
    if gap < 4. * h.width {
        return Err("Synchronous S needs at least four bins between G1 and G2".into());
    }
    Ok(GaussianPeak {
        area: v[0] * h.total,
        mean: p.g1_mean + gap * v[1],
        sd: 0.5 * h.width + (0.25 * gap - 0.5 * h.width) * v[2],
    })
}

fn sync_seed(h: &Histogram, m1: f64, m2: f64, sd1: f64, sd2: f64) -> Result<[f64; 3], String> {
    let gap = m2 - m1;
    if gap < 4. * h.width {
        return Err("Synchronous S needs at least four bins between G1 and G2".into());
    }
    let smooth = h.smoothed();
    let peak = h
        .x
        .iter()
        .enumerate()
        .filter(|&(_, &x)| x > m1 + (sd1 * 2.).max(0.1 * gap) && x < m2 - (sd2 * 2.).max(0.1 * gap))
        .max_by(|(i, _), (j, _)| smooth[*i].total_cmp(&smooth[*j]))
        .map(|(_, x)| *x)
        .unwrap_or((m1 + m2) * 0.5);
    let min_sd = 0.5 * h.width;
    let sd = h.width_estimate(peak).clamp(min_sd, 0.15 * gap);
    let area = h.counts[h.nearest(peak)] / (h.width * h.total * gaussian(peak, peak, sd));
    Ok([
        area.clamp(0.03, 0.7),
        ((peak - m1) / gap).clamp(0.1, 0.9),
        ((sd - min_sd) / (0.25 * gap - min_sd)).clamp(0., 1.),
    ])
}

pub(super) fn fit(h: &Histogram, r: &Request) -> Result<Fit, String> {
    let limited =
        r.g1_min.is_some() || r.g1_max.is_some() || r.g2_min.is_some() || r.g2_max.is_some();
    if r.g2_g1_ratio.is_some_and(|x| x <= 1. || x > 3.8) {
        return Err("G2/G1 must be greater than 1 and no higher than 3.8".into());
    }
    let (m1, m2) = if limited {
        constrained_seeds(h, r)?
    } else {
        seeds(h, r)?
    };
    let gap = m2 - m1;
    if m1 <= 0. || m1 <= h.min || m2 >= h.max || m2 / m1 > 3.8 || gap < h.width * 0.625 {
        return Err(
            "Require positive, ordered in-range means with G2/G1 no higher than 3.8".into(),
        );
    }
    let initial_sd = |mean: f64, cv: Option<f64>| {
        cv.map_or_else(
            || h.width_estimate(mean).min(gap * 0.25).max(h.width * 0.25),
            |v| mean * v / 100.,
        )
    };
    let sd1 = initial_sd(m1, r.g1_cv);
    let sd2 = initial_sd(m2, r.g2_cv);
    if [sd1, sd2]
        .iter()
        .any(|&sd| !sd.is_finite() || sd < h.width * 0.25 || sd > gap * 0.4)
    {
        return Err(
            "Peak SD must be at least a quarter bin and no more than 40% of the peak separation"
                .into(),
        );
    }
    let initial = json!({"g1_mean":m1,"g2_mean":m2,"g1_sd":sd1,"g2_sd":sd2,
        "g1_cv":sd1/m1*100.,"g2_cv":sd2/m2*100.,"g2_g1_ratio":m2/m1});
    let span = h.max - h.min;
    let lock_ratio = r.fixed("g2_g1_ratio");
    let lock1 = r.fixed("g1_mean");
    let lock2 = r.fixed("g2_mean");
    let cv1 = r.fixed("g1_cv");
    let cv2 = r.fixed("g2_cv");
    let shape = r.s_shape.as_deref().unwrap_or("rectangle");
    if !matches!(shape, "rectangle" | "trapezoid" | "polynomial") {
        return Err("Unknown DJF S-phase shape".into());
    }
    let djf = r.kind == "djf";
    let drift = gap * if djf { 0.2 } else { 0.25 };
    let mut vector = vec![0.6, 0.2, m1 / span, m2 / span, sd1 / span, sd2 / span];
    let mut lower = vec![
        0.,
        0.,
        (m1 - drift).max(h.min).max(0.) / span,
        (m2 - drift).max(h.min) / span,
        h.width * 0.25 / span,
        h.width * 0.25 / span,
    ];
    let mut upper = vec![
        2.,
        2.,
        (m1 + drift).min(h.max) / span,
        (m2 + drift).min(h.max) / span,
        gap * 0.4 / span,
        gap * 0.4 / span,
    ];
    let derive_first = lock_ratio && lock2 && !lock1;
    if limited {
        // Explicit boundaries replace the usual drift limits on those sides.
        lower[2] = r.g1_min.map_or(lower[2], |x| x.max(0.) / span);
        lower[3] = r.g2_min.map_or(lower[3], |x| x.max(0.) / span);
        upper[2] = r.g1_max.map_or(upper[2], |x| x / span);
        upper[3] = r.g2_max.map_or(upper[3], |x| x / span);
        if lock_ratio && !lock1 && !lock2 {
            let ratio = r.g2_g1_ratio.unwrap();
            if let Some(x) = r.g2_min {
                lower[2] = lower[2].max((x / ratio) / span);
            }
            if let Some(x) = r.g2_max {
                upper[2] = upper[2].min((x / ratio) / span);
            }
        }
    }
    for (i, locked) in [
        (2, lock1 || derive_first),
        (3, lock2 || (lock_ratio && !derive_first)),
        (4, cv1),
        (5, cv2),
    ] {
        if locked {
            upper[i] = vector[i];
            lower[i] = vector[i];
        }
    }
    if djf {
        vector.push(0.2);
        lower.push(0.);
        upper.push(2.);
        if shape != "rectangle" {
            vector.push(0.);
            lower.push(-1.);
            upper.push(1.);
        }
        if shape == "polynomial" {
            vector.push(0.35);
            lower.push(0.);
            upper.push(1.);
        }
    }
    let base_len = vector.len();
    let sync = r.synchronous_s.unwrap_or(false);
    if sync {
        vector.extend(sync_seed(h, m1, m2, sd1, sd2)?);
        lower.extend([0., 0.1, 0.]);
        upper.extend([2., 0.9, 1.]);
    }
    let free = lower.iter().zip(&upper).filter(|(a, b)| a != b).count();
    let decode = |v: &[f64]| -> Result<WatsonParameters, String> {
        let mut mean1 = if lock1 { m1 } else { v[2] * span };
        let mut mean2 = if lock2 { m2 } else { v[3] * span };
        if lock_ratio {
            let ratio = r.g2_g1_ratio.unwrap();
            if derive_first {
                mean1 = mean2 / ratio;
            } else if !lock2 {
                mean2 = mean1 * ratio;
            }
        }
        if limited {
            // Undo roundoff at an inclusive bound after scaling and deriving
            // the other mean. Feasibility is enforced in optimizer space.
            mean1 = mean1.clamp(r.g1_min.unwrap_or(h.min), r.g1_max.unwrap_or(h.max));
            mean2 = mean2.clamp(r.g2_min.unwrap_or(h.min), r.g2_max.unwrap_or(h.max));
        }
        let s1 = if cv1 {
            mean1 * r.g1_cv.unwrap() / 100.
        } else {
            v[4] * span
        };
        let s2 = if cv2 {
            mean2 * r.g2_cv.unwrap() / 100.
        } else {
            v[5] * span
        };
        let p = WatsonParameters {
            g1: GaussianPeak {
                area: v[0] * h.total,
                mean: mean1,
                sd: s1,
            },
            g2: GaussianPeak {
                area: v[1] * h.total,
                mean: mean2,
                sd: s2,
            },
            shift1: -1.,
            shift2: 1.,
        };
        p.validate()?;
        if mean1 <= h.min || mean2 >= h.max || s1 < h.width * 0.25 || s2 < h.width * 0.25 {
            return Err("Constrained means or widths left the fit range".into());
        }
        Ok(p)
    };
    let mut warnings = Vec::<String>::new();
    let mut sync_component = None;
    let (curves, mut result, converged, iterations) = if djf {
        let parameters = |v: &[f64]| -> Result<DjfParameters, String> {
            let p = decode(v)?;
            let v = &v[..base_len];
            let slope = v.get(7).copied().unwrap_or(0.);
            // Linear Bernstein coefficients give a trapezoid. Fitting the
            // nonnegative middle coefficient separately permits a convex S.
            let middle = v.get(8).copied().unwrap_or(1.);
            Ok(DjfParameters {
                g1_mean: p.g1.mean,
                g2_mean: p.g2.mean,
                g1_area: p.g1.area,
                g2_area: p.g2.area,
                g1_sd: p.g1.sd,
                g2_sd: p.g2.sd,
                s_area: v[6] * h.total,
                s_shape: [1. - slope, middle, 1. + slope],
            })
        };
        let loss = |v: &[f64]| -> Result<Vec<f64>, String> {
            let p = parameters(v)?;
            let mut y = djf_model(&h.x, &p)?;
            if sync {
                let peak = sync_peak(&v[base_len..], h, &p)?;
                for (density, &x) in y.iter_mut().zip(&h.x) {
                    *density += peak.area * gaussian(x, peak.mean, peak.sd);
                }
            }
            Ok(y.iter()
                .zip(&h.counts)
                .map(|(p, c)| (p * h.width - c) / c.max(1.).sqrt())
                .collect())
        };
        let fit = bounded_fit(
            vector.clone(),
            &lower,
            &upper,
            loss,
            r.max_iterations.unwrap_or(100),
            1e-8,
            true,
        )?;
        vector = fit.parameters;
        let p = parameters(&vector)?;
        let mut total = djf_model(&h.x, &p)?
            .into_iter()
            .map(|v| v * h.width)
            .collect::<Vec<_>>();
        let peak = |a: f64, m: f64, sd: f64| {
            h.x.iter()
                .map(|&x| a * gaussian(x, m, sd) * h.width)
                .collect::<Vec<_>>()
        };
        let g1 = peak(p.g1_area, p.g1_mean, p.g1_sd);
        let g2 = peak(p.g2_area, p.g2_mean, p.g2_sd);
        let mut result = json!({"parameters":p,"s_shape":shape,"synchronous_s":sync});
        if sync {
            let extra = sync_peak(&vector[base_len..], h, &p)?;
            let curve = peak(extra.area, extra.mean, extra.sd);
            for (bin, increment) in total.iter_mut().zip(&curve) {
                *bin += increment;
            }
            sync_component = Some((extra, curve));
        }
        let s = (0..total.len())
            .map(|i| (total[i] - g1[i] - g2[i]).max(0.))
            .collect();
        result["predicted_counts"] = json!(total);
        (
            CellCycleCurves { g1, g2, s, total },
            result,
            fit.converged,
            fit.iterations,
        )
    } else {
        // Same shifted-CDF S estimate, nonnegative remainder and iterative
        // Gaussian refit as the original Watson command. Reparameterize the
        // peak fit to keep every CV and ratio constraint exact.
        let mut p = decode(&vector)?;
        let mut converged = false;
        let mut iterations = 0;
        for it in 0..r.max_iterations.unwrap_or(50) {
            iterations = it + 1;
            estimate_shifts(&h.x, &h.counts, h.width, &mut p);
            let curves = watson_model(&h.x, &h.counts, &p)?;
            let remaining = h
                .counts
                .iter()
                .zip(&curves.s)
                .map(|(c, s)| (c - s).max(0.))
                .collect::<Vec<_>>();
            let loss = |v: &[f64]| -> Result<Vec<f64>, String> {
                let q = decode(v)?;
                Ok(h.x
                    .iter()
                    .zip(&remaining)
                    .map(|(&x, &y)| {
                        let predicted = (q.g1.area * gaussian(x, q.g1.mean, q.g1.sd)
                            + q.g2.area * gaussian(x, q.g2.mean, q.g2.sd))
                            * h.width;
                        (predicted - y) / y.max(1.).sqrt()
                    })
                    .collect())
            };
            let fit = bounded_fit(vector.clone(), &lower, &upper, loss, 80, 1e-8, true)?;
            let change = vector
                .iter()
                .zip(&fit.parameters)
                .map(|(a, b)| (a - b).abs())
                .fold(0., f64::max);
            vector = fit.parameters;
            let next = decode(&vector)?;
            p.g1 = next.g1;
            p.g2 = next.g2;
            if !fit.converged && warnings.is_empty() {
                warnings.push("An inner Watson peak fit reached its iteration limit".into());
            }
            if change < 1e-5 {
                converged = fit.converged;
                break;
            }
        }
        let curves = watson_model(&h.x, &h.counts, &p)?;
        (curves, json!({"parameters":p}), converged, iterations)
    };
    if !converged {
        warnings.push("Fit did not converge. Do not use these estimates for reporting.".into());
    }
    let p = decode(&vector)?;
    let a = curves.g1.iter().sum::<f64>();
    let b = curves.g2.iter().sum::<f64>();
    let s = curves.s.iter().sum::<f64>();
    let total = a + b + s;
    let mut metrics = json!({"freq_g1":a/total*100.,"freq_g2":b/total*100.,"freq_s":s/total*100.,
        "g1_mean":p.g1.mean,"g2_mean":p.g2.mean,"g2_g1_ratio":p.g2.mean/p.g1.mean,
        "g1_sd":p.g1.sd,"g2_sd":p.g2.sd,"g1_cv":100.*p.g1.sd/p.g1.mean,"g2_cv":100.*p.g2.sd/p.g2.mean});
    let mut identifiable = a >= 1. && b >= 1. && total.is_finite();
    if let Some((peak, curve)) = sync_component {
        // This is a subset of freq_s, never a fourth cell-cycle phase.
        let extra = curve.iter().sum::<f64>();
        identifiable &= extra >= 1.;
        metrics["freq_sync_s"] = json!(extra / total * 100.);
        metrics["sync_s_mean"] = json!(peak.mean);
        metrics["sync_s_sd"] = json!(peak.sd);
        result["sync_s_peak"] = json!(peak);
        result["sync_s_curve"] = json!(curve);
    }
    result["curves"] = json!(curves);
    result["converged"] = json!(converged);
    result["iterations"] = json!(iterations);
    result["warnings"] = json!(warnings);
    Ok(Fit {
        initial,
        result,
        metrics,
        free,
        predictions: curves.total,
        identifiable,
    })
}

/// Observed in-range frequencies are separate from the three modeled phase
/// percentages. Count original gated rows, not bin centres or fitted areas.
/// The histogram includes both endpoints. Events on a cutoff are not tails.
pub(super) fn tail_statistics(
    out: &mut serde_json::Value,
    h: &Histogram,
    values: &[f32],
    k: f64,
) -> Result<(), String> {
    out["result"]["tail_sd"] = json!(k);
    out["result"]["sub_g1_count"] = json!(null);
    out["result"]["super_g2_count"] = json!(null);
    if out["status"] != "ok" {
        return Ok(());
    }
    if out["result"]["synchronous_s"] == true {
        out["parameter_units"]["freq_sync_s"] = json!("% of modeled in-range cells, included in S");
        out["parameter_units"]["sync_s_mean"] = json!("intensity");
        out["parameter_units"]["sync_s_sd"] = json!("intensity");
    }
    let metric = |key: &str| {
        out["metrics"][key]
            .as_f64()
            .ok_or("Model residual overflowed")
    };
    let low = metric("g1_mean")? - k * metric("g1_sd")?;
    let high = metric("g2_mean")? + k * metric("g2_sd")?;
    let mut sub = 0usize;
    let mut above = 0usize;
    for &v in values {
        let value = v as f64;
        if value >= h.min && value <= h.max {
            sub += usize::from(value < low);
            above += usize::from(value > high);
        }
    }
    for (name, limit, count, visible) in [
        ("sub_g1", low, sub, low > h.min),
        ("super_g2", high, above, high < h.max),
    ] {
        let freq = format!("freq_{name}");
        let cutoff = format!("{name}_limit");
        out["result"][format!("{name}_count")] = json!(visible.then_some(count));
        out["metrics"][&freq] = json!(visible.then_some(count as f64 / h.total * 100.));
        out["metrics"][&cutoff] = json!(limit);
        out["parameter_units"][&freq] = json!("% of observed in-range events");
        out["parameter_units"][&cutoff] = json!("intensity");
    }
    Ok(())
}
