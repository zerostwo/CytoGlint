use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

const NAMES: [&str; 6] = ["FL1-H", "FL2-H", "FL1-A", "FL2-A", "FL1", "FL2"];
fn data() -> Dataset {
    Dataset {
        name: "pulse pairs".into(),
        channels: NAMES
            .iter()
            .map(|n| Channel {
                name: (*n).into(),
                label: "same marker".into(),
                range: 262144.,
            })
            .collect(),
        columns: [14., 21., 28., 42., 7., 10.5]
            .iter()
            .map(|v| vec![*v, *v * 2., *v * 3.])
            .collect(),
        unavailable_channels: Default::default(),
        metadata: Default::default(),
    }
}
fn call(s: &mut Session, c: &str, p: Value) -> Value {
    s.dispatch(c, p).unwrap_or_else(|e| panic!("{c}: {e}"))
}
fn matrix() -> Vec<Vec<f64>> {
    let mut m: Vec<Vec<_>> = (0..6)
        .map(|r| (0..6).map(|c| if r == c { 1. } else { 0. }).collect())
        .collect();
    for (i, (u, l)) in [(0.2, 0.1), (0.3, 0.15), (0.4, 0.2)]
        .into_iter()
        .enumerate()
    {
        m[i * 2][i * 2 + 1] = u;
        m[i * 2 + 1][i * 2] = l;
    }
    m
}
fn setup() -> Session {
    let mut s = Session::default();
    s.add_dataset(data()).unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3,4,5],"matrix":matrix(),"method":"compensation"}),
    );
    s
}
fn check(s: &Session, id: &str, upper: [f64; 3], lower: [f64; 3]) {
    let sample = s.samples.iter().find(|s| s.id == id).unwrap();
    for (family, (u, l)) in upper.into_iter().zip(lower).enumerate() {
        let a = sample
            .original
            .channels
            .iter()
            .position(|c| c.name == NAMES[2 * family])
            .unwrap();
        let b = sample
            .original
            .channels
            .iter()
            .position(|c| c.name == NAMES[2 * family + 1])
            .unwrap();
        for event in 0..sample.original.events() {
            let (x, y) = (
                sample.original.columns[a][event] as f64,
                sample.original.columns[b][event] as f64,
            );
            let expected = [(x - u * y) / (1. - u * l), (y - l * x) / (1. - u * l)];
            for (channel, want) in [a, b].into_iter().zip(expected) {
                let actual = sample.data().columns[channel][event] as f64;
                assert!(
                    (actual - want).abs() <= 2e-6 * want.abs().max(1.),
                    "{family}/{event}: {actual} != {want}"
                );
            }
        }
    }
}
fn rejects(s: &mut Session, command: &str, payload: Value) {
    let before = format!("{s:?}");
    assert!(s.dispatch(command, payload).is_err());
    assert_eq!(format!("{s:?}"), before);
}

#[test]
fn main_preview_is_single_pair_and_release_links_all_pulses_as_one_transaction() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let raw = s.active().unwrap().original.clone();
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    let model = s.active().unwrap().compensation_state.clone();
    let request = json!({"source":1,"target":0,"percent":25.,"interaction":{"previous_percent":20.,"expected_model":model}});
    call(&mut s, "preview_compensation", request.clone());
    assert_eq!(s.export_project().unwrap(), before);
    let mut finalize = request;
    finalize["finalize_pulses"] = json!(true);
    call(&mut s, "quick_compensate", finalize);
    check(&s, &id, [0.25; 3], [0.1, 0.15, 0.2]);
    assert_eq!(s.compensation_history.len(), history + 1);
    let accepted = s.export_project().unwrap();
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), accepted);
    let mut reopened = Session::default();
    reopened.import_project(&accepted).unwrap();
    assert_eq!(reopened.export_project().unwrap(), accepted);
    assert_eq!(
        serde_json::to_value(&reopened.active().unwrap().original).unwrap(),
        serde_json::to_value(raw).unwrap()
    );
    check(&reopened, &id, [0.25; 3], [0.1, 0.15, 0.2]);
}

#[test]
fn explicit_single_pair_api_and_numeric_matrix_edits_do_not_implicitly_fan_out() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    call(
        &mut s,
        "quick_compensate",
        json!({"source":1,"target":0,"percent":25.}),
    );
    check(&s, &id, [0.25, 0.3, 0.4], [0.1, 0.15, 0.2]);
    let mut m = matrix();
    m[0][1] = 0.27;
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3,4,5],"matrix":m,"method":"compensation"}),
    );
    check(&s, &id, [0.27, 0.3, 0.4], [0.1, 0.15, 0.2]);
}

