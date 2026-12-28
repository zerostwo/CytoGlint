//! Per-edit scale synchronization must not change the legacy emission preference.
//! Exercise the production JSON command boundary, including project persistence.
use flow_core::{
    model::{Channel, Dataset},
    numerics::Transform,
    plots::PlotState,
    session::Session,
};
use serde_json::{json, Value};

fn data(name: &str) -> Dataset {
    Dataset {
        name: name.into(),
        channels: ["D1-A", "D2-A", "FSC-A", "Time"]
            .map(|name| Channel {
                name: name.into(),
                label: name.into(),
                range: 262144.,
            })
            .into(),
        columns: vec![
            vec![1., 2., 5., 10., 20., 40., 100., 900.],
            vec![120., 90., 70., 50., 30., 10., 3., 1.],
            vec![25., 50., 75., 100., 125., 150., 175., 200.],
            vec![0., 1., 2., 3., 4., 5., 6., 7.],
        ],
        unavailable_channels: Default::default(),
        metadata: Default::default(),
    }
}

fn settings(x: usize, y: usize) -> Value {
    json!({"x":x,"y":y,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100})
}

fn call(s: &mut Session, command: &str, payload: Value) -> Value {
    s.dispatch(command, payload)
        .unwrap_or_else(|e| panic!("{command}: {e}"))
}

fn reuse(s: &mut Session, value: bool) {
    call(
        s,
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":value}),
    );
}

fn active(s: &Session) -> String {
    s.active().unwrap().active_plot_id.clone().unwrap()
}

fn plot<'a>(s: &'a Session, id: &str) -> &'a PlotState {
    s.active()
        .unwrap()
        .plots
        .iter()
        .find(|p| p.id == id)
        .unwrap()
}

fn fixture(pref: bool) -> (Session, String) {
    let mut s = Session::default();
    // Both tubes have the same channel names, indices, values, and axes.
    for name in ["other tube", "edited tube"] {
        s.add_dataset(data(name)).unwrap();
        let id = active(&s);
        call(
            &mut s,
            "set_plot",
            json!({
                "plot_id":id,"settings":settings(0,1),
                "axis_ranges":{"x":[1.,100.],"y":[2.,140.]}
            }),
        );
    }
    reuse(&mut s, pref);
    let id = active(&s);
    (s, id)
}

fn create(
    s: &mut Session,
    kind: &str,
    axes: Value,
    x: [f64; 2],
    y: [f64; 2],
    parent: Option<&str>,
) -> String {
    call(
        s,
        "create_plot",
        json!({
            "kind":kind,"settings":axes,"population_gate_id":parent,
            "axis_initialization":"explicit","axis_ranges":{"x":x,"y":y}
        }),
    );
    active(s)
}

fn bounds(s: &mut Session, id: &str) -> [f64; 4] {
    let result = call(s, "plot_view", json!({"plot_id":id}));
    assert_eq!(result["data"]["available"], true);
    serde_json::from_value(result["data"]["bounds"].clone()).unwrap()
}

fn add_gate(s: &mut Session, id: &str, name: &str, shape: Value) -> String {
    call(
        s,
        "add_gate",
        json!({"plot_id":id,"name":name,"shape":shape}),
    );
    s.active().unwrap().gates.last().unwrap().id.clone()
}

#[test]
fn omitted_flag_keeps_legacy_whole_pair_reuse_while_false_forces_a_local_edit() {
    for (pref, flag) in [
        (true, None),
        (false, None),
        (true, Some(false)),
        (false, Some(false)),
    ] {
        let (mut s, p) = fixture(pref);
        let mut swapped = settings(1, 0);
        swapped["x_transform"] = json!({"type":"asinh","cofactor":7.});
        let peer = create(&mut s, "density", swapped, [3., 300.], [4., 400.], None);
        let before = plot(&s, &peer).clone();
        let mut input = json!({"plot_id":p,"settings":settings(0,1),
            "axis_ranges":{"x":[5.,200.],"y":[2.,140.]}});
        input["settings"]["x_transform"] = json!({"type":"asinh","cofactor":17.});
        if let Some(value) = flag {
            input["synchronize_scale"] = json!(value);
        }
        call(&mut s, "set_plot_axes", input);
        let source = plot(&s, &p);
        assert_eq!(
            source.settings.x_transform,
            Transform::Asinh { cofactor: 17. }
        );
        assert_eq!(source.axis_ranges.x, Some([5., 200.]));
        let recipient = plot(&s, &peer);
        if pref && flag.is_none() {
            // Legacy reuse synchronizes the untouched Y as well as the edited X.
            assert_eq!(recipient.settings.x_transform, source.settings.y_transform);
            assert_eq!(recipient.axis_ranges.x, source.axis_ranges.y);
            assert_eq!(recipient.settings.y_transform, source.settings.x_transform);
            assert_eq!(recipient.axis_ranges.y, source.axis_ranges.x);
        } else {
            assert_eq!(recipient, &before);
        }
        assert_eq!(s.emission_axis_preferences.reuse_across_populations, pref);
    }
}

