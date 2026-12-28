//! Physical fluorescence membership for native library import. This is not the
//! gain-channel or plotted-parameter selection. No model or source data changes.
use crate::{
    ncf_acquisition_calibration::NcfAcquisitionCalibration,
    ncf_acquisition_instrument::{channel_laser, SavedAcquisitionInstrument},
    ncf_acquisition_selection::channel_name,
    ncf_saved_state::SavedField,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct NativeImportChannels {
    /// Canonical numeric set order, NOT the native display/projection order.
    pub enabled_channel_ids: Vec<i32>,
    pub present_laser_ids: Vec<i32>,
    pub rows: Vec<ImportChannelDecision>,
    pub defaulted_fields: Vec<String>,
    pub restored_fields: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ImportChannelDecision {
    pub config_row_index: usize,
    pub id: i32,
    pub name: String,
    pub included: bool,
    pub reason: ImportChannelReason,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ImportChannelReason {
    EnabledFluorescence,
    NonFluorescence,
    Disabled,
    LaserAbsent,
}
fn err(s: impl std::fmt::Display) -> String {
    format!("Unsupported native import channel evidence: {s}")
}
fn known<'a, T>(v: &'a SavedField<T>, name: &str) -> Result<&'a T, String> {
    match v {
        SavedField::Decoded { value } => Ok(value),
        SavedField::Missing => Err(err(format!("missing {name}"))),
        SavedField::Null => Err(err(format!("null {name}"))),
        SavedField::Invalid { error } => Err(err(format!("invalid {name}: {error}"))),
    }
}
fn boolean(v: &SavedField<bool>, name: String, defaults: &mut Vec<String>) -> Result<bool, String> {
    if matches!(v, SavedField::Missing) {
        // FormatterServices supplies the CLR zero value, not the constructor.
        defaults.push(name);
        Ok(false)
    } else {
        known(v, &name).copied()
    }
}
fn is_fluorescence(id: i32, name: &str) -> bool {
    !(-3..=0).contains(&id)
        && !matches!(name.split(' ').next(), Some("FS" | "SS"))
        && ![
            "FSC",
            "SSC",
            "BSSC",
            "VSSC",
            "LightLoss (Imaging)",
            "LightLoss (Violet)",
        ]
        .iter()
        .any(|p| name.starts_with(p))
        && !name
            .get(..4)
            .is_some_and(|p| p.eq_ignore_ascii_case("TIME"))
}
/// Membership only. Preserves diagnostic row order and rejects unsupported
/// enabled physical enums instead of deriving a laser from a display label.
/// SourceType, Skip, unchecked lasers and plotted parameters do not enter the
/// native enabled-channel predicate; unchecked lasers affect power checks later.
pub fn resolve(
    raw: &NcfAcquisitionCalibration,
    instrument: &SavedField<SavedAcquisitionInstrument>,
) -> Result<NativeImportChannels, String> {
    let config = known(&raw.channels, "FLChannelConfig")?;
    let rows = known(&config.rows, "FLChannelConfig rows")?;
    let instrument = known(instrument, "source instrument")?;
    let lasers = known(&instrument.lasers, "source laser configuration")?;
    if rows.len() > 10_000 || lasers.len() > 10_000 {
        return Err(err("too many channels or lasers"));
    }
    let mut present = BTreeSet::new();
    for laser in lasers {
        let id = *known(&laser.id, "physical laser ID")?;
        if !(-1..=4).contains(&id) {
            return Err(err(format!("unknown physical laser ID {id}")));
        }
        if id >= 0 {
            present.insert(id);
        }
    }
    let mut out = NativeImportChannels {
        enabled_channel_ids: vec![],
        present_laser_ids: present.iter().copied().collect(),
        rows: vec![],
        defaulted_fields: vec![],
        restored_fields: vec![],
    };
    let mut enabled = BTreeSet::new();
    for row in rows {
        let id = match &row.id {
            SavedField::Missing => {
                out.defaulted_fields
                    .push(format!("channels[{}]._id", row.row_index));
                0
            }
            v => *known(v, "FLChannel ID")?,
        };
        let name = match &row.name {
            SavedField::Decoded { value } if !value.is_empty() => value.clone(),
            SavedField::Missing | SavedField::Null | SavedField::Decoded { .. } => {
                out.restored_fields
                    .push(format!("channels[{}]._name:enum_fallback", row.row_index));
                channel_name(id)
            }
            v => known(v, "FLChannel name")?.clone(),
        };
        let reason = if !is_fluorescence(id, &name) {
            ImportChannelReason::NonFluorescence
        } else if !boolean(
            &row.enable_height,
            format!("channels[{}]._enableHeight", row.row_index),
            &mut out.defaulted_fields,
        )? && !boolean(
            &row.enable_area,
            format!("channels[{}]._enableWidth", row.row_index),
            &mut out.defaulted_fields,
        )? {
            ImportChannelReason::Disabled
        } else {
            if !matches!(id, 1..=33 | 108..=114 | 205..=208 | 309..=318 | 407..=411 | 509..=519) {
                return Err(err(format!("unknown enabled physical channel ID {id}")));
            }
            if present.contains(&channel_laser(instrument, id)?) {
                enabled.insert(id);
                ImportChannelReason::EnabledFluorescence
            } else {
                ImportChannelReason::LaserAbsent
            }
        };
        out.rows.push(ImportChannelDecision {
            config_row_index: row.row_index,
            id,
            name,
            included: reason == ImportChannelReason::EnabledFluorescence,
            reason,
        });
    }
    out.enabled_channel_ids = enabled.into_iter().collect();
    Ok(out)
}
