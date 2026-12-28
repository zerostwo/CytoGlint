//! Preparation for a cross-control emission transaction. This module resolves
//! generated specimen controls and prepares gates, recipes and dependent fits.
//! It never commits a session or records history. Application integration must
//! commit/replay the entire prepared domain operation, not individual snapshots.
use crate::{
    auto_compensation_session::channel,
    compensation_session::CompensationSnapshot,
    control_gates::{self, ControlGateGroup, ControlGatePurpose},
    edit_history::EditSnapshot,
    gates::Shape,
    numerics::Transform,
    plots::{self, PlotState},
    reference_spectra_session::{ReferenceInput, ReferenceNormalization},
    session::{Gate, Sample, Session},
    spectral_specimen::SourceRole,
    spectrum_plot::{is_detector, SpectrumFamily},
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, Serialize)]
pub struct EmissionGateRange {
    pub gate_id: String,
    pub raw_range: [f64; 2],
}

/// Metadata only: no original, working or cached event arrays are cloned.
#[derive(Clone, Debug, Serialize)]
pub struct PreparedControlEmission {
    pub sample_id: String,
    pub group_id: String,
    pub old_detector: String,
    pub new_detector: String,
    pub ranges: Vec<EmissionGateRange>,
    pub plots: Vec<PlotState>,
    pub gates: Vec<Gate>,
    pub groups: Vec<ControlGateGroup>,
}

/// An explicit group identity supplied by the setup-scope resolver. These are
/// not inferred from user-visible dye labels, nor accepted as a UI command yet.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ControlEmissionRequest {
    pub sample_id: String,
    pub group_id: String,
    pub detector: String,
    pub histogram_transform: Transform,
    pub range_policy: EmissionRangePolicy,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EmissionRangePolicy {
    Preserve,
    AutoFitStain,
    RestoreOrAutoFitStain,
}

#[derive(Clone, Debug)]
pub struct PreparedEmissionBatch {
    /// All entries for a given sample carry its final composed metadata, so two
    /// groups in one sample cannot accidentally overwrite each other's edits.
    pub controls: Vec<PreparedControlEmission>,
    /// Prospective fits, shared recipient models, and explicit pending/invalid
    /// states. These contain no materialized event output arrays.
    pub compensation: Vec<CompensationSnapshot>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct EmissionControlOwner {
    pub sample_id: String,
    pub group_id: String,
    pub detector: String,
}

fn dye_identity(name: &str, paired: bool) -> Result<&str, String> {
    if paired {
        name.strip_suffix("-H")
            .or_else(|| name.strip_suffix("-A"))
            .ok_or_else(|| "Paired emission source requires an explicit H/A suffix".into())
    } else {
        Ok(name)
    }
}

impl Session {
    /// Specimen-aware staging entry: the initiating control keeps its thresholds;
    /// other same-dye controls restore a matching recorded single-channel range
    /// or auto-fit stain gates when their channel changes. Multi-filter records
    /// remain outside the generated spectral-control representation.
    pub fn prepare_specimen_emission(
        &mut self,
        sample_id: &str,
        group_id: &str,
        detector: &str,
        histogram_transform: &Transform,
    ) -> Result<PreparedEmissionBatch, String> {
        self.prepare_specimen_emission_replay(
            sample_id,
            group_id,
            detector,
            histogram_transform,
            None,
        )
    }

