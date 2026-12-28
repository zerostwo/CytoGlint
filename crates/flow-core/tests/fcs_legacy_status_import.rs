use flow_core::{fcs, model::Dataset, session::Session};
use serde_json::{json, Value};

fn fixture(target: bool) -> Dataset {
    fcs::parse_fcs(
        if target {
            include_bytes!("../../../fixtures/legacy-status/legacy-status-target.fcs")
        } else {
            include_bytes!("../../../fixtures/legacy-status/legacy-status-source.fcs")
        },
        if target { "target" } else { "source" },
    )
    .unwrap()
}
fn import(s: &mut Session, d: &Dataset) -> String {
    let bytes = fcs::write_fcs(d, None).unwrap();
    s.import_fcs(&d.name, &bytes).unwrap();
    let a = s.active().unwrap();
    assert!(
        a.fcs_spectral_basis.is_some(),
        "{:?}",
        a.fcs_compensation_import
    );
    assert_eq!(a.original.columns, d.columns);
    a.id.clone()
}
fn calibration(s: &Session) -> Value {
    serde_json::to_value(&s.active().unwrap().acquisition_calibration).unwrap()
}

#[test]
fn scalar_status_restores_defaults_without_voltage_or_snapshot() {
    let mut s = Session::default();
    let id = import(&mut s, &fixture(false));
    let gain = calibration(&s);
    assert_eq!(gain["gain_mode"], "nonlinear");
    assert!(gain["laser_powers"].is_null());
    for (name, value) in [("BL1-H", 650.), ("BL2-H", 701.), ("BL3-A", 800.)] {
        assert_eq!(gain["gains"][name], value);
    }
    let saved = s.export_project().unwrap();
    let info = s
        .dispatch("inspect_fcs_instrument", json!({"sample_id":id}))
        .unwrap();
    assert_eq!(info["inspection"]["source"]["kind"], "legacy_scalar_status");
    assert_eq!(
        info["inspection"]["instrument"]["lasers"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_eq!(s.export_project().unwrap(), saved);
    let mut r = Session::default();
    r.import_project(&saved).unwrap();
    assert_eq!(r.export_project().unwrap(), saved);
}

#[test]
fn nonlinear_recipient_copy_uses_status_gains_and_keeps_source_basis() {
    let mut s = Session::default();
    let source = import(&mut s, &fixture(false));
    let target = import(&mut s, &fixture(true));
    s.dispatch(
        "share_compensation",
        json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":"all"}),
    )
    .unwrap();
    let a = s.active().unwrap();
    assert_eq!(calibration(&s)["gains"]["BL1-H"], 750.);
    let model = a.compensation_state.as_ref().unwrap();
    let matrix = &model.matrix;
    let factor = 10_f64.powf((750. - 650.) / 500.);
    assert!((matrix[1][0] - 0.2 / factor).abs() < 1e-12);
    assert!((matrix[0][1] - 0.1 * factor).abs() < 1e-12);
    let original = &a.original.columns;
    let raw = fixture(true);
    assert_eq!(original, &raw.columns);
    let saved = s.export_project().unwrap();
    let mut r = Session::default();
    r.import_project(&saved).unwrap();
    assert_eq!(r.export_project().unwrap(), saved);
}

#[test]
fn invalid_snapshot_can_use_explicit_status_but_valid_snapshot_wins() {
    let mut d = fixture(false);
    d.metadata
        .insert("#NCCytometerInfo".into(), "malformed".into());
    let mut s = Session::default();
    let id = import(&mut s, &d);
    let info = s
        .dispatch("inspect_fcs_instrument", json!({"sample_id":id}))
        .unwrap();
    assert!(info["inspection"]["source"]["snapshot_error"].is_string());
    assert_eq!(calibration(&s)["gains"]["BL1-H"], 650.);
    let snapshot: Value = serde_json::from_str(include_str!(
        "../../../fixtures/instrument/instrument-a10-metadata.json"
    ))
    .unwrap();
    d.metadata.insert(
        "#NCCytometerInfo".into(),
        snapshot["#NCCytometerInfo"].as_str().unwrap().into(),
    );
    d.metadata.insert("#NCStatusPMT1".into(), "Infinity".into());
    let mut s = Session::default();
    let id = import(&mut s, &d);
    let info = s
        .dispatch("inspect_fcs_instrument", json!({"sample_id":id}))
        .unwrap();
    assert_eq!(
        info["inspection"]["source"]["kind"],
        "decoded_native_snapshot"
    );
    assert_eq!(calibration(&s)["gain_mode"], "linear");
}

#[test]
fn missing_detector_reports_unsupported_without_changing_raw_events() {
    let mut d = fixture(false);
    d.metadata
        .insert("#NCStatusPMT6".into(), "not reported".into());
    let mut s = Session::default();
    s.import_fcs(&d.name, &fcs::write_fcs(&d, None).unwrap())
        .unwrap();
    let a = s.active().unwrap();
    assert!(a.fcs_spectral_basis.is_none());
    assert_eq!(a.original.columns, d.columns);
    assert!(a
        .fcs_compensation_import
        .as_ref()
        .unwrap()
        .message
        .contains("unavailable"));
    assert!(s.export_raw_events("fcs", false).is_ok());
}

#[test]
fn nan_detector_is_present_but_cannot_fabricate_positive_acquisition_gains() {
    let mut d = fixture(false);
    d.metadata.insert("#NCStatusPMT1".into(), "NaN".into());
    let mut s = Session::default();
    import(&mut s, &d);
    assert!(calibration(&s)["gains"].is_null());
    assert_eq!(calibration(&s)["gain_mode"], "nonlinear");
    let saved = s.export_project().unwrap();
    let mut r = Session::default();
    r.import_project(&saved).unwrap();
    assert_eq!(r.export_project().unwrap(), saved);
}
