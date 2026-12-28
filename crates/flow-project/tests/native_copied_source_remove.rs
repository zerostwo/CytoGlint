//! Independent removal regressions from authored split-QC setup records.
//! No native-runtime parity is asserted; expected values use closed-form algebra.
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

fn initial(dir: &Path) -> (Session, String, Vec<u8>) {
    initial_fixture(
        dir,
        "fixtures/ncf-copied-setup-inventory/split-qc-independent-backgrounds.ncf",
    )
}
fn initial_fixture(dir: &Path, fixture: &str) -> (Session, String, Vec<u8>) {
    let path = dir.join("initial.flowforge");
    ncf_workspace::import_live_spectral(&root().join(fixture), &path).unwrap();
    let mut s = Session::default();
    WorkspaceFiles::default().open(&mut s, &path).unwrap();
    let a = sc(&s, 9);
    let b = sc(&s, 21);
    let bytes = recipient_fcs(&sample(&s, &b).original, [100.; 3]);
    s.import_fcs("Remove recipient", &bytes).unwrap();
    let c = s.active_id.clone().unwrap();
    copy(&mut s, &a, &b);
    copy(&mut s, &b, &c);
    (s, c, bytes)
}
fn native(s: &Session, id: &str) -> Value {
    state(s, id)["compensation_palette"]["frozen"]["native_calibration"].clone()
}
fn words(s: &Session) -> Vec<Vec<u32>> {
    s.samples
        .iter()
        .map(|r| {
            r.original
                .columns
                .iter()
                .flatten()
                .map(|x| x.to_bits())
                .collect()
        })
        .collect()
}
fn operations(s: &Session, numbers: &[u64]) -> Value {
    json!(numbers
        .iter()
        .map(|n| json!({"kind":"remove_source","identity":{"kind":"control","sample_id":sc(s,*n)}}))
        .collect::<Vec<_>>())
}
fn dispatch(s: &mut Session, id: &str, operations: Value, apply: bool) -> Result<Value, String> {
    let row = state(s, id);
    s.dispatch(
        if apply {
            "apply_spectral_draft"
        } else {
            "preview_spectral_draft"
        },
        json!({"sample_id":id,"base":base(&row),"operations":operations}),
    )
}
fn close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() <= 3e-5 + 3e-6 * expected.abs(),
        "{actual} != {expected}"
    );
}
fn qc(s: &Session, id: &str, pulse: &str, expected: [f64; 3]) {
    let refs = native(s, id);
    assert_eq!(
        refs["accepted_template"][pulse]["channel_parameter_qc_gain_coefficients"]["status"],
        "decoded",
        "QC: {}",
        refs["accepted_template"]
    );
    let suffix = if pulse == "height" { "H" } else { "A" };
    for (i, v) in expected.into_iter().enumerate() {
        close(
            refs["accepted_template"][pulse]["channel_parameter_qc_gain_coefficients"]["value"]
                [format!("BL{}-{suffix}", i + 1)]
            .as_f64()
            .unwrap(),
            v,
        );
    }
}
// Derived from authored fixture constants, independently of the production
// solver/reference projection. SC7/8 QC = [2,3,4]/[4,3,2]; SC10 supplies H
// [5,7,11], SC11 supplies A [13,17,19]; SC9 QC is null in both pulses.
fn expected(raw: &Dataset, removed: &[u64], assembled: bool) -> Value {
    expected_with_qc(raw, removed, assembled, false, false)
}
fn expected_with_qc(
    raw: &Dataset,
    removed: &[u64],
    assembled: bool,
    variant: bool,
    fresh: bool,
) -> Value {
    let has_x = !(removed.contains(&7) && removed.contains(&11));
    let alternate = removed.contains(&7);
    let has_y = !removed.contains(&8);
    let has_af = !removed.contains(&9);
    let mut result = serde_json::Map::new();
    for (p, suffix) in ["-H", "-A"].into_iter().enumerate() {
        let source_qc = [[2., 3., 4.], [4., 3., 2.]][p];
        let common = if !assembled {
            source_qc
        } else if p == 0 && !removed.contains(&10) {
            [5., 7., 11.]
        } else if p == 1 && !removed.contains(&11) {
            [13., 17., 19.]
        } else if p == 1 && variant && fresh {
            [23., 29., 31.]
        } else {
            source_qc
        };
        let factors = [
            common[0] / source_qc[0],
            common[1] / source_qc[1],
            common[2] / source_qc[2],
        ];
        let x = if alternate {
            [0.4, 0.45][p]
        } else {
            [0.2, 0.25][p] * factors[2] / factors[0]
        };
        let y_qc = if variant && p == 1 {
            [23., 29., 31.]
        } else {
            source_qc
        };
        let y = [0.3, 0.35][p] * (common[2] / y_qc[2]) / (common[1] / y_qc[1]);
        let a = [0.1, 0.15][p];
        let b = 0.2;
        let mut columns = Vec::new();
        if has_x {
            columns.push(("X", [1., 0., x]));
        }
        if has_y {
            columns.push(("Y", [0., 1., y]));
        }
        if has_af {
            columns.push(("AF", [a, b, 1.]));
        }
        if columns.is_empty() {
            continue;
        }
        let indices: Vec<_> = (1..=3)
            .map(|i| {
                raw.channels
                    .iter()
                    .position(|c| c.name == format!("BL{i}{suffix}"))
                    .unwrap()
            })
            .collect();
        let mut out: Vec<Vec<f64>> = vec![vec![]; columns.len()];
        for event in 0..raw.columns[0].len() {
            let d = [0, 1, 2].map(|i| f64::from(raw.columns[indices[i]][event]));
            let values = if columns.len() == 3 {
                let af = (d[2] - x * d[0] - y * d[1]) / (1. - x * a - y * b);
                vec![d[0] - a * af, d[1] - b * af, af]
            } else if columns.len() == 2 {
                let u = columns[0].1;
                let v = columns[1].1;
                let dot = |u: [f64; 3], v: [f64; 3]| (0..3).map(|i| u[i] * v[i]).sum::<f64>();
                let uu = dot(u, u);
                let vv = dot(v, v);
                let uv = dot(u, v);
                let ud = dot(u, d);
                let vd = dot(v, d);
                let determinant = uu * vv - uv * uv;
                vec![
                    (vv * ud - uv * vd) / determinant,
                    (uu * vd - uv * ud) / determinant,
                ]
            } else {
                let u = columns[0].1;
                vec![
                    (0..3).map(|i| u[i] * d[i]).sum::<f64>()
                        / (0..3).map(|i| u[i] * u[i]).sum::<f64>(),
                ]
            };
            // Native publication has one f32 boundary before residual application.
            let mut values: Vec<_> = values.into_iter().map(|v| f64::from(v as f32)).collect();
            if has_x && has_af {
                let xi = columns.iter().position(|r| r.0 == "X").unwrap();
                let ai = columns.iter().position(|r| r.0 == "AF").unwrap();
                values[xi] -= [0.2, 0.25][p] * values[ai];
            }
            for (j, v) in values.into_iter().enumerate() {
                out[j].push(v);
            }
        }
        for ((name, _), values) in columns.into_iter().zip(out) {
            result.insert(format!("{name}{suffix}"), json!(values));
        }
    }
    Value::Object(result)
}
fn assert_remaining(s: &Session, id: &str, removed: &[u64]) {
    let n = native(s, id);
    assert_eq!(n["version"], 4);
    let actual: Vec<_> = n["setup_inventory"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["identity"]["sample_id"].as_str().unwrap().to_owned())
        .collect();
    let expected: Vec<_> = [10, 9, 11, 7, 8]
        .into_iter()
        .filter(|n| !removed.contains(n))
        .map(|n| sc(s, n))
        .collect();
    assert_eq!(actual, expected, "remaining prepared master order");
}
fn assert_vacant(s: &Session, id: &str, dyes: &[&str]) {
    let n = native(s, id);
    let expected: BTreeSet<_> = dyes
        .iter()
        .flat_map(|d| [format!("{d}-H"), format!("{d}-A")])
        .collect();
    let actual: BTreeSet<String> =
        serde_json::from_value(n.get("vacant_sources").cloned().unwrap_or(json!([]))).unwrap();
    assert_eq!(actual, expected);
    let row = state(s, id);
    for name in expected {
        let sample = sample(s, id);
        assert!(sample
            .declared_spectral_channels
            .iter()
            .any(|c| c.name == name));
        let index = sample
            .data()
            .channels
            .iter()
            .position(|c| c.name == name)
            .unwrap();
        assert!(
            sample.data().unavailable_channels.contains_key(&index),
            "vacant declaration must be unavailable: {name}"
        );
        assert!(
            row["compensation_palette"]["frozen"]["sources"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["name"] == name),
            "vacant declaration {name}"
        );
        let pulse = if name.ends_with("-H") {
            "height"
        } else {
            "area"
        };
        let placeholder = n["accepted_template"][pulse]["spectra"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["parameter"] == name)
            .unwrap();
        assert!(placeholder["values"].is_null());
    }
}
fn lifecycle(s: &mut Session, id: &str, ops: Value, oracle: &Value, path: &Path) {
    let before = s.export_project().unwrap();
    let raw = words(s);
    dispatch(s, id, ops.clone(), false).unwrap();
    assert_eq!(
        s.export_project().unwrap(),
        before,
        "Cancel/preview must be pure"
    );
    dispatch(s, id, ops, true).unwrap();
    check(s, id, oracle);
    assert_eq!(words(s), raw);
    let after = s.export_project().unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
    *s = reopen(s, path);
    check(s, id, oracle);
    assert_eq!(words(s), raw);
}
#[test]
fn unselected_qc_supplier_removal_reassembles_at_apply_and_survives_onward_copy() {
    for removed in [10, 11] {
        let dir = tempfile::tempdir().unwrap();
        let (mut s, id, bytes) = initial(dir.path());
        let source_before = state(&s, &sc(&s, 9));
        let raw = sample(&s, &id).original.clone();
        let want = expected(&raw, &[removed], true);
        assert_ne!(want, expected(&raw, &[], false));
        let ops = operations(&s, &[removed]);
        lifecycle(
            &mut s,
            &id,
            ops,
            &want,
            &dir.path().join("removed.flowforge"),
        );
        assert_remaining(&s, &id, &[removed]);
        qc(
            &s,
            &id,
            "height",
            if removed == 10 {
                [2., 3., 4.]
            } else {
                [5., 7., 11.]
            },
        );
        qc(
            &s,
            &id,
            "area",
            if removed == 11 {
                [4., 3., 2.]
            } else {
                [13., 17., 19.]
            },
        );
        s.import_fcs("Onward after removal", &bytes).unwrap();
        let onward = s.active_id.clone().unwrap();
        copy(&mut s, &id, &onward);
        check(&s, &onward, &want);
        assert_remaining(&s, &onward, &[removed]);
        s = reopen(&s, &dir.path().join("onward.flowforge"));
        check(&s, &onward, &want);
        assert_eq!(state(&s, &sc(&s, 9)), source_before);
    }
}
#[test]
fn selected_source_removal_selects_first_remaining_same_dye_and_keeps_residual() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id, _) = initial(dir.path());
    let want = expected(&sample(&s, &id).original, &[7], true);
    let ops = operations(&s, &[7]);
    lifecycle(
        &mut s,
        &id,
        ops,
        &want,
        &dir.path().join("fallback.flowforge"),
    );
    assert_remaining(&s, &id, &[7]);
    let n = native(&s, &id);
    assert_eq!(
        n["setup_inventory"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["identity"]["sample_id"] == sc(&s, 11))
            .unwrap()["selected"],
        true
    );
    assert_vacant(&s, &id, &[]);
}
#[test]
fn last_ordinary_source_keeps_declaration_but_removes_numeric_axis() {
    for (removed, dye) in [(vec![8], "Y"), (vec![11, 7], "X")] {
        let dir = tempfile::tempdir().unwrap();
        let (mut s, id, _) = initial(dir.path());
        let want = expected(&sample(&s, &id).original, &removed, true);
        let ops = operations(&s, &removed);
        lifecycle(
            &mut s,
            &id,
            ops,
            &want,
            &dir.path().join("vacant.flowforge"),
        );
        assert_remaining(&s, &id, &removed);
        assert_vacant(&s, &id, &[dye]);
        let row = state(&s, &id);
        for suffix in ["-H", "-A"] {
            assert!(row["native_residual_snapshot"]["native_parameter_order"]
                .as_array()
                .unwrap()
                .contains(&json!(format!("{dye}{suffix}"))));
            assert!(!row["native_residual_snapshot"]["residual"]["source_names"]
                .as_array()
                .unwrap()
                .contains(&json!(format!("{dye}{suffix}"))));
        }
    }
}
#[test]
fn removing_all_ordinary_dyes_retains_only_af_numerics_and_vacant_declarations() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id, _) = initial(dir.path());
    let removed = [7, 11, 8];
    let ops = operations(&s, &removed);
    let want = expected(&sample(&s, &id).original, &removed, true);
    lifecycle(
        &mut s,
        &id,
        ops,
        &want,
        &dir.path().join("only-af.flowforge"),
    );
    assert_remaining(&s, &id, &removed);
    assert_vacant(&s, &id, &["X", "Y"]);
}
#[test]
fn active_unstained_removal_clears_active_owner_and_af_without_fallback() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id, _) = initial(dir.path());
    let want = expected(&sample(&s, &id).original, &[9], true);
    let ops = operations(&s, &[9]);
    lifecycle(
        &mut s,
        &id,
        ops,
        &want,
        &dir.path().join("no-active.flowforge"),
    );
    assert_remaining(&s, &id, &[9]);
    assert_af_removed(&s, &id);
    assert_vacant(&s, &id, &[]);
    let row = state(&s, &id);
    assert!(row["compensation_palette"]["active_owner"].is_null());
    assert!(native(&s, &id)["accepted_template"]["active_unstained_owner"].is_null());
    assert!(row["compensation_palette"]["frozen"]["sources"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["name"] != "AF-H" && r["name"] != "AF-A"));
}
#[test]
fn empty_inventory_clears_gains_keeps_template_qc_and_raw_layout() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id, bytes) = initial(dir.path());
    // Raw local SC7/8 QC is not the accepted aggregate frame. Native load
    // on a raw-null-QC owner leaves aggregate QC null; prove that premise
    // before Remove instead of using a local donor as the template oracle.
    let owner = serde_json::to_value(&s.spectral_specimens[0].config.native_projection).unwrap();
    let opening = native(&s, &id);
    for pulse in ["height", "area"] {
        assert_eq!(
            owner["owner_reference"][pulse]["channel_parameter_qc_gain_coefficients"],
            json!({"status":"null"})
        );
        for raw in opening["sources"].as_array().unwrap() {
            assert_eq!(
                raw["reference"][pulse]["channel_parameter_qc_gain_coefficients"],
                json!({"status":"null"})
            );
        }
    }
    let ops = operations(&s, &[10, 9, 11, 7, 8]);
    lifecycle(
        &mut s,
        &id,
        ops,
        &json!({}),
        &dir.path().join("empty.flowforge"),
    );
    assert_remaining(&s, &id, &[10, 9, 11, 7, 8]);
    assert_af_removed(&s, &id);
    assert_vacant(&s, &id, &["X", "Y"]);
    let n = native(&s, &id);
    let cal = &n["accepted_template"]["calibration"];
    assert_eq!(
        cal["linear_gain"],
        json!({"status":"decoded","value":false})
    );
    assert_eq!(
        cal["origin_gain_custom"],
        json!({"status":"decoded","value":false})
    );
    assert_eq!(cal["origin_channel_gains"], json!({"status":"null"}));
    assert_eq!(cal["channel_gains"], json!({"status":"null"}));
    for pulse in ["height", "area"] {
        assert_eq!(
            n["accepted_template"][pulse]["channel_parameter_qc_gain_coefficients"],
            json!({"status":"null"})
        );
    }
    assert!(
        state(&s, &id)["native_residual_snapshot"]["residual"]["source_names"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    for (pulse, suffix) in [("height", "H"), ("area", "A")] {
        assert_eq!(
            n["accepted_template"][pulse]["channels"],
            json!(["BL1", "BL2", "BL3"])
        );
        assert_eq!(
            n["accepted_template"][pulse]["channel_parameters"],
            json!([
                format!("BL1-{suffix}"),
                format!("BL2-{suffix}"),
                format!("BL3-{suffix}")
            ])
        );
    }
    s.import_fcs("Onward empty inventory", &bytes).unwrap();
    let onward = s.active_id.clone().unwrap();
    copy(&mut s, &id, &onward);
    check(&s, &onward, &json!({}));
    assert_remaining(&s, &onward, &[10, 9, 11, 7, 8]);
    reopen(&s, &dir.path().join("onward-empty.flowforge"));
}
#[test]
fn invalid_or_repeated_identity_rejects_atomically_and_preserves_last_successful_draft() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id, _) = initial(dir.path());
    let before = s.export_project().unwrap();
    let raw = words(&s);
    let valid = operations(&s, &[11]);
    let successful = dispatch(&mut s, &id, valid.clone(), false).unwrap();
    for ops in [
        json!([{"kind":"remove_source","identity":{"kind":"control","sample_id":"missing"}}]),
        operations(&s, &[11, 11]),
    ] {
        for apply in [false, true] {
            assert!(dispatch(&mut s, &id, ops.clone(), apply).is_err());
            assert_eq!(s.export_project().unwrap(), before);
            assert_eq!(words(&s), raw);
        }
    }
    let repeated = dispatch(&mut s, &id, valid, false).unwrap();
    assert_eq!(repeated, successful);
}
#[test]
fn prepares_independent_remove_browser_oracles() {
    let dir = tempfile::tempdir().unwrap();
    let (s, id, bytes) = initial(dir.path());
    let raw = &sample(&s, &id).original;
    check(&s, &id, &expected(raw, &[], false));
    if let Some(folder) = std::env::var_os("FLOWFORGE_SOURCE_REMOVE_PREP") {
        let folder = PathBuf::from(folder);
        std::fs::create_dir_all(&folder).unwrap();
        WorkspaceFiles::default()
            .save(&s, &folder.join("before-remove.flowforge"))
            .unwrap();
        std::fs::write(folder.join("onward-null-qc.fcs"), bytes).unwrap();
        let donors: BTreeMap<_, _> = [7, 8, 9, 10, 11]
            .into_iter()
            .map(|n| (format!("sc{n}"), sc(&s, n)))
            .collect();
        let value = json!({"recipient_id":id,"source_id":sc(&s,9),"donors":donors,"accepted":expected(raw,&[],false),
            "remove_sc10":expected(raw,&[10],true),"remove_sc11":expected(raw,&[11],true),"remove_sc7":expected(raw,&[7],true),
            "remove_sc8":expected(raw,&[8],true),"remove_sc9":expected(raw,&[9],true),"remove_x":expected(raw,&[11,7],true),
            "remove_dyes":expected(raw,&[7,11,8],true),"empty":{},
            "remove_sequences":{"remove_x":[11,7],"remove_dyes":[7,11,8],"empty":[10,9,11,7,8]},
            "limits":["Independent synthetic source fixture and closed-form numerical expectations; no original Windows runtime validation"]});
        std::fs::write(
            folder.join("oracle.json"),
            serde_json::to_vec_pretty(&value).unwrap(),
        )
        .unwrap();
    }
}

