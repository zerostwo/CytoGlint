//! Saved acquisition inputs for spectral calibration, without native callbacks.
//!
//! PMT settings are not effective channel gains: instrument defaults, parameter
//! selection and voltage migration are separate dependencies. QC lot-ratio NaN
//! is a native sentinel and is represented explicitly instead of becoming null.
use crate::{
    ncf_saved_state::SavedField,
    nrbf::{BinaryType, Class, Document, Primitive, Value},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

pub const MAX_ACQUISITION_ITEMS: usize = 10_000;
const PREFIX: &str = "NovoCyte.ExpClass.";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct NcfAcquisitionCalibration {
    pub linear_gain: SavedField<bool>,
    pub pmt_gain_in_volts: SavedField<bool>,
    pub pmt_gain_is_gain: SavedField<bool>,
    pub channels: SavedField<NcfAcquisitionChannels>,
    pub laser_settings: SavedField<Vec<NcfAcquisitionLaser>>,
    pub qc_gain_info: SavedField<NcfAcquisitionQc>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfAcquisitionChannels {
    pub third_party: SavedField<bool>,
    pub dye_source_type: SavedField<bool>,
    pub rows: SavedField<Vec<NcfAcquisitionChannel>>,
    pub unchecked_lasers: SavedField<Vec<i32>>,
    pub unprojected_fields: Vec<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfAcquisitionChannel {
    pub row_index: usize,
    pub id: SavedField<i32>,
    /// The serialized name, without native fallback to the enum name.
    pub name: SavedField<String>,
    pub source_type: SavedField<i32>,
    /// Exact saved Single; 0 and -1 are retained, not substituted with defaults.
    pub pmt_gain: SavedField<f32>,
    pub enable_height: SavedField<bool>,
    /// Native EnableArea is serialized as `_enableWidth`.
    pub enable_area: SavedField<bool>,
    pub skip: SavedField<bool>,
    pub unprojected_fields: Vec<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfAcquisitionLaser {
    pub row_index: usize,
    pub id: SavedField<i32>,
    pub max_power: SavedField<f64>,
    pub power_percentage: SavedField<f64>,
    pub unprojected_fields: Vec<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfAcquisitionQc {
    pub lot_id: SavedField<String>,
    pub rows: SavedField<Vec<NcfAcquisitionQcRow>>,
    /// Includes `_qcTime`; the original timestamp remains in the source graph.
    pub unprojected_fields: Vec<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfAcquisitionQcRow {
    pub row_index: usize,
    pub channel_parameter: SavedField<String>,
    pub gain: SavedField<f64>,
    pub mfi: SavedField<f64>,
    pub lot_ratio: SavedField<SavedQcLotRatio>,
    pub unprojected_fields: Vec<String>,
}
/// NaN means native coefficient calculation omits lot-ratio division. No
/// coefficient is calculated by this data-only reader; raw NaN bits stay archived.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SavedQcLotRatio {
    Finite { value: f64 },
    Nan,
}
fn error(message: impl std::fmt::Display) -> String {
    format!("Unsupported NCF acquisition calibration: {message}")
}
fn checked(c: &Class) -> Result<&Class, String> {
    let mut seen = BTreeSet::new();
    if c.metadata.member_names.len() != c.values.len()
        || c.metadata.member_types.len() != c.values.len()
        || c.metadata
            .member_names
            .iter()
            .any(|name| !seen.insert(name))
    {
        return Err(error("duplicate or mismatched class members"));
    }
    Ok(c)
}
fn class<'a>(doc: &'a Document, value: &'a Value, expected: &str) -> Result<&'a Class, String> {
    let c = doc
        .resolve(value)?
        .as_class()
        .ok_or_else(|| error("expected class"))?;
    checked(c)?;
    if c.metadata.name != expected {
        return Err(error(format!("expected {expected}")));
    }
    Ok(c)
}
fn field<T>(
    doc: &Document,
    c: &Class,
    name: &str,
    parse: impl FnOnce(&Value) -> Result<T, String>,
) -> SavedField<T> {
    let Some(value) = c.member(name) else {
        return SavedField::Missing;
    };
    match doc.resolve(value) {
        Ok(Value::Null) => SavedField::Null,
        Ok(value) => match parse(value) {
            Ok(value) => SavedField::Decoded { value },
            Err(error) => SavedField::Invalid { error },
        },
        Err(error) => SavedField::Invalid { error },
    }
}
fn boolean(doc: &Document, c: &Class, name: &str) -> SavedField<bool> {
    field(doc, c, name, |v| match v {
        Value::Primitive(Primitive::Boolean(value)) => Ok(*value),
        _ => Err(error("expected Boolean")),
    })
}
fn string(doc: &Document, c: &Class, name: &str) -> SavedField<String> {
    field(doc, c, name, |v| match v {
        Value::String(value) => Ok(value.clone()),
        _ => Err(error("expected String")),
    })
}
fn double(doc: &Document, c: &Class, name: &str) -> SavedField<f64> {
    field(doc, c, name, |v| match v {
        Value::Primitive(Primitive::Double(value)) if value.is_finite() => Ok(*value),
        _ => Err(error("expected finite Double")),
    })
}
fn integer(value: &Value) -> Result<i32, String> {
    match value {
        Value::Primitive(Primitive::Int32(value)) => Ok(*value),
        _ => Err(error("expected Int32")),
    }
}
fn enumeration(doc: &Document, value: &Value, expected: &str) -> Result<i32, String> {
    let v = doc.resolve(value)?;
    if matches!(v, Value::Primitive(_)) {
        return integer(v);
    }
    let c = class(doc, v, expected)?;
    if c.metadata.member_names != ["value__"] {
        return Err(error("invalid enum fields"));
    }
    integer(doc.resolve(&c.values[0])?)
}
fn enum_field(doc: &Document, c: &Class, field_name: &str, enum_name: &str) -> SavedField<i32> {
    field(doc, c, field_name, |v| {
        enumeration(doc, v, &format!("{PREFIX}{enum_name}"))
    })
}
fn unprojected(c: &Class, projected: &[&str]) -> Vec<String> {
    c.metadata
        .member_names
        .iter()
        .filter(|s| !projected.contains(&s.as_str()))
        .cloned()
        .collect()
}
pub(crate) fn list<'a>(
    doc: &'a Document,
    value: &'a Value,
    item: &str,
    derived: Option<&str>,
) -> Result<&'a [Value], String> {
    let c = doc
        .resolve(value)?
        .as_class()
        .ok_or_else(|| error("expected list"))?;
    checked(c)?;
    let (size_name, items_name) = if let Some(derived) = derived {
        if c.metadata.name != derived || c.member("_items").is_some() || c.member("_size").is_some()
        {
            return Err(error("unsupported derived-list layout"));
        }
        ("List`1+_size", "List`1+_items")
    } else {
        let prefix = format!("System.Collections.Generic.List`1[[{item},");
        let assembly = c
            .metadata
            .name
            .strip_prefix(&prefix)
            .and_then(|s| s.strip_suffix("]]"));
        if !assembly.is_some_and(|s| !s.trim().is_empty() && !s.contains(['[', ']'])) {
            return Err(error(format!("expected List<{item}>")));
        }
        ("_size", "_items")
    };
    let get = |name| {
        c.member(name)
            .ok_or_else(|| error(format!("missing {name}")))
            .and_then(|v| doc.resolve(v))
    };
    let size = integer(get(size_name)?)?;
    let a = get(items_name)?
        .as_array()
        .ok_or_else(|| error("expected list item array"))?;
    if size < 0
        || size as usize > a.values.len()
        || a.values.len() > MAX_ACQUISITION_ITEMS
        || a.dimensions != [a.values.len()]
        || (!a.lower_bounds.is_empty() && a.lower_bounds != [0])
        || !match &a.element_type {
            BinaryType::Object => true,
            BinaryType::Class { name, .. } => name == item,
            _ => false,
        }
    {
        return Err(error("invalid list dimensions, element type, or count"));
    }
    Ok(&a.values[..size as usize])
}
fn channel(doc: &Document, v: &Value, row_index: usize) -> Result<NcfAcquisitionChannel, String> {
    let c = class(doc, v, "NovoCyte.ExpClass.FLChannel")?;
    Ok(NcfAcquisitionChannel {
        row_index,
        id: enum_field(doc, c, "_id", "FLChannelID"),
        name: string(doc, c, "_name"),
        source_type: enum_field(doc, c, "_sourceType", "FLChannel+FLChannelSourceType"),
        pmt_gain: field(doc, c, "_pmtGain", |v| match v {
            Value::Primitive(Primitive::Single(value)) if value.is_finite() => Ok(*value),
            _ => Err(error("expected finite Single PMT gain")),
        }),
        enable_height: boolean(doc, c, "_enableHeight"),
        enable_area: boolean(doc, c, "_enableWidth"),
        skip: boolean(doc, c, "_skip"),
        unprojected_fields: unprojected(
            c,
            &[
                "_id",
                "_name",
                "_sourceType",
                "_pmtGain",
                "_enableHeight",
                "_enableWidth",
                "_skip",
            ],
        ),
    })
}
fn channels(doc: &Document, v: &Value) -> Result<NcfAcquisitionChannels, String> {
    let c = class(doc, v, "NovoCyte.ExpClass.FLChannelConfig")?;
    Ok(NcfAcquisitionChannels {
        third_party: boolean(doc, c, "Null"),
        dye_source_type: boolean(doc, c, "_isDyeSourceType"),
        rows: field(doc, c, "_list", |v| {
            list(doc, v, "NovoCyte.ExpClass.FLChannel", None)?
                .iter()
                .enumerate()
                .map(|(i, v)| channel(doc, v, i))
                .collect()
        }),
        unchecked_lasers: field(doc, c, "_unCheckedLasers", |v| {
            list(doc, v, "NovoCyte.ExpClass.Laser", None)?
                .iter()
                .map(|v| enumeration(doc, v, "NovoCyte.ExpClass.Laser"))
                .collect()
        }),
        unprojected_fields: unprojected(
            c,
            &["Null", "_isDyeSourceType", "_list", "_unCheckedLasers"],
        ),
    })
}
fn laser(doc: &Document, v: &Value, row_index: usize) -> Result<NcfAcquisitionLaser, String> {
    let c = class(doc, v, "NovoCyte.ExpClass.LaserPowerSetting")?;
    Ok(NcfAcquisitionLaser {
        row_index,
        id: enum_field(doc, c, "_id", "Laser"),
        max_power: double(doc, c, "_maxPower"),
        power_percentage: double(doc, c, "_powerPercentage"),
        unprojected_fields: unprojected(c, &["_id", "_maxPower", "_powerPercentage"]),
    })
}
fn qc_row(doc: &Document, v: &Value, row_index: usize) -> Result<NcfAcquisitionQcRow, String> {
    let c = class(doc, v, "NovoCyte.ExpClass.QcGainCoefInfoItem")?;
    Ok(NcfAcquisitionQcRow {
        row_index,
        channel_parameter: string(doc, c, "_channelPara"),
        gain: double(doc, c, "_gain"),
        mfi: double(doc, c, "_mfi"),
        lot_ratio: field(doc, c, "_lotRatio", |v| match v {
            Value::Primitive(Primitive::Double(value)) if value.is_nan() => {
                Ok(SavedQcLotRatio::Nan)
            }
            Value::Primitive(Primitive::Double(value)) if value.is_finite() => {
                Ok(SavedQcLotRatio::Finite { value: *value })
            }
            _ => Err(error("expected finite Double or NaN lot ratio")),
        }),
        unprojected_fields: unprojected(c, &["_channelPara", "_gain", "_mfi", "_lotRatio"]),
    })
}
fn qc(doc: &Document, v: &Value) -> Result<NcfAcquisitionQc, String> {
    let c = class(doc, v, "NovoCyte.ExpClass.QcGainCoefInfo")?;
    Ok(NcfAcquisitionQc {
        lot_id: string(doc, c, "_qcLotId"),
        rows: field(doc, c, "_qcGainCoefInfoItems", |v| {
            list(doc, v, "NovoCyte.ExpClass.QcGainCoefInfoItem", None)?
                .iter()
                .enumerate()
                .map(|(i, v)| qc_row(doc, v, i))
                .collect()
        }),
        unprojected_fields: unprojected(c, &["_qcLotId", "_qcGainCoefInfoItems"]),
    })
}
/// Parse an inert NRBF SampleGraph and project acquisition calibration inputs.
pub fn inspect_graph(bytes: &[u8]) -> Result<NcfAcquisitionCalibration, String> {
    let doc = crate::nrbf::parse(bytes)?;
    let root = doc
        .resolve(doc.root()?)?
        .as_class()
        .ok_or_else(|| error("expected SampleGraph class"))?;
    inspect(&doc, root)
}

/// Project acquisition inputs without modifying references, matrices or events.
/// Missing fields remain missing; no constructors or serializer callbacks run.
pub fn inspect(doc: &Document, sample_graph: &Class) -> Result<NcfAcquisitionCalibration, String> {
    let c = checked(sample_graph)?;
    if c.metadata.name != "NovoCyte.ExpClass.SampleGraph" {
        return Err(error("expected SampleGraph"));
    }
    Ok(NcfAcquisitionCalibration {
        linear_gain: boolean(doc, c, "_isLinearGain"),
        pmt_gain_in_volts: boolean(doc, c, "_pmtGainInVolts"),
        pmt_gain_is_gain: boolean(doc, c, "_pmtGainIsGain"),
        channels: field(doc, c, "_flChannelConfig", |v| channels(doc, v)),
        laser_settings: field(doc, c, "_laserPowerSettings", |v| {
            list(
                doc,
                v,
                "NovoCyte.ExpClass.LaserPowerSetting",
                Some("NovoCyte.ExpClass.LaserPowerSettings"),
            )?
            .iter()
            .enumerate()
            .map(|(i, v)| laser(doc, v, i))
            .collect()
        }),
        qc_gain_info: field(doc, c, "_qcGainCoefInfo", |v| qc(doc, v)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nrbf::{Array, ClassMetadata};
    use std::{collections::BTreeMap, sync::Arc};
    fn object(name: &str, fields: Vec<(&str, Value)>) -> Value {
        Value::Class(Class {
            metadata: Arc::new(ClassMetadata {
                name: name.into(),
                library_id: Some(1),
                member_names: fields.iter().map(|(k, _)| (*k).into()).collect(),
                member_types: vec![BinaryType::Object; fields.len()],
            }),
            values: fields.into_iter().map(|(_, v)| v).collect(),
        })
    }
    fn int(value: i32) -> Value {
        Value::Primitive(Primitive::Int32(value))
    }
    fn double_value(value: f64) -> Value {
        Value::Primitive(Primitive::Double(value))
    }
    fn boolean_value(value: bool) -> Value {
        Value::Primitive(Primitive::Boolean(value))
    }
    fn sequence(item: &str, derived: Option<&str>, values: Vec<Value>, size: usize) -> Value {
        let name = derived
            .map(str::to_owned)
            .unwrap_or_else(|| format!("System.Collections.Generic.List`1[[{item}, NovoExpress]]"));
        let (size_key, items_key) = if derived.is_some() {
            ("List`1+_size", "List`1+_items")
        } else {
            ("_size", "_items")
        };
        object(
            &name,
            vec![
                (size_key, int(size as i32)),
                (
                    items_key,
                    Value::Array(Array {
                        dimensions: vec![values.len()],
                        lower_bounds: vec![0],
                        element_type: BinaryType::Class {
                            name: item.into(),
                            library_id: 1,
                        },
                        values,
                    }),
                ),
            ],
        )
    }
    fn document() -> Document {
        Document {
            root_id: 1,
            objects: BTreeMap::new(),
            libraries: BTreeMap::new(),
        }
    }
    fn graph(fields: Vec<(&str, Value)>) -> NcfAcquisitionCalibration {
        inspect(
            &document(),
            object("NovoCyte.ExpClass.SampleGraph", fields)
                .as_class()
                .unwrap(),
        )
        .unwrap()
    }
    fn decoded<T>(value: SavedField<T>) -> T {
        match value {
            SavedField::Decoded { value } => value,
            _ => panic!("expected decoded field"),
        }
    }
    fn qc_info(rows: Vec<Value>) -> Value {
        object(
            "NovoCyte.ExpClass.QcGainCoefInfo",
            vec![
                ("_qcLotId", Value::String(" QC lot ".into())),
                ("_qcTime", Value::Primitive(Primitive::DateTime(123))),
                (
                    "_qcGainCoefInfoItems",
                    sequence(
                        "NovoCyte.ExpClass.QcGainCoefInfoItem",
                        None,
                        rows.clone(),
                        rows.len(),
                    ),
                ),
            ],
        )
    }
    fn qc_item(ratio: Value) -> Value {
        object(
            "NovoCyte.ExpClass.QcGainCoefInfoItem",
            vec![
                ("_channelPara", Value::String("BL1-H".into())),
                ("_gain", double_value(250.)),
                ("_mfi", double_value(12000.)),
                ("_lotRatio", ratio),
            ],
        )
    }
    #[test]
    fn absent_null_false_zero_and_old_projection_remain_distinct() {
        let actual = graph(vec![
            ("_isLinearGain", boolean_value(false)),
            ("_pmtGainInVolts", Value::Null),
        ]);
        assert_eq!(actual.linear_gain, SavedField::Decoded { value: false });
        assert_eq!(actual.pmt_gain_in_volts, SavedField::Null);
        assert_eq!(actual.pmt_gain_is_gain, SavedField::Missing);
        assert_eq!(actual.channels, SavedField::Missing);
        assert_eq!(
            serde_json::from_str::<NcfAcquisitionCalibration>("{}").unwrap(),
            NcfAcquisitionCalibration::default()
        );
    }
    #[test]
    fn gain_settings_are_preserved_without_native_name_or_default_substitution() {
        let rows = vec![
            object(
                "NovoCyte.ExpClass.FLChannel",
                vec![
                    ("_id", int(8)),
                    ("_name", Value::Null),
                    ("_pmtGain", Value::Primitive(Primitive::Single(-1.))),
                    ("_enableWidth", boolean_value(true)),
                    ("_enableHeight", boolean_value(false)),
                    ("_skip", boolean_value(false)),
                    ("_sourceType", int(0)),
                    ("_dye", Value::String("X".into())),
                ],
            ),
            object(
                "NovoCyte.ExpClass.FLChannel",
                vec![
                    ("_id", int(8)),
                    ("_name", Value::String("".into())),
                    ("_pmtGain", Value::Primitive(Primitive::Single(0.))),
                ],
            ),
        ];
        let channels = object(
            "NovoCyte.ExpClass.FLChannelConfig",
            vec![
                ("Null", boolean_value(false)),
                (
                    "_list",
                    sequence("NovoCyte.ExpClass.FLChannel", None, rows, 2),
                ),
                (
                    "_unCheckedLasers",
                    sequence(
                        "NovoCyte.ExpClass.Laser",
                        None,
                        vec![
                            object("NovoCyte.ExpClass.Laser", vec![("value__", int(3))]),
                            int(3),
                        ],
                        2,
                    ),
                ),
            ],
        );
        let actual = decoded(graph(vec![("_flChannelConfig", channels)]).channels);
        assert_eq!(actual.third_party, SavedField::Decoded { value: false });
        assert_eq!(actual.dye_source_type, SavedField::Missing);
        assert_eq!(
            actual.unchecked_lasers,
            SavedField::Decoded { value: vec![3, 3] }
        );
        let rows = decoded(actual.rows);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].name, SavedField::Null);
        assert_eq!(rows[1].name, SavedField::Decoded { value: "".into() });
        assert_eq!(rows[0].pmt_gain, SavedField::Decoded { value: -1. });
        assert_eq!(rows[1].pmt_gain, SavedField::Decoded { value: 0. });
        assert_eq!(rows[0].enable_area, SavedField::Decoded { value: true });
        assert_eq!(rows[0].unprojected_fields, ["_dye"]);
    }
    #[test]
    fn qc_nan_lot_ratio_is_explicit_and_json_roundtrips() {
        let rows = vec![
            qc_item(double_value(f64::NAN)),
            qc_item(double_value(0.)),
            qc_item(Value::Null),
            qc_item(int(2)),
            qc_item(double_value(f64::INFINITY)),
        ];
        let actual = graph(vec![("_qcGainCoefInfo", qc_info(rows))]);
        let qc = decoded(actual.qc_gain_info.clone());
        assert_eq!(
            qc.lot_id,
            SavedField::Decoded {
                value: " QC lot ".into()
            }
        );
        assert_eq!(qc.unprojected_fields, ["_qcTime"]);
        let rows = decoded(qc.rows);
        assert_eq!(
            rows[0].lot_ratio,
            SavedField::Decoded {
                value: SavedQcLotRatio::Nan
            }
        );
        assert_eq!(
            rows[1].lot_ratio,
            SavedField::Decoded {
                value: SavedQcLotRatio::Finite { value: 0. }
            }
        );
        assert_eq!(rows[2].lot_ratio, SavedField::Null);
        assert!(matches!(rows[3].lot_ratio, SavedField::Invalid { .. }));
        assert!(matches!(rows[4].lot_ratio, SavedField::Invalid { .. }));
        assert_eq!(rows[3].mfi, SavedField::Decoded { value: 12000. });
        let json = serde_json::to_string(&actual).unwrap();
        assert!(json.contains("nan"));
        assert_eq!(
            serde_json::from_str::<NcfAcquisitionCalibration>(&json).unwrap(),
            actual
        );
    }
    #[test]
    fn derived_laser_list_reads_active_range_and_preserves_finite_sentinels() {
        let laser = object(
            "NovoCyte.ExpClass.LaserPowerSetting",
            vec![
                ("_id", int(-1)),
                ("_maxPower", double_value(-2.)),
                ("_powerPercentage", double_value(0.)),
            ],
        );
        let value = sequence(
            "NovoCyte.ExpClass.LaserPowerSetting",
            Some("NovoCyte.ExpClass.LaserPowerSettings"),
            vec![laser, Value::Reference(999)],
            1,
        );
        let rows = decoded(graph(vec![("_laserPowerSettings", value)]).laser_settings);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, SavedField::Decoded { value: -1 });
        assert_eq!(rows[0].max_power, SavedField::Decoded { value: -2. });
        assert_eq!(rows[0].power_percentage, SavedField::Decoded { value: 0. });
    }
    #[test]
    fn malformed_auxiliary_does_not_erase_other_fields() {
        let wrong_channel = object(
            "NovoCyte.ExpClass.FLChannel",
            vec![
                ("_id", object("UnexpectedEnum", vec![("value__", int(3))])),
                ("_pmtGain", double_value(20.)),
                ("_skip", boolean_value(true)),
            ],
        );
        let channels = object(
            "NovoCyte.ExpClass.FLChannelConfig",
            vec![
                (
                    "_list",
                    sequence("NovoCyte.ExpClass.FLChannel", None, vec![wrong_channel], 1),
                ),
                ("_unCheckedLasers", Value::Reference(999)),
            ],
        );
        let actual = graph(vec![
            ("_isLinearGain", boolean_value(true)),
            ("_qcGainCoefInfo", Value::Reference(999)),
            ("_flChannelConfig", channels),
        ]);
        assert!(matches!(actual.qc_gain_info, SavedField::Invalid { .. }));
        assert_eq!(actual.linear_gain, SavedField::Decoded { value: true });
        let channels = decoded(actual.channels);
        assert!(matches!(
            channels.unchecked_lasers,
            SavedField::Invalid { .. }
        ));
        let rows = decoded(channels.rows);
        assert!(matches!(rows[0].id, SavedField::Invalid { .. }));
        assert!(matches!(rows[0].pmt_gain, SavedField::Invalid { .. }));
        assert_eq!(rows[0].skip, SavedField::Decoded { value: true });
    }
    #[test]
    fn structural_errors_and_wrong_identities_are_bounded() {
        let malformed = vec![
            object(
                "NovoCyte.ExpClass.LaserPowerSettings",
                vec![("_size", int(0)), ("_items", Value::Null)],
            ),
            sequence(
                "NovoCyte.ExpClass.LaserPowerSetting",
                Some("NovoCyte.ExpClass.LaserPowerSettings"),
                vec![],
                1,
            ),
            sequence(
                "WrongItem",
                Some("NovoCyte.ExpClass.LaserPowerSettings"),
                vec![],
                0,
            ),
            sequence(
                "NovoCyte.ExpClass.LaserPowerSetting",
                Some("WrongContainer"),
                vec![],
                0,
            ),
            sequence(
                "NovoCyte.ExpClass.LaserPowerSetting",
                Some("NovoCyte.ExpClass.LaserPowerSettings"),
                vec![Value::Null; MAX_ACQUISITION_ITEMS + 1],
                0,
            ),
            sequence(
                "NovoCyte.ExpClass.LaserPowerSetting",
                Some("NovoCyte.ExpClass.LaserPowerSettings"),
                vec![object(
                    "NovoCyte.ExpClass.LaserPowerSetting",
                    vec![("_id", int(0)), ("_id", int(1))],
                )],
                1,
            ),
        ];
        for value in malformed {
            assert!(matches!(
                graph(vec![("_laserPowerSettings", value)]).laser_settings,
                SavedField::Invalid { .. }
            ));
        }
        assert!(inspect(&document(), object("Other", vec![]).as_class().unwrap()).is_err());
        assert!(inspect(
            &document(),
            object(
                "NovoCyte.ExpClass.SampleGraph",
                vec![
                    ("_isLinearGain", boolean_value(true)),
                    ("_isLinearGain", boolean_value(false))
                ]
            )
            .as_class()
            .unwrap()
        )
        .is_err());
    }
    #[test]
    fn repeated_object_references_remain_distinct_ordered_rows() {
        let mut doc = document();
        doc.objects.insert(9, qc_item(double_value(2.)));
        let root = object(
            "NovoCyte.ExpClass.SampleGraph",
            vec![(
                "_qcGainCoefInfo",
                qc_info(vec![Value::Reference(9), Value::Reference(9)]),
            )],
        );
        let rows = decoded(
            decoded(
                inspect(&doc, root.as_class().unwrap())
                    .unwrap()
                    .qc_gain_info,
            )
            .rows,
        );
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].row_index, 0);
        assert_eq!(rows[1].row_index, 1);
        assert_eq!(rows[0].channel_parameter, rows[1].channel_parameter);
    }
}
