use crate::{
    compensation_transfer::tests::{file, set, setup, state},
    fcs,
    model::Dataset,
    organization::Placement,
    session::Session,
};
use serde_json::{json, Value};

fn plan(v: Value) -> Option<Placement> {
    Some(serde_json::from_value(v).unwrap())
}

fn published() -> (Session, String, String, String) {
    let mut s = setup(false);
    s.commit_hierarchy(s.resolved_experiment_hierarchy(), &[])
        .unwrap();
    let source = s.samples[0].id.clone();
    let old = s.samples[1].id.clone();
    s.dispatch("set_compensation_control", json!({"source_id":source}))
        .unwrap();
    s.dispatch(
        "set_compensation_scope",
        json!({"source_id":source,"enabled":true}),
    )
    .unwrap();
    s.dispatch("unlink_compensation", json!({"target_ids":[old]}))
        .unwrap();
    s.dispatch("select_sample", json!({"id":old})).unwrap();
    let h = s.experiment_hierarchy.as_ref().unwrap();
    let specimen = h.specimen_for(&old).unwrap();
    let (node, group) = (specimen.id.clone(), specimen.parent_id.clone().unwrap());
    (s, source, node, group)
}

fn fcs_bytes(name: &str) -> Vec<u8> {
    fcs::write_fcs(&file(name, 3), None).unwrap()
}

fn voltage(data: &mut Dataset, v: &str) {
    data.metadata
        .insert("$P1N".into(), data.channels[0].name.clone());
    data.metadata.insert("$P1V".into(), v.into());
}

#[test]
fn import_is_independent_from_its_link_and_follows_later_source_edits_after_reopen() {
    let (mut s, source, node, _) = published();
    let bytes = fcs_bytes("sample");
    let history = s.compensation_history.len();
    let view = s.import_fcs("sample", &bytes).unwrap();
    let id = s.active_id.clone().unwrap();
    assert_eq!(
        view["compensation_inheritance"],
        json!([{
            "sample_id":id,"source_id":source,"status":"linked","unknown":true,"reason":null
        }])
    );
    assert_eq!(view["can_undo_inheritance"], true);
    assert_eq!(s.compensation_history.len(), history + 1);
    assert!(s.samples[1].compensation_source_id.is_none());
    assert_eq!(s.samples[3].original.columns, file("sample", 3).columns);
    let saved = s.export_project().unwrap();
    assert!(!saved.contains("compensation_inheritance"));
    assert!(s.view().unwrap().get("can_undo_inheritance").is_none());
    s.navigate_compensation_transaction(true).unwrap();
    assert_eq!(s.samples.len(), 4);
    assert!(s.samples[3].compensation_source_id.is_none());
    assert!(s.samples[3].compensation_state.is_none());
    assert_eq!(
        s.experiment_hierarchy
            .as_ref()
            .unwrap()
            .specimen_for(&id)
            .unwrap()
            .id,
        node
    );
    s.navigate_compensation_transaction(false).unwrap();
    assert_eq!(saved, s.export_project().unwrap());
    let mut restored = Session::default();
    restored.import_project(&saved).unwrap();
    set(&mut restored, 0, &[0, 1], 37.);
    assert_eq!(
        restored.samples[3]
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.37
    );
    assert_eq!(
        restored.samples[1]
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.25
    );
    restored.validate_compensation_links().unwrap();
}

