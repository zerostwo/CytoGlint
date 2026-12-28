use super::{dataset, parent_child, Session};
use crate::{model::Dataset, organization::Placement};
use serde_json::{json, Value};

fn input(value: Value) -> Option<Placement> {
    Some(serde_json::from_value(value).unwrap())
}
fn copy() -> Value {
    let mut s = parent_child();
    let id = s.samples[0].id.clone();
    s.replace_post_gain(&id, Some(vec![1.25, 1.])).unwrap();
    s.export_template(json!({"sample_id":id})).unwrap()
}
fn layout() -> Value {
    json!({"parent_id":null,"paths":[[],[]],"planned":[
        {"id":"slot-a","name":"Ctrl","location":{"plate":"Run","well":"B2"},"specimen_name":"New"},
        {"id":"slot-b","name":"Case","location":{"plate":"Run","well":"A1"},"specimen_name":"New"}
    ]})
}
fn history(s: &Session) -> String {
    format!(
        "{:?}",
        (
            &s.compensation_history,
            &s.compensation_future,
            &s.edit_history,
            &s.edit_future,
            &s.edit_window_history,
            &s.edit_window_future,
            s.edit_sequence
        )
    )
}
fn reject(s: &mut Session, plan: Value, last: Dataset) -> String {
    let state = serde_json::to_value(&s).unwrap();
    let before = history(s);
    let error = s
        .import_with_placement(vec![dataset(85), last], input(plan))
        .unwrap_err();
    assert_eq!(state, serde_json::to_value(&s).unwrap());
    assert_eq!(history(s), before);
    error
}

#[test]
fn reservation_maps_by_order_preserves_file_data_and_compensation_and_reopens() {
    let mut s = Session::default();
    let mut files = vec![dataset(150), dataset(110)];
    files[0].name = "raw.fcs".into();
    files[0]
        .metadata
        .insert("$SPILLOVER".into(), "2,FITC-A,PE-A,1,0.1,0.2,1".into());
    files[0]
        .metadata
        .insert("Original".into(), "untouched".into());
    files[1].channels[0].label = "No template".into();
    let mut reference = Session::default();
    reference.import_fcs_batch(files.clone()).unwrap();
    assert!(reference.samples[0].compensation_state.is_some());
    let mut p = layout();
    p["planned"][0]["template"] = copy();
    let view = s.import_with_placement(files.clone(), input(p)).unwrap();
    assert_eq!(view["active_id"], s.samples[1].id);
    let h = s.experiment_hierarchy.as_ref().unwrap();
    assert_eq!(h.nodes.len(), 1);
    let node = &h.nodes[0];
    assert_eq!(node.name, "New");
    for (i, sample) in s.samples.iter().enumerate() {
        assert_eq!(node.sample_ids[i], sample.id);
        assert!(sample.id.starts_with('s') && !sample.id.starts_with("slot"));
        assert_eq!(sample.original.columns, files[i].columns);
        assert_eq!(sample.original.metadata, files[i].metadata);
        assert_eq!(sample.original.channels, files[i].channels);
        assert_eq!(
            sample.compensation_state,
            reference.samples[i].compensation_state
        );
    }
    assert_eq!(s.samples[0].display_name.as_deref(), Some("Ctrl"));
    assert_eq!(s.samples[0].original.name, "raw.fcs");
    assert_eq!(view["samples"][0]["location"]["well"], "B2");
    assert_eq!(view["samples"][1]["location"]["well"], "A1");
    assert_eq!(s.samples[0].post_gain, Some(vec![1.25, 1.]));
    assert_eq!(s.samples[0].gates.len(), 2);
    assert!(s.samples[1].gates.is_empty());
    assert!(s.edit_history.is_empty() && s.compensation_history.is_empty());
    let mut restored = Session::default();
    restored
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(restored.experiment_hierarchy, s.experiment_hierarchy);
    assert_eq!(
        restored.samples[0].manual_location,
        s.samples[0].manual_location
    );
    assert_eq!(restored.samples[0].gates, s.samples[0].gates);
}
#[test]
fn incompatible_last_template_never_changes_original_session_or_undo_branches() {
    let mut s = parent_child();
    s.dispatch("undo_edit", json!({})).unwrap();
    let mut p = layout();
    for slot in p["planned"].as_array_mut().unwrap() {
        slot["template"] = copy();
    }
    let mut different = dataset(88);
    different.channels[0].label = "different".into();
    assert!(reject(&mut s, p.clone(), different).starts_with("A1 · Marker labels differ"));
    let mut missing = dataset(88);
    missing.channels[1].name = "different".into();
    assert!(reject(&mut s, p.clone(), missing).starts_with("A1 · Missing target channel"));
    let mut bad_gain = dataset(88);
    bad_gain.columns[0][7] = f32::MAX;
    assert!(reject(&mut s, p.clone(), bad_gain).contains("precision range"));
    p["planned"][1]["template"]["version"] = json!(3);
    p["planned"][1]["template"]["keywords"] = json!({"Site":"a"});
    assert!(reject(&mut s, p, dataset(98)).contains("without keywords"));
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.samples[0].gates.len(), 2);
}

