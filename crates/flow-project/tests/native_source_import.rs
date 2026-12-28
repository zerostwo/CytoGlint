//! Independent basis-vector imports through the actual acquisition, draft,
//! persistence and event solver paths. No vendor-runtime parity is asserted.
use flow_core::session::Session;
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::path::Path;
fn d(v: Value) -> Value {
    json!({"status":"decoded","value":v})
}
fn candidate(dye: &str, index: usize) -> Value {
    let missing = json!({"status":"missing"});
    let nil = json!({"status":"null"});
    let gains = json!({"BL1":200.,"BL2":50.,"BL3":150.});
    let calibration = json!({"origin_channel_gains":nil,"origin_gain_custom":d(json!(false)),"use_qc_gain_coefficients":d(json!(false))});
    let pulse = |suffix: &str| {
        let mut values = vec![0.; 3];
        values[index] = 1.;
        json!({"channels":["BL1","BL2","BL3"],"channel_parameters":[format!("BL1-{suffix}"),format!("BL2-{suffix}"),format!("BL3-{suffix}")],"channel_use_flags":[true,true,true],"channel_parameter_qc_gain_coefficients":nil,"spectra":[{"calibration":calibration,"dye":dye,"parameter":format!("{dye}-{suffix}"),"values":values,"normalize_channel":format!("BL{}",index+1),"emission_channel":format!("BL{}",index+1),"auto_fluorescence":false,"unstained_owner":null,"archived_metadata_fields":[]}],"backgrounds":[],"archived_metadata_fields":[]})
    };
    json!({"id":format!("catalog-{dye}"),"revision":3,"title":format!("Independent {dye}"),"dye":dye,"source_name":format!("Basis {dye}"),"is_unstained":false,"reference":{"height":pulse("H"),"area":pulse("A"),"disabled_dyes":[],"unstained_controls":{},"active_unstained_owner":null,"archived_metadata_fields":[],"calibration":{"spectra_normal_to_data_peak":d(json!(false)),"linear_gain":d(json!(true)),"laser_powers":d(json!({"nm488":107.25})),"laser_power_percentages":nil,"channel_gains":d(gains.clone()),"origin_channel_gains":d(gains),"origin_gain_custom":d(json!(false))}},"emission":d(json!({"channel_id":index+1,"channels":{"rows":[{"id":1,"display_name":"BL1"},{"id":2,"display_name":"BL2"},{"id":3,"display_name":"BL3"}],"missing_is_null":true}})),"instrument":missing,"import_instrument":d(json!({"full":missing,"lite":d(json!({"kind":"lite","novo_cyte_type":d(json!(5)),"advanteon_type":missing,"config_name":d(json!("authored-coherent-SC21")),"for_cyte2":missing,"system_information":missing,"serial_number":d(json!("independent-donor")),"laser_config":missing,"unprojected_fields":[]}))})),"origin":{"sample_id":"independent","sample_name":"Authored basis donor","identity":{"kind":"control","sample_id":"independent"},"owner_acquisition":null}})
}
fn initial(dir: &Path) -> (Session, String) {
    initial_fixture(dir, "ncf-native-source-import/coherent-linear-target.ncf")
}
fn initial_fixture(dir: &Path, fixture: &str) -> (Session, String) {
    let path = dir.join("initial.flowforge");
    ncf_workspace::import_live_spectral(
        &Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures")
            .join(fixture),
        &path,
    )
    .unwrap();
    let mut session = Session::default();
    WorkspaceFiles::default().open(&mut session, &path).unwrap();
    let id = |s: &Session, n| {
        s.samples
            .iter()
            .find(|s| {
                serde_json::from_str::<Value>(&s.original.metadata[ncf_workspace::METADATA_KEY])
                    .unwrap()["sc_id"]
                    == n
            })
            .unwrap()
            .id
            .clone()
    };
    let from = id(&session, 9);
    let to = id(&session, 21);
    session
        .dispatch(
            "share_compensation",
            json!({"source_id":from,"target_ids":[to],"mode":"copy","scope":"all"}),
        )
        .unwrap();
    (session, to)
}
fn row(s: &Session, id: &str) -> Value {
    serde_json::to_value(s.samples.iter().find(|s| s.id == id).unwrap()).unwrap()
}
fn request(s: &Session, id: &str, ops: Value) -> Value {
    let r = row(s, id);
    json!({"sample_id":id,"base":{"model":r["compensation_state"],"palette":r["compensation_palette"],"acquisition_calibration":r["acquisition_calibration"]},"operations":ops})
}
fn words(s: &Session) -> Vec<Vec<u32>> {
    s.samples
        .iter()
        .map(|s| {
            s.original
                .columns
                .iter()
                .flatten()
                .map(|v| v.to_bits())
                .collect()
        })
        .collect()
}
fn imports(s: &Session, id: &str) -> Value {
    json!({"kind":"import_sources","entries":[{"instance_id":"new-P","record_json":candidate("P",0).to_string()},{"instance_id":"new-Q","record_json":candidate("Q",1).to_string()},{"instance_id":"new-R","record_json":candidate("R",2).to_string()}],"options":{},"confirm_gain_difference":false,"target_fingerprint":s.native_library_import_target_fingerprint(id).unwrap()})
}
fn oracle(s: &Session, id: &str) {
    let sample = s.samples.iter().find(|s| s.id == id).unwrap();
    let data = sample.data();
    for (i, dye) in ["P", "Q", "R"].iter().enumerate() {
        for pulse in ["H", "A"] {
            let output = data
                .channels
                .iter()
                .position(|c| c.name == format!("{dye}-{pulse}"))
                .unwrap_or_else(|| {
                    panic!(
                        "missing {dye}-{pulse}: {:?} model {:?}",
                        data.channels.iter().map(|c| &c.name).collect::<Vec<_>>(),
                        sample.compensation_state.as_ref().unwrap().source_channels
                    )
                });
            let raw = sample
                .original
                .channels
                .iter()
                .position(|c| c.name == format!("BL{}-{pulse}", i + 1))
                .unwrap();
            for (actual, expected) in data.columns[output]
                .iter()
                .zip(&sample.original.columns[raw])
            {
                assert!(
                    (*actual - *expected).abs() <= 1e-4 + expected.abs() * 1e-6,
                    "{dye}-{pulse}: {actual} != {expected}"
                );
            }
        }
    }
}
#[test]
fn dispatcher_import_cancel_apply_undo_redo_reopen_and_onward_copy_preserve_raw_words() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id) = initial(dir.path());
    s.active_id = Some(id.clone());
    let before = s.export_project().unwrap();
    let original = words(&s);
    if let Some(directory) = std::env::var_os("FLOWFORGE_NATIVE_SOURCE_IMPORT_PREP") {
        let directory = std::path::PathBuf::from(directory);
        std::fs::create_dir_all(&directory).unwrap();
        WorkspaceFiles::default()
            .save(&s, &directory.join("before-import.flowforge"))
            .unwrap();
        let mut warning = candidate("P", 0);
        warning["id"] = json!("catalog-P-warning");
        warning["title"] = json!("Independent P gain warning");
        warning["reference"]["calibration"]["origin_channel_gains"]["value"]["BL2"] = json!(180.);
        let catalog = json!({"format":"flowforge-native-reference-library","version":1,"entries":[candidate("P",0),candidate("Q",1),candidate("R",2),warning]});
        std::fs::write(
            directory.join("native-library.json"),
            serde_json::to_vec_pretty(&catalog).unwrap(),
        )
        .unwrap();
        let sample = s.samples.iter().find(|s| s.id == id).unwrap();
        let mut expected = serde_json::Map::new();
        for (i, dye) in ["P", "Q", "R"].iter().enumerate() {
            for suffix in ["H", "A"] {
                let column = sample
                    .original
                    .channels
                    .iter()
                    .position(|c| c.name == format!("BL{}-{suffix}", i + 1))
                    .unwrap();
                expected.insert(
                    format!("{dye}-{suffix}"),
                    json!(sample.original.columns[column]),
                );
            }
        }
        let oracle = json!({"target_id":id,"target_name":sample.original.name,"expected":expected,"original_words":original,"provenance":"Independent unit-basis identity: every imported P/Q/R pulse equals original BL1/2/3 pulse, no production-solver outputs used"});
        std::fs::write(
            directory.join("oracle.json"),
            serde_json::to_vec_pretty(&oracle).unwrap(),
        )
        .unwrap();
    }

    let r = row(&s, &id);
    let rows = r["compensation_palette"]["frozen"]["native_calibration"]["setup_inventory"]
        .as_array()
        .unwrap();
    let mut ops = rows
        .iter()
        .map(|r| json!({"kind":"remove_source","identity":r["identity"]}))
        .collect::<Vec<_>>();
    ops.push(imports(&s, &id));
    let req = request(&s, &id, json!(ops));
    s.dispatch("preview_spectral_draft", req.clone()).unwrap();
    assert_eq!(s.export_project().unwrap(), before, "Cancel is no mutation");
    s.dispatch("apply_spectral_draft", req.clone()).unwrap();
    oracle(&s, &id);
    assert_eq!(words(&s), original);
    let after = s.export_project().unwrap();
    assert!(s
        .dispatch("apply_spectral_draft", req)
        .unwrap_err()
        .contains("stale"));
    assert_project(&s.export_project().unwrap(), &after);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_project(&s.export_project().unwrap(), &before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_project(&s.export_project().unwrap(), &after);
    let path = dir.path().join("reopen.flowforge");
    WorkspaceFiles::default().save(&s, &path).unwrap();
    Project::open(&path, false)
        .unwrap()
        .validate_full()
        .unwrap();
    let mut reopened = Session::default();
    WorkspaceFiles::default()
        .open(&mut reopened, &path)
        .unwrap();
    assert_project(&reopened.export_project().unwrap(), &after);
    oracle(&reopened, &id);
    assert_eq!(words(&reopened), original);
    let inventory = row(&reopened, &id)["compensation_palette"]["frozen"]["native_calibration"]
        ["setup_inventory"]
        .as_array()
        .unwrap()
        .clone();
    for (i, dye) in ["P", "Q", "R"].iter().enumerate() {
        let row = inventory.iter().find(|r| r["dye"] == *dye).unwrap();
        assert_eq!(row["imported_from"], candidate(dye, i));
    }
    let mut raw = reopened
        .samples
        .iter()
        .find(|s| s.id == id)
        .unwrap()
        .original
        .clone();
    let metadata: std::collections::BTreeMap<String, String> = serde_json::from_str(include_str!(
        "../../../fixtures/instrument/instrument-a10-metadata.json"
    ))
    .unwrap();
    raw.metadata = ["$CYT", "#NCCytometerInfo", "#NCFLConfig"]
        .into_iter()
        .map(|k| (k.into(), metadata[k].clone()))
        .collect();
    raw.metadata.insert("$DATATYPE".into(), "F".into());
    raw.metadata.insert(
        "#NCLaserPowerSettings".into(),
        "ID,MaxPower,PowerPercentage\n488nm,143,0.75".into(),
    );
    for i in 0..6 {
        raw.metadata
            .insert(format!("$P{}R", i + 1), "262144".into());
        raw.metadata.insert(
            format!("$P{}V", i + 1),
            [200., 50., 150.][i % 3].to_string(),
        );
        raw.metadata
            .insert(format!("#NCP{i}C"), (i % 3 + 1).to_string());
    }
    let fcs = flow_core::fcs::write_fcs(&raw, None).unwrap();
    reopened
        .import_fcs("Onward acquired recipient", &fcs)
        .unwrap();
    let onward = reopened.active_id.clone().unwrap();
    reopened
        .dispatch(
            "share_compensation",
            json!({"source_id":id,"target_ids":[onward],"mode":"copy","scope":"all"}),
        )
        .unwrap();
    oracle(&reopened, &onward);
    let copied = row(&reopened, &onward);
    let onward_rows = copied["compensation_palette"]["frozen"]["native_calibration"]
        ["setup_inventory"]
        .as_array()
        .unwrap();
    for previous in &inventory {
        let next = onward_rows
            .iter()
            .find(|r| r["identity"] == previous["identity"])
            .unwrap();
        for field in [
            "imported_from",
            "identity",
            "bindings",
            "origins",
            "dye",
            "source_name",
        ] {
            assert_eq!(next[field], previous[field], "onward immutable {field}");
        }
    }
}
#[test]
fn stale_fingerprint_unknown_archive_and_duplicate_instances_reject_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id) = initial(dir.path());
    let before = s.export_project().unwrap();
    for variant in 0..3 {
        let mut op = imports(&s, &id);
        match variant {
            0 => op["target_fingerprint"] = json!("stale"),
            1 => {
                let mut bad = candidate("P", 0);
                bad["reference"]["height"]["future_numeric_authority"] = json!([3., 4.]);
                op["entries"][0]["record_json"] = json!(bad.to_string());
            }
            _ => op["entries"][1]["instance_id"] = json!("new-P"),
        };
        let req = request(&s, &id, json!([op]));
        assert!(s.dispatch("apply_spectral_draft", req).is_err());
        assert_project(&s.export_project().unwrap(), &before);
    }
}

