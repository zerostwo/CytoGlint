//! Data-only SampleGraph projection for NCF event layout recovery.
//!
//! Class names remain inert. This module does not restore or execute saved
//! compensation, gates, callbacks, assemblies, or machine-global defaults.
//! Source contracts: docs/NCF-IMPORT-RESEARCH.md. Inherited List fields follow
//! Microsoft reference-source FormatterServices/SerializationFieldInfo: private
//! base fields are prefixed with `List`1+`, not matched by arbitrary suffix.

use crate::nrbf::{self, Class, Document, Primitive, Value};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

pub const MAX_CHANNELS: usize = 4096;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfParameter {
    pub raw_name: String,
    pub name: String,
    pub display_name: Option<String>,
    pub range: Option<f64>,
    pub low_range: Option<f64>,
    pub post_gain: Option<f64>,
    pub fl_channel_id: Option<i32>,
    pub source_type: Option<i32>,
    pub uncomp_type: Option<i32>,
    pub available: Option<bool>,
    pub skip: Option<bool>,
    /// True only when metadata comes from an actual serialized Parameter.
    pub metadata_present: bool,
    pub is_height: bool,
    /// The event codec compares the Time name case-insensitively.
    pub is_time: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfInstrument {
    pub raw_type: Option<i32>,
    pub for_cyte2: Option<bool>,
    /// None means saturation interpretation cannot be established from source.
    pub is_a10: Option<bool>,
    pub diagnostic: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfLayout {
    pub graph_present: bool,
    pub float_sample_data: bool,
    pub only_unmixed_data: bool,
    pub parameters: Vec<NcfParameter>,
    pub stored_names: Vec<String>,
    pub stored_channels: Vec<NcfParameter>,
    /// Width, overlap, distance, including original negative sentinels.
    pub filtered_counts: [i32; 3],
    /// Checked, nonnegative sum; not an interleaving map into normal events.
    pub filtered_events: u64,
    pub show_filtered_events: bool,
    pub instrument: NcfInstrument,
    pub diagnostics: Vec<String>,
}

fn err(message: impl std::fmt::Display) -> String {
    format!("Unsupported NCF SampleGraph: {message}")
}

fn class<'a>(doc: &'a Document, value: &'a Value, expected: &str) -> Result<&'a Class, String> {
    let class = doc
        .resolve(value)?
        .as_class()
        .ok_or_else(|| err("expected typed class"))?;
    if class.metadata.name != expected {
        return Err(err(format!(
            "expected {expected}, found {}",
            class.metadata.name
        )));
    }
    let mut names = BTreeSet::new();
    if class.metadata.member_names.len() != class.values.len()
        || class
            .metadata
            .member_names
            .iter()
            .any(|name| !names.insert(name))
    {
        return Err(err("duplicate or mismatched class members"));
    }
    Ok(class)
}

fn field<'a>(doc: &'a Document, class: &'a Class, name: &str) -> Result<Option<&'a Value>, String> {
    class.member(name).map(|v| doc.resolve(v)).transpose()
}
fn required<'a>(doc: &'a Document, class: &'a Class, name: &str) -> Result<&'a Value, String> {
    field(doc, class, name)?.ok_or_else(|| err(format!("missing {name}")))
}
fn optional_bool(doc: &Document, class: &Class, name: &str) -> Result<Option<bool>, String> {
    field(doc, class, name)?
        .map(|v| v.as_bool().ok_or_else(|| err(format!("invalid {name}"))))
        .transpose()
}
fn integer(doc: &Document, value: &Value, enum_name: Option<&str>) -> Result<i32, String> {
    let value = doc.resolve(value)?;
    let value = if value.as_class().is_some() {
        let enum_name = enum_name.ok_or_else(|| err("unexpected boxed integer class"))?;
        required(doc, class(doc, value, enum_name)?, "value__")?
    } else {
        value
    };
    match value {
        Value::Primitive(Primitive::Int32(v)) => Ok(*v),
        _ => Err(err("expected Int32 or declared enum")),
    }
}
fn optional_integer(
    doc: &Document,
    class: &Class,
    name: &str,
    enum_name: Option<&str>,
) -> Result<Option<i32>, String> {
    field(doc, class, name)?
        .map(|v| integer(doc, v, enum_name))
        .transpose()
}
fn optional_double(doc: &Document, class: &Class, name: &str) -> Result<Option<f64>, String> {
    field(doc, class, name)?
        .map(|v| match v {
            Value::Primitive(Primitive::Double(n)) if n.is_finite() => Ok(*n),
            _ => Err(err(format!("invalid or non-finite Double {name}"))),
        })
        .transpose()
}
fn optional_string(doc: &Document, class: &Class, name: &str) -> Result<Option<String>, String> {
    field(doc, class, name)?
        .filter(|v| !matches!(v, Value::Null))
        .map(|v| {
            v.as_str()
                .map(str::to_owned)
                .ok_or_else(|| err(format!("invalid string {name}")))
        })
        .transpose()
}
fn array<'a>(doc: &'a Document, value: &'a Value) -> Result<&'a [Value], String> {
    let array = doc
        .resolve(value)?
        .as_array()
        .ok_or_else(|| err("expected array"))?;
    if array.dimensions.len() != 1
        || array.dimensions[0] != array.values.len()
        || array.lower_bounds.iter().any(|v| *v != 0)
    {
        return Err(err("unsupported array dimensions or lower bounds"));
    }
    Ok(&array.values)
}

/// Event saturation uses Parameter.Name2Type, whose special names and prefixes
/// take precedence over the familiar -H suffix.
pub fn is_height_name(name: &str) -> bool {
    if matches!(name, "MFI-H" | "MFI-A" | "Channels" | "Width")
        || name.starts_with("Ref-L")
        || name.starts_with("Weight")
        || name.starts_with("Pressure")
        || name.ends_with("-Area")
        || name.ends_with("_Area")
    {
        return false;
    }
    if name.ends_with("-Height") || name.ends_with("_Height") {
        return true;
    }
    !name.contains("EventWidth") && name.ends_with("-H")
}

fn unqualified(name: &str) -> &str {
    if name.starts_with("Comp-") && !name.starts_with("Comp-Unmix-") {
        &name[5..]
    } else {
        name
    }
}
fn named(name: &str) -> NcfParameter {
    NcfParameter {
        raw_name: name.into(),
        name: name.into(),
        display_name: None,
        range: None,
        low_range: None,
        post_gain: None,
        fl_channel_id: None,
        source_type: None,
        uncomp_type: None,
        available: None,
        skip: None,
        metadata_present: false,
        is_height: is_height_name(name),
        is_time: name.eq_ignore_ascii_case("time"),
    }
}
fn parameter(doc: &Document, value: &Value) -> Result<NcfParameter, String> {
    let c = class(doc, value, "NovoCyte.ExpClass.Parameter")?;
    let raw_name = required(doc, c, "_name")?
        .as_str()
        .ok_or_else(|| err("invalid Parameter name"))?;
    let name = unqualified(raw_name);
    let mut p = named(name);
    p.raw_name = raw_name.into();
    p.metadata_present = true;
    p.display_name = optional_string(doc, c, "_displayName")?;
    p.range = optional_double(doc, c, "_range")?;
    p.low_range = optional_double(doc, c, "_lowRange")?;
    p.post_gain = optional_double(doc, c, "_postGain")?;
    p.fl_channel_id = field(doc, c, "_flChannelID")?
        .map(|value| {
            // Current artifact metadata declares ExpClass.FLChannelID.
            // Retain SysClass only for our earlier independent fixtures;
            // this alias is not evidence of a vendor legacy namespace.
            let enum_name = match value.as_class().map(|c| c.metadata.name.as_str()) {
                Some("NovoCyte.SysClass.FLChannelID") => "NovoCyte.SysClass.FLChannelID",
                _ => "NovoCyte.ExpClass.FLChannelID",
            };
            integer(doc, value, Some(enum_name))
        })
        .transpose()?;
    p.source_type = optional_integer(
        doc,
        c,
        "_sourceType",
        Some("NovoCyte.ExpClass.Parameter+ParaSourceType"),
    )?;
    p.uncomp_type = optional_integer(
        doc,
        c,
        "_uncompType",
        Some("NovoCyte.ExpClass.Parameter+ParaUncompTypee"),
    )?;
    p.available = optional_bool(doc, c, "_available")?;
    p.skip = optional_bool(doc, c, "_skip")?;
    Ok(p)
}
fn check_names<'a>(names: impl Iterator<Item = &'a str>) -> Result<(), String> {
    let mut seen = BTreeSet::new();
    for name in names {
        if name.is_empty() || name.contains('\0') || !seen.insert(name) {
            return Err(err(
                "empty, NUL-containing, duplicate or colliding channel name",
            ));
        }
        if seen.len() > MAX_CHANNELS {
            return Err(err("too many channels"));
        }
    }
    if seen.is_empty() {
        return Err(err("empty stored channel layout"));
    }
    Ok(())
}
fn unknown_instrument(reason: &str) -> NcfInstrument {
    NcfInstrument {
        raw_type: None,
        for_cyte2: None,
        is_a10: None,
        diagnostic: Some(reason.into()),
    }
}
fn instrument(doc: &Document, graph: &Class) -> Result<NcfInstrument, String> {
    let Some(value) = field(doc, graph, "_cytometerInfo")?.filter(|v| !matches!(v, Value::Null))
    else {
        return Ok(unknown_instrument(
            "Source instrument absent; source application may substitute machine-global settings",
        ));
    };
    let c = class(doc, value, "NovoCyte.SysClass.CytometerInfo")?;
    let raw_type = optional_integer(
        doc,
        c,
        "_novoCyteType",
        Some("NovoCyte.SysClass.NovoCyteType"),
    )?;
    let for_cyte2 = optional_bool(doc, c, "_forCyte2")?;
    let is_a10 = match raw_type {
        Some(5) => Some(true),
        Some(1..=4 | 6) => Some(false),
        None | Some(0) if for_cyte2.is_some() => Some(false),
        _ => None,
    };
    Ok(NcfInstrument {
        raw_type,
        for_cyte2,
        is_a10,
        diagnostic: is_a10
            .is_none()
            .then(|| "Unknown instrument type; saturation interpretation unavailable".into()),
    })
}

/// Parse a present Graph blob. Empty, null-root, or malformed blobs are errors;
/// callers must not retry them as graph-free layouts.
pub fn project(bytes: &[u8]) -> Result<NcfLayout, String> {
    project_document(&nrbf::parse(bytes)?)
}

/// Optional sample-specific labels for display. Keep the verified archived
/// layout untouched, including in older projects with missing display names.
pub fn display_labels(graph: &[u8], layout: &NcfLayout) -> Vec<Option<String>> {
    let labels = nrbf::parse(graph)
        .and_then(|doc| sample_dyes(&doc))
        .unwrap_or_default();
    layout
        .stored_channels
        .iter()
        .map(|p| {
            let display = p
                .display_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != p.name);
            let dye = p
                .fl_channel_id
                .and_then(|id| labels.get(&id))
                .and_then(Option::as_deref);
            match (display, dye) {
                (Some(a), Some(b)) if !b.contains(a) && !a.contains(b) => {
                    Some(format!("{b} · {a}"))
                }
                (Some(a), Some(b)) if b.contains(a) => Some(b.to_owned()),
                (Some(a), _) => Some(a.to_owned()),
                (_, b) => b.map(str::to_owned),
            }
        })
        .collect()
}

