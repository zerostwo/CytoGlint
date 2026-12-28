//! Immutable acquisition authority for importing library rows. Display columns
//! and copied donor calibration never supply recipient instrument facts.
use crate::{
    native_import_compatibility::{self, ImportCandidate, ImportOptions, ImportTarget},
    native_import_preparation::{ImportPreparationTarget, ImportPulseLayout},
    native_library::{NativeLibraryRecord, NativeLibraryTransfer},
    ncf_acquisition_effective::NcfEffectiveAcquisition,
    ncf_saved_state::SavedField,
    ncf_spectral_transition::SavedGainTarget,
    session::{Sample, Session},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

pub const METADATA_KEY: &str = "$FLOWFORGE_NATIVE_IMPORT_TARGET";
const MAX_AUTHORITY_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeImportAuthority {
    pub version: u32,
    pub source_sha256: String,
    pub graph_sha256: String,
    pub stream_id: String,
    pub compatibility: ImportTarget,
    pub preparation: SavedField<ImportPreparationTarget>,
}

fn known<'a, T>(v: &'a SavedField<T>, name: &str) -> Result<&'a T, String> {
    match v {
        SavedField::Decoded { value } => Ok(value),
        _ => Err(format!(
            "Native library import unavailable: unresolved {name}"
        )),
    }
}

fn preparation(
    effective: &NcfEffectiveAcquisition,
    is_control: bool,
) -> Result<ImportPreparationTarget, String> {
    let channels = known(&effective.import_channels, "enabled channels")?;
    let pulse = |channels: &SavedField<Vec<String>>, parameters: &SavedField<Vec<String>>| {
        Ok::<_, String>(ImportPulseLayout {
            channels: known(channels, "acquisition physical layout")?.clone(),
            channel_parameters: known(parameters, "acquisition parameters")?.clone(),
        })
    };
    let qc = known(&effective.qc, "acquisition QC")?;
    Ok(ImportPreparationTarget {
        has_data: true,
        is_control,
        // AddRows uses the enabled FL *names* helper, whose predicate omits
        // the physical-laser condition used by candidate compatibility IDs.
        // Preserve duplicate names/count; this is a membership/count gate, not
        // the unique numerical channel layout.
        enabled_channels: channels
            .rows
            .iter()
            .filter(|row| {
                matches!(
                    row.reason,
                    crate::ncf_import_channels::ImportChannelReason::EnabledFluorescence
                        | crate::ncf_import_channels::ImportChannelReason::LaserAbsent
                )
            })
            .map(|row| row.name.clone())
            .collect(),
        height: pulse(
            &effective.selection.height_channels,
            &effective.selection.height_parameters,
        )?,
        area: pulse(
            &effective.selection.area_channels,
            &effective.selection.area_parameters,
        )?,
        gains: SavedGainTarget {
            linear_gain: *known(&effective.linear_gain, "acquisition gain mode")?,
            channel_gains: Some(
                known(&effective.gains, "acquisition gains")?
                    .channel_gains
                    .clone(),
            ),
            height_qc: qc.height.clone(),
            area_qc: qc.area.clone(),
        },
    })
}

impl NativeImportAuthority {
    /// Caller verifies graph ownership and SampleData presence before capture.
    pub fn from_acquired_graph(
        graph: &[u8],
        source_sha256: String,
        stream_id: String,
        is_control: bool,
    ) -> Result<Self, String> {
        let effective = crate::ncf_acquisition_effective::resolve_graph(graph)?;
        let preparation = match preparation(&effective, is_control) {
            Ok(value) => SavedField::Decoded { value },
            Err(error) => SavedField::Invalid { error },
        };
        let authority = Self {
            version: 1,
            source_sha256,
            graph_sha256: format!("{:x}", Sha256::digest(graph)),
            stream_id,
            compatibility: ImportTarget::from_acquired_graph(graph)?,
            preparation,
        };
        authority.validate()?;
        Ok(authority)
    }

