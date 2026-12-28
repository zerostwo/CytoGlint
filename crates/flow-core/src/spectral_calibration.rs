//! Immutable acquisition records and explicit source → specimen → recipient adaptation.
use crate::{
    auto_compensation_live::FitStatus,
    compensation::SpectralBasisKind,
    compensation_session::CompensationSnapshot,
    reference_spectra_session::ReferenceNormalization,
    session::Session,
    spectral_library::{AdaptedLibrary, Calibration, LibraryEntry, LibrarySpectrum},
    spectral_specimen::{SourceRole, SpecimenConfig, SpecimenSource},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpecimenCalibration {
    /// None retains explicit common calibration; ordered setup rows resolve automatically.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub automatic_basis: Option<crate::common_calibration::AutomaticBasis>,
    /// Original acquisition records, not the current aggregate reference basis.
    pub samples: BTreeMap<String, Calibration>,
    #[serde(default)]
    pub qc_sources: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    pub qc_backgrounds: Vec<String>,
    /// Per-owner override. Absent uses qc_backgrounds; an empty list explicitly disables QC.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub qc_background_families: BTreeMap<String, Vec<SpectralBasisKind>>,
}

impl SpecimenCalibration {
    pub(crate) fn background_families_on(
        &self,
        sample: &str,
        detectors: &[String],
    ) -> Option<Vec<SpectralBasisKind>> {
        self.qc_background_families.get(sample).map(|families| {
            families
                .iter()
                .copied()
                .filter(|f| {
                    detectors
                        .iter()
                        .any(|n| crate::spectral_library::detector_family(n) == Some(*f))
                })
                .collect()
        })
    }
}

pub(crate) fn complete<'a>(
    cal: Option<&'a Calibration>,
    detectors: &[String],
) -> Result<&'a Calibration, String> {
    let cal = cal.ok_or(
        "Calibrated sharing requires an acquisition record for every used sample and reference",
    )?;
    cal.validate(detectors)?;
    if cal
        .instrument_type
        .as_ref()
        .is_none_or(|s| s.trim().is_empty())
        || cal.laser_powers.as_ref().is_none_or(|m| m.is_empty())
        || cal.gain_mode.is_none()
        || cal.gains.is_none()
    {
        return Err("Calibrated sharing requires instrument, laser powers, gain mode and complete detector gains".into());
    }
    Ok(cal)
}

impl SpecimenConfig {
    pub(crate) fn source_detectors(&self, source: &str) -> Result<Vec<String>, String> {
        if !self.paired {
            return Ok(self.detectors.clone());
        }
        let suffix = family_suffix(source)?;
        let detectors: Vec<_> = self
            .detectors
            .iter()
            .filter(|n| n.ends_with(suffix))
            .cloned()
            .collect();
        if detectors.is_empty() {
            return Err("Paired spectral source has no matching detector family".into());
        }
        Ok(detectors)
    }
    /// With calibration disabled retain the existing explicitly unverified basis.
    /// With it enabled never label an uncalibrated vector as the common basis.
    pub(crate) fn adapt_reference(
        &self,
        entry: &LibraryEntry,
        recipient: Option<&str>,
    ) -> Result<AdaptedLibrary, String> {
        self.adapt_reference_on(entry, recipient, &self.detectors)
    }
    pub(crate) fn adapt_reference_on(
        &self,
        entry: &LibraryEntry,
        recipient: Option<&str>,
        detectors: &[String],
    ) -> Result<AdaptedLibrary, String> {
        if self.paired {
            if let Some(old) = &entry.calibration {
                validate_physical_gains(old)?;
            }
            if let Some(target) = &self.target_calibration {
                validate_physical_gains(target)?;
            }
        }
        let Some(workflow) = &self.calibration_workflow else {
            return entry.adapt(detectors, self.target_calibration.as_ref());
        };
        let old = complete(entry.calibration.as_ref(), &entry.detectors)?;
        if self.paired {
            validate_physical_gains(old)?;
        }
        let common = complete(self.target_calibration.as_ref(), detectors)?;
        let recipient = recipient
            .map(|id| complete(workflow.samples.get(id), detectors))
            .transpose()?;
        let qc_detectors = entry.qc_detectors(detectors);
        if !qc_detectors.is_empty()
            && [Some(old), Some(common), recipient]
                .into_iter()
                .flatten()
                .any(|c| !c.covers_qc(&qc_detectors))
        {
            return Err("QC-enabled sharing requires linear mode and complete QC gains at every calibration stage".into());
        }
        let first = entry.adapt(detectors, Some(common))?;
        if !first.diagnostics.is_empty() {
            return Err("Calibrated sharing cannot use an unverified reference adaptation".into());
        }
        let Some(recipient) = recipient else {
            return Ok(first);
        };
        // A fresh intermediate copy is built on every update. Canonical source records
        // and source-owned residual coefficients never feed back from recipient output.
        let intermediate = LibraryEntry {
            detectors: detectors.to_vec(),
            spectra: first.spectra,
            background: first.background,
            calibration: Some(common.clone()),
            background_qc_families: entry.background_qc_families.as_ref().map(|families| {
                families
                    .iter()
                    .copied()
                    .filter(|f| {
                        detectors
                            .iter()
                            .any(|n| crate::spectral_library::detector_family(n) == Some(*f))
                    })
                    .collect()
            }),
            ..entry.clone()
        };
        let second = intermediate.adapt(detectors, Some(recipient))?;
        if !second.diagnostics.is_empty() {
            return Err("Calibrated sharing cannot use an unverified reference adaptation".into());
        }
        Ok(second)
    }
}

