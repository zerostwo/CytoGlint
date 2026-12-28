//! Independent authored flag/mask authorities, never an oracle from the product solver.
#[path = "support/spectral_schema.rs"]
mod spectral_schema;
use flow_core::session::{Sample, Session};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-parameter-visibility")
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
    let bytes = std::fs::read(&source).unwrap();
    let dest = dir.join("initial.flowforge");
    let report =
        serde_json::to_value(ncf_workspace::import_live_spectral(&source, &dest).unwrap()).unwrap();
    assert_eq!(
        report["spectral_restoration"]["owners"][0]["status"], "restored",
        "{name}: {report}"
    );
    assert_eq!(std::fs::read(source).unwrap(), bytes);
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
fn column<'a>(oracle: &'a Value, name: &str) -> &'a Value {
    oracle["streams"][0]["columns"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == name)
        .unwrap()
}
fn values(actual: &Sample, oracle: &Value, name: &str) {
    let index = actual
        .data()
        .channels
        .iter()
        .position(|c| c.name == name)
        .unwrap();
    assert!(
        !actual.data().unavailable_channels.contains_key(&index),
        "{name} unavailable"
    );
    for (i, v) in column(oracle, name)["f64_values"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        close(
            f64::from(actual.data().columns[index][i]),
            v.as_f64().unwrap(),
        );
    }
}
fn control(s: &Session, sc: i64) -> Value {
    serde_json::to_value(sample(s, sc).spectral_control.as_ref().unwrap()).unwrap()
}
fn request(s: &Session, sc: Option<i64>, actions: Value) -> Value {
    let scope = sc.map_or_else(
        || json!({"kind":"specimen"}),
        |sc| json!({"kind":"control","sample_id":sample(s,sc).id}),
    );
    json!({"id":s.spectral_specimens[0].id,"expected_config":s.spectral_specimens[0].config,"scope":scope,"actions":actions})
}
fn preview(s: &mut Session, sc: Option<i64>, actions: Value) -> Value {
    let before = s.export_project().unwrap();
    let bits = raw(s);
    let history = s.compensation_history.len();
    let result = s
        .dispatch("preview_native_source_dialog", request(s, sc, actions))
        .unwrap();
    assert!(s.export_project().unwrap() == before);
    assert_eq!(raw(s), bits);
    assert_eq!(s.compensation_history.len(), history);
    result
}
fn apply(s: &mut Session, sc: Option<i64>, actions: Value) {
    let mut req = request(s, sc, actions.clone());
    req["base"] = preview(s, sc, actions)["base"].clone();
    let bits = raw(s);
    s.dispatch("apply_native_source_dialog", req).unwrap();
    assert_eq!(raw(s), bits);
}
fn contains(v: &Value, name: &str) -> bool {
    v.as_array().is_some_and(|v| v.contains(&json!(name)))
}
fn reopen(s: &Session, dir: &Path) -> Session {
    let path = dir.join("saved.flowforge");
    WorkspaceFiles::default().save(s, &path).unwrap();
    let mut result = Session::default();
    WorkspaceFiles::default().open(&mut result, &path).unwrap();
    assert!(result.export_project().unwrap() == s.export_project().unwrap());
    assert_eq!(raw(&result), raw(s));
    result
}

