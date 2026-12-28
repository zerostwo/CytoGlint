use flow_core::{
    ncf_spectral_transition::{SavedGainTarget, SavedLaserTarget},
    typed_fcs::BatchLimits,
};
use flow_project::{
    ncf_calibration::{NcfCalibrationOperation as Operation, NcfCalibrationRequest as Request},
    ncf_workspace, Project, SourceDescriptor,
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    process::Command,
};

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/ncf-spectral-metadata/native-distinct-calibration.ncf")
}
fn map(values: &[(&str, f64)]) -> BTreeMap<String, f64> {
    values.iter().map(|(k, v)| ((*k).into(), *v)).collect()
}
fn gain_request() -> Request {
    Request {
        owner_id: None,
        operations: vec![Operation::Gains(SavedGainTarget {
            linear_gain: true,
            channel_gains: Some(map(&[("BL1", 236.), ("BL2", 119.), ("BL3", 120.)])),
            height_qc: None,
            area_qc: None,
        })],
    }
}
fn import(path: &Path) -> String {
    let mut p = Project::create(path).unwrap();
    p.import_path(&fixture(),BatchLimits::default(), |_| true).unwrap().into_iter().find(|stream| {
        matches!(p.descriptor(stream).unwrap(),SourceDescriptor::Ncf(d) if d.sc_id == 7)
    }).unwrap()
}
fn hash(path: &Path) -> String {
    format!("{:x}", Sha256::digest(std::fs::read(path).unwrap()))
}
fn floats(bytes: &[u8]) -> Vec<f64> {
    bytes
        .chunks_exact(4)
        .map(|b| f64::from(f32::from_le_bytes(b.try_into().unwrap())))
        .collect()
}
fn close(actual: &[f64], expected: &[f64]) {
    assert_eq!(actual.len(), expected.len());
    for (a, e) in actual.iter().zip(expected) {
        assert!((a - e).abs() <= 2e-5 + 2e-6 * e.abs(), "{a} != {e}");
    }
}
// Independent two-variable normal equations for columns [1,0,0.5] and
// [0,1,1]. No production solver or calibration helper is called here.
fn expected_outputs() -> [Vec<f64>; 4] {
    let detectors = [
        [11.25, 4.5, 9.25],
        [-2.5, 17.25, -5.75],
        [43.125, -8.5, 6.5],
        [7.75, 2.125, 21.25],
    ];
    let mut out: [Vec<f64>; 4] = std::array::from_fn(|_| vec![]);
    for d in detectors {
        for (pulse, scale) in [(0, 1.), (1, 1.25)] {
            let bx = (d[0] + 0.5 * d[2]) * scale;
            let by = (d[1] + d[2]) * scale;
            out[pulse * 2].push((2. * bx - 0.5 * by) / 2.25);
            out[pulse * 2 + 1].push((1.25 * by - 0.5 * bx) / 2.25);
        }
    }
    out
}