    fn validate(&self) -> Result<(), String> {
        let hash = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
        if self.version != 1
            || !hash(&self.source_sha256)
            || !hash(&self.graph_sha256)
            || self.stream_id.is_empty()
            || self.stream_id.len() > 4096
            || !self.compatibility.has_data
        {
            return Err("Invalid native import acquisition authority".into());
        }
        crate::ncf_import_instrument::validate_archive(&self.compatibility.instrument)?;
        if let SavedField::Decoded { value: p } = &self.preparation {
            let names = |v: &[String]| {
                v.len() <= 1024
                    && v.iter().all(|s| !s.is_empty() && s.len() <= 4096)
                    && v.iter().collect::<BTreeSet<_>>().len() == v.len()
            };
            if !p.has_data
                || p.enabled_channels.len() > 10_000
                || p.enabled_channels
                    .iter()
                    .any(|s| s.is_empty() || s.len() > 4096)
                || [&p.height, &p.area].iter().any(|layout| {
                    layout.channels.len() != layout.channel_parameters.len()
                        || !names(&layout.channels)
                        || !names(&layout.channel_parameters)
                })
                || [&p.gains.channel_gains, &p.gains.height_qc, &p.gains.area_qc]
                    .into_iter()
                    .flatten()
                    .any(|m| {
                        m.len() > 10_000
                            || m.iter()
                                .any(|(k, v)| k.is_empty() || k.len() > 4096 || !v.is_finite())
                    })
            {
                return Err("Invalid native import preparation authority".into());
            }
        }
        Ok(())
    }

    pub fn fingerprint(&self) -> Result<String, String> {
        let mut hash = Sha256::new();
        hash.update(b"flowforge-native-import-target-v1\0");
        hash.update(serde_json::to_vec(self).map_err(|e| e.to_string())?);
        Ok(format!("{:x}", hash.finalize()))
    }
}

pub(crate) fn authority(sample: &Sample) -> Result<NativeImportAuthority, String> {
    let text =
        sample.original.metadata.get(METADATA_KEY).ok_or(
            "Native library import unavailable: acquisition import context was not captured",
        )?;
    if text.len() > MAX_AUTHORITY_BYTES {
        return Err("Native import authority exceeds size limit".into());
    }
    let raw: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    let result: NativeImportAuthority =
        serde_json::from_value(raw.clone()).map_err(|e| e.to_string())?;
    crate::native_library::reject_unknown_fields(
        &raw,
        &serde_json::to_value(&result).map_err(|e| e.to_string())?,
    )?;
    result.validate()?;
    let snapshot: Value = serde_json::from_str(
        sample
            .original
            .metadata
            .get("$FLOWFORGE_NCF_SNAPSHOT")
            .ok_or("Missing NCF acquisition source binding")?,
    )
    .map_err(|e| e.to_string())?;
    let acquisition = sample
        .native_acquisition
        .as_ref()
        .ok_or("Native import requires the sample's own acquisition context")?;
    for (key, value) in [
        ("source_sha256", &result.source_sha256),
        ("graph_sha256", &result.graph_sha256),
        ("stream_id", &result.stream_id),
    ] {
        if snapshot[key].as_str() != Some(value.as_str())
            || acquisition.provenance[key].as_str() != Some(value.as_str())
        {
            return Err("Native import authority disagrees with acquisition source binding".into());
        }
    }
    let effective = snapshot
        .pointer("/saved_effective_acquisition/value/context")
        .ok_or("Missing effective acquisition import evidence")?;
    for (key, value) in [
        (
            "import_instrument",
            serde_json::to_value(&result.compatibility.instrument),
        ),
        (
            "import_channels",
            serde_json::to_value(&result.compatibility.channels),
        ),
    ] {
        if effective[key] != value.map_err(|e| e.to_string())? {
            return Err("Native import predicates differ from acquisition source evidence".into());
        }
    }
    if result.compatibility.channel_gains != acquisition.channel_gains {
        return Err("Native import compatibility gains differ from acquisition".into());
    }
    let instrument: SavedField<crate::ncf_acquisition_instrument::SavedAcquisitionInstrument> =
        serde_json::from_value(effective["instrument"].clone()).map_err(|e| e.to_string())?;
    if let SavedField::Decoded { value } = result.compatibility.instrument_linear_gain {
        if crate::ncf_acquisition_instrument::instrument_linear_gain(known(
            &instrument,
            "hardware gain mode",
        )?)? != value
        {
            return Err("Native import hardware gain mode differs from acquisition".into());
        }
    }
    let raw: SavedField<crate::ncf_acquisition_calibration::NcfAcquisitionCalibration> =
        serde_json::from_value(snapshot["saved_acquisition_calibration"].clone())
            .map_err(|e| e.to_string())?;
    if let SavedField::Decoded { value: powers } = &result.compatibility.laser_powers {
        let raw = known(&raw, "saved acquisition")?;
        let channels = known(&raw.channels, "channel configuration")?;
        let excluded = match &channels.unchecked_lasers {
            SavedField::Missing | SavedField::Null => None,
            field => Some(known(field, "laser exclusions")?.as_slice()),
        };
        let expected = crate::ncf_acquisition_effective::laser_maps(
            Some(known(&raw.laser_settings, "saved laser settings")?),
            excluded,
        )?
        .target
        .laser_powers
        .unwrap_or_default();
        if &expected != powers {
            return Err("Native import laser powers differ from acquisition".into());
        }
    }
    if let SavedField::Decoded { value: allowed } = result.compatibility.native_import_allowed {
        let channels = known(
            &known(&raw, "saved acquisition")?.channels,
            "channel configuration",
        )?;
        let third_party = match &channels.third_party {
            SavedField::Missing => false,
            field => *known(field, "third-party acquisition flag")?,
        };
        if allowed != (!third_party && !sample.is_only_unmixed()) {
            return Err("Native import permission differs from acquisition".into());
        }
    }
    // The projection and gain preparation must describe the recipient's saved
    // acquisition, never the current fitted/accepted reference frame.
    if let SavedField::Decoded { value: p } = &result.preparation {
        let channels = known(&result.compatibility.channels, "enabled import channels")?;
        let expected_names: Vec<_> = channels
            .rows
            .iter()
            .filter(|row| {
                matches!(
                    row.reason,
                    crate::ncf_import_channels::ImportChannelReason::EnabledFluorescence
                        | crate::ncf_import_channels::ImportChannelReason::LaserAbsent
                )
            })
            .map(|row| row.name.clone())
            .collect();
        if p.enabled_channels != expected_names {
            return Err("Native import enabled names differ from acquisition configuration".into());
        }
        let optional = |m: &Option<std::collections::BTreeMap<String, f64>>| {
            m.clone()
                .map_or(SavedField::Null, |value| SavedField::Decoded { value })
        };
        if acquisition.linear_gain
            != (SavedField::Decoded {
                value: p.gains.linear_gain,
            })
            || acquisition.channel_gains != optional(&p.gains.channel_gains)
            || acquisition.height_qc != optional(&p.gains.height_qc)
            || acquisition.area_qc != optional(&p.gains.area_qc)
        {
            return Err("Native import preparation differs from acquired calibration".into());
        }
        let layout = &acquisition.provenance["layout"];
        for (key, values) in [
            ("height_channels", &p.height.channels),
            ("height_parameters", &p.height.channel_parameters),
            ("area_channels", &p.area.channels),
            ("area_parameters", &p.area.channel_parameters),
        ] {
            if layout[key]
                != serde_json::to_value(SavedField::Decoded { value: values })
                    .map_err(|e| e.to_string())?
            {
                return Err("Native import layout differs from acquired parameters".into());
            }
        }
    }
    Ok(result)
}

