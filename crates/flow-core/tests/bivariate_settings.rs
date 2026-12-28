//! Preference persistence must not change scientific state or rerun compensation.
use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

fn defaults() -> Value {
    json!({"is_height":true,"show_matrix":true,"hide_af":true,"max_events":50000,"quick":false,"plot_type":"density","layout":"all","live":true,"zoom":0.5})
}
fn custom() -> Value {
    json!({"is_height":false,"show_matrix":false,"hide_af":false,"max_events":0,"quick":true,"plot_type":"scatter","layout":"anchor","live":false,"zoom":0.75})
}
fn call(s: &mut Session, c: &str, p: Value) -> Value {
    s.dispatch(c, p).unwrap_or_else(|e| panic!("{c}: {e}"))
}
fn set(s: &mut Session, p: Value) -> Value {
    call(s, "set_bivariate_settings", p)
}
fn open(s: &mut Session, profile: Option<Value>) -> Value {
    call(
        s,
        "open_bivariate_settings",
        profile.map_or(json!({}), |p| json!({"profile":p})),
    )
}
fn fixture() -> Session {
    let mut s = Session::default();
    s.add_dataset(Dataset {
        name: "settings fixture".into(),
        channels: ["FL1-A", "FL2-A"]
            .map(|n| Channel {
                name: n.into(),
                label: n.into(),
                range: 262144.,
            })
            .to_vec(),
        columns: vec![vec![10., 30., -0.0], vec![40., 20., 0.]],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    })
    .unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"}),
    );
    call(
        &mut s,
        "quick_compensate",
        json!({"source":0,"target":1,"percent":30.}),
    );
    call(&mut s, "undo_compensation", json!({}));
    s
}
fn snapshot(s: &Session) -> Value {
    json!({"session":s,"comp_history":format!("{:?}",s.compensation_history),"comp_future":format!("{:?}",s.compensation_future),"edit_history":format!("{:?}",s.edit_history),"edit_future":format!("{:?}",s.edit_future),"window_history":s.edit_window_history,"window_future":s.edit_window_future,"sequence":s.edit_sequence})
}
fn science(s: &Session) -> Value {
    let mut v = snapshot(s);
    v["session"]
        .as_object_mut()
        .unwrap()
        .remove("bivariate_settings");
    v
}
fn project(s: &Session) -> Value {
    serde_json::from_str(&s.export_project().unwrap()).unwrap()
}

#[test]
fn absent_preferences_use_profile_and_nondefault_document_takes_precedence() {
    let mut s = fixture();
    let before = science(&s);
    assert_eq!(open(&mut s, Some(custom())), custom());
    assert_eq!(
        serde_json::to_value(&s).unwrap()["bivariate_settings"],
        custom()
    );
    assert_eq!(open(&mut s, Some(defaults())), custom());
    assert_eq!(open(&mut s, None), custom());
    assert_eq!(science(&s), before);
}

#[test]
fn exactly_default_document_is_sentinel_for_profile_adoption() {
    let mut s = fixture();
    assert_eq!(set(&mut s, defaults()), defaults());
    assert_eq!(open(&mut s, Some(custom())), custom());
    assert_eq!(
        serde_json::to_value(&s).unwrap()["bivariate_settings"],
        custom()
    );
    // Every field participates in the sentinel, including false and zero.
    for (key, value) in [
        ("is_height", json!(false)),
        ("show_matrix", json!(false)),
        ("hide_af", json!(false)),
        ("max_events", json!(0)),
        ("quick", json!(true)),
        ("plot_type", json!("scatter")),
        ("layout", json!("anchor")),
        ("live", json!(false)),
        ("zoom", json!(0.75)),
    ] {
        let mut settings = defaults();
        settings[key] = value;
        set(&mut s, settings.clone());
        assert_eq!(
            open(&mut s, Some(custom())),
            settings,
            "profile overwrote nondefault field {key}"
        );
    }
}

#[test]
fn no_profile_uses_defaults_and_false_zero_values_roundtrip_exactly() {
    let mut s = Session::default();
    assert_eq!(open(&mut s, None), defaults());
    set(&mut s, custom());
    let p = project(&s);
    assert_eq!(p["version"], 36);
    assert_eq!(p["session"]["bivariate_settings"], custom());
    let mut restored = Session::default();
    restored.import_project(&p.to_string()).unwrap();
    assert_eq!(open(&mut restored, None), custom());
    assert_eq!(project(&restored), p);
}

