//! Independent synthetic AF/unstained restoration and residual-dialog tests.
//! Manifest arithmetic comes from Python normal equations, never the product
//! solver. Static contracts and synthetic data are not Windows-runtime parity.
#[path = "support/spectral_schema.rs"]
mod spectral_schema;
use flow_core::{
    compensation::CompensationState,
    session::{Sample, Session},
};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-live-af")
}
fn manifest() -> Value {
    serde_json::from_slice(&std::fs::read(fixtures().join("manifest.json")).unwrap()).unwrap()
}
fn sample(s: &Session, sc: i64) -> &Sample {
    s.samples
        .iter()
        .find(|sample| {
            serde_json::from_str::<Value>(&sample.original.metadata[ncf_workspace::METADATA_KEY])
                .unwrap()["sc_id"]
                == sc
        })
        .unwrap()
}
fn raw(s: &Session) -> Vec<u32> {
    s.samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
        .collect()
}
fn imported(name: &str, dir: &Path) -> Session {
    let source = fixtures().join(name);
    let before = std::fs::read(&source).unwrap();
    let dest = dir.join("initial.flowforge");
    let report = ncf_workspace::import_live_spectral(&source, &dest)
        .unwrap_or_else(|e| panic!("{name}: {e}"));
    let report = serde_json::to_value(report).unwrap();
    assert_eq!(
        report["spectral_restoration"]["owners"][0]["status"], "restored",
        "{name}: {report}"
    );
    assert_eq!(std::fs::read(source).unwrap(), before);
    Project::open(&dest, false)
        .unwrap()
        .load_workspace(None)
        .unwrap()
        .0
}
fn close(actual: f64, expected: f64) {
    assert!(
        actual.is_finite() && (actual - expected).abs() <= 3e-5 + 3e-6 * expected.abs(),
        "{actual} != {expected}"
    );
}
fn outputs(sample: &Sample, expected: &Value, edits: &[(&str, &str, f64)]) {
    let columns = expected["streams"][0]["columns"].as_array().unwrap();
    for column in columns {
        let name = column["name"].as_str().unwrap();
        let index = sample
            .data()
            .channels
            .iter()
            .position(|c| c.name == name)
            .unwrap();
        for (event, value) in column["f64_values"].as_array().unwrap().iter().enumerate() {
            let mut expected = value.as_f64().unwrap();
            for &(source, receiver, coefficient) in edits {
                if name == receiver {
                    let donor = columns.iter().find(|c| c["name"] == source).unwrap();
                    expected -= coefficient * donor["f64_values"][event].as_f64().unwrap();
                }
            }
            close(f64::from(sample.data().columns[index][event]), expected);
        }
    }
}
fn residual(model: &CompensationState, source: &str, receiver: &str) -> f64 {
    let names = model.source_channels.as_ref().unwrap();
    let i = names.iter().position(|n| n.name == receiver).unwrap();
    let j = names.iter().position(|n| n.name == source).unwrap();
    model
        .residual_matrix
        .as_ref()
        .map_or(if i == j { 1. } else { 0. }, |m| m[i][j])
}
fn request(s: &Session, sc: Option<i64>, actions: Value) -> Value {
    let scope = sc.map_or_else(
        || json!({"kind":"specimen"}),
        |sc| json!({"kind":"control","sample_id":sample(s,sc).id}),
    );
    json!({"id":s.spectral_specimens[0].id,"expected_config":s.spectral_specimens[0].config,"scope":scope,"actions":actions})
}
fn apply(s: &mut Session, sc: Option<i64>, actions: Value) -> Value {
    let before = s.export_project().unwrap();
    let bits = raw(s);
    let count = s.compensation_history.len();
    let mut request = request(s, sc, actions);
    let preview = s
        .dispatch("preview_native_source_dialog", request.clone())
        .unwrap();
    assert!(s.export_project().unwrap() == before);
    assert_eq!(raw(s), bits);
    assert_eq!(s.compensation_history.len(), count);
    request["base"] = preview["base"].clone();
    s.dispatch("apply_native_source_dialog", request).unwrap();
    assert_eq!(raw(s), bits);
    preview
}
fn roundtrip(s: &mut Session, before: &str, dir: &Path) {
    let after = s.export_project().unwrap();
    let bits = raw(s);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == before, "Undo differs");
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == after, "Redo differs");
    let path = dir.join("edited.flowforge");
    WorkspaceFiles::default().save(s, &path).unwrap();
    let mut reopened = Session::default();
    WorkspaceFiles::default()
        .open(&mut reopened, &path)
        .unwrap();
    assert!(
        reopened.export_project().unwrap() == after,
        "Native reopen differs"
    );
    assert_eq!(raw(&reopened), bits);
    *s = reopened;
}