    pub(crate) fn prepare_specimen_emission_replay(
        &mut self,
        sample_id: &str,
        group_id: &str,
        detector: &str,
        histogram_transform: &Transform,
        restore: Option<&crate::control_emission_session::EmissionReplayState>,
    ) -> Result<PreparedEmissionBatch, String> {
        let owners = self.resolve_specimen_emission_owners(sample_id, group_id)?;
        let base = detector
            .strip_suffix("-H")
            .or_else(|| detector.strip_suffix("-A"))
            .ok_or("Emission detector requires an explicit H/A suffix")?;
        let mut requests = Vec::new();
        for owner in owners {
            let initiating = owner.sample_id == sample_id && owner.group_id == group_id;
            let target = if initiating {
                detector.to_string()
            } else {
                let suffix = if owner.detector.ends_with("-H") {
                    "-H"
                } else {
                    "-A"
                };
                format!("{base}{suffix}")
            };
            let transform = if initiating {
                histogram_transform.clone()
            } else {
                let sample = self
                    .samples
                    .iter()
                    .find(|s| s.id == owner.sample_id)
                    .ok_or("Emission control sample does not exist")?;
                self.propagated_emission_transform(sample, &owner.group_id, &target)?
            };
            requests.push(ControlEmissionRequest {
                sample_id: owner.sample_id,
                group_id: owner.group_id,
                detector: target,
                histogram_transform: transform,
                range_policy: if initiating {
                    EmissionRangePolicy::Preserve
                } else {
                    EmissionRangePolicy::RestoreOrAutoFitStain
                },
            });
        }
        self.prepare_emission_batch_with_restore(
            &requests,
            restore.map(|s| (sample_id, group_id, s)),
        )
    }

    /// Resolve metadata owners within one explicit specimen setup. All controls
    /// for the dye participate, including unselected donors. Numerical consumers
    /// are resolved separately by ordinary specimen source/override aggregation.
    pub fn resolve_specimen_emission_owners(
        &self,
        sample_id: &str,
        group_id: &str,
    ) -> Result<Vec<EmissionControlOwner>, String> {
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == sample_id)
            .ok_or("Emission control sample does not exist")?;
        let group = sample
            .control_gate_groups
            .iter()
            .find(|g| g.id == group_id)
            .filter(|g| g.input.purpose == ControlGatePurpose::SpectralStain)
            .ok_or("Emission requires a stained spectral control group")?;
        let scopes: Vec<_> = self
            .spectral_specimens
            .iter()
            .filter(|s| s.config.members.iter().any(|m| m.sample_id == sample_id))
            .collect();
        if scopes.len() != 1 {
            return Err("Emission control must belong to exactly one spectral specimen".into());
        }
        let config = &scopes[0].config;
        let member = config
            .members
            .iter()
            .find(|m| m.sample_id == sample_id)
            .unwrap();
        let input = &sample
            .reference_spectra
            .as_ref()
            .ok_or("Emission control has no reference recipe identifying its dye")?
            .input;
        let mut dyes = HashSet::new();
        for control in &input.controls {
            if control.sample_id == sample_id
                && Some(&control.positive_gate_id) == group.positive_gate_id.as_ref()
                && member.own_sources.contains(&control.source.name)
                && config.sources.iter().any(|source| {
                    source.role == SourceRole::Dye && source.source_name == control.source.name
                })
            {
                dyes.insert(dye_identity(&control.source.name, config.paired)?);
            }
        }
        if dyes.len() != 1 {
            return Err("Emission group must identify one owned dye in its specimen setup".into());
        }
        let dye = *dyes.iter().next().unwrap();
        let mut owners = Vec::new();
        for member in &config.members {
            for source in config.sources.iter().filter(|source| {
                source.role == SourceRole::Dye && member.own_sources.contains(&source.source_name)
            }) {
                if dye_identity(&source.source_name, config.paired)? != dye {
                    continue;
                }
                let owner = self
                    .samples
                    .iter()
                    .find(|s| s.id == member.sample_id)
                    .ok_or("Emission specimen control sample does not exist")?;
                let recipe = &owner
                    .reference_spectra
                    .as_ref()
                    .ok_or("A same-dye control has no regenerable reference recipe")?
                    .input;
                let controls: Vec<_> = recipe
                    .controls
                    .iter()
                    .filter(|c| c.source.name == source.source_name)
                    .collect();
                if controls.len() != 1 || controls[0].sample_id != owner.id {
                    return Err(
                        "Same-dye emission requires one local raw control per owned source".into(),
                    );
                }
                let control = controls[0];
                let groups: Vec<_> = owner
                    .control_gate_groups
                    .iter()
                    .filter(|g| {
                        g.input.purpose == ControlGatePurpose::SpectralStain
                            && g.positive_gate_id.as_deref() == Some(&control.positive_gate_id)
                    })
                    .collect();
                if groups.len() != 1 {
                    return Err("A same-dye control lacks a unique generated emission group".into());
                }
                let group = groups[0];
                // One gate cannot be retargeted for two unrelated dye slots.
                for other in recipe.controls.iter().filter(|c| {
                    c.sample_id == owner.id && c.positive_gate_id == control.positive_gate_id
                }) {
                    if dye_identity(&other.source.name, config.paired)? != dye {
                        return Err("An emission population is shared by different dyes".into());
                    }
                }
                let result = EmissionControlOwner {
                    sample_id: owner.id.clone(),
                    group_id: group.id.clone(),
                    detector: group.source_parameter.clone(),
                };
                if !owners.contains(&result) {
                    owners.push(result);
                }
            }
        }
        if !owners
            .iter()
            .any(|o| o.sample_id == sample_id && o.group_id == group_id)
        {
            return Err("Initiating emission group is not an owned specimen control".into());
        }
        Ok(owners)
    }