#[test]
fn rejects_duplicate_reserved_ids_names_wells_stale_destinations_and_locked_plates() {
    let mut s = Session::default();
    let mut d = dataset(75);
    d.metadata.insert("PLATEID".into(), "Run".into());
    d.metadata.insert("WELLID".into(), "A3".into());
    s.import_with_placement(vec![d], input(json!({"paths":[[]],"specimen_name":"Old"})))
        .unwrap();
    for (field, bad) in [
        ("id", json!("")),
        ("id", json!("slot-a")),
        ("id", json!(s.samples[0].id)),
        ("name", json!("cTrL")),
        ("location", json!({"plate":"Run","well":"B2"})),
        ("location", json!({"plate":"Run","well":"A3"})),
        ("location", json!({"plate":"Run","well":"A25"})),
        ("specimen_id", json!("stale")),
        ("specimen_name", json!("old")),
        ("specimen_name", json!("NEW")),
        ("specimen_name", Value::Null),
    ] {
        let mut p = layout();
        if field == "specimen_id" {
            p["planned"][1]
                .as_object_mut()
                .unwrap()
                .remove("specimen_name");
        }
        p["planned"][1][field] = bad;
        reject(&mut s, p, dataset(95));
    }
    for (key, val) in [
        ("paths", json!([["folder"], []])),
        ("paths", json!([[]])),
        ("parent_id", json!("root")),
        ("specimen_id", json!("old")),
        ("planned", json!([])),
    ] {
        let mut p = layout();
        p[key] = val;
        reject(&mut s, p, dataset(81));
    }
    assert!(serde_json::from_value::<Placement>(json!({"paths":[[]],"planned":null})).is_err());
    let mut ncf = dataset(55);
    for key in ["FLOWFORGE_NCF_SD", "FLOWFORGE_NCF_SC", "FLOWFORGE_INPUT"] {
        ncf.metadata.insert(key.into(), "1".into());
    }
    assert_eq!(reject(&mut s, layout(), ncf), "Source plate is read-only");
}

#[test]
fn explicit_and_implicit_existing_specimen_receive_new_samples_under_stable_ids() {
    for explicit in [false, true] {
        let mut s = Session::default();
        if explicit {
            s.import_with_placement(
                vec![dataset(80)],
                input(json!({"paths":[[]],"specimen_name":"Old"})),
            )
            .unwrap();
        } else {
            s.add_dataset(dataset(80)).unwrap();
        }
        let h = s.resolved_experiment_hierarchy();
        let id = &h.specimen_for(&s.samples[0].id).unwrap().id;
        let mut p = layout();
        p["planned"][0]
            .as_object_mut()
            .unwrap()
            .remove("specimen_name");
        p["planned"][0]["specimen_id"] = json!(id);
        p["planned"][0]["name"] = json!("A12.fcs");
        reject(&mut s, p.clone(), dataset(101));
        p["planned"][0]["name"] = json!("Case");
        s.import_with_placement(vec![dataset(90), dataset(101)], input(p))
            .unwrap();
        let h = s.experiment_hierarchy.as_ref().unwrap();
        assert_eq!(&h.specimen_for(&s.samples[1].id).unwrap().id, id);
        assert_ne!(&h.specimen_for(&s.samples[2].id).unwrap().id, id);
        let mut restored = Session::default();
        restored
            .import_project(&s.export_project().unwrap())
            .unwrap();
    }
}

