use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use flow_project::{workspace, Project};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

fn data(name: &str) -> Dataset {
    Dataset {
        name: name.into(),
        channels: ["D1-A", "D2-A", "D3-A"]
            .iter()
            .map(|n| Channel {
                name: (*n).into(),
                label: (*n).into(),
                range: 1000.,
            })
            .collect(),
        columns: vec![
            vec![14., -3., 0., 25.],
            vec![21., 7., -0., 9.],
            vec![13., 2., 0., 17.],
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn ordinary() -> Session {
    let mut s = Session::default();
    s.add_dataset(data("control")).unwrap();
    let donor = s.active_id.clone().unwrap();
    s.dispatch(
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.2],[0.1,1.]],"method":"compensation"}),
    )
    .unwrap();
    s.dispatch("set_compensation_control", json!({"source_id":donor}))
        .unwrap();
    s.add_dataset(data("recipient")).unwrap();
    let target = s.active_id.clone().unwrap();
    s.dispatch(
        "share_compensation",
        json!({"source_id":donor,"target_ids":[target],"mode":"link"}),
    )
    .unwrap();
    s
}

#[test]
fn saved_spectral_owner_native_roundtrip_preserves_accepted_state_and_original_chunks() {
    use flow_core::spectral_saved::SavedSpectralRegistry;
    let mut session = Session::default();
    session.add_dataset(data("saved recipient")).unwrap();
    let id = session.samples[0].id.clone();
    let baseline = json!({"method":"ls","channels":[0,1],"matrix":[[1.,0.2],[0.1,1.]],
        "source_channels":[{"name":"A","label":"A","range":1000.},{"name":"B","label":"B","range":1000.}],
        "residual_matrix":[[1.,0.05],[0.1,1.]]});
    let mut applied = baseline.clone();
    applied["matrix"] = json!([[1., 0.3], [0.4, 1.]]);
    let registry: SavedSpectralRegistry = serde_json::from_value(json!({
        "hierarchy":{"name":"Saved","nodes":[{"id":"node","name":"Controls","kind":"specimen","sample_ids":[id],"control":{"kind":"spectral","specimen_id":"panel"}}]},
        "specimens":[{"id":"panel","config":{"name":"Panel","detectors":["D1-A","D2-A"],"saved_baseline":{"model":baseline},
            "sources":[{"source_name":"A","role":"dye","selection":{"kind":"owner_baseline"}},{"source_name":"B","role":"dye","selection":{"kind":"owner_baseline"}}],
            "members":[{"sample_id":id,"auto_update":false}],"solver":{"method":"ls"}}}],
        "members":[{"sample_id":id,"applied":applied,"local_source":null,"residual_columns":{}}]
    })).unwrap();
    session.install_saved_spectral_registry(registry).unwrap();
    let expected = semantic(&session);
    assert_eq!(expected["version"], 54);
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("saved.flowforge");
    workspace::save_new(&path, &session).unwrap();
    let chunks = chunk_rows(&path);
    let mut project = Project::open(&path, true).unwrap();
    let (reopened, _) = project.load_workspace(None).unwrap();
    assert_eq!(semantic(&reopened), expected);
    let control = reopened.samples[0].spectral_control.as_ref().unwrap();
    assert!(!control.needs_update);
    assert!(control.pending_model.is_none());
    assert_ne!(
        control.saved_assembly.as_ref().unwrap().last_model,
        reopened.samples[0].compensation_state
    );
    let second = project.save_workspace(&reopened, Some(1)).unwrap();
    assert_eq!(second.new_chunks, 0);
    assert_eq!(chunk_rows(&path), chunks);
    project.validate_full().unwrap();
}
fn semantic(s: &Session) -> Value {
    serde_json::from_str(&s.export_project().unwrap()).unwrap()
}
fn json_reopen(s: &Session) -> Session {
    let mut copy = Session::default();
    copy.import_project(&s.export_project().unwrap()).unwrap();
    copy
}
fn chunk_rows(path: &std::path::Path) -> Vec<(String, i64, String, Vec<u8>)> {
    let conn = Connection::open(path).unwrap();
    let mut q=conn.prepare("SELECT column_id,first_word,sha256,payload FROM workspace_chunks ORDER BY column_id,first_word").unwrap();
    q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .unwrap()
        .collect::<std::result::Result<Vec<_>, _>>()
        .unwrap()
}

