//! Independent checks of Create Selected's ordered, sample-local axis propagation.
use flow_core::{
    model::{Channel, Dataset},
    numerics::Transform,
    plots::PlotState,
    session::Session,
};
use serde_json::{json, Value};

fn channel(name: &str) -> Channel {
    Channel {
        name: name.into(),
        label: name.into(),
        range: 262144.,
    }
}
fn dataset(name: &str) -> Dataset {
    Dataset {
        name: name.into(),
        channels: ["FL1-A", "FL2-A", "FSC-A", "Time"].map(channel).into(),
        columns: vec![
            vec![10., 20., 40., 80.],
            vec![30., 40., 60., 100.],
            vec![5., 6., 7., 8.],
            vec![0., 1., 2., 3.],
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, command: &str, args: Value) -> Value {
    s.dispatch(command, args)
        .unwrap_or_else(|e| panic!("{command}: {e}"))
}
fn fixture(spectral: bool) -> Session {
    let mut s = Session::default();
    s.add_dataset(dataset("source")).unwrap();
    let mut m = json!({"channels":[0,1],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"});
    if spectral {
        m["method"] = json!("ls");
        m["source_channels"] = json!([channel("X-A"), channel("Y-A")]);
        m["residual_matrix"] = json!([[1., -0.1], [0.2, 1.]]);
    }
    call(&mut s, "compensate", m);
    s
}
fn settings(x: usize, y: usize) -> Value {
    json!({"x":x,"y":y,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100})
}
fn peer(s: &mut Session, x: usize, y: usize, kind: &str) -> String {
    call(
        s,
        "create_plot",
        json!({"kind":kind,"settings":settings(x,y)}),
    );
    s.active().unwrap().active_plot_id.clone().unwrap()
}
fn plot<'a>(s: &'a Session, id: &str) -> &'a PlotState {
    s.samples[0].plots.iter().find(|p| p.id == id).unwrap()
}
fn request(s: &mut Session, panels: Value) -> Value {
    let id = s.samples[0].id.clone();
    let o = call(s, "open_bivariate_draft", json!({"sample_id":id}));
    json!({"sample_id":id,"base":o["base"],"matrix":o["matrix"],"gate_id":null,"panels":panels,"kind":"scatter","x_transform":{"type":"asinh","cofactor":7.},"y_transform":{"type":"asinh","cofactor":19.}})
}
fn bits(s: &Session) -> Vec<Vec<Vec<u32>>> {
    s.samples
        .iter()
        .map(|s| {
            s.original
                .columns
                .iter()
                .map(|c| c.iter().map(|x| x.to_bits()).collect())
                .collect()
        })
        .collect()
}
fn snapshot(s: &Session) -> Value {
    json!({"session":s,"full_debug":format!("{s:?}"),"comp_past":format!("{:?}",s.compensation_history),"comp_future":format!("{:?}",s.compensation_future),"edit_past":format!("{:?}",s.edit_history),"edit_future":format!("{:?}",s.edit_future),"window_past":s.edit_window_history,"window_future":s.edit_window_future,"sequence":s.edit_sequence})
}

#[test]
fn enabled_creation_pushes_cross_orientation_and_replays_all_peer_axes() {
    let mut s = fixture(false);
    assert!(s.emission_axis_preferences.reuse_across_populations);
    let p = peer(&mut s, 1, 0, "scatter");
    let old = s.samples[0].plots.clone();
    let raw = bits(&s);
    let edit_count = s.edit_history.len();
    let comp_count = s.compensation_history.len();
    let req = request(
        &mut s,
        json!([{"x":0,"y":1,"axis_ranges":{"x":[-20.,200.],"y":[-40.,400.]}}]),
    );
    call(&mut s, "create_bivariate_plots", req);
    let target = plot(&s, &p);
    assert_eq!(
        target.settings.x_transform,
        Transform::Asinh { cofactor: 19. }
    );
    assert_eq!(
        target.settings.y_transform,
        Transform::Asinh { cofactor: 7. }
    );
    assert_eq!(target.axis_ranges.x, Some([-40., 400.]));
    assert_eq!(target.axis_ranges.y, Some([-20., 200.]));
    assert_eq!(s.edit_history.len(), edit_count + 1);
    assert_eq!(s.compensation_history.len(), comp_count);
    let accepted = s.samples[0].plots.clone();
    call(&mut s, "undo_edit", json!({}));
    assert_eq!(s.samples[0].plots, old);
    call(&mut s, "redo_edit", json!({}));
    assert_eq!(s.samples[0].plots, accepted);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(reopened.samples[0].plots, accepted);
    assert_eq!(bits(&reopened), raw);
    assert_eq!(bits(&s), raw);
}

#[test]
fn disabled_preference_keeps_existing_plots_and_each_requested_panel_independent() {
    let mut s = fixture(false);
    call(
        &mut s,
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":false}),
    );
    let old = s.samples[0].plots.clone();
    let req = request(
        &mut s,
        json!([
            {"x":0,"y":1,"axis_ranges":{"x":[0.,100.],"y":[0.,200.]}},
            {"x":1,"y":0,"axis_ranges":{"x":[0.,300.],"y":[0.,400.]}}
        ]),
    );
    call(&mut s, "create_bivariate_plots", req);
    assert_eq!(&s.samples[0].plots[..old.len()], old.as_slice());
    let created = &s.samples[0].plots[old.len()..];
    assert_eq!(created[0].axis_ranges.x, Some([0., 100.]));
    assert_eq!(created[0].axis_ranges.y, Some([0., 200.]));
    assert_eq!(created[1].axis_ranges.x, Some([0., 300.]));
    assert_eq!(created[1].axis_ranges.y, Some([0., 400.]));
}

#[test]
fn later_panels_keep_their_requested_axes_until_inserted_then_override_earlier_panels() {
    let mut s = fixture(false);
    let old_count = s.samples[0].plots.len();
    let req = request(
        &mut s,
        json!([
            {"x":0,"y":1,"axis_ranges":{"x":[0.,100.],"y":[0.,200.]}},
            {"x":1,"y":0,"axis_ranges":{"x":[0.,300.],"y":[0.,400.]}}
        ]),
    );
    call(&mut s, "create_bivariate_plots", req);
    let first = &s.samples[0].plots[old_count];
    let last = &s.samples[0].plots[old_count + 1];
    assert_eq!(last.axis_ranges.x, Some([0., 300.]));
    assert_eq!(last.axis_ranges.y, Some([0., 400.]));
    assert_eq!(first.axis_ranges.x, Some([0., 400.]));
    assert_eq!(first.axis_ranges.y, Some([0., 300.]));
    assert_eq!(
        first.settings.x_transform,
        Transform::Asinh { cofactor: 19. }
    );
    assert_eq!(
        first.settings.y_transform,
        Transform::Asinh { cofactor: 7. }
    );
    assert_eq!(
        s.samples[0].active_plot_id.as_deref(),
        Some(last.id.as_str())
    );
}

#[test]
fn time_count_spectrum_and_unrelated_sample_axes_are_excluded() {
    let mut s = fixture(false);
    let p = peer(&mut s, 3, 0, "scatter");
    let h = peer(&mut s, 0, 1, "histogram");
    let spectrum = peer(&mut s, 0, 1, "spectrum");
    let time_before = plot(&s, &p).clone();
    let hist_before = plot(&s, &h).clone();
    let spectrum_before = plot(&s, &spectrum).clone();
    s.add_dataset(dataset("unrelated active")).unwrap();
    let other = serde_json::to_value(&s.samples[1]).unwrap();
    let req = request(
        &mut s,
        json!([{"x":0,"y":3,"axis_ranges":{"x":[0.,200.],"y":[0.,20.]}}]),
    );
    call(&mut s, "create_bivariate_plots", req);
    let time = plot(&s, &p);
    assert_eq!(time.settings.x_transform, time_before.settings.x_transform);
    assert_eq!(time.axis_ranges.x, time_before.axis_ranges.x);
    assert_eq!(time.settings.y_transform, Transform::Asinh { cofactor: 7. });
    assert_eq!(time.axis_ranges.y, Some([0., 200.]));
    let hist = plot(&s, &h);
    assert_eq!(hist.settings.x_transform, Transform::Asinh { cofactor: 7. });
    assert_eq!(hist.settings.y_transform, hist_before.settings.y_transform);
    assert_eq!(hist.axis_ranges.y, hist_before.axis_ranges.y);
    assert_eq!(plot(&s, &spectrum), &spectrum_before);
    assert_eq!(serde_json::to_value(&s.samples[1]).unwrap(), other);
}

#[test]
fn dirty_conventional_and_spectral_create_keep_apply_separate_from_axis_edit_undo() {
    for spectral in [false, true] {
        let mut s = fixture(spectral);
        let (x, y) = if spectral { (4, 5) } else { (0, 1) };
        let p = peer(&mut s, y, x, "scatter");
        let old = s.samples[0].plots.clone();
        let old_model = s.samples[0].compensation_state.clone();
        let raw = bits(&s);
        let comp_count = s.compensation_history.len();
        let mut req = request(
            &mut s,
            json!([{"x":x,"y":y,"axis_ranges":{"x":[-20.,200.],"y":[-40.,400.]}}]),
        );
        let sign = if spectral { -1. } else { 1. };
        req["matrix"] = json!([[1., sign * 0.2], [sign * 0.3, 1.]]);
        call(&mut s, "create_bivariate_plots", req);
        assert_eq!(plot(&s, &p).axis_ranges.x, Some([-40., 400.]));
        assert_eq!(
            plot(&s, &p).settings.y_transform,
            Transform::Asinh { cofactor: 7. }
        );
        let accepted_model = s.samples[0].compensation_state.clone();
        assert_ne!(accepted_model, old_model);
        assert_eq!(s.compensation_history.len(), comp_count + 1);
        // Explicit inverse, including intermediate f32 rounding in the spectral path.
        for i in 0..4 {
            let raw = &s.samples[0].original.columns;
            let (mut a, mut b) = (raw[0][i] as f64, raw[1][i] as f64);
            if spectral {
                (a, b) = (
                    ((a - 0.1 * b) / 0.98) as f32 as f64,
                    ((b - 0.2 * a) / 0.98) as f32 as f64,
                );
            }
            let expected = [(a - sign * 0.2 * b) / 0.94, (b - sign * 0.3 * a) / 0.94];
            for (channel, value) in [x, y].into_iter().zip(expected) {
                assert!((s.samples[0].data().columns[channel][i] as f64 - value).abs() < 0.0001);
            }
        }
        call(&mut s, "undo_edit", json!({}));
        assert_eq!(s.samples[0].plots, old);
        assert_eq!(s.samples[0].compensation_state, accepted_model);
        call(&mut s, "redo_edit", json!({}));
        assert_eq!(plot(&s, &p).axis_ranges.x, Some([-40., 400.]));
        call(&mut s, "undo_compensation", json!({}));
        assert_eq!(s.samples[0].compensation_state, old_model);
        assert_eq!(plot(&s, &p).axis_ranges.x, Some([-40., 400.]));
        assert_eq!(bits(&s), raw);
    }
}

#[test]
fn late_recipient_gate_failure_rolls_back_dirty_apply_sharing_ids_and_histories() {
    let mut s = fixture(false);
    let source = s.samples[0].id.clone();
    let hist = peer(&mut s, 0, 1, "histogram");
    call(
        &mut s,
        "add_gate",
        json!({"plot_id":hist,"name":"negative boundary","shape":{"type":"range","min":-1.,"max":25.}}),
    );
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":source}),
    );
    s.add_dataset(dataset("linked")).unwrap();
    let linked = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":source,"target_ids":[linked],"mode":"link"}),
    );
    let mut req = request(
        &mut s,
        json!([{"x":0,"y":1,"axis_ranges":{"x":[1.,200.],"y":[1.,400.]}}]),
    );
    req["matrix"] = json!([[1., 0.1], [0.4, 1.]]);
    req["x_transform"] = json!({"type":"log10"});
    let before = snapshot(&s);
    let error = s
        .dispatch("create_bivariate_plots", req.clone())
        .expect_err("negative recipient gate cannot map to log10");
    assert!(
        error.to_lowercase().contains("log"),
        "unexpected error: {error}"
    );
    assert_eq!(snapshot(&s), before);
    // Prove the compensation candidate and source request itself were valid.
    call(
        &mut s,
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":false}),
    );
    call(&mut s, "create_bivariate_plots", req);
    assert_eq!(s.samples[0].data().columns, s.samples[1].data().columns);
}