#[test]
fn old_organization_undo_and_redo_never_relocate_planned_tubes() {
    let mut s = Session::default();
    s.import_with_placement(
        vec![dataset(80)],
        input(json!({"paths":[[]],"specimen_name":"Old"})),
    )
    .unwrap();
    s.organize_samples(json!({"rows":[{"sample_id":s.samples[0].id,"new_specimen":"Moved"}]}))
        .unwrap();
    let old_count = s.compensation_history.len();
    let mut invalid = layout();
    invalid["planned"][1]["template"] = json!({});
    reject(&mut s, invalid, dataset(80));
    s.import_with_placement(vec![dataset(90), dataset(95)], input(layout()))
        .unwrap();
    assert_eq!(s.compensation_history.len(), old_count);
    for (undo, expected) in [(true, "Old"), (false, "Moved")] {
        s.navigate_compensation_transaction(undo).unwrap();
        let h = s.experiment_hierarchy.as_ref().unwrap();
        assert_eq!(h.specimen_for(&s.samples[0].id).unwrap().name, expected);
        for i in [1, 2] {
            assert_eq!(h.specimen_for(&s.samples[i].id).unwrap().name, "New");
            assert!(s.samples[i].manual_location.is_some());
        }
    }
}

#[test]
fn existing_control_specimens_are_never_filled() {
    let mut s = Session::default();
    s.add_dataset(dataset(80)).unwrap();
    s.samples[0].compensation_control = true;
    let h = s.resolved_experiment_hierarchy();
    let id = &h.specimen_for(&s.samples[0].id).unwrap().id;
    let mut p = layout();
    p["planned"][1]
        .as_object_mut()
        .unwrap()
        .remove("specimen_name");
    p["planned"][1]["specimen_id"] = json!(id);
    assert!(reject(&mut s, p, dataset(80)).contains("non-control specimen"));
}

fn tree_slot() -> Value {
    json!({"id":"tree-id","name":"Blank","specimen_name":"Specimen","unplaced":true})
}
fn one(slot: Value) -> Option<Placement> {
    input(json!({"paths":[[]],"planned":[slot]}))
}
fn export_readback(s: &Session, include: bool) -> Dataset {
    let sample = s.samples.last().unwrap();
    let bytes = s
        .export_event_selection(json!({
            "sample_id":sample.id, "gate_id":null, "raw":true, "format":"fcs31", "range":"default",
            "expected_count":sample.original.events(), "aliases":false, "include_keywords":include,
        }))
        .unwrap();
    crate::fcs::parse_fcs(&bytes, "again.fcs").unwrap()
}

#[test]
fn unplaced_import_overrides_only_inferred_well_and_survives_remap_and_reopen() {
    let mut s = Session::default();
    let mut d = dataset(88);
    d.metadata.insert("PLATEID".into(), "Run".into());
    d.metadata.insert("WELLID".into(), "A3".into());
    s.import_with_placement(vec![d.clone()], one(tree_slot()))
        .unwrap();
    assert!(s.samples[0].location().is_none());
    assert!(s.samples[0].annotations.is_none());
    assert_eq!(s.samples[0].original.metadata, d.metadata);
    let saved = s.export_project().unwrap();
    let mut project: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(project["version"], 78);
    let mut loaded = Session::default();
    loaded.import_project(&saved).unwrap();
    assert!(loaded.samples[0].location().is_none());
    let id = loaded.samples[0].id.clone();
    loaded
        .map_well(json!({"sample_id":id,"location":{"plate":"Run","well":"C5"}}))
        .unwrap();
    assert_eq!(loaded.samples[0].location().unwrap().well(), "C5");
    loaded
        .map_well(json!({"sample_id":id,"location":null}))
        .unwrap();
    assert!(loaded.samples[0].location().is_none());
    project["version"] = json!(77);
    assert!(loaded.import_project(&project.to_string()).is_err());
    let mut ordinary = Session::default();
    ordinary
        .import_with_placement(vec![dataset(84)], one(tree_slot()))
        .unwrap();
    let old: Value = serde_json::from_str(&ordinary.export_project().unwrap()).unwrap();
    assert!(old["version"].as_u64().unwrap() < 78);
}

