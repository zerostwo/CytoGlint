use flow_core::{
    auto_compensation_live::FitStatus,
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};
fn dataset(source: usize) -> Dataset {
    let columns = (0..3)
        .map(|d| {
            (0..12)
                .map(|i| {
                    let noise = [9., 10., 11., 12.][i % 4];
                    let signal = if i < 4 {
                        0.
                    } else if source == 0 {
                        if i < 8 {
                            [100., 20., 30.][d]
                        } else {
                            [200., 80., 120.][d]
                        }
                    } else if i < 8 {
                        [10., 100., 40.][d]
                    } else {
                        [60., 200., 100.][d]
                    };
                    noise + signal
                })
                .collect()
        })
        .collect();
    Dataset {
        unavailable_channels: Default::default(),
        name: format!("Control {source}"),
        channels: (0..3)
            .map(|i| Channel {
                name: format!("D{i}"),
                label: format!("D{i}"),
                range: 1000.,
            })
            .collect(),
        columns,
        metadata: Default::default(),
    }
}
fn setup() -> (Session, Value) {
    let mut s = Session::default();
    let mut controls = vec![];
    for source in 0..2 {
        s.add_dataset(dataset(source)).unwrap();
        let id = s.active_id.clone().unwrap();
        let plot = s.active().unwrap().active_plot_id.clone().unwrap();
        s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":source,"y":source,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
        let mut gates = vec![];
        for (name, min, max) in [("negative", 0, 20), ("positive", 100, 120)] {
            s.dispatch(
                "add_gate",
                json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
            )
            .unwrap();
            gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
        }
        controls.push(json!({"source":{"name":format!("Dye{source}"),"label":format!("Dye{source}"),"range":1000},"sample_id":id,"positive_gate_id":gates[1],"negative":{"sample_id":id,"gate_id":gates[0]}}));
    }
    s.add_dataset(dataset(0)).unwrap();
    let r = json!({"input":{"target_sample_id":s.active_id,"detectors":["D0","D1","D2"],"controls":controls}});
    (s, r)
}
fn target<'a>(s: &'a Session, r: &Value) -> &'a Sample {
    s.samples
        .iter()
        .find(|s| s.id == r["input"]["target_sample_id"].as_str().unwrap())
        .unwrap()
}
fn action(s: &mut Session, r: &Value, cmd: &str) {
    s.dispatch(
        cmd,
        json!({"target_sample_id":r["input"]["target_sample_id"]}),
    )
    .unwrap();
}
fn gate(s: &mut Session, r: &Value, min: f64, max: f64) {
    s.dispatch(
        "select_sample",
        json!({"id":r["input"]["controls"][0]["sample_id"]}),
    )
    .unwrap();
    s.dispatch("set_gate",json!({"id":r["input"]["controls"][0]["positive_gate_id"],"shape":{"type":"range","min":min,"max":max}})).unwrap();
}
fn coefficient(s: &Session, r: &Value, value: f64) {
    let m = &target(s, r).compensation_state.as_ref().unwrap().matrix;
    assert!((m[1][0] - value).abs() < 1e-10, "{m:?}");
}
#[test]
fn preview_apply_live_gate_history_and_raw_immutability() {
    let (mut s, r) = setup();
    let original: Vec<_> = s
        .samples
        .iter()
        .map(|s| s.original.columns.clone())
        .collect();
    let preview = s
        .dispatch("calculate_reference_spectra", r.clone())
        .unwrap();
    assert_eq!(preview["valid"], true);
    assert!(target(&s, &r).reference_spectra.is_none());
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    coefficient(&s, &r, 0.2);
    let count = s.compensation_history.len();
    gate(&mut s, &r, 200., 220.);
    coefficient(&s, &r, 0.4);
    assert_eq!(count, s.compensation_history.len());
    s.dispatch("undo_edit", json!({})).unwrap();
    coefficient(&s, &r, 0.2);
    s.dispatch("redo_edit", json!({})).unwrap();
    coefficient(&s, &r, 0.4);
    assert_eq!(
        original,
        s.samples
            .iter()
            .map(|s| s.original.columns.clone())
            .collect::<Vec<_>>()
    );
}
#[test]
fn manual_mode_refresh_enable_and_manual_coefficients_follow_source_replacement() {
    let (mut s, r) = setup();
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let id = r["input"]["target_sample_id"].clone();
    s.dispatch(
        "set_reference_spectra_auto_update",
        json!({"target_sample_id":id,"enabled":false}),
    )
    .unwrap();
    gate(&mut s, &r, 200., 220.);
    coefficient(&s, &r, 0.2);
    assert!(
        target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .needs_update
    );
    action(&mut s, &r, "refresh_reference_spectra");
    coefficient(&s, &r, 0.4);
    assert!(
        !target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .needs_update
    );
    gate(&mut s, &r, 100., 120.);
    coefficient(&s, &r, 0.4);
    s.dispatch(
        "set_reference_spectra_auto_update",
        json!({"target_sample_id":id,"enabled":true}),
    )
    .unwrap();
    coefficient(&s, &r, 0.2);
    s.dispatch("select_sample", json!({"id":id})).unwrap();
    let mut model =
        serde_json::to_value(target(&s, &r).compensation_state.as_ref().unwrap()).unwrap();
    model["matrix"][1][0] = json!(0.25);
    s.dispatch("compensate", model).unwrap();
    coefficient(&s, &r, 0.25);
    gate(&mut s, &r, 200., 220.);
    coefficient(&s, &r, 0.4);
}
#[test]
fn empty_control_is_omitted_and_recovers_while_all_empty_apply_is_atomic() {
    let (mut s, r) = setup();
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    gate(&mut s, &r, 500., 600.);
    let model = target(&s, &r).compensation_state.as_ref().unwrap();
    assert_eq!(model.source_channels.as_ref().unwrap()[0].name, "Dye1");
    assert_eq!(model.matrix, vec![vec![0.1], vec![1.], vec![0.4]]);
    let p = target(&s, &r).reference_spectra.as_ref().unwrap();
    assert_eq!(p.status, FitStatus::Valid);
    assert_eq!(p.report["excluded_sources"][0]["name"], "Dye0");
    assert_eq!(p.report["controls"][0]["estimate"]["valid"], false);
    let before = s.export_project().unwrap();
    let mut empty = r.clone();
    empty["input"]["controls"] = json!([r["input"]["controls"][0]]);
    assert!(s.dispatch("apply_reference_spectra", empty).is_err());
    assert_eq!(before, s.export_project().unwrap());
    s.dispatch("undo_edit", json!({})).unwrap();
    coefficient(&s, &r, 0.2);
    assert_eq!(
        target(&s, &r).reference_spectra.as_ref().unwrap().report["excluded_sources"],
        json!([])
    );
}

