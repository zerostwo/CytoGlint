//! Independent numerical oracles for the opt-in interactive retry protocol.
//! These test product policy, not the unverified shipped MathNet tolerance.
use flow_core::{
    model::{Channel, Dataset},
    numerics::Transform,
    session::{PlotSettings, Session},
};
use serde_json::{json, Value};

fn dataset(name: &str) -> Dataset {
    Dataset {
        name: name.into(),
        channels: ["FL1-A", "FL2-A", "FL3-A", "FSC-A"]
            .map(|name| Channel {
                name: name.into(),
                label: String::new(),
                range: 262144.,
            })
            .to_vec(),
        columns: vec![
            vec![10., 20., 40.],
            vec![30., 45., 75.],
            vec![9., 11., 15.],
            vec![100.; 3],
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, command: &str, request: Value) -> Value {
    s.dispatch(command, request)
        .unwrap_or_else(|e| panic!("{command}: {e}"))
}
fn axes(s: &mut Session, x: usize, y: usize) {
    s.samples[0].plots[0].settings = PlotSettings {
        x,
        y,
        x_transform: Transform::Linear,
        y_transform: Transform::Linear,
        max_points: 100,
    };
    s.samples[0].sync_active_plot_aliases();
}
fn ordinary(upper: f64, lower: f64) -> Session {
    let mut s = Session::default();
    s.add_dataset(dataset("retry fixture")).unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,upper],[lower,1.]],"method":"compensation"}),
    );
    axes(&mut s, 0, 1);
    s
}
fn spectral_three() -> Session {
    let mut s = Session::default();
    s.add_dataset(dataset("residual fixture")).unwrap();
    call(
        &mut s,
        "compensate",
        json!({
        "channels":[0,1,2],"matrix":[[1.,0.1,0.],[0.2,1.,0.],[0.,0.,1.]],"method":"ls",
            "source_channels":[{"name":"A-A","label":"A","range":262144.},{"name":"B-A","label":"B","range":262144.},{"name":"C-A","label":"C","range":262144.}],
            "residual_matrix":[[1.,1.,0.5],[0.2,1.,0.],[1.,0.,1.]]
        }),
    );
    axes(&mut s, 4, 5);
    s
}
fn request(s: &Session, source: usize, target: usize, percent: f64, previous: f64) -> Value {
    json!({"plot_id":s.samples[0].plots[0].id,"source":source,"target":target,"percent":percent,
        "interaction":{"previous_percent":previous,"expected_model":s.samples[0].compensation_state}})
}
fn assert_pure(s: &mut Session, command: &str, request: Value) -> Value {
    // Debug includes caches, histories and preferences omitted by project serde.
    let before = format!("{s:?}");
    let result = call(s, command, request);
    assert_eq!(format!("{s:?}"), before);
    result
}
fn rejects(s: &mut Session, command: &str, request: Value) -> String {
    let before = format!("{s:?}");
    let error = s.dispatch(command, request).unwrap_err();
    assert_eq!(format!("{s:?}"), before, "{command}: {error}");
    error
}
fn close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() <= 2e-5 * expected.abs().max(1.),
        "{actual} != {expected}"
    );
}
fn resolution(result: &Value, requested: f64, actual: f64, retried: bool) {
    close(result["requested_percent"].as_f64().unwrap(), requested);
    close(result["percent"].as_f64().unwrap(), actual);
    assert_eq!(result["retried"], retried);
}
fn inverse(x: f64, y: f64, upper: f64, lower: f64) -> [f64; 2] {
    [
        (x - upper * y) / (1. - upper * lower),
        (y - lower * x) / (1. - upper * lower),
    ]
}
fn open(s: &mut Session) -> Value {
    let id = s.active_id.clone().unwrap();
    assert_pure(s, "open_bivariate_draft", json!({"sample_id":id}))
}
fn bivariate_request(opened: &Value, source: usize, target: usize, percent: f64) -> Value {
    json!({"sample_id":opened["sample_id"],"base":opened["base"],"matrix":opened["matrix"],"source":source,"target":target,"percent":percent})
}

