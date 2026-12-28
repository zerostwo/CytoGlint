//! New plots and Histogram return pull references without pushing peer axes.
//! The lookup follows retained source evidence; imported-data defaults use the
//! existing independent kernels (fixed automatic Logicle, post-gain one).
use crate::{
    bivariate_view::AxisView,
    model::Dataset,
    numerics::Transform,
    plot_logicle::{LogicleSetting, SourceSetting},
    plots::{gate_masks, resolved_bounds, PlotState},
    session::Gate,
};

fn fluorescence(name: &str) -> bool {
    let n = name.to_ascii_uppercase();
    ![
        "FSC",
        "SSC",
        "BSSC",
        "VSSC",
        "TIME",
        "LIGHTLOSS",
        "PRESSURE",
        "WEIGHT",
        "EVENT#",
    ]
    .iter()
    .any(|prefix| n.starts_with(prefix))
        && !["FS", "SS", "WIDTH"].contains(&n.as_str())
        && !n.ends_with("-W")
        && !n.ends_with("-WIDTH")
        && !n.contains("LIN")
}

/// Reverse collection order; same-population Y wins within a matching plot,
/// whereas the first cross-population fallback is its X. Hidden plots count.
fn reference<'a>(
    plots: &'a [PlotState],
    target: &PlotState,
    channel: usize,
    data: &Dataset,
    cross_population: bool,
) -> Option<(&'a PlotState, bool)> {
    if data.channels[channel]
        .name
        .to_ascii_uppercase()
        .starts_with("TIME")
    {
        return None;
    }
    let mut fallback = None;
    for plot in plots
        .iter()
        .rev()
        .filter(|p| p.id != target.id && p.kind != "spectrum")
    {
        let mut same = None;
        for (is_x, index) in [(true, plot.settings.x), (false, plot.settings.y)] {
            if (!is_x && plot.kind == "histogram") || index != channel {
                continue;
            }
            if plot.population_gate_id == target.population_gate_id {
                same = Some((plot, is_x));
            } else if fallback.is_none() {
                fallback = Some((plot, is_x));
            }
        }
        if same.is_some() {
            return same;
        }
    }
    fallback.filter(|_| cross_population)
}

/// Borrow the donor's actual viewport, including its renderer's padding and
/// paired-axis validity. An unavailable automatic donor fails without reranking.
fn raw_range(
    plot: &PlotState,
    is_x: bool,
    data: &Dataset,
    gates: &[Gate],
) -> Result<[f64; 2], String> {
    let explicit = if is_x {
        plot.axis_ranges.x
    } else {
        plot.axis_ranges.y
    };
    if let Some(range) = explicit {
        return Ok(range);
    }
    let bounds = resolved_bounds(data, plot, gates, &gate_masks(data, gates)?)
        .map_err(|e| format!("Cannot initialize plot from reference axis: {e}"))?;
    let (offset, transform) = if is_x {
        (0, &plot.settings.x_transform)
    } else {
        (2, &plot.settings.y_transform)
    };
    Ok([
        transform.inverse(bounds[offset])?,
        transform.inverse(bounds[offset + 1])?,
    ])
}

fn values(
    data: &Dataset,
    plot: &PlotState,
    gates: &[Gate],
    channel: usize,
) -> Result<Vec<f32>, String> {
    data.require_channels(&[channel])?;
    let masks = gate_masks(data, gates)?;
    let mask = plot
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
    Ok(data.columns[channel]
        .iter()
        .enumerate()
        .filter(|(i, v)| v.is_finite() && mask.is_none_or(|m| m[*i]))
        .map(|(_, v)| *v)
        .collect())
}

