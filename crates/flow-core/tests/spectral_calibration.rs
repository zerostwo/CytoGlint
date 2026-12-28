//! Independent numerical checks for acquisition-calibrated specimen assembly.
//! Expected vectors use closed-form detector ratios, never LibraryEntry::adapt.
use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

fn calibration(gains: [f64; 3]) -> Value {
    json!({"instrument_type":"test-instrument","laser_powers":{"blue":10.0},
        "gain_mode":"linear","gains":{"D0":gains[0],"D1":gains[1],"D2":gains[2]}})
}
fn dataset(values: [f32; 3], reorder: bool) -> Dataset {
    let order = if reorder { [2, 0, 1] } else { [0, 1, 2] };
    Dataset {
        unavailable_channels: Default::default(),
        name: "Calibration oracle".into(),
        channels: order
            .iter()
            .map(|i| Channel {
                name: format!("D{i}"),
                label: format!("D{i}"),
                range: 10000.,
            })
            .collect(),
        columns: order.iter().map(|i| vec![values[*i]]).collect(),
        metadata: Default::default(),
    }
}
fn local(source: &str, vector: [f64; 3]) -> Value {
    json!({"channels":[0,1,2],"matrix":vector.map(|v|vec![v]),"method":"ls",
        "source_channels":[{"name":source,"label":source,"range":10000}]})
}
fn setup() -> (Session, Value, Vec<String>) {
    let mut s = Session::default();
    let mut ids = vec![];
    for (source, vector) in [("A", [1., 0.2, 0.1]), ("B", [0.1, 1., 0.2])] {
        s.add_dataset(dataset([100., 30., 20.], false)).unwrap();
        s.dispatch("compensate", local(source, vector)).unwrap();
        ids.push(s.active_id.clone().unwrap());
    }
    // At recipient gains, peak-normalized A=[1,.8,.2], B=[.025,1,.1].
    // Exactly 80 A + 40 B produces [81,104,20], with detector order permuted.
    s.add_dataset(dataset([81., 104., 20.], true)).unwrap();
    ids.push(s.active_id.clone().unwrap());
    let cfg = json!({"name":"Calibrated panel","detectors":["D0","D1","D2"],
        "sources":[{"source_name":"A","donor_id":ids[0],"role":"dye"},{"source_name":"B","donor_id":ids[1],"role":"dye"}],
        "members":[{"sample_id":ids[0],"own_sources":["A"],"auto_update":true},{"sample_id":ids[1],"own_sources":["B"],"auto_update":true},{"sample_id":ids[2],"own_sources":[],"auto_update":true}],
        "solver":{"method":"ls"},"target_calibration":calibration([400.,100.,200.]),
        "calibration_workflow":{"samples":{ids[0].clone():calibration([100.,100.,100.]),ids[1].clone():calibration([100.,100.,100.]),ids[2].clone():calibration([100.,400.,200.])},"qc_sources":{},"qc_backgrounds":[]}});
    (s, cfg, ids)
}
fn configure(s: &mut Session, c: &mut Value) {
    let v = s
        .dispatch("configure_spectral_specimen", c.clone())
        .unwrap();
    *c = v["spectral_specimens"][0]["config"].clone();
    c["id"] = v["spectral_specimens"][0]["id"].clone();
}
fn matrix(s: &Session, i: usize) -> Vec<Vec<f64>> {
    s.samples[i]
        .compensation_state
        .as_ref()
        .unwrap()
        .matrix
        .clone()
}
fn close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() < 1e-6,
        "actual {actual}, expected {expected}"
    );
}
fn check_matrix(actual: &[Vec<f64>], expected: &[[f64; 2]; 3]) {
    for (row, want) in actual.iter().zip(expected) {
        for (v, w) in row.iter().zip(want) {
            close(*v, *w);
        }
    }
}
fn close_output(actual: f32, expected: f64) {
    assert!(
        (actual as f64 - expected).abs() < 1e-5,
        "actual {actual}, expected {expected}"
    );
}
fn original_bits(s: &Session) -> Vec<Vec<Vec<u32>>> {
    s.samples
        .iter()
        .map(|p| {
            p.original
                .columns
                .iter()
                .map(|c| c.iter().map(|v| v.to_bits()).collect())
                .collect()
        })
        .collect()
}