pub(crate) fn parse_record(text: &str) -> Result<NativeLibraryRecord, String> {
    if text.len() > MAX_AUTHORITY_BYTES {
        return Err("Native library record exceeds size limit".into());
    }
    let record: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    let mut transfer = NativeLibraryTransfer::from_value(json!({
        "format":"flowforge-native-reference-library", "version":3, "entries":[record]
    }))?;
    Ok(transfer.entries.remove(0))
}

impl Session {
    fn import_authority(&self, sample_id: &str) -> Result<NativeImportAuthority, String> {
        authority(
            self.samples
                .iter()
                .find(|s| s.id == sample_id)
                .ok_or("Sample does not exist")?,
        )
    }
    pub fn native_library_import_target(&self, sample_id: &str) -> Result<ImportTarget, String> {
        Ok(self.import_authority(sample_id)?.compatibility)
    }
    pub fn native_library_import_target_fingerprint(
        &self,
        sample_id: &str,
    ) -> Result<String, String> {
        self.import_authority(sample_id)?.fingerprint()
    }
    pub fn native_library_import_preparation_target(
        &self,
        sample_id: &str,
    ) -> Result<ImportPreparationTarget, String> {
        known(
            &self.import_authority(sample_id)?.preparation,
            "import preparation",
        )
        .cloned()
    }
    pub(crate) fn native_library_import_preflight(&self, payload: Value) -> Result<Value, String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Request {
            sample_id: String,
            records_json: Vec<String>,
            options: ImportOptions,
        }
        let request: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        if request.records_json.len() > 10_000
            || request.records_json.iter().map(String::len).sum::<usize>() > 64 * 1024 * 1024
        {
            return Err("Native library preflight exceeds record limit".into());
        }
        let target = self.import_authority(&request.sample_id)?;
        let records = request.records_json.iter().map(|text| {
            let record = parse_record(text)?;
            Ok::<_, String>(json!({"id":record.id,"revision":record.revision,
                "compatibility":native_import_compatibility::evaluate(
                    &ImportCandidate::from_library(&record), &target.compatibility, &request.options)}))
        }).collect::<Result<Vec<_>, _>>()?;
        Ok(json!({"target_fingerprint":target.fingerprint()?,"records":records}))
    }
}

