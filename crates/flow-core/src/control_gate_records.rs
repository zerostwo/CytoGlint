//! A setup-owned single-channel stain record, not a per-detector history.
//! Recording is explicit at setup-entry boundaries; emission changes never write it.
use crate::{
    control_emission::{prepare_control_emission, PreparedControlEmission},
    control_gates::ControlGatePurpose,
    gates::Shape,
    session::{Gate, Session},
    spectral_specimen::{SourceRole, SpectralSpecimen},
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StainGateRecord {
    pub sample_id: String,
    pub group_id: String,
    pub detector: String,
    pub negative: [f64; 2],
    pub positive: [f64; 2],
}

impl StainGateRecord {
    /// Existing gate flags, axis choice and parent population remain current.
    pub(crate) fn restore(&self, change: &mut PreparedControlEmission) -> Result<(), String> {
        if self.sample_id != change.sample_id
            || self.group_id != change.group_id
            || self.detector != change.new_detector
        {
            return Err("Saved stain record does not match the control detector".into());
        }
        let group = change
            .groups
            .iter()
            .find(|g| g.id == self.group_id)
            .ok_or("Saved stain control group is unavailable")?;
        let negative = group
            .negative_gate_id
            .clone()
            .ok_or("Saved negative gate is unavailable")?;
        let positive = group
            .positive_gate_id
            .clone()
            .ok_or("Saved positive gate is unavailable")?;
        for (id, raw) in [(negative, self.negative), (positive, self.positive)] {
            let gate = change
                .gates
                .iter_mut()
                .find(|g| g.id == id)
                .and_then(Gate::geometry_mut)
                .ok_or("Saved stain range gate is unavailable")?;
            gate.shape = Shape::Range {
                min: gate.x_transform.forward(raw[0])?,
                max: gate.x_transform.forward(raw[1])?,
            };
            gate.shape.validate()?;
            change
                .ranges
                .iter_mut()
                .find(|r| r.gate_id == id)
                .ok_or("Saved stain range is unavailable")?
                .raw_range = raw;
        }
        Ok(())
    }
}

impl Session {
    pub(crate) fn collect_stain_records(
        &self,
        specimen: &SpectralSpecimen,
    ) -> Result<Vec<StainGateRecord>, String> {
        let mut records = Vec::new();
        for member in &specimen.config.members {
            if !member.own_sources.iter().any(|name| {
                specimen
                    .config
                    .sources
                    .iter()
                    .any(|s| &s.source_name == name && s.role == SourceRole::Dye)
            }) {
                continue;
            }
            let sample = self
                .samples
                .iter()
                .find(|s| s.id == member.sample_id)
                .ok_or("Saved stain sample is unavailable")?;
            for group in &sample.control_gate_groups {
                if group.input.purpose != ControlGatePurpose::SpectralStain {
                    continue;
                }
                let histogram = group
                    .plot_ids
                    .get(group.stain_plot_index())
                    .and_then(|id| sample.plots.iter().find(|p| &p.id == id))
                    .ok_or("Saved stain histogram is unavailable")?;
                let change = prepare_control_emission(
                    sample,
                    &group.id,
                    &group.source_parameter,
                    &histogram.settings.x_transform,
                )?;
                let range = |id: &Option<String>| -> Result<[f64; 2], String> {
                    change
                        .ranges
                        .iter()
                        .find(|r| Some(&r.gate_id) == id.as_ref())
                        .map(|r| r.raw_range)
                        .ok_or_else(|| "Saved stain range is unavailable".into())
                };
                records.push(StainGateRecord {
                    sample_id: sample.id.clone(),
                    group_id: group.id.clone(),
                    detector: group.source_parameter.clone(),
                    negative: range(&group.negative_gate_id)?,
                    positive: range(&group.positive_gate_id)?,
                });
            }
        }
        Ok(records)
    }

    pub(crate) fn record_specimen_stain_ranges(
        &mut self,
        payload: serde_json::Value,
    ) -> Result<(), String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Request {
            id: String,
        }
        let request: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let index = self
            .spectral_specimens
            .iter()
            .position(|g| g.id == request.id)
            .ok_or("Spectral specimen does not exist")?;
        let records = self.collect_stain_records(&self.spectral_specimens[index])?;
        // Stage every record before replacing the single slot of each owner.
        self.spectral_specimens[index].stain_gate_records = records;
        Ok(())
    }

    pub(crate) fn validate_stain_records(&self, specimen: &SpectralSpecimen) -> Result<(), String> {
        let mut seen = HashSet::new();
        for record in &specimen.stain_gate_records {
            if record.group_id.trim().is_empty()
                || !seen.insert((&record.sample_id, &record.group_id))
                || !specimen
                    .config
                    .members
                    .iter()
                    .any(|m| m.sample_id == record.sample_id)
            {
                return Err(
                    "Saved stain records require unique control owners in their specimen".into(),
                );
            }
            let sample = self
                .samples
                .iter()
                .find(|s| s.id == record.sample_id)
                .ok_or("Saved stain sample is unavailable")?;
            let family = if record.detector.ends_with("-H") {
                crate::spectrum_plot::SpectrumFamily::Height
            } else {
                crate::spectrum_plot::SpectrumFamily::Area
            };
            if !crate::spectrum_plot::is_detector(&record.detector, family)
                || sample
                    .base_data()
                    .channels
                    .iter()
                    .filter(|c| c.name == record.detector)
                    .count()
                    != 1
            {
                return Err("Saved stain detector is missing or ambiguous".into());
            }
            for range in [record.negative, record.positive] {
                Shape::Range {
                    min: range[0],
                    max: range[1],
                }
                .validate()?;
            }
        }
        Ok(())
    }

    pub(crate) fn matching_stain_record(
        &self,
        sample_id: &str,
        group_id: &str,
        detector: &str,
    ) -> Option<StainGateRecord> {
        self.spectral_specimens
            .iter()
            .find(|g| g.config.members.iter().any(|m| m.sample_id == sample_id))?
            .stain_gate_records
            .iter()
            .find(|r| r.sample_id == sample_id && r.group_id == group_id && r.detector == detector)
            .cloned()
    }
}