#[test]
fn saved_mask_and_current_flags_are_independent_numerical_authorities() {
    for name in [
        "saved-hidden-one-way.ncf",
        "parameter-hidden-stale-mask.ncf",
        "skip-only.ncf",
        "missing-defaults.ncf",
        "mixed-recipient-flags.ncf",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let s = imported(name, dir.path());
        let case = &manifest()["fixtures"][name];
        for sc in [7, 8, 9, 10] {
            let state = control(&s, sc);
            assert_eq!(
                state["native_parameter_visibility"],
                case["parameter_maps"][sc.to_string()],
                "{name} SC{sc}"
            );
            let masks = state["native_accepted_residual"]["hidden_parameters"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            assert_eq!(
                masks,
                case["saved_hidden_parameters"].as_array().unwrap().clone(),
                "{name} SC{sc}"
            );
            let expected = &case["samples"][sc.to_string()]["expected_masked_residual"];
            for output in expected["parameters"].as_array().unwrap() {
                values(sample(&s, sc), expected, output.as_str().unwrap());
            }
            // AF remains fitted and suppresses background even when hidden/skipped.
            values(
                sample(&s, sc),
                &case["samples"][sc.to_string()]["expected_raw_unmix"],
                "AF-H",
            );
            assert!(sample(&s, sc)
                .compensation_state
                .as_ref()
                .unwrap()
                .spectral_background
                .is_none());
        }
        let saved: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
        assert_eq!(saved["version"], 69);
        let mut old = spectral_schema::historical(&saved, 60);
        old["version"] = json!(59);
        let mut untouched = s.clone();
        let error = untouched.import_project(&old.to_string()).unwrap_err();
        assert!(error.contains("version 60"), "{error}");
        assert!(untouched.export_project().unwrap() == s.export_project().unwrap());
        reopen(&s, dir.path());
    }
}

#[test]
fn bidirectional_hidden_receiver_has_raw_fit_but_no_native_final_getter() {
    let dir = tempfile::tempdir().unwrap();
    let s = imported("saved-hidden-bidirectional.ncf", dir.path());
    let case = &manifest()["fixtures"]["saved-hidden-bidirectional.ncf"];
    for sc in [7, 8, 9, 10] {
        let sample = sample(&s, sc);
        let model = sample.compensation_state.as_ref().unwrap();
        assert!(model
            .source_channels
            .as_ref()
            .unwrap()
            .iter()
            .any(|c| c.name == "AF-H"));
        assert!(model.spectral_background.is_none());
        let index = sample
            .data()
            .channels
            .iter()
            .position(|c| c.name == "AF-H")
            .unwrap();
        assert!(sample.data().columns[index].is_empty());
        assert!(sample.data().unavailable_channels[&index].contains("residual"));
        for name in ["X-H", "Y-H", "X-A", "Y-A", "AF-A"] {
            values(
                sample,
                &case["samples"][sc.to_string()]["expected_masked_residual"],
                name,
            );
        }
        // Nonzero raw AF is established by the independent reference solve oracle;
        // it cannot be replaced by deleting AF from the model to hide this branch.
        assert!(column(
            &case["samples"][sc.to_string()]["expected_raw_unmix"],
            "AF-H"
        )["f64_values"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v.as_f64().unwrap().abs() > 1.));
    }
    reopen(&s, dir.path());
}

#[test]
fn individual_grid_filters_flags_group_grid_keeps_full_axes_without_view_mutation() {
    for name in [
        "parameter-hidden-stale-mask.ncf",
        "skip-only.ncf",
        "mixed-recipient-flags.ncf",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let mut s = imported(name, dir.path());
        let group = preview(&mut s, None, json!([]));
        assert!(contains(&group["residual"]["visible_source_names"], "AF-H"));
        for sc in [7, 8, 9, 10] {
            let flags = control(&s, sc)["native_parameter_visibility"]["AF-H"].clone();
            let individual = preview(&mut s, Some(sc), json!([]));
            assert_eq!(
                contains(&individual["residual"]["visible_source_names"], "AF-H"),
                flags["available"] == true && flags["skip"] == false
            );
            assert!(contains(&individual["residual"]["source_names"], "AF-H"));
            if sc == 9 && (flags["available"] == false || flags["skip"] == true) {
                let before = s.export_project().unwrap();
                let rejected = s.dispatch(
                    "preview_native_source_dialog",
                    request(
                        &s,
                        Some(9),
                        json!([
                            {"kind":"cell","source":"AF-H","receiver":"X-H","coefficient":0.11}
                        ]),
                    ),
                );
                assert!(
                    rejected.is_err(),
                    "Hidden individual source must not be editable"
                );
                assert!(s.export_project().unwrap() == before);
            }
        }
    }
}

#[test]
fn residual_apply_validates_mask_before_regenerating_availability_and_undo_restores_both() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("parameter-hidden-stale-mask.ncf", dir.path());
    let before = s.export_project().unwrap();
    let case = &manifest()["fixtures"]["parameter-hidden-stale-mask.ncf"];
    apply(
        &mut s,
        None,
        json!([{"kind":"cell","source":"AF-A","receiver":"Y-A","coefficient":0.17}]),
    );
    for sc in [7, 8, 9, 10] {
        let state = control(&s, sc);
        // Current flags regenerate to true after mask validation. The accepted
        // hidden mask still records the pre-publication false value.
        assert_eq!(
            state["native_parameter_visibility"]["AF-H"]["available"],
            true
        );
        assert!(contains(
            &state["native_accepted_residual"]["hidden_parameters"],
            "AF-H"
        ));
        values(
            sample(&s, sc),
            &case["samples"][sc.to_string()]["expected_raw_unmix"],
            "X-H",
        );
        values(
            sample(&s, sc),
            &case["samples"][sc.to_string()]["expected_raw_unmix"],
            "AF-H",
        );
    }
    let after = s.export_project().unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == after);
    reopen(&s, dir.path());
}

