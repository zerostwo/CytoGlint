//! Complete copied inventories are archived without preparing or applying them.
#[path = "support/spectral_schema.rs"]
mod spectral_schema;
use flow_core::{native_library::NativeLibraryTransfer, session::Session, user_library::storage};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::path::Path;

fn sample_id(s: &Session, number: u64) -> String {
    s.samples
        .iter()
        .find(|x| {
            serde_json::from_str::<Value>(&x.original.metadata[ncf_workspace::METADATA_KEY])
                .unwrap()["sc_id"]
                == number
        })
        .unwrap()
        .id
        .clone()
}
fn initial(dir: &Path) -> (Session, String) {
    initial_fixture(
        dir,
        "ncf-copied-setup-inventory/split-qc-independent-backgrounds.ncf",
    )
}
fn initial_fixture(dir: &Path, fixture: &str) -> (Session, String) {
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures")
        .join(fixture);
    let path = dir.join("source.flowforge");
    ncf_workspace::import_live_spectral(&source, &path).unwrap();
    let mut session = Session::default();
    WorkspaceFiles::default().open(&mut session, &path).unwrap();
    let from = sample_id(&session, 9);
    let to = sample_id(&session, 21);
    session
        .dispatch(
            "share_compensation",
            json!({"source_id":from,"target_ids":[to],"mode":"copy","scope":"all"}),
        )
        .unwrap();
    (session, to)
}
fn candidates(s: &mut Session) -> Value {
    s.dispatch("native_library_candidates", json!({})).unwrap()
}
fn numeric_words(s: &Session) -> Vec<(Vec<u32>, Vec<u32>)> {
    s.samples
        .iter()
        .map(|sample| {
            (
                sample
                    .original
                    .columns
                    .iter()
                    .flatten()
                    .map(|v| v.to_bits())
                    .collect(),
                sample
                    .data()
                    .columns
                    .iter()
                    .flatten()
                    .map(|v| v.to_bits())
                    .collect(),
            )
        })
        .collect()
}

#[test]
fn captures_every_stored_row_including_unselected_independent_background_and_qc() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id) = initial(dir.path());
    let before = s.export_project().unwrap();
    let before_words = numeric_words(&s);
    let sample = s.samples.iter().find(|x| x.id == id).unwrap();
    let rows = sample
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
        .unwrap();
    let acquisition = sample.native_acquisition.clone();
    assert!(rows.iter().any(|r| !r.selected));
    assert!(rows.iter().any(|r| r.is_unstained
        && [&r.reference.height, &r.reference.area]
            .into_iter()
            .flatten()
            .any(|p| !p.backgrounds.is_empty())));
    let report = candidates(&mut s);
    assert_eq!(report["unavailable"], json!([]));
    let entries: Vec<_> = report["entries"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["origin"]["sample_id"] == id)
        .collect();
    assert_eq!(entries.len(), rows.len());
    for (entry, row) in entries.iter().zip(&rows) {
        assert_eq!(
            entry["reference"],
            serde_json::to_value(&row.reference).unwrap()
        );
        assert_eq!(
            entry["emission"],
            serde_json::to_value(&row.emission).unwrap()
        );
        assert_eq!(
            entry["origin"]["identity"],
            serde_json::to_value(&row.identity).unwrap()
        );
        assert_eq!(
            entry["origin"]["owner_acquisition"],
            serde_json::to_value(&acquisition).unwrap()
        );
        assert_eq!(
            entry["instrument"],
            json!({"status":"missing"}),
            "owner is not historical donor instrument"
        );
        assert_eq!(
            entry["import_instrument"],
            serde_json::to_value(&row.import_instrument).unwrap()
        );
        assert_eq!(entry["source_name"], row.source_name);
    }
    assert_eq!(
        candidates(&mut s),
        report,
        "repeated read produces stable snapshot IDs"
    );
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(
        numeric_words(&s),
        before_words,
        "original and computed IEEE words unchanged"
    );
}

#[test]
fn global_archive_transfer_and_project_reopen_preserve_snapshot_identity_and_science() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, _) = initial(dir.path());
    let before = s.export_project().unwrap();
    let before_words = numeric_words(&s);
    let report = candidates(&mut s);
    let document=NativeLibraryTransfer::from_value(json!({"format":"flowforge-native-reference-library","version":3,"entries":report["entries"]})).unwrap();
    let library = dir.path().join("global-library");
    storage::commit_native(&library, 0, document.entries.clone()).unwrap();
    let transfer = dir.path().join("native-library.json");
    storage::save_native_transfer(&transfer, &document).unwrap();
    let imported = storage::read_native_transfer(&transfer).unwrap();
    assert_eq!(imported, document);
    assert_eq!(
        storage::read(&library).unwrap().native_entries,
        document.entries
    );
    let file = dir.path().join("reopen.flowforge");
    WorkspaceFiles::default().save(&s, &file).unwrap();
    Project::open(&file, false)
        .unwrap()
        .validate_full()
        .unwrap();
    let mut reopened = Session::default();
    WorkspaceFiles::default()
        .open(&mut reopened, &file)
        .unwrap();
    assert_eq!(candidates(&mut reopened), report);
    assert_eq!(reopened.export_project().unwrap(), before);
    assert_eq!(numeric_words(&reopened), before_words);
    let review = reopened
        .dispatch(
            "preview_native_library_merge",
            json!({"existing":document.entries,"incoming":imported.entries}),
        )
        .unwrap();
    assert_eq!(review["unresolved"], 0);
    assert!(review["review"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["status"] == "exact_duplicate"));
    drop(s);
    drop(reopened);
    assert_eq!(
        storage::read(&library).unwrap().native_entries,
        document.entries,
        "archive independent of session lifetime"
    );
}

