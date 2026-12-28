//! Inert instrument evidence for native reference import. No deserialization
//! callbacks, hardware defaults, configuration normalization or compatibility
//! decisions run here. The original NRBF archive remains the byte authority.
use crate::{
    ncf_acquisition_instrument::SavedInstrumentPower,
    ncf_saved_state::SavedField,
    nrbf::{BinaryType, Class, Document, Primitive, Value},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

const LIMIT: usize = 10_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SavedImportInstrumentKind {
    Full,
    Lite,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedImportInstrumentContext {
    pub full: SavedField<SavedImportInstrument>,
    pub lite: SavedField<SavedImportInstrument>,
}

impl SavedImportInstrumentContext {
    /// Native library getters prefer a non-null Lite carrier. A malformed Lite
    /// carrier is not permission to silently substitute a full instrument.
    /// Both raw carriers remain available, including explicit nulls.
    pub fn preferred(&self) -> &SavedField<SavedImportInstrument> {
        match self.lite {
            SavedField::Missing | SavedField::Null => &self.full,
            _ => &self.lite,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedImportInstrument {
    pub kind: SavedImportInstrumentKind,
    pub novo_cyte_type: SavedField<i32>,
    pub advanteon_type: SavedField<i32>,
    pub config_name: SavedField<String>,
    /// Only full instruments have this member; it is not a Lite default.
    pub for_cyte2: SavedField<bool>,
    pub system_information: SavedField<Vec<Option<String>>>,
    /// Full: index 3 of the saved system array. Lite: exact _cytometerSN.
    /// A short full array is Invalid, not an empty or guessed serial number.
    pub serial_number: SavedField<String>,
    pub laser_config: SavedField<SavedImportLaserConfig>,
    pub unprojected_fields: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedImportLaserConfig {
    /// Preserve null/missing list and malformed individual entries separately.
    pub rows: SavedField<Vec<SavedField<SavedImportLaser>>>,
    pub unprojected_fields: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedImportLaser {
    pub id: SavedField<i32>,
    pub location: SavedField<i32>,
    pub power: SavedField<SavedInstrumentPower>,
    pub unprojected_fields: Vec<String>,
}

/// Bounded inert archive validation; unavailable evidence remains unavailable.
/// This validates representation, not compatibility with any recipient.
pub fn validate_archive(value: &SavedField<SavedImportInstrumentContext>) -> Result<(), String> {
    fn field<T>(v: &SavedField<T>, valid: impl FnOnce(&T) -> bool) -> bool {
        match v {
            SavedField::Missing | SavedField::Null => true,
            SavedField::Invalid { error } => !error.is_empty() && error.len() <= 16384,
            SavedField::Decoded { value } => valid(value),
        }
    }
    fn names(v: &[String]) -> bool {
        v.len() <= LIMIT && v.iter().all(|s| s.len() <= 4096)
    }
    fn instrument(v: &SavedImportInstrument, kind: SavedImportInstrumentKind) -> bool {
        v.kind == kind
            && field(&v.novo_cyte_type, |_| true)
            && field(&v.advanteon_type, |_| true)
            && field(&v.config_name, |s| s.len() <= 4096)
            && field(&v.for_cyte2, |_| true)
            && field(&v.system_information, |rows| {
                rows.len() <= LIMIT && rows.iter().flatten().all(|s| s.len() <= 4096)
            })
            && field(&v.serial_number, |s| s.len() <= 4096)
            && names(&v.unprojected_fields)
            && field(&v.laser_config, |config| {
                names(&config.unprojected_fields)
                    && field(&config.rows, |rows| {
                        rows.len() <= LIMIT
                            && rows.iter().all(|row| {
                                field(row, |row| {
                                    field(&row.id, |_| true)
                                        && field(&row.location, |_| true)
                                        && field(&row.power, |power| match power {
                                            SavedInstrumentPower::Finite { value } => {
                                                value.is_finite()
                                            }
                                            SavedInstrumentPower::Nan => true,
                                        })
                                        && names(&row.unprojected_fields)
                                })
                            })
                    })
            })
    }
    if !field(value, |context| {
        field(&context.full, |v| {
            instrument(v, SavedImportInstrumentKind::Full)
        }) && field(&context.lite, |v| {
            instrument(v, SavedImportInstrumentKind::Lite)
        })
    }) {
        return Err("Native import instrument archive is invalid or exceeds bounds".into());
    }
    Ok(())
}

fn archive_from_value(
    value: serde_json::Value,
) -> Result<SavedField<SavedImportInstrumentContext>, String> {
    let decoded = serde_json::from_value(value.clone()).map_err(|e| e.to_string())?;
    // SavedField and SavedInstrumentPower predate the strict archive contract.
    // Compare nested keys before their permissive decoders can discard data.
    crate::native_library::reject_unknown_fields(
        &value,
        &serde_json::to_value(&decoded).map_err(|e| e.to_string())?,
    )?;
    validate_archive(&decoded)?;
    Ok(decoded)
}

pub(crate) fn deserialize_optional_archive<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<SavedField<SavedImportInstrumentContext>>, D::Error> {
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    value
        .map(archive_from_value)
        .transpose()
        .map_err(serde::de::Error::custom)
}

pub(crate) fn deserialize_archive_map<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<
    Option<std::collections::BTreeMap<String, SavedField<SavedImportInstrumentContext>>>,
    D::Error,
> {
    let values =
        Option::<std::collections::BTreeMap<String, serde_json::Value>>::deserialize(deserializer)?;
    values
        .map(|values| {
            values
                .into_iter()
                .map(|(key, value)| archive_from_value(value).map(|value| (key, value)))
                .collect::<Result<_, _>>()
        })
        .transpose()
        .map_err(serde::de::Error::custom)
}

fn err(message: impl std::fmt::Display) -> String {
    format!("Unsupported saved import instrument: {message}")
}
fn checked(c: &Class) -> Result<&Class, String> {
    if c.metadata.member_names.len() != c.values.len()
        || c.metadata.member_types.len() != c.values.len()
        || c.metadata
            .member_names
            .iter()
            .collect::<BTreeSet<_>>()
            .len()
            != c.values.len()
    {
        return Err(err("duplicate or mismatched members"));
    }
    Ok(c)
}
fn class<'a>(d: &'a Document, v: &'a Value, name: &str) -> Result<&'a Class, String> {
    let c = checked(
        d.resolve(v)?
            .as_class()
            .ok_or_else(|| err("expected class"))?,
    )?;
    if c.metadata.name != name {
        return Err(err(format!("expected {name}")));
    }
    Ok(c)
}
fn value_field<T>(
    d: &Document,
    v: &Value,
    parse: impl FnOnce(&Value) -> Result<T, String>,
) -> SavedField<T> {
    match d.resolve(v) {
        Ok(Value::Null) => SavedField::Null,
        Ok(v) => match parse(v) {
            Ok(value) => SavedField::Decoded { value },
            Err(error) => SavedField::Invalid { error },
        },
        Err(error) => SavedField::Invalid { error },
    }
}
fn field<T>(
    d: &Document,
    c: &Class,
    n: &str,
    parse: impl FnOnce(&Value) -> Result<T, String>,
) -> SavedField<T> {
    c.member(n)
        .map(|v| value_field(d, v, parse))
        .unwrap_or(SavedField::Missing)
}
fn int(v: &Value) -> Result<i32, String> {
    match v {
        Value::Primitive(Primitive::Int32(value)) => Ok(*value),
        _ => Err(err("expected Int32")),
    }
}
fn string(v: &Value) -> Result<String, String> {
    match v {
        Value::String(value) => Ok(value.clone()),
        _ => Err(err("expected String")),
    }
}
fn enumeration(d: &Document, v: &Value, name: &str) -> Result<i32, String> {
    if matches!(v, Value::Primitive(_)) {
        return int(v);
    }
    let c = class(d, v, name)?;
    if c.metadata.member_names != ["value__"] {
        return Err(err("invalid enum shape"));
    }
    int(d.resolve(&c.values[0])?)
}
fn array<'a>(v: &'a Value, item: &str) -> Result<&'a [Value], String> {
    let a = v.as_array().ok_or_else(|| err("expected array"))?;
    if a.values.len() > LIMIT
        || a.dimensions != [a.values.len()]
        || (!a.lower_bounds.is_empty() && a.lower_bounds != [0])
    {
        return Err(err("invalid array dimensions or count"));
    }
    match &a.element_type {
        BinaryType::Object => (),
        BinaryType::Class { name, .. } if name == item => (),
        BinaryType::String if item == "System.String" => (),
        _ => return Err(err("wrong array element type")),
    }
    Ok(&a.values)
}
fn unprojected(c: &Class, names: &[&str]) -> Vec<String> {
    c.metadata
        .member_names
        .iter()
        .filter(|n| !names.contains(&n.as_str()))
        .cloned()
        .collect()
}
fn laser(d: &Document, v: &Value) -> Result<SavedImportLaser, String> {
    let c = class(d, v, "NovoCyte.SysClass.LaserInfo")?;
    Ok(SavedImportLaser {
        id: field(d, c, "_id", |v| {
            enumeration(d, v, "NovoCyte.ExpClass.Laser")
        }),
        location: field(d, c, "_location", int),
        power: field(d, c, "_power", |v| match v {
            Value::Primitive(Primitive::Single(value)) if value.is_nan() => {
                Ok(SavedInstrumentPower::Nan)
            }
            Value::Primitive(Primitive::Single(value)) if value.is_finite() => {
                Ok(SavedInstrumentPower::Finite { value: *value })
            }
            _ => Err(err("expected finite or NaN Single laser power")),
        }),
        unprojected_fields: unprojected(c, &["_id", "_location", "_power"]),
    })
}
fn laser_config(d: &Document, v: &Value) -> Result<SavedImportLaserConfig, String> {
    let c = class(d, v, "NovoCyte.SysClass.LaserConfig")?;
    Ok(SavedImportLaserConfig {
        rows: field(d, c, "_list", |v| {
            Ok(array(v, "NovoCyte.SysClass.LaserInfo")?
                .iter()
                .map(|v| value_field(d, v, |v| laser(d, v)))
                .collect())
        }),
        unprojected_fields: unprojected(c, &["_list"]),
    })
}
fn instrument(
    d: &Document,
    v: &Value,
    kind: SavedImportInstrumentKind,
) -> Result<SavedImportInstrument, String> {
    let full = kind == SavedImportInstrumentKind::Full;
    let c = class(
        d,
        v,
        if full {
            "NovoCyte.SysClass.CytometerInfo"
        } else {
            "NovoCyte.SysClass.CytometerLiteInfo"
        },
    )?;
    let system_information = field(d, c, "_systemInformation", |v| {
        array(v, "System.String")?
            .iter()
            .map(|v| match d.resolve(v)? {
                Value::Null => Ok(None),
                v => string(v).map(Some),
            })
            .collect::<Result<Vec<_>, _>>()
    });
    let serial_number = if full {
        match &system_information {
            SavedField::Missing => SavedField::Missing,
            SavedField::Null => SavedField::Null,
            SavedField::Invalid { error } => SavedField::Invalid {
                error: error.clone(),
            },
            SavedField::Decoded { value } => match value.get(3) {
                Some(Some(value)) => SavedField::Decoded {
                    value: value.clone(),
                },
                Some(None) => SavedField::Null,
                None => SavedField::Invalid {
                    error: err("system information has no serial index 3"),
                },
            },
        }
    } else {
        field(d, c, "_cytometerSN", string)
    };
    let mut projected = vec![
        "_novoCyteType",
        "_advanteonType",
        "_configName",
        "_systemInformation",
        "_laserConfig",
    ];
    projected.push(if full { "_forCyte2" } else { "_cytometerSN" });
    Ok(SavedImportInstrument {
        kind,
        novo_cyte_type: field(d, c, "_novoCyteType", |v| {
            enumeration(d, v, "NovoCyte.SysClass.NovoCyteType")
        }),
        advanteon_type: field(d, c, "_advanteonType", |v| {
            enumeration(d, v, "NovoCyte.SysClass.AdvanteonType")
        }),
        config_name: field(d, c, "_configName", string),
        for_cyte2: if full {
            field(d, c, "_forCyte2", |v| match v {
                Value::Primitive(Primitive::Boolean(value)) => Ok(*value),
                _ => Err(err("expected Boolean")),
            })
        } else {
            SavedField::Missing
        },
        system_information,
        serial_number,
        laser_config: field(d, c, "_laserConfig", |v| laser_config(d, v)),
        unprojected_fields: unprojected(c, &projected),
    })
}
fn context(
    d: &Document,
    c: &Class,
    full: bool,
    lite: bool,
) -> SavedField<SavedImportInstrumentContext> {
    if !(full && c.member("_cytometerInfo").is_some()
        || lite && c.member("_cytometerLiteInfo").is_some())
    {
        return SavedField::Missing;
    }
    SavedField::Decoded {
        value: SavedImportInstrumentContext {
            full: if full {
                field(d, c, "_cytometerInfo", |v| {
                    instrument(d, v, SavedImportInstrumentKind::Full)
                })
            } else {
                SavedField::Missing
            },
            lite: if lite {
                field(d, c, "_cytometerLiteInfo", |v| {
                    instrument(d, v, SavedImportInstrumentKind::Lite)
                })
            } else {
                SavedField::Missing
            },
        },
    }
}

/// SampleGraph has only the full instrument carrier. Similar-looking fields in
/// other classes are not interpreted as target instrument evidence.
pub fn inspect_graph(d: &Document) -> Result<SavedField<SavedImportInstrumentContext>, String> {
    let c = class(d, d.root()?, "NovoCyte.ExpClass.SampleGraph")?;
    Ok(context(d, c, true, false))
}

/// Library setup rows support full and Lite carriers; ordinary rows only Lite.
/// An explicit null carrier is retained inside Decoded context rather than
/// collapsed with a missing field. No instrument is taken from the target.
pub fn inspect_setup_item(
    d: &Document,
    c: &Class,
    library: bool,
) -> SavedField<SavedImportInstrumentContext> {
    let expected = if library {
        "NovoCyte.ExpClass.SpectralLibSetupItem"
    } else {
        "NovoCyte.ExpClass.SpectralSetupItem"
    };
    if let Err(error) = checked(c).and_then(|c| {
        if c.metadata.name == expected {
            Ok(())
        } else {
            Err(err("wrong setup class"))
        }
    }) {
        return SavedField::Invalid { error };
    }
    context(d, c, library, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nrbf::{Array, ClassMetadata, PrimitiveType};
    use std::{collections::BTreeMap, sync::Arc};

    fn object(name: &str, fields: Vec<(&str, Value)>) -> Value {
        Value::Class(Class {
            metadata: Arc::new(ClassMetadata {
                name: name.into(),
                library_id: Some(1),
                member_names: fields.iter().map(|(n, _)| (*n).into()).collect(),
                member_types: vec![BinaryType::Object; fields.len()],
            }),
            values: fields.into_iter().map(|(_, v)| v).collect(),
        })
    }
    fn number(value: i32) -> Value {
        Value::Primitive(Primitive::Int32(value))
    }
    fn text(value: &str) -> Value {
        Value::String(value.into())
    }
    fn enumeration_value(name: &str, value: i32) -> Value {
        object(name, vec![("value__", number(value))])
    }
    fn array_value(values: Vec<Value>, element_type: BinaryType) -> Value {
        Value::Array(Array {
            dimensions: vec![values.len()],
            lower_bounds: vec![0],
            element_type,
            values,
        })
    }
    fn document(root: Value) -> Document {
        Document {
            root_id: 1,
            objects: BTreeMap::from([(1, root)]),
            libraries: BTreeMap::new(),
        }
    }
    fn decoded<T>(field: SavedField<T>) -> T {
        match field {
            SavedField::Decoded { value } => value,
            _ => panic!("expected decoded"),
        }
    }
    fn setup(
        fields: Vec<(&str, Value)>,
        library: bool,
    ) -> SavedField<SavedImportInstrumentContext> {
        let doc = document(object(
            if library {
                "NovoCyte.ExpClass.SpectralLibSetupItem"
            } else {
                "NovoCyte.ExpClass.SpectralSetupItem"
            },
            fields,
        ));
        inspect_setup_item(&doc, doc.root().unwrap().as_class().unwrap(), library)
    }
    fn full(fields: Vec<(&str, Value)>) -> Value {
        object("NovoCyte.SysClass.CytometerInfo", fields)
    }
    fn lite(fields: Vec<(&str, Value)>) -> Value {
        object("NovoCyte.SysClass.CytometerLiteInfo", fields)
    }

    #[test]
    fn retains_both_origins_and_prefers_non_null_lite_without_normalization() {
        let ctx = decoded(setup(
            vec![
                (
                    "_cytometerInfo",
                    full(vec![
                        ("_configName", text("Default-full")),
                        ("_novoCyteType", number(5)),
                    ]),
                ),
                (
                    "_cytometerLiteInfo",
                    lite(vec![
                        ("_configName", text("")),
                        (
                            "_novoCyteType",
                            enumeration_value("NovoCyte.SysClass.NovoCyteType", 0),
                        ),
                        (
                            "_advanteonType",
                            enumeration_value("NovoCyte.SysClass.AdvanteonType", 0),
                        ),
                        ("_cytometerSN", text("source-lite")),
                        ("_forCyte2", Value::Primitive(Primitive::Boolean(true))),
                    ]),
                ),
            ],
            true,
        ));
        let preferred = decoded(ctx.preferred().clone());
        assert_eq!(preferred.kind, SavedImportInstrumentKind::Lite);
        assert_eq!(
            preferred.config_name,
            SavedField::Decoded {
                value: String::new()
            }
        );
        assert_eq!(preferred.novo_cyte_type, SavedField::Decoded { value: 0 });
        assert_eq!(preferred.advanteon_type, SavedField::Decoded { value: 0 });
        assert_eq!(
            preferred.serial_number,
            SavedField::Decoded {
                value: "source-lite".into()
            }
        );
        assert_eq!(preferred.for_cyte2, SavedField::Missing);
        assert_eq!(preferred.unprojected_fields, ["_forCyte2"]);
        assert_eq!(decoded(ctx.full).kind, SavedImportInstrumentKind::Full);
    }

    #[test]
    fn null_lite_falls_back_but_invalid_lite_does_not() {
        for absent in [false, true] {
            let mut fields = vec![("_cytometerInfo", full(vec![]))];
            if !absent {
                fields.push(("_cytometerLiteInfo", Value::Null));
            }
            let ctx = decoded(setup(fields, true));
            assert_eq!(
                decoded(ctx.preferred().clone()).kind,
                SavedImportInstrumentKind::Full
            );
            assert_eq!(
                ctx.lite,
                if absent {
                    SavedField::Missing
                } else {
                    SavedField::Null
                }
            );
        }
        let ctx = decoded(setup(
            vec![
                ("_cytometerInfo", full(vec![])),
                ("_cytometerLiteInfo", full(vec![])),
            ],
            true,
        ));
        assert!(matches!(ctx.preferred(), SavedField::Invalid { .. }));
        assert!(matches!(ctx.full, SavedField::Decoded { .. }));
        let nulls = decoded(setup(
            vec![
                ("_cytometerInfo", Value::Null),
                ("_cytometerLiteInfo", Value::Null),
            ],
            true,
        ));
        assert_eq!(nulls.full, SavedField::Null);
        assert_eq!(nulls.lite, SavedField::Null);
    }

    #[test]
    fn legal_carriers_are_class_specific_and_graph_root_checked() {
        assert_eq!(setup(vec![], true), SavedField::Missing);
        assert_eq!(
            setup(vec![("_cytometerInfo", full(vec![]))], false),
            SavedField::Missing
        );
        let ordinary = decoded(setup(vec![("_cytometerLiteInfo", lite(vec![]))], false));
        assert_eq!(ordinary.full, SavedField::Missing);
        assert_eq!(decoded(ordinary.lite).serial_number, SavedField::Missing);
        let doc = document(object(
            "NovoCyte.ExpClass.SampleGraph",
            vec![
                ("_cytometerInfo", full(vec![])),
                ("_cytometerLiteInfo", lite(vec![])),
            ],
        ));
        let ctx = decoded(inspect_graph(&doc).unwrap());
        assert_eq!(ctx.lite, SavedField::Missing);
        assert_eq!(decoded(ctx.full).for_cyte2, SavedField::Missing);
        assert!(inspect_graph(&document(lite(vec![]))).is_err());
        let malformed = document(object(
            "NovoCyte.ExpClass.SampleGraph",
            vec![
                ("_cytometerInfo", Value::Null),
                ("_cytometerInfo", full(vec![])),
            ],
        ));
        assert!(inspect_graph(&malformed).is_err());
    }

    #[test]
    fn serial_carriers_distinguish_missing_null_short_and_lite_authority() {
        for (fields, expected) in [
            (vec![], SavedField::Missing),
            (vec![("_systemInformation", Value::Null)], SavedField::Null),
            (
                vec![(
                    "_systemInformation",
                    array_value(vec![Value::Null; 4], BinaryType::String),
                )],
                SavedField::Null,
            ),
            (
                vec![(
                    "_systemInformation",
                    array_value(
                        vec![text("a"), text("b"), text("c"), text("full-SN")],
                        BinaryType::String,
                    ),
                )],
                SavedField::Decoded {
                    value: "full-SN".into(),
                },
            ),
        ] {
            assert_eq!(
                decoded(decoded(setup(vec![("_cytometerInfo", full(fields))], true)).full)
                    .serial_number,
                expected
            );
        }
        let ctx = decoded(setup(
            vec![(
                "_cytometerInfo",
                full(vec![(
                    "_systemInformation",
                    array_value(vec![text("a")], BinaryType::String),
                )]),
            )],
            true,
        ));
        assert!(matches!(
            decoded(ctx.full).serial_number,
            SavedField::Invalid { .. }
        ));
        let ctx = decoded(setup(
            vec![(
                "_cytometerLiteInfo",
                lite(vec![(
                    "_systemInformation",
                    array_value(
                        vec![text("a"), text("b"), text("c"), text("not-lite-SN")],
                        BinaryType::String,
                    ),
                )]),
            )],
            true,
        ));
        assert_eq!(decoded(ctx.lite).serial_number, SavedField::Missing);
    }

    #[test]
    fn enum_and_container_shape_errors_remain_local() {
        let ctx = decoded(setup(
            vec![(
                "_cytometerLiteInfo",
                lite(vec![
                    ("_novoCyteType", enumeration_value("Wrong.Enum", 5)),
                    (
                        "_advanteonType",
                        object(
                            "NovoCyte.SysClass.AdvanteonType",
                            vec![("value__", number(1)), ("extra", number(2))],
                        ),
                    ),
                    ("_configName", Value::Null),
                    ("_cytometerSN", text("still-readable")),
                    ("_laserConfig", object("Wrong.Config", vec![])),
                    (
                        "_systemInformation",
                        array_value(vec![text("x")], BinaryType::Primitive(PrimitiveType::Int32)),
                    ),
                ]),
            )],
            true,
        ));
        let facts = decoded(ctx.lite);
        assert!(matches!(facts.novo_cyte_type, SavedField::Invalid { .. }));
        assert!(matches!(facts.advanteon_type, SavedField::Invalid { .. }));
        assert!(matches!(facts.laser_config, SavedField::Invalid { .. }));
        assert!(matches!(
            facts.system_information,
            SavedField::Invalid { .. }
        ));
        assert_eq!(facts.config_name, SavedField::Null);
        assert_eq!(
            facts.serial_number,
            SavedField::Decoded {
                value: "still-readable".into()
            }
        );
        for bad in [
            Value::Primitive(Primitive::Int64(1)),
            object(
                "NovoCyte.SysClass.NovoCyteType",
                vec![("value__", number(1)), ("value__", number(2))],
            ),
        ] {
            let ctx = decoded(setup(
                vec![("_cytometerLiteInfo", lite(vec![("_novoCyteType", bad)]))],
                true,
            ));
            assert!(matches!(
                decoded(ctx.lite).novo_cyte_type,
                SavedField::Invalid { .. }
            ));
        }
    }

    #[test]
    fn laser_rows_keep_native_order_duplicates_unknown_ids_and_power_states() {
        let row = |id, power| {
            object(
                "NovoCyte.SysClass.LaserInfo",
                vec![
                    ("_id", enumeration_value("NovoCyte.ExpClass.Laser", id)),
                    ("_power", Value::Primitive(Primitive::Single(power))),
                ],
            )
        };
        let ctx = decoded(setup(
            vec![(
                "_cytometerInfo",
                full(vec![(
                    "_laserConfig",
                    object(
                        "NovoCyte.SysClass.LaserConfig",
                        vec![
                            (
                                "_list",
                                array_value(
                                    vec![
                                        row(4, f32::NAN),
                                        row(4, -0.0),
                                        row(999, f32::INFINITY),
                                        Value::Null,
                                        object("Wrong.Laser", vec![]),
                                    ],
                                    BinaryType::Class {
                                        name: "NovoCyte.SysClass.LaserInfo".into(),
                                        library_id: 1,
                                    },
                                ),
                            ),
                            ("_fscTriggerLaserLocation", number(2)),
                        ],
                    ),
                )]),
            )],
            true,
        ));
        let config = decoded(decoded(ctx.full).laser_config);
        assert_eq!(config.unprojected_fields, ["_fscTriggerLaserLocation"]);
        let rows = decoded(config.rows);
        assert_eq!(rows.len(), 5);
        assert_eq!(
            decoded(rows[0].clone()).power,
            SavedField::Decoded {
                value: SavedInstrumentPower::Nan
            }
        );
        let zero = decoded(decoded(rows[1].clone()).power);
        assert!(
            matches!(zero, SavedInstrumentPower::Finite { value } if value.to_bits() == (-0.0_f32).to_bits())
        );
        assert_eq!(
            decoded(rows[2].clone()).id,
            SavedField::Decoded { value: 999 }
        );
        assert!(matches!(
            decoded(rows[2].clone()).power,
            SavedField::Invalid { .. }
        ));
        assert_eq!(rows[3], SavedField::Null);
        assert!(matches!(rows[4], SavedField::Invalid { .. }));
    }

    #[test]
    fn laser_list_null_empty_missing_and_bad_shapes_are_distinct() {
        for list in [
            None,
            Some(Value::Null),
            Some(array_value(vec![], BinaryType::Object)),
        ] {
            let config = object(
                "NovoCyte.SysClass.LaserConfig",
                list.clone().map(|v| vec![("_list", v)]).unwrap_or_default(),
            );
            let ctx = decoded(setup(
                vec![("_cytometerInfo", full(vec![("_laserConfig", config)]))],
                true,
            ));
            let rows = decoded(decoded(ctx.full).laser_config).rows;
            match list {
                None => assert_eq!(rows, SavedField::Missing),
                Some(Value::Null) => assert_eq!(rows, SavedField::Null),
                _ => assert!(decoded(rows).is_empty()),
            }
        }
        for a in [
            Array {
                dimensions: vec![1, 1],
                lower_bounds: vec![0, 0],
                element_type: BinaryType::Object,
                values: vec![Value::Null],
            },
            Array {
                dimensions: vec![1],
                lower_bounds: vec![1],
                element_type: BinaryType::Object,
                values: vec![Value::Null],
            },
            Array {
                dimensions: vec![1],
                lower_bounds: vec![0],
                element_type: BinaryType::String,
                values: vec![Value::Null],
            },
        ] {
            let ctx = decoded(setup(
                vec![(
                    "_cytometerInfo",
                    full(vec![(
                        "_laserConfig",
                        object(
                            "NovoCyte.SysClass.LaserConfig",
                            vec![("_list", Value::Array(a))],
                        ),
                    )]),
                )],
                true,
            ));
            assert!(matches!(
                decoded(decoded(ctx.full).laser_config).rows,
                SavedField::Invalid { .. }
            ));
        }
    }

    #[test]
    fn reference_resolution_and_serialization_preserve_context_states() {
        let mut doc = document(object(
            "NovoCyte.ExpClass.SampleGraph",
            vec![("_cytometerInfo", Value::Reference(2))],
        ));
        assert!(matches!(
            decoded(inspect_graph(&doc).unwrap()).full,
            SavedField::Invalid { .. }
        ));
        doc.objects.insert(
            2,
            full(vec![
                ("_configName", text("Default UVBYR")),
                ("_advanteonType", number(0)),
                ("_novoCyteType", number(0)),
                ("_forCyte2", Value::Primitive(Primitive::Boolean(true))),
            ]),
        );
        let context = inspect_graph(&doc).unwrap();
        let facts = decoded(decoded(context.clone()).full);
        assert_eq!(facts.novo_cyte_type, SavedField::Decoded { value: 0 });
        assert_eq!(
            facts.config_name,
            SavedField::Decoded {
                value: "Default UVBYR".into()
            }
        );
        let json = serde_json::to_value(&context).unwrap();
        assert_eq!(
            serde_json::from_value::<SavedField<SavedImportInstrumentContext>>(json).unwrap(),
            context
        );
    }
}
