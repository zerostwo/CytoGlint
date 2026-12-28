use flow_core::{
    ordinary_control_ownership::NamedOrdinaryMatrix,
    session::{Sample, Session},
};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-live-ordinary")
}
fn manifest() -> Value {
    serde_json::from_slice(&std::fs::read(fixtures().join("manifest.json")).unwrap()).unwrap()
}
fn metadata(sample: &Sample) -> Value {
    serde_json::from_str(&sample.original.metadata[ncf_workspace::METADATA_KEY]).unwrap()
}
fn sample_by_sc(session: &Session, sc_id: i64) -> &Sample {
    session
        .samples
        .iter()
        .find(|s| metadata(s)["sc_id"] == sc_id)
        .unwrap()
}
fn hex_bytes(value: &str) -> Vec<u8> {
    (0..value.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&value[i..i + 2], 16).unwrap())
        .collect()
}
fn assert_matrix(actual: &NamedOrdinaryMatrix, expected: &Value) {
    assert_eq!(actual.parameters, ["BL1-H", "BL2-H", "BL3-H"]);
    let expected: Vec<Vec<f64>> = serde_json::from_value(expected.clone()).unwrap();
    for (a, b) in actual
        .matrix
        .iter()
        .flatten()
        .zip(expected.iter().flatten())
    {
        assert!((a - b).abs() < 1e-12, "matrix {a} != {b}");
    }
}
fn current(sample: &Sample) -> NamedOrdinaryMatrix {
    NamedOrdinaryMatrix::from_sample_model(
        sample.compensation_state.as_ref().unwrap(),
        sample.base_data(),
    )
    .unwrap()
}
fn original_bits(session: &Session) -> Vec<u32> {
    session
        .samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
        .collect()
}
fn assert_outputs(sample: &Sample, calculation: &Value) {
    for column in calculation["streams"][0]["columns"].as_array().unwrap() {
        let name = column["name"].as_str().unwrap();
        let index = sample
            .data()
            .channels
            .iter()
            .position(|c| c.name == name)
            .unwrap();
        for (actual, expected) in sample.data().columns[index]
            .iter()
            .zip(column["f64_values"].as_array().unwrap())
        {
            let expected = expected.as_f64().unwrap();
            assert!(
                (f64::from(*actual) - expected).abs() <= 0.00002 + 0.000002 * expected.abs(),
                "{name}: {actual} != {expected}"
            );
        }
    }
}

