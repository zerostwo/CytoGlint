//! Ordinary links survive edits equivalent as inverse operators, not merely
//! equal spill coefficients. Oracles use explicit asymmetric 2x2 inverses.
use flow_core::{
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};

fn data(name: &str, order: &[usize]) -> Dataset {
    let names = ["FL1-A", "FL2-A", "FL3-A"];
    let columns = [vec![14., 28.], vec![21., 42.], vec![99., 198.]];
    Dataset {
        name: name.into(),
        channels: order
            .iter()
            .map(|i| Channel {
                name: names[*i].into(),
                label: "same label".into(),
                range: 262144.,
            })
            .collect(),
        columns: order.iter().map(|i| columns[*i].clone()).collect(),
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, command: &str, payload: Value) -> Value {
    s.dispatch(command, payload)
        .unwrap_or_else(|e| panic!("{command}: {e}"))
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|x| x.id == id).unwrap()
}
fn select(s: &mut Session, id: &str) {
    call(s, "select_sample", json!({"id":id}));
}
fn matrix(s: &mut Session, id: &str, upper: f64, lower: f64) {
    select(s, id);
    let channels = ["FL1-A", "FL2-A"].map(|name| {
        sample(s, id)
            .original
            .channels
            .iter()
            .position(|c| c.name == name)
            .unwrap()
    });
    call(
        s,
        "compensate",
        json!({"channels":channels,"matrix":[[1.,upper],[lower,1.]],"method":"compensation"}),
    );
}
fn setup(upper: f64, lower: f64) -> (Session, String, String) {
    let mut s = Session::default();
    s.add_dataset(data("authority", &[0, 1])).unwrap();
    let a = s.active_id.clone().unwrap();
    matrix(&mut s, &a, upper, lower);
    call(&mut s, "set_compensation_control", json!({"source_id":a}));
    s.add_dataset(data("permuted recipient", &[1, 2, 0]))
        .unwrap();
    let b = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":a,"target_ids":[b],"mode":"link"}),
    );
    (s, a, b)
}
fn linked(s: &Session, target: &str, authority: Option<&str>) {
    assert_eq!(
        sample(s, target).compensation_source_id.as_deref(),
        authority
    );
}
fn values(s: &Session, id: &str, upper: f64, lower: f64) {
    let output = sample(s, id).data();
    for i in 0..2 {
        let (x, y) = (14. * (i + 1) as f64, 21. * (i + 1) as f64);
        let expected = [
            (x - upper * y) / (1. - upper * lower),
            (y - lower * x) / (1. - upper * lower),
        ];
        for (name, expected) in ["FL1-A", "FL2-A"].into_iter().zip(expected) {
            let channel = output.channels.iter().position(|c| c.name == name).unwrap();
            let actual = output.columns[channel][i] as f64;
            assert!(
                (actual - expected).abs() <= 2e-6 * expected.abs().max(1.),
                "{id}:{name} {actual} != {expected}"
            );
        }
    }
    if let Some(extra) = output.channels.iter().position(|c| c.name == "FL3-A") {
        assert_eq!(output.columns[extra], vec![99., 198.]);
    }
}
fn originals(s: &Session) -> Value {
    json!(s.samples.iter().map(|v| &v.original).collect::<Vec<_>>())
}
fn rejects(s: &mut Session, command: &str, payload: Value) {
    let before = format!("{s:?}");
    assert!(s.dispatch(command, payload).is_err());
    assert_eq!(format!("{s:?}"), before);
}
fn open(s: &mut Session, id: &str) -> Value {
    call(s, "open_bivariate_draft", json!({"sample_id":id}))
}
fn apply(s: &mut Session, opened: &Value, matrix: Value) {
    call(
        s,
        "apply_bivariate_draft",
        json!({"sample_id":opened["sample_id"],"base":opened["base"],"matrix":matrix}),
    );
}

#[test]
fn permuted_identity_extended_model_retains_canonical_authority_and_future_updates() {
    let (mut s, a, b) = setup(0.2, 0.1);
    let raw = originals(&s);
    let canonical = sample(&s, &b).compensation_state.clone();
    let history = s.compensation_history.len();
    // Recipient domain order B, extra, A; authority only names A and B.
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2],"matrix":[[1.,0.,0.1],[0.,1.,0.],[0.2,0.,1.]],"method":"compensation"}),
    );
    linked(&s, &b, Some(&a));
    assert_eq!(sample(&s, &b).compensation_state, canonical);
    assert_eq!(s.compensation_history.len(), history);
    values(&s, &b, 0.2, 0.1);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    linked(&reopened, &b, Some(&a));
    assert_eq!(sample(&reopened, &b).compensation_state, canonical);
    matrix(&mut reopened, &a, 0.3, 0.1);
    values(&reopened, &b, 0.3, 0.1);
    assert_eq!(originals(&reopened), raw);
}

