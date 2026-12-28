//! Sample-local bivariate view memory. These are display coordinates, not gates
//! or compensation history. Parameter names retain their H/A identity.
use crate::{
    numerics::Transform,
    plot_logicle::{LogicleSetting, SourceSetting},
    plots::PlotState,
    session::{PlotSettings, Sample},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AxisView {
    pub transform: Transform,
    pub range: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logicle_setting: Option<LogicleSetting>,
}

impl AxisView {
    pub fn validate(&self) -> Result<(), String> {
        self.transform.prepare()?;
        let mut plot = PlotState::new(
            String::new(),
            String::new(),
            PlotSettings {
                x_transform: self.transform.clone(),
                ..Default::default()
            },
            0,
        );
        plot.axis_ranges.x = self.range;
        plot.axis_ranges.validate(&plot)?;
        if let Some(setting) = &self.logicle_setting {
            setting.validate()?;
            if setting.transform != self.transform {
                return Err("Bivariate Logicle setting disagrees with its axis transform".into());
            }
        }
        Ok(())
    }

    pub(crate) fn apply_x(&self, plot: &mut PlotState) {
        plot.settings.x_transform = self.transform.clone();
        plot.axis_ranges.x = self.range;
        if let Some(setting) = &self.logicle_setting {
            plot.logicle_settings
                .insert(plot.settings.x, setting.clone());
        }
    }
    pub(crate) fn apply_y(&self, plot: &mut PlotState) {
        plot.settings.y_transform = self.transform.clone();
        plot.axis_ranges.y = self.range;
        if let Some(setting) = &self.logicle_setting {
            plot.logicle_settings
                .insert(plot.settings.y, setting.clone());
        }
    }
}

pub type AxisViews = BTreeMap<String, AxisView>;

pub(crate) fn validate_axes(axes: &AxisViews) -> Result<(), String> {
    if axes.len() > 4096 {
        return Err("Bivariate view has too many parameter axes".into());
    }
    for (name, axis) in axes {
        if name.is_empty() || name.len() > 4096 {
            return Err("Bivariate parameter identity is invalid".into());
        }
        axis.validate()?;
    }
    Ok(())
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BiVariateView {
    pub gate_name: Option<String>,
    pub axes: AxisViews,
}
impl BiVariateView {
    pub fn validate(&self) -> Result<(), String> {
        if self
            .gate_name
            .as_ref()
            .is_some_and(|name| name.is_empty() || name.len() > 4096)
        {
            return Err("Bivariate population name is invalid".into());
        }
        // Dormant names survive removed/disabled outputs and renamed gates.
        // Resolution is a read operation; it never silently rewrites history.
        validate_axes(&self.axes)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct GateOverride {
    pub name: Option<String>,
}

pub(crate) fn resolve(
    sample: &Sample,
    axes: &[(usize, String, bool)],
    max_events: usize,
    gate_override: Option<&GateOverride>,
) -> Result<BiVariateView, String> {
    let mut view = sample.bivariate_view.clone().unwrap_or_default();
    view.validate()?;
    if let Some(overridden) = gate_override {
        view.gate_name = overridden.name.clone();
    }
    let masks = sample.masks()?;
    let gate = view
        .gate_name
        .as_ref()
        .and_then(|name| sample.gates.iter().position(|g| &g.name == name))
        .filter(|i| masks[*i].as_slice().is_ok());
    if gate.is_none() {
        view.gate_name = None;
    }
    if axes.is_empty() {
        return Ok(view);
    }
    let population = gate.map(|i| masks[i].as_slice()).transpose()?;
    let total = population.map_or(sample.original.events(), |m| {
        m.iter().filter(|b| **b).count()
    });
    let skip = total.saturating_sub(max_events);
    let indices: Vec<_> = (0..sample.original.events())
        .filter(|i| population.is_none_or(|m| m[*i]))
        .skip(skip)
        .collect();
    materialize_axes(sample, axes, sample.data(), Some(&indices), &mut view.axes)?;
    Ok(view)
}

/// Initialize only actual requested endpoints. The supplied map is the current
/// draft's complete memory, including dormant parameters, and wins unchanged.
/// Workspace fallback uses accepted plots; defaults use the displayed matrix's
/// bounded population, which can differ from accepted data.
pub(crate) fn materialize_axes(
    sample: &Sample,
    axes: &[(usize, String, bool)],
    displayed: &crate::model::Dataset,
    indices: Option<&[usize]>,
    views: &mut AxisViews,
) -> Result<(), String> {
    validate_axes(views)?;
    if axes.iter().all(|(_, name, _)| views.contains_key(name)) {
        return Ok(());
    }
    let masks = sample.masks()?;
    let mut workspace_bounds = BTreeMap::new();
    for (index, name, fluorescence) in axes {
        if views.contains_key(name) {
            continue;
        }
        let mut inherited = None;
        // Source traversal is plot sequence, X before Y, excluding the histogram
        // count axis. Fluorescence accepts Log or configured Logicle only.
        for plot in &sample.plots {
            if plot.kind == "spectrum" {
                continue;
            }
            for (parameter, transform, range, is_y) in [
                (
                    plot.settings.x,
                    &plot.settings.x_transform,
                    plot.axis_ranges.x,
                    false,
                ),
                (
                    plot.settings.y,
                    &plot.settings.y_transform,
                    plot.axis_ranges.y,
                    true,
                ),
            ] {
                if parameter != *index || (is_y && plot.kind == "histogram") {
                    continue;
                }
                let setting = plot
                    .logicle_settings
                    .get(index)
                    .filter(|s| s.transform == *transform);
                let eligible = matches!(transform, Transform::Log10)
                    || (matches!(transform, Transform::Logicle { .. }) && setting.is_some())
                    || (!fluorescence && matches!(transform, Transform::Linear));
                if !eligible {
                    continue;
                }
                let range = if range.is_some() {
                    range
                } else {
                    let raw = workspace_bounds.entry(plot.id.clone()).or_insert_with(|| {
                        let mut visible = plot.clone();
                        visible.selected_gate_id = None;
                        crate::plots::render_plot(
                            sample.data(),
                            &sample.id,
                            &visible,
                            &sample.gates,
                            &masks,
                            0,
                        )
                        .ok()
                        .filter(|v| v["available"] == true)
                        .and_then(|v| {
                            serde_json::from_value::<[f64; 4]>(v["raw_bounds"].clone()).ok()
                        })
                    });
                    raw.map(|r| if is_y { [r[2], r[3]] } else { [r[0], r[1]] })
                };
                if let Some(range) = range {
                    let axis = AxisView {
                        transform: transform.clone(),
                        range: Some(range),
                        logicle_setting: setting.cloned(),
                    };
                    axis.validate()?;
                    inherited = Some(axis);
                    break;
                }
            }
            if inherited.is_some() {
                break;
            }
        }
        let axis = if let Some(axis) = inherited {
            axis
        } else {
            let channel = displayed
                .channels
                .get(*index)
                .ok_or("Bivariate view parameter is missing")?;
            let column = displayed
                .columns
                .get(*index)
                .ok_or("Bivariate view values are missing")?;
            let values: Vec<_> = match indices {
                Some(indices) => indices
                    .iter()
                    .map(|i| column[*i])
                    .filter(|v| v.is_finite())
                    .collect(),
                None => column.iter().copied().filter(|v| v.is_finite()).collect(),
            };
            default_axis(name, *fluorescence, channel.range, &values)?
        };
        views.insert(name.clone(), axis);
    }
    validate_axes(views)
}

pub(crate) fn default_axis(
    name: &str,
    fluorescence: bool,
    range: f64,
    values: &[f32],
) -> Result<AxisView, String> {
    // Imported events have no complete NovoCyte acquisition-policy provenance.
    // Use the already reconstructed autoscale kernel on the bounded display
    // population; do not manufacture vendor NeadAutoScale or post-gain metadata.
    let range = if !values.is_empty() && range.is_finite() && range > 1. && range <= f32::MAX as f64
    {
        range
    } else {
        16_777_216.
    };
    let upper = name.to_ascii_uppercase();
    let kind = if fluorescence {
        crate::source_autoscale::ParameterKind::Fluorescence
    } else if upper.starts_with("FSC") || upper.starts_with("SSC") {
        crate::source_autoscale::ParameterKind::Scatter
    } else {
        crate::source_autoscale::ParameterKind::Other
    };
    let mut limits = crate::source_autoscale::parameter_range(values, range, fluorescence, kind)
        .unwrap_or([0., range]);
    let (transform, logicle_setting) = if fluorescence {
        let automatic = crate::auto_gate_histogram::source_auto_logicle(values, range)?;
        limits[0] = if values.is_empty() {
            10.
        } else {
            automatic.axis_min
        };
        let transform = automatic.transform;
        let setting = LogicleSetting {
            transform: transform.clone(),
            expired: false,
            source: Some(SourceSetting {
                range,
                below_zero: -automatic.below_zero_value,
                automatic_population: None,
            }),
        };
        (transform, Some(setting))
    } else {
        (Transform::Linear, None)
    };
    if !limits.iter().all(|v| v.is_finite()) || limits[0] >= limits[1] {
        limits = [0., range];
    }
    let axis = AxisView {
        transform,
        range: Some(limits),
        logicle_setting,
    };
    axis.validate()?;
    Ok(axis)
}

pub(crate) fn apply_axes(plot: &mut PlotState, axes: &AxisViews, x_name: &str, y_name: &str) {
    if let Some(axis) = axes.get(x_name) {
        axis.apply_x(plot);
    }
    if let Some(axis) = axes.get(y_name) {
        axis.apply_y(plot);
    }
}

/// Explicit one-shot range proposal. Transform parameters and Logicle source
/// settings stay untouched; this is not automatic Logicle width fitting.
/// Imported data uses the retained histogram policy at post-gain one. Missing
/// instrument acquisition flags are not reconstructed from display metadata.
pub(crate) fn auto_scale_axis(
    current: &AxisView,
    data: &crate::model::Dataset,
    index: usize,
    name: &str,
    fluorescence: bool,
    log_low_range: f64,
) -> Result<AxisView, String> {
    if matches!(current.transform, Transform::Asinh { .. }) {
        return Err("One-shot source autoscale has no Asinh contract".into());
    }
    let channel = data
        .channels
        .get(index)
        .ok_or("Autoscale channel is missing")?;
    let values = data
        .columns
        .get(index)
        .ok_or("Autoscale values are missing")?;
    let upper = name.to_ascii_uppercase();
    let kind = if fluorescence {
        crate::source_autoscale::ParameterKind::Fluorescence
    } else if upper.starts_with("FSC") || upper.starts_with("SSC") {
        crate::source_autoscale::ParameterKind::Scatter
    } else {
        crate::source_autoscale::ParameterKind::Other
    };
    let mut range = crate::source_autoscale::parameter_range(
        values,
        channel.range,
        !matches!(current.transform, Transform::Linear),
        kind,
    )?;
    if kind != crate::source_autoscale::ParameterKind::Other
        && matches!(current.transform, Transform::Logicle { .. })
    {
        // A trimmed-away negative tail means keep the histogram minimum. An
        // existing small negative tail can round to zero and must still win.
        let negative_count = values.iter().filter(|v| **v < 0.).count();
        let tail_index =
            ((0.05 * negative_count as f64) as usize).max((0.0002 * values.len() as f64) as usize);
        if tail_index < negative_count {
            range[0] = crate::auto_gate_histogram::source_negative_axis_min(values);
        }
    }
    if matches!(current.transform, Transform::Log10) {
        range[0] = range[0].max(log_low_range);
    }
    // Source setter order is observable, including max == acquisition + 1
    // when a constant population reaches the acquisition ceiling.
    range[0] = range[0].min(channel.range);
    range[1] = range[1].min(channel.range).max(range[0] + 1.);
    let result = AxisView {
        range: Some(range),
        ..current.clone()
    };
    result.validate()?;
    Ok(result)
}

/// Source menu action: refit the Logicle shape and lower endpoint while keeping
/// the displayed upper endpoint, except for the setter's one-unit span floor.
/// Empty populations and non-FL/scatter parameters explicitly reset below zero.
pub(crate) fn auto_below_zero_axis(
    current: &AxisView,
    data: &crate::model::Dataset,
    index: usize,
    fluorescence: bool,
    displayed_minimum: Option<f64>,
    maximum: f64,
    gate_name: Option<String>,
) -> Result<AxisView, String> {
    if !matches!(current.transform, Transform::Logicle { .. }) {
        return Err("Auto Below Zero requires a Logicle parameter".into());
    }
    let channel = data
        .channels
        .get(index)
        .ok_or("Auto Below Zero channel is missing")?;
    let values = data
        .columns
        .get(index)
        .ok_or("Auto Below Zero values are missing")?;
    if values.iter().any(|value| !value.is_finite()) {
        return Err("Auto Below Zero input contains nonfinite events".into());
    }
    let name = channel.name.to_ascii_uppercase();
    let fit_values = if fluorescence || name.starts_with("FSC") || name.starts_with("SSC") {
        values.as_slice()
    } else {
        &[]
    };
    let fitted = crate::auto_gate_histogram::source_auto_logicle(fit_values, channel.range)?;
    let minimum = if fitted.below_zero_value >= 0. {
        0.
    } else {
        fitted.axis_min
    };
    let prior_bounds = match current.range {
        Some(bounds) => bounds,
        None => [
            displayed_minimum.ok_or("Auto Below Zero requires current displayed minimum")?,
            maximum,
        ],
    };
    // The source setter updates shape before checking bounds. If the new
    // minimum crosses the old maximum, only the shape changes; retain bounds.
    let bounds = if minimum >= maximum {
        prior_bounds
    } else {
        [minimum, maximum.max(minimum + 1.)]
    };
    let same_source = current
        .logicle_setting
        .as_ref()
        .and_then(|setting| setting.source.as_ref())
        .is_some_and(|source| {
            source.range == channel.range && source.below_zero == -fitted.below_zero_value
        });
    let transform = if same_source {
        current.transform.clone()
    } else {
        fitted.transform
    };
    // Source equality ignores gate-only setting changes; keep historical
    // provenance when neither the numerical shape nor viewport changes.
    if same_source && current.range == Some(bounds) {
        return Ok(current.clone());
    }
    let result = AxisView {
        transform: transform.clone(),
        range: Some(bounds),
        logicle_setting: if same_source {
            current.logicle_setting.clone()
        } else {
            Some(LogicleSetting {
                transform,
                expired: false,
                source: Some(SourceSetting {
                    range: channel.range,
                    below_zero: -fitted.below_zero_value,
                    automatic_population: Some(crate::plot_logicle::AutomaticPopulation {
                        gate_name,
                    }),
                }),
            })
        },
    };
    result.validate()?;
    Ok(result)
}