#[test]
fn ellipse_recipient_geometry_is_part_of_single_create_undo_and_project_roundtrip() {
    let mut s = fixture(false);
    let p = peer(&mut s, 0, 1, "scatter");
    call(
        &mut s,
        "add_gate",
        json!({"plot_id":p,"name":"ellipse","shape":{"type":"ellipse","cx":30.,"cy":40.,"rx":20.,"ry":10.,"angle":0.3}}),
    );
    let before = s.samples[0].gates.clone();
    let req = request(
        &mut s,
        json!([{"x":0,"y":1,"axis_ranges":{"x":[-20.,200.],"y":[-40.,400.]}}]),
    );
    call(&mut s, "create_bivariate_plots", req);
    let accepted = s.samples[0].gates.clone();
    assert_ne!(accepted, before);
    let geometry = accepted[0].geometry().unwrap();
    assert_eq!(geometry.x_transform, Transform::Asinh { cofactor: 7. });
    geometry
        .ellipse_frame
        .as_ref()
        .unwrap()
        .validate_against(&geometry.shape)
        .unwrap();
    call(&mut s, "undo_edit", json!({}));
    assert_eq!(s.samples[0].gates, before);
    call(&mut s, "redo_edit", json!({}));
    assert_eq!(s.samples[0].gates, accepted);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(reopened.samples[0].gates, accepted);
}

