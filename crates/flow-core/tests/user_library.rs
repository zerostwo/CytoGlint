use flow_core::{
    session::Session,
    spectral_library::LibraryEntry,
    user_library::{merge, storage, MergeRequest, UserLibrary},
};
use serde_json::json;
fn entry(id: &str) -> LibraryEntry {
    serde_json::from_value(json!({"id":id,"revision":1,"title":id,"role":"dye","material":"cells","detectors":["A","B"],"spectra":[{"source":{"name":"Dye","label":"Dye","range":262144.},"values":[1.,0.2],"normalization":"peak","normalization_detector":"A","emission_detector":"A","use_qc_gain":false}],"background":null,"calibration":null,"acquired_at":"2026-10-13T00:00:00Z","note":"original"})).unwrap()
}
fn request(
    existing: Vec<LibraryEntry>,
    incoming: Vec<LibraryEntry>,
    choices: serde_json::Value,
) -> MergeRequest {
    serde_json::from_value(json!({"existing":existing,"incoming":incoming,"choices":choices}))
        .unwrap()
}
#[test]
fn merge_requires_explicit_resolution_and_preserves_identity() {
    let old = entry("a");
    let mut incoming = old.clone();
    incoming.revision = 99;
    incoming.note = Some("changed".into());
    let p = merge(request(
        vec![old.clone()],
        vec![incoming.clone()],
        json!([]),
    ))
    .unwrap();
    assert_eq!(p["unresolved"], 1);
    assert_eq!(p["entries"][0]["note"], "original");
    let p = merge(request(
        vec![old.clone()],
        vec![incoming.clone()],
        json!([{"incoming_id":"a","action":"replace"}]),
    ))
    .unwrap();
    assert_eq!(p["entries"][0]["id"], "a");
    assert_eq!(p["entries"][0]["revision"], 2);
    assert_eq!(p["entries"][0]["note"], "changed");
    let p = merge(request(
        vec![old.clone()],
        vec![incoming],
        json!([{"incoming_id":"a","action":"keep_both","new_id":"b"}]),
    ))
    .unwrap();
    assert_eq!(p["entries"].as_array().unwrap().len(), 2);
    assert_eq!(p["entries"][1]["id"], "b");
    let p = merge(request(vec![old.clone()], vec![old], json!([]))).unwrap();
    assert_eq!(p["review"][0]["status"], "exact_duplicate");
    assert_eq!(p["entries"].as_array().unwrap().len(), 1);
}
#[test]
fn same_dye_and_vectors_do_not_merge_distinct_provenance() {
    let old = entry("a");
    let mut incoming = entry("b");
    incoming.material = "beads".into();
    incoming.acquired_at = Some("2026-10-14".into());
    let p = merge(request(vec![old], vec![incoming], json!([]))).unwrap();
    assert_eq!(p["entries"].as_array().unwrap().len(), 2);
    assert_eq!(p["review"][0]["same_dye_candidates"], json!(["a"]));
}
#[test]
fn malformed_batch_and_choices_reject() {
    let a = entry("a");
    assert!(merge(request(vec![], vec![a.clone(), a.clone()], json!([]))).is_err());
    let mut bad = a.clone();
    bad.spectra[0].values[0] = -1.;
    assert!(merge(request(vec![], vec![entry("b"), bad], json!([]))).is_err());
    assert!(merge(request(
        vec![a.clone()],
        vec![a.clone()],
        json!([{"incoming_id":"missing","action":"replace"}])
    ))
    .is_err());
    let mut b = a.clone();
    b.title = "new".into();
    assert!(merge(request(
        vec![a],
        vec![b],
        json!([{"incoming_id":"a","action":"keep_both","new_id":"a"}])
    ))
    .is_err());
}
#[test]
fn user_generation_cas_and_noop() {
    let empty = UserLibrary::default();
    let saved = empty.updated(0, vec![entry("a")]).unwrap();
    assert_eq!(saved.generation, 1);
    assert_eq!(saved.updated(1, saved.entries.clone()).unwrap(), saved);
    assert!(saved.updated(0, vec![]).is_err());
}
#[test]
fn native_store_retains_complete_catalog_on_failure_and_corruption() {
    let dir = std::env::temp_dir().join(format!(
        "flowforge-library-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let saved = storage::commit(&dir, 0, vec![entry("a")]).unwrap();
    assert_eq!(storage::read(&dir).unwrap(), saved);
    assert!(storage::commit(&dir, 0, vec![]).is_err());
    assert_eq!(storage::read(&dir).unwrap(), saved);
    std::fs::write(dir.join("reference-library.stale.tmp"), b"incomplete").unwrap();
    assert_eq!(storage::read(&dir).unwrap(), saved);
    std::fs::write(dir.join("reference-library.json"), b"invalid original").unwrap();
    assert!(storage::read(&dir).is_err());
    assert!(storage::commit(&dir, 1, vec![]).is_err());
    assert_eq!(
        std::fs::read(dir.join("reference-library.json")).unwrap(),
        b"invalid original"
    );
    std::fs::remove_dir_all(dir).unwrap();
}
#[test]
fn project_import_is_explicit_atomic_and_undoable() {
    let mut s = Session::default();
    let base = s.export_project().unwrap();
    let existing = s.spectral_library.clone();
    s.dispatch(
        "apply_project_library_catalog",
        json!({"expected":existing,"entries":[entry("a")]}),
    )
    .unwrap();
    assert!(s
        .dispatch(
            "apply_project_library_catalog",
            json!({"expected":[],"entries":[]})
        )
        .is_err());
    assert_eq!(s.spectral_library.len(), 1);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), base);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.spectral_library[0].id, "a");
    let mut fresh = Session::default();
    fresh.import_project(&s.export_project().unwrap()).unwrap();
    assert_eq!(fresh.spectral_library, s.spectral_library);
}