#[cfg(test)]
mod preparation_gate_tests {
    use super::*;
    use crate::{
        ncf_acquisition_calibration::{
            NcfAcquisitionCalibration, NcfAcquisitionChannel, NcfAcquisitionChannels,
        },
        ncf_acquisition_effective::{AcquisitionGainMaps, AcquisitionQcMaps},
        ncf_acquisition_instrument::{SavedAcquisitionInstrument, SavedInstrumentLaser},
        ncf_acquisition_selection::NcfAcquisitionSelection,
    };
    use std::collections::BTreeMap;

    fn saved<T>(value: T) -> SavedField<T> {
        SavedField::Decoded { value }
    }

    #[test]
    fn acquisition_builder_keeps_custom_and_duplicate_enabled_names_for_absent_lasers() {
        let row = |i, id, name: &str, enabled| NcfAcquisitionChannel {
            row_index: i,
            id: saved(id),
            name: saved(name.into()),
            source_type: saved(0),
            pmt_gain: saved(100.),
            enable_height: saved(enabled),
            enable_area: saved(false),
            skip: saved(false),
            unprojected_fields: vec![],
        };
        let raw = NcfAcquisitionCalibration {
            channels: saved(NcfAcquisitionChannels {
                third_party: saved(false),
                dye_source_type: saved(false),
                rows: saved(vec![
                    row(0, 1, "custom-blue", true),
                    row(1, 6, "custom-red", true),
                    row(2, 7, "custom-red", true),
                    row(3, 2, "disabled", false),
                    row(4, -1, "FSC", true),
                ]),
                unchecked_lasers: SavedField::Null,
                unprojected_fields: vec![],
            }),
            ..Default::default()
        };
        let instrument = saved(SavedAcquisitionInstrument {
            for_cyte2: saved(false),
            novo_cyte_type: saved(5),
            system_information: SavedField::Null,
            pmts: SavedField::Null,
            lasers: saved(vec![SavedInstrumentLaser {
                id: saved(1),
                location: saved(0),
                power: SavedField::Null,
                unprojected_fields: vec![],
            }]),
            fsc_trigger_location: saved(0),
            ssc_trigger_location: saved(0),
            unprojected_fields: vec![],
        });
        let membership = crate::ncf_import_channels::resolve(&raw, &instrument).unwrap();
        assert_eq!(membership.enabled_channel_ids, [1]);
        let effective = NcfEffectiveAcquisition {
            selection: NcfAcquisitionSelection {
                gain_channels: SavedField::Missing,
                height_channels: saved(vec!["custom-blue".into()]),
                height_parameters: saved(vec!["detector-H".into()]),
                area_channels: saved(vec![]),
                area_parameters: saved(vec![]),
                defaulted_fields: vec![],
                restored_fields: vec![],
            },
            instrument,
            import_instrument: SavedField::Missing,
            import_channels: saved(membership),
            linear_gain: saved(true),
            gains: saved(AcquisitionGainMaps {
                channel_gains: BTreeMap::from([("custom-blue".into(), 100.)]),
                channels: vec![],
                diagnostics: vec![],
            }),
            qc: saved(AcquisitionQcMaps {
                height: None,
                area: None,
                diagnostics: vec![],
            }),
            source_qc: SavedField::Null,
            lasers: SavedField::Null,
            diagnostics: vec![],
        };
        let p = preparation(&effective, false).unwrap();
        assert_eq!(
            p.enabled_channels,
            ["custom-blue", "custom-red", "custom-red"]
        );
        assert_eq!(p.height.channels, ["custom-blue"]);
        assert_eq!(p.height.channel_parameters, ["detector-H"]);
        assert!(p.area.channels.is_empty());
    }
}