#[test]
fn explicit_gain_preview_matches_independent_ls_and_residual_without_writing_source() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("preview.flowforge");
    let stream = import(&path);
    let store_hash = hash(&path);
    let source_hash = hash(&fixture());
    let p = Project::open(&path, false).unwrap();
    let original = serde_json::to_value(p.ncf_spectral_report(&stream).unwrap()).unwrap();
    let request = gain_request();
    let report = p.ncf_calibrated_spectral_report(&stream, &request).unwrap();
    assert_eq!(report.recipe, "ncf-explicit-calibration-v1");
    assert_eq!(report.height.status, "ready");
    assert_eq!(report.area.status, "ready");
    assert_eq!(report.residual.status, "ready");
    let audit = report.calibration.as_ref().unwrap();
    assert_eq!(audit.steps.len(), 1);
    assert!(audit.steps[0].changed);
    assert_eq!(audit.steps[0].operation, "gains");
    assert_eq!(
        audit.request_sha256,
        format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&request).unwrap())
        )
    );
    let model = report.model.as_ref().unwrap();
    for pulse in [&model.height, &model.area] {
        let pulse = pulse.as_ref().unwrap();
        close(pulse.spectra[0].values.as_ref().unwrap(), &[1., 0., 0.5]);
        close(pulse.spectra[1].values.as_ref().unwrap(), &[0., 1., 1.]);
    }
    close(
        model.height.as_ref().unwrap().backgrounds[0]
            .values
            .as_ref()
            .unwrap(),
        &[2., 2., 3.],
    );
    close(
        model.area.as_ref().unwrap().backgrounds[0]
            .values
            .as_ref()
            .unwrap(),
        &[8., 5., 6.],
    );
    assert_eq!(
        serde_json::to_value(&report.residual).unwrap()["operator"],
        original["residual"]["operator"]
    );
    let expected = expected_outputs();
    for (stage, family) in [("spectral-height", 0), ("spectral-area", 1)] {
        for column in 0..2 {
            let (block, read) = p
                .read_ncf_calibrated_spectral(&stream, &request, stage, column, 0..4)
                .unwrap();
            close(&floats(block.bytes()), &expected[family * 2 + column]);
            assert_eq!(
                read.calibration.unwrap().request_sha256,
                audit.request_sha256
            );
        }
    }
    // Original saved residual matrices remain fixed. Native execution rounds
    // the LS outputs to f32 before multiplying their independent inverse.
    for output in 0..4 {
        let (family, cross, denominator) = if output < 2 {
            (0, [0.1, 0.2], 0.98)
        } else {
            (2, [0.05, 0.15], 0.9925)
        };
        let desired: Vec<_> = (0..4)
            .map(|event| {
                let x = f64::from(expected[family][event] as f32);
                let y = f64::from(expected[family + 1][event] as f32);
                if output % 2 == 0 {
                    (x - cross[0] * y) / denominator
                } else {
                    (y - cross[1] * x) / denominator
                }
            })
            .collect();
        let (block, _) = p
            .read_ncf_calibrated_spectral(&stream, &request, "spectral-residual", output, 0..4)
            .unwrap();
        close(&floats(block.bytes()), &desired);
        let (slice, _) = p
            .read_ncf_calibrated_spectral(&stream, &request, "spectral-residual", output, 1..3)
            .unwrap();
        close(&floats(slice.bytes()), &desired[1..3]);
    }
    assert_eq!(
        serde_json::to_value(p.ncf_spectral_report(&stream).unwrap()).unwrap(),
        original
    );
    drop(p);
    assert_eq!(hash(&path), store_hash);
    assert_eq!(hash(&fixture()), source_hash);
}

#[test]
fn invalidation_makes_calibrated_outputs_unavailable_and_failed_requests_are_atomic() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("invalid.flowforge");
    let stream = import(&path);
    let before = hash(&path);
    let p = Project::open(&path, false).unwrap();
    let original = serde_json::to_value(p.ncf_spectral_report(&stream).unwrap()).unwrap();
    let laser = Operation::Lasers(SavedLaserTarget {
        laser_powers: Some(map(&[("Blue", 200.)])),
        laser_power_percentages: Some(map(&[("Blue", 11.2)])),
    });
    let mut mode = gain_request();
    if let Operation::Gains(target) = &mut mode.operations[0] {
        target.linear_gain = false;
    }
    for request in [
        Request {
            owner_id: None,
            operations: vec![laser],
        },
        mode,
    ] {
        let report = p.ncf_calibrated_spectral_report(&stream, &request).unwrap();
        assert_eq!(report.height.status, "invalid");
        assert_eq!(report.area.status, "invalid");
        assert_ne!(report.residual.status, "ready");
        for stage in ["spectral-height", "spectral-area", "spectral-residual"] {
            assert!(p
                .read_ncf_calibrated_spectral(&stream, &request, stage, 0, 0..4)
                .is_err());
        }
    }
    let mut failed = gain_request();
    failed.operations.push(Operation::Lasers(SavedLaserTarget {
        laser_powers: Some(map(&[("Blue", f64::NAN)])),
        laser_power_percentages: None,
    }));
    assert!(p.ncf_calibrated_spectral_report(&stream, &failed).is_err());
    for operations in [vec![], vec![gain_request().operations.remove(0); 17]] {
        assert!(p
            .ncf_calibrated_spectral_report(
                &stream,
                &Request {
                    owner_id: None,
                    operations
                }
            )
            .is_err());
    }
    assert_eq!(
        serde_json::to_value(p.ncf_spectral_report(&stream).unwrap()).unwrap(),
        original
    );
    drop(p);
    assert_eq!(hash(&path), before);
}