#[test]
fn sparse_identity_model_materializes_only_matched_families_and_preserves_reciprocal_terms() {
    let mut s = Session::default();
    s.add_dataset(data()).unwrap();
    let id = s.active_id.clone().unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[1,0],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"}),
    );
    call(
        &mut s,
        "quick_compensate",
        json!({"source":1,"target":0,"percent":25.,"finalize_pulses":true}),
    );
    assert_eq!(
        s.active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .channels,
        vec![1, 0, 3, 2, 5, 4]
    );
    check(&s, &id, [0.25; 3], [0.1, 0., 0.]);
}

#[test]
fn source_finalization_propagates_by_name_and_recipient_finalization_detaches_atomically() {
    let mut s = setup();
    let a = s.active_id.clone().unwrap();
    call(&mut s, "set_compensation_control", json!({"source_id":a}));
    let mut d = data();
    d.channels.reverse();
    d.columns.reverse();
    s.add_dataset(d).unwrap();
    let b = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":a,"target_ids":[b],"mode":"link"}),
    );
    call(&mut s, "select_sample", json!({"id":a}));
    let before = s.export_project().unwrap();
    call(
        &mut s,
        "quick_compensate",
        json!({"source":1,"target":0,"percent":25.,"finalize_pulses":true}),
    );
    check(&s, &a, [0.25; 3], [0.1, 0.15, 0.2]);
    check(&s, &b, [0.25; 3], [0.1, 0.15, 0.2]);
    assert_eq!(
        s.samples
            .iter()
            .find(|x| x.id == b)
            .unwrap()
            .compensation_source_id
            .as_deref(),
        Some(a.as_str())
    );
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
    call(&mut s, "redo_compensation", json!({}));
    call(&mut s, "select_sample", json!({"id":b}));
    call(
        &mut s,
        "quick_compensate",
        json!({"source":4,"target":5,"percent":26.,"finalize_pulses":true}),
    );
    assert!(s.active().unwrap().compensation_source_id.is_none());
    check(&s, &a, [0.25; 3], [0.1, 0.15, 0.2]);
    check(&s, &b, [0.26; 3], [0.1, 0.15, 0.2]);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(
        s.active().unwrap().compensation_source_id.as_deref(),
        Some(a.as_str())
    );
    check(&s, &b, [0.25; 3], [0.1, 0.15, 0.2]);
}

#[test]
fn counterpart_singular_failure_and_invalid_identity_reject_entire_finalization() {
    let mut s = setup();
    let mut m = matrix();
    m[3][2] = 4.;
    m[2][3] = 0.2;
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3,4,5],"matrix":m,"method":"compensation"}),
    );
    // H is valid at25%; A would have det=1-0.25*4=0. No partial H edit survives.
    rejects(
        &mut s,
        "quick_compensate",
        json!({"source":1,"target":0,"percent":25.,"finalize_pulses":true}),
    );
    rejects(
        &mut s,
        "quick_compensate",
        json!({"source":1,"target":2,"percent":25.,"finalize_pulses":true}),
    );
    rejects(
        &mut s,
        "quick_compensate",
        json!({"source":1,"target":0,"percent":25.,"finalize_pulses":"true"}),
    );
}

#[test]
fn bivariate_release_finalizes_only_draft_and_requires_the_current_actual_coefficient() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let before = s.export_project().unwrap();
    let opened = call(&mut s, "open_bivariate_draft", json!({"sample_id":id}));
    let preview = call(
        &mut s,
        "resolve_bivariate_quick",
        json!({"sample_id":id,"base":opened["base"],"matrix":opened["matrix"],"source":1,"target":0,"percent":25.}),
    );
    assert_eq!(preview["matrix"][0][1], json!(0.25));
    assert_eq!(preview["matrix"][2][3], json!(0.3));
    assert_eq!(s.export_project().unwrap(), before);
    let final_draft = call(
        &mut s,
        "resolve_bivariate_quick",
        json!({"sample_id":id,"base":opened["base"],"matrix":preview["matrix"],"source":1,"target":0,"percent":25.,"finalize_pulses":true,"finalize_only":true}),
    );
    assert_eq!(final_draft["matrix"][2][3], json!(0.25));
    assert_eq!(final_draft["matrix"][4][5], json!(0.25));
    assert_eq!(s.export_project().unwrap(), before);
    rejects(
        &mut s,
        "resolve_bivariate_quick",
        json!({"sample_id":id,"base":opened["base"],"matrix":preview["matrix"],"source":1,"target":0,"percent":26.,"finalize_pulses":true,"finalize_only":true}),
    );
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":id,"base":opened["base"],"matrix":final_draft["matrix"]}),
    );
    check(&s, &id, [0.25; 3], [0.1, 0.15, 0.2]);
}

