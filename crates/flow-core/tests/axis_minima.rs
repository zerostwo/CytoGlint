use flow_core::{
    model::{Channel, Dataset},
    plots::PlotState,
    session::Session,
};
use serde_json::{json, Value};

fn setup() -> Session {
    let mut s = Session::default();
    s.add_dataset(Dataset {
        name: "minimum memory".into(),
        channels: ["D1-A", "D2-A", "Time"]
            .map(|name| Channel {
                name: name.into(),
                label: name.into(),
                range: 1000.,
            })
            .into(),
        columns: vec![
            vec![-100., -10., 0., 1., 10., 100.],
            vec![-50., 0., 1., 5., 20., 200.],
            vec![0., 1., 2., 3., 4., 5.],
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    })
    .unwrap();
    s.dispatch(
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":false}),
    )
    .unwrap();
    let mut settings = serde_json::to_value(&plot(&s).settings).unwrap();
    settings["x_transform"] = json!({"type":"linear"});
    settings["y_transform"] = json!({"type":"linear"});
    s.dispatch("set_plot", json!({"plot_id":plot(&s).id,"settings":settings,"axis_ranges":{"x":[-300.,400.],"y":[-80.,500.]}})).unwrap();
    s
}
fn plot(s: &Session) -> &PlotState {
    &s.samples[0].plots[0]
}
fn edit(s: &mut Session, transform: Value, ranges: Option<Value>) {
    let mut settings = serde_json::to_value(&plot(s).settings).unwrap();
    settings["x_transform"] = transform;
    let mut payload = json!({"plot_id":plot(s).id,"settings":settings});
    if let Some(ranges) = ranges {
        payload["axis_ranges"] = ranges;
    }
    s.dispatch("set_plot_axes", payload).unwrap();
}
fn logicle() -> Value {
    json!({"type":"logicle","t":1000.,"m":4.5,"w":0.5,"a":0.})
}

#[test]
fn linear_log_logicle_have_independent_minima_but_one_maximum() {
    let mut s = setup();
    edit(&mut s, json!({"type":"log10"}), None);
    assert_eq!(plot(&s).axis_ranges.x, Some([10., 400.]));
    edit(
        &mut s,
        json!({"type":"log10"}),
        Some(json!({"x":[2.,800.],"y":[-80.,500.]})),
    );
    edit(&mut s, json!({"type":"linear"}), None);
    assert_eq!(plot(&s).axis_ranges.x, Some([-300., 800.]));
    edit(&mut s, logicle(), None);
    assert_eq!(plot(&s).axis_ranges.x, Some([-200., 800.]));
    edit(
        &mut s,
        logicle(),
        Some(json!({"x":[-70.,600.],"y":[-80.,500.]})),
    );
    edit(&mut s, json!({"type":"log10"}), None);
    assert_eq!(plot(&s).axis_ranges.x, Some([2., 600.]));
    edit(&mut s, logicle(), None);
    assert_eq!(plot(&s).axis_ranges.x, Some([-70., 600.]));
    assert_eq!(plot(&s).axis_minima.x.linear, Some(-300.));
    assert_eq!(plot(&s).axis_minima.x.log10, Some(2.));
    assert_eq!(plot(&s).axis_minima.y.linear, Some(-80.));
}

#[test]
fn stale_minimum_above_new_maximum_is_replaced() {
    let mut s = setup();
    edit(
        &mut s,
        json!({"type":"log10"}),
        Some(json!({"x":[90.,400.],"y":[-80.,500.]})),
    );
    edit(
        &mut s,
        json!({"type":"linear"}),
        Some(json!({"x":[-10.,20.],"y":[-80.,500.]})),
    );
    edit(&mut s, json!({"type":"log10"}), None);
    assert_eq!(plot(&s).axis_ranges.x, Some([10., 20.]));
    assert_eq!(plot(&s).axis_minima.x.log10, Some(10.));
}

#[test]
fn log_floor_uses_amplifier_low_range_and_repairs_zero_low_range() {
    for (metadata, expected) in [
        ("4,0", 1.),
        ("4,0.01", 0.01),
        ("0,0.01", 10.),
        ("4,100", 10.),
        ("invalid", 10.),
    ] {
        let mut s = setup();
        s.samples[0]
            .original
            .metadata
            .insert("$p1e".into(), metadata.into());
        edit(&mut s, json!({"type":"log10"}), None);
        assert_eq!(plot(&s).axis_ranges.x, Some([expected, 400.]), "{metadata}");
    }
}

#[test]
fn nonpositive_maximum_is_repaired_for_log_and_logicle() {
    let mut s = setup();
    edit(
        &mut s,
        json!({"type":"linear"}),
        Some(json!({"x":[-300.,-10.],"y":[-80.,500.]})),
    );
    edit(&mut s, json!({"type":"log10"}), None);
    assert_eq!(plot(&s).axis_ranges.x, Some([10., 11.]));
    let mut s = setup();
    edit(
        &mut s,
        json!({"type":"linear"}),
        Some(json!({"x":[-300.,-10.],"y":[-80.,500.]})),
    );
    edit(&mut s, logicle(), None);
    assert_eq!(plot(&s).axis_ranges.x, Some([-200., 1.]));
}

#[test]
fn axis_memory_survives_reopen_and_single_edit_replay_without_touching_events() {
    let mut s = setup();
    s.dispatch("add_gate",json!({"plot_id":plot(&s).id,"name":"positive","shape":{"type":"rectangle","x_min":1.,"x_max":100.,"y_min":0.,"y_max":200.}})).unwrap();
    let raw = serde_json::to_value(&s.samples[0].original).unwrap();
    let masks = s.samples[0].masks().unwrap();
    let before = s.export_project().unwrap();
    edit(&mut s, json!({"type":"log10"}), None);
    assert_eq!(s.samples[0].masks().unwrap(), masks);
    assert_eq!(serde_json::to_value(&s.samples[0].original).unwrap(), raw);
    let after = s.export_project().unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&after).unwrap()["version"],
        25
    );
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
    let mut reopened = Session::default();
    reopened.import_project(&after).unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
    edit(&mut reopened, json!({"type":"linear"}), None);
    assert_eq!(plot(&reopened).axis_ranges.x, Some([-300., 400.]));
}