#[test]
fn all_authored_ncf_cases_restore_or_preserve_snapshots_with_independent_numbers() {
    for (name, case) in manifest()["fixtures"].as_object().unwrap() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("live.flowforge");
        let source = fixtures().join(name);
        let source_before = std::fs::read(&source).unwrap();
        let expected = &case["expected"];
        if expected["status"] == "import_error" {
            assert!(ncf_workspace::import_live_ordinary(&source, &path).is_err());
            assert!(!path.exists());
            assert_eq!(std::fs::read(source).unwrap(), source_before);
            continue;
        }
        let report = ncf_workspace::import_live_ordinary(&source, &path)
            .unwrap_or_else(|e| panic!("{name}: {e}"));
        let restoration = report.ordinary_restoration.unwrap();
        let eligible = expected["status"] == "eligible";
        let owner = restoration
            .owners
            .iter()
            .find(|o| o.owner_group_id == 101)
            .unwrap();
        assert_eq!(
            owner.status,
            if eligible {
                "restored"
            } else {
                "snapshot_only"
            },
            "{name}: {:?}",
            owner.reason
        );
        assert_eq!(owner.donors, if eligible { 2 } else { 0 }, "{name}");
        let excluded = expected["excluded_samples"].as_array().unwrap();
        let recipients = if eligible {
            2 - usize::from(excluded.contains(&json!(10)))
        } else {
            0
        };
        assert_eq!(owner.recipients, recipients, "{name}");
        let project = Project::open(&path, false).unwrap();
        let (mut session, _) = project.load_workspace(None).unwrap();
        for excluded_sc in excluded {
            let excluded_sample = sample_by_sc(&session, excluded_sc.as_i64().unwrap());
            assert!(restoration
                .skipped_recipients
                .contains_key(&excluded_sample.id));
        }
        assert_eq!(
            session.ordinary_specimens.len(),
            usize::from(eligible),
            "{name}"
        );
        if eligible {
            let group = &session.ordinary_specimens[0];
            assert_eq!(group.config.controls.len(), 2);
            assert_eq!(
                group.config.universal_negative.is_some(),
                name != "without-negative.ncf"
            );
            let baseline = group.saved_baseline.as_ref().unwrap();
            assert!(!baseline.populations_configured);
            assert_matrix(&baseline.applied_seed, &expected["owner_seed"]);
            assert_matrix(&baseline.automatic_seed, &expected["owner_auto_seed"]);
            let view = session
                .dispatch("open_ordinary_specimen", json!({"node_id":"ncf-group-101"}))
                .unwrap();
            assert_matrix(
                &serde_json::from_value(view["state"]["aggregate"].clone()).unwrap(),
                &expected["published"],
            );
            assert_matrix(
                &serde_json::from_value(view["state"]["automatic_aggregate"].clone()).unwrap(),
                &expected["published_auto"],
            );
        }
        let mut refreshed = 0;
        for sample in &session.samples {
            let meta = metadata(sample);
            let saved = expected["samples"]
                .as_array()
                .unwrap()
                .iter()
                .find(|s| s["sc_id"] == meta["sc_id"] && s["sd_id"] == meta["sd_id"])
                .unwrap();
            let sc = meta["sc_id"].as_i64().unwrap();
            let is_recipient = eligible && [10, 11].contains(&sc) && !excluded.contains(&json!(sc));
            let expected_applied = if is_recipient {
                &saved["initial_recipient"]
            } else {
                &saved["saved_applied"]
            };
            assert_matrix(&current(sample), expected_applied);
            let is_refreshed = is_recipient && expected_applied == &expected["published"];
            refreshed += usize::from(is_refreshed);
            assert_outputs(
                sample,
                &saved[if is_refreshed {
                    "published_calculation"
                } else {
                    "applied_calculation"
                }],
            );
            assert_eq!(
                sample.ordinary_source.is_some(),
                is_recipient,
                "{name} SC_ID {sc}"
            );
            assert_eq!(
                sample.ordinary_control.is_some(),
                eligible && [7, 8].contains(&sc)
            );
            if let Some(control) = &sample.ordinary_control {
                assert_eq!(control.manual, sc == 7);
                assert_matrix(
                    control.automatic_model.as_ref().unwrap(),
                    &saved["saved_auto"],
                );
                assert!(control.report.is_null());
            }
            let stream = meta["stream_id"].as_str().unwrap();
            for (index, column) in saved["source"]["streams"][0]["columns"]
                .as_array()
                .unwrap()
                .iter()
                .enumerate()
            {
                let raw = hex_bytes(column["source_raw_le_hex"].as_str().unwrap());
                assert_eq!(
                    project.read_range(stream, index, 0, 3).unwrap().0.bytes(),
                    raw
                );
                let decoded: Vec<u8> = column["restored_f32_le_words"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .flat_map(|v| hex_bytes(v.as_str().unwrap()))
                    .collect();
                assert_eq!(
                    sample.original.columns[index]
                        .iter()
                        .flat_map(|v| v.to_le_bytes())
                        .collect::<Vec<_>>(),
                    decoded
                );
            }
        }
        assert_eq!(owner.recipients_updated_on_load, refreshed, "{name}");
        if name == "nested-owner.ncf" {
            let nested = restoration
                .owners
                .iter()
                .find(|o| o.owner_group_id == 201)
                .unwrap();
            assert_eq!(nested.status, "snapshot_only");
            assert!(sample_by_sc(&session, 12).ordinary_source.is_none());
        }
        let saved = session.export_project().unwrap();
        let (reopened, _) = Project::open(&path, false)
            .unwrap()
            .load_workspace(None)
            .unwrap();
        assert_eq!(reopened.export_project().unwrap(), saved);
        project.validate_full().unwrap();
        assert_eq!(std::fs::read(source).unwrap(), source_before);
    }
}

