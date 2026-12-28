//! Read-only histogram fits for an explicit sample and population. The legacy
//! analyze command keeps its own initialization, options and response schema.
use super::{fit_proliferation_impl, ProliferationFitOptions, ProliferationModel};
use crate::{advanced, model::Dataset};
use serde::Deserialize;
use serde_json::{json, Value};

mod cycle;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    pub(crate) sample_id: String,
    #[serde(deserialize_with = "Option::deserialize")]
    pub(crate) gate_id: Option<String>,
    channel: usize,
    kind: String,
    min: Option<f64>,
    max: Option<f64>,
    bins: Option<usize>,
    #[serde(default)]
    log10: bool,
    #[serde(default)]
    fixed: Vec<String>,
    g1_mean: Option<f64>,
    g2_mean: Option<f64>,
    g1_cv: Option<f64>,
    g2_cv: Option<f64>,
    g2_g1_ratio: Option<f64>,
    s_shape: Option<String>,
    synchronous_s: Option<bool>,
    tail_sd: Option<f64>,
    g1_min: Option<f64>,
    g1_max: Option<f64>,
    g2_min: Option<f64>,
    g2_max: Option<f64>,
    model: Option<String>,
    generations: Option<usize>,
    parent_mean: Option<f64>,
    ratio: Option<f64>,
    sigma: Option<f64>,
    max_iterations: Option<usize>,
}

impl Request {
    fn fixed(&self, key: &str) -> bool {
        self.fixed.iter().any(|v| v == key)
    }

    fn validate(&self) -> Result<(), String> {
        let cycle = matches!(self.kind.as_str(), "watson" | "djf");
        let proliferation = self.kind == "proliferation";
        if !cycle && !proliferation && self.kind != "histogram" {
            return Err("Unknown histogram model".into());
        }
        if self.log10 && cycle {
            return Err("Cell cycle models require linear intensity".into());
        }
        if !cycle
            && [
                self.g1_mean,
                self.g2_mean,
                self.g1_cv,
                self.g2_cv,
                self.g2_g1_ratio,
                self.tail_sd,
                self.g1_min,
                self.g1_max,
                self.g2_min,
                self.g2_max,
            ]
            .iter()
            .any(Option::is_some)
            || self.kind != "djf" && (self.s_shape.is_some() || self.synchronous_s.is_some())
            || !proliferation
                && (self.model.is_some()
                    || self.generations.is_some()
                    || self.parent_mean.is_some()
                    || self.ratio.is_some()
                    || self.sigma.is_some())
        {
            return Err("Parameters do not belong to the requested model".into());
        }
        if self.tail_sd.is_some_and(|k| !(1.0..=6.0).contains(&k)) {
            return Err("Tail SD must be between 1 and 6".into());
        }
        if !(16..=512).contains(&self.bins.unwrap_or(128))
            || self.max_iterations.is_some_and(|n| !(1..=200).contains(&n))
        {
            return Err("Use 16 to 512 bins and 1 to 200 iterations".into());
        }
        for (i, key) in self.fixed.iter().enumerate() {
            let supplied = match key.as_str() {
                "g1_mean" => self.g1_mean.is_some(),
                "g2_mean" => self.g2_mean.is_some(),
                "g1_cv" => self.g1_cv.is_some(),
                "g2_cv" => self.g2_cv.is_some(),
                "g2_g1_ratio" => self.g2_g1_ratio.is_some(),
                "generations" => self.generations.is_some(),
                "parent_mean" => self.parent_mean.is_some(),
                "sigma" => self.sigma.is_some(),
                "ratio" => self.ratio.is_some(),
                _ => false,
            };
            if !supplied || self.fixed[..i].contains(key) {
                return Err(format!(
                    "Each fixed constraint needs one explicit value: {key}"
                ));
            }
        }
        Ok(())
    }
}

struct Histogram {
    x: Vec<f64>,
    counts: Vec<f64>,
    min: f64,
    max: f64,
    width: f64,
    total: f64,
}

