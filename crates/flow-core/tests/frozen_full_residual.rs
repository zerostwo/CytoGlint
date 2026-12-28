//! Session-level checks for full residual operators in independent frozen copies.
use flow_core::{
    compensation::CompensationState,
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};
fn channel(name: &str) -> Channel {
    Channel {
        name: name.into(),
        label: name.into(),
        range: 10000.,
    }
}
fn data(name: &str) -> Dataset {
    Dataset {
        name: name.into(),
        channels: ["D0-H", "D1-H", "D0-A", "D1-A"].map(channel).to_vec(),
        columns: vec![
            vec![100., -0.0],
            vec![50., 0.],
            vec![20., -0.0],
            vec![40., 0.],
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn residual() -> Vec<Vec<f64>> {
    vec![
        vec![1.25, 0., 0.125, 0.],
        vec![0., 1.5, 0., 0.2],
        vec![-0.25, 0., 0.75, 0.],
        vec![0., 0.1, 0., 0.8],
    ]
}
fn model() -> Value {
    json!({"method":"ls","channels":[0,1,2,3],"matrix":[[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]],"source_channels":[channel("A-H"),channel("B-H"),channel("A-A"),channel("B-A")],"spectral_bases":[{"basis":"height","detector_indices":[0,1],"source_indices":[0,1]},{"basis":"area","detector_indices":[2,3],"source_indices":[2,3]}],"residual_matrix":residual(),"residual_full_matrix":true})
}
fn call(s: &mut Session, cmd: &str, p: Value) -> Value {
    s.dispatch(cmd, p).unwrap_or_else(|e| panic!("{cmd}: {e}"))
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|v| v.id == id).unwrap()
}
fn accepted<'a>(s: &'a Session, id: &str) -> &'a CompensationState {
    sample(s, id).compensation_state.as_ref().unwrap()
}
fn palette(s: &Session, id: &str) -> Value {
    serde_json::to_value(sample(s, id)).unwrap()["compensation_palette"].clone()
}
fn bits(s: &Session, id: &str) -> Vec<Vec<u32>> {
    sample(s, id)
        .original
        .columns
        .iter()
        .map(|v| v.iter().map(|v| v.to_bits()).collect())
        .collect()
}
fn reopen(s: &Session) -> Session {
    let mut next = Session::default();
    next.import_project(&s.export_project().unwrap()).unwrap();
    next
}
fn setup() -> (Session, String, String, String) {
    let mut s = Session::default();
    s.add_dataset(data("Saved full profile control")).unwrap();
    let donor = s.active_id.clone().unwrap();
    call(&mut s, "compensate", model());
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Coupled controls","paired":true,"detectors":["D0-H","D1-H","D0-A","D1-A"],"sources":(["A-H","B-H","A-A","B-A"].map(|name|json!({"source_name":name,"donor_id":donor,"role":"dye"}))),"members":[{"sample_id":donor,"own_sources":["A-H","B-H","A-A","B-A"]}],"solver":{"method":"ls"}}),
    );
    let group = s.spectral_specimens[0].id.clone();
    s.add_dataset(data("Independent recipient")).unwrap();
    let target = s.active_id.clone().unwrap();
    (s, donor, group, target)
}
fn copy(s: &mut Session, donor: &str, group: &str, target: &str, kind: &str, scope: &str) {
    if kind == "sample" {
        call(
            s,
            "share_compensation",
            json!({"source_id":donor,"target_ids":[target],"mode":"copy","scope":scope}),
        );
    } else {
        call(
            s,
            "copy_specimen_compensation",
            json!({"source_kind":"spectral_specimen","specimen_id":group,"target_ids":[target],"scope":scope}),
        );
    }
}
fn disabled(s: &mut Session, id: &str, names: &[&str]) {
    call(
        s,
        "apply_copied_references",
        json!({"sample_id":id,"active_owner":null,"disabled_sources":names,"selections":[]}),
    );
}
fn check_numeric(s: &Session, id: &str, r: &[Vec<f64>]) {
    let out = sample(s, id).data();
    for (a, b, x, y) in [(0, 2, 100., 20.), (1, 3, 50., 40.)] {
        let determinant = r[a][a] * r[b][b] - r[a][b] * r[b][a];
        for (name, expected) in [
            (
                if a == 0 { "A-H" } else { "B-H" },
                (r[b][b] * x - r[a][b] * y) / determinant,
            ),
            (
                if a == 0 { "A-A" } else { "B-A" },
                (r[a][a] * y - r[b][a] * x) / determinant,
            ),
        ] {
            let index = out.channels.iter().position(|c| c.name == name).unwrap();
            assert!(
                (out.columns[index][0] as f64 - expected).abs() < 2e-5,
                "{name}: {} != {expected}",
                out.columns[index][0]
            );
        }
    }
}
#[test]
fn full_copy_preserves_exact_operator_hidden_coefficients_and_independent_roundtrip() {
    for kind in ["sample", "specimen"] {
        let (mut s, donor, group, target) = setup();
        let raw = bits(&s, &target);
        copy(&mut s, &donor, &group, &target, kind, "all");
        assert!(accepted(&s, &target).residual_full_matrix);
        assert_eq!(accepted(&s, &target).residual_matrix, Some(residual()));
        assert_eq!(palette(&s, &target)["frozen"]["residual_full_matrix"], true);
        check_numeric(&s, &target, &residual());
        let frozen = palette(&s, &target)["frozen"].clone();
        disabled(&mut s, &target, &["B-H"]);
        assert_eq!(
            accepted(&s, &target)
                .source_channels
                .as_ref()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(palette(&s, &target)["frozen"], frozen);
        call(&mut s, "remove_spectral_specimen", json!({"id":group}));
        call(&mut s, "select_sample", json!({"id":donor}));
        call(&mut s, "reset_compensation", json!({}));
        s = reopen(&s);
        disabled(&mut s, &target, &[]);
        check_numeric(&s, &target, &residual());
        assert_eq!(bits(&s, &target), raw);
        let saved: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
        assert_eq!(saved["version"], 52);
    }
}
#[test]
fn residual_and_reference_copy_obey_scope_with_full_latent_domain() {
    for kind in ["sample", "specimen"] {
        for scope in ["residual", "reference"] {
            let (mut s, donor, group, target) = setup();
            copy(&mut s, &donor, &group, &target, "specimen", "all");
            call(&mut s, "select_sample", json!({"id":target}));
            let mut edited = serde_json::to_value(accepted(&s, &target)).unwrap();
            edited["residual_matrix"][0][2] = json!(0.3);
            call(&mut s, "compensate", edited);
            disabled(&mut s, &target, &["B-H"]);
            let before = palette(&s, &target);
            copy(&mut s, &donor, &group, &target, kind, scope);
            let after = palette(&s, &target);
            assert!(accepted(&s, &target).residual_full_matrix);
            assert_eq!(after["frozen"]["residual_full_matrix"], true);
            let mut expected = residual();
            if scope == "reference" {
                expected[0][2] = 0.3;
            }
            assert_eq!(after["frozen"]["residual_matrix"], json!(expected));
            if scope == "residual" {
                assert_eq!(after["disabled_sources"], before["disabled_sources"]);
                assert_eq!(after["frozen"]["selected"], before["frozen"]["selected"]);
            }
            s = reopen(&s);
            disabled(&mut s, &target, &[]);
            check_numeric(&s, &target, &expected);
        }
    }
}
#[test]
fn copied_full_model_supports_manual_edits_reset_undo_and_rejects_profile_tampering() {
    let (mut s, donor, group, target) = setup();
    copy(&mut s, &donor, &group, &target, "specimen", "all");
    let raw = bits(&s, &target);
    call(&mut s, "select_sample", json!({"id":target}));
    disabled(&mut s, &target, &["B-H"]);
    let before = palette(&s, &target);
    let mut m = serde_json::to_value(accepted(&s, &target)).unwrap();
    m["residual_matrix"][0][1] = json!(0.2);
    call(&mut s, "compensate", m);
    assert_eq!(palette(&s, &target)["frozen"]["residual_matrix"][0][2], 0.2);
    assert_eq!(
        palette(&s, &target)["frozen"]["residual_matrix"][1][3],
        before["frozen"]["residual_matrix"][1][3]
    );
    let edited = palette(&s, &target);
    let baseline = s.export_project().unwrap();
    let request = json!({"sample_id":target,"base":{"model":accepted(&s,&target),"palette":palette(&s,&target),"acquisition_calibration":sample(&s,&target).acquisition_calibration},"operations":[{"kind":"clear","family":"height"},{"kind":"restore","family":"height"}]});
    let preview = call(&mut s, "preview_spectral_draft", request.clone());
    assert_eq!(
        preview["model"],
        serde_json::to_value(accepted(&s, &target)).unwrap()
    );
    assert_eq!(s.export_project().unwrap(), baseline);
    call(&mut s, "apply_spectral_draft", request);
    assert_eq!(palette(&s, &target), edited);
    call(&mut s, "reset_residual", json!({}));
    assert!(accepted(&s, &target).residual_full_matrix);
    let reset = palette(&s, &target);
    for i in 0..4 {
        for j in 0..4 {
            assert_eq!(
                reset["frozen"]["residual_matrix"][i][j],
                json!(if i == j { 1. } else { 0. })
            );
        }
    }
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(palette(&s, &target), edited);
    s = reopen(&s);
    disabled(&mut s, &target, &[]);
    let mut expected = residual();
    expected[0][2] = 0.2;
    check_numeric(&s, &target, &expected);
    assert_eq!(bits(&s, &target), raw);
    let saved = s.export_project().unwrap();
    for defect in ["profile", "paired", "schema"] {
        let mut wire: Value = serde_json::from_str(&saved).unwrap();
        let row = wire["session"]["samples"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|v| v["id"] == target)
            .unwrap();
        if defect == "schema" {
            wire["version"] = json!(51);
        } else {
            row["compensation_palette"]["frozen"][if defect == "profile" {
                "residual_full_matrix"
            } else {
                "paired"
            }] = json!(false);
        }
        let mut reopened = Session::default();
        assert!(
            reopened.import_project(&wire.to_string()).is_err(),
            "{defect}"
        );
    }
}

#[test]
fn actual_changed_panel_paste_filters_cross_family_while_unchanged_latent_projection_preserves_it()
{
    for frozen_target in [false, true] {
        let (mut s, donor, group, source) = setup();
        copy(&mut s, &donor, &group, &source, "specimen", "all");
        s.add_dataset(data("Reordered panel")).unwrap();
        let target = s.active_id.clone().unwrap();
        let order = [2, 3, 0, 1];
        let mut reordered = model();
        reordered["source_channels"] = json!(order.map(|i| model()["source_channels"][i].clone()));
        reordered["matrix"] = json!((0..4)
            .map(|r| order.map(|c| if r == c { 1. } else { 0. }))
            .collect::<Vec<_>>());
        reordered["residual_matrix"] = json!(order.map(|i| order.map(|j| residual()[i][j])));
        reordered["spectral_bases"] = json!([{"basis":"height","detector_indices":[0,1],"source_indices":[2,3]},{"basis":"area","detector_indices":[2,3],"source_indices":[0,1]}]);
        call(&mut s, "compensate", reordered);
        if frozen_target {
            call(
                &mut s,
                "configure_spectral_specimen",
                json!({"name":"Reordered controls","paired":true,"detectors":["D0-H","D1-H","D0-A","D1-A"],"sources":(["A-A","B-A","A-H","B-H"].map(|name|json!({"source_name":name,"donor_id":target,"role":"dye"}))),"members":[{"sample_id":target,"own_sources":["A-A","B-A","A-H","B-H"]}],"solver":{"method":"ls"}}),
            );
            // Freeze the reordered target by copying it onto a new independent sample.
            s.add_dataset(data("Frozen reordered recipient")).unwrap();
            let frozen = s.active_id.clone().unwrap();
            call(
                &mut s,
                "share_compensation",
                json!({"source_id":target,"target_ids":[frozen],"mode":"copy","scope":"all"}),
            );
            call(
                &mut s,
                "share_compensation",
                json!({"source_id":source,"target_ids":[frozen],"mode":"copy","scope":"residual"}),
            );
            let actual = accepted(&s, &frozen).residual_matrix.as_ref().unwrap();
            for (i, row) in actual.iter().enumerate() {
                for (j, value) in row.iter().enumerate() {
                    assert_eq!(
                        *value,
                        if i == j {
                            residual()[order[i]][order[j]]
                        } else {
                            0.
                        }
                    );
                }
            }
        } else {
            call(
                &mut s,
                "share_compensation",
                json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":"residual"}),
            );
            let actual = accepted(&s, &target).residual_matrix.as_ref().unwrap();
            for (i, row) in actual.iter().enumerate() {
                for (j, value) in row.iter().enumerate() {
                    assert_eq!(
                        *value,
                        if i == j {
                            residual()[order[i]][order[j]]
                        } else {
                            0.
                        }
                    );
                }
            }
        }
    }
}

#[test]
fn donor_column_publication_is_sparse_but_complete_saved_matrix_copy_is_exact() {
    let mut s = Session::default();
    s.add_dataset(data("Exact saved tiny coefficients"))
        .unwrap();
    let donor = s.active_id.clone().unwrap();
    let mut exact = residual();
    exact[0][0] = 1e-11;
    exact[0][2] = 1.;
    exact[2][0] = 0.25;
    exact[1][3] = 1e-10;
    exact[3][1] = 1.0001e-10;
    let mut saved = model();
    saved["residual_matrix"] = json!(exact);
    call(&mut s, "compensate", saved);
    s.add_dataset(data("Whole saved matrix copy")).unwrap();
    let target = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":donor,"target_ids":[target],"mode":"copy","scope":"all"}),
    );
    assert_eq!(accepted(&s, &target).residual_matrix, Some(exact.clone()));
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Sparse published columns","paired":true,"detectors":["D0-H","D1-H","D0-A","D1-A"],"sources":(["A-H","B-H","A-A","B-A"].map(|name|json!({"source_name":name,"donor_id":donor,"role":"dye"}))),"members":[{"sample_id":donor,"own_sources":["A-H","B-H","A-A","B-A"]}],"solver":{"method":"ls"}}),
    );
    let group = s.spectral_specimens[0].id.clone();
    assert_eq!(
        sample(&s, &donor)
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap()
            .residual_matrix,
        Some(exact.clone())
    );
    let mut published = exact.clone();
    published[0][0] = 1.;
    published[1][3] = 0.;
    for scope in ["all", "residual"] {
        copy(&mut s, &donor, &group, &target, "specimen", scope);
        assert_eq!(
            accepted(&s, &target).residual_matrix,
            Some(published.clone())
        );
        assert_eq!(
            palette(&s, &target)["frozen"]["residual_matrix"],
            json!(published)
        );
        assert!(accepted(&s, &target).residual_full_matrix);
    }
    disabled(&mut s, &target, &["B-H"]);
    s = reopen(&s);
    disabled(&mut s, &target, &[]);
    assert_eq!(accepted(&s, &target).residual_matrix, Some(published));
    assert_eq!(
        sample(&s, &donor)
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap()
            .residual_matrix,
        Some(exact)
    );
}

