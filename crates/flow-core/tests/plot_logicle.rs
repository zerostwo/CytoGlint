use flow_core::{
    model::{Channel, Dataset},
    numerics::Transform,
    plots::PlotState,
    session::Session,
};
use serde_json::{json, Value};

fn setup() -> Session {
    let mut s = Session::default();
    s.add_dataset(Dataset {
        name: "parameter memory".into(),
        channels: ["D1-A", "D2-A", "Time"]
            .map(|name| Channel {
                name: name.into(),
                label: name.into(),
                range: 65536.,
            })
            .into(),
        columns: vec![
            vec![-100., -25., -1., 0., 1., 25., 100., 200.],
            vec![-200., -50., -2., 0., 2., 50., 200., 400.],
            vec![0., 1., 2., 3., 4., 5., 6., 7.],
        ],
        unavailable_channels: Default::default(),
        metadata: Default::default(),
    })
    .unwrap();
    s.dispatch(
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":false}),
    )
    .unwrap();
    s
}
fn plot(s: &Session) -> &PlotState {
    &s.samples[0].plots[0]
}
fn apply(s: &mut Session, settings: Value, intent: Value) {
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":plot(s).id,"settings":settings,"logicle":intent}),
    )
    .unwrap();
}
fn manual(s: &mut Session, axis: &str, magnitude: f64) {
    let mut settings = serde_json::to_value(&plot(s).settings).unwrap();
    settings[format!("{axis}_transform")] =
        json!({"type":"logicle","t":65536.,"m":4.5,"w":0.5,"a":0.});
    apply(
        s,
        settings,
        json!({"axis":axis,"mode":"below_zero","magnitude":magnitude}),
    );
}
fn select(s: &mut Session, channel: usize) {
    let mut settings = serde_json::to_value(&plot(s).settings).unwrap();
    settings["x"] = json!(channel);
    apply(s, settings, json!({"axis":"x","mode":"restore"}));
}
fn near(a: f64, b: f64) {
    assert!((a - b).abs() < 1e-10 * b.abs().max(1.), "{a} != {b}");
}

#[test]
fn manual_width_uses_acquisition_range_and_independent_vendor_formula() {
    let mut s = setup();
    s.dispatch(
        "set_plot",
        json!({"plot_id":plot(&s).id,"axis_ranges":{"x":[-300.,400.],"y":null}}),
    )
    .unwrap();
    let raw = serde_json::to_value(&s.samples[0].original).unwrap();
    manual(&mut s, "x", 100.);
    let Transform::Logicle { t, w, m, a } = plot(&s).settings.x_transform else {
        panic!()
    };
    near(m, 65536_f64.log10());
    near(w, (100_f64.ln() + 1.) / (2. * 10_f64.ln()));
    // Independent evaluation of the source inverse at M, with P solving
    // W=2P log10(P)/(P+1), not the implementation's normalized T=range shortcut.
    near(t, 65884.7551216215);
    near(a, 0.);
    assert_eq!(plot(&s).axis_ranges.x, Some([-300., 400.]));
    assert_eq!(serde_json::to_value(&s.samples[0].original).unwrap(), raw);
    assert!(s.samples[0].working.is_none());
}

#[test]
fn independent_parameters_restore_across_switch_type_reopen_and_history() {
    let mut s = setup();
    manual(&mut s, "x", 100.);
    let first = plot(&s).settings.x_transform.clone();
    select(&mut s, 1);
    manual(&mut s, "x", 500.);
    let second = plot(&s).settings.x_transform.clone();
    assert_ne!(first, second);
    let before = s.export_project().unwrap();
    let history = s.edit_history.len();
    select(&mut s, 0);
    assert_eq!(plot(&s).settings.x_transform, first);
    assert_eq!(s.edit_history.len(), history + 1);
    let after = s.export_project().unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
    let mut reopened = Session::default();
    reopened.import_project(&after).unwrap();
    select(&mut reopened, 1);
    assert_eq!(plot(&reopened).settings.x_transform, second);
    let mut settings = serde_json::to_value(&plot(&reopened).settings).unwrap();
    settings["x_transform"] = json!({"type":"linear"});
    apply(&mut reopened, settings.clone(), Value::Null);
    settings["x_transform"] = json!({"type":"logicle","t":262144.,"m":4.5,"w":0.5,"a":0.});
    apply(
        &mut reopened,
        settings,
        json!({"axis":"x","mode":"restore"}),
    );
    assert_eq!(plot(&reopened).settings.x_transform, second);
}