impl Histogram {
    /// Find separated local modes of the observed histogram, without altering
    /// counts passed to the fit. Weak shoulders need explicit manual seeds.
    fn smoothed(&self) -> Vec<f64> {
        let n = self.counts.len();
        let mut smooth = self.counts.clone();
        for _ in 0..(4 * n.div_ceil(128)) {
            smooth = (0..n)
                .map(|i| {
                    let left = if i > 0 { smooth[i - 1] } else { 0. };
                    let right = if i + 1 < n { smooth[i + 1] } else { 0. };
                    (left + 2. * smooth[i] + right) / 4.
                })
                .collect();
        }
        smooth
    }
    fn peaks(&self) -> Vec<usize> {
        let n = self.counts.len();
        let smooth = self.smoothed();
        let max = smooth.iter().copied().fold(0., f64::max);
        let mut modes = (1..n - 1)
            .filter(|&i| {
                smooth[i] >= 2_f64.max(0.02 * max)
                    && smooth[i] > smooth[i - 1]
                    && smooth[i] >= smooth[i + 1]
            })
            .collect::<Vec<_>>();
        modes.sort_by(|a, b| smooth[*b].total_cmp(&smooth[*a]));
        let mut picked: Vec<usize> = vec![];
        for i in modes {
            if picked.iter().all(|&j| {
                i.abs_diff(j) >= 3
                    && smooth[i.min(j)..=i.max(j)]
                        .iter()
                        .any(|&v| v < 0.8 * smooth[i])
            }) {
                picked.push(i);
            }
        }
        picked.sort_unstable();
        picked
    }

    fn nearest(&self, x: f64) -> usize {
        (((x - self.min) / self.width).floor() as usize).min(self.x.len() - 1)
    }

    fn width_estimate(&self, x: f64) -> f64 {
        // Width at half maximum of the local peak. The value only initializes
        // an unconstrained fit; it is never reported as a fitted statistic.
        let i = self.nearest(x);
        let mut l = i;
        let mut r = i;
        let smooth = self.smoothed();
        let half = smooth[i] * 0.5;
        while l > 0 && smooth[l - 1] > half {
            l -= 1;
        }
        while r + 1 < self.counts.len() && smooth[r + 1] > half {
            r += 1;
        }
        (r - l + 1) as f64 * self.width / (8. * 2f64.ln()).sqrt()
    }
}

struct Fit {
    initial: Value,
    result: Value,
    metrics: Value,
    predictions: Vec<f64>,
    free: usize,
    identifiable: bool,
}

impl Fit {
    fn finish(mut self, h: &Histogram, out: &mut Value) -> Result<(), String> {
        let n = h.counts.len();
        if self.free >= n || self.predictions.len() != n {
            return Err("Insufficient bins for free fitting parameters".into());
        }
        let mut weighted = 0.;
        let mut sum = 0.;
        let mut baseline = 0.;
        for (&predicted, &count) in self.predictions.iter().zip(&h.counts) {
            let residual = (predicted - count).powi(2);
            weighted += residual / count.max(1.);
            sum += residual;
            baseline += (count - h.total / n as f64).powi(2);
        }
        if !weighted.is_finite() || !sum.is_finite() {
            return Err("Model residual overflowed".into());
        }
        let rms = (sum / n as f64).sqrt();
        self.result["rms"] = json!(rms);
        self.result["degrees_of_freedom"] = json!(n - self.free);
        self.result["weighted_sum_squares"] = json!(weighted);
        self.result["weighting"] = json!("sum((predicted - observed)^2 / max(observed, 1))");
        self.metrics["rms"] = json!(rms);
        self.metrics["reduced_chi_square"] = json!(weighted / (n - self.free) as f64);
        let status = if self.result["converged"] != true {
            "not_converged"
        } else if !self.identifiable || sum >= baseline {
            self.result["warnings"].as_array_mut().unwrap().push(json!("Insufficient peak support, invalid fitted range or no improvement over a constant model"));
            "invalid_fit"
        } else {
            out["metrics"] = self.metrics;
            "ok"
        };
        out["status"] = json!(status);
        out["initial"] = self.initial;
        out["result"] = self.result;
        Ok(())
    }
}

