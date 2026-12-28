use flow_core::typed_fcs::BatchLimits;
use flow_project::{Project, SourceDescriptor};
use rusqlite::{params, Connection};
use serde_json::Value;
use std::path::{Path, PathBuf};
fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-spectral")
}
fn manifest() -> Value {
    serde_json::from_slice(&std::fs::read(fixtures().join("manifest.json")).unwrap()).unwrap()
}
fn close(actual: &[u8], expected: &Value, label: &str) {
    let wanted = expected.as_array().unwrap();
    assert_eq!(actual.len(), wanted.len() * 4);
    for (bytes, want) in actual.chunks_exact(4).zip(wanted) {
        let x = f64::from(f32::from_le_bytes(bytes.try_into().unwrap()));
        let y = want.as_f64().unwrap();
        assert!(
            x.is_finite() && (x - y).abs() <= 2e-5 + 2e-6 * y.abs(),
            "{label}: actual {x}, expected {y}"
        );
    }
}
#[test]
fn archived_spectral_models_match_independent_numeric_oracles_and_keep_sources() {
    for (name, case) in manifest()["fixtures"].as_object().unwrap() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("test.flowforge");
        let mut project = Project::create(&path).unwrap();
        let ids = project
            .import_path(
                &fixtures().join(name),
                BatchLimits {
                    max_events: 2,
                    buffer_bytes: 1024,
                },
                |_| true,
            )
            .unwrap();
        let raw_before = project.validate_full().unwrap().source_values;
        let original = std::fs::read(&path).unwrap();
        for id in ids {
            let SourceDescriptor::Ncf(d) = project.descriptor(&id).unwrap() else {
                panic!()
            };
            let report = project.ncf_spectral_report(&id).unwrap();
            for (pulse, actual) in [("height", &report.height), ("area", &report.area)] {
                let expected = &case["expected_spectral"][pulse];
                if report.projection_status == "invalid" {
                    assert!(
                        case["expected_spectral"]
                            .as_object()
                            .unwrap()
                            .values()
                            .any(|p| p["status"] == "invalid"),
                        "{name}: {report:?}"
                    );
                    assert_eq!(actual.status, "invalid");
                } else {
                    assert_eq!(
                        actual.status,
                        expected["status"].as_str().unwrap(),
                        "{name} {pulse}: {report:?}"
                    );
                }
                let mode = format!("spectral-{pulse}");
                if actual.status != "ready" {
                    assert!(project
                        .read_ncf_spectral(&id, &mode, 0, 0, d.events as usize)
                        .is_err());
                    continue;
                }
                let prepared = actual.prepared.as_ref().unwrap();
                assert_eq!(
                    serde_json::to_value(&prepared.output_names).unwrap(),
                    expected["parameters"]
                );
                assert_eq!(
                    serde_json::to_value(&prepared.input_names).unwrap(),
                    expected["selected_channels"]
                );
                assert_eq!(
                    serde_json::to_value(&prepared.normalization_indices).unwrap(),
                    expected["normalization_indices"]
                );
                let oracle = expected["streams"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|s| s["table"] == d.source_table)
                    .unwrap();
                for (column, want) in oracle["columns"].as_array().unwrap().iter().enumerate() {
                    let (values, read) = project
                        .read_ncf_spectral(&id, &mode, column, 0, d.events as usize)
                        .unwrap();
                    close(values.bytes(), &want["f64_values"], name);
                    assert_eq!(read.events, d.events as usize);
                    assert_eq!(read.solves.len(), 1);
                    for first in 0..d.events {
                        let part = project
                            .read_ncf_spectral(&id, &mode, column, first, 1)
                            .unwrap()
                            .0;
                        assert_eq!(
                            part.bytes(),
                            &values.bytes()[first as usize * 4..first as usize * 4 + 4]
                        );
                    }
                }
            }
            if let Some(expected) = case.get("expected_residual") {
                assert_eq!(report.residual.status, "ready", "{name}");
                let oracle = expected["streams"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|s| s["table"] == d.source_table)
                    .unwrap();
                for (column, want) in oracle["columns"].as_array().unwrap().iter().enumerate() {
                    let (values, read) = project
                        .read_ncf_spectral(&id, "spectral-residual", column, 0, d.events as usize)
                        .unwrap();
                    close(values.bytes(), &want["f64_values"], name);
                    assert_eq!(
                        read.solves.len(),
                        2,
                        "Cross-pulse matrix must read both families"
                    );
                }
            }
        }
        assert_eq!(raw_before, project.validate_full().unwrap().source_values);
        assert_eq!(original, std::fs::read(&path).unwrap());
        drop(project);
        assert_eq!(
            Project::open(&path, false)
                .unwrap()
                .validate_full()
                .unwrap()
                .source_values,
            raw_before
        );
    }
}
#[test]
fn spectral_ranges_cross_batch_boundaries_without_reordering_or_source_writes() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("large.ncf");
    std::fs::copy(fixtures().join("ls-rectangular-height.ncf"), &source).unwrap();
    let c = Connection::open(&source).unwrap();
    // One independent constant detector event repeated beyond the solve batch.
    let count = 65_539;
    let raw: Vec<u8> = [12_f32, 6., 5., 1.]
        .iter()
        .flat_map(|v| (0..count).flat_map(move |_| v.to_le_bytes()))
        .collect();
    c.execute("DELETE FROM SampleDataData", []).unwrap();
    c.execute("INSERT INTO SampleDataData VALUES(91,0,?1)", [raw])
        .unwrap();
    c.execute("UPDATE SampleData SET Events=?1", [count])
        .unwrap();
    drop(c);
    let path = temp.path().join("p.flowforge");
    let mut p = Project::create(&path).unwrap();
    let ids = p
        .import_path(&source, BatchLimits::default(), |_| true)
        .unwrap();
    let id=ids.iter().find(|id|matches!(p.descriptor(id).unwrap(),SourceDescriptor::Ncf(d) if d.source_table=="SampleDataData")).unwrap();
    let before = std::fs::read(&path).unwrap();
    let (full, r) = p
        .read_ncf_spectral(id, "spectral-height", 0, 0, count as usize)
        .unwrap();
    assert_eq!(r.batches, 2);
    assert_eq!(r.source_channels, vec![0, 1, 2]);
    assert_eq!(r.chunks_read, 6);
    assert_eq!(
        r.solves.iter().map(|s| s.events).sum::<usize>(),
        count as usize
    );
    assert!(full
        .bytes()
        .chunks_exact(4)
        .all(|v| v == &full.bytes()[..4]));
    let part = p
        .read_ncf_spectral(id, "spectral-height", 0, 65_535, 4)
        .unwrap()
        .0;
    assert_eq!(part.bytes(), &full.bytes()[65_535 * 4..]);
    assert!(p
        .read_ncf_spectral(id, "spectral-height", 0, count as u64, 0)
        .unwrap()
        .0
        .bytes()
        .is_empty());
    assert!(p
        .read_ncf_spectral(id, "spectral-height", 0, count as u64, 1)
        .is_err());
    assert!(p
        .read_ncf_spectral(id, "spectral-height", 99, 0, 1)
        .is_err());
    assert!(p
        .read_ncf_spectral(id, "spectral-height", 0, 0, 1_048_577)
        .is_err());
    assert_eq!(before, std::fs::read(&path).unwrap());
}
#[test]
fn nonfinite_spectral_input_remains_readable_raw_but_cannot_be_solved() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("bad.ncf");
    std::fs::copy(fixtures().join("ls-rectangular-height.ncf"), &source).unwrap();
    let c = Connection::open(&source).unwrap();
    let (row, mut bytes): (i64, Vec<u8>) = c
        .query_row(
            "SELECT rowid,Data FROM SampleDataData ORDER BY [Order] LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    bytes[..4].copy_from_slice(&f32::INFINITY.to_le_bytes());
    c.execute(
        "UPDATE SampleDataData SET Data=?1 WHERE rowid=?2",
        params![bytes, row],
    )
    .unwrap();
    drop(c);
    let mut p = Project::create(&temp.path().join("p.flowforge")).unwrap();
    let ids = p
        .import_path(&source, BatchLimits::default(), |_| true)
        .unwrap();
    assert_eq!(
        p.read_range(&ids[0], 0, 0, 1).unwrap().0.bytes(),
        f32::INFINITY.to_le_bytes()
    );
    assert!(p
        .read_ncf_spectral(&ids[0], "spectral-height", 0, 0, 1)
        .is_err());
    assert!(p.validate_full().is_ok());
}
