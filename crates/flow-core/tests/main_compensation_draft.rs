//! Main-editor previews are isolated full-session applications, checked against
//! independent inverses, full event populations, and normal history replay.
use flow_core::{
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};
use std::collections::BTreeSet;

const PREVIEW: &str = "preview_main_compensation_draft";
const APPLY: &str = "apply_main_compensation_draft";
fn dataset() -> Dataset {
    Dataset {
        name: "main draft".into(),
        channels: ["FL1-H", "FL2-H", "FL1-A", "FL2-A"]
            .iter()
            .map(|n| Channel {
                name: (*n).into(),
                label: (*n).into(),
                range: 262144.,
            })
            .collect(),
        columns: (0..4)
            .map(|c| {
                (0..256)
                    .map(|i| {
                        [
                            14. + (i % 7) as f32,
                            21. + (i % 5) as f32,
                            28. + (i % 7) as f32,
                            42. + (i % 5) as f32,
                        ][c]
                    })
                    .collect()
            })
            .collect(),
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn model(upper: f64, lower: f64) -> Value {
    json!({"channels":[0,1],"matrix":[[1.,upper],[lower,1.]],"method":"compensation"})
}
fn call(s: &mut Session, c: &str, p: Value) -> Value {
    s.dispatch(c, p).unwrap_or_else(|e| panic!("{c}: {e}"))
}
fn pure(s: &mut Session, c: &str, p: Value) -> Value {
    let before = format!("{s:?}");
    let v = call(s, c, p);
    assert_eq!(
        format!("{s:?}"),
        before,
        "{c} mutated accepted state/cache/history"
    );
    v
}
fn rejects(s: &mut Session, c: &str, p: Value) {
    let before = format!("{s:?}");
    assert!(s.dispatch(c, p).is_err(), "{c} accepted invalid request");
    assert_eq!(format!("{s:?}"), before);
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|v| v.id == id).unwrap()
}
fn setup() -> Session {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    call(&mut s, "compensate", model(0.2, 0.1));
    s
}
fn opening(s: &mut Session, id: &str) -> Value {
    pure(s, "open_main_compensation_draft", json!({"sample_id":id}))
}
fn request(o: &Value, change: Value) -> Value {
    json!({"sample_id":o["sample_id"],"base":o["base"],"change":change})
}
fn change(upper: f64, lower: f64) -> Value {
    json!({"kind":"model","model":model(upper,lower)})
}
fn affected(v: &Value, ids: &[&str]) {
    assert_eq!(
        v["affected_sample_ids"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s.as_str().unwrap())
            .collect::<BTreeSet<_>>(),
        ids.iter().copied().collect()
    );
}
fn raw(s: &Session) -> Value {
    json!(s.samples.iter().map(|s| &s.original).collect::<Vec<_>>())
}
fn raw_bits(s: &Session) -> Vec<u32> {
    s.samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
        .collect()
}
fn inverse(x: f64, y: f64, u: f64, l: f64) -> [f64; 2] {
    [(x - u * y) / (1. - u * l), (y - l * x) / (1. - u * l)]
}
fn near(actual: f64, wanted: f64) {
    assert!(
        (actual - wanted).abs() <= 2e-6 * wanted.abs().max(1.),
        "{actual} != {wanted}"
    );
}
fn check(s: &Session, id: &str, u: f64, l: f64) {
    let s = sample(s, id);
    for e in 0..256 {
        let v = inverse(
            s.original.columns[0][e] as f64,
            s.original.columns[1][e] as f64,
            u,
            l,
        );
        for (i, x) in v.iter().enumerate() {
            near(s.data().columns[i][e] as f64, *x);
        }
    }
}
fn shared() -> (Session, String, String) {
    let mut s = setup();
    let a = s.active_id.clone().unwrap();
    call(&mut s, "set_compensation_control", json!({"source_id":a}));
    s.add_dataset(dataset()).unwrap();
    let b = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":a,"target_ids":[b],"mode":"link"}),
    );
    call(&mut s, "select_sample", json!({"id":a}));
    (s, a, b)
}
fn summary<'a>(workspace: &'a Value, id: &str) -> &'a Value {
    workspace["samples"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id)
        .unwrap()
}
fn scientific_workspace(workspace: &Value) -> Value {
    let mut result = workspace.clone();
    for key in ["can_undo_compensation", "can_redo_compensation"] {
        result.as_object_mut().unwrap().remove(key);
        for item in result["samples"].as_array_mut().unwrap() {
            item.as_object_mut().unwrap().remove(key);
        }
    }
    result
}
fn matches_preview(actual: &Value, preview: &Value) {
    assert_eq!(
        scientific_workspace(actual),
        scientific_workspace(&preview["workspace"])
    );
}

