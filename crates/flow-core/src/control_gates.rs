//! Explicit, metadata-only control-gate generation and provenance.
//! Manual shape changes disable our independent AutoSnap marker; regeneration is explicit.
use crate::{
    gates::Shape,
    numerics::Transform,
    plots::{self, PlotState},
    session::{Gate, GateDefinition, GeometricGate, PlotSettings, Sample, Session},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

mod auto_gates;

pub const GENERATOR_VERSION: &str = "flowforge-control-gates-1";
pub const SPECTRAL_GENERATOR_VERSION: &str = "flowforge-spectral-control-gates-1";
fn generic_spectral_profile(p: &crate::auto_gate_spectral::SpectralGateProfile) -> bool {
    matches!(p, crate::auto_gate_spectral::SpectralGateProfile::Generic)
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ControlGatePurpose {
    #[default]
    Ordinary,
    SpectralStain,
    SpectralUnstained,
}
impl ControlGatePurpose {
    pub fn is_ordinary(&self) -> bool {
        *self == Self::Ordinary
    }
    fn is_unstained(&self) -> bool {
        *self == Self::SpectralUnstained
    }
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MeasurementMode {
    #[default]
    Area,
    Height,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ControlGateInput {
    pub sample_id: String,
    #[serde(default)]
    pub source_parameter: String,
    #[serde(default, skip_serializing_if = "ControlGatePurpose::is_ordinary")]
    pub purpose: ControlGatePurpose,
    #[serde(default, skip_serializing_if = "generic_spectral_profile")]
    pub spectral_profile: crate::auto_gate_spectral::SpectralGateProfile,
    #[serde(default)]
    pub mode: MeasurementMode,
    #[serde(default)]
    pub shared_negative: bool,
    #[serde(default)]
    pub inspection_parameters: Vec<String>,
    #[serde(default)]
    pub regenerate_group_id: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RawControlGeometry {
    pub main: Option<Vec<[f64; 2]>>,
    pub negative: Option<[f64; 2]>,
    pub positive: Option<[f64; 2]>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ControlGateGroup {
    pub id: String,
    pub input: ControlGateInput,
    pub generator_version: String,
    pub source_parameter: String,
    /// Raw inspection axes retain their original detector identity when the
    /// stain histogram's current emission changes. None uses source_parameter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inspection_source_parameter: Option<String>,
    pub scatter_channels: Option<[String; 2]>,
    pub plot_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spectrum_plot_id: Option<String>,
    pub main_gate_id: Option<String>,
    pub negative_gate_id: Option<String>,
    pub positive_gate_id: Option<String>,
    pub raw_geometry: RawControlGeometry,
    pub manual_gate_ids: Vec<String>,
    pub auto_snap_gate_ids: Vec<String>,
    pub report: Value,
}
impl ControlGateGroup {
    /// Scatter layout survives deletion of its Main gate.
    pub fn stain_plot_index(&self) -> usize {
        usize::from(self.scatter_channels.is_some())
    }
    pub fn protects_plot(&self, id: &str) -> bool {
        (self.scatter_channels.is_some() && self.plot_ids.first().is_some_and(|p| p == id))
            || (!self.input.purpose.is_unstained()
                && self
                    .plot_ids
                    .get(self.stain_plot_index())
                    .is_some_and(|p| p == id))
            || self.spectrum_plot_id.as_deref() == Some(id)
    }
    pub fn gate_ids(&self) -> Vec<&str> {
        self.main_gate_id
            .iter()
            .map(String::as_str)
            .chain(self.negative_gate_id.iter().map(String::as_str))
            .chain(self.positive_gate_id.iter().map(String::as_str))
            .collect()
    }
}

/// Registered roles, not arbitrary gate names or use as a fitting population.
pub(crate) fn gate_permissions(sample: &Sample, id: &str) -> (bool, bool) {
    let mut rename = true;
    let mut delete = true;
    for group in &sample.control_gate_groups {
        if group.main_gate_id.as_deref() == Some(id) {
            rename = false;
        }
        if group.negative_gate_id.as_deref() == Some(id)
            || group.positive_gate_id.as_deref() == Some(id)
        {
            rename = false;
            delete = false;
        }
    }
    (rename, delete)
}
pub(crate) fn protected_plot(sample: &Sample, id: &str) -> bool {
    sample
        .control_gate_groups
        .iter()
        .any(|g| g.protects_plot(id))
}

pub(crate) fn allowed_plot_kinds(sample: &Sample, id: &str) -> Vec<&'static str> {
    let group = sample
        .control_gate_groups
        .iter()
        .find(|g| g.protects_plot(id));
    match group {
        Some(g) if g.spectrum_plot_id.as_deref() == Some(id) => vec!["spectrum"],
        Some(g)
            if g.input.purpose.is_ordinary()
                && g.scatter_channels.is_some()
                && g.plot_ids.first().is_some_and(|p| p == id) =>
        {
            vec!["scatter", "density", "contour"]
        }
        Some(_) => vec!["scatter", "density", "contour", "histogram"],
        None => vec!["scatter", "density", "contour", "histogram", "spectrum"],
    }
}

/// Prevent plot-owned user names from occupying Main outside control scatter.
pub(crate) fn validate_main_name(
    sample: &Sample,
    owner: Option<&str>,
    name: &str,
) -> Result<(), String> {
    if name == "Main"
        && !sample.control_gate_groups.is_empty()
        && owner.is_some_and(|owner| {
            !sample.control_gate_groups.iter().any(|g| {
                g.scatter_channels.is_some()
                    && g.plot_ids.first().map(String::as_str) == Some(owner)
            })
        })
    {
        return Err("Main is reserved for the control scatter plot".into());
    }
    Ok(())
}

/// A single newly drawn object, or an explicit rename to Main, can take the
/// vacant scatter role. Metadata is staged with the gate edit before refitting.
pub(crate) fn adopt_main(
    sample: &Sample,
    groups: &mut [ControlGateGroup],
    plots: &mut [PlotState],
    gates: &mut [Gate],
    id: &str,
) {
    if gates.iter().any(|g| g.id != id && g.name == "Main") {
        return;
    }
    let Some(gate_index) = gates.iter().position(|g| g.id == id) else {
        return;
    };
    let Some(owner) = gates[gate_index].owner_plot_id().map(str::to_owned) else {
        return;
    };
    let Some(group_index) = groups.iter().position(|g| {
        g.main_gate_id.is_none()
            && g.scatter_channels.is_some()
            && g.plot_ids.first() == Some(&owner)
    }) else {
        return;
    };
    // GatePlot refuses populations whose ancestry includes the destination
    // plot. Trace Boolean operands as well as geometric parent populations.
    let mut ancestry = vec![id.to_owned()];
    let mut seen = HashSet::new();
    let mut owners = HashSet::new();
    let mut raw_ancestry = true;
    while let Some(next) = ancestry.pop() {
        if !seen.insert(next.clone()) {
            continue;
        }
        if let Some(gate) = gates.iter().find(|g| g.id == next) {
            ancestry.extend(gate.parent_id.iter().cloned());
            if let Some(logic) = gate.logic() {
                ancestry.extend(logic.operands().map(str::to_owned));
            }
            if let Some(owner) = gate.owner_plot_id() {
                owners.insert(owner.to_owned());
            }
            if let Some(geometry) = gate.geometry() {
                let histogram = gate
                    .owner_plot_id()
                    .and_then(|owner| plots.iter().find(|p| p.id == owner))
                    .is_some_and(|p| p.kind == "histogram");
                raw_ancestry &= geometry.x < sample.original.channels.len()
                    && (histogram || geometry.y < sample.original.channels.len());
            }
        }
    }
    gates[gate_index].name = "Main".into();
    let group = &mut groups[group_index];
    group.main_gate_id = Some(id.into());
    // The original shape lives in Gate. A manually created ellipse/range is
    // not an automatic polygon proposal and must not fabricate one here.
    group.raw_geometry.main = None;
    group.manual_gate_ids.push(id.into());
    let ordinary = group.input.purpose.is_ordinary();
    let stain = (!group.input.purpose.is_unstained())
        .then(|| group.plot_ids[group.stain_plot_index()].clone());
    let spectrum = group.spectrum_plot_id.clone();
    for plot in plots {
        if owners.contains(&plot.id) {
            continue;
        }
        let relink = if ordinary {
            // Other marked scatter plots cannot be assigned a gate population.
            !groups
                .iter()
                .any(|g| g.scatter_channels.is_some() && g.plot_ids.first() == Some(&plot.id))
        } else {
            let control = stain.as_ref() == Some(&plot.id) || spectrum.as_ref() == Some(&plot.id);
            let default_or_main = plot.population_gate_id.as_ref().is_none_or(|parent| {
                gates.iter().find(|g| &g.id == parent).is_some_and(|g| {
                    g.name == "Main"
                        && groups.iter().any(|other| {
                            other.scatter_channels.is_some()
                                && other.plot_ids.first().map(String::as_str) == g.owner_plot_id()
                        })
                })
            });
            let dye_plot = plot.kind != "spectrum"
                && (plot.settings.x >= sample.original.channels.len()
                    || (plot.kind != "histogram"
                        && plot.settings.y >= sample.original.channels.len()));
            (control && default_or_main && raw_ancestry) || dye_plot
        };
        if relink {
            plot.population_gate_id = Some(id.into());
        }
    }
}
#[derive(Clone, Debug, Serialize)]
pub struct MainProposal {
    pub status: String,
    pub raw_vertices: Option<Vec<[f64; 2]>>,
    pub report: Value,
    pub error: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
pub struct StainProposal {
    pub status: String,
    pub negative: Option<[f64; 2]>,
    pub positive: Option<[f64; 2]>,
    pub report: Value,
    pub error: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
pub struct ControlGateProposal {
    pub input: ControlGateInput,
    pub resolved_source: String,
    pub scatter_channels: Option<[String; 2]>,
    pub main: MainProposal,
    pub stain: StainProposal,
    pub input_events: usize,
    pub parent_events: usize,
    pub negative_events: usize,
    pub positive_events: usize,
    pub warnings: Vec<String>,
    pub transform: Transform,
    pub axis_bounds: [f64; 2],
    pub detection_bounds: Option<[f64; 2]>,
    pub preview: Value,
    pub logicle: Value,
    pub inspection_transforms: BTreeMap<String, Transform>,
}
fn index(sample: &Sample, name: &str) -> Result<usize, String> {
    let matches: Vec<_> = sample
        .data()
        .channels
        .iter()
        .enumerate()
        .filter(|(_, c)| c.name == name)
        .map(|(i, _)| i)
        .collect();
    if matches.len() != 1 {
        return Err(format!(
            "Control-gate parameter is missing or ambiguous: {name}"
        ));
    }
    Ok(matches[0])
}
fn scatter_index(sample: &Sample, prefix: &str, mode: &MeasurementMode) -> Option<usize> {
    let suffix = if *mode == MeasurementMode::Height {
        "H"
    } else {
        "A"
    };
    let exact = format!("{prefix}-{suffix}");
    let channels = &sample.data().channels;
    channels
        .iter()
        .position(|c| c.name.eq_ignore_ascii_case(&exact))
        .or_else(|| {
            channels.iter().position(|c| {
                c.name.to_ascii_uppercase().starts_with(prefix)
                    && c.name.to_ascii_uppercase().ends_with(&format!("-{suffix}"))
            })
        })
        .or_else(|| {
            channels
                .iter()
                .position(|c| c.name.to_ascii_uppercase().starts_with(prefix))
        })
}
fn initial_main() -> Vec<[f64; 2]> {
    let m = 4_000_000.;
    let u = m / 3_f64.sqrt();
    vec![
        [m + u, 2. * m],
        [2. * m, m + u],
        [2. * m, m - u],
        [2. * m, 0.],
        [0., 0.],
        [0., m - u],
        [0., m + u],
        [m - u, 2. * m],
    ]
}
fn settings(x: usize, y: usize, tx: Transform, ty: Transform) -> PlotSettings {
    PlotSettings {
        x,
        y,
        x_transform: tx,
        y_transform: ty,
        max_points: 20_000,
    }
}
fn gate(id: String, name: String, parent: Option<String>, plot: &PlotState, shape: Shape) -> Gate {
    Gate {
        id,
        name,
        parent_id: parent,
        definition: GateDefinition::Geometry(GeometricGate {
            shape,
            x: plot.settings.x,
            y: plot.settings.y,
            x_transform: plot.settings.x_transform.clone(),
            y_transform: plot.settings.y_transform.clone(),
            owner_plot_id: Some(plot.id.clone()),
            dynamic_axes: true,
            polygon_rule: None,
            ellipse_frame: None,
        }),
    }
}
fn unique_name(gates: &[Gate], base: &str) -> String {
    if !gates.iter().any(|g| g.name == base) {
        return base.into();
    }
    for n in 2.. {
        let name = format!("{base} {n}");
        if !gates.iter().any(|g| g.name == name) {
            return name;
        }
    }
    unreachable!()
}
impl Session {
    fn propose_control(&self, input: ControlGateInput) -> Result<ControlGateProposal, String> {
        self.propose_control_with_main_policy(input, true)
    }
    /// Propagated emission changes auto-fit only stain gates in the existing
    /// Main population. They must not regenerate the scatter gate as a side effect.
    pub(crate) fn propose_emission_stain(
        &self,
        input: ControlGateInput,
    ) -> Result<ControlGateProposal, String> {
        if input.regenerate_group_id.is_none() || input.purpose != ControlGatePurpose::SpectralStain
        {
            return Err("Emission stain fitting requires an existing spectral group".into());
        }
        self.propose_control_with_main_policy(input, false)
    }
    fn propose_control_with_main_policy(
        &self,
        input: ControlGateInput,
        refit_main: bool,
    ) -> Result<ControlGateProposal, String> {
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == input.sample_id)
            .ok_or("Control sample does not exist")?;
        if sample.legacy_working {
            return Err("Control-gate generation requires known raw parameters".into());
        }
        if let Some(id) = &input.regenerate_group_id {
            if !sample.control_gate_groups.iter().any(|g| &g.id == id) {
                return Err("Generated control-gate group does not exist".into());
            }
        }
        let existing = input
            .regenerate_group_id
            .as_ref()
            .and_then(|id| sample.control_gate_groups.iter().find(|g| &g.id == id));
        let unstained = input.purpose.is_unstained();
        if (unstained
            && (!input.source_parameter.is_empty() || !input.inspection_parameters.is_empty()))
            || (input.purpose.is_ordinary() && !generic_spectral_profile(&input.spectral_profile))
        {
            return Err(
                "Control-gate purpose and source/profile selection are inconsistent".into(),
            );
        }
        let scatter = scatter_index(sample, "FSC", &input.mode).zip(scatter_index(
            sample,
            "SSC",
            &input.mode,
        ));
        let source = if unstained {
            scatter
                .ok_or("Unstained control Main generation requires raw FSC and SSC parameters")?
                .0
        } else {
            index(sample, &input.source_parameter)?
        };
        let processed = sample
            .compensation_state
            .as_ref()
            .map(|m| m.output_indices(sample.original.channels.len()))
            .unwrap_or_default();
        if source >= sample.original.channels.len()
            || processed.contains(&source)
            || scatter.is_some_and(|(x, y)| {
                x >= sample.original.channels.len()
                    || y >= sample.original.channels.len()
                    || processed.contains(&x)
                    || processed.contains(&y)
            })
        {
            return Err(
                "Control-gate generation requires uncompensated source and scatter axes".into(),
            );
        }
        let mut inspections = HashSet::new();
        for name in &input.inspection_parameters {
            if !inspections.insert(name) {
                return Err("Inspection parameters must be unique".into());
            }
            sample.data().require_channels(&[index(sample, name)?])?;
            if !input.purpose.is_ordinary()
                && (index(sample, name)? >= sample.original.channels.len()
                    || processed.contains(&index(sample, name)?))
            {
                return Err(
                    "Spectral control gate inspections require raw detector parameters".into(),
                );
            }
        }
        let data = sample.data();
        let mut warnings: Vec<String> = vec![];
        let scatter_channels =
            scatter.map(|(x, y)| [data.channels[x].name.clone(), data.channels[y].name.clone()]);
        if let Some(old) = existing {
            if old.input.purpose != input.purpose
                || old.input.spectral_profile != input.spectral_profile
                || old.input.source_parameter != input.source_parameter
                || old.input.inspection_parameters != input.inspection_parameters
                || old.scatter_channels != scatter_channels
            {
                return Err(
                    "Regeneration must keep the generated group's source and inspection parameters"
                        .into(),
                );
            }
        }
        let mut main = MainProposal {
            status: "unavailable".into(),
            raw_vertices: None,
            report: Value::Null,
            error: None,
        };
        let small = data.events() <= 10;
        if let Some((x, y)) = scatter.filter(|_| refit_main) {
            main.status = "unchanged".into();
            main.raw_vertices = Some(
                existing
                    .and_then(|group| group.main_gate_id.as_ref())
                    .and_then(|id| sample.gates.iter().find(|g| &g.id == id))
                    .and_then(|g| g.geometry())
                    .and_then(|g| match &g.shape {
                        Shape::Polygon { vertices } => vertices
                            .iter()
                            .map(|v| {
                                Ok([g.x_transform.inverse(v[0])?, g.y_transform.inverse(v[1])?])
                            })
                            .collect::<Result<Vec<_>, String>>()
                            .ok(),
                        _ => None,
                    })
                    .unwrap_or_else(initial_main),
            );
            if small {
                main.error = Some(
                    "Ten or fewer sample events: existing or initial geometry retained".into(),
                );
            } else if refit_main {
                match crate::auto_gate_scatter::propose_scatter(
                    &data.columns[x],
                    &data.columns[y],
                    data.channels[x].range,
                    data.channels[y].range,
                ) {
                    Ok(report) => {
                        let shape = Shape::Polygon {
                            vertices: report.raw_vertices.clone(),
                        };
                        match shape.validate() {
                            Ok(()) => {
                                main.raw_vertices = Some(report.raw_vertices.clone());
                                main.status = "fitted".into();
                            }
                            Err(error) => main.error = Some(error),
                        }
                        main.report = serde_json::to_value(report).map_err(|e| e.to_string())?;
                    }
                    Err(error) => main.error = Some(error),
                }
            }
        } else if refit_main {
            warnings.push(
                "FSC or SSC parameter is unavailable; histogram population falls back to All"
                    .into(),
            );
        }
        let main_shape = main
            .raw_vertices
            .clone()
            .map(|vertices| Shape::Polygon { vertices });
        let parent_indices: Vec<usize> = if refit_main {
            (0..data.events())
                .filter(|i| {
                    scatter
                        .zip(main_shape.as_ref())
                        .is_none_or(|((x, y), shape)| {
                            shape.contains(data.columns[x][*i] as f64, data.columns[y][*i] as f64)
                        })
                })
                .collect()
        } else {
            // The stain's actual population may be a manually reshaped Main,
            // have ancestors, use different raw axes, or be a logical gate.
            // Reconstructing a polygon on fixed FSC/SSC would fit other events.
            let group = existing.ok_or("Emission stain group does not exist")?;
            let histogram_id = group
                .plot_ids
                .get(group.stain_plot_index())
                .ok_or("Emission stain histogram is missing")?;
            let histogram = sample
                .plots
                .iter()
                .find(|p| &p.id == histogram_id)
                .ok_or("Emission stain histogram is missing")?;
            main.status = "retained".into();
            main.report = json!({"population_gate_id":histogram.population_gate_id});
            if let Some(parent_id) = &histogram.population_gate_id {
                crate::auto_compensation_session::raw_population_allow_empty(
                    sample,
                    parent_id,
                    sample.compensation_state.as_ref(),
                )?
                .into_iter()
                .enumerate()
                .filter_map(|(i, keep)| keep.then_some(i))
                .collect()
            } else {
                (0..data.events()).collect()
            }
        };
        let parent: Vec<f32> = parent_indices
            .iter()
            .map(|i| data.columns[source][*i])
            .collect();
        if unstained {
            let points: Vec<_> = crate::session::preview_indices(data.events(), 2000)
                .into_iter()
                .filter_map(|i| {
                    scatter.map(|(x, y)| [data.columns[x][i] as f64, data.columns[y][i] as f64])
                })
                .filter(|p| p.iter().all(|v| v.is_finite()))
                .collect();
            return Ok(ControlGateProposal {
                resolved_source: String::new(),
                input,
                scatter_channels,
                main,
                stain: StainProposal {
                    status: "not_applicable".into(),
                    negative: None,
                    positive: None,
                    report: Value::Null,
                    error: None,
                },
                input_events: data.events(),
                parent_events: parent.len(),
                negative_events: 0,
                positive_events: 0,
                warnings,
                transform: Transform::Linear,
                axis_bounds: [0., 1.],
                detection_bounds: None,
                preview: json!({"scatter_points":points,"histogram":null}),
                logicle: Value::Null,
                inspection_transforms: BTreeMap::new(),
            });
        }
        let mut logicle_error = None;
        let auto_logicle = match crate::auto_gate_histogram::source_auto_logicle(
            &parent,
            data.channels[source].range,
        ) {
            Ok(report) => report,
            Err(error) => {
                logicle_error = Some(error.clone());
                warnings.push(error);
                crate::auto_gate_histogram::source_auto_logicle(&[], data.channels[source].range)?
            }
        };
        warnings.extend(auto_logicle.warnings.iter().cloned());
        let transform = auto_logicle.transform.clone();
        let axis_bounds = [auto_logicle.axis_min, data.channels[source].range];
        let logicle = serde_json::to_value(&auto_logicle).map_err(|e| e.to_string())?;
        let mut inspection_transforms = BTreeMap::new();
        for name in &input.inspection_parameters {
            let channel = index(sample, name)?;
            let values: Vec<_> = parent_indices
                .iter()
                .map(|i| data.columns[channel][*i])
                .collect();
            let report = match crate::auto_gate_histogram::source_auto_logicle(
                &values,
                data.channels[channel].range,
            ) {
                Ok(report) => report,
                Err(error) => {
                    warnings.push(error);
                    crate::auto_gate_histogram::source_auto_logicle(
                        &[],
                        data.channels[channel].range,
                    )?
                }
            };
            inspection_transforms.insert(name.clone(), report.transform);
        }
        let centered = logicle_error
            .map_or_else(
                || centered_log_bounds(&parent, data.channels[source].range),
                Err,
            )
            .map(|mut bounds| {
                if auto_logicle.axis_min < 0. {
                    bounds[0] = auto_logicle.axis_min;
                }
                bounds
            });
        let mut detection_bounds = centered.as_ref().ok().copied();
        let mut stain = StainProposal {
            status: "unchanged".into(),
            negative: Some([if input.purpose.is_ordinary() { 1. } else { 10. }, 15000.]),
            positive: Some([15000., 400000.]),
            report: Value::Null,
            error: None,
        };
        if let Some(group) = existing {
            for (id, range) in [
                (&group.negative_gate_id, &mut stain.negative),
                (&group.positive_gate_id, &mut stain.positive),
            ] {
                if let Some(g) = sample
                    .gates
                    .iter()
                    .find(|g| Some(&g.id) == id.as_ref())
                    .and_then(|g| g.geometry())
                {
                    if let Shape::Range { min, max } = g.shape {
                        *range = Some([g.x_transform.inverse(min)?, g.x_transform.inverse(max)?]);
                    }
                }
            }
        }
        if small {
            stain.error =
                Some("Ten or fewer sample events: existing or initial geometry retained".into());
        } else {
            match centered.and_then(|bounds| {
                if !input.purpose.is_ordinary() {
                    let detection_transform = if auto_logicle.below_zero_value < -10_000. {
                        crate::auto_gate_histogram::source_logicle_from_below(
                            data.channels[source].range,
                            -10_000.,
                        )?
                    } else {
                        transform.clone()
                    };
                    crate::auto_gate_spectral::propose_spectral_stain_with_bounds(
                        &parent,
                        &detection_transform,
                        bounds,
                        axis_bounds,
                        input.shared_negative,
                        input.spectral_profile,
                        Some(&transform),
                    )
                    .and_then(|result| {
                        let provenance =
                            serde_json::to_value(&result).map_err(|e| e.to_string())?;
                        Ok((result.proposal, provenance))
                    })
                } else {
                    crate::auto_gate_histogram::propose_stain_with_bounds(
                        &parent,
                        &transform,
                        bounds,
                        axis_bounds,
                        input.shared_negative,
                    )
                    .map(|report| (report, Value::Null))
                }
            }) {
                Ok((report, spectral_report)) => {
                    detection_bounds = Some(report.detection_bounds);
                    if let (Some(negative), Some(positive)) = (report.negative, report.positive) {
                        stain.status = "fitted".into();
                        stain.negative = Some(negative);
                        stain.positive = Some(positive);
                    } else {
                        stain.error = report.reason.clone();
                    }
                    stain.report = serde_json::to_value(report).map_err(|e| e.to_string())?;
                    if !spectral_report.is_null() {
                        stain.report["spectral_refinement"] = spectral_report;
                    }
                }
                Err(error) => stain.error = Some(error),
            }
        }
        for report in [&main.report, &stain.report] {
            if let Some(items) = report["warnings"].as_array() {
                for warning in items.iter().filter_map(Value::as_str) {
                    if !warnings.iter().any(|s| s == warning) {
                        warnings.push(warning.into());
                    }
                }
            }
        }
        let negative_events = parent
            .iter()
            .filter(|v| {
                stain
                    .negative
                    .is_some_and(|r| (**v as f64) >= r[0] && (**v as f64) <= r[1])
            })
            .count();
        let positive_events = parent
            .iter()
            .filter(|v| {
                stain
                    .positive
                    .is_some_and(|r| (**v as f64) >= r[0] && (**v as f64) <= r[1])
            })
            .count();
        let scatter_points: Vec<[f64; 2]> = scatter
            .map(|(x, y)| {
                crate::session::preview_indices(data.events(), 2000)
                    .into_iter()
                    .filter_map(|i| {
                        let pair = [data.columns[x][i] as f64, data.columns[y][i] as f64];
                        pair.iter().all(|v| v.is_finite()).then_some(pair)
                    })
                    .collect()
            })
            .unwrap_or_default();
        let preview = json!({"scatter_points":scatter_points,"histogram":stain.report.get("histogram").cloned().unwrap_or(Value::Null)});
        Ok(ControlGateProposal {
            preview,
            logicle,
            inspection_transforms,
            resolved_source: input.source_parameter.clone(),
            input,
            scatter_channels,
            main,
            stain,
            input_events: data.events(),
            parent_events: parent.len(),
            negative_events,
            positive_events,
            warnings,
            transform,
            axis_bounds,
            detection_bounds,
        })
    }
    pub(crate) fn dispatch_control_gates(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        let input: ControlGateInput = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let proposal = self.propose_control(input)?;
        if command == "propose_control_gates" {
            return serde_json::to_value(proposal).map_err(|e| e.to_string());
        }
        self.apply_control(proposal)
    }
    // Batch planning adds new IDs only. Do not change the selected sample,
    // refresh existing scientific models or record single-tube history there.
    fn install_control_group(
        &mut self,
        i: usize,
        proposal: &ControlGateProposal,
        before: &crate::edit_history::EditSnapshot,
        refresh: bool,
    ) -> Result<ControlGateGroup, String> {
        let allocator = self.next_id;
        let result = (|| -> Result<ControlGateGroup, String> {
            let existing = proposal
                .input
                .regenerate_group_id
                .as_ref()
                .and_then(|id| {
                    self.samples[i]
                        .control_gate_groups
                        .iter()
                        .find(|g| &g.id == id)
                })
                .cloned();
            // Regenerate only the selected group's owned geometry; IDs and outside populations remain stable.
            if let Some(old) = &existing {
                if old.input.purpose != proposal.input.purpose
                    || old.input.spectral_profile != proposal.input.spectral_profile
                    || old.input.source_parameter != proposal.input.source_parameter
                    || old.input.inspection_parameters != proposal.input.inspection_parameters
                    || old.scatter_channels != proposal.scatter_channels
                {
                    return Err("Regeneration must keep the generated group's source and inspection parameters".into());
                }
            }
            let group_id = existing
                .as_ref()
                .map(|g| g.id.clone())
                .unwrap_or_else(|| self.id("cg"));
            let mut plots = self.samples[i].plots.clone();
            let mut gates = self.samples[i].gates.clone();
            let unstained = proposal.input.purpose.is_unstained();
            let source = if unstained {
                0
            } else {
                index(&self.samples[i], &proposal.resolved_source)?
            };
            let mut plot_ids = vec![];
            let mut main_id = None;
            if let Some(names) = &proposal.scatter_channels {
                let x = index(&self.samples[i], &names[0])?;
                let y = index(&self.samples[i], &names[1])?;
                let pid = existing
                    .as_ref()
                    .and_then(|g| g.plot_ids.first())
                    .cloned()
                    .unwrap_or_else(|| self.id("p"));
                let gid = existing
                    .as_ref()
                    .and_then(|g| g.main_gate_id.clone())
                    .unwrap_or_else(|| self.id("g"));
                let mut plot = plots
                    .iter()
                    .find(|p| p.id == pid)
                    .cloned()
                    .unwrap_or_else(|| {
                        PlotState::new(
                            pid.clone(),
                            "Scatter".into(),
                            settings(x, y, Transform::Linear, Transform::Linear),
                            plots.len(),
                        )
                    });
                plot.settings = settings(x, y, Transform::Linear, Transform::Linear);
                plot.kind = "density".into();
                plot.spectrum = None;
                plot.population_gate_id = None;
                plot.selected_gate_id = Some(gid.clone());
                let name = gates
                    .iter()
                    .find(|g| g.id == gid)
                    .map(|g| g.name.clone())
                    .unwrap_or_else(|| unique_name(&gates, "Main"));
                let generated = gate(
                    gid.clone(),
                    name,
                    None,
                    &plot,
                    Shape::Polygon {
                        vertices: proposal.main.raw_vertices.clone().unwrap(),
                    },
                );
                upsert_gate(&mut gates, generated);
                upsert_plot(&mut plots, plot);
                plot_ids.push(pid);
                main_id = Some(gid);
            }
            let (negative, positive, active) = if unstained {
                (
                    None,
                    None,
                    plot_ids
                        .first()
                        .cloned()
                        .ok_or("Unstained control requires a Main plot")?,
                )
            } else {
                let hist_offset = usize::from(main_id.is_some());
                let pid = existing
                    .as_ref()
                    .and_then(|g| g.plot_ids.get(hist_offset))
                    .cloned()
                    .unwrap_or_else(|| self.id("p"));
                let negative = existing
                    .as_ref()
                    .and_then(|g| g.negative_gate_id.clone())
                    .unwrap_or_else(|| self.id("g"));
                let positive = existing
                    .as_ref()
                    .and_then(|g| g.positive_gate_id.clone())
                    .unwrap_or_else(|| self.id("g"));
                let mut histogram =
                    plots
                        .iter()
                        .find(|p| p.id == pid)
                        .cloned()
                        .unwrap_or_else(|| {
                            PlotState::new(
                                pid.clone(),
                                proposal.resolved_source.clone(),
                                settings(
                                    source,
                                    source,
                                    proposal.transform.clone(),
                                    Transform::Linear,
                                ),
                                plots.len(),
                            )
                        });
                histogram.visible = true;
                histogram.settings = settings(
                    source,
                    source,
                    proposal.transform.clone(),
                    Transform::Linear,
                );
                histogram.kind = "histogram".into();
                histogram.spectrum = None;
                histogram.population_gate_id = main_id.clone();
                histogram.selected_gate_id = Some(positive.clone());
                for (id, name, raw) in [
                    (
                        &negative,
                        "Negative",
                        proposal
                            .stain
                            .negative
                            .ok_or("Missing stained control negative bounds")?,
                    ),
                    (
                        &positive,
                        "Positive",
                        proposal
                            .stain
                            .positive
                            .ok_or("Missing stained control positive bounds")?,
                    ),
                ] {
                    let name = gates
                        .iter()
                        .find(|g| &g.id == id)
                        .map(|g| g.name.clone())
                        .unwrap_or_else(|| unique_name(&gates, name));
                    let shape = Shape::Range {
                        min: proposal.transform.forward(raw[0])?,
                        max: proposal.transform.forward(raw[1])?,
                    };
                    upsert_gate(
                        &mut gates,
                        gate(id.clone(), name, main_id.clone(), &histogram, shape),
                    );
                }
                let active = pid.clone();
                upsert_plot(&mut plots, histogram);
                plot_ids.push(pid);
                (Some(negative), Some(positive), active)
            };
            for parameter in proposal
                .input
                .inspection_parameters
                .iter()
                .filter(|_| !unstained)
            {
                let inspection_source = existing
                    .as_ref()
                    .and_then(|g| g.inspection_source_parameter.as_ref())
                    .unwrap_or(&proposal.resolved_source);
                if parameter == inspection_source {
                    continue;
                }
                let target = index(&self.samples[i], parameter)?;
                let offset = plot_ids.len();
                let pid = existing
                    .as_ref()
                    .and_then(|g| g.plot_ids.get(offset))
                    .cloned()
                    .unwrap_or_else(|| self.id("p"));
                let mut plot = plots
                    .iter()
                    .find(|p| p.id == pid)
                    .cloned()
                    .unwrap_or_else(|| {
                        PlotState::new(
                            pid.clone(),
                            format!("{} / {parameter}", proposal.resolved_source),
                            settings(
                                source,
                                target,
                                proposal.transform.clone(),
                                proposal.inspection_transforms[parameter].clone(),
                            ),
                            plots.len(),
                        )
                    });
                if existing
                    .as_ref()
                    .is_none_or(|g| g.inspection_source_parameter.is_none())
                {
                    plot.kind = "density".into();
                    plot.spectrum = None;
                    plot.settings = settings(
                        source,
                        target,
                        proposal.transform.clone(),
                        proposal.inspection_transforms[parameter].clone(),
                    );
                }
                plot.population_gate_id = main_id.clone();
                upsert_plot(&mut plots, plot);
                plot_ids.push(pid);
            }
            // Keep legacy plot_ids offsets stable: append the Spectrum identity to provenance,
            // but insert its display order after the stain histogram (or Main for unstained).
            let spectrum_plot_id = if !proposal.input.purpose.is_ordinary() {
                let pid = existing
                    .as_ref()
                    .and_then(|g| g.spectrum_plot_id.clone())
                    .unwrap_or_else(|| self.id("p"));
                let family = if unstained {
                    if proposal.input.mode == MeasurementMode::Height {
                        crate::spectrum_plot::SpectrumFamily::Height
                    } else {
                        crate::spectrum_plot::SpectrumFamily::Area
                    }
                } else if proposal
                    .resolved_source
                    .to_ascii_uppercase()
                    .ends_with("-H")
                {
                    crate::spectrum_plot::SpectrumFamily::Height
                } else {
                    crate::spectrum_plot::SpectrumFamily::Area
                };
                let mut config = crate::spectrum_plot::SpectrumSettings::for_family(
                    self.samples[i].base_data(),
                    family,
                )?;
                if !unstained {
                    config.markers = Some(crate::spectrum_plot::SpectrumMarkers {
                        emission_detector: proposal.resolved_source.clone(),
                        negative_gate_id: negative.clone(),
                        positive_gate_id: positive.clone(),
                    });
                }
                let mut plot = plots
                    .iter()
                    .find(|p| p.id == pid)
                    .cloned()
                    .unwrap_or_else(|| {
                        PlotState::new(
                            pid.clone(),
                            "Spectrum".into(),
                            settings(0, 0, Transform::Linear, Transform::Linear),
                            plots.len(),
                        )
                    });
                // Explicit regeneration recomputes default axes and reattaches authoritative ranges.
                plot.kind = "spectrum".into();
                plot.spectrum = Some(config);
                plot.population_gate_id = positive.clone().or_else(|| main_id.clone());
                plot.selected_gate_id = None;
                plot.visible = true;
                let new_plot = !plots.iter().any(|p| p.id == pid);
                upsert_plot(&mut plots, plot);
                if new_plot {
                    let anchor = if unstained {
                        plot_ids.first()
                    } else {
                        plot_ids.get(usize::from(main_id.is_some()))
                    };
                    if let Some(anchor) = anchor {
                        let after = plots.iter().find(|p| &p.id == anchor).unwrap().order + 1;
                        for p in &mut plots {
                            if p.id != pid && p.order >= after {
                                p.order += 1;
                            }
                        }
                        plots.iter_mut().find(|p| p.id == pid).unwrap().order = after;
                        plots.sort_by_key(|p| p.order);
                    }
                }
                plot_ids.push(pid.clone());
                Some(pid)
            } else {
                None
            };
            crate::spectrum_plot::validate_raw(&self.samples[i], &plots)?;
            plots::synchronize_dynamic(&mut gates, &plots)?;
            plots::validate_metadata(self.samples[i].data(), &gates, &plots, Some(&active))?;
            let mut input = proposal.input.clone();
            input.regenerate_group_id = None;
            let group = ControlGateGroup {
                id: group_id,
                input,
                generator_version: if proposal.input.purpose.is_ordinary() {
                    GENERATOR_VERSION
                } else {
                    SPECTRAL_GENERATOR_VERSION
                }
                .into(),
                source_parameter: proposal.resolved_source.clone(),
                inspection_source_parameter: existing
                    .as_ref()
                    .and_then(|g| g.inspection_source_parameter.clone()),
                scatter_channels: proposal.scatter_channels.clone(),
                plot_ids,
                spectrum_plot_id,
                main_gate_id: main_id.clone(),
                negative_gate_id: negative.clone(),
                positive_gate_id: positive.clone(),
                raw_geometry: RawControlGeometry {
                    main: proposal.main.raw_vertices.clone(),
                    negative: proposal.stain.negative,
                    positive: proposal.stain.positive,
                },
                manual_gate_ids: vec![],
                auto_snap_gate_ids: main_id
                    .into_iter()
                    .chain(negative)
                    .chain(positive)
                    .collect(),
                report: serde_json::to_value(&proposal).map_err(|e| e.to_string())?,
            };
            let s = &mut self.samples[i];
            s.plots = plots;
            s.gates = gates;
            s.active_plot_id = Some(active);
            s.control_gate_groups.retain(|g| g.id != group.id);
            s.control_gate_groups.push(group.clone());
            s.sync_active_plot_aliases();
            if refresh {
                self.refresh_auto_after_metadata(before)?;
            }
            Ok(group)
        })();
        if result.is_err() {
            before.restore_metadata(&mut self.samples[i]);
            self.next_id = allocator;
        }
        result
    }
    fn apply_control(&mut self, proposal: ControlGateProposal) -> Result<Value, String> {
        let i = self
            .samples
            .iter()
            .position(|s| s.id == proposal.input.sample_id)
            .unwrap();
        let before = crate::edit_history::EditSnapshot::capture(&self.samples[i]);
        let group = self.install_control_group(i, &proposal, &before, true)?;
        self.select_edit_sample(Some(proposal.input.sample_id.clone()));
        self.record_edit(before, "apply_control_gates", false);
        let masks = self.samples[i].masks()?;
        let count = |id: &str| {
            self.samples[i]
                .gates
                .iter()
                .position(|g| g.id == id)
                .map(|j| {
                    masks[j]
                        .as_slice()
                        .map(|m| m.iter().filter(|v| **v).count())
                })
                .transpose()
                .map(|n| n.unwrap_or(0))
        };
        let negative_events = group
            .negative_gate_id
            .as_deref()
            .map(count)
            .transpose()?
            .unwrap_or(0);
        let positive_events = group
            .positive_gate_id
            .as_deref()
            .map(count)
            .transpose()?
            .unwrap_or(0);
        let mut view = self.view()?;
        view["generated_control_gates"] = json!({"purpose":group.input.purpose,"group_id":group.id,"sample_id":proposal.input.sample_id,"main_gate_id":group.main_gate_id,"negative_gate_id":group.negative_gate_id,"positive_gate_id":group.positive_gate_id,"plot_ids":group.plot_ids,"source_parameter":group.source_parameter,"negative_events":negative_events,"positive_events":positive_events});
        Ok(view)
    }
}
fn upsert_plot(plots: &mut Vec<PlotState>, plot: PlotState) {
    if let Some(old) = plots.iter_mut().find(|p| p.id == plot.id) {
        *old = plot
    } else {
        plots.push(plot)
    }
}
fn upsert_gate(gates: &mut Vec<Gate>, gate: Gate) {
    if let Some(old) = gates.iter_mut().find(|g| g.id == gate.id) {
        *old = gate
    } else {
        gates.push(gate)
    }
}

/// Invalid/deleted memberships detach provenance; undo restores it with the geometry.
pub(crate) fn reconcile_groups(sample: &mut Sample, before: &[Gate]) {
    for group in &mut sample.control_gate_groups {
        // Removing Main resets child plot populations but does not remove the
        // control scatter/stain roles or the surviving standard gates.
        if group
            .main_gate_id
            .as_ref()
            .is_some_and(|id| !sample.gates.iter().any(|g| &g.id == id))
        {
            group.main_gate_id = None;
            group.raw_geometry.main = None;
        }
        // Inspection plots are ordinary plots. Their removal must not detach
        // the independently protected control plots and gate identities.
        let start = group.stain_plot_index() + usize::from(!group.input.purpose.is_unstained());
        let source = group
            .inspection_source_parameter
            .as_ref()
            .unwrap_or(&group.source_parameter);
        let inspections: Vec<_> = group
            .input
            .inspection_parameters
            .iter()
            .filter(|name| *name != source)
            .cloned()
            .collect();
        let removed: HashSet<_> = inspections
            .iter()
            .enumerate()
            .filter_map(|(offset, name)| {
                group
                    .plot_ids
                    .get(start + offset)
                    .filter(|id| !sample.plots.iter().any(|p| &p.id == *id))
                    .map(|_| name.clone())
            })
            .collect();
        group
            .input
            .inspection_parameters
            .retain(|name| !removed.contains(name));
        if !removed.is_empty() && inspections.iter().all(|name| removed.contains(name)) {
            // No inspection remains to own the retained pre-emission axis.
            // Also discard the optional self-channel entry, which creates no
            // plot and would otherwise become a new inspection on reopening.
            group.input.inspection_parameters.clear();
            group.inspection_source_parameter = None;
        }
        group
            .plot_ids
            .retain(|id| sample.plots.iter().any(|p| &p.id == id));
        let gates: HashSet<_> = group.gate_ids().into_iter().map(str::to_owned).collect();
        group.manual_gate_ids.retain(|id| gates.contains(id));
        group.auto_snap_gate_ids.retain(|id| gates.contains(id));
        if group.spectrum_plot_id.as_ref().is_some_and(|id| {
            !sample
                .plots
                .iter()
                .any(|p| &p.id == id && p.kind == "spectrum")
        }) {
            if let Some(id) = group.spectrum_plot_id.take() {
                group.plot_ids.retain(|p| p != &id);
            }
        }
    }
    sample.control_gate_groups.retain(|group| {
        group
            .plot_ids
            .iter()
            .all(|id| sample.plots.iter().any(|p| &p.id == id))
            && group
                .gate_ids()
                .iter()
                .all(|id| sample.gates.iter().any(|g| g.id == *id))
    });
    for group in &mut sample.control_gate_groups {
        for id in group
            .gate_ids()
            .into_iter()
            .map(str::to_owned)
            .collect::<Vec<_>>()
        {
            let old = before.iter().find(|g| g.id == id);
            let new = sample.gates.iter().find(|g| g.id == id);
            if matches!((old,new),(Some(a),Some(b)) if a.definition!=b.definition||a.parent_id!=b.parent_id)
            {
                if !group.manual_gate_ids.contains(&id) {
                    group.manual_gate_ids.push(id.clone());
                }
                group.auto_snap_gate_ids.retain(|g| g != &id);
            }
        }
    }
}
pub(crate) fn validate_groups(sample: &Sample) -> Result<(), String> {
    validate_group_metadata(
        sample,
        &sample.control_gate_groups,
        &sample.plots,
        &sample.gates,
    )
}
pub(crate) fn validate_group_metadata(
    sample: &Sample,
    groups: &[ControlGateGroup],
    plots: &[PlotState],
    gates: &[Gate],
) -> Result<(), String> {
    let mut ids = HashSet::new();
    let mut owned_plots = HashSet::new();
    let mut owned_gates = HashSet::new();
    for group in groups {
        if group.id.is_empty()
            || !ids.insert(&group.id)
            || group.generator_version
                != if group.input.purpose.is_ordinary() {
                    GENERATOR_VERSION
                } else {
                    SPECTRAL_GENERATOR_VERSION
                }
            || group.input.sample_id != sample.id
            || group.input.regenerate_group_id.is_some()
            || group.input.source_parameter != group.source_parameter
        {
            return Err("Invalid generated control-gate provenance".into());
        }
        let unstained = group.input.purpose.is_unstained();
        if let Some(name) = &group.inspection_source_parameter {
            if group.input.purpose != ControlGatePurpose::SpectralStain
                || group.input.inspection_parameters.is_empty()
                || index(sample, name)? >= sample.original.channels.len()
            {
                return Err("Invalid retained raw inspection source".into());
            }
        }
        if (group.input.purpose.is_ordinary()
            && !generic_spectral_profile(&group.input.spectral_profile))
            || (unstained && !group.input.inspection_parameters.is_empty())
        {
            return Err(
                "Control-gate purpose and source/profile selection are inconsistent".into(),
            );
        }
        let mut inspection_names = HashSet::new();
        for name in &group.input.inspection_parameters {
            if !inspection_names.insert(name) {
                return Err("Inspection parameters must be unique".into());
            }
            let channel = index(sample, name)?;
            if !group.input.purpose.is_ordinary() && channel >= sample.original.channels.len() {
                return Err(
                    "Spectral control gate inspections require raw detector parameters".into(),
                );
            }
        }
        if !unstained
            && !group.input.purpose.is_ordinary()
            && index(sample, &group.source_parameter)? >= sample.original.channels.len()
        {
            return Err("Spectral control gates require raw detector parameters".into());
        }
        if unstained {
            if !group.source_parameter.is_empty()
                || group.scatter_channels.is_none()
                || group.negative_gate_id.is_some()
                || group.positive_gate_id.is_some()
                || group.raw_geometry.negative.is_some()
                || group.raw_geometry.positive.is_some()
            {
                return Err(
                    "Unstained control groups require Main without positive or negative gates"
                        .into(),
                );
            }
        } else {
            index(sample, &group.source_parameter)?;
            if group.negative_gate_id.is_none()
                || group.positive_gate_id.is_none()
                || group.raw_geometry.negative.is_none()
                || group.raw_geometry.positive.is_none()
            {
                return Err(
                    "Stained control groups require both positive and negative gates".into(),
                );
            }
        }
        if let Some(id) = &group.spectrum_plot_id {
            if group.input.purpose.is_ordinary()
                || group.plot_ids.last() != Some(id)
                || !plots.iter().any(|p| &p.id == id && p.kind == "spectrum")
            {
                return Err("Invalid generated Spectrum membership".into());
            }
        }
        let expected = usize::from(group.spectrum_plot_id.is_some())
            + usize::from(!unstained)
            + group.stain_plot_index()
            + group
                .input
                .inspection_parameters
                .iter()
                .filter(|p| {
                    !unstained
                        && *p
                            != group
                                .inspection_source_parameter
                                .as_ref()
                                .unwrap_or(&group.source_parameter)
                })
                .count();
        if group.plot_ids.len() != expected
            || (group.main_gate_id.is_some() && group.scatter_channels.is_none())
            || (group.raw_geometry.main.is_some() && group.main_gate_id.is_none())
            || (group.main_gate_id.as_ref().is_some_and(|id| {
                group.raw_geometry.main.is_none() && !group.manual_gate_ids.contains(id)
            }))
        {
            return Err("Invalid generated control-gate membership".into());
        }
        for id in &group.plot_ids {
            if !owned_plots.insert(id) || !plots.iter().any(|p| &p.id == id) {
                return Err("Invalid generated control-gate membership".into());
            }
        }
        for id in group.gate_ids() {
            if !owned_gates.insert(id)
                || !gates.iter().any(|g| g.id == id && g.geometry().is_some())
            {
                return Err("Invalid generated control-gate membership".into());
            }
        }
        let all = group.gate_ids();
        let mut flags = HashSet::new();
        for id in group
            .manual_gate_ids
            .iter()
            .chain(&group.auto_snap_gate_ids)
        {
            if !all.contains(&id.as_str()) || !flags.insert(id) {
                return Err("Invalid generated control-gate manual flags".into());
            }
        }
        if flags.len() != all.len() {
            return Err("Invalid generated control-gate manual flags".into());
        }
        if let Some(vertices) = &group.raw_geometry.main {
            Shape::Polygon {
                vertices: vertices.clone(),
            }
            .validate()?;
        }
        for [min, max] in [group.raw_geometry.negative, group.raw_geometry.positive]
            .into_iter()
            .flatten()
        {
            Shape::Range { min, max }.validate()?;
        }
    }
    Ok(())
}

/// Source-derived 1024-bin logarithmic head/tail estimate (2% each), then raw-width expansion.
/// Degenerate/nonfinite inputs are explicit failures rather than relying on CLR casts.
pub(crate) fn centered_log_bounds(values: &[f32], range: f64) -> Result<[f64; 2], String> {
    if values.is_empty()
        || values.iter().any(|v| !v.is_finite())
        || !range.is_finite()
        || range <= 1.
    {
        return Err("Control histogram autoscale requires finite nonempty values and a positive channel range".into());
    }
    let mut low = values.iter().copied().fold(f32::INFINITY, f32::min) as f64;
    let mut high = values.iter().copied().fold(f32::NEG_INFINITY, f32::max) as f64;
    let mut head = values.len() as f64 * 0.02;
    let tail = head;
    let mut below = 1.;
    if low < 1. {
        let mut negative: Vec<_> = values.iter().copied().filter(|v| *v < 1.).collect();
        negative.sort_by(f32::total_cmp);
        if head < (negative.len() as f64) {
            below = negative[head as usize] as f64;
        } else {
            head -= negative.len() as f64;
        }
    }
    low = low.max(1.);
    high = high.max(1.);
    let lo = low.log10();
    let hi = high.log10();
    if hi <= lo {
        return Err("Control histogram autoscale has a degenerate range".into());
    }
    let mut counts = [0usize; 1024];
    for v in values.iter().filter(|v| **v > 0.) {
        let bin = (((*v as f64).log10() - lo) * 1023. / (hi - lo)).trunc();
        if (0. ..1024.).contains(&bin) {
            counts[bin as usize] += 1;
        }
    }
    let position = |count: f64, reverse: bool| {
        let mut sum = 0usize;
        let mut result = 0;
        for k in 0..1024 {
            let j = if reverse { 1023 - k } else { k };
            sum += counts[j];
            if sum as f64 >= count {
                result = if sum as f64 == count {
                    j
                } else if reverse {
                    (j + 1).min(1023)
                } else {
                    j.saturating_sub(1)
                };
                break;
            }
        }
        result
    };
    let mut first = 10_f64.powf(lo + (hi - lo) / 1023. * position(head, false) as f64);
    let last = 10_f64.powf(lo + (hi - lo) / 1023. * position(tail, true) as f64);
    if below < 1. {
        first = below;
    }
    let width = last - first;
    let bounds = [(first - width).max(1.), (last + width).min(range)];
    if bounds[0] >= bounds[1] {
        return Err("Control histogram autoscale has a degenerate range".into());
    }
    Ok(bounds)
}