    /// Calculate a complete explicit batch without committing models or history.
    /// Only metadata is temporarily staged under exclusive access; all Result
    /// paths restore it. Event buffers and compensation state are never replaced.
    /// The caller still owns same-dye scope resolution, atomic commit and replay.
    pub fn prepare_emission_batch(
        &mut self,
        requests: &[ControlEmissionRequest],
    ) -> Result<PreparedEmissionBatch, String> {
        self.prepare_emission_batch_with_restore(requests, None)
    }

    fn prepare_emission_batch_with_restore(
        &mut self,
        requests: &[ControlEmissionRequest],
        restore: Option<(
            &str,
            &str,
            &crate::control_emission_session::EmissionReplayState,
        )>,
    ) -> Result<PreparedEmissionBatch, String> {
        if requests.is_empty() {
            return Err("Emission batch requires at least one control group".into());
        }
        let mut seen = HashSet::new();
        let mut before = Vec::new();
        // Resolve all owners first. A malformed later request cannot leave an
        // earlier owner staged, even when several groups belong to one sample.
        for request in requests {
            if !seen.insert((&request.sample_id, &request.group_id)) {
                return Err("Emission batch contains duplicate control groups".into());
            }
            let index = self
                .samples
                .iter()
                .position(|s| s.id == request.sample_id)
                .ok_or("Emission control sample does not exist")?;
            if !before.iter().any(|(i, _)| *i == index) {
                before.push((index, EditSnapshot::capture(&self.samples[index])));
            }
        }
        let result = (|| {
            let mut controls = Vec::new();
            for request in requests {
                let saved = if request.range_policy == EmissionRangePolicy::RestoreOrAutoFitStain {
                    self.matching_stain_record(
                        &request.sample_id,
                        &request.group_id,
                        &request.detector,
                    )
                } else {
                    None
                };
                let sample = self
                    .samples
                    .iter_mut()
                    .find(|s| s.id == request.sample_id)
                    .unwrap();
                let mut change = prepare_control_emission(
                    sample,
                    &request.group_id,
                    &request.detector,
                    &request.histogram_transform,
                )?;
                if let Some((sample_id, group_id, state)) = restore {
                    if sample_id == request.sample_id && group_id == request.group_id {
                        state.restore_ranges(&mut change)?;
                    }
                }
                let restored = saved.filter(|_| change.old_detector != change.new_detector);
                if let Some(saved) = &restored {
                    saved.restore(&mut change)?;
                    // Records contain geometry, not historical AutoSnap flags.
                    let old = sample
                        .control_gate_groups
                        .iter()
                        .find(|g| g.id == request.group_id)
                        .unwrap();
                    let new = change
                        .groups
                        .iter_mut()
                        .find(|g| g.id == request.group_id)
                        .unwrap();
                    new.manual_gate_ids = old.manual_gate_ids.clone();
                    new.auto_snap_gate_ids = old.auto_snap_gate_ids.clone();
                }
                sample.plots = change.plots.clone();
                sample.gates = change.gates.clone();
                sample.control_gate_groups = change.groups.clone();
                sample.sync_active_plot_aliases();
                if request.range_policy != EmissionRangePolicy::Preserve
                    && restored.is_none()
                    && change.old_detector != change.new_detector
                {
                    self.stage_emission_stain(&mut change)?;
                }
                controls.push(change);
            }
            let mut initial = Vec::new();
            for sample in &self.samples {
                let mut snapshot = CompensationSnapshot::from_sample(sample);
                if let Some(plan) = &mut snapshot.reference {
                    let input = prepare_reference_inputs(&plan.input, &controls)?;
                    if input != plan.input {
                        plan.input = input;
                        initial.push(snapshot);
                    }
                }
            }
            let mut targets = Vec::new();
            for (_, previous) in &before {
                for target in self
                    .auto_targets_after_metadata(previous)?
                    .into_iter()
                    .flatten()
                {
                    if !targets.contains(&target) {
                        targets.push(target);
                    }
                }
            }
            // This invokes the existing whole-workspace dependency pass, then
            // specimen aggregation with current source/library authority. It
            // preserves manual accepted models and named residual coefficients.
            let compensation = if controls.iter().all(|c| c.old_detector == c.new_detector) {
                vec![]
            } else {
                self.reconcile_auto_candidates(initial, &targets, false)?
            };
            for change in &mut controls {
                let sample = self
                    .samples
                    .iter()
                    .find(|s| s.id == change.sample_id)
                    .unwrap();
                change.plots = sample.plots.clone();
                change.gates = sample.gates.clone();
                change.groups = sample.control_gate_groups.clone();
            }
            Ok(PreparedEmissionBatch {
                controls,
                compensation,
            })
        })();
        for (index, snapshot) in before {
            snapshot.restore_metadata(&mut self.samples[index]);
        }
        result
    }

