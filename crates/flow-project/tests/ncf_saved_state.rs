use flow_core::{ncf_compensation, typed_fcs::BatchLimits};
use flow_project::{Project, SourceDescriptor};
use serde_json::Value;
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-state")
}
fn manifest() -> Value {
    serde_json::from_slice(&std::fs::read(fixtures().join("manifest.json")).unwrap()).unwrap()
}
fn assert_matrix(actual: &Value, expected: &Value) {
    for key in [
        "parameters",
        "negative_inverse",
        "disabled_parameters",
        "hidden_parameters",
    ] {
        assert_eq!(actual[key], expected[key], "{key}");
    }
}
fn assert_model(actual: &Value, expected: &Value) {
    assert_eq!(actual["id"], expected["id"]);
    assert_eq!(actual["unmix_type"], expected["unmix_type"]);
    assert_eq!(actual["flags"], expected["flags"]);
    for key in ["ordinary", "residual"] {
        if expected["slots"][key]["status"] == "ready" {
            assert_matrix(&actual[key], &expected["slots"][key]);
        }
    }
    for (name, oracle) in [
        ("auto_ordinary", "auto_calculated"),
        ("control_ordinary", "control_ordinary"),
        ("control_auto_ordinary", "control_auto_calculated"),
        ("control_residual", "control_residual"),
        ("control_spectral", "control_references"),
        ("manual_validate_parameters", "manual_validate_parameters"),
    ] {
        let expected = &expected["slots"][oracle];
        let saved = &actual["saved_states"][name];
        let state = expected["status"].as_str().unwrap();
        assert_eq!(
            saved["status"],
            if matches!(state, "empty" | "ready") {
                "decoded"
            } else {
                state
            },
            "{name}"
        );
        if state == "invalid" {
            assert!(!saved["error"].as_str().unwrap().is_empty());
        }
        if !matches!(state, "empty" | "ready") {
            continue;
        }
        let value = &saved["value"];
        match name {
            "manual_validate_parameters" => assert_eq!(value, &expected["values"]),
            "control_spectral" => {
                for pulse in ["height", "area"] {
                    let recipe = &expected["recipe"][pulse];
                    if recipe.is_null() {
                        assert!(value[pulse].is_null());
                        continue;
                    }
                    assert_eq!(value[pulse]["channels"], recipe["channels"]);
                    let spectra = value[pulse]["spectra"].as_array().unwrap();
                    let dyes = recipe["dyes"].as_array().unwrap();
                    assert_eq!(spectra.len(), dyes.len());
                    for (s, d) in spectra.iter().zip(dyes) {
                        assert_eq!(s["dye"], d["name"]);
                        assert_eq!(s["values"], d["values"]);
                    }
                }
            }
            _ => assert_matrix(value, expected),
        }
    }
}

#[test]
fn saved_baselines_preserve_missing_null_empty_invalid_and_manual_states() {
    let m = manifest();
    for (name, case) in m["fixtures"].as_object().unwrap() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("p.flowforge");
        let mut project = Project::create(&path).unwrap();
        let ids = project
            .import_path(&fixtures().join(name), BatchLimits::default(), |_| true)
            .unwrap();
        for (graph, expected) in case["graph_blobs"]
            .as_array()
            .unwrap()
            .iter()
            .zip(case["expected_samples"].as_array().unwrap())
        {
            let model = ncf_compensation::inspect_graph(
                &std::fs::read(fixtures().join(graph["file"].as_str().unwrap())).unwrap(),
            )
            .unwrap();
            assert_model(&serde_json::to_value(model).unwrap(), &expected["embedded"]);
        }
        drop(project);
        let original = std::fs::read(&path).unwrap();
        let project = Project::open(&path, false).unwrap();
        for id in ids {
            let SourceDescriptor::Ncf(d) = project.descriptor(&id).unwrap() else {
                panic!()
            };
            let expected = case["expected_samples"]
                .as_array()
                .unwrap()
                .iter()
                .find(|e| e["sc_id"] == d.sc_id && e["sd_id"] == d.sd_id)
                .unwrap();
            let report = project.ncf_model_report(&id).unwrap();
            assert_eq!(
                report.projection_status, "decoded",
                "{name}: {:?}",
                report.projection_error
            );
            assert_model(
                &serde_json::to_value(report.model.as_ref().unwrap()).unwrap(),
                &expected["after_legacy"],
            );
            assert_eq!(report.saved_stages.len(), 4);
            for (stage, projected) in &report.saved_stages {
                if !matches!(projected.status.as_str(), "ready" | "partial") {
                    assert!(
                        project.read_ncf_derived(&id, stage, 0, 0, 1).is_err(),
                        "{name}: {stage}"
                    );
                }
            }
            if let Some(owners) = case["expected_owners"].as_object() {
                for (owner, expected) in owners {
                    let report = project
                        .ncf_owner_model_report(&id, owner.parse().unwrap())
                        .unwrap();
                    assert_model(
                        &serde_json::to_value(report.model.unwrap()).unwrap(),
                        expected,
                    );
                }
            }
        }
        project.validate_full().unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), original);
    }
}

