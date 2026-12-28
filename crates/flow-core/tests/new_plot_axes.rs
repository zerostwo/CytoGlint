//! New-plot axes are initialized from existing sample-local references or from
//! the accepted population, before the new plot becomes a reference candidate.
use flow_core::{
    gates::Shape,
    model::{Channel, Dataset},
    numerics::Transform,
    plots::PlotState,
    session::{Gate, GateDefinition, GeometricGate, Session},
};
use serde_json::{json, Value};

fn data() -> Dataset {
    Dataset {
        name: "new plot axes".into(),
        channels: ["FL1-A", "FL2-A", "FSC-A", "Time_elapsed", "SSC-A"]
            .map(|name| Channel {
                name: name.into(),
                label: name.into(),
                range: 1000.,
            })
            .into(),
        columns: vec![
            vec![100., 200., 100., 200.],
            vec![100., 200., 100., 200.],
            vec![100., 200., 100., 200.],
            vec![0., 1., 2., 3.],
            vec![100., 200., 100., 200.],
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, c: &str, p: Value) -> Value {
    s.dispatch(c, p).unwrap_or_else(|e| panic!("{c}: {e}"))
}
fn settings(x: usize, y: usize) -> Value {
    json!({"x":x,"y":y,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100})
}
fn fixture() -> Session {
    let mut s = Session::default();
    s.add_dataset(data()).unwrap();
    let id = s.samples[0].plots[0].id.clone();
    call(
        &mut s,
        "set_plot",
        json!({"plot_id":id,"settings":settings(2,4)}),
    );
    s
}
fn active(s: &Session) -> &PlotState {
    s.active().unwrap().active_plot().unwrap()
}
fn by_id<'a>(s: &'a Session, id: &str) -> &'a PlotState {
    s.samples[0].plots.iter().find(|p| p.id == id).unwrap()
}
fn donor(
    s: &mut Session,
    x: usize,
    y: usize,
    pop: Option<&str>,
    ranges: Value,
    kind: &str,
) -> String {
    call(
        s,
        "create_plot",
        json!({"kind":kind,"settings":settings(x,y),"population_gate_id":pop,"axis_ranges":ranges,"axis_initialization":"explicit"}),
    );
    active(s).id.clone()
}
fn create(s: &mut Session, x: usize, y: usize, pop: Option<&str>, kind: &str) -> Value {
    call(
        s,
        "create_plot",
        json!({"kind":kind,"settings":settings(x,y),"population_gate_id":pop,"axis_initialization":"references"}),
    )
}
fn population(s: &mut Session, id: &str, min: f64, max: f64) {
    s.samples[0].gates.push(Gate {
        id: id.into(),
        name: id.into(),
        parent_id: None,
        definition: GateDefinition::Geometry(GeometricGate {
            shape: Shape::Range { min, max },
            x: 3,
            y: 3,
            x_transform: Transform::Linear,
            y_transform: Transform::Linear,
            owner_plot_id: None,
            dynamic_axes: false,
            ellipse_frame: None,
            polygon_rule: None,
        }),
    });
}
fn science(s: &Session) -> Value {
    json!({"samples":s.samples.iter().map(|sample|json!({"raw":sample.original,"bits":sample.data().columns.iter().map(|c|c.iter().map(|v|v.to_bits()).collect::<Vec<_>>()).collect::<Vec<_>>(),"gates":sample.gates,"masks":format!("{:?}",sample.masks().unwrap()),"model":sample.compensation_state,"source":sample.compensation_source_id})).collect::<Vec<_>>(),"past":format!("{:?}",s.compensation_history),"future":format!("{:?}",s.compensation_future)})
}

