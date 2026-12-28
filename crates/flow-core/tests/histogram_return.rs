//! Reference-selection and restoration oracles derived from the retained
//! FindReferAxis/SetCreatePlotAxis evidence, independently of the return helper.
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
        name: "histogram return".into(),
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
fn fixture(x: usize, y: usize) -> Session {
    let mut s = Session::default();
    s.add_dataset(data()).unwrap();
    let id = s.samples[0].plots[0].id.clone();
    call(
        &mut s,
        "set_plot",
        json!({"plot_id":id,"settings":settings(x,y),"axis_ranges":{"x":[-20.,777.],"y":[-30.,555.]}}),
    );
    call(&mut s, "set_plot", json!({"plot_id":id,"kind":"histogram"}));
    s
}
fn destination(s: &Session) -> &PlotState {
    &s.samples[0].plots[0]
}
fn gate(s: &mut Session, id: &str, min: f64, max: f64) {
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
        json!({"kind":kind,"settings":settings(x,y),"population_gate_id":pop,"axis_ranges":ranges}),
    );
    let id = s.active().unwrap().active_plot_id.clone().unwrap();
    if !ranges.is_null() {
        call(s, "set_plot", json!({"plot_id":id,"axis_ranges":ranges}));
    }
    id
}
fn by_id<'a>(s: &'a Session, id: &str) -> &'a PlotState {
    s.samples[0].plots.iter().find(|p| p.id == id).unwrap()
}
fn return_to(s: &mut Session, kind: &str) -> Value {
    let id = destination(s).id.clone();
    call(s, "set_plot", json!({"plot_id":id,"kind":kind}))
}
fn science(s: &Session) -> Value {
    json!({"samples":s.samples.iter().map(|sample|json!({"raw":sample.original,"working_bits":sample.data().columns.iter().map(|c|c.iter().map(|v|v.to_bits()).collect::<Vec<_>>()).collect::<Vec<_>>(),"gates":sample.gates,"model":sample.compensation_state,"source":sample.compensation_source_id})).collect::<Vec<_>>(),"past":format!("{:?}",s.compensation_history),"future":format!("{:?}",s.compensation_future)})
}

#[test]
fn reverse_hidden_same_population_beats_newer_cross_population_even_when_sync_disabled() {
    for reuse in [false, true] {
        let mut s = fixture(0, 1);
        gate(&mut s, "cross", 0., 2.);
        donor(
            &mut s,
            0,
            2,
            None,
            json!({"x":[10.,99.],"y":[20.,199.]}),
            "scatter",
        );
        donor(
            &mut s,
            2,
            1,
            None,
            json!({"x":[1.,99.],"y":[-10.,111.]}),
            "scatter",
        );
        let hidden = donor(
            &mut s,
            2,
            1,
            None,
            json!({"x":[2.,199.],"y":[-22.,333.]}),
            "scatter",
        );
        call(
            &mut s,
            "set_plot_visible",
            json!({"plot_id":hidden,"visible":false}),
        );
        donor(
            &mut s,
            2,
            1,
            Some("cross"),
            json!({"x":[3.,299.],"y":[-33.,444.]}),
            "scatter",
        );
        call(
            &mut s,
            "set_emission_axis_preferences",
            json!({"reuse_across_populations":reuse}),
        );
        let peers = s.samples[0].plots[1..].to_vec();
        let before = destination(&s).clone();
        let original = science(&s);
        return_to(&mut s, "contour");
        assert_eq!(destination(&s).axis_ranges.y, Some([-22., 333.]));
        assert_eq!(destination(&s).settings.y_transform, Transform::Linear);
        assert_eq!(destination(&s).axis_ranges.x, before.axis_ranges.x);
        assert_eq!(
            destination(&s).settings.x_transform,
            before.settings.x_transform
        );
        assert_eq!(s.samples[0].plots[1..], peers);
        assert_eq!(science(&s), original);
        let accepted = destination(&s).clone();
        call(&mut s, "undo_edit", json!({}));
        assert_eq!(destination(&s), &before);
        call(&mut s, "redo_edit", json!({}));
        assert_eq!(destination(&s), &accepted);
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        assert_eq!(destination(&reopened), &accepted);
        assert!(
            serde_json::from_str::<Value>(&s.export_project().unwrap()).unwrap()["version"]
                .as_u64()
                .unwrap()
                <= 40
        );
    }
}

