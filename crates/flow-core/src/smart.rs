//! Independent research assistance, not implementations of PeacoQC or AutoSpill.
//! QC uses immutable acquisition ordinals. Compensation requires a trusted negative anchor.
use crate::{
    compensation::CompensationState,
    model::Dataset,
    session::{Gate, GateDefinition, Session},
};
use nalgebra::{DMatrix, DVector};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

// Compare a stable server-computed fingerprint, not JSON float equality after a JS round trip.
fn stamp(report: &mut Value) {
    let bytes = serde_json::to_vec(report).expect("finite smart report");
    let hash = bytes.iter().fold(0xcbf29ce484222325u64, |h, b| {
        (h ^ u64::from(*b)).wrapping_mul(0x100000001b3)
    });
    report["preview_token"] = json!(format!("{hash:016x}"));
}
fn median(v: &[f64]) -> f64 {
    let mut v = v.to_vec();
    v.sort_by(f64::total_cmp);
    if v.is_empty() {
        0.
    } else {
        (v[(v.len() - 1) / 2] + v[v.len() / 2]) / 2.
    }
}
fn mad(v: &[f64], m: f64) -> f64 {
    median(&v.iter().map(|x| (x - m).abs()).collect::<Vec<_>>()) * 1.4826
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct QcInput {
    pub channels: Vec<usize>,
    pub time: Option<usize>,
    pub window: usize,
    pub threshold: f64,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct QualityGate {
    pub quality: QualityPopulation,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct QualityPopulation {
    pub events: usize,
    pub flagged: bool,
    pub ranges: Vec<(usize, usize, u8)>,
    pub report: Value,
}
impl QualityPopulation {
    pub fn validate(&self, n: usize) -> Result<(), String> {
        let mut end = 0;
        if self.events != n {
            return Err("QC event count does not match the sample".into());
        }
        for &(a, b, r) in &self.ranges {
            if a < end || a >= b || b > n || r == 0 || r > 15 {
                return Err("Invalid QC reason ranges".into());
            }
            end = b;
        }
        Ok(())
    }
    pub fn mask(&self) -> Vec<bool> {
        let mut v = vec![!self.flagged; self.events];
        for &(a, b, _) in &self.ranges {
            v[a..b].fill(self.flagged);
        }
        v
    }
    pub fn subset(&self, indices: &[usize]) -> Self {
        let mut reasons = vec![0; self.events];
        for &(a, b, r) in &self.ranges {
            reasons[a..b].fill(r);
        }
        Self {
            events: indices.len(),
            flagged: self.flagged,
            ranges: ranges(&indices.iter().map(|i| reasons[*i]).collect::<Vec<_>>()),
            report: self.report.clone(),
        }
    }
}
fn ranges(reasons: &[u8]) -> Vec<(usize, usize, u8)> {
    let mut out = vec![];
    let mut i = 0;
    while i < reasons.len() {
        let a = i;
        let r = reasons[i];
        while i < reasons.len() && reasons[i] == r {
            i += 1;
        }
        if r != 0 {
            out.push((a, i, r));
        }
    }
    out
}
// asinh is monotone. Select raw ranks first, then transform only those
// ranks. For even windows the average must still be in transformed space.
fn window_quantiles(raw: &[f32], scratch: &mut Vec<f32>) -> [f64; 3] {
    scratch.clear();
    scratch.extend(raw.iter().copied().filter(|x| x.is_finite()));
    let n = scratch.len();
    if n == 0 {
        return [0.; 3];
    }
    let lo = n / 10;
    let hi = (n - 1) * 9 / 10;
    let m = n / 2;
    let ranks = if n < 5 {
        scratch.sort_unstable_by(f32::total_cmp);
        [scratch[lo], scratch[(n - 1) / 2], scratch[m], scratch[hi]]
    } else {
        let (left, mid, right) = scratch.select_nth_unstable_by(m, f32::total_cmp);
        let lower = if n % 2 == 0 {
            *left.iter().max_by(|a, b| a.total_cmp(b)).unwrap()
        } else {
            *mid
        };
        [
            *left.select_nth_unstable_by(lo, f32::total_cmp).1,
            lower,
            *mid,
            *right.select_nth_unstable_by(hi - m - 1, f32::total_cmp).1,
        ]
    };
    let [low, a, b, high] = ranks.map(|x| (x as f64 / 150.).asinh());
    [low, (a + b) / 2., high]
}

#[test]
fn selected_quantiles_match_transformed_full_sort() {
    let mut scratch = Vec::new();
    let mut raw = Vec::new();
    for i in 0..=1001 {
        let mut sorted: Vec<_> = raw
            .iter()
            .copied()
            .filter(|x: &f32| x.is_finite())
            .map(|x| (x as f64 / 150.).asinh())
            .collect();
        sorted.sort_by(f64::total_cmp);
        let expected = if sorted.is_empty() {
            [0.; 3]
        } else {
            [
                sorted[sorted.len() / 10],
                median(&sorted),
                sorted[(sorted.len() - 1) * 9 / 10],
            ]
        };
        assert_eq!(
            window_quantiles(&raw, &mut scratch).map(f64::to_bits),
            expected.map(f64::to_bits)
        );
        raw.push(match i % 29 {
            0 => f32::NAN,
            1 => f32::INFINITY,
            2 => -0.,
            3 => 0.,
            4 => f32::MAX,
            5 => f32::MIN,
            _ => ((i * 137 % 701) - 340) as f32,
        });
    }
}

pub fn qc(data: &Dataset, input: &QcInput) -> Result<(QualityPopulation, Value), String> {
    let quality = quality_gate(data, input, true)?;
    let report = quality.report.clone();
    Ok((quality, report))
}

/// Reason bits: 1 nonfinite, 2 upper detector range, 4 signal-window anomaly, 8 time/rate.
pub(crate) fn quality_gate(
    data: &Dataset,
    input: &QcInput,
    diagnostics: bool,
) -> Result<QualityPopulation, String> {
    data.validate()?;
    data.require_channels(&input.channels)?;
    if let Some(time) = input.time {
        data.require_channels(&[time])?;
    }
    if input
        .channels
        .iter()
        .collect::<std::collections::HashSet<_>>()
        .len()
        != input.channels.len()
        || input.channels.is_empty()
        || input.channels.iter().any(|i| *i >= data.channels.len())
        || input
            .time
            .is_some_and(|i| i >= data.channels.len() || input.channels.contains(&i))
        || !(50..=100_000).contains(&input.window)
        || !(3.0..=20.0).contains(&input.threshold)
        || !input.threshold.is_finite()
    {
        return Err("Invalid SmartQC channels, time, window or threshold".into());
    }
    let n = data.events();
    let bins = n / input.window;
    if bins < 8 {
        return Err("SmartQC requires at least eight complete windows".into());
    }
    let edges: Vec<_> = (0..bins)
        .map(|b| {
            (
                b * input.window,
                if b + 1 == bins {
                    n
                } else {
                    (b + 1) * input.window
                },
            )
        })
        .collect();
    let mut reasons = vec![0u8; n];
    let mut scratch = Vec::with_capacity(input.window);
    let mut windows: Vec<Value> = edges
        .iter()
        .take(if diagnostics { bins } else { 0 })
        .map(|(a, b)| json!({"start":a,"end":b,"channels":[],"rate":null,"rate_flag":false}))
        .collect();
    for &ch in &input.channels {
        let col = &data.columns[ch];
        for (i, &v) in col.iter().enumerate() {
            if !v.is_finite() {
                reasons[i] |= 1;
            } else if v as f64 >= data.channels[ch].range {
                reasons[i] |= 2;
            }
        }
        let summaries: Vec<_> = edges
            .iter()
            .map(|&(a, b)| window_quantiles(&col[a..b], &mut scratch))
            .collect();
        let mut flagged = vec![false; bins];
        for quantile in 0..3 {
            let values: Vec<_> = summaries.iter().map(|s| s[quantile]).collect();
            let center = median(&values);
            let scale = mad(&values, center).max(0.05);
            for b in 0..bins {
                flagged[b] |= (values[b] - center).abs() > input.threshold * scale;
            }
        }
        for (b, &(a, e)) in edges.iter().enumerate() {
            if flagged[b] {
                for r in &mut reasons[a..e] {
                    *r |= 4;
                }
            }
            if diagnostics {
                windows[b]["channels"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"channel":ch,"quantiles":summaries[b],"flagged":flagged[b]}));
            }
        }
    }
    let mut warnings=vec!["Acquisition flags are review suggestions, not viability or biological classifications. Majority-stable acquisition is assumed.".to_string()];
    if let Some(t) = input.time {
        let col = &data.columns[t];
        for i in 0..n {
            if !col[i].is_finite() {
                reasons[i] |= 1 | 8;
            } else if i > 0 && col[i] < col[i - 1] {
                reasons[i] |= 8;
            }
        }
        let rates: Vec<_> = edges
            .iter()
            .map(|&(a, b)| {
                let start = a.saturating_sub(1);
                let dt = (col[b - 1] - col[start]) as f64;
                if dt.is_finite() && dt > 0. {
                    Some(((b - start - 1) as f64 / dt).ln())
                } else {
                    None
                }
            })
            .collect();
        let finite: Vec<_> = rates.iter().flatten().copied().collect();
        let center = median(&finite);
        let scale = mad(&finite, center).max(0.1);
        for (b, &(a, e)) in edges.iter().enumerate() {
            let bad = rates[b].is_none_or(|r| (r - center).abs() > input.threshold * scale)
                || reasons[a..e].iter().any(|r| r & 8 != 0);
            if bad {
                for r in &mut reasons[a..e] {
                    *r |= 8;
                }
            }
            if diagnostics {
                windows[b]["rate"] = json!(rates[b].map(f64::exp));
                windows[b]["rate_flag"] = json!(bad);
            }
        }
    } else {
        warnings.push("No time channel selected: event-rate checks were skipped.".into());
    }
    let flagged = reasons.iter().filter(|r| **r != 0).count();
    if flagged as f64 / n as f64 > 0.25 {
        warnings.push("More than 25% of events are flagged. Review window plots and thresholds before using this selection.".into());
    }
    let ranges = ranges(&reasons);
    let mut report = json!({"method":"smartqc-window-v1","basis":"original","input":input,"events":n,"good":n-flagged,"flagged":flagged,"warnings":warnings,"reason_counts":(0..4).map(|b|reasons.iter().filter(|r|**r&(1<<b)!=0).count()).collect::<Vec<_>>(),"reason_legend":["nonfinite","detector_upper_range","signal_window","time_rate"]});
    if diagnostics {
        report["windows"] = Value::Array(windows);
        report["reason_ranges"] = json!(ranges);
    }
    let pop = QualityPopulation {
        events: n,
        flagged: false,
        ranges,
        report,
    };
    Ok(pop)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CompInput {
    pub source: usize,
    pub target: usize,
    pub anchor_gate_id: String,
    pub confirmed_negative: bool,
    pub max_change: f64,
    pub ridge: f64,
}
// Huber IRLS with bounded slope, intercept unpenalized; ridge is scaled by predictor variance.
fn fit(x: &[f64], y: &[f64], baseline: f64, delta: f64, ridge: f64) -> (f64, f64, bool) {
    let mut slope = baseline;
    let mut intercept = median(y) - slope * median(x);
    let mx = x.iter().sum::<f64>() / x.len() as f64;
    let ss = x.iter().map(|v| (v - mx).powi(2)).sum::<f64>();
    for _ in 0..100 {
        let residual: Vec<_> = x
            .iter()
            .zip(y)
            .map(|(x, y)| y - intercept - slope * x)
            .collect();
        let scale = mad(&residual, median(&residual)).max(1e-6);
        let w: Vec<_> = residual
            .iter()
            .map(|r| (1.345 * scale / r.abs().max(1e-20)).min(1.))
            .collect();
        let sw = w.iter().sum::<f64>();
        let wx = x.iter().zip(&w).map(|(v, w)| v * w).sum::<f64>() / sw;
        let wy = y.iter().zip(&w).map(|(v, w)| v * w).sum::<f64>() / sw;
        let xx = x
            .iter()
            .zip(&w)
            .map(|(v, w)| w * (v - wx).powi(2))
            .sum::<f64>();
        let xy = x
            .iter()
            .zip(y)
            .zip(&w)
            .map(|((x, y), w)| w * (x - wx) * (y - wy))
            .sum::<f64>();
        let next = ((xy + ridge * ss * baseline) / (xx + ridge * ss).max(1e-20))
            .clamp((baseline - delta).max(0.), baseline + delta);
        let ni = wy - next * wx;
        let done = (next - slope).abs() < 1e-9 && (ni - intercept).abs() < 1e-5;
        slope = next;
        intercept = ni;
        if done {
            return (slope, intercept, true);
        }
    }
    (slope, intercept, false)
}
impl Session {
    fn smart_comp(&self, input: &CompInput) -> Result<(CompensationState, Value), String> {
        let s = self.active()?;
        if !input.confirmed_negative
            || input.source == input.target
            || !input.max_change.is_finite()
            || !(0.0001..=0.5).contains(&input.max_change)
            || !input.ridge.is_finite()
            || !(0.0..=1.0).contains(&input.ridge)
        {
            return Err(
                "Confirm a trusted target-negative anchor and valid adjustment bounds".into(),
            );
        }
        if s.compensation_source_id.is_some() || s.spectral_control.is_some() {
            return Err("SmartComp requires an independent ordinary compensation sample".into());
        }
        let mut model = s
            .compensation_state
            .clone()
            .ok_or("Apply an initial ordinary compensation matrix before SmartComp")?;
        if model.method != "compensation" {
            return Err("SmartComp requires ordinary compensation".into());
        }
        let source = model
            .channels
            .iter()
            .position(|c| *c == input.source)
            .ok_or("Source must be in the compensation matrix")?;
        let target = model
            .channels
            .iter()
            .position(|c| *c == input.target)
            .ok_or("Target must be in the compensation matrix")?;
        if model.matrix.iter().enumerate().any(|(i, row)| row[i] != 1.)
            || model.matrix.iter().flatten().any(|v| *v < 0.)
        {
            return Err("SmartComp requires a nonnegative baseline matrix".into());
        }
        let g = s
            .gates
            .iter()
            .position(|g| g.id == input.anchor_gate_id)
            .ok_or("Select a trusted target-negative population")?;
        let masks = s.masks()?;
        let others: Vec<_> = (0..model.channels.len()).filter(|i| *i != target).collect();
        let p = others.iter().position(|i| *i == source).unwrap();
        let sub = DMatrix::from_fn(others.len(), others.len(), |r, c| {
            model.matrix[others[r]][others[c]]
        });
        let inv = sub
            .try_inverse()
            .ok_or("Baseline nuisance matrix is singular")?;
        let mut x = vec![];
        let mut y = vec![];
        for (e, included) in masks[g].as_slice()?.iter().enumerate() {
            if !included {
                continue;
            }
            let raw: Vec<_> = model
                .channels
                .iter()
                .map(|c| s.base_data().columns[*c][e] as f64)
                .collect();
            if raw.iter().any(|v| !v.is_finite()) {
                continue;
            }
            let z = &inv * DVector::from_iterator(others.len(), others.iter().map(|i| raw[*i]));
            let response = raw[target]
                - others
                    .iter()
                    .enumerate()
                    .filter(|(_, i)| **i != source)
                    .map(|(j, i)| model.matrix[target][*i] * z[j])
                    .sum::<f64>();
            x.push(z[p]);
            y.push(response);
        }
        if x.len() < 200 {
            return Err("SmartComp requires at least 200 finite anchor events".into());
        }
        let center = median(&x);
        if mad(&x, center) <= 1e-5 * center.abs().max(1.) {
            return Err("Anchor source has insufficient dynamic range".into());
        }
        let mut tx = vec![];
        let mut ty = vec![];
        let mut vx = vec![];
        let mut vy = vec![];
        for i in 0..x.len() {
            let hash = (i as u64).wrapping_mul(0x9e3779b97f4a7c15);
            if hash.is_multiple_of(5) {
                vx.push(x[i]);
                vy.push(y[i]);
            } else {
                tx.push(x[i]);
                ty.push(y[i]);
            }
        }
        let baseline = model.matrix[target][source];
        let (slope, intercept, converged) = fit(&tx, &ty, baseline, input.max_change, input.ridge);
        let (heldout, _, heldout_ok) = fit(&vx, &vy, baseline, input.max_change * 2., 0.);
        let mut seed = 0x12345678u64;
        let mut boot = vec![];
        for _ in 0..32 {
            let mut bx = Vec::with_capacity(tx.len().min(2000));
            let mut by = Vec::with_capacity(tx.len().min(2000));
            for _ in 0..tx.len().min(2000) {
                seed ^= seed << 13;
                seed ^= seed >> 7;
                seed ^= seed << 17;
                let i = seed as usize % tx.len();
                bx.push(tx[i]);
                by.push(ty[i]);
            }
            let (b, _, ok) = fit(&bx, &by, baseline, input.max_change, input.ridge);
            if ok {
                boot.push(b);
            }
        }
        boot.sort_by(f64::total_cmp);
        let interval = if boot.len() >= 24 {
            Some([
                boot[boot.len() / 40],
                boot[boot.len() - 1 - boot.len() / 40],
            ])
        } else {
            None
        };
        model.matrix[target][source] = slope;
        model.validate(s.original.channels.len())?;
        let m = DMatrix::from_fn(model.matrix.len(), model.matrix.len(), |r, c| {
            model.matrix[r][c]
        });
        let inverse = m
            .clone()
            .try_inverse()
            .ok_or("Suggested matrix is singular")?;
        let norm = |m: &DMatrix<f64>| {
            (0..m.nrows())
                .map(|r| (0..m.ncols()).map(|c| m[(r, c)].abs()).sum::<f64>())
                .fold(0., f64::max)
        };
        let condition = norm(&m) * norm(&inverse);
        let boundary = (slope - (baseline + input.max_change)).abs() < 1e-7
            || (baseline > input.max_change
                && (slope - (baseline - input.max_change)).abs() < 1e-7);
        let applicable = converged
            && heldout_ok
            && condition < 1e6
            && !boundary
            && interval.is_some_and(|ci| {
                ci[1] - ci[0] < input.max_change && (ci[1] < baseline || ci[0] > baseline)
            })
            && (heldout - slope).abs() < (heldout - baseline).abs() * 0.8
            && (slope - baseline).abs() > 1e-6;
        let preview: Vec<_> = crate::session::preview_indices(x.len(), 500)
            .into_iter()
            .map(|i| [x[i], y[i] - baseline * x[i], y[i] - slope * x[i]])
            .collect();
        let membership_hash = masks[g]
            .as_slice()?
            .iter()
            .fold(0xcbf29ce484222325u64, |h, b| {
                (h ^ u64::from(*b)).wrapping_mul(0x100000001b3)
            });
        let report = json!({"anchor_gate_snapshot":s.gates,"anchor_membership_fnv1a":format!("{membership_hash:016x}"),"preview":preview,"preview_limit":500,"method":"smartcomp-anchor-huber-v1","input_basis":if s.fcs_import_basis.is_some() {"fcs_import_basis"} else {"original"},"input":input,"sample_id":s.id,"baseline_model":s.compensation_state,"model":model,"anchor_events":x.len(),"training_events":tx.len(),"validation_events":vx.len(),"baseline":baseline,"suggested":slope,"intercept":intercept,"conditional_bootstrap_interval":interval,"bootstrap_success":boot.len(),"bootstrap_replicates":32,"bootstrap_events_per_replicate":tx.len().min(2000),"heldout_residual_before":heldout-baseline,"heldout_residual_after":heldout-slope,"condition_inf":condition,"converged":converged,"bound_hit":boundary,"applicable":applicable,"warnings":["Research assistance: valid only if the selected population is target-negative and other matrix coefficients are correct.","Bootstrap stability does not establish biological negativity. Correlated biology and spreading error cannot be resolved by this estimate.","Anchor membership is frozen for this estimate; changing gates or compensation requires a new preview."]});
        Ok((model, report))
    }
    pub(crate) fn dispatch_smart(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        match command {
            "smart_population_apply" => self.apply_populations(payload),
            "smart_qc_sample_preview" | "smart_qc_preview" | "smart_qc_apply" => {
                // Batch previews read a named acquisition in place. They must not
                // change the active plot, selected well, history or any gates.
                let sample = if command == "smart_qc_sample_preview" {
                    let id = payload["sample_id"].as_str().ok_or("Missing QC sample")?;
                    self.samples
                        .iter()
                        .find(|s| s.id == id)
                        .ok_or("Unknown QC sample")?
                } else {
                    if payload.get("sample_id").is_some() {
                        return Err("Only sample previews accept a QC sample ID".into());
                    }
                    self.active()?
                };
                let input: QcInput =
                    serde_json::from_value(payload["input"].clone()).map_err(|e| e.to_string())?;
                let (pop, mut report) = qc(&sample.original, &input)?;
                report["sample_id"] = json!(sample.id);
                stamp(&mut report);
                if command.ends_with("preview") {
                    return Ok(report);
                }
                if payload["expected"]["preview_token"] != report["preview_token"] {
                    return Err("SmartQC preview changed; calculate again".into());
                }
                if self.active()?.gates.len() + 2 > 4096 {
                    return Err("Gate limit reached".into());
                }
                let next_id = self.next_id;
                let before = crate::edit_history::EditSnapshot::capture(self.active()?);
                let mut gates = vec![];
                for flagged in [false, true] {
                    let mut quality = pop.clone();
                    quality.flagged = flagged;
                    gates.push(Gate {
                        id: self.id("q"),
                        name: if flagged {
                            "SmartQC Flagged Events"
                        } else {
                            "SmartQC Good Events"
                        }
                        .into(),
                        parent_id: None,
                        definition: GateDefinition::Quality(QualityGate { quality }),
                    });
                }
                let id = gates[0].id.clone();
                let index = self
                    .samples
                    .iter()
                    .position(|s| Some(&s.id) == self.active_id.as_ref())
                    .unwrap();
                let mut all_gates = self.samples[index].gates.clone();
                all_gates.extend(gates);
                let mut plots = self.samples[index].plots.clone();
                if let Some(p) = plots
                    .iter_mut()
                    .find(|p| Some(&p.id) == self.samples[index].active_plot_id.as_ref())
                {
                    p.selected_gate_id = None;
                    p.population_gate_id = Some(id);
                }
                let checked =
                    crate::plots::synchronize_dynamic(&mut all_gates, &plots).and_then(|()| {
                        crate::plots::validate_metadata(
                            self.samples[index].data(),
                            &all_gates,
                            &plots,
                            self.samples[index].active_plot_id.as_deref(),
                        )
                    });
                if let Err(error) = checked {
                    self.next_id = next_id;
                    return Err(error);
                }
                let s = &mut self.samples[index];
                s.gates = all_gates;
                s.plots = plots;
                s.sync_active_plot_aliases();
                crate::control_gates::reconcile_groups(&mut self.samples[index], &before.gates);
                if let Err(error) = self.refresh_auto_after_metadata(&before) {
                    before.restore_metadata(&mut self.samples[index]);
                    self.next_id = next_id;
                    return Err(error);
                }
                self.record_edit(before, "smart_qc_apply", false);
                self.view()
            }
            "smart_comp_preview" | "smart_comp_apply" => {
                let input: CompInput =
                    serde_json::from_value(payload["input"].clone()).map_err(|e| e.to_string())?;
                let (model, mut report) = self.smart_comp(&input)?;
                stamp(&mut report);
                if command.ends_with("preview") {
                    return Ok(report);
                }
                if payload["expected"]["preview_token"] != report["preview_token"] {
                    return Err("SmartComp preview changed; calculate again".into());
                }
                if report["applicable"] != true {
                    return Err(
                        "SmartComp estimate is unstable or does not improve held-out residuals"
                            .into(),
                    );
                }
                self.commit_compensation_model(Some(model))?;
                self.smart_comp_audit.push(report);
                self.view()
            }
            _ => Err("Unknown smart analysis command".into()),
        }
    }
}
