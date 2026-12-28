//! Lazy axis dictionaries are dialog-owned display state. Resolution reads the
//! first visible context without writing science or accepting an edited matrix.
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
fn fixture() -> Session {
    let mut s = Session::default();
    s.add_dataset(Dataset {
        name: "lazy axes".into(),
        channels: ["FL1-H", "FL1-A", "FL2-H", "FL2-A", "FSC-A", "Time"]
            .map(ch)
            .to_vec(),
        columns: vec![
            vec![100., 200., 300., 400.],
            vec![1000., 2000., 3000., 4000.],
            vec![10., 10., 50., 70.],
            vec![100.; 4],
            vec![100., 200., 300., 400.],
            vec![1., 2., 3., 4.],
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
fn open(s: &mut Session, lazy: bool) -> Value {
    call(
        s,
        "open_bivariate_draft",
        json!({"sample_id":s.samples[0].id,"lazy_axes":lazy}),
    )
}
fn axis(factor: f64, range: [f64; 2]) -> Value {
    json!({"transform":{"type":"asinh","cofactor":factor},"range":range})
}
fn req(o: &Value, panels: Value, views: Value) -> Value {
    json!({"sample_id":o["sample_id"],"base":o["base"],"matrix":o["matrix"],"mode":"blank","gate_id":null,"panels":panels,"max_events":50000,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"axis_views":views,"resolve_axes":true})
}
fn snapshot(s: &Session) -> Value {
    json!({"session":s,"past":format!("{:?}",s.compensation_history),"future":format!("{:?}",s.compensation_future),"edit_past":format!("{:?}",s.edit_history),"edit_future":format!("{:?}",s.edit_future),"window_past":s.edit_window_history,"window_future":s.edit_window_future,"sequence":s.edit_sequence,"raw_bits":s.samples.iter().map(|x|x.original.columns.iter().map(|c|c.iter().map(|v|v.to_bits()).collect::<Vec<_>>()).collect::<Vec<_>>()).collect::<Vec<_>>()})
}
fn save(s: &mut Session, o: &Value, v: Value) {
    call(
        s,
        "save_bivariate_view",
        json!({"sample_id":o["sample_id"],"base":o["base"],"view":v}),
    );
}
fn gate(s: &mut Session) {
    s.samples[0].gates.push(Gate {
        id: "pop".into(),
        name: "Population".into(),
        parent_id: None,
        definition: GateDefinition::Geometry(GeometricGate {
            shape: Shape::Range {
                min: 150.,
                max: 450.,
            },
            x: 0,
            y: 0,
            x_transform: Transform::Linear,
            y_transform: Transform::Linear,
            owner_plot_id: None,
            dynamic_axes: false,
            ellipse_frame: None,
            polygon_rule: None,
        }),
    });
}
fn close(v: &Value, expected: f64) {
    let a = v.as_f64().unwrap();
    assert!(
        (a - expected).abs() < 1e-8 * expected.abs().max(1.),
        "{a} != {expected}"
    );
}
fn keys(v: &Value) -> Vec<String> {
    v.as_object().unwrap().keys().cloned().collect()
}

#[test]
fn lazy_open_clones_only_saved_dictionary_resolves_gate_and_legacy_open_stays_eager() {
    let mut s = fixture();
    gate(&mut s);
    let before = snapshot(&s);
    let o = open(&mut s, true);
    assert_eq!(o["view"], json!({"gate_name":null,"axes":{}}));
    assert_eq!(snapshot(&s), before);
    let legacy = call(
        &mut s,
        "open_bivariate_draft",
        json!({"sample_id":o["sample_id"]}),
    );
    assert_eq!(keys(&legacy["view"]["axes"]).len(), 6);
    assert_eq!(open(&mut s, false)["view"], legacy["view"]);
    let saved = json!({"gate_name":"Population","axes":{"FL1-H":axis(13.,[-10.,100.]),"Dormant-A":axis(17.,[-50.,500.])}});
    save(&mut s, &o, saved.clone());
    let before = snapshot(&s);
    let mut opened = open(&mut s, true);
    assert_eq!(opened["view"], saved);
    opened["view"]["axes"]["FL1-H"]["range"] = json!([-999., 999.]);
    assert_eq!(open(&mut s, true)["view"], saved);
    let overridden = call(
        &mut s,
        "open_bivariate_draft",
        json!({"sample_id":o["sample_id"],"lazy_axes":true,"gate_override":{"name":"missing"}}),
    );
    assert!(overridden["view"]["gate_name"].is_null());
    assert_eq!(overridden["view"]["axes"], saved["axes"]);
    assert_eq!(snapshot(&s), before);
}

#[test]
fn only_visible_endpoints_initialize_and_full_working_dictionary_survives_reversal_and_hiding() {
    let mut s = fixture();
    s.samples[0].original.columns[1][0] = -10.;
    let o = open(&mut s, true);
    let before = snapshot(&s);
    let r = call(
        &mut s,
        "preview_bivariate_draft",
        req(
            &o,
            json!([{"x":0,"y":1}]),
            json!({"Dormant":axis(31.,[-31.,310.])}),
        ),
    );
    assert_eq!(keys(&r["axis_views"]), vec!["Dormant", "FL1-A", "FL1-H"]);
    assert_ne!(
        r["axis_views"]["FL1-H"], r["axis_views"]["FL1-A"],
        "H/A columns must not alias"
    );
    let mut map = r["axis_views"].clone();
    map["FL1-H"] = axis(7., [-7., 700.]);
    map["FL1-A"] = axis(17., [-17., 1700.]);
    let reversed = call(
        &mut s,
        "preview_bivariate_draft",
        req(&o, json!([{"x":1,"y":0},{"x":0,"y":1}]), map.clone()),
    );
    assert_eq!(reversed["axis_views"], map);
    for (i, expected) in [(0, [-17., 1700., -7., 700.]), (1, [-7., 700., -17., 1700.])] {
        for (j, e) in expected.into_iter().enumerate() {
            close(&reversed["panels"][i]["data"]["raw_bounds"][j], e);
        }
    }
    let hidden = call(
        &mut s,
        "preview_bivariate_draft",
        req(&o, json!([]), map.clone()),
    );
    assert_eq!(hidden["axis_views"], map);
    assert_eq!(hidden["panels"], json!([]));
    let shown = call(
        &mut s,
        "preview_bivariate_draft",
        req(&o, json!([{"x":0,"y":1}]), hidden["axis_views"].clone()),
    );
    assert_eq!(shown["axis_views"], map);
    assert_eq!(snapshot(&s), before);
}

#[test]
fn input_dictionary_wins_and_absent_saved_names_are_not_silently_merged() {
    let mut s = fixture();
    let o = open(&mut s, true);
    save(
        &mut s,
        &o,
        json!({"gate_name":null,"axes":{"FL1-H":axis(99.,[-99.,990.]),"FL2-H":axis(77.,[-77.,770.]),"Dormant":axis(88.,[-88.,880.])}}),
    );
    let o = open(&mut s, true);
    let before = snapshot(&s);
    let input = json!({"FL1-H":axis(5.,[-5.,500.])});
    let r = call(
        &mut s,
        "preview_bivariate_draft",
        req(&o, json!([{"x":0,"y":4}]), input.clone()),
    );
    assert_eq!(keys(&r["axis_views"]), vec!["FL1-H", "FSC-A"]);
    assert_eq!(r["axis_views"]["FL1-H"], input["FL1-H"]);
    assert_eq!(snapshot(&s), before);
}

#[test]
fn first_eligible_workspace_axis_precedes_default_and_saved_input_precedes_workspace() {
    let mut s = fixture();
    let p = &mut s.samples[0].plots[0];
    p.settings.x = 0;
    p.settings.y = 4;
    p.settings.x_transform = Transform::Linear; // FL Linear is not inherited.
    p.settings.y_transform = Transform::Linear;
    p.axis_ranges.y = Some([-4., 444.]);
    let mut later = p.clone();
    later.id = "eligible".into();
    later.order = 1;
    later.settings.x_transform = Transform::Log10;
    later.axis_ranges.x = Some([7., 700.]);
    s.samples[0].plots.push(later.clone());
    later.id = "later".into();
    later.order = 2;
    later.axis_ranges.x = Some([9., 900.]);
    s.samples[0].plots.push(later);
    let o = open(&mut s, true);
    let before = snapshot(&s);
    let r = call(
        &mut s,
        "preview_bivariate_draft",
        req(&o, json!([{"x":0,"y":4}]), json!({})),
    );
    assert_eq!(
        r["axis_views"]["FL1-H"],
        json!({"transform":{"type":"log10"},"range":[7.,700.]})
    );
    assert_eq!(
        r["axis_views"]["FSC-A"],
        json!({"transform":{"type":"linear"},"range":[-4.,444.]})
    );
    let override_map = json!({"FL1-H":axis(23.,[-23.,2300.])});
    let r = call(
        &mut s,
        "preview_bivariate_draft",
        req(&o, json!([{"x":0,"y":4}]), override_map.clone()),
    );
    assert_eq!(r["axis_views"]["FL1-H"], override_map["FL1-H"]);
    assert_eq!(snapshot(&s), before);
}

#[test]
fn first_seen_defaults_use_current_candidate_accepted_population_and_tail_cap() {
    let mut s = fixture();
    s.samples[0].original.columns[2][0] = 100.;
    gate(&mut s);
    if let GateDefinition::Geometry(g) = &mut s.samples[0].gates[0].definition {
        g.x = 2;
        g.y = 2;
        g.shape = Shape::Range { min: 5., max: 75. };
    }
    let o = open(&mut s, true);
    let before = snapshot(&s);
    let mut request = req(&o, json!([{"x":2,"y":5}]), json!({}));
    request["mode"] = json!("editing");
    request["matrix"][2][0] = json!(0.2);
    request["gate_id"] = json!("pop");
    request["max_events"] = json!(2);
    let r = call(&mut s, "preview_bivariate_draft", request.clone());
    // Accepted original gate rows 1,2,3; bounded tail rows 2,3; candidate
    // FL2-H = [50-0.2*300,70-0.2*400] = [-10,-10]. Re-evaluating
    // this gate on edited data would incorrectly select no events.
    assert_eq!(r["population_total"], 3);
    assert_eq!(r["preview_events"], 2);
    assert_eq!(r["panels"][0]["data"]["indices"], json!([2, 3]));
    close(&r["axis_views"]["FL2-H"]["range"][0], -20.);
    assert_eq!(
        r["axis_views"]["Time"],
        json!({"transform":{"type":"linear"},"range":[3.,4.]})
    );
    request["max_events"] = json!(3);
    let full = call(&mut s, "preview_bivariate_draft", request.clone());
    close(&full["axis_views"]["FL2-H"]["range"][0], -60.);
    request["mode"] = json!("blank");
    let blank = call(&mut s, "preview_bivariate_draft", request.clone());
    close(&blank["axis_views"]["FL2-H"]["range"][0], 0.);
    // For positive-only W=0, source normalization T=R-1/R, M=log10(R).
    close(&blank["axis_views"]["FL2-H"]["transform"]["t"], 1e6 - 1e-6);
    close(&blank["axis_views"]["FL2-H"]["transform"]["m"], 6.);
    close(&blank["axis_views"]["FL2-H"]["transform"]["w"], 0.);
    request["mode"] = json!("pre_editing");
    let pre = call(&mut s, "preview_bivariate_draft", request.clone());
    assert_eq!(pre["axis_views"], blank["axis_views"]);
    request["axis_views"] = r["axis_views"].clone();
    request["gate_id"] = Value::Null;
    request["max_events"] = json!(1);
    let cached = call(&mut s, "preview_bivariate_draft", request);
    assert_eq!(cached["axis_views"], r["axis_views"]);
    assert_eq!(snapshot(&s), before);
}

#[test]
fn spectral_first_seen_uses_unmixed_sources_and_residual_mode_not_detector_values() {
    let mut s = fixture();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,2],"matrix":[[1.,0.],[0.1,1.]],"method":"ls","source_channels":[ch("Dye-X-H"),ch("Dye-Y-H")],"residual_matrix":[[1.,0.],[0.1,1.]]}),
    );
    let o = open(&mut s, true);
    let before = snapshot(&s);
    let mut request = req(&o, json!([{"x":6,"y":7}]), json!({}));
    request["matrix"] = json!([[1., 0.], [0.2, 1.]]);
    request["max_events"] = json!(2);
    for (mode, minimum) in [("editing", -100.), ("pre_editing", -20.), ("blank", 0.)] {
        request["mode"] = json!(mode);
        let r = call(&mut s, "preview_bivariate_draft", request.clone());
        // Last raw rows [300,50],[400,70]. Reference inverse gives [300,20],
        // [400,30]; editing residual subtracts .2*x => [-40,-50], baseline
        // subtracts .1*x => [-10,-10], blank preserves [20,30].
        close(&r["axis_views"]["Dye-Y-H"]["range"][0], minimum);
        assert_eq!(keys(&r["axis_views"]), vec!["Dye-X-H", "Dye-Y-H"]);
        assert_eq!(r["panels"][0]["data"]["indices"], json!([2, 3]));
        assert_eq!(snapshot(&s), before);
    }
}

