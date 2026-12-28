//! Independent saved-sample copy regression: accepted order is not canonical order.
//! Oracles are authored manifests, never output from the production solver.
use flow_core::session::{Sample, Session};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures")
}
fn manifest(folder: &str) -> Value {
    serde_json::from_slice(&std::fs::read(fixtures().join(folder).join("manifest.json")).unwrap())
        .unwrap()
}
fn imported(dir: &Path) -> Session {
    let source = fixtures().join("ncf-parameter-visibility/missing-defaults.ncf");
    let bytes = std::fs::read(&source).unwrap();
    let dest = dir.join("initial.flowforge");
    let report =
        serde_json::to_value(ncf_workspace::import_live_spectral(&source, &dest).unwrap()).unwrap();
    assert_eq!(
        report["spectral_restoration"]["owners"][0]["status"],
        "restored"
    );
    assert_eq!(std::fs::read(source).unwrap(), bytes);
    Project::open(&dest, false)
        .unwrap()
        .load_workspace(None)
        .unwrap()
        .0
}
fn sample(s: &Session, sc: i64) -> &Sample {
    s.samples
        .iter()
        .find(|sample| {
            sample
                .original
                .metadata
                .get(ncf_workspace::METADATA_KEY)
                .is_some_and(|m| serde_json::from_str::<Value>(m).unwrap()["sc_id"] == sc)
        })
        .unwrap()
}
fn by_id<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|s| s.id == id).unwrap()
}
fn raw(s: &Session) -> Vec<u32> {
    s.samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
        .collect()
}
fn close(actual: f64, expected: f64) {
    assert!(
        actual.is_finite() && (actual - expected).abs() <= 3e-5 + 3e-6 * expected.abs(),
        "{actual} != {expected}"
    );
}
fn values(actual: &Sample, oracle: &Value) {
    for expected in oracle["streams"][0]["columns"].as_array().unwrap() {
        let name = expected["name"].as_str().unwrap();
        let i = actual
            .data()
            .channels
            .iter()
            .position(|c| c.name == name)
            .unwrap();
        assert!(
            !actual.data().unavailable_channels.contains_key(&i),
            "{name}"
        );
        for (actual, expected) in actual.data().columns[i]
            .iter()
            .zip(expected["f64_values"].as_array().unwrap())
        {
            close(f64::from(*actual), expected.as_f64().unwrap());
        }
        assert_eq!(
            actual.data().columns[i].len(),
            expected["f64_values"].as_array().unwrap().len()
        );
    }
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
fn full_value(s: &Session, target: &str, source: &str, receiver: &str) -> f64 {
    let state = serde_json::to_value(by_id(s, target)).unwrap();
    let full = &state["native_residual_snapshot"]["residual"];
    let names = full["source_names"].as_array().unwrap();
    let row = names.iter().position(|n| n == receiver).unwrap();
    let col = names.iter().position(|n| n == source).unwrap();
    full["matrix"][row][col].as_f64().unwrap()
}
fn frozen(s: &Session, target: &str) -> Value {
    let palette =
        serde_json::to_value(by_id(s, target).compensation_palette.as_ref().unwrap()).unwrap();
    assert!(
        palette["frozen"].is_object(),
        "identity-equivalent accepted reference order must be executable"
    );
    palette
}
fn reopen(s: &Session, dir: &Path) -> Session {
    let path = dir.join("saved.flowforge");
    WorkspaceFiles::default().save(s, &path).unwrap();
    let mut result = Session::default();
    WorkspaceFiles::default().open(&mut result, &path).unwrap();
    assert_eq!(
        result.export_project().unwrap(),
        s.export_project().unwrap()
    );
    assert_eq!(raw(&result), raw(s));
    result
}
fn apply_output_selection(
    s: &mut Session,
    target: &str,
    active_owner: &Value,
    disabled: Vec<&str>,
) {
    let current = serde_json::to_value(by_id(s, target)).unwrap();
    let base = json!({
        "model": current["compensation_state"],
        "palette": current["compensation_palette"],
        "acquisition_calibration": current["acquisition_calibration"]
    });
    s.dispatch("apply_spectral_draft", json!({
        "sample_id": target,
        "base": base,
        "operations": [{"kind":"outputs", "active_owner":active_owner, "disabled_sources":disabled}]
    })).unwrap();
}
fn assert_history(s: &mut Session, before: &str, after: &str) {
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
}

#[test]
fn restored_sample_full_and_reference_copies_execute_af_reconfiguration_without_invented_context() {
    for scope in ["all", "reference"] {
        let dir = tempfile::tempdir().unwrap();
        let mut s = imported(dir.path());
        let source = sample(&s, 9).id.clone();
        let donor = serde_json::to_value(sample(&s, 9)).unwrap();
        let accepted_names: Vec<_> = sample(&s, 9)
            .compensation_state
            .as_ref()
            .unwrap()
            .source_channels
            .as_ref()
            .unwrap()
            .iter()
            .map(|c| c.name.as_str())
            .collect();
        assert_eq!(accepted_names, ["X-H", "Y-H", "AF-H", "X-A", "Y-A", "AF-A"]);
        let canonical_names: Vec<_> = s.spectral_specimens[0]
            .config
            .sources
            .iter()
            .map(|s| s.source_name.as_str())
            .collect();
        assert_eq!(
            canonical_names,
            ["AF-H", "X-H", "Y-H", "AF-A", "X-A", "Y-A"]
        );
        s.add_dataset(sample(&s, 9).original.clone()).unwrap();
        let target = s.active_id.clone().unwrap();
        assert!(!s.spectral_specimens[0]
            .config
            .native_projection
            .as_ref()
            .unwrap()
            .recipients
            .contains_key(&target));
        let uncopied = s.export_project().unwrap();
        copy(&mut s, &source, &target, scope);
        let palette = frozen(&s, &target);
        // Output selection does not commit the source editor, even when the
        // imported display mapping cannot support its emission-based sorting.
        assert_eq!(palette["frozen"]["native_calibration"]["version"], 3);
        let native_before = palette["frozen"]["native_calibration"].clone();
        assert!(by_id(&s, &target).spectral_control.is_none());
        assert_eq!(serde_json::to_value(sample(&s, 9)).unwrap(), donor);
        let expected = manifest("ncf-parameter-visibility");
        let case = &expected["fixtures"]["missing-defaults.ncf"]["samples"]["9"];
        let enabled = &case[if scope == "all" {
            "expected_unmasked_residual"
        } else {
            "expected_raw_unmix"
        }];
        values(by_id(&s, &target), enabled);
        let (h, a) = if scope == "all" {
            (0.2, 0.25)
        } else {
            (0., 0.)
        };
        close(full_value(&s, &target, "AF-H", "X-H"), h);
        close(full_value(&s, &target, "AF-A", "X-A"), a);
        let copied = s.export_project().unwrap();
        assert_history(&mut s, &uncopied, &copied);
        s = reopen(&s, dir.path());
        frozen(&s, &target);
        let bits = raw(&s);
        apply_output_selection(
            &mut s,
            &target,
            &palette["active_owner"],
            vec!["AF-H", "AF-A"],
        );
        assert_eq!(
            frozen(&s, &target)["frozen"]["native_calibration"],
            native_before
        );
        close(full_value(&s, &target, "AF-H", "X-H"), h);
        close(full_value(&s, &target, "AF-A", "X-A"), a);
        assert_eq!(raw(&s), bits);
        let disabled_oracle = manifest("ncf-live-af");
        values(
            by_id(&s, &target),
            &disabled_oracle["fixtures"]["single-af-disabled-background.ncf"]["samples"]["9"]
                ["expected_residual"],
        );
        let disabled = s.export_project().unwrap();
        assert_history(&mut s, &copied, &disabled);
        s = reopen(&s, dir.path());
        apply_output_selection(&mut s, &target, &palette["active_owner"], vec![]);
        assert_eq!(
            frozen(&s, &target)["frozen"]["native_calibration"],
            native_before
        );
        values(by_id(&s, &target), enabled);
        close(full_value(&s, &target, "AF-H", "X-H"), h);
        close(full_value(&s, &target, "AF-A", "X-A"), a);
        let reenabled = s.export_project().unwrap();
        assert_history(&mut s, &disabled, &reenabled);
        reopen(&s, dir.path());
        assert_eq!(serde_json::to_value(sample(&s, 9)).unwrap(), donor);
        assert_eq!(raw(&s), bits);
    }
}

#[test]
fn reference_copy_retains_target_residual_while_alternate_sample_remains_executable() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported(dir.path());
    let source = sample(&s, 9).id.clone();
    let alternate = sample(&s, 11).id.clone();
    s.add_dataset(sample(&s, 9).original.clone()).unwrap();
    let target = s.active_id.clone().unwrap();
    copy(&mut s, &source, &target, "all");
    let before = s.export_project().unwrap();
    copy(&mut s, &alternate, &target, "reference");
    frozen(&s, &target);
    close(full_value(&s, &target, "AF-H", "X-H"), 0.2);
    close(full_value(&s, &target, "AF-A", "X-A"), 0.25);
    values(
        by_id(&s, &target),
        &manifest("ncf-parameter-visibility")["fixtures"]["missing-defaults.ncf"]["samples"]["11"]
            ["expected_unmasked_residual"],
    );
    let after = s.export_project().unwrap();
    assert_history(&mut s, &before, &after);
    reopen(&s, dir.path());
}

