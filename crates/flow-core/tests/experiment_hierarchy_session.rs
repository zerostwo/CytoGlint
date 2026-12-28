//! Independent dispatch-level hierarchy/scientific-authority integration contracts.
use flow_core::{
    experiment_hierarchy::ControlBinding,
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

fn data(name: &str) -> Dataset {
    Dataset {
        name: name.into(),
        channels: ["FL1-A", "FL2-A"]
            .iter()
            .map(|n| Channel {
                name: (*n).into(),
                label: (*n).into(),
                range: 10000.,
            })
            .collect(),
        columns: vec![vec![100., 1000., -0.0], vec![30., 210., 7.]],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, cmd: &str, p: Value) -> Value {
    s.dispatch(cmd, p).unwrap()
}
fn quick(s: &mut Session, id: &str, percent: f64) {
    call(s, "select_sample", json!({"id":id}));
    call(
        s,
        "quick_compensate",
        json!({"source":0,"target":1,"percent":percent}),
    );
}
fn setup() -> (Session, Vec<String>) {
    let mut s = Session::default();
    let mut ids = vec![];
    for name in [
        "Control one",
        "Recipient one",
        "Recipient two",
        "Control candidate",
    ] {
        s.add_dataset(data(name)).unwrap();
        ids.push(s.active_id.clone().unwrap());
    }
    quick(&mut s, &ids[0], 20.);
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":ids[0]}),
    );
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":ids[0],"target_ids":[ids[1],ids[2]],"mode":"link"}),
    );
    (s, ids)
}
fn create(s: &mut Session, parent: Option<&str>, kind: &str, name: &str) -> String {
    let v = call(
        s,
        "create_experiment_node",
        json!({"parent_id":parent,"kind":kind,"name":name}),
    );
    v["experiment_hierarchy"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"] == name && n["parent_id"] == json!(parent))
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .into()
}
fn owner(s: &Session, id: &str) -> String {
    s.resolved_experiment_hierarchy()
        .nodes
        .iter()
        .find(|n| n.sample_ids.iter().any(|x| x == id))
        .unwrap()
        .id
        .clone()
}
fn parent(s: &Session, id: &str) -> Option<String> {
    s.resolved_experiment_hierarchy()
        .nodes
        .iter()
        .find(|n| n.id == id)
        .unwrap()
        .parent_id
        .clone()
}
fn node_move(s: &mut Session, id: &str, p: Option<&str>) {
    call(
        s,
        "move_experiment_node",
        json!({"node_id":id,"parent_id":p}),
    );
}
fn sample_move(s: &mut Session, id: &str, dest: &str) {
    call(
        s,
        "move_experiment_sample",
        json!({"sample_id":id,"specimen_id":dest}),
    );
}
fn source(s: &Session, id: &str) -> Option<String> {
    s.samples
        .iter()
        .find(|x| x.id == id)
        .unwrap()
        .compensation_source_id
        .clone()
}
fn enabled(s: &Session, id: &str) -> bool {
    s.resolved_experiment_hierarchy()
        .nodes
        .iter()
        .find(|n| matches!(&n.control,Some(ControlBinding::Ordinary{source_id}) if source_id==id))
        .unwrap()
        .scope_enabled
}
fn science(s: &Session) -> Value {
    json!(s.samples.iter().map(|sample|json!({"id":sample.id,"original":sample.original,"working":sample.working,"model":sample.compensation_state})).collect::<Vec<_>>())
}
fn raw(s: &Session) -> Value {
    json!(s
        .samples
        .iter()
        .map(|sample| &sample.original)
        .collect::<Vec<_>>())
}
fn state(s: &Session) -> Value {
    let p: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    json!({"hierarchy":p["session"]["experiment_hierarchy"],"samples":p["session"]["samples"]})
}
fn materialize(s: &mut Session) {
    call(
        s,
        "rename_experiment_node",
        json!({"name":"Organized experiment"}),
    );
}
fn publish(s: &mut Session, id: &str, value: bool) {
    call(
        s,
        "set_compensation_scope",
        json!({"source_id":id,"enabled":value}),
    );
}

#[test]
fn first_materialization_preserves_legacy_links_models_and_rename_history() {
    let (mut s, ids) = setup();
    let before = science(&s);
    assert!(s.experiment_hierarchy.is_none());
    materialize(&mut s);
    assert_eq!(science(&s), before);
    assert!(enabled(&s, &ids[0]));
    assert_eq!(source(&s, &ids[1]), Some(ids[0].clone()));
    let old = state(&s);
    let specimen = owner(&s, &ids[1]);
    call(
        &mut s,
        "rename_experiment_node",
        json!({"node_id":specimen,"name":"Renamed receiver specimen"}),
    );
    assert_eq!(science(&s), before);
    assert_eq!(source(&s, &ids[1]), Some(ids[0].clone()));
    let renamed = state(&s);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(state(&s), old);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(state(&s), renamed);
}

#[test]
fn sample_moves_preserve_same_scope_and_detach_across_scope_without_changing_values() {
    let (mut s, ids) = setup();
    materialize(&mut s);
    let p = parent(&s, &owner(&s, &ids[1]));
    let inside = create(
        &mut s,
        p.as_deref(),
        "specimen",
        "Other same-scope specimen",
    );
    let outside_group = create(&mut s, None, "group", "Outside");
    let outside = create(&mut s, Some(&outside_group), "specimen", "Outside samples");
    let values = science(&s);
    sample_move(&mut s, &ids[1], &inside);
    assert_eq!(source(&s, &ids[1]), Some(ids[0].clone()));
    assert_eq!(science(&s), values);
    let saved = state(&s);
    sample_move(&mut s, &ids[1], &outside);
    assert_eq!(source(&s, &ids[1]), None);
    assert_eq!(science(&s), values);
    let moved = state(&s);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(state(&s), saved);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(state(&s), moved);
}

#[test]
fn moving_a_group_preserves_internal_published_controller_and_its_receivers() {
    let (mut s, ids) = setup();
    materialize(&mut s);
    let group = parent(&s, &owner(&s, &ids[0])).unwrap();
    let destination = create(&mut s, None, "group", "Destination");
    let values = science(&s);
    node_move(&mut s, &group, Some(&destination));
    assert!(enabled(&s, &ids[0]));
    assert_eq!(source(&s, &ids[1]), Some(ids[0].clone()));
    assert_eq!(source(&s, &ids[2]), Some(ids[0].clone()));
    assert_eq!(science(&s), values);
}

#[test]
fn moving_group_with_only_external_inherited_controller_detaches_but_retains_model() {
    let (mut s, ids) = setup();
    materialize(&mut s);
    let p = parent(&s, &owner(&s, &ids[0])).unwrap();
    let child = create(&mut s, Some(&p), "group", "Child");
    let child_specimen = create(&mut s, Some(&child), "specimen", "Child receivers");
    sample_move(&mut s, &ids[1], &child_specimen);
    assert_eq!(source(&s, &ids[1]), Some(ids[0].clone()));
    let empty = create(&mut s, None, "group", "Empty destination");
    let values = science(&s);
    node_move(&mut s, &child, Some(&empty));
    assert_eq!(source(&s, &ids[1]), None);
    assert_eq!(source(&s, &ids[2]), Some(ids[0].clone()));
    assert_eq!(science(&s), values);
}

#[test]
fn moving_published_control_into_conflicting_scope_disables_moving_side_only() {
    let (mut s, ids) = setup();
    materialize(&mut s);
    let dest = create(&mut s, None, "group", "Second scope");
    let holder = create(&mut s, Some(&dest), "specimen", "Second control holder");
    sample_move(&mut s, &ids[3], &holder);
    quick(&mut s, &ids[3], 35.);
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":ids[3]}),
    );
    assert!(!enabled(&s, &ids[3]));
    publish(&mut s, &ids[3], true);
    let values = science(&s);
    let moving = owner(&s, &ids[0]);
    call(
        &mut s,
        "rename_experiment_node",
        json!({"node_id":moving,"name":"Moving control"}),
    );
    node_move(&mut s, &moving, Some(&dest));
    assert!(!enabled(&s, &ids[0]));
    assert!(enabled(&s, &ids[3]));
    assert_eq!(source(&s, &ids[1]), None);
    assert_eq!(source(&s, &ids[2]), None);
    assert_eq!(science(&s), values);
}

