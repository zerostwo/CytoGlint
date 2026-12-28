use flow_core::session::Session;
use serde_json::json;

#[test]
fn imported_ids_cannot_collide_or_overflow() {
    let mut session = Session::default();
    session.dispatch("demo", json!({"events":100})).unwrap();
    let mut project: serde_json::Value =
        serde_json::from_str(&session.export_project().unwrap()).unwrap();
    for next in [0, u64::MAX] {
        project["session"]["next_id"] = json!(next);
        session.import_project(&project.to_string()).unwrap();
        session.dispatch("demo", json!({"events":100})).unwrap();
        assert_ne!(session.samples[0].id, session.samples[1].id);
    }
}

#[test]
fn wls_never_silently_falls_back_to_unweighted() {
    let mut session = Session::default();
    session.dispatch("demo", json!({"events":100})).unwrap();
    let before = session.export_project().unwrap();
    assert!(session
        .dispatch(
            "compensate",
            json!({"channels":[0,1],"matrix":[[1,0],[0,1]],"method":"wls"})
        )
        .is_err());
    assert_eq!(before, session.export_project().unwrap());
}

#[test]
fn compensated_export_removes_all_case_variants_of_spillover() {
    let mut data = flow_core::model::synthetic_demo(100);
    for key in ["$SpillOver", "sPiLl", "$SPILL", "SPILLOVER"] {
        data.metadata
            .insert(key.into(), "2,FSC-A,SSC-A,1,0,0,1".into());
    }
    let mut session = Session::default();
    session.add_dataset(data).unwrap();
    session
        .dispatch(
            "compensate",
            json!({"channels":[0,1],"matrix":[[1,0],[0,1]],"method":"compensation"}),
        )
        .unwrap();
    let bytes = session.export_events("fcs", false).unwrap();
    let reread = flow_core::fcs::parse_fcs(&bytes, "compensated").unwrap();
    assert!(!reread
        .metadata
        .keys()
        .any(|k| k.to_uppercase().contains("SPILL")));
    assert!(session
        .active()
        .unwrap()
        .original
        .metadata
        .contains_key("$SpillOver"));
}

#[test]
fn range_gate_does_not_filter_on_unrelated_y_channel() {
    let mut data = flow_core::model::synthetic_demo(100);
    data.columns[1].fill(f32::NAN);
    let mut session = Session::default();
    session.add_dataset(data).unwrap();
    let view = session
        .dispatch(
            "add_gate",
            json!({"name":"range","parent_id":null,"shape":{"type":"range","min":-1e9,"max":1e9}}),
        )
        .unwrap();
    assert_eq!(view["gates"][0]["count"], 100);
}
