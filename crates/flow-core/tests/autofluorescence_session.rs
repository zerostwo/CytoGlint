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
fn af_setup() -> (Session, Value, String, String) {
    let (mut s, mut r) = setup();
    let mut data = dataset(0);
    data.name = "Unstained".into();
    data.columns = vec![vec![0., 5., 7.], vec![1., 10., 14.], vec![2., 100., 100.]];
    s.add_dataset(data).unwrap();
    let id = s.active_id.clone().unwrap();
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    let mut gates = vec![];
    for (name, min, max) in [("AF positive", 4, 8), ("AF negative", 0, 1)] {
        s.dispatch(
            "add_gate",
            json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
        )
        .unwrap();
        gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
    }
    r["input"]["autofluorescence"] = json!([{"source":{"name":"AF","label":"Autofluorescence","range":1000},"sample_id":id,"positive_gate_id":gates[0]}]);
    r["input"]["active_unstained_sample_id"] = json!(id);
    r["input"]["background"] = json!({"sample_id":id,"gate_id":"deleted background gate"});
    (s, r, gates[0].clone(), gates[1].clone())
}
fn matrix<'a>(s: &'a Session, r: &Value) -> &'a Vec<Vec<f64>> {
    &target(s, r).compensation_state.as_ref().unwrap().matrix
}
#[test]
fn af_requires_no_stain_quality_and_suppresses_stale_background_before_lookup() {
    let (mut s, r, _, negative) = af_setup();
    let report = s
        .dispatch("calculate_reference_spectra", r.clone())
        .unwrap();
    assert_eq!(report["valid"], true);
    assert_eq!(report["sources"].as_array().unwrap().len(), 3);
    assert_eq!(
        report["autofluorescence"][0]["estimate"]["positive_count"],
        2
    );
    assert_eq!(report["background"]["reason"], "autofluorescence");
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    assert!((matrix(&s, &r)[0][2] - 0.06).abs() < 1e-15);
    assert!(target(&s, &r)
        .compensation_state
        .as_ref()
        .unwrap()
        .spectral_background
        .is_none());
    let mut with_negative = r.clone();
    with_negative["input"]["autofluorescence"][0]["negative"] =
        json!({"sample_id":r["input"]["active_unstained_sample_id"],"gate_id":negative});
    let report = s
        .dispatch("calculate_reference_spectra", with_negative)
        .unwrap();
    assert_eq!(report["valid"], true);
    assert_eq!(
        report["autofluorescence"][0]["estimate"]["negative_count"],
        1
    );
    assert!((report["matrix"][0][2].as_f64().unwrap() - 6. / 98.).abs() < 1e-15);
}
#[test]
fn af_only_logical_population_and_disabled_inactive_assignments_are_supported() {
    let (mut s, mut r, positive, negative) = af_setup();
    let id = r["input"]["active_unstained_sample_id"].clone();
    s.dispatch("select_sample", json!({"id":id})).unwrap();
    s.dispatch("create_logical_gate",json!({"sample_id":id,"name":"Logical AF","logic":{"op":"not","left_id":null,"right_id":negative}})).unwrap();
    let logic = s.active().unwrap().gates.last().unwrap().id.clone();
    r["input"]["controls"] = json!([]);
    r["input"]["autofluorescence"][0]["positive_gate_id"] = json!(logic);
    r["input"]["autofluorescence"].as_array_mut().unwrap().push(json!({"source":{"name":"Dormant","label":"Dormant","range":1000},"sample_id":"missing sample","positive_gate_id":"missing gate","enabled":true}));
    r["input"]["autofluorescence"].as_array_mut().unwrap().push(json!({"source":{"name":"Disabled","label":"Disabled","range":1000},"sample_id":id,"positive_gate_id":"","enabled":false}));
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    assert_eq!(matrix(&s, &r).len(), 3);
    assert_eq!(matrix(&s, &r)[0].len(), 1);
    let p = &target(&s, &r).reference_spectra.as_ref().unwrap().report;
    assert_eq!(p["autofluorescence"][1]["reason"], "inactive_unstained");
    assert_eq!(p["autofluorescence"][2]["reason"], "disabled");
    assert_eq!(p["autofluorescence"][0]["estimate"]["positive_count"], 2);
    let mut read = Session::default();
    read.import_project(&s.export_project().unwrap()).unwrap();
    assert_eq!(matrix(&read, &r), matrix(&s, &r));
    let before = s.export_project().unwrap();
    r["input"]["autofluorescence"][0]["negative"] = json!({"sample_id":id,"gate_id":logic});
    assert!(s.dispatch("apply_reference_spectra", r).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert!(!positive.is_empty());
}
#[test]
fn af_gate_changes_refit_shared_targets_manual_updates_and_histories() {
    let (mut s, r, positive, _) = af_setup();
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    s.add_dataset(dataset(0)).unwrap();
    let mut other = r.clone();
    other["input"]["target_sample_id"] = json!(s.active_id);
    s.dispatch("apply_reference_spectra", other.clone())
        .unwrap();
    s.dispatch(
        "set_reference_spectra_auto_update",
        json!({"target_sample_id":other["input"]["target_sample_id"],"enabled":false}),
    )
    .unwrap();
    s.dispatch(
        "select_sample",
        json!({"id":r["input"]["active_unstained_sample_id"]}),
    )
    .unwrap();
    let history = s.compensation_history.len();
    s.dispatch(
        "set_gate",
        json!({"id":positive,"shape":{"type":"range","min":6,"max":8}}),
    )
    .unwrap();
    assert!((matrix(&s, &r)[0][2] - 0.07).abs() < 1e-15);
    assert!((matrix(&s, &other)[0][2] - 0.06).abs() < 1e-15);
    assert!(
        target(&s, &other)
            .reference_spectra
            .as_ref()
            .unwrap()
            .needs_update
    );
    assert_eq!(history, s.compensation_history.len());
    action(&mut s, &other, "refresh_reference_spectra");
    assert!((matrix(&s, &other)[0][2] - 0.07).abs() < 1e-15);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert!((matrix(&s, &r)[0][2] - 0.06).abs() < 1e-15);
    assert!((matrix(&s, &other)[0][2] - 0.07).abs() < 1e-15);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!((matrix(&s, &other)[0][2] - 0.06).abs() < 1e-15);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert!((matrix(&s, &other)[0][2] - 0.07).abs() < 1e-15);
}
#[test]
fn owner_switch_selects_only_matching_af_and_disabling_restores_background() {
    let (mut s, mut r, _, negative) = af_setup();
    r["input"]["background"]["gate_id"] = json!(negative);
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let mut data = dataset(0);
    data.columns = vec![vec![20., 20.], vec![5., 5.], vec![50., 50.]];
    s.add_dataset(data).unwrap();
    let second = s.active_id.clone().unwrap();
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":plot,"name":"Second AF","shape":{"type":"range","min":10,"max":30}}),
    )
    .unwrap();
    let gate = s.active().unwrap().gates.last().unwrap().id.clone();
    r["input"]["autofluorescence"].as_array_mut().unwrap().push(json!({"source":{"name":"OtherAF","label":"Other AF","range":1000},"sample_id":second,"positive_gate_id":gate}));
    r["input"]["active_unstained_sample_id"] = json!(second);
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    assert_eq!(
        target(&s, &r)
            .compensation_state
            .as_ref()
            .unwrap()
            .source_channels
            .as_ref()
            .unwrap()[2]
            .name,
        "OtherAF"
    );
    assert!((matrix(&s, &r)[0][2] - 0.4).abs() < 1e-15);
    assert_eq!(
        target(&s, &r).reference_spectra.as_ref().unwrap().report["background"]["reason"],
        "inactive_unstained"
    );
    r["input"]["active_unstained_sample_id"] = r["input"]["background"]["sample_id"].clone();
    r["input"]["autofluorescence"][0]["enabled"] = json!(false);
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    assert_eq!(matrix(&s, &r)[0].len(), 2);
    assert_eq!(
        target(&s, &r)
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background
            .as_ref()
            .unwrap()
            .detector_values,
        vec![0., 1., 2.]
    );
    // Backward-compatible implicit owner comes from the selected background sample.
    r["input"]
        .as_object_mut()
        .unwrap()
        .remove("active_unstained_sample_id");
    r["input"]["autofluorescence"][0]["enabled"] = json!(true);
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    assert_eq!(matrix(&s, &r)[0].len(), 3);
    assert_eq!(
        target(&s, &r).reference_spectra.as_ref().unwrap().report["background"]["reason"],
        "autofluorescence"
    );
}
#[test]
fn invalid_af_with_missing_fallback_retains_last_good_and_rebuilds_untrusted_cache() {
    let (mut s, r, positive, _) = af_setup();
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let before = matrix(&s, &r).clone();
    s.dispatch(
        "select_sample",
        json!({"id":r["input"]["active_unstained_sample_id"]}),
    )
    .unwrap();
    s.dispatch(
        "set_gate",
        json!({"id":positive,"shape":{"type":"range","min":500,"max":600}}),
    )
    .unwrap();
    let plan = target(&s, &r).reference_spectra.as_ref().unwrap();
    assert_eq!(plan.status, FitStatus::Invalid);
    // The AF no longer suppresses background: its missing fallback is a structural
    // failure, so this case retains the last accepted model rather than inventing data.
    assert!(plan.report.is_null());
    assert!(plan.error.as_ref().unwrap().contains("population"));
    assert!(plan.automatic_reference.is_none());
    assert_eq!(matrix(&s, &r), &before);
    let mut read = Session::default();
    read.import_project(&s.export_project().unwrap()).unwrap();
    assert_eq!(
        target(&read, &r).reference_spectra.as_ref().unwrap().status,
        FitStatus::Invalid
    );
    s.dispatch("undo_edit", json!({})).unwrap();
    let mut forged: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    forged["session"]["samples"][2]["reference_spectra"]["automatic_reference"]["matrix"] =
        json!([[999]]);
    forged["session"]["samples"][2]["reference_spectra"]["report"] = json!({"fake":true});
    read.import_project(&forged.to_string()).unwrap();
    assert_eq!(matrix(&read, &r), &before);
    assert_eq!(
        target(&read, &r).reference_spectra.as_ref().unwrap().report["autofluorescence"][0]
            ["active"],
        true
    );
    s.dispatch("compensate",json!({"channels":[0,1,2],"matrix":[[1,0,0],[0,1,0],[0,0,1]],"method":"compensation","weights":null})).unwrap();
    assert_eq!(
        target(&s, &r).reference_spectra.as_ref().unwrap().status,
        FitStatus::Invalid
    );
    assert!(target(&s, &r)
        .reference_spectra
        .as_ref()
        .unwrap()
        .error
        .as_ref()
        .unwrap()
        .contains("compensated"));
    assert_eq!(matrix(&s, &r), &before);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(
        target(&s, &r).reference_spectra.as_ref().unwrap().status,
        FitStatus::Valid
    );
}
#[test]
fn af_source_removal_maps_residuals_while_rank_failure_is_atomic() {
    let (mut s, mut r, _, negative) = af_setup();
    r["input"]["background"]["gate_id"] = json!(negative);
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let mut model =
        serde_json::to_value(target(&s, &r).compensation_state.as_ref().unwrap()).unwrap();
    model["residual_matrix"] = json!([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
    s.dispatch("compensate", model).unwrap();
    r["input"]["autofluorescence"][0]["enabled"] = json!(false);
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let model = target(&s, &r).compensation_state.as_ref().unwrap();
    assert_eq!(model.source_channels.as_ref().unwrap().len(), 2);
    assert_eq!(
        model.residual_matrix,
        Some(vec![vec![1., 0.], vec![0., 1.]])
    );
    assert!(model.spectral_background.is_some());
    let before = s.export_project().unwrap();
    r["input"]["autofluorescence"][0]["enabled"] = json!(true);
    r["input"]["controls"] = json!([]);
    let mut duplicate = r["input"]["autofluorescence"][0].clone();
    duplicate["source"]["name"] = json!("Duplicate AF");
    r["input"]["autofluorescence"]
        .as_array_mut()
        .unwrap()
        .push(duplicate);
    assert!(s.dispatch("apply_reference_spectra", r).is_err());
    assert_eq!(s.export_project().unwrap(), before);
}
#[test]
fn suppressed_and_inactive_background_gates_are_not_dependencies() {
    let (mut s, mut r, _, negative) = af_setup();
    r["input"]["background"]["gate_id"] = json!(negative);
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let model = target(&s, &r).compensation_state.clone();
    let report = target(&s, &r)
        .reference_spectra
        .as_ref()
        .unwrap()
        .report
        .clone();
    s.dispatch(
        "select_sample",
        json!({"id":r["input"]["active_unstained_sample_id"]}),
    )
    .unwrap();
    s.dispatch("delete_gate", json!({"id":negative})).unwrap();
    assert_eq!(target(&s, &r).compensation_state, model);
    assert_eq!(
        target(&s, &r).reference_spectra.as_ref().unwrap().report,
        report
    );
    assert_eq!(
        target(&s, &r).reference_spectra.as_ref().unwrap().status,
        FitStatus::Valid
    );
    action(&mut s, &r, "refresh_reference_spectra");
    assert_eq!(
        target(&s, &r).reference_spectra.as_ref().unwrap().status,
        FitStatus::Valid
    );
}
#[test]
fn independent_af_columns_share_one_owner_and_optional_negative_edits_refit() {
    let (mut s, mut r, positive, negative) = af_setup();
    let owner = r["input"]["active_unstained_sample_id"].clone();
    s.dispatch("select_sample", json!({"id":owner})).unwrap();
    s.dispatch(
        "set_gate",
        json!({"id":positive,"shape":{"type":"range","min":4,"max":6}}),
    )
    .unwrap();
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("add_gate",json!({"plot_id":plot,"name":"Second AF population","shape":{"type":"range","min":6,"max":8}})).unwrap();
    let second = s.active().unwrap().gates.last().unwrap().id.clone();
    r["input"]["controls"] = json!([]);
    r["input"]["autofluorescence"][0]["negative"] = json!({"sample_id":owner,"gate_id":negative});
    r["input"]["autofluorescence"].as_array_mut().unwrap().push(json!({"source":{"name":"AF second","label":"AF second","range":1000},"sample_id":owner,"positive_gate_id":second}));
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    assert_eq!(matrix(&s, &r)[0].len(), 2);
    assert!((matrix(&s, &r)[0][0] - 5. / 98.).abs() < 1e-15);
    assert!((matrix(&s, &r)[0][1] - 0.07).abs() < 1e-15);
    s.dispatch("select_sample", json!({"id":owner})).unwrap();
    s.dispatch(
        "set_gate",
        json!({"id":negative,"shape":{"type":"range","min":200,"max":300}}),
    )
    .unwrap();
    assert!((matrix(&s, &r)[0][0] - 0.05).abs() < 1e-15);
    assert!((matrix(&s, &r)[0][1] - 0.07).abs() < 1e-15);
    assert_eq!(
        target(&s, &r).reference_spectra.as_ref().unwrap().report["autofluorescence"][0]
            ["estimate"]["negative_count"],
        0
    );
    s.dispatch("undo_edit", json!({})).unwrap();
    assert!((matrix(&s, &r)[0][0] - 5. / 98.).abs() < 1e-15);
    // Same exact spectrum in two source columns is rejected by the assembled solver rank check.
    r["input"]["autofluorescence"][0]["negative"] = Value::Null;
    r["input"]["autofluorescence"][1]["positive_gate_id"] = json!(positive);
    let before = s.export_project().unwrap();
    let preview = s
        .dispatch("calculate_reference_spectra", r.clone())
        .unwrap();
    assert_eq!(preview["valid"], false);
    assert!(
        preview["error"].as_str().unwrap().contains("rank")
            || preview["error"].as_str().unwrap().contains("秩")
    );
    assert!(s.dispatch("apply_reference_spectra", r).is_err());
    assert_eq!(s.export_project().unwrap(), before);
}
#[test]
fn explicit_unstained_owner_must_exist_without_silently_disabling_af() {
    let (mut s, r, _, _) = af_setup();
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let before = s.export_project().unwrap();
    for owner in ["missing sample", "", "   "] {
        let mut invalid = r.clone();
        invalid["input"]["active_unstained_sample_id"] = json!(owner);
        for command in ["calculate_reference_spectra", "apply_reference_spectra"] {
            let error = s.dispatch(command, invalid.clone()).unwrap_err();
            assert_eq!(error, "Active unstained sample does not exist");
            assert_eq!(s.export_project().unwrap(), before);
        }
        let mut project: Value = serde_json::from_str(&before).unwrap();
        project["session"]["samples"][2]["reference_spectra"]["input"]
            ["active_unstained_sample_id"] = json!(owner);
        assert_eq!(
            s.import_project(&project.to_string()).unwrap_err(),
            "Active unstained sample does not exist"
        );
        assert_eq!(s.export_project().unwrap(), before);
    }
    // Existing owner with no AF is intentional: ordinary columns remain valid and a different owner's background is inactive.
    let mut no_af = r.clone();
    no_af["input"]["active_unstained_sample_id"] =
        no_af["input"]["controls"][0]["sample_id"].clone();
    let preview = s.dispatch("calculate_reference_spectra", no_af).unwrap();
    assert_eq!(preview["valid"], true);
    assert_eq!(preview["sources"].as_array().unwrap().len(), 2);
    assert_eq!(preview["background"]["reason"], "inactive_unstained");
    // None retains migration fallback to the background owner, rather than acting like an invalid empty string.
    let mut fallback = r;
    fallback["input"]["active_unstained_sample_id"] = Value::Null;
    let preview = s.dispatch("calculate_reference_spectra", fallback).unwrap();
    assert_eq!(preview["valid"], true);
    assert_eq!(preview["sources"].as_array().unwrap().len(), 3);
    assert_eq!(preview["background"]["reason"], "autofluorescence");
}