#[test]
fn persisted_baseline_is_recomputed_and_manual_mode_keeps_applied() {
    let (mut s, r) = setup();
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let id = r["input"]["target_sample_id"].clone();
    s.dispatch(
        "set_reference_spectra_auto_update",
        json!({"target_sample_id":id,"enabled":false}),
    )
    .unwrap();
    gate(&mut s, &r, 200., 220.);
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let samples = project["session"]["samples"].as_array_mut().unwrap();
    let t = samples.iter_mut().find(|v| v["id"] == id).unwrap();
    t["reference_spectra"]["automatic_reference"]["matrix"] = json!([[999], [999]]);
    t["reference_spectra"]["report"] = json!({"forged":true});
    let mut restored = Session::default();
    restored
        .import_project(&serde_json::to_string(&project).unwrap())
        .unwrap();
    coefficient(&restored, &r, 0.2);
    let p = target(&restored, &r).reference_spectra.as_ref().unwrap();
    assert!((p.automatic_reference.as_ref().unwrap().matrix[1][0] - 0.4).abs() < 1e-10);
    assert!(p.needs_update);
    action(&mut restored, &r, "resume_reference_spectra");
    coefficient(&restored, &r, 0.4);
}
#[test]
fn solver_models_residuals_and_detector_source_reordering_survive_refits() {
    let (mut s, r) = setup();
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let mut m = serde_json::to_value(target(&s, &r).compensation_state.as_ref().unwrap()).unwrap();
    m["event_weight_models"] = json!([{"mfi0":0,"sd0":2,"cv_limit":0,"alpha":1,"beta":0.5},null,{"mfi0":0,"sd0":7,"cv_limit":0,"alpha":1,"beta":0.5}]);
    m["residual_matrix"] = json!([[1, 0.1], [0.2, 1]]);
    s.dispatch("compensate", m).unwrap();
    let mut reordered = r.clone();
    reordered["input"]["detectors"] = json!(["D2", "D0", "D1"]);
    reordered["input"]["controls"]
        .as_array_mut()
        .unwrap()
        .reverse();
    let preview = s
        .dispatch("calculate_reference_spectra", reordered.clone())
        .unwrap();
    assert_eq!(
        preview["model"]["residual_matrix"],
        json!([[1.0, 0.2], [0.1, 1.0]])
    );
    s.dispatch("apply_reference_spectra", reordered.clone())
        .unwrap();
    gate(&mut s, &r, 200., 220.);
    let m = target(&s, &r).compensation_state.as_ref().unwrap();
    assert_eq!(m.channels, vec![2, 0, 1]);
    assert_eq!(
        m.event_weight_models.as_ref().unwrap()[0]
            .as_ref()
            .unwrap()
            .sd0,
        7.
    );
    assert_eq!(
        m.event_weight_models.as_ref().unwrap()[1]
            .as_ref()
            .unwrap()
            .sd0,
        2.
    );
    assert_eq!(m.residual_matrix, Some(vec![vec![1., 0.2], vec![0.1, 1.]]));
    assert!((m.matrix[2][1] - 0.4).abs() < 1e-10);
    s.dispatch("undo_compensation", json!({})).unwrap();
    coefficient(&s, &r, 0.4);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(
        target(&s, &r).compensation_state.as_ref().unwrap().channels,
        vec![2, 0, 1]
    );
}
#[test]
fn malformed_rank_quality_and_raw_dependencies_reject_without_mutation() {
    let (mut s, r) = setup();
    let original = s.export_project().unwrap();
    let mut bad = r.clone();
    bad["input"]["controls"][0]["quality_channel"] = json!("D2");
    assert!(s.dispatch("apply_reference_spectra", bad).is_err());
    assert_eq!(original, s.export_project().unwrap());
    let mut rank = r.clone();
    let second = rank["input"]["controls"][0].clone();
    rank["input"]["controls"][1] = second;
    rank["input"]["controls"][1]["source"]["name"] = json!("Other dye");
    let preview = s
        .dispatch("calculate_reference_spectra", rank.clone())
        .unwrap();
    assert_eq!(preview["valid"], false);
    assert!(
        preview["error"].as_str().unwrap().contains("秩")
            || preview["error"].as_str().unwrap().contains("rank")
    );
    assert!(s.dispatch("apply_reference_spectra", rank).is_err());
    assert_eq!(original, s.export_project().unwrap());
    // A legacy square solver overwrites raw channels; prospective control closure becomes ineligible.
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    s.dispatch(
        "select_sample",
        json!({"id":r["input"]["controls"][0]["sample_id"]}),
    )
    .unwrap();
    s.dispatch("compensate",json!({"channels":[0,1,2],"matrix":[[1,0,0],[0,1,0],[0,0,1]],"method":"compensation","weights":null})).unwrap();
    let plan = target(&s, &r).reference_spectra.as_ref().unwrap();
    assert_eq!(plan.status, FitStatus::Invalid);
    assert!(plan.error.as_ref().unwrap().contains("compensated"));
    coefficient(&s, &r, 0.2);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(
        target(&s, &r).reference_spectra.as_ref().unwrap().status,
        FitStatus::Valid
    );
}
#[test]
fn deleted_control_invalid_roundtrip_and_malformed_import_are_atomic() {
    let (mut s, r) = setup();
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    s.dispatch(
        "select_sample",
        json!({"id":r["input"]["controls"][0]["sample_id"]}),
    )
    .unwrap();
    s.dispatch(
        "delete_gate",
        json!({"id":r["input"]["controls"][0]["positive_gate_id"]}),
    )
    .unwrap();
    assert_eq!(
        target(&s, &r).reference_spectra.as_ref().unwrap().status,
        FitStatus::Invalid
    );
    let serialized = s.export_project().unwrap();
    let mut restored = Session::default();
    restored.import_project(&serialized).unwrap();
    coefficient(&restored, &r, 0.2);
    assert_eq!(
        target(&restored, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .status,
        FitStatus::Invalid
    );
    let mut forged: Value = serde_json::from_str(&serialized).unwrap();
    forged["session"]["samples"][2]["reference_spectra"]["input"]["target_sample_id"] =
        json!("missing");
    assert!(restored.import_project(&forged.to_string()).is_err());
    assert_eq!(serialized, restored.export_project().unwrap());
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(
        target(&s, &r).reference_spectra.as_ref().unwrap().status,
        FitStatus::Valid
    );
}
#[test]
fn shared_negative_logical_population_and_absent_normalization_fallback() {
    let (mut s, mut r) = setup();
    let control = r["input"]["controls"][0].clone();
    s.dispatch("select_sample", json!({"id":control["sample_id"]}))
        .unwrap();
    s.dispatch("create_logical_gate",json!({"sample_id":control["sample_id"],"name":"Negative union","logic":{"op":"or","left_id":control["negative"]["gate_id"],"right_id":control["positive_gate_id"]}})).unwrap();
    let gate_id = s.active().unwrap().gates.last().unwrap().id.clone();
    // Set the logical expression to NOT positive: includes negative and high-positive groups, deliberately quality-invalid.
    s.dispatch("set_logical_gate",json!({"id":gate_id,"logic":{"op":"not","left_id":null,"right_id":control["positive_gate_id"]}})).unwrap();
    r["input"]["controls"][0]["negative"]["gate_id"] = json!(gate_id);
    let report = s
        .dispatch("calculate_reference_spectra", r.clone())
        .unwrap();
    assert_eq!(report["valid"], true);
    assert_eq!(report["sources"].as_array().unwrap().len(), 1);
    assert_eq!(report["excluded_sources"][0]["name"], "Dye0");
    assert_eq!(report["controls"][0]["estimate"]["valid"], false);
    assert_eq!(report["controls"][0]["negative_events"], 8);
    r["input"]["controls"][0]["negative"] = control["negative"].clone();
    r["input"]["controls"][1]["negative"] = control["negative"].clone();
    r["input"]["controls"][0]["normalization"] =
        json!({"mode":"detector","detector":"Absent detector"});
    let report = s
        .dispatch("calculate_reference_spectra", r.clone())
        .unwrap();
    assert_eq!(report["valid"], true);
    assert!(report["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w.as_str().unwrap().contains("absent")));
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    coefficient(&s, &r, 0.2);
}
#[test]
fn failed_multisample_copy_rolls_back_reference_setup_models_and_histories() {
    let (mut s, r) = setup();
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let target_id = target(&s, &r).id.clone();
    let plot = target(&s, &r).active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"settings":{"x":3,"y":4,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    s.dispatch("add_gate",json!({"plot_id":plot,"name":"Output population","shape":{"type":"rectangle","x_min":0,"x_max":1000,"y_min":0,"y_max":1000}})).unwrap();
    s.add_dataset(dataset(0)).unwrap();
    let source = s.active_id.clone().unwrap();
    s.dispatch("compensate",json!({"channels":[0,1,2],"matrix":[[1,0,0],[0,1,0],[0,0,1]],"method":"compensation","weights":null})).unwrap();
    s.add_dataset(dataset(0)).unwrap();
    let recipient = s.active_id.clone().unwrap();
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    assert!(s.dispatch("share_compensation",json!({"source_id":source,"target_ids":[recipient,target_id],"mode":"copy","scope":"all"})).is_err());
    assert_eq!(before, s.export_project().unwrap());
    assert_eq!(history, s.compensation_history.len());
    assert!(s.active().unwrap().compensation_state.is_none());
}
#[test]
fn shared_negative_gate_edit_refits_every_dependent_source_and_target() {
    let (mut s, mut r) = setup();
    r["input"]["controls"][1]["negative"] = r["input"]["controls"][0]["negative"].clone();
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    s.add_dataset(dataset(0)).unwrap();
    let mut second = r.clone();
    second["input"]["target_sample_id"] = json!(s.active_id);
    s.dispatch("apply_reference_spectra", second.clone())
        .unwrap();
    let count = s.compensation_history.len();
    s.dispatch(
        "select_sample",
        json!({"id":r["input"]["controls"][0]["sample_id"]}),
    )
    .unwrap();
    s.dispatch("set_gate", json!({"id":r["input"]["controls"][0]["negative"]["gate_id"],"shape":{"type":"range","min":9.5,"max":12.5}})).unwrap();
    for request in [&r, &second] {
        let target = target(&s, request);
        let matrix = &target.compensation_state.as_ref().unwrap().matrix;
        assert!((matrix[1][0] - 19.5 / 99.5).abs() < 1e-10);
        assert!((matrix[0][1] - 9.5 / 99.5).abs() < 1e-10);
        let report = &target.reference_spectra.as_ref().unwrap().report;
        assert_eq!(report["controls"][0]["negative_events"], 3);
        assert_eq!(report["controls"][1]["negative_events"], 3);
    }
    assert_eq!(count, s.compensation_history.len());
    s.dispatch("undo_edit", json!({})).unwrap();
    coefficient(&s, &r, 0.2);
    coefficient(&s, &second, 0.2);
}
