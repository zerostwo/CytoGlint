//! Gate-only projection for removal of an ordinary universal negative.
//! Existing role IDs, parent links and manual geometry remain authoritative.
//! No fitting, membership edits, new objects or history writes happen here.
use crate::{
    control_gates::{centered_log_bounds, ControlGateGroup},
    gates::Shape,
    numerics::Transform,
    plots::{self, PlotState},
    session::{Sample, Session},
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

fn automatic(group: &ControlGateGroup, id: &str) -> bool {
    group.auto_snap_gate_ids.iter().any(|g| g == id)
        && !group.manual_gate_ids.iter().any(|g| g == id)
}

fn population(sample: &Sample, plot: &PlotState) -> Result<Vec<usize>, String> {
    let masks = plots::gate_masks(sample.data(), &sample.gates)?;
    let mask = plot
        .population_gate_id
        .as_ref()
        .map(|id| {
            let i = sample
                .gates
                .iter()
                .position(|g| &g.id == id)
                .ok_or("Control plot population does not exist")?;
            masks[i].as_slice()
        })
        .transpose()?;
    Ok((0..sample.data().events())
        .filter(|i| mask.is_none_or(|m| m[*i]))
        .collect())
}

/// Centered linear histogram bounds, with an uncapped 2% head and 5% tail.
/// Source scatter union uses these cuts; Main contour fitting separately uses
/// its existing two-pass 2%/2% proposal. This is not a sorted percentile.
fn centered_scatter(values: &[f32], range: f64) -> Result<[f64; 2], String> {
    if values.is_empty() || values.iter().any(|v| !v.is_finite()) {
        return Err("Scatter autoscale requires a finite nonempty population".into());
    }
    let lo = values.iter().copied().fold(f32::INFINITY, f32::min) as f64;
    let hi = values.iter().copied().fold(f32::NEG_INFINITY, f32::max) as f64;
    if hi <= lo {
        return Err("Scatter autoscale has a degenerate population".into());
    }
    let mut counts = [0_usize; 1024];
    for &v in values {
        counts[(((v as f64 - lo) / (hi - lo) * 1023.).trunc() as usize).min(1023)] += 1;
    }
    let tail = |reverse: bool, fraction: f64| {
        let target = values.len() as f64 * fraction;
        let mut total = 0;
        for step in 0..1024 {
            let i = if reverse { 1023 - step } else { step };
            total += counts[i];
            if total as f64 >= target {
                let boundary = if total as f64 == target {
                    i
                } else if reverse {
                    (i + 1).min(1023)
                } else {
                    i.saturating_sub(1)
                };
                return lo + (hi - lo) * boundary as f64 / 1023.;
            }
        }
        lo
    };
    let head = tail(false, 0.02);
    let tail = tail(true, 0.05);
    let span = tail - head;
    let bounds = [(head - span).max(1.), (tail + span).min(range)];
    if !bounds.iter().all(|v| v.is_finite()) || bounds[0] >= bounds[1] {
        return Err("Scatter autoscale is empty after range confinement".into());
    }
    Ok(bounds)
}

fn union_scatter(
    session: &mut Session,
    donors: &[String],
    reasons: &mut BTreeMap<String, Vec<String>>,
) -> Result<(), String> {
    let mut eligible = Vec::new();
    let mut union: Option<[f64; 4]> = None;
    for id in donors {
        let sample = session
            .samples
            .iter()
            .find(|s| &s.id == id)
            .ok_or("Control sample does not exist")?;
        if sample.data().events() == 0 {
            continue;
        }
        let mut seen = HashSet::new();
        for group in sample
            .control_gate_groups
            .iter()
            .filter(|g| g.input.purpose.is_ordinary() && g.scatter_channels.is_some())
        {
            if group
                .main_gate_id
                .as_ref()
                .is_some_and(|id| !automatic(group, id))
            {
                continue;
            }
            let Some(plot) = group
                .plot_ids
                .first()
                .and_then(|id| sample.plots.iter().find(|p| &p.id == id))
            else {
                continue;
            };
            if !seen.insert(&plot.id) {
                continue;
            }
            if plot.settings.x_transform != Transform::Linear
                || plot.settings.y_transform != Transform::Linear
            {
                reasons.get_mut(id).unwrap().push("Nonlinear scatter viewport retained; centered scatter union supports linear axes".into());
                continue;
            }
            let bounds = (|| {
                let indices = population(sample, plot)?;
                sample
                    .data()
                    .require_channels(&[plot.settings.x, plot.settings.y])?;
                let mut b = [0.; 4];
                for (axis, channel) in [plot.settings.x, plot.settings.y].into_iter().enumerate() {
                    let values: Vec<_> = indices
                        .iter()
                        .map(|i| sample.data().columns[channel][*i])
                        .collect();
                    b[axis * 2..axis * 2 + 2].copy_from_slice(&centered_scatter(
                        &values,
                        sample.data().channels[channel].range,
                    )?);
                }
                Ok::<_, String>(b)
            })();
            let bounds = bounds.or_else(|error| {
                reasons.get_mut(id).unwrap().push(format!(
                    "Scatter autoscale unavailable; union uses its existing viewport: {error}"
                ));
                let mut old = plot.clone();
                crate::control_axis_refresh::freeze_viewport(
                    sample,
                    &mut old,
                    sample.data(),
                    &sample.gates,
                )?;
                let x = old.axis_ranges.x.ok_or("Scatter viewport X unavailable")?;
                let y = old.axis_ranges.y.ok_or("Scatter viewport Y unavailable")?;
                Ok::<_, String>([x[0], x[1], y[0], y[1]])
            });
            match bounds {
                Ok(b) => {
                    union = Some(union.map_or(b, |u| {
                        [
                            u[0].min(b[0]),
                            u[1].max(b[1]),
                            u[2].min(b[2]),
                            u[3].max(b[3]),
                        ]
                    }));
                    eligible.push((id.clone(), plot.id.clone()));
                }
                Err(e) => reasons
                    .get_mut(id)
                    .unwrap()
                    .push(format!("Scatter viewport retained: {e}")),
            }
        }
    }
    if let Some(bounds) = union {
        for (id, plot_id) in eligible {
            let sample = session.samples.iter_mut().find(|s| s.id == id).unwrap();
            let plot = sample.plots.iter_mut().find(|p| p.id == plot_id).unwrap();
            plot.axis_ranges.x = Some([bounds[0], bounds[1]]);
            plot.axis_ranges.y = Some([bounds[2], bounds[3]]);
            plot.axis_minima
                .x
                .record(&plot.settings.x_transform, bounds[0]);
            plot.axis_minima
                .y
                .record(&plot.settings.y_transform, bounds[2]);
            plot.axis_ranges.validate(plot)?;
        }
    }
    Ok(())
}

fn snap_main(sample: &mut Sample, group_index: usize) -> Result<Option<Value>, String> {
    let group = &sample.control_gate_groups[group_index];
    let Some(id) = &group.main_gate_id else {
        return Ok(None);
    };
    if !automatic(group, id) {
        return Ok(None);
    }
    let gate_index = sample
        .gates
        .iter()
        .position(|g| &g.id == id)
        .ok_or("Main gate does not exist")?;
    let geometry = sample.gates[gate_index]
        .geometry()
        .ok_or("Main is not geometric")?;
    if !matches!(geometry.shape, Shape::Polygon { .. }) {
        return Err("Existing automatic Main is not a polygon; geometry retained".into());
    }
    let plot = geometry
        .owner_plot_id
        .as_ref()
        .and_then(|id| sample.plots.iter().find(|p| &p.id == id))
        .ok_or("Main owner plot does not exist")?;
    if plot.settings.x != geometry.x || plot.settings.y != geometry.y {
        return Err("Main axes differ from its owner plot; geometry retained".into());
    }
    if plot.settings.x_transform != Transform::Linear
        || plot.settings.y_transform != Transform::Linear
    {
        return Err("Nonlinear Main contour fitting is unavailable; geometry retained".into());
    }
    let indices = population(sample, plot)?;
    sample.data().require_channels(&[geometry.x, geometry.y])?;
    let x: Vec<_> = indices
        .iter()
        .map(|i| sample.data().columns[geometry.x][*i])
        .collect();
    let y: Vec<_> = indices
        .iter()
        .map(|i| sample.data().columns[geometry.y][*i])
        .collect();
    let report = crate::auto_gate_scatter::propose_scatter(
        &x,
        &y,
        sample.data().channels[geometry.x].range,
        sample.data().channels[geometry.y].range,
    )?;
    let vertices = report
        .raw_vertices
        .iter()
        .map(|v| {
            Ok([
                geometry.x_transform.forward(v[0])?,
                geometry.y_transform.forward(v[1])?,
            ])
        })
        .collect::<Result<Vec<_>, String>>()?;
    let shape = Shape::Polygon { vertices };
    shape.validate()?;
    if let crate::session::GateDefinition::Geometry(g) = &mut sample.gates[gate_index].definition {
        g.shape = shape;
    }
    sample.control_gate_groups[group_index].raw_geometry.main = Some(report.raw_vertices.clone());
    Ok(Some(
        json!({"group_id": sample.control_gate_groups[group_index].id, "main":report}),
    ))
}

fn snap_pair(sample: &mut Sample, group_index: usize) -> Result<Option<Value>, String> {
    let group = &sample.control_gate_groups[group_index];
    let (Some(negative), Some(positive)) = (&group.negative_gate_id, &group.positive_gate_id)
    else {
        return Ok(None);
    };
    if !automatic(group, negative) || !automatic(group, positive) {
        return Ok(None);
    }
    let ids = [negative.clone(), positive.clone()];
    let indices = ids
        .iter()
        .map(|id| {
            sample
                .gates
                .iter()
                .position(|g| &g.id == id)
                .ok_or_else(|| "Stain gate does not exist".to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    let geometries = indices
        .iter()
        .map(|i| {
            sample.gates[*i]
                .geometry()
                .cloned()
                .ok_or_else(|| "Stain gate is not geometric".to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    let plot = geometries[0]
        .owner_plot_id
        .as_ref()
        .and_then(|id| sample.plots.iter().find(|p| &p.id == id))
        .ok_or("Negative owner plot does not exist")?
        .clone();
    if geometries.iter().any(|g| {
        !matches!(g.shape, Shape::Range { .. })
            || g.x != plot.settings.x
            || g.owner_plot_id.as_deref() != Some(&plot.id)
    }) {
        return Err(
            "Stain pair must retain range shapes on one source axis; geometry retained".into(),
        );
    }
    let parent_indices = population(sample, &plot)?;
    let channel = plot.settings.x;
    sample.data().require_channels(&[channel])?;
    let values: Vec<_> = parent_indices
        .iter()
        .map(|i| sample.data().columns[channel][*i])
        .collect();
    let mut detection = centered_log_bounds(&values, sample.data().channels[channel].range)?;
    if matches!(plot.settings.x_transform, Transform::Logicle { .. }) {
        let negative = crate::auto_gate_histogram::source_negative_axis_min(&values);
        if negative < 0. {
            detection[0] = negative;
        }
    }
    let mut viewport = plot.clone();
    crate::control_axis_refresh::freeze_viewport(
        sample,
        &mut viewport,
        sample.data(),
        &sample.gates,
    )?;
    let display = viewport
        .axis_ranges
        .x
        .ok_or("Stain viewport has no X range")?;
    let report = crate::auto_gate_histogram::propose_stain_with_bounds(
        &values,
        &plot.settings.x_transform,
        detection,
        display,
        false,
    )?;
    let (Some(negative), Some(positive)) = (report.negative, report.positive) else {
        return Err(format!(
            "Stain geometry retained: {}",
            report.reason.as_deref().unwrap_or("no accepted peaks")
        ));
    };
    let shapes = [negative, positive]
        .into_iter()
        .zip(&geometries)
        .map(|(range, g)| {
            let shape = Shape::Range {
                min: g.x_transform.forward(range[0])?,
                max: g.x_transform.forward(range[1])?,
            };
            shape.validate()?;
            Ok(shape)
        })
        .collect::<Result<Vec<_>, String>>()?;
    // Validate both before writing either; IDs and parent references never move.
    for (i, shape) in indices.into_iter().zip(shapes) {
        if let crate::session::GateDefinition::Geometry(g) = &mut sample.gates[i].definition {
            g.shape = shape;
        }
    }
    sample.control_gate_groups[group_index]
        .raw_geometry
        .negative = Some(negative);
    sample.control_gate_groups[group_index]
        .raw_geometry
        .positive = Some(positive);
    Ok(Some(
        json!({"group_id":sample.control_gate_groups[group_index].id, "stain":report}),
    ))
}

pub(crate) fn prepare(session: &mut Session, donor_ids: &[String]) -> Result<Value, String> {
    let mut unique = HashSet::new();
    let mut before = BTreeMap::new();
    let mut reasons = BTreeMap::new();
    for id in donor_ids {
        if !unique.insert(id) {
            return Err("Duplicate ordinary donor in gate transition".into());
        }
        let sample = session
            .samples
            .iter()
            .find(|s| &s.id == id)
            .ok_or("Control sample does not exist")?;
        plots::gate_order(&sample.gates)?;
        before.insert(id.clone(), (sample.gates.clone(), sample.plots.clone()));
        reasons.insert(id.clone(), vec![]);
    }
    union_scatter(session, donor_ids, &mut reasons)?;
    let mut diagnostics = Vec::new();
    for id in donor_ids {
        let sample = session.samples.iter_mut().find(|s| &s.id == id).unwrap();
        let groups: Vec<_> = sample
            .control_gate_groups
            .iter()
            .enumerate()
            .filter(|(_, g)| g.input.purpose.is_ordinary())
            .map(|(i, _)| i)
            .collect();
        for &i in &groups {
            sample.control_gate_groups[i].input.shared_negative = false;
        }
        let mut reports = Vec::new();
        if sample.data().events() <= 10 {
            reasons
                .get_mut(id)
                .unwrap()
                .push("Ten or fewer sample events: existing gate geometry retained".into());
        } else {
            // Dependency order ensures all Main polygons settle before stain
            // populations are read, including groups whose plots reference peers.
            let order = crate::control_axis_refresh::plot_order(&sample.plots, &sample.gates)?;
            for main in [true, false] {
                let mut pending = groups.clone();
                pending.sort_by_key(|i| {
                    let group = &sample.control_gate_groups[*i];
                    let plot = group
                        .plot_ids
                        .get(if main { 0 } else { group.stain_plot_index() });
                    order
                        .iter()
                        .position(|j| Some(&sample.plots[*j].id) == plot)
                        .unwrap_or(usize::MAX)
                });
                for i in pending {
                    match if main {
                        snap_main(sample, i)
                    } else {
                        snap_pair(sample, i)
                    } {
                        Ok(Some(report)) => reports.push(report),
                        Ok(None) => {}
                        Err(reason) => reasons.get_mut(id).unwrap().push(reason),
                    }
                }
            }
        }
        plots::validate_metadata(
            sample.data(),
            &sample.gates,
            &sample.plots,
            sample.active_plot_id.as_deref(),
        )?;
        crate::control_gates::validate_groups(sample)?;
        let (old_gates, old_plots) = &before[id];
        let changed_gates: Vec<_> = sample
            .gates
            .iter()
            .zip(old_gates)
            .filter(|(a, b)| a != b)
            .map(|(g, _)| g.id.clone())
            .collect();
        let changed_plots: Vec<_> = sample
            .plots
            .iter()
            .zip(old_plots)
            .filter(|(a, b)| a != b)
            .map(|(p, _)| p.id.clone())
            .collect();
        diagnostics.push(json!({"sample_id":id,"changed_gate_ids":changed_gates,"changed_plot_ids":changed_plots,"reasons":reasons[id],"reports":reports}));
    }
    Ok(Value::Array(diagnostics))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        model::{Channel, Dataset},
        session::GateDefinition,
    };

    fn single_peak() -> Vec<f32> {
        (0..20_000)
            .map(|i| {
                let q = (i as f64 + 0.5) / 20_000.;
                if q < 0.5 {
                    (900. + (2. * q).sqrt() * 100.) as f32
                } else {
                    (1100. - (2. * (1. - q)).sqrt() * 100.) as f32
                }
            })
            .collect()
    }

    fn fixture(values: Vec<f32>) -> Session {
        let mut session = Session::default();
        session
            .add_dataset(Dataset {
                name: "removal gates".into(),
                channels: ["FL1-A", "FL2-A"]
                    .into_iter()
                    .map(|name| Channel {
                        name: name.into(),
                        label: name.into(),
                        range: 100_000.,
                    })
                    .collect(),
                columns: vec![values.clone(), values],
                metadata: Default::default(),
                unavailable_channels: Default::default(),
            })
            .unwrap();
        let id = session.samples[0].id.clone();
        session
            .dispatch_control_gates(
                "generate_control_gates",
                json!({"sample_id":id,"source_parameter":"FL1-A","shared_negative":true}),
            )
            .unwrap();
        let sample = &mut session.samples[0];
        let group = sample.control_gate_groups[0].clone();
        let plot = sample
            .plots
            .iter_mut()
            .find(|p| p.id == group.plot_ids[0])
            .unwrap();
        plot.settings.x_transform = Transform::Log10;
        plot.axis_ranges.x = Some([1., 100_000.]);
        plot.logicle_settings.clear();
        for (id, range) in [
            (group.negative_gate_id.unwrap(), [0., 2.]),
            (group.positive_gate_id.unwrap(), [2., 5.]),
        ] {
            let g = sample.gates.iter_mut().find(|g| g.id == id).unwrap();
            if let GateDefinition::Geometry(g) = &mut g.definition {
                g.x_transform = Transform::Log10;
                g.shape = Shape::Range {
                    min: range[0],
                    max: range[1],
                };
            }
        }
        sample.control_gate_groups[0].raw_geometry.negative = Some([1., 100.]);
        sample.control_gate_groups[0].raw_geometry.positive = Some([100., 100_000.]);
        session
    }
    #[test]
    fn single_peak_switches_to_local_negative_without_replacing_roles_or_parents() {
        let mut session = fixture(single_peak());
        let id = session.samples[0].id.clone();
        let old = session.samples[0].clone();
        let result = prepare(&mut session, &[id]).unwrap();
        let next = &session.samples[0];
        assert_eq!(next.gates.len(), old.gates.len());
        assert_eq!(next.plots, old.plots);
        assert_eq!(next.original.columns, old.original.columns);
        for (a, b) in next.gates.iter().zip(&old.gates) {
            assert_eq!(a.id, b.id);
            assert_eq!(a.parent_id, b.parent_id);
            assert_eq!(a.owner_plot_id(), b.owner_plot_id());
        }
        let group = &next.control_gate_groups[0];
        assert!(!group.input.shared_negative);
        assert_eq!(result[0]["changed_gate_ids"].as_array().unwrap().len(), 2);
        let negative = group.raw_geometry.negative.unwrap();
        let positive = group.raw_geometry.positive.unwrap();
        assert_eq!(negative[1], positive[0]);
        assert_eq!(
            result[0]["reports"][0]["stain"]["peak_count"], 1,
            "negative={negative:?} positive={positive:?}"
        );
        assert!((positive[1] - (positive[0] + 100_000.) / 2.).abs() < 0.1);
        assert!(
            next.original.columns[0]
                .iter()
                .filter(|v| (**v as f64) >= negative[0] && (**v as f64) <= negative[1])
                .count()
                > 1000
        );
        assert_eq!(
            next.original.columns[0]
                .iter()
                .filter(|v| (**v as f64) >= positive[0] && (**v as f64) <= positive[1])
                .count(),
            0
        );
        assert_eq!(result[0]["reports"][0]["stain"]["peak_count"], 1);
    }
    #[test]
    fn one_manual_member_prevents_paired_autosnap() {
        let mut session = fixture(single_peak());
        let sample = &mut session.samples[0];
        let id = sample.id.clone();
        let group = &mut sample.control_gate_groups[0];
        let negative = group.negative_gate_id.clone().unwrap();
        group.auto_snap_gate_ids.retain(|id| id != &negative);
        group.manual_gate_ids.push(negative);
        let before = sample.gates.clone();
        let geometry = group.raw_geometry.clone();
        let result = prepare(&mut session, &[id]).unwrap();
        assert_eq!(session.samples[0].gates, before);
        assert_eq!(
            session.samples[0].control_gate_groups[0].raw_geometry,
            geometry
        );
        assert_eq!(result[0]["changed_gate_ids"], json!([]));
        assert!(
            !session.samples[0].control_gate_groups[0]
                .input
                .shared_negative
        );
    }
    #[test]
    fn small_empty_and_degenerate_populations_retain_geometry() {
        for values in [vec![], vec![100.; 10], vec![100.; 100]] {
            let mut session = fixture(values);
            let before = session.samples[0].gates.clone();
            let id = session.samples[0].id.clone();
            let result = prepare(&mut session, &[id]).unwrap();
            assert_eq!(session.samples[0].gates, before);
            assert_eq!(result[0]["changed_gate_ids"], json!([]));
            assert!(!result[0]["reasons"].as_array().unwrap().is_empty());
        }
    }
    #[test]
    fn scatter_union_uses_five_percent_tail_and_histogram_boundaries() {
        let values: Vec<_> = (0..100).map(|v| v as f32).collect();
        let b = centered_scatter(&values, 1000.).unwrap();
        // Exact two-event head reaches bin10; exact five-event upper tail
        // reaches bin981. Returned boundaries are histogram coordinates.
        let head = 10. * 99. / 1023.;
        let tail = 981. * 99. / 1023.;
        assert_eq!(b[0], 1.);
        assert!((b[1] - (2. * tail - head)).abs() < 1e-12);
    }
    #[test]
    fn scatter_union_updates_auto_plots_and_keeps_manual_main_and_gate_order() {
        let mut session = Session::default();
        let mut ids = vec![];
        for offset in [0., 80_000., 160_000.] {
            let mut data = crate::model::synthetic_demo(300);
            for v in &mut data.columns[0] {
                *v += offset;
            }
            for channel in &mut data.channels {
                channel.range = 1_000_000.;
            }
            session.add_dataset(data).unwrap();
            let id = session.samples.last().unwrap().id.clone();
            session
                .dispatch_control_gates(
                    "generate_control_gates",
                    json!({"sample_id":id,"source_parameter":"FL1-A","shared_negative":true}),
                )
                .unwrap();
            ids.push(id);
        }
        let sample = &mut session.samples[2];
        let group = &mut sample.control_gate_groups[0];
        let main = group.main_gate_id.clone().unwrap();
        group.auto_snap_gate_ids.retain(|g| g != &main);
        group.manual_gate_ids.push(main.clone());
        let old_main = sample.gates.iter().find(|g| g.id == main).unwrap().clone();
        let old_plot = sample
            .plots
            .iter()
            .find(|p| p.id == group.plot_ids[0])
            .unwrap()
            .clone();
        let before_ids: Vec<_> = session
            .samples
            .iter()
            .map(|s| {
                s.gates
                    .iter()
                    .map(|g| (g.id.clone(), g.parent_id.clone()))
                    .collect::<Vec<_>>()
            })
            .collect();
        let result = prepare(&mut session, &ids).unwrap();
        let plots: Vec<_> = session
            .samples
            .iter()
            .map(|s| {
                s.plots
                    .iter()
                    .find(|p| p.id == s.control_gate_groups[0].plot_ids[0])
                    .unwrap()
            })
            .collect();
        assert_eq!(plots[0].axis_ranges, plots[1].axis_ranges);
        assert_ne!(plots[0].axis_ranges.x, old_plot.axis_ranges.x);
        assert_eq!(plots[2], &old_plot);
        assert_eq!(
            session.samples[2]
                .gates
                .iter()
                .find(|g| g.id == main)
                .unwrap(),
            &old_main
        );
        assert!(!result[2]["changed_gate_ids"]
            .as_array()
            .unwrap()
            .contains(&json!(main)));
        for (sample, before) in session.samples.iter().zip(before_ids) {
            assert_eq!(
                sample
                    .gates
                    .iter()
                    .map(|g| (g.id.clone(), g.parent_id.clone()))
                    .collect::<Vec<_>>(),
                before
            );
        }
    }
    #[test]
    fn two_peaks_split_without_using_current_display_maximum() {
        let mut values = single_peak();
        values.extend(single_peak().into_iter().map(|v| v * 15.));
        let mut session = fixture(values);
        let id = session.samples[0].id.clone();
        let result = prepare(&mut session, &[id]).unwrap();
        let report = &result[0]["reports"][0]["stain"];
        assert_eq!(report["peak_count"], 2);
        let group = &session.samples[0].control_gate_groups[0];
        let n = group.raw_geometry.negative.unwrap();
        let p = group.raw_geometry.positive.unwrap();
        assert_eq!(n[1], p[0]);
        assert!(n[0] < 1000. && n[1] > 1000.);
        assert!(p[0] < 15_000. && p[1] > 15_000. && p[1] < 30_000.);
    }
    #[test]
    fn no_peak_above_threshold_retains_both_existing_ranges() {
        let mut session = fixture((0..11).map(|i| 1000. + i as f32 * 3.).collect());
        let id = session.samples[0].id.clone();
        let before = session.samples[0].gates.clone();
        let result = prepare(&mut session, &[id]).unwrap();
        assert_eq!(session.samples[0].gates, before);
        assert!(
            result[0]["reasons"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r.as_str().unwrap().contains("no_accepted_peaks")),
            "{result}"
        );
    }
}
