//! Read-only population queries. A request can address an inactive sample and
//! must not replace the plot delta baseline, even when validation fails.
use super::{evaluate_membership, mask_for, stats, Membership, PreviousView, Sample, Session};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashSet, rc::Rc};

pub(crate) fn is_query(command: &str) -> bool {
    matches!(
        command,
        "gate_display_masks"
            | "smart_population_preview"
            | "population_statistics"
            | "recent_plot"
            | "event_export_fields"
            | "sample_details"
            | "overlay_query"
            | "gate_delete_impact"
            | "plots_delete_impact"
            | "export_template"
            | "preview_template"
            | "preview_plate_templates"
            | "preview_specimen_templates"
            | "preview_compensation_transfer"
            | "analyze_population"
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DisplayRequest {
    sample_id: String,
    gate_ids: HashSet<String>,
    indices: Vec<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StatisticsRequest {
    sample_id: String,
    // Explicit null requests all events. An omitted field must not silently
    // turn a malformed gated request into a whole-sample summary.
    #[serde(deserialize_with = "Option::deserialize")]
    gate_id: Option<String>,
    #[serde(default)]
    percentiles: Vec<f64>,
    #[serde(default)]
    hpcv: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RecentRequest {
    sample_id: String,
    plot_id: String,
    count: Option<usize>,
    percent: Option<f64>,
}

#[derive(Clone, Copy)]
pub(super) enum RecentEvents {
    Count(usize),
    Percent(f64),
}

impl RecentEvents {
    pub(super) fn size(self, total: usize) -> usize {
        match self {
            Self::Count(n) => n.min(total),
            Self::Percent(p) => ((total as f64 * p / 100.).ceil() as usize)
                .max(1)
                .min(total),
        }
    }
}

fn recent_plot(
    session: &Session,
    sample: &Sample,
    request: RecentRequest,
    previous: Option<&PreviousView>,
) -> Result<Value, String> {
    let window = match (request.count, request.percent) {
        (Some(n), None) if n > 0 => RecentEvents::Count(n),
        (None, Some(p)) if p > 0. && p <= 100. => RecentEvents::Percent(p),
        _ => return Err("Choose one positive event count or a percentage up to 100".into()),
    };
    let plot = sample
        .plots
        .iter()
        .find(|p| p.id == request.plot_id)
        .ok_or("Plot does not exist on this sample")?;
    if !matches!(plot.kind.as_str(), "scatter" | "density" | "contour") {
        return Err("Recent events require a scatter, density or contour plot".into());
    }
    if !sample.native_plot_axis_available(plot.settings.x)
        || !sample.native_plot_axis_available(plot.settings.y)
    {
        return Ok(super::unavailable_plot(
            sample.data(),
            &sample.id,
            plot,
            "Native plot parameter is unavailable",
        ));
    }
    let current = if plot.population_gate_id.is_some() || plot.selected_gate_id.is_some() {
        Some(membership(sample, previous)?)
    } else {
        None
    };
    let masks = current.as_ref().map_or(&[][..], |m| m.masks.as_slice());
    let rows = current
        .as_ref()
        .and_then(|m| m.rows_for(plot.population_gate_id.as_deref()));
    let visible = session
        .samples
        .iter()
        .flat_map(|s| &s.plots)
        .filter(|p| p.visible)
        .count();
    let budget = (80_000 / (visible + 1)).min(20_000);
    super::render_indexed_plot(
        sample.data(),
        &sample.id,
        plot,
        &sample.gates,
        masks,
        budget,
        20_000,
        rows,
        None,
        Some(window),
        Some(sample.into()),
        None,
    )
}

fn membership(sample: &Sample, previous: Option<&PreviousView>) -> Result<Rc<Membership>, String> {
    // A view is retired before the analysis layer can change. Borrow a matching
    // snapshot without consuming its row indices or mutating its projection cache.
    if let Some(cached) = previous.and_then(|p| p.axes.borrow().1.clone()) {
        if cached.sample == sample.id && cached.gates == sample.gates {
            return Ok(cached);
        }
    }
    evaluate_membership(sample.data(), &sample.gates, None)
}

fn gate_index(sample: &Sample, gate: &str) -> Result<usize, String> {
    sample
        .gates
        .iter()
        .position(|g| g.id == gate)
        .ok_or_else(|| "Population gate does not exist on this sample".into())
}

// The first event in each group of four is the low bit of a lowercase hex
// digit. Order is exactly that of the requested plot indices, including repeats.
fn encode(indices: &[usize], mask: &[bool]) -> String {
    let mut packed = String::with_capacity(indices.len().div_ceil(4));
    for chunk in indices.chunks(4) {
        let mut digit = 0usize;
        for (bit, &row) in chunk.iter().enumerate() {
            digit |= usize::from(mask[row]) << bit;
        }
        packed.push(b"0123456789abcdef"[digit] as char);
    }
    packed
}

pub(crate) fn query(
    session: &Session,
    command: &str,
    payload: Value,
    previous: Option<&PreviousView>,
) -> Result<Value, String> {
    let lookup = |id: &str| {
        session
            .samples
            .iter()
            .find(|s| s.id == id)
            .ok_or("Sample does not exist")
    };
    match command {
        "smart_population_preview" => session.population_preview(payload),
        "sample_details" => crate::sample_details::describe(session, payload),
        "event_export_fields" => crate::event_export::fields(session,payload),
        "overlay_query" => crate::overlay_query::query(session, payload),
        "export_template" => session.export_template(payload),
        "preview_template" => session.preview_template(payload),
        "preview_plate_templates" => session.preview_plate_templates(payload),
        "preview_specimen_templates" => session.preview_specimen_templates(payload),
        "preview_compensation_transfer" => session.preview_compensation_transfer(payload),
        "analyze_population" => {
            let request: crate::cell_models::population::Request =
                serde_json::from_value(payload).map_err(|e| e.to_string())?;
            let sample = lookup(&request.sample_id)?;
            let current = if let Some(id) = request.gate_id.as_deref() {
                gate_index(sample, id)?;
                Some(membership(sample, previous)?)
            } else {
                None
            };
            let masks = current.as_ref().map_or(&[][..], |m| m.masks.as_slice());
            let scope = mask_for(request.gate_id.as_deref(), &sample.gates, masks)?;
            crate::cell_models::population::analyze(sample.data(), scope, request)
        }
        "gate_delete_impact" => super::gate_removal::impact(session, payload),
        "plots_delete_impact" => super::plot_removal::impact(session, payload),
        "recent_plot" => {
            let request: RecentRequest =
                serde_json::from_value(payload).map_err(|e| e.to_string())?;
            let sample = lookup(&request.sample_id)?;
            recent_plot(session, sample, request, previous)
        }
        "gate_display_masks" => {
            let request: DisplayRequest =
                serde_json::from_value(payload).map_err(|e| e.to_string())?;
            let sample = lookup(&request.sample_id)?;
            if request.indices.len() > 80_000 || request.gate_ids.len() > 256 {
                return Err("Display masks are limited to 80,000 rows and 256 gates".into());
            }
            let events = sample.data().events();
            if request.indices.iter().any(|&i| i >= events) {
                return Err("Display row is outside the sample".into());
            }
            let gates = request
                .gate_ids
                .iter()
                .map(|id| gate_index(sample, id))
                .collect::<Result<Vec<_>, _>>()?;
            let mut masks = serde_json::Map::new();
            if !gates.is_empty() {
                let current = membership(sample, previous)?;
                for index in gates {
                    // An unavailable population has no membership value. A
                    // valid empty population has an explicit all-zero mask.
                    if let Ok(mask) = current.masks[index].as_slice() {
                        masks.insert(
                            sample.gates[index].id.clone(),
                            Value::String(encode(&request.indices, mask)),
                        );
                    }
                }
            }
            Ok(json!({"sample_id":sample.id,"indices_count":request.indices.len(),"masks":masks}))
        }
        "population_statistics" => {
            let request: StatisticsRequest =
                serde_json::from_value(payload).map_err(|e| e.to_string())?;
            let sample = lookup(&request.sample_id)?;
            if request.percentiles.len() > 16
                || request
                    .percentiles
                    .iter()
                    .any(|p| !(0.0..=100.0).contains(p))
            {
                return Err("Request at most 16 percentiles in the range 0–100".into());
            }
            let selected = request.gate_id.as_deref();
            let current = if let Some(id) = selected {
                gate_index(sample, id)?;
                Some(membership(sample, previous)?)
            } else {
                None
            };
            let masks = current.as_ref().map_or(&[][..], |m| m.masks.as_slice());
            let count = mask_for(selected, &sample.gates, masks).map(|mask| match mask {
                None => sample.data().events(),
                Some(mask) => current
                    .as_ref()
                    .and_then(|m| m.rows_for(selected))
                    .map_or_else(|| mask.iter().filter(|&&v| v).count(), <[usize]>::len),
            });
            let cached = previous.and_then(|p| {
                p.statistics
                    .iter()
                    .find(|st| st.sample == sample.id && st.scope.as_deref() == selected)
            });
            let mut statistics = match cached {
                Some(cached) => cached.rows.clone(),
                None => channel_statistics(sample, selected, current.as_deref())?,
            };
            if request.hpcv || !request.percentiles.is_empty() {
                let mask = mask_for(selected, &sample.gates, masks).ok().flatten();
                let rows = current.as_ref().and_then(|m| m.rows_for(selected));
                for (stat, col) in statistics.iter_mut().zip(&sample.data().columns) {
                    let mut values: Vec<f32> = if stat["available"] != true {
                        vec![]
                    } else if let Some(rows) = rows {
                        rows.iter()
                            .map(|&i| col[i])
                            .filter(|v| v.is_finite())
                            .collect()
                    } else {
                        col.iter()
                            .enumerate()
                            .filter_map(|(i, &v)| {
                                (v.is_finite() && mask.is_none_or(|m| m[i])).then_some(v)
                            })
                            .collect()
                    };
                    if !request.percentiles.is_empty() {
                        stat["percentiles"] =
                            json!(stats::percentiles(&mut values, &request.percentiles));
                    }
                    if request.hpcv {
                        stat["hpcv"] = json!(stat["mean"]
                            .as_f64()
                            .and_then(|m| stats::half_peak_cv(&values, m)));
                    }
                }
            }
            Ok(
                json!({"sample_id":sample.id,"gate_id":selected,"count":count.as_ref().ok(),
                "available":count.is_ok(),"unavailable_reason":count.as_ref().err(),"statistics":statistics}),
            )
        }
        _ => Err("Unknown population query".into()),
    }
}

// A partially selected gate often alternates between hits and misses. Fill
// the next slot on every row and advance only on a hit. Stop as soon as all
// selected rows are recorded, so trailing misses need no extra slot.
pub(super) fn population_rows(mask: &[bool], count: usize) -> Vec<usize> {
    if count < mask.len() / 16 {
        let mut rows = Vec::with_capacity(count);
        rows.extend(mask.iter().enumerate().filter_map(|(i, &v)| v.then_some(i)));
        return rows;
    }
    let mut rows = vec![0; count];
    let mut next = 0;
    for (i, &hit) in mask.iter().enumerate() {
        if next == count {
            break;
        }
        rows[next] = i;
        next += usize::from(hit);
    }
    rows
}

/// The same full-event channel summaries back the active plot and reports.
pub(super) fn channel_statistics(
    s: &Sample,
    selected: Option<&str>,
    masks: Option<&Membership>,
) -> Result<Vec<Value>, String> {
    let mut statistics = Vec::with_capacity(s.data().channels.len());
    let indexed = masks.and_then(|m| m.rows_for(selected));
    let masks = masks.map(|m| m.masks.as_slice()).unwrap_or_default();
    let mask = mask_for(selected, &s.gates, masks);
    let fallback = match mask {
        _ if indexed.is_some() => None,
        Ok(Some(m)) if m.len() >= 4096 && s.data().channels.len() >= 3 => {
            let count = m.iter().filter(|&&v| v).count();
            // Reuse one acquisition-order index instead of branching on the
            // same mask in each channel. Cap at 8 MiB on wasm32.
            (count <= 2_097_152).then(|| population_rows(m, count))
        }
        _ => None,
    };
    let rows = indexed.or(fallback.as_deref());
    // Attach an explicitly separate compatibility summary only
    // for the grid gate and populations descended from it.
    let mut ancestor = selected;
    let mut ncf = false;
    while let Some(g) = ancestor.and_then(|id| s.gates.iter().find(|g| g.id == id)) {
        if g.geometry().is_some_and(|g| g.polygon_rule.is_some()) {
            ncf = true;
            break;
        }
        ancestor = g.parent_id.as_deref();
    }
    // Each worker reduces a whole column in acquisition order.
    #[cfg(all(feature = "server-channels", target_arch = "wasm32"))]
    // An unavailable mask or a very large gated population with no row
    // index must stay on the serial path. Only an ungated plot uses all rows.
    let parallel = if rows.is_some() || matches!(mask, Ok(None)) {
        crate::server_channels::compute(s.data(), rows, ncf)
    } else {
        None
    };
    #[cfg(not(all(feature = "server-channels", target_arch = "wasm32")))]
    let parallel: Option<Vec<Value>> = None;
    for (index, (channel, col)) in s.data().channels.iter().zip(&s.data().columns).enumerate() {
        let available = mask
            .as_ref()
            .map_err(Clone::clone)
            .and_then(|_| s.data().require_channels(&[index]));
        let mut v = match &available {
            Ok(()) if parallel.is_some() => Ok(parallel.as_ref().unwrap()[index].clone()),
            Ok(()) if ncf => serde_json::to_value(stats::ncf_rows(
                col,
                rows,
                mask.as_ref().unwrap().ok_or("Missing NCF population")?,
            )?),
            Ok(()) => serde_json::to_value(match &rows {
                Some(rows) => stats::compute_rows(col, rows),
                None => stats::compute_stats(col, *mask.as_ref().unwrap())?,
            }),
            Err(_) => serde_json::to_value(stats::Statistics::default()),
        }
        .map_err(|e| e.to_string())?;
        if let Err(reason) = available {
            for value in v.as_object_mut().unwrap().values_mut() {
                *value = Value::Null;
            }
            v["available"] = json!(false);
            v["unavailable_reason"] = json!(reason);
        } else {
            v["available"] = json!(true);
            v["unavailable_reason"] = Value::Null;
        }
        v["channel"] = json!(channel.name);
        statistics.push(v);
    }
    Ok(statistics)
}

#[test]
fn indexed_population_preserves_acquisition_order_and_skips_trailing_misses() {
    for mask in [
        vec![false; 8192],
        vec![true; 8192],
        (0..8192).map(|row| row % 97 == 0).collect(),
        (0..8192).map(|row| row % 5 != 0 && row < 8000).collect(),
    ] {
        let expected: Vec<_> = (0..mask.len()).filter(|&row| mask[row]).collect();
        assert_eq!(population_rows(&mask, expected.len()), expected);
    }
}
