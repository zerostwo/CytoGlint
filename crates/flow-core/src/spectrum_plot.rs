//! Raw detector distributions and linked histogram range views. No event data is mutated.
use crate::{
    gates::Shape,
    model::Dataset,
    numerics::Transform,
    plots::{GateMask, PlotState},
    session::{Gate, Sample},
    spectrum_density::{spectrum_density, SpectrumDensityStyle},
    spectrum_display::{DisplayExclusion, SpectrumCoordinates, SpectrumDisplayPolicy},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpectrumFamily {
    Height,
    Area,
}
impl SpectrumFamily {
    pub fn suffix(self) -> &'static str {
        match self {
            Self::Height => "-H",
            Self::Area => "-A",
        }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpectrumMarkers {
    pub emission_detector: String,
    pub negative_gate_id: Option<String>,
    pub positive_gate_id: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpectrumSettings {
    pub detectors: Vec<String>,
    pub family: SpectrumFamily,
    pub mode: SpectrumDensityStyle,
    pub y_transform: Transform,
    pub y_range: Option<[f64; 2]>,
    #[serde(
        default,
        skip_serializing_if = "crate::spectrum_axis::SpectrumAutoRange::is_full_extent"
    )]
    pub auto_range: crate::spectrum_axis::SpectrumAutoRange,
    #[serde(
        default = "default_log_floor",
        skip_serializing_if = "is_default_log_floor"
    )]
    pub log_floor: f64,
    #[serde(default, skip_serializing_if = "SpectrumDisplayPolicy::is_continuous")]
    pub display_policy: SpectrumDisplayPolicy,
    #[serde(default)]
    pub markers: Option<SpectrumMarkers>,
}
fn default_log_floor() -> f64 {
    1.
}
fn is_default_log_floor(value: &f64) -> bool {
    *value == 1.
}
pub fn is_detector(name: &str, family: SpectrumFamily) -> bool {
    let upper = name.to_ascii_uppercase();
    upper.ends_with(family.suffix())
        && !upper.starts_with("FSC")
        && !upper.starts_with("SSC")
        && !upper.starts_with("TIME")
}
fn channel(data: &Dataset, name: &str) -> Result<usize, String> {
    let indices: Vec<_> = data
        .channels
        .iter()
        .enumerate()
        .filter(|(_, c)| c.name == name)
        .map(|(i, _)| i)
        .collect();
    if indices.len() != 1 {
        return Err(format!("Spectrum detector is missing or ambiguous: {name}"));
    }
    Ok(indices[0])
}
impl SpectrumSettings {
    pub fn default_for(raw: &Dataset) -> Result<Self, String> {
        let family = if raw
            .channels
            .iter()
            .any(|c| is_detector(&c.name, SpectrumFamily::Height))
        {
            SpectrumFamily::Height
        } else {
            SpectrumFamily::Area
        };
        Self::for_family(raw, family)
    }
    pub fn for_family(raw: &Dataset, family: SpectrumFamily) -> Result<Self, String> {
        let detectors: Vec<_> = raw
            .channels
            .iter()
            .filter(|c| is_detector(&c.name, family))
            .map(|c| c.name.clone())
            .collect();
        if detectors.is_empty() {
            return Err(
                "Spectrum requires raw fluorescence detectors in the selected family".into(),
            );
        }
        // Instrument laser metadata is not inferred from arbitrary channel names.
        // Aggregate below-zero settings over the explicit raw catalog, not just emission.
        let mut below: f64 = 0.;
        for name in &detectors {
            let i = channel(raw, name)?;
            let finite: Vec<_> = raw.columns[i]
                .iter()
                .copied()
                .filter(|v| v.is_finite())
                .collect();
            let report = crate::auto_gate_histogram::source_auto_logicle(
                &finite,
                raw.channels[i].range.max(2.),
            )?;
            below = below.min(report.below_zero_value);
        }
        let y_transform =
            crate::auto_gate_histogram::source_logicle_from_below(16_777_216., below)?;
        Ok(Self {
            detectors,
            family,
            mode: SpectrumDensityStyle::Original,
            y_transform,
            y_range: None,
            auto_range: crate::spectrum_axis::SpectrumAutoRange::FluorescenceStaircase,
            log_floor: 1.,
            display_policy: SpectrumDisplayPolicy::SourceGridF32V1,
            markers: None,
        })
    }
    pub fn validate(&self, data: &Dataset, gates: &[Gate]) -> Result<(), String> {
        if self.detectors.is_empty() || self.detectors.len() > crate::model::MAX_CHANNELS {
            return Err("Spectrum detector catalog must be nonempty and bounded".into());
        }
        let mut names = HashSet::new();
        for name in &self.detectors {
            if !names.insert(name) || !is_detector(name, self.family) {
                return Err(
                    "Spectrum detectors must be unique fluorescence parameters in one H/A family"
                        .into(),
                );
            }
            channel(data, name)?;
        }
        self.y_transform.validate()?;
        let display = SpectrumCoordinates::new(&self.y_transform, self.display_policy)?;
        if !self.log_floor.is_finite()
            || self.log_floor <= 0.
            || self.log_floor > crate::spectrum_axis::MFI_RANGE
        {
            return Err(
                "Spectrum Log10 floor must be finite, positive and within the MFI range".into(),
            );
        }
        if self.y_range.is_none()
            && !self.auto_range.is_full_extent()
            && matches!(self.y_transform, Transform::Asinh { .. })
        {
            return Err("Fluorescence staircase requires Linear, Log10 or Logicle; choose full extent for Asinh".into());
        }
        if let Some([lo, hi]) = self.y_range {
            let bounds = [display.forward(lo)?, display.forward(hi)?];
            let span = bounds[1] - bounds[0];
            if !lo.is_finite() || !hi.is_finite() || lo >= hi || !span.is_finite() || span < 1e-7 {
                return Err(
                    "Spectrum Y bounds must have a finite increasing transformed span".into(),
                );
            }
            display.prepare_density(bounds, 128)?;
        }
        if let Some(markers) = &self.markers {
            if !self.detectors.contains(&markers.emission_detector) {
                return Err(
                    "Spectrum emission detector must belong to the displayed family/catalog".into(),
                );
            }
            if markers.negative_gate_id.is_some()
                && markers.negative_gate_id == markers.positive_gate_id
            {
                return Err("Spectrum Neg and Pos must reference distinct gates".into());
            }
            for id in [&markers.negative_gate_id, &markers.positive_gate_id]
                .into_iter()
                .flatten()
            {
                let g = gates
                    .iter()
                    .find(|g| &g.id == id)
                    .and_then(Gate::geometry)
                    .ok_or("Spectrum marker requires an existing histogram range gate")?;
                if !matches!(g.shape, Shape::Range { .. })
                    || data.channels.get(g.x).map(|c| c.name.as_str())
                        != Some(markers.emission_detector.as_str())
                {
                    return Err(
                        "Spectrum marker must reference a range on its exact emission detector"
                            .into(),
                    );
                }
            }
        }
        Ok(())
    }
}
pub(crate) fn validate_raw(sample: &Sample, plots: &[PlotState]) -> Result<(), String> {
    for p in plots {
        if let Some(config) = &p.spectrum {
            for name in &config.detectors {
                channel(sample.base_data(), name)?;
            }
        }
    }
    Ok(())
}
fn marker_range(sample: &Sample, config: &SpectrumSettings, id: &str) -> Result<[f64; 2], String> {
    let g = sample
        .gates
        .iter()
        .find(|g| g.id == id)
        .and_then(Gate::geometry)
        .ok_or("Linked histogram gate is unavailable")?;
    if sample.legacy_working
        || sample.compensation_state.as_ref().is_some_and(|s| {
            s.output_indices(sample.base_data().channels.len())
                .contains(&g.x)
        })
    {
        return Err("Linked gate uses processed values, not raw detector intensity".into());
    }
    let Shape::Range { min, max } = g.shape else {
        return Err("Linked gate is not a range".into());
    };
    let tx = SpectrumCoordinates::new(&config.y_transform, config.display_policy)?;
    let range = [
        tx.marker_forward(g.x_transform.inverse(min)?)?,
        tx.marker_forward(g.x_transform.inverse(max)?)?,
    ];
    if !config.display_policy.is_continuous() && range[0] >= range[1] {
        return Err("Spectrum marker endpoints collapse at display precision".into());
    }
    Ok(range)
}
pub(crate) fn edited_shape(
    sample: &Sample,
    plot: &PlotState,
    id: &str,
    min: f64,
    max: f64,
) -> Result<Shape, String> {
    let config = plot
        .spectrum
        .as_ref()
        .filter(|_| plot.kind == "spectrum")
        .ok_or("Plot is not a Spectrum")?;
    let m = config
        .markers
        .as_ref()
        .ok_or("Spectrum has no linked markers")?;
    if m.negative_gate_id.as_deref() != Some(id) && m.positive_gate_id.as_deref() != Some(id) {
        return Err("Gate is not linked to this Spectrum".into());
    }
    let previous = marker_range(sample, config, id)?;
    if !min.is_finite() || !max.is_finite() || min >= max {
        return Err("Spectrum marker endpoints must be finite and increasing".into());
    }
    let g = sample
        .gates
        .iter()
        .find(|g| g.id == id)
        .and_then(Gate::geometry)
        .ok_or("Linked gate is unavailable")?;
    let tx = SpectrumCoordinates::new(&config.y_transform, config.display_policy)?;
    let Shape::Range {
        min: old_min,
        max: old_max,
    } = g.shape
    else {
        return Err("Linked gate is not a range".into());
    };
    // A pointer edit carries both displayed endpoints. Never round-trip an untouched
    // endpoint through a lossy display coordinate, including an offscale endpoint.
    let keep_min = min == previous[0];
    let keep_max = max == previous[1];
    let raw_min = if keep_min {
        g.x_transform.inverse(old_min)?
    } else {
        tx.marker_inverse(min)?
    };
    let raw_max = if keep_max {
        g.x_transform.inverse(old_max)?
    } else {
        tx.marker_inverse(max)?
    };
    if !config.display_policy.is_continuous() && raw_min >= raw_max {
        return Err("Spectrum marker endpoints collapse at display precision".into());
    }
    let shape = Shape::Range {
        min: if keep_min {
            old_min
        } else {
            g.x_transform.forward(raw_min)?
        },
        max: if keep_max {
            old_max
        } else {
            g.x_transform.forward(raw_max)?
        },
    };
    shape.validate()?;
    Ok(shape)
}
pub(crate) fn render(
    sample: &Sample,
    plot: &PlotState,
    masks: &[GateMask],
) -> Result<Value, String> {
    let unavailable = |reason: &str| json!({"plot_id":plot.id,"sample_id":sample.id,"available":false,"unavailable_reason":reason,"points":[],"indices":[],"total":sample.original.events(),"sample_total":sample.original.events(),"population_total":null,"shown":0,"sampled":0,"display_excluded":0,"bounds":[0.,1.,0.,1.],"histogram":null,"spectrum":null});
    let config = plot
        .spectrum
        .as_ref()
        .ok_or("Spectrum configuration is missing")?;
    config.validate(sample.data(), &sample.gates)?;
    validate_raw(sample, std::slice::from_ref(plot))?;
    let population = plot
        .population_gate_id
        .as_ref()
        .map(|id| {
            let i = sample
                .gates
                .iter()
                .position(|g| &g.id == id)
                .ok_or("Spectrum population is missing")?;
            masks[i].as_slice()
        })
        .transpose();
    let population = match population {
        Ok(mask) => mask,
        Err(reason) => return Ok(unavailable(&reason)),
    };
    let selected = |i: &usize| population.is_none_or(|m| m[*i]);
    let total = population.map_or(sample.original.events(), |m| {
        m.iter().filter(|v| **v).count()
    });
    let tx = SpectrumCoordinates::new(&config.y_transform, config.display_policy)?;
    let mut bounds = [f64::INFINITY, f64::NEG_INFINITY];
    let raw_axis_bounds = if config.y_range.is_some() {
        config.y_range
    } else if !config.auto_range.is_full_extent() {
        Some(crate::spectrum_axis::raw_bounds(
            sample.base_data(),
            config.family,
            &config.y_transform,
            population,
            config.log_floor,
        )?)
    } else {
        None
    };
    if let Some(raw) = raw_axis_bounds {
        bounds = [tx.forward(raw[0])?, tx.forward(raw[1])?];
    } else {
        for name in &config.detectors {
            let col = &sample.base_data().columns[channel(sample.base_data(), name)?];
            for i in (0..sample.original.events()).filter(selected) {
                if let Ok(v) = tx.forward(col[i] as f64) {
                    bounds[0] = bounds[0].min(v);
                    bounds[1] = bounds[1].max(v);
                }
            }
        }
        if !bounds[0].is_finite() {
            bounds = [0., 1.];
        } else {
            let span = bounds[1] - bounds[0];
            // A fixed +/-0.5 disappears at large constant intensities. Keep the
            // expansion representable, without overflowing an extreme endpoint.
            let padding = if span < 1e-7 {
                (bounds[0].abs().max(bounds[1].abs()) * 0.02).max(0.5)
            } else {
                span * 0.02
            };
            if (bounds[0] - padding).is_finite() {
                bounds[0] -= padding;
            }
            if (bounds[1] + padding).is_finite() {
                bounds[1] += padding;
            }
        }
    }
    let span = bounds[1] - bounds[0];
    if !span.is_finite() || span < 1e-7 {
        // Numerical display limitations must never poison the committed workspace.
        return Ok(unavailable(
            "Spectrum automatic display span is not representable; choose an explicit Y range",
        ));
    }
    let display = match tx.prepare_density(bounds, 128) {
        Ok(display) => display,
        Err(reason) => return Ok(unavailable(&reason)),
    };
    let mut display_exclusions = Vec::new();
    let mut counts = Vec::new();
    let mut colors = Vec::new();
    let mut included = Vec::new();
    let mut excluded = Vec::new();
    for name in &config.detectors {
        let col = &sample.base_data().columns[channel(sample.base_data(), name)?];
        let mut nonfinite = 0_usize;
        let mut domain = 0_usize;
        let mut outside_grid = 0_usize;
        let values: Vec<_> = (0..sample.original.events())
            .filter(selected)
            .map(|i| match display.event(col[i]) {
                Ok(value) => value,
                Err(reason) => {
                    match reason {
                        DisplayExclusion::NonfiniteInput => nonfinite += 1,
                        DisplayExclusion::TransformDomain => domain += 1,
                        DisplayExclusion::OutsideGrid => outside_grid += 1,
                    }
                    f64::NAN
                }
            })
            .collect();
        let density = spectrum_density(&values, display.density_bounds, 128, config.mode)?;
        display_exclusions.push(json!({"nonfinite_input":nonfinite,"transform_domain":domain,"outside_grid":outside_grid,"outside_density":density.finite_count-density.in_range_count}));
        included.push(density.in_range_count);
        excluded.push(total - density.in_range_count);
        counts.push(density.counts);
        colors.push(density.color_indices);
    }
    let edges: Vec<_> = (0..=128)
        .map(|i| bounds[0] + span * (i as f64 / 128.))
        .collect();
    let ticks: Vec<_> = (0..=5)
        .filter_map(|i| {
            let v = bounds[0] + span * (i as f64 / 5.);
            tx.inverse(v).ok().map(|raw| {
                let label = if raw.abs() >= 1e6 || (raw != 0. && raw.abs() < 1e-3) {
                    format!("{raw:.3e}")
                } else {
                    format!("{raw:.3}")
                };
                json!({"value":v,"label":label})
            })
        })
        .collect();
    let mut markers = Vec::new();
    if let Some(m) = &config.markers {
        let detector_index = config
            .detectors
            .iter()
            .position(|n| n == &m.emission_detector)
            .unwrap();
        for (role, id) in [
            ("negative", &m.negative_gate_id),
            ("positive", &m.positive_gate_id),
        ] {
            if let Some(id) = id {
                match marker_range(sample, config, id) {
                Ok(range) => markers.push(json!({"gate_id":id,"role":role,"detector_index":detector_index,"range":range,"available":true,"unavailable_reason":null})),
                Err(reason) => markers.push(json!({"gate_id":id,"role":role,"detector_index":detector_index,"range":null,"available":false,"unavailable_reason":reason})),
            }
            }
        }
    }
    Ok(
        json!({"plot_id":plot.id,"sample_id":sample.id,"available":true,"unavailable_reason":null,"points":[],"indices":[],"total":sample.original.events(),"sample_total":sample.original.events(),"population_total":total,"shown":0,"sampled":total,"display_excluded":0,"bounds":[0.,config.detectors.len() as f64,bounds[0],bounds[1]],"histogram":null,"spectrum":{"detectors":config.detectors,"y_edges":edges,"counts":counts,"color_indices":colors,"included":included,"excluded":excluded,"markers":markers,"ticks":ticks,"raw":true,"input_basis":if sample.fcs_import_basis.is_some() {"fcs_import_basis"} else {"original"},"post_gain":1.,"display_policy":config.display_policy,"coordinate_space":tx.coordinate_space(),"density_bounds":display.density_bounds,"grid_size":display.grid_size(),"display_exclusions":display_exclusions,"binning":"endpoint_spanning_truncate","autoscale":if config.y_range.is_some() {"manual_raw_range"} else if config.auto_range.is_full_extent() {"selected_catalog_full_population_extent"} else {"family_fluorescence_staircase"},"raw_y_bounds":raw_axis_bounds,"autoscale_channels":if config.y_range.is_some() {Vec::<String>::new()} else if config.auto_range.is_full_extent() {config.detectors.clone()} else {sample.base_data().channels.iter().filter(|c| is_detector(&c.name,config.family)).map(|c|c.name.clone()).collect::<Vec<_>>()},"log_floor":config.log_floor}}),
    )
}