#[test]
fn source_apply_regenerates_parameter_flags_and_skip_before_residual_publication() {
    for name in ["parameter-hidden-stale-mask.ncf", "skip-only.ncf"] {
        let dir = tempfile::tempdir().unwrap();
        let mut s = imported(name, dir.path());
        let before = s.export_project().unwrap();
        let own = sample(&s, 7).id.clone();
        // A main event is a source event even if the final selection round-trips.
        apply(
            &mut s,
            None,
            json!([
                {"kind":"main","selection":{"kind":"control","sample_id":own},"checked":false},
                {"kind":"main","selection":{"kind":"control","sample_id":own},"checked":true}
            ]),
        );
        for sc in [7, 8, 9, 10] {
            let state = control(&s, sc);
            assert_eq!(
                state["native_parameter_visibility"]["AF-H"],
                json!({"available":true,"skip":false})
            );
            assert!(!contains(
                &state["native_accepted_residual"]["hidden_parameters"],
                "AF-H"
            ));
        }
        let after = s.export_project().unwrap();
        s.dispatch("undo_compensation", json!({})).unwrap();
        assert!(s.export_project().unwrap() == before);
        s.dispatch("redo_compensation", json!({})).unwrap();
        assert!(s.export_project().unwrap() == after);
        reopen(&s, dir.path());
    }
}

#[test]
fn mask_only_opening_normalization_does_not_turn_restore_into_history() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("parameter-hidden-stale-mask.ncf", dir.path());
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    apply(
        &mut s,
        Some(9),
        json!([{ "kind":"restore", "family":"height" }]),
    );
    assert!(s.export_project().unwrap() == before);
    assert_eq!(s.compensation_history.len(), history);
    apply(
        &mut s,
        None,
        json!([{ "kind":"restore", "family":"height" }]),
    );
    assert!(s.export_project().unwrap() == before);
    assert_eq!(s.compensation_history.len(), history);
}

#[test]
fn hidden_execution_mask_never_overwrites_the_full_dialog_spillover_carrier() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("saved-hidden-one-way.ncf", dir.path());
    for scope in [None, Some(9)] {
        let p = preview(&mut s, scope, json!([]));
        let names = p["residual"]["source_names"].as_array().unwrap();
        let source = names.iter().position(|n| n == "AF-H").unwrap();
        let receiver = names.iter().position(|n| n == "X-H").unwrap();
        close(
            p["residual"]["matrix"][receiver][source].as_f64().unwrap(),
            0.2,
        );
    }
}

#[test]
fn native_load_publication_validates_saved_flags_then_regenerates_available() {
    for name in [
        "load-sync-parameter-hidden-stale-mask.ncf",
        "load-sync-saved-hidden-one-way.ncf",
        "load-sync-background-change.ncf",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let s = imported(name, dir.path());
        let case = &manifest()["fixtures"][name];
        for sc in [7, 8, 9, 10] {
            let state = control(&s, sc);
            assert_eq!(
                state["native_parameter_visibility"]["AF-H"],
                json!({"available":true,"skip":false})
            );
            assert!(contains(
                &state["native_accepted_residual"]["hidden_parameters"],
                "AF-H"
            ));
            values(
                sample(&s, sc),
                &case["samples"][sc.to_string()]["expected_raw_unmix"],
                "X-H",
            );
            values(
                sample(&s, sc),
                &case["samples"][sc.to_string()]["expected_raw_unmix"],
                "AF-H",
            );
        }
        reopen(&s, dir.path());
    }
}

fn by_id<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|sample| sample.id == id).unwrap()
}
fn copy(s: &mut Session, source: &str, target: &str, scope: &str) {
    let bits = raw(s);
    s.dispatch(
        "share_compensation",
        json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":scope}),
    )
    .unwrap();
    assert_eq!(raw(s), bits);
}
fn full_value(state: &Value, source: &str, receiver: &str) -> f64 {
    let full = &state["native_residual_snapshot"]["residual"];
    let names = full["source_names"].as_array().unwrap();
    let i = names.iter().position(|n| n == receiver).unwrap();
    let j = names.iter().position(|n| n == source).unwrap();
    full["matrix"][i][j].as_f64().unwrap()
}

