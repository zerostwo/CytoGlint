use flow_core::{
    gates::Shape,
    model::{Channel, Dataset},
    numerics::Transform,
    session::Session,
};
use serde_json::{json, Value};

fn setup(control: bool) -> Session {
    let mut s = Session::default();
    s.add_dataset(Dataset {
        name: "control refresh".into(),
        channels: ["FL1-A", "FL2-A"]
            .map(|n| Channel {
                name: n.into(),
                label: n.into(),
                range: 100_000.,
            })
            .into(),
        columns: vec![vec![100., 200., 300., 400.], vec![10., 20., 30., 40.]],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    })
    .unwrap();
    s.dispatch(
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":false}),
    )
    .unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":0,"target":1,"percent":0}),
    )
    .unwrap();
    if control {
        s.dispatch("set_compensation_control", json!({"source_id":s.active_id}))
            .unwrap();
    }
    let id = s.samples[0].plots[0].id.clone();
    s.dispatch(
        "set_plot",
        json!({"plot_id":id,"settings":{
        "x":0,"y":1,"x_transform":{"type":"linear"},
        "y_transform":{"type":"logicle","t":100000.,"m":5.,"w":0.5,"a":0.},"max_points":100
    },"axis_ranges":{"x":[0.,500.],"y":[-250.,500.]}}),
    )
    .unwrap();
    let settings = s.samples[0].plots[0].settings.clone();
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":id,"settings":settings,
        "logicle":{"axis":"y","mode":"below_zero","magnitude":200.}}),
    )
    .unwrap();
    s
}
fn quick(s: &mut Session, percent: f64) {
    s.dispatch(
        "quick_compensate",
        json!({"source":0,"target":1,"percent":percent}),
    )
    .unwrap();
}
fn encode<T: serde::Serialize>(v: &T) -> Value {
    serde_json::to_value(v).unwrap()
}
fn add_rectangle(s: &mut Session) {
    let p = &s.samples[0].plots[0];
    s.dispatch(
        "add_gate",
        json!({"plot_id":p.id,"name":"raw interval","shape":{
            "type":"rectangle","x_min":0.,"x_max":500.,
            "y_min":p.settings.y_transform.forward(-40.).unwrap(),
            "y_max":p.settings.y_transform.forward(-10.).unwrap()
        }}),
    )
    .unwrap();
}

#[test]
fn shared_change_refreshes_control_and_preserves_recipient_manual_axes() {
    let mut s = setup(true);
    add_rectangle(&mut s);
    let donor = s.active_id.clone().unwrap();
    s.add_dataset(s.samples[0].original.clone()).unwrap();
    let recipient = s.active_id.clone().unwrap();
    let ordinary = s.samples[1].plots.clone();
    s.dispatch(
        "share_compensation",
        json!({"source_id":donor,"target_ids":[recipient],"mode":"link"}),
    )
    .unwrap();
    s.dispatch("select_sample", json!({"id":donor})).unwrap();
    let raw = encode(&s.samples.iter().map(|s| &s.original).collect::<Vec<_>>());
    let old_t = s.samples[0].plots[0].settings.y_transform.clone();
    quick(&mut s, 25.);
    assert_eq!(s.samples[0].data().columns[1], [-15., -30., -45., -60.]);
    assert_eq!(s.samples[1].data().columns[1], [-15., -30., -45., -60.]);
    assert_eq!(encode(&s.samples[1].plots), encode(&ordinary));
    let p = &s.samples[0].plots[0];
    assert_ne!(p.settings.y_transform, old_t);
    assert_eq!(p.axis_ranges.y, Some([-120., 500.]));
    assert!(!p.logicle_settings[&1].expired);
    let g = s.samples[0].gates[0].geometry().unwrap();
    let Shape::Rectangle { y_min, y_max, .. } = g.shape else {
        panic!()
    };
    assert!((g.y_transform.inverse(y_min).unwrap() + 40.).abs() < 1e-8);
    assert!((g.y_transform.inverse(y_max).unwrap() + 10.).abs() < 1e-8);
    assert_eq!(
        s.samples[0].masks().unwrap()[0].as_slice().unwrap(),
        [true, true, false, false]
    );
    assert_eq!(
        encode(&s.samples.iter().map(|s| &s.original).collect::<Vec<_>>()),
        raw
    );
    let saved = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(reopened.export_project().unwrap(), saved);
}

