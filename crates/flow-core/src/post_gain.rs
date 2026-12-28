//! Reversible post-acquisition adjustment. Use current compensated values,
//! never the instrument columns or the working model as a writable target.
use crate::{
    fcs,
    session::{Sample, Session},
    stats::compute_stats,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    sample_id: String,
    channel: usize,
    gains: Vec<f64>,
    gate_id: Option<String>,
    format: Option<String>,
    #[serde(default)]
    editable: bool,
    domain: Option<[f64; 2]>,
}

pub(crate) fn adjusted(value: f32, gain: f64) -> Result<f32, String> {
    if gain == 1. || !value.is_finite() {
        return Ok(value);
    }
    let out = (value as f64 * gain) as f32;
    if !out.is_finite() || (value != 0. && out == 0.) {
        return Err("Post gain exceeds the event precision range".into());
    }
    Ok(out)
}

impl Session {
    fn gain_sample(&self, r: &Request) -> Result<&Sample, String> {
        let s = self.active()?;
        if s.id != r.sample_id {
            return Err("Post gain sample or channels changed".into());
        }
        self.validate_gains(s, r.channel, &r.gains)?;
        Ok(s)
    }
    pub(crate) fn validate_gains(
        &self,
        s: &Sample,
        channel: usize,
        gains: &[f64],
    ) -> Result<(), String> {
        let data = s.ungained_data();
        if gains.len() != data.channels.len() {
            return Err("Post gain sample or channels changed".into());
        }
        let control = s.compensation_control
            || s.ordinary_control.is_some()
            || s.spectral_control.is_some()
            || !s.control_gate_groups.is_empty()
            || self
                .samples
                .iter()
                .filter_map(|x| x.auto_compensation.as_ref())
                .any(|a| {
                    a.input.controls.iter().any(|c| c.sample_id == s.id)
                        || a.input
                            .universal_negative
                            .as_ref()
                            .is_some_and(|c| c.sample_id == s.id)
                });
        if control {
            return Err("Post gain is unavailable for compensation controls".into());
        }
        data.require_channels(&[channel])?;
        for (i, &gain) in gains.iter().enumerate() {
            if !gain.is_finite() || gain <= 0. {
                return Err("Post gain must be positive and finite".into());
            }
            if gain != 1. {
                data.require_channels(&[i])?;
                let range = data.channels[i].range * gain;
                if !range.is_finite() || range <= 0. {
                    return Err("Post gain exceeds the event precision range".into());
                }
                // Do not multiply logarithmically encoded acquisition values.
                if let Some(e) = fcs::get(&data.metadata, &format!("$P{}E", i + 1)) {
                    let parts = e.split(',').collect::<Vec<_>>();
                    if parts.len() != 2 || parts.iter().any(|v| v.trim().parse::<f64>() != Ok(0.)) {
                        return Err("Post gain requires linear acquisition values".into());
                    }
                }
            }
        }
        Ok(())
    }

