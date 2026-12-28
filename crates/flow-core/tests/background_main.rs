use flow_core::{
    auto_compensation_live::FitStatus,
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};

fn data(kind: usize) -> Dataset {
    let columns = (0..7)
        .map(|d| {
            (0..200)
                .map(|i| {
                    let noise = (i % 4) as f32;
                    match d {
                        0 => {
                            if i < 100 {
                                10. + noise
                            } else {
                                1000. + noise
                            }
                        }
                        1 | 3 => {
                            if kind == 2 {
                                if i < 100 {
                                    10. + noise
                                } else {
                                    30. + noise
                                }
                            } else if i < 100 {
                                10. + noise
                            } else if kind == 0 {
                                1010. + noise
                            } else {
                                110. + noise
                            }
                        }
                        2 | 4 => {
                            if kind == 2 {
                                if i < 100 {
                                    10. + noise
                                } else {
                                    60. + noise
                                }
                            } else if i < 100 {
                                10. + noise
                            } else if kind == 0 {
                                210. + noise
                            } else {
                                1010. + noise
                            }
                        }
                        5 => {
                            if i < 100 {
                                1000. + noise
                            } else {
                                2000. + noise
                            }
                        }
                        _ => 600. + noise,
                    }
                })
                .collect()
        })
        .collect();
    Dataset {
        name: format!("Sample {kind}"),
        columns,
        channels: ["Quality", "D0-A", "D1-A", "D0-H", "D1-H", "FSC-H", "SSC-A"]
            .iter()
            .map(|n| Channel {
                name: (*n).into(),
                label: (*n).into(),
                range: 10000.,
            })
            .collect(),
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn select(s: &mut Session, id: &str) {
    s.dispatch("select_sample", json!({"id":id})).unwrap();
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|s| s.id == id).unwrap()
}
fn rect(high: bool) -> Value {
    let x = if high { 1900. } else { 900. };
    json!({"type":"rectangle","x_min":x,"x_max":x+200.,"y_min":500.,"y_max":700.})
}
fn raw(s: &Session) -> Vec<Vec<Vec<u32>>> {
    s.samples
        .iter()
        .map(|s| {
            s.original
                .columns
                .iter()
                .map(|c| c.iter().map(|v| v.to_bits()).collect())
                .collect()
        })
        .collect()
}
fn setup(paired: bool, automatic: bool) -> (Session, Value, String, String, String) {
    let mut s = Session::default();
    let mut controls = vec![];
    for kind in 0..2 {
        s.add_dataset(data(kind)).unwrap();
        let id = s.active_id.clone().unwrap();
        let plot = s.active().unwrap().active_plot_id.clone().unwrap();
        s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
        let mut gates = vec![];
        for (name, min, max) in [("Negative", 0, 20), ("Positive", 900, 1100)] {
            s.dispatch(
                "add_gate",
                json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
            )
            .unwrap();
            gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
        }
        for basis in if paired { vec!["A", "H"] } else { vec!["A"] } {
            controls.push(json!({"source":{"name":format!("Dye{kind}-{basis}"),"label":format!("Dye{kind}-{basis}"),"range":10000.},"sample_id":id,"positive_gate_id":gates[1],"negative":{"sample_id":id,"gate_id":gates[0]}}));
        }
    }
    s.add_dataset(data(2)).unwrap();
    let owner = s.active_id.clone().unwrap();
    s.dispatch(
        "apply_control_gates",
        json!({"sample_id":owner,"purpose":"spectral_unstained","mode":"area"}),
    )
    .unwrap();
    let group = s.active().unwrap().control_gate_groups[0].clone();
    let main = group.main_gate_id.unwrap();
    let scatter = group.plot_ids[0].clone();
    s.dispatch("set_gate", json!({"id":main,"shape":rect(false)}))
        .unwrap();
    s.add_dataset(data(0)).unwrap();
    let donor = s.active_id.clone().unwrap();
    let detectors = if paired {
        vec!["D0-A", "D1-A", "D0-H", "D1-H"]
    } else {
        vec!["D0-A", "D1-A"]
    };
    let r = json!({"input":{"target_sample_id":donor,"paired":paired,"detectors":detectors,"controls":controls,"background":{"sample_id":owner,"gate_id":null,"mode":"control_main"},"active_unstained_sample_id":owner,"auto_update":automatic,"statistic":"mean"},"unmixing":{"method":"ls"}});
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    (s, r, owner, main, scatter)
}
fn verify(s: &Session, id: &str, background: Option<[f64; 2]>, residual: bool) {
    let sample = sample(s, id);
    let model = sample.compensation_state.as_ref().unwrap();
    match background {
        None => assert!(model.spectral_background.is_none()),
        Some(bg) => assert!(
            model
                .spectral_background
                .as_ref()
                .unwrap()
                .detector_values
                .chunks(2)
                .all(|v| v.iter().zip(bg).all(|(a, b)| (a - b).abs() < 1e-10)),
            "actual {:?}, expected {:?}",
            model.spectral_background.as_ref().unwrap().detector_values,
            bg
        ),
    }
    let names: Vec<_> = model
        .source_channels
        .as_ref()
        .unwrap()
        .iter()
        .map(|c| c.name.as_str())
        .collect();
    let index = |name: &str| {
        sample
            .data()
            .channels
            .iter()
            .position(|c| c.name == name)
            .unwrap()
    };
    let b = background.unwrap_or([0., 0.]);
    for basis in ["A", "H"] {
        if !names.contains(&format!("Dye0-{basis}").as_str()) {
            continue;
        }
        for i in 0..sample.original.events() {
            let x = sample.data().columns[index(&format!("D0-{basis}"))][i] as f64 - b[0];
            let y = sample.data().columns[index(&format!("D1-{basis}"))][i] as f64 - b[1];
            let p = (x - 0.1 * y) / 0.98 + b[0];
            let q = (y - 0.2 * x) / 0.98 + b[1]
                - if residual && basis == "A" {
                    0.15 * p
                } else {
                    0.
                };
            for (name, expected) in [(format!("Dye0-{basis}"), p), (format!("Dye1-{basis}"), q)] {
                assert!(
                    (sample.data().columns[index(&name)][i] as f64 - expected).abs() < 0.0002,
                    "{name} event {i}"
                );
            }
        }
    }
}
#[test]
fn dynamic_main_deletion_history_and_new_identity_recompute_background() {
    for paired in [false, true] {
        let (mut s, r, owner, main, scatter) = setup(paired, true);
        let donor = r["input"]["target_sample_id"].as_str().unwrap();
        let original = raw(&s);
        verify(&s, donor, Some([11.5, 11.5]), false);
        select(&mut s, &owner);
        s.dispatch("delete_gate", json!({"id":main})).unwrap();
        verify(&s, donor, None, false);
        let p = sample(&s, donor).reference_spectra.as_ref().unwrap();
        assert_eq!(p.status, FitStatus::Valid);
        if !paired {
            assert_eq!(p.report["background"]["reason"], "missing_control_main");
        }
        s.dispatch("undo_edit", json!({})).unwrap();
        verify(&s, donor, Some([11.5, 11.5]), false);
        s.dispatch("redo_edit", json!({})).unwrap();
        verify(&s, donor, None, false);
        s.dispatch(
            "add_gate",
            json!({"plot_id":scatter,"name":"Replacement","shape":rect(true)}),
        )
        .unwrap();
        assert_ne!(
            sample(&s, &owner).control_gate_groups[0]
                .main_gate_id
                .as_deref(),
            Some(main.as_str())
        );
        verify(&s, donor, Some([31.5, 61.5]), false);
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        verify(&reopened, donor, Some([31.5, 61.5]), false);
        assert_eq!(raw(&reopened), original);
    }
}
#[test]
fn manual_background_holds_until_refresh_even_after_reopen() {
    let (mut s, r, owner, main, _) = setup(false, false);
    let donor = r["input"]["target_sample_id"].as_str().unwrap();
    select(&mut s, &owner);
    s.dispatch("delete_gate", json!({"id":main})).unwrap();
    verify(&s, donor, Some([11.5, 11.5]), false);
    assert!(
        sample(&s, donor)
            .reference_spectra
            .as_ref()
            .unwrap()
            .needs_update
    );
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    verify(&reopened, donor, Some([11.5, 11.5]), false);
    reopened
        .dispatch(
            "refresh_reference_spectra",
            json!({"target_sample_id":donor}),
        )
        .unwrap();
    verify(&reopened, donor, None, false);
}
#[test]
fn native_background_sharing_preserves_residual_and_manual_authority() {
    for paired in [false, true] {
        let (mut s, r, owner, main, _) = setup(paired, true);
        let donor = r["input"]["target_sample_id"].as_str().unwrap();
        let names: Vec<_> = sample(&s, donor)
            .compensation_state
            .as_ref()
            .unwrap()
            .source_channels
            .as_ref()
            .unwrap()
            .iter()
            .map(|c| c.name.clone())
            .collect();
        let x = sample(&s, donor)
            .data()
            .channels
            .iter()
            .position(|c| c.name == "Dye0-A")
            .unwrap();
        let y = sample(&s, donor)
            .data()
            .channels
            .iter()
            .position(|c| c.name == "Dye1-A")
            .unwrap();
        s.dispatch(
            "quick_compensate",
            json!({"source":x,"target":y,"percent":15}),
        )
        .unwrap();
        let mut receivers = vec![];
        for _ in 0..2 {
            s.add_dataset(data(0)).unwrap();
            receivers.push(s.active_id.clone().unwrap());
        }
        let unstained = json!({"kind":"sample","sample_id":owner});
        let v=s.dispatch("configure_spectral_specimen",json!({"name":"Background panel","paired":paired,"detectors":r["input"]["detectors"],"sources":names.iter().map(|n|json!({"source_name":n,"selection":{"kind":"control","sample_id":donor},"role":"dye"})).collect::<Vec<_>>(),"members":[{"sample_id":donor,"own_sources":names,"active_unstained_owner":unstained,"background_policy":"explicit"},{"sample_id":receivers[0],"active_unstained_owner":unstained,"background_policy":"explicit"},{"sample_id":receivers[1],"auto_update":false,"active_unstained_owner":unstained,"background_policy":"explicit"}],"backgrounds":[r["input"]["background"]],"solver":{"method":"ls"}})).unwrap();
        let gid = v["spectral_specimens"][0]["id"].clone();
        s.dispatch("refresh_spectral_specimen", json!({"id":gid}))
            .unwrap();
        let original = raw(&s);
        let groups = s.spectral_specimens.clone();
        let authority = sample(&s, donor)
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns
            .clone();
        verify(&s, &receivers[0], Some([11.5, 11.5]), true);
        select(&mut s, &owner);
        s.dispatch("delete_gate", json!({"id":main})).unwrap();
        verify(&s, donor, None, true);
        verify(&s, &receivers[0], None, true);
        verify(&s, &receivers[1], Some([11.5, 11.5]), true);
        assert_eq!(s.spectral_specimens, groups);
        assert_eq!(
            sample(&s, donor)
                .spectral_control
                .as_ref()
                .unwrap()
                .residual_columns,
            authority
        );
        assert!(
            sample(&s, &receivers[1])
                .spectral_control
                .as_ref()
                .unwrap()
                .needs_update
        );
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        verify(&reopened, &receivers[1], Some([11.5, 11.5]), true);
        reopened
            .dispatch("refresh_spectral_specimen", json!({"id":gid}))
            .unwrap();
        verify(&reopened, &receivers[1], None, true);
        assert_eq!(raw(&reopened), original);
    }
}
#[test]
fn explicit_missing_and_empty_main_remain_errors_not_optional_background() {
    let (mut s, mut r, owner, main, _) = setup(false, true);
    let donor = r["input"]["target_sample_id"].as_str().unwrap().to_owned();
    let accepted = sample(&s, &donor).compensation_state.clone();
    select(&mut s, &owner);
    s.dispatch("set_gate",json!({"id":main,"shape":{"type":"rectangle","x_min":8000,"x_max":9000,"y_min":8000,"y_max":9000}})).unwrap();
    assert_eq!(
        sample(&s, &donor)
            .reference_spectra
            .as_ref()
            .unwrap()
            .status,
        FitStatus::Invalid
    );
    assert_eq!(sample(&s, &donor).compensation_state, accepted);
    s.dispatch("undo_edit", json!({})).unwrap();
    r["input"]["background"] = json!({"sample_id":owner,"gate_id":main});
    s.dispatch("apply_reference_spectra", r).unwrap();
    select(&mut s, &owner);
    s.dispatch("delete_gate", json!({"id":main})).unwrap();
    assert_eq!(
        sample(&s, &donor)
            .reference_spectra
            .as_ref()
            .unwrap()
            .status,
        FitStatus::Invalid
    );
    assert_eq!(sample(&s, &donor).compensation_state, accepted);
}
#[test]
fn background_mode_schema_and_ambiguous_selections_are_validated() {
    let (mut s, r, owner, _, _) = setup(false, true);
    let saved = s.export_project().unwrap();
    let mut value: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(value["version"], 31);
    value["version"] = json!(30);
    assert!(Session::default()
        .import_project(&value.to_string())
        .unwrap_err()
        .contains("version 31"));
    for selection in [
        json!({"sample_id":owner,"gate_id":"x","mode":"control_main"}),
        json!({"sample_id":owner,"gate_id":null}),
        json!({"sample_id":owner,"mode":"control_main"}),
        json!({"sample_id":owner,"gate_id":null,"mode":"all_events"}),
    ] {
        let mut request = r.clone();
        request["input"]["background"] = selection;
        assert!(s.dispatch("apply_reference_spectra", request).is_err());
        assert_eq!(s.export_project().unwrap(), saved);
    }
}