#[test]
fn authority_preview_matches_apply_and_full_population_gate_statistics_without_mutation() {
    let (mut s, a, b) = shared();
    let mut settings = json!(s.active().unwrap().settings);
    settings["x_transform"] = json!({"type":"linear"});
    settings["y_transform"] = json!({"type":"linear"});
    settings["max_points"] = json!(100);
    call(&mut s, "plot", settings);
    call(
        &mut s,
        "add_gate",
        json!({"name":"X threshold","parent_id":null,"shape":{"type":"rectangle","x_min":10.123,"x_max":100000.,"y_min":-100000.,"y_max":100000.}}),
    );
    let original = raw(&s);
    let bits = raw_bits(&s);
    let o = opening(&mut s, &a);
    let req = request(&o, change(0.4, 0.1));
    let preview = pure(&mut s, PREVIEW, req.clone());
    affected(&preview, &[&a, &b]);
    let coords: Vec<_> = s.samples[0].original.columns[0]
        .iter()
        .zip(&s.samples[0].original.columns[1])
        .map(|(x, y)| inverse(*x as f64, *y as f64, 0.4, 0.1).map(|v| v as f32))
        .collect();
    let selected: Vec<_> = coords.iter().filter(|v| v[0] >= 10.123).collect();
    assert!(!selected.is_empty() && selected.len() < 256);
    let w = &preview["workspace"];
    assert_eq!(w["gates"][0]["count"], selected.len());
    assert_eq!(w["statistics"][0]["count"], selected.len());
    near(
        w["statistics"][0]["mean"].as_f64().unwrap(),
        selected.iter().map(|v| v[0] as f64).sum::<f64>() / selected.len() as f64,
    );
    assert_eq!(w["plot"]["population_total"], 256);
    assert_eq!(w["plot"]["shown"], 100);
    assert_eq!(summary(w, &b)["compensation_source_id"], a);
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    let actual = call(&mut s, APPLY, req);
    matches_preview(&actual, &preview);
    assert_eq!(s.compensation_history.len(), history + 1);
    for id in [&a, &b] {
        check(&s, id, 0.4, 0.1);
    }
    assert_eq!(raw(&s), original);
    assert_eq!(raw_bits(&s), bits);
    let after = s.export_project().unwrap();
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), after);
    let mut reopened = Session::default();
    reopened.import_project(&after).unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
    // Edit-window history is intentionally session-local, as is compensation history.
    let mut reopened_workspace = scientific_workspace(&reopened.view().unwrap());
    let mut applied_workspace = scientific_workspace(&actual);
    reopened_workspace
        .as_object_mut()
        .unwrap()
        .remove("edit_history");
    applied_workspace
        .as_object_mut()
        .unwrap()
        .remove("edit_history");
    assert_eq!(reopened_workspace, applied_workspace);
}