#[test]
fn residual_copy_preserves_existing_alternate_frozen_reference_identity() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported(dir.path());
    let source = sample(&s, 9).id.clone();
    let alternate = sample(&s, 11).id.clone();
    s.add_dataset(sample(&s, 9).original.clone()).unwrap();
    let target = s.active_id.clone().unwrap();
    copy(&mut s, &alternate, &target, "reference");
    let before = s.export_project().unwrap();
    let references = by_id(&s, &target)
        .compensation_state
        .as_ref()
        .unwrap()
        .matrix
        .clone();
    let selected = frozen(&s, &target)["frozen"]["selected"].clone();
    copy(&mut s, &source, &target, "residual");
    assert_eq!(frozen(&s, &target)["frozen"]["selected"], selected);
    assert_eq!(
        by_id(&s, &target)
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix,
        references
    );
    close(full_value(&s, &target, "AF-H", "X-H"), 0.2);
    close(full_value(&s, &target, "AF-A", "X-A"), 0.25);
    values(
        by_id(&s, &target),
        &manifest("ncf-parameter-visibility")["fixtures"]["missing-defaults.ncf"]["samples"]["11"]
            ["expected_unmasked_residual"],
    );
    let after = s.export_project().unwrap();
    assert_history(&mut s, &before, &after);
    reopen(&s, dir.path());
}

#[test]
fn genuinely_different_accepted_reference_is_not_promoted_to_executable_frozen_copy() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported(dir.path());
    let source = sample(&s, 9).id.clone();
    // Deliberately adversarial accepted metadata: the reference values no longer
    // match any captured native source. Reordering alone must not hide this.
    let donor = s.samples.iter_mut().find(|s| s.id == source).unwrap();
    let model = donor.compensation_state.as_mut().unwrap();
    let x = model
        .source_channels
        .as_ref()
        .unwrap()
        .iter()
        .position(|c| c.name == "X-H")
        .unwrap();
    model.matrix[2][x] = 0.123;
    s.add_dataset(sample(&s, 9).original.clone()).unwrap();
    let target = s.active_id.clone().unwrap();
    let before = s.export_project().unwrap();
    let bits = raw(&s);
    let error = s
        .dispatch(
            "share_compensation",
            json!({
                "source_id":source,"target_ids":[target],"mode":"copy","scope":"all"
            }),
        )
        .unwrap_err();
    assert!(error.contains("signed calibration authority"), "{error}");
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(raw(&s), bits);
    assert!(by_id(&s, &target).compensation_palette.is_none());
}
