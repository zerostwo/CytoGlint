use flow_core::{compensation::CompensationState, model::Channel, session::Session};
use serde_json::{json, Value};
fn settings(x: usize, y: usize) -> Value {
    json!({"x":x,"y":y,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100})
}
fn setup() -> Session {
    let mut s = Session::default();
    s.import_fcs(
        "grid",
        include_bytes!("../../../fixtures/mock-multiplot.fcs"),
    )
    .unwrap();
    let p = plot(&s);
    s.dispatch("set_plot", json!({"plot_id":p,"settings":settings(0,1)}))
        .unwrap();
    s.edit_history.clear();
    s.edit_window_history.clear();
    s
}
fn plot(s: &Session) -> String {
    s.active().unwrap().active_plot_id.clone().unwrap()
}
fn gate(s: &mut Session, p: &str) -> String {
    s.dispatch("add_gate",json!({"plot_id":p,"name":"parent","shape":{"type":"rectangle","x_min":10.,"x_max":30.,"y_min":20.,"y_max":60.}})).unwrap();
    s.active().unwrap().gates.last().unwrap().id.clone()
}
fn count(s: &Session, id: &str) -> u64 {
    s.view().unwrap()["gates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["id"] == id)
        .unwrap()["count"]
        .as_u64()
        .unwrap()
}
#[test]
fn clear_geometric_names_preserves_ids_events_membership_and_project_reedit() {
    let mut s = setup();
    let p = plot(&s);
    let parent = gate(&mut s, &p);
    s.dispatch(
        "create_plot",
        json!({"kind":"histogram","population_gate_id":parent,"settings":settings(0,1)}),
    )
    .unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":plot(&s),"name":"child","shape":{"type":"range","min":15.,"max":25.}}),
    )
    .unwrap();
    let child = s.active().unwrap().gates[1].id.clone();
    let original = s.active().unwrap().original.columns.clone();
    let before = s.view().unwrap();
    let mut expected = before["gates"].clone();
    for row in expected.as_array_mut().unwrap() {
        row["name"] = json!("");
    }
    for (id, name) in [(&parent, "   "), (&child, "")] {
        s.dispatch("set_gate", json!({"id":id,"name":name}))
            .unwrap();
    }
    let cleared = s.view().unwrap();
    assert_eq!(cleared["gates"], expected);
    assert_eq!(cleared["statistics"], before["statistics"]);
    assert_eq!(
        s.active().unwrap().plots[1].population_gate_id.as_ref(),
        Some(&parent)
    );
    assert_eq!(count(&s, &parent), 800);
    assert_eq!(count(&s, &child), 400);
    let saved = s.export_project().unwrap();
    for invalid in [Value::Null, json!("x".repeat(4097))] {
        assert!(s
            .dispatch("set_gate", json!({"id":child,"name":invalid}))
            .is_err());
    }
    assert_eq!(s.export_project().unwrap(), saved);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.active().unwrap().gates[1].name, "child");
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.view().unwrap()["gates"], expected);
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(reopened.view().unwrap()["gates"], expected);
    reopened
        .dispatch("set_gate", json!({"id":parent,"name":"Again"}))
        .unwrap();
    assert_eq!(reopened.active().unwrap().gates[0].name, "Again");
    assert_eq!(reopened.active().unwrap().original.columns, original);
    assert_eq!(count(&reopened, &parent), 800);
    assert_eq!(count(&reopened, &child), 400);
}
#[test]
fn destructive_conversion_is_one_atomic_edit_and_range_survives() {
    let mut s = setup();
    let p = plot(&s);
    let parent = gate(&mut s, &p);
    s.dispatch(
        "create_plot",
        json!({"kind":"histogram","population_gate_id":parent,"settings":settings(0,1)}),
    )
    .unwrap();
    let q = plot(&s);
    s.dispatch(
        "add_gate",
        json!({"plot_id":q,"name":"child","shape":{"type":"range","min":15.,"max":25.}}),
    )
    .unwrap();
    let child = s.active().unwrap().gates.last().unwrap().id.clone();
    assert_eq!(count(&s, &child), 400);
    let snapshot = s.export_project().unwrap();
    let history = s.edit_history.len();
    let impact = s
        .dispatch("plot_kind_impact", json!({"plot_id":p,"kind":"histogram"}))
        .unwrap();
    assert_eq!(impact["owned_gate_ids"], json!([parent]));
    assert_eq!(impact["dependent_plot_ids"], json!([q]));
    assert_eq!(impact["requires_confirmation"], true);
    assert_eq!(s.export_project().unwrap(), snapshot);
    assert_eq!(s.edit_history.len(), history);
    assert!(s
        .dispatch("set_plot", json!({"plot_id":p,"kind":"histogram"}))
        .is_err());
    assert_eq!(s.export_project().unwrap(), snapshot);
    s.dispatch(
        "set_plot",
        json!({"plot_id":p,"kind":"histogram","dependency_policy":"reset_populations"}),
    )
    .unwrap();
    assert_eq!(s.edit_history.len(), history + 1);
    assert_eq!(count(&s, &child), 1000);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(count(&s, &parent), 800);
    assert_eq!(count(&s, &child), 400);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(count(&s, &child), 1000);
    let impact = s
        .dispatch("plot_kind_impact", json!({"plot_id":q,"kind":"scatter"}))
        .unwrap();
    assert_eq!(impact["requires_confirmation"], false);
    s.dispatch("set_plot", json!({"plot_id":q,"kind":"scatter"}))
        .unwrap();
    assert_eq!(count(&s, &child), 1000);
    s.dispatch("set_plot", json!({"plot_id":q,"kind":"histogram"}))
        .unwrap();
    assert_eq!(count(&s, &child), 1000);
}
#[test]
fn gate_edit_restores_geometry_name_and_immutable_data() {
    let mut s = setup();
    let p = plot(&s);
    let g = gate(&mut s, &p);
    let original = s.samples[0].original.columns.clone();
    s.dispatch("set_gate",json!({"id":g,"name":"renamed","shape":{"type":"rectangle","x_min":15.,"x_max":25.,"y_min":20.,"y_max":60.}})).unwrap();
    assert_eq!(count(&s, &g), 400);
    let before = s.export_project().unwrap();
    let h = s.edit_history.len();
    assert!(s.dispatch("set_gate",json!({"id":g,"shape":{"type":"rectangle","x_min":30.,"x_max":25.,"y_min":20.,"y_max":60.}})).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.edit_history.len(), h);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(count(&s, &g), 800);
    assert_eq!(s.samples[0].gates[0].name, "parent");
    // Selection and an identical edit do not invalidate redo.
    s.dispatch("select_gate", json!({"plot_id":p,"id":null}))
        .unwrap();
    s.dispatch("set_gate", json!({"id":g,"name":"parent"}))
        .unwrap();
    assert_eq!(s.view().unwrap()["edit_history"]["can_redo"], true);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(count(&s, &g), 400);
    assert_eq!(s.samples[0].original.columns, original);
    assert!(s.samples[0].working.is_none());
    assert!(s.compensation_history.is_empty());
}
#[test]
fn sample_switch_restores_local_chronology_and_discards_open_close() {
    let mut s = setup();
    let a = s.active_id.clone().unwrap();
    let p = plot(&s);
    s.dispatch("set_plot", json!({"plot_id":p,"name":"A edited"}))
        .unwrap();
    s.dispatch("set_plot_visible", json!({"plot_id":p,"visible":false}))
        .unwrap();
    s.import_fcs(
        "second",
        include_bytes!("../../../fixtures/mock-multiplot.fcs"),
    )
    .unwrap();
    let b = s.active_id.clone().unwrap();
    let q = plot(&s);
    assert_eq!(s.view().unwrap()["edit_history"]["can_undo"], false);
    s.dispatch("set_plot", json!({"plot_id":q,"name":"B edited"}))
        .unwrap();
    s.dispatch("set_plot", json!({"plot_id":p,"name":"A addressed"}))
        .unwrap();
    // Hidden A has no command in this window: its addressed edit is local only.
    assert_eq!(s.view().unwrap()["edit_history"]["undo_sample_id"], b);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.active_id.as_ref(), Some(&b));
    assert_eq!(s.samples[1].plots[0].name, "Plot 1");
    s.dispatch("select_sample", json!({"id":a})).unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.samples[0].plots[0].name, "A edited");
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.samples[0].plots[0].name, "Plot 1");
    assert!(!s.samples[0].plots[0].visible);
    assert!(s.edit_history.iter().all(|t| !t.visibility));
}
#[test]
fn redo_branch_and_project_reload_reset_history() {
    let mut s = setup();
    let p = plot(&s);
    gate(&mut s, &p);
    s.dispatch("undo_edit", json!({})).unwrap();
    let id = s.next_id;
    s.dispatch("create_plot", json!({})).unwrap();
    assert!(s.next_id > id);
    assert!(!s.view().unwrap()["edit_history"]["can_redo"]
        .as_bool()
        .unwrap());
    assert!(s.dispatch("redo_edit", json!({})).is_err());
    let project = s.export_project().unwrap();
    assert!(!project.contains("edit_history"));
    let mut restored = Session::default();
    restored.import_project(&project).unwrap();
    assert!(restored.edit_history.is_empty());
    assert_eq!(restored.view().unwrap()["edit_history"]["can_undo"], false);
}
#[test]
fn per_sample_history_is_bounded_at_one_hundred() {
    let mut s = setup();
    let p = plot(&s);
    for n in 0..105 {
        s.dispatch("set_plot", json!({"plot_id":p,"name":format!("Name {n}")}))
            .unwrap();
    }
    assert_eq!(s.edit_history.len(), 100);
    assert_eq!(s.edit_window_history.len(), 100);
    for _ in 0..100 {
        s.dispatch("undo_edit", json!({})).unwrap();
    }
    assert_eq!(s.samples[0].plots[0].name, "Name 4");
    assert!(s.dispatch("undo_edit", json!({})).is_err());
}
#[test]
fn compensation_remap_rejects_missing_gate_on_undo_without_mutation() {
    let mut s = setup();
    let p = plot(&s);
    let model = CompensationState {
        channels: vec![2, 3],
        matrix: vec![vec![1., 0.], vec![0.2, 1.]],
        method: "ls".into(),
        weights: None,
        event_weight_models: None,
        source_channels: Some(vec![
            Channel {
                name: "Dye A".into(),
                label: "Dye A".into(),
                range: 262144.,
            },
            Channel {
                name: "Dye B".into(),
                label: "Dye B".into(),
                range: 262144.,
            },
        ]),
        residual_full_matrix: false,
        spectral_bases: None,
        spectral_background: None,
        residual_matrix: None,
    };
    s.dispatch("compensate", serde_json::to_value(model).unwrap())
        .unwrap();
    s.dispatch("set_plot", json!({"plot_id":p,"settings":settings(0,1)}))
        .unwrap();
    // Source outputs occupy the first slots, with original detector columns retained.
    let source = s.samples[0]
        .data()
        .channels
        .iter()
        .position(|c| c.name == "Dye A")
        .unwrap();
    s.dispatch(
        "set_plot",
        json!({"plot_id":p,"settings":settings(source,source)}),
    )
    .unwrap();
    let g = gate(&mut s, &p);
    s.dispatch("delete_gate", json!({"id":g})).unwrap();
    s.dispatch("reset_compensation", json!({})).unwrap();
    let before = s.export_project().unwrap();
    let history = s.edit_history.len();
    let comp = s.compensation_history.len();
    assert!(s
        .dispatch("undo_edit", json!({}))
        .unwrap_err()
        .contains("channel is missing"));
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.edit_history.len(), history);
    assert_eq!(s.compensation_history.len(), comp);
    s.dispatch("undo_compensation", json!({})).unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.samples[0].gates[0].id, g);
    assert_eq!(
        s.samples[0].data().channels[s.samples[0].gates[0].geometry().unwrap().x].name,
        "Dye A"
    );
}

