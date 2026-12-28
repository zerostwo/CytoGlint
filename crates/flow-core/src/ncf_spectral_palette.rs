//! Inert saved reference palettes. A palette is a detached payload, not a
//! spectral subscriber registry. No callbacks, defaults, or solver are invoked.
use crate::{
    ncf_control_setup::{self, NcfFluorochrome},
    ncf_saved_state::SavedField,
    ncf_spectral::{self, SavedReferenceSpectra},
    nrbf::{BinaryType, Class, Document, Primitive, Value},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

pub const MAX_PALETTE_ITEMS: usize = 10_000;
const LIBRARY_CLASS: &str = "NovoCyte.ExpClass.SpectralLibSetupItem";
const ITEM_CLASS: &str = "NovoCyte.ExpClass.SpectralSetupItem";
const PALETTE_CLASS: &str = "NovoCyte.ExpClass.SpectralSetupItems";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfPaletteFluorochromes {
    /// Null first entries are distinct from an empty list in native self lookup.
    pub items: Vec<SavedField<NcfFluorochrome>>,
    pub unprojected_fields: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfSpectralPaletteItem {
    pub row_index: usize,
    pub source_class: String,
    pub id: SavedField<i32>,
    pub dye: SavedField<String>,
    pub use_as_source: SavedField<bool>,
    pub is_unstained: SavedField<bool>,
    pub source_name: SavedField<String>,
    #[serde(default)]
    pub acquisition_time: SavedField<crate::ncf_library_metadata::NativeLibraryTimestamp>,
    pub marker: SavedField<String>,
    pub display_name: SavedField<String>,
    pub notes: SavedField<String>,
    pub emission_channel: SavedField<i32>,
    /// Detached enum/display authority used when copying this setup row.
    #[serde(default)]
    pub setup_emission: SavedField<crate::ncf_setup_emission::SavedSetupEmission>,
    /// Raw donor instrument evidence, separate from compatibility resolution.
    #[serde(default)]
    pub setup_instrument: SavedField<crate::ncf_import_instrument::SavedImportInstrumentContext>,
    pub control_type: SavedField<i32>,
    pub references: SavedField<SavedReferenceSpectra>,
    #[serde(default)]
    pub fluorochromes: SavedField<NcfPaletteFluorochromes>,
    /// All original fields, including invalid projected values, remain archived.
    pub unprojected_fields: Vec<String>,
}

fn error(message: impl std::fmt::Display) -> String {
    format!("Unsupported NCF spectral palette: {message}")
}
fn class<'a>(doc: &'a Document, value: &'a Value) -> Result<&'a Class, String> {
    let c = doc
        .resolve(value)?
        .as_class()
        .ok_or_else(|| error("expected class"))?;
    let mut seen = BTreeSet::new();
    if c.values.len() != c.metadata.member_names.len()
        || c.metadata.member_types.len() != c.metadata.member_names.len()
        || c.metadata
            .member_names
            .iter()
            .any(|name| !seen.insert(name))
    {
        return Err(error("duplicate or mismatched class members"));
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
fn integer(value: &Value) -> Result<i32, String> {
    match value {
        Value::Primitive(Primitive::Int32(value)) => Ok(*value),
        _ => Err(error("expected Int32")),
    }
}
fn enumeration(doc: &Document, value: &Value, expected: &str) -> Result<i32, String> {
    if matches!(value, Value::Primitive(_)) {
        return integer(value);
    }
    let c = class(doc, value)?;
    if c.metadata.name != expected || c.metadata.member_names != ["value__"] {
        return Err(error(format!("expected enum {expected}")));
    }
    integer(
        doc.resolve(
            c.member("value__")
                .ok_or_else(|| error("missing enum value"))?,
        )?,
    )
}
fn item(
    doc: &Document,
    value: &Value,
    row_index: usize,
    library: bool,
) -> Result<NcfSpectralPaletteItem, String> {
    let c = class(doc, value)?;
    let expected = if library { LIBRARY_CLASS } else { ITEM_CLASS };
    if c.metadata.name != expected {
        return Err(error(format!("expected {expected}")));
    }
    let string = |name| {
        field(doc, c, name, |v| match v {
            Value::String(value) => Ok(value.clone()),
            _ => Err(error("expected String")),
        })
    };
    let boolean = |name| {
        field(doc, c, name, |v| {
            v.as_bool().ok_or_else(|| error("expected Boolean"))
        })
    };
    let notes_name = if library { "_note" } else { "_notes" };
    let mut projected = vec![
        "_id",
        "_dye",
        "_useAsSource",
        "_isUnstained",
        "_sourceName",
        "_refSpectras",
        notes_name,
    ];
    // These fields belong to different exact native classes. Unknown names are
    // archived, never interpreted using a similarly shaped class's contract.
    if library {
        projected.extend(["_controlType", "_fluorochromes", "_acquisitionTime"]);
    } else {
        projected.extend(["_marker", "_displayName", "_emissionChannel"]);
    }
    Ok(NcfSpectralPaletteItem {
        row_index,
        source_class: c.metadata.name.clone(),
        id: field(doc, c, "_id", integer),
        dye: string("_dye"),
        use_as_source: boolean("_useAsSource"),
        is_unstained: boolean("_isUnstained"),
        source_name: string("_sourceName"),
        acquisition_time: if library {
            field(
                doc,
                c,
                "_acquisitionTime",
                crate::ncf_library_metadata::timestamp_value,
            )
        } else {
            SavedField::Missing
        },
        marker: if library {
            SavedField::Missing
        } else {
            string("_marker")
        },
        display_name: if library {
            SavedField::Missing
        } else {
            string("_displayName")
        },
        notes: string(notes_name),
        emission_channel: if library {
            SavedField::Missing
        } else {
            field(doc, c, "_emissionChannel", |v| {
                enumeration(doc, v, "NovoCyte.ExpClass.FLChannelID")
            })
        },
        control_type: if library {
            field(doc, c, "_controlType", |v| {
                enumeration(doc, v, "NovoCyte.ExpClass.CompSetupItem+ControlType_e")
            })
        } else {
            SavedField::Missing
        },
        setup_emission: crate::ncf_setup_emission::inspect_setup_item(doc, c, library),
        setup_instrument: crate::ncf_import_instrument::inspect_setup_item(doc, c, library),
        references: field(doc, c, "_refSpectras", |v| {
            ncf_spectral::inspect_references(doc, v)
        }),
        fluorochromes: if library {
            field(doc, c, "_fluorochromes", |v| fluorochromes(doc, v))
        } else {
            SavedField::Missing
        },
        unprojected_fields: c
            .metadata
            .member_names
            .iter()
            .filter(|name| !projected.contains(&name.as_str()))
            .cloned()
            .collect(),
    })
}
fn fluorochromes(doc: &Document, value: &Value) -> Result<NcfPaletteFluorochromes, String> {
    let wrapper = class(doc, value)?;
    if wrapper.metadata.name != "NovoCyte.ExpClass.Fluorochromes" {
        return Err(error("expected Fluorochromes wrapper"));
    }
    let list = class(
        doc,
        wrapper
            .member("_list")
            .ok_or_else(|| error("missing fluorochrome list"))?,
    )?;
    if list
        .metadata
        .name
        .strip_prefix("System.Collections.Generic.List`1[[NovoCyte.ExpClass.Fluorochrome,")
        .and_then(|s| s.strip_suffix("]]"))
        .is_none_or(|s| s.trim().is_empty() || s.contains(['[', ']']))
    {
        return Err(error("expected List<Fluorochrome>"));
    }
    let size = integer(
        doc.resolve(
            list.member("_size")
                .ok_or_else(|| error("missing fluorochrome count"))?,
        )?,
    )?;
    let array = doc
        .resolve(
            list.member("_items")
                .ok_or_else(|| error("missing fluorochrome array"))?,
        )?
        .as_array()
        .ok_or_else(|| error("expected fluorochrome array"))?;
    if size < 0
        || size as usize > array.values.len()
        || array.values.len() > MAX_PALETTE_ITEMS
        || array.dimensions != [array.values.len()]
        || (!array.lower_bounds.is_empty() && array.lower_bounds != [0])
        || !match &array.element_type {
            BinaryType::Object => true,
            BinaryType::Class { name, .. } => name == "NovoCyte.ExpClass.Fluorochrome",
            _ => false,
        }
    {
        return Err(error(
            "invalid fluorochrome list dimensions, element type, or count",
        ));
    }
    Ok(NcfPaletteFluorochromes {
        items: array.values[..size as usize]
            .iter()
            .map(|value| ncf_control_setup::inspect_fluorochrome(doc, Some(value)))
            .collect(),
        unprojected_fields: wrapper
            .metadata
            .member_names
            .iter()
            .filter(|n| n.as_str() != "_list")
            .cloned()
            .collect(),
    })
}

fn list(
    doc: &Document,
    value: &Value,
    library: bool,
) -> Result<Vec<NcfSpectralPaletteItem>, String> {
    let c = class(doc, value)?;
    let (size_name, items_name, expected_item) = if library {
        let assembly = c
            .metadata
            .name
            .strip_prefix(
                "System.Collections.Generic.List`1[[NovoCyte.ExpClass.SpectralLibSetupItem,",
            )
            .and_then(|name| name.strip_suffix("]]"))
            .filter(|assembly| !assembly.trim().is_empty() && !assembly.contains(['[', ']']));
        if assembly.is_none() {
            return Err(error("expected List<SpectralLibSetupItem>"));
        }
        ("_size", "_items", LIBRARY_CLASS)
    } else {
        if c.metadata.name != PALETTE_CLASS {
            return Err(error("expected SpectralSetupItems"));
        }
        // .NET Framework FormatterServices prefixes nonpublic base fields with
        // the unambiguous base type Name + '+'. This class directly derives List.
        if c.member("_size").is_some() || c.member("_items").is_some() {
            return Err(error("unsupported unprefixed derived-list layout"));
        }
        ("List`1+_size", "List`1+_items", ITEM_CLASS)
    };
    let required = |name| {
        c.member(name)
            .ok_or_else(|| error(format!("missing {name}")))
            .and_then(|v| doc.resolve(v))
    };
    let size = integer(required(size_name)?)?;
    let array = required(items_name)?
        .as_array()
        .ok_or_else(|| error("expected item array"))?;
    if size < 0
        || size as usize > MAX_PALETTE_ITEMS
        || size as usize > array.values.len()
        || array.values.len() > MAX_PALETTE_ITEMS
        || array.dimensions != [array.values.len()]
        || (!array.lower_bounds.is_empty() && array.lower_bounds != [0])
        || !match &array.element_type {
            BinaryType::Object => true,
            BinaryType::Class { name, .. } => name == expected_item,
            _ => false,
        }
    {
        return Err(error("invalid list dimensions, element type, or count"));
    }
    array.values[..size as usize]
        .iter()
        .enumerate()
        .map(|(row, v)| item(doc, v, row, library))
        .collect()
}

/// Owner library rows retain saved ordering and per-dye (not global) IDs.
pub fn inspect_library(
    doc: &Document,
    specimen: &Class,
) -> SavedField<Vec<NcfSpectralPaletteItem>> {
    field(doc, specimen, "_spectralLibSetup", |v| list(doc, v, true))
}
/// Recipient references are detached saved payloads, not donor subscriptions.
pub fn inspect_recipient(
    doc: &Document,
    sample_graph: &Class,
) -> SavedField<Vec<NcfSpectralPaletteItem>> {
    field(doc, sample_graph, "_spectralSetupItems", |v| {
        list(doc, v, false)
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
                member_names: fields.iter().map(|(s, _)| (*s).into()).collect(),
                member_types: vec![BinaryType::Object; fields.len()],
            }),
            values: fields.into_iter().map(|(_, v)| v).collect(),
        })
    }
    fn int(n: i32) -> Value {
        Value::Primitive(Primitive::Int32(n))
    }
    fn string(s: &str) -> Value {
        Value::String(s.into())
    }
    fn doc() -> Document {
        Document {
            root_id: 1,
            objects: BTreeMap::new(),
            libraries: BTreeMap::new(),
        }
    }
    fn row(library: bool, dye: &str) -> Value {
        object(
            if library { LIBRARY_CLASS } else { ITEM_CLASS },
            vec![("_id", int(1)), ("_dye", string(dye))],
        )
    }
    fn palette(library: bool, rows: Vec<Value>, size: i32) -> Value {
        let array = Value::Array(Array {
            dimensions: vec![rows.len()],
            lower_bounds: vec![0],
            element_type: BinaryType::Class {
                name: if library { LIBRARY_CLASS } else { ITEM_CLASS }.into(),
                library_id: 1,
            },
            values: rows,
        });
        object(
            if library {
                "System.Collections.Generic.List`1[[NovoCyte.ExpClass.SpectralLibSetupItem, NovoExpress]]"
            } else {
                PALETTE_CLASS
            },
            vec![
                (if library { "_items" } else { "List`1+_items" }, array),
                (if library { "_size" } else { "List`1+_size" }, int(size)),
            ],
        )
    }
    fn inspect(library: bool, value: Value) -> SavedField<Vec<NcfSpectralPaletteItem>> {
        let owner = object(
            "owner",
            vec![(
                if library {
                    "_spectralLibSetup"
                } else {
                    "_spectralSetupItems"
                },
                value,
            )],
        );
        if library {
            inspect_library(&doc(), owner.as_class().unwrap())
        } else {
            inspect_recipient(&doc(), owner.as_class().unwrap())
        }
    }
    fn decoded(value: SavedField<Vec<NcfSpectralPaletteItem>>) -> Vec<NcfSpectralPaletteItem> {
        match value {
            SavedField::Decoded { value } => value,
            _ => panic!("expected decoded palette: {value:?}"),
        }
    }
    #[test]
    fn donor_instrument_is_detached_from_emission_and_old_palette_json_defaults_missing() {
        for library in [true, false] {
            let value = object(
                if library { LIBRARY_CLASS } else { ITEM_CLASS },
                vec![
                    ("_dye", Value::String("donor".into())),
                    (
                        "_cytometerLiteInfo",
                        object(
                            "NovoCyte.SysClass.CytometerLiteInfo",
                            vec![
                                ("_cytometerSN", Value::String("donor-SN".into())),
                                ("_configName", Value::String("Default-source".into())),
                            ],
                        ),
                    ),
                ],
            );
            let rows = decoded(inspect(library, palette(library, vec![value], 1)));
            let SavedField::Decoded { value: context } = &rows[0].setup_instrument else {
                panic!("instrument should be independently readable");
            };
            let SavedField::Decoded { value: instrument } = context.preferred() else {
                panic!("expected Lite donor");
            };
            assert_eq!(
                instrument.serial_number,
                SavedField::Decoded {
                    value: "donor-SN".into()
                }
            );
            assert_eq!(
                instrument.config_name,
                SavedField::Decoded {
                    value: "Default-source".into()
                }
            );
            assert!(!matches!(
                rows[0].setup_emission,
                SavedField::Decoded { .. }
            ));
            let mut json = serde_json::to_value(&rows[0]).unwrap();
            json.as_object_mut().unwrap().remove("setup_instrument");
            let legacy: NcfSpectralPaletteItem = serde_json::from_value(json).unwrap();
            assert_eq!(legacy.setup_instrument, SavedField::Missing);
        }
    }
    #[test]
    fn absence_null_empty_and_false_stay_distinct_without_native_defaults() {
        let owner = object("owner", vec![]);
        assert_eq!(
            inspect_library(&doc(), owner.as_class().unwrap()),
            SavedField::Missing
        );
        assert_eq!(
            inspect_recipient(&doc(), owner.as_class().unwrap()),
            SavedField::Missing
        );
        for library in [true, false] {
            assert_eq!(inspect(library, Value::Null), SavedField::Null);
            assert!(decoded(inspect(library, palette(library, vec![], 0))).is_empty());
            let mut r = row(library, "X");
            if let Value::Class(c) = &mut r {
                Arc::make_mut(&mut c.metadata)
                    .member_names
                    .push("_useAsSource".into());
                Arc::make_mut(&mut c.metadata)
                    .member_types
                    .push(BinaryType::Object);
                c.values.push(Value::Primitive(Primitive::Boolean(false)));
            }
            let rows = decoded(inspect(library, palette(library, vec![r], 1)));
            assert_eq!(rows[0].use_as_source, SavedField::Decoded { value: false });
            assert_eq!(rows[0].is_unstained, SavedField::Missing);
            assert_eq!(rows[0].references, SavedField::Missing);
        }
    }
    #[test]
    fn repeated_ids_and_rows_keep_order_and_unused_capacity_is_not_a_row() {
        for library in [true, false] {
            let rows = decoded(inspect(
                library,
                palette(
                    library,
                    vec![
                        row(library, "X"),
                        row(library, "Y"),
                        row(library, "X"),
                        Value::Null,
                    ],
                    3,
                ),
            ));
            assert_eq!(
                rows.iter().map(|r| r.row_index).collect::<Vec<_>>(),
                vec![0, 1, 2]
            );
            assert!(rows
                .iter()
                .all(|r| r.id == SavedField::Decoded { value: 1 }));
            assert_eq!(rows[1].dye, SavedField::Decoded { value: "Y".into() });
        }
    }
    #[test]
    fn malformed_auxiliary_fields_do_not_destroy_valid_palette_identity() {
        let r = object(
            ITEM_CLASS,
            vec![
                ("_id", int(7)),
                ("_dye", string("X")),
                ("_refSpectras", int(3)),
                ("_useAsSource", int(1)),
                ("_sourceName", Value::Null),
                ("_notes", string("audit")),
                ("_unknown", int(9)),
            ],
        );
        let rows = decoded(inspect(false, palette(false, vec![r], 1)));
        assert_eq!(rows[0].id, SavedField::Decoded { value: 7 });
        assert!(matches!(rows[0].references, SavedField::Invalid { .. }));
        assert!(matches!(rows[0].use_as_source, SavedField::Invalid { .. }));
        assert_eq!(rows[0].source_name, SavedField::Null);
        assert_eq!(rows[0].unprojected_fields, vec!["_unknown"]);
        assert!(!serde_json::to_string(&rows)
            .unwrap()
            .contains("source_unmix_type"));
    }
    #[test]
    fn raw_reference_payload_has_no_solver_and_retains_calibration() {
        let refs = object(
            "NovoCyte.ExpClass.RefSpectras",
            vec![("_isLinearGain", Value::Primitive(Primitive::Boolean(true)))],
        );
        let r = object(
            LIBRARY_CLASS,
            vec![
                ("_refSpectras", refs),
                ("_note", string("library")),
                ("_fluorochromes", Value::Null),
            ],
        );
        let rows = decoded(inspect(true, palette(true, vec![r], 1)));
        let SavedField::Decoded { value: refs } = &rows[0].references else {
            panic!("{:?}", rows[0].references)
        };
        assert_eq!(
            refs.calibration.linear_gain,
            SavedField::Decoded { value: true }
        );
        let json = serde_json::to_value(&rows[0]).unwrap();
        assert!(json["references"]["value"]
            .get("source_unmix_type")
            .is_none());
        assert!(json["references"]["value"].get("weights").is_none());
        assert_eq!(rows[0].fluorochromes, SavedField::Null);
        assert!(rows[0].unprojected_fields.is_empty());
    }
    #[test]
    fn list_class_layout_count_type_and_duplicate_fields_are_strict() {
        for library in [true, false] {
            assert!(matches!(
                inspect(library, palette(library, vec![], 1)),
                SavedField::Invalid { .. }
            ));
            assert!(matches!(
                inspect(library, palette(library, vec![], -1)),
                SavedField::Invalid { .. }
            ));
            assert!(matches!(
                inspect(library, palette(library, vec![row(!library, "X")], 1)),
                SavedField::Invalid { .. }
            ));
        }
        let mut wrong = palette(false, vec![], 0);
        if let Value::Class(c) = &mut wrong {
            Arc::make_mut(&mut c.metadata).member_names = vec!["_items".into(), "_size".into()];
        }
        assert!(matches!(inspect(false, wrong), SavedField::Invalid { .. }));
        let r = object(ITEM_CLASS, vec![("_id", int(1)), ("_id", int(2))]);
        assert!(matches!(
            inspect(false, palette(false, vec![r], 1)),
            SavedField::Invalid { .. }
        ));
    }
    #[test]
    fn library_fluorochrome_first_item_states_unknowns_and_json_roundtrip() {
        let list = |items: Vec<Value>, size: i32| {
            object(
            "NovoCyte.ExpClass.Fluorochromes",
            vec![
                ("_list", object("System.Collections.Generic.List`1[[NovoCyte.ExpClass.Fluorochrome, NovoExpress]]", vec![
                    ("_size", int(size)),
                    ("_items", Value::Array(Array { dimensions: vec![items.len()], lower_bounds: vec![],
                        element_type: BinaryType::Class { name: "NovoCyte.ExpClass.Fluorochrome".into(), library_id: 1 }, values: items })),
                ])),
                ("_unstainNames", Value::Null),
            ],
        )
        };
        let valid = object(
            "NovoCyte.ExpClass.Fluorochrome",
            vec![("_name", string("actual-first")), ("_future", int(3))],
        );
        let invalid = object("Other.Fluorochrome", vec![]);
        let make = |value| {
            object(
                LIBRARY_CLASS,
                vec![
                    ("_dye", string("different-saved-label")),
                    ("_fluorochromes", value),
                ],
            )
        };
        let rows = decoded(inspect(
            true,
            palette(
                true,
                vec![
                    row(true, "missing"),
                    make(Value::Null),
                    make(list(vec![], 0)),
                    make(list(vec![Value::Null, valid.clone()], 2)),
                    make(list(vec![valid.clone(), invalid, Value::Null], 2)),
                    make(int(3)),
                    make(list(vec![], 1)),
                ],
                7,
            ),
        ));
        assert_eq!(rows[0].fluorochromes, SavedField::Missing);
        assert_eq!(rows[1].fluorochromes, SavedField::Null);
        let SavedField::Decoded { value: empty } = &rows[2].fluorochromes else {
            panic!()
        };
        assert!(empty.items.is_empty());
        let SavedField::Decoded { value: null_first } = &rows[3].fluorochromes else {
            panic!()
        };
        assert_eq!(null_first.items[0], SavedField::Null);
        let SavedField::Decoded { value: fluors } = &rows[4].fluorochromes else {
            panic!()
        };
        assert_eq!(fluors.items.len(), 2);
        let SavedField::Decoded { value: first } = &fluors.items[0] else {
            panic!()
        };
        assert_eq!(first.name.as_deref(), Some("actual-first"));
        assert_eq!(first.unprojected_fields, ["_future"]);
        assert_eq!(fluors.unprojected_fields, ["_unstainNames"]);
        assert!(matches!(fluors.items[1], SavedField::Invalid { .. }));
        for row in &rows[5..] {
            assert!(matches!(row.fluorochromes, SavedField::Invalid { .. }));
        }
        let json = serde_json::to_string(&rows).unwrap();
        assert_eq!(
            serde_json::from_str::<Vec<NcfSpectralPaletteItem>>(&json).unwrap(),
            rows
        );
        let mut old = serde_json::to_value(&rows[4]).unwrap();
        old.as_object_mut().unwrap().remove("fluorochromes");
        assert_eq!(
            serde_json::from_value::<NcfSpectralPaletteItem>(old)
                .unwrap()
                .fluorochromes,
            SavedField::Missing
        );
        // A similarly named field on recipient palettes is not a library carrier.
        let recipient = object(ITEM_CLASS, vec![("_fluorochromes", list(vec![valid], 1))]);
        let rows = decoded(inspect(false, palette(false, vec![recipient], 1)));
        assert_eq!(rows[0].fluorochromes, SavedField::Missing);
        assert_eq!(rows[0].unprojected_fields, ["_fluorochromes"]);
    }

    #[test]
    fn enums_are_exact_and_unknown_values_remain_inert() {
        let good = object(
            "NovoCyte.ExpClass.FLChannelID",
            vec![("value__", int(9999))],
        );
        let bad = object("Unrelated.FLChannelID", vec![("value__", int(1))]);
        let rows = decoded(inspect(
            false,
            palette(
                false,
                vec![
                    object(ITEM_CLASS, vec![("_emissionChannel", good)]),
                    object(ITEM_CLASS, vec![("_emissionChannel", bad)]),
                ],
                2,
            ),
        ));
        assert_eq!(
            rows[0].emission_channel,
            SavedField::Decoded { value: 9999 }
        );
        assert!(matches!(
            rows[1].emission_channel,
            SavedField::Invalid { .. }
        ));
    }
}