#[test]
fn manual_same_parameter_on_both_axes_shares_setting() {
    let mut s = setup();
    manual(&mut s, "x", 100.);
    let mut settings = serde_json::to_value(&plot(&s).settings).unwrap();
    settings["y"] = json!(0);
    settings["y_transform"] = settings["x_transform"].clone();
    apply(
        &mut s,
        settings,
        json!({"axis":"y","mode":"below_zero","magnitude":300.}),
    );
    assert_eq!(plot(&s).settings.x_transform, plot(&s).settings.y_transform);
    assert_eq!(
        plot(&s).logicle_settings[&0]
            .source
            .as_ref()
            .unwrap()
            .below_zero,
        300.
    );
}

#[test]
fn explicit_advanced_parameters_remain_an_extension_without_false_source_metadata() {
    let mut s = setup();
    manual(&mut s, "x", 100.);
    let mut settings = serde_json::to_value(&plot(&s).settings).unwrap();
    settings["x_transform"] = json!({"type":"logicle","t":123456.,"m":4.5,"w":0.7,"a":0.});
    apply(&mut s, settings, Value::Null);
    let custom = plot(&s).settings.x_transform.clone();
    assert!(plot(&s).logicle_settings[&0].source.is_none());
    select(&mut s, 1);
    select(&mut s, 0);
    assert_eq!(plot(&s).settings.x_transform, custom);
}

#[test]
fn full_population_automatic_and_control_switch_do_not_reuse_other_channels_width() {
    let mut s = setup();
    manual(&mut s, "x", 100.);
    select(&mut s, 1);
    manual(&mut s, "x", 1000.);
    select(&mut s, 0);
    s.samples[0].compensation_control = true;
    select(&mut s, 1);
    let expected = flow_core::auto_gate_histogram::source_auto_logicle(
        &s.samples[0].original.columns[1],
        65536.,
    )
    .unwrap();
    assert_eq!(plot(&s).settings.x_transform, expected.transform);
    assert_ne!(
        plot(&s).logicle_settings[&1]
            .source
            .as_ref()
            .unwrap()
            .below_zero,
        1000.
    );
}

#[test]
fn automatic_uses_own_population_not_preview_budget_or_selected_highlight() {
    let mut s = setup();
    for column in &mut s.samples[0].original.columns {
        *column = column.repeat(200);
    }
    let mut settings = plot(&s).settings.clone();
    settings.x_transform = Transform::Linear;
    settings.y_transform = Transform::Linear;
    settings.max_points = 100;
    s.dispatch(
        "set_plot",
        json!({"plot_id":plot(&s).id,"settings":settings}),
    )
    .unwrap();
    s.dispatch("add_gate",json!({"plot_id":plot(&s).id,"name":"positive","shape":{"type":"range","min":0.,"max":1000.}})).unwrap();
    let gate = s.samples[0].gates[0].id.clone();
    s.dispatch(
        "create_plot",
        json!({"settings":settings,"kind":"histogram","population_gate_id":gate}),
    )
    .unwrap();
    let p = s.samples[0].plots.last().unwrap();
    let pid = p.id.clone();
    let mut next = serde_json::to_value(&p.settings).unwrap();
    next["x_transform"] = json!({"type":"logicle","t":65536.,"m":4.5,"w":0.5,"a":0.});
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":pid,"settings":next,"logicle":{"axis":"x","mode":"automatic"}}),
    )
    .unwrap();
    let p = s.samples[0].plots.last().unwrap();
    assert_eq!(
        p.logicle_settings[&0].source.as_ref().unwrap().below_zero,
        0.
    );
}

#[test]
fn sync_copies_source_setting_to_swapped_axes_and_preserves_raw_gate_membership() {
    let mut s = setup();
    let id = plot(&s).id.clone();
    let mut settings = plot(&s).settings.clone();
    settings.x = 1;
    settings.y = 0;
    settings.x_transform = Transform::Linear;
    settings.y_transform = Transform::Linear;
    s.dispatch("create_plot", json!({"settings":settings}))
        .unwrap();
    let recipient = s.samples[0].plots[1].id.clone();
    s.dispatch("add_gate",json!({"plot_id":recipient,"name":"box","shape":{"type":"rectangle","x_min":-201.,"x_max":401.,"y_min":-30.,"y_max":110.}})).unwrap();
    let masks = s.samples[0].masks().unwrap();
    s.dispatch(
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":true}),
    )
    .unwrap();
    manual(&mut s, "x", 100.);
    let p = &s.samples[0].plots[1];
    assert_eq!(p.settings.y_transform, plot(&s).settings.x_transform);
    assert_eq!(p.logicle_settings[&0], plot(&s).logicle_settings[&0]);
    assert_eq!(s.samples[0].masks().unwrap(), masks);
    assert_eq!(plot(&s).id, id);
}