#[test]
fn acquired_af_archives_restore_exact_positive_ownership_background_and_independent_events() {
    for (name, case) in manifest()["fixtures"].as_object().unwrap() {
        if case["expected_status"] == "snapshot_only" {
            continue;
        }
        let dir = tempfile::tempdir().unwrap();
        let s = imported(name, dir.path());
        let cfg = &s.spectral_specimens[0].config;
        let profile =
            serde_json::to_value(&cfg.native_projection.as_ref().unwrap().af_profile).unwrap();
        assert_eq!(
            profile["spectral_background_enabled"],
            case["background_enabled"]
        );
        for expected in case["unstained"].as_array().unwrap() {
            let id = &sample(&s, expected["sc_id"].as_i64().unwrap()).id;
            let row = profile["unstained_controls"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["sample_id"] == *id)
                .unwrap();
            assert_eq!(row["name"], expected["name"]);
            assert_eq!(row["selected"], expected["selected"]);
            assert_eq!(row["af_sources"], expected["af_sources"]);
        }
        for expected in case["af_bindings"].as_array().unwrap() {
            let binding = profile["bindings"]
                .as_array()
                .unwrap()
                .iter()
                .find(|b| b["dye"] == expected["dye"])
                .unwrap();
            assert_eq!(binding["positive_sample_id"], sample(&s, 9).id);
            assert_eq!(binding["positive_gate_name"], "All");
            assert_eq!(binding["sources"], expected["sources"]);
            if expected["negative_sc_id"] == 10 {
                assert_eq!(binding["negative_sample_id"], sample(&s, 10).id);
                assert_eq!(binding["negative_gate_name"], "All");
            } else {
                assert!(binding["negative_sample_id"].is_null());
            }
        }
        for (sc, expected) in case["samples"].as_object().unwrap() {
            let actual = sample(&s, sc.parse().unwrap());
            let member = cfg
                .members
                .iter()
                .find(|m| m.sample_id == actual.id)
                .unwrap();
            let mut owned = member.own_sources.clone();
            owned.sort();
            let mut wanted: Vec<String> =
                serde_json::from_value(case["expected_owned_sources"][sc].clone()).unwrap();
            wanted.sort();
            assert_eq!(owned, wanted);
            outputs(actual, &expected["expected_residual"], &[]);
            let model = actual.compensation_state.as_ref().unwrap();
            let names: Vec<_> = model
                .source_channels
                .as_ref()
                .unwrap()
                .iter()
                .map(|c| c.name.as_str())
                .collect();
            let expected_names: Vec<_> = expected["expected_live_source_names"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap())
                .collect();
            assert_eq!(names, expected_names);
            let expected_background: Vec<f64> = ["height", "area"]
                .into_iter()
                .flat_map(|pulse| {
                    expected["expected_spectral"][pulse]["background"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(|v| v.as_f64().unwrap())
                })
                .collect();
            if expected_background.is_empty() {
                assert!(model
                    .spectral_background
                    .as_ref()
                    .is_none_or(|b| b.detector_values.iter().all(|v| *v == 0.)));
            } else {
                assert_eq!(
                    model.spectral_background.as_ref().unwrap().detector_values,
                    expected_background
                );
                let expected_addback: Vec<f64> = ["height", "area"]
                    .into_iter()
                    .flat_map(|pulse| {
                        expected["expected_spectral"][pulse]["output_addback"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|v| v.as_f64().unwrap())
                    })
                    .collect();
                assert_eq!(
                    model
                        .spectral_background
                        .as_ref()
                        .unwrap()
                        .output_addback("ls", names.len())
                        .unwrap(),
                    expected_addback
                );
            }
        }
        assert!(
            cfg.members
                .iter()
                .find(|m| m.sample_id == sample(&s, 10).id)
                .unwrap()
                .own_sources
                .is_empty(),
            "Negative AF population must not acquire positive ownership"
        );
        let encoded: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
        assert_eq!(encoded["version"], 69);
        let before = s.export_project().unwrap();
        let mut incompatible = spectral_schema::historical(&encoded, 60);
        incompatible["version"] = json!(59);
        let mut untouched = s.clone();
        let error = untouched
            .import_project(&incompatible.to_string())
            .unwrap_err();
        assert!(error.contains("version 60"), "{error}");
        assert!(untouched.export_project().unwrap() == before);
    }
}

#[test]
fn group_multi_af_residual_edit_owns_all_positive_tags_and_preserves_manual_state() {
    for name in ["multi-af-enabled.ncf", "multi-af-manual.ncf"] {
        let dir = tempfile::tempdir().unwrap();
        let mut s = imported(name, dir.path());
        let expected = manifest()["fixtures"][name].clone();
        let before = s.export_project().unwrap();
        let flags: Vec<_> = s
            .samples
            .iter()
            .map(|s| {
                s.spectral_control
                    .as_ref()
                    .map(|c| (c.manual_unmix_required, c.needs_update))
            })
            .collect();
        apply(
            &mut s,
            None,
            json!([{"kind":"cell","source":"AF1-H","receiver":"X-H","coefficient":0.23},
                {"kind":"cell","source":"AF2-A","receiver":"X-A","coefficient":0.19}]),
        );
        for sc in [7, 9, 10] {
            outputs(
                sample(&s, sc),
                &expected["samples"][sc.to_string()]["expected_residual"],
                &[("AF1-H", "X-H", 0.23), ("AF2-A", "X-A", 0.19)],
            );
            close(
                residual(
                    sample(&s, sc).compensation_state.as_ref().unwrap(),
                    "AF1-H",
                    "X-H",
                ),
                0.23,
            );
        }
        let donor = sample(&s, 9).spectral_control.as_ref().unwrap();
        close(donor.residual_columns["AF1-H"]["X-H"], 0.23);
        close(donor.residual_columns["AF2-A"]["X-A"], 0.19);
        assert!(!donor.residual_columns.contains_key("X-H"));
        assert!(sample(&s, 10)
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns
            .is_empty());
        assert_eq!(
            s.samples
                .iter()
                .map(|s| s
                    .spectral_control
                    .as_ref()
                    .map(|c| (c.manual_unmix_required, c.needs_update)))
                .collect::<Vec<_>>(),
            flags
        );
        roundtrip(&mut s, &before, dir.path());
    }
}

#[test]
fn individual_af_publication_distinguishes_selected_and_unselected_unstained_source() {
    for (name, selected) in [
        ("single-af-enabled.ncf", true),
        ("single-af-unselected.ncf", false),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let mut s = imported(name, dir.path());
        let expected = manifest()["fixtures"][name].clone();
        let before = s.export_project().unwrap();
        let p = apply(
            &mut s,
            Some(9),
            json!([{"kind":"cell","source":"AF-H","receiver":"X-H","coefficient":0.23}]),
        );
        assert_eq!(p["residual"]["self_owned"], true);
        outputs(
            sample(&s, 9),
            &expected["samples"]["9"]["expected_residual"],
            if selected {
                &[("AF-H", "X-H", 0.23)]
            } else {
                &[]
            },
        );
        outputs(
            sample(&s, 7),
            &expected["samples"]["7"]["expected_residual"],
            if selected {
                &[("AF-H", "X-H", 0.23)]
            } else {
                &[]
            },
        );
        close(
            sample(&s, 9)
                .spectral_control
                .as_ref()
                .unwrap()
                .residual_columns["AF-H"]["X-H"],
            0.23,
        );
        roundtrip(&mut s, &before, dir.path());
    }
}

#[test]
fn pure_background_has_no_owned_residual_columns_or_ordinary_self_picker() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("single-af-enabled.ncf", dir.path());
    let before = s.export_project().unwrap();
    let bits = raw(&s);
    let req = request(&s, Some(10), json!([]));
    let preview = s.dispatch("preview_native_source_dialog", req).unwrap();
    assert_eq!(preview["residual"]["editable_sources"], json!([]));
    for actions in [
        json!([{"kind":"cell","source":"AF-H","receiver":"X-H","coefficient":0.23}]),
        json!([{"kind":"self","sample_id":sample(&s,10).id,"selection":{"kind":"control","sample_id":sample(&s,9).id}}]),
        json!([{"kind":"main","selection":{"kind":"control","sample_id":sample(&s,9).id},"checked":false}]),
    ] {
        let req = request(&s, Some(10), actions);
        assert!(s.dispatch("preview_native_source_dialog", req).is_err());
        assert!(s.export_project().unwrap() == before);
        assert_eq!(raw(&s), bits);
    }
}