#[test]
fn detached_full_copy_preserves_raw_residual_independently_from_display_palette() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("saved-hidden-one-way.ncf", dir.path());
    let source = sample(&s, 9).id.clone();
    s.add_dataset(sample(&s, 9).original.clone()).unwrap();
    let target = s.active_id.clone().unwrap();
    let before = s.export_project().unwrap();
    copy(&mut s, &source, &target, "all");
    let copied = serde_json::to_value(by_id(&s, &target)).unwrap();
    assert!(by_id(&s, &target).spectral_control.is_none());
    close(full_value(&copied, "AF-H", "X-H"), 0.2);
    close(full_value(&copied, "AF-A", "X-A"), 0.25);
    assert!(!contains(
        &copied["native_residual_snapshot"]["residual"]["hidden_parameters"],
        "AF-H"
    ));
    let case = &manifest()["fixtures"]["saved-hidden-one-way.ncf"]["samples"]["9"];
    for name in ["X-H", "Y-H", "AF-H", "X-A", "Y-A", "AF-A"] {
        values(
            by_id(&s, &target),
            &case["expected_unmasked_residual"],
            name,
        );
    }
    let after = s.export_project().unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == after);
    let mut saved: Value = serde_json::from_str(&after).unwrap();
    let row = saved["session"]["samples"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|r| r["id"] == target)
        .unwrap();
    row["compensation_palette"] = Value::Null;
    let mut no_palette = Session::default();
    no_palette.import_project(&saved.to_string()).unwrap();
    assert!(by_id(&no_palette, &target).compensation_palette.is_none());
    close(
        full_value(
            &serde_json::to_value(by_id(&no_palette, &target)).unwrap(),
            "AF-H",
            "X-H",
        ),
        0.2,
    );
    for name in ["X-H", "AF-H", "X-A"] {
        values(
            by_id(&no_palette, &target),
            &case["expected_unmasked_residual"],
            name,
        );
    }
    reopen(&no_palette, dir.path());
}

#[test]
fn detached_reference_and_residual_copy_keep_the_correct_full_stage() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("saved-hidden-one-way.ncf", dir.path());
    let source = sample(&s, 9).id.clone();
    let alternate = sample(&s, 11).id.clone();
    s.add_dataset(sample(&s, 9).original.clone()).unwrap();
    let target = s.active_id.clone().unwrap();
    copy(&mut s, &source, &target, "all");
    let original = s.export_project().unwrap();
    // Reference-only changes X-H third detector .2→.4 and X-A .25→.45,
    // retaining the target's .2/.25 AF residual columns.
    copy(&mut s, &alternate, &target, "reference");
    let after_ref = s.export_project().unwrap();
    close(
        full_value(
            &serde_json::to_value(by_id(&s, &target)).unwrap(),
            "AF-H",
            "X-H",
        ),
        0.2,
    );
    let case = &manifest()["fixtures"]["saved-hidden-one-way.ncf"]["samples"]["11"];
    for name in ["X-H", "Y-H", "AF-H", "X-A", "Y-A", "AF-A"] {
        values(
            by_id(&s, &target),
            &case["expected_unmasked_residual"],
            name,
        );
    }
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == original);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == after_ref);
    let references = by_id(&s, &target)
        .compensation_state
        .as_ref()
        .unwrap()
        .matrix
        .clone();
    // Residual-only takes full source columns without replacing target references.
    copy(&mut s, &source, &target, "residual");
    assert_eq!(
        by_id(&s, &target)
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix,
        references
    );
    close(
        full_value(
            &serde_json::to_value(by_id(&s, &target)).unwrap(),
            "AF-H",
            "X-H",
        ),
        0.2,
    );
    for name in ["X-H", "AF-H", "X-A"] {
        values(
            by_id(&s, &target),
            &case["expected_unmasked_residual"],
            name,
        );
    }
    reopen(&s, dir.path());
}

#[test]
fn load_sync_refreshes_available_but_preserves_saved_skip() {
    let dir = tempfile::tempdir().unwrap();
    let s = imported("load-sync-skip-only.ncf", dir.path());
    let case = &manifest()["fixtures"]["load-sync-skip-only.ncf"];
    for sc in [7, 8, 9, 10] {
        let state = control(&s, sc);
        assert_eq!(
            state["native_parameter_visibility"]["AF-H"],
            json!({"available":true,"skip":true})
        );
        assert!(!contains(
            &state["native_accepted_residual"]["hidden_parameters"],
            "AF-H"
        ));
        values(
            sample(&s, sc),
            &case["samples"][sc.to_string()]["expected_unmasked_residual"],
            "X-H",
        );
    }
    reopen(&s, dir.path());
}