#[test]
fn recipient_preview_detaches_only_candidate_and_restore_keeps_exact_link_baseline() {
    let (mut s, a, b) = shared();
    call(&mut s, "select_sample", json!({"id":b}));
    let o = opening(&mut s, &b);
    let before = s.export_project().unwrap();
    let req = request(&o, change(0.35, 0.1));
    let preview = pure(&mut s, PREVIEW, req.clone());
    affected(&preview, &[&b]);
    assert!(summary(&preview["workspace"], &b)["compensation_source_id"].is_null());
    assert_eq!(
        sample(&s, &b).compensation_source_id.as_deref(),
        Some(a.as_str())
    );
    let restored = pure(&mut s, PREVIEW, request(&o, json!({"kind":"restore"})));
    assert_eq!(restored["workspace"], s.view().unwrap());
    pure(&mut s, APPLY, request(&o, json!({"kind":"restore"})));
    assert_eq!(s.export_project().unwrap(), before);
    let actual = call(&mut s, APPLY, req);
    matches_preview(&actual, &preview);
    check(&s, &b, 0.35, 0.1);
    check(&s, &a, 0.2, 0.1);
    assert!(sample(&s, &b).compensation_source_id.is_none());
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn raw_none_restore_is_not_an_identity_commit_and_preview_failure_is_atomic() {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    let id = s.active_id.clone().unwrap();
    let o = opening(&mut s, &id);
    let req = request(&o, change(0., 0.));
    let preview = pure(&mut s, PREVIEW, req.clone());
    assert!(s.active().unwrap().compensation_state.is_none());
    assert!(!summary(&preview["workspace"], &id)["compensation_state"].is_null());
    let restored = pure(&mut s, PREVIEW, request(&o, json!({"kind":"restore"})));
    assert!(summary(&restored["workspace"], &id)["compensation_state"].is_null());
    pure(&mut s, APPLY, request(&o, json!({"kind":"restore"})));
    for c in [PREVIEW, APPLY] {
        rejects(&mut s, c, request(&o, change(1., 1.)));
    }
    let history = s.compensation_history.len();
    call(&mut s, APPLY, req);
    assert_eq!(s.compensation_history.len(), history + 1);
    call(&mut s, "undo_compensation", json!({}));
    assert!(s.active().unwrap().compensation_state.is_none());
}

#[test]
fn baseline_invalidates_on_counterpart_metadata_plot_scope_and_inactive_samples() {
    let (s, a, b) = shared();
    for mutation in 0..3 {
        let mut s = s.clone();
        let o = opening(&mut s, &a);
        match mutation {
            0 => {
                s.samples[1].plots[0].visible = false;
            }
            1 => {
                s.samples[1].compensation_group = "different group".into();
            }
            _ => {
                s.samples[0].plots[0].show_outliers = false;
            }
        }
        for c in [PREVIEW, APPLY] {
            rejects(&mut s, c, request(&o, change(0.3, 0.1)));
        }
    }
    let mut s = s;
    let o = opening(&mut s, &a);
    call(&mut s, "select_sample", json!({"id":b}));
    rejects(
        &mut s,
        "open_main_compensation_draft",
        json!({"sample_id":a}),
    );
    for c in [PREVIEW, APPLY] {
        rejects(&mut s, c, request(&o, change(0.3, 0.1)));
    }
}

#[test]
fn request_shape_and_processing_stage_cannot_be_changed_by_main_model() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let o = opening(&mut s, &id);
    let mut spectral = model(0.2, 0.1);
    spectral["method"] = json!("ls");
    for bad in [
        json!({"kind":"model","model":spectral}),
        json!({"kind":"model","model":null}),
        json!({"kind":"unknown"}),
        json!({"kind":"restore","model":model(0.2,0.1)}),
    ] {
        for c in [PREVIEW, APPLY] {
            rejects(&mut s, c, request(&o, bad.clone()));
        }
    }
    let mut bad = request(&o, change(0.3, 0.1));
    bad["extra"] = json!(true);
    rejects(&mut s, PREVIEW, bad);
    let mut bad = request(&o, change(0.3, 0.1));
    bad["base"] = json!("stale");
    rejects(&mut s, APPLY, bad);
}

