//! Atomic workspace compensation transactions. Histories retain models and
//! scoped automatic axis metadata, never event arrays.
use crate::{
    compensation::CompensationState,
    model::Dataset,
    plots::PlotState,
    session::{Gate, PlotSettings, Sample, Session},
    sharing,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CompensationSnapshot {
    pub sample_id: String,
    pub model: Option<CompensationState>,
    pub palette: Option<crate::copy_palette::CompensationPalette>,
    pub acquisition_calibration: Option<crate::spectral_library::Calibration>,
    pub declared_spectral_channels: Vec<crate::model::Channel>,
    pub auto: Option<crate::auto_compensation_live::AutoCompensationSetup>,
    pub reference: Option<crate::reference_spectra_session::ReferenceSetup>,
    pub spectral: Option<crate::spectral_specimen::SpectralControl>,
    pub native_residual_snapshot: Option<crate::native_residual_snapshot::NativeCopiedState>,
    pub legacy: bool,
    pub source_id: Option<String>,
    pub ordinary_source: Option<crate::ordinary_specimen::OrdinarySpecimenReference>,
    pub ordinary_control: Option<crate::ordinary_specimen::OrdinaryControlState>,
    pub control: bool,
    pub group: String,
}
impl CompensationSnapshot {
    pub(crate) fn from_sample(sample: &Sample) -> Self {
        Self {
            sample_id: sample.id.clone(),
            model: sample.compensation_state.clone(),
            palette: sample.compensation_palette.clone(),
            acquisition_calibration: sample.acquisition_calibration.clone(),
            declared_spectral_channels: sample.declared_spectral_channels.clone(),
            auto: sample.auto_compensation.clone(),
            reference: sample.reference_spectra.clone(),
            spectral: sample.spectral_control.clone(),
            native_residual_snapshot: sample.native_residual_snapshot.clone(),
            legacy: sample.legacy_working
                || (sample.working.is_some()
                    && sample.compensation_state.is_none()
                    && sample.declared_spectral_channels.is_empty()),
            source_id: sample.compensation_source_id.clone(),
            ordinary_source: sample.ordinary_source.clone(),
            ordinary_control: sample.ordinary_control.clone(),
            control: sample.compensation_control,
            group: sample.compensation_group.clone(),
        }
    }
}
#[derive(Clone, Debug)]
pub struct CompensationTransaction {
    pub(crate) organization: Option<Vec<crate::organization::AnnotationEdit>>,
    pub(crate) control_edits: Vec<crate::control_metadata_history::ControlMetadataEdit>,
    pub axis_edits: Vec<crate::control_axis_history::ControlAxisEdit>,
    pub before_hierarchy: Option<crate::experiment_hierarchy::ExperimentHierarchy>,
    pub after_hierarchy: Option<crate::experiment_hierarchy::ExperimentHierarchy>,
    pub before_library: Vec<crate::spectral_library::LibraryEntry>,
    pub after_library: Vec<crate::spectral_library::LibraryEntry>,
    pub before_ordinary_specimens: Vec<crate::ordinary_specimen::OrdinarySpecimen>,
    pub after_ordinary_specimens: Vec<crate::ordinary_specimen::OrdinarySpecimen>,
    pub before_specimens: Vec<crate::spectral_specimen::SpectralSpecimen>,
    pub after_specimens: Vec<crate::spectral_specimen::SpectralSpecimen>,
    pub before: Vec<CompensationSnapshot>,
    pub after: Vec<CompensationSnapshot>,
}
struct Prepared {
    index: usize,
    snapshot: CompensationSnapshot,
    working: Option<Dataset>,
    cache: Option<Dataset>,
    preserve_cache: bool,
    preserve_working: bool,
    gained: Option<std::sync::Arc<Dataset>>,
    warnings: Vec<String>,
    settings: PlotSettings,
    plots: Vec<PlotState>,
    gates: Vec<Gate>,
}

enum OrdinaryView<'a> {
    Transfer(&'a mut Value),
    Preview(&'a mut Value, crate::plots::QuickPreview),
}

impl Prepared {
    fn exchange_ordinary(&mut self, sample: &mut Sample) {
        use std::mem::swap;
        let c = &mut self.snapshot;
        swap(&mut sample.compensation_state, &mut c.model);
        swap(&mut sample.compensation_group, &mut c.group);
        swap(&mut sample.compensation_source_id, &mut c.source_id);
        swap(&mut sample.ordinary_source, &mut c.ordinary_source);
        swap(&mut sample.auto_compensation, &mut c.auto);
        swap(&mut sample.settings, &mut self.settings);
        swap(&mut sample.gates, &mut self.gates);
        swap(&mut sample.plots, &mut self.plots);
        swap(&mut sample.warnings, &mut self.warnings);
        swap(&mut sample.gained, &mut self.gained);
        if !self.preserve_working {
            swap(&mut sample.working, &mut self.working);
        }
    }
}

// Plot-only missing axes fall back to channel 0 (X) and channel 1, or 0 (Y).
// Gates are scientific dependencies: removing an axis they use rejects the whole transaction.
// Always remap CURRENT metadata, including on undo/redo; history must never restore stale layouts.
pub(crate) fn remap_plot(
    sample: &Sample,
    data: &Dataset,
) -> Result<(PlotSettings, Vec<PlotState>, Vec<Gate>), String> {
    let old = sample.data();
    if old
        .channels
        .iter()
        .map(|c| &c.name)
        .eq(data.channels.iter().map(|c| &c.name))
    {
        return Ok((
            sample.settings.clone(),
            sample.plots.clone(),
            sample.gates.clone(),
        ));
    }
    let map = |i: usize| -> Option<usize> {
        let name = &old.channels.get(i)?.name;
        if old.channels.iter().filter(|c| &c.name == name).count() != 1 {
            return None;
        }
        let mut matches = data
            .channels
            .iter()
            .enumerate()
            .filter(|(_, c)| &c.name == name);
        let result = matches.next()?.0;
        if matches.next().is_some() {
            None
        } else {
            Some(result)
        }
    };
    let mut settings = sample.settings.clone();
    settings.x = map(settings.x).unwrap_or(0);
    settings.y = map(settings.y).unwrap_or(usize::from(data.channels.len() > 1));
    let mut plots = sample.plots.clone();
    for plot in &mut plots {
        plot.logicle_settings = plot
            .logicle_settings
            .iter()
            .filter_map(|(channel, setting)| map(*channel).map(|mapped| (mapped, setting.clone())))
            .collect();
        if map(plot.settings.x).is_none() {
            plot.axis_ranges.x = None;
            plot.axis_minima.x = Default::default();
        }
        if map(plot.settings.y).is_none() && plot.kind != "histogram" {
            plot.axis_ranges.y = None;
            plot.axis_minima.y = Default::default();
        }
        plot.settings.x = map(plot.settings.x).unwrap_or(0);
        plot.settings.y = map(plot.settings.y).unwrap_or(usize::from(data.channels.len() > 1));
    }
    let mut gates = sample.gates.clone();
    for gate in &mut gates {
        let name = gate.name.clone();
        let Some(gate) = gate.geometry_mut() else {
            continue;
        };
        gate.x = map(gate.x)
            .ok_or_else(|| format!("门 {} 使用的通道将被移除或变得不唯一；请先处理该门", name))?;
        if !matches!(gate.shape, crate::gates::Shape::Range { .. }) {
            gate.y = map(gate.y).ok_or_else(|| {
                format!("门 {} 使用的通道将被移除或变得不唯一；请先处理该门", name)
            })?;
        } else {
            gate.y = if gate.dynamic_axes {
                plots
                    .iter()
                    .find(|p| Some(&p.id) == gate.owner_plot_id.as_ref())
                    .map(|p| p.settings.y)
                    .unwrap_or_else(|| map(gate.y).unwrap_or(gate.x))
            } else {
                map(gate.y).unwrap_or(gate.x)
            };
        }
    }
    Ok((settings, plots, gates))
}

impl Session {
    fn sample_index(&self, id: &str) -> Result<usize, String> {
        self.samples
            .iter()
            .position(|s| s.id == id)
            .ok_or_else(|| format!("样本不存在: {id}"))
    }
    fn snapshot(&self, id: &str) -> Result<CompensationSnapshot, String> {
        Ok(CompensationSnapshot::from_sample(
            &self.samples[self.sample_index(id)?],
        ))
    }
    fn validate_snapshot_graph(
        &self,
        changes: &[CompensationSnapshot],
        hierarchy: Option<&crate::experiment_hierarchy::ExperimentHierarchy>,
    ) -> Result<(), String> {
        let all: Vec<_> = self
            .samples
            .iter()
            .map(|s| {
                changes
                    .iter()
                    .find(|c| c.sample_id == s.id)
                    .cloned()
                    .unwrap_or_else(|| CompensationSnapshot::from_sample(s))
            })
            .collect();
        if let Some(hierarchy) = hierarchy {
            self.validate_hierarchy_science(hierarchy, &all)?;
        }
        let mut groups = HashSet::new();
        for state in &all {
            if state.group.trim().is_empty() || state.group.len() > 256 {
                return Err("实验组名称须为1至256字节".into());
            }
            if state.control {
                if state.source_id.is_some()
                    || state
                        .model
                        .as_ref()
                        .is_none_or(|m| m.method != "compensation")
                {
                    return Err("补偿对照必须持有独立传统补偿矩阵".into());
                }
                if hierarchy.is_none() && !groups.insert(&state.group) {
                    return Err("同一实验组只能有一个权威补偿对照".into());
                }
            }
            if let Some(source_id) = &state.source_id {
                if !self.samples[self.sample_index(&state.sample_id)?].allows_ordinary_link() {
                    return Err(crate::ordinary_saved::LINK_INELIGIBLE.into());
                }
                let source = all
                    .iter()
                    .find(|s| &s.sample_id == source_id)
                    .ok_or("链接的补偿对照不存在")?;
                sharing::validate_link(
                    sharing::SharingIdentity {
                        id: &source.sample_id,
                        group: &source.group,
                        is_control: source.control,
                    },
                    sharing::SharingIdentity {
                        id: &state.sample_id,
                        group: &state.group,
                        is_control: state.control,
                    },
                    source.model.as_ref(),
                )?;
                let source_sample = &self.samples[self.sample_index(source_id)?];
                let target_sample = &self.samples[self.sample_index(&state.sample_id)?];
                let expected = sharing::remap_compensation(
                    source.model.as_ref().ok_or("补偿对照没有矩阵")?,
                    source_sample.base_data(),
                    target_sample.base_data(),
                )?;
                if state.model.as_ref() != Some(&expected) {
                    return Err("链接样本的矩阵与对照不一致".into());
                }
            }
        }
        Ok(())
    }
    pub fn validate_compensation_links(&self) -> Result<(), String> {
        self.validate_snapshot_graph(&[], self.experiment_hierarchy.as_ref())
    }
    pub(crate) fn apply_compensation_snapshots(
        &mut self,
        changes: &[CompensationSnapshot],
        record: bool,
    ) -> Result<(), String> {
        self.apply_compensation_snapshots_with_specimens(
            changes,
            record,
            &self.spectral_specimens.clone(),
        )
    }
    pub(crate) fn apply_compensation_snapshots_with_specimens(
        &mut self,
        changes: &[CompensationSnapshot],
        record: bool,
        specimens: &[crate::spectral_specimen::SpectralSpecimen],
    ) -> Result<(), String> {
        self.apply_compensation_metadata(changes, record, specimens, &self.spectral_library.clone())
    }
    pub(crate) fn apply_compensation_metadata(
        &mut self,
        changes: &[CompensationSnapshot],
        record: bool,
        specimens: &[crate::spectral_specimen::SpectralSpecimen],
        library: &[crate::spectral_library::LibraryEntry],
    ) -> Result<(), String> {
        let (changes, hierarchy) = self.synchronize_hierarchy_roles(changes)?;
        self.apply_compensation_metadata_with_hierarchy(
            &changes,
            record,
            specimens,
            library,
            hierarchy.as_ref(),
        )
    }
    pub(crate) fn apply_compensation_metadata_with_hierarchy(
        &mut self,
        changes: &[CompensationSnapshot],
        record: bool,
        specimens: &[crate::spectral_specimen::SpectralSpecimen],
        library: &[crate::spectral_library::LibraryEntry],
        hierarchy: Option<&crate::experiment_hierarchy::ExperimentHierarchy>,
    ) -> Result<(), String> {
        self.apply_compensation_transaction(
            changes,
            record,
            specimens,
            library,
            hierarchy,
            &self.ordinary_specimens.clone(),
            None,
        )
    }
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn apply_compensation_transaction(
        &mut self,
        changes: &[CompensationSnapshot],
        record: bool,
        specimens: &[crate::spectral_specimen::SpectralSpecimen],
        library: &[crate::spectral_library::LibraryEntry],
        hierarchy: Option<&crate::experiment_hierarchy::ExperimentHierarchy>,
        ordinary_specimens: &[crate::ordinary_specimen::OrdinarySpecimen],
        replay: Option<(&CompensationTransaction, bool)>,
    ) -> Result<(), String> {
        self.apply_compensation_transaction_inner(
            changes,
            record,
            specimens,
            library,
            hierarchy,
            ordinary_specimens,
            replay,
            false,
            None,
        )
    }

    /// Publish an already staged native dialog result without a second donor
    /// merge. The dialog has explicitly ordered owner sync and target Apply.
    pub(crate) fn apply_native_dialog_metadata(
        &mut self,
        changes: &[CompensationSnapshot],
        specimens: &[crate::spectral_specimen::SpectralSpecimen],
    ) -> Result<(), String> {
        self.apply_compensation_transaction_inner(
            changes,
            true,
            specimens,
            &self.spectral_library.clone(),
            self.experiment_hierarchy.clone().as_ref(),
            &self.ordinary_specimens.clone(),
            None,
            true,
            None,
        )
    }

    /// Render the prospective ordinary transaction before publishing any
    /// history. No source events or previous working arrays are cloned.
    pub(crate) fn commit_ordinary_transfer(
        &mut self,
        changes: &[CompensationSnapshot],
        hierarchy: Option<&crate::experiment_hierarchy::ExperimentHierarchy>,
    ) -> Result<Value, String> {
        self.render_ordinary_transfer(changes, hierarchy, true)
    }

    // A tree drop and its undo own both the plot graph and the model. Stage
    // the same validated working arrays, but never record a second undo step.
    pub(crate) fn render_ordinary_transfer(
        &mut self,
        changes: &[CompensationSnapshot],
        hierarchy: Option<&crate::experiment_hierarchy::ExperimentHierarchy>,
        record: bool,
    ) -> Result<Value, String> {
        let mut view = Value::Null;
        self.apply_compensation_transaction_inner(
            changes,
            record,
            &self.spectral_specimens.clone(),
            &self.spectral_library.clone(),
            hierarchy,
            &self.ordinary_specimens.clone(),
            None,
            false,
            Some(OrdinaryView::Transfer(&mut view)),
        )?;
        if view.is_null() { return self.view(); }
        Ok(view)
    }

    #[allow(clippy::too_many_arguments)]
    fn apply_compensation_transaction_inner(
        &mut self,
        changes: &[CompensationSnapshot],
        record: bool,
        specimens: &[crate::spectral_specimen::SpectralSpecimen],
        library: &[crate::spectral_library::LibraryEntry],
        hierarchy: Option<&crate::experiment_hierarchy::ExperimentHierarchy>,
        ordinary_specimens: &[crate::ordinary_specimen::OrdinarySpecimen],
        replay: Option<(&CompensationTransaction, bool)>,
        explicit_native_publication: bool,
        ordinary_view: Option<OrdinaryView<'_>>,
    ) -> Result<(), String> {
        let native_groups = if replay.is_some() || explicit_native_publication {
            std::borrow::Cow::Borrowed(specimens)
        } else {
            self.native_owner_publication(specimens, changes)
        };
        let specimens = native_groups.as_ref();
        if let Some(h) = hierarchy {
            self.validate_hierarchy_spectral_bindings(h, specimens)?;
            for node in &h.nodes {
                if library.iter().any(|e| e.id == node.id)
                    || specimens.iter().any(|g| {
                        g.id == node.id
                            || g.config.local_library.iter().any(|l| l.setup_id == node.id)
                    })
                {
                    return Err("Hierarchy IDs must not collide with workspace IDs".into());
                }
            }
        }
        let mut ids = HashSet::new();
        for entry in library {
            entry.validate()?;
            if !ids.insert(&entry.id)
                || self.samples.iter().any(|s| {
                    s.id == entry.id
                        || s.gates.iter().any(|g| g.id == entry.id)
                        || s.plots.iter().any(|p| p.id == entry.id)
                        || s.control_gate_groups.iter().any(|g| g.id == entry.id)
                })
                || specimens.iter().any(|g| g.id == entry.id)
            {
                return Err("Catalog IDs must be unique and not collide with workspace IDs".into());
            }
        }
        if changes.is_empty()
            && ordinary_specimens == self.ordinary_specimens
            && specimens == self.spectral_specimens
            && library == self.spectral_library
            && hierarchy == self.experiment_hierarchy.as_ref()
        {
            return Ok(());
        }
        let before_ordinary_specimens = self.ordinary_specimens.clone();
        let before_specimens = self.spectral_specimens.clone();
        let before_library = self.spectral_library.clone();
        let before_hierarchy = self.experiment_hierarchy.clone();
        let mut ids = HashSet::new();
        for change in changes {
            if let Some(state) = &change.native_residual_snapshot {
                if change.spectral.is_some() {
                    return Err(
                        "Native residual snapshot cannot overlap spectral membership".into(),
                    );
                }
                state.validate(change.model.as_ref())?;
            }
            let sample = &self.samples[self.sample_index(&change.sample_id)?];
            if let Some(model) = &change.model {
                // Model equality and a cached output never establish that its
                // required input observations are still available.
                model.validate(sample.base_data().channels.len())?;
                sample.base_data().validate()?;
                sample.base_data().require_channels(&model.channels)?;
            }
            if !ids.insert(&change.sample_id) {
                return Err("补偿事务含重复样本".into());
            }
        }
        for setup in changes.iter().filter_map(|c| c.auto.as_ref()) {
            for s in self.samples.iter().filter(|s| s.post_gain.is_some()) {
                if setup.input.controls.iter().any(|c| c.sample_id == s.id)
                    || setup.input.universal_negative.as_ref().is_some_and(|c| c.sample_id == s.id) {
                    return Err("Clear post gain before converting a sample to a control".into());
                }
            }
        }
        self.validate_snapshot_graph(changes, hierarchy)?;
        self.validate_ordinary_registry(ordinary_specimens, changes, hierarchy)?;
        let before: Vec<_> = changes
            .iter()
            .map(|c| self.snapshot(&c.sample_id))
            .collect::<Result<_, _>>()?;
        let mut prepared = Vec::new();
        let mut axis_edits = Vec::new();
        for change in changes {
            let mut change = change.clone();
            let index = self.sample_index(&change.sample_id)?;
            let sample = &self.samples[index];
            if sample.is_only_unmixed() {
                // Source-bound capability survives residual reset and history replay.
                // Dye observations cannot support a replacement detector fit.
                let same_basis = match (&sample.compensation_state, &change.model) {
                    (Some(old), Some(new)) => {
                        old.method == "unmixed"
                            && new.method == "unmixed"
                            && old.reference_matches(new)
                    }
                    (None, None) => true,
                    _ => false,
                };
                if !same_basis
                    || change.reference != sample.reference_spectra
                    || change.auto != sample.auto_compensation
                    || change.spectral != sample.spectral_control
                    || change.palette != sample.compensation_palette
                    || change.acquisition_calibration != sample.acquisition_calibration
                    || change.declared_spectral_channels != sample.declared_spectral_channels
                    || change.source_id != sample.compensation_source_id
                    || change.ordinary_source != sample.ordinary_source
                    || change.ordinary_control != sample.ordinary_control
                    || change.control != sample.compensation_control
                {
                    return Err("Only-unmixed input permits residual compensation edits only; detector observations are unavailable".into());
                }
            } else if change.model.as_ref().is_some_and(|m| m.method == "unmixed") {
                return Err(
                    "Stored dye compensation requires a source-bound only-unmixed import".into(),
                );
            }
            crate::copy_palette::reconcile_context(&mut change, sample);
            if let Some(palette) = &change.palette {
                palette.validate(change.model.as_ref())?;
                if let Some(frozen) = &palette.frozen {
                    frozen.validate_basis(change.model.as_ref().unwrap(), sample.base_data())?;
                }
            }
            if change.native_residual_state().is_some() {
                change.sync_native_palette_residual();
            } else if let Some(frozen) = change.palette.as_mut().and_then(|p| p.frozen.as_mut()) {
                frozen.overlay_residual(change.model.as_ref().unwrap())?;
            }
            // Recipe-based outputs remain declared even when a current fit omits
            // every column. Explicit manual replacement/reset keeps its existing
            // removal semantics; declarations are not inferred from stale arrays.
            if (change.reference.is_some()
                || change.spectral.is_some()
                || change.palette.as_ref().is_some_and(|p| p.frozen.is_some()))
                && change
                    .model
                    .as_ref()
                    .is_none_or(|m| m.method != "compensation")
            {
                let mut declarations = change.declared_spectral_channels.clone();
                let mut add = |source: &crate::model::Channel| {
                    if !declarations.iter().any(|c| c.name == source.name) {
                        declarations.push(source.clone());
                    }
                };
                // History already carries the accepted declaration domain.
                // Unioning the current model here would leak newly imported
                // outputs into the state preceding that import on Undo.
                if replay.is_none() {
                    if let Some(sources) = sample
                        .compensation_state
                        .as_ref()
                        .and_then(|m| m.source_channels.as_ref())
                    {
                        for source in sources {
                            add(source);
                        }
                    }
                }
                if let Some(sources) = change
                    .model
                    .as_ref()
                    .and_then(|m| m.source_channels.as_ref())
                {
                    for source in sources {
                        add(source);
                    }
                }
                if let Some(plan) = &change.reference {
                    for source in plan.input.active_sources() {
                        add(source);
                    }
                }
                if let Some(frozen) = change.palette.as_ref().and_then(|p| p.frozen.as_ref()) {
                    for source in &frozen.sources {
                        if let Some(channel) = source.options.iter().find_map(|o| o.source.as_ref())
                        {
                            add(channel);
                        }
                    }
                    // Native source removal replaces the current dye parameter
                    // domain. Ordinary vacant declarations remain in sources;
                    // deleted AF owners must not reappear as unavailable public
                    // channels through the old-model/history union above.
                    if frozen
                        .native_calibration
                        .as_ref()
                        .is_some_and(|c| c.version == 4)
                    {
                        declarations.retain(|channel| {
                            frozen
                                .sources
                                .iter()
                                .any(|source| source.name == channel.name)
                        });
                    }
                }
                change.declared_spectral_channels = declarations;
            } else {
                change.declared_spectral_channels.clear();
            }
            let mut cache = None;
            let mut preserve_cache = false;
            let manual_unmix = change
                .spectral
                .as_ref()
                .is_some_and(|c| c.manual_unmix_required);
            let preserve_working = (change.legacy && change.model.is_none())
                || (change.model == sample.compensation_state
                    && change.legacy == sample.legacy_working
                    && change.declared_spectral_channels == sample.declared_spectral_channels
                    && manual_unmix == sample.needs_manual_unmix()
                    && change.native_residual_state() == sample.native_residual_state());
            if change.legacy
                && change.model.is_none()
                && (sample.working.is_none() || sample.compensation_state.is_some())
            {
                return Err("无法重建缺少模型的旧项目数据".into());
            }
            let (mut working, warnings) = match &change.model {
                _ if preserve_working => {
                    preserve_cache = true;
                    (None, sample.warnings.clone())
                }
                _ if manual_unmix => (
                    Some(sample.manual_unmix_working(change.model.as_ref())?),
                    vec!["Derived spectral channels require manual unmixing".into()],
                ),
                Some(m) if m.method != "compensation" => {
                    let mut base_warnings = vec![];
                    let cached = sample.unmixed_cache.as_ref().filter(|_| {
                        sample
                            .compensation_state
                            .as_ref()
                            .is_some_and(|old| m.reference_matches(old))
                    });
                    let unmixed = if let Some(cached) = cached {
                        preserve_cache = true;
                        base_warnings = sample
                            .warnings
                            .iter()
                            .filter(|w| !w.starts_with("residual:"))
                            .cloned()
                            .collect();
                        cached
                    } else {
                        let (unmixed, warnings) = m.reset_residual()?.apply(sample.base_data())?;
                        base_warnings = warnings;
                        cache = Some(unmixed);
                        cache.as_ref().unwrap()
                    };
                    let (data, warnings) =
                        m.apply_residual_to_unmixed(unmixed, sample.original.channels.len())?;
                    base_warnings.extend(warnings);
                    (Some(data), base_warnings)
                }
                Some(m) => {
                    let (d, w) = m.apply(sample.base_data())?;
                    (Some(d), w)
                }
                None => (None, vec![]),
            };
            if !preserve_working && !manual_unmix {
                if let (Some(full), Some(data)) = (change.native_residual_state(), working.as_mut())
                {
                    full.finalize_data(data, sample.base_data().channels.len())?;
                }
            }
            if !preserve_working && !change.declared_spectral_channels.is_empty() {
                let data = working.get_or_insert_with(|| sample.base_data().clone());
                data.declare_outputs(&change.declared_spectral_channels)?;
            }
            // Compensation always reads the original input. Prepare the downstream
            // gain before committing any model, including undo and linked edits.
            let ungained = if preserve_working {
                sample.ungained_data()
            } else {
                working.as_ref().unwrap_or(sample.base_data())
            };
            let gained = if let Some(gains) = &sample.post_gain {
                if change.control || change.ordinary_control.is_some() || change.spectral.is_some() {
                    return Err("Clear post gain before converting a sample to a control".into());
                }
                if !sample.ungained_data().channels.iter().map(|c| &c.name)
                    .eq(ungained.channels.iter().map(|c| &c.name)) {
                    return Err("Clear post gain before changing the channel list".into());
                }
                if preserve_working {
                    sample.gained.clone()
                } else {
                    Some(std::sync::Arc::new(crate::post_gain::gained_data(ungained, gains)?))
                }
            } else { None };
            let data = gained.as_deref().unwrap_or(ungained);
            let (mut settings, mut plots, mut gates) = remap_plot(sample, data)?;
            let historical = replay.is_some_and(|(tx, undo)| {
                let (from, to) = if undo {
                    (&tx.after, &tx.before)
                } else {
                    (&tx.before, &tx.after)
                };
                from.iter()
                    .find(|s| s.sample_id == sample.id)
                    .is_some_and(|s| s.model == sample.compensation_state)
                    && to
                        .iter()
                        .find(|s| s.sample_id == sample.id)
                        .is_some_and(|s| s.model == change.model)
            });
            if historical {
                let (tx, undo) = replay.unwrap();
                if let Some(edit) = tx.axis_edits.iter().find(|e| e.sample_id == sample.id) {
                    edit.replay(sample, data, &mut plots, &mut gates, undo)?;
                }
                crate::plots::validate_metadata(
                    data,
                    &gates,
                    &plots,
                    sample.active_plot_id.as_deref(),
                )?;
            } else if !preserve_working {
                let before_axes = record.then(|| (plots.clone(), gates.clone()));
                crate::control_axis_refresh::compensation_changed(
                    sample, &change, data, &mut plots, &mut gates,
                )?;
                if let Some((before_plots, before_gates)) = before_axes {
                    if let Some(edit) = crate::control_axis_history::ControlAxisEdit::capture(
                        &sample.id,
                        sample.original.channels.len(),
                        data,
                        &before_plots,
                        &plots,
                        &before_gates,
                        &gates,
                    ) {
                        axis_edits.push(edit);
                    }
                }
            }
            if historical || !preserve_working {
                if let Some(plot) = plots
                    .iter()
                    .find(|p| Some(&p.id) == sample.active_plot_id.as_ref())
                {
                    settings = plot.settings.clone();
                }
            }
            // Validate all dependent gates before any sample becomes visible as changed.
            for gate in gates.iter().filter_map(|g| g.geometry()) {
                gate.x_transform.validate()?;
                gate.y_transform.validate()?;
            }
            prepared.push(Prepared {
                gained,
                index,
                snapshot: change.clone(),
                working,
                cache,
                preserve_cache,
                preserve_working,
                warnings,
                settings,
                plots,
                gates,
            });
        }
        // A legacy compensated array has no model from which an undo can reconstruct it.
        let undoable = before.iter().all(|b| {
            let s = &self.samples[self.sample_index(&b.sample_id).unwrap()];
            s.working.is_none()
                || s.compensation_state.is_some()
                || !s.declared_spectral_channels.is_empty()
                || changes
                    .iter()
                    .any(|c| c.sample_id == b.sample_id && c.legacy)
        });
        if let Some(render) = ordinary_view {
            // Ordinary edits leave the spectral registers unchanged. Swap
            // proposed values into the workspace just long enough to check it.
            let (view, preview) = match render {
                OrdinaryView::Transfer(v) => (v, None),
                OrdinaryView::Preview(v, p) => (v, Some(p)),
            };
            let preview_only = preview.is_some();
            let prior = std::mem::replace(&mut self.experiment_hierarchy, hierarchy.cloned());
            for p in &mut prepared {
                p.exchange_ordinary(&mut self.samples[p.index]);
            }
            let result = match preview {
                Some(p) => self.render_quick_preview(p),
                None => self.view(),
            };
            for p in &mut prepared {
                p.exchange_ordinary(&mut self.samples[p.index]);
            }
            self.experiment_hierarchy = prior;
            *view = result?;
            if record {
                view["can_undo_compensation"] = Value::Bool(undoable);
                view["can_redo_compensation"] = Value::Bool(false);
                if let Some(samples) = view["samples"].as_array_mut() {
                    for sample in samples {
                        sample["can_undo_compensation"] = Value::Bool(undoable);
                        sample["can_redo_compensation"] = Value::Bool(false);
                    }
                }
            }
            if preview_only {
                return Ok(());
            }
        }
        for p in prepared {
            let sample = &mut self.samples[p.index];
            if record {
                if sample.legacy_working {
                    sample.compensation_undo.clear()
                } else {
                    Sample::push_history(
                        &mut sample.compensation_undo,
                        sample.compensation_state.clone(),
                    )
                }
                sample.compensation_redo.clear();
            }
            sample.legacy_working = p.snapshot.legacy;
            sample.compensation_state = p.snapshot.model;
            sample.compensation_palette = p.snapshot.palette;
            sample.acquisition_calibration = p.snapshot.acquisition_calibration;
            sample.declared_spectral_channels = p.snapshot.declared_spectral_channels;
            sample.auto_compensation = p.snapshot.auto;
            sample.reference_spectra = p.snapshot.reference;
            sample.spectral_control = p.snapshot.spectral;
            sample.native_residual_snapshot = p.snapshot.native_residual_snapshot;
            sample.compensation_source_id = p.snapshot.source_id;
            sample.ordinary_source = p.snapshot.ordinary_source;
            sample.ordinary_control = p.snapshot.ordinary_control;
            sample.compensation_control = p.snapshot.control;
            sample.compensation_group = p.snapshot.group;
            if !p.preserve_cache {
                sample.unmixed_cache = p.cache;
            }
            if !p.preserve_working {
                sample.working = p.working;
            }
            sample.gained = p.gained;
            sample.warnings = p.warnings;
            sample.settings = p.settings;
            sample.plots = p.plots;
            sample.gates = p.gates;
            sample.sync_active_plot_aliases();
        }
        self.ordinary_specimens = ordinary_specimens.to_vec();
        self.spectral_specimens = specimens.to_vec();
        self.spectral_library = library.to_vec();
        self.experiment_hierarchy = hierarchy.cloned();
        if record {
            self.compensation_future.clear();
            if undoable {
                if self.compensation_history.len() >= 50 {
                    self.compensation_history.remove(0);
                }
                self.compensation_history.push(CompensationTransaction {
                    organization: None,
                    control_edits: vec![],
                    axis_edits,
                    before_hierarchy,
                    after_hierarchy: hierarchy.cloned(),
                    before_library,
                    after_library: library.to_vec(),
                    before_ordinary_specimens,
                    after_ordinary_specimens: ordinary_specimens.to_vec(),
                    before_specimens,
                    after_specimens: specimens.to_vec(),
                    before,
                    after: changes
                        .iter()
                        .map(|c| {
                            CompensationSnapshot::from_sample(
                                &self.samples[self.sample_index(&c.sample_id).unwrap()],
                            )
                        })
                        .collect(),
                });
            } else {
                self.compensation_history.clear();
            }
        }
        Ok(())
    }
    fn stage_compensation_model(
        &self,
        mut model: Option<CompensationState>,
    ) -> Result<CompensationSnapshot, String> {
        let sample = self.active()?;
        if let Some(candidate) = &model {
            // Check the submitted domain before an equivalent linked operator
            // can canonicalize it to a smaller authority channel selection.
            candidate.validate(sample.base_data().channels.len())?;
            sample.base_data().validate()?;
            sample.base_data().require_channels(&candidate.channels)?;
        }
        let mut changed = CompensationSnapshot::from_sample(sample);
        if changed.model != model {
            // Editing an existing ordinary link uses the mapped compensation
            // operator, not serialized matrix equality. Reuse the authority
            // lookup used by paste, with this recipient as both endpoints;
            // an independent sample must never acquire a link implicitly.
            let retained = if changed.source_id.is_some() {
                if let Some(candidate) = model.as_ref().filter(|m| m.method == "compensation") {
                    candidate.validate(sample.original.channels.len())?;
                    self.copied_ordinary_link(sample, sample, candidate)?
                } else {
                    None
                }
            } else {
                None
            };
            if let Some((source_id, canonical)) = retained {
                // Linked recipients hold the authority's exact representation,
                // including metadata, so persistence and later source updates
                // keep the same graph invariant as explicit linking.
                changed.source_id = Some(source_id);
                model = Some(canonical);
            } else {
                changed.source_id = None;
            }
        }
        self.stage_spectral_model_edit(&mut changed, sample, model)?;
        changed.legacy = false;
        let valid_control = changed
            .model
            .as_ref()
            .is_some_and(|m| m.method == "compensation");
        if !valid_control {
            changed.control = false;
        }
        crate::auto_compensation_live::mark_manual_change(&mut changed, sample.base_data())?;
        crate::reference_spectra_session::sync_reference_solver(&mut changed, sample)?;
        Ok(changed)
    }

    /// Called only for one independent ordinary sample in a temporary session.
    /// All validation and solve steps match a commit, but the accepted sample
    /// and its histories must survive even a failed draft render.
    pub(crate) fn preview_ordinary_model(
        &mut self,
        model: CompensationState,
        preview: crate::plots::QuickPreview,
    ) -> Result<Value, String> {
        let changed = self.stage_compensation_model(Some(model))?;
        let changes = self.reconcile_auto_candidates(vec![changed], &[], false)?;
        if changes.is_empty() {
            return self.render_quick_preview(preview);
        }
        let mut view = Value::Null;
        self.apply_compensation_transaction_inner(
            &changes,
            true,
            &[],
            &[],
            None,
            &[],
            None,
            false,
            Some(OrdinaryView::Preview(&mut view, preview)),
        )?;
        Ok(view)
    }

    pub fn commit_compensation_model(
        &mut self,
        model: Option<CompensationState>,
    ) -> Result<(), String> {
        let changed = self.stage_compensation_model(model)?;
        if self.commit_native_residual_edit(&changed)? {
            return Ok(());
        }
        let changes = self.reconcile_auto_candidates(vec![changed], &[], false)?;
        self.apply_compensation_snapshots(&changes, true)
    }
    pub fn navigate_compensation_transaction(&mut self, undo: bool) -> Result<(), String> {
        let tx = if undo {
            self.compensation_history.last()
        } else {
            self.compensation_future.last()
        }
        .ok_or("没有可撤销或重做的补偿事务")?;
        for expected in if undo { &tx.after } else { &tx.before } {
            if self.has_matrix_edit(&expected.sample_id)
                && self.samples[self.sample_index(&expected.sample_id)?].compensation_state
                    != expected.model
            {
                return Err("Restore the corresponding analysis replacement before changing compensation history".into());
            }
        }
        // Pure annotation edits are independent of event data and models. Never
        // clone the whole event roster or refit an auto matrix just to undo a label.
        if tx.organization.is_some() && tx.before.is_empty() && tx.after.is_empty()
            && tx.before_hierarchy == tx.after_hierarchy && tx.control_edits.is_empty()
            && tx.axis_edits.is_empty()
        {
            let tx = if undo { self.compensation_history.pop() } else { self.compensation_future.pop() }.unwrap();
            self.apply_annotations(tx.organization.as_deref().unwrap(), undo);
            if undo { self.compensation_future.push(tx) } else { self.compensation_history.push(tx) };
            return Ok(());
        }
        if tx.control_edits.is_empty() {
            return self.navigate_compensation_transaction_inner(undo);
        }
        let mut draft = self.clone();
        for edit in &tx.control_edits {
            let sample = draft
                .samples
                .iter_mut()
                .find(|s| s.id == edit.sample_id)
                .ok_or("Control sample no longer exists")?;
            edit.replay(sample, undo)?;
        }
        draft.navigate_compensation_transaction_inner(undo)?;
        draft.view()?;
        *self = draft;
        Ok(())
    }
    fn navigate_compensation_transaction_inner(&mut self, undo: bool) -> Result<(), String> {
        let tx = if undo {
            self.compensation_history.last()
        } else {
            self.compensation_future.last()
        }
        .ok_or("没有可撤销或重做的补偿事务")?
        .clone();
        let mut initial = if undo {
            tx.before.clone()
        } else {
            tx.after.clone()
        };
        // A manual history snapshot is an accepted state, including an accepted
        // empty result. Recompute diagnostics without turning redo of that empty
        // result into a new pending edit solely because history forced a pass.
        for snapshot in &mut initial {
            if let Some(plan) = snapshot.reference.as_mut().filter(|p| !p.input.auto_update) {
                plan.rebuild_only = true;
            }
        }
        let targets: Vec<_> = initial
            .iter()
            .filter(|s| s.auto.is_some() || s.reference.is_some() || s.ordinary_control.is_some())
            .map(|s| s.sample_id.clone())
            .collect();
        let groups = if undo {
            &tx.before_specimens
        } else {
            &tx.after_specimens
        };
        let mut history_context = self.clone();
        history_context.ordinary_specimens = if undo {
            tx.before_ordinary_specimens.clone()
        } else {
            tx.after_ordinary_specimens.clone()
        };
        history_context.ordinary_replaying = true;
        let changes = history_context.reconcile_auto_candidates_for_specimens(
            initial,
            &targets,
            false,
            groups,
            &[],
        )?;
        let hierarchy = if undo {
            tx.before_hierarchy.as_ref()
        } else {
            tx.after_hierarchy.as_ref()
        };
        let changes = self.hierarchy_history_states(&changes, hierarchy);
        self.apply_compensation_transaction(
            &changes,
            false,
            groups,
            if undo {
                &tx.before_library
            } else {
                &tx.after_library
            },
            hierarchy,
            if undo {
                &tx.before_ordinary_specimens
            } else {
                &tx.after_ordinary_specimens
            },
            Some((&tx, undo)),
        )?;
        if let Some(edits) = &tx.organization {
            self.apply_annotations(edits, undo);
        }
        if undo {
            self.compensation_history.pop();
            self.compensation_future.push(tx)
        } else {
            self.compensation_future.pop();
            self.compensation_history.push(tx)
        }
        Ok(())
    }
    pub fn dispatch_compensation_sharing(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<(), String> {
        if self.experiment_hierarchy.is_some() {
            if command == "set_compensation_group" {
                return Err("Use experiment organization to move samples between specimens".into());
            }
            if command == "set_compensation_control" {
                return self.register_hierarchy_control(payload);
            }
        }
        #[derive(Deserialize)]
        struct Control {
            source_id: String,
            group: Option<String>,
        }
        #[derive(Deserialize)]
        struct Targets {
            target_ids: Vec<String>,
        }
        #[derive(Deserialize)]
        struct Group {
            sample_ids: Vec<String>,
            group: String,
        }
        #[derive(Deserialize)]
        struct Share {
            source_id: String,
            target_ids: Vec<String>,
            mode: String,
            #[serde(default = "default_scope")]
            scope: String,
            #[serde(default)]
            target_calibrations:
                std::collections::BTreeMap<String, crate::spectral_library::Calibration>,
        }
        fn default_scope() -> String {
            "all".into()
        }
        let mut specimens = self.spectral_specimens.clone();
        let changes = match command {
            "set_compensation_control" => {
                let request: Control =
                    serde_json::from_value(payload).map_err(|e| e.to_string())?;
                let mut source = self.snapshot(&request.source_id)?;
                if source.control && request.group.as_ref().is_none_or(|g| g == &source.group) {
                    return Ok(());
                }
                if let Some(group) = request.group {
                    source.group = group;
                }
                if source
                    .model
                    .as_ref()
                    .is_none_or(|m| m.method != "compensation")
                {
                    return Err("请先为对照应用传统补偿矩阵".into());
                }
                source.control = true;
                source.source_id = None;
                let mut changes = vec![source.clone()];
                // Replacing the authority detaches previous recipients, retaining their last accepted data.
                for sample in &self.samples {
                    if sample.id == source.sample_id {
                        continue;
                    }
                    let mut c = CompensationSnapshot::from_sample(sample);
                    if (c.control && c.group == source.group)
                        || c.source_id.as_ref().is_some_and(|id| {
                            self.samples.iter().any(|s| {
                                &s.id == id
                                    && s.compensation_control
                                    && s.compensation_group == source.group
                            })
                        })
                        || c.source_id.as_deref() == Some(&source.sample_id)
                    {
                        c.control = false;
                        c.source_id = None;
                        changes.push(c);
                    }
                }
                changes
            }
            "set_compensation_group" => {
                let r: Group = serde_json::from_value(payload).map_err(|e| e.to_string())?;
                if r.sample_ids.is_empty()
                    || r.sample_ids.iter().collect::<HashSet<_>>().len() != r.sample_ids.len()
                {
                    return Err("请选择不重复的样本".into());
                }
                for id in &r.sample_ids {
                    self.sample_index(id)?;
                }
                let moving: HashSet<_> = r
                    .sample_ids
                    .iter()
                    .filter(|id| {
                        self.samples[self.sample_index(id).unwrap()].compensation_group != r.group
                    })
                    .collect();
                if moving.is_empty() {
                    return Ok(());
                }
                let mut changes = Vec::new();
                for sample in &self.samples {
                    if moving.contains(&sample.id)
                        || sample
                            .compensation_source_id
                            .as_ref()
                            .is_some_and(|id| moving.contains(id))
                    {
                        let mut c = CompensationSnapshot::from_sample(sample);
                        c.source_id = None;
                        if moving.contains(&sample.id) {
                            c.group = r.group.clone();
                            c.control = false;
                        }
                        changes.push(c);
                    }
                }
                for id in r.sample_ids {
                    self.sample_index(&id)?;
                }
                changes
            }
            "unlink_compensation" => {
                let r: Targets = serde_json::from_value(payload).map_err(|e| e.to_string())?;
                if r.target_ids.is_empty() {
                    return Err("请选择需要取消链接的样本".into());
                }
                r.target_ids
                    .iter()
                    .map(|id| {
                        let mut c = self.snapshot(id)?;
                        c.source_id = None;
                        c.ordinary_source = None;
                        Ok(c)
                    })
                    .collect::<Result<Vec<_>, String>>()?
            }
            "share_compensation" => {
                let r: Share = serde_json::from_value(payload).map_err(|e| e.to_string())?;
                sharing::validate_target_ids(&r.source_id, &r.target_ids)?;
                if !r.target_calibrations.is_empty()
                    && (r.mode != "copy"
                        || r.scope == "residual"
                        || r.target_calibrations
                            .keys()
                            .any(|id| !r.target_ids.contains(id)))
                {
                    return Err("Target acquisition records require full or reference spectral copy to selected targets".into());
                }
                if !["copy", "link"].contains(&r.mode.as_str()) {
                    return Err("共享方式须为copy或link".into());
                }
                let source = &self.samples[self.sample_index(&r.source_id)?];
                if r.mode == "copy" {
                    if let Some(error) = self.compensation_copy_error(source) {
                        return Err(error.into());
                    }
                }
                let model = source
                    .compensation_state
                    .as_ref()
                    .ok_or("来源样本没有可共享的补偿模型")?;
                if model.method == "compensation" && !r.target_calibrations.is_empty() {
                    return Err("Target acquisition records require full or reference spectral copy to selected targets".into());
                }
                let mut changes = Vec::new();
                for target_id in &r.target_ids {
                    let target = &self.samples[self.sample_index(target_id)?];
                    let mut c = CompensationSnapshot::from_sample(target);
                    if r.mode == "link" {
                        if r.scope != "all" {
                            return Err("持续链接仅支持完整传统补偿".into());
                        }
                        sharing::validate_link(
                            sharing::SharingIdentity {
                                id: &source.id,
                                group: &source.compensation_group,
                                is_control: source.compensation_control,
                            },
                            sharing::SharingIdentity {
                                id: &target.id,
                                group: &target.compensation_group,
                                is_control: target.compensation_control,
                            },
                            Some(model),
                        )?;
                        c.model = Some(sharing::remap_compensation(
                            model,
                            source.base_data(),
                            target.base_data(),
                        )?);
                        c.source_id = Some(source.id.clone());
                    } else {
                        if let Some(error) = self.compensation_paste_error(target) {
                            return Err(error.into());
                        }
                        c.model = Some(sharing::copy_compensation(
                            model,
                            source.base_data(),
                            target.compensation_state.as_ref(),
                            target.base_data(),
                            &r.scope,
                        )?);
                        if let Some((authority_id, model)) =
                            self.copied_ordinary_link(source, target, c.model.as_ref().unwrap())?
                        {
                            c.source_id = Some(authority_id);
                            c.model = Some(model);
                        } else {
                            c.source_id = None;
                        }
                        // A pasted spectral snapshot is independent of the
                        // previous shared assembly. Stage membership removal
                        // in the same transaction as the replacement model.
                        self.detach_spectral_copy_recipient(&mut c, &mut specimens)?;
                        c.palette = if r.scope == "residual" {
                            self.sample_copy_palette(target)?
                        } else if model.method != "compensation" {
                            self.sample_copy_palette(source)?
                                .map(|mut palette| {
                                    palette.revision = target
                                        .compensation_palette
                                        .as_ref()
                                        .map_or(0, |p| p.revision)
                                        .checked_add(1)
                                        .ok_or("Copied selection revision exhausted")?;
                                    palette.origin = crate::copy_palette::PaletteOrigin {
                                        kind: crate::copy_palette::PaletteOriginKind::Sample,
                                        id: source.id.clone(),
                                        name: source.original.name.clone(),
                                    };
                                    palette.set_available(c.model.as_ref().unwrap());
                                    if r.scope == "reference" {
                                        if let Some(frozen) = &mut palette.frozen {
                                            frozen.inherit_residual(
                                                target
                                                    .compensation_palette
                                                    .as_ref()
                                                    .and_then(|p| p.frozen.as_ref()),
                                                target.compensation_state.as_ref(),
                                            )?;
                                            // Newly re-enabled axes must use the
                                            // recipient's latent coefficients,
                                            // not the active-only copy default.
                                            frozen.write_residual(c.model.as_mut().unwrap())?;
                                        }
                                    }
                                    Ok::<_, String>(palette)
                                })
                                .transpose()?
                        } else {
                            None
                        };
                        if r.scope == "residual" && !target.is_only_unmixed() {
                            let source_palette = self.sample_copy_palette(source)?;
                            let source_frozen =
                                source_palette.as_ref().and_then(|p| p.frozen.as_ref());
                            if let Some(target_frozen) =
                                c.palette.as_mut().and_then(|p| p.frozen.as_mut())
                            {
                                // Stored dye sources have no appended output descriptors.
                                // The name-mapped recipient model carries their residual
                                // values in the recipient's established source domain.
                                let residual_source = if model.method == "unmixed" {
                                    c.model.as_ref().unwrap()
                                } else {
                                    model
                                };
                                target_frozen
                                    .inherit_residual(source_frozen, Some(residual_source))?;
                                target_frozen.write_residual(c.model.as_mut().unwrap())?;
                            } else if let Some(source_frozen) = source_frozen {
                                source_frozen.write_remapped_residual(c.model.as_mut().unwrap())?;
                            }
                        }
                        if r.scope != "residual" && model.method != "compensation" {
                            if self
                                .specimen_member(&self.spectral_specimens, &source.id)
                                .is_some_and(|(g, _)| g.config.native_projection.is_some())
                                && c.palette
                                    .as_ref()
                                    .and_then(|p| p.frozen.as_ref())
                                    .and_then(|f| f.native_calibration.as_ref())
                                    .is_none()
                            {
                                return Err("Native copied references lack accepted signed calibration authority".into());
                            }
                            self.calibrate_copied_snapshot(
                                target,
                                &mut c,
                                r.target_calibrations.get(target_id),
                            )?;
                        }
                        self.stage_native_sample_copy(source, target, &mut c, &r.scope)?;
                        Self::protect_copied_model(&mut c, &r.scope);
                    }
                    c.legacy = false;
                    changes.push(c);
                }
                changes
            }
            _ => return Err("未知共享补偿命令".into()),
        };
        let mut changes = changes;
        for c in &mut changes {
            let sample = &self.samples[self.sample_index(&c.sample_id)?];
            if c.spectral.is_some() {
                let model = c.model.clone();
                self.stage_spectral_model_edit(c, sample, model)?;
            }
            crate::reference_spectra_session::sync_reference_solver(c, sample)?;
        }
        let changes =
            self.reconcile_auto_candidates_for_specimens(changes, &[], false, &specimens, &[])?;
        self.apply_compensation_snapshots_with_specimens(&changes, true, &specimens)
    }
}
