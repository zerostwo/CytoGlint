use flow_core::session::Session;
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project, SourceDescriptor};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn fixture(folder: &str, name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures")
        .join(folder)
        .join(name)
}
fn metadata(s: &flow_core::session::Sample) -> Value {
    serde_json::from_str(&s.original.metadata[ncf_workspace::METADATA_KEY]).unwrap()
}

#[test]
fn ordinary_ncf_roundtrips_as_editable_workspaces_with_exact_source_archives() {
    for name in [
        "ordinary-nonsymmetric.ncf",
        "ordinary-disabled.ncf",
        "ordinary-hidden.ncf",
        "ordinary-integer-precision.ncf",
        "ordinary-a10-saturation.ncf",
        "legacy-shared-ordinary.ncf",
        "empty-matrix.ncf",
        "null-matrix.ncf",
    ] {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("p.flowforge");
        let source = fixture("ncf-models", name);
        let original = std::fs::read(&source).unwrap();
        let result =
            ncf_workspace::import_new(&source, &path).unwrap_or_else(|e| panic!("{name}: {e}"));
        let p = Project::open(&path, false).unwrap();
        let (mut s, _) = p.load_workspace(None).unwrap();
        assert_eq!(s.samples.len(), result.source_streams.len());
        for sample in &s.samples {
            let meta = metadata(sample);
            let stream = meta["stream_id"].as_str().unwrap();
            let SourceDescriptor::Ncf(d) = p.descriptor(stream).unwrap() else {
                panic!()
            };
            assert_eq!(sample.original.columns[0].len(), d.events as usize);
            for (i, col) in sample.original.columns.iter().enumerate() {
                let (decoded, _) = p
                    .read_ncf_derived(stream, "decoded", i, 0, d.events as usize)
                    .unwrap();
                assert_eq!(
                    col.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<_>>(),
                    decoded.bytes()
                );
            }
            if sample.compensation_state.is_some() {
                let report = p.ncf_model_report(stream).unwrap();
                for (i, name) in report.ordinary.output_names.iter().enumerate() {
                    let (expected, _) = p
                        .read_ncf_derived(stream, "ordinary", i, 0, d.events as usize)
                        .unwrap();
                    let raw_name = name.strip_prefix("Comp-").unwrap_or(name);
                    let index = sample
                        .original
                        .channels
                        .iter()
                        .position(|c| c.name == raw_name)
                        .unwrap();
                    let actual = &sample.working.as_ref().unwrap().columns[index];
                    for (a, b) in actual.iter().zip(expected.bytes().chunks_exact(4)) {
                        let b = f32::from_le_bytes(b.try_into().unwrap());
                        assert!(
                            (*a - b).abs() <= 1e-4 + 2e-6 * b.abs(),
                            "{name}: {a} != {b}"
                        );
                    }
                }
            }
            assert!(
                sample.compensation_source_id.is_none()
                    && sample.ordinary_source.is_none()
                    && !sample.compensation_control
            );
        }
        assert!(s.view().unwrap()["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w.as_str().unwrap().starts_with("NCF snapshot:")));
        if s.active().unwrap().compensation_state.is_some() {
            let raw = s.active().unwrap().original.columns.clone();
            s.dispatch(
                "quick_compensate",
                json!({"source":0,"target":1,"percent":17.}),
            )
            .unwrap();
            assert_eq!(s.active().unwrap().original.columns, raw);
        }
        p.validate_full().unwrap();
        assert_eq!(std::fs::read(source).unwrap(), original);
    }
}

#[test]
fn ncf_groups_and_filtered_streams_keep_their_saved_membership_without_activating_controls() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    ncf_workspace::import_new(&fixture("ncf-state", "owner-source-a.ncf"), &path).unwrap();
    let p = Project::open(&path, false).unwrap();
    let (s, _) = p.load_workspace(None).unwrap();
    let hierarchy = s.experiment_hierarchy.as_ref().unwrap();
    for sample in &s.samples {
        let meta = metadata(sample);
        let group = meta["group_id"].as_i64().unwrap();
        let node = hierarchy
            .nodes
            .iter()
            .find(|n| n.sample_ids.contains(&sample.id))
            .unwrap();
        assert_eq!(node.id, format!("ncf-group-{group}"));
        assert!(node.control.is_none() && !node.scope_enabled);
    }
    assert_eq!(s.samples.len(), 2);
    assert!(s
        .samples
        .iter()
        .any(|s| s.original.name.ends_with("(source-filtered)")));
    assert_ne!(
        metadata(&s.samples[0])["stream_id"],
        metadata(&s.samples[1])["stream_id"]
    );
    assert!(
        p.ncf_owner_model_report(metadata(&s.samples[0])["stream_id"].as_str().unwrap(), 101)
            .unwrap()
            .model
            .unwrap()
            .saved_states
            .auto_ordinary
            != Default::default()
    );
}

#[test]
fn failed_import_preserves_active_session_source_and_existing_destination() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    let mut files = WorkspaceFiles::default();
    let mut session = Session::default();
    session.dispatch("demo", json!({"events":100})).unwrap();
    let before = session.export_project().unwrap();
    for name in [
        "only-unmixed-residual.ncf",
        "detector-spectral-deferred.ncf",
        "bad-matrix-singular.ncf",
        "bad-matrix-nonsquare.ncf",
    ] {
        assert!(files
            .import_ncf(&mut session, &fixture("ncf-models", name), &path)
            .is_err());
        assert!(!path.exists());
        assert_eq!(session.export_project().unwrap(), before);
    }
    std::fs::write(&path, b"existing user data").unwrap();
    assert!(files
        .import_ncf(
            &mut session,
            &fixture("ncf-models", "ordinary-nonsymmetric.ncf"),
            &path
        )
        .is_err());
    assert_eq!(std::fs::read(&path).unwrap(), b"existing user data");
}

#[test]
fn save_as_keeps_archived_raw_words_and_source_models_with_the_new_session() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    let copy = temp.path().join("copy.flowforge");
    let mut files = WorkspaceFiles::default();
    let mut s = Session::default();
    files
        .import_ncf(&mut s, &fixture("ncf-state", "owner-source-a.ncf"), &path)
        .unwrap();
    let p = Project::open(&path, false).unwrap();
    let ids = p.samples().unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":0,"target":1,"percent":23.}),
    )
    .unwrap();
    files.save(&s, &copy).unwrap();
    let q = Project::open(&copy, false).unwrap();
    assert_ne!(p.project_id().unwrap(), q.project_id().unwrap());
    assert_eq!(
        q.load_workspace(None).unwrap().0.export_project().unwrap(),
        s.export_project().unwrap()
    );
    for item in ids {
        let d = p.descriptor(&item.stream_id).unwrap();
        for channel in 0..d.channel_count() {
            assert_eq!(
                p.read_range(&item.stream_id, channel, 0, item.events as usize)
                    .unwrap()
                    .0
                    .bytes(),
                q.read_range(&item.stream_id, channel, 0, item.events as usize)
                    .unwrap()
                    .0
                    .bytes()
            );
        }
        assert_eq!(
            serde_json::to_value(p.ncf_owner_model_report(&item.stream_id, 101).unwrap()).unwrap(),
            serde_json::to_value(q.ncf_owner_model_report(&item.stream_id, 101).unwrap()).unwrap()
        );
    }
    q.validate_full().unwrap();
    files.save(&s, &copy).unwrap();
    assert_eq!(q.workspace_info().unwrap().revision, 3);
    assert!(files.save(&s, &path).is_err());
}
