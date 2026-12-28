//! Inert native catalog metadata. DateTime wall ticks and source carriers are
//! preserved exactly; interpreting the source never converts local time to UTC.
use crate::{
    ncf_control_setup::{NcfControlSetupItem, NcfFluorochrome},
    ncf_saved_state::SavedField,
    ncf_spectral_palette::NcfSpectralPaletteItem,
    nrbf::{Document, Primitive, Value},
};
use serde::{Deserialize, Serialize};
const MAX_TICKS: u64 = 3_155_378_975_999_999_999;
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NativeDateTimeKind {
    Unspecified,
    Utc,
    Local,
    LocalAmbiguous,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum NativeDateTimeCarrier {
    Nrbf { date_data_hex: String },
    SqliteText { raw: String },
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeLibraryTimestamp {
    pub wall_ticks: String,
    pub kind: NativeDateTimeKind,
    pub carrier: NativeDateTimeCarrier,
}
impl NativeLibraryTimestamp {
    pub fn from_nrbf(date_data: u64) -> Result<Self, String> {
        let ticks = date_data & ((1u64 << 62) - 1);
        if ticks > MAX_TICKS {
            return Err("Native DateTime ticks exceed year 9999".into());
        }
        Ok(Self {
            wall_ticks: ticks.to_string(),
            kind: match date_data >> 62 {
                0 => NativeDateTimeKind::Unspecified,
                1 => NativeDateTimeKind::Utc,
                2 => NativeDateTimeKind::Local,
                _ => NativeDateTimeKind::LocalAmbiguous,
            },
            carrier: NativeDateTimeCarrier::Nrbf {
                date_data_hex: format!("{date_data:016x}"),
            },
        })
    }
    pub fn from_sqlite(raw: &str) -> Result<Self, String> {
        let ticks = parse_sqlite_ticks(raw)?;
        Ok(Self {
            wall_ticks: ticks.to_string(),
            kind: NativeDateTimeKind::Unspecified,
            carrier: NativeDateTimeCarrier::SqliteText { raw: raw.into() },
        })
    }
    pub fn validate(&self) -> Result<(), String> {
        let expected = match &self.carrier {
            NativeDateTimeCarrier::Nrbf { date_data_hex } => {
                if date_data_hex.len() != 16
                    || !date_data_hex
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                {
                    return Err("Invalid native DateTime carrier".into());
                }
                Self::from_nrbf(
                    u64::from_str_radix(date_data_hex, 16)
                        .map_err(|_| "Invalid native DateTime carrier")?,
                )?
            }
            NativeDateTimeCarrier::SqliteText { raw } => Self::from_sqlite(raw)?,
        };
        if &expected != self {
            return Err("Native DateTime projection disagrees with its exact carrier".into());
        }
        Ok(())
    }
    pub fn second_key(&self) -> Result<String, String> {
        self.validate()?;
        Ok((self
            .wall_ticks
            .parse::<u64>()
            .map_err(|_| "Invalid native DateTime ticks")?
            / 10_000_000)
            .to_string())
    }
}
fn parse_sqlite_ticks(raw: &str) -> Result<u64, String> {
    let b = raw.as_bytes();
    if !(b.len() == 19 || (21..=27).contains(&b.len()))
        || b.get(4) != Some(&b'-')
        || b.get(7) != Some(&b'-')
        || b.get(10) != Some(&b' ')
        || b.get(13) != Some(&b':')
        || b.get(16) != Some(&b':')
        || (b.len() > 19 && b[19] != b'.')
    {
        return Err("Unsupported native SQLite acquisition timestamp syntax".into());
    }
    let number = |a: usize, z: usize| -> Result<u64, String> {
        if !b[a..z].iter().all(u8::is_ascii_digit) {
            return Err("Invalid native SQLite timestamp digits".into());
        }
        Ok(b[a..z].iter().fold(0, |v, c| v * 10 + (c - b'0') as u64))
    };
    let (y, m, d, h, n, s) = (
        number(0, 4)?,
        number(5, 7)?,
        number(8, 10)?,
        number(11, 13)?,
        number(14, 16)?,
        number(17, 19)?,
    );
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    let months = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if y == 0
        || !(1..=12).contains(&m)
        || d == 0
        || d > months[(m - 1) as usize]
        || h > 23
        || n > 59
        || s > 59
    {
        return Err("Invalid native SQLite acquisition calendar value".into());
    }
    let prev = y - 1;
    let days = prev * 365 + prev / 4 - prev / 100
        + prev / 400
        + months[..(m - 1) as usize].iter().sum::<u64>()
        + d
        - 1;
    let fraction = if b.len() > 19 {
        number(20, b.len())? * 10u64.pow((27 - b.len()) as u32)
    } else {
        0
    };
    Ok(((days * 24 + h) * 3600 + n * 60 + s) * 10_000_000 + fraction)
}
pub fn timestamp_value(value: &Value) -> Result<NativeLibraryTimestamp, String> {
    match value {
        Value::Primitive(Primitive::DateTime(raw)) => NativeLibraryTimestamp::from_nrbf(*raw),
        _ => Err("Expected native NRBF DateTime primitive".into()),
    }
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeLibrarySourceMetadata {
    pub source_name: SavedField<String>,
    pub acquisition_time: SavedField<NativeLibraryTimestamp>,
    pub display_name: SavedField<String>,
    pub marker: SavedField<String>,
    pub control_type: SavedField<i32>,
    pub note: SavedField<String>,
}
fn check<T>(
    f: &SavedField<T>,
    validate: impl FnOnce(&T) -> Result<(), String>,
) -> Result<(), String> {
    match f {
        SavedField::Decoded { value } => validate(value),
        SavedField::Invalid { error } if error.is_empty() || error.len() > 4096 => {
            Err("Invalid native library metadata diagnostic".into())
        }
        _ => Ok(()),
    }
}
impl NativeLibrarySourceMetadata {
    pub fn validate(&self) -> Result<(), String> {
        for f in [
            &self.source_name,
            &self.display_name,
            &self.marker,
            &self.note,
        ] {
            check(f, |s| {
                if s.len() > 1_048_576 {
                    Err("Native library metadata string exceeds budget".into())
                } else {
                    Ok(())
                }
            })?;
        }
        check(&self.acquisition_time, NativeLibraryTimestamp::validate)?;
        check(&self.control_type, |_| Ok(()))
    }
}
pub fn validate_archive(value: &SavedField<NativeLibrarySourceMetadata>) -> Result<(), String> {
    check(value, NativeLibrarySourceMetadata::validate)
}
fn archive_from_value(
    value: serde_json::Value,
) -> Result<SavedField<NativeLibrarySourceMetadata>, String> {
    let decoded = serde_json::from_value(value.clone()).map_err(|e| e.to_string())?;
    crate::native_library::reject_unknown_fields(
        &value,
        &serde_json::to_value(&decoded).map_err(|e| e.to_string())?,
    )?;
    validate_archive(&decoded)?;
    Ok(decoded)
}
pub(crate) fn deserialize_archive<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<SavedField<NativeLibrarySourceMetadata>, D::Error> {
    archive_from_value(serde_json::Value::deserialize(d)?).map_err(serde::de::Error::custom)
}
pub(crate) fn deserialize_optional_archive<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<SavedField<NativeLibrarySourceMetadata>>, D::Error> {
    Option::<serde_json::Value>::deserialize(d)?
        .map(archive_from_value)
        .transpose()
        .map_err(serde::de::Error::custom)
}
pub(crate) fn deserialize_archive_map<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<
    Option<std::collections::BTreeMap<String, SavedField<NativeLibrarySourceMetadata>>>,
    D::Error,
> {
    Option::<std::collections::BTreeMap<String, serde_json::Value>>::deserialize(d)?
        .map(|m| {
            m.into_iter()
                .map(|(k, v)| archive_from_value(v).map(|v| (k, v)))
                .collect::<Result<_, _>>()
        })
        .transpose()
        .map_err(serde::de::Error::custom)
}
fn saved_string(value: &Option<String>, absent: &[String], name: &str) -> SavedField<String> {
    if absent.iter().any(|s| s == name) {
        SavedField::Missing
    } else {
        value
            .clone()
            .map(|value| SavedField::Decoded { value })
            .unwrap_or(SavedField::Null)
    }
}
fn dye_fields(f: &SavedField<NcfFluorochrome>) -> (SavedField<String>, SavedField<String>) {
    match f {
        SavedField::Decoded { value } => (
            saved_string(&value.display_name, &value.absent_fields, "_disPlayName"),
            saved_string(&value.marker, &value.absent_fields, "_marker"),
        ),
        SavedField::Missing => (SavedField::Missing, SavedField::Missing),
        SavedField::Null => (SavedField::Null, SavedField::Null),
        SavedField::Invalid { error } => (
            SavedField::Invalid {
                error: error.clone(),
            },
            SavedField::Invalid {
                error: error.clone(),
            },
        ),
    }
}
pub fn control_metadata(
    row: &NcfControlSetupItem,
    source_name: SavedField<String>,
    acquisition_time: SavedField<NativeLibraryTimestamp>,
    note: SavedField<String>,
) -> NativeLibrarySourceMetadata {
    let (display_name, marker) = dye_fields(&row.fluorochrome);
    NativeLibrarySourceMetadata {
        source_name,
        acquisition_time,
        display_name,
        marker,
        note,
        control_type: if row.absent_fields.iter().any(|s| s == "_controlType") {
            SavedField::Missing
        } else {
            row.control_type
                .map(|value| SavedField::Decoded { value })
                .unwrap_or(SavedField::Null)
        },
    }
}
pub fn library_metadata(row: &NcfSpectralPaletteItem) -> NativeLibrarySourceMetadata {
    let empty = || SavedField::Decoded {
        value: String::new(),
    };
    let (display_name, marker) = if row.is_unstained == (SavedField::Decoded { value: true }) {
        (empty(), empty())
    } else {
        match (&row.fluorochromes, &row.dye) {
            (SavedField::Decoded { value }, SavedField::Decoded { value: dye })
                if !value.items.is_empty() =>
            {
                let mut found = None;
                let mut failure = "Saved library fluorochromes have no exact dye match";
                for entry in &value.items {
                    match entry {
                        SavedField::Decoded { value: fluor }
                            if fluor.absent_fields.iter().any(|s| s == "_name") =>
                        {
                            failure="Saved library fluorochrome name is unavailable before exact dye match";
                            break;
                        }
                        SavedField::Decoded { value: fluor }
                            if fluor.name.as_deref() == Some(dye) =>
                        {
                            found = Some(entry);
                            break;
                        }
                        SavedField::Decoded { .. } => {}
                        _ => {
                            failure="Saved library fluorochrome row is unavailable before exact dye match";
                            break;
                        }
                    }
                }
                match found {
                    Some(f) => dye_fields(f),
                    None => {
                        let e = SavedField::Invalid {
                            error: failure.into(),
                        };
                        (e.clone(), e)
                    }
                }
            }
            (SavedField::Decoded { value }, _) if value.items.is_empty() => (empty(), empty()),
            (SavedField::Null, _) => (empty(), empty()),
            (SavedField::Invalid { error }, _) => {
                let e = SavedField::Invalid {
                    error: error.clone(),
                };
                (e.clone(), e)
            }
            _ => (SavedField::Missing, SavedField::Missing),
        }
    };
    NativeLibrarySourceMetadata {
        source_name: row.source_name.clone(),
        acquisition_time: row.acquisition_time.clone(),
        display_name,
        marker,
        control_type: row.control_type.clone(),
        note: row.notes.clone(),
    }
}
pub fn sample_notes(doc: &Document) -> Result<SavedField<String>, String> {
    let c = doc
        .root()?
        .as_class()
        .ok_or("Expected native SampleGraph")?;
    if c.metadata.name != "NovoCyte.ExpClass.SampleGraph" {
        return Err("Expected native SampleGraph notes owner".into());
    }
    let Some(v) = c.member("_notes") else {
        return Ok(SavedField::Missing);
    };
    Ok(match doc.resolve(v)? {
        Value::Null => SavedField::Null,
        Value::String(value) => SavedField::Decoded {
            value: value.clone(),
        },
        _ => SavedField::Invalid {
            error: "Expected native sample notes string".into(),
        },
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_ticks_and_kind() {
        for (raw, expected) in [
            ("0001-01-01 00:00:00", "0"),
            ("1970-01-01 00:00:00", "621355968000000000"),
            ("2000-02-29 12:34:56.1234567", "630874244961234567"),
            ("9999-12-31 23:59:59.9999999", "3155378975999999999"),
        ] {
            let t = NativeLibraryTimestamp::from_sqlite(raw).unwrap();
            assert_eq!(t.wall_ticks, expected);
            t.validate().unwrap();
            let ticks = expected.parse::<u64>().unwrap();
            for kind in 0..4 {
                let n = NativeLibraryTimestamp::from_nrbf(ticks | (kind << 62)).unwrap();
                assert_eq!(n.wall_ticks, expected);
                assert_eq!(n.second_key().unwrap(), t.second_key().unwrap());
                n.validate().unwrap();
            }
        }
    }
    #[test]
    fn reject_lossy_or_contradictory_carriers() {
        for s in [
            "2023-02-29 00:00:00",
            "2024-01-01T00:00:00Z",
            "2024-01-01 00:00:00.12345678",
            "0000-01-01 00:00:00",
            "2024-01-01 24:00:00",
        ] {
            assert!(NativeLibraryTimestamp::from_sqlite(s).is_err());
        }
        let mut t = NativeLibraryTimestamp::from_sqlite("2024-01-01 00:00:00.1").unwrap();
        t.wall_ticks.push('0');
        assert!(t.validate().is_err());
        assert!(NativeLibraryTimestamp::from_nrbf(MAX_TICKS + 1).is_err());
    }
}
