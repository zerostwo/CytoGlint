//! Persisted ordinary axis limits in raw channel units (histogram Y uses counts).
use crate::{numerics::Transform, plots::PlotState};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AxisRanges {
    #[serde(default)]
    pub x: Option<[f64; 2]>,
    #[serde(default)]
    pub y: Option<[f64; 2]>,
}
impl AxisRanges {
    pub fn is_auto(&self) -> bool {
        self.x.is_none() && self.y.is_none()
    }
    pub fn validate(&self, plot: &PlotState) -> Result<(), String> {
        if plot.kind == "spectrum" && !self.is_auto() {
            return Err("Ordinary axis ranges are not supported on Spectrum plots".into());
        }
        if let Some([lo, hi]) = self.display_x(&plot.settings.x_transform)? {
            if plot.kind == "histogram" && (hi - lo) / 128. == 0. {
                return Err("Histogram axis range is too narrow for 128 bins".into());
            }
        }
        if let Some(range) = self.y {
            if plot.kind == "histogram" {
                validate_range(range)?;
                if range[0] < 0. {
                    return Err("Histogram count range must be nonnegative".into());
                }
            } else {
                display_range(range, &plot.settings.y_transform)?;
            }
        }
        Ok(())
    }
    pub(crate) fn display_x(&self, transform: &Transform) -> Result<Option<[f64; 2]>, String> {
        self.x
            .map(|range| display_range(range, transform))
            .transpose()
    }
    pub(crate) fn apply(&self, plot: &PlotState, bounds: &mut [f64; 4]) -> Result<(), String> {
        if let Some([lo, hi]) = self.display_x(&plot.settings.x_transform)? {
            bounds[0] = lo;
            bounds[1] = hi;
        }
        if let Some(range) = self.y {
            let [lo, hi] = if plot.kind == "histogram" {
                range
            } else {
                display_range(range, &plot.settings.y_transform)?
            };
            bounds[2] = lo;
            bounds[3] = hi;
        }
        Ok(())
    }
}
fn validate_range([lo, hi]: [f64; 2]) -> Result<(), String> {
    if lo.is_finite() && hi.is_finite() && lo < hi && (hi - lo).is_finite() {
        Ok(())
    } else {
        Err("Axis range requires finite minimum < maximum".into())
    }
}
fn display_range(range: [f64; 2], transform: &Transform) -> Result<[f64; 2], String> {
    validate_range(range)?;
    let mapped = [transform.forward(range[0])?, transform.forward(range[1])?];
    validate_range(mapped)?;
    Ok(mapped)
}
