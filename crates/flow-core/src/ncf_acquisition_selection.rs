//! Source-backed acquisition channel selection, separate from gain resolution.
//! Saved values remain inert; effective callback defaults/name migration are
//! reported here without overwriting the raw graph. References and gain maps
//! deliberately have different visibility and third-party prefix predicates.
use crate::{
    ncf_acquisition_calibration::{self, NcfAcquisitionCalibration, NcfAcquisitionChannel},
    ncf_saved_state::SavedField,
    nrbf::{BinaryType, Class, Document, Primitive, Value},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfSelectedAcquisitionChannel {
    pub config_row_index: usize,
    pub id: i32,
    pub name: String,
    /// Saved Single. In particular Missing is not replaced by a constructor.
    pub pmt_gain: SavedField<f32>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfAcquisitionSelection {
    pub gain_channels: SavedField<Vec<NcfSelectedAcquisitionChannel>>,
    pub height_parameters: SavedField<Vec<String>>,
    pub area_parameters: SavedField<Vec<String>>,
    pub height_channels: SavedField<Vec<String>>,
    pub area_channels: SavedField<Vec<String>>,
    pub defaulted_fields: Vec<String>,
    pub restored_fields: Vec<String>,
}
#[derive(Debug)]
struct Parameter {
    name: String,
    id: i32,
    source: i32,
    uncomp: i32,
    available: bool,
    skip: bool,
}
fn error(message: impl std::fmt::Display) -> String {
    format!("Unsupported NCF acquisition selection: {message}")
}
fn checked(c: &Class) -> Result<&Class, String> {
    let mut seen = BTreeSet::new();
    if c.values.len() != c.metadata.member_names.len()
        || c.values.len() != c.metadata.member_types.len()
        || c.metadata.member_names.iter().any(|n| !seen.insert(n))
    {
        return Err(error("duplicate or mismatched class members"));
    }
    Ok(c)
}
fn class<'a>(doc: &'a Document, v: &'a Value, name: &str) -> Result<&'a Class, String> {
    let c = doc
        .resolve(v)?
        .as_class()
        .ok_or_else(|| error("expected class"))?;
    checked(c)?;
    if c.metadata.name != name {
        return Err(error(format!("expected {name}")));
    }
    Ok(c)
}
fn required<'a>(doc: &'a Document, c: &'a Class, name: &str) -> Result<&'a Value, String> {
    doc.resolve(
        c.member(name)
            .ok_or_else(|| error(format!("missing {name}")))?,
    )
}
fn integer(doc: &Document, v: &Value, name: Option<&str>) -> Result<i32, String> {
    let v = doc.resolve(v)?;
    let v = if v.as_class().is_some() {
        let c = class(doc, v, name.ok_or_else(|| error("unexpected enum"))?)?;
        if c.metadata.member_names != ["value__"] {
            return Err(error("invalid enum fields"));
        }
        required(doc, c, "value__")?
    } else {
        v
    };
    match v {
        Value::Primitive(Primitive::Int32(n)) => Ok(*n),
        _ => Err(error("expected Int32")),
    }
}
fn default_integer(
    doc: &Document,
    c: &Class,
    field: &str,
    enum_name: &str,
    default: i32,
    row: usize,
    defaults: &mut Vec<String>,
) -> Result<i32, String> {
    match c.member(field) {
        Some(v) => integer(doc, v, Some(enum_name)),
        None => {
            defaults.push(format!("parameters[{row}].{field}"));
            Ok(default)
        }
    }
}
fn default_bool(
    doc: &Document,
    c: &Class,
    field: &str,
    default: bool,
    row: usize,
    defaults: &mut Vec<String>,
) -> Result<bool, String> {
    match c.member(field) {
        Some(v) => match doc.resolve(v)? {
            Value::Primitive(Primitive::Boolean(v)) => Ok(*v),
            _ => Err(error(format!("invalid {field}"))),
        },
        None => {
            defaults.push(format!("parameters[{row}].{field}"));
            Ok(default)
        }
    }
}
/// Exact enum ToString names, with the numeric fallback for unnamed values.
pub fn channel_name(id: i32) -> String {
    const EARLY: [&str; 37] = [
        "VSSC", "FSC", "SSC", "NonFL", "BL1", "BL2", "BL3", "BL4", "BL5", "RL1", "RL2", "VL1",
        "VL2", "VL3", "VL4", "VL5", "VL6", "YL1", "YL2", "YL3", "YL4", "YL5", "BL6", "RL3", "VL7",
        "BL7", "VL8", "RL4", "YL6", "UV1", "UV2", "UV3", "UV4", "UV5", "UV6", "UV7", "UV8",
    ];
    match id {
        -3..=33 => EARLY[(id + 3) as usize].into(),
        108..=114 => format!("BL{}", id - 100),
        205..=208 => format!("RL{}", id - 200),
        309..=318 => format!("VL{}", id - 300),
        407..=411 => format!("YL{}", id - 400),
        509..=519 => format!("UV{}", id - 500),
        _ => id.to_string(),
    }
}
fn inferred_id(name: &str) -> i32 {
    if let Some(rest) = name.strip_prefix("FL") {
        let n = rest.trim().parse::<i32>().unwrap_or(0);
        return if n > 13 { 0 } else { n };
    }
    (-3..=33)
        .chain(108..=114)
        .chain(205..=208)
        .chain(309..=318)
        .chain(407..=411)
        .chain(509..=519)
        .find(|&n| channel_name(n) == name)
        .unwrap_or(0)
}
fn trim_two_utf16(name: &str) -> Result<&str, String> {
    let mut units = 0;
    for (offset, c) in name.char_indices().rev() {
        units += c.len_utf16();
        if units == 2 {
            return Ok(&name[..offset]);
        }
        if units > 2 {
            return Err(error(
                "legacy channel ID recovery splits a UTF-16 surrogate pair",
            ));
        }
    }
    Ok("")
}
fn parameters(
    doc: &Document,
    graph: &Class,
    defaults: &mut Vec<String>,
    restored: &mut Vec<String>,
) -> Result<Vec<Parameter>, String> {
    let c = class(
        doc,
        required(doc, graph, "_parameters")?,
        "NovoCyte.ExpClass.Parameters",
    )?;
    if c.member("_items").is_some() || c.member("_size").is_some() {
        return Err(error("ambiguous Parameters inherited list fields"));
    }
    let size = integer(doc, required(doc, c, "List`1+_size")?, None)?;
    let a = required(doc, c, "List`1+_items")?
        .as_array()
        .ok_or_else(|| error("expected Parameters array"))?;
    if size < 0
        || size as usize > a.values.len()
        || a.values.len() > 10_000
        || a.dimensions != [a.values.len()]
        || (!a.lower_bounds.is_empty() && a.lower_bounds != [0])
        || !match &a.element_type {
            BinaryType::Object => true,
            BinaryType::Class { name, .. } => name == "NovoCyte.ExpClass.Parameter",
            _ => false,
        }
    {
        return Err(error("invalid Parameters array shape, type or size"));
    }
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for (index, v) in a.values[..size as usize].iter().enumerate() {
        let p = class(doc, v, "NovoCyte.ExpClass.Parameter")?;
        let raw_name = required(doc, p, "_name")?
            .as_str()
            .ok_or_else(|| error("invalid Parameter name"))?;
        let name = if raw_name.starts_with("Comp-") && !raw_name.starts_with("Comp-Unmix-") {
            restored.push(format!("parameters[{index}]._name:remove_comp_prefix"));
            &raw_name[5..]
        } else {
            raw_name
        };
        if !seen.insert(name.to_owned()) {
            return Err(error(
                "duplicate effective parameter name; callback ordering not established",
            ));
        }
        let mut id = default_integer(
            doc,
            p,
            "_flChannelID",
            "NovoCyte.ExpClass.FLChannelID",
            0,
            index,
            defaults,
        )?;
        if id == 0 {
            id = inferred_id(trim_two_utf16(name)?);
            restored.push(format!(
                "parameters[{index}]._flChannelID:recover_from_name"
            ));
        }
        let source = default_integer(
            doc,
            p,
            "_sourceType",
            "NovoCyte.ExpClass.Parameter+ParaSourceType",
            0,
            index,
            defaults,
        )?;
        let uncomp = default_integer(
            doc,
            p,
            "_uncompType",
            "NovoCyte.ExpClass.Parameter+ParaUncompTypee",
            0,
            index,
            defaults,
        )?;
        if !matches!(uncomp, 0 | 1) {
            return Err(error("unknown parameter uncompensated type"));
        }
        out.push(Parameter {
            name: name.into(),
            id,
            source,
            uncomp,
            available: default_bool(doc, p, "_available", true, index, defaults)?,
            skip: default_bool(doc, p, "_skip", false, index, defaults)?,
        });
    }
    Ok(out)
}
fn fluorescence(p: &Parameter) -> bool {
    let first = p.name.split(' ').next().unwrap_or("");
    !(-3..=0).contains(&p.id)
        && !matches!(first, "FS" | "SS")
        && ![
            "FSC",
            "SSC",
            "BSSC",
            "VSSC",
            "LightLoss (Imaging)",
            "LightLoss (Violet)",
        ]
        .iter()
        .any(|s| p.name.starts_with(s))
        && !p
            .name
            .get(..4)
            .is_some_and(|s| s.eq_ignore_ascii_case("TIME"))
}
/// Pulse classification has special names/prefixes before suffix rules.
fn area(name: &str) -> bool {
    if matches!(name, "MFI-H" | "MFI-A" | "Channels" | "Width")
        || ["Ref-L", "Weight", "Pressure"]
            .iter()
            .any(|s| name.starts_with(s))
    {
        return false;
    }
    if name.ends_with("-Area") || name.ends_with("_Area") {
        return true;
    }
    if name.ends_with("-Height") || name.ends_with("_Height") || name.contains("EventWidth") {
        return false;
    }
    name.ends_with("-A")
}
fn pulse(p: &Parameter, flag_area: bool) -> bool {
    if flag_area {
        area(&p.name)
    } else {
        crate::ncf_layout::is_height_name(&p.name)
    }
}
fn relevant(p: &Parameter) -> bool {
    fluorescence(p) && !p.skip && p.source == 0
}
fn prefix(name: &str) -> bool {
    ["UV", "U", "V", "B", "YG", "Y", "R"]
        .iter()
        .any(|s| name.starts_with(s))
}
fn known<'a, T>(field: &'a SavedField<T>, name: &str) -> Result<&'a T, String> {
    match field {
        SavedField::Decoded { value } => Ok(value),
        SavedField::Missing => Err(error(format!("missing {name}"))),
        SavedField::Null => Err(error(format!("null {name}"))),
        SavedField::Invalid { error: e } => Err(error(format!("invalid {name}: {e}"))),
    }
}
fn config_id(c: &NcfAcquisitionChannel, defaults: &mut Vec<String>) -> Result<i32, String> {
    if matches!(c.id, SavedField::Missing) {
        defaults.push(format!("channels[{}]._id", c.row_index));
        Ok(0)
    } else {
        known(&c.id, "FLChannel ID").copied()
    }
}
fn selected(
    p: &Parameter,
    rows: &[NcfAcquisitionChannel],
    defaults: &mut Vec<String>,
    restored: &mut Vec<String>,
) -> Result<NcfSelectedAcquisitionChannel, String> {
    for c in rows {
        if config_id(c, defaults)? != p.id {
            continue;
        }
        let name = match &c.name {
            SavedField::Decoded { value } if !value.is_empty() => value.clone(),
            SavedField::Missing | SavedField::Null | SavedField::Decoded { .. } => {
                restored.push(format!("channels[{}]._name:enum_fallback", c.row_index));
                channel_name(p.id)
            }
            SavedField::Invalid { error: e } => {
                return Err(error(format!("invalid selected channel name: {e}")))
            }
        };
        return Ok(NcfSelectedAcquisitionChannel {
            config_row_index: c.row_index,
            id: p.id,
            name,
            pmt_gain: c.pmt_gain.clone(),
        });
    }
    Err(error(format!(
        "parameter {} has no matching saved FL channel {}",
        p.name, p.id
    )))
}
fn saved<T>(result: Result<T, String>) -> SavedField<T> {
    match result {
        Ok(value) => SavedField::Decoded { value },
        Err(error) => SavedField::Invalid { error },
    }
}
/// Select against the same graph's saved acquisition projection. Values are
/// source inputs; no source default is written back and no model is executed.
pub fn inspect(
    doc: &Document,
    graph: &Class,
    acquisition: &NcfAcquisitionCalibration,
) -> Result<NcfAcquisitionSelection, String> {
    checked(graph)?;
    if graph.metadata.name != "NovoCyte.ExpClass.SampleGraph" {
        return Err(error("expected SampleGraph"));
    }
    let mut defaults = Vec::new();
    let mut restored = Vec::new();
    let parsed = parameters(doc, graph, &mut defaults, &mut restored);
    let cfg = known(&acquisition.channels, "FLChannelConfig");
    let third = cfg
        .as_ref()
        .map_err(Clone::clone)
        .and_then(|c| match &c.third_party {
            SavedField::Missing => {
                defaults.push("channels.Null".into());
                Ok(false)
            }
            v => known(v, "FLChannelConfig.Null").copied(),
        });
    let rows = cfg
        .as_ref()
        .map_err(Clone::clone)
        .and_then(|c| known(&c.rows, "FLChannelConfig rows"));
    let reference_parameters = |flag_area| -> Result<Vec<String>, String> {
        let third = *third.as_ref().map_err(Clone::clone)?;
        Ok(parsed
            .as_ref()
            .map_err(Clone::clone)?
            .iter()
            .filter(|p| relevant(p) && pulse(p, flag_area) && (!third || prefix(&p.name)))
            .map(|p| p.name.clone())
            .collect())
    };
    let height_parameters = saved(reference_parameters(false));
    let area_parameters = saved(reference_parameters(true));
    let mut reference_channels = |flag_area| -> Result<Vec<String>, String> {
        let third = *third.as_ref().map_err(Clone::clone)?;
        let rows = *rows.as_ref().map_err(Clone::clone)?;
        let mut out = Vec::new();
        for p in parsed
            .as_ref()
            .map_err(Clone::clone)?
            .iter()
            .filter(|p| relevant(p) && pulse(p, flag_area))
        {
            let c = selected(p, rows, &mut defaults, &mut restored)?;
            if !third || prefix(&c.name) {
                out.push(c.name);
            }
        }
        Ok(out)
    };
    let height_channels = saved(reference_channels(false));
    let area_channels = saved(reference_channels(true));
    let gain_channels = saved(
        (|| -> Result<Vec<NcfSelectedAcquisitionChannel>, String> {
            let third = *third.as_ref().map_err(Clone::clone)?;
            let rows = *rows.as_ref().map_err(Clone::clone)?;
            let mut selected_rows = BTreeSet::new();
            let mut names = BTreeSet::new();
            let mut out = Vec::new();
            for p in parsed.as_ref().map_err(Clone::clone)?.iter().filter(|p| {
                p.available && p.uncomp == 0 && relevant(p) && (pulse(p, false) || pulse(p, true))
            }) {
                let c = selected(p, rows, &mut defaults, &mut restored)?;
                if !selected_rows.insert(c.config_row_index) || third && !prefix(&c.name) {
                    continue;
                }
                if !names.insert(c.name.clone()) {
                    return Err(error(
                        "distinct selected channels have duplicate gain-map names",
                    ));
                }
                out.push(c);
            }
            Ok(out)
        })(),
    );
    defaults.sort();
    defaults.dedup();
    restored.sort();
    restored.dedup();
    Ok(NcfAcquisitionSelection {
        gain_channels,
        height_parameters,
        area_parameters,
        height_channels,
        area_channels,
        defaulted_fields: defaults,
        restored_fields: restored,
    })
}
/// Parse once for standalone callers; Project can reuse an already parsed graph.
pub fn inspect_graph(bytes: &[u8]) -> Result<NcfAcquisitionSelection, String> {
    let doc = crate::nrbf::parse(bytes)?;
    let root = doc
        .resolve(doc.root()?)?
        .as_class()
        .ok_or_else(|| error("expected SampleGraph"))?;
    let acquisition = ncf_acquisition_calibration::inspect(&doc, root)?;
    inspect(&doc, root, &acquisition)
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
                member_names: fields.iter().map(|(n, _)| (*n).into()).collect(),
                member_types: vec![BinaryType::Object; fields.len()],
            }),
            values: fields.into_iter().map(|(_, v)| v).collect(),
        })
    }
    fn int(v: i32) -> Value {
        Value::Primitive(Primitive::Int32(v))
    }
    fn bool_value(v: bool) -> Value {
        Value::Primitive(Primitive::Boolean(v))
    }
    fn array(values: Vec<Value>) -> Value {
        Value::Array(Array {
            dimensions: vec![values.len()],
            lower_bounds: vec![0],
            element_type: BinaryType::Object,
            values,
        })
    }
    fn parameter(
        name: &str,
        id: i32,
        available: bool,
        uncomp: i32,
        source: i32,
        skip: bool,
    ) -> Value {
        object(
            "NovoCyte.ExpClass.Parameter",
            vec![
                ("_name", Value::String(name.into())),
                ("_flChannelID", int(id)),
                ("_sourceType", int(source)),
                ("_uncompType", int(uncomp)),
                ("_available", bool_value(available)),
                ("_skip", bool_value(skip)),
            ],
        )
    }
    fn channel(id: i32, name: Value, pmt: Value) -> Value {
        object(
            "NovoCyte.ExpClass.FLChannel",
            vec![("_id", int(id)), ("_name", name), ("_pmtGain", pmt)],
        )
    }
    fn ch(id: i32) -> Value {
        channel(id, Value::Null, Value::Primitive(Primitive::Single(100.)))
    }
    fn graph(params: Vec<Value>, channels: Vec<Value>, third: bool) -> Value {
        let params = object(
            "NovoCyte.ExpClass.Parameters",
            vec![
                ("List`1+_size", int(params.len() as i32)),
                ("List`1+_items", array(params)),
            ],
        );
        let channels = object(
            "System.Collections.Generic.List`1[[NovoCyte.ExpClass.FLChannel, NovoExpress]]",
            vec![
                ("_size", int(channels.len() as i32)),
                ("_items", array(channels)),
            ],
        );
        object(
            "NovoCyte.ExpClass.SampleGraph",
            vec![
                ("_parameters", params),
                (
                    "_flChannelConfig",
                    object(
                        "NovoCyte.ExpClass.FLChannelConfig",
                        vec![("Null", bool_value(third)), ("_list", channels)],
                    ),
                ),
            ],
        )
    }
    fn run(root: Value) -> NcfAcquisitionSelection {
        let doc = Document {
            root_id: 1,
            objects: BTreeMap::new(),
            libraries: BTreeMap::new(),
        };
        let root = root.as_class().unwrap();
        let acquisition = ncf_acquisition_calibration::inspect(&doc, root).unwrap();
        inspect(&doc, root, &acquisition).unwrap()
    }
    fn decoded<T>(v: SavedField<T>) -> T {
        match v {
            SavedField::Decoded { value } => value,
            SavedField::Invalid { error } => panic!("{error}"),
            _ => panic!("not decoded"),
        }
    }
    #[test]
    fn gain_visibility_and_reference_selection_are_deliberately_different() {
        let out = run(graph(
            vec![
                parameter("BL1-H", 1, true, 0, 0, false),
                parameter("BL2-H", 2, false, 0, 0, false),
                parameter("BL3-H", 3, true, 1, 0, false),
                parameter("BL4-H", 4, true, 0, 0, true),
                parameter("BL5-H", 5, true, 0, 1, false),
                parameter("BL1-A", 1, true, 0, 0, false),
            ],
            vec![ch(1), ch(2), ch(3), ch(4), ch(5)],
            false,
        ));
        assert_eq!(
            decoded(out.gain_channels)
                .iter()
                .map(|c| c.name.as_str())
                .collect::<Vec<_>>(),
            ["BL1"]
        );
        assert_eq!(decoded(out.height_parameters), ["BL1-H", "BL2-H", "BL3-H"]);
        assert_eq!(decoded(out.height_channels), ["BL1", "BL2", "BL3"]);
        assert_eq!(decoded(out.area_parameters), ["BL1-A"]);
    }
    #[test]
    fn third_party_filters_channel_names_and_parameter_names_independently() {
        let out = run(graph(
            vec![
                parameter("Bcustom-H", 1, true, 0, 0, false),
                parameter("Other-A", 2, true, 0, 0, false),
            ],
            vec![
                channel(
                    1,
                    Value::String("Other".into()),
                    Value::Primitive(Primitive::Single(20.)),
                ),
                channel(
                    2,
                    Value::String("Bcustom".into()),
                    Value::Primitive(Primitive::Single(30.)),
                ),
            ],
            true,
        ));
        let gains = decoded(out.gain_channels);
        assert_eq!(gains.len(), 1);
        assert_eq!(gains[0].id, 2);
        assert_eq!(decoded(out.height_parameters), ["Bcustom-H"]);
        assert!(decoded(out.height_channels).is_empty());
        assert!(decoded(out.area_parameters).is_empty());
        assert_eq!(decoded(out.area_channels), ["Bcustom"]);
    }
    #[test]
    fn first_duplicate_channel_id_is_used_and_gain_rows_are_distinct() {
        let out = run(graph(
            vec![
                parameter("Alias-H", 1, true, 0, 0, false),
                parameter("Another-H", 1, true, 0, 0, false),
                parameter("Alias-A", 1, true, 0, 0, false),
            ],
            vec![
                channel(
                    1,
                    Value::String("first".into()),
                    Value::Primitive(Primitive::Single(-1.)),
                ),
                channel(
                    1,
                    Value::String("second".into()),
                    Value::Primitive(Primitive::Single(999.)),
                ),
            ],
            false,
        ));
        let gains = decoded(out.gain_channels);
        assert_eq!(gains.len(), 1);
        assert_eq!(gains[0].config_row_index, 0);
        assert_eq!(gains[0].name, "first");
        assert_eq!(gains[0].pmt_gain, SavedField::Decoded { value: -1. });
        assert_eq!(decoded(out.height_channels), ["first", "first"]);
    }
    #[test]
    fn callback_defaults_and_name_recovery_are_separate_from_saved_pmt_value() {
        let param = object(
            "NovoCyte.ExpClass.Parameter",
            vec![("_name", Value::String("Comp-BL1-H".into()))],
        );
        let channel = object("NovoCyte.ExpClass.FLChannel", vec![("_id", int(1))]);
        let out = run(graph(vec![param], vec![channel], false));
        assert_eq!(decoded(out.height_parameters), ["BL1-H"]);
        let gains = decoded(out.gain_channels);
        assert_eq!(gains[0].name, "BL1");
        assert_eq!(gains[0].pmt_gain, SavedField::Missing);
        assert!(out
            .defaulted_fields
            .contains(&"parameters[0]._available".into()));
        assert!(out
            .restored_fields
            .contains(&"parameters[0]._flChannelID:recover_from_name".into()));
        assert!(out
            .restored_fields
            .contains(&"parameters[0]._name:remove_comp_prefix".into()));
    }
    #[test]
    fn special_names_scatter_and_pulse_precedence_match_source_predicates() {
        let names = [
            "MFI-H",
            "Ref-L1-H",
            "Weight-H",
            "Pressure-A",
            "FS Foo-H",
            "SS Foo-A",
            "FSCfoo-H",
            "SSCfoo-H",
            "BSSC-H",
            "VSSC-H",
            "time-H",
            "LightLoss (Imaging)-H",
            "LightLoss (Violet)-H",
            "XEventWidth-H",
            "XEventWidth_Height",
            "Y-Area",
            "Z_Height",
            "lower-h",
            "Comp-Unmix-BL1-H",
        ];
        let params = names
            .iter()
            .map(|name| parameter(name, 1, true, 0, 0, false))
            .collect();
        let out = run(graph(params, vec![ch(1)], false));
        assert_eq!(
            decoded(out.height_parameters),
            ["XEventWidth_Height", "Z_Height", "Comp-Unmix-BL1-H"]
        );
        assert_eq!(decoded(out.area_parameters), ["Y-Area"]);
        assert_eq!(channel_name(19), "BL6");
        assert_eq!(channel_name(318), "VL18");
        assert_eq!(channel_name(409), "YL9");
        assert_eq!(channel_name(-4), "-4");
        assert_eq!(inferred_id("FL14"), 0);
        assert_eq!(inferred_id("FL-4"), -4);
        assert_eq!(inferred_id("VL18"), 318);
        assert_eq!(inferred_id("vl18"), 0);
    }
    #[test]
    fn missing_channel_context_does_not_invent_gains_or_erase_parameter_names() {
        let out = run(graph(
            vec![parameter("BL1-H", 1, true, 0, 0, false)],
            vec![],
            false,
        ));
        assert!(matches!(out.gain_channels, SavedField::Invalid { .. }));
        assert!(matches!(out.height_channels, SavedField::Invalid { .. }));
        assert_eq!(decoded(out.height_parameters), ["BL1-H"]);
        let out = run(graph(
            vec![
                parameter("BL1-H", 1, true, 0, 0, false),
                parameter("BL2-H", 2, true, 0, 0, false),
            ],
            vec![
                channel(
                    1,
                    Value::String("same".into()),
                    Value::Primitive(Primitive::Single(1.)),
                ),
                channel(
                    2,
                    Value::String("same".into()),
                    Value::Primitive(Primitive::Single(2.)),
                ),
            ],
            false,
        ));
        assert!(matches!(out.gain_channels, SavedField::Invalid { .. }));
        assert_eq!(decoded(out.height_channels), ["same", "same"]);
    }
    #[test]
    fn unknown_parameter_fields_and_name_collisions_are_diagnosed() {
        let bad = object(
            "NovoCyte.ExpClass.Parameter",
            vec![
                ("_name", Value::String("BL1-H".into())),
                ("_available", Value::Null),
            ],
        );
        let out = run(graph(vec![bad], vec![ch(1)], false));
        assert!(matches!(out.height_parameters, SavedField::Invalid { .. }));
        let out = run(graph(
            vec![
                parameter("BL1-H", 1, true, 0, 0, false),
                parameter("Comp-BL1-H", 1, true, 0, 0, false),
            ],
            vec![ch(1)],
            false,
        ));
        assert!(
            matches!(out.gain_channels,SavedField::Invalid{ref error} if error.contains("callback ordering"))
        );
        let out = run(graph(
            vec![parameter("BL1-H", 1, true, 99, 0, false)],
            vec![ch(1)],
            false,
        ));
        assert!(matches!(out.gain_channels, SavedField::Invalid { .. }));
    }
    #[test]
    fn structural_parameter_errors_are_reported_without_panic() {
        let root = object(
            "NovoCyte.ExpClass.SampleGraph",
            vec![(
                "_parameters",
                object(
                    "NovoCyte.ExpClass.Parameters",
                    vec![("_items", Value::Null), ("_size", int(0))],
                ),
            )],
        );
        let out = run(root);
        assert!(matches!(out.height_parameters, SavedField::Invalid { .. }));
        assert!(inspect_graph(b"not NRBF").is_err());
    }
}