#[test]
fn bivariate_step_no_change_does_not_fan_out_but_explicit_gesture_return_does() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let opened = call(&mut s, "open_bivariate_draft", json!({"sample_id":id}));
    let nochange = call(
        &mut s,
        "resolve_bivariate_quick",
        json!({"sample_id":id,"base":opened["base"],"matrix":opened["matrix"],"source":1,"target":0,"percent":20.,"finalize_pulses":true}),
    );
    assert_eq!(nochange["matrix"], opened["matrix"]);
    assert_eq!(nochange["operator_changed"], false);
    let tiny = call(
        &mut s,
        "resolve_bivariate_quick",
        json!({"sample_id":id,"base":opened["base"],"matrix":opened["matrix"],"source":1,"target":0,"percent":20.0000000001,"finalize_pulses":true}),
    );
    assert_eq!(tiny["operator_changed"], false);
    assert_eq!(tiny["matrix"], opened["matrix"]);
    assert_eq!(tiny["percent"], 20.);
    assert_eq!(tiny["matrix"][2][3], opened["matrix"][2][3]);
    assert_eq!(tiny["matrix"][4][5], opened["matrix"][4][5]);
    let returned = call(
        &mut s,
        "resolve_bivariate_quick",
        json!({"sample_id":id,"base":opened["base"],"matrix":opened["matrix"],"source":1,"target":0,"percent":20.,"finalize_pulses":true,"finalize_only":true}),
    );
    assert_eq!(returned["matrix"][2][3], json!(0.2));
    assert_eq!(returned["matrix"][4][5], json!(0.2));
}

#[test]
fn bivariate_finalize_only_accepts_successful_retry_boundary_without_second_retry() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let opened = call(&mut s, "open_bivariate_draft", json!({"sample_id":id}));
    for percent in [-0.1, 800.1] {
        let mut m = opened["matrix"].clone();
        m[0][1] = json!(percent / 100.);
        let actual = m[0][1].as_f64().unwrap() * 100.;
        let v = call(
            &mut s,
            "resolve_bivariate_quick",
            json!({"sample_id":id,"base":opened["base"],"matrix":m,"source":1,"target":0,"percent":actual,"finalize_pulses":true,"finalize_only":true}),
        );
        assert_eq!(v["retried"], false);
        assert_eq!(v["percent"], actual);
        assert_eq!(v["matrix"][0][1], m[0][1]);
        assert_eq!(v["matrix"][2][3], json!(percent / 100.));
    }
}

#[test]
fn main_finalization_copies_the_actual_retry_coefficient_instead_of_the_singular_request() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let mut m = matrix();
    m[0][1] = 0.4999;
    m[1][0] = 2.;
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3,4,5],"matrix":m,"method":"compensation"}),
    );
    let model = s.active().unwrap().compensation_state.clone();
    call(
        &mut s,
        "quick_compensate",
        json!({"source":1,"target":0,"percent":50.,"interaction":{"previous_percent":49.99,"expected_model":model},"finalize_pulses":true}),
    );
    check(&s, &id, [0.501; 3], [2., 0.15, 0.2]);
    let model = s.active().unwrap().compensation_state.as_ref().unwrap();
    assert_eq!(model.matrix[0][1], model.matrix[2][3]);
    assert_eq!(model.matrix[0][1], model.matrix[4][5]);
    assert!((model.matrix[0][1] - 0.501).abs() < 1e-14);
}

#[test]
fn spectral_residual_finalization_keeps_its_output_family_independent() {
    let mut s = Session::default();
    s.add_dataset(data()).unwrap();
    let identity: Vec<Vec<_>> = (0..6)
        .map(|r| (0..6).map(|c| if r == c { 1. } else { 0. }).collect())
        .collect();
    let sources: Vec<_> = NAMES
        .iter()
        .map(|name| json!({"name":format!("Dye {name}"),"label":"same dye","range":262144}))
        .collect();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3,4,5],"matrix":identity,"method":"ls","source_channels":sources,"residual_matrix":matrix()}),
    );
    let before = s.export_project().unwrap();
    call(
        &mut s,
        "quick_compensate",
        json!({"source":7,"target":6,"percent":25.,"finalize_pulses":true}),
    );
    let model = s.active().unwrap().compensation_state.as_ref().unwrap();
    let mut expected = matrix();
    expected[0][1] = 0.25;
    assert_eq!(model.residual_matrix.as_ref().unwrap(), &expected);
    for (family, (u, l)) in [(0.25, 0.1), (0.3, 0.15), (0.4, 0.2)]
        .into_iter()
        .enumerate()
    {
        for event in 0..3 {
            let original = &s.active().unwrap().original;
            let (x, y) = (
                original.columns[2 * family][event] as f64,
                original.columns[2 * family + 1][event] as f64,
            );
            for (offset, want) in [
                (0, (x - u * y) / (1. - u * l)),
                (1, (y - l * x) / (1. - u * l)),
            ] {
                let actual =
                    s.active().unwrap().data().columns[6 + 2 * family + offset][event] as f64;
                assert!((actual - want).abs() <= 2e-6 * want.abs().max(1.));
            }
        }
    }
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
}