#[test]
fn changes_to_saved_snapshot_change_identity_without_mutating_an_archived_record() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id) = initial(dir.path());
    let report = candidates(&mut s);
    let mut changed = s.clone();
    let sample = changed.samples.iter_mut().find(|x| x.id == id).unwrap();
    let rows = sample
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
        .unwrap();
    rows[0].source_name.push_str(" renamed");
    let next = candidates(&mut changed);
    let original: Vec<_> = report["entries"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["origin"]["sample_id"] == id)
        .collect();
    let changed: Vec<_> = next["entries"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["origin"]["sample_id"] == id)
        .collect();
    assert_ne!(original[0]["id"], changed[0]["id"]);
    for (before, after) in original.iter().skip(1).zip(changed.iter().skip(1)) {
        assert_eq!(before, after);
    }
    assert_eq!(candidates(&mut s), report);
}

fn captured_instruments(s: &Session, id: &str) -> std::collections::BTreeMap<String, Value> {
    let rows = s
        .samples
        .iter()
        .find(|x| x.id == id)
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
    rows.iter()
        .map(|row| {
            (
                row.identity.key(),
                serde_json::to_value(&row.import_instrument).unwrap(),
            )
        })
        .collect()
}
fn onward_recipient(s: &mut Session, from: &str) -> String {
    use std::collections::BTreeMap;
    let mut data = s
        .samples
        .iter()
        .find(|x| x.id == from)
        .unwrap()
        .original
        .clone();
    let template: BTreeMap<String, String> = serde_json::from_str(include_str!(
        "../../../fixtures/instrument/instrument-a10-metadata.json"
    ))
    .unwrap();
    data.metadata = ["$CYT", "#NCCytometerInfo", "#NCFLConfig"]
        .into_iter()
        .map(|key| (key.into(), template[key].clone()))
        .collect();
    data.metadata.insert("$DATATYPE".into(), "F".into());
    data.metadata.insert(
        "#NCLaserPowerSettings".into(),
        "ID,MaxPower,PowerPercentage\n488nm,143,0.75".into(),
    );
    for i in 0..6 {
        data.metadata
            .insert(format!("$P{}R", i + 1), "262144".into());
        data.metadata.insert(format!("$P{}V", i + 1), "100".into());
        data.metadata
            .insert(format!("#NCP{i}C"), (i % 3 + 1).to_string());
    }
    s.import_fcs(
        "Different onward instrument",
        &flow_core::fcs::write_fcs(&data, None).unwrap(),
    )
    .unwrap();
    let id = s.active_id.clone().unwrap();
    s.dispatch(
        "share_compensation",
        json!({"source_id":from,"target_ids":[id],"mode":"copy","scope":"all"}),
    )
    .unwrap();
    id
}

