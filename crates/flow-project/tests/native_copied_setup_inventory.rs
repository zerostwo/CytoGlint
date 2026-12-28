//! Complete native setup inventory and independent source-background lifecycle.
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
fn oracle(raw: &Dataset, assembled: bool, alternate: bool, disabled: bool) -> Value {
    // Independent closed-form equations; each dye column is normalized at its
    // designated detector. No production gain/QC/solve code generates values.
    let mut result = serde_json::Map::new();
    for (pulse, suffix) in ["-H", "-A"].into_iter().enumerate() {
        let source_qc = [[2., 3., 4.], [4., 3., 2.]][pulse];
        let common_qc = [[5., 7., 11.], [13., 17., 19.]][pulse];
        let factors = if assembled {
            [
                common_qc[0] / source_qc[0],
                common_qc[1] / source_qc[1],
                common_qc[2] / source_qc[2],
            ]
        } else {
            [1.; 3]
        };
        let x = if alternate {
            [0.4, 0.45][pulse]
        } else {
            [0.2, 0.25][pulse] * factors[2] / factors[0]
        };
        let y = [0.3, 0.35][pulse] * factors[2] / factors[1];
        // AF source has null local QC in both pulses, so common QC does not rescale it.
        let a = [0.1, 0.15][pulse];
        let b = 0.2;
        // Native initial owner load merges the selected SC9 local background.
        // The unselected SC10 background is tested separately as signed data.
        let bg = [[31., 37., 41.], [43., 47., 53.]][pulse];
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
            if disabled {
                let d = [d[0] - bg[0], d[1] - bg[1], d[2] - bg[2]];
                let xx = 1. + x * x;
                let yy = 1. + y * y;
                let xy = x * y;
                let det = xx * yy - xy * xy;
                let xr = d[0] + x * d[2];
                let yr = d[1] + y * d[2];
                outputs[0].push(f64::from(((yy * xr - xy * yr) / det + bg[0]) as f32));
                outputs[1].push(f64::from(((xx * yr - xy * xr) / det + bg[1]) as f32));
            } else {
                let af = (d[2] - x * d[0] - y * d[1]) / (1. - x * a - y * b);
                let first = [d[0] - a * af, d[1] - b * af, af].map(|v| f64::from(v as f32));
                for (j, v) in [first[0] - [0.2, 0.25][pulse] * first[2], first[1], first[2]]
                    .into_iter()
                    .enumerate()
                {
                    outputs[j].push(v);
                }
            }
        }
        for (name, values) in ["X", "Y", "AF"].into_iter().zip(outputs) {
            if !values.is_empty() {
                result.insert(format!("{name}{suffix}"), json!(values));
            }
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
fn schema_contract(s: &Session, id: &str) {
    let project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(project["version"], 69);
    let index = project["session"]["samples"]
        .as_array()
        .unwrap()
        .iter()
        .position(|r| r["id"] == id)
        .unwrap();
    let reject = |value: Value| {
        let mut target = Session::default();
        let before = target.export_project().unwrap();
        let error = target.import_project(&value.to_string()).unwrap_err();
        assert_eq!(target.export_project().unwrap(), before);
        error
    };
    let mut old_schema = spectral_schema::historical(&project, 63);
    old_schema["version"] = json!(62);
    let error = reject(old_schema);
    assert!(error.contains("version 63"), "{error}");
    let mut missing = project.clone();
    missing["session"]["samples"][index]["compensation_palette"]["frozen"]["native_calibration"]
        .as_object_mut()
        .unwrap()
        .remove("setup_inventory");
    reject(missing);
    let mut duplicate = project.clone();
    let rows = duplicate["session"]["samples"][index]["compensation_palette"]["frozen"]
        ["native_calibration"]["setup_inventory"]
        .as_array_mut()
        .unwrap();
    rows.push(rows[0].clone());
    reject(duplicate);
    let mut stale_cache = project;
    stale_cache["session"]["samples"][index]["compensation_palette"]["frozen"]
        ["native_calibration"]["alternative_setup"]["native_calibration"]["sources"][0]
        ["reference"]["height"]["spectra"][0]["values"][0] = json!(123.);
    reject(stale_cache);
}
fn inventory(s: &Session, id: &str, sorted: bool) {
    let row = state(s, id);
    let native = &row["compensation_palette"]["frozen"]["native_calibration"];
    assert_eq!(native["version"], 3);
    let rows = native["setup_inventory"].as_array().unwrap();
    assert_eq!(rows.len(), 5);
    let expected = if sorted {
        vec![10, 9, 11, 7, 8]
    } else {
        vec![10, 11, 7, 9, 8]
    };
    let ids: Vec<_> = rows
        .iter()
        .map(|r| r["identity"]["sample_id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        ids,
        expected.into_iter().map(|n| sc(s, n)).collect::<Vec<_>>()
    );
    let find = |n| {
        rows.iter()
            .find(|r| r["identity"]["sample_id"] == sc(s, n))
            .unwrap()
    };
    assert!(find(10)["bindings"].as_array().unwrap().is_empty());
    assert_eq!(find(10)["is_unstained"], true);
    assert_eq!(find(10)["selected"], false);
    assert_eq!(find(11)["selected"], false);
    assert_eq!(
        find(10)["reference"]["height"]["channel_parameter_qc_gain_coefficients"],
        json!({"status":"decoded","value":{"BL1-H":5.,"BL2-H":7.,"BL3-H":11.}})
    );
    assert_eq!(
        find(10)["reference"]["area"]["channel_parameter_qc_gain_coefficients"],
        json!({"status":"null"})
    );
    assert_eq!(
        find(11)["reference"]["height"]["channel_parameter_qc_gain_coefficients"],
        json!({"status":"null"})
    );
    assert_eq!(
        find(11)["reference"]["area"]["channel_parameter_qc_gain_coefficients"],
        json!({"status":"decoded","value":{"BL1-A":13.,"BL2-A":17.,"BL3-A":19.}})
    );
    for (number, owner, values) in [
        (9, "AF cells", [[31., 37., 41.], [43., 47., 53.]]),
        (10, "AF negative cells", [[11., 13., 17.], [19., 23., 29.]]),
    ] {
        for (i, pulse) in ["height", "area"].into_iter().enumerate() {
            let backgrounds = find(number)["reference"][pulse]["backgrounds"]
                .as_array()
                .unwrap();
            let bg = backgrounds
                .iter()
                .find(|b| b["unstained_owner"] == owner)
                .unwrap();
            assert_eq!(bg["values"], json!(values[i]));
        }
    }
    if sorted {
        let supplier = |pulse: &str| {
            rows.iter()
                .find(|r| {
                    r["reference"][pulse]["channel_parameter_qc_gain_coefficients"]["value"]
                        .as_object()
                        .is_some_and(|m| !m.is_empty())
                })
                .unwrap()["identity"]["sample_id"]
                .clone()
        };
        assert_eq!(supplier("height"), sc(s, 10));
        assert_eq!(supplier("area"), sc(s, 11));
    }
}
fn outputs(s: &mut Session, id: &str, disabled: bool, apply: bool) {
    let row = state(s, id);
    s.dispatch(if apply {"apply_spectral_draft"}else{"preview_spectral_draft"},json!({"sample_id":id,"base":base(&row),"operations":[{"kind":"outputs","active_owner":"AF cells","disabled_sources":if disabled{vec!["AF-H","AF-A"]}else{vec![]}}]})).unwrap();
}
#[test]
fn complete_setup_rows_supply_split_qc_and_source_specific_backgrounds() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("inventory.flowforge");
    let input =
        root().join("fixtures/ncf-copied-setup-inventory/split-qc-independent-backgrounds.ncf");
    let input_bytes = std::fs::read(&input).unwrap();
    ncf_workspace::import_live_spectral(&input, &path).unwrap();
    let mut s = Session::default();
    WorkspaceFiles::default().open(&mut s, &path).unwrap();
    let a = sc(&s, 9);
    let b = sc(&s, 21);
    let first = sc(&s, 7);
    let alternate = sc(&s, 11);
    let source_before = state(&s, &a);
    let source_native =
        serde_json::to_value(&s.spectral_specimens[0].config.native_projection).unwrap();
    for (pulse, expected) in [("height", [5., 6., 8.]), ("area", [7., 9., 11.])] {
        let bg = source_native["owner_reference"][pulse]["backgrounds"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["unstained_owner"] == "AF negative cells")
            .unwrap();
        assert_eq!(bg["values"], json!(expected));
    }

    let bytes = recipient_fcs(&sample(&s, &b).original, [100.; 3]);
    s.import_fcs("Inventory onward", &bytes).unwrap();
    let c = s.active_id.clone().unwrap();
    let raw = sample(&s, &c).original.clone();
    if let Some(folder) = std::env::var_os("FLOWFORGE_SETUP_INVENTORY_PREP") {
        let folder = PathBuf::from(folder);
        std::fs::create_dir_all(&folder).unwrap();
        WorkspaceFiles::default()
            .save(&s, &folder.join("before-copies.flowforge"))
            .unwrap();
    }
    copy(&mut s, &a, &b);
    copy(&mut s, &b, &c);
    check(&s, &c, &oracle(&raw, false, false, false));
    inventory(&s, &c, false);
    schema_contract(&s, &c);
    let before = s.export_project().unwrap();
    let row = state(&s, &c);
    let frozen = &row["compensation_palette"]["frozen"];
    let old = option(frozen, "X-H", &first);
    let new = option(frozen, "X-H", &alternate);
    let preview = s
        .dispatch(
            "preview_spectral_draft",
            json!({"sample_id":c,"base":base(&row),"operations":[]}),
        )
        .unwrap();
    let table = &preview["native_source_table"];
    assert_eq!(table["order"], "native_editor");
    let rows = table["rows"].as_array().unwrap();
    assert_eq!(
        rows.iter()
            .map(|r| r["identity"]["sample_id"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [10, 9, 11, 7, 8]
            .iter()
            .map(|n| sc(&s, *n))
            .collect::<Vec<_>>()
    );
    assert_eq!(
        rows.iter()
            .filter(|r| r["selection"]["available"] == true)
            .count(),
        1
    );
    let donor = rows
        .iter()
        .find(|r| r["identity"]["sample_id"] == alternate)
        .unwrap();
    assert_eq!(donor["similarity_status"], "available");
    assert!(donor["similarity"].as_f64().unwrap().is_finite());
    assert!(rows
        .iter()
        .filter(|r| r["is_unstained"] == true)
        .all(
            |r| r["selection"]["available"] == false && r["similarity_status"] == "not_applicable"
        ));
    // The actual visible row supplies one atomic References request. Preview
    // must accept it without mutating accepted values or the stored inventory.
    let choice = s
        .dispatch(
            "preview_spectral_draft",
            json!({"sample_id":c,"base":base(&row),"operations":[{
                "kind":"references","active_owner":"AF cells","disabled_sources":[],
                "selections":donor["selection"]["bindings"]
            }]}),
        )
        .unwrap();
    assert!(choice["native_source_table"]["rows"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["identity"]["sample_id"] == alternate && r["selected"] == true));
    assert_eq!(s.export_project().unwrap(), before);
    if let Some(folder) = std::env::var_os("FLOWFORGE_SETUP_INVENTORY_PREP") {
        let folder = PathBuf::from(folder);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("state.json"), s.export_project().unwrap()).unwrap();
        std::fs::write(folder.join("onward-null-qc.fcs"), &bytes).unwrap();
        std::fs::write(folder.join("oracle.json"),serde_json::to_vec_pretty(&json!({
            "source_id":a,"first_recipient_id":b,"recipient_id":c,"original_donor_id":first,"alternate_donor_id":alternate,
            "old_option_id":old["id"],"new_option_id":new["id"],
            "accepted":oracle(&raw,false,false,false),"accepted_disabled":oracle(&raw,false,false,true),
            "after_source_roundtrip":oracle(&raw,true,false,false),"after_source_roundtrip_disabled":oracle(&raw,true,false,true),
            "expected_initial_setup_sc_ids":[10,11,7,9,8],"expected_editor_setup_sc_ids":[10,9,11,7,8],
            "height_qc_supplier_sc_id":10,"area_qc_supplier_sc_id":11,
            "limitations":["Synthetic static contract; no native runtime parity","Selected SC9 background is already merged at load; unselected SC10 background distinguishes stored accepted versus source payload"]
        })).unwrap()).unwrap();

        WorkspaceFiles::default()
            .save(&s, &folder.join("before-editor.flowforge"))
            .unwrap();
    }
    outputs(&mut s, &c, true, false);
    assert_eq!(s.export_project().unwrap(), before);
    outputs(&mut s, &c, true, true);
    check(&s, &c, &oracle(&raw, false, false, true));
    outputs(&mut s, &c, false, true);
    check(&s, &c, &oracle(&raw, false, false, false));
    assert_eq!(
        state(&s, &c)["compensation_palette"]["frozen"]["native_calibration"],
        frozen["native_calibration"]
    );
    s = reopen(&s, &path);
    let before_apply = s.export_project().unwrap();
    let row = state(&s, &c);
    // Real source changes away and back leave SC11 unselected but still commit
    // prepared setup. Its QC must remain eligible as the first Area supplier.
    let operations = json!([
        {"kind":"references","active_owner":"AF cells","disabled_sources":[],"selections":[{"source_name":"X-H","option_id":new["id"]}]},
        {"kind":"references","active_owner":"AF cells","disabled_sources":[],"selections":[{"source_name":"X-H","option_id":old["id"]}]}
    ]);
    s.dispatch(
        "preview_spectral_draft",
        json!({"sample_id":c,"base":base(&row),"operations":operations}),
    )
    .unwrap();
    assert_eq!(s.export_project().unwrap(), before_apply);
    check(&s, &c, &oracle(&raw, false, false, false));
    s.dispatch(
        "apply_spectral_draft",
        json!({"sample_id":c,"base":base(&row),"operations":operations}),
    )
    .unwrap();
    check(&s, &c, &oracle(&raw, true, false, false));
    inventory(&s, &c, true);
    schema_contract(&s, &c);
    let updated = state(&s, &c);
    for refs in updated["compensation_palette"]["frozen"]["native_calibration"]["backgrounds"]
        .as_object()
        .unwrap()
        .values()
    {
        for pulse in ["height", "area"] {
            assert!(!refs[pulse]["backgrounds"]
                .as_array()
                .unwrap()
                .iter()
                .any(|bg| bg["unstained_owner"] == "AF negative cells"));
        }
    }
    let after_apply = s.export_project().unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before_apply);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after_apply);
    s = reopen(&s, &path);
    inventory(&s, &c, true);
    check(&s, &c, &oracle(&raw, true, false, false));
    outputs(&mut s, &c, true, true);
    check(&s, &c, &oracle(&raw, true, false, true));
    s = reopen(&s, &path);
    check(&s, &c, &oracle(&raw, true, false, true));
    outputs(&mut s, &c, false, true);
    s.import_fcs("Post source Apply recipient", &bytes).unwrap();
    let d = s.active_id.clone().unwrap();
    copy(&mut s, &c, &d);
    check(
        &s,
        &d,
        &oracle(&sample(&s, &d).original, true, false, false),
    );
    s = reopen(&s, &path);
    check(
        &s,
        &d,
        &oracle(&sample(&s, &d).original, true, false, false),
    );
    assert_eq!(state(&s, &a), source_before);
    assert_eq!(
        state(&s, &c)["original"],
        serde_json::to_value(raw).unwrap()
    );
    assert_eq!(std::fs::read(input).unwrap(), input_bytes);
}
