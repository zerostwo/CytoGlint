//! Analytic two-source oracles exercising real live specimen transactions.
use flow_core::{
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};
fn data(name: &str) -> Dataset {
    Dataset {
        name: name.into(),
        channels: ["D1-H", "D2-H", "D1-A", "D2-A"]
            .map(|n| Channel {
                name: n.into(),
                label: n.into(),
                range: 1000.,
            })
            .to_vec(),
        columns: vec![
            vec![20., -8.],
            vec![10., -4.],
            vec![15., 3.],
            vec![60., 12.],
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn model(full: bool, r: Value) -> Value {
    json!({"channels":[0,1,2,3],"matrix":[[1.,0.],[0.5,0.],[0.,0.25],[0.,1.]],"method":"ls","source_channels":[{"name":"X-H","label":"X-H","range":1000.},{"name":"X-A","label":"X-A","range":1000.}],"spectral_bases":[{"basis":"height","detector_indices":[0,1],"source_indices":[0]},{"basis":"area","detector_indices":[2,3],"source_indices":[1]}],"residual_full_matrix":full,"residual_matrix":r})
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|s| s.id == id).unwrap()
}
fn select(s: &mut Session, id: &str) {
    s.dispatch("select_sample", json!({"id":id})).unwrap();
}
struct Fixture {
    s: Session,
    ids: [String; 4],
    group: String,
}
fn fixture(swap: bool) -> Fixture {
    let mut s = Session::default();
    let mut ids = vec![];
    for i in 0..4 {
        s.add_dataset(data(&format!("member{i}"))).unwrap();
        ids.push(s.active_id.clone().unwrap());
        if i < 2 {
            s.dispatch(
                "compensate",
                if swap {
                    model(true, json!([[0., 1.], [2., 0.]]))
                } else if i == 0 {
                    model(true, json!([[2., 0.4], [0.3, 1.5]]))
                } else {
                    model(false, json!([[1., 0.], [0., 1.]]))
                },
            )
            .unwrap();
        }
    }
    let cfg = json!({"paired":true,"name":"Full residual panel","detectors":["D1-H","D2-H","D1-A","D2-A"],"sources":[{"source_name":"X-H","donor_id":ids[0],"role":"dye"},{"source_name":"X-A","donor_id":ids[1],"role":"dye"}],"members":[{"sample_id":ids[0],"own_sources":["X-H"]},{"sample_id":ids[1],"own_sources":["X-A"]},{"sample_id":ids[2]},{"sample_id":ids[3],"auto_update":false}],"solver":{"method":"ls"}});
    s.dispatch("configure_spectral_specimen", cfg).unwrap();
    let group = s.spectral_specimens[0].id.clone();
    s.dispatch("refresh_spectral_specimen", json!({"id":group}))
        .unwrap();
    Fixture {
        s,
        ids: ids.try_into().unwrap(),
        group,
    }
}
fn check(s: &Session, id: &str, diag: f64, lower: f64) {
    let item = sample(s, id);
    let m = item.compensation_state.as_ref().unwrap();
    assert!(m.residual_full_matrix);
    assert_eq!(
        m.residual_matrix,
        json!([[diag, 0.], [lower, 1.]]).as_array().map(|rows| rows
            .iter()
            .map(|r| r
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_f64().unwrap())
                .collect())
            .collect())
    );
    for e in 0..2 {
        let h = item.original.columns[0][e] as f64;
        let a = item.original.columns[3][e] as f64;
        for (j, want) in [h / diag, a - lower * h / diag].into_iter().enumerate() {
            assert!((item.data().columns[4 + j][e] as f64 - want).abs() < 1e-5);
        }
    }
}
fn raw(s: &Session) -> Value {
    json!(s.samples.iter().map(|s| &s.original).collect::<Vec<_>>())
}
#[test]
fn full_selected_owned_columns_flow_to_auto_and_manual_recipients_and_roundtrip() {
    let Fixture { mut s, ids, group } = fixture(false);
    let original = raw(&s);
    for id in &ids {
        check(&s, id, 2., 0.3);
    }
    select(&mut s, &ids[0]);
    s.dispatch(
        "quick_compensate",
        json!({"source":4,"target":5,"percent":60.}),
    )
    .unwrap();
    for id in &ids[..3] {
        check(&s, id, 2., 0.6);
    }
    check(&s, &ids[3], 2., 0.3);
    let pending = sample(&s, &ids[3]).spectral_control.as_ref().unwrap();
    assert!(pending.needs_update);
    assert!(pending.pending_model.as_ref().unwrap().residual_full_matrix);
    assert_eq!(
        pending
            .pending_model
            .as_ref()
            .unwrap()
            .residual_matrix
            .as_ref()
            .unwrap()[1][0],
        0.6
    );
    let saved = s.export_project().unwrap();
    let project: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(project["version"], 52);
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    let accepted = reopened.export_project().unwrap();
    for version in [50, 51] {
        let mut downgraded = project.clone();
        downgraded["version"] = json!(version);
        assert!(reopened.import_project(&downgraded.to_string()).is_err());
        assert_eq!(reopened.export_project().unwrap(), accepted);
    }
    assert_eq!(raw(&reopened), original);
    check(&reopened, &ids[3], 2., 0.3);
    assert!(
        sample(&reopened, &ids[3])
            .spectral_control
            .as_ref()
            .unwrap()
            .needs_update
    );
    reopened
        .dispatch("refresh_spectral_specimen", json!({"id":group}))
        .unwrap();
    check(&reopened, &ids[3], 2., 0.6);
    assert!(
        !sample(&reopened, &ids[3])
            .spectral_control
            .as_ref()
            .unwrap()
            .needs_update
    );
    assert_eq!(raw(&reopened), original);
    s.dispatch("undo_compensation", json!({})).unwrap();
    for id in &ids {
        check(&s, id, 2., 0.3);
    }
    assert_eq!(raw(&s), original);
}
#[test]
fn full_member_authority_and_invalid_local_edit_are_atomic() {
    let Fixture { mut s, ids, .. } = fixture(false);
    for id in [&ids[0], &ids[1], &ids[2]] {
        select(&mut s, id);
        let before = s.export_project().unwrap();
        assert!(s
            .dispatch(
                "quick_compensate",
                json!({"source":5,"target":4,"percent":25.})
            )
            .is_err());
        assert_eq!(s.export_project().unwrap(), before);
    }
    select(&mut s, &ids[0]);
    let opened = s
        .dispatch("open_main_compensation_draft", json!({"sample_id":ids[0]}))
        .unwrap();
    let before = s.export_project().unwrap();
    assert!(s.dispatch("apply_main_compensation_draft",json!({"sample_id":ids[0],"base":opened["base"],"change":{"kind":"residual","residual_matrix":[[0.,0.],[0.3,1.]]}})).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("apply_main_compensation_draft",json!({"sample_id":ids[0],"base":opened["base"],"change":{"kind":"residual","residual_matrix":[[3.,0.],[0.3,1.]]}})).unwrap();
    check(&s, &ids[2], 3., 0.3);
}
#[test]
fn sparse_transfer_defaults_zero_diagonal_without_rewriting_independent_local_models() {
    let Fixture { mut s, ids, group } = fixture(true);
    let original = raw(&s);
    for id in &ids {
        let item = sample(&s, id);
        let m = item.compensation_state.as_ref().unwrap();
        assert!(m.residual_full_matrix);
        assert_eq!(m.residual_matrix, Some(vec![vec![1., 1.], vec![2., 1.]]));
        for event in 0..2 {
            let h = item.original.columns[0][event];
            let a = item.original.columns[3][event];
            assert_eq!(item.data().columns[4][event], a - h);
            assert_eq!(item.data().columns[5][event], 2. * h - a);
        }
    }
    for id in &ids[..2] {
        let local = sample(&s, id)
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap();
        assert_eq!(
            local.residual_matrix,
            Some(vec![vec![0., 1.], vec![2., 0.]])
        );
    }
    let encoded = s.export_project().unwrap();
    Session::default().import_project(&encoded).unwrap();
    // Membership changes preserve the independent exact saved model while
    // rebuilding the numerically distinct sparse donor transfer.
    let mut cfg = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    cfg["id"] = json!(group);
    s.dispatch("configure_spectral_specimen", cfg).unwrap();
    assert_eq!(raw(&s), original);
}
#[test]
fn aggregate_full_draft_clear_restore_and_singular_rollback() {
    let Fixture { mut s, ids, group } = fixture(false);
    let original = raw(&s);
    let opened = s
        .dispatch("open_specimen_spectral_draft", json!({"id":group}))
        .unwrap();
    assert_eq!(opened["residual_full_matrix"], true);
    assert_eq!(opened["full_residual_sources"], json!(["X-H"]));
    let base = opened["base"].clone();
    let request = json!({"specimen_id":group,"base":base,"operations":[{"kind":"clear","family":"height"},{"kind":"restore","family":"height"}]});
    s.dispatch("apply_specimen_spectral_draft", request)
        .unwrap();
    for id in &ids {
        check(&s, id, 2., 0.3);
    }
    let opened = s
        .dispatch("open_specimen_spectral_draft", json!({"id":group}))
        .unwrap();
    let before = s.export_project().unwrap();
    assert!(s.dispatch("apply_specimen_spectral_draft",json!({"specimen_id":group,"base":opened["base"],"operations":[{"kind":"residual","source_names":["X-H","X-A"],"matrix":[[0.,0.],[0.3,1.]]}]})).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("apply_specimen_spectral_draft",json!({"specimen_id":group,"base":opened["base"],"operations":[{"kind":"clear","family":"height"}]})).unwrap();
    check(&s, &ids[2], 1., 0.);
    assert_eq!(raw(&s), original);
}

#[test]
fn disabling_full_donor_output_drops_only_active_profile_and_reenable_restores_it() {
    let Fixture { mut s, ids, group } = fixture(false);
    let original = raw(&s);
    let mut cfg = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    cfg["id"] = json!(group);
    cfg["members"][2]["disabled_sources"] = json!(["X-H"]);
    s.dispatch("configure_spectral_specimen", cfg.clone())
        .unwrap();
    let accepted = sample(&s, &ids[2]).compensation_state.as_ref().unwrap();
    assert!(!accepted.residual_full_matrix);
    assert_eq!(accepted.source_channels.as_ref().unwrap().len(), 1);
    assert_eq!(accepted.source_channels.as_ref().unwrap()[0].name, "X-A");
    assert_eq!(sample(&s, &ids[2]).data().columns[4], vec![60., 12.]);
    let encoded = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&encoded).unwrap();
    cfg["members"][2]["disabled_sources"] = json!([]);
    reopened
        .dispatch("configure_spectral_specimen", cfg)
        .unwrap();
    check(&reopened, &ids[2], 2., 0.3);
    assert_eq!(raw(&reopened), original);
}

fn single_owner(s: &Session) -> Value {
    let id = s.active_id.as_ref().unwrap();
    json!({"paired":true,"name":"Sparse donor publication","detectors":["D1-H","D2-H","D1-A","D2-A"],"sources":[{"source_name":"X-H","donor_id":id,"role":"dye"},{"source_name":"X-A","donor_id":id,"role":"dye"}],"members":[{"sample_id":id,"own_sources":["X-H","X-A"]}],"solver":{"method":"ls"}})
}

#[test]
fn donor_sparse_cutoff_is_strict_for_both_signs_and_defaults_missing_diagonals() {
    let threshold = 1e-10_f64;
    let above = f64::from_bits(threshold.to_bits() + 1);
    for value in [
        0.,
        threshold / 2.,
        -threshold / 2.,
        threshold,
        -threshold,
        above,
        -above,
    ] {
        for diagonal in [false, true] {
            let mut s = Session::default();
            s.add_dataset(data("threshold donor")).unwrap();
            let mut residual = vec![vec![2., 0.4], vec![0.3, 1.5]];
            if diagonal {
                residual[0][0] = value;
            } else {
                residual[1][0] = value;
            }
            s.dispatch("compensate", model(true, json!(residual)))
                .unwrap();
            let original = raw(&s);
            let cfg = single_owner(&s);
            s.dispatch("configure_spectral_specimen", cfg).unwrap();
            let sample = s.active().unwrap();
            assert_eq!(
                sample
                    .spectral_control
                    .as_ref()
                    .unwrap()
                    .source_model
                    .as_ref()
                    .unwrap()
                    .residual_matrix
                    .as_ref()
                    .unwrap(),
                &residual
            );
            let mut expected = residual.clone();
            if value.abs() <= threshold {
                if diagonal {
                    expected[0][0] = 1.;
                } else {
                    expected[1][0] = 0.;
                }
            }
            let accepted = sample.compensation_state.as_ref().unwrap();
            assert_eq!(accepted.residual_matrix.as_ref().unwrap(), &expected);
            let det = expected[0][0] * expected[1][1] - expected[0][1] * expected[1][0];
            for event in 0..2 {
                let h = sample.original.columns[0][event] as f64;
                let a = sample.original.columns[3][event] as f64;
                let wanted = [
                    (expected[1][1] * h - expected[0][1] * a) / det,
                    (expected[0][0] * a - expected[1][0] * h) / det,
                ];
                for (i, want) in wanted.into_iter().enumerate() {
                    assert!((sample.data().columns[4 + i][event] as f64 - want).abs() < 2e-5);
                }
            }
            assert_eq!(raw(&s), original);
        }
    }
}

#[test]
fn singular_sparse_transfer_rejects_configuration_without_replacing_saved_full_operator() {
    let mut s = Session::default();
    s.add_dataset(data("singular only after transfer")).unwrap();
    s.dispatch("compensate", model(true, json!([[0., 1.], [1., 0.]])))
        .unwrap();
    let before = format!("{s:?}");
    let cfg = single_owner(&s);
    assert!(s.dispatch("configure_spectral_specimen", cfg).is_err());
    assert_eq!(format!("{s:?}"), before);
    assert_eq!(
        s.active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix,
        Some(vec![vec![0., 1.], vec![1., 0.]])
    );
    let Fixture { mut s, group, .. } = fixture(true);
    let opened = s
        .dispatch("open_specimen_spectral_draft", json!({"id":group}))
        .unwrap();
    let before = format!("{s:?}");
    // The requested full matrix is invertible, and both independent donor
    // models are invertible. Only sparse publication makes the aggregate singular.
    assert!(s.dispatch("apply_specimen_spectral_draft", json!({"specimen_id":group,"base":opened["base"],"operations":[{"kind":"residual","source_names":["X-H","X-A"],"matrix":[[0.,1.],[1.,0.]]}]})).is_err());
    assert_eq!(format!("{s:?}"), before);
}