#[test]
fn actual_ncf_source_owned_instruments_survive_onward_copy_remove_transfer_and_reopen() {
    use sha2::{Digest, Sha256};
    let root =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-native-import-carriers");
    let manifest: Value =
        serde_json::from_slice(&std::fs::read(root.join("manifest.json")).unwrap()).unwrap();
    let source = root.join("source-owned-instruments.ncf");
    let bytes = std::fs::read(&source).unwrap();
    assert_eq!(format!("{:x}", Sha256::digest(&bytes)), manifest["sha256"]);
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id) = initial_fixture(
        dir.path(),
        "ncf-native-import-carriers/source-owned-instruments.ncf",
    );
    let before = captured_instruments(&s, &id);
    for number in [7, 8, 9, 10, 11] {
        let sample = sample_id(&s, number);
        let context = &before[&format!("control:{sample}")];
        assert_eq!(context["status"], "decoded");
        assert_eq!(context["value"]["lite"]["status"], "missing");
        let instrument = &context["value"]["full"]["value"];
        assert_eq!(instrument["kind"], "full");
        assert_eq!(
            instrument["serial_number"]["value"],
            manifest["instruments"][number.to_string()]["serial"]
        );
        assert_eq!(
            instrument["config_name"]["status"],
            manifest["instruments"][number.to_string()]["config_status"]
        );
        if number != 8 && number != 11 {
            assert_eq!(
                instrument["config_name"]["value"],
                manifest["instruments"][number.to_string()]["config"]
            );
        }
        assert_ne!(
            instrument["serial_number"]["value"],
            "authored-instrument-SC21"
        );
    }
    let original_words: Vec<_> = numeric_words(&s).into_iter().map(|x| x.0).collect();
    let next = onward_recipient(&mut s, &id);
    assert_eq!(captured_instruments(&s, &next), before);
    let removed = sample_id(&s, 8);
    let row = serde_json::to_value(s.samples.iter().find(|x| x.id == next).unwrap()).unwrap();
    s.dispatch("apply_spectral_draft", json!({"sample_id":next,
        "base":{"model":row["compensation_state"],"palette":row["compensation_palette"],"acquisition_calibration":row["acquisition_calibration"]},
        "operations":[{"kind":"remove_source","identity":{"kind":"control","sample_id":removed}}]})).unwrap();
    let mut expected = before.clone();
    expected.remove(&format!("control:{removed}"));
    assert_eq!(captured_instruments(&s, &next), expected);
    assert_eq!(
        captured_instruments(&s, &id),
        before,
        "removal in recipient cannot edit donor inventory"
    );
    let words_after: Vec<_> = numeric_words(&s)
        .into_iter()
        .take(original_words.len())
        .map(|x| x.0)
        .collect();
    assert_eq!(words_after, original_words);
    let document = s.export_project().unwrap();
    let current: Value = serde_json::from_str(&document).unwrap();
    assert_eq!(current["version"], 69);
    assert_eq!(spectral_schema::historical(&current, 68)["version"], 68);
    let mut reopened = Session::default();
    reopened.import_project(&document).unwrap();
    assert_eq!(captured_instruments(&reopened, &next), expected);
    let workspace = dir.path().join("source-owned-reopen.flowforge");
    WorkspaceFiles::default()
        .save(&reopened, &workspace)
        .unwrap();
    Project::open(&workspace, false)
        .unwrap()
        .validate_full()
        .unwrap();
    let mut from_disk = Session::default();
    WorkspaceFiles::default()
        .open(&mut from_disk, &workspace)
        .unwrap();
    assert_eq!(
        from_disk.export_project().unwrap(),
        reopened.export_project().unwrap()
    );
    assert_eq!(numeric_words(&from_disk), numeric_words(&reopened));
    reopened = from_disk;
    let archive = candidates(&mut reopened);
    for entry in archive["entries"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["origin"]["sample_id"] == next)
    {
        let key = format!(
            "control:{}",
            entry["origin"]["identity"]["sample_id"].as_str().unwrap()
        );
        assert_eq!(entry["import_instrument"], expected[&key]);
        assert_eq!(entry["instrument"]["status"], "missing");
    }
    let transfer = NativeLibraryTransfer::from_value(json!({"format":"flowforge-native-reference-library","version":3,"entries":archive["entries"]})).unwrap();
    let path = dir.path().join("source-owned-library.json");
    storage::save_native_transfer(&path, &transfer).unwrap();
    assert_eq!(storage::read_native_transfer(&path).unwrap(), transfer);
    assert_eq!(std::fs::read(source).unwrap(), bytes);
}

#[test]
fn captured_source_instrument_requires_schema65_and_rejects_nested_future_data_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let (s, id) = initial_fixture(
        dir.path(),
        "ncf-native-import-carriers/source-owned-instruments.ncf",
    );
    let saved: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let index = saved["session"]["samples"]
        .as_array()
        .unwrap()
        .iter()
        .position(|s| s["id"] == id)
        .unwrap();
    let reject = |value: Value| {
        let mut target = s.clone();
        let before = target.export_project().unwrap();
        let error = target.import_project(&value.to_string()).unwrap_err();
        assert_eq!(target.export_project().unwrap(), before);
        error
    };
    let mut downgrade = spectral_schema::historical(&saved, 65);
    downgrade["version"] = json!(64);
    let error = reject(downgrade);
    assert!(error.contains("version 65"), "{error}");
    for suffix in [
        "",
        "/value",
        "/value/full",
        "/value/full/value",
        "/value/full/value/serial_number",
    ] {
        let mut changed = saved.clone();
        let path = format!("/session/samples/{index}/compensation_palette/frozen/native_calibration/setup_inventory/0/import_instrument{suffix}");
        changed
            .pointer_mut(&path)
            .unwrap()
            .as_object_mut()
            .unwrap()
            .insert("future_authority".into(), json!(true));
        reject(changed);
    }
    let mut changed = saved.clone();
    let map = changed.pointer_mut("/session/spectral_specimens/0/config/native_projection/rebuild/setup_import_instruments").unwrap().as_object_mut().unwrap();
    map.values_mut()
        .next()
        .unwrap()
        .as_object_mut()
        .unwrap()
        .insert("future_authority".into(), json!(true));
    reject(changed);
    let mut unknown_row = saved;
    unknown_row["session"]["spectral_specimens"][0]["config"]["native_projection"]["rebuild"]
        ["setup_import_instruments"]["control:invented"] = json!({"status":"missing"});
    reject(unknown_row);
}

