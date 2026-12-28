use flow_core::typed_fcs::BatchLimits;
use flow_project::{ncf_workspace, Project, SourceDescriptor};
use serde_json::Value;
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-spectral-metadata")
}
fn manifest() -> Value {
    serde_json::from_slice(&std::fs::read(fixtures().join("manifest.json")).unwrap()).unwrap()
}
fn saved_fields(actual: &Value, expected: &Value) {
    for (name, value) in expected.as_object().unwrap() {
        assert_eq!(actual[name]["status"], value["status"], "{name}: {actual}");
        if value["status"] == "decoded" {
            assert_eq!(actual[name]["value"], value["value"], "{name}");
        } else if value["status"] == "invalid" {
            assert!(!actual[name]["error"].as_str().unwrap().is_empty());
        }
    }
}
fn calibration(actual: &Value, expected: &Value) {
    saved_fields(&actual["calibration"], &expected["calibration"]);
    for pulse in ["height", "area"] {
        saved_fields(
            &actual[pulse],
            &serde_json::json!({
                "channel_parameter_qc_gain_coefficients":expected[pulse]["channel_parameter_qc_gain_coefficients"]
            }),
        );
        for kind in ["spectra", "backgrounds"] {
            let a = actual[pulse][kind].as_array().unwrap();
            let b = expected[pulse][kind].as_array().unwrap();
            assert_eq!(a.len(), b.len());
            for (a, b) in a.iter().zip(b) {
                saved_fields(&a["calibration"], &b["calibration"]);
            }
        }
    }
}
fn palette(actual: &Value, expected: &Value) {
    assert_eq!(actual["status"], expected["status"]);
    if expected["status"] != "decoded" {
        if expected["status"] == "invalid" {
            assert!(!actual["error"].as_str().unwrap().is_empty());
        }
        return;
    }
    let rows = actual["value"].as_array().unwrap();
    let wanted = expected["value"].as_array().unwrap();
    assert_eq!(rows.len(), wanted.len());
    for (row, wanted) in rows.iter().zip(wanted) {
        assert_eq!(row["row_index"], wanted["row_index"]);
        assert_eq!(row["source_class"], wanted["source_class"]);
        for field in [
            "id",
            "dye",
            "use_as_source",
            "is_unstained",
            "source_name",
            "marker",
            "display_name",
            "notes",
            "emission_channel",
            "control_type",
        ] {
            assert_eq!(row[field], wanted[field]);
        }
        assert_eq!(row["references"]["status"], wanted["references"]["status"]);
        if wanted["references"]["status"] == "decoded" {
            calibration(&row["references"]["value"], &wanted["references"]["value"]);
            for pulse in ["height", "area"] {
                for (reference, recipe) in row["references"]["value"][pulse]["spectra"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .zip(
                        wanted["reference_recipe"][pulse]["dyes"]
                            .as_array()
                            .unwrap(),
                    )
                {
                    assert_eq!(reference["values"], recipe["values"]);
                    assert_eq!(reference["dye"], recipe["name"]);
                }
            }
        }
    }
}
fn row_identity(row: &Value, expected: &Value, samples: &Value, fluor_status: &str) {
    let spectral = &row["spectral"];
    let fields = &expected["stored_fields"];
    for (key, field) in [
        ("effective_id", "_id"),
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
    ] {
        assert_eq!(spectral[key], fields[field]);
    }
    assert_eq!(spectral["defaulted_fields"], serde_json::json!([]));
    let unstained = fields["_itemType"] == 2;
    let af = fields["_itemType"] == 3;
    assert_eq!(
        spectral["reference_role"],
        if af { "positive" } else { "sample" }
    );
    assert_eq!(
        spectral["reference_sample"]["saved_sample_id"],
        fields[if af { "_posSampleID" } else { "_sampleID" }]
    );
    if unstained {
        assert_eq!(spectral["dye_basis"], "source_sample_name");
        let sample = samples
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["sc_id"] == fields["_sampleID"]);
        if let Some(sample) = sample {
            assert_eq!(spectral["dye"], sample["source"]["name"]);
            assert_eq!(spectral["dye_status"], "resolved");
        } else {
            assert!(spectral["dye"].is_null());
            assert_eq!(spectral["dye_status"], "no_archived_sample_name");
        }
    } else {
        assert_eq!(spectral["dye_basis"], "fluorochrome_name");
        if fluor_status == "decoded" {
            assert_eq!(spectral["dye"], fields["_fluorochrome"]["_name"]);
            assert_eq!(spectral["dye_status"], "resolved");
        } else {
            assert!(spectral["dye"].is_null());
            assert_ne!(spectral["dye_status"], "resolved");
        }
    }
}
fn numeric(project: &Project, stream: &str, stage: &str, expected: &Value) {
    for (index, column) in expected["streams"][0]["columns"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        let values = column["f64_values"].as_array().unwrap();
        let (read, _) = project
            .read_ncf_spectral(stream, stage, index, 0, values.len())
            .unwrap();
        for (raw, expected) in read.bytes().chunks_exact(4).zip(values) {
            let actual = f64::from(f32::from_le_bytes(raw.try_into().unwrap()));
            let expected = expected.as_f64().unwrap();
            assert!(
                (actual - expected).abs() <= 2e-5 + 2e-6 * expected.abs(),
                "{stage} {actual} != {expected}"
            );
        }
    }
}

