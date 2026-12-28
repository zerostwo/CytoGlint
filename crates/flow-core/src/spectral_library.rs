//! Portable project catalog and immutable specimen-local reference snapshots.
use crate::{compensation::SpectralBasisKind, model::Channel, session::Session};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Calibration {
    pub instrument_type: Option<String>,
    pub laser_powers: Option<BTreeMap<String, f64>>,
    pub gain_mode: Option<String>,
    pub gains: Option<BTreeMap<String, f64>>,
    pub origin_gains: Option<BTreeMap<String, f64>>,
    pub qc_gains: Option<BTreeMap<String, f64>>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LibrarySpectrum {
    pub source: Channel,
    pub values: Vec<f64>,
    pub normalization: String,
    pub normalization_detector: Option<String>,
    pub emission_detector: Option<String>,
    #[serde(default)]
    pub use_qc_gain: bool,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LibraryEntry {
    pub id: String,
    pub revision: u64,
    pub title: String,
    pub role: String,
    pub material: String,
    pub detectors: Vec<String>,
    pub spectra: Vec<LibrarySpectrum>,
    pub background: Option<Vec<f64>>,
    #[serde(default)]
    pub background_use_qc_gain: bool,
    /// None preserves the legacy shared flag; Some([]) explicitly disables background QC.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_qc_families: Option<Vec<SpectralBasisKind>>,
    pub calibration: Option<Calibration>,
    pub acquired_at: Option<String>,
    pub note: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LibrarySnapshot {
    pub setup_id: String,
    pub catalog_id: Option<String>,
    pub catalog_revision: Option<u64>,
    pub entry: LibraryEntry,
}
#[derive(Clone, Debug, Serialize)]
pub struct AdaptedLibrary {
    pub detectors: Vec<String>,
    pub spectra: Vec<LibrarySpectrum>,
    pub background: Option<Vec<f64>>,
    pub diagnostics: Vec<String>,
    pub source_calibration: Option<Calibration>,
    pub target_calibration: Option<Calibration>,
    pub residual_reset_sources: Vec<String>,
}
impl Calibration {
    pub fn validate(&self, detectors: &[String]) -> Result<(), String> {
        if self
            .gain_mode
            .as_deref()
            .is_some_and(|m| !matches!(m, "linear" | "nonlinear"))
        {
            return Err("Gain mode must be linear or nonlinear".into());
        }
        for map in [&self.gains, &self.origin_gains].into_iter().flatten() {
            if map.values().any(|v| !v.is_finite() || *v <= 0.)
                || detectors.iter().any(|n| !map.contains_key(n))
            {
                return Err("Calibration maps require complete named detector coverage and finite positive values".into());
            }
        }
        // QC coverage belongs to the requested source/family, not unused detector rows.
        if self
            .qc_gains
            .as_ref()
            .is_some_and(|map| map.values().any(|v| !v.is_finite() || *v <= 0.))
        {
            return Err("QC calibration values must be finite and positive".into());
        }
        if self
            .laser_powers
            .as_ref()
            .is_some_and(|m| m.values().any(|v| !v.is_finite() || *v < 0.))
        {
            return Err("Laser powers must be finite and nonnegative".into());
        }
        Ok(())
    }
}
pub(crate) fn detector_family(name: &str) -> Option<SpectralBasisKind> {
    if name.strip_suffix("-H").is_some_and(|n| !n.is_empty()) {
        Some(SpectralBasisKind::Height)
    } else if name.strip_suffix("-A").is_some_and(|n| !n.is_empty()) {
        Some(SpectralBasisKind::Area)
    } else {
        None
    }
}
pub(crate) fn validate_qc_families(
    families: &[SpectralBasisKind],
    detectors: &[String],
) -> Result<(), String> {
    if families.iter().collect::<HashSet<_>>().len() != families.len() {
        return Err("Background QC families must be unique".into());
    }
    if !families.is_empty()
        && (detectors.iter().any(|name| detector_family(name).is_none())
            || families.iter().any(|family| {
                !detectors
                    .iter()
                    .any(|name| detector_family(name) == Some(*family))
            }))
    {
        return Err("Background QC families require matching explicit -H/-A detectors".into());
    }
    Ok(())
}
impl Calibration {
    pub(crate) fn covers_qc(&self, detectors: &[String]) -> bool {
        self.gain_mode.as_deref() == Some("linear")
            && self
                .gains
                .as_ref()
                .is_some_and(|m| detectors.iter().all(|n| m.contains_key(n)))
            && self
                .qc_gains
                .as_ref()
                .is_some_and(|m| detectors.iter().all(|n| m.contains_key(n)))
    }
}
impl LibraryEntry {
    pub(crate) fn background_uses_qc(&self, detector: &str) -> bool {
        self.background_qc_families
            .as_ref()
            .map_or(self.background_use_qc_gain, |families| {
                detector_family(detector).is_some_and(|f| families.contains(&f))
            })
    }
    pub(crate) fn qc_detectors(&self, detectors: &[String]) -> Vec<String> {
        detectors
            .iter()
            .filter(|n| {
                self.spectra.iter().any(|s| s.use_qc_gain)
                    || (self.background.is_some() && self.background_uses_qc(n))
            })
            .cloned()
            .collect()
    }
    pub fn validate(&self) -> Result<(), String> {
        if self.id.trim().is_empty() || self.title.trim().is_empty() || self.revision == 0 {
            return Err("Library ID, title and positive revision are required".into());
        }
        if !matches!(self.role.as_str(), "dye" | "unstained")
            || !matches!(self.material.as_str(), "cells" | "beads" | "unknown")
        {
            return Err("Invalid library role or material".into());
        }
        if self.detectors.is_empty()
            || self.detectors.len() > 1024
            || self.detectors.iter().any(|n| n.trim().is_empty())
            || self.detectors.iter().collect::<HashSet<_>>().len() != self.detectors.len()
        {
            return Err("Library detectors must be nonempty and unique".into());
        }
        if (self.role == "dye" && (self.spectra.len() != 1 || self.background.is_some()))
            || (self.spectra.is_empty() && self.background.is_none())
            || self.spectra.len() > 1024
        {
            return Err("Dye entries require one spectrum; unstained entries require AF spectra or background".into());
        }
        let mut names = HashSet::new();
        for s in &self.spectra {
            if s.source.name.trim().is_empty()
                || !names.insert(&s.source.name)
                || !s.source.range.is_finite()
                || s.source.range <= 0.
                || s.values.len() != self.detectors.len()
                || s.values.iter().any(|v| !v.is_finite() || *v < 0.)
                || !s.values.iter().any(|v| *v > 0.)
            {
                return Err(
                    "Library spectra require unique named finite nonnegative nonzero vectors"
                        .into(),
                );
            }
            if !matches!(s.normalization.as_str(), "peak" | "fixed")
                || s.normalization_detector
                    .as_ref()
                    .is_some_and(|n| !self.detectors.contains(n))
                || s.emission_detector
                    .as_ref()
                    .is_some_and(|n| !self.detectors.contains(n))
            {
                return Err("Invalid library normalization or emission detector".into());
            }
        }
        if self.background.as_ref().is_some_and(|b| {
            b.len() != self.detectors.len() || b.iter().any(|v| !v.is_finite() || *v < 0.)
        }) {
            return Err(
                "Library background must be finite nonnegative and detector aligned".into(),
            );
        }
        if let Some(families) = &self.background_qc_families {
            validate_qc_families(families, &self.detectors)?;
            if !families.is_empty() && self.background.is_none() {
                return Err("Background QC family override requires a background".into());
            }
        }
        if let Some(c) = &self.calibration {
            c.validate(&self.detectors)?
        }
        Ok(())
    }
    pub fn adapt(
        &self,
        detectors: &[String],
        target: Option<&Calibration>,
    ) -> Result<AdaptedLibrary, String> {
        self.validate()?;
        if detectors.is_empty() || detectors.iter().collect::<HashSet<_>>().len() != detectors.len()
        {
            return Err("Target detectors must be nonempty and unique".into());
        }
        let indices = detectors
            .iter()
            .map(|n| {
                self.detectors
                    .iter()
                    .position(|d| d == n)
                    .ok_or_else(|| format!("Library is missing target detector {n}"))
            })
            .collect::<Result<Vec<_>, _>>()?;
        if let Some(c) = target {
            c.validate(detectors)?
        }
        let legacy_qc = self.spectra.iter().any(|s| s.use_qc_gain)
            || (self.background.is_some()
                && self.background_qc_families.is_none()
                && self.background_use_qc_gain);
        if legacy_qc
            && [self.calibration.as_ref(), target]
                .into_iter()
                .flatten()
                .any(|c| {
                    c.qc_gains
                        .as_ref()
                        .is_some_and(|map| detectors.iter().any(|name| !map.contains_key(name)))
                })
        {
            return Err(
                "QC-enabled legacy references require complete named detector coverage".into(),
            );
        }
        let background_qc: Vec<_> = detectors
            .iter()
            .filter(|n| self.background.is_some() && self.background_uses_qc(n))
            .cloned()
            .collect();
        if self.background_qc_families.is_some()
            && !background_qc.is_empty()
            && (!self
                .calibration
                .as_ref()
                .is_some_and(|c| c.covers_qc(&background_qc))
                || !target.is_some_and(|c| c.covers_qc(&background_qc)))
        {
            return Err("Explicit background QC requires linear mode and complete selected-family gains and QC values".into());
        }
        let mut diagnostics = vec![];
        let mut plain = vec![1.; detectors.len()];
        let mut qc = plain.clone();
        let mut calibrated = false;
        let mut qc_available = false;
        let mut background_qc_available = false;
        match (&self.calibration, target) {
            (Some(old), Some(new)) => {
                if let (Some(a), Some(b)) = (&old.instrument_type, &new.instrument_type) {
                    if a != b {
                        return Err("Library instrument type is incompatible".into());
                    }
                } else {
                    diagnostics.push("Instrument compatibility is unknown".into())
                }
                if let (Some(a), Some(b)) = (&old.laser_powers, &new.laser_powers) {
                    if !b.is_empty()
                        && b.iter()
                            .any(|(n, v)| a.get(n).is_none_or(|x| (x - v).abs() > 0.0001))
                    {
                        return Err("Changed laser powers invalidate the library reference".into());
                    }
                } else {
                    diagnostics.push("Laser compatibility is unknown".into())
                }
                if let (Some(a), Some(b)) = (&old.gain_mode, &new.gain_mode) {
                    if a != b {
                        return Err("Changing gain mode invalidates the library reference".into());
                    }
                }
                if let (Some(a), Some(b), Some(mode), Some(_)) =
                    (&old.gains, &new.gains, &old.gain_mode, &new.gain_mode)
                {
                    calibrated = true;
                    qc_available = old.covers_qc(detectors) && new.covers_qc(detectors);
                    background_qc_available = !background_qc.is_empty()
                        && old.covers_qc(&background_qc)
                        && new.covers_qc(&background_qc);
                    for (i, n) in detectors.iter().enumerate() {
                        let x = a[n];
                        let y = b[n];
                        if (y - x).abs() > 1e-7 {
                            plain[i] = if mode == "linear" {
                                if x.abs() <= 1e-7 {
                                    1.
                                } else {
                                    y / x
                                }
                            } else {
                                10_f64.powf((y - x) / 500.)
                            };
                        }
                        if mode == "linear"
                            && old.qc_gains.as_ref().is_some_and(|m| m.contains_key(n))
                            && new.qc_gains.as_ref().is_some_and(|m| m.contains_key(n))
                        {
                            let x = x * old.qc_gains.as_ref().unwrap()[n];
                            let y = y * new.qc_gains.as_ref().unwrap()[n];
                            qc[i] = if (y - x).abs() > 1e-7 && x.abs() > 1e-7 {
                                y / x
                            } else {
                                1.
                            };
                        }
                    }
                }
            }
            _ => diagnostics.push("Instrument and laser compatibility are unknown".into()),
        }
        if !calibrated {
            diagnostics.push("Gain calibration unavailable; original numeric basis retained".into())
        }
        if (self.spectra.iter().any(|s| s.use_qc_gain) && !qc_available)
            || (!background_qc.is_empty() && !background_qc_available)
        {
            diagnostics.push("QC calibration unavailable; plain gain factors used".into())
        }
        let changed = plain
            .iter()
            .chain(if qc_available {
                qc.iter()
            } else {
                plain.iter()
            })
            .any(|v| (v - 1.).abs() >= 1e-7);
        let subset = detectors.len() != self.detectors.len();
        let mut spectra = vec![];
        for s in &self.spectra {
            if self.role == "dye"
                && s.emission_detector
                    .as_ref()
                    .is_some_and(|n| !detectors.contains(n))
            {
                diagnostics.push(format!(
                    "Dropped {}: emission detector absent",
                    s.source.name
                ));
                continue;
            }
            let factors = if s.use_qc_gain && qc_available {
                &qc
            } else {
                &plain
            };
            let mut copy = s.clone();
            copy.values = indices
                .iter()
                .enumerate()
                .map(|(i, j)| s.values[*j] * factors[i])
                .collect();
            if changed || subset {
                let fixed = if self.role == "unstained" || s.normalization == "peak" {
                    None
                } else {
                    s.normalization_detector
                        .as_ref()
                        .and_then(|n| detectors.iter().position(|d| d == n))
                };
                let k = fixed.unwrap_or_else(|| {
                    copy.values
                        .iter()
                        .enumerate()
                        .max_by(|(ia, a), (ib, b)| a.total_cmp(b).then_with(|| ib.cmp(ia)))
                        .unwrap()
                        .0
                });
                let denominator = copy.values[k];
                for v in &mut copy.values {
                    *v /= denominator;
                }
                copy.normalization_detector = Some(detectors[k].clone());
            }
            if copy.values.iter().any(|v| !v.is_finite()) {
                return Err("Library adaptation produced an invalid normalization".into());
            }
            spectra.push(copy);
        }
        let background = self.background.as_ref().map(|b| {
            indices
                .iter()
                .enumerate()
                .map(|(i, j)| {
                    b[*j]
                        * if self.background_uses_qc(&detectors[i]) && background_qc_available {
                            qc[i]
                        } else {
                            plain[i]
                        }
                })
                .collect::<Vec<_>>()
        });
        if background
            .as_ref()
            .is_some_and(|b| b.iter().any(|v| !v.is_finite()))
        {
            return Err("Library adaptation produced an invalid background".into());
        }
        Ok(AdaptedLibrary {
            detectors: detectors.to_vec(),
            residual_reset_sources: spectra.iter().map(|s| s.source.name.clone()).collect(),
            spectra,
            background,
            diagnostics,
            source_calibration: self.calibration.clone(),
            target_calibration: target.cloned(),
        })
    }
}
impl Session {
    pub(crate) fn validate_spectral_library(&self) -> Result<(), String> {
        let mut ids = HashSet::new();
        for e in &self.spectral_library {
            e.validate()?;
            if !ids.insert(&e.id)
                || self.samples.iter().any(|s| s.id == e.id)
                || self.spectral_specimens.iter().any(|g| g.id == e.id)
            {
                return Err(
                    "Library catalog IDs must be unique and not collide with workspace IDs".into(),
                );
            }
        }
        Ok(())
    }
    pub(crate) fn catalog_snapshot(
        &self,
        catalog_id: &str,
        setup_id: &str,
    ) -> Result<LibrarySnapshot, String> {
        if setup_id.trim().is_empty() {
            return Err("Local library setup ID is required".into());
        }
        let entry = self
            .spectral_library
            .iter()
            .find(|e| e.id == catalog_id)
            .ok_or("Catalog entry does not exist")?
            .clone();
        Ok(LibrarySnapshot {
            setup_id: setup_id.into(),
            catalog_id: Some(entry.id.clone()),
            catalog_revision: Some(entry.revision),
            entry,
        })
    }
    pub(crate) fn dispatch_spectral_library(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        if command == "capture_spectral_library" {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Request {
                sample_id: String,
                source_names: Vec<String>,
                detectors: Option<Vec<String>>,
                title: String,
                role: String,
                material: String,
                calibration: Option<Calibration>,
                background_gate_id: Option<String>,
                note: Option<String>,
                acquired_at: Option<String>,
                #[serde(default)]
                use_qc_gain: bool,
            }
            let req: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            let sample = self
                .samples
                .iter()
                .find(|s| s.id == req.sample_id)
                .ok_or("Capture sample does not exist")?;
            let model = sample.local_reference_model();
            if model.is_some_and(|m| !matches!(m.method.as_str(), "ls" | "wls" | "wls_event")) {
                return Err("Capture requires a spectral reference model".into());
            }
            if model.is_none()
                && (!req.source_names.is_empty()
                    || req.role != "unstained"
                    || req.background_gate_id.is_none())
            {
                return Err("Capture requires an independent local spectral reference model or explicit raw background population".into());
            }
            let outputs = model.and_then(|m| m.source_channels.as_ref());
            if req.source_names.iter().collect::<HashSet<_>>().len() != req.source_names.len() {
                return Err("Capture source names must be unique".into());
            }
            let detectors: Vec<String> = req
                .detectors
                .or_else(|| {
                    model.map(|m| {
                        m.channels
                            .iter()
                            .map(|i| sample.base_data().channels[*i].name.clone())
                            .collect()
                    })
                })
                .ok_or("Raw-only capture requires explicit detector names")?;
            let channels = detectors
                .iter()
                .map(|n| crate::auto_compensation_session::channel(sample, n))
                .collect::<Result<Vec<_>, _>>()?;
            let mut spectra = vec![];
            for name in &req.source_names {
                let model =
                    model.ok_or("Capture source requires an independent local spectral model")?;
                let outputs = outputs.ok_or("Capture requires named source outputs")?;
                let col = outputs
                    .iter()
                    .position(|s| &s.name == name)
                    .ok_or("Capture source is absent from the independent local model")?;
                let rows = channels
                    .iter()
                    .map(|i| {
                        model
                            .channels
                            .iter()
                            .position(|j| j == i)
                            .ok_or("Capture detector is absent from local model")
                    })
                    .collect::<Result<Vec<_>, _>>()?;
                let recorded = sample.reference_spectra.as_ref().and_then(|p| {
                    p.report
                        .get(if req.role == "unstained" {
                            "autofluorescence"
                        } else {
                            "controls"
                        })
                        .and_then(Value::as_array)
                        .and_then(|rows| {
                            rows.iter()
                                .find(|r| r["source"]["name"] == *name)
                                .and_then(|r| r["estimate"]["normalize_detector"].as_u64())
                        })
                        .and_then(|i| p.input.detectors.get(i as usize))
                        .cloned()
                });
                spectra.push(LibrarySpectrum {
                    source: outputs[col].clone(),
                    values: rows.iter().map(|r| model.matrix[*r][col]).collect(),
                    normalization: if req.role == "dye" && sample.reference_spectra.as_ref().is_some_and(|p|p.input.controls.iter().any(|c|c.source.name==*name&&matches!(c.normalization,crate::reference_spectra_session::ReferenceNormalization::Detector{..}))) {
                        "fixed"
                    } else {
                        "peak"
                    }
                    .into(),
                    normalization_detector: recorded,
                    emission_detector: None,
                    use_qc_gain: req.use_qc_gain,
                });
            }
            let background = if let Some(gate) = &req.background_gate_id {
                if req.role != "unstained" {
                    return Err("Only unstained library entries can capture background".into());
                }
                let mask = crate::auto_compensation_session::raw_population_allow_empty(
                    sample,
                    gate,
                    sample.compensation_state.as_ref(),
                )?;
                let columns: Vec<Vec<f32>> = channels
                    .iter()
                    .map(|i| {
                        sample.base_data().columns[*i]
                            .iter()
                            .zip(&mask)
                            .filter_map(|(v, keep)| keep.then_some(*v))
                            .collect()
                    })
                    .collect();
                let fit = crate::background_spectrum::calculate_background_spectrum(
                    &columns,
                    crate::auto_compensation::CenterMethod::Median,
                )?;
                if !fit.valid {
                    return Err("Capture background population is invalid".into());
                }
                Some(fit.clipped_values)
            } else if req.role == "unstained" {
                model
                    .and_then(|m| m.spectral_background.as_ref().map(|b| (m, b)))
                    .map(|(m, b)| {
                        channels
                            .iter()
                            .map(|i| {
                                m.channels
                                    .iter()
                                    .position(|j| j == i)
                                    .map(|row| b.detector_values[row])
                                    .ok_or("Background detector absent from local model")
                            })
                            .collect::<Result<Vec<_>, _>>()
                    })
                    .transpose()?
            } else {
                None
            };
            let mut next = self.next_id;
            let id = loop {
                next = next.wrapping_add(1);
                let id = format!("library-{next}");
                if !self.identity_in_use(&id) {
                    break id;
                }
            };
            let entry = LibraryEntry {
                id,
                revision: 1,
                title: req.title,
                role: req.role,
                material: req.material,
                detectors,
                spectra,
                background,
                background_use_qc_gain: req.use_qc_gain,
                background_qc_families: None,
                calibration: req.calibration,
                acquired_at: req.acquired_at,
                note: req.note,
            };
            entry.validate()?;
            let mut catalog = self.spectral_library.clone();
            catalog.push(entry);
            self.apply_compensation_metadata(
                &[],
                true,
                &self.spectral_specimens.clone(),
                &catalog,
            )?;
            self.next_id = next;
            return self.view();
        }
        if command == "export_spectral_library" {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Request {
                ids: Option<Vec<String>>,
            }
            let req: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            if req.ids.as_ref().is_some_and(|ids| {
                ids.iter()
                    .any(|id| !self.spectral_library.iter().any(|e| &e.id == id))
            }) {
                return Err("Export contains unknown catalog IDs".into());
            }
            let entries: Vec<_> = self
                .spectral_library
                .iter()
                .filter(|e| req.ids.as_ref().is_none_or(|ids| ids.contains(&e.id)))
                .collect();
            return Ok(
                json!({"format":"flowforge-spectral-library","version":1,"entries":entries}),
            );
        }
        if command == "preview_spectral_library" {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Request {
                entry: Option<LibraryEntry>,
                catalog_id: Option<String>,
                id: Option<String>,
                setup_id: Option<String>,
                detectors: Option<Vec<String>>,
                target_calibration: Option<Calibration>,
            }
            let req: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            let group = req
                .id
                .as_ref()
                .map(|id| {
                    self.spectral_specimens
                        .iter()
                        .find(|g| &g.id == id)
                        .ok_or("Specimen does not exist")
                })
                .transpose()?;
            let entry = if let Some(e) = req.entry {
                e
            } else if let Some(id) = req.catalog_id {
                self.spectral_library
                    .iter()
                    .find(|e| e.id == id)
                    .ok_or("Catalog entry does not exist")?
                    .clone()
            } else {
                group
                    .ok_or("Preview requires an entry or specimen")?
                    .config
                    .local_library
                    .iter()
                    .find(|l| Some(&l.setup_id) == req.setup_id.as_ref())
                    .ok_or("Local library snapshot does not exist")?
                    .entry
                    .clone()
            };
            let detectors = req
                .detectors
                .as_ref()
                .or_else(|| group.map(|g| &g.config.detectors))
                .unwrap_or(&entry.detectors);
            let effective_group = group
                .map(|g| self.effective_common_calibration(&g.config))
                .transpose()?;
            let target = req.target_calibration.as_ref().or_else(|| {
                effective_group
                    .as_ref()
                    .and_then(|c| c.target_calibration.as_ref())
            });
            return serde_json::to_value(entry.adapt(detectors, target)?)
                .map_err(|e| e.to_string());
        }
        if matches!(
            command,
            "import_specimen_library" | "replace_specimen_library" | "remove_specimen_library"
        ) {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Request {
                id: String,
                setup_id: String,
                catalog_id: Option<String>,
            }
            let req: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            let mut config = self
                .spectral_specimens
                .iter()
                .find(|g| g.id == req.id)
                .ok_or("Specimen does not exist")?
                .config
                .clone();
            if config.native_projection.is_some() && command != "remove_specimen_library" {
                return Err("Native spectral library import or replacement requires exact saved acquisition metadata".into());
            }
            let exists = config
                .local_library
                .iter()
                .any(|l| l.setup_id == req.setup_id);
            if command == "import_specimen_library" && exists {
                return Err("Local library setup ID already exists".into());
            }
            if command != "import_specimen_library" && !exists {
                return Err("Local library snapshot does not exist".into());
            }
            let mut removed_sources = Vec::new();
            if command == "remove_specimen_library" {
                removed_sources = crate::spectral_library_removal::remove_local_library(
                    &mut config,
                    &req.setup_id,
                )?;
            } else {
                let snapshot = self.catalog_snapshot(
                    req.catalog_id.as_deref().ok_or("Catalog ID is required")?,
                    &req.setup_id,
                )?;
                if let Some(position) = config
                    .local_library
                    .iter()
                    .position(|l| l.setup_id == req.setup_id)
                {
                    // Defaults use stored order; replacement must not silently change precedence.
                    config.local_library[position] = snapshot;
                } else {
                    config.local_library.push(snapshot);
                }
            }
            let mut native_residuals = None;
            if command == "remove_specimen_library"
                && config
                    .native_projection
                    .as_ref()
                    .and_then(|n| n.rebuild.as_ref())
                    .and_then(|r| r.source_registry.as_ref())
                    .is_some_and(|r| !r.controls.is_empty())
            {
                let old = self
                    .spectral_specimens
                    .iter()
                    .find(|g| g.id == req.id)
                    .unwrap();
                let registry = old
                    .config
                    .native_projection
                    .as_ref()
                    .unwrap()
                    .rebuild
                    .as_ref()
                    .unwrap()
                    .source_registry
                    .as_ref()
                    .unwrap();
                let deleted = registry
                    .libraries
                    .iter()
                    .find(|l| l.sources.values().any(|id| id == &req.setup_id))
                    .ok_or("Native source dialog library row is missing")?;
                // Native deletion reads the first same-dye row of the OLD
                // dialog list. Only a selected library with a control fallback
                // replaces the dialog's residual columns.
                let fallback = deleted
                    .selected
                    .then(|| {
                        registry.sample_order.iter().find_map(|id| {
                            registry
                                .controls
                                .iter()
                                .find(|c| &c.sample_id == id && c.dye == deleted.dye)
                        })
                    })
                    .flatten();
                let actions: Vec<_> = fallback
                    .into_iter()
                    .map(
                        |c| crate::spectral_native_selection::NativeSourceAction::MainSource {
                            selection: crate::spectral_specimen::SourceSelection::Control {
                                sample_id: c.sample_id.clone(),
                            },
                            checked: true,
                        },
                    )
                    .collect();
                let (changes, owner) = self.native_dialog_residuals(old, &config, &actions)?;
                config.native_projection.as_mut().unwrap().owner_residual = Some(owner);
                native_residuals = Some(changes);
            }
            let mut value = serde_json::to_value(config).map_err(|e| e.to_string())?;
            value["id"] = json!(req.id);
            if command == "remove_specimen_library" {
                let mut staged = self.clone();
                if let Some(residuals) = &native_residuals {
                    staged.apply_rebuilt_native_source_dialog(value, residuals)?;
                } else {
                    staged.apply_rebuilt_native_library_removal(value)?;
                }
                crate::spectral_library_removal::cleanup_native_plots(
                    &mut staged,
                    self,
                    &req.id,
                    &removed_sources,
                )?;
                let view = staged.view()?;
                *self = staged;
                return Ok(view);
            }
            return self.dispatch_spectral_specimen("configure_spectral_specimen", value);
        }
        let mut catalog = self.spectral_library.clone();
        match command {
            "save_spectral_library_entry" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct Request {
                    entry: LibraryEntry,
                }
                let req: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
                req.entry.validate()?;
                if let Some(old) = catalog.iter().find(|e| e.id == req.entry.id) {
                    if req.entry.revision <= old.revision {
                        return Err("Catalog replacement revision must increase".into());
                    }
                }
                catalog.retain(|e| e.id != req.entry.id);
                catalog.push(req.entry);
            }
            "import_spectral_library" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct Portable {
                    format: String,
                    version: u32,
                    entries: Vec<LibraryEntry>,
                }
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct Request {
                    library: Portable,
                }
                let req: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
                if req.library.format != "flowforge-spectral-library" || req.library.version != 1 {
                    return Err("Unsupported spectral library format".into());
                }
                let mut ids = HashSet::new();
                for e in req.library.entries {
                    e.validate()?;
                    if !ids.insert(e.id.clone()) {
                        return Err("Imported catalog has duplicate IDs".into());
                    }
                    if let Some(old) = catalog.iter().find(|old| old.id == e.id) {
                        if old == &e {
                            continue;
                        }
                        if e.revision <= old.revision {
                            return Err("Catalog replacement revision must increase".into());
                        }
                    }
                    catalog.retain(|old| old.id != e.id);
                    catalog.push(e);
                }
            }
            "remove_spectral_library_entry" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct Request {
                    id: String,
                }
                let req: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
                if !catalog.iter().any(|e| e.id == req.id) {
                    return Err("Catalog entry does not exist".into());
                }
                catalog.retain(|e| e.id != req.id);
            }
            _ => return Err("Unknown spectral library command".into()),
        }
        self.apply_compensation_metadata(&[], true, &self.spectral_specimens.clone(), &catalog)?;
        self.view()
    }
}