#[test]
fn linear_recipient_mapping_solution_and_canonical_sources_do_not_compound() {
    let (mut s, mut c, _) = setup();
    let raw = original_bits(&s);
    let canonical = s
        .samples
        .iter()
        .map(|p| p.compensation_state.clone())
        .collect::<Vec<_>>();
    configure(&mut s, &mut c);
    check_matrix(&matrix(&s, 2), &[[1., 0.025], [0.8, 1.], [0.2, 0.1]]);
    assert_eq!(
        s.samples[2].compensation_state.as_ref().unwrap().channels,
        vec![1, 2, 0]
    );
    close(s.samples[2].data().columns[3][0] as f64, 80.);
    close(s.samples[2].data().columns[4][0] as f64, 40.);
    for (i, expected) in canonical.iter().enumerate().take(2) {
        assert_eq!(
            &s.samples[i].spectral_control.as_ref().unwrap().source_model,
            expected
        );
    }
    let expected = matrix(&s, 2);
    for gains in [[200., 300., 400.], [50., 600., 200.], [400., 100., 200.]] {
        c["target_calibration"] = calibration(gains);
        configure(&mut s, &mut c);
        for (a, b) in matrix(&s, 2)
            .iter()
            .flatten()
            .zip(expected.iter().flatten())
        {
            close(*a, *b);
        }
    }
    assert_eq!(raw, original_bits(&s));
}

#[test]
fn qc_linear_effective_gain_and_nonlinear_plain_gain_have_independent_oracles() {
    let (mut s, mut c, ids) = setup();
    for id in &ids {
        c["calibration_workflow"]["samples"][id]["qc_gains"] = json!({"D0":1.,"D1":1.,"D2":1.});
    }
    c["calibration_workflow"]["samples"][&ids[2]]["qc_gains"] = json!({"D0":2.,"D1":0.5,"D2":3.});
    c["target_calibration"]["qc_gains"] = json!({"D0":3.,"D1":2.,"D2":0.5});
    c["calibration_workflow"]["qc_sources"][&ids[0]] = json!(["A"]);
    configure(&mut s, &mut c);
    // A factors=[2,2,6], renormalized by 2; B deliberately does not use QC.
    check_matrix(&matrix(&s, 2), &[[1., 0.025], [0.2, 1.], [0.3, 0.1]]);

    let (mut s, mut c, ids) = setup();
    c["target_calibration"] = calibration([350., 600., 850.]);
    c["target_calibration"]["gain_mode"] = json!("nonlinear");
    for id in &ids {
        c["calibration_workflow"]["samples"][id]["gain_mode"] = json!("nonlinear");
    }
    c["calibration_workflow"]["samples"][&ids[2]]["gains"] = json!({"D0":100.,"D1":600.,"D2":100.});
    configure(&mut s, &mut c);
    // exp10((600-100)/500)=10. Peak A is now D1, peak B remains D1.
    check_matrix(&matrix(&s, 2), &[[0.5, 0.01], [1., 1.], [0.05, 0.02]]);
    let before = s.export_project().unwrap();
    c["calibration_workflow"]["qc_sources"][&ids[0]] = json!(["A"]);
    assert!(s.dispatch("configure_spectral_specimen", c).is_err());
    assert_eq!(before, s.export_project().unwrap());
}