#[test]
fn replacement_preserves_catalog_position_and_portable_revisions() {
    let a = entry("a");
    let mut incoming = a.clone();
    incoming.title = "changed".into();
    let merged = merge(request(
        vec![a, entry("b")],
        vec![incoming.clone()],
        json!([{"incoming_id":"a","action":"replace"}]),
    ))
    .unwrap();
    assert_eq!(merged["entries"][0]["id"], "a");
    assert_eq!(merged["entries"][1]["id"], "b");
    incoming.revision = u64::MAX;
    assert!(merge(request(vec![], vec![incoming], json!([]))).is_err());
}

#[test]
fn user_library_v1_defaults_and_v2_never_silently_downgrades() {
    let legacy = json!({"format":"flowforge-user-library","version":1,"generation":0,"entries":[]});
    let old: UserLibrary = serde_json::from_value(legacy.clone()).unwrap();
    old.validate().unwrap();
    assert!(old.native_entries.is_empty());
    assert_eq!(serde_json::to_value(&old).unwrap(), legacy);
    assert_eq!(old.updated_native(0, vec![]).unwrap(), old);
    let mut modern = old;
    modern.version = 2;
    modern.validate().unwrap();
    let saved = modern.updated(0, vec![entry("legacy")]).unwrap();
    assert_eq!(saved.version, 2);
    assert_eq!(saved.updated_native(1, vec![]).unwrap(), saved);
    assert!(
        saved.updated_native(0, vec![]).is_err(),
        "even a stale no-op must reject"
    );
}

#[test]
fn native_and_legacy_updates_respect_portable_generation_limit() {
    let mut catalog = UserLibrary {
        version: 2,
        generation: 9_007_199_254_740_990,
        ..UserLibrary::default()
    };
    catalog.validate().unwrap();
    assert_eq!(
        catalog.updated_native(catalog.generation, vec![]).unwrap(),
        catalog
    );
    assert!(catalog
        .updated(catalog.generation, vec![entry("new")])
        .is_err());
    catalog.generation += 1;
    assert!(catalog.validate().is_err());
}