#[test]
fn scatter_and_time_defaults_use_bounded_data_and_empty_constructor_defaults() {
    let mut s = fixture();
    let o = open(&mut s, true);
    let before = snapshot(&s);
    let mut request = req(&o, json!([{"x":4,"y":5}]), json!({}));
    request["max_events"] = json!(2);
    let r = call(&mut s, "preview_bivariate_draft", request.clone());
    assert_eq!(
        r["axis_views"]["FSC-A"],
        json!({"transform":{"type":"linear"},"range":[200.,100000.]})
    );
    assert_eq!(
        r["axis_views"]["Time"],
        json!({"transform":{"type":"linear"},"range":[3.,4.]})
    );
    request["max_events"] = json!(0);
    request["panels"] = json!([{"x":0,"y":5}]);
    let empty = call(&mut s, "preview_bivariate_draft", request);
    assert_eq!(
        empty["axis_views"]["FL1-H"]["range"],
        json!([10., 16777216.])
    );
    assert_eq!(empty["axis_views"]["Time"]["range"], json!([0., 16777216.]));
    assert_eq!(empty["preview_events"], 0);
    assert_eq!(snapshot(&s), before);
}

#[test]
fn new_dictionary_is_saved_only_explicitly_and_roundtrips_schema37_without_cross_sample_copy() {
    let mut s = fixture();
    let o = open(&mut s, true);
    let r = call(
        &mut s,
        "preview_bivariate_draft",
        req(&o, json!([{"x":0,"y":1}]), json!({})),
    );
    assert_eq!(open(&mut s, true)["view"]["axes"], json!({}));
    let v = json!({"gate_name":null,"axes":r["axis_views"]});
    save(&mut s, &o, v.clone());
    let p: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(p["version"], 37);
    let mut restored = Session::default();
    restored.import_project(&p.to_string()).unwrap();
    assert_eq!(open(&mut restored, true)["view"], v);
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
    assert_eq!(open(&mut s, true)["view"], v);
    assert_eq!(s.active_id, active);
}

