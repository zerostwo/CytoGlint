//! Offline plate edits and folder imports. File placement is planned before reading any
//! event into the session. A batch of annotations shares one hierarchy history entry.
use crate::{
    compensation_session::CompensationTransaction,
    experiment_hierarchy::{ExperimentHierarchy, HierarchyKind, HierarchyNode},
    session::Session,
    workbench::{validate_sample_name, Location},
};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[cfg(any(feature = "wasm", test))]
mod planned;
mod planned_keywords;

#[cfg(any(feature = "wasm", test))]
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Placement {
    #[serde(default)]
    pub(crate) skip_inheritance: bool,
    paths: Vec<Vec<String>>,
    parent_id: Option<String>,
    specimen_id: Option<String>,
    specimen_name: Option<String>,
    #[serde(default, deserialize_with = "planned::provided")]
    pub(crate) planned: Option<Vec<planned::Slot>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    parent_id: Option<String>,
    rows: Vec<Row>,
    #[serde(default)]
    allow_shared: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    sample_id: String,
    #[serde(default, deserialize_with = "present")]
    location: Option<Option<Location>>,
    name: Option<String>,
    specimen_id: Option<String>,
    new_specimen: Option<String>,
}
fn present<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<Location>>, D::Error> {
    Option::<Location>::deserialize(d).map(Some)
}
#[derive(Clone, Debug)]
pub(crate) struct AnnotationEdit {
    id: String,
    name: (Option<String>, Option<String>),
    well: (Option<Location>, Option<Location>),
}
fn parent(h: &ExperimentHierarchy, id: Option<&str>) -> Result<(), String> {
    if id.is_some_and(|key| {
        !h.nodes
            .iter()
            .any(|n| n.id == key && n.kind == HierarchyKind::Group)
    }) {
        return Err("Choose an existing group or the experiment root".into());
    }
    Ok(())
}
fn specimen(h: &ExperimentHierarchy, id: &str) -> Result<usize, String> {
    h.nodes
        .iter()
        .position(|n| n.id == id && n.kind == HierarchyKind::Specimen && n.control.is_none())
        .ok_or_else(|| "Choose an existing non-control specimen".into())
}
#[cfg(any(feature = "wasm", test))]
fn valid_component(text: &str) -> bool {
    !matches!(text.trim(), "" | "." | "..")
        && !text
            .chars()
            .any(|c| c.is_control() || c == '/' || c == '\\')
}
impl Session {
    fn append_node(
        &self,
        h: &mut ExperimentHierarchy,
        owner: Option<&str>,
        kind: HierarchyKind,
        label: &str,
    ) -> Result<usize, String> {
        if label.trim().is_empty() || label.chars().any(char::is_control) {
            return Err("Invalid container name".into());
        }
        let id = self.hierarchy_id(h);
        let name = Self::unique_hierarchy_name(h, owner, kind, label);
        let index = h.nodes.len();
        h.nodes.push(HierarchyNode {
            id,
            parent_id: owner.map(String::from),
            name,
            kind,
            sample_ids: vec![],
            control: None,
            scope_enabled: false,
        });
        Ok(index)
    }