#[test]
fn main_residual_apply_publishes_selected_af_column_and_preserves_hidden_raw_column() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("saved-hidden-one-way.ncf", dir.path());
    let target = sample(&s, 9).id.clone();
    let before = s.export_project().unwrap();
    let bits = raw(&s);
    let model = sample(&s, 9).compensation_state.as_ref().unwrap();
    let names = model.source_channels.as_ref().unwrap();
    let source = names.iter().position(|n| n.name == "AF-A").unwrap();
    let receiver = names.iter().position(|n| n.name == "Y-A").unwrap();
    let mut matrix = model.residual_matrix.clone().unwrap();
    matrix[receiver][source] = 0.31;
    s.dispatch(
        "apply_residual_edit",
        json!({"sample_id":target,"residual_matrix":matrix}),
    )
    .unwrap();
    assert_eq!(raw(&s), bits);
    let owner = serde_json::to_value(
        s.spectral_specimens[0]
            .config
            .native_projection
            .as_ref()
            .unwrap()
            .owner_residual
            .as_ref()
            .unwrap(),
    )
    .unwrap();
    let owner_names = owner["source_names"].as_array().unwrap();
    let oi = owner_names.iter().position(|n| n == "Y-A").unwrap();
    let oj = owner_names.iter().position(|n| n == "AF-A").unwrap();
    close(owner["matrix"][oi][oj].as_f64().unwrap(), 0.31);
    let case = &manifest()["fixtures"]["saved-hidden-one-way.ncf"];
    for sc in [7, 8, 9, 10, 11] {
        let state = control(&s, sc);
        let full = &state["native_accepted_residual"];
        let names = full["source_names"].as_array().unwrap();
        let i = names.iter().position(|n| n == "X-H").unwrap();
        let j = names.iter().position(|n| n == "AF-H").unwrap();
        close(full["matrix"][i][j].as_f64().unwrap(), 0.2);
        let expected = &case["samples"][sc.to_string()]["expected_raw_unmix"];
        if sc == 11 {
            values(
                sample(&s, sc),
                &case["samples"]["11"]["expected_unmasked_residual"],
                "X-H",
            );
        } else {
            values(sample(&s, sc), expected, "X-H");
        }
        let y = column(expected, "Y-A")["f64_values"].as_array().unwrap();
        let af = column(expected, "AF-A")["f64_values"].as_array().unwrap();
        let index = sample(&s, sc)
            .data()
            .channels
            .iter()
            .position(|c| c.name == "Y-A")
            .unwrap();
        for (event, (y, af)) in y.iter().zip(af).enumerate() {
            close(
                f64::from(sample(&s, sc).data().columns[index][event]),
                y.as_f64().unwrap() - 0.31 * af.as_f64().unwrap(),
            );
        }
    }
    close(
        control(&s, 9)["residual_columns"]["AF-H"]["X-H"]
            .as_f64()
            .unwrap(),
        0.2,
    );
    let after = s.export_project().unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == after);
    reopen(&s, dir.path());
}

#[test]
fn every_live_fixture_matches_independent_per_recipient_publication_oracle() {
    for (name, case) in manifest()["fixtures"].as_object().unwrap() {
        let dir = tempfile::tempdir().unwrap();
        let s = imported(name, dir.path());
        for (sc, expected) in case["samples"].as_object().unwrap() {
            let sc: i64 = sc.parse().unwrap();
            let actual = sample(&s, sc);
            let state = control(&s, sc);
            assert_eq!(
                state["native_parameter_order"], expected["expected_parameter_order"],
                "{name} SC{sc}"
            );
            assert_eq!(
                state["native_parameter_visibility"], expected["expected_live_parameter_map"],
                "{name} SC{sc}"
            );
            let mask = state["native_accepted_residual"]["hidden_parameters"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            assert_eq!(
                mask,
                expected["expected_live_hidden_parameters"]
                    .as_array()
                    .unwrap()
                    .clone(),
                "{name} SC{sc}"
            );
            for name in expected["expected_live_residual"]["parameters"]
                .as_array()
                .unwrap()
            {
                values(
                    actual,
                    &expected["expected_live_residual"],
                    name.as_str().unwrap(),
                );
            }
            for missing in expected["expected_live_missing_final_outputs"]
                .as_array()
                .unwrap()
            {
                let index = actual
                    .data()
                    .channels
                    .iter()
                    .position(|c| c.name == missing.as_str().unwrap())
                    .unwrap();
                assert!(
                    actual.data().columns[index].is_empty(),
                    "{name} SC{sc} {missing}"
                );
                assert!(actual.data().unavailable_channels.contains_key(&index));
            }
        }
    }
}

#[test]
fn raw_parameter_order_guards_reject_duplicates_and_unknown_names_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let baseline = imported("saved-hidden-one-way.ncf", dir.path());
    let before = baseline.export_project().unwrap();
    let id = sample(&baseline, 9).id.clone();
    for unknown in [false, true] {
        let mut saved: Value = serde_json::from_str(&before).unwrap();
        let row = saved["session"]["samples"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|r| r["id"] == id)
            .unwrap();
        let order = row["spectral_control"]["native_parameter_order"]
            .as_array_mut()
            .unwrap();
        order[1] = if unknown {
            json!("Imaginary-AF-H")
        } else {
            order[0].clone()
        };
        let mut untouched = baseline.clone();
        assert!(untouched.import_project(&saved.to_string()).is_err());
        assert!(untouched.export_project().unwrap() == before);
        assert_eq!(raw(&untouched), raw(&baseline));
    }
}

