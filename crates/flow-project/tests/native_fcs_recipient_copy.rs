//! Native NCF reference sources can calibrate a separately imported raw FCS.
use flow_core::{fcs, model::Dataset, session::Session};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path};

fn target(data: &Dataset) -> Dataset {
    let template: BTreeMap<String, String> = serde_json::from_str(include_str!(
        "../../../fixtures/instrument/instrument-a10-metadata.json"
    ))
    .unwrap();
    let mut data = data.clone();
    data.name = "Separately imported native FCS".into();
    data.metadata = ["$CYT", "#NCCytometerInfo", "#NCFLConfig"]
        .into_iter()
        .map(|key| (key.into(), template[key].clone()))
        .collect();
    data.metadata.insert("$DATATYPE".into(), "F".into());
    data.metadata.insert(
        "#NCLaserPowerSettings".into(),
        "ID,MaxPower,PowerPercentage\n488nm,143,0.75".into(),
    );
    for i in 0..6 {
        data.metadata
            .insert(format!("$P{}R", i + 1), "262144".into());
        data.metadata
            .insert(format!("$P{}V", i + 1), ["200", "50", "150"][i % 3].into());
        data.metadata
            .insert(format!("#NCP{i}C"), (i % 3 + 1).to_string());
    }
    data
}

#[test]
fn independent_raw_fcs_uses_own_gain_and_laser_metadata_for_native_copy() {
    let dir = tempfile::tempdir().unwrap();
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let source = root.join("fixtures/ncf-native-acquisition/different-gain-null-qc.ncf");
    let project = dir.path().join("source.flowforge");
    ncf_workspace::import_live_spectral(&source, &project).unwrap();
    let mut files = WorkspaceFiles::default();
    let mut session = Session::default();
    files.open(&mut session, &project).unwrap();
    let id_for = |sc| {
        session
            .samples
            .iter()
            .find(|sample| {
                serde_json::from_str::<Value>(
                    &sample.original.metadata[ncf_workspace::METADATA_KEY],
                )
                .unwrap()["sc_id"]
                    == sc
            })
            .unwrap()
            .id
            .clone()
    };
    let donor = id_for(9);
    let ordinary = id_for(21);
    let input = target(
        &session
            .samples
            .iter()
            .find(|s| s.id == ordinary)
            .unwrap()
            .original,
    );
    session
        .import_fcs(&input.name, &fcs::write_fcs(&input, None).unwrap())
        .unwrap();
    let recipient = session.active().unwrap().id.clone();
    assert!(session.active().unwrap().spectral_control.is_none());
    assert!(session.active().unwrap().fcs_spectral_basis.is_none());
    assert!(session.active().unwrap().native_acquisition.is_some());
    let source_snapshot =
        serde_json::to_value(session.samples.iter().find(|s| s.id == donor).unwrap()).unwrap();
    let raw = session.active().unwrap().original.columns.clone();
    let before = session.export_project().unwrap();
    session
        .dispatch(
            "share_compensation",
            json!({"source_id":donor,"target_ids":[recipient],"mode":"copy","scope":"all"}),
        )
        .unwrap();
    assert_eq!(session.active().unwrap().original.columns, raw);
    assert!(session
        .active()
        .unwrap()
        .compensation_palette
        .as_ref()
        .unwrap()
        .frozen
        .as_ref()
        .unwrap()
        .native_calibration
        .is_some());
    let manifest: Value = serde_json::from_str(include_str!(
        "../../../fixtures/ncf-native-acquisition/manifest.json"
    ))
    .unwrap();
    for column in manifest["fixtures"]["different-gain-null-qc.ncf"]["expected_all"]["streams"][0]
        ["columns"]
        .as_array()
        .unwrap()
    {
        let data = session.active().unwrap().data();
        let name = column["name"].as_str().unwrap();
        let i = data.channels.iter().position(|c| c.name == name).unwrap();
        assert!(!data.unavailable_channels.contains_key(&i));
        for (actual, expected) in data.columns[i]
            .iter()
            .zip(column["f64_values"].as_array().unwrap())
        {
            let expected = expected.as_f64().unwrap();
            assert!(
                (f64::from(*actual) - expected).abs() < 3e-5 + 3e-6 * expected.abs(),
                "{name}: {actual} != {expected}"
            );
        }
    }
    assert_eq!(
        serde_json::to_value(session.samples.iter().find(|s| s.id == donor).unwrap()).unwrap(),
        source_snapshot
    );
    let after = session.export_project().unwrap();
    session.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(session.export_project().unwrap(), before);
    session.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(session.export_project().unwrap(), after);
    files.save(&session, &project).unwrap();
    Project::open(&project, false)
        .unwrap()
        .validate_full()
        .unwrap();
    let mut reopened = Session::default();
    files.open(&mut reopened, &project).unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
    assert_eq!(reopened.active().unwrap().original.columns, raw);

    // An actual onward copy must adapt signed native spectra again, not reuse
    // the first recipient's displayed coefficients or acquisition record.
    let first_recipient = serde_json::to_value(reopened.active().unwrap()).unwrap();
    let mut second = target(&input);
    second.name = "Onward native FCS recipient".into();
    for i in 1..=6 {
        second.metadata.insert(format!("$P{i}V"), "100".into());
    }
    reopened
        .import_fcs(&second.name, &fcs::write_fcs(&second, None).unwrap())
        .unwrap();
    let second_id = reopened.active_id.clone().unwrap();
    reopened
        .dispatch(
            "share_compensation",
            json!({"source_id":recipient,"target_ids":[second_id],"mode":"copy","scope":"all"}),
        )
        .unwrap();
    for column in manifest["fixtures"]["same-gain-null-qc.ncf"]["expected_all"]["streams"][0]
        ["columns"]
        .as_array()
        .unwrap()
    {
        let data = reopened.active().unwrap().data();
        let name = column["name"].as_str().unwrap();
        let i = data.channels.iter().position(|c| c.name == name).unwrap();
        assert!(!data.unavailable_channels.contains_key(&i));
        for (actual, expected) in data.columns[i]
            .iter()
            .zip(column["f64_values"].as_array().unwrap())
        {
            let expected = expected.as_f64().unwrap();
            assert!(
                (f64::from(*actual) - expected).abs() < 3e-5 + 3e-6 * expected.abs(),
                "onward {name}: {actual} != {expected}"
            );
        }
    }
    assert_eq!(
        serde_json::to_value(reopened.samples.iter().find(|s| s.id == recipient).unwrap()).unwrap(),
        first_recipient
    );
    assert_eq!(reopened.active().unwrap().original.columns, raw);
    let onward = reopened.export_project().unwrap();
    files.save(&reopened, &project).unwrap();
    let mut final_session = Session::default();
    files.open(&mut final_session, &project).unwrap();
    assert_eq!(final_session.export_project().unwrap(), onward);
}
