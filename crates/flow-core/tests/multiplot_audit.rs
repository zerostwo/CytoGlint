//! Independent contract audit; tiny inputs make corruption and rollback assertions readable.
use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};
fn setup() -> Session {
    let mut s = Session::default();
    s.add_dataset(Dataset {
        unavailable_channels: Default::default(),
        name: "audit".into(),
        channels: ["X-A", "Y-A"]
            .iter()
            .map(|n| Channel {
                name: (*n).into(),
                label: String::new(),
                range: 1024.,
            })
            .collect(),
        columns: vec![vec![1., 2., 3.], vec![3., 2., 1.]],
        metadata: Default::default(),
    })
    .unwrap();
    s
}
fn gate(s: &mut Session) -> String {
    let p = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("add_gate",json!({"plot_id":p,"name":"owned","shape":{"type":"rectangle","x_min":0.,"x_max":10.,"y_min":0.,"y_max":10.}})).unwrap();
    s.active().unwrap().gates.last().unwrap().id.clone()
}
#[test]
fn version3_missing_plot_container_is_rejected_instead_of_silently_losing_views() {
    let source = setup();
    let mut project: Value = serde_json::from_str(&source.export_project().unwrap()).unwrap();
    let sample = project["session"]["samples"][0].as_object_mut().unwrap();
    sample.remove("plots");
    sample.remove("active_plot_id");
    let mut destination = setup();
    let before = destination.export_project().unwrap();
    assert!(
        destination.import_project(&project.to_string()).is_err(),
        "v3 must distinguish a missing plot container from an explicitly empty plot collection"
    );
    assert_eq!(destination.export_project().unwrap(), before);
}
#[test]
fn gate_manager_delete_by_id_works_when_all_plots_are_minimized() {
    let mut s = setup();
    let id = gate(&mut s);
    let p = s.active().unwrap().active_plot_id.clone().unwrap();
    let hidden = s
        .dispatch("set_plot_visible", json!({"plot_id":p,"visible":false}))
        .unwrap();
    assert!(hidden["active_plot_id"].is_null());
    assert!(hidden["plot_views"].as_array().unwrap().is_empty());
    // The gate-manager API passes the global gate ID, not a selected/open plot ID.
    s.dispatch("delete_gate", json!({"id":id}))
        .expect("minimizing plots must not disable the sample gate manager");
    assert!(s.active().unwrap().gates.is_empty());
    assert!(!s.active().unwrap().plots[0].visible);
    assert!(s.active().unwrap().active_plot_id.is_none());
}
#[test]
fn v3_missing_foreign_refs_and_plot_population_cycle_are_atomic() {
    let mut s = setup();
    let id = gate(&mut s);
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch(
            "set_plot_population",
            json!({"plot_id":plot,"population_gate_id":id})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    for field in ["population_gate_id", "selected_gate_id"] {
        let mut project: Value = serde_json::from_str(&before).unwrap();
        project["session"]["samples"][0]["plots"][0][field] = json!("missing-or-foreign-gate");
        assert!(s.import_project(&project.to_string()).is_err());
        assert_eq!(s.export_project().unwrap(), before);
    }
    let mut project: Value = serde_json::from_str(&before).unwrap();
    project["session"]["samples"][0]["gates"][0]["owner_plot_id"] = json!("missing-owner");
    assert!(s.import_project(&project.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), before);
}
#[test]
fn kind_change_with_owned_incompatible_geometry_rejects_without_mutation() {
    let mut s = setup();
    gate(&mut s);
    let p = s.active().unwrap().active_plot_id.clone().unwrap();
    let before = s.export_project().unwrap();
    let pointer = s.active().unwrap().original.columns[0].as_ptr();
    assert!(s
        .dispatch("set_plot", json!({"plot_id":p,"kind":"histogram"}))
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.active().unwrap().original.columns[0].as_ptr(), pointer);
}

#[test]
fn explicit_empty_v3_plot_collection_roundtrips_without_synthesizing_a_plot() {
    let mut s = setup();
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch(
        "delete_plot",
        json!({"plot_id":plot,"dependency_policy":"reset_populations"}),
    )
    .unwrap();
    let project = s.export_project().unwrap();
    let mut restored = Session::default();
    let view = restored.import_project(&project).unwrap();
    assert!(restored.active().unwrap().plots.is_empty());
    assert!(restored.active().unwrap().active_plot_id.is_none());
    assert!(view["plot"].is_null());
    assert!(view["plot_views"].as_array().unwrap().is_empty());
    // Empty is legal only when its required v3 fields were actually present.
    let mut corrupt: Value = serde_json::from_str(&project).unwrap();
    corrupt["session"]["samples"][0]
        .as_object_mut()
        .unwrap()
        .remove("active_plot_id");
    let before = restored.export_project().unwrap();
    assert!(restored.import_project(&corrupt.to_string()).is_err());
    assert_eq!(restored.export_project().unwrap(), before);
}
