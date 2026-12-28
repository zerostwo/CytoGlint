//! Independent command-level checks for bounded, non-destructive bivariate drafts.
//! Oracles below are explicit two-dimensional inverses, never the product solver.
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
        label: format!("label {name}"),
        range: 262144.,
    }
}
fn data(name: &str, n: usize) -> Dataset {
    Dataset {
        name: name.into(),
        channels: ["FL1-A", "FL2-A", "FL3-A", "FSC-A", "Time"]
            .map(ch)
            .to_vec(),
        columns: vec![
            (0..n).map(|i| i as f32 + 10.).collect(),
            (0..n).map(|i| 30. + (i % 7) as f32).collect(),
            (0..n).map(|i| 5. - (i % 11) as f32).collect(),
            (0..n).map(|i| 100. + i as f32).collect(),
            (0..n).map(|i| i as f32).collect(),
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn fixture(n: usize, spectral: bool) -> Session {
    let mut s = Session::default();
    s.add_dataset(data("bivariate fixture", n)).unwrap();
    let mut model = json!({"channels":[0,1],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"});
    if spectral {
        model["method"] = json!("ls");
        model["source_channels"] = json!([ch("Dye-X-A"), ch("Dye-Y-A")]);
        model["residual_matrix"] = json!([[1., -0.15], [0.25, 1.]]);
    }
    call(&mut s, "compensate", model);
    s
}
fn call(s: &mut Session, command: &str, p: Value) -> Value {
    s.dispatch(command, p)
        .unwrap_or_else(|e| panic!("{command}: {e}"))
}
fn open(s: &mut Session, id: &str) -> Value {
    call(s, "open_bivariate_draft", json!({"sample_id":id}))
}
fn request(opened: &Value, mode: &str, panels: Value, max_events: usize) -> Value {
    json!({"sample_id":opened["sample_id"],"base":opened["base"],"matrix":opened["matrix"],
        "mode":mode,"gate_id":null,"panels":panels,"max_events":max_events,
        "x_transform":{"type":"linear"},"y_transform":{"type":"linear"}})
}
fn apply_request(opened: &Value, matrix: Value) -> Value {
    json!({"sample_id":opened["sample_id"],"base":opened["base"],"matrix":matrix})
}
fn slot(opened: &Value, name: &str) -> usize {
    opened["axes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["name"] == name)
        .unwrap()["matrix_index"]
        .as_u64()
        .unwrap() as usize
}
fn snapshot(s: &Session) -> Value {
    json!({"session":s,"past":s.compensation_history.len(),"future":s.compensation_future.len(),
        "sample_history":s.samples.iter().map(|x| (&x.compensation_undo,&x.compensation_redo)).collect::<Vec<_>>()})
}
fn bits(s: &Session) -> Vec<Vec<Vec<u32>>> {
    s.samples
        .iter()
        .map(|x| {
            x.original
                .columns
                .iter()
                .map(|c| c.iter().map(|v| v.to_bits()).collect())
                .collect()
        })
        .collect()
}
fn close(a: &Value, b: f64) {
    let a = a.as_f64().unwrap();
    assert!(
        (a - b).abs() < 3e-5 * b.abs().max(1.),
        "actual {a}, expected {b}"
    );
}
fn indices(p: &Value, panel: usize) -> Vec<usize> {
    serde_json::from_value(p["panels"][panel]["data"]["indices"].clone()).unwrap()
}
fn pair_inverse(x: f64, y: f64, upper: f64, lower: f64) -> [f64; 2] {
    [
        (x - upper * y) / (1. - upper * lower),
        (y - lower * x) / (1. - upper * lower),
    ]
}

#[test]
fn partial_ordinary_open_pads_fluorescence_and_leaves_scatter_time_read_only() {
    let mut s = fixture(40, false);
    let id = s.active_id.clone().unwrap();
    let before = snapshot(&s);
    let o = open(&mut s, &id);
    assert_eq!(snapshot(&s), before);
    assert_eq!(o["spectral"], false);
    assert!(o["base"].as_str().is_some_and(|v| !v.is_empty()));
    let (a, b, c) = (slot(&o, "FL1-A"), slot(&o, "FL2-A"), slot(&o, "FL3-A"));
    assert_eq!(o["matrix"].as_array().unwrap().len(), 3);
    assert_eq!(o["matrix"][a][b], 0.1);
    assert_eq!(o["matrix"][b][a], 0.2);
    assert_eq!(o["matrix"][c][c], 1.);
    assert_eq!(o["matrix"][c][a], 0.);
    for axis in o["axes"].as_array().unwrap() {
        if axis["name"] == "FSC-A" || axis["name"] == "Time" {
            assert!(axis["matrix_index"].is_null());
        }
    }
    let mut matrix = o["matrix"].clone();
    matrix[c][b] = json!(0.3);
    call(&mut s, "apply_bivariate_draft", apply_request(&o, matrix));
    let raw = &s.samples[0].original.columns;
    for e in 0..40 {
        let u = pair_inverse(raw[0][e] as f64, raw[1][e] as f64, 0.1, 0.2);
        close(
            &json!(s.samples[0].data().columns[2][e]),
            raw[2][e] as f64 - 0.3 * u[1],
        );
    }
}

#[test]
fn ordinary_modes_share_original_rows_and_use_distinct_independent_inverses() {
    let mut s = fixture(101, false);
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let before = snapshot(&s);
    let mut req = request(&o, "editing", json!([{"x":0,"y":1},{"x":1,"y":2}]), 13);
    req["matrix"][slot(&o, "FL2-A")][slot(&o, "FL1-A")] = json!(0.4);
    let mut common = None;
    for mode in ["editing", "pre_editing", "blank"] {
        req["mode"] = json!(mode);
        let p = call(&mut s, "preview_bivariate_draft", req.clone());
        assert_eq!(p["sample_total"], 101);
        assert_eq!(p["population_total"], 101);
        assert_eq!(p["preview_events"], 13);
        assert_eq!(p["mode"], mode);
        let rows = indices(&p, 0);
        assert_eq!(rows.len(), 13);
        assert_eq!(rows, (88..101).collect::<Vec<_>>());
        assert_eq!(rows, indices(&p, 1));
        if let Some(old) = &common {
            assert_eq!(&rows, old);
        } else {
            common = Some(rows.clone());
        }
        for (k, &e) in rows.iter().enumerate() {
            let raw = &s.samples[0].original.columns;
            let (x, y) = (raw[0][e] as f64, raw[1][e] as f64);
            let expected = match mode {
                "editing" => pair_inverse(x, y, 0.1, 0.4),
                "pre_editing" => pair_inverse(x, y, 0.1, 0.2),
                _ => [x, y],
            };
            close(&p["panels"][0]["data"]["points"][k][0], expected[0]);
            close(&p["panels"][0]["data"]["points"][k][1], expected[1]);
            close(&p["panels"][1]["data"]["points"][k][0], expected[1]);
            close(&p["panels"][1]["data"]["points"][k][1], raw[2][e] as f64);
        }
        assert_eq!(snapshot(&s), before);
    }
}

#[test]
fn spectral_blank_is_unmixed_not_detector_data_and_apply_preserves_reference() {
    let mut s = fixture(71, true);
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let original = bits(&s);
    let baseline = s.samples[0].compensation_state.clone().unwrap();
    let n = s.compensation_history.len();
    let before = snapshot(&s);
    let mut req = request(&o, "editing", json!([{"x":5,"y":6},{"x":6,"y":5}]), 17);
    req["matrix"] = json!([[1., -0.1], [-0.3, 1.]]);
    let mut rows = None;
    for mode in ["editing", "pre_editing", "blank"] {
        req["mode"] = json!(mode);
        let p = call(&mut s, "preview_bivariate_draft", req.clone());
        let actual = indices(&p, 0);
        assert_eq!(actual, indices(&p, 1));
        if let Some(old) = &rows {
            assert_eq!(&actual, old);
        } else {
            rows = Some(actual.clone());
        }
        for (k, &e) in actual.iter().enumerate() {
            let raw = &s.samples[0].original.columns;
            let unmixed =
                pair_inverse(raw[0][e] as f64, raw[1][e] as f64, 0.1, 0.2).map(|v| v as f32 as f64);
            let expected = match mode {
                "editing" => pair_inverse(unmixed[0], unmixed[1], -0.1, -0.3),
                "pre_editing" => pair_inverse(unmixed[0], unmixed[1], -0.15, 0.25),
                _ => unmixed,
            };
            close(&p["panels"][0]["data"]["points"][k][0], expected[0]);
            close(&p["panels"][0]["data"]["points"][k][1], expected[1]);
            close(&p["panels"][1]["data"]["points"][k][0], expected[1]);
        }
        assert_eq!(snapshot(&s), before);
    }
    // Last visible mode was Blank, but Apply always accepts the Editing matrix.
    call(
        &mut s,
        "apply_bivariate_draft",
        apply_request(&o, req["matrix"].clone()),
    );
    assert_eq!(s.compensation_history.len(), n + 1);
    let after = s.samples[0].compensation_state.clone().unwrap();
    let mut expected = baseline.clone();
    expected.residual_matrix = Some(vec![vec![1., -0.1], vec![-0.3, 1.]]);
    assert_eq!(after, expected);
    for e in 0..71 {
        let raw = &s.samples[0].original.columns;
        let u = pair_inverse(raw[0][e] as f64, raw[1][e] as f64, 0.1, 0.2).map(|v| v as f32 as f64);
        let expected = pair_inverse(u[0], u[1], -0.1, -0.3);
        close(&json!(s.samples[0].data().columns[5][e]), expected[0]);
        close(&json!(s.samples[0].data().columns[6][e]), expected[1]);
    }
    let accepted = s.samples[0].data().columns.clone();
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.samples[0].compensation_state.as_ref(), Some(&baseline));
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(s.samples[0].data().columns, accepted);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(reopened.samples[0].compensation_state, Some(expected));
    assert_eq!(reopened.samples[0].data().columns, accepted);
    assert_eq!(bits(&s), original);
    assert_eq!(bits(&reopened), original);
}

fn add_gate(s: &mut Session, axis: usize, min: f64, max: f64) {
    s.samples[0].gates.push(Gate {
        id: "accepted-range".into(),
        name: "Accepted range".into(),
        parent_id: None,
        definition: GateDefinition::Geometry(GeometricGate {
            shape: Shape::Range { min, max },
            x: axis,
            y: axis,
            x_transform: Transform::Linear,
            y_transform: Transform::Linear,
            owner_plot_id: None,
            dynamic_axes: false,
            ellipse_frame: None,
            polygon_rule: None,
        }),
    });
}

#[test]
fn gate_membership_uses_accepted_data_before_draft_with_full_population_counts() {
    let mut s = fixture(1001, false);
    add_gate(&mut s, 1, -30., 0.);
    let id = s.active_id.clone().unwrap();
    let accepted: Vec<usize> = (0..1001)
        .filter(|&e| {
            let c = &s.samples[0].original.columns;
            let y = pair_inverse(c[0][e] as f64, c[1][e] as f64, 0.1, 0.2)[1] as f32;
            (-30. ..=0.).contains(&y)
        })
        .collect();
    assert!(accepted.len() > 23);
    let o = open(&mut s, &id);
    let before = snapshot(&s);
    let mut req = request(&o, "editing", json!([{"x":0,"y":1},{"x":2,"y":1}]), 23);
    req["gate_id"] = json!("accepted-range");
    req["matrix"][slot(&o, "FL2-A")][slot(&o, "FL1-A")] = json!(0.6);
    let mut rows = None;
    for mode in ["editing", "pre_editing", "blank"] {
        req["mode"] = json!(mode);
        let p = call(&mut s, "preview_bivariate_draft", req.clone());
        assert_eq!(p["population_total"], accepted.len());
        assert_eq!(p["sample_total"], 1001);
        let actual = indices(&p, 0);
        assert_eq!(actual.len(), 23);
        assert_eq!(actual, accepted[accepted.len() - 23..]);
        assert_eq!(actual, indices(&p, 1));
        assert!(actual.iter().all(|e| accepted.contains(e)));
        if let Some(old) = &rows {
            assert_eq!(&actual, old);
        } else {
            rows = Some(actual);
        }
        // Editing sends all selected Y values below -30. Re-evaluating the gate
        // against this draft would wrongly make the plot empty.
        if mode == "editing" {
            assert!(p["panels"][0]["data"]["points"]
                .as_array()
                .unwrap()
                .iter()
                .all(|v| v[1].as_f64().unwrap() < -30.));
        }
        assert_eq!(snapshot(&s), before);
    }
}

#[test]
fn named_nonactive_preview_and_apply_preserve_active_sample_and_other_state() {
    let mut s = fixture(50, false);
    let id = s.active_id.clone().unwrap();
    s.add_dataset(data("unrelated active", 20)).unwrap();
    let active = s.active_id.clone();
    let unrelated = serde_json::to_value(&s.samples[1]).unwrap();
    let o = open(&mut s, &id);
    let before = snapshot(&s);
    let req = request(&o, "blank", json!([{"x":0,"y":1}]), 10);
    call(&mut s, "preview_bivariate_draft", req);
    assert_eq!(snapshot(&s), before);
    let mut matrix = o["matrix"].clone();
    matrix[slot(&o, "FL2-A")][slot(&o, "FL1-A")] = json!(0.37);
    call(&mut s, "apply_bivariate_draft", apply_request(&o, matrix));
    assert_eq!(s.active_id, active);
    assert_eq!(serde_json::to_value(&s.samples[1]).unwrap(), unrelated);
    close(
        &json!(s.samples[0].data().columns[1][0]),
        (30. - 0.37 * 10.) / (1. - 0.1 * 0.37),
    );
}

#[test]
fn unchanged_apply_is_exact_noop_including_partial_model_and_redo_history() {
    for spectral in [false, true] {
        let mut s = fixture(30, spectral);
        let id = s.active_id.clone().unwrap();
        call(
            &mut s,
            "quick_compensate",
            json!({"source":if spectral {5} else {0},"target":if spectral {6} else {1},"percent":37.}),
        );
        call(&mut s, "undo_compensation", json!({}));
        assert!(!s.compensation_future.is_empty());
        let o = open(&mut s, &id);
        let before = snapshot(&s);
        call(
            &mut s,
            "apply_bivariate_draft",
            apply_request(&o, o["matrix"].clone()),
        );
        assert_eq!(snapshot(&s), before);
    }
}

#[test]
fn stale_compensation_baseline_rejects_preview_and_apply_without_mutation() {
    let mut s = fixture(40, false);
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    call(
        &mut s,
        "quick_compensate",
        json!({"source":0,"target":1,"percent":33.}),
    );
    let before = snapshot(&s);
    assert!(s
        .dispatch(
            "preview_bivariate_draft",
            request(&o, "editing", json!([{"x":0,"y":1}]), 10)
        )
        .is_err());
    assert!(s
        .dispatch(
            "apply_bivariate_draft",
            apply_request(&o, o["matrix"].clone())
        )
        .is_err());
    assert_eq!(snapshot(&s), before);
}

#[test]
fn invalid_matrix_and_request_bounds_fail_atomically() {
    let mut s = fixture(40, true);
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let before = snapshot(&s);
    let req = request(&o, "editing", json!([{"x":5,"y":6}]), 10);
    for matrix in [
        json!([[1., 1.], [1., 1.]]),
        json!([[1., 0.]]),
        json!([[0.5, 0.], [0., 1.]]),
        json!([[1., null], [0., 1.]]),
    ] {
        let mut bad = req.clone();
        bad["matrix"] = matrix.clone();
        assert!(
            s.dispatch("preview_bivariate_draft", bad).is_err(),
            "preview accepted {matrix}"
        );
        assert!(
            s.dispatch("apply_bivariate_draft", apply_request(&o, matrix.clone()))
                .is_err(),
            "apply accepted {matrix}"
        );
        assert_eq!(snapshot(&s), before);
    }
    for (key, value) in [
        ("mode", json!("unknown")),
        ("max_events", json!(100_000_001)),
        ("panels", json!([{"x":999,"y":6}])),
        ("panels", json!([{"x":0,"y":6}])),
        ("panels", json!([])),
        ("panels", json!(vec![json!({"x":5,"y":6}); 65])),
        ("gate_id", json!("missing")),
    ] {
        let mut bad = req.clone();
        bad[key] = value;
        assert!(
            s.dispatch("preview_bivariate_draft", bad).is_err(),
            "accepted invalid {key}"
        );
        assert_eq!(snapshot(&s), before);
    }
}

#[test]
fn supported_but_singular_ordinary_matrix_rejects_atomically() {
    let mut s = fixture(20, false);
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let before = snapshot(&s);
    let matrix = json!([[1., 1., 0.], [1., 1., 0.], [0., 0., 1.]]);
    let mut req = request(&o, "editing", json!([{"x":0,"y":1}]), 10);
    req["matrix"] = matrix.clone();
    assert!(s.dispatch("preview_bivariate_draft", req).is_err());
    assert!(s
        .dispatch("apply_bivariate_draft", apply_request(&o, matrix))
        .is_err());
    assert_eq!(snapshot(&s), before);
}

#[test]
fn display_transforms_are_applied_after_compensation_without_changing_rows() {
    let mut s = fixture(103, false);
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let mut req = request(&o, "editing", json!([{"x":0,"y":1}]), 17);
    req["x_transform"] = json!({"type":"asinh","cofactor":5.});
    req["y_transform"] = json!({"type":"asinh","cofactor":11.});
    let before = snapshot(&s);
    let p = call(&mut s, "preview_bivariate_draft", req);
    let rows = indices(&p, 0);
    assert_eq!(rows, (86..103).collect::<Vec<_>>());
    for (k, &e) in rows.iter().enumerate() {
        let raw = &s.samples[0].original.columns;
        let u = pair_inverse(raw[0][e] as f64, raw[1][e] as f64, 0.1, 0.2).map(|v| v as f32 as f64);
        close(&p["panels"][0]["data"]["points"][k][0], (u[0] / 5.).asinh());
        close(
            &p["panels"][0]["data"]["points"][k][1],
            (u[1] / 11.).asinh(),
        );
    }
    assert_eq!(snapshot(&s), before);
}

#[test]
fn rendering_budget_bounds_many_panels_but_keeps_accepted_counts_and_common_rows() {
    let mut s = fixture(50_123, false);
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let p = call(
        &mut s,
        "preview_bivariate_draft",
        request(&o, "editing", json!(vec![json!({"x":0,"y":1}); 4]), 50_000),
    );
    assert_eq!(p["population_total"], 50_123);
    assert_eq!(p["sample_total"], 50_123);
    assert_eq!(p["preview_events"], 50_000);
    let rows = indices(&p, 0);
    assert_eq!(rows.len(), 20_000);
    assert!(rows.iter().all(|&e| (123..50_123).contains(&e)));
    for panel in 0..4 {
        assert_eq!(indices(&p, panel), rows);
        let d = &p["panels"][panel]["data"];
        assert_eq!(d["sampled"], 20_000);
        assert_eq!(d["shown"], 20_000);
        assert_eq!(d["population_total"], 50_123);
        assert_eq!(d["population_total_is_preview"], false);
        assert_eq!(d["bounds_is_preview"], true);
    }
}

#[test]
fn unprocessed_sample_opens_identity_and_noop_does_not_install_model() {
    let mut s = Session::default();
    s.add_dataset(data("raw", 20)).unwrap();
    let id = s.active_id.clone().unwrap();
    let before = snapshot(&s);
    let o = open(&mut s, &id);
    assert_eq!(
        o["matrix"],
        json!([[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]])
    );
    let p = call(
        &mut s,
        "preview_bivariate_draft",
        request(&o, "blank", json!([{"x":0,"y":1}]), 2),
    );
    assert_eq!(indices(&p, 0), vec![18, 19]);
    call(
        &mut s,
        "apply_bivariate_draft",
        apply_request(&o, o["matrix"].clone()),
    );
    assert_eq!(snapshot(&s), before);
    assert!(s.samples[0].compensation_state.is_none());
}

#[test]
fn zero_event_limit_clears_display_but_preserves_population_count() {
    let mut s = fixture(83, false);
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let before = snapshot(&s);
    let p = call(
        &mut s,
        "preview_bivariate_draft",
        request(&o, "editing", json!([{"x":0,"y":1}]), 0),
    );
    assert_eq!(p["population_total"], 83);
    assert_eq!(p["sample_total"], 83);
    assert_eq!(p["preview_events"], 0);
    assert!(indices(&p, 0).is_empty());
    assert_eq!(snapshot(&s), before);
}

#[test]
fn empty_population_preview_reports_zero_without_invented_rows() {
    let mut s = fixture(20, false);
    add_gate(&mut s, 0, 1e8, 1e9);
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let mut req = request(&o, "editing", json!([{"x":0,"y":1}]), 5);
    req["gate_id"] = json!("accepted-range");
    let p = call(&mut s, "preview_bivariate_draft", req);
    assert_eq!(p["sample_total"], 20);
    assert_eq!(p["population_total"], 0);
    assert_eq!(p["preview_events"], 0);
    assert!(indices(&p, 0).is_empty());
    assert!(p["panels"][0]["data"]["points"]
        .as_array()
        .unwrap()
        .is_empty());
}

#[test]
fn paired_spectral_families_reject_cross_family_cells_and_preserve_other_family() {
    let mut s = Session::default();
    let mut d = data("paired", 25);
    d.channels = ["D0-H", "D0-A", "D1-H", "D1-A", "Time"].map(ch).to_vec();
    s.add_dataset(d).unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3],"matrix":[[1.,0.,0.2,0.],[0.,1.,0.,0.1],[0.3,0.,1.,0.],[0.,0.4,0.,1.]],"method":"ls","source_channels":[ch("A-H"),ch("A-A"),ch("B-H"),ch("B-A")],"spectral_bases":[{"basis":"height","detector_indices":[0,2],"source_indices":[0,2]},{"basis":"area","detector_indices":[1,3],"source_indices":[1,3]}],"residual_matrix":[[1.,0.,-0.12,0.],[0.,1.,0.,0.17],[0.23,0.,1.,0.],[0.,-0.19,0.,1.]]}),
    );
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let before = snapshot(&s);
    let a = slot(&o, "A-H");
    let b = slot(&o, "B-H");
    let area = slot(&o, "A-A");
    assert_eq!(o["editable"][b][a], true);
    assert_eq!(o["editable"][area][a], false);
    let mut bad = o["matrix"].clone();
    bad[area][a] = json!(0.3);
    assert!(s
        .dispatch("apply_bivariate_draft", apply_request(&o, bad))
        .is_err());
    assert_eq!(snapshot(&s), before);
    let area_before = [
        s.samples[0].data().columns[6].clone(),
        s.samples[0].data().columns[8].clone(),
    ];
    let mut matrix = o["matrix"].clone();
    matrix[b][a] = json!(-0.31);
    call(&mut s, "apply_bivariate_draft", apply_request(&o, matrix));
    assert_eq!(s.samples[0].data().columns[6], area_before[0]);
    assert_eq!(s.samples[0].data().columns[8], area_before[1]);
    for e in 0..25 {
        let raw = &s.samples[0].original.columns;
        let u = pair_inverse(raw[0][e] as f64, raw[2][e] as f64, 0.2, 0.3).map(|v| v as f32 as f64);
        let expected = pair_inverse(u[0], u[1], -0.12, -0.31);
        close(&json!(s.samples[0].data().columns[5][e]), expected[0]);
        close(&json!(s.samples[0].data().columns[7][e]), expected[1]);
    }
}

#[test]
fn individual_control_allows_owned_source_column_only() {
    let mut s = fixture(30, true);
    let donor = s.active_id.clone().unwrap();
    let model = serde_json::to_value(s.samples[0].compensation_state.as_ref().unwrap()).unwrap();
    s.add_dataset(data("second donor", 30)).unwrap();
    let other = s.active_id.clone().unwrap();
    call(&mut s, "compensate", model);
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Owned columns","detectors":["FL1-A","FL2-A"],"sources":[{"source_name":"Dye-X-A","donor_id":donor,"role":"dye"},{"source_name":"Dye-Y-A","donor_id":other,"role":"dye"}],"members":[{"sample_id":donor,"own_sources":["Dye-X-A"]},{"sample_id":other,"own_sources":["Dye-Y-A"]}],"solver":{"method":"ls"}}),
    );
    let o = open(&mut s, &donor);
    let a = slot(&o, "Dye-X-A");
    let b = slot(&o, "Dye-Y-A");
    assert_eq!(o["editable"][b][a], true);
    assert_eq!(o["editable"][a][b], false);
    assert_eq!(o["clearable"][b][a], true);
    assert_eq!(o["clearable"][a][b], false);
    let before = snapshot(&s);
    let mut bad = o["matrix"].clone();
    bad[a][b] = json!(0.7);
    assert!(s
        .dispatch("apply_bivariate_draft", apply_request(&o, bad.clone()))
        .is_err());
    let mut req = request(&o, "editing", json!([{"x":5,"y":6}]), 8);
    req["matrix"] = bad;
    assert!(s.dispatch("preview_bivariate_draft", req).is_err());
    assert_eq!(snapshot(&s), before);
    let mut matrix = o["matrix"].clone();
    matrix[b][a] = json!(-0.2);
    call(
        &mut s,
        "apply_bivariate_draft",
        apply_request(&o, matrix.clone()),
    );
    assert_eq!(
        json!(
            s.samples[0]
                .compensation_state
                .as_ref()
                .unwrap()
                .residual_matrix
        ),
        matrix
    );
}