fn default_axis(
    data: &Dataset,
    plot: &PlotState,
    gates: &[Gate],
    channel: usize,
) -> Result<AxisView, String> {
    let channel_info = &data.channels[channel];
    let values = values(data, plot, gates, channel)?;
    let fl = fluorescence(&channel_info.name);
    if let Some(saved) = plot.logicle_settings.get(&channel).filter(|_| fl) {
        // The source's remainCurrent path retains below-zero settings even when
        // re-entering this parameter. Range fitting is independent of shape.
        let mut range = crate::source_autoscale::parameter_range(
            &values,
            channel_info.range,
            true,
            crate::source_autoscale::ParameterKind::Fluorescence,
        )
        .unwrap_or([0., channel_info.range]);
        range[0] = if values.is_empty() {
            10.
        } else {
            crate::auto_gate_histogram::source_negative_axis_min(&values)
        };
        range[1] = range[1].max(range[0] + 1.);
        let axis = AxisView {
            transform: saved.transform.clone(),
            range: Some(range),
            logicle_setting: Some(saved.clone()),
        };
        axis.validate()?;
        return Ok(axis);
    }
    if !values.is_empty() {
        return crate::bivariate_view::default_axis(
            &channel_info.name,
            fl,
            channel_info.range,
            &values,
        );
    }
    // There is no fitted extent for an empty/nonfinite population. Use explicit
    // parameter defaults, preserving the acquisition range and unknown provenance.
    let (transform, logicle_setting, range) = if fl {
        let transform =
            crate::auto_gate_histogram::source_logicle_from_below(channel_info.range, 0.)?;
        let setting = LogicleSetting {
            transform: transform.clone(),
            expired: false,
            source: Some(SourceSetting {
                range: channel_info.range,
                below_zero: 0.,
                automatic_population: None,
            }),
        };
        (transform, Some(setting), [10., channel_info.range.max(11.)])
    } else {
        (Transform::Linear, None, [0., channel_info.range.max(1.)])
    };
    Ok(AxisView {
        transform,
        logicle_setting,
        range: Some(range),
    })
}

pub(crate) fn restore(
    target: &mut PlotState,
    old: &PlotState,
    peers: &[PlotState],
    data: &Dataset,
    gates: &[Gate],
    cross_population: bool,
) -> Result<(), String> {
    let (x, y) = (target.settings.x, target.settings.y);
    if x >= data.channels.len() || y >= data.channels.len() {
        return Err("Histogram return parameter is missing".into());
    }
    let rx = reference(peers, target, x, data, cross_population);
    let ry = reference(peers, target, y, data, cross_population);
    // Source SetAxisDefaultTransform is not intersected with the requested Y.
    if rx.is_none()
        && fluorescence(&data.channels[x].name)
        && !matches!(target.settings.x_transform, Transform::Logicle { .. })
    {
        let old_range = raw_range(old, true, data, gates)?;
        let axis = default_axis(data, target, gates, x)?;
        let finite = values(data, target, gates, x)?;
        let width = |t: &Transform| match t {
            Transform::Logicle { w, .. } => *w,
            _ => 0.,
        };
        let old_width = target
            .logicle_settings
            .get(&x)
            .map_or(0., |s| width(&s.transform));
        target.axis_minima.x.clear(&target.settings.x_transform);
        let switched = target.axis_minima.x.switch(
            &axis.transform,
            old_range,
            crate::axis_minima::log_floor(data, x),
        )?;
        let min = crate::auto_gate_histogram::source_negative_axis_min(&finite);
        let suppress_zero_width =
            old_width < 1e-7 && width(&axis.transform) < 1e-7 && switched[0] >= 0.;
        let min = if !suppress_zero_width && (min - switched[0]).abs() > 0.5 && min < switched[1] {
            min
        } else {
            switched[0]
        };
        target.settings.x_transform = axis.transform;
        if let Some(setting) = axis.logicle_setting {
            target.logicle_settings.insert(x, setting);
        }
        target.axis_ranges.x = Some([min, switched[1].max(min + 1.).max(1.)]);
        target
            .axis_minima
            .x
            .record(&target.settings.x_transform, min);
    }
    target.axis_minima.y = Default::default();
    if let Some((donor, is_x)) = ry {
        let range_x = match target.axis_ranges.x {
            Some(range) => range,
            None => raw_range(old, true, data, gates)?,
        };
        let transform = if is_x {
            donor.settings.x_transform.clone()
        } else {
            donor.settings.y_transform.clone()
        };
        let mut range = raw_range(donor, is_x, data, gates)?;
        // Source setters expand sub-unit spans and protect the Log domain.
        if matches!(transform, Transform::Log10) && range[0] <= 0. {
            range[0] = crate::axis_minima::log_floor(data, y).min(1.);
        }
        range[1] = range[1].max(range[0] + 1.);
        // The common source installer copies both settings on the referY branch.
        // A reference X does not replace X's transform kind or raw viewport.
        if let Some((donor, _)) = rx {
            if let Some(setting) = donor.logicle_settings.get(&x) {
                target.logicle_settings.insert(x, setting.clone());
                if matches!(target.settings.x_transform, Transform::Logicle { .. }) {
                    target.settings.x_transform = setting.transform.clone();
                }
            }
        }
        target.settings.y_transform = transform.clone();
        target.axis_ranges.y = Some(range);
        if let Some(setting) = donor.logicle_settings.get(&y) {
            target.logicle_settings.insert(y, setting.clone());
        }
        crate::plot_logicle::copy_setting(target, donor, y, &transform);
        target.axis_ranges.x = Some(range_x);
        target.axis_minima.x.clear(&target.settings.x_transform);
        target
            .axis_minima
            .x
            .record(&target.settings.x_transform, range_x[0]);
    } else {
        default_axis(data, target, gates, y)?.apply_y(target);
    }
    if let Some(range) = target.axis_ranges.y {
        target
            .axis_minima
            .y
            .record(&target.settings.y_transform, range[0]);
    }
    target.axis_ranges.validate(target)?;
    crate::plot_logicle::validate(target, data)
}