#[test]
fn ordinary_sample_keeps_manual_transform_range_and_geometry() {
    let mut s = setup(false);
    add_rectangle(&mut s);
    let p = encode(&s.samples[0].plots);
    let g = encode(&s.samples[0].gates);
    quick(&mut s, 25.);
    assert_eq!(encode(&s.samples[0].plots), p);
    assert_eq!(encode(&s.samples[0].gates), g);
    assert_eq!(
        s.samples[0].masks().unwrap()[0].as_slice().unwrap(),
        [true, true, false, false]
    );
}

#[test]
fn control_immediate_ellipse_retains_canvas_endpoints_and_automatic_old_maximum() {
    let mut s = setup(true);
    let id = s.samples[0].plots[0].id.clone();
    s.dispatch("set_plot", json!({"plot_id":id,"axis_ranges":null}))
        .unwrap();
    let view = s.dispatch("plot_view", json!({"plot_id":id})).unwrap()["data"].clone();
    let b: Vec<f64> = serde_json::from_value(view["bounds"].clone()).unwrap();
    let t = s.samples[0].plots[0].settings.y_transform.clone();
    let old_max = t.inverse(b[3]).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":id,"name":"ellipse","shape":{
            "type":"ellipse","cx":(b[0]+b[1])*0.5,"cy":(b[2]+b[3])*0.5,
            "rx":(b[1]-b[0])*0.3,"ry":(b[3]-b[2])*0.2,"angle":0.
        }}),
    )
    .unwrap();
    let frame = s.samples[0].gates[0]
        .geometry()
        .unwrap()
        .ellipse_frame
        .clone()
        .unwrap();
    quick(&mut s, 25.);
    let g = s.samples[0].gates[0].geometry().unwrap();
    let after = g.ellipse_frame.as_ref().unwrap();
    for (a, b) in after
        .start
        .iter()
        .chain(&after.end)
        .zip(frame.start.iter().chain(&frame.end))
    {
        assert!((a - b).abs() < 1e-7, "{a} != {b}");
    }
    assert!((after.ratio - frame.ratio).abs() < 1e-10);
    assert_eq!(s.samples[0].plots[0].axis_ranges.y.unwrap()[1], old_max);
    assert_ne!(after.bounds, frame.bounds);
    // Independent all-event canvas membership for this axis-aligned ellipse.
    let cx = (frame.start[0] + frame.end[0]) * 0.5;
    let cy = (frame.start[1] + frame.end[1]) * 0.5;
    let rx = (frame.end[0] - frame.start[0]).abs() * 0.5;
    let ry = rx * frame.ratio;
    let p = &s.samples[0].plots[0];
    let data = s.samples[0].data();
    let expected: Vec<_> = (0..data.events())
        .map(|i| {
            let x = p
                .settings
                .x_transform
                .forward(data.columns[0][i] as f64)
                .unwrap();
            let y = p
                .settings
                .y_transform
                .forward(data.columns[1][i] as f64)
                .unwrap();
            let x = (x - after.bounds[0]) / (after.bounds[1] - after.bounds[0]) * 256.;
            let y = (after.bounds[3] - y) / (after.bounds[3] - after.bounds[2]) * 256.;
            ((x - cx) / rx).powi(2) + ((y - cy) / ry).powi(2) <= 1. + 8. * f64::EPSILON
        })
        .collect();
    assert_eq!(
        s.samples[0].masks().unwrap()[0].as_slice().unwrap(),
        expected
    );
}

