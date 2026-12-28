//! Link-aware ordinary paste behavior; numerical expectations use independent 2x2 inverses.
use flow_core::{
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};

fn data(name: &str, order: &[usize]) -> Dataset {
    let names = ["FL1-A", "FL2-A", "Extra"];
    let values = [vec![14., 28.], vec![21., 42.], vec![99., 198.]];
    Dataset {
        name: name.into(),
        channels: order
            .iter()
            .map(|i| Channel {
                name: names[*i].into(),
                label: "Same display label".into(),
                range: 1000.,
            })
            .collect(),
        columns: order.iter().map(|i| values[*i].clone()).collect(),
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|x| x.id == id).unwrap()
}
fn call(s: &mut Session, command: &str, payload: Value) -> Value {
    s.dispatch(command, payload).unwrap()
}
fn set_matrix(s: &mut Session, id: &str, spill: f64) {
    call(s, "select_sample", json!({"id":id}));
    let target = sample(s, id);
    let channels = ["FL1-A", "FL2-A"].map(|n| {
        target
            .original
            .channels
            .iter()
            .position(|c| c.name == n)
            .unwrap()
    });
    call(
        s,
        "compensate",
        json!({"channels":channels,"matrix":[[1.,spill],[0.1,1.]],"method":"compensation"}),
    );
}
fn share(s: &mut Session, source: &str, targets: &[&str], mode: &str) {
    call(
        s,
        "share_compensation",
        json!({"source_id":source,"target_ids":targets,"mode":mode,"scope":"all"}),
    );
}
fn setup() -> (Session, Vec<String>) {
    let mut s = Session::default();
    let mut ids = Vec::new();
    for (name, order) in [
        ("Authority", vec![0, 1]),
        ("Linked source", vec![1, 0]),
        ("Linked target", vec![1, 2, 0]),
        ("Detached target", vec![0, 1]),
        ("Unlinked source", vec![1, 0]),
    ] {
        s.add_dataset(data(name, &order)).unwrap();
        ids.push(s.active_id.clone().unwrap());
    }
    set_matrix(&mut s, &ids[0], 0.2);
    set_matrix(&mut s, &ids[4], 0.2);
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":ids[0]}),
    );
    share(&mut s, &ids[0], &[&ids[1], &ids[2]], "link");
    (s, ids)
}
fn check_values(s: &Session, id: &str, spill: f64) {
    let target = sample(s, id);
    let output = target.data();
    for event in 0..2 {
        let observed = [14., 21.].map(|v| v * (event + 1) as f64);
        let expected = [
            (observed[0] - spill * observed[1]) / (1. - spill * 0.1),
            (observed[1] - 0.1 * observed[0]) / (1. - spill * 0.1),
        ];
        for (i, name) in ["FL1-A", "FL2-A"].iter().enumerate() {
            let channel = output
                .channels
                .iter()
                .position(|c| c.name == *name)
                .unwrap();
            assert!(
                (output.columns[channel][event] as f64 - expected[i]).abs() < 1e-5,
                "{id} {name}"
            );
        }
        if let Some(channel) = output.channels.iter().position(|c| c.name == "Extra") {
            assert_eq!(output.columns[channel], vec![99., 198.]);
        }
    }
}

#[test]
fn linked_peer_paste_retains_existing_authority_and_future_updates_with_name_mapping() {
    let (mut s, ids) = setup();
    let raw: Vec<_> = s
        .samples
        .iter()
        .map(|s| s.original.columns.clone())
        .collect();
    share(&mut s, &ids[1], &[&ids[2]], "copy");
    assert_eq!(
        sample(&s, &ids[2]).compensation_source_id.as_deref(),
        Some(ids[0].as_str())
    );
    assert_eq!(
        sample(&s, &ids[2])
            .compensation_state
            .as_ref()
            .unwrap()
            .channels,
        vec![2, 0]
    );
    check_values(&s, &ids[2], 0.2);
    set_matrix(&mut s, &ids[0], 0.3);
    check_values(&s, &ids[1], 0.3);
    check_values(&s, &ids[2], 0.3);
    call(&mut s, "undo_compensation", json!({}));
    check_values(&s, &ids[2], 0.2);
    assert_eq!(
        sample(&s, &ids[2]).compensation_source_id.as_deref(),
        Some(ids[0].as_str())
    );
    call(&mut s, "redo_compensation", json!({}));
    check_values(&s, &ids[2], 0.3);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(
        sample(&reopened, &ids[2]).compensation_source_id.as_deref(),
        Some(ids[0].as_str())
    );
    check_values(&reopened, &ids[2], 0.3);
    assert_eq!(
        raw,
        s.samples
            .iter()
            .map(|s| s.original.columns.clone())
            .collect::<Vec<_>>()
    );
}