#[test]
fn desktop_failed_live_restore_preserves_session_and_existing_destination() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("existing.flowforge");
    let mut files = WorkspaceFiles::default();
    let mut session = Session::default();
    session.dispatch("demo", json!({"events":100})).unwrap();
    let before = session.export_project().unwrap();
    let marker = b"existing user-owned file must not change";
    std::fs::write(&path, marker).unwrap();
    assert!(files
        .restore_ncf_ordinary(
            &mut session,
            &fixtures().join("general-controls.ncf"),
            &path
        )
        .is_err());
    assert_eq!(std::fs::read(&path).unwrap(), marker);
    assert_eq!(session.export_project().unwrap(), before);
    let absent = temp.path().join("not-created.flowforge");
    assert!(files
        .restore_ncf_ordinary(
            &mut session,
            &fixtures().join("missing-expgraph.ncf"),
            &absent
        )
        .is_err());
    assert!(!absent.exists());
    assert_eq!(session.export_project().unwrap(), before);
    assert_eq!(std::fs::read(&path).unwrap(), marker);
}

#[test]
fn imported_recipient_restrictions_survive_republication_explicit_link_and_reopen() {
    for name in [
        "forbidden-hla.ncf",
        "forbidden-novoplex.ncf",
        "third-party-recipient.ncf",
        "missing-recipient-channel-config.ncf",
    ] {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("live.flowforge");
        let mut files = WorkspaceFiles::default();
        let mut session = Session::default();
        files
            .restore_ncf_ordinary(&mut session, &fixtures().join(name), &path)
            .unwrap();
        let raw = original_bits(&session);
        let excluded = sample_by_sc(&session, 10).id.clone();
        let excluded_model = current(sample_by_sc(&session, 10));
        for enabled in [false, true] {
            session
                .dispatch(
                    "publish_ordinary_specimen",
                    json!({"specimen_id":"ncf-ordinary-101","enabled":enabled}),
                )
                .unwrap_or_else(|e| panic!("{name} enabled={enabled}: {e}"));
            assert!(sample_by_sc(&session, 10).ordinary_source.is_none());
            assert_eq!(current(sample_by_sc(&session, 10)), excluded_model);
            assert_eq!(
                sample_by_sc(&session, 11).ordinary_source.is_some(),
                enabled
            );
        }
        let before = format!("{session:?}");
        assert!(session
            .dispatch(
                "link_ordinary_specimen",
                json!({"specimen_id":"ncf-ordinary-101","target_ids":[excluded]}),
            )
            .is_err());
        assert_eq!(format!("{session:?}"), before);
        session.active_id = Some(sample_by_sc(&session, 7).id.clone());
        let mut model = current(sample_by_sc(&session, 7));
        model.matrix[1][0] = 0.5;
        session
            .commit_compensation_model(Some(
                model
                    .to_sample_model(sample_by_sc(&session, 7).base_data())
                    .unwrap(),
            ))
            .unwrap();
        assert_eq!(current(sample_by_sc(&session, 10)), excluded_model);
        assert!(sample_by_sc(&session, 10).ordinary_source.is_none());
        assert_matrix(
            &current(sample_by_sc(&session, 11)),
            &json!([[1., 0.375, 0.2], [0.5, 1., 0.1], [0.125, 0.25, 1.]]),
        );
        assert_eq!(original_bits(&session), raw);
        files.save(&session, &path).unwrap();
        let mut reopened = Session::default();
        files.open(&mut reopened, &path).unwrap();
        assert!(sample_by_sc(&reopened, 10).ordinary_source.is_none());
        assert_eq!(current(sample_by_sc(&reopened, 10)), excluded_model);
        let saved = reopened.export_project().unwrap();
        assert!(reopened
            .dispatch(
                "link_ordinary_specimen",
                json!({"specimen_id":"ncf-ordinary-101","target_ids":[sample_by_sc(&reopened,10).id.clone()]}),
            )
            .is_err());
        assert_eq!(reopened.export_project().unwrap(), saved);
    }
}

