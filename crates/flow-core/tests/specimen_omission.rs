use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

fn data(name: &str) -> Dataset {
    let signal = [
        [0., 0., 0.],
        [100., 20., 0.],
        [20., 100., 0.],
        [50., 20., 100.],
        [-10., -10., -10.],
    ];
    Dataset {
        unavailable_channels: Default::default(),
        name: name.into(),
        channels: ["D0", "D1", "D2", "Time"]
            .iter()
            .map(|n| Channel {
                name: (*n).into(),
                label: (*n).into(),
                range: 1000.,
            })
            .collect(),
        columns: (0..4)
            .map(|d| {
                (0..20)
                    .map(|i| {
                        if d == 3 {
                            (i / 4) as f32 * 100. + [9., 10., 11., 12.][i % 4]
                        } else if i / 4 == 4 {
                            0.
                        } else {
                            [9., 10., 11., 12.][i % 4] + signal[i / 4][d]
                        }
                    })
                    .collect()
            })
            .collect(),
        metadata: Default::default(),
    }
}
fn gate(s: &mut Session, name: &str, group: usize) -> String {
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":3,"y":3,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    s.dispatch("add_gate",json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":group as f64*100.,"max":group as f64*100.+20.}})).unwrap();
    s.active().unwrap().gates.last().unwrap().id.clone()
}
fn fixture(manual: bool) -> (Session, Value, String, String, Vec<String>) {
    let mut s = Session::default();
    s.add_dataset(data("Donor")).unwrap();
    let donor = s.active_id.clone().unwrap();
    let gates = ["negative", "X", "Y", "AF"]
        .iter()
        .enumerate()
        .map(|(i, n)| gate(&mut s, n, i))
        .collect::<Vec<_>>();
    let ch = |n: &str| json!({"name":n,"label":n,"range":1000});
    let neg = json!({"sample_id":donor,"gate_id":gates[0]});
    let input = json!({"target_sample_id":donor,"detectors":["D0","D1","D2"],"controls":[{"source":ch("X"),"sample_id":donor,"positive_gate_id":gates[1],"negative":neg},{"source":ch("Y"),"sample_id":donor,"positive_gate_id":gates[2],"negative":neg}],"autofluorescence":[{"source":ch("AF"),"sample_id":donor,"positive_gate_id":gates[3]}],"background":neg,"active_unstained_sample_id":donor});
    s.dispatch(
        "apply_reference_spectra",
        json!({"input":input,"unmixing":{"method":"ls"}}),
    )
    .unwrap();
    s.add_dataset(data("Recipient")).unwrap();
    let recipient = s.active_id.clone().unwrap();
    let owner = json!({"kind":"sample","sample_id":donor});
    let mut cfg = json!({"name":"Shared fitted references","detectors":["D0","D1","D2"],"sources":[{"source_name":"X","selection":{"kind":"control","sample_id":donor},"role":"dye"},{"source_name":"Y","selection":{"kind":"control","sample_id":donor},"role":"dye"},{"source_name":"AF","selection":{"kind":"control","sample_id":donor},"role":"af","unstained_owner":owner}],"members":[{"sample_id":donor,"own_sources":["X","Y","AF"],"active_unstained_owner":owner},{"sample_id":recipient,"own_sources":[],"active_unstained_owner":owner,"auto_update":true}],"backgrounds":[{"sample_id":donor,"gate_id":gates[0]}],"solver":{"method":"ls"}});
    s.dispatch("configure_spectral_specimen", cfg.clone())
        .unwrap();
    cfg["id"] = json!(s.spectral_specimens[0].id);
    if manual {
        cfg["members"][1]["auto_update"] = json!(false);
        s.dispatch("configure_spectral_specimen", cfg.clone())
            .unwrap();
    }
    (s, cfg, donor, recipient, gates)
}
fn set_population(s: &mut Session, donor: &str, gate: &str, group: usize) {
    s.dispatch("select_sample", json!({"id":donor})).unwrap();
    s.dispatch("set_gate",json!({"id":gate,"shape":{"type":"range","min":group as f64*100.,"max":group as f64*100.+20.}})).unwrap();
}
fn output_names(s: &Session, id: &str) -> Vec<String> {
    s.samples
        .iter()
        .find(|s| s.id == id)
        .unwrap()
        .compensation_state
        .as_ref()
        .unwrap()
        .source_channels
        .as_ref()
        .unwrap()
        .iter()
        .map(|c| c.name.clone())
        .collect()
}
fn exclusions(s: &Session, id: &str) -> Value {
    s.view().unwrap()["samples"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id)
        .unwrap()["spectral_control"]["excluded_sources"]
        .clone()
}

