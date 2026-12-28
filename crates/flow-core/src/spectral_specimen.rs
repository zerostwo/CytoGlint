//! Native control-specimen aggregation. Donors are local source snapshots, never recipient aggregates.
use crate::background_selection::BackgroundSelection;
use crate::{
    auto_compensation::CenterMethod,
    auto_compensation_live::FitStatus,
    auto_compensation_session::{channel, raw_population_allow_empty},
    compensation::{BackgroundAddback, CompensationState, SpectralBackground},
    compensation_session::CompensationSnapshot,
    reference_spectra_session::ReferenceSolver,
    session::{Sample, Session},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum SourceSelection {
    Control {
        sample_id: String,
    },
    Library {
        setup_id: String,
    },
    /// A real saved owner column, independent of any donor or library.
    OwnerBaseline,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum UnstainedOwner {
    Sample { sample_id: String },
    Library { setup_id: String },
}
/// Normalize legacy direct commands and version-6 project configuration.
pub(crate) fn migrate_config(value: &mut Value) -> Result<(), String> {
    for key in ["sources", "members"] {
        if let Some(rows) = value.get_mut(key).and_then(Value::as_array_mut) {
            for row in rows {
                let object = row
                    .as_object_mut()
                    .ok_or("Invalid specimen configuration row")?;
                if key == "sources" {
                    if let Some(id) = object.remove("donor_id") {
                        if object.contains_key("selection") {
                            return Err("Ambiguous source selector".into());
                        }
                        object.insert("selection".into(), json!({"kind":"control","sample_id":id}));
                    }
                    if let Some(id) = object.remove("unstained_sample_id") {
                        if !id.is_null() {
                            if object.contains_key("unstained_owner") {
                                return Err("Ambiguous unstained owner".into());
                            }
                            object.insert(
                                "unstained_owner".into(),
                                json!({"kind":"sample","sample_id":id}),
                            );
                        }
                    }
                } else {
                    if let Some(id) = object.remove("active_unstained_sample_id") {
                        if !id.is_null() {
                            if object.contains_key("active_unstained_owner") {
                                return Err("Ambiguous active owner".into());
                            }
                            object.insert(
                                "active_unstained_owner".into(),
                                json!({"kind":"sample","sample_id":id}),
                            );
                        }
                    }
                    if let Some(overrides) =
                        object.get_mut("overrides").and_then(Value::as_array_mut)
                    {
                        for o in overrides {
                            let o = o.as_object_mut().ok_or("Invalid source override")?;
                            if let Some(id) = o.remove("donor_id") {
                                if o.contains_key("selection") {
                                    return Err("Ambiguous override selector".into());
                                }
                                o.insert(
                                    "selection".into(),
                                    json!({"kind":"control","sample_id":id}),
                                );
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(())
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceRole {
    Dye,
    Af,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpecimenSource {
    pub source_name: String,
    pub selection: SourceSelection,
    pub role: SourceRole,
    #[serde(default)]
    pub unstained_owner: Option<UnstainedOwner>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SourceOverride {
    pub source_name: String,
    pub selection: SourceSelection,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemberAssembly {
    #[default]
    Aggregate,
    LocalOnly,
}
impl MemberAssembly {
    fn is_aggregate(&self) -> bool {
        *self == Self::Aggregate
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ResidualSelection {
    Control { sample_id: String },
    Identity,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ResidualOverride {
    pub source_name: String,
    pub selection: ResidualSelection,
}
fn is_yes(value: &bool) -> bool {
    *value
}
fn yes() -> bool {
    true
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpecimenMember {
    #[serde(default, skip_serializing_if = "MemberAssembly::is_aggregate")]
    pub assembly: MemberAssembly,
    #[serde(default = "yes", skip_serializing_if = "is_yes")]
    pub implicit_self_sources: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub residual_overrides: Vec<ResidualOverride>,
    pub sample_id: String,
    #[serde(default)]
    pub background_policy: Option<crate::spectral_choices::BackgroundPolicy>,
    #[serde(default)]
    pub own_sources: Vec<String>,
    #[serde(default)]
    pub overrides: Vec<SourceOverride>,
    #[serde(default = "yes")]
    pub auto_update: bool,
    #[serde(default)]
    pub active_unstained_owner: Option<UnstainedOwner>,
    #[serde(default)]
    pub disabled_sources: Vec<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpecimenConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_projection: Option<crate::spectral_native_projection::NativeSpectralProjection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved_baseline: Option<crate::spectral_saved::SavedSpectralBaseline>,
    /// Versioned donor-column getter/setter semantics; absent in legacy projects.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub residual_sparse_publication: bool,
    #[serde(default)]
    pub paired: bool,
    #[serde(default)]
    pub calibration_workflow: Option<crate::spectral_calibration::SpecimenCalibration>,
    #[serde(default)]
    pub control_materials: BTreeMap<String, crate::spectral_choices::Material>,
    #[serde(default)]
    pub local_library: Vec<crate::spectral_library::LibrarySnapshot>,
    #[serde(default)]
    pub target_calibration: Option<crate::spectral_library::Calibration>,
    pub name: String,
    pub detectors: Vec<String>,
    pub sources: Vec<SpecimenSource>,
    pub members: Vec<SpecimenMember>,
    #[serde(default)]
    pub backgrounds: Vec<BackgroundSelection>,
    pub solver: ReferenceSolver,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpectralSpecimen {
    pub id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub stain_gate_records: Vec<crate::control_gate_records::StainGateRecord>,
    pub config: SpecimenConfig,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpectralControl {
    /// Native local reference work is independent of pending assembled models.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_reference_pending: Option<crate::native_reference_pending::NativeReferencePending>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_parameter_order: Option<Vec<String>>,
    /// One staging pass must publish an explicit native source Apply even when
    /// its numerical canonical model is unchanged (execution masks can change).
    #[serde(skip)]
    pub(crate) native_source_publication: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_parameter_visibility:
        Option<crate::native_parameter_visibility::NativeParameterVisibilityMap>,
    /// Full accepted native residual, including disabled outputs omitted from
    /// the numerical model. Independent of both local and owner matrices.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_accepted_residual: Option<crate::native_owner_residual::NativeOwnerResidual>,
    /// Native source selection has synchronized its model, but manual unmixing
    /// must run before any derived event values may be used. Generic manual
    /// publication continues to retain the accepted model instead.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub manual_unmix_required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved_assembly: Option<crate::spectral_saved::SavedSpectralAssembly>,
    pub specimen_id: String,
    pub source_model: Option<CompensationState>,
    #[serde(default)]
    pub residual_columns: BTreeMap<String, BTreeMap<String, f64>>,
    pub pending_model: Option<CompensationState>,
    /// The latest completed assembly has zero usable sources. With needs_update
    /// this is a pending empty outcome; without it, old numerical outputs are gone.
    #[serde(default)]
    pub empty_result: bool,
    pub needs_update: bool,
    pub status: FitStatus,
    pub error: Option<String>,
}
/// Numerical assembly input: scientific source selection and detector domain
/// are separate from any particular member's accepted event arrays.
struct AssemblyContext<'a> {
    member: Option<&'a SpecimenMember>,
    owner: Option<UnstainedOwner>,
    disabled: &'a [String],
    recipient: Option<&'a str>,
    channels: Vec<usize>,
    channel_count: usize,
}
type AssembledReference = (CompensationState, Vec<Option<usize>>);

impl CompensationSnapshot {
    pub(crate) fn reference_model(&self) -> Option<&CompensationState> {
        self.spectral
            .as_ref()
            .map_or(self.model.as_ref(), |c| c.source_model.as_ref())
    }
    pub(crate) fn set_reference_model(&mut self, model: Option<CompensationState>) {
        if let Some(c) = &mut self.spectral {
            c.source_model = model;
        } else {
            self.model = model;
        }
    }
}
fn names(model: &CompensationState) -> Result<Vec<&str>, String> {
    Ok(model
        .source_channels
        .as_ref()
        .ok_or("Spectral specimen sources require named output channels")?
        .iter()
        .map(|c| c.name.as_str())
        .collect())
}
fn source_column(model: &CompensationState, name: &str) -> Result<usize, String> {
    names(model)?
        .iter()
        .position(|n| *n == name)
        .ok_or_else(|| format!("Local spectral source model is missing source {name}"))
}
fn completed_empty_reference(
    plan: &crate::reference_spectra_session::ReferenceSetup,
    model: Option<&CompensationState>,
) -> bool {
    plan.report["outcome"] == "empty" && !plan.needs_update && model.is_none()
}
// Only a current successful fit can explain an absent configured source. A stale
// exclusion must never hide a present manual column or a failed recipe.
fn fitted_omission(
    reference: Option<&crate::reference_spectra_session::ReferenceSetup>,
    model: Option<&CompensationState>,
    source: &str,
) -> bool {
    if model.is_some_and(|m| names(m).map_or(true, |names| names.contains(&source))) {
        return false;
    }
    reference.is_some_and(|reference| {
        ((reference.status == FitStatus::Valid && reference.report["valid"] == true)
            || (reference.report["outcome"] == "empty"
                && !reference.needs_update
                && model.is_none()))
            && reference.report["excluded_sources"]
                .as_array()
                .is_some_and(|excluded| excluded.iter().any(|s| s["name"] == source))
    })
}
pub(crate) fn member_selection(
    member: &SpecimenMember,
    source: &SpecimenSource,
) -> SourceSelection {
    member
        .overrides
        .iter()
        .find(|o| o.source_name == source.source_name)
        .map(|o| o.selection.clone())
        .unwrap_or_else(|| {
            if member.implicit_self_sources && member.own_sources.contains(&source.source_name) {
                SourceSelection::Control {
                    sample_id: member.sample_id.clone(),
                }
            } else {
                source.selection.clone()
            }
        })
}
/// Native donor-column transfer omits coefficients whose absolute value is at
/// most 1e-10; the receiving setter supplies identity entries for missing terms.
/// Apply only at column publication/capture, never to a saved full operator.
pub(crate) fn published_residual(value: Option<f64>, diagonal: bool) -> f64 {
    value
        .filter(|v| v.abs() > 1e-10)
        .unwrap_or(f64::from(diagonal))
}

fn residual(model: &CompensationState, row: usize, col: usize) -> f64 {
    model
        .residual_matrix
        .as_ref()
        .map_or(if row == col { 1. } else { 0. }, |m| m[row][col])
}

#[cfg(test)]
mod paired_tests {
    use super::*;
    use crate::model::{Channel, Dataset};

    fn setup() -> (Session, Value) {
        let mut s = Session::default();
        s.add_dataset(Dataset {
            unavailable_channels: Default::default(),
            name: "paired".into(),
            channels: ["D1-H", "D2-H", "D1-A", "D2-A"]
                .iter()
                .map(|n| Channel {
                    name: (*n).into(),
                    label: (*n).into(),
                    range: 10000.,
                })
                .collect(),
            columns: vec![vec![20.], vec![10.], vec![30.], vec![60.]],
            metadata: Default::default(),
        })
        .unwrap();
        s.dispatch("compensate", json!({"channels":[0,1,2,3], "matrix":[[1.,0.],[0.5,0.],[0.,0.5],[0.,1.]], "method":"ls", "source_channels":[{"name":"X-H","label":"X-H","range":10000},{"name":"X-A","label":"X-A","range":10000}], "spectral_bases":[{"basis":"height","detector_indices":[0,1],"source_indices":[0]},{"basis":"area","detector_indices":[2,3],"source_indices":[1]}]})).unwrap();
        let id = s.active_id.clone().unwrap();
        let cfg = json!({"paired":true,"name":"paired panel","detectors":["D1-H","D2-H","D1-A","D2-A"],"sources":[{"source_name":"X-H","selection":{"kind":"control","sample_id":id},"role":"dye"},{"source_name":"X-A","selection":{"kind":"control","sample_id":id},"role":"dye"}],"members":[{"sample_id":id,"own_sources":["X-H","X-A"]}],"solver":{"method":"ls"}});
        (s, cfg)
    }
    #[test]
    fn frozen_capture_keeps_paired_alternatives_omissions_and_invalid_options() {
        let (mut session, cfg) = setup();
        session
            .dispatch("configure_spectral_specimen", cfg)
            .unwrap();
        let mut group = session.spectral_specimens[0].clone();
        let library = json!({"setup_id":"height-only","entry":{"id":"height","revision":1,"title":"Height alternate","role":"dye","material":"cells","detectors":["D2-H","D1-H"],"spectra":[{"source":{"name":"X-H","label":"X-H","range":10000},"values":[1.,0.25],"normalization":"peak","normalization_detector":"D2-H"}]}});
        group
            .config
            .local_library
            .push(serde_json::from_value(library.clone()).unwrap());
        let mut invalid = library;
        invalid["setup_id"] = json!("invalid");
        invalid["entry"]["detectors"] = json!(["Missing-H", "D1-H"]);
        group
            .config
            .local_library
            .push(serde_json::from_value(invalid).unwrap());
        let sample = &session.samples[0];
        let candidates = vec![CompensationSnapshot::from_sample(sample)];
        let palette = serde_json::from_value(json!({"revision":1,"origin":{"kind":"spectral_specimen","id":group.id,"name":"paired"},"owners":[],"dyes":["X-H","X-A"],"active_owner":null,"disabled_sources":[],"available_sources":["X-H","X-A"]})).unwrap();
        let frozen = session
            .capture_frozen_references(&group, sample, None, &candidates, &palette)
            .unwrap();
        assert_eq!(frozen.residual_names, vec!["X-H", "X-A"]);
        assert_eq!(frozen.residual_matrix, vec![vec![1., 0.], vec![0., 1.]]);
        let option = |row: usize, id: &str| {
            frozen.sources[row].options.iter().find(|o| matches!(&o.origin, SourceSelection::Library { setup_id } if setup_id == id)).unwrap()
        };
        let height = option(0, "height-only");
        let area = option(1, "height-only");
        assert_eq!(height.id, area.id);
        assert_eq!(height.values, Some(vec![0.25, 1., 0., 0.]));
        assert_eq!(height.normalization_index, Some(1));
        assert!(
            area.values.is_none() && area.source.is_none() && area.unavailable_reason.is_none()
        );
        assert!(option(0, "invalid").unavailable_reason.is_some());
        for (i, row) in frozen.sources.iter().enumerate() {
            let selected = row
                .options
                .iter()
                .find(|o| o.id == frozen.selected[&row.name])
                .unwrap();
            assert_eq!(
                selected.values.as_ref().unwrap(),
                &sample
                    .compensation_state
                    .as_ref()
                    .unwrap()
                    .matrix
                    .iter()
                    .map(|r| r[i])
                    .collect::<Vec<_>>()
            );
        }
    }
    #[test]
    fn paired_specimen_preserves_independent_blocks_and_refuses_grouping_loss() {
        let (mut s, mut cfg) = setup();
        let canonical = s.samples[0].compensation_state.clone();
        cfg["paired"] = json!(false);
        assert!(s
            .dispatch("configure_spectral_specimen", cfg.clone())
            .unwrap_err()
            .contains("Paired source models"));
        cfg["paired"] = json!(true);
        s.dispatch("configure_spectral_specimen", cfg.clone())
            .unwrap();
        assert_eq!(
            s.samples[0].spectral_control.as_ref().unwrap().source_model,
            canonical
        );
        let out = s.samples[0].data();
        assert!((out.columns[4][0] - 20.).abs() < 1e-5);
        assert!((out.columns[5][0] - 60.).abs() < 1e-5);
        assert_eq!(
            s.samples[0]
                .compensation_state
                .as_ref()
                .unwrap()
                .spectral_bases
                .as_ref()
                .unwrap()
                .len(),
            2
        );
    }
    #[test]
    fn paired_specimen_accepts_family_only_library_and_inactive_other_basis() {
        let (mut s, mut cfg) = setup();
        cfg["sources"] = json!([{"source_name":"L-H","selection":{"kind":"library","setup_id":"lib-H"},"role":"dye"}]);
        cfg["members"][0]["own_sources"] = json!([]);
        cfg["local_library"] = json!([{"setup_id":"lib-H","catalog_id":null,"catalog_revision":null,"entry":{"id":"height-entry","revision":1,"title":"Height only","role":"dye","material":"cells","detectors":["D2-H","D1-H"],"spectra":[{"source":{"name":"L-H","label":"L-H","range":10000},"values":[0.5,1.],"normalization":"peak","normalization_detector":"D1-H","emission_detector":null}],"background":null,"calibration":null,"acquired_at":null,"note":null}}]);
        s.dispatch("configure_spectral_specimen", cfg).unwrap();
        let m = s.samples[0].compensation_state.as_ref().unwrap();
        assert_eq!(m.matrix, vec![vec![1.], vec![0.5], vec![0.], vec![0.]]);
        assert!((s.samples[0].data().columns[4][0] - 20.).abs() < 1e-5);
    }
    #[test]
    fn paired_calibration_requires_shared_physical_gain_but_allows_distinct_qc() {
        let (mut s, mut cfg) = setup();
        let id = s.active_id.clone().unwrap();
        let cal = json!({"instrument_type":"test","laser_powers":{"blue":10.},"gain_mode":"linear","gains":{"D1-H":100.,"D1-A":100.,"D2-H":200.,"D2-A":200.},"qc_gains":{"D1-H":1.,"D1-A":2.,"D2-H":1.,"D2-A":3.}});
        cfg["target_calibration"] = cal.clone();
        cfg["calibration_workflow"] =
            json!({"samples":{id:cal},"qc_sources":{},"qc_backgrounds":[]});
        let mut invalid = cfg.clone();
        invalid["target_calibration"]["gains"]["D1-A"] = json!(101.);
        assert!(s
            .dispatch("configure_spectral_specimen", invalid)
            .unwrap_err()
            .contains("physical detector gains"));
        s.dispatch("configure_spectral_specimen", cfg).unwrap();
    }
}
impl Session {
    fn specimen_sample(&self, id: &str) -> Result<&Sample, String> {
        self.samples
            .iter()
            .find(|s| s.id == id)
            .ok_or_else(|| "Spectral specimen sample does not exist".into())
    }
    pub(crate) fn specimen_member<'a>(
        &self,
        groups: &'a [SpectralSpecimen],
        id: &str,
    ) -> Option<(&'a SpectralSpecimen, &'a SpecimenMember)> {
        groups.iter().find_map(|g| {
            g.config
                .members
                .iter()
                .find(|m| m.sample_id == id)
                .map(|m| (g, m))
        })
    }
    pub(crate) fn validate_spectral_specimens(
        &self,
        groups: &[SpectralSpecimen],
        candidates: &[CompensationSnapshot],
    ) -> Result<(), String> {
        let mut groupids = HashSet::new();
        let mut members = HashSet::new();
        for g in groups {
            self.validate_stain_records(g)?;
            let effective = self.effective_common_calibration(&g.config)?;
            let c = &effective;
            self.validate_specimen_calibration(c)?;
            crate::spectral_saved::validate_baseline(c)?;
            if let Some(native) = &c.native_projection {
                if c.saved_baseline.is_none()
                    || c.calibration_workflow.is_some()
                    || c.target_calibration.is_some()
                {
                    return Err("Native saved projection requires its owner baseline and cannot mix calibration workflows".into());
                }
                native.validate(c)?;
                if native.af_profile.is_none()
                    && (!c.backgrounds.is_empty()
                        || c.sources.iter().any(|s| s.role == SourceRole::Af)
                        || c.saved_baseline
                            .as_ref()
                            .is_some_and(|s| s.model.spectral_background.is_some())
                        || c.members.iter().any(|m| m.active_unstained_owner.is_some()))
                {
                    return Err(
                        "Native live projection does not yet support AF/background ownership"
                            .into(),
                    );
                }
            }
            for sample_id in c.control_materials.keys() {
                self.specimen_sample(sample_id)?;
            }
            if g.id.trim().is_empty()
                || !groupids.insert(&g.id)
                || self.samples.iter().any(|s| {
                    s.id == g.id
                        || s.gates.iter().any(|v| v.id == g.id)
                        || s.plots.iter().any(|v| v.id == g.id)
                        || s.control_gate_groups.iter().any(|v| v.id == g.id)
                })
                || self.spectral_library.iter().any(|e| e.id == g.id)
                || c.name.trim().is_empty()
            {
                return Err("Spectral specimen IDs and names must be nonempty and unique".into());
            }
            if c.detectors.is_empty()
                || c.detectors.len() > 1024
                || c.detectors.iter().collect::<HashSet<_>>().len() != c.detectors.len()
                || c.sources.len() > 1024
            {
                return Err(
                    "Spectral specimen requires unique detectors and at most 1024 declared sources"
                        .into(),
                );
            }
            if let Some(cal) = &c.target_calibration {
                cal.validate(&c.detectors)?;
            }
            if c.paired {
                for name in c
                    .detectors
                    .iter()
                    .chain(c.sources.iter().map(|s| &s.source_name))
                {
                    crate::spectral_calibration::family_suffix(name)?;
                }
            }
            let mut setup_ids = HashSet::new();
            for lib in &c.local_library {
                if lib.setup_id.trim().is_empty()
                    || !setup_ids.insert(&lib.setup_id)
                    || self.samples.iter().any(|s| s.id == lib.setup_id)
                    || lib.setup_id == g.id
                    || self.spectral_library.iter().any(|e| e.id == lib.setup_id)
                {
                    return Err("Local library setup IDs must be unique and nonempty".into());
                }
                lib.entry.validate()?;
                // Validate acquisition compatibility at consumption sites. A local
                // snapshot can hold unused spectra or an AF-suppressed background.
            }
            let mut sources = HashSet::new();
            for source in &c.sources {
                if source.source_name.trim().is_empty() || !sources.insert(&source.source_name) {
                    return Err("Spectral specimen source names must be unique and nonempty".into());
                }
                if source.role == SourceRole::Af {
                    let owner = source
                        .unstained_owner
                        .as_ref()
                        .ok_or("AF specimen sources require an unstained owner")?;
                    self.validate_unstained_owner(c, owner)?;
                    if let SourceSelection::Library { setup_id } = &source.selection {
                        if owner
                            != &(UnstainedOwner::Library {
                                setup_id: setup_id.clone(),
                            })
                        {
                            return Err("Library AF source must use its own library owner".into());
                        }
                    }
                }
            }
            for m in &c.members {
                if let Some(owner) = c.resolved_owner(m)? {
                    self.validate_unstained_owner(c, &owner)?;
                }
                let sample = self.specimen_sample(&m.sample_id)?;
                if !members.insert(m.sample_id.clone()) {
                    return Err("A sample can belong to only one spectral specimen".into());
                }
                if sample.compensation_control || sample.compensation_source_id.is_some() {
                    return Err("Spectral specimen membership cannot overlap ordinary compensation links or authority".into());
                }
                for name in &c.detectors {
                    channel(sample, name)?;
                }
                let unique = |values: &[String]| {
                    values.iter().all(|v| sources.contains(v))
                        && values.iter().collect::<HashSet<_>>().len() == values.len()
                };
                let owned_valid = m.own_sources.iter().collect::<HashSet<_>>().len()
                    == m.own_sources.len()
                    && m.own_sources.iter().all(|name| {
                        sources.contains(name)
                            || c.native_projection
                                .as_ref()
                                .and_then(|native| native.sources.get(&m.sample_id))
                                .is_some_and(|refs| {
                                    [&refs.height, &refs.area]
                                        .into_iter()
                                        .flatten()
                                        .flat_map(|pulse| &pulse.spectra)
                                        .filter(|row| row.parameter.as_ref() == Some(name))
                                        .count()
                                        == 1
                                })
                    });
                if !owned_valid || !unique(&m.disabled_sources) {
                    return Err(
                        "Owned and disabled sources must be unique specimen source names".into(),
                    );
                }
                if let Some(owner) = &m.active_unstained_owner {
                    self.validate_unstained_owner(c, owner)?;
                }
                let snapshot = candidates
                    .iter()
                    .find(|s| s.sample_id == m.sample_id)
                    .ok_or("Missing spectral specimen member snapshot")?;
                let control = snapshot
                    .spectral
                    .as_ref()
                    .ok_or("Missing local spectral control state")?;
                if control.native_parameter_visibility.is_none()
                    && control.native_parameter_order.is_some()
                {
                    return Err("Native parameter order requires visibility metadata".into());
                }
                if let Some(flags) = &control.native_parameter_visibility {
                    crate::native_parameter_visibility::validate_order(
                        flags,
                        control.native_parameter_order.as_deref(),
                    )?;
                    if crate::native_af::profile(c).is_none() {
                        return Err(
                            "Native parameter visibility requires an acquired AF profile".into(),
                        );
                    }
                }
                if let Some(full) = &control.native_accepted_residual {
                    full.validate()?;
                    if m.own_sources.iter().any(|name| {
                        !full.source_names.contains(name)
                            && control
                                .native_parameter_order
                                .as_ref()
                                .is_none_or(|order| order.contains(name))
                    }) || snapshot
                        .model
                        .as_ref()
                        .and_then(|model| model.source_channels.as_ref())
                        .is_some_and(|sources| {
                            sources.iter().any(|source| {
                                !full.source_names.contains(&source.name)
                                    && control
                                        .native_parameter_order
                                        .as_ref()
                                        .is_none_or(|order| order.contains(&source.name))
                            })
                        })
                    {
                        return Err(
                            "Native AF accepted residual must cover accepted and owned source axes"
                                .into(),
                        );
                    }
                    if crate::native_af::profile(c).is_none() {
                        return Err("Native full accepted residual requires an AF profile".into());
                    }
                } else if crate::native_af::profile(c).is_some() {
                    return Err("Native AF accepted residual matrix is missing".into());
                }
                if let Some(pending) = &control.native_reference_pending {
                    pending.validate()?;
                    if c.native_projection.is_none() {
                        return Err(
                            "Native reference pending state requires a native spectral projection"
                                .into(),
                        );
                    }
                }
                if control.manual_unmix_required && c.native_projection.is_none() {
                    return Err(
                        "Manual unmix availability requires a native spectral projection".into(),
                    );
                }
                if control.saved_assembly.is_some() != c.saved_baseline.is_some() {
                    return Err(
                        "Saved spectral members and owner baseline must be declared together"
                            .into(),
                    );
                }
                if let Some(saved) = &control.saved_assembly {
                    if let Some(model) = &saved.last_model {
                        model.validate(sample.original.channels.len())?;
                    }
                    if let Some(model) = saved
                        .interrupted_publication
                        .as_ref()
                        .and_then(|p| p.pending_model.as_ref())
                    {
                        model.validate(sample.original.channels.len())?;
                    }
                }
                if control.specimen_id != g.id {
                    return Err("Spectral control membership does not match its specimen".into());
                }
                if let Some(model) = &control.source_model {
                    if c.native_projection
                        .as_ref()
                        .is_some_and(|n| n.af_profile.is_none())
                        && model.spectral_background.is_some()
                    {
                        return Err(
                            "Native live projection does not yet support local backgrounds".into(),
                        );
                    }
                    if !c.paired && model.spectral_bases.is_some() {
                        return Err(
                            "Paired source models require paired specimen configuration".into()
                        );
                    }
                    if !matches!(model.method.as_str(), "ls" | "wls" | "wls_event") {
                        return Err("Spectral source models require a spectral solver".into());
                    }
                    model.validate(sample.original.channels.len())?;
                    for name in c.detectors.iter().filter(|name| {
                        !c.paired
                            || m.own_sources.iter().any(|source| {
                                source.ends_with(
                                    crate::spectral_calibration::family_suffix(name)
                                        .unwrap_or("invalid"),
                                )
                            })
                    }) {
                        let i = channel(sample, name)?;
                        if !model.channels.contains(&i) {
                            return Err(
                                "Local spectral source model lacks a specimen detector".into()
                            );
                        }
                    }
                    for owned in &m.own_sources {
                        if !fitted_omission(snapshot.reference.as_ref(), Some(model), owned) {
                            source_column(model, owned)?;
                        }
                    }
                } else if m
                    .own_sources
                    .iter()
                    .any(|name| !fitted_omission(snapshot.reference.as_ref(), None, name))
                {
                    return Err(
                        "Owned spectral sources require an independent local source model".into(),
                    );
                }
                for (source, column) in &control.residual_columns {
                    if !m.own_sources.contains(source)
                        || column.iter().any(|(target, v)| {
                            target.trim().is_empty()
                                || !v.is_finite()
                                || (target == source
                                    && *v != 1.
                                    && !control
                                        .source_model
                                        .as_ref()
                                        .is_some_and(|m| m.residual_full_matrix))
                        })
                    {
                        return Err("Local residual columns must reference owned sources and finite specimen targets".into());
                    }
                }
                let mut residual_overrides = HashSet::new();
                for o in &m.residual_overrides {
                    if !m.own_sources.contains(&o.source_name)
                        || !residual_overrides.insert(&o.source_name)
                    {
                        return Err("Residual overrides require unique owned source names".into());
                    }
                    if let ResidualSelection::Control { sample_id } = &o.selection {
                        Self::validate_specimen_selection(
                            c,
                            &o.source_name,
                            &SourceSelection::Control {
                                sample_id: sample_id.clone(),
                            },
                        )?;
                    }
                }
                let mut overrides = HashSet::new();
                for o in &m.overrides {
                    if !m.own_sources.contains(&o.source_name) {
                        return Err(
                            "Spectral overrides are restricted to the member's owned sources"
                                .into(),
                        );
                    }
                    if !sources.contains(&o.source_name) || !overrides.insert(&o.source_name) {
                        return Err(
                            "Spectral source overrides must be unique specimen source names".into(),
                        );
                    }
                    Self::validate_specimen_selection(c, &o.source_name, &o.selection)?;
                    if matches!(
                        o.selection,
                        SourceSelection::Library { .. } | SourceSelection::OwnerBaseline
                    ) && c
                        .sources
                        .iter()
                        .any(|s| s.source_name == o.source_name && s.role == SourceRole::Af)
                    {
                        return Err(
                            "Library and saved owner overrides are restricted to owned ordinary dyes".into()
                        );
                    }
                }
            }
            for source in &c.sources {
                Self::validate_specimen_selection(c, &source.source_name, &source.selection)?;
            }
            let mut backgrounds = HashSet::new();
            for bg in &c.backgrounds {
                self.specimen_sample(&bg.sample_id)?;
                bg.validate()?;
                if bg.gate_id.as_ref().is_some_and(|id| id.is_empty())
                    || !backgrounds.insert(&bg.sample_id)
                {
                    return Err(
                        "Specimen backgrounds require one nonempty gate assignment per sample"
                            .into(),
                    );
                }
            }
            if !matches!(c.solver.method.as_str(), "ls" | "wls" | "wls_event") {
                return Err("Spectral specimen solver must be LS or WLS".into());
            }
        }
        for candidate in candidates {
            if candidate.spectral.is_some() && !members.contains(&candidate.sample_id) {
                return Err("Spectral control points to a missing specimen membership".into());
            }
        }
        Ok(())
    }
    fn validate_unstained_owner(
        &self,
        c: &SpecimenConfig,
        owner: &UnstainedOwner,
    ) -> Result<(), String> {
        match owner {
            UnstainedOwner::Sample { sample_id } => {
                self.specimen_sample(sample_id)?;
            }
            UnstainedOwner::Library { setup_id } => {
                if !c
                    .local_library
                    .iter()
                    .any(|l| &l.setup_id == setup_id && l.entry.role == "unstained")
                {
                    return Err("Unstained library owner does not exist".into());
                }
            }
        }
        Ok(())
    }
    fn validate_specimen_selection(
        c: &SpecimenConfig,
        source: &str,
        selection: &SourceSelection,
    ) -> Result<(), String> {
        match selection {
            SourceSelection::OwnerBaseline => {
                let baseline = c
                    .saved_baseline
                    .as_ref()
                    .ok_or("Owner baseline selection requires a saved owner baseline")?;
                source_column(&baseline.model, source)?;
            }
            SourceSelection::Control { sample_id } => {
                if !c
                    .members
                    .iter()
                    .any(|m| &m.sample_id == sample_id && m.own_sources.iter().any(|s| s == source))
                {
                    return Err(
                        "A spectral donor must be a specimen member owning the selected source"
                            .into(),
                    );
                }
            }
            SourceSelection::Library { setup_id } => {
                let library = c
                    .local_library
                    .iter()
                    .find(|l| &l.setup_id == setup_id)
                    .ok_or("Selected local library snapshot does not exist")?;
                let role = c
                    .sources
                    .iter()
                    .find(|s| s.source_name == source)
                    .ok_or("Unknown specimen source")?;
                if (role.role == SourceRole::Dye) != (library.entry.role == "dye") {
                    return Err("Selected library role does not match the source".into());
                }
                if c.native_projection.is_some() {
                    library
                        .entry
                        .spectra
                        .iter()
                        .find(|s| s.source.name == source)
                        .ok_or("Selected library has no usable matching spectrum")?;
                    // Assembly supplies the actual context. A member's self
                    // selection deliberately skips aggregate laser/mask repair,
                    // so validating it as an aggregate candidate is incorrect.
                    return Ok(());
                }
                let mut entry = library.entry.clone();
                // A source column does not consume its owner's background. In
                // particular, active AF suppresses that background independently.
                entry.background = None;
                entry.background_use_qc_gain = false;
                entry.background_qc_families = None;
                entry.spectra.retain(|s| s.source.name == source);
                if !entry
                    .adapt(&c.source_detectors(source)?, c.target_calibration.as_ref())?
                    .spectra
                    .iter()
                    .any(|p| p.source.name == source)
                {
                    return Err("Selected library has no usable matching spectrum".into());
                }
            }
        }
        Ok(())
    }
    fn initial_spectral_control(
        &self,
        sample: &Sample,
        g: &SpectralSpecimen,
        m: &SpecimenMember,
    ) -> Result<SpectralControl, String> {
        let model = sample.spectral_control.as_ref().map_or_else(
            || sample.compensation_state.clone(),
            |s| s.source_model.clone(),
        );
        let mut control = SpectralControl {
            native_reference_pending: sample
                .spectral_control
                .as_ref()
                .and_then(|c| c.native_reference_pending.clone()),
            native_parameter_order: sample
                .spectral_control
                .as_ref()
                .and_then(|c| c.native_parameter_order.clone()),
            native_source_publication: false,
            native_parameter_visibility: sample
                .spectral_control
                .as_ref()
                .and_then(|c| c.native_parameter_visibility.clone()),
            native_accepted_residual: sample
                .spectral_control
                .as_ref()
                .and_then(|c| c.native_accepted_residual.clone()),
            manual_unmix_required: false,
            saved_assembly: if g.config.saved_baseline.is_some() {
                Some(
                    sample
                        .spectral_control
                        .as_ref()
                        .and_then(|c| c.saved_assembly.clone())
                        .unwrap_or(crate::spectral_saved::SavedSpectralAssembly {
                            last_model: None,
                            interrupted_publication: None,
                            last_auto_update: m.auto_update,
                        }),
                )
            } else {
                None
            },
            specimen_id: g.id.clone(),
            source_model: model,
            residual_columns: BTreeMap::new(),
            pending_model: None,
            empty_result: false,
            needs_update: false,
            status: FitStatus::Valid,
            error: None,
        };
        if let Some(old) = &sample.spectral_control {
            if g.config.saved_baseline.is_some() {
                control.manual_unmix_required = old.manual_unmix_required;
                control.pending_model = old.pending_model.clone();
                control.empty_result = old.empty_result;
                control.needs_update = old.needs_update;
                control.status = old.status;
                control.error = old.error.clone();
            }
            control.residual_columns = old.residual_columns.clone();
            control
                .residual_columns
                .retain(|n, _| m.own_sources.contains(n));
            // Keep dormant named receiver contributions: a temporary panel change must
            // not erase independent source edits. Assembly selects only current receivers.
        }
        if let Some(model) = &mut control.source_model {
            let ns = names(model)?
                .into_iter()
                .map(str::to_string)
                .collect::<Vec<_>>();
            for owned in &m.own_sources {
                if fitted_omission(sample.reference_spectra.as_ref(), Some(model), owned) {
                    continue;
                }
                let col = source_column(model, owned)?;
                control
                    .residual_columns
                    .entry(owned.clone())
                    .or_insert_with(|| {
                        ns.iter()
                            .enumerate()
                            .filter(|(_, n)| g.config.sources.iter().any(|s| s.source_name == **n))
                            .map(|(i, n)| (n.clone(), residual(model, i, col)))
                            .collect()
                    });
            }
            // Full saved operators may need non-owned equations to remain
            // invertible. Keep that independent local model intact; only the
            // owned residual_columns above participate in shared assembly.
            if let Some(r) = &mut model.residual_matrix {
                for (j, name) in ns.iter().enumerate() {
                    if !model.residual_full_matrix && !m.own_sources.contains(name) {
                        for (i, row) in r.iter_mut().enumerate() {
                            row[j] = if i == j { 1. } else { 0. };
                        }
                    }
                }
            }
        }
        Ok(control)
    }
    pub(crate) fn specimen_background_on(
        &self,
        cfg: &SpecimenConfig,
        recipient: Option<&str>,
        owner: Option<&UnstainedOwner>,
        candidates: &[CompensationSnapshot],
        detectors: &[String],
    ) -> Result<Option<Vec<f64>>, String> {
        if let Some(native) = cfg
            .native_projection
            .as_ref()
            .filter(|n| n.af_profile.is_some())
        {
            return native.af_background(owner, recipient, detectors);
        }
        if let Some(UnstainedOwner::Library { setup_id }) = owner {
            let lib = cfg
                .local_library
                .iter()
                .find(|l| &l.setup_id == setup_id)
                .ok_or("Missing library background owner")?;
            if lib.entry.background.is_none()
                || !detectors.iter().any(|n| lib.entry.detectors.contains(n))
            {
                return Ok(None);
            }
            let mut entry = lib.entry.clone();
            entry.spectra.clear();
            return Ok(cfg
                .adapt_reference_on(&entry, recipient, detectors)?
                .background);
        }
        let Some(bg) = owner.and_then(|owner| match owner {
            UnstainedOwner::Sample { sample_id } => {
                cfg.backgrounds.iter().find(|b| &b.sample_id == sample_id)
            }
            _ => None,
        }) else {
            return Ok(None);
        };
        let sample = self.specimen_sample(&bg.sample_id)?;
        let state = candidates
            .iter()
            .find(|c| c.sample_id == bg.sample_id)
            .and_then(|c| c.model.as_ref());
        let Some(gate) = bg.resolved_gate(sample)? else {
            return Ok(None);
        };
        let mask = raw_population_allow_empty(sample, gate, state)?;
        let cols = detectors
            .iter()
            .map(|name| {
                let i = channel(sample, name)?;
                Ok(sample.base_data().columns[i]
                    .iter()
                    .zip(&mask)
                    .filter_map(|(v, keep)| keep.then_some(*v))
                    .collect())
            })
            .collect::<Result<Vec<Vec<f32>>, String>>()?;
        let fit =
            crate::background_spectrum::calculate_background_spectrum(&cols, CenterMethod::Median)?;
        if !fit.valid {
            return Err("Specimen background population is invalid".into());
        }
        let Some(workflow) = &cfg.calibration_workflow else {
            return Ok(Some(fit.clipped_values));
        };
        let entry = crate::spectral_library::LibraryEntry {
            id: bg.sample_id.clone(),
            revision: 1,
            title: sample.original.name.clone(),
            role: "unstained".into(),
            material: "unknown".into(),
            detectors: detectors.to_vec(),
            spectra: vec![],
            background: Some(fit.clipped_values),
            background_use_qc_gain: workflow.qc_backgrounds.contains(&bg.sample_id),
            background_qc_families: workflow.background_families_on(&bg.sample_id, detectors),
            calibration: workflow.samples.get(&bg.sample_id).cloned(),
            acquired_at: None,
            note: None,
        };
        Ok(cfg
            .adapt_reference_on(&entry, recipient, detectors)?
            .background)
    }
    pub(crate) fn build_specimen_model(
        &self,
        g: &SpectralSpecimen,
        member: &SpecimenMember,
        candidates: &[CompensationSnapshot],
    ) -> Result<Option<CompensationState>, String> {
        let effective = self.effective_common_calibration(&g.config)?;
        let cfg = &effective;
        let sample = self.specimen_sample(&member.sample_id)?;
        if member.assembly == MemberAssembly::LocalOnly {
            let state = candidates
                .iter()
                .find(|s| s.sample_id == member.sample_id)
                .ok_or("Missing local-only member state")?;
            return crate::spectral_native_projection::local_model(
                state.reference_model(),
                member,
                sample,
            );
        }
        let context = AssemblyContext {
            member: Some(member),
            owner: cfg.resolved_owner(member)?,
            disabled: &member.disabled_sources,
            recipient: Some(&member.sample_id),
            channels: cfg
                .detectors
                .iter()
                .map(|n| channel(sample, n))
                .collect::<Result<_, _>>()?,
            channel_count: sample.original.channels.len(),
        };
        self.assemble_specimen_model(cfg, candidates, context)
    }
    pub(crate) fn build_specimen_copy_model(
        &self,
        group: &SpectralSpecimen,
        target: &Sample,
        owner: Option<UnstainedOwner>,
        disabled: &[String],
        candidates: &[CompensationSnapshot],
    ) -> Result<Option<CompensationState>, String> {
        let cfg = self.effective_common_calibration(&group.config)?;
        let context = AssemblyContext {
            member: None,
            owner,
            disabled,
            recipient: Some(&target.id),
            channels: cfg
                .detectors
                .iter()
                .map(|n| channel(target, n))
                .collect::<Result<_, _>>()?,
            channel_count: target.original.channels.len(),
        };
        let channels = context.channels.clone();
        if let Some(model) = self.assemble_specimen_model(&cfg, candidates, context)? {
            return Ok(Some(model));
        }
        // An independent recipient may retain a compatible all-disabled
        // selection. Copy its setup without running a zero-column solver.
        // Native specimen members continue to use their existing None state.
        let model = CompensationState {
            channels,
            matrix: vec![vec![]; cfg.detectors.len()],
            method: cfg.solver.method.clone(),
            weights: cfg.solver.weights.clone(),
            event_weight_models: cfg.solver.event_weight_models.clone(),
            source_channels: Some(vec![]),
            spectral_background: None,
            residual_matrix: Some(vec![]),
            residual_full_matrix: false,
            spectral_bases: if cfg.paired {
                Some(crate::compensation::paired_bases(&cfg.detectors, &[])?)
            } else {
                None
            },
        };
        model.validate(target.original.channels.len())?;
        Ok(Some(model))
    }
    fn assemble_specimen_model(
        &self,
        cfg: &SpecimenConfig,
        candidates: &[CompensationSnapshot],
        context: AssemblyContext<'_>,
    ) -> Result<Option<CompensationState>, String> {
        Ok(self
            .assemble_specimen_reference(cfg, candidates, context, false)?
            .map(|(model, _)| model))
    }
    /// Capture an independent calibrated column without consuming its owner's
    /// background or fitting/changing the recipient's solver weights.
    pub(crate) fn capture_specimen_column(
        &self,
        cfg: &SpecimenConfig,
        target: &Sample,
        source: &SpecimenSource,
        candidates: &[CompensationSnapshot],
    ) -> Result<Option<AssembledReference>, String> {
        let mut cfg = cfg.clone();
        cfg.sources = vec![source.clone()];
        // Capture scientific references independently of the current solver.
        cfg.solver = ReferenceSolver {
            method: "ls".into(),
            weights: None,
            event_weight_models: None,
        };
        let context = AssemblyContext {
            member: None,
            owner: source.unstained_owner.clone(),
            disabled: &[],
            recipient: Some(&target.id),
            channels: cfg
                .detectors
                .iter()
                .map(|n| channel(target, n))
                .collect::<Result<_, _>>()?,
            channel_count: target.original.channels.len(),
        };
        self.assemble_specimen_reference(&cfg, candidates, context, true)
    }
    fn assemble_specimen_reference(
        &self,
        cfg: &SpecimenConfig,
        candidates: &[CompensationSnapshot],
        context: AssemblyContext<'_>,
        suppress_background: bool,
    ) -> Result<Option<AssembledReference>, String> {
        let active_owner = &context.owner;
        let selection = |source: &SpecimenSource| {
            context.member.map_or_else(
                || source.selection.clone(),
                |member| member_selection(member, source),
            )
        };
        let selected: Vec<_> = cfg
            .sources
            .iter()
            .filter(|s| {
                !context.disabled.contains(&s.source_name)
                    && (s.role == SourceRole::Dye
                        || crate::native_af::profile(cfg).is_some()
                        || s.unstained_owner.as_ref() == active_owner.as_ref())
            })
            .filter(|source| {
                let SourceSelection::Control { sample_id } = selection(source) else {
                    return true;
                };
                !candidates
                    .iter()
                    .find(|s| s.sample_id == sample_id)
                    .is_some_and(|s| {
                        fitted_omission(
                            s.reference.as_ref(),
                            s.reference_model(),
                            &source.source_name,
                        )
                    })
            })
            .collect();
        if selected.is_empty() {
            return Ok(None);
        }
        let mut matrix = vec![vec![]; cfg.detectors.len()];
        let mut outputs = vec![];
        let mut residual_matrix = vec![vec![0.; selected.len()]; selected.len()];
        let mut residual_full_matrix = false;
        let mut norm = vec![];
        for (j, source) in selected.iter().enumerate() {
            let family_detectors = cfg.source_detectors(&source.source_name)?;
            let family_rows: Vec<_> = family_detectors
                .iter()
                .map(|n| cfg.detectors.iter().position(|d| d == n).unwrap())
                .collect();
            let selection = selection(source);
            let selection = &selection;
            let self_override = context.member.is_some_and(|m| {
                m.overrides
                    .iter()
                    .any(|o| o.source_name == source.source_name)
                    || (m.implicit_self_sources && m.own_sources.contains(&source.source_name))
            });
            if matches!(selection, SourceSelection::OwnerBaseline) {
                let baseline = &cfg
                    .saved_baseline
                    .as_ref()
                    .ok_or("Missing saved owner baseline")?
                    .model;
                let col = source_column(baseline, &source.source_name)?;
                outputs.push(baseline.source_channels.as_ref().unwrap()[col].clone());
                if let Some(native) = &cfg.native_projection {
                    let (values, normal) = native.column(
                        selection,
                        &source.source_name,
                        None,
                        &family_detectors,
                        context.recipient,
                        false,
                    )?;
                    for (i, row) in matrix.iter_mut().enumerate() {
                        row.push(
                            family_rows
                                .iter()
                                .position(|r| *r == i)
                                .map_or(0., |k| values[k]),
                        );
                    }
                    norm.push(normal.map(|i| family_rows[i]));
                } else {
                    for (i, row) in matrix.iter_mut().enumerate() {
                        row.push(baseline.matrix[i][col]);
                    }
                    norm.push(crate::spectral_saved::normalization_index(baseline, col));
                }
                residual_full_matrix |= baseline.residual_full_matrix;
                for (i, receiver) in selected.iter().enumerate() {
                    residual_matrix[i][j] = names(baseline)?
                        .iter()
                        .position(|n| *n == receiver.source_name)
                        .map_or(f64::from(i == j), |row| residual(baseline, row, col));
                }
                continue;
            }
            if let SourceSelection::Library { setup_id } = selection {
                let library = cfg
                    .local_library
                    .iter()
                    .find(|l| &l.setup_id == setup_id)
                    .ok_or("Missing local library snapshot")?;
                let mut entry = library.entry.clone();
                entry.background = None;
                entry.background_use_qc_gain = false;
                entry.background_qc_families = None;
                entry
                    .spectra
                    .retain(|s| s.source.name == source.source_name);
                let spectrum = if let Some(native) = &cfg.native_projection {
                    let original = entry
                        .spectra
                        .iter()
                        .find(|s| s.source.name == source.source_name)
                        .ok_or("Missing raw library spectrum")?;
                    let (values, normal) = native.column(
                        selection,
                        &source.source_name,
                        Some((&entry.detectors, &original.values)),
                        &family_detectors,
                        context.recipient,
                        self_override,
                    )?;
                    let mut spectrum = original.clone();
                    spectrum.values = values;
                    spectrum.normalization_detector = normal.map(|i| family_detectors[i].clone());
                    spectrum
                } else {
                    cfg.adapt_reference_on(&entry, context.recipient, &family_detectors)?
                        .spectra
                        .into_iter()
                        .find(|s| s.source.name == source.source_name)
                        .ok_or("Selected library spectrum is unavailable")?
                };
                outputs.push(spectrum.source.clone());
                for (i, row) in matrix.iter_mut().enumerate() {
                    row.push(
                        family_rows
                            .iter()
                            .position(|r| *r == i)
                            .map_or(0., |k| spectrum.values[k]),
                    );
                }
                norm.push(
                    spectrum
                        .normalization_detector
                        .as_ref()
                        .and_then(|n| cfg.detectors.iter().position(|d| d == n))
                        .or_else(|| {
                            spectrum
                                .values
                                .iter()
                                .enumerate()
                                .max_by(|(ia, a), (ib, b)| a.total_cmp(b).then_with(|| ib.cmp(ia)))
                                .map(|(i, _)| family_rows[i])
                        }),
                );
                if cfg.native_projection.as_ref().is_some_and(|native| {
                    native.uses_saved_library(selection, &source.source_name, self_override)
                }) {
                    let baseline = &cfg
                        .saved_baseline
                        .as_ref()
                        .ok_or("Missing saved owner baseline")?
                        .model;
                    let col = source_column(baseline, &source.source_name)?;
                    residual_full_matrix |= baseline.residual_full_matrix;
                    for (i, receiver) in selected.iter().enumerate() {
                        residual_matrix[i][j] = names(baseline)?
                            .iter()
                            .position(|n| *n == receiver.source_name)
                            .map_or(f64::from(i == j), |row| residual(baseline, row, col));
                    }
                } else {
                    residual_matrix[j][j] = 1.;
                }
                continue;
            }
            let SourceSelection::Control {
                sample_id: donor_id,
            } = selection
            else {
                unreachable!()
            };
            let donor = self.specimen_sample(donor_id)?;
            let snapshot = candidates
                .iter()
                .find(|s| s.sample_id == *donor_id)
                .ok_or("Spectral donor snapshot does not exist")?;
            if snapshot
                .reference
                .as_ref()
                .is_some_and(|p| p.status == FitStatus::Invalid)
            {
                return Err("Selected local spectral source fit is invalid".into());
            }
            let local = snapshot
                .spectral
                .as_ref()
                .ok_or("Spectral donor has no independent local source state")?;
            let model = local
                .source_model
                .as_ref()
                .ok_or("Selected spectral donor has no source model")?;
            let col = source_column(model, &source.source_name)?;
            if let Some(native) = &cfg.native_projection {
                let raw_values = family_detectors
                    .iter()
                    .map(|name| {
                        let raw = channel(donor, name)?;
                        let row = model
                            .channels
                            .iter()
                            .position(|r| *r == raw)
                            .ok_or("Native source model lacks its detector")?;
                        Ok(model.matrix[row][col])
                    })
                    .collect::<Result<Vec<_>, String>>()?;
                let (values, normal) = native.column(
                    selection,
                    &source.source_name,
                    Some((&family_detectors, &raw_values)),
                    &family_detectors,
                    context.recipient,
                    self_override,
                )?;
                outputs.push(model.source_channels.as_ref().unwrap()[col].clone());
                for (i, row) in matrix.iter_mut().enumerate() {
                    row.push(
                        family_rows
                            .iter()
                            .position(|r| *r == i)
                            .map_or(0., |k| values[k]),
                    );
                }
                norm.push(normal.map(|i| family_rows[i]));
            } else if cfg.calibration_workflow.is_some() {
                let entry = self.control_reference_entry(cfg, snapshot, source)?;
                let adapted =
                    cfg.adapt_reference_on(&entry, context.recipient, &family_detectors)?;
                let spectrum = &adapted.spectra[0];
                outputs.push(spectrum.source.clone());
                for (i, row) in matrix.iter_mut().enumerate() {
                    row.push(
                        family_rows
                            .iter()
                            .position(|r| *r == i)
                            .map_or(0., |k| spectrum.values[k]),
                    );
                }
                norm.push(
                    spectrum
                        .normalization_detector
                        .as_ref()
                        .and_then(|n| cfg.detectors.iter().position(|d| d == n))
                        .or_else(|| {
                            spectrum
                                .values
                                .iter()
                                .enumerate()
                                .max_by(|(ia, a), (ib, b)| a.total_cmp(b).then_with(|| ib.cmp(ia)))
                                .map(|(i, _)| family_rows[i])
                        }),
                );
            } else {
                outputs.push(model.source_channels.as_ref().unwrap()[col].clone());
                let mut values = vec![];
                for (i, name) in cfg.detectors.iter().enumerate() {
                    if !family_rows.contains(&i) {
                        matrix[i].push(0.);
                        values.push(0.);
                        continue;
                    }
                    let raw = channel(donor, name)?;
                    let row = model
                        .channels
                        .iter()
                        .position(|r| *r == raw)
                        .ok_or("Spectral donor detector is absent")?;
                    let value = model.matrix[row][col];
                    matrix[i].push(value);
                    values.push(value);
                }
                // Imported/manual references lack a normalization record; use the same first-peak fallback.
                let index = values
                    .iter()
                    .enumerate()
                    .max_by(|(ia, a), (ib, b)| a.total_cmp(b).then_with(|| ib.cmp(ia)))
                    .map(|(i, _)| i);
                let recorded = snapshot.reference.as_ref().and_then(|plan| {
                    plan.report
                        .get("controls")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .chain(
                            plan.report
                                .get("autofluorescence")
                                .and_then(Value::as_array)
                                .into_iter()
                                .flatten(),
                        )
                        .find(|c| c["source"]["name"] == source.source_name)
                        .and_then(|c| {
                            c["normalization_detector"].as_str().or_else(|| {
                                c["estimate"]["normalize_detector"]
                                    .as_u64()
                                    .and_then(|i| plan.input.detectors.get(i as usize))
                                    .map(String::as_str)
                            })
                        })
                        .and_then(|name| cfg.detectors.iter().position(|n| n == name))
                });
                norm.push(recorded.or(index));
            }
            let column = local.residual_columns.get(&source.source_name);
            residual_full_matrix |= model.residual_full_matrix;
            for (i, receiver) in selected.iter().enumerate() {
                residual_matrix[i][j] = if cfg.paired
                    && !model.residual_full_matrix
                    && crate::spectral_calibration::family_suffix(&receiver.source_name)?
                        != crate::spectral_calibration::family_suffix(&source.source_name)?
                {
                    0.
                } else {
                    let value = column.and_then(|c| c.get(&receiver.source_name)).copied();
                    if cfg.residual_sparse_publication {
                        published_residual(value, i == j)
                    } else {
                        value.unwrap_or(f64::from(i == j))
                    }
                };
            }
        }
        if let Some(owner) = cfg
            .native_projection
            .as_ref()
            .and_then(|n| n.owner_residual.as_ref())
        {
            residual_full_matrix |= owner.full_matrix;
            let owner_indices: Vec<_> = selected
                .iter()
                .map(|source| {
                    owner
                        .source_names
                        .iter()
                        .position(|name| name == &source.source_name)
                })
                .collect();
            for (j, source) in selected.iter().enumerate() {
                // Self selections keep their own independent residual semantics.
                let self_source = context.member.is_some_and(|m| {
                    m.overrides
                        .iter()
                        .any(|o| o.source_name == source.source_name)
                        || (m.implicit_self_sources && m.own_sources.contains(&source.source_name))
                });
                if self_source {
                    continue;
                }
                for i in 0..selected.len() {
                    residual_matrix[i][j] = owner_indices[i]
                        .zip(owner_indices[j])
                        .map_or(f64::from(i == j), |(row, col)| owner.matrix[row][col]);
                }
            }
        }
        if let Some(member) = context.member {
            for (j, source) in selected.iter().enumerate() {
                let Some(selection) = member
                    .residual_overrides
                    .iter()
                    .find(|o| o.source_name == source.source_name)
                    .map(|o| &o.selection)
                else {
                    continue;
                };
                let donor = match selection {
                    ResidualSelection::Identity => None,
                    ResidualSelection::Control { sample_id } => Some(
                        candidates
                            .iter()
                            .find(|s| &s.sample_id == sample_id)
                            .and_then(|s| s.spectral.as_ref())
                            .ok_or("Missing residual override donor")?,
                    ),
                };
                let full = donor
                    .and_then(|s| s.source_model.as_ref())
                    .is_some_and(|m| m.residual_full_matrix);
                residual_full_matrix |= full;
                for (i, receiver) in selected.iter().enumerate() {
                    let value = donor
                        .and_then(|s| s.residual_columns.get(&source.source_name))
                        .and_then(|c| c.get(&receiver.source_name))
                        .copied();
                    residual_matrix[i][j] = if cfg.paired
                        && !full
                        && crate::spectral_calibration::family_suffix(&receiver.source_name)?
                            != crate::spectral_calibration::family_suffix(&source.source_name)?
                    {
                        0.
                    } else if cfg.residual_sparse_publication {
                        published_residual(value, i == j)
                    } else {
                        value.unwrap_or(f64::from(i == j))
                    };
                }
            }
        }
        if suppress_background {
            // Residual ownership is independent of a saved reference option.
            // The copy caller overlays the recipient's accepted full residual.
            residual_full_matrix = false;
            residual_matrix = (0..selected.len())
                .map(|i| {
                    (0..selected.len())
                        .map(|j| if i == j { 1. } else { 0. })
                        .collect()
                })
                .collect();
        }
        let captured_norm = norm.clone();
        let mut spectral_background = if suppress_background {
            None
        } else if crate::native_af::profile(cfg).is_none()
            && cfg.saved_baseline.is_some()
            && cfg.backgrounds.is_empty()
            && active_owner.is_none()
        {
            cfg.saved_baseline
                .as_ref()
                .unwrap()
                .model
                .spectral_background
                .as_ref()
                .map(|background| SpectralBackground {
                    detector_values: background.detector_values.clone(),
                    addback: BackgroundAddback::SourceWorkflow {
                        normalization_indices: norm,
                    },
                })
        } else if cfg.paired {
            let mut values = vec![0.; cfg.detectors.len()];
            let mut any = false;
            for suffix in ["-H", "-A"] {
                if !selected.iter().any(|s| s.source_name.ends_with(suffix))
                    || selected.iter().any(|s| {
                        s.role == SourceRole::Af
                            && s.source_name.ends_with(suffix)
                            && (crate::native_af::profile(cfg).is_none()
                                || s.unstained_owner.as_ref() == active_owner.as_ref())
                    })
                {
                    continue;
                }
                let detectors: Vec<_> = cfg
                    .detectors
                    .iter()
                    .filter(|n| n.ends_with(suffix))
                    .cloned()
                    .collect();
                let background = self.specimen_background_on(
                    cfg,
                    context.recipient,
                    active_owner.as_ref(),
                    candidates,
                    &detectors,
                )?;
                if let Some(background) = background {
                    for (name, value) in detectors.iter().zip(background) {
                        values[cfg.detectors.iter().position(|n| n == name).unwrap()] = value;
                    }
                    any = true;
                }
            }
            any.then_some(SpectralBackground {
                detector_values: values,
                addback: BackgroundAddback::SourceWorkflow {
                    normalization_indices: norm,
                },
            })
        } else if selected.iter().any(|s| {
            s.role == SourceRole::Af
                && (crate::native_af::profile(cfg).is_none()
                    || s.unstained_owner.as_ref() == active_owner.as_ref())
        }) {
            None
        } else if let Some(UnstainedOwner::Library { setup_id }) = &active_owner {
            let lib = cfg
                .local_library
                .iter()
                .find(|l| &l.setup_id == setup_id)
                .ok_or("Missing library background owner")?;
            let mut entry = lib.entry.clone();
            entry.spectra.clear();
            cfg.adapt_reference(&entry, context.recipient)?
                .background
                .map(|detector_values| SpectralBackground {
                    detector_values,
                    addback: BackgroundAddback::SourceWorkflow {
                        normalization_indices: norm,
                    },
                })
        } else {
            self.specimen_background_on(
                cfg,
                context.recipient,
                active_owner.as_ref(),
                candidates,
                &cfg.detectors,
            )?
            .map(|detector_values| SpectralBackground {
                detector_values,
                addback: BackgroundAddback::SourceWorkflow {
                    normalization_indices: norm,
                },
            })
        };
        if crate::native_af::profile(cfg).is_some() {
            if let Some(background) = &mut spectral_background {
                // Native saved-source WLS looks up prefixed output names against
                // unprefixed normalization keys and therefore has no addback.
                // Square pulses use the native LS fallback, including its
                // addback. Keep generic workflows' established contract separate.
                background.addback = BackgroundAddback::Explicit {
                    values: crate::native_af::background_addback(
                        &cfg.solver.method,
                        &cfg.detectors,
                        &outputs
                            .iter()
                            .map(|source| source.name.clone())
                            .collect::<Vec<_>>(),
                        &captured_norm,
                        &background.detector_values,
                    ),
                };
            }
        }
        let spectral_bases = if cfg.paired {
            Some(crate::compensation::paired_bases(&cfg.detectors, &outputs)?)
        } else {
            None
        };
        if let Some(native) = &cfg.native_projection {
            let hidden = |name: &str| {
                if let Some(member) = context.member {
                    candidates
                        .iter()
                        .find(|s| s.sample_id == member.sample_id)
                        .and_then(|s| s.spectral.as_ref())
                        .and_then(|c| c.native_parameter_visibility.as_ref())
                        .is_some_and(|flags| flags.get(name).is_some_and(|p| !p.available))
                } else {
                    native
                        .owner_residual
                        .as_ref()
                        .is_some_and(|r| r.masked(name))
                }
            };
            for (i, receiver) in outputs.iter().enumerate() {
                for (j, source) in outputs.iter().enumerate() {
                    if hidden(&receiver.name) || hidden(&source.name) {
                        residual_matrix[i][j] = f64::from(i == j);
                    }
                }
            }
        }
        let model = CompensationState {
            channels: context.channels,
            matrix,
            method: cfg.solver.method.clone(),
            weights: cfg.solver.weights.clone(),
            event_weight_models: cfg.solver.event_weight_models.clone(),
            source_channels: Some(outputs),
            spectral_background,
            residual_matrix: Some(residual_matrix),
            residual_full_matrix,
            spectral_bases,
        };
        model.validate(context.channel_count)?;
        Ok(Some((model, captured_norm)))
    }
    pub(crate) fn aggregate_spectral_candidates(
        &self,
        candidates: &mut [CompensationSnapshot],
        groups: &[SpectralSpecimen],
        refresh: &[String],
    ) -> Result<(), String> {
        self.validate_spectral_specimens(groups, candidates)?;
        for g in groups {
            for member in &g.config.members {
                let i = candidates
                    .iter()
                    .position(|c| c.sample_id == member.sample_id)
                    .unwrap();
                let result = self.build_specimen_model(g, member, candidates);
                let state = candidates[i].spectral.as_mut().unwrap();
                let force_native_publication = std::mem::take(&mut state.native_source_publication);
                // Saved pending event work survives replay even for automatic
                // members. Explicit refresh, a changed policy/model or native
                // Apply can publish it; simply opening the project cannot.
                let accept_manual_unmix = state.manual_unmix_required && refresh.contains(&g.id);
                if let (Some(saved), Ok(model)) = (&mut state.saved_assembly, &result) {
                    if !force_native_publication
                        && saved.last_model == *model
                        && saved.last_auto_update == member.auto_update
                        && !refresh.contains(&g.id)
                        && !accept_manual_unmix
                        // Native individual Apply can retain an accepted sample
                        // residual distinct from the canonical owner assembly.
                        // An unchanged assembly must not overwrite it on replay
                        // or reopen, including while computation awaits refresh.
                        && (!state.manual_unmix_required
                            || state.needs_update
                            || state.native_reference_pending.is_some())
                    {
                        if let Some(previous) = saved.interrupted_publication.take() {
                            state.pending_model = previous.pending_model;
                            state.empty_result = previous.empty_result;
                            state.needs_update = previous.needs_update;
                            state.status = previous.status;
                            state.error = previous.error;
                        }
                        continue;
                    }
                    saved.interrupted_publication = None;
                    saved.last_model = model.clone();
                    saved.last_auto_update = member.auto_update;
                }
                let publish_full = result.is_ok()
                    && (member.auto_update
                        || refresh.contains(&g.id)
                        || state.manual_unmix_required);
                match result {
                    Ok(Some(model)) => {
                        state.empty_result = false;
                        state.status = FitStatus::Valid;
                        state.error = None;
                        if member.auto_update || refresh.contains(&g.id) {
                            state.manual_unmix_required = false;
                            state.pending_model = None;
                            state.needs_update = false;
                            candidates[i].model = Some(model);
                            candidates[i].legacy = false;
                        } else if state.manual_unmix_required {
                            // Native configuration changes synchronize model/domain
                            // before unmixing; do not expose stale accepted dye data.
                            state.pending_model = None;
                            state.needs_update = true;
                            candidates[i].model = Some(model);
                            candidates[i].legacy = false;
                        } else {
                            state.needs_update = candidates[i].model.as_ref() != Some(&model);
                            state.pending_model = state.needs_update.then_some(model);
                        }
                    }
                    Ok(None) => {
                        state.empty_result = true;
                        state.status = FitStatus::Invalid;
                        state.error = Some(
                            "No active spectral sources remain for this specimen member".into(),
                        );
                        state.pending_model = None;
                        if member.auto_update || refresh.contains(&g.id) {
                            state.manual_unmix_required = false;
                            state.needs_update = false;
                            candidates[i].model = None;
                            candidates[i].legacy = false;
                        } else if state.manual_unmix_required {
                            state.needs_update = true;
                            candidates[i].model = None;
                            candidates[i].legacy = false;
                        } else {
                            state.needs_update = candidates[i].model.is_some();
                        }
                    }
                    Err(error) => {
                        if let Some(saved) = &mut state.saved_assembly {
                            if saved.interrupted_publication.is_none() {
                                saved.interrupted_publication =
                                    Some(crate::spectral_saved::SavedSpectralPublication {
                                        pending_model: state.pending_model.clone(),
                                        empty_result: state.empty_result,
                                        needs_update: state.needs_update,
                                        status: state.status,
                                        error: state.error.clone(),
                                    });
                            }
                        }
                        state.empty_result = false;
                        state.status = FitStatus::Invalid;
                        state.error = Some(error);
                        state.pending_model = None;
                        state.needs_update = true;
                        // Explicit AF setup removal can leave an empty specimen.
                        // Unlike a failed fit, an accepted structural removal
                        // clears its old outputs. Manual members defer this until
                        // refresh, exactly as for a nonempty replacement model.
                    }
                }
                if publish_full && crate::native_af::profile(&g.config).is_some() {
                    let full = self.native_full_member_residual(g, member, candidates)?;
                    candidates[i]
                        .spectral
                        .as_mut()
                        .unwrap()
                        .native_accepted_residual = Some(full);
                }
            }
        }
        Ok(())
    }
    /// Local source owners plus explicitly organized immediate controls. Shared
    /// recipients are not controls merely because they retain an old recipe.
    /// Include disabled local sources; do not recurse into nested specimens.
    fn specimen_reference_controls(&self, group: &SpectralSpecimen) -> Vec<&Sample> {
        let mut ids: HashSet<&str> = group
            .config
            .members
            .iter()
            .filter(|m| !m.own_sources.is_empty())
            .map(|m| m.sample_id.as_str())
            .collect();
        if let Some(hierarchy) = &self.experiment_hierarchy {
            for node in &hierarchy.nodes {
                if matches!(&node.control,
                    Some(crate::experiment_hierarchy::ControlBinding::Spectral { specimen_id })
                        if specimen_id == &group.id)
                {
                    ids.extend(node.sample_ids.iter().map(String::as_str));
                }
            }
        }
        self.samples
            .iter()
            .filter(|sample| {
                ids.contains(sample.id.as_str())
                    && sample
                        .reference_spectra
                        .as_ref()
                        .is_some_and(|p| !p.detached_from_specimen)
            })
            .collect()
    }
    pub(crate) fn spectral_views(&self) -> Vec<Value> {
        self.spectral_specimens.iter().map(|group| {
            let states: Vec<_> = group.config.members.iter().filter_map(|member|
                self.samples.iter().find(|s| s.id == member.sample_id)?.spectral_control.as_ref()
            ).collect();
            let controls = self.specimen_reference_controls(group);
            let source_error = controls.iter().find_map(|sample| {
                let plan = sample.reference_spectra.as_ref()?;
                (plan.status == FitStatus::Invalid && !completed_empty_reference(plan, sample.local_reference_model()))
                    .then_some(plan.error.as_deref().unwrap_or("Spectral specimen assembly is invalid"))
            });
            let error = source_error.or_else(|| states.iter().find_map(|s| s.error.as_deref()));
            let references: Vec<_> = controls.iter().map(|sample| {
                let plan = sample.reference_spectra.as_ref().unwrap();
                json!({"sample_id": sample.id, "status": plan.status, "error": plan.error,
                    "needs_update": plan.needs_update,
                    "empty_result": completed_empty_reference(plan, sample.local_reference_model())})
            }).collect();
            json!({"id":group.id,"config":group.config,
                "common_calibration":self.resolve_common_calibration(&group.config),
                "status":if error.is_some(){"invalid"}else{"valid"},"error":error,
                "needs_update":states.iter().any(|s|s.needs_update || s.manual_unmix_required || s.native_reference_pending.as_ref().is_some_and(|p| p.has_reference_work()))
                    || controls.iter().any(|s| s.reference_spectra.as_ref().unwrap().needs_update),
                "reference_controls":references})
        }).collect()
    }
    /// View-only outcomes refer to the current assembly, including pending manual
    /// updates. The persisted control and configured source selectors stay intact.
    pub(crate) fn spectral_control_view(&self, sample: &Sample) -> Value {
        let Some(control) = &sample.spectral_control else {
            return Value::Null;
        };
        let mut view = json!(control);
        let excluded: Vec<_> = self
            .spectral_specimens
            .iter()
            .find(|g| g.id == control.specimen_id)
            .and_then(|g| {
                g.config
                    .members
                    .iter()
                    .find(|m| m.sample_id == sample.id)
                    .map(|m| (g, m))
            })
            .into_iter()
            .flat_map(|(g, member)| {
                let owner = g.config.resolved_owner(member).ok().flatten();
                g.config
                    .sources
                    .iter()
                    .filter(move |source| {
                        !member.disabled_sources.contains(&source.source_name)
                            && (source.role == SourceRole::Dye || source.unstained_owner == owner)
                            && match member_selection(member, source) {
                                SourceSelection::Library { .. }
                                | SourceSelection::OwnerBaseline => false,
                                SourceSelection::Control { sample_id } => {
                                    self.samples.iter().find(|s| s.id == sample_id).is_some_and(
                                        |donor| {
                                            fitted_omission(
                                                donor.reference_spectra.as_ref(),
                                                donor.local_reference_model(),
                                                &source.source_name,
                                            )
                                        },
                                    )
                                }
                            }
                    })
                    .map(|source| source.source_name.clone())
            })
            .collect();
        view["excluded_sources"] = json!(excluded);
        view
    }
    pub(crate) fn pause_detached_recipe(snapshot: &mut CompensationSnapshot) {
        if let Some(plan) = &mut snapshot.reference {
            plan.detached_from_specimen = true;
            plan.pending_empty = false;
            plan.input.auto_update = false;
            plan.needs_update = true;
            plan.status = FitStatus::Invalid;
            plan.error =
                Some("Detached source reference setup requires explicit standalone Apply".into());
            plan.automatic_reference = None;
            plan.report = Value::Null;
        }
    }
    pub(crate) fn detach_spectral_copy_recipient(
        &self,
        snapshot: &mut CompensationSnapshot,
        groups: &mut [SpectralSpecimen],
    ) -> Result<(), String> {
        let Some((_, member)) = self.specimen_member(groups, &snapshot.sample_id) else {
            return Ok(());
        };
        if !member.own_sources.is_empty() {
            return Err("Control samples cannot receive pasted compensation; edit their control setup instead".into());
        }
        for group in groups {
            group
                .config
                .members
                .retain(|m| m.sample_id != snapshot.sample_id);
            group
                .stain_gate_records
                .retain(|r| r.sample_id != snapshot.sample_id);
        }
        snapshot.retain_detached_native_residual();
        snapshot.spectral = None;
        Self::pause_detached_recipe(snapshot);
        Ok(())
    }
    pub(crate) fn dispatch_spectral_specimen(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        if command == "configure_spectral_specimen" {
            let prior = payload
                .get("id")
                .and_then(Value::as_str)
                .and_then(|id| self.spectral_specimens.iter().find(|g| g.id == id))
                .filter(|g| g.config.native_projection.is_some());
            if let Some(old) = prior {
                let (id, config, _) =
                    self.prepare_specimen_choice_draft_internal(payload.clone(), false)?;
                if let Some(prepared) = self.prepare_native_config_sources(old, config)? {
                    let id = id.unwrap();
                    let mut request =
                        serde_json::to_value(&prepared.config).map_err(|e| e.to_string())?;
                    request["id"] = json!(id);
                    if let Some(organization) = payload.get("organization") {
                        request["organization"] = organization.clone();
                    }
                    // Model publication and plot cleanup are one atomic undo step.
                    let mut staged = self.clone();
                    staged.apply_rebuilt_native_source_dialog(request, &prepared.residuals)?;
                    crate::spectral_library_removal::cleanup_native_plots(
                        &mut staged,
                        self,
                        &id,
                        &prepared.removed,
                    )?;
                    let view = staged.view()?;
                    *self = staged;
                    return Ok(view);
                }
            }
        }
        self.dispatch_spectral_specimen_internal(command, payload, false, None)
    }
    pub(crate) fn apply_rebuilt_native_library_removal(
        &mut self,
        payload: Value,
    ) -> Result<Value, String> {
        self.dispatch_spectral_specimen_internal("configure_spectral_specimen", payload, true, None)
    }

    pub(crate) fn apply_rebuilt_native_source_dialog(
        &mut self,
        payload: Value,
        residuals: &crate::native_source_dialog::ResidualChanges,
    ) -> Result<Value, String> {
        self.dispatch_spectral_specimen_internal(
            "configure_spectral_specimen",
            payload,
            true,
            Some(residuals),
        )
    }

    fn dispatch_spectral_specimen_internal(
        &mut self,
        command: &str,
        payload: Value,
        trusted_native_library_rebuild: bool,
        native_residuals: Option<&crate::native_source_dialog::ResidualChanges>,
    ) -> Result<Value, String> {
        let mut groups = self.spectral_specimens.clone();
        let mut changes = vec![];
        let id;
        let mut allocated_next = None;
        let mut organization = None;
        let mut structural_removal = false;
        let mut preserve_native_local = HashSet::new();
        if command == "configure_spectral_specimen" {
            let (requested_id, mut config, requested_organization) = self
                .prepare_specimen_choice_draft_internal(payload, trusted_native_library_rebuild)?;
            if trusted_native_library_rebuild {
                self.require_native_source_validation_available(&config)?;
            }
            organization = requested_organization;
            if config.sources.is_empty()
                && !requested_id
                    .as_ref()
                    .is_some_and(|id| groups.iter().any(|g| &g.id == id))
            {
                return Err(
                    "Spectral specimen requires unique detectors and 1..=detector-count sources"
                        .into(),
                );
            }
            let prior = requested_id
                .as_ref()
                .and_then(|id| groups.iter().find(|g| &g.id == id));
            structural_removal = prior.is_some_and(|old| {
                old.config.sources.is_empty()
                    || old.config.sources.iter().any(|source| {
                        !config
                            .sources
                            .iter()
                            .any(|new| new.source_name == source.source_name)
                    })
            });
            if trusted_native_library_rebuild
                || prior.is_some_and(|old| {
                    old.config.native_projection.is_some()
                        && old.config.local_library.iter().any(|library| {
                            !config
                                .local_library
                                .iter()
                                .any(|new| new.setup_id == library.setup_id)
                        })
                })
            {
                preserve_native_local.extend(
                    config
                        .members
                        .iter()
                        .filter(|m| m.assembly == MemberAssembly::LocalOnly)
                        .map(|m| m.sample_id.clone()),
                );
            }
            config.normalize_owner_defaults(prior.map(|g| &g.config))?;
            (id, allocated_next) = self.spectral_specimen_identity(requested_id);
            let mut stain_gate_records = match prior {
                Some(old) if old.config.solver.method != config.solver.method => {
                    self.collect_stain_records(old)?
                }
                Some(old) => old.stain_gate_records.clone(),
                None => vec![],
            };
            stain_gate_records
                .retain(|r| config.members.iter().any(|m| m.sample_id == r.sample_id));
            let group = SpectralSpecimen {
                id: id.clone(),
                config,
                stain_gate_records,
            };
            if organization.is_some() && prior.is_some_and(|g| g == &group) {
                // A reviewed organization-only edit is not a scientific refresh.
                // In particular preserve accepted and pending manual models,
                // local authority columns and unavailable-source status exactly.
                let hierarchy = self.stage_spectral_organization(
                    &id,
                    &groups,
                    organization.as_ref(),
                    self.experiment_hierarchy.clone(),
                )?;
                let changes = hierarchy
                    .as_ref()
                    .map_or_else(Vec::new, |h| self.normalized_hierarchy_states(h, &[], true));
                self.apply_compensation_metadata_with_hierarchy(
                    &changes,
                    true,
                    &groups,
                    &self.spectral_library.clone(),
                    hierarchy.as_ref(),
                )?;
                return self.view();
            }
            let manual_pending = prior
                .map(|old| {
                    if trusted_native_library_rebuild {
                        crate::native_manual_unmix::pending_after_source_apply(
                            &old.config,
                            &group.config,
                            &self.samples,
                        )
                    } else {
                        crate::native_manual_unmix::pending_after_library_removal(
                            &old.config,
                            &group.config,
                            &self.samples,
                        )
                    }
                })
                .transpose()?
                .unwrap_or_default();
            for sample in &self.samples {
                let old = sample
                    .spectral_control
                    .as_ref()
                    .is_some_and(|c| c.specimen_id == id);
                let member = group
                    .config
                    .members
                    .iter()
                    .find(|m| m.sample_id == sample.id);
                if old || member.is_some() {
                    let mut snapshot = CompensationSnapshot::from_sample(sample);
                    if member.is_none() {
                        snapshot.retain_detached_native_residual();
                    } else {
                        snapshot.native_residual_snapshot = None;
                    }
                    snapshot.spectral = member
                        .map(|m| self.initial_spectral_control(sample, &group, m))
                        .transpose()?;
                    if let Some(control) = snapshot.spectral.as_mut() {
                        control.native_source_publication = trusted_native_library_rebuild;
                        if trusted_native_library_rebuild
                            && control.native_parameter_visibility.is_some()
                        {
                            if let Some(member) = member {
                                control.native_parameter_order = Some(
                                    group
                                        .config
                                        .sources
                                        .iter()
                                        .map(|s| s.source_name.clone())
                                        .collect(),
                                );
                                control.native_parameter_visibility =
                                    Some(crate::native_parameter_visibility::generated(
                                        &group.config,
                                        member,
                                    ));
                            }
                        }
                        if let Some(columns) = native_residuals.and_then(|all| all.get(&sample.id))
                        {
                            control.residual_columns = columns.clone();
                            // Native Apply copies the dialog's owned spillover
                            // columns into ControlCompMatrixForUnmixed and resets
                            // other columns. Keep the local numerical model and
                            // its owned-column view consistent for later refresh.
                            if let Some(model) = &mut control.source_model {
                                if let Some(outputs) = &model.source_channels {
                                    model.residual_matrix = Some(
                                        outputs
                                            .iter()
                                            .enumerate()
                                            .map(|(i, target)| {
                                                outputs
                                                    .iter()
                                                    .enumerate()
                                                    .map(|(j, source)| {
                                                        columns
                                                            .get(&source.name)
                                                            .and_then(|column| {
                                                                column.get(&target.name)
                                                            })
                                                            .copied()
                                                            .unwrap_or(f64::from(i == j))
                                                    })
                                                    .collect()
                                            })
                                            .collect(),
                                    );
                                }
                            }
                        }
                        if manual_pending.contains(&sample.id) {
                            control.manual_unmix_required = true;
                        }
                        if control.manual_unmix_required
                            && (trusted_native_library_rebuild
                                || manual_pending.contains(&sample.id))
                        {
                            // Force this explicit source publication through
                            // assembly even if the canonical model is unchanged.
                            // Aggregation restores needs_update=true afterwards;
                            // persisted pending sample drafts can then survive
                            // ordinary reconciliation without being overwritten.
                            control.needs_update = false;
                        }
                    } else {
                        Self::pause_detached_recipe(&mut snapshot);
                    }
                    changes.push(snapshot);
                }
            }
            groups.retain(|g| g.id != id);
            groups.push(group);
        } else {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Request {
                id: String,
            }
            id = serde_json::from_value::<Request>(payload)
                .map_err(|e| e.to_string())?
                .id;
            if !groups.iter().any(|g| g.id == id) {
                return Err("Spectral specimen does not exist".into());
            }
            if command == "remove_spectral_specimen" {
                groups.retain(|g| g.id != id);
                for sample in &self.samples {
                    if sample
                        .spectral_control
                        .as_ref()
                        .is_some_and(|c| c.specimen_id == id)
                    {
                        let mut snapshot = CompensationSnapshot::from_sample(sample);
                        snapshot.retain_detached_native_residual();
                        snapshot.spectral = None;
                        Self::pause_detached_recipe(&mut snapshot);
                        changes.push(snapshot);
                    }
                }
            } else if command != "refresh_spectral_specimen" {
                return Err("Unknown spectral specimen command".into());
            }
        }
        let mut refreshed_controls = vec![];
        let refresh = if command == "refresh_spectral_specimen" {
            self.refresh_native_owner_residual(groups.iter_mut().find(|g| g.id == id).unwrap());
            if let Some(native) = groups
                .iter_mut()
                .find(|g| g.id == id)
                .unwrap()
                .config
                .native_projection
                .as_mut()
            {
                native.saved_library_sources.clear();
            }
            let group = groups.iter().find(|g| g.id == id).unwrap();
            for sample in self.specimen_reference_controls(group) {
                let plan = sample.reference_spectra.as_ref().unwrap();
                if plan.needs_update
                    || (plan.status == FitStatus::Invalid
                        && !completed_empty_reference(plan, sample.local_reference_model()))
                {
                    let mut snapshot = CompensationSnapshot::from_sample(sample);
                    // Explicit refresh is a one-shot request, not a change to
                    // the source's automatic/manual preference.
                    snapshot.reference.as_mut().unwrap().refresh_requested = true;
                    changes.push(snapshot);
                    refreshed_controls.push(sample.id.clone());
                }
            }
            vec![id.clone()]
        } else {
            vec![]
        };
        let mut changes =
            self.reconcile_auto_candidates_for_specimens(changes, &[], false, &groups, &refresh)?;
        // Native all-dyes=false skips source-domain synchronization. A source
        // dialog can still request manual unmixing, but must retain this member's
        // accepted local matrix and channel domain while changing the owner.
        for state in changes
            .iter_mut()
            .filter(|s| preserve_native_local.contains(&s.sample_id))
        {
            let before = self
                .samples
                .iter()
                .find(|s| s.id == state.sample_id)
                .unwrap();
            state.model = before.compensation_state.clone();
            if let (Some(control), Some(old)) = (&mut state.spectral, &before.spectral_control) {
                control.saved_assembly = old.saved_assembly.clone();
                control.pending_model = old.pending_model.clone();
                control.empty_result = old.empty_result;
                control.status = old.status;
                control.error = old.error.clone();
                control.needs_update = old.needs_update || control.manual_unmix_required;
            }
        }
        for sample_id in refreshed_controls {
            let sample = self.samples.iter().find(|s| s.id == sample_id).unwrap();
            let snapshot = changes.iter().find(|c| c.sample_id == sample_id);
            let plan = snapshot
                .and_then(|c| c.reference.as_ref())
                .or(sample.reference_spectra.as_ref())
                .unwrap();
            let model =
                snapshot.map_or_else(|| sample.local_reference_model(), |c| c.reference_model());
            if plan.status == FitStatus::Invalid && !completed_empty_reference(plan, model) {
                // Keep the existing atomic-error contract: a failed refit must
                // not be presented as a successful assembly from an old model.
                return Err(plan
                    .error
                    .clone()
                    .unwrap_or_else(|| "Spectral specimen assembly is invalid".into()));
            }
        }
        if command != "remove_spectral_specimen" {
            for member in &groups.iter().find(|g| g.id == id).unwrap().config.members {
                let state = changes
                    .iter()
                    .find(|c| c.sample_id == member.sample_id)
                    .and_then(|c| c.spectral.as_ref())
                    .or_else(|| {
                        self.samples
                            .iter()
                            .find(|s| s.id == member.sample_id)
                            .and_then(|s| s.spectral_control.as_ref())
                    });
                if let Some(state) = state.filter(|s| {
                    s.status == FitStatus::Invalid
                        && !((command == "refresh_spectral_specimen" || structural_removal)
                            && s.empty_result)
                }) {
                    return Err(state
                        .error
                        .clone()
                        .unwrap_or("Spectral specimen assembly is invalid".into()));
                }
            }
        }
        let (changes, base) = self.synchronize_hierarchy_roles(&changes)?;
        let hierarchy =
            self.stage_spectral_organization(&id, &groups, organization.as_ref(), base)?;
        let changes = hierarchy.as_ref().map_or(changes.clone(), |h| {
            self.normalized_hierarchy_states(h, &changes, true)
        });
        self.apply_compensation_metadata_with_hierarchy(
            &changes,
            true,
            &groups,
            &self.spectral_library.clone(),
            hierarchy.as_ref(),
        )?;
        if let Some(next) = allocated_next {
            self.next_id = next;
        }
        self.view()
    }
}
impl Sample {
    pub(crate) fn local_reference_model(&self) -> Option<&CompensationState> {
        self.spectral_control
            .as_ref()
            .map_or(self.compensation_state.as_ref(), |c| {
                c.source_model.as_ref()
            })
    }
}
impl Session {
    pub(crate) fn stage_spectral_model_edit(
        &self,
        snapshot: &mut CompensationSnapshot,
        sample: &Sample,
        incoming: Option<CompensationState>,
    ) -> Result<(), String> {
        let Some((group, member)) = self.specimen_member(&self.spectral_specimens, &sample.id)
        else {
            let mut incoming = incoming;
            if let Some(model) = &mut incoming {
                self.stage_native_residual_edit(sample, snapshot, model, &[])?;
            } else {
                snapshot.native_residual_snapshot = None;
            }
            snapshot.model = incoming;
            return Ok(());
        };
        let mut model = incoming
            .ok_or("Detach from the spectral specimen before clearing its processing model")?;
        model.validate(sample.original.channels.len())?;
        if !matches!(model.method.as_str(), "ls" | "wls" | "wls_event") {
            return Err("Spectral specimen members require spectral source models".into());
        }
        let control = snapshot
            .spectral
            .as_mut()
            .ok_or("Spectral member has no local source state")?;
        let residual_only = sample
            .compensation_state
            .as_ref()
            .is_some_and(|old| old.reference_matches(&model));
        let ns = names(&model)?
            .iter()
            .map(|s| s.to_string())
            .collect::<Vec<_>>();
        if residual_only {
            let old = sample.compensation_state.as_ref().unwrap();
            for (j, name) in ns.iter().enumerate() {
                if !member.own_sources.contains(name)
                    && (0..ns.len()).any(|i| residual(old, i, j) != residual(&model, i, j))
                {
                    return Err("Only owned spectral source residual columns can be edited on a specimen member".into());
                }
            }
        } else {
            for owned in &member.own_sources {
                source_column(&model, owned)?;
            }
            if member.own_sources.is_empty() {
                return Err(
                    "This specimen member owns no editable spectral source references".into(),
                );
            }
            control.source_model = Some(model.clone());
        }
        for source in &member.own_sources {
            if residual_only && !ns.contains(source) {
                continue;
            }
            let col = source_column(&model, source)?;
            let map = control.residual_columns.entry(source.clone()).or_default();
            for (i, name) in ns.iter().enumerate() {
                // Imported controls can display another control's self residual.
                // Only a changed displayed cell is an edit to this raw donor;
                // copying the remaining visible column would erase its saved
                // local values (including an untouched H/A partner).
                if residual_only
                    && group.config.native_projection.is_some()
                    && residual(sample.compensation_state.as_ref().unwrap(), i, col)
                        == residual(&model, i, col)
                {
                    continue;
                }
                if group.config.sources.iter().any(|s| s.source_name == *name) {
                    map.insert(name.clone(), residual(&model, i, col));
                }
            }
        }
        if let Some(local) = &mut control.source_model {
            let localnames = names(local)?
                .iter()
                .map(|s| s.to_string())
                .collect::<Vec<_>>();
            let mut r = vec![vec![0.; localnames.len()]; localnames.len()];
            for (j, source) in localnames.iter().enumerate() {
                for (i, target) in localnames.iter().enumerate() {
                    r[i][j] = if member.own_sources.contains(source) {
                        control
                            .residual_columns
                            .get(source)
                            .and_then(|c| c.get(target))
                            .copied()
                            .unwrap_or(if i == j { 1. } else { 0. })
                    } else if local.residual_full_matrix {
                        residual(local, i, j)
                    } else if i == j {
                        1.
                    } else {
                        0.
                    };
                }
            }
            local.residual_matrix = Some(r);
        }
        if residual_only {
            self.stage_native_residual_edit(sample, snapshot, &mut model, &[])?;
            snapshot.model = Some(model);
        } else {
            snapshot.model = sample.compensation_state.clone();
        }
        Ok(())
    }
}