#[test]
fn tree_and_plate_slots_sharing_names_under_separate_groups_stay_distinct() {
    let mut s = Session::default();
    s.import_with_placement(
        vec![dataset(80), dataset(90)],
        input(json!({"paths":[["Alpha","A"],["Beta","B"]]})),
    )
    .unwrap();
    let h = s.experiment_hierarchy.as_ref().unwrap();
    let group = |name: &str| h.nodes.iter().find(|n| n.name == name).unwrap().id.clone();
    let (a, b) = (group("Alpha"), group("Beta"));
    let plan = json!({"paths":[[],[],[]],"planned":[
        {"name":"A","id":"t1","unplaced":true,"specimen_name":"New","parent_id":a},
        {"name":"A","id":"t2","unplaced":true,"specimen_name":"New","parent_id":b},
        {"name":"B","id":"t3","location":{"plate":"Run","well":"A1"},"specimen_name":"New","parent_id":a}
    ]});
    s.import_with_placement(vec![dataset(89); 3], input(plan))
        .unwrap();
    let h = s.experiment_hierarchy.as_ref().unwrap();
    let node = |i: usize| h.specimen_for(&s.samples[i].id).unwrap();
    assert_eq!(node(2).parent_id.as_ref(), Some(&a));
    assert_eq!(node(3).parent_id.as_ref(), Some(&b));
    assert_eq!(node(2).id, node(4).id);
    assert!(s.samples[2].location().is_none());
    assert_eq!(s.samples[4].location().unwrap().well(), "A1");
}

#[test]
fn imported_user_fields_keep_both_values_after_project_and_fcs_round_trip() {
    let mut s = Session::default();
    let mut slot = tree_slot();
    slot["keywords"] = json!({"ADT":"planned","Adt(2)":"reserved","Site":"West"});
    let mut file = dataset(96);
    for (k, v) in [
        ("ADT", "source"),
        ("ADT(1)", "from-file"),
        ("GroupName", "Alpha"),
        ("$CYT", "instrument"),
        ("P1B", "32"),
        ("TOKEN", "private"),
        ("WELLID", "A9"),
    ] {
        file.metadata.insert(k.into(), v.into());
    }
    s.import_with_placement(vec![file.clone()], one(slot))
        .unwrap();
    let kw = &s.samples[0].annotations.as_ref().unwrap().keywords;
    assert_eq!(kw.len(), 6);
    assert_eq!(kw["ADT"], "planned");
    assert_eq!(kw["ADT(3)"], "source");
    assert_eq!(kw["ADT(1)"], "from-file");
    assert_eq!(s.samples[0].original.metadata, file.metadata);
    let saved = s.export_project().unwrap();
    let mut project: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(project["version"], 78);
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    let raw = export_readback(&reopened, false);
    assert_eq!(raw.metadata["ADT"], "source");
    assert!(!raw.metadata.contains_key("ADT(3)"));
    let out = export_readback(&reopened, true);
    assert_eq!(file.columns, out.columns);
    for (k, v) in kw {
        assert_eq!(out.metadata.get(k), Some(v));
    }
    assert_eq!(out.metadata["$CYT"], "instrument");
    assert_eq!(out.metadata["WELLID"], "A9");
    assert_eq!(
        out.metadata
            .keys()
            .filter(|k| k.to_uppercase().starts_with("ADT"))
            .count(),
        4
    );
    assert!(!out.metadata.contains_key("GroupName(1)"));
    for bad in [
        json!({"ADT":"ADT(1)"}),
        json!({"$CYT":"$CYT(1)"}),
        json!({"ADT":"P1G"}),
        json!({"missing":"missing(1)"}),
    ] {
        project["session"]["samples"][0]["imported_keyword_aliases"] = bad;
        assert!(Session::default()
            .import_project(&project.to_string())
            .is_err());
    }
}

#[test]
fn late_invalid_or_excess_working_keywords_reject_entire_batch() {
    let mut s = parent_child();
    s.dispatch("undo_edit", json!({})).unwrap();
    for key in [
        "$P1N",
        "P4G",
        "WELLID",
        "plate_id",
        "SPILLOVER",
        "FLOWFORGE_TEST",
        "DATE",
    ] {
        let mut p = layout();
        p["planned"][1]["keywords"] = json!({(key):"not allowed"});
        reject(&mut s, p, dataset(89));
    }
    let mut p = layout();
    let mut many = dataset(90);
    many.metadata = (0..128)
        .map(|i| (format!("Custom{i}"), i.to_string()))
        .collect();
    p["planned"][1]["keywords"] = json!({"New":"extra"});
    assert!(reject(&mut s, p.clone(), many).contains("too many keywords"));
    p["planned"][1]["keywords"] = json!({"key":"value","KEY":"value"});
    reject(&mut s, p, dataset(80));
    for fields in [
        json!({"unplaced":true}),
        json!({"unplaced":false}),
        json!({"parent_id":"absent"}),
    ] {
        let mut p = layout();
        p["planned"][1]
            .as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        reject(&mut s, p, dataset(80));
    }
    let mut p = layout();
    p["planned"][1].as_object_mut().unwrap().remove("location");
    reject(&mut s, p.clone(), dataset(80));
    p["planned"][1]["unplaced"] = json!(true);
    p["planned"][1]["location"] = Value::Null;
    assert!(serde_json::from_value::<Placement>(p).is_err());
    s.dispatch("redo_edit", json!({})).unwrap();
}