#[test]
fn recipient_pending_refresh_undo_reload_and_source_residual_survive_gain_changes() {
    let (mut s, mut c, ids) = setup();
    c["residual_sparse_publication"] = json!(false);
    c["members"][2]["auto_update"] = json!(false);
    configure(&mut s, &mut c);
    assert!(s.samples[2].compensation_state.is_none());
    assert!(s.samples[2]
        .spectral_control
        .as_ref()
        .unwrap()
        .pending_model
        .is_some());
    s.dispatch("refresh_spectral_specimen", json!({"id":c["id"]}))
        .unwrap();
    let old = matrix(&s, 2);
    s.dispatch("select_sample", json!({"id":ids[0]})).unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":3,"target":4,"percent":20}),
    )
    .unwrap();
    assert_eq!(matrix(&s, 2), old);
    assert_eq!(
        s.samples[2]
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix,
        Some(vec![vec![1., 0.], vec![0., 1.]])
    );
    let pending = s.samples[2]
        .spectral_control
        .as_ref()
        .unwrap()
        .pending_model
        .as_ref()
        .unwrap();
    assert_eq!(
        pending.residual_matrix,
        Some(vec![vec![1., 0.], vec![0.2, 1.]])
    );
    s.dispatch("refresh_spectral_specimen", json!({"id":c["id"]}))
        .unwrap();
    assert_eq!(
        s.samples[2]
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix,
        Some(vec![vec![1., 0.], vec![0.2, 1.]])
    );
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(
        s.samples[2]
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix,
        Some(vec![vec![1., 0.], vec![0., 1.]])
    );
    s.dispatch("redo_compensation", json!({})).unwrap();
    c["calibration_workflow"]["samples"][&ids[2]]["gains"] = json!({"D0":200.,"D1":100.,"D2":100.});
    configure(&mut s, &mut c);
    let pending = s.samples[2]
        .spectral_control
        .as_ref()
        .unwrap()
        .pending_model
        .clone();
    let saved = s.export_project().unwrap();
    let project: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(project["version"], 14);
    let mut restored = Session::default();
    restored.import_project(&saved).unwrap();
    assert_eq!(
        restored.samples[2]
            .spectral_control
            .as_ref()
            .unwrap()
            .pending_model,
        pending
    );
    s.dispatch("refresh_spectral_specimen", json!({"id":c["id"]}))
        .unwrap();
    restored
        .dispatch("refresh_spectral_specimen", json!({"id":c["id"]}))
        .unwrap();
    assert_eq!(matrix(&s, 2), matrix(&restored, 2));
    check_matrix(&matrix(&s, 2), &[[1., 0.2], [0.1, 1.], [0.05, 0.2]]);
    assert_eq!(
        s.samples[2]
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix,
        Some(vec![vec![1., 0.], vec![0.2, 1.]])
    );
    assert_eq!(original_bits(&s), original_bits(&restored));
}

#[test]
fn missing_incompatible_metadata_and_schema_downgrade_reject_atomically() {
    let (mut s, mut c, ids) = setup();
    configure(&mut s, &mut c);
    let before = s.export_project().unwrap();
    let mut cases = vec![];
    let mut x = c.clone();
    x["calibration_workflow"]["samples"]
        .as_object_mut()
        .unwrap()
        .remove(&ids[2]);
    cases.push(x);
    let mut x = c.clone();
    x["calibration_workflow"]["samples"][&ids[0]]["gains"]
        .as_object_mut()
        .unwrap()
        .remove("D1");
    cases.push(x);
    let mut x = c.clone();
    x["target_calibration"] = Value::Null;
    cases.push(x);
    let mut x = c.clone();
    x["target_calibration"]["laser_powers"]["blue"] = json!(11.);
    cases.push(x);
    let mut x = c.clone();
    x["calibration_workflow"]["samples"][&ids[2]]["instrument_type"] = json!("different");
    cases.push(x);
    let mut x = c.clone();
    x["calibration_workflow"]["qc_sources"][&ids[0]] = json!(["A"]);
    cases.push(x);
    for x in cases {
        assert!(
            s.dispatch("configure_spectral_specimen", x.clone())
                .is_err(),
            "unexpectedly accepted {x}"
        );
        assert_eq!(before, s.export_project().unwrap());
    }
    let mut p: Value = serde_json::from_str(&before).unwrap();
    p["version"] = json!(9);
    assert!(s.import_project(&p.to_string()).is_err());
    assert_eq!(before, s.export_project().unwrap());
}

fn add_gate(s: &mut Session, name: &str, min: f64, max: f64) -> String {
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
    )
    .unwrap();
    s.active().unwrap().gates.last().unwrap().id.clone()
}

