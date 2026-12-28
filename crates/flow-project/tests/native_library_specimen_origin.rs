//! Actual captured specimen-owned reference through copied import and project persistence.
//! The older source fixture lacks donor instrument/emission evidence, so compatible donor Lite
//! and Z-to-BL3 display mapping are explicitly authored; captured origin and reference cells are retained.
#[path = "support/spectral_schema.rs"]
mod spectral_schema;
use flow_core::session::Session;
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::path::Path;

fn open_fixture(dir: &Path, name: &str, file: &str) -> Session {
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures")
        .join(name);
    let path = dir.join(file);
    ncf_workspace::import_live_spectral(&source, &path).unwrap();
    let mut session = Session::default();
    WorkspaceFiles::default().open(&mut session, &path).unwrap();
    let current: Value = serde_json::from_str(&session.export_project().unwrap()).unwrap();
    let legacy = spectral_schema::historical(&current, 68);
    session.import_project(&legacy.to_string()).unwrap();
    // This suite deliberately exercises pre-catalog-metadata schema 66/67.
    // New source metadata and schema 68 are covered by native_library_add_workflow.
    for group in &mut session.spectral_specimens {
        if let Some(context) = group
            .config
            .native_projection
            .as_mut()
            .and_then(|n| n.rebuild.as_mut())
        {
            context.setup_library_metadata = None;
        }
    }
    session
}
fn sample_id(session: &Session, number: i64) -> String {
    session
        .samples
        .iter()
        .find(|sample| {
            serde_json::from_str::<Value>(&sample.original.metadata[ncf_workspace::METADATA_KEY])
                .unwrap()["sc_id"]
                == number
        })
        .unwrap()
        .id
        .clone()
}
fn specimen_record(dir: &Path) -> Value {
    let mut source = open_fixture(
        dir,
        "ncf-live-spectral/library-qc-complete.ncf",
        "source.flowforge",
    );
    let specimen = source.spectral_specimens[0].id.clone();
    let before = source.export_project().unwrap();
    let report = source
        .dispatch(
            "native_add_to_library_candidates",
            json!({"specimen_id":specimen}),
        )
        .unwrap();
    let mut record = report["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["origin"]["specimen"].is_object())
        .unwrap()
        .clone();
    assert_eq!(source.export_project().unwrap(), before);
    let saved = record["reference"].clone();
    let decoded = |value: Value| json!({"status":"decoded","value":value});
    let missing = json!({"status":"missing"});
    record["import_instrument"] = decoded(json!({"full":missing,"lite":decoded(json!({
        "kind":"lite","novo_cyte_type":decoded(json!(5)),"advanteon_type":missing,
        "config_name":decoded(json!("authored-coherent-SC21")),"for_cyte2":missing,
        "system_information":missing,"serial_number":decoded(json!("authored-specimen-library-donor")),
        "laser_config":missing,"unprojected_fields":[]
    }))}));
    assert_eq!(record["dye"], "Z");
    record["emission"] = decoded(json!({"channel_id":3,"channels":{"rows":[
        {"id":1,"display_name":"BL1"},{"id":2,"display_name":"BL2"},{"id":3,"display_name":"BL3"}
    ],"missing_is_null":true}}));
    assert_eq!(record["reference"], saved);
    record
}
fn target(dir: &Path) -> (Session, String) {
    let mut session = open_fixture(
        dir,
        "ncf-native-source-import/coherent-linear-target.ncf",
        "target.flowforge",
    );
    let source = sample_id(&session, 9);
    let target = sample_id(&session, 21);
    session
        .dispatch(
            "share_compensation",
            json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":"all"}),
        )
        .unwrap();
    (session, target)
}
fn row(session: &Session, id: &str) -> Value {
    serde_json::to_value(
        session
            .samples
            .iter()
            .find(|sample| sample.id == id)
            .unwrap(),
    )
    .unwrap()
}
fn import_request(session: &Session, id: &str, record: &Value) -> Value {
    let sample = row(session, id);
    let mut operations = sample["compensation_palette"]["frozen"]["native_calibration"]
        ["setup_inventory"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| json!({"kind":"remove_source","identity":row["identity"]}))
        .collect::<Vec<_>>();
    operations.push(json!({
        "kind":"import_sources","entries":[{"instance_id":"review-specimen-reference","record_json":record.to_string()}],
        "options":{},"confirm_gain_difference":true,"target_fingerprint":session.native_library_import_target_fingerprint(id).unwrap()
    }));
    json!({"sample_id":id,"base":{"model":sample["compensation_state"],"palette":sample["compensation_palette"],"acquisition_calibration":sample["acquisition_calibration"]},"operations":operations})
}
fn imported_record(session: &Session, id: &str) -> Value {
    row(session, id)["compensation_palette"]["frozen"]["native_calibration"]["setup_inventory"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["identity"]["instance_id"] == "review-specimen-reference")
        .unwrap()["imported_from"]
        .clone()
}
fn words(session: &Session) -> Vec<Vec<u32>> {
    session
        .samples
        .iter()
        .map(|sample| {
            sample
                .original
                .columns
                .iter()
                .flatten()
                .map(|v| v.to_bits())
                .collect()
        })
        .collect()
}

fn export_prep(
    session: &Session,
    id: &str,
    record: &Value,
    before: &str,
    prefix: &str,
    version: u32,
) {
    let Some(directory) = std::env::var_os("FLOWFORGE_NATIVE_SPECIMEN_ORIGIN_PREP") else {
        return;
    };
    let directory = std::path::PathBuf::from(directory);
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(
        directory.join(format!("{prefix}-schema{version}.json")),
        session.export_project().unwrap(),
    )
    .unwrap();
    std::fs::write(directory.join(format!("{prefix}-before.json")), before).unwrap();
    WorkspaceFiles::default()
        .save(
            session,
            &directory.join(format!("{prefix}-schema{version}.flowforge")),
        )
        .unwrap();
    let original_words = session.samples.iter().map(|sample| json!({
        "sample_id":sample.id,
        "columns":sample.original.columns.iter().map(|column| column.iter().map(|v| v.to_bits()).collect::<Vec<_>>()).collect::<Vec<_>>()
    })).collect::<Vec<_>>();
    let oracle = json!({
        "expected_schema":version,"sample_id":id,"instance_id":"review-specimen-reference",
        "expected_record":record,"original_words":original_words,
        "provenance":"Public native Add-to-Library capture from library-qc-complete.ncf, public copied-source import into coherent-linear-target.ncf, then actual container save/reopen. Compatibility-only donor Lite/config and Z-to-BL3 emission mapping are explicitly authored; captured reference payload and specimen origin remain unchanged. Legacy variant replaces only origin owner fields with an explicitly authored sample archive owner. No vendor runtime parity is claimed.",
        "oracle_scope":"Exact archival origin and original event IEEE-754 word readback; not an independent solver numerical oracle."
    });
    std::fs::write(
        directory.join(format!("{prefix}-oracle.json")),
        serde_json::to_vec_pretty(&oracle).unwrap(),
    )
    .unwrap();
}

#[test]
fn imported_specimen_origin_requires_schema_67_and_survives_actual_container_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let record = specimen_record(dir.path());
    let (mut session, id) = target(dir.path());
    let before = session.export_project().unwrap();
    let raw = words(&session);
    let request = import_request(&session, &id, &record);
    session
        .dispatch("preview_spectral_draft", request.clone())
        .unwrap();
    assert_eq!(session.export_project().unwrap(), before);
    session.dispatch("apply_spectral_draft", request).unwrap();
    assert_eq!(imported_record(&session, &id), record);
    assert_eq!(words(&session), raw);
    let saved = session.export_project().unwrap();
    let document: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(document["version"], 67);
    let path = dir.path().join("specimen-origin.flowforge");
    WorkspaceFiles::default().save(&session, &path).unwrap();
    Project::open(&path, false)
        .unwrap()
        .validate_full()
        .unwrap();
    let mut reopened = Session::default();
    WorkspaceFiles::default()
        .open(&mut reopened, &path)
        .unwrap();
    assert_eq!(imported_record(&reopened, &id), record);
    assert_eq!(words(&reopened), raw);
    assert_eq!(
        serde_json::from_str::<Value>(&reopened.export_project().unwrap()).unwrap()["version"],
        67
    );
    let mut downgraded = document;
    downgraded["version"] = json!(66);
    let before_rejection = reopened.export_project().unwrap();
    assert!(reopened
        .import_project(&downgraded.to_string())
        .unwrap_err()
        .contains("67"));
    assert_eq!(reopened.export_project().unwrap(), before_rejection);
    assert_eq!(words(&reopened), raw);
    export_prep(&reopened, &id, &record, &before, "specimen", 67);
}

