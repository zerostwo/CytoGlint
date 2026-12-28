//! Source-backed pending flags, independently authored NCF inputs and numbers.
use flow_core::session::{Sample, Session};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-native-pending")
}
fn manifest() -> Value {
    serde_json::from_slice(&std::fs::read(fixtures().join("manifest.json")).unwrap()).unwrap()
}
fn sample(s: &Session) -> &Sample {
    s.samples
        .iter()
        .find(|s| s.spectral_control.is_some())
        .unwrap()
}
fn words(s: &Session) -> Vec<u32> {
    s.samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
        .collect()
}
fn assert_pending(s: &Session, expected: &Value) {
    let c = sample(s).spectral_control.as_ref().unwrap();
    let p = c.native_reference_pending.as_ref().unwrap();
    assert_eq!(
        p.need_manual_update,
        expected["expected_flags"]["need_manual_update"]
            .as_bool()
            .unwrap()
    );
    assert_eq!(
        p.need_manual_validate,
        expected["expected_flags"]["need_manual_validate"]
            .as_bool()
            .unwrap()
    );
    assert_eq!(
        c.manual_unmix_required,
        expected["expected_flags"]["manual_unmix_required"]
            .as_bool()
            .unwrap()
    );
    assert_eq!(
        serde_json::to_value(&p.manual_validate_parameters).unwrap(),
        expected["expected_diff"]
    );
    assert!(
        c.pending_model.is_none(),
        "import must not synthesize a pending candidate"
    );
    let v = serde_json::to_value(s.native_library_entry_view()).unwrap();
    assert_eq!(
        v["samples"][&sample(s).id]["enabled"],
        !(p.need_manual_update || p.need_manual_validate)
    );
}
fn assert_numbers(s: &Session, case: &Value) {
    let sample = sample(s);
    let model = sample.compensation_state.as_ref().unwrap();
    let outputs = model.source_channels.as_ref().unwrap();
    for (pulse, suffix) in [("height", "-H"), ("area", "-A")] {
        for dye in case["expected_recipe"][pulse]["dyes"].as_array().unwrap() {
            let name = format!("{}{suffix}", dye["name"].as_str().unwrap());
            let col = outputs.iter().position(|c| c.name == name).unwrap();
            for (row, index) in model.channels.iter().enumerate() {
                let expected = case["expected_recipe"][pulse]["channels"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .position(|channel| {
                        format!("{}{suffix}", channel.as_str().unwrap())
                            == sample.original.channels[*index].name
                    })
                    .map_or(0., |i| dye["values"][i].as_f64().unwrap());
                assert!(
                    (model.matrix[row][col] - expected).abs() < 1e-12,
                    "{name}: {} != {expected}",
                    model.matrix[row][col]
                );
            }
        }
        for column in case["expected_outputs"][pulse]["streams"][0]["columns"]
            .as_array()
            .unwrap()
        {
            let name = column["name"].as_str().unwrap();
            let index = sample
                .data()
                .channels
                .iter()
                .position(|c| c.name == name)
                .unwrap();
            if sample
                .spectral_control
                .as_ref()
                .unwrap()
                .manual_unmix_required
            {
                assert!(
                    sample.data().unavailable_channels.contains_key(&index),
                    "{name} must be unavailable"
                );
                assert!(sample.data().columns[index].is_empty());
            } else {
                let wanted = column["f64_values"].as_array().unwrap();
                assert_eq!(sample.data().columns[index].len(), wanted.len());
                for (actual, expected) in sample.data().columns[index].iter().zip(wanted) {
                    let expected = expected.as_f64().unwrap();
                    assert!(
                        (f64::from(*actual) - expected).abs() <= 3e-5 + 3e-6 * expected.abs(),
                        "{name}: {actual} != {expected}"
                    );
                }
            }
        }
    }
}
#[test]
fn all_independent_flags_load_guards_and_diff_states_survive_native_save_reopen() {
    for (name, case) in manifest()["fixtures"].as_object().unwrap() {
        let dir = tempfile::tempdir().unwrap();
        let source = fixtures().join(name);
        let path = dir.path().join("pending.flowforge");
        let immutable = std::fs::read(&source).unwrap();
        let report =
            serde_json::to_value(ncf_workspace::import_live_spectral(&source, &path).unwrap())
                .unwrap();
        let owner = &report["spectral_restoration"]["owners"][0];
        assert_eq!(owner["status"], "restored", "{name}: {owner}");
        assert_eq!(
            owner["controls_updated_on_load"], case["controls_updated_on_load"],
            "{name}: {owner}"
        );
        let mut s = Session::default();
        WorkspaceFiles::default().open(&mut s, &path).unwrap();
        assert_pending(&s, case);
        assert_numbers(&s, case);
        let original = words(&s);
        let state = s.export_project().unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&state).unwrap()["version"],
            69
        );
        // Readback and selecting another view are not validation/refit actions.
        s.view().unwrap();
        s.dispatch("select_sample", json!({"id":sample(&s).id}))
            .unwrap();
        assert_eq!(s.export_project().unwrap(), state);
        let saved = dir.path().join("reopened.flowforge");
        WorkspaceFiles::default().save(&s, &saved).unwrap();
        let mut reopened = Session::default();
        WorkspaceFiles::default()
            .open(&mut reopened, &saved)
            .unwrap();
        assert_eq!(
            reopened.export_project().unwrap(),
            state,
            "{name}: reopen changed pending flags/model"
        );
        assert_pending(&reopened, case);
        assert_numbers(&reopened, case);
        assert_eq!(words(&reopened), original);
        assert_eq!(std::fs::read(&source).unwrap(), immutable);
        Project::open(&saved, false)
            .unwrap()
            .validate_full()
            .unwrap();
    }
}
#[test]
fn legacy_projects_without_new_flag_contract_are_not_reinterpreted_from_immutable_ncf_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pending.flowforge");
    ncf_workspace::import_live_spectral(&fixtures().join("flags-110.ncf"), &path).unwrap();
    let mut s = Session::default();
    WorkspaceFiles::default().open(&mut s, &path).unwrap();
    assert!(
        sample(&s)
            .spectral_control
            .as_ref()
            .unwrap()
            .native_reference_pending
            .as_ref()
            .unwrap()
            .need_manual_update
    );
    for sample in &mut s.samples {
        if let Some(control) = &mut sample.spectral_control {
            control.native_reference_pending = None;
        }
    }
    let text = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&text).unwrap();
    assert!(sample(&reopened)
        .spectral_control
        .as_ref()
        .unwrap()
        .native_reference_pending
        .is_none());
    assert_eq!(reopened.export_project().unwrap(), text);
}
#[test]
fn saved_pending_field_rejects_unknown_nested_fields_and_downgrade_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pending.flowforge");
    ncf_workspace::import_live_spectral(&fixtures().join("flags-110.ncf"), &path).unwrap();
    let mut s = Session::default();
    WorkspaceFiles::default().open(&mut s, &path).unwrap();
    let before = s.export_project().unwrap();
    let base: Value = serde_json::from_str(&before).unwrap();
    let mut downgraded = base.clone();
    downgraded["version"] = json!(68);
    assert!(s.import_project(&downgraded.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    let mut unknown = base;
    unknown["session"]["samples"][0]["spectral_control"]["native_reference_pending"]["invented"] =
        json!(true);
    assert!(s.import_project(&unknown.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn residual_only_apply_preserves_reference_flags_and_diff_through_undo_redo_and_reload() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pending.flowforge");
    ncf_workspace::import_live_spectral(&fixtures().join("all-dyes-pending.ncf"), &path).unwrap();
    let mut s = Session::default();
    WorkspaceFiles::default().open(&mut s, &path).unwrap();
    let original = words(&s);
    let pending = sample(&s)
        .spectral_control
        .as_ref()
        .unwrap()
        .native_reference_pending
        .clone();
    let before = s.export_project().unwrap();
    let id = sample(&s).id.clone();
    let mut request = json!({"id":s.spectral_specimens[0].id,"expected_config":s.spectral_specimens[0].config,
        "scope":{"kind":"control","sample_id":id},"actions":[{"kind":"cell","source":"X-H","receiver":"Y-H","coefficient":0.17}]});
    let preview = s
        .dispatch("preview_native_source_dialog", request.clone())
        .unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    request["base"] = preview["base"].clone();
    s.dispatch("apply_native_source_dialog", request).unwrap();
    assert_eq!(
        sample(&s)
            .spectral_control
            .as_ref()
            .unwrap()
            .native_reference_pending,
        pending
    );
    assert_eq!(words(&s), original);
    let after = s.export_project().unwrap();
    assert_ne!(after, before);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
    let saved = dir.path().join("edited.flowforge");
    WorkspaceFiles::default().save(&s, &saved).unwrap();
    let mut reopened = Session::default();
    WorkspaceFiles::default()
        .open(&mut reopened, &saved)
        .unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
    assert_eq!(
        sample(&reopened)
            .spectral_control
            .as_ref()
            .unwrap()
            .native_reference_pending,
        pending
    );
    assert_eq!(words(&reopened), original);
}

#[test]
fn explicit_assembly_refresh_computes_events_without_claiming_local_reference_refit() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pending.flowforge");
    ncf_workspace::import_live_spectral(&fixtures().join("flags-111.ncf"), &path).unwrap();
    let mut s = Session::default();
    WorkspaceFiles::default().open(&mut s, &path).unwrap();
    let pending = sample(&s)
        .spectral_control
        .as_ref()
        .unwrap()
        .native_reference_pending
        .clone();
    let original = words(&s);
    let before = s.export_project().unwrap();
    assert!(
        sample(&s)
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
    s.dispatch(
        "refresh_spectral_specimen",
        json!({"id":s.spectral_specimens[0].id}),
    )
    .unwrap();
    let c = sample(&s).spectral_control.as_ref().unwrap();
    assert!(!c.manual_unmix_required);
    assert_eq!(c.native_reference_pending, pending);
    for channel in ["X-H", "X-A"] {
        let index = sample(&s)
            .data()
            .channels
            .iter()
            .position(|c| c.name == channel)
            .unwrap();
        assert!(!sample(&s).data().unavailable_channels.contains_key(&index));
        assert_eq!(
            sample(&s).data().columns[index].len(),
            sample(&s).original.events()
        );
    }
    let entry = serde_json::to_value(s.native_library_entry_view()).unwrap();
    assert_eq!(entry["samples"][&sample(&s).id]["enabled"], false);
    let after = s.export_project().unwrap();
    assert_ne!(after, before);
    assert_eq!(words(&s), original);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
}

#[test]
fn generic_local_coefficient_edit_does_not_claim_native_full_reference_validation() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pending.flowforge");
    ncf_workspace::import_live_spectral(&fixtures().join("flags-110.ncf"), &path).unwrap();
    let mut s = Session::default();
    WorkspaceFiles::default().open(&mut s, &path).unwrap();
    let pending = sample(&s)
        .spectral_control
        .as_ref()
        .unwrap()
        .native_reference_pending
        .clone();
    let original = words(&s);
    let before = s.export_project().unwrap();
    let source = sample(&s)
        .spectral_control
        .as_ref()
        .unwrap()
        .source_model
        .as_ref()
        .unwrap();
    let mut edited = source.clone();
    let col = edited
        .source_channels
        .as_ref()
        .unwrap()
        .iter()
        .position(|c| c.name == "X-H")
        .unwrap();
    let row = edited
        .channels
        .iter()
        .position(|i| sample(&s).original.channels[*i].name == "BL3-H")
        .unwrap();
    edited.matrix[row][col] += 0.125;
    s.dispatch("compensate", serde_json::to_value(edited).unwrap())
        .unwrap();
    assert_ne!(s.export_project().unwrap(), before);
    assert_eq!(
        sample(&s)
            .spectral_control
            .as_ref()
            .unwrap()
            .native_reference_pending,
        pending
    );
    assert_eq!(words(&s), original);
    let entry = serde_json::to_value(s.native_library_entry_view()).unwrap();
    assert_eq!(entry["samples"][&sample(&s).id]["enabled"], false);
}

#[test]
fn pending_and_raw_self_ids_independently_pin_schema69_and_survive_container_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let source = fixtures().join("flags-110.ncf");
    let bytes = std::fs::read(&source).unwrap();
    let path = dir.path().join("original.flowforge");
    ncf_workspace::import_live_spectral(&source, &path).unwrap();
    let mut original = Session::default();
    WorkspaceFiles::default()
        .open(&mut original, &path)
        .unwrap();
    let bits = words(&original);
    let original_text = original.export_project().unwrap();
    for (pending, raw, version) in [
        (true, true, 69),
        (true, false, 69),
        (false, true, 69),
        (false, false, 68),
    ] {
        // Create each case at the typed model boundary, independently of the
        // historical JSON fixtures used by the older admission tests.
        let mut snapshot = original.clone();
        let mut controls = 0;
        let mut rows = 0;
        for sample in &mut snapshot.samples {
            if let Some(control) = &mut sample.spectral_control {
                assert!(control.native_reference_pending.is_some());
                controls += 1;
                if !pending {
                    control.native_reference_pending = None;
                }
            }
        }
        for group in &mut snapshot.spectral_specimens {
            let registry = group
                .config
                .native_projection
                .as_mut()
                .unwrap()
                .rebuild
                .as_mut()
                .unwrap()
                .source_registry
                .as_mut()
                .unwrap();
            for row in &mut registry.controls {
                assert!(row.selected_self_native_id.is_some());
                rows += 1;
                if !raw {
                    row.selected_self_native_id = None;
                }
            }
        }
        assert!(controls > 0 && rows > 0);
        let expected = snapshot.export_project().unwrap();
        let mut wire: Value = serde_json::from_str(&expected).unwrap();
        assert_eq!(wire["version"], version);
        if version == 69 {
            wire["version"] = json!(68);
            let mut untouched = original.clone();
            assert_eq!(
                untouched.import_project(&wire.to_string()).unwrap_err(),
                "Native independent reference pending state and raw self-source IDs require project version 69"
            );
            assert_eq!(untouched.export_project().unwrap(), original_text);
        }
        let saved = dir
            .path()
            .join(format!("pending-{pending}-raw-{raw}.flowforge"));
        WorkspaceFiles::default().save(&snapshot, &saved).unwrap();
        Project::open(&saved, false)
            .unwrap()
            .validate_full()
            .unwrap();
        let mut reopened = Session::default();
        WorkspaceFiles::default()
            .open(&mut reopened, &saved)
            .unwrap();
        assert_eq!(words(&reopened), bits);
        assert!(reopened.export_project().unwrap() == expected);
    }
    assert_eq!(std::fs::read(source).unwrap(), bytes);
}