#[test]
fn settings_schema_is_opt_in_and_old_versions_without_settings_remain_readable() {
    let s = Session::default();
    let plain = project(&s);
    assert_ne!(plain["version"], 36);
    assert!(plain["session"].get("bivariate_settings").is_none());
    for version in 1..=35 {
        let mut old = plain.clone();
        old["version"] = json!(version);
        let mut loaded = Session::default();
        loaded
            .import_project(&old.to_string())
            .unwrap_or_else(|e| panic!("version {version}: {e}"));
        assert!(serde_json::to_value(&loaded)
            .unwrap()
            .get("bivariate_settings")
            .is_none());
    }
    let mut s = fixture();
    set(&mut s, defaults());
    assert_eq!(project(&s)["version"], 36);
}

#[test]
fn version_36_roundtrip_preserves_science_raw_bits_and_valid_draft_baseline() {
    let mut s = fixture();
    let id = s.active_id.clone().unwrap();
    let draft = call(&mut s, "open_bivariate_draft", json!({"sample_id":id}));
    let before = science(&s);
    let pointers = s.samples[0]
        .original
        .columns
        .iter()
        .chain(s.samples[0].data().columns.iter())
        .map(|c| c.as_ptr())
        .collect::<Vec<_>>();
    set(&mut s, custom());
    assert_eq!(science(&s), before);
    assert_eq!(
        s.samples[0]
            .original
            .columns
            .iter()
            .chain(s.samples[0].data().columns.iter())
            .map(|c| c.as_ptr())
            .collect::<Vec<_>>(),
        pointers
    );
    let after = call(&mut s, "open_bivariate_draft", json!({"sample_id":id}));
    assert_eq!(after["base"], draft["base"]);
    call(
        &mut s,
        "preview_bivariate_draft",
        json!({"sample_id":id,"base":draft["base"],"matrix":draft["matrix"],"mode":"editing","gate_id":null,"panels":[{"x":0,"y":1}],"max_events":2,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"}}),
    );
    let saved = project(&s);
    assert_eq!(saved["version"], 36);
    let mut loaded = Session::default();
    loaded.import_project(&saved.to_string()).unwrap();
    assert_eq!(project(&loaded), saved);
    assert_eq!(
        loaded.samples[0].original.columns[0][2].to_bits(),
        (-0.0f32).to_bits()
    );
    assert_eq!(
        loaded.samples[0].compensation_state,
        s.samples[0].compensation_state
    );
}

fn invalid_settings() -> Vec<Value> {
    let mut invalid = vec![Value::Null, json!([]), json!({})];
    for (key, value) in [
        ("is_height", json!(0)),
        ("show_matrix", json!("false")),
        ("hide_af", Value::Null),
        ("max_events", json!(-1)),
        ("max_events", json!(100_000_001)),
        ("max_events", json!(1.5)),
        ("quick", json!("true")),
        ("plot_type", json!("histogram")),
        ("layout", json!("rows")),
        ("live", json!(1)),
        ("zoom", json!(-0.1)),
        ("zoom", json!(0.199999)),
        ("zoom", json!(1.000001)),
        ("zoom", Value::Null),
        ("matrix", json!([[1., 0.], [0., 1.]])),
        ("gate_id", json!("g1")),
        ("x_transform", json!({"type":"linear"})),
        ("selected_channels", json!([0, 1])),
    ] {
        let mut p = custom();
        p[key] = value;
        invalid.push(p);
    }
    for key in [
        "is_height",
        "show_matrix",
        "hide_af",
        "max_events",
        "quick",
        "plot_type",
        "layout",
        "live",
        "zoom",
    ] {
        let mut p = custom();
        p.as_object_mut().unwrap().remove(key);
        invalid.push(p);
    }
    invalid
}

#[test]
fn malformed_settings_fail_atomically_without_consuming_ids_or_history() {
    let mut s = fixture();
    set(&mut s, custom());
    let before = snapshot(&s);
    for bad in invalid_settings() {
        assert!(
            s.dispatch("set_bivariate_settings", bad.clone()).is_err(),
            "accepted {bad}"
        );
        assert_eq!(snapshot(&s), before);
    }
}

#[test]
fn invalid_profiles_and_unknown_open_fields_fail_atomically() {
    let mut s = fixture();
    let before = snapshot(&s);
    for profile in invalid_settings().into_iter().filter(|v| !v.is_null()) {
        assert!(s
            .dispatch("open_bivariate_settings", json!({"profile":profile}))
            .is_err());
        assert_eq!(snapshot(&s), before);
    }
    assert!(s
        .dispatch(
            "open_bivariate_settings",
            json!({"profile":custom(),"matrix":[]})
        )
        .is_err());
    assert_eq!(snapshot(&s), before);
    set(&mut s, custom());
    let before = snapshot(&s);
    let mut bad = defaults();
    bad["zoom"] = json!(2.);
    assert!(s
        .dispatch("open_bivariate_settings", json!({"profile":bad}))
        .is_err());
    assert_eq!(snapshot(&s), before);
}

#[test]
fn inclusive_zoom_and_event_limits_accept_exact_endpoints() {
    let mut s = fixture();
    let before = science(&s);
    for (zoom, count) in [(0.2, 0), (1.0, 50000), (1.0, 5_000_001)] {
        let mut settings = defaults();
        settings["zoom"] = json!(zoom);
        settings["max_events"] = json!(count);
        assert_eq!(set(&mut s, settings.clone()), settings);
        assert_eq!(science(&s), before);
    }
}

#[test]
fn actual_plot_and_compensation_undo_redo_do_not_restore_older_preferences() {
    let mut s = fixture();
    set(&mut s, defaults());
    let plot = s.samples[0].plots[0].id.clone();
    let original_name = s.samples[0].plots[0].name.clone();
    call(
        &mut s,
        "set_plot",
        json!({"plot_id":plot,"name":"Renamed analysis"}),
    );
    call(
        &mut s,
        "quick_compensate",
        json!({"source":0,"target":1,"percent":45.}),
    );
    let expected_settings = custom();
    set(&mut s, expected_settings.clone());
    let edit_count = s.edit_history.len();
    let comp_count = s.compensation_history.len();
    assert!(edit_count > 0 && comp_count > 0);
    let raw = json!(s.samples[0].original);
    let changed_values = s.samples[0].data().columns.clone();

    call(&mut s, "undo_edit", json!({}));
    assert_eq!(s.samples[0].plots[0].name, original_name);
    assert_eq!(s.edit_history.len(), edit_count - 1);
    assert_eq!(s.edit_future.len(), 1);
    assert_eq!(s.compensation_history.len(), comp_count);
    assert_eq!(s.samples[0].data().columns, changed_values);
    assert_eq!(json!(&s)["bivariate_settings"], expected_settings);

    call(&mut s, "redo_edit", json!({}));
    assert_eq!(s.samples[0].plots[0].name, "Renamed analysis");
    assert_eq!(s.edit_history.len(), edit_count);
    assert!(s.edit_future.is_empty());
    assert_eq!(json!(&s)["bivariate_settings"], expected_settings);

    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(
        s.samples[0].compensation_state.as_ref().unwrap().matrix[1][0],
        0.2
    );
    assert_ne!(s.samples[0].data().columns, changed_values);
    assert_eq!(s.compensation_history.len(), comp_count - 1);
    assert_eq!(s.compensation_future.len(), 1);
    assert_eq!(s.edit_history.len(), edit_count);
    assert_eq!(s.samples[0].plots[0].name, "Renamed analysis");
    assert_eq!(json!(&s)["bivariate_settings"], expected_settings);

    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(
        s.samples[0].compensation_state.as_ref().unwrap().matrix[1][0],
        0.45
    );
    assert_eq!(s.samples[0].data().columns, changed_values);
    assert_eq!(s.compensation_history.len(), comp_count);
    assert!(s.compensation_future.is_empty());
    assert_eq!(json!(&s)["bivariate_settings"], expected_settings);
    assert_eq!(json!(s.samples[0].original), raw);
}

#[test]
fn downgraded_projects_cannot_silently_drop_settings() {
    let mut source = fixture();
    set(&mut source, custom());
    let good = project(&source);
    let mut live = fixture();
    let before = snapshot(&live);
    for version in 1..=35 {
        let mut bad = good.clone();
        bad["version"] = json!(version);
        assert!(
            live.import_project(&bad.to_string()).is_err(),
            "accepted downgrade {version}"
        );
        assert_eq!(snapshot(&live), before);
    }
}

#[test]
fn invalid_project_settings_reject_before_replacing_existing_workspace() {
    let mut source = fixture();
    set(&mut source, custom());
    let good = project(&source);
    let mut live = fixture();
    set(&mut live, defaults());
    let before = snapshot(&live);
    for bad_settings in invalid_settings().into_iter().filter(|v| !v.is_null()) {
        let mut bad = good.clone();
        bad["session"]["bivariate_settings"] = bad_settings.clone();
        assert!(
            live.import_project(&bad.to_string()).is_err(),
            "accepted project settings {bad_settings}"
        );
        assert_eq!(snapshot(&live), before);
    }
}