#[test]
fn fitted_fixed_normalization_uses_raw_control_acquisition_not_target_sample_gains() {
    let (mut s, mut c, ids) = setup();
    let mut d = dataset([0.; 3], false);
    d.columns = vec![
        vec![9., 10., 11., 12., 109., 110., 111., 112.],
        vec![9., 10., 11., 12., 29., 30., 31., 32.],
        vec![9., 10., 11., 12., 19., 20., 21., 22.],
    ];
    s.add_dataset(d).unwrap();
    let raw = s.active_id.clone().unwrap();
    let negative = add_gate(&mut s, "Negative", 0., 20.);
    let positive = add_gate(&mut s, "Positive", 100., 120.);
    s.dispatch("apply_reference_spectra",json!({"input":{"target_sample_id":ids[0],"detectors":["D0","D1","D2"],"controls":[{"source":{"name":"A","label":"A","range":10000},"sample_id":raw,"positive_gate_id":positive,"negative":{"sample_id":raw,"gate_id":negative},"normalization":{"mode":"detector","detector":"D1"}}]}})).unwrap();
    c["calibration_workflow"]["samples"][&raw] = calibration([200., 100., 100.]);
    configure(&mut s, &mut c);
    // Raw difference [100,20,10], fixed D1; recipient factors [.5,4,2].
    check_matrix(&matrix(&s, 2), &[[0.625, 0.025], [1., 1.], [0.25, 0.1]]);
    let model = s.samples[0]
        .spectral_control
        .as_ref()
        .unwrap()
        .source_model
        .as_ref()
        .unwrap();
    close(model.matrix[0][0], 5.);
    close(model.matrix[1][0], 1.);
    close(model.matrix[2][0], 0.5);
}

#[test]
fn raw_background_scales_without_normalization_and_adds_back_normalization_detector() {
    let (mut s, mut c, ids) = setup();
    s.add_dataset(dataset([1., 2., 3.], false)).unwrap();
    let bg = s.active_id.clone().unwrap();
    let gate = add_gate(&mut s, "Unstained", 0., 10.);
    c["backgrounds"] = json!([{"sample_id":bg,"gate_id":gate}]);
    c["members"][2]["active_unstained_owner"] = json!({"kind":"sample","sample_id":bg});
    c["members"][2]["background_policy"] = json!("explicit");
    c["calibration_workflow"]["samples"][&bg] = calibration([50., 100., 200.]);
    let raw = original_bits(&s);
    configure(&mut s, &mut c);
    let b = s.samples[2]
        .compensation_state
        .as_ref()
        .unwrap()
        .spectral_background
        .as_ref()
        .unwrap();
    assert_eq!(b.detector_values, vec![2., 8., 3.]);
    // Independent least squares on y-background with columns [1,.8,.2],[.025,1,.1].
    let (aa, ab, bb) = (1.68, 0.845, 1.010625);
    let (ay, by) = (79. + 0.8 * 96. + 0.2 * 17., 0.025 * 79. + 96. + 0.1 * 17.);
    let det = aa * bb - ab * ab;
    close_output(
        s.samples[2].data().columns[3][0],
        (ay * bb - by * ab) / det + 2.,
    );
    close_output(
        s.samples[2].data().columns[4][0],
        (by * aa - ay * ab) / det + 8.,
    );
    assert_eq!(raw, original_bits(&s));
    // Member metadata rather than a global recipient assumption determines scaling.
    assert_eq!(
        c["calibration_workflow"]["samples"][&ids[2]]["gains"]["D1"],
        json!(400.)
    );
    for cal in c["calibration_workflow"]["samples"]
        .as_object_mut()
        .unwrap()
        .values_mut()
    {
        cal["qc_gains"] = json!({"D0":1.,"D1":1.,"D2":1.});
    }
    c["target_calibration"]["qc_gains"] = json!({"D0":3.,"D1":2.,"D2":0.5});
    c["calibration_workflow"]["samples"][&bg]["qc_gains"] = json!({"D0":2.,"D1":0.5,"D2":1.});
    c["calibration_workflow"]["samples"][&ids[2]]["qc_gains"] = json!({"D0":1.,"D1":2.,"D2":0.5});
    c["calibration_workflow"]["qc_backgrounds"] = json!([bg]);
    configure(&mut s, &mut c);
    // Raw background uses effective gains and remains unnormalized.
    assert_eq!(
        s.samples[2]
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background
            .as_ref()
            .unwrap()
            .detector_values,
        vec![1., 32., 1.5]
    );
    check_matrix(&matrix(&s, 2), &[[1., 0.025], [0.8, 1.], [0.2, 0.1]]);
    assert_eq!(raw, original_bits(&s));
}