/// Initialize an unregistered ordinary plot. The caller supplies channel and
/// population intent; source-derived reference lookup precedes imported defaults.
pub(crate) fn initialize(
    target: &mut PlotState,
    peers: &[PlotState],
    data: &Dataset,
    gates: &[Gate],
    cross_population: bool,
) -> Result<(), String> {
    if !["scatter", "density", "contour", "histogram"].contains(&target.kind.as_str()) {
        return Err("Reference initialization requires an ordinary plot".into());
    }
    let (x, y) = (target.settings.x, target.settings.y);
    if x >= data.channels.len() || y >= data.channels.len() {
        return Err("New plot parameter is missing".into());
    }
    // Resolve both identities before installing either endpoint. Histogram's
    // stored dormant Y is not the source Count parameter and must not be searched.
    let refs = [
        reference(peers, target, x, data, cross_population),
        (target.kind != "histogram")
            .then(|| reference(peers, target, y, data, cross_population))
            .flatten(),
    ];
    for (axis, channel) in [x, y].into_iter().enumerate() {
        if axis == 1 && target.kind == "histogram" {
            break;
        }
        let view = if let Some((donor, is_x)) = refs[axis] {
            let transform = if is_x {
                donor.settings.x_transform.clone()
            } else {
                donor.settings.y_transform.clone()
            };
            let mut range = raw_range(donor, is_x, data, gates)?;
            if matches!(transform, Transform::Log10) && range[0] <= 0. {
                range[0] = crate::axis_minima::log_floor(data, channel).min(1.);
            }
            range[1] = range[1].max(range[0] + 1.);
            if let Some(setting) = donor.logicle_settings.get(&channel) {
                target.logicle_settings.insert(channel, setting.clone());
            }
            crate::plot_logicle::copy_setting(target, donor, channel, &transform);
            AxisView {
                logicle_setting: target
                    .logicle_settings
                    .get(&channel)
                    .filter(|s| s.transform == transform)
                    .cloned(),
                transform,
                range: Some(range),
            }
        } else {
            default_axis(data, target, gates, channel)?
        };
        view.validate()?;
        if axis == 0 {
            view.apply_x(target);
            target.axis_minima.x.record(
                &view.transform,
                view.range.ok_or("New plot X range is missing")?[0],
            );
        } else {
            view.apply_y(target);
            target.axis_minima.y.record(
                &view.transform,
                view.range.ok_or("New plot Y range is missing")?[0],
            );
        }
    }
    target.axis_ranges.validate(target)?;
    crate::plot_logicle::validate(target, data)
}
