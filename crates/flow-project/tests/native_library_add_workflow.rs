//! Authored workflow oracle atop a real synthetic NCF import. Catalog matching
//! metadata is deliberately authored here, not claimed as recovered vendor data.
#[path = "support/spectral_schema.rs"]
mod spectral_schema;
use flow_core::{
    native_library::{NativeLibraryRecord, NativeLibraryTransfer},
    ncf_import_instrument::{
        SavedImportInstrument, SavedImportInstrumentContext, SavedImportInstrumentKind,
    },
    ncf_library_metadata::{NativeLibrarySourceMetadata, NativeLibraryTimestamp},
    ncf_saved_state::SavedField,
    session::Session,
    user_library::UserLibrary,
};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path};

fn d<T>(value: T) -> SavedField<T> {
    SavedField::Decoded { value }
}
fn scene() -> Session {
    let dir = tempfile::tempdir().unwrap();
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/ncf-copied-setup-inventory/split-qc-independent-backgrounds.ncf");
    let out = dir.path().join("initial.flowforge");
    ncf_workspace::import_live_spectral(&source, &out).unwrap();
    let mut s = Session::default();
    WorkspaceFiles::default().open(&mut s, &out).unwrap();
    let names: BTreeMap<_, _> = s
        .samples
        .iter()
        .map(|s| (s.id.clone(), s.original.name.clone()))
        .collect();
    let signed_source = s
        .samples
        .iter()
        .find(|sample| {
            serde_json::from_str::<Value>(&sample.original.metadata[ncf_workspace::METADATA_KEY])
                .unwrap()["sc_id"]
                == 11
        })
        .unwrap()
        .id
        .clone();
    let native = s.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap();
    let context = native.rebuild.as_mut().unwrap();
    let instrument = d(SavedImportInstrumentContext {
        full: SavedField::Missing,
        lite: d(SavedImportInstrument {
            kind: SavedImportInstrumentKind::Lite,
            novo_cyte_type: d(2),
            advanteon_type: d(0),
            config_name: d("B".into()),
            for_cyte2: SavedField::Missing,
            system_information: SavedField::Missing,
            serial_number: d("AUTHORED-INSTRUMENT-1".into()),
            laser_config: SavedField::Missing,
            unprojected_fields: vec![],
        }),
    });
    for item in context
        .setup_import_instruments
        .as_mut()
        .unwrap()
        .values_mut()
    {
        *item = instrument.clone();
    }
    for (key, item) in context.setup_library_metadata.as_mut().unwrap() {
        let name = key
            .strip_prefix("control:")
            .and_then(|id| names.get(id))
            .cloned()
            .unwrap_or_else(|| key.clone());
        *item = d(NativeLibrarySourceMetadata {
            source_name: d(name),
            acquisition_time: d(
                NativeLibraryTimestamp::from_sqlite("2000-02-29 12:34:56.1234567").unwrap(),
            ),
            display_name: d(String::new()),
            marker: d("CD3".into()),
            control_type: d(1),
            note: d("First line\r\n\n Second line".into()),
        });
    }
    for reference in native
        .sources
        .values_mut()
        .chain(native.libraries.values_mut())
    {
        reference.calibration.laser_power_percentages = d(BTreeMap::from([("nm488".into(), 1.)]));
    }
    // Independent signed-reference oracle: these source cells have unchanged
    // nonnegative execution values, so capture must preserve their signed words.
    let reference = native.sources.get_mut(&signed_source).unwrap();
    reference.height.as_mut().unwrap().spectra[0]
        .values
        .as_mut()
        .unwrap()[1] = -0.25;
    reference.area.as_mut().unwrap().spectra[0]
        .values
        .as_mut()
        .unwrap()[1] = -0.0;
    s
}
fn capture(s: &mut Session, sample: Option<&str>) -> Vec<NativeLibraryRecord> {
    let result = s
        .dispatch(
            "native_add_to_library_candidates",
            json!({
                "specimen_id":s.spectral_specimens[0].id, "sample_id":sample
            }),
        )
        .unwrap();
    assert_eq!(result["unavailable"], json!([]));
    serde_json::from_value(result["entries"].clone()).unwrap()
}
fn request(existing: &[NativeLibraryRecord], incoming: &[NativeLibraryRecord]) -> Value {
    json!({"existing":existing, "candidates":incoming.iter().enumerate().map(|(i,r)|
        json!({"candidate_id":format!("insertion-{i}"),"record":r})).collect::<Vec<_>>(),
        "scope":"specimen","decisions":[],"created_at":"2026-10-15T12:00:00.123Z"})
}