#[test]
fn own_source_override_adapts_selected_donor_and_preserves_global_selection() {
    let (mut s, mut c, _) = setup();
    s.add_dataset(dataset([30., 20., 10.], false)).unwrap();
    s.dispatch("compensate", local("A", [0.5, 0.3, 0.2]))
        .unwrap();
    let alternative = s.active_id.clone().unwrap();
    c["members"]
        .as_array_mut()
        .unwrap()
        .push(json!({"sample_id":alternative,"own_sources":["A"],"auto_update":true}));
    c["calibration_workflow"]["samples"][&alternative] = calibration([200., 100., 100.]);
    c["members"][0]["overrides"] =
        json!([{"source_name":"A","selection":{"kind":"control","sample_id":alternative}}]);
    configure(&mut s, &mut c);
    check_matrix(&matrix(&s, 0), &[[5. / 6., 0.1], [1., 1.], [2. / 3., 0.2]]);
    check_matrix(&matrix(&s, 2), &[[1., 0.025], [0.8, 1.], [0.2, 0.1]]);
    close(
        s.samples[0]
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.2,
    );
    close(
        s.samples[3]
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.3,
    );
}

#[test]
fn fitted_positive_and_negative_acquisition_mismatch_rejects_without_mutation() {
    let (mut s, mut c, ids) = setup();
    let mut d = dataset([0.; 3], false);
    d.columns = vec![
        vec![109., 110., 111., 112.],
        vec![29., 30., 31., 32.],
        vec![19., 20., 21., 22.],
    ];
    s.add_dataset(d).unwrap();
    let raw_positive = s.active_id.clone().unwrap();
    let positive = add_gate(&mut s, "Positive", 100., 120.);
    let mut d = dataset([0.; 3], false);
    d.columns = vec![vec![9., 10., 11., 12.]; 3];
    s.add_dataset(d).unwrap();
    let raw_negative = s.active_id.clone().unwrap();
    let negative = add_gate(&mut s, "Negative", 0., 20.);
    s.dispatch("apply_reference_spectra",json!({"input":{"target_sample_id":ids[0],"detectors":["D0","D1","D2"],"controls":[{"source":{"name":"A","label":"A","range":10000},"sample_id":raw_positive,"positive_gate_id":positive,"negative":{"sample_id":raw_negative,"gate_id":negative}}]}})).unwrap();
    c["calibration_workflow"]["samples"][&raw_positive] = calibration([100., 100., 100.]);
    c["calibration_workflow"]["samples"][&raw_negative] = calibration([100., 200., 100.]);
    let before = s.export_project().unwrap();
    let error = s
        .dispatch("configure_spectral_specimen", c.clone())
        .unwrap_err();
    assert!(error.to_lowercase().contains("negative"), "{error}");
    assert_eq!(before, s.export_project().unwrap());
    c["calibration_workflow"]["samples"][&raw_negative] = calibration([100., 100., 100.]);
    configure(&mut s, &mut c);
    check_matrix(&matrix(&s, 2), &[[1., 0.025], [0.8, 1.], [0.2, 0.1]]);
}

#[test]
fn calibrated_library_selection_resets_only_its_residual_source_column() {
    let (mut s, mut c, ids) = setup();
    configure(&mut s, &mut c);
    for (id, source, target, percent) in [(&ids[0], 3, 4, 20), (&ids[1], 4, 3, 30)] {
        s.dispatch("select_sample", json!({"id":id})).unwrap();
        s.dispatch(
            "quick_compensate",
            json!({"source":source,"target":target,"percent":percent}),
        )
        .unwrap();
    }
    assert_eq!(
        s.samples[2]
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix,
        Some(vec![vec![1., 0.3], vec![0.2, 1.]])
    );
    s.dispatch("save_spectral_library_entry",json!({"entry":{"id":"cal-b","revision":1,"title":"Calibrated B","role":"dye","material":"cells","detectors":["D0","D1","D2"],"spectra":[{"source":{"name":"B","label":"B","range":10000},"values":[0.1,1.,0.2],"normalization":"peak","normalization_detector":"D1","emission_detector":"D1"}],"calibration":calibration([100.,100.,100.])}})).unwrap();
    c["sources"][1]["selection"] = json!({"kind":"library","setup_id":"frozen-b"});
    c["library_imports"] = json!([{"catalog_id":"cal-b","setup_id":"frozen-b"}]);
    configure(&mut s, &mut c);
    check_matrix(&matrix(&s, 2), &[[1., 0.025], [0.8, 1.], [0.2, 0.1]]);
    assert_eq!(
        s.samples[2]
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix,
        Some(vec![vec![1., 0.], vec![0.2, 1.]])
    );
    assert_eq!(
        s.samples[1]
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix,
        Some(vec![vec![1., 0.3], vec![0.2, 1.]])
    );
}

