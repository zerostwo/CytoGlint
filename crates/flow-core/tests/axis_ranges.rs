use flow_core::{
    axis_ranges::AxisRanges,
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};
fn settings(x: usize, y: usize) -> Value {
    json!({"x":x,"y":y,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100})
}
fn fixture() -> (Session, String, String) {
    let mut s = Session::default();
    s.add_dataset(Dataset {
        name: "ranges".into(),
        channels: ["D1-A", "D2-A", "Time"]
            .into_iter()
            .map(|n| Channel {
                name: n.into(),
                label: n.into(),
                range: 1000.,
            })
            .collect(),
        columns: vec![
            vec![0., 10., 1000., 20., 30.],
            vec![100., 10., 2000., 20., 0.],
            vec![0., 1., 2., 3., 4.],
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    })
    .unwrap();
    let p = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot", json!({"plot_id":p,"settings":settings(0,1)}))
        .unwrap();
    s.dispatch(
        "create_plot",
        json!({"kind":"scatter","settings":settings(1,0)}),
    )
    .unwrap();
    let q = s.active().unwrap().active_plot_id.clone().unwrap();
    (s, p, q)
}
fn range(s: &mut Session, id: &str, x: Option<[f64; 2]>, y: Option<[f64; 2]>) {
    let p = s.samples[0].plots.iter().find(|p| p.id == id).unwrap();
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":id,"settings":p.settings,"axis_ranges":{"x":x,"y":y}}),
    )
    .unwrap();
}
fn view(s: &mut Session, id: &str) -> Value {
    s.dispatch("plot_view", json!({"plot_id":id})).unwrap()["data"].clone()
}
#[test]
fn automatic_bounds_scan_all_population_events_not_the_preview() {
    let (mut s, p, _) = fixture();
    s.samples[0].original.columns = vec![vec![0.; 201], vec![0.; 201], vec![0.; 201]];
    s.samples[0].original.columns[0][0] = 1000.;
    s.samples[0].original.columns[1][0] = 2000.;
    let v = view(&mut s, &p);
    assert_eq!(v["shown"], 100);
    assert_eq!(v["bounds"], json!([-40., 1040., -80., 2080.]));
    assert!(!v["indices"].as_array().unwrap().contains(&json!(0)));
    let mut st = settings(0, 1);
    st["max_points"] = json!(201);
    s.dispatch("set_plot", json!({"plot_id":p,"settings":st}))
        .unwrap();
    let full = view(&mut s, &p);
    assert_eq!(full["shown"], 201);
    assert_eq!(full["bounds"], v["bounds"]);
}
#[test]
fn ranges_follow_swapped_channels_and_replay_in_one_edit() {
    let (mut s, p, q) = fixture();
    let before = s.export_project().unwrap();
    let edits = s.edit_history.len();
    range(&mut s, &p, Some([5., 25.]), Some([7., 150.]));
    assert_eq!(view(&mut s, &p)["bounds"], json!([5., 25., 7., 150.]));
    assert_eq!(view(&mut s, &q)["bounds"], json!([7., 150., 5., 25.]));
    assert_eq!(s.edit_history.len(), edits + 1);
    let after = s.export_project().unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&after).unwrap()["version"],
        22
    );
    s.dispatch(
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":false}),
    )
    .unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
    let mut reopened = Session::default();
    reopened.import_project(&after).unwrap();
    assert_eq!(
        view(&mut reopened, &q)["bounds"],
        json!([7., 150., 5., 25.])
    );
}
#[test]
fn histogram_limits_exclude_offscreen_events_from_bins_not_from_analysis() {
    let (mut s, p, _) = fixture();
    s.dispatch(
        "create_plot",
        json!({"kind":"histogram","settings":settings(0,1)}),
    )
    .unwrap();
    let h = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":h,"name":"all finite","shape":{"type":"range","min":0.,"max":1000.}}),
    )
    .unwrap();
    let masks = s.samples[0].masks().unwrap();
    range(&mut s, &p, Some([10., 20.]), Some([1., 50.]));
    let v = view(&mut s, &h);
    assert_eq!(v["population_total"], 5);
    assert_eq!(v["histogram"]["included"], 2);
    assert_eq!(v["histogram"]["excluded"], 3);
    assert_eq!(v["display_excluded"], 0);
    assert_eq!(v["histogram"]["range_excluded"], 3);
    assert_eq!(
        v["histogram"]["bins"]
            .as_array()
            .unwrap()
            .iter()
            .map(|b| b["count"].as_u64().unwrap())
            .sum::<u64>(),
        2
    );
    assert_eq!(s.samples[0].masks().unwrap(), masks);
    range(&mut s, &h, Some([10., 20.]), Some([0., 8.]));
    assert_eq!(view(&mut s, &h)["bounds"], json!([10., 20., 0., 8.]));
    assert_eq!(view(&mut s, &p)["bounds"][3], json!(50.)); // count Y never propagates
}
#[test]
fn range_only_zoom_retains_ellipse_geometry_and_all_event_membership() {
    let (mut s, p, _) = fixture();
    s.dispatch("add_gate",json!({"plot_id":p,"name":"ellipse","shape":{"type":"ellipse","cx":15.,"cy":15.,"rx":9.,"ry":4.,"angle":0.3}})).unwrap();
    let gates = s.samples[0].gates.clone();
    let masks = s.samples[0].masks().unwrap();
    range(&mut s, &p, Some([10., 19.]), Some([12., 16.]));
    for (actual, old) in s.samples[0].gates.iter().zip(gates) {
        assert_eq!(
            actual.geometry().unwrap().shape,
            old.geometry().unwrap().shape
        );
        if let Some(frame) = &actual.geometry().unwrap().ellipse_frame {
            frame
                .validate_against(&actual.geometry().unwrap().shape)
                .unwrap();
        }
    }
    assert_eq!(s.samples[0].masks().unwrap(), masks);
}
#[test]
fn raw_ranges_transform_without_becoming_transformed_units_and_reset_per_channel() {
    let (mut s, p, _) = fixture();
    range(&mut s, &p, Some([1., 100.]), Some([5., 50.]));
    let mut st = settings(0, 1);
    st["x_transform"] = json!({"type":"log10"});
    s.dispatch("set_plot_axes", json!({"plot_id":p,"settings":st}))
        .unwrap();
    assert_eq!(view(&mut s, &p)["bounds"], json!([0., 2., 5., 50.]));
    assert_eq!(s.samples[0].plots[0].axis_ranges.x, Some([1., 100.]));
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":p,"settings":settings(1,1)}),
    )
    .unwrap();
    assert_eq!(
        s.samples[0].plots[0].axis_ranges,
        AxisRanges {
            x: None,
            y: Some([5., 50.])
        }
    );
}
#[test]
fn invalid_ranges_and_forged_downgrade_are_atomic() {
    let (mut s, p, _) = fixture();
    let before = s.export_project().unwrap();
    let history = s.edit_history.len();
    for limits in [
        json!({"x":[1.,1.]}),
        json!({"x":[2.,1.]}),
        json!({"x":[0.,1.],"unknown":true}),
        json!({"x":[0.,1.,2.]}),
    ] {
        assert!(s
            .dispatch(
                "set_plot_axes",
                json!({"plot_id":p,"settings":settings(0,1),"axis_ranges":limits})
            )
            .is_err());
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(s.edit_history.len(), history);
    }
    range(&mut s, &p, Some([-10., 10.]), None);
    let before = s.export_project().unwrap();
    let mut st = settings(0, 1);
    st["x_transform"] = json!({"type":"log10"});
    s.dispatch("set_plot_axes", json!({"plot_id":p,"settings":st}))
        .unwrap();
    assert_eq!(s.samples[0].plots[0].axis_ranges.x, Some([10., 11.]));
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    let mut doc: Value = serde_json::from_str(&before).unwrap();
    doc["version"] = json!(21);
    assert!(s
        .import_project(&doc.to_string())
        .unwrap_err()
        .contains("version 22"));
    assert_eq!(s.export_project().unwrap(), before);
    doc["version"] = json!(22);
    doc["session"]["samples"][0]["plots"][0]["axis_ranges"]["x"] = json!([2, 1]);
    assert!(s.import_project(&doc.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn subunit_range_expands_to_one_raw_unit_and_replays_all_recipients() {
    let (mut s, p, _) = fixture();
    s.dispatch(
        "create_plot",
        json!({"kind":"histogram","settings":settings(0,1)}),
    )
    .unwrap();
    let before = s.export_project().unwrap();
    let edits = s.edit_history.len();
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":p,"settings":settings(0,1),"axis_ranges":{"x":[0.,1e-323],"y":null}}),
    )
    .unwrap();
    assert_eq!(s.samples[0].plots[0].axis_ranges.x, Some([0., 1.]));
    assert_eq!(s.samples[0].plots[1].axis_ranges.y, Some([0., 1.]));
    assert_eq!(s.samples[0].plots[2].axis_ranges.x, Some([0., 1.]));
    assert_eq!(s.edit_history.len(), edits + 1);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
}
#[test]
fn auto_reset_propagates_resolved_source_limits_and_disabled_preference_is_local() {
    let (mut s, p, q) = fixture();
    range(&mut s, &p, Some([5., 25.]), Some([7., 150.]));
    range(&mut s, &p, None, None);
    let a = view(&mut s, &p)["bounds"].clone();
    let b = view(&mut s, &q)["bounds"].clone();
    assert_eq!(a, json!([b[2], b[3], b[0], b[1]]));
    assert!(s.samples[0].plots[0].axis_ranges.is_auto());
    assert!(!s.samples[0].plots[1].axis_ranges.is_auto());
    s.dispatch(
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":false}),
    )
    .unwrap();
    range(&mut s, &p, Some([5., 25.]), Some([7., 150.]));
    assert_eq!(view(&mut s, &q)["bounds"], b);
}