    fn stage_emission_stain(&mut self, change: &mut PreparedControlEmission) -> Result<(), String> {
        let index = self
            .samples
            .iter()
            .position(|s| s.id == change.sample_id)
            .unwrap();
        let group = self.samples[index]
            .control_gate_groups
            .iter()
            .find(|g| g.id == change.group_id)
            .unwrap();
        let mut input = group.input.clone();
        input.regenerate_group_id = Some(group.id.clone());
        let proposal = self.propose_emission_stain(input)?;
        let sample = &mut self.samples[index];
        let group = sample
            .control_gate_groups
            .iter_mut()
            .find(|g| g.id == change.group_id)
            .unwrap();
        let histogram_id = &group.plot_ids[group.stain_plot_index()];
        sample
            .plots
            .iter_mut()
            .find(|p| &p.id == histogram_id)
            .unwrap()
            .settings
            .x_transform = proposal.transform.clone();
        plots::synchronize_dynamic(&mut sample.gates, &sample.plots)?;
        for (range, proposed) in change
            .ranges
            .iter_mut()
            .zip([proposal.stain.negative, proposal.stain.positive])
        {
            let raw = proposed.ok_or("Emission stain fit did not retain a valid gate interval")?;
            let gate = sample
                .gates
                .iter_mut()
                .find(|g| g.id == range.gate_id)
                .and_then(Gate::geometry_mut)
                .unwrap();
            gate.x_transform = proposal.transform.clone();
            gate.shape = Shape::Range {
                min: proposal.transform.forward(raw[0])?,
                max: proposal.transform.forward(raw[1])?,
            };
            gate.shape.validate()?;
            range.raw_range = raw;
            group.manual_gate_ids.retain(|id| id != &range.gate_id);
            if !group.auto_snap_gate_ids.contains(&range.gate_id) {
                group.auto_snap_gate_ids.push(range.gate_id.clone());
            }
        }
        group.raw_geometry.negative = proposal.stain.negative;
        group.raw_geometry.positive = proposal.stain.positive;
        group.report = serde_json::to_value(&proposal).map_err(|e| e.to_string())?;
        sample.sync_active_plot_aliases();
        plots::validate_metadata(
            sample.data(),
            &sample.gates,
            &sample.plots,
            sample.active_plot_id.as_deref(),
        )?;
        control_gates::validate_groups(sample)?;
        Ok(())
    }
}