#[test]
fn enabled_control_paste_establishes_link_and_copy_history_restores_relation() {
    let (mut s, ids) = setup();
    assert!(sample(&s, &ids[3]).compensation_source_id.is_none());
    share(&mut s, &ids[0], &[&ids[3]], "copy");
    assert_eq!(
        sample(&s, &ids[3]).compensation_source_id.as_deref(),
        Some(ids[0].as_str())
    );
    check_values(&s, &ids[3], 0.2);
    call(&mut s, "undo_compensation", json!({}));
    assert!(sample(&s, &ids[3]).compensation_source_id.is_none());
    assert!(sample(&s, &ids[3]).compensation_state.is_none());
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(
        sample(&s, &ids[3]).compensation_source_id.as_deref(),
        Some(ids[0].as_str())
    );
    set_matrix(&mut s, &ids[0], 0.3);
    check_values(&s, &ids[3], 0.3);
}

#[test]
fn ordinary_linked_source_resolves_authority_before_establishing_a_new_link() {
    let (mut s, ids) = setup();
    share(&mut s, &ids[1], &[&ids[3]], "copy");
    assert_eq!(
        sample(&s, &ids[3]).compensation_source_id.as_deref(),
        Some(ids[0].as_str())
    );
    check_values(&s, &ids[3], 0.2);
    set_matrix(&mut s, &ids[0], 0.3);
    check_values(&s, &ids[3], 0.3);
}

#[test]
fn unlinked_source_detaches_even_when_its_coefficients_equal_the_authority() {
    let (mut s, ids) = setup();
    share(&mut s, &ids[4], &[&ids[2]], "copy");
    assert!(sample(&s, &ids[2]).compensation_source_id.is_none());
    check_values(&s, &ids[2], 0.2);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(
        sample(&s, &ids[2]).compensation_source_id.as_deref(),
        Some(ids[0].as_str())
    );
    call(&mut s, "redo_compensation", json!({}));
    assert!(sample(&s, &ids[2]).compensation_source_id.is_none());
    set_matrix(&mut s, &ids[0], 0.3);
    check_values(&s, &ids[2], 0.2);
}

fn second_scope(s: &mut Session) -> (String, String, String) {
    let mut ids = Vec::new();
    for name in [
        "Other control",
        "Other linked target",
        "Other detached target",
    ] {
        s.add_dataset(data(name, &[1, 0])).unwrap();
        ids.push(s.active_id.clone().unwrap());
    }
    call(
        s,
        "set_compensation_group",
        json!({"sample_ids":ids,"group":"Other experiment"}),
    );
    set_matrix(s, &ids[0], 0.2);
    call(s, "set_compensation_control", json!({"source_id":ids[0]}));
    share(s, &ids[0], &[&ids[1]], "link");
    (ids[0].clone(), ids[1].clone(), ids[2].clone())
}

#[test]
fn outside_control_scope_cannot_establish_a_new_link_but_equal_linked_target_keeps_its_own() {
    let (mut s, ids) = setup();
    let (other, target, detached) = second_scope(&mut s);
    share(&mut s, &ids[0], &[&detached], "copy");
    assert!(sample(&s, &detached).compensation_source_id.is_none());
    share(&mut s, &ids[1], &[&target], "copy");
    assert_eq!(
        sample(&s, &target).compensation_source_id.as_deref(),
        Some(other.as_str())
    );
    set_matrix(&mut s, &ids[0], 0.3);
    check_values(&s, &target, 0.2);
    check_values(&s, &detached, 0.2);
    set_matrix(&mut s, &other, 0.4);
    check_values(&s, &target, 0.4);
}