#[test]
fn same_open_remove_preserves_master_order_but_fresh_open_resorts_dye_groups() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id, _) = initial_fixture(
        dir.path(),
        "fixtures/ncf-copied-source-remove/same-open-order.ncf",
    );
    let raw = sample(&s, &id).original.clone();
    let ops = operations(&s, &[11, 10]);
    let expected = expected_with_qc(&raw, &[11, 10], true, true, false);
    lifecycle(
        &mut s,
        &id,
        ops,
        &expected,
        &dir.path().join("first.flowforge"),
    );
    assert_remaining(&s, &id, &[11, 10]);
    qc(&s, &id, "area", [4., 3., 2.]);
    let mut opened = reopen(&s, &dir.path().join("fresh.flowforge"));
    let ops = operations(&opened, &[9]);
    let want = expected_with_qc(&raw, &[11, 10, 9], true, true, true);
    lifecycle(
        &mut opened,
        &id,
        ops,
        &want,
        &dir.path().join("second.flowforge"),
    );
    qc(&opened, &id, "area", [23., 29., 31.]);
    let rows = native(&opened, &id)["setup_inventory"]
        .as_array()
        .unwrap()
        .clone();
    let order: Vec<_> = rows
        .iter()
        .map(|r| r["identity"]["sample_id"].as_str().unwrap())
        .collect();
    assert_eq!(order, vec![sc(&opened, 8), sc(&opened, 7)]);
}
#[test]
fn schema64_and_v4_template_vacancy_corruption_reject_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id, _) = initial(dir.path());
    let ops = operations(&s, &[8]);
    dispatch(&mut s, &id, ops, true).unwrap();
    let project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(project["version"], 69);
    let i = project["session"]["samples"]
        .as_array()
        .unwrap()
        .iter()
        .position(|r| r["id"] == id)
        .unwrap();
    let reject = |v: Value| {
        let mut target = Session::default();
        let before = target.export_project().unwrap();
        let error = target.import_project(&v.to_string()).unwrap_err();
        assert_eq!(target.export_project().unwrap(), before);
        error
    };
    let mut downgrade = spectral_schema::historical(&project, 64);
    downgrade["version"] = json!(63);
    let error = reject(downgrade);
    assert!(error.contains("version 64"), "{error}");
    let mut missing = project.clone();
    missing["session"]["samples"][i]["compensation_palette"]["frozen"]["native_calibration"]
        ["accepted_template"] = Value::Null;
    reject(missing);
    let mut bad_channels = project.clone();
    bad_channels["session"]["samples"][i]["compensation_palette"]["frozen"]["native_calibration"]
        ["accepted_template"]["height"]["channels"] = json!(["unsupported"]);
    reject(bad_channels);
    let mut bad_vacancy = project.clone();
    bad_vacancy["session"]["samples"][i]["compensation_palette"]["frozen"]["native_calibration"]
        ["vacant_sources"] = json!(["X-H"]);
    reject(bad_vacancy);
}

