//! Per-source availability uses independent population and algebraic expectations.
use flow_core::{
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};

fn dataset(source: usize) -> Dataset {
    let signal = [[100., 20., 10.], [10., 100., 20.], [20., 10., 100.]][source];
    Dataset {
        unavailable_channels: Default::default(),
        name: format!("Availability control {source}"),
        channels: ["Quality", "D0-A", "D1-A", "D2-A"]
            .iter()
            .map(|name| Channel {
                name: (*name).into(),
                label: (*name).into(),
                range: 1000.,
            })
            .collect(),
        columns: (0..4)
            .map(|d| {
                (0..12)
                    .map(|i| {
                        let noise = [9., 10., 11., 12.][i % 4];
                        noise
                            + if d == 0 {
                                [0., 100., 200.][i / 4]
                            } else if i / 4 == 1 {
                                signal[d - 1]
                            } else {
                                0.
                            }
                    })
                    .collect()
            })
            .collect(),
        metadata: Default::default(),
    }
}
fn gate(s: &mut Session, name: &str, min: f64, max: f64) -> String {
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
    )
    .unwrap();
    s.active().unwrap().gates.last().unwrap().id.clone()
}
fn setup(paired: bool) -> (Session, Value) {
    let mut s = Session::default();
    let mut controls = vec![];
    for i in 0..3 {
        s.add_dataset(dataset(i)).unwrap();
        let id = s.active_id.clone().unwrap();
        let negative = gate(&mut s, "Negative", 0., 20.);
        let positive = gate(&mut s, "Positive", 100., 120.);
        controls.push(json!({"source":{"name":format!("Dye{i}-A"),"label":format!("Dye{i}"),"range":1000},"sample_id":id,"positive_gate_id":positive,"negative":{"sample_id":id,"gate_id":negative}}));
    }
    let mut target = dataset(0);
    target.name = "Availability recipient".into();
    target.columns = vec![vec![1., 2.], vec![12., -3.], vec![22., 14.], vec![5., 6.]];
    s.add_dataset(target).unwrap();
    let request = json!({"input":{"paired":paired,"target_sample_id":s.active_id,"detectors":["D0-A","D1-A","D2-A"],"controls":controls},"unmixing":{"method":"ls"}});
    (s, request)
}
fn target<'a>(s: &'a Session, r: &Value) -> &'a Sample {
    s.samples
        .iter()
        .find(|x| x.id == r["input"]["target_sample_id"].as_str().unwrap())
        .unwrap()
}
fn names(sample: &Sample) -> Vec<String> {
    sample
        .compensation_state
        .as_ref()
        .unwrap()
        .source_channels
        .as_ref()
        .unwrap()
        .iter()
        .map(|c| c.name.clone())
        .collect()
}
fn close(actual: f32, expected: f64) {
    assert!(
        (actual as f64 - expected).abs() < 1e-5 * expected.abs().max(1.),
        "{actual} != {expected}"
    );
}
fn change(s: &mut Session, r: &Value, source: usize, invalid: bool) {
    s.dispatch(
        "select_sample",
        json!({"id":r["input"]["controls"][source]["sample_id"]}),
    )
    .unwrap();
    let min = if invalid { 200. } else { 100. };
    s.dispatch("set_gate",json!({"id":r["input"]["controls"][source]["positive_gate_id"],"shape":{"type":"range","min":min,"max":min+20.}})).unwrap();
}
fn original_bits(s: &Session) -> Vec<Vec<Vec<u32>>> {
    s.samples
        .iter()
        .map(|s| {
            s.original
                .columns
                .iter()
                .map(|c| c.iter().map(|v| v.to_bits()).collect())
                .collect()
        })
        .collect()
}
fn assert_raw_preserved(sample: &Sample) {
    for (raw, working) in sample.original.columns.iter().zip(&sample.data().columns) {
        assert_eq!(
            raw.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            working.iter().map(|v| v.to_bits()).collect::<Vec<_>>()
        );
    }
}
fn surviving_oracle(y: [f64; 3], background: [f64; 3]) -> [f64; 2] {
    // A=[1,.2,.1], B=[.1,1,.2]. Scalar two-column normal equations.
    let z = [
        y[0] - background[0],
        y[1] - background[1],
        y[2] - background[2],
    ];
    let ay = z[0] + 0.2 * z[1] + 0.1 * z[2];
    let by = 0.1 * z[0] + z[1] + 0.2 * z[2];
    let det = 1.05 * 1.05 - 0.32 * 0.32;
    [
        (1.05 * ay - 0.32 * by) / det + background[0],
        (1.05 * by - 0.32 * ay) / det + background[1],
    ]
}

