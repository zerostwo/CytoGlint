//! Application state shared by native desktop and WebAssembly. No UI dependency.
use crate::{
    compensation::{CompensationState, QuickCompensation},
    fcs,
    gates::Shape,
    model::Dataset,
    numerics::Transform,
    plots::{self, PlotState},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

/// Stable stratified jitter avoids aliasing periodic acquisition patterns.
/// Every stratum contributes one event; identity remains stable while tuning a matrix.
pub fn preview_indices(events: usize, limit: usize) -> Vec<usize> {
    let count = events.min(limit);
    if count == events {
        return (0..events).collect();
    }
    (0..count)
        .map(|k| {
            let low = k as u64 * events as u64 / count as u64;
            let high = (k as u64 + 1) * events as u64 / count as u64;
            let mut hash = (k as u64).wrapping_add(0x9e3779b97f4a7c15);
            hash = (hash ^ (hash >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
            hash = (hash ^ (hash >> 27)).wrapping_mul(0x94d049bb133111eb);
            hash ^= hash >> 31;
            (low + hash % (high - low)) as usize
        })
        .collect()
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PlotSettings {
    pub x: usize,
    pub y: usize,
    pub x_transform: Transform,
    pub y_transform: Transform,
    pub max_points: usize,
}
impl Default for PlotSettings {
    fn default() -> Self {
        Self {
            x: 0,
            y: 1,
            x_transform: Transform::Asinh { cofactor: 150.0 },
            y_transform: Transform::Asinh { cofactor: 150.0 },
            max_points: 20000,
        }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Gate {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    #[serde(flatten)]
    pub definition: GateDefinition,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum GateDefinition {
    Geometry(GeometricGate),
    Logical(LogicalGate),
    Quality(crate::smart::QualityGate),
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GeometricGate {
    pub shape: Shape,
    pub x: usize,
    pub y: usize,
    pub x_transform: Transform,
    pub y_transform: Transform,
    #[serde(default)]
    pub owner_plot_id: Option<String>,
    #[serde(default)]
    pub dynamic_axes: bool,
    /// Only explicit imported polygons use a grid. Absent in older projects.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub polygon_rule: Option<crate::ncf_polygon::PolygonRule>,
    /// Canonical diameter identity survives circular shapes and project reloads.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ellipse_frame: Option<crate::ellipse_frame::EllipseFrame>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LogicalGate {
    pub logic: crate::logical_gates::LogicExpression,
}
impl Gate {
    pub fn geometry(&self) -> Option<&GeometricGate> {
        match &self.definition {
            GateDefinition::Geometry(g) => Some(g),
            _ => None,
        }
    }
    pub fn geometry_mut(&mut self) -> Option<&mut GeometricGate> {
        match &mut self.definition {
            GateDefinition::Geometry(g) => Some(g),
            _ => None,
        }
    }
    pub fn logic(&self) -> Option<&crate::logical_gates::LogicExpression> {
        match &self.definition {
            GateDefinition::Logical(g) => Some(&g.logic),
            _ => None,
        }
    }
    pub fn owner_plot_id(&self) -> Option<&str> {
        self.geometry().and_then(|g| g.owner_plot_id.as_deref())
    }
    pub fn dynamic_axes(&self) -> bool {
        self.geometry().is_some_and(|g| g.dynamic_axes)
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Sample {
    #[serde(skip)]
    pub(crate) acquisition_limits: Option<std::sync::Arc<crate::acquisition_limits::AcquisitionLimits>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub annotations: Option<crate::annotations::Annotations>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub post_gain: Option<Vec<f64>>,
    /// Read-only view of the current working values, never part of a project or history.
    #[serde(skip)]
    pub(crate) gained: Option<std::sync::Arc<Dataset>>,
    #[serde(default, skip_serializing_if="Option::is_none")]
    pub manual_location: Option<crate::workbench::Location>,
    /// A tree-only destination must not inherit its acquisition well.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) suppress_source_location: bool,
    /// FCS key → non-conflicting working key. Never rewrite original metadata.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub(crate) imported_keyword_aliases: std::collections::BTreeMap<String, String>,
    /// Project annotation. The acquisition name in `original` remains the source identity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bivariate_view: Option<crate::bivariate_view::BiVariateView>,
    pub original: Dataset,
    /// Historical FCS import outcome, independent of the current editable model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fcs_compensation_import: Option<crate::fcs_compensation::FcsCompensationImport>,
    /// Immutable input interpretation; independent of the editable compensation model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fcs_import_basis: Option<crate::fcs_basis::FcsImportBasis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fcs_unmixed_basis: Option<crate::fcs_unmixed::FcsUnmixedBasis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fcs_spectral_basis: Option<crate::fcs_spectral_basis::FcsSpectralBasis>,
    #[serde(skip)]
    import_base_cache: Option<Dataset>,
    /// Runtime cache policy only. FCS metadata cannot opt a new sample in.
    #[cfg(any(feature = "wasm", test))]
    #[serde(skip)]
    compact_ncf_review: bool,
    pub working: Option<Dataset>,
    /// Retained output identities; numerical availability belongs to the working view.
    #[serde(default)]
    pub declared_spectral_channels: Vec<crate::model::Channel>,
    /// Explicitly retained from a v1 project with an unknown processing model.
    #[serde(default)]
    pub legacy_working: bool,
    #[serde(skip)]
    pub unmixed_cache: Option<Dataset>,
    #[serde(default)]
    pub compensation_state: Option<CompensationState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compensation_palette: Option<crate::copy_palette::CompensationPalette>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acquisition_calibration: Option<crate::spectral_library::Calibration>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_acquisition: Option<crate::native_acquisition::NativeAcquisition>,
    #[serde(default)]
    pub auto_compensation: Option<crate::auto_compensation_live::AutoCompensationSetup>,
    #[serde(default)]
    pub reference_spectra: Option<crate::reference_spectra_session::ReferenceSetup>,
    #[serde(default)]
    pub spectral_control: Option<crate::spectral_specimen::SpectralControl>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_residual_snapshot: Option<crate::native_residual_snapshot::NativeCopiedState>,
    #[serde(default)]
    pub control_gate_groups: Vec<crate::control_gates::ControlGateGroup>,
    #[serde(default)]
    pub compensation_source_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ordinary_source: Option<crate::ordinary_specimen::OrdinarySpecimenReference>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ordinary_control: Option<crate::ordinary_specimen::OrdinaryControlState>,
    #[serde(default)]
    pub compensation_control: bool,
    #[serde(default = "default_compensation_group")]
    pub compensation_group: String,
    #[serde(skip)]
    pub compensation_undo: Vec<Option<CompensationState>>,
    #[serde(skip)]
    pub compensation_redo: Vec<Option<CompensationState>>,
    #[serde(default)]
    pub plots: Vec<PlotState>,
    #[serde(default)]
    pub active_plot_id: Option<String>,
    pub gates: Vec<Gate>,
    pub selected_gate: Option<String>,
    pub settings: PlotSettings,
    pub warnings: Vec<String>,
}
pub fn default_compensation_group() -> String {
    "Default group".into()
}
impl Sample {
    pub fn is_only_unmixed(&self) -> bool {
        self.fcs_unmixed_basis.is_some() || crate::fcs_unmixed::is_only_unmixed(&self.original)
    }

    pub(crate) fn push_history(
        history: &mut Vec<Option<CompensationState>>,
        state: Option<CompensationState>,
    ) {
        if history.len() >= 50 {
            history.remove(0);
        }
        history.push(state);
    }
    fn preview_compensation(
        &self,
        state: &CompensationState,
        plot: &PlotState,
    ) -> Result<Value, String> {
        if plot.kind == "spectrum" {
            return Err("Quick compensation preview is unavailable on a Spectrum plot".into());
        }
        if !self.native_plot_axis_available(plot.settings.x)
            || (plot.kind != "histogram" && !self.native_plot_axis_available(plot.settings.y))
        {
            return Err("Native plot parameter is unavailable".into());
        }
        // Sample original event identities once, then evaluate candidate compensation and
        // population membership on those same rows. Preview is approximate, never statistics.
        let indices = preview_indices(self.original.events(), plot.settings.max_points.min(20_000));
        let original = Dataset {
            unavailable_channels: self.base_data().unavailable_channels.clone(),
            name: self.base_data().name.clone(),
            channels: self.base_data().channels.clone(),
            columns: self
                .base_data()
                .columns
                .iter()
                .enumerate()
                .map(|(column, c)| {
                    if self.base_data().unavailable_channels.contains_key(&column) {
                        vec![]
                    } else {
                        indices.iter().map(|i| c[*i]).collect()
                    }
                })
                .collect(),
            metadata: Default::default(),
        };
        let (mut working, _) = state.apply(&original)?;
        if let Some(full) = self.native_residual_state() {
            full.finalize_data(&mut working, original.channels.len())?;
        }
        working.declare_outputs(&self.declared_spectral_channels)?;
        let (_, remapped_plots, mut gates) =
            crate::compensation_session::remap_plot(self, &working)?;
        let plot = remapped_plots
            .iter()
            .find(|p| p.id == plot.id)
            .ok_or("Preview plot is missing")?;
        for gate in &mut gates {
            if let GateDefinition::Quality(q) = &mut gate.definition {
                q.quality = q.quality.subset(&indices);
            }
        }
        let masks = plots::gate_masks(&working, &gates)?;
        let mut view = plots::render_plot(&working, &self.id, plot, &gates, &masks, 20_000)?;
        let mapped: Vec<_> = view["indices"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| indices[i.as_u64().unwrap() as usize])
            .collect();
        view["indices"] = json!(mapped);
        view["sample_total"] = json!(self.original.events());
        view["total"] = json!(self.original.events());
        view["preview"] = json!(true);
        view["population_total_is_preview"] = json!(true);
        // The candidate was computed from a bounded sample of events.
        if let Some(data) = view.as_object_mut() {
            data.remove("scale_counts");
        }
        // Automatic limits of a bounded candidate preview are approximate too.
        // Explicit limits remain identical to the eventual full-data rendering.
        view["bounds_is_preview"] =
            json!(plot.axis_ranges.x.is_none() || plot.axis_ranges.y.is_none());
        Ok(view)
    }
    /// Reconstructed uncompensated measurements. Original FCS values remain immutable.
    pub fn base_data(&self) -> &Dataset {
        if self.has_import_basis() {
            self.import_base_cache
                .as_ref()
                .expect("FCS import basis must be rebuilt before analysis")
        } else {
            &self.original
        }
    }
    pub(crate) fn has_import_basis(&self) -> bool {
        self.fcs_import_basis.is_some()
            || self.fcs_unmixed_basis.is_some()
            || self.fcs_spectral_basis.is_some()
    }
    pub(crate) fn needs_manual_unmix(&self) -> bool {
        self.spectral_control
            .as_ref()
            .is_some_and(|c| c.manual_unmix_required)
    }
    /// Preserve measured detectors while explicitly withholding all derived
    /// observations. Empty unavailable columns cannot masquerade as zero events.
    pub(crate) fn manual_unmix_working(
        &self,
        model: Option<&CompensationState>,
    ) -> Result<Dataset, String> {
        let mut data = self.base_data().clone();
        if let Some(outputs) = model.and_then(|m| m.source_channels.as_deref()) {
            data.declare_outputs(outputs)?;
        }
        for reason in data.unavailable_channels.values_mut() {
            *reason = "Derived spectral channels require manual unmixing".into();
        }
        Ok(data)
    }
    pub fn data(&self) -> &Dataset {
        self.gained.as_deref().unwrap_or_else(|| self.ungained_data())
    }
    pub fn ungained_data(&self) -> &Dataset {
        self.working.as_ref().unwrap_or_else(|| self.base_data())
    }
    pub fn masks(&self) -> Result<Vec<plots::GateMask>, String> {
        plots::gate_masks(self.data(), &self.gates)
    }
    pub fn sync_active_plot_aliases(&mut self) {
        if let Some(p) = self
            .plots
            .iter()
            .find(|p| Some(&p.id) == self.active_plot_id.as_ref() && p.visible)
        {
            self.settings = p.settings.clone();
            self.selected_gate = p.selected_gate_id.clone();
        } else if self
            .selected_gate
            .as_ref()
            .is_some_and(|id| !self.gates.iter().any(|g| &g.id == id))
        {
            self.selected_gate = None;
        }
    }
    pub fn active_plot(&self) -> Option<&PlotState> {
        self.plots
            .iter()
            .find(|p| Some(&p.id) == self.active_plot_id.as_ref() && p.visible)
    }
    fn selected_mask<'a>(
        &self,
        masks: &'a [plots::GateMask],
    ) -> Result<Option<&'a [bool]>, String> {
        self.active_plot()
            .and_then(|p| {
                p.selected_gate_id
                    .as_ref()
                    .or(p.population_gate_id.as_ref())
            })
            .or(self.selected_gate.as_ref())
            .and_then(|id| self.gates.iter().position(|g| &g.id == id))
            .map(|i| masks[i].as_slice())
            .transpose()
    }
    fn validate(&self) -> Result<(), String> {
        if let Some(l) = &self.manual_location { l.validate()?; }
        self.validate_imported_aliases()?;
        if let Some(name) = &self.display_name {
            crate::workbench::validate_sample_name(name)?;
        }
        if [
            self.fcs_import_basis.is_some(),
            self.fcs_unmixed_basis.is_some(),
            self.fcs_spectral_basis.is_some(),
        ]
        .into_iter()
        .filter(|present| *present)
        .count()
            > 1
        {
            return Err(
                "Ordinary, only-unmixed and detector spectral input bases are mutually exclusive"
                    .into(),
            );
        }
        if self.is_only_unmixed() {
            if self.fcs_import_basis.is_some()
                || self.fcs_spectral_basis.is_some()
                || self.reference_spectra.is_some()
                || self.auto_compensation.is_some()
                || self.spectral_control.is_some()
                || self.compensation_source_id.is_some()
                || self.ordinary_source.is_some()
                || self.ordinary_control.is_some()
            {
                return Err("Only-unmixed source cannot carry detector reference or ordinary compensation state".into());
            }
            if let Some(model) = &self.compensation_state {
                if model.method != "unmixed"
                    || self
                        .fcs_unmixed_basis
                        .as_ref()
                        .is_none_or(|b| b.channels != model.channels)
                {
                    return Err("Only-unmixed model must retain its source-bound dye domain".into());
                }
            }
        } else if self
            .compensation_state
            .as_ref()
            .is_some_and(|m| m.method == "unmixed")
        {
            return Err("Pre-unmixed model requires source-bound import evidence".into());
        }
        if self.has_import_basis() != self.import_base_cache.is_some() {
            return Err("FCS import basis cache is missing or inconsistent".into());
        }
        if let Some(base) = &self.import_base_cache {
            base.validate()?;
            if base.events() != self.original.events()
                || base.channels.len() != self.original.channels.len()
            {
                return Err("FCS import basis dimensions differ from original data".into());
            }
        }
        if let Some(report) = &self.fcs_compensation_import {
            report.validate()?;
        }
        if self
            .original
            .metadata
            .contains_key(crate::native_import_target::METADATA_KEY)
        {
            crate::native_import_target::authority(self)?;
        }
        if let Some(acquisition) = &self.native_acquisition {
            acquisition.validate(self.base_data())?;
            if acquisition.provenance.get("recipe").and_then(Value::as_str)
                == Some("ncf-native-acquisition-v1")
            {
                let raw = self
                    .original
                    .metadata
                    .get("$FLOWFORGE_NATIVE_ACQUISITION")
                    .ok_or("Native acquisition source record is missing")?;
                let archived: crate::native_acquisition::NativeAcquisition =
                    serde_json::from_str(raw)
                        .map_err(|_| "Native acquisition source record is invalid")?;
                if &archived != acquisition {
                    return Err(
                        "Native acquisition disagrees with immutable source metadata".into(),
                    );
                }
            } else if acquisition.provenance.get("kind").and_then(Value::as_str)
                != Some("fcs_native_acquisition_v1")
                || crate::fcs_native_recipient::inspect(&self.original).as_ref()
                    != Some(acquisition)
            {
                return Err("Native acquisition disagrees with immutable source metadata".into());
            }
        }
        if let Some(frozen) = self
            .compensation_palette
            .as_ref()
            .and_then(|p| p.frozen.as_ref())
        {
            if let Some(native) = &frozen.native_calibration {
                if let Some(recipient) = &native.recipient {
                    let acquisition = self.native_acquisition.as_ref().ok_or(
                        "Native copied references require source-bound recipient acquisition",
                    )?;
                    if &acquisition.resolve(&frozen.detectors)? != recipient
                        || native.recipient_provenance.as_ref() != Some(&acquisition.provenance)
                        || (native.version == 2
                            && native.assembly_qc != acquisition.assembly_qc()?)
                    {
                        return Err("Native copied recipient calibration disagrees with acquisition evidence".into());
                    }
                } else if native.recipient_provenance.is_some() {
                    return Err(
                        "Native copied recipient calibration disagrees with acquisition evidence"
                            .into(),
                    );
                }
            }
        }
        if let Some(cal) = &self.acquisition_calibration {
            if self.fcs_spectral_basis.is_some() {
                // A source acquisition may have known detector gains while
                // laser/instrument records are absent. Keep those unknowns.
                cal.validate(&[])?;
            } else {
                crate::spectral_calibration::complete(Some(cal), &[])?;
            }
            if cal.gains.as_ref().is_none_or(|g| g.is_empty())
                && !(self.fcs_spectral_basis.is_some()
                    && self
                        .compensation_palette
                        .as_ref()
                        .and_then(|p| p.frozen.as_ref())
                        .is_some_and(crate::fcs_spectral_model::needs_instrument_contract))
            {
                return Err("Acquisition calibration requires named detector gains".into());
            }
        }
        if let Some(palette) = &self.compensation_palette {
            palette.validate(self.compensation_state.as_ref())?;
            if let Some(frozen) = &palette.frozen {
                frozen
                    .validate_basis(self.compensation_state.as_ref().unwrap(), self.base_data())?;
            }
            if self.spectral_control.is_some() {
                return Err(
                    "Shared spectral members cannot store independent copied selections".into(),
                );
            }
        }

        self.validate_native_residual_snapshot()?;
        self.original.validate()?;
        if !self.original.unavailable_channels.is_empty() {
            return Err("Original data cannot contain unavailable derived channels".into());
        }
        if self
            .selected_gate
            .as_ref()
            .is_some_and(|id| !self.gates.iter().any(|gate| &gate.id == id))
        {
            return Err("Sample references a missing selected gate".into());
        }
        if let Some(d) = &self.working {
            d.validate()?;
            let mut expected = self.base_data().channels.clone();
            if let Some(sources) = self
                .compensation_state
                .as_ref()
                .and_then(|m| m.source_channels.as_ref())
            {
                expected.extend(sources.clone());
            }
            for channel in &self.declared_spectral_channels {
                if !expected.iter().any(|c| c.name == channel.name) {
                    expected.push(channel.clone());
                }
            }
            let expected_channels = expected.len();
            if d.events() != self.original.events() || d.channels.len() != expected_channels {
                return Err("项目中补偿数据尺寸不匹配".into());
            }
        }
        if let Some(state) = &self.compensation_state {
            state.validate(self.original.channels.len())?;
            if self.working.is_none() {
                return Err("补偿模型缺少对应工作数据".into());
            }
        }
        crate::spectrum_plot::validate_raw(self, &self.plots)?;
        validate_settings(&self.settings, self.data())?;
        plots::validate_metadata(
            self.data(),
            &self.gates,
            &self.plots,
            self.active_plot_id.as_deref(),
        )?;
        Ok(())
    }
}
// Metadata is untrusted text, including when it came from FCS or a hand-edited
// project. Only a complete report can cross the typed frontend view boundary.
fn ncf_ordinary_restoration_report(provenance: &str) -> Option<Value> {
    let mut provenance: Value = serde_json::from_str(provenance).ok()?;
    let report = provenance.get_mut("ordinary_restoration")?.take();
    if report.get("recipe")?.as_str()? != "ncf-live-ordinary-v1" {
        return None;
    }
    let owners = report.get("owners")?.as_array()?;
    let mut ids = HashSet::new();
    for owner in owners {
        let id = i32::try_from(owner.get("owner_group_id")?.as_i64()?).ok()?;
        if !ids.insert(id)
            || !matches!(owner.get("status")?.as_str()?, "restored" | "snapshot_only")
            || !owner
                .get("reason")
                .is_some_and(|v| v.is_null() || v.is_string())
        {
            return None;
        }
        owner.get("donors")?.as_u64()?;
        let recipients = owner.get("recipients")?.as_u64()?;
        if owner.get("recipients_updated_on_load")?.as_u64()? > recipients {
            return None;
        }
    }
    if !report
        .get("skipped_recipients")?
        .as_object()?
        .values()
        .all(Value::is_string)
        || !report
            .get("limitations")?
            .as_array()?
            .iter()
            .all(Value::is_string)
    {
        return None;
    }
    Some(report)
}

fn ncf_spectral_restoration_report(provenance: &str) -> Option<Value> {
    let mut provenance: Value = serde_json::from_str(provenance).ok()?;
    let report = provenance.get_mut("spectral_restoration")?.take();
    if report.get("recipe")?.as_str()? != "ncf-live-spectral-controls-v1" {
        return None;
    }
    let mut ids = HashSet::new();
    for owner in report.get("owners")?.as_array()? {
        if !ids.insert(i32::try_from(owner.get("owner_group_id")?.as_i64()?).ok()?)
            || !matches!(owner.get("status")?.as_str()?, "restored" | "snapshot_only")
            || !owner
                .get("reason")
                .is_some_and(|v| v.is_null() || v.is_string())
        {
            return None;
        }
        let controls = owner.get("controls")?.as_u64()?;
        let updated = owner.get("controls_updated_on_load")?.as_u64()?;
        let samples = owner.get("updated_sample_ids")?.as_array()?;
        if updated > controls
            || updated != samples.len() as u64
            || samples.iter().any(|v| !v.is_string())
        {
            return None;
        }
    }
    if report
        .get("limitations")?
        .as_array()?
        .iter()
        .any(|v| !v.is_string())
    {
        return None;
    }
    Some(report)
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Session {
    #[serde(skip)]
    pub(crate) ordinary_replaying: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bivariate_settings: Option<crate::bivariate_settings::BiVariateSettings>,
    #[serde(skip)]
    pub emission_axis_preferences: crate::control_emission_session::EmissionAxisPreferences,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub experiment_hierarchy: Option<crate::experiment_hierarchy::ExperimentHierarchy>,
    #[serde(default)]
    pub spectral_library: Vec<crate::spectral_library::LibraryEntry>,
    #[serde(default)]
    pub spectral_specimens: Vec<crate::spectral_specimen::SpectralSpecimen>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ordinary_specimens: Vec<crate::ordinary_specimen::OrdinarySpecimen>,
    #[serde(default)]
    pub smart_comp_audit: Vec<Value>,
    pub samples: Vec<Sample>,
    pub active_id: Option<String>,
    pub next_id: u64,
    #[serde(skip)]
    pub compensation_history: Vec<crate::compensation_session::CompensationTransaction>,
    #[serde(skip)]
    pub compensation_future: Vec<crate::compensation_session::CompensationTransaction>,
    #[serde(skip)]
    pub edit_history: Vec<crate::edit_history::EditTransaction>,
    #[serde(skip)]
    pub edit_future: Vec<crate::edit_history::EditTransaction>,
    #[serde(skip)]
    pub edit_window_history: Vec<u64>,
    #[serde(skip)]
    pub edit_window_future: Vec<u64>,
    #[serde(skip)]
    pub edit_sequence: u64,
}
pub(crate) fn validate_settings(s: &PlotSettings, d: &Dataset) -> Result<(), String> {
    if s.x >= d.channels.len() || s.y >= d.channels.len() {
        return Err("请选择有效通道".into());
    }
    if !(100..=100000).contains(&s.max_points) {
        return Err("绘图点数须在100至100000之间".into());
    }
    s.x_transform.validate()?;
    s.y_transform.validate()?;
    Ok(())
}
impl Session {
    pub(crate) fn identity_in_use(&self, id: &str) -> bool {
        self.experiment_hierarchy
            .as_ref()
            .is_some_and(|h| h.nodes.iter().any(|n| n.id == id))
            || self.non_hierarchy_identity_in_use(id)
    }
    pub(crate) fn non_hierarchy_identity_in_use(&self, id: &str) -> bool {
        self.ordinary_specimens.iter().any(|e| e.id == id)
            || self.spectral_library.iter().any(|e| e.id == id)
            || self
                .spectral_specimens
                .iter()
                .any(|g| g.id == id || g.config.local_library.iter().any(|l| l.setup_id == id))
            || self.samples.iter().any(|s| {
                s.id == id
                    || s.gates.iter().any(|g| g.id == id)
                    || s.plots.iter().any(|p| p.id == id)
                    || s.control_gate_groups.iter().any(|g| g.id == id)
            })
    }
    pub(crate) fn id(&mut self, prefix: &str) -> String {
        loop {
            self.next_id = self.next_id.wrapping_add(1);
            let id = format!("{prefix}{}", self.next_id);
            if !self.identity_in_use(&id) {
                return id;
            }
        }
    }
    pub fn active(&self) -> Result<&Sample, String> {
        self.samples
            .iter()
            .find(|s| Some(&s.id) == self.active_id.as_ref())
            .ok_or("请先导入FCS或演示样本".into())
    }
    pub fn add_dataset(&mut self, dataset: Dataset) -> Result<Value, String> {
        self.add_dataset_with_import(dataset, None)?;
        self.view()
    }
    fn add_dataset_with_import(
        &mut self,
        dataset: Dataset,
        incoming: Option<crate::fcs_compensation::ImportCompensation>,
    ) -> Result<(), String> {
        self.add_dataset_at(dataset, incoming, None)
    }
    pub(crate) fn add_dataset_at(
        &mut self,
        dataset: Dataset,
        incoming: Option<crate::fcs_compensation::ImportCompensation>,
        destination: Option<&str>,
    ) -> Result<(), String> {
        dataset.validate()?;
        if !dataset.unavailable_channels.is_empty() {
            return Err("Original data cannot contain unavailable derived channels".into());
        }
        // Prepare only this new sample, before committing roster/hierarchy changes.
        // Imported FCS compensation is independent; shared sources are not consulted.
        let (
            mut report,
            mut model,
            mut basis,
            mut unmixed_basis,
            mut spectral_basis,
            mut palette,
            mut acquisition,
        ) = incoming
            .map(|incoming| {
                (
                    incoming.report,
                    incoming.model,
                    incoming.basis,
                    incoming.unmixed_basis,
                    incoming.spectral_basis,
                    incoming.palette,
                    incoming.acquisition,
                )
            })
            .unwrap_or_default();
        if let Some(report) = &report {
            report.validate()?;
        }
        let mut import_base_cache = match basis
            .as_ref()
            .map(|b| b.rebuild(&dataset))
            .or_else(|| unmixed_basis.as_ref().map(|b| b.rebuild(&dataset)))
            .or_else(|| spectral_basis.as_ref().map(|b| b.rebuild(&dataset)))
            .transpose()
        {
            Ok(base) => base,
            Err(error) => {
                basis = None;
                unmixed_basis = None;
                spectral_basis = None;
                palette = None;
                acquisition = None;
                model = None;
                if let Some(report) = &mut report {
                    report.status = crate::fcs_compensation::FcsCompensationStatus::Invalid;
                    report.message = format!("Import basis could not be reconstructed; original events retained: {error}");
                }
                None
            }
        };
        let mut declared_spectral_channels: Vec<_> = palette
            .as_ref()
            .and_then(|p| p.frozen.as_ref())
            .map(|f| {
                f.sources
                    .iter()
                    .filter_map(|s| s.options.iter().find_map(|o| o.source.clone()))
                    .collect()
            })
            .unwrap_or_default();
        let (working, warnings) = if let Some(state) = &model {
            match state
                .apply(import_base_cache.as_ref().unwrap_or(&dataset))
                .and_then(|(mut data, warnings)| {
                    data.declare_outputs(&declared_spectral_channels)?;
                    Ok((data, warnings))
                }) {
                Ok((data, warnings)) => (Some(data), warnings),
                Err(_) => {
                    model = None;
                    basis = None;
                    unmixed_basis = None;
                    spectral_basis = None;
                    palette = None;
                    acquisition = None;
                    declared_spectral_channels.clear();
                    import_base_cache = None;
                    if let Some(report) = &mut report {
                        report.status = crate::fcs_compensation::FcsCompensationStatus::Invalid;
                        report.message =
                            "Imported compensation could not be applied; original events retained"
                                .into();
                    }
                    (None, vec![])
                }
            }
        } else {
            (None, vec![])
        };
        let previous_next_id = self.next_id;
        let id = self.id("s");
        if let Some(palette) = &mut palette {
            palette.origin.id = id.clone();
        }
        let hierarchy = match self.prepare_hierarchy_import(&id, destination) {
            Ok(h) => h,
            Err(e) => {
                self.next_id = previous_next_id;
                return Err(e);
            }
        };
        let mut settings = PlotSettings::default();
        if dataset.channels.len() == 1 {
            settings.y = 0
        }
        if let Some(base) = &import_base_cache {
            let available: Vec<_> = (0..base.channels.len())
                .filter(|i| !base.unavailable_channels.contains_key(i))
                .collect();
            if let Some(&first) = available.first() {
                settings.x = first;
                settings.y = available.get(1).copied().unwrap_or(first);
            }
        }
        let plot_id = self.id("p");
        let native_acquisition = crate::fcs_native_recipient::inspect(&dataset).or_else(|| {
            dataset
                .metadata
                .get("$FLOWFORGE_NATIVE_ACQUISITION")
                .and_then(|raw| serde_json::from_str(raw).ok())
        });
        self.samples.push(Sample {
            manual_location: None,
            suppress_source_location: false,
            imported_keyword_aliases: Default::default(),
            annotations: None,
            post_gain: None,
            gained: None,
            display_name: None,
            id: id.clone(),
            bivariate_view: None,
            original: dataset,
            fcs_compensation_import: report,
            fcs_import_basis: basis,
            fcs_unmixed_basis: unmixed_basis,
            fcs_spectral_basis: spectral_basis,
            import_base_cache,
            acquisition_limits: None,
            #[cfg(any(feature = "wasm", test))]
            compact_ncf_review: false,
            working,
            declared_spectral_channels,
            legacy_working: false,
            unmixed_cache: None,
            compensation_state: model,
            compensation_palette: palette,
            acquisition_calibration: acquisition,
            native_acquisition,
            auto_compensation: None,
            reference_spectra: None,
            spectral_control: None,
            native_residual_snapshot: None,
            control_gate_groups: vec![],
            compensation_source_id: None,
            ordinary_source: None,
            ordinary_control: None,
            compensation_control: false,
            compensation_group: default_compensation_group(),
            compensation_undo: vec![],
            compensation_redo: vec![],
            plots: vec![PlotState::new(
                plot_id.clone(),
                "Plot 1".into(),
                settings.clone(),
                0,
            )],
            active_plot_id: Some(plot_id),
            gates: vec![],
            selected_gate: None,
            settings,
            warnings,
        });
        self.finish_hierarchy_import(&id, hierarchy);
        self.select_edit_sample(Some(id));
        Ok(())
    }
    pub fn import_fcs(&mut self, name: &str, bytes: &[u8]) -> Result<Value, String> {
        self.import_staged(vec![crate::editable_fcs::Staged::parse(name, bytes)?], true)
    }
    #[cfg(test)]
    pub(crate) fn import_fcs_batch(&mut self, datasets: Vec<Dataset>) -> Result<Value, String> {
        self.import_staged(datasets.into_iter().map(Into::into).collect(), true)
    }
    #[cfg(test)]
    pub(crate) fn import_control_fcs(&mut self, datasets: Vec<Dataset>) -> Result<Value, String> {
        self.import_staged(datasets.into_iter().map(Into::into).collect(), false)
    }
    pub(crate) fn import_staged(&mut self, files: Vec<crate::editable_fcs::Staged>, inherit: bool) -> Result<Value, String> {
        self.append_import(inherit, |session| session.append_files(files))
    }
    fn append_files(&mut self, datasets: Vec<crate::editable_fcs::Staged>) -> Result<Value, String> {
        if datasets.is_empty() {
            return Err("No FCS files selected".into());
        }
        for dataset in datasets {
            dataset.append(self, None)?;
        }
        self.view()
    }
    #[cfg(any(feature = "wasm", test))]
    pub(crate) fn import_with_placement(
        &mut self,
        datasets: Vec<Dataset>,
        placement: Option<crate::organization::Placement>,
    ) -> Result<Value, String> {
        self.import_staged_with_placement(datasets.into_iter().map(Into::into).collect(), placement)
    }
    #[cfg(any(feature = "wasm", test))]
    pub(crate) fn import_staged_with_placement(
        &mut self,
        datasets: Vec<crate::editable_fcs::Staged>,
        placement: Option<crate::organization::Placement>,
    ) -> Result<Value, String> {
        let Some(placement) = placement else {
            return self.import_staged(datasets, true);
        };
        let (mut hierarchy, destinations) = self.plan_import(&placement, datasets.len())?;
        self.append_import(!placement.skip_inheritance, |session| {
            if let Some(slots) = placement.planned {
                return session.import_slots(datasets, slots, &hierarchy, &destinations);
            }
            let start = session.samples.len();
            session.append_files(datasets)?;
            for (sample, index) in session.samples[start..].iter().zip(destinations) {
                hierarchy.nodes[index].sample_ids.push(sample.id.clone());
            }
            session.commit_hierarchy(hierarchy, &[])?;
            session.view()
        })
    }
    /// Retain the old event arrays in place. The placement must be final before
    /// looking up a published source: folder imports first visit a temporary
    /// specimen, and a legacy roster can itself become explicit during import.
    fn append_import(
        &mut self,
        inherit: bool,
        append: impl FnOnce(&mut Self) -> Result<Value, String>,
    ) -> Result<Value, String> {
        let samples = std::mem::take(&mut self.samples);
        let original_len = samples.len();
        let mut checkpoint = self.clone();
        self.samples = samples;
        match append(self) {
            Ok(view) if inherit && checkpoint.experiment_hierarchy.is_some() => {
                Ok(self.inherit_compensation(original_len, view))
            }
            Ok(view) => Ok(view),
            Err(error) => {
                self.samples.truncate(original_len);
                checkpoint.samples = std::mem::take(&mut self.samples);
                *self = checkpoint;
                Err(error)
            }
        }
    }
    pub fn dispatch(&mut self, command: &str, payload: Value) -> Result<Value, String> {
        self.dispatch_with_compensation_view(command, payload, None)
    }
    pub(crate) fn dispatch_with_compensation_view(
        &mut self, command: &str, payload: Value, previous: Option<&mut plots::PreviousView>,
    ) -> Result<Value, String> {
        if plots::population_queries::is_query(command) {
            return plots::population_queries::query(self, command, payload, None);
        }
        if command == "delete_gate" { return plots::gate_removal::delete(self, payload); }
        if command == "set_sample_annotations" { return self.set_sample_annotations(payload, None); }
        if command == "set_post_gain" { return self.set_post_gain(payload); }
        if command == "preview_post_gain" { return self.preview_post_gain(payload); }
        if command == "organize_samples" { return self.organize_samples(payload); }
        if command == "undo_organization" {
            if !self.can_undo_organization() { return Err("No plate operation to undo".into()); }
            self.navigate_compensation_transaction(true)?;
            return self.view();
        }
        if command == "map_well" { return self.map_well(payload); }
        if command == "rename_sample" { return self.rename_sample(payload, None); }
        if command == "apply_template" { return self.apply_template(payload); }
        if command == "replace_sample_analysis" { return self.replace_sample_analysis(payload); }
        #[cfg(any(feature = "wasm", test))]
        if command == "paste_sample_events" { return self.paste_sample_events(payload); }
        if command == "apply_compensation_transfer" { return self.apply_compensation_transfer(payload); }
        if command == "apply_specimen_templates" { return self.apply_specimen_templates(payload); }
        if command == "apply_plate_templates" { return self.apply_plate_templates(payload); }
        if command == "set_plot_populations" { return self.set_plot_populations(payload); }
        if command == "inspect_fcs_spectral" {
            return self.inspect_fcs_spectral(payload);
        }
        if command == "inspect_fcs_instrument" {
            return self.inspect_fcs_instrument(payload);
        }
        if matches!(
            command,
            "preview_ordinary_negative_removal" | "remove_ordinary_negative"
        ) {
            return self.ordinary_negative_removal(command, payload);
        }
        if matches!(
            command,
            "preview_ordinary_control_removal" | "remove_ordinary_control"
        ) {
            return self.ordinary_control_removal(command, payload);
        }
        if command == "resolve_ordinary_aggregate_numeric" {
            return self.ordinary_aggregate_numeric(payload);
        }
        if matches!(
            command,
            "open_ordinary_aggregate_draft"
                | "preview_ordinary_aggregate_draft"
                | "apply_ordinary_aggregate_draft"
        ) {
            return self.ordinary_aggregate_draft(command, payload);
        }
        if matches!(
            command,
            "open_ordinary_specimen"
                | "preview_ordinary_specimen"
                | "configure_ordinary_specimen"
                | "refresh_ordinary_specimen"
                | "resume_ordinary_control"
                | "publish_ordinary_specimen"
                | "clear_ordinary_specimen"
                | "link_ordinary_specimen"
        ) {
            return self.dispatch_ordinary_specimen(command, payload);
        }
        if matches!(
            command,
            "open_bivariate_settings" | "set_bivariate_settings"
        ) {
            return self.bivariate_settings_command(command, payload);
        }
        if command == "set_emission_axis_preferences" {
            let preferences = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            self.emission_axis_preferences = preferences;
            return self.view();
        }
        if matches!(
            command,
            "create_experiment_node"
                | "rename_experiment_node"
                | "move_experiment_node"
                | "move_experiment_sample"
                | "remove_experiment_node"
                | "set_compensation_scope"
        ) {
            self.dispatch_experiment_hierarchy(command, payload)?;
            return self.view();
        }
        if command == "preview_common_calibration" {
            let (_, config, _) = self.prepare_specimen_choice_draft(payload)?;
            return serde_json::to_value(self.resolve_common_calibration(&config))
                .map_err(|e| e.to_string());
        }
        if command == "preview_specimen_choices" {
            return self.preview_specimen_choices(payload);
        }
        if command == "native_library_import_preflight" {
            return self.native_library_import_preflight(payload);
        }
        if matches!(
            command,
            "native_library_candidates"
                | "native_add_to_library_candidates"
                | "native_sample_add_to_library_candidates"
                | "validate_native_library_transfer"
                | "preview_native_library_merge"
                | "preview_native_library_add"
        ) {
            return self.dispatch_native_library(command, payload);
        }
        if matches!(
            command,
            "validate_user_library" | "preview_library_merge" | "apply_project_library_catalog"
        ) {
            return self.dispatch_user_library(command, payload);
        }
        if command.starts_with("smart_") {
            return self.dispatch_smart(command, payload);
        }
        if matches!(
            command,
            "create_logical_gate" | "set_logical_gate"
        ) {
            return self.dispatch_logical_gate(command, payload);
        }
        if plots::is_plot_command(command) {
            return self.dispatch_plot(command, payload, None);
        }
        match command {
            "analyze" => {
                let s = self.active()?;
                let masks = s.masks()?;
                return crate::analysis::analyze(s.data(), s.selected_mask(&masks)?, payload);
            }
            "view" => {}
            "undo_edit" | "redo_edit" => {
                self.navigate_edit(command == "undo_edit")?;
            }
            "demo" => {
                let n = payload
                    .get("events")
                    .and_then(Value::as_u64)
                    .unwrap_or(50000) as usize;
                if !(100..=5_000_000).contains(&n) {
                    return Err("演示样本事件数须为100至5000000".into());
                }
                return self.add_dataset(fcs::synthetic_demo(n));
            }
            "select_sample" => {
                let id = payload["id"].as_str().ok_or("缺少样本ID")?;
                if !self.samples.iter().any(|s| s.id == id) {
                    return Err("样本不存在".into());
                }
                self.select_edit_sample(Some(id.to_owned()))
            }
            "plot" => {
                let plot_id = self
                    .active()?
                    .active_plot_id
                    .clone()
                    .ok_or("No active plot")?;
                return self
                    .dispatch_plot("set_plot", json!({"plot_id":plot_id,"settings":payload}), None);
            }
            "add_gate" | "add_partition" | "select_gate" | "set_gate" => {
                return self.dispatch_gate(command, payload, None);
            }
            "compensate" => {
                if self.active()?.is_only_unmixed() && payload["method"] != "unmixed" {
                    return Err("Only-unmixed input permits residual adjustment, not reference-model replacement".into());
                }
                let state: CompensationState =
                    serde_json::from_value(payload).map_err(|e| e.to_string())?;
                self.commit_compensation_model(Some(state))?;
            }
            "detector_matrix_layout" => return self.detector_matrix_layout(payload),
            "resolve_matrix_cell" => return self.resolve_matrix_cell(payload, false),
            "resolve_matrix_cell_sequence" => return self.resolve_matrix_cell(payload, true),
            "resolve_matrix_clipboard" => return self.resolve_matrix_clipboard(payload),
            "main_compensation_modes" | "resolve_main_compensation_mode" => {
                return self.main_compensation_modes(command, payload);
            }
            "open_main_compensation_draft"
            | "preview_main_compensation_draft"
            | "apply_main_compensation_draft" => {
                return self.main_compensation_draft(command, payload);
            }
            "open_bivariate_draft"
            | "resolve_bivariate_quick"
            | "resolve_bivariate_matrix_cell"
            | "resolve_bivariate_matrix_cell_sequence"
            | "resolve_bivariate_matrix_action"
            | "resolve_bivariate_matrix_clipboard"
            | "save_bivariate_view"
            | "preview_bivariate_draft"
            | "autoscale_bivariate_axes"
            | "autobelowzero_bivariate_axes"
            | "apply_bivariate_draft"
            | "create_bivariate_plots" => {
                return self.bivariate_draft(command, payload);
            }
            "preview_native_specimen_library" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct Request {
                    config: crate::spectral_specimen::SpecimenConfig,
                    setup_id: String,
                }
                let req: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
                return serde_json::to_value(
                    self.preview_native_specimen_library(&req.config, &req.setup_id)?,
                )
                .map_err(|e| e.to_string());
            }
            "save_spectral_library_entry"
            | "capture_spectral_library"
            | "import_spectral_library"
            | "export_spectral_library"
            | "remove_spectral_library_entry"
            | "import_specimen_library"
            | "replace_specimen_library"
            | "remove_specimen_library"
            | "preview_spectral_library" => {
                return self.dispatch_spectral_library(command, payload)
            }
            "preview_native_source_dialog" | "apply_native_source_dialog" => {
                return self.native_source_dialog(command, payload);
            }
            "configure_spectral_specimen"
            | "refresh_spectral_specimen"
            | "remove_spectral_specimen" => {
                return self.dispatch_spectral_specimen(command, payload)
            }
            "open_specimen_spectral_draft"
            | "preview_specimen_spectral_draft"
            | "apply_specimen_spectral_draft" => {
                return self.aggregate_spectral_draft(command, payload);
            }
            "set_control_emission" => self.dispatch_control_emission(payload)?,
            "record_specimen_stain_ranges" => self.record_specimen_stain_ranges(payload)?,
            "calculate_reference_spectra"
            | "apply_reference_spectra"
            | "refresh_reference_spectra"
            | "resume_reference_spectra"
            | "clear_reference_spectra_setup"
            | "set_reference_spectra_auto_update" => {
                return self.dispatch_reference_spectra(command, payload)
            }
            "refresh_auto_compensation"
            | "resume_auto_compensation"
            | "clear_auto_compensation_setup" => {
                return self.dispatch_live_auto_compensation(command, payload);
            }
            "propose_control_gates" | "apply_control_gates" => {
                return self.dispatch_control_gates(command, payload);
            }
            "preview_auto_gates" | "apply_auto_gates" => {
                return self.auto_gates_command(payload, command == "apply_auto_gates");
            }
            "preview_control_plan" | "apply_control_plan" => {
                return self.control_plan_command(payload, command == "apply_control_plan");
            }
            "preview_auto_group" | "apply_auto_group" => {
                return self.auto_group_command(payload, command=="apply_auto_group");
            }
            "calculate_auto_compensation" | "apply_auto_compensation" => {
                return self.dispatch_auto_compensation(command, payload);
            }
            "quick_compensate" | "preview_compensation" | "resolve_quick_compensation" | "preview_quick_workspace" => {
                let mut request_payload = payload.clone();
                let fields = request_payload
                    .as_object_mut()
                    .ok_or("Invalid quick compensation request")?;
                fields.remove("plot_id");
                // Other commands retain the strict QuickCompensation schema.
                let comparison_gate_ids = if command == "preview_quick_workspace" {
                    fields.remove("comparison_gate_ids")
                        .map(serde_json::from_value::<[String; 2]>)
                        .transpose()
                        .map_err(|_| "Expected two comparison gate IDs")?
                } else {
                    None
                };
                let finalize_pulses = fields
                    .remove("finalize_pulses")
                    .map(serde_json::from_value::<bool>)
                    .transpose()
                    .map_err(|e| e.to_string())?
                    .unwrap_or(false);
                let interaction = fields
                    .remove("interaction")
                    .map(serde_json::from_value::<crate::quick_retry::Interaction>)
                    .transpose()
                    .map_err(|e| e.to_string())?;
                let request: QuickCompensation =
                    serde_json::from_value(request_payload).map_err(|e| e.to_string())?;
                let explicit_plot = payload["plot_id"].as_str();
                if comparison_gate_ids.is_some() && explicit_plot.is_none() {
                    return Err("Gate comparison requires an explicit plot ID".into());
                }
                let (sample_index, plot) = self.resolve_plot(explicit_plot)?;
                let s = &self.samples[sample_index];
                if s.is_only_unmixed()
                    && (s.fcs_unmixed_basis.is_none()
                        || s.compensation_state
                            .as_ref()
                            .is_none_or(|m| m.method != "unmixed"))
                {
                    return Err(
                        "Only-unmixed input requires a validated dye basis for residual adjustment"
                            .into(),
                    );
                }
                if explicit_plot.is_some()
                    && (plot.kind == "histogram"
                        || !((request.source == plot.settings.x
                            && request.target == plot.settings.y)
                            || (request.source == plot.settings.y
                                && request.target == plot.settings.x)))
                {
                    return Err(
                        "Quick compensation channels must match the addressed plot axes".into(),
                    );
                }
                s.data()
                    .require_channels(&[request.source, request.target])?;
                if s.legacy_working
                    || (s.working.is_some()
                        && s.compensation_state.is_none()
                        && s.declared_spectral_channels.is_empty())
                {
                    return Err("旧项目补偿数据缺少模型；请先重置补偿".into());
                }
                let (state, resolution) = crate::quick_retry::resolve(
                    s.compensation_state.as_ref(),
                    s.base_data(),
                    &request,
                    interaction.as_ref(),
                )?;
                let state = if finalize_pulses {
                    crate::quick_pulse::finalize(
                        state,
                        s.base_data(),
                        request.source,
                        request.target,
                    )?
                } else {
                    state
                };
                if command == "resolve_quick_compensation" {
                    return serde_json::to_value(resolution).map_err(|e| e.to_string());
                }
                if command == "preview_quick_workspace" {
                    if self.active_id.as_ref() != Some(&s.id) || s.active_plot_id.as_ref() != Some(&plot.id) {
                        return Err("Stale compensation preview".into());
                    }
                    return self.quick_workspace(sample_index, state, comparison_gate_ids);
                }
                if command == "preview_compensation" {
                    let mut preview = s.preview_compensation(&state, plot)?;
                    preview["quick_resolution"] =
                        serde_json::to_value(resolution).map_err(|e| e.to_string())?;
                    return Ok(preview);
                }
                let previous_active = self.active_id.clone();
                self.active_id = Some(s.id.clone());
                let result = self.commit_compensation_model(Some(state));
                self.active_id = previous_active;
                result?;
                if let Some(old) = previous {
                    return old.after_compensation(self, sample_index);
                }
            }
            "copy_specimen_compensation" => {
                self.copy_specimen_compensation(payload)?;
            }
            "preview_spectral_draft" | "apply_spectral_draft" => {
                return self.spectral_draft(payload, command == "apply_spectral_draft");
            }
            "apply_copied_references" => {
                self.apply_copied_references(payload)?;
            }
            "set_compensation_control"
            | "share_compensation"
            | "unlink_compensation"
            | "set_compensation_group" => {
                self.dispatch_compensation_sharing(command, payload)?;
            }
            "apply_residual_edit" => {
                self.apply_residual_edit(payload)?;
            }
            "reset_residual" => {
                let state = self
                    .active()?
                    .compensation_state
                    .as_ref()
                    .ok_or("样本未解混")?
                    .reset_residual()?;
                if self
                    .active()?
                    .compensation_palette
                    .as_ref()
                    .is_some_and(|p| p.frozen.is_some())
                {
                    self.reset_copied_residual(state)?;
                } else {
                    self.commit_compensation_model(Some(state))?;
                }
            }
            "reset_compensation" => {
                self.commit_compensation_model(None)?;
            }
            "undo_compensation" | "redo_compensation" => {
                self.navigate_compensation_transaction(command == "undo_compensation")?;
            }
            _ => return Err(format!("不支持的命令: {command}")),
        }
        self.view()
    }
    pub fn view(&self) -> Result<Value, String> {
        self.view_with_previous(None)
    }
    pub(crate) fn view_with_previous(&self, previous: Option<&plots::PreviousView>) -> Result<Value, String> {
        self.complete_view(self.multiplot_view(previous, None)?)
    }
    pub(crate) fn complete_view(&self, mut view: Value) -> Result<Value, String> {
        view["native_library_add"] =
            serde_json::to_value(self.native_library_entry_view()).map_err(|e| e.to_string())?;
        if let Some(provenance) = self
            .active()
            .ok()
            .and_then(|s| s.original.metadata.get("$FLOWFORGE_NCF_SNAPSHOT"))
        {
            let restoration = ncf_ordinary_restoration_report(provenance);
            let spectral_restoration = ncf_spectral_restoration_report(provenance);
            if let Some(warnings) = view["warnings"].as_array_mut() {
                warnings.push(if spectral_restoration.is_some() {
                    json!("NCF spectral restoration: inspect the recovery report. Saved control references remain separate from applied models; gates and layouts are not restored.")
                } else if restoration.is_some() {
                    json!("NCF ordinary restoration: inspect the recovery report. Configure actual control populations before recalculation; spectral controls, calibration, gates and layouts are not restored.")
                } else {
                    json!("NCF snapshot: saved matrices are independent. Controls, links, calibration, postgain, gates and layouts are not restored. Keep the native project for exact archived source words.")
                });
            }
            if let Some(report) = restoration {
                view["ncf_ordinary_restoration"] = report;
            }
            if let Some(report) = spectral_restoration {
                view["ncf_spectral_restoration"] = report;
            }
        }
        Ok(view)
    }
    pub fn export_events(&self, format: &str, gated: bool) -> Result<Vec<u8>, String> {
        self.export_event_data(format, gated, false)
    }
    pub fn export_raw_events(&self, format: &str, gated: bool) -> Result<Vec<u8>, String> {
        self.export_event_data(format, gated, true)
    }
    fn export_event_data(&self, format: &str, gated: bool, raw: bool) -> Result<Vec<u8>, String> {
        let s = self.active()?;
        let masks = s.masks()?;
        let mask = if gated {
            s.selected_mask(&masks)?.ok_or("请选择要导出的门")?.into()
        } else {
            None
        };
        let data = if raw { &s.original } else { s.ungained_data() };
        match format {
            "fcs" if !raw && s.fcs_unmixed_basis.is_some() => fcs::write_current_fcs(data, mask),
            "fcs" if !raw && s.fcs_spectral_basis.is_some() => {
                fcs::write_current_spectral_fcs(data, mask)
            }
            "fcs" => fcs::write_fcs(data, mask),
            "csv" => Ok(fcs::export_csv(data, mask)?.into_bytes()),
            _ => Err("未知导出格式".into()),
        }
    }
    fn has_automatic_axis_population(&self) -> bool {
        self.samples.iter().any(|sample| {
            sample
                .plots
                .iter()
                .flat_map(|plot| plot.logicle_settings.values())
                .chain(
                    sample
                        .bivariate_view
                        .iter()
                        .flat_map(|view| view.axes.values())
                        .filter_map(|axis| axis.logicle_setting.as_ref()),
                )
                .any(|setting| {
                    setting
                        .source
                        .as_ref()
                        .is_some_and(|source| source.automatic_population.is_some())
                })
        })
    }

    pub fn export_project(&self) -> Result<String, String> {
        #[derive(Serialize)]
        struct Project<'a> {
            format: &'static str,
            version: u32,
            session: &'a Session,
        }
        serde_json::to_string(&Project {
            format: "flowforge-project",
            version: if self.samples.iter().any(|s| s.suppress_source_location || !s.imported_keyword_aliases.is_empty()) { 78 }
            else if self.samples.iter().any(|s| s.annotations.as_ref().is_some_and(|a| a.needs_v77())) { 77 } else if self.samples.iter().any(|s| s.annotations.is_some()) { 76 } else if self.samples.iter().any(|s| s.post_gain.is_some()) { 75 } else if self.samples.iter().any(|s| s.manual_location.as_ref().is_some_and(|l| !l.standard96())) {
                74
            } else if self.samples.iter().any(|s| s.gates.iter().any(|g|
                g.geometry().is_some_and(|g| matches!(g.shape, crate::gates::Shape::Quadrant { .. })))) {
                73
            } else if self.samples.iter().any(|s| s.display_name.is_some()) {
                72
            } else if self.samples.iter().any(|s| s.gates.iter()
                .any(|g| g.geometry().is_some_and(|g| g.polygon_rule.is_some()))) {
                71
            } else if self.samples.iter().any(|s| s.manual_location.is_some()) { 70 } else if self.samples.iter().any(|s| s.spectral_control.as_ref()
                .is_some_and(|c| c.native_reference_pending.is_some()))
                || self.spectral_specimens.iter().any(|g| g.config.native_projection.as_ref()
                    .and_then(|n| n.rebuild.as_ref()).and_then(|r| r.source_registry.as_ref())
                    .is_some_and(|r| r.controls.iter().any(|c| c.selected_self_native_id.is_some()))) {
                69
            } else if self.samples.iter().any(|s| {
                s.compensation_palette.as_ref()
                    .and_then(|p| p.frozen.as_ref())
                    .and_then(|f| f.native_calibration.as_ref())
                    .and_then(|c| c.setup_inventory.as_ref())
                    .is_some_and(|rows| rows.iter().any(|row| row.library_metadata.is_some()
                        || row.imported_from.as_ref().is_some_and(|r| r.catalog.is_some())))
            }) || self.spectral_specimens.iter().any(|group| {
                group.config.native_projection.as_ref().and_then(|n| n.rebuild.as_ref())
                    .is_some_and(|c| c.setup_library_metadata.is_some())
            }) {
                68
            } else if self.samples.iter().any(|s| {
                s.compensation_palette.as_ref()
                    .and_then(|p| p.frozen.as_ref())
                    .and_then(|f| f.native_calibration.as_ref())
                    .and_then(|c| c.setup_inventory.as_ref())
                    .is_some_and(|rows| rows.iter().any(|row| row.imported_from.as_ref()
                        .is_some_and(|record| record.origin.specimen.is_some())))
            }) {
                67
            } else if self.samples.iter().any(|s| {
                s.compensation_palette.as_ref()
                        .and_then(|p| p.frozen.as_ref())
                        .and_then(|f| f.native_calibration.as_ref())
                        .and_then(|c| c.setup_inventory.as_ref())
                        .is_some_and(|rows| rows.iter().any(|row| row.imported_from.is_some()
                            || matches!(row.identity, crate::native_copied_calibration::inventory::NativeSetupIdentity::ImportedLibrary { .. })))
            }) {
                66
            } else if self.samples.iter().any(|s| {
                s.compensation_palette
                    .as_ref()
                    .and_then(|p| p.frozen.as_ref())
                    .and_then(|f| f.native_calibration.as_ref())
                    .and_then(|c| c.setup_inventory.as_ref())
                    .is_some_and(|rows| rows.iter().any(|row| row.import_instrument.is_some()))
            }) || self.spectral_specimens.iter().any(|group| {
                group
                    .config
                    .native_projection
                    .as_ref()
                    .and_then(|n| n.rebuild.as_ref())
                    .is_some_and(|c| c.setup_import_instruments.is_some())
            }) {
                65
            } else if self.samples.iter().any(|s| {
                s.compensation_palette
                    .as_ref()
                    .and_then(|p| p.frozen.as_ref())
                    .and_then(|f| f.native_calibration.as_ref())
                    .is_some_and(|c| c.version >= 4)
            }) {
                64
            } else if self.samples.iter().any(|s| {
                s.compensation_palette
                    .as_ref()
                    .and_then(|p| p.frozen.as_ref())
                    .and_then(|f| f.native_calibration.as_ref())
                    .is_some_and(|c| c.version >= 3)
            }) || self.spectral_specimens.iter().any(|group| {
                group
                    .config
                    .native_projection
                    .as_ref()
                    .and_then(|native| native.rebuild.as_ref())
                    .is_some_and(|context| {
                        context.setup_control_order.is_some()
                            || context.setup_emissions.is_some()
                            || context.setup_source_names.is_some()
                            || context.setup_inventory_unavailable.is_some()
                    })
            }) {
                63
            } else if self.samples.iter().any(|s| {
                s.compensation_palette
                    .as_ref()
                    .and_then(|p| p.frozen.as_ref())
                    .and_then(|f| f.native_calibration.as_ref())
                    .is_some_and(|c| c.version == 2 || c.alternative_setup.is_some())
            }) {
                62
            } else if self.samples.iter().any(|s| {
                s.native_acquisition.is_some()
                    || s.compensation_palette
                        .as_ref()
                        .and_then(|p| p.frozen.as_ref())
                        .is_some_and(|f| f.native_calibration.is_some())
            }) {
                61
            } else if self.samples.iter().any(|s| {
                s.native_residual_snapshot.is_some()
                    || s.spectral_control.as_ref().is_some_and(|c| {
                        c.native_parameter_visibility.is_some()
                            || c.native_parameter_order.is_some()
                            || c.native_accepted_residual.as_ref().is_some_and(|r| {
                                !r.disabled_parameters.is_empty() || !r.hidden_parameters.is_empty()
                            })
                    })
            }) || self.spectral_specimens.iter().any(|g| {
                g.config
                    .native_projection
                    .as_ref()
                    .and_then(|n| n.owner_residual.as_ref())
                    .is_some_and(|r| {
                        !r.disabled_parameters.is_empty() || !r.hidden_parameters.is_empty()
                    })
            }) {
                60
            } else if self
                .spectral_specimens
                .iter()
                .any(|g| crate::native_af::profile(&g.config).is_some())
                || self.samples.iter().any(|s| {
                    s.spectral_control
                        .as_ref()
                        .is_some_and(|c| c.native_accepted_residual.is_some())
                })
            {
                59
            } else if self.spectral_specimens.iter().any(|g| {
                g.config
                    .native_projection
                    .as_ref()
                    .is_some_and(|n| n.owner_residual.is_some())
            }) {
                58
            } else if self.samples.iter().any(Sample::needs_manual_unmix)
                || self.spectral_specimens.iter().any(|g| {
                    g.config
                        .native_projection
                        .as_ref()
                        .is_some_and(|n| !n.library_groups.is_empty() || n.rebuild.is_some())
                })
            {
                57
            } else if self.spectral_specimens.iter().any(|g| {
                g.config
                    .native_projection
                    .as_ref()
                    .is_some_and(|n| !n.saved_library_sources.is_empty())
            }) {
                56
            } else if self
                .spectral_specimens
                .iter()
                .any(|g| crate::spectral_native_projection::uses_policy(&g.config))
            {
                55
            } else if self.samples.iter().any(|s| {
                s.compensation_palette
                    .as_ref()
                    .and_then(|p| p.frozen.as_ref())
                    .is_some_and(|f| {
                        f.sources.iter().any(|r| {
                            r.options.iter().any(|o| {
                                matches!(
                                    o.origin,
                                    crate::spectral_specimen::SourceSelection::OwnerBaseline
                                )
                            })
                        })
                    })
            }) || self
                .spectral_specimens
                .iter()
                .any(|g| g.config.saved_baseline.is_some())
                || self.samples.iter().any(|s| {
                    s.spectral_control
                        .as_ref()
                        .is_some_and(|c| c.saved_assembly.is_some())
                })
            {
                54
            } else if self
                .ordinary_specimens
                .iter()
                .any(|g| g.saved_baseline.is_some())
                || self.samples.iter().any(|s| {
                    s.ordinary_source
                        .as_ref()
                        .is_some_and(|r| r.last_source.is_some())
                        || s.has_ordinary_link_policy()
                })
            {
                53
            } else if self
                .spectral_specimens
                .iter()
                .any(|g| g.config.residual_sparse_publication)
                || self.samples.iter().any(|s| {
                    s.compensation_palette
                        .as_ref()
                        .and_then(|p| p.frozen.as_ref())
                        .is_some_and(|f| f.residual_full_matrix)
                        || s.spectral_control.iter().any(|c| {
                            c.source_model
                                .iter()
                                .chain(c.pending_model.iter())
                                .any(|m| m.residual_full_matrix)
                        })
                })
            {
                52
            } else if self.samples.iter().any(|s| {
                s.compensation_state
                    .iter()
                    .chain(
                        s.spectral_control
                            .iter()
                            .flat_map(|c| c.source_model.iter().chain(c.pending_model.iter())),
                    )
                    .any(|m| m.residual_full_matrix)
            }) {
                51
            } else if self.samples.iter().any(|s| {
                s.compensation_palette
                    .as_ref()
                    .and_then(|p| p.frozen.as_ref())
                    .is_some_and(crate::fcs_spectral_model::needs_instrument_contract)
            }) {
                50
            } else if self.samples.iter().any(|s| {
                s.fcs_spectral_basis.is_some()
                    || s.compensation_palette
                        .as_ref()
                        .and_then(|p| p.frozen.as_ref())
                        .is_some_and(crate::fcs_spectral_model::has_import_context)
            }) {
                49
            } else if self.samples.iter().any(|s| s.is_only_unmixed()) {
                48
            } else if self
                .samples
                .iter()
                .any(|s| s.fcs_import_basis.as_ref().is_some_and(|b| b.version == 3))
            {
                47
            } else if self
                .samples
                .iter()
                .any(|s| s.fcs_import_basis.as_ref().is_some_and(|b| b.version == 2))
            {
                46
            } else if self.samples.iter().any(|s| s.fcs_import_basis.is_some()) {
                45
            } else if self
                .samples
                .iter()
                .any(|s| s.fcs_compensation_import.is_some())
            {
                44
            } else if self
                .ordinary_specimens
                .iter()
                .any(|g| g.config.reset_missing_negative)
            {
                43
            } else if self
                .ordinary_specimens
                .iter()
                .any(|g| g.config.controls.is_empty())
            {
                42
            } else if !self.ordinary_specimens.is_empty()
                || self
                    .samples
                    .iter()
                    .any(|s| s.ordinary_source.is_some() || s.ordinary_control.is_some())
            {
                41
            } else if self
                .samples
                .iter()
                .any(|s| s.plots.iter().any(|p| !p.show_outliers))
            {
                40
            } else if self
                .bivariate_settings
                .as_ref()
                .is_some_and(|s| s.plot_type == "contour" || s.contour_percent != 10)
                || self.samples.iter().any(|s| {
                    s.plots
                        .iter()
                        .any(|p| p.kind == "contour" || p.contour_percent != 10)
                })
            {
                39
            } else if self.has_automatic_axis_population() {
                38
            } else if self.samples.iter().any(|s| s.bivariate_view.is_some()) {
                37
            } else if self.bivariate_settings.is_some() {
                36
            } else if self.samples.iter().any(|s| {
                s.acquisition_calibration.is_some()
                    || s.compensation_palette
                        .as_ref()
                        .and_then(|p| p.frozen.as_ref())
                        .is_some_and(|f| f.calibration_context.is_some())
            }) {
                35
            } else if self.samples.iter().any(|s| {
                s.compensation_state
                    .iter()
                    .chain(
                        s.spectral_control
                            .iter()
                            .flat_map(|c| c.source_model.iter().chain(c.pending_model.iter())),
                    )
                    .any(CompensationState::is_empty_spectral)
            }) {
                34
            } else if self.samples.iter().any(|s| {
                s.compensation_palette
                    .as_ref()
                    .is_some_and(|p| p.frozen.is_some())
            }) {
                33
            } else if self
                .samples
                .iter()
                .any(|s| s.compensation_palette.is_some())
            {
                32
            } else if self.samples.iter().any(|s| {
                s.reference_spectra
                    .as_ref()
                    .and_then(|p| p.input.background.as_ref())
                    .is_some_and(|b| !b.mode.is_gate())
            }) || self
                .spectral_specimens
                .iter()
                .any(|s| s.config.backgrounds.iter().any(|b| !b.mode.is_gate()))
            {
                31
            } else if self.samples.iter().any(|s| {
                s.reference_spectra
                    .as_ref()
                    .is_some_and(|p| p.input.controls.iter().any(|c| !c.negative.mode.is_gate()))
            }) {
                30
            } else if self.samples.iter().any(|s| {
                s.control_gate_groups
                    .iter()
                    .any(|g| g.main_gate_id.is_some() && g.raw_geometry.main.is_none())
            }) {
                29
            } else if self.samples.iter().any(|s| {
                s.control_gate_groups
                    .iter()
                    .any(|g| g.scatter_channels.is_some() && g.main_gate_id.is_none())
            }) {
                28
            } else if self.samples.iter().any(|s| {
                s.auto_compensation
                    .as_ref()
                    .is_some_and(|setup| !setup.input.empty_population_policy.is_require_events())
            }) {
                27
            } else if self.samples.iter().any(|s| {
                s.plots
                    .iter()
                    .any(|p| p.logicle_settings.values().any(|v| v.expired))
            }) {
                26
            } else if self
                .samples
                .iter()
                .any(|s| s.plots.iter().any(|p| !p.axis_minima.is_empty()))
            {
                25
            } else if self
                .samples
                .iter()
                .any(|s| s.plots.iter().any(|p| !p.logicle_settings.is_empty()))
            {
                24
            } else if self.samples.iter().any(|s| {
                s.gates
                    .iter()
                    .any(|g| g.geometry().is_some_and(|g| g.ellipse_frame.is_some()))
            }) {
                23
            } else if self
                .samples
                .iter()
                .any(|s| s.plots.iter().any(|p| !p.axis_ranges.is_auto()))
            {
                22
            } else if self
                .spectral_specimens
                .iter()
                .any(|s| !s.stain_gate_records.is_empty())
            {
                21
            } else if self.samples.iter().any(|s| {
                s.control_gate_groups
                    .iter()
                    .any(|g| g.inspection_source_parameter.is_some())
            }) {
                20
            } else if self.samples.iter().any(|s| {
                s.plots.iter().any(|p| {
                    p.spectrum
                        .as_ref()
                        .is_some_and(|c| !c.display_policy.is_continuous())
                })
            }) {
                19
            } else if self.samples.iter().any(|s| {
                s.plots.iter().any(|p| {
                    p.spectrum
                        .as_ref()
                        .is_some_and(|c| !c.auto_range.is_full_extent() || c.log_floor != 1.)
                })
            }) {
                18
            } else if self
                .samples
                .iter()
                .any(|s| s.plots.iter().any(|p| p.spectrum.is_some()))
            {
                17
            } else if self.samples.iter().any(|s| {
                s.control_gate_groups
                    .iter()
                    .any(|g| !g.input.purpose.is_ordinary())
            }) {
                16
            } else if self.experiment_hierarchy.is_some() {
                15
            } else {
                14
            },
            session: self,
        })
        .map_err(|e| e.to_string())
    }
    pub fn import_project(&mut self, text: &str) -> Result<Value, String> {
        self.import_with_source(text, #[cfg(any(feature="server-channels",test))] None)
    }
    pub(crate) fn import_with_source(
        &mut self,
        text: &str,
        #[cfg(any(feature="server-channels",test))] limits: Option<crate::acquisition_limits::Staged>,
    ) -> Result<Value, String> {
        #[derive(Deserialize)]
        struct Project {
            format: String,
            version: u32,
            session: Value,
        }
        let mut project: Project =
            serde_json::from_str(text).map_err(|e| format!("项目JSON无效: {e}"))?;
        if project.format != "flowforge-project" || !matches!(project.version, 1..=78) {
            return Err("不支持的项目版本".into());
        }
        if project.version < 78 && project.session["samples"].as_array().is_some_and(|samples|
            samples.iter().any(|s| !s["suppress_source_location"].is_null() || !s["imported_keyword_aliases"].is_null())) {
            return Err("Planned location or keyword overrides require project version 78".into());
        }
        if project.version < 77 && project.session["samples"].as_array().is_some_and(|samples|
            samples.iter().any(|s| !s["annotations"]["statistics"].is_null() ||
                s["annotations"]["keywords"].as_object().is_some_and(|m| m.keys().any(|k| k.starts_with('#'))))) {
            return Err("Statistical or # keywords require project version 77".into());
        }
        if project.version < 76 && project.session["samples"].as_array().is_some_and(|samples|
            samples.iter().any(|s| !s["annotations"].is_null())) {
            return Err("Sample annotations require project version 76".into());
        }
        if project.version < 75 && project.session["samples"].as_array().is_some_and(|samples|
            samples.iter().any(|s| !s["post_gain"].is_null())) {
            return Err("Post gain requires project version 75".into());
        }
        if project.version < 74 && project.session["samples"].as_array().is_some_and(|samples| {
            samples.iter().any(|s| serde_json::from_value::<crate::workbench::Location>(s["manual_location"].clone())
                .is_ok_and(|loc| !loc.standard96()))
        }) {
            return Err("Locations outside a 96-well plate require project version 74".into());
        }
        if project.version < 73 && project.session["samples"].as_array().is_some_and(|samples| {
            samples.iter().any(|s| s["gates"].as_array().is_some_and(|gates| {
                gates.iter().any(|g| g["shape"]["type"] == "quadrant")
            }))
        }) {
            return Err("Tilted quadrant gates require project version 73".into());
        }
        if project.version < 72 && project.session["samples"].as_array().is_some_and(|samples| {
            samples.iter().any(|s| !s["display_name"].is_null())
        }) {
            return Err("Sample display names require project version 72".into());
        }
        if project.version < 71 && project.session["samples"].as_array().is_some_and(|samples| {
            samples.iter().any(|s| s["gates"].as_array().is_some_and(|gates| {
                gates.iter().any(|g| !g["polygon_rule"].is_null())
            }))
        }) {
            return Err("NCF polygon membership requires project version 71".into());
        }
        if project.version < 70 && project.session["samples"].as_array().is_some_and(|samples| samples.iter().any(|s| !s["manual_location"].is_null())) {
            return Err("Manual plate locations require project version 70".into());
        }
        if project.version < 69 {
            let pending = project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.pointer("/spectral_control/native_reference_pending")
                            .is_some_and(|v| !v.is_null())
                    })
                });
            let raw_self_ids = project
                .session
                .get("spectral_specimens")
                .and_then(Value::as_array)
                .is_some_and(|groups| {
                    groups.iter().any(|g| {
                        g.pointer("/config/native_projection/rebuild/source_registry/controls")
                            .and_then(Value::as_array)
                            .is_some_and(|rows| {
                                rows.iter().any(|r| {
                                    r.get("selected_self_native_id")
                                        .is_some_and(|v| !v.is_null())
                                })
                            })
                    })
                });
            if pending || raw_self_ids {
                return Err("Native independent reference pending state and raw self-source IDs require project version 69".into());
            }
        }
        if project.version < 68 {
            let copied = project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|sample| {
                        sample
                            .pointer(
                                "/compensation_palette/frozen/native_calibration/setup_inventory",
                            )
                            .and_then(Value::as_array)
                            .is_some_and(|rows| {
                                rows.iter().any(|row| {
                                    row.get("library_metadata").is_some_and(|v| !v.is_null())
                                        || row
                                            .pointer("/imported_from/catalog")
                                            .is_some_and(|v| !v.is_null())
                                })
                            })
                    })
                });
            let live = project
                .session
                .get("spectral_specimens")
                .and_then(Value::as_array)
                .is_some_and(|groups| {
                    groups.iter().any(|group| {
                        group
                            .pointer("/config/native_projection/rebuild/setup_library_metadata")
                            .is_some_and(|v| !v.is_null())
                    })
                });
            if copied || live {
                return Err("Native library source metadata requires project version 68".into());
            }
        }
        if project.version < 67
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|sample| {
                        sample
                            .pointer(
                                "/compensation_palette/frozen/native_calibration/setup_inventory",
                            )
                            .and_then(Value::as_array)
                            .is_some_and(|rows| {
                                rows.iter().any(|row| {
                                    row.pointer("/imported_from/origin/specimen")
                                        .is_some_and(|value| !value.is_null())
                                })
                            })
                    })
                })
        {
            return Err("Native specimen library origins require project version 67".into());
        }
        if project.version < 66
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|sample| {
                        sample
                            .pointer(
                                "/compensation_palette/frozen/native_calibration/setup_inventory",
                            )
                            .and_then(Value::as_array)
                            .is_some_and(|rows| {
                                rows.iter().any(|row| {
                                    row.get("imported_from").is_some_and(|v| !v.is_null())
                                        || row.pointer("/identity/kind").and_then(Value::as_str)
                                            == Some("imported_library")
                                })
                            })
                    })
                })
        {
            return Err("Native library import instances require project version 66".into());
        }
        if project.version < 65 {
            let copied = project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|sample| {
                        sample
                            .pointer(
                                "/compensation_palette/frozen/native_calibration/setup_inventory",
                            )
                            .and_then(Value::as_array)
                            .is_some_and(|rows| {
                                rows.iter().any(|row| {
                                    row.get("import_instrument").is_some_and(|v| !v.is_null())
                                })
                            })
                    })
                });
            let live = project
                .session
                .get("spectral_specimens")
                .and_then(Value::as_array)
                .is_some_and(|groups| {
                    groups.iter().any(|group| {
                        group
                            .pointer("/config/native_projection/rebuild/setup_import_instruments")
                            .is_some_and(|v| !v.is_null())
                    })
                });
            if copied || live {
                return Err(
                    "Source-owned native import instrument evidence requires project version 65"
                        .into(),
                );
            }
        }
        if project.version < 64
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|sample| {
                        sample
                            .pointer("/compensation_palette/frozen/native_calibration")
                            .is_some_and(|context| {
                                context
                                    .get("version")
                                    .and_then(Value::as_u64)
                                    .is_some_and(|v| v >= 4)
                                    || context
                                        .get("accepted_template")
                                        .is_some_and(|v| !v.is_null())
                                    || context
                                        .get("vacant_sources")
                                        .is_some_and(|v| v.as_array().is_none_or(|a| !a.is_empty()))
                            })
                    })
                })
        {
            return Err("Native copied source removal requires project version 64".into());
        }
        if project.version < 63 {
            let copied = project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|sample| {
                        sample
                            .pointer("/compensation_palette/frozen/native_calibration")
                            .is_some_and(|context| {
                                context
                                    .get("version")
                                    .and_then(Value::as_u64)
                                    .is_some_and(|v| v >= 3)
                                    || context.get("setup_inventory").is_some_and(|v| !v.is_null())
                            })
                    })
                });
            let sources = project
                .session
                .get("spectral_specimens")
                .and_then(Value::as_array)
                .is_some_and(|groups| {
                    groups.iter().any(|group| {
                        group
                            .pointer("/config/native_projection/rebuild")
                            .is_some_and(|context| {
                                [
                                    "setup_control_order",
                                    "setup_emissions",
                                    "setup_source_names",
                                    "setup_inventory_unavailable",
                                ]
                                .iter()
                                .any(|field| context.get(*field).is_some_and(|v| !v.is_null()))
                            })
                    })
                });
            if copied || sources {
                return Err("Native complete setup inventory requires project version 63".into());
            }
        }
        if project.version < 62
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.pointer("/compensation_palette/frozen/native_calibration")
                            .is_some_and(|c| {
                                c.get("version").and_then(Value::as_u64) == Some(2)
                                    || c.get("alternative_setup").is_some_and(|v| !v.is_null())
                            })
                    })
                })
        {
            return Err("Native alternative setup lifecycle requires project version 62".into());
        }
        if project.version < 61
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("native_acquisition").is_some_and(|v| !v.is_null())
                            || s.pointer("/compensation_palette/frozen/native_calibration")
                                .is_some_and(|v| !v.is_null())
                    })
                })
        {
            return Err(
                "Native acquisition and copied reference evidence require project version 61"
                    .into(),
            );
        }
        if project.version < 60 {
            let sample_state = project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("native_residual_snapshot")
                            .is_some_and(|v| !v.is_null())
                            || s.pointer("/spectral_control/native_parameter_order")
                                .is_some_and(|v| !v.is_null())
                            || s.pointer("/spectral_control/native_parameter_visibility")
                                .is_some_and(|v| !v.is_null())
                            || ["disabled_parameters", "hidden_parameters"]
                                .iter()
                                .any(|field| {
                                    s.pointer(&format!(
                                        "/spectral_control/native_accepted_residual/{field}"
                                    ))
                                    .and_then(Value::as_array)
                                    .is_some_and(|v| !v.is_empty())
                                })
                    })
                });
            let owner_masks = project
                .session
                .get("spectral_specimens")
                .and_then(Value::as_array)
                .is_some_and(|groups| {
                    groups.iter().any(|g| {
                        ["disabled_parameters", "hidden_parameters"]
                            .iter()
                            .any(|field| {
                                g.pointer(&format!(
                                    "/config/native_projection/owner_residual/{field}"
                                ))
                                .and_then(Value::as_array)
                                .is_some_and(|v| !v.is_empty())
                            })
                    })
                });
            if sample_state || owner_masks {
                return Err(
                    "Native parameter visibility and residual masks require project version 60"
                        .into(),
                );
            }
        }
        if project.version < 59
            && (project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.pointer("/spectral_control/native_accepted_residual")
                            .is_some_and(|v| !v.is_null())
                    })
                })
                || project
                    .session
                    .get("spectral_specimens")
                    .and_then(serde_json::Value::as_array)
                    .is_some_and(|groups| {
                        groups.iter().any(|g| {
                            g.pointer("/config/native_projection/af_profile")
                                .is_some_and(|v| !v.is_null())
                        })
                    }))
        {
            return Err("Native AF ownership requires project version 59".into());
        }
        if project.version < 58
            && project
                .session
                .get("spectral_specimens")
                .and_then(Value::as_array)
                .is_some_and(|groups| {
                    groups.iter().any(|g| {
                        g.pointer("/config/native_projection/owner_residual")
                            .is_some_and(|v| !v.is_null())
                    })
                })
        {
            return Err("Native owner residual state requires project version 58".into());
        }
        if project.version < 57
            && (project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.pointer("/spectral_control/manual_unmix_required")
                            == Some(&Value::Bool(true))
                    })
                })
                || project
                    .session
                    .get("spectral_specimens")
                    .and_then(Value::as_array)
                    .is_some_and(|groups| {
                        groups.iter().any(|g| {
                            g.pointer("/config/native_projection").is_some_and(|n| {
                                n.get("library_groups")
                                    .is_some_and(|v| !v.as_object().is_some_and(|m| m.is_empty()))
                                    || n.get("rebuild").is_some_and(|v| !v.is_null())
                            })
                        })
                    }))
        {
            return Err(
                "Native spectral rebuild and manual unmix availability require project version 57"
                    .into(),
            );
        }
        if project.version < 56
            && project
                .session
                .get("spectral_specimens")
                .and_then(Value::as_array)
                .is_some_and(|groups| {
                    groups.iter().any(|g| {
                        g.get("config")
                            .and_then(|c| c.get("native_projection"))
                            .and_then(|n| n.get("saved_library_sources"))
                            .is_some_and(|v| !v.as_object().is_some_and(|m| m.is_empty()))
                    })
                })
        {
            return Err("Saved native library source state requires project version 56".into());
        }
        if project.version < 55
            && project
                .session
                .get("spectral_specimens")
                .and_then(Value::as_array)
                .is_some_and(|groups| {
                    groups.iter().any(|g| {
                        g.get("config")
                            .is_some_and(crate::spectral_native_projection::has_policy)
                    })
                })
        {
            return Err(
                "Native spectral member policies and projection require project version 55".into(),
            );
        }
        if project.version < 54
            && (project
                .session
                .get("spectral_specimens")
                .and_then(Value::as_array)
                .is_some_and(|groups| {
                    groups.iter().any(|g| {
                        g.get("config")
                            .and_then(|c| c.get("saved_baseline"))
                            .is_some_and(|v| !v.is_null())
                    })
                })
                || project
                    .session
                    .get("samples")
                    .and_then(Value::as_array)
                    .is_some_and(|samples| {
                        samples.iter().any(|s| {
                            s.get("spectral_control")
                                .and_then(|c| c.get("saved_assembly"))
                                .is_some_and(|v| !v.is_null())
                        })
                    })
                || crate::spectral_saved::has_owner_baseline_selection(&project.session))
        {
            return Err("Saved spectral owner baselines require project version 54".into());
        }
        if project.version < 53
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|sample| {
                        sample
                            .get("original")
                            .and_then(|v| v.get("metadata"))
                            .and_then(|v| v.get("$FLOWFORGE_NCF_SNAPSHOT"))
                            .and_then(Value::as_str)
                            .is_some_and(crate::ordinary_saved::has_link_eligibility_policy)
                    })
                })
        {
            return Err("NCF acquisition link eligibility requires project version 53".into());
        }
        if project.version < 53
            && (project
                .session
                .get("ordinary_specimens")
                .and_then(Value::as_array)
                .is_some_and(|groups| {
                    groups
                        .iter()
                        .any(|g| g.get("saved_baseline").is_some_and(|v| !v.is_null()))
                })
                || project
                    .session
                    .get("samples")
                    .and_then(Value::as_array)
                    .is_some_and(|samples| {
                        samples.iter().any(|s| {
                            s.get("ordinary_source")
                                .and_then(|r| r.get("last_source"))
                                .is_some_and(|v| !v.is_null())
                        })
                    }))
        {
            return Err("Saved ordinary specimen baselines require project version 53".into());
        }
        if project.version < 52
            && project
                .session
                .get("spectral_specimens")
                .and_then(Value::as_array)
                .is_some_and(|groups| {
                    groups.iter().any(|g| {
                        g.pointer("/config/residual_sparse_publication")
                            .and_then(Value::as_bool)
                            == Some(true)
                    })
                })
        {
            return Err("Sparse residual publication requires project version 52".into());
        }
        if project.version < 52
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        [
                            "/compensation_palette/frozen/residual_full_matrix",
                            "/spectral_control/source_model/residual_full_matrix",
                            "/spectral_control/pending_model/residual_full_matrix",
                        ]
                        .iter()
                        .any(|p| s.pointer(p).and_then(Value::as_bool) == Some(true))
                    })
                })
        {
            return Err(
                "Shared and frozen full residual matrices require project version 52".into(),
            );
        }
        if project.version < 51
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        [
                            "/compensation_state/residual_full_matrix",
                            "/spectral_control/source_model/residual_full_matrix",
                            "/spectral_control/pending_model/residual_full_matrix",
                        ]
                        .iter()
                        .any(|p| s.pointer(p).and_then(Value::as_bool) == Some(true))
                    })
                })
        {
            return Err("Full spectral residual matrices require project version 51".into());
        }
        if project.version < 50
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.pointer("/compensation_palette/frozen/calibration/kind")
                            .and_then(Value::as_str)
                            == Some("fcs_spectral_import")
                            && s.pointer("/compensation_palette/frozen/calibration/version")
                                .and_then(Value::as_u64)
                                .is_some_and(|v| v >= 2)
                    })
                })
        {
            return Err("Instrument-aware spectral calibration requires project version 50".into());
        }
        if project.version < 49
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("fcs_spectral_basis").is_some()
                            || s.pointer("/compensation_palette/frozen/calibration/kind")
                                .and_then(Value::as_str)
                                == Some("fcs_spectral_import")
                    })
                })
        {
            return Err("Detector spectral input requires project version 49".into());
        }
        if project.version < 48
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("fcs_unmixed_basis").is_some()
                            || s["compensation_state"]["method"] == "unmixed"
                    })
                })
        {
            return Err("Only-unmixed input requires project version 48".into());
        }
        if project.version < 47
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s["fcs_import_basis"]["version"]
                            .as_u64()
                            .is_some_and(|v| v >= 3)
                    })
                })
        {
            return Err("Expanded FCS import basis requires project version 47".into());
        }
        if project.version < 46
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s["fcs_import_basis"].get("channel_names").is_some()
                            || s["fcs_import_basis"]["version"]
                                .as_u64()
                                .is_some_and(|v| v >= 2)
                    })
                })
        {
            return Err("Native detector import basis requires project version 46".into());
        }
        if project.version < 45
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| samples.iter().any(|s| s.get("fcs_import_basis").is_some()))
        {
            return Err("FCS import basis requires project version 45".into());
        }
        if project.version < 44
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples
                        .iter()
                        .any(|s| s.get("fcs_compensation_import").is_some())
                })
        {
            return Err("FCS compensation import report requires project version 44".into());
        }
        if project.version < 43
            && project
                .session
                .get("ordinary_specimens")
                .and_then(Value::as_array)
                .is_some_and(|groups| {
                    groups
                        .iter()
                        .any(|g| g["config"].get("reset_missing_negative").is_some())
                })
        {
            return Err(
                "Ordinary missing-negative reset policy requires project version 43".into(),
            );
        }
        if project.version < 42
            && project
                .session
                .get("ordinary_specimens")
                .and_then(Value::as_array)
                .is_some_and(|groups| {
                    groups.iter().any(|g| {
                        g["config"]["controls"]
                            .as_array()
                            .is_some_and(Vec::is_empty)
                    })
                })
        {
            return Err("Empty ordinary specimen requires project version 42".into());
        }
        if project.version < 41
            && (project.session.get("ordinary_specimens").is_some()
                || project
                    .session
                    .get("samples")
                    .and_then(Value::as_array)
                    .is_some_and(|samples| {
                        samples.iter().any(|s| {
                            s.get("ordinary_source").is_some()
                                || s.get("ordinary_control").is_some()
                        })
                    })
                || project
                    .session
                    .get("experiment_hierarchy")
                    .and_then(|h| h.get("nodes"))
                    .and_then(Value::as_array)
                    .is_some_and(|nodes| {
                        nodes
                            .iter()
                            .any(|n| n["control"]["kind"] == "ordinary_specimen")
                    }))
        {
            return Err("Ordinary specimen ownership requires project version 41".into());
        }
        if project.version < 40
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("plots")
                            .and_then(Value::as_array)
                            .is_some_and(|plots| {
                                plots.iter().any(|p| p.get("show_outliers").is_some())
                            })
                    })
                })
        {
            return Err("Outlier visibility settings require project version 40".into());
        }
        if project.version < 39 {
            let contour =
                |v: &Value, key: &str| v[key] == "contour" || v.get("contour_percent").is_some();
            if project
                .session
                .get("bivariate_settings")
                .is_some_and(|v| contour(v, "plot_type"))
                || project
                    .session
                    .get("samples")
                    .and_then(Value::as_array)
                    .is_some_and(|samples| {
                        samples.iter().any(|s| {
                            s.get("plots")
                                .and_then(Value::as_array)
                                .is_some_and(|plots| plots.iter().any(|p| contour(p, "kind")))
                        })
                    })
            {
                return Err("Contour plots and level settings require project version 39".into());
            }
        }
        if project.version < 37
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples
                        .iter()
                        .any(|s| s.get("bivariate_view").is_some_and(|v| !v.is_null()))
                })
        {
            return Err("Bivariate sample views require project version 37".into());
        }
        if project.version < 36
            && project
                .session
                .get("bivariate_settings")
                .is_some_and(|s| !s.is_null())
        {
            return Err("Bivariate display settings require project version 36".into());
        }
        if project.version < 35
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("acquisition_calibration")
                            .is_some_and(|c| !c.is_null())
                            || s.pointer("/compensation_palette/frozen/calibration_context")
                                .is_some_and(|c| !c.is_null())
                    })
                })
        {
            return Err("Copied acquisition calibration requires project version 35".into());
        }
        if project.version < 34
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        [
                            "/compensation_state",
                            "/spectral_control/source_model",
                            "/spectral_control/pending_model",
                        ]
                        .iter()
                        .any(|path| {
                            s.pointer(path)
                                .and_then(|m| m.get("source_channels"))
                                .and_then(Value::as_array)
                                .is_some_and(Vec::is_empty)
                        })
                    })
                })
        {
            return Err("Empty spectral models require project version 34".into());
        }
        if project.version < 33
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.pointer("/compensation_palette/frozen")
                            .is_some_and(|v| !v.is_null())
                    })
                })
        {
            return Err("Frozen reference snapshots require project version 33".into());
        }
        if project.version < 32
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples
                        .iter()
                        .any(|s| s.get("compensation_palette").is_some_and(|p| !p.is_null()))
                })
        {
            return Err("Copied spectral selections require project version 32".into());
        }
        if project.version < 31 {
            let mode = |b: &Value| b.get("mode").is_some_and(|m| m != "gate");
            let reference = project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.pointer("/reference_spectra/input/background")
                            .is_some_and(mode)
                    })
                });
            let specimens = project
                .session
                .get("spectral_specimens")
                .and_then(Value::as_array)
                .is_some_and(|groups| {
                    groups.iter().any(|g| {
                        g.pointer("/config/backgrounds")
                            .and_then(Value::as_array)
                            .is_some_and(|rows| rows.iter().any(mode))
                    })
                });
            if reference || specimens {
                return Err(
                    "Automatic background Main selection requires project version 31".into(),
                );
            }
        }
        if project.version < 30
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.pointer("/reference_spectra/input/controls")
                            .and_then(Value::as_array)
                            .is_some_and(|controls| {
                                controls.iter().any(|c| {
                                    c.pointer("/negative/mode")
                                        .is_some_and(|mode| mode != "gate")
                                })
                            })
                    })
                })
        {
            return Err("Reference negative selection modes require project version 30".into());
        }
        if project.version < 29
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("control_gate_groups")
                            .and_then(Value::as_array)
                            .is_some_and(|groups| {
                                groups.iter().any(|g| {
                                    g.get("main_gate_id").is_some_and(|id| !id.is_null())
                                        && g.get("raw_geometry")
                                            .and_then(|raw| raw.get("main"))
                                            .is_none_or(Value::is_null)
                                })
                            })
                    })
                })
        {
            return Err("Manually adopted Main requires project version 29".into());
        }
        if project.version < 28
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("control_gate_groups")
                            .and_then(Value::as_array)
                            .is_some_and(|groups| {
                                groups.iter().any(|g| {
                                    g.get("scatter_channels").is_some_and(|v| !v.is_null())
                                        && g.get("main_gate_id").is_none_or(Value::is_null)
                                })
                            })
                    })
                })
        {
            return Err("Retained control scatter without Main requires project version 28".into());
        }
        if project.version < 27
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.pointer("/auto_compensation/input/empty_population_policy")
                            .is_some_and(|v| v != "require_events")
                    })
                })
        {
            return Err("Empty population policy requires project version 27".into());
        }
        if project.version < 26
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("plots")
                            .and_then(Value::as_array)
                            .is_some_and(|plots| {
                                plots.iter().any(|p| {
                                    p.get("logicle_settings")
                                        .and_then(Value::as_object)
                                        .is_some_and(|settings| {
                                            settings
                                                .values()
                                                .any(|setting| setting.get("expired").is_some())
                                        })
                                })
                            })
                    })
                })
        {
            return Err("Logicle invalidation requires project version 26".into());
        }
        if project.version < 25
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("plots")
                            .and_then(Value::as_array)
                            .is_some_and(|plots| {
                                plots
                                    .iter()
                                    .any(|p| p.get("axis_minima").is_some_and(|v| !v.is_null()))
                            })
                    })
                })
        {
            return Err("Axis minimum memory requires project version 25".into());
        }
        if project.version < 24
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("plots")
                            .and_then(Value::as_array)
                            .is_some_and(|plots| {
                                plots.iter().any(|p| {
                                    p.get("logicle_settings").is_some_and(|v| !v.is_null())
                                })
                            })
                    })
                })
        {
            return Err("Parameter Logicle settings require project version 24".into());
        }
        if project.version < 23
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("gates")
                            .and_then(Value::as_array)
                            .is_some_and(|gates| {
                                gates
                                    .iter()
                                    .any(|g| g.get("ellipse_frame").is_some_and(|v| !v.is_null()))
                            })
                    })
                })
        {
            return Err("Canonical ellipse frames require project version 23".into());
        }
        if project.version < 22
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("plots")
                            .and_then(Value::as_array)
                            .is_some_and(|plots| {
                                plots
                                    .iter()
                                    .any(|p| p.get("axis_ranges").is_some_and(|v| !v.is_null()))
                            })
                    })
                })
        {
            return Err("Ordinary axis ranges require project version 22".into());
        }
        if project.version < 21
            && project
                .session
                .get("spectral_specimens")
                .and_then(Value::as_array)
                .is_some_and(|groups| {
                    groups.iter().any(|g| {
                        g.get("stain_gate_records")
                            .is_some_and(|v| v.as_array().is_none_or(|a| !a.is_empty()))
                    })
                })
        {
            return Err("Saved stain gate records require project version 21".into());
        }
        if project.version < 20
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("control_gate_groups")
                            .and_then(Value::as_array)
                            .is_some_and(|groups| {
                                groups.iter().any(|g| {
                                    g.get("inspection_source_parameter")
                                        .is_some_and(|v| !v.is_null())
                                })
                            })
                    })
                })
        {
            return Err(
                "Retained raw control inspection source requires project version 20".into(),
            );
        }
        if project.version < 19
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("plots")
                            .and_then(Value::as_array)
                            .is_some_and(|plots| {
                                plots.iter().any(|p| {
                                    p.get("spectrum").filter(|c| !c.is_null()).is_some_and(|c| {
                                        c.get("display_policy").is_some_and(|v| {
                                            v.as_str() != Some("continuous_f64_v1")
                                        })
                                    })
                                })
                            })
                    })
                })
        {
            return Err("Spectrum float32 grid display requires project version 19".into());
        }
        if project.version < 18
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("plots")
                            .and_then(Value::as_array)
                            .is_some_and(|plots| {
                                plots.iter().any(|p| {
                                    p.get("spectrum").filter(|c| !c.is_null()).is_some_and(|c| {
                                        c.get("auto_range")
                                            .is_some_and(|m| m.as_str() != Some("full_extent"))
                                            || c.get("log_floor")
                                                .is_some_and(|v| v.as_f64() != Some(1.))
                                    })
                                })
                            })
                    })
                })
        {
            return Err(
                "Spectrum staircase and explicit Log10 floor require project version 18".into(),
            );
        }
        if project.version < 17
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("plots")
                            .and_then(Value::as_array)
                            .is_some_and(|plots| {
                                plots.iter().any(|p| {
                                    p["kind"] == "spectrum"
                                        || p.get("spectrum").is_some_and(|v| !v.is_null())
                                })
                            })
                    })
                })
        {
            return Err("Spectrum plots require project version 17".into());
        }
        if project.version < 16
            && project
                .session
                .get("samples")
                .and_then(Value::as_array)
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s.get("control_gate_groups")
                            .and_then(Value::as_array)
                            .is_some_and(|groups| {
                                groups.iter().any(|g| {
                                    g.get("input").is_some_and(|i| {
                                        i.get("purpose")
                                            .is_some_and(|p| p.as_str() != Some("ordinary"))
                                            || i.get("spectral_profile").is_some_and(|p| {
                                                p.get("kind").and_then(Value::as_str)
                                                    != Some("generic")
                                            })
                                    })
                                })
                            })
                    })
                })
        {
            return Err("Spectral control gate generation requires project version 16".into());
        }
        if project.version < 15
            && project
                .session
                .get("experiment_hierarchy")
                .is_some_and(|h| !h.is_null())
        {
            return Err("Experiment organization requires project version 15".into());
        }
        fn has_automatic_basis(value: &Value) -> bool {
            match value {
                Value::Object(object) => {
                    object.get("automatic_basis").is_some_and(|v| !v.is_null())
                        || object
                            .iter()
                            .any(|(key, value)| key != "metadata" && has_automatic_basis(value))
                }
                Value::Array(values) => values.iter().any(has_automatic_basis),
                _ => false,
            }
        }
        if project.version < 14 && has_automatic_basis(&project.session) {
            return Err("Automatic common calibration requires project version 14".into());
        }
        // Family overrides change numerical meaning, including explicit empty/off lists.
        fn has_background_qc_families(value: &Value) -> bool {
            match value {
                Value::Object(object) => {
                    object
                        .get("background_qc_families")
                        .is_some_and(|v| !v.is_null())
                        || object
                            .get("qc_background_families")
                            .is_some_and(|v| v.as_object().is_some_and(|m| !m.is_empty()))
                        || object.iter().any(|(key, value)| {
                            key != "metadata" && has_background_qc_families(value)
                        })
                }
                Value::Array(values) => values.iter().any(has_background_qc_families),
                _ => false,
            }
        }
        if project.version < 13 && has_background_qc_families(&project.session) {
            return Err("Background QC family overrides require project version 13".into());
        }
        if project.version < 12
            && project.session["samples"]
                .as_array()
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s["declared_spectral_channels"]
                            .as_array()
                            .is_some_and(|c| !c.is_empty())
                            || s["working"]["unavailable_channels"]
                                .as_object()
                                .is_some_and(|c| !c.is_empty())
                            || s["spectral_control"]["empty_result"] == true
                    })
                })
        {
            return Err("Unavailable spectral outputs require project version 12".into());
        }
        // Inspect the entire persisted graph, including undo/redo snapshots and
        // pending/local source models, before deserialization can accept defaults.
        fn has_paired_spectral_state(value: &Value) -> bool {
            match value {
                Value::Object(object) => {
                    object
                        .get("paired")
                        .is_some_and(|v| v != &Value::Bool(false) && !v.is_null())
                        || object.get("spectral_bases").is_some_and(|v| !v.is_null())
                        || object
                            .iter()
                            .any(|(key, v)| key != "metadata" && has_paired_spectral_state(v))
                }
                Value::Array(values) => values.iter().any(has_paired_spectral_state),
                _ => false,
            }
        }
        if project.version < 11 && has_paired_spectral_state(&project.session) {
            return Err("Paired spectral workflows require project version 11".into());
        }
        if project.version < 10
            && project.session["spectral_specimens"]
                .as_array()
                .is_some_and(|groups| {
                    groups.iter().any(|g| {
                        g["config"]
                            .get("calibration_workflow")
                            .is_some_and(|c| !c.is_null())
                    })
                })
        {
            return Err("Calibrated spectral sharing requires project version 10".into());
        }
        if project.version < 9
            && project.session["spectral_specimens"]
                .as_array()
                .is_some_and(|groups| {
                    groups.iter().any(|g| {
                        g["config"]["control_materials"]
                            .as_object()
                            .is_some_and(|m| !m.is_empty())
                            || g["config"]["members"].as_array().is_some_and(|ms| {
                                ms.iter().any(|m| {
                                    m.get("background_policy").is_some_and(|p| !p.is_null())
                                })
                            })
                    })
                })
        {
            return Err("Material background policies require project version 9".into());
        }
        if project.version < 8
            && (project
                .session
                .get("smart_comp_audit")
                .and_then(Value::as_array)
                .is_some_and(|v| !v.is_empty())
                || project.session["samples"].as_array().is_some_and(|ss| {
                    ss.iter().any(|s| {
                        s["gates"]
                            .as_array()
                            .is_some_and(|gs| gs.iter().any(|g| g.get("quality").is_some()))
                    })
                }))
        {
            return Err("Smart analysis requires project version 8".into());
        }
        if project.version < 7 {
            let has_library = project
                .session
                .get("spectral_library")
                .and_then(Value::as_array)
                .is_some_and(|v| !v.is_empty());
            let mut has_new = false;
            if let Some(groups) = project
                .session
                .get_mut("spectral_specimens")
                .and_then(Value::as_array_mut)
            {
                for group in groups {
                    let cfg = &mut group["config"];
                    has_new |= cfg
                        .get("local_library")
                        .and_then(Value::as_array)
                        .is_some_and(|v| !v.is_empty())
                        || cfg.get("target_calibration").is_some_and(|v| !v.is_null());
                    for key in ["sources", "members"] {
                        if let Some(rows) = cfg.get(key).and_then(Value::as_array) {
                            for row in rows {
                                has_new |= row.get("selection").is_some()
                                    || row.get("unstained_owner").is_some_and(|v| !v.is_null())
                                    || row
                                        .get("active_unstained_owner")
                                        .is_some_and(|v| !v.is_null())
                                    || row.get("overrides").and_then(Value::as_array).is_some_and(
                                        |v| v.iter().any(|o| o.get("selection").is_some()),
                                    );
                            }
                        }
                    }
                    crate::spectral_specimen::migrate_config(cfg)?;
                }
            }
            if has_library || has_new {
                return Err(
                    "Tagged spectral library configuration requires project version 7".into(),
                );
            }
        }
        if project.version < 6
            && (project
                .session
                .get("spectral_specimens")
                .and_then(Value::as_array)
                .is_some_and(|v| !v.is_empty())
                || project
                    .session
                    .get("samples")
                    .and_then(Value::as_array)
                    .is_some_and(|samples| {
                        samples
                            .iter()
                            .any(|s| s.get("spectral_control").is_some_and(|v| !v.is_null()))
                    }))
        {
            return Err("Spectral specimens require project version 6".into());
        }
        if project.version >= 3 {
            let samples = project.session["samples"]
                .as_array()
                .ok_or("Project samples must be an array")?;
            if samples
                .iter()
                .any(|s| s.get("plots").is_none() || s.get("active_plot_id").is_none())
            {
                return Err(
                    "Version 3 samples require explicit plots and active_plot_id fields".into(),
                );
            }
        }
        if project.version < 4
            && project.session["samples"]
                .as_array()
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s["gates"]
                            .as_array()
                            .is_some_and(|gates| gates.iter().any(|g| g.get("logic").is_some()))
                    })
                })
        {
            return Err("Logical gates require project version 4".into());
        }
        if project.version < 5
            && project.session["samples"]
                .as_array()
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        ["auto_compensation", "reference_spectra"]
                            .iter()
                            .any(|key| s.get(key).is_some_and(|v| !v.is_null()))
                    })
                })
        {
            return Err("Persistent automatic compensation requires project version 5".into());
        }
        if project.version < 5
            && project.session["samples"]
                .as_array()
                .is_some_and(|samples| {
                    samples.iter().any(|s| {
                        s["control_gate_groups"]
                            .as_array()
                            .is_some_and(|groups| !groups.is_empty())
                    })
                })
        {
            return Err("Generated control-gate provenance requires project version 5".into());
        }
        let mut candidate: Session =
            serde_json::from_value(project.session).map_err(|e| e.to_string())?;
        if project.version < 38 && candidate.has_automatic_axis_population() {
            return Err(
                "Automatic Logicle population provenance requires project version 38".into(),
            );
        }
        if let Some(settings) = &candidate.bivariate_settings {
            settings.validate()?;
        }
        for sample in &candidate.samples {
            if let Some(view) = &sample.bivariate_view {
                view.validate()?;
            }
        }
        // Rebuild the source-bound input layer before any consumer validates models.
        // Never accept serialized derived arrays as an input basis.
        for sample in &mut candidate.samples {
            sample.original.validate()?;
            #[cfg(any(feature = "wasm", test))]
            {
                // Only continue an existing compact export after reopening.
                // An ordinary FCS import or a full working cache does not qualify.
                sample.compact_ncf_review = sample.working.is_none()
                    && sample.compensation_state.as_ref().is_some_and(|m| m.method == "compensation")
                    && sample.original.metadata.get("FLOWFORGE_INPUT").is_some_and(|v| v == ncf_review::INPUT);
            }
            sample.import_base_cache = sample
                .fcs_import_basis
                .as_ref()
                .map(|basis| basis.rebuild(&sample.original))
                .or_else(|| {
                    sample
                        .fcs_unmixed_basis
                        .as_ref()
                        .map(|basis| basis.rebuild(&sample.original))
                })
                .or_else(|| {
                    sample
                        .fcs_spectral_basis
                        .as_ref()
                        .map(|basis| basis.rebuild(&sample.original))
                })
                .transpose()?;
            if sample.has_import_basis() && sample.legacy_working {
                return Err("FCS import basis cannot accompany unknown legacy processing".into());
            }
        }
        #[cfg(any(feature="server-channels",test))]
        if let Some(staged) = limits {
            staged.bind(&mut candidate.samples);
        }
        candidate.validate_spectral_library()?;
        if project.version < 3 {
            // Legacy gates remain frozen, even if their coordinates happen to match.
            for s in &mut candidate.samples {
                s.validate_native_residual_snapshot()?;
                s.plots.clear();
                s.active_plot_id = None;
                for g in &mut s.gates {
                    if let Some(g) = g.geometry_mut() {
                        g.owner_plot_id = None;
                        g.dynamic_axes = false;
                    }
                }
            }
            for i in 0..candidate.samples.len() {
                let id = candidate.id("p");
                let s = &mut candidate.samples[i];
                let mut plot =
                    PlotState::new(id.clone(), "Imported plot".into(), s.settings.clone(), 0);
                plot.selected_gate_id = s.selected_gate.clone();
                s.plots.push(plot);
                s.active_plot_id = Some(id);
            }
        }
        let mut ids = HashSet::new();
        for s in &mut candidate.samples {
            s.validate_native_residual_snapshot()?;
            if project.version == 1 && s.working.is_some() && s.compensation_state.is_none() {
                s.legacy_working = true;
            }
            if project.version >= 2
                && s.working.is_some()
                && s.compensation_state.is_none()
                && !s.legacy_working
                && s.declared_spectral_channels.is_empty()
            {
                return Err("v2项目处理数据缺少模型，且没有显式旧项目来源标记".into());
            }
            if s.legacy_working
                && (s.compensation_state.is_some()
                    || s.working.is_none()
                    || !s.declared_spectral_channels.is_empty())
            {
                return Err("旧项目处理数据标记与模型或数据不一致".into());
            }
            // Output identities are schema state; event values are always rebuilt.
            let mut names = HashSet::new();
            for source in &s.declared_spectral_channels {
                if s.base_data().channels.iter().any(|c| c.name == source.name)
                    || !names.insert(source.name.clone())
                {
                    return Err(
                        "Declared spectral channels must have unique nonraw identities".into(),
                    );
                }
            }
            // Serialized working columns are a cache. Rebuild from immutable originals
            // whenever a reproducible model exists; retain legacy data without a model.
            if s.needs_manual_unmix() {
                s.working = Some(s.manual_unmix_working(s.compensation_state.as_ref())?);
                s.unmixed_cache = None;
                s.warnings = vec!["Derived spectral channels require manual unmixing".into()];
            } else if let Some(state) = &s.compensation_state {
                if state.method != "compensation" {
                    let (unmixed, mut warnings) = state.reset_residual()?.apply(s.base_data())?;
                    let (working, residual_warnings) =
                        state.apply_residual_to_unmixed(&unmixed, s.original.channels.len())?;
                    warnings.extend(residual_warnings);
                    s.unmixed_cache = Some(unmixed);
                    s.working = Some(working);
                    s.warnings = warnings;
                } else {
                    let (working, warnings) = state.apply(s.base_data())?;
                    s.working = Some(working);
                    s.warnings = warnings;
                }
            }
            if !s.needs_manual_unmix() {
                if let (Some(full), Some(data)) =
                    (s.native_residual_state().cloned(), s.working.as_mut())
                {
                    full.finalize_data(data, s.original.channels.len())?;
                }
            }
            if !s.legacy_working && !s.declared_spectral_channels.is_empty() {
                if s.compensation_state.is_none() && !s.needs_manual_unmix() {
                    s.working = Some(s.base_data().clone());
                    s.unmixed_cache = None;
                }
                s.working
                    .as_mut()
                    .unwrap()
                    .declare_outputs(&s.declared_spectral_channels)?;
            }
            if let Some(notes) = &s.annotations { notes.validate()?; }
            s.validate()?;
            crate::control_gates::validate_groups(s)?;
            s.sync_active_plot_aliases();
            for id in std::iter::once(&s.id)
                .chain(s.gates.iter().map(|g| &g.id))
                .chain(s.plots.iter().map(|p| &p.id))
                .chain(s.control_gate_groups.iter().map(|g| &g.id))
            {
                if id.trim().is_empty() || !ids.insert(id.clone()) {
                    return Err("Project IDs must be globally unique and nonempty".into());
                }
            }
            if s.id.is_empty() {
                return Err("样本ID重复或为空".into());
            }
        }
        if candidate
            .active_id
            .as_ref()
            .is_some_and(|id| !candidate.samples.iter().any(|s| &s.id == id))
        {
            return Err("活动样本不存在".into());
        }
        if let Some(h) = &candidate.experiment_hierarchy {
            candidate.validate_hierarchy_spectral_bindings(h, &candidate.spectral_specimens)?;
        }
        candidate.validate_ordinary_registry(
            &candidate.ordinary_specimens,
            &[],
            candidate.experiment_hierarchy.as_ref(),
        )?;
        candidate.validate_compensation_links()?;
        candidate.rebuild_imported_auto_compensation()?;
        // Reconstruct only after the full compensation graph and control owners are validated.
        for i in 0..candidate.samples.len() {
            let s = &mut candidate.samples[i];
            if let Some(factors) = s.post_gain.take() {
                let id = s.id.clone();
                candidate.replace_post_gain(&id, Some(factors))?;
            }
        }
        candidate.emission_axis_preferences = self.emission_axis_preferences;
        let view = candidate.view()?;
        *self = candidate;
        Ok(view)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gates_use_all_events_and_survive_axis_changes() {
        let mut s = Session::default();
        s.dispatch("demo", json!({"events":1000})).unwrap();
        let view=s.dispatch("add_gate",json!({"name":"all finite","parent_id":null,"shape":{"type":"rectangle","x_min":-1e10,"x_max":1e10,"y_min":-1e10,"y_max":1e10}})).unwrap();
        assert_eq!(view["gates"][0]["count"], 1000);
        let count = view["gates"][0]["count"].clone();
        let mut p = s.active().unwrap().settings.clone();
        p.x = 1;
        p.y = 0;
        s.dispatch("plot", serde_json::to_value(p).unwrap())
            .unwrap();
        assert_eq!(s.view().unwrap()["gates"][0]["count"], count);
    }
    #[test]
    fn project_roundtrip_and_invalid_import_atomic() {
        let mut s = Session::default();
        s.dispatch("demo", json!({"events":200})).unwrap();
        let project = s.export_project().unwrap();
        let mut t = Session::default();
        t.import_project(&project).unwrap();
        assert_eq!(t.active().unwrap().data().events(), 200);
        assert!(t.import_project("{}").is_err());
        assert_eq!(t.active().unwrap().data().events(), 200);
    }
    #[test]
    fn empty_gate_exports_zero() {
        let mut s = Session::default();
        s.dispatch("demo", json!({"events":100})).unwrap();
        s.dispatch("add_gate",json!({"name":"empty","parent_id":null,"shape":{"type":"rectangle","x_min":1e20,"x_max":2e20,"y_min":1e20,"y_max":2e20}})).unwrap();
        let b = s.export_events("fcs", true).unwrap();
        assert_eq!(fcs::parse_fcs(&b, "empty").unwrap().events(), 0);
    }
}

#[cfg(any(feature = "wasm",test))]
#[path="ncf_review.rs"]
mod ncf_review;