#[test]
fn hidden_reverse_same_population_references_initialize_both_axes_without_peer_push() {
    for global in [false, true] {
        let mut s = fixture();
        population(&mut s, "other", 0., 2.);
        donor(
            &mut s,
            0,
            1,
            None,
            json!({"x":[-10.,111.],"y":[-20.,222.]}),
            "scatter",
        );
        let preferred = donor(
            &mut s,
            1,
            0,
            None,
            json!({"x":[-30.,333.],"y":[-40.,444.]}),
            "scatter",
        );
        let mut st = settings(1, 0);
        st["x_transform"] = json!({"type":"asinh","cofactor":3.});
        st["y_transform"] = json!({"type":"asinh","cofactor":7.});
        call(
            &mut s,
            "set_plot",
            json!({"plot_id":preferred,"settings":st}),
        );
        call(
            &mut s,
            "set_plot_visible",
            json!({"plot_id":preferred,"visible":false}),
        );
        donor(
            &mut s,
            0,
            1,
            Some("other"),
            json!({"x":[100.,500.],"y":[200.,600.]}),
            "scatter",
        );
        call(
            &mut s,
            "set_emission_axis_preferences",
            json!({"reuse_across_populations":global}),
        );
        let peers = s.samples[0].plots.clone();
        let scientific = science(&s);
        create(&mut s, 0, 1, None, "contour");
        assert_eq!(active(&s).axis_ranges.x, Some([-40., 444.]));
        assert_eq!(active(&s).axis_ranges.y, Some([-30., 333.]));
        assert_eq!(
            active(&s).settings.x_transform,
            Transform::Asinh { cofactor: 7. }
        );
        assert_eq!(
            active(&s).settings.y_transform,
            Transform::Asinh { cofactor: 3. }
        );
        assert_eq!(&s.samples[0].plots[..peers.len()], peers.as_slice());
        assert_eq!(science(&s), scientific);
    }
}

#[test]
fn same_candidate_axis_ties_and_global_cross_population_policy_follow_source_order() {
    for (same, global, expected) in [
        (true, false, Some([20., 220.])),
        (false, true, Some([10., 110.])),
        (false, false, None),
    ] {
        let mut s = fixture();
        population(&mut s, "other", 0., 2.);
        donor(
            &mut s,
            1,
            1,
            if same { None } else { Some("other") },
            json!({"x":[10.,110.],"y":[20.,220.]}),
            "scatter",
        );
        call(
            &mut s,
            "set_emission_axis_preferences",
            json!({"reuse_across_populations":global}),
        );
        create(&mut s, 0, 1, None, "scatter");
        if let Some(range) = expected {
            assert_eq!(active(&s).axis_ranges.y, Some(range));
            assert_eq!(active(&s).settings.y_transform, Transform::Linear);
        } else {
            assert_eq!(active(&s).axis_ranges.y, Some([0., 1000.]));
            assert!(matches!(
                active(&s).settings.y_transform,
                Transform::Logicle { .. }
            ));
        }
    }
}

#[test]
fn explicit_settings_ranges_and_initialization_mode_are_distinct_and_default_create_borrows() {
    let mut s = fixture();
    let d = donor(
        &mut s,
        0,
        1,
        None,
        json!({"x":[11.,111.],"y":[22.,222.]}),
        "scatter",
    );
    call(&mut s, "create_plot", json!({"kind":"density"}));
    assert_eq!(active(&s).axis_ranges, by_id(&s, &d).axis_ranges);
    call(
        &mut s,
        "create_plot",
        json!({"kind":"scatter","settings":settings(0,1)}),
    );
    assert_eq!(active(&s).axis_ranges.x, None);
    assert_eq!(active(&s).axis_ranges.y, None);
    call(
        &mut s,
        "create_plot",
        json!({"kind":"scatter","axis_initialization":"explicit"}),
    );
    assert_eq!(active(&s).axis_ranges.x, None);
    assert_eq!(active(&s).axis_ranges.y, None);
    call(
        &mut s,
        "create_plot",
        json!({"kind":"density","axis_ranges":{"x":[-7.,321.],"y":[-9.,432.]}}),
    );
    assert_eq!(active(&s).axis_ranges.x, Some([-7., 321.]));
    assert_eq!(active(&s).axis_ranges.y, Some([-9., 432.]));
    call(
        &mut s,
        "create_plot",
        json!({"kind":"scatter","axis_ranges":null}),
    );
    assert_eq!(active(&s).axis_ranges.x, None);
    assert_eq!(active(&s).axis_ranges.y, None);
}

