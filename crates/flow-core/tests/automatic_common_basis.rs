//! Independent setup-order/QC provenance and staged numeric oracles.
//! Expected coefficients use scalar gain ratios, never the production adapter.
use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

const DETECTORS: [&str; 2] = ["D0-A", "D1-A"];

fn calibration(g0: f64, g1: f64) -> Value {
    json!({"instrument_type":"basis-test","laser_powers":{"blue":10.},
        "gain_mode":"linear","gains":{"D0-A":g0,"D1-A":g1}})
}
fn data(name: &str, extra: bool, events: usize) -> Dataset {
    let names = if extra {
        vec!["D0-A", "D1-A", "D2-A"]
    } else {
        DETECTORS.to_vec()
    };
    Dataset {
        name: name.into(),
        channels: names
            .iter()
            .map(|name| Channel {
                name: (*name).into(),
                label: (*name).into(),
                range: 10000.,
            })
            .collect(),
        columns: names
            .iter()
            .enumerate()
            .map(|(i, _)| vec![[100., 30., 7.][i]; events])
            .collect(),
        unavailable_channels: Default::default(),
        metadata: Default::default(),
    }
}
fn row(id: &str) -> Value {
    json!({"kind":"sample","sample_id":id,"detectors":DETECTORS})
}
fn planned(id: &str, gains: [f64; 2]) -> Value {
    json!({"kind":"planned","id":id,"name":id,"detectors":DETECTORS,
        "calibration":calibration(gains[0],gains[1])})
}
fn library(id: &str, background: bool, cal: Value) -> Value {
    let spectra = if background {
        json!([])
    } else {
        json!([{"source":{"name":"A","label":"A","range":10000.},"values":[1.,0.2],
            "normalization":"fixed","normalization_detector":"D0-A","emission_detector":"D0-A"}])
    };
    json!({"setup_id":id,"entry":{"id":format!("entry-{id}"),"revision":1,"title":id,
        "role":if background {"unstained"} else {"dye"},"material":"cells","detectors":DETECTORS,
        "spectra":spectra,"background":if background {json!([10.,20.])} else {Value::Null},"calibration":cal}})
}
fn fixture() -> (Session, Value, Vec<String>) {
    let mut s = Session::default();
    let mut ids = vec![];
    // These base candidates are not members and contribute no fitted source.
    for (name, extra, events) in [
        ("First acquired", false, 0),
        ("QC candidate", true, 2),
        ("Recipient", false, 3),
    ] {
        s.add_dataset(data(name, extra, events)).unwrap();
        ids.push(s.active_id.clone().unwrap());
    }
    let mut second = calibration(200., 300.);
    second["gains"]["D2-A"] = json!(400.);
    let cfg = json!({"name":"Automatic basis contract","detectors":DETECTORS,
        "sources":[{"source_name":"A","role":"dye","selection":{"kind":"library","setup_id":"reference"}}],
        "members":[{"sample_id":ids[2],"own_sources":[],"auto_update":true}],"backgrounds":[],"solver":{"method":"ls"},
        "local_library":[library("reference",false,calibration(100.,100.)),library("basis",true,calibration(120.,140.)),library("qc",true,calibration(110.,130.))],
        "target_calibration":calibration(777.,888.),
        "calibration_workflow":{"samples":{ids[0].clone():calibration(100.,100.),ids[1].clone():second,ids[2].clone():calibration(100.,100.)},
            "automatic_basis":{"controls":[row(&ids[0]),row(&ids[1])],"libraries":["basis","qc"]}}});
    (s, cfg, ids)
}
fn preview(s: &mut Session, cfg: &Value) -> Value {
    let before = s.export_project().unwrap();
    let report = s
        .dispatch("preview_common_calibration", cfg.clone())
        .unwrap();
    assert_eq!(
        s.export_project().unwrap(),
        before,
        "Preview changed scientific state"
    );
    report
}
fn configure(s: &mut Session, cfg: &mut Value) -> Value {
    let view = s
        .dispatch("configure_spectral_specimen", cfg.clone())
        .unwrap();
    *cfg = view["spectral_specimens"][0]["config"].clone();
    cfg["id"] = view["spectral_specimens"][0]["id"].clone();
    view
}
fn raw_bits(s: &Session) -> Vec<Vec<Vec<u32>>> {
    s.samples
        .iter()
        .map(|s| {
            s.original
                .columns
                .iter()
                .map(|c| c.iter().map(|x| x.to_bits()).collect())
                .collect()
        })
        .collect()
}
fn coefficient(s: &Session) -> f64 {
    s.samples[2].compensation_state.as_ref().unwrap().matrix[1][0]
}