pub(crate) fn family_suffix(name: &str) -> Result<&'static str, String> {
    if name.strip_suffix("-H").is_some_and(|n| !n.is_empty()) {
        Ok("-H")
    } else if name.strip_suffix("-A").is_some_and(|n| !n.is_empty()) {
        Ok("-A")
    } else {
        Err("Paired spectral names require explicit -H or -A suffixes".into())
    }
}
pub(crate) fn validate_physical_gains(cal: &Calibration) -> Result<(), String> {
    for map in [&cal.gains, &cal.origin_gains].into_iter().flatten() {
        for (name, value) in map {
            if let Some(stem) = name.strip_suffix("-H") {
                if map
                    .get(&format!("{stem}-A"))
                    .is_some_and(|other| other != value)
                {
                    return Err("Paired height/area physical detector gains must agree".into());
                }
            }
        }
    }
    Ok(())
}

impl Session {
    pub(crate) fn validate_specimen_calibration(
        &self,
        config: &SpecimenConfig,
    ) -> Result<(), String> {
        if config.paired {
            if let Some(target) = &config.target_calibration {
                validate_physical_gains(target)?;
            }
            for library in &config.local_library {
                if let Some(calibration) = &library.entry.calibration {
                    validate_physical_gains(calibration)?;
                }
            }
        }
        let Some(w) = &config.calibration_workflow else {
            return Ok(());
        };
        complete(config.target_calibration.as_ref(), &config.detectors)?;
        if config.paired {
            validate_physical_gains(config.target_calibration.as_ref().unwrap())?;
        }
        for (id, c) in &w.samples {
            if !self.samples.iter().any(|s| &s.id == id) {
                return Err("Acquisition calibration references an unknown sample".into());
            }
            if w.automatic_basis.is_some() {
                // Candidate records can have different declared parameter catalogues.
                // Completeness is checked when a record is actually consumed.
                c.validate(&[])?;
            } else {
                complete(Some(c), &config.detectors)?;
            }
            if config.paired {
                validate_physical_gains(c)?;
            }
        }
        for m in &config.members {
            complete(w.samples.get(&m.sample_id), &config.detectors)?;
        }
        for (id, names) in &w.qc_sources {
            let Some(member) = config.members.iter().find(|m| &m.sample_id == id) else {
                return Err(
                    "QC source policies must identify a specimen donor and its owned sources"
                        .into(),
                );
            };
            if names.iter().collect::<HashSet<_>>().len() != names.len()
                || names.iter().any(|n| !member.own_sources.contains(n))
            {
                return Err(
                    "QC source policies must identify a specimen donor and its owned sources"
                        .into(),
                );
            }
        }
        if w.qc_backgrounds.iter().collect::<HashSet<_>>().len() != w.qc_backgrounds.len()
            || w.qc_backgrounds
                .iter()
                .any(|id| !config.backgrounds.iter().any(|b| &b.sample_id == id))
        {
            return Err("QC background policies must identify configured raw backgrounds".into());
        }
        for (id, families) in &w.qc_background_families {
            if !config.backgrounds.iter().any(|b| &b.sample_id == id) {
                return Err(
                    "QC background family policies must identify configured raw backgrounds".into(),
                );
            }
            crate::spectral_library::validate_qc_families(families, &config.detectors)?;
        }
        Ok(())
    }