#[test]
fn explicit_sync_uses_only_changed_channels_across_populations_even_on_hidden_plots() {
    for preference in [false, true] {
        let (mut s, p) = fixture(preference);
        let parent = add_gate(
            &mut s,
            &p,
            "parent",
            json!({"type":"rectangle","x_min":1.,"x_max":40.,"y_min":1.,"y_max":140.}),
        );
        let mut swapped = settings(1, 0);
        swapped["x_transform"] = json!({"type":"asinh","cofactor":11.});
        let peer = create(
            &mut s,
            "scatter",
            swapped,
            [1., 555.],
            [1., 210.],
            Some(&parent),
        );
        let h = create(
            &mut s,
            "histogram",
            settings(0, 1),
            [1., 111.],
            [0., 42.],
            Some(&parent),
        );
        add_gate(
            &mut s,
            &h,
            "child",
            json!({"type":"range","min":2.,"max":40.}),
        );
        let other = create(
            &mut s,
            "density",
            settings(1, 2),
            [1., 313.],
            [0., 700.],
            None,
        );
        call(
            &mut s,
            "set_plot_visible",
            json!({"plot_id":peer,"visible":false}),
        );
        let untouched_plot = plot(&s, &other).clone();
        let untouched_tube = serde_json::to_value(&s.samples[0]).unwrap();
        let before = s.export_project().unwrap();
        let edits = s.edit_history.len();
        let masks = s.active().unwrap().masks().unwrap();
        let mut axes = settings(0, 1);
        axes["x_transform"] = json!({"type":"asinh","cofactor":17.});
        call(
            &mut s,
            "set_plot_axes",
            json!({
                "plot_id":p,"settings":axes,"synchronize_scale":true,
                "axis_ranges":{"x":[-10.,250.],"y":[2.,140.]}
            }),
        );
        let q = plot(&s, &peer);
        assert!(!q.visible);
        assert_eq!(q.population_gate_id.as_ref(), Some(&parent));
        assert_eq!(q.settings.y_transform, Transform::Asinh { cofactor: 17. });
        assert_eq!(q.axis_ranges.y, Some([-10., 250.]));
        assert_eq!(q.settings.x_transform, Transform::Asinh { cofactor: 11. });
        assert_eq!(q.axis_ranges.x, Some([1., 555.]));
        let hist = plot(&s, &h);
        assert_eq!(hist.settings.x_transform, q.settings.y_transform);
        assert_eq!(hist.axis_ranges.x, q.axis_ranges.y);
        assert_eq!(hist.settings.y_transform, Transform::Linear);
        assert_eq!(hist.axis_ranges.y, Some([0., 42.]));
        assert_eq!(plot(&s, &other), &untouched_plot);
        assert_eq!(serde_json::to_value(&s.samples[0]).unwrap(), untouched_tube);
        assert_eq!(s.active().unwrap().masks().unwrap(), masks);
        assert_eq!(s.edit_history.len(), edits + 1);
        assert_eq!(
            s.emission_axis_preferences.reuse_across_populations,
            preference
        );

        let after = s.export_project().unwrap();
        reuse(&mut s, !preference);
        call(&mut s, "undo_edit", json!({}));
        assert_eq!(s.export_project().unwrap(), before);
        call(&mut s, "redo_edit", json!({}));
        assert_eq!(s.export_project().unwrap(), after);

        let mut restored = Session::default();
        restored.import_project(&after).unwrap();
        for id in [&p, &peer, &h, &other] {
            assert_eq!(plot(&restored, id), plot(&s, id));
        }
        assert_eq!(restored.active().unwrap().masks().unwrap(), masks);
    }
}

