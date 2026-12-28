//! Regression for concurrent reference publication and deferred event unmixing.
//! The manual-only setup uses public commands; mixed error states are explicitly
//! authored from the documented aggregation branches, not vendor runtime output.
use flow_core::{
    auto_compensation_live::FitStatus, native_library_capture::NativeLibraryCaptureRequest,
    session::Session, spectral_saved::SavedSpectralPublication,
};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles};
use serde_json::{json, Value};
use std::path::Path;

fn manual_scene() -> (Session, String, String) {
    let dir = tempfile::tempdir().unwrap();
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/ncf-live-spectral/library-inactive-self.ncf");
    let out = dir.path().join("pending.flowforge");
    ncf_workspace::import_live_spectral(&source, &out).unwrap();
    let mut session = Session::default();
    WorkspaceFiles::default().open(&mut session, &out).unwrap();
    let group = session.spectral_specimens[0].id.clone();
    let sample = session
        .samples
        .iter()
        .find(|s| {
            serde_json::from_str::<Value>(&s.original.metadata[ncf_workspace::METADATA_KEY])
                .unwrap()["sc_id"]
                == 8
        })
        .unwrap()
        .id
        .clone();
    let mut config = serde_json::to_value(&session.spectral_specimens[0].config).unwrap();
    config["id"] = json!(group);
    for member in config["members"].as_array_mut().unwrap() {
        member["auto_update"] = json!(member["sample_id"] != sample);
    }
    session
        .dispatch("configure_spectral_specimen", config)
        .unwrap();
    session
        .dispatch("refresh_spectral_specimen", json!({"id":group}))
        .unwrap();
    let mut request = json!({"id":group,"expected_config":session.spectral_specimens[0].config,
        "actions":[{"kind":"self","sample_id":sample,
            "selection":{"kind":"library","setup_id":"ncf-library-101-0-X-H"}}]});
    let before_preview = session.export_project().unwrap();
    let preview = session
        .dispatch("preview_native_source_dialog", request.clone())
        .unwrap();
    assert_eq!(session.export_project().unwrap(), before_preview);
    request["base"] = preview["base"].clone();
    session
        .dispatch("apply_native_source_dialog", request)
        .unwrap();
    let control = session
        .samples
        .iter()
        .find(|s| s.id == sample)
        .unwrap()
        .spectral_control
        .as_ref()
        .unwrap();
    assert!(control.manual_unmix_required && control.needs_update);
    assert!(control.pending_model.is_none());
    assert_eq!(control.status, FitStatus::Valid);
    (session, group, sample)
}

fn assert_entry_capture(session: &Session, group: &str, sample: &str, enabled: bool) {
    let before = session.export_project().unwrap();
    let entry = serde_json::to_value(session.native_library_entry_view()).unwrap();
    assert_eq!(entry["samples"][sample]["enabled"], enabled, "{entry}");
    assert_eq!(entry["specimens"][group]["enabled"], enabled, "{entry}");
    for target in [Some(sample.to_owned()), None] {
        let capture = session
            .native_add_to_library_candidates(NativeLibraryCaptureRequest {
                specimen_id: group.to_owned(),
                sample_id: target,
            })
            .unwrap();
        if enabled {
            assert!(capture.unavailable.is_empty(), "{:?}", capture.unavailable);
            assert!(!capture.entries.is_empty());
        } else {
            assert!(capture.entries.is_empty());
            assert!(
                capture
                    .unavailable
                    .iter()
                    .any(|item| item.reason.contains("update or validation")),
                "{:?}",
                capture.unavailable
            );
        }
    }
    assert_eq!(
        session.export_project().unwrap(),
        before,
        "Entry inspection and candidate preparation must not mutate pending or accepted state"
    );
}

#[test]
fn actual_manual_source_apply_allows_accepted_reference_capture() {
    let (session, group, sample) = manual_scene();
    assert_entry_capture(&session, &group, &sample, true);
}

#[test]
fn failed_assembly_still_blocks_when_event_unmix_is_pending() {
    let (mut session, group, sample) = manual_scene();
    let control = session
        .samples
        .iter_mut()
        .find(|s| s.id == sample)
        .unwrap()
        .spectral_control
        .as_mut()
        .unwrap();
    // aggregate_spectral_candidates Err retains manual_unmix_required, snapshots
    // the preceding publication, and publishes this failed status.
    control
        .saved_assembly
        .as_mut()
        .unwrap()
        .interrupted_publication = Some(SavedSpectralPublication {
        pending_model: control.pending_model.clone(),
        empty_result: control.empty_result,
        needs_update: control.needs_update,
        status: control.status,
        error: control.error.clone(),
    });
    control.status = FitStatus::Invalid;
    control.empty_result = false;
    control.error = Some("Authored concurrent assembly failure".into());
    control.pending_model = None;
    assert_entry_capture(&session, &group, &sample, false);
    // The current failed status also blocks unsaved assemblies without a backup.
    session
        .samples
        .iter_mut()
        .find(|s| s.id == sample)
        .unwrap()
        .spectral_control
        .as_mut()
        .unwrap()
        .saved_assembly = None;
    assert_entry_capture(&session, &group, &sample, false);
}

#[test]
fn retained_pending_model_is_not_mistaken_for_manual_unmix_only() {
    let (mut session, group, sample) = manual_scene();
    let target = session.samples.iter_mut().find(|s| s.id == sample).unwrap();
    let mut pending = target.compensation_state.clone().unwrap();
    pending.matrix[0][0] += 0.125;
    target.spectral_control.as_mut().unwrap().pending_model = Some(pending);
    assert_entry_capture(&session, &group, &sample, false);
}

#[test]
fn pending_empty_publication_blocks_until_accepted_output_is_cleared() {
    let (mut session, group, sample) = manual_scene();
    let target = session.samples.iter_mut().find(|s| s.id == sample).unwrap();
    assert!(target.compensation_state.is_some());
    let control = target.spectral_control.as_mut().unwrap();
    control.empty_result = true;
    control.status = FitStatus::Invalid;
    control.error = Some("No active spectral sources remain for this specimen member".into());
    control.pending_model = None;
    // Generic pending-empty result retains accepted output; subsequent native
    // local preservation may additionally require manual event unmixing.
    assert_entry_capture(&session, &group, &sample, false);
    // Completed native empty assembly clears accepted output, distinguishing
    // event-unmix-only from a still-pending empty reference publication.
    session
        .samples
        .iter_mut()
        .find(|s| s.id == sample)
        .unwrap()
        .compensation_state = None;
    assert_entry_capture(&session, &group, &sample, true);
}
