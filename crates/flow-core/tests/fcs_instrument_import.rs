use flow_core::{fcs, model::Dataset, session::Session};
use serde_json::{json, Value};

fn data(kind: &str) -> Dataset {
    let bytes: &[u8] = match kind {
        "a10" => include_bytes!("../../../fixtures/instrument/instrument-fcs-a10.fcs"),
        "a10-gain" => include_bytes!("../../../fixtures/instrument/instrument-fcs-a10-gain.fcs"),
        "a10-old" => include_bytes!("../../../fixtures/instrument/instrument-fcs-a10-old.fcs"),
        "quanteon" => include_bytes!("../../../fixtures/instrument/instrument-fcs-quanteon.fcs"),
        "legacy" => include_bytes!("../../../fixtures/instrument/instrument-fcs-legacy.fcs"),
        _ => panic!("unknown fixture"),
    };
    fcs::parse_fcs(bytes, kind).unwrap()
}
fn import(s: &mut Session, d: &Dataset) -> String {
    let bytes = fcs::write_fcs(d, None).unwrap();
    let decoded = fcs::parse_fcs(&bytes, &d.name).unwrap();
    s.import_fcs(&d.name, &bytes).unwrap();
    let a = s.active().unwrap();
    assert!(
        a.fcs_spectral_basis.is_some(),
        "{:?}",
        a.fcs_compensation_import
    );
    assert!(
        serde_json::to_value(&a.original).unwrap() == serde_json::to_value(decoded).unwrap(),
        "import must preserve its actual FCS source, including regenerated storage offsets"
    );
    a.id.clone()
}
fn value(s: &Session, name: &str) -> f32 {
    let d = s.active().unwrap().data();
    d.columns[d.channels.iter().position(|c| c.name == name).unwrap()][0]
}
fn cal(s: &Session) -> Value {
    serde_json::to_value(&s.active().unwrap().acquisition_calibration).unwrap()
}
fn frozen(s: &Session) -> Value {
    s.active()
        .unwrap()
        .compensation_palette
        .as_ref()
        .unwrap()
        .frozen
        .as_ref()
        .unwrap()
        .calibration
        .clone()
}
fn laser_reference(d: &mut Dataset, power: f64) {
    let source = d.metadata.get_mut("#NCSpectraInfo").unwrap();
    *source = source.replace(
        "LaserPowers,\r\n",
        &format!("LaserPowers,1\r\nnm488\r\n{power}\r\n"),
    );
}
fn near(actual: f32, expected: f32) {
    assert!((actual - expected).abs() < 1e-4, "{actual} != {expected}");
}

#[test]
fn five_native_instrument_paths_restore_gains_and_keep_original_values() {
    for (kind, expected, mode) in [
        ("a10", [600., 502., 400.], "linear"),
        ("a10-gain", [600., 502., 400.], "linear"),
        ("a10-old", [500., 600., 300.], "nonlinear"),
        ("quanteon", [500., 600., 300.], "nonlinear"),
        ("legacy", [650., 701., 800.], "nonlinear"),
    ] {
        let d = data(kind);
        let mut s = Session::default();
        import(&mut s, &d);
        for (name, v) in [
            ("FITC-H", 10.),
            ("PE-H", 20.),
            ("FITC-A", 30.),
            ("PE-A", 50.),
        ] {
            near(value(&s, name), v);
        }
        assert_eq!(s.active().unwrap().original.columns, d.columns);
        let acquisition = cal(&s);
        assert_eq!(acquisition["gain_mode"], mode);
        for (i, gain) in expected.iter().enumerate() {
            for pulse in ["H", "A"] {
                assert_eq!(acquisition["gains"][format!("BL{}-{pulse}", i + 1)], *gain);
            }
        }
        assert_eq!(
            acquisition["laser_powers"].is_null(),
            kind == "legacy" || kind == "quanteon"
        );
        let saved = s.export_project().unwrap();
        let project: Value = serde_json::from_str(&saved).unwrap();
        assert_eq!(project["version"], 61);
        let mut reopened = Session::default();
        reopened.import_project(&saved).unwrap();
        assert_eq!(reopened.export_project().unwrap(), saved);
    }
}

#[test]
fn explicit_gain_requires_voltage_carrier_and_native_configuration() {
    let mut d = data("a10-gain");
    for i in [1, 4] {
        d.metadata.remove(&format!("$P{i}V"));
    }
    let mut s = Session::default();
    import(&mut s, &d);
    assert_eq!(cal(&s)["gains"]["BL1-H"], 600.);
    let mut d = data("a10-gain");
    d.metadata.remove("#NCFLConfig");
    let mut s = Session::default();
    import(&mut s, &d);
    assert_eq!(cal(&s)["gains"]["BL1-H"], 1.);
}

#[test]
fn extra_unmapped_fluorescence_is_reported_without_silent_crop() {
    let mut d = data("legacy");
    // VL2 and BL1 map to physical PMT1; a later parameter is not a spectral solve input.
    d.channels[7].name = "VL2-W".into();
    d.metadata.insert("$P8N".into(), "VL2-W".into());
    d.metadata.insert("#NCP7C".into(), "9".into());
    d.metadata.insert("$P8V".into(), "0.9".into());
    let wire = flow_core::fcs_spectral_wire::decode(&d.metadata)
        .unwrap()
        .unwrap();
    // The full importer rejects unmapped fluorescence channels. Direct unit
    // acquisition tests cover the fanout; this integration verifies no silent crop.
    assert!(wire.spectra.is_some());
    let mut s = Session::default();
    s.import_fcs("extra", &fcs::write_fcs(&d, None).unwrap())
        .unwrap();
    assert!(s.active().unwrap().fcs_spectral_basis.is_none());
    assert_eq!(s.active().unwrap().original.columns, d.columns);
}