    pub(crate) fn preview_post_gain(&self, payload: Value) -> Result<Value, String> {
        let r: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let s = self.gain_sample(&r)?;
        let mask = selection(s, r.gate_id.as_deref())?;
        let mut events = s.ungained_data().columns[r.channel]
            .iter()
            .copied()
            .enumerate()
            .filter_map(|(i, v)| mask.as_ref().is_none_or(|m| m[i]).then_some(v))
            .collect::<Vec<_>>();
        let before = compute_stats(&events, None)?;
        for v in &mut events {
            *v = adjusted(*v, r.gains[r.channel])?;
        }
        let after = compute_stats(&events, None)?;
        let mut lo = before
            .min
            .unwrap_or(0.)
            .min(after.min.unwrap_or(0.))
            .min(0.);
        let mut hi = before
            .max
            .unwrap_or(0.)
            .max(after.max.unwrap_or(0.))
            .max(0.);
        let padding = if hi == lo { 1. } else { (hi - lo) * 0.08 };
        lo -= padding;
        hi += padding;
        // The caller may focus on the visible axis to avoid a distant outlier
        // squeezing the entire peak to a single bin. Statistics stay full-scope.
        if let Some([left, right]) = r.domain {
            let width = right - left;
            if !width.is_finite() || width <= 0. || width / 192. == 0. {
                return Err("Invalid post gain preview range".into());
            }
            lo = left;
            hi = right;
        }
        let bins = |values: &[f32], selection: Option<&[bool]>| {
            let mut bins = vec![0usize; 192];
            for (i, &v) in values.iter().enumerate() {
                if v.is_finite()
                    && lo <= f64::from(v)
                    && f64::from(v) <= hi
                    && selection.is_none_or(|m| m[i])
                {
                    let index = ((v as f64 - lo) / (hi - lo) * 192.).floor() as usize;
                    bins[index.min(191)] += 1;
                }
            }
            bins
        };
        let reference = bins(&s.ungained_data().columns[r.channel], mask.as_deref());
        Ok(
            json!({"before":before,"after":after,"domain":[lo,hi],"reference":reference,
            "adjusted":bins(&events,None),"channel":r.channel,"gain":r.gains[r.channel]}),
        )
    }

    pub fn export_post_gain_events(&self, payload: Value) -> Result<Vec<u8>, String> {
        let r: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let s = self.gain_sample(&r)?;
        let mask = selection(s, r.gate_id.as_deref())?;
        let d = s.ungained_data();
        if r.editable {
            if r.format.as_deref() != Some("fcs") {
                return Err(crate::editable_fcs::OPTIONS.into());
            }
            return crate::editable_fcs::write(s, mask.as_deref(), Some(&r.gains), &fcs::Output::default());
        }
        match r.format.as_deref() {
            Some("csv") => {
                Ok(fcs::export_csv_with_gain(d, mask.as_deref(), Some(&r.gains))?.into_bytes())
            }
            Some("fcs") => {
                let meta = metadata(s, &r.gains);
                fcs::write_fcs_with_metadata(d, mask.as_deref(), &meta, Some(&r.gains))
            }
            _ => Err("Invalid post gain export format".into()),
        }
    }
}

pub(crate) fn metadata(s: &Sample, gains: &[f64]) -> BTreeMap<String, String> {
    let d = s.ungained_data();
    // Final-valued FCS. Do not copy a spillover model, input gain or
    // spectral basis that another importer could execute a second time.
    let mut meta = BTreeMap::from([
        ("FLOWFORGE_PROCESSING".to_string(), "post_gain".to_string()),
        (
            "FLOWFORGE_INPUT_STAGE".to_string(),
            "final_values".to_string(),
        ),
        ("FLOWFORGE_POST_GAIN".to_string(), json!(gains).to_string()),
    ]);
    if s.is_only_unmixed() {
        meta.insert("#NCUnmixed".into(), "True".into());
    }
    for i in 1..=d.channels.len() {
        let key = format!("$P{i}E");
        if let Some(value) = fcs::get(&d.metadata, &key) {
            meta.insert(key, value.to_string());
        }
        meta.insert(format!("$P{i}G"), "1".to_string());
    }
    meta
}

pub(crate) fn selection(sample: &Sample, id: Option<&str>) -> Result<Option<Vec<bool>>, String> {
    let Some(id) = id else { return Ok(None) };
    let i = sample
        .gates
        .iter()
        .position(|g| g.id == id)
        .ok_or("Post gain population changed")?;
    let mut masks = sample.masks()?;
    match masks.swap_remove(i) {
        crate::plots::GateMask::Available(mask) => Ok(Some(mask)),
        crate::plots::GateMask::Unavailable(why) => Err(why),
    }
}

use crate::{edit_history::EditSnapshot, model::Dataset, plots};
use std::sync::Arc;