#[test]
fn historical_uncaptured_records_stay_unknown_and_do_not_silently_refresh() {
    let dir = tempfile::tempdir().unwrap();
    let (s, _) = initial(dir.path());
    let current: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let historical = spectral_schema::historical(&current, 63);
    let mut reopened = Session::default();
    reopened.import_project(&historical.to_string()).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&reopened.export_project().unwrap()).unwrap()["version"],
        63
    );
    for entry in candidates(&mut reopened)["entries"].as_array().unwrap() {
        assert!(entry.get("import_instrument").is_none());
        assert_eq!(entry["instrument"]["status"], "missing");
    }
}

#[test]
fn native_library_missing_carrier_is_captured_without_borrowing_a_control_instrument() {
    let dir = tempfile::tempdir().unwrap();
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/ncf-live-spectral/library-qc-complete.ncf");
    let workspace = dir.path().join("library.flowforge");
    ncf_workspace::import_live_spectral(&source, &workspace).unwrap();
    let mut session = Session::default();
    WorkspaceFiles::default()
        .open(&mut session, &workspace)
        .unwrap();
    let native = session.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap();
    let rebuild = native.rebuild.as_ref().unwrap();
    let evidence = rebuild.setup_import_instruments.as_ref().unwrap();
    let libraries: Vec<_> = evidence
        .iter()
        .filter(|(key, _)| key.starts_with("library:"))
        .collect();
    assert!(!libraries.is_empty());
    for (_, instrument) in libraries {
        assert_eq!(
            serde_json::to_value(instrument).unwrap(),
            json!({"status":"missing"})
        );
    }
    assert!(evidence
        .iter()
        .any(|(key, instrument)| key.starts_with("control:")
            && serde_json::to_value(instrument).unwrap()["status"] == "decoded"));
    let before = session.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&before).unwrap();
    assert_eq!(reopened.export_project().unwrap(), before);
}

fn copied_native_library_fixture(name: &str, dir: &Path) -> (Session, String, String) {
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/ncf-live-spectral")
        .join(name);
    let workspace = dir.join("library.flowforge");
    ncf_workspace::import_live_spectral(&source, &workspace).unwrap();
    let mut session = Session::default();
    WorkspaceFiles::default()
        .open(&mut session, &workspace)
        .unwrap();
    let from = sample_id(&session, 7);
    let to = sample_id(&session, 13);
    session
        .dispatch(
            "share_compensation",
            json!({"source_id":from,"target_ids":[to],"mode":"copy","scope":"all"}),
        )
        .unwrap();
    (session, from, to)
}
fn assert_library_copy_oracle(session: &Session, id: &str, fixture: &str) {
    // Source SC7 and independent recipient SC13 use the identical authored raw
    // events/gains. These expected H/A outputs come from the Python fixture
    // normal-equation oracle, not this implementation's unmixing solver.
    let manifest: Value = serde_json::from_str(include_str!(
        "../../../fixtures/ncf-live-spectral/manifest.json"
    ))
    .unwrap();
    let expected = &manifest["fixtures"][fixture]["samples"]["7"]["expected_residual"];
    let sample = session.samples.iter().find(|s| s.id == id).unwrap();
    for column in expected["streams"][0]["columns"].as_array().unwrap() {
        let name = column["name"].as_str().unwrap();
        let index = sample
            .data()
            .channels
            .iter()
            .position(|c| c.name == name)
            .unwrap();
        let values = column["f64_values"].as_array().unwrap();
        assert_eq!(sample.data().columns[index].len(), values.len());
        for (actual, expected) in sample.data().columns[index].iter().zip(values) {
            let actual = f64::from(*actual);
            let expected = expected.as_f64().unwrap();
            assert!(
                (actual - expected).abs() <= 3e-5 + 3e-6 * expected.abs(),
                "{fixture}/{name}: {actual} != {expected}"
            );
        }
    }
}
fn independent_copy_outputs(
    session: &Session,
    id: &str,
) -> std::collections::BTreeMap<String, Vec<f64>> {
    fn solve(mut a: Vec<Vec<f64>>, mut b: Vec<f64>) -> Vec<f64> {
        for col in 0..b.len() {
            let pivot = (col..b.len())
                .max_by(|x, y| a[*x][col].abs().total_cmp(&a[*y][col].abs()))
                .unwrap();
            a.swap(col, pivot);
            b.swap(col, pivot);
            let divisor = a[col][col];
            assert!(divisor.abs() > 1e-12);
            for value in &mut a[col][col..] {
                *value /= divisor;
            }
            b[col] /= divisor;
            let row = a[col].clone();
            for i in 0..b.len() {
                if i != col {
                    let scale = a[i][col];
                    for (value, pivot) in a[i][col..].iter_mut().zip(&row[col..]) {
                        *value -= scale * pivot;
                    }
                    b[i] -= scale * b[col];
                }
            }
        }
        b
    }
    let sample = session.samples.iter().find(|s| s.id == id).unwrap();
    let model = sample.compensation_state.as_ref().unwrap();
    assert_eq!(model.method, "ls");
    assert!(model.spectral_background.is_none());
    let names = model.source_channels.as_ref().unwrap();
    let n = names.len();
    let gram: Vec<Vec<f64>> = (0..n)
        .map(|i| {
            (0..n)
                .map(|j| model.matrix.iter().map(|row| row[i] * row[j]).sum())
                .collect()
        })
        .collect();
    let mut values: std::collections::BTreeMap<String, Vec<f64>> =
        names.iter().map(|s| (s.name.clone(), vec![])).collect();
    for event in 0..sample.original.events() {
        let rhs = (0..n)
            .map(|i| {
                model
                    .matrix
                    .iter()
                    .zip(&model.channels)
                    .map(|(row, channel)| {
                        row[i] * f64::from(sample.original.columns[*channel][event])
                    })
                    .sum()
            })
            .collect();
        let unmixed = solve(gram.clone(), rhs)
            .into_iter()
            .map(|v| f64::from(v as f32))
            .collect();
        let expected = solve(model.residual_matrix.clone().unwrap(), unmixed);
        for (name, expected) in names.iter().zip(expected) {
            let channel = sample
                .data()
                .channels
                .iter()
                .position(|c| c.name == name.name)
                .unwrap();
            let actual = f64::from(sample.data().columns[channel][event]);
            assert!(
                (actual - expected).abs() <= 3e-5 + 3e-6 * expected.abs(),
                "{}/{event}: {actual} != {expected}",
                name.name
            );
            values.get_mut(&name.name).unwrap().push(expected);
        }
    }
    values
}
fn frozen_value(session: &Session, id: &str) -> Value {
    serde_json::to_value(
        session
            .samples
            .iter()
            .find(|s| s.id == id)
            .unwrap()
            .compensation_palette
            .as_ref()
            .unwrap()
            .frozen
            .as_ref()
            .unwrap(),
    )
    .unwrap()
}

