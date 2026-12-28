use flow_core::typed_fcs::BatchLimits;
use flow_project::{ncf_workspace, Project};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    process::Command,
};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-spectral-control-load")
}
fn manifest() -> Value {
    serde_json::from_slice(&std::fs::read(fixtures().join("manifest.json")).unwrap()).unwrap()
}
fn hash(path: &Path) -> String {
    format!("{:x}", Sha256::digest(std::fs::read(path).unwrap()))
}
fn close(bytes: &[u8], wanted: &Value) {
    let wanted = wanted.as_array().unwrap();
    assert_eq!(bytes.len(), wanted.len() * 4);
    for (b, e) in bytes.chunks_exact(4).zip(wanted) {
        let a = f64::from(f32::from_le_bytes(b.try_into().unwrap()));
        let e = e.as_f64().unwrap();
        assert!((a - e).abs() <= 2e-5 + 2e-6 * e.abs(), "{a} != {e}");
    }
}
fn import(source: &Path, path: &Path) -> String {
    let mut p = Project::create(path).unwrap();
    let streams = p
        .import_path(source, BatchLimits::default(), |_| true)
        .unwrap();
    assert_eq!(streams.len(), 1);
    streams[0].clone()
}

#[test]
fn saved_local_load_defaults_and_numeric_outputs_follow_ordered_source_contract() {
    for (name, case) in manifest()["fixtures"].as_object().unwrap() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("control.flowforge");
        let source = fixtures().join(name);
        assert_eq!(hash(&source), case["sha256"].as_str().unwrap());
        let stream = import(&source, &path);
        let before = hash(&path);
        let p = Project::open(&path, false).unwrap();
        let original = serde_json::to_value(p.ncf_spectral_report(&stream).unwrap()).unwrap();
        if case["status"] == "ordinary_owner_rejected" {
            assert!(p.ncf_control_load_report(&stream).is_err());
            assert!(p.ncf_control_spectral_report(&stream).is_err());
            assert!(p
                .read_ncf_control_spectral(&stream, "spectral-height", 0, 0..4)
                .is_err());
        } else {
            let load = p.ncf_control_load_report(&stream).unwrap();
            let prep = serde_json::to_value(&load.prepared).unwrap();
            assert_eq!(load.owner_group_id, 101);
            assert_eq!(
                load.source_sha256,
                original["source_sha256"].as_str().unwrap()
            );
            assert_eq!(
                load.graph_sha256,
                case["source"]["graph_sha256"].as_str().unwrap()
            );
            assert_eq!(
                serde_json::to_value(&load.document_sha256).unwrap(),
                case["document_sha256"]
            );
            assert_eq!(prep["applied_original"], original["model"], "{name}");
            assert_eq!(
                prep["applied_original"]["calibration"]["spectra_normal_to_data_peak"]["value"],
                false
            );
            assert_eq!(
                prep["applied_original"]["calibration"]["origin_channel_gains"]["status"],
                "null"
            );
            assert_eq!(
                prep["applied_after_defaults"]["calibration"]["spectra_normal_to_data_peak"]
                    ["value"],
                true
            );
            assert_eq!(
                prep["applied_after_defaults"]["calibration"]["origin_channel_gains"]["value"],
                case["applied_after_origin"]
            );
            let report = p.ncf_control_spectral_report(&stream).unwrap();
            let audit = report.control_load.as_ref().unwrap();
            assert_eq!(audit.owner_group_id, 101);
            assert_eq!(
                audit.preparation_sha256,
                format!(
                    "{:x}",
                    Sha256::digest(serde_json::to_vec(&load.prepared).unwrap())
                )
            );
            let report = serde_json::to_value(report).unwrap();
            if case["status"] == "ready" {
                assert_eq!(report["projection_status"], "decoded", "{name}: {report}");
                assert_eq!(report["model"], prep["local_spectral"]["value"]);
                assert_eq!(
                    report["model"]["calibration"]["spectra_normal_to_data_peak"]["value"],
                    false
                );
                let origin = &report["model"]["calibration"]["origin_channel_gains"];
                if case["local_origin"].is_null() {
                    assert_eq!(origin["status"], "null");
                } else {
                    assert_eq!(origin["value"], case["local_origin"]);
                }
                for (pulse, stage) in [("height", "spectral-height"), ("area", "spectral-area")] {
                    assert_eq!(report[pulse]["status"], "ready", "{name}: {report}");
                    for (i, dye) in case["selected_recipe"][pulse]["dyes"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .enumerate()
                    {
                        assert_eq!(
                            report["model"][pulse]["spectra"][i]["values"],
                            dye["values"]
                        );
                    }
                    for (i, col) in case["expected_spectral"][pulse]["streams"][0]["columns"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .enumerate()
                    {
                        let (block, read) = p
                            .read_ncf_control_spectral(&stream, stage, i, 0..4)
                            .unwrap();
                        close(block.bytes(), &col["f64_values"]);
                        assert_eq!(
                            read.control_load.unwrap().preparation_sha256,
                            report["control_load"]["preparation_sha256"]
                                .as_str()
                                .unwrap()
                        );
                        let (slice, _) = p
                            .read_ncf_control_spectral(&stream, stage, i, 1..3)
                            .unwrap();
                        close(
                            slice.bytes(),
                            &Value::Array(col["f64_values"].as_array().unwrap()[1..3].to_vec()),
                        );
                    }
                }
                if case.get("expected_residual").is_some() {
                    assert_eq!(report["residual"]["status"], "ready");
                    for (i, col) in case["expected_residual"]["streams"][0]["columns"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .enumerate()
                    {
                        let (block, _) = p
                            .read_ncf_control_spectral(&stream, "spectral-residual", i, 0..4)
                            .unwrap();
                        close(block.bytes(), &col["f64_values"]);
                    }
                } else {
                    assert_ne!(report["residual"]["status"], "ready");
                    assert!(p
                        .read_ncf_control_spectral(&stream, "spectral-residual", 0, 0..4)
                        .is_err());
                    if case["selected_residual"] == "empty" {
                        assert_eq!(prep["local_residual"]["status"], "decoded");
                        assert_eq!(
                            prep["local_residual"]["value"]["parameters"],
                            serde_json::json!([])
                        );
                    } else {
                        assert_eq!(prep["local_residual"]["status"], "invalid");
                    }
                }
            } else {
                assert_eq!(
                    report["projection_status"], case["status"],
                    "{name}: {report}"
                );
                assert!(report["model"].is_null());
                for stage in ["spectral-height", "spectral-area", "spectral-residual"] {
                    assert!(p
                        .read_ncf_control_spectral(&stream, stage, 0, 0..4)
                        .is_err());
                }
            }
        }
        // Every malformed/absent local state leaves the separately saved applied
        // model and its computed outputs available and unchanged.
        for (pulse, stage) in [("height", "spectral-height"), ("area", "spectral-area")] {
            for (i, col) in case["expected_applied"][pulse]["streams"][0]["columns"]
                .as_array()
                .unwrap()
                .iter()
                .enumerate()
            {
                let (block, _) = p.read_ncf_spectral(&stream, stage, i, 0, 4).unwrap();
                close(block.bytes(), &col["f64_values"]);
            }
        }
        assert_eq!(
            serde_json::to_value(p.ncf_spectral_report(&stream).unwrap()).unwrap(),
            original
        );
        drop(p);
        assert_eq!(hash(&path), before);
        assert_eq!(hash(&source), case["sha256"].as_str().unwrap());
    }
}

#[test]
fn control_cli_reports_and_reads_match_api_and_invalid_local_does_not_create_output() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("cli.flowforge");
    let stream = import(&fixtures().join("explicit-local.ncf"), &path);
    let p = Project::open(&path, false).unwrap();
    let cli = env!("CARGO_BIN_EXE_flow-project");
    for (command, wanted) in [
        (
            "control-load-report",
            serde_json::to_value(p.ncf_control_load_report(&stream).unwrap()).unwrap(),
        ),
        (
            "control-spectral-report",
            serde_json::to_value(p.ncf_control_spectral_report(&stream).unwrap()).unwrap(),
        ),
    ] {
        let result = Command::new(cli)
            .args([command, path.to_str().unwrap(), &stream])
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&result.stdout).unwrap(),
            wanted
        );
    }
    let output = temp.path().join("out.bin");
    let result = Command::new(cli)
        .args([
            "read-control-spectral",
            path.to_str().unwrap(),
            &stream,
            "spectral-residual",
            "2",
            "1",
            "2",
            output.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let (block, _) = p
        .read_ncf_control_spectral(&stream, "spectral-residual", 2, 1..3)
        .unwrap();
    assert_eq!(std::fs::read(output).unwrap(), block.bytes());
    let invalid = temp.path().join("invalid.flowforge");
    let stream = import(&fixtures().join("invalid-local-references.ncf"), &invalid);
    let output = temp.path().join("unavailable.bin");
    let result = Command::new(cli)
        .args([
            "read-control-spectral",
            invalid.to_str().unwrap(),
            &stream,
            "spectral-height",
            "0",
            "0",
            "4",
            output.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(!result.status.success());
    assert!(!output.exists());
}

#[test]
fn prepared_control_provenance_roundtrips_without_replacing_applied_workspace_state() {
    for name in [
        "explicit-local.ncf",
        "fallback-missing.ncf",
        "invalid-local-references.ncf",
        "ordinary-owner.ncf",
    ] {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("workspace.flowforge");
        ncf_workspace::import_new(&fixtures().join(name), &path).unwrap();
        let mut p = Project::open(&path, true).unwrap();
        let (session, _) = p.load_workspace(None).unwrap();
        assert!(session.spectral_specimens.is_empty());
        assert_eq!(session.samples.len(), 1);
        let sample = &session.samples[0];
        let provenance: Value =
            serde_json::from_str(&sample.original.metadata[ncf_workspace::METADATA_KEY]).unwrap();
        let stream = provenance["stream_id"].as_str().unwrap();
        if name == "ordinary-owner.ncf" {
            assert!(provenance.get("saved_control_load_preparation").is_none());
        } else {
            let prepared = &provenance["saved_control_load_preparation"];
            assert_eq!(prepared["status"], "decoded");
            assert_eq!(
                prepared["value"],
                serde_json::to_value(p.ncf_control_load_report(stream).unwrap()).unwrap()
            );
        }
        assert_eq!(
            provenance["saved_spectral_metadata"]["applied_references"],
            serde_json::to_value(p.ncf_spectral_report(stream).unwrap()).unwrap()["model"]
        );
        assert!(sample.spectral_control.is_none());
        let original = session.export_project().unwrap();
        p.save_workspace(&session, None).unwrap();
        drop(p);
        let p = Project::open(&path, false).unwrap();
        let (reopened, _) = p.load_workspace(None).unwrap();
        assert_eq!(reopened.export_project().unwrap(), original);
        p.validate_full().unwrap();
    }
}
