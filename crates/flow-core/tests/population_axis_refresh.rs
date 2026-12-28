use flow_core::{
    auto_gate_histogram,
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::json;

fn setup(control: bool) -> (Session, String, String, String) {
    let mut s = Session::default();
    s.add_dataset(Dataset {
        name: "population fixture".into(),
        channels: ["FSC-A", "FL1-A", "FL2-A"]
            .map(|n| Channel {
                name: n.into(),
                label: n.into(),
                range: 1000.,
            })
            .into(),
        columns: vec![
            vec![0., 1., 2., 3., 4., 5.],
            vec![-100., -50., 10., -10., -5., 20.],
            vec![-200., -100., 1., -20., -10., 2.],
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
    let root = s.samples[0].plots[0].id.clone();
    let settings = json!({"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100});
    s.dispatch(
        "set_plot",
        json!({"plot_id":root,"kind":"histogram","settings":settings}),
    )
    .unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":root,"name":"Parent","shape":{"type":"range","min":0.,"max":2.}}),
    )
    .unwrap();
    let parent = s.samples[0].gates[0].id.clone();
    s.dispatch("create_plot",json!({"population_gate_id":parent,"settings":{
        "x":0,"y":1,"x_transform":{"type":"linear"},"y_transform":{"type":"logicle","t":1000.,"m":3.,"w":0.5,"a":0.},"max_points":100}})).unwrap();
    let child = s.samples[0].plots[1].id.clone();
    s.dispatch(
        "set_plot",
        json!({"plot_id":child,"axis_ranges":{"x":[0.,6.],"y":[-500.,1000.]}}),
    )
    .unwrap();
    let settings = s.samples[0].plots[1].settings.clone();
    s.dispatch("set_plot_axes",json!({"plot_id":child,"settings":settings,"logicle":{"axis":"y","mode":"below_zero","magnitude":333.}})).unwrap();
    if control {
        s.dispatch(
            "quick_compensate",
            json!({"source":1,"target":2,"percent":0.}),
        )
        .unwrap();
        s.dispatch("set_compensation_control", json!({"source_id":s.active_id}))
            .unwrap();
    }
    (s, root, parent, child)
}
fn move_parent(s: &mut Session, id: &str, min: f64, max: f64) {
    s.dispatch(
        "set_gate",
        json!({"id":id,"shape":{"type":"range","min":min,"max":max}}),
    )
    .unwrap();
}
fn assert_fit(s: &Session, values: &[f32]) {
    let p = &s.samples[0].plots[1];
    let expected = auto_gate_histogram::source_auto_logicle(values, 1000.).unwrap();
    assert_eq!(p.settings.y_transform, expected.transform);
    assert!(!p.logicle_settings[&1].expired);
    assert_eq!(p.axis_ranges.y.unwrap()[1], 1000.);
}

#[test]
fn parent_change_refits_full_population_and_edit_history_restores_exact_manual_axes() {
    let (mut s, _, parent, _) = setup(true);
    let before = s.export_project().unwrap();
    let raw = s.samples[0].original.clone();
    move_parent(&mut s, &parent, 3., 5.);
    assert_fit(&s, &[-10., -5., 20.]);
    assert_eq!(s.samples[0].plots[1].axis_ranges.y, Some([-20., 1000.]));
    let after = s.export_project().unwrap();
    for _ in 0..3 {
        s.dispatch("undo_edit", json!({})).unwrap();
        assert_eq!(s.export_project().unwrap(), before);
        s.dispatch("redo_edit", json!({})).unwrap();
        assert_eq!(s.export_project().unwrap(), after);
    }
    assert_eq!(
        serde_json::to_value(&s.samples[0].original).unwrap(),
        serde_json::to_value(raw).unwrap()
    );
}

#[test]
fn ordinary_recipient_rename_selection_and_unrelated_gate_do_not_refit() {
    for control in [false, true] {
        let (mut s, root, parent, _) = setup(control);
        let before = s.samples[0].plots[1].clone();
        s.dispatch("set_gate", json!({"id":parent,"name":"Renamed"}))
            .unwrap();
        s.dispatch("select_gate", json!({"id":parent,"plot_id":root}))
            .unwrap();
        s.dispatch(
            "add_gate",
            json!({"plot_id":root,"name":"Unrelated","shape":{"type":"range","min":1.,"max":4.}}),
        )
        .unwrap();
        assert_eq!(s.samples[0].plots[1], before);
        if !control {
            move_parent(&mut s, &parent, 3., 5.);
            assert_eq!(s.samples[0].plots[1], before);
        }
    }
}

#[test]
fn hidden_control_remains_expired_until_revealed_and_empty_population_stays_expired() {
    let (mut s, _, parent, child) = setup(true);
    s.dispatch("set_plot_visible", json!({"plot_id":child,"visible":false}))
        .unwrap();
    let old = s.samples[0].plots[1].settings.y_transform.clone();
    move_parent(&mut s, &parent, 3., 5.);
    assert_eq!(s.samples[0].plots[1].settings.y_transform, old);
    assert!(s.samples[0].plots[1].logicle_settings[&1].expired);
    let saved = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert!(reopened.samples[0].plots[1].logicle_settings[&1].expired);
    s.dispatch("set_plot_visible", json!({"plot_id":child,"visible":true}))
        .unwrap();
    assert_fit(&s, &[-10., -5., 20.]);
    let old = s.samples[0].plots[1].settings.y_transform.clone();
    move_parent(&mut s, &parent, 10., 11.);
    assert!(s.samples[0].plots[1].logicle_settings[&1].expired);
    assert_eq!(s.samples[0].plots[1].settings.y_transform, old);
    move_parent(&mut s, &parent, 0., 2.);
    assert_fit(&s, &[-100., -50., 10.]);
}

#[test]
fn changing_population_identity_and_logical_operands_refits_despite_equal_counts() {
    let (mut s, root, parent, child) = setup(true);
    s.dispatch(
        "add_gate",
        json!({"plot_id":root,"name":"Other","shape":{"type":"range","min":3.,"max":5.}}),
    )
    .unwrap();
    let other = s.samples[0].gates[1].id.clone();
    s.dispatch(
        "set_plot_population",
        json!({"plot_id":child,"population_gate_id":other}),
    )
    .unwrap();
    assert_fit(&s, &[-10., -5., 20.]);
    s.dispatch(
        "create_logical_gate",
        json!({"name":"Complement","logic":{"op":"not","right_id":other}}),
    )
    .unwrap();
    let logic = s.samples[0].gates.last().unwrap().id.clone();
    s.dispatch(
        "set_plot_population",
        json!({"plot_id":child,"population_gate_id":logic}),
    )
    .unwrap();
    assert_fit(&s, &[-100., -50., 10.]);
    s.dispatch(
        "set_logical_gate",
        json!({"id":logic,"logic":{"op":"not","right_id":parent}}),
    )
    .unwrap();
    assert_fit(&s, &[-10., -5., 20.]);
}

#[test]
fn inactive_parameter_is_invalidated_without_changing_its_cached_value() {
    let (mut s, _, parent, child) = setup(true);
    let mut settings = s.samples[0].plots[1].settings.clone();
    settings.y = 2;
    s.dispatch("set_plot_axes",json!({"plot_id":child,"settings":settings,"logicle":{"axis":"y","mode":"below_zero","magnitude":444.}})).unwrap();
    let cached = s.samples[0].plots[1].logicle_settings[&1].clone();
    move_parent(&mut s, &parent, 3., 5.);
    let p = &s.samples[0].plots[1];
    assert!(p.logicle_settings[&1].expired);
    assert_eq!(p.logicle_settings[&1].transform, cached.transform);
    assert_eq!(p.logicle_settings[&1].source, cached.source);
    assert_eq!(
        p.settings.y_transform,
        auto_gate_histogram::source_auto_logicle(&[-20., -10., 2.], 1000.)
            .unwrap()
            .transform
    );
}

#[test]
fn invalid_population_edit_does_not_change_state_or_history() {
    let (mut s, _, _, child) = setup(true);
    let before = s.export_project().unwrap();
    let history = s.edit_history.len();
    assert!(s
        .dispatch(
            "set_plot_population",
            json!({"plot_id":child,"population_gate_id":"missing"})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.edit_history.len(), history);
}

fn spectral_setup() -> (Session, String, String, String) {
    let (mut s, root, parent, child) = setup(false);
    s.dispatch("compensate",json!({"channels":[1,2],"matrix":[[1.,0.],[0.,1.]],"method":"ls",
        "source_channels":[{"name":"Dye1-A","label":"Dye 1","range":1000.},{"name":"Dye2-A","label":"Dye 2","range":1000.}]})).unwrap();
    let mut settings = s.samples[0].plots[1].settings.clone();
    settings.y = 3;
    s.dispatch("set_plot_axes",json!({"plot_id":child,"settings":settings,"logicle":{"axis":"y","mode":"below_zero","magnitude":333.}})).unwrap();
    // Explicit control-role metadata, not a fitted or vendor-generated group.
    s.samples[0].control_gate_groups.push(serde_json::from_value(json!({
        "id":"role","generator_version":"test-role","input":{"sample_id":s.active_id,"source_parameter":"FL1-A","purpose":"spectral_stain"},
        "source_parameter":"FL1-A","scatter_channels":null,"plot_ids":[root,child],
        "main_gate_id":null,"negative_gate_id":null,"positive_gate_id":null,
        "raw_geometry":{"main":null,"negative":null,"positive":null},
        "manual_gate_ids":[],"auto_snap_gate_ids":[],"report":{"fixture":true}
    })).unwrap());
    (s, root, parent, child)
}

#[test]
fn spectral_inspection_refreshes_visible_dye_but_preserves_raw_and_inactive_settings() {
    let (mut s, _, parent, child) = spectral_setup();
    let raw_cache = s.samples[0].plots[1].logicle_settings[&1].clone();
    move_parent(&mut s, &parent, 3., 5.);
    let p = &s.samples[0].plots[1];
    assert_eq!(p.logicle_settings[&1], raw_cache);
    assert_eq!(
        p.settings.y_transform,
        auto_gate_histogram::source_auto_logicle(&[-10., -5., 20.], 1000.)
            .unwrap()
            .transform
    );
    let dye_cache = p.logicle_settings[&3].clone();
    let mut settings = p.settings.clone();
    settings.y = 1;
    s.dispatch("set_plot_axes",json!({"plot_id":child,"settings":settings,"logicle":{"axis":"y","mode":"below_zero","magnitude":333.}})).unwrap();
    let raw_plot = s.samples[0].plots[1].clone();
    move_parent(&mut s, &parent, 0., 2.);
    assert_eq!(s.samples[0].plots[1], raw_plot);
    assert_eq!(s.samples[0].plots[1].logicle_settings[&3], dye_cache);
}

#[test]
fn generated_stain_refreshes_raw_parameter_even_while_hidden() {
    let (mut s, root, parent, child) = spectral_setup();
    let mut settings = s.samples[0].plots[1].settings.clone();
    settings.y = 1;
    s.dispatch("set_plot_axes",json!({"plot_id":child,"settings":settings,"logicle":{"axis":"y","mode":"below_zero","magnitude":333.}})).unwrap();
    let group = &mut s.samples[0].control_gate_groups[0];
    group.main_gate_id = Some(parent.clone());
    group.scatter_channels = Some(["FSC-A".into(), "FSC-A".into()]);
    group.plot_ids = vec![root, child.clone()];
    s.dispatch(
        "set_plot",
        json!({"plot_id":child,"axis_ranges":{"x":[0.,6.],"y":[-500.,1000.]}}),
    )
    .unwrap();
    s.dispatch("set_plot_visible", json!({"plot_id":child,"visible":false}))
        .unwrap();
    move_parent(&mut s, &parent, 3., 5.);
    assert_fit(&s, &[-10., -5., 20.]);
    assert!(s.samples[0].plots[1].logicle_settings[&3].expired);
}

#[test]
fn visible_descendant_resolves_hidden_control_ancestor_before_evaluating_its_population() {
    let (mut s, _, parent, child) = setup(true);
    let p = &s.samples[0].plots[1];
    let t = &p.settings.y_transform;
    s.dispatch(
        "add_gate",
        json!({"plot_id":child,"name":"Child range","shape":{"type":"rectangle",
        "x_min":0.,"x_max":6.,"y_min":t.forward(-30.).unwrap(),"y_max":t.forward(30.).unwrap()}}),
    )
    .unwrap();
    let gate = s.samples[0].gates.last().unwrap().id.clone();
    let settings = s.samples[0].plots[1].settings.clone();
    s.dispatch(
        "create_plot",
        json!({"population_gate_id":gate,"settings":settings}),
    )
    .unwrap();
    s.dispatch("set_plot_visible", json!({"plot_id":child,"visible":false}))
        .unwrap();
    move_parent(&mut s, &parent, 3., 5.);
    assert_fit(&s, &[-10., -5., 20.]);
    let leaf = &s.samples[0].plots[2];
    assert_eq!(
        leaf.settings.y_transform,
        auto_gate_histogram::source_auto_logicle(&[-10., -5., 20.], 1000.)
            .unwrap()
            .transform
    );
    assert!(!leaf.logicle_settings[&1].expired);
}