#[test]
fn inactive_logicle_invalidation_persists_and_restore_refits() {
    let mut s = setup(true);
    let id = s.samples[0].plots[0].id.clone();
    let mut settings = s.samples[0].plots[0].settings.clone();
    settings.y_transform = Transform::Linear;
    s.dispatch("set_plot_axes", json!({"plot_id":id,"settings":settings}))
        .unwrap();
    quick(&mut s, 25.);
    assert!(s.samples[0].plots[0].logicle_settings[&1].expired);
    let saved = s.export_project().unwrap();
    let mut doc: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(doc["version"], 26);
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(reopened.export_project().unwrap(), saved);
    doc["version"] = json!(25);
    assert!(reopened.import_project(&doc.to_string()).is_err());
    assert_eq!(reopened.export_project().unwrap(), saved);
    let mut settings = reopened.samples[0].plots[0].settings.clone();
    settings.y_transform = Transform::Logicle {
        t: 100000.,
        m: 5.,
        w: 0.5,
        a: 0.,
    };
    reopened
        .dispatch("set_plot_axes", json!({"plot_id":id,"settings":settings}))
        .unwrap();
    assert!(!reopened.samples[0].plots[0].logicle_settings[&1].expired);
    assert_eq!(
        reopened.samples[0].plots[0].axis_ranges.y,
        Some([-120., 500.])
    );
}

#[test]
fn empty_population_retains_invalidation_and_failed_matrix_is_atomic() {
    let mut s = setup(true);
    add_rectangle(&mut s);
    let parent = s.samples[0].gates[0].id.clone();
    let settings = s.samples[0].plots[0].settings.clone();
    s.dispatch(
        "create_plot",
        json!({"settings":settings,"population_gate_id":parent}),
    )
    .unwrap();
    quick(&mut s, 5.); // all values remain positive, outside the negative rectangle
    assert!(s.samples[0].plots[1].logicle_settings[&1].expired);
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    assert!(s
        .dispatch(
            "quick_compensate",
            json!({"source":0,"target":1,"percent":900})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.compensation_history.len(), history);
}

#[test]
fn triangular_change_preserves_unaffected_channel_b_but_coupled_change_refits_both() {
    let mut s = setup(true);
    let id = s.samples[0].plots[0].id.clone();
    let mut settings = s.samples[0].plots[0].settings.clone();
    settings.x_transform = settings.y_transform.clone();
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":id,"settings":settings,
        "logicle":{"axis":"x","mode":"below_zero","magnitude":300.}}),
    )
    .unwrap();
    let original = s.samples[0].plots[0].logicle_settings[&0].clone();
    quick(&mut s, 25.);
    assert_eq!(s.samples[0].plots[0].logicle_settings[&0], original);
    s.dispatch(
        "quick_compensate",
        json!({"source":1,"target":0,"percent":10.}),
    )
    .unwrap();
    assert_ne!(s.samples[0].plots[0].logicle_settings[&0], original);
    // Independent inverse of [[1,.1],[.25,1]], not just the edited input row.
    for i in 0..4 {
        let x = s.samples[0].original.columns[0][i] as f64;
        let y = s.samples[0].original.columns[1][i] as f64;
        assert!((s.samples[0].data().columns[0][i] as f64 - (x - 0.1 * y) / 0.975).abs() < 1e-4);
        assert!((s.samples[0].data().columns[1][i] as f64 - (y - 0.25 * x) / 0.975).abs() < 1e-4);
    }
}

fn spectral_setup() -> Session {
    let mut s = setup(false);
    s.commit_compensation_model(Some(
        serde_json::from_value(json!({
            "channels":[0,1],"matrix":[[1.,0.],[0.,1.]],"method":"ls",
            "source_channels":[{"name":"Dye1-A","label":"Dye 1","range":100000.},
                               {"name":"Dye2-A","label":"Dye 2","range":100000.}]
        }))
        .unwrap(),
    ))
    .unwrap();
    let id = s.samples[0].plots[0].id.clone();
    let mut settings = s.samples[0].plots[0].settings.clone();
    settings.x = 2;
    settings.y = 3;
    s.dispatch(
        "set_plot",
        json!({"plot_id":id,"settings":settings,
        "axis_ranges":{"x":[0.,500.],"y":[-250.,500.]}}),
    )
    .unwrap();
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":id,"settings":settings,
        "logicle":{"axis":"y","mode":"below_zero","magnitude":200.}}),
    )
    .unwrap();
    // Explicit generated-control role fixture, independent of ordinary spectral
    // recipient membership. No reference-fitting result is mocked or asserted.
    let sample = &mut s.samples[0];
    sample.control_gate_groups.push(
        serde_json::from_value(json!({
            "id":"spectral-role","generator_version":"test-role",
            "input":{"sample_id":sample.id,"source_parameter":"FL1-A","purpose":"spectral_stain"},
            "source_parameter":"FL1-A","scatter_channels":null,"plot_ids":[id],
            "main_gate_id":null,"negative_gate_id":null,"positive_gate_id":null,
            "raw_geometry":{"main":null,"negative":null,"positive":null},
            "manual_gate_ids":[],"auto_snap_gate_ids":[],"report":{"fixture":true}
        }))
        .unwrap(),
    );
    s
}
fn spectral_ellipse(s: &mut Session) {
    let p = &s.samples[0].plots[0];
    let t = &p.settings.y_transform;
    let lo = t.forward(-250.).unwrap();
    let hi = t.forward(500.).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":p.id,"name":"spectral ellipse","shape":{
            "type":"ellipse","cx":250.,"cy":(lo+hi)*0.5,"rx":150.,"ry":(hi-lo)*0.2,"angle":0.
        }}),
    )
    .unwrap();
}