#[test]
fn reference_initialization_has_no_self_reference_and_histogram_initializes_only_x() {
    let mut s = fixture();
    let mut st = settings(0, 1);
    st["x_transform"] = json!({"type":"asinh","cofactor":999.});
    st["y_transform"] = json!({"type":"asinh","cofactor":888.});
    call(
        &mut s,
        "create_plot",
        json!({"kind":"scatter","settings":st,"axis_initialization":"references"}),
    );
    assert!(matches!(
        active(&s).settings.x_transform,
        Transform::Logicle { .. }
    ));
    assert!(matches!(
        active(&s).settings.y_transform,
        Transform::Logicle { .. }
    ));
    assert_eq!(active(&s).axis_ranges.x, Some([0., 1000.]));
    assert_eq!(active(&s).axis_ranges.y, Some([0., 1000.]));
    let mut h = fixture();
    call(
        &mut h,
        "create_plot",
        json!({"kind":"histogram","settings":st,"axis_initialization":"references"}),
    );
    assert!(matches!(
        active(&h).settings.x_transform,
        Transform::Logicle { .. }
    ));
    assert_eq!(active(&h).axis_ranges.x, Some([0., 1000.]));
    assert_eq!(active(&h).axis_ranges.y, None);
    assert!(active(&h).axis_minima.y.is_empty());
    assert!(!active(&h).logicle_settings.contains_key(&1));
    assert_eq!(
        active(&h).settings.y_transform,
        Transform::Asinh { cofactor: 888. }
    );
}

#[test]
fn dormant_histogram_y_spectrum_and_time_are_not_parameter_references() {
    let mut s = fixture();
    donor(
        &mut s,
        2,
        1,
        None,
        json!({"x":[0.,500.],"y":[0.,800.]}),
        "histogram",
    );
    donor(&mut s, 0, 1, None, Value::Null, "spectrum");
    create(&mut s, 0, 1, None, "scatter");
    assert!(matches!(
        active(&s).settings.y_transform,
        Transform::Logicle { .. }
    ));
    assert_eq!(active(&s).axis_ranges.y, Some([0., 1000.]));
    let mut t = fixture();
    donor(
        &mut t,
        2,
        3,
        None,
        json!({"x":[0.,500.],"y":[100.,800.]}),
        "scatter",
    );
    create(&mut t, 2, 3, None, "density");
    assert_eq!(active(&t).axis_ranges.y, Some([0., 3.]));
    assert_eq!(active(&t).settings.y_transform, Transform::Linear);
}

#[test]
fn actual_dynamic_donor_bounds_use_both_axes_and_first_unavailable_candidate_is_not_skipped() {
    let mut s = fixture();
    donor(
        &mut s,
        0,
        1,
        None,
        json!({"x":[10.,900.],"y":[20.,800.]}),
        "scatter",
    );
    let chosen = donor(&mut s, 0, 1, None, Value::Null, "scatter");
    s.samples[0].original.columns[0] = vec![f32::NAN, 200., 100., 200.];
    s.samples[0].original.columns[1] = vec![9999., 200., 100., 200.];
    create(&mut s, 0, 1, None, "scatter");
    assert_eq!(active(&s).axis_ranges.x, Some([96., 204.]));
    assert_eq!(active(&s).axis_ranges.y, Some([96., 204.]));
    call(&mut s, "undo_edit", json!({}));
    s.samples[0]
        .original
        .unavailable_channels
        .insert(1, "missing donor Y".into());
    s.samples[0].original.columns[1].clear();
    let before = format!("{s:?}");
    assert!(s
        .dispatch(
            "create_plot",
            json!({"kind":"scatter","settings":settings(0,1),"axis_initialization":"references"})
        )
        .is_err());
    assert_eq!(format!("{s:?}"), before);
    // Explicit reference ranges remain usable as metadata even when data cannot render.
    call(
        &mut s,
        "set_plot",
        json!({"plot_id":chosen,"axis_ranges":{"x":[12.,345.],"y":[23.,456.]}}),
    );
    let rendered = create(&mut s, 0, 1, None, "scatter");
    assert_eq!(active(&s).axis_ranges.x, Some([12., 345.]));
    assert_eq!(active(&s).axis_ranges.y, Some([23., 456.]));
    assert_eq!(rendered["plot"]["available"], false);
}