#[test]
fn native_library_qc_copy_pairs_distinct_pulse_origins_from_one_inventory_row() {
    let dir = tempfile::tempdir().unwrap();
    let (mut session, from, to) =
        copied_native_library_fixture("library-qc-complete.ncf", dir.path());
    let source = session.samples.iter().find(|s| s.id == from).unwrap();
    let target = session.samples.iter().find(|s| s.id == to).unwrap();
    assert_eq!(source.original.columns, target.original.columns);
    assert_eq!(
        source.compensation_state.as_ref().unwrap().matrix,
        target.compensation_state.as_ref().unwrap().matrix
    );
    assert_library_copy_oracle(&session, &to, "library-qc-complete.ncf");
    let frozen = frozen_value(&session, &to);
    let rows = frozen["native_calibration"]["setup_inventory"]
        .as_array()
        .unwrap();
    let library = rows
        .iter()
        .find(|row| row["identity"]["kind"] == "library")
        .unwrap();
    assert_eq!(library["origins"].as_array().unwrap().len(), 2);
    assert_ne!(library["origins"][0], library["origins"][1]);
    assert_eq!(
        frozen["native_calibration"]["alternative_setup"]["native_calibration"]["version"],
        1
    );
    assert!(
        frozen["native_calibration"]["alternative_setup"]["native_calibration"]
            .get("setup_inventory")
            .is_none()
    );
    for pulse in ["Z-H", "Z-A"] {
        let row = frozen["sources"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["name"] == pulse)
            .unwrap();
        let aliases: Vec<_> = row["options"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|o| o["origin"]["kind"] == "library")
            .collect();
        assert_eq!(
            aliases.len(),
            1,
            "one exact pulse alias; no empty cross-family duplicate"
        );
        assert!(!aliases[0]["source"].is_null());
        assert!(!aliases[0]["values"].is_null());
    }
    let words = numeric_words(&session);
    let archive = candidates(&mut session);
    assert!(archive["entries"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["origin"]["sample_id"] == to
            && e["origin"]["identity"]["kind"] == "library"
            && e["import_instrument"]["status"] == "missing"));
    let path = dir.path().join("library-copy-reopened.flowforge");
    WorkspaceFiles::default().save(&session, &path).unwrap();
    let mut reopened = Session::default();
    WorkspaceFiles::default()
        .open(&mut reopened, &path)
        .unwrap();
    assert_eq!(numeric_words(&reopened), words);
    assert_eq!(frozen_value(&reopened, &to), frozen);
    assert_library_copy_oracle(&reopened, &to, "library-qc-complete.ncf");
}