#[test]
fn ordinary_dye_source_change_preserves_af_ownership_and_background_numerics() {
    for name in [
        "single-af-alternate-dye.ncf",
        "single-af-disabled-alternate-dye.ncf",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let mut s = imported(name, dir.path());
        let case = manifest()["fixtures"][name].clone();
        let before = s.export_project().unwrap();
        let target = sample(&s, 11).id.clone();
        let profile = s.spectral_specimens[0]
            .config
            .native_projection
            .as_ref()
            .unwrap()
            .af_profile
            .clone();
        apply(
            &mut s,
            None,
            json!([{"kind":"main","selection":{"kind":"control","sample_id":target},"checked":true}]),
        );
        assert_eq!(
            s.spectral_specimens[0]
                .config
                .native_projection
                .as_ref()
                .unwrap()
                .af_profile,
            profile
        );
        for sc in [7, 8, 9, 10, 11] {
            outputs(
                sample(&s, sc),
                &case["post_select_alternate_x"]["samples"][sc.to_string()]["expected_residual"],
                &[],
            );
        }
        roundtrip(&mut s, &before, dir.path());
    }
}

#[test]
fn saved_background_survives_generation_flag_and_signed_values_during_residual_apply() {
    for name in [
        "single-af-disabled-background-flag-off.ncf",
        "single-af-disabled-signed-background.ncf",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let mut s = imported(name, dir.path());
        let case = manifest()["fixtures"][name].clone();
        let before = s.export_project().unwrap();
        apply(
            &mut s,
            None,
            json!([
                {"kind":"cell","source":"X-H","receiver":"Y-H","coefficient":0.17},
                {"kind":"cell","source":"Y-A","receiver":"X-A","coefficient":0.21}
            ]),
        );
        for sc in [7, 8, 9, 10] {
            outputs(
                sample(&s, sc),
                &case["samples"][sc.to_string()]["expected_residual"],
                &[("X-H", "Y-H", 0.17), ("Y-A", "X-A", 0.21)],
            );
        }
        roundtrip(&mut s, &before, dir.path());
    }
}