fn assert_project(actual: &str, expected: &str) {
    fn diff(a: &Value, b: &Value, p: &str) -> Option<String> {
        if a == b {
            return None;
        }
        match (a, b) {
            (Value::Object(a), Value::Object(b)) => {
                for (k, v) in a {
                    if let Some(other) = b.get(k) {
                        if let Some(d) = diff(v, other, &format!("{p}/{k}")) {
                            return Some(d);
                        }
                    } else {
                        return Some(format!("{p}/{k}: extra"));
                    }
                }
                Some(format!("{p}: missing key"))
            }
            (Value::Array(a), Value::Array(b)) if a.len() == b.len() => a
                .iter()
                .zip(b)
                .enumerate()
                .find_map(|(i, (a, b))| diff(a, b, &format!("{p}/{i}"))),
            _ => Some(format!("{p}: {a} != {b}")),
        }
    }
    let a: Value = serde_json::from_str(actual).unwrap();
    let b: Value = serde_json::from_str(expected).unwrap();
    if let Some(d) = diff(&a, &b, "") {
        panic!("project mismatch {d}")
    }
}

#[test]
fn instrument_acquisition_mode_mismatch_keeps_archived_reference_but_prepares_empty_rows() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id) = initial_fixture(
        dir.path(),
        "ncf-native-import-carriers/source-owned-instruments.ncf",
    );
    let mut record = candidate("P", 0);
    record["reference"]["calibration"]["linear_gain"] = d(json!(false));
    record["import_instrument"]["value"]["lite"]["value"]["novo_cyte_type"] = d(json!(2));
    record["import_instrument"]["value"]["lite"]["value"]["config_name"] =
        d(json!("authored-config-SC21"));
    let op = json!({"kind":"import_sources","entries":[{"instance_id":"mode-mismatch","record_json":record.to_string()}],"options":{},"confirm_gain_difference":false,"target_fingerprint":s.native_library_import_target_fingerprint(&id).unwrap()});
    let req = request(&s, &id, json!([op]));
    s.dispatch("apply_spectral_draft", req).unwrap();
    let r = row(&s, &id);
    let imported = r["compensation_palette"]["frozen"]["native_calibration"]["setup_inventory"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["dye"] == "P")
        .unwrap();
    assert_eq!(imported["imported_from"], record);
    for pulse in ["height", "area"] {
        assert_eq!(imported["reference"][pulse]["spectra"], json!([]));
        assert_eq!(imported["reference"][pulse]["channels"], json!([]));
    }
    assert!(r["compensation_state"]["source_channels"]
        .as_array()
        .unwrap()
        .iter()
        .all(|c| c["name"] != "P-H" && c["name"] != "P-A"));
}
#[test]
fn duplicate_dye_keeps_old_selection_then_one_pulse_switch_selects_same_import_instance() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id) = initial(dir.path());
    let before = row(&s, &id);
    let raw = words(&s);
    let record = candidate("X", 0);
    let op = json!({"kind":"import_sources","entries":[{"instance_id":"repeat1","record_json":record.to_string()},{"instance_id":"repeat2","record_json":record.to_string()}],"options":{},"confirm_gain_difference":false,"target_fingerprint":s.native_library_import_target_fingerprint(&id).unwrap()});
    let req = request(&s, &id, json!([op]));
    s.dispatch("apply_spectral_draft", req).unwrap();
    let imported = row(&s, &id);
    let frozen = &imported["compensation_palette"]["frozen"];
    for pulse in ["H", "A"] {
        assert_eq!(
            frozen["selected"][format!("X-{pulse}")],
            before["compensation_palette"]["frozen"]["selected"][format!("X-{pulse}")]
        );
    }
    let references = json!({"kind":"references","active_owner":imported["compensation_palette"]["active_owner"],"disabled_sources":imported["compensation_palette"]["disabled_sources"],"selections":[{"source_name":"X-H","option_id":"imported_library:repeat2:X-H"}]});
    let req = request(&s, &id, json!([references]));
    s.dispatch("apply_spectral_draft", req).unwrap();
    let selected = row(&s, &id);
    for pulse in ["H", "A"] {
        assert_eq!(
            selected["compensation_palette"]["frozen"]["selected"][format!("X-{pulse}")],
            json!(format!("imported_library:repeat2:X-{pulse}"))
        );
    }
    let model = &selected["compensation_state"];
    for (pulse, offset) in [("H", 0), ("A", 3)] {
        let index = model["source_channels"]
            .as_array()
            .unwrap()
            .iter()
            .position(|c| c["name"] == format!("X-{pulse}"))
            .unwrap();
        for detector in 0..6 {
            assert_eq!(
                model["matrix"][detector][index],
                json!(if detector == offset { 1.0 } else { 0.0 })
            );
        }
    }
    assert_eq!(words(&s), raw);
}
#[test]
fn gain_confirmation_and_repeated_unstained_guards_are_backend_authoritative() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id) = initial(dir.path());
    let before = s.export_project().unwrap();
    let mut record = candidate("X", 0);
    record["reference"]["calibration"]["origin_channel_gains"]["value"]["BL2"] = json!(180.);
    let mut op = json!({"kind":"import_sources","entries":[{"instance_id":"warning","record_json":record.to_string()}],"options":{"serial_number":"optional-filter-does-not-block-OK","exact_gains":true},"confirm_gain_difference":false,"target_fingerprint":s.native_library_import_target_fingerprint(&id).unwrap()});
    let req = request(&s, &id, json!([op.clone()]));
    assert!(s
        .dispatch("apply_spectral_draft", req)
        .unwrap_err()
        .contains("gain"));
    assert_project(&s.export_project().unwrap(), &before);
    op["confirm_gain_difference"] = json!(true);
    let req = request(&s, &id, json!([op]));
    s.dispatch("apply_spectral_draft", req).unwrap();
    let before = s.export_project().unwrap();
    let mut unstained = candidate("cells", 0);
    unstained["is_unstained"] = json!(true);
    let op = json!({"kind":"import_sources","entries":[{"instance_id":"u1","record_json":unstained.to_string()},{"instance_id":"u2","record_json":unstained.to_string()}],"options":{},"confirm_gain_difference":false,"target_fingerprint":s.native_library_import_target_fingerprint(&id).unwrap()});
    let req = request(&s, &id, json!([op]));
    assert!(s
        .dispatch("apply_spectral_draft", req)
        .unwrap_err()
        .contains("repeated unstained"));
    assert_project(&s.export_project().unwrap(), &before);
}