fn author_copied_emission_maps(session: &mut Session, id: &str) {
    // These older independent fixtures intentionally omit native display maps.
    // Author just this UI prerequisite explicitly for the References operation;
    // no event, fitted reference, gain, QC or applied matrix is replaced.
    let sample = session.samples.iter_mut().find(|s| s.id == id).unwrap();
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
        let channel_id = match row.dye.as_str() {
            "X" => 1,
            "Y" => 2,
            "Z" => 3,
            _ => panic!("unexpected dye"),
        };
        row.emission = serde_json::from_value(json!({"status":"decoded","value":{"channel_id":channel_id,"channels":{"rows":[{"id":1,"display_name":"BL1"},{"id":2,"display_name":"BL2"},{"id":3,"display_name":"BL3"}],"missing_is_null":true}}})).unwrap();
    }
}
fn author_paired_library_alternative(session: &mut Session, id: &str) {
    // Independent authored provenance fixture: reuse SC8's already validated
    // signed H/A snapshot, declare it one detached library row with two pulse
    // IDs. This exercises selection without claiming SC8 was a vendor library.
    let control = sample_id(session, 8);
    let mut document: Value = serde_json::from_str(&session.export_project().unwrap()).unwrap();
    let sample = document["session"]["samples"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|s| s["id"] == id)
        .unwrap();
    let frozen = &mut sample["compensation_palette"]["frozen"];
    let row = frozen["native_calibration"]["setup_inventory"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|row| row["identity"]["sample_id"] == control)
        .unwrap();
    row["identity"] = json!({"kind":"library","group_id":"authored-paired-X"});
    row["origins"] = json!([{"kind":"library","setup_id":"authored-X-H"},{"kind":"library","setup_id":"authored-X-A"}]);
    for binding in row["bindings"].as_array_mut().unwrap() {
        let suffix = if binding["source_name"].as_str().unwrap().ends_with("-H") {
            "H"
        } else {
            "A"
        };
        binding["option_id"] = json!(format!("authored-option-{suffix}"));
    }
    fn replace(setup: &mut Value, control: &str) {
        let mut replacements = Vec::new();
        for source in setup["sources"].as_array_mut().unwrap() {
            let suffix = if source["name"].as_str().unwrap().ends_with("-H") {
                "H"
            } else {
                "A"
            };
            let name = source["name"].as_str().unwrap().to_owned();
            for option in source["options"].as_array_mut().unwrap() {
                if option["origin"] == json!({"kind":"control","sample_id":control}) {
                    replacements.push((
                        name.clone(),
                        option["id"].clone(),
                        json!(format!("authored-option-{suffix}")),
                    ));
                    option["id"] = json!(format!("authored-option-{suffix}"));
                    option["origin"] =
                        json!({"kind":"library","setup_id":format!("authored-X-{suffix}")});
                }
            }
        }
        for (name, old, new) in replacements {
            if setup["selected"][&name] == old {
                setup["selected"][&name] = new.clone();
            }
            for raw in setup["native_calibration"]["sources"]
                .as_array_mut()
                .unwrap()
            {
                if raw["source_name"] == name && raw["option_id"] == old {
                    raw["option_id"] = new.clone();
                }
            }
        }
    }
    replace(frozen, &control);
    replace(
        &mut frozen["native_calibration"]["alternative_setup"],
        &control,
    );
    session.import_project(&document.to_string()).unwrap();
}
fn copied_selection(session: &mut Session, id: &str, selections: Value) -> Result<Value, String> {
    session.dispatch(
        "apply_copied_references",
        json!({"sample_id":id,"active_owner":null,"disabled_sources":[],"selections":selections}),
    )
}

