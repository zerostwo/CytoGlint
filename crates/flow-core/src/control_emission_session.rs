//! Atomic emission application and initiating-sample domain replay. Historical
//! entries contain geometry/intent, never old compensation models or event data.
use crate::{
    control_emission::{
        prepare_control_emission, EmissionGateRange, PreparedControlEmission, PreparedEmissionBatch,
    },
    edit_history::EditSnapshot,
    gates::Shape,
    numerics::Transform,
    session::{Gate, Sample, Session},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// User preference, not scientific project state. The selected transform is
/// still persisted in each affected plot/gate and captured in origin replay.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EmissionAxisPreferences {
    pub reuse_across_populations: bool,
}

impl Default for EmissionAxisPreferences {
    fn default() -> Self {
        Self {
            reuse_across_populations: true,
        }
    }
}

#[derive(Clone, Debug)]
pub struct EmissionReplayState {
    pub detector: String,
    pub histogram_transform: Transform,
    pub histogram_axis_ranges: crate::axis_ranges::AxisRanges,
    pub histogram_axis_minima: crate::axis_minima::AxisMinima,
    pub histogram_logicle_settings:
        std::collections::BTreeMap<usize, crate::plot_logicle::LogicleSetting>,
    pub ranges: Vec<EmissionGateRange>,
    pub auto_snap_gate_ids: Vec<String>,
}

impl EmissionReplayState {
    fn from_prepared(change: &PreparedControlEmission, detector: &str) -> Self {
        let group = change
            .groups
            .iter()
            .find(|g| g.id == change.group_id)
            .unwrap();
        let histogram = &group.plot_ids[group.stain_plot_index()];
        Self {
            detector: detector.into(),
            histogram_axis_minima: change
                .plots
                .iter()
                .find(|p| &p.id == histogram)
                .unwrap()
                .axis_minima
                .clone(),
            histogram_logicle_settings: change
                .plots
                .iter()
                .find(|p| &p.id == histogram)
                .unwrap()
                .logicle_settings
                .clone(),
            histogram_axis_ranges: change
                .plots
                .iter()
                .find(|p| &p.id == histogram)
                .unwrap()
                .axis_ranges
                .clone(),
            histogram_transform: change
                .plots
                .iter()
                .find(|p| &p.id == histogram)
                .unwrap()
                .settings
                .x_transform
                .clone(),
            ranges: change.ranges.clone(),
            auto_snap_gate_ids: group
                .auto_snap_gate_ids
                .iter()
                .filter(|id| change.ranges.iter().any(|r| &r.gate_id == *id))
                .cloned()
                .collect(),
        }
    }

    pub(crate) fn restore_ranges(
        &self,
        change: &mut PreparedControlEmission,
    ) -> Result<(), String> {
        if self.detector != change.new_detector || self.ranges.len() != change.ranges.len() {
            return Err("Emission history no longer matches the control group".into());
        }
        let group = change
            .groups
            .iter()
            .find(|g| g.id == change.group_id)
            .unwrap();
        let histogram_id = &group.plot_ids[group.stain_plot_index()];
        let histogram = change
            .plots
            .iter_mut()
            .find(|p| &p.id == histogram_id)
            .unwrap();
        histogram.axis_ranges = self.histogram_axis_ranges.clone();
        histogram.axis_minima = self.histogram_axis_minima.clone();
        histogram.logicle_settings = self.histogram_logicle_settings.clone();
        histogram.axis_ranges.validate(histogram)?;
        for range in &mut change.ranges {
            let saved = self
                .ranges
                .iter()
                .find(|r| r.gate_id == range.gate_id)
                .ok_or("Emission history range gate no longer exists")?;
            let gate = change
                .gates
                .iter_mut()
                .find(|g| g.id == range.gate_id)
                .and_then(Gate::geometry_mut)
                .ok_or("Emission history range gate no longer exists")?;
            gate.shape = Shape::Range {
                min: gate.x_transform.forward(saved.raw_range[0])?,
                max: gate.x_transform.forward(saved.raw_range[1])?,
            };
            gate.shape.validate()?;
            range.raw_range = saved.raw_range;
            let group = change
                .groups
                .iter_mut()
                .find(|g| g.id == change.group_id)
                .unwrap();
            group.manual_gate_ids.retain(|id| id != &range.gate_id);
            group.auto_snap_gate_ids.retain(|id| id != &range.gate_id);
            if self.auto_snap_gate_ids.contains(&range.gate_id) {
                group.auto_snap_gate_ids.push(range.gate_id.clone());
            } else {
                group.manual_gate_ids.push(range.gate_id.clone());
            }
        }
        Ok(())
    }
}

