use flow_core::{
    model::{Channel, Dataset},
    session::Session,
    spectral_library::LibraryEntry,
};
use serde_json::{json, Value};
fn entry(id: &str, name: &str, values: Vec<f64>) -> Value {
    json!({"id":id,"revision":1,"title":id,"role":"dye","material":"cells","detectors":["D0","D1","D2"],"spectra":[{"source":{"name":name,"label":name,"range":1000},"values":values,"normalization":"fixed","normalization_detector":"D1","emission_detector":"D1"}]})
}
fn dataset() -> Dataset {
    Dataset {
        unavailable_channels: Default::default(),
        name: "Library test".into(),
        channels: (0..3)
            .map(|i| Channel {
                name: format!("D{i}"),
                label: format!("D{i}"),
                range: 1000.,
            })
            .collect(),
        columns: vec![vec![14.9, 3.], vec![22.2, 2.], vec![38., 1.]],
        metadata: Default::default(),
    }
}
fn model() -> Value {
    json!({"channels":[0,1,2],"method":"ls","matrix":[[1.,0.,0.],[0.,1.,0.],[0.,0.,1.]],"source_channels":[{"name":"A","label":"A","range":1000},{"name":"B","label":"B","range":1000},{"name":"C","label":"C","range":1000}],"residual_matrix":[[1.,0.2,0.03],[0.1,1.,0.04],[0.2,0.3,1.]]})
}
fn setup() -> (Session, Value, Vec<String>) {
    let mut s = Session::default();
    let mut ids = vec![];
    for _ in 0..4 {
        s.add_dataset(dataset()).unwrap();
        s.dispatch("compensate", model()).unwrap();
        ids.push(s.active_id.clone().unwrap());
    }
    let cfg = json!({"name":"Library panel","detectors":["D0","D1","D2"],"sources":[{"source_name":"A","donor_id":ids[0],"role":"dye"},{"source_name":"B","donor_id":ids[1],"role":"dye"},{"source_name":"C","donor_id":ids[2],"role":"dye"}],"members":[{"sample_id":ids[0],"own_sources":["A"]},{"sample_id":ids[1],"own_sources":["B"]},{"sample_id":ids[2],"own_sources":["C"]},{"sample_id":ids[3],"own_sources":[]}],"solver":{"method":"ls"}});
    (s, cfg, ids)
}
fn config(s: &mut Session, cfg: Value) -> Value {
    let view = s.dispatch("configure_spectral_specimen", cfg).unwrap();
    let mut c = view["spectral_specimens"][0]["config"].clone();
    c["id"] = view["spectral_specimens"][0]["id"].clone();
    c
}
fn save(s: &mut Session, e: Value) {
    s.dispatch("save_spectral_library_entry", json!({"entry":e}))
        .unwrap();
}
fn applied(s: &Session, i: usize) -> Value {
    serde_json::to_value(s.samples[i].compensation_state.as_ref().unwrap()).unwrap()
}
fn library_selected() -> (Session, Value) {
    let (mut s, cfg, _) = setup();
    save(&mut s, entry("b", "B", vec![0.2, 1., 0.4]));
    let mut cfg = config(&mut s, cfg);
    cfg["sources"][1]["selection"] = json!({"kind":"library","setup_id":"local-b"});
    cfg["library_imports"] = json!([{"catalog_id":"b","setup_id":"local-b"}]);
    let cfg = config(&mut s, cfg);
    (s, cfg)
}
#[test]
fn library_only_source_column_reset_preserves_incoming_rows_and_owned_control() {
    let (s, _) = library_selected();
    let m = applied(&s, 3);
    assert_eq!(
        m["matrix"],
        json!([[1., 0.2, 0.], [0., 1., 0.], [0., 0.4, 1.]])
    );
    assert_eq!(
        m["residual_matrix"],
        json!([[1., 0., 0.03], [0.1, 1., 0.04], [0.2, 0., 1.]])
    );
    assert_eq!(
        applied(&s, 1)["residual_matrix"],
        model()["residual_matrix"]
    );
    assert_eq!(
        s.samples[1]
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap()
            .matrix,
        vec![vec![1., 0., 0.], vec![0., 1., 0.], vec![0., 0., 1.]]
    );
}
#[test]
fn own_override_catalog_lifecycle_frozen_local_replacement_and_undo() {
    let (mut s, mut cfg) = library_selected();
    cfg["members"][1]["overrides"] =
        json!([{"source_name":"B","selection":{"kind":"library","setup_id":"local-b"}}]);
    cfg = config(&mut s, cfg);
    assert_eq!(applied(&s, 1)["matrix"][0][1], json!(0.2));
    let frozen = s.spectral_specimens[0].config.local_library.clone();
    let old = applied(&s, 3);
    let mut e = entry("b", "B", vec![0.3, 1., 0.1]);
    e["revision"] = json!(2);
    save(&mut s, e);
    assert_eq!(frozen, s.spectral_specimens[0].config.local_library);
    assert_eq!(old, applied(&s, 3));
    s.dispatch(
        "replace_specimen_library",
        json!({"id":cfg["id"],"setup_id":"local-b","catalog_id":"b"}),
    )
    .unwrap();
    assert_eq!(applied(&s, 3)["matrix"][0][1], json!(0.3));
    s.navigate_compensation_transaction(true).unwrap();
    assert_eq!(old, applied(&s, 3));
    s.navigate_compensation_transaction(false).unwrap();
    assert_eq!(applied(&s, 3)["matrix"][0][1], json!(0.3));
    s.dispatch("remove_spectral_library_entry", json!({"id":"b"}))
        .unwrap();
    assert!(s.spectral_library.is_empty());
    assert_eq!(applied(&s, 3)["matrix"][0][1], json!(0.3));
    s.navigate_compensation_transaction(true).unwrap();
    assert_eq!(s.spectral_library[0].revision, 2);
    s.dispatch(
        "remove_specimen_library",
        json!({"id":cfg["id"],"setup_id":"local-b"}),
    )
    .unwrap();
    assert_eq!(applied(&s, 3)["matrix"], model()["matrix"]);
    assert_eq!(applied(&s, 1)["matrix"], model()["matrix"]);
}
#[test]
fn adaptation_name_mapping_qc_plain_nonlinear_and_original_snapshot() {
    let mut e = entry("b", "B", vec![0.2, 2., 0.4]);
    e["calibration"] = json!({"gain_mode":"linear","gains":{"D0":100,"D1":100,"D2":100},"qc_gains":{"D0":1,"D1":1,"D2":1},"instrument_type":"X","laser_powers":{"blue":10}});
    let source: LibraryEntry = serde_json::from_value(e.clone()).unwrap();
    let mut target = source.calibration.clone().unwrap();
    let same = source.adapt(&source.detectors, Some(&target)).unwrap();
    assert_eq!(same.spectra[0].values, vec![0.2, 2., 0.4]);
    target.gains.as_mut().unwrap().insert("D0".into(), 200.);
    target.qc_gains.as_mut().unwrap().insert("D1".into(), 2.);
    let names = vec!["D2".into(), "D1".into(), "D0".into()];
    let a = source.adapt(&names, Some(&target)).unwrap();
    assert_eq!(a.spectra[0].values, vec![0.2, 1., 0.2]);
    let again = source.adapt(&names, Some(&target)).unwrap();
    assert_eq!(a.spectra, again.spectra);
    e["spectra"][0]["use_qc_gain"] = json!(true);
    let qc: LibraryEntry = serde_json::from_value(e.clone()).unwrap();
    assert_eq!(
        qc.adapt(&names, Some(&target)).unwrap().spectra[0].values,
        vec![0.1, 1., 0.1]
    );
    target.gain_mode = Some("nonlinear".into());
    assert!(qc.adapt(&names, Some(&target)).is_err());
    e["calibration"]["gain_mode"] = json!("nonlinear");
    let n: LibraryEntry = serde_json::from_value(e).unwrap();
    target.gains.as_mut().unwrap().insert("D0".into(), 600.);
    assert_eq!(
        n.adapt(&names, Some(&target)).unwrap().spectra[0].values,
        vec![0.2, 1., 1.]
    );
    target
        .laser_powers
        .as_mut()
        .unwrap()
        .insert("blue".into(), 11.);
    assert!(n.adapt(&names, Some(&target)).is_err());
    target.laser_powers = None;
    target.gains.as_mut().unwrap().remove("D1");
    assert!(n.adapt(&names, Some(&target)).is_err());
}
#[test]
fn subset_emission_drop_af_peak_and_background_no_normalization() {
    let e: LibraryEntry = serde_json::from_value(entry("b", "B", vec![0.2, 1., 0.4])).unwrap();
    let names = vec!["D2".into(), "D0".into()];
    assert!(e.adapt(&names, None).unwrap().spectra.is_empty());
    let mut v = serde_json::to_value(e).unwrap();
    v["role"] = json!("unstained");
    v["background"] = json!([10, 20, 30]);
    let e: LibraryEntry = serde_json::from_value(v).unwrap();
    let a = e.adapt(&names, None).unwrap();
    assert_eq!(a.spectra[0].values, vec![1., 0.5]);
    assert_eq!(a.background, Some(vec![30., 10.]));
    assert!(e.adapt(&["missing".into()], None).is_err());
}
#[test]
fn local_unstained_owner_af_suppresses_background_and_manual_refresh() {
    let (mut s, mut cfg, ids) = setup();
    let mut e = entry("u", "AF", vec![0.2, 0.3, 1.]);
    e["role"] = json!("unstained");
    e["background"] = json!([1., 2., 3.]);
    save(&mut s, e);
    cfg["sources"][2] = json!({"source_name":"AF","selection":{"kind":"library","setup_id":"unstained"},"role":"af","unstained_owner":{"kind":"library","setup_id":"unstained"}});
    cfg["members"][2]["own_sources"] = json!([]);
    for m in cfg["members"].as_array_mut().unwrap() {
        m["active_unstained_owner"] = json!({"kind":"library","setup_id":"unstained"});
    }
    cfg["library_imports"] = json!([{"catalog_id":"u","setup_id":"unstained"}]);
    let mut cfg = config(&mut s, cfg);
    assert!(applied(&s, 3)["spectral_background"].is_null());
    cfg["members"][3]["disabled_sources"] = json!(["AF"]);
    cfg["members"][3]["auto_update"] = json!(false);
    let cfg = config(&mut s, cfg);
    assert!(s.samples[3].spectral_control.as_ref().unwrap().needs_update);
    assert!(applied(&s, 3)["spectral_background"].is_null());
    s.dispatch("refresh_spectral_specimen", json!({"id":cfg["id"]}))
        .unwrap();
    assert_eq!(
        applied(&s, 3)["spectral_background"]["detector_values"],
        json!([1., 2., 3.])
    );
    let original = s
        .samples
        .iter()
        .map(|s| s.original.columns.clone())
        .collect::<Vec<_>>();
    let text = s.export_project().unwrap();
    let mut restored = Session::default();
    restored.import_project(&text).unwrap();
    assert_eq!(applied(&restored, 3), applied(&s, 3));
    assert_eq!(restored.samples[3].id, ids[3]);
    assert_eq!(
        original,
        restored
            .samples
            .iter()
            .map(|s| s.original.columns.clone())
            .collect::<Vec<_>>()
    );
}
#[test]
fn import_rejects_forged_selection_old_version_and_portable_duplicates_atomically() {
    let (mut s, mut cfg) = library_selected();
    cfg["residual_sparse_publication"] = json!(false);
    config(&mut s, cfg.clone());
    let before = s.export_project().unwrap();
    let mut p: Value = serde_json::from_str(&before).unwrap();
    p["version"] = json!(6);
    assert!(s.import_project(&p.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    p["version"] = json!(7);
    p["session"]["spectral_specimens"][0]["config"]["sources"][1]["selection"]["setup_id"] =
        json!("missing");
    assert!(s.import_project(&p.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    let e = entry("new", "B", vec![0.2, 1., 0.1]);
    assert!(s
        .dispatch(
            "import_spectral_library",
            json!({"library":{"format":"flowforge-spectral-library","version":1,"entries":[e,e]}})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert!(s
        .dispatch(
            "remove_specimen_library",
            json!({"id":cfg["id"],"setup_id":"missing"})
        )
        .is_err());
    let exported = s
        .dispatch("export_spectral_library", json!({"ids":null}))
        .unwrap();
    assert_eq!(exported["entries"].as_array().unwrap().len(), 1);
}
#[test]
fn genuine_v6_migration_capture_local_authority_and_catalog_history() {
    let (mut s, mut cfg, _) = setup();
    cfg["residual_sparse_publication"] = json!(false);
    cfg = config(&mut s, cfg);
    let mut p: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    p["version"] = json!(6);
    p["session"]
        .as_object_mut()
        .unwrap()
        .remove("spectral_library");
    let c = &mut p["session"]["spectral_specimens"][0]["config"];
    c.as_object_mut().unwrap().remove("local_library");
    c.as_object_mut().unwrap().remove("target_calibration");
    for source in c["sources"].as_array_mut().unwrap() {
        source["donor_id"] = source["selection"]["sample_id"].clone();
        source.as_object_mut().unwrap().remove("selection");
        source.as_object_mut().unwrap().remove("unstained_owner");
    }
    for m in c["members"].as_array_mut().unwrap() {
        m.as_object_mut().unwrap().remove("active_unstained_owner");
    }
    for sample in p["session"]["samples"].as_array_mut().unwrap() {
        sample
            .as_object_mut()
            .unwrap()
            .remove("declared_spectral_channels");
        for section in ["reference_spectra", "spectral_control"] {
            if let Some(state) = sample[section].as_object_mut() {
                state.remove("empty_result");
                state.remove("pending_empty");
            }
        }
    }
    let mut restored = Session::default();
    restored.import_project(&p.to_string()).unwrap();
    assert_eq!(restored.spectral_specimens, s.spectral_specimens);
    s.dispatch("capture_spectral_library",json!({"sample_id":cfg["members"][1]["sample_id"],"source_names":["B"],"title":"Captured B","role":"dye","material":"unknown"})).unwrap();
    assert_eq!(s.spectral_library[0].spectra[0].values, vec![0., 1., 0.]);
    assert!(s.spectral_library[0].calibration.is_none());
    s.navigate_compensation_transaction(true).unwrap();
    assert!(s.spectral_library.is_empty());
    s.navigate_compensation_transaction(false).unwrap();
    assert_eq!(s.spectral_library.len(), 1);
}

#[test]
fn library_import_and_disabled_output_preserve_unavailable_named_gate() {
    let (mut s, mut cfg) = library_selected();
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":4,"y":4,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":plot,"name":"B output","shape":{"type":"range","min":0,"max":1000}}),
    )
    .unwrap();
    save(&mut s, entry("alternate", "B", vec![0.4, 1., 0.1]));
    let before: Vec<_> = s
        .samples
        .iter()
        .map(|s| serde_json::to_value(&s.original).unwrap())
        .collect();
    let owner = s.active_id.clone().unwrap();
    let gate_id = s.active().unwrap().gates.last().unwrap().id.clone();
    cfg["library_imports"] = json!([{"catalog_id":"alternate","setup_id":"new-local"}]);
    cfg["sources"][1]["selection"] = json!({"kind":"library","setup_id":"new-local"});
    cfg["members"][3]["disabled_sources"] = json!(["B"]);
    s.dispatch("configure_spectral_specimen", cfg).unwrap();
    let member = s.samples.iter().find(|s| s.id == owner).unwrap();
    let gate = member.gates.iter().find(|g| g.id == gate_id).unwrap();
    let axis = gate.geometry().unwrap().x;
    assert_eq!(member.data().channels[axis].name, "B");
    assert!(member.data().unavailable_channels.contains_key(&axis));
    assert!(member.data().columns[axis].is_empty());
    s.dispatch("select_sample", json!({"id":owner})).unwrap();
    let view = s.view().unwrap();
    let gate = view["gates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["id"] == gate_id)
        .unwrap();
    assert_eq!(gate["available"], false);
    assert!(gate["count"].is_null());
    assert_eq!(
        s.samples
            .iter()
            .map(|s| serde_json::to_value(&s.original).unwrap())
            .collect::<Vec<_>>(),
        before
    );
}
#[test]
fn pure_library_no_fallback_delete_shrinks_domain_and_raw_background_capture_is_explicit() {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    let id = s.active_id.clone().unwrap();
    save(&mut s, entry("b", "B", vec![0.2, 1., 0.4]));
    let cfg = config(
        &mut s,
        json!({"name":"Pure library","detectors":["D0","D1","D2"],"sources":[{"source_name":"B","selection":{"kind":"library","setup_id":"b-local"},"role":"dye"}],"members":[{"sample_id":id}],"solver":{"method":"ls"},"library_imports":[{"catalog_id":"b","setup_id":"b-local"}]}),
    );
    let before = s.export_project().unwrap();
    s.dispatch(
        "remove_specimen_library",
        json!({"id":cfg["id"],"setup_id":"b-local"}),
    )
    .unwrap();
    assert!(s.spectral_specimens[0].config.sources.is_empty());
    assert!(s.samples[0].compensation_state.is_none());
    assert_eq!(
        serde_json::to_value(&s.samples[0].original).unwrap(),
        serde_json::to_value(dataset()).unwrap()
    );
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(before, s.export_project().unwrap());
    s.add_dataset(dataset()).unwrap();
    let raw = s.active_id.clone().unwrap();
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":plot,"name":"Raw population","shape":{"type":"range","min":0,"max":100}}),
    )
    .unwrap();
    let gate = s.active().unwrap().gates[0].id.clone();
    let mut req = json!({"sample_id":raw,"source_names":[],"title":"Raw unstained","role":"unstained","material":"cells","background_gate_id":gate});
    assert!(s.dispatch("capture_spectral_library", req.clone()).is_err());
    req["detectors"] = json!(["D2", "D1"]);
    s.dispatch("capture_spectral_library", req).unwrap();
    assert_eq!(
        s.spectral_library.last().unwrap().background,
        Some(vec![19.5, 12.100000381469727])
    );
}
#[test]
fn qc_background_is_scaled_without_normalizing_and_tiny_gain_changes_preserve_values() {
    let mut e = entry("u", "AF", vec![0.2, 2., 0.4]);
    e["role"] = json!("unstained");
    e["spectra"][0]["use_qc_gain"] = json!(true);
    e["background"] = json!([10, 20, 30]);
    e["background_use_qc_gain"] = json!(true);
    e["calibration"] = json!({"gain_mode":"linear","gains":{"D0":1,"D1":1,"D2":1},"qc_gains":{"D0":1,"D1":1,"D2":1}});
    let e: LibraryEntry = serde_json::from_value(e).unwrap();
    let mut target = e.calibration.clone().unwrap();
    target
        .gains
        .as_mut()
        .unwrap()
        .insert("D0".into(), 1.00000005);
    assert_eq!(
        e.adapt(&e.detectors, Some(&target)).unwrap().spectra[0].values,
        vec![0.2, 2., 0.4]
    );
    target.gains.as_mut().unwrap().insert("D0".into(), 2.);
    target.qc_gains.as_mut().unwrap().insert("D2".into(), 10.);
    let a = e.adapt(&e.detectors, Some(&target)).unwrap();
    assert_eq!(a.spectra[0].values, vec![0.1, 0.5, 1.]);
    assert_eq!(a.background, Some(vec![20., 20., 300.]));
    assert_eq!(a.spectra[0].normalization_detector, Some("D2".into()));
}

#[test]
fn panel_roundtrip_preserves_dormant_owned_residual_receiver_contributions() {
    let (mut s, cfg) = library_selected();
    let expected = applied(&s, 3);
    let original = s.samples[0]
        .spectral_control
        .as_ref()
        .unwrap()
        .residual_columns
        .clone();
    let mut reduced = cfg.clone();
    reduced["sources"].as_array_mut().unwrap().pop();
    reduced["members"][2]["own_sources"] = json!([]);
    config(&mut s, reduced);
    assert_eq!(
        s.samples[0]
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns,
        original
    );
    // Dormant values survive serialization, independently of aggregate caches.
    let text = s.export_project().unwrap();
    s.import_project(&text).unwrap();
    config(&mut s, cfg);
    assert_eq!(
        applied(&s, 3)["residual_matrix"][2][0],
        expected["residual_matrix"][2][0]
    );
    assert_eq!(applied(&s, 3)["matrix"], expected["matrix"]);
}