#[test]
fn singular_crossing_uses_last_successful_interaction_not_drag_start_or_raw_request() {
    let mut s = ordinary(2., 0.2);
    let up = request(&s, 0, 1, 50., 20.);
    let resolved = assert_pure(&mut s, "resolve_quick_compensation", up.clone());
    resolution(&resolved, 50., 50.1, true);
    let preview_up = assert_pure(&mut s, "preview_compensation", up);
    // Accepted sample remains at 20%; local last-successful preview is 50.1%.
    let down = request(&s, 0, 1, 50., 50.1);
    let resolved = assert_pure(&mut s, "resolve_quick_compensation", down.clone());
    resolution(&resolved, 50., 49.9, true);
    let preview_down = assert_pure(&mut s, "preview_compensation", down.clone());
    for (preview, lower) in [(&preview_up, 0.501), (&preview_down, 0.499)] {
        for (i, p) in preview["points"].as_array().unwrap().iter().enumerate() {
            let raw = &s.samples[0].original.columns;
            let expected = inverse(raw[0][i] as f64, raw[1][i] as f64, 2., lower);
            close(p[0].as_f64().unwrap(), expected[0]);
            close(p[1].as_f64().unwrap(), expected[1]);
        }
    }
    let before_model = s.samples[0].compensation_state.clone();
    let before_working = s.samples[0].data().columns.clone();
    let raw = s.samples[0].original.clone();
    let history = s.compensation_history.len();
    let committed = call(&mut s, "quick_compensate", down);
    assert_eq!(committed["plot"]["points"], preview_down["points"]);
    close(
        s.samples[0].compensation_state.as_ref().unwrap().matrix[1][0],
        0.499,
    );
    assert_eq!(json!(s.samples[0].original), json!(raw));
    assert_eq!(s.compensation_history.len(), history + 1);
    let accepted = s.samples[0].data().columns.clone();
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.samples[0].compensation_state, before_model);
    assert_eq!(s.samples[0].data().columns, before_working);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(s.samples[0].data().columns, accepted);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(reopened.samples[0].data().columns, accepted);
    assert_eq!(
        reopened.samples[0].compensation_state,
        s.samples[0].compensation_state
    );
    assert_eq!(json!(reopened.samples[0].original), json!(raw));
}

#[test]
fn strict_numeric_requests_still_reject_singularity_and_finite_ill_conditioning_never_retries() {
    let mut s = ordinary(2., 0.2);
    for command in ["preview_compensation", "quick_compensate"] {
        rejects(
            &mut s,
            command,
            json!({"source":0,"target":1,"percent":50.}),
        );
    }
    // det≈-2e-13: full numerical rank, but condition number exceeds 1e12.
    let ill = request(&s, 0, 1, 50.00000000001, 20.);
    for command in [
        "resolve_quick_compensation",
        "preview_compensation",
        "quick_compensate",
    ] {
        let error = rejects(&mut s, command, ill.clone());
        assert!(error.contains("ill-conditioned"), "{error}");
    }
    let ordinary = request(&s, 0, 1, 40., 20.);
    resolution(
        &assert_pure(&mut s, "resolve_quick_compensation", ordinary),
        40.,
        40.,
        false,
    );
}

#[test]
fn horizontal_direction_changes_receiver_x_source_y_without_transposing_the_other_cell() {
    let mut s = ordinary(0.2, 2.);
    let req = request(&s, 1, 0, 50., 20.);
    resolution(
        &assert_pure(&mut s, "resolve_quick_compensation", req.clone()),
        50.,
        50.1,
        true,
    );
    call(&mut s, "quick_compensate", req);
    let matrix = &s.samples[0].compensation_state.as_ref().unwrap().matrix;
    close(matrix[0][1], 0.501);
    assert_eq!(matrix[1][0], 2.);
    for i in 0..3 {
        let raw = &s.samples[0].original.columns;
        let expected = inverse(raw[0][i] as f64, raw[1][i] as f64, 0.501, 2.);
        for (j, value) in expected.into_iter().enumerate() {
            close(s.samples[0].data().columns[j][i] as f64, value);
        }
    }
}

#[test]
fn failed_second_attempt_stops_without_search_or_partial_commit() {
    let mut s = ordinary(2., 0.2);
    // det = epsilon * (q-.5). At q=.2 the matrix is accepted;
    // q=.5 is rank deficient and q=.501 is full rank but too ill-conditioned.
    // The one permitted retry must fail, even though more distant q values work.
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2],"matrix":[[1.,1.-1e-10,1.],[0.2,1.,0.5],[1.,1.,1.]],"method":"compensation"}),
    );
    let req = request(&s, 0, 1, 50., 20.);
    for command in [
        "resolve_quick_compensation",
        "preview_compensation",
        "quick_compensate",
    ] {
        let error = rejects(&mut s, command, req.clone());
        assert!(error.contains("ill-conditioned"), "{error}");
    }
    let opened = open(&mut s);
    let error = rejects(
        &mut s,
        "resolve_bivariate_quick",
        bivariate_request(&opened, 0, 1, 50.),
    );
    assert!(error.contains("ill-conditioned"), "{error}");
}