#[test]
fn desktop_restore_edit_undo_redo_and_save_reopen_preserve_archives_and_live_links() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("live.flowforge");
    let copied = temp.path().join("copy.flowforge");
    let mut files = WorkspaceFiles::default();
    let mut session = Session::default();
    files
        .restore_ncf_ordinary(&mut session, &fixtures().join("native-controls.ncf"), &path)
        .unwrap();
    let source_archive = Project::open(&path, false).unwrap();
    let raw = original_bits(&session);
    session.active_id = Some(sample_by_sc(&session, 7).id.clone());
    let before = session.export_project().unwrap();
    let auto_before = sample_by_sc(&session, 7)
        .ordinary_control
        .as_ref()
        .unwrap()
        .automatic_model
        .clone();
    let mut changed = current(sample_by_sc(&session, 7));
    changed.matrix[1][0] = 0.5;
    changed.matrix[0][2] = 0.91; // An unowned donor column must not replace the owner seed.
    let model = changed
        .to_sample_model(sample_by_sc(&session, 7).base_data())
        .unwrap();
    session.commit_compensation_model(Some(model)).unwrap();
    let expected = json!([[1., 0.375, 0.2], [0.5, 1., 0.1], [0.125, 0.25, 1.]]);
    for sc in [10, 11] {
        let recipient = sample_by_sc(&session, sc);
        assert_matrix(&current(recipient), &expected);
        // Hand-eliminated equations for this authored edited matrix, independent
        // of both Rust's compensation solver and the generator's inversion.
        for event in 0..recipient.original.events() {
            let a = f64::from(recipient.original.columns[0][event]);
            let b = f64::from(recipient.original.columns[1][event]);
            let c = f64::from(recipient.original.columns[2][event]);
            let z = (c - 0.25 * b) / 0.975;
            let x = (a - 0.375 * b - 0.1625 * z) / 0.8125;
            let y = b - 0.5 * x - 0.1 * z;
            for (channel, value) in [x, y, z].iter().enumerate() {
                assert!((f64::from(recipient.data().columns[channel][event]) - value).abs() < 1e-5);
            }
        }
    }
    assert_eq!(
        sample_by_sc(&session, 7)
            .ordinary_control
            .as_ref()
            .unwrap()
            .automatic_model,
        auto_before
    );
    assert_eq!(original_bits(&session), raw);
    let after = session.export_project().unwrap();
    session.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(session.export_project().unwrap(), before);
    session.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(session.export_project().unwrap(), after);
    let debug_before = format!("{session:?}");
    let error = session
        .dispatch(
            "refresh_ordinary_specimen",
            json!({"specimen_id":"ncf-ordinary-101"}),
        )
        .unwrap_err();
    assert!(
        error.contains("Configure actual control populations"),
        "{error}"
    );
    assert_eq!(format!("{session:?}"), debug_before);
    files.save(&session, &copied).unwrap();
    let saved_project = Project::open(&copied, false).unwrap();
    for source in source_archive.samples().unwrap() {
        let count = source_archive
            .descriptor(&source.stream_id)
            .unwrap()
            .channel_count();
        for channel in 0..count {
            assert_eq!(
                source_archive
                    .read_range(&source.stream_id, channel, 0, 3)
                    .unwrap()
                    .0
                    .bytes(),
                saved_project
                    .read_range(&source.stream_id, channel, 0, 3)
                    .unwrap()
                    .0
                    .bytes()
            );
        }
    }
    let mut reopened = Session::default();
    WorkspaceFiles::default()
        .open(&mut reopened, &copied)
        .unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
    assert_eq!(original_bits(&reopened), raw);
    saved_project.validate_full().unwrap();
}
