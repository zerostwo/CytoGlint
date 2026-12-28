use flow_core::{session::Session, typed_fcs::BatchLimits};
use flow_project::{ncf_workspace, Project, SourceDescriptor};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-control-setup")
}
fn manifest() -> Value {
    serde_json::from_slice(&std::fs::read(fixtures().join("manifest.json")).unwrap()).unwrap()
}
const FIELDS: &[(&str, &str)] = &[
    ("id", "_id"),
    ("sample_id", "_sampleID"),
    ("neg_sample_id", "_negSampleID"),
    ("pos_sample_id", "_posSampleID"),
    ("parameter", "_parameter"),
    ("fl_channel_id", "_fLChannelID"),
    ("item_type", "_itemType"),
    ("control_type", "_controlType"),
    ("flag_manual_cal", "_flagManualCal"),
    ("use_as_source", "_useAsSource"),
    ("use_as_compensation_source", "_useAsCompensationSource"),
    (
        "selected_spectral_source_id_for_self",
        "_selectedSpectralSourceIDForSelf",
    ),
    (
        "selected_compensation_source_id_for_self",
        "_selectedCompensationSourceIDForSelf",
    ),
    ("dye_parameter", "_dyeParameter"),
    ("dye_display_name", "_dyeDisplayName"),
    ("neg_gate_name", "_negGateName"),
    ("pos_gate_name", "_posGateName"),
];

#[test]
fn saved_rows_and_all_source_local_acquisitions_match_independent_fixtures() {
    for (name, case) in manifest()["fixtures"].as_object().unwrap() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("p.flowforge");
        let source = fixtures().join(name);
        let source_before = std::fs::read(&source).unwrap();
        let mut p = Project::create(&path).unwrap();
        let ids = p
            .import_path(&source, BatchLimits::default(), |_| true)
            .unwrap();
        let before = std::fs::read(&path).unwrap();
        let report =
            serde_json::to_value(p.ncf_control_setup_report(&ids[0], 101).unwrap()).unwrap();
        let expected = &case["expected_control_setup"];
        let status = match expected["status"].as_str().unwrap() {
            "ready" => "decoded",
            "invalid" => "invalid",
            "absent" if name == "null-setup.ncf" => "null",
            "absent" => "missing",
            v => panic!("{v}"),
        };
        assert_eq!(report["status"], status, "{name}");
        assert_eq!(report["error"].is_string(), status == "invalid");
        if status == "decoded" {
            let rows = report["rows"].as_array().unwrap();
            let wanted = expected["rows"].as_array().unwrap();
            assert_eq!(rows.len(), wanted.len(), "{name}");
            for (row_index, (row, wanted)) in rows.iter().zip(wanted).enumerate() {
                assert_eq!(row["saved"]["row_index"], row_index);
                for (native, saved) in FIELDS {
                    assert_eq!(
                        row["saved"][*native], wanted["stored_fields"][*saved],
                        "{name} {native}"
                    );
                }
                assert!(!row["saved"]["unprojected_fields"]
                    .as_array()
                    .unwrap()
                    .contains(&json!("_fluorochrome")));
                assert_eq!(row["saved"]["fluorochrome"]["status"], "null");
                for role in ["sample", "negative", "positive"] {
                    let reference = &wanted["associations"][role];
                    assert_eq!(row[role]["saved_sample_id"], reference["sc_id"]);
                    let wanted_status = match reference["state"].as_str().unwrap() {
                        "none" => "unassigned",
                        "missing" => "no_archived_acquisition",
                        "same_specimen" | "different_specimen" => "resolved",
                        v => panic!("{v}"),
                    };
                    assert_eq!(row[role]["status"], wanted_status, "{name} {role}");
                    let actual = row[role]["streams"].as_array().unwrap();
                    let acquisitions = reference["acquisitions"].as_array().unwrap();
                    assert_eq!(
                        actual.len(),
                        acquisitions
                            .iter()
                            .map(|a| a["streams"].as_array().unwrap().len())
                            .sum::<usize>()
                    );
                    for stream in actual {
                        let id = stream["stream_id"].as_str().unwrap();
                        assert!(ids.iter().any(|s| s == id));
                        let SourceDescriptor::Ncf(d) = p.descriptor(id).unwrap() else {
                            panic!()
                        };
                        assert_eq!(json!(d.sc_id), reference["sc_id"]);
                        assert_eq!(
                            stream["same_specimen"],
                            json!(d.source_group_id == Some(101))
                        );
                        assert!(acquisitions.iter().any(|a| a["sd_id"] == d.sd_id
                            && a["streams"]
                                .as_array()
                                .unwrap()
                                .iter()
                                .any(|s| s["table"] == d.source_table)));
                    }
                }
            }
        }
        // An auxiliary setup error must not erase groups, matrices or raw words.
        assert_eq!(
            p.ncf_group_report(&ids[0]).unwrap().projection_status,
            "decoded"
        );
        assert_eq!(
            p.ncf_model_report(&ids[0]).unwrap().ordinary.status,
            "ready"
        );
        p.validate_full().unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_eq!(std::fs::read(source).unwrap(), source_before);
    }
}