#[test]
fn one_invalid_ordinary_source_keeps_valid_siblings_and_full_raw_events() {
    for paired in [false, true] {
        let (mut s, r) = setup(paired);
        let original = original_bits(&s);
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        change(&mut s, &r, 2, true);
        let sample = target(&s, &r);
        assert_eq!(names(sample), vec!["Dye0-A", "Dye1-A"]);
        let report = &sample.reference_spectra.as_ref().unwrap().report;
        assert_eq!(report["valid"], true);
        assert_eq!(
            report["excluded_sources"]
                .as_array()
                .unwrap()
                .iter()
                .map(|c| c["name"].as_str().unwrap())
                .collect::<Vec<_>>(),
            vec!["Dye2-A"]
        );
        assert_eq!(report["sources"].as_array().unwrap().len(), 2);
        assert_eq!(report["controls"].as_array().unwrap().len(), 3);
        assert_eq!(
            sample
                .reference_spectra
                .as_ref()
                .unwrap()
                .input
                .controls
                .len(),
            3
        );
        if paired {
            assert_eq!(report["unavailable_bases"], json!(["height"]));
        }
        assert_eq!(sample.data().columns.len(), 7);
        assert!(sample.data().columns[6].is_empty());
        assert!(sample.data().unavailable_channels.contains_key(&6));
        for (event, y) in [[12., 22., 5.], [-3., 14., 6.]].into_iter().enumerate() {
            let expected = surviving_oracle(y, [0.; 3]);
            close(sample.data().columns[4][event], expected[0]);
            close(sample.data().columns[5][event], expected[1]);
        }
        assert_raw_preserved(sample);
        assert_eq!(original_bits(&s), original);
    }
}

#[test]
fn residual_name_intersection_survives_shrink_and_restored_source_is_identity() {
    for paired in [false, true] {
        let (mut s, r) = setup(paired);
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        s.dispatch(
            "select_sample",
            json!({"id":r["input"]["target_sample_id"]}),
        )
        .unwrap();
        for (source, target, percent) in [(4, 5, 20), (5, 4, 10), (4, 6, 30), (6, 5, 40)] {
            s.dispatch(
                "quick_compensate",
                json!({"source":source,"target":target,"percent":percent}),
            )
            .unwrap();
        }
        change(&mut s, &r, 2, true);
        let sample = target(&s, &r);
        assert_eq!(
            sample.compensation_state.as_ref().unwrap().residual_matrix,
            Some(vec![vec![1., 0.1], vec![0.2, 1.]])
        );
        let pre = surviving_oracle([12., 22., 5.], [0.; 3]).map(|v| v as f32 as f64);
        close(sample.data().columns[4][0], (pre[0] - 0.1 * pre[1]) / 0.98);
        close(sample.data().columns[5][0], (pre[1] - 0.2 * pre[0]) / 0.98);
        change(&mut s, &r, 2, false);
        let m = target(&s, &r).compensation_state.as_ref().unwrap();
        assert_eq!(
            m.residual_matrix,
            Some(vec![vec![1., 0.1, 0.], vec![0.2, 1., 0.], vec![0., 0., 1.]])
        );
        assert_eq!(names(target(&s, &r)), vec!["Dye0-A", "Dye1-A", "Dye2-A"]);
    }
}

