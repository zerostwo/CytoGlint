use flow_core::{
    auto_compensation_live::{AutoCompensationSetup, FitStatus},
    fcs,
    session::Session,
};
use serde_json::{json, Value};
fn setup() -> (Session, Value) {
    let mut s = Session::default();
    let mut controls = vec![];
    for i in 1..=2 {
        let bytes = std::fs::read(format!("../../fixtures/mock-live-auto-fl{i}.fcs")).unwrap();
        s.add_dataset(fcs::parse_fcs(&bytes, "control").unwrap())
            .unwrap();
        let sample = s.active().unwrap();
        let id = sample.id.clone();
        let p = sample.active_plot_id.clone().unwrap();
        let x = sample
            .original
            .channels
            .iter()
            .position(|c| c.name == "FSC-A")
            .unwrap();
        s.dispatch("set_plot",json!({"plot_id":p,"kind":"histogram","settings":{"x":x,"y":x,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
        let mut gates = vec![];
        for (name, min, max) in [("negative", 0, 1), ("positive", 1, 2)] {
            s.dispatch(
                "add_gate",
                json!({"plot_id":p,"name":name,"shape":{"type":"range","min":min,"max":max}}),
            )
            .unwrap();
            gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
        }
        controls.push(json!({"parameter":format!("FL{i}-A"),"sample_id":id,"negative_gate_id":gates[0],"positive_gate_id":gates[1],"statistic":"median"}));
    }
    s.add_dataset(
        fcs::parse_fcs(
            include_bytes!("../../../fixtures/mock-auto-comp-target.fcs"),
            "target",
        )
        .unwrap(),
    )
    .unwrap();
    let req = json!({"target_sample_id":s.active_id,"controls":controls});
    s.dispatch("apply_auto_compensation", req.clone()).unwrap();
    (s, req)
}
fn select(s: &mut Session, id: &Value) {
    s.dispatch("select_sample", json!({"id":id})).unwrap();
}
fn gate(s: &mut Session, r: &Value, i: usize, min: f64, max: f64) {
    select(s, &r["controls"][i]["sample_id"]);
    s.dispatch("set_gate",json!({"id":r["controls"][i]["positive_gate_id"],"shape":{"type":"range","min":min,"max":max}})).unwrap();
}
fn target<'a>(s: &'a Session, r: &Value) -> &'a flow_core::session::Sample {
    s.samples
        .iter()
        .find(|v| v.id == r["target_sample_id"].as_str().unwrap())
        .unwrap()
}
fn plan<'a>(s: &'a Session, r: &Value) -> &'a AutoCompensationSetup {
    target(s, r).auto_compensation.as_ref().unwrap()
}
fn matrix(s: &Session, r: &Value, a: f64, b: f64) {
    let m = &target(s, r).compensation_state.as_ref().unwrap().matrix;
    assert!((m[1][0] - a).abs() < 1e-6, "{:?}", m);
    assert!((m[0][1] - b).abs() < 1e-6, "{:?}", m);
}
fn manual(s: &mut Session, r: &Value, a: f64) {
    select(s, &r["target_sample_id"]);
    s.dispatch(
        "quick_compensate",
        json!({"source":2,"target":3,"percent":a*100.}),
    )
    .unwrap();
}
fn live(s: &mut Session, r: &Value, command: &str) {
    s.dispatch(command, json!({"target_sample_id":r["target_sample_id"]}))
        .unwrap();
}

fn zero_setup() -> (Session, Value) {
    let (mut s, mut r) = setup();
    r["empty_population_policy"] = json!("zero_statistics");
    s.dispatch("apply_auto_compensation", r.clone()).unwrap();
    (s, r)
}

