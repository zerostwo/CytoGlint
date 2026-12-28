use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

fn dataset(name: &str, reversed: bool, invalid: bool) -> Dataset {
    let channels = ["FL1-A", "FL2-A"]
        .iter()
        .map(|n| Channel {
            name: (*n).into(),
            label: String::new(),
            range: 100000.0,
        })
        .collect();
    let mut d = Dataset {
        unavailable_channels: Default::default(),
        name: name.into(),
        channels,
        columns: vec![vec![100.0, 1000.0], vec![30.0, 210.0]],
        metadata: Default::default(),
    };
    if invalid {
        d.columns[0][0] = f32::INFINITY;
    }
    if reversed {
        d.channels.reverse();
        d.columns.reverse();
    }
    d
}
fn setup() -> (Session, String, String, String) {
    let mut s = Session::default();
    s.add_dataset(dataset("authority", false, false)).unwrap();
    let a = s.active_id.clone().unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":0,"target":1,"percent":20}),
    )
    .unwrap();
    s.dispatch("set_compensation_control", json!({"source_id":a}))
        .unwrap();
    s.add_dataset(dataset("reordered", true, false)).unwrap();
    let b = s.active_id.clone().unwrap();
    s.add_dataset(dataset("recipient", false, false)).unwrap();
    let c = s.active_id.clone().unwrap();
    (s, a, b, c)
}
fn select(s: &mut Session, id: &str) {
    s.dispatch("select_sample", json!({"id":id})).unwrap();
}
fn quick(s: &mut Session, p: f64) {
    s.dispatch(
        "quick_compensate",
        json!({"source":0,"target":1,"percent":p}),
    )
    .unwrap();
}
fn check_mean(s: &Session, id: &str, expected: f32) {
    let sample = s.samples.iter().find(|v| v.id == id).unwrap();
    let i = sample
        .data()
        .channels
        .iter()
        .position(|v| v.name == "FL2-A")
        .unwrap();
    for &value in &sample.data().columns[i] {
        assert!(
            (value - expected).abs() < 1e-4,
            "{id} {value} != {expected}"
        );
    }
}

#[test]
fn link_maps_names_propagates_source_and_undo_restores_whole_transaction() {
    let (mut s, a, b, c) = setup();
    s.dispatch(
        "share_compensation",
        json!({"source_id":a,"target_ids":[b,c],"mode":"link"}),
    )
    .unwrap();
    check_mean(&s, &b, 10.0);
    check_mean(&s, &c, 10.0);
    assert_eq!(
        s.samples[1].compensation_state.as_ref().unwrap().channels,
        vec![1, 0]
    );
    let original = s
        .samples
        .iter()
        .map(|v| v.original.columns.clone())
        .collect::<Vec<_>>();
    select(&mut s, &a);
    quick(&mut s, 10.0);
    assert_eq!(s.samples[1].data().columns[0], vec![20.0, 110.0]);
    assert_eq!(s.samples[2].data().columns[1], vec![20.0, 110.0]);
    // Active recipient can undo a workspace compensation transaction without splitting the group.
    select(&mut s, &b);
    s.dispatch("undo_compensation", json!({})).unwrap();
    for id in [&a, &b, &c] {
        check_mean(&s, id, 10.0);
    }
    s.dispatch("redo_compensation", json!({})).unwrap();
    for sample in &s.samples {
        assert!(sample.compensation_state.as_ref().unwrap().matrix[1][0] == 0.1);
    }
    assert_eq!(
        s.samples
            .iter()
            .map(|v| v.original.columns.clone())
            .collect::<Vec<_>>(),
        original
    );
}

#[test]
fn target_edit_detaches_undo_relinks_unlink_retains_and_unlinked_copy_is_independent() {
    let (mut s, a, b, c) = setup();
    s.dispatch(
        "share_compensation",
        json!({"source_id":a,"target_ids":[c],"mode":"link"}),
    )
    .unwrap();
    select(&mut s, &c);
    quick(&mut s, 20.0);
    assert_eq!(s.samples[2].compensation_source_id, Some(a.clone()));
    quick(&mut s, 15.0);
    assert!(s.samples[2].compensation_source_id.is_none());
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.samples[2].compensation_source_id, Some(a.clone()));
    s.dispatch("unlink_compensation", json!({"target_ids":[c]}))
        .unwrap();
    check_mean(&s, &c, 10.0);
    // An explicitly unlinked source creates an independent snapshot. Copying
    // the enabled authority instead now establishes its link, as in the UI.
    s.dispatch(
        "share_compensation",
        json!({"source_id":c,"target_ids":[b],"mode":"copy"}),
    )
    .unwrap();
    check_mean(&s, &b, 10.0);
    select(&mut s, &a);
    quick(&mut s, 10.0);
    check_mean(&s, &b, 10.0);
    check_mean(&s, &c, 10.0);
}