#[test]
fn residual_copy_exact_parameter_order_preserves_cross_family_and_reorder_clears_it() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("cross-family-residual.ncf", dir.path());
    let source = sample(&s, 9).id.clone();
    s.add_dataset(sample(&s, 9).original.clone()).unwrap();
    let target = s.active_id.clone().unwrap();
    copy(&mut s, &source, &target, "all");
    copy(&mut s, &source, &target, "residual");
    let state = serde_json::to_value(by_id(&s, &target)).unwrap();
    close(full_value(&state, "AF-H", "Y-A"), 0.17);
    assert_eq!(
        state["native_residual_snapshot"]["native_parameter_order"],
        manifest()["fixtures"]["cross-family-residual.ncf"]["names"]
    );
    let case = &manifest()["fixtures"]["cross-family-residual.ncf"]["samples"]["9"];
    for name in ["X-H", "AF-H", "Y-A", "X-A"] {
        values(
            by_id(&s, &target),
            &case["expected_unmasked_residual"],
            name,
        );
    }
    // A saved raw parameter list can differ in order from a saved matrix.
    // Native copy compares that list, not the sorted display map.
    let mut saved: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let row = saved["session"]["samples"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|r| r["id"] == target)
        .unwrap();
    row["native_residual_snapshot"]["native_parameter_order"]
        .as_array_mut()
        .unwrap()
        .swap(0, 1);
    s.import_project(&saved.to_string()).unwrap();
    let before = s.export_project().unwrap();
    copy(&mut s, &source, &target, "residual");
    let state = serde_json::to_value(by_id(&s, &target)).unwrap();
    close(full_value(&state, "AF-H", "Y-A"), 0.0);
    close(full_value(&state, "AF-H", "X-H"), 0.2);
    close(full_value(&state, "AF-A", "X-A"), 0.25);
    values(by_id(&s, &target), &case["expected_raw_unmix"], "Y-A");
    values(
        by_id(&s, &target),
        &case["expected_unmasked_residual"],
        "X-H",
    );
    let after = s.export_project().unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == after);
    reopen(&s, dir.path());
}

#[test]
fn subset_residual_copy_drops_absent_axis_and_filters_cross_family_coefficients() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("cross-family-residual.ncf", dir.path());
    let source = sample(&s, 9).id.clone();
    let source_model = sample(&s, 9).compensation_state.as_ref().unwrap();
    let mut payload = serde_json::to_value(source_model).unwrap();
    let removed = payload["source_channels"]
        .as_array()
        .unwrap()
        .iter()
        .position(|c| c["name"] == "Y-H")
        .unwrap();
    payload["source_channels"]
        .as_array_mut()
        .unwrap()
        .remove(removed);
    for row in payload["matrix"].as_array_mut().unwrap() {
        row.as_array_mut().unwrap().remove(removed);
    }
    let n = payload["source_channels"].as_array().unwrap().len();
    payload["residual_matrix"] = json!((0..n)
        .map(|i| (0..n).map(|j| f64::from(i == j)).collect::<Vec<_>>())
        .collect::<Vec<_>>());
    for basis in payload["spectral_bases"].as_array_mut().unwrap() {
        let indices = basis["source_indices"].as_array_mut().unwrap();
        indices.retain(|i| i.as_u64().unwrap() as usize != removed);
        for i in indices {
            let old = i.as_u64().unwrap() as usize;
            *i = json!(if old > removed { old - 1 } else { old });
        }
    }
    s.add_dataset(sample(&s, 9).original.clone()).unwrap();
    let target = s.active_id.clone().unwrap();
    s.dispatch("compensate", payload).unwrap();
    let before = s.export_project().unwrap();
    let references = by_id(&s, &target)
        .compensation_state
        .as_ref()
        .unwrap()
        .matrix
        .clone();
    copy(&mut s, &source, &target, "residual");
    let state = serde_json::to_value(by_id(&s, &target)).unwrap();
    assert!(!contains(
        &state["native_residual_snapshot"]["residual"]["source_names"],
        "Y-H"
    ));
    close(full_value(&state, "AF-H", "Y-A"), 0.0);
    close(full_value(&state, "AF-H", "X-H"), 0.2);
    assert_eq!(
        by_id(&s, &target)
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix,
        references
    );
    let expected = &manifest()["fixtures"]["cross-family-residual.ncf"]["samples"]["9"]
        ["expected_subset_copy"];
    for name in ["X-H", "AF-H", "X-A", "Y-A", "AF-A"] {
        values(by_id(&s, &target), expected, name);
    }
    let after = s.export_project().unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == after);
    reopen(&s, dir.path());
}