#[test]
fn spectral_calibration_contexts_are_distinct_inert_and_lossless_even_when_malformed() {
    for (name, case) in manifest()["fixtures"].as_object().unwrap() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("metadata.flowforge");
        let source = fixtures().join(name);
        let source_before = std::fs::read(&source).unwrap();
        let mut project = Project::create(&path).unwrap();
        let streams = project
            .import_path(&source, BatchLimits::default(), |_| true)
            .unwrap();
        drop(project);
        let project_before = std::fs::read(&path).unwrap();
        let project = Project::open(&path, false).unwrap();
        for stream in &streams {
            let SourceDescriptor::Ncf(descriptor) = project.descriptor(stream).unwrap() else {
                panic!()
            };
            let expected = case["samples"]
                .as_array()
                .unwrap()
                .iter()
                .find(|s| s["sc_id"] == descriptor.sc_id)
                .unwrap();
            let report =
                serde_json::to_value(project.ncf_spectral_report(stream).unwrap()).unwrap();
            assert_eq!(report["projection_status"], "decoded", "{name}: {report}");
            calibration(&report["model"], &expected["applied"]);
            palette(&report["saved_setup"], &expected["saved_setup"]);
            let model = serde_json::to_value(project.ncf_model_report(stream).unwrap()).unwrap();
            let control = &model["model"]["saved_states"]["control_spectral"];
            assert_eq!(control["status"], "decoded", "{name}: {control}");
            calibration(&control["value"], &expected["control"]);
            for (pulse, stage) in [("height", "spectral-height"), ("area", "spectral-area")] {
                assert_eq!(report[pulse]["status"], "ready");
                numeric(
                    &project,
                    stream,
                    stage,
                    &expected["expected_spectral"][pulse],
                );
            }
            numeric(
                &project,
                stream,
                "spectral-residual",
                &expected["expected_residual"],
            );
        }
        let owner =
            serde_json::to_value(project.ncf_owner_spectral_report(&streams[0], 101).unwrap())
                .unwrap();
        calibration(&owner["model"], &case["owner"]["applied"]);
        palette(&owner["saved_setup"], &case["owner"]["saved_setup"]);
        let owner = serde_json::to_value(project.ncf_owner_model_report(&streams[0], 101).unwrap())
            .unwrap();
        calibration(
            &owner["model"]["saved_states"]["control_spectral"]["value"],
            &case["owner"]["control"],
        );
        let setup =
            serde_json::to_value(project.ncf_control_setup_report(&streams[0], 101).unwrap())
                .unwrap();
        assert_eq!(setup["status"], "decoded");
        let rows = setup["rows"].as_array().unwrap();
        assert_eq!(rows.len(), case["rows"].as_array().unwrap().len());
        for (index, row) in rows.iter().enumerate() {
            let fluor = &row["saved"]["fluorochrome"];
            let stored = &case["rows"][index]["stored_fields"]["_fluorochrome"];
            let status = if index == 0 {
                case["first_fluorochrome_status"].as_str().unwrap()
            } else if stored.is_null() {
                "null"
            } else {
                "decoded"
            };
            assert_eq!(fluor["status"], status, "{name} row {index}");
            row_identity(row, &case["rows"][index], &case["samples"], status);
            if status == "decoded" {
                for (actual, source) in [
                    ("name", "_name"),
                    ("display_name", "_disPlayName"),
                    ("marker", "_marker"),
                    ("unstained_owner", "_unstainName"),
                    ("auto_fluorescence", "_isAutoFluor"),
                    ("disabled", "_isDisable"),
                ] {
                    assert_eq!(fluor["value"][actual], stored[source]);
                }
            }
        }
        project.validate_full().unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), project_before);
        assert_eq!(std::fs::read(source).unwrap(), source_before);
    }
}