#[test]
fn automatic_logicle_metadata_propagates_by_channel_with_its_population_provenance() {
    let mut s = fixture(false);
    let peer = peer(&mut s, 1, 0, "scatter");
    let mut create = request(&mut s, json!([{"x":0,"y":1}]));
    let fitted = call(
        &mut s,
        "autobelowzero_bivariate_axes",
        json!({
            "sample_id":create["sample_id"],"base":create["base"],"matrix":create["matrix"],
            "mode":"blank","gate_id":null,"panels":[],"max_events":50000,
            "x_transform":{"type":"linear"},"y_transform":{"type":"linear"},
            "axis_views":{"FL1-A":{"transform":{"type":"logicle","t":262144.,"w":0.5,"m":4.5,"a":0.},"range":[-100.,1000.]}},
            "below_zero_axes":[{"index":0,"maximum":1000.}]
        }),
    );
    let setting = fitted["axis_views"]["FL1-A"]["logicle_setting"].clone();
    assert_eq!(
        setting["source"]["automatic_population"],
        json!({"gate_name":null})
    );
    create["view"] = json!({"gate_name":null,"axes":fitted["axis_views"]});
    call(&mut s, "create_bivariate_plots", create);
    let actual = serde_json::to_value(plot(&s, &peer)).unwrap();
    assert_eq!(actual["logicle_settings"]["0"], setting);
    assert_eq!(actual["settings"]["y_transform"], setting["transform"]);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(
        serde_json::to_value(plot(&reopened, &peer)).unwrap()["logicle_settings"]["0"],
        setting
    );
    // A subsequent local source-axis edit cannot mutate the copied recipient setting.
    let source = s.samples[0].plots.last().unwrap().id.clone();
    call(
        &mut s,
        "set_plot",
        json!({"plot_id":source,"settings":settings(0,1)}),
    );
    assert_eq!(
        serde_json::to_value(plot(&s, &peer)).unwrap()["logicle_settings"]["0"],
        setting
    );
}