#[test]
fn invalid_intent_or_saved_setting_rolls_back_without_new_history() {
    let mut s = setup();
    manual(&mut s, "x", 100.);
    let before = s.export_project().unwrap();
    let count = s.edit_history.len();
    for intent in [
        json!({"axis":"x","mode":"below_zero","magnitude":-1.}),
        json!({"axis":"x","mode":"below_zero","magnitude":2147483648_f64}),
        json!({"axis":"z","mode":"restore"}),
        json!({"axis":"x","mode":"restore","extra":true}),
    ] {
        assert!(s
            .dispatch(
                "set_plot_axes",
                json!({"plot_id":plot(&s).id,"settings":plot(&s).settings,"logicle":intent})
            )
            .is_err());
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(s.edit_history.len(), count);
    }
    let project: Value = serde_json::from_str(&before).unwrap();
    assert_eq!(project["version"], 25);
    for mutation in 0..4 {
        let mut bad = project.clone();
        match mutation {
            0 => bad["version"] = json!(23),
            1 => {
                bad["session"]["samples"][0]["plots"][0]["logicle_settings"]["0"]["source"]
                    ["below_zero"] = json!(999.)
            }
            2 => {
                bad["session"]["samples"][0]["plots"][0]["logicle_settings"]["999"] =
                    project["session"]["samples"][0]["plots"][0]["logicle_settings"]["0"].clone()
            }
            _ => {
                bad["session"]["samples"][0]["plots"][0]["logicle_settings"]["0"]["transform"] =
                    json!({"type":"linear"})
            }
        }
        assert!(s.import_project(&bad.to_string()).is_err());
        assert_eq!(s.export_project().unwrap(), before);
    }
}

#[test]
fn no_op_does_not_seed_cache_or_history_and_legacy_load_does_not_invent_settings() {
    let mut s = setup();
    let before = s.export_project().unwrap();
    let history = s.edit_history.len();
    let settings = serde_json::to_value(&plot(&s).settings).unwrap();
    apply(&mut s, settings, Value::Null);
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.edit_history.len(), history);
    assert!(plot(&s).logicle_settings.is_empty());
    let mut reopened = Session::default();
    reopened.import_project(&before).unwrap();
    assert_eq!(reopened.export_project().unwrap(), before);
}

#[test]
fn duplicate_channel_names_are_independent_in_the_new_project_model() {
    let mut s = setup();
    s.samples[0].original.channels[1].name = "D1-A".into();
    manual(&mut s, "x", 100.);
    let first = plot(&s).settings.x_transform.clone();
    select(&mut s, 1);
    manual(&mut s, "x", 400.);
    select(&mut s, 0);
    assert_eq!(plot(&s).settings.x_transform, first);
    assert_eq!(
        plot(&s).logicle_settings[&1]
            .source
            .as_ref()
            .unwrap()
            .below_zero,
        400.
    );
}

#[test]
fn histogram_count_axis_rejects_logicle_intent_atomically() {
    let mut s = setup();
    s.dispatch(
        "set_plot",
        json!({"plot_id":plot(&s).id,"kind":"histogram"}),
    )
    .unwrap();
    let before = s.export_project().unwrap();
    let mut settings = serde_json::to_value(&plot(&s).settings).unwrap();
    settings["y_transform"] = json!({"type":"logicle","t":65536.,"m":4.5,"w":0.5,"a":0.});
    assert!(s.dispatch("set_plot_axes",json!({"plot_id":plot(&s).id,"settings":settings,"logicle":{"axis":"y","mode":"automatic"}})).is_err());
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn automatic_high_dynamic_range_is_not_limited_by_the_manual_input_widget() {
    let mut s = setup();
    s.samples[0].original.channels[0].range = 1e20;
    s.samples[0].original.columns[0] = vec![-1e15, -1e14, 0., 1e15, -1e15, -1e14, 0., 1e15];
    let mut settings = serde_json::to_value(&plot(&s).settings).unwrap();
    settings["x_transform"] = json!({"type":"logicle","t":65536.,"m":4.5,"w":0.5,"a":0.});
    apply(&mut s, settings, json!({"axis":"x","mode":"automatic"}));
    assert!(
        plot(&s).logicle_settings[&0]
            .source
            .as_ref()
            .unwrap()
            .below_zero
            > i32::MAX as f64
    );
    let project = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&project).unwrap();
    assert_eq!(reopened.export_project().unwrap(), project);
}

#[test]
fn equivalent_zero_width_values_still_sync_the_source_setting() {
    let mut s = setup();
    let settings = plot(&s).settings.clone();
    s.dispatch("create_plot", json!({"settings":settings}))
        .unwrap();
    s.dispatch(
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":true}),
    )
    .unwrap();
    manual(&mut s, "x", 0.);
    let first = plot(&s).settings.x_transform.clone();
    manual(&mut s, "x", 1.);
    assert_eq!(plot(&s).settings.x_transform, first);
    assert_eq!(
        s.samples[0].plots[1].logicle_settings[&0]
            .source
            .as_ref()
            .unwrap()
            .below_zero,
        1.
    );
}

