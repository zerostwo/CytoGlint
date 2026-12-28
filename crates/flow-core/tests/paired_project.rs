use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

fn fixture() -> Session {
    let mut s = Session::default();
    s.add_dataset(Dataset {
        unavailable_channels: Default::default(),
        name: "Paired persistence".into(),
        channels: ["B1-H", "B2-H", "B1-A", "B2-A"]
            .iter()
            .map(|n| Channel {
                name: (*n).into(),
                label: (*n).into(),
                range: 10000.,
            })
            .collect(),
        columns: vec![
            vec![20., 40.],
            vec![10., 20.],
            vec![30., 50.],
            vec![60., 100.],
        ],
        metadata: Default::default(),
    })
    .unwrap();
    s.dispatch("compensate",json!({"channels":[0,1,2,3],"matrix":[[1.,0.],[0.5,0.],[0.,0.5],[0.,1.]],"method":"ls","source_channels":[{"name":"X-H","label":"X-H","range":10000},{"name":"X-A","label":"X-A","range":10000}],"spectral_bases":[{"basis":"height","detector_indices":[0,1],"source_indices":[0]},{"basis":"area","detector_indices":[2,3],"source_indices":[1]}]})).unwrap();
    s
}

#[test]
fn paired_model_roundtrip_recomputes_untrusted_working_cache() {
    let s = fixture();
    let expected = s.export_events("fcs", false).unwrap();
    let mut p: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(p["version"], 14);
    p["session"]["samples"][0]["working"]["column_bits"][4] =
        json!([999_f32.to_bits(), 999_f32.to_bits()]);
    let mut restored = Session::default();
    restored.import_project(&p.to_string()).unwrap();
    assert_eq!(restored.export_events("fcs", false).unwrap(), expected);
    assert_eq!(
        restored.samples[0].compensation_state,
        s.samples[0].compensation_state
    );
}

#[test]
fn paired_state_cannot_hide_in_old_envelopes_or_history() {
    let s = fixture();
    let baseline: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let model = baseline["session"]["samples"][0]["compensation_state"].clone();
    for version in [1, 6, 9, 10] {
        for location in 0..7 {
            let mut p = baseline.clone();
            p["version"] = json!(version);
            p["session"]["samples"][0]["compensation_state"]["spectral_bases"] = Value::Null;
            match location {
                0 => p["session"]["samples"][0]["compensation_state"] = model.clone(),
                1 => p["session"]["samples"][0]["spectral_control"] = json!({"source_model":model}),
                2 => {
                    p["session"]["samples"][0]["spectral_control"] = json!({"pending_model":model})
                }
                3 => p["session"]["spectral_specimens"] = json!([{"config":{"paired":true}}]),
                4 => {
                    p["session"]["samples"][0]["reference_spectra"] =
                        json!({"input":{"paired":true}})
                }
                5 => p["session"]["compensation_history"] = json!([{"before":[{"model":model}]}]),
                _ => {
                    p["session"]["edit_future"] =
                        json!([{"after":{"reference":{"input":{"paired":true}}}}])
                }
            }
            let mut target = fixture();
            let before = target.export_project().unwrap();
            let error = target.import_project(&p.to_string()).unwrap_err();
            assert!(
                error.contains("project version 11"),
                "version={version} location={location}: {error}"
            );
            assert_eq!(target.export_project().unwrap(), before);
        }
    }
}

#[test]
fn unpaired_schema_ten_with_default_new_fields_still_imports() {
    let mut s = Session::default();
    s.dispatch("demo", json!({"events":200})).unwrap();
    s.dispatch(
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.],[0.,1.]],"method":"ls","spectral_bases":null}),
    )
    .unwrap();
    let mut p: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    p["version"] = json!(10);
    // Default feature state in a historical envelope is semantically legacy.
    p["session"]["compensation_history"] =
        json!([{"before_specimens":[{"config":{"paired":false}}]}]);
    let mut target = Session::default();
    target.import_project(&p.to_string()).unwrap();
    assert_eq!(
        target.export_events("fcs", false).unwrap(),
        s.export_events("fcs", false).unwrap()
    );
}