#[test]
fn channel_replacement_clears_axis_memory_without_forgetting_other_axis() {
    let mut s = setup();
    edit(&mut s, json!({"type":"log10"}), None);
    let y = plot(&s).axis_minima.y.clone();
    let mut settings = serde_json::to_value(&plot(&s).settings).unwrap();
    settings["x"] = json!(1);
    settings["x_transform"] = json!({"type":"linear"});
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":plot(&s).id,"settings":settings}),
    )
    .unwrap();
    assert!(plot(&s).axis_minima.x.is_empty());
    assert_eq!(plot(&s).axis_minima.y, y);
    assert!(plot(&s).axis_ranges.x.is_none());
}

#[test]
fn rejected_downgrade_and_malformed_cache_leave_project_and_history_unchanged() {
    let mut s = setup();
    edit(&mut s, logicle(), None);
    let before = s.export_project().unwrap();
    let count = s.edit_history.len();
    for case in 0..3 {
        let mut doc: Value = serde_json::from_str(&before).unwrap();
        match case {
            0 => doc["version"] = json!(24),
            1 => {
                doc["session"]["samples"][0]["plots"][0]["axis_minima"]["x"]["unknown"] = json!(10)
            }
            _ => {
                doc["session"]["samples"][0]["plots"][0]["axis_minima"]["x"]["linear"] =
                    json!("NaN")
            }
        }
        assert!(s.import_project(&doc.to_string()).is_err());
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(s.edit_history.len(), count);
    }
}

#[test]
fn identical_menu_selection_does_not_change_history_or_inactive_minima() {
    let mut s = setup();
    edit(&mut s, logicle(), None);
    let before = s.export_project().unwrap();
    let count = s.edit_history.len();
    edit(&mut s, logicle(), None);
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.edit_history.len(), count);
}