#[test]
fn preview_and_apply_do_not_push_preview_axes_into_workspace() {
    let mut s = fixture(false);
    let old = s.samples[0].plots.clone();
    let mut req = request(&mut s, json!([{"x":0,"y":1}]));
    req["matrix"] = json!([[1., 0.1], [0.4, 1.]]);
    call(
        &mut s,
        "preview_bivariate_draft",
        json!({
            "sample_id":req["sample_id"],"base":req["base"],"matrix":req["matrix"],
            "mode":"editing","gate_id":null,"panels":req["panels"],"max_events":50000,
            "x_transform":req["x_transform"],"y_transform":req["y_transform"]
        }),
    );
    assert_eq!(s.samples[0].plots, old);
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({
            "sample_id":req["sample_id"],"base":req["base"],"matrix":req["matrix"],
            "view":{"gate_name":null,"axes":{"FL1-A":{"transform":req["x_transform"],"range":[0.,200.]},"FL2-A":{"transform":req["y_transform"],"range":[0.,400.]}}}
        }),
    );
    assert_eq!(s.samples[0].plots, old);
}

fn control_cloud(second: bool) -> Dataset {
    let mut d = Dataset {
        name: format!("control {second}"),
        channels: ["FL1-A", "FL2-A", "FSC-A", "SSC-A"].map(channel).into(),
        columns: vec![vec![12.; 32], vec![22.; 32], vec![0.1; 32], vec![0.1; 32]],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    };
    for i in 0..20 {
        for j in 0..20 {
            d.columns[0].push(if second { 112. } else { 1012. });
            d.columns[1].push(if second {
                1022.
            } else {
                22. + 1000. * (0.1 + 0.01 * i as f32 + 0.003 * j as f32)
            });
            d.columns[2].push(0.5 + 0.1 * i as f32);
            d.columns[3].push(0.5 + 0.1 * j as f32);
        }
    }
    d
}

