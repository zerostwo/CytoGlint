use flow_core::typed_fcs::BatchLimits;
use flow_project::{ImportProgress, Project, SourceDescriptor};
use rusqlite::Connection;
use serde_json::Value;
use std::path::{Path, PathBuf};
fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../")
}
fn fixture(name: &str) -> PathBuf {
    root().join("fixtures/ncf").join(name)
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
    serde_json::from_slice(&std::fs::read(fixture("ncf-fixtures.json")).unwrap()).unwrap()
}

#[test]
fn independent_fixture_contract_exact_words_block_mapping_and_partial_reads() {
    for (name, case) in manifest()["fixtures"].as_object().unwrap() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("project.flowforge");
        let mut p = Project::create(&path).unwrap();
        let imported = p.import_path(&fixture(name), limits(), |_| true);
        if case["expected"] == "reject" {
            assert!(imported.is_err(), "{name}");
            assert!(
                p.samples().unwrap().is_empty(),
                "{name}: partial writes survived"
            );
            assert_eq!(p.validate_full().unwrap().streams, 0);
            continue;
        }
        let ids = imported.unwrap_or_else(|e| panic!("{name}: {e}"));
        let validation = p.validate_full().unwrap();
        assert_eq!(validation.streams, ids.len());
        let mut words = 0;
        for id in ids {
            let SourceDescriptor::Ncf(d) = p.descriptor(&id).unwrap() else {
                panic!("wrong descriptor")
            };
            let sample = case["samples_before_mutation"]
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
            assert_eq!(d.events, stream["events"].as_u64().unwrap());
            assert_eq!(
                d.layout.stored_names,
                serde_json::from_value::<Vec<String>>(sample["stored_names"].clone()).unwrap()
            );
            assert_eq!(d.blocks.len(), stream["blocks"].as_array().unwrap().len());
            for (actual, expected) in d.blocks.iter().zip(stream["blocks"].as_array().unwrap()) {
                assert_eq!(actual.order, expected["order"].as_i64().unwrap());
                assert_eq!(
                    actual.first_event,
                    expected["event_offset"].as_u64().unwrap()
                );
                assert_eq!(actual.events, expected["events"].as_u64().unwrap());
                assert_eq!(actual.sha256, expected["sha256"].as_str().unwrap());
            }
            for (channel, c) in stream["columns"].as_array().unwrap().iter().enumerate() {
                let (block, _) = p.read_range(&id, channel, 0, d.events as usize).unwrap();
                assert_eq!(
                    block.dtype().name(),
                    sample["source_type"].as_str().unwrap()
                );
                assert_eq!(
                    hex(block.bytes()),
                    c["source_raw_le_hex"].as_str().unwrap(),
                    "{name} {} channel{channel}",
                    d.source_table
                );
                for first in 0..d.events {
                    assert_eq!(
                        p.read_range(&id, channel, first, 1).unwrap().0.bytes(),
                        &block.bytes()[first as usize * 4..first as usize * 4 + 4]
                    );
                }
                words += d.events;
            }
        }
        assert_eq!(validation.source_values, words);
        drop(p);
        assert_eq!(
            Project::open(&path, false)
                .unwrap()
                .validate_full()
                .unwrap()
                .source_values,
            words
        );
    }
}
#[test]
fn cancellation_is_atomic_across_ncf_streams_and_acquisitions() {
    for stop in [
        ImportProgress::Snapshot { bytes: 0, total: 0 },
        ImportProgress::Hash { bytes: 0, total: 0 },
        ImportProgress::Events { done: 2, total: 0 },
    ] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("p.flowforge");
        let mut p = Project::create(&path).unwrap();
        p.import_path(
            &root().join("fixtures/typed-fcs/empty.fcs"),
            limits(),
            |_| true,
        )
        .unwrap();
        let err = p.import_path(&fixture("mixed-identities.ncf"), limits(), |s| {
            match (s, stop) {
                (ImportProgress::Snapshot { .. }, ImportProgress::Snapshot { .. })
                | (ImportProgress::Hash { .. }, ImportProgress::Hash { .. }) => false,
                (
                    ImportProgress::Events { done, .. },
                    ImportProgress::Events { done: limit, .. },
                ) => done < limit,
                _ => true,
            }
        });
        assert!(err.is_err());
        assert_eq!(p.samples().unwrap().len(), 1);
        assert_eq!(p.validate_full().unwrap().chunks, 0);
        let c = Connection::open(&path).unwrap();
        assert_eq!(
            c.query_row("SELECT count(*) FROM revisions", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
    }
}
#[test]
fn committed_wal_is_included_and_uncommitted_changes_are_excluded() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("live.ncf");
    std::fs::copy(fixture("legacy-i32.ncf"), &src).unwrap();
    let writer = Connection::open(&src).unwrap();
    writer.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; UPDATE SampleConfig SET SampleName='committed in WAL'; BEGIN IMMEDIATE; UPDATE SampleConfig SET SampleName='uncommitted';").unwrap();
    let mut p = Project::create(&dir.path().join("p.flowforge")).unwrap();
    p.import_path(&src, limits(), |_| true).unwrap();
    assert!(p
        .samples()
        .unwrap()
        .iter()
        .all(|s| s.name == "committed in WAL"));
    assert_eq!(p.validate_full().unwrap().source_values, 21);
    writer.execute_batch("ROLLBACK").unwrap();
    assert_eq!(
        writer
            .query_row("SELECT SampleName FROM SampleConfig", [], |r| r
                .get::<_, String>(0))
            .unwrap(),
        "committed in WAL"
    );
}
#[test]
fn absent_filtered_payload_is_reported_and_mismatched_present_payload_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("input.ncf");
    std::fs::copy(fixture("graph-f32-a10.ncf"), &src).unwrap();
    Connection::open(&src)
        .unwrap()
        .execute_batch("DELETE FROM SampleFilteredData")
        .unwrap();
    let mut p = Project::create(&dir.path().join("p.flowforge")).unwrap();
    let ids = p.import_path(&src, limits(), |_| true).unwrap();
    assert_eq!(ids.len(), 1);
    let SourceDescriptor::Ncf(d) = p.descriptor(&ids[0]).unwrap() else {
        panic!()
    };
    assert!(d
        .recovery
        .iter()
        .any(|r| r.starts_with("filtered_source_words: unavailable")));
    std::fs::copy(fixture("graph-f32-a10.ncf"), &src).unwrap();
    Connection::open(&src)
        .unwrap()
        .execute_batch("UPDATE SampleFilteredData SET Data=CAST(substr(Data,1,16) AS BLOB)")
        .unwrap();
    assert!(p.import_path(&src, limits(), |_| true).is_err());
    assert_eq!(p.samples().unwrap().len(), 1);
}
#[test]
fn corrupt_metadata_and_unknown_schema_rejected_without_source_modification() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("input.ncf");
    std::fs::copy(fixture("legacy-i32.ncf"), &src).unwrap();
    let source_before = std::fs::read(&src).unwrap();
    let mut p = Project::create(&dir.path().join("p.flowforge")).unwrap();
    let ids = p.import_path(&src, limits(), |_| true).unwrap();
    assert_eq!(source_before, std::fs::read(&src).unwrap());
    let c = Connection::open(dir.path().join("p.flowforge")).unwrap();
    c.execute(
        "UPDATE streams SET source_text=x'01' WHERE id=?1",
        [&ids[0]],
    )
    .unwrap();
    assert!(p.validate_full().is_err());
    let unknown = dir.path().join("unknown.ncf");
    Connection::open(&unknown)
        .unwrap()
        .execute_batch("CREATE TABLE not_ncf(x)")
        .unwrap();
    assert!(p.import_path(&unknown, limits(), |_| true).is_err());
    assert!(p
        .import_path(
            &src,
            BatchLimits {
                max_events: 1,
                buffer_bytes: 0
            },
            |_| true
        )
        .is_err());
}
#[test]
fn legacy_format_remains_readable_and_never_silently_gains_ncf_capability() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("legacy.flowforge");
    let mut p = Project::create(&path).unwrap();
    p.import_path(
        &root().join("fixtures/typed-fcs/i32-le.fcs"),
        limits(),
        |_| true,
    )
    .unwrap();
    drop(p);
    Connection::open(&path).unwrap().execute_batch("UPDATE format_meta SET value='flowforge-source-project/experimental-0' WHERE key='format'; UPDATE format_meta SET value='source-words,arrow-ipc-none,event-stream-v1' WHERE key='required_capabilities';").unwrap();
    let mut p = Project::open(&path, true).unwrap();
    assert_eq!(p.validate_full().unwrap().source_values, 18);
    assert!(p
        .import_path(&fixture("legacy-i32.ncf"), limits(), |_| true)
        .is_err());
    p.import_path(
        &root().join("fixtures/typed-fcs/empty.fcs"),
        limits(),
        |_| true,
    )
    .unwrap();
    assert_eq!(p.samples().unwrap().len(), 2);
}