#[test]
fn pasted_file_ignores_source_edits_but_installs_destination_analysis() {
    let mut s = parent_child();
    let id = s.samples[0].id.clone();
    s.replace_post_gain(&id, Some(vec![2., 1.])).unwrap();
    s.samples[0].annotations = Some(crate::annotations::Annotations {
        note: "not copied".into(),
        keywords: [("ADT".into(), "edited".into())].into(),
        ..Default::default()
    });
    s.samples[0]
        .original
        .metadata
        .insert("ADT".into(), "acquired".into());
    let mut source = serde_json::to_value(&s.samples[0]).unwrap();
    // Projecting an implicit hierarchy materializes the stable scope key.
    source["compensation_group"] = json!(s.resolved_experiment_hierarchy().scope_key(&id));
    let mut slot = tree_slot();
    slot["keywords"] = json!({"ADT":"planned"});
    let v = s
        .dispatch("paste_sample_events", json!({"source_id":id,"slot":slot}))
        .unwrap();
    let target = &s.samples[1];
    assert_eq!(v["active_id"], target.id);
    assert_ne!(id, target.id);
    assert_ne!(slot["id"], target.id);
    assert_eq!(target.original.columns, s.samples[0].original.columns);
    assert!(target.gates.is_empty() && target.post_gain.is_none());
    assert_eq!(target.plots.len(), 1);
    let notes = target.annotations.as_ref().unwrap();
    assert!(notes.note.is_empty());
    assert_eq!(notes.keywords["ADT"], "planned");
    assert_eq!(notes.keywords["ADT(1)"], "acquired");
    assert_eq!(source, serde_json::to_value(&s.samples[0]).unwrap());
    let existing = &s
        .experiment_hierarchy
        .as_ref()
        .unwrap()
        .specimen_for(&target.id)
        .unwrap()
        .id;
    let slot = json!({"id":"plate","name":"Dest","specimen_id":existing,"location":{"plate":"Run","well":"B5"},"template":copy()});
    s.dispatch("paste_sample_events", json!({"source_id":id,"slot":slot}))
        .unwrap();
    assert_eq!(s.samples[2].post_gain, Some(vec![1.25, 1.]));
    assert_eq!(s.samples[2].gates.len(), 2);
    assert_eq!(s.samples[2].location().unwrap().well(), "B5");
    assert_ne!(s.samples[2].gates[0].id, s.samples[0].gates[0].id);
    s.dispatch("select_sample", json!({"id":id})).unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.samples[0].gates.len(), 1);
    assert_eq!(s.samples[2].gates.len(), 2);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.samples[0].gates.len(), 2);
}

#[test]
fn paste_errors_preserve_all_history_and_never_replace_a_filled_sample() {
    let mut base = parent_child();
    base.dispatch("undo_edit", json!({})).unwrap();
    for kind in [
        "absent",
        "control",
        "spectrum",
        "fixed",
        "legacy",
        "duplicate",
        "template",
        "parent",
        "occupied",
    ] {
        let mut s = base.clone();
        let mut id = s.samples[0].id.clone();
        let mut slot = tree_slot();
        match kind {
            "absent" => id = "missing".into(),
            "control" => s.samples[0].compensation_control = true,
            "spectrum" => {
                s.samples[0].declared_spectral_channels = s.samples[0].original.channels.clone()
            }
            "fixed" => {
                for key in ["FLOWFORGE_NCF_SD", "FLOWFORGE_NCF_SC", "FLOWFORGE_INPUT"] {
                    s.samples[0]
                        .original
                        .metadata
                        .insert(key.into(), "1".into());
                }
            }
            "legacy" => s.samples[0].legacy_working = true,
            "duplicate" => slot["id"] = json!(id),
            "template" => slot["template"] = json!({"invalid":true}),
            "parent" => {
                let h = s.resolved_experiment_hierarchy();
                slot["parent_id"] = json!(h.specimen_for(&id).unwrap().id);
            }
            _ => {
                slot = layout()["planned"][0].clone();
                s.map_well(json!({"sample_id":id,"location":slot["location"]}))
                    .unwrap();
            }
        }
        let before = (s.export_project().unwrap(), history(&s));
        assert!(
            s.dispatch("paste_sample_events", json!({"source_id":id,"slot":slot}))
                .is_err(),
            "{kind}"
        );
        assert_eq!(before, (s.export_project().unwrap(), history(&s)));
    }
}