#[test]
fn loaded_zero_event_control_precedes_planned_and_unselected_library_in_setup_order() {
    let (mut s, mut cfg, ids) = fixture();
    cfg["calibration_workflow"]["automatic_basis"]["controls"] = json!([
        planned("planned-first", [500., 600.]),
        row(&ids[0]),
        row(&ids[1])
    ]);
    let r = preview(&mut s, &cfg);
    assert_eq!(r["error"], Value::Null);
    assert_eq!(r["base"], json!({"kind":"sample","sample_id":ids[0]}));
    assert_eq!(r["gains"], r["base"]);
    assert_eq!(r["lasers"], r["base"]);
    assert_eq!(r["calibration"]["gains"], calibration(100., 100.)["gains"]);
    let view = configure(&mut s, &mut cfg);
    assert_eq!(
        view["spectral_specimens"][0]["common_calibration"]["base"],
        r["base"]
    );
    let choices = s.dispatch("preview_specimen_choices", cfg.clone()).unwrap();
    assert_eq!(choices["common_calibration"]["base"], r["base"]);
    assert_eq!(
        cfg["target_calibration"]["gains"],
        calibration(777., 888.)["gains"],
        "Manual fallback must remain stored"
    );
    let expected = (100. + 0.2 * 30.) / 1.04;
    assert!((s.samples[2].data().columns[2][0] as f64 - expected).abs() < 1e-5);
    cfg["calibration_workflow"]["automatic_basis"]["controls"] =
        json!([row(&ids[1]), row(&ids[0])]);
    assert_eq!(
        preview(&mut s, &cfg)["base"],
        json!({"kind":"sample","sample_id":ids[1]})
    );
}

#[test]
fn planned_negative_gain_fallback_changes_only_gain_authority() {
    let (mut s, mut cfg, _) = fixture();
    let mut first = planned("planned", [-1., -1.]);
    first["calibration"]["gain_mode"] = json!("nonlinear");
    first["calibration"]["laser_powers"] = json!({"red":17.});
    cfg["local_library"][1]["entry"]["calibration"]["origin_gains"] =
        json!({"D0-A":80.,"D1-A":90.});
    cfg["calibration_workflow"]["automatic_basis"]["controls"] =
        json!([first, planned("later", [400., 500.])]);
    let r = preview(&mut s, &cfg);
    assert!(r["error"].is_null(), "{r}");
    assert_eq!(r["base"], json!({"kind":"planned","id":"planned"}));
    assert_eq!(r["lasers"], r["base"]);
    assert_eq!(r["gains"], json!({"kind":"library","setup_id":"basis"}));
    assert_eq!(r["calibration"]["gain_mode"], "nonlinear");
    assert_eq!(r["calibration"]["laser_powers"], json!({"red":17.}));
    assert_eq!(r["calibration"]["gains"], json!({"D0-A":120.,"D1-A":140.}));
    assert_eq!(
        r["calibration"]["origin_gains"],
        json!({"D0-A":80.,"D1-A":90.})
    );
    cfg["calibration_workflow"]["automatic_basis"]["controls"][0]["calibration"]["gains"] =
        json!({"D0-A":0.,"D1-A":100.});
    assert!(
        preview(&mut s, &cfg)["error"].is_string(),
        "Zero is invalid, not the negative-gain fallback"
    );
}

