//! Independent adversarial checks of actual native capture and archive boundaries.
use flow_core::{native_library::NativeLibraryTransfer, session::Session};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles};
use serde_json::{json, Value};
use std::path::Path;

fn fixture() -> (Session, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/ncf-live-spectral/library-qc-complete.ncf");
    let path = dir.path().join("review.flowforge");
    ncf_workspace::import_live_spectral(&source, &path).unwrap();
    let mut session = Session::default();
    WorkspaceFiles::default().open(&mut session, &path).unwrap();
    (session, dir)
}
fn capture(session: &mut Session) -> Value {
    let id = session.spectral_specimens[0].id.clone();
    session
        .dispatch(
            "native_add_to_library_candidates",
            json!({"specimen_id":id}),
        )
        .unwrap()
}
fn transfer(entry: &Value, version: u32) -> Result<NativeLibraryTransfer, String> {
    NativeLibraryTransfer::from_value(
        json!({"format":"flowforge-native-reference-library","version":version,"entries":[entry]}),
    )
}

#[test]
fn actual_specimen_capture_origin_rejects_mixed_missing_and_borrowed_owner_authority() {
    let (mut session, _dir) = fixture();
    let before = session.export_project().unwrap();
    let report = capture(&mut session);
    let library = report["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["origin"]["specimen"].is_object())
        .expect("fixture produces a specimen-owned library candidate")
        .clone();
    assert!(transfer(&library, 3).is_ok());
    assert!(
        transfer(&library, 1).is_err(),
        "legacy transfer cannot erase typed specimen ownership"
    );
    let control = report["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["origin"]["sample_id"].is_string())
        .unwrap();
    assert!(
        transfer(control, 3).is_ok(),
        "new sample-owned archives carry catalog metadata"
    );
    let mut legacy = control.clone();
    legacy.as_object_mut().unwrap().remove("catalog");
    assert!(
        transfer(&legacy, 1).is_ok(),
        "historical sample-owned archives remain supported"
    );
    let mut both = library.clone();
    both["origin"]["sample_id"] = control["origin"]["sample_id"].clone();
    both["origin"]["sample_name"] = control["origin"]["sample_name"].clone();
    assert!(transfer(&both, 3).is_err());
    let mut neither = library.clone();
    neither["origin"]
        .as_object_mut()
        .unwrap()
        .remove("specimen");
    assert!(transfer(&neither, 3).is_err());
    let mut wrong_kind = library.clone();
    wrong_kind["origin"]["identity"] = control["origin"]["identity"].clone();
    assert!(transfer(&wrong_kind, 3).is_err());
    let mut borrowed = library.clone();
    assert!(control["origin"]["owner_acquisition"].is_object());
    borrowed["origin"]["owner_acquisition"] = control["origin"]["owner_acquisition"].clone();
    assert!(transfer(&borrowed, 3).is_err());
    let mut incomplete = control.clone();
    incomplete["origin"]
        .as_object_mut()
        .unwrap()
        .remove("sample_name");
    assert!(transfer(&incomplete, 3).is_err());
    let mut unknown = library;
    unknown["origin"]["specimen"]["invented_authority"] = json!(true);
    assert!(transfer(&unknown, 3).is_err());
    assert_eq!(session.export_project().unwrap(), before);
}

#[test]
fn native_capture_rejects_foreign_scope_and_unknown_requests_without_state_changes() {
    let (mut session, _dir) = fixture();
    let before = session.export_project().unwrap();
    let id = session.spectral_specimens[0].id.clone();
    for request in [
        json!({"specimen_id":id,"sample_id":"foreign-sample"}),
        json!({"specimen_id":"foreign-specimen"}),
        json!({"specimen_id":id,"recipient_id":"invented"}),
        json!({"specimen_id":id,"sample_id":42}),
    ] {
        assert!(session
            .dispatch("native_add_to_library_candidates", request)
            .is_err());
        assert_eq!(session.export_project().unwrap(), before);
    }
}

#[test]
fn pending_owned_sample_outside_comp_setup_blocks_whole_specimen_but_not_control_scope() {
    let (mut session, _dir) = fixture();
    let group = &session.spectral_specimens[0];
    let group_id = group.id.clone();
    let native = group.config.native_projection.as_ref().unwrap();
    let context = native.rebuild.as_ref().unwrap();
    let setup = context.setup_control_order.as_ref().unwrap();
    let control_id = setup[0].clone();
    let other_id = session
        .samples
        .iter()
        .find(|sample| !setup.contains(&sample.id))
        .unwrap()
        .id
        .clone();
    // Author one additional owned, acquired sample without adding a CompSetup
    // row. This tests the native GetSamples ownership gate separately from the
    // fixture's original control-only hierarchy.
    let hierarchy = session.experiment_hierarchy.as_mut().unwrap();
    for node in &mut hierarchy.nodes {
        node.sample_ids.retain(|id| id != &other_id);
    }
    hierarchy.nodes.iter_mut()
        .find(|node| matches!(&node.control,Some(flow_core::experiment_hierarchy::ControlBinding::Spectral{specimen_id}) if specimen_id == &group_id))
        .unwrap().sample_ids.push(other_id.clone());
    // Fault-inject only the existing public pending-reference flag carrier;
    // capture is read-only and must check ownership before reading fit payloads.
    let other = session
        .samples
        .iter_mut()
        .find(|sample| sample.id == other_id)
        .unwrap();
    other.reference_spectra = Some(serde_json::from_value(json!({
        "input":{"target_sample_id":other_id,"detectors":["BL1-H","BL2-H","BL3-H"],"controls":[]},
        "automatic_reference":null,"solver":{"method":"ls"},"status":"valid",
        "error":null,"report":{},"needs_update":true
    })).unwrap());
    let before = session.export_project().unwrap();
    let blocked = capture(&mut session);
    assert!(blocked["entries"].as_array().unwrap().is_empty());
    assert!(blocked["unavailable"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["reason"]
            .as_str()
            .is_some_and(|reason| reason.contains("update") || reason.contains("validation"))));
    let single = session
        .dispatch(
            "native_add_to_library_candidates",
            json!({"specimen_id":group_id,"sample_id":control_id}),
        )
        .unwrap();
    assert_eq!(
        single["entries"].as_array().unwrap().len(),
        1,
        "an unrelated owned pending member does not block single-control capture"
    );
    assert_eq!(session.export_project().unwrap(), before);
}
