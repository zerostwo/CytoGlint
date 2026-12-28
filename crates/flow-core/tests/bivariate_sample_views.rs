//! Per-sample display metadata is independent of event/model/history state.
use flow_core::{
    gates::Shape,
    model::{Channel, Dataset},
    numerics::Transform,
    session::{Gate, GateDefinition, GeometricGate, Session},
};
use serde_json::{json, Value};

fn fixture() -> Session {
    let mut s = Session::default();
    s.add_dataset(Dataset {
        name: "parameter view fixture".into(),
        channels: ["FL1-H", "FL1-A", "FL2-H", "FL2-A", "FSC-A", "Time"]
            .map(|n| Channel {
                name: n.into(),
                label: format!("label {n}"),
                range: 262144.,
            })
            .to_vec(),
        columns: vec![
            vec![10., 20., 30., 40.],
            vec![100., 200., 300., 400.],
            vec![7., 8., 9., 10.],
            vec![70., 80., 90., 100.],
            vec![1000.; 4],
            vec![0., 1., 2., 3.],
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
fn open(s: &mut Session, id: &str) -> Value {
    call(s, "open_bivariate_draft", json!({"sample_id":id}))
}
fn axis(cofactor: f64, range: Option<[f64; 2]>) -> Value {
    json!({"transform":{"type":"asinh","cofactor":cofactor},"range":range})
}
fn view() -> Value {
    json!({"gate_name":null,"axes":{"FL1-H":axis(5.,Some([-20.,100.])),"FL1-A":axis(13.,Some([-50.,500.]))}})
}
fn save(s: &mut Session, o: &Value, v: Value) -> Value {
    call(
        s,
        "save_bivariate_view",
        json!({"sample_id":o["sample_id"],"base":o["base"],"view":v}),
    )
}
fn project(s: &Session) -> Value {
    serde_json::from_str(&s.export_project().unwrap()).unwrap()
}
fn snapshot(s: &Session) -> Value {
    json!({"session":s,"comp_past":format!("{:?}",s.compensation_history),"comp_future":format!("{:?}",s.compensation_future),"edit_past":format!("{:?}",s.edit_history),"edit_future":format!("{:?}",s.edit_future),"window_past":s.edit_window_history,"window_future":s.edit_window_future,"sequence":s.edit_sequence})
}
fn science(s: &Session) -> Value {
    let mut v = snapshot(s);
    for sample in v["session"]["samples"].as_array_mut().unwrap() {
        sample.as_object_mut().unwrap().remove("bivariate_view");
    }
    v
}
fn preview(o: &Value, axes: Value) -> Value {
    json!({"sample_id":o["sample_id"],"base":o["base"],"matrix":o["matrix"],"mode":"blank","gate_id":null,"panels":[{"x":0,"y":1},{"x":1,"y":0}],"max_events":4,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"axis_views":axes})
}
fn near(actual: &Value, expected: f64) {
    let a = actual.as_f64().unwrap();
    assert!(
        (a - expected).abs() < 1e-9 * expected.abs().max(1.),
        "{a} != {expected}"
    );
}

#[test]
fn save_is_sample_local_metadata_only_and_height_area_are_independent() {
    let mut s = fixture();
    let id = s.active_id.clone().unwrap();
    let mut second = s.samples[0].original.clone();
    second.name = "other sample".into();
    s.add_dataset(second).unwrap();
    let other = s.active_id.clone();
    let o = open(&mut s, &id);
    let before = science(&s);
    let old_other = json!(s.samples[1]);
    assert_eq!(save(&mut s, &o, view()), view());
    assert_eq!(science(&s), before);
    assert_eq!(s.active_id, other);
    assert_eq!(json!(s.samples[1]), old_other);
    let again = open(&mut s, &id);
    assert_eq!(again["base"], o["base"]);
    assert_eq!(again["view"]["axes"]["FL1-H"], view()["axes"]["FL1-H"]);
    assert_eq!(again["view"]["axes"]["FL1-A"], view()["axes"]["FL1-A"]);
    assert_ne!(
        again["view"]["axes"]["FL1-H"],
        again["view"]["axes"]["FL1-A"]
    );
}

#[test]
fn open_resolves_saved_then_first_eligible_workspace_axis_without_writing() {
    let mut s = fixture();
    let id = s.active_id.clone().unwrap();
    let first = &mut s.samples[0].plots[0];
    first.settings.x = 0;
    first.settings.y = 4;
    first.settings.x_transform = Transform::Linear;
    first.settings.y_transform = Transform::Linear;
    let mut second = first.clone();
    second.id = "second-eligible".into();
    second.name = "second".into();
    second.order = 1;
    second.settings.x = 0;
    second.settings.y = 1;
    second.settings.x_transform = Transform::Log10;
    second.settings.y_transform = Transform::Log10;
    second.axis_ranges.x = Some([7., 70.]);
    second.axis_ranges.y = Some([11., 110.]);
    s.samples[0].plots.push(second.clone());
    second.id = "later".into();
    second.name = "later".into();
    second.order = 2;
    second.axis_ranges.x = Some([99., 990.]);
    s.samples[0].plots.push(second);
    s.samples[0].sync_active_plot_aliases();
    let before = snapshot(&s);
    let o = open(&mut s, &id);
    assert_eq!(snapshot(&s), before);
    assert_eq!(
        o["view"]["axes"]["FL1-H"]["transform"],
        json!({"type":"log10"})
    );
    assert_eq!(o["view"]["axes"]["FL1-H"]["range"], json!([7., 70.]));
    assert_eq!(
        o["view"]["axes"]["FSC-A"]["transform"],
        json!({"type":"linear"})
    );
    save(&mut s, &o, view());
    s.samples[0].plots[1].settings.x_transform = Transform::Asinh { cofactor: 123. };
    let resolved = open(&mut s, &id);
    assert_eq!(resolved["view"]["axes"]["FL1-H"], view()["axes"]["FL1-H"]);
}

#[test]
fn per_parameter_preview_transform_and_range_follow_parameter_on_both_axes() {
    let mut s = fixture();
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let before = snapshot(&s);
    let p = call(
        &mut s,
        "preview_bivariate_draft",
        preview(&o, view()["axes"].clone()),
    );
    for e in 0..4 {
        let h = s.samples[0].original.columns[0][e] as f64;
        let a = s.samples[0].original.columns[1][e] as f64;
        near(&p["panels"][0]["data"]["points"][e][0], (h / 5.).asinh());
        near(&p["panels"][0]["data"]["points"][e][1], (a / 13.).asinh());
        near(&p["panels"][1]["data"]["points"][e][0], (a / 13.).asinh());
        near(&p["panels"][1]["data"]["points"][e][1], (h / 5.).asinh());
    }
    for (panel, expected) in [(0, [-20., 100., -50., 500.]), (1, [-50., 500., -20., 100.])] {
        for (i, v) in expected.into_iter().enumerate() {
            near(&p["panels"][panel]["data"]["raw_bounds"][i], v);
        }
    }
    assert_eq!(snapshot(&s), before);
}

#[test]
fn unchanged_apply_saves_view_without_history_and_create_uses_named_axes() {
    let mut s = fixture();
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let before = science(&s);
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":id,"base":o["base"],"matrix":o["matrix"],"view":view()}),
    );
    assert_eq!(science(&s), before);
    assert_eq!(json!(s.samples[0])["bivariate_view"], view());
    call(
        &mut s,
        "create_bivariate_plots",
        json!({"sample_id":id,"base":o["base"],"matrix":o["matrix"],"view":view(),"gate_id":null,"panels":[{"x":0,"y":1,"axis_ranges":{"x":[-90.,900.]}},{"x":1,"y":0}],"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"kind":"density"}),
    );
    let a = &s.samples[0].plots[1];
    let b = &s.samples[0].plots[2];
    assert_eq!(a.settings.x_transform, Transform::Asinh { cofactor: 5. });
    assert_eq!(a.settings.y_transform, Transform::Asinh { cofactor: 13. });
    assert_eq!(b.settings.x_transform, Transform::Asinh { cofactor: 13. });
    assert_eq!(b.settings.y_transform, Transform::Asinh { cofactor: 5. });
    // Global sync defaults on: the second plot's FL1-H Y viewport wins
    // over the first plot's explicit X viewport after sequential insertion.
    assert_eq!(a.axis_ranges.x, Some([-20., 100.]));
    assert_eq!(a.axis_ranges.y, Some([-50., 500.]));
    assert_eq!(b.axis_ranges.x, Some([-50., 500.]));
    assert_eq!(b.axis_ranges.y, Some([-20., 100.]));
    assert!(s.compensation_history.is_empty());
    call(&mut s, "undo_edit", json!({}));
    assert_eq!(s.samples[0].plots.len(), 1);
    assert_eq!(json!(s.samples[0])["bivariate_view"], view());
}

#[test]
fn valid_dormant_axis_survives_project_roundtrip_and_is_not_mapped_by_suffix() {
    let mut s = fixture();
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let mut v = view();
    v["axes"]["Dormant-X-H"] = axis(19., Some([-19., 190.]));
    save(&mut s, &o, v.clone());
    let p = project(&s);
    assert_eq!(p["version"], 37);
    assert_eq!(p["session"]["samples"][0]["bivariate_view"], v);
    let mut restored = Session::default();
    restored.import_project(&p.to_string()).unwrap();
    assert_eq!(project(&restored), p);
    let resolved = open(&mut restored, &id);
    assert_eq!(
        resolved["view"]["axes"]["Dormant-X-H"],
        v["axes"]["Dormant-X-H"]
    );
    assert_ne!(resolved["view"]["axes"]["FL1-H"], v["axes"]["Dormant-X-H"]);
}

fn invalid_views() -> Vec<Value> {
    let mut out = vec![json!([]), json!(null)];
    for (path, value) in [
        ("range", json!([5., 5.])),
        ("range", json!([10., -10.])),
        ("transform", json!({"type":"asinh","cofactor":0.})),
        ("logicle_setting", json!({"transform":{"type":"linear"}})),
        ("unexpected", json!(true)),
    ] {
        let mut v = view();
        v["axes"]["FL1-H"][path] = value;
        out.push(v);
    }
    let mut v = view();
    v["matrix"] = json!([]);
    out.push(v);
    let mut v = view();
    v["gate_name"] = json!(5);
    out.push(v);
    let mut v = view();
    v["axes"][""] = axis(5., None);
    out.push(v);
    out
}

#[test]
fn malformed_save_and_apply_are_atomic_and_stale_base_cannot_save_preferences() {
    let mut s = fixture();
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let before = snapshot(&s);
    for bad in invalid_views() {
        assert!(s
            .dispatch(
                "save_bivariate_view",
                json!({"sample_id":id,"base":o["base"],"view":bad})
            )
            .is_err());
        assert_eq!(snapshot(&s), before);
        if bad.is_null() {
            continue; // Optional Apply view may use null to mean omitted.
        }
        assert!(s
            .dispatch(
                "apply_bivariate_draft",
                json!({"sample_id":id,"base":o["base"],"matrix":o["matrix"],"view":bad})
            )
            .is_err());
        assert_eq!(snapshot(&s), before);
    }
    call(
        &mut s,
        "quick_compensate",
        json!({"source":0,"target":2,"percent":20.}),
    );
    let changed = snapshot(&s);
    assert!(s
        .dispatch(
            "save_bivariate_view",
            json!({"sample_id":id,"base":o["base"],"view":view()})
        )
        .is_err());
    assert_eq!(snapshot(&s), changed);
}

#[test]
fn empty_view_axes_do_not_create_or_overwrite_saved_preferences() {
    let mut s = fixture();
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let before = snapshot(&s);
    save(&mut s, &o, json!({"gate_name":null,"axes":{}}));
    assert_eq!(snapshot(&s), before);
    save(&mut s, &o, view());
    let saved = snapshot(&s);
    save(&mut s, &o, json!({"gate_name":"Different gate","axes":{}}));
    assert_eq!(snapshot(&s), saved);
}

#[test]
fn project_schema37_requires_valid_view_and_rejects_downgrade_atomically() {
    let mut source = fixture();
    let id = source.active_id.clone().unwrap();
    let o = open(&mut source, &id);
    save(&mut source, &o, view());
    let good = project(&source);
    let mut live = fixture();
    let before = snapshot(&live);
    for version in 1..=36 {
        let mut bad = good.clone();
        bad["version"] = json!(version);
        assert!(live.import_project(&bad.to_string()).is_err());
        assert_eq!(snapshot(&live), before);
    }
    for invalid in invalid_views().into_iter().filter(|v| !v.is_null()) {
        let mut bad = good.clone();
        bad["session"]["samples"][0]["bivariate_view"] = invalid;
        assert!(live.import_project(&bad.to_string()).is_err());
        assert_eq!(snapshot(&live), before);
    }
    let empty = project(&Session::default());
    for version in 1..=36 {
        let mut old = empty.clone();
        old["version"] = json!(version);
        let mut s = Session::default();
        s.import_project(&old.to_string()).unwrap();
        assert_ne!(project(&s)["version"], 37);
    }
}

#[test]
fn default_fluorescence_is_logicle_and_gate_overrides_do_not_mutate_saved_name() {
    let mut s = fixture();
    let id = s.active_id.clone().unwrap();
    s.samples[0].plots[0].settings.x_transform = Transform::Linear;
    s.samples[0].plots[0].settings.y_transform = Transform::Linear;
    s.samples[0].sync_active_plot_aliases();
    s.samples[0].gates.push(Gate {
        id: "gate-one".into(),
        name: "Population one".into(),
        parent_id: None,
        definition: GateDefinition::Geometry(GeometricGate {
            shape: Shape::Range { min: 0., max: 100. },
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
    let before = snapshot(&s);
    let o = open(&mut s, &id);
    assert_eq!(snapshot(&s), before);
    assert_eq!(o["view"]["axes"]["FL1-H"]["transform"]["type"], "logicle");
    assert_eq!(o["view"]["axes"]["Time"]["transform"]["type"], "linear");
    let mut stored = view();
    stored["gate_name"] = json!("Population one");
    save(&mut s, &o, stored.clone());
    let before = snapshot(&s);
    assert_eq!(open(&mut s, &id)["view"]["gate_name"], "Population one");
    let all = call(
        &mut s,
        "open_bivariate_draft",
        json!({"sample_id":id,"gate_override":{"name":null}}),
    );
    assert!(all["view"]["gate_name"].is_null());
    assert_eq!(snapshot(&s), before);
    let named = call(
        &mut s,
        "open_bivariate_draft",
        json!({"sample_id":id,"gate_override":{"name":"Population one"}}),
    );
    assert_eq!(named["view"]["gate_name"], "Population one");
    s.samples[0].gates.clear();
    let before = snapshot(&s);
    assert!(open(&mut s, &id)["view"]["gate_name"].is_null());
    assert_eq!(snapshot(&s), before);
    assert_eq!(
        json!(s.samples[0])["bivariate_view"]["gate_name"],
        "Population one"
    );
}

#[test]
fn logicle_axis_setting_roundtrips_and_invalid_unused_axis_is_rejected() {
    let mut s = fixture();
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let transform = json!({"type":"logicle","t":262144.,"m":4.5,"w":0.5,"a":0.});
    let mut saved = view();
    saved["axes"]["FL1-H"] = json!({"transform":transform,"range":[-100.,100000.],"logicle_setting":{"transform":transform}});
    save(&mut s, &o, saved.clone());
    let wire = project(&s);
    let mut restored = Session::default();
    restored.import_project(&wire.to_string()).unwrap();
    assert_eq!(project(&restored), wire);
    assert_eq!(
        open(&mut restored, &id)["view"]["axes"]["FL1-H"],
        saved["axes"]["FL1-H"]
    );
    let before = snapshot(&s);
    let mut bad = saved["axes"].clone();
    bad["Unused-H"] = axis(0., None);
    assert!(s
        .dispatch("preview_bivariate_draft", preview(&o, bad))
        .is_err());
    assert_eq!(snapshot(&s), before);
}

#[test]
fn empty_population_and_zero_event_budget_use_fixed_acquisition_defaults() {
    for zero_budget in [false, true] {
        let mut s = fixture();
        let id = s.active_id.clone().unwrap();
        // Asinh workspace axes are not qualifying source axes for fluorescence;
        // no workspace plot refers to scatter or time.
        s.samples[0].plots[0].settings.x_transform = Transform::Asinh { cofactor: 5. };
        s.samples[0].plots[0].settings.y_transform = Transform::Asinh { cofactor: 5. };
        s.samples[0].sync_active_plot_aliases();
        let request = if zero_budget {
            call(
                &mut s,
                "set_bivariate_settings",
                json!({"is_height":true,"show_matrix":true,"hide_af":true,"max_events":0,"quick":false,"plot_type":"density","layout":"all","live":true,"zoom":0.5}),
            );
            json!({"sample_id":id})
        } else {
            s.samples[0].gates.push(Gate {
                id: "empty-gate".into(),
                name: "Empty population".into(),
                parent_id: None,
                definition: GateDefinition::Geometry(GeometricGate {
                    shape: Shape::Range {
                        min: 10000.,
                        max: 20000.,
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
            json!({"sample_id":id,"gate_override":{"name":"Empty population"}})
        };
        let before = snapshot(&s);
        let opened = call(&mut s, "open_bivariate_draft", request);
        assert_eq!(snapshot(&s), before);
        for name in ["FL1-H", "FL1-A", "FL2-H", "FL2-A"] {
            let axis = &opened["view"]["axes"][name];
            assert_eq!(axis["transform"]["type"], "logicle");
            assert_eq!(axis["range"], json!([10., 16_777_216.]));
            assert_eq!(axis["logicle_setting"]["source"]["below_zero"], 0.);
            assert_eq!(axis["logicle_setting"]["source"]["range"], 16_777_216.);
        }
        for name in ["FSC-A", "Time"] {
            assert_eq!(opened["view"]["axes"][name]["transform"]["type"], "linear");
            assert_eq!(
                opened["view"]["axes"][name]["range"],
                json!([0., 16_777_216.])
            );
        }
    }
}

#[test]
fn saved_gate_on_disabled_spectral_output_reopens_as_all_without_rewriting_memory() {
    let mut s = fixture();
    let donor = s.active_id.clone().unwrap();
    let ch = |name: &str| json!({"name":name,"label":name,"range":262144.});
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.1],[0.2,1.]],"method":"ls","source_channels":[ch("X-H"),ch("Y-H")]}),
    );
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Unavailable saved gate","detectors":["FL1-H","FL1-A"],"sources":[{"source_name":"X-H","donor_id":donor,"role":"dye"},{"source_name":"Y-H","donor_id":donor,"role":"dye"}],"members":[{"sample_id":donor,"own_sources":["X-H","Y-H"]}],"solver":{"method":"ls"}}),
    );
    let mut raw = s.samples[0].original.clone();
    raw.name = "independent view target".into();
    s.add_dataset(raw).unwrap();
    let target = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":donor,"target_ids":[target],"mode":"copy","scope":"all"}),
    );
    let plot = s.samples[1].active_plot_id.clone().unwrap();
    call(
        &mut s,
        "set_plot",
        json!({"plot_id":plot,"settings":{"x":6,"y":7,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}}),
    );
    call(
        &mut s,
        "add_gate",
        json!({"plot_id":plot,"name":"Dependent X population","shape":{"type":"range","min":-1000.,"max":1000.}}),
    );
    let gate_id = s.samples[1].gates.last().unwrap().id.clone();
    let o = open(&mut s, &target);
    let saved = json!({"gate_name":"Dependent X population","axes":{"X-H":axis(5.,Some([-100.,100.])),"Y-H":axis(7.,Some([-100.,1000.]))}});
    save(&mut s, &o, saved.clone());
    call(
        &mut s,
        "apply_copied_references",
        json!({"sample_id":target,"active_owner":null,"disabled_sources":["X-H"],"selections":[]}),
    );
    let t = &s.samples[1];
    let gi = t.gates.iter().position(|g| g.id == gate_id).unwrap();
    assert!(
        t.masks().unwrap()[gi].as_slice().is_err(),
        "fixture must produce a genuinely unavailable gate"
    );
    let before = snapshot(&s);
    let reopened = open(&mut s, &target);
    assert!(reopened["view"]["gate_name"].is_null());
    assert_eq!(json!(s.samples[1])["bivariate_view"], saved);
    assert_eq!(snapshot(&s), before);
    assert_eq!(reopened["view"]["axes"]["X-H"], saved["axes"]["X-H"]);
    let wire = project(&s);
    let mut restored = Session::default();
    restored.import_project(&wire.to_string()).unwrap();
    let before = snapshot(&restored);
    assert!(open(&mut restored, &target)["view"]["gate_name"].is_null());
    assert_eq!(snapshot(&restored), before);
}