#[test]
fn library_only_order_uses_background_only_entries_and_separate_qc_library() {
    let (mut s, mut cfg, _) = fixture();
    cfg["calibration_workflow"]["automatic_basis"]["controls"] = json!([]);
    cfg["local_library"][2]["entry"]["calibration"]["qc_gains"] = json!({"D0-A":2.,"D1-A":3.});
    let r = preview(&mut s, &cfg);
    assert!(r["error"].is_null(), "{r}");
    assert_eq!(r["base"], json!({"kind":"library","setup_id":"basis"}));
    assert_eq!(r["qc"], json!({"kind":"library","setup_id":"qc"}));
    assert_eq!(r["qc_candidate"], Value::Null);
    assert_eq!(r["calibration"]["gains"], json!({"D0-A":120.,"D1-A":140.}));
    assert_eq!(r["calibration"]["qc_gains"], json!({"D0-A":2.,"D1-A":3.}));
    cfg["calibration_workflow"]["automatic_basis"]["libraries"] = json!(["qc", "basis"]);
    assert_eq!(
        preview(&mut s, &cfg)["base"],
        json!({"kind":"library","setup_id":"qc"})
    );
    cfg["calibration_workflow"]["automatic_basis"]["libraries"] = json!(["basis"]);
    assert!(
        preview(&mut s, &cfg)["qc"].is_null(),
        "Unselected library cannot supply QC"
    );
}

#[test]
fn real_qc_can_differ_from_base_but_incomplete_first_candidate_goes_straight_to_library() {
    let (mut s, mut cfg, ids) = fixture();
    cfg["calibration_workflow"]["samples"][&ids[1]]["qc_gains"] = json!({"D0-A":2.,"D1-A":4.});
    cfg["local_library"][2]["entry"]["calibration"]["qc_gains"] = json!({"D0-A":3.,"D1-A":5.});
    let r = preview(&mut s, &cfg);
    assert_eq!(r["base"], json!({"kind":"sample","sample_id":ids[0]}));
    assert_eq!(
        r["qc_candidate"],
        json!({"kind":"sample","sample_id":ids[1]})
    );
    assert_eq!(r["qc"], r["qc_candidate"]);
    cfg["calibration_workflow"]["samples"][&ids[0]]["qc_gains"] = json!({});
    let r = preview(&mut s, &cfg);
    assert_eq!(
        r["qc_candidate"],
        json!({"kind":"sample","sample_id":ids[0]})
    );
    assert_eq!(r["qc"], json!({"kind":"library","setup_id":"qc"}));
    assert_eq!(r["calibration"]["qc_gains"], json!({"D0-A":3.,"D1-A":5.}));
    assert!(!r["diagnostics"].as_array().unwrap().is_empty());
}

#[test]
fn qc_candidate_must_cover_its_own_extra_parameters_before_it_can_supply_base_subset() {
    let (mut s, mut cfg, ids) = fixture();
    cfg["calibration_workflow"]["automatic_basis"]["controls"][1]["detectors"] =
        json!(["D0-A", "D1-A", "D2-A"]);
    cfg["calibration_workflow"]["samples"][&ids[1]]["qc_gains"] = json!({"D0-A":2.,"D1-A":4.});
    cfg["local_library"][2]["entry"]["calibration"]["qc_gains"] = json!({"D0-A":3.,"D1-A":5.});
    let r = preview(&mut s, &cfg);
    assert_eq!(
        r["qc_candidate"],
        json!({"kind":"sample","sample_id":ids[1]})
    );
    assert_eq!(r["qc"], json!({"kind":"library","setup_id":"qc"}));
    cfg["calibration_workflow"]["samples"][&ids[1]]["qc_gains"]["D2-A"] = json!(9.);
    let r = preview(&mut s, &cfg);
    assert_eq!(r["qc"], r["qc_candidate"]);
    assert_eq!(r["calibration"]["qc_gains"], json!({"D0-A":2.,"D1-A":4.}));
}