#[test]
fn activation_replaces_ancestor_publication_links_new_scope_and_unlinks_outside_siblings() {
    let (mut s, ids) = setup();
    materialize(&mut s);
    let p = parent(&s, &owner(&s, &ids[0])).unwrap();
    let child = create(&mut s, Some(&p), "group", "Nested scope");
    let receivers = create(&mut s, Some(&child), "specimen", "Nested receivers");
    sample_move(&mut s, &ids[1], &receivers);
    sample_move(&mut s, &ids[3], &receivers);
    quick(&mut s, &ids[3], 35.);
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":ids[3]}),
    );
    assert!(!enabled(&s, &ids[3]));
    assert!(enabled(&s, &ids[0]));
    let originals = raw(&s);
    let sibling = s
        .samples
        .iter()
        .find(|x| x.id == ids[2])
        .unwrap()
        .data()
        .clone();
    let before = state(&s);
    publish(&mut s, &ids[3], true);
    assert!(!enabled(&s, &ids[0]));
    assert!(enabled(&s, &ids[3]));
    assert_eq!(source(&s, &ids[1]), Some(ids[3].clone()));
    assert_eq!(source(&s, &ids[2]), None);
    assert_eq!(
        serde_json::to_value(s.samples.iter().find(|x| x.id == ids[2]).unwrap().data()).unwrap(),
        serde_json::to_value(&sibling).unwrap()
    );
    assert_eq!(
        s.samples
            .iter()
            .find(|x| x.id == ids[1])
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.35
    );
    assert_eq!(raw(&s), originals);
    let after = state(&s);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(state(&s), before);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(state(&s), after);
    publish(&mut s, &ids[0], true);
    assert!(enabled(&s, &ids[0]));
    assert!(!enabled(&s, &ids[3]));
    assert_eq!(source(&s, &ids[1]), Some(ids[0].clone()));
    assert_eq!(source(&s, &ids[2]), Some(ids[0].clone()));
    assert_eq!(raw(&s), originals);
}

