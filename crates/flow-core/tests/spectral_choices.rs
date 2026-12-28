use flow_core::{
    model::{Channel, Dataset},
    session::Session,
    spectral_choices::{cosine, vector_basis},
    spectral_specimen::SpecimenConfig,
};
use serde_json::{json, Value};
fn library(id: &str, material: &str, background: Option<Vec<f64>>) -> Value {
    json!({"setup_id":id,"catalog_id":null,"catalog_revision":null,"entry":{"id":format!("entry-{id}"),"revision":1,"title":id,"role":if background.is_some(){"unstained"}else{"dye"},"material":material,"detectors":["D1-A","D2-A"],"spectra":if background.is_some(){json!([])}else{json!([{"source":{"name":"A","label":"A","range":1000.},"values":[1.,0.2],"normalization":"peak","normalization_detector":"D1-A","emission_detector":"D1-A"}])},"background":background,"calibration":null}})
}
fn config() -> Value {
    json!({"name":"Material controls","detectors":["D1-A","D2-A"],"sources":[{"source_name":"A","selection":{"kind":"control","sample_id":"donor"},"role":"dye"}],"members":[{"sample_id":"donor","own_sources":["A"],"background_policy":"automatic"}],"control_materials":{"donor":"cells","raw-cells":"cells","raw-beads":"beads"},"backgrounds":[{"sample_id":"raw-beads","gate_id":"g"},{"sample_id":"raw-cells","gate_id":"g"}],"local_library":[library("lib-beads","beads",Some(vec![1.,2.])),library("lib-cells","cells",Some(vec![10.,20.]))],"solver":{"method":"ls"}})
}
fn owner(c: &Value) -> Value {
    let c: SpecimenConfig = serde_json::from_value(c.clone()).unwrap();
    serde_json::to_value(c.resolved_owner(&c.members[0]).unwrap()).unwrap()
}
#[test]
fn material_precedence_and_scope() {
    let mut c = config();
    assert_eq!(owner(&c), json!({"kind":"sample","sample_id":"raw-cells"}));
    c["backgrounds"].as_array_mut().unwrap().pop();
    assert_eq!(owner(&c), json!({"kind":"library","setup_id":"lib-cells"}));
    c["local_library"].as_array_mut().unwrap().pop();
    assert_eq!(owner(&c), json!({"kind":"sample","sample_id":"raw-beads"}));
    c["backgrounds"] = json!([]);
    assert_eq!(owner(&c), json!({"kind":"library","setup_id":"lib-beads"}));
    c["control_materials"]["donor"] = json!("beads");
    assert_eq!(owner(&c), json!({"kind":"library","setup_id":"lib-beads"}));
    c["local_library"] = json!([library("lib-cells", "cells", Some(vec![10., 20.]))]);
    assert_eq!(owner(&c), Value::Null);
    c["control_materials"]["donor"] = json!("unknown");
    assert_eq!(owner(&c), Value::Null);
    c["members"][0]["own_sources"] = json!([]);
    let c: SpecimenConfig = serde_json::from_value(c).unwrap();
    assert!(c.resolved_owner(&c.members[0]).is_err());
}
#[test]
fn explicit_and_legacy_none_survive_material_changes() {
    let mut c = config();
    c["members"][0]["background_policy"] = json!("none");
    assert_eq!(owner(&c), Value::Null);
    c["control_materials"]["donor"] = json!("beads");
    assert_eq!(owner(&c), Value::Null);
    c["members"][0]["background_policy"] = Value::Null;
    assert_eq!(owner(&c), Value::Null);
    c["members"][0]["active_unstained_owner"] = json!({"kind":"library","setup_id":"lib-cells"});
    assert_eq!(owner(&c), c["members"][0]["active_unstained_owner"]);
    c["members"][0]["background_policy"] = json!("explicit");
    assert_eq!(owner(&c), c["members"][0]["active_unstained_owner"]);
}
fn calibrated_config() -> Value {
    let mut c = config();
    c["control_materials"] = json!({});
    c["members"] = json!([]);
    c["backgrounds"] = json!([]);
    c["sources"][0]["selection"] = json!({"kind":"library","setup_id":"first"});
    let calibration = json!({"instrument_type":"mock","laser_powers":{"blue":10.},"gain_mode":"linear","gains":{"D1-A":100.,"D2-A":100.}});
    let mut first = library("first", "cells", None);
    first["entry"]["calibration"] = calibration.clone();
    let mut second = first.clone();
    second["setup_id"] = json!("second");
    second["entry"]["id"] = json!("entry-second");
    second["entry"]["title"] = json!("second");
    second["entry"]["detectors"] = json!(["D2-A", "D1-A"]);
    second["entry"]["spectra"][0]["values"] = json!([0.2, 1.]);
    c["local_library"] = json!([first, second]);
    c["target_calibration"] = calibration;
    c
}
#[test]
fn cosine_stability_zero_orthogonal_and_basis() {
    assert_eq!(cosine(&[0., 0.], &[1., 0.]), None);
    assert_eq!(cosine(&[1.], &[1., 0.]), None);
    assert_eq!(cosine(&[f64::NAN], &[1.]), None);
    assert_eq!(cosine(&[1., 0.], &[0., 1.]), Some(0.));
    assert!((cosine(&[1e300, 2e300], &[1e-300, 2e-300]).unwrap() - 1.).abs() < 1e-14);
    assert_eq!(vector_basis(&["V-H".into()]), "height");
    assert_eq!(vector_basis(&["V-A".into()]), "area");
    assert_eq!(
        vector_basis(&["V-H".into(), "V-A".into()]),
        "mixed_or_unknown"
    );
}
#[test]
fn similarity_aligns_detectors_adapts_gains_and_never_selects() {
    let mut s = Session::default();
    let before = s.export_project().unwrap();
    let mut c = calibrated_config();
    let r = s.dispatch("preview_specimen_choices", c.clone()).unwrap();
    assert!(r["sources"][0]["candidates"][0]["score"].is_null());
    assert_eq!(r["sources"][0]["candidates"][1]["score"], json!(1.));
    c["local_library"][1]["entry"]["calibration"]["gains"]["D1-A"] = json!(200.);
    c["local_library"][1]["entry"]["spectra"][0]["values"] = json!([0.2, 2.]);
    let r = s.dispatch("preview_specimen_choices", c.clone()).unwrap();
    assert_eq!(r["sources"][0]["candidates"][1]["score"], json!(1.));
    c["local_library"][1]["entry"]["calibration"] = Value::Null;
    let r = s.dispatch("preview_specimen_choices", c.clone()).unwrap();
    assert!(r["sources"][0]["candidates"][1]["score"].is_null());
    assert_eq!(
        r["sources"][0]["candidates"][1]["reason"],
        json!("Reference calibration is unverified")
    );
    c["detectors"] = json!(["missing-A"]);
    let r = s.dispatch("preview_specimen_choices", c).unwrap();
    assert!(r["sources"][0]["candidates"][1]["score"].is_null());
    assert_eq!(before, s.export_project().unwrap());
}
fn dataset() -> Dataset {
    Dataset {
        unavailable_channels: Default::default(),
        name: "control".into(),
        channels: vec![
            Channel {
                name: "D1-A".into(),
                label: "D1-A".into(),
                range: 1e6,
            },
            Channel {
                name: "D2-A".into(),
                label: "D2-A".into(),
                range: 1e6,
            },
        ],
        columns: vec![vec![100., 200., 300.], vec![70., 150., 250.]],
        metadata: Default::default(),
    }
}
#[test]
fn automatic_background_changes_model_and_persists_with_undo() {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    let id = s.active_id.clone().unwrap();
    s.dispatch("compensate",json!({"channels":[0,1],"matrix":[[1.],[0.2]],"method":"ls","source_channels":[{"name":"A","label":"A","range":1000.}]})).unwrap();
    let raw = s.samples[0].original.columns.clone();
    let mut c = config();
    c["residual_sparse_publication"] = json!(false);
    c["sources"][0]["selection"] = json!({"kind":"control","sample_id":id});
    c["members"][0]["sample_id"] = json!(id);
    c["backgrounds"] = json!([]);
    c["control_materials"] = json!({id.clone():"cells"});
    let view = s.dispatch("configure_spectral_specimen", c).unwrap();
    assert_eq!(
        s.samples[0]
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background
            .as_ref()
            .unwrap()
            .detector_values,
        vec![10., 20.]
    );
    let mut c = view["spectral_specimens"][0]["config"].clone();
    c["id"] = view["spectral_specimens"][0]["id"].clone();
    c["control_materials"][&id] = json!("beads");
    s.dispatch("configure_spectral_specimen", c).unwrap();
    assert_eq!(
        s.samples[0]
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background
            .as_ref()
            .unwrap()
            .detector_values,
        vec![1., 2.]
    );
    let saved = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(reopened.samples[0].original.columns, raw);
    assert_eq!(
        reopened.samples[0].compensation_state,
        s.samples[0].compensation_state
    );
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(
        s.samples[0]
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background
            .as_ref()
            .unwrap()
            .detector_values,
        vec![10., 20.]
    );
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), saved);
    let mut old: Value = serde_json::from_str(&saved).unwrap();
    old["version"] = json!(8);
    for sample in old["session"]["samples"].as_array_mut().unwrap() {
        sample
            .as_object_mut()
            .unwrap()
            .remove("declared_spectral_channels");
    }
    assert!(reopened
        .import_project(&old.to_string())
        .unwrap_err()
        .contains("version 9"));
}