#[test]
fn ordinary_links_reopen_remain_live_and_incremental_save_keeps_original_chunks() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    let s = ordinary();
    let expected = json_reopen(&s);
    let first = workspace::save_new(&path, &s).unwrap();
    assert_eq!(first.revision, 1);
    assert_eq!(first.new_columns, 3);
    assert_eq!(first.reused_columns, 3);
    let original = chunk_rows(&path);
    let mut p = Project::open(&path, true).unwrap();
    assert!(p.is_workspace());
    assert_eq!(p.workspace_info().unwrap().stored_words, 24);
    let (mut restored, revision) = p.load_workspace(None).unwrap();
    assert_eq!(revision, 1);
    assert_eq!(semantic(&restored), semantic(&expected));
    let donor = restored.samples[0].id.clone();
    let target = restored.samples[1].id.clone();
    restored
        .dispatch("select_sample", json!({"id":donor}))
        .unwrap();
    restored
        .dispatch(
            "quick_compensate",
            json!({"source":0,"target":1,"percent":30.}),
        )
        .unwrap();
    assert_eq!(restored.samples[1].compensation_source_id, Some(donor));
    assert_eq!(
        restored.samples[0].compensation_state,
        restored.samples[1].compensation_state
    );
    assert_eq!(restored.samples[1].id, target);
    let second = p.save_workspace(&restored, Some(1)).unwrap();
    assert_eq!(second.revision, 2);
    assert_eq!(second.new_chunks, 0);
    assert_eq!(second.new_columns, 0);
    assert_eq!(chunk_rows(&path), original);
    let (again, _) = p.load_workspace(None).unwrap();
    assert_eq!(semantic(&again), semantic(&json_reopen(&restored)));
    let (old, _) = p.load_workspace(Some(1)).unwrap();
    assert_eq!(semantic(&old), semantic(&expected));
    assert!(p.save_workspace(&s, Some(1)).is_err());
    assert_eq!(p.workspace_info().unwrap().revision, 2);
    p.validate_full().unwrap();
    let sql = Connection::open(&path).unwrap();
    let metadata: String = sql
        .query_row(
            "SELECT payload FROM workspace_revisions WHERE revision=2",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let v: Value = serde_json::from_str(&metadata).unwrap();
    assert!(v["session"]["samples"][0]["working"].is_null());
    assert!(v["session"]["samples"][0]["original"]["column_bits"].is_object());
}

#[test]
fn spectral_reference_residual_and_frozen_copy_survive_native_storage() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    let mut s = Session::default();
    s.add_dataset(data("spectral donor")).unwrap();
    let donor = s.active_id.clone().unwrap();
    let sources = [
        Channel {
            name: "A".into(),
            label: "A".into(),
            range: 1000.,
        },
        Channel {
            name: "B".into(),
            label: "B".into(),
            range: 1000.,
        },
    ];
    s.dispatch("compensate",json!({"channels":[0,1,2],"matrix":[[1.,0.2],[0.1,1.],[0.5,0.4]],"method":"wls","weights":[1.,2.,3.],"source_channels":sources,"residual_matrix":[[1.,-0.15],[0.25,1.]]})).unwrap();
    s.add_dataset(data("spectral target")).unwrap();
    let target = s.active_id.clone().unwrap();
    s.dispatch(
        "share_compensation",
        json!({"source_id":donor,"target_ids":[target],"mode":"copy","scope":"all"}),
    )
    .unwrap();
    let expected = json_reopen(&s);
    workspace::save_new(&path, &s).unwrap();
    let p = Project::open(&path, false).unwrap();
    let (mut actual, _) = p.load_workspace(None).unwrap();
    assert_eq!(semantic(&actual), semantic(&expected));
    actual
        .dispatch("select_sample", json!({"id":target}))
        .unwrap();
    actual.dispatch("reset_residual", json!({})).unwrap();
    assert_eq!(
        actual.active().unwrap().original.columns,
        s.samples[1].original.columns
    );
    assert_eq!(
        actual
            .active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix,
        s.samples[1].compensation_state.as_ref().unwrap().matrix
    );
    p.validate_full().unwrap();
}

