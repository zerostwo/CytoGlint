//! Plot-local parameter settings. Source-style below-zero editing and explicit
//! normalized transform editing share one validated cache, not axis-range memory.
use crate::{
    auto_gate_histogram::{source_auto_logicle, source_logicle_from_below},
    model::Dataset,
    numerics::Transform,
    plots::{gate_masks, PlotState},
    session::Gate,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AutomaticPopulation {
    /// None means the entire sample; a name remains historical after gate edits.
    #[serde(deserialize_with = "deserialize_population_gate")]
    pub gate_name: Option<String>,
}

fn deserialize_population_gate<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    Option::<String>::deserialize(deserializer)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SourceSetting {
    pub range: f64,
    /// Nonnegative magnitude, in the acquisition parameter's raw units.
    pub below_zero: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub automatic_population: Option<AutomaticPopulation>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LogicleSetting {
    pub transform: Transform,
    /// Invalidated by a control-data change, including an inactive parameter.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub expired: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<SourceSetting>,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Axis {
    X,
    Y,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub enum LogicleEdit {
    Restore { axis: Axis },
    Automatic { axis: Axis },
    BelowZero { axis: Axis, magnitude: f64 },
}

impl LogicleSetting {
    pub fn validate(&self) -> Result<(), String> {
        let Transform::Logicle { t, w, m, a } = self.transform else {
            return Err("Parameter Logicle setting requires a Logicle transform".into());
        };
        self.transform.validate()?;
        if let Some(source) = &self.source {
            if source
                .automatic_population
                .as_ref()
                .and_then(|p| p.gate_name.as_ref())
                .is_some_and(|name| name.is_empty() || name.len() > 4096)
            {
                return Err("Automatic Logicle population name is invalid".into());
            }
            if !source.below_zero.is_finite() || source.below_zero < 0. {
                return Err(
                    "Saved Logicle below-zero magnitude must be finite and nonnegative".into(),
                );
            }
            let Transform::Logicle {
                t: st,
                w: sw,
                m: sm,
                a: sa,
            } = source_logicle_from_below(source.range, -source.below_zero)?
            else {
                unreachable!()
            };
            if [t, w, m, a]
                .into_iter()
                .zip([st, sw, sm, sa])
                .any(|(v, expected)| (v - expected).abs() > 1e-10 * expected.abs().max(1.))
            {
                return Err(
                    "Parameter Logicle transform disagrees with its below-zero setting".into(),
                );
            }
        }
        Ok(())
    }
}

fn validate_magnitude(value: f64) -> Result<(), String> {
    if !value.is_finite() || !(0. ..=i32::MAX as f64).contains(&value) {
        return Err("Logicle below-zero magnitude must be between 0 and 2147483647".into());
    }
    Ok(())
}

/// Preserve source metadata only when it still describes the numerical axis.
/// X and Y share a channel entry; recording both follows the source X-then-Y order.
pub(crate) fn remember_current(plot: &mut PlotState) {
    remember_axes(plot, [true, true]);
}

pub(crate) fn remember_axes(plot: &mut PlotState, edited: [bool; 2]) {
    if plot.kind == "spectrum" {
        return;
    }
    for (remember, channel, transform) in [
        (edited[0], plot.settings.x, &plot.settings.x_transform),
        (
            edited[1] && plot.kind != "histogram",
            plot.settings.y,
            &plot.settings.y_transform,
        ),
    ] {
        if remember
            && matches!(transform, Transform::Logicle { .. })
            && !plot
                .logicle_settings
                .get(&channel)
                .is_some_and(|v| &v.transform == transform)
        {
            plot.logicle_settings.insert(
                channel,
                LogicleSetting {
                    transform: transform.clone(),
                    expired: false,
                    source: None,
                },
            );
        }
    }
}

pub(crate) fn copy_setting(
    target: &mut PlotState,
    source: &PlotState,
    channel: usize,
    transform: &Transform,
) {
    if let Some(setting) = source
        .logicle_settings
        .get(&channel)
        .filter(|s| s.transform == *transform)
    {
        target.logicle_settings.insert(channel, setting.clone());
    } else if matches!(transform, Transform::Logicle { .. }) {
        target.logicle_settings.insert(
            channel,
            LogicleSetting {
                transform: transform.clone(),
                expired: false,
                source: None,
            },
        );
    }
}

pub(crate) fn validate(plot: &PlotState, data: &Dataset) -> Result<(), String> {
    for (channel, setting) in &plot.logicle_settings {
        if *channel >= data.channels.len() {
            return Err("Parameter Logicle setting references a missing channel".into());
        }
        setting.validate()?;
    }
    Ok(())
}

/// Resolve UI intent before gate re-expression and the existing atomic metadata
/// transaction. Ordinary restoration keeps the parameter's current value;
/// control parameter changes recalculate from their own population.
pub(crate) fn apply(
    plot: &mut PlotState,
    old: &PlotState,
    data: &Dataset,
    gates: &[Gate],
    control: bool,
    edit: &LogicleEdit,
    masks: &mut Option<Vec<crate::plots::GateMask>>,
) -> Result<(), String> {
    let axis = match edit {
        LogicleEdit::Restore { axis }
        | LogicleEdit::Automatic { axis }
        | LogicleEdit::BelowZero { axis, .. } => *axis,
    };
    if plot.kind == "spectrum" || (matches!(axis, Axis::Y) && plot.kind == "histogram") {
        return Err("Logicle settings require an ordinary parameter axis".into());
    }
    let (channel, previous_channel, transform) = match axis {
        Axis::X => (plot.settings.x, old.settings.x, &plot.settings.x_transform),
        Axis::Y => (plot.settings.y, old.settings.y, &plot.settings.y_transform),
    };
    if !matches!(transform, Transform::Logicle { .. }) {
        return Err("Parameter Logicle setting requires a Logicle transform".into());
    }
    let range = data
        .channels
        .get(channel)
        .ok_or("Logicle channel is out of range")?
        .range;
    let cached = if matches!(edit, LogicleEdit::Restore { .. })
        && !(control && channel != previous_channel)
    {
        plot.logicle_settings
            .get(&channel)
            .filter(|s| !s.expired)
            .cloned()
    } else {
        None
    };
    let setting = if let Some(setting) = cached {
        setting
    } else if let LogicleEdit::BelowZero { magnitude, .. } = edit {
        validate_magnitude(*magnitude)?;
        LogicleSetting {
            transform: source_logicle_from_below(range, -*magnitude)?,
            expired: false,
            source: Some(SourceSetting {
                range,
                below_zero: *magnitude,
                automatic_population: None,
            }),
        }
    } else {
        data.require_channels(&[channel])?;
        let masks = match masks {
            Some(existing) => existing,
            None => masks.insert(gate_masks(data, gates)?),
        };
        let mask = plot
            .population_gate_id
            .as_ref()
            .map(|id| {
                let index = gates
                    .iter()
                    .position(|g| &g.id == id)
                    .ok_or("Population gate does not exist")?;
                masks[index].as_slice()
            })
            .transpose()?;
        let values: Vec<_> = data.columns[channel]
            .iter()
            .enumerate()
            .filter(|(i, _)| mask.is_none_or(|m| m[*i]))
            .map(|(_, value)| *value)
            .collect();
        let automatic = source_auto_logicle(&values, range)?;
        LogicleSetting {
            transform: automatic.transform,
            expired: false,
            source: Some(SourceSetting {
                range,
                below_zero: -automatic.below_zero_value,
                automatic_population: None,
            }),
        }
    };
    setting.validate()?;
    match axis {
        Axis::X => plot.settings.x_transform = setting.transform.clone(),
        Axis::Y => plot.settings.y_transform = setting.transform.clone(),
    }
    // Source dialog shares the setting when both visible axes use one parameter.
    if plot.kind != "histogram" && plot.settings.x == plot.settings.y {
        if matches!(plot.settings.x_transform, Transform::Logicle { .. }) {
            plot.settings.x_transform = setting.transform.clone();
        }
        if matches!(plot.settings.y_transform, Transform::Logicle { .. }) {
            plot.settings.y_transform = setting.transform.clone();
        }
    }
    plot.logicle_settings.insert(channel, setting);
    Ok(())
}
