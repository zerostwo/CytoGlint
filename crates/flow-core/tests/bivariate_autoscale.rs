//! Explicit range proposals operate on the bounded accepted population without
//! accepting compensation or persisting display state. Numerical mode oracles
//! below use a two-by-two inverse, not the production compensation/autoscale code.
use flow_core::{
    gates::Shape,
    model::{Channel, Dataset},
    numerics::Transform,
    session::{Gate, GateDefinition, GeometricGate, Session},
};
use serde_json::{json, Value};

fn ch(name: &str, range: f64) -> Channel {
    Channel {
        name: name.into(),
        label: name.into(),
        range,
    }
}
fn fixture(columns: Vec<Vec<f32>>) -> Session {
    let mut s = Session::default();
    let names = ["FL1-H", "FL1-A", "FSC-A", "Time"];
    s.add_dataset(Dataset {
        name: "autoscale fixture".into(),
        channels: names[..columns.len()].iter().map(|n| ch(n, 1e6)).collect(),
        columns,
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    })
    .unwrap();
    s
}
fn call(s: &mut Session, command: &str, request: Value) -> Value {
    s.dispatch(command, request)
        .unwrap_or_else(|e| panic!("{command}: {e}"))
}
fn open(s: &mut Session) -> Value {
    call(
        s,
        "open_bivariate_draft",
        json!({"sample_id":s.samples[0].id}),
    )
}
fn axis(transform: Value) -> Value {
    json!({"transform":transform,"range":[1.,999.]})
}
fn linear() -> Value {
    axis(json!({"type":"linear"}))
}
fn request(o: &Value, selected: Value, views: Value) -> Value {
    json!({"sample_id":o["sample_id"],"base":o["base"],"matrix":o["matrix"],
        "mode":"blank","gate_id":null,"panels":[],"max_events":50000,
        "x_transform":{"type":"linear"},"y_transform":{"type":"linear"},
        "auto_scale_axes":selected,"axis_views":views})
}
fn snapshot(s: &Session) -> Value {
    json!({"session":s,"past":format!("{:?}",s.compensation_history),
        "future":format!("{:?}",s.compensation_future),
        "edit_past":format!("{:?}",s.edit_history),"edit_future":format!("{:?}",s.edit_future),
        "window_past":s.edit_window_history,"window_future":s.edit_window_future,"sequence":s.edit_sequence,
        "raw_bits":s.samples.iter().map(|x| x.original.columns.iter().map(|c| c.iter().map(|v| v.to_bits()).collect::<Vec<_>>()).collect::<Vec<_>>()).collect::<Vec<_>>()})
}
fn range(r: &Value, name: &str, expected: [f64; 2]) {
    let actual = &r["axis_views"][name]["range"];
    for i in 0..2 {
        let a = actual[i].as_f64().unwrap();
        assert!(
            (a - expected[i]).abs() < 1e-8,
            "{name}: {actual} != {expected:?}"
        );
    }
}
fn gate(s: &mut Session, axis: usize, min: f64, max: f64) {
    s.samples[0].gates.push(Gate {
        id: "population".into(),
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
fn one_shot_targets_only_named_height_or_area_and_never_writes_session() {
    let mut s = fixture(vec![vec![100., 200.], vec![300., 600.]]);
    let o = open(&mut s);
    let views = json!({"FL1-H":linear(),"FL1-A":linear(),"Dormant-A":axis(json!({"type":"asinh","cofactor":17.}))});
    let before = snapshot(&s);
    let r = call(
        &mut s,
        "autoscale_bivariate_axes",
        request(&o, json!([0]), views.clone()),
    );
    range(&r, "FL1-H", [67., 267.]);
    assert_eq!(
        r["axis_views"]["FL1-H"]["transform"],
        views["FL1-H"]["transform"]
    );
    assert_eq!(r["axis_views"]["FL1-A"], views["FL1-A"]);
    assert_eq!(r["axis_views"]["Dormant-A"], views["Dormant-A"]);
    assert_eq!(r["updated_parameters"], json!(["FL1-H"]));
    assert_eq!(r["unavailable_parameters"], json!([]));
    assert_eq!(r["population_total"], 2);
    assert_eq!(r["preview_events"], 2);
    assert_eq!(snapshot(&s), before);
    // Discard/Cancel needs no engine mutation: reopening still resolves the old view.
    assert_eq!(open(&mut s)["view"], o["view"]);
    let mut accepted = o["view"].clone();
    accepted["axes"] = r["axis_views"].clone();
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":o["sample_id"],"base":o["base"],"matrix":o["matrix"],"view":accepted}),
    );
    assert_eq!(
        open(&mut s)["view"]["axes"]["FL1-H"],
        r["axis_views"]["FL1-H"]
    );
    assert!(s.samples[0].compensation_state.is_none());
    assert!(s.compensation_history.is_empty());
    assert_eq!(
        s.samples[0].original.columns,
        vec![vec![100., 200.], vec![300., 600.]]
    );
}

fn inverse(x: f64, y: f64, upper: f64, lower: f64) -> [f64; 2] {
    [
        (x - upper * y) / (1. - upper * lower),
        (y - lower * x) / (1. - upper * lower),
    ]
}
fn positive_two_point_range(a: f64, b: f64) -> [f64; 2] {
    // Two positive observations occupy extreme histogram bins. With fractional
    // tail counts their adjacent positions clamp at the exact two endpoints.
    [
        (a.min(b) * 2. / 3.).round_ties_even(),
        (a.max(b) * 4. / 3.).round_ties_even(),
    ]
}
#[test]
fn ordinary_and_spectral_modes_use_independently_computed_candidate_and_baseline() {
    for spectral in [false, true] {
        let mut s = fixture(vec![vec![110., 220.], vec![60., 120.]]);
        // Same families are required for conventional editing.
        s.samples[0].original.channels[0].name = "FL1-A".into();
        s.samples[0].original.channels[1].name = "FL2-A".into();
        let mut model =
            json!({"channels":[0,1],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"});
        if spectral {
            model["method"] = json!("ls");
            model["source_channels"] = json!([ch("Dye-X-A", 1e6), ch("Dye-Y-A", 1e6)]);
            model["residual_matrix"] = json!([[1., -0.15], [0.25, 1.]]);
        }
        call(&mut s, "compensate", model);
        let o = open(&mut s);
        let names = if spectral {
            ["Dye-X-A", "Dye-Y-A"]
        } else {
            ["FL1-A", "FL2-A"]
        };
        let offset = if spectral { 2 } else { 0 };
        let views = json!({names[0]:linear(),names[1]:linear()});
        let before = snapshot(&s);
        for mode in ["editing", "pre_editing", "blank"] {
            let mut req = request(&o, json!([offset, offset + 1]), views.clone());
            req["mode"] = json!(mode);
            req["matrix"] = if spectral {
                json!([[1., -0.1], [-0.3, 1.]])
            } else {
                json!([[1., 0.1], [0.4, 1.]])
            };
            let r = call(&mut s, "autoscale_bivariate_axes", req);
            let mut values = [[0.; 2]; 2];
            for (e, (x, y)) in [(110., 60.), (220., 120.)].into_iter().enumerate() {
                let result = if spectral {
                    let u = inverse(x, y, 0.1, 0.2).map(|v| v as f32 as f64);
                    match mode {
                        "editing" => inverse(u[0], u[1], -0.1, -0.3),
                        "pre_editing" => inverse(u[0], u[1], -0.15, 0.25),
                        _ => u,
                    }
                } else {
                    match mode {
                        "editing" => inverse(x, y, 0.1, 0.4),
                        "pre_editing" => inverse(x, y, 0.1, 0.2),
                        _ => [x, y],
                    }
                };
                for a in 0..2 {
                    values[a][e] = result[a] as f32 as f64;
                }
            }
            for a in 0..2 {
                range(
                    &r,
                    names[a],
                    positive_two_point_range(values[a][0], values[a][1]),
                );
            }
            assert_eq!(snapshot(&s), before);
        }
    }
}

#[test]
fn population_is_accepted_before_draft_and_limit_selects_last_accepted_rows() {
    let mut s = fixture(vec![vec![10., 100., 9999., 200., 8888.], vec![1000.; 5]]);
    // Gate accepts rows 0,1,3; changing compensation will push these below its bounds.
    gate(&mut s, 0, 0., 300.);
    let o = open(&mut s);
    let before = snapshot(&s);
    let mut req = request(&o, json!([0]), json!({"FL1-H":linear()}));
    req["gate_id"] = json!("population");
    req["max_events"] = json!(2);
    let r = call(&mut s, "autoscale_bivariate_axes", req.clone());
    range(&r, "FL1-H", [67., 267.]);
    assert_eq!(r["population_total"], 3);
    assert_eq!(r["preview_events"], 2);
    // Same-family model needed to permit off-diagonal candidate edit.
    s.samples[0].original.channels[1].name = "FL2-H".into();
    let o = open(&mut s);
    req["base"] = o["base"].clone();
    req["mode"] = json!("editing");
    req["matrix"] = json!([[1., 0.3], [0., 1.]]);
    let r = call(&mut s, "autoscale_bivariate_axes", req);
    range(&r, "FL1-H", [-267., -100.]);
    assert_eq!(r["population_total"], 3);
    assert_eq!(r["preview_events"], 2);
    let mut expected = before;
    expected["session"]["samples"][0]["original"]["channels"][1]["name"] = json!("FL2-H");
    assert_eq!(snapshot(&s), expected);
}

#[test]
fn logicle_preserves_transform_and_setting_with_positive_tiny_and_trimmed_tails() {
    let transform = json!({"type":"logicle","t":262144.,"w":0.5,"m":4.5,"a":0.});
    let mut view = axis(transform.clone());
    view["logicle_setting"] = json!({"transform":transform,"expired":true});
    for (values, expected_min) in [
        (vec![100., 1000.], 10.),
        (vec![-0.1, 1000.], 0.),
        (vec![-10., 1000.], -20.),
        (
            {
                let mut v = vec![100.; 5000];
                v[0] = -10.;
                v[4999] = 1000.;
                v
            },
            10.,
        ),
    ] {
        let mut s = fixture(vec![values]);
        let o = open(&mut s);
        let before = snapshot(&s);
        let r = call(
            &mut s,
            "autoscale_bivariate_axes",
            request(&o, json!([0]), json!({"FL1-H":view})),
        );
        range(&r, "FL1-H", [expected_min, 100000.]);
        let mut expected = view.clone();
        expected["range"] = json!([expected_min, 100000.]);
        assert_eq!(r["axis_views"]["FL1-H"], expected);
        assert_eq!(snapshot(&s), before);
    }
}

#[test]
fn logarithmic_minimum_uses_original_fcs_amplification_and_setter_confinement() {
    for (metadata, minimum) in [
        ("4,50", 50.),
        ("0,50", 10.),
        ("4,0", 1.),
        ("NaN,2", 10.),
        ("bad", 10.),
    ] {
        let mut s = fixture(vec![vec![1., 1000.]]);
        s.samples[0]
            .original
            .metadata
            .insert("$p1e".into(), metadata.into());
        let o = open(&mut s);
        let r = call(
            &mut s,
            "autoscale_bivariate_axes",
            request(
                &o,
                json!([0]),
                json!({"FL1-H":axis(json!({"type":"log10"}))}),
            ),
        );
        range(&r, "FL1-H", [minimum, 100000.]);
    }
    let mut s = fixture(vec![
        vec![100., 200.],
        vec![100., 200.],
        vec![100., 200.],
        vec![10., 10.],
    ]);
    s.samples[0].original.channels[0].range = 250.;
    s.samples[0].original.channels[3].range = 10.;
    let o = open(&mut s);
    let r = call(
        &mut s,
        "autoscale_bivariate_axes",
        request(
            &o,
            json!([0, 2, 3]),
            json!({"FL1-H":linear(),"FSC-A":linear(),"Time":linear()}),
        ),
    );
    range(&r, "FL1-H", [67., 250.]);
    range(&r, "FSC-A", [67., 100000.]);
    // Setter limits minimum then maximum, then minimum span: range+1 is intended.
    range(&r, "Time", [10., 11.]);
}

#[test]
fn partial_unavailable_axes_and_zero_extent_keep_original_views() {
    let mut s = fixture(vec![vec![100., 200.], vec![0., 0.], vec![100., 200.]]);
    let o = open(&mut s);
    let views = json!({"FL1-H":linear(),"FL1-A":linear(),"FSC-A":axis(json!({"type":"asinh","cofactor":23.}))});
    let before = snapshot(&s);
    let r = call(
        &mut s,
        "autoscale_bivariate_axes",
        request(&o, json!([0, 1, 2]), views.clone()),
    );
    range(&r, "FL1-H", [67., 267.]);
    assert_eq!(r["updated_parameters"], json!(["FL1-H"]));
    assert_eq!(r["unavailable_parameters"], json!(["FL1-A", "FSC-A"]));
    for name in ["FL1-A", "FSC-A"] {
        assert_eq!(r["axis_views"][name], views[name]);
        assert!(!r["unavailable_reasons"][name].as_str().unwrap().is_empty());
    }
    assert_eq!(snapshot(&s), before);
}

#[test]
fn empty_population_and_zero_budget_return_unavailable_without_inventing_ranges() {
    let mut s = fixture(vec![vec![100., 200.]]);
    gate(&mut s, 0, 1e8, 1e9);
    let o = open(&mut s);
    let views = json!({"FL1-H":linear()});
    let before = snapshot(&s);
    for empty_gate in [false, true] {
        let mut req = request(&o, json!([0]), views.clone());
        if empty_gate {
            req["gate_id"] = json!("population");
        } else {
            req["max_events"] = json!(0);
        }
        let r = call(&mut s, "autoscale_bivariate_axes", req);
        assert_eq!(r["population_total"], if empty_gate { 0 } else { 2 });
        assert_eq!(r["preview_events"], 0);
        assert_eq!(r["axis_views"], views);
        assert_eq!(r["updated_parameters"], json!([]));
        assert_eq!(r["unavailable_parameters"], json!(["FL1-H"]));
        assert_eq!(snapshot(&s), before);
    }
}

#[test]
fn invalid_unknown_duplicate_missing_and_stale_requests_are_atomic() {
    let mut s = fixture(vec![vec![100., 200.], vec![100., 200.]]);
    let o = open(&mut s);
    let req = request(&o, json!([0]), json!({"FL1-H":linear()}));
    let before = snapshot(&s);
    for (key, value) in [
        ("auto_scale_axes", json!([])),
        ("auto_scale_axes", json!([0, 0])),
        ("auto_scale_axes", json!([0, 999])),
        ("auto_scale_axes", json!([1])),
        (
            "axis_views",
            json!({"FL1-H":{"transform":{"type":"linear"},"range":[5.,4.]}}),
        ),
        (
            "axis_views",
            json!({"FL1-H":linear(),"Dormant":{"transform":{"type":"asinh","cofactor":0.},"range":null}}),
        ),
        ("base", json!("stale")),
        ("gate_id", json!("missing")),
        ("max_events", json!(100_000_001)),
        ("panels", json!([{"x":0,"y":999}])),
        ("matrix", json!([[1., 1.], [1., 1.]])),
    ] {
        let mut bad = req.clone();
        bad[key] = value;
        assert!(
            s.dispatch("autoscale_bivariate_axes", bad).is_err(),
            "accepted invalid {key}"
        );
        assert_eq!(snapshot(&s), before);
    }
    let mut preview = req;
    preview["panels"] = json!([{"x":0,"y":1}]);
    assert!(s.dispatch("preview_bivariate_draft", preview).is_err());
    assert_eq!(snapshot(&s), before);
}

#[test]
fn logicle_other_keeps_extrema_while_scatter_uses_negative_tail_correction() {
    let mut s = fixture(vec![
        vec![100., 200.],
        vec![300., 400.],
        vec![-10., 1000.],
        vec![-10., 1000.],
    ]);
    let o = open(&mut s);
    let logicle = axis(json!({"type":"logicle","t":262144.,"w":0.5,"m":4.5,"a":0.}));
    let before = snapshot(&s);
    let r = call(
        &mut s,
        "autoscale_bivariate_axes",
        request(&o, json!([2, 3]), json!({"FSC-A":logicle,"Time":logicle})),
    );
    range(&r, "FSC-A", [-20., 100000.]);
    range(&r, "Time", [-10., 1000.]);
    assert_eq!(snapshot(&s), before);
}

#[test]
fn nonfinite_scatter_is_unavailable_and_invalid_detector_is_rejected_atomically() {
    let mut s = fixture(vec![vec![100., 200.], vec![100., 200.], vec![100., 200.]]);
    s.samples[0].original.columns[2][0] = f32::NAN;
    let o = open(&mut s);
    let before = snapshot(&s);
    let views = json!({"FL1-H":linear(),"FSC-A":linear()});
    let r = call(
        &mut s,
        "autoscale_bivariate_axes",
        request(&o, json!([0, 2]), views.clone()),
    );
    range(&r, "FL1-H", [67., 267.]);
    assert_eq!(r["axis_views"]["FSC-A"], views["FSC-A"]);
    assert_eq!(r["unavailable_parameters"], json!(["FSC-A"]));
    assert_eq!(r["updated_parameters"], json!(["FL1-H"]));
    assert_eq!(snapshot(&s), before);
    // Nonfinite solver inputs are a structural processing error. They never
    // become a partially accepted scientific state or invented range.
    s.samples[0].original.columns[0][0] = f32::NAN;
    let o = open(&mut s);
    let before = snapshot(&s);
    assert!(s
        .dispatch("autoscale_bivariate_axes", request(&o, json!([0]), views))
        .is_err());
    assert_eq!(snapshot(&s), before);
}

#[test]
fn named_inactive_sample_and_pending_redo_are_unchanged_and_real_stale_base_rejected() {
    let mut s = fixture(vec![vec![100., 200.], vec![100., 200.]]);
    s.samples[0].original.channels[1].name = "FL2-H".into();
    let o = open(&mut s);
    let old_request = request(&o, json!([0]), json!({"FL1-H":linear()}));
    call(
        &mut s,
        "quick_compensate",
        json!({"source":0,"target":1,"percent":20.}),
    );
    let before = snapshot(&s);
    assert!(s.dispatch("autoscale_bivariate_axes", old_request).is_err());
    assert_eq!(snapshot(&s), before);
    call(&mut s, "undo_compensation", json!({}));
    assert!(!s.compensation_future.is_empty());
    let other = fixture(vec![vec![300., 400.], vec![500., 600.]])
        .samples
        .remove(0)
        .original;
    s.add_dataset(other).unwrap();
    let active = s.active_id.clone();
    let o = open(&mut s);
    let before = snapshot(&s);
    let r = call(
        &mut s,
        "autoscale_bivariate_axes",
        request(&o, json!([0]), json!({"FL1-H":linear()})),
    );
    range(&r, "FL1-H", [67., 267.]);
    assert_eq!(s.active_id, active);
    assert_eq!(snapshot(&s), before);
}