#[test]
fn near_tolerance_edits_canonicalize_while_meaningful_edits_detach_for_both_entry_points() {
    for quick in [false, true] {
        for (delta, retain) in [(1e-12, true), (1e-6, false)] {
            let (mut s, a, b) = setup(0.2, 0.1);
            let canonical = sample(&s, &b).compensation_state.clone();
            if quick {
                call(
                    &mut s,
                    "quick_compensate",
                    json!({"source":0,"target":2,"percent":(0.2+delta)*100.}),
                );
            } else {
                matrix(&mut s, &b, 0.2 + delta, 0.1);
            }
            linked(&s, &b, retain.then_some(a.as_str()));
            if retain {
                assert_eq!(sample(&s, &b).compensation_state, canonical);
            } else {
                assert_ne!(sample(&s, &b).compensation_state, canonical);
            }
            values(&s, &b, if retain { 0.2 } else { 0.2 + delta }, 0.1);
            matrix(&mut s, &a, 0.3, 0.1);
            values(&s, &b, if retain { 0.3 } else { 0.2 + delta }, 0.1);
        }
    }
}

#[test]
fn inverse_operator_amplification_detaches_even_for_sub_tolerance_spill_coefficient_delta() {
    let upper = 1.;
    let lower = 1. - 1e-5;
    let delta = 1e-12;
    let (mut s, a, b) = setup(upper, lower);
    // A 1e-12 spill change is below 1e-10, but the inverse diagonal changes
    // by about .01 on a 100000 operator (relative1e-7), above tolerance.
    let old_inverse = 1. / (1. - upper * lower);
    let new_inverse = 1. / (1. - (upper + delta) * lower);
    assert!((new_inverse - old_inverse).abs() > 1e-10 * new_inverse.abs().max(1.));
    matrix(&mut s, &b, upper + delta, lower);
    linked(&s, &b, None);
    values(&s, &b, upper + delta, lower);
    matrix(&mut s, &a, 0.3, 0.1);
    values(&s, &b, upper + delta, lower);
}

#[test]
fn quick_zero_on_an_extra_parameter_keeps_the_smaller_canonical_model_and_link() {
    let (mut s, a, b) = setup(0.2, 0.1);
    let canonical = sample(&s, &b).compensation_state.clone();
    let before = s.compensation_history.len();
    call(
        &mut s,
        "quick_compensate",
        json!({"source":1,"target":0,"percent":0.}),
    );
    linked(&s, &b, Some(&a));
    assert_eq!(sample(&s, &b).compensation_state, canonical);
    assert_eq!(s.compensation_history.len(), before);
    values(&s, &b, 0.2, 0.1);
}

#[test]
fn bivariate_identity_padding_retains_but_real_edit_detaches_as_one_undoable_transaction() {
    let (mut s, a, b) = setup(0.2, 0.1);
    let canonical = sample(&s, &b).compensation_state.clone();
    let raw = originals(&s);
    let opened = open(&mut s, &b);
    assert_eq!(opened["matrix"].as_array().unwrap().len(), 3);
    let before = s.compensation_history.len();
    apply(&mut s, &opened, opened["matrix"].clone());
    linked(&s, &b, Some(&a));
    assert_eq!(sample(&s, &b).compensation_state, canonical);
    assert_eq!(s.compensation_history.len(), before);
    let axes = opened["axes"].as_array().unwrap();
    let slot = |name: &str| {
        axes.iter().find(|x| x["name"] == name).unwrap()["matrix_index"]
            .as_u64()
            .unwrap() as usize
    };
    let mut tiny = opened["matrix"].clone();
    tiny[slot("FL1-A")][slot("FL2-A")] = json!(0.2 + 1e-12);
    // A truly changed draft reaches commit instead of the unchanged shortcut.
    assert_ne!(tiny, opened["matrix"]);
    apply(&mut s, &opened, tiny);
    linked(&s, &b, Some(&a));
    assert_eq!(sample(&s, &b).compensation_state, canonical);
    assert_eq!(s.compensation_history.len(), before);
    let mut changed = opened["matrix"].clone();
    changed[slot("FL1-A")][slot("FL2-A")] = json!(0.3);
    apply(&mut s, &opened, changed);
    linked(&s, &b, None);
    values(&s, &b, 0.3, 0.1);
    assert_eq!(s.compensation_history.len(), before + 1);
    let detached = sample(&s, &b).compensation_state.clone();
    call(&mut s, "undo_compensation", json!({}));
    linked(&s, &b, Some(&a));
    assert_eq!(sample(&s, &b).compensation_state, canonical);
    values(&s, &b, 0.2, 0.1);
    call(&mut s, "redo_compensation", json!({}));
    linked(&s, &b, None);
    assert_eq!(sample(&s, &b).compensation_state, detached);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    linked(&reopened, &b, None);
    values(&reopened, &b, 0.3, 0.1);
    matrix(&mut reopened, &a, 0.4, 0.1);
    values(&reopened, &b, 0.3, 0.1);
    assert_eq!(originals(&reopened), raw);
}