#[test]
fn same_detector_on_both_axes_retains_separate_minimum_histories() {
    let mut s = setup();
    let mut settings = serde_json::to_value(&plot(&s).settings).unwrap();
    settings["y"] = json!(0);
    s.dispatch("set_plot_axes",json!({"plot_id":plot(&s).id,"settings":settings,"axis_ranges":{"x":[-300.,400.],"y":[-80.,500.]}})).unwrap();
    edit(&mut s, json!({"type":"log10"}), None);
    assert_eq!(plot(&s).axis_minima.x.linear, Some(-300.));
    assert_eq!(plot(&s).axis_minima.y.linear, Some(-80.));
}

#[test]
fn synchronized_ellipse_uses_recipient_remembered_minimum_before_final_zoom() {
    use flow_core::gates::Shape;
    let mut s = setup();
    let settings = plot(&s).settings.clone();
    s.dispatch("create_plot", json!({"settings":settings}))
        .unwrap();
    let recipient = s.samples[0].plots[1].id.clone();
    s.dispatch(
        "set_plot",
        json!({"plot_id":recipient,"axis_ranges":{"x":[-100.,100.],"y":[-50.,50.]}}),
    )
    .unwrap();
    s.dispatch("add_gate",json!({"plot_id":recipient,"name":"remembered ellipse","shape":{"type":"ellipse","cx":30.,"cy":0.,"rx":20.,"ry":5.,"angle":0.}})).unwrap();
    // A valid persisted history: the two axes have different remembered Log minima.
    s.samples[0].plots[0].axis_minima.x.log10 = Some(2.);
    s.samples[0].plots[1].axis_minima.x.log10 = Some(0.2);
    let before = s.export_project().unwrap();
    s.import_project(&before).unwrap();
    s.dispatch(
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":true}),
    )
    .unwrap();
    edit(&mut s, json!({"type":"log10"}), None);
    assert_eq!(s.samples[0].plots[1].axis_ranges.x, Some([2., 400.]));
    assert_eq!(s.samples[0].plots[1].axis_minima.x.log10, Some(2.));
    // Independently map raw diameter [10,50] in recipient intermediate [.2,100],
    // retaining its original canonical ratio .5. Final range zoom preserves shape.
    let low = 0.2_f64.log10();
    let width = 2. - low;
    let left = (((1. - low) / width * 256.) as f32) as f64;
    let right = (((50_f64.log10() - low) / width * 256.) as f32) as f64;
    let cx = (left + right) * 0.5 / 256. * width + low;
    let rx = (right - left) * 0.5 / 256. * width;
    let ry = (right - left) * 0.5 * 0.5 / 256. * 100.;
    let geometry = s.samples[0].gates[0].geometry().unwrap();
    let Shape::Ellipse {
        cx: actual,
        cy,
        rx: a,
        ry: b,
        ..
    } = geometry.shape
    else {
        panic!()
    };
    assert!((actual - cx).abs() < 1e-10);
    assert!(cy.abs() < 1e-10);
    assert!((a.max(b) - ry).abs() < 1e-10);
    assert!((a.min(b) - rx).abs() < 1e-10);
    let expected: Vec<_> = s.samples[0].original.columns[0]
        .iter()
        .zip(&s.samples[0].original.columns[1])
        .map(|(&x, &y)| {
            x > 0.
                && (((x as f64).log10() - cx) / rx).powi(2) + (y as f64 / ry).powi(2)
                    <= 1. + 8. * f64::EPSILON
        })
        .collect();
    assert_eq!(
        s.samples[0].masks().unwrap()[0].as_slice().unwrap(),
        expected
    );
    let after = s.export_project().unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
}

