//! Contour integration: population ownership, bounded display, draft isolation,
//! history and project compatibility. Kernel numerics are checked separately.
use flow_core::{
    gates::Shape,
    model::{Channel, Dataset},
    numerics::Transform,
    session::{Gate, GateDefinition, GeometricGate, Session},
};
use serde_json::{json, Value};

fn ch(name: &str) -> Channel {
    Channel {
        name: name.into(),
        label: name.into(),
        range: 262144.,
    }
}
fn dataset(n: usize) -> Dataset {
    Dataset {
        name: "contour population".into(),
        channels: ["FL1-A", "FL2-A", "Time"].map(ch).into(),
        columns: vec![
            (0..n).map(|i| 10. + (i % 17) as f32).collect(),
            (0..n).map(|i| 30. + (i % 13) as f32).collect(),
            (0..n).map(|i| i as f32).collect(),
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, cmd: &str, args: Value) -> Value {
    s.dispatch(cmd, args)
        .unwrap_or_else(|e| panic!("{cmd}: {e}"))
}
fn fixture(n: usize) -> Session {
    let mut s = Session::default();
    s.add_dataset(dataset(n)).unwrap();
    s.samples[0].plots[0].settings.x_transform = Transform::Linear;
    s.samples[0].plots[0].settings.y_transform = Transform::Linear;
    s.samples[0].plots[0].settings.x = 0;
    s.samples[0].plots[0].settings.y = 1;
    s.samples[0].plots[0].settings.max_points = 100;
    s
}
fn data(v: &Value) -> &Value {
    &v["plot"]
}
fn add_range(s: &mut Session, id: &str, x: usize, min: f64, max: f64) {
    s.samples[0].gates.push(Gate {
        id: id.into(),
        name: id.into(),
        parent_id: None,
        definition: GateDefinition::Geometry(GeometricGate {
            shape: Shape::Range { min, max },
            x,
            y: x,
            x_transform: Transform::Linear,
            y_transform: Transform::Linear,
            owner_plot_id: None,
            dynamic_axes: false,
            ellipse_frame: None,
            polygon_rule: None,
        }),
    });
}
fn original(s: &Session) -> Value {
    serde_json::to_value(&s.samples[0].original).unwrap()
}
fn draft(s: &mut Session, spectral: bool) -> Value {
    let mut model = json!({"channels":[0,1],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"});
    if spectral {
        model["method"] = json!("ls");
        model["source_channels"] = json!([ch("X-A"), ch("Y-A")]);
        model["residual_matrix"] = json!([[1., -0.1], [0.2, 1.]]);
    }
    call(s, "compensate", model);
    let id = s.active_id.clone().unwrap();
    call(s, "open_bivariate_draft", json!({"sample_id":id}))
}
fn preview_request(o: &Value, spectral: bool, mode: &str) -> Value {
    let (x, y) = if spectral { (3, 4) } else { (0, 1) };
    json!({"sample_id":o["sample_id"],"base":o["base"],"matrix":o["matrix"],
        "mode":mode,"gate_id":null,"panels":[{"x":x,"y":y}],"max_events":101,
        "plot_type":"contour","contour_percent":10,
        "x_transform":{"type":"linear"},"y_transform":{"type":"linear"}})
}

#[test]
fn full_population_contours_ignore_point_cap_and_selected_gate_but_obey_population() {
    let mut s = fixture(401);
    add_range(&mut s, "tail", 2, 200., 400.);
    let p = &mut s.samples[0].plots[0];
    p.kind = "contour".into();
    let raw = original(&s);
    let before = format!("{s:?}");
    let first = s.view().unwrap();
    assert_eq!(format!("{s:?}"), before);
    assert_eq!(data(&first)["shown"], 100);
    assert_eq!(data(&first)["contour"]["included"], 401);
    assert_eq!(data(&first)["contour"]["population_total"], 401);
    assert!(!data(&first)["contour"]["lines"]
        .as_array()
        .unwrap()
        .is_empty());
    s.samples[0].plots[0].settings.max_points = 300;
    s.samples[0].plots[0].selected_gate_id = Some("tail".into());
    let selected = s.view().unwrap();
    assert_eq!(data(&selected)["shown"], 300);
    assert_eq!(data(&selected)["contour"], data(&first)["contour"]);
    s.samples[0].plots[0].population_gate_id = Some("tail".into());
    let population = s.view().unwrap();
    assert_eq!(data(&population)["contour"]["included"], 201);
    assert_eq!(data(&population)["contour"]["population_total"], 201);
    assert_eq!(original(&s), raw);
    assert!(s.samples[0].compensation_state.is_none());
}

#[test]
fn explicit_window_transform_exclusions_empty_and_unavailable_are_distinct() {
    let mut s = fixture(5);
    s.samples[0].original.columns[0] = vec![-1., 0., 1., 10., 100.];
    s.samples[0].original.columns[1] = vec![5.; 5];
    let p = &mut s.samples[0].plots[0];
    p.kind = "contour".into();
    p.settings.x_transform = Transform::Log10;
    p.axis_ranges.x = Some([1., 10.]);
    p.axis_ranges.y = Some([0., 10.]);
    let raw = original(&s);
    let rendered = s.view().unwrap();
    let contour = &data(&rendered)["contour"];
    assert_eq!(contour["population_total"], 5);
    assert_eq!(contour["transform_excluded"], 2);
    assert_eq!(contour["included"], 2);
    assert_eq!(contour["excluded"], 1);
    s.samples[0].plots[0].axis_ranges.x = None;
    assert_eq!(data(&s.view().unwrap())["contour"]["included"], 3);
    add_range(&mut s, "empty", 2, 50., 60.);
    s.samples[0].plots[0].population_gate_id = Some("empty".into());
    let empty = s.view().unwrap();
    assert_eq!(data(&empty)["available"], true);
    assert_eq!(data(&empty)["contour"]["included"], 0);
    assert_eq!(data(&empty)["contour"]["levels"], json!([]));
    assert_eq!(data(&empty)["contour"]["lines"], json!([]));
    assert_eq!(original(&s), raw);
    s.samples[0]
        .original
        .unavailable_channels
        .insert(1, "test derived channel unavailable".into());
    s.samples[0].original.columns[1].clear();
    let unavailable = s.view().unwrap();
    assert_eq!(data(&unavailable)["available"], false);
    assert!(data(&unavailable).get("contour").is_none());
}

#[test]
fn type_level_edits_duplicate_history_and_project_roundtrip_preserve_gates_and_raw() {
    let mut s = fixture(101);
    let id = s.samples[0].plots[0].id.clone();
    call(
        &mut s,
        "add_gate",
        json!({"plot_id":id,"name":"rectangle","shape":{"type":"rectangle","x_min":11.,"x_max":20.,"y_min":31.,"y_max":40.}}),
    );
    let gates = s.samples[0].gates.clone();
    let raw = original(&s);
    let impact = call(
        &mut s,
        "plot_kind_impact",
        json!({"plot_id":id,"kind":"contour"}),
    );
    assert_eq!(impact["requires_confirmation"], false);
    call(
        &mut s,
        "set_plot",
        json!({"plot_id":id,"kind":"contour","contour_percent":5}),
    );
    assert_eq!(s.samples[0].gates, gates);
    call(&mut s, "undo_edit", json!({}));
    assert_eq!(s.samples[0].plots[0].kind, "scatter");
    call(&mut s, "redo_edit", json!({}));
    assert_eq!(s.samples[0].plots[0].kind, "contour");
    assert_eq!(s.samples[0].plots[0].contour_percent, 5);
    call(&mut s, "duplicate_plot", json!({"plot_id":id}));
    assert_eq!(s.samples[0].plots.last().unwrap().contour_percent, 5);
    assert_eq!(s.samples[0].plots.last().unwrap().kind, "contour");
    let accepted = s.samples[0].plots.clone();
    let text = s.export_project().unwrap();
    let saved: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(saved["version"], 39);
    assert!(saved["session"]["samples"][0]["plots"][0]
        .get("contour")
        .is_none());
    let mut reopened = Session::default();
    reopened.import_project(&text).unwrap();
    assert_eq!(reopened.samples[0].plots, accepted);
    assert_eq!(reopened.samples[0].gates, gates);
    assert_eq!(original(&reopened), raw);
    call(&mut s, "set_plot", json!({"plot_id":id,"kind":"density"}));
    assert_eq!(s.samples[0].gates, gates);
    assert_eq!(s.samples[0].plots[0].contour_percent, 5);
}

#[test]
fn invalid_levels_and_legacy_schema_smuggling_leave_entire_session_unchanged() {
    let mut s = fixture(20);
    let id = s.samples[0].plots[0].id.clone();
    for percent in [0, 3, 100] {
        let before = format!("{s:?}");
        assert!(s
            .dispatch(
                "create_plot",
                json!({"kind":"contour","contour_percent":percent})
            )
            .is_err());
        assert_eq!(format!("{s:?}"), before);
        assert!(s
            .dispatch(
                "set_plot",
                json!({"plot_id":id,"kind":"contour","contour_percent":percent})
            )
            .is_err());
        assert_eq!(format!("{s:?}"), before);
    }
    let mut saved: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert!(saved["version"].as_u64().unwrap() < 39);
    saved["version"] = json!(38);
    let baseline = format!("{s:?}");
    saved["session"]["samples"][0]["plots"][0]["kind"] = json!("contour");
    assert!(s
        .import_project(&saved.to_string())
        .unwrap_err()
        .contains("39"));
    assert_eq!(format!("{s:?}"), baseline);
    saved["session"]["samples"][0]["plots"][0]["kind"] = json!("scatter");
    saved["session"]["samples"][0]["plots"][0]["contour_percent"] = json!(10);
    assert!(s
        .import_project(&saved.to_string())
        .unwrap_err()
        .contains("39"));
    assert_eq!(format!("{s:?}"), baseline);
}

#[test]
fn bivariate_contours_use_fixed_tail_and_each_compensation_mode_without_mutation() {
    for spectral in [false, true] {
        let mut s = fixture(211);
        let o = draft(&mut s, spectral);
        let baseline = format!("{s:?}");
        for mode in ["editing", "pre_editing", "blank"] {
            let mut request = preview_request(&o, spectral, mode);
            request["matrix"] = if spectral {
                json!([[1., -0.25], [0.3, 1.]])
            } else {
                json!([[1., 0.25], [0.3, 1.]])
            };
            let v = call(&mut s, "preview_bivariate_draft", request);
            let panel = &v["panels"][0]["data"];
            assert_eq!(v["preview_events"], 101);
            assert_eq!(panel["population_total"], 211);
            assert_eq!(panel["contour"]["population_total"], 101);
            assert_eq!(panel["contour"]["included"], 101);
            assert_eq!(panel["indices"][0], 110);
            assert_eq!(panel["indices"][100], 210);
            // Independent accepted/candidate inverses at the first retained row.
            let raw = &s.samples[0].original.columns;
            let (mut x, mut y) = (raw[0][110] as f64, raw[1][110] as f64);
            if spectral {
                (x, y) = (
                    ((x - 0.1 * y) / 0.98) as f32 as f64,
                    ((y - 0.2 * x) / 0.98) as f32 as f64,
                );
            }
            let (a, b) = match mode {
                "blank" => (0., 0.),
                "pre_editing" => {
                    if spectral {
                        (-0.1, 0.2)
                    } else {
                        (0.1, 0.2)
                    }
                }
                _ => {
                    if spectral {
                        (-0.25, 0.3)
                    } else {
                        (0.25, 0.3)
                    }
                }
            };
            let expected = [(x - a * y) / (1. - a * b), (y - b * x) / (1. - a * b)];
            for (axis, expected) in expected.into_iter().enumerate() {
                let actual = panel["points"][0][axis].as_f64().unwrap();
                assert!(
                    (actual - expected).abs() < 1e-4,
                    "{spectral} {mode}: {actual} != {expected}"
                );
            }
            assert_eq!(format!("{s:?}"), baseline);
        }
        let mut zero = preview_request(&o, spectral, "editing");
        zero["max_events"] = json!(0);
        let empty = call(&mut s, "preview_bivariate_draft", zero);
        assert_eq!(empty["panels"][0]["data"]["contour"]["included"], 0);
        assert_eq!(format!("{s:?}"), baseline);
    }
}

#[test]
fn bivariate_create_keeps_level_and_stale_draft_failure_is_atomic() {
    let mut s = fixture(111);
    let o = draft(&mut s, true);
    let mut create = preview_request(&o, true, "editing");
    for key in ["max_events", "mode", "plot_type"] {
        create.as_object_mut().unwrap().remove(key);
    }
    create["kind"] = json!("contour");
    create["contour_percent"] = json!(2);
    create["matrix"] = json!([[1., -0.3], [0.25, 1.]]);
    let raw = original(&s);
    let before_count = s.samples[0].plots.len();
    call(&mut s, "create_bivariate_plots", create.clone());
    let p = s.samples[0].plots.last().unwrap();
    assert_eq!(p.kind, "contour");
    assert_eq!(p.contour_percent, 2);
    assert_eq!(data(&s.view().unwrap())["contour"]["included"], 111);
    let accepted = format!("{s:?}");
    assert!(s.dispatch("create_bivariate_plots", create).is_err());
    assert_eq!(format!("{s:?}"), accepted);
    call(&mut s, "undo_edit", json!({}));
    assert_eq!(s.samples[0].plots.len(), before_count);
    call(&mut s, "redo_edit", json!({}));
    assert_eq!(s.samples[0].plots.last().unwrap().contour_percent, 2);
    assert_eq!(original(&s), raw);
}

#[test]
fn bivariate_contour_population_precedes_the_per_panel_drawing_budget() {
    let mut s = fixture(50_007);
    let o = draft(&mut s, false);
    let mut request = preview_request(&o, false, "editing");
    request["max_events"] = json!(50_000);
    request["panels"] = json!([{"x":0,"y":1},{"x":1,"y":0}]);
    let before = format!("{s:?}");
    let rendered = call(&mut s, "preview_bivariate_draft", request);
    assert_eq!(rendered["preview_events"], 50_000);
    for panel in rendered["panels"].as_array().unwrap() {
        let data = &panel["data"];
        assert_eq!(data["shown"], 40_000);
        assert_eq!(data["contour"]["included"], 50_000);
        assert_eq!(data["contour"]["population_total"], 50_000);
        assert_eq!(data["population_total"], 50_007);
        assert!(data["indices"]
            .as_array()
            .unwrap()
            .iter()
            .all(|i| i.as_u64().unwrap() >= 7));
    }
    assert_eq!(format!("{s:?}"), before);
}

#[test]
fn display_only_contour_preferences_upgrade_schema_without_invalidating_draft() {
    let mut s = fixture(17);
    let o = draft(&mut s, false);
    let scientific = format!("{:?}", s.samples);
    let history = format!("{:?}{:?}", s.edit_history, s.compensation_history);
    let mut settings = call(&mut s, "open_bivariate_settings", json!({}));
    assert!(settings.get("contour_percent").is_none());
    settings["plot_type"] = json!("contour");
    settings["contour_percent"] = json!(5);
    call(&mut s, "set_bivariate_settings", settings.clone());
    assert_eq!(format!("{:?}", s.samples), scientific);
    assert_eq!(
        format!("{:?}{:?}", s.edit_history, s.compensation_history),
        history
    );
    let text = s.export_project().unwrap();
    let mut project: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(project["version"], 39);
    assert_eq!(
        project["session"]["bivariate_settings"]["contour_percent"],
        5
    );
    let mut reopened = Session::default();
    reopened.import_project(&text).unwrap();
    assert_eq!(
        call(&mut reopened, "open_bivariate_settings", json!({})),
        settings
    );
    call(
        &mut s,
        "preview_bivariate_draft",
        preview_request(&o, false, "editing"),
    );
    project["version"] = json!(38);
    let before = format!("{s:?}");
    assert!(s
        .import_project(&project.to_string())
        .unwrap_err()
        .contains("39"));
    assert_eq!(format!("{s:?}"), before);
}