#[test]
fn project_schema_and_corrupt_tree_reject_atomically_and_valid_readback_rebuilds() {
    let (mut s, ids) = setup();
    materialize(&mut s);
    let saved = s.export_project().unwrap();
    let p: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(p["version"], 15);
    for version in [1, 13, 14] {
        let mut bad = p.clone();
        bad["version"] = json!(version);
        assert!(s.import_project(&bad.to_string()).is_err());
        assert_eq!(s.export_project().unwrap(), saved);
    }
    for case in 0..4 {
        let mut bad = p.clone();
        let nodes = bad["session"]["experiment_hierarchy"]["nodes"]
            .as_array_mut()
            .unwrap();
        match case {
            0 => nodes[0]["parent_id"] = nodes[0]["id"].clone(),
            1 => nodes[0]["parent_id"] = json!("missing"),
            2 => {
                let n = nodes
                    .iter_mut()
                    .find(|n| {
                        n["sample_ids"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .any(|id| id == &ids[1])
                    })
                    .unwrap();
                n["sample_ids"].as_array_mut().unwrap().push(json!(ids[1]));
            }
            _ => nodes[0]["scope_enabled"] = json!(true),
        }
        assert!(s.import_project(&bad.to_string()).is_err());
        assert_eq!(s.export_project().unwrap(), saved);
    }
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(state(&reopened), state(&s));
    assert_eq!(science(&reopened), science(&s));
}

#[test]
fn new_import_enters_an_ordinary_specimen_without_erasing_existing_topology() {
    let (mut s, ids) = setup();
    materialize(&mut s);
    let before = s.experiment_hierarchy.clone().unwrap();
    let originals = raw(&s);
    s.add_dataset(data("Imported later")).unwrap();
    let id = s.active_id.clone().unwrap();
    let h = s.experiment_hierarchy.as_ref().unwrap();
    let node = h.nodes.iter().find(|n| n.sample_ids.contains(&id)).unwrap();
    assert!(node.control.is_none());
    assert!(!node.scope_enabled);
    assert_eq!(
        node.kind,
        flow_core::experiment_hierarchy::HierarchyKind::Specimen
    );
    assert!(s
        .samples
        .iter()
        .find(|x| x.id == id)
        .unwrap()
        .compensation_source_id
        .is_none());
    for old in before.nodes {
        let new = h.nodes.iter().find(|n| n.id == old.id).unwrap();
        assert_eq!(new.name, old.name);
        assert_eq!(new.parent_id, old.parent_id);
        assert_eq!(new.control, old.control);
        assert_eq!(new.scope_enabled, old.scope_enabled);
    }
    assert_eq!(
        raw(&s).as_array().unwrap()[..ids.len()],
        originals.as_array().unwrap()[..]
    );
    let saved = s.export_project().unwrap();
    Session::default().import_project(&saved).unwrap();
}

#[test]
fn import_rebases_all_organization_and_legacy_undo_redo_without_losing_new_samples() {
    let (mut s, ids) = setup();
    materialize(&mut s);
    let specimen = owner(&s, &ids[1]);
    call(
        &mut s,
        "rename_experiment_node",
        json!({"node_id":specimen,"name":"Before import"}),
    );
    let history_count = s.compensation_history.len();
    assert!(history_count >= 5);
    s.add_dataset(data("Imported after history")).unwrap();
    let added = s.active_id.clone().unwrap();
    let original =
        serde_json::to_value(&s.samples.iter().find(|x| x.id == added).unwrap().original).unwrap();
    let final_state = state(&s);
    assert_eq!(s.compensation_history.len(), history_count);
    for _ in 0..history_count {
        call(&mut s, "undo_compensation", json!({}));
        assert_eq!(s.samples.len(), ids.len() + 1);
        assert_eq!(
            serde_json::to_value(&s.samples.iter().find(|x| x.id == added).unwrap().original)
                .unwrap(),
            original
        );
        s.resolved_experiment_hierarchy()
            .validate(&s.samples.iter().map(|x| x.id.clone()).collect::<Vec<_>>())
            .unwrap();
        assert!(s
            .samples
            .iter()
            .find(|x| x.id == added)
            .unwrap()
            .compensation_state
            .is_none());
    }
    assert!(
        s.experiment_hierarchy.is_none(),
        "Undo must cross the first materialization boundary"
    );
    for _ in 0..history_count {
        call(&mut s, "redo_compensation", json!({}));
        assert_eq!(s.samples.len(), ids.len() + 1);
        s.resolved_experiment_hierarchy()
            .validate(&s.samples.iter().map(|x| x.id.clone()).collect::<Vec<_>>())
            .unwrap();
    }
    assert_eq!(state(&s)["hierarchy"], final_state["hierarchy"]);
    assert_eq!(state(&s)["samples"], final_state["samples"]);
}

#[test]
fn activation_with_one_incompatible_receiver_rejects_entire_project_and_history() {
    let (mut s, ids) = setup();
    materialize(&mut s);
    publish(&mut s, &ids[0], false);
    let receiver_specimen = owner(&s, &ids[1]);
    let mut missing = data("Missing second detector");
    missing.channels.truncate(1);
    missing.columns.truncate(1);
    s.add_dataset(missing).unwrap();
    let bad = s.active_id.clone().unwrap();
    sample_move(&mut s, &bad, &receiver_specimen);
    let saved = s.export_project().unwrap();
    let history = format!("{:?}", s.compensation_history);
    let future = format!("{:?}", s.compensation_future);
    assert!(s
        .dispatch(
            "set_compensation_scope",
            json!({"source_id":ids[0],"enabled":true})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), saved);
    assert_eq!(format!("{:?}", s.compensation_history), history);
    assert_eq!(format!("{:?}", s.compensation_future), future);
}

#[test]
fn resetting_control_retires_binding_and_publication_without_erasing_receivers_and_undo_restores() {
    let (mut s, ids) = setup();
    materialize(&mut s);
    let before = state(&s);
    let originals = raw(&s);
    let accepted: Vec<_> = s
        .samples
        .iter()
        .filter(|x| x.id == ids[1] || x.id == ids[2])
        .map(|x| json!({"id":x.id,"model":x.compensation_state,"data":x.data()}))
        .collect();
    call(&mut s, "select_sample", json!({"id":ids[0]}));
    call(&mut s, "reset_compensation", json!({}));
    let node = s
        .experiment_hierarchy
        .as_ref()
        .unwrap()
        .nodes
        .iter()
        .find(|n| n.sample_ids.contains(&ids[0]))
        .unwrap();
    assert!(node.control.is_none());
    assert!(!node.scope_enabled);
    for id in [&ids[1], &ids[2]] {
        assert_eq!(source(&s, id), None);
    }
    assert_eq!(
        s.samples
            .iter()
            .filter(|x| x.id == ids[1] || x.id == ids[2])
            .map(|x| json!({"id":x.id,"model":x.compensation_state,"data":x.data()}))
            .collect::<Vec<_>>(),
        accepted
    );
    assert_eq!(raw(&s), originals);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(state(&s), before);
    assert!(enabled(&s, &ids[0]));
}

#[test]
fn import_into_retired_control_survives_restoring_control_role_and_redo() {
    let (mut s, ids) = setup();
    materialize(&mut s);
    call(&mut s, "select_sample", json!({"id":ids[0]}));
    call(&mut s, "reset_compensation", json!({}));
    let retired = owner(&s, &ids[0]);
    s.add_dataset(data("Imported into former control")).unwrap();
    let added = s.active_id.clone().unwrap();
    assert_eq!(owner(&s, &added), retired);
    let after = state(&s);
    let originals = raw(&s);
    call(&mut s, "undo_compensation", json!({}));
    assert!(enabled(&s, &ids[0]));
    assert_ne!(owner(&s, &added), owner(&s, &ids[0]));
    let h = s.experiment_hierarchy.as_ref().unwrap();
    let imported_node = h
        .nodes
        .iter()
        .find(|n| n.sample_ids.contains(&added))
        .unwrap();
    assert!(imported_node.control.is_none());
    assert!(!imported_node.scope_enabled);
    assert!(source(&s, &added).is_none());
    assert_eq!(raw(&s), originals);
    Session::default()
        .import_project(&s.export_project().unwrap())
        .unwrap();
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(state(&s), after);
}

#[test]
fn ordinary_scope_activation_and_moves_preserve_independent_spectral_results() {
    let (mut s, ids) = setup();
    materialize(&mut s);
    publish(&mut s, &ids[0], false);
    call(&mut s, "select_sample", json!({"id":ids[1]}));
    call(
        &mut s,
        "compensate",
        json!({
            "channels":[0,1], "matrix":[[1.0,0.2],[0.1,1.0]], "method":"ls",
            "source_channels":[
                {"name":"Dye 1","label":"Dye 1","range":10000.0},
                {"name":"Dye 2","label":"Dye 2","range":10000.0}
            ]
        }),
    );
    let spectral = json!({"model":s.samples[1].compensation_state,"data":s.samples[1].data()});
    let originals = raw(&s);
    publish(&mut s, &ids[0], true);
    assert!(source(&s, &ids[1]).is_none());
    assert_eq!(source(&s, &ids[2]), Some(ids[0].clone()));
    assert_eq!(
        json!({"model":s.samples[1].compensation_state,"data":s.samples[1].data()}),
        spectral
    );
    let outside = create(&mut s, None, "specimen", "Spectral outside");
    sample_move(&mut s, &ids[1], &outside);
    assert_eq!(
        json!({"model":s.samples[1].compensation_state,"data":s.samples[1].data()}),
        spectral
    );
    assert_eq!(raw(&s), originals);
    let saved = state(&s);
    call(&mut s, "undo_compensation", json!({}));
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(state(&s), saved);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(state(&reopened), saved);
}