#[test]
fn invalid_af_is_excluded_and_valid_ordinary_sources_use_unsuppressed_background() {
    for paired in [false, true] {
        let (mut s, mut r) = setup(paired);
        r["input"]["controls"].as_array_mut().unwrap().truncate(2);
        let mut d = dataset(0);
        d.columns = vec![
            vec![9., 10., 11., 12., 109., 110., 111., 112.],
            vec![3., 3., 3., 3., 0.1, 0.1, 0.1, 0.1],
            vec![4., 4., 4., 4., 0.2, 0.2, 0.2, 0.2],
            vec![5., 5., 5., 5., 0.3, 0.3, 0.3, 0.3],
        ];
        s.add_dataset(d).unwrap();
        let owner = s.active_id.clone().unwrap();
        let bg = gate(&mut s, "Background", 0., 20.);
        let af = gate(&mut s, "Invalid AF", 100., 120.);
        r["input"]["active_unstained_sample_id"] = json!(owner);
        r["input"]["background"] = json!({"sample_id":owner,"gate_id":bg});
        r["input"]["autofluorescence"] = json!([{"source":{"name":"AF-A","label":"AF","range":1000},"sample_id":owner,"positive_gate_id":af}]);
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        let sample = target(&s, &r);
        let plan = sample.reference_spectra.as_ref().unwrap();
        assert_eq!(plan.report["valid"], true);
        assert_eq!(plan.report["excluded_sources"][0]["name"], "AF-A");
        assert_eq!(names(sample), vec!["Dye0-A", "Dye1-A"]);
        assert_eq!(
            sample
                .compensation_state
                .as_ref()
                .unwrap()
                .spectral_background
                .as_ref()
                .unwrap()
                .detector_values,
            vec![3., 4., 5.]
        );
        let expected = surviving_oracle([12., 22., 5.], [3., 4., 5.]);
        close(sample.data().columns[4][0], expected[0]);
        close(sample.data().columns[5][0], expected[1]);
        assert_raw_preserved(sample);
        // A configured AF remains active in the recipe despite numerical omission.
        // Its now-applicable background must still be a live gate dependency.
        s.dispatch("select_sample", json!({"id":owner})).unwrap();
        s.dispatch(
            "set_gate",
            json!({"id":bg,"shape":{"type":"range","min":0.,"max":120.}}),
        )
        .unwrap();
        let sample = target(&s, &r);
        let background = sample
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background
            .as_ref()
            .unwrap();
        for (actual, expected) in background.detector_values.iter().zip([1.55, 2.1, 2.65]) {
            close(*actual as f32, expected);
        }
        let expected = surviving_oracle([12., 22., 5.], [1.55, 2.1, 2.65]);
        close(sample.data().columns[4][0], expected[0]);
        close(sample.data().columns[5][0], expected[1]);
    }
}

#[test]
fn manual_pending_project_refresh_and_undo_preserve_actual_applied_output_set() {
    for paired in [false, true] {
        let (mut s, mut r) = setup(paired);
        r["input"]["auto_update"] = json!(false);
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        let before = target(&s, &r).compensation_state.clone();
        change(&mut s, &r, 2, true);
        assert_eq!(target(&s, &r).compensation_state, before);
        let plan = target(&s, &r).reference_spectra.as_ref().unwrap();
        assert!(plan.needs_update);
        assert_eq!(plan.report["sources"].as_array().unwrap().len(), 3);
        let mut restored = Session::default();
        restored
            .import_project(&s.export_project().unwrap())
            .unwrap();
        assert_eq!(target(&restored, &r).compensation_state, before);
        assert!(
            target(&restored, &r)
                .reference_spectra
                .as_ref()
                .unwrap()
                .needs_update
        );
        restored
            .dispatch(
                "refresh_reference_spectra",
                json!({"target_sample_id":r["input"]["target_sample_id"]}),
            )
            .unwrap();
        assert_eq!(names(target(&restored, &r)), vec!["Dye0-A", "Dye1-A"]);
        restored.dispatch("undo_compensation", json!({})).unwrap();
        assert_eq!(target(&restored, &r).compensation_state, before);
        restored.dispatch("redo_compensation", json!({})).unwrap();
        assert_eq!(names(target(&restored, &r)), vec!["Dye0-A", "Dye1-A"]);
        let mut final_read = Session::default();
        final_read
            .import_project(&restored.export_project().unwrap())
            .unwrap();
        assert_eq!(
            target(&final_read, &r).compensation_state,
            target(&restored, &r).compensation_state
        );
        assert_eq!(original_bits(&final_read), original_bits(&s));
    }
}