#[test]
fn identical_legacy_ids_never_cross_sources_and_duplicate_imports_are_ambiguous() {
    let dir = tempfile::tempdir().unwrap();
    let mut p = Project::create(&dir.path().join("p.flowforge")).unwrap();
    let a = p
        .import_path(
            &fixtures().join("source-a.ncf"),
            BatchLimits::default(),
            |_| true,
        )
        .unwrap();
    let b = p
        .import_path(
            &fixtures().join("source-b.ncf"),
            BatchLimits::default(),
            |_| true,
        )
        .unwrap();
    let ra = p.ncf_control_setup_report(&a[0], 101).unwrap();
    let rb = p.ncf_control_setup_report(&b[0], 101).unwrap();
    assert_ne!(ra.source_sha256, rb.source_sha256);
    assert_ne!(ra.rows[0].saved.parameter, rb.rows[0].saved.parameter);
    for (report, ids) in [(ra, &a), (rb, &b)] {
        for row in report.rows {
            assert_eq!(row.sample.status, "resolved");
            assert!(row
                .sample
                .streams
                .iter()
                .all(|s| ids.contains(&s.stream_id)));
        }
    }
    p.import_path(
        &fixtures().join("source-a.ncf"),
        BatchLimits::default(),
        |_| true,
    )
    .unwrap();
    let duplicated = p.ncf_control_setup_report(&a[0], 101).unwrap();
    assert!(duplicated
        .rows
        .iter()
        .all(|r| r.sample.status == "ambiguous_streams"));
    assert_eq!(
        p.ncf_control_setup_report(&b[0], 101).unwrap().rows[0]
            .sample
            .status,
        "resolved"
    );
    for owner in [0, 10, 9001, -1] {
        assert!(p.ncf_control_setup_report(&a[0], owner).is_err());
    }
}

#[test]
fn workspace_keeps_saved_roles_and_manual_authority_without_publishing_or_refitting() {
    for name in [
        "ordinary-valid.ncf",
        "ordinary-multi-acquisition.ncf",
        "malformed-row-field.ncf",
        "null-setup.ncf",
        "wrong-specimen.ncf",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("p.flowforge");
        ncf_workspace::import_new(&fixtures().join(name), &path).unwrap();
        let mut p = Project::open(&path, true).unwrap();
        let (session, revision) = p.load_workspace(None).unwrap();
        let mut recovered = 0;
        for sample in &session.samples {
            let meta: Value =
                serde_json::from_str(&sample.original.metadata[ncf_workspace::METADATA_KEY])
                    .unwrap();
            let setup = &meta["saved_control_setup"];
            assert_eq!(setup["active"], false);
            for owner in setup["owners"].as_array().unwrap() {
                for row in owner["rows"].as_array().unwrap() {
                    assert!(["sample_id", "neg_sample_id", "pos_sample_id"]
                        .iter()
                        .any(|f| row["saved"][*f] == meta["sc_id"]));
                    recovered += 1;
                }
            }
            if name == "wrong-specimen.ncf" && meta["sc_id"] == 10 {
                assert!(setup["owners"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(
                        |o| o["owner_group_id"] == 101 && !o["rows"].as_array().unwrap().is_empty()
                    ));
            }
            assert!(sample.ordinary_control.is_none() && sample.ordinary_source.is_none());
        }
        if name.starts_with("ordinary-") {
            assert!(recovered >= 6);
        }
        let saved = session.export_project().unwrap();
        p.save_workspace(&session, Some(revision)).unwrap();
        assert_eq!(
            p.load_workspace(None).unwrap().0.export_project().unwrap(),
            saved
        );
        let mut reopened = Session::default();
        reopened.import_project(&saved).unwrap();
        assert_eq!(reopened.export_project().unwrap(), saved);
    }
}