#[test]
fn final_folder_or_specimen_controls_membership_and_link_undo_keeps_the_destination() {
    let (mut s, source, node, group) = published();
    let outside = s
        .import_with_placement(vec![file("outside", 3)], plan(json!({"paths":[[]]})))
        .unwrap();
    assert!(outside.get("compensation_inheritance").is_none());
    let target = s
        .import_with_placement(
            vec![file("in-one", 3), file("in-two", 3)],
            plan(json!({"parent_id":group,"paths":[["T","A"],["T","B"]]})),
        )
        .unwrap();
    assert_eq!(
        target["compensation_inheritance"].as_array().unwrap().len(),
        2
    );
    let saved = s.export_project().unwrap();
    let layout = s.experiment_hierarchy.clone();
    for sample in &s.samples[4..] {
        assert_eq!(
            sample.compensation_source_id.as_deref(),
            Some(source.as_str())
        );
    }
    s.navigate_compensation_transaction(true).unwrap();
    assert_eq!(s.experiment_hierarchy, layout);
    assert!(s.samples[4..]
        .iter()
        .all(|p| p.compensation_state.is_none()));
    s.navigate_compensation_transaction(false).unwrap();
    assert_eq!(s.export_project().unwrap(), saved);
    let v = s
        .import_with_placement(
            vec![file("fixed", 3)],
            plan(json!({"paths":[[]],"specimen_id":node})),
        )
        .unwrap();
    assert_eq!(v["compensation_inheritance"][0]["source_id"], source);
    assert!(s.samples[3].compensation_source_id.is_none());
}

#[test]
fn ineligible_files_are_retained_and_only_compatible_new_rows_link() {
    let (mut s, source, _, _) = published();
    voltage(&mut s.samples[0].original, "420");
    let mut wrong_gain = file("gain", 3);
    voltage(&mut wrong_gain, "465");
    let mut matrix = file("matrix", 3);
    matrix
        .metadata
        .insert("$SPILLOVER".into(), "2,FL1-A,FL2-A,1,0.1,0.2,1".into());
    let embedded = crate::fcs_compensation::inspect(&matrix).model.unwrap();
    let mut spectral = file("spectral", 3);
    spectral
        .metadata
        .insert("#NCSpectra".into(), "metadata".into());
    let mut mixed = file("mixed", 3);
    mixed
        .metadata
        .insert("FLOWFORGE_MERGE_INFO".into(), "{}".into());
    let mut ncf = file("ncf", 3);
    ncf.metadata
        .insert("$FLOWFORGE_NCF_SNAPSHOT".into(), "{}".into());
    let mut channel = file("channel", 3);
    channel.channels[0].name = "missing".into();
    let mut valid = file("good", 3);
    valid.channels.reverse();
    valid.columns.reverse();
    let files = vec![wrong_gain, matrix, spectral, mixed, ncf, channel, valid];
    let received = s.import_fcs_batch(files.clone()).unwrap();
    let rows = received["compensation_inheritance"].as_array().unwrap();
    assert_eq!(rows.len(), files.len());
    for (i, reason) in [
        "gain",
        "matrix",
        "unsupported",
        "mixed",
        "unsupported",
        "channel",
    ]
    .iter()
    .enumerate()
    {
        assert_eq!(rows[i]["status"], "review");
        assert_eq!(rows[i]["reason"], *reason);
        assert!(s.samples[3 + i].compensation_source_id.is_none());
    }
    assert_eq!(rows[6]["status"], "linked");
    assert_eq!(s.samples[9].compensation_source_id.as_ref(), Some(&source));
    assert_eq!(s.samples[4].compensation_state.as_ref(), Some(&embedded));
    for (sample, data) in s.samples[3..].iter().zip(files) {
        assert_eq!(sample.original.columns, data.columns);
    }
    s.navigate_compensation_transaction(true).unwrap();
    assert_eq!(s.samples[4].compensation_state.as_ref(), Some(&embedded));
    assert!(s.samples[3..]
        .iter()
        .all(|p| p.compensation_source_id.is_none()));
}