fn native_entry(id: &str) -> flow_core::native_library::NativeLibraryRecord {
    let pulse = |suffix: &str, coefficient: f64, qc: f64, background: f64| {
        json!({
            "channels":["BL1"],"channel_parameters":[format!("BL1-{suffix}")],"channel_use_flags":[true],
            "channel_parameter_qc_gain_coefficients":{"status":"decoded","value":{format!("BL1-{suffix}"):qc}},
            "spectra":[{"dye":"X","parameter":format!("X-{suffix}"),"values":[coefficient],"normalize_channel":"BL1","emission_channel":"BL1","auto_fluorescence":false,"unstained_owner":null,"archived_metadata_fields":[]}],
            "backgrounds":[{"name":"Blank","parameter":format!("Blank-{suffix}"),"unstained_owner":"Blank","values":[background],"archived_metadata_fields":[]}],"archived_metadata_fields":[]
        })
    };
    serde_json::from_value(json!({"id":id,"revision":1,"title":"Signed archive","dye":"X","source_name":"Original X","is_unstained":false,
        "reference":{"height":pulse("H",-0.25,2.,-3.),"area":pulse("A",1.5,7.,5.),"disabled_dyes":[],"unstained_controls":{"Blank":0},"active_unstained_owner":"Blank","archived_metadata_fields":[]},
        "emission":{"status":"missing"},"instrument":{"status":"missing"},
        "origin":{"sample_id":"source","sample_name":"Independent authored source","identity":{"kind":"control","sample_id":"source"},"owner_acquisition":null}
    })).unwrap()
}
fn native_transfer() -> flow_core::native_library::NativeLibraryTransfer {
    // Serialize the typed authored record so optional defaults are explicit;
    // the source H/A coefficients, QC and backgrounds above remain independent.
    flow_core::native_library::NativeLibraryTransfer::from_value(json!({"format":"flowforge-native-reference-library","version":1,"entries":[native_entry("signed")]})).unwrap()
}
struct Scratch(std::path::PathBuf);
impl Scratch {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "flowforge-native-library-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
#[test]
fn v2_native_and_legacy_commits_preserve_each_other_and_reject_stale_writers() {
    let dir = Scratch::new();
    let old = storage::commit(&dir.0, 0, vec![entry("legacy")]).unwrap();
    let native = native_entry("signed");
    let mixed = storage::commit_native(&dir.0, old.generation, vec![native.clone()]).unwrap();
    assert_eq!(mixed.version, 2);
    assert_eq!(mixed.entries, old.entries);
    assert_eq!(mixed.native_entries, vec![native.clone()]);
    assert_eq!(storage::read(&dir.0).unwrap(), mixed);
    assert!(storage::commit(&dir.0, old.generation, vec![]).is_err());
    assert!(storage::commit_native(&dir.0, old.generation, vec![]).is_err());
    assert_eq!(storage::read(&dir.0).unwrap(), mixed);
    let legacy_changed = storage::commit(&dir.0, mixed.generation, vec![entry("changed")]).unwrap();
    assert_eq!(legacy_changed.native_entries, vec![native]);
    let cleared = storage::commit_native(&dir.0, legacy_changed.generation, vec![]).unwrap();
    assert_eq!(cleared.entries, legacy_changed.entries);
    assert_eq!(cleared.version, 2);
    assert_eq!(storage::read(&dir.0).unwrap(), cleared);
    let mut v1 = mixed.clone();
    v1.version = 1;
    assert!(v1.validate().is_err());
    let mut overflow = mixed;
    overflow.generation = 9_007_199_254_740_990;
    assert!(overflow
        .updated_native(overflow.generation, vec![])
        .is_err());
}

#[test]
fn specimen_origin_upgrades_catalog_and_transfer_without_borrowing_sample_identity() {
    use flow_core::native_library::{required_transfer_version, NativeLibraryTransfer};
    let dir = Scratch::new();
    let mut raw = serde_json::to_value(native_entry("specimen-row")).unwrap();
    raw["origin"] = json!({"specimen":{"specimen_id":"owner-specimen","name":"Original specimen"},
        "identity":{"kind":"library","group_id":"library-row"},"owner_acquisition":null});
    raw["reference"]["height"]["spectra"][0]["values"][0] = json!(-0.0);
    let mut doc =
        json!({"format":"flowforge-native-reference-library","version":2,"entries":[raw]});
    let transfer = NativeLibraryTransfer::from_value(doc.clone()).unwrap();
    assert_eq!(required_transfer_version(&transfer.entries), 2);
    assert_eq!(required_transfer_version(&[native_entry("sample")]), 1);
    doc["version"] = json!(1);
    assert!(NativeLibraryTransfer::from_value(doc).is_err());
    let initial = storage::commit(&dir.0, 0, vec![entry("generic")]).unwrap();
    let saved =
        storage::commit_native(&dir.0, initial.generation, transfer.entries.clone()).unwrap();
    assert_eq!(saved.version, 3);
    assert_eq!(saved.entries, initial.entries);
    let read = storage::read(&dir.0).unwrap();
    assert!(
        flow_core::native_library::same_entries(&read.native_entries, &transfer.entries).unwrap()
    );
    assert_eq!(
        read.native_entries[0]
            .reference
            .height
            .as_ref()
            .unwrap()
            .spectra[0]
            .values
            .as_ref()
            .unwrap()[0]
            .to_bits(),
        (-0.0_f64).to_bits()
    );
    assert!(read.native_entries[0].origin.sample_id.is_none());
    assert!(read.native_entries[0].origin.sample_name.is_none());
    let export = dir.0.join("specimen.json");
    storage::save_native_transfer(&export, &transfer).unwrap();
    assert!(flow_core::native_library::same_entries(
        &storage::read_native_transfer(&export).unwrap().entries,
        &transfer.entries
    )
    .unwrap());
    let generic = storage::commit(&dir.0, read.generation, vec![entry("edited")]).unwrap();
    assert_eq!(generic.version, 3);
    assert!(
        flow_core::native_library::same_entries(&generic.native_entries, &read.native_entries)
            .unwrap()
    );
    assert!(storage::commit_native(&dir.0, read.generation, vec![]).is_err());
    assert_eq!(storage::read(&dir.0).unwrap(), generic);
    let cleared = storage::commit_native(&dir.0, generic.generation, vec![]).unwrap();
    assert_eq!(cleared.version, 3);
    assert_eq!(cleared.entries, generic.entries);
    assert!(cleared.native_entries.is_empty());
    assert_eq!(storage::read(&dir.0).unwrap(), cleared);
}

#[test]
fn mislabeled_specimen_catalog_is_rejected_without_rewriting_storage() {
    let dir = Scratch::new();
    let mut raw = serde_json::to_value(native_entry("specimen-row")).unwrap();
    raw["origin"] = json!({"specimen":{"specimen_id":"owner-specimen","name":"Original specimen"},
        "identity":{"kind":"library","group_id":"library-row"},"owner_acquisition":null});
    let entries = flow_core::user_library::parse_native_entries(json!([raw])).unwrap();
    let saved = storage::commit_native(&dir.0, 0, entries).unwrap();
    let path = dir.0.join("reference-library.json");
    for version in [1, 2, 5] {
        let mut bad = serde_json::to_value(&saved).unwrap();
        bad["version"] = json!(version);
        let bytes = serde_json::to_vec(&bad).unwrap();
        std::fs::write(&path, &bytes).unwrap();
        assert!(storage::read(&dir.0).is_err());
        assert!(storage::commit_native(&dir.0, saved.generation, vec![]).is_err());
        assert!(storage::commit(&dir.0, saved.generation, vec![]).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
    }
}
#[test]
fn native_catalog_validation_and_unknown_fields_preserve_original_file() {
    let dir = Scratch::new();
    let native = native_entry("signed");
    let saved = storage::commit_native(&dir.0, 0, vec![native.clone()]).unwrap();
    let path = dir.0.join("reference-library.json");
    let original = std::fs::read(&path).unwrap();
    assert!(
        storage::commit_native(&dir.0, saved.generation, vec![native.clone(), native]).is_err()
    );
    assert_eq!(std::fs::read(&path).unwrap(), original);
    let mut invalid = serde_json::to_value(saved).unwrap();
    invalid["native_entries"][0]["reference"]["height"]["future_signed_field"] = json!([9.]);
    assert!(
        flow_core::user_library::parse_native_entries(invalid["native_entries"].clone()).is_err()
    );
    let mut session = Session::default();
    let before = session.export_project().unwrap();
    assert!(session
        .dispatch("validate_user_library", invalid.clone())
        .is_err());
    assert_eq!(session.export_project().unwrap(), before);
    let invalid = serde_json::to_vec(&invalid).unwrap();
    std::fs::write(&path, &invalid).unwrap();
    assert!(storage::read(&dir.0).is_err());
    assert!(storage::commit(&dir.0, 1, vec![]).is_err());
    assert!(storage::commit_native(&dir.0, 1, vec![]).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), invalid);
}
#[test]
fn native_transfer_roundtrip_signed_payload_and_atomic_failure() {
    let dir = Scratch::new();
    let document = native_transfer();
    if let Some(prep) = std::env::var_os("FLOWFORGE_NATIVE_LIBRARY_PREP") {
        let prep = std::path::PathBuf::from(prep);
        std::fs::create_dir_all(&prep).unwrap();
        storage::save_native_transfer(
            &prep.join("signed.flowforge-native-library.json"),
            &document,
        )
        .unwrap();
        let mut conflicting = native_transfer();
        conflicting.entries[0].title = "Reviewed conflict candidate".into();
        conflicting.entries[0]
            .reference
            .height
            .as_mut()
            .unwrap()
            .spectra[0]
            .values = Some(vec![-0.5]);
        storage::save_native_transfer(
            &prep.join("conflict.flowforge-native-library.json"),
            &conflicting,
        )
        .unwrap();
        let legacy =
            json!({"format":"flowforge-spectral-library","version":1,"entries":[entry("legacy")]});
        std::fs::write(
            prep.join("legacy.flowforge-library.json"),
            serde_json::to_vec_pretty(&legacy).unwrap(),
        )
        .unwrap();
        let mut minus_zero = native_transfer();
        minus_zero.entries[0].id = "signed-zero".into();
        let h = minus_zero.entries[0].reference.height.as_mut().unwrap();
        h.spectra[0].values = Some(vec![-0.0]);
        h.backgrounds[0].values = Some(vec![-0.0]);
        h.channel_parameter_qc_gain_coefficients =
            serde_json::from_value(json!({"status":"decoded","value":{"BL1-H":-0.0}})).unwrap();
        let mut plus_zero = minus_zero.clone();
        plus_zero.entries[0]
            .reference
            .height
            .as_mut()
            .unwrap()
            .spectra[0]
            .values = Some(vec![0.0]);
        storage::save_native_transfer(
            &prep.join("minus-zero.flowforge-native-library.json"),
            &minus_zero,
        )
        .unwrap();
        storage::save_native_transfer(
            &prep.join("plus-zero-conflict.flowforge-native-library.json"),
            &plus_zero,
        )
        .unwrap();
        let oracle = json!({"native":document,"conflict":conflicting,"legacy":legacy,"minus_zero":minus_zero,"plus_zero_conflict":plus_zero,"limits":["Independent authored signed archive; missing instrument/emission evidence is retained as missing, not compatibility proof"]});
        std::fs::write(
            prep.join("oracle.json"),
            serde_json::to_vec_pretty(&oracle).unwrap(),
        )
        .unwrap();
    }
    let path = dir.0.join("transfer.json");
    storage::save_native_transfer(&path, &document).unwrap();
    let read = storage::read_native_transfer(&path).unwrap();
    assert_eq!(
        serde_json::to_value(&read).unwrap(),
        serde_json::to_value(&document).unwrap()
    );
    let original = std::fs::read(&path).unwrap();
    let mut invalid = native_transfer();
    invalid.version = 99;
    assert!(storage::save_native_transfer(&path, &invalid).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), original);
    let occupied = dir.0.join("occupied");
    std::fs::create_dir(&occupied).unwrap();
    std::fs::write(occupied.join("keep"), b"original").unwrap();
    assert!(storage::save_native_transfer(&occupied, &document).is_err());
    assert_eq!(std::fs::read(occupied.join("keep")).unwrap(), b"original");
    assert!(!std::fs::read_dir(&dir.0).unwrap().any(|e| e
        .unwrap()
        .file_name()
        .to_string_lossy()
        .ends_with(".tmp")));
    let mut unknown = serde_json::to_value(&document).unwrap();
    unknown["entries"][0]["reference"]["height"]["spectra"][0]["future_native_value"] = json!(3);
    std::fs::write(&path, serde_json::to_vec(&unknown).unwrap()).unwrap();
    assert!(storage::read_native_transfer(&path).is_err());
}
#[test]
fn native_and_legacy_concurrent_writers_share_one_cas_lock() {
    let dir = Scratch::new();
    let initial = storage::commit_native(&dir.0, 0, vec![native_entry("signed")]).unwrap();
    let gate = std::sync::Arc::new(std::sync::Barrier::new(3));
    let first_dir = dir.0.clone();
    let first_gate = gate.clone();
    let first = std::thread::spawn(move || {
        first_gate.wait();
        storage::commit(&first_dir, 1, vec![entry("legacy")])
    });
    let second_dir = dir.0.clone();
    let second_gate = gate.clone();
    let second = std::thread::spawn(move || {
        second_gate.wait();
        storage::commit_native(&second_dir, 1, vec![])
    });
    gate.wait();
    let first = first.join().unwrap();
    let second = second.join().unwrap();
    assert_ne!(first.is_ok(), second.is_ok());
    let final_catalog = storage::read(&dir.0).unwrap();
    assert_eq!(final_catalog.generation, 2);
    if first.is_ok() {
        assert_eq!(final_catalog.native_entries, initial.native_entries);
        assert_eq!(final_catalog.entries, vec![entry("legacy")]);
    } else {
        assert!(final_catalog.native_entries.is_empty());
        assert_eq!(final_catalog.entries, initial.entries);
    }
}

