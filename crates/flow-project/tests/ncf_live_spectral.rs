use flow_core::{
    compensation::CompensationState,
    session::{Sample, Session},
};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-live-spectral")
}
fn manifest() -> Value {
    serde_json::from_slice(&std::fs::read(fixtures().join("manifest.json")).unwrap()).unwrap()
}
fn metadata(sample: &Sample) -> Value {
    serde_json::from_str(&sample.original.metadata[ncf_workspace::METADATA_KEY]).unwrap()
}
fn by_sc(session: &Session, sc: i64) -> &Sample {
    session
        .samples
        .iter()
        .find(|s| metadata(s)["sc_id"] == sc)
        .unwrap()
}
fn original_bits(session: &Session) -> Vec<u32> {
    session
        .samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|x| x.to_bits()))
        .collect()
}
fn assert_close(actual: f64, expected: f64, context: &str) {
    assert!(
        (actual - expected).abs() <= 3e-5 + 3e-6 * expected.abs(),
        "{context}: {actual} != {expected}"
    );
}

#[test]
fn local_edit_respects_self_selection_manual_pending_undo_and_reopen() {
    for name in ["all-dyes-publish.ncf", "manual-publication.ncf"] {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("live.flowforge");
        let copied = temp.path().join("edited.flowforge");
        let case = &manifest()["fixtures"][name];
        let expected = &case["post_edit"];
        let source = fixtures().join(name);
        let source_bytes = std::fs::read(&source).unwrap();
        let mut files = WorkspaceFiles::default();
        let mut session = Session::default();
        files
            .restore_ncf_spectral(&mut session, &source, &path)
            .unwrap();
        let raw = original_bits(&session);
        let source_id = by_sc(&session, 8).id.clone();
        session
            .dispatch("select_sample", json!({"id": source_id}))
            .unwrap();
        let before = session.export_project().unwrap();
        let accepted = by_sc(&session, 7).compensation_state.clone();
        let unrelated = by_sc(&session, 13).compensation_state.clone();
        let owner = session.spectral_specimens[0].config.saved_baseline.clone();
        let mut changed = by_sc(&session, 8)
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .clone()
            .unwrap();
        for (suffix, third) in [("-H", 0.6), ("-A", 0.65)] {
            let column = changed
                .source_channels
                .as_ref()
                .unwrap()
                .iter()
                .position(|c| c.name == format!("X{suffix}"))
                .unwrap();
            let row = changed
                .channels
                .iter()
                .position(|i| {
                    by_sc(&session, 8).original.channels[*i].name == format!("BL3{suffix}")
                })
                .unwrap();
            changed.matrix[row][column] = third;
        }
        session
            .dispatch("compensate", serde_json::to_value(&changed).unwrap())
            .unwrap();
        assert_eq!(original_bits(&session), raw);
        assert_eq!(by_sc(&session, 13).compensation_state, unrelated);
        assert_eq!(session.spectral_specimens[0].config.saved_baseline, owner);
        let target = by_sc(&session, 7);
        let names = target
            .original
            .channels
            .iter()
            .map(|c| c.name.clone())
            .collect::<Vec<_>>();
        if case["manual_update"] == true {
            assert_eq!(target.compensation_state, accepted);
            let control = target.spectral_control.as_ref().unwrap();
            assert!(control.needs_update);
            assert_model(
                control.pending_model.as_ref().unwrap(),
                &names,
                &expected["expected_recipe"],
                &expected["expected_residual_matrix"],
            );
            assert_outputs(target, &case["samples"]["7"]["expected_residual"]);
        } else {
            assert_model(
                target.compensation_state.as_ref().unwrap(),
                &names,
                &expected["expected_recipe"],
                &expected["expected_residual_matrix"],
            );
            assert_outputs(target, &expected["expected_residual"]);
        }
        let after = session.export_project().unwrap();
        session.dispatch("undo_compensation", json!({})).unwrap();
        assert_eq!(session.export_project().unwrap(), before);
        session.dispatch("redo_compensation", json!({})).unwrap();
        assert_eq!(session.export_project().unwrap(), after);
        files.save(&session, &copied).unwrap();
        let mut reopened = Session::default();
        WorkspaceFiles::default()
            .open(&mut reopened, &copied)
            .unwrap();
        assert_eq!(reopened.export_project().unwrap(), after);
        assert_eq!(original_bits(&reopened), raw);
        if case["manual_update"] == true {
            let id = reopened.spectral_specimens[0].id.clone();
            reopened
                .dispatch("refresh_spectral_specimen", json!({"id": id}))
                .unwrap();
            let target = by_sc(&reopened, 7);
            assert_model(
                target.compensation_state.as_ref().unwrap(),
                &names,
                &expected["expected_recipe"],
                &expected["expected_residual_matrix"],
            );
            assert_outputs(target, &expected["expected_residual"]);
            assert!(target
                .spectral_control
                .as_ref()
                .unwrap()
                .pending_model
                .is_none());
        }
        assert_eq!(std::fs::read(source).unwrap(), source_bytes);
        Project::open(&copied, false)
            .unwrap()
            .validate_full()
            .unwrap();
    }
}
fn assert_model(
    model: &CompensationState,
    detector_names: &[String],
    recipe: &Value,
    residual: &Value,
) {
    let outputs = model.source_channels.as_ref().unwrap();
    assert_eq!(outputs.len(), 6);
    assert_eq!(model.matrix.len(), 6);
    for (pulse, suffix) in [("height", "-H"), ("area", "-A")] {
        for dye in recipe[pulse]["dyes"].as_array().unwrap() {
            let name = format!("{}{suffix}", dye["name"].as_str().unwrap());
            let column = outputs.iter().position(|c| c.name == name).unwrap();
            for (row, detector) in model.channels.iter().enumerate() {
                let expected = recipe[pulse]["channels"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .position(|c| {
                        format!("{}{suffix}", c.as_str().unwrap()) == detector_names[*detector]
                    })
                    .map_or(0., |i| dye["values"][i].as_f64().unwrap());
                assert!(
                    (model.matrix[row][column] - expected).abs() < 1e-12,
                    "{name}/{}: {} != {expected}",
                    detector_names[*detector],
                    model.matrix[row][column]
                );
            }
        }
    }
    let names = ["X-H", "Y-H", "Z-H", "X-A", "Y-A", "Z-A"];
    let matrix = model.residual_matrix.as_ref().unwrap();
    for (i, a) in outputs.iter().enumerate() {
        for (j, b) in outputs.iter().enumerate() {
            let r = names.iter().position(|n| *n == a.name).unwrap();
            let c = names.iter().position(|n| *n == b.name).unwrap();
            assert!(
                (matrix[i][j] - residual[r][c].as_f64().unwrap()).abs() < 1e-12,
                "residual {}/{}: {} != {}",
                a.name,
                b.name,
                matrix[i][j],
                residual[r][c]
            );
        }
    }
}
fn assert_outputs(sample: &Sample, expected: &Value) {
    for column in expected["streams"][0]["columns"].as_array().unwrap() {
        let name = column["name"].as_str().unwrap();
        let index = sample
            .data()
            .channels
            .iter()
            .position(|c| c.name == name)
            .unwrap();
        let wanted = column["f64_values"].as_array().unwrap();
        assert_eq!(sample.data().columns[index].len(), wanted.len());
        for (a, b) in sample.data().columns[index].iter().zip(wanted) {
            assert_close(f64::from(*a), b.as_f64().unwrap(), name);
        }
    }
}

#[test]
fn authored_live_spectral_archives_restore_distinct_local_and_applied_models() {
    for (name, case) in manifest()["fixtures"].as_object().unwrap() {
        let temp = tempfile::tempdir().unwrap();
        let source = fixtures().join(name);
        let destination = temp.path().join("live.flowforge");
        let original = std::fs::read(&source).unwrap();
        let imported = ncf_workspace::import_live_spectral(&source, &destination)
            .unwrap_or_else(|e| panic!("{name}: {e}"));
        let report = serde_json::to_value(imported).unwrap()["spectral_restoration"].clone();
        let owner = report["owners"]
            .as_array()
            .unwrap()
            .iter()
            .find(|o| o["owner_group_id"] == 101)
            .unwrap();
        assert_eq!(owner["status"], case["status"], "{name}: {owner}");
        let eligible = case["status"] == "restored";
        if !eligible {
            assert!(!owner["reason"].as_str().unwrap().is_empty());
        }
        let project = Project::open(&destination, false).unwrap();
        let (session, _) = project.load_workspace(None).unwrap();
        assert_eq!(session.samples.len(), 4);
        assert_eq!(session.spectral_specimens.len(), usize::from(eligible));
        let mut actual_updated = owner["updated_sample_ids"]
            .as_array()
            .unwrap()
            .iter()
            .map(|id| {
                let sample = session
                    .samples
                    .iter()
                    .find(|s| s.id == id.as_str().unwrap())
                    .unwrap();
                metadata(sample)["sc_id"].as_i64().unwrap()
            })
            .collect::<Vec<_>>();
        let expected_order: Vec<i64> =
            serde_json::from_value(case["control_update_order"].clone()).unwrap();
        assert_eq!(
            actual_updated, expected_order,
            "{name}: native sample order"
        );
        actual_updated.sort_unstable();
        let expected_updated: Vec<i64> =
            serde_json::from_value(case["controls_updated_on_load"].clone()).unwrap();
        assert_eq!(
            actual_updated, expected_updated,
            "{name}: publication members"
        );
        assert_eq!(
            owner["controls_updated_on_load"],
            actual_updated.len(),
            "{name}: publication count"
        );
        for sample in &session.samples {
            let meta = metadata(sample);
            let sc = meta["sc_id"].as_i64().unwrap();
            let wanted = &case["samples"][sc.to_string()];
            assert_eq!(meta["graph_sha256"], wanted["source"]["graph_sha256"]);
            assert_eq!(meta["spectral_restoration"], report);
            assert_eq!(
                sample.spectral_control.is_some(),
                eligible && sc != 13,
                "{name}/{sc}"
            );
            assert!(sample.ordinary_source.is_none());
            assert!(sample.compensation_source_id.is_none());
            for (column, expected) in sample.original.columns.iter().zip(
                wanted["source"]["streams"][0]["columns"]
                    .as_array()
                    .unwrap(),
            ) {
                let words = expected["restored_f32_le_words"].as_array().unwrap();
                assert_eq!(column.len(), words.len());
                for (a, b) in column.iter().zip(words) {
                    let hex = a
                        .to_le_bytes()
                        .iter()
                        .map(|v| format!("{v:02x}"))
                        .collect::<String>();
                    assert_eq!(hex, b.as_str().unwrap(), "{name}/{sc}: raw words");
                }
            }
            let detector_names = sample
                .original
                .channels
                .iter()
                .map(|c| c.name.clone())
                .collect::<Vec<_>>();
            assert_model(
                sample.compensation_state.as_ref().unwrap(),
                &detector_names,
                &wanted["expected_recipe"],
                &wanted["expected_residual_matrix"],
            );
            assert_outputs(sample, &wanted["expected_residual"]);
            if let Some(control) = &sample.spectral_control {
                assert_model(
                    control.source_model.as_ref().unwrap(),
                    &detector_names,
                    &wanted["local_recipe"],
                    &wanted["local_residual"],
                );
                assert!(control.saved_assembly.is_some());
            }
        }
        if eligible {
            let cfg = &session.spectral_specimens[0].config;
            assert_eq!(cfg.members.len(), 3);
            let native = cfg.native_projection.as_ref().unwrap();
            assert_eq!(
                serde_json::to_value(&native.saved_library_sources).unwrap(),
                case["frozen_library_sources"],
                "{name}: saved library selections preserve owner columns during load"
            );
            let libraries: Vec<_> = case["libraries"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|row| row["eligible"] == true)
                .collect();
            assert_eq!(cfg.local_library.len(), libraries.len() * 2, "{name}");
            assert_eq!(native.libraries.len(), libraries.len() * 2, "{name}");
            for library in libraries {
                for (pulse, suffix) in [("height", "-H"), ("area", "-A")] {
                    let dye = library["dye"].as_str().unwrap();
                    let output = format!("{dye}{suffix}");
                    let setup_id = format!("ncf-library-101-{}-{output}", library["row_index"]);
                    let saved = cfg
                        .local_library
                        .iter()
                        .find(|s| s.setup_id == setup_id)
                        .unwrap_or_else(|| panic!("{name}: missing {setup_id}"));
                    assert_eq!(saved.entry.spectra.len(), 1);
                    let spectrum = &saved.entry.spectra[0];
                    assert_eq!(spectrum.source.name, output);
                    let wanted = library["recipe"][pulse]["dyes"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|d| d["name"] == dye)
                        .unwrap();
                    for (detector, actual) in saved.entry.detectors.iter().zip(&spectrum.values) {
                        let expected = library["recipe"][pulse]["channels"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .position(|c| format!("{}{suffix}", c.as_str().unwrap()) == *detector)
                            .map_or(0., |i| wanted["values"][i].as_f64().unwrap());
                        assert!(
                            (actual - expected).abs() < 1e-12,
                            "{name}/{setup_id}/{detector}: {actual} != {expected}"
                        );
                    }
                    if library["stale_lasers"] == true {
                        let calibration =
                            serde_json::to_value(&native.libraries[&setup_id].calibration).unwrap();
                        assert_eq!(calibration["laser_powers"]["value"]["nm488"], 45.);
                        assert_eq!(
                            calibration["laser_power_percentages"]["value"]["nm488"],
                            0.25
                        );
                    }
                }
            }
            if !case["expected_common_library_qc"].is_null() {
                let gains = serde_json::to_value(&native.common.gains).unwrap();
                assert_eq!(
                    gains["height_qc"], case["expected_common_library_qc"]["height"],
                    "{name}"
                );
                assert_eq!(
                    gains["area_qc"], case["expected_common_library_qc"]["area"],
                    "{name}"
                );
            }
            let document: Value = serde_json::from_str(&session.export_project().unwrap()).unwrap();
            if name == "library-null-first-fluor-skipped.ncf" {
                // The saved null first fluorochrome prevents constructing a full
                // source registry; no new setup metadata is asserted for this file.
                assert_eq!(document["version"], 69, "{name}");
                let context = &document["session"]["spectral_specimens"][0]["config"]
                    ["native_projection"]["rebuild"];
                for field in [
                    "setup_control_order",
                    "setup_emissions",
                    "setup_source_names",
                    "setup_import_instruments",
                    "setup_library_metadata",
                    "setup_inventory_unavailable",
                ] {
                    assert!(context[field].is_null(), "{name}/{field}");
                }
            } else {
                assert_eq!(document["version"], 69, "{name}");
            }
            if name == "first-setup-row-ownership.ncf" {
                // Duplicate later setup rows do not change the first acquired
                // ownership or prevent live restore. Their ambiguous copied-row
                // inventory remains explicitly unavailable after save/reopen.
                let context = &document["session"]["spectral_specimens"][0]["config"]
                    ["native_projection"]["rebuild"];
                assert!(context["setup_control_order"].is_null());
                let reason = context["setup_inventory_unavailable"].as_str().unwrap();
                assert!(!reason.is_empty());
                let mut reopened = Session::default();
                reopened.import_project(&document.to_string()).unwrap();
                let saved: Value =
                    serde_json::from_str(&reopened.export_project().unwrap()).unwrap();
                assert_eq!(
                    saved["session"]["spectral_specimens"][0]["config"]["native_projection"]
                        ["rebuild"],
                    *context
                );
            }
            for member in &cfg.members {
                let sample = session
                    .samples
                    .iter()
                    .find(|s| s.id == member.sample_id)
                    .unwrap();
                let sc = metadata(sample)["sc_id"].as_i64().unwrap();
                assert_eq!(
                    serde_json::to_value(&member.own_sources).unwrap(),
                    case["expected_owned_sources"][sc.to_string()],
                    "{name}/{sc}: ownership must use the first applicable setup row"
                );
            }
            assert_model(
                &cfg.saved_baseline.as_ref().unwrap().model,
                &cfg.detectors,
                &case["owner_expected_recipe"],
                &case["owner_expected_residual"],
            );
            if case["laser_percent_only"] == true {
                let saved =
                    &cfg.native_projection.as_ref().unwrap().sources[&by_sc(&session, 8).id];
                let calibration = serde_json::to_value(&saved.calibration).unwrap();
                assert_eq!(calibration["laser_powers"]["value"]["nm488"], 107.25);
                assert_eq!(
                    calibration["laser_power_percentages"]["value"]["nm488"],
                    0.75
                );
            }
        }
        drop(project);
        let saved = std::fs::read(&destination).unwrap();
        assert!(ncf_workspace::import_live_spectral(&source, &destination).is_err());
        assert_eq!(std::fs::read(destination).unwrap(), saved);
        assert_eq!(std::fs::read(source).unwrap(), original);
    }
}

fn library_setup(session: &Session, row: usize, dye: &str) -> String {
    let id = format!("ncf-library-101-{row}-{dye}-H");
    assert!(session.spectral_specimens[0]
        .config
        .local_library
        .iter()
        .any(|l| l.setup_id == id));
    id
}
fn imported_fixture(name: &str, dir: &Path) -> Session {
    let destination = dir.join("imported.flowforge");
    ncf_workspace::import_live_spectral(&fixtures().join(name), &destination).unwrap();
    Project::open(&destination, false)
        .unwrap()
        .load_workspace(None)
        .unwrap()
        .0
}
fn solve(mut a: Vec<Vec<f64>>, mut b: Vec<f64>) -> Vec<f64> {
    for col in 0..b.len() {
        let pivot = (col..b.len())
            .max_by(|a1, a2| a[*a1][col].abs().total_cmp(&a[*a2][col].abs()))
            .unwrap();
        a.swap(col, pivot);
        b.swap(col, pivot);
        assert!(a[col][col].abs() > 1e-12);
        let divisor = a[col][col];
        for cell in &mut a[col][col..] {
            *cell /= divisor;
        }
        b[col] /= divisor;
        let pivot_row = a[col].clone();
        for row in 0..b.len() {
            if row == col {
                continue;
            }
            let factor = a[row][col];
            for (cell, pivot_cell) in a[row][col..].iter_mut().zip(&pivot_row[col..]) {
                *cell -= factor * pivot_cell;
            }
            b[row] -= factor * b[col];
        }
    }
    b
}
/// Independent normal-equation solver and spillover inversion, including the
/// f32 event boundary between spectral least squares and residual correction.
fn assert_independent_outputs(sample: &Sample) {
    let model = sample.compensation_state.as_ref().unwrap();
    assert_eq!(model.method, "ls");
    assert!(model.spectral_background.is_none());
    let sources = model.source_channels.as_ref().unwrap();
    let n = sources.len();
    let gram: Vec<Vec<f64>> = (0..n)
        .map(|i| {
            (0..n)
                .map(|j| model.matrix.iter().map(|r| r[i] * r[j]).sum())
                .collect()
        })
        .collect();
    for event in 0..sample.original.events() {
        let rhs: Vec<f64> = (0..n)
            .map(|i| {
                model
                    .matrix
                    .iter()
                    .zip(&model.channels)
                    .map(|(row, index)| row[i] * f64::from(sample.original.columns[*index][event]))
                    .sum()
            })
            .collect();
        let unmixed: Vec<f64> = solve(gram.clone(), rhs)
            .into_iter()
            .map(|v| f64::from(v as f32))
            .collect();
        let expected = solve(model.residual_matrix.clone().unwrap(), unmixed);
        for (source, value) in sources.iter().zip(expected) {
            let channel = sample
                .data()
                .channels
                .iter()
                .position(|c| c.name == source.name)
                .unwrap();
            assert_close(
                f64::from(sample.data().columns[channel][event]),
                value,
                &source.name,
            );
        }
    }
}

#[test]
fn imported_native_library_delete_pairs_rebuilds_qc_and_reopens_without_mutating_raw() {
    for (name, row, removed_row, distinct_names, qc_remains) in [
        ("unsupported-library.ncf", 0, 0, false, false),
        ("library-qc-complete.ncf", 0, 0, false, false),
        ("library-qc-partial-first.ncf", 0, 0, false, true),
        // Both imported rows share a dye and SourceName: requesting the second
        // still deletes the first matching row in the native dialog.
        ("library-qc-partial-first.ncf", 1, 0, false, true),
        // A distinct-name variant can actually remove the complete QC supplier.
        ("library-qc-partial-first.ncf", 1, 1, true, false),
    ] {
        let temp = tempfile::tempdir().unwrap();
        let mut session = imported_fixture(name, temp.path());
        if name == "library-qc-partial-first.ncf" {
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
            assert_eq!(
                registry.libraries[0].source_name,
                registry.libraries[1].source_name
            );
            if distinct_names {
                registry.libraries[1]
                    .source_name
                    .push_str(" distinct QC source");
            }
        }
        let raw = original_bits(&session);
        let group_id = session.spectral_specimens[0].id.clone();
        let requested_setup = library_setup(&session, row, "Z");
        let setup = library_setup(&session, removed_row, "Z");
        let sibling = setup.strip_suffix("-H").unwrap().to_owned() + "-A";
        let before = session.export_project().unwrap();
        let before_models: Vec<_> = [7, 8, 9]
            .iter()
            .map(|sc| by_sc(&session, *sc).compensation_state.clone())
            .collect();
        let unrelated = by_sc(&session, 13).compensation_state.clone();
        session
            .dispatch(
                "remove_specimen_library",
                json!({"id":group_id,"setup_id":requested_setup}),
            )
            .unwrap_or_else(|e| panic!("{name}/{row}: {e}"));
        let config = &session.spectral_specimens[0].config;
        assert!(!config
            .local_library
            .iter()
            .any(|l| l.setup_id == setup || l.setup_id == sibling));
        let native = config.native_projection.as_ref().unwrap();
        assert!(!native.libraries.contains_key(&setup));
        assert!(!native.libraries.contains_key(&sibling));
        assert!(native.saved_library_sources.is_empty());
        let qc = serde_json::to_value(&native.common.gains).unwrap();
        if qc_remains {
            assert_eq!(qc["height_qc"], json!({"BL1-H":2.,"BL2-H":3.,"BL3-H":4.}));
            assert_eq!(qc["area_qc"], json!({"BL1-A":4.,"BL2-A":3.,"BL3-A":2.}));
        } else {
            assert!(qc["height_qc"].is_null(), "{name}/{row}: {qc}");
            assert!(qc["area_qc"].is_null());
        }
        let no_z = config.local_library.is_empty();
        for (sc, old) in [7, 8, 9].iter().zip(&before_models) {
            let sample = by_sc(&session, *sc);
            let model = sample.compensation_state.as_ref().unwrap();
            let outputs = model.source_channels.as_ref().unwrap();
            assert_eq!(outputs.len(), if no_z { 4 } else { 6 });
            assert!(!sample.spectral_control.as_ref().unwrap().needs_update);
            assert!(
                !sample
                    .spectral_control
                    .as_ref()
                    .unwrap()
                    .manual_unmix_required
            );
            // X/Y detector reference columns remain control-owned, independent
            // of removing a Z library or selecting its replacement QC supplier.
            for dye in ["X-H", "Y-H", "X-A", "Y-A"] {
                let new_col = outputs.iter().position(|c| c.name == dye).unwrap();
                let old = old.as_ref().unwrap();
                let old_col = old
                    .source_channels
                    .as_ref()
                    .unwrap()
                    .iter()
                    .position(|c| c.name == dye)
                    .unwrap();
                for (a, b) in model.matrix.iter().zip(&old.matrix) {
                    assert_close(a[new_col], b[old_col], &format!("{name}/{sc}/{dye}"));
                }
            }
            assert_independent_outputs(sample);
        }
        assert_eq!(by_sc(&session, 13).compensation_state, unrelated);
        assert_eq!(original_bits(&session), raw);
        let after = session.export_project().unwrap();
        session.dispatch("undo_compensation", json!({})).unwrap();
        assert_eq!(session.export_project().unwrap(), before);
        session.dispatch("redo_compensation", json!({})).unwrap();
        assert_eq!(session.export_project().unwrap(), after);
        let saved = temp.path().join("deleted.flowforge");
        WorkspaceFiles::default().save(&session, &saved).unwrap();
        let mut reopened = Session::default();
        WorkspaceFiles::default()
            .open(&mut reopened, &saved)
            .unwrap();
        assert_eq!(reopened.export_project().unwrap(), after);
        assert_eq!(original_bits(&reopened), raw);
        Project::open(&saved, false)
            .unwrap()
            .validate_full()
            .unwrap();
    }
}

#[test]
fn imported_native_library_delete_manual_pending_syncs_model_but_withholds_events() {
    for (name, row) in [
        ("unsupported-library.ncf", 0),
        ("library-qc-partial-first.ncf", 0),
    ] {
        let temp = tempfile::tempdir().unwrap();
        let mut session = imported_fixture(name, temp.path());
        let group_id = session.spectral_specimens[0].id.clone();
        let mut config = serde_json::to_value(&session.spectral_specimens[0].config).unwrap();
        config["id"] = json!(group_id);
        for member in config["members"].as_array_mut().unwrap() {
            member["auto_update"] = json!(false);
        }
        session
            .dispatch("configure_spectral_specimen", config)
            .unwrap();
        let setup = library_setup(&session, row, "Z");
        let raw = original_bits(&session);
        let before = session.export_project().unwrap();
        session
            .dispatch(
                "remove_specimen_library",
                json!({"id":group_id,"setup_id":setup}),
            )
            .unwrap();
        for sc in [7, 8, 9] {
            let sample = by_sc(&session, sc);
            let control = sample.spectral_control.as_ref().unwrap();
            assert!(control.manual_unmix_required, "{name}/{sc}");
            assert!(control.needs_update);
            assert!(control.pending_model.is_none());
            assert_eq!(
                &sample.data().columns[..sample.original.channels.len()],
                &sample.original.columns
            );
            for channel in sample.original.channels.len()..sample.data().channels.len() {
                assert!(sample.data().require_channels(&[channel]).is_err());
                assert!(sample.data().columns[channel].is_empty());
            }
        }
        let saved = temp.path().join("pending.flowforge");
        WorkspaceFiles::default().save(&session, &saved).unwrap();
        let mut reopened = Session::default();
        WorkspaceFiles::default()
            .open(&mut reopened, &saved)
            .unwrap();
        for sc in [7, 8, 9] {
            assert!(
                by_sc(&reopened, sc)
                    .spectral_control
                    .as_ref()
                    .unwrap()
                    .manual_unmix_required
            );
        }
        reopened
            .dispatch("refresh_spectral_specimen", json!({"id":group_id}))
            .unwrap();
        for sc in [7, 8, 9] {
            assert!(
                !by_sc(&reopened, sc)
                    .spectral_control
                    .as_ref()
                    .unwrap()
                    .manual_unmix_required
            );
            assert_independent_outputs(by_sc(&reopened, sc));
        }
        assert_eq!(original_bits(&reopened), raw);
        session.dispatch("undo_compensation", json!({})).unwrap();
        assert_eq!(session.export_project().unwrap(), before);
    }
}

#[test]
fn imported_library_delete_renumbers_retained_self_source_and_requires_manual_unmix() {
    let temp = tempfile::tempdir().unwrap();
    let mut session = imported_fixture("library-duplicate-id-per-dye.ncf", temp.path());
    let group_id = session.spectral_specimens[0].id.clone();
    let mut config = serde_json::to_value(&session.spectral_specimens[0].config).unwrap();
    config["id"] = json!(group_id);
    for member in config["members"].as_array_mut().unwrap() {
        member["auto_update"] = json!(false);
    }
    session
        .dispatch("configure_spectral_specimen", config)
        .unwrap();
    let retained = library_setup(&session, 1, "Y");
    let selected_before = session.spectral_specimens[0]
        .config
        .members
        .iter()
        .find(|m| m.sample_id == by_sc(&session, 9).id)
        .unwrap()
        .overrides
        .clone();
    let native = session.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap();
    let group = native.library_groups[&retained].clone();
    let old_id = native
        .rebuild
        .as_ref()
        .unwrap()
        .source_registry
        .as_ref()
        .unwrap()
        .libraries
        .iter()
        .find(|l| l.group_id == group)
        .unwrap()
        .native_id;
    assert_eq!(old_id, 3);
    let removed = library_setup(&session, 0, "X");
    session
        .dispatch(
            "remove_specimen_library",
            json!({"id":group_id,"setup_id":removed}),
        )
        .unwrap();
    let native = session.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap();
    let new_id = native
        .rebuild
        .as_ref()
        .unwrap()
        .source_registry
        .as_ref()
        .unwrap()
        .libraries
        .iter()
        .find(|l| l.group_id == group)
        .unwrap()
        .native_id;
    assert_eq!(new_id, 2);
    assert_eq!(
        session.spectral_specimens[0]
            .config
            .members
            .iter()
            .find(|m| m.sample_id == by_sc(&session, 9).id)
            .unwrap()
            .overrides,
        selected_before
    );
    let sample = by_sc(&session, 9);
    assert!(
        sample
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
    assert!(sample
        .data()
        .require_channels(&[sample.original.channels.len()])
        .is_err());
}