#[test]
fn known_laser_change_clears_outputs_without_replacing_source_with_zero() {
    let mut d = data("a10");
    laser_reference(&mut d, 80.);
    let mut s = Session::default();
    import(&mut s, &d);
    assert_eq!(frozen(&s)["references_invalidated"], true);
    let sample = s.active().unwrap();
    assert_eq!(sample.data().unavailable_channels.len(), 4);
    assert!(sample
        .compensation_state
        .as_ref()
        .unwrap()
        .source_channels
        .as_ref()
        .unwrap()
        .is_empty());
    assert_eq!(sample.original.columns, d.columns);
    assert!(s.export_events("csv", false).is_err());
    assert!(s.export_raw_events("fcs", false).is_ok());
    let saved = s.export_project().unwrap();
    let mut r = Session::default();
    r.import_project(&saved).unwrap();
    assert_eq!(r.export_project().unwrap(), saved);
}

#[test]
fn missing_removed_and_percentage_only_laser_states_have_distinct_meanings() {
    // Empty TEXT values cannot round-trip through this FCS codec; the native
    // acquisition unit test separately exercises present-empty metadata.
    for (table, invalidated) in [
        (None, true),
        (Some("ID,MaxPower,PowerPercentage\r\n488nm,200,0.4"), false),
        (
            Some("ID,MaxPower,PowerPercentage\r\n488nm,100,0.8000005"),
            false,
        ),
        (Some("ID,MaxPower,PowerPercentage\r\n488nm,100,0.81"), true),
    ] {
        let mut d = data("a10");
        laser_reference(&mut d, 80.);
        if let Some(text) = table {
            d.metadata
                .insert("#NCLaserPowerSettings".into(), text.into());
        }
        let mut s = Session::default();
        import(&mut s, &d);
        assert_eq!(
            frozen(&s)
                .get("references_invalidated")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            invalidated,
            "table={table:?}"
        );
    }
    let mut d = data("a10");
    laser_reference(&mut d, 80.);
    d.metadata.insert(
        "#NCLaserPowerSettings".into(),
        "ID,MaxPower,PowerPercentage\r\n488nm,80,1".into(),
    );
    d.metadata
        .insert("#NCUncheckedLaser".into(), "nm488".into());
    let mut s = Session::default();
    import(&mut s, &d);
    assert!(!frozen(&s)["references_invalidated"]
        .as_bool()
        .unwrap_or(false));
}

#[test]
fn gain_mode_change_invalidates_and_copy_does_not_resurrect_archived_reference() {
    let mut s = Session::default();
    let source = import(&mut s, &data("a10"));
    let target = import(&mut s, &data("quanteon"));
    s.dispatch(
        "share_compensation",
        json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":"all"}),
    )
    .unwrap();
    assert_eq!(frozen(&s)["references_invalidated"], true);
    assert_eq!(s.active().unwrap().data().unavailable_channels.len(), 4);
    let matching = import(&mut s, &data("a10-gain"));
    s.dispatch(
        "share_compensation",
        json!({"source_id":target,"target_ids":[matching],"mode":"copy","scope":"all"}),
    )
    .unwrap();
    assert_eq!(frozen(&s)["references_invalidated"], true);
    assert_eq!(s.active().unwrap().data().unavailable_channels.len(), 4);
}

#[test]
fn inspect_command_is_pure_and_new_contract_cannot_be_downgraded() {
    let mut s = Session::default();
    let id = import(&mut s, &data("a10"));
    let saved = s.export_project().unwrap();
    let info = s
        .dispatch("inspect_fcs_instrument", json!({"sample_id":id}))
        .unwrap();
    assert_eq!(info["inspection"]["status"], "decoded");
    assert_eq!(info["inspection"]["model_applied"], false);
    assert_eq!(s.export_project().unwrap(), saved);
    let mut project: Value = serde_json::from_str(&saved).unwrap();
    // Isolate the historical v50 spectral contract from the independently
    // introduced v61 acquisition carrier (covered by fcs_native_recipient).
    project["session"]["samples"][0]
        .as_object_mut()
        .unwrap()
        .remove("native_acquisition");
    project["version"] = json!(49);
    assert!(s
        .import_project(&project.to_string())
        .unwrap_err()
        .contains("version 50"));
    assert_eq!(s.export_project().unwrap(), saved);
}

#[test]
fn historical_schema49_calibration_reopens_without_implicit_upgrade() {
    let mut s = Session::default();
    import(&mut s, &data("a10"));
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    project["session"]["samples"][0]
        .as_object_mut()
        .unwrap()
        .remove("native_acquisition");
    // v1 had no invalidation flag or version field. A compatible equal-gain
    // record must retain its historical contract until a new copy operation.
    project["version"] = json!(49);
    let context = project["session"]["samples"][0]["compensation_palette"]["frozen"]["calibration"]
        .as_object_mut()
        .unwrap();
    context.remove("version");
    context.remove("references_invalidated");
    let mut reopened = Session::default();
    reopened.import_project(&project.to_string()).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&reopened.export_project().unwrap()).unwrap(),
        project
    );
    near(value(&reopened, "FITC-H"), 10.);
}

#[test]
fn invalidation_cannot_be_erased_from_a_conflicting_saved_contract() {
    let mut d = data("a10");
    laser_reference(&mut d, 80.);
    let mut s = Session::default();
    import(&mut s, &d);
    let saved = s.export_project().unwrap();
    let mut project: Value = serde_json::from_str(&saved).unwrap();
    project["session"]["samples"][0]["compensation_palette"]["frozen"]["calibration"]
        ["references_invalidated"] = json!(false);
    assert!(s.import_project(&project.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), saved);
}
