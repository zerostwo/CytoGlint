//! Recipient acquisition evidence is independent of source-control membership.
#[path = "support/spectral_schema.rs"]
mod spectral_schema;
use flow_core::session::{Sample, Session};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-native-acquisition")
}
fn manifest() -> Value {
    serde_json::from_slice(&std::fs::read(fixtures().join("manifest.json")).unwrap()).unwrap()
}
fn sample(s: &Session, sc: i64) -> &Sample {
    s.samples
        .iter()
        .find(|s| {
            serde_json::from_str::<Value>(&s.original.metadata[ncf_workspace::METADATA_KEY])
                .unwrap()["sc_id"]
                == sc
        })
        .unwrap()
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
fn values(s: &Session, expected: &Value) {
    let target = sample(s, 21);
    for col in expected["streams"][0]["columns"].as_array().unwrap() {
        let name = col["name"].as_str().unwrap();
        let i = target
            .data()
            .channels
            .iter()
            .position(|c| c.name == name)
            .unwrap();
        assert!(
            !target.data().unavailable_channels.contains_key(&i),
            "{name}"
        );
        let oracle = col["f64_values"].as_array().unwrap();
        assert_eq!(target.data().columns[i].len(), oracle.len());
        for (v, e) in target.data().columns[i].iter().zip(oracle) {
            close(f64::from(*v), e.as_f64().unwrap());
        }
    }
}
// Source assembly has a different partial-QC contract from the initial copy.
// Solve its named 3x3 (or AF-disabled 3x2) system independently, without using
// the production matrix, calibration transition or solver as an oracle.
fn partial_editor_values(s: &Session, disabled: bool, residual: bool) {
    let target = sample(s, 21);
    for (suffix, x, y, a, b, spill, background) in [
        (
            "-H",
            0.375,
            1.6875,
            4. / 75.,
            8. / 225.,
            0.2,
            [4., 1.5, 7.5],
        ),
        ("-A", 0.1875, 1.05, 0.2, 1. / 15., 0.25, [8., 3., 12.]),
    ] {
        let indices: Vec<_> = (1..=3)
            .map(|i| {
                target
                    .original
                    .channels
                    .iter()
                    .position(|c| c.name == format!("BL{i}{suffix}"))
                    .unwrap()
            })
            .collect();
        for event in 0..target.original.events() {
            let d: Vec<_> = indices
                .iter()
                .map(|i| f64::from(target.original.columns[*i][event]))
                .collect();
            let mut result = if disabled {
                // AF-disabled LS subtracts the gain-scaled detector background
                // and adds its normalization-detector value to each output.
                let d: Vec<_> = d
                    .iter()
                    .zip(background)
                    .map(|(value, bg)| value - bg)
                    .collect();
                let rhs1 = d[0] + x * d[2];
                let rhs2 = d[1] + y * d[2];
                vec![
                    ((1. + y * y) * rhs1 - x * y * rhs2) / (1. + x * x + y * y) + background[0],
                    ((1. + x * x) * rhs2 - x * y * rhs1) / (1. + x * x + y * y) + background[1],
                ]
            } else {
                let af = (d[2] - x * d[0] - y * d[1]) / (1. - x * a - y * b);
                vec![d[0] - a * af, d[1] - b * af, af]
            };
            for value in &mut result {
                *value = f64::from(*value as f32);
            }
            if !disabled && residual {
                result[0] -= spill * result[2];
            }
            for (name, expected) in ["X", "Y", "AF"].into_iter().zip(result) {
                let i = target
                    .data()
                    .channels
                    .iter()
                    .position(|c| c.name == format!("{name}{suffix}"))
                    .unwrap();
                assert!(!target.data().unavailable_channels.contains_key(&i));
                let actual = f64::from(target.data().columns[i][event]);
                assert!((actual-expected).abs() <= 3e-5+3e-6*expected.abs(),
                    "partial editor {name}{suffix} event {event} disabled={disabled}: {actual} != {expected}; model={:?}", target.compensation_state);
            }
        }
    }
}
fn raw(s: &Session) -> Vec<u32> {
    s.samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
        .collect()
}
fn copy(s: &mut Session, kind: &str, scope: &str) -> Result<Value, String> {
    let target = sample(s, 21).id.clone();
    let source = sample(s, 9).id.clone();
    if kind == "sample" {
        s.dispatch(
            "share_compensation",
            json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":scope}),
        )
    } else {
        s.dispatch("copy_specimen_compensation",json!({"source_kind":"spectral_specimen","specimen_id":s.spectral_specimens[0].id,"target_ids":[target],"scope":scope}))
    }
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
fn history(s: &mut Session, before: &str, after: &str) {
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
}
fn full(s: &Session, source: &str, receiver: &str) -> f64 {
    let target = serde_json::to_value(sample(s, 21)).unwrap();
    let residual = &target["native_residual_snapshot"]["residual"];
    let names = residual["source_names"].as_array().unwrap();
    residual["matrix"][names.iter().position(|n| n == receiver).unwrap()]
        [names.iter().position(|n| n == source).unwrap()]
    .as_f64()
    .unwrap()
}

#[test]
fn ordinary_recipient_preserves_own_source_bound_context_without_control_enrollment() {
    for (name, case) in manifest()["fixtures"].as_object().unwrap() {
        let dir = tempfile::tempdir().unwrap();
        let s = imported(name, dir.path());
        let target = sample(&s, 21);
        let id = &target.id;
        assert!(target.spectral_control.is_none());
        assert!(!s.spectral_specimens[0]
            .config
            .members
            .iter()
            .any(|m| &m.sample_id == id));
        assert!(!s.spectral_specimens[0]
            .config
            .native_projection
            .as_ref()
            .unwrap()
            .recipients
            .contains_key(id));
        let acq = serde_json::to_value(target.native_acquisition.as_ref().unwrap()).unwrap();
        assert_eq!(
            acq,
            serde_json::from_str::<Value>(
                &target.original.metadata["$FLOWFORGE_NATIVE_ACQUISITION"]
            )
            .unwrap()
        );
        if name == "unknown-gains.ncf" {
            assert_eq!(acq["channel_gains"]["status"], "invalid");
        } else {
            assert_eq!(acq["channel_gains"]["value"], case["expected_gains"]);
        }
        assert_eq!(acq["laser_powers"]["value"], case["expected_laser_powers"]);
        assert_eq!(
            acq["laser_power_percentages"]["value"],
            case["expected_laser_percentages"]
        );
        for (field, pulse, suffix) in [("height_qc", "height", "-H"), ("area_qc", "area", "-A")] {
            if case["expected_qc"][pulse].is_null() {
                assert_eq!(acq[field]["status"], "null");
            } else {
                for (i, v) in case["expected_qc"][pulse]
                    .as_array()
                    .unwrap()
                    .iter()
                    .enumerate()
                {
                    close(
                        acq[field]["value"][format!("BL{}{suffix}", i + 1)]
                            .as_f64()
                            .unwrap(),
                        v.as_f64().unwrap(),
                    );
                }
            }
        }
        assert_ne!(
            acq["provenance"]["graph_sha256"],
            serde_json::to_value(sample(&s, 9).native_acquisition.as_ref().unwrap()).unwrap()
                ["provenance"]["graph_sha256"]
        );
        let saved: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
        assert_eq!(saved["version"], 69);
        assert_eq!(spectral_schema::historical(&saved, 68)["version"], 68);
        reopen(&s, dir.path());
    }
}

fn copy_cases(kind: &str) {
    let manifest = manifest();
    for name in [
        "same-gain-null-qc.ncf",
        "different-gain-null-qc.ncf",
        "different-gain-partial-qc.ncf",
        "different-gain-complete-qc.ncf",
        "percent-only.ncf",
    ] {
        {
            for scope in ["all", "reference"] {
                let dir = tempfile::tempdir().unwrap();
                let mut s = imported(name, dir.path());
                as_historical_v2(&mut s);
                let case = &manifest["fixtures"][name];
                let source = serde_json::to_value(sample(&s, 9)).unwrap();
                let acquisition = sample(&s, 21).native_acquisition.clone();
                let config = s.spectral_specimens[0].config.clone();
                let bits = raw(&s);
                let before = s.export_project().unwrap();
                copy(&mut s, kind, scope).unwrap_or_else(|e| panic!("{name} {kind} {scope}: {e}"));
                assert_eq!(raw(&s), bits);
                assert_eq!(serde_json::to_value(sample(&s, 9)).unwrap(), source);
                assert_eq!(s.spectral_specimens[0].config, config);
                assert_eq!(sample(&s, 21).native_acquisition, acquisition);
                values(
                    &s,
                    &case[if scope == "all" {
                        "expected_all"
                    } else {
                        "expected_reference"
                    }],
                );
                let palette =
                    serde_json::to_value(sample(&s, 21).compensation_palette.as_ref().unwrap())
                        .unwrap();
                assert!(
                    palette["frozen"].is_object(),
                    "{name} {kind} {scope}: executable alternatives required"
                );
                let expected_h = if scope == "all" { 0.2 } else { 0. };
                let expected_a = if scope == "all" { 0.25 } else { 0. };
                close(full(&s, "AF-H", "X-H"), expected_h);
                close(full(&s, "AF-A", "X-A"), expected_a);
                let after = s.export_project().unwrap();
                history(&mut s, &before, &after);
                s = reopen(&s, dir.path());
                let target = sample(&s, 21).id.clone();
                s.dispatch("apply_copied_references",json!({"sample_id":target,"active_owner":palette["active_owner"],"disabled_sources":["AF-H","AF-A"],"selections":[]})).unwrap_or_else(|e|panic!("{name} {kind} {scope} disable: {e}"));
                if name == "different-gain-partial-qc.ncf" {
                    partial_editor_values(&s, true, scope == "all");
                } else {
                    values(&s, &case["expected_disabled"]);
                }
                close(full(&s, "AF-H", "X-H"), expected_h);
                close(full(&s, "AF-A", "X-A"), expected_a);
                let disabled = s.export_project().unwrap();
                history(&mut s, &after, &disabled);
                s = reopen(&s, dir.path());
                s.dispatch("apply_copied_references",json!({"sample_id":target,"active_owner":palette["active_owner"],"disabled_sources":[],"selections":[]})).unwrap();
                if name == "different-gain-partial-qc.ncf" {
                    partial_editor_values(&s, false, scope == "all");
                } else {
                    values(
                        &s,
                        &case[if scope == "all" {
                            "expected_all"
                        } else {
                            "expected_reference"
                        }],
                    );
                }
                assert_eq!(raw(&s), bits);
                assert_eq!(sample(&s, 21).native_acquisition, acquisition);
                assert_eq!(serde_json::to_value(sample(&s, 9)).unwrap(), source);
                reopen(&s, dir.path());
            }
        }
    }
}

#[test]
fn historical_v2_sample_copies_adapt_own_acquisition_with_independent_oracles() {
    copy_cases("sample");
}
#[test]
fn historical_v2_specimen_copies_adapt_own_acquisition_with_independent_oracles() {
    copy_cases("specimen");
}

#[test]
fn historical_v2_source_editor_assembly_uses_partial_raw_qc_without_reference_fallback() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("different-gain-partial-qc.ncf", dir.path());
    as_historical_v2(&mut s);
    let acquisition = sample(&s, 21).native_acquisition.as_ref().unwrap();
    assert_eq!(acquisition.provenance["source_qc"]["value"]["BL1-H"], 1.);
    assert!(matches!(
        acquisition.height_qc,
        flow_core::ncf_saved_state::SavedField::Null
    ));
    let raw_before = raw(&s);
    let source_before = serde_json::to_value(sample(&s, 9)).unwrap();
    copy(&mut s, "sample", "all").unwrap();
    let before = s.export_project().unwrap();
    let id = sample(&s, 21).id.clone();
    let owner = sample(&s, 21)
        .compensation_palette
        .as_ref()
        .unwrap()
        .active_owner
        .clone();
    s.dispatch(
        "apply_copied_references",
        json!({"sample_id":id,"active_owner":owner,"disabled_sources":[],"selections":[]}),
    )
    .unwrap();
    let target = sample(&s, 21);
    let model = target.compensation_state.as_ref().unwrap();
    let cell = |detector: &str, dye: &str| {
        let row = model
            .channels
            .iter()
            .position(|i| target.original.channels[*i].name == detector)
            .unwrap();
        let col = model
            .source_channels
            .as_ref()
            .unwrap()
            .iter()
            .position(|c| c.name == dye)
            .unwrap();
        model.matrix[row][col]
    };
    // Gain-only copy first produces X=[1,0,.15], Y=[0,1,.9],
    // AF=[2/15,1/15,1]. Source assembly then applies H QC ratios
    // [1/2,2/3,5/4], retaining the native fixed normalization detector.
    close(cell("BL3-H", "X-H"), 0.375);
    close(cell("BL3-H", "Y-H"), 1.6875);
    close(cell("BL1-H", "AF-H"), 4. / 75.);
    close(cell("BL2-H", "AF-H"), 8. / 225.);
    // The empty A split does not substitute a donor's QC dictionary.
    let context = model.source_channels.as_ref().unwrap();
    assert!(context.iter().any(|c| c.name == "X-A"));
    close(full(&s, "AF-H", "X-H"), 0.2);
    close(full(&s, "AF-A", "X-A"), 0.25);
    let after = s.export_project().unwrap();
    history(&mut s, &before, &after);
    let reopened = reopen(&s, dir.path());
    assert_eq!(raw(&reopened), raw_before);
    assert_eq!(
        serde_json::to_value(sample(&reopened, 9)).unwrap(),
        source_before
    );
}

#[test]
fn unknown_gain_rejects_copy_atomically() {
    for name in ["unknown-gains.ncf"] {
        for kind in ["sample", "specimen"] {
            let dir = tempfile::tempdir().unwrap();
            let mut s = imported(name, dir.path());
            let before = s.export_project().unwrap();
            let bits = raw(&s);
            let error = copy(&mut s, kind, "all").unwrap_err();
            assert!(
                error.contains("acquisition")
                    || error.contains("reference")
                    || error.contains("spectr")
                    || error.contains("gain"),
                "{name} {kind}: {error}"
            );
            assert_eq!(s.export_project().unwrap(), before);
            assert_eq!(raw(&s), bits);
            reopen(&s, dir.path());
        }
    }
}

#[test]
fn edited_source_bound_record_and_old_schema_reject_reopen_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let s = imported("different-gain-null-qc.ncf", dir.path());
    let id = sample(&s, 21).id.clone();
    for mismatch in [true, false] {
        let mut wire: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
        if mismatch {
            let target = wire["session"]["samples"]
                .as_array_mut()
                .unwrap()
                .iter_mut()
                .find(|v| v["id"] == id)
                .unwrap();
            target["native_acquisition"]["channel_gains"]["value"]["BL1"] = json!(999.);
        } else {
            wire = spectral_schema::historical(&wire, 61);
            wire["version"] = json!(60);
        }
        let mut untouched = Session::default();
        let before = untouched.export_project().unwrap();
        let error = untouched.import_project(&wire.to_string()).unwrap_err();
        if !mismatch {
            assert!(error.contains("version 61"), "{error}");
        }
        assert_eq!(untouched.export_project().unwrap(), before);
    }
}

