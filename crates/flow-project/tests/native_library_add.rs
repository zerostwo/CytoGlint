//! Live native Add preparation reads source-owned references, never copied palettes.
use flow_core::{
    native_library::{required_transfer_version, NativeLibraryRecord, NativeLibraryTransfer},
    session::Session,
};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles};
use serde_json::{json, Value};
use std::path::Path;
fn initial(dir: &Path) -> Session {
    fixture(
        dir,
        "ncf-copied-setup-inventory/split-qc-independent-backgrounds.ncf",
    )
}
fn fixture(dir: &Path, name: &str) -> Session {
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures")
        .join(name);
    let output = dir.join("initial.flowforge");
    ncf_workspace::import_live_spectral(&source, &output).unwrap();
    let mut s = Session::default();
    WorkspaceFiles::default().open(&mut s, &output).unwrap();
    s
}
fn report(s: &mut Session, id: &str, sample: Option<&str>) -> Value {
    s.dispatch(
        "native_add_to_library_candidates",
        json!({"specimen_id":id,"sample_id":sample}),
    )
    .unwrap()
}
fn entries(r: &Value) -> Vec<NativeLibraryRecord> {
    serde_json::from_value(r["entries"].clone()).unwrap()
}
#[test]
fn live_control_and_specimen_capture_are_source_owned_and_readonly() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = initial(dir.path());
    let id = s.spectral_specimens[0].id.clone();
    let before = s.export_project().unwrap();
    let r = report(&mut s, &id, None);
    let e = entries(&r);
    assert_eq!(r["unavailable"], json!([]));
    let control_numbers: Vec<_> = e
        .iter()
        .map(|row| {
            let sample = s
                .samples
                .iter()
                .find(|s| Some(&s.id) == row.origin.sample_id.as_ref())
                .unwrap();
            serde_json::from_str::<Value>(&sample.original.metadata[ncf_workspace::METADATA_KEY])
                .unwrap()["sc_id"]
                .as_i64()
                .unwrap()
        })
        .collect();
    assert_eq!(control_numbers, [10, 11, 7, 9, 8]);
    for row in &e {
        let native = s.spectral_specimens[0]
            .config
            .native_projection
            .as_ref()
            .unwrap();
        let baseline = &native.sources[row.origin.sample_id.as_ref().unwrap()];
        // Existing nonnegative execution does not erase original signed raw
        // source cells or independent backgrounds while preparing an archive.
        assert_eq!(
            serde_json::to_vec(&row.reference).unwrap(),
            serde_json::to_vec(baseline).unwrap()
        );
    }
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(r, report(&mut s, &id, None));
    assert!(e.iter().any(|r| r.is_unstained));
    assert_eq!(required_transfer_version(&e), 3);
    let archive = NativeLibraryTransfer {
        format: "flowforge-native-reference-library".into(),
        version: 3,
        entries: e.clone(),
    };
    archive.validate().unwrap();
    let sample = e.iter().find_map(|r| r.origin.sample_id.clone()).unwrap();
    let one = report(&mut s, &id, Some(&sample));
    let control = entries(&one);
    assert_eq!(control.len(), 1, "{one}");
    assert_eq!(
        control[0].origin.sample_id.as_deref(),
        Some(sample.as_str())
    );
    assert!(control[0].origin.specimen.is_none());
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn library_gain_restoration_uses_typed_specimen_origin_without_control_attribution() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = fixture(dir.path(), "ncf-live-spectral/library-qc-complete.ncf");
    let id = s.spectral_specimens[0].id.clone();
    let before = s.export_project().unwrap();
    let r = report(&mut s, &id, None);
    let e = entries(&r);
    assert!(
        e.iter().any(|r| r.origin.specimen.is_some()),
        "{}",
        r["unavailable"]
    );
    assert_eq!(required_transfer_version(&e), 3);
    let archive = NativeLibraryTransfer {
        format: "flowforge-native-reference-library".into(),
        version: 3,
        entries: e,
    };
    archive.validate().unwrap();
    let mut downgraded = archive;
    downgraded.version = 1;
    assert!(downgraded.validate().is_err());
    assert_eq!(s.export_project().unwrap(), before);
}