#[test]
fn no_implicit_projection_registration_or_opt_out_can_trigger_inheritance() {
    let mut legacy = setup(true);
    let legacy_v = legacy.import_fcs_batch(vec![file("implicit", 3)]).unwrap();
    assert!(legacy_v.get("compensation_inheritance").is_none());
    let h = legacy.resolved_experiment_hierarchy();
    let dest = h.specimen_for(&legacy.samples[1].id).unwrap();
    let v = legacy
        .import_with_placement(
            vec![file("newly explicit", 3)],
            plan(json!({"paths":[[]],"specimen_id":dest.id})),
        )
        .unwrap();
    assert!(v.get("compensation_inheritance").is_none());
    let (mut s, source, node, _) = published();
    let controls = s.import_control_fcs(vec![file("control", 3)]).unwrap();
    assert!(controls.get("compensation_inheritance").is_none());
    let restricted = s
        .import_with_placement(
            vec![file("skipped", 3)],
            plan(json!({"skip_inheritance":true,"paths":[[]],"specimen_id":node})),
        )
        .unwrap();
    assert!(restricted.get("compensation_inheritance").is_none());
    s.dispatch(
        "set_compensation_scope",
        json!({"source_id":source,"enabled":false}),
    )
    .unwrap();
    let off = s.import_fcs_batch(vec![file("off", 3)]).unwrap();
    assert!(off.get("compensation_inheritance").is_none());
    assert!(s.samples[3..]
        .iter()
        .all(|p| p.compensation_state.is_none()));
}

#[test]
fn planned_imports_and_pasted_events_preserve_placement_undo_and_rollback() {
    let (mut s, source, node, _) = published();
    let old = s.samples[1].id.clone();
    let first = json!({"name":"new tube","specimen_id":node,"id":"a","location":{"plate":"P","well":"A1"},"keywords":{"ID":"value"}});
    let mut last = json!({"name":"next","specimen_id":node,"id":"b","unplaced":true,"template":{"format":"invalid"}});
    let before = state(&s);
    assert!(s
        .import_with_placement(
            vec![file("1", 3), file("2", 3)],
            plan(json!({"paths":[[],[]],"planned":[first,last]}))
        )
        .is_err());
    assert_eq!(before, state(&s));
    last.as_object_mut().unwrap().remove("template");
    let r = s
        .import_with_placement(
            vec![file("1", 3), file("2", 3)],
            plan(json!({"paths":[[],[]],"planned":[first,last]})),
        )
        .unwrap();
    assert_eq!(r["compensation_inheritance"].as_array().unwrap().len(), 2);
    let saved = s.export_project().unwrap();
    s.navigate_compensation_transaction(true).unwrap();
    assert_eq!(s.samples[3].manual_location.as_ref().unwrap().well(), "A1");
    assert_eq!(s.samples[3].display_name.as_deref(), Some("new tube"));
    assert!(s.samples[3].compensation_state.is_none());
    s.navigate_compensation_transaction(false).unwrap();
    assert_eq!(saved, s.export_project().unwrap());
    for skip in [false, true] {
        let v=s.dispatch("paste_sample_events",json!({"slot":{"id":"p","unplaced":true,
            "name":format!("pasted {skip}"),"specimen_id":node},"source_id":old,"skip_inheritance":skip})).unwrap();
        let sample = s.samples.last().unwrap();
        assert_eq!(sample.original.columns, s.samples[1].original.columns);
        if skip {
            assert!(sample.compensation_state.is_none());
            assert!(v.get("compensation_inheritance").is_none());
        } else {
            assert_eq!(v["compensation_inheritance"][0]["source_id"], source);
            assert_eq!(sample.compensation_source_id.as_ref(), Some(&source));
        }
    }
}