fn sample_dyes(doc: &Document) -> Result<std::collections::BTreeMap<i32, Option<String>>, String> {
    let graph = class(doc, doc.root()?, "NovoCyte.ExpClass.SampleGraph")?;
    let config = class(
        doc,
        required(doc, graph, "_flChannelConfig")?,
        "NovoCyte.ExpClass.FLChannelConfig",
    )?;
    let rows = crate::ncf_acquisition_calibration::list(
        doc,
        required(doc, config, "_list")?,
        "NovoCyte.ExpClass.FLChannel",
        None,
    )?;
    let mut map = std::collections::BTreeMap::new();
    for row in rows {
        let c = class(doc, row, "NovoCyte.ExpClass.FLChannel")?;
        let id = integer(
            doc,
            required(doc, c, "_id")?,
            Some("NovoCyte.ExpClass.FLChannelID"),
        )?;
        if id <= 0 {
            continue;
        }
        let dye = optional_string(doc, c, "_dye")?;
        let name = optional_string(doc, c, "_name")?;
        let clean = |v: String| {
            (!v.trim().is_empty() && v.len() <= 512 && !v.contains(char::is_control))
                .then(|| v.trim().to_owned())
        };
        let (dye, name) = (dye.and_then(clean), name.and_then(clean));
        let label = if optional_bool(doc, c, "_useDyeAsName")? == Some(false) {
            name.or(dye)
        } else {
            dye.or(name)
        };
        // Never resolve ambiguous IDs by order or from the instrument default list.
        map.entry(id)
            .and_modify(|existing| *existing = None)
            .or_insert(label);
    }
    Ok(map)
}