fn source_sample(s: &Session, number: i64) -> String {
    s.samples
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
#[test]
fn accepted_own_reference_edits_are_captured_without_recipient_adaptation() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = initial(dir.path());
    let id = s.spectral_specimens[0].id.clone();
    let sample_id = source_sample(&s, 7);
    let sample = s.samples.iter_mut().find(|s| s.id == sample_id).unwrap();
    let detector = sample
        .original
        .channels
        .iter()
        .position(|c| c.name == "BL3-H")
        .unwrap();
    let model = sample
        .spectral_control
        .as_mut()
        .unwrap()
        .source_model
        .as_mut()
        .unwrap();
    let row = model.channels.iter().position(|i| *i == detector).unwrap();
    let col = model
        .source_channels
        .as_ref()
        .unwrap()
        .iter()
        .position(|c| c.name == "X-H")
        .unwrap();
    model.matrix[row][col] = 0.375;
    let before = s.export_project().unwrap();
    let r = report(&mut s, &id, Some(&sample_id));
    assert_eq!(r["unavailable"], json!([]));
    let e = entries(&r);
    assert_eq!(e.len(), 1);
    let x = e[0]
        .reference
        .height
        .as_ref()
        .unwrap()
        .spectra
        .iter()
        .find(|x| x.parameter.as_deref() == Some("X-H"))
        .unwrap();
    assert_eq!(x.values.as_ref().unwrap()[2], 0.375);
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn authored_gain_frame_prepares_independent_oracle_and_browser_workspace() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = fixture(dir.path(), "ncf-live-spectral/library-qc-complete.ncf");
    let id = s.spectral_specimens[0].id.clone();
    // Independently authored scenario: only current library gain frame changes.
    // Original gains and QC maps stay 100/100/100 and the stored own coefficients.
    let n = s.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap();
    for reference in n.libraries.values_mut() {
        reference.calibration.channel_gains = flow_core::ncf_saved_state::SavedField::Decoded {
            value: std::collections::BTreeMap::from([
                ("BL1".into(), 200.),
                ("BL2".into(), 50.),
                ("BL3".into(), 100.),
            ]),
        };
    }
    let path = dir.path().join("authored.flowforge");
    WorkspaceFiles::default().save(&s, &path).unwrap();
    let mut reopened = Session::default();
    WorkspaceFiles::default()
        .open(&mut reopened, &path)
        .unwrap();
    let before = reopened.export_project().unwrap();
    let r = report(&mut reopened, &id, None);
    assert_eq!(r["unavailable"], json!([]));
    let e = entries(&r);
    let library = e.iter().find(|r| r.origin.specimen.is_some()).unwrap();
    // Original/current factors [1/2,2,1] and normalization at BL3. Same source QC
    // cancels: [.35,.15,1] * factors = [.175,.3,1] in BOTH pulse families.
    for pulse in [&library.reference.height, &library.reference.area] {
        let row = pulse
            .as_ref()
            .unwrap()
            .spectra
            .iter()
            .find(|r| r.dye.as_deref() == Some("Z"))
            .unwrap();
        assert_eq!(row.values.as_ref().unwrap(), &[0.175, 0.3, 1.]);
    }
    assert_eq!(reopened.export_project().unwrap(), before);
    if let Some(directory) = std::env::var_os("FLOWFORGE_NATIVE_LIBRARY_ADD_PREP") {
        let directory = std::path::PathBuf::from(directory);
        std::fs::create_dir_all(&directory).unwrap();
        WorkspaceFiles::default()
            .save(&reopened, &directory.join("initial.flowforge"))
            .unwrap();
        let control = source_sample(&reopened, 7);
        let group = match &library.origin.identity {
            flow_core::native_copied_calibration::inventory::NativeSetupIdentity::Library {
                group_id,
            } => group_id,
            _ => unreachable!(),
        };
        let oracle = json!({"specimen_id":id,"control_ids":[control],"expected":[
            {"source_key":format!("control:{control}"),"pulse":"height","parameter":"X-H","values":[1.,0.,0.2]},
            {"source_key":format!("library:{group}"),"pulse":"height","parameter":"Z-H","values":[0.175,0.3,1.]},
            {"source_key":format!("library:{group}"),"pulse":"area","parameter":"Z-A","values":[0.175,0.3,1.]}
        ],"oracle_provenance":"Independent fixture recipe + original/current [1/2,2,1] gains; source QC unchanged; normalized at BL3. Not generated from capture output."});
        std::fs::write(
            directory.join("oracle.json"),
            serde_json::to_vec_pretty(&oracle).unwrap(),
        )
        .unwrap();
    }
}

