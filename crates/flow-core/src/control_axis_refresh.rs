//! Control-only Logicle invalidation following accepted compensation changes.
//! Ordinary recipients keep their display settings. See CONTROL-LOGICLE-REFRESH.md.
use crate::{
    compensation_session::CompensationSnapshot,
    model::Dataset,
    numerics::Transform,
    plot_logicle::{LogicleSetting, SourceSetting},
    plots::{self, EllipseAxisOrder, PlotState},
    session::{Gate, Sample},
};
use std::collections::{BTreeMap, HashSet};

// Original channel indices are stable within a sample. Residual rows use the
// already-remapped accepted output layout. Display names may be duplicated and
// must not merge scientific parameter identities during invalidation.
type CoefficientRows = BTreeMap<usize, BTreeMap<usize, f64>>;

fn inverse_rows(matrix: &[Vec<f64>], names: &[usize]) -> Result<CoefficientRows, String> {
    let n = names.len();
    if matrix.len() != n || matrix.iter().any(|r| r.len() != n) {
        return Err("Control refresh requires a square compensation matrix".into());
    }
    let inverse = nalgebra::DMatrix::from_fn(n, n, |r, c| matrix[r][c])
        .try_inverse()
        .ok_or("Control refresh compensation matrix is singular")?;
    Ok(names
        .iter()
        .enumerate()
        .map(|(r, name)| {
            (
                *name,
                names
                    .iter()
                    .enumerate()
                    .filter_map(|(c, input)| {
                        let value = inverse[(r, c)];
                        (value.abs() > 1e-10).then_some((*input, value))
                    })
                    .collect(),
            )
        })
        .collect())
}

fn changed_rows(old: &CoefficientRows, new: &CoefficientRows) -> HashSet<usize> {
    old.keys()
        .chain(new.keys())
        .filter(|name| match (old.get(*name), new.get(*name)) {
            (Some(a), Some(b)) => {
                a.len() != b.len()
                    || a.iter().any(|(input, value)| {
                        b.get(input)
                            .is_none_or(|next| (next - value).abs() > 1e-10 * next.abs().max(1.))
                    })
            }
            _ => true,
        })
        .copied()
        .collect()
}

fn affected_outputs(
    sample: &Sample,
    change: &CompensationSnapshot,
    data: &Dataset,
) -> Result<HashSet<usize>, String> {
    let before = sample.compensation_state.as_ref();
    let after = change.model.as_ref();
    if after.is_some_and(|m| m.method == "compensation")
        && before.is_none_or(|m| m.method == "compensation")
    {
        let rows = |model: Option<&crate::compensation::CompensationState>| {
            let mut rows: CoefficientRows = sample
                .original
                .channels
                .iter()
                .enumerate()
                .map(|(i, _)| (i, BTreeMap::from([(i, 1.)])))
                .collect();
            if let Some(m) = model {
                let names = &m.channels;
                rows.extend(inverse_rows(&m.matrix, names)?);
            }
            Ok::<_, String>(rows)
        };
        return Ok(changed_rows(&rows(before)?, &rows(after)?));
    }
    if let (Some(a), Some(b)) = (before, after) {
        if a.method != "compensation" && a.reference_matches(b) {
            let names = b.output_indices(sample.original.channels.len());
            let identity: Vec<Vec<_>> = (0..names.len())
                .map(|r| {
                    (0..names.len())
                        .map(|c| if r == c { 1. } else { 0. })
                        .collect()
                })
                .collect();
            return Ok(changed_rows(
                &inverse_rows(a.residual_matrix.as_ref().unwrap_or(&identity), &names)?,
                &inverse_rows(b.residual_matrix.as_ref().unwrap_or(&identity), &names)?,
            ));
        }
    }
    let mut affected = HashSet::new();
    for model in [before, after].into_iter().flatten() {
        for i in model.output_indices(sample.original.channels.len()) {
            if i < data.channels.len() {
                affected.insert(i);
            }
        }
    }
    Ok(affected)
}

pub(crate) fn plot_order(plots: &[PlotState], gates: &[Gate]) -> Result<Vec<usize>, String> {
    let mut dependencies = vec![HashSet::new(); plots.len()];
    for (i, plot) in plots.iter().enumerate() {
        let mut pending: Vec<_> = plot.population_gate_id.as_deref().into_iter().collect();
        let mut seen = HashSet::new();
        while let Some(id) = pending.pop() {
            if !seen.insert(id) {
                continue;
            }
            let gate = gates
                .iter()
                .find(|g| g.id == id)
                .ok_or("Population gate does not exist")?;
            if let Some(owner) = gate.owner_plot_id() {
                if let Some(index) = plots.iter().position(|p| p.id == owner) {
                    dependencies[i].insert(index);
                }
            }
            pending.extend(gate.parent_id.as_deref());
            if let Some(logic) = gate.logic() {
                pending.extend(logic.operands());
            }
        }
    }
    let mut completed = HashSet::new();
    let mut order = Vec::new();
    while order.len() < plots.len() {
        let next = (0..plots.len())
            .find(|i| !completed.contains(i) && dependencies[*i].is_subset(&completed))
            .ok_or("Control plot population dependency cycle")?;
        completed.insert(next);
        order.push(next);
    }
    Ok(order)
}