#[test]
fn empty_positive_refits_automatic_rows_and_propagates_reordered_recipient() {
    let (mut s, r) = zero_setup();
    s.dispatch(
        "set_compensation_control",
        json!({"source_id":r["target_sample_id"]}),
    )
    .unwrap();
    s.add_dataset(
        fcs::parse_fcs(
            include_bytes!("../../../fixtures/mock-live-auto-fl2.fcs"),
            "recipient",
        )
        .unwrap(),
    )
    .unwrap();
    let recipient = s.active_id.clone().unwrap();
    s.dispatch("share_compensation", json!({"source_id":r["target_sample_id"],"target_ids":[recipient],"mode":"link","scope":"all"})).unwrap();
    let raw: Vec<_> = s
        .samples
        .iter()
        .map(|sample| serde_json::to_value(&sample.original).unwrap())
        .collect();
    gate(&mut s, &r, 0, 7., 8.);
    matrix(&s, &r, 0., 0.1);
    assert_eq!(plan(&s, &r).status, FitStatus::Valid);
    let report = &plan(&s, &r).report;
    assert_eq!(report["populations"][0]["positive_events"], 0);
    assert!(report["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w.as_str().unwrap().contains("empty positive")));
    let linked = s.samples.iter().find(|v| v.id == recipient).unwrap();
    let model = linked.compensation_state.as_ref().unwrap();
    assert_eq!(model.channels, vec![3, 0]);
    assert_eq!(model.matrix[1][0], 0.);
    // Independent two-channel inverse: removing first-source spill leaves y unchanged.
    for sample in [target(&s, &r), linked] {
        let model = sample.compensation_state.as_ref().unwrap();
        let (x, y) = (model.channels[0], model.channels[1]);
        for i in 0..sample.original.events() {
            let expected =
                sample.original.columns[x][i] as f64 - 0.1 * sample.original.columns[y][i] as f64;
            assert!((sample.data().columns[x][i] as f64 - expected).abs() < 0.001);
            assert_eq!(
                sample.data().columns[y][i].to_bits(),
                sample.original.columns[y][i].to_bits()
            );
        }
    }
    s.dispatch("undo_edit", json!({})).unwrap();
    matrix(&s, &r, 0.2, 0.1);
    s.dispatch("redo_edit", json!({})).unwrap();
    matrix(&s, &r, 0., 0.1);
    for (sample, original) in s.samples.iter().zip(raw) {
        assert_eq!(serde_json::to_value(&sample.original).unwrap(), original);
    }
}

#[test]
fn empty_positive_keeps_manual_applied_until_returned_to_zero_baseline() {
    let (mut s, r) = zero_setup();
    manual(&mut s, &r, 0.25);
    gate(&mut s, &r, 0, 7., 8.);
    matrix(&s, &r, 0.25, 0.1);
    assert_eq!(plan(&s, &r).status, FitStatus::Valid);
    assert_eq!(
        plan(&s, &r).automatic_model.as_ref().unwrap().matrix[1][0],
        0.
    );
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    matrix(&reopened, &r, 0.25, 0.1);
    assert_eq!(plan(&reopened, &r).manual_parameters, vec!["FL1-A"]);
    live(&mut reopened, &r, "resume_auto_compensation");
    matrix(&reopened, &r, 0., 0.1);
    reopened.dispatch("undo_compensation", json!({})).unwrap();
    matrix(&reopened, &r, 0.25, 0.1);
}

#[test]
fn empty_shared_negative_fits_from_positive_centers_and_reports_each_control() {
    let (mut s, mut r) = zero_setup();
    select(&mut s, &r["controls"][0]["sample_id"]);
    s.dispatch("set_gate", json!({"id":r["controls"][0]["negative_gate_id"],"shape":{"type":"range","min":7.,"max":8.}})).unwrap();
    r["universal_negative"] = json!({"sample_id":r["controls"][0]["sample_id"],"gate_id":r["controls"][0]["negative_gate_id"]});
    let report = s
        .dispatch("calculate_auto_compensation", r.clone())
        .unwrap();
    for pair in report["pairs"].as_array().unwrap() {
        assert_eq!(pair["estimate"]["negative_count"], 0);
        assert_eq!(pair["estimate"]["negative_x"], 0.);
        assert_eq!(pair["estimate"]["negative_y"], 0.);
        assert_eq!(pair["estimate"]["last_negative_residual"], 0.);
        assert!(pair["estimate"]["coefficient"].as_f64().unwrap() > 0.);
    }
    s.dispatch("apply_auto_compensation", r.clone()).unwrap();
    assert_eq!(plan(&s, &r).status, FitStatus::Valid);
    assert_eq!(
        report["populations"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|p| p["negative_events"] == 0)
            .count(),
        2
    );
}

#[test]
fn zero_policy_is_versioned_and_missing_gate_remains_distinct() {
    let (mut s, r) = zero_setup();
    gate(&mut s, &r, 0, 7., 8.);
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(project["version"], 27);
    let mut loaded = Session::default();
    loaded.import_project(&project.to_string()).unwrap();
    matrix(&loaded, &r, 0., 0.1);
    let before = loaded.export_project().unwrap();
    project["version"] = json!(26);
    assert!(loaded
        .import_project(&project.to_string())
        .unwrap_err()
        .contains("version 27"));
    assert_eq!(before, loaded.export_project().unwrap());
    project["version"] = json!(27);
    project["session"]["samples"][2]["auto_compensation"]["input"]["empty_population_policy"] =
        json!("unknown");
    assert!(loaded.import_project(&project.to_string()).is_err());
    assert_eq!(before, loaded.export_project().unwrap());
    select(&mut s, &r["controls"][0]["sample_id"]);
    s.dispatch(
        "delete_gate",
        json!({"id":r["controls"][0]["positive_gate_id"]}),
    )
    .unwrap();
    assert_eq!(plan(&s, &r).status, FitStatus::Invalid);
    matrix(&s, &r, 0., 0.1);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(plan(&s, &r).status, FitStatus::Valid);
}
#[test]
fn gate_refits_preserve_manual_columns_and_both_histories_use_current_gates() {
    let (mut s, r) = setup();
    gate(&mut s, &r, 0, 2., 3.);
    matrix(&s, &r, 0.4, 0.1);
    manual(&mut s, &r, 0.25);
    gate(&mut s, &r, 0, 1., 2.);
    gate(&mut s, &r, 1, 2., 3.);
    matrix(&s, &r, 0.25, 0.3);
    assert_eq!(plan(&s, &r).manual_parameters, vec!["FL1-A"]);
    s.dispatch("undo_edit", json!({})).unwrap();
    matrix(&s, &r, 0.25, 0.1);
    s.dispatch("redo_edit", json!({})).unwrap();
    matrix(&s, &r, 0.25, 0.3);
    // Gate edits did not add compensation history: undo reaches the manual commit.
    s.dispatch("undo_compensation", json!({})).unwrap();
    matrix(&s, &r, 0.2, 0.3);
    assert!(plan(&s, &r).manual_parameters.is_empty());
    s.dispatch("redo_compensation", json!({})).unwrap();
    matrix(&s, &r, 0.25, 0.3);
    live(&mut s, &r, "resume_auto_compensation");
    matrix(&s, &r, 0.2, 0.3);
    s.dispatch("undo_compensation", json!({})).unwrap();
    matrix(&s, &r, 0.25, 0.3);
    assert_eq!(plan(&s, &r).manual_parameters, vec!["FL1-A"]);
}

#[test]
fn axis_history_does_not_restore_stale_manual_b_when_current_controls_refit_history() {
    let (mut s, r) = setup();
    select(&mut s, &r["target_sample_id"]);
    s.dispatch(
        "set_compensation_control",
        json!({"source_id":r["target_sample_id"]}),
    )
    .unwrap();
    let p = s.active().unwrap().plots[0].id.clone();
    let settings = json!({"x":2,"y":3,"x_transform":{"type":"linear"},
        "y_transform":{"type":"logicle","t":100000.,"m":5.,"w":0.5,"a":0.},"max_points":100});
    s.dispatch(
        "set_plot",
        json!({"plot_id":p,"settings":settings,
        "axis_ranges":{"x":[0.,100000.],"y":[-50000.,100000.]}}),
    )
    .unwrap();
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":p,"settings":settings,
        "logicle":{"axis":"y","mode":"below_zero","magnitude":12345.}}),
    )
    .unwrap();
    manual(&mut s, &r, 0.25);
    gate(&mut s, &r, 1, 2., 3.); // independent live fit changes the other source column
    for (command, a) in [("undo_compensation", 0.2), ("redo_compensation", 0.25)] {
        s.dispatch(command, json!({})).unwrap();
        matrix(&s, &r, a, 0.3);
        let sample = target(&s, &r);
        let data = sample.data();
        let expected = flow_core::auto_gate_histogram::source_auto_logicle(
            &data.columns[3],
            data.channels[3].range,
        )
        .unwrap();
        let plot = sample.plots.iter().find(|q| q.id == p).unwrap();
        assert_eq!(plot.settings.y_transform, expected.transform);
        assert_ne!(
            plot.logicle_settings[&3]
                .source
                .as_ref()
                .unwrap()
                .below_zero,
            12345.
        );
        for i in 0..data.events() {
            let x = sample.original.columns[2][i] as f64;
            let y = sample.original.columns[3][i] as f64;
            let expected = (y - a * x) / (1. - a * 0.3);
            assert!((data.columns[3][i] as f64 - expected).abs() < 0.01);
        }
    }
}
#[test]
fn manual_column_stays_manual_when_new_baseline_matches_until_explicit_refresh() {
    let (mut s, r) = setup();
    manual(&mut s, &r, 0.4);
    gate(&mut s, &r, 0, 2., 3.);
    assert_eq!(plan(&s, &r).manual_parameters, vec!["FL1-A"]);
    matrix(&s, &r, 0.4, 0.1);
    live(&mut s, &r, "refresh_auto_compensation");
    assert!(plan(&s, &r).manual_parameters.is_empty());
    gate(&mut s, &r, 0, 1., 2.);
    matrix(&s, &r, 0.2, 0.1);
}
#[test]
fn clear_holds_identity_until_resume_and_detach_stops_refits() {
    let (mut s, r) = setup();
    s.dispatch("reset_compensation", json!({})).unwrap();
    assert!(target(&s, &r).compensation_state.is_none());
    assert_eq!(plan(&s, &r).manual_parameters.len(), 2);
    gate(&mut s, &r, 0, 2., 3.);
    assert!(target(&s, &r).compensation_state.is_none());
    live(&mut s, &r, "resume_auto_compensation");
    matrix(&s, &r, 0.4, 0.1);
    live(&mut s, &r, "clear_auto_compensation_setup");
    gate(&mut s, &r, 0, 1., 2.);
    matrix(&s, &r, 0.4, 0.1);
    assert!(target(&s, &r).auto_compensation.is_none());
}
#[test]
fn empty_and_deleted_controls_invalidate_reload_and_undo_recover() {
    for delete in [false, true] {
        let (mut s, r) = setup();
        if delete {
            select(&mut s, &r["controls"][0]["sample_id"]);
            s.dispatch(
                "delete_gate",
                json!({"id":r["controls"][0]["positive_gate_id"]}),
            )
            .unwrap();
        } else {
            gate(&mut s, &r, 0, 7., 8.);
        }
        assert_eq!(plan(&s, &r).status, FitStatus::Invalid);
        assert!(plan(&s, &r).automatic_model.is_none());
        assert!(plan(&s, &r).report.is_null());
        matrix(&s, &r, 0.2, 0.1);
        let saved = s.export_project().unwrap();
        let mut loaded = Session::default();
        loaded.import_project(&saved).unwrap();
        assert_eq!(plan(&loaded, &r).status, FitStatus::Invalid);
        matrix(&loaded, &r, 0.2, 0.1);
        assert!(s
            .dispatch(
                "resume_auto_compensation",
                json!({"target_sample_id":r["target_sample_id"]})
            )
            .is_err());
        assert_eq!(s.export_project().unwrap(), saved);
        s.dispatch("undo_edit", json!({})).unwrap();
        assert_eq!(plan(&s, &r).status, FitStatus::Valid);
        matrix(&s, &r, 0.2, 0.1);
    }
}
#[test]
fn project_rebuilds_untrusted_baseline_and_rejects_malformed_setup_atomically() {
    let (mut s, r) = setup();
    manual(&mut s, &r, 0.25);
    gate(&mut s, &r, 1, 2., 3.);
    let saved = s.export_project().unwrap();
    let mut project: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(project["version"], 14);
    project["session"]["samples"][2]["auto_compensation"]["automatic_model"]["matrix"] =
        json!([[1, 0.91], [0.92, 1]]);
    project["session"]["samples"][2]["auto_compensation"]["report"] = json!({"forged":true});
    s.import_project(&project.to_string()).unwrap();
    matrix(&s, &r, 0.25, 0.3);
    assert!((plan(&s, &r).automatic_model.as_ref().unwrap().matrix[1][0] - 0.2).abs() < 1e-6);
    assert!(plan(&s, &r).report.get("pairs").is_some());
    let good = s.export_project().unwrap();
    for variant in 0..5 {
        let mut bad: Value = serde_json::from_str(&good).unwrap();
        let p = &mut bad["session"]["samples"][2]["auto_compensation"];
        match variant {
            0 => p["manual_parameters"] = json!(["missing"]),
            1 => p["input"]["target_sample_id"] = json!("missing"),
            2 => p["input"]["controls"][0]["sample_id"] = json!("missing"),
            3 => p["input"]["controls"][0]["positive_gate_id"] = json!("missing"),
            _ => bad["version"] = json!(4),
        }
        assert!(s.import_project(&bad.to_string()).is_err());
        assert_eq!(s.export_project().unwrap(), good);
    }
}
#[test]
fn spectral_replacement_holds_setup_and_retains_spectral_model() {
    let (mut s, r) = setup();
    s.dispatch(
        "compensate",
        json!({"channels":[2,3],"matrix":[[1,0.1],[0.2,1]],"method":"ls"}),
    )
    .unwrap();
    assert_eq!(plan(&s, &r).status, FitStatus::Invalid);
    assert_eq!(plan(&s, &r).manual_parameters.len(), 2);
    gate(&mut s, &r, 0, 2., 3.);
    assert_eq!(
        target(&s, &r).compensation_state.as_ref().unwrap().method,
        "ls"
    );
    assert_eq!(plan(&s, &r).status, FitStatus::Invalid);
}
#[test]
fn linked_recipients_propagate_and_failed_remap_rolls_back_gate_and_history() {
    let (mut s, r) = setup();
    s.dispatch(
        "set_compensation_control",
        json!({"source_id":r["target_sample_id"]}),
    )
    .unwrap();
    s.add_dataset(
        fcs::parse_fcs(
            include_bytes!("../../../fixtures/mock-live-auto-fl2.fcs"),
            "recipient",
        )
        .unwrap(),
    )
    .unwrap();
    let recipient = s.active_id.clone().unwrap();
    s.dispatch("share_compensation",json!({"source_id":r["target_sample_id"],"target_ids":[recipient],"mode":"link","scope":"all"})).unwrap();
    gate(&mut s, &r, 0, 2., 3.);
    let model = s
        .samples
        .last()
        .unwrap()
        .compensation_state
        .as_ref()
        .unwrap();
    assert_eq!(model.channels, vec![3, 0]);
    assert!((model.matrix[1][0] - 0.4).abs() < 1e-6);
    // Simulate a corrupted linked recipient mapping: the entire edit must roll back.
    s.samples.last_mut().unwrap().original.channels[0].name = "missing FL2".into();
    select(&mut s, &r["controls"][0]["sample_id"]);
    let before = s.export_project().unwrap();
    let history = s.view().unwrap()["edit_history"].clone();
    assert!(s.dispatch("set_gate",json!({"id":r["controls"][0]["positive_gate_id"],"shape":{"type":"range","min":1,"max":2}})).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.view().unwrap()["edit_history"], history);
}
#[test]
fn prospective_linked_compensation_invalidates_dependent_raw_axis_setup() {
    let (mut s, r) = setup();
    select(&mut s, &r["controls"][0]["sample_id"]);
    s.dispatch("create_plot",json!({"sample_id":r["controls"][0]["sample_id"],"kind":"histogram","settings":{"x":2,"y":2,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    let p = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("add_gate",json!({"plot_id":p,"name":"Raw fluorescence positive","shape":{"type":"range","min":1000,"max":1100}})).unwrap();
    let fluorescence_gate = s.active().unwrap().gates.last().unwrap().id.clone();
    s.add_dataset(
        fcs::parse_fcs(
            include_bytes!("../../../fixtures/mock-auto-comp-target.fcs"),
            "second target",
        )
        .unwrap(),
    )
    .unwrap();
    let mut second = r.clone();
    second["target_sample_id"] = json!(s.active_id);
    second["controls"][0]["positive_gate_id"] = json!(fluorescence_gate);
    s.dispatch("apply_auto_compensation", second.clone())
        .unwrap();
    assert_eq!(plan(&s, &second).status, FitStatus::Valid);
    let original_model = target(&s, &second).compensation_state.clone();
    s.dispatch(
        "set_compensation_control",
        json!({"source_id":r["target_sample_id"]}),
    )
    .unwrap();
    s.dispatch("share_compensation",json!({"source_id":r["target_sample_id"],"target_ids":[r["controls"][0]["sample_id"]],"mode":"link","scope":"all"})).unwrap();
    assert_eq!(plan(&s, &second).status, FitStatus::Invalid);
    assert!(plan(&s, &second)
        .error
        .as_ref()
        .unwrap()
        .contains("compensated parameters"));
    assert_eq!(target(&s, &second).compensation_state, original_model);
}
#[test]
fn f6_manual_comparison_uses_raw_ratio_rounding_and_partial_resume_preserves_other_column() {
    use flow_core::auto_compensation_live::same_display_ratio;
    assert!(same_display_ratio(0.2000001, 0.2000002));
    assert!(!same_display_ratio(0.20000049, 0.20000051));
    let (mut s, r) = setup();
    manual(&mut s, &r, 0.25);
    s.dispatch(
        "quick_compensate",
        json!({"source":3,"target":2,"percent":35}),
    )
    .unwrap();
    assert_eq!(plan(&s, &r).manual_parameters.len(), 2);
    s.dispatch(
        "resume_auto_compensation",
        json!({"target_sample_id":r["target_sample_id"],"parameters":["FL1-A"]}),
    )
    .unwrap();
    matrix(&s, &r, 0.2, 0.35);
    assert_eq!(plan(&s, &r).manual_parameters, vec!["FL2-A"]);
}
#[test]
fn logical_control_operand_edits_refit_and_undo_without_touching_other_sources() {
    let (mut s, mut r) = setup();
    select(&mut s, &r["controls"][0]["sample_id"]);
    let p = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":p,"name":"Alternate positive","shape":{"type":"range","min":2,"max":3}}),
    )
    .unwrap();
    let alternate = s.active().unwrap().gates.last().unwrap().id.clone();
    s.dispatch("create_logical_gate",json!({"name":"Either positive","logic":{"op":"or","left_id":r["controls"][0]["positive_gate_id"],"right_id":alternate}})).unwrap();
    r["controls"][0]["positive_gate_id"] = json!(s.active().unwrap().gates.last().unwrap().id);
    s.dispatch("apply_auto_compensation", r.clone()).unwrap();
    matrix(&s, &r, 0.3, 0.1);
    select(&mut s, &r["controls"][0]["sample_id"]);
    s.dispatch(
        "set_gate",
        json!({"id":alternate,"shape":{"type":"range","min":8,"max":9}}),
    )
    .unwrap();
    matrix(&s, &r, 0.2, 0.1);
    s.dispatch("undo_edit", json!({})).unwrap();
    matrix(&s, &r, 0.3, 0.1);
}
#[test]
fn manual_edit_protects_entire_source_column_across_three_fluorescence_channels() {
    use flow_core::model::{Channel, Dataset};
    let initial = [[1., 0.1, 0.05], [0.2, 1., 0.07], [0.3, 0.15, 1.]];
    let alternate = [[1., 0.2, 0.1], [0.4, 1., 0.14], [0.6, 0.3, 1.]];
    let mut s = Session::default();
    let mut controls = vec![];
    for source in 0..3 {
        let mut columns = vec![vec![]; 5];
        for band in 0..3 {
            for _ in 0..10 {
                columns[0].push(band as f32 + 0.25);
                columns[1].push(1.);
                for receiver in 0..3 {
                    let value = if band == 0 {
                        10.
                    } else {
                        10. + 1000.
                            * if band == 1 {
                                initial[receiver][source]
                            } else {
                                alternate[receiver][source]
                            }
                    };
                    columns[receiver + 2].push(value);
                }
            }
        }
        let channels = ["FSC-A", "SSC-A", "FL1-A", "FL2-A", "FL3-A"]
            .into_iter()
            .map(|name| Channel {
                name: name.into(),
                label: name.into(),
                range: 10000.,
            })
            .collect();
        s.add_dataset(Dataset {
            unavailable_channels: Default::default(),
            name: format!("control {source}"),
            channels,
            columns,
            metadata: Default::default(),
        })
        .unwrap();
        let id = s.active_id.clone().unwrap();
        let p = s.active().unwrap().active_plot_id.clone().unwrap();
        s.dispatch("set_plot",json!({"plot_id":p,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
        let mut gates = vec![];
        for (name, min, max) in [("negative", 0, 1), ("positive", 1, 2)] {
            s.dispatch(
                "add_gate",
                json!({"plot_id":p,"name":name,"shape":{"type":"range","min":min,"max":max}}),
            )
            .unwrap();
            gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
        }
        controls.push(json!({"parameter":format!("FL{}-A",source+1),"sample_id":id,"negative_gate_id":gates[0],"positive_gate_id":gates[1],"statistic":"mean"}));
    }
    let target_data = s.samples[0].original.clone();
    s.add_dataset(target_data).unwrap();
    let r = json!({"target_sample_id":s.active_id,"controls":controls});
    s.dispatch("apply_auto_compensation", r.clone()).unwrap();
    manual(&mut s, &r, 0.25);
    gate(&mut s, &r, 0, 2., 3.);
    gate(&mut s, &r, 1, 2., 3.);
    let applied = &target(&s, &r).compensation_state.as_ref().unwrap().matrix;
    let baseline = &plan(&s, &r).automatic_model.as_ref().unwrap().matrix;
    assert!((baseline[1][0] - 0.4).abs() < 1e-12);
    assert!((baseline[2][0] - 0.6).abs() < 1e-12);
    assert!((applied[1][0] - 0.25).abs() < 1e-12);
    assert!((applied[2][0] - 0.3).abs() < 1e-12);
    assert!((applied[0][1] - 0.2).abs() < 1e-12);
    assert!((applied[2][1] - 0.3).abs() < 1e-12);
    assert_eq!(plan(&s, &r).manual_parameters, vec!["FL1-A"]);
}

fn group_setup() -> (Session, Value, String) {
    let (mut s, r) = setup();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(target(&s, &r).auto_compensation.is_none());
    s.add_dataset(
        fcs::parse_fcs(
            include_bytes!("../../../fixtures/mock-live-auto-fl2.fcs"),
            "recipient",
        )
        .unwrap(),
    )
    .unwrap();
    let recipient = s.active_id.clone().unwrap();
    select(&mut s, &r["target_sample_id"]);
    (s, r, recipient)
}

#[test]
fn group_preview_calculation_registration_and_links_form_a_single_undo_step() {
    let (mut s, r, id) = group_setup();
    let original = serde_json::to_value(&s).unwrap();
    let n = s.compensation_history.len();
    let p = s
        .dispatch("preview_auto_group", json!({"input":r}))
        .unwrap();
    let links = &p["group_links"];
    assert_eq!(links["excluded"].as_array().unwrap().len(), 2);
    assert_eq!(links["rows"].as_array().unwrap().len(), 1);
    assert_eq!(links["rows"][0]["sample_id"], id);
    assert!(
        links["rows"][0]["blocked"].is_null(),
        "{:?}",
        links["rows"][0]["blocked"]
    );
    assert_eq!(serde_json::to_value(&s).unwrap(), original);
    assert_eq!(n, s.compensation_history.len());
    let req = json!({"input":r,"base":links["base"]});
    s.dispatch("apply_auto_group", req.clone()).unwrap();
    assert_eq!(s.compensation_history.len(), n + 1);
    assert!(target(&s, &r).compensation_control);
    assert!(target(&s, &r).auto_compensation.is_some());
    assert!(s.samples[..2]
        .iter()
        .all(|x| x.compensation_source_id.is_none() && x.compensation_state.is_none()));
    assert_eq!(
        s.samples
            .last()
            .unwrap()
            .compensation_source_id
            .as_ref()
            .unwrap(),
        &target(&s, &r).id
    );
    let accepted = serde_json::to_value(&s).unwrap();
    assert!(s.dispatch("apply_auto_group", req).is_err());
    assert_eq!(serde_json::to_value(&s).unwrap(), accepted);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(serde_json::to_value(&s).unwrap(), original);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(serde_json::to_value(&s).unwrap(), accepted);
}

#[test]
fn group_registration_rejects_changed_or_mismatched_scope_without_writes() {
    let (mut s, r, _) = group_setup();
    let p = s
        .dispatch("preview_auto_group", json!({"input":r}))
        .unwrap();
    let req = json!({"input":r,"base":p["group_links"]["base"]});
    s.samples
        .last_mut()
        .unwrap()
        .original
        .metadata
        .insert("GAIN".into(), "23".into());
    let original = serde_json::to_value(&s).unwrap();
    assert!(s.dispatch("apply_auto_group", req.clone()).is_err());
    assert!(s.dispatch("preview_auto_group", req).is_err());
    assert!(s.dispatch("apply_auto_group", json!({"input":r})).is_err());
    assert_eq!(serde_json::to_value(&s).unwrap(), original);
}

fn group_request(s: &mut Session, input: &Value) -> Value {
    let preview = s
        .dispatch("preview_auto_group", json!({"input":input}))
        .unwrap();
    let base = &preview["group_links"]["base"];
    assert!(base.is_string());
    json!({"input":input,"base":base})
}

fn group_reject(s: &mut Session, command: &str, request: Value, expected: &str) {
    let before = serde_json::to_value(&*s).unwrap();
    let past = s.compensation_history.len();
    let future = s.compensation_future.len();
    assert_eq!(s.dispatch(command, request).unwrap_err(), expected);
    assert_eq!(serde_json::to_value(&*s).unwrap(), before);
    assert_eq!(s.compensation_history.len(), past);
    assert_eq!(s.compensation_future.len(), future);
}

#[test]
fn group_publication_follows_future_compatible_fcs_only_in_the_published_scope() {
    let (mut s, r, recipient) = group_setup();
    let req = group_request(&mut s, &r);
    s.dispatch("apply_auto_group", req).unwrap();
    let source = target(&s, &r).id.clone();
    let accepted = s
        .samples
        .last()
        .unwrap()
        .compensation_state
        .clone()
        .unwrap();
    assert_eq!(accepted.channels, vec![3, 0]);
    matrix(&s, &r, 0.2, 0.1);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    let s = &mut reopened;
    // With the control selected, default imports go to the root outside the group.
    let bytes = include_bytes!("../../../fixtures/mock-live-auto-fl2.fcs");
    select(s, &r["target_sample_id"]);
    let outside = s.import_fcs("outside", bytes).unwrap();
    assert!(outside.get("compensation_inheritance").is_none());
    let outside_id = s.active_id.clone().unwrap();
    assert!(s.active().unwrap().compensation_source_id.is_none());

    select(s, &json!(recipient));
    let history = s.compensation_history.len();
    let view = s.import_fcs("same group", bytes).unwrap();
    let added = s.active_id.clone().unwrap();
    let rows = view["compensation_inheritance"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["sample_id"], added);
    assert_eq!(rows[0]["source_id"], source);
    assert_eq!(rows[0]["status"], "linked");
    assert_eq!(view["can_undo_inheritance"], true);
    assert_eq!(s.compensation_history.len(), history + 1);
    assert_eq!(
        s.active().unwrap().compensation_source_id.as_ref(),
        Some(&source)
    );
    assert_eq!(
        s.active().unwrap().compensation_state.as_ref(),
        Some(&accepted)
    );
    s.dispatch("undo_compensation", json!({})).unwrap();
    let imported = s.samples.iter().find(|x| x.id == added).unwrap();
    assert!(imported.compensation_source_id.is_none() && imported.compensation_state.is_none());
    assert_eq!(
        s.samples
            .iter()
            .find(|x| x.id == recipient)
            .unwrap()
            .compensation_source_id
            .as_ref(),
        Some(&source)
    );
    s.dispatch("redo_compensation", json!({})).unwrap();
    gate(s, &r, 0, 2., 3.);
    matrix(s, &r, 0.4, 0.1);
    for id in [&recipient, &added] {
        let linked = s.samples.iter().find(|x| x.id == *id).unwrap();
        assert_eq!(linked.compensation_source_id.as_ref(), Some(&source));
        let model = linked.compensation_state.as_ref().unwrap();
        assert_eq!(model.channels, vec![3, 0]);
        assert!((model.matrix[1][0] - 0.4).abs() < 1e-6);
    }
    assert!(s
        .samples
        .iter()
        .find(|x| x.id == outside_id)
        .unwrap()
        .compensation_source_id
        .is_none());
}

#[test]
fn group_publication_with_no_initial_recipient_still_covers_future_imports() {
    let (mut s, r) = setup();
    s.dispatch("undo_compensation", json!({})).unwrap();
    select(&mut s, &r["target_sample_id"]);
    let preview = s
        .dispatch("preview_auto_group", json!({"input":r}))
        .unwrap();
    let links = &preview["group_links"];
    assert_eq!(links["rows"], json!([]));
    assert_eq!(links["excluded"].as_array().unwrap().len(), 2);
    s.dispatch("apply_auto_group", json!({"input":r,"base":links["base"]}))
        .unwrap();
    select(&mut s, &r["controls"][0]["sample_id"]);
    let v = s
        .import_fcs(
            "first recipient",
            include_bytes!("../../../fixtures/mock-live-auto-fl2.fcs"),
        )
        .unwrap();
    assert_eq!(v["compensation_inheritance"][0]["status"], "linked");
    assert_eq!(
        s.active().unwrap().compensation_source_id.as_ref(),
        Some(&target(&s, &r).id)
    );
    assert!(s.samples[..2]
        .iter()
        .all(|x| x.compensation_source_id.is_none() && x.compensation_state.is_none()));
}

#[test]
fn group_preview_is_bound_to_control_gates_and_actual_group_membership() {
    let (mut s, r, id) = group_setup();
    let before_gate = group_request(&mut s, &r);
    gate(&mut s, &r, 0, 2., 3.);
    select(&mut s, &r["target_sample_id"]);
    let stale = "Compensation transfer changed. Preview again.";
    group_reject(&mut s, "apply_auto_group", before_gate, stale);
    // A gate rename leaves every fitted coefficient and all events unchanged.
    // A stale review must still not publish the earlier set of control gates.
    let before_rename = group_request(&mut s, &r);
    s.dispatch(
        "set_gate",
        json!({"id":r["controls"][0]["positive_gate_id"],"name":"New positive label"}),
    )
    .unwrap();
    select(&mut s, &r["target_sample_id"]);
    group_reject(&mut s, "apply_auto_group", before_rename, stale);
    let before_move = group_request(&mut s, &r);
    s.dispatch(
        "set_compensation_group",
        json!({"sample_ids":[id],"group":"Separate group"}),
    )
    .unwrap();
    select(&mut s, &r["target_sample_id"]);
    group_reject(&mut s, "apply_auto_group", before_move, stale);
    let fresh = group_request(&mut s, &r);
    s.dispatch("apply_auto_group", fresh).unwrap();
    matrix(&s, &r, 0.4, 0.1);
    let moved = s.samples.iter().find(|x| x.id == id).unwrap();
    assert!(moved.compensation_source_id.is_none() && moved.compensation_state.is_none());
}

#[test]
fn group_publication_cannot_displace_an_existing_control() {
    let (mut s, r, id) = group_setup();
    let req = group_request(&mut s, &r);
    s.dispatch("apply_auto_group", req).unwrap();
    s.dispatch("unlink_compensation", json!({"target_ids":[id]}))
        .unwrap();
    select(&mut s, &json!(id));
    let mut competing = r.clone();
    competing["target_sample_id"] = json!(id);
    let overlap = "Published compensation scopes must not overlap";
    group_reject(
        &mut s,
        "preview_auto_group",
        json!({"input":competing}),
        overlap,
    );
    group_reject(
        &mut s,
        "apply_auto_group",
        json!({"input":competing,"base":"unreviewed"}),
        overlap,
    );
    assert!(target(&s, &r).compensation_control);
    assert!(!target(&s, &competing).compensation_control);

    // A nested scope also overlaps the registered parent even though no two
    // control specimens would share the same immediate parent.
    let h = s.resolved_experiment_hierarchy();
    let parent = h
        .nodes
        .iter()
        .find(|n| n.scope_enabled)
        .unwrap()
        .parent_id
        .as_deref()
        .unwrap();
    let create = |s: &mut Session, parent: &str, kind: &str, name: &str| {
        s.dispatch(
            "create_experiment_node",
            json!({"parent_id":parent,"kind":kind,"name":name}),
        )
        .unwrap();
        s.resolved_experiment_hierarchy()
            .nodes
            .into_iter()
            .find(|n| n.name == name)
            .unwrap()
            .id
    };
    let nested = create(&mut s, parent, "group", "Child group");
    let specimen = create(&mut s, &nested, "specimen", "Second authority");
    s.dispatch(
        "move_experiment_sample",
        json!({"sample_id":id,"specimen_id":specimen}),
    )
    .unwrap();
    select(&mut s, &json!(id));
    group_reject(
        &mut s,
        "preview_auto_group",
        json!({"input":competing}),
        overlap,
    );
}