#[test]
fn metadata_recovery_does_not_adopt_spectral_controls_or_apply_gain_contexts() {
    for name in [
        "native-distinct-calibration.ncf",
        "general-distinct-calibration.ncf",
        "calibration-duplicate-key.ncf",
        "fluorochrome-wrong-class.ncf",
        "saved-palettes-distinct.ncf",
        "saved-palettes-invalid-list.ncf",
    ] {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("snapshot.flowforge");
        ncf_workspace::import_new(&fixtures().join(name), &path).unwrap();
        let project = Project::open(&path, false).unwrap();
        let (session, _) = project.load_workspace(None).unwrap();
        assert!(session.spectral_specimens.is_empty());
        for sample in &session.samples {
            assert!(sample.spectral_control.is_none());
            assert!(sample.compensation_source_id.is_none());
            let provenance: Value =
                serde_json::from_str(&sample.original.metadata[ncf_workspace::METADATA_KEY])
                    .unwrap();
            let archived = &provenance["saved_spectral_metadata"];
            assert_eq!(archived["recipe"], "ncf-saved-spectral-metadata-v1");
            assert_eq!(archived["calibration_applied"], false);
            assert_eq!(archived["palette_adopted"], false);
            let stream = provenance["stream_id"].as_str().unwrap();
            let report =
                serde_json::to_value(project.ncf_spectral_report(stream).unwrap()).unwrap();
            assert_eq!(archived["applied_references"], report["model"]);
            assert_eq!(archived["recipient_setup"], report["saved_setup"]);
            let report = serde_json::to_value(project.ncf_model_report(stream).unwrap()).unwrap();
            assert_eq!(
                archived["control_references"],
                report["model"]["saved_states"]["control_spectral"]
            );
            assert!(
                sample
                    .compensation_state
                    .as_ref()
                    .unwrap()
                    .residual_full_matrix
            );
        }
        let saved = session.export_project().unwrap();
        assert_eq!(
            project
                .load_workspace(None)
                .unwrap()
                .0
                .export_project()
                .unwrap(),
            saved
        );
        project.validate_full().unwrap();
    }
}

#[test]
fn unstained_source_identity_survives_rename_and_missing_old_name_never_uses_display_name() {
    use sha2::{Digest, Sha256};
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("names.flowforge");
    let mut project = Project::create(&path).unwrap();
    let streams = project
        .import_path(
            &fixtures().join("native-distinct-calibration.ncf"),
            BatchLimits::default(),
            |_| true,
        )
        .unwrap();
    let before =
        serde_json::to_value(project.ncf_control_setup_report(&streams[0], 101).unwrap()).unwrap();
    let negative = project
        .samples()
        .unwrap()
        .into_iter()
        .find(|s| s.name == "Cells")
        .unwrap();
    project
        .rename_sample(&negative.sample_id, "Editable label is not source dye")
        .unwrap();
    let after =
        serde_json::to_value(project.ncf_control_setup_report(&streams[0], 101).unwrap()).unwrap();
    assert_eq!(before, after);
    project.validate_full().unwrap();
    drop(project);
    // Exercise the old descriptor's absent field with a matching descriptor
    // checksum. Only this read-only projection is under test after the mutation.
    let db = rusqlite::Connection::open(&path).unwrap();
    let text: String = db
        .query_row(
            "SELECT descriptor FROM streams WHERE id=?1",
            [&negative.stream_id],
            |r| r.get(0),
        )
        .unwrap();
    let mut descriptor: Value = serde_json::from_str(&text).unwrap();
    assert!(descriptor
        .as_object_mut()
        .unwrap()
        .remove("source_sample_name")
        .is_some());
    let text = serde_json::to_string(&descriptor).unwrap();
    let digest = format!("{:x}", Sha256::digest(text.as_bytes()));
    db.execute(
        "UPDATE streams SET descriptor=?1,descriptor_sha256=?2 WHERE id=?3",
        rusqlite::params![text, digest, negative.stream_id],
    )
    .unwrap();
    drop(db);
    let project = Project::open(&path, false).unwrap();
    let report =
        serde_json::to_value(project.ncf_control_setup_report(&streams[0], 101).unwrap()).unwrap();
    let row = report["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["saved"]["sample_id"] == 10)
        .unwrap();
    assert!(row["spectral"]["dye"].is_null());
    assert_eq!(row["spectral"]["dye_status"], "missing_source_sample_name");
    assert_eq!(row["spectral"]["dye_basis"], "source_sample_name");
}