#[test]
fn malformed_missing_and_incomplete_candidates_fail_atomically_without_using_explicit_fallback() {
    let (mut s, mut cfg, ids) = fixture();
    configure(&mut s, &mut cfg);
    let before = s.export_project().unwrap();
    let mut cases = vec![];
    let mut c = cfg.clone();
    c["calibration_workflow"]["automatic_basis"]["controls"] = json!([row(&ids[0]), row(&ids[0])]);
    cases.push(c);
    let mut c = cfg.clone();
    c["calibration_workflow"]["automatic_basis"]["controls"] = json!([row("missing")]);
    cases.push(c);
    let mut c = cfg.clone();
    c["calibration_workflow"]["automatic_basis"]["libraries"] = json!(["missing"]);
    cases.push(c);
    let mut c = cfg.clone();
    c["calibration_workflow"]["automatic_basis"] = json!({"controls":[],"libraries":[]});
    cases.push(c);
    let mut c = cfg.clone();
    c["calibration_workflow"]["samples"]
        .as_object_mut()
        .unwrap()
        .remove(&ids[0]);
    cases.push(c);
    let mut c = cfg.clone();
    c["calibration_workflow"]["samples"][&ids[0]]["laser_powers"] = json!({"blue":-1.});
    cases.push(c);
    let mut c = cfg.clone();
    c["calibration_workflow"]["samples"][&ids[0]]["gains"] = json!({"D0-A":100.});
    cases.push(c);
    let mut c = cfg.clone();
    c["calibration_workflow"]["automatic_basis"]["controls"][0]["detectors"] =
        json!(["D0-A", "absent"]);
    cases.push(c);
    for c in cases {
        assert!(preview(&mut s, &c)["error"].is_string(), "{c}");
        assert!(s.dispatch("configure_spectral_specimen", c).is_err());
        assert_eq!(s.export_project().unwrap(), before);
    }
}

fn staged_fixture(manual: bool) -> (Session, Value, Vec<String>) {
    let (s, mut cfg, ids) = fixture();
    cfg["calibration_workflow"]["samples"][&ids[0]] = calibration(100., 100. + 5e-8);
    cfg["calibration_workflow"]["samples"][&ids[1]] = calibration(100., 150.);
    cfg["calibration_workflow"]["samples"][&ids[2]] = calibration(100., 100. + 1.1e-7);
    cfg["members"][0]["auto_update"] = json!(!manual);
    (s, cfg, ids)
}

#[test]
fn selected_common_basis_changes_subthreshold_two_stage_result_not_just_reported_provenance() {
    let (mut s, mut cfg, ids) = staged_fixture(false);
    let raw = raw_bits(&s);
    configure(&mut s, &mut cfg);
    // Both individual absolute gain differences are <=1e-7, so neither stage scales.
    assert_eq!(coefficient(&s), 0.2);
    cfg["calibration_workflow"]["automatic_basis"]["controls"] =
        json!([row(&ids[1]), row(&ids[0])]);
    configure(&mut s, &mut cfg);
    // Via 150, each stage exceeds tolerance; D0 stays fixed, so normalization cancels.
    let expected = 0.2 * (100. + 1.1e-7) / 100.;
    assert!((coefficient(&s) - expected).abs() < 1e-15);
    assert!((coefficient(&s) - 0.2).abs() > 2e-10);
    assert_eq!(raw_bits(&s), raw);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(coefficient(&s), 0.2);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert!((coefficient(&s) - expected).abs() < 1e-15);
}

#[test]
fn manual_metadata_update_stages_current_basis_and_recomputes_pending_after_reload() {
    let (mut s, mut cfg, ids) = staged_fixture(true);
    let raw = raw_bits(&s);
    configure(&mut s, &mut cfg);
    s.dispatch("refresh_spectral_specimen", json!({"id":cfg["id"]}))
        .unwrap();
    assert_eq!(coefficient(&s), 0.2);
    cfg["calibration_workflow"]["samples"][&ids[0]] = calibration(100., 150.);
    configure(&mut s, &mut cfg);
    let target = &s.samples[2];
    assert_eq!(coefficient(&s), 0.2);
    assert!(target.spectral_control.as_ref().unwrap().needs_update);
    let expected = 0.2 * (100. + 1.1e-7) / 100.;
    assert!(
        (target
            .spectral_control
            .as_ref()
            .unwrap()
            .pending_model
            .as_ref()
            .unwrap()
            .matrix[1][0]
            - expected)
            .abs()
            < 1e-15
    );
    let saved = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(coefficient(&reopened), 0.2);
    assert!(
        reopened.samples[2]
            .spectral_control
            .as_ref()
            .unwrap()
            .needs_update
    );
    reopened
        .dispatch("refresh_spectral_specimen", json!({"id":cfg["id"]}))
        .unwrap();
    assert!((coefficient(&reopened) - expected).abs() < 1e-15);
    assert!(
        !reopened.samples[2]
            .spectral_control
            .as_ref()
            .unwrap()
            .needs_update
    );
    assert_eq!(raw_bits(&reopened), raw);
}