#[test]
fn no_valid_source_rank_failure_and_malformed_population_remain_atomic_errors() {
    for paired in [false, true] {
        let (mut s, r) = setup(paired);
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        // Named alternate gates preserve the good saved recipe while previews fail.
        let mut invalid = r.clone();
        for i in 0..3 {
            s.dispatch(
                "select_sample",
                json!({"id":r["input"]["controls"][i]["sample_id"]}),
            )
            .unwrap();
            let bad = gate(&mut s, "Zero reference", 200., 220.);
            invalid["input"]["controls"][i]["positive_gate_id"] = json!(bad);
        }
        let before = s.export_project().unwrap();
        assert_eq!(
            s.dispatch("calculate_reference_spectra", invalid.clone())
                .unwrap()["valid"],
            false
        );
        assert!(s
            .dispatch("apply_reference_spectra", invalid.clone())
            .is_err());
        assert_eq!(s.export_project().unwrap(), before);
        let mut rank = invalid.clone();
        rank["input"]["controls"][0] = r["input"]["controls"][0].clone();
        rank["input"]["controls"][1] = r["input"]["controls"][0].clone();
        rank["input"]["controls"][1]["source"] = r["input"]["controls"][1]["source"].clone();
        assert_eq!(
            s.dispatch("calculate_reference_spectra", rank.clone())
                .unwrap()["valid"],
            false
        );
        assert!(s.dispatch("apply_reference_spectra", rank).is_err());
        assert_eq!(s.export_project().unwrap(), before);
        let mut malformed = r.clone();
        malformed["input"]["controls"][2]["positive_gate_id"] = json!("missing gate");
        assert!(s
            .dispatch("calculate_reference_spectra", malformed.clone())
            .is_err());
        assert!(s.dispatch("apply_reference_spectra", malformed).is_err());
        assert_eq!(s.export_project().unwrap(), before);
    }
}

#[test]
fn removing_middle_source_preserves_named_residuals_and_remaps_surviving_gate_axis() {
    for paired in [false, true] {
        let (mut s, r) = setup(paired);
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        s.dispatch(
            "select_sample",
            json!({"id":r["input"]["target_sample_id"]}),
        )
        .unwrap();
        for (source, target, percent) in [(4, 6, 30), (6, 4, 15), (5, 6, 40)] {
            s.dispatch(
                "quick_compensate",
                json!({"source":source,"target":target,"percent":percent}),
            )
            .unwrap();
        }
        let plot = s.active().unwrap().active_plot_id.clone().unwrap();
        s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":6,"y":6,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
        s.dispatch("add_gate",json!({"plot_id":plot,"name":"Surviving Dye2 population","shape":{"type":"range","min":0.,"max":100.}})).unwrap();
        let id = s.active().unwrap().gates.last().unwrap().id.clone();
        change(&mut s, &r, 1, true);
        let sample = target(&s, &r);
        assert_eq!(names(sample), vec!["Dye0-A", "Dye2-A"]);
        assert_eq!(
            sample.compensation_state.as_ref().unwrap().residual_matrix,
            Some(vec![vec![1., 0.15], vec![0.3, 1.]])
        );
        assert_eq!(
            sample
                .gates
                .iter()
                .find(|g| g.id == id)
                .unwrap()
                .geometry()
                .unwrap()
                .x,
            5
        );
        change(&mut s, &r, 1, false);
        let sample = target(&s, &r);
        assert_eq!(
            sample.compensation_state.as_ref().unwrap().residual_matrix,
            Some(vec![
                vec![1., 0., 0.15],
                vec![0., 1., 0.],
                vec![0.3, 0., 1.]
            ])
        );
        assert_eq!(
            sample
                .gates
                .iter()
                .find(|g| g.id == id)
                .unwrap()
                .geometry()
                .unwrap()
                .x,
            6
        );
        assert_raw_preserved(sample);
    }
}