    pub(crate) fn control_reference_entry(
        &self,
        config: &SpecimenConfig,
        snapshot: &CompensationSnapshot,
        source: &SpecimenSource,
    ) -> Result<LibraryEntry, String> {
        let workflow = config
            .calibration_workflow
            .as_ref()
            .ok_or("Control reference calibration is unavailable")?;
        if snapshot
            .reference
            .as_ref()
            .is_some_and(|r| r.status == FitStatus::Invalid)
        {
            return Err("Selected local spectral source fit is invalid".into());
        }
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == snapshot.sample_id)
            .ok_or("Spectral donor snapshot does not exist")?;
        let model = snapshot
            .reference_model()
            .ok_or("Selected spectral donor has no source model")?;
        let outputs = model
            .source_channels
            .as_ref()
            .ok_or("Spectral specimen sources require named output channels")?;
        let col = outputs
            .iter()
            .position(|c| c.name == source.source_name)
            .ok_or("Selected control spectrum is unavailable")?;
        let suffix = if config.paired {
            Some(family_suffix(&source.source_name)?)
        } else {
            None
        };
        let row_indices: Vec<_> = model
            .channels
            .iter()
            .enumerate()
            .filter(|(_, i)| {
                suffix.is_none_or(|suffix| sample.base_data().channels[**i].name.ends_with(suffix))
            })
            .map(|(row, _)| row)
            .collect();
        let detectors: Vec<_> = row_indices
            .iter()
            .map(|row| {
                sample.base_data().channels[model.channels[*row]]
                    .name
                    .clone()
            })
            .collect();
        let mut acquisition_id = sample.id.as_str();
        let mut negative_id = None;
        let mut normalization = "peak";
        let mut normalization_detector = None;
        if let Some(plan) = &snapshot.reference {
            if let Some(control) = plan
                .input
                .controls
                .iter()
                .find(|c| c.source.name == source.source_name)
            {
                acquisition_id = &control.sample_id;
                negative_id = Some(control.negative.sample_id.as_str());
                if let ReferenceNormalization::Detector { detector } = &control.normalization {
                    normalization = "fixed";
                    normalization_detector = Some(detector.clone());
                }
            } else if let Some(af) = plan
                .input
                .autofluorescence
                .iter()
                .find(|a| a.source.name == source.source_name)
            {
                acquisition_id = &af.sample_id;
                negative_id = af.negative.as_ref().map(|n| n.sample_id.as_str());
            }
        }
        let calibration = complete(workflow.samples.get(acquisition_id), &detectors)?;
        let use_qc_gain = workflow
            .qc_sources
            .get(&sample.id)
            .is_some_and(|ns| ns.contains(&source.source_name));
        if let Some(id) = negative_id {
            let negative = complete(workflow.samples.get(id), &detectors)?;
            // Fitting subtracted these raw populations before adaptation. Mixed gain
            // bases cannot be repaired after their difference has been normalized.
            if calibration.instrument_type != negative.instrument_type
                || calibration.laser_powers != negative.laser_powers
                || calibration.gain_mode != negative.gain_mode
                || detectors.iter().any(|n| {
                    calibration.gains.as_ref().unwrap()[n] != negative.gains.as_ref().unwrap()[n]
                })
                || (use_qc_gain
                    && detectors.iter().any(|name| {
                        calibration.qc_gains.as_ref().and_then(|m| m.get(name))
                            != negative.qc_gains.as_ref().and_then(|m| m.get(name))
                    }))
            {
                return Err("Reference positive and negative populations require the same acquisition calibration before raw subtraction".into());
            }
        }
        Ok(LibraryEntry {
            id: sample.id.clone(),
            revision: 1,
            title: sample.original.name.clone(),
            role: if source.role == SourceRole::Af {
                "unstained"
            } else {
                "dye"
            }
            .into(),
            material: "unknown".into(),
            detectors,
            spectra: vec![LibrarySpectrum {
                source: outputs[col].clone(),
                values: row_indices
                    .iter()
                    .map(|row| model.matrix[*row][col])
                    .collect(),
                normalization: normalization.into(),
                normalization_detector,
                emission_detector: None,
                use_qc_gain,
            }],
            background: None,
            background_use_qc_gain: false,
            background_qc_families: None,
            calibration: Some(calibration.clone()),
            acquired_at: None,
            note: None,
        })
    }
}
