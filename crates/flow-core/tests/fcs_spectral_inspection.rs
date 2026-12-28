use flow_core::{fcs_spectral_inspection, model::synthetic_demo, session::Session};
use serde_json::json;

#[test]
fn inspection_never_applies_or_replaces_a_current_model() {
    let mut data = synthetic_demo(40);
    data.metadata.insert("#NCUnmixed".into(), "False".into());
    data.metadata
        .insert("#NCUnmixMethod".into(), "SpectralUnmix_LS".into());
    data.metadata.insert(
        "#NCSpilloverForDyeUnmixed".into(),
        "2,Dye-A,Dye-B,-1,0.25,0,-1,".into(),
    );
    let mut session = Session::default();
    session.add_dataset(data).unwrap();
    let id = session.active().unwrap().id.clone();
    session
        .dispatch(
            "compensate",
            json!({"channels":[0,1],"matrix":[[1.0,0.1],[0.2,1.0]],"method":"compensation"}),
        )
        .unwrap();
    let before = session.export_project().unwrap();
    let report = session
        .dispatch("inspect_fcs_spectral", json!({"sample_id":id}))
        .unwrap();
    assert_eq!(report["inspection"]["status"], "decoded");
    assert_eq!(report["inspection"]["model_applied"], false);
    assert_eq!(report["inspection"]["scope"], "original_file_metadata");
    assert_eq!(before, session.export_project().unwrap());
    let mut reopened = Session::default();
    reopened.import_project(&before).unwrap();
    assert_eq!(
        report,
        reopened
            .dispatch("inspect_fcs_spectral", json!({"sample_id":id}))
            .unwrap()
    );
}

#[test]
fn absent_and_invalid_metadata_are_distinct_and_non_mutating() {
    let mut data = synthetic_demo(5);
    assert_eq!(fcs_spectral_inspection::inspect(&data)["status"], "absent");
    data.metadata.insert(
        "#NCSpilloverForDyeUnmixed".into(),
        "2,Dye-A,Dye-B,-1".into(),
    );
    let before = serde_json::to_value(&data).unwrap();
    let report = fcs_spectral_inspection::inspect(&data);
    assert_eq!(report["status"], "invalid");
    assert_eq!(report["model_applied"], false);
    assert!(report["error"].as_str().is_some_and(|s| !s.is_empty()));
    assert_eq!(before, serde_json::to_value(&data).unwrap());
}

#[test]
fn inspection_rejects_missing_sample_and_unknown_request_fields() {
    let mut session = Session::default();
    session.add_dataset(synthetic_demo(5)).unwrap();
    let before = session.export_project().unwrap();
    assert!(session
        .dispatch("inspect_fcs_spectral", json!({"sample_id":"missing"}))
        .is_err());
    let id = session.active().unwrap().id.clone();
    assert!(session
        .dispatch("inspect_fcs_spectral", json!({"sample_id":id,"apply":true}))
        .is_err());
    assert_eq!(before, session.export_project().unwrap());
}

fn wire(residual: &str) -> Vec<u8> {
    let fields = [
        ("$MODE", "L"),
        ("$DATATYPE", "F"),
        ("$BYTEORD", "1,2,3,4"),
        ("$PAR", "2"),
        ("$TOT", "3"),
        ("$NEXTDATA", "0"),
        ("$P1N", "Dye-A"),
        ("$P1B", "32"),
        ("$P1R", "262144"),
        ("$P2N", "Dye-B"),
        ("$P2B", "32"),
        ("$P2R", "262144"),
        ("#NCUnmixed", "True"),
        ("#NCUnmixMethod", "SpectralUnmix_LS"),
        ("#NCSpilloverForDyeUnmixed", residual),
    ];
    let text = format!(
        "|{}|",
        fields
            .iter()
            .flat_map(|(k, v)| [*k, *v])
            .collect::<Vec<_>>()
            .join("|")
    );
    let start = 58 + text.len();
    let mut bytes = vec![b' '; 58];
    bytes[..6].copy_from_slice(b"FCS3.1");
    for (offset, value) in [
        (10, 58),
        (18, start - 1),
        (26, start),
        (34, start + 24 - 1),
        (42, 0),
        (50, 0),
    ] {
        bytes[offset..offset + 8].copy_from_slice(format!("{value:>8}").as_bytes());
    }
    bytes.extend_from_slice(text.as_bytes());
    for value in [10.0_f32, 20.0, -2.0, 30.0, 0.0, -0.0] {
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    bytes
}

#[test]
fn wire_import_and_cli_inspect_keep_presolved_events_unchanged() {
    let bytes = wire("2,Dye-A,Dye-B,-1,0.25,0,-1,");
    let mut session = Session::default();
    session.import_fcs("presolved.fcs", &bytes).unwrap();
    let sample = session.active().unwrap();
    assert!(sample.compensation_state.is_none());
    assert!(sample.working.is_none());
    assert_eq!(
        sample.original.columns[1][2].to_bits(),
        (-0.0_f32).to_bits()
    );
    let id = sample.id.clone();
    let before = session.export_project().unwrap();
    let report = session
        .dispatch("inspect_fcs_spectral", json!({"sample_id":id}))
        .unwrap();
    assert_eq!(report["inspection"]["status"], "decoded");
    assert_eq!(before, session.export_project().unwrap());

    let dir = std::env::temp_dir().join(format!(
        "flowforge-spectral-inspect-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("input.fcs");
    std::fs::write(&path, &bytes).unwrap();
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_flowforge"))
        .arg("inspect")
        .arg(&path)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cli: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(cli["spectral_import"], report["inspection"]);
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
    std::fs::remove_dir_all(dir).unwrap();
}