#[test]
fn foreign_linked_source_with_different_matrix_detaches_target_from_its_authority() {
    let (mut s, ids) = setup();
    let (other, target, _) = second_scope(&mut s);
    set_matrix(&mut s, &ids[0], 0.3);
    share(&mut s, &ids[1], &[&target], "copy");
    assert!(sample(&s, &target).compensation_source_id.is_none());
    check_values(&s, &target, 0.3);
    set_matrix(&mut s, &other, 0.4);
    check_values(&s, &target, 0.3);
}

fn create(s: &mut Session, parent: Option<&str>, kind: &str, name: &str) -> String {
    let view = call(
        s,
        "create_experiment_node",
        json!({"parent_id":parent,"kind":kind,"name":name}),
    );
    view["experiment_hierarchy"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["name"] == name)
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .into()
}

#[test]
fn linked_source_copy_uses_enabled_inherited_hierarchy_authority() {
    let (mut s, ids) = setup();
    call(
        &mut s,
        "rename_experiment_node",
        json!({"name":"Organized paste"}),
    );
    let hierarchy = s.resolved_experiment_hierarchy();
    let control = hierarchy
        .nodes
        .iter()
        .find(|n| n.sample_ids.contains(&ids[0]))
        .unwrap();
    let parent = control.parent_id.clone().unwrap();
    let child = create(&mut s, Some(&parent), "group", "Nested group");
    let specimen = create(&mut s, Some(&child), "specimen", "Nested recipients");
    call(
        &mut s,
        "move_experiment_sample",
        json!({"sample_id":ids[3],"specimen_id":specimen}),
    );
    assert!(sample(&s, &ids[3]).compensation_source_id.is_none());
    share(&mut s, &ids[1], &[&ids[3]], "copy");
    assert_eq!(
        sample(&s, &ids[3]).compensation_source_id.as_deref(),
        Some(ids[0].as_str())
    );
    set_matrix(&mut s, &ids[0], 0.3);
    check_values(&s, &ids[3], 0.3);
    call(
        &mut s,
        "set_compensation_scope",
        json!({"source_id":ids[0],"enabled":false}),
    );
    assert!(sample(&s, &ids[3]).compensation_source_id.is_none());
    share(&mut s, &ids[0], &[&ids[3]], "copy");
    assert!(
        sample(&s, &ids[3]).compensation_source_id.is_none(),
        "disabled authority cannot establish link"
    );
    set_matrix(&mut s, &ids[0], 0.4);
    check_values(&s, &ids[3], 0.3);
}

#[test]
fn failed_multi_target_paste_does_not_establish_any_relation_or_commit_history() {
    let (mut s, ids) = setup();
    let mut invalid = data("Missing detector", &[0]);
    invalid.channels[0].name = "Not a matching detector".into();
    s.add_dataset(invalid).unwrap();
    let invalid = s.active_id.clone().unwrap();
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    assert!(s
        .dispatch(
            "share_compensation",
            json!({"source_id":ids[1],"target_ids":[ids[3],invalid],"mode":"copy","scope":"all"})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.compensation_history.len(), history);
}

#[test]
fn normalized_matrix_equality_tolerance_retains_only_equivalent_existing_links() {
    for (difference, retained) in [(5e-11, true), (2e-10, false)] {
        let (mut s, ids) = setup();
        let (other, target, _) = second_scope(&mut s);
        set_matrix(&mut s, &ids[0], 0.2 + difference);
        share(&mut s, &ids[1], &[&target], "copy");
        assert_eq!(
            sample(&s, &target).compensation_source_id.as_deref(),
            retained.then_some(other.as_str()),
            "coefficient difference {difference}"
        );
        check_values(&s, &target, 0.2 + difference);
        set_matrix(&mut s, &other, 0.4);
        check_values(&s, &target, if retained { 0.4 } else { 0.2 + difference });
    }
}