#[test]
fn diagonal_shares_the_gated_preview_tail_and_keeps_count_axis_automatic() {
    let mut s = fixture(101, false);
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let before = snapshot(&s);
    let mut req = request(&o, "blank", json!([{"x":0,"y":0},{"x":0,"y":1}]), 13);
    req["diagonal_histograms"] = json!(true);
    req["plot_type"] = json!("density");
    let v = call(&mut s, "preview_bivariate_draft", req.clone());
    let hist = &v["panels"][0]["data"];
    assert_eq!(hist["histogram"]["included"], 13);
    assert_eq!(
        hist["histogram"]["bins"]
            .as_array()
            .unwrap()
            .iter()
            .map(|b| b["count"].as_u64().unwrap())
            .sum::<u64>(),
        13
    );
    assert_eq!(hist["indices"], json!([]));
    assert_eq!(hist["population_total"], 101);
    assert_eq!(indices(&v, 1), (88..101).collect::<Vec<_>>());
    req["panels"] = json!([{"x":0,"y":0}]);
    req["resolve_axes"] = json!(true);
    req["initialize_axes"] = json!([0]);
    let v = call(&mut s, "preview_bivariate_draft", req.clone());
    assert_eq!(
        v["panels"][0]["data"]["histogram"]["bins"]
            .as_array()
            .unwrap()
            .len(),
        128
    );
    req["diagonal_histograms"] = json!(false);
    assert!(s.dispatch("preview_bivariate_draft", req).is_err());
    assert_eq!(snapshot(&s), before);
}