/// Prepare a generated stained control's local geometry. The transaction planner
/// supplies the new histogram transform after resolving source axis/default rules.
/// Positive/negative endpoints retain their raw signal units. Other dynamic gates
/// follow the existing application's plot-coordinate retargeting policy.
pub fn prepare_control_emission(
    sample: &Sample,
    group_id: &str,
    detector: &str,
    histogram_transform: &Transform,
) -> Result<PreparedControlEmission, String> {
    control_gates::validate_groups(sample)?;
    histogram_transform.validate()?;
    let group = sample
        .control_gate_groups
        .iter()
        .find(|g| g.id == group_id)
        .ok_or("Control gate group does not exist")?;
    if group.input.purpose != ControlGatePurpose::SpectralStain {
        return Err("Emission reassignment requires a stained spectral control group".into());
    }
    let old = channel(sample, &group.source_parameter)?;
    let new = channel(sample, detector)?;
    let family = if group.source_parameter.ends_with("-H") {
        SpectrumFamily::Height
    } else {
        SpectrumFamily::Area
    };
    if !is_detector(detector, family) {
        return Err("Emission detector must remain in the control's raw H/A family".into());
    }
    if sample.legacy_working
        || sample.compensation_state.as_ref().is_some_and(|m| {
            let outputs = m.output_indices(sample.original.channels.len());
            outputs.contains(&old) || outputs.contains(&new)
        })
    {
        return Err("Control emission requires unprocessed raw detector gates".into());
    }
    let histogram_id = group
        .plot_ids
        .get(group.stain_plot_index())
        .ok_or("Control stain histogram is missing")?;
    let histogram = sample
        .plots
        .iter()
        .find(|p| &p.id == histogram_id && p.kind == "histogram")
        .ok_or("Control stain histogram is missing")?;
    if histogram.settings.x != old {
        return Err("Control histogram and emission provenance disagree".into());
    }
    let mut ranges = Vec::new();
    for id in [&group.negative_gate_id, &group.positive_gate_id] {
        let id = id.as_ref().ok_or("Control range gate is missing")?;
        let gate = sample
            .gates
            .iter()
            .find(|g| &g.id == id)
            .and_then(Gate::geometry)
            .ok_or("Control range gate is missing")?;
        if gate.x != old || gate.owner_plot_id.as_ref() != Some(histogram_id) {
            return Err("Control range gate and emission histogram disagree".into());
        }
        let Shape::Range { min, max } = gate.shape else {
            return Err("Control emission requires range gates".into());
        };
        let raw_range = [
            crate::numerics::raw_gate_boundary(&gate.x_transform, min)?,
            crate::numerics::raw_gate_boundary(&gate.x_transform, max)?,
        ];
        Shape::Range {
            min: raw_range[0],
            max: raw_range[1],
        }
        .validate()?;
        ranges.push(EmissionGateRange {
            gate_id: id.clone(),
            raw_range,
        });
    }
    let mut prepared = PreparedControlEmission {
        sample_id: sample.id.clone(),
        group_id: group.id.clone(),
        old_detector: group.source_parameter.clone(),
        new_detector: detector.into(),
        ranges,
        plots: sample.plots.clone(),
        gates: sample.gates.clone(),
        groups: sample.control_gate_groups.clone(),
    };
    if old == new {
        return Ok(prepared);
    }

    // Raw inspection plots are independent diagnostic axes. Vendor control
    // inspections use dye identities; silently swapping our raw axes would
    // invent a different operation. Keep their original generation source.
    let updated = prepared
        .groups
        .iter_mut()
        .find(|g| g.id == group_id)
        .unwrap();
    updated.source_parameter = detector.into();
    updated.input.source_parameter = detector.into();
    if !group.input.inspection_parameters.is_empty() {
        updated.inspection_source_parameter = Some(
            group
                .inspection_source_parameter
                .as_ref()
                .unwrap_or(&group.source_parameter)
                .clone(),
        );
    }
    for range in &prepared.ranges {
        updated.auto_snap_gate_ids.retain(|id| id != &range.gate_id);
        if !updated.manual_gate_ids.contains(&range.gate_id) {
            updated.manual_gate_ids.push(range.gate_id.clone());
        }
    }
    // raw_geometry/report remain the last automatic proposal, not a fabricated
    // result of running the generator on the new detector.
    for p in &mut prepared.plots {
        if &p.id == histogram_id {
            if p.settings.x != new {
                p.axis_ranges.x = None;
                p.axis_minima.x = Default::default();
                p.axis_minima.y = Default::default();
            }
            crate::plot_logicle::remember_current(p);
            p.settings.x = new;
            p.settings.y = new;
            p.settings.x_transform = histogram_transform.clone();
            crate::plot_logicle::remember_current(p);
        }
        if let Some(markers) = p.spectrum.as_mut().and_then(|s| s.markers.as_mut()) {
            let linked: Vec<_> = [&markers.negative_gate_id, &markers.positive_gate_id]
                .into_iter()
                .flatten()
                .collect();
            if linked
                .iter()
                .any(|id| prepared.ranges.iter().any(|r| &r.gate_id == *id))
            {
                if linked
                    .iter()
                    .any(|id| !prepared.ranges.iter().any(|r| &r.gate_id == *id))
                {
                    return Err("A Spectrum view mixes moved and unmoved control markers".into());
                }
                markers.emission_detector = detector.into();
            }
        }
    }
    plots::synchronize_dynamic(&mut prepared.gates, &prepared.plots)?;
    for range in &prepared.ranges {
        let g = prepared
            .gates
            .iter_mut()
            .find(|g| g.id == range.gate_id)
            .and_then(Gate::geometry_mut)
            .unwrap();
        g.x = new;
        g.x_transform = histogram_transform.clone();
        g.shape = Shape::Range {
            min: histogram_transform.forward(range.raw_range[0])?,
            max: histogram_transform.forward(range.raw_range[1])?,
        };
        g.shape.validate()?;
    }
    plots::validate_metadata(
        sample.data(),
        &prepared.gates,
        &prepared.plots,
        sample.active_plot_id.as_deref(),
    )?;
    crate::spectrum_plot::validate_raw(sample, &prepared.plots)?;
    control_gates::validate_group_metadata(
        sample,
        &prepared.groups,
        &prepared.plots,
        &prepared.gates,
    )?;
    Ok(prepared)
}