#[test]
fn residual_three_by_three_singularity_retries_and_preserves_reference_pipeline() {
    let mut s = spectral_three();
    let before_model = s.samples[0].compensation_state.clone().unwrap();
    let raw = s.samples[0].original.clone();
    let req = request(&s, 4, 5, 50., 20.);
    resolution(
        &assert_pure(&mut s, "resolve_quick_compensation", req.clone()),
        50.,
        50.1,
        true,
    );
    let preview = assert_pure(&mut s, "preview_compensation", req.clone());
    let committed = call(&mut s, "quick_compensate", req);
    assert_eq!(committed["plot"]["points"], preview["points"]);
    let model = s.samples[0].compensation_state.as_ref().unwrap();
    let mut expected_model = before_model.clone();
    expected_model.residual_matrix.as_mut().unwrap()[1][0] = 0.501;
    assert_eq!(model, &expected_model);
    for i in 0..3 {
        // Apply the independent asymmetric reference inverse first, with the
        // documented f32 intermediate output before residual correction.
        let [a, b] = inverse(raw.columns[0][i] as f64, raw.columns[1][i] as f64, 0.1, 0.2)
            .map(|v| v as f32 as f64);
        let c = raw.columns[2][i] as f64;
        let x = (a - b - 0.5 * c) / (0.5 - 0.501);
        for (j, expected) in [x, b - 0.501 * x, c - x].into_iter().enumerate() {
            close(s.samples[0].data().columns[4 + j][i] as f64, expected);
        }
    }
    assert_eq!(json!(s.samples[0].original), json!(raw));
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(
        s.samples[0].compensation_state.as_ref(),
        Some(&before_model)
    );
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(
        s.samples[0].compensation_state.as_ref(),
        Some(&expected_model)
    );
}

#[test]
fn residual_clamping_precedes_resolution_but_numeric_api_stays_strict() {
    for (requested, actual) in [(150., 99.), (-150., -99.)] {
        let mut s = spectral_three();
        let req = request(&s, 4, 5, requested, 20.);
        resolution(
            &assert_pure(&mut s, "resolve_quick_compensation", req.clone()),
            requested,
            actual,
            false,
        );
        rejects(
            &mut s,
            "quick_compensate",
            json!({"source":4,"target":5,"percent":requested}),
        );
        call(&mut s, "quick_compensate", req);
        close(
            s.samples[0]
                .compensation_state
                .as_ref()
                .unwrap()
                .residual_matrix
                .as_ref()
                .unwrap()[1][0],
            actual / 100.,
        );
    }
}

#[test]
fn residual_clamp_changes_retry_direction_before_comparing_the_successful_baseline() {
    let mut s = spectral_three();
    let mut model = s.samples[0].compensation_state.clone().unwrap();
    // det = .99-q, so the clamped request 99% is exactly singular.
    model.residual_matrix.as_mut().unwrap()[0][2] = 0.01;
    call(&mut s, "compensate", json!(model));
    // Last successful preview 99.1% is permitted beyond the initial clamp.
    // Raw150 > 99.1, but clamped99 < 99.1: retry must move DOWN to98.9.
    let req = request(&s, 4, 5, 150., 99.1);
    resolution(
        &assert_pure(&mut s, "resolve_quick_compensation", req.clone()),
        150.,
        98.9,
        true,
    );
    call(&mut s, "quick_compensate", req);
    close(
        s.samples[0]
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix
            .as_ref()
            .unwrap()[1][0],
        0.989,
    );

    let opened = open(&mut s);
    let mut req = bivariate_request(&opened, 0, 1, 150.);
    req["matrix"][1][0] = json!(0.991);
    let resolved = assert_pure(&mut s, "resolve_bivariate_quick", req);
    resolution(&resolved, 150., 98.9, true);
    close(resolved["matrix"][1][0].as_f64().unwrap(), 0.989);
}

