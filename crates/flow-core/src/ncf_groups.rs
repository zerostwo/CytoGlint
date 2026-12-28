//! Inert saved group hierarchy from ExpDoc.FldOrder=0. No callbacks or link updates.
use crate::ncf_compensation::{self, NcfCompensation};
use crate::ncf_control_setup::{self, NcfControlSetupItem};
use crate::ncf_saved_state::SavedField;
use crate::ncf_spectral::{self, NcfSpectral};
use crate::nrbf::{self, Class, Document, Primitive, Value};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

pub const MAX_GROUP_NODES: usize = 10_000;
pub const MAX_GROUP_DEPTH: usize = 128;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfGroups {
    /// Stable saved child-list preorder, including the root.
    pub nodes: Vec<NcfGroup>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfGroup {
    /// SampleGroup.ID, the key matched by SampleConfig.GroupID.
    pub id: i32,
    pub parent_id: Option<i32>,
    /// Saved name, without the native root filename substitution.
    pub name: Option<String>,
    pub kind: String,
    pub specimen: Option<NcfSpecimen>,
    /// Field names retained in the original document but not interpreted here.
    pub archived_metadata_fields: Vec<String>,
}
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct NcfSpecimenFlags {
    pub control: bool,
    pub area_control: bool,
    pub median_control: bool,
    pub vssc_control: bool,
    pub control_sample_with_all_dyes: bool,
    pub manual_update_compensation: bool,
    pub spectra_normal_to_data_peak: bool,
    pub use_background_when_spectral_unmix_no_af: bool,
    pub use_background_when_dye_compensation: bool,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfSpecimen {
    /// Specimen-local identifier; never used as the GroupID join key.
    pub specimen_id: Option<i32>,
    /// 0 none, 1/2 auto compensation, 3/4 auto unmixing; unknown values retained.
    pub control_type: Option<i32>,
    /// Only the documented legacy flag/type migration; other callbacks are not run.
    pub effective_control_type: i32,
    pub flags: NcfSpecimenFlags,
    /// Link flag projected independently of numerical model validity.
    pub saved_enable_link: Option<bool>,
    pub compensation: Option<NcfCompensation>,
    pub spectral: Option<NcfSpectral>,
    /// Saved rows only; no sample binding or source selection is inferred.
    #[serde(default)]
    pub control_setup: SavedField<Vec<NcfControlSetupItem>>,
    /// Saved library alternatives are detached reference payloads, not live links.
    #[serde(default)]
    pub spectral_library_setup:
        SavedField<Vec<crate::ncf_spectral_palette::NcfSpectralPaletteItem>>,
    /// Invalid models do not erase otherwise readable hierarchy evidence.
    pub model_errors: Vec<String>,
    /// Missing optional flags default to false as serialized CLR fields do.
    pub absent_fields: Vec<String>,
}
const FLAGS: [&str; 9] = [
    "_flagControl",
    "_flagAreaControl",
    "_flagMedianControl",
    "_flagVsscControl",
    "_flagControlSampleWithAllDyes",
    "_flagManualUpdateCompensationMode",
    "_flagSpectraNormalToDataPeak",
    "_flagUseBackgroundWhenSpectralUnmixNoAF",
    "_flagUseBackgroundWhenDyeCompensation",
];
fn error(message: impl std::fmt::Display) -> String {
    format!("Unsupported NCF groups: {message}")
}
fn class<'a>(doc: &'a Document, value: &'a Value) -> Result<&'a Class, String> {
    let c = doc
        .resolve(value)?
        .as_class()
        .ok_or_else(|| error("expected class"))?;
    let mut names = BTreeSet::new();
    if c.values.len() != c.metadata.member_names.len()
        || c.metadata.member_names.iter().any(|n| !names.insert(n))
    {
        return Err(error("duplicate or mismatched class members"));
    }
    Ok(c)
}
fn field<'a>(doc: &'a Document, c: &'a Class, name: &str) -> Result<Option<&'a Value>, String> {
    c.member(name).map(|v| doc.resolve(v)).transpose()
}
fn required<'a>(doc: &'a Document, c: &'a Class, name: &str) -> Result<&'a Value, String> {
    field(doc, c, name)?.ok_or_else(|| error(format!("missing {name}")))
}
fn int(value: &Value) -> Result<i32, String> {
    match value {
        Value::Primitive(Primitive::Int32(n)) => Ok(*n),
        _ => Err(error("expected Int32")),
    }
}
fn optional_int(doc: &Document, c: &Class, name: &str) -> Result<Option<i32>, String> {
    field(doc, c, name)?.map(int).transpose()
}
fn children<'a>(doc: &'a Document, value: &'a Value) -> Result<&'a [Value], String> {
    let c = class(doc, value)?;
    if c.metadata.name != "NovoCyte.ExpClass.SampleGroups" || c.member("items").is_some() {
        return Err(error(
            "expected SampleGroups with qualified Collection items",
        ));
    }
    let list = class(doc, required(doc, c, "Collection`1+items")?)?;
    if !list
        .metadata
        .name
        .starts_with("System.Collections.Generic.List`1[[NovoCyte.ExpClass.SampleGroup,")
        || !list.metadata.name.ends_with("]]")
    {
        return Err(error("expected List<SampleGroup>"));
    }
    let count = int(required(doc, list, "_size")?)?;
    let array = required(doc, list, "_items")?
        .as_array()
        .ok_or_else(|| error("invalid child array"))?;
    if count < 0
        || count as usize > MAX_GROUP_NODES
        || count as usize > array.values.len()
        || array.dimensions != vec![array.values.len()]
        || array.lower_bounds.iter().any(|n| *n != 0)
    {
        return Err(error("invalid child list dimensions or count"));
    }
    Ok(&array.values[..count as usize])
}
fn specimen(doc: &Document, c: &Class) -> Result<NcfSpecimen, String> {
    let mut absent_fields = vec![];
    let mut flags = [false; 9];
    for (index, name) in FLAGS.iter().enumerate() {
        match field(doc, c, name)? {
            None => absent_fields.push((*name).into()),
            Some(v) => {
                flags[index] = v
                    .as_bool()
                    .ok_or_else(|| error(format!("invalid {name}")))?
            }
        }
    }
    let control_type = field(doc, c, "_controlType")?
        .map(|v| {
            if v.as_class().is_some() {
                let en = class(doc, v)?;
                if en.metadata.name != "NovoCyte.ExpClass.Specimen+ControlType_e" {
                    return Err(error("invalid specimen control enum"));
                }
                int(required(doc, en, "value__")?)
            } else {
                int(v)
            }
        })
        .transpose()?;
    let mut model_errors = vec![];
    let mut compensation = None;
    let mut saved_enable_link = None;
    let mut spectral = None;
    if let Some(value) = field(doc, c, "_compensation")?.filter(|v| !matches!(v, Value::Null)) {
        saved_enable_link = (|| {
            let comp = class(doc, value)?;
            if comp.metadata.name != "NovoCyte.ExpClass.Compensation" {
                return Err(error("invalid compensation class"));
            }
            match field(doc, comp, "_enableLink")? {
                None => Ok(false),
                Some(v) => v
                    .as_bool()
                    .ok_or_else(|| error("invalid compensation link flag")),
            }
        })()
        .ok();
        match ncf_compensation::inspect_value(doc, value) {
            Ok(model) => compensation = Some(model),
            Err(e) => model_errors.push(format!("compensation: {e}")),
        }
        match ncf_spectral::inspect_value(doc, value) {
            Ok(model) => spectral = model,
            Err(e) => model_errors.push(format!("spectral: {e}")),
        }
    }
    Ok(NcfSpecimen {
        specimen_id: optional_int(doc, c, "_specimenID")?,
        control_type,
        effective_control_type: if flags[0] && control_type.unwrap_or(0) == 0 {
            1
        } else {
            control_type.unwrap_or(0)
        },
        flags: NcfSpecimenFlags {
            control: flags[0],
            area_control: flags[1],
            median_control: flags[2],
            vssc_control: flags[3],
            control_sample_with_all_dyes: flags[4],
            manual_update_compensation: flags[5],
            spectra_normal_to_data_peak: flags[6],
            use_background_when_spectral_unmix_no_af: flags[7],
            use_background_when_dye_compensation: flags[8],
        },
        saved_enable_link,
        compensation,
        spectral,
        control_setup: ncf_control_setup::inspect(doc, c),
        spectral_library_setup: crate::ncf_spectral_palette::inspect_library(doc, c),
        model_errors,
        absent_fields,
    })
}
fn project(doc: &Document) -> Result<Option<NcfGroups>, String> {
    let exp = class(doc, doc.root()?)?;
    if exp.metadata.name != "NovoCyte.ExpClass.ExpGraph" {
        return Err(error("expected ExpGraph"));
    }
    let Some(root) = field(doc, exp, "_rootSampleGroup")?.filter(|v| !matches!(v, Value::Null))
    else {
        return Ok(None);
    };
    let mut stack = vec![(root, None::<(&Value, i32)>, 0usize)];
    let mut identities = BTreeSet::new();
    let mut ids = BTreeSet::new();
    let mut nodes = vec![];
    while let Some((value, parent, depth)) = stack.pop() {
        if nodes.len() >= MAX_GROUP_NODES || depth > MAX_GROUP_DEPTH {
            return Err(error("group node or depth budget exceeded"));
        }
        let value = doc.resolve(value)?;
        if !identities.insert(value as *const Value as usize) {
            return Err(error("cycle or repeated group object (multiple parents)"));
        }
        let c = class(doc, value)?;
        let is_specimen = match c.metadata.name.as_str() {
            "NovoCyte.ExpClass.SampleGroup" => false,
            "NovoCyte.ExpClass.Specimen" => true,
            _ => return Err(error(format!("unknown group class {}", c.metadata.name))),
        };
        if parent.is_none() && is_specimen {
            return Err(error("root must be SampleGroup"));
        }
        let prefix = if is_specimen { "SampleGroup+" } else { "" };
        if is_specimen
            && ["_id", "_name", "_parent", "_children"]
                .iter()
                .any(|n| c.member(n).is_some())
        {
            return Err(error("unqualified inherited SampleGroup member"));
        }
        let id_key = format!("{prefix}_id");
        let id = optional_int(doc, c, &id_key)?.unwrap_or(0);
        if !ids.insert(id) {
            return Err(error(format!("duplicate group ID {id}")));
        }
        let parent_key = format!("{prefix}_parent");
        let saved_parent = required(doc, c, &parent_key)?;
        match parent {
            None if !matches!(saved_parent, Value::Null) => {
                return Err(error("root parent must be null"))
            }
            Some((expected, _)) if !std::ptr::eq(saved_parent, expected) => {
                return Err(error("saved parent differs from child-list owner"))
            }
            _ => {}
        }
        let name_key = format!("{prefix}_name");
        let name = match required(doc, c, &name_key)? {
            Value::Null => None,
            Value::String(s) => Some(s.clone()),
            _ => return Err(error("invalid group name")),
        };
        let children_key = format!("{prefix}_children");
        let child_values = children(doc, required(doc, c, &children_key)?)?;
        if is_specimen && !child_values.is_empty() {
            return Err(error("Specimen cannot own child groups"));
        }
        if nodes.len() + stack.len() + child_values.len() > MAX_GROUP_NODES {
            return Err(error("group node budget exceeded"));
        }
        let specimen = is_specimen.then(|| specimen(doc, c)).transpose()?;
        let archived_metadata_fields = c
            .metadata
            .member_names
            .iter()
            .filter(|n| {
                ![&id_key, &name_key, &parent_key, &children_key].contains(n)
                    && !(is_specimen
                        && (FLAGS.contains(&n.as_str())
                            || [
                                "_specimenID",
                                "_controlType",
                                "_compensation",
                                "_compSetup",
                                "_spectralLibSetup",
                            ]
                            .contains(&n.as_str())))
            })
            .cloned()
            .collect();
        nodes.push(NcfGroup {
            id,
            parent_id: parent.map(|(_, id)| id),
            name,
            kind: if is_specimen { "specimen" } else { "group" }.into(),
            specimen,
            archived_metadata_fields,
        });
        for child in child_values.iter().rev() {
            stack.push((child, Some((value, id)), depth + 1));
        }
    }
    Ok(Some(NcfGroups { nodes }))
}
/// Decode only the saved root/children hierarchy. Parent edges are validated,
/// never traversed; this does not perform native deserialization repair.
pub fn inspect_exp_graph(bytes: &[u8]) -> Result<Option<NcfGroups>, String> {
    project(&nrbf::parse(bytes)?)
}

impl NcfGroups {
    /// Saved candidate selection: start at the sample's specimen parent, then
    /// ascend; within each folder choose the first direct control child whose
    /// saved compensation enables linking. This does not apply or synchronize it.
    /// The argument is SampleGroup.ID, not the specimen-local SpecimenID.
    pub fn linked_control_for(&self, group_id: i32) -> Result<Option<i32>, String> {
        let by_id: std::collections::BTreeMap<_, _> =
            self.nodes.iter().map(|n| (n.id, n)).collect();
        if by_id.len() != self.nodes.len() {
            return Err(error("duplicate group ID"));
        }
        let node = by_id
            .get(&group_id)
            .ok_or_else(|| error("sample group not found"))?;
        if node.specimen.is_none() {
            return Err(error("sample group is not a Specimen"));
        }
        let mut parent = node.parent_id;
        let mut seen = BTreeSet::new();
        while let Some(id) = parent {
            if !seen.insert(id) {
                return Err(error("parent cycle"));
            }
            let owner = by_id
                .get(&id)
                .ok_or_else(|| error("parent group not found"))?;
            if owner.specimen.is_some() {
                return Err(error("parent must be a group"));
            }
            for candidate in self.nodes.iter().filter(|n| n.parent_id == Some(id)) {
                let Some(specimen) = &candidate.specimen else {
                    continue;
                };
                if !(1..=4).contains(&specimen.effective_control_type) {
                    continue;
                }
                let enabled = specimen.saved_enable_link.ok_or_else(|| error(format!(
                    "control specimen {} has no readable saved link flag; link selection unknown", candidate.id)))?;
                if enabled {
                    return Ok(Some(candidate.id));
                }
            }
            parent = owner.parent_id;
        }
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nrbf::{Array, BinaryType, ClassMetadata};
    use std::sync::Arc;

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../fixtures/ncf-groups")
                .join(format!("{name}-expgraph.nrbf")),
        )
        .unwrap()
    }
    fn control_mut(doc: &mut Document) -> &mut Class {
        doc.objects
            .values_mut()
            .filter_map(|v| match v {
                Value::Class(c) => Some(c),
                _ => None,
            })
            .find(|c| {
                c.metadata.name == "NovoCyte.ExpClass.Specimen"
                    && c.member("SampleGroup+_id").and_then(Value::as_i64) == Some(101)
            })
            .unwrap()
    }
    fn replace(c: &mut Class, name: &str, value: Value) {
        let i = c
            .metadata
            .member_names
            .iter()
            .position(|n| n == name)
            .unwrap();
        c.values[i] = value;
    }
    #[test]
    fn malformed_control_setup_keeps_hierarchy_and_independent_models() {
        let mut doc = nrbf::parse(&fixture("ordinary-linked-independent")).unwrap();
        let original = project(&doc).unwrap().unwrap();
        let c = control_mut(&mut doc);
        let metadata = Arc::make_mut(&mut c.metadata);
        metadata.member_names.push("_compSetup".into());
        metadata.member_types.push(BinaryType::Object);
        c.values.push(Value::Primitive(Primitive::Int32(9)));
        let projected = project(&doc).unwrap().unwrap();
        assert_eq!(projected.nodes.len(), original.nodes.len());
        let before = original.nodes[2].specimen.as_ref().unwrap();
        let after = projected.nodes[2].specimen.as_ref().unwrap();
        assert_eq!(after.compensation, before.compensation);
        assert_eq!(after.spectral, before.spectral);
        assert_eq!(after.model_errors, before.model_errors);
        assert!(matches!(after.control_setup, SavedField::Invalid { .. }));
        assert_eq!(
            projected.linked_control_for(102),
            original.linked_control_for(102)
        );
        let mut legacy = serde_json::to_value(after).unwrap();
        legacy.as_object_mut().unwrap().remove("control_setup");
        let legacy: NcfSpecimen = serde_json::from_value(legacy).unwrap();
        assert_eq!(legacy.control_setup, SavedField::Missing);
    }
    #[test]
    fn projects_saved_preorder_and_separate_specimen_ids_and_models() {
        let groups = inspect_exp_graph(&fixture("ordinary-linked-independent"))
            .unwrap()
            .unwrap();
        assert_eq!(
            groups
                .nodes
                .iter()
                .map(|n| (n.id, n.parent_id))
                .collect::<Vec<_>>(),
            vec![(0, None), (10, Some(0)), (101, Some(10)), (102, Some(10))]
        );
        let specimen = groups.nodes[2].specimen.as_ref().unwrap();
        assert_eq!(specimen.specimen_id, Some(9001));
        assert!(specimen.flags.control);
        assert_eq!(specimen.effective_control_type, 1);
        assert!(specimen.compensation.as_ref().unwrap().ordinary.is_some());
        assert!(specimen.model_errors.is_empty());
        assert!(groups.linked_control_for(9001).is_err());
        assert!(groups.linked_control_for(10).is_err());
    }
    #[test]
    fn rejects_structural_ambiguity_and_does_not_follow_parent_edges() {
        for name in [
            "duplicate-group-id",
            "child-cycle",
            "repeated-child",
            "parent-mismatch",
            "wrong-child-kind",
        ] {
            assert!(inspect_exp_graph(&fixture(name)).is_err(), "{name}");
        }
        for name in ["missing-root-field", "null-root"] {
            assert!(
                inspect_exp_graph(&fixture(name)).unwrap().is_none(),
                "{name}"
            );
        }
        assert_eq!(
            inspect_exp_graph(&fixture("empty-tree"))
                .unwrap()
                .unwrap()
                .nodes
                .len(),
            1
        );
    }
    #[test]
    fn keeps_specimen_spectral_and_residual_models_together() {
        for (name, mode) in [("spectral-owner-ls", 2), ("spectral-owner-wls", 3)] {
            let groups = inspect_exp_graph(&fixture(name)).unwrap().unwrap();
            let specimen = groups.nodes[3].specimen.as_ref().unwrap();
            assert!(
                specimen.model_errors.is_empty(),
                "{:?}",
                specimen.model_errors
            );
            assert_eq!(specimen.spectral.as_ref().unwrap().source_unmix_type, mode);
            assert!(specimen.compensation.as_ref().unwrap().residual.is_some());
        }
    }
    #[test]
    fn legacy_control_migration_and_unknown_control_values_remain_explicit() {
        let mut doc = nrbf::parse(&fixture("ordinary-linked-independent")).unwrap();
        replace(
            control_mut(&mut doc),
            "_controlType",
            Value::Primitive(Primitive::Int32(0)),
        );
        let groups = project(&doc).unwrap().unwrap();
        let specimen = groups.nodes[2].specimen.as_ref().unwrap();
        assert_eq!(specimen.control_type, Some(0));
        assert_eq!(specimen.effective_control_type, 1);
        replace(
            control_mut(&mut doc),
            "_controlType",
            Value::Primitive(Primitive::Int32(99)),
        );
        let groups = project(&doc).unwrap().unwrap();
        assert_eq!(
            groups.nodes[2]
                .specimen
                .as_ref()
                .unwrap()
                .effective_control_type,
            99
        );
        assert_eq!(groups.linked_control_for(102).unwrap(), None);
    }
    #[test]
    fn bad_models_preserve_hierarchy_but_do_not_guess_link_selection() {
        let mut doc = nrbf::parse(&fixture("ordinary-linked-independent")).unwrap();
        replace(
            control_mut(&mut doc),
            "_compensation",
            Value::Primitive(Primitive::Int32(99)),
        );
        let groups = project(&doc).unwrap().unwrap();
        assert_eq!(groups.nodes.len(), 4);
        assert_eq!(
            groups.nodes[2]
                .specimen
                .as_ref()
                .unwrap()
                .model_errors
                .len(),
            2
        );
        assert!(groups
            .linked_control_for(102)
            .unwrap_err()
            .contains("selection unknown"));
        let groups = inspect_exp_graph(&fixture("null-owner-compensation"))
            .unwrap()
            .unwrap();
        assert!(groups.nodes.iter().any(|n| n
            .specimen
            .as_ref()
            .is_some_and(|s| s.compensation.is_none())));
    }
    #[test]
    fn candidate_selection_matches_independent_nearest_folder_and_saved_order_oracles() {
        let root =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-groups");
        let manifest: serde_json::Value =
            serde_json::from_slice(&std::fs::read(root.join("manifest.json")).unwrap()).unwrap();
        for name in [
            "linked-control-nearest.ncf",
            "linked-control-ancestor-fallback.ncf",
            "linked-control-none-enabled.ncf",
            "legacy-control-flag.ncf",
            "unknown-control-type.ncf",
        ] {
            let expected = &manifest["fixtures"][name];
            let bytes =
                std::fs::read(root.join(expected["exp_graph_blob"]["file"].as_str().unwrap()))
                    .unwrap();
            let groups = inspect_exp_graph(&bytes).unwrap().unwrap();
            for node in expected["expected_nodes"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|n| n["kind"] == "specimen")
            {
                let id = node["id"].as_i64().unwrap() as i32;
                let actual = groups
                    .nodes
                    .iter()
                    .find(|n| n.id == id)
                    .unwrap()
                    .specimen
                    .as_ref()
                    .unwrap();
                assert_eq!(
                    i64::from(actual.effective_control_type),
                    node["effective_control_type"].as_i64().unwrap()
                );
                assert_eq!(
                    groups.linked_control_for(id).unwrap().map(i64::from),
                    node["linked_control_specimen_id"].as_i64(),
                    "{name} specimen {id}"
                );
            }
        }
    }
    #[test]
    fn inherited_aliases_and_duplicate_members_are_rejected() {
        let mut doc = nrbf::parse(&fixture("ordinary-linked-independent")).unwrap();
        let c = control_mut(&mut doc);
        let meta = Arc::make_mut(&mut c.metadata);
        meta.member_names.push("_id".into());
        meta.member_types.push(BinaryType::Object);
        c.values.push(Value::Primitive(Primitive::Int32(101)));
        assert!(project(&doc).unwrap_err().contains("unqualified inherited"));
        let c = control_mut(&mut doc);
        Arc::make_mut(&mut c.metadata)
            .member_names
            .last_mut()
            .unwrap()
            .clone_from(&"SampleGroup+_id".into());
        assert!(project(&doc).unwrap_err().contains("duplicate"));
    }
    #[test]
    fn malformed_matrix_does_not_erase_known_link_flag() {
        let mut doc = nrbf::parse(&fixture("ordinary-linked-independent")).unwrap();
        replace(
            control_mut(&mut doc),
            "_compensation",
            cls(
                "NovoCyte.ExpClass.Compensation",
                vec![
                    ("_enableLink", Value::Primitive(Primitive::Boolean(true))),
                    ("_compMatrix", Value::Primitive(Primitive::Int32(17))),
                ],
            ),
        );
        let groups = project(&doc).unwrap().unwrap();
        let control = groups.nodes[2].specimen.as_ref().unwrap();
        assert_eq!(control.saved_enable_link, Some(true));
        assert!(control.compensation.is_none());
        assert!(!control.model_errors.is_empty());
        assert_eq!(groups.linked_control_for(102).unwrap(), Some(101));
    }
    fn cls(name: &str, fields: Vec<(&str, Value)>) -> Value {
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
    fn child_list(values: Vec<Value>) -> Value {
        let size = values.len();
        cls("NovoCyte.ExpClass.SampleGroups", vec![("Collection`1+items",
            cls("System.Collections.Generic.List`1[[NovoCyte.ExpClass.SampleGroup, NovoExpress]]", vec![
                ("_size", Value::Primitive(Primitive::Int32(size as i32))),
                ("_items", Value::Array(Array { dimensions: vec![size], lower_bounds: vec![0], element_type: BinaryType::Object, values }))]))])
    }
    #[test]
    fn enforces_tree_depth_budget_without_recursing_parent_references() {
        let mut objects = std::collections::BTreeMap::new();
        objects.insert(
            1,
            cls(
                "NovoCyte.ExpClass.ExpGraph",
                vec![("_rootSampleGroup", Value::Reference(2))],
            ),
        );
        for depth in 0..=MAX_GROUP_DEPTH + 1 {
            let object_id = depth as i32 + 2;
            objects.insert(
                object_id,
                cls(
                    "NovoCyte.ExpClass.SampleGroup",
                    vec![
                        ("_id", Value::Primitive(Primitive::Int32(depth as i32))),
                        ("_name", Value::String(format!("group {depth}"))),
                        (
                            "_parent",
                            if depth == 0 {
                                Value::Null
                            } else {
                                Value::Reference(object_id - 1)
                            },
                        ),
                        (
                            "_children",
                            child_list(if depth == MAX_GROUP_DEPTH + 1 {
                                vec![]
                            } else {
                                vec![Value::Reference(object_id + 1)]
                            }),
                        ),
                    ],
                ),
            );
        }
        let doc = Document {
            root_id: 1,
            objects,
            libraries: Default::default(),
        };
        assert!(project(&doc).unwrap_err().contains("depth budget"));
    }
}