#[test]
fn valid_af_sibling_still_suppresses_background_when_another_af_is_excluded() {
    for paired in [false, true] {
        let (mut s, mut r) = setup(paired);
        r["input"]["controls"].as_array_mut().unwrap().truncate(1);
        let mut d = dataset(0);
        d.columns = vec![
            vec![
                9., 10., 11., 12., 109., 110., 111., 112., 209., 210., 211., 212.,
            ],
            vec![3., 3., 3., 3., 0.1, 0.1, 0.1, 0.1, 10., 10., 10., 10.],
            vec![4., 4., 4., 4., 0.2, 0.2, 0.2, 0.2, 20., 20., 20., 20.],
            vec![5., 5., 5., 5., 0.3, 0.3, 0.3, 0.3, 100., 100., 100., 100.],
        ];
        s.add_dataset(d).unwrap();
        let owner = s.active_id.clone().unwrap();
        let bg = gate(&mut s, "Background", 0., 20.);
        let bad = gate(&mut s, "Invalid AF", 100., 120.);
        let good = gate(&mut s, "Valid AF", 200., 220.);
        r["input"]["active_unstained_sample_id"] = json!(owner);
        r["input"]["background"] = json!({"sample_id":owner,"gate_id":bg});
        r["input"]["autofluorescence"] = json!([
            {"source":{"name":"BadAF-A","label":"Invalid AF","range":1000},"sample_id":owner,"positive_gate_id":bad},
            {"source":{"name":"GoodAF-A","label":"Valid AF","range":1000},"sample_id":owner,"positive_gate_id":good}]);
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        let sample = target(&s, &r);
        assert_eq!(names(sample), vec!["Dye0-A", "GoodAF-A"]);
        assert!(sample
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background
            .is_none());
        assert_eq!(
            sample.reference_spectra.as_ref().unwrap().report["excluded_sources"][0]["name"],
            "BadAF-A"
        );
    }
}

fn assert_all_declared_unavailable(s: &Session, r: &Value) {
    let sample = target(s, r);
    assert!(sample.compensation_state.is_none());
    assert!(sample.unmixed_cache.is_none());
    let plan = sample.reference_spectra.as_ref().unwrap();
    assert_eq!(plan.input.controls.len(), 3);
    assert!(!plan.needs_update);
    assert_eq!(sample.data().channels.len(), 7);
    assert_eq!(sample.data().unavailable_channels.len(), 3);
    for i in 4..7 {
        assert!(sample.data().columns[i].is_empty());
        assert!(sample.data().unavailable_channels.contains_key(&i));
    }
    assert_raw_preserved(sample);
}

#[test]
fn all_numeric_references_unavailable_preserve_gate_names_and_recover_reordered_outputs() {
    for paired in [false, true] {
        let (mut s, r) = setup(paired);
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        let plot = s.active().unwrap().active_plot_id.clone().unwrap();
        s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":5,"y":5,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
        s.dispatch("add_gate",json!({"plot_id":plot,"name":"Retained Dye1 population","shape":{"type":"range","min":0.,"max":100.}})).unwrap();
        let gate_id = target(&s, &r).gates[0].id.clone();
        let raw = original_bits(&s);
        for source in 0..3 {
            change(&mut s, &r, source, true);
        }
        assert_all_declared_unavailable(&s, &r);
        assert_eq!(target(&s, &r).gates[0].id, gate_id);
        s.dispatch(
            "select_sample",
            json!({"id":r["input"]["target_sample_id"]}),
        )
        .unwrap();
        let view = s.view().unwrap();
        assert_eq!(view["gates"][0]["available"], false);
        assert!(view["gates"][0]["count"].is_null());
        assert_eq!(view["plot"]["available"], false);
        // Cached working values are untrusted, even when their shape is otherwise valid.
        let mut stored: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
        let sample = stored["session"]["samples"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|sample| sample["id"] == r["input"]["target_sample_id"])
            .unwrap();
        sample["working"]["unavailable_channels"] = json!({});
        for i in 0..7 {
            sample["working"]["column_bits"][i] = json!([999f32.to_bits(), 999f32.to_bits()]);
        }
        let mut reopened = Session::default();
        reopened.import_project(&stored.to_string()).unwrap();
        assert_all_declared_unavailable(&reopened, &r);
        assert_eq!(original_bits(&reopened), raw);
        change(&mut reopened, &r, 2, false);
        let sample = target(&reopened, &r);
        assert_eq!(names(sample), vec!["Dye2-A"]);
        close(
            sample.data().columns[4][0],
            (0.2 * 12. + 0.1 * 22. + 5.) / 1.05,
        );
        let axis = sample.gates[0].geometry().unwrap().x;
        assert_eq!(sample.data().channels[axis].name, "Dye1-A");
        assert!(sample.data().unavailable_channels.contains_key(&axis));
        change(&mut reopened, &r, 1, false);
        let sample = target(&reopened, &r);
        assert_eq!(names(sample), vec!["Dye1-A", "Dye2-A"]);
        let axis = sample.gates[0].geometry().unwrap().x;
        assert_eq!(sample.data().channels[axis].name, "Dye1-A");
        assert!(!sample.data().unavailable_channels.contains_key(&axis));
        assert!(sample.masks().unwrap()[0].as_slice().is_ok());
        assert_eq!(original_bits(&reopened), raw);
    }
}