#[test]
fn legacy_missing_publication_policy_reopens_exactly_and_capture_preserves_its_small_coefficients()
{
    for sparse in [false, true] {
        let mut s = Session::default();
        s.add_dataset(data("Legacy local spectral control"))
            .unwrap();
        let donor = s.active_id.clone().unwrap();
        let exact = vec![vec![1., 1e-10], vec![1.0001e-10, 1.]];
        call(
            &mut s,
            "compensate",
            json!({"method":"ls","channels":[0,1,2,3],"matrix":[[1.,0.],[0.,1.],[0.,0.],[0.,0.]],"source_channels":[channel("A"),channel("B")],"residual_matrix":exact}),
        );
        call(
            &mut s,
            "configure_spectral_specimen",
            json!({"residual_sparse_publication":sparse,"name":"Publication policy","detectors":["D0-H","D1-H","D0-A","D1-A"],"sources":[{"source_name":"A","donor_id":donor,"role":"dye"},{"source_name":"B","donor_id":donor,"role":"dye"}],"members":[{"sample_id":donor,"own_sources":["A","B"]}],"solver":{"method":"ls"}}),
        );
        let before = s.export_project().unwrap();
        let wire: Value = serde_json::from_str(&before).unwrap();
        if sparse {
            assert_eq!(wire["version"], 52);
        } else {
            assert_eq!(wire["version"], 14);
            assert!(wire["session"]["spectral_specimens"][0]["config"]
                .get("residual_sparse_publication")
                .is_none());
        }
        s = reopen(&s);
        assert_eq!(s.export_project().unwrap(), before);
        let group = s.spectral_specimens[0].id.clone();
        s.add_dataset(data("Legacy/new independent copy")).unwrap();
        let target = s.active_id.clone().unwrap();
        let mut expected = exact;
        if sparse {
            expected[0][1] = 0.;
        }
        for scope in ["all", "residual"] {
            copy(&mut s, &donor, &group, &target, "specimen", scope);
            assert_eq!(
                accepted(&s, &target).residual_matrix,
                Some(expected.clone())
            );
            assert_eq!(
                palette(&s, &target)["frozen"]["residual_matrix"],
                json!(expected)
            );
        }
        s = reopen(&s);
        assert_eq!(accepted(&s, &target).residual_matrix, Some(expected));
    }
}