pub(crate) fn analyze(data: &Dataset, mask: Option<&[bool]>, r: Request) -> Result<Value, String> {
    r.validate()?;
    data.validate()?;
    if r.channel >= data.columns.len() || mask.is_some_and(|m| m.len() != data.events()) {
        return Err("Invalid analysis channel or population".into());
    }
    data.require_channels(&[r.channel])?;
    let log = r.kind == "proliferation" || r.log10;
    // Match the original analysis path, including f32 log10 rounding and the
    // inclusive right edge. Keep every row in the denominator before filtering.
    let values = data.columns[r.channel]
        .iter()
        .enumerate()
        .filter(|(i, _)| mask.is_none_or(|m| m[*i]))
        .map(|(_, &v)| {
            if log {
                if v > 0. {
                    v.log10()
                } else {
                    f32::NAN
                }
            } else {
                v
            }
        })
        .collect::<Vec<_>>();
    let (lo, hi) = values
        .iter()
        .filter(|v| v.is_finite())
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), &v| {
            (lo.min(v as f64), hi.max(v as f64))
        });
    let bins = r.bins.unwrap_or(128);
    let pad = if hi > lo {
        (hi - lo) * 0.02
    } else {
        lo.abs().max(1.) * 0.01
    };
    let min = r.min.unwrap_or(lo - pad);
    let max = r.max.unwrap_or(hi + pad);
    let width = (max - min) / bins as f64;
    if !min.is_finite()
        || !max.is_finite()
        || !width.is_finite()
        || width <= 0.
        || (min.abs().max(max.abs()) > f32::MAX as f64 * 2.)
    {
        return Err("Check the population and range. Automatic limits need finite values, positive for log10".into());
    }
    let raw = advanced::histogram(&values, bins, min, max)?;
    let x = raw
        .edges
        .windows(2)
        .map(|w| (w[0] + w[1]) * 0.5)
        .collect::<Vec<_>>();
    if x.windows(2).any(|w| w[1] <= w[0]) {
        return Err("Histogram range is too narrow".into());
    }
    let counts = raw.counts.iter().map(|&n| n as f64).collect();
    let h = Histogram {
        x,
        counts,
        min,
        max,
        width,
        total: raw.included as f64,
    };
    let mut out = json!({"sample_id":r.sample_id,"gate_id":r.gate_id,"kind":r.kind,"channel":r.channel,
        "channel_name":data.channels[r.channel].name,"coordinate_space":if log {"log10_intensity"}else{"raw_intensity"},
        "parameter_units":{"min":if log {"log10 intensity"} else {"intensity"},"max":if log {"log10 intensity"} else {"intensity"},
        "parent_mean":"log10 intensity","sigma":"log10 SD","ratio":"linear dilution ratio","mean_gi":"linear intensity",
        "g1_mean":"intensity","g2_mean":"intensity","g1_sd":"intensity","g2_sd":"intensity","g1_cv":"%","g2_cv":"%",
        "freq_gi":"% of modeled in-range cells","frequency_divided":"% of estimated precursors","rms":"events per bin"},
        "min":min,"max":max,"bins":bins,"bin_width":width,"x":h.x,"counts":h.counts,
        "selected_events":values.len(),"included":raw.included,"excluded":raw.excluded,
        "initial":{},"metrics":{},"result":null,"status":"ok"});
    if r.kind == "histogram" {
        return Ok(out);
    }
    if h.total < 100. || h.counts.iter().filter(|&&n| n > 0.).count() < 3 {
        return Err("Fit requires at least 100 in-range events across three or more bins".into());
    }
    let fit = if r.kind == "proliferation" {
        proliferation(&h, &r)?
    } else {
        cycle::fit(&h, &r)?
    };
    fit.finish(&h, &mut out)?;
    if matches!(r.kind.as_str(), "watson" | "djf") {
        cycle::tail_statistics(&mut out, &h, &values, r.tail_sd.unwrap_or(2.0))?;
    }
    Ok(out)
}