// Independent direct ellipse equation and mean ratio; no product masks or fitters.
fn cloud_coefficient(s: &Session, gate_id: &str) -> (usize, f64) {
    let sample = &s.samples[0];
    let g = sample
        .gates
        .iter()
        .find(|g| g.id == gate_id)
        .unwrap()
        .geometry()
        .unwrap();
    let flow_core::gates::Shape::Ellipse {
        cx,
        cy,
        rx,
        ry,
        angle,
    } = g.shape
    else {
        panic!("ellipse")
    };
    let forward = |t: &Transform, v: f64| match t {
        Transform::Linear => v,
        Transform::Asinh { cofactor } => (v / cofactor).asinh(),
        _ => panic!("unexpected transform"),
    };
    let mut count = 0;
    let mut sum_x = 0.;
    let mut sum_y = 0.;
    for e in 0..sample.original.events() {
        let x = forward(&g.x_transform, sample.original.columns[g.x][e] as f64) - cx;
        let y = forward(&g.y_transform, sample.original.columns[g.y][e] as f64) - cy;
        let u = x * angle.cos() + y * angle.sin();
        let v = -x * angle.sin() + y * angle.cos();
        if (u / rx).powi(2) + (v / ry).powi(2) <= 1. {
            count += 1;
            sum_x += sample.original.columns[0][e] as f64;
            sum_y += sample.original.columns[1][e] as f64;
        }
    }
    assert!(count > 10);
    (
        count,
        (sum_y / count as f64 - 22.) / (sum_x / count as f64 - 12.),
    )
}