#[test]
fn both_axis_ties_choose_same_population_y_but_cross_population_x() {
    for same in [false, true] {
        let mut s = fixture(0, 1);
        gate(&mut s, "cross", 0., 2.);
        let id = donor(
            &mut s,
            1,
            1,
            if same { None } else { Some("cross") },
            json!({"x":[10.,110.],"y":[20.,220.]}),
            "scatter",
        );
        let mut st = settings(1, 1);
        st["x_transform"] = json!({"type":"asinh","cofactor":3.});
        st["y_transform"] = json!({"type":"asinh","cofactor":7.});
        call(&mut s, "set_plot", json!({"plot_id":id,"settings":st}));
        return_to(&mut s, "scatter");
        assert_eq!(
            destination(&s).axis_ranges.y,
            Some(if same { [20., 220.] } else { [10., 110.] })
        );
        assert_eq!(
            destination(&s).settings.y_transform,
            Transform::Asinh {
                cofactor: if same { 7. } else { 3. }
            }
        );
    }
}

#[test]
fn disabled_cross_population_ignores_reference_but_time_histogram_dormant_y_and_spectrum_never_match(
) {
    let mut s = fixture(0, 1);
    gate(&mut s, "cross", 0., 2.);
    donor(
        &mut s,
        2,
        1,
        Some("cross"),
        json!({"x":[1.,999.],"y":[10.,123.]}),
        "scatter",
    );
    donor(
        &mut s,
        2,
        1,
        None,
        json!({"x":[1.,999.],"y":[0.,234.]}),
        "histogram",
    );
    donor(&mut s, 2, 1, None, Value::Null, "spectrum");
    call(
        &mut s,
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":false}),
    );
    return_to(&mut s, "density");
    assert!(matches!(
        destination(&s).settings.y_transform,
        Transform::Logicle { .. }
    ));
    assert_eq!(destination(&s).axis_ranges.y, Some([0., 1000.]));

    let mut time = fixture(2, 3);
    let id = donor(
        &mut time,
        2,
        3,
        None,
        json!({"x":[1.,999.],"y":[100.,999.]}),
        "scatter",
    );
    let mut st = settings(2, 3);
    st["y_transform"] = json!({"type":"asinh","cofactor":17.});
    call(&mut time, "set_plot", json!({"plot_id":id,"settings":st}));
    return_to(&mut time, "scatter");
    assert_eq!(destination(&time).settings.y_transform, Transform::Linear);
    assert_eq!(destination(&time).axis_ranges.y, Some([0., 3.]));
}

#[test]
fn dynamic_donor_requires_actual_available_view_and_copies_its_four_percent_padded_bounds() {
    let mut s = fixture(2, 1);
    let id = donor(&mut s, 4, 1, None, Value::Null, "scatter");
    s.samples[0]
        .original
        .unavailable_channels
        .insert(4, "unavailable unrelated axis".into());
    s.samples[0].original.columns[4].clear();
    let before = format!("{s:?}");
    let dest = destination(&s).id.clone();
    assert!(s
        .dispatch("set_plot", json!({"plot_id":dest,"kind":"density"}))
        .is_err());
    assert_eq!(format!("{s:?}"), before);
    s.samples[0].original.unavailable_channels.remove(&4);
    // The off-axis invalid event is excluded from the donor's actual view.
    s.samples[0].original.columns[4] = vec![f32::NAN, 200., 100., 200.];
    s.samples[0].original.columns[1] = vec![9999., 200., 100., 200.];
    return_to(&mut s, "density");
    assert_eq!(destination(&s).axis_ranges.y, Some([96., 204.]));
    assert_eq!(destination(&s).settings.y_transform, Transform::Linear);
    assert!(by_id(&s, &id).axis_ranges.y.is_none());
}

