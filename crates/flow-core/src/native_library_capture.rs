//! Prepare source-owned live native references for a reviewed library write.
//! This is read-only: it never adapts to a recipient, applies compensation or
//! writes the user catalog. Native catalog metadata matching remains separate.
use crate::{
    native_copied_calibration::inventory::{NativeSetupIdentity, NativeSetupRow},
    native_library::{NativeLibraryOrigin, NativeLibraryRecord, NativeLibrarySpecimenOrigin},
    ncf_acquisition_calibration::NcfAcquisitionCalibration,
    ncf_saved_state::SavedField,
    ncf_spectral::{SavedReferencePulse, SavedReferenceSpectra},
    ncf_spectral_transition::{validate_gains, SavedGainTarget},
    session::{Sample, Session},
    spectral_native_projection::NativeSpectralRebuildContext,
    spectral_specimen::SpecimenConfig,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeLibraryCaptureRequest {
    pub specimen_id: String,
    #[serde(default)]
    pub sample_id: Option<String>,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeSampleLibraryCaptureRequest {
    pub sample_id: String,
}
#[derive(Debug, Serialize)]
pub struct NativeLibraryCaptureScope {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub specimen_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sample_id: Option<String>,
    pub name: String,
}
#[derive(Debug, Serialize)]
pub struct NativeLibraryCaptureUnavailable {
    pub source_key: String,
    pub reason: String,
}
#[derive(Debug, Serialize)]
pub struct NativeLibraryCapture {
    pub entries: Vec<NativeLibraryRecord>,
    pub unavailable: Vec<NativeLibraryCaptureUnavailable>,
    pub scope: NativeLibraryCaptureScope,
    pub limitations: Vec<String>,
}

fn map(
    field: &SavedField<BTreeMap<String, f64>>,
    name: &str,
) -> Result<Option<BTreeMap<String, f64>>, String> {
    match field {
        SavedField::Decoded { value } => Ok(Some(value.clone())),
        SavedField::Null => Ok(None),
        _ => Err(format!("Native library preparation requires known {name}")),
    }
}
fn qc(pulse: Option<&SavedReferencePulse>) -> Result<Option<BTreeMap<String, f64>>, String> {
    match pulse {
        Some(pulse) => map(
            &pulse.channel_parameter_qc_gain_coefficients,
            "source QC coefficients",
        ),
        None => Ok(None),
    }
}
/// Library setup rows restore their original gain frame only when the maps
/// differ. Equal maps do not force a mode change or touch QC/laser metadata.
fn restore_origin(refs: &SavedReferenceSpectra) -> Result<SavedReferenceSpectra, String> {
    let current = map(&refs.calibration.channel_gains, "current gains")?
        .ok_or("Native library original-gain restoration requires non-null current gains")?;
    let origin = map(&refs.calibration.origin_channel_gains, "original gains")?
        .ok_or("Native library original-gain restoration requires non-null original gains")?;
    if current == origin {
        return Ok(refs.clone());
    }
    Ok(validate_gains(
        refs,
        &SavedGainTarget {
            linear_gain: true,
            channel_gains: Some(origin),
            height_qc: qc(refs.height.as_ref())?,
            area_qc: qc(refs.area.as_ref())?,
        },
    )?
    .references)
}
pub(crate) fn nonempty(refs: &SavedReferenceSpectra, unstained: bool) -> bool {
    [&refs.height, &refs.area].into_iter().flatten().any(|p| {
        (!p.channels.is_empty()
            && !p.channel_parameters.is_empty()
            && p.spectra.iter().any(|s| {
                s.dye.as_ref().is_some_and(|s| !s.is_empty())
                    && s.parameter.as_ref().is_some_and(|s| !s.is_empty())
                    && s.values.as_ref().is_some_and(|v| !v.is_empty())
            }))
            || (unstained
                && p.backgrounds.iter().any(|s| {
                    [&s.name, &s.parameter, &s.unstained_owner]
                        .into_iter()
                        .all(|s| s.as_ref().is_some_and(|s| !s.is_empty()))
                        && s.values.as_ref().is_some_and(|v| !v.is_empty())
                }))
    })
}
pub(crate) fn pending(sample: &Sample) -> bool {
    sample
        .spectral_control
        .as_ref()
        .and_then(|c| c.native_reference_pending.as_ref())
        .is_some_and(|p| p.has_reference_work())
        || sample
            .reference_spectra
            .as_ref()
            .is_some_and(|r| r.needs_update)
        || sample.spectral_control.as_ref().is_some_and(|c| {
            c.needs_update
                && (!c.manual_unmix_required
                    || c.pending_model.is_some()
                    || (c.status == crate::auto_compensation_live::FitStatus::Invalid
                        && !c.empty_result)
                    || (c.empty_result && sample.compensation_state.is_some()))
        })
}
fn source_allowed(sample: &Sample) -> Result<(), String> {
    if pending(sample) {
        return Err("Native Add to Library requires control update or validation first".into());
    }
    if sample
        .compensation_state
        .as_ref()
        .is_some_and(|m| m.method == "compensation")
    {
        return Err("Native Add to Library is unavailable in compensation-matrix mode".into());
    }
    if sample.original.events() == 0 {
        return Ok(());
    }
    let snapshot: Value = serde_json::from_str(
        sample
            .original
            .metadata
            .get("$FLOWFORGE_NCF_SNAPSHOT")
            .ok_or("Native Add to Library acquisition provenance is unavailable")?,
    )
    .map_err(|e| e.to_string())?;
    let acquisition: SavedField<NcfAcquisitionCalibration> =
        serde_json::from_value(snapshot["saved_acquisition_calibration"].clone())
            .map_err(|_| "Native Add to Library acquisition provenance is unavailable")?;
    let SavedField::Decoded { value: acquisition } = acquisition else {
        return Err("Native Add to Library acquisition provenance is unavailable".into());
    };
    let SavedField::Decoded { value: channels } = acquisition.channels else {
        return Err("Native Add to Library channel provenance is unavailable".into());
    };
    match channels.third_party {
        SavedField::Missing | SavedField::Decoded { value: false } => Ok(()),
        SavedField::Decoded { value: true } => {
            Err("Native Add to Library is unavailable for third-party data".into())
        }
        _ => Err("Native Add to Library third-party acquisition flag is unavailable".into()),
    }
}

/// Overlay source-local accepted coefficients while retaining signed archived
/// cells whose nonnegative numerical interpretation has not changed.
fn overlay(
    refs: &mut SavedReferenceSpectra,
    source: &str,
    detectors: &[String],
    values: &[f64],
) -> Result<(), String> {
    if detectors.len() != values.len() || values.iter().any(|v| !v.is_finite()) {
        return Err("Native library source coefficients are invalid".into());
    }
    let mut found = false;
    for pulse in [&mut refs.height, &mut refs.area].into_iter().flatten() {
        for row in pulse
            .spectra
            .iter_mut()
            .filter(|s| s.parameter.as_deref() == Some(source))
        {
            if found {
                return Err("Native library source parameter is ambiguous".into());
            }
            found = true;
            let cells = row
                .values
                .as_mut()
                .ok_or("Native library source coefficients are unavailable")?;
            if cells.len() != pulse.channel_parameters.len() {
                return Err("Native library source detector dimensions differ".into());
            }
            for (name, value) in detectors.iter().zip(values) {
                // Paired H/A matrices include structural cross-family zeros.
                if let Some(i) = pulse.channel_parameters.iter().position(|p| p == name) {
                    if *value != cells[i].max(0.) {
                        cells[i] = *value;
                    }
                } else if *value != 0. {
                    return Err(
                        "Native library source has nonzero coefficients outside its saved pulse"
                            .into(),
                    );
                }
            }
        }
    }
    if !found {
        return Err("Native library source parameter is absent from saved references".into());
    }
    Ok(())
}
fn control_refs(
    sample: &Sample,
    refs: &SavedReferenceSpectra,
) -> Result<SavedReferenceSpectra, String> {
    let mut out = refs.clone();
    let state = sample
        .spectral_control
        .as_ref()
        .ok_or("Native library source is not a live control")?;
    let Some(model) = state.source_model.as_ref() else {
        // An unstained source may contain only detector background and no AF
        // output, so a missing source model is not necessarily an empty row.
        if [&refs.height, &refs.area]
            .into_iter()
            .flatten()
            .all(|p| p.spectra.is_empty())
        {
            return Ok(out);
        }
        return Err("Native library control source model is unavailable".into());
    };
    model.validate(sample.original.channels.len())?;
    let detectors = model
        .channels
        .iter()
        .map(|i| sample.original.channels[*i].name.clone())
        .collect::<Vec<_>>();
    for (col, source) in model
        .source_channels
        .as_ref()
        .ok_or("Native library control source identities are unavailable")?
        .iter()
        .enumerate()
    {
        let values = model.matrix.iter().map(|r| r[col]).collect::<Vec<_>>();
        overlay(&mut out, &source.name, &detectors, &values)?;
    }
    Ok(out)
}
fn library_refs(
    config: &SpecimenConfig,
    ids: &BTreeMap<String, String>,
) -> Result<SavedReferenceSpectra, String> {
    let native = config.native_projection.as_ref().unwrap();
    let mut out = None;
    for id in ids.values().collect::<BTreeSet<_>>() {
        let refs = native
            .libraries
            .get(id)
            .ok_or("Native library setup reference is unavailable")?;
        match &out {
            Some(first)
                if serde_json::to_vec(first).map_err(|e| e.to_string())?
                    != serde_json::to_vec(refs).map_err(|e| e.to_string())? =>
            {
                return Err("Native library setup pulse snapshots disagree".into());
            }
            None => out = Some(refs.clone()),
            _ => {}
        }
    }
    let mut out = out.ok_or("Native library setup has no pulse snapshots")?;
    for (source, id) in ids {
        let entry = &config
            .local_library
            .iter()
            .find(|l| &l.setup_id == id)
            .ok_or("Native library setup numerical source is unavailable")?
            .entry;
        let row = entry
            .spectra
            .iter()
            .find(|s| &s.source.name == source)
            .ok_or("Native library setup numerical source is unavailable")?;
        overlay(&mut out, source, &entry.detectors, &row.values)?;
    }
    restore_origin(&out)
}
#[allow(clippy::too_many_arguments)]
fn record(
    sample: Option<&Sample>,
    context: &NativeSpectralRebuildContext,
    key: &str,
    identity: NativeSetupIdentity,
    dye: String,
    source_name: String,
    unstained: bool,
    reference: SavedReferenceSpectra,
    scope_name: &str,
    specimen_id: &str,
    direct_sample: bool,
) -> Result<NativeLibraryRecord, String> {
    if !nonempty(&reference, unstained) {
        return Err("Native Add to Library source has no nonempty reference spectra".into());
    }
    let mut record = NativeLibraryRecord {
        id: "pending".into(),
        revision: 1,
        title: format!("{scope_name} / {source_name}"),
        dye,
        source_name,
        is_unstained: unstained,
        reference,
        emission: context
            .setup_emissions
            .as_ref()
            .and_then(|m| m.get(key))
            .cloned()
            .unwrap_or(SavedField::Missing),
        instrument: SavedField::Missing,
        import_instrument: context
            .setup_import_instruments
            .as_ref()
            .and_then(|m| m.get(key))
            .cloned(),
        catalog: context
            .setup_library_metadata
            .as_ref()
            .and_then(|m| m.get(key))
            .cloned()
            .map(|mut source| {
                if let SavedField::Decoded { value } = &mut source {
                    if let Some(sample) = sample {
                        // Native extraction reads the current SampleName, not
                        // the original SQL name retained in the source context.
                        value.source_name = SavedField::Decoded {
                            value: sample.original.name.clone(),
                        };
                    }
                    if unstained && !direct_sample {
                        value.source_name = SavedField::Null;
                    }
                    if unstained && direct_sample {
                        value.display_name = SavedField::Decoded {
                            value: String::new(),
                        };
                        value.marker = SavedField::Decoded {
                            value: String::new(),
                        };
                    }
                    if matches!(&identity, NativeSetupIdentity::Control { .. }) {
                        if let SavedField::Decoded { value: note } = &mut value.note {
                            *note = note
                                .split(['\r', '\n'])
                                .filter(|line| !line.is_empty())
                                .collect::<Vec<_>>()
                                .join(" ");
                        } else if matches!(value.note, SavedField::Null) {
                            value.note = SavedField::Decoded {
                                value: String::new(),
                            };
                        }
                    } else if matches!(value.note, SavedField::Null) {
                        value.note = SavedField::Decoded {
                            value: String::new(),
                        };
                    }
                }
                crate::native_library::NativeLibraryCatalogMetadata {
                    source,
                    is_standard: false,
                    created_at: None,
                    serial_number: None,
                }
            }),
        origin: NativeLibraryOrigin {
            sample_id: sample.map(|s| s.id.clone()),
            sample_name: sample.map(|s| s.original.name.clone()),
            identity,
            specimen: sample.is_none().then(|| NativeLibrarySpecimenOrigin {
                specimen_id: specimen_id.into(),
                name: scope_name.into(),
            }),
            owner_acquisition: sample.and_then(|s| s.native_acquisition.clone()),
        },
    };
    record.id = format!(
        "native-{:x}",
        Sha256::digest(serde_json::to_vec(&record).map_err(|e| e.to_string())?)
    );
    record.validate()?;
    Ok(record)
}

/// The native non-control helper reads persisted SpectralSetupItems directly.
/// Its catalog constructor leaves acquisition time and control type at CLR
/// defaults; copying their donor metadata here would change duplicate matching.
fn stored_sample_record(
    sample: &Sample,
    row: &NativeSetupRow,
) -> Result<NativeLibraryRecord, String> {
    use crate::ncf_import_instrument::SavedImportInstrumentContext;
    use crate::ncf_library_metadata::NativeLibraryTimestamp;
    let lite = match &row.import_instrument {
        Some(SavedField::Decoded { value }) => match &value.lite {
            SavedField::Decoded { .. } | SavedField::Null => value.lite.clone(),
            _ => {
                return Err(
                    "Native sample Add to Library stored Lite instrument is unavailable".into(),
                )
            }
        },
        _ => {
            return Err("Native sample Add to Library stored Lite instrument is unavailable".into())
        }
    };
    let serial_number = match &lite {
        SavedField::Decoded { value } => value.serial_number.clone(),
        SavedField::Null => SavedField::Null,
        _ => unreachable!("stored Lite evidence was checked above"),
    };
    // GetSampleLibraryItems assigns the recipient's Full instrument separately
    // from the setup donor's Lite instrument. Never reuse the donor Full value.
    let owner_context = sample
        .original
        .metadata
        .get("$FLOWFORGE_NCF_SNAPSHOT")
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .and_then(|snapshot| {
            snapshot
                .pointer("/saved_effective_acquisition/value/context/import_instrument")
                .cloned()
        })
        .and_then(|value| {
            serde_json::from_value::<SavedField<SavedImportInstrumentContext>>(value).ok()
        });
    let full = match owner_context {
        Some(SavedField::Decoded { value }) => value.full,
        _ => SavedField::Invalid {
            error: "Native sample Add to Library owner Full instrument is unavailable".into(),
        },
    };
    let mut source = match &row.library_metadata {
        Some(SavedField::Decoded { value }) => value.clone(),
        _ => return Err("Native sample Add to Library setup metadata is unavailable".into()),
    };
    source.acquisition_time = SavedField::Decoded {
        value: NativeLibraryTimestamp::from_nrbf(0)?,
    };
    source.control_type = SavedField::Decoded { value: 0 };
    let mut record = NativeLibraryRecord {
        id: "pending".into(),
        revision: 1,
        title: format!("{} / {}", sample.original.name, row.source_name),
        dye: row.dye.clone(),
        source_name: row.source_name.clone(),
        is_unstained: row.is_unstained,
        reference: row.reference.clone(),
        emission: row.emission.clone(),
        instrument: SavedField::Missing,
        import_instrument: Some(SavedField::Decoded {
            value: SavedImportInstrumentContext { full, lite },
        }),
        catalog: Some(crate::native_library::NativeLibraryCatalogMetadata {
            source: SavedField::Decoded { value: source },
            is_standard: false,
            created_at: None,
            serial_number: Some(serial_number),
        }),
        origin: NativeLibraryOrigin {
            sample_id: Some(sample.id.clone()),
            sample_name: Some(sample.original.name.clone()),
            identity: row.identity.clone(),
            specimen: None,
            owner_acquisition: sample.native_acquisition.clone(),
        },
    };
    record.id = format!(
        "native-{:x}",
        Sha256::digest(serde_json::to_vec(&record).map_err(|e| e.to_string())?)
    );
    record.validate()?;
    Ok(record)
}

impl Session {
    /// Extraction helper parity does not imply original native menu eligibility.
    /// That menu additionally requires a parent auto-unmix control setup binding.
    pub fn native_sample_add_to_library_candidates(
        &self,
        request: NativeSampleLibraryCaptureRequest,
    ) -> Result<NativeLibraryCapture, String> {
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == request.sample_id)
            .ok_or("Native sample Add to Library requires an existing sample")?;
        let control_owner = self.experiment_hierarchy.as_ref().is_some_and(|h| {
            h.nodes
                .iter()
                .any(|node| node.control.is_some() && node.sample_ids.contains(&sample.id))
        });
        if sample.compensation_control || sample.spectral_control.is_some() || control_owner {
            return Err("Native controls require the specimen-owned Add to Library route".into());
        }
        let mut report = NativeLibraryCapture {
            entries: vec![], unavailable: vec![],
            scope: NativeLibraryCaptureScope { specimen_id: None, sample_id: Some(sample.id.clone()), name: sample.original.name.clone() },
            limitations: vec![
                "Stored-sample extraction follows the native helper; original menu eligibility additionally requires a parent auto-unmix control setup binding.".into(),
                "Preparation is read-only and preserves stored setup order, signed references, gains and QC without source-editor adaptation.".into(),
                "The native non-control catalog constructor defaults acquisition time and control type; original donor metadata remains in the project inventory.".into(),
            ],
        };
        let result = (|| {
            if sample.original.events() == 0 {
                return Err("Native sample Add to Library requires acquired data".into());
            }
            source_allowed(sample)?;
            let rows = sample
                .compensation_palette
                .as_ref()
                .and_then(|p| p.frozen.as_ref())
                .and_then(|f| f.native_calibration.as_ref())
                .and_then(|c| c.setup_inventory.as_ref())
                .ok_or("Native sample Add to Library requires complete stored setup inventory")?;
            Ok(rows)
        })();
        match result {
            Err(reason) => report.unavailable.push(NativeLibraryCaptureUnavailable {
                source_key: format!("sample:{}", sample.id),
                reason,
            }),
            Ok(rows) => {
                for row in rows {
                    match stored_sample_record(sample, row) {
                        Ok(record) => report.entries.push(record),
                        Err(reason) => report.unavailable.push(NativeLibraryCaptureUnavailable {
                            source_key: row.identity.key(),
                            reason,
                        }),
                    }
                }
            }
        }
        crate::native_library::validate_entries(&report.entries)?;
        Ok(report)
    }

    pub fn native_add_to_library_candidates(
        &self,
        request: NativeLibraryCaptureRequest,
    ) -> Result<NativeLibraryCapture, String> {
        let group = self
            .spectral_specimens
            .iter()
            .find(|g| g.id == request.specimen_id)
            .ok_or("Native Add to Library requires an existing spectral control specimen")?;
        let config = &group.config;
        let native = config
            .native_projection
            .as_ref()
            .ok_or("Native Add to Library requires a source-owned native control specimen")?;
        let context = native
            .rebuild
            .as_ref()
            .ok_or("Native Add to Library source context is unavailable")?;
        let order = context
            .setup_control_order
            .as_ref()
            .ok_or("Native Add to Library original setup order is unavailable")?;
        let registry = context
            .source_registry
            .as_ref()
            .ok_or("Native Add to Library source registry is unavailable")?;
        if request
            .sample_id
            .as_ref()
            .is_some_and(|id| !order.contains(id))
        {
            return Err(
                "Native Add to Library sample must be an owned control of this specimen".into(),
            );
        }
        let group_name = self.experiment_hierarchy.as_ref().and_then(|h| h.nodes.iter().find(|n| matches!(&n.control,
            Some(crate::experiment_hierarchy::ControlBinding::Spectral { specimen_id }) if specimen_id == &group.id)))
            .map_or(group.id.clone(), |n| n.name.clone());
        let name = request
            .sample_id
            .as_ref()
            .and_then(|id| self.samples.iter().find(|s| &s.id == id))
            .map_or(group_name, |s| s.original.name.clone());
        let mut report = NativeLibraryCapture { entries: vec![], unavailable: vec![], scope: NativeLibraryCaptureScope {
            specimen_id: Some(request.specimen_id), sample_id: request.sample_id, name,
        }, limitations: vec![
            "Preparation is read-only. Original-gain restoration affects the candidate snapshot, not the live specimen or library setup.".into(),
            "Gain-map equality uses retained keys and values; original dictionary iteration order is unavailable.".into(),
        ] };
        let scope_ids: Vec<_> = order
            .iter()
            .filter(|id| {
                report
                    .scope
                    .sample_id
                    .as_ref()
                    .is_none_or(|target| target == *id)
            })
            .collect();
        // Native specimen-level eligibility fails if any owned sample still
        // needs reference update/validation or contains acquired third-party data.
        let owned_ids = self.experiment_hierarchy.as_ref().and_then(|h| h.nodes.iter().find(|n| matches!(&n.control,
            Some(crate::experiment_hierarchy::ControlBinding::Spectral { specimen_id }) if specimen_id == &group.id)))
            .map(|n| &n.sample_ids).unwrap_or(&registry.sample_order);
        let eligibility_ids: Vec<_> = if let Some(id) = &report.scope.sample_id {
            vec![id]
        } else {
            owned_ids.iter().collect()
        };
        for id in eligibility_ids {
            let sample = self
                .samples
                .iter()
                .find(|s| &s.id == id)
                .ok_or("Native Add to Library owned control is missing")?;
            if let Err(reason) = source_allowed(sample) {
                report.unavailable.push(NativeLibraryCaptureUnavailable {
                    source_key: format!("control:{id}"),
                    reason,
                });
            }
        }
        if !report.unavailable.is_empty() {
            return Ok(report);
        }
        if let Some(reason) = &context.setup_inventory_unavailable {
            report.unavailable.push(NativeLibraryCaptureUnavailable {
                source_key: format!("specimen:{}", group.id),
                reason: reason.clone(),
            });
        }
        for id in scope_ids {
            let key = format!("control:{id}");
            let result = (|| {
                let sample = self
                    .samples
                    .iter()
                    .find(|s| &s.id == id)
                    .ok_or("Native Add to Library owned control is missing")?;
                if sample.original.events() == 0 {
                    return Err("Native Add to Library requires acquired control data".into());
                }
                let dye = registry.controls.iter().find(|c| &c.sample_id == id);
                let unstained = native.af_profile.as_ref().and_then(|a| a.control(id));
                let (dye, fallback, is_unstained) = match (dye, unstained) {
                    (Some(row), None) => (row.dye.clone(), row.source_name.clone(), false),
                    (None, Some(row)) => (row.name.clone(), row.name.clone(), true),
                    _ => return Err("Native Add to Library control identity is ambiguous".into()),
                };
                let source_name = context
                    .setup_source_names
                    .as_ref()
                    .and_then(|m| m.get(&key))
                    .cloned()
                    .unwrap_or(fallback);
                let refs = native
                    .sources
                    .get(id)
                    .ok_or("Native control source references are unavailable")?;
                record(
                    Some(sample),
                    context,
                    &key,
                    NativeSetupIdentity::Control {
                        sample_id: id.clone(),
                    },
                    dye,
                    source_name,
                    is_unstained,
                    control_refs(sample, refs)?,
                    &report.scope.name,
                    &group.id,
                    report.scope.sample_id.is_some(),
                )
            })();
            match result {
                Ok(row) => report.entries.push(row),
                Err(reason) => report.unavailable.push(NativeLibraryCaptureUnavailable {
                    source_key: key,
                    reason,
                }),
            }
        }
        if report.scope.sample_id.is_none() {
            for id in &context.library_order {
                let key = format!("library:{id}");
                let result = (|| {
                    let row = registry
                        .libraries
                        .iter()
                        .find(|l| &l.group_id == id)
                        .ok_or("Native Add to Library setup identity is unavailable")?;
                    let source_name = context
                        .setup_source_names
                        .as_ref()
                        .and_then(|m| m.get(&key))
                        .cloned()
                        .unwrap_or_else(|| row.source_name.clone());
                    record(
                        None,
                        context,
                        &key,
                        NativeSetupIdentity::Library {
                            group_id: id.clone(),
                        },
                        row.dye.clone(),
                        source_name,
                        false,
                        library_refs(config, &row.sources)?,
                        &report.scope.name,
                        &group.id,
                        false,
                    )
                })();
                match result {
                    Ok(row) => report.entries.push(row),
                    Err(reason) => report.unavailable.push(NativeLibraryCaptureUnavailable {
                        source_key: key,
                        reason,
                    }),
                }
            }
        }
        crate::native_library::validate_entries(&report.entries)?;
        Ok(report)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn saved<T>(value: T) -> SavedField<T> {
        SavedField::Decoded { value }
    }
    pub(super) fn refs() -> SavedReferenceSpectra {
        let pulse = |suffix: &str, values: Vec<f64>, normalize: &str| {
            json!({
                "channel_parameter_qc_gain_coefficients":{"status":"decoded","value":{format!("BL1-{suffix}"):2.0,format!("BL2-{suffix}"):3.0}},
                "channels":["BL1","BL2"],"channel_parameters":[format!("BL1-{suffix}"),format!("BL2-{suffix}")],"channel_use_flags":[true,true],
                "spectra":[{"calibration":{"use_qc_gain_coefficients":{"status":"decoded","value":true}},
                    "dye":"X","parameter":format!("X-{suffix}"),"values":values,"normalize_channel":normalize,"emission_channel":normalize,
                    "auto_fluorescence":false,"unstained_owner":null,"archived_metadata_fields":["retained"]}],
                "backgrounds":[{"calibration":{"use_qc_gain_coefficients":{"status":"decoded","value":true}},
                    "name":"Background U","parameter":format!("Background U-{suffix}"),"unstained_owner":"U","values":[-2.0,-0.0],"archived_metadata_fields":[]}],
                "archived_metadata_fields":[]
            })
        };
        serde_json::from_value(json!({
            "calibration":{"spectra_normal_to_data_peak":{"status":"decoded","value":false},
                "linear_gain":{"status":"decoded","value":true},
                "channel_gains":{"status":"decoded","value":{"BL1":200.0,"BL2":50.0}},
                "origin_channel_gains":{"status":"decoded","value":{"BL1":100.0,"BL2":100.0}},
                "laser_powers":{"status":"decoded","value":{"Blue":40.0}}},
            "height":pulse("H",vec![1.,-0.25],"BL1"),"area":pulse("A",vec![0.25,1.],"BL2"),
            "disabled_dyes":[],"unstained_controls":{"U":1},"active_unstained_owner":"U","archived_metadata_fields":[]
        })).unwrap()
    }
    #[test]
    fn origin_restore_has_independent_paired_signed_background_oracle() {
        let source = refs();
        let before = serde_json::to_vec(&source).unwrap();
        let out = restore_origin(&source).unwrap();
        // Original/current gains are 1/2 and 2; unchanged own QC cancels.
        // H normalization at BL1: [1/2,-1/2]/(1/2) = [1,-1].
        assert_eq!(
            out.height.as_ref().unwrap().spectra[0]
                .values
                .as_ref()
                .unwrap(),
            &[1., -1.]
        );
        // A normalization at BL2: [1/8,2]/2 = [1/16,1].
        assert_eq!(
            out.area.as_ref().unwrap().spectra[0]
                .values
                .as_ref()
                .unwrap(),
            &[0.0625, 1.]
        );
        for (after, original) in [(&out.height, &source.height), (&out.area, &source.area)] {
            let (after, original) = (after.as_ref().unwrap(), original.as_ref().unwrap());
            assert_eq!(after.backgrounds[0].values.as_ref().unwrap()[0], -1.);
            assert_eq!(
                after.backgrounds[0].values.as_ref().unwrap()[1].to_bits(),
                (-0.0_f64).to_bits()
            );
            assert_eq!(
                after.channel_parameter_qc_gain_coefficients,
                original.channel_parameter_qc_gain_coefficients
            );
        }
        assert_eq!(
            out.calibration.channel_gains,
            source.calibration.origin_channel_gains
        );
        assert_eq!(
            out.calibration.laser_powers,
            source.calibration.laser_powers
        );
        assert_eq!(serde_json::to_vec(&source).unwrap(), before);
    }
    #[test]
    fn equal_gain_maps_do_not_force_mode_change_but_changed_maps_do() {
        let mut source = refs();
        source.calibration.linear_gain = saved(false);
        source.calibration.origin_channel_gains = source.calibration.channel_gains.clone();
        assert_eq!(
            serde_json::to_vec(&restore_origin(&source).unwrap()).unwrap(),
            serde_json::to_vec(&source).unwrap()
        );
        source.calibration.origin_channel_gains = refs().calibration.origin_channel_gains;
        let out = restore_origin(&source).unwrap();
        assert!(!nonempty(&out, true));
        assert_eq!(out.calibration.linear_gain, saved(true));
        assert!(out.height.unwrap().spectra.is_empty());
    }
    #[test]
    fn malformed_origin_is_unavailable_and_nonpositive_native_guard_is_noop() {
        let mut source = refs();
        source.calibration.origin_channel_gains = SavedField::Null;
        assert!(restore_origin(&source)
            .unwrap_err()
            .contains("non-null original"));
        source.calibration.origin_channel_gains =
            saved(BTreeMap::from([("BL1".into(), 0.), ("BL2".into(), 100.)]));
        assert_eq!(
            serde_json::to_vec(&restore_origin(&source).unwrap()).unwrap(),
            serde_json::to_vec(&source).unwrap()
        );
    }
    #[test]
    fn effective_unchanged_signed_cells_survive_accepted_refit_overlay() {
        let mut source = refs();
        overlay(
            &mut source,
            "X-H",
            &["BL1-H".into(), "BL2-H".into(), "BL1-A".into()],
            &[1., 0., 0.],
        )
        .unwrap();
        assert_eq!(
            source.height.as_ref().unwrap().spectra[0]
                .values
                .as_ref()
                .unwrap(),
            &[1., -0.25]
        );
        overlay(
            &mut source,
            "X-A",
            &["BL1-A".into(), "BL2-A".into()],
            &[0.5, 1.],
        )
        .unwrap();
        assert_eq!(
            source.area.as_ref().unwrap().spectra[0]
                .values
                .as_ref()
                .unwrap(),
            &[0.5, 1.]
        );
        assert!(overlay(&mut source, "X-H", &["BL1-A".into()], &[0.1]).is_err());
    }
}

#[cfg(test)]
#[path = "native_sample_library_capture_tests.rs"]
mod sample_tests;