#[test]
fn spectral_residual_remaps_ellipse_before_changing_minimum() {
    let mut s = spectral_setup();
    spectral_ellipse(&mut s);
    let old_t = s.samples[0].plots[0].settings.y_transform.clone();
    let frame = s.samples[0].gates[0]
        .geometry()
        .unwrap()
        .ellipse_frame
        .clone()
        .unwrap();
    let raw = encode(&s.samples[0].original);
    s.dispatch(
        "quick_compensate",
        json!({"source":2,"target":3,"percent":25.}),
    )
    .unwrap();
    assert_eq!(s.samples[0].data().columns[3], [-15., -30., -45., -60.]);
    let p = &s.samples[0].plots[0];
    let t = &p.settings.y_transform;
    let intermediate = [t.forward(-250.).unwrap(), t.forward(500.).unwrap()];
    let expected = |point: [f64; 2]| {
        let old_y = frame.bounds[3] - point[1] / 256. * (frame.bounds[3] - frame.bounds[2]);
        let raw_y = old_t.inverse(old_y).unwrap();
        [
            point[0],
            ((intermediate[1] - t.forward(raw_y).unwrap()) / (intermediate[1] - intermediate[0])
                * 256.) as f32 as f64,
        ]
    };
    let after = s.samples[0].gates[0]
        .geometry()
        .unwrap()
        .ellipse_frame
        .as_ref()
        .unwrap();
    for (actual, expected) in [
        (after.start, expected(frame.start)),
        (after.end, expected(frame.end)),
    ] {
        for i in 0..2 {
            assert!(
                (actual[i] - expected[i]).abs() < 1e-5,
                "{actual:?} != {expected:?}"
            );
        }
    }
    assert!((after.ratio - frame.ratio).abs() < 1e-12);
    assert_eq!(p.axis_ranges.y, Some([-120., 500.]));
    assert_eq!(encode(&s.samples[0].original), raw);
}

#[test]
fn spectral_positive_only_range_refresh_keeps_endpoints_when_b_is_unchanged() {
    let mut s = spectral_setup();
    let p = &s.samples[0].plots[0];
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":p.id,"settings":p.settings,
        "logicle":{"axis":"y","mode":"below_zero","magnitude":0.}}),
    )
    .unwrap();
    spectral_ellipse(&mut s);
    let old = s.samples[0].plots[0].settings.y_transform.clone();
    let frame = s.samples[0].gates[0]
        .geometry()
        .unwrap()
        .ellipse_frame
        .clone()
        .unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":2,"target":3,"percent":5.}),
    )
    .unwrap();
    assert_eq!(s.samples[0].data().columns[3], [5., 10., 15., 20.]);
    let p = &s.samples[0].plots[0];
    assert_eq!(p.settings.y_transform, old);
    assert_eq!(p.axis_ranges.y, Some([1., 500.]));
    let after = s.samples[0].gates[0]
        .geometry()
        .unwrap()
        .ellipse_frame
        .as_ref()
        .unwrap();
    assert_eq!(after.start, frame.start);
    assert_eq!(after.end, frame.end);
    assert_eq!(after.ratio, frame.ratio);
    assert_ne!(after.bounds, frame.bounds);
}