#[test]
fn single_pulse_library_choice_propagates_to_paired_row_and_rejects_foreign_origin_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let (mut session, _, to) = copied_native_library_fixture("library-qc-complete.ncf", dir.path());
    assert_library_copy_oracle(&session, &to, "library-qc-complete.ncf");
    author_paired_library_alternative(&mut session, &to);
    author_copied_emission_maps(&mut session, &to);
    let initial_numeric = numeric_words(&session);
    let target_index = session.samples.iter().position(|s| s.id == to).unwrap();
    let original_words: Vec<_> = initial_numeric.iter().map(|x| x.0.clone()).collect();
    let initial = frozen_value(&session, &to);
    let sources = initial["sources"].as_array().unwrap();
    let option = |name: &str, kind: &str| {
        sources.iter().find(|s| s["name"] == name).unwrap()["options"]
            .as_array()
            .unwrap()
            .iter()
            .find(|o| o["origin"]["kind"] == kind)
            .unwrap()["id"]
            .clone()
    };
    let height = option("X-H", "library");
    let area = option("X-A", "library");
    assert_ne!(height, area);
    let control = option("X-H", "control");
    if let Ok(directory) = std::env::var("FLOWFORGE_NATIVE_LIBRARY_PAIR_PREP") {
        let directory = std::path::PathBuf::from(directory);
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("paired-library-before.flowforge");
        WorkspaceFiles::default().save(&session, &path).unwrap();
        let manifest: Value = serde_json::from_str(include_str!(
            "../../../fixtures/ncf-live-spectral/manifest.json"
        ))
        .unwrap();
        std::fs::write(directory.join("oracle.json"), serde_json::to_vec_pretty(&json!({"project":path,"sample_id":to,"height_option":height,"area_option":area,"control_option":control,"expected_before":manifest["fixtures"]["library-qc-complete.ncf"]["samples"]["7"]["expected_residual"],"authored":"SC8 copied reference relabeled as detached library; display maps authored; original numeric arrays unchanged"})).unwrap()).unwrap();
    }
    copied_selection(
        &mut session,
        &to,
        json!([{"source_name":"X-H","option_id":control}]),
    )
    .unwrap();
    independent_copy_outputs(&session, &to);
    let control_frozen = frozen_value(&session, &to);
    assert_ne!(control_frozen["selected"]["X-H"], height);
    assert_ne!(control_frozen["selected"]["X-A"], area);
    assert_ne!(
        numeric_words(&session)[target_index].1,
        initial_numeric[target_index].1
    );
    let before = session.export_project().unwrap();
    assert!(copied_selection(
        &mut session,
        &to,
        json!([{"source_name":"X-H","option_id":height},{"source_name":"X-A","option_id":control}])
    )
    .is_err());
    assert_eq!(session.export_project().unwrap(), before);
    copied_selection(
        &mut session,
        &to,
        json!([{"source_name":"X-H","option_id":height}]),
    )
    .unwrap();
    let after = frozen_value(&session, &to);
    assert_eq!(after["selected"]["X-H"], height);
    assert_eq!(after["selected"]["X-A"], area);
    let after_expected = independent_copy_outputs(&session, &to);
    if let Ok(directory) = std::env::var("FLOWFORGE_NATIVE_LIBRARY_PAIR_PREP") {
        let path = std::path::PathBuf::from(directory).join("oracle.json");
        let mut oracle: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        oracle["expected_after"] = serde_json::to_value(&after_expected).unwrap();
        oracle["after_matrix"] =
            serde_json::to_value(&session.samples[target_index].compensation_state).unwrap();
        std::fs::write(path, serde_json::to_vec_pretty(&oracle).unwrap()).unwrap();
    }
    let values = numeric_words(&session);
    copied_selection(
        &mut session,
        &to,
        json!([{"source_name":"X-H","option_id":height},{"source_name":"X-A","option_id":area}]),
    )
    .unwrap();
    assert_eq!(numeric_words(&session), values);
    assert_eq!(
        numeric_words(&session)
            .into_iter()
            .map(|x| x.0)
            .collect::<Vec<_>>(),
        original_words
    );
    let saved = session.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(numeric_words(&reopened), values);
    assert_eq!(independent_copy_outputs(&reopened, &to), after_expected);
}

#[test]
fn split_native_library_rows_and_tampered_alternative_origins_reject_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let (session, _, id) = copied_native_library_fixture("library-qc-complete.ncf", dir.path());
    let saved: Value = serde_json::from_str(&session.export_project().unwrap()).unwrap();
    let index = saved["session"]["samples"]
        .as_array()
        .unwrap()
        .iter()
        .position(|s| s["id"] == id)
        .unwrap();
    let reject = |value: Value| {
        let mut target = session.clone();
        let before = target.export_project().unwrap();
        assert!(target.import_project(&value.to_string()).is_err());
        assert_eq!(target.export_project().unwrap(), before);
    };
    let mut split = saved.clone();
    let rows = split["session"]["samples"][index]["compensation_palette"]["frozen"]
        ["native_calibration"]["setup_inventory"]
        .as_array_mut()
        .unwrap();
    let row = rows
        .iter_mut()
        .find(|row| row["identity"]["kind"] == "library")
        .unwrap();
    let mut other = row.clone();
    let origins = row["origins"].as_array().unwrap().clone();
    row["identity"]["group_id"] = json!("lookalike-first-row");
    other["identity"]["group_id"] = json!("lookalike-second-row");
    row["origins"] = json!([origins[0]]);
    other["origins"] = json!([origins[1]]);
    let first_height = origins[0]["setup_id"].as_str().unwrap().ends_with("-H");
    row["bindings"]
        .as_array_mut()
        .unwrap()
        .retain(|b| b["source_name"].as_str().unwrap().ends_with("-H") == first_height);
    other["bindings"]
        .as_array_mut()
        .unwrap()
        .retain(|b| b["source_name"].as_str().unwrap().ends_with("-H") != first_height);
    // Names, dye and signed values remain identical; two rows are not one origin.
    rows.push(other);
    reject(split);
    let mut tampered = saved.clone();
    let options = tampered["session"]["samples"][index]["compensation_palette"]["frozen"]
        ["native_calibration"]["alternative_setup"]["sources"]
        .as_array_mut()
        .unwrap();
    let source = options.iter_mut().find(|s| s["name"] == "Z-A").unwrap();
    source["options"][0]["origin"]["setup_id"] = json!("ncf-library-101-0-Z-H");
    reject(tampered);
    let mut duplicate = saved;
    let rows = duplicate["session"]["samples"][index]["compensation_palette"]["frozen"]
        ["native_calibration"]["setup_inventory"]
        .as_array_mut()
        .unwrap();
    let mut row = rows
        .iter()
        .find(|row| row["identity"]["kind"] == "library")
        .unwrap()
        .clone();
    row["identity"]["group_id"] = json!("another-id-same-origins");
    rows.push(row);
    reject(duplicate);
}

