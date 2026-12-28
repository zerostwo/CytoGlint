use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

fn session() -> Session {
    let mut session = Session::default();
    session
        .add_dataset(Dataset {
            unavailable_channels: Default::default(),
            name: "legacy fixture".into(),
            channels: ["FL1-A", "FL2-A"]
                .iter()
                .map(|name| Channel {
                    name: (*name).into(),
                    label: String::new(),
                    range: 1000.,
                })
                .collect(),
            columns: vec![vec![100., 200.], vec![30., 50.]],
            metadata: Default::default(),
        })
        .unwrap();
    session
}

fn legacy_project() -> String {
    let mut session = session();
    let mut working = session.samples[0].original.clone();
    working.columns[1] = vec![10., 10.];
    session.samples[0].working = Some(working);
    session.samples[0].warnings = vec!["Legacy values cannot be reproduced from a model".into()];
    let mut project: Value = serde_json::from_str(&session.export_project().unwrap()).unwrap();
    project["version"] = json!(1);
    project["session"]["samples"][0]
        .as_object_mut()
        .unwrap()
        .remove("legacy_working");
    project.to_string()
}

fn assert_legacy_values(session: &Session) {
    let sample = &session.samples[0];
    assert_eq!(sample.original.columns[1], [30., 50.]);
    assert_eq!(sample.data().columns[1], [10., 10.]);
    assert!(sample.compensation_state.is_none());
    let project: Value = serde_json::from_str(&session.export_project().unwrap()).unwrap();
    assert_eq!(project["session"]["samples"][0]["legacy_working"], true);
}

#[test]
fn v2_model_removal_cannot_reclassify_untrusted_cache_as_legacy() {
    let mut source = session();
    source
        .dispatch(
            "quick_compensate",
            json!({"source":0,"target":1,"percent":20.}),
        )
        .unwrap();
    let mut project: Value = serde_json::from_str(&source.export_project().unwrap()).unwrap();
    project["session"]["samples"][0]["compensation_state"] = Value::Null;
    project["session"]["samples"][0]["working"]["column_bits"][1][0] = json!(9999f32.to_bits());
    let mut destination = session();
    let before = destination.export_project().unwrap();
    assert!(destination.import_project(&project.to_string()).is_err());
    assert_eq!(destination.export_project().unwrap(), before);
}

#[test]
fn legacy_group_and_unlink_changes_retain_processed_values() {
    let mut session = Session::default();
    session.import_project(&legacy_project()).unwrap();
    let id = session.active_id.clone().unwrap();
    assert_legacy_values(&session);
    session
        .dispatch(
            "set_compensation_group",
            json!({"sample_ids":[id],"group":"new group"}),
        )
        .unwrap();
    assert_eq!(session.samples[0].compensation_group, "new group");
    assert_legacy_values(&session);
    session
        .dispatch("unlink_compensation", json!({"target_ids":[id]}))
        .unwrap();
    assert_legacy_values(&session);
    assert!(!session.samples[0].warnings.is_empty());
}

#[test]
fn legacy_metadata_history_does_not_require_a_missing_numerical_model() {
    let mut session = Session::default();
    session.import_project(&legacy_project()).unwrap();
    let id = session.active_id.clone().unwrap();
    let before_group = session.samples[0].compensation_group.clone();
    session
        .dispatch(
            "set_compensation_group",
            json!({"sample_ids":[id],"group":"moved"}),
        )
        .unwrap();
    session.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(session.samples[0].compensation_group, before_group);
    assert_legacy_values(&session);
    session.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(session.samples[0].compensation_group, "moved");
    assert_legacy_values(&session);
}

#[test]
fn legacy_v1_roundtrips_as_explicit_v2_legacy_and_reset_clears_unreconstructible_history() {
    let mut imported = Session::default();
    imported.import_project(&legacy_project()).unwrap();
    let text = imported.export_project().unwrap();
    let project: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(project["version"], 14);
    assert_eq!(project["session"]["samples"][0]["legacy_working"], true);
    let mut restored = Session::default();
    restored.import_project(&text).unwrap();
    assert_legacy_values(&restored);
    let id = restored.active_id.clone().unwrap();
    restored
        .dispatch(
            "set_compensation_group",
            json!({"sample_ids":[id],"group":"changed"}),
        )
        .unwrap();
    restored.dispatch("reset_compensation", json!({})).unwrap();
    assert_eq!(
        restored.samples[0].data().columns,
        restored.samples[0].original.columns
    );
    assert!(restored.compensation_history.is_empty());
    assert!(restored.dispatch("undo_compensation", json!({})).is_err());
    let project: Value = serde_json::from_str(&restored.export_project().unwrap()).unwrap();
    assert_eq!(project["session"]["samples"][0]["legacy_working"], false);
}