#[test]
fn one_plate_can_inherit_two_disjoint_groups_in_one_reversible_batch() {
    let (mut s, a, specimen, _) = published();
    let view = s
        .dispatch(
            "create_experiment_node",
            json!({"kind":"group","parent_id":null,"name":"Sibling"}),
        )
        .unwrap();
    let group = &view["experiment_hierarchy"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"] == "Sibling")
        .unwrap()["id"];
    s.import_with_placement(
        vec![file("source b", 3)],
        plan(json!({"paths":[[]],"parent_id":group})),
    )
    .unwrap();
    let b = s.samples[3].id.clone();
    set(&mut s, 3, &[0, 1], 11.);
    s.dispatch("set_compensation_control", json!({"source_id":b}))
        .unwrap();
    s.dispatch(
        "set_compensation_scope",
        json!({"source_id":b,"enabled":true}),
    )
    .unwrap();
    let v=s.import_with_placement(vec![file("a",3),file("b",3)],plan(json!({"paths":[[],[]],"planned":[
        {"id":"alpha","name":"alpha","specimen_id":specimen,"location":{"plate":"plate","well":"B7"}},
        {"id":"beta","name":"beta","specimen_name":"Sibling tubes","parent_id":group,"location":{"plate":"plate","well":"B8"}}
    ]}))).unwrap();
    assert_eq!(v["compensation_inheritance"][0]["source_id"], a);
    assert_eq!(v["compensation_inheritance"][1]["source_id"], b);
    assert_eq!(
        s.samples[4].compensation_state,
        s.samples[0].compensation_state
    );
    assert_eq!(
        s.samples[5].compensation_state,
        s.samples[3].compensation_state
    );
    let before = s.experiment_hierarchy.clone();
    s.navigate_compensation_transaction(true).unwrap();
    assert_eq!(s.experiment_hierarchy, before);
    assert!(s.samples[4..]
        .iter()
        .all(|t| t.compensation_state.is_none()));
    s.navigate_compensation_transaction(false).unwrap();
    s.validate_compensation_links().unwrap();
}

#[test]
fn planned_gain_survives_inheritance_and_is_recomputed_on_undo() {
    let (mut s, _, specimen, _) = published();
    let old = s.samples[1].id.clone();
    s.replace_post_gain(&old, Some(vec![1., 2., 1.])).unwrap();
    let template = s
        .dispatch("export_template", json!({"sample_id":old}))
        .unwrap();
    let v=s.import_with_placement(vec![file("with gain",3)],plan(json!({"paths":[[]],"planned":[
        {"id":"gain","name":"gain","specimen_id":specimen,"unplaced":true,"template":template}
    ]}))).unwrap();
    assert_eq!(v["can_undo_inheritance"], true);
    let linked = s.samples[3].data().columns.clone();
    assert_eq!(linked[1][0], 350.);
    s.navigate_compensation_transaction(true).unwrap();
    assert_eq!(s.samples[3].data().columns[1][0], 400.);
    assert_eq!(s.samples[3].post_gain, Some(vec![1., 2., 1.]));
    s.navigate_compensation_transaction(false).unwrap();
    assert_eq!(s.samples[3].data().columns, linked);
}

#[test]
fn late_apply_failure_keeps_every_import_independent_and_previous_links_unchanged() {
    let (mut s, source, _, _) = published();
    let mut invalid = file("invalid", 3);
    invalid.columns[0][1] = f32::INFINITY;
    let history = s.compensation_history.len();
    let v = s.import_fcs_batch(vec![file("ok", 3), invalid]).unwrap();
    assert_eq!(s.samples.len(), 5);
    assert_eq!(v["compensation_inheritance"][1]["reason"], "apply");
    assert_eq!(v["compensation_inheritance"][0]["status"], "review");
    assert!(v.get("can_undo_inheritance").is_none());
    assert_eq!(s.compensation_history.len(), history);
    assert!(s.samples[3..]
        .iter()
        .all(|t| t.compensation_state.is_none()));
    assert_eq!(s.samples[2].compensation_source_id.as_ref(), Some(&source));
}

#[test]
fn matching_embedded_operator_is_linked_but_undo_preserves_the_file_matrix() {
    let (mut s, source, _, _) = published();
    let mut data = file("spillover", 3);
    data.metadata
        .insert("$SPILLOVER".into(), "2,FL1-A,FL2-A,1,0.25,0,1".into());
    let original = crate::fcs_compensation::inspect(&data).model.unwrap();
    let bytes = fcs::write_fcs(&data, None).unwrap();
    let v = s.import_fcs("spillover", &bytes).unwrap();
    assert_eq!(v["compensation_inheritance"][0]["status"], "linked");
    assert_eq!(s.samples[3].compensation_source_id.as_ref(), Some(&source));
    s.navigate_compensation_transaction(true).unwrap();
    assert!(s.samples[3].compensation_source_id.is_none());
    assert_eq!(s.samples[3].compensation_state.as_ref(), Some(&original));
    assert_eq!(
        s.samples[3].original.metadata["$SPILLOVER"],
        data.metadata["$SPILLOVER"]
    );
}