fn pair_input(s: &Session) -> Value {
    json!({
        "plot_id":plot(s).id,"settings":plot(s).settings,"synchronize_scale":false,
        "logicle_pair":[
            {"axis":"x","mode":"below_zero","magnitude":137},
            {"axis":"y","mode":"below_zero","magnitude":213}
        ]
    })
}

#[test]
fn pair_applies_both_transforms_with_one_history_record_and_reopens() {
    let mut s = setup();
    manual(&mut s, "x", 25.);
    manual(&mut s, "y", 45.);
    let previous = s.export_project().unwrap();
    let count = s.edit_history.len();
    let mut request = pair_input(&s);
    request["axis_ranges"] = json!({"x":[-43.,400.],"y":[-150.,499.75]});
    s.dispatch("set_plot_axes", request).unwrap();
    let mut separate = setup();
    manual(&mut separate, "x", 137.);
    manual(&mut separate, "y", 213.);
    assert_eq!(plot(&s).settings, plot(&separate).settings);
    assert_eq!(plot(&s).logicle_settings, plot(&separate).logicle_settings);
    assert_eq!(plot(&s).axis_ranges.y.unwrap()[1], 499.75);
    assert_eq!(s.edit_history.len(), count + 1);
    let saved = s.export_project().unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), previous);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), saved);
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(plot(&reopened).logicle_settings, plot(&s).logicle_settings);
    assert_eq!(plot(&reopened).axis_ranges, plot(&s).axis_ranges);
}

#[test]
fn fractional_pair_preserves_existing_engine_precision() {
    let mut s = setup();
    manual(&mut s, "x", 30.);
    manual(&mut s, "y", 50.);
    let mut request = pair_input(&s);
    request["logicle_pair"][1]["magnitude"] = json!(0.5);
    s.dispatch("set_plot_axes", request).unwrap();
    let mut individual = setup();
    manual(&mut individual, "x", 137.);
    manual(&mut individual, "y", 0.5);
    assert_eq!(plot(&s).logicle_settings, plot(&individual).logicle_settings);
}

#[test]
fn automatic_pair_uses_same_inputs_as_individual_settings() {
    for both in [false, true] {
        let mut s = setup();
        manual(&mut s, "x", 30.);
        manual(&mut s, "y", 50.);
        let mut single = Session::default();
        single.import_project(&s.export_project().unwrap()).unwrap();
        let mut request = pair_input(&s);
        request["logicle_pair"][1] = json!({"axis":"y","mode":"automatic"});
        if both {
            request["logicle_pair"][0] = json!({"axis":"x","mode":"automatic"});
        }
        for edit in request["logicle_pair"].as_array().unwrap() {
            let settings = serde_json::to_value(&plot(&single).settings).unwrap();
            apply(&mut single, settings, edit.clone());
        }
        s.dispatch("set_plot_axes", request).unwrap();
        assert_eq!(plot(&s).settings, plot(&single).settings);
        assert_eq!(plot(&s).logicle_settings, plot(&single).logicle_settings);
    }
}

#[test]
fn invalid_or_ambiguous_pairs_never_partially_mutate_a_plot_or_history() {
    let mut s = setup();
    manual(&mut s, "x", 30.);
    manual(&mut s, "y", 50.);
    let request = pair_input(&s);
    let mut invalid = vec![];
    for edit in [
        json!({"axis":"x","mode":"automatic"}),
        json!({"axis":"y","mode":"restore"}),
        json!({"axis":"y","mode":"below_zero","magnitude":-1}),
        json!({"axis":"y","mode":"below_zero","magnitude":"0.5"}),
        json!({"axis":"y","mode":"below_zero","magnitude":2147483648u64}),
    ] {
        let mut next = request.clone();
        next["logicle_pair"][1] = edit;
        invalid.push(next);
    }
    for (key, value) in [
        ("logicle_pair", json!(null)),
        ("logicle_pair", json!([request["logicle_pair"][0]])),
        ("logicle", json!({"axis":"y","mode":"automatic"})),
        ("display_ranges", json!({"y":[-11.,300.]})),
        ("local_viewport", json!(true)),
    ] {
        let mut next = request.clone();
        next[key] = value;
        invalid.push(next);
    }
    let mut stale = request.clone();
    stale["settings"]["x"] = json!(2);
    invalid.push(stale);
    let before = s.export_project().unwrap();
    let count = s.edit_history.len();
    for next in invalid {
        assert!(s.dispatch("set_plot_axes", next.clone()).is_err(),"{next}");
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(s.edit_history.len(), count);
    }
    select(&mut s, 1);
    let same = s.export_project().unwrap();
    assert!(s.dispatch("set_plot_axes",pair_input(&s)).is_err());
    assert_eq!(s.export_project().unwrap(), same);
}
