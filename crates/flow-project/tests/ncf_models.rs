use flow_core::typed_fcs::BatchLimits;
use flow_project::{Project, SourceDescriptor};
use rusqlite::Connection;
use serde_json::Value;
use std::path::{Path, PathBuf};
fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-models")
}
fn limits() -> BatchLimits {
    BatchLimits {
        max_events: 2,
        buffer_bytes: 1024,
    }
}
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn manifest() -> Value {
    serde_json::from_slice(&std::fs::read(fixtures().join("manifest.json")).unwrap()).unwrap()
}

#[test]
fn model_projection_and_derived_ranges_match_independent_fixture_oracles() {
    for (name, case) in manifest()["fixtures"].as_object().unwrap() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("p.flowforge");
        let mut project = Project::create(&path).unwrap();
        let ids = project
            .import_path(&fixtures().join(name), limits(), |_| true)
            .unwrap_or_else(|e| panic!("{name}: {e}"));
        let before = project.validate_full().unwrap().source_values;
        for id in ids {
            let SourceDescriptor::Ncf(d) = project.descriptor(&id).unwrap() else {
                panic!()
            };
            let report = project.ncf_model_report(&id).unwrap();
            let expected = case["expected_model"].as_str().unwrap();
            let residual = d.layout.only_unmixed_data;
            let stage = if residual {
                &report.residual
            } else {
                &report.ordinary
            };
            assert_eq!(stage.status, expected, "{name}: {report:?}");
            let sample = case["samples"]
                .as_array()
                .unwrap()
                .iter()
                .find(|s| s["sc_id"] == d.sc_id && s["sd_id"] == d.sd_id)
                .unwrap();
            let stream = sample["streams"]
                .as_array()
                .unwrap()
                .iter()
                .find(|s| s["table"] == d.source_table)
                .unwrap();
            for (column, expected) in stream["columns"].as_array().unwrap().iter().enumerate() {
                let (raw, _) = project
                    .read_range(&id, column, 0, d.events as usize)
                    .unwrap();
                assert_eq!(
                    hex(raw.bytes()),
                    expected["source_raw_le_hex"].as_str().unwrap(),
                    "{name}"
                );
                let (decoded, _) = project
                    .read_ncf_derived(&id, "decoded", column, 0, d.events as usize)
                    .unwrap();
                let wanted = expected["restored_f32_le_words"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_str().unwrap())
                    .collect::<String>();
                assert_eq!(hex(decoded.bytes()), wanted, "decoded {name}");
            }
            if matches!(expected, "ready" | "partial") {
                let wanted = &case["expected_operator"];
                assert!(wanted["parameters"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|n| stage
                        .operator
                        .as_ref()
                        .unwrap()
                        .parameters
                        .contains(&n.as_str().unwrap().to_string())));
                let output = wanted["streams"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|s| s["table"] == d.source_table)
                    .unwrap();
                for expected in output["columns"].as_array().unwrap() {
                    let column = stage
                        .operator
                        .as_ref()
                        .unwrap()
                        .parameters
                        .iter()
                        .position(|n| n == expected["name"].as_str().unwrap())
                        .unwrap();
                    let mode = if residual { "residual" } else { "ordinary" };
                    let (values, read) = project
                        .read_ncf_derived(&id, mode, column, 0, d.events as usize)
                        .unwrap();
                    let want = expected["f32_le_words"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|v| v.as_str().unwrap())
                        .collect::<String>();
                    assert_eq!(
                        hex(values.bytes()),
                        want,
                        "{name} {} {column}",
                        d.source_table
                    );
                    assert_eq!(read.events, d.events as usize);
                    for first in 0..d.events {
                        let partial = project
                            .read_ncf_derived(&id, mode, column, first, 1)
                            .unwrap()
                            .0;
                        assert_eq!(
                            partial.bytes(),
                            &values.bytes()[first as usize * 4..first as usize * 4 + 4]
                        );
                    }
                }
                for name in &stage.unavailable_outputs {
                    let column = stage.output_names.iter().position(|n| n == name).unwrap();
                    assert!(project
                        .read_ncf_derived(
                            &id,
                            if residual { "residual" } else { "ordinary" },
                            column,
                            0,
                            1
                        )
                        .is_err());
                }
            } else {
                assert!(
                    project
                        .read_ncf_derived(
                            &id,
                            if residual { "residual" } else { "ordinary" },
                            0,
                            0,
                            d.events as usize
                        )
                        .is_err(),
                    "{name}"
                );
            }
        }
        assert_eq!(project.validate_full().unwrap().source_values, before);
        drop(project);
        assert_eq!(
            Project::open(&path, false)
                .unwrap()
                .validate_full()
                .unwrap()
                .source_values,
            before
        );
    }
}

