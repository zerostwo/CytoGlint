//! Versioned donor publication keeps pre-52 accepted results reproducible.
use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};
fn fixture(automatic: bool, sparse: Option<bool>) -> Session {
    let mut s = Session::default();
    s.add_dataset(Dataset {
        name: "tiny legacy residual".into(),
        channels: ["D1-A", "D2-A"]
            .map(|n| Channel {
                name: n.into(),
                label: n.into(),
                range: 1e21,
            })
            .to_vec(),
        columns: vec![vec![1e20], vec![0.]],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    })
    .unwrap();
    s.dispatch("compensate",json!({"channels":[0,1],"matrix":[[1.,0.],[0.,1.]],"method":"ls","source_channels":[{"name":"X-A","label":"X","range":1e21},{"name":"Y-A","label":"Y","range":1e21}],"residual_matrix":[[1.,0.],[1e-10,1.]]})).unwrap();
    let id = s.active_id.clone().unwrap();
    let mut cfg = json!({"name":"Policy fixture","detectors":["D1-A","D2-A"],"sources":[{"source_name":"X-A","donor_id":id,"role":"dye"},{"source_name":"Y-A","donor_id":id,"role":"dye"}],"members":[{"sample_id":id,"own_sources":["X-A","Y-A"],"auto_update":automatic}],"solver":{"method":"ls"}});
    if let Some(value) = sparse {
        cfg["residual_sparse_publication"] = json!(value);
    }
    s.dispatch("configure_spectral_specimen", cfg).unwrap();
    s
}
fn coefficient(s: &Session) -> f64 {
    s.active()
        .unwrap()
        .compensation_state
        .as_ref()
        .unwrap()
        .residual_matrix
        .as_ref()
        .unwrap()[1][0]
}
#[test]
fn legacy_schema14_reopen_preserves_tiny_nonfull_accepted_and_no_invented_pending() {
    for automatic in [true, false] {
        let s = fixture(automatic, Some(false));
        let before = s.active().unwrap().data().columns.clone();
        assert_eq!(coefficient(&s), 1e-10);
        assert!(before[3][0] < -9e9);
        let saved = s.export_project().unwrap();
        let wire: Value = serde_json::from_str(&saved).unwrap();
        assert_eq!(wire["version"], 14);
        assert!(wire["session"]["spectral_specimens"][0]["config"]
            .get("residual_sparse_publication")
            .is_none());
        let mut reopened = Session::default();
        reopened.import_project(&saved).unwrap();
        assert_eq!(coefficient(&reopened), 1e-10);
        assert_eq!(reopened.active().unwrap().data().columns, before);
        let control = reopened
            .active()
            .unwrap()
            .spectral_control
            .as_ref()
            .unwrap();
        assert!(!control.needs_update);
        assert!(control.pending_model.is_none());
        assert!(
            !reopened.spectral_specimens[0]
                .config
                .residual_sparse_publication
        );
        assert_eq!(
            serde_json::from_str::<Value>(&reopened.export_project().unwrap()).unwrap()["version"],
            14
        );
    }
}
#[test]
fn new_config_defaults_sparse_schema52_and_rejects_downgrade_atomically() {
    let mut s = fixture(true, None);
    assert!(s.spectral_specimens[0].config.residual_sparse_publication);
    assert_eq!(coefficient(&s), 0.);
    let saved = s.export_project().unwrap();
    let wire: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(wire["version"], 52);
    assert_eq!(
        wire["session"]["spectral_specimens"][0]["config"]["residual_sparse_publication"],
        true
    );
    for version in [14, 50, 51] {
        let mut old = wire.clone();
        old["version"] = json!(version);
        let before = format!("{s:?}");
        assert!(s
            .import_project(&old.to_string())
            .unwrap_err()
            .contains("Sparse residual publication requires project version 52"));
        assert_eq!(format!("{s:?}"), before);
    }
    Session::default().import_project(&saved).unwrap();
}
#[test]
fn omitted_existing_policy_is_preserved_and_explicit_upgrade_is_undoable() {
    let mut s = fixture(true, Some(false));
    let before = s.active().unwrap().data().columns.clone();
    let mut cfg = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    cfg["id"] = json!(s.spectral_specimens[0].id);
    cfg["name"] = json!("Renamed legacy");
    assert!(cfg.get("residual_sparse_publication").is_none());
    s.dispatch("configure_spectral_specimen", cfg.clone())
        .unwrap();
    assert!(!s.spectral_specimens[0].config.residual_sparse_publication);
    assert_eq!(coefficient(&s), 1e-10);
    cfg["residual_sparse_publication"] = json!(true);
    s.dispatch("configure_spectral_specimen", cfg.clone())
        .unwrap();
    assert!(s.spectral_specimens[0].config.residual_sparse_publication);
    assert_eq!(coefficient(&s), 0.);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(!s.spectral_specimens[0].config.residual_sparse_publication);
    assert_eq!(s.active().unwrap().data().columns, before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert!(s.spectral_specimens[0].config.residual_sparse_publication);
    assert_eq!(coefficient(&s), 0.);
    cfg.as_object_mut()
        .unwrap()
        .remove("residual_sparse_publication");
    s.dispatch("configure_spectral_specimen", cfg).unwrap();
    assert!(s.spectral_specimens[0].config.residual_sparse_publication);
}
