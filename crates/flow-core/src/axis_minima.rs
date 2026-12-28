//! Axis-owned lower-limit memory. Channel settings and view maxima have distinct
//! lifetimes. None represents the source's uninitialized NaN cache sentinel.
use crate::numerics::Transform;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MinimumCache {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linear: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log10: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logicle: Option<f64>,
    /// Independent extension: NovoExpress has no Asinh axis type.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asinh: Option<f64>,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AxisMinima {
    #[serde(default, skip_serializing_if = "MinimumCache::is_empty")]
    pub x: MinimumCache,
    #[serde(default, skip_serializing_if = "MinimumCache::is_empty")]
    pub y: MinimumCache,
}
impl AxisMinima {
    pub fn is_empty(&self) -> bool {
        self.x.is_empty() && self.y.is_empty()
    }
    pub fn validate(&self) -> Result<(), String> {
        for c in [&self.x, &self.y] {
            if [c.linear, c.log10, c.logicle, c.asinh]
                .into_iter()
                .flatten()
                .any(|v| !v.is_finite())
            {
                return Err("Axis minimum memory must contain finite values".into());
            }
        }
        Ok(())
    }
}
impl MinimumCache {
    pub fn is_empty(&self) -> bool {
        self.linear.is_none()
            && self.log10.is_none()
            && self.logicle.is_none()
            && self.asinh.is_none()
    }
    fn slot(&mut self, t: &Transform) -> &mut Option<f64> {
        match t {
            Transform::Linear => &mut self.linear,
            Transform::Log10 => &mut self.log10,
            Transform::Logicle { .. } => &mut self.logicle,
            Transform::Asinh { .. } => &mut self.asinh,
        }
    }
    pub(crate) fn record(&mut self, t: &Transform, minimum: f64) {
        *self.slot(t) = Some(minimum);
    }
    pub(crate) fn clear(&mut self, t: &Transform) {
        *self.slot(t) = None;
    }
    /// PlotAxis.Transform setter: one maximum, separate remembered minima.
    pub(crate) fn switch(
        &mut self,
        t: &Transform,
        mut range: [f64; 2],
        floor: f64,
    ) -> Result<[f64; 2], String> {
        let slot = self.slot(t);
        let invalid = slot.is_none_or(|lo| lo > range[1] - 1.)
            || (matches!(t, Transform::Log10)
                && (slot.is_none_or(|lo| lo <= 0.) || range[1] <= 0.));
        if invalid {
            if matches!(t, Transform::Log10) && range[0] <= 0. {
                range[0] = floor;
            }
            *slot = Some(range[0]);
            if matches!(t, Transform::Log10) && range[1] < range[0] + 1. {
                range[1] = range[0] + 1.;
            }
        } else {
            range[0] = slot.unwrap();
        }
        if matches!(t, Transform::Logicle { .. }) && range[1] <= 0. {
            range[1] = 1.;
        }
        if range.iter().all(|v| v.is_finite())
            && range[0] < range[1]
            && (range[1] - range[0]).is_finite()
        {
            Ok(range)
        } else {
            Err("Remembered axis minimum cannot form a finite increasing range".into())
        }
    }
}

pub(crate) fn different_kind(a: &Transform, b: &Transform) -> bool {
    std::mem::discriminant(a) != std::mem::discriminant(b)
}
pub(crate) fn supported_transition(a: &Transform, b: &Transform) -> bool {
    different_kind(a, b)
        && (matches!(a, Transform::Log10 | Transform::Logicle { .. })
            || matches!(b, Transform::Log10 | Transform::Logicle { .. }))
}

