use flow_core::session::Session;
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn fixture(name: &str) -> PathBuf {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/ncf-spectral")
        .join(name);
    if path.exists() {
        path
    } else {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/ncf-spectral-workspace")
            .join(name)
    }
}
fn near(actual: &[f32], expected: &Value) {
    let expected = expected.as_array().unwrap();
    assert_eq!(actual.len(), expected.len());
    for (a, b) in actual.iter().zip(expected) {
        let b = b.as_f64().unwrap();
        assert!(
            (f64::from(*a) - b).abs() <= 2e-5 + 2e-6 * b.abs(),
            "{a} != {b}"
        );
    }
}

#[test]
fn spectral_workspace_outputs_match_independent_saved_fixture_formulas() {
    let mut manifest: Value =
        serde_json::from_slice(&std::fs::read(fixture("manifest.json")).unwrap()).unwrap();
    let extra: Value = serde_json::from_slice(
        &std::fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../fixtures/ncf-spectral-workspace/manifest.json"),
        )
        .unwrap(),
    )
    .unwrap();
    manifest["fixtures"]
        .as_object_mut()
        .unwrap()
        .extend(extra["fixtures"].as_object().unwrap().clone());
    let mut accepted = 0;
    let mut rejected = 0;
    for (name, case) in manifest["fixtures"].as_object().unwrap() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("s.flowforge");
        let bad = case["workspace_status"] == "rejected"
            || ["height", "area"].iter().any(|pulse| {
                !matches!(
                    case["expected_spectral"][pulse]["status"].as_str(),
                    Some("ready" | "absent")
                )
            });
        let result = ncf_workspace::import_new(&fixture(name), &path);
        if bad {
            assert!(result.is_err(), "{name}");
            assert!(!path.exists());
            rejected += 1;
            continue;
        }
        result.unwrap_or_else(|e| panic!("{name}: {e}"));
        let project = Project::open(&path, false).unwrap();
        let (session, _) = project.load_workspace(None).unwrap();
        for sample in &session.samples {
            let provenance: Value =
                serde_json::from_str(&sample.original.metadata[ncf_workspace::METADATA_KEY])
                    .unwrap();
            assert_eq!(provenance["recipe"], "ncf-spectral-workspace-snapshot-v1");
            let table = provenance["source_table"].as_str().unwrap();
            let working = sample.working.as_ref().unwrap();
            let model = sample.compensation_state.as_ref().unwrap();
            assert!(sample.compensation_source_id.is_none() && !sample.compensation_control);
            // Read the serialized original independently of its current working state.
            assert_eq!(
                &working.columns[..sample.original.columns.len()],
                &sample.original.columns
            );
            let expectations = if case.get("expected_residual").is_some() {
                assert!(model.residual_full_matrix);
                vec![&case["expected_residual"]]
            } else {
                assert!(!model.residual_full_matrix && model.residual_matrix.is_none());
                ["height", "area"]
                    .iter()
                    .filter_map(|pulse| {
                        let p = &case["expected_spectral"][pulse];
                        (p["status"] == "ready").then_some(p)
                    })
                    .collect()
            };
            for expectation in expectations {
                let data = expectation["streams"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|s| s["table"] == table)
                    .unwrap();
                for column in data["columns"].as_array().unwrap() {
                    let name = column["name"].as_str().unwrap();
                    let index = working
                        .channels
                        .iter()
                        .position(|c| c.name == name)
                        .unwrap();
                    near(&working.columns[index], &column["f64_values"]);
                }
            }
        }
        project.validate_full().unwrap();
        accepted += 1;
    }
    assert_eq!((accepted, rejected), (18, 6));
}

#[test]
fn saved_cross_pulse_residual_remains_editable_and_survives_native_save_as() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("source.flowforge");
    let copy = temp.path().join("edited.flowforge");
    let mut files = WorkspaceFiles::default();
    let mut session = Session::default();
    files
        .import_ncf(
            &mut session,
            &fixture("ls-height-area-cross-residual.ncf"),
            &path,
        )
        .unwrap();
    let original = session.active().unwrap().original.clone();
    let count = original.channels.len();
    session
        .dispatch(
            "quick_compensate",
            json!({"source":count,"target":count+2,"percent":23.}),
        )
        .unwrap();
    let model = session
        .active()
        .unwrap()
        .compensation_state
        .as_ref()
        .unwrap();
    assert!(model.residual_full_matrix);
    assert_eq!(model.residual_matrix.as_ref().unwrap()[2][0], 0.23);
    assert_eq!(session.active().unwrap().original.columns, original.columns);
    let expected = session.export_project().unwrap();
    files.save(&session, &copy).unwrap();
    let mut reopened = Session::default();
    files.open(&mut reopened, &copy).unwrap();
    assert_eq!(reopened.export_project().unwrap(), expected);
    let source = Project::open(&path, false).unwrap();
    let dest = Project::open(&copy, false).unwrap();
    assert_ne!(source.project_id().unwrap(), dest.project_id().unwrap());
    for stream in source.samples().unwrap() {
        let d = source.descriptor(&stream.stream_id).unwrap();
        for c in 0..d.channel_count() {
            assert_eq!(
                source
                    .read_range(&stream.stream_id, c, 0, stream.events as usize)
                    .unwrap()
                    .0
                    .bytes(),
                dest.read_range(&stream.stream_id, c, 0, stream.events as usize)
                    .unwrap()
                    .0
                    .bytes()
            );
        }
    }
}
