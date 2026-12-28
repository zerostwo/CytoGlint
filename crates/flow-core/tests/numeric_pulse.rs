//! Strict numeric cell planning, checked through public commands and independent
//! 2x2 inverses. Planning stays outside accepted science and compensation history.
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
    json!({"sample_id":id,"expected_model":model,"model":model,"source":source,"target":target,"percent":percent})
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
    json!({"sample_id":opened["sample_id"],"base":opened["base"],"matrix":opened["matrix"],"source":source,"target":target,"percent":percent})
}

#[test]
fn main_same_value_confirmation_synchronizes_all_pulses_from_draft_without_accepting_them() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let original = raw(&s);
    let mut req = request(&s, &id, 1, 0, 20.);
    // Existing unaccepted reciprocal edits must survive cell planning.
    req["model"]["matrix"] = json!(matrix([0.2, 0.3, 0.4], [0.11, 0.16, 0.21]));
    let proposed = pure(&mut s, "resolve_matrix_cell", req);
    assert_eq!(
        proposed["matrix"],
        json!(matrix([0.2; 3], [0.11, 0.16, 0.21]))
    );
    let history = s.compensation_history.len();
    call(&mut s, "compensate", proposed);
    check(&s, &id, [0.2; 3], [0.11, 0.16, 0.21]);
    assert_eq!(s.compensation_history.len(), history + 1);
    assert_eq!(raw(&s), original);
}

#[test]
fn reciprocal_numeric_direction_changes_only_receiver_row_and_source_column() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let req = request(&s, &id, 0, 1, 25.);
    let proposed = pure(&mut s, "resolve_matrix_cell", req);
    assert_eq!(
        proposed["matrix"],
        json!(matrix([0.2, 0.3, 0.4], [0.25; 3]))
    );
    call(&mut s, "compensate", proposed);
    check(&s, &id, [0.2, 0.3, 0.4], [0.25; 3]);
}

#[test]
fn missing_draft_domain_and_missing_original_counterparts_are_skipped_without_expansion() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let mut req = request(&s, &id, 1, 0, 25.);
    req["model"] = json!({"channels":[1,0,3],"matrix":[[1.,0.1,0.],[0.2,1.,0.],[0.,0.,1.]],"method":"compensation"});
    let proposed = pure(&mut s, "resolve_matrix_cell", req);
    assert_eq!(proposed["channels"], json!([1, 0, 3]));
    assert_eq!(
        proposed["matrix"],
        json!([[1., 0.1, 0.], [0.25, 1., 0.], [0., 0., 1.]])
    );
    // Unavailable original A channels lie outside this Height-only draft.
    // Numeric planning must neither require nor materialize those counterparts.
    let mut sparse = setup();
    let sparse_id = sparse.active_id.clone().unwrap();
    for index in [2, 3] {
        sparse.samples[0]
            .original
            .unavailable_channels
            .insert(index, "Area unavailable".into());
        sparse.samples[0].original.columns[index].clear();
    }
    let mut req = request(&sparse, &sparse_id, 1, 0, 25.);
    req["model"] = json!({"channels":[1,0],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"});
    let proposed = pure(&mut sparse, "resolve_matrix_cell", req);
    assert_eq!(proposed["channels"], json!([1, 0]));
    assert_eq!(proposed["matrix"], json!([[1., 0.1], [0.25, 1.]]));
    s.samples[0].original.channels[3].name = "Unrelated-A".into();
    let req = request(&s, &id, 1, 0, 25.);
    let proposed = pure(&mut s, "resolve_matrix_cell", req);
    assert_eq!(
        proposed["matrix"],
        json!(matrix([0.25, 0.3, 0.25], [0.1, 0.15, 0.2]))
    );
}

#[test]
fn strict_numeric_bounds_and_singular_selected_or_later_counterpart_never_retry() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    for percent in [-0.1, 800.1] {
        let req = request(&s, &id, 1, 0, percent);
        rejects(&mut s, "resolve_matrix_cell", req);
    }
    for modified in [
        matrix([0.2, 0.3, 0.4], [2., 0.15, 0.2]),
        matrix([0.2, 0.3, 0.4], [0.1, 4., 0.2]),
    ] {
        let percent = if modified[1][0] == 2. { 50. } else { 25. };
        let mut req = request(&s, &id, 1, 0, percent);
        req["model"]["matrix"] = json!(modified);
        rejects(&mut s, "resolve_matrix_cell", req);
    }
    for percent in [0., 800.] {
        let req = request(&s, &id, 1, 0, percent);
        let proposed = pure(&mut s, "resolve_matrix_cell", req);
        assert_eq!(proposed["matrix"][0][1], json!(percent / 100.));
        assert_eq!(proposed["matrix"][2][3], json!(percent / 100.));
    }
}