/// Source Parameter.LowRange2Log, at the currently supported post-gain of one.
/// PnE2 is a low range only when PnE1 is nonzero; acquisition Range is unrelated.
pub(crate) fn log_low_range(data: &crate::model::Dataset, channel: usize) -> f64 {
    let key = format!("$P{}E", channel + 1);
    let low = data
        .metadata
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(&key))
        .and_then(|(_, v)| {
            let mut parts = v.split(',').map(str::trim);
            let exponent = parts.next()?.parse::<f64>().ok()?;
            let mut low = parts.next()?.parse::<f64>().ok()?;
            if exponent.abs() > 1e-7 && low.abs() < 1e-7 {
                low = 1.;
            }
            (parts.next().is_none()
                && exponent.is_finite()
                && exponent != 0.
                && low.is_finite()
                && low >= 0.001)
                .then_some(low)
        });
    low.unwrap_or(10.)
}
pub(crate) fn log_floor(data: &crate::model::Dataset, channel: usize) -> f64 {
    log_low_range(data, channel).min(10.)
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum EditOrder {
    Menu,
    RangeFirst,
    /// A below-zero/automatic setting dialog retains the current raw viewport.
    Settings,
    SyncTransformFirst,
}

/// Preserve caller order and return the transient viewport used for nonlinear
/// ellipse mapping. The final copied/automatic range can differ from that frame.
pub(crate) fn prepare(
    old: &crate::plots::PlotState,
    new: &mut crate::plots::PlotState,
    data: &crate::model::Dataset,
    gates: &[crate::session::Gate],
    order: EditOrder,
) -> Result<Option<crate::plots::PlotState>, String> {
    prepare_axes(old, new, data, gates, order, [true, true])
}

/// An explicit synchronized edit must not seed minima or freeze an automatic
/// range on a parameter the user did not touch. Both axes still participate in
/// resolving automatic scatter extents and intermediate ellipse frames.
pub(crate) fn prepare_axes(
    old: &crate::plots::PlotState,
    new: &mut crate::plots::PlotState,
    data: &crate::model::Dataset,
    gates: &[crate::session::Gate],
    order: EditOrder,
    edited: [bool; 2],
) -> Result<Option<crate::plots::PlotState>, String> {
    if old.kind == "spectrum" || new.kind == "spectrum" {
        new.axis_minima = Default::default();
        return Ok(None);
    }
    if order == EditOrder::Menu
        && old.settings == new.settings
        && old.axis_ranges == new.axis_ranges
        && old.logicle_settings == new.logicle_settings
    {
        return Ok(None);
    }
    // SetAxisValue repairs Log minima, rejects reversed ranges, then expands
    // changed spans below one raw unit. This also applies before memory exists.
    if matches!(order, EditOrder::RangeFirst | EditOrder::SyncTransformFirst) {
        for (axis, (channel, old_t, new_t, previous, next)) in [
            (
                new.settings.x,
                &old.settings.x_transform,
                &new.settings.x_transform,
                old.axis_ranges.x,
                &mut new.axis_ranges.x,
            ),
            (
                new.settings.y,
                &old.settings.y_transform,
                &new.settings.y_transform,
                old.axis_ranges.y,
                &mut new.axis_ranges.y,
            ),
        ]
        .into_iter()
        .enumerate()
        {
            if let Some(range) = next {
                if previous == Some(*range) {
                    continue;
                }
                if !(axis == 1 && new.kind == "histogram")
                    && matches!(new_t, Transform::Log10)
                    && (matches!(old_t, Transform::Log10) || order == EditOrder::SyncTransformFirst)
                    && range[0] <= 0.
                {
                    range[0] = log_floor(data, channel).min(1.);
                }
                if !range.iter().all(|v| v.is_finite()) || range[0] >= range[1] {
                    return Err("Axis range must be finite and increasing".into());
                }
                if range[1] - range[0] < 1. {
                    range[1] = range[0] + 1.;
                }
            }
        }
    }
    if old.settings.x != new.settings.x {
        new.axis_minima.x = Default::default();
    }
    if old.settings.y != new.settings.y || !crate::plots::same_y_axis_role(&old.kind, &new.kind) {
        new.axis_minima.y = Default::default();
    }
    let x_same = old.settings.x == new.settings.x;
    let y_same = old.settings.y == new.settings.y
        && crate::plots::same_y_axis_role(&old.kind, &new.kind)
        && new.kind != "histogram";
    let refreshed = |channel: usize, transform: &Transform| {
        matches!(transform, Transform::Logicle { .. })
            && old
                .logicle_settings
                .get(&channel)
                .is_some_and(|s| s.expired)
            && new
                .logicle_settings
                .get(&channel)
                .is_some_and(|s| !s.expired)
    };
    let change_x = edited[0]
        && x_same
        && (old.settings.x_transform != new.settings.x_transform
            || refreshed(new.settings.x, &new.settings.x_transform));
    let change_y = edited[1]
        && y_same
        && (old.settings.y_transform != new.settings.y_transform
            || refreshed(new.settings.y, &new.settings.y_transform));
    let active = order == EditOrder::Settings
        || !new.axis_minima.is_empty()
        || (change_x && matches!(new.settings.x_transform, Transform::Logicle { .. }))
        || (change_y && matches!(new.settings.y_transform, Transform::Logicle { .. }))
        || (change_x && supported_transition(&old.settings.x_transform, &new.settings.x_transform))
        || (change_y && supported_transition(&old.settings.y_transform, &new.settings.y_transform));
    if !active {
        return Ok(None);
    }
    let masks = crate::plots::gate_masks(data, gates)?;
    let raw_bounds = |plot: &crate::plots::PlotState| -> Result<[[f64; 2]; 2], String> {
        let needed = [x_same, y_same];
        let explicit = [plot.axis_ranges.x, plot.axis_ranges.y];
        let mut result = [
            explicit[0].unwrap_or([0., 1.]),
            explicit[1].unwrap_or([0., 1.]),
        ];
        if (0..2).all(|i| !needed[i] || explicit[i].is_some()) {
            return Ok(result);
        }
        let mut probe = plot.clone();
        // Explicit limits are returned verbatim for the source setter to repair;
        // only unresolved automatic axes need a rendered extent at this stage.
        probe.axis_ranges = Default::default();
        // A replaced/unavailable channel must not prevent restoring the other
        // axis. Resolve a single retained axis independently when necessary.
        if !y_same {
            probe.kind = "histogram".into();
        } else if !x_same {
            probe.kind = "histogram".into();
            probe.settings.x = plot.settings.y;
            probe.settings.x_transform = plot.settings.y_transform.clone();
        }
        let b = crate::plots::resolved_bounds(data, &probe, gates, &masks)?;
        for (axis, transform) in [
            (0, &plot.settings.x_transform),
            (1, &plot.settings.y_transform),
        ] {
            if needed[axis] && explicit[axis].is_none() {
                let offset = if axis == 1 && x_same { 2 } else { 0 };
                result[axis] = [
                    transform.inverse(b[offset])?,
                    transform.inverse(b[offset + 1])?,
                ];
            }
        }
        Ok(result)
    };
    let old_raw = raw_bounds(old)?;
    let range_first = matches!(order, EditOrder::RangeFirst | EditOrder::Settings);
    let mut requested = if matches!(order, EditOrder::Menu | EditOrder::Settings) {
        old_raw
    } else {
        raw_bounds(new)?
    };
    let mut intermediate = if range_first {
        old.clone()
    } else {
        new.clone()
    };
    let before_cache = new.axis_minima.clone();
    for (axis, same, old_t, new_t, channel) in [
        (
            0,
            x_same,
            &old.settings.x_transform,
            &new.settings.x_transform,
            new.settings.x,
        ),
        (
            1,
            y_same,
            &old.settings.y_transform,
            &new.settings.y_transform,
            new.settings.y,
        ),
    ] {
        if !same || !edited[axis] {
            continue;
        }
        let cache = if axis == 0 {
            &mut new.axis_minima.x
        } else {
            &mut new.axis_minima.y
        };
        let final_range = if axis == 0 {
            &mut new.axis_ranges.x
        } else {
            &mut new.axis_ranges.y
        };
        let transient = if axis == 0 {
            &mut intermediate.axis_ranges.x
        } else {
            &mut intermediate.axis_ranges.y
        };
        let floor = log_floor(data, channel);
        if range_first {
            if order == EditOrder::Settings {
                *final_range = Some(requested[axis]);
            }
            if matches!(old_t, Transform::Log10)
                && matches!(new_t, Transform::Log10)
                && requested[axis][0] <= 0.
            {
                requested[axis][0] = floor.min(1.);
                *final_range = Some(requested[axis]);
            }
            // Reset destination slot before writing the current type's minimum.
            cache.clear(new_t);
            cache.record(old_t, requested[axis][0]);
            let mut effective = requested[axis];
            // Getter fallback while a Linear target's negative range is temporarily
            // stored in a Log axis. The raw cache still retains the written value.
            if matches!(old_t, Transform::Log10) {
                if effective[0] <= 0. {
                    effective[0] = floor;
                }
                if effective[1] <= 0. {
                    effective[1] = 10_f64.max(log_low_range(data, channel));
                }
            }
            *transient = Some(effective);
            if change_x || change_y {
                let value = cache.switch(new_t, requested[axis], floor)?;
                if final_range.is_some() || value != requested[axis] {
                    *final_range = Some(value);
                }
            }
        } else {
            cache.record(old_t, old_raw[axis][0]);
            let value = if change_x || change_y {
                cache.switch(new_t, old_raw[axis], floor)?
            } else {
                old_raw[axis]
            };
            *transient = Some(value);
            if order == EditOrder::SyncTransformFirst {
                cache.record(new_t, requested[axis][0]);
            } else if change_x || change_y {
                // A concrete scale selection retains the old maximum. A later
                // explicit automatic range action can resume data-driven limits.
                if different_kind(old_t, new_t) || value != old_raw[axis] {
                    *final_range = Some(value);
                }
                let previous = if axis == 0 {
                    &before_cache.x
                } else {
                    &before_cache.y
                };
                if matches!(new_t, Transform::Logicle { .. })
                    && (previous.logicle.is_none()
                        || old
                            .logicle_settings
                            .get(&channel)
                            .is_some_and(|s| s.expired))
                    && (different_kind(old_t, new_t)
                        || old
                            .logicle_settings
                            .get(&channel)
                            .is_some_and(|s| s.expired))
                {
                    let parent = new
                        .population_gate_id
                        .as_ref()
                        .map(|id| {
                            let i = gates
                                .iter()
                                .position(|g| &g.id == id)
                                .ok_or("Population gate does not exist")?;
                            masks[i].as_slice()
                        })
                        .transpose()?;
                    data.require_channels(&[channel])?;
                    let values: Vec<_> = data.columns[channel]
                        .iter()
                        .enumerate()
                        .filter(|(i, v)| v.is_finite() && parent.is_none_or(|m| m[*i]))
                        .map(|(_, v)| *v)
                        .collect();
                    let minimum = crate::auto_gate_histogram::source_negative_axis_min(&values);
                    let minimum = if minimum.abs() < 1e-7 {
                        if old
                            .logicle_settings
                            .get(&channel)
                            .is_some_and(|s| s.expired)
                        {
                            crate::source_autoscale::fluorescence_range(
                                &values,
                                data.channels[channel].range,
                                true,
                            )?[0]
                        } else {
                            old_raw[axis][0]
                        }
                    } else {
                        minimum
                    };
                    if (value[0] - minimum).abs() > 0.5 && minimum < value[1] {
                        *final_range = Some([minimum, value[1]]);
                        cache.record(new_t, minimum);
                    }
                }
            }
        }
    }
    new.axis_minima.validate()?;
    Ok((change_x || change_y).then_some(intermediate))
}