#[test]
fn changing_existing_logicle_width_freezes_old_automatic_viewport() {
    let mut s = setup();
    let mut settings = serde_json::to_value(&plot(&s).settings).unwrap();
    settings["x_transform"] = logicle();
    s.dispatch(
        "set_plot",
        json!({"plot_id":plot(&s).id,"settings":settings,"axis_ranges":null}),
    )
    .unwrap();
    assert!(plot(&s).axis_minima.is_empty());
    let v = s
        .dispatch("plot_view", json!({"plot_id":plot(&s).id}))
        .unwrap()["data"]
        .clone();
    let t = &plot(&s).settings.x_transform;
    let expected = [
        t.inverse(v["bounds"][0].as_f64().unwrap()).unwrap(),
        t.inverse(v["bounds"][1].as_f64().unwrap()).unwrap(),
    ];
    s.dispatch("set_plot_axes",json!({"plot_id":plot(&s).id,"settings":plot(&s).settings,"logicle":{"axis":"x","mode":"below_zero","magnitude":100.}})).unwrap();
    assert_eq!(plot(&s).axis_ranges.x, Some(expected));
    assert_eq!(plot(&s).axis_minima.x.logicle, Some(expected[0]));
}

#[test]
fn histogram_count_axis_never_gains_parameter_minimum_memory() {
    let mut s = setup();
    s.dispatch(
        "set_plot",
        json!({"plot_id":plot(&s).id,"kind":"histogram"}),
    )
    .unwrap();
    edit(&mut s, logicle(), None);
    assert!(plot(&s).axis_minima.y.is_empty());
    let before = s.export_project().unwrap();
    let mut bad: Value = serde_json::from_str(&before).unwrap();
    bad["session"]["samples"][0]["plots"][0]["axis_minima"]["y"] = json!({"linear":1.});
    assert!(s
        .import_project(&bad.to_string())
        .unwrap_err()
        .contains("ordinary parameter axis"));
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn hidden_histogram_y_transform_cannot_repair_count_minimum() {
    let mut s = setup();
    let mut settings = serde_json::to_value(&plot(&s).settings).unwrap();
    settings["y_transform"] = json!({"type":"log10"});
    s.dispatch(
        "set_plot",
        json!({"plot_id":plot(&s).id,"kind":"histogram","settings":settings}),
    )
    .unwrap();
    s.dispatch("set_plot_axes",json!({"plot_id":plot(&s).id,"settings":settings,"axis_ranges":{"x":[-300.,400.],"y":[0.,100.]}})).unwrap();
    assert_eq!(plot(&s).axis_ranges.y, Some([0., 100.]));
    assert!(plot(&s).axis_minima.y.is_empty());
}

#[test]
fn replacing_unavailable_axis_preserves_other_axis_memory() {
    let mut s = setup();
    edit(&mut s, json!({"type":"log10"}), None);
    s.samples[0].plots[0].axis_ranges.y = None;
    let memory = plot(&s).axis_minima.x.clone();
    let mut working = s.samples[0].original.clone();
    working.columns[1].clear();
    working
        .unavailable_channels
        .insert(1, "pending output".into());
    s.samples[0].working = Some(working);
    let mut settings = serde_json::to_value(&plot(&s).settings).unwrap();
    settings["y"] = json!(2);
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":plot(&s).id,"settings":settings}),
    )
    .unwrap();
    assert_eq!(plot(&s).settings.y, 2);
    assert_eq!(plot(&s).axis_minima.x, memory);
    assert!(plot(&s).axis_minima.y.is_empty());
}

#[test]
fn pan_in_display_coordinates_preserves_other_axis_and_can_undo() {
    let mut s = setup();
    edit(&mut s, json!({"type":"asinh","cofactor":5}), None);
    let original = plot(&s).clone();
    let payload = json!({"plot_id":original.id,"settings":original.settings,
        "display_ranges":{"x":[-2.0,3.0]}});
    s.dispatch("set_plot_axes", payload.clone()).unwrap();
    assert_eq!(plot(&s).axis_ranges.y, original.axis_ranges.y);
    let raw = plot(&s).axis_ranges.x.unwrap();
    assert!((raw[0] + 5.0*2.0_f64.sinh()).abs() < 1e-10);
    assert!((raw[1] - 5.0*3.0_f64.sinh()).abs() < 1e-10);
    let changed = plot(&s).clone();
    let mut invalid = payload;
    invalid["display_ranges"] = json!({"x":[1.,-1.]});
    assert!(s.dispatch("set_plot_axes", invalid).is_err());
    assert_eq!(plot(&s), &changed);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(plot(&s), &original);
}