#[test]
fn baseline_inspection_never_replaces_applied_outputs_and_keeps_range_identity() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    let mut project = Project::create(&path).unwrap();
    let ids = project
        .import_path(
            &fixtures().join("manual-pending-flags.ncf"),
            BatchLimits::default(),
            |_| true,
        )
        .unwrap();
    for id in ids {
        let SourceDescriptor::Ncf(d) = project.descriptor(&id).unwrap() else {
            panic!()
        };
        let before = project
            .read_ncf_derived(&id, "ordinary", 0, 0, d.events as usize)
            .unwrap()
            .0;
        let report = serde_json::to_value(project.ncf_model_report(&id).unwrap()).unwrap();
        for stage in ["auto-ordinary", "control-ordinary", "control-auto-ordinary"] {
            let (block, provenance) = project
                .read_ncf_derived(&id, stage, 0, 0, d.events as usize)
                .unwrap();
            assert_ne!(block.bytes(), before.bytes());
            assert_eq!(provenance.recipe, "ncf-saved-state-operator-v1");
            assert_eq!(provenance.stage, stage);
            let (range, part) = project.read_ncf_derived(&id, stage, 0, 1, 1).unwrap();
            assert_eq!(range.bytes(), &block.bytes()[4..8]);
            assert_eq!(part.first_event, 1);
            assert!(project
                .read_ncf_derived(&id, stage, 0, d.events, 1)
                .is_err());
            assert!(project.read_ncf_derived(&id, stage, 999, 0, 1).is_err());
        }
        assert_eq!(
            project
                .read_ncf_derived(&id, "ordinary", 0, 0, d.events as usize)
                .unwrap()
                .0
                .bytes(),
            before.bytes()
        );
        assert_eq!(
            serde_json::to_value(project.ncf_model_report(&id).unwrap()).unwrap(),
            report
        );
    }
}

#[test]
fn identical_legacy_owner_ids_in_distinct_sources_keep_distinct_baselines() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    let mut p = Project::create(&path).unwrap();
    let a = p
        .import_path(
            &fixtures().join("owner-source-a.ncf"),
            BatchLimits::default(),
            |_| true,
        )
        .unwrap();
    let b = p
        .import_path(
            &fixtures().join("owner-source-b.ncf"),
            BatchLimits::default(),
            |_| true,
        )
        .unwrap();
    let first = p.ncf_owner_model_report(&a[0], 101).unwrap();
    let second = p.ncf_owner_model_report(&b[0], 101).unwrap();
    assert_ne!(first.document_sha256, second.document_sha256);
    assert_ne!(
        first.saved_stages["auto-ordinary"].operator,
        second.saved_stages["auto-ordinary"].operator
    );
    let x = p
        .read_ncf_owner_derived(&a[0], 101, "auto-ordinary", 0, 0..1)
        .unwrap();
    let y = p
        .read_ncf_owner_derived(&b[0], 101, "auto-ordinary", 0, 0..1)
        .unwrap();
    assert_ne!(x.0.bytes(), y.0.bytes());
    assert_eq!(x.1.recipe, "ncf-saved-owner-state-operator-v1");
    assert_eq!(x.1.model_owner_id, Some(101));
    assert!(p
        .read_ncf_owner_derived(&a[0], 999, "auto-ordinary", 0, 0..1)
        .is_err());
}

#[test]
fn saved_matrix_outputs_match_independent_oracles_in_both_event_streams() {
    let m = manifest();
    let mut checked = 0;
    for (name, case) in m["fixtures"].as_object().unwrap() {
        let temp = tempfile::tempdir().unwrap();
        let mut p = Project::create(&temp.path().join("p.flowforge")).unwrap();
        let ids = p
            .import_path(&fixtures().join(name), BatchLimits::default(), |_| true)
            .unwrap();
        for id in ids {
            let SourceDescriptor::Ncf(d) = p.descriptor(&id).unwrap() else {
                panic!()
            };
            let mut requests: Vec<(Option<i32>, &str, &Value)> = case["expected_saved_ordinary"]
                .as_object()
                .unwrap()
                .iter()
                .map(|(s, v)| (None, s.as_str(), v))
                .collect();
            if let Some(v) = case.get("expected_control_residual") {
                requests.push((None, "control-residual", v));
            }
            if let Some(owners) = case["expected_owner_saved_ordinary"].as_object() {
                for (owner, stages) in owners {
                    for (stage, expected) in stages.as_object().unwrap() {
                        requests.push((Some(owner.parse().unwrap()), stage, expected));
                    }
                }
            }
            if let Some(owners) = case["expected_owner_control_residual"].as_object() {
                for (owner, expected) in owners {
                    requests.push((Some(owner.parse().unwrap()), "control-residual", expected));
                }
            }
            for (owner, stage, expected) in requests {
                let read = |column| match owner {
                    Some(owner) => p.read_ncf_owner_derived(&id, owner, stage, column, 0..d.events),
                    None => p.read_ncf_derived(&id, stage, column, 0, d.events as usize),
                };
                if expected["status"] != "ready" {
                    assert!(read(0).is_err(), "{name}: {stage}");
                    continue;
                }
                let stream = expected["streams"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|s| s["table"] == d.source_table)
                    .unwrap();
                for (column, wanted) in stream["columns"].as_array().unwrap().iter().enumerate() {
                    let (bytes, report) = read(column).unwrap();
                    assert_eq!(report.model_owner_id, owner);
                    assert_eq!(report.stage, stage);
                    for (word, expected) in bytes
                        .bytes()
                        .chunks_exact(4)
                        .zip(wanted["f64_values"].as_array().unwrap())
                    {
                        let actual = f64::from(f32::from_le_bytes(word.try_into().unwrap()));
                        let expected = expected.as_f64().unwrap();
                        assert!(
                            (actual - expected).abs() < 2e-5 + 2e-6 * expected.abs(),
                            "{name}: {stage}: {actual} != {expected}"
                        );
                        checked += 1;
                    }
                }
            }
        }
    }
    assert_eq!(checked, 410);
}