#[test]
fn compensation_undo_redo_restores_manual_control_axes_without_changing_raw_data() {
    let mut s = setup(true);
    let raw = encode(&s.samples[0].original);
    quick(&mut s, 25.);
    let fitted = s.samples[0].plots[0].settings.y_transform.clone();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.samples[0].data().columns[1], [10., 20., 30., 40.]);
    assert_eq!(
        s.samples[0].plots[0].logicle_settings[&1]
            .source
            .as_ref()
            .unwrap()
            .below_zero,
        200.
    );
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.samples[0].data().columns[1], [-15., -30., -45., -60.]);
    assert_eq!(s.samples[0].plots[0].settings.y_transform, fitted);
    assert_eq!(encode(&s.samples[0].original), raw);
}

#[test]
fn restoring_expired_identical_transform_still_refreshes_positive_minimum() {
    let mut s = setup(true);
    let p = &s.samples[0].plots[0];
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":p.id,"settings":p.settings,
        "logicle":{"axis":"y","mode":"below_zero","magnitude":0.}}),
    )
    .unwrap();
    let old = s.samples[0].plots[0].settings.y_transform.clone();
    s.samples[0].plots[0]
        .logicle_settings
        .get_mut(&1)
        .unwrap()
        .expired = true;
    let p = &s.samples[0].plots[0];
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":p.id,"settings":p.settings,
        "logicle":{"axis":"y","mode":"restore"}}),
    )
    .unwrap();
    let p = &s.samples[0].plots[0];
    assert_eq!(p.settings.y_transform, old);
    assert!(!p.logicle_settings[&1].expired);
    let range = p.axis_ranges.y.unwrap();
    assert!((range[0] - 10_f64.sqrt()).abs() < 1e-10, "{range:?}");
    assert_eq!(range[1], 500.);
}

#[test]
fn duplicate_display_names_do_not_merge_inverse_rows_or_parameter_caches() {
    let mut s = setup(true);
    s.samples[0].original.channels[1].name = "FL1-A".into();
    s.samples[0].working.as_mut().unwrap().channels[1].name = "FL1-A".into();
    let p = &s.samples[0].plots[0];
    let mut settings = p.settings.clone();
    settings.x_transform = settings.y_transform.clone();
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":p.id,"settings":settings,
        "logicle":{"axis":"x","mode":"below_zero","magnitude":300.}}),
    )
    .unwrap();
    let first = s.samples[0].plots[0].logicle_settings[&0].clone();
    quick(&mut s, 25.);
    assert_eq!(s.samples[0].plots[0].logicle_settings[&0], first);
    assert_eq!(s.samples[0].data().columns[1], [-15., -30., -45., -60.]);
    assert_eq!(s.samples[0].plots[0].axis_ranges.y, Some([-120., 500.]));
}

#[test]
fn control_history_restores_exact_ellipse_and_rectangle_state_across_repeated_cycles() {
    let mut s = setup(true);
    add_rectangle(&mut s);
    spectral_ellipse(&mut s);
    let before = s.export_project().unwrap();
    let before_masks = s.samples[0].masks().unwrap();
    quick(&mut s, 25.);
    let after = s.export_project().unwrap();
    let after_masks = s.samples[0].masks().unwrap();
    for _ in 0..5 {
        s.dispatch("undo_compensation", json!({})).unwrap();
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(s.samples[0].masks().unwrap(), before_masks);
        s.dispatch("redo_compensation", json!({})).unwrap();
        assert_eq!(s.export_project().unwrap(), after);
        assert_eq!(s.samples[0].masks().unwrap(), after_masks);
    }
}

#[test]
fn automatic_ranges_and_inactive_expiry_are_restored_without_materializing_history() {
    let mut s = setup(true);
    spectral_ellipse(&mut s);
    let id = s.samples[0].plots[0].id.clone();
    s.dispatch("set_plot", json!({"plot_id":id,"axis_ranges":null}))
        .unwrap();
    let before = s.export_project().unwrap();
    quick(&mut s, 25.);
    let after = s.export_project().unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
    let mut settings = s.samples[0].plots[0].settings.clone();
    settings.y_transform = Transform::Linear;
    s.dispatch("set_plot_axes", json!({"plot_id":id,"settings":settings}))
        .unwrap();
    let before = s.export_project().unwrap();
    quick(&mut s, 30.);
    let after = s.export_project().unwrap();
    assert!(s.samples[0].plots[0].logicle_settings[&1].expired);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
}