#[test]
fn inconsistent_positive_population_rejects_live_ownership_but_preserves_snapshot() {
    for name in ["invalid-af-positive-owner.ncf"] {
        let dir = tempfile::tempdir().unwrap();
        let source = fixtures().join(name);
        let bytes = std::fs::read(&source).unwrap();
        let destination = dir.path().join("snapshot.flowforge");
        let report = serde_json::to_value(
            ncf_workspace::import_live_spectral(&source, &destination).unwrap(),
        )
        .unwrap();
        assert_eq!(
            report["spectral_restoration"]["owners"][0]["status"], "snapshot_only",
            "{report}"
        );
        let s = Project::open(&destination, false)
            .unwrap()
            .load_workspace(None)
            .unwrap()
            .0;
        assert!(s.spectral_specimens.is_empty());
        let case = manifest()["fixtures"][name].clone();
        for sc in [7, 8, 9, 10] {
            outputs(
                sample(&s, sc),
                &case["samples"][sc.to_string()]["expected_residual"],
                &[],
            );
        }
        assert_eq!(std::fs::read(source).unwrap(), bytes);
        let snapshot = s.export_project().unwrap();
        let mut reopened = Session::default();
        reopened.import_project(&snapshot).unwrap();
        assert_eq!(raw(&reopened), raw(&s));
        assert!(reopened.export_project().unwrap() == snapshot);
    }
}

