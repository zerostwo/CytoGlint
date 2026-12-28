//! Sequential cell planning: explicit per-pulse outcomes and independent inverses.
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
fn request(s: &Session, id: &str, source: usize, target: usize, percent: f64) -> Value {
    let model = &sample(s, id).compensation_state;
    json!({"sample_id":id,"expected_model":model,"model":model,"source":source,"target":target,"percent":percent,"scope":"detector"})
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
fn bi_request(opened: &Value, source: usize, target: usize, percent: f64) -> Value {
    json!({"sample_id":opened["sample_id"],"base":opened["base"],"matrix":opened["matrix"],"source":source,"target":target,"percent":percent,"scope":"detector"})
}

const MAIN: &str = "resolve_matrix_cell_sequence";
const BI: &str = "resolve_bivariate_matrix_cell_sequence";
fn outcomes(
    value: &Value,
    attempted: usize,
    applied: usize,
    failed: &[(usize, usize)],
    percent: f64,
) {
    assert_eq!(value["attempted"], attempted);
    assert_eq!(value["applied"], applied);
    let failures = value["failures"].as_array().unwrap();
    assert_eq!(failures.len(), failed.len());
    for (failure, (source, target)) in failures.iter().zip(failed) {
        assert_eq!(failure["source"], *source);
        assert_eq!(failure["target"], *target);
        assert_eq!(failure["percent"], percent);
        assert!(!failure["reason"].as_str().unwrap().is_empty());
    }
}

#[test]
fn individual_singular_candidates_keep_previous_success_and_continue_in_pulse_order() {
    for (lower, upper, failed, applied) in [
        ([0.1, 4., 0.2], [0.25, 0.3, 0.25], vec![(3, 2)], 2),
        ([4., 0.15, 0.2], [0.2, 0.25, 0.25], vec![(1, 0)], 2),
        ([4.; 3], [0.2, 0.3, 0.4], vec![(1, 0), (3, 2), (5, 4)], 0),
    ] {
        let mut s = setup();
        let id = s.active_id.clone().unwrap();
        let mut req = request(&s, &id, 1, 0, 25.);
        req["model"]["matrix"] = json!(matrix([0.2, 0.3, 0.4], lower));
        let proposed = pure(&mut s, MAIN, req.clone());
        outcomes(&proposed, 3, applied, &failed, 25.);
        assert_eq!(proposed["model"]["matrix"], json!(matrix(upper, lower)));
        // Existing all-at-once endpoint remains strict and atomic.
        req.as_object_mut().unwrap().remove("scope");
        rejects(&mut s, "resolve_matrix_cell", req);
    }
}

#[test]
fn same_value_counts_as_applied_and_parameter_scope_never_fans_out() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let req = request(&s, &id, 1, 0, 20.);
    let result = pure(&mut s, MAIN, req.clone());
    outcomes(&result, 3, 3, &[], 20.);
    assert_eq!(
        result["model"]["matrix"],
        json!(matrix([0.2; 3], [0.1, 0.15, 0.2]))
    );
    let mut req = req;
    req["scope"] = json!("parameter");
    let result = pure(&mut s, MAIN, req);
    outcomes(&result, 1, 1, &[], 20.);
    assert_eq!(result["model"], json!(s.samples[0].compensation_state));
    // Ordinary parameter mode addresses a single original name, so it need
    // not invent a shared pulse identity for a cross-family selection.
    let mut cross = request(&s, &id, 1, 2, 10.);
    rejects(&mut s, MAIN, cross.clone());
    cross["scope"] = json!("parameter");
    let result = pure(&mut s, MAIN, cross);
    outcomes(&result, 1, 1, &[], 10.);
    let mut expected = matrix([0.2, 0.3, 0.4], [0.1, 0.15, 0.2]);
    expected[2][1] = 0.1;
    assert_eq!(result["model"]["matrix"], json!(expected));
}

#[test]
fn coupled_intermediate_singularity_differs_from_valid_simultaneous_final_matrix() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let mut coupled = matrix([0.2, 0.3, 0.4], [0.; 3]);
    coupled[1][2] = 2.;
    coupled[3][0] = 20. / 3.;
    // det = 1 - a*b*(40/3). At a=.25,b=.3 it is zero;
    // keeping a=.2 and then setting b=.25 gives det=1/3.
    // Simultaneously setting a=b=.25 gives det=1/6, also valid.
    let mut req = request(&s, &id, 1, 0, 25.);
    req["model"]["matrix"] = json!(coupled);
    let result = pure(&mut s, MAIN, req.clone());
    outcomes(&result, 3, 2, &[(1, 0)], 25.);
    let mut expected = coupled.clone();
    expected[2][3] = 0.25;
    expected[4][5] = 0.25;
    assert_eq!(result["model"]["matrix"], json!(expected));
    req.as_object_mut().unwrap().remove("scope");
    let strict = pure(&mut s, "resolve_matrix_cell", req);
    expected[0][1] = 0.25;
    assert_eq!(strict["matrix"], json!(expected));
}

#[test]
fn missing_domain_counterparts_are_not_attempts_and_native_omits_bare() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let mut req = request(&s, &id, 1, 0, 25.);
    req["model"] = json!({"channels":[1,0,3],"matrix":[[1.,0.1,0.],[0.2,1.,0.],[0.,0.,1.]],"method":"compensation"});
    let result = pure(&mut s, MAIN, req);
    outcomes(&result, 1, 1, &[], 25.);
    assert_eq!(result["model"]["channels"], json!([1, 0, 3]));
    assert_eq!(
        result["model"]["matrix"],
        json!([[1., 0.1, 0.], [0.25, 1., 0.], [0., 0., 1.]])
    );
    for i in 0..6 {
        let suffix = if i < 2 {
            "-H"
        } else if i < 4 {
            "-A"
        } else {
            ""
        };
        s.samples[0].original.channels[i].name = format!("Alias{i}{suffix}");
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
    let req = request(&s, &id, 1, 0, 25.);
    let result = pure(&mut s, MAIN, req);
    outcomes(&result, 2, 2, &[], 25.);
    assert_eq!(
        result["model"]["matrix"],
        json!(matrix([0.25, 0.25, 0.4], [0.1, 0.15, 0.2]))
    );
}

