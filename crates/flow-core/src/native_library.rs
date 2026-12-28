//! Complete signed native reference snapshots. These archival records are not
//! the nonnegative, single-spectrum generic library and do not establish
//! instrument compatibility or activate a compensation model.
use crate::{
    native_acquisition::NativeAcquisition,
    native_copied_calibration::inventory::NativeSetupIdentity, ncf_saved_state::SavedField,
    ncf_setup_emission::SavedSetupEmission, ncf_spectral::SavedReferenceSpectra, session::Session,
    user_library::MergeChoice,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeLibraryInstrument {
    pub novo_cyte_type: SavedField<i32>,
    pub configuration_name: SavedField<String>,
    pub advanteon_type: SavedField<i32>,
    pub serial_number: SavedField<String>,
    pub lasers: SavedField<Vec<i32>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeLibrarySpecimenOrigin {
    pub specimen_id: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeLibraryOrigin {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sample_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sample_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub specimen: Option<NativeLibrarySpecimenOrigin>,
    pub identity: NativeSetupIdentity,
    /// The copied sample's acquisition, never asserted to be the instrument of
    /// the historical row donor. References retain their own gain/QC frame.
    pub owner_acquisition: Option<NativeAcquisition>,
}

/// Native catalog fields are separate from the immutable donor identity and
/// reference values. Legacy archives have no authority for these fields.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeLibraryCatalogMetadata {
    #[serde(deserialize_with = "crate::ncf_library_metadata::deserialize_archive")]
    pub source: SavedField<crate::ncf_library_metadata::NativeLibrarySourceMetadata>,
    pub is_standard: bool,
    pub created_at: Option<String>,
    /// The native catalog stores this SQL column independently of the captured
    /// instrument. None means no persisted override, not an empty serial.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serial_number: Option<SavedField<String>>,
}

pub fn validate_created_at(value: &str) -> Result<(), String> {
    if !(20..=28).contains(&value.len())
        || value.as_bytes().get(10) != Some(&b'T')
        || !value.ends_with('Z')
        || !value.is_ascii()
    {
        return Err("Native catalog creation time requires an ISO 8601 UTC timestamp".into());
    }
    let wall = format!("{} {}", &value[..10], &value[11..value.len() - 1]);
    crate::ncf_library_metadata::NativeLibraryTimestamp::from_sqlite(&wall)?;
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeLibraryRecord {
    pub id: String,
    pub revision: u64,
    pub title: String,
    pub dye: String,
    pub source_name: String,
    pub is_unstained: bool,
    pub reference: SavedReferenceSpectra,
    pub emission: SavedField<SavedSetupEmission>,
    pub instrument: SavedField<NativeLibraryInstrument>,
    /// Original source-owned full/Lite evidence, never the copied recipient instrument.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::ncf_import_instrument::deserialize_optional_archive"
    )]
    pub import_instrument:
        Option<SavedField<crate::ncf_import_instrument::SavedImportInstrumentContext>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catalog: Option<NativeLibraryCatalogMetadata>,
    pub origin: NativeLibraryOrigin,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeLibraryTransfer {
    pub format: String,
    pub version: u32,
    pub entries: Vec<NativeLibraryRecord>,
}

/// Archive-only JSON text transport preserves finite numeric words such as
/// negative zero through JavaScript IPC, whose default JSON.stringify loses it.
/// Object input remains supported for typed native callers and saved files.
pub fn parse_archive_value(value: Value) -> Result<Value, String> {
    match value {
        Value::String(text) => {
            serde_json::from_str(&text).map_err(|e| format!("Invalid native archive JSON: {e}"))
        }
        value => Ok(value),
    }
}

fn text(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 4096
}
fn field<T>(value: &SavedField<T>, valid: impl FnOnce(&T) -> bool) -> bool {
    match value {
        SavedField::Decoded { value } => valid(value),
        SavedField::Invalid { error } => !error.is_empty() && error.len() <= 16384,
        SavedField::Missing | SavedField::Null => true,
    }
}
fn map(value: &SavedField<BTreeMap<String, f64>>) -> bool {
    field(value, |m| {
        m.len() <= 10000 && m.iter().all(|(k, v)| text(k) && v.is_finite())
    })
}

impl NativeLibraryRecord {
    /// Archive equality includes IEEE signed zero, unlike floating PartialEq.
    pub fn same_content(&self, other: &Self) -> Result<bool, String> {
        Ok(serde_json::to_vec(self).map_err(|e| e.to_string())?
            == serde_json::to_vec(other).map_err(|e| e.to_string())?)
    }
    pub fn validate(&self) -> Result<(), String> {
        if ![&self.id, &self.title, &self.dye, &self.source_name]
            .into_iter()
            .all(|s| text(s))
            || self.revision == 0
            || self.revision > 9_007_199_254_740_990
        {
            return Err(
                "Native library record requires bounded identities and a positive revision".into(),
            );
        }
        match (
            &self.origin.sample_id,
            &self.origin.sample_name,
            &self.origin.specimen,
        ) {
            (Some(id), Some(name), None) if text(id) && text(name) => {}
            (None, None, Some(owner))
                if text(&owner.specimen_id)
                    && text(&owner.name)
                    && self.origin.owner_acquisition.is_none()
                    && matches!(self.origin.identity, NativeSetupIdentity::Library { .. }) => {}
            _ => {
                return Err(
                    "Native library origin requires exactly one sample or specimen owner".into(),
                )
            }
        }
        let identity = match &self.origin.identity {
            NativeSetupIdentity::Control { sample_id } => sample_id,
            NativeSetupIdentity::Library { group_id } => group_id,
            NativeSetupIdentity::ImportedLibrary { instance_id } => instance_id,
        };
        if !text(identity) {
            return Err("Native library source identity is invalid".into());
        }
        crate::native_copied_calibration::validate_signed_layout(&self.reference)?;
        if let Some(instrument) = &self.import_instrument {
            crate::ncf_import_instrument::validate_archive(instrument)?;
        }
        if let Some(catalog) = &self.catalog {
            crate::ncf_library_metadata::validate_archive(&catalog.source)?;
            if catalog
                .serial_number
                .as_ref()
                .is_some_and(|v| !field(v, |s| s.len() <= 4096))
            {
                return Err("Native catalog serial number is invalid".into());
            }
            if let Some(created_at) = &catalog.created_at {
                validate_created_at(created_at)?;
            }
        }
        let c = &self.reference.calibration;
        if ![
            &c.laser_powers,
            &c.laser_power_percentages,
            &c.origin_channel_gains,
            &c.channel_gains,
        ]
        .into_iter()
        .all(map)
            || !field(&c.linear_gain, |_| true)
            || !field(&c.origin_gain_custom, |_| true)
        {
            return Err("Native library calibration metadata is invalid".into());
        }
        for p in [&self.reference.height, &self.reference.area]
            .into_iter()
            .flatten()
        {
            if !p
                .channels
                .iter()
                .chain(&p.channel_parameters)
                .all(|s| text(s))
                || p.channel_use_flags
                    .as_ref()
                    .is_some_and(|v| v.len() != p.channels.len())
                || !map(&p.channel_parameter_qc_gain_coefficients)
                || p.spectra
                    .iter()
                    .map(|s| &s.calibration)
                    .chain(p.backgrounds.iter().map(|s| &s.calibration))
                    .any(|c| {
                        !map(&c.origin_channel_gains)
                            || !field(&c.origin_gain_custom, |_| true)
                            || !field(&c.use_qc_gain_coefficients, |_| true)
                    })
            {
                return Err("Native library pulse metadata is invalid".into());
            }
        }
        if !field(&self.emission, |e| {
            e.channels.rows.len() <= 10000
                && e.channels
                    .rows
                    .iter()
                    .all(|r| r.display_name.as_ref().is_none_or(|s| s.len() <= 4096))
        }) || !field(&self.instrument, |i| {
            field(&i.novo_cyte_type, |_| true)
                && field(&i.advanteon_type, |_| true)
                && field(&i.configuration_name, |s| s.len() <= 4096)
                && field(&i.serial_number, |s| s.len() <= 4096)
                && field(&i.lasers, |v| {
                    v.len() <= 1024 && v.iter().collect::<BTreeSet<_>>().len() == v.len()
                })
        }) {
            return Err("Native library instrument or emission evidence is invalid".into());
        }
        if let Some(a) = &self.origin.owner_acquisition {
            if a.detector_channels.len() > 1024
                || a.detector_channels
                    .iter()
                    .any(|(k, v)| !text(k) || !text(v))
                || ![
                    &a.channel_gains,
                    &a.height_qc,
                    &a.area_qc,
                    &a.laser_powers,
                    &a.laser_power_percentages,
                ]
                .into_iter()
                .all(map)
                || !field(&a.linear_gain, |_| true)
            {
                return Err("Native library owner acquisition metadata is invalid".into());
            }
        }
        // Includes retained opaque acquisition provenance and unprojected-field
        // names. Neither unknown fields nor metadata are executed as code.
        if serde_json::to_vec(self).map_err(|e| e.to_string())?.len() > 16 * 1024 * 1024 {
            return Err("Native library record exceeds the archive size limit".into());
        }
        Ok(())
    }
}

/// Preserve the complete typed archive, including signed zero, in no-op checks.
pub fn same_entries(a: &[NativeLibraryRecord], b: &[NativeLibraryRecord]) -> Result<bool, String> {
    Ok(serde_json::to_vec(a).map_err(|e| e.to_string())?
        == serde_json::to_vec(b).map_err(|e| e.to_string())?)
}

pub fn validate_entries(entries: &[NativeLibraryRecord]) -> Result<(), String> {
    if entries.len() > 10000 {
        return Err("Native library exceeds 10000 entries".into());
    }
    let mut ids = BTreeSet::new();
    for e in entries {
        e.validate()?;
        if !ids.insert(&e.id) {
            return Err("Native library has duplicate record IDs".into());
        }
    }
    Ok(())
}

/// Nested saved-state types predate this transfer format and some tolerate
/// extra fields. An archive must reject, not silently drop, such future data.
pub(crate) fn reject_unknown_fields(input: &Value, decoded: &Value) -> Result<(), String> {
    match (input, decoded) {
        (Value::Object(a), Value::Object(b)) => {
            for (k, v) in a {
                let known = b
                    .get(k)
                    .ok_or_else(|| format!("Unknown native library archive field: {k}"))?;
                reject_unknown_fields(v, known)?;
            }
        }
        (Value::Array(a), Value::Array(b)) => {
            for (a, b) in a.iter().zip(b) {
                reject_unknown_fields(a, b)?;
            }
        }
        _ => {}
    }
    Ok(())
}
pub fn required_transfer_version(entries: &[NativeLibraryRecord]) -> u32 {
    if entries.iter().any(|r| r.catalog.is_some()) {
        3
    } else if entries.iter().any(|r| r.origin.specimen.is_some()) {
        2
    } else {
        1
    }
}

impl NativeLibraryTransfer {
    pub fn validate(&self) -> Result<(), String> {
        if self.format != "flowforge-native-reference-library"
            || !(1..=3).contains(&self.version)
            || self.version < required_transfer_version(&self.entries)
        {
            return Err("Unsupported native reference library format".into());
        }
        validate_entries(&self.entries)
    }
    pub fn from_value(value: Value) -> Result<Self, String> {
        let value = parse_archive_value(value)?;
        let result: Self = serde_json::from_value(value.clone()).map_err(|e| e.to_string())?;
        reject_unknown_fields(
            &value,
            &serde_json::to_value(&result).map_err(|e| e.to_string())?,
        )?;
        result.validate()?;
        Ok(result)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MergeRequest {
    existing: Vec<NativeLibraryRecord>,
    incoming: Vec<NativeLibraryRecord>,
    #[serde(default)]
    choices: Vec<MergeChoice>,
}
fn merge(req: MergeRequest) -> Result<Value, String> {
    validate_entries(&req.existing)?;
    validate_entries(&req.incoming)?;
    let mut seen = BTreeSet::new();
    for c in &req.choices {
        if !seen.insert(&c.incoming_id)
            || !req.incoming.iter().any(|e| e.id == c.incoming_id)
            || !matches!(c.action.as_str(), "replace" | "skip" | "keep_both")
        {
            return Err("Invalid native library merge decision".into());
        }
    }
    let mut entries = req.existing.clone();
    let mut review = vec![];
    let mut unresolved = 0;
    for incoming in &req.incoming {
        let same = req.existing.iter().find(|e| e.id == incoming.id);
        let status = match same {
            Some(e) if e.same_content(incoming)? => "exact_duplicate",
            Some(_) => "id_conflict",
            None => "new",
        };
        let choice = req.choices.iter().find(|c| c.incoming_id == incoming.id);
        let action = if status == "exact_duplicate" {
            "skip"
        } else if let Some(c) = choice {
            c.action.as_str()
        } else if status == "new" {
            "add"
        } else {
            unresolved += 1;
            "unresolved"
        };
        let mut candidate = incoming.clone();
        match action {
            "add" => entries.push(candidate),
            "replace" => {
                let old = same.ok_or("Native library replacement requires an existing ID")?;
                candidate.revision = old
                    .revision
                    .checked_add(1)
                    .ok_or("Native library revision overflow")?;
                let index = entries.iter().position(|e| e.id == candidate.id).unwrap();
                entries[index] = candidate;
            }
            "keep_both" => {
                candidate.id = choice
                    .and_then(|c| c.new_id.clone())
                    .filter(|s| text(s))
                    .ok_or("Keep both requires a new native library ID")?;
                if entries.iter().any(|e| e.id == candidate.id)
                    || req.incoming.iter().any(|e| e.id == candidate.id)
                {
                    return Err("New native library ID is already in use".into());
                }
                candidate.revision = 1;
                entries.push(candidate);
            }
            "skip" | "unresolved" => {}
            _ => unreachable!(),
        }
        let hints: Vec<_> = req
            .existing
            .iter()
            .filter(|e| {
                e.id != incoming.id
                    && e.dye == incoming.dye
                    && e.is_unstained == incoming.is_unstained
            })
            .map(|e| &e.id)
            .collect();
        review.push(json!({"incoming":incoming,"existing":same,"status":status,"action":action,"same_dye_candidates":hints}));
    }
    validate_entries(&entries)?;
    Ok(json!({"entries":entries,"review":review,"unresolved":unresolved}))
}

impl Session {
    pub(crate) fn dispatch_native_library(
        &self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        let payload = parse_archive_value(payload)?;
        match command {
            "validate_native_library_transfer" => {
                serde_json::to_value(NativeLibraryTransfer::from_value(payload)?)
                    .map_err(|e| e.to_string())
            }
            "preview_native_library_merge" => {
                // Reject unknown nested archive data before it can be discarded
                // by deserialization into the otherwise typed merge request.
                for name in ["existing", "incoming"] {
                    let entries = payload
                        .get(name)
                        .cloned()
                        .ok_or("Native library merge entries are missing")?;
                    NativeLibraryTransfer::from_value(
                        json!({"format":"flowforge-native-reference-library","version":3,"entries":entries}),
                    )?;
                }
                merge(serde_json::from_value(payload).map_err(|e| e.to_string())?)
            }
            "preview_native_library_add" => {
                for entries in [
                    payload
                        .get("existing")
                        .cloned()
                        .ok_or("Native catalog is missing")?,
                    Value::Array(
                        payload
                            .get("candidates")
                            .and_then(Value::as_array)
                            .ok_or("Native candidates are missing")?
                            .iter()
                            .map(|c| {
                                c.get("record")
                                    .cloned()
                                    .ok_or("Native candidate record is missing")
                            })
                            .collect::<Result<Vec<_>, _>>()?,
                    ),
                ] {
                    // Candidate snapshot IDs may repeat; validate each archive
                    // independently, while the planner validates insertion IDs.
                    for record in entries
                        .as_array()
                        .ok_or("Native records must be an array")?
                    {
                        NativeLibraryTransfer::from_value(json!({
                            "format":"flowforge-native-reference-library","version":3,"entries":[record]
                        }))?;
                    }
                }
                serde_json::to_value(crate::native_library_add::plan(
                    serde_json::from_value(payload).map_err(|e| e.to_string())?,
                )?)
                .map_err(|e| e.to_string())
            }
            "native_sample_add_to_library_candidates" => {
                let request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
                serde_json::to_value(self.native_sample_add_to_library_candidates(request)?)
                    .map_err(|e| e.to_string())
            }
            "native_add_to_library_candidates" => {
                let request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
                serde_json::to_value(self.native_add_to_library_candidates(request)?)
                    .map_err(|e| e.to_string())
            }
            "native_library_candidates" => {
                let mut entries = vec![];
                let mut unavailable = vec![];
                for sample in &self.samples {
                    let Some(frozen) = sample
                        .compensation_palette
                        .as_ref()
                        .and_then(|p| p.frozen.as_ref())
                    else {
                        continue;
                    };
                    let Some(rows) = frozen
                        .native_calibration
                        .as_ref()
                        .and_then(|c| c.setup_inventory.as_ref())
                    else {
                        unavailable.push(json!({"sample_id":sample.id,"reason":"Complete native source inventory is unavailable"}));
                        continue;
                    };
                    for row in rows {
                        let mut record = NativeLibraryRecord {
                            id: "pending".into(),
                            revision: 1,
                            title: format!("{} / {}", sample.original.name, row.source_name),
                            dye: row.dye.clone(),
                            source_name: row.source_name.clone(),
                            is_unstained: row.is_unstained,
                            reference: row.reference.clone(),
                            emission: row.emission.clone(),
                            // Retain the legacy minimal field without inventing its
                            // authority. Compatibility uses raw source-owned evidence.
                            instrument: SavedField::Missing,
                            import_instrument: row.import_instrument.clone(),
                            catalog: row.library_metadata.clone().map(|source| {
                                NativeLibraryCatalogMetadata {
                                    source,
                                    is_standard: false,
                                    created_at: None,
                                    serial_number: None,
                                }
                            }),
                            origin: NativeLibraryOrigin {
                                sample_id: Some(sample.id.clone()),
                                sample_name: Some(sample.original.name.clone()),
                                specimen: None,
                                identity: row.identity.clone(),
                                owner_acquisition: sample.native_acquisition.clone(),
                            },
                        };
                        let bytes = serde_json::to_vec(&record).map_err(|e| e.to_string())?;
                        record.id = format!("native-{:x}", Sha256::digest(bytes));
                        match record.validate() {
                            Ok(()) => entries.push(record),
                            Err(reason) => {
                                unavailable.push(json!({"sample_id":sample.id,"reason":reason}))
                            }
                        }
                    }
                }
                validate_entries(&entries)?;
                Ok(json!({"entries":entries,"unavailable":unavailable}))
            }
            _ => Err("Unknown native library command".into()),
        }
    }
}

/// Strict nested archive decoding also applies to imported snapshots in projects.
pub(crate) fn deserialize_imported_record<'de, D>(
    deserializer: D,
) -> Result<Option<Box<NativeLibraryRecord>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    value.map(|record| NativeLibraryTransfer::from_value(json!({"format":"flowforge-native-reference-library","version":3,"entries":[record]})).map(|mut archive| Box::new(archive.entries.remove(0))).map_err(serde::de::Error::custom)).transpose()
}
