//! Create-selected is an atomic bridge from a transient draft to persistent plots.
//! Numerical oracles use explicit 2x2 inverses, independently of product solvers.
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
        range: 262144.,
    }
}
fn data(name: &str, n: usize) -> Dataset {
    Dataset {
        name: name.into(),
        channels: ["FL1-A", "FL2-A", "FSC-A", "Time"].map(ch).to_vec(),
        columns: vec![
            (0..n).map(|i| 10. + i as f32).collect(),
            (0..n).map(|i| 30. + (i % 7) as f32).collect(),
            vec![100.; n],
            (0..n).map(|i| i as f32).collect(),
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, c: &str, p: Value) -> Value {
    s.dispatch(c, p).unwrap_or_else(|e| panic!("{c}: {e}"))
}
fn fixture(spectral: bool) -> Session {
    let mut s = Session::default();
    s.add_dataset(data("create selected", 211)).unwrap();
    let mut m = json!({"channels":[0,1],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"});
    if spectral {
        m["method"] = json!("ls");
        m["source_channels"] = json!([ch("X-A"), ch("Y-A")]);
        m["residual_matrix"] = json!([[1., -0.1], [0.2, 1.]]);
    }
    call(&mut s, "compensate", m);
    s
}
fn open(s: &mut Session, id: &str) -> Value {
    call(s, "open_bivariate_draft", json!({"sample_id":id}))
}
fn request(o: &Value, panels: Value) -> Value {
    json!({"sample_id":o["sample_id"],"base":o["base"],"matrix":o["matrix"],"gate_id":null,"panels":panels,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"kind":"scatter"})
}
fn snapshot(s: &Session) -> Value {
    json!({"session":s,"comp_past":format!("{:?}",s.compensation_history),"comp_future":format!("{:?}",s.compensation_future),"edit_past":format!("{:?}",s.edit_history),"edit_future":format!("{:?}",s.edit_future),"window_past":s.edit_window_history,"window_future":s.edit_window_future,"sequence":s.edit_sequence})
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
fn inverse(x: f64, y: f64, a: f64, b: f64) -> [f64; 2] {
    [(x - a * y) / (1. - a * b), (y - b * x) / (1. - a * b)]
}
fn close(actual: f32, expected: f64) {
    assert!(
        (actual as f64 - expected).abs() < 3e-5 * expected.abs().max(1.),
        "{actual} != {expected}"
    );
}
fn gate(s: &mut Session) {
    s.samples[0].gates.push(Gate {
        id: "accepted-y".into(),
        name: "Y population".into(),
        parent_id: None,
        definition: GateDefinition::Geometry(GeometricGate {
            shape: Shape::Range { min: 0., max: 20. },
            x: 1,
            y: 1,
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
fn create_batch_applies_matrix_preserves_ranges_and_has_separate_single_edit_undo() {
    let mut s = fixture(false);
    // Independent preview viewports are retained when global sync is disabled.
    // Enabled creation ordering and peer mutations have separate sync tests.
    s.emission_axis_preferences.reuse_across_populations = false;
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let initial = s.samples[0].plots.clone();
    let baseline = s.samples[0].compensation_state.clone();
    let raw = bits(&s);
    let (history, comp) = (s.edit_history.len(), s.compensation_history.len());
    let mut req = request(
        &o,
        json!([{"x":0,"y":1,"axis_ranges":{"x":[-50.,300.],"y":[-100.,100.]}},{"x":2,"y":0,"axis_ranges":{"x":[0.,200.],"y":null}}]),
    );
    req["matrix"] = json!([[1., 0.1], [0.4, 1.]]);
    req["x_transform"] = json!({"type":"asinh","cofactor":7.});
    req["kind"] = json!("density");
    call(&mut s, "create_bivariate_plots", req);
    assert_eq!(s.edit_history.len(), history + 1);
    assert_eq!(s.compensation_history.len(), comp + 1);
    assert_eq!(s.samples[0].plots.len(), initial.len() + 2);
    let created = &s.samples[0].plots[initial.len()..];
    assert_eq!(created[0].name, "Plot 2");
    assert_eq!(created[1].name, "Plot 3");
    assert_eq!(created[0].axis_ranges.x, Some([-50., 300.]));
    assert_eq!(created[0].axis_ranges.y, Some([-100., 100.]));
    assert_eq!(created[1].axis_ranges.x, Some([0., 200.]));
    assert_eq!(created[1].axis_ranges.y, None);
    for p in created {
        assert_eq!(p.kind, "density");
        assert_eq!(p.settings.max_points, 20_000);
        assert_eq!(p.settings.x_transform, Transform::Asinh { cofactor: 7. });
        assert!(p.visible);
    }
    assert!(created
        .iter()
        .any(|p| Some(&p.id) == s.samples[0].active_plot_id.as_ref()));
    for e in 0..211 {
        let c = &s.samples[0].original.columns;
        let v = inverse(c[0][e] as f64, c[1][e] as f64, 0.1, 0.4);
        close(s.samples[0].data().columns[0][e], v[0]);
        close(s.samples[0].data().columns[1][e], v[1]);
    }
    let model = s.samples[0].compensation_state.clone();
    let plots = s.samples[0].plots.clone();
    call(&mut s, "undo_edit", json!({}));
    assert_eq!(s.samples[0].plots, initial);
    assert_eq!(s.samples[0].compensation_state, model);
    assert_eq!(s.compensation_history.len(), comp + 1);
    call(&mut s, "redo_edit", json!({}));
    assert_eq!(s.samples[0].plots, plots);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.samples[0].compensation_state, baseline);
    assert_eq!(s.samples[0].plots, plots);
    call(&mut s, "redo_compensation", json!({}));
    let mut saved = Session::default();
    saved.import_project(&s.export_project().unwrap()).unwrap();
    assert_eq!(saved.samples[0].plots, s.samples[0].plots);
    assert_eq!(saved.samples[0].compensation_state, model);
    assert_eq!(bits(&saved), raw);
    assert_eq!(bits(&s), raw);
}

#[test]
fn gate_is_persisted_and_recomputed_over_all_events_after_apply_not_preview_tail() {
    let mut s = fixture(false);
    gate(&mut s);
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let mut req = request(&o, json!([{"x":0,"y":1}]));
    req["matrix"] = json!([[1., 0.1], [0.1, 1.]]);
    req["gate_id"] = json!("accepted-y");
    // Preview intentionally consumes only the last two events of the old gate.
    let preview = call(
        &mut s,
        "preview_bivariate_draft",
        json!({"sample_id":id,"base":o["base"],"matrix":req["matrix"],"mode":"editing","gate_id":"accepted-y","panels":[{"x":0,"y":1}],"max_events":2,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"}}),
    );
    assert_eq!(preview["preview_events"], 2);
    let v = call(&mut s, "create_bivariate_plots", req);
    let new = s.samples[0].plots.last().unwrap();
    assert_eq!(new.population_gate_id.as_deref(), Some("accepted-y"));
    let expected: Vec<usize> = (0..211)
        .filter(|&i| {
            let c = &s.samples[0].original.columns;
            let y = inverse(c[0][i] as f64, c[1][i] as f64, 0.1, 0.1)[1] as f32;
            (0. ..=20.).contains(&y)
        })
        .collect();
    assert!(expected.len() > 2);
    assert_ne!(preview["population_total"], json!(expected.len()));
    let plotted = v["plot_views"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == new.id)
        .unwrap();
    assert_eq!(plotted["data"]["population_total"], expected.len());
    assert_eq!(plotted["data"]["indices"], json!(expected));
}

#[test]
fn no_op_matrix_creates_plots_without_compensation_history_and_selects_named_target() {
    let mut s = fixture(false);
    let id = s.active_id.clone().unwrap();
    s.add_dataset(data("other active", 17)).unwrap();
    let unrelated = serde_json::to_value(&s.samples[1]).unwrap();
    let o = open(&mut s, &id);
    let comp = s.compensation_history.len();
    call(
        &mut s,
        "create_bivariate_plots",
        request(&o, json!([{"x":0,"y":1},{"x":1,"y":0}])),
    );
    assert_eq!(s.active_id.as_deref(), Some(id.as_str()));
    assert_eq!(s.compensation_history.len(), comp);
    assert_eq!(s.samples[0].plots.len(), 3);
    assert_eq!(serde_json::to_value(&s.samples[1]).unwrap(), unrelated);
}

#[test]
fn invalid_metadata_never_applies_valid_working_matrix_or_consumes_ids() {
    let mut s = fixture(false);
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let mut req = request(&o, json!([{"x":0,"y":1}]));
    req["matrix"] = json!([[1., 0.1], [0.4, 1.]]);
    let before = snapshot(&s);
    for (key, value) in [
        ("panels", json!([])),
        ("panels", json!([{"x":0,"y":0}])),
        ("panels", json!([{"x":0,"y":1},{"x":0,"y":1}])),
        ("panels", json!([{"x":0,"y":1},{"x":99,"y":1}])),
        (
            "panels",
            json!([{"x":0,"y":1},{"x":1,"y":0,"axis_ranges":{"x":[5.,5.]}}]),
        ),
        ("panels", json!(vec![json!({"x":0,"y":1}); 257])),
        ("kind", json!("histogram")),
        ("gate_id", json!("missing")),
        ("x_transform", json!({"type":"asinh","cofactor":0.})),
    ] {
        let mut bad = req.clone();
        bad[key] = value;
        assert!(
            s.dispatch("create_bivariate_plots", bad).is_err(),
            "accepted invalid {key}"
        );
        assert_eq!(snapshot(&s), before, "changed state for invalid {key}");
    }
}

#[test]
fn stale_and_singular_requests_are_atomic_including_nonactive_selection() {
    let mut s = fixture(false);
    let id = s.active_id.clone().unwrap();
    let old = open(&mut s, &id);
    call(
        &mut s,
        "quick_compensate",
        json!({"source":0,"target":1,"percent":35.}),
    );
    let current = open(&mut s, &id);
    s.add_dataset(data("other", 5)).unwrap();
    let before = snapshot(&s);
    assert!(s
        .dispatch(
            "create_bivariate_plots",
            request(&old, json!([{"x":0,"y":1}]))
        )
        .is_err());
    assert_eq!(snapshot(&s), before);
    let mut req = request(&current, json!([{"x":0,"y":1}]));
    req["matrix"] = json!([[1., 1.], [1., 1.]]);
    assert!(s.dispatch("create_bivariate_plots", req).is_err());
    assert_eq!(snapshot(&s), before);
}

#[test]
fn spectral_creation_keeps_references_and_uses_only_unmixed_display_axes() {
    let mut s = fixture(true);
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let reference = s.samples[0].compensation_state.clone().unwrap();
    let before = snapshot(&s);
    let mut req = request(&o, json!([{"x":0,"y":5}]));
    req["matrix"] = json!([[1., -0.2], [-0.3, 1.]]);
    assert!(s.dispatch("create_bivariate_plots", req.clone()).is_err());
    assert_eq!(snapshot(&s), before);
    req["panels"] = json!([{"x":4,"y":5}]);
    call(&mut s, "create_bivariate_plots", req);
    let mut expected = reference;
    expected.residual_matrix = Some(vec![vec![1., -0.2], vec![-0.3, 1.]]);
    assert_eq!(s.samples[0].compensation_state, Some(expected));
    for e in 0..211 {
        let raw = &s.samples[0].original.columns;
        let u = inverse(raw[0][e] as f64, raw[1][e] as f64, 0.1, 0.2).map(|v| v as f32 as f64);
        let v = inverse(u[0], u[1], -0.2, -0.3);
        close(s.samples[0].data().columns[4][e], v[0]);
        close(s.samples[0].data().columns[5][e], v[1]);
    }
}

#[test]
fn compensation_control_create_propagates_linked_sample_in_one_transaction() {
    let mut s = fixture(false);
    let source = s.active_id.clone().unwrap();
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":source}),
    );
    s.add_dataset(data("linked", 211)).unwrap();
    let target = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":source,"target_ids":[target],"mode":"link"}),
    );
    let o = open(&mut s, &source);
    let n = s.compensation_history.len();
    let target_plots = s.samples[1].plots.clone();
    let mut req = request(&o, json!([{"x":0,"y":1}]));
    req["matrix"] = json!([[1., 0.1], [0.4, 1.]]);
    call(&mut s, "create_bivariate_plots", req);
    assert_eq!(s.compensation_history.len(), n + 1);
    assert_eq!(s.samples[0].data().columns, s.samples[1].data().columns);
    assert_eq!(s.samples[1].plots, target_plots);
    assert_eq!(
        s.samples[1].compensation_source_id.as_deref(),
        Some(source.as_str())
    );
    call(&mut s, "undo_edit", json!({}));
    assert_eq!(s.samples[0].data().columns, s.samples[1].data().columns);
    call(&mut s, "undo_compensation", json!({}));
    close(s.samples[1].data().columns[1][0], (30. - 0.2 * 10.) / 0.98);
}

#[test]
fn project_plot_capacity_failure_does_not_partially_create_or_apply() {
    let mut s = fixture(false);
    let id = s.active_id.clone().unwrap();
    let template = s.samples[0].plots[0].clone();
    for i in 1..255 {
        let mut p = template.clone();
        p.id = format!("existing-{i}");
        p.name = format!("Plot {}", i + 1);
        p.order = i;
        s.samples[0].plots.push(p);
    }
    let o = open(&mut s, &id);
    let before = snapshot(&s);
    let mut req = request(&o, json!([{"x":0,"y":1},{"x":1,"y":0}]));
    req["matrix"] = json!([[1., 0.1], [0.4, 1.]]);
    assert!(s.dispatch("create_bivariate_plots", req).is_err());
    assert_eq!(snapshot(&s), before);
    call(
        &mut s,
        "create_bivariate_plots",
        request(&o, json!([{"x":0,"y":1}])),
    );
    assert_eq!(s.samples[0].plots.len(), 256);
}

#[test]
fn unique_plot_names_skip_existing_names_even_when_numbering_is_sparse() {
    let mut s = fixture(false);
    s.samples[0].plots[0].name = "Plot 3".into();
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    call(
        &mut s,
        "create_bivariate_plots",
        request(&o, json!([{"x":0,"y":1},{"x":1,"y":0},{"x":2,"y":0}])),
    );
    let names = s.samples[0]
        .plots
        .iter()
        .map(|p| p.name.as_str())
        .collect::<std::collections::HashSet<_>>();
    assert_eq!(names.len(), 4);
    assert!(names.contains("Plot 3"));
    assert!(s.samples[0]
        .plots
        .iter()
        .all(|p| p.name.starts_with("Plot ")));
}

#[test]
fn full_apply_overflow_outside_preview_tail_rejects_without_partial_create() {
    let mut s = Session::default();
    let mut d = data("overflow outside tail", 20);
    d.columns[0][0] = f32::MAX;
    d.columns[1][0] = -f32::MAX;
    s.add_dataset(d).unwrap();
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let matrix = json!([[1., 0.1], [0.2, 1.]]);
    call(
        &mut s,
        "preview_bivariate_draft",
        json!({"sample_id":id,"base":o["base"],"matrix":matrix,"mode":"editing","gate_id":null,"panels":[{"x":0,"y":1}],"max_events":2,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"}}),
    );
    let before = snapshot(&s);
    let mut req = request(&o, json!([{"x":0,"y":1}]));
    req["matrix"] = matrix;
    assert!(s.dispatch("create_bivariate_plots", req).is_err());
    assert_eq!(snapshot(&s), before);
}

#[test]
fn owned_spectral_create_propagates_auto_preserves_manual_and_rejects_unowned_edits() {
    let mut s = fixture(true);
    let mut ids = vec![s.active_id.clone().unwrap()];
    let model = serde_json::to_value(s.samples[0].compensation_state.as_ref().unwrap()).unwrap();
    for name in ["Y donor", "auto recipient", "manual recipient"] {
        s.add_dataset(data(name, 211)).unwrap();
        ids.push(s.active_id.clone().unwrap());
        call(&mut s, "compensate", model.clone());
    }
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Create fanout","detectors":["FL1-A","FL2-A"],"sources":[{"source_name":"X-A","donor_id":ids[0],"role":"dye"},{"source_name":"Y-A","donor_id":ids[1],"role":"dye"}],"members":[{"sample_id":ids[0],"own_sources":["X-A"]},{"sample_id":ids[1],"own_sources":["Y-A"]},{"sample_id":ids[2],"own_sources":[]},{"sample_id":ids[3],"own_sources":[],"auto_update":false}],"solver":{"method":"ls"}}),
    );
    let manual = s.samples[3].compensation_state.clone();
    let manual_data = s.samples[3].data().columns.clone();
    let raw = bits(&s);
    let o = open(&mut s, &ids[0]);
    let before = snapshot(&s);
    let mut forbidden = request(&o, json!([{"x":4,"y":5}]));
    forbidden["matrix"][0][1] = json!(0.7);
    assert!(s.dispatch("create_bivariate_plots", forbidden).is_err());
    assert_eq!(snapshot(&s), before);
    let mut req = request(&o, json!([{"x":4,"y":5}]));
    req["matrix"][1][0] = json!(-0.3);
    let n = s.compensation_history.len();
    call(&mut s, "create_bivariate_plots", req);
    assert_eq!(s.compensation_history.len(), n + 1);
    assert_eq!(s.samples[3].compensation_state, manual);
    assert_eq!(s.samples[3].data().columns, manual_data);
    assert_eq!(
        s.samples[3]
            .spectral_control
            .as_ref()
            .unwrap()
            .pending_model
            .as_ref()
            .unwrap()
            .residual_matrix
            .as_ref()
            .unwrap()[1][0],
        -0.3
    );
    assert_eq!(
        s.samples[2]
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix
            .as_ref()
            .unwrap()[1][0],
        -0.3
    );
    assert_eq!(s.samples[2].plots.len(), 1);
    for e in 0..211 {
        let c = &s.samples[2].original.columns;
        let u = inverse(c[0][e] as f64, c[1][e] as f64, 0.1, 0.2).map(|v| v as f32 as f64);
        let v = inverse(u[0], u[1], -0.1, -0.3);
        close(s.samples[2].data().columns[4][e], v[0]);
        close(s.samples[2].data().columns[5][e], v[1]);
    }
    assert_eq!(bits(&s), raw);
    call(&mut s, "undo_edit", json!({}));
    assert_eq!(s.samples[0].plots.len(), 1);
    assert_eq!(
        s.samples[2]
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix
            .as_ref()
            .unwrap()[1][0],
        -0.3
    );
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(
        s.samples[2]
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix
            .as_ref()
            .unwrap()[1][0],
        0.2
    );
    let mut restored = Session::default();
    restored
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(bits(&restored), raw);
}

#[test]
fn matrix_creates_mixed_diagonal_panels_in_one_reversible_edit() {
    for spectral in [false, true] {
        let mut s = fixture(spectral);
        s.emission_axis_preferences.reuse_across_populations = false;
        let id = s.active_id.clone().unwrap();
        let o = open(&mut s, &id);
        let raw = bits(&s);
        let n = s.samples[0].plots.len();
        let (x, y) = if spectral { (4, 5) } else { (0, 1) };
        let mut req = request(
            &o,
            json!([
                {"x":x,"y":x,"axis_ranges":{"x":[-10.,1000.]}},
                {"x":x,"y":y},{"x":y,"y":x},{"x":y,"y":y}
            ]),
        );
        req["diagonal_histograms"] = json!(true);
        req["kind"] = json!("density");
        req["y_transform"] = json!({"type":"asinh","cofactor":5.});
        let before = snapshot(&s);
        for bad in [
            json!({"x":x,"y":x}),
            json!({"x":y,"y":y,"axis_ranges":{"y":[0.,1.]}}),
        ] {
            let mut invalid = req.clone();
            invalid["panels"][3] = bad;
            assert!(s.dispatch("create_bivariate_plots", invalid).is_err());
            assert_eq!(snapshot(&s), before);
        }
        call(&mut s, "create_bivariate_plots", req);
        let added = &s.samples[0].plots[n..];
        assert_eq!(added.len(), 4);
        assert_eq!(added[0].axis_ranges.x, Some([-10., 1000.]));
        for (i, plot) in added.iter().enumerate() {
            if i == 0 || i == 3 {
                assert_eq!(plot.kind, "histogram");
                assert_eq!(plot.axis_ranges.y, None);
                assert!(matches!(plot.settings.y_transform, Transform::Linear));
            } else {
                assert_eq!(plot.kind, "density");
                assert!(matches!(plot.settings.y_transform, Transform::Asinh { .. }));
            }
        }
        call(&mut s, "undo_edit", json!({}));
        assert_eq!(s.samples[0].plots.len(), n);
        call(&mut s, "redo_edit", json!({}));
        assert_eq!(s.samples[0].plots.len(), n + 4);
        assert_eq!(bits(&s), raw);
    }
}

#[test]
fn diagonal_sync_shares_signal_range_but_not_counts() {
    let mut s = fixture(false);
    assert!(s.emission_axis_preferences.reuse_across_populations);
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let mut req = request(
        &o,
        json!([
            {"x":0,"y":0},
            {"x":1,"y":0,"axis_ranges":{"x":[-20.,250.],"y":[-50.,300.]}},
            {"x":1,"y":1,"axis_ranges":{"x":[-30.,200.]}}
        ]),
    );
    req["diagonal_histograms"] = json!(true);
    call(&mut s, "create_bivariate_plots", req);
    let p = &s.samples[0].plots;
    assert_eq!(p[1].axis_ranges.x, Some([-50., 300.]));
    assert_eq!(p[1].axis_ranges.y, None);
    assert_eq!(p[2].axis_ranges.x, Some([-30., 200.]));
    assert_eq!(p[2].axis_ranges.y, Some([-50., 300.]));
    assert_eq!(p[3].axis_ranges.y, None);
}

fn grid_open(s: &mut Session) -> Value {
    let id = s.active_id.clone().unwrap();
    let o = call(
        s,
        "open_bivariate_draft",
        json!({"sample_id":id,"plots_only":true,"lazy_axes":true}),
    );
    assert_eq!(o["matrix"], json!([]));
    assert_eq!(o["editable"], json!([]));
    assert!(o["axes"]
        .as_array()
        .unwrap()
        .iter()
        .all(|a| a["matrix_index"].is_null()));
    o
}

fn grid_preview(o: &Value) -> Value {
    json!({"sample_id":o["sample_id"],"base":o["base"],"matrix":[],"plots_only":true,
        "mode":"pre_editing","gate_id":null,"panels":[{"x":0,"y":1}],"max_events":2,
        "x_transform":{"type":"linear"},"y_transform":{"type":"linear"}})
}

#[test]
fn plot_only_opens_scatter_without_fluorescence_and_undoes_one_batch() {
    let mut s = Session::default();
    let mut input = data("scatter only", 25);
    input.channels = ["FSC-A", "SSC-A", "FSC-H", "Time"].map(ch).into();
    s.add_dataset(input).unwrap();
    let id = s.samples[0].id.clone();
    assert!(s
        .dispatch("open_bivariate_draft", json!({"sample_id":id}))
        .is_err());
    let before = snapshot(&s);
    let o = grid_open(&mut s);
    let mut preview = grid_preview(&o);
    preview["resolve_axes"] = json!(true);
    preview["initialize_axes"] = json!([0, 1]);
    let plotted = call(&mut s, "preview_bivariate_draft", preview);
    assert_eq!(plotted["panels"][0]["data"]["indices"], json!([23, 24]));
    assert_eq!(before, snapshot(&s));
    let mut r = request(&o, json!([{"x":0,"y":0},{"x":1,"y":0}]));
    r["plots_only"] = json!(true);
    r["diagonal_histograms"] = json!(true);
    r["view"] = json!({"gate_name":null,"axes":plotted["axis_views"]});
    let n = s.samples[0].plots.len();
    call(&mut s, "create_bivariate_plots", r);
    let sample = &s.samples[0];
    assert_eq!(sample.plots.len(), n + 2);
    assert_eq!(sample.plots[n].kind, "histogram");
    assert_eq!(sample.plots[n + 1].settings.x, 1);
    assert_eq!(sample.plots[n + 1].settings.y, 0);
    assert_eq!(sample.plots[n + 1].settings.max_points, 20_000);
    assert!(
        sample.compensation_state.is_none()
            && sample.working.is_none()
            && sample.bivariate_view.is_none()
    );
    call(&mut s, "undo_edit", json!({}));
    assert_eq!(s.samples[0].plots.len(), n);
    call(&mut s, "redo_edit", json!({}));
    assert_eq!(s.samples[0].plots.len(), n + 2);
    assert!(s.compensation_history.is_empty());
}

#[test]
fn plot_only_preview_uses_working_after_gain_and_rejects_stale_or_editable_requests() {
    let mut s = fixture(false);
    let old = grid_open(&mut s);
    call(
        &mut s,
        "set_post_gain",
        json!({"sample_id":old["sample_id"],
        "channels":["FL1-A","FL2-A","FSC-A","Time"],"gains":[2.,1.,1.,1.],"expected":null}),
    );
    let o = grid_open(&mut s);
    let mut preview = grid_preview(&o);
    let before = snapshot(&s);
    assert!(s
        .dispatch("preview_bivariate_draft", grid_preview(&old))
        .is_err());
    let plotted = call(&mut s, "preview_bivariate_draft", preview.clone());
    close(
        plotted["panels"][0]["data"]["points"][0][0]
            .as_f64()
            .unwrap() as f32,
        s.samples[0].data().columns[0][209] as f64,
    );
    preview["mode"] = json!("blank");
    let raw = call(&mut s, "preview_bivariate_draft", preview.clone());
    assert_eq!(raw["panels"][0]["data"]["points"][0][0], json!(219.));
    preview["mode"] = json!("editing");
    assert!(s.dispatch("preview_bivariate_draft", preview).is_err());
    let mut r = request(&o, json!([{"x":0,"y":1}]));
    r["plots_only"] = json!(true);
    r["matrix"] = json!([[1., 0.2], [0.2, 1.]]);
    assert!(s.dispatch("create_bivariate_plots", r.clone()).is_err());
    r["matrix"] = json!([]);
    r["base"] = old["base"].clone();
    assert!(s.dispatch("create_bivariate_plots", r).is_err());
    assert!(s
        .dispatch(
            "create_bivariate_plots",
            request(&o, json!([{"x":0,"y":1}]))
        )
        .is_err());
    assert_eq!(before, snapshot(&s));
}

#[test]
fn plot_only_creation_never_pushes_axes_or_updates_compensation_even_with_sync_enabled() {
    for spectral in [false, true] {
        let mut s = fixture(spectral);
        assert!(s.emission_axis_preferences.reuse_across_populations);
        let o = grid_open(&mut s);
        let before = snapshot(&s);
        let original = s.samples[0].plots.clone();
        let mut r = request(
            &o,
            json!([{"x":0,"y":1,"axis_ranges":{"x":[-70.,404.],"y":[-30.,333.]}}]),
        );
        r["plots_only"] = json!(true);
        r["x_transform"] = json!({"type":"asinh","cofactor":13.});
        call(&mut s, "create_bivariate_plots", r);
        assert_eq!(&s.samples[0].plots[..original.len()], &original);
        assert_eq!(
            s.samples[0].plots.last().unwrap().axis_ranges.x,
            Some([-70., 404.])
        );
        let after = snapshot(&s);
        for key in [
            "working",
            "compensation_state",
            "gates",
            "bivariate_view",
            "auto_compensation",
        ] {
            assert_eq!(
                after["session"]["samples"][0][key],
                before["session"]["samples"][0][key]
            );
        }
        assert_eq!(after["comp_past"], before["comp_past"]);
        assert_eq!(after["comp_future"], before["comp_future"]);
        call(&mut s, "undo_edit", json!({}));
        assert_eq!(s.samples[0].plots, original);
        assert_eq!(snapshot(&s)["comp_past"], before["comp_past"]);
    }
}

fn same_name_grid(reverse: bool) -> Session {
    let mut s = Session::default();
    s.add_dataset(data("Repeated gate labels", 25)).unwrap();
    gate(&mut s);
    let mut duplicate = s.samples[0].gates[0].clone();
    duplicate.id = "other-y".into();
    for (g, limit) in [(&mut s.samples[0].gates[0], 31.), (&mut duplicate, 35.)] {
        let GateDefinition::Geometry(geo) = &mut g.definition else {
            unreachable!()
        };
        geo.shape = Shape::Range {
            min: 29.5,
            max: limit + 0.5,
        };
    }
    s.samples[0].gates.push(duplicate);
    if reverse {
        s.samples[0].gates.reverse();
    }
    s
}

#[test]
fn plot_only_gate_identity_uses_exact_id_even_when_names_repeat() {
    for reverse in [false, true] {
        for (id, last) in [("other-y", 5), ("accepted-y", 1)] {
            let mut s = same_name_grid(reverse);
            let o = grid_open(&mut s);
            let before = snapshot(&s);
            let mut preview = grid_preview(&o);
            preview["gate_id"] = json!(id);
            preview["resolve_axes"] = json!(true);
            preview["initialize_axes"] = json!([0, 1]);
            let plotted = call(&mut s, "preview_bivariate_draft", preview);
            let expected: Vec<_> = (0..25).filter(|i| i % 7 <= last).collect();
            assert_eq!(plotted["population_total"], expected.len());
            assert_eq!(
                plotted["panels"][0]["data"]["indices"],
                json!(&expected[expected.len() - 2..])
            );
            assert_eq!(snapshot(&s), before);
            let mut r = request(&o, json!([{"x":0,"y":0},{"x":0,"y":1}]));
            r["plots_only"] = json!(true);
            r["diagonal_histograms"] = json!(true);
            r["gate_id"] = json!(id);
            r["view"] = json!({"gate_name":"Y population","axes":plotted["axis_views"]});
            let prior = s.samples[0].plots.clone();
            let output = call(&mut s, "create_bivariate_plots", r);
            assert_eq!(o["create_by_gate_id"], true);
            let all = s.samples[0].plots.clone();
            assert_eq!(all.len(), prior.len() + 2);
            for p in &all[prior.len()..] {
                assert_eq!(p.population_gate_id.as_deref(), Some(id));
                let view = output["plot_views"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|q| q["id"] == p.id)
                    .unwrap();
                assert_eq!(view["data"]["population_total"], expected.len());
                if p.kind == "scatter" {
                    assert_eq!(view["data"]["indices"], json!(expected));
                }
            }
            assert!(s.samples[0].bivariate_view.is_none());
            call(&mut s, "undo_edit", json!({}));
            assert_eq!(s.samples[0].plots, prior);
            call(&mut s, "redo_edit", json!({}));
            assert_eq!(s.samples[0].plots, all);
            let mut saved = Session::default();
            saved.import_project(&s.export_project().unwrap()).unwrap();
            assert_eq!(saved.samples[0].plots, all);
            assert_eq!(bits(&s), bits(&saved));
        }
    }
}

#[test]
fn plot_only_gate_identity_rejects_wrong_names_ids_and_stale_grids_atomically() {
    let mut s = same_name_grid(false);
    let o = grid_open(&mut s);
    let mut r = request(&o, json!([{"x":0,"y":1}]));
    r["plots_only"] = json!(true);
    for (id, name) in [
        (Some("other-y"), Some("Not the selected gate")),
        (Some("other-y"), None),
        (Some("missing"), Some("Y population")),
        (None, Some("Y population")),
        (None, Some("no such label")),
    ] {
        let before = snapshot(&s);
        r["gate_id"] = json!(id);
        r["view"] = json!({"gate_name":name,"axes":{}});
        assert!(
            s.dispatch("create_bivariate_plots", r.clone()).is_err(),
            "{id:?} {name:?}"
        );
        assert_eq!(snapshot(&s), before);
    }
    s.samples[0].gates[1].name = "Renamed".into();
    let before = snapshot(&s);
    r["gate_id"] = json!("other-y");
    r["view"] = json!({"gate_name":"Renamed","axes":{}});
    assert!(s
        .dispatch("create_bivariate_plots", r)
        .unwrap_err()
        .contains("stale"));
    assert_eq!(snapshot(&s), before);
}