#[test]
fn unavailable_first_dynamic_reference_errors_atomically_instead_of_using_older_explicit_reference()
{
    let mut s = fixture(2, 1);
    donor(
        &mut s,
        2,
        1,
        None,
        json!({"x":[0.,1000.],"y":[10.,200.]}),
        "scatter",
    );
    donor(&mut s, 2, 1, None, Value::Null, "scatter");
    s.samples[0]
        .original
        .unavailable_channels
        .insert(1, "missing restored parameter".into());
    s.samples[0].original.columns[1].clear();
    let before = format!("{s:?}");
    let id = destination(&s).id.clone();
    assert!(s
        .dispatch("set_plot", json!({"plot_id":id,"kind":"scatter"}))
        .is_err());
    assert_eq!(format!("{s:?}"), before);

    // The chosen donor has concrete axes despite unavailable scientific values.
    let last = s.samples[0].plots.last().unwrap().id.clone();
    call(
        &mut s,
        "set_plot",
        json!({"plot_id":last,"axis_ranges":{"x":[0.,1000.],"y":[22.,222.]}}),
    );
    let rendered = return_to(&mut s, "scatter");
    assert_eq!(destination(&s).axis_ranges.y, Some([22., 222.]));
    let p = rendered["plot_views"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == id)
        .unwrap();
    assert_eq!(p["data"]["available"], false);
}

#[test]
fn absent_y_reference_defaults_use_accepted_population_and_preserve_x_maximum() {
    let mut s = fixture(0, 1);
    // Accepted compensation makes fluorescence1 [45,90,45,90].
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.55],[0.,1.]],"method":"compensation"}),
    );
    let before = science(&s);
    return_to(&mut s, "density");
    assert!(matches!(
        destination(&s).settings.x_transform,
        Transform::Logicle { .. }
    ));
    assert!(matches!(
        destination(&s).settings.y_transform,
        Transform::Logicle { .. }
    ));
    // A zero proposal still replaces a negative existing minimum.
    assert_eq!(destination(&s).axis_ranges.x, Some([0., 777.]));
    assert_eq!(destination(&s).axis_ranges.y, Some([0., 1000.]));
    assert_eq!(science(&s), before);

    let mut negative = fixture(0, 1);
    negative.samples[0].original.columns[0] = vec![100., 100., 100., 100.];
    negative.samples[0].original.columns[1] = vec![19., 21., 19., 21.];
    call(
        &mut negative,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.],[0.2,1.]],"method":"compensation"}),
    );
    let raw = science(&negative);
    return_to(&mut negative, "scatter");
    // Raw FL2 has no negatives; accepted FL2 is[-1,1,-1,1].
    assert_eq!(destination(&negative).axis_ranges.y, Some([-2., 1000.]));
    let Transform::Logicle { w, .. } = destination(&negative).settings.y_transform else {
        panic!("logicle")
    };
    assert!((w - (2_f64 * std::f64::consts::E).log10() / 2.).abs() < 1e-12);
    assert_eq!(science(&negative), raw);
}

#[test]
fn nonfluorescence_population_defaults_and_empty_population_do_not_invent_a_fit() {
    let mut s = fixture(2, 4);
    return_to(&mut s, "density");
    assert_eq!(destination(&s).settings.x_transform, Transform::Linear);
    assert_eq!(destination(&s).axis_ranges.x, Some([-20., 777.]));
    assert_eq!(destination(&s).settings.y_transform, Transform::Linear);
    assert_eq!(destination(&s).axis_ranges.y, Some([67., 1000.]));

    let mut empty = fixture(0, 1);
    gate(&mut empty, "empty", 100., 200.);
    let id = destination(&empty).id.clone();
    call(
        &mut empty,
        "set_plot_population",
        json!({"plot_id":id,"population_gate_id":"empty"}),
    );
    let rendered = return_to(&mut empty, "scatter");
    assert_eq!(rendered["plot"]["population_total"], 0);
    let p = destination(&empty);
    assert!(p
        .axis_ranges
        .y
        .is_some_and(|r| r[0].is_finite() && r[1].is_finite() && r[0] < r[1]));
    for setting in p.logicle_settings.values() {
        assert!(setting
            .source
            .as_ref()
            .is_none_or(|source| source.automatic_population.is_none()));
    }
}

#[test]
fn explicit_settings_or_ranges_override_automatic_restoration() {
    for explicit in ["settings", "axis_ranges"] {
        let mut s = fixture(0, 1);
        donor(
            &mut s,
            2,
            1,
            None,
            json!({"x":[1.,1000.],"y":[100.,900.]}),
            "scatter",
        );
        let id = destination(&s).id.clone();
        let mut req = json!({"plot_id":id,"kind":"scatter"});
        if explicit == "settings" {
            req[explicit] = settings(0, 1);
        } else {
            req[explicit] = json!({"x":[-7.,321.],"y":[-9.,432.]});
        }
        call(&mut s, "set_plot", req);
        assert_eq!(destination(&s).settings.x_transform, Transform::Linear);
        assert_eq!(destination(&s).settings.y_transform, Transform::Linear);
        assert_eq!(
            destination(&s).axis_ranges.y,
            if explicit == "settings" {
                None
            } else {
                Some([-9., 432.])
            }
        );
    }
}

