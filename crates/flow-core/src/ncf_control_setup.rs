//! Inert projection of the saved specimen control setup. No native callbacks,
//! source selection, sample binding, or inferred defaults are applied here.
use crate::{
    ncf_saved_state::SavedField,
    nrbf::{BinaryType, Class, Document, Primitive, Value},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

pub const MAX_CONTROL_SETUP_ITEMS: usize = 10_000;
const ITEM_CLASS: &str = "NovoCyte.ExpClass.CompSetupItem";
const FIELDS: &[&str] = &[
    "_id",
    "_sampleID",
    "_negSampleID",
    "_posSampleID",
    "_parameter",
    "_fLChannelID",
    "_itemType",
    "_controlType",
    "_flagManualCal",
    "_useAsSource",
    "_useAsCompensationSource",
    "_selectedSpectralSourceIDForSelf",
    "_selectedCompensationSourceIDForSelf",
    "_dyeParameter",
    "_dyeDisplayName",
    "_negGateName",
    "_posGateName",
    "_fluorochrome",
];

/// Saved dye identity is distinct from the parameter and editable display label.
/// Missing fields remain absent; no native callbacks are executed here.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfFluorochrome {
    pub name: Option<String>,
    pub display_name: Option<String>,
    pub marker: Option<String>,
    pub unstained_owner: Option<String>,
    pub auto_fluorescence: Option<bool>,
    pub disabled: Option<bool>,
    pub absent_fields: Vec<String>,
    pub unprojected_fields: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfControlSetupItem {
    /// Zero-based active list position; saved IDs are not globally unique.
    pub row_index: usize,
    pub id: Option<i32>,
    pub sample_id: Option<i32>,
    pub neg_sample_id: Option<i32>,
    pub pos_sample_id: Option<i32>,
    pub parameter: Option<String>,
    /// Saved NovoCyte.ExpClass.FLChannelID value; unknown numbers stay inert.
    pub fl_channel_id: Option<i32>,
    /// CompSetupItem.ItemType_e: 0 none, 1 single stain, 2 unstained, 3 autofluorescence.
    pub item_type: Option<i32>,
    /// CompSetupItem.ControlType_e: 0 none, 1 beads, 2 cells.
    pub control_type: Option<i32>,
    pub flag_manual_cal: Option<bool>,
    pub use_as_source: Option<bool>,
    pub use_as_compensation_source: Option<bool>,
    pub selected_spectral_source_id_for_self: Option<i32>,
    pub selected_compensation_source_id_for_self: Option<i32>,
    pub dye_parameter: Option<String>,
    pub dye_display_name: Option<String>,
    pub neg_gate_name: Option<String>,
    pub pos_gate_name: Option<String>,
    #[serde(default)]
    pub fluorochrome: SavedField<NcfFluorochrome>,
    /// Distinguishes a missing string from an explicitly saved null string.
    pub absent_fields: Vec<String>,
    /// Values remain in the original archived ExpGraph, not interpreted here.
    pub unprojected_fields: Vec<String>,
}

fn error(message: impl std::fmt::Display) -> String {
    format!("Unsupported NCF control setup: {message}")
}
fn class<'a>(doc: &'a Document, value: &'a Value) -> Result<&'a Class, String> {
    let c = doc
        .resolve(value)?
        .as_class()
        .ok_or_else(|| error("expected class"))?;
    let mut names = BTreeSet::new();
    if c.values.len() != c.metadata.member_names.len()
        || c.metadata.member_types.len() != c.metadata.member_names.len()
        || c.metadata
            .member_names
            .iter()
            .any(|name| !names.insert(name))
    {
        return Err(error("duplicate or mismatched class members"));
    }
    Ok(c)
}
fn field<'a>(doc: &'a Document, c: &'a Class, name: &str) -> Result<Option<&'a Value>, String> {
    c.member(name).map(|value| doc.resolve(value)).transpose()
}
fn required<'a>(doc: &'a Document, c: &'a Class, name: &str) -> Result<&'a Value, String> {
    field(doc, c, name)?.ok_or_else(|| error(format!("missing {name}")))
}
fn int(value: &Value) -> Result<i32, String> {
    match value {
        Value::Primitive(Primitive::Int32(value)) => Ok(*value),
        _ => Err(error("expected Int32")),
    }
}
fn enumeration(doc: &Document, value: &Value, expected: &str) -> Result<i32, String> {
    if matches!(value, Value::Primitive(_)) {
        return int(value);
    }
    let c = class(doc, value)?;
    if c.metadata.name != expected || c.metadata.member_names != ["value__"] {
        return Err(error(format!("expected enum {expected}")));
    }
    int(required(doc, c, "value__")?)
}

fn fluorochrome(doc: &Document, row: &Class) -> SavedField<NcfFluorochrome> {
    inspect_fluorochrome(doc, row.member("_fluorochrome"))
}

/// Reuse the exact inert identity projection for control and library carriers.
pub(crate) fn inspect_fluorochrome(
    doc: &Document,
    value: Option<&Value>,
) -> SavedField<NcfFluorochrome> {
    let Some(value) = value else {
        return SavedField::Missing;
    };
    let parse = || -> Result<Option<NcfFluorochrome>, String> {
        let value = doc.resolve(value)?;
        if matches!(value, Value::Null) {
            return Ok(None);
        }
        let c = class(doc, value)?;
        if c.metadata.name != "NovoCyte.ExpClass.Fluorochrome" {
            return Err(error("expected Fluorochrome"));
        }
        let string = |name| match field(doc, c, name)? {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(value)) => Ok(Some(value.clone())),
            _ => Err(error(format!("expected String or null for {name}"))),
        };
        let boolean = |name| {
            field(doc, c, name)?
                .map(|value| {
                    value
                        .as_bool()
                        .ok_or_else(|| error(format!("expected Boolean for {name}")))
                })
                .transpose()
        };
        const FIELDS: &[&str] = &[
            "_name",
            "_disPlayName",
            "_marker",
            "_unstainName",
            "_isAutoFluor",
            "_isDisable",
        ];
        Ok(Some(NcfFluorochrome {
            name: string("_name")?,
            display_name: string("_disPlayName")?,
            marker: string("_marker")?,
            unstained_owner: string("_unstainName")?,
            auto_fluorescence: boolean("_isAutoFluor")?,
            disabled: boolean("_isDisable")?,
            absent_fields: FIELDS
                .iter()
                .filter(|name| c.member(name).is_none())
                .map(|name| (*name).into())
                .collect(),
            unprojected_fields: c
                .metadata
                .member_names
                .iter()
                .filter(|name| !FIELDS.contains(&name.as_str()))
                .cloned()
                .collect(),
        }))
    };
    match parse() {
        Ok(None) => SavedField::Null,
        Ok(Some(value)) => SavedField::Decoded { value },
        Err(error) => SavedField::Invalid { error },
    }
}
fn item(doc: &Document, value: &Value, row_index: usize) -> Result<NcfControlSetupItem, String> {
    let c = class(doc, value)?;
    if c.metadata.name != ITEM_CLASS {
        return Err(error("expected CompSetupItem"));
    }
    let integer = |name| field(doc, c, name)?.map(int).transpose();
    let boolean = |name| {
        field(doc, c, name)?
            .map(|value| {
                value
                    .as_bool()
                    .ok_or_else(|| error(format!("expected Boolean for {name}")))
            })
            .transpose()
    };
    let string = |name| match field(doc, c, name)? {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        _ => Err(error(format!("expected String or null for {name}"))),
    };
    let en = |name, expected| {
        field(doc, c, name)?
            .map(|v| enumeration(doc, v, expected))
            .transpose()
    };
    Ok(NcfControlSetupItem {
        row_index,
        id: integer("_id")?,
        sample_id: integer("_sampleID")?,
        neg_sample_id: integer("_negSampleID")?,
        pos_sample_id: integer("_posSampleID")?,
        parameter: string("_parameter")?,
        fl_channel_id: en("_fLChannelID", "NovoCyte.ExpClass.FLChannelID")?,
        item_type: en("_itemType", "NovoCyte.ExpClass.CompSetupItem+ItemType_e")?,
        control_type: en(
            "_controlType",
            "NovoCyte.ExpClass.CompSetupItem+ControlType_e",
        )?,
        flag_manual_cal: boolean("_flagManualCal")?,
        use_as_source: boolean("_useAsSource")?,
        use_as_compensation_source: boolean("_useAsCompensationSource")?,
        selected_spectral_source_id_for_self: integer("_selectedSpectralSourceIDForSelf")?,
        selected_compensation_source_id_for_self: integer("_selectedCompensationSourceIDForSelf")?,
        dye_parameter: string("_dyeParameter")?,
        dye_display_name: string("_dyeDisplayName")?,
        neg_gate_name: string("_negGateName")?,
        pos_gate_name: string("_posGateName")?,
        fluorochrome: fluorochrome(doc, c),
        absent_fields: FIELDS
            .iter()
            .filter(|name| c.member(name).is_none())
            .map(|s| (*s).into())
            .collect(),
        unprojected_fields: c
            .metadata
            .member_names
            .iter()
            .filter(|name| !FIELDS.contains(&name.as_str()))
            .cloned()
            .collect(),
    })
}
fn list(doc: &Document, value: &Value) -> Result<Vec<NcfControlSetupItem>, String> {
    let c = class(doc, value)?;
    let assembly = c
        .metadata
        .name
        .strip_prefix("System.Collections.Generic.List`1[[NovoCyte.ExpClass.CompSetupItem,")
        .and_then(|name| name.strip_suffix("]]"))
        .filter(|assembly| !assembly.trim().is_empty() && !assembly.contains(['[', ']']));
    if assembly.is_none() {
        return Err(error("expected List<CompSetupItem>"));
    }
    let count = int(required(doc, c, "_size")?)?;
    let array = required(doc, c, "_items")?
        .as_array()
        .ok_or_else(|| error("expected item array"))?;
    if count < 0
        || count as usize > MAX_CONTROL_SETUP_ITEMS
        || count as usize > array.values.len()
        || array.values.len() > MAX_CONTROL_SETUP_ITEMS
        || array.dimensions != [array.values.len()]
        || (!array.lower_bounds.is_empty() && array.lower_bounds != [0])
        || !match &array.element_type {
            BinaryType::Object => true,
            BinaryType::Class { name, .. } => name == ITEM_CLASS,
            _ => false,
        }
    {
        return Err(error("invalid list dimensions, element type, or count"));
    }
    // Ordinary rows may share their unassigned ID of zero, and spectral IDs
    // are scoped by dye. Even repeated object references remain distinct saved
    // list positions; ownership is a separate interpretation step.
    array.values[..count as usize]
        .iter()
        .enumerate()
        .map(|(row_index, value)| item(doc, value, row_index))
        .collect()
}