#[test]
fn paired_choice_similarity_aligns_only_the_selected_measurement_family() {
    let mut s = fixture();
    let before = s.export_project().unwrap();
    let cal = json!({"instrument_type":"test","laser_powers":{"blue":10.},"gain_mode":"linear","gains":{"B1-H":100.,"B2-H":100.,"B1-A":100.,"B2-A":100.}});
    let entry = |id: &str, reversed: bool| json!({"setup_id":id,"catalog_id":null,"catalog_revision":null,"entry":{"id":format!("entry-{id}"),"revision":1,"title":id,"role":"dye","material":"cells","detectors":if reversed {vec!["B2-H","B1-H"]}else{vec!["B1-H","B2-H"]},"spectra":[{"source":{"name":"L-H","label":"L-H","range":10000},"values":if reversed{vec![0.5,1.]}else{vec![1.,0.5]},"normalization":"peak","normalization_detector":"B1-H","emission_detector":null}],"background":null,"calibration":cal,"acquired_at":null,"note":null}});
    let cfg = json!({"paired":true,"name":"choice","detectors":["B1-H","B2-H","B1-A","B2-A"],"sources":[{"source_name":"L-H","selection":{"kind":"library","setup_id":"selected"},"role":"dye"}],"members":[],"local_library":[entry("selected",false),entry("candidate",true)],"target_calibration":cal,"solver":{"method":"ls"}});
    let preview = s.dispatch("preview_specimen_choices", cfg).unwrap();
    assert_eq!(preview["sources"][0]["basis"], "height");
    assert_eq!(preview["sources"][0]["candidates"][0]["score"], Value::Null);
    let score = preview["sources"][0]["candidates"][1]["score"]
        .as_f64()
        .unwrap();
    assert!((score - 1.).abs() < 1e-14);
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn paired_af_suppresses_only_its_family_and_specimen_roundtrips() {
    let mut s = fixture();
    let id = s.active_id.clone().unwrap();
    let owner = json!({"kind":"library","setup_id":"background-A"});
    let cfg = json!({"paired":true,"name":"AF plus area background","detectors":["B1-H","B2-H","B1-A","B2-A"],"sources":[{"source_name":"X-H","selection":{"kind":"control","sample_id":id},"role":"af","unstained_owner":owner},{"source_name":"X-A","selection":{"kind":"control","sample_id":id},"role":"dye"}],"members":[{"sample_id":id,"own_sources":["X-H","X-A"],"active_unstained_owner":owner}],"solver":{"method":"ls"},"local_library":[{"setup_id":"background-A","catalog_id":null,"catalog_revision":null,"entry":{"id":"entry-A","revision":1,"title":"Area background","role":"unstained","material":"cells","detectors":["B1-A","B2-A"],"spectra":[],"background":[2.,6.],"calibration":null,"acquired_at":null,"note":null}}]});
    s.dispatch("configure_spectral_specimen", cfg).unwrap();
    let model = s.samples[0].compensation_state.as_ref().unwrap();
    assert_eq!(
        model.spectral_background.as_ref().unwrap().detector_values,
        vec![0., 0., 2., 6.]
    );
    assert!((s.samples[0].data().columns[4][0] - 20.).abs() < 1e-5);
    assert!((s.samples[0].data().columns[5][0] - 60.4).abs() < 1e-4);
    let mut restored = Session::default();
    restored
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(
        restored.export_events("fcs", false).unwrap(),
        s.export_events("fcs", false).unwrap()
    );
    assert_eq!(restored.spectral_specimens, s.spectral_specimens);
}

fn persistent_paired_reference() -> Session {
    let mut s = Session::default();
    s.add_dataset(Dataset {
        unavailable_channels: Default::default(),
        name: "Paired recipe".into(),
        channels: ["B1-H", "B2-H", "B1-A", "B2-A"]
            .iter()
            .map(|n| Channel {
                name: (*n).into(),
                label: (*n).into(),
                range: 10000.,
            })
            .collect(),
        columns: [100., 50., 40., 200.]
            .iter()
            .map(|signal| {
                (0..8)
                    .map(|i| [9., 10., 11., 12.][i % 4] + if i >= 4 { *signal } else { 0. })
                    .collect()
            })
            .collect(),
        metadata: Default::default(),
    })
    .unwrap();
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    let mut gates = vec![];
    for (name, min, max) in [("negative", 0, 20), ("positive", 100, 120)] {
        s.dispatch(
            "add_gate",
            json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
        )
        .unwrap();
        gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
    }
    let id = s.active_id.clone().unwrap();
    let controls:[Value;2]=["H","A"].map(|family|json!({"source":{"name":format!("X-{family}"),"label":format!("X-{family}"),"range":10000},"sample_id":id,"positive_gate_id":gates[1],"negative":{"sample_id":id,"gate_id":gates[0]}}));
    s.dispatch("apply_reference_spectra",json!({"input":{"paired":true,"target_sample_id":id,"detectors":["B1-H","B2-H","B1-A","B2-A"],"controls":controls,"background":{"sample_id":id,"gate_id":gates[0]}},"unmixing":{"method":"ls"}})).unwrap();
    s
}

#[test]
fn collapsed_generic_basis_cannot_remain_a_valid_paired_reference_recipe() {
    let mut s = persistent_paired_reference();
    let mut collapsed =
        serde_json::to_value(s.active().unwrap().compensation_state.as_ref().unwrap()).unwrap();
    collapsed["spectral_bases"] =
        json!([{"basis":"height","detector_indices":[0,1,2,3],"source_indices":[0,1]}]);
    // Positional grouping remains legal for a standalone generic model.
    let generic: flow_core::compensation::CompensationState =
        serde_json::from_value(collapsed.clone()).unwrap();
    generic.validate(4).unwrap();
    let mut forged: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    forged["session"]["samples"][0]["compensation_state"] = collapsed.clone();
    let mut restored = Session::default();
    restored.import_project(&forged.to_string()).unwrap();
    assert_eq!(
        serde_json::to_value(
            restored
                .active()
                .unwrap()
                .reference_spectra
                .as_ref()
                .unwrap()
        )
        .unwrap()["status"],
        "invalid"
    );
    s.dispatch("compensate", collapsed).unwrap();
    assert_eq!(
        serde_json::to_value(s.active().unwrap().reference_spectra.as_ref().unwrap()).unwrap()
            ["status"],
        "invalid"
    );
}

#[test]
fn manual_solver_changes_refresh_top_and_family_report_metadata_and_addback() {
    let mut s = persistent_paired_reference();
    let matrix = s
        .active()
        .unwrap()
        .reference_spectra
        .as_ref()
        .unwrap()
        .report["matrix"]
        .clone();
    let mut model =
        serde_json::to_value(s.active().unwrap().compensation_state.as_ref().unwrap()).unwrap();
    model["method"] = json!("wls");
    model["weights"] = json!([1., 2., 3., 4.]);
    s.dispatch("compensate", model).unwrap();
    let report = &s
        .active()
        .unwrap()
        .reference_spectra
        .as_ref()
        .unwrap()
        .report;
    assert_eq!(report["model"]["method"], "wls");
    assert_eq!(report["model"]["weights"], json!([1., 2., 3., 4.]));
    assert_eq!(report["matrix"], matrix);
    for (family, weights) in [("height", json!([1., 2.])), ("area", json!([3., 4.]))] {
        let local = &report["basis_reports"]
            .as_array()
            .unwrap()
            .iter()
            .find(|b| b["basis"] == family)
            .unwrap()["report"];
        assert_eq!(local["model"]["method"], "wls");
        assert_eq!(local["model"]["weights"], weights);
        assert_eq!(local["background"]["effective_solver"], "wls");
        assert_eq!(local["background"]["output_addback"], json!([10.5]));
    }
    let mut model =
        serde_json::to_value(s.active().unwrap().compensation_state.as_ref().unwrap()).unwrap();
    model["method"] = json!("wls_event");
    model["weights"] = Value::Null;
    let events: Vec<_> = (1..=4)
        .map(|i| json!({"mfi0":0.,"sd0":i as f64,"cv_limit":0.,"alpha":0.,"beta":0.5}))
        .collect();
    model["event_weight_models"] = json!(events);
    s.dispatch("compensate", model).unwrap();
    let report = &s
        .active()
        .unwrap()
        .reference_spectra
        .as_ref()
        .unwrap()
        .report;
    assert_eq!(report["model"]["method"], "wls_event");
    assert_eq!(report["model"]["weights"], Value::Null);
    assert_eq!(report["model"]["event_weight_models"], json!(events));
    for (family, offset) in [("height", 0), ("area", 2)] {
        let local = &report["basis_reports"]
            .as_array()
            .unwrap()
            .iter()
            .find(|b| b["basis"] == family)
            .unwrap()["report"];
        assert_eq!(local["model"]["method"], "wls_event");
        assert_eq!(local["model"]["weights"], Value::Null);
        assert_eq!(
            local["model"]["event_weight_models"],
            json!(&events[offset..offset + 2])
        );
        assert_eq!(local["background"]["effective_solver"], "wls_event");
        assert_eq!(local["background"]["output_addback"], json!([0.]));
    }
    assert_eq!(report["matrix"], matrix);
}

#[test]
fn paired_local_estimate_indices_and_named_specimen_normalizers_survive_interleaving() {
    let mut s = persistent_paired_reference();
    let id = s.active_id.clone().unwrap();
    let mut input = serde_json::to_value(
        &s.active()
            .unwrap()
            .reference_spectra
            .as_ref()
            .unwrap()
            .input,
    )
    .unwrap();
    input["detectors"] = json!(["B1-A", "B1-H", "B2-A", "B2-H"]);
    input["controls"][0]["normalization"] = json!({"mode":"detector","detector":"B2-H"});
    input["controls"][1]["normalization"] = json!({"mode":"detector","detector":"B1-A"});
    s.dispatch(
        "apply_reference_spectra",
        json!({"input":input,"unmixing":{"method":"ls"}}),
    )
    .unwrap();
    let report = &s
        .active()
        .unwrap()
        .reference_spectra
        .as_ref()
        .unwrap()
        .report;
    for entry in report["controls"].as_array().unwrap() {
        let k = entry["estimate"]["normalize_detector"].as_u64().unwrap() as usize;
        let spectrum = entry["estimate"]["spectrum"].as_array().unwrap();
        assert!(k < spectrum.len());
        assert_eq!(entry["detectors"][k], entry["normalization_detector"]);
        assert!((spectrum[k].as_f64().unwrap() - 1.).abs() < 1e-12);
    }
    assert_eq!(report["controls"][0]["normalization_detector"], "B2-H");
    assert_eq!(report["controls"][0]["estimate"]["normalize_detector"], 1);
    let cfg = json!({"paired":true,"name":"Named normalizers","detectors":["B1-A","B1-H","B2-A","B2-H"],"sources":[{"source_name":"X-H","selection":{"kind":"control","sample_id":id},"role":"dye"},{"source_name":"X-A","selection":{"kind":"control","sample_id":id},"role":"dye"}],"members":[{"sample_id":id,"own_sources":["X-H","X-A"],"active_unstained_owner":{"kind":"library","setup_id":"bg"}}],"solver":{"method":"ls"},"local_library":[{"setup_id":"bg","catalog_id":null,"catalog_revision":null,"entry":{"id":"bg-entry","revision":1,"title":"Different detector backgrounds","role":"unstained","material":"cells","detectors":["B1-H","B2-H","B1-A","B2-A"],"spectra":[],"background":[1.,7.,3.,11.],"calibration":null,"acquired_at":null,"note":null}}]});
    s.dispatch("configure_spectral_specimen", cfg).unwrap();
    let background = serde_json::to_value(
        s.active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background
            .as_ref()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(background["detector_values"], json!([3., 1., 11., 7.]));
    assert_eq!(
        background["addback"]["normalization_indices"],
        json!([3, 0])
    );
    assert!((s.active().unwrap().data().columns[4][0] - 10.6).abs() < 1e-4);
    assert!((s.active().unwrap().data().columns[5][0] - (3. - 4. / 26.)).abs() < 1e-4);
}