fn manual_logicle(s: &mut Session, id: &str, x: usize, y: usize, axis: &str, below: f64) {
    let mut st = settings(x, y);
    st[format!("{axis}_transform")] = json!({"type":"logicle","t":1000.,"w":0.5,"m":4.5,"a":0.});
    call(
        s,
        "set_plot_axes",
        json!({"plot_id":id,"settings":st,"logicle":{"axis":axis,"mode":"below_zero","magnitude":below}}),
    );
}

#[test]
fn x_reference_setting_installs_only_with_y_reference_without_copying_x_range_or_type() {
    for with_y in [false, true] {
        for current_logicle in [false, true] {
            let mut s = fixture(0, 1);
            call(
                &mut s,
                "set_emission_axis_preferences",
                json!({"reuse_across_populations":false}),
            );
            let dest = destination(&s).id.clone();
            if current_logicle {
                manual_logicle(&mut s, &dest, 0, 1, "x", 10.);
            }
            let x = donor(
                &mut s,
                0,
                2,
                None,
                json!({"x":[-99.,999.],"y":[1.,99.]}),
                "scatter",
            );
            manual_logicle(&mut s, &x, 0, 2, "x", 100.);
            let reference = by_id(&s, &x).logicle_settings[&0].clone();
            if with_y {
                donor(
                    &mut s,
                    2,
                    1,
                    None,
                    json!({"x":[1.,999.],"y":[-20.,200.]}),
                    "scatter",
                );
            }
            let before = destination(&s).clone();
            let peers = s.samples[0].plots[1..].to_vec();
            return_to(&mut s, "scatter");
            assert_eq!(destination(&s).axis_ranges.x, before.axis_ranges.x);
            if with_y {
                assert_eq!(destination(&s).logicle_settings[&0], reference);
                assert_eq!(
                    destination(&s).settings.x_transform,
                    if current_logicle {
                        reference.transform
                    } else {
                        Transform::Linear
                    }
                );
            } else {
                assert_eq!(
                    destination(&s).settings.x_transform,
                    before.settings.x_transform
                );
                assert_eq!(
                    destination(&s).logicle_settings.get(&0),
                    before.logicle_settings.get(&0)
                );
            }
            assert_eq!(s.samples[0].plots[1..], peers);
        }
    }
}

#[test]
fn automatic_x_bounds_retain_old_histogram_extent_instead_of_new_two_dimensional_padding() {
    let mut s = fixture(0, 1);
    let id = destination(&s).id.clone();
    call(&mut s, "set_plot", json!({"plot_id":id,"axis_ranges":null}));
    assert!(destination(&s).axis_ranges.x.is_none());
    return_to(&mut s, "scatter");
    assert!(matches!(
        destination(&s).settings.x_transform,
        Transform::Logicle { .. }
    ));
    assert_eq!(destination(&s).axis_ranges.x, Some([100., 200.]));
}

#[test]
fn fallback_uses_destination_population_and_fails_atomically_for_unavailable_parameter() {
    let mut s = fixture(2, 1);
    s.samples[0].original.columns[1] = vec![-20., -10., 100., 200.];
    gate(&mut s, "positive_only", 2., 3.);
    let id = destination(&s).id.clone();
    call(
        &mut s,
        "set_plot_population",
        json!({"plot_id":id,"population_gate_id":"positive_only"}),
    );
    let before = science(&s);
    return_to(&mut s, "density");
    assert_eq!(destination(&s).axis_ranges.y, Some([0., 1000.]));
    assert_eq!(science(&s), before);

    let mut unavailable = fixture(2, 1);
    unavailable.samples[0]
        .original
        .unavailable_channels
        .insert(1, "missing Y".into());
    unavailable.samples[0].original.columns[1].clear();
    let before = format!("{unavailable:?}");
    let id = destination(&unavailable).id.clone();
    assert!(unavailable
        .dispatch("set_plot", json!({"plot_id":id,"kind":"scatter"}))
        .is_err());
    assert_eq!(format!("{unavailable:?}"), before);
}