#[test]
fn capture_plan_commit_reopen_preserves_signed_reference_and_all_original_events() {
    let mut s = scene();
    let before = s.export_project().unwrap();
    let current: Value = serde_json::from_str(&before).unwrap();
    assert_eq!(current["version"], 69);
    assert_eq!(spectral_schema::historical(&current, 68)["version"], 68);
    let entries = capture(&mut s, None);
    assert_eq!(entries.len(), 5);
    assert_eq!(entries.iter().filter(|e| e.is_unstained).count(), 2);
    for e in &entries {
        let SavedField::Decoded { value } = &e.catalog.as_ref().unwrap().source else {
            panic!()
        };
        assert_eq!(value.note, d("First line  Second line".into()));
        if e.is_unstained {
            assert_eq!(value.source_name, SavedField::Null);
        }
    }
    let signed = entries
        .iter()
        .find(|e| {
            let sample = s
                .samples
                .iter()
                .find(|s| Some(&s.id) == e.origin.sample_id.as_ref())
                .unwrap();
            serde_json::from_str::<Value>(&sample.original.metadata[ncf_workspace::METADATA_KEY])
                .unwrap()["sc_id"]
                == 11
        })
        .unwrap();
    assert_eq!(
        signed.reference.height.as_ref().unwrap().spectra[0]
            .values
            .as_ref()
            .unwrap(),
        &[1., -0.25, 0.4]
    );
    let area = signed.reference.area.as_ref().unwrap().spectra[0]
        .values
        .as_ref()
        .unwrap();
    assert_eq!(area, &[1., -0.0, 0.45]);
    assert_eq!(area[1].to_bits(), (-0.0_f64).to_bits());
    let plan = s
        .dispatch("preview_native_library_add", request(&[], &entries))
        .unwrap();
    assert_eq!(plan["blocked"], 0, "{plan}");
    assert_eq!(plan["unresolved"], 0);
    let added: Vec<NativeLibraryRecord> = serde_json::from_value(plan["entries"].clone()).unwrap();
    assert!(added.iter().take(3).all(|e| !e.is_unstained));
    for (i, b) in entries.iter().enumerate() {
        let a = added
            .iter()
            .find(|a| a.id == format!("insertion-{i}"))
            .unwrap();
        assert_eq!(
            serde_json::to_vec(&a.reference).unwrap(),
            serde_json::to_vec(&b.reference).unwrap()
        );
    }
    let library = UserLibrary::default()
        .updated_native(0, added.clone())
        .unwrap();
    assert_eq!(library.version, 4);
    assert!(library.updated_native(0, vec![]).is_err());
    let loaded = UserLibrary::from_value(serde_json::to_value(&library).unwrap()).unwrap();
    assert_eq!(
        serde_json::to_vec(&library).unwrap(),
        serde_json::to_vec(&loaded).unwrap()
    );
    let cleared = loaded.updated_native(1, vec![]).unwrap();
    assert_eq!(cleared.version, 4);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("reopen.flowforge");
    WorkspaceFiles::default().save(&s, &path).unwrap();
    let mut reopened = Session::default();
    WorkspaceFiles::default()
        .open(&mut reopened, &path)
        .unwrap();
    assert_eq!(reopened.export_project().unwrap(), before);
    assert_eq!(s.export_project().unwrap(), before);
    if let Some(out) = std::env::var_os("FLOWFORGE_NATIVE_LIBRARY_WORKFLOW_PREP") {
        let out = std::path::PathBuf::from(out);
        std::fs::create_dir_all(&out).unwrap();
        WorkspaceFiles::default()
            .save(&s, &out.join("initial.flowforge"))
            .unwrap();
        std::fs::write(out.join("oracle.json"), serde_json::to_vec_pretty(&json!({
            "specimen_id":s.spectral_specimens[0].id,
            "control_ids":entries.iter().filter(|e| !e.is_unstained).map(|e| e.origin.sample_id.clone().unwrap()).collect::<Vec<_>>(),
            "unstained_ids":entries.iter().filter(|e| e.is_unstained).map(|e| e.origin.sample_id.clone().unwrap()).collect::<Vec<_>>(),
            "expected_count":5,"ordinary_count":3,"unstained_count":2,
            "source_time":"630874244961234567",
            "note":"First line  Second line",
            "reference_expectations":[
                {"sc_id":11,"pulse":"height","parameter":"X-H","values":[1.,-0.25,0.4]},
                {"sc_id":11,"pulse":"area","parameter":"X-A","values":[1.,-0.0,0.45]}
            ],
            "origin":"Authored metadata and instrument on independently generated NCF; not vendor runtime output"
        })).unwrap()).unwrap();
    }
}