/// A malformed auxiliary setup does not invalidate the saved hierarchy or matrices.
pub(crate) fn inspect(doc: &Document, specimen: &Class) -> SavedField<Vec<NcfControlSetupItem>> {
    let Some(value) = specimen.member("_compSetup") else {
        return SavedField::Missing;
    };
    match doc.resolve(value) {
        Ok(Value::Null) => SavedField::Null,
        Ok(value) => match list(doc, value) {
            Ok(value) => SavedField::Decoded { value },
            Err(error) => SavedField::Invalid { error },
        },
        Err(error) => SavedField::Invalid { error },
    }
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
                member_names: fields.iter().map(|(name, _)| (*name).into()).collect(),
                member_types: vec![BinaryType::Object; fields.len()],
            }),
            values: fields.into_iter().map(|(_, value)| value).collect(),
        })
    }
    fn int32(value: i32) -> Value {
        Value::Primitive(Primitive::Int32(value))
    }
    fn en(name: &str, value: i32) -> Value {
        object(name, vec![("value__", int32(value))])
    }
    fn row(id: i32) -> Value {
        object(ITEM_CLASS, vec![("_id", int32(id))])
    }
    fn array(values: Vec<Value>) -> Value {
        Value::Array(Array {
            dimensions: vec![values.len()],
            lower_bounds: vec![0],
            element_type: BinaryType::Class {
                name: ITEM_CLASS.into(),
                library_id: 1,
            },
            values,
        })
    }
    fn setup(count: i32, values: Vec<Value>) -> Value {
        object("System.Collections.Generic.List`1[[NovoCyte.ExpClass.CompSetupItem, NovoExpress, Version=1.0.0.0]]",
            vec![("_size", int32(count)), ("_items", array(values))])
    }
    fn doc() -> Document {
        Document {
            root_id: 1,
            objects: BTreeMap::new(),
            libraries: BTreeMap::new(),
        }
    }
    fn project(value: Value) -> SavedField<Vec<NcfControlSetupItem>> {
        let specimen = object("NovoCyte.ExpClass.Specimen", vec![("_compSetup", value)]);
        inspect(&doc(), specimen.as_class().unwrap())
    }
    fn invalid(value: Value) {
        assert!(matches!(project(value), SavedField::Invalid { .. }));
    }
    #[test]
    fn preserves_missing_null_empty_and_explicit_defaults_separately() {
        let specimen = object("NovoCyte.ExpClass.Specimen", vec![]);
        assert_eq!(
            inspect(&doc(), specimen.as_class().unwrap()),
            SavedField::Missing
        );
        assert_eq!(project(Value::Null), SavedField::Null);
        assert_eq!(
            project(setup(0, vec![])),
            SavedField::Decoded { value: vec![] }
        );
        let value = object(
            ITEM_CLASS,
            vec![
                ("_id", int32(0)),
                (
                    "_flagManualCal",
                    Value::Primitive(Primitive::Boolean(false)),
                ),
                ("_parameter", Value::Null),
                ("_dyeDisplayName", Value::String(String::new())),
                ("_futureData", object("Uninterpreted", vec![])),
            ],
        );
        let SavedField::Decoded { value } = project(setup(1, vec![value])) else {
            panic!("decode");
        };
        let r = &value[0];
        assert_eq!(r.id, Some(0));
        assert_eq!(r.sample_id, None);
        assert_eq!(r.flag_manual_cal, Some(false));
        assert_eq!(r.use_as_source, None);
        assert_eq!(r.parameter, None);
        assert!(!r.absent_fields.iter().any(|f| f == "_parameter"));
        assert!(r.absent_fields.iter().any(|f| f == "_sampleID"));
        assert_eq!(r.dye_display_name.as_deref(), Some(""));
        assert_eq!(r.unprojected_fields, ["_futureData"]);
    }
    #[test]
    fn retains_all_saved_fields_without_sample_or_role_inference() {
        let value = object(
            ITEM_CLASS,
            vec![
                ("_id", int32(12)),
                ("_sampleID", int32(7)),
                ("_negSampleID", int32(-1)),
                ("_posSampleID", int32(8)),
                ("_parameter", Value::String("BL1-H".into())),
                ("_fLChannelID", en("NovoCyte.ExpClass.FLChannelID", -3)),
                (
                    "_itemType",
                    en("NovoCyte.ExpClass.CompSetupItem+ItemType_e", 3),
                ),
                (
                    "_controlType",
                    en("NovoCyte.ExpClass.CompSetupItem+ControlType_e", 2),
                ),
                ("_flagManualCal", Value::Primitive(Primitive::Boolean(true))),
                ("_useAsSource", Value::Primitive(Primitive::Boolean(false))),
                (
                    "_useAsCompensationSource",
                    Value::Primitive(Primitive::Boolean(true)),
                ),
                ("_selectedSpectralSourceIDForSelf", int32(97)),
                ("_selectedCompensationSourceIDForSelf", int32(98)),
                ("_dyeParameter", Value::String("Saved-Dye-H".into())),
                ("_dyeDisplayName", Value::String("Saved name".into())),
                ("_negGateName", Value::String("Negative".into())),
                ("_posGateName", Value::String("Positive".into())),
                ("_fluorochrome", Value::Null),
            ],
        );
        let SavedField::Decoded { value } = project(setup(1, vec![value])) else {
            panic!("decode");
        };
        assert_eq!(
            value[0],
            NcfControlSetupItem {
                row_index: 0,
                id: Some(12),
                sample_id: Some(7),
                neg_sample_id: Some(-1),
                pos_sample_id: Some(8),
                parameter: Some("BL1-H".into()),
                fl_channel_id: Some(-3),
                item_type: Some(3),
                control_type: Some(2),
                flag_manual_cal: Some(true),
                use_as_source: Some(false),
                use_as_compensation_source: Some(true),
                selected_spectral_source_id_for_self: Some(97),
                selected_compensation_source_id_for_self: Some(98),
                dye_parameter: Some("Saved-Dye-H".into()),
                dye_display_name: Some("Saved name".into()),
                neg_gate_name: Some("Negative".into()),
                pos_gate_name: Some("Positive".into()),
                fluorochrome: SavedField::Null,
                absent_fields: vec![],
                unprojected_fields: vec![],
            }
        );
        let json = serde_json::to_string(&value).unwrap();
        assert_eq!(
            serde_json::from_str::<Vec<NcfControlSetupItem>>(&json).unwrap(),
            value
        );
    }
    #[test]
    fn enum_primitives_and_unknown_values_stay_saved_numbers() {
        let value = object(
            ITEM_CLASS,
            vec![
                ("_itemType", int32(91)),
                ("_controlType", int32(-5)),
                ("_fLChannelID", int32(519)),
            ],
        );
        let SavedField::Decoded { value } = project(setup(1, vec![value])) else {
            panic!("decode");
        };
        assert_eq!(
            (
                value[0].item_type,
                value[0].control_type,
                value[0].fl_channel_id
            ),
            (Some(91), Some(-5), Some(519))
        );
        for (field, value) in [
            (
                "_itemType",
                en("NovoCyte.ExpClass.Specimen+ControlType_e", 1),
            ),
            (
                "_controlType",
                en("NovoCyte.ExpClass.CompSetupItem+ItemType_e", 1),
            ),
            ("_fLChannelID", en("NovoCyte.SysClass.FLChannelID", 1)),
            ("_itemType", Value::Primitive(Primitive::Int64(1))),
            (
                "_itemType",
                object(
                    "NovoCyte.ExpClass.CompSetupItem+ItemType_e",
                    vec![("value__", int32(1)), ("other", int32(2))],
                ),
            ),
            ("_id", Value::Null),
            ("_sampleID", Value::Primitive(Primitive::UInt32(5))),
            ("_useAsSource", int32(1)),
            ("_parameter", int32(3)),
        ] {
            invalid(setup(1, vec![object(ITEM_CLASS, vec![(field, value)])]));
        }
    }

    #[test]
    fn dye_identity_is_exact_and_separate_from_parameter_and_display_name() {
        let dye = object(
            "NovoCyte.ExpClass.Fluorochrome",
            vec![
                ("_name", Value::String(" FITC ".into())),
                ("_disPlayName", Value::String("User label".into())),
                ("_marker", Value::String("CD3".into())),
                ("_unstainName", Value::Null),
                ("_isAutoFluor", Value::Primitive(Primitive::Boolean(false))),
                ("_isDisable", Value::Primitive(Primitive::Boolean(true))),
                ("_emissionChannel", int32(1)),
            ],
        );
        let SavedField::Decoded { value } = project(setup(
            1,
            vec![object(
                ITEM_CLASS,
                vec![
                    ("_fluorochrome", dye),
                    ("_dyeParameter", Value::String("Different-H".into())),
                ],
            )],
        )) else {
            panic!("row must remain readable");
        };
        let SavedField::Decoded { value: dye } = &value[0].fluorochrome else {
            panic!("dye");
        };
        assert_eq!(dye.name.as_deref(), Some(" FITC "));
        assert_eq!(dye.display_name.as_deref(), Some("User label"));
        assert_eq!(dye.marker.as_deref(), Some("CD3"));
        assert_eq!(dye.unstained_owner, None);
        assert!(dye.absent_fields.is_empty());
        assert_eq!(dye.auto_fluorescence, Some(false));
        assert_eq!(dye.disabled, Some(true));
        assert_eq!(dye.unprojected_fields, ["_emissionChannel"]);
        let mut old = serde_json::to_value(&value[0]).unwrap();
        old.as_object_mut().unwrap().remove("fluorochrome");
        assert_eq!(
            serde_json::from_value::<NcfControlSetupItem>(old)
                .unwrap()
                .fluorochrome,
            SavedField::Missing
        );
    }

    #[test]
    fn malformed_fluorochrome_is_local_to_the_identity_without_losing_setup_rows() {
        let bad = [
            int32(3),
            object("NovoCyte.ExpClass.FluorochromeOther", vec![]),
            object("NovoCyte.ExpClass.Fluorochrome", vec![("_name", int32(3))]),
            object(
                "NovoCyte.ExpClass.Fluorochrome",
                vec![("_isDisable", Value::Null)],
            ),
            object(
                "NovoCyte.ExpClass.Fluorochrome",
                vec![("_name", Value::Null), ("_name", Value::String("X".into()))],
            ),
        ];
        for dye in bad {
            let SavedField::Decoded { value } = project(setup(
                2,
                vec![
                    object(
                        ITEM_CLASS,
                        vec![
                            ("_id", int32(1)),
                            ("_sampleID", int32(7)),
                            ("_fluorochrome", dye),
                        ],
                    ),
                    row(2),
                ],
            )) else {
                panic!("invalid dye must not erase rows");
            };
            assert_eq!(value.len(), 2);
            assert_eq!(value[0].sample_id, Some(7));
            assert!(matches!(value[0].fluorochrome, SavedField::Invalid { .. }));
            assert_eq!(value[1].fluorochrome, SavedField::Missing);
        }
        for (fields, missing) in [(vec![], true), (vec![("_name", Value::Null)], false)] {
            let SavedField::Decoded { value } = project(setup(
                1,
                vec![object(
                    ITEM_CLASS,
                    vec![(
                        "_fluorochrome",
                        object("NovoCyte.ExpClass.Fluorochrome", fields),
                    )],
                )],
            )) else {
                panic!();
            };
            let SavedField::Decoded { value } = &value[0].fluorochrome else {
                panic!();
            };
            assert!(value.name.is_none());
            assert_eq!(value.absent_fields.iter().any(|f| f == "_name"), missing);
        }
    }
    #[test]
    fn rejects_malformed_lists_duplicate_fields_and_wrong_class_identities() {
        invalid(setup(-1, vec![]));
        invalid(setup(1, vec![]));
        invalid(setup(10_001, vec![]));
        invalid(setup(0, vec![Value::Null; 10_001]));
        invalid(setup(1, vec![Value::Null]));
        invalid(setup(
            1,
            vec![object("NovoCyte.ExpClass.CompSetupItemExtra", vec![])],
        ));
        invalid(setup(
            1,
            vec![object(
                ITEM_CLASS,
                vec![("_id", int32(1)), ("_id", int32(2))],
            )],
        ));
        invalid(object("System.Collections.Generic.List`1[[NovoCyte.ExpClass.CompSetupItemExtra, NovoExpress]]", vec![("_size", int32(0)), ("_items", array(vec![]))]));
        invalid(object(
            "System.Collections.Generic.List`1[[NovoCyte.ExpClass.CompSetupItem, NovoExpress]]",
            vec![
                ("_size", int32(0)),
                ("_size", int32(1)),
                ("_items", array(vec![])),
            ],
        ));
        for change in 0..4 {
            let mut value = setup(1, vec![row(1)]);
            let Value::Class(c) = &mut value else {
                unreachable!()
            };
            let Value::Array(a) = &mut c.values[1] else {
                unreachable!()
            };
            match change {
                0 => a.dimensions = vec![1, 1],
                1 => a.lower_bounds = vec![1],
                2 => a.lower_bounds = vec![0, 0],
                _ => a.element_type = BinaryType::String,
            }
            invalid(value);
        }
    }
    #[test]
    fn preserves_default_and_dye_scoped_duplicate_ids_in_saved_order() {
        let values = vec![
            object(
                ITEM_CLASS,
                vec![
                    ("_id", int32(0)),
                    ("_parameter", Value::String("BL2-H".into())),
                ],
            ),
            object(
                ITEM_CLASS,
                vec![
                    ("_id", int32(0)),
                    ("_parameter", Value::String("BL1-H".into())),
                ],
            ),
            object(
                ITEM_CLASS,
                vec![
                    ("_id", int32(1)),
                    ("_dyeParameter", Value::String("Dye-Y-H".into())),
                ],
            ),
            object(
                ITEM_CLASS,
                vec![
                    ("_id", int32(1)),
                    ("_dyeParameter", Value::String("Dye-X-H".into())),
                ],
            ),
        ];
        let SavedField::Decoded { value } = project(setup(4, values)) else {
            panic!("decode repeated IDs");
        };
        assert_eq!(
            value
                .iter()
                .map(|r| (r.row_index, r.id))
                .collect::<Vec<_>>(),
            vec![(0, Some(0)), (1, Some(0)), (2, Some(1)), (3, Some(1))]
        );
        assert_eq!(value[0].parameter.as_deref(), Some("BL2-H"));
        assert_eq!(value[1].parameter.as_deref(), Some("BL1-H"));
        assert_eq!(value[2].dye_parameter.as_deref(), Some("Dye-Y-H"));
        assert_eq!(value[3].dye_parameter.as_deref(), Some("Dye-X-H"));
    }
    #[test]
    fn follows_references_but_does_not_decode_trailing_capacity() {
        let mut doc = doc();
        doc.objects.insert(9, row(9));
        let list = setup(1, vec![Value::Reference(9), Value::Reference(999), row(9)]);
        doc.objects.insert(2, list);
        let specimen = object(
            "NovoCyte.ExpClass.Specimen",
            vec![("_compSetup", Value::Reference(2))],
        );
        let SavedField::Decoded { value } = inspect(&doc, specimen.as_class().unwrap()) else {
            panic!("decode");
        };
        assert_eq!(value.len(), 1);
        assert_eq!(value[0].id, Some(9));
        doc.objects.insert(9, object(ITEM_CLASS, vec![]));
        doc.objects
            .insert(2, setup(2, vec![Value::Reference(9), Value::Reference(9)]));
        let SavedField::Decoded { value } = inspect(&doc, specimen.as_class().unwrap()) else {
            panic!("decode repeated saved positions");
        };
        assert_eq!(
            value
                .iter()
                .map(|r| (r.row_index, r.id))
                .collect::<Vec<_>>(),
            vec![(0, None), (1, None)]
        );
        doc.objects.insert(9, Value::Reference(9));
        assert!(matches!(
            inspect(&doc, specimen.as_class().unwrap()),
            SavedField::Invalid { .. }
        ));
        invalid(Value::Reference(99));
    }
}