#[test]
fn synced_ellipse_refits_automatic_rows_preserves_manual_rows_and_refreshes_linked_sample() {
    for manual in [false, true] {
        let mut s = Session::default();
        let mut controls = vec![];
        for i in 0..2 {
            s.add_dataset(control_cloud(i == 1)).unwrap();
            let sample = s.active_id.clone().unwrap();
            let owner = s.active().unwrap().active_plot_id.clone().unwrap();
            call(
                &mut s,
                "set_plot",
                json!({"plot_id":owner,"settings":settings(2,3)}),
            );
            call(
                &mut s,
                "add_gate",
                json!({"plot_id":owner,"name":"negative","shape":{"type":"rectangle","x_min":0.,"x_max":0.2,"y_min":0.,"y_max":0.2}}),
            );
            let negative = s.active().unwrap().gates.last().unwrap().id.clone();
            call(
                &mut s,
                "add_gate",
                json!({"plot_id":owner,"name":"positive","shape":{"type":"ellipse","cx":1.5,"cy":1.5,"rx":0.9,"ry":0.4,"angle":0.6}}),
            );
            let positive = s.active().unwrap().gates.last().unwrap().id.clone();
            controls.push(json!({"parameter":format!("FL{}-A",i+1),"sample_id":sample,"negative_gate_id":negative,"positive_gate_id":positive,"statistic":"mean"}));
        }
        s.add_dataset(control_cloud(false)).unwrap();
        let target = s.active_id.clone().unwrap();
        call(
            &mut s,
            "apply_auto_compensation",
            json!({"target_sample_id":target,"controls":controls}),
        );
        if manual {
            call(
                &mut s,
                "quick_compensate",
                json!({"source":0,"target":1,"percent":25.}),
            );
        }
        call(
            &mut s,
            "set_compensation_control",
            json!({"source_id":target}),
        );
        s.add_dataset(control_cloud(false)).unwrap();
        let linked = s.active_id.clone().unwrap();
        call(
            &mut s,
            "share_compensation",
            json!({"source_id":target,"target_ids":[linked],"mode":"link"}),
        );
        let positive = controls[0]["positive_gate_id"].as_str().unwrap();
        let before_oracle = cloud_coefficient(&s, positive);
        let before_models: Vec<_> = s
            .samples
            .iter()
            .map(|s| s.compensation_state.clone())
            .collect();
        let raw = bits(&s);
        let mut create = request(
            &mut s,
            json!([{"x":2,"y":3,"axis_ranges":{"x":[0.,3.],"y":[0.,3.]}}]),
        );
        create["x_transform"] = json!({"type":"asinh","cofactor":0.2});
        create["y_transform"] = json!({"type":"asinh","cofactor":3.});
        call(&mut s, "create_bivariate_plots", create);
        let (count, expected) = cloud_coefficient(&s, positive);
        assert_ne!(
            count, before_oracle.0,
            "fixture must change positive membership"
        );
        assert!(
            (expected - before_oracle.1).abs() > 0.001,
            "fixture must change fitted coefficient"
        );
        let auto = s.samples[2].auto_compensation.as_ref().unwrap();
        assert_eq!(
            auto.status,
            flow_core::auto_compensation_live::FitStatus::Valid
        );
        assert!((auto.automatic_model.as_ref().unwrap().matrix[1][0] - expected).abs() < 1e-6);
        assert_eq!(auto.report["populations"][0]["positive_events"], count);
        assert_eq!(
            auto.manual_parameters,
            if manual { vec!["FL1-A"] } else { vec![] }
        );
        let applied = if manual { 0.25 } else { expected };
        for sample in [&s.samples[2], &s.samples[3]] {
            let model = sample.compensation_state.as_ref().unwrap();
            assert!((model.matrix[1][0] - applied).abs() < 1e-6);
            assert!((model.matrix[0][1] - 0.1).abs() < 1e-6);
            for i in 0..sample.original.events() {
                let x = sample.original.columns[0][i] as f64;
                let y = sample.original.columns[1][i] as f64;
                let expected_x = (x - 0.1 * y) / (1. - 0.1 * applied);
                let expected_y = (y - applied * x) / (1. - 0.1 * applied);
                assert!((sample.data().columns[0][i] as f64 - expected_x).abs() < 0.0002);
                assert!((sample.data().columns[1][i] as f64 - expected_y).abs() < 0.0002);
            }
        }
        let after_models: Vec<_> = s
            .samples
            .iter()
            .map(|s| s.compensation_state.clone())
            .collect();
        call(&mut s, "undo_edit", json!({}));
        assert_eq!(cloud_coefficient(&s, positive), before_oracle);
        assert_eq!(
            s.samples
                .iter()
                .map(|s| s.compensation_state.clone())
                .collect::<Vec<_>>(),
            before_models
        );
        call(&mut s, "redo_edit", json!({}));
        assert_eq!(cloud_coefficient(&s, positive), (count, expected));
        assert_eq!(
            s.samples
                .iter()
                .map(|s| s.compensation_state.clone())
                .collect::<Vec<_>>(),
            after_models
        );
        assert_eq!(bits(&s), raw);
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        assert_eq!(
            reopened.samples[2].compensation_state,
            s.samples[2].compensation_state
        );
        assert_eq!(
            reopened.samples[3].compensation_state,
            s.samples[3].compensation_state
        );
    }
}