#[test]
fn sample_unstained_keeps_own_name_and_duplicate_decisions_are_separate_per_kind() {
    let mut s = scene();
    let entries = capture(&mut s, None);
    let unstained = entries.iter().find(|e| e.is_unstained).unwrap();
    let direct = capture(&mut s, unstained.origin.sample_id.as_deref());
    let SavedField::Decoded { value } = &direct[0].catalog.as_ref().unwrap().source else {
        panic!()
    };
    assert_eq!(
        value.source_name,
        d(direct[0].origin.sample_name.clone().unwrap())
    );
    assert_eq!(value.marker, d(String::new()));
    let mut req = request(&entries, &entries);
    let first = s
        .dispatch("preview_native_library_add", req.clone())
        .unwrap();
    assert_eq!(first["next_prompt"]["kind"], "ordinary");
    req["decisions"] = json!([{"candidate_id":first["next_prompt"]["candidate_id"],"replace":false,"apply_to_similar":true}]);
    let second = s
        .dispatch("preview_native_library_add", req.clone())
        .unwrap();
    assert_eq!(second["next_prompt"]["kind"], "unstained");
    req["decisions"].as_array_mut().unwrap().push(json!({"candidate_id":second["next_prompt"]["candidate_id"],"replace":true,"apply_to_similar":true}));
    let final_plan = s.dispatch("preview_native_library_add", req).unwrap();
    assert_eq!(final_plan["blocked"], 0);
    assert_eq!(final_plan["unresolved"], 0);
    assert_eq!(
        final_plan["actions"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|a| a["outcome"] == "skip")
            .count(),
        3
    );
    assert_eq!(
        final_plan["actions"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|a| a["outcome"] == "replace")
            .count(),
        2
    );
}

#[test]
fn renamed_control_uses_current_name_without_rewriting_source_metadata() {
    let mut s = scene();
    let entries = capture(&mut s, None);
    let control = entries.iter().find(|e| !e.is_unstained).unwrap();
    let id = control.origin.sample_id.as_ref().unwrap().clone();
    let source_map = s.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap()
        .rebuild
        .as_ref()
        .unwrap()
        .setup_library_metadata
        .clone();
    s.samples
        .iter_mut()
        .find(|sample| sample.id == id)
        .unwrap()
        .original
        .name = "Renamed control".into();
    let renamed = capture(&mut s, Some(&id));
    let SavedField::Decoded { value } = &renamed[0].catalog.as_ref().unwrap().source else {
        panic!()
    };
    assert_eq!(value.source_name, d("Renamed control".into()));
    assert_eq!(
        s.spectral_specimens[0]
            .config
            .native_projection
            .as_ref()
            .unwrap()
            .rebuild
            .as_ref()
            .unwrap()
            .setup_library_metadata,
        source_map
    );
    let result = s
        .dispatch("preview_native_library_add", request(&entries, &renamed))
        .unwrap();
    assert_eq!(result["actions"][0]["outcome"], "add");
}

#[test]
fn metadata_downgrade_and_unknown_fields_fail_atomically() {
    let mut s = scene();
    let baseline = s.export_project().unwrap();
    let entries = capture(&mut s, None);
    for version in [1, 2] {
        assert!(NativeLibraryTransfer::from_value(json!({"format":"flowforge-native-reference-library","version":version,"entries":entries})).is_err());
    }
    for version in [1, 2, 3] {
        assert!(UserLibrary::from_value(json!({"format":"flowforge-user-library","version":version,"generation":0,"entries":[],"native_entries":entries})).is_err());
    }
    let current: Value = serde_json::from_str(&baseline).unwrap();
    let mut doc = spectral_schema::historical(&current, 68);
    doc["version"] = json!(67);
    assert!(s
        .import_project(&doc.to_string())
        .unwrap_err()
        .contains("version 68"));
    let mut req = request(&[], &entries);
    req["candidates"][0]["record"]["catalog"]["source"]["value"]["future_semantics"] = json!(true);
    assert!(s.dispatch("preview_native_library_add", req).is_err());
    assert_eq!(s.export_project().unwrap(), baseline);
}