#[test]
fn expected_model_presence_stage_identity_and_staleness_are_checked_atomically() {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    let id = s.active_id.clone().unwrap();
    let mut req = json!({"sample_id":id,"expected_model":null,"model":baseline(),"source":1,"target":0,"percent":25.});
    let proposed = pure(&mut s, "resolve_matrix_cell", req.clone());
    req.as_object_mut().unwrap().remove("expected_model");
    rejects(&mut s, "resolve_matrix_cell", req);
    call(&mut s, "compensate", proposed);
    let valid = request(&s, &id, 1, 0, 30.);
    for extra in [
        json!({"expected_model":null}),
        json!({"source":0,"target":0}),
        json!({"source":1,"target":2}),
        json!({"source":99}),
        json!({"percent":"25"}),
        json!({"sample_id":"missing"}),
        json!({"interaction":{"previous_percent":25}}),
    ] {
        let mut req = valid.clone();
        req.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        rejects(&mut s, "resolve_matrix_cell", req);
    }
    let mut spectral = valid.clone();
    spectral["model"]["method"] = json!("ls");
    rejects(&mut s, "resolve_matrix_cell", spectral);
    call(
        &mut s,
        "quick_compensate",
        json!({"source":1,"target":0,"percent":26.}),
    );
    rejects(&mut s, "resolve_matrix_cell", valid);
}

#[test]
fn native_parameter_ids_link_only_h_and_a_without_renaming_original_aliases() {
    let mut d = dataset();
    for i in 0..6 {
        let suffix = if i < 2 {
            "-H"
        } else if i < 4 {
            "-A"
        } else {
            ""
        };
        d.channels[i].name = format!("Alias{i}{suffix}");
        d.metadata.insert(format!("$P{}R", i + 1), "262144".into());
        d.metadata
            .insert(format!("#NCP{i}C"), (i % 2 + 1).to_string());
    }
    d.metadata.insert("$CYT".into(), "NovoCyte".into());
    d.metadata
        .insert("#NCFLConfig".into(), "BL1\nFITC\nHA\nBL2\nPE\nHA".into());
    let mut s = Session::default();
    s.add_dataset(d).unwrap();
    call(&mut s, "compensate", baseline());
    let id = s.active_id.clone().unwrap();
    let original = raw(&s);
    let req = request(&s, &id, 1, 0, 25.);
    let proposed = pure(&mut s, "resolve_matrix_cell", req);
    assert_eq!(
        proposed["matrix"],
        json!(matrix([0.25, 0.25, 0.4], [0.1, 0.15, 0.2]))
    );
    call(&mut s, "compensate", proposed);
    assert_eq!(raw(&s), original);
}

#[test]
fn authority_apply_propagates_and_recipient_apply_detaches_in_one_replayable_transaction() {
    let mut s = setup();
    let authority = s.active_id.clone().unwrap();
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":authority}),
    );
    let mut d = dataset();
    d.channels.reverse();
    d.columns.reverse();
    s.add_dataset(d).unwrap();
    let recipient = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":authority,"target_ids":[recipient],"mode":"link"}),
    );
    let original = raw(&s);
    // Addressing an inactive sample must not change active selection while planning.
    let req = request(&s, &authority, 1, 0, 25.);
    let proposed = pure(&mut s, "resolve_matrix_cell", req);
    call(&mut s, "select_sample", json!({"id":authority}));
    call(&mut s, "compensate", proposed);
    for id in [&authority, &recipient] {
        check(&s, id, [0.25; 3], [0.1, 0.15, 0.2]);
    }
    assert_eq!(
        sample(&s, &recipient).compensation_source_id.as_deref(),
        Some(authority.as_str())
    );
    call(&mut s, "select_sample", json!({"id":recipient}));
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    let req = request(&s, &recipient, 4, 5, 26.);
    let proposed = pure(&mut s, "resolve_matrix_cell", req);
    call(&mut s, "compensate", proposed);
    assert_eq!(s.compensation_history.len(), history + 1);
    assert!(sample(&s, &recipient).compensation_source_id.is_none());
    check(&s, &authority, [0.25; 3], [0.1, 0.15, 0.2]);
    check(&s, &recipient, [0.26; 3], [0.1, 0.15, 0.2]);
    let accepted = s.export_project().unwrap();
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), accepted);
    let mut reopened = Session::default();
    reopened.import_project(&accepted).unwrap();
    assert_eq!(reopened.export_project().unwrap(), accepted);
    call(&mut reopened, "select_sample", json!({"id":authority}));
    call(
        &mut reopened,
        "quick_compensate",
        json!({"source":1,"target":0,"percent":27.,"finalize_pulses":true}),
    );
    check(&reopened, &recipient, [0.26; 3], [0.1, 0.15, 0.2]);
    assert_eq!(raw(&reopened), original);
}