#[test]
fn unchanged_duplicate_channel_schema_uses_identity_for_edit_replay() {
    let mut s = setup();
    s.samples[0].original.channels[1].name = s.samples[0].original.channels[0].name.clone();
    let p = plot(&s);
    let g = gate(&mut s, &p);
    s.dispatch("set_gate", json!({"id":g,"name":"Renamed"}))
        .unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.samples[0].gates[0].name, "parent");
    assert_eq!(count(&s, &g), 800);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.samples[0].gates[0].name, "Renamed");
}

#[test]
fn visible_other_sample_joins_window_and_keeps_other_owners_redo() {
    let mut s = setup();
    let a = s.active_id.clone().unwrap();
    let p = plot(&s);
    s.import_fcs(
        "second",
        include_bytes!("../../../fixtures/mock-multiplot.fcs"),
    )
    .unwrap();
    let b = s.active_id.clone().unwrap();
    let q = plot(&s);
    s.dispatch("set_plot", json!({"plot_id":q,"name":"B first"}))
        .unwrap();
    s.dispatch("set_plot", json!({"plot_id":p,"name":"A first"}))
        .unwrap();
    assert_eq!(s.view().unwrap()["edit_history"]["undo_sample_id"], a);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.active_id.as_ref(), Some(&a));
    // B changes after A undo. A's redo still belongs to a valid independent sample manager.
    s.dispatch("set_plot", json!({"plot_id":q,"name":"B second"}))
        .unwrap();
    assert_eq!(s.view().unwrap()["edit_history"]["redo_sample_id"], a);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.samples[0].plots[0].name, "A first");
    assert_eq!(s.samples[1].plots[0].name, "B second");
    s.dispatch("undo_edit", json!({})).unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.active_id.as_ref(), Some(&b));
    assert_eq!(s.samples[1].plots[0].name, "B first");
    s.dispatch("select_sample", json!({"id":a})).unwrap();
    assert_eq!(s.view().unwrap()["edit_history"]["can_undo"], false);
    assert_eq!(s.view().unwrap()["edit_history"]["redo_sample_id"], a);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.samples[0].plots[0].name, "A first");
}