/// Stage recipe metadata after the caller has resolved all affected controls.
/// Peak normalization remains peak-based. Fixed normalization follows the chosen
/// emission detector; a later refit recomputes both its divisor and background
/// add-back index. This function never relabels or rescales an accepted matrix.
pub fn prepare_reference_inputs(
    input: &ReferenceInput,
    changes: &[PreparedControlEmission],
) -> Result<ReferenceInput, String> {
    let mut seen = HashSet::new();
    for change in changes {
        for range in &change.ranges {
            if !seen.insert((&change.sample_id, &range.gate_id)) {
                return Err("Emission batch contains overlapping control gate changes".into());
            }
        }
    }
    let mut result = input.clone();
    for control in &mut result.controls {
        if let Some(change) = changes.iter().find(|c| {
            c.sample_id == control.sample_id
                && c.ranges
                    .iter()
                    .any(|r| r.gate_id == control.positive_gate_id)
        }) {
            if change.old_detector == change.new_detector {
                continue;
            }
            if !input.detectors.contains(&change.new_detector) {
                return Err(
                    "New emission detector is absent from the reference detector basis".into(),
                );
            }
            if control.quality_channel.is_some() {
                control.quality_channel = Some(change.new_detector.clone());
            }
            if let ReferenceNormalization::Detector { detector } = &mut control.normalization {
                let normalization_detector = if input.paired {
                    // H/A recipes share the same raw gate, but their reference
                    // divisors are in different detector bases. The quality
                    // gate above follows the actual displayed emission axis.
                    let base = change
                        .new_detector
                        .strip_suffix("-H")
                        .or_else(|| change.new_detector.strip_suffix("-A"))
                        .ok_or("Paired emission requires an explicit H/A detector")?;
                    let suffix = if control.source.name.ends_with("-H") {
                        "-H"
                    } else if control.source.name.ends_with("-A") {
                        "-A"
                    } else {
                        return Err("Paired emission requires an explicit H/A source".into());
                    };
                    format!("{base}{suffix}")
                } else {
                    change.new_detector.clone()
                };
                if !input.detectors.contains(&normalization_detector) {
                    return Err("Paired emission normalization detector is absent from the reference detector basis".into());
                }
                *detector = normalization_detector;
            }
        }
    }
    Ok(result)
}