#[test]
fn schema59_rejects_unstained_self_residual_override_and_af_role_relabel_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let baseline = imported("single-af-unselected.ncf", dir.path());
    let original = baseline.export_project().unwrap();
    let bits = raw(&baseline);
    let unstained_id = sample(&baseline, 9).id.clone();
    for tamper in ["residual_override", "af_role"] {
        let mut saved: Value = serde_json::from_str(&original).unwrap();
        let config = &mut saved["session"]["spectral_specimens"][0]["config"];
        match tamper {
            "residual_override" => {
                let member = config["members"]
                    .as_array_mut()
                    .unwrap()
                    .iter_mut()
                    .find(|m| m["sample_id"] == unstained_id)
                    .unwrap();
                member["residual_overrides"] = json!([{
                    "source_name":"AF-H",
                    "selection":{"kind":"control","sample_id":unstained_id}
                }]);
            }
            "af_role" => {
                let source = config["sources"]
                    .as_array_mut()
                    .unwrap()
                    .iter_mut()
                    .find(|s| s["source_name"] == "AF-H")
                    .unwrap();
                source["role"] = json!("dye");
                source["unstained_owner"] = Value::Null;
            }
            _ => unreachable!(),
        }
        let mut configure = config.clone();
        configure["id"] = json!(baseline.spectral_specimens[0].id);
        let mut load = baseline.clone();
        assert!(
            load.import_project(&saved.to_string()).is_err(),
            "Schema 59 admitted {tamper}"
        );
        assert!(load.export_project().unwrap() == original);
        assert_eq!(raw(&load), bits);
        let mut edited = baseline.clone();
        assert!(
            edited
                .dispatch("configure_spectral_specimen", configure)
                .is_err(),
            "Configure admitted {tamper}"
        );
        assert!(edited.export_project().unwrap() == original);
        assert_eq!(raw(&edited), bits);
        assert_eq!(
            edited.compensation_history.len(),
            baseline.compensation_history.len()
        );
    }
}

fn owner_coefficient(s: &Session, source: &str, receiver: &str) -> f64 {
    let residual = s.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap()
        .owner_residual
        .as_ref()
        .unwrap();
    let row = residual
        .source_names
        .iter()
        .position(|n| n == receiver)
        .unwrap();
    let col = residual
        .source_names
        .iter()
        .position(|n| n == source)
        .unwrap();
    residual.matrix[row][col]
}