/// Freeze the old rendered viewport before looking at the newly compensated
/// values. Otherwise an automatic old extent would reinterpret ellipse pixels
/// using the new data, before the source's transform/range operation even runs.
pub(crate) fn freeze_viewport(
    sample: &Sample,
    old: &mut PlotState,
    data: &Dataset,
    gates: &[Gate],
) -> Result<(), String> {
    freeze_viewport_from(sample, old, data, gates, None)
}

fn freeze_viewport_from(
    sample: &Sample,
    old: &mut PlotState,
    data: &Dataset,
    gates: &[Gate],
    previous: Option<(&[PlotState], &[Gate])>,
) -> Result<(), String> {
    if old.axis_ranges.x.is_some() && old.axis_ranges.y.is_some() {
        return Ok(());
    }
    let (previous_plots, previous_gates) = previous.unwrap_or((&sample.plots, &sample.gates));
    let previous = previous_plots.iter().find(|p| p.id == old.id);
    let previous_bounds = previous
        .map(|p| {
            plots::resolved_bounds(
                sample.data(),
                p,
                previous_gates,
                &plots::gate_masks(sample.data(), previous_gates)?,
            )
        })
        .transpose();
    let bounds = match previous_bounds {
        Ok(Some(bounds)) => bounds,
        // A newly available spectral output has no previous rendered viewport.
        // Use its accepted values with the old numerical axes for initialization.
        _ => plots::resolved_bounds(data, old, gates, &plots::gate_masks(data, gates)?)?,
    };
    if old.axis_ranges.x.is_none() {
        old.axis_ranges.x = Some([
            old.settings.x_transform.inverse(bounds[0])?,
            old.settings.x_transform.inverse(bounds[1])?,
        ]);
    }
    if old.axis_ranges.y.is_none() {
        old.axis_ranges.y = Some(if old.kind == "histogram" {
            [bounds[2], bounds[3]]
        } else {
            [
                old.settings.y_transform.inverse(bounds[2])?,
                old.settings.y_transform.inverse(bounds[3])?,
            ]
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inverse_comparison_preserves_sparse_threshold_and_new_value_tolerance() {
        let names = vec![0, 1];
        let rows = |v| inverse_rows(&[vec![1., 0.], vec![v, 1.]], &names).unwrap();
        assert!(changed_rows(&rows(0.), &rows(0.5e-10)).is_empty());
        assert_eq!(
            changed_rows(&rows(0.99e-10), &rows(1.01e-10)),
            HashSet::from([1])
        );
        assert!(changed_rows(&rows(2.), &rows(2. + 1e-10)).is_empty());
        assert_eq!(
            changed_rows(&rows(2.), &rows(2. + 3e-10)),
            HashSet::from([1])
        );
    }
}

/// Runs on staged, remapped metadata and the new accepted data, before commit.
/// Unavailable/empty populations retain the invalidation until they can be fit.
pub(crate) fn compensation_changed(
    sample: &Sample,
    change: &CompensationSnapshot,
    data: &Dataset,
    plots: &mut [PlotState],
    gates: &mut [Gate],
) -> Result<(), String> {
    let traditional = change.control
        && change
            .model
            .as_ref()
            .is_some_and(|m| m.method == "compensation");
    // A generated control group is explicit role evidence; spectral membership
    // alone includes ordinary automatic/manual recipients and is insufficient.
    let spectral = !sample.control_gate_groups.is_empty()
        && change
            .model
            .as_ref()
            .is_some_and(|m| m.method != "compensation");
    if !(traditional || spectral) {
        return Ok(());
    }
    let affected = affected_outputs(sample, change, data)?;
    if affected.is_empty() {
        return Ok(());
    }
    let requests = (0..plots.len())
        .map(|index| {
            (
                index,
                RefreshRequest {
                    channels: affected.clone(),
                    immediate: traditional,
                    positive_min: spectral || change.auto.is_some(),
                    all_axes: traditional,
                },
            )
        })
        .collect();
    refresh_axes(sample, data, plots, gates, &requests, None)
}

pub(crate) struct RefreshRequest {
    pub channels: HashSet<usize>,
    pub immediate: bool,
    pub positive_min: bool,
    pub all_axes: bool,
}

pub(crate) fn refresh_axes(
    sample: &Sample,
    data: &Dataset,
    plots: &mut [PlotState],
    gates: &mut [Gate],
    requests: &BTreeMap<usize, RefreshRequest>,
    previous: Option<(&[PlotState], &[Gate])>,
) -> Result<(), String> {
    for (&index, request) in requests {
        let plot = &mut plots[index];
        if plot.kind == "spectrum" {
            continue;
        }
        crate::plot_logicle::remember_current(plot);
        for (&channel, setting) in &mut plot.logicle_settings {
            if request.channels.contains(&channel) {
                setting.expired = true;
            }
        }
    }
    for index in plot_order(plots, gates)? {
        let Some(request) = requests.get(&index) else {
            continue;
        };
        let affected = &request.channels;
        let mut old = plots[index].clone();
        if old.kind == "spectrum" {
            continue;
        }
        let axes = if old.kind == "histogram" {
            vec![old.settings.x]
        } else {
            vec![old.settings.x, old.settings.y]
        };
        if !axes.iter().any(|i| affected.contains(i)) {
            continue;
        }
        let masks = plots::gate_masks(data, gates)?;
        let parent = old
            .population_gate_id
            .as_ref()
            .map(|id| {
                let i = gates
                    .iter()
                    .position(|g| &g.id == id)
                    .ok_or("Population gate does not exist")?;
                masks[i].as_slice()
            })
            .transpose();
        let Ok(parent) = parent else {
            continue;
        };
        if !axes.iter().enumerate().any(|(axis, _)| {
            matches!(
                if axis == 0 {
                    &old.settings.x_transform
                } else {
                    &old.settings.y_transform
                },
                Transform::Logicle { .. }
            )
        }) {
            continue;
        }
        // An unavailable viewport cannot define canonical ellipse coordinates.
        // Keep its cache invalidated until the required output becomes available.
        if freeze_viewport_from(sample, &mut old, data, gates, previous).is_err() {
            continue;
        }
        let mut new = old.clone();
        let mut intermediate = old.clone();
        let mut changed = false;
        for (axis, &channel) in axes.iter().enumerate() {
            let old_t = if axis == 0 {
                &old.settings.x_transform
            } else {
                &old.settings.y_transform
            };
            if !matches!(old_t, Transform::Logicle { .. }) {
                continue;
            }
            let cached = old.logicle_settings.get(&channel);
            let expired = affected.contains(&channel) || cached.is_none_or(|s| s.expired);
            if !expired && !request.all_axes {
                continue;
            }
            if data.require_channels(&[channel]).is_err() {
                continue;
            }
            let values: Vec<_> = data.columns[channel]
                .iter()
                .enumerate()
                .filter(|(i, v)| v.is_finite() && parent.is_none_or(|m| m[*i]))
                .map(|(_, v)| *v)
                .collect();
            if values.is_empty() {
                continue;
            }
            changed = true;
            let t = if expired {
                let report = crate::auto_gate_histogram::source_auto_logicle(
                    &values,
                    data.channels[channel].range,
                )?;
                new.logicle_settings.insert(
                    channel,
                    LogicleSetting {
                        transform: report.transform.clone(),
                        expired: false,
                        source: Some(SourceSetting {
                            range: data.channels[channel].range,
                            below_zero: -report.below_zero_value,
                            automatic_population: None,
                        }),
                    },
                );
                report.transform
            } else {
                old_t.clone()
            };
            let explicit = if axis == 0 {
                old.axis_ranges.x
            } else {
                old.axis_ranges.y
            };
            let old_range = explicit.ok_or("Control viewport was not resolved")?;
            let negative = crate::auto_gate_histogram::source_negative_axis_min(&values);
            let use_positive_autoscale = request.positive_min;
            let minimum = if negative < 0. || !use_positive_autoscale {
                negative
            } else {
                crate::source_autoscale::fluorescence_range(
                    &values,
                    data.channels[channel].range,
                    true,
                )?[0]
            };
            let mut range = old_range;
            let zero_width = |t: &Transform| matches!(t,Transform::Logicle{w,..} if *w<1e-7);
            let retain_positive_min =
                !use_positive_autoscale && range[0] >= 0. && zero_width(old_t) && zero_width(&t);
            if !retain_positive_min && (minimum - range[0]).abs() > 0.5 && minimum < range[1] {
                range[0] = minimum;
            }
            if range[1] - range[0] < 1. {
                range[1] = range[0] + 1.;
            }
            if axis == 0 {
                new.settings.x_transform = t.clone();
                new.axis_ranges.x = Some(range);
                new.axis_minima.x.record(&t, range[0]);
                intermediate.settings.x_transform = t;
                intermediate.axis_ranges.x = Some(old_range);
            } else {
                new.settings.y_transform = t.clone();
                new.axis_ranges.y = Some(range);
                new.axis_minima.y.record(&t, range[0]);
                intermediate.settings.y_transform = t;
                intermediate.axis_ranges.y = Some(old_range);
            }
        }
        if !changed {
            continue;
        }
        new.axis_ranges.validate(&new)?;
        plots::reexpress_gates(
            gates,
            &old,
            &new,
            data,
            if request.immediate {
                EllipseAxisOrder::ControlImmediate
            } else {
                EllipseAxisOrder::ControlDeferred
            },
            Some(&intermediate),
        )?;
        plots[index] = new;
    }
    plots::synchronize_dynamic(gates, plots)?;
    plots::validate_metadata(data, gates, plots, sample.active_plot_id.as_deref())?;
    Ok(())
}
