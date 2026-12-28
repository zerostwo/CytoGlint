//! Independent public-RPC checks for explicit bivariate Auto Below Zero.
//! Known small-negative fixtures avoid calling the product fitter as an oracle.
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
        range: 1e6,
    }
}
fn fixture(columns: Vec<Vec<f32>>) -> Session {
    let names = ["FL1-H", "FL2-H", "FSC-A", "Time", "FL1-A"];
    let mut s = Session::default();
    s.add_dataset(Dataset {
        name: "below-zero".into(),
        channels: names[..columns.len()].iter().map(|n| ch(n)).collect(),
        columns,
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    })
    .unwrap();
    s
}
fn call(s: &mut Session, c: &str, p: Value) -> Value {
    s.dispatch(c, p).unwrap_or_else(|e| panic!("{c}: {e}"))
}
fn open(s: &mut Session) -> Value {
    call(
        s,
        "open_bivariate_draft",
        json!({"sample_id":s.samples[0].id,"lazy_axes":true}),
    )
}
fn axis(range: Option<[f64; 2]>) -> Value {
    json!({"transform":{"type":"logicle","t":262144.,"w":0.5,"m":4.5,"a":0.},"range":range})
}
fn req(o: &Value, targets: Value, views: Value) -> Value {
    json!({"sample_id":o["sample_id"],"base":o["base"],"matrix":o["matrix"],"mode":"blank","gate_id":null,"panels":[],"max_events":50000,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"axis_views":views,"below_zero_axes":targets})
}
fn snapshot(s: &Session) -> Value {
    json!({"session":s,"past":format!("{:?}",s.compensation_history),"future":format!("{:?}",s.compensation_future),"edit_past":format!("{:?}",s.edit_history),"edit_future":format!("{:?}",s.edit_future),"window_past":s.edit_window_history,"window_future":s.edit_window_future,"sequence":s.edit_sequence,"raw":s.samples.iter().map(|x|x.original.columns.iter().map(|c|c.iter().map(|v|v.to_bits()).collect::<Vec<_>>()).collect::<Vec<_>>()).collect::<Vec<_>>()})
}
fn close(v: &Value, e: f64) {
    let a = v.as_f64().unwrap();
    assert!((a - e).abs() < 1e-8 * e.abs().max(1.), "{a} != {e}");
}
fn verify_axis(r: &Value, name: &str, min: f64, max: f64, below: f64, gate: Value) {
    let a = &r["axis_views"][name];
    close(&a["range"][0], min);
    close(&a["range"][1], max);
    let setting = &a["logicle_setting"];
    assert_eq!(setting["transform"], a["transform"]);
    assert!(!setting["expired"].as_bool().unwrap_or(false));
    assert_eq!(
        setting["source"]["automatic_population"],
        json!({"gate_name":gate})
    );
    close(&setting["source"]["range"], 1e6);
    close(&setting["source"]["below_zero"], below);
    if below == 0. {
        close(&a["transform"]["w"], 0.);
        close(&a["transform"]["m"], 6.);
        close(&a["transform"]["t"], 1e6 - 1e-6);
    } else if below <= 40. {
        // Small-tail source width has no iterative readjustment: W=log10(e*B)/2.
        close(
            &a["transform"]["w"],
            (std::f64::consts::E * below).log10() / 2.,
        );
    }
}
fn gate(s: &mut Session, axis: usize, min: f64, max: f64) {
    s.samples[0].gates.push(Gate {
        id: "pop".into(),
        name: "Accepted population".into(),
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
fn selected_height_updates_fitted_transform_minimum_and_provenance_without_writing() {
    let mut s = fixture(vec![
        vec![-10., 50.],
        vec![1., 2.],
        vec![1., 2.],
        vec![1., 2.],
        vec![-20., 30.],
    ]);
    let o = open(&mut s);
    let before = snapshot(&s);
    let views = json!({"FL1-H":axis(Some([-100.,1000.])),"FL1-A":axis(Some([-200.,2000.])),"Dormant":axis(None)});
    let r = call(
        &mut s,
        "autobelowzero_bivariate_axes",
        req(&o, json!([{"index":0,"maximum":1000.}]), views.clone()),
    );
    verify_axis(&r, "FL1-H", -20., 1000., 20., Value::Null);
    assert_eq!(r["axis_views"]["FL1-A"], views["FL1-A"]);
    assert_eq!(r["axis_views"]["Dormant"], views["Dormant"]);
    assert_eq!(r["updated_parameters"], json!(["FL1-H"]));
    assert_eq!(r["unavailable_parameters"], json!([]));
    assert_eq!(snapshot(&s), before);
    assert_eq!(open(&mut s)["view"], o["view"]);
}

#[test]
fn conventional_and_spectral_modes_fit_independently_calculated_signed_outputs() {
    for spectral in [false, true] {
        let mut s = fixture(vec![vec![100., 200.], vec![10., 30.]]);
        let mut model =
            json!({"channels":[0,1],"matrix":[[1.,0.],[0.1,1.]],"method":"compensation"});
        if spectral {
            model["method"] = json!("ls");
            model["source_channels"] = json!([ch("Dye-X-H"), ch("Dye-Y-H")]);
            model["residual_matrix"] = json!([[1., 0.], [0.05, 1.]]);
        }
        call(&mut s, "compensate", model);
        let o = open(&mut s);
        let before = snapshot(&s);
        let (name, index) = if spectral {
            ("Dye-Y-H", 3)
        } else {
            ("FL2-H", 1)
        };
        let mut request = req(
            &o,
            json!([{"index":index,"maximum":999.}]),
            json!({name:axis(Some([-99.,999.]))}),
        );
        request["matrix"] = if spectral {
            json!([[1., 0.], [0.1, 1.]])
        } else {
            json!([[1., 0.], [0.2, 1.]])
        };
        for mode in ["editing", "pre_editing", "blank"] {
            request["mode"] = json!(mode);
            let r = call(&mut s, "autobelowzero_bivariate_axes", request.clone());
            // Conventional baseline y-.1*x=[0,10]; editing y-.2*x=[-10,-10].
            // Spectral reference gives [0,10]; baseline residual subtracts .05*x
            // =>[-5,0]; editing subtracts .1*x=>[-10,-10]; blank keeps [0,10].
            let below = match (spectral, mode) {
                (_, "editing") => 20.,
                (true, "pre_editing") => 10.,
                _ => 0.,
            };
            verify_axis(&r, name, -below, 999., below, Value::Null);
            assert_eq!(snapshot(&s), before);
        }
    }
}

#[test]
fn accepted_population_and_last_events_drive_fit_and_capture_gate_name() {
    let mut s = fixture(vec![vec![100.; 5], vec![999., 5., 15., 10., 20.]]);
    gate(&mut s, 1, 0., 20.);
    let o = open(&mut s);
    let before = snapshot(&s);
    let mut request = req(
        &o,
        json!([{"index":1,"maximum":1000.}]),
        json!({"FL2-H":axis(Some([-100.,1000.]))}),
    );
    request["mode"] = json!("editing");
    request["matrix"] = json!([[1., 0.], [0.2, 1.]]);
    request["gate_id"] = json!("pop");
    request["max_events"] = json!(2);
    let r = call(&mut s, "autobelowzero_bivariate_axes", request.clone());
    // Accepted rows 1..4; selected tail3,4 gives [-10,0]. Re-gating these
    // edited values would change the population; original acceptance is fixed.
    assert_eq!(r["population_total"], 4);
    assert_eq!(r["preview_events"], 2);
    verify_axis(&r, "FL2-H", -20., 1000., 20., json!("Accepted population"));
    request["max_events"] = json!(4);
    let r = call(&mut s, "autobelowzero_bivariate_axes", request);
    verify_axis(&r, "FL2-H", -30., 1000., 30., json!("Accepted population"));
    assert_eq!(snapshot(&s), before);
}

#[test]
fn scatter_fits_negative_tail_but_other_parameters_reset_even_for_negative_data() {
    let mut s = fixture(vec![
        vec![1., 2.],
        vec![1., 2.],
        vec![-10., 20.],
        vec![-10., 20.],
    ]);
    let o = open(&mut s);
    let before = snapshot(&s);
    let r = call(
        &mut s,
        "autobelowzero_bivariate_axes",
        req(
            &o,
            json!([{"index":2,"maximum":500.},{"index":3,"maximum":600.}]),
            json!({"FSC-A":axis(Some([-50.,500.])),"Time":axis(Some([-60.,600.]))}),
        ),
    );
    verify_axis(&r, "FSC-A", -20., 500., 20., Value::Null);
    verify_axis(&r, "Time", 0., 600., 0., Value::Null);
    assert_eq!(snapshot(&s), before);
}

#[test]
fn absent_tiny_trimmed_and_empty_negative_tails_reset_zero_without_changing_maximum() {
    for values in [vec![1., 2.], vec![-0.1, 2.], {
        let mut v = vec![10.; 5000];
        v[0] = -10.;
        v
    }] {
        let mut s = fixture(vec![values]);
        let o = open(&mut s);
        let before = snapshot(&s);
        let r = call(
            &mut s,
            "autobelowzero_bivariate_axes",
            req(
                &o,
                json!([{"index":0,"maximum":1234.}]),
                json!({"FL1-H":axis(Some([-50.,1234.]))}),
            ),
        );
        verify_axis(&r, "FL1-H", 0., 1234., 0., Value::Null);
        assert_eq!(snapshot(&s), before);
    }
    let mut s = fixture(vec![vec![-10., 20.]]);
    gate(&mut s, 0, 1e8, 1e9);
    let o = open(&mut s);
    let before = snapshot(&s);
    for empty_gate in [true, false] {
        let mut request = req(
            &o,
            json!([{"index":0,"maximum":1000.}]),
            json!({"FL1-H":axis(Some([-50.,1000.]))}),
        );
        if empty_gate {
            request["gate_id"] = json!("pop");
        } else {
            request["max_events"] = json!(0);
        }
        let r = call(&mut s, "autobelowzero_bivariate_axes", request);
        verify_axis(
            &r,
            "FL1-H",
            0.,
            1000.,
            0.,
            if empty_gate {
                json!("Accepted population")
            } else {
                Value::Null
            },
        );
        assert_eq!(r["preview_events"], 0);
        assert_eq!(r["population_total"], if empty_gate { 0 } else { 2 });
        assert_eq!(snapshot(&s), before);
    }
}

#[test]
fn rendered_bounds_are_explicit_subunit_span_expands_and_rejected_minimum_keeps_old_bounds() {
    let mut s = fixture(vec![vec![1., 2.], vec![-10., 20.]]);
    let o = open(&mut s);
    let before = snapshot(&s);
    let views = json!({"FL1-H":axis(None),"FL2-H":axis(Some([-50.,-30.]))});
    let r = call(
        &mut s,
        "autobelowzero_bivariate_axes",
        req(
            &o,
            json!([{"index":0,"minimum":-50.,"maximum":0.5},{"index":1,"maximum":-30.}]),
            views.clone(),
        ),
    );
    verify_axis(&r, "FL1-H", 0., 1., 0., Value::Null);
    // Source transform setter succeeds before its new lower-bound setter rejects
    // -20 >= -30; preserve the previous range while accepting the new fit.
    verify_axis(&r, "FL2-H", -50., -30., 20., Value::Null);
    assert_ne!(
        r["axis_views"]["FL2-H"]["transform"],
        views["FL2-H"]["transform"]
    );
    assert_eq!(r["updated_parameters"], json!(["FL1-H", "FL2-H"]));
    assert_eq!(r["unavailable_parameters"], json!([]));
    assert_eq!(snapshot(&s), before);
}

#[test]
fn nonfinite_scatter_is_unavailable_and_invalid_detector_rejects_without_mutation() {
    let mut s = fixture(vec![vec![-10., 20.], vec![1., 2.], vec![-10., 20.]]);
    s.samples[0].original.columns[2][0] = f32::NAN;
    let o = open(&mut s);
    let before = snapshot(&s);
    let views = json!({"FL1-H":axis(Some([-50.,500.])),"FSC-A":axis(Some([-50.,500.]))});
    let r = call(
        &mut s,
        "autobelowzero_bivariate_axes",
        req(
            &o,
            json!([{"index":0,"maximum":500.},{"index":2,"maximum":500.}]),
            views.clone(),
        ),
    );
    verify_axis(&r, "FL1-H", -20., 500., 20., Value::Null);
    assert_eq!(r["axis_views"]["FSC-A"], views["FSC-A"]);
    assert_eq!(r["unavailable_parameters"], json!(["FSC-A"]));
    assert_eq!(snapshot(&s), before);
    s.samples[0].original.columns[0][0] = f32::NAN;
    let o = open(&mut s);
    let before = snapshot(&s);
    assert!(s
        .dispatch(
            "autobelowzero_bivariate_axes",
            req(&o, json!([{"index":0,"maximum":500.}]), views)
        )
        .is_err());
    assert_eq!(snapshot(&s), before);
}

#[test]
fn save_create_and_reopen_preserve_provenance_and_require_schema38_in_both_locations() {
    let mut s = fixture(vec![vec![-10., 20.], vec![1., 2.]]);
    gate(&mut s, 0, -100., 100.);
    let o = open(&mut s);
    let mut request = req(
        &o,
        json!([{"index":0,"maximum":1000.}]),
        json!({"FL1-H":axis(Some([-100.,1000.])),"FL2-H":axis(Some([-100.,1000.]))}),
    );
    request["gate_id"] = json!("pop");
    let r = call(&mut s, "autobelowzero_bivariate_axes", request);
    let view = json!({"gate_name":"Accepted population","axes":r["axis_views"]});
    let before = snapshot(&s);
    assert_eq!(open(&mut s)["view"]["axes"], json!({}));
    assert_eq!(snapshot(&s), before);
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":o["sample_id"],"base":o["base"],"matrix":o["matrix"],"view":view}),
    );
    assert_eq!(open(&mut s)["view"], view);
    assert!(s.compensation_history.is_empty());
    let p: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(p["version"], 38);
    let mut restored = Session::default();
    restored.import_project(&p.to_string()).unwrap();
    assert_eq!(open(&mut restored)["view"], view);
    for version in [1, 36, 37] {
        let mut bad = p.clone();
        bad["version"] = json!(version);
        let before = snapshot(&restored);
        assert!(restored.import_project(&bad.to_string()).is_err());
        assert_eq!(snapshot(&restored), before);
    }
    call(
        &mut s,
        "create_bivariate_plots",
        json!({"sample_id":o["sample_id"],"base":o["base"],"matrix":o["matrix"],"view":view,"gate_id":"pop","panels":[{"x":0,"y":1}],"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"kind":"density"}),
    );
    let created = serde_json::to_value(s.samples[0].plots.last().unwrap()).unwrap();
    assert_eq!(
        created["logicle_settings"]["0"],
        r["axis_views"]["FL1-H"]["logicle_setting"]
    );
    // Plot-only provenance must also force38, even if the dialog record is removed.
    s.samples[0].bivariate_view = None;
    let p: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(p["version"], 38);
    restored.import_project(&p.to_string()).unwrap();
    assert_eq!(
        serde_json::to_value(restored.samples[0].plots.last().unwrap()).unwrap(),
        created
    );
    let mut bad = p;
    bad["version"] = json!(37);
    let before = snapshot(&restored);
    assert!(restored.import_project(&bad.to_string()).is_err());
    assert_eq!(snapshot(&restored), before);
    let mut d = s.samples[0].original.clone();
    d.name = "other".into();
    s.add_dataset(d).unwrap();
    let active = s.active_id.clone();
    let other = call(
        &mut s,
        "open_bivariate_draft",
        json!({"sample_id":active,"lazy_axes":true}),
    );
    assert_eq!(other["view"]["axes"], json!({}));
    assert_eq!(s.active_id, active);
    assert_eq!(snapshot(&s)["raw"][0], before["raw"][0]);
}

#[test]
fn invalid_target_maximum_transform_and_stale_requests_reject_atomically_with_redo_intact() {
    let mut s = fixture(vec![vec![100., 200.], vec![10., 30.]]);
    call(
        &mut s,
        "quick_compensate",
        json!({"source":0,"target":1,"percent":20.}),
    );
    call(&mut s, "undo_compensation", json!({}));
    assert!(!s.compensation_future.is_empty());
    let o = open(&mut s);
    let request = req(
        &o,
        json!([{"index":0,"maximum":1000.}]),
        json!({"FL1-H":axis(Some([-100.,1000.]))}),
    );
    let before = snapshot(&s);
    call(&mut s, "autobelowzero_bivariate_axes", request.clone());
    assert_eq!(snapshot(&s), before);
    for (key, value) in [
        ("below_zero_axes", json!([])),
        (
            "below_zero_axes",
            json!([{"index":0,"maximum":1000.},{"index":0,"maximum":1000.}]),
        ),
        ("below_zero_axes", json!([{"index":999,"maximum":1000.}])),
        ("below_zero_axes", json!([{"index":1,"maximum":1000.}])),
        ("below_zero_axes", json!([{"index":0,"maximum":999.}])),
        ("below_zero_axes", json!([{"index":0,"maximum":null}])),
        ("below_zero_axes", json!([{"index":0}])),
        (
            "axis_views",
            json!({"FL1-H":{"transform":{"type":"linear"},"range":[0.,1000.]}}),
        ),
        (
            "axis_views",
            json!({"FL1-H":axis(Some([-100.,1000.])),"Dormant":{"transform":{"type":"asinh","cofactor":0.},"range":null}}),
        ),
        ("base", json!("stale")),
        ("gate_id", json!("missing")),
        ("max_events", json!(100_000_001)),
        ("auto_scale_axes", json!([0])),
    ] {
        let mut bad = request.clone();
        bad[key] = value;
        assert!(
            s.dispatch("autobelowzero_bivariate_axes", bad).is_err(),
            "accepted invalid {key}"
        );
        assert_eq!(snapshot(&s), before);
    }
    let mut preview = request;
    preview["panels"] = json!([{"x":0,"y":1}]);
    assert!(s.dispatch("preview_bivariate_draft", preview).is_err());
    assert_eq!(snapshot(&s), before);
}

#[test]
fn fitted_width_and_view_minimum_are_separate_for_large_negative_tail() {
    let mut s = fixture(vec![vec![-10000.; 1000]]);
    let o = open(&mut s);
    let before = snapshot(&s);
    let r = call(
        &mut s,
        "autobelowzero_bivariate_axes",
        req(
            &o,
            json!([{"index":0,"maximum":12345.}]),
            json!({"FL1-H":axis(Some([-100.,12345.]))}),
        ),
    );
    let a = &r["axis_views"]["FL1-H"];
    close(&a["range"][0], -20000.);
    close(&a["range"][1], 12345.);
    let fitted = a["logicle_setting"]["source"]["below_zero"]
        .as_f64()
        .unwrap();
    assert!(fitted > 0.);
    assert!((fitted - 20000.).abs() > 1.);
    assert_eq!(a["transform"], a["logicle_setting"]["transform"]);
    assert!(a["transform"]["w"].as_f64().unwrap() <= 3.01);
    assert_eq!(snapshot(&s), before);
}

#[test]
fn exact_repeated_fit_keeps_previous_provenance_when_only_population_name_changes() {
    let mut s = fixture(vec![vec![-10., 20.]]);
    gate(&mut s, 0, -100., 100.);
    let o = open(&mut s);
    let before = snapshot(&s);
    let mut request = req(
        &o,
        json!([{"index":0,"maximum":1000.}]),
        json!({"FL1-H":axis(Some([-100.,1000.]))}),
    );
    let first = call(&mut s, "autobelowzero_bivariate_axes", request.clone());
    request["axis_views"] = first["axis_views"].clone();
    request["gate_id"] = json!("pop");
    let repeated = call(&mut s, "autobelowzero_bivariate_axes", request.clone());
    assert_eq!(repeated["axis_views"], first["axis_views"]);
    // A bounds-only adjustment also retains the prior parameter setting and its
    // population provenance: the new gate did not change the fitted shape.
    request["axis_views"]["FL1-H"]["range"] = json!([-999., 1000.]);
    let bounds_only = call(&mut s, "autobelowzero_bivariate_axes", request);
    assert_eq!(bounds_only["axis_views"], first["axis_views"]);
    assert_eq!(
        repeated["axis_views"]["FL1-H"]["logicle_setting"]["source"]["automatic_population"],
        json!({"gate_name":null})
    );
    assert_eq!(snapshot(&s), before);
}

#[test]
fn automatic_view_without_concrete_bounds_requires_valid_rendered_minimum() {
    let mut s = fixture(vec![vec![-10., 20.]]);
    let o = open(&mut s);
    let before = snapshot(&s);
    let request = req(
        &o,
        json!([{"index":0,"maximum":1000.}]),
        json!({"FL1-H":axis(None)}),
    );
    assert!(s
        .dispatch("autobelowzero_bivariate_axes", request.clone())
        .is_err());
    for min in [json!(null), json!(1000.), json!(1001.)] {
        let mut bad = request.clone();
        bad["below_zero_axes"][0]["minimum"] = min;
        assert!(s.dispatch("autobelowzero_bivariate_axes", bad).is_err());
        assert_eq!(snapshot(&s), before);
    }
    let mut valid = request;
    valid["below_zero_axes"][0]["minimum"] = json!(-100.);
    let r = call(&mut s, "autobelowzero_bivariate_axes", valid);
    verify_axis(&r, "FL1-H", -20., 1000., 20., Value::Null);
    assert_eq!(snapshot(&s), before);
}

#[test]
fn missing_source_setting_is_restored_even_when_fitted_numerics_and_bounds_match() {
    let mut s = fixture(vec![vec![-10., 20.]]);
    gate(&mut s, 0, -100., 100.);
    let o = open(&mut s);
    let before = snapshot(&s);
    let mut request = req(
        &o,
        json!([{"index":0,"maximum":1000.}]),
        json!({"FL1-H":axis(Some([-100.,1000.]))}),
    );
    let fitted = call(&mut s, "autobelowzero_bivariate_axes", request.clone());
    request["axis_views"] = fitted["axis_views"].clone();
    request["axis_views"]["FL1-H"]
        .as_object_mut()
        .unwrap()
        .remove("logicle_setting");
    request["gate_id"] = json!("pop");
    let restored = call(&mut s, "autobelowzero_bivariate_axes", request);
    // Numerically identical manual parameters do not constitute a saved source
    // setting: the current population must be recorded when that cache is absent.
    assert_eq!(
        restored["axis_views"]["FL1-H"]["transform"],
        fitted["axis_views"]["FL1-H"]["transform"]
    );
    assert_eq!(
        restored["axis_views"]["FL1-H"]["range"],
        fitted["axis_views"]["FL1-H"]["range"]
    );
    verify_axis(
        &restored,
        "FL1-H",
        -20.,
        1000.,
        20.,
        json!("Accepted population"),
    );
    assert_eq!(snapshot(&s), before);
}

#[test]
fn automatic_population_requires_explicit_nullable_gate_name_and_rejects_malformed_provenance() {
    let mut s = fixture(vec![vec![-10., 20.]]);
    let o = open(&mut s);
    let fitted = call(
        &mut s,
        "autobelowzero_bivariate_axes",
        req(
            &o,
            json!([{"index":0,"maximum":1000.}]),
            json!({"FL1-H":axis(Some([-100.,1000.]))}),
        ),
    );
    let valid = json!({"gate_name":null,"axes":fitted["axis_views"]});
    assert_eq!(
        valid["axes"]["FL1-H"]["logicle_setting"]["source"]["automatic_population"],
        json!({"gate_name":null})
    );
    // Explicit null has known All-population provenance and is accepted.
    call(
        &mut s,
        "save_bivariate_view",
        json!({"sample_id":o["sample_id"],"base":o["base"],"view":valid}),
    );
    let project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(project["version"], 38);
    let mut restored = Session::default();
    restored.import_project(&project.to_string()).unwrap();
    assert_eq!(open(&mut restored)["view"], valid);
    for malformed in [
        json!({}),
        json!({"gate_name":""}),
        json!({"gate_name":"x".repeat(4097)}),
    ] {
        let mut bad_view = valid.clone();
        bad_view["axes"]["FL1-H"]["logicle_setting"]["source"]["automatic_population"] = malformed;
        let before = snapshot(&s);
        assert!(s
            .dispatch(
                "save_bivariate_view",
                json!({"sample_id":o["sample_id"],"base":o["base"],"view":bad_view})
            )
            .is_err());
        assert_eq!(snapshot(&s), before);
        let mut bad_project = project.clone();
        bad_project["session"]["samples"][0]["bivariate_view"] = bad_view;
        let before = snapshot(&restored);
        assert!(restored.import_project(&bad_project.to_string()).is_err());
        assert_eq!(snapshot(&restored), before);
    }
    // Absence of the whole provenance object is the historical unknown state,
    // rather than an invented All population; it remains backwards compatible.
    let mut unknown = valid;
    unknown["axes"]["FL1-H"]["logicle_setting"]["source"]
        .as_object_mut()
        .unwrap()
        .remove("automatic_population");
    call(
        &mut s,
        "save_bivariate_view",
        json!({"sample_id":o["sample_id"],"base":o["base"],"view":unknown}),
    );
    assert_eq!(open(&mut s)["view"], unknown);
    let legacy: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(legacy["version"], 37);
}
