//! Family-specific background policy is an explicit extension, with scalar independent oracles.
use flow_core::{
    model::{Channel, Dataset},
    session::Session,
    spectral_library::{Calibration, LibraryEntry},
};
use serde_json::{json, Value};
const NAMES: [&str; 4] = ["D1-H", "D1-A", "D2-H", "D2-A"];
fn cal(g: [f64; 2], h: Option<[f64; 2]>, a: Option<[f64; 2]>) -> Value {
    let mut qc = serde_json::Map::new();
    for (family, values) in [("H", h), ("A", a)] {
        if let Some(values) = values {
            for i in 0..2 {
                qc.insert(format!("D{}-{family}", i + 1), json!(values[i]));
            }
        }
    }
    json!({"instrument_type":"mock","laser_powers":{"blue":10.},"gain_mode":"linear",
        "gains":{"D1-H":g[0],"D1-A":g[0],"D2-H":g[1],"D2-A":g[1]},
        "qc_gains":if qc.is_empty(){Value::Null}else{Value::Object(qc)}})
}
fn library() -> Value {
    json!({"id":"bg","revision":1,"title":"Background","role":"unstained","material":"cells",
        "detectors":NAMES,"spectra":[],"background":[10.,20.,30.,40.],
        "background_use_qc_gain":true,"background_qc_families":["height"],
        "calibration":cal([100.,200.],Some([1.,2.]),None)})
}
fn close(a: f64, b: f64) {
    assert!(
        a.is_finite() && b.is_finite() && (a - b).abs() < 1e-5,
        "{a} != {b}"
    );
}
fn background(s: &Session, target: &str) -> Vec<f64> {
    s.samples
        .iter()
        .find(|s| s.id == target)
        .unwrap()
        .compensation_state
        .as_ref()
        .unwrap()
        .spectral_background
        .as_ref()
        .unwrap()
        .detector_values
        .clone()
}
#[test]
fn library_override_height_only_uses_partial_maps_and_legacy_bool_retains_complete_coverage() {
    let v = library();
    let entry: LibraryEntry = serde_json::from_value(v.clone()).unwrap();
    let target: Calibration =
        serde_json::from_value(cal([300., 600.], Some([4., 1.]), None)).unwrap();
    let a = entry
        .adapt(&NAMES.map(str::to_owned), Some(&target))
        .unwrap();
    assert_eq!(a.background, Some(vec![120., 60., 45., 120.]));
    assert_eq!(
        serde_json::to_value(&entry).unwrap()["background"],
        v["background"]
    );
    assert_eq!(
        entry
            .adapt(&["D1-A".into(), "D2-A".into()], Some(&target))
            .unwrap()
            .background,
        Some(vec![60., 120.])
    );
    let mut legacy = v.clone();
    legacy
        .as_object_mut()
        .unwrap()
        .remove("background_qc_families");
    let legacy: LibraryEntry = serde_json::from_value(legacy).unwrap();
    assert!(legacy
        .adapt(&NAMES.map(str::to_owned), Some(&target))
        .unwrap_err()
        .contains("complete named detector coverage"));
    let mut absent = serde_json::to_value(&legacy).unwrap();
    absent["calibration"]["qc_gains"] = Value::Null;
    let absent: LibraryEntry = serde_json::from_value(absent).unwrap();
    let no_qc: Calibration = serde_json::from_value(cal([300., 600.], None, None)).unwrap();
    let adapted = absent
        .adapt(&NAMES.map(str::to_owned), Some(&no_qc))
        .unwrap();
    assert_eq!(adapted.background, Some(vec![30., 60., 90., 120.]));
    assert!(adapted
        .diagnostics
        .iter()
        .any(|d| d.contains("QC calibration unavailable")));
    let mut disabled = v;
    disabled["background_qc_families"] = json!([]);
    disabled["calibration"]["qc_gains"] = Value::Null;
    let entry: LibraryEntry = serde_json::from_value(disabled).unwrap();
    let target: Calibration = serde_json::from_value(cal([300., 600.], None, None)).unwrap();
    assert_eq!(
        entry
            .adapt(&NAMES.map(str::to_owned), Some(&target))
            .unwrap()
            .background,
        Some(vec![30., 60., 90., 120.])
    );
}
#[test]
fn explicit_library_missing_qc_nonlinear_duplicate_and_wrong_family_reject_without_fallback() {
    let entry: LibraryEntry = serde_json::from_value(library()).unwrap();
    let absent: Calibration =
        serde_json::from_value(cal([300., 600.], None, Some([1., 1.]))).unwrap();
    assert!(entry
        .adapt(&NAMES.map(str::to_owned), Some(&absent))
        .unwrap_err()
        .contains("Explicit background QC"));
    let mut nonlinear = library();
    nonlinear["calibration"]["gain_mode"] = json!("nonlinear");
    let mut target = cal([300., 600.], Some([4., 1.]), None);
    target["gain_mode"] = json!("nonlinear");
    let target: Calibration = serde_json::from_value(target).unwrap();
    assert!(serde_json::from_value::<LibraryEntry>(nonlinear)
        .unwrap()
        .adapt(&NAMES.map(str::to_owned), Some(&target))
        .is_err());
    let mut duplicate = library();
    duplicate["background_qc_families"] = json!(["height", "height"]);
    assert!(serde_json::from_value::<LibraryEntry>(duplicate)
        .unwrap()
        .validate()
        .is_err());
    let mut wrong = library();
    wrong["detectors"] = json!(["D1-A", "D2-A"]);
    wrong["background"] = json!([20., 40.]);
    assert!(serde_json::from_value::<LibraryEntry>(wrong)
        .unwrap()
        .validate()
        .is_err());
    let mut unsuffixed = library();
    unsuffixed["detectors"] = json!(["D1", "D2", "D3", "D4"]);
    assert!(serde_json::from_value::<LibraryEntry>(unsuffixed)
        .unwrap()
        .validate()
        .is_err());
    let mut unknown = library();
    unknown["background_qc_families"] = json!(["width"]);
    assert!(serde_json::from_value::<LibraryEntry>(unknown).is_err());
}
fn dataset(name: &str, values: [f32; 4]) -> Dataset {
    Dataset {
        name: name.into(),
        channels: NAMES
            .iter()
            .map(|n| Channel {
                name: (*n).into(),
                label: (*n).into(),
                range: 10000.,
            })
            .collect(),
        columns: values.iter().map(|v| vec![*v; 8]).collect(),
        unavailable_channels: Default::default(),
        metadata: Default::default(),
    }
}
fn setup(library_background: bool) -> (Session, Value, String, String) {
    let mut s = Session::default();
    s.add_dataset(dataset("Donor", [10., 20., 30., 40.]))
        .unwrap();
    let donor = s.active_id.clone().unwrap();
    s.dispatch("compensate",json!({"channels":[0,1,2,3],"matrix":[[1.,0.],[0.,0.25],[0.5,0.],[0.,1.]],"method":"ls",
        "source_channels":[{"name":"X-H","label":"X-H","range":10000.},{"name":"X-A","label":"X-A","range":10000.}],
        "spectral_bases":[{"basis":"height","detector_indices":[0,2],"source_indices":[0]},{"basis":"area","detector_indices":[1,3],"source_indices":[1]}]})).unwrap();
    s.add_dataset(dataset("Raw background", [10., 20., 30., 40.]))
        .unwrap();
    let bg = s.active_id.clone().unwrap();
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":1,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":plot,"name":"Background","shape":{"type":"range","min":0.,"max":1000.}}),
    )
    .unwrap();
    let gate = s.active().unwrap().gates[0].id.clone();
    s.add_dataset(dataset("Recipient", [150., 80., 65., 145.]))
        .unwrap();
    let target = s.active_id.clone().unwrap();
    let owner = if library_background {
        json!({"kind":"library","setup_id":"background"})
    } else {
        json!({"kind":"sample","sample_id":bg})
    };
    let c = json!({"paired":true,"name":"Family background QC","detectors":NAMES,
        "sources":[{"source_name":"X-H","role":"dye","selection":{"kind":"control","sample_id":donor}},{"source_name":"X-A","role":"dye","selection":{"kind":"control","sample_id":donor}}],
        "members":[{"sample_id":donor,"own_sources":["X-H","X-A"]},{"sample_id":target,"active_unstained_owner":owner}],
        "backgrounds":[{"sample_id":bg,"gate_id":gate}],"local_library":if library_background {json!([{"setup_id":"background","entry":library()}])}else{json!([])},
        "solver":{"method":"ls"},"target_calibration":cal([200.,400.],Some([3.,4.]),None),
        "calibration_workflow":{"samples":{donor:cal([100.,200.],None,None),bg.clone():cal([100.,200.],Some([1.,2.]),None),target.clone():cal([300.,600.],Some([4.,1.]),None)},
            "qc_sources":{},"qc_backgrounds":[bg.clone()],"qc_background_families":{bg.clone():["height"]}}});
    (s, c, target, bg)
}
fn configure(s: &mut Session, c: &mut Value) {
    let v = s
        .dispatch("configure_spectral_specimen", c.clone())
        .unwrap();
    *c = v["spectral_specimens"][0]["config"].clone();
    c["id"] = v["spectral_specimens"][0]["id"].clone();
}
fn original(s: &Session) -> Value {
    json!(s.samples.iter().map(|s| &s.original).collect::<Vec<_>>())
}
fn choose(c: &mut Value, bg: &str, families: Value) {
    c["calibration_workflow"]["qc_background_families"][bg] = families.clone();
    if let Some(l) = c["local_library"].as_array_mut().unwrap().first_mut() {
        l["entry"]["background_qc_families"] = families;
    }
}
#[test]
fn raw_and_library_two_stage_height_qc_area_plain_have_independent_expected_background_and_outputs()
{
    for is_library in [false, true] {
        let (mut s, mut c, target, _) = setup(is_library);
        let raw = original(&s);
        let canonical = s.samples[0].compensation_state.clone();
        configure(&mut s, &mut c);
        assert_eq!(background(&s, &target), vec![120., 60., 45., 120.]);
        let sample = s.samples.iter().find(|s| s.id == target).unwrap();
        close(sample.data().columns[4][0] as f64, 152.);
        close(sample.data().columns[5][0] as f64, 120. + 30. / 1.0625);
        assert_eq!(
            s.samples[0].spectral_control.as_ref().unwrap().source_model,
            canonical
        );
        let model = sample.compensation_state.clone();
        s.dispatch("refresh_spectral_specimen", json!({"id":c["id"]}))
            .unwrap();
        assert_eq!(
            s.samples
                .iter()
                .find(|s| s.id == target)
                .unwrap()
                .compensation_state,
            model
        );
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        assert_eq!(background(&reopened, &target), vec![120., 60., 45., 120.]);
        assert_eq!(original(&reopened), raw);
    }
}
#[test]
fn swapping_family_or_explicit_off_changes_only_selected_qc_and_preserves_manual_history() {
    for is_library in [false, true] {
        let (mut s, mut c, target, bg) = setup(is_library);
        configure(&mut s, &mut c);
        let raw = original(&s);
        c["members"][1]["auto_update"] = json!(false);
        configure(&mut s, &mut c);
        choose(&mut c, &bg, json!(["area"]));
        c["target_calibration"]["qc_gains"] = json!({"D1-A":3.,"D2-A":4.});
        c["calibration_workflow"]["samples"][&target]["qc_gains"] = json!({"D1-A":2.,"D2-A":1.});
        c["calibration_workflow"]["samples"][&bg]["qc_gains"] = json!({"D1-A":1.,"D2-A":4.});
        if is_library {
            c["local_library"][0]["entry"]["calibration"]["qc_gains"] =
                c["calibration_workflow"]["samples"][&bg]["qc_gains"].clone();
        }
        configure(&mut s, &mut c);
        assert_eq!(background(&s, &target), vec![120., 60., 45., 120.]);
        assert!(
            s.samples
                .iter()
                .find(|s| s.id == target)
                .unwrap()
                .spectral_control
                .as_ref()
                .unwrap()
                .needs_update
        );
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        assert_eq!(background(&reopened, &target), vec![120., 60., 45., 120.]);
        reopened
            .dispatch("refresh_spectral_specimen", json!({"id":c["id"]}))
            .unwrap();
        assert_eq!(background(&reopened, &target), vec![30., 120., 90., 30.]);
        reopened.dispatch("undo_compensation", json!({})).unwrap();
        assert_eq!(background(&reopened, &target), vec![120., 60., 45., 120.]);
        reopened.dispatch("redo_compensation", json!({})).unwrap();
        assert_eq!(background(&reopened, &target), vec![30., 120., 90., 30.]);
        choose(&mut c, &bg, json!([]));
        c["target_calibration"]["qc_gains"] = Value::Null;
        for value in c["calibration_workflow"]["samples"]
            .as_object_mut()
            .unwrap()
            .values_mut()
        {
            value["qc_gains"] = Value::Null;
        }
        if is_library {
            c["local_library"][0]["entry"]["calibration"]["qc_gains"] = Value::Null;
        }
        configure(&mut reopened, &mut c);
        reopened
            .dispatch("refresh_spectral_specimen", json!({"id":c["id"]}))
            .unwrap();
        assert_eq!(background(&reopened, &target), vec![30., 60., 90., 120.]);
        assert_eq!(original(&reopened), raw);
    }
}
#[test]
fn missing_enabled_stage_qc_and_invalid_policy_are_atomic_and_project_downgrades_reject() {
    for is_library in [false, true] {
        let (mut s, mut c, target, bg) = setup(is_library);
        c["residual_sparse_publication"] = json!(false);
        configure(&mut s, &mut c);
        let saved = s.export_project().unwrap();
        for stage in 0..3 {
            let mut bad = c.clone();
            let calibration = match stage {
                0 if is_library => &mut bad["local_library"][0]["entry"]["calibration"],
                0 => &mut bad["calibration_workflow"]["samples"][&bg],
                1 => &mut bad["target_calibration"],
                _ => &mut bad["calibration_workflow"]["samples"][&target],
            };
            calibration["qc_gains"]
                .as_object_mut()
                .unwrap()
                .remove("D2-H");
            assert!(s.dispatch("configure_spectral_specimen", bad).is_err());
            assert_eq!(s.export_project().unwrap(), saved);
        }
        for policy in [json!(["height", "height"]), json!(["width"])] {
            let mut bad = c.clone();
            choose(&mut bad, &bg, policy);
            assert!(s.dispatch("configure_spectral_specimen", bad).is_err());
            assert_eq!(s.export_project().unwrap(), saved);
        }
        let mut bad = c.clone();
        bad["calibration_workflow"]["qc_background_families"]["unknown-sample"] = json!([]);
        assert!(s.dispatch("configure_spectral_specimen", bad).is_err());
        assert_eq!(s.export_project().unwrap(), saved);
        let p: Value = serde_json::from_str(&saved).unwrap();
        assert_eq!(p["version"], 14);
        for version in [10, 11, 12] {
            let mut older = p.clone();
            older["version"] = json!(version);
            assert!(s
                .import_project(&older.to_string())
                .unwrap_err()
                .contains("project version 13"));
            assert_eq!(s.export_project().unwrap(), saved);
        }
    }
}

