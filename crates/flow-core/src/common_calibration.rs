//! Ordered setup-basis selection. This resolves metadata without mutating acquisition records.
use crate::{session::Session, spectral_library::Calibration, spectral_specimen::SpecimenConfig};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AutomaticBasis {
    pub controls: Vec<BasisControl>,
    pub libraries: Vec<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum BasisControl {
    Sample {
        sample_id: String,
        detectors: Vec<String>,
    },
    Planned {
        id: String,
        name: String,
        detectors: Vec<String>,
        calibration: Calibration,
    },
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Origin {
    Sample { sample_id: String },
    Planned { id: String },
    Library { setup_id: String },
}
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CommonCalibrationResolution {
    pub mode: String,
    pub calibration: Option<Calibration>,
    pub detectors: Vec<String>,
    pub base: Option<Origin>,
    pub gains: Option<Origin>,
    pub lasers: Option<Origin>,
    pub qc_candidate: Option<Origin>,
    pub qc: Option<Origin>,
    pub diagnostics: Vec<String>,
    pub error: Option<String>,
}
#[derive(Clone)]
struct Candidate {
    origin: Origin,
    detectors: Vec<String>,
    calibration: Option<Calibration>,
    acquired: bool,
}
fn catalogue(detectors: &[String]) -> Result<(), String> {
    if detectors.is_empty()
        || detectors.len() > 1024
        || detectors.iter().any(|d| d.trim().is_empty())
        || detectors.iter().collect::<HashSet<_>>().len() != detectors.len()
    {
        return Err("Automatic basis detector catalogues must be nonempty and unique".into());
    }
    Ok(())
}
fn covers(catalogue: &[String], required: &[String]) -> bool {
    required.iter().all(|d| catalogue.contains(d))
}
impl Session {
    pub fn resolve_common_calibration(&self, cfg: &SpecimenConfig) -> CommonCalibrationResolution {
        let automatic = cfg
            .calibration_workflow
            .as_ref()
            .and_then(|w| w.automatic_basis.as_ref());
        let mut report = CommonCalibrationResolution {
            mode: if automatic.is_some() {
                "automatic"
            } else {
                "explicit"
            }
            .into(),
            calibration: cfg.target_calibration.clone(),
            detectors: cfg.detectors.clone(),
            base: None,
            gains: None,
            lasers: None,
            qc_candidate: None,
            qc: None,
            diagnostics: vec![],
            error: None,
        };
        let Some(policy) = automatic else {
            return report;
        };
        report.calibration = None;
        if let Err(error) = self.resolve_automatic(cfg, policy, &mut report) {
            report.error = Some(error);
            report.calibration = None;
        }
        report
    }
    pub fn effective_common_calibration(
        &self,
        cfg: &SpecimenConfig,
    ) -> Result<SpecimenConfig, String> {
        let report = self.resolve_common_calibration(cfg);
        if let Some(error) = report.error {
            return Err(error);
        }
        let mut effective = cfg.clone();
        if report.mode == "automatic" {
            effective.target_calibration = report.calibration;
        }
        Ok(effective)
    }
    fn resolve_automatic(
        &self,
        cfg: &SpecimenConfig,
        policy: &AutomaticBasis,
        report: &mut CommonCalibrationResolution,
    ) -> Result<(), String> {
        if policy.controls.len() > 10_000 || policy.libraries.len() > 10_000 {
            return Err("Automatic basis setup exceeds its size limit".into());
        }
        catalogue(&cfg.detectors)?;
        let workflow = cfg.calibration_workflow.as_ref().unwrap();
        let mut ids = HashSet::new();
        let mut controls = vec![];
        for row in &policy.controls {
            let candidate = match row {
                BasisControl::Sample {
                    sample_id,
                    detectors,
                } => {
                    if sample_id.trim().is_empty() || !ids.insert(sample_id.clone()) {
                        return Err(
                            "Automatic basis control identities must be nonempty and unique".into(),
                        );
                    }
                    catalogue(detectors)?;
                    let sample = self
                        .samples
                        .iter()
                        .find(|s| s.id == *sample_id)
                        .ok_or("Automatic basis references an unknown sample")?;
                    if detectors
                        .iter()
                        .any(|d| !sample.base_data().channels.iter().any(|c| c.name == *d))
                    {
                        return Err(
                            "Automatic basis sample detectors must exist in original channels"
                                .into(),
                        );
                    }
                    Candidate {
                        origin: Origin::Sample {
                            sample_id: sample_id.clone(),
                        },
                        detectors: detectors.clone(),
                        calibration: workflow.samples.get(sample_id).cloned(),
                        acquired: true,
                    }
                }
                BasisControl::Planned {
                    id,
                    name,
                    detectors,
                    calibration,
                } => {
                    if id.trim().is_empty() || name.trim().is_empty() || !ids.insert(id.clone()) {
                        return Err("Automatic basis control identities and planned names must be nonempty and unique".into());
                    }
                    catalogue(detectors)?;
                    Candidate {
                        origin: Origin::Planned { id: id.clone() },
                        detectors: detectors.clone(),
                        calibration: Some(calibration.clone()),
                        acquired: false,
                    }
                }
            };
            controls.push(candidate);
        }
        let mut libraries = vec![];
        let mut library_ids = HashSet::new();
        for id in &policy.libraries {
            if id.trim().is_empty() || !library_ids.insert(id) {
                return Err(
                    "Automatic basis library identities must be nonempty and unique".into(),
                );
            }
            let snapshot = cfg
                .local_library
                .iter()
                .find(|l| l.setup_id == *id)
                .ok_or("Automatic basis references an unknown local library")?;
            if snapshot.entry.spectra.is_empty() && snapshot.entry.background.is_none() {
                continue;
            }
            catalogue(&snapshot.entry.detectors)?;
            libraries.push(Candidate {
                origin: Origin::Library {
                    setup_id: id.clone(),
                },
                detectors: snapshot.entry.detectors.clone(),
                calibration: snapshot.entry.calibration.clone(),
                acquired: false,
            });
        }
        let base = controls
            .iter()
            .find(|c| c.acquired)
            .or_else(|| controls.first())
            .or_else(|| libraries.first())
            .ok_or("Automatic common calibration has no eligible base")?;
        report.base = Some(base.origin.clone());
        report.gains = report.base.clone();
        report.lasers = report.base.clone();
        report.detectors = base.detectors.clone();
        if !covers(&base.detectors, &cfg.detectors) {
            return Err(
                "Automatic common calibration base does not cover specimen detectors".into(),
            );
        }
        let mut calibration = base
            .calibration
            .clone()
            .ok_or("Automatic common calibration base has no acquisition metadata")?;
        if matches!(base.origin, Origin::Planned { .. })
            && calibration
                .gains
                .as_ref()
                .is_some_and(|m| m.values().any(|v| *v < 0.))
        {
            let library = libraries
                .first()
                .ok_or("Planned negative gains require a selected nonempty library")?;
            report.gains = Some(library.origin.clone());
            let replacement = library
                .calibration
                .as_ref()
                .ok_or("Automatic gain fallback library has no acquisition metadata")?;
            calibration.gains = replacement.gains.clone();
            calibration.origin_gains = replacement.origin_gains.clone();
            report.diagnostics.push("Planned negative gains use the first selected nonempty library; base mode and lasers are retained".into());
        }
        // Choose one real QC candidate before checking its complete own catalogue.
        let qc_candidate = if base.acquired {
            if base
                .calibration
                .as_ref()
                .is_some_and(|c| c.qc_gains.is_some())
            {
                Some(base)
            } else {
                controls.iter().find(|c| {
                    c.acquired
                        && covers(&c.detectors, &base.detectors)
                        && c.calibration.as_ref().is_some_and(|c| c.qc_gains.is_some())
                })
            }
        } else {
            None
        };
        report.qc_candidate = qc_candidate.map(|c| c.origin.clone());
        let qc_control = qc_candidate.filter(|c| {
            c.calibration
                .as_ref()
                .and_then(|c| c.qc_gains.as_ref())
                .is_some_and(|m| c.detectors.iter().all(|d| m.contains_key(d)))
        });
        if qc_candidate.is_some() && qc_control.is_none() {
            report.diagnostics.push("First real QC candidate has incomplete own detector coverage; trying selected libraries".into());
        }
        let qc_source = qc_control.or_else(|| {
            libraries.iter().find(|c| {
                c.calibration
                    .as_ref()
                    .and_then(|c| c.qc_gains.as_ref())
                    .is_some_and(|m| base.detectors.iter().all(|d| m.contains_key(d)))
            })
        });
        report.qc = qc_source.map(|c| c.origin.clone());
        if qc_source.is_some_and(|c| {
            c.calibration
                .as_ref()
                .unwrap()
                .qc_gains
                .as_ref()
                .unwrap()
                .values()
                .any(|v| !v.is_finite() || *v <= 0.)
        }) {
            return Err("Automatic common QC values must be finite and positive".into());
        }
        calibration.qc_gains = qc_source.map(|c| {
            let map = c.calibration.as_ref().unwrap().qc_gains.as_ref().unwrap();
            base.detectors.iter().map(|d| (d.clone(), map[d])).collect()
        });
        if qc_source.is_none() {
            report.diagnostics.push("No complete common QC map was selected; QC-enabled consumers require complete QC metadata".into());
        }
        calibration.validate(&base.detectors)?;
        if calibration
            .instrument_type
            .as_ref()
            .is_none_or(|s| s.trim().is_empty())
            || calibration
                .laser_powers
                .as_ref()
                .is_none_or(|m| m.is_empty())
            || calibration.gain_mode.is_none()
            || calibration.gains.is_none()
        {
            return Err("Automatic common calibration requires instrument, laser powers, gain mode and complete detector gains".into());
        }
        report.calibration = Some(calibration);
        Ok(())
    }
}