fn project_document(doc: &Document) -> Result<NcfLayout, String> {
    let graph = class(doc, doc.root()?, "NovoCyte.ExpClass.SampleGraph")?;
    let p = class(
        doc,
        required(doc, graph, "_parameters")?,
        "NovoCyte.ExpClass.Parameters",
    )?;
    // Do not suffix-match alternate members: conflicting aliases could silently
    // choose a different count or order. These are inherited private fields.
    if p.member("_items").is_some() || p.member("_size").is_some() {
        return Err(err("unsupported or ambiguous unqualified List members"));
    }
    let items = array(doc, required(doc, p, "List`1+_items")?)?;
    let size = integer(doc, required(doc, p, "List`1+_size")?, None)?;
    if size < 0 || size as usize > items.len() || size as usize > MAX_CHANNELS {
        return Err(err("invalid active Parameters length"));
    }
    let parameters = items[..size as usize]
        .iter()
        .map(|v| parameter(doc, v))
        .collect::<Result<Vec<_>, _>>()?;
    // SetBytes returns without reading any payload when ChannelParameters is
    // empty, including only-unmixed mode. Do not invent a recoverable layout.
    check_names(parameters.iter().map(|p| p.name.as_str()))?;
    let only_unmixed_data = optional_bool(doc, graph, "_onlyUnmixedData")?.unwrap_or(false);
    let stored_names = if only_unmixed_data {
        array(doc, required(doc, graph, "_onlyUnmixedParamters")?)?
            .iter()
            .map(|v| {
                doc.resolve(v)?
                    .as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| err("invalid only-unmixed stored name"))
            })
            .collect::<Result<Vec<_>, _>>()?
    } else {
        parameters.iter().map(|p| p.name.clone()).collect()
    };
    check_names(stored_names.iter().map(String::as_str))?;
    let stored_channels = stored_names
        .iter()
        .map(|name| {
            parameters
                .iter()
                .find(|p| p.name == *name)
                .cloned()
                .unwrap_or_else(|| named(name))
        })
        .collect();
    let filtered_counts = ["_widthFiltered", "_overlapFiltered", "_distanceFiltered"]
        .map(|name| optional_integer(doc, graph, name, None).map(|v| v.unwrap_or(-1)));
    let [a, b, c] = filtered_counts;
    let filtered_counts = [a?, b?, c?];
    let filtered_events = filtered_counts
        .iter()
        .map(|v| u64::try_from(*v).unwrap_or(0))
        .sum();
    let mut diagnostics = vec![
        "Event layout only: saved compensation, gates, plots and analysis are not restored".into(),
    ];
    if field(doc, graph, "_floatSampleData")?.is_none() {
        diagnostics.push(
            "FloatSampleData absent: source OnDeserializing default selects signed Int32 words"
                .into(),
        );
    }
    if parameters.iter().any(|p| p.raw_name != p.name) {
        diagnostics.push(
            "Parameter callback normalization removed Comp- prefixes; original names retained"
                .into(),
        );
    }
    if only_unmixed_data {
        diagnostics.push(
            "OnlyUnmixedData stored stage retained; no further compensation or unmixing is applied"
                .into(),
        );
    }
    Ok(NcfLayout {
        graph_present: true,
        float_sample_data: optional_bool(doc, graph, "_floatSampleData")?.unwrap_or(false),
        only_unmixed_data,
        parameters,
        stored_names,
        stored_channels,
        filtered_counts,
        filtered_events,
        show_filtered_events: optional_bool(doc, graph, "_showFilteredEvents")?.unwrap_or(false),
        instrument: instrument(doc, graph)?,
        diagnostics,
    })
}