#[test]
fn direct_edit_detachment_history_restores_link_and_equivalence_never_auto_relinks() {
    let (mut s, a, b) = setup(0.2, 0.1);
    let canonical = sample(&s, &b).compensation_state.clone();
    let history = s.compensation_history.len();
    matrix(&mut s, &b, 0.3, 0.1);
    linked(&s, &b, None);
    assert_eq!(s.compensation_history.len(), history + 1);
    call(&mut s, "undo_compensation", json!({}));
    linked(&s, &b, Some(&a));
    assert_eq!(sample(&s, &b).compensation_state, canonical);
    call(&mut s, "redo_compensation", json!({}));
    linked(&s, &b, None);
    matrix(&mut s, &b, 0.2, 0.1);
    linked(&s, &b, None);
    matrix(&mut s, &a, 0.4, 0.1);
    values(&s, &b, 0.2, 0.1);
}

#[test]
fn explicit_unlink_and_reset_keep_their_detaching_meaning() {
    let (mut s, a, b) = setup(0.2, 0.1);
    call(&mut s, "unlink_compensation", json!({"target_ids":[b]}));
    matrix(&mut s, &b, 0.2, 0.1);
    linked(&s, &b, None);
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":a,"target_ids":[b],"mode":"link"}),
    );
    linked(&s, &b, Some(&a));
    call(&mut s, "reset_compensation", json!({}));
    linked(&s, &b, None);
    assert!(sample(&s, &b).compensation_state.is_none());
    assert_eq!(
        sample(&s, &b).data().columns,
        sample(&s, &b).original.columns
    );
}

#[test]
fn invalid_unavailable_and_stale_drafts_cannot_change_link_model_or_history() {
    let (mut s, a, b) = setup(0.2, 0.1);
    rejects(
        &mut s,
        "compensate",
        json!({"channels":[2,0],"matrix":[[1.,1.],[1.,1.]],"method":"compensation"}),
    );
    let opened = open(&mut s, &b);
    matrix(&mut s, &a, 0.3, 0.1);
    rejects(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":b,"base":opened["base"],"matrix":opened["matrix"]}),
    );
    linked(&s, &b, Some(&a));
    values(&s, &b, 0.3, 0.1);
    select(&mut s, &b);
    let target = s.samples.iter_mut().find(|x| x.id == b).unwrap();
    target
        .original
        .unavailable_channels
        .insert(0, "detector unavailable".into());
    target.original.columns[0].clear();
    rejects(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2],"matrix":[[1.,0.,0.1],[0.,1.,0.],[0.3,0.,1.]],"method":"compensation"}),
    );
}

#[test]
fn equivalent_identity_expansion_and_exact_model_cache_require_available_inputs() {
    for unavailable in [1, 2] {
        let (mut s, authority, recipient) = setup(0.2, 0.1);
        let accepted = json!(sample(&s, &recipient).compensation_state);
        let target = s.samples.iter_mut().find(|x| x.id == recipient).unwrap();
        target
            .original
            .unavailable_channels
            .insert(unavailable, "detector unavailable".into());
        target.original.columns[unavailable].clear();
        // Both datasets remain structurally valid: missing observations are
        // represented explicitly, even when their column is not first.
        target.original.validate().unwrap();
        let proposed = if unavailable == 1 {
            // The extra identity axis would disappear under equivalent-model
            // canonicalization; it must be checked before canonicalization.
            json!({"channels":[0,1,2],"matrix":[[1.,0.,0.1],[0.,1.,0.],[0.2,0.,1.]],"method":"compensation"})
        } else {
            // Identical model bytes must not authorize reusing stale output.
            accepted
        };
        rejects(&mut s, "compensate", proposed);
        if unavailable == 2 {
            rejects(
                &mut s,
                "share_compensation",
                json!({"source_id":authority,"target_ids":[recipient],"mode":"copy","scope":"all"}),
            );
        }
        linked(&s, &recipient, Some(&authority));
    }
}