#[test]
fn malformed_stale_invalid_baseline_and_protected_axes_fail_atomically() {
    let mut s = ordinary(2., 0.2);
    let valid = request(&s, 0, 1, 50., 20.);
    for interaction in [
        json!(null),
        json!(false),
        json!({}),
        json!({"previous_percent":20.}),
        json!({"previous_percent":"20","expected_model":s.samples[0].compensation_state}),
        json!({"previous_percent":20.,"expected_model":null}),
        json!({"previous_percent":50.,"expected_model":s.samples[0].compensation_state}),
        json!({"previous_percent":801.,"expected_model":s.samples[0].compensation_state}),
    ] {
        let mut req = valid.clone();
        req["interaction"] = interaction;
        for command in [
            "resolve_quick_compensation",
            "preview_compensation",
            "quick_compensate",
        ] {
            rejects(&mut s, command, req.clone());
        }
    }
    let mut protected = valid.clone();
    protected["source"] = json!(3);
    protected.as_object_mut().unwrap().remove("plot_id");
    rejects(&mut s, "resolve_quick_compensation", protected);
    call(
        &mut s,
        "quick_compensate",
        json!({"source":0,"target":1,"percent":30.}),
    );
    for command in [
        "resolve_quick_compensation",
        "preview_compensation",
        "quick_compensate",
    ] {
        rejects(&mut s, command, valid.clone());
    }
}

#[test]
fn single_retry_can_cross_the_conventional_slider_boundary_and_remain_replayable() {
    let mut s = ordinary(0.125, 0.2);
    let req = request(&s, 0, 1, 800., 20.);
    resolution(
        &assert_pure(&mut s, "resolve_quick_compensation", req.clone()),
        800.,
        800.1,
        true,
    );
    call(&mut s, "quick_compensate", req);
    close(
        s.samples[0].compensation_state.as_ref().unwrap().matrix[1][0],
        8.001,
    );
    // A valid actual baseline may lie one retry step beyond the input slider.
    let req = request(&s, 0, 1, 800., 800.1);
    resolution(
        &assert_pure(&mut s, "resolve_quick_compensation", req),
        800.,
        799.9,
        true,
    );
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(
        reopened.samples[0].compensation_state,
        s.samples[0].compensation_state
    );

    let mut s = ordinary(0.125, 0.2);
    let opened = open(&mut s);
    let resolved = assert_pure(
        &mut s,
        "resolve_bivariate_quick",
        bivariate_request(&opened, 0, 1, 800.),
    );
    resolution(&resolved, 800., 800.1, true);
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":opened["sample_id"],"base":opened["base"],"matrix":resolved["matrix"]}),
    );
    close(
        s.samples[0].compensation_state.as_ref().unwrap().matrix[1][0],
        8.001,
    );
}

#[test]
fn null_expected_model_binds_uncompensated_baseline_and_zero_delta_succeeds_if_valid() {
    let mut s = Session::default();
    s.add_dataset(dataset("raw")).unwrap();
    axes(&mut s, 0, 1);
    let req = request(&s, 0, 1, 20., 0.);
    assert!(req["interaction"]["expected_model"].is_null());
    let mut missing = req.clone();
    missing["interaction"]
        .as_object_mut()
        .unwrap()
        .remove("expected_model");
    for command in [
        "resolve_quick_compensation",
        "preview_compensation",
        "quick_compensate",
    ] {
        rejects(&mut s, command, missing.clone());
    }
    resolution(
        &assert_pure(&mut s, "resolve_quick_compensation", req.clone()),
        20.,
        20.,
        false,
    );
    call(&mut s, "quick_compensate", req);
    let zero = request(&s, 0, 1, 20., 20.);
    resolution(
        &assert_pure(&mut s, "resolve_quick_compensation", zero),
        20.,
        20.,
        false,
    );
}

#[test]
fn residual_retry_beyond_initial_clamp_can_commit_apply_and_reopen() {
    let mut s = spectral_three();
    let mut model = s.samples[0].compensation_state.clone().unwrap();
    model.residual_matrix.as_mut().unwrap()[0][2] = 0.01;
    call(&mut s, "compensate", json!(model));
    let opened = open(&mut s);
    let bi = assert_pure(
        &mut s,
        "resolve_bivariate_quick",
        bivariate_request(&opened, 0, 1, 99.),
    );
    resolution(&bi, 99., 99.1, true);
    let req = request(&s, 4, 5, 99., 20.);
    resolution(
        &assert_pure(&mut s, "resolve_quick_compensation", req.clone()),
        99.,
        99.1,
        true,
    );
    call(&mut s, "quick_compensate", req);
    let accepted = s.samples[0].compensation_state.clone();
    close(
        accepted.as_ref().unwrap().residual_matrix.as_ref().unwrap()[1][0],
        0.991,
    );
    call(&mut s, "undo_compensation", json!({}));
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":opened["sample_id"],"base":opened["base"],"matrix":bi["matrix"]}),
    );
    assert_eq!(s.samples[0].compensation_state, accepted);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(reopened.samples[0].compensation_state, accepted);
    assert_eq!(
        reopened.samples[0].data().columns,
        s.samples[0].data().columns
    );
}