#[test]
fn partially_disabled_af_retains_accepted_latent_columns_through_individual_and_group_apply() {
    for (name, selected, initial_local) in [
        ("multi-af-partial-disabled.ncf", true, 0.37),
        ("multi-af-partial-disabled-unselected.ncf", false, 0.41),
    ] {
        for target in [Some(9), None] {
            let dir = tempfile::tempdir().unwrap();
            let mut s = imported(name, dir.path());
            let case = manifest()["fixtures"][name].clone();
            let before = s.export_project().unwrap();
            assert!(!sample(&s, 9)
                .compensation_state
                .as_ref()
                .unwrap()
                .source_channels
                .as_ref()
                .unwrap()
                .iter()
                .any(|c| c.name == "AF1-H"));
            close(owner_coefficient(&s, "AF1-H", "X-H"), 0.37);
            close(
                sample(&s, 9)
                    .spectral_control
                    .as_ref()
                    .unwrap()
                    .residual_columns["AF1-H"]["X-H"],
                initial_local,
            );
            let preview = apply(
                &mut s,
                target,
                json!([
                    {"kind":"cell","source":"AF2-H","receiver":"X-H","coefficient":0.23}
                ]),
            );
            let axes = preview["residual"]["source_names"].as_array().unwrap();
            let row = axes.iter().position(|v| v == "X-H").unwrap();
            let col = axes.iter().position(|v| v == "AF1-H").unwrap();
            close(
                preview["residual"]["matrix"][row][col].as_f64().unwrap(),
                0.37,
            );
            close(owner_coefficient(&s, "AF1-H", "X-H"), 0.37);
            // Native individual opening clones the accepted full matrix (.37),
            // never the independent unselected local donor matrix (.41).
            close(
                sample(&s, 9)
                    .spectral_control
                    .as_ref()
                    .unwrap()
                    .residual_columns["AF1-H"]["X-H"],
                0.37,
            );
            close(
                sample(&s, 9)
                    .spectral_control
                    .as_ref()
                    .unwrap()
                    .residual_columns["AF2-H"]["X-H"],
                0.23,
            );
            let published = target.is_none() || selected;
            close(
                owner_coefficient(&s, "AF2-H", "X-H"),
                if published { 0.23 } else { 0. },
            );
            for sc in [7, 9, 10] {
                outputs(
                    sample(&s, sc),
                    &case["samples"][sc.to_string()]["expected_residual"],
                    if published {
                        &[("AF2-H", "X-H", 0.23)]
                    } else {
                        &[]
                    },
                );
            }
            roundtrip(&mut s, &before, dir.path());
            close(owner_coefficient(&s, "AF1-H", "X-H"), 0.37);
            close(
                sample(&s, 9)
                    .spectral_control
                    .as_ref()
                    .unwrap()
                    .residual_columns["AF1-H"]["X-H"],
                0.37,
            );
        }
    }
}

#[test]
fn mode3_square_and_mixed_pulses_use_effective_ls_background_addback() {
    for (name, expected_addback) in [
        ("mode3-square-background.ncf", vec![2., 3., 5., 4., 6., 8.]),
        ("mode3-mixed-background.ncf", vec![2., 3., 0., 0.]),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let mut s = imported(name, dir.path());
        let case = manifest()["fixtures"][name].clone();
        assert_eq!(s.spectral_specimens[0].config.solver.method, "wls_event");
        let before = s.export_project().unwrap();
        for actual in &s.samples {
            let model = actual.compensation_state.as_ref().unwrap();
            assert_eq!(
                model
                    .spectral_background
                    .as_ref()
                    .unwrap()
                    .output_addback("wls_event", expected_addback.len())
                    .unwrap(),
                expected_addback
            );
        }
        assert_eq!(
            case["samples"]["7"]["expected_spectral"]["height"]["effective_method"],
            "LS"
        );
        assert_eq!(
            case["samples"]["7"]["expected_spectral"]["area"]["effective_method"],
            if name.contains("mixed") { "WLS" } else { "LS" }
        );
        apply(
            &mut s,
            None,
            json!([
                {"kind":"cell","source":"X-H","receiver":"Y-H","coefficient":0.17},
                {"kind":"cell","source":"Y-A","receiver":"X-A","coefficient":0.21}
            ]),
        );
        for (sc, expected) in case["samples"].as_object().unwrap() {
            outputs(
                sample(&s, sc.parse().unwrap()),
                &expected["expected_residual"],
                &[("X-H", "Y-H", 0.17), ("Y-A", "X-A", 0.21)],
            );
        }
        roundtrip(&mut s, &before, dir.path());
    }
}