#[test]
fn preflight_errors_remain_hard_atomic_rejections() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let valid = request(&s, &id, 1, 0, 25.);
    for extra in [
        json!({"scope":"unknown"}),
        json!({"scope":null}),
        json!({"expected_model":null}),
        json!({"source":0,"target":0}),
        json!({"source":1,"target":2}),
        json!({"percent":800.1}),
        json!({"percent":-0.1}),
        json!({"sample_id":"missing"}),
        json!({"extra":true}),
    ] {
        let mut req = valid.clone();
        req.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        rejects(&mut s, MAIN, req);
    }
    for missing in ["scope", "expected_model"] {
        let mut req = valid.clone();
        req.as_object_mut().unwrap().remove(missing);
        rejects(&mut s, MAIN, req);
    }
    let mut req = valid.clone();
    req["model"]["matrix"] = json!([[1.]]);
    rejects(&mut s, MAIN, req);
    s.samples[0]
        .original
        .unavailable_channels
        .insert(3, "unavailable".into());
    rejects(&mut s, MAIN, valid);
}

#[test]
fn partial_apply_propagates_then_recipient_detaches_with_one_undo_and_exact_reopen() {
    let mut s = setup();
    let authority = s.active_id.clone().unwrap();
    let mut initial = baseline();
    initial["matrix"] = json!(matrix([0.2, 0.3, 0.4], [0.1, 4., 0.2]));
    call(&mut s, "compensate", initial);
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
    let req = request(&s, &authority, 1, 0, 25.);
    let result = pure(&mut s, MAIN, req);
    outcomes(&result, 3, 2, &[(3, 2)], 25.);
    call(&mut s, "select_sample", json!({"id":authority}));
    call(&mut s, "compensate", result["model"].clone());
    for id in [&authority, &recipient] {
        check(&s, id, [0.25, 0.3, 0.25], [0.1, 4., 0.2]);
    }
    assert_eq!(
        sample(&s, &recipient).compensation_source_id.as_deref(),
        Some(authority.as_str())
    );
    call(&mut s, "select_sample", json!({"id":recipient}));
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    let req = request(&s, &recipient, 1, 0, 26.);
    let result = pure(&mut s, MAIN, req);
    call(&mut s, "compensate", result["model"].clone());
    assert_eq!(s.compensation_history.len(), history + 1);
    assert!(sample(&s, &recipient).compensation_source_id.is_none());
    check(&s, &recipient, [0.26; 3], [0.1, 4., 0.2]);
    check(&s, &authority, [0.25, 0.3, 0.25], [0.1, 4., 0.2]);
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
}

#[test]
fn bivariate_outcomes_use_original_indices_even_for_permuted_matrix_domain() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let mut model = baseline();
    let order = [5, 4, 3, 2, 1, 0];
    let full = matrix([0.2, 0.3, 0.4], [0.1, 4., 0.2]);
    model["channels"] = json!(order);
    model["matrix"] = json!(order
        .iter()
        .map(|r| order.iter().map(|c| full[*r][*c]).collect::<Vec<_>>())
        .collect::<Vec<_>>());
    call(&mut s, "compensate", model);
    let opened = open(&mut s, &id);
    let result = pure(&mut s, BI, bi_request(&opened, 4, 5, 25.));
    outcomes(&result, 3, 2, &[(3, 2)], 25.);
    assert_eq!(result["matrix"][5][4], 0.25);
    assert_eq!(result["matrix"][3][2], 0.3);
    assert_eq!(result["matrix"][1][0], 0.25);
    for (source, target) in [(0, 0), (0, 2), (99, 1)] {
        rejects(&mut s, BI, bi_request(&opened, source, target, 25.));
    }
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":id,"base":opened["base"],"matrix":result["matrix"]}),
    );
    check(&s, &id, [0.25, 0.3, 0.25], [0.1, 4., 0.2]);
    rejects(&mut s, BI, bi_request(&opened, 4, 5, 25.));
}

#[test]
fn spectral_sequence_is_one_residual_attempt_in_either_scope_and_failure_keeps_draft() {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3,4,5],"matrix":matrix([0.1,0.2,0.3],[0.05,0.1,0.15]),"method":"ls","source_channels":NAMES.iter().map(|n|json!({"name":format!("Dye {n}"),"label":n,"range":262144})).collect::<Vec<_>>(),"residual_matrix":matrix([0.2,0.3,0.4],[1.,0.15,0.2])}),
    );
    let id = s.active_id.clone().unwrap();
    let opened = open(&mut s, &id);
    for scope in ["detector", "parameter"] {
        let mut req = bi_request(&opened, 1, 0, 100.);
        req["scope"] = json!(scope);
        let result = pure(&mut s, BI, req.clone());
        // Spectral source indices address the appended source parameters.
        outcomes(&result, 1, 0, &[(7, 6)], 100.);
        assert_eq!(result["matrix"], opened["matrix"]);
        req["percent"] = json!(-100.);
        let result = pure(&mut s, BI, req);
        outcomes(&result, 1, 1, &[], -100.);
        assert_eq!(
            result["matrix"],
            json!(matrix([-1., 0.3, 0.4], [1., 0.15, 0.2]))
        );
    }
    rejects(&mut s, BI, bi_request(&opened, 1, 0, 100.1));
}