#[test]
fn all_window_cells_match_forward_transforms_and_exact_tail_after_gate_filtering() {
    let mut s = fixture(160_060, false);
    // FL3-A is not compensated. Each period has six accepted events.
    add_gate(&mut s, 2, 0., 5.);
    let sample = s.samples[0].id.clone();
    let opened = open(&mut s, &sample);
    let rows: Vec<_> = (0..160_060usize).filter(|i| i % 11 <= 5).collect();
    let tail = &rows[rows.len() - 76_543..];
    for mode in ["blank", "pre_editing", "editing"] {
        let mut req = request(
            &opened,
            mode,
            json!([{"x":0,"y":1},{"x":1,"y":0},{"x":0,"y":0}]),
            76_543,
        );
        req["matrix"][slot(&opened, "FL2-A")][slot(&opened, "FL1-A")] = json!(0.3);
        req["diagonal_histograms"] = json!(true);
        req["gate_id"] = json!("accepted-range");
        req["plot_type"] = json!("density");
        let t = Transform::Asinh { cofactor: 111. };
        req["axis_views"] = json!({"FL1-A":{"transform":t,"range":[40000.,155000.]},
            "FL2-A":{"transform":{"type":"linear"},"range":[-38000.,35.]}});
        let p = call(&mut s, "preview_bivariate_draft", req);
        assert_eq!(p["preview_events"], tail.len());
        assert_eq!(p["population_total"], rows.len());
        let a = &p["panels"][0]["data"];
        let b = &p["panels"][1]["data"];
        let h = &p["panels"][2]["data"]["histogram"];
        assert_eq!(
            h["included"].as_u64().unwrap() + h["excluded"].as_u64().unwrap(),
            tail.len() as u64
        );
        let [l, r, d, u]: [f64; 4] = serde_json::from_value(a["bounds"].clone()).unwrap();
        let mut reference = vec![0usize; 128 * 128];
        let mut outside = 0;
        for &i in tail {
            let raw = &s.samples[0].original.columns;
            let (x, y) = (raw[0][i] as f64, raw[1][i] as f64);
            let [x, y] = match mode {
                "blank" => [x, y],
                "pre_editing" => pair_inverse(x, y, 0.1, 0.2),
                _ => pair_inverse(x, y, 0.1, 0.3),
            }
            .map(|v| v as f32 as f64);
            let x = (x / 111.).asinh();
            if x < l || x > r || y < d || y > u {
                outside += 1;
                continue;
            }
            let ix = (((x - l) * 128. / (r - l)) as usize).min(127);
            let iy = (((y - d) * 128. / (u - d)) as usize).min(127);
            reference[iy * 128 + ix] += 1;
        }
        assert!(outside > 0 && outside < tail.len());
        assert_eq!(a["event_grid"]["outside"], outside);
        assert_eq!(a["event_grid"]["included"], tail.len() - outside);
        assert_eq!(a["event_grid"]["counts"], json!(reference));
        for (i, n) in reference.iter().enumerate() {
            assert_eq!(b["event_grid"]["counts"][(i % 128) * 128 + i / 128], *n);
        }
        assert!(indices(&p, 0).iter().all(|i| tail.binary_search(i).is_ok()));
        assert_eq!(indices(&p, 0), indices(&p, 1));
        assert!(p["panels"][2]["data"].get("event_grid").is_none());
    }
}

#[test]
fn spectral_tail_above_fifty_thousand_has_consistent_chunk_boundaries() {
    let mut s = fixture(105_011, true);
    let sample = s.samples[0].id.clone();
    let o = open(&mut s, &sample);
    let mut req = request(
        &o,
        "pre_editing",
        json!([{"x":5,"y":6},{"x":5,"y":5}]),
        100_000_000,
    );
    req["diagonal_histograms"] = json!(true);
    let response = call(&mut s, "preview_bivariate_draft", req);
    assert_eq!(response["preview_events"], 105_011);
    let scatter = &response["panels"][0]["data"];
    assert_eq!(scatter["event_grid"]["included"], 105_011);
    assert_eq!(
        response["panels"][1]["data"]["histogram"]["included"],
        105_011
    );
    let rows = indices(&response, 0);
    assert!(rows[0] < 8 && *rows.last().unwrap() > 105_003);
    for (k, i) in rows.iter().enumerate() {
        for axis in 0..2 {
            close(
                &scatter["points"][k][axis],
                s.samples[0].data().columns[axis + 5][*i] as f64,
            );
        }
    }
}