#[test]
fn histogram_gestures_sync_display_x_in_raw_units_but_never_sync_counts() {
    let (mut s, p) = fixture(false);
    let swapped = create(
        &mut s,
        "density",
        settings(1, 0),
        [1., 200.],
        [1., 300.],
        None,
    );
    let mut hist_axes = settings(0, 1);
    hist_axes["x_transform"] = json!({"type":"log10"});
    let h = create(
        &mut s,
        "histogram",
        hist_axes.clone(),
        [1., 100.],
        [0., 12.],
        None,
    );
    let source = plot(&s, &p).clone();
    let peer = plot(&s, &swapped).clone();

    call(
        &mut s,
        "set_plot_axes",
        json!({
            "plot_id":h,"settings":hist_axes,"display_ranges":{"y":[0.,23.]},"synchronize_scale":true
        }),
    );
    assert_eq!(plot(&s, &h).axis_ranges.y, Some([0., 23.]));
    assert_eq!(plot(&s, &p), &source);
    assert_eq!(plot(&s, &swapped), &peer);

    call(
        &mut s,
        "set_plot_axes",
        json!({
            "plot_id":h,"settings":hist_axes,"display_ranges":{"x":[1.,3.]},"synchronize_scale":true
        }),
    );
    assert_eq!(plot(&s, &h).axis_ranges.x, Some([10., 1000.]));
    assert_eq!(bounds(&mut s, &h), [1., 3., 0., 23.]);
    assert_eq!(plot(&s, &p).settings.x_transform, Transform::Log10);
    assert_eq!(plot(&s, &p).axis_ranges.x, Some([10., 1000.]));
    assert_eq!(plot(&s, &swapped).settings.y_transform, Transform::Log10);
    assert_eq!(plot(&s, &swapped).axis_ranges.y, Some([10., 1000.]));
    assert_eq!(bounds(&mut s, &swapped), [1., 200., 1., 3.]);
    assert_eq!(bounds(&mut s, &p), [1., 3., 2., 140.]);
}

#[test]
fn source_auto_is_live_but_other_populations_receive_its_resolved_visible_range() {
    let (mut s, p) = fixture(false);
    let parent = add_gate(
        &mut s,
        &p,
        "small subset",
        json!({"type":"rectangle","x_min":1.,"x_max":20.,"y_min":0.,"y_max":140.}),
    );
    let peer = create(
        &mut s,
        "density",
        settings(1, 0),
        [1., 777.],
        [4., 80.],
        Some(&parent),
    );
    // Only source X is reset. The 900-valued outlier is absent from the target population.
    call(
        &mut s,
        "set_plot_axes",
        json!({
            "plot_id":p,"settings":settings(0,1),"axis_ranges":{"x":null,"y":[2.,140.]},
            "synchronize_scale":true
        }),
    );
    let from = bounds(&mut s, &p);
    assert!(from[1] >= 900.);
    assert_eq!(plot(&s, &p).axis_ranges.x, None);
    assert_eq!(plot(&s, &peer).axis_ranges.y, Some([from[0], from[1]]));
    assert_eq!(bounds(&mut s, &peer), [1., 777., from[0], from[1]]);
    let other = plot(&s, &peer).clone();
    // No changed channel. In particular Y must not overwrite the target's X.
    call(
        &mut s,
        "set_plot_axes",
        json!({
            "plot_id":p,"settings":settings(0,1),"axis_ranges":{"x":null,"y":[2.,140.]},
            "synchronize_scale":true
        }),
    );
    assert_eq!(plot(&s, &peer), &other);
}

#[test]
fn unchanged_transforms_preserve_both_gate_definitions_and_event_masks_exactly() {
    let (mut s, p) = fixture(true);
    let peer = create(
        &mut s,
        "scatter",
        settings(1, 0),
        [2., 100.],
        [3., 777.],
        None,
    );
    for (owner, name) in [(&p, "source"), (&peer, "recipient")] {
        add_gate(
            &mut s,
            owner,
            name,
            json!({
                "type":"ellipse","cx":20.,"cy":34.,"rx":11.,"ry":9.,"angle":0.3
            }),
        );
    }
    let gates = s.active().unwrap().gates.clone();
    let masks = s.active().unwrap().masks().unwrap();
    for sync in [false, true] {
        let upper = if sync { 155. } else { 145. };
        call(
            &mut s,
            "set_plot_axes",
            json!({
                "plot_id":p,"settings":settings(0,1),"display_ranges":{"y":[1.,upper]},
                "synchronize_scale":sync
            }),
        );
        assert_eq!(plot(&s, &p).axis_ranges.y, Some([1., upper]));
        assert_eq!(
            plot(&s, &peer).axis_ranges.x,
            Some(if sync { [1., upper] } else { [2., 100.] })
        );
        assert_eq!(plot(&s, &peer).axis_ranges.y, Some([3., 777.]));
        assert_eq!(s.active().unwrap().gates, gates);
        assert_eq!(s.active().unwrap().masks().unwrap(), masks);
    }
}