#[test]
fn detached_frozen_af_disable_reenable_retains_full_carrier_and_native_history() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("saved-hidden-one-way.ncf", dir.path());
    let source_config = s.spectral_specimens[0].config.clone();
    let acquisition = sample(&s, 9).native_acquisition.clone().unwrap();
    let mut target_data = sample(&s, 9).original.clone();
    target_data.metadata.remove("$FLOWFORGE_NATIVE_ACQUISITION");
    s.add_dataset(target_data).unwrap();
    let target = s.active_id.clone().unwrap();
    assert!(by_id(&s, &target).native_acquisition.is_none());
    let copy_request = json!({
        "source_kind":"spectral_specimen", "specimen_id":s.spectral_specimens[0].id,
        "target_ids":[target], "scope":"all"
    });
    let no_context = s.export_project().unwrap();
    let error = s
        .dispatch("copy_specimen_compensation", copy_request.clone())
        .unwrap_err();
    assert!(
        error.contains("Native copied references require source-bound recipient acquisition"),
        "{error}"
    );
    assert_eq!(s.export_project().unwrap(), no_context);
    // The new target deliberately contains the exact same synthetic acquisition as
    // SC9. Supply its known gain/QC/laser evidence explicitly; a UI copy must never
    // invent acquisition metadata merely from matching detector names or raw data.
    let target_sample = s.samples.iter_mut().find(|s| s.id == target).unwrap();
    target_sample.original.metadata.insert(
        "$FLOWFORGE_NATIVE_ACQUISITION".into(),
        serde_json::to_string(&acquisition).unwrap(),
    );
    target_sample.native_acquisition = Some(acquisition);
    assert_eq!(s.spectral_specimens[0].config, source_config);
    s.dispatch("copy_specimen_compensation", copy_request)
        .unwrap();
    assert_eq!(s.spectral_specimens[0].config, source_config);
    assert!(by_id(&s, &target).spectral_control.is_none());
    let palette =
        serde_json::to_value(by_id(&s, &target).compensation_palette.as_ref().unwrap()).unwrap();
    assert!(
        !palette["frozen"].is_null(),
        "Copied reference must be executable for this regression"
    );
    // This remains a fresh import: incomplete saved emission mappings must not
    // prevent the independent output toggle from retaining the complete carrier.
    assert_eq!(palette["frozen"]["native_calibration"]["version"], 3);
    let native_before = palette["frozen"]["native_calibration"].clone();
    let active = palette["active_owner"].clone();
    let before = s.export_project().unwrap();
    let bits = raw(&s);
    apply_output_selection(&mut s, &target, active.clone(), vec!["AF-H", "AF-A"]);
    assert_eq!(raw(&s), bits);
    let state = serde_json::to_value(by_id(&s, &target)).unwrap();
    assert_eq!(
        state["compensation_palette"]["frozen"]["native_calibration"],
        native_before
    );
    close(full_value(&state, "AF-H", "X-H"), 0.2);
    close(full_value(&state, "AF-A", "X-A"), 0.25);
    assert_eq!(
        state["native_residual_snapshot"]["native_parameter_order"],
        json!(["AF-H", "X-H", "Y-H", "AF-A", "X-A", "Y-A"])
    );
    assert!(contains(
        &state["native_residual_snapshot"]["residual"]["disabled_parameters"],
        "AF-H"
    ));
    assert!(!by_id(&s, &target)
        .compensation_state
        .as_ref()
        .unwrap()
        .source_channels
        .as_ref()
        .unwrap()
        .iter()
        .any(|c| c.name == "AF-H"));
    let af_manifest: Value = serde_json::from_slice(
        &std::fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-live-af/manifest.json"),
        )
        .unwrap(),
    )
    .unwrap();
    let disabled_oracle = &af_manifest["fixtures"]["single-af-disabled-background.ncf"]["samples"]
        ["9"]["expected_residual"];
    for name in ["X-H", "Y-H", "X-A", "Y-A"] {
        values(by_id(&s, &target), disabled_oracle, name);
    }
    let disabled = s.export_project().unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == disabled);
    s = reopen(&s, dir.path());
    apply_output_selection(&mut s, &target, active, vec![]);
    let state = serde_json::to_value(by_id(&s, &target)).unwrap();
    assert_eq!(
        state["compensation_palette"]["frozen"]["native_calibration"],
        native_before
    );
    close(full_value(&state, "AF-H", "X-H"), 0.2);
    close(full_value(&state, "AF-A", "X-A"), 0.25);
    assert!(!contains(
        &state["native_residual_snapshot"]["residual"]["disabled_parameters"],
        "AF-H"
    ));
    let enabled_oracle = &manifest()["fixtures"]["saved-hidden-one-way.ncf"]["samples"]["9"]
        ["expected_unmasked_residual"];
    for name in ["X-H", "Y-H", "AF-H", "X-A", "Y-A", "AF-A"] {
        values(by_id(&s, &target), enabled_oracle, name);
    }
    let enabled = s.export_project().unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == disabled);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert!(s.export_project().unwrap() == enabled);
    let reopened = reopen(&s, dir.path());
    assert_eq!(reopened.spectral_specimens[0].config, source_config);
}

