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
fn applied(method: &str) -> (Session, Value) {
    let (mut s, mut r) = setup();
    let mut d = dataset(0);
    d.columns = vec![vec![112.5], vec![50.5], vec![48.5]];
    s.add_dataset(d).unwrap();
    r["input"]["target_sample_id"] = json!(s.active_id);
    r["input"]["background"] = r["input"]["controls"][0]["negative"].clone();
    r["unmixing"] = json!({"method":method});
    if method == "wls" {
        r["unmixing"]["weights"] = json!([1, 2, 3]);
    }
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    (s, r)
}
fn output(s: &Session, r: &Value) -> Vec<f32> {
    target(s, r).data().columns[3..]
        .iter()
        .map(|c| c[0])
        .collect()
}
#[test]
fn source_background_solver_switches_addback_and_explicit_offsets_remain_explicit() {
    let (mut s, r) = applied("ls");
    assert_eq!(output(&s, &r), vec![110.5, 30.5]);
    let mut m = serde_json::to_value(target(&s, &r).compensation_state.as_ref().unwrap()).unwrap();
    m["method"] = json!("wls_event");
    s.dispatch("compensate", m.clone()).unwrap();
    assert_eq!(output(&s, &r), vec![100., 20.]);
    m["spectral_background"]["addback"] = json!({"mode":"explicit","values":[3,4]});
    s.dispatch("compensate", m.clone()).unwrap();
    assert_eq!(output(&s, &r), vec![103., 24.]);
    m["method"] = json!("ls");
    s.dispatch("compensate", m).unwrap();
    assert_eq!(output(&s, &r), vec![103., 24.]);
    action(&mut s, &r, "refresh_reference_spectra");
    assert_eq!(output(&s, &r), vec![110.5, 30.5]);
}
#[test]
fn background_live_manual_invalid_recovery_and_import_rebuild() {
    let (mut s, r) = applied("ls");
    let selection = r["input"]["background"].clone();
    s.dispatch(
        "set_reference_spectra_auto_update",
        json!({"target_sample_id":r["input"]["target_sample_id"],"enabled":false}),
    )
    .unwrap();
    s.dispatch("select_sample", json!({"id":selection["sample_id"]}))
        .unwrap();
    s.dispatch(
        "set_gate",
        json!({"id":selection["gate_id"],"shape":{"type":"range","min":9.5,"max":12.5}}),
    )
    .unwrap();
    assert_eq!(
        target(&s, &r)
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background
            .as_ref()
            .unwrap()
            .detector_values,
        vec![10.5; 3]
    );
    assert!(
        target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .needs_update
    );
    action(&mut s, &r, "refresh_reference_spectra");
    assert_eq!(
        target(&s, &r)
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background
            .as_ref()
            .unwrap()
            .detector_values,
        vec![11.; 3]
    );
    assert!(
        !target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .needs_update
    );
    action(&mut s, &r, "resume_reference_spectra");
    let good = target(&s, &r).compensation_state.clone();
    s.dispatch(
        "set_gate",
        json!({"id":selection["gate_id"],"shape":{"type":"range","min":500,"max":600}}),
    )
    .unwrap();
    assert_eq!(
        target(&s, &r).reference_spectra.as_ref().unwrap().status,
        FitStatus::Invalid
    );
    assert_eq!(target(&s, &r).compensation_state, good);
    let project = s.export_project().unwrap();
    let mut loaded = Session::default();
    loaded.import_project(&project).unwrap();
    assert_eq!(
        target(&loaded, &r)
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background,
        good.as_ref().unwrap().spectral_background
    );
    for (a, b) in target(&loaded, &r)
        .compensation_state
        .as_ref()
        .unwrap()
        .matrix
        .iter()
        .flatten()
        .zip(good.as_ref().unwrap().matrix.iter().flatten())
    {
        assert!((a - b).abs() <= f64::EPSILON);
    }
    s.dispatch("undo_edit", json!({})).unwrap();
    let mut forged: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    forged["session"]["samples"][3]["reference_spectra"]["automatic_reference"]
        ["spectral_background"]["detector_values"] = json!([999, 999, 999]);
    loaded.import_project(&forged.to_string()).unwrap();
    assert_eq!(
        target(&loaded, &r)
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background,
        good.as_ref().unwrap().spectral_background
    );
    for (a, b) in target(&loaded, &r)
        .compensation_state
        .as_ref()
        .unwrap()
        .matrix
        .iter()
        .flatten()
        .zip(good.as_ref().unwrap().matrix.iter().flatten())
    {
        assert!((a - b).abs() <= f64::EPSILON);
    }
}
#[test]
fn background_copy_reorder_cache_and_residual_history() {
    let (mut s, r) = applied("ls");
    let original = target(&s, &r).original.clone();
    let cache = target(&s, &r).unmixed_cache.as_ref().unwrap().columns[3].as_ptr();
    let mut m = serde_json::to_value(target(&s, &r).compensation_state.as_ref().unwrap()).unwrap();
    m["residual_matrix"] = json!([[1, 0.1], [0.2, 1]]);
    s.dispatch("compensate", m.clone()).unwrap();
    assert_eq!(
        cache,
        target(&s, &r).unmixed_cache.as_ref().unwrap().columns[3].as_ptr()
    );
    m["spectral_background"]["detector_values"] = json!([11, 12, 13]);
    s.dispatch("compensate", m).unwrap();
    assert_ne!(
        cache,
        target(&s, &r).unmixed_cache.as_ref().unwrap().columns[3].as_ptr()
    );
    assert_eq!(target(&s, &r).original.columns, original.columns);
    assert_eq!(target(&s, &r).original.channels, original.channels);
    let source = target(&s, &r).id.clone();
    let expected = target(&s, &r).data().columns[3..].to_vec();
    let mut d = original.clone();
    d.channels = vec![
        original.channels[2].clone(),
        original.channels[0].clone(),
        original.channels[1].clone(),
    ];
    d.columns = vec![
        original.columns[2].clone(),
        original.columns[0].clone(),
        original.columns[1].clone(),
    ];
    s.add_dataset(d).unwrap();
    s.dispatch(
        "share_compensation",
        json!({"source_id":source,"target_ids":[s.active_id],"mode":"copy","scope":"all"}),
    )
    .unwrap();
    assert_eq!(&s.active().unwrap().data().columns[3..], &expected);
    assert_eq!(
        s.active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .channels,
        vec![1, 2, 0]
    );
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(s.active().unwrap().compensation_state.is_none());
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(&s.active().unwrap().data().columns[3..], &expected);
}
#[test]
fn invalid_offsets_are_atomic_and_disabled_background_keeps_assignment() {
    let (mut s, mut r) = applied("ls");
    let before = s.export_project().unwrap();
    let mut m = serde_json::to_value(target(&s, &r).compensation_state.as_ref().unwrap()).unwrap();
    m["spectral_background"]["addback"]["normalization_indices"] = json!([3, 1]);
    assert!(s.dispatch("compensate", m.clone()).is_err());
    assert_eq!(before, s.export_project().unwrap());
    m["spectral_background"]["addback"] = json!({"mode":"explicit","values":[1]});
    assert!(s.dispatch("compensate", m).is_err());
    assert_eq!(before, s.export_project().unwrap());
    r["input"]["background_enabled"] = json!(false);
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    assert!(target(&s, &r)
        .compensation_state
        .as_ref()
        .unwrap()
        .spectral_background
        .is_none());
    assert!(target(&s, &r)
        .reference_spectra
        .as_ref()
        .unwrap()
        .input
        .background
        .is_some());
    assert_eq!(
        target(&s, &r).reference_spectra.as_ref().unwrap().report["background"]["reason"],
        "disabled"
    );
}
#[test]
fn fixed_wls_uses_documented_ls_style_addback() {
    let (s, r) = applied("wls");
    assert_eq!(output(&s, &r), vec![110.5, 30.5]);
}
#[test]
fn independent_background_gate_changes_fan_out_without_changing_reference_columns() {
    let (mut s, mut r) = setup();
    let mut bg = dataset(0);
    bg.columns = vec![vec![1., 3.], vec![2., 4.], vec![3., 5.]];
    s.add_dataset(bg).unwrap();
    let id = s.active_id.clone().unwrap();
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":plot,"name":"Background","shape":{"type":"range","min":0,"max":5}}),
    )
    .unwrap();
    let gate = s.active().unwrap().gates.last().unwrap().id.clone();
    r["input"]["background"] = json!({"sample_id":id,"gate_id":gate});
    r["unmixing"] = json!({"method":"ls"});
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    s.add_dataset(dataset(0)).unwrap();
    let mut second = r.clone();
    second["input"]["target_sample_id"] = json!(s.active_id);
    s.dispatch("apply_reference_spectra", second.clone())
        .unwrap();
    let baseline = target(&s, &r)
        .compensation_state
        .as_ref()
        .unwrap()
        .matrix
        .clone();
    s.dispatch("select_sample", json!({"id":id})).unwrap();
    s.dispatch(
        "set_gate",
        json!({"id":gate,"shape":{"type":"range","min":2,"max":4}}),
    )
    .unwrap();
    for request in [&r, &second] {
        let model = target(&s, request).compensation_state.as_ref().unwrap();
        assert_eq!(model.matrix, baseline);
        assert_eq!(
            model.spectral_background.as_ref().unwrap().detector_values,
            vec![3., 4., 5.]
        );
        assert_eq!(
            target(&s, request)
                .reference_spectra
                .as_ref()
                .unwrap()
                .report["background"]["events"],
            1
        );
    }
    s.dispatch("undo_edit", json!({})).unwrap();
    for request in [&r, &second] {
        assert_eq!(
            target(&s, request)
                .compensation_state
                .as_ref()
                .unwrap()
                .spectral_background
                .as_ref()
                .unwrap()
                .detector_values,
            vec![2., 3., 4.]
        );
    }
}
#[test]
fn square_event_fallback_uses_normalization_index_addback_and_old_models_default_none() {
    let (mut s, mut r) = setup();
    r["input"]["detectors"] = json!(["D0", "D1"]);
    r["input"]["background"] = r["input"]["controls"][0]["negative"].clone();
    let report = s
        .dispatch("calculate_reference_spectra", r.clone())
        .unwrap();
    assert_eq!(report["background"]["effective_solver"], "ls");
    assert_eq!(report["background"]["output_addback"], json!([10.5, 10.5]));
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let model = target(&s, &r).compensation_state.as_ref().unwrap();
    assert_eq!(
        model
            .spectral_background
            .as_ref()
            .unwrap()
            .output_addback(&model.method, 2)
            .unwrap(),
        vec![10.5; 2]
    );
    let mut json = serde_json::to_value(model).unwrap();
    json.as_object_mut().unwrap().remove("spectral_background");
    let parsed: flow_core::compensation::CompensationState = serde_json::from_value(json).unwrap();
    assert!(parsed.spectral_background.is_none());
    parsed.validate(3).unwrap();
}
#[test]
fn forged_cached_background_is_rebuilt_while_invalid_applied_indices_are_rejected() {
    let (s, r) = applied("ls");
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let baseline = &mut project["session"]["samples"][3]["reference_spectra"]
        ["automatic_reference"]["spectral_background"];
    baseline["detector_values"] = json!([]);
    baseline["addback"]["normalization_indices"] = json!([99999999, null]);
    let mut read = Session::default();
    read.import_project(&project.to_string()).unwrap();
    assert_eq!(output(&read, &r), vec![110.5, 30.5]);
    assert_eq!(
        target(&read, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .automatic_reference
            .as_ref()
            .unwrap()
            .spectral_background
            .as_ref()
            .unwrap()
            .detector_values,
        vec![10.5; 3]
    );
    let before = read.export_project().unwrap();
    project["session"]["samples"][3]["compensation_state"]["spectral_background"]["addback"]
        ["normalization_indices"] = json!([99999999, 1]);
    assert!(read.import_project(&project.to_string()).is_err());
    assert_eq!(read.export_project().unwrap(), before);
    let invalid = flow_core::compensation::SpectralBackground {
        detector_values: vec![1.],
        addback: flow_core::compensation::BackgroundAddback::SourceWorkflow {
            normalization_indices: vec![Some(2)],
        },
    };
    assert!(invalid.output_addback("ls", 1).is_err());
}
#[test]
fn disabled_background_retains_deleted_or_incomplete_assignment_without_dependency() {
    let (mut s, mut r) = setup();
    let control = r["input"]["controls"][0]["sample_id"].clone();
    s.dispatch("select_sample", json!({"id":control})).unwrap();
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("add_gate",json!({"plot_id":plot,"name":"Inactive background","shape":{"type":"range","min":20,"max":50}})).unwrap();
    let id = s.active().unwrap().gates.last().unwrap().id.clone();
    r["input"]["background"] = json!({"sample_id":control,"gate_id":id});
    r["input"]["background_enabled"] = json!(false);
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let applied = target(&s, &r).compensation_state.clone();
    s.dispatch("select_sample", json!({"id":control})).unwrap();
    s.dispatch("delete_gate", json!({"id":id})).unwrap();
    assert_eq!(target(&s, &r).compensation_state, applied);
    assert_eq!(
        target(&s, &r).reference_spectra.as_ref().unwrap().status,
        FitStatus::Valid
    );
    let mut read = Session::default();
    read.import_project(&s.export_project().unwrap()).unwrap();
    assert_eq!(
        target(&read, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .background
            .as_ref()
            .unwrap()
            .gate_id,
        Some(id)
    );
    // A retained draft selection can name a missing sample and an empty gate, but fields remain typed strings.
    r["input"]["background"] = json!({"sample_id":"missing sample","gate_id":""});
    read.dispatch("apply_reference_spectra", r.clone()).unwrap();
    s.import_project(&read.export_project().unwrap()).unwrap();
    assert_eq!(
        target(&s, &r).reference_spectra.as_ref().unwrap().status,
        FitStatus::Valid
    );
    let before = s.export_project().unwrap();
    let mut enabled = r.clone();
    enabled["input"]["background_enabled"] = json!(true);
    assert!(s.dispatch("apply_reference_spectra", enabled).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    r["input"]["background"]["sample_id"] = json!(42);
    assert!(s.dispatch("apply_reference_spectra", r).is_err());
    assert_eq!(s.export_project().unwrap(), before);
}