#[test]
fn native_signed_zero_update_is_committed_instead_of_discarded_as_noop() {
    let dir = Scratch::new();
    let mut negative = native_entry("signed-zero");
    negative.reference.height.as_mut().unwrap().spectra[0].values = Some(vec![-0.0]);
    let first = storage::commit_native(&dir.0, 0, vec![negative.clone()]).unwrap();
    assert_eq!(
        first
            .updated_native(1, vec![negative.clone()])
            .unwrap()
            .generation,
        1
    );
    let mut positive = negative;
    positive.reference.height.as_mut().unwrap().spectra[0].values = Some(vec![0.0]);
    let second = storage::commit_native(&dir.0, 1, vec![positive]).unwrap();
    assert_eq!(second.generation, 2);
    let read = storage::read(&dir.0).unwrap();
    assert_eq!(
        read.native_entries[0]
            .reference
            .height
            .as_ref()
            .unwrap()
            .spectra[0]
            .values
            .as_ref()
            .unwrap()[0]
            .to_bits(),
        0.0_f64.to_bits()
    );
    assert_eq!(
        first.native_entries[0]
            .reference
            .height
            .as_ref()
            .unwrap()
            .spectra[0]
            .values
            .as_ref()
            .unwrap()[0]
            .to_bits(),
        (-0.0_f64).to_bits()
    );
}

