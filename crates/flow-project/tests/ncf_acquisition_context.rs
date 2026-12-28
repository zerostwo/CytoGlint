//! End-to-end acquisition calibration checks against independently authored
//! normal-equation oracles, not expectations computed by the Rust solver.
use flow_core::typed_fcs::BatchLimits;
use flow_project::{ncf_workspace, Project, SourceDescriptor};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    process::Command,
};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-acquisition-context")
}
fn manifest() -> Value {
    serde_json::from_slice(&std::fs::read(fixtures().join("manifest.json")).unwrap()).unwrap()
}
fn hash(path: &Path) -> String {
    format!("{:x}", Sha256::digest(std::fs::read(path).unwrap()))
}
fn close(actual: &[u8], expected: &Value) {
    let expected = expected.as_array().unwrap();
    assert_eq!(actual.len(), expected.len() * 4);
    for (bytes, expected) in actual.chunks_exact(4).zip(expected) {
        let actual = f64::from(f32::from_le_bytes(bytes.try_into().unwrap()));
        let expected = expected.as_f64().unwrap();
        assert!(
            (actual - expected).abs() <= 2e-5 + 2e-6 * expected.abs(),
            "{actual} != {expected}"
        );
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
fn effective_source_context_and_acquired_outputs_match_independent_fixtures() {
    for (name, case) in manifest()["fixtures"].as_object().unwrap() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("acquired.flowforge");
        let source = fixtures().join(name);
        assert_eq!(hash(&source), case["sha256"].as_str().unwrap());
        let stream = import(&source, &path);
        let before = hash(&path);
        let p = Project::open(&path, false).unwrap();
        let baseline = serde_json::to_value(p.ncf_spectral_report(&stream).unwrap()).unwrap();
        match case["authored"]["reference_missing"].as_str() {
            Some("qc") => {
                for pulse in ["height", "area"] {
                    assert_eq!(
                        baseline["model"][pulse]["channel_parameter_qc_gain_coefficients"]
                            ["status"],
                        "missing"
                    );
                }
            }
            Some("lasers") => {
                for key in ["laser_powers", "laser_power_percentages"] {
                    assert_eq!(baseline["model"]["calibration"][key]["status"], "missing");
                }
            }
            Some("gains") => assert_eq!(
                baseline["model"]["calibration"]["channel_gains"]["status"],
                "missing"
            ),
            _ => (),
        }
        let effective =
            serde_json::to_value(p.ncf_effective_acquisition_report(&stream).unwrap()).unwrap();
        // Source identity hashes the consistent SQLite backup (including WAL),
        // rather than the original file's SQLite header bytes.
        assert_eq!(
            effective["source_sha256"], baseline["source_sha256"],
            "{name}"
        );
        assert_eq!(
            effective["graph_sha256"], case["source"]["graph_sha256"],
            "{name}"
        );
        let context = &effective["context"];
        // These authored graphs all enable BL1/2/3, even when a plotted
        // parameter is hidden/skipped. Import membership is independently
        // derived from the FL config and physically present blue laser.
        assert_eq!(context["import_channels"]["status"], "decoded", "{name}");
        assert_eq!(
            context["import_channels"]["value"]["enabled_channel_ids"],
            serde_json::json!([1, 2, 3]),
            "{name}"
        );
        assert_eq!(
            context["import_channels"]["value"]["present_laser_ids"],
            serde_json::json!([1]),
            "{name}"
        );
        let identity = &context["import_instrument"]["value"];
        assert_eq!(context["import_instrument"]["status"], "decoded", "{name}");
        assert_eq!(identity["full"]["status"], "decoded", "{name}");
        assert_eq!(identity["full"]["value"]["kind"], "full", "{name}");
        assert_eq!(
            identity["full"]["value"]["config_name"]["status"], "missing",
            "{name}"
        );
        assert_eq!(
            identity["full"]["value"]["advanteon_type"]["status"], "missing",
            "{name}"
        );
        assert_eq!(identity["lite"]["status"], "missing", "{name}");
        let wanted = &case["effective"];
        assert_eq!(
            context["linear_gain"]["value"], wanted["linear_gain"],
            "{name}: {context}"
        );
        assert_eq!(context["gains"]["status"], "decoded", "{name}: {context}");
        assert_eq!(
            context["gains"]["value"]["channel_gains"], wanted["channel_gains"],
            "{name}: {context}"
        );
        for pulse in ["height", "area"] {
            assert_eq!(
                context["selection"][format!("{pulse}_parameters")]["value"],
                wanted["selected_parameters"][pulse],
                "{name}: {context}"
            );
        }
        assert_eq!(context["lasers"]["status"], "decoded", "{name}: {context}");
        assert_eq!(
            context["lasers"]["value"]["target"]["laser_powers"], wanted["laser_powers"],
            "{name}"
        );
        assert_eq!(
            context["lasers"]["value"]["target"]["laser_power_percentages"],
            wanted["laser_power_percentages"],
            "{name}"
        );
        if case["status"] == "error" {
            assert_eq!(context["qc"]["status"], "invalid", "{name}: {context}");
            assert!(
                p.ncf_acquired_spectral_report(&stream, None).is_err(),
                "{name}"
            );
            assert!(p
                .read_ncf_acquired_spectral(&stream, None, "spectral-height", 0, 0..4)
                .is_err());
        } else {
            assert_eq!(context["qc"]["status"], "decoded", "{name}: {context}");
            for pulse in ["height", "area"] {
                assert_eq!(context["qc"]["value"][pulse], wanted["qc"][pulse], "{name}");
            }
            let report =
                serde_json::to_value(p.ncf_acquired_spectral_report(&stream, None).unwrap())
                    .unwrap();
            let basis = &report["calibration"]["acquired_basis"];
            assert_eq!(
                basis["source_sha256"], baseline["source_sha256"],
                "{name}: {report}"
            );
            assert_eq!(basis["graph_sha256"], case["source"]["graph_sha256"]);
            assert_eq!(basis["stream_id"], stream);
            assert_eq!(basis["context_sha256"].as_str().unwrap().len(), 64);
            assert_eq!(
                basis["qc_origin"],
                if case["status"] == "unavailable" {
                    "not_required_empty_references"
                } else if wanted["qc_fallback"] == true {
                    "retained_reference_maps"
                } else {
                    "saved_acquisition_rows"
                },
                "{name}: {basis}"
            );
            if case["status"] == "unavailable" {
                assert_ne!(report["height"]["status"], "ready", "{name}: {report}");
                assert_ne!(report["area"]["status"], "ready");
                for stage in ["spectral-height", "spectral-area", "spectral-residual"] {
                    assert!(
                        p.read_ncf_acquired_spectral(&stream, None, stage, 0, 0..4)
                            .is_err(),
                        "{name}"
                    );
                }
            } else {
                for pulse in ["height", "area"] {
                    assert_eq!(report[pulse]["status"], "ready", "{name}: {report}");
                    for (index, reference) in report["model"][pulse]["spectra"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .enumerate()
                    {
                        let expected = &case["calibrated_recipe"][pulse]["dyes"][index]["values"];
                        for (a, e) in reference["values"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .zip(expected.as_array().unwrap())
                        {
                            assert!(
                                (a.as_f64().unwrap() - e.as_f64().unwrap()).abs() < 1e-12,
                                "{name}/{pulse}: {a} != {e}"
                            );
                        }
                    }
                }
                for (stage, expected) in [
                    ("spectral-height", &case["expected_spectral"]["height"]),
                    ("spectral-area", &case["expected_spectral"]["area"]),
                    ("spectral-residual", &case["expected_residual"]),
                ] {
                    for (column, expected) in expected["streams"][0]["columns"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .enumerate()
                    {
                        let (block, _) = p
                            .read_ncf_acquired_spectral(&stream, None, stage, column, 0..4)
                            .unwrap();
                        close(block.bytes(), &expected["f64_values"]);
                        let (slice, _) = p
                            .read_ncf_acquired_spectral(&stream, None, stage, column, 1..3)
                            .unwrap();
                        close(
                            slice.bytes(),
                            &Value::Array(
                                expected["f64_values"].as_array().unwrap()[1..3].to_vec(),
                            ),
                        );
                    }
                }
            }
        }
        for (index, column) in case["source"]["streams"][0]["columns"]
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
        {
            let (block, _) = p.read_ncf_derived(&stream, "decoded", index, 0, 4).unwrap();
            let words: Vec<_> = block
                .bytes()
                .chunks_exact(4)
                .map(|v| v.iter().map(|b| format!("{b:02x}")).collect::<String>())
                .collect();
            assert_eq!(
                serde_json::to_value(words).unwrap(),
                column["restored_f32_le_words"]
            );
        }
        assert_eq!(
            serde_json::to_value(p.ncf_spectral_report(&stream).unwrap()).unwrap(),
            baseline
        );
        drop(p);
        assert_eq!(
            hash(&path),
            before,
            "{name}: read-only preview modified the store"
        );
        assert_eq!(hash(&source), case["sha256"].as_str().unwrap());
    }
}

#[test]
fn acquired_cli_matches_api_and_rejects_out_of_range_without_creating_output() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("cli.flowforge");
    let stream = import(&fixtures().join("modern-explicit-qc.ncf"), &path);
    let before = hash(&path);
    let p = Project::open(&path, false).unwrap();
    let cli = env!("CARGO_BIN_EXE_flow-project");
    for (command, expected) in [
        (
            "effective-acquisition-report",
            serde_json::to_value(p.ncf_effective_acquisition_report(&stream).unwrap()).unwrap(),
        ),
        (
            "acquired-spectral-report",
            serde_json::to_value(p.ncf_acquired_spectral_report(&stream, None).unwrap()).unwrap(),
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
            expected
        );
    }
    let output = temp.path().join("out.bin");
    let result = Command::new(cli)
        .args([
            "read-acquired-analysis",
            path.to_str().unwrap(),
            &stream,
            "sample",
            "spectral-residual",
            "3",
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
        .read_ncf_acquired_spectral(&stream, None, "spectral-residual", 3, 1..3)
        .unwrap();
    assert_eq!(std::fs::read(&output).unwrap(), block.bytes());
    let invalid = temp.path().join("invalid.bin");
    let result = Command::new(cli)
        .args([
            "read-acquired-analysis",
            path.to_str().unwrap(),
            &stream,
            "sample",
            "spectral-height",
            "0",
            "3",
            "2",
            invalid.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(!result.status.success());
    assert!(!invalid.exists());
    assert!(matches!(
        p.descriptor(&stream).unwrap(),
        SourceDescriptor::Ncf(_)
    ));
    drop(p);
    assert_eq!(hash(&path), before);
}

#[test]
fn effective_acquisition_provenance_survives_workspace_save_without_applying_it() {
    for name in [
        "modern-explicit-qc.ncf",
        "qc-incomplete.ncf",
        "reference-qc-missing.ncf",
    ] {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("workspace.flowforge");
        ncf_workspace::import_new(&fixtures().join(name), &path).unwrap();
        let mut p = Project::open(&path, true).unwrap();
        let (session, _) = p.load_workspace(None).unwrap();
        assert_eq!(session.samples.len(), 1);
        let sample = &session.samples[0];
        let before: Value =
            serde_json::from_str(&sample.original.metadata[ncf_workspace::METADATA_KEY]).unwrap();
        let stream = before["stream_id"].as_str().unwrap();
        let effective =
            serde_json::to_value(p.ncf_effective_acquisition_report(stream).unwrap()).unwrap();
        assert_eq!(before["saved_effective_acquisition"]["status"], "decoded");
        assert_eq!(before["saved_effective_acquisition"]["value"], effective);
        assert_eq!(
            before["saved_spectral_metadata"]["calibration_applied"],
            false
        );
        assert_eq!(
            before["saved_spectral_metadata"]["applied_references"],
            serde_json::to_value(p.ncf_spectral_report(stream).unwrap()).unwrap()["model"]
        );
        let raw_before = session.export_project().unwrap();
        p.save_workspace(&session, None).unwrap();
        drop(p);
        let p = Project::open(&path, false).unwrap();
        let (reopened, _) = p.load_workspace(None).unwrap();
        assert_eq!(reopened.export_project().unwrap(), raw_before);
        let after: Value = serde_json::from_str(
            &reopened.samples[0].original.metadata[ncf_workspace::METADATA_KEY],
        )
        .unwrap();
        assert_eq!(after, before);
        p.validate_full().unwrap();
    }
}
