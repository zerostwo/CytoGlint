use flow_core::{
    fcs,
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;

fn source(scale: f32, reverse: bool) -> Dataset {
    let mut metadata: BTreeMap<String, String> = serde_json::from_str(include_str!(
        "../../../fixtures/fcs-raw-spectral-metadata.json"
    ))
    .unwrap();
    let mut names = vec!["BL1-H", "BL2-H", "BL3-H", "BL1-A", "BL2-A", "BL3-A"];
    let mut columns: Vec<Vec<f32>> = [17.5, 28., 13.5, 35., 56., 27.]
        .into_iter()
        .map(|v| vec![v * scale * 8., -v * scale * 8.])
        .collect();
    if reverse {
        names.reverse();
        columns.reverse();
    }
    names.extend(["Time", "FSC-A"]);
    columns.extend([vec![2., 3.], vec![42., -0.]]);
    for (i, name) in names.iter().enumerate() {
        metadata.insert(format!("$P{}N", i + 1), (*name).into());
        metadata.insert(format!("$P{}R", i + 1), "262144".into());
        metadata.insert(
            format!("#NCPostGainP{}G", i + 1),
            if i < 6 { "2" } else { "1" }.into(),
        );
        metadata.insert(
            format!("#NCP{}Scale", i + 1),
            if i < 6 { "4" } else { "1" }.into(),
        );
    }
    metadata.insert("$TIMESTEP".into(), "0.005".into());
    // The ordinary matrix carrier must never forward-remix this detector stage.
    metadata.insert("$SPILLOVER".into(), "2,BL1-H,BL2-H,1,0.5,0.25,1".into());
    Dataset {
        name: "raw spectral".into(),
        channels: names
            .into_iter()
            .map(|name| Channel {
                name: name.into(),
                label: String::new(),
                range: 262144.,
            })
            .collect(),
        columns,
        metadata,
        unavailable_channels: BTreeMap::new(),
    }
}
fn import(s: &mut Session, scale: f32, reverse: bool) -> String {
    s.import_fcs(
        "detectors.fcs",
        &fcs::write_fcs(&source(scale, reverse), None).unwrap(),
    )
    .unwrap();
    let a = s.active().unwrap();
    assert!(
        a.fcs_spectral_basis.is_some(),
        "{:?}",
        a.fcs_compensation_import
    );
    assert!(!a.is_only_unmixed());
    a.id.clone()
}
fn value(s: &Session, name: &str) -> f32 {
    let data = s.active().unwrap().data();
    data.columns[data.channels.iter().position(|c| c.name == name).unwrap()][0]
}
fn near(a: f32, b: f32) {
    assert!((a - b).abs() < 1e-4, "{a} != {b}");
}

#[test]
fn raw_detector_import_reconstructs_units_then_solves_reference_and_residual() {
    let mut s = Session::default();
    import(&mut s, 1., false);
    for (name, expected) in [
        ("FITC-H", 10.),
        ("PE-H", 20.),
        ("FITC-A", 30.),
        ("PE-A", 50.),
        ("BL1-H", 17.5),
        ("Time", 10.),
        ("FSC-A", 42.),
    ] {
        near(value(&s, name), expected);
    }
    let a = s.active().unwrap();
    assert_eq!(a.original.columns[0][0], 140.);
    assert_eq!(a.original.columns[7][1].to_bits(), (-0_f32).to_bits());
    assert_eq!(a.compensation_state.as_ref().unwrap().method, "ls");
    assert_eq!(a.compensation_palette.as_ref().unwrap().origin.id, a.id);
    assert!(a.compensation_palette.as_ref().unwrap().frozen.is_some());
    assert_eq!(
        s.view().unwrap()["samples"][0]["fcs_detector_spectral"],
        true
    );
}

#[test]
fn residual_history_reset_and_reopen_rebuild_from_immutable_detector_basis() {
    let mut s = Session::default();
    let id = import(&mut s, 1., false);
    let raw = serde_json::to_value(&s.active().unwrap().original).unwrap();
    let report = s.active().unwrap().fcs_compensation_import.clone();
    s.dispatch("apply_residual_edit",json!({"sample_id":id,"residual_matrix":[[1.,0.5,0.,0.],[0.,1.,0.,0.],[0.,0.,1.,0.],[0.,0.,0.,1.]]})).unwrap();
    near(value(&s, "FITC-H"), 2.5);
    near(value(&s, "PE-H"), 25.);
    let edited = s.export_project().unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    near(value(&s, "FITC-H"), 10.);
    s.dispatch("redo_compensation", json!({})).unwrap();
    near(value(&s, "FITC-H"), 2.5);
    assert_eq!(s.export_project().unwrap(), edited);
    let mut project: Value = serde_json::from_str(&edited).unwrap();
    assert_eq!(project["version"], 50);
    project["session"]["samples"][0]["working"]["column_bits"][0][0] = 999_f32.to_bits().into();
    let mut reopened = Session::default();
    reopened.import_project(&project.to_string()).unwrap();
    near(value(&reopened, "FITC-H"), 2.5);
    near(value(&reopened, "BL1-H"), 17.5);
    assert_eq!(reopened.active().unwrap().fcs_compensation_import, report);
    assert_eq!(
        serde_json::to_value(&reopened.active().unwrap().original).unwrap(),
        raw
    );
    reopened.dispatch("reset_residual", json!({})).unwrap();
    near(value(&reopened, "FITC-H"), 15.);
    reopened.dispatch("reset_compensation", json!({})).unwrap();
    near(value(&reopened, "BL1-H"), 17.5);
    assert!(reopened.active().unwrap().fcs_spectral_basis.is_some());
}

#[test]
fn reference_and_residual_sharing_use_recipient_values_and_detector_identities() {
    let mut s = Session::default();
    let from = import(&mut s, 1., false);
    s.dispatch("apply_residual_edit",json!({"sample_id":from,"residual_matrix":[[1.,0.5,0.,0.],[0.,1.,0.,0.],[0.,0.,1.,0.],[0.,0.,0.,1.]]})).unwrap();
    let to = import(&mut s, 2., true);
    let raw = serde_json::to_value(&s.active().unwrap().original).unwrap();
    for scope in ["residual", "all", "reference"] {
        s.dispatch(
            "share_compensation",
            json!({"source_id":from,"target_ids":[to],"mode":"copy","scope":scope}),
        )
        .unwrap();
        near(value(&s, "FITC-H"), 5.);
        near(value(&s, "PE-H"), 50.);
        near(value(&s, "FITC-A"), 60.);
        assert_eq!(
            serde_json::to_value(&s.active().unwrap().original).unwrap(),
            raw
        );
    }
    let saved = s.export_project().unwrap();
    let mut again = Session::default();
    again.import_project(&saved).unwrap();
    near(value(&again, "FITC-H"), 5.);
}

#[test]
fn corrupt_recipe_or_old_schema_is_rejected_atomically() {
    let mut s = Session::default();
    import(&mut s, 1., false);
    let before = s.export_project().unwrap();
    let mut p: Value = serde_json::from_str(&before).unwrap();
    p["session"]["samples"][0]["fcs_spectral_basis"]["post_gains"][0] = 1.into();
    assert!(s.import_project(&p.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    let mut p: Value = serde_json::from_str(&before).unwrap();
    p["version"] = 48.into();
    assert!(s.import_project(&p.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn raw_export_replays_original_model_while_current_export_cannot_double_process() {
    let mut s = Session::default();
    import(&mut s, 1., false);
    let current = s.export_events("fcs", false).unwrap();
    let parsed = fcs::parse_fcs(&current, "current").unwrap();
    assert!(!parsed.metadata.contains_key("#NCSpectra"));
    assert!(!parsed.metadata.contains_key("#NCUnmixed"));
    assert_eq!(
        parsed.metadata["FLOWFORGE_INPUT_STAGE"],
        "final_detector_and_dye_values"
    );
    let mut final_values = Session::default();
    final_values.import_fcs("current.fcs", &current).unwrap();
    assert!(final_values.active().unwrap().compensation_state.is_none());
    near(value(&final_values, "FITC-H"), 10.);
    near(value(&final_values, "Time"), 10.);
    let raw = s.export_raw_events("fcs", false).unwrap();
    let mut original = Session::default();
    original.import_fcs("raw.fcs", &raw).unwrap();
    near(value(&original, "FITC-H"), 10.);
    near(value(&original, "BL1-H"), 17.5);
    assert_eq!(
        original.active().unwrap().original.columns,
        s.active().unwrap().original.columns
    );
}

#[test]
fn explicit_source_gains_with_unknown_lasers_survive_reopen_reset_and_sharing() {
    let mut data = source(1., false);
    let info = data.metadata["#NCSpectraInfo"].replace(
        "\r\nChannelGains,\r\n",
        "\r\nChannelGains,3\r\nBL1,BL2,BL3\r\n1000,1000,1000\r\n",
    );
    data.metadata.insert("#NCSpectraInfo".into(), info);
    for i in 1..=6 {
        data.metadata.insert(format!("$P{i}V"), "1".into());
    }
    let mut s = Session::default();
    s.import_fcs("calibrated.fcs", &fcs::write_fcs(&data, None).unwrap())
        .unwrap();
    let from = s.active().unwrap().id.clone();
    near(value(&s, "FITC-H"), 10.);
    let cal = s
        .active()
        .unwrap()
        .acquisition_calibration
        .as_ref()
        .unwrap();
    assert!(cal.laser_powers.is_none());
    assert_eq!(cal.gains.as_ref().unwrap()["BL1-H"], 1000.);
    let mut again = Session::default();
    again.import_project(&s.export_project().unwrap()).unwrap();
    near(value(&again, "FITC-H"), 10.);
    let to = import(&mut again, 2., true);
    again
        .dispatch(
            "share_compensation",
            json!({"source_id":from,"target_ids":[to],"mode":"copy","scope":"all"}),
        )
        .unwrap();
    near(value(&again, "FITC-H"), 20.);
    // Current imported numerical basis remains usable with absent target gain
    // evidence; no synthetic instrument/laser record is created for the target.
    assert!(again.active().unwrap().acquisition_calibration.is_none());
    again.dispatch("select_sample", json!({"id":from})).unwrap();
    again.dispatch("reset_compensation", json!({})).unwrap();
    let mut reset = Session::default();
    reset
        .import_project(&again.export_project().unwrap())
        .unwrap();
    near(value(&reset, "BL1-H"), 17.5);
}

#[test]
fn sharing_uses_known_recipient_voltages_even_when_its_original_reference_gains_are_missing() {
    let mut data = source(1., false);
    let info = data.metadata["#NCSpectraInfo"].replace(
        "\r\nChannelGains,\r\n",
        "\r\nChannelGains,3\r\nBL1,BL2,BL3\r\n1000,1000,1000\r\n",
    );
    data.metadata.insert("#NCSpectraInfo".into(), info);
    for i in 1..=6 {
        data.metadata.insert(format!("$P{i}V"), "1".into());
    }
    let mut s = Session::default();
    s.import_fcs("donor.fcs", &fcs::write_fcs(&data, None).unwrap())
        .unwrap();
    let from = s.active().unwrap().id.clone();
    let mut target = source(1., false);
    for i in 1..=6 {
        target.metadata.insert(
            format!("$P{i}V"),
            if i == 1 || i == 4 { "1.25" } else { "1" }.into(),
        );
    }
    s.import_fcs("recipient.fcs", &fcs::write_fcs(&target, None).unwrap())
        .unwrap();
    let to = s.active().unwrap().id.clone();
    assert_eq!(
        s.active()
            .unwrap()
            .acquisition_calibration
            .as_ref()
            .unwrap()
            .gains
            .as_ref()
            .unwrap()["BL1-H"],
        1250.
    );
    near(value(&s, "FITC-H"), 10.); // Own source has no reference-gain basis.
    s.dispatch(
        "share_compensation",
        json!({"source_id":from,"target_ids":[to],"mode":"copy","scope":"all"}),
    )
    .unwrap();
    let matrix = &s
        .active()
        .unwrap()
        .compensation_state
        .as_ref()
        .unwrap()
        .matrix;
    let k = 10_f64.powf(0.5);
    assert!((matrix[1][0] - 0.2 / k).abs() < 1e-12);
    assert!((matrix[0][1] - 0.1 * k).abs() < 1e-12);
    assert!((matrix[2][0] - 0.4 / k).abs() < 1e-12);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(
        reopened.active().unwrap().compensation_state,
        s.active().unwrap().compensation_state
    );
}

#[test]
fn browser_numeric_provenance_roundtrip_allows_drafts_but_rejects_changed_baselines() {
    fn browser_numbers(value: &mut Value) {
        match value {
            Value::Number(n) => {
                if let Some(v) = n.as_f64() {
                    if v.fract() == 0. && v.abs() < 9_007_199_254_740_991. {
                        *value = json!(v as i64);
                    }
                }
            }
            Value::Array(values) => values.iter_mut().for_each(browser_numbers),
            Value::Object(values) => values.values_mut().for_each(browser_numbers),
            _ => {}
        }
    }
    let mut s = Session::default();
    let id = import(&mut s, 1., false);
    let sample = s.active().unwrap();
    let mut draft = json!({"sample_id":id,"base":{
        "model":sample.compensation_state,"palette":sample.compensation_palette,
        "acquisition_calibration":sample.acquisition_calibration
    },"operations":[{"kind":"reset_residual"}]});
    browser_numbers(&mut draft);
    for (pointer, replacement) in [
        ("/base/palette/revision", json!(2)),
        (
            "/base/palette/frozen/calibration/provenance",
            json!({"changed":true}),
        ),
        (
            "/base/palette/frozen/residual_matrix/0/1",
            json!(0.250000000000001),
        ),
    ] {
        let mut altered = draft.clone();
        *altered.pointer_mut(pointer).unwrap() = replacement;
        assert!(s
            .dispatch("apply_spectral_draft", altered)
            .unwrap_err()
            .contains("stale"));
    }
    s.dispatch("preview_spectral_draft", draft.clone()).unwrap();
    s.dispatch("apply_spectral_draft", draft).unwrap();
    near(value(&s, "FITC-H"), 15.);
}