/// Derive a disposable read-only analysis view, never multiplying an existing gain.
/// Preserve channel metadata and the instrument range. Only event values move.
pub(crate) fn gained_data(data: &Dataset, gains: &[f64]) -> Result<Dataset, String> {
    if gains.len() != data.channels.len() || gains.len() != data.columns.len() {
        return Err("Post gain sample or channels changed".into());
    }
    let mut out = data.clone();
    for (i, &gain) in gains.iter().enumerate() {
        if gain == 1. {
            continue;
        }
        if !gain.is_finite() || gain <= 0. {
            return Err("Post gain must be positive and finite".into());
        }
        data.require_channels(&[i])?;
        for v in &mut out.columns[i] {
            *v = adjusted(*v, gain)?;
        }
    }
    Ok(out)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Apply {
    sample_id: String,
    channels: Vec<String>,
    expected: Option<Vec<f64>>,
    gains: Vec<f64>,
    hold_plot_id: Option<String>,
}

impl Session {
    pub(crate) fn replace_post_gain(
        &mut self,
        id: &str,
        factors: Option<Vec<f64>>,
    ) -> Result<(), String> {
        let index = self
            .samples
            .iter()
            .position(|s| s.id == id)
            .ok_or("Unknown post gain sample")?;
        let sample = &self.samples[index];
        let (factors, cache) = match factors {
            Some(f) if f.len() != sample.ungained_data().channels.len() => {
                return Err("Post gain sample or channels changed".into())
            }
            Some(f) if f.iter().any(|x| *x != 1.) => {
                let first = f.iter().position(|&g| g != 1.).unwrap();
                self.validate_gains(sample, first, &f)?;
                let cache = gained_data(sample.ungained_data(), &f)?;
                (Some(f), Some(Arc::new(cache)))
            }
            _ => (None, None),
        };
        self.samples[index].post_gain = factors;
        self.samples[index].gained = cache;
        Ok(())
    }

    pub(crate) fn set_post_gain(&mut self, payload: Value) -> Result<Value, String> {
        let r: Apply = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let index = self
            .samples
            .iter()
            .position(|s| s.id == r.sample_id)
            .ok_or("Unknown post gain sample")?;
        let s = &self.samples[index];
        if !s.data().channels.iter().map(|c| &c.name).eq(&r.channels)
            || r.gains.len() != r.channels.len()
            || r.expected != s.post_gain
        {
            return Err("Post gain sample or channels changed".into());
        }
        if s.post_gain
            .as_ref()
            .map_or_else(|| r.gains.iter().all(|&v| v == 1.), |f| f == &r.gains)
        {
            return self.view();
        }
        // When dragging a curve, pin its auto X frame before the first shift.
        // Do not modify count axes, other views or acquisition range metadata.
        let pin = if let Some(id) = r.hold_plot_id {
            let pos = s
                .plots
                .iter()
                .position(|p| p.id == id && p.kind == "histogram" && p.visible)
                .ok_or("Post gain histogram changed")?;
            let p = &s.plots[pos];
            if p.axis_ranges.x.is_none() {
                let bounds = plots::resolved_bounds(s.data(), p, &s.gates, &s.masks()?)?;
                let mut ranges = p.axis_ranges.clone();
                ranges.x = Some([
                    p.settings.x_transform.inverse(bounds[0])?,
                    p.settings.x_transform.inverse(bounds[1])?,
                ]);
                ranges.validate(p)?;
                Some((pos, ranges))
            } else {
                None
            }
        } else {
            None
        };
        let before = EditSnapshot::capture(s);
        let previous = s.gained.clone();
        self.replace_post_gain(&r.sample_id, Some(r.gains))?;
        if let Some((pos, ranges)) = pin {
            self.samples[index].plots[pos].axis_ranges = ranges;
        }
        let mut view = match self.view() {
            Ok(view) => view,
            Err(e) => {
                let sample = &mut self.samples[index];
                before.restore_metadata(sample);
                sample.gained = previous;
                sample.post_gain = before.post_gain;
                return Err(e);
            }
        };
        self.record_edit(before, "set_post_gain", false);
        view["edit_history"] = self.edit_history_view();
        Ok(view)
    }
}