#[test]
fn invalid_modes_and_reference_range_conflicts_leave_all_state_and_ids_unchanged() {
    let mut s = fixture();
    for mode in [
        Value::Null,
        json!(false),
        json!(3),
        json!("unknown"),
        json!([]),
        json!({}),
    ] {
        let before = format!("{s:?}");
        assert!(s
            .dispatch("create_plot", json!({"axis_initialization":mode}))
            .is_err());
        assert_eq!(format!("{s:?}"), before);
    }
    for ranges in [Value::Null, json!({"x":[1.,2.],"y":null})] {
        let before = format!("{s:?}");
        assert!(s.dispatch("create_plot",json!({"settings":settings(0,1),"axis_initialization":"references","axis_ranges":ranges})).is_err());
        assert_eq!(format!("{s:?}"), before);
    }
    let before = format!("{s:?}");
    assert!(s
        .dispatch(
            "create_plot",
            json!({"kind":"spectrum","axis_initialization":"references"})
        )
        .is_err());
    assert_eq!(format!("{s:?}"), before);
    call(&mut s, "create_plot", json!({"kind":"spectrum"}));
    assert_eq!(active(&s).kind, "spectrum");
    for ranges in [
        json!({"x":[1.,1.]}),
        json!({"y":[10.,-10.]}),
        json!("invalid"),
    ] {
        let before = format!("{s:?}");
        assert!(s
            .dispatch(
                "create_plot",
                json!({"kind":"scatter","settings":settings(0,1),"axis_ranges":ranges})
            )
            .is_err());
        assert_eq!(format!("{s:?}"), before);
    }
}

#[test]
fn accepted_population_defaults_and_empty_or_unavailable_populations_remain_distinct() {
    let mut s = fixture();
    s.samples[0].original.columns[0] = vec![100.; 4];
    s.samples[0].original.columns[1] = vec![19., 21., 19., 21.];
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.],[0.2,1.]],"method":"compensation"}),
    );
    let before = science(&s);
    create(&mut s, 0, 1, None, "scatter");
    assert_eq!(active(&s).axis_ranges.y, Some([-2., 1000.]));
    let Transform::Logicle { w, .. } = active(&s).settings.y_transform else {
        panic!("Logicle")
    };
    assert!((w - (2_f64 * std::f64::consts::E).log10() / 2.).abs() < 1e-12);
    assert_eq!(science(&s), before);
    let mut empty = fixture();
    population(&mut empty, "empty", 100., 200.);
    call(
        &mut empty,
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":false}),
    );
    let rendered = create(&mut empty, 0, 1, Some("empty"), "scatter");
    assert_eq!(rendered["plot"]["population_total"], 0);
    assert!(active(&empty)
        .axis_ranges
        .x
        .is_some_and(|r| r[0].is_finite() && r[0] < r[1]));
    assert!(active(&empty)
        .axis_ranges
        .y
        .is_some_and(|r| r[0].is_finite() && r[0] < r[1]));
    assert!(active(&empty).logicle_settings.values().all(|s| s
        .source
        .as_ref()
        .is_none_or(|s| s.automatic_population.is_none())));
    let mut missing = fixture();
    missing.samples[0]
        .original
        .unavailable_channels
        .insert(1, "missing fluorescence".into());
    missing.samples[0].original.columns[1].clear();
    let before = format!("{missing:?}");
    assert!(missing
        .dispatch(
            "create_plot",
            json!({"settings":settings(0,1),"axis_initialization":"references"})
        )
        .is_err());
    assert_eq!(format!("{missing:?}"), before);
}

#[test]
fn logicle_reference_shape_source_and_expiry_are_copied_and_duplicate_does_not_reinitialize() {
    let mut s = fixture();
    call(
        &mut s,
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":false}),
    );
    let d = donor(
        &mut s,
        1,
        0,
        None,
        json!({"x":[-80.,800.],"y":[-90.,900.]}),
        "scatter",
    );
    for (axis, below) in [("x", 20.), ("y", 50.)] {
        let mut st = serde_json::to_value(&by_id(&s, &d).settings).unwrap();
        st[format!("{axis}_transform")] =
            json!({"type":"logicle","t":1000.,"w":0.5,"m":4.5,"a":0.});
        call(
            &mut s,
            "set_plot_axes",
            json!({"plot_id":d,"settings":st,"logicle":{"axis":axis,"mode":"below_zero","magnitude":below}}),
        );
    }
    s.samples[0]
        .plots
        .iter_mut()
        .find(|p| p.id == d)
        .unwrap()
        .logicle_settings
        .get_mut(&1)
        .unwrap()
        .expired = true;
    let donor_state = by_id(&s, &d).clone();
    create(&mut s, 0, 1, None, "contour");
    assert_eq!(
        active(&s).settings.x_transform,
        donor_state.settings.y_transform
    );
    assert_eq!(
        active(&s).settings.y_transform,
        donor_state.settings.x_transform
    );
    assert_eq!(active(&s).logicle_settings, donor_state.logicle_settings);
    assert_eq!(active(&s).axis_ranges.x, donor_state.axis_ranges.y);
    assert_eq!(active(&s).axis_ranges.y, donor_state.axis_ranges.x);
    let created = active(&s).id.clone();
    call(
        &mut s,
        "set_plot",
        json!({"plot_id":created,"show_outliers":false,"contour_percent":5}),
    );
    let source = active(&s).clone();
    donor(
        &mut s,
        0,
        1,
        None,
        json!({"x":[1.,11.],"y":[2.,22.]}),
        "scatter",
    );
    call(&mut s, "duplicate_plot", json!({"plot_id":created}));
    let copy = active(&s);
    assert_eq!(copy.settings, source.settings);
    assert_eq!(copy.axis_ranges, source.axis_ranges);
    assert_eq!(copy.logicle_settings, source.logicle_settings);
    assert!(!copy.show_outliers);
    assert_eq!(copy.contour_percent, 5);
}