#[test]
fn invalid_inputs_and_recipient_failures_preserve_project_and_redo() {
    let (mut s, p) = fixture(false);
    let peer = create(
        &mut s,
        "scatter",
        settings(1, 0),
        [1., 140.],
        [2., 250.],
        None,
    );
    let h = create(
        &mut s,
        "histogram",
        settings(0, 1),
        [2., 120.],
        [0., 15.],
        None,
    );
    // A later recipient's negative threshold cannot be represented in log10.
    add_gate(
        &mut s,
        &h,
        "negative threshold",
        json!({"type":"range","min":-1.,"max":25.}),
    );
    call(
        &mut s,
        "set_plot_axes",
        json!({
            "plot_id":p,"settings":settings(0,1),"local_viewport":true,
            "display_ranges":{"x":[1.,888.]},"synchronize_scale":false
        }),
    );
    assert_eq!(plot(&s, &p).axis_ranges.x, Some([1., 888.]));
    assert_eq!(plot(&s, &peer).axis_ranges.y, Some([2., 250.]));
    call(&mut s, "undo_edit", json!({}));
    let before = s.export_project().unwrap();
    let history = (s.edit_history.len(), s.edit_future.len());
    // The source accepts this exact transform. Only propagation to the
    // histogram's negative threshold should reject the transaction.
    let mut log_scale = settings(0, 1);
    log_scale["x_transform"] = json!({"type":"log10"});
    let mut local = s.clone();
    call(
        &mut local,
        "set_plot_axes",
        json!({"plot_id":p,"settings":log_scale,"synchronize_scale":false}),
    );
    assert_eq!(plot(&local, &p).settings.x_transform, Transform::Log10);
    assert_eq!(plot(&local, &h), plot(&s, &h));
    for invalid in [
        json!({"synchronize_scale":true,"local_viewport":true,"display_ranges":{"x":[2.,13.]}}),
        json!({"synchronize_scale":null,"display_ranges":{"x":[2.,13.]}}),
        json!({"synchronize_scale":"false","axis_ranges":{"x":[1.,10.]}}),
        json!({"synchronize_scale":true,"axis_ranges":{"x":[19.,2.]}}),
        json!({"synchronize_scale":true,"axis_ranges":{"x":[1.,2.]},"display_ranges":{"y":[1.,10.]}}),
        json!({"synchronize_scale":true,"settings":log_scale}),
    ] {
        let mut query = json!({"plot_id":p,"settings":settings(0,1)});
        query
            .as_object_mut()
            .unwrap()
            .extend(invalid.as_object().unwrap().clone());
        assert!(
            s.dispatch("set_plot_axes", query).is_err(),
            "accepted {invalid}"
        );
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!((s.edit_history.len(), s.edit_future.len()), history);
    }
    call(&mut s, "redo_edit", json!({}));
    assert_eq!(plot(&s, &p).axis_ranges.x, Some([1., 888.]));
}

#[test]
fn reused_parameter_on_both_axes_uses_changed_y_and_rejects_conflicting_scales() {
    let (mut s, peer) = fixture(false);
    let p = create(
        &mut s,
        "scatter",
        settings(0, 0),
        [1., 200.],
        [1., 200.],
        None,
    );
    call(
        &mut s,
        "set_plot_axes",
        json!({
            "plot_id":p,"settings":settings(0,0),"axis_ranges":{"x":[1.,200.],"y":[4.,125.]},
            "synchronize_scale":true
        }),
    );
    assert_eq!(plot(&s, &peer).axis_ranges.x, Some([4., 125.]));
    assert_eq!(plot(&s, &peer).axis_ranges.y, Some([2., 140.]));
    let before = s.export_project().unwrap();
    let edits = s.edit_history.len();
    let mut different = settings(0, 0);
    different["y_transform"] = json!({"type":"asinh","cofactor":43.});
    for (axes, ranges) in [
        (settings(0, 0), json!({"x":[9.,400.],"y":[9.,500.]})),
        (different, json!({"x":[9.,400.],"y":[9.,400.]})),
    ] {
        assert!(s
            .dispatch(
                "set_plot_axes",
                json!({
                    "plot_id":p,"settings":axes,"axis_ranges":ranges,"synchronize_scale":true
                })
            )
            .is_err());
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(s.edit_history.len(), edits);
    }
}