#[test]
fn existing_hidden_plot_is_unavailable_but_skip_only_plot_remains_renderable() {
    for (fixture, expected_available) in [
        ("parameter-hidden-stale-mask.ncf", false),
        ("skip-only.ncf", true),
        ("load-sync-saved-hidden-one-way.ncf", true),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let mut s = imported(fixture, dir.path());
        let expected_flags =
            &manifest()["fixtures"][fixture]["samples"]["9"]["expected_live_parameter_map"]["AF-H"];
        assert_eq!(expected_flags["available"], expected_available);
        let imported_state = serde_json::to_value(sample(&s, 9)).unwrap();
        assert_eq!(
            imported_state["spectral_control"]["native_parameter_visibility"]["AF-H"],
            *expected_flags
        );
        let id = sample(&s, 9).id.clone();
        s.active_id = Some(id.clone());
        let target = s.samples.iter_mut().find(|x| x.id == id).unwrap();
        let af = target
            .data()
            .channels
            .iter()
            .position(|x| x.name == "AF-H")
            .unwrap();
        let x = target
            .data()
            .channels
            .iter()
            .position(|x| x.name == "X-H")
            .unwrap();
        // Author an already-existing saved plot. The new-plot selector correctly
        // refuses both hidden and skipped axes, but its rules do not delete or
        // relabel historical plots and differ from native render validity.
        let plot = target.plots.first_mut().unwrap();
        plot.kind = "scatter".into();
        plot.settings.x = af;
        plot.settings.y = x;
        let plot_id = plot.id.clone();
        target.settings = plot.settings.clone();
        target.active_plot_id = Some(plot_id.clone());
        let authored = s.export_project().unwrap();
        let mut restored = Session::default();
        restored.import_project(&authored).unwrap();
        s = restored;
        let before = s.export_project().unwrap();
        let bits = raw(&s);
        let view = s.dispatch("plot_view", json!({"plot_id":plot_id})).unwrap();
        assert_eq!(
            view["data"]["available"], expected_available,
            "{fixture}: {}",
            view["data"]
        );
        if !expected_available {
            assert_eq!(
                view["data"]["unavailable_reason"],
                "Native plot parameter is unavailable"
            );
            assert_eq!(view["data"]["points"], json!([]));
        }
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(raw(&s), bits);
        let mut reopened = reopen(&s, dir.path());
        let reopened_view = reopened
            .dispatch("plot_view", json!({"plot_id":plot_id}))
            .unwrap();
        assert_eq!(reopened_view["data"]["available"], expected_available);
        assert_eq!(reopened.export_project().unwrap(), before);
    }
}

fn apply_output_selection(
    session: &mut Session,
    id: &str,
    active_owner: Value,
    disabled: Vec<&str>,
) {
    let current = serde_json::to_value(by_id(session, id)).unwrap();
    let base = json!({"model":current["compensation_state"],"palette":current["compensation_palette"],"acquisition_calibration":current["acquisition_calibration"]});
    session.dispatch("apply_spectral_draft",json!({"sample_id":id,"base":base,"operations":[{"kind":"outputs","active_owner":active_owner,"disabled_sources":disabled}]})).unwrap();
}