#[test]
fn direct_spectral_model_changes_only_residuals_and_keeps_reference_solver() {
    let mut s = setup();
    let reference = json!({"channels":[0,1],"matrix":[[1.,0.1],[0.2,1.]],"method":"wls","weights":[2.,3.],"source_channels":[{"name":"A","label":"A","range":262144.},{"name":"B","label":"B","range":262144.}],"residual_matrix":[[1.,0.15],[0.25,1.]]});
    call(&mut s, "compensate", reference);
    let id = s.active_id.clone().unwrap();
    let o = opening(&mut s, &id);
    let mut candidate = json!(s.active().unwrap().compensation_state);
    candidate["residual_matrix"] = json!([[1., -0.3], [0.4, 1.]]);
    for altered in ["matrix", "weights", "source_channels", "method"] {
        let mut invalid = candidate.clone();
        match altered {
            "matrix" => invalid["matrix"][0][1] = json!(0.11),
            "weights" => invalid["weights"] = json!([3., 2.]),
            "source_channels" => invalid["source_channels"][0]["name"] = json!("Other"),
            _ => invalid["method"] = json!("ls"),
        }
        for c in [PREVIEW, APPLY] {
            rejects(
                &mut s,
                c,
                request(&o, json!({"kind":"model","model":invalid})),
            );
        }
    }
    let req = request(&o, json!({"kind":"model","model":candidate}));
    let preview = pure(&mut s, PREVIEW, req.clone());
    affected(&preview, &[&id]);
    let actual = call(&mut s, APPLY, req);
    matches_preview(&actual, &preview);
    let item = s.active().unwrap();
    for e in 0..256 {
        let [x, y] = inverse(
            item.original.columns[0][e] as f64,
            item.original.columns[1][e] as f64,
            0.1,
            0.2,
        )
        .map(|v| v as f32 as f64);
        let expected = inverse(x, y, -0.3, 0.4);
        near(item.data().columns[4][e] as f64, expected[0]);
        near(item.data().columns[5][e] as f64, expected[1]);
    }
}

fn frozen_spectral_fixture() -> (Session, String, String) {
    let mut d = dataset();
    d.channels = d.channels[..4].to_vec();
    d.columns = d.columns[..4].to_vec();
    let detectors: Vec<_> = d.channels.iter().map(|c| c.name.clone()).collect();
    let channel = |name: &str| json!({"name":name,"label":name,"range":262144.});
    let mut s = Session::default();
    s.add_dataset(d.clone()).unwrap();
    let donor = s.active_id.clone().unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3],"matrix":[[1.,0.1],[0.2,1.],[0.,0.],[0.,0.]],"method":"wls","weights":[1.,2.,3.,4.],"source_channels":[channel("A"),channel("B")],"residual_matrix":[[1.,0.11],[0.19,1.]]}),
    );
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Main draft references","detectors":detectors,"sources":[{"source_name":"A","donor_id":donor,"role":"dye"},{"source_name":"B","donor_id":donor,"role":"dye"},{"source_name":"AF-cells","selection":{"kind":"library","setup_id":"cells"},"role":"af","unstained_owner":{"kind":"library","setup_id":"cells"}}],"members":[{"sample_id":donor,"own_sources":["A","B"],"background_policy":"explicit","active_unstained_owner":{"kind":"library","setup_id":"cells"}}],"solver":{"method":"wls","weights":[1.,2.,3.,4.]},"local_library":[{"setup_id":"cells","entry":{"id":"cells","revision":1,"title":"Cells","role":"unstained","material":"cells","detectors":detectors,"spectra":[{"source":channel("AF-cells"),"values":[0.,0.,1.,0.],"normalization":"peak"}],"background":[0.,0.,0.,0.]}}]}),
    );
    d.name = "frozen main draft recipient".into();
    s.add_dataset(d).unwrap();
    let id = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":donor,"target_ids":[id],"mode":"copy","scope":"all"}),
    );
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let target = project["session"]["samples"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|s| s["id"] == id)
        .unwrap();
    let a = target["compensation_palette"]["frozen"]["sources"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|v| v["name"] == "A")
        .unwrap();
    a["options"].as_array_mut().unwrap().push(json!({"id":"clipboard-alt-A","title":"Alternative A","origin":{"kind":"library","setup_id":"clipboard-alternative"},"source":channel("A"),"values":[1.,0.5,0.,0.],"normalization_index":0,"unavailable_reason":null,"provenance":{}}));
    let mut rebuilt = Session::default();
    rebuilt.import_project(&project.to_string()).unwrap();
    (rebuilt, id, donor)
}

