#[path = "support/spectral_schema.rs"]
mod spectral_schema;
use flow_core::{
    ncf_saved_state::SavedField,
    session::{Sample, Session},
};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-live-spectral")
}
fn imported(name: &str, directory: &Path) -> Session {
    let path = directory.join("initial.flowforge");
    ncf_workspace::import_live_spectral(&fixtures().join(name), &path).unwrap();
    Project::open(&path, false)
        .unwrap()
        .load_workspace(None)
        .unwrap()
        .0
}
fn by_sc(session: &Session, id: i64) -> &Sample {
    session
        .samples
        .iter()
        .find(|sample| {
            serde_json::from_str::<Value>(&sample.original.metadata[ncf_workspace::METADATA_KEY])
                .unwrap()["sc_id"]
                == id
        })
        .unwrap()
}
fn raw(session: &Session) -> Vec<u32> {
    session
        .samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
        .collect()
}
fn request(session: &Session, actions: Value) -> Value {
    json!({"id":session.spectral_specimens[0].id,"expected_config":session.spectral_specimens[0].config,"actions":actions})
}
fn reviewed(session: &mut Session, request: &Value) -> (Value, Value) {
    let before = session.export_project().unwrap();
    let preview = session
        .dispatch("preview_native_source_dialog", request.clone())
        .unwrap();
    assert_eq!(
        session.export_project().unwrap(),
        before,
        "Preview must leave all live science and raw data unchanged"
    );
    assert!(preview["base"].as_str().is_some_and(|s| !s.is_empty()));
    let mut apply = request.clone();
    apply["base"] = preview["base"].clone();
    (preview, apply)
}
fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1e-11, "{actual} != {expected}");
}
fn coefficient(sample: &Sample, dye: &str, detector: &str) -> f64 {
    let model = sample.compensation_state.as_ref().unwrap();
    let col = model
        .source_channels
        .as_ref()
        .unwrap()
        .iter()
        .position(|c| c.name == dye)
        .unwrap();
    let row = model
        .channels
        .iter()
        .position(|i| sample.original.channels[*i].name == detector)
        .unwrap();
    model.matrix[row][col]
}
fn assert_dialog_x_residual(session: &Session, expected: &BTreeMap<String, BTreeMap<String, f64>>) {
    let sample = by_sc(session, 9);
    let model = sample.compensation_state.as_ref().unwrap();
    let outputs = model.source_channels.as_ref().unwrap();
    let mut mismatches = Vec::new();
    for source in ["X-H", "X-A"] {
        let column = outputs.iter().position(|c| c.name == source).unwrap();
        for (row, target) in outputs.iter().enumerate() {
            // Dialog copying uses native sparse column publication. Values at
            // or below the threshold become diagonal 1 / off-diagonal 0.
            let expected_value = expected[source]
                .get(&target.name)
                .copied()
                .filter(|value| value.abs() > 1e-10)
                .unwrap_or(if target.name == source { 1. } else { 0. });
            let actual = model.residual_matrix.as_ref().unwrap()[row][column];
            if !actual.is_finite() || (actual - expected_value).abs() >= 1e-11 {
                mismatches.push(format!(
                    "SC9 non-owned dialog residual {source} -> {}: {actual} != {expected_value}",
                    target.name,
                ));
            }
        }
    }
    assert!(mismatches.is_empty(), "{}", mismatches.join("\n"));
}
fn manual(session: &mut Session) {
    let mut cfg = serde_json::to_value(&session.spectral_specimens[0].config).unwrap();
    cfg["id"] = json!(session.spectral_specimens[0].id);
    for m in cfg["members"].as_array_mut().unwrap() {
        m["auto_update"] = json!(false);
    }
    session
        .dispatch("configure_spectral_specimen", cfg)
        .unwrap();
}