#[derive(Clone, Debug)]
pub struct EmissionEdit {
    pub group_id: String,
    pub before: EmissionReplayState,
    pub after: EmissionReplayState,
}

fn group_histogram<'a>(
    sample: &'a Sample,
    group_id: &str,
) -> Result<&'a crate::plots::PlotState, String> {
    let group = sample
        .control_gate_groups
        .iter()
        .find(|g| g.id == group_id)
        .ok_or("Emission control group does not exist")?;
    let id = group
        .plot_ids
        .get(group.stain_plot_index())
        .ok_or("Emission control histogram does not exist")?;
    sample
        .plots
        .iter()
        .find(|p| &p.id == id && p.kind == "histogram")
        .ok_or_else(|| "Emission control histogram does not exist".into())
}

impl Session {
    pub(crate) fn spectrum_emission_view(
        &self,
        sample: &Sample,
        plot: &crate::plots::PlotState,
    ) -> Value {
        let Some(markers) = plot.spectrum.as_ref().and_then(|s| s.markers.as_ref()) else {
            return Value::Null;
        };
        let groups: Vec<_> = sample
            .control_gate_groups
            .iter()
            .filter(|g| {
                g.positive_gate_id.is_some()
                    && g.positive_gate_id == markers.positive_gate_id
                    && g.negative_gate_id == markers.negative_gate_id
            })
            .collect();
        if groups.len() != 1 {
            return Value::Null;
        }
        let group = groups[0];
        match self.resolve_specimen_emission_owners(&sample.id, &group.id) {
            Ok(owners) => {
                serde_json::json!({"group_id":group.id,"detector":group.source_parameter,"control_count":owners.len()})
            }
            Err(_) => Value::Null,
        }
    }

    /// Prefer the latest same-population axis, then the latest other-population
    /// axis when enabled. Otherwise derive the current raw population's Logicle.
    fn emission_transform(
        &self,
        sample: &Sample,
        group_id: &str,
        detector: &str,
    ) -> Result<Transform, String> {
        let histogram = group_histogram(sample, group_id)?;
        let index = crate::auto_compensation_session::channel(sample, detector)?;
        let mut fallback = None;
        for plot in sample
            .plots
            .iter()
            .rev()
            .filter(|p| p.kind != "spectrum" && p.id != histogram.id)
        {
            let x = (plot.settings.x == index).then_some(&plot.settings.x_transform);
            let y = (plot.kind != "histogram" && plot.settings.y == index)
                .then_some(&plot.settings.y_transform);
            // The source resolver considers both axes of the selected plot;
            // a same-population Y match replaces its X match.
            if plot.population_gate_id == histogram.population_gate_id {
                if let Some(transform) = y.or(x) {
                    return Ok(transform.clone());
                }
            } else if fallback.is_none() {
                // Different-population fallback keeps the first X match before Y.
                fallback = x.or(y);
            }
        }
        if self.emission_axis_preferences.reuse_across_populations {
            if let Some(transform) = fallback {
                return Ok(transform.clone());
            }
        }
        self.default_emission_transform(sample, group_id, detector)
    }

    /// Propagated controls do not borrow the initiating plot's reference axis.
    /// The supported fluorescence default is automatic Logicle fitted to this
    /// control's own raw population. A detector no-op retains its existing axis.
    pub(crate) fn propagated_emission_transform(
        &self,
        sample: &Sample,
        group_id: &str,
        detector: &str,
    ) -> Result<Transform, String> {
        let histogram = group_histogram(sample, group_id)?;
        let index = crate::auto_compensation_session::channel(sample, detector)?;
        if histogram.settings.x == index {
            return Ok(histogram.settings.x_transform.clone());
        }
        self.default_emission_transform(sample, group_id, detector)
    }

    fn default_emission_transform(
        &self,
        sample: &Sample,
        group_id: &str,
        detector: &str,
    ) -> Result<Transform, String> {
        let histogram = group_histogram(sample, group_id)?;
        let index = crate::auto_compensation_session::channel(sample, detector)?;
        let mask = histogram
            .population_gate_id
            .as_ref()
            .map(|id| {
                crate::auto_compensation_session::raw_population_allow_empty(
                    sample,
                    id,
                    sample.compensation_state.as_ref(),
                )
            })
            .transpose()?;
        let values: Vec<_> = sample.base_data().columns[index]
            .iter()
            .enumerate()
            .filter(|(i, _)| mask.as_ref().is_none_or(|m| m[*i]))
            .map(|(_, v)| *v)
            .collect();
        Ok(crate::auto_gate_histogram::source_auto_logicle(
            &values,
            sample.base_data().channels[index].range,
        )?
        .transform)
    }

