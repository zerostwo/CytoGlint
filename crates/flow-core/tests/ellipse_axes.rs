use flow_core::{
    gates::Shape,
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

fn settings(transform: Value) -> Value {
    json!({"x":0,"y":1,"x_transform":transform,"y_transform":{"type":"linear"},"max_points":100})
}
fn setup() -> (Session, String, String) {
    let mut s = Session::default();
    let pairs: Vec<_> = [-100., -10., 0., 10., 15., 20., 30., 40., 50., 60., 100.]
        .into_iter()
        .flat_map(|x| [-50., -5., 0., 5., 50.].map(|y| (x, y)))
        .collect();
    s.add_dataset(Dataset {
        name: "ellipse oracle grid".into(),
        channels: ["D1-A", "D2-A"]
            .map(|n| Channel {
                name: n.into(),
                label: n.into(),
                range: 1000.,
            })
            .into(),
        columns: vec![
            pairs.iter().map(|p| p.0).collect(),
            pairs.iter().map(|p| p.1).collect(),
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    })
    .unwrap();
    let p = s.samples[0].active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":p,"settings":settings(json!({"type":"linear"})),"axis_ranges":{"x":[-100.,100.],"y":[-50.,50.]}})).unwrap();
    s.dispatch("add_gate",json!({"plot_id":p,"name":"Ellipse","shape":{"type":"ellipse","cx":30.,"cy":0.,"rx":20.,"ry":5.,"angle":0.}})).unwrap();
    let g = s.samples[0].gates[0].id.clone();
    (s, p, g)
}
fn transform(s: &mut Session, p: &str) {
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":p,"settings":settings(json!({"type":"asinh","cofactor":10.}))}),
    )
    .unwrap();
}
fn near(a: f64, b: f64) {
    assert!((a - b).abs() < 1e-11, "{a} != {b}");
}

#[test]
fn independent_endpoint_oracle_and_all_event_membership() {
    let (mut s, p, _) = setup();
    let original = s.samples[0].original.clone();
    transform(&mut s, &p);
    let g = s.samples[0].gates[0].geometry().unwrap();
    // Hand derivation: old diameter [10,50] at y=0, canonical ratio 0.5.
    // New X viewport [-asinh(10),asinh(10)], Y viewport [-50,50].
    let extent = 10.0_f64.asinh();
    let left = (((1.0_f64.asinh() + extent) / (2. * extent) * 256.) as f32) as f64;
    let right = (((5.0_f64.asinh() + extent) / (2. * extent) * 256.) as f32) as f64;
    let expected_cx = (left + right) * 0.5 / 256. * (2. * extent) - extent;
    let expected_rx = (right - left) * 0.5 / 256. * (2. * extent);
    let expected_ry = (right - left) * 0.5 * 0.5 / 256. * 100.;
    let Shape::Ellipse {
        cx,
        cy,
        rx,
        ry,
        angle,
    } = g.shape
    else {
        panic!("ellipse")
    };
    near(cx, expected_cx);
    near(cy, 0.);
    // Data-axis major radius is Y after this nonlinear mapping.
    near(rx.max(ry), expected_ry);
    near(rx.min(ry), expected_rx);
    near(angle.cos().abs(), 0.);
    let frame = g.ellipse_frame.as_ref().unwrap();
    near(frame.start[0], left);
    near(frame.end[0], right);
    near(frame.ratio, 0.5);
    let expected: Vec<_> = original.columns[0]
        .iter()
        .zip(&original.columns[1])
        .map(|(&x, &y)| {
            let dx = ((x as f64 / 10.).asinh() - expected_cx) / expected_rx;
            let dy = y as f64 / expected_ry;
            dx * dx + dy * dy <= 1. + 8. * f64::EPSILON
        })
        .collect();
    assert_eq!(
        s.samples[0].masks().unwrap()[0].as_slice().unwrap(),
        expected
    );
    assert_eq!(s.samples[0].original.columns, original.columns);
    assert!(s.samples[0].working.is_none());
}

#[test]
fn frame_undo_redo_reopen_and_next_transform_are_identical() {
    let (mut s, p, _) = setup();
    let before = s.export_project().unwrap();
    transform(&mut s, &p);
    let after = s.export_project().unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
    let mut reopened = Session::default();
    reopened.import_project(&after).unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
    let payload = json!({"plot_id":p,"settings":settings(json!({"type":"logicle","t":262144.,"w":0.5,"m":4.5,"a":0.}))});
    s.dispatch("set_plot_axes", payload.clone()).unwrap();
    reopened.dispatch("set_plot_axes", payload).unwrap();
    assert_eq!(
        s.export_project().unwrap(),
        reopened.export_project().unwrap()
    );
    assert_eq!(
        s.samples[0].masks().unwrap(),
        reopened.samples[0].masks().unwrap()
    );
}

#[test]
fn frame_tampering_and_schema_downgrade_are_atomic() {
    let (mut s, _, _) = setup();
    let before = s.export_project().unwrap();
    let doc: Value = serde_json::from_str(&before).unwrap();
    assert_eq!(doc["version"], 23);
    let mut bad = doc.clone();
    bad["version"] = json!(22);
    assert!(s
        .import_project(&bad.to_string())
        .unwrap_err()
        .contains("version 23"));
    for field in ["ratio", "bounds", "start", "end"] {
        let mut bad = doc.clone();
        let frame = &mut bad["session"]["samples"][0]["gates"][0]["ellipse_frame"];
        frame[field] = match field {
            "ratio" => json!(0.6),
            "bounds" => json!([0, 0, 0, 1]),
            "start" => frame["end"].clone(),
            _ => json!([0, 0]),
        };
        assert!(
            s.import_project(&bad.to_string()).is_err(),
            "accepted {field}"
        );
        assert_eq!(s.export_project().unwrap(), before);
    }
}

#[test]
fn legacy_ellipse_migrates_lazily_without_changing_loaded_geometry() {
    let (mut s, p, _) = setup();
    let mut legacy: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    legacy["version"] = json!(22);
    legacy["session"]["samples"][0]["gates"][0]
        .as_object_mut()
        .unwrap()
        .remove("ellipse_frame");
    let mut old = Session::default();
    old.import_project(&legacy.to_string()).unwrap();
    assert!(old.samples[0].gates[0]
        .geometry()
        .unwrap()
        .ellipse_frame
        .is_none());
    assert_eq!(
        old.samples[0].masks().unwrap(),
        s.samples[0].masks().unwrap()
    );
    transform(&mut old, &p);
    transform(&mut s, &p);
    assert_eq!(old.export_project().unwrap(), s.export_project().unwrap());
}

#[test]
fn zoom_is_geometry_preserving_then_next_transform_rebases_saved_frame() {
    let (mut s, p, _) = setup();
    let geometry = s.samples[0].gates[0].clone();
    let masks = s.samples[0].masks().unwrap();
    s.dispatch("set_plot_axes",json!({"plot_id":p,"settings":settings(json!({"type":"linear"})),"axis_ranges":{"x":[-200.,200.],"y":[-50.,50.]}})).unwrap();
    assert_eq!(
        s.samples[0].gates[0].geometry().unwrap().shape,
        geometry.geometry().unwrap().shape
    );
    assert_eq!(s.samples[0].masks().unwrap(), masks);
    // Equivalent newly created ellipse in the zoomed viewport must produce the
    // same geometry (its endpoint identity is unambiguous in this fixture).
    let mut fresh = Session::default();
    let mut doc: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    doc["session"]["samples"][0]["gates"][0]
        .as_object_mut()
        .unwrap()
        .remove("ellipse_frame");
    fresh.import_project(&doc.to_string()).unwrap();
    transform(&mut s, &p);
    transform(&mut fresh, &p);
    let a = s.samples[0].gates[0].geometry().unwrap();
    let b = fresh.samples[0].gates[0].geometry().unwrap();
    a.ellipse_frame
        .as_ref()
        .unwrap()
        .validate_against(&b.shape)
        .unwrap();
    assert_eq!(
        s.samples[0].masks().unwrap(),
        fresh.samples[0].masks().unwrap()
    );
}

#[test]
fn editing_shape_refreshes_frame_and_replacing_with_rectangle_clears_it() {
    let (mut s, p, g) = setup();
    s.dispatch(
        "set_gate",
        json!({"id":g,"shape":{"type":"ellipse","cx":20.,"cy":10.,"rx":5.,"ry":5.,"angle":0.7}}),
    )
    .unwrap();
    transform(&mut s, &p);
    let g1 = s.samples[0].gates[0].geometry().unwrap();
    g1.ellipse_frame
        .as_ref()
        .unwrap()
        .validate_against(&g1.shape)
        .unwrap();
    s.dispatch(
        "set_gate",
        json!({"id":g,"shape":{"type":"rectangle","x_min":0.,"x_max":1.,"y_min":0.,"y_max":1.}}),
    )
    .unwrap();
    assert!(s.samples[0].gates[0]
        .geometry()
        .unwrap()
        .ellipse_frame
        .is_none());
}

#[test]
fn collapsed_float32_diameter_rolls_back_every_plot_and_history() {
    let (mut s, p, _) = setup();
    let mut legacy: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let gate = &mut legacy["session"]["samples"][0]["gates"][0];
    gate.as_object_mut().unwrap().remove("ellipse_frame");
    gate["shape"] = json!({"type":"ellipse","cx":30.,"cy":0.,"rx":1e-8,"ry":1e-9,"angle":0.});
    s.import_project(&legacy.to_string()).unwrap();
    let before = s.export_project().unwrap();
    let history = s.edit_history.len();
    assert!(s
        .dispatch(
            "set_plot_axes",
            json!({"plot_id":p,"settings":settings(json!({"type":"asinh","cofactor":10.}))})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.edit_history.len(), history);
}

fn recipient(s: &mut Session) -> String {
    s.dispatch(
        "create_plot",
        json!({"kind":"scatter","settings":settings(json!({"type":"linear"}))}),
    )
    .unwrap();
    let p = s.samples[0].active_plot_id.clone().unwrap();
    s.dispatch(
        "set_plot",
        json!({"plot_id":p,"axis_ranges":{"x":[-100.,100.],"y":[-50.,50.]}}),
    )
    .unwrap();
    s.dispatch("add_gate",json!({"plot_id":p,"name":"Recipient","shape":{"type":"ellipse","cx":30.,"cy":0.,"rx":20.,"ry":5.,"angle":0.}})).unwrap();
    p
}
fn assert_same_shape(a: &Session, b: &Session, index: usize) {
    let ga = a.samples[0].gates[index].geometry().unwrap();
    let gb = b.samples[0].gates[index].geometry().unwrap();
    ga.ellipse_frame
        .as_ref()
        .unwrap()
        .validate_against(&gb.shape)
        .unwrap();
    assert_eq!(
        a.samples[0].masks().unwrap()[index],
        b.samples[0].masks().unwrap()[index]
    );
}
#[test]
fn synced_menu_transforms_in_recipient_viewport_before_range_zoom() {
    let (mut s, p, _) = setup();
    let q = recipient(&mut s);
    s.dispatch(
        "set_plot",
        json!({"plot_id":p,"axis_ranges":{"x":[-200.,200.],"y":[-50.,50.]}}),
    )
    .unwrap();
    let mut oracle = Session::default();
    oracle.import_project(&s.export_project().unwrap()).unwrap();
    transform(&mut s, &p);
    // The independent command sequence is local scale, then pure range zoom.
    oracle
        .dispatch(
            "set_plot",
            json!({"plot_id":q,"settings":settings(json!({"type":"asinh","cofactor":10.}))}),
        )
        .unwrap();
    oracle
        .dispatch(
            "set_plot",
            json!({"plot_id":q,"axis_ranges":{"x":[-200.,200.],"y":[-50.,50.]}}),
        )
        .unwrap();
    assert_same_shape(&s, &oracle, 1);
}
#[test]
fn synced_range_edit_affinely_zooms_before_replacing_recipient_transform() {
    let (mut s, p, _) = setup();
    let q = recipient(&mut s);
    s.dispatch(
        "set_plot",
        json!({"plot_id":q,"settings":settings(json!({"type":"asinh","cofactor":10.}))}),
    )
    .unwrap();
    let mut oracle = Session::default();
    oracle.import_project(&s.export_project().unwrap()).unwrap();
    s.dispatch("set_plot_axes",json!({"plot_id":p,"settings":settings(json!({"type":"linear"})),"axis_ranges":{"x":[-200.,200.],"y":[-50.,50.]}})).unwrap();
    oracle
        .dispatch(
            "set_plot",
            json!({"plot_id":q,"axis_ranges":{"x":[-200.,200.],"y":[-50.,50.]}}),
        )
        .unwrap();
    oracle
        .dispatch(
            "set_plot",
            json!({"plot_id":q,"settings":settings(json!({"type":"linear"}))}),
        )
        .unwrap();
    assert_same_shape(&s, &oracle, 1);
}
#[test]
fn combined_dialog_changes_old_viewport_without_affine_endpoint_remapping() {
    let (mut s, p, _) = setup();
    s.dispatch("set_plot_axes",json!({"plot_id":p,"settings":settings(json!({"type":"asinh","cofactor":10.})),"axis_ranges":{"x":[-200.,200.],"y":[-50.,50.]}})).unwrap();
    let frame = s.samples[0].gates[0]
        .geometry()
        .unwrap()
        .ellipse_frame
        .as_ref()
        .unwrap();
    // Before type conversion old canonical X endpoints 140.8 and 192 now
    // describe raw values 20 and 100 in the dialog's already-updated range.
    let extent = 20.0_f64.asinh();
    near(
        frame.start[0],
        (((2.0_f64.asinh() + extent) / (2. * extent) * 256.) as f32) as f64,
    );
    near(
        frame.end[0],
        (((10.0_f64.asinh() + extent) / (2. * extent) * 256.) as f32) as f64,
    );
    near(frame.ratio, 0.5);
}

#[test]
fn circle_diameter_identity_survives_noop_and_translation_in_anisotropic_view() {
    let (mut s, p, g) = setup();
    let frame = flow_core::ellipse_frame::EllipseFrame {
        start: [100., 100.],
        end: [140., 140.],
        ratio: 1.,
        bounds: [-100., 100., -50., 50.],
    };
    let shape = frame.shape().unwrap();
    let geometry = s.samples[0].gates[0].geometry_mut().unwrap();
    geometry.shape = shape.clone();
    geometry.ellipse_frame = Some(frame.clone());
    // Roundtrip validates this legitimate non-axis-aligned canonical circle.
    let project = s.export_project().unwrap();
    s.import_project(&project).unwrap();
    s.dispatch("set_gate", json!({"id":g,"shape":shape}))
        .unwrap();
    assert_eq!(
        s.samples[0].gates[0].geometry().unwrap().ellipse_frame,
        Some(frame.clone())
    );
    let Shape::Ellipse {
        cx,
        cy,
        rx,
        ry,
        angle,
    } = shape
    else {
        unreachable!()
    };
    s.dispatch("set_gate",json!({"id":g,"shape":{"type":"ellipse","cx":cx+10.,"cy":cy+5.,"rx":rx,"ry":ry,"angle":angle}})).unwrap();
    let moved = s.samples[0].gates[0]
        .geometry()
        .unwrap()
        .ellipse_frame
        .as_ref()
        .unwrap();
    near(moved.start[0], 112.8);
    near(moved.end[0], 152.8);
    near(moved.start[1], 87.2);
    near(moved.end[1], 127.2);
    near(moved.ratio, 1.);
    let moved = moved.clone();
    transform(&mut s, &p);
    let mapped = s.samples[0].gates[0]
        .geometry()
        .unwrap()
        .ellipse_frame
        .as_ref()
        .unwrap();
    let extent = 10.0_f64.asinh();
    for (old, new) in [(moved.start, mapped.start), (moved.end, mapped.end)] {
        let raw = ((old[0] / 256. * 200. - 100.) as f32) as f64;
        near(
            new[0],
            ((((raw / 10.).asinh() + extent) / (2. * extent) * 256.) as f32) as f64,
        );
    }
}

#[test]
fn circle_orientation_records_each_zoom_instead_of_collapsing_a_zoom_roundtrip() {
    let (mut s, p, _) = setup();
    let frame = flow_core::ellipse_frame::EllipseFrame {
        start: [100., 100.],
        end: [140., 140.],
        ratio: 1.,
        bounds: [-100., 100., -50., 50.],
    };
    let shape = frame.shape().unwrap();
    let geometry = s.samples[0].gates[0].geometry_mut().unwrap();
    geometry.shape = shape.clone();
    geometry.ellipse_frame = Some(frame.clone());
    let before = s.export_project().unwrap();
    let masks = s.samples[0].masks().unwrap();
    for x in [[-200., 200.], [-100., 100.]] {
        s.dispatch("set_plot_axes",json!({"plot_id":p,"settings":settings(json!({"type":"linear"})),"axis_ranges":{"x":x,"y":[-50.,50.]}})).unwrap();
        assert_eq!(s.samples[0].gates[0].geometry().unwrap().shape, shape);
        assert_eq!(s.samples[0].masks().unwrap(), masks);
    }
    let current = s.samples[0].gates[0]
        .geometry()
        .unwrap()
        .ellipse_frame
        .as_ref()
        .unwrap();
    near(current.start[0], 120.);
    near(current.end[0], 120.);
    near(current.ratio, 1.);
    assert_ne!(current, &frame);
    let mut direct = Session::default();
    direct.import_project(&before).unwrap();
    transform(&mut direct, &p);
    transform(&mut s, &p);
    assert_ne!(
        s.samples[0].gates[0].geometry().unwrap().shape,
        direct.samples[0].gates[0].geometry().unwrap().shape
    );
    s.dispatch("undo_edit", json!({})).unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
}