#[test]
fn replacing_a_parameter_is_local_while_an_explicit_linear_time_window_can_sync() {
    let (mut s, p) = fixture(true);
    let peer = create(
        &mut s,
        "scatter",
        settings(2, 3),
        [1., 400.],
        [0., 8.],
        None,
    );
    let other = plot(&s, &peer).clone();
    call(
        &mut s,
        "set_plot_axes",
        json!({
            "plot_id":p,"settings":settings(2,1),"synchronize_scale":true
        }),
    );
    assert_eq!(plot(&s, &peer), &other);
    let t = create(
        &mut s,
        "scatter",
        settings(3, 1),
        [0., 10.],
        [2., 200.],
        None,
    );
    call(
        &mut s,
        "set_plot_axes",
        json!({
            "plot_id":t,"settings":settings(3,1),"axis_ranges":{"x":[2.,6.],"y":[2.,200.]},
            "synchronize_scale":true
        }),
    );
    assert_eq!(plot(&s, &peer).axis_ranges.y, Some([2., 6.]));
    assert_eq!(plot(&s, &peer).settings.y_transform, Transform::Linear);
    assert_eq!(plot(&s, &peer).axis_ranges.x, other.axis_ranges.x);
}

#[test]
fn equal_logicle_width_still_transfers_the_changed_below_zero_setting() {
    let (mut s, p) = fixture(false);
    let peer = create(
        &mut s,
        "scatter",
        settings(1, 0),
        [1., 900.],
        [1., 500.],
        None,
    );
    let mut axes = settings(0, 1);
    axes["x_transform"] = json!({"type":"logicle","t":262144.,"m":4.5,"w":0.5,"a":0.});
    let mut previous = None;
    for magnitude in [0., 1.] {
        call(
            &mut s,
            "set_plot_axes",
            json!({
                "plot_id":p,"settings":axes,"logicle":{"axis":"x","mode":"below_zero","magnitude":magnitude},
                "synchronize_scale":true
            }),
        );
        let source = plot(&s, &p);
        let target = plot(&s, &peer);
        if let Some(old) = previous {
            assert_eq!(source.settings.x_transform, old);
        }
        previous = Some(source.settings.x_transform.clone());
        assert_eq!(target.settings.y_transform, source.settings.x_transform);
        assert_eq!(
            target.logicle_settings[&0]
                .source
                .as_ref()
                .unwrap()
                .below_zero,
            magnitude
        );
        assert_eq!(target.axis_ranges.x, Some([1., 900.]));
    }
}

#[test]
fn changing_only_a_logicle_viewport_does_not_create_parameter_settings() {
    let (mut s, _) = fixture(false);
    let transform = json!({"type":"logicle","t":262144.,"m":4.5,"w":0.5,"a":0.});
    let mut source = settings(2, 1);
    source["x_transform"] = transform.clone();
    let mut target = settings(1, 2);
    target["y_transform"] = transform;
    // Explicit plot settings can exist without a saved per-channel Logicle configuration.
    let p = create(
        &mut s,
        "scatter",
        source.clone(),
        [-10., 300.],
        [0., 200.],
        None,
    );
    let peer = create(&mut s, "scatter", target, [1., 400.], [-20., 250.], None);
    assert!(plot(&s, &p).logicle_settings.is_empty());
    assert!(plot(&s, &peer).logicle_settings.is_empty());
    call(
        &mut s,
        "set_plot_axes",
        json!({
            "plot_id":p, "settings":source, "display_ranges":{"x":[0.11,0.12]},
            "synchronize_scale":true
        }),
    );
    let b = bounds(&mut s, &p);
    assert!((b[0] - 0.11).abs() < 1e-10 && (b[1] - 0.12).abs() < 1e-10);
    assert_eq!(bounds(&mut s, &peer), [1., 400., b[0], b[1]]);
    assert_eq!(plot(&s, &peer).axis_ranges.y, plot(&s, &p).axis_ranges.x);
    assert!(plot(&s, &p).logicle_settings.is_empty());
    assert!(plot(&s, &peer).logicle_settings.is_empty());
}
