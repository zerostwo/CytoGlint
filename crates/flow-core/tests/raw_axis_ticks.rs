//! Public-RPC verification of raw labels; numerical oracle does not call Transform.
use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};
fn fixture() -> Session {
    let mut s = Session::default();
    s.add_dataset(Dataset {
        name: "ticks".into(),
        channels: ["FL1-H", "FL2-H", "Time"]
            .iter()
            .map(|n| Channel {
                name: (*n).into(),
                label: (*n).into(),
                range: 262144.,
            })
            .collect(),
        columns: vec![
            vec![-100., -10., 0., 1., 10., 100., 1000.],
            vec![-200., -20., 0., 2., 20., 200., 2000.],
            vec![0., 1., 2., 3., 4., 5., 6.],
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    })
    .unwrap();
    s
}
fn call(s: &mut Session, c: &str, p: Value) -> Value {
    s.dispatch(c, p).unwrap_or_else(|e| panic!("{c}: {e}"))
}
fn logicle() -> Value {
    json!({"type":"logicle","t":262144.,"w":0.5,"m":4.5,"a":0.})
}
fn plot(s: &mut Session, kind: &str, tx: &Value, ty: &Value, r: Option<[f64; 2]>) -> String {
    call(
        s,
        "create_plot",
        json!({"kind":kind,"settings":{"x":0,"y":1,"x_transform":tx,"y_transform":ty,"max_points":100}}),
    );
    let id = s.samples[0].active_plot_id.clone().unwrap();
    if let Some(r) = r {
        call(
            s,
            "set_plot",
            json!({"plot_id":id,"axis_ranges":{"x":r,"y":if kind=="histogram"{[0.,10.]}else{r}}}),
        );
    }
    id
}
fn snapshot(s: &Session) -> Value {
    json!({"project":s.export_project().unwrap(),"past":format!("{:?}",s.compensation_history),"future":format!("{:?}",s.compensation_future),"edit":format!("{:?}",s.edit_history),"redo":format!("{:?}",s.edit_future),"raw":s.samples.iter().map(|s|s.original.columns.iter().map(|v|v.iter().map(|v|v.to_bits()).collect::<Vec<_>>()).collect::<Vec<_>>()).collect::<Vec<_>>()})
}
fn render(s: &mut Session, p: &str) -> Value {
    let before = snapshot(s);
    let v = call(s, "plot_view", json!({"plot_id":p}))["data"].clone();
    assert_eq!(snapshot(s), before);
    v
}
fn num(v: &Value) -> f64 {
    v.as_f64().unwrap()
}
fn near(a: f64, b: f64) {
    assert!((a - b).abs() < 2e-8 * b.abs().max(1.), "{a} != {b}")
}
fn inverse(t: &Value, x: f64) -> f64 {
    match t["type"].as_str().unwrap() {
        "linear" => x,
        "log10" => 10f64.powf(x),
        "asinh" => x.sinh() * num(&t["cofactor"]),
        "logicle" => {
            let w = num(&t["w"]);
            let (mut lo, mut hi) = (1., 2.);
            let width = |p: f64| 2. * p * p.log10() / (p + 1.);
            while width(hi) < w {
                hi *= 2.;
            }
            for _ in 0..110 {
                let mid = (lo + hi) / 2.;
                if width(mid) < w {
                    lo = mid
                } else {
                    hi = mid
                }
            }
            let p = (lo + hi) / 2.;
            let base = |v: f64| {
                let d = (v - w) * std::f64::consts::LN_10;
                d.signum() * (d.abs().exp_m1() - p * p * (-d.abs() / p).exp_m1())
            };
            let m = num(&t["m"]);
            let a = num(&t["a"]);
            num(&t["t"]) * base((m + a) * x - a) / base(m)
        }
        _ => panic!(),
    }
}
fn check(v: &Value, tx: &Value, ty: &Value) {
    for key in ["axis_ticks", "compact_axis_ticks"] {
        for (side, j, t) in [("x", 0, tx), ("y", 2, ty)] {
            let ticks = v[key][side].as_array().expect("tick set");
            if v["available"] == false {
                assert!(ticks.is_empty());
                continue;
            }
            assert!(ticks.len() >= 2);
            let mut previous = f64::NEG_INFINITY;
            for tick in ticks {
                let p = num(&tick["position"]);
                assert!(p > previous);
                previous = p;
                assert!(p >= num(&v["bounds"][j]) - 1e-9 && p <= num(&v["bounds"][j + 1]) + 1e-9);
                assert!(tick["major"].is_boolean());
                near(inverse(t, p), num(&tick["value"]));
            }
            near(num(&ticks[0]["position"]), num(&v["bounds"][j]));
            near(
                num(&ticks.last().unwrap()["position"]),
                num(&v["bounds"][j + 1]),
            );
        }
    }
}
fn major(v: &Value, key: &str) -> Vec<f64> {
    v[key]["x"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|t| t["major"] == true)
        .map(|t| num(&t["value"]))
        .collect()
}
#[test]
fn linear_candidates_follow_source_normal_and_compact_rounding() {
    let mut s = fixture();
    let t = json!({"type":"linear"});
    for (r, normal, compact) in [
        (
            [0., 1000.],
            vec![0., 200., 400., 600., 800., 1000.],
            vec![0., 400., 800., 1000.],
        ),
        (
            [23., 987.],
            vec![23., 200., 400., 600., 800., 987.],
            vec![23., 400., 800., 987.],
        ),
        ([-0.25, 0.75], vec![-0.25, 0., 0.75], vec![-0.25, 0., 0.75]),
    ] {
        let p = plot(&mut s, "scatter", &t, &t, Some(r));
        let v = render(&mut s, &p);
        check(&v, &t, &t);
        assert_eq!(major(&v, "axis_ticks"), normal);
        assert_eq!(major(&v, "compact_axis_ticks"), compact);
    }
}
#[test]
fn signed_logicle_ticks_are_raw_decades_and_not_normalized_positions() {
    let mut s = fixture();
    let t = logicle();
    let p = plot(&mut s, "density", &t, &t, Some([-200., 10000.]));
    let v = render(&mut s, &p);
    check(&v, &t, &t);
    let actual = major(&v, "axis_ticks");
    let expected = [-200., -100., -10., 0., 1., 10., 100., 1000., 10000.];
    assert_eq!(actual.len(), expected.len());
    for (a, b) in actual.iter().zip(expected) {
        near(*a, b);
    }
    for (i, point) in v["points"].as_array().unwrap().iter().enumerate() {
        near(
            inverse(&t, num(&point[0])),
            s.samples[0].original.columns[0][i] as f64,
        );
        near(
            inverse(&t, num(&point[1])),
            s.samples[0].original.columns[1][i] as f64,
        );
    }
}
#[test]
fn all_transforms_and_narrow_views_use_independently_inverted_raw_labels() {
    let mut s = fixture();
    for (t, r) in [
        (json!({"type":"log10"}), [1., 10000.]),
        (json!({"type":"log10"}), [100., 200.]),
        (json!({"type":"log10"}), [100., 110.]),
        (json!({"type":"asinh","cofactor":37.}), [-200., 10000.]),
        (logicle(), [-10., 10.]),
        (
            json!({"type":"logicle","t":262144.,"w":0.7,"m":4.5,"a":0.3}),
            [-200., 10000.],
        ),
    ] {
        let p = plot(&mut s, "scatter", &t, &t, Some(r));
        check(&render(&mut s, &p), &t, &t);
    }
}
#[test]
fn histogram_count_ticks_remain_linear_with_nonlinear_saved_y() {
    let mut s = fixture();
    let t = logicle();
    let p = plot(&mut s, "histogram", &t, &t, Some([-200., 10000.]));
    let v = render(&mut s, &p);
    check(&v, &t, &json!({"type":"linear"}));
    assert_eq!(v["histogram"]["included"], 7);
    assert_eq!(
        v["histogram"]["bins"]
            .as_array()
            .unwrap()
            .iter()
            .map(|b| b["count"].as_u64().unwrap())
            .sum::<u64>(),
        7
    );
    for tick in v["axis_ticks"]["y"].as_array().unwrap() {
        assert_eq!(tick["position"], tick["value"]);
    }
}
#[test]
fn automatic_bounds_empty_population_and_unavailable_have_distinct_tick_states() {
    let mut s = fixture();
    let t = logicle();
    let p = plot(&mut s, "scatter", &t, &t, None);
    check(&render(&mut s, &p), &t, &t);
    call(
        &mut s,
        "add_gate",
        json!({"plot_id":p,"name":"empty","shape":{"type":"range","min":2.,"max":3.}}),
    );
    let gid = s.samples[0].gates.last().unwrap().id.clone();
    let q = plot(&mut s, "scatter", &t, &t, Some([-200., 10000.]));
    call(
        &mut s,
        "set_plot_population",
        json!({"plot_id":q,"population_gate_id":gid}),
    );
    let v = render(&mut s, &q);
    assert_eq!(v["population_total"], 0);
    check(&v, &t, &t);
    s.samples[0]
        .original
        .unavailable_channels
        .insert(1, "missing input".into());
    s.samples[0].original.columns[1].clear();
    let v = render(&mut s, &q);
    assert_eq!(v["available"], false);
    check(&v, &t, &t);
}
#[test]
fn bivariate_conventional_and_residual_previews_keep_science_and_coordinates() {
    for spectral in [false, true] {
        let mut s = fixture();
        let mut model =
            json!({"channels":[0,1],"matrix":[[1.,0.],[0.1,1.]],"method":"compensation"});
        if spectral {
            model["method"] = json!("ls");
            model["source_channels"] = json!([{"name":"Dye-X-H","label":"Dye-X-H","range":262144.},{"name":"Dye-Y-H","label":"Dye-Y-H","range":262144.}]);
            model["residual_matrix"] = json!([[1., 0.], [0.05, 1.]]);
        }
        call(&mut s, "compensate", model);
        let sid = s.samples[0].id.clone();
        let d = call(
            &mut s,
            "open_bivariate_draft",
            json!({"sample_id":sid,"lazy_axes":true}),
        );
        let (x, y, nx, ny) = if spectral {
            (3, 4, "Dye-X-H", "Dye-Y-H")
        } else {
            (0, 1, "FL1-H", "FL2-H")
        };
        let t = logicle();
        for mode in ["editing", "pre_editing", "blank"] {
            let before = snapshot(&s);
            let r = call(
                &mut s,
                "preview_bivariate_draft",
                json!({"sample_id":sid,"base":d["base"],"matrix":[[1.,0.],[0.2,1.]],"mode":mode,"gate_id":null,"panels":[{"x":x,"y":y},{"x":y,"y":x}],"max_events":50000,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"axis_views":{nx:{"transform":t,"range":[-200.,10000.]},ny:{"transform":t,"range":[-200.,10000.]}}}),
            );
            assert_eq!(snapshot(&s), before);
            let coefficient = match (spectral, mode) {
                (true, "editing") => 0.3,
                (true, "pre_editing") => 0.15,
                (true, _) => 0.1,
                (false, "editing") => 0.2,
                (false, "pre_editing") => 0.1,
                _ => 0.,
            };
            for panel in r["panels"].as_array().unwrap() {
                check(&panel["data"], &t, &t);
                for (i, p) in panel["data"]["points"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .enumerate()
                {
                    let a = s.samples[0].original.columns[0][i] as f64;
                    let raw_b = s.samples[0].original.columns[1][i] as f64;
                    let b = if spectral {
                        let unmixed = (raw_b - 0.1 * a) as f32;
                        ((unmixed as f64 - (coefficient - 0.1) * a) as f32) as f64
                    } else {
                        ((raw_b - coefficient * a) as f32) as f64
                    };
                    let expected = if panel["x"] == x { [a, b] } else { [b, a] };
                    for j in 0..2 {
                        near(inverse(&t, num(&p[j])), expected[j]);
                    }
                }
            }
        }
    }
}
#[test]
fn readonly_ticks_preserve_gate_geometry_membership_and_navigable_history() {
    let mut s = fixture();
    let t = logicle();
    let p = plot(&mut s, "scatter", &t, &t, Some([-200., 10000.]));
    call(
        &mut s,
        "add_gate",
        json!({"plot_id":p,"name":"positive","shape":{"type":"range","min":0.2,"max":0.6}}),
    );
    call(&mut s, "set_plot", json!({"plot_id":p,"name":"rename"}));
    call(&mut s, "undo_edit", json!({}));
    let masks = s.samples[0].masks().unwrap();
    let before = snapshot(&s);
    let first = render(&mut s, &p);
    check(&first, &t, &t);
    assert_eq!(s.samples[0].masks().unwrap(), masks);
    assert_eq!(snapshot(&s), before);
    call(&mut s, "redo_edit", json!({}));
    call(&mut s, "undo_edit", json!({}));
    assert_eq!(snapshot(&s), before);
    assert_eq!(render(&mut s, &p), first);
}

#[test]
fn overflowing_or_collapsed_label_domains_do_not_invent_raw_zero_labels() {
    use flow_core::{numerics::Transform, plot_axis_ticks::ticks};
    for bounds in [
        [-400., -350.],
        [350., 400.],
        [0., 0.],
        [f64::NAN, 1.],
        [0., f64::INFINITY],
    ] {
        assert!(ticks(&Transform::Log10, bounds, 5).is_empty());
    }
    assert!(ticks(&Transform::Linear, [1., 1.], 5).is_empty());
    let t = ticks(&Transform::Linear, [1., 1. + f64::EPSILON], 5);
    assert_eq!(t.len(), 2);
    assert_eq!(t[0].value, 1.);
    assert_eq!(t[1].value, 1. + f64::EPSILON);
}