#[test]
fn resolution_preserves_pending_histories_and_rejects_invalid_requests_atomically() {
    let mut s = fixture();
    call(
        &mut s,
        "quick_compensate",
        json!({"source":0,"target":2,"percent":20.}),
    );
    call(&mut s, "undo_compensation", json!({}));
    assert!(!s.compensation_future.is_empty());
    let o = open(&mut s, true);
    let before = snapshot(&s);
    let request = req(&o, json!([{"x":0,"y":2}]), json!({}));
    call(&mut s, "preview_bivariate_draft", request.clone());
    assert_eq!(snapshot(&s), before);
    for (key, value) in [
        ("base", json!("stale")),
        ("gate_id", json!("missing")),
        ("max_events", json!(100_000_001)),
        ("panels", json!([{"x":0,"y":999}])),
        ("panels", json!(vec![json!({"x":0,"y":2}); 65])),
        (
            "axis_views",
            json!({"Dormant":{"transform":{"type":"asinh","cofactor":0.},"range":null}}),
        ),
        (
            "axis_views",
            json!({"FL1-H":{"transform":{"type":"linear"},"range":[2.,1.]}}),
        ),
        ("auto_scale_axes", json!([0])),
        ("resolve_axes", json!("yes")),
    ] {
        let mut bad = request.clone();
        bad[key] = value;
        assert!(
            s.dispatch("preview_bivariate_draft", bad).is_err(),
            "accepted {key}"
        );
        assert_eq!(snapshot(&s), before);
    }
    let mut old = request;
    old["resolve_axes"] = json!(false);
    old["panels"] = json!([]);
    assert!(s.dispatch("preview_bivariate_draft", old).is_err());
    assert_eq!(snapshot(&s), before);
}