#[test]
fn later_layout_and_gate_rename_survive_exact_scientific_restore() {
    let mut s = setup(true);
    spectral_ellipse(&mut s);
    let before = s.samples[0].gates[0].geometry().cloned().unwrap();
    quick(&mut s, 25.);
    let after = s.samples[0].gates[0].geometry().cloned().unwrap();
    let p = s.samples[0].plots[0].id.clone();
    let g = s.samples[0].gates[0].id.clone();
    let mut settings = s.samples[0].plots[0].settings.clone();
    settings.max_points = 147;
    s.dispatch(
        "set_plot",
        json!({"plot_id":p,"name":"Later label","settings":settings}),
    )
    .unwrap();
    s.dispatch("set_gate", json!({"id":g,"name":"Later gate label"}))
        .unwrap();
    s.dispatch("set_plot_visible", json!({"plot_id":p,"visible":false}))
        .unwrap();
    for (command, geometry) in [("undo_compensation", before), ("redo_compensation", after)] {
        s.dispatch(command, json!({})).unwrap();
        assert_eq!(s.samples[0].plots[0].name, "Later label");
        assert!(!s.samples[0].plots[0].visible);
        assert_eq!(s.samples[0].plots[0].settings.max_points, 147);
        assert_eq!(s.samples[0].gates[0].name, "Later gate label");
        assert_eq!(s.samples[0].gates[0].geometry(), Some(&geometry));
    }
}

#[test]
fn later_manual_logicle_and_deleted_gates_are_not_overwritten_or_resurrected() {
    let mut s = setup(true);
    spectral_ellipse(&mut s);
    quick(&mut s, 25.);
    let p = &s.samples[0].plots[0];
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":p.id,"settings":p.settings,
        "logicle":{"axis":"y","mode":"below_zero","magnitude":400.}}),
    )
    .unwrap();
    let g = s.samples[0].gates[0].id.clone();
    s.dispatch("delete_gate", json!({"id":g})).unwrap();
    let plots = encode(&s.samples[0].plots);
    for command in ["undo_compensation", "redo_compensation"] {
        s.dispatch(command, json!({})).unwrap();
        assert_eq!(encode(&s.samples[0].plots), plots);
        assert!(s.samples[0].gates.is_empty());
    }
}

#[test]
fn later_edited_and_new_rectangle_gates_keep_raw_boundaries_during_axis_restore() {
    let mut s = setup(true);
    add_rectangle(&mut s);
    quick(&mut s, 25.);
    let p = &s.samples[0].plots[0];
    let t = &p.settings.y_transform;
    let shape = json!({"type":"rectangle","x_min":0.,"x_max":500.,
        "y_min":t.forward(-60.).unwrap(),"y_max":t.forward(-40.).unwrap()});
    s.dispatch(
        "set_gate",
        json!({"id":s.samples[0].gates[0].id,"shape":shape}),
    )
    .unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":s.samples[0].plots[0].id,"name":"later new gate","shape":shape}),
    )
    .unwrap();
    for command in ["undo_compensation", "redo_compensation"] {
        s.dispatch(command, json!({})).unwrap();
        assert_eq!(s.samples[0].gates.len(), 2);
        for gate in &s.samples[0].gates {
            let g = gate.geometry().unwrap();
            let Shape::Rectangle { y_min, y_max, .. } = g.shape else {
                panic!()
            };
            assert!((g.y_transform.inverse(y_min).unwrap() + 60.).abs() < 1e-8);
            assert!((g.y_transform.inverse(y_max).unwrap() + 40.).abs() < 1e-8);
        }
        let expected = if command == "undo_compensation" {
            vec![false; 4]
        } else {
            vec![false, false, true, true]
        };
        for mask in s.samples[0].masks().unwrap() {
            assert_eq!(mask.as_slice().unwrap(), expected);
        }
    }
}