#[test]
fn same_import_with_legacy_sample_origin_keeps_schema_66() {
    let dir = tempfile::tempdir().unwrap();
    let mut record = specimen_record(dir.path());
    // Explicit legacy archive ownership for the same captured numerical reference.
    // No other record field or import operation changes.
    record["origin"].as_object_mut().unwrap().remove("specimen");
    record["origin"]["sample_id"] = json!("authored-legacy-archive-owner");
    record["origin"]["sample_name"] = json!("Authored legacy archive owner");
    let (mut session, id) = target(dir.path());
    let before = session.export_project().unwrap();
    let raw = words(&session);
    let request = import_request(&session, &id, &record);
    session.dispatch("apply_spectral_draft", request).unwrap();
    let document: Value = serde_json::from_str(&session.export_project().unwrap()).unwrap();
    assert_eq!(document["version"], 66);
    assert_eq!(imported_record(&session, &id), record);
    let path = dir.path().join("legacy-origin.flowforge");
    WorkspaceFiles::default().save(&session, &path).unwrap();
    let mut reopened = Session::default();
    WorkspaceFiles::default()
        .open(&mut reopened, &path)
        .unwrap();
    assert_eq!(imported_record(&reopened, &id), record);
    assert_eq!(words(&reopened), raw);
    assert_eq!(
        serde_json::from_str::<Value>(&reopened.export_project().unwrap()).unwrap()["version"],
        66
    );
    export_prep(&reopened, &id, &record, &before, "legacy", 66);
}
