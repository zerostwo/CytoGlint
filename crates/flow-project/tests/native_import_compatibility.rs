//! Actual SQLite/NRBF -> library preflight -> CLI checks with independently
//! authored candidates. No candidate facts are copied from the target report.
use flow_core::{
    native_import_compatibility::{CheckStatus, ImportOptions},
    native_library::NativeLibraryTransfer,
    typed_fcs::BatchLimits,
};
use flow_project::{Project, SourceDescriptor};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{path::Path, process::Command};

fn d(value: Value) -> Value {
    json!({"status":"decoded","value":value})
}
fn candidate(id: &str) -> Value {
    let missing = json!({"status":"missing"});
    let map = json!({"BL1":200.,"BL2":50.,"BL3":150.});
    json!({"id":id,"revision":1,"title":"Independent preflight fixture","dye":"X","source_name":"Authored donor","is_unstained":false,
        "reference":{"height":{"channels":["BL1","BL2","BL3"],"channel_parameters":["BL1-H","BL2-H","BL3-H"],"channel_use_flags":null,
          "channel_parameter_qc_gain_coefficients":missing,"spectra":[{"dye":"X","parameter":"X-H","values":[1.,-0.0,-0.25],"normalize_channel":"BL1","emission_channel":"BL1","auto_fluorescence":false,"unstained_owner":null,"archived_metadata_fields":[]}],"backgrounds":[],"archived_metadata_fields":[]},
          "area":null,"disabled_dyes":[],"unstained_controls":{},"active_unstained_owner":null,"archived_metadata_fields":[],
          "calibration":{"linear_gain":d(json!(false)),"laser_powers":d(json!({"nm488":107.25})),"channel_gains":d(map.clone()),"origin_channel_gains":d(map)}},
        "emission":d(json!({"channel_id":1,"channels":{"rows":[{"id":1,"display_name":"B530"}],"missing_is_null":true}})),"instrument":missing,
        "import_instrument":d(json!({"full":missing,"lite":d(json!({"kind":"lite","novo_cyte_type":d(json!(2)),"advanteon_type":missing,"config_name":d(json!("authored-config-SC21")),"for_cyte2":missing,"system_information":missing,"serial_number":d(json!("authored-independent-donor")),"laser_config":missing,"unprojected_fields":[]}))})),
        "origin":{"sample_id":"authored","sample_name":"Authored control","identity":{"kind":"control","sample_id":"authored"},"owner_acquisition":null}
    })
}
fn transfer(entries: Vec<Value>) -> NativeLibraryTransfer {
    NativeLibraryTransfer::from_value(
        json!({"format":"flowforge-native-reference-library","version":1,"entries":entries}),
    )
    .unwrap()
}
fn hash(p: &Path) -> String {
    format!("{:x}", Sha256::digest(std::fs::read(p).unwrap()))
}

#[test]
fn real_archive_preflight_cli_and_reports_preserve_source_project_and_catalog() {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/ncf-native-import-carriers/source-owned-instruments.ncf");
    let source_before = hash(&fixture);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("preflight.flowforge");
    let mut p = Project::create(&path).unwrap();
    let streams = p
        .import_path(&fixture, BatchLimits::default(), |_| true)
        .unwrap();
    let stream = streams
        .into_iter()
        .find(|s| matches!(p.descriptor(s).unwrap(),SourceDescriptor::Ncf(d) if d.sc_id==21))
        .unwrap();
    drop(p);
    let before = hash(&path);
    let p = Project::open(&path, false).unwrap();
    let mut wrong = candidate("wrong-config");
    wrong["import_instrument"]["value"]["lite"]["value"]["config_name"] =
        d(json!("a different config"));
    let mut legacy = candidate("legacy");
    legacy.as_object_mut().unwrap().remove("import_instrument");
    let mut warning = candidate("gain-warning");
    warning["reference"]["calibration"]["origin_channel_gains"]["value"]["BL2"] = json!(180.);
    let library = transfer(vec![candidate("match"), wrong, legacy, warning]);
    let original_library = serde_json::to_vec(&library).unwrap();
    let report = p
        .ncf_library_compatibility_report(&stream, &library, &ImportOptions::default())
        .unwrap();
    assert_eq!(
        report
            .records
            .iter()
            .map(|r| r.compatibility.outcome)
            .collect::<Vec<_>>(),
        [
            CheckStatus::Pass,
            CheckStatus::Incompatible,
            CheckStatus::Unavailable,
            CheckStatus::ConfirmationRequired
        ]
    );
    assert_eq!(
        report.library_sha256,
        format!("{:x}", Sha256::digest(&original_library))
    );
    assert_eq!(report.stream_id, stream);
    assert_eq!(report.source_sha256.len(), 64);
    assert_eq!(report.graph_sha256.len(), 64);
    assert_eq!(serde_json::to_vec(&library).unwrap(), original_library);
    let library_path = dir.path().join("library.json");
    std::fs::write(&library_path, &original_library).unwrap();
    let expected = serde_json::to_value(&report).unwrap();
    let cli = Command::new(env!("CARGO_BIN_EXE_flow-project"))
        .args([
            "native-library-compatibility",
            path.to_str().unwrap(),
            &stream,
            library_path.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(
        cli.status.success(),
        "{}",
        String::from_utf8_lossy(&cli.stderr)
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&cli.stdout).unwrap(),
        expected
    );
    let options = ImportOptions {
        serial_number: Some("not-the-donor".into()),
        ..Default::default()
    };
    let filtered = p
        .ncf_library_compatibility_report(&stream, &transfer(vec![candidate("filter")]), &options)
        .unwrap();
    assert_eq!(
        filtered.records[0].compatibility.outcome,
        CheckStatus::FilteredOut
    );
    let options_path = dir.path().join("options.json");
    std::fs::write(&options_path, r#"{"unknown_filter":true}"#).unwrap();
    let rejected = Command::new(env!("CARGO_BIN_EXE_flow-project"))
        .args([
            "native-library-compatibility",
            path.to_str().unwrap(),
            &stream,
            library_path.to_str().unwrap(),
            options_path.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(!rejected.status.success());
    assert!(rejected.stdout.is_empty());
    assert_eq!(std::fs::read(&library_path).unwrap(), original_library);
    drop(p);
    assert_eq!(hash(&path), before);
    assert_eq!(hash(&fixture), source_before);
}