#[test]
fn bivariate_same_value_plans_all_families_but_stays_pure_until_existing_apply() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let original = raw(&s);
    let opened = open(&mut s, &id);
    let req = bi_request(&opened, 1, 0, 20.);
    let proposed = pure(&mut s, "resolve_bivariate_matrix_cell", req);
    assert_eq!(proposed["percent"], 20.);
    assert_eq!(
        proposed["matrix"],
        json!(matrix([0.2; 3], [0.1, 0.15, 0.2]))
    );
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":id,"base":opened["base"],"matrix":proposed["matrix"]}),
    );
    check(&s, &id, [0.2; 3], [0.1, 0.15, 0.2]);
    assert_eq!(raw(&s), original);
    rejects(
        &mut s,
        "resolve_bivariate_matrix_cell",
        bi_request(&opened, 1, 0, 25.),
    );
}

#[test]
fn bivariate_protected_invalid_and_singular_draft_cells_reject_without_partial_edits() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let opened = open(&mut s, &id);
    for (source, target, percent) in [
        (0, 0, 25.),
        (1, 2, 25.),
        (6, 0, 25.),
        (1, 0, -0.1),
        (1, 0, 800.1),
    ] {
        rejects(
            &mut s,
            "resolve_bivariate_matrix_cell",
            bi_request(&opened, source, target, percent),
        );
    }
    let mut req = bi_request(&opened, 1, 0, 25.);
    req["matrix"][3][2] = json!(4.);
    rejects(&mut s, "resolve_bivariate_matrix_cell", req);
    let mut req = bi_request(&opened, 1, 0, 50.);
    req["matrix"][1][0] = json!(2.);
    rejects(&mut s, "resolve_bivariate_matrix_cell", req);
}

#[test]
fn spectral_bivariate_numeric_endpoints_affect_only_selected_residual_pair() {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    let reference_upper = [0.1, 0.2, 0.3];
    let reference_lower = [0.05, 0.1, 0.15];
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3,4,5],"matrix":matrix(reference_upper,reference_lower),"method":"ls","source_channels":NAMES.iter().map(|n|json!({"name":format!("Dye {n}"),"label":n,"range":262144})).collect::<Vec<_>>(),"residual_matrix":matrix([0.2,0.3,0.4],[0.1,0.15,0.2])}),
    );
    let id = s.active_id.clone().unwrap();
    let original = raw(&s);
    let before = s.active().unwrap().compensation_state.clone().unwrap();
    let opened = open(&mut s, &id);
    for percent in [-100., 100.] {
        let proposed = pure(
            &mut s,
            "resolve_bivariate_matrix_cell",
            bi_request(&opened, 1, 0, percent),
        );
        assert_eq!(
            proposed["matrix"],
            json!(matrix([percent / 100., 0.3, 0.4], [0.1, 0.15, 0.2]))
        );
    }
    for percent in [-100.1, 100.1] {
        rejects(
            &mut s,
            "resolve_bivariate_matrix_cell",
            bi_request(&opened, 1, 0, percent),
        );
    }
    rejects(
        &mut s,
        "resolve_bivariate_matrix_cell",
        bi_request(&opened, 1, 2, 25.),
    );
    let proposed = pure(
        &mut s,
        "resolve_bivariate_matrix_cell",
        bi_request(&opened, 1, 0, -100.),
    );
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":id,"base":opened["base"],"matrix":proposed["matrix"]}),
    );
    let mut expected_model = before.clone();
    expected_model.residual_matrix = Some(matrix([-1., 0.3, 0.4], [0.1, 0.15, 0.2]));
    assert_eq!(
        s.active().unwrap().compensation_state.as_ref(),
        Some(&expected_model)
    );
    let item = s.active().unwrap();
    for family in 0..3 {
        for e in 0..3 {
            let [x, y] = inverse(
                item.original.columns[2 * family][e] as f64,
                item.original.columns[2 * family + 1][e] as f64,
                reference_upper[family],
                reference_lower[family],
            )
            .map(|x| x as f32 as f64);
            let expected = inverse(x, y, [-1., 0.3, 0.4][family], [0.1, 0.15, 0.2][family]);
            close(item.data().columns[6 + 2 * family][e], expected[0]);
            close(item.data().columns[7 + 2 * family][e], expected[1]);
        }
    }
    assert_eq!(raw(&s), original);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(
        s.active().unwrap().compensation_state.as_ref(),
        Some(&before)
    );
}
