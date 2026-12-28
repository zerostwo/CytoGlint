//! Bulk detector actions: source traversal order and independent scientific oracles.
use flow_core::{
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};

const NAMES: [&str; 6] = ["FL1-H", "FL2-H", "FL1-A", "FL2-A", "FL1", "FL2"];
fn dataset() -> Dataset {
    Dataset {
        name: "numeric pulse fixture".into(),
        channels: NAMES
            .iter()
            .map(|name| Channel {
                name: (*name).into(),
                label: "same marker".into(),
                range: 262144.,
            })
            .collect(),
        columns: [14., 21., 28., 42., 7., 10.5]
            .iter()
            .map(|v| vec![*v, *v * 2., *v * 3.])
            .collect(),
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn matrix(upper: [f64; 3], lower: [f64; 3]) -> Vec<Vec<f64>> {
    let mut result: Vec<Vec<_>> = (0..6)
        .map(|r| (0..6).map(|c| if r == c { 1. } else { 0. }).collect())
        .collect();
    for i in 0..3 {
        result[i * 2][i * 2 + 1] = upper[i];
        result[i * 2 + 1][i * 2] = lower[i];
    }
    result
}
fn baseline() -> Value {
    json!({"channels":[0,1,2,3,4,5],"matrix":matrix([0.2,0.3,0.4],[0.1,0.15,0.2]),"method":"compensation"})
}
fn call(s: &mut Session, command: &str, payload: Value) -> Value {
    s.dispatch(command, payload)
        .unwrap_or_else(|e| panic!("{command}: {e}"))
}
fn setup() -> Session {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    call(&mut s, "compensate", baseline());
    s
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|x| x.id == id).unwrap()
}
fn pure(s: &mut Session, command: &str, payload: Value) -> Value {
    let before = format!("{s:?}");
    let result = call(s, command, payload);
    assert_eq!(
        format!("{s:?}"),
        before,
        "{command} changed caches/history/accepted state"
    );
    result
}
fn rejects(s: &mut Session, command: &str, payload: Value) {
    let before = format!("{s:?}");
    assert!(
        s.dispatch(command, payload).is_err(),
        "{command} unexpectedly succeeded"
    );
    assert_eq!(format!("{s:?}"), before);
}
fn raw(s: &Session) -> Value {
    json!(s.samples.iter().map(|v| &v.original).collect::<Vec<_>>())
}
fn inverse(x: f64, y: f64, u: f64, l: f64) -> [f64; 2] {
    [(x - u * y) / (1. - u * l), (y - l * x) / (1. - u * l)]
}
fn close(actual: f32, expected: f64) {
    assert!(
        (actual as f64 - expected).abs() <= 2e-6 * expected.abs().max(1.),
        "{actual} != {expected}"
    );
}
fn check(s: &Session, id: &str, upper: [f64; 3], lower: [f64; 3]) {
    let item = sample(s, id);
    for family in 0..3 {
        let [a, b] = [NAMES[2 * family], NAMES[2 * family + 1]].map(|name| {
            item.original
                .channels
                .iter()
                .position(|c| c.name == name)
                .unwrap()
        });
        for e in 0..3 {
            let expected = inverse(
                item.original.columns[a][e] as f64,
                item.original.columns[b][e] as f64,
                upper[family],
                lower[family],
            );
            close(item.data().columns[a][e], expected[0]);
            close(item.data().columns[b][e], expected[1]);
        }
    }
}
fn open(s: &mut Session, id: &str) -> Value {
    pure(s, "open_bivariate_draft", json!({"sample_id":id}))
}

const ACTION: &str = "resolve_bivariate_matrix_action";
fn request(
    opened: &Value,
    action: &str,
    scope: &str,
    displayed: &[usize],
    selected: &[usize],
) -> Value {
    json!({"sample_id":opened["sample_id"],"base":opened["base"],"matrix":opened["matrix"],"action":action,"scope":scope,"displayed_parameters":displayed,"selected_parameters":selected})
}
fn success(result: &Value, attempted: usize, expected: Vec<Vec<f64>>) {
    assert_eq!(result["attempted"], attempted);
    assert_eq!(result["applied"], attempted);
    assert_eq!(result["failures"], json!([]));
    assert_eq!(result["matrix"], json!(expected));
}

#[test]
fn detector_clear_includes_hidden_area_and_bare_but_parameter_clear_stays_displayed() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let opened = open(&mut s, &id);
    let result = pure(
        &mut s,
        ACTION,
        request(&opened, "clear", "detector", &[0], &[]),
    );
    success(&result, 6, matrix([0.; 3], [0.1, 0.15, 0.2]));
    // Parameter scope has a displayed-only inner loop: a lone Height parameter
    // clears only its diagonal, so no off-diagonal coefficient changes.
    let result = pure(
        &mut s,
        ACTION,
        request(&opened, "clear", "parameter", &[0], &[]),
    );
    success(&result, 1, matrix([0.2, 0.3, 0.4], [0.1, 0.15, 0.2]));
    let result = pure(
        &mut s,
        ACTION,
        request(&opened, "clear", "parameter", &[0, 1], &[]),
    );
    success(&result, 4, matrix([0., 0.3, 0.4], [0., 0.15, 0.2]));
}