#[test]
fn one_undo_restores_active_metadata_and_history_reopen_preserves_shared_science() {
    let mut s = fixture();
    let source = s.samples[0].id.clone();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"}),
    );
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":source}),
    );
    s.add_dataset(data()).unwrap();
    let linked = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":source,"target_ids":[linked],"mode":"link"}),
    );
    donor(
        &mut s,
        0,
        1,
        None,
        json!({"x":[500.,600.],"y":[700.,800.]}),
        "scatter",
    );
    let other = serde_json::to_value(&s.samples[1]).unwrap();
    call(&mut s, "select_sample", json!({"id":source}));
    population(&mut s, "selected", 0., 2.);
    let d = donor(
        &mut s,
        0,
        1,
        Some("selected"),
        json!({"x":[1.,111.],"y":[2.,222.]}),
        "scatter",
    );
    let before_plots = s.samples[0].plots.clone();
    let before_active = s.samples[0].active_plot_id.clone();
    let before_science = science(&s);
    let history = s.edit_history.len();
    let rendered = create(&mut s, 0, 1, Some("selected"), "scatter");
    assert_eq!(active(&s).axis_ranges, by_id(&s, &d).axis_ranges);
    assert_eq!(rendered["plot"]["population_total"], 3);
    assert_eq!(s.edit_history.len(), history + 1);
    assert_eq!(serde_json::to_value(&s.samples[1]).unwrap(), other);
    assert_eq!(science(&s), before_science);
    let after = s.samples[0].plots.clone();
    let active_after = s.samples[0].active_plot_id.clone();
    call(&mut s, "undo_edit", json!({}));
    assert_eq!(s.samples[0].plots, before_plots);
    assert_eq!(s.samples[0].active_plot_id, before_active);
    assert_eq!(science(&s), before_science);
    call(&mut s, "redo_edit", json!({}));
    assert_eq!(s.samples[0].plots, after);
    assert_eq!(s.samples[0].active_plot_id, active_after);
    assert_eq!(science(&s), before_science);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(reopened.samples[0].plots, after);
    assert_eq!(reopened.samples[0].gates, s.samples[0].gates);
    assert_eq!(
        reopened.samples[1].compensation_state,
        s.samples[1].compensation_state
    );
    let project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert!(project["version"].as_u64().unwrap() <= 40);
    assert!(project["session"]["samples"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|s| s["plots"].as_array().unwrap())
        .all(|p| p.get("axis_initialization").is_none()));
}

#[test]
fn empty_same_population_reference_outranks_nonempty_root_reference_without_a_fake_fit() {
    let mut s = fixture();
    population(&mut s, "empty", 100., 200.);
    donor(
        &mut s,
        0,
        1,
        Some("empty"),
        json!({"x":[-5.,50.],"y":[-6.,60.]}),
        "scatter",
    );
    donor(
        &mut s,
        0,
        1,
        None,
        json!({"x":[100.,500.],"y":[200.,600.]}),
        "scatter",
    );
    let rendered = create(&mut s, 0, 1, Some("empty"), "scatter");
    assert_eq!(active(&s).axis_ranges.x, Some([-5., 50.]));
    assert_eq!(active(&s).axis_ranges.y, Some([-6., 60.]));
    assert_eq!(active(&s).settings.x_transform, Transform::Linear);
    assert_eq!(active(&s).settings.y_transform, Transform::Linear);
    assert_eq!(rendered["plot"]["population_total"], 0);
    assert_eq!(rendered["plot"]["available"], true);
    assert!(active(&s).logicle_settings.is_empty());
}
