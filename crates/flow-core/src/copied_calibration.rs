//! Frozen reference basis and explicit recipient acquisition adaptation.
use crate::{
    compensation_session::CompensationSnapshot,
    frozen_references::FrozenReferenceSetup,
    session::{Sample, Session},
    spectral_calibration::{complete, validate_physical_gains},
    spectral_library::{Calibration, LibraryEntry, LibrarySpectrum},
    spectral_specimen::SourceRole,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FrozenSpectrumPolicy {
    pub normalization: String,
    pub use_qc_gain: bool,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FrozenCalibrationContext {
    /// Coordinate basis of immutable option and background vectors.
    pub reference_basis: Calibration,
    /// Effective basis used for the current numerical model.
    pub recipient_basis: Calibration,
    /// False means missing recipient acquisition data; source numbers retained.
    pub target_verified: bool,
    #[serde(default)]
    pub qc_fallback: bool,
}

impl FrozenReferenceSetup {
    pub(crate) fn validate_calibration_context(&self) -> Result<(), String> {
        if self.native_calibration.is_some() {
            if crate::fcs_spectral_model::has_import_context(self) {
                return Err(
                    "Native copied references cannot overlap FCS reference metadata".into(),
                );
            }
            crate::native_copied_calibration::adapted_snapshot(self)?;
            return Ok(());
        }
        if crate::fcs_spectral_model::has_import_context(self) {
            // Parse and validate the independent source-import gain contract;
            // incomplete laser metadata must not be fabricated into a strict
            // acquisition/library record.
            crate::fcs_spectral_model::adapt_frozen(self)?;
            return Ok(());
        }
        let Some(context) = &self.calibration_context else {
            if self
                .sources
                .iter()
                .flat_map(|s| &s.options)
                .any(|o| o.adaptation.is_some())
                || self
                    .backgrounds
                    .iter()
                    .flat_map(|b| &b.families)
                    .any(|f| f.use_qc_gain.is_some())
            {
                return Err(
                    "Copied calibration policies require an explicit reference basis".into(),
                );
            }
            return Ok(());
        };
        for basis in [&context.reference_basis, &context.recipient_basis] {
            complete(Some(basis), &self.detectors)?;
            if self.paired {
                validate_physical_gains(basis)?;
            }
        }
        if context.reference_basis.instrument_type != context.recipient_basis.instrument_type {
            return Err("Library instrument type is incompatible".into());
        }
        if context.reference_basis.gain_mode != context.recipient_basis.gain_mode {
            return Err("Changing gain mode invalidates the library reference".into());
        }
        if context
            .recipient_basis
            .laser_powers
            .as_ref()
            .unwrap()
            .iter()
            .any(|(name, value)| {
                context
                    .reference_basis
                    .laser_powers
                    .as_ref()
                    .unwrap()
                    .get(name)
                    .is_none_or(|old| (old - value).abs() > 0.0001)
            })
        {
            return Err("Changed laser powers invalidate the library reference".into());
        }
        for option in self.sources.iter().flat_map(|s| &s.options) {
            if option.values.is_some() && option.adaptation.is_none() {
                return Err(
                    "Calibrated copied references require normalization and QC policies".into(),
                );
            }
            if option
                .adaptation
                .as_ref()
                .is_some_and(|p| !matches!(p.normalization.as_str(), "fixed" | "peak"))
            {
                return Err("Invalid copied reference normalization policy".into());
            }
            if option.values.is_some()
                && option
                    .adaptation
                    .as_ref()
                    .is_some_and(|p| p.normalization == "fixed")
                && option.normalization_index.is_none()
            {
                return Err("Fixed copied normalization requires a detector position".into());
            }
        }
        for family in self.backgrounds.iter().flat_map(|b| &b.families) {
            if family.values.is_some() && family.use_qc_gain.is_none() {
                return Err("Calibrated copied backgrounds require a QC policy".into());
            }
        }
        Ok(())
    }

    /// Build a disposable numerical view. Never overwrite frozen alternatives.
    pub(crate) fn adapted_snapshot(&self) -> Result<Self, String> {
        self.validate_calibration_context()?;
        let context = self.calibration_context.as_ref().unwrap();
        let mut result = self.clone();
        result.calibration_context = None;
        for source in &mut result.sources {
            let rows: Vec<_> = self
                .detectors
                .iter()
                .enumerate()
                .filter_map(|(i, n)| {
                    (!self.paired || n.ends_with("-H") == source.name.ends_with("-H")).then_some(i)
                })
                .collect();
            let detectors: Vec<_> = rows.iter().map(|i| self.detectors[*i].clone()).collect();
            for option in &mut source.options {
                let Some(policy) = option.adaptation.take() else {
                    continue;
                };
                let Some(values) = &option.values else {
                    continue;
                };
                let spectrum = LibrarySpectrum {
                    source: option
                        .source
                        .clone()
                        .ok_or("Calibrated copied source identity is missing")?,
                    values: rows.iter().map(|i| values[*i]).collect(),
                    normalization: policy.normalization,
                    normalization_detector: option
                        .normalization_index
                        .map(|i| self.detectors[i].clone()),
                    emission_detector: None,
                    use_qc_gain: policy.use_qc_gain,
                };
                let entry = entry(
                    detectors.clone(),
                    vec![spectrum],
                    None,
                    source.role == SourceRole::Af,
                    false,
                    &context.reference_basis,
                );
                let adapted = require_qc(&entry, &context.recipient_basis)
                    .and_then(|()| entry.adapt(&detectors, Some(&context.recipient_basis)));
                match adapted {
                    Ok(adapted) if adapted.diagnostics.is_empty() => {
                        let spectrum = &adapted.spectra[0];
                        let mut values = vec![0.; self.detectors.len()];
                        for (i, v) in rows.iter().zip(&spectrum.values) {
                            values[*i] = *v;
                        }
                        option.values = Some(values);
                        option.normalization_index = spectrum
                            .normalization_detector
                            .as_ref()
                            .and_then(|n| self.detectors.iter().position(|d| d == n))
                            .or(option.normalization_index);
                    }
                    adapted => {
                        option.values = None;
                        option.unavailable_reason = Some(match adapted {
                            Err(e) => e,
                            Ok(_) => "Copied reference adaptation is unverified".into(),
                        });
                    }
                }
            }
        }
        for background in &mut result.backgrounds {
            for family in &mut background.families {
                let qc = family.use_qc_gain.take().unwrap_or(false);
                let Some(values) = &family.values else {
                    continue;
                };
                let detectors: Vec<_> = family
                    .detector_indices
                    .iter()
                    .map(|i| self.detectors[*i].clone())
                    .collect();
                let entry = entry(
                    detectors.clone(),
                    vec![],
                    Some(values.clone()),
                    true,
                    qc,
                    &context.reference_basis,
                );
                match require_qc(&entry, &context.recipient_basis)
                    .and_then(|()| entry.adapt(&detectors, Some(&context.recipient_basis)))
                {
                    Ok(adapted) if adapted.diagnostics.is_empty() => {
                        family.values = adapted.background
                    }
                    adapted => {
                        family.values = None;
                        family.unavailable_reason = Some(match adapted {
                            Err(e) => e,
                            Ok(_) => "Copied background adaptation is unverified".into(),
                        });
                    }
                }
            }
        }
        Ok(result)
    }
}

fn entry(
    detectors: Vec<String>,
    spectra: Vec<LibrarySpectrum>,
    background: Option<Vec<f64>>,
    unstained: bool,
    qc: bool,
    basis: &Calibration,
) -> LibraryEntry {
    LibraryEntry {
        id: "frozen-basis".into(),
        revision: 1,
        title: "Frozen reference".into(),
        role: if unstained { "unstained" } else { "dye" }.into(),
        material: "unknown".into(),
        detectors,
        spectra,
        background,
        background_use_qc_gain: qc,
        background_qc_families: None,
        calibration: Some(basis.clone()),
        acquired_at: None,
        note: None,
    }
}
fn require_qc(entry: &LibraryEntry, target: &Calibration) -> Result<(), String> {
    let detectors = entry.qc_detectors(&entry.detectors);
    if !detectors.is_empty()
        && (!entry
            .calibration
            .as_ref()
            .is_some_and(|c| c.covers_qc(&detectors))
            || !target.covers_qc(&detectors))
    {
        return Err(
            "QC-enabled copied references require complete linear detector and QC gains".into(),
        );
    }
    Ok(())
}

impl Session {
    fn copied_target_calibration(&self, sample: &Sample) -> Result<Option<Calibration>, String> {
        if let Some(cal) = &sample.acquisition_calibration {
            return Ok(Some(cal.clone()));
        }
        let mut records: Vec<_> = self
            .spectral_specimens
            .iter()
            .filter_map(|g| {
                g.config
                    .calibration_workflow
                    .as_ref()?
                    .samples
                    .get(&sample.id)
            })
            .collect();
        if let Some(context) = sample
            .compensation_palette
            .as_ref()
            .and_then(|p| p.frozen.as_ref())
            .and_then(|f| f.calibration_context.as_ref())
            .filter(|c| c.target_verified && !c.qc_fallback)
        {
            records.push(&context.recipient_basis);
        }
        if records.windows(2).any(|pair| pair[0] != pair[1]) {
            return Err(
                "Conflicting target acquisition records; provide an explicit copy calibration"
                    .into(),
            );
        }
        Ok(records.first().map(|c| (*c).clone()))
    }
    pub(crate) fn calibrate_copied_snapshot(
        &self,
        target: &Sample,
        change: &mut CompensationSnapshot,
        explicit: Option<&Calibration>,
    ) -> Result<(), String> {
        if change
            .palette
            .as_ref()
            .and_then(|p| p.frozen.as_ref())
            .is_some_and(|f| f.native_calibration.is_some())
        {
            if explicit.is_some() {
                return Err("Native copied references require native recipient evidence, not a generic calibration override".into());
            }
            self.calibrate_native_copy(target, change)?;
            return Ok(());
        }
        let acquisition = match explicit {
            Some(cal) => Some(cal.clone()),
            None => self.copied_target_calibration(target)?,
        };
        let detectors: Vec<_> = change
            .model
            .as_ref()
            .unwrap()
            .channels
            .iter()
            .map(|i| target.base_data().channels[*i].name.clone())
            .collect();
        let imported = change
            .palette
            .as_ref()
            .and_then(|p| p.frozen.as_ref())
            .is_some_and(crate::fcs_spectral_model::has_import_context);
        if let Some(cal) = &acquisition {
            if imported && target.fcs_spectral_basis.is_some() && explicit.is_none() {
                cal.validate(&detectors)?;
            } else {
                complete(Some(cal), &detectors)?;
            }
            if change.model.as_ref().unwrap().spectral_bases.is_some() {
                validate_physical_gains(cal)?;
            }
            change.acquisition_calibration = Some(cal.clone());
        }
        let Some(palette) = &mut change.palette else {
            return Ok(());
        };
        let Some(frozen) = &mut palette.frozen else {
            return Ok(());
        };
        if crate::fcs_spectral_model::has_import_context(frozen) {
            if let Some(cal) = &acquisition {
                crate::fcs_spectral_model::set_recipient(frozen, cal)?;
            }
            change.model = Some(
                palette
                    .frozen
                    .as_ref()
                    .unwrap()
                    .rebuild(palette, change.model.as_ref().unwrap())?,
            );
            palette.set_available(change.model.as_ref().unwrap());
            return Ok(());
        }
        let Some(context) = &mut frozen.calibration_context else {
            return Ok(());
        };
        if let Some(mut cal) = acquisition {
            // The vendor reuses the source QC when both target families have no
            // QC record. Preserve the actual acquisition record separately.
            context.qc_fallback = cal.qc_gains.as_ref().is_none_or(|q| q.is_empty())
                && context
                    .recipient_basis
                    .qc_gains
                    .as_ref()
                    .is_some_and(|q| !q.is_empty());
            if context.qc_fallback {
                cal.qc_gains = context.recipient_basis.qc_gains.clone();
            }
            context.recipient_basis = cal;
            context.target_verified = true;
        } else {
            context.target_verified = false;
        }
        change.model = Some(
            palette
                .frozen
                .as_ref()
                .unwrap()
                .rebuild(palette, change.model.as_ref().unwrap())?,
        );
        palette.set_available(change.model.as_ref().unwrap());
        Ok(())
    }
}