#[test]
fn restore_all_fans_out_opening_getter_values_instead_of_restoring_each_pulse() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let opened = open(&mut s, &id);
    let mut req = request(&opened, "restore_all", "detector", &[0, 1], &[]);
    req["matrix"] = json!(matrix([0.6; 3], [0.5; 3]));
    let result = pure(&mut s, ACTION, req);
    success(&result, 12, matrix([0.2; 3], [0.1; 3]));
    let mut req = request(
        &opened,
        "restore_all",
        "parameter",
        &[0, 1, 2, 3, 4, 5],
        &[],
    );
    req["matrix"] = json!(matrix([0.6; 3], [0.5; 3]));
    let result = pure(&mut s, ACTION, req);
    success(&result, 36, matrix([0.2, 0.3, 0.4], [0.1, 0.15, 0.2]));
}

#[test]
fn restore_current_uses_all_grid_detectors_and_keeps_repeated_mapped_visits() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let opened = open(&mut s, &id);
    let mut req = request(&opened, "restore_current", "detector", &[0], &[0]);
    req["matrix"] = json!(matrix([0.6; 3], [0.5; 3]));
    let result = pure(&mut s, ACTION, req);
    success(&result, 12, matrix([0.2; 3], [0.1; 3]));
    let mut req = request(&opened, "restore_current", "detector", &[0, 2], &[0, 2]);
    req["matrix"] = json!(matrix([0.6; 3], [0.5; 3]));
    let result = pure(&mut s, ACTION, req);
    success(&result, 24, matrix([0.2; 3], [0.1; 3]));
    let mut req = request(&opened, "restore_current", "parameter", &[0, 1], &[0]);
    req["matrix"] = json!(matrix([0.6; 3], [0.5; 3]));
    let result = pure(&mut s, ACTION, req);
    success(&result, 4, matrix([0.2, 0.6, 0.6], [0.1, 0.5, 0.5]));
}

#[test]
fn partial_restore_retains_failed_pulse_and_continues_later_direction_in_source_order() {
    let mut s = setup();
    let mut initial = baseline();
    initial["matrix"] = json!(matrix([0.25, 0.3, 0.4], [0.1, 0.15, 0.2]));
    call(&mut s, "compensate", initial);
    let id = s.active_id.clone().unwrap();
    let opened = open(&mut s, &id);
    let current = matrix([0.2, 0.3, 0.4], [0.1, 4., 0.2]);
    let mut req = request(&opened, "restore_all", "detector", &[0, 1], &[]);
    req["matrix"] = json!(current.clone());
    let result = pure(&mut s, ACTION, req);
    assert_eq!(result["attempted"], 12);
    assert_eq!(result["applied"], 11);
    assert_eq!(result["failures"].as_array().unwrap().len(), 1);
    assert_eq!(result["failures"][0]["source"], 3);
    assert_eq!(result["failures"][0]["target"], 2);
    assert_eq!(result["failures"][0]["percent"], 25.);
    assert_eq!(result["matrix"], json!(matrix([0.25, 0.3, 0.25], [0.1; 3])));
    let mut req = request(&opened, "restore_current", "detector", &[0], &[0]);
    req["matrix"] = json!(current.clone());
    let current_result = pure(&mut s, ACTION, req);
    assert_eq!(
        current_result, result,
        "current receiver precedes its reciprocal setter, including repeated self visits"
    );
    // Reversing displayed receiver traversal first repairs the reciprocal
    // Area coefficient, so the formerly singular requested upper now succeeds.
    let mut req = request(&opened, "restore_all", "detector", &[1, 0], &[]);
    req["matrix"] = json!(current);
    let result = pure(&mut s, ACTION, req);
    success(&result, 12, matrix([0.25; 3], [0.1; 3]));
    let mut initial = baseline();
    initial["matrix"] = json!(matrix([0.25, 0.25, 0.4], [0.1, 0.15, 0.2]));
    call(&mut s, "compensate", initial);
    let opened = open(&mut s, &id);
    let mut req = request(&opened, "restore_current", "parameter", &[2, 3], &[2]);
    req["matrix"] = json!(matrix([0.2, 0.3, 0.4], [0.1, 4., 0.2]));
    let result = pure(&mut s, ACTION, req);
    // The parameter route repairs receiver=other/source=current first; reversing
    // this order would reject the .25 upper while the reciprocal is still 4.
    success(&result, 4, matrix([0.2, 0.25, 0.4], [0.1, 0.15, 0.2]));
}