#[test]
fn bivariate_retry_is_pure_stateful_and_apply_uses_actual_corrected_matrix() {
    let mut s = ordinary(2., 0.2);
    let opened = open(&mut s);
    let req = bivariate_request(&opened, 0, 1, 50.);
    let up = assert_pure(&mut s, "resolve_bivariate_quick", req.clone());
    resolution(&up, 50., 50.1, true);
    close(up["matrix"][1][0].as_f64().unwrap(), 0.501);
    let mut next = req;
    next["matrix"] = up["matrix"].clone();
    let down = assert_pure(&mut s, "resolve_bivariate_quick", next);
    resolution(&down, 50., 49.9, true);
    close(down["matrix"][1][0].as_f64().unwrap(), 0.499);
    let before = s.samples[0].compensation_state.clone();
    let history = s.compensation_history.len();
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":opened["sample_id"],"base":opened["base"],"matrix":down["matrix"]}),
    );
    assert_eq!(s.compensation_history.len(), history + 1);
    for i in 0..3 {
        let raw = &s.samples[0].original.columns;
        let expected = inverse(raw[0][i] as f64, raw[1][i] as f64, 2., 0.499);
        for (j, value) in expected.into_iter().enumerate() {
            close(s.samples[0].data().columns[j][i] as f64, value);
        }
    }
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.samples[0].compensation_state, before);
    call(&mut s, "redo_compensation", json!({}));
    // A stale draft cannot silently advance its local successful baseline.
    rejects(
        &mut s,
        "resolve_bivariate_quick",
        bivariate_request(&opened, 0, 1, 50.),
    );
}

#[test]
fn bivariate_residual_indices_are_matrix_indices_and_invalid_drafts_remain_atomic() {
    let mut s = spectral_three();
    let opened = open(&mut s);
    let req = bivariate_request(&opened, 0, 1, 50.);
    resolution(
        &assert_pure(&mut s, "resolve_bivariate_quick", req.clone()),
        50.,
        50.1,
        true,
    );
    for (source, target) in [(0, 0), (4, 5), (0, 99)] {
        rejects(
            &mut s,
            "resolve_bivariate_quick",
            bivariate_request(&opened, source, target, 50.),
        );
    }
    let mut invalid = req.clone();
    invalid["matrix"][1][0] = json!(0.5);
    rejects(&mut s, "resolve_bivariate_quick", invalid);
    let mut invalid = req;
    invalid["base"] = json!("stale");
    rejects(&mut s, "resolve_bivariate_quick", invalid);
    let mut mixed = ordinary(2., 0.2);
    mixed.samples[0].original.channels[2].name = "FL3-H".into();
    let opened = open(&mut mixed);
    rejects(
        &mut mixed,
        "resolve_bivariate_quick",
        bivariate_request(&opened, 0, 2, 20.),
    );
}

#[test]
fn corrected_interactive_commit_fans_out_by_channel_identity_and_undo_is_one_transaction() {
    let mut s = ordinary(2., 0.2);
    let authority = s.active_id.clone().unwrap();
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":authority}),
    );
    let mut reversed = dataset("recipient");
    reversed.channels.swap(0, 1);
    reversed.columns.swap(0, 1);
    s.add_dataset(reversed).unwrap();
    let recipient = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":authority,"target_ids":[recipient],"mode":"link"}),
    );
    call(&mut s, "select_sample", json!({"id":authority}));
    let before = s
        .samples
        .iter()
        .map(|v| v.data().columns.clone())
        .collect::<Vec<_>>();
    let raw = s
        .samples
        .iter()
        .map(|v| json!(v.original))
        .collect::<Vec<_>>();
    let history = s.compensation_history.len();
    let req = request(&s, 0, 1, 50., 20.);
    assert_pure(&mut s, "preview_compensation", req.clone());
    call(&mut s, "quick_compensate", req);
    assert_eq!(s.compensation_history.len(), history + 1);
    assert_eq!(
        s.samples[1].data().columns[1],
        s.samples[0].data().columns[0]
    );
    assert_eq!(
        s.samples[1].data().columns[0],
        s.samples[0].data().columns[1]
    );
    assert_eq!(
        s.samples[1].compensation_source_id.as_ref(),
        Some(&authority)
    );
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(
        s.samples
            .iter()
            .map(|v| v.data().columns.clone())
            .collect::<Vec<_>>(),
        before
    );
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(
        s.samples
            .iter()
            .map(|v| json!(v.original))
            .collect::<Vec<_>>(),
        raw
    );
}