#[test]
fn absent_native_setup_row_for_accepted_z_baseline_still_rejects_copy_atomically() {
    // This separate fixture has accepted Z numbers but only X/Y controls and
    // an X library in its source registry. No unique Z setup row can be archived.
    // Pairing known library pulses must not invent the absent baseline provenance.
    let dir = tempfile::tempdir().unwrap();
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/ncf-live-spectral/library-inactive-self.ncf");
    let path = dir.path().join("missing-row.flowforge");
    ncf_workspace::import_live_spectral(&source, &path).unwrap();
    let mut session = Session::default();
    WorkspaceFiles::default().open(&mut session, &path).unwrap();
    let from = sample_id(&session, 7);
    let to = sample_id(&session, 13);
    let before = session.export_project().unwrap();
    let error = session
        .dispatch(
            "share_compensation",
            json!({"source_id":from,"target_ids":[to],"mode":"copy","scope":"all"}),
        )
        .unwrap_err();
    assert!(
        error.contains("Native complete setup option has no unique source row"),
        "{error}"
    );
    assert_eq!(session.export_project().unwrap(), before);
}

#[test]
fn loaded_equivalent_aliases_preserve_each_explicit_pulse_option() {
    let dir = tempfile::tempdir().unwrap();
    let (mut session, _, id) = copied_native_library_fixture("library-qc-complete.ncf", dir.path());
    author_paired_library_alternative(&mut session, &id);
    author_copied_emission_maps(&mut session, &id);
    let mut document: Value = serde_json::from_str(&session.export_project().unwrap()).unwrap();
    let sample = document["session"]["samples"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|s| s["id"] == id)
        .unwrap();
    let frozen = &mut sample["compensation_palette"]["frozen"];
    let row = frozen["native_calibration"]["setup_inventory"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|r| r["identity"]["group_id"] == "authored-paired-X")
        .unwrap();
    for suffix in ["H", "A"] {
        row["bindings"].as_array_mut().unwrap().push(json!({"source_name":format!("X-{suffix}"),"option_id":format!("cross-alias-{suffix}")}));
    }
    fn add_aliases(setup: &mut Value) {
        for suffix in ["H", "A"] {
            let name = format!("X-{suffix}");
            let primary = format!("authored-option-{suffix}");
            let alias = format!("cross-alias-{suffix}");
            let source = setup["sources"]
                .as_array_mut()
                .unwrap()
                .iter_mut()
                .find(|s| s["name"] == name)
                .unwrap();
            let mut extra = source["options"]
                .as_array()
                .unwrap()
                .iter()
                .find(|o| o["id"] == primary)
                .unwrap()
                .clone();
            extra["id"] = json!(alias);
            extra["origin"] = json!({"kind":"library","setup_id":format!("authored-X-{}",if suffix=="H" {"A"} else {"H"})});
            source["options"].as_array_mut().unwrap().insert(0, extra);
            let raw = setup["native_calibration"]["sources"]
                .as_array_mut()
                .unwrap();
            let mut extra = raw
                .iter()
                .find(|r| r["source_name"] == name && r["option_id"] == primary)
                .unwrap()
                .clone();
            extra["option_id"] = json!(alias);
            raw.push(extra);
        }
        let order: Vec<_> = setup["sources"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|s| {
                s["options"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(move |o| (s["name"].clone(), o["id"].clone()))
            })
            .collect();
        setup["native_calibration"]["sources"]
            .as_array_mut()
            .unwrap()
            .sort_by_key(|raw| {
                order
                    .iter()
                    .position(|(name, id)| raw["source_name"] == *name && raw["option_id"] == *id)
                    .unwrap()
            });
    }
    add_aliases(frozen);
    add_aliases(&mut frozen["native_calibration"]["alternative_setup"]);
    session.import_project(&document.to_string()).unwrap();
    let raw: Vec<_> = numeric_words(&session).into_iter().map(|x| x.0).collect();
    copied_selection(&mut session,&id,json!([{"source_name":"X-H","option_id":"authored-option-H"},{"source_name":"X-A","option_id":"authored-option-A"}])).unwrap();
    assert_eq!(
        frozen_value(&session, &id)["selected"]["X-H"],
        "authored-option-H"
    );
    assert_eq!(
        frozen_value(&session, &id)["selected"]["X-A"],
        "authored-option-A"
    );
    independent_copy_outputs(&session, &id);
    copied_selection(&mut session,&id,json!([{"source_name":"X-H","option_id":"cross-alias-H"},{"source_name":"X-A","option_id":"authored-option-A"}])).unwrap();
    assert_eq!(
        frozen_value(&session, &id)["selected"]["X-H"],
        "cross-alias-H"
    );
    assert_eq!(
        frozen_value(&session, &id)["selected"]["X-A"],
        "authored-option-A"
    );
    independent_copy_outputs(&session, &id);
    assert_eq!(
        numeric_words(&session)
            .into_iter()
            .map(|x| x.0)
            .collect::<Vec<_>>(),
        raw
    );
}
