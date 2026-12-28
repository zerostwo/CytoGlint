//! Persistent raw-control reference generation and automatic/manual population updates.
use crate::background_selection::BackgroundSelection;
use crate::{
    auto_compensation::CenterMethod,
    auto_compensation_live::FitStatus,
    auto_compensation_session::{channel, raw_population_allow_empty, NegativeSelection},
    compensation::{paired_bases, BackgroundAddback, CompensationState, SpectralBackground},
    compensation_session::CompensationSnapshot,
    event_unmix::EventWeightModel,
    model::Channel,
    reference_spectrum::{calculate_reference_spectrum, Normalization},
    session::{Sample, Session},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
fn median() -> CenterMethod {
    CenterMethod::Median
}
fn enabled() -> bool {
    true
}
fn family(name: &str) -> Option<&'static str> {
    if name.ends_with("-H") {
        Some("-H")
    } else if name.ends_with("-A") {
        Some("-A")
    } else {
        None
    }
}
fn dye_name(name: &str) -> Option<&str> {
    name.strip_suffix("-H").or_else(|| name.strip_suffix("-A"))
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub enum ReferenceNormalization {
    #[default]
    DataPeak,
    Detector {
        detector: String,
    },
}
/// Missing mode in legacy projects means an explicit gate, never an implicit fallback.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NegativePopulationMode {
    #[default]
    Gate,
    AllEvents,
    Automatic,
}
impl NegativePopulationMode {
    pub(crate) fn is_gate(&self) -> bool {
        *self == Self::Gate
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReferenceNegativeSelection {
    pub sample_id: String,
    // deserialize_with makes the nullable field required: omitted is not All Events.
    #[serde(deserialize_with = "required_gate_id")]
    pub gate_id: Option<String>,
    #[serde(default, skip_serializing_if = "NegativePopulationMode::is_gate")]
    pub mode: NegativePopulationMode,
}
fn required_gate_id<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Option::<String>::deserialize(d)
}
impl ReferenceNegativeSelection {
    fn validate(&self) -> Result<(), String> {
        if self.sample_id.is_empty()
            || match self.mode {
                NegativePopulationMode::Gate => {
                    self.gate_id.as_ref().is_none_or(|id| id.is_empty())
                }
                _ => self.gate_id.is_some(),
            }
        {
            return Err("Reference negative mode and gate selection disagree".into());
        }
        Ok(())
    }
    pub(crate) fn resolved_gate<'a>(
        &'a self,
        sample: &'a Sample,
        positive_sample_id: &str,
    ) -> Result<Option<&'a str>, String> {
        self.validate()?;
        match self.mode {
            NegativePopulationMode::AllEvents => Ok(None),
            NegativePopulationMode::Gate => Ok(self.gate_id.as_deref()),
            NegativePopulationMode::Automatic => {
                let gate = if sample.id == positive_sample_id {
                    sample
                        .gates
                        .iter()
                        .find(|g| g.name == "Negative")
                        .map(|g| g.id.as_str())
                } else {
                    crate::negative_binding::control_main(sample)
                };
                gate.map(Some)
                    .ok_or_else(|| "Automatic reference negative population is unavailable".into())
            }
        }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReferenceControl {
    pub source: Channel,
    pub sample_id: String,
    pub positive_gate_id: String,
    pub negative: ReferenceNegativeSelection,
    #[serde(default)]
    pub quality_channel: Option<String>,
    #[serde(default)]
    pub normalization: ReferenceNormalization,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AutofluorescenceControl {
    pub source: Channel,
    pub sample_id: String,
    pub positive_gate_id: String,
    #[serde(default)]
    pub negative: Option<NegativeSelection>,
    #[serde(default = "enabled")]
    pub enabled: bool,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReferenceInput {
    #[serde(default)]
    pub paired: bool,
    pub target_sample_id: String,
    pub detectors: Vec<String>,
    pub controls: Vec<ReferenceControl>,
    #[serde(default = "median")]
    pub statistic: CenterMethod,
    #[serde(default = "enabled")]
    pub auto_update: bool,
    #[serde(default = "enabled")]
    pub background_enabled: bool,
    #[serde(default)]
    pub background: Option<BackgroundSelection>,
    #[serde(default)]
    pub autofluorescence: Vec<AutofluorescenceControl>,
    #[serde(default)]
    pub active_unstained_sample_id: Option<String>,
}
impl ReferenceInput {
    fn detectors_for(&self, source: &Channel) -> Vec<&String> {
        self.detectors
            .iter()
            .filter(|d| !self.paired || family(d) == family(&source.name))
            .collect()
    }
    pub(crate) fn unstained_owner(&self) -> Option<&str> {
        self.active_unstained_sample_id
            .as_deref()
            .or_else(|| self.background.as_ref().map(|b| b.sample_id.as_str()))
    }
    fn af_active(&self, af: &AutofluorescenceControl) -> bool {
        af.enabled && self.unstained_owner() == Some(af.sample_id.as_str())
    }
    fn active_af(&self) -> impl Iterator<Item = &AutofluorescenceControl> {
        self.autofluorescence.iter().filter(|af| self.af_active(af))
    }
    pub(crate) fn active_sources(&self) -> Vec<&Channel> {
        self.controls
            .iter()
            .map(|c| &c.source)
            .chain(self.active_af().map(|c| &c.source))
            .collect()
    }
    fn effective_background(&self) -> Option<&BackgroundSelection> {
        self.background.as_ref().filter(|b| {
            self.background_enabled
                && self.unstained_owner() == Some(b.sample_id.as_str())
                && if self.paired {
                    self.active_sources().iter().any(|source| {
                        !self
                            .active_af()
                            .any(|af| family(&af.source.name) == family(&source.name))
                    })
                } else {
                    self.active_af().next().is_none()
                }
        })
    }
    pub(crate) fn population_dependencies(&self) -> Vec<(&str, &str)> {
        let mut result = vec![];
        for c in &self.controls {
            result.push((c.sample_id.as_str(), c.positive_gate_id.as_str()));
            if let Some(id) = c.negative.gate_id.as_deref() {
                result.push((c.negative.sample_id.as_str(), id));
            }
        }
        for af in self.active_af() {
            result.push((af.sample_id.as_str(), af.positive_gate_id.as_str()));
            if let Some(n) = &af.negative {
                result.push((n.sample_id.as_str(), n.gate_id.as_str()));
            }
        }
        if let Some(b) = self.effective_background() {
            if let Some(id) = b.gate_id.as_deref() {
                result.push((b.sample_id.as_str(), id));
            }
        }
        result
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReferenceSolver {
    pub method: String,
    #[serde(default)]
    pub weights: Option<Vec<f64>>,
    #[serde(default)]
    pub event_weight_models: Option<Vec<Option<EventWeightModel>>>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReferenceMatrix {
    pub detector_names: Vec<String>,
    pub source_names: Vec<String>,
    pub matrix: Vec<Vec<f64>>,
    #[serde(default)]
    pub spectral_background: Option<SpectralBackground>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReferenceSetup {
    #[serde(default)]
    pub detached_from_specimen: bool,
    pub input: ReferenceInput,
    pub automatic_reference: Option<ReferenceMatrix>,
    pub solver: ReferenceSolver,
    pub status: FitStatus,
    pub error: Option<String>,
    pub report: Value,
    #[serde(default)]
    pub needs_update: bool,
    #[serde(default)]
    pub pending_empty: bool,
    #[serde(skip)]
    pub(crate) refresh_requested: bool,
    #[serde(skip)]
    pub(crate) rebuild_only: bool,
}
impl ReferenceSetup {
    pub(crate) fn population_dependencies<'a>(
        &'a self,
        session: &'a Session,
    ) -> Vec<(&'a str, &'a str)> {
        let mut dependencies = self.input.population_dependencies();
        for control in &self.input.controls {
            if control.negative.mode == NegativePopulationMode::Automatic {
                if let Some(sample) = session
                    .samples
                    .iter()
                    .find(|s| s.id == control.negative.sample_id)
                {
                    if let Ok(Some(id)) = control.negative.resolved_gate(sample, &control.sample_id)
                    {
                        dependencies.push((sample.id.as_str(), id));
                    }
                }
            }
        }
        // A configured AF can fail to yield a spectrum. In that case the report
        // describes the background actually used (or attempted), which must
        // continue to trigger refreshes even though the AF is still enabled.
        fn uses_background(report: &Value) -> bool {
            let background = &report["background"];
            (background["enabled"] == true
                && background["selection"].is_object()
                && !matches!(
                    background["reason"].as_str(),
                    Some("autofluorescence" | "inactive_unstained" | "disabled" | "not_selected")
                ))
                || report["basis_reports"].as_array().is_some_and(|reports| {
                    reports
                        .iter()
                        .any(|entry| uses_background(&entry["report"]))
                })
        }
        if uses_background(&self.report) {
            if let Some(background) = self.input.background.as_ref() {
                if let Some(sample) = session
                    .samples
                    .iter()
                    .find(|s| s.id == background.sample_id)
                {
                    if let Ok(Some(gate)) = background.resolved_gate(sample) {
                        let dependency = (background.sample_id.as_str(), gate);
                        if !dependencies.contains(&dependency) {
                            dependencies.push(dependency);
                        }
                    }
                }
            }
        }
        dependencies
    }
}
struct Calculation {
    /// A completed fit with zero usable sources, never a structural/solver error.
    empty: bool,
    baseline: Option<ReferenceMatrix>,
    report: Value,
    error: Option<String>,
}
fn spectral(model: &CompensationState) -> bool {
    matches!(model.method.as_str(), "ls" | "wls" | "wls_event")
}
fn values(sample: &Sample, mask: &[bool], name: &str) -> Result<Vec<f32>, String> {
    let index = channel(sample, name)?;
    Ok(sample.base_data().columns[index]
        .iter()
        .zip(mask)
        .filter_map(|(v, keep)| keep.then_some(*v))
        .collect())
}

fn remap_solver(
    model: &CompensationState,
    sample: &Sample,
    detectors: &[String],
) -> Result<ReferenceSolver, String> {
    if !spectral(model) {
        return Err("Reference generation requires a spectral unmixing solver".into());
    }
    let rows = detectors
        .iter()
        .map(|name| {
            let original = channel(sample, name)?;
            model
                .channels
                .iter()
                .position(|i| *i == original)
                .ok_or_else(|| {
                    "Reference detector identities do not match the applied solver".to_string()
                })
        })
        .collect::<Result<Vec<_>, _>>()?;
    if rows.len() != model.channels.len() {
        return Err("Reference detector identities do not match the applied solver".into());
    }
    Ok(ReferenceSolver {
        method: model.method.clone(),
        weights: model
            .weights
            .as_ref()
            .map(|v| rows.iter().map(|i| v[*i]).collect()),
        event_weight_models: model
            .event_weight_models
            .as_ref()
            .map(|v| rows.iter().map(|i| v[*i].clone()).collect()),
    })
}
fn compatible(
    model: &CompensationState,
    sample: &Sample,
    input: &ReferenceInput,
    pending: bool,
) -> bool {
    spectral(model)
        && input.paired == model.spectral_bases.is_some()
        && (!input.paired
            || model.source_channels.as_ref().is_some_and(|sources| {
                let names = model
                    .channels
                    .iter()
                    .filter_map(|i| sample.base_data().channels.get(*i).map(|c| c.name.clone()))
                    .collect::<Vec<_>>();
                paired_bases(&names, sources).is_ok_and(|expected| {
                    model.spectral_bases.as_ref().is_some_and(|actual| {
                        actual.len() == expected.len()
                            && expected.iter().all(|e| {
                                actual.iter().any(|a| {
                                    a.basis == e.basis
                                        && a.detector_indices.len() == e.detector_indices.len()
                                        && a.source_indices.len() == e.source_indices.len()
                                        && e.detector_indices
                                            .iter()
                                            .all(|i| a.detector_indices.contains(i))
                                        && e.source_indices
                                            .iter()
                                            .all(|i| a.source_indices.contains(i))
                                })
                            })
                    })
                })
            }))
        && model.channels.len() == input.detectors.len()
        && input
            .detectors
            .iter()
            .all(|name| channel(sample, name).is_ok_and(|i| model.channels.contains(&i)))
        && model.source_channels.as_ref().is_some_and(|out| {
            !out.is_empty()
                && out
                    .iter()
                    .all(|c| pending || input.active_sources().iter().any(|s| s.name == c.name))
        })
}
/// Compare population fitting evidence, not the assembled model preview. Its
/// residual can legitimately change independently of the source fit. Paired
/// reports carry the same distinction inside each named basis report.
fn reference_fit_report(mut report: Value) -> Value {
    if let Some(object) = report.as_object_mut() {
        object.remove("model");
        if let Some(reports) = object
            .get_mut("basis_reports")
            .and_then(Value::as_array_mut)
        {
            for entry in reports {
                if let Some(nested) = entry.get_mut("report") {
                    *nested = reference_fit_report(nested.take());
                }
            }
        }
    }
    report
}

pub(crate) fn sync_reference_solver(
    snapshot: &mut CompensationSnapshot,
    sample: &Sample,
) -> Result<(), String> {
    let model = snapshot.reference_model().cloned();
    if let (Some(plan), Some(model)) = (snapshot.reference.as_mut(), model.as_ref()) {
        if compatible(model, sample, &plan.input, plan.needs_update) {
            plan.solver = remap_solver(model, sample, &plan.input.detectors)?;
            fn update_report_solver(report: &mut Value, solver: &ReferenceSolver) {
                if let Some(model) = report.get_mut("model").and_then(Value::as_object_mut) {
                    model.insert("method".into(), json!(solver.method));
                    model.insert("weights".into(), json!(solver.weights));
                    model.insert(
                        "event_weight_models".into(),
                        json!(solver.event_weight_models),
                    );
                }
            }
            update_report_solver(&mut plan.report, &plan.solver);
            // The combined detector count cannot determine either family's LS fallback.
            // Refresh each nested report with its own detector/source counts.
            if plan.input.paired {
                if let Some(reports) = plan
                    .report
                    .get_mut("basis_reports")
                    .and_then(Value::as_array_mut)
                {
                    for entry in reports {
                        let report = &mut entry["report"];
                        let n = report["detectors"].as_array().map_or(0, Vec::len);
                        let k = report["sources"].as_array().map_or(0, Vec::len);
                        let rows = report["detectors"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(|name| {
                                name.as_str().and_then(|name| {
                                    plan.input.detectors.iter().position(|d| d == name)
                                })
                            })
                            .collect::<Vec<_>>();
                        let local_solver = ReferenceSolver {
                            method: plan.solver.method.clone(),
                            weights: plan
                                .solver
                                .weights
                                .as_ref()
                                .map(|w| rows.iter().map(|i| w[*i]).collect()),
                            event_weight_models: plan
                                .solver
                                .event_weight_models
                                .as_ref()
                                .map(|w| rows.iter().map(|i| w[*i].clone()).collect()),
                        };
                        update_report_solver(report, &local_solver);
                        if let Ok(Some(bg)) = serde_json::from_value::<Option<SpectralBackground>>(
                            report["model"]["spectral_background"].clone(),
                        ) {
                            report["background"]["output_addback"] =
                                json!(bg.output_addback(&plan.solver.method, k)?);
                        }
                        if report["background"].is_object() {
                            report["background"]["effective_solver"] =
                                json!(if plan.solver.method == "wls_event" && n == k {
                                    "ls"
                                } else {
                                    &plan.solver.method
                                });
                        }
                    }
                }
                return Ok(());
            }
            if let Some(background) = plan
                .automatic_reference
                .as_ref()
                .and_then(|b| b.spectral_background.as_ref())
            {
                if let Some(report) = plan
                    .report
                    .get_mut("background")
                    .and_then(Value::as_object_mut)
                {
                    report.insert(
                        "output_addback".into(),
                        json!(background.output_addback(
                            &plan.solver.method,
                            plan.automatic_reference
                                .as_ref()
                                .map_or(0, |reference| reference.source_names.len())
                        )?),
                    );
                    report.insert(
                        "effective_solver".into(),
                        json!(if plan.solver.method == "wls_event"
                            && plan.input.detectors.len()
                                == plan
                                    .automatic_reference
                                    .as_ref()
                                    .map_or(0, |reference| reference.source_names.len())
                        {
                            "ls"
                        } else {
                            plan.solver.method.as_str()
                        }),
                    );
                }
            }
        }
    }
    Ok(())
}
impl Session {
    fn reference_sample(&self, id: &str) -> Result<&Sample, String> {
        self.samples
            .iter()
            .find(|s| s.id == id)
            .ok_or_else(|| "Reference control or target sample does not exist".into())
    }
    pub(crate) fn validate_reference_input(
        &self,
        plan: &ReferenceSetup,
        allow_missing: bool,
    ) -> Result<(), String> {
        let input = &plan.input;
        let target = self.reference_sample(&input.target_sample_id)?;
        if target.is_only_unmixed() {
            return Err(
                "Only-unmixed input has no detector observations for reference replacement".into(),
            );
        }
        if input.active_unstained_sample_id.as_ref().is_some_and(|id| {
            id.trim().is_empty() || !self.samples.iter().any(|sample| &sample.id == id)
        }) {
            return Err("Active unstained sample does not exist".into());
        }

        if input.detectors.is_empty()
            || input.detectors.len() > 1024
            || (!allow_missing && input.active_sources().is_empty())
            || input.active_sources().len() > input.detectors.len()
        {
            return Err(
                "Reference setup requires 1..=1024 detectors and no more sources than detectors"
                    .into(),
            );
        }
        let mut detectors = HashSet::new();
        for name in &input.detectors {
            if !detectors.insert(name) {
                return Err("Reference detector names must be unique".into());
            }
            channel(target, name)?;
        }
        let mut names = HashSet::new();
        for source in input
            .controls
            .iter()
            .map(|c| &c.source)
            .chain(input.autofluorescence.iter().map(|c| &c.source))
        {
            if source.name.trim().is_empty()
                || !source.range.is_finite()
                || source.range <= 0.
                || !names.insert(source.name.as_str())
                || target
                    .base_data()
                    .channels
                    .iter()
                    .any(|c| c.name == source.name)
            {
                return Err("Reference source names and ranges must be valid, unique and distinct from raw detectors".into());
            }
        }
        let groups = if input.paired && !input.active_sources().is_empty() {
            let groups = paired_bases(
                &input.detectors,
                &input
                    .active_sources()
                    .into_iter()
                    .cloned()
                    .collect::<Vec<_>>(),
            )?;
            for control in &input.controls {
                if let Some(other) = input.controls.iter().find(|other| {
                    other.source.name != control.source.name
                        && dye_name(&other.source.name) == dye_name(&control.source.name)
                }) {
                    if control.sample_id != other.sample_id
                        || control.positive_gate_id != other.positive_gate_id
                        || control.negative != other.negative
                    {
                        return Err("Paired height/area controls must share their raw positive and negative populations".into());
                    }
                }
                if let ReferenceNormalization::Detector { detector } = &control.normalization {
                    if detector.ends_with("-H") != control.source.name.ends_with("-H")
                        || !detector.ends_with("-H") && !detector.ends_with("-A")
                    {
                        return Err(
                            "Paired normalization detector must belong to the source family".into(),
                        );
                    }
                }
            }
            for af in &input.autofluorescence {
                if !af.source.name.ends_with("-H") && !af.source.name.ends_with("-A") {
                    return Err(
                        "Paired spectral channels require an explicit -H or -A suffix".into(),
                    );
                }
                if let Some(other) = input.autofluorescence.iter().find(|other| {
                    other.source.name != af.source.name
                        && dye_name(&other.source.name) == dye_name(&af.source.name)
                }) {
                    if af.sample_id != other.sample_id
                        || af.positive_gate_id != other.positive_gate_id
                        || af.negative != other.negative
                    {
                        return Err(
                            "Paired height/area autofluorescence must share raw populations".into(),
                        );
                    }
                }
            }
            Some(groups)
        } else {
            None
        };
        for control in &input.controls {
            let positive = self.reference_sample(&control.sample_id)?;
            let negative = self.reference_sample(&control.negative.sample_id)?;
            for name in input.detectors_for(&control.source) {
                channel(positive, name)?;
                channel(negative, name)?;
            }
            control.negative.validate()?;
            let negative_gate = control.negative.resolved_gate(negative, &control.sample_id);
            if !allow_missing {
                negative_gate.as_ref().map_err(Clone::clone)?;
            }
            for (sample, id) in std::iter::once((positive, control.positive_gate_id.as_str()))
                .chain(
                    negative_gate
                        .as_ref()
                        .ok()
                        .and_then(|g| *g)
                        .map(|id| (negative, id)),
                )
            {
                if id.is_empty() || (!allow_missing && !sample.gates.iter().any(|g| g.id == id)) {
                    return Err("Reference control population does not exist in its sample".into());
                }
            }
            if control.sample_id == control.negative.sample_id
                && negative_gate.ok().flatten() == Some(control.positive_gate_id.as_str())
            {
                return Err("Reference positive and negative populations must be different".into());
            }
            if let Some(name) = &control.quality_channel {
                channel(positive, name)?;
                channel(negative, name)?;
            }
            if matches!(&control.normalization,ReferenceNormalization::Detector{detector} if detector.trim().is_empty())
            {
                return Err("Reference normalization detector name must not be empty".into());
            }
        }
        for af in input.active_af() {
            let positive = self.reference_sample(&af.sample_id)?;
            for name in input.detectors_for(&af.source) {
                channel(positive, name)?;
            }
            if af.positive_gate_id.is_empty()
                || (!allow_missing && !positive.gates.iter().any(|g| g.id == af.positive_gate_id))
            {
                return Err(
                    "Autofluorescence positive population does not exist in its sample".into(),
                );
            }
            if let Some(n) = &af.negative {
                let negative = self.reference_sample(&n.sample_id)?;
                for name in input.detectors_for(&af.source) {
                    channel(negative, name)?;
                }
                if n.gate_id.is_empty()
                    || (!allow_missing && !negative.gates.iter().any(|g| g.id == n.gate_id))
                {
                    return Err(
                        "Autofluorescence negative population does not exist in its sample".into(),
                    );
                }
                if af.sample_id == n.sample_id && af.positive_gate_id == n.gate_id {
                    return Err(
                        "Autofluorescence positive and negative populations must be different"
                            .into(),
                    );
                }
            }
        }
        if !matches!(plan.solver.method.as_str(), "ls" | "wls" | "wls_event") {
            return Err("Reference generation requires a spectral unmixing solver".into());
        }
        if let Some(background) = &input.background {
            background.validate()?;
        }
        if let Some(background) = input.effective_background() {
            let sample = self.reference_sample(&background.sample_id)?;
            if let Some(gate) = background.resolved_gate(sample)? {
                for name in &input.detectors {
                    if input.paired
                        && (!input
                            .active_sources()
                            .iter()
                            .any(|s| family(&s.name) == family(name))
                            || input
                                .active_af()
                                .any(|af| family(&af.source.name) == family(name)))
                    {
                        continue;
                    }
                    channel(sample, name)?;
                }
                if gate.is_empty() || (!allow_missing && !sample.gates.iter().any(|g| g.id == gate))
                {
                    return Err("Background control population does not exist in its sample".into());
                }
            }
        }
        // Validate solver fields against a rectangular independent matrix, not untrusted cached references.
        let n = input.detectors.len();
        let k = input.active_sources().len().max(1);
        let mut matrix = vec![vec![0.; k]; n];
        if let Some(groups) = &groups {
            for group in groups {
                for (i, j) in group.detector_indices.iter().zip(&group.source_indices) {
                    matrix[*i][*j] = 1.;
                }
            }
        } else {
            for (i, row) in matrix.iter_mut().enumerate().take(k) {
                row[i] = 1.;
            }
        }
        let model = CompensationState {
            channels: (0..n).collect(),
            matrix,
            method: plan.solver.method.clone(),
            weights: plan.solver.weights.clone(),
            event_weight_models: plan.solver.event_weight_models.clone(),
            source_channels: Some(if input.active_sources().is_empty() {
                // Validate solver configuration even when a structural removal
                // left no source to fit. This sentinel is never applied or saved.
                vec![Channel {
                    name: "empty-validation".into(),
                    label: "".into(),
                    range: 1.,
                }]
            } else {
                input.active_sources().into_iter().cloned().collect()
            }),
            residual_full_matrix: false,
            spectral_bases: groups,
            spectral_background: None,
            residual_matrix: None,
        };
        model.validate(n)?;
        Ok(())
    }
    fn build_reference_model(
        &self,
        input: &ReferenceInput,
        solver: &ReferenceSolver,
        baseline: &ReferenceMatrix,
        applied: Option<&CompensationState>,
    ) -> Result<CompensationState, String> {
        let target = self.reference_sample(&input.target_sample_id)?;
        let channels = input
            .detectors
            .iter()
            .map(|n| channel(target, n))
            .collect::<Result<Vec<_>, _>>()?;
        let matrix = baseline.matrix.clone();
        if baseline.detector_names != input.detectors {
            return Err("Reference baseline detector identities do not match the setup".into());
        }
        let source_channels = baseline
            .source_names
            .iter()
            .map(|name| {
                input
                    .active_sources()
                    .into_iter()
                    .find(|c| &c.name == name)
                    .cloned()
                    .ok_or_else(|| {
                        "Reference baseline source is not active in its setup".to_string()
                    })
            })
            .collect::<Result<Vec<_>, _>>()?;
        let spectral_bases = if input.paired {
            Some(paired_bases(&input.detectors, &source_channels)?)
        } else {
            None
        };
        let residual =
            if let Some(old) = applied.and_then(|m| m.residual_matrix.as_ref().map(|r| (m, r))) {
                let (old, r) = old;
                let names = old
                    .source_channels
                    .as_ref()
                    .ok_or("Cannot map legacy residual outputs into named reference sources")?;
                let mapping = source_channels
                    .iter()
                    .map(|c| names.iter().position(|s| s.name == c.name))
                    .collect::<Vec<_>>();
                Some(
                    mapping
                        .iter()
                        .enumerate()
                        .map(|(a, i)| {
                            mapping
                                .iter()
                                .enumerate()
                                .map(|(b, j)| {
                                    if input.paired
                                        && !old.residual_full_matrix
                                        && family(&source_channels[a].name)
                                            != family(&source_channels[b].name)
                                    {
                                        return 0.;
                                    }
                                    match (i, j) {
                                        (Some(i), Some(j)) => r[*i][*j],
                                        _ => {
                                            if a == b {
                                                1.
                                            } else {
                                                0.
                                            }
                                        }
                                    }
                                })
                                .collect()
                        })
                        .collect(),
                )
            } else {
                None
            };
        let model = CompensationState {
            channels,
            matrix,
            method: solver.method.clone(),
            weights: solver.weights.clone(),
            event_weight_models: solver.event_weight_models.clone(),
            source_channels: Some(source_channels),
            residual_full_matrix: applied.is_some_and(|m| m.residual_full_matrix),
            spectral_bases,
            spectral_background: baseline.spectral_background.clone(),
            residual_matrix: residual,
        };
        model.validate(target.base_data().channels.len())?;
        Ok(model)
    }
    fn calculate_reference_background(
        &self,
        plan: &ReferenceSetup,
        candidates: &[CompensationSnapshot],
        normalization_indices: Vec<Option<usize>>,
        usable_af: bool,
    ) -> Result<(Option<SpectralBackground>, Value), String> {
        let input = &plan.input;
        let source_count = normalization_indices.len();
        let effective_solver =
            if plan.solver.method == "wls_event" && input.detectors.len() == source_count {
                "ls"
            } else {
                plan.solver.method.as_str()
            };
        let mut report = json!({"enabled":input.background_enabled,"selection":input.background,"events":0,"center":[],"detector_values":[],"normalization_indices":normalization_indices,"output_addback":[],"valid":true,"reason":null,"effective_solver":effective_solver});
        if !input.background_enabled {
            report["reason"] = json!("disabled");
            return Ok((None, report));
        }
        let Some(selection) = &input.background else {
            report["reason"] = json!("not_selected");
            return Ok((None, report));
        };
        if input.unstained_owner() != Some(selection.sample_id.as_str()) {
            report["reason"] = json!("inactive_unstained");
            return Ok((None, report));
        }
        if usable_af {
            report["reason"] = json!("autofluorescence");
            return Ok((None, report));
        }
        let sample = self.reference_sample(&selection.sample_id)?;
        let model = candidates
            .iter()
            .find(|c| c.sample_id == sample.id)
            .map_or(sample.compensation_state.as_ref(), |c| c.model.as_ref());
        let Some(gate) = selection.resolved_gate(sample)? else {
            report["reason"] = json!("missing_control_main");
            report["resolved_gate_id"] = Value::Null;
            report["resolved_gate_name"] = Value::Null;
            report["detector_values"] = Value::Null;
            report["output_addback"] = Value::Null;
            return Ok((None, report));
        };
        report["resolved_gate_id"] = json!(gate);
        report["resolved_gate_name"] =
            json!(sample.gates.iter().find(|g| g.id == gate).map(|g| &g.name));
        let mask = raw_population_allow_empty(sample, gate, model)?;
        let columns = input
            .detectors
            .iter()
            .map(|name| values(sample, &mask, name))
            .collect::<Result<Vec<_>, _>>()?;
        let estimate =
            crate::background_spectrum::calculate_background_spectrum(&columns, input.statistic)?;
        report["events"] = json!(estimate.count);
        report["center"] = json!(estimate.raw_centers);
        report["detector_values"] = json!(estimate.clipped_values);
        report["valid"] = json!(estimate.valid);
        report["reason"] = json!(estimate.rejection);
        if !estimate.valid {
            return Ok((None, report));
        }
        let background = SpectralBackground {
            detector_values: estimate.clipped_values,
            addback: BackgroundAddback::SourceWorkflow {
                normalization_indices,
            },
        };
        report["output_addback"] =
            json!(background.output_addback(&plan.solver.method, source_count)?);
        Ok((Some(background), report))
    }
    fn calculate_references(
        &self,
        plan: &ReferenceSetup,
        candidates: &[CompensationSnapshot],
    ) -> Result<Calculation, String> {
        if plan.input.paired {
            self.calculate_paired_references(plan, candidates)
        } else {
            self.calculate_reference_basis(plan, candidates, true)
        }
    }
    fn calculate_paired_references(
        &self,
        plan: &ReferenceSetup,
        candidates: &[CompensationSnapshot],
    ) -> Result<Calculation, String> {
        self.validate_reference_input(plan, true)?;
        let input = &plan.input;
        let mut reports = vec![];
        let mut all_empty = true;
        let mut available = vec![];
        let mut unavailable = vec![];
        let mut controls = vec![];
        let mut af_reports = vec![];
        let mut warnings = vec![];
        for (suffix, basis) in [("-H", "height"), ("-A", "area")] {
            let rows: Vec<_> = input
                .detectors
                .iter()
                .enumerate()
                .filter_map(|(i, d)| d.ends_with(suffix).then_some(i))
                .collect();
            let mut local = plan.clone();
            local.input.paired = false;
            local.input.detectors = rows.iter().map(|i| input.detectors[*i].clone()).collect();
            local
                .input
                .controls
                .retain(|c| c.source.name.ends_with(suffix));
            local
                .input
                .autofluorescence
                .retain(|c| c.source.name.ends_with(suffix));
            local.solver.weights = plan
                .solver
                .weights
                .as_ref()
                .map(|v| rows.iter().map(|i| v[*i]).collect());
            local.solver.event_weight_models = plan
                .solver
                .event_weight_models
                .as_ref()
                .map(|v| rows.iter().map(|i| v[*i].clone()).collect());
            let calc = if local.input.active_sources().is_empty() {
                Calculation {
                    empty: true,
                    baseline: None,
                    report: json!({"valid":false,"outcome":"empty","target_sample_id":input.target_sample_id,"detectors":local.input.detectors,"sources":[],"matrix":null,"model":null,"controls":[],"autofluorescence":[],"background":null,"warnings":[],"error":"No active references in this spectral basis"}),
                    error: Some("No active references in this spectral basis".into()),
                }
            } else {
                // Keep candidate processing models for gate evaluation. Only residual
                // transfer is deferred until both local references have been assembled.
                self.calculate_reference_basis(&local, candidates, false)?
            };
            all_empty &= calc.empty;
            if let Some(baseline) = &calc.baseline {
                available.push((rows.clone(), baseline.clone()));
            } else {
                unavailable.push(basis);
                warnings.push(format!(
                    "{basis}: {}",
                    calc.error
                        .as_deref()
                        .unwrap_or("Reference basis is unavailable")
                ));
            }
            // Keep estimator indices aligned with their family-local vectors.
            // Canonical consumers resolve the explicit detector name instead.
            for (key, output) in [
                ("controls", &mut controls),
                ("autofluorescence", &mut af_reports),
            ] {
                if let Some(entries) = calc.report[key].as_array() {
                    for entry in entries {
                        let mut entry = entry.clone();
                        entry["basis"] = json!(basis);
                        entry["detectors"] = json!(local.input.detectors);
                        entry["normalization_detector"] = json!(entry["estimate"]
                            ["normalize_detector"]
                            .as_u64()
                            .and_then(|index| local.input.detectors.get(index as usize)));
                        output.push(entry);
                    }
                }
            }
            reports.push(json!({"basis":basis,"report":calc.report}));
        }
        let selected: Vec<_> = input
            .active_sources()
            .into_iter()
            .filter(|c| {
                available
                    .iter()
                    .any(|(_, b)| b.source_names.contains(&c.name))
            })
            .cloned()
            .collect();
        let mut matrix = vec![vec![0.; selected.len()]; input.detectors.len()];
        let mut detector_values = vec![0.; input.detectors.len()];
        let mut normalization_indices = vec![None; selected.len()];
        let mut has_background = false;
        for (rows, b) in &available {
            for (local_col, source) in b.source_names.iter().enumerate() {
                let col = selected.iter().position(|c| &c.name == source).unwrap();
                for (local_row, row) in rows.iter().enumerate() {
                    matrix[*row][col] = b.matrix[local_row][local_col];
                }
                if let Some(bg) = &b.spectral_background {
                    if let BackgroundAddback::SourceWorkflow {
                        normalization_indices: indices,
                    } = &bg.addback
                    {
                        normalization_indices[col] = indices[local_col].map(|i| rows[i]);
                    }
                }
            }
            if let Some(bg) = &b.spectral_background {
                has_background = true;
                for (local_row, row) in rows.iter().enumerate() {
                    detector_values[*row] = bg.detector_values[local_row];
                }
            }
        }
        let mut baseline = None;
        let mut model = None;
        let mut error = selected
            .is_empty()
            .then(|| "No height or area reference basis is valid".to_string());
        if !selected.is_empty() {
            let b = ReferenceMatrix {
                detector_names: input.detectors.clone(),
                source_names: selected.iter().map(|c| c.name.clone()).collect(),
                matrix,
                spectral_background: has_background.then_some(SpectralBackground {
                    detector_values,
                    addback: BackgroundAddback::SourceWorkflow {
                        normalization_indices,
                    },
                }),
            };
            let applied = candidates
                .iter()
                .find(|c| c.sample_id == input.target_sample_id)
                .map_or(
                    self.reference_sample(&input.target_sample_id)?
                        .local_reference_model(),
                    |c| c.reference_model(),
                );
            match self.build_reference_model(input, &plan.solver, &b, applied) {
                Ok(m) => {
                    baseline = Some(b);
                    model = Some(m);
                }
                Err(e) => error = Some(e),
            }
        }
        let excluded: Vec<_> = input
            .active_sources()
            .into_iter()
            .filter(|c| !selected.iter().any(|s| s.name == c.name))
            .collect();
        let empty = selected.is_empty() && all_empty;
        let report = json!({"valid":error.is_none(),"outcome":if empty {"empty"} else if error.is_none() {"valid"} else {"invalid"},"target_sample_id":input.target_sample_id,"detectors":input.detectors,"sources":selected,"excluded_sources":excluded,"matrix":baseline.as_ref().map(|b|&b.matrix),"model":model,"controls":controls,"autofluorescence":af_reports,"background":null,"basis_reports":reports,"unavailable_bases":unavailable,"warnings":warnings,"error":error});
        Ok(Calculation {
            empty,
            baseline,
            report,
            error,
        })
    }
    fn calculate_reference_basis(
        &self,
        plan: &ReferenceSetup,
        candidates: &[CompensationSnapshot],
        preserve_residual: bool,
    ) -> Result<Calculation, String> {
        self.validate_reference_input(plan, true)?;
        let input = &plan.input;
        let mut controls = vec![];
        let mut columns = vec![];
        let mut warnings = vec![];
        let mut selected = vec![];
        let mut excluded = vec![];
        let mut normalization_indices = vec![];
        for control in &input.controls {
            let positive = self.reference_sample(&control.sample_id)?;
            let negative = self.reference_sample(&control.negative.sample_id)?;
            let positive_gate = positive
                .gates
                .iter()
                .find(|g| g.id == control.positive_gate_id)
                .ok_or("Reference control population does not exist in its sample")?;
            let geometry = positive_gate
                .geometry()
                .filter(|g| {
                    g.owner_plot_id
                        .as_ref()
                        .is_some_and(|id| positive.plots.iter().any(|p| &p.id == id))
                })
                .ok_or("Reference positive population must be a plot-owned geometric gate")?;
            let quality = positive
                .base_data()
                .channels
                .get(geometry.x)
                .ok_or("Reference quality axis must be an original raw detector")?
                .name
                .clone();
            if control
                .quality_channel
                .as_ref()
                .is_some_and(|q| q != &quality)
            {
                return Err(
                    "Reference quality channel must match the positive gate's raw X axis".into(),
                );
            }
            let model_for = |sample: &Sample| {
                candidates
                    .iter()
                    .find(|c| c.sample_id == sample.id)
                    .map_or_else(|| sample.compensation_state.clone(), |c| c.model.clone())
            };
            let pm = raw_population_allow_empty(
                positive,
                &control.positive_gate_id,
                model_for(positive).as_ref(),
            )?;
            let negative_gate = control
                .negative
                .resolved_gate(negative, &control.sample_id)?;
            let nm = if let Some(id) = negative_gate {
                raw_population_allow_empty(negative, id, model_for(negative).as_ref())?
            } else {
                vec![true; negative.original.events()]
            };
            let p = input
                .detectors
                .iter()
                .map(|n| values(positive, &pm, n))
                .collect::<Result<Vec<_>, _>>()?;
            let n = input
                .detectors
                .iter()
                .map(|name| values(negative, &nm, name))
                .collect::<Result<Vec<_>, _>>()?;
            let qp = values(positive, &pm, &quality)?;
            let qn = values(negative, &nm, &quality)?;
            let normalization = match &control.normalization {
                ReferenceNormalization::DataPeak => Normalization::DataPeak,
                ReferenceNormalization::Detector { detector } => {
                    match input.detectors.iter().position(|n| n == detector) {
                        Some(i) => Normalization::Detector(i),
                        None => {
                            warnings.push(format!("Reference normalization detector {detector} is absent; using the data peak"));
                            Normalization::DataPeak
                        }
                    }
                }
            };
            let estimate =
                calculate_reference_spectrum(&p, &n, &qp, &qn, input.statistic, normalization)?;
            warnings.extend(estimate.warnings.iter().cloned());
            if estimate.valid {
                selected.push(control.source.clone());
                normalization_indices.push(estimate.normalize_detector);
                columns.push(estimate.spectrum.clone());
            } else {
                excluded.push(control.source.clone());
            }
            controls.push(json!({"source":control.source,"quality_channel":quality,"positive_events":qp.len(),"negative_events":qn.len(),"negative_selection":control.negative,"resolved_negative_gate_id":negative_gate,"resolved_negative_gate_name":negative_gate.and_then(|id| negative.gates.iter().find(|g| g.id == id).map(|g| &g.name)),"estimate":estimate}));
        }
        let mut af_reports = vec![];
        let mut usable_af = false;
        for af in &input.autofluorescence {
            let active = input.af_active(af);
            let mut entry = json!({"source":af.source,"sample_id":af.sample_id,"enabled":af.enabled,"active":active,"estimate":null,"reason":if !af.enabled{Some("disabled")}else if !active{Some("inactive_unstained")}else{None}});
            if active {
                let positive = self.reference_sample(&af.sample_id)?;
                let model = candidates
                    .iter()
                    .find(|c| c.sample_id == positive.id)
                    .map_or(positive.compensation_state.as_ref(), |c| c.model.as_ref());
                let mask = raw_population_allow_empty(positive, &af.positive_gate_id, model)?;
                let p = input
                    .detectors
                    .iter()
                    .map(|name| values(positive, &mask, name))
                    .collect::<Result<Vec<_>, _>>()?;
                let n = if let Some(selection) = &af.negative {
                    let negative = self.reference_sample(&selection.sample_id)?;
                    let model = candidates
                        .iter()
                        .find(|c| c.sample_id == negative.id)
                        .map_or(negative.compensation_state.as_ref(), |c| c.model.as_ref());
                    let mask = raw_population_allow_empty(negative, &selection.gate_id, model)?;
                    Some(
                        input
                            .detectors
                            .iter()
                            .map(|name| values(negative, &mask, name))
                            .collect::<Result<Vec<_>, _>>()?,
                    )
                } else {
                    None
                };
                let estimate = crate::autofluorescence::calculate_autofluorescence(
                    &p,
                    n.as_deref(),
                    input.statistic,
                )?;
                if estimate.valid {
                    usable_af = true;
                    selected.push(af.source.clone());
                    normalization_indices.push(estimate.normalize_detector);
                    columns.push(estimate.spectrum.clone());
                } else {
                    excluded.push(af.source.clone());
                }
                entry["estimate"] = json!(estimate);
            }
            af_reports.push(entry);
        }
        let (background, background_report) = self.calculate_reference_background(
            plan,
            candidates,
            normalization_indices,
            usable_af,
        )?;
        let background_invalid = background_report["valid"] == false;
        let mut baseline = None;
        let mut model = None;
        let mut error = if background_invalid {
            Some("Background population is empty or all detector centers are below one".to_string())
        } else if selected.is_empty() {
            Some("No usable reference sources remain after quality and signal checks".to_string())
        } else {
            None
        };
        if error.is_none() {
            let matrix = (0..input.detectors.len())
                .map(|i| columns.iter().map(|c| c.as_ref().unwrap()[i]).collect())
                .collect();
            let b = ReferenceMatrix {
                detector_names: input.detectors.clone(),
                source_names: selected.iter().map(|s| s.name.clone()).collect(),
                matrix,
                spectral_background: background,
            };
            match self.build_reference_model(
                input,
                &plan.solver,
                &b,
                if preserve_residual {
                    candidates
                        .iter()
                        .find(|c| c.sample_id == input.target_sample_id)
                        .map_or(
                            self.reference_sample(&input.target_sample_id)?
                                .local_reference_model(),
                            |c| c.reference_model(),
                        )
                } else {
                    None
                },
            ) {
                Ok(m) => {
                    model = Some(m);
                    baseline = Some(b);
                }
                Err(e) => error = Some(e),
            }
        }
        let empty = selected.is_empty() && !background_invalid;
        let report = json!({"valid":error.is_none(),"outcome":if empty {"empty"} else if error.is_none() {"valid"} else {"invalid"},"target_sample_id":input.target_sample_id,"detectors":input.detectors,"sources":selected,"excluded_sources":excluded,"matrix":baseline.as_ref().map(|b|&b.matrix),"model":model,"controls":controls,"autofluorescence":af_reports,"background":background_report,"warnings":warnings,"error":error});
        Ok(Calculation {
            empty,
            baseline,
            report,
            error,
        })
    }
    pub(crate) fn reconcile_reference_pass(
        &self,
        candidates: &mut [CompensationSnapshot],
        force: &[String],
        evaluated: &mut HashSet<String>,
        refreshed: &mut HashSet<String>,
        retained: &[Option<CompensationState>],
    ) -> Result<bool, String> {
        let mut did = false;
        for i in 0..candidates.len() {
            let Some(mut plan) = candidates[i].reference.clone() else {
                continue;
            };
            let old = &self.samples[i];
            let dependencies_changed = plan
                .population_dependencies(self)
                .into_iter()
                .map(|(sample, _)| sample)
                .any(|id| {
                    candidates
                        .iter()
                        .find(|c| c.sample_id == id)
                        .zip(self.samples.iter().find(|s| s.id == id))
                        .is_some_and(|(c, s)| {
                            let count = s.original.channels.len();
                            c.model.as_ref().map(|m| m.output_indices(count))
                                != s.compensation_state
                                    .as_ref()
                                    .map(|m| m.output_indices(count))
                                || c.legacy != s.legacy_working
                        })
                });
            if !force.contains(&old.id)
                && !dependencies_changed
                && candidates[i].reference_model() == old.local_reference_model()
                && old.reference_spectra.as_ref() == Some(&plan)
            {
                continue;
            }
            if !force.contains(&old.id)
                && !dependencies_changed
                && !plan.refresh_requested
                && !plan.rebuild_only
                && old.reference_spectra.is_some()
                && candidates[i].source_id.is_none()
                && candidates[i]
                    .reference_model()
                    .is_none_or(|m| compatible(m, old, &plan.input, plan.needs_update))
            {
                continue;
            }
            let eligibility: Vec<_> = plan
                .population_dependencies(self)
                .into_iter()
                .map(|(sample, _)| sample)
                .map(|id| {
                    let s = self.samples.iter().find(|s| s.id == id);
                    let c = candidates.iter().find(|c| c.sample_id == id);
                    (
                        id,
                        c.and_then(|c| c.model.as_ref())
                            .map(|m| m.output_indices(s.map_or(0, |s| s.original.channels.len()))),
                    )
                })
                .collect();
            let signature = serde_json::to_string(&(
                "references",
                i,
                &plan.input,
                &plan.solver,
                &candidates[i].source_id,
                candidates[i].reference_model().map(|m| {
                    (
                        &m.method,
                        &m.channels,
                        &m.source_channels,
                        &m.spectral_bases,
                    )
                }),
                eligibility,
            ))
            .map_err(|e| e.to_string())?;
            if !evaluated.insert(signature) {
                continue;
            }
            did = true;
            self.validate_reference_input(&plan, true)?;
            if plan.detached_from_specimen {
                plan.pending_empty = false;
                plan.input.auto_update = false;
                plan.needs_update = true;
                plan.refresh_requested = false;
                plan.rebuild_only = false;
                plan.status = FitStatus::Invalid;
                plan.error = Some(
                    "Detached source reference setup requires explicit standalone Apply".into(),
                );
                plan.automatic_reference = None;
                plan.report = Value::Null;
                candidates[i].reference = Some(plan);
                continue;
            }

            if !plan.input.auto_update && !plan.refresh_requested && !plan.rebuild_only {
                // A refresh that changes output identities may need a second
                // stabilization pass. Its original gate-change force is already
                // consumed; only a newly changed dependency makes it pending.
                if (force.contains(&old.id) && !refreshed.contains(&old.id)) || dependencies_changed
                {
                    plan.needs_update = !plan.input.active_sources().is_empty()
                        || candidates[i].reference_model().is_some();
                    plan.pending_empty = plan.needs_update
                        && (plan.input.active_sources().is_empty()
                            || self
                                .calculate_references(&plan, candidates)
                                .is_ok_and(|calc| calc.empty));
                }
                candidates[i].reference = Some(plan);
                continue;
            }
            let rebuild_only = plan.rebuild_only;
            refreshed.insert(old.id.clone());
            plan.refresh_requested = false;
            plan.rebuild_only = false;
            plan.pending_empty = false;
            // Deleting an AF positive population removes its setup declaration.
            // An empty structural recipe is not a failed numerical refit and
            // must not revive its previous accepted AF arrays on refresh.
            if plan.input.active_sources().is_empty()
                && candidates[i].source_id.is_none()
                && candidates[i].reference_model().is_none_or(spectral)
            {
                plan.status = FitStatus::Invalid;
                plan.error = Some("No active reference sources remain after AF deletion".into());
                plan.report = json!({"valid":false,"outcome":"empty","sources":[],"controls":[],"autofluorescence":[],"warnings":[],"error":plan.error});
                plan.automatic_reference = None;
                plan.needs_update = rebuild_only
                    && !plan.input.auto_update
                    && candidates[i].reference_model().is_some();
                plan.pending_empty = plan.needs_update;
                if !plan.needs_update {
                    candidates[i].set_reference_model(None);
                    candidates[i].legacy = false;
                }
                candidates[i].reference = Some(plan);
                continue;
            }
            let result = if candidates[i].source_id.is_some() {
                Err(
                    "Reference setup is held while the sample links to a compensation control"
                        .into(),
                )
            } else if candidates[i]
                .reference_model()
                .is_some_and(|m| !compatible(m, old, &plan.input, plan.needs_update))
            {
                Err(
                    "Applied spectral model no longer matches the reference setup identities"
                        .into(),
                )
            } else {
                self.calculate_references(&plan, candidates)
            };
            match result {
                Ok(calc) => {
                    let empty = calc.empty;
                    // History and project loading rebuild diagnostics without
                    // applying a manual model. An identical recomputation must
                    // not turn an accepted refresh into a new pending edit.
                    // Changed populations or a previously pending recipe still
                    // require explicit refresh, even when coefficients match.
                    let rebuilt_changed = rebuild_only
                        && (plan.needs_update
                            || plan.automatic_reference != calc.baseline
                            || reference_fit_report(plan.report.clone())
                                != reference_fit_report(calc.report.clone()));
                    plan.report = calc.report;
                    plan.error = calc.error;
                    plan.automatic_reference = calc.baseline;
                    plan.status = if plan.error.is_some() {
                        FitStatus::Invalid
                    } else {
                        FitStatus::Valid
                    };
                    plan.needs_update = rebuild_only
                        && !plan.input.auto_update
                        && rebuilt_changed
                        && (!empty || candidates[i].reference_model().is_some());
                    plan.pending_empty = empty && plan.needs_update;
                    if empty && !plan.needs_update {
                        candidates[i].set_reference_model(None);
                        candidates[i].legacy = false;
                    }
                    if let Some(baseline) = &plan.automatic_reference {
                        if !(rebuild_only && !plan.input.auto_update) {
                            match self.build_reference_model(
                                &plan.input,
                                &plan.solver,
                                baseline,
                                candidates[i].reference_model(),
                            ) {
                                Ok(model) => {
                                    candidates[i].set_reference_model(Some(model));
                                    // An accepted local refit replaces the copied
                                    // reference provenance even if output names match.
                                    candidates[i].palette = None;
                                    candidates[i].legacy = false;
                                }
                                Err(error) => {
                                    plan.error = Some(error);
                                    plan.status = FitStatus::Invalid;
                                    plan.automatic_reference = None;
                                    plan.report = Value::Null;
                                }
                            }
                        }
                    }
                    if plan.status == FitStatus::Invalid
                        && !empty
                        && candidates[i].source_id.is_none()
                        && candidates[i].spectral.is_none()
                    {
                        candidates[i].model = retained[i].clone();
                    }
                }
                Err(error) => {
                    plan.status = FitStatus::Invalid;
                    plan.error = Some(error);
                    plan.report = Value::Null;
                    plan.automatic_reference = None;
                    plan.needs_update = false;
                    if candidates[i].source_id.is_none() && candidates[i].spectral.is_none() {
                        candidates[i].model = retained[i].clone();
                    }
                }
            }
            candidates[i].reference = Some(plan);
        }
        Ok(did)
    }
    pub(crate) fn dispatch_reference_spectra(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        if matches!(
            command,
            "calculate_reference_spectra" | "apply_reference_spectra"
        ) {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Request {
                input: ReferenceInput,
                unmixing: Option<ReferenceSolver>,
            }
            let request: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            let target = self.reference_sample(&request.input.target_sample_id)?;
            let solver = match request.unmixing {
                Some(s) => s,
                None => {
                    match target.local_reference_model() {
                        Some(m) => remap_solver(m, target, &request.input.detectors)?,
                        None if target.reference_spectra.is_some() => {
                            let saved = target.reference_spectra.as_ref().unwrap();
                            let rows = request.input.detectors.iter().map(|name| saved.input.detectors.iter().position(|d| d == name).ok_or("Reference detector identities do not match the saved solver")).collect::<Result<Vec<_>, _>>()?;
                            if rows.len() != saved.input.detectors.len() {
                                return Err(
                                    "Reference detector identities do not match the saved solver"
                                        .into(),
                                );
                            }
                            let mut solver = saved.solver.clone();
                            solver.weights = saved.solver.weights.as_ref().map(|values| rows.iter().map(|i| values.get(*i).copied().ok_or("Saved reference weights do not match detector identities")).collect::<Result<Vec<_>, _>>()).transpose()?;
                            solver.event_weight_models = saved.solver.event_weight_models.as_ref().map(|values| rows.iter().map(|i| values.get(*i).cloned().ok_or("Saved event-weight models do not match detector identities")).collect::<Result<Vec<_>, _>>()).transpose()?;
                            solver
                        }
                        None => ReferenceSolver {
                            method: "wls_event".into(),
                            weights: None,
                            event_weight_models: None,
                        },
                    }
                }
            };
            let mut plan = ReferenceSetup {
                detached_from_specimen: false,
                input: request.input,
                automatic_reference: None,
                solver,
                status: FitStatus::Invalid,
                error: None,
                report: Value::Null,
                needs_update: false,
                pending_empty: false,
                refresh_requested: false,
                rebuild_only: false,
            };
            self.validate_reference_input(&plan, false)?;
            let calc = self.calculate_references(&plan, &[])?;
            if command == "calculate_reference_spectra" {
                return Ok(calc.report);
            }
            let baseline = calc.baseline.ok_or_else(|| {
                calc.error
                    .unwrap_or("Reference controls are invalid".into())
            })?;
            let model = self.build_reference_model(
                &plan.input,
                &plan.solver,
                &baseline,
                target.local_reference_model(),
            )?;
            plan.automatic_reference = Some(baseline);
            plan.report = calc.report;
            plan.status = FitStatus::Valid;
            plan.refresh_requested = true;
            let id = target.id.clone();
            let mut snapshot = CompensationSnapshot::from_sample(target);
            snapshot.palette = None;
            snapshot.reference = Some(plan);
            snapshot.set_reference_model(Some(model));
            snapshot.legacy = false;
            snapshot.source_id = None;
            snapshot.control = false;
            crate::auto_compensation_live::mark_manual_change(&mut snapshot, target.base_data())?;
            let changes =
                self.reconcile_auto_candidates(vec![snapshot], std::slice::from_ref(&id), false)?;
            if changes
                .iter()
                .find(|s| s.sample_id == id)
                .and_then(|s| s.reference.as_ref())
                .is_some_and(|p| p.status == FitStatus::Invalid)
            {
                return Err(
                    "Reference setup became invalid under the proposed processing model".into(),
                );
            }
            self.apply_compensation_snapshots(&changes, true)?;
            self.select_edit_sample(Some(id));
            return self.view();
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Action {
            target_sample_id: String,
            enabled: Option<bool>,
        }
        let action: Action = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let sample = self.reference_sample(&action.target_sample_id)?;
        let mut snapshot = CompensationSnapshot::from_sample(sample);
        let plan = snapshot
            .reference
            .as_mut()
            .ok_or("This sample has no persistent reference setup")?;
        match command {
            "clear_reference_spectra_setup" => snapshot.reference = None,
            "set_reference_spectra_auto_update" => {
                plan.input.auto_update = action
                    .enabled
                    .ok_or("Missing reference automatic-update state")?;
                plan.refresh_requested = plan.input.auto_update;
            }
            "refresh_reference_spectra" => plan.refresh_requested = true,
            "resume_reference_spectra" => {
                plan.input.auto_update = true;
                plan.refresh_requested = true;
            }
            _ => return Err("Unknown reference setup command".into()),
        }
        let force = if matches!(
            command,
            "refresh_reference_spectra" | "resume_reference_spectra"
        ) {
            vec![action.target_sample_id.clone()]
        } else {
            vec![]
        };
        let changes = self.reconcile_auto_candidates(vec![snapshot], &force, false)?;
        if command == "resume_reference_spectra"
            && changes
                .iter()
                .find(|c| c.sample_id == action.target_sample_id)
                .and_then(|c| c.reference.as_ref())
                .or(sample.reference_spectra.as_ref())
                .is_some_and(|p| p.status == FitStatus::Invalid)
        {
            return Err("Cannot return to automatic while reference controls are invalid".into());
        }
        self.apply_compensation_snapshots(&changes, true)?;
        self.view()
    }
    pub(crate) fn imported_reference_candidates(
        &self,
    ) -> Result<Vec<CompensationSnapshot>, String> {
        self.samples
            .iter()
            .filter(|s| s.reference_spectra.is_some())
            .map(|s| {
                let p = s.reference_spectra.as_ref().unwrap();
                if p.input.target_sample_id != s.id {
                    return Err("Reference setup target does not match its owning sample".into());
                }
                self.validate_reference_input(p, p.status == FitStatus::Invalid || p.needs_update)?;
                let mut c = CompensationSnapshot::from_sample(s);
                c.reference.as_mut().unwrap().rebuild_only = true;
                Ok(c)
            })
            .collect()
    }
}