#[test]
fn empty_after_reopened_source_apply_keeps_nonnull_opening_aggregate_qc() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id, _) = initial(dir.path());
    let ops = operations(&s, &[10]);
    dispatch(&mut s, &id, ops, true).unwrap();
    check(&s, &id, &expected(&sample(&s, &id).original, &[10], true));
    // With SC10 gone, SC7 supplies H and unselected SC11 supplies A.
    // These constants come from authored inputs, not the product template.
    qc(&s, &id, "height", [2., 3., 4.]);
    qc(&s, &id, "area", [13., 17., 19.]);
    let mut opened = reopen(&s, &dir.path().join("nonnull-opening.flowforge"));
    let ops = operations(&opened, &[11, 7, 8, 9]);
    lifecycle(
        &mut opened,
        &id,
        ops,
        &json!({}),
        &dir.path().join("nonnull-empty.flowforge"),
    );
    qc(&opened, &id, "height", [2., 3., 4.]);
    qc(&opened, &id, "area", [13., 17., 19.]);
    assert_remaining(&opened, &id, &[10, 9, 11, 7, 8]);
    assert_vacant(&opened, &id, &["X", "Y"]);
    let n = native(&opened, &id);
    assert_eq!(
        n["accepted_template"]["calibration"]["channel_gains"],
        json!({"status":"null"})
    );
    assert!(
        state(&opened, &id)["native_residual_snapshot"]["residual"]["source_names"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn mixed_outputs_and_remove_preserve_inactive_owner_in_either_operation_order() {
    for outputs_first in [true, false] {
        let dir = tempfile::tempdir().unwrap();
        let (mut s, id, _) = initial(dir.path());
        let output = json!({"kind":"outputs","active_owner":null,"disabled_sources":[]});
        let removal = operations(&s, &[10])[0].clone();
        let ops = if outputs_first {
            json!([output, removal])
        } else {
            json!([removal, output])
        };
        // Removing unselected SC10 sets the common H QC to SC7. Setting no
        // active owner disables AF output while retaining SC9 in the inventory.
        let want = expected(&sample(&s, &id).original, &[10, 9], true);
        lifecycle(&mut s, &id, ops, &want, &dir.path().join("mixed.flowforge"));
        assert_remaining(&s, &id, &[10]);
        assert!(state(&s, &id)["compensation_palette"]["active_owner"].is_null());
        assert!(native(&s, &id)["accepted_template"]["active_unstained_owner"].is_null());
        assert_vacant(&s, &id, &[]);
    }
}

#[test]
fn detached_library_group_removal_uses_group_identity_without_mutating_catalog_or_donors() {
    let dir = tempfile::tempdir().unwrap();
    let (seed, id, _) = initial(dir.path());
    let donor = sc(&seed, 11);
    let mut authored: Value = serde_json::from_str(&seed.export_project().unwrap()).unwrap();
    let target = authored["session"]["samples"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|s| s["id"] == id)
        .unwrap();
    let frozen = &mut target["compensation_palette"]["frozen"];
    // Explicitly author a detached library snapshot with the same independent
    // raw spectra/QC as SC11. This is not a claim that SC11 came from a vendor
    // library. Both pulse setup identities share one native library group.
    let group = "authored-detached-library-X";
    let origins = json!([
        {"kind":"library","setup_id":"authored-library-X-H"},
        {"kind":"library","setup_id":"authored-library-X-A"}
    ]);
    let row = frozen["native_calibration"]["setup_inventory"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|r| r["identity"]["sample_id"] == donor)
        .unwrap();
    assert_eq!(row["selected"], false);
    row["identity"] = json!({"kind":"library","group_id":group});
    row["origins"] = origins;
    fn replace_origins(setup: &mut Value, donor: &str) {
        let mut changed = 0;
        for source in setup["sources"].as_array_mut().unwrap() {
            let suffix = if source["name"].as_str().unwrap().ends_with("-H") {
                "H"
            } else {
                "A"
            };
            for option in source["options"].as_array_mut().unwrap() {
                if option["origin"] == json!({"kind":"control","sample_id":donor}) {
                    option["origin"] =
                        json!({"kind":"library","setup_id":format!("authored-library-X-{suffix}")});
                    changed += 1;
                }
            }
        }
        assert_eq!(changed, 2, "both independent pulse origins must change");
    }
    replace_origins(frozen, &donor);
    replace_origins(
        &mut frozen["native_calibration"]["alternative_setup"],
        &donor,
    );
    // All authored state goes through the public project loader and full native
    // cache/model validation before any operation; no mutation after import.
    let mut s = Session::default();
    s.import_project(&authored.to_string()).unwrap();
    s = reopen(&s, &dir.path().join("authored-library.flowforge"));
    let before: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let donors_before: Vec<_> = before["session"]["samples"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["id"] != id)
        .cloned()
        .collect();
    let oracle = expected(&sample(&s, &id).original, &[11], true);
    lifecycle(
        &mut s,
        &id,
        json!([{"kind":"remove_source","identity":{"kind":"library","group_id":group}}]),
        &oracle,
        &dir.path().join("removed-library.flowforge"),
    );
    assert_remaining(&s, &id, &[11]);
    let after: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(
        after["session"]["spectral_library"],
        before["session"]["spectral_library"]
    );
    assert_eq!(
        after["session"]["spectral_specimens"],
        before["session"]["spectral_specimens"]
    );
    let donors_after: Vec<_> = after["session"]["samples"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["id"] != id)
        .cloned()
        .collect();
    assert_eq!(donors_after, donors_before);
}

fn assert_af_removed(s: &Session, id: &str) {
    let sample = sample(s, id);
    for name in ["AF-H", "AF-A"] {
        assert!(
            !sample
                .declared_spectral_channels
                .iter()
                .any(|c| c.name == name),
            "deleted AF must not remain declared"
        );
        assert!(
            !sample.data().channels.iter().any(|c| c.name == name),
            "deleted AF must not survive as an unavailable working channel"
        );
    }
}
fn add_axis_gate(s: &mut Session, id: &str, axis: &str) {
    s.dispatch("select_sample", json!({"id":id})).unwrap();
    let sample = sample(s, id);
    let mut settings = sample.settings.clone();
    settings.x = sample
        .data()
        .channels
        .iter()
        .position(|c| c.name == axis)
        .unwrap();
    settings.y = sample
        .data()
        .channels
        .iter()
        .position(|c| c.name == "BL1-H")
        .unwrap();
    s.dispatch("plot", serde_json::to_value(settings).unwrap())
        .unwrap();
    let view = s.dispatch("add_gate", json!({"name":"source-dependent gate","parent_id":null,"shape":{"type":"rectangle","x_min":-1e10,"x_max":1e10,"y_min":-1e10,"y_max":1e10}})).unwrap();
    assert!(view["gates"][0]["count"].as_u64().unwrap() > 0);
}
#[test]
fn af_gate_dependency_rejects_remove_atomically_under_current_engine_policy() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id, _) = initial(dir.path());
    add_axis_gate(&mut s, &id, "AF-H");
    let before = s.export_project().unwrap();
    let raw = words(&s);
    let ops = operations(&s, &[9]);
    // Reference preview is a detached draft and does not commit/remap gates.
    dispatch(&mut s, &id, ops.clone(), false).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    let error =
        dispatch(&mut s, &id, ops, true).expect_err("Apply must protect the AF gate dependency");
    assert!(error.contains("source-dependent gate"), "{error}");
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(words(&s), raw);
    // This records FlowForge's existing dependency protection. It is not an
    // assertion of native plot/gate behavior when a referenced AF axis vanishes.
    reopen(&s, &dir.path().join("gate-rejection.flowforge"));
}
#[test]
fn ordinary_vacant_gate_keeps_its_declared_axis_and_becomes_unavailable() {
    let dir = tempfile::tempdir().unwrap();
    let (mut s, id, _) = initial(dir.path());
    add_axis_gate(&mut s, &id, "Y-H");
    let ops = operations(&s, &[8]);
    let want = expected(&sample(&s, &id).original, &[8], true);
    lifecycle(
        &mut s,
        &id,
        ops,
        &want,
        &dir.path().join("vacant-gate.flowforge"),
    );
    assert_vacant(&s, &id, &["Y"]);
    assert_eq!(sample(&s, &id).gates.len(), 1);
    let view = s.view().unwrap();
    assert_eq!(view["gates"][0]["available"], false);
    assert!(view["gates"][0]["count"].is_null());
    assert!(view["gates"][0]["unavailable_reason"].is_string());
    assert!(sample(&s, &id).masks().unwrap()[0].as_slice().is_err());
    let gate = sample(&s, &id).gates[0].geometry().unwrap();
    assert_eq!(sample(&s, &id).data().channels[gate.x].name, "Y-H");
}