#[test]
fn fitted_af_routes_acquisition_calibration_and_suppresses_only_its_active_background() {
    let (mut s, mut c, _) = setup();
    s.add_dataset(dataset([20., 30., 40.], false)).unwrap();
    let stored_target = s.active_id.clone().unwrap();
    let mut raw = dataset([0.; 3], false);
    raw.columns = vec![vec![5., 7.], vec![10., 14.], vec![100., 100.]];
    s.add_dataset(raw).unwrap();
    let acquisition = s.active_id.clone().unwrap();
    let positive = add_gate(&mut s, "AF positive", 4., 8.);
    s.dispatch("apply_reference_spectra",json!({"input":{
        "target_sample_id":stored_target,"detectors":["D0","D1","D2"],"controls":[],
        "autofluorescence":[{"source":{"name":"AF","label":"Autofluorescence","range":10000},"sample_id":acquisition,"positive_gate_id":positive}],
        "active_unstained_sample_id":acquisition
    }})).unwrap();
    c["sources"].as_array_mut().unwrap().push(json!({
        "source_name":"AF","selection":{"kind":"control","sample_id":stored_target},
        "role":"af","unstained_owner":{"kind":"sample","sample_id":acquisition}
    }));
    c["members"].as_array_mut().unwrap().push(json!({
        "sample_id":stored_target,"own_sources":["AF"],"auto_update":true,
        "active_unstained_owner":{"kind":"sample","sample_id":acquisition}
    }));
    c["members"][2]["active_unstained_owner"] = json!({"kind":"sample","sample_id":acquisition});
    c["members"][2]["background_policy"] = json!("explicit");
    c["backgrounds"] = json!([{"sample_id":acquisition,"gate_id":positive}]);
    c["calibration_workflow"]["samples"][&stored_target] = calibration([100., 100., 100.]);
    c["calibration_workflow"]["samples"][&acquisition] = calibration([50., 100., 400.]);
    let bits = original_bits(&s);
    configure(&mut s, &mut c);
    // AF median [6,12,100] came from the acquisition, not stored_target.
    // Recipient factors [2,4,.5] yield [12,48,50], peak-normalized at D2.
    let applied = s.samples[2].compensation_state.as_ref().unwrap();
    for (row, expected) in applied.matrix.iter().zip([0.24, 0.96, 1.]) {
        close(row[2], expected);
    }
    assert!(applied.spectral_background.is_none());
    let canonical = s.samples[3]
        .spectral_control
        .as_ref()
        .unwrap()
        .source_model
        .clone();
    for (row, expected) in canonical
        .as_ref()
        .unwrap()
        .matrix
        .iter()
        .zip([0.06, 0.12, 1.])
    {
        close(row[0], expected);
    }
    c["members"][2]["disabled_sources"] = json!(["AF"]);
    configure(&mut s, &mut c);
    let applied = s.samples[2].compensation_state.as_ref().unwrap();
    assert_eq!(applied.matrix[0].len(), 2);
    assert_eq!(
        applied
            .spectral_background
            .as_ref()
            .unwrap()
            .detector_values,
        vec![12., 48., 50.]
    );

    // A different active unstained owner must not activate this AF or suppress its background.
    s.add_dataset(dataset([1., 2., 3.], false)).unwrap();
    let other = s.active_id.clone().unwrap();
    let gate = add_gate(&mut s, "Other unstained", 0., 10.);
    c["backgrounds"]
        .as_array_mut()
        .unwrap()
        .push(json!({"sample_id":other,"gate_id":gate}));
    c["calibration_workflow"]["samples"][&other] = calibration([100., 100., 100.]);
    c["members"][2]["disabled_sources"] = json!([]);
    c["members"][2]["active_unstained_owner"] = json!({"kind":"sample","sample_id":other});
    configure(&mut s, &mut c);
    let applied = s.samples[2].compensation_state.as_ref().unwrap();
    assert_eq!(applied.matrix[0].len(), 2);
    assert_eq!(
        applied
            .spectral_background
            .as_ref()
            .unwrap()
            .detector_values,
        vec![1., 8., 6.]
    );
    assert_eq!(
        s.samples[3].spectral_control.as_ref().unwrap().source_model,
        canonical
    );
    assert_eq!(original_bits(&s)[..bits.len()], bits);
}