#[test]
fn nonunit_diagonal_actions_are_allowed_but_strict_cell_edit_is_still_protected() {
    let mut s = setup();
    let mut initial = baseline();
    let mut values = matrix([0.2, 0.3, 0.4], [0.1, 0.15, 0.2]);
    for (i, row) in values.iter_mut().enumerate() {
        row[i] = (i + 2) as f64;
    }
    initial["matrix"] = json!(values);
    call(&mut s, "compensate", initial);
    let id = s.active_id.clone().unwrap();
    let opened = open(&mut s, &id);
    let result = pure(
        &mut s,
        ACTION,
        request(&opened, "clear", "detector", &[0, 1], &[]),
    );
    success(&result, 12, matrix([0.; 3], [0.; 3]));
    let mut req = request(&opened, "restore_all", "detector", &[0, 1], &[]);
    req["matrix"] = result["matrix"].clone();
    let result = pure(&mut s, ACTION, req);
    let mut expected = matrix([0.2; 3], [0.1; 3]);
    for (i, row) in expected.iter_mut().enumerate() {
        row[i] = if i % 2 == 0 { 2. } else { 3. };
    }
    success(&result, 12, expected);
    let preview = pure(
        &mut s,
        "preview_bivariate_draft",
        json!({"sample_id":id,"base":opened["base"],"matrix":result["matrix"],"mode":"editing","gate_id":null,"panels":[{"x":0,"y":1}],"max_events":3,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"}}),
    );
    assert_eq!(preview["population_total"], 3);
    rejects(
        &mut s,
        "resolve_bivariate_matrix_cell",
        json!({"sample_id":id,"base":opened["base"],"matrix":opened["matrix"],"source":0,"target":0,"percent":100.}),
    );
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":id,"base":opened["base"],"matrix":result["matrix"]}),
    );
}

#[test]
fn parameter_clear_then_restore_preserves_each_nonunit_diagonal_even_for_bare_only() {
    for bare_only in [false, true] {
        let mut d = dataset();
        if bare_only {
            d.channels = d.channels[4..].to_vec();
            d.columns = d.columns[4..].to_vec();
        }
        let n = d.channels.len();
        let mut original: Vec<Vec<f64>> = (0..n)
            .map(|r| {
                (0..n)
                    .map(|c| if r == c { (r + 2) as f64 } else { 0. })
                    .collect()
            })
            .collect();
        for pair in 0..n / 2 {
            original[2 * pair][2 * pair + 1] = 0.2 + pair as f64 * 0.1;
            original[2 * pair + 1][2 * pair] = 0.1;
        }
        let indices: Vec<_> = (0..n).collect();
        let mut s = Session::default();
        s.add_dataset(d).unwrap();
        call(
            &mut s,
            "compensate",
            json!({"channels":indices,"matrix":original,"method":"compensation"}),
        );
        let id = s.active_id.clone().unwrap();
        let immutable = raw(&s);
        let opened = open(&mut s, &id);
        if bare_only {
            let layout = pure(&mut s, "detector_matrix_layout", json!({"sample_id":id}));
            assert_eq!(layout["detectors"], json!([]));
        }
        let cleared = pure(
            &mut s,
            ACTION,
            request(&opened, "clear", "parameter", &indices, &[]),
        );
        let identity = (0..n)
            .map(|r| (0..n).map(|c| if r == c { 1. } else { 0. }).collect())
            .collect();
        success(&cleared, n * n, identity);
        let mut req = request(&opened, "restore_all", "parameter", &indices, &[]);
        req["matrix"] = cleared["matrix"].clone();
        let restored = pure(&mut s, ACTION, req);
        success(&restored, n * n, original.clone());
        assert_eq!(raw(&s), immutable);
        // Clear is also a legal accepted result, including a bare-only domain.
        call(
            &mut s,
            "apply_bivariate_draft",
            json!({"sample_id":id,"base":opened["base"],"matrix":cleared["matrix"]}),
        );
        let after_clear = s.export_project().unwrap();
        call(&mut s, "undo_compensation", json!({}));
        assert_eq!(
            s.samples[0].compensation_state.as_ref().unwrap().matrix,
            original
        );
        call(&mut s, "redo_compensation", json!({}));
        assert_eq!(s.export_project().unwrap(), after_clear);
    }
}

#[test]
fn native_actions_do_not_write_bare_members_even_when_displayed_on_height() {
    let mut s = setup();
    for i in 0..6 {
        s.samples[0]
            .original
            .metadata
            .insert(format!("$P{}R", i + 1), "262144".into());
        s.samples[0]
            .original
            .metadata
            .insert(format!("#NCP{i}C"), (i % 2 + 1).to_string());
    }
    s.samples[0]
        .original
        .metadata
        .insert("$CYT".into(), "NovoCyte".into());
    s.samples[0]
        .original
        .metadata
        .insert("#NCFLConfig".into(), "BL1\nFITC\nHA\nBL2\nPE\nHA".into());
    let id = s.active_id.clone().unwrap();
    let opened = open(&mut s, &id);
    let result = pure(
        &mut s,
        ACTION,
        request(&opened, "clear", "detector", &[0, 1], &[]),
    );
    success(&result, 8, matrix([0., 0., 0.4], [0., 0., 0.2]));
}

#[test]
fn negative_opening_values_and_minus_one_diagonal_fallback_are_finitely_allowlisted() {
    let mut s = setup();
    let mut initial = baseline();
    let mut original = matrix([-0.2, 0.3, 0.4], [0.1, 0.15, 0.2]);
    original[0][0] = -1.;
    original[2][2] = 2.;
    original[4][4] = 3.;
    initial["matrix"] = json!(original);
    call(&mut s, "compensate", initial);
    let id = s.active_id.clone().unwrap();
    let opened = open(&mut s, &id);
    let mut req = request(&opened, "restore_all", "detector", &[0, 1], &[]);
    req["matrix"] = json!(matrix([0.6; 3], [0.5; 3]));
    let result = pure(&mut s, ACTION, req);
    let mut expected = matrix([-0.2; 3], [0.1; 3]);
    for i in [0, 2, 4] {
        expected[i][i] = 2.;
    }
    success(&result, 12, expected);
    let preview = pure(
        &mut s,
        "preview_bivariate_draft",
        json!({"sample_id":id,"base":opened["base"],"matrix":result["matrix"],"mode":"editing","gate_id":null,"panels":[{"x":0,"y":1}],"max_events":3,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"}}),
    );
    assert_eq!(preview["population_total"], 3);
    for (row, column, value) in [(0, 0, 1.7), (2, 3, -0.21)] {
        let mut matrix = result["matrix"].clone();
        matrix[row][column] = json!(value);
        rejects(
            &mut s,
            "apply_bivariate_draft",
            json!({"sample_id":id,"base":opened["base"],"matrix":matrix}),
        );
    }
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":id,"base":opened["base"],"matrix":result["matrix"]}),
    );
}

#[test]
fn tiny_nonzero_opening_getter_is_exact_and_zero_height_falls_back_to_area() {
    let mut s = setup();
    let tiny = f64::from_bits(0x3c477183392456de);
    assert_ne!(
        (tiny * 100. / 100.).to_bits(),
        tiny.to_bits(),
        "oracle must detect percent roundtrip"
    );
    let mut initial = baseline();
    initial["matrix"] = json!(matrix([tiny, 0.3, 0.4], [0., 0.15, 0.2]));
    call(&mut s, "compensate", initial);
    let id = s.active_id.clone().unwrap();
    let opened = open(&mut s, &id);
    let mut req = request(&opened, "restore_all", "detector", &[0, 1], &[]);
    req["matrix"] = json!(matrix([0.6; 3], [0.5; 3]));
    let result = pure(&mut s, ACTION, req);
    success(&result, 12, matrix([tiny; 3], [0.15; 3]));
    for index in [0, 2, 4] {
        assert_eq!(
            result["matrix"][index][index + 1]
                .as_f64()
                .unwrap()
                .to_bits(),
            tiny.to_bits()
        );
    }
}

#[test]
fn malformed_lists_stale_bases_and_protected_parameters_reject_atomically() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let opened = open(&mut s, &id);
    let valid = request(&opened, "restore_current", "detector", &[0, 1], &[0]);
    for changes in [
        json!({"action":"unknown"}),
        json!({"scope":"unknown"}),
        json!({"displayed_parameters":[0,0]}),
        json!({"selected_parameters":[0,0]}),
        json!({"selected_parameters":[2]}),
        json!({"displayed_parameters":[999]}),
        json!({"base":"stale"}),
        json!({"extra":true}),
        json!({"matrix":[[1.]]}),
    ] {
        let mut req = valid.clone();
        req.as_object_mut()
            .unwrap()
            .extend(changes.as_object().unwrap().clone());
        rejects(&mut s, ACTION, req);
    }
    for field in [
        "scope",
        "action",
        "displayed_parameters",
        "selected_parameters",
    ] {
        let mut req = valid.clone();
        req.as_object_mut().unwrap().remove(field);
        rejects(&mut s, ACTION, req);
    }
    s.samples[0]
        .original
        .unavailable_channels
        .insert(2, "not acquired".into());
    rejects(&mut s, ACTION, valid);
}

#[test]
fn shared_apply_is_one_transaction_and_reopening_uses_new_accepted_restore_baseline() {
    let mut s = setup();
    let authority = s.active_id.clone().unwrap();
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":authority}),
    );
    s.add_dataset(dataset()).unwrap();
    let recipient = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":authority,"target_ids":[recipient],"mode":"link"}),
    );
    let original = raw(&s);
    let bits: Vec<_> = s
        .samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|x| x.to_bits()))
        .collect();
    let opened = open(&mut s, &authority);
    let result = pure(
        &mut s,
        ACTION,
        request(&opened, "clear", "detector", &[0], &[]),
    );
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":authority,"base":opened["base"],"matrix":result["matrix"]}),
    );
    assert_eq!(s.compensation_history.len(), history + 1);
    for id in [&authority, &recipient] {
        check(&s, id, [0.; 3], [0.1, 0.15, 0.2]);
    }
    assert_eq!(
        sample(&s, &recipient).compensation_source_id.as_deref(),
        Some(authority.as_str())
    );
    let after = s.export_project().unwrap();
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), after);
    let mut reopened = Session::default();
    reopened.import_project(&after).unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
    assert_eq!(raw(&reopened), original);
    assert_eq!(
        reopened
            .samples
            .iter()
            .flat_map(|s| s.original.columns.iter().flatten().map(|x| x.to_bits()))
            .collect::<Vec<_>>(),
        bits
    );
    rejects(
        &mut reopened,
        ACTION,
        request(&opened, "restore_all", "detector", &[0], &[]),
    );
    let new_open = open(&mut reopened, &authority);
    let mut req = request(&new_open, "restore_all", "detector", &[0], &[]);
    req["matrix"] = json!(matrix([0.6; 3], [0.1, 0.15, 0.2]));
    let result = pure(&mut reopened, ACTION, req);
    success(&result, 6, matrix([0.; 3], [0.1, 0.15, 0.2]));
}

#[test]
fn spectral_actions_are_parameter_scoped_and_preserve_undisplayed_sources() {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3,4,5],"matrix":matrix([0.1,0.2,0.3],[0.05,0.1,0.15]),"method":"ls","source_channels":NAMES.iter().map(|n|json!({"name":format!("Dye {n}"),"label":n,"range":262144})).collect::<Vec<_>>(),"residual_matrix":matrix([0.2,0.3,0.4],[0.1,0.15,0.2])}),
    );
    let id = s.active_id.clone().unwrap();
    let opened = open(&mut s, &id);
    rejects(
        &mut s,
        ACTION,
        request(&opened, "clear", "detector", &[6, 7], &[]),
    );
    let result = pure(
        &mut s,
        ACTION,
        request(&opened, "clear", "parameter", &[6, 7], &[]),
    );
    success(&result, 4, matrix([0., 0.3, 0.4], [0., 0.15, 0.2]));
    let mut req = request(&opened, "restore_current", "parameter", &[6, 7], &[6]);
    req["matrix"] = result["matrix"].clone();
    let result = pure(&mut s, ACTION, req);
    success(&result, 4, matrix([0.2, 0.3, 0.4], [0.1, 0.15, 0.2]));
}