#[test]
fn automatic_owner_af_suppression_is_local_and_invalid_scope_is_atomic() {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    let id = s.active_id.clone().unwrap();
    s.dispatch("compensate",json!({"channels":[0,1],"matrix":[[1.],[0.2]],"method":"ls","source_channels":[{"name":"A","label":"A","range":1000.}]})).unwrap();
    let mut c = config();
    c["sources"][0]["selection"] = json!({"kind":"control","sample_id":id});
    c["members"][0]["sample_id"] = json!(id);
    c["backgrounds"] = json!([]);
    c["control_materials"] = json!({id.clone():"cells"});
    c["local_library"][0]["entry"]["spectra"] = json!([{"source":{"name":"AF","label":"AF","range":1000.},"values":[0.05,1.],"normalization":"peak","normalization_detector":"D2-A"}]);
    c["sources"].as_array_mut().unwrap().push(json!({"source_name":"AF","role":"af","selection":{"kind":"library","setup_id":"lib-beads"},"unstained_owner":{"kind":"library","setup_id":"lib-beads"}}));
    let view = s.dispatch("configure_spectral_specimen", c).unwrap();
    let model = s.samples[0].compensation_state.as_ref().unwrap();
    assert_eq!(model.matrix[0].len(), 1);
    assert_eq!(
        model.spectral_background.as_ref().unwrap().detector_values,
        vec![10., 20.]
    );
    let mut c = view["spectral_specimens"][0]["config"].clone();
    c["id"] = view["spectral_specimens"][0]["id"].clone();
    c["control_materials"][&id] = json!("beads");
    s.dispatch("configure_spectral_specimen", c.clone())
        .unwrap();
    let model = s.samples[0].compensation_state.as_ref().unwrap();
    assert_eq!(model.matrix[0].len(), 2);
    assert!(model.spectral_background.is_none());
    let before = s.export_project().unwrap();
    c["members"][0]["own_sources"] = json!([]);
    assert!(s.dispatch("configure_spectral_specimen", c).is_err());
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn real_control_background_precedes_library_in_full_event_model() {
    let mut s = Session::default();
    let mut background = dataset();
    background.columns = vec![vec![30.; 3], vec![40.; 3]];
    s.add_dataset(background).unwrap();
    let bg = s.active_id.clone().unwrap();
    let view=s.dispatch("add_gate",json!({"name":"All raw background","shape":{"type":"rectangle","x_min":-1e9,"x_max":1e9,"y_min":-1e9,"y_max":1e9}})).unwrap();
    let gate = view["gates"][0]["id"].clone();
    s.add_dataset(dataset()).unwrap();
    let id = s.active_id.clone().unwrap();
    s.dispatch("compensate",json!({"channels":[0,1],"matrix":[[1.],[0.2]],"method":"ls","source_channels":[{"name":"A","label":"A","range":1000.}]})).unwrap();
    let mut c = config();
    c["sources"][0]["selection"] = json!({"kind":"control","sample_id":id});
    c["members"][0]["sample_id"] = json!(id);
    c["backgrounds"] = json!([{"sample_id":bg,"gate_id":gate}]);
    c["control_materials"] = json!({id.clone():"cells",bg:"cells"});
    let view = s.dispatch("configure_spectral_specimen", c).unwrap();
    assert_eq!(
        s.samples[1]
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background
            .as_ref()
            .unwrap()
            .detector_values,
        vec![30., 40.]
    );
    let mut c = view["spectral_specimens"][0]["config"].clone();
    c["id"] = view["spectral_specimens"][0]["id"].clone();
    c["backgrounds"] = json!([]);
    s.dispatch("configure_spectral_specimen", c).unwrap();
    assert_eq!(
        s.samples[1]
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background
            .as_ref()
            .unwrap()
            .detector_values,
        vec![10., 20.]
    );
}

#[test]
fn replacing_snapshot_preserves_default_candidate_order() {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    let id = s.active_id.clone().unwrap();
    s.dispatch("compensate",json!({"channels":[0,1],"matrix":[[1.],[0.2]],"method":"ls","source_channels":[{"name":"A","label":"A","range":1000.}]})).unwrap();
    let mut c = config();
    c["sources"][0]["selection"] = json!({"kind":"control","sample_id":id});
    c["members"][0]["sample_id"] = json!(id);
    c["backgrounds"] = json!([]);
    c["control_materials"] = json!({id:"cells"});
    c["local_library"][0]["entry"]["material"] = json!("cells");
    let view = s.dispatch("configure_spectral_specimen", c).unwrap();
    let mut replacement = library("replacement", "cells", Some(vec![4., 5.]))["entry"].clone();
    replacement["id"] = json!("catalog-replacement");
    s.dispatch("save_spectral_library_entry", json!({"entry":replacement}))
        .unwrap();
    s.dispatch("replace_specimen_library",json!({"id":view["spectral_specimens"][0]["id"],"setup_id":"lib-beads","catalog_id":"catalog-replacement"})).unwrap();
    assert_eq!(
        s.spectral_specimens[0].config.local_library[0].setup_id,
        "lib-beads"
    );
    assert_eq!(
        s.samples[0]
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background
            .as_ref()
            .unwrap()
            .detector_values,
        vec![4., 5.]
    );
}