#[test]
fn manual_all_numeric_empty_keeps_accepted_model_until_refresh_and_supports_redo() {
    for paired in [false, true] {
        let (mut s, mut r) = setup(paired);
        r["input"]["auto_update"] = json!(false);
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        let accepted = target(&s, &r).compensation_state.clone();
        let raw = original_bits(&s);
        for source in 0..3 {
            change(&mut s, &r, source, true);
        }
        assert_eq!(target(&s, &r).compensation_state, accepted);
        assert!(
            target(&s, &r)
                .reference_spectra
                .as_ref()
                .unwrap()
                .needs_update
        );
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        assert_eq!(target(&reopened, &r).compensation_state, accepted);
        assert!(
            target(&reopened, &r)
                .reference_spectra
                .as_ref()
                .unwrap()
                .needs_update
        );
        reopened
            .dispatch(
                "refresh_reference_spectra",
                json!({"target_sample_id":r["input"]["target_sample_id"]}),
            )
            .unwrap();
        assert_all_declared_unavailable(&reopened, &r);
        reopened.dispatch("undo_compensation", json!({})).unwrap();
        assert_eq!(target(&reopened, &r).compensation_state, accepted);
        reopened.dispatch("redo_compensation", json!({})).unwrap();
        assert_all_declared_unavailable(&reopened, &r);
        assert_eq!(original_bits(&reopened), raw);
    }
}

#[test]
fn applying_recovered_recipe_keeps_saved_solver_and_remaps_weights_by_detector_name() {
    for method in ["ls", "wls"] {
        let (mut s, mut request) = setup(false);
        request["unmixing"] = json!({"method":method,"weights":if method=="wls" {json!([1.,2.,4.])} else {Value::Null}});
        s.dispatch("apply_reference_spectra", request.clone())
            .unwrap();
        for i in 0..3 {
            change(&mut s, &request, i, true);
        }
        assert!(target(&s, &request).compensation_state.is_none());
        for i in 0..3 {
            s.dispatch(
                "select_sample",
                json!({"id":request["input"]["controls"][i]["sample_id"]}),
            )
            .unwrap();
            let recovered = gate(&mut s, "Recovered positive", 100., 120.);
            request["input"]["controls"][i]["positive_gate_id"] = json!(recovered);
        }
        request.as_object_mut().unwrap().remove("unmixing");
        request["input"]["detectors"] = json!(["D2-A", "D1-A", "D0-A"]);
        let before = s.export_project().unwrap();
        let report = s
            .dispatch("calculate_reference_spectra", request.clone())
            .unwrap();
        assert_eq!(report["model"]["method"], method);
        assert_eq!(
            report["model"]["weights"],
            if method == "wls" {
                json!([4., 2., 1.])
            } else {
                Value::Null
            }
        );
        assert_eq!(s.export_project().unwrap(), before);
        s.dispatch("apply_reference_spectra", request.clone())
            .unwrap();
        let sample = target(&s, &request);
        let model = sample.compensation_state.as_ref().unwrap();
        assert_eq!(model.method, method);
        assert_eq!(
            model.weights,
            if method == "wls" {
                Some(vec![4., 2., 1.])
            } else {
                None
            }
        );
        assert!(sample.data().unavailable_channels.is_empty());
    }
}
