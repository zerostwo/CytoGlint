//! Source-scoped saved control rows and acquisition references. No live adoption.
use crate::{Project, Result, SourceDescriptor};
use flow_core::{ncf_control_setup::NcfControlSetupItem, ncf_saved_state::SavedField};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Serialize)]
pub struct NcfControlStream {
    pub stream_id: String,
    pub sd_id: i64,
    pub source_table: String,
    pub source_group_id: Option<i64>,
    pub same_specimen: bool,
}

#[derive(Debug, Serialize)]
pub struct NcfControlBinding {
    pub saved_sample_id: Option<i32>,
    /// Missing acquisitions may be unacquired samples, not necessarily dangling IDs.
    pub status: String,
    /// All acquisitions and normal/filtered streams; never choose the first one.
    pub streams: Vec<NcfControlStream>,
}

#[derive(Debug, Serialize)]
pub struct NcfControlRow {
    pub saved: NcfControlSetupItem,
    pub sample: NcfControlBinding,
    pub negative: NcfControlBinding,
    pub positive: NcfControlBinding,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spectral: Option<NcfSpectralControlRow>,
}

/// Source-backed identities and documented default values, not an assembled
/// spectral model or an activated donor subscription.
#[derive(Debug, Serialize)]
pub struct NcfSpectralControlRow {
    pub dye: Option<String>,
    pub dye_status: String,
    pub dye_basis: String,
    pub reference_sample: NcfControlBinding,
    pub reference_role: String,
    pub effective_id: i32,
    pub use_as_source: bool,
    pub use_as_compensation_source: bool,
    pub selected_spectral_source_id_for_self: i32,
    pub selected_compensation_source_id_for_self: i32,
    pub defaulted_fields: Vec<String>,
}

fn spectral_row(
    row: &NcfControlSetupItem,
    streams: &BTreeMap<i64, Vec<NcfControlStream>>,
    names: &BTreeMap<i64, Vec<SavedField<String>>>,
) -> NcfSpectralControlRow {
    let (reference_id, role) = match row.item_type.unwrap_or(0) {
        1 | 2 => (row.sample_id, "sample"),
        3 => (row.pos_sample_id, "positive"),
        _ => (None, "none"),
    };
    let (dye, status, basis) = if row.item_type == Some(2) {
        let source = row
            .sample_id
            .filter(|id| *id != 0)
            .and_then(|id| names.get(&i64::from(id)));
        let (name, status) = match source {
            None => (None, "no_archived_sample_name"),
            Some(values) if values.is_empty() => (None, "no_archived_sample_name"),
            Some(values) if values.iter().any(|v| v != &values[0]) => {
                (None, "conflicting_source_sample_names")
            }
            Some(values) => match &values[0] {
                SavedField::Missing => (None, "missing_source_sample_name"),
                SavedField::Null => (None, "null_source_sample_name"),
                SavedField::Invalid { .. } => (None, "invalid_source_sample_name"),
                SavedField::Decoded { value } => (
                    Some(value.clone()),
                    if value.is_empty() {
                        "empty_name"
                    } else {
                        "resolved"
                    },
                ),
            },
        };
        (name, status, "source_sample_name")
    } else {
        let (name, status) = match &row.fluorochrome {
            SavedField::Missing => (None, "missing_fluorochrome"),
            SavedField::Null => (None, "null_fluorochrome"),
            SavedField::Invalid { .. } => (None, "invalid_fluorochrome"),
            SavedField::Decoded { value } => match &value.name {
                Some(name) => (
                    Some(name.clone()),
                    if name.is_empty() {
                        "empty_name"
                    } else {
                        "resolved"
                    },
                ),
                None if value.absent_fields.iter().any(|f| f == "_name") => {
                    (None, "missing_fluorochrome_name")
                }
                None => (None, "null_fluorochrome_name"),
            },
        };
        (name, status, "fluorochrome_name")
    };
    let defaulted_fields = [
        ("_id", row.id.is_none()),
        ("_useAsSource", row.use_as_source.is_none()),
        (
            "_useAsCompensationSource",
            row.use_as_compensation_source.is_none(),
        ),
        (
            "_selectedSpectralSourceIDForSelf",
            row.selected_spectral_source_id_for_self.is_none(),
        ),
        (
            "_selectedCompensationSourceIDForSelf",
            row.selected_compensation_source_id_for_self.is_none(),
        ),
    ]
    .into_iter()
    .filter(|(_, absent)| *absent)
    .map(|(name, _)| name.into())
    .collect();
    NcfSpectralControlRow {
        dye,
        dye_status: status.into(),
        dye_basis: basis.into(),
        reference_sample: binding(reference_id, streams),
        reference_role: role.into(),
        effective_id: row.id.unwrap_or(1),
        use_as_source: row.use_as_source.unwrap_or(true),
        use_as_compensation_source: row.use_as_compensation_source.unwrap_or(true),
        selected_spectral_source_id_for_self: row.selected_spectral_source_id_for_self.unwrap_or(1),
        selected_compensation_source_id_for_self: row
            .selected_compensation_source_id_for_self
            .unwrap_or(1),
        defaulted_fields,
    }
}

#[derive(Debug, Serialize)]
pub struct NcfControlSetupReport {
    pub recipe: String,
    pub source_sha256: String,
    pub document_sha256: Option<String>,
    pub owner_group_id: i32,
    pub effective_control_type: i32,
    pub status: String,
    pub error: Option<String>,
    pub rows: Vec<NcfControlRow>,
    pub spectral_library_setup:
        SavedField<Vec<flow_core::ncf_spectral_palette::NcfSpectralPaletteItem>>,
    pub limitations: Vec<String>,
}