#[test]
fn negative_x_minimum_correction_uses_strict_half_unit_difference() {
    for with_y_reference in [false, true] {
        for (old_min, expected) in [
            (-2.25, -2.25),
            (-2.5, -2.5),
            (-2.5001, -2.),
            (-1.5, -1.5),
            (-1.4, -2.),
        ] {
            let mut s = fixture(0, 1);
            s.samples[0].original.columns[0] = vec![-1., 1., -1., 1.];
            let id = destination(&s).id.clone();
            call(
                &mut s,
                "set_plot",
                json!({"plot_id":id,"axis_ranges":{"x":[old_min,777.],"y":null}}),
            );
            if with_y_reference {
                donor(
                    &mut s,
                    2,
                    1,
                    None,
                    json!({"x":[0.,1000.],"y":[10.,999.]}),
                    "scatter",
                );
            }
            return_to(&mut s, "scatter");
            assert_eq!(
                destination(&s).axis_ranges.x,
                Some([expected, 777.]),
                "old minimum {old_min}; Y reference {with_y_reference}"
            );
        }
    }
}

#[test]
fn reorder_changes_reverse_reference_precedence() {
    let mut s = fixture(2, 1);
    let dest = destination(&s).id.clone();
    let a = donor(
        &mut s,
        2,
        1,
        None,
        json!({"x":[0.,1000.],"y":[11.,111.]}),
        "scatter",
    );
    let b = donor(
        &mut s,
        2,
        1,
        None,
        json!({"x":[0.,1000.],"y":[22.,222.]}),
        "scatter",
    );
    return_to(&mut s, "scatter");
    assert_eq!(destination(&s).axis_ranges.y, Some([22., 222.]));
    call(&mut s, "undo_edit", json!({}));
    call(&mut s, "reorder_plots", json!({"plot_ids":[dest,b,a]}));
    return_to(&mut s, "scatter");
    assert_eq!(by_id(&s, &dest).axis_ranges.y, Some([11., 111.]));
}

#[test]
fn x_reference_branch_keeps_old_histogram_dynamic_extent_and_current_logicle_does_not_refit() {
    let mut s = fixture(0, 1);
    let id = destination(&s).id.clone();
    call(&mut s, "set_plot", json!({"plot_id":id,"axis_ranges":null}));
    donor(
        &mut s,
        0,
        1,
        None,
        json!({"x":[1000.,2000.],"y":[20.,220.]}),
        "scatter",
    );
    return_to(&mut s, "density");
    assert_eq!(destination(&s).settings.x_transform, Transform::Linear);
    assert_eq!(destination(&s).axis_ranges.x, Some([100., 200.]));
    assert_eq!(destination(&s).axis_ranges.y, Some([20., 220.]));

    let mut logicle = fixture(0, 1);
    let id = destination(&logicle).id.clone();
    manual_logicle(&mut logicle, &id, 0, 1, "x", 10.);
    let before = destination(&logicle).clone();
    return_to(&mut logicle, "density");
    assert_eq!(
        destination(&logicle).settings.x_transform,
        before.settings.x_transform
    );
    assert_eq!(destination(&logicle).axis_ranges.x, before.axis_ranges.x);
    assert_eq!(
        destination(&logicle).logicle_settings[&0],
        before.logicle_settings[&0]
    );
}