#[test]
fn frozen_spectral_operations_preview_changed_references_and_apply_once() {
    let (mut s, id, donor) = frozen_spectral_fixture();
    let before = s.export_project().unwrap();
    let original = raw(&s);
    let bits = raw_bits(&s);
    let donor_before = format!("{:?}", sample(&s, &donor));
    let o = opening(&mut s, &id);
    let item = sample(&s, &id);
    let draft = json!({"sample_id":id,"base":{"model":item.compensation_state,"palette":item.compensation_palette,"acquisition_calibration":item.acquisition_calibration},"operations":[{"kind":"references","active_owner":"Cells","disabled_sources":["AF-cells"],"selections":[{"source_name":"A","option_id":"clipboard-alt-A"}]},{"kind":"residual","source_names":["A","B"],"matrix":[[1.,0.25],[0.15,1.]]}]});
    let req = request(&o, json!({"kind":"spectral","draft":draft}));
    let preview = pure(&mut s, PREVIEW, req.clone());
    affected(&preview, &[&id]);
    let predicted = summary(&preview["workspace"], &id);
    assert_eq!(
        predicted["compensation_state"]["matrix"],
        json!([[1., 0.1], [0.5, 1.], [0., 0.], [0., 0.]])
    );
    assert_eq!(
        predicted["compensation_palette"]["frozen"]["selected"]["A"],
        "clipboard-alt-A"
    );
    assert_eq!(
        predicted["compensation_state"]["source_channels"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let mut wrong_sample = req.clone();
    wrong_sample["change"]["draft"]["sample_id"] = json!(donor);
    rejects(&mut s, PREVIEW, wrong_sample);
    let mut stale = req.clone();
    stale["change"]["draft"]["base"]["model"]["matrix"][0][0] = json!(1.1);
    rejects(&mut s, APPLY, stale);
    let history = s.compensation_history.len();
    let actual = call(&mut s, APPLY, req);
    matches_preview(&actual, &preview);
    assert_eq!(s.compensation_history.len(), history + 1);
    assert_eq!(format!("{:?}", sample(&s, &donor)), donor_before);
    let item = sample(&s, &id);
    for event in 0..256 {
        let [x, y] = inverse(
            item.original.columns[0][event] as f64,
            item.original.columns[1][event] as f64,
            0.1,
            0.5,
        )
        .map(|x| x as f32 as f64);
        let expected = inverse(x, y, 0.25, 0.15);
        near(item.data().columns[4][event] as f64, expected[0]);
        near(item.data().columns[5][event] as f64, expected[1]);
    }
    let after = s.export_project().unwrap();
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), after);
    let mut reopened = Session::default();
    reopened.import_project(&after).unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
    assert_eq!(raw(&reopened), original);
    assert_eq!(raw_bits(&reopened), bits);
}