#[test]
fn later_x_zoom_does_not_block_restoring_unchanged_y_axis() {
    let mut s = setup(true);
    quick(&mut s, 25.);
    let p = s.samples[0].plots[0].id.clone();
    s.dispatch(
        "set_plot",
        json!({"plot_id":p,"axis_ranges":{"x":[10.,700.],"y":[-120.,500.]}}),
    )
    .unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.samples[0].plots[0].axis_ranges.x, Some([10., 700.]));
    assert_eq!(s.samples[0].plots[0].axis_ranges.y, Some([-250., 500.]));
    assert_eq!(
        s.samples[0].plots[0].logicle_settings[&1]
            .source
            .as_ref()
            .unwrap()
            .below_zero,
        200.
    );
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.samples[0].plots[0].axis_ranges.x, Some([10., 700.]));
    assert_eq!(s.samples[0].plots[0].axis_ranges.y, Some([-120., 500.]));
}

#[test]
fn spectral_residual_history_restores_exact_deferred_ellipse_state() {
    let mut s = spectral_setup();
    spectral_ellipse(&mut s);
    let before = s.export_project().unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":2,"target":3,"percent":25.}),
    )
    .unwrap();
    let after = s.export_project().unwrap();
    for _ in 0..4 {
        s.dispatch("undo_compensation", json!({})).unwrap();
        assert_eq!(s.export_project().unwrap(), before);
        s.dispatch("redo_compensation", json!({})).unwrap();
        assert_eq!(s.export_project().unwrap(), after);
    }
}

#[test]
fn spectral_reference_reorder_maps_scoped_axis_history_by_output_identity() {
    let mut s = spectral_setup();
    spectral_ellipse(&mut s);
    let before = s.export_project().unwrap();
    let mut model = s.samples[0].compensation_state.clone().unwrap();
    model.source_channels.as_mut().unwrap().reverse();
    for row in &mut model.matrix {
        row.reverse();
    }
    s.commit_compensation_model(Some(model)).unwrap();
    assert_eq!(
        (
            s.samples[0].plots[0].settings.x,
            s.samples[0].plots[0].settings.y
        ),
        (3, 2)
    );
    let after = s.export_project().unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
}

#[test]
fn scoped_history_restores_each_linked_control_without_changing_recipient_metadata() {
    let mut s = setup(true);
    spectral_ellipse(&mut s);
    let donor = s.active_id.clone().unwrap();
    s.add_dataset(s.samples[0].original.clone()).unwrap();
    let recipient = s.active_id.clone().unwrap();
    s.dispatch(
        "share_compensation",
        json!({"source_id":donor,"target_ids":[recipient],"mode":"link"}),
    )
    .unwrap();
    s.dispatch("select_sample", json!({"id":donor})).unwrap();
    let before = s.export_project().unwrap();
    quick(&mut s, 25.);
    let after = s.export_project().unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
}

#[test]
fn new_plot_and_replaced_axes_survive_compensation_history_navigation() {
    let mut s = setup(true);
    add_rectangle(&mut s);
    quick(&mut s, 25.);
    let p = s.samples[0].plots[0].id.clone();
    let gate = s.samples[0].gates[0].id.clone();
    let settings = s.samples[0].plots[0].settings.clone();
    s.dispatch(
        "create_plot",
        json!({"settings":settings,"population_gate_id":gate}),
    )
    .unwrap();
    let new_id = s.samples[0].plots[1].id.clone();
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":new_id,"settings":settings,
        "logicle":{"axis":"y","mode":"below_zero","magnitude":321.}}),
    )
    .unwrap();
    // Retarget the original plot's axes after compensation. Its history context
    // no longer matches, so the current axes and gate geometry retain authority.
    let mut changed = settings;
    changed.x = 1;
    changed.y = 0;
    s.dispatch("set_plot_axes", json!({"plot_id":p,"settings":changed}))
        .unwrap();
    let current = s.samples[0].plots[0].clone();
    // Retargeting the owning gate can invalidate the dependent control plot's
    // population settings. Compensation history must preserve that later state.
    let new_plot = s.samples[0].plots[1].clone();
    let gates = s.samples[0].gates.clone();
    for command in ["undo_compensation", "redo_compensation"] {
        s.dispatch(command, json!({})).unwrap();
        assert_eq!(s.samples[0].plots[0], current);
        assert_eq!(s.samples[0].plots[1], new_plot);
        assert_eq!(s.samples[0].gates, gates);
    }
}