#[test]
fn family_override_works_in_explicit_single_family_mode_and_legacy_workflow_remains_strict() {
    let (mut s, mut c, target, bg) = setup(false);
    s.dispatch("select_sample", json!({"id":c["members"][0]["sample_id"]}))
        .unwrap();
    s.dispatch(
        "compensate",
        json!({"channels":[0,2],"matrix":[[1.],[0.5]],"method":"ls",
        "source_channels":[{"name":"X-H","label":"X-H","range":10000.}]}),
    )
    .unwrap();
    c["paired"] = json!(false);
    c["detectors"] = json!(["D1-H", "D2-H"]);
    c["sources"].as_array_mut().unwrap().truncate(1);
    c["members"][0]["own_sources"] = json!(["X-H"]);
    configure(&mut s, &mut c);
    assert_eq!(background(&s, &target), vec![120., 45.]);
    close(
        s.samples
            .iter()
            .find(|s| s.id == target)
            .unwrap()
            .data()
            .columns[4][0] as f64,
        152.,
    );
    let before = s.export_project().unwrap();
    choose(&mut c, &bg, json!(["area"]));
    assert!(s.dispatch("configure_spectral_specimen", c).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    let (mut legacy, mut cfg, _, _) = setup(false);
    cfg["calibration_workflow"]["qc_background_families"] = json!({});
    let before = legacy.export_project().unwrap();
    assert!(legacy.dispatch("configure_spectral_specimen", cfg).is_err());
    assert_eq!(legacy.export_project().unwrap(), before);
}

#[test]
fn active_af_suppresses_only_its_background_qc_requirements_and_source_qc_is_still_strict() {
    for is_library in [false, true] {
        let (mut s, mut c, target, bg) = setup(is_library);
        c["target_calibration"]["qc_gains"] = Value::Null;
        for record in c["calibration_workflow"]["samples"]
            .as_object_mut()
            .unwrap()
            .values_mut()
        {
            record["qc_gains"] = Value::Null;
        }
        c["sources"][0]["role"] = json!("af");
        c["sources"][0]["unstained_owner"] = c["members"][1]["active_unstained_owner"].clone();
        if is_library {
            c["sources"][0]["selection"] = json!({"kind":"library","setup_id":"background"});
            c["local_library"][0]["entry"]["calibration"]["qc_gains"] = Value::Null;
            c["local_library"][0]["entry"]["spectra"] = json!([{"source":{"name":"X-H","label":"AF height","range":10000.},
                "values":[1.,0.,0.5,0.],"normalization":"peak","use_qc_gain":false}]);
        }
        let originals = original(&s);
        if is_library {
            let preview = s.dispatch("preview_specimen_choices", c.clone()).unwrap();
            let control = preview["sources"][0]["candidates"]
                .as_array()
                .unwrap()
                .iter()
                .find(|v| v["selection"]["kind"] == "control")
                .unwrap();
            assert!(control["reason"].is_null(), "{preview}");
            close(control["score"].as_f64().unwrap(), 1.);
        }
        configure(&mut s, &mut c);
        assert_eq!(background(&s, &target), vec![0., 60., 0., 120.]);
        assert_eq!(original(&s), originals);
        let before = s.export_project().unwrap();
        if is_library {
            for incompatibility in 0..3 {
                let mut bad = c.clone();
                let entry = &mut bad["local_library"][0]["entry"];
                match incompatibility {
                    0 => entry["calibration"]["laser_powers"]["blue"] = json!(11.),
                    1 => entry["calibration"]["gain_mode"] = json!("nonlinear"),
                    _ => entry["detectors"][2] = json!("missing-H"),
                }
                assert!(s.dispatch("configure_spectral_specimen", bad).is_err());
                assert_eq!(s.export_project().unwrap(), before);
            }
            c["local_library"][0]["entry"]["spectra"][0]["use_qc_gain"] = json!(true);
        } else {
            let donor = c["members"][0]["sample_id"].as_str().unwrap().to_owned();
            c["calibration_workflow"]["qc_sources"][donor] = json!(["X-H"]);
        }
        assert!(s.dispatch("configure_spectral_specimen", c).is_err());
        assert_eq!(s.export_project().unwrap(), before);
        assert!(!bg.is_empty());
    }
}

#[test]
fn explicit_off_and_nested_catalog_or_history_cannot_hide_in_old_project_envelopes() {
    let (mut s, mut c, _, bg) = setup(true);
    c["residual_sparse_publication"] = json!(false);
    choose(&mut c, &bg, json!([]));
    configure(&mut s, &mut c);
    let before = s.export_project().unwrap();
    let base: Value = serde_json::from_str(&before).unwrap();
    fn remove_family_fields(v: &mut Value) {
        match v {
            Value::Object(map) => {
                map.remove("background_qc_families");
                map.remove("qc_background_families");
                for v in map.values_mut() {
                    remove_family_fields(v);
                }
            }
            Value::Array(values) => {
                for v in values {
                    remove_family_fields(v);
                }
            }
            _ => {}
        }
    }
    for (field, value) in [
        ("background_qc_families", json!([])),
        ("qc_background_families", json!({"background":[]})),
    ] {
        for location in [
            "spectral_library",
            "compensation_history",
            "compensation_future",
        ] {
            let mut p = base.clone();
            remove_family_fields(&mut p);
            p["version"] = json!(12);
            p["session"][location] = json!([{field:value}]);
            assert!(s
                .import_project(&p.to_string())
                .unwrap_err()
                .contains("project version 13"));
            assert_eq!(s.export_project().unwrap(), before);
        }
    }
}