#[test]
fn self_only_apply_previews_manual_unmix_identity_residual_and_round_trips() {
    let temp = tempfile::tempdir().unwrap();
    let mut session = imported("library-inactive-self.ncf", temp.path());
    manual(&mut session);
    let target = by_sc(&session, 8).id.clone();
    let unchanged_control = by_sc(&session, 9).compensation_state.clone();
    let bits = raw(&session);
    let before = session.export_project().unwrap();
    let req = request(
        &session,
        json!([{"kind":"self","sample_id":target,
        "selection":{"kind":"library","setup_id":"ncf-library-101-0-X-H"}}]),
    );
    let (preview, apply) = reviewed(&mut session, &req);
    assert_eq!(preview["manual_pending"], json!([target]));
    assert!(preview["removed_sources"]
        .as_array()
        .unwrap()
        .iter()
        .any(|s| s == "Z-H"));
    session
        .dispatch("apply_native_source_dialog", apply)
        .unwrap();
    let sample = by_sc(&session, 8);
    let state = sample.spectral_control.as_ref().unwrap();
    assert!(state.manual_unmix_required && state.needs_update);
    assert!(state.pending_model.is_none());
    close(coefficient(sample, "X-H", "BL3-H"), 0.55);
    close(coefficient(sample, "X-A", "BL3-A"), 0.6);
    let model = sample.compensation_state.as_ref().unwrap();
    let names = model.source_channels.as_ref().unwrap();
    for name in ["X-H", "X-A"] {
        let col = names.iter().position(|s| s.name == name).unwrap();
        for (row, values) in model.residual_matrix.as_ref().unwrap().iter().enumerate() {
            close(values[col], if row == col { 1. } else { 0. });
        }
    }
    for i in sample.original.channels.len()..sample.data().channels.len() {
        assert!(sample.data().require_channels(&[i]).is_err());
        assert!(sample.data().columns[i].is_empty());
    }
    assert_eq!(by_sc(&session, 9).compensation_state, unchanged_control);
    assert_eq!(raw(&session), bits);
    let after = session.export_project().unwrap();
    session.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(session.export_project().unwrap(), before);
    session.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(session.export_project().unwrap(), after);
    let path = temp.path().join("manual.flowforge");
    WorkspaceFiles::default().save(&session, &path).unwrap();
    let mut reopened = Session::default();
    WorkspaceFiles::default()
        .open(&mut reopened, &path)
        .unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
    assert!(
        by_sc(&reopened, 8)
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
    let group = reopened.spectral_specimens[0].id.clone();
    reopened
        .dispatch("refresh_spectral_specimen", json!({"id":group}))
        .unwrap();
    let sample = by_sc(&reopened, 8);
    assert!(
        !sample
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
    for source in sample
        .compensation_state
        .as_ref()
        .unwrap()
        .source_channels
        .as_ref()
        .unwrap()
    {
        let i = sample
            .data()
            .channels
            .iter()
            .position(|c| c.name == source.name)
            .unwrap();
        sample.data().require_channels(&[i]).unwrap();
        assert_eq!(sample.data().columns[i].len(), sample.original.events());
    }
    assert_eq!(raw(&reopened), bits);
}

#[test]
fn unchecked_control_selects_multiple_other_rows_and_last_library_supplies_spectrum() {
    let temp = tempfile::tempdir().unwrap();
    let mut session = imported("library-inactive-self.ncf", temp.path());
    let bits = raw(&session);
    let first = by_sc(&session, 7).id.clone();
    let second = by_sc(&session, 8).id.clone();
    // The unchecked event copies SC7's residual columns into the dialog even
    // though its reference spectrum loses to the selected library afterward.
    let expected_residual = by_sc(&session, 7)
        .spectral_control
        .as_ref()
        .unwrap()
        .residual_columns
        .clone();
    for source in ["X-H", "X-A"] {
        assert!(expected_residual[source]
            .iter()
            .any(|(target, value)| target != source && value.abs() > 0.01));
    }
    let before = session.export_project().unwrap();
    let req = request(
        &session,
        json!([{"kind":"main","selection":{"kind":"control","sample_id":first},"checked":false}]),
    );
    let (preview, apply) = reviewed(&mut session, &req);
    let cfg = &preview["config"];
    let rows = &cfg["native_projection"]["rebuild"]["source_registry"];
    assert!(!rows["controls"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["sample_id"] == first)
        .unwrap()["selected"]
        .as_bool()
        .unwrap());
    assert!(rows["controls"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["sample_id"] == second)
        .unwrap()["selected"]
        .as_bool()
        .unwrap());
    assert!(rows["libraries"][0]["selected"].as_bool().unwrap());
    assert_eq!(
        cfg["sources"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["source_name"] == "X-H")
            .unwrap()["selection"],
        json!({"kind":"library","setup_id":"ncf-library-101-0-X-H"})
    );
    session
        .dispatch("apply_native_source_dialog", apply)
        .unwrap();
    close(coefficient(by_sc(&session, 9), "X-H", "BL3-H"), 0.55);
    close(coefficient(by_sc(&session, 9), "X-A", "BL3-A"), 0.6);
    assert_dialog_x_residual(&session, &expected_residual);
    assert_eq!(raw(&session), bits);
    let after = session.export_project().unwrap();
    session.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(session.export_project().unwrap(), before);
    session.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(session.export_project().unwrap(), after);
    assert_dialog_x_residual(&session, &expected_residual);

    let encoded: Value = serde_json::from_str(&after).unwrap();
    assert_eq!(encoded["version"], 69);
    assert!(
        encoded["session"]["spectral_specimens"][0]["config"]["native_projection"]
            ["owner_residual"]
            .is_object()
    );
    let mut downgraded = spectral_schema::historical(&encoded, 58);
    downgraded["version"] = json!(57);
    let error = session.import_project(&downgraded.to_string()).unwrap_err();
    assert!(error.contains("version 58"), "{error}");
    assert_eq!(session.export_project().unwrap(), after);
    assert_eq!(raw(&session), bits);

    let path = temp.path().join("dialog-owner-residual.flowforge");
    WorkspaceFiles::default().save(&session, &path).unwrap();
    let mut reopened = Session::default();
    WorkspaceFiles::default()
        .open(&mut reopened, &path)
        .unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
    assert_dialog_x_residual(&reopened, &expected_residual);

    // Reopening another dialog starts from the accepted owner residual, not an
    // aggregate rebuilt from the spectrum winner (a library implies identity).
    // Self-only events change SC8, while SC9 still needs the owner X columns.
    for selection in [
        json!({"kind":"library","setup_id":"ncf-library-101-0-X-H"}),
        json!({"kind":"control","sample_id":second}),
    ] {
        let before = reopened.export_project().unwrap();
        let req = request(
            &reopened,
            json!([{"kind":"self","sample_id":second,"selection":selection}]),
        );
        let (_, apply) = reviewed(&mut reopened, &req);
        reopened
            .dispatch("apply_native_source_dialog", apply)
            .unwrap();
        close(coefficient(by_sc(&reopened, 9), "X-H", "BL3-H"), 0.55);
        close(coefficient(by_sc(&reopened, 9), "X-A", "BL3-A"), 0.6);
        assert_dialog_x_residual(&reopened, &expected_residual);
        assert_eq!(raw(&reopened), bits);
        let after = reopened.export_project().unwrap();
        reopened.dispatch("undo_compensation", json!({})).unwrap();
        assert_eq!(reopened.export_project().unwrap(), before);
        reopened.dispatch("redo_compensation", json!({})).unwrap();
        assert_eq!(reopened.export_project().unwrap(), after);
        assert_dialog_x_residual(&reopened, &expected_residual);
    }
    WorkspaceFiles::default().save(&reopened, &path).unwrap();
    let after = reopened.export_project().unwrap();
    let mut persisted = Session::default();
    WorkspaceFiles::default()
        .open(&mut persisted, &path)
        .unwrap();
    assert_eq!(persisted.export_project().unwrap(), after);
    assert_dialog_x_residual(&persisted, &expected_residual);
    assert_eq!(raw(&persisted), bits);
}

fn quick_residual(session: &mut Session, sc: i64, source: &str, target: &str, percent: f64) {
    let sample = by_sc(session, sc);
    let id = sample.id.clone();
    let source = sample
        .data()
        .channels
        .iter()
        .position(|c| c.name == source)
        .unwrap();
    let target = sample
        .data()
        .channels
        .iter()
        .position(|c| c.name == target)
        .unwrap();
    session.dispatch("select_sample", json!({"id":id})).unwrap();
    session
        .dispatch(
            "quick_compensate",
            json!({"source":source,"target":target,"percent":percent}),
        )
        .unwrap();
}

fn residual(sample: &Sample, source: &str, target: &str) -> f64 {
    let model = sample.compensation_state.as_ref().unwrap();
    let outputs = model.source_channels.as_ref().unwrap();
    let column = outputs.iter().position(|c| c.name == source).unwrap();
    let row = outputs.iter().position(|c| c.name == target).unwrap();
    model.residual_matrix.as_ref().unwrap()[row][column]
}

#[test]
fn selected_control_quick_residual_updates_owner_independently_of_library_winner() {
    let temp = tempfile::tempdir().unwrap();
    let mut session = imported("library-inactive-self.ncf", temp.path());
    let bits = raw(&session);
    let first = by_sc(&session, 7).id.clone();
    let second = by_sc(&session, 8).id.clone();
    let req = request(
        &session,
        json!([
            {"kind":"main","selection":{"kind":"control","sample_id":first},"checked":false}
        ]),
    );
    let (_, apply) = reviewed(&mut session, &req);
    session
        .dispatch("apply_native_source_dialog", apply)
        .unwrap();
    let mut expected_owner = session.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap()
        .owner_residual
        .clone()
        .unwrap();
    close(residual(by_sc(&session, 9), "X-H", "Y-H"), 0.1);
    close(residual(by_sc(&session, 9), "X-A", "Y-A"), 0.1);

    for (source, target, percent) in [("X-H", "Y-H", 23.), ("X-A", "Y-A", 31.)] {
        let column = expected_owner
            .source_names
            .iter()
            .position(|n| n == source)
            .unwrap();
        let row = expected_owner
            .source_names
            .iter()
            .position(|n| n == target)
            .unwrap();
        expected_owner.matrix[row][column] = percent / 100.;
        quick_residual(&mut session, 8, source, target, percent);
        close(residual(by_sc(&session, 9), source, target), percent / 100.);
        // Full equality also checks all other owner columns and cross-pulse
        // cells: a quick edit must not rebuild these from the library winner.
        assert_eq!(
            session.spectral_specimens[0]
                .config
                .native_projection
                .as_ref()
                .unwrap()
                .owner_residual
                .as_ref()
                .unwrap(),
            &expected_owner
        );
        close(coefficient(by_sc(&session, 9), "X-H", "BL3-H"), 0.55);
        close(coefficient(by_sc(&session, 9), "X-A", "BL3-A"), 0.6);
    }

    // SC8 explicitly consumes SC7 for its own dye. SC7 remains unchecked as
    // an owner source, so its edits must reach this self reference only.
    let req = request(
        &session,
        json!([
            {"kind":"self","sample_id":second,"selection":{"kind":"control","sample_id":first}}
        ]),
    );
    let (_, apply) = reviewed(&mut session, &req);
    session
        .dispatch("apply_native_source_dialog", apply)
        .unwrap();
    let reapplied_owner = session.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap()
        .owner_residual
        .clone()
        .unwrap();
    // A fresh dialog can discard stale, absent source domains. Every retained
    // source/target pair still comes from the accepted owner residual.
    for (i, target) in reapplied_owner.source_names.iter().enumerate() {
        let old_i = expected_owner
            .source_names
            .iter()
            .position(|n| n == target)
            .unwrap();
        for (j, source) in reapplied_owner.source_names.iter().enumerate() {
            let old_j = expected_owner
                .source_names
                .iter()
                .position(|n| n == source)
                .unwrap();
            close(
                reapplied_owner.matrix[i][j],
                expected_owner.matrix[old_i][old_j],
            );
        }
    }
    expected_owner = reapplied_owner;
    for (source, target, percent) in [("X-H", "Y-H", 41.), ("X-A", "Y-A", 47.)] {
        quick_residual(&mut session, 7, source, target, percent);
        close(residual(by_sc(&session, 7), source, target), percent / 100.);
        close(residual(by_sc(&session, 8), source, target), percent / 100.);
        assert_eq!(
            session.spectral_specimens[0]
                .config
                .native_projection
                .as_ref()
                .unwrap()
                .owner_residual
                .as_ref()
                .unwrap(),
            &expected_owner
        );
        close(residual(by_sc(&session, 9), "X-H", "Y-H"), 0.23);
        close(residual(by_sc(&session, 9), "X-A", "Y-A"), 0.31);
    }

    // Full group sync has different publication semantics: selected library
    // dye columns reset to identity after the selected controls are merged.
    let id = session.spectral_specimens[0].id.clone();
    session
        .dispatch("refresh_spectral_specimen", json!({"id":id}))
        .unwrap();
    let identity = ["X-H", "X-A"]
        .into_iter()
        .map(|name| (name.to_string(), BTreeMap::new()))
        .collect();
    assert_dialog_x_residual(&session, &identity);
    close(coefficient(by_sc(&session, 9), "X-H", "BL3-H"), 0.55);
    close(coefficient(by_sc(&session, 9), "X-A", "BL3-A"), 0.6);
    assert_eq!(raw(&session), bits);
}

#[test]
fn aggregate_clear_resets_library_owner_and_selected_control_columns_and_undo_restores() {
    let temp = tempfile::tempdir().unwrap();
    let mut session = imported("library-inactive-self.ncf", temp.path());
    let bits = raw(&session);
    let first = by_sc(&session, 7).id.clone();
    let req = request(
        &session,
        json!([
            {"kind":"main","selection":{"kind":"control","sample_id":first},"checked":false}
        ]),
    );
    let (_, apply) = reviewed(&mut session, &req);
    session
        .dispatch("apply_native_source_dialog", apply)
        .unwrap();
    for (family, suffix, source, target) in
        [("height", "-H", "X-H", "Y-H"), ("area", "-A", "X-A", "Y-A")]
    {
        close(residual(by_sc(&session, 9), source, target), 0.1);
        let before = session.export_project().unwrap();
        let id = session.spectral_specimens[0].id.clone();
        let opened = session
            .dispatch("open_specimen_spectral_draft", json!({"id":id}))
            .unwrap();
        let names: Vec<String> = serde_json::from_value(opened["source_names"].clone()).unwrap();
        let mut expected: Vec<Vec<f64>> = serde_json::from_value(opened["matrix"].clone()).unwrap();
        for (j, name) in names.iter().enumerate() {
            if name.ends_with(suffix) {
                for (i, row) in expected.iter_mut().enumerate() {
                    row[j] = f64::from(i == j);
                }
            }
        }
        session
            .dispatch(
                "apply_specimen_spectral_draft",
                json!({
                    "specimen_id":id,"base":opened["base"],
                    "operations":[{"kind":"clear","family":family}]
                }),
            )
            .unwrap();
        let owner = session.spectral_specimens[0]
            .config
            .native_projection
            .as_ref()
            .unwrap()
            .owner_residual
            .as_ref()
            .unwrap();
        assert_eq!(owner.source_names, names);
        assert_eq!(owner.matrix, expected);
        // The selected control owns X even though the library supplies X's
        // spectrum. Clear must publish its residual column to that control.
        for sc in [8, 9] {
            let control = by_sc(&session, sc).spectral_control.as_ref().unwrap();
            for (name, column) in &control.residual_columns {
                if name.ends_with(suffix) {
                    for target in &names {
                        close(
                            column
                                .get(target)
                                .copied()
                                .unwrap_or(f64::from(name == target)),
                            f64::from(name == target),
                        );
                    }
                }
            }
        }
        close(residual(by_sc(&session, 9), source, target), 0.);
        assert_eq!(raw(&session), bits);
        session.dispatch("undo_compensation", json!({})).unwrap();
        assert_eq!(session.export_project().unwrap(), before);
        close(residual(by_sc(&session, 9), source, target), 0.1);
    }
}

#[test]
fn aggregate_apply_writes_unchanged_x_columns_to_every_selected_control() {
    let temp = tempfile::tempdir().unwrap();
    let mut session = imported("library-inactive-self.ncf", temp.path());
    let bits = raw(&session);
    let req = request(
        &session,
        json!([
            {"kind":"main","selection":{"kind":"library","setup_id":"ncf-library-101-0-X-H"},"checked":true},
            {"kind":"main","selection":{"kind":"library","setup_id":"ncf-library-101-0-X-H"},"checked":false}
        ]),
    );
    let (_, apply) = reviewed(&mut session, &req);
    session
        .dispatch("apply_native_source_dialog", apply)
        .unwrap();
    let registry = session.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap()
        .rebuild
        .as_ref()
        .unwrap()
        .source_registry
        .as_ref()
        .unwrap();
    for sc in [7, 8] {
        assert!(
            registry
                .controls
                .iter()
                .find(|row| row.sample_id == by_sc(&session, sc).id)
                .unwrap()
                .selected
        );
    }
    quick_residual(&mut session, 8, "X-H", "Y-H", 23.);
    quick_residual(&mut session, 8, "X-A", "Y-A", 31.);
    close(residual(by_sc(&session, 7), "X-H", "Y-H"), 0.);
    close(residual(by_sc(&session, 7), "X-A", "Y-A"), 0.);
    close(residual(by_sc(&session, 8), "X-H", "Y-H"), 0.23);
    close(residual(by_sc(&session, 8), "X-A", "Y-A"), 0.31);
    let before = session.export_project().unwrap();
    let id = session.spectral_specimens[0].id.clone();
    let opened = session
        .dispatch("open_specimen_spectral_draft", json!({"id":id}))
        .unwrap();
    let names: Vec<String> = serde_json::from_value(opened["source_names"].clone()).unwrap();
    let mut matrix: Vec<Vec<f64>> = serde_json::from_value(opened["matrix"].clone()).unwrap();
    let xh = names.iter().position(|n| n == "X-H").unwrap();
    let yh = names.iter().position(|n| n == "Y-H").unwrap();
    matrix[xh][yh] = 0.27;
    session
        .dispatch(
            "apply_specimen_spectral_draft",
            json!({
                "specimen_id":id,"base":opened["base"],
                "operations":[{"kind":"residual","source_names":names,"matrix":matrix}]
            }),
        )
        .unwrap();
    // Editing Y must also write the unchanged final X draft to BOTH selected
    // donors. Only updating the numerical spectrum winner would leave SC7 at 0.
    for sc in [7, 8] {
        let columns = &by_sc(&session, sc)
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns;
        assert!(
            (columns["X-H"]["Y-H"] - 0.23).abs() < 1e-11,
            "SC{sc} local X-H column remained {}",
            columns["X-H"]["Y-H"]
        );
        assert!(
            (columns["X-A"]["Y-A"] - 0.31).abs() < 1e-11,
            "SC{sc} local X-A column remained {}",
            columns["X-A"]["Y-A"]
        );
        let local = by_sc(&session, sc)
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap();
        let outputs = local.source_channels.as_ref().unwrap();
        for (source, target, expected) in [("X-H", "Y-H", 0.23), ("X-A", "Y-A", 0.31)] {
            let j = outputs.iter().position(|c| c.name == source).unwrap();
            let i = outputs.iter().position(|c| c.name == target).unwrap();
            close(local.residual_matrix.as_ref().unwrap()[i][j], expected);
        }
    }
    // SC7's separate self-library selection can legitimately keep its accepted
    // residual at identity; local publication and recipient assembly differ.
    for sc in [8, 9] {
        close(residual(by_sc(&session, sc), "X-H", "Y-H"), 0.23);
        close(residual(by_sc(&session, sc), "X-A", "Y-A"), 0.31);
    }
    close(residual(by_sc(&session, 9), "Y-H", "X-H"), 0.27);
    let owner = session.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap()
        .owner_residual
        .as_ref()
        .unwrap();
    assert_eq!(owner.source_names, names);
    assert_eq!(owner.matrix, matrix);
    assert_eq!(raw(&session), bits);
    let after = session.export_project().unwrap();
    session.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(session.export_project().unwrap(), before);
    session.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(session.export_project().unwrap(), after);
}

// Independently author complete, distinguishable QC maps in this test project.
// The retained source archive is unchanged; this tests dialog calibration rather
// than claiming these synthetic maps came from a real instrument run.
fn qc_authored(mut session: Session) -> Session {
    let source = by_sc(&session, 7).id.clone();
    let cfg = &mut session.spectral_specimens[0].config;
    let native = cfg.native_projection.as_mut().unwrap();
    for suffix in ["-H", "-A"] {
        let key = format!("ncf-library-101-0-Z{suffix}");
        let refs = native.libraries.get_mut(&key).unwrap();
        for (pulse, pulse_suffix, values) in [
            (&mut refs.height, "-H", [8., 9., 10.]),
            (&mut refs.area, "-A", [10., 9., 8.]),
        ] {
            pulse
                .as_mut()
                .unwrap()
                .channel_parameter_qc_gain_coefficients = SavedField::Decoded {
                value: ["BL1", "BL2", "BL3"]
                    .into_iter()
                    .zip(values)
                    .map(|(n, v)| (format!("{n}{pulse_suffix}"), v))
                    .collect(),
            };
        }
    }
    let refs = native.sources.get_mut(&source).unwrap();
    for (pulse, suffix) in [(&mut refs.height, "-H"), (&mut refs.area, "-A")] {
        let pulse = pulse.as_mut().unwrap();
        pulse.channel_parameter_qc_gain_coefficients = SavedField::Decoded {
            value: ["BL1", "BL2", "BL3"]
                .into_iter()
                .map(|n| (format!("{n}{suffix}"), 1.))
                .collect::<BTreeMap<_, _>>(),
        };
        for row in &mut pulse.spectra {
            row.calibration.use_qc_gain_coefficients = SavedField::Decoded { value: true };
        }
    }
    let registry = native
        .rebuild
        .as_mut()
        .unwrap()
        .source_registry
        .as_mut()
        .unwrap();
    registry.libraries[0].source_name = "First QC source".into();
    registry.libraries[1].source_name = "Last spectrum source".into();
    let text = session.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&text).unwrap();
    reopened
}

#[test]
fn qc_supplier_choice_changes_another_dye_and_is_independent_of_last_spectrum_winner() {
    let temp = tempfile::tempdir().unwrap();
    let mut session = qc_authored(imported("library-qc-partial-first.ncf", temp.path()));
    let bits = raw(&session);
    assert!(session.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap()
        .rebuild
        .as_ref()
        .unwrap()
        .first_acquired
        .gains
        .height_qc
        .is_none());
    let untouched_dialog = session.clone();
    let y = by_sc(&session, 9).id.clone();
    let req = request(
        &session,
        json!([
            {"kind":"main","selection":{"kind":"control","sample_id":y},"checked":false},
            {"kind":"main","selection":{"kind":"control","sample_id":y},"checked":true}
        ]),
    );
    let (preview, apply) = reviewed(&mut session, &req);
    let cfg = &preview["config"];
    assert_eq!(
        cfg["native_projection"]["common"]["gains"]["height_qc"],
        json!({"BL1-H":8.,"BL2-H":9.,"BL3-H":10.})
    );
    let rows = cfg["native_projection"]["rebuild"]["source_registry"]["libraries"]
        .as_array()
        .unwrap();
    assert!(rows.iter().all(|r| r["selected"] == true));
    assert_eq!(
        cfg["sources"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["source_name"] == "Z-H")
            .unwrap()["selection"],
        json!({"kind":"library","setup_id":"ncf-library-101-1-Z-H"})
    );
    session
        .dispatch("apply_native_source_dialog", apply)
        .unwrap();
    // Raw X-H [1,0,.2] scaled by [8,9,10], normalized at BL1.
    close(coefficient(by_sc(&session, 9), "X-H", "BL3-H"), 0.25);
    // Raw X-A [1,0,.25] scaled by [10,9,8], normalized at BL1.
    close(coefficient(by_sc(&session, 9), "X-A", "BL3-A"), 0.2);
    // Compare alternate choices from the same unopened dialog state. Apply
    // calibrates every local library snapshot into its selected common frame;
    // a second Apply would therefore consume already-converted QC metadata.
    let mut session = untouched_dialog;
    let req = request(
        &session,
        json!([{"kind":"main","selection":{"kind":"library","setup_id":"ncf-library-101-0-Z-H"},"checked":false}]),
    );
    let (preview, apply) = reviewed(&mut session, &req);
    assert_eq!(
        preview["config"]["native_projection"]["common"]["gains"]["height_qc"],
        json!({"BL1-H":2.,"BL2-H":3.,"BL3-H":4.})
    );
    session
        .dispatch("apply_native_source_dialog", apply)
        .unwrap();
    close(coefficient(by_sc(&session, 9), "X-H", "BL3-H"), 0.4);
    close(coefficient(by_sc(&session, 9), "X-A", "BL3-A"), 0.125);
    assert_eq!(raw(&session), bits);
}

#[test]
fn source_dialog_rejects_stale_control_model_and_stale_configuration_atomically() {
    let temp = tempfile::tempdir().unwrap();
    let mut session = imported("library-inactive-self.ncf", temp.path());
    let target = by_sc(&session, 8).id.clone();
    let bits = raw(&session);
    session
        .dispatch("select_sample", json!({"id":target}))
        .unwrap();
    let req = request(
        &session,
        json!([{"kind":"self","sample_id":target,"selection":{"kind":"library","setup_id":"ncf-library-101-0-X-H"}}]),
    );
    let (_, apply) = reviewed(&mut session, &req);
    let sample = by_sc(&session, 8);
    let source = sample
        .data()
        .channels
        .iter()
        .position(|c| c.name == "X-H")
        .unwrap();
    let target = sample
        .data()
        .channels
        .iter()
        .position(|c| c.name == "Y-H")
        .unwrap();
    session
        .dispatch(
            "quick_compensate",
            json!({"source":source,"target":target,"percent":12}),
        )
        .unwrap();
    assert_eq!(
        serde_json::to_value(&session.spectral_specimens[0].config).unwrap(),
        req["expected_config"]
    );
    let changed = session.export_project().unwrap();
    assert!(session
        .dispatch("apply_native_source_dialog", apply)
        .is_err());
    assert_eq!(session.export_project().unwrap(), changed);
    let (_, apply) = reviewed(&mut session, &req);
    let mut config = serde_json::to_value(&session.spectral_specimens[0].config).unwrap();
    config["id"] = json!(session.spectral_specimens[0].id);
    config["name"] = json!("Renamed after preview");
    session
        .dispatch("configure_spectral_specimen", config)
        .unwrap();
    let changed = session.export_project().unwrap();
    assert!(session
        .dispatch("apply_native_source_dialog", apply)
        .is_err());
    assert!(session
        .dispatch("preview_native_source_dialog", req)
        .is_err());
    assert_eq!(session.export_project().unwrap(), changed);
    assert_eq!(raw(&session), bits);
}

#[test]
fn unchecked_library_event_resets_owned_residuals_for_every_selected_control() {
    let temp = tempfile::tempdir().unwrap();
    let mut session = imported("library-inactive-self.ncf", temp.path());
    let bits = raw(&session);
    for sc in [7, 8] {
        let columns = &by_sc(&session, sc)
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns;
        assert!(columns["X-H"]
            .iter()
            .any(|(target, value)| target != "X-H" && value.abs() > 0.01));
    }
    let req = request(
        &session,
        json!([{"kind":"main",
        "selection":{"kind":"library","setup_id":"ncf-library-101-0-X-H"},"checked":false}]),
    );
    let (preview, apply) = reviewed(&mut session, &req);
    let registry = &preview["config"]["native_projection"]["rebuild"]["source_registry"];
    for sc in [7, 8] {
        let id = &by_sc(&session, sc).id;
        assert_eq!(
            registry["controls"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["sample_id"] == *id)
                .unwrap()["selected"],
            true
        );
    }
    assert_eq!(registry["libraries"][0]["selected"], false);
    session
        .dispatch("apply_native_source_dialog", apply)
        .unwrap();
    for sc in [7, 8] {
        let control = by_sc(&session, sc).spectral_control.as_ref().unwrap();
        let local = control.source_model.as_ref().unwrap();
        let outputs = local.source_channels.as_ref().unwrap();
        for dye in ["X-H", "X-A"] {
            let col = outputs.iter().position(|c| c.name == dye).unwrap();
            for (row, values) in local.residual_matrix.as_ref().unwrap().iter().enumerate() {
                close(values[col], if row == col { 1. } else { 0. });
            }
            for (target, value) in &control.residual_columns[dye] {
                close(*value, if target == dye { 1. } else { 0. });
            }
        }
    }
    assert_eq!(raw(&session), bits);
}

#[test]
fn unchecking_only_dye_source_removes_its_plot_and_restores_it_with_one_undo() {
    let temp = tempfile::tempdir().unwrap();
    let mut session = imported("all-dyes-publish.ncf", temp.path());
    let sample = by_sc(&session, 9);
    let id = sample.id.clone();
    let axis = sample
        .data()
        .channels
        .iter()
        .position(|c| c.name == "Y-H")
        .unwrap();
    session.dispatch("select_sample", json!({"id":id})).unwrap();
    session
        .dispatch(
            "plot",
            json!({"x":axis,"y":0,
        "x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":2000}),
        )
        .unwrap();
    let plot = by_sc(&session, 9).active_plot_id.clone().unwrap();
    let before = session.export_project().unwrap();
    let bits = raw(&session);
    let req = request(
        &session,
        json!([{"kind":"main",
        "selection":{"kind":"control","sample_id":id},"checked":false}]),
    );
    let (preview, apply) = reviewed(&mut session, &req);
    let removed = preview["removed_sources"].as_array().unwrap();
    assert!(removed.contains(&json!("Y-H")) && removed.contains(&json!("Y-A")));
    session
        .dispatch("apply_native_source_dialog", apply)
        .unwrap();
    assert!(!by_sc(&session, 9).plots.iter().any(|p| p.id == plot));
    assert!(session.spectral_specimens[0]
        .config
        .members
        .iter()
        .find(|m| m.sample_id == id)
        .unwrap()
        .own_sources
        .contains(&"Y-H".into()));
    assert_eq!(raw(&session), bits);
    let after = session.export_project().unwrap();
    session.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(session.export_project().unwrap(), before);
    session.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(session.export_project().unwrap(), after);
    let saved = temp.path().join("domain-change.flowforge");
    WorkspaceFiles::default().save(&session, &saved).unwrap();
    let mut reopened = Session::default();
    WorkspaceFiles::default()
        .open(&mut reopened, &saved)
        .unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
}

#[test]
fn empty_native_source_domain_can_reselect_x_and_undo_both_transitions() {
    let temp = tempfile::tempdir().unwrap();
    let mut session = imported("all-dyes-publish.ncf", temp.path());
    // Author duplicate display names per dye in this synthetic project. Native
    // unchecked events select other names, so a dye can be entirely unchecked
    // only when its available rows share one name. The source NCF is untouched.
    let registry = session.spectral_specimens[0]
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
    assert!(registry.libraries.is_empty());
    let mut selections = BTreeMap::new();
    for row in &mut registry.controls {
        row.source_name = format!("Synthetic shared {} source", row.dye);
        selections
            .entry(row.dye.clone())
            .or_insert(row.sample_id.clone());
    }
    let saved = session.export_project().unwrap();
    let mut authored = Session::default();
    authored.import_project(&saved).unwrap();
    session = authored;
    let bits = raw(&session);
    let before = session.export_project().unwrap();
    let actions: Vec<Value> = selections
        .values()
        .map(|id| {
            json!({
                "kind":"main","selection":{"kind":"control","sample_id":id},"checked":false
            })
        })
        .collect();
    let req = request(&session, json!(actions));
    let (_, apply) = reviewed(&mut session, &req);
    session
        .dispatch("apply_native_source_dialog", apply)
        .unwrap();
    assert!(session.spectral_specimens[0].config.sources.is_empty());
    let native = session.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap();
    assert!(
        [&native.owner_reference.height, &native.owner_reference.area]
            .into_iter()
            .flatten()
            .all(|pulse| pulse.spectra.is_empty())
    );
    assert_eq!(raw(&session), bits);
    let empty = session.export_project().unwrap();
    session.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(session.export_project().unwrap(), before);
    session.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(session.export_project().unwrap(), empty);

    let req = request(
        &session,
        json!([
            {"kind":"main","selection":{"kind":"control","sample_id":selections["X"]},"checked":true}
        ]),
    );
    let (_, apply) = reviewed(&mut session, &req);
    session
        .dispatch("apply_native_source_dialog", apply)
        .unwrap();
    let mut names: Vec<_> = session.spectral_specimens[0]
        .config
        .sources
        .iter()
        .map(|source| source.source_name.as_str())
        .collect();
    names.sort_unstable();
    assert_eq!(names, ["X-A", "X-H"]);
    let sample = by_sc(&session, 9);
    let outputs = sample
        .compensation_state
        .as_ref()
        .unwrap()
        .source_channels
        .as_ref()
        .unwrap();
    assert_eq!(outputs.len(), 2);
    assert!(outputs.iter().all(|c| c.name == "X-H" || c.name == "X-A"));
    assert_eq!(raw(&session), bits);
    let restored = session.export_project().unwrap();
    session.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(session.export_project().unwrap(), empty);
    session.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(session.export_project().unwrap(), restored);
}

fn generic_x_choice(session: &Session, control: Option<&str>, height_only: bool) -> Value {
    let mut config = serde_json::to_value(&session.spectral_specimens[0].config).unwrap();
    config["id"] = json!(session.spectral_specimens[0].id);
    for source in config["sources"].as_array_mut().unwrap() {
        let name = source["source_name"].as_str().unwrap().to_owned();
        if name == "X-H" || (!height_only && name == "X-A") {
            source["selection"] = match control {
                Some(sample) => json!({"kind":"control","sample_id":sample}),
                None => json!({"kind":"library","setup_id":format!("ncf-library-101-0-{name}")}),
            };
        }
    }
    config
}

#[test]
fn generic_main_choices_match_native_apply_models_events_history_and_reopen() {
    for existing_owner in [false, true] {
        for is_manual in [false, true] {
            for library in [false, true] {
                let temp = tempfile::tempdir().unwrap();
                let mut session = imported("library-inactive-self.ncf", temp.path());
                let first = by_sc(&session, 7).id.clone();
                let second = by_sc(&session, 8).id.clone();
                if existing_owner {
                    let req = request(
                        &session,
                        json!([{"kind":"main","selection":{"kind":"control","sample_id":first},"checked":true}]),
                    );
                    let (_, apply) = reviewed(&mut session, &req);
                    session
                        .dispatch("apply_native_source_dialog", apply)
                        .unwrap();
                }
                if is_manual {
                    manual(&mut session);
                }
                let bits = raw(&session);
                let before = session.export_project().unwrap();
                let mut native = session.clone();
                let selection = if library {
                    json!({"kind":"library","setup_id":"ncf-library-101-0-X-H"})
                } else {
                    json!({"kind":"control","sample_id":second})
                };
                let req = request(
                    &native,
                    json!([{"kind":"main","selection":selection,"checked":true}]),
                );
                let (_, apply) = reviewed(&mut native, &req);
                native
                    .dispatch("apply_native_source_dialog", apply)
                    .unwrap();
                // Editing one pulse must still update the linked H/A native row.
                let config =
                    generic_x_choice(&session, (!library).then_some(second.as_str()), true);
                let preview = session
                    .dispatch("preview_specimen_choices", config.clone())
                    .unwrap();
                assert_eq!(
                    preview["resolved_sources"],
                    json!(native.spectral_specimens[0].config.sources)
                );
                assert_eq!(
                    preview["resolved_members"],
                    json!(native.spectral_specimens[0].config.members)
                );
                assert_eq!(
                    session.export_project().unwrap(),
                    before,
                    "General preview must be pure"
                );
                session
                    .dispatch("configure_spectral_specimen", config)
                    .unwrap();
                for sc in [7, 8, 9] {
                    assert_eq!(by_sc(&session, sc).compensation_state, by_sc(&native, sc).compensation_state,
                        "Source Apply model differs: owner={existing_owner}, manual={is_manual}, library={library}, sc={sc}");
                    assert_eq!(
                        by_sc(&session, sc).data().columns,
                        by_sc(&native, sc).data().columns
                    );
                    assert_eq!(
                        by_sc(&session, sc).spectral_control,
                        by_sc(&native, sc).spectral_control
                    );
                }
                assert_eq!(session.spectral_specimens, native.spectral_specimens);
                if library {
                    close(residual(by_sc(&session, 9), "X-H", "Y-H"), 0.);
                    close(residual(by_sc(&session, 9), "X-H", "X-A"), 0.);
                    close(residual(by_sc(&session, 9), "X-A", "Y-A"), 0.);
                }
                assert_eq!(raw(&session), bits);
                let after = session.export_project().unwrap();
                session.dispatch("undo_compensation", json!({})).unwrap();
                assert_eq!(session.export_project().unwrap(), before);
                session.dispatch("redo_compensation", json!({})).unwrap();
                assert_eq!(session.export_project().unwrap(), after);
                let path = temp.path().join("general-sources.flowforge");
                WorkspaceFiles::default().save(&session, &path).unwrap();
                let mut reopened = Session::default();
                WorkspaceFiles::default()
                    .open(&mut reopened, &path)
                    .unwrap();
                assert_eq!(reopened.export_project().unwrap(), after);
                assert_eq!(raw(&reopened), bits);
                let id = session.spectral_specimens[0].id.clone();
                reopened
                    .dispatch("refresh_spectral_specimen", json!({"id":id}))
                    .unwrap();
                native
                    .dispatch("refresh_spectral_specimen", json!({"id":id}))
                    .unwrap();
                for sc in [7, 8, 9] {
                    assert_eq!(
                        by_sc(&reopened, sc).compensation_state,
                        by_sc(&native, sc).compensation_state
                    );
                    assert_eq!(
                        by_sc(&reopened, sc).data().columns,
                        by_sc(&native, sc).data().columns
                    );
                }
            }
        }
    }
}

#[test]
fn generic_conflicting_pulse_choices_reject_preview_and_apply_atomically() {
    let temp = tempfile::tempdir().unwrap();
    let mut session = imported("library-inactive-self.ncf", temp.path());
    let second = by_sc(&session, 8).id.clone();
    let mut config = generic_x_choice(&session, Some(&second), false);
    for source in config["sources"].as_array_mut().unwrap() {
        if source["source_name"] == "X-A" {
            source["selection"] = json!({"kind":"library","setup_id":"ncf-library-101-0-X-A"});
        }
    }
    let before = session.export_project().unwrap();
    for command in ["preview_specimen_choices", "configure_spectral_specimen"] {
        let error = session.dispatch(command, config.clone()).unwrap_err();
        assert!(error.contains("H/A source choices disagree"), "{error}");
        assert_eq!(session.export_project().unwrap(), before);
    }
}

#[test]
fn generic_name_edit_preserves_multiple_selected_rows_and_owner_residual() {
    let temp = tempfile::tempdir().unwrap();
    let mut session = imported("library-inactive-self.ncf", temp.path());
    let first = by_sc(&session, 7).id.clone();
    let req = request(
        &session,
        json!([{"kind":"main","selection":{"kind":"control","sample_id":first},"checked":false}]),
    );
    let (_, apply) = reviewed(&mut session, &req);
    session
        .dispatch("apply_native_source_dialog", apply)
        .unwrap();
    let original = session.spectral_specimens[0]
        .config
        .native_projection
        .clone();
    let model = by_sc(&session, 9).compensation_state.clone();
    let mut config = serde_json::to_value(&session.spectral_specimens[0].config).unwrap();
    config["id"] = json!(session.spectral_specimens[0].id);
    config["name"] = json!("Renamed without refreshing sources");
    session
        .dispatch("configure_spectral_specimen", config)
        .unwrap();
    assert_eq!(
        session.spectral_specimens[0].config.native_projection,
        original
    );
    assert_eq!(by_sc(&session, 9).compensation_state, model);
    close(residual(by_sc(&session, 9), "X-H", "Y-H"), 0.1);
}