#[test]
fn exact_float_words_empty_arrays_and_legacy_working_are_retained() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    let mut s = Session::default();
    let mut d = data("IEEE");
    d.columns = vec![
        vec![
            f32::from_bits(0x7fc01234),
            -0.,
            f32::INFINITY,
            f32::NEG_INFINITY
        ];
        3
    ];
    s.add_dataset(d).unwrap();
    s.samples[0].legacy_working = true;
    s.samples[0].working = Some(data("historical"));
    let mut empty = data("empty");
    empty.columns = vec![vec![]; 3];
    s.add_dataset(empty).unwrap();
    let expected = json_reopen(&s);
    workspace::save_new(&path, &s).unwrap();
    let p = Project::open(&path, false).unwrap();
    let (actual, _) = p.load_workspace(None).unwrap();
    assert_eq!(semantic(&actual), semantic(&expected));
    p.validate_full().unwrap();
}

#[test]
fn corruption_missing_chunks_and_metadata_cannot_load_or_validate() {
    for mutation in [
        "UPDATE workspace_chunks SET payload=x'00'",
        "DELETE FROM workspace_chunks",
        "UPDATE workspace_revisions SET payload='{}'",
        "DELETE FROM workspace_head",
    ] {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("p.flowforge");
        workspace::save_new(&path, &ordinary()).unwrap();
        let sql = Connection::open(&path).unwrap();
        sql.execute(mutation, []).unwrap();
        let p = Project::open(&path, false).unwrap();
        assert!(p.load_workspace(None).is_err(), "{mutation}");
        assert!(p.validate_full().is_err(), "{mutation}");
    }
}

#[test]
fn failed_revision_commit_rolls_back_new_columns_and_keeps_saved_state() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    let mut s = ordinary();
    workspace::save_new(&path, &s).unwrap();
    let before = chunk_rows(&path);
    let expected = semantic(&json_reopen(&s));
    let sql = Connection::open(&path).unwrap();
    sql.execute_batch("CREATE TRIGGER fail_revision BEFORE INSERT ON workspace_revisions BEGIN SELECT RAISE(ABORT,'injected write failure'); END;").unwrap();
    let mut extra = data("new source");
    extra.columns[0][0] = 991.;
    s.add_dataset(extra).unwrap();
    let mut p = Project::open(&path, true).unwrap();
    assert!(p.save_workspace(&s, Some(1)).is_err());
    assert_eq!(chunk_rows(&path), before);
    assert_eq!(p.workspace_info().unwrap().revision, 1);
    assert_eq!(semantic(&p.load_workspace(None).unwrap().0), expected);
    p.validate_full().unwrap();
}

#[test]
fn chunk_boundary_preserves_every_word_and_rejects_a_missing_tail() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    let mut d = data("boundary");
    d.channels.truncate(1);
    d.columns = vec![(0..65_539).map(|i| (i as f32) * 0.25 - 8192.).collect()];
    let mut s = Session::default();
    s.add_dataset(d).unwrap();
    let saved = workspace::save_new(&path, &s).unwrap();
    assert_eq!(saved.new_chunks, 2);
    let p = Project::open(&path, false).unwrap();
    assert_eq!(
        semantic(&p.load_workspace(None).unwrap().0),
        semantic(&json_reopen(&s))
    );
    p.validate_full().unwrap();
    let sql = Connection::open(&path).unwrap();
    sql.execute("DELETE FROM workspace_chunks WHERE first_word=65536", [])
        .unwrap();
    assert!(p.load_workspace(None).is_err());
    assert!(p.validate_full().is_err());
}

