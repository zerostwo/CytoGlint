use flow_core::{
    model::{Channel, Dataset},
    reference_spectra_session::NegativePopulationMode,
    session::{Sample, Session},
};
use serde_json::{json, Value};

fn dataset(name: &str, stain: bool) -> Dataset {
    let columns = (0..5)
        .map(|d| {
            (0..200)
                .map(|i| {
                    let noise = (i % 4) as f32;
                    match d {
                        0 => {
                            if stain {
                                1000. + noise
                            } else {
                                10. + noise
                            }
                        }
                        1 => {
                            if stain {
                                1010. + noise
                            } else if i < 100 {
                                10. + noise
                            } else {
                                30. + noise
                            }
                        }
                        2 => {
                            if stain {
                                210. + noise
                            } else if i < 100 {
                                10. + noise
                            } else {
                                60. + noise
                            }
                        }
                        3 => {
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
        name: name.into(),
        channels: ["Quality", "D0-A", "D1-A", "FSC-H", "SSC-A"]
            .iter()
            .map(|n| Channel {
                name: (*n).into(),
                label: (*n).into(),
                range: 10000.,
            })
            .collect(),
        columns,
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
fn shape() -> Value {
    json!({"type":"rectangle","x_min":900.,"x_max":1100.,"y_min":500.,"y_max":700.})
}
fn setup(mode: &str, automatic: bool) -> (Session, Value, String, String, String) {
    let mut s = Session::default();
    s.add_dataset(dataset("Stained", true)).unwrap();
    let stained = s.active_id.clone().unwrap();
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":plot,"name":"Positive","shape":{"type":"range","min":900.,"max":1100.}}),
    )
    .unwrap();
    let positive = s.active().unwrap().gates.last().unwrap().id.clone();
    s.add_dataset(dataset("Unstained", false)).unwrap();
    let owner = s.active_id.clone().unwrap();
    s.dispatch("apply_control_gates",json!({"sample_id":owner,"source_parameter":"","purpose":"spectral_unstained","mode":"area","shared_negative":false})).unwrap();
    let group = s.active().unwrap().control_gate_groups[0].clone();
    let main = group.main_gate_id.unwrap();
    let scatter = group.plot_ids[0].clone();
    s.dispatch("set_gate", json!({"id":main,"shape":shape()}))
        .unwrap();
    s.add_dataset(dataset("Reference donor", true)).unwrap();
    let target = s.active_id.clone().unwrap();
    let negative = if mode == "gate" {
        json!({"sample_id":owner,"gate_id":main})
    } else {
        json!({"sample_id":owner,"gate_id":null,"mode":mode})
    };
    let r = json!({"input":{"target_sample_id":target,"detectors":["D0-A","D1-A"],"controls":[{"source":{"name":"Dye-A","label":"Dye-A","range":10000.},"sample_id":stained,"positive_gate_id":positive,"negative":negative}],"active_unstained_sample_id":owner,"statistic":"mean","auto_update":automatic,"background_enabled":false},"unmixing":{"method":"ls"}});
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    (s, r, owner, main, scatter)
}
fn target<'a>(s: &'a Session, r: &Value) -> &'a Sample {
    sample(s, r["input"]["target_sample_id"].as_str().unwrap())
}
fn coefficient(s: &Session, r: &Value, expected: f64, count: usize) {
    let t = target(s, r);
    let plan = t.reference_spectra.as_ref().unwrap();
    assert_eq!(
        plan.report["valid"],
        true,
        "{}",
        plan.error.as_deref().unwrap_or("invalid report")
    );
    assert_eq!(plan.report["controls"][0]["negative_events"], count);
    let actual = t.compensation_state.as_ref().unwrap().matrix[1][0];
    assert!((actual - expected).abs() < 1e-9, "{actual} != {expected}");
    // Independent one-source least squares, on every raw event.
    for i in 0..t.original.events() {
        let x = t.original.columns[1][i] as f64;
        let y = t.original.columns[2][i] as f64;
        let expected = (x + actual * y) / (1. + actual * actual);
        assert!((t.data().columns[5][i] as f64 - expected).abs() < 1e-4);
    }
}
fn negative(s: &Session, r: &Value) -> Value {
    serde_json::to_value(
        &target(s, r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .controls[0]
            .negative,
    )
    .unwrap()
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

#[test]
fn main_deletion_rebinds_refits_shared_samples_and_replays_main_lifecycle() {
    for mode in ["gate", "automatic"] {
        let (mut s, r, owner, main, _) = setup(mode, true);
        let source = r["input"]["target_sample_id"].as_str().unwrap();
        s.add_dataset(dataset("Linked recipient", true)).unwrap();
        let recipient = s.active_id.clone().unwrap();
        s.dispatch("configure_spectral_specimen",json!({"residual_sparse_publication":false,"name":"Negative binding panel","detectors":["D0-A","D1-A"],"sources":[{"source_name":"Dye-A","selection":{"kind":"control","sample_id":source},"role":"dye"}],"members":[{"sample_id":source,"own_sources":["Dye-A"],"auto_update":true},{"sample_id":recipient,"auto_update":true}],"solver":{"method":"ls"}})).unwrap();
        let original = raw(&s);
        coefficient(&s, &r, 0.2, 100);
        select(&mut s, &owner);
        s.dispatch("delete_gate", json!({"id":main})).unwrap();
        assert_eq!(
            negative(&s, &r),
            json!({"sample_id":owner,"gate_id":null,"mode":"all_events"})
        );
        coefficient(&s, &r, 175. / 990., 200);
        assert_eq!(
            sample(&s, &recipient).compensation_state,
            target(&s, &r).compensation_state
        );
        assert_eq!(
            sample(&s, &recipient).data().columns,
            target(&s, &r).data().columns
        );
        let saved = s.export_project().unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&saved).unwrap()["version"],
            30
        );
        let mut reopened = Session::default();
        reopened.import_project(&saved).unwrap();
        coefficient(&reopened, &r, 175. / 990., 200);
        s.dispatch("undo_edit", json!({})).unwrap();
        assert_eq!(negative(&s, &r), json!({"sample_id":owner,"gate_id":main}));
        coefficient(&s, &r, 0.2, 100);
        s.dispatch("redo_edit", json!({})).unwrap();
        coefficient(&s, &r, 175. / 990., 200);
        assert_eq!(raw(&s), original);
    }
}
#[test]
fn manual_mode_changes_assignment_but_holds_applied_results_until_refresh() {
    let (mut s, r, owner, main, _) = setup("gate", false);
    let model = target(&s, &r).compensation_state.clone();
    let columns = target(&s, &r).data().columns.clone();
    select(&mut s, &owner);
    s.dispatch("delete_gate", json!({"id":main})).unwrap();
    assert_eq!(negative(&s, &r)["mode"], "all_events");
    assert!(
        target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .needs_update
    );
    assert_eq!(target(&s, &r).compensation_state, model);
    assert_eq!(target(&s, &r).data().columns, columns);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(target(&reopened, &r).compensation_state, model);
    assert!(
        target(&reopened, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .needs_update
    );
    reopened
        .dispatch(
            "refresh_reference_spectra",
            json!({"target_sample_id":r["input"]["target_sample_id"]}),
        )
        .unwrap();
    coefficient(&reopened, &r, 175. / 990., 200);
}
#[test]
fn custom_negative_survives_main_adoption_and_is_not_reselected_by_undo() {
    let (mut s, mut r, owner, main, scatter) = setup("gate", true);
    select(&mut s, &owner);
    s.dispatch(
        "add_gate",
        json!({"plot_id":scatter,"name":"Custom negative","shape":shape()}),
    )
    .unwrap();
    let custom = s.active().unwrap().gates.last().unwrap().id.clone();
    r["input"]["controls"][0]["negative"]["gate_id"] = json!(custom);
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    select(&mut s, &owner);
    s.dispatch("delete_gate", json!({"id":main})).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":scatter,"name":"New drawing","shape":shape()}),
    )
    .unwrap();
    let new_main = s.active().unwrap().control_gate_groups[0]
        .main_gate_id
        .clone()
        .unwrap();
    assert_eq!(negative(&s, &r)["gate_id"], custom);
    s.dispatch("delete_gate", json!({"id":custom})).unwrap();
    assert_eq!(negative(&s, &r)["gate_id"], new_main);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(negative(&s, &r)["gate_id"], new_main);
    assert!(s.active().unwrap().gates.iter().any(|g| g.id == custom));
    coefficient(&s, &r, 0.2, 100);
}
#[test]
fn all_events_adopts_main_but_automatic_remains_dynamic_and_requires_a_real_main() {
    for mode in ["all_events", "automatic"] {
        let (mut s, mut r, owner, main, scatter) = setup(mode, true);
        select(&mut s, &owner);
        s.dispatch("delete_gate", json!({"id":main})).unwrap();
        // A new automatic request with no Main is not silently converted to All Events.
        let previous = s.export_project().unwrap();
        r["input"]["controls"][0]["negative"] =
            json!({"sample_id":owner,"gate_id":null,"mode":"automatic"});
        assert!(s.dispatch("apply_reference_spectra", r.clone()).is_err());
        assert!(s.export_project().unwrap() == previous);
        s.dispatch(
            "add_gate",
            json!({"plot_id":scatter,"name":"New","shape":shape()}),
        )
        .unwrap();
        let new_main = s.active().unwrap().control_gate_groups[0]
            .main_gate_id
            .clone()
            .unwrap();
        assert_eq!(negative(&s, &r)["gate_id"], new_main);
        coefficient(&s, &r, 0.2, 100);
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        assert_eq!(
            target(&s, &r)
                .reference_spectra
                .as_ref()
                .unwrap()
                .input
                .controls[0]
                .negative
                .mode,
            NegativePopulationMode::Automatic
        );
        s.dispatch("set_gate",json!({"id":new_main,"shape":{"type":"rectangle","x_min":0.,"x_max":3000.,"y_min":0.,"y_max":1000.}})).unwrap();
        coefficient(&s, &r, 175. / 990., 200);
        assert_eq!(negative(&s, &r)["mode"], "automatic");
    }
}
#[test]
fn inactive_owner_is_not_rebound_and_malformed_modes_or_old_envelopes_are_atomic() {
    let (mut s, mut r, owner, main, _) = setup("gate", true);
    let source = r["input"]["target_sample_id"].as_str().unwrap().to_owned();
    for n in [
        json!({"sample_id":owner,"gate_id":null}),
        json!({"sample_id":owner,"mode":"all_events"}),
        json!({"sample_id":owner,"gate_id":main,"mode":"automatic"}),
        json!({"sample_id":owner,"gate_id":null,"mode":"unknown"}),
    ] {
        let mut bad = r.clone();
        bad["input"]["controls"][0]["negative"] = n;
        let before = s.export_project().unwrap();
        assert!(s.dispatch("apply_reference_spectra", bad).is_err());
        assert!(s.export_project().unwrap() == before);
    }
    r["input"]["controls"][0]["negative"] =
        json!({"sample_id":owner,"gate_id":null,"mode":"all_events"});
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    let before = s.export_project().unwrap();
    let mut old: Value = serde_json::from_str(&before).unwrap();
    old["version"] = json!(29);
    assert!(s
        .import_project(&old.to_string())
        .unwrap_err()
        .contains("version 30"));
    assert!(s.export_project().unwrap() == before);
    r["input"]["controls"][0]["negative"] = json!({"sample_id":owner,"gate_id":main});
    r["input"]["active_unstained_sample_id"] = json!(source);
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    select(&mut s, &owner);
    s.dispatch("delete_gate", json!({"id":main})).unwrap();
    assert_eq!(negative(&s, &r)["gate_id"], main);
    assert!(target(&s, &r)
        .reference_spectra
        .as_ref()
        .unwrap()
        .error
        .is_some());
}

#[test]
fn same_sample_automatic_negative_tracks_the_reserved_name_and_rejects_missing_lookup() {
    let mut s = Session::default();
    let mut data = dataset("Same sample negative", true);
    for i in 0..100 {
        for d in 0..3 {
            data.columns[d][i] = 10. + (i % 4) as f32;
        }
    }
    s.add_dataset(data).unwrap();
    let control = s.active_id.clone().unwrap();
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    let mut ids = vec![];
    for (name, min, max) in [("Negative", 0., 20.), ("Positive", 900., 1100.)] {
        s.dispatch(
            "add_gate",
            json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
        )
        .unwrap();
        ids.push(s.active().unwrap().gates.last().unwrap().id.clone());
    }
    s.add_dataset(dataset("Target", true)).unwrap();
    let r = json!({"input":{"target_sample_id":s.active_id,"detectors":["D0-A","D1-A"],"controls":[{"source":{"name":"Dye-A","label":"Dye-A","range":10000.},"sample_id":control,"positive_gate_id":ids[1],"negative":{"sample_id":control,"gate_id":null,"mode":"automatic"}}]},"unmixing":{"method":"ls"}});
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    coefficient(&s, &r, 0.2, 100);
    let old = target(&s, &r).compensation_state.clone();
    select(&mut s, &control);
    s.dispatch("set_gate", json!({"id":ids[0],"name":"User renamed"}))
        .unwrap();
    assert_eq!(
        target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .error
            .as_deref(),
        Some("Automatic reference negative population is unavailable")
    );
    assert_eq!(target(&s, &r).compensation_state, old);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(target(&reopened, &r).compensation_state, old);
    assert_eq!(negative(&reopened, &r)["mode"], "automatic");
    s.dispatch("undo_edit", json!({})).unwrap();
    coefficient(&s, &r, 0.2, 100);
    assert_eq!(negative(&s, &r)["mode"], "automatic");
}

#[test]
fn a_different_native_specimen_does_not_rebind_its_explicit_negative_selection() {
    let (mut s, r, owner, main, _) = setup("gate", true);
    let first = r["input"]["target_sample_id"].as_str().unwrap().to_owned();
    let config = |name: &str, donor: &str, members: Value| json!({"name":name,"detectors":["D0-A","D1-A"],"sources":[{"source_name":"Dye-A","selection":{"kind":"control","sample_id":donor},"role":"dye"}],"members":members,"solver":{"method":"ls"}});
    s.dispatch(
        "configure_spectral_specimen",
        config(
            "Owner specimen",
            &first,
            json!([{"sample_id":first,"own_sources":["Dye-A"]},{"sample_id":owner}]),
        ),
    )
    .unwrap();
    s.add_dataset(dataset("Independent specimen donor", true))
        .unwrap();
    let other = s.active_id.clone().unwrap();
    let mut other_request = r.clone();
    other_request["input"]["target_sample_id"] = json!(other);
    s.dispatch("apply_reference_spectra", other_request.clone())
        .unwrap();
    s.dispatch(
        "configure_spectral_specimen",
        config(
            "Independent specimen",
            &other,
            json!([{"sample_id":other,"own_sources":["Dye-A"]}]),
        ),
    )
    .unwrap();
    select(&mut s, &owner);
    s.dispatch("delete_gate", json!({"id":main})).unwrap();
    assert_eq!(negative(&s, &r)["mode"], "all_events");
    coefficient(&s, &r, 175. / 990., 200);
    assert_eq!(negative(&s, &other_request)["gate_id"], main);
    assert!(target(&s, &other_request)
        .reference_spectra
        .as_ref()
        .unwrap()
        .error
        .is_some());
    assert!(
        (target(&s, &other_request)
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0]
            - 0.2)
            .abs()
            < 1e-10
    );
}