#[test]
fn residual_preview_clears_owned_hidden_rows_without_changing_reference_selection() {
    let (s, id, _) = frozen_spectral_fixture();
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let item = project["session"]["samples"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|v| v["id"] == id)
        .unwrap();
    let latent = json!([[1., 0.11, 0.03], [0.19, 1., 0.05], [0.07, 0.08, 1.]]);
    item["compensation_palette"]["frozen"]["residual_matrix"] = latent.clone();
    item["compensation_state"]["residual_matrix"] = latent.clone();
    let mut s = Session::default();
    s.import_project(&project.to_string()).unwrap();
    call(
        &mut s,
        "apply_copied_references",
        json!({"sample_id":id,"active_owner":"Cells","disabled_sources":["AF-cells"],"selections":[]}),
    );
    let original = raw(&s);
    let bits = raw_bits(&s);
    let before = s.export_project().unwrap();
    let accepted = json!(sample(&s, &id).compensation_state);
    let o = opening(&mut s, &id);
    let req = request(
        &o,
        json!({"kind":"residual","residual_matrix":[[1.,0.11],[0.,1.]],"clear_sources":["A"]}),
    );
    let preview = pure(&mut s, PREVIEW, req.clone());
    affected(&preview, &[&id]);
    let predicted = summary(&preview["workspace"], &id);
    let expected = json!([[1., 0.11, 0.03], [0., 1., 0.05], [0., 0.08, 1.]]);
    assert_eq!(
        predicted["compensation_palette"]["frozen"]["residual_matrix"],
        expected
    );
    let mut predicted_model = predicted["compensation_state"].clone();
    predicted_model["residual_matrix"] = accepted["residual_matrix"].clone();
    assert_eq!(predicted_model, accepted);
    let actual = call(&mut s, APPLY, req);
    matches_preview(&actual, &preview);
    let item = sample(&s, &id);
    for event in 0..256 {
        let [x, y] = inverse(
            item.original.columns[0][event] as f64,
            item.original.columns[1][event] as f64,
            0.1,
            0.2,
        )
        .map(|x| x as f32 as f64);
        near(item.data().columns[4][event] as f64, x - 0.11 * y);
        near(item.data().columns[5][event] as f64, y);
    }
    assert_eq!(raw(&s), original);
    assert_eq!(raw_bits(&s), bits);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn spectral_specimen_control_preview_propagates_to_members_without_ordinary_links() {
    let mut s = Session::default();
    let channel = |name: &str| json!({"name":name,"label":name,"range":262144.});
    let reference = json!({"channels":[0,1,2,3],"matrix":[[1.,0.1],[0.2,1.],[0.,0.],[0.,0.]],"method":"wls","weights":[1.,2.,3.,4.],"source_channels":[channel("A"),channel("B")],"residual_matrix":[[1.,0.11],[0.19,1.]]});
    let mut ids = Vec::new();
    for name in [
        "Spectral donor",
        "First automatic member",
        "Second automatic member",
    ] {
        let mut data = dataset();
        data.name = name.into();
        s.add_dataset(data).unwrap();
        ids.push(s.active_id.clone().unwrap());
        call(&mut s, "compensate", reference.clone());
    }
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Main preview source graph","detectors":["FL1-H","FL2-H","FL1-A","FL2-A"],"sources":[{"source_name":"A","donor_id":ids[0],"role":"dye"},{"source_name":"B","donor_id":ids[0],"role":"dye"}],"members":[{"sample_id":ids[0],"own_sources":["A","B"],"auto_update":true,"background_policy":"none"},{"sample_id":ids[1],"own_sources":[],"auto_update":true,"background_policy":"none"},{"sample_id":ids[2],"own_sources":[],"auto_update":true,"background_policy":"none"}],"solver":{"method":"wls","weights":[1.,2.,3.,4.]}}),
    );
    call(&mut s, "select_sample", json!({"id":ids[0]}));
    // Spectral specimen membership is the supported propagation mechanism;
    // the separate ordinary compensation link endpoint remains forbidden.
    rejects(
        &mut s,
        "share_compensation",
        json!({"source_id":ids[0],"target_ids":[ids[1]],"mode":"link"}),
    );
    let before = s.export_project().unwrap();
    let original = raw(&s);
    let bits = raw_bits(&s);
    let references: Vec<_> = ids
        .iter()
        .map(|id| json!(sample(&s, id).compensation_state))
        .collect();
    let o = opening(&mut s, &ids[0]);
    let mut model = references[0].clone();
    model["residual_matrix"] = json!([[1., -0.3], [0.4, 1.]]);
    let req = request(&o, json!({"kind":"model","model":model}));
    let preview = pure(&mut s, PREVIEW, req.clone());
    affected(
        &preview,
        &ids.iter().map(String::as_str).collect::<Vec<_>>(),
    );
    for (id, reference) in ids.iter().zip(&references) {
        let predicted = summary(&preview["workspace"], id);
        assert!(predicted["compensation_source_id"].is_null());
        assert_eq!(
            predicted["compensation_state"]["residual_matrix"],
            json!([[1., -0.3], [0.4, 1.]])
        );
        let mut without_residual = predicted["compensation_state"].clone();
        without_residual["residual_matrix"] = reference["residual_matrix"].clone();
        assert_eq!(&without_residual, reference);
    }
    assert_eq!(s.export_project().unwrap(), before);
    let history = s.compensation_history.len();
    let actual = call(&mut s, APPLY, req);
    matches_preview(&actual, &preview);
    assert_eq!(s.compensation_history.len(), history + 1);
    for id in &ids {
        let item = sample(&s, id);
        for event in 0..256 {
            let [x, y] = inverse(
                item.original.columns[0][event] as f64,
                item.original.columns[1][event] as f64,
                0.1,
                0.2,
            )
            .map(|v| v as f32 as f64);
            let expected = inverse(x, y, -0.3, 0.4);
            near(item.data().columns[4][event] as f64, expected[0]);
            near(item.data().columns[5][event] as f64, expected[1]);
        }
    }
    assert_eq!(raw(&s), original);
    assert_eq!(raw_bits(&s), bits);
    let after = s.export_project().unwrap();
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), after);
}