#[test]
fn x_default_restores_logicle_minimum_before_tail_threshold_and_clears_only_old_transform_cache() {
    for with_y_reference in [false, true] {
        for (values, remembered, expected) in [
            (vec![100., 200., 100., 200.], -8., 0.),
            (vec![100., 200., 100., 200.], 5., 0.),
            (vec![-1., 1., -1., 1.], -2.25, -2.25),
            (vec![-1., 1., -1., 1.], -2.5, -2.5),
            (vec![-1., 1., -1., 1.], -2.75, -2.),
        ] {
            let mut s = fixture(0, 1);
            s.samples[0].original.columns[0] = values;
            let id = destination(&s).id.clone();
            // Populate all four minimum slots through real axis edits. The
            // current Linear lower bound deliberately differs from the dormant
            // Logicle one, so comparing a tail against the wrong cache fails.
            for (transform, minimum) in [
                (json!({"type":"log10"}), 2.),
                (json!({"type":"asinh","cofactor":2.}), -12.),
                (
                    json!({"type":"logicle","t":1000.,"w":0.5,"m":4.5,"a":0.}),
                    remembered,
                ),
                (json!({"type":"linear"}), -33.),
            ] {
                let mut st = serde_json::to_value(&destination(&s).settings).unwrap();
                st["x_transform"] = transform;
                // Change type first. A combined range-first edit intentionally
                // updates the outgoing transform's cache as well.
                call(&mut s, "set_plot_axes", json!({"plot_id":id,"settings":st}));
                call(
                    &mut s,
                    "set_plot_axes",
                    json!({"plot_id":id,"settings":st,"axis_ranges":{"x":[minimum,777.],"y":null}}),
                );
            }
            let before = destination(&s).axis_minima.x.clone();
            assert_eq!(before.linear, Some(-33.));
            assert_eq!(before.logicle, Some(remembered));
            assert_eq!(before.log10, Some(2.));
            assert_eq!(before.asinh, Some(-12.));
            let saved_setting = destination(&s).logicle_settings[&0].clone();
            if with_y_reference {
                donor(
                    &mut s,
                    2,
                    1,
                    None,
                    json!({"x":[0.,1000.],"y":[10.,999.]}),
                    "scatter",
                );
            }
            return_to(&mut s, "density");
            let after = &destination(&s).axis_minima.x;
            assert_eq!(
                destination(&s).axis_ranges.x,
                Some([expected, 777.]),
                "remembered minimum {remembered}; Y reference {with_y_reference}"
            );
            assert_eq!(after.linear, None);
            assert_eq!(after.logicle, Some(expected));
            assert_eq!(after.log10, before.log10);
            assert_eq!(after.asinh, before.asinh);
            assert_eq!(
                destination(&s).settings.x_transform,
                saved_setting.transform
            );
            assert_eq!(destination(&s).logicle_settings[&0], saved_setting);
        }
    }
}

#[test]
fn zero_width_nonnegative_restored_x_minimum_suppresses_zero_tail_correction() {
    let mut s = fixture(0, 1);
    let id = destination(&s).id.clone();
    let mut st = settings(0, 1);
    st["x_transform"] = json!({"type":"logicle","t":1000.,"w":0.,"m":3.,"a":0.});
    call(&mut s, "set_plot_axes", json!({"plot_id":id,"settings":st}));
    call(
        &mut s,
        "set_plot_axes",
        json!({"plot_id":id,"settings":st,"axis_ranges":{"x":[5.,777.],"y":null}}),
    );
    st["x_transform"] = json!({"type":"linear"});
    call(&mut s, "set_plot_axes", json!({"plot_id":id,"settings":st}));
    call(
        &mut s,
        "set_plot_axes",
        json!({"plot_id":id,"settings":st,"axis_ranges":{"x":[-33.,777.],"y":null}}),
    );
    assert_eq!(destination(&s).axis_minima.x.logicle, Some(5.));
    let setting = destination(&s).logicle_settings[&0].clone();
    return_to(&mut s, "scatter");
    assert_eq!(destination(&s).axis_ranges.x, Some([5., 777.]));
    assert_eq!(destination(&s).axis_minima.x.linear, None);
    assert_eq!(destination(&s).logicle_settings[&0], setting);
}

#[test]
fn saved_y_logicle_shape_source_and_expiry_survive_default_restoration_without_refit() {
    for expired in [false, true] {
        let mut s = fixture(2, 1);
        let id = destination(&s).id.clone();
        call(
            &mut s,
            "set_plot",
            json!({"plot_id":id,"kind":"scatter","settings":settings(2,1)}),
        );
        manual_logicle(&mut s, &id, 2, 1, "y", 50.);
        call(&mut s, "set_plot", json!({"plot_id":id,"kind":"histogram"}));
        s.samples[0].plots[0]
            .logicle_settings
            .get_mut(&1)
            .unwrap()
            .expired = expired;
        let remembered = destination(&s).logicle_settings[&1].clone();
        assert_eq!(remembered.source.as_ref().unwrap().below_zero, 50.);
        let before = science(&s);
        return_to(&mut s, "scatter");
        assert_eq!(destination(&s).settings.y_transform, remembered.transform);
        assert_eq!(destination(&s).logicle_settings[&1], remembered);
        assert_eq!(destination(&s).axis_ranges.y, Some([0., 1000.]));
        assert_eq!(science(&s), before);
    }
}