    /// Install all control metadata and all dependent output arrays together.
    /// The model transaction stages and validates every output before committing;
    /// if it fails, restore all staged metadata before returning the error.
    fn commit_emission_batch(&mut self, batch: &PreparedEmissionBatch) -> Result<(), String> {
        let mut rollback = Vec::new();
        for control in &batch.controls {
            let index = self
                .samples
                .iter()
                .position(|s| s.id == control.sample_id)
                .ok_or("Emission control sample does not exist")?;
            if !rollback.iter().any(|(i, _)| *i == index) {
                rollback.push((index, EditSnapshot::capture(&self.samples[index])));
            }
        }
        let result = (|| {
            for control in &batch.controls {
                let sample = self
                    .samples
                    .iter_mut()
                    .find(|s| s.id == control.sample_id)
                    .unwrap();
                sample.plots = control.plots.clone();
                sample.gates = control.gates.clone();
                sample.control_gate_groups = control.groups.clone();
                sample.sync_active_plot_aliases();
                crate::plots::validate_metadata(
                    sample.data(),
                    &sample.gates,
                    &sample.plots,
                    sample.active_plot_id.as_deref(),
                )?;
                crate::control_gates::validate_groups(sample)?;
                crate::spectrum_plot::validate_raw(sample, &sample.plots)?;
            }
            // Domain replay retains current numerical authority and independent
            // compensation history, rather than adding a stale model snapshot.
            self.apply_compensation_snapshots(&batch.compensation, false)
        })();
        if result.is_err() {
            for (index, before) in rollback {
                before.restore_metadata(&mut self.samples[index]);
            }
        }
        result
    }

    pub(crate) fn dispatch_control_emission(&mut self, payload: Value) -> Result<(), String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Request {
            sample_id: String,
            group_id: String,
            detector: String,
        }
        let request: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == request.sample_id)
            .ok_or("Emission control sample does not exist")?;
        let group = sample
            .control_gate_groups
            .iter()
            .find(|g| g.id == request.group_id)
            .ok_or("Emission control group does not exist")?;
        let old = prepare_control_emission(
            sample,
            &group.id,
            &group.source_parameter,
            &group_histogram(sample, &group.id)?.settings.x_transform,
        )?;
        if old.old_detector == request.detector {
            return Ok(());
        }
        let previous = EmissionReplayState::from_prepared(&old, &old.old_detector);
        let edit_before = EditSnapshot::capture(sample);
        let transform = self.emission_transform(sample, &group.id, &request.detector)?;
        let batch = self.prepare_specimen_emission(
            &request.sample_id,
            &request.group_id,
            &request.detector,
            &transform,
        )?;
        let initiating = batch
            .controls
            .iter()
            .find(|c| c.sample_id == request.sample_id && c.group_id == request.group_id)
            .unwrap();
        let edit = EmissionEdit {
            group_id: request.group_id,
            before: previous,
            after: EmissionReplayState::from_prepared(initiating, &request.detector),
        };
        self.commit_emission_batch(&batch)?;
        self.record_emission_edit(edit_before, edit);
        Ok(())
    }

    pub(crate) fn replay_control_emission(
        &mut self,
        sample_id: &str,
        edit: &EmissionEdit,
        undo: bool,
    ) -> Result<(), String> {
        let (expected, target) = if undo {
            (&edit.after, &edit.before)
        } else {
            (&edit.before, &edit.after)
        };
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == sample_id)
            .ok_or("Emission history sample no longer exists")?;
        let group = sample
            .control_gate_groups
            .iter()
            .find(|g| g.id == edit.group_id)
            .ok_or("Emission history group no longer exists")?;
        if group.source_parameter != expected.detector {
            return Err("Emission history conflicts with the current control channel".into());
        }
        let batch = self.prepare_specimen_emission_replay(
            sample_id,
            &edit.group_id,
            &target.detector,
            &target.histogram_transform,
            Some(target),
        )?;
        self.commit_emission_batch(&batch)
    }
}