#[test]
fn bulk_rejection_is_atomic_and_does_not_change_history() {
    let (mut s, a, b, c) = setup();
    s.add_dataset(dataset("nonfinite", false, true)).unwrap();
    let bad = s.active_id.clone().unwrap();
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    assert!(s
        .dispatch(
            "share_compensation",
            json!({"source_id":a,"target_ids":[b,bad],"mode":"link"})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.compensation_history.len(), history);
    for targets in [
        vec![a.clone()],
        vec![b.clone(), b.clone()],
        vec!["missing".into()],
    ] {
        assert!(s
            .dispatch(
                "share_compensation",
                json!({"source_id":a,"target_ids":targets,"mode":"link"})
            )
            .is_err());
        assert_eq!(s.export_project().unwrap(), before);
    }
    s.dispatch(
        "set_compensation_group",
        json!({"sample_ids":[c],"group":"another"}),
    )
    .unwrap();
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch(
            "share_compensation",
            json!({"source_id":a,"target_ids":[b,c],"mode":"link"})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn project_roundtrip_preserves_links_and_rejects_inconsistent_or_cyclic_graphs() {
    let (mut s, a, b, c) = setup();
    s.dispatch(
        "share_compensation",
        json!({"source_id":a,"target_ids":[b,c],"mode":"link"}),
    )
    .unwrap();
    let text = s.export_project().unwrap();
    let mut restored = Session::default();
    restored.import_project(&text).unwrap();
    assert!(restored.compensation_history.is_empty());
    select(&mut restored, &a);
    quick(&mut restored, 10.0);
    assert_eq!(restored.samples[1].data().columns[0], vec![20.0, 110.0]);
    for (index, key, value) in [
        (1, "compensation_source_id", json!("missing")),
        (0, "compensation_source_id", json!(b)),
        (1, "compensation_group", json!("other")),
        (1, "compensation_control", json!(true)),
    ] {
        let mut project: Value = serde_json::from_str(&text).unwrap();
        project["session"]["samples"][index][key] = value;
        let before = restored.export_project().unwrap();
        assert!(restored.import_project(&project.to_string()).is_err());
        assert_eq!(restored.export_project().unwrap(), before);
    }
    let mut project: Value = serde_json::from_str(&text).unwrap();
    project["session"]["samples"][1]["compensation_state"]["matrix"][1][0] = json!(0.3);
    assert!(restored.import_project(&project.to_string()).is_err());
}

#[test]
fn changing_group_detaches_recipients_and_undo_restores_links() {
    let (mut s, a, b, c) = setup();
    s.dispatch(
        "share_compensation",
        json!({"source_id":a,"target_ids":[b,c],"mode":"link"}),
    )
    .unwrap();
    s.dispatch(
        "set_compensation_group",
        json!({"sample_ids":[a],"group":"new group"}),
    )
    .unwrap();
    assert!(!s.samples[0].compensation_control);
    assert!(s.samples[1].compensation_source_id.is_none());
    check_mean(&s, &b, 10.0);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(s.samples[0].compensation_control);
    assert_eq!(s.samples[1].compensation_source_id, Some(a));
}

#[test]
fn noop_group_and_control_assignments_preserve_links_and_history() {
    let (mut s, a, b, c) = setup();
    s.dispatch(
        "share_compensation",
        json!({"source_id":a,"target_ids":[b,c],"mode":"link"}),
    )
    .unwrap();
    let group = s.samples[0].compensation_group.clone();
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    let future = s.compensation_future.len();
    for (command, payload) in [
        (
            "set_compensation_group",
            json!({"sample_ids":[a],"group":group}),
        ),
        (
            "set_compensation_group",
            json!({"sample_ids":[b,c],"group":group}),
        ),
        (
            "set_compensation_control",
            json!({"source_id":a,"group":group}),
        ),
        ("set_compensation_control", json!({"source_id":a})),
    ] {
        s.dispatch(command, payload).unwrap();
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(s.compensation_history.len(), history);
        assert_eq!(s.compensation_future.len(), future);
    }
    // Still live: a no-op assignment must not detach either recipient.
    select(&mut s, &a);
    quick(&mut s, 10.);
    assert_eq!(s.samples[1].data().columns[0], vec![20., 110.]);
    assert_eq!(s.samples[2].data().columns[1], vec![20., 110.]);
}

#[test]
fn invalid_group_and_unknown_authority_or_targets_are_atomic() {
    let (mut s, a, b, c) = setup();
    s.dispatch(
        "share_compensation",
        json!({"source_id":a,"target_ids":[b,c],"mode":"link"}),
    )
    .unwrap();
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    let future = s.compensation_future.len();
    for (command, payload) in [
        (
            "set_compensation_group",
            json!({"sample_ids":[a],"group":"  "}),
        ),
        (
            "set_compensation_group",
            json!({"sample_ids":[a,"missing"],"group":"new"}),
        ),
        (
            "set_compensation_control",
            json!({"source_id":a,"group":""}),
        ),
        (
            "set_compensation_control",
            json!({"source_id":"missing","group":"new"}),
        ),
        ("unlink_compensation", json!({"target_ids":[b,"missing"]})),
        (
            "share_compensation",
            json!({"source_id":"missing","target_ids":[b],"mode":"link"}),
        ),
        (
            "share_compensation",
            json!({"source_id":a,"target_ids":[b,"missing"],"mode":"copy"}),
        ),
    ] {
        assert!(
            s.dispatch(command, payload).is_err(),
            "{command} unexpectedly succeeded"
        );
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(s.compensation_history.len(), history);
        assert_eq!(s.compensation_future.len(), future);
    }
}