#[test]
fn native_string_transport_preserves_signed_zero_and_rejects_unknown_fields() {
    let mut negative = native_entry("signed-zero-wire");
    negative.reference.height.as_mut().unwrap().spectra[0].values = Some(vec![-0.0]);
    let string = serde_json::to_string(&vec![negative.clone()]).unwrap();
    let entries = flow_core::user_library::parse_native_entries(json!(string)).unwrap();
    assert_eq!(
        entries[0].reference.height.as_ref().unwrap().spectra[0]
            .values
            .as_ref()
            .unwrap()[0]
            .to_bits(),
        (-0.0_f64).to_bits()
    );
    let catalog = UserLibrary::default().updated_native(0, entries).unwrap();
    let wire = serde_json::to_string(&catalog).unwrap();
    let decoded = UserLibrary::from_value(json!(wire)).unwrap();
    assert!(flow_core::native_library::same_entries(
        &catalog.native_entries,
        &decoded.native_entries
    )
    .unwrap());
    let mut session = Session::default();
    let before = session.export_project().unwrap();
    let validated = session
        .dispatch(
            "validate_user_library",
            json!(serde_json::to_string(&catalog).unwrap()),
        )
        .unwrap();
    assert_eq!(
        validated["native_entries"][0]["reference"]["height"]["spectra"][0]["values"][0]
            .as_f64()
            .unwrap()
            .to_bits(),
        (-0.0_f64).to_bits()
    );
    assert_eq!(session.export_project().unwrap(), before);
    let mut bad = serde_json::to_value(&catalog).unwrap();
    bad["native_entries"][0]["reference"]["height"]["future"] = json!(true);
    assert!(UserLibrary::from_value(json!(bad.to_string())).is_err());
    assert!(flow_core::user_library::parse_native_entries(
        json!(bad["native_entries"].to_string())
    )
    .is_err());
}
