//! Real synthetic NCF copy -> non-control helper -> native save/reopen.
//! Authored metadata is explicit; this is not native UI enablement/runtime parity.
use flow_core::{
    native_copied_calibration::inventory::NativeSetupRow,
    native_library::NativeLibraryRecord,
    ncf_import_instrument::{
        SavedImportInstrument, SavedImportInstrumentContext, SavedImportInstrumentKind,
    },
    ncf_library_metadata::{NativeLibrarySourceMetadata, NativeLibraryTimestamp},
    ncf_saved_state::SavedField,
    session::Session,
};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles};
use serde_json::{json, Value};
use std::path::Path;
fn d<T>(value: T) -> SavedField<T> {
    SavedField::Decoded { value }
}
fn id(s: &Session, sc: u64) -> String {
    s.samples
        .iter()
        .find(|s| {
            serde_json::from_str::<Value>(&s.original.metadata[ncf_workspace::METADATA_KEY])
                .unwrap()["sc_id"]
                == sc
        })
        .unwrap()
        .id
        .clone()
}
fn setup(path: &Path) -> (Session, String) {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/ncf-copied-setup-inventory/split-qc-independent-backgrounds.ncf");
    let file = path.join("source.flowforge");
    ncf_workspace::import_live_spectral(&fixture, &file).unwrap();
    let mut s = Session::default();
    WorkspaceFiles::default().open(&mut s, &file).unwrap();
    let from = id(&s, 9);
    let to = id(&s, 21);
    s.dispatch(
        "share_compensation",
        json!({"source_id":from,"target_ids":[to],"mode":"copy","scope":"all"}),
    )
    .unwrap();
    (s, to)
}
fn rows(s: &Session, id: &str) -> Vec<NativeSetupRow> {
    s.samples
        .iter()
        .find(|v| v.id == id)
        .unwrap()
        .compensation_palette
        .as_ref()
        .unwrap()
        .frozen
        .as_ref()
        .unwrap()
        .native_calibration
        .as_ref()
        .unwrap()
        .setup_inventory
        .clone()
        .unwrap()
}
fn capture(s: &mut Session, id: &str) -> Value {
    s.dispatch(
        "native_sample_add_to_library_candidates",
        json!({"sample_id":id}),
    )
    .unwrap()
}
#[test]
fn actual_copy_reports_missing_lite_then_authored_metadata_survives_capture_save_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, to) = setup(dir.path());
    let before = s.export_project().unwrap();
    let unavailable = capture(&mut s, &to);
    assert!(unavailable["entries"].as_array().unwrap().is_empty());
    assert!(unavailable["unavailable"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["reason"]
            .as_str()
            .unwrap()
            .contains("stored Lite instrument")));
    assert_eq!(s.export_project().unwrap(), before);
    let instrument = d(SavedImportInstrumentContext {
        full: SavedField::Null,
        lite: d(SavedImportInstrument {
            kind: SavedImportInstrumentKind::Lite,
            novo_cyte_type: d(2),
            advanteon_type: d(0),
            config_name: d("B".into()),
            for_cyte2: SavedField::Missing,
            system_information: SavedField::Missing,
            serial_number: d("AUTHORED-DONOR".into()),
            laser_config: SavedField::Missing,
            unprojected_fields: vec![],
        }),
    });
    let sample = s.samples.iter_mut().find(|v| v.id == to).unwrap();
    for row in sample
        .compensation_palette
        .as_mut()
        .unwrap()
        .frozen
        .as_mut()
        .unwrap()
        .native_calibration
        .as_mut()
        .unwrap()
        .setup_inventory
        .as_mut()
        .unwrap()
    {
        row.import_instrument = Some(instrument.clone());
        row.library_metadata = Some(d(NativeLibrarySourceMetadata {
            source_name: d(format!("Native {}", row.source_name)),
            acquisition_time: d(
                NativeLibraryTimestamp::from_sqlite("2001-02-03 04:05:06.1234567").unwrap(),
            ),
            display_name: d("Dye display".into()),
            marker: d("Marker".into()),
            control_type: d(9),
            note: d("Note\r\nLine".into()),
        }));
    }
    let stored = rows(&s, &to);
    let before = s.export_project().unwrap();
    let result = capture(&mut s, &to);
    assert_eq!(result["unavailable"], json!([]));
    assert!(result["scope"].get("specimen_id").is_none());
    let entries: Vec<NativeLibraryRecord> =
        serde_json::from_value(result["entries"].clone()).unwrap();
    assert_eq!(entries.len(), stored.len());
    assert!(stored.iter().any(|row| !row.selected));
    for (entry, row) in entries.iter().zip(&stored) {
        assert_eq!(entry.origin.identity, row.identity);
        assert_eq!(
            serde_json::to_vec(&entry.reference).unwrap(),
            serde_json::to_vec(&row.reference).unwrap()
        );
        assert_eq!(entry.emission, row.emission);
        let SavedField::Decoded { value: metadata } = &entry.catalog.as_ref().unwrap().source
        else {
            panic!()
        };
        assert_eq!(
            metadata.acquisition_time,
            d(NativeLibraryTimestamp::from_nrbf(0).unwrap())
        );
        assert_eq!(metadata.control_type, d(0));
        assert_eq!(
            metadata.source_name,
            d(format!("Native {}", row.source_name))
        );
        assert_eq!(
            entry.catalog.as_ref().unwrap().serial_number,
            Some(d("AUTHORED-DONOR".into()))
        );
    }
    assert_eq!(s.export_project().unwrap(), before);
    let path = dir.path().join("captured.flowforge");
    WorkspaceFiles::default().save(&s, &path).unwrap();
    let mut reopened = Session::default();
    WorkspaceFiles::default()
        .open(&mut reopened, &path)
        .unwrap();
    assert_eq!(reopened.export_project().unwrap(), before);
    assert_eq!(capture(&mut reopened, &to), result);
    assert_eq!(
        serde_json::to_vec(&rows(&reopened, &to)).unwrap(),
        serde_json::to_vec(&stored).unwrap()
    );
}
#[test]
fn sample_without_own_control_state_is_still_control_when_parent_is_control_specimen() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, to) = setup(dir.path());
    let group = s.spectral_specimens[0].id.clone();
    let hierarchy = s.experiment_hierarchy.as_mut().unwrap();
    for node in &mut hierarchy.nodes {
        node.sample_ids.retain(|id| id != &to);
    }
    hierarchy.nodes.iter_mut().find(|n|matches!(&n.control,Some(flow_core::experiment_hierarchy::ControlBinding::Spectral{specimen_id}) if specimen_id==&group)).unwrap().sample_ids.push(to.clone());
    assert!(s
        .samples
        .iter()
        .find(|v| v.id == to)
        .unwrap()
        .spectral_control
        .is_none());
    let before = serde_json::to_vec(&s).unwrap();
    assert!(s
        .dispatch(
            "native_sample_add_to_library_candidates",
            json!({"sample_id":to})
        )
        .unwrap_err()
        .contains("specimen-owned"));
    assert_eq!(serde_json::to_vec(&s).unwrap(), before);
}