#[test]
fn configured_grid_initializes_offpage_axes_before_later_matrix_changes() {
    let mut s = fixture();
    let o = open(&mut s, true);
    let before = snapshot(&s);
    let mut request = req(&o, json!([{"x":0,"y":1}]), json!({}));
    request["initialize_axes"] = json!([0, 1, 2]);
    let first = call(&mut s, "preview_bivariate_draft", request.clone());
    assert_eq!(keys(&first["axis_views"]), vec!["FL1-A", "FL1-H", "FL2-H"]);
    close(&first["axis_views"]["FL2-H"]["range"][0], 0.);
    request["axis_views"] = first["axis_views"].clone();
    request["panels"] = json!([{"x":2,"y":0}]);
    request["mode"] = json!("editing");
    request["matrix"][2][0] = json!(0.2);
    let later = call(&mut s, "preview_bivariate_draft", request.clone());
    assert_eq!(later["axis_views"], first["axis_views"]);
    // Clearing the caller's cache is a genuinely new first view of the same
    // configured grid; now the edited matrix yields the negative-tail extent.
    request["axis_views"] = json!({});
    let fresh = call(&mut s, "preview_bivariate_draft", request);
    close(&fresh["axis_views"]["FL2-H"]["range"][0], -60.);
    assert_eq!(snapshot(&s), before);
    let mut empty = req(&o, json!([]), json!({}));
    empty["initialize_axes"] = json!([]);
    assert_eq!(
        call(&mut s, "preview_bivariate_draft", empty)["axis_views"],
        json!({})
    );
    let base = req(&o, json!([{"x":0,"y":1}]), json!({}));
    for indices in [
        json!([0]),
        json!([0, 0, 1]),
        json!([0, 1, 999]),
        json!([0, 2]),
        json!([]),
    ] {
        let mut bad = base.clone();
        bad["initialize_axes"] = indices;
        assert!(s.dispatch("preview_bivariate_draft", bad).is_err());
        assert_eq!(snapshot(&s), before);
    }
}