    // Incremental raw NCF imports carry an explicit, source-bound specimen.
    // Never append to the active specimen just because it is selected, and
    // never use an editable display name to match a pre-existing node.
    #[cfg(any(feature = "wasm", test))]
    pub(crate) fn raw_specimen(&mut self, id: Option<&str>, name: &str) -> Result<String, String> {
        let mut h = self.resolved_experiment_hierarchy();
        if let Some(id) = id {
            specimen(&h, id)?;
            return Ok(id.to_owned());
        }
        if !valid_component(name) {
            return Err("Invalid specimen name".into());
        }
        let i = self.append_node(&mut h, None, HierarchyKind::Specimen, name)?;
        let id = h.nodes[i].id.clone();
        self.experiment_hierarchy = Some(h);
        Ok(id)
    }
    #[cfg(any(feature = "wasm", test))]
    pub(crate) fn plan_import(
        &self,
        p: &Placement,
        count: usize,
    ) -> Result<(ExperimentHierarchy, Vec<usize>), String> {
        if self.fixed_source_plate() {
            return Err("Source plate is read-only".into());
        }
        if count == 0 || count != p.paths.len() {
            return Err("Each file needs one placement".into());
        }
        if let Some(slots) = &p.planned {
            return self.plan_slots(p, slots, count);
        }
        let mut h = self.resolved_experiment_hierarchy();
        if let Some(id) = &p.specimen_id {
            if p.parent_id.is_some() || p.paths.iter().any(|path| !path.is_empty()) {
                return Err("A fixed target cannot also create a folder tree".into());
            }
            let i = specimen(&h, id)?;
            return Ok((h, vec![i; count]));
        }
        parent(&h, p.parent_id.as_deref())?;
        let mut branches = HashSet::new();
        for path in &p.paths {
            if path.len() > 10 || !path.iter().all(|s| valid_component(s)) {
                return Err("Invalid folder path or depth".into());
            }
            for n in 1..path.len() {
                branches.insert(&path[..n]);
            }
        }
        // Reuse within this selection only. A pre-existing sibling with the same label
        // gets no new members unless its identity was chosen explicitly.
        let mut groups = HashMap::new();
        let mut leaves = HashMap::new();
        let mut placements = Vec::with_capacity(count);
        for path in &p.paths {
            let mut owner = p.parent_id.clone();
            for n in 1..=path.len() {
                let prefix = &path[..n];
                if !branches.contains(prefix) {
                    break;
                }
                let i = match groups.get(prefix) {
                    Some(&v) => v,
                    None => {
                        let v = self.append_node(
                            &mut h,
                            owner.as_deref(),
                            HierarchyKind::Group,
                            &path[n - 1],
                        )?;
                        groups.insert(prefix, v);
                        v
                    }
                };
                owner = Some(h.nodes[i].id.clone());
            }
            let i = match leaves.get(path) {
                Some(&v) => v,
                None => {
                    let name = path
                        .last()
                        .or(p.specimen_name.as_ref())
                        .map(String::as_str)
                        .unwrap_or("Imported samples");
                    let v =
                        self.append_node(&mut h, owner.as_deref(), HierarchyKind::Specimen, name)?;
                    leaves.insert(path, v);
                    v
                }
            };
            placements.push(i);
        }
        h.validate(
            &self
                .samples
                .iter()
                .map(|s| s.id.clone())
                .collect::<Vec<_>>(),
        )?;
        Ok((h, placements))
    }
    // A source review is bound to a recorded acquisition. It never exposes
    // the local layout editor, including after a saved project is reopened.
    pub(crate) fn fixed_source_plate(&self) -> bool {
        self.samples.iter().any(|s| {
            let metadata = &s.original.metadata;
            metadata.contains_key("FLOWFORGE_NCF_SD")
                && metadata.contains_key("FLOWFORGE_NCF_SC")
                && metadata.contains_key("FLOWFORGE_INPUT")
        })
    }
    pub(crate) fn can_undo_organization(&self) -> bool {
        self.compensation_history
            .last()
            .is_some_and(|t| t.organization.is_some())
    }
    pub(crate) fn apply_annotations(&mut self, edits: &[AnnotationEdit], undo: bool) {
        // A later independent display-name or location edit takes precedence.
        fn replay<T: Clone + PartialEq>(field: &mut T, pair: &(T, T), undo: bool) {
            let (from, to) = if undo {
                (&pair.1, &pair.0)
            } else {
                (&pair.0, &pair.1)
            };
            if field == from && from != to {
                *field = to.clone();
            }
        }
        for edit in edits {
            if let Some(s) = self.samples.iter_mut().find(|s| s.id == edit.id) {
                replay(&mut s.display_name, &edit.name, undo);
                replay(&mut s.manual_location, &edit.well, undo);
            }
        }
    }
    fn annotation_history(&self) -> CompensationTransaction {
        CompensationTransaction {
            organization: None,
            control_edits: vec![],
            axis_edits: vec![],
            before_hierarchy: self.experiment_hierarchy.clone(),
            after_hierarchy: self.experiment_hierarchy.clone(),
            before_library: self.spectral_library.clone(),
            after_library: self.spectral_library.clone(),
            before_ordinary_specimens: self.ordinary_specimens.clone(),
            after_ordinary_specimens: self.ordinary_specimens.clone(),
            before_specimens: self.spectral_specimens.clone(),
            after_specimens: self.spectral_specimens.clone(),
            before: vec![],
            after: vec![],
        }
    }
    pub(crate) fn organize_samples(&mut self, payload: Value) -> Result<Value, String> {
        if self.fixed_source_plate() {
            return Err("Source plate is read-only".into());
        }
        let request: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        if request.rows.is_empty() || request.rows.len() > self.samples.len() {
            return Err("Select samples to organize".into());
        }
        let original = self.resolved_experiment_hierarchy();
        let mut h = original.clone();
        parent(&h, request.parent_id.as_deref())?;
        let mut created = HashMap::new();
        let mut edits = Vec::new();
        let mut seen = HashSet::new();
        let mut changed_wells = Vec::new();
        for row in request.rows {
            let s = self
                .samples
                .iter()
                .find(|s| s.id == row.sample_id)
                .ok_or("Unknown sample")?;
            if !seen.insert(s.id.clone()) {
                return Err("Repeated sample in plate edit".into());
            }
            let name = if let Some(name) = row.name {
                validate_sample_name(&name)?;
                (name != s.original.name).then_some(name)
            } else {
                s.display_name.clone()
            };
            let well = row.location.unwrap_or_else(|| s.manual_location.clone());
            if let Some(loc) = &well {
                loc.validate()?;
                if s.location().as_ref() != Some(loc) {
                    changed_wells.push(loc.clone());
                }
            }
            if well != s.manual_location || name != s.display_name {
                edits.push(AnnotationEdit {
                    id: s.id.clone(),
                    name: (s.display_name.clone(), name),
                    well: (s.manual_location.clone(), well),
                });
            }
            let dest = match (row.specimen_id, row.new_specimen) {
                (Some(_), Some(_)) => return Err("Choose only one specimen destination".into()),
                (Some(id), None) => specimen(&h, &id)?,
                (None, Some(label)) => {
                    if label.chars().count() > 32 || label.trim() != label {
                        return Err("Use a specimen name of 1–32 characters".into());
                    }
                    match created.get(&label) {
                        Some(&i) => i,
                        None => {
                            let i = self.append_node(
                                &mut h,
                                request.parent_id.as_deref(),
                                HierarchyKind::Specimen,
                                &label,
                            )?;
                            created.insert(label, i);
                            i
                        }
                    }
                }
                (None, None) => continue,
            };
            let source = h.specimen_for(&s.id).ok_or("Missing specimen")?.id.clone();
            if source == h.nodes[dest].id {
                continue;
            }
            let i = specimen(&h, &source)?;
            if s.compensation_control
                || s.compensation_source_id.is_some()
                || s.ordinary_source.is_some()
                || s.ordinary_control.is_some()
                || s.spectral_control.is_some()
            {
                return Err("Control or linked sample cannot move in a plate edit".into());
            }
            h.nodes[i].sample_ids.retain(|x| x != &s.id);
            h.nodes[dest].sample_ids.push(s.id.clone());
        }
        if h == original && edits.is_empty() {
            return self.view();
        }
        // Validate the final layout as a whole, allowing swaps. A restored source
        // position may already be shared by several recorded acquisitions.
        self.apply_annotations(&edits, false);
        let checked = (|| {
            if !request.allow_shared
                && changed_wells.iter().any(|well| {
                    self.samples
                        .iter()
                        .filter(|s| s.location().as_ref() == Some(well))
                        .take(2)
                        .count()
                        > 1
                })
            {
                return Err("Well already occupied".into());
            }
            if h != original {
                h.validate(
                    &self
                        .samples
                        .iter()
                        .map(|s| s.id.clone())
                        .collect::<Vec<_>>(),
                )?;
                self.commit_hierarchy(h, &[])?;
            } else {
                let tx = self.annotation_history();
                self.compensation_future.clear();
                if self.compensation_history.len() >= 50 {
                    self.compensation_history.remove(0);
                }
                self.compensation_history.push(tx);
            }
            Ok::<(), String>(())
        })();
        if let Err(e) = checked {
            self.apply_annotations(&edits, true);
            return Err(e);
        }
        let tx = self
            .compensation_history
            .last_mut()
            .ok_or("Organization history unavailable")?;
        tx.organization = Some(edits);
        self.view()
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Channel, Dataset};
    use serde_json::json;
    fn data(n: usize) -> Dataset {
        Dataset {
            name: "s.fcs".into(),
            channels: ["X", "Y"]
                .map(|name| Channel {
                    name: name.into(),
                    label: String::new(),
                    range: 1000.,
                })
                .into(),
            columns: vec![(0..n).map(|x| x as f32).collect(), vec![3.; n]],
            metadata: Default::default(),
            unavailable_channels: Default::default(),
        }
    }
    fn plan(value: Value) -> Option<Placement> {
        Some(serde_json::from_value(value).unwrap())
    }
    #[test]
    fn folders_preserve_file_order_and_membership_even_with_parent_files() {
        let mut s = Session::default();
        let v = s
            .import_with_placement(
                vec![data(102), data(123), data(211), data(188), data(204)],
                plan(json!({"paths":[["A"],["A","B"],["A"],[],["a","B"]],"specimen_name":"R"})),
            )
            .unwrap();
        let h = s.experiment_hierarchy.as_ref().unwrap();
        let get = |i: usize| h.specimen_for(&s.samples[i].id).unwrap();
        assert_eq!(
            get(0).sample_ids,
            vec![s.samples[0].id.clone(), s.samples[2].id.clone()]
        );
        assert_eq!(get(0).name, "A");
        assert_eq!(get(1).parent_id, get(0).parent_id);
        assert_eq!(get(1).name, "B");
        assert_eq!(get(3).name, "R");
        assert_ne!(get(1).parent_id, get(4).parent_id);
        assert_eq!(v["active_id"], s.samples[4].id);
        assert_eq!(v["samples"][3]["events"], 188);
        let id = get(3).id.clone();
        let mut restored = Session::default();
        restored
            .import_project(&s.export_project().unwrap())
            .unwrap();
        assert_eq!(restored.experiment_hierarchy, s.experiment_hierarchy);
        let v = s
            .import_with_placement(
                vec![data(300)],
                plan(json!({"paths":[[]],"specimen_id":id})),
            )
            .unwrap();
        assert_eq!(v["samples"].as_array().unwrap().len(), 6);
        assert_eq!(
            s.experiment_hierarchy
                .as_ref()
                .unwrap()
                .specimen_for(&s.samples[5].id)
                .unwrap()
                .id,
            id
        );
        assert_eq!(s.samples[0].original.columns, data(102).columns);
        s.navigate_compensation_transaction(true).unwrap();
        assert_eq!(s.samples.len(), 6);
        s.navigate_compensation_transaction(false).unwrap();
        assert_eq!(
            s.experiment_hierarchy
                .as_ref()
                .unwrap()
                .specimen_for(&s.samples[5].id)
                .unwrap()
                .id,
            id
        );
    }
    #[test]
    fn folder_rejects_stale_illegal_or_deep_destinations_without_partial_import() {
        let mut s = Session::default();
        let path = (1..=10).map(|i| i.to_string()).collect::<Vec<_>>();
        s.import_with_placement(vec![data(100)], plan(json!({"paths":[path]})))
            .unwrap();
        let parent = s.experiment_hierarchy.as_ref().unwrap().nodes[0].id.clone();
        let saved = s.export_project().unwrap();
        for value in [
            json!({"paths":[path],"parent_id":parent}),
            json!({"paths":[[".."]]}),
            json!({"paths":[[]],"specimen_id":"unknown"}),
            json!({"paths":[]}),
            json!({"paths":[["C/D"]]}),
        ] {
            assert!(s
                .import_with_placement(vec![data(110)], plan(value))
                .is_err());
            assert_eq!(s.export_project().unwrap(), saved);
        }
        let mut invalid = data(100);
        invalid.columns.clear();
        assert!(s
            .import_with_placement(
                vec![data(124), invalid],
                plan(json!({"paths":[["B"],["D"]]}))
            )
            .is_err());
        assert_eq!(s.export_project().unwrap(), saved);
    }
    #[test]
    fn plate_edits_are_atomic_and_one_step_undo_preserves_original_columns() {
        let mut s = Session::default();
        let old = s.import_fcs_batch(vec![data(201), data(202)]).unwrap();
        let a = &old["samples"][0]["id"];
        let b = &old["samples"][1]["id"];
        let saved = s.export_project().unwrap();
        let shared = json!({"plate":"p","well":"P24"});
        let rows = json!([{"sample_id":a,"name":"α","location":shared,"new_specimen":"G"},
           {"sample_id":b,"location":shared,"new_specimen":"G"}]);
        assert!(s.organize_samples(json!({"rows":rows})).is_err());
        assert_eq!(s.export_project().unwrap(), saved);
        assert!(!s.can_undo_organization());
        let view = s
            .organize_samples(json!({"rows":rows,"allow_shared":true}))
            .unwrap();
        assert_eq!(view["samples"][0]["location"], shared);
        assert_eq!(view["samples"][0]["display_name"], "α");
        assert_eq!(view["samples"][1]["location"], shared);
        assert_eq!(
            s.experiment_hierarchy
                .as_ref()
                .unwrap()
                .specimen_for(&s.samples[0].id)
                .unwrap()
                .sample_ids
                .len(),
            2
        );
        let assigned = s.export_project().unwrap();
        let mut copy = Session::default();
        copy.import_project(&assigned).unwrap();
        assert_eq!(copy.samples[1].original.columns, data(202).columns);
        assert!(!copy.can_undo_organization());
        let mut forged: Value = serde_json::from_str(&assigned).unwrap();
        assert_eq!(forged["version"], 74);
        forged["version"] = json!(73);
        assert!(copy.import_project(&forged.to_string()).is_err());
        s.dispatch("undo_organization", json!({})).unwrap();
        assert_eq!(s.export_project().unwrap(), saved);
        assert!(s.dispatch("undo_organization", json!({})).is_err());
        s.navigate_compensation_transaction(false).unwrap();
        assert_eq!(s.export_project().unwrap(), assigned);
    }
    #[test]
    fn plate_swaps_validate_final_assignment_and_undo_preserves_later_rename() {
        let mut s = Session::default();
        let orig = s.import_fcs_batch(vec![data(101), data(102)]).unwrap();
        let a = &orig["samples"][0]["id"];
        let b = &orig["samples"][1]["id"];
        let x = json!({"plate":"p","well":"A1"});
        let y = json!({"plate":"p","well":"I20"});
        s.organize_samples(
            json!({"rows":[{"sample_id":a,"location":x},{"sample_id":b,"location":y}]}),
        )
        .unwrap();
        let v=s.organize_samples(json!({"rows":[{"sample_id":a,"name":"a","location":y},{"sample_id":b,"location":x}]})).unwrap();
        assert_eq!(v["samples"][1]["location"], x);
        let before = s.export_project().unwrap();
        for bad in [
            json!({"location":{"well":"P25","plate":"p"}}),
            json!({"new_specimen":"X","specimen_id":"test"}),
            json!({"name":"bad\n"}),
        ] {
            let mut row = bad;
            row["sample_id"] = b.clone();
            assert!(s
                .organize_samples(json!({"rows":[{"sample_id":a,"name":"x"},row]}))
                .is_err());
            assert_eq!(s.export_project().unwrap(), before);
        }
        s.dispatch("rename_sample", json!({"sample_id":a,"name":"kept"}))
            .unwrap();
        let undo = s.dispatch("undo_organization", json!({})).unwrap();
        assert_eq!(undo["samples"][0]["display_name"], "kept");
        assert_eq!(undo["samples"][0]["location"], x);
        assert_eq!(undo["samples"][1]["location"], y);
        let v = s
            .organize_samples(json!({"rows":[{"sample_id":a,"location":null}]}))
            .unwrap();
        assert!(v["samples"][0]["location"].is_null());
    }
    #[test]
    fn folder_names_with_truncated_space_use_stable_nonempty_labels() {
        let mut s = Session::default();
        let first = "a".repeat(31) + " first";
        let second = "a".repeat(31) + " second";
        s.import_with_placement(
            vec![data(100), data(200)],
            plan(json!({"paths":[[first],[second]]})),
        )
        .unwrap();
        let tree = s.experiment_hierarchy.unwrap();
        assert_eq!(tree.nodes[0].name, "a".repeat(31));
        assert_eq!(tree.nodes[1].name, "a".repeat(30) + " 1");
        assert_ne!(tree.nodes[0].sample_ids, tree.nodes[1].sample_ids);
    }
    #[test]
    fn recorded_acquisition_does_not_expose_layout_edits() {
        let mut d = data(105);
        for key in ["FLOWFORGE_NCF_SD", "FLOWFORGE_NCF_SC", "FLOWFORGE_INPUT"] {
            d.metadata.insert(key.into(), "1".into());
        }
        let mut s = Session::default();
        let view = s.add_dataset(d).unwrap();
        assert!(view.get("can_undo_organization").is_none());
        let saved = s.export_project().unwrap();
        assert!(s
            .organize_samples(json!({"rows":[{"sample_id":view["active_id"],"name":"other"}]}))
            .is_err());
        assert!(s
            .import_with_placement(vec![data(300)], plan(json!({"paths":[[]]})))
            .is_err());
        assert!(s
            .dispatch("sample_details", json!({"sample_ids":[view["active_id"]]}))
            .is_ok());
        assert_eq!(s.export_project().unwrap(), saved);
    }
    #[test]
    fn sample_details_read_only_origin_bounded_fields_and_checked_merge() {
        let mut d = data(105);
        let merge = json!({"version":1,"events":105,"gapSeconds":30,"inputs":[
            {"file":"one.fcs","events":52,"start":1,"end":52,"date":"day","time":"am"},
            {"file":"two.fcs","events":53,"start":53,"end":105,"date":"day","time":"pm"}]});
        for (k, v) in [
            ("$CYT", "TEST"),
            ("$FIL", "/home/a/file"),
            ("PATH", "abc"),
            ("KEY", "user"),
            ("#NC", "binary"),
            ("TOKEN", "key"),
            ("DETAILS", "{}"),
            ("WELLID", "P24"),
            ("PLATEID", "S"),
        ] {
            d.metadata.insert(k.into(), v.into());
        }
        d.metadata
            .insert("FLOWFORGE_MERGE_INFO".into(), merge.to_string());
        let mut s = Session::default();
        let v = s.add_dataset(d).unwrap();
        assert_eq!(v["samples"][0]["location"]["well"], "P24");
        let id = &v["active_id"];
        let saved = s.export_project().unwrap();
        let info = s
            .dispatch("sample_details", json!({"sample_ids":[id]}))
            .unwrap();
        assert_eq!(info[0]["merge_sources"][1]["file"], "two.fcs");
        assert_eq!(
            info[0]["keywords"],
            json!({"$CYT":"TEST","KEY":"user","WELLID":"P24","PLATEID":"S"})
        );
        assert!(s
            .dispatch("sample_details", json!({"sample_ids":[id,id]}))
            .is_err());
        assert_eq!(s.export_project().unwrap(), saved);
    }
}