#[test]
fn explicit_owner_scope_uses_owner_reference_and_preserves_request_order() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("owner.flowforge");
    let stream = import(&path);
    let p = Project::open(&path, false).unwrap();
    let original = p.ncf_owner_spectral_report(&stream, 101).unwrap();
    let request = Request {
        owner_id: Some(101),
        operations: vec![
            Operation::Gains(SavedGainTarget {
                linear_gain: true,
                channel_gains: None,
                height_qc: None,
                area_qc: None,
            }),
            Operation::Lasers(SavedLaserTarget {
                laser_powers: None,
                laser_power_percentages: None,
            }),
        ],
    };
    let report = p.ncf_calibrated_spectral_report(&stream, &request).unwrap();
    assert_eq!(report.model_owner_id, Some(101));
    assert_eq!(
        report.model.as_ref().unwrap().height,
        original.model.as_ref().unwrap().height
    );
    let audit = report.calibration.unwrap();
    assert_eq!(
        audit
            .steps
            .iter()
            .map(|s| s.operation.as_str())
            .collect::<Vec<_>>(),
        vec!["gains", "lasers"]
    );
    assert!(!audit.steps[0].changed);
    assert!(audit.steps[1].changed);
}

#[test]
fn acquisition_projection_survives_workspace_save_and_reopen_without_invented_values() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("workspace.flowforge");
    ncf_workspace::import_new(&fixture(), &path).unwrap();
    let mut p = Project::open(&path, true).unwrap();
    let (session, _) = p.load_workspace(None).unwrap();
    let mut expected = vec![];
    for sample in &session.samples {
        let provenance: Value =
            serde_json::from_str(&sample.original.metadata[ncf_workspace::METADATA_KEY]).unwrap();
        let stream = provenance["stream_id"].as_str().unwrap();
        let report =
            serde_json::to_value(p.ncf_acquisition_calibration_report(stream).unwrap()).unwrap();
        assert_eq!(report["status"], "decoded");
        assert_eq!(report["value"]["linear_gain"]["status"], "missing");
        assert_eq!(report, provenance["saved_acquisition_calibration"]);
        expected.push(provenance);
    }
    p.save_workspace(&session, None).unwrap();
    drop(p);
    let p = Project::open(&path, false).unwrap();
    let (session, _) = p.load_workspace(None).unwrap();
    for (sample, wanted) in session.samples.iter().zip(expected) {
        let actual: Value =
            serde_json::from_str(&sample.original.metadata[ncf_workspace::METADATA_KEY]).unwrap();
        assert_eq!(actual, wanted);
    }
    p.validate_full().unwrap();
}

#[test]
fn cli_reports_and_bounded_reads_match_api_and_reject_omitted_target_fields() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("cli.flowforge");
    let stream = import(&path);
    let before = hash(&path);
    let request_path = temp.path().join("request.json");
    std::fs::write(&request_path, serde_json::to_vec(&gain_request()).unwrap()).unwrap();
    let cli = env!("CARGO_BIN_EXE_flow-project");
    let report = Command::new(cli)
        .args([
            "spectral-calibration-report",
            path.to_str().unwrap(),
            &stream,
            request_path.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(
        report.status.success(),
        "{}",
        String::from_utf8_lossy(&report.stderr)
    );
    let report: Value = serde_json::from_slice(&report.stdout).unwrap();
    assert_eq!(report["height"]["status"], "ready");
    let output = temp.path().join("calibrated.bin");
    let read = Command::new(cli)
        .args([
            "read-calibrated-analysis",
            path.to_str().unwrap(),
            &stream,
            request_path.to_str().unwrap(),
            "spectral-residual",
            "0",
            "1",
            "2",
            output.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(
        read.status.success(),
        "{}",
        String::from_utf8_lossy(&read.stderr)
    );
    let p = Project::open(&path, false).unwrap();
    let (expected, _) = p
        .read_ncf_calibrated_spectral(&stream, &gain_request(), "spectral-residual", 0, 1..3)
        .unwrap();
    assert_eq!(std::fs::read(output).unwrap(), expected.bytes());
    let report = Command::new(cli)
        .args([
            "acquisition-calibration-report",
            path.to_str().unwrap(),
            &stream,
        ])
        .output()
        .unwrap();
    assert!(report.status.success());
    let report: Value = serde_json::from_slice(&report.stdout).unwrap();
    assert_eq!(
        report,
        serde_json::to_value(p.ncf_acquisition_calibration_report(&stream).unwrap()).unwrap()
    );
    std::fs::write(
        &request_path,
        r#"{"owner_id":null,"operations":[{"operation":"gains","target":{"linear_gain":true}}]}"#,
    )
    .unwrap();
    let rejected = Command::new(cli)
        .args([
            "spectral-calibration-report",
            path.to_str().unwrap(),
            &stream,
            request_path.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(!rejected.status.success());
    assert!(String::from_utf8_lossy(&rejected.stderr).contains("missing field"));
    drop(p);
    assert_eq!(hash(&path), before);
}
