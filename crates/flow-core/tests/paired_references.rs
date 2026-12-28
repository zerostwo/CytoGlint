use flow_core::{
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};

const DETECTORS: [&str; 4] = ["D0-A", "D0-H", "D1-A", "D1-H"];
fn data(control: usize) -> Dataset {
    // Independent raw oracle: median positive minus median negative cancels the
    // identical [9,10,11,12] noise. Last population has valid H but zero A signal.
    let signals = if control == 0 {
        [
            [0., 0., 0., 0.],
            [40., 100., 200., 20.],
            [80., 200., 100., 80.],
            [0., 300., 0., 60.],
        ]
    } else {
        [
            [0., 0., 0., 0.],
            [100., 30., 20., 100.],
            [200., 80., 40., 200.],
            [0., 60., 0., 300.],
        ]
    };
    Dataset {
        unavailable_channels: Default::default(),
        name: format!("Paired raw control {control}"),
        channels: DETECTORS
            .iter()
            .map(|name| Channel {
                name: (*name).into(),
                label: (*name).into(),
                range: 1000.,
            })
            .collect(),
        columns: (0..4)
            .map(|d| {
                (0..16)
                    .map(|i| [9., 10., 11., 12.][i % 4] + signals[i / 4][d])
                    .collect()
            })
            .collect(),
        metadata: Default::default(),
    }
}
fn gate(s: &mut Session, x: usize, name: &str, min: f64, max: f64) -> String {
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":x,"y":x,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
    )
    .unwrap();
    s.active().unwrap().gates.last().unwrap().id.clone()
}
fn setup() -> (Session, Value) {
    let mut s = Session::default();
    let mut controls = vec![];
    for i in 0..2 {
        s.add_dataset(data(i)).unwrap();
        let id = s.active_id.clone().unwrap();
        let x = if i == 0 { 1 } else { 3 };
        let negative = gate(&mut s, x, "Negative", 0., 20.);
        let positive = gate(&mut s, x, "Positive", 100., 120.);
        for basis in ["H", "A"] {
            controls.push(json!({"source":{"name":format!("Dye{i}-{basis}"),"label":format!("Dye{i}-{basis}"),"range":1000},"sample_id":id,"positive_gate_id":positive,"negative":{"sample_id":id,"gate_id":negative}}));
        }
    }
    s.add_dataset(data(0)).unwrap();
    let r = json!({"input":{"paired":true,"target_sample_id":s.active_id,"detectors":DETECTORS,"controls":controls},"unmixing":{"method":"ls"}});
    (s, r)
}
fn target<'a>(s: &'a Session, r: &Value) -> &'a Sample {
    s.samples
        .iter()
        .find(|x| x.id == r["input"]["target_sample_id"].as_str().unwrap())
        .unwrap()
}
fn close(a: f64, b: f64) {
    assert!((a - b).abs() < 1e-5 * b.abs().max(1.), "{a} != {b}");
}
fn change_gate(s: &mut Session, r: &Value, min: f64, max: f64) {
    s.dispatch(
        "select_sample",
        json!({"id":r["input"]["controls"][0]["sample_id"]}),
    )
    .unwrap();
    s.dispatch("set_gate",json!({"id":r["input"]["controls"][0]["positive_gate_id"],"shape":{"type":"range","min":min,"max":max}})).unwrap();
}
fn basis<'a>(report: &'a Value, name: &str) -> &'a Value {
    &report["basis_reports"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["basis"] == name)
        .unwrap()["report"]
}
fn bits(s: &Session) -> Vec<Vec<Vec<u32>>> {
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

#[test]
fn raw_shared_populations_produce_distinct_family_vectors_and_fixed_normalizers() {
    let (mut s, mut r) = setup();
    let original = bits(&s);
    r["input"]["controls"][0]["normalization"] = json!({"mode":"detector","detector":"D1-H"});
    let report = s
        .dispatch("calculate_reference_spectra", r.clone())
        .unwrap();
    assert_eq!(report["valid"], true);
    assert_eq!(report["unavailable_bases"], json!([]));
    assert_eq!(
        basis(&report, "height")["controls"][0]["quality_channel"],
        "D0-H"
    );
    assert_eq!(
        basis(&report, "area")["controls"][0]["quality_channel"],
        "D0-H"
    );
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let m = target(&s, &r).compensation_state.as_ref().unwrap();
    let expected = [
        [0., 0.2, 0., 1.],
        [5., 0., 0.3, 0.],
        [0., 1., 0., 0.2],
        [1., 0., 1., 0.],
    ];
    for (row, want) in m.matrix.iter().zip(expected) {
        for (v, w) in row.iter().zip(want) {
            close(*v, w);
        }
    }
    assert_eq!(
        m.source_channels
            .as_ref()
            .unwrap()
            .iter()
            .map(|c| c.name.as_str())
            .collect::<Vec<_>>(),
        vec!["Dye0-H", "Dye0-A", "Dye1-H", "Dye1-A"]
    );
    assert_eq!(
        m.spectral_bases.as_ref().unwrap()[0].detector_indices,
        vec![1, 3]
    );
    assert_eq!(
        m.spectral_bases.as_ref().unwrap()[0].source_indices,
        vec![0, 2]
    );
    assert_eq!(bits(&s), original);
}

#[test]
fn invalid_area_source_retains_sibling_and_restores_only_identity_for_returning_output() {
    let (mut s, r) = setup();
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    s.dispatch(
        "select_sample",
        json!({"id":r["input"]["target_sample_id"]}),
    )
    .unwrap();
    for (source, target, percent) in [(4, 6, 20), (5, 7, 30)] {
        s.dispatch(
            "quick_compensate",
            json!({"source":source,"target":target,"percent":percent}),
        )
        .unwrap();
    }
    change_gate(&mut s, &r, 300., 320.);
    let sample = target(&s, &r);
    let m = sample.compensation_state.as_ref().unwrap();
    assert_eq!(
        m.source_channels
            .as_ref()
            .unwrap()
            .iter()
            .map(|c| c.name.as_str())
            .collect::<Vec<_>>(),
        vec!["Dye0-H", "Dye1-H", "Dye1-A"]
    );
    assert_eq!(m.matrix[0], vec![0., 0., 1.]);
    assert_eq!(m.matrix[2], vec![0., 0., 0.2]);
    assert_eq!(
        m.residual_matrix,
        Some(vec![vec![1., 0., 0.], vec![0.2, 1., 0.], vec![0., 0., 1.]])
    );
    let report = &sample.reference_spectra.as_ref().unwrap().report;
    assert_eq!(report["valid"], true);
    assert_eq!(report["unavailable_bases"], json!([]));
    assert_eq!(report["excluded_sources"][0]["name"], "Dye0-A");
    assert_eq!(basis(report, "area")["valid"], true);
    change_gate(&mut s, &r, 100., 120.);
    let m = target(&s, &r).compensation_state.as_ref().unwrap();
    assert_eq!(m.source_channels.as_ref().unwrap().len(), 4);
    assert_eq!(m.residual_matrix.as_ref().unwrap()[2][0], 0.2);
    assert_eq!(m.residual_matrix.as_ref().unwrap()[3][1], 0.);
}

#[test]
fn missing_area_assignments_are_reported_and_raw_area_detector_rows_remain_zero() {
    let (mut s, mut r) = setup();
    r["input"]["controls"]
        .as_array_mut()
        .unwrap()
        .retain(|c| c["source"]["name"].as_str().unwrap().ends_with("-H"));
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let sample = target(&s, &r);
    let m = sample.compensation_state.as_ref().unwrap();
    assert_eq!(m.matrix[0], vec![0., 0.]);
    assert_eq!(m.matrix[2], vec![0., 0.]);
    assert!(m.spectral_bases.as_ref().unwrap()[1]
        .source_indices
        .is_empty());
    assert_eq!(
        sample.reference_spectra.as_ref().unwrap().report["unavailable_bases"],
        json!(["area"])
    );
}

#[test]
fn invalid_shared_population_contract_gate_or_family_normalizer_is_atomic() {
    let (mut s, r) = setup();
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let saved = s.export_project().unwrap();
    let mut cases = vec![];
    let mut x = r.clone();
    x["input"]["controls"][1]["positive_gate_id"] =
        x["input"]["controls"][1]["negative"]["gate_id"].clone();
    cases.push(x);
    let mut x = r.clone();
    x["input"]["controls"][0]["positive_gate_id"] = json!("missing");
    x["input"]["controls"][1]["positive_gate_id"] = json!("missing");
    cases.push(x);
    let mut x = r.clone();
    x["input"]["controls"][0]["normalization"] = json!({"mode":"detector","detector":"D1-A"});
    cases.push(x);
    let mut x = r.clone();
    x["input"]["controls"][0]["quality_channel"] = json!("D1-H");
    cases.push(x);
    for request in cases {
        assert!(s.dispatch("apply_reference_spectra", request).is_err());
        assert_eq!(s.export_project().unwrap(), saved);
    }
}

#[test]
fn paired_gate_refresh_respects_manual_application_and_automatic_updates() {
    let (mut s, mut r) = setup();
    r["input"]["auto_update"] = json!(false);
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let old = target(&s, &r).compensation_state.clone();
    change_gate(&mut s, &r, 200., 220.);
    assert_eq!(target(&s, &r).compensation_state, old);
    assert!(
        target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .needs_update
    );
    s.dispatch(
        "refresh_reference_spectra",
        json!({"target_sample_id":r["input"]["target_sample_id"]}),
    )
    .unwrap();
    let m = target(&s, &r).compensation_state.as_ref().unwrap();
    close(m.matrix[3][0], 0.4);
    close(m.matrix[0][1], 0.8);
    s.dispatch(
        "set_reference_spectra_auto_update",
        json!({"target_sample_id":r["input"]["target_sample_id"],"enabled":true}),
    )
    .unwrap();
    change_gate(&mut s, &r, 100., 120.);
    let m = target(&s, &r).compensation_state.as_ref().unwrap();
    close(m.matrix[3][0], 0.2);
    close(m.matrix[0][1], 0.2);
}

#[test]
fn height_af_suppresses_only_height_background_and_solver_slices_preserve_area_weights() {
    let (mut s, mut r) = setup();
    r["input"]["controls"].as_array_mut().unwrap().truncate(2);
    let mut background = data(0);
    background.columns = vec![vec![5.; 4], vec![10.; 4], vec![20.; 4], vec![100.; 4]];
    s.add_dataset(background).unwrap();
    let owner = s.active_id.clone().unwrap();
    let population = gate(&mut s, 1, "Unstained", 0., 20.);
    r["input"]["active_unstained_sample_id"] = json!(owner);
    r["input"]["background"] = json!({"sample_id":owner,"gate_id":population});
    r["input"]["autofluorescence"] = json!([{"source":{"name":"AF-H","label":"AF-H","range":1000},"sample_id":owner,"positive_gate_id":population}]);
    let constant = |sd: f64| json!({"mfi0":0.,"sd0":sd,"cv_limit":0.,"alpha":0.,"beta":0.5});
    let square_only = json!({"mfi0":0.,"sd0":1.,"cv_limit":0.,"alpha":f64::MAX,"beta":2.});
    r["unmixing"] = json!({"method":"wls_event","event_weight_models":[constant(1.),square_only,constant(2.),square_only]});
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let sample = target(&s, &r);
    let m = sample.compensation_state.as_ref().unwrap();
    assert_eq!(
        m.source_channels
            .as_ref()
            .unwrap()
            .iter()
            .map(|c| c.name.as_str())
            .collect::<Vec<_>>(),
        vec!["Dye0-H", "Dye0-A", "AF-H"]
    );
    let bg = m.spectral_background.as_ref().unwrap();
    assert_eq!(bg.detector_values, vec![5., 0., 20., 0.]);
    close(m.matrix[1][2], 0.1);
    close(m.matrix[3][2], 1.);
    // Event zero is raw [9,9,9,9]. H is a square solve with no background;
    // area is weighted overdetermined, subtracts [5,20], and has zero addback.
    close(sample.data().columns[4][0] as f64, (9. - 0.1 * 9.) / 0.98);
    close(sample.data().columns[6][0] as f64, (9. - 0.2 * 9.) / 0.98);
    close(
        sample.data().columns[5][0] as f64,
        (0.2 * 4. + 0.25 * (-11.)) / (0.2 * 0.2 + 0.25),
    );
    let report = &sample.reference_spectra.as_ref().unwrap().report;
    assert_eq!(
        basis(report, "height")["background"]["reason"],
        "autofluorescence"
    );
    assert_eq!(basis(report, "area")["background"]["valid"], true);
}

#[test]
fn rank_deficient_area_references_do_not_discard_valid_height_family() {
    let (mut s, mut r) = setup();
    let mut duplicate_area = data(1);
    let first = data(0);
    duplicate_area.columns[0] = first.columns[0].clone();
    duplicate_area.columns[2] = first.columns[2].clone();
    s.add_dataset(duplicate_area).unwrap();
    let id = s.active_id.clone().unwrap();
    let negative = gate(&mut s, 3, "Negative", 0., 20.);
    let positive = gate(&mut s, 3, "Positive", 100., 120.);
    for i in [2, 3] {
        r["input"]["controls"][i]["sample_id"] = json!(id);
        r["input"]["controls"][i]["positive_gate_id"] = json!(positive);
        r["input"]["controls"][i]["negative"] = json!({"sample_id":id,"gate_id":negative});
    }
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let sample = target(&s, &r);
    let report = &sample.reference_spectra.as_ref().unwrap().report;
    assert_eq!(report["valid"], true);
    assert_eq!(report["unavailable_bases"], json!(["area"]));
    assert!(basis(report, "area")["error"]
        .as_str()
        .unwrap()
        .contains("rank"));
    let m = sample.compensation_state.as_ref().unwrap();
    assert_eq!(m.matrix[0], vec![0., 0.]);
    close(m.matrix[1][0], 1.);
    close(m.matrix[1][1], 0.3);
    close(m.matrix[3][0], 0.2);
    close(m.matrix[3][1], 1.);
}

#[test]
fn fixed_weight_solver_slices_interleaved_detector_weights_per_family() {
    let (mut s, mut r) = setup();
    r["input"]["controls"].as_array_mut().unwrap().truncate(2);
    r["unmixing"] = json!({"method":"wls","weights":[1.,4.,9.,16.]});
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let sample = target(&s, &r);
    close(
        sample.data().columns[4][0] as f64,
        (4. * 9. + 16. * 0.2 * 9.) / (4. + 16. * 0.2 * 0.2),
    );
    close(
        sample.data().columns[5][0] as f64,
        (0.2 * 9. + 9. * 9.) / (0.2 * 0.2 + 9.),
    );
    let m = sample.compensation_state.as_ref().unwrap();
    assert_eq!(m.weights, Some(vec![1., 4., 9., 16.]));
}

#[test]
fn disappearing_area_output_preserves_unavailable_target_gate_and_raw_events() {
    let (mut s, r) = setup();
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    s.dispatch(
        "select_sample",
        json!({"id":r["input"]["target_sample_id"]}),
    )
    .unwrap();
    let output_gate = gate(&mut s, 5, "Population on Dye0-A", 0., 100.);
    assert!(!output_gate.is_empty());
    s.dispatch(
        "select_sample",
        json!({"id":r["input"]["controls"][0]["sample_id"]}),
    )
    .unwrap();
    let before: Vec<_> = s
        .samples
        .iter()
        .map(|s| serde_json::to_value(&s.original).unwrap())
        .collect();
    let result = s.dispatch(
        "set_gate",
        json!({
            "id":r["input"]["controls"][0]["positive_gate_id"],
            "shape":{"type":"range","min":300.,"max":320.}
        }),
    );
    result.unwrap();
    let sample = target(&s, &r);
    let gate = sample.gates.iter().find(|g| g.id == output_gate).unwrap();
    let axis = gate.geometry().unwrap().x;
    assert_eq!(sample.data().channels[axis].name, "Dye0-A");
    assert!(sample.data().unavailable_channels.contains_key(&axis));
    assert!(sample.data().columns[axis].is_empty());
    assert_eq!(
        sample
            .compensation_state
            .as_ref()
            .unwrap()
            .source_channels
            .as_ref()
            .unwrap()
            .len(),
        3
    );
    s.dispatch(
        "select_sample",
        json!({"id":r["input"]["target_sample_id"]}),
    )
    .unwrap();
    let view = s.view().unwrap();
    let gate = view["gates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["id"] == output_gate)
        .unwrap();
    assert_eq!(gate["available"], false);
    assert!(gate["count"].is_null());
    assert_eq!(
        s.samples
            .iter()
            .map(|s| serde_json::to_value(&s.original).unwrap())
            .collect::<Vec<_>>(),
        before
    );
}
