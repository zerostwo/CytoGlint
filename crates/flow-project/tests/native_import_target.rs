//! Source-bound target capture is independent of copied references and UI input.
use flow_core::{
    native_import_target::{NativeImportAuthority, METADATA_KEY},
    session::Session,
};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::path::Path;

fn imported(dir: &Path) -> (Session, String) {
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/ncf-native-import-carriers/source-owned-instruments.ncf");
    let before = std::fs::read(&source).unwrap();
    let destination = dir.join("authority.flowforge");
    ncf_workspace::import_live_spectral(&source, &destination).unwrap();
    assert_eq!(std::fs::read(source).unwrap(), before);
    let session = Project::open(&destination, false)
        .unwrap()
        .load_workspace(None)
        .unwrap()
        .0;
    let id = session
        .samples
        .iter()
        .find(|sample| {
            serde_json::from_str::<Value>(&sample.original.metadata[ncf_workspace::METADATA_KEY])
                .unwrap()["sc_id"]
                == 21
        })
        .unwrap()
        .id
        .clone();
    (session, id)
}

#[test]
fn source_owned_target_preflight_is_readonly_and_survives_container_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let (mut session, id) = imported(dir.path());
    let before = session.export_project().unwrap();
    let target = session.native_library_import_target(&id).unwrap();
    assert!(target.has_data);
    let preparation = session
        .native_library_import_preparation_target(&id)
        .unwrap();
    assert!(!preparation.is_control);
    assert_eq!(preparation.height.channels, ["BL1", "BL2", "BL3"]);
    assert_eq!(
        preparation.area.channel_parameters,
        ["BL1-A", "BL2-A", "BL3-A"]
    );
    assert_eq!(
        preparation.gains.channel_gains.as_ref().unwrap()["BL1"],
        200.
    );
    assert_eq!(
        preparation.gains.channel_gains.as_ref().unwrap()["BL2"],
        50.
    );
    let fingerprint = session
        .native_library_import_target_fingerprint(&id)
        .unwrap();
    let report = session
        .dispatch(
            "native_library_import_preflight",
            json!({"sample_id":id,"records_json":[],"options":{}}),
        )
        .unwrap();
    assert_eq!(
        report,
        json!({"target_fingerprint":fingerprint,"records":[]})
    );
    assert_eq!(session.export_project().unwrap(), before);
    let path = dir.path().join("reopened.flowforge");
    WorkspaceFiles::default().save(&session, &path).unwrap();
    let mut reopened = Session::default();
    WorkspaceFiles::default()
        .open(&mut reopened, &path)
        .unwrap();
    assert_eq!(
        reopened
            .native_library_import_target_fingerprint(&id)
            .unwrap(),
        fingerprint
    );
    assert_eq!(reopened.export_project().unwrap(), before);
}

#[test]
fn historical_missing_target_is_unavailable_without_invented_recipient_facts() {
    let dir = tempfile::tempdir().unwrap();
    let (mut session, id) = imported(dir.path());
    session
        .samples
        .iter_mut()
        .find(|s| s.id == id)
        .unwrap()
        .original
        .metadata
        .remove(METADATA_KEY);
    let text = session.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&text).unwrap();
    assert!(reopened
        .native_library_import_target(&id)
        .unwrap_err()
        .contains("not captured"));
    assert!(!reopened
        .samples
        .iter()
        .find(|s| s.id == id)
        .unwrap()
        .original
        .metadata
        .contains_key(METADATA_KEY));
    let words = |s: &Session| {
        s.samples
            .iter()
            .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
            .collect::<Vec<_>>()
    };
    assert_eq!(words(&session), words(&reopened));
}

#[test]
fn altered_binding_layout_gain_and_nested_future_fields_reject_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let (session, id) = imported(dir.path());
    let before = session.export_project().unwrap();
    let sample_index = session.samples.iter().position(|s| s.id == id).unwrap();
    let original: Value =
        serde_json::from_str(&session.samples[sample_index].original.metadata[METADATA_KEY])
            .unwrap();
    for (pointer, value) in [
        ("/source_sha256", json!("0".repeat(64))),
        ("/stream_id", json!("different-stream")),
        ("/preparation/value/height/channels/0", json!("BL9")),
        ("/preparation/value/gains/channel_gains/BL1", json!(999.)),
        ("/preparation/value/enabled_channels/0", json!("BL9")),
        ("/compatibility/laser_powers/value/nm488", json!(777.)),
        ("/compatibility/instrument_linear_gain/value", json!(true)),
        ("/compatibility/native_import_allowed/value", json!(false)),
        (
            "/compatibility/channels/value/enabled_channel_ids/0",
            json!(9),
        ),
        (
            "/compatibility/instrument/value/full/value/config_name/value",
            json!("changed"),
        ),
    ] {
        let mut modified = original.clone();
        *modified
            .pointer_mut(pointer)
            .unwrap_or_else(|| panic!("Missing fixture path {pointer}")) = value;
        let mut doc: Value = serde_json::from_str(&before).unwrap();
        doc["session"]["samples"][sample_index]["original"]["metadata"][METADATA_KEY] =
            json!(modified.to_string());
        let mut recipient = Session::default();
        recipient.import_project(&before).unwrap();
        let recipient_before = recipient.export_project().unwrap();
        assert!(
            recipient.import_project(&doc.to_string()).is_err(),
            "accepted {pointer}"
        );
        assert!(
            recipient.export_project().unwrap() == recipient_before,
            "rejected {pointer} changed current session"
        );
    }
    let mut future = original.clone();
    future["compatibility"]["instrument"]["value"]["future_rule"] = json!(true);
    let mut mutated = session.clone();
    mutated.samples[sample_index]
        .original
        .metadata
        .insert(METADATA_KEY.into(), future.to_string());
    assert!(mutated.native_library_import_target(&id).is_err());
    let a: NativeImportAuthority = serde_json::from_value(original).unwrap();
    let mut b = a.clone();
    b.graph_sha256 = "0".repeat(64);
    assert_ne!(a.fingerprint().unwrap(), b.fingerprint().unwrap());
}

#[test]
fn preflight_rejects_unknown_options_and_malformed_records_without_changes() {
    let dir = tempfile::tempdir().unwrap();
    let (mut session, id) = imported(dir.path());
    let before = session.export_project().unwrap();
    for payload in [
        json!({"sample_id":id,"records_json":[],"options":{"invented":true}}),
        json!({"sample_id":id,"records_json":["{}"],"options":{}}),
        json!({"sample_id":id,"records_json":["not json"],"options":{}}),
    ] {
        assert!(session
            .dispatch("native_library_import_preflight", payload)
            .is_err());
        assert_eq!(session.export_project().unwrap(), before);
    }
}