#[test]
fn shared_document_is_deduplicated_integrity_checked_and_not_a_live_link() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    let mut p = Project::create(&path).unwrap();
    let ids = p
        .import_path(
            &fixtures().join("legacy-shared-ordinary.ncf"),
            limits(),
            |_| true,
        )
        .unwrap();
    let c = Connection::open(&path).unwrap();
    assert_eq!(
        c.query_row("SELECT count(*) FROM source_documents", [], |r| r
            .get::<_, usize>(0))
            .unwrap(),
        1
    );
    for id in &ids {
        let r = p.ncf_model_report(id).unwrap();
        assert_eq!(r.model.unwrap().resolved_legacy_id, Some(42));
        assert!(r
            .limitations
            .iter()
            .any(|s| s.contains("specimen/control links")));
    }
    c.execute(
        "UPDATE source_documents SET payload=zeroblob(length(payload))",
        [],
    )
    .unwrap();
    assert!(p.validate_full().is_err());
    assert!(p.ncf_model_report(&ids[0]).is_err());
    assert!(p.read_ncf_derived(&ids[0], "ordinary", 0, 0, 1).is_err());
}

#[test]
fn partial_model_execution_never_writes_original_columns_or_revisions() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    let mut p = Project::create(&path).unwrap();
    let ids = p
        .import_path(
            &fixtures().join("ordinary-a10-saturation.ncf"),
            limits(),
            |_| true,
        )
        .unwrap();
    let before = std::fs::read(&path).unwrap();
    let (_, report) = p.read_ncf_derived(&ids[0], "ordinary", 0, 0, 3).unwrap();
    assert!(report.saturated_input_events > 0);
    assert!(p.read_ncf_derived(&ids[0], "ordinary", 999, 0, 1).is_err());
    assert!(p
        .read_ncf_derived(&ids[0], "ordinary", 0, 0, 1_048_577)
        .is_err());
    assert!(p.read_ncf_derived(&ids[0], "unknown", 0, 0, 1).is_err());
    assert_eq!(before, std::fs::read(&path).unwrap());
}

#[test]
fn missing_own_source_term_and_unknown_saturation_are_explicitly_unavailable() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("swap.ncf");
    std::fs::copy(fixtures().join("ordinary-nonsymmetric.ncf"), &source).unwrap();
    let c = Connection::open(&source).unwrap();
    let mut graph: Vec<u8> = c
        .query_row("SELECT Graph FROM SampleConfig", [], |r| r.get(0))
        .unwrap();
    let case = &manifest()["fixtures"]["ordinary-nonsymmetric.ncf"];
    let original: Vec<u8> = case["expected_operator"]["operator"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|row| row.as_array().unwrap().iter())
        .flat_map(|v| (-v.as_f64().unwrap()).to_le_bytes())
        .collect();
    let positions: Vec<_> = graph
        .windows(original.len())
        .enumerate()
        .filter(|(_, bytes)| *bytes == original)
        .map(|(i, _)| i)
        .collect();
    assert_eq!(positions.len(), 1);
    let replacement: Vec<_> = [0_f64, -1., -1., 0.]
        .iter()
        .flat_map(|v| v.to_le_bytes())
        .collect();
    graph[positions[0]..positions[0] + original.len()].copy_from_slice(&replacement);
    c.execute("UPDATE SampleConfig SET Graph=?1", [graph])
        .unwrap();
    drop(c);
    let mut p = Project::create(&temp.path().join("p.flowforge")).unwrap();
    let ids = p.import_path(&source, limits(), |_| true).unwrap();
    let report = p.ncf_model_report(&ids[0]).unwrap();
    assert_eq!(report.ordinary.status, "not_applicable");
    assert_eq!(report.ordinary.unavailable_outputs.len(), 2);
    assert!(p
        .read_ncf_derived(&ids[0], "ordinary", 0, 0, 1)
        .unwrap_err()
        .to_string()
        .contains("own-source"));
    let unknown = fixtures()
        .parent()
        .unwrap()
        .join("ncf/graph-unknown-instrument.ncf");
    let ids = p.import_path(&unknown, limits(), |_| true).unwrap();
    assert!(p
        .read_ncf_derived(&ids[0], "decoded", 0, 0, 1)
        .unwrap_err()
        .to_string()
        .contains("instrument identity"));
    assert!(p.read_ncf_derived(&ids[0], "decoded", 2, 0, 1).is_ok());
    assert!(p.read_range(&ids[0], 0, 0, 1).is_ok());
}

#[test]
fn cancelled_import_removes_document_archive_with_all_acquisitions() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    let mut p = Project::create(&path).unwrap();
    assert!(p
        .import_path(
            &fixtures().join("legacy-shared-ordinary.ncf"),
            limits(),
            |state| !matches!(state,flow_project::ImportProgress::Events{done,..} if done>0)
        )
        .is_err());
    assert_eq!(p.validate_full().unwrap().streams, 0);
    let c = Connection::open(&path).unwrap();
    assert_eq!(
        c.query_row("SELECT count(*) FROM source_documents", [], |r| r
            .get::<_, usize>(0))
            .unwrap(),
        0
    );
}
