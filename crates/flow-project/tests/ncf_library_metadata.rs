//! Independently authored SQL/NRBF timestamps survive import without JS rounding.
use flow_core::{
    ncf_library_metadata::{NativeDateTimeCarrier, NativeDateTimeKind},
    ncf_saved_state::SavedField,
    session::Session,
};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles};
use serde_json::Value;
use std::path::Path;
#[test]
fn exact_source_metadata_survives_real_ncf_and_workspace_reload() {
    let dir = tempfile::tempdir().unwrap();
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/ncf-library-metadata/exact-time.ncf");
    let out = dir.path().join("metadata.flowforge");
    ncf_workspace::import_live_spectral(&source, &out).unwrap();
    let mut session = Session::default();
    WorkspaceFiles::default().open(&mut session, &out).unwrap();
    let native = session.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap();
    let map = native
        .rebuild
        .as_ref()
        .unwrap()
        .setup_library_metadata
        .as_ref()
        .unwrap();
    for (sc, ticks, raw) in [
        (7, "630874244961234567", "2000-02-29 12:34:56.1234567"),
        (8, "3155378975999999999", "9999-12-31 23:59:59.9999999"),
        (9, "0", "0001-01-01 00:00:00"),
    ] {
        let sample = session
            .samples
            .iter()
            .find(|s| {
                serde_json::from_str::<Value>(&s.original.metadata[ncf_workspace::METADATA_KEY])
                    .unwrap()["sc_id"]
                    == sc
            })
            .unwrap();
        let SavedField::Decoded { value: metadata } = &map[&format!("control:{}", sample.id)]
        else {
            panic!("metadata missing")
        };
        let SavedField::Decoded { value: t } = &metadata.acquisition_time else {
            panic!("timestamp missing")
        };
        assert_eq!(t.wall_ticks, ticks);
        assert_eq!(t.kind, NativeDateTimeKind::Unspecified);
        assert_eq!(
            t.carrier,
            NativeDateTimeCarrier::SqliteText { raw: raw.into() }
        );
        t.validate().unwrap();
        assert_eq!(
            metadata.note,
            SavedField::Decoded {
                value: "Control note\r\n\n second".into()
            }
        );
        assert_eq!(
            metadata.source_name,
            SavedField::Decoded {
                value: format!("Live spectral control {sc}")
            }
        );
    }
    let SavedField::Decoded { value: metadata } = map
        .iter()
        .find(|(k, _)| k.starts_with("library:"))
        .unwrap()
        .1
    else {
        panic!("library metadata missing")
    };
    let SavedField::Decoded { value: t } = &metadata.acquisition_time else {
        panic!("library timestamp missing")
    };
    assert_eq!(t.wall_ticks, "630874244961234567");
    assert_eq!(t.kind, NativeDateTimeKind::LocalAmbiguous);
    assert_eq!(
        t.carrier,
        NativeDateTimeCarrier::Nrbf {
            date_data_hex: format!("{:016x}", 630874244961234567u64 | (3 << 62))
        }
    );
    assert_eq!(
        metadata.note,
        SavedField::Decoded {
            value: "Library note\r\nsecond".into()
        }
    );
    let expected_map = map.clone();
    let id_for = |sc: i64| {
        session
            .samples
            .iter()
            .find(|s| {
                serde_json::from_str::<Value>(&s.original.metadata[ncf_workspace::METADATA_KEY])
                    .unwrap()["sc_id"]
                    == sc
            })
            .unwrap()
            .id
            .clone()
    };
    let from = id_for(7);
    let to = id_for(13);
    let invalid_source = session.samples.iter().find(|s| s.id == to).unwrap();
    let source_meta: Value =
        serde_json::from_str(&invalid_source.original.metadata[ncf_workspace::METADATA_KEY])
            .unwrap();
    assert_eq!(source_meta["source_acquisition_time"]["status"], "invalid");
    session
        .dispatch(
            "share_compensation",
            serde_json::json!({"source_id":from,"target_ids":[to],"mode":"copy","scope":"all"}),
        )
        .unwrap();
    let copied = session
        .samples
        .iter()
        .find(|s| s.id == to)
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
        .as_ref()
        .unwrap();
    for row in copied {
        assert_eq!(
            row.library_metadata.as_ref(),
            expected_map.get(&row.identity.key())
        );
    }
    let snapshot = session.export_project().unwrap();
    let mut restored = Session::default();
    restored.import_project(&snapshot).unwrap();
    assert_eq!(restored.export_project().unwrap(), snapshot);
    let mut invalid: Value = serde_json::from_str(&snapshot).unwrap();
    let key = expected_map.keys().next().unwrap();
    invalid["session"]["spectral_specimens"][0]["config"]["native_projection"]["rebuild"]
        ["setup_library_metadata"][key]["value"]["acquisition_time"]["value"]["wall_ticks"] =
        Value::String("42".into());
    assert!(restored.import_project(&invalid.to_string()).is_err());
}