#[test]
fn changed_physical_laser_clears_outputs_instead_of_copying_stale_spectra() {
    for kind in ["sample", "specimen"] {
        let dir = tempfile::tempdir().unwrap();
        let mut s = imported("changed-power.ncf", dir.path());
        let before = s.export_project().unwrap();
        let bits = raw(&s);
        let donor = serde_json::to_value(sample(&s, 9)).unwrap();
        copy(&mut s, kind, "all").unwrap();
        let target = sample(&s, 21);
        let model = target.compensation_state.as_ref().unwrap();
        assert!(
            model.source_channels.as_ref().is_some_and(|v| v.is_empty()),
            "{kind}: accepted reference domain should be cleared"
        );
        for name in ["X-H", "Y-H", "AF-H", "X-A", "Y-A", "AF-A"] {
            let index = target
                .data()
                .channels
                .iter()
                .position(|c| c.name == name)
                .unwrap();
            assert!(
                target.data().unavailable_channels.contains_key(&index),
                "{kind}: {name}"
            );
            assert!(
                target.data().columns[index].is_empty(),
                "{kind}: {name} retained stale numbers"
            );
        }
        assert_eq!(raw(&s), bits);
        assert_eq!(serde_json::to_value(sample(&s, 9)).unwrap(), donor);
        let after = s.export_project().unwrap();
        history(&mut s, &before, &after);
        reopen(&s, dir.path());
    }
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