#[test]
fn manual_unmix_pending_does_not_hide_owned_refs_but_pending_source_update_blocks() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = fixture(dir.path(), "ncf-live-spectral/library-inactive-self.ncf");
    let group = s.spectral_specimens[0].id.clone();
    let target = source_sample(&s, 8);
    let mut config = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    config["id"] = json!(group);
    for member in config["members"].as_array_mut().unwrap() {
        member["auto_update"] = json!(false);
    }
    s.dispatch("configure_spectral_specimen", config).unwrap();
    let mut request = json!({"id":group,"expected_config":s.spectral_specimens[0].config,
        "actions":[{"kind":"self","sample_id":target,
            "selection":{"kind":"library","setup_id":"ncf-library-101-0-X-H"}}]});
    let preview = s
        .dispatch("preview_native_source_dialog", request.clone())
        .unwrap();
    request["base"] = preview["base"].clone();
    s.dispatch("apply_native_source_dialog", request).unwrap();
    let sample = s.samples.iter().find(|s| s.id == target).unwrap();
    let state = sample.spectral_control.as_ref().unwrap();
    assert!(state.manual_unmix_required && state.needs_update);
    assert!(!sample
        .reference_spectra
        .as_ref()
        .is_some_and(|r| r.needs_update));
    let before = s.export_project().unwrap();
    let capture = report(&mut s, &group, Some(&target));
    assert_eq!(capture["unavailable"], json!([]));
    let records = entries(&capture);
    assert_eq!(records.len(), 1);
    // Source selection changed the sample's unmixed model to library X=.55;
    // its own acquired control X=.4 remains the source exported to the library.
    let own = records[0]
        .reference
        .height
        .as_ref()
        .unwrap()
        .spectra
        .iter()
        .find(|row| row.parameter.as_deref() == Some("X-H"))
        .unwrap();
    assert_eq!(own.values.as_ref().unwrap(), &[1., 0., 0.4]);
    assert_eq!(s.export_project().unwrap(), before);
    // Fault-inject the separate public pending-source flag, as set by manual
    // reference gate/dependency edits. This covers overlapping flags without
    // claiming that this authored flag carrier is a real population refit.
    let sample = s.samples.iter_mut().find(|s| s.id == target).unwrap();
    sample.reference_spectra = Some(
        serde_json::from_value(json!({
            "input":{"target_sample_id":target,"detectors":["BL1-H","BL2-H","BL3-H"],"controls":[]},
            "automatic_reference":null,"solver":{"method":"ls"},"status":"valid",
            "error":null,"report":{},"needs_update":true
        }))
        .unwrap(),
    );
    let before_pending = s.export_project().unwrap();
    for scope in [Some(target.as_str()), None] {
        let blocked = report(&mut s, &group, scope);
        assert_eq!(blocked["entries"], json!([]));
        assert!(blocked["unavailable"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["source_key"] == format!("control:{target}")
                && row["reason"]
                    .as_str()
                    .is_some_and(|reason| reason.contains("update or validation"))));
    }
    assert_eq!(s.export_project().unwrap(), before_pending);
}