#[test]
fn automatic_restore_ignores_stale_target_and_working_cache_but_explicit_mode_keeps_fallback() {
    let (mut s, mut cfg, _) = staged_fixture(false);
    cfg["residual_sparse_publication"] = json!(false);
    configure(&mut s, &mut cfg);
    let raw = raw_bits(&s);
    let mut saved: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(saved["version"], 14);
    saved["session"]["spectral_specimens"][0]["config"]["target_calibration"] =
        calibration(100., 150.);
    saved["session"]["samples"][2]["working"]["column_bits"][2] = json!([0_u32, 0_u32, 0_u32]);
    let mut reopened = Session::default();
    reopened.import_project(&saved.to_string()).unwrap();
    assert_eq!(coefficient(&reopened), 0.2);
    assert_ne!(reopened.samples[2].data().columns[2], vec![0.; 3]);
    assert_eq!(raw_bits(&reopened), raw);
    saved["version"] = json!(13);
    assert!(Session::default()
        .import_project(&saved.to_string())
        .is_err());
    cfg["calibration_workflow"]["automatic_basis"] = Value::Null;
    let report = preview(&mut s, &cfg);
    assert_eq!(report["mode"], "explicit");
    assert_eq!(
        report["calibration"]["gains"],
        calibration(777., 888.)["gains"]
    );
    assert!(report["base"].is_null());
    configure(&mut s, &mut cfg);
    let expected = 0.2 * (100. + 1.1e-7) / 100.;
    assert!((coefficient(&s) - expected).abs() < 1e-15);
    let mut history_only: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert!(
        history_only["session"]["spectral_specimens"][0]["config"]["calibration_workflow"]
            ["automatic_basis"]
            .is_null()
    );
    // Undo stacks are session-local. Reject an old envelope even when a caller
    // supplies the newer policy only inside an otherwise ignored history field.
    history_only["session"]["compensation_history"] = json!([{
        "groups": saved["session"]["spectral_specimens"].clone()
    }]);
    history_only["version"] = json!(13);
    let error = Session::default()
        .import_project(&history_only.to_string())
        .unwrap_err();
    assert!(
        error.contains("version 14"),
        "Automatic history must not bypass schema guard: {error}"
    );
}

#[test]
fn library_preview_uses_resolved_basis_and_removal_advances_order_atomically() {
    let (mut s, mut cfg, _) = fixture();
    cfg["calibration_workflow"]["automatic_basis"]["controls"] = json!([]);
    configure(&mut s, &mut cfg);
    let raw = raw_bits(&s);
    let before = s.export_project().unwrap();
    let preview = s
        .dispatch(
            "preview_spectral_library",
            json!({"id":cfg["id"],"setup_id":"reference"}),
        )
        .unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(
        preview["target_calibration"]["gains"],
        calibration(120., 140.)["gains"]
    );
    assert!(
        (preview["spectra"][0]["values"][1].as_f64().unwrap() - 0.2 * 140. / 120.).abs() < 1e-14
    );
    let view = s
        .dispatch(
            "remove_specimen_library",
            json!({"id":cfg["id"],"setup_id":"basis"}),
        )
        .unwrap();
    assert_eq!(
        view["spectral_specimens"][0]["config"]["calibration_workflow"]["automatic_basis"]
            ["libraries"],
        json!(["qc"])
    );
    assert_eq!(
        view["spectral_specimens"][0]["common_calibration"]["base"],
        json!({"kind":"library","setup_id":"qc"})
    );
    let after = s.export_project().unwrap();
    assert!(s
        .dispatch(
            "remove_specimen_library",
            json!({"id":cfg["id"],"setup_id":"qc"})
        )
        .is_err());
    assert_eq!(
        s.export_project().unwrap(),
        after,
        "Removing the only basis must fail atomically"
    );
    s.dispatch("undo_compensation", json!({})).unwrap();
    let restored: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(
        restored["session"]["spectral_specimens"][0]["config"]["calibration_workflow"]
            ["automatic_basis"]["libraries"],
        json!(["basis", "qc"])
    );
    assert_eq!(raw_bits(&s), raw);
}