#[test]
fn malformed_reference_lengths_are_rejected_before_materializing_events() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    workspace::save_new(&path, &ordinary()).unwrap();
    let sql = Connection::open(&path).unwrap();
    let text: String = sql
        .query_row("SELECT payload FROM workspace_revisions", [], |r| r.get(0))
        .unwrap();
    let mut doc: Value = serde_json::from_str(&text).unwrap();
    doc["session"]["samples"][0]["original"]["column_bits"]["columns"][0]["words"] =
        json!(u64::MAX);
    let text = doc.to_string();
    sql.execute(
        "UPDATE workspace_revisions SET payload=?1,sha256=?2",
        params![text, flow_project::digest(text.as_bytes())],
    )
    .unwrap();
    let p = Project::open(&path, false).unwrap();
    assert!(p.load_workspace(None).is_err());
    assert!(p.validate_full().is_err());
}

#[test]
fn source_only_formats_are_not_silently_upgraded_or_overwritten() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    let mut p = Project::create(&path).unwrap();
    let before = std::fs::read(&path).unwrap();
    assert!(!p.is_workspace());
    assert!(p.save_workspace(&ordinary(), None).is_err());
    assert!(p.load_workspace(None).is_err());
    assert!(workspace::save_new(&path, &ordinary()).is_err());
    drop(p);
    assert_eq!(std::fs::read(path).unwrap(), before);
}

#[test]
fn desktop_file_operations_keep_failed_opens_atomic_and_detect_stale_saves() {
    use flow_project::workspace_file::WorkspaceFiles;
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("native.flowforge");
    let mut first = WorkspaceFiles::default();
    let mut a = ordinary();
    first.save(&a, &path).unwrap();
    let mut second = WorkspaceFiles::default();
    let mut b = Session::default();
    second.open(&mut b, &path).unwrap();
    assert_eq!(semantic(&b), semantic(&json_reopen(&a)));
    a.samples[0].original.name = "renamed after open".into();
    first.save(&a, &path).unwrap();
    assert!(second
        .save(&b, &path)
        .unwrap_err()
        .to_string()
        .contains("changed on disk"));
    let before = semantic(&b);
    let bad = temp.path().join("bad.json");
    std::fs::write(&bad, "not json").unwrap();
    assert!(second.open(&mut b, &bad).is_err());
    assert_eq!(semantic(&b), before);
    assert!(second.save(&b, &path).is_err());
    let source_only = temp.path().join("source.flowforge");
    Project::create(&source_only).unwrap();
    assert!(second.open(&mut b, &source_only).is_err());
    assert_eq!(semantic(&b), before);
    let alternate = temp.path().join("alternate.flowforge");
    second.save(&b, &alternate).unwrap();
    let legacy = temp.path().join("legacy.json");
    second.save(&b, &legacy).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&std::fs::read_to_string(&legacy).unwrap()).unwrap(),
        semantic(&b)
    );
    first.open(&mut a, &legacy).unwrap();
    assert_eq!(semantic(&a), semantic(&b));
    // Content determines opening, even when the suffix is misleading.
    let renamed = temp.path().join("native-with-json-suffix.json");
    std::fs::copy(&alternate, &renamed).unwrap();
    first.open(&mut a, &renamed).unwrap();
    assert_eq!(semantic(&a), semantic(&b));
}

#[test]
fn replacing_an_open_project_with_another_same_revision_is_a_conflict() {
    use flow_project::workspace_file::WorkspaceFiles;
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    let s = ordinary();
    let mut files = WorkspaceFiles::default();
    files.save(&s, &path).unwrap();
    std::fs::remove_file(&path).unwrap();
    workspace::save_new(&path, &s).unwrap();
    assert!(files
        .save(&s, &path)
        .unwrap_err()
        .to_string()
        .contains("changed on disk"));
}