fn proliferation(h: &Histogram, r: &Request) -> Result<Fit, String> {
    let floating = match r.model.as_deref().unwrap_or("standard") {
        "standard" => false,
        "floating" => true,
        _ => return Err("Unknown proliferation model".into()),
    };
    if floating && r.ratio.is_some() {
        return Err("Floating peaks have separate ratios".into());
    }
    let peaks = h.peaks();
    let n = r.generations.unwrap_or(peaks.len());
    if !(1..=16).contains(&n) {
        return Err("Choose 1 to 16 peaks including the parent".into());
    }
    let parent = r
        .parent_mean
        .or_else(|| peaks.last().map(|&i| h.x[i]))
        .ok_or("Specify a parent peak")?;
    let positions = peaks.iter().rev().map(|&i| h.x[i]).collect::<Vec<_>>();
    let observed_ratio = if positions.len() >= 2 {
        10f64.powf((positions.last().unwrap() - positions[0]) / (positions.len() - 1) as f64)
    } else {
        0.5
    };
    let ratio = r.ratio.unwrap_or(observed_ratio.clamp(0.45, 0.55));
    if !(0.45..=0.55).contains(&ratio) {
        return Err("Standard dilution ratio must be from 0.45 to 0.55".into());
    }
    if r.fixed("ratio") && n == 1 {
        return Err("One peak has no dilution ratio".into());
    }
    let spacing = -ratio.log10();
    let mut means = if floating && positions.len() == n {
        positions
    } else {
        (0..n).map(|i| parent - spacing * i as f64).collect()
    };
    means[0] = parent;
    if means.windows(2).any(|m| m[0] <= m[1]) || means.iter().any(|&x| x <= h.min || x >= h.max) {
        return Err("Initial generation peaks must descend within the log10 range".into());
    }
    let mut estimates = means
        .iter()
        .map(|&m| h.width_estimate(m))
        .collect::<Vec<_>>();
    estimates.sort_by(f64::total_cmp);
    let sigma = r
        .sigma
        .unwrap_or(estimates[n / 2].min(spacing * 0.4).max(h.width * 0.5));
    if sigma < h.width * 0.25 || sigma >= (h.max - h.min) * 0.5 {
        return Err(
            "Log10 SD must be at least one quarter bin and less than half the range".into(),
        );
    }
    let areas = vec![h.total / n as f64; n];
    let model = if floating {
        ProliferationModel::Floating {
            areas,
            means,
            sigma,
        }
    } else {
        ProliferationModel::Standard {
            areas,
            parent_mean: parent,
            spacing,
            sigma,
        }
    };
    let options = ProliferationFitOptions {
        max_iterations: r.max_iterations.unwrap_or(150),
        ..Default::default()
    };
    let locks = [r.fixed("parent_mean"), r.fixed("ratio"), r.fixed("sigma")];
    let mut fit = fit_proliferation_impl(&h.x, &h.counts, &model, &options, Some(locks))?;
    fit.warnings[0]="Shared log10 SD. Generation areas integrate the modeled curves over the specified bins. Verify the parent assignment.".into();
    let (_, fitted_means, fitted_sigma) = fit.model.components()?;
    let observed = fit.indices.observed_cells;
    let mean_ratio = (n > 1).then(|| {
        fitted_means
            .windows(2)
            .map(|m| 10f64.powf(m[1] - m[0]))
            .sum::<f64>()
            / (n - 1) as f64
    });
    let mut metrics = json!({"generations":n,"ratio":mean_ratio,"sigma":fitted_sigma,"parent_mean":fitted_means[0],
        "frequency_divided":fit.indices.frequency_divided.map(|f|100.*f),
        "division_index":fit.indices.division_index,"proliferation_index":fit.indices.proliferation_index,
        "expansion_index":fit.indices.expansion_index,"replication_index":fit.indices.replication_index});
    let mut identifiable = observed > 0.;
    for (i, component) in fit.components.iter().enumerate() {
        let area = component.iter().sum::<f64>();
        let mean = 10f64.powf(fitted_means[i]);
        identifiable &= area >= 1.
            && fitted_means[i] > h.min
            && fitted_means[i] < h.max
            && mean.is_finite()
            && mean > 0.;
        metrics[format!("freq_g{i}")] = json!(100. * area / observed);
        metrics[format!("mean_g{i}")] = json!(mean);
    }
    if floating
        && fitted_means
            .windows(2)
            .any(|m| m[0] - m[1] < 2. * fitted_sigma)
    {
        identifiable = false;
    }
    let free = n
        + usize::from(!locks[0])
        + usize::from(!locks[2])
        + if floating {
            n - 1
        } else {
            usize::from(n > 1 && !locks[1])
        };
    let result = serde_json::to_value(&fit).map_err(|e| e.to_string())?;
    Ok(Fit {
        initial: json!({"generations":n,"parent_mean":parent,"sigma":sigma,"ratio":ratio}),
        metrics,
        result,
        predictions: fit.predicted_counts,
        free,
        identifiable,
    })
}