#[test]
fn same_parameter_axes_restore_shared_b_while_retaining_later_x_zoom() {
    let mut s = setup(true);
    let p = s.samples[0].plots[0].id.clone();
    let mut settings = s.samples[0].plots[0].settings.clone();
    settings.x = 1;
    settings.x_transform = settings.y_transform.clone();
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":p,"settings":settings,"axis_ranges":{"x":[-100.,500.],"y":[-250.,500.]},
        "logicle":{"axis":"x","mode":"below_zero","magnitude":200.}}),
    )
    .unwrap();
    quick(&mut s, 25.);
    s.dispatch(
        "set_plot",
        json!({"plot_id":p,"axis_ranges":{"x":[-90.,900.],"y":[-120.,500.]}}),
    )
    .unwrap();
    for (command, b, ymin) in [
        ("undo_compensation", 200., -250.),
        ("redo_compensation", 120., -120.),
    ] {
        s.dispatch(command, json!({})).unwrap();
        let p = &s.samples[0].plots[0];
        assert_eq!(p.settings.x_transform, p.settings.y_transform);
        assert_eq!(
            p.logicle_settings[&1].source.as_ref().unwrap().below_zero,
            b
        );
        assert_eq!(p.axis_ranges.x, Some([-90., 900.]));
        assert_eq!(p.axis_ranges.y, Some([ymin, 500.]));
        assert_eq!(p.axis_minima.x.logicle, Some(-90.));
    }
}

#[test]
fn later_ellipse_on_automatic_viewport_keeps_raw_endpoints_when_history_restores_b() {
    let mut s = setup(true);
    quick(&mut s, 25.);
    let id = s.samples[0].plots[0].id.clone();
    s.dispatch("set_plot", json!({"plot_id":id,"axis_ranges":null}))
        .unwrap();
    let view = s.dispatch("plot_view", json!({"plot_id":id})).unwrap();
    let b: [f64; 4] = serde_json::from_value(view["data"]["bounds"].clone()).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":id,"name":"later auto ellipse","shape":{
            "type":"ellipse","cx":(b[0]+b[1])*0.5,"cy":(b[2]+b[3])*0.5,
            "rx":((b[1]-b[0])*0.3).hypot((b[3]-b[2])*0.1),"ry":(b[3]-b[2])*0.1,
            "angle":((b[3]-b[2])*0.1).atan2((b[1]-b[0])*0.3)
        }}),
    )
    .unwrap();
    let raw_endpoints = |s: &Session| {
        let g = s.samples[0].gates[0].geometry().unwrap();
        let f = g.ellipse_frame.as_ref().unwrap();
        [f.start, f.end].map(|point| {
            [
                g.x_transform
                    .inverse(f.bounds[0] + point[0] / 256. * (f.bounds[1] - f.bounds[0]))
                    .unwrap(),
                g.y_transform
                    .inverse(f.bounds[3] - point[1] / 256. * (f.bounds[3] - f.bounds[2]))
                    .unwrap(),
            ]
        })
    };
    let endpoints = raw_endpoints(&s);
    let gate_id = s.samples[0].gates[0].id.clone();
    for _ in 0..3 {
        for (command, expected_b) in [("undo_compensation", 200.), ("redo_compensation", 120.)] {
            s.dispatch(command, json!({})).unwrap();
            let p = &s.samples[0].plots[0];
            assert!(p.axis_ranges.is_auto());
            assert_eq!(
                p.logicle_settings[&1].source.as_ref().unwrap().below_zero,
                expected_b
            );
            assert_eq!(s.samples[0].gates[0].id, gate_id);
            for (actual, expected) in raw_endpoints(&s)
                .into_iter()
                .flatten()
                .zip(endpoints.into_iter().flatten())
            {
                // The documented ellipse mapping rounds through PointF/f32.
                assert!(
                    (actual - expected).abs() < 2e-4,
                    "{command}: {actual} != {expected}"
                );
            }
        }
    }
}