/// Use only for a database NULL/absent Graph, never after a projection failure.
/// Constructor names are preserved: the deserialization Comp- callback does not
/// execute in the graph-free ParameterNames constructor path.
pub fn graph_free(parameter_names: &str) -> Result<NcfLayout, String> {
    if parameter_names.len() > nrbf::MAX_STRING_BYTES {
        return Err(err("oversized ParameterNames"));
    }
    let parameters: Vec<_> = parameter_names
        .split('\t')
        .filter(|s| !s.is_empty())
        .map(named)
        .collect();
    check_names(parameters.iter().map(|p| p.name.as_str()))?;
    if parameters.iter().any(|p| p.name != unqualified(&p.name)) {
        return Err(err(
            "graph-free compensated names have ambiguous source storage layout",
        ));
    }
    Ok(NcfLayout {
        graph_present: false, float_sample_data: false, only_unmixed_data: false,
        stored_names: parameters.iter().map(|p| p.name.clone()).collect(), stored_channels: parameters.clone(), parameters,
        filtered_counts: [-1; 3], filtered_events: 0, show_filtered_events: false,
        instrument: unknown_instrument("Graph absent; source instrument unavailable"),
        diagnostics: vec!["Graph-free legacy Int32 layout; parameter constructor ranges and instrument settings are not reconstructed".into()],
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nrbf::{Array, BinaryType, ClassMetadata};
    use std::collections::BTreeMap;
    use std::sync::Arc;

    fn object(name: &str, members: Vec<(&str, Value)>) -> Value {
        Value::Class(Class {
            metadata: Arc::new(ClassMetadata {
                name: name.into(),
                library_id: Some(1),
                member_names: members.iter().map(|(n, _)| (*n).into()).collect(),
                member_types: vec![BinaryType::Object; members.len()],
            }),
            values: members.into_iter().map(|(_, v)| v).collect(),
        })
    }
    fn list(items: Vec<Value>, size: i32) -> Value {
        object(
            "NovoCyte.ExpClass.Parameters",
            vec![("List`1+_items", arr(items)), ("List`1+_size", int(size))],
        )
    }
    fn arr(values: Vec<Value>) -> Value {
        Value::Array(Array {
            dimensions: vec![values.len()],
            lower_bounds: vec![0],
            element_type: BinaryType::Object,
            values,
        })
    }
    fn int(v: i32) -> Value {
        Value::Primitive(Primitive::Int32(v))
    }
    fn boolean(v: bool) -> Value {
        Value::Primitive(Primitive::Boolean(v))
    }
    fn string(v: &str) -> Value {
        Value::String(v.into())
    }
    fn param(name: &str) -> Value {
        object("NovoCyte.ExpClass.Parameter", vec![("_name", string(name))])
    }
    fn graph(parameters: Value, mut extra: Vec<(&str, Value)>) -> Document {
        let mut fields = vec![("_parameters", parameters)];
        fields.append(&mut extra);
        Document {
            root_id: 1,
            objects: BTreeMap::from([(1, object("NovoCyte.ExpClass.SampleGraph", fields))]),
            libraries: BTreeMap::new(),
        }
    }
    fn ordinary(extra: Vec<(&str, Value)>) -> Document {
        graph(list(vec![param("BL1-H"), param("Time")], 2), extra)
    }

    #[test]
    fn sample_dye_labels_use_explicit_active_ids_only() {
        let row = |id: i32, dye: &str| {
            object(
                "NovoCyte.ExpClass.FLChannel",
                vec![
                    ("_id", int(id)),
                    ("_dye", string(dye)),
                    ("_useDyeAsName", boolean(true)),
                ],
            )
        };
        let items = object(
            "System.Collections.Generic.List`1[[NovoCyte.ExpClass.FLChannel, Test]]",
            vec![
                (
                    "_items",
                    arr(vec![
                        row(4, "A"),
                        row(7, "Dye marker"),
                        row(4, "B"),
                        row(-1, "Scatter"),
                        row(3, "ignored"),
                    ]),
                ),
                ("_size", int(4)),
            ],
        );
        let config = object("NovoCyte.ExpClass.FLChannelConfig", vec![("_list", items)]);
        let doc = ordinary(vec![("_flChannelConfig", config)]);
        let map = sample_dyes(&doc).unwrap();
        assert_eq!(map[&7].as_deref(), Some("Dye marker"));
        assert_eq!(map[&4], None);
        assert_eq!(map.len(), 2);
    }

    #[test]
    fn inherited_list_uses_active_size_and_resolves_references() {
        let mut doc = graph(
            list(
                vec![
                    Value::Reference(2),
                    param("Time"),
                    param("ignored-capacity"),
                    Value::Null,
                ],
                2,
            ),
            vec![],
        );
        doc.objects.insert(2, param("BL1-H"));
        let layout = project_document(&doc).unwrap();
        assert_eq!(layout.stored_names, ["BL1-H", "Time"]);
        assert!(!layout.float_sample_data);
        assert_eq!(layout.filtered_counts, [-1; 3]);
        assert_eq!(layout.instrument.is_a10, None);
        assert!(layout.stored_channels[0].is_height);
        assert!(layout.stored_channels[1].is_time);
    }

    #[test]
    fn normalization_preserves_raw_fields_and_special_unmix_names() {
        let p = object(
            "NovoCyte.ExpClass.Parameter",
            vec![
                ("_name", string("Comp-BL1-H")),
                ("_displayName", string("FITC")),
                ("_range", Value::Primitive(Primitive::Double(1e7))),
                ("_lowRange", Value::Primitive(Primitive::Double(-1.))),
                ("_postGain", Value::Primitive(Primitive::Double(1.5))),
                (
                    "_flChannelID",
                    object("NovoCyte.SysClass.FLChannelID", vec![("value__", int(2))]),
                ),
                (
                    "_sourceType",
                    object(
                        "NovoCyte.ExpClass.Parameter+ParaSourceType",
                        vec![("value__", int(1))],
                    ),
                ),
                ("_uncompType", int(0)),
                ("_available", boolean(false)),
                ("_skip", boolean(true)),
            ],
        );
        let doc = graph(list(vec![p, param("Comp-Unmix-PE-H")], 2), vec![]);
        let layout = project_document(&doc).unwrap();
        let p = &layout.parameters[0];
        assert_eq!(p.raw_name, "Comp-BL1-H");
        assert_eq!(p.name, "BL1-H");
        assert_eq!(p.display_name.as_deref(), Some("FITC"));
        assert_eq!(
            (p.range, p.low_range, p.post_gain),
            (Some(1e7), Some(-1.), Some(1.5))
        );
        assert_eq!(
            (p.fl_channel_id, p.source_type, p.uncomp_type),
            (Some(2), Some(1), Some(0))
        );
        assert_eq!((p.available, p.skip), (Some(false), Some(true)));
        assert_eq!(layout.stored_names[1], "Comp-Unmix-PE-H");
        assert_eq!(
            serde_json::from_str::<NcfLayout>(&serde_json::to_string(&layout).unwrap()).unwrap(),
            layout
        );
    }

    #[test]
    fn channel_id_accepts_current_enum_compatibility_alias_and_int32() {
        for value in [
            object("NovoCyte.ExpClass.FLChannelID", vec![("value__", int(2))]),
            object("NovoCyte.SysClass.FLChannelID", vec![("value__", int(2))]),
            int(2),
        ] {
            let p = object(
                "NovoCyte.ExpClass.Parameter",
                vec![
                    ("_name", string("BL2-H")),
                    ("_flChannelID", Value::Reference(2)),
                ],
            );
            let mut doc = graph(list(vec![p], 1), vec![]);
            doc.objects.insert(2, value);
            let layout = project_document(&doc).unwrap();
            assert_eq!(layout.parameters[0].fl_channel_id, Some(2));
            assert_eq!(layout.stored_channels[0].fl_channel_id, Some(2));
        }
    }

    #[test]
    fn channel_id_rejects_unrelated_enum_and_non_int32_payloads() {
        for value in [
            object("Other.FLChannelID", vec![("value__", int(2))]),
            object(
                "NovoCyte.ExpClass.FLChannelIDExtra",
                vec![("value__", int(2))],
            ),
            object(
                "NovoCyte.ExpClass.FLChannelID",
                vec![("value__", boolean(true))],
            ),
            object(
                "NovoCyte.ExpClass.FLChannelID",
                vec![("value__", int(2)), ("value__", int(3))],
            ),
            Value::Primitive(Primitive::Double(2.)),
        ] {
            let p = object(
                "NovoCyte.ExpClass.Parameter",
                vec![("_name", string("BL2-H")), ("_flChannelID", value)],
            );
            assert!(project_document(&graph(list(vec![p], 1), vec![])).is_err());
        }
    }

    #[test]
    fn rejects_collisions_after_callback_normalization() {
        for names in [["BL1-H", "Comp-BL1-H"], ["Time", "Time"], ["Comp-", "Time"]] {
            assert!(project_document(&graph(
                list(names.into_iter().map(param).collect(), 2),
                vec![]
            ))
            .is_err());
        }
    }

    #[test]
    fn only_unmixed_order_is_independent_and_does_not_normalize_names() {
        let layout = project_document(&ordinary(vec![
            ("_onlyUnmixedData", boolean(true)),
            (
                "_onlyUnmixedParamters",
                arr(vec![
                    string("Comp-Unmix-PE-H"),
                    string("Time"),
                    string("Comp-BL2-H"),
                ]),
            ),
        ]))
        .unwrap();
        assert_eq!(
            layout.stored_names,
            ["Comp-Unmix-PE-H", "Time", "Comp-BL2-H"]
        );
        assert!(!layout.stored_channels[0].metadata_present);
        assert!(layout.stored_channels[1].metadata_present);
        assert_eq!(layout.stored_channels[2].name, "Comp-BL2-H");
    }

    #[test]
    fn only_unmixed_missing_null_duplicate_or_empty_list_is_rejected() {
        for names in [
            Value::Null,
            arr(vec![]),
            arr(vec![string("Time"), string("Time")]),
            arr(vec![Value::Null]),
        ] {
            assert!(project_document(&ordinary(vec![
                ("_onlyUnmixedData", boolean(true)),
                ("_onlyUnmixedParamters", names)
            ]))
            .is_err());
        }
        assert!(project_document(&ordinary(vec![("_onlyUnmixedData", boolean(true))])).is_err());
        assert!(project_document(&graph(
            list(vec![], 0),
            vec![
                ("_onlyUnmixedData", boolean(true)),
                ("_onlyUnmixedParamters", arr(vec![string("X")]))
            ]
        ))
        .is_err());
    }

    #[test]
    fn nonactive_only_unmixed_metadata_cannot_change_detector_order() {
        let layout =
            project_document(&ordinary(vec![("_onlyUnmixedParamters", Value::Null)])).unwrap();
        assert_eq!(layout.stored_names, ["BL1-H", "Time"]);
    }

    #[test]
    fn filtered_counters_keep_sentinels_and_avoid_i32_sum_overflow() {
        let layout = project_document(&ordinary(vec![
            ("_widthFiltered", int(-4)),
            ("_overlapFiltered", int(i32::MAX)),
            ("_distanceFiltered", int(i32::MAX)),
            ("_showFilteredEvents", boolean(true)),
        ]))
        .unwrap();
        assert_eq!(layout.filtered_counts, [-4, i32::MAX, i32::MAX]);
        assert_eq!(layout.filtered_events, 2 * i32::MAX as u64);
        assert!(layout.show_filtered_events);
    }

    #[test]
    fn instrument_type_is_explicit_and_unknown_stays_unknown() {
        for (raw_type, expected) in [
            (5, Some(true)),
            (1, Some(false)),
            (6, Some(false)),
            (999, None),
            (0, None),
        ] {
            let instrument = object(
                "NovoCyte.SysClass.CytometerInfo",
                vec![(
                    "_novoCyteType",
                    object(
                        "NovoCyte.SysClass.NovoCyteType",
                        vec![("value__", int(raw_type))],
                    ),
                )],
            );
            let layout = project_document(&ordinary(vec![("_cytometerInfo", instrument)])).unwrap();
            assert_eq!(layout.instrument.is_a10, expected);
        }
        let layout = project_document(&ordinary(vec![(
            "_cytometerInfo",
            object(
                "NovoCyte.SysClass.CytometerInfo",
                vec![("_forCyte2", boolean(true))],
            ),
        )]))
        .unwrap();
        assert_eq!(layout.instrument.is_a10, Some(false));
    }

    #[test]
    fn null_instrument_is_unknown_but_wrong_type_is_rejected() {
        assert_eq!(
            project_document(&ordinary(vec![("_cytometerInfo", Value::Null)]))
                .unwrap()
                .instrument
                .is_a10,
            None
        );
        assert!(project_document(&ordinary(vec![(
            "_cytometerInfo",
            object("Unexpected", vec![])
        )]))
        .is_err());
    }

    #[test]
    fn graph_free_uses_tabs_removes_empty_entries_and_does_not_trim() {
        let layout = graph_free("\tFSC-H\t\tTime\t BL1-A\t").unwrap();
        assert_eq!(layout.stored_names, ["FSC-H", "Time", " BL1-A"]);
        assert!(!layout.graph_present);
        assert!(!layout.float_sample_data);
        assert!(layout.parameters.iter().all(|p| !p.metadata_present));
        for bad in ["", "\t", "Time\tTime", "Comp-BL1-H", "A\0B"] {
            assert!(graph_free(bad).is_err());
        }
    }

    #[test]
    fn height_special_names_match_source_precedence() {
        for name in ["BL1-H", "FSC_Height", "FL-Height", "EventWidth-Height"] {
            assert!(is_height_name(name), "{name}");
        }
        for name in [
            "MFI-H",
            "Weight-H",
            "Pressure-H",
            "Ref-L1-H",
            "EventWidth-H",
            "BL1-A",
            "BL1-h",
        ] {
            assert!(!is_height_name(name), "{name}");
        }
    }

    #[test]
    fn malformed_present_graph_never_becomes_graph_free() {
        assert!(project(&[]).is_err());
        assert!(project(b"not nrbf").is_err());
        let doc = Document {
            root_id: 1,
            objects: BTreeMap::from([(1, Value::Null)]),
            libraries: BTreeMap::new(),
        };
        assert!(project_document(&doc).is_err());
    }

    #[test]
    fn bad_sizes_dimensions_and_unknown_list_aliases_rejected() {
        for size in [-1, 3] {
            assert!(project_document(&graph(list(vec![param("X")], size), vec![])).is_err());
        }
        assert!(project_document(&graph(
            object(
                "NovoCyte.ExpClass.Parameters",
                vec![("_items", arr(vec![param("X")])), ("_size", int(1))]
            ),
            vec![]
        ))
        .is_err());
        let bad_array = Value::Array(Array {
            dimensions: vec![1],
            lower_bounds: vec![1],
            element_type: BinaryType::Object,
            values: vec![param("X")],
        });
        assert!(project_document(&graph(
            object(
                "NovoCyte.ExpClass.Parameters",
                vec![("List`1+_items", bad_array), ("List`1+_size", int(1))]
            ),
            vec![]
        ))
        .is_err());
    }

    #[test]
    fn wrong_primitive_and_enum_classes_cannot_coerce_into_layout() {
        assert!(project_document(&ordinary(vec![("_floatSampleData", int(1))])).is_err());
        let p = object(
            "NovoCyte.ExpClass.Parameter",
            vec![
                ("_name", string("X")),
                ("_range", Value::Primitive(Primitive::Double(f64::NAN))),
            ],
        );
        assert!(project_document(&graph(list(vec![p], 1), vec![])).is_err());
        let p = object(
            "NovoCyte.ExpClass.Parameter",
            vec![
                ("_name", string("X")),
                (
                    "_sourceType",
                    object("OtherEnum", vec![("value__", int(1))]),
                ),
            ],
        );
        assert!(project_document(&graph(list(vec![p], 1), vec![])).is_err());
    }

    #[test]
    fn duplicate_members_rejected_even_when_values_agree() {
        assert!(project_document(&ordinary(vec![
            ("_floatSampleData", boolean(false)),
            ("_floatSampleData", boolean(false))
        ]))
        .is_err());
    }
}