#[test]
fn paste_rebuilds_file_compensation_even_when_source_has_been_reset() {
    let mut s = Session::default();
    let mut d = dataset(100);
    d.metadata
        .insert("$SPILLOVER".into(), "2,FITC-A,PE-A,1,0.1,0.2,1".into());
    let bytes = crate::fcs::write_fcs(&d, None).unwrap();
    s.import_fcs("ordinary.fcs", &bytes).unwrap();
    let model = s.samples[0].compensation_state.clone();
    assert!(model.is_some());
    s.dispatch("reset_compensation", json!({})).unwrap();
    assert!(s.samples[0].compensation_state.is_none());
    let source = s.samples[0].id.clone();
    s.dispatch(
        "paste_sample_events",
        json!({"source_id":source,"slot":tree_slot()}),
    )
    .unwrap();
    assert_eq!(s.samples[1].compensation_state, model);
    assert!(s.samples[0].compensation_state.is_none());
    assert_eq!(
        s.samples[0].original.metadata,
        s.samples[1].original.metadata
    );
    assert_eq!(s.samples[0].original.columns, s.samples[1].original.columns);
    s.dispatch("select_sample", json!({"id":source})).unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.samples[0].compensation_state, model);
    assert_eq!(s.samples[1].compensation_state, model);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert!(s.samples[0].compensation_state.is_none());
    assert_eq!(s.samples[1].compensation_state, model);
    let saved = s.export_project().unwrap();
    let mut loaded = Session::default();
    loaded.import_project(&saved).unwrap();
    assert_eq!(loaded.export_project().unwrap(), saved);
}

#[test]
fn ordinary_native_acquisition_tags_and_noneditable_fields_survive_without_becoming_working_fields()
{
    let mut s = Session::default();
    let mut d = dataset(70);
    d.metadata.insert("#NCStatusLaser1".into(), "True".into());
    d.metadata
        .insert("VendorConfiguration".into(), "x".repeat(2000));
    d.metadata.insert("x".repeat(88), "long name".into());
    d.metadata.insert("trailing space ".into(), "v".into());
    d.metadata.insert("SampleType".into(), "A".into());
    let bytes = crate::fcs::write_fcs(&d, None).unwrap();
    s.import_fcs("ordinary.fcs", &bytes).unwrap();
    assert!(s.samples[0].native_acquisition.is_some());
    let id = &s.samples[0].id;
    s.dispatch(
        "paste_sample_events",
        json!({"source_id":id,"slot":tree_slot()}),
    )
    .unwrap();
    assert_eq!(
        s.samples[1].original.metadata,
        s.samples[0].original.metadata
    );
    assert_eq!(
        s.samples[1].annotations.as_ref().unwrap().keywords,
        [("SampleType".into(), "A".into())].into()
    );
    let out = export_readback(&s, true);
    for (k, v) in d.metadata {
        assert_eq!(out.metadata.get(&k), Some(&v));
    }
}

#[test]
fn spectral_or_ncf_markers_protect_sources_even_without_a_loaded_model() {
    for key in [
        "FLOWFORGE_NCF_SD",
        "#NCSpectra",
        "$NCUnmixMethod",
        "SPECTRALMATRIX",
        "UnmixingMatrix",
    ] {
        let mut s = Session::default();
        let mut d = dataset(70);
        d.metadata.insert(key.into(), "2".into());
        s.add_dataset(d).unwrap();
        let source = &s.samples[0].id;
        assert!(
            s.dispatch(
                "paste_sample_events",
                json!({"source_id":source,"slot":tree_slot()})
            )
            .is_err(),
            "{key}"
        );
        assert_eq!(s.samples.len(), 1);
    }
}
