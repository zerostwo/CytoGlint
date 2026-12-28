//! Inert copied-setup emission metadata. Native source display maps are distinct
//! from acquisition channel names. No native callbacks or system defaults run.
use crate::{
    ncf_acquisition_instrument::{self as instrument, SavedAcquisitionInstrument},
    ncf_saved_state::SavedField,
    nrbf::{BinaryType, Class, ClassMetadata, Document, Primitive, Value},
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, sync::Arc};
const LIMIT: usize = 10_000;
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedEmissionChannel {
    pub id: i32,
    pub display_name: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedEmissionMap {
    pub rows: Vec<SavedEmissionChannel>,
    /// Saved Lite lists establish absence. Full instrument extraction retains
    /// explicit rows only; unexecuted FLChannelConfig callbacks may add others.
    pub missing_is_null: bool,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedSetupEmission {
    pub channel_id: i32,
    pub channels: SavedEmissionMap,
}
impl SavedEmissionMap {
    pub fn display(&self, id: i32) -> Result<Option<&str>, String> {
        if self.rows.len() > LIMIT {
            return Err(err("too many display rows"));
        }
        match self.rows.iter().find(|r| r.id == id) {
            Some(r) => Ok(r.display_name.as_deref()),
            None if self.missing_is_null || id == 0 => Ok(None),
            None => Err(err("full instrument lacks an explicit default display row")),
        }
    }
}
impl SavedSetupEmission {
    /// The helper's FINAL assignment is the setup enum's mapped display. Its
    /// preceding first-dye assignment is overwritten. Only null/empty final
    /// display invokes the VM's row-dye reference emission fallback.
    pub fn effective_display(
        &self,
        is_unstained: bool,
        reference_emission: Option<&str>,
    ) -> Result<String, String> {
        if is_unstained {
            return Ok(String::new());
        }
        if let Some(s) = self
            .channels
            .display(self.channel_id)?
            .filter(|s| !s.is_empty())
        {
            return Ok(s.into());
        }
        let Some(s) = reference_emission.filter(|s| !s.is_empty()) else {
            return Ok(String::new());
        };
        let id =
            enum_id(s).ok_or_else(|| err("reference emission is not a native channel enum"))?;
        // StrEmissionChannel lacks ?. here: an absent mapped row is not an
        // established empty value. Preserve that unsupported state explicitly.
        let row = self
            .channels
            .rows
            .iter()
            .find(|r| r.id == id)
            .ok_or_else(|| err("reference fallback display row is missing"))?;
        Ok(row.display_name.clone().unwrap_or_default())
    }
}
pub fn enum_id(name: &str) -> Option<i32> {
    if let Ok(n) = name.trim().parse::<i32>() {
        return Some(n);
    }
    ids()
        .into_iter()
        .find(|id| crate::ncf_acquisition_selection::channel_name(*id) == name.trim())
}
fn ids() -> Vec<i32> {
    (-3..=33)
        .chain(108..=114)
        .chain(205..=208)
        .chain(309..=318)
        .chain(407..=411)
        .chain(509..=519)
        .collect()
}
fn err(s: impl std::fmt::Display) -> String {
    format!("Unsupported native setup emission: {s}")
}
fn checked(c: &Class) -> Result<&Class, String> {
    if c.values.len() != c.metadata.member_names.len()
        || c.values.len() != c.metadata.member_types.len()
        || c.metadata
            .member_names
            .iter()
            .collect::<BTreeSet<_>>()
            .len()
            != c.values.len()
    {
        return Err(err("duplicate or mismatched class members"));
    }
    Ok(c)
}
fn class<'a>(d: &'a Document, v: &'a Value, name: &str) -> Result<&'a Class, String> {
    let c = d
        .resolve(v)?
        .as_class()
        .ok_or_else(|| err("expected class"))?;
    checked(c)?;
    if c.metadata.name != name {
        return Err(err(format!("expected {name}")));
    }
    Ok(c)
}
fn required<'a>(d: &'a Document, c: &'a Class, name: &str) -> Result<&'a Value, String> {
    d.resolve(
        c.member(name)
            .ok_or_else(|| err(format!("missing {name}")))?,
    )
}
fn int(d: &Document, v: &Value, name: &str) -> Result<i32, String> {
    match d.resolve(v)? {
        Value::Primitive(Primitive::Int32(n)) => Ok(*n),
        v => {
            let c = class(d, v, name)?;
            if c.metadata.member_names != ["value__"] {
                return Err(err("invalid enum members"));
            }
            match required(d, c, "value__")? {
                Value::Primitive(Primitive::Int32(n)) => Ok(*n),
                _ => Err(err("expected Int32 enum")),
            }
        }
    }
}
fn optional_string(d: &Document, c: &Class, name: &str) -> Result<Option<String>, String> {
    match c.member(name).map(|v| d.resolve(v)).transpose()? {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        _ => Err(err(format!("invalid string {name}"))),
    }
}
fn array<'a>(d: &'a Document, v: &'a Value) -> Result<&'a [Value], String> {
    let a = d
        .resolve(v)?
        .as_array()
        .ok_or_else(|| err("expected array"))?;
    if a.values.len() > LIMIT
        || a.dimensions != [a.values.len()]
        || (!a.lower_bounds.is_empty() && a.lower_bounds != [0])
        || !matches!(
            a.element_type,
            BinaryType::Object | BinaryType::Class { .. }
        )
    {
        return Err(err("invalid array shape"));
    }
    Ok(&a.values)
}
fn list<'a>(d: &'a Document, v: &'a Value, element: &str) -> Result<&'a [Value], String> {
    let c = d
        .resolve(v)?
        .as_class()
        .ok_or_else(|| err("expected list"))?;
    checked(c)?;
    let prefix = format!("System.Collections.Generic.List`1[[{element},");
    if c.metadata
        .name
        .strip_prefix(&prefix)
        .and_then(|s| s.strip_suffix("]]"))
        .is_none_or(|s| s.trim().is_empty() || s.contains(['[', ']']))
    {
        return Err(err("unexpected list type"));
    }
    let n = match required(d, c, "_size")? {
        Value::Primitive(Primitive::Int32(n)) => *n,
        _ => return Err(err("invalid list size")),
    };
    let items = required(d, c, "_items")?;
    if let Some(a) = items.as_array() {
        if let BinaryType::Class { name, .. } = &a.element_type {
            if name != element {
                return Err(err("list array element type differs"));
            }
        }
    }
    let a = array(d, items)?;
    if n < 0 || n as usize > a.len() {
        return Err(err("list size exceeds array"));
    }
    Ok(&a[..n as usize])
}
/// Exact ordered, persisted Lite channel display rows; duplicate IDs retain
/// native first-match behavior rather than being overwritten by a map insert.
pub fn inspect_lite(d: &Document, v: &Value) -> Result<SavedEmissionMap, String> {
    let c = class(d, v, "NovoCyte.SysClass.CytometerLiteInfo")?;
    let config = class(
        d,
        required(d, c, "_defaultFLChannelConfig")?,
        "NovoCyte.SysClass.FLChannelLiteConfig",
    )?;
    let rows = list(
        d,
        required(d, config, "_list")?,
        "NovoCyte.SysClass.FLChannelLite",
    )?
    .iter()
    .map(|v| {
        let c = class(d, v, "NovoCyte.SysClass.FLChannelLite")?;
        Ok(SavedEmissionChannel {
            id: int(d, required(d, c, "_id")?, "NovoCyte.ExpClass.FLChannelID")?,
            display_name: optional_string(d, c, "_displayName")?,
        })
    })
    .collect::<Result<Vec<_>, String>>()?;
    Ok(SavedEmissionMap {
        rows,
        missing_is_null: true,
    })
}
fn acquired(d: &Document, v: &Value) -> Result<SavedAcquisitionInstrument, String> {
    // Reuse the established typed acquisition decoder without invoking its
    // graph loader or substituting global instrument metadata.
    let wrapper = Class {
        metadata: Arc::new(ClassMetadata {
            name: "NovoCyte.ExpClass.SampleGraph".into(),
            library_id: None,
            member_names: vec!["_cytometerInfo".into()],
            member_types: vec![BinaryType::Object],
        }),
        values: vec![v.clone()],
    };
    match instrument::inspect(d, &wrapper)? {
        SavedField::Decoded { value } => Ok(value),
        SavedField::Invalid { error } => Err(error),
        _ => Err(err("missing acquired instrument")),
    }
}
pub fn inspect_instrument(d: &Document, v: &Value) -> Result<SavedEmissionMap, String> {
    let c = class(d, v, "NovoCyte.SysClass.CytometerInfo")?;
    let acquired = acquired(d, v)?;
    let config = class(
        d,
        required(d, c, "_defaultFLChannelConfig")?,
        "NovoCyte.ExpClass.FLChannelConfig",
    )?;
    let read_filters = || -> Result<Vec<(i32, Option<String>)>, String> {
        let pmt = class(
            d,
            required(d, c, "_pmtConfig")?,
            "NovoCyte.SysClass.PMTConfig",
        )?;
        let filters = array(d, required(d, pmt, "_list")?)?
            .iter()
            .map(|v| {
                let row = class(d, v, "NovoCyte.SysClass.PMTInfo")?;
                Ok((
                    int(
                        d,
                        required(d, row, "_id")?,
                        "NovoCyte.ExpClass.DetectionChannel",
                    )?,
                    optional_string(d, row, "_name")?,
                ))
            })
            .collect::<Result<Vec<_>, String>>()?;
        Ok(filters)
    };
    let mut filters = None;
    let mut rows: Vec<SavedEmissionChannel> = vec![];
    for v in list(
        d,
        required(d, config, "_list")?,
        "NovoCyte.ExpClass.FLChannel",
    )? {
        let row = class(d, v, "NovoCyte.ExpClass.FLChannel")?;
        let id = int(d, required(d, row, "_id")?, "NovoCyte.ExpClass.FLChannelID")?;
        if !ids().contains(&id) || id == 0 {
            return Err(err("invalid default channel ID"));
        }
        let enum_name = crate::ncf_acquisition_selection::channel_name(id);
        let display =
            if let Some(name) = optional_string(d, row, "_name")?.filter(|s| !s.is_empty()) {
                name
            } else if id == -1 && instrument::effective_type(&acquired)? == 5 {
                "BSSC".into()
            } else if id < 0 {
                enum_name
            } else {
                let detector = instrument::detection_channel(&acquired, id)?;
                if filters.is_none() {
                    filters = Some(read_filters()?);
                }
                if let Some(filter) = filters
                    .as_ref()
                    .unwrap()
                    .iter()
                    .find(|(i, _)| *i == detector)
                    .and_then(|(_, s)| s.as_ref())
                    .filter(|s| !s.is_empty())
                {
                    let units: Vec<u16> = filter.encode_utf16().take(3).collect();
                    if units.len() != 3 {
                        return Err(err("filter shorter than three UTF-16 units"));
                    }
                    let filter = String::from_utf16(&units)
                        .map_err(|_| err("filter prefix splits a Unicode scalar"))?;
                    format!(
                        "{}{filter}",
                        if enum_name.starts_with("UV") {
                            &enum_name[..2]
                        } else {
                            &enum_name[..1]
                        }
                    )
                } else {
                    enum_name
                }
            };
        // CreateCytometerLiteInfo writes to a pre-created first ID row, so later
        // duplicate full config IDs overwrite it. Saved Lite lookup differs.
        if let Some(r) = rows.iter_mut().find(|r| r.id == id) {
            r.display_name = Some(display);
        } else {
            rows.push(SavedEmissionChannel {
                id,
                display_name: Some(display),
            });
        }
    }
    Ok(SavedEmissionMap {
        rows,
        missing_is_null: false,
    })
}
pub fn inspect_graph(d: &Document, emission_id: i32) -> Result<SavedSetupEmission, String> {
    let c = class(d, d.root()?, "NovoCyte.ExpClass.SampleGraph")?;
    Ok(SavedSetupEmission {
        channel_id: emission_id,
        channels: inspect_instrument(d, required(d, c, "_cytometerInfo")?)?,
    })
}
fn setup(d: &Document, c: &Class, library: bool) -> Result<Option<SavedSetupEmission>, String> {
    checked(c)?;
    let expected = if library {
        "NovoCyte.ExpClass.SpectralLibSetupItem"
    } else {
        "NovoCyte.ExpClass.SpectralSetupItem"
    };
    if c.metadata.name != expected {
        return Err(err("wrong setup class"));
    }
    let unstained = match c.member("_isUnstained").map(|v| d.resolve(v)).transpose()? {
        None => false,
        Some(Value::Primitive(Primitive::Boolean(b))) => *b,
        _ => return Err(err("invalid unstained flag")),
    };
    let id = if library && unstained {
        0
    } else if library {
        let f = class(
            d,
            required(d, c, "_fluorochromes")?,
            "NovoCyte.ExpClass.Fluorochromes",
        )?;
        let values = list(
            d,
            required(d, f, "_list")?,
            "NovoCyte.ExpClass.Fluorochrome",
        )?;
        let f = class(
            d,
            values
                .first()
                .ok_or_else(|| err("empty library fluorochrome list"))?,
            "NovoCyte.ExpClass.Fluorochrome",
        )?;
        int(
            d,
            required(d, f, "_emissionChannel")?,
            "NovoCyte.ExpClass.FLChannelID",
        )?
    } else {
        match c.member("_emissionChannel") {
            Some(v) => int(d, v, "NovoCyte.ExpClass.FLChannelID")?,
            None => 0,
        }
    };
    let channels = match c
        .member("_cytometerLiteInfo")
        .map(|v| d.resolve(v))
        .transpose()?
    {
        Some(v) if !matches!(v, Value::Null) => inspect_lite(d, v)?,
        _ if library => inspect_instrument(d, required(d, c, "_cytometerInfo")?)?,
        _ => return Ok(None),
    };
    Ok(Some(SavedSetupEmission {
        channel_id: id,
        channels,
    }))
}
pub fn inspect_setup_item(
    d: &Document,
    c: &Class,
    library: bool,
) -> SavedField<SavedSetupEmission> {
    match setup(d, c, library) {
        Ok(Some(value)) => SavedField::Decoded { value },
        Ok(None) => {
            if c.member("_cytometerLiteInfo").is_some() {
                SavedField::Null
            } else {
                SavedField::Missing
            }
        }
        Err(error) => SavedField::Invalid { error },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nrbf::Array;
    use std::collections::BTreeMap;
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
    fn n(v: i32) -> Value {
        Value::Primitive(Primitive::Int32(v))
    }
    fn s(v: &str) -> Value {
        Value::String(v.into())
    }
    fn a(values: Vec<Value>) -> Value {
        Value::Array(Array {
            dimensions: vec![values.len()],
            lower_bounds: vec![0],
            element_type: BinaryType::Object,
            values,
        })
    }
    fn l(element: &str, values: Vec<Value>) -> Value {
        object(
            &format!("System.Collections.Generic.List`1[[{element}, NovoExpress]]"),
            vec![("_size", n(values.len() as i32)), ("_items", a(values))],
        )
    }
    fn doc() -> Document {
        Document {
            root_id: 1,
            objects: BTreeMap::new(),
            libraries: BTreeMap::new(),
        }
    }
    fn lite(rows: Vec<(i32, Value)>) -> Value {
        object(
            "NovoCyte.SysClass.CytometerLiteInfo",
            vec![(
                "_defaultFLChannelConfig",
                object(
                    "NovoCyte.SysClass.FLChannelLiteConfig",
                    vec![(
                        "_list",
                        l(
                            "NovoCyte.SysClass.FLChannelLite",
                            rows.into_iter()
                                .map(|(id, name)| {
                                    object(
                                        "NovoCyte.SysClass.FLChannelLite",
                                        vec![("_id", n(id)), ("_displayName", name)],
                                    )
                                })
                                .collect(),
                        ),
                    )],
                ),
            )],
        )
    }
    fn full(rows: Vec<(i32, Value)>, filters: Vec<(i32, Value)>) -> Value {
        object(
            "NovoCyte.SysClass.CytometerInfo",
            vec![
                ("_novoCyteType", n(5)),
                (
                    "_defaultFLChannelConfig",
                    object(
                        "NovoCyte.ExpClass.FLChannelConfig",
                        vec![(
                            "_list",
                            l(
                                "NovoCyte.ExpClass.FLChannel",
                                rows.into_iter()
                                    .map(|(id, name)| {
                                        object(
                                            "NovoCyte.ExpClass.FLChannel",
                                            vec![("_id", n(id)), ("_name", name)],
                                        )
                                    })
                                    .collect(),
                            ),
                        )],
                    ),
                ),
                (
                    "_pmtConfig",
                    object(
                        "NovoCyte.SysClass.PMTConfig",
                        vec![(
                            "_list",
                            a(filters
                                .into_iter()
                                .map(|(id, name)| {
                                    object(
                                        "NovoCyte.SysClass.PMTInfo",
                                        vec![("_id", n(id)), ("_name", name)],
                                    )
                                })
                                .collect()),
                        )],
                    ),
                ),
            ],
        )
    }
    #[test]
    fn saved_lite_preserves_first_id_null_empty_and_missing_distinctions() {
        let m = inspect_lite(
            &doc(),
            &lite(vec![
                (1, s("B530")),
                (1, s("B999")),
                (2, Value::Null),
                (3, s("")),
            ]),
        )
        .unwrap();
        assert_eq!(m.display(1).unwrap(), Some("B530"));
        assert_eq!(m.display(2).unwrap(), None);
        assert_eq!(m.display(3).unwrap(), Some(""));
        assert_eq!(m.display(999).unwrap(), None);
        assert_eq!(m.rows.len(), 4);
    }
    #[test]
    fn final_setup_mapping_overrides_reference_emission_and_null_uses_row_dye_fallback() {
        let channels = inspect_lite(
            &doc(),
            &lite(vec![(1, s("R660")), (2, s("B530")), (3, Value::Null)]),
        )
        .unwrap();
        let mut value = SavedSetupEmission {
            channel_id: 1,
            channels,
        };
        assert_eq!(value.effective_display(false, Some("BL2")).unwrap(), "R660");
        value.channel_id = 3;
        assert_eq!(value.effective_display(false, Some("BL2")).unwrap(), "B530");
        assert_eq!(value.effective_display(false, None).unwrap(), "");
        assert_eq!(value.effective_display(true, Some("BL2")).unwrap(), "");
        assert!(value.effective_display(false, Some("B530")).is_err());
        assert!(value.effective_display(false, Some("BL4")).is_err());
    }
    #[test]
    fn full_instrument_uses_filter_not_acquisition_names_and_a10_scatter() {
        let m = inspect_instrument(
            &doc(),
            &full(
                vec![
                    (1, Value::Null),
                    (2, s("Custom source name")),
                    (-1, Value::Null),
                    (26, Value::Null),
                    (3, Value::Null),
                ],
                vec![(19, s("530/30")), (33, s("355/40"))],
            ),
        )
        .unwrap();
        assert_eq!(m.display(1).unwrap(), Some("B530"));
        assert_eq!(m.display(2).unwrap(), Some("Custom source name"));
        assert_eq!(m.display(-1).unwrap(), Some("BSSC"));
        assert_eq!(m.display(26).unwrap(), Some("UV355"));
        assert_eq!(m.display(3).unwrap(), Some("BL3"));
        assert!(m.display(4).is_err());
    }
    #[test]
    fn full_default_row_writes_last_while_pmt_lookup_uses_first() {
        let m = inspect_instrument(
            &doc(),
            &full(
                vec![(1, s("first")), (1, Value::Null)],
                vec![(19, s("530/30")), (19, s("999/30"))],
            ),
        )
        .unwrap();
        assert_eq!(m.rows.len(), 1);
        assert_eq!(m.display(1).unwrap(), Some("B530"));
        assert!(
            inspect_instrument(&doc(), &full(vec![(1, Value::Null)], vec![(19, s("53"))])).is_err()
        );
    }
    #[test]
    fn graph_and_library_full_fallback_resolve_their_own_source_instrument() {
        let instrument = full(vec![(2, Value::Null)], vec![(20, s("575/25"))]);
        let mut d = doc();
        d.objects.insert(
            1,
            object(
                "NovoCyte.ExpClass.SampleGraph",
                vec![("_cytometerInfo", instrument.clone())],
            ),
        );
        let graph = inspect_graph(&d, 2).unwrap();
        assert_eq!(graph.effective_display(false, None).unwrap(), "B575");
        let library = object(
            "NovoCyte.ExpClass.SpectralLibSetupItem",
            vec![
                ("_cytometerLiteInfo", Value::Null),
                ("_cytometerInfo", instrument),
                (
                    "_fluorochromes",
                    object(
                        "NovoCyte.ExpClass.Fluorochromes",
                        vec![(
                            "_list",
                            l(
                                "NovoCyte.ExpClass.Fluorochrome",
                                vec![object(
                                    "NovoCyte.ExpClass.Fluorochrome",
                                    vec![("_emissionChannel", n(2))],
                                )],
                            ),
                        )],
                    ),
                ),
            ],
        );
        let SavedField::Decoded { value } =
            inspect_setup_item(&d, library.as_class().unwrap(), true)
        else {
            panic!("library not decoded")
        };
        assert_eq!(value, graph);
    }
    #[test]
    fn library_prefers_lite_to_full_and_uses_first_fluorochrome() {
        let library = object(
            "NovoCyte.ExpClass.SpectralLibSetupItem",
            vec![
                ("_cytometerLiteInfo", lite(vec![(2, s("Y585"))])),
                ("_cytometerInfo", Value::Null),
                (
                    "_fluorochromes",
                    object(
                        "NovoCyte.ExpClass.Fluorochromes",
                        vec![(
                            "_list",
                            l(
                                "NovoCyte.ExpClass.Fluorochrome",
                                vec![
                                    object(
                                        "NovoCyte.ExpClass.Fluorochrome",
                                        vec![("_emissionChannel", n(2))],
                                    ),
                                    object(
                                        "NovoCyte.ExpClass.Fluorochrome",
                                        vec![("_emissionChannel", n(1))],
                                    ),
                                ],
                            ),
                        )],
                    ),
                ),
            ],
        );
        let SavedField::Decoded { value } =
            inspect_setup_item(&doc(), library.as_class().unwrap(), true)
        else {
            panic!("library not decoded")
        };
        assert_eq!(value.channel_id, 2);
        assert_eq!(value.effective_display(false, Some("BL1")).unwrap(), "Y585");
    }
    #[test]
    fn absent_and_invalid_setup_metadata_remain_distinct() {
        let absent = object("NovoCyte.ExpClass.SpectralSetupItem", vec![]);
        assert!(matches!(
            inspect_setup_item(&doc(), absent.as_class().unwrap(), false),
            SavedField::Missing
        ));
        let null = object(
            "NovoCyte.ExpClass.SpectralSetupItem",
            vec![("_cytometerLiteInfo", Value::Null)],
        );
        assert!(matches!(
            inspect_setup_item(&doc(), null.as_class().unwrap(), false),
            SavedField::Null
        ));
        let wrong = object(
            "NovoCyte.ExpClass.SpectralSetupItem",
            vec![("_cytometerLiteInfo", s("opaque"))],
        );
        assert!(matches!(
            inspect_setup_item(&doc(), wrong.as_class().unwrap(), false),
            SavedField::Invalid { .. }
        ));
    }
    #[test]
    fn invalid_classes_shape_and_count_are_rejected_without_inventing_displays() {
        assert!(inspect_lite(&doc(), &object("Wrong.Lite", vec![])).is_err());
        let malformed=object("NovoCyte.SysClass.CytometerLiteInfo",vec![("_defaultFLChannelConfig",object("NovoCyte.SysClass.FLChannelLiteConfig",vec![("_list",object("System.Collections.Generic.List`1[[NovoCyte.SysClass.FLChannelLite, NovoExpress]]",vec![("_size",n(1)),("_items",a(vec![]))]))]))]);
        assert!(inspect_lite(&doc(), &malformed).is_err());
        let duplicate = object(
            "NovoCyte.SysClass.CytometerLiteInfo",
            vec![
                ("_defaultFLChannelConfig", Value::Null),
                ("_defaultFLChannelConfig", Value::Null),
            ],
        );
        assert!(inspect_lite(&doc(), &duplicate).is_err());
    }
    #[test]
    fn explicit_default_display_does_not_require_unused_pmt_metadata() {
        let mut v = full(vec![(1, s("UV100"))], vec![]);
        let Value::Class(ref mut c) = v else {
            unreachable!()
        };
        let i = c
            .metadata
            .member_names
            .iter()
            .position(|s| s == "_pmtConfig")
            .unwrap();
        c.values[i] = Value::Null;
        let m = inspect_instrument(&doc(), &v).unwrap();
        assert_eq!(m.display(1).unwrap(), Some("UV100"));
        assert_eq!(m.display(0).unwrap(), None);
    }
    #[test]
    fn extra_enum_members_and_wrong_array_element_type_are_rejected() {
        let e = object(
            "NovoCyte.ExpClass.FLChannelID",
            vec![("value__", n(1)), ("extra", n(2))],
        );
        assert!(int(&doc(), &e, "NovoCyte.ExpClass.FLChannelID").is_err());
        let mut items = a(vec![]);
        let Value::Array(ref mut raw) = items else {
            unreachable!()
        };
        raw.element_type = BinaryType::Class {
            name: "Wrong.Element".into(),
            library_id: 1,
        };
        let values = object(
            "System.Collections.Generic.List`1[[NovoCyte.SysClass.FLChannelLite, NovoExpress]]",
            vec![("_size", n(0)), ("_items", items)],
        );
        assert!(list(&doc(), &values, "NovoCyte.SysClass.FLChannelLite").is_err());
    }
}
