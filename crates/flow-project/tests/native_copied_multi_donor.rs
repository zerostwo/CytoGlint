//! Actual copied multi-donor selection, independent event oracle, and persistence.
#[path = "support/spectral_schema.rs"]
mod spectral_schema;
use flow_core::{
    fcs,
    model::Dataset,
    session::{Sample, Session},
};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|x| x.id == id).unwrap()
}
fn sc(s: &Session, number: u64) -> String {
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
fn recipient_fcs(data: &Dataset, gains: [f64; 3]) -> Vec<u8> {
    let template: BTreeMap<String, String> = serde_json::from_str(include_str!(
        "../../../fixtures/instrument/instrument-a10-metadata.json"
    ))
    .unwrap();
    let mut data = data.clone();
    data.name = "Onward recipient with null QC".into();
    data.metadata = ["$CYT", "#NCCytometerInfo", "#NCFLConfig"]
        .into_iter()
        .map(|k| (k.into(), template[k].clone()))
        .collect();
    data.metadata.insert("$DATATYPE".into(), "F".into());
    data.metadata.insert(
        "#NCLaserPowerSettings".into(),
        "ID,MaxPower,PowerPercentage\n488nm,143,0.75".into(),
    );
    for i in 0..6 {
        data.metadata
            .insert(format!("$P{}R", i + 1), "262144".into());
        data.metadata
            .insert(format!("$P{}V", i + 1), gains[i % 3].to_string());
        data.metadata
            .insert(format!("#NCP{i}C"), (i % 3 + 1).to_string());
    }
    fcs::write_fcs(&data, None).unwrap()
}
fn copy(s: &mut Session, from: &str, to: &str) {
    s.dispatch(
        "share_compensation",
        json!({"source_id":from,"target_ids":[to],"mode":"copy","scope":"all"}),
    )
    .unwrap();
}
fn state(s: &Session, id: &str) -> Value {
    serde_json::to_value(sample(s, id)).unwrap()
}
fn base(row: &Value) -> Value {
    json!({"model":row["compensation_state"],"palette":row["compensation_palette"],"acquisition_calibration":row["acquisition_calibration"]})
}
fn option(frozen: &Value, source: &str, donor: &str) -> Value {
    frozen["sources"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"] == source)
        .unwrap()["options"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["origin"]["sample_id"] == donor)
        .unwrap()
        .clone()
}
fn oracle(raw: &Dataset, alternate: bool, gains: [f64; 3]) -> Value {
    oracle_factors(raw, alternate, [gains, gains])
}
fn oracle_factors(raw: &Dataset, alternate: bool, factors: [[f64; 3]; 2]) -> Value {
    let mut result = serde_json::Map::new();
    for (pulse, suffix) in ["-H", "-A"].into_iter().enumerate() {
        let gains = factors[pulse];
        // Columns X=[1,0,x], Y=[0,1,y], AF=[a,b,1]. Gain ratios
        // rescale each detector and each spectrum is normalized at its own
        // normalization detector. No product calibration or solver is called.
        let x = if alternate {
            [0.4, 0.45][pulse]
        } else {
            [0.2, 0.25][pulse]
        } * gains[2]
            / gains[0];
        let y = [0.3, 0.35][pulse] * gains[2] / gains[1];
        let a = [0.1, 0.15][pulse] * gains[0] / gains[2];
        let b = 0.2 * gains[1] / gains[2];
        let indices: Vec<_> = (1..=3)
            .map(|n| {
                raw.channels
                    .iter()
                    .position(|c| c.name == format!("BL{n}{suffix}"))
                    .unwrap()
            })
            .collect();
        let mut outputs = [vec![], vec![], vec![]];
        for event in 0..raw.columns[0].len() {
            let d: Vec<_> = indices
                .iter()
                .map(|i| f64::from(raw.columns[*i][event]))
                .collect();
            let af = (d[2] - x * d[0] - y * d[1]) / (1. - x * a - y * b);
            let first = [d[0] - a * af, d[1] - b * af, af].map(|v| f64::from(v as f32));
            for (j, v) in [first[0] - [0.2, 0.25][pulse] * first[2], first[1], first[2]]
                .into_iter()
                .enumerate()
            {
                outputs[j].push(v);
            }
        }
        for (name, values) in ["X", "Y", "AF"].into_iter().zip(outputs) {
            result.insert(format!("{name}{suffix}"), json!(values));
        }
    }
    Value::Object(result)
}
fn check(s: &Session, id: &str, expected: &Value) {
    let source = sample(s, id);
    let data = source.data();
    let original_names: BTreeSet<_> = source
        .original
        .channels
        .iter()
        .map(|c| c.name.as_str())
        .collect();
    let actual_names: BTreeSet<_> = data
        .channels
        .iter()
        .enumerate()
        .filter(|(i, c)| {
            !original_names.contains(c.name.as_str()) && !data.unavailable_channels.contains_key(i)
        })
        .map(|(_, c)| c.name.as_str())
        .collect();
    let expected_names: BTreeSet<_> = expected
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(actual_names, expected_names, "derived output set");
    for (name, values) in expected.as_object().unwrap() {
        let i = data.channels.iter().position(|c| &c.name == name).unwrap();
        assert!(!data.unavailable_channels.contains_key(&i));
        assert_eq!(
            data.columns[i].len(),
            values.as_array().unwrap().len(),
            "{name} event count"
        );
        for (actual, expected) in data.columns[i].iter().zip(values.as_array().unwrap()) {
            let actual = f64::from(*actual);
            let expected = expected.as_f64().unwrap();
            assert!(
                (actual - expected).abs() <= 3e-5 + 3e-6 * expected.abs(),
                "{name}: {actual} != {expected}"
            );
        }
    }
}
fn reopen(s: &Session, path: &Path) -> Session {
    WorkspaceFiles::default().save(s, path).unwrap();
    Project::open(path, false).unwrap().validate_full().unwrap();
    let mut target = Session::default();
    WorkspaceFiles::default().open(&mut target, path).unwrap();
    assert_eq!(
        target.export_project().unwrap(),
        s.export_project().unwrap()
    );
    target
}
#[test]
fn historical_v2_copied_donor_choice_preserves_other_options_and_residual_across_history_and_onward_copy(
) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("multi.flowforge");
    let input = root().join("fixtures/ncf-live-af/single-af-alternate-dye.ncf");
    let original_bytes = std::fs::read(&input).unwrap();
    ncf_workspace::import_live_spectral(&input, &path).unwrap();
    let mut s = Session::default();
    WorkspaceFiles::default().open(&mut s, &path).unwrap();
    as_historical_v2(&mut s);
    let a = sc(&s, 9);
    let first = sc(&s, 7);
    let alternate = sc(&s, 11);
    let source_before = state(&s, &a);
    let gains = [200., 50., 150.];
    let bytes = recipient_fcs(&sample(&s, &a).original, gains);
    s.import_fcs("Multi-donor recipient", &bytes).unwrap();
    let b = s.active_id.clone().unwrap();
    copy(&mut s, &a, &b);
    let row = state(&s, &b);
    let model = &row["compensation_state"];
    let names: Vec<_> = model["source_channels"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["name"].clone())
        .collect();
    let mut matrix = model["residual_matrix"].clone();
    for (suffix, value) in [("-H", 0.2), ("-A", 0.25)] {
        let receiver = names
            .iter()
            .position(|n| n == &format!("X{suffix}"))
            .unwrap();
        let source = names
            .iter()
            .position(|n| n == &format!("AF{suffix}"))
            .unwrap();
        matrix[receiver][source] = json!(value);
    }
    s.dispatch("apply_spectral_draft",json!({"sample_id":b,"base":base(&row),"operations":[{"kind":"residual","source_names":names,"matrix":matrix}]})).unwrap();
    let raw = sample(&s, &b).original.clone();
    let initial = oracle(&raw, false, gains);
    let changed = oracle(&raw, true, gains);
    assert_ne!(initial, changed);
    check(&s, &b, &initial);
    let before = s.export_project().unwrap();
    let row = state(&s, &b);
    let frozen = &row["compensation_palette"]["frozen"];
    let old = option(frozen, "X-H", &first);
    let new = option(frozen, "X-H", &alternate);
    assert_ne!(old["id"], new["id"]);
    let selections = json!([{"source_name":"X-H","option_id":new["id"]}]);
    let operation = json!({"kind":"references","active_owner":"AF cells","disabled_sources":[],"selections":selections});
    let preview = s
        .dispatch(
            "preview_spectral_draft",
            json!({"sample_id":b,"base":base(&row),"operations":[operation]}),
        )
        .unwrap();
    assert_ne!(
        preview["model"]["matrix"],
        row["compensation_state"]["matrix"]
    );
    assert_eq!(s.export_project().unwrap(), before);
    check(&s, &b, &initial);
    s.dispatch("apply_copied_references",json!({"sample_id":b,"active_owner":"AF cells","disabled_sources":[],"selections":selections})).unwrap();
    check(&s, &b, &changed);
    let updated = state(&s, &b);
    let frozen = &updated["compensation_palette"]["frozen"];
    assert_eq!(frozen["selected"]["X-H"], new["id"]);
    assert_eq!(frozen["selected"]["X-A"], new["id"]);
    assert_eq!(
        option(frozen, "X-H", &first)["values"],
        json!([1., 0., 0.15000000000000002, 0., 0., 0.])
    );
    let stored = &frozen["native_calibration"]["alternative_setup"];
    assert_eq!(
        option(stored, "X-H", &first)["values"],
        option(frozen, "X-H", &first)["values"]
    );
    assert_eq!(stored["selected"]["X-H"], new["id"]);
    let after = s.export_project().unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    check(&s, &b, &initial);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
    check(&s, &b, &changed);
    s = reopen(&s, &path);
    check(&s, &b, &changed);
    s.dispatch("apply_copied_references",json!({"sample_id":b,"active_owner":"AF cells","disabled_sources":[],"selections":[{"source_name":"X-H","option_id":old["id"]}]})).unwrap();
    check(&s, &b, &initial);
    s.dispatch("apply_copied_references",json!({"sample_id":b,"active_owner":"AF cells","disabled_sources":[],"selections":selections})).unwrap();
    check(&s, &b, &changed);
    let bytes = recipient_fcs(&raw, [100.; 3]);
    s.import_fcs("Onward multi-donor", &bytes).unwrap();
    let c = s.active_id.clone().unwrap();
    copy(&mut s, &b, &c);
    check(&s, &c, &oracle(&sample(&s, &c).original, true, [100.; 3]));
    s = reopen(&s, &path);
    check(&s, &c, &oracle(&sample(&s, &c).original, true, [100.; 3]));
    assert_eq!(state(&s, &a), source_before);
    assert_eq!(
        state(&s, &b)["original"],
        serde_json::to_value(raw).unwrap()
    );
    assert_eq!(std::fs::read(input).unwrap(), original_bytes);
}

fn disabled_oracle(raw: &Dataset) -> Value {
    // Independent two-column least-squares solve with saved detector background.
    // The accepted references retain sequential QC; AF is only disabled.
    let mut result = serde_json::Map::new();
    for (pulse, suffix) in ["-H", "-A"].into_iter().enumerate() {
        let x = [0.5, 0.75][pulse];
        let y = [0.5625, 0.315][pulse];
        let bg = [[2., 3., 5.], [4., 6., 8.]][pulse];
        let xx = 1. + x * x;
        let yy = 1. + y * y;
        let xy = x * y;
        let determinant = xx * yy - xy * xy;
        let indices: Vec<_> = (1..=3)
            .map(|n| {
                raw.channels
                    .iter()
                    .position(|c| c.name == format!("BL{n}{suffix}"))
                    .unwrap()
            })
            .collect();
        let mut outputs = [vec![], vec![]];
        for event in 0..raw.columns[0].len() {
            let d: Vec<_> = indices
                .iter()
                .enumerate()
                .map(|(j, i)| f64::from(raw.columns[*i][event]) - bg[j])
                .collect();
            let x_rhs = d[0] + x * d[2];
            let y_rhs = d[1] + y * d[2];
            outputs[0].push(f64::from(
                ((yy * x_rhs - xy * y_rhs) / determinant + bg[0]) as f32,
            ));
            outputs[1].push(f64::from(
                ((xx * y_rhs - xy * x_rhs) / determinant + bg[1]) as f32,
            ));
        }
        for (name, values) in ["X", "Y"].into_iter().zip(outputs) {
            result.insert(format!("{name}{suffix}"), json!(values));
        }
    }
    Value::Object(result)
}
fn output_operation(s: &mut Session, id: &str, disabled: bool, apply: bool) -> Value {
    let row = state(s, id);
    s.dispatch(if apply {"apply_spectral_draft"} else {"preview_spectral_draft"},json!({"sample_id":id,"base":base(&row),"operations":[{"kind":"outputs","active_owner":"AF cells","disabled_sources":if disabled {vec!["AF-H","AF-A"]} else {vec![]}}]})).unwrap()
}
#[test]
fn historical_v2_output_toggle_keeps_sequential_qc_but_real_donor_choice_commits_original_alternatives(
) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("qc.flowforge");
    let input = root().join("fixtures/ncf-copied-multi-donor/positive-qc.ncf");
    let original_bytes = std::fs::read(&input).unwrap();
    ncf_workspace::import_live_spectral(&input, &path).unwrap();
    let mut s = Session::default();
    WorkspaceFiles::default().open(&mut s, &path).unwrap();
    as_historical_v2(&mut s);
    let a = sc(&s, 9);
    let b = sc(&s, 21);
    let first = sc(&s, 7);
    let alternate = sc(&s, 11);
    let source_before = state(&s, &a);
    let bytes = recipient_fcs(&sample(&s, &b).original, [100.; 3]);
    s.import_fcs("Null-QC multi-donor onward recipient", &bytes)
        .unwrap();
    let c = s.active_id.clone().unwrap();
    let raw = sample(&s, &c).original.clone();
    let accepted = oracle_factors(&raw, false, [[0.5, 2. / 3., 1.25], [0.5, 5. / 3., 1.5]]);
    let changed = oracle(&raw, true, [100.; 3]);
    let reset = oracle(&raw, false, [100.; 3]);
    assert_ne!(accepted, reset);
    assert_ne!(accepted, changed);
    if let Some(folder) = std::env::var_os("FLOWFORGE_MULTI_DONOR_PREP") {
        let folder = PathBuf::from(folder);
        std::fs::create_dir_all(&folder).unwrap();
        WorkspaceFiles::default()
            .save(&s, &folder.join("before-copies.flowforge"))
            .unwrap();
    }
    copy(&mut s, &a, &b);
    copy(&mut s, &b, &c);
    check(&s, &c, &accepted);
    let before = s.export_project().unwrap();
    let row = state(&s, &c);
    let frozen = &row["compensation_palette"]["frozen"];
    let old = option(frozen, "X-H", &first);
    let new = option(frozen, "X-H", &alternate);
    if let Some(folder) = std::env::var_os("FLOWFORGE_MULTI_DONOR_PREP") {
        let folder = PathBuf::from(folder);
        std::fs::create_dir_all(&folder).unwrap();
        WorkspaceFiles::default()
            .save(&s, &folder.join("before-editor.flowforge"))
            .unwrap();
        std::fs::write(folder.join("onward-null-qc.fcs"), &bytes).unwrap();
        std::fs::write(folder.join("oracle.json"),serde_json::to_vec_pretty(&json!({"source_id":a,"first_recipient_id":b,"recipient_id":c,"original_donor_id":first,"alternate_donor_id":alternate,"old_option_id":old["id"],"new_option_id":new["id"],"accepted":accepted,"changed":changed,"edited":changed,"reset":reset,"disabled":disabled_oracle(&raw),"onward":changed,"onward_recipient_id":c})).unwrap()).unwrap();
    }
    // Exercise missing raw-QC evidence at the operation boundary. This is an
    // in-memory legacy-shaped context, not a claim that edited provenance is a
    // valid source-bound project. Output state needs no source assembly.
    let mut missing_qc = Session::default();
    missing_qc.import_project(&before).unwrap();
    missing_qc
        .samples
        .iter_mut()
        .find(|row| row.id == c)
        .unwrap()
        .compensation_palette
        .as_mut()
        .unwrap()
        .frozen
        .as_mut()
        .unwrap()
        .native_calibration
        .as_mut()
        .unwrap()
        .assembly_qc = None;
    let missing_before = state(&missing_qc, &c);
    output_operation(&mut missing_qc, &c, true, false);
    assert_eq!(state(&missing_qc, &c), missing_before);
    let error=missing_qc.dispatch("preview_spectral_draft",json!({"sample_id":c,"base":base(&missing_before),"operations":[{"kind":"references","active_owner":"AF cells","disabled_sources":[],"selections":[{"source_name":"X-H","option_id":new["id"]}]}]})).unwrap_err();
    assert!(error.contains("raw acquisition QC"), "{error}");
    assert_eq!(state(&missing_qc, &c), missing_before);
    // A single real editor draft must carry residual edits through output
    // visibility and a subsequent donor switch, including the latent AF axis.
    let mut mixed = Session::default();
    mixed.import_project(&before).unwrap();
    let names: Vec<_> = row["compensation_state"]["source_channels"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["name"].clone())
        .collect();
    let mut matrix = row["compensation_state"]["residual_matrix"].clone();
    let receiver = names.iter().position(|n| n == "X-H").unwrap();
    let af = names.iter().position(|n| n == "AF-H").unwrap();
    matrix[receiver][af] = json!(0.125);
    let operations = json!([
        {"kind":"residual","source_names":names,"matrix":matrix},
        {"kind":"outputs","active_owner":"AF cells","disabled_sources":["AF-H","AF-A"]},
        {"kind":"references","active_owner":"AF cells","disabled_sources":[],"selections":[{"source_name":"X-H","option_id":new["id"]}]}
    ]);
    let mut mixed_expected = changed.clone();
    for (event, value) in mixed_expected["X-H"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .enumerate()
    {
        *value = json!(value.as_f64().unwrap() + 0.075 * changed["AF-H"][event].as_f64().unwrap());
    }
    mixed
        .dispatch(
            "preview_spectral_draft",
            json!({"sample_id":c,"base":base(&row),"operations":operations}),
        )
        .unwrap();
    assert_eq!(mixed.export_project().unwrap(), before);
    mixed
        .dispatch(
            "apply_spectral_draft",
            json!({"sample_id":c,"base":base(&row),"operations":operations}),
        )
        .unwrap();
    check(&mixed, &c, &mixed_expected);
    let mixed = reopen(&mixed, &dir.path().join("mixed.flowforge"));
    check(&mixed, &c, &mixed_expected);
    output_operation(&mut s, &c, true, false);
    assert_eq!(s.export_project().unwrap(), before);
    output_operation(&mut s, &c, true, true);
    check(&s, &c, &disabled_oracle(&raw));
    assert_eq!(
        state(&s, &c)["compensation_palette"]["frozen"]["native_calibration"],
        frozen["native_calibration"]
    );
    output_operation(&mut s, &c, false, true);
    check(&s, &c, &accepted);
    assert_eq!(
        state(&s, &c)["compensation_state"]["matrix"],
        row["compensation_state"]["matrix"]
    );
    assert_eq!(
        state(&s, &c)["compensation_palette"]["frozen"]["native_calibration"],
        frozen["native_calibration"]
    );
    s = reopen(&s, &path);
    check(&s, &c, &accepted);
    let pre_switch = s.export_project().unwrap();
    let row = state(&s, &c);
    let selections = json!([{"source_name":"X-H","option_id":new["id"]}]);
    let operation = json!({"kind":"references","active_owner":"AF cells","disabled_sources":[],"selections":selections});
    s.dispatch(
        "preview_spectral_draft",
        json!({"sample_id":c,"base":base(&row),"operations":[operation]}),
    )
    .unwrap();
    assert_eq!(s.export_project().unwrap(), pre_switch);
    check(&s, &c, &accepted);
    s.dispatch("apply_copied_references",json!({"sample_id":c,"active_owner":"AF cells","disabled_sources":[],"selections":selections})).unwrap();
    check(&s, &c, &changed);
    let after = s.export_project().unwrap();
    let row = state(&s, &c);
    let frozen = &row["compensation_palette"]["frozen"];
    assert_eq!(frozen["selected"]["X-H"], new["id"]);
    assert_eq!(frozen["selected"]["X-A"], new["id"]);
    assert_eq!(
        option(frozen, "X-H", &first)["values"],
        json!([1., 0., 0.2, 0., 0., 0.])
    );
    assert_eq!(
        option(
            &frozen["native_calibration"]["alternative_setup"],
            "X-H",
            &first
        )["values"],
        json!([1., 0., 0.2, 0., 0., 0.])
    );
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), pre_switch);
    check(&s, &c, &accepted);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
    check(&s, &c, &changed);
    s = reopen(&s, &path);
    check(&s, &c, &changed);
    s.dispatch("apply_copied_references",json!({"sample_id":c,"active_owner":"AF cells","disabled_sources":[],"selections":[{"source_name":"X-H","option_id":old["id"]}]})).unwrap();
    check(&s, &c, &reset);
    s = reopen(&s, &path);
    check(&s, &c, &reset);
    assert_eq!(state(&s, &a), source_before);
    assert_eq!(
        state(&s, &c)["original"],
        serde_json::to_value(raw).unwrap()
    );
    assert_eq!(std::fs::read(input).unwrap(), original_bytes);
}

// Prior to the first copy these fixtures have acquisition evidence but
// no frozen calibration. The copy itself exercises the v2 setup lifecycle.
fn as_historical_v2(session: &mut Session) {
    let current: Value = serde_json::from_str(&session.export_project().unwrap()).unwrap();
    let historical = spectral_schema::historical(&current, 61);
    session.import_project(&historical.to_string()).unwrap();
    let saved: Value = serde_json::from_str(&session.export_project().unwrap()).unwrap();
    assert_eq!(saved["version"], 61);
}
