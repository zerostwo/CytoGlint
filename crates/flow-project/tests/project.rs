use flow_core::typed_fcs::BatchLimits;
use flow_project::Project;
use rusqlite::Connection;
use std::{io::Cursor, path::Path};

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(format!(
        "{}/../../fixtures/typed-fcs/{name}.fcs",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}
fn limits() -> BatchLimits {
    BatchLimits {
        max_events: 3,
        buffer_bytes: 1024,
    }
}
fn chunks(path: &Path) -> Vec<(String, String, Vec<u8>)> {
    let c = Connection::open(path).unwrap();
    let mut q=c.prepare("SELECT raw_sha256,ipc_sha256,payload FROM raw_chunks ORDER BY stream_id,channel_index,first_event").unwrap();
    q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

#[test]
fn typed_roundtrip_partial_reads_and_metadata_saves_do_not_rewrite_events() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test.flowforge");
    let mut p = Project::create(&path).unwrap();
    let a = p
        .import_fcs(Cursor::new(fixture("f64-be")), "same", limits(), |_| true)
        .unwrap();
    let b = p
        .import_fcs(Cursor::new(fixture("i32-le")), "same", limits(), |_| true)
        .unwrap();
    assert_ne!(a, b);
    assert_eq!(p.samples().unwrap().len(), 2);
    assert_eq!(p.validate_full().unwrap().chunks, 12);
    let (values, report) = p.read_range(&a, 0, 2, 3).unwrap();
    assert_eq!(report.chunks_read, 2);
    assert_eq!(values.len(), 3);
    assert_eq!(&values.bytes()[..8], &0x7ff8123456789abc_u64.to_le_bytes());
    let (values, report) = p.read_range(&b, 0, 2, 1).unwrap();
    assert_eq!(report.chunks_read, 1);
    assert_eq!(values.bytes(), 16777217_u32.to_le_bytes());
    assert!(p.read_range(&a, 0, 9, 1).is_err());
    assert!(p.read_range(&a, 2, 0, 1).is_err());
    let before = chunks(&path);
    let id = p.samples().unwrap()[0].sample_id.clone();
    p.rename_sample(&id, "New 名称").unwrap();
    assert_eq!(chunks(&path), before);
    drop(p);
    let p = Project::open(&path, false).unwrap();
    assert_eq!(p.samples().unwrap()[0].name, "New 名称");
    assert_eq!(p.validate_full().unwrap().source_values, 36);
    assert!(Project::create(&path).is_err());
}

#[test]
fn cancellation_rolls_back_sample_chunks_and_history_but_keeps_prior_import() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test.flowforge");
    let mut p = Project::create(&path).unwrap();
    p.import_fcs(Cursor::new(fixture("empty")), "empty", limits(), |_| true)
        .unwrap();
    assert!(p
        .import_fcs(
            Cursor::new(fixture("f64-be")),
            "cancel",
            limits(),
            |state| !matches!(state, flow_project::ImportProgress::Events{done,..} if done>=3)
        )
        .is_err());
    assert_eq!(p.samples().unwrap().len(), 1);
    assert_eq!(p.validate_full().unwrap().chunks, 0);
    let c = Connection::open(&path).unwrap();
    assert_eq!(
        c.query_row("SELECT count(*) FROM revisions", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn corruption_gaps_wrong_identity_and_unknown_codec_are_not_silent_success() {
    for change in [
        "UPDATE raw_chunks SET payload=zeroblob(length(payload)) WHERE channel_index=0 AND first_event=0",
        "DELETE FROM raw_chunks WHERE channel_index=0 AND first_event=3",
        "UPDATE raw_chunks SET event_count=4 WHERE channel_index=0 AND first_event=0",
        "UPDATE raw_chunks SET codec='future' WHERE channel_index=0 AND first_event=0",
        "UPDATE raw_chunks SET dtype='f32' WHERE channel_index=0 AND first_event=0",
        "UPDATE streams SET descriptor=replace(descriptor,'262144','262145')",
        "UPDATE raw_chunks SET raw_sha256='wrong' WHERE channel_index=0 AND first_event=0",
    ] {
        let dir=tempfile::tempdir().unwrap();let path=dir.path().join("test.flowforge");let mut p=Project::create(&path).unwrap();
        let stream=p.import_fcs(Cursor::new(fixture("f64-be")),"x",limits(),|_|true).unwrap();
        Connection::open(&path).unwrap().execute_batch(change).unwrap();
        assert!(p.validate_full().is_err(),"{change}");assert!(p.read_range(&stream,0,0,9).is_err(),"{change}");
    }
}

#[test]
fn read_only_directory_does_not_decode_unrequested_corrupt_channel() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test.flowforge");
    let mut p = Project::create(&path).unwrap();
    let stream = p
        .import_fcs(Cursor::new(fixture("f64-be")), "x", limits(), |_| true)
        .unwrap();
    Connection::open(&path)
        .unwrap()
        .execute(
            "UPDATE raw_chunks SET payload=x'00' WHERE channel_index=1",
            [],
        )
        .unwrap();
    drop(p);
    let mut p = Project::open(&path, false).unwrap();
    assert_eq!(p.samples().unwrap().len(), 1);
    assert_eq!(p.read_range(&stream, 0, 0, 3).unwrap().1.chunks_read, 1);
    assert!(p.read_range(&stream, 1, 0, 3).is_err());
    assert!(p.validate_full().is_err());
    let id = p.samples().unwrap()[0].sample_id.clone();
    assert!(p.rename_sample(&id, "forbidden").is_err());
}