#[test]
fn shared_partial_fit_preserves_selectors_restores_sources_and_releases_af_background() {
    let (mut s, cfg, donor, recipient, gates) = fixture(false);
    s.dispatch("select_sample", json!({"id":donor})).unwrap();
    let mut manual =
        serde_json::to_value(s.active().unwrap().compensation_state.as_ref().unwrap()).unwrap();
    manual["residual_matrix"] = json!([[1., 0.1, 0.], [0.2, 1., 0.], [0., 0., 1.]]);
    s.dispatch("compensate", manual).unwrap();
    let raw = s
        .samples
        .iter()
        .map(|s| {
            s.original
                .columns
                .iter()
                .map(|c| c.iter().map(|v| v.to_bits()).collect::<Vec<_>>())
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    let configuration = s.spectral_specimens[0].config.clone();
    set_population(&mut s, &donor, &gates[1], 4);
    assert_eq!(output_names(&s, &recipient), ["Y", "AF"]);
    assert_eq!(exclusions(&s, &recipient), json!(["X"]));
    assert_eq!(s.spectral_specimens[0].config, configuration);
    let refit = s
        .samples
        .iter()
        .find(|s| s.id == donor)
        .unwrap()
        .reference_spectra
        .as_ref()
        .unwrap();
    assert_eq!(serde_json::to_value(refit.status).unwrap(), "valid");
    // A configuration review may retain the declared donor after an omission.
    let id = s.spectral_specimens[0].id.clone();
    let mut reconfigure = cfg;
    reconfigure["id"] = json!(id);
    s.dispatch("configure_spectral_specimen", reconfigure)
        .unwrap();
    set_population(&mut s, &donor, &gates[3], 4);
    assert_eq!(output_names(&s, &recipient), ["Y"]);
    assert_eq!(exclusions(&s, &recipient), json!(["X", "AF"]));
    let model = s
        .samples
        .iter()
        .find(|s| s.id == recipient)
        .unwrap()
        .compensation_state
        .as_ref()
        .unwrap();
    assert_eq!(
        model.spectral_background.as_ref().unwrap().detector_values,
        vec![10.5, 10.5, 10.5]
    );
    assert_eq!(model.matrix.len(), 3);
    assert_eq!(model.residual_matrix.as_ref().unwrap(), &vec![vec![1.]]);
    let project = s.export_project().unwrap();
    assert!(
        !serde_json::from_str::<Value>(&project).unwrap()["session"]["samples"][0]
            ["spectral_control"]
            .as_object()
            .unwrap()
            .contains_key("excluded_sources")
    );
    let mut restored = Session::default();
    restored.import_project(&project).unwrap();
    assert_eq!(output_names(&restored, &recipient), ["Y"]);
    assert_eq!(exclusions(&restored, &recipient), json!(["X", "AF"]));
    set_population(&mut restored, &donor, &gates[1], 1);
    set_population(&mut restored, &donor, &gates[3], 3);
    assert_eq!(output_names(&restored, &recipient), ["X", "Y", "AF"]);
    assert_eq!(exclusions(&restored, &recipient), json!([]));
    assert!(restored
        .samples
        .iter()
        .find(|s| s.id == recipient)
        .unwrap()
        .compensation_state
        .as_ref()
        .unwrap()
        .spectral_background
        .is_none());
    assert_eq!(
        restored
            .samples
            .iter()
            .find(|s| s.id == recipient)
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix,
        Some(vec![vec![1., 0.1, 0.], vec![0.2, 1., 0.], vec![0., 0., 1.]])
    );
    assert_eq!(
        restored
            .samples
            .iter()
            .map(|s| s
                .original
                .columns
                .iter()
                .map(|c| c.iter().map(|v| v.to_bits()).collect::<Vec<_>>())
                .collect::<Vec<_>>())
            .collect::<Vec<_>>(),
        raw
    );
}

#[test]
fn manual_member_exclusions_describe_pending_assembly() {
    let (mut s, _, donor, recipient, gates) = fixture(true);
    let before = output_names(&s, &recipient);
    set_population(&mut s, &donor, &gates[1], 4);
    assert_eq!(output_names(&s, &recipient), before);
    let state = s
        .samples
        .iter()
        .find(|s| s.id == recipient)
        .unwrap()
        .spectral_control
        .as_ref()
        .unwrap();
    assert!(state.needs_update);
    assert_eq!(
        state
            .pending_model
            .as_ref()
            .unwrap()
            .source_channels
            .as_ref()
            .unwrap()
            .iter()
            .map(|s| s.name.as_str())
            .collect::<Vec<_>>(),
        ["Y", "AF"]
    );
    assert_eq!(exclusions(&s, &recipient), json!(["X"]));
}

#[test]
fn missing_manual_source_is_not_a_scientific_omission() {
    let (mut s, _, donor, _, gates) = fixture(false);
    set_population(&mut s, &donor, &gates[1], 4);
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    project["session"]["samples"][0]["reference_spectra"] = Value::Null;
    let mut restored = Session::default();
    assert!(restored
        .import_project(&project.to_string())
        .unwrap_err()
        .contains("missing source X"));
}

#[test]
fn owned_library_override_survives_omission_of_its_canonical_control_column() {
    let (mut s, mut cfg, donor, recipient, gates) = fixture(false);
    set_population(&mut s, &donor, &gates[1], 4);
    cfg["local_library"] = json!([{"setup_id":"alternative-X","catalog_id":null,"catalog_revision":null,"entry":{"id":"entry-X","revision":1,"title":"Alternative X","role":"dye","material":"cells","detectors":["D0","D1","D2"],"spectra":[{"source":{"name":"X","label":"X","range":1000},"values":[1.,0.2,0.],"normalization":"peak","normalization_detector":"D0"}],"background":null,"calibration":null,"acquired_at":null,"note":null}}]);
    cfg["members"][0]["overrides"] =
        json!([{"source_name":"X","selection":{"kind":"library","setup_id":"alternative-X"}}]);
    s.dispatch("configure_spectral_specimen", cfg).unwrap();
    assert_eq!(output_names(&s, &donor), ["X", "Y", "AF"]);
    assert_eq!(output_names(&s, &recipient), ["Y", "AF"]);
    assert_eq!(exclusions(&s, &donor), json!([]));
    assert_eq!(exclusions(&s, &recipient), json!(["X"]));
    // Cached diagnostic names cannot hide a still-present canonical spectrum.
    s.samples
        .iter_mut()
        .find(|s| s.id == donor)
        .unwrap()
        .reference_spectra
        .as_mut()
        .unwrap()
        .report["excluded_sources"]
        .as_array_mut()
        .unwrap()
        .push(json!({"name":"Y","label":"Y","range":1000}));
    assert_eq!(exclusions(&s, &recipient), json!(["X"]));
}

#[test]
fn all_omitted_shared_sources_clear_automatic_outputs_and_stage_manual_empty() {
    for manual in [false, true] {
        let (mut s, cfg, donor, recipient, gates) = fixture(manual);
        s.dispatch("select_sample", json!({"id":donor})).unwrap();
        let mut model =
            serde_json::to_value(s.active().unwrap().compensation_state.as_ref().unwrap()).unwrap();
        model["residual_matrix"] = json!([[1., 0.1, 0.], [0.2, 1., 0.], [0., 0., 1.]]);
        s.dispatch("compensate", model).unwrap();
        s.dispatch("refresh_spectral_specimen", json!({"id":cfg["id"]}))
            .unwrap();
        s.dispatch("select_sample", json!({"id":recipient}))
            .unwrap();
        let baseline = s.active().unwrap().compensation_state.clone();
        let original = s.active().unwrap().original.columns.clone();
        let plot = s.active().unwrap().active_plot_id.clone().unwrap();
        s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":4,"y":4,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
        s.dispatch("add_gate",json!({"plot_id":plot,"name":"Retained X gate","shape":{"type":"range","min":-1000.,"max":1000.}})).unwrap();
        let gate = s.active().unwrap().gates.last().unwrap().id.clone();
        for source in &gates[1..] {
            set_population(&mut s, &donor, source, 4);
        }
        s.dispatch("select_sample", json!({"id":recipient}))
            .unwrap();
        let sample = s.active().unwrap();
        assert_eq!(sample.original.columns, original);
        let control = sample.spectral_control.as_ref().unwrap();
        assert!(control.empty_result);
        assert_eq!(control.needs_update, manual);
        assert_eq!(sample.compensation_state.is_some(), manual);
        if manual {
            assert_eq!(sample.compensation_state, baseline);
        }
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        let control = reopened
            .active()
            .unwrap()
            .spectral_control
            .as_ref()
            .unwrap();
        assert!(control.empty_result);
        assert_eq!(control.needs_update, manual);
        reopened
            .dispatch("refresh_spectral_specimen", json!({"id":cfg["id"]}))
            .unwrap();
        let sample = reopened.active().unwrap();
        assert!(sample.compensation_state.is_none());
        assert!(sample.unmixed_cache.is_none());
        assert_eq!(sample.data().unavailable_channels.len(), 3);
        assert!(sample.data().columns[4..].iter().all(Vec::is_empty));
        assert!(!sample.spectral_control.as_ref().unwrap().needs_update);
        assert_eq!(sample.original.columns, original);
        let view = reopened.view().unwrap();
        let summary = view["gates"]
            .as_array()
            .unwrap()
            .iter()
            .find(|g| g["id"] == gate)
            .unwrap();
        assert_eq!(summary["available"], false);
        assert!(summary["count"].is_null());
        assert!(reopened.export_events("fcs", false).is_err());
        assert!(reopened.export_raw_events("fcs", false).is_ok());
        let mut restored = Session::default();
        restored
            .import_project(&reopened.export_project().unwrap())
            .unwrap();
        // Return Y first: X keeps its name even as available model columns reorder.
        set_population(&mut restored, &donor, &gates[2], 2);
        set_population(&mut restored, &donor, &gates[1], 1);
        set_population(&mut restored, &donor, &gates[3], 3);
        restored
            .dispatch("refresh_spectral_specimen", json!({"id":cfg["id"]}))
            .unwrap();
        restored
            .dispatch("select_sample", json!({"id":recipient}))
            .unwrap();
        assert_eq!(output_names(&restored, &recipient), ["X", "Y", "AF"]);
        let sample = restored.active().unwrap();
        assert!(sample.data().unavailable_channels.is_empty());
        assert_eq!(
            sample.compensation_state, baseline,
            "Source-owned residual authority must survive complete omission"
        );
        let geometric = sample
            .gates
            .iter()
            .find(|g| g.id == gate)
            .unwrap()
            .geometry()
            .unwrap();
        assert_eq!(sample.data().channels[geometric.x].name, "X");
        let view = restored.view().unwrap();
        assert_eq!(view["gates"][0]["available"], true);
        assert_eq!(view["gates"][0]["count"], 20);
    }
}

#[test]
fn detaching_manual_pending_empty_recipe_clears_obsolete_pending_diagnostic() {
    let (mut s, cfg, donor, _, gates) = fixture(false);
    s.dispatch(
        "set_reference_spectra_auto_update",
        json!({"target_sample_id":donor,"enabled":false}),
    )
    .unwrap();
    for gate in &gates[1..] {
        set_population(&mut s, &donor, gate, 4);
    }
    assert!(
        s.samples
            .iter()
            .find(|s| s.id == donor)
            .unwrap()
            .reference_spectra
            .as_ref()
            .unwrap()
            .pending_empty
    );
    s.dispatch("remove_spectral_specimen", json!({"id":cfg["id"]}))
        .unwrap();
    let plan = s
        .samples
        .iter()
        .find(|s| s.id == donor)
        .unwrap()
        .reference_spectra
        .as_ref()
        .unwrap();
    assert!(plan.detached_from_specimen);
    assert!(!plan.pending_empty);
}
