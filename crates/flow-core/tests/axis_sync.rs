use flow_core::{
    model::{Channel, Dataset},
    numerics::Transform,
    session::Session,
};
use serde_json::{json, Value};

fn settings(x: usize, y: usize) -> Value {
    json!({"x":x,"y":y,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100})
}
fn setup() -> Session {
    let mut s = Session::default();
    s.add_dataset(Dataset {
        name: "axis boundary observations".into(),
        channels: ["D1-A", "D2-A", "Time"]
            .map(|name| Channel {
                name: name.into(),
                label: name.into(),
                range: 262144.,
            })
            .into(),
        columns: vec![
            vec![-100., -1., 0., 1., 2., 15., 25., 100.],
            vec![100., 25., 15., 2., 1., 0., -1., -100.],
            vec![0., 1., 2., 3., 4., 5., 6., 7.],
        ],
        unavailable_channels: Default::default(),
        metadata: Default::default(),
    })
    .unwrap();
    let id = active(&s);
    s.dispatch("set_plot", json!({"plot_id":id,"settings":settings(0,1)}))
        .unwrap();
    s
}
fn active(s: &Session) -> String {
    s.active().unwrap().active_plot_id.clone().unwrap()
}
fn create(s: &mut Session, x: usize, y: usize, kind: &str, pop: Option<&str>) -> String {
    s.dispatch(
        "create_plot",
        json!({"kind":kind,"settings":settings(x,y),"population_gate_id":pop}),
    )
    .unwrap();
    active(s)
}
fn tx(s: &Session, id: &str, axis: &str) -> Value {
    let p = s.samples[0].plots.iter().find(|p| p.id == id).unwrap();
    serde_json::to_value(if axis == "x" {
        &p.settings.x_transform
    } else {
        &p.settings.y_transform
    })
    .unwrap()
}
fn apply(s: &mut Session, id: &str, x: usize, y: usize, c: f64) {
    let mut st = settings(x, y);
    st["x_transform"] = json!({"type":"asinh","cofactor":c});
    st["y_transform"] = json!({"type":"asinh","cofactor":53.});
    s.dispatch("set_plot_axes", json!({"plot_id":id,"settings":st}))
        .unwrap();
}
#[test]
fn both_axes_cross_population_and_swapped_axes_form_one_replayable_edit() {
    let mut s = setup();
    let p = active(&s);
    s.dispatch("add_gate",json!({"plot_id":p,"name":"parent","shape":{"type":"rectangle","x_min":-1.,"x_max":25.,"y_min":-1.,"y_max":25.}})).unwrap();
    let parent = s.samples[0].gates[0].id.clone();
    let q = create(&mut s, 1, 0, "scatter", Some(&parent));
    let r = create(&mut s, 0, 1, "histogram", Some(&parent));
    s.dispatch(
        "add_gate",
        json!({"plot_id":r,"name":"child","shape":{"type":"range","min":1.,"max":25.}}),
    )
    .unwrap();
    let masks = s.samples[0].masks().unwrap();
    let before = s.export_project().unwrap();
    let history = s.edit_history.len();
    apply(&mut s, &p, 0, 1, 17.);
    assert_eq!(tx(&s, &q, "x"), json!({"type":"asinh","cofactor":53.}));
    assert_eq!(tx(&s, &q, "y"), json!({"type":"asinh","cofactor":17.}));
    assert_eq!(tx(&s, &r, "x"), tx(&s, &p, "x"));
    assert_eq!(tx(&s, &r, "y"), json!({"type":"linear"}));
    assert_eq!(s.samples[0].masks().unwrap(), masks);
    assert_eq!(s.edit_history.len(), history + 1);
    let after = s.export_project().unwrap();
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
    assert_eq!(reopened.samples[0].masks().unwrap(), masks);
    let a: Value = serde_json::from_str(&after).unwrap();
    let b: Value = serde_json::from_str(&before).unwrap();
    assert_eq!(
        a["session"]["samples"][0]["original"],
        b["session"]["samples"][0]["original"]
    );
}
#[test]
fn source_x_wins_same_channel_without_overwriting_own_y() {
    let mut s = setup();
    let p = create(&mut s, 0, 0, "scatter", None);
    let q = create(&mut s, 0, 0, "scatter", None);
    apply(&mut s, &p, 0, 0, 17.);
    assert_eq!(tx(&s, &q, "x"), tx(&s, &p, "x"));
    assert_eq!(tx(&s, &q, "y"), tx(&s, &p, "x"));
    assert_eq!(tx(&s, &p, "y"), json!({"type":"asinh","cofactor":53.}));
}
#[test]
fn time_and_other_samples_and_histogram_count_axes_are_excluded() {
    let mut s = setup();
    let p = create(&mut s, 0, 2, "scatter", None);
    let q = create(&mut s, 2, 0, "scatter", None);
    let data = s.samples[0].original.clone();
    s.add_dataset(data).unwrap();
    let other = serde_json::to_value(&s.samples[1]).unwrap();
    apply(&mut s, &p, 0, 2, 17.);
    assert_eq!(tx(&s, &q, "x"), json!({"type":"linear"}));
    assert_eq!(tx(&s, &q, "y"), tx(&s, &p, "x"));
    assert_eq!(serde_json::to_value(&s.samples[1]).unwrap(), other);
    let h = create(&mut s, 0, 1, "histogram", None); // belongs to the active second sample
    let count_axis = s.samples[1].plots[0].settings.y_transform.clone();
    let first = serde_json::to_value(&s.samples[0]).unwrap();
    apply(&mut s, &h, 0, 1, 23.);
    assert_eq!(serde_json::to_value(&s.samples[0]).unwrap(), first);
    let peer = &s.samples[1].plots[0];
    assert_eq!(peer.settings.y_transform, count_axis);
}
#[test]
fn local_api_disabled_preference_and_parameter_replacement_do_not_sync() {
    let mut s = setup();
    let p = active(&s);
    let q = create(&mut s, 0, 1, "scatter", None);
    let original = s.samples[0]
        .plots
        .iter()
        .find(|p| p.id == q)
        .unwrap()
        .clone();
    let mut st = settings(0, 1);
    st["x_transform"] = json!({"type":"asinh","cofactor":17.});
    s.dispatch("set_plot", json!({"plot_id":p,"settings":st}))
        .unwrap();
    assert_eq!(
        *s.samples[0].plots.iter().find(|p| p.id == q).unwrap(),
        original
    );
    s.dispatch(
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":false}),
    )
    .unwrap();
    apply(&mut s, &p, 0, 1, 23.);
    assert_eq!(
        *s.samples[0].plots.iter().find(|p| p.id == q).unwrap(),
        original
    );
    s.dispatch(
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":true}),
    )
    .unwrap();
    apply(&mut s, &p, 1, 0, 29.);
    assert_eq!(
        *s.samples[0].plots.iter().find(|p| p.id == q).unwrap(),
        original
    );
}
#[test]
fn inclusive_boundaries_survive_repeated_nonlinear_switches() {
    let mut s = setup();
    let p = active(&s);
    let q = create(&mut s, 0, 1, "histogram", None);
    s.dispatch(
        "add_gate",
        json!({"plot_id":q,"name":"inclusive","shape":{"type":"range","min":1.,"max":25.}}),
    )
    .unwrap();
    let masks = s.samples[0].masks().unwrap();
    assert_eq!(
        masks[0].as_slice().unwrap(),
        [false, false, false, true, true, true, true, false]
    );
    for transform in [
        json!({"type":"asinh","cofactor":17.}),
        json!({"type":"logicle","t":262144.,"w":0.5,"m":4.5,"a":0.}),
        json!({"type":"linear"}),
    ]
    .into_iter()
    .cycle()
    .take(18)
    {
        let mut st = settings(0, 1);
        st["x_transform"] = transform;
        s.dispatch("set_plot_axes", json!({"plot_id":p,"settings":st}))
            .unwrap();
        assert_eq!(s.samples[0].masks().unwrap(), masks);
    }
}
#[test]
fn invalid_recipient_boundary_rolls_back_source_targets_and_history() {
    let mut s = setup();
    let p = active(&s);
    let _q = create(&mut s, 0, 1, "scatter", None);
    let r = create(&mut s, 0, 1, "histogram", None);
    s.dispatch(
        "add_gate",
        json!({"plot_id":r,"name":"negative","shape":{"type":"range","min":-1.,"max":25.}}),
    )
    .unwrap();
    let before = s.export_project().unwrap();
    let history = s.edit_history.len();
    let mut st = settings(0, 1);
    st["x_transform"] = json!({"type":"log10"});
    assert!(s
        .dispatch("set_plot_axes", json!({"plot_id":p,"settings":st}))
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.edit_history.len(), history);
    assert!(s
        .dispatch(
            "set_plot_axes",
            json!({"plot_id":p,"settings":settings(0,1),"kind":"histogram"})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn editing_y_also_synchronizes_the_unchanged_source_x() {
    let mut s = setup();
    let p = active(&s);
    let mut st = settings(0, 1);
    st["x_transform"] = json!({"type":"asinh","cofactor":17.});
    s.dispatch("set_plot", json!({"plot_id":p,"settings":st}))
        .unwrap();
    let q = create(&mut s, 0, 1, "scatter", None);
    apply(&mut s, &p, 0, 1, 17.);
    assert_eq!(tx(&s, &q, "x"), tx(&s, &p, "x"));
    assert_eq!(tx(&s, &q, "y"), tx(&s, &p, "y"));
}

#[test]
fn between_event_thresholds_are_not_rounded_to_f32() {
    let mut s = setup();
    let p = active(&s);
    let q = create(&mut s, 0, 1, "histogram", None);
    let min = 1.00000001;
    s.dispatch(
        "add_gate",
        json!({"plot_id":q,"name":"between events","shape":{"type":"range","min":min,"max":25.}}),
    )
    .unwrap();
    let expected = s.samples[0].masks().unwrap();
    assert!(!expected[0].as_slice().unwrap()[3]);
    apply(&mut s, &p, 0, 1, 17.);
    assert_eq!(s.samples[0].masks().unwrap(), expected);
    let g = s.samples[0].gates[0].geometry().unwrap();
    let flow_core::gates::Shape::Range { min: actual, .. } = g.shape else {
        panic!("range required")
    };
    assert_eq!(
        actual,
        Transform::Asinh { cofactor: 17. }.forward(min).unwrap()
    );
}

#[test]
fn ellipse_recipient_maps_and_replays_with_the_whole_edit() {
    let mut s = setup();
    let p = active(&s);
    let q = create(&mut s, 0, 1, "scatter", None);
    s.dispatch("add_gate",json!({"plot_id":q,"name":"ellipse","shape":{"type":"ellipse","cx":1.,"cy":1.,"rx":2.,"ry":1.,"angle":0.}})).unwrap();
    let before = s.export_project().unwrap();
    let history = s.edit_history.len();
    let mut st = settings(0, 1);
    st["x_transform"] = json!({"type":"asinh","cofactor":17.});
    s.dispatch("set_plot_axes", json!({"plot_id":p,"settings":st}))
        .unwrap();
    assert_eq!(tx(&s, &q, "x"), tx(&s, &p, "x"));
    let geometry = s.samples[0].gates[0].geometry().unwrap();
    geometry
        .ellipse_frame
        .as_ref()
        .unwrap()
        .validate_against(&geometry.shape)
        .unwrap();
    let after = s.export_project().unwrap();
    assert_ne!(after, before);
    assert_eq!(s.edit_history.len(), history + 1);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
}

#[test]
fn unavailable_highlight_does_not_block_available_population_axes() {
    let mut s = setup();
    let p = active(&s);
    let q = create(&mut s, 0, 1, "scatter", None);
    let sample = &mut s.samples[0];
    sample.original.columns[2].clear();
    sample
        .original
        .unavailable_channels
        .insert(2, "Missing highlight values".into());
    sample.gates.push(flow_core::session::Gate {
        id: "missing-highlight".into(),
        name: "Missing highlight".into(),
        parent_id: None,
        definition: flow_core::session::GateDefinition::Geometry(
            flow_core::session::GeometricGate {
                shape: flow_core::gates::Shape::Range { min: 0., max: 1. },
                x: 2,
                y: 2,
                x_transform: Transform::Linear,
                y_transform: Transform::Linear,
                owner_plot_id: None,
                dynamic_axes: false,
                ellipse_frame: None,
                polygon_rule: None,
            },
        ),
    });
    sample
        .plots
        .iter_mut()
        .find(|plot| plot.id == p)
        .unwrap()
        .selected_gate_id = Some("missing-highlight".into());
    apply(&mut s, &p, 0, 1, 17.);
    assert_eq!(tx(&s, &q, "x"), tx(&s, &p, "x"));
    assert!(s.samples[0].masks().unwrap()[0].as_slice().is_err());
}