fn binding(id: Option<i32>, streams: &BTreeMap<i64, Vec<NcfControlStream>>) -> NcfControlBinding {
    let selected = id
        .filter(|id| *id != 0)
        .and_then(|id| streams.get(&i64::from(id)))
        .cloned()
        .unwrap_or_default();
    let mut identities = BTreeSet::new();
    let ambiguous = selected
        .iter()
        .any(|s| !identities.insert((s.sd_id, s.source_table.as_str())));
    let status = match id {
        None => "missing_id",
        Some(0) => "unassigned",
        Some(_) if selected.is_empty() => "no_archived_acquisition",
        Some(_) if ambiguous => "ambiguous_streams",
        Some(_) => "resolved",
    };
    NcfControlBinding {
        saved_sample_id: id,
        status: status.into(),
        streams: selected,
    }
}

impl Project {
    /// Resolve explicitly selected specimen rows inside one immutable source
    /// document. Source hashes prevent identical legacy IDs crossing documents.
    /// Reports metadata only, not event integrity or native loading callbacks.
    pub fn ncf_control_setup_report(
        &self,
        stream: &str,
        owner: i32,
    ) -> Result<NcfControlSetupReport> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let SourceDescriptor::Ncf(d) = self.descriptor(stream)? else {
            return Err("Expected NCF source stream".into());
        };
        let specimen = self.ncf_owner_specimen(stream, &d, owner)?;
        let source_sha256: String = self.conn.query_row(
            "SELECT source_sha256 FROM streams WHERE id=?1",
            [stream],
            |r| r.get(0),
        )?;
        let (status, error, rows) = match specimen.control_setup {
            SavedField::Missing => ("missing", None, vec![]),
            SavedField::Null => ("null", None, vec![]),
            SavedField::Invalid { error } => ("invalid", Some(error), vec![]),
            SavedField::Decoded { value } => ("decoded", None, value),
        };
        let mut streams: BTreeMap<i64, Vec<NcfControlStream>> = BTreeMap::new();
        let mut names: BTreeMap<i64, Vec<SavedField<String>>> = BTreeMap::new();
        if !rows.is_empty() {
            let wanted: BTreeSet<_> = rows
                .iter()
                .flat_map(|r| [r.sample_id, r.neg_sample_id, r.pos_sample_id])
                .flatten()
                .map(i64::from)
                .collect();
            let mut query = self
                .conn
                .prepare("SELECT id FROM streams WHERE source_sha256=?1 ORDER BY rowid")?;
            let candidates = query
                .query_map([&source_sha256], |r| r.get::<_, String>(0))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            for id in candidates {
                let SourceDescriptor::Ncf(candidate) = self.descriptor(&id)? else {
                    continue;
                };
                if candidate.document_sha256 != d.document_sha256
                    || !wanted.contains(&candidate.sc_id)
                {
                    continue;
                }
                names
                    .entry(candidate.sc_id)
                    .or_default()
                    .push(candidate.source_sample_name.clone());
                streams
                    .entry(candidate.sc_id)
                    .or_default()
                    .push(NcfControlStream {
                        stream_id: id,
                        sd_id: candidate.sd_id,
                        source_table: candidate.source_table,
                        source_group_id: candidate.source_group_id,
                        same_specimen: candidate.source_group_id == Some(i64::from(owner)),
                    });
            }
        }
        Ok(NcfControlSetupReport {
            recipe: "ncf-saved-control-setup-v1".into(),
            source_sha256,
            document_sha256: d.document_sha256,
            owner_group_id: owner,
            effective_control_type: specimen.effective_control_type,
            status: status.into(),
            error,
            spectral_library_setup: specimen.spectral_library_setup,
            rows: rows.into_iter().map(|saved| NcfControlRow {
                spectral: matches!(specimen.effective_control_type, 3 | 4).then(|| spectral_row(&saved, &streams, &names)),
                sample: binding(saved.sample_id, &streams),
                negative: binding(saved.neg_sample_id, &streams),
                positive: binding(saved.pos_sample_id, &streams),
                saved,
            }).collect(),
            limitations: vec![
                "Saved control rows and source-local acquisition references only; not an active control registry or live compensation link".into(),
                "Missing acquisition streams may represent unacquired samples; no sample, gate, source choice or automatic baseline is invented".into(),
                "Multiple acquisitions and normal/filtered streams retain separate event identities; repeated identical imports remain ambiguous".into(),
                "Spectral effective defaults are reported separately from saved fields; named gates, gain calibration and load-time synchronization are not executed".into(),
                "Spectral source IDs are scoped by dye; aggregate source flags and donor-self selectors are distinct, and no selected reference or live recipient is inferred".into(),
            ],
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zero_is_unassigned_even_with_an_archived_zero_sample_id() {
        let streams = [(
            0,
            vec![NcfControlStream {
                stream_id: "zero-id-acquisition".into(),
                sd_id: 1,
                source_table: "SampleDataData".into(),
                source_group_id: Some(101),
                same_specimen: true,
            }],
        )]
        .into();
        let result = binding(Some(0), &streams);
        assert_eq!(result.status, "unassigned");
        assert!(result.streams.is_empty());
        assert_eq!(binding(None, &streams).status, "missing_id");
    }
}