#[test]
fn dye_source_apply_drops_unselected_af_and_uses_material_background_fallback() {
    let name = "single-af-unselected-alternate-dye.ncf";
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported(name, dir.path());
    let case = manifest()["fixtures"][name].clone();
    let before = s.export_project().unwrap();
    let alternate = sample(&s, 11).id.clone();
    apply(
        &mut s,
        None,
        json!([{"kind":"main","selection":{"kind":"control","sample_id":alternate},"checked":true}]),
    );
    let cfg = &s.spectral_specimens[0].config;
    assert!(cfg
        .sources
        .iter()
        .all(|source| !source.source_name.starts_with("AF-")));
    assert!(cfg
        .native_projection
        .as_ref()
        .unwrap()
        .owner_reference
        .active_unstained_owner
        .is_none());
    for sc in [7, 8, 9, 10, 11] {
        let member = cfg
            .members
            .iter()
            .find(|m| m.sample_id == sample(&s, sc).id)
            .unwrap();
        let expected_owner = if [9, 10].contains(&sc) { 9 } else { 10 };
        assert_eq!(
            serde_json::to_value(&member.active_unstained_owner).unwrap(),
            json!({"kind":"sample","sample_id":sample(&s,expected_owner).id})
        );
        outputs(
            sample(&s, sc),
            &case["post_select_alternate_x"]["samples"][sc.to_string()]["expected_residual"],
            &[],
        );
        let bg = &sample(&s, sc)
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background;
        if [9, 10].contains(&sc) {
            assert!(bg
                .as_ref()
                .is_none_or(|b| b.detector_values.iter().all(|v| *v == 0.)));
        } else {
            assert_eq!(
                bg.as_ref().unwrap().detector_values,
                vec![5., 6., 8., 7., 9., 11.]
            );
        }
    }
    roundtrip(&mut s, &before, dir.path());
}

#[test]
fn schema59_rejects_accepted_residual_missing_hidden_owned_af_axis_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let mut session = imported("multi-af-partial-disabled.ncf", dir.path());
    let original = session.export_project().unwrap();
    let bits = raw(&session);
    let history = session.compensation_history.len();
    let target_id = sample(&session, 9).id.clone();
    assert!(!sample(&session, 9)
        .compensation_state
        .as_ref()
        .unwrap()
        .source_channels
        .as_ref()
        .unwrap()
        .iter()
        .any(|c| c.name == "AF1-H"));
    let mut malformed: Value = serde_json::from_str(&original).unwrap();
    let target = malformed["session"]["samples"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|s| s["id"] == target_id)
        .unwrap();
    let full = &mut target["spectral_control"]["native_accepted_residual"];
    let index = full["source_names"]
        .as_array()
        .unwrap()
        .iter()
        .position(|s| s == "AF1-H")
        .unwrap();
    full["source_names"].as_array_mut().unwrap().remove(index);
    let matrix = full["matrix"].as_array_mut().unwrap();
    matrix.remove(index);
    for row in matrix {
        row.as_array_mut().unwrap().remove(index);
    }
    for mask in ["disabled_parameters", "hidden_parameters"] {
        if let Some(names) = full[mask].as_array_mut() {
            names.retain(|n| n != "AF1-H");
        }
    }
    // The remaining square finite matrix is valid numerically and still covers
    // every accepted output. Only the required hidden owned AF axis is missing.
    let error = session.import_project(&malformed.to_string()).unwrap_err();
    assert!(
        error.contains("must cover accepted and owned source axes"),
        "{error}"
    );
    assert!(session.export_project().unwrap() == original);
    assert_eq!(raw(&session), bits);
    assert_eq!(session.compensation_history.len(), history);
}

#[test]
fn formerly_unsupported_visibility_restores_independent_saved_parameter_map() {
    let dir = tempfile::tempdir().unwrap();
    let s = imported("unsupported-af-visibility.ncf", dir.path());
    let case = manifest()["fixtures"]["unsupported-af-visibility.ncf"].clone();
    let saved: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(saved["version"], 69);
    assert_eq!(spectral_schema::historical(&saved, 68)["version"], 68);
    for sc in [7, 8, 9, 10] {
        let actual = sample(&s, sc);
        let control = serde_json::to_value(actual.spectral_control.as_ref().unwrap()).unwrap();
        assert_eq!(
            control["native_parameter_visibility"]["AF-H"],
            json!({"available":true,"skip":false})
        );
        assert!(control["native_accepted_residual"]["hidden_parameters"]
            .as_array()
            .is_some_and(|v| v.contains(&json!("AF-H"))));
        outputs(
            actual,
            &case["samples"][sc.to_string()]["expected_residual"],
            &[],
        );
    }
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert!(reopened.export_project().unwrap() == s.export_project().unwrap());
    assert_eq!(raw(&reopened), raw(&s));
}
