//! Explicit Synchronize Plot Scale edits. Resolve the edited axes once, before
//! changing any other population. This is distinct from legacy plot defaults,
//! which broadcast both parameter axes when reuse is enabled.
use super::{
    gate_masks, reexpress_gates, resolved_bounds, Dataset, EllipseAxisOrder, Gate, PlotState,
};
use crate::{
    axis_minima::{self, EditOrder},
    axis_ranges::AxisRanges,
    numerics::Transform,
    plot_logicle::{self, Axis, LogicleEdit},
};

/// Limit cache updates to the actual setting edits. A dormant Logicle setting
/// on the other axis must not be materialized by an unrelated scale change.
pub(super) fn setting_edits(
    old: &PlotState,
    new: &PlotState,
    edit: Option<&LogicleEdit>,
) -> [bool; 2] {
    let axis = edit.map(|e| match e {
        LogicleEdit::Restore { axis }
        | LogicleEdit::Automatic { axis }
        | LogicleEdit::BelowZero { axis, .. } => *axis,
    });
    [
        matches!(axis, Some(Axis::X))
            || old.settings.x != new.settings.x
            || old.settings.x_transform != new.settings.x_transform,
        matches!(axis, Some(Axis::Y))
            || old.settings.y != new.settings.y
            || old.settings.y_transform != new.settings.y_transform,
    ]
}

pub(super) fn changed(old: &PlotState, new: &PlotState) -> [bool; 2] {
    let [x, y] = setting_edits(old, new, None);
    let logicle_changed = |channel, transform: &Transform| {
        matches!(transform, Transform::Logicle { .. })
            && old.logicle_settings.get(&channel) != new.logicle_settings.get(&channel)
    };
    [
        x || old.axis_ranges.x != new.axis_ranges.x
            || logicle_changed(new.settings.x, &new.settings.x_transform),
        y || old.axis_ranges.y != new.axis_ranges.y
            || logicle_changed(new.settings.y, &new.settings.y_transform),
    ]
}

/// Changing a viewport alone never reprojects gates or reruns control fits.
pub(super) fn viewport(plot: &mut PlotState, ranges: AxisRanges) -> Result<(), String> {
    if plot.kind == "spectrum" {
        return Err("Not an ordinary plot".into());
    }
    ranges.validate(plot)?;
    for (range, old, cache, transform) in [
        (
            ranges.x,
            plot.axis_ranges.x,
            &mut plot.axis_minima.x,
            &plot.settings.x_transform,
        ),
        (
            ranges.y,
            plot.axis_ranges.y,
            &mut plot.axis_minima.y,
            &plot.settings.y_transform,
        ),
    ]
    .into_iter()
    .take(if plot.kind == "histogram" { 1 } else { 2 })
    {
        if range != old {
            if let Some([lo, _]) = range {
                cache.record(transform, lo);
            } else {
                cache.clear(transform);
            }
        }
    }
    plot.axis_ranges = ranges;
    Ok(())
}

/// Returns true only if a recipient's numerical transform changed. The caller
/// can retain the viewport-only transaction otherwise, even for linked plots.
pub(super) fn synchronize(
    gates: &mut [Gate],
    plots: &mut [PlotState],
    old: &PlotState,
    source: &PlotState,
    data: &Dataset,
    range_first: bool,
) -> Result<bool, String> {
    let mut updated = changed(old, source);
    updated[0] &= old.settings.x == source.settings.x;
    updated[1] &= old.settings.y == source.settings.y && source.kind != "histogram";
    let axes = [
        (
            source.settings.x,
            &source.settings.x_transform,
            source.axis_ranges.x,
        ),
        (
            source.settings.y,
            &source.settings.y_transform,
            source.axis_ranges.y,
        ),
    ];
    let mut bounds = None;
    let mut scales = Vec::with_capacity(2);
    for (i, (channel, transform, range)) in axes.into_iter().enumerate() {
        if !updated[i] {
            continue;
        }
        let name = &data
            .channels
            .get(channel)
            .ok_or("Invalid plot channel")?
            .name;
        if name.eq_ignore_ascii_case("time") && !matches!(transform, Transform::Linear) {
            continue;
        }
        let range = if let Some(range) = range {
            range
        } else {
            // Leave Auto on the source. Every recipient must show the same
            // numeric interval even if it has a different population.
            if bounds.is_none() {
                bounds = Some(resolved_bounds(
                    data,
                    source,
                    gates,
                    &gate_masks(data, gates)?,
                )?);
            }
            let b = bounds.unwrap();
            [
                transform.inverse(b[2 * i])?,
                transform.inverse(b[2 * i + 1])?,
            ]
        };
        if let Some(&(other, t, r)) = scales.first() {
            if other == channel {
                if t != transform || r != range {
                    return Err("Conflicting scales for the same parameter".into());
                }
                continue;
            }
        }
        scales.push((channel, transform, range));
    }
    let find = |channel| scales.iter().copied().find(|(c, _, _)| *c == channel);
    let mut transformed = false;
    for plot in plots
        .iter_mut()
        .filter(|p| p.id != source.id && p.kind != "spectrum")
    {
        let x = find(plot.settings.x);
        let y = if plot.kind == "histogram" {
            None
        } else {
            find(plot.settings.y)
        };
        if x.is_none() && y.is_none() {
            continue;
        }
        let edited = [x.is_some(), y.is_some()];
        let remap = [
            x.is_some_and(|(_, t, _)| *t != plot.settings.x_transform),
            y.is_some_and(|(_, t, _)| *t != plot.settings.y_transform),
        ];
        let before = remap.contains(&true).then(|| plot.clone());
        let mut ranges = plot.axis_ranges.clone();
        if before.is_some() {
            plot_logicle::remember_axes(plot, remap);
        }
        let setting_changed =
            |channel| old.logicle_settings.get(&channel) != source.logicle_settings.get(&channel);
        if let Some((channel, transform, range)) = x {
            plot.settings.x_transform = transform.clone();
            ranges.x = Some(range);
            if remap[0] || setting_changed(channel) {
                plot_logicle::copy_setting(plot, source, channel, transform);
            }
        }
        if let Some((channel, transform, range)) = y {
            plot.settings.y_transform = transform.clone();
            ranges.y = Some(range);
            if remap[1] || setting_changed(channel) {
                plot_logicle::copy_setting(plot, source, channel, transform);
            }
        }
        let Some(before) = before else {
            viewport(plot, ranges)?;
            continue;
        };
        transformed = true;
        ranges.validate(plot)?;
        plot.axis_ranges = ranges.clone();
        let (order, ellipse) = if range_first {
            (EditOrder::RangeFirst, EllipseAxisOrder::SyncRangeFirst)
        } else {
            (
                EditOrder::SyncTransformFirst,
                EllipseAxisOrder::SyncTransformFirst,
            )
        };
        let intermediate = axis_minima::prepare_axes(&before, plot, data, gates, order, edited)?;
        // The intermediate frame respects recipient minimum memory. The final
        // range follows the source exactly, including sub-unit pointer zooms.
        viewport(plot, ranges)?;
        reexpress_gates(gates, &before, plot, data, ellipse, intermediate.as_ref())?;
    }
    Ok(transformed)
}
