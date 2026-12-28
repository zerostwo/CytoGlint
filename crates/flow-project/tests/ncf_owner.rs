use flow_core::typed_fcs::BatchLimits;
use flow_project::{Project, SourceDescriptor};
use rusqlite::Connection;
use serde_json::Value;
use std::path::{Path, PathBuf};

fn fixtures(directory: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures")
        .join(directory)
}
fn manifest(directory: &str) -> Value {
    serde_json::from_slice(&std::fs::read(fixtures(directory).join("manifest.json")).unwrap())
        .unwrap()
}
fn compare(bytes: &[u8], expected: &Value) {
    let expected = expected.as_array().unwrap();
    assert_eq!(bytes.len(), expected.len() * 4);
    for (word, expected) in bytes.chunks_exact(4).zip(expected) {
        let actual = f32::from_le_bytes(word.try_into().unwrap()) as f64;
        let expected = expected.as_f64().unwrap();
        assert!(
            actual.is_finite() && (actual - expected).abs() <= 2e-5 + 2e-6 * expected.abs(),
            "{actual} != {expected}"
        );
    }
}

#[test]
fn explicit_owner_ordinary_ls_wls_and_residual_match_independent_oracles() {
    let mut cases = 0;
    for directory in ["ncf-groups", "ncf-owner"] {
        for (name, case) in manifest(directory)["fixtures"].as_object().unwrap() {
            let Some(calculations) = case["expected_owner_calculations"].as_array() else {
                continue;
            };
            if calculations[0].get("residual_only").is_some() {
                continue;
            }
            cases += 1;
            let temp = tempfile::tempdir().unwrap();
            let path = temp.path().join("p.flowforge");
            let mut project = Project::create(&path).unwrap();
            let ids = project
                .import_path(
                    &fixtures(directory).join(name),
                    BatchLimits::default(),
                    |_| true,
                )
                .unwrap();
            drop(project);
            let before = std::fs::read(&path).unwrap();
            let project = Project::open(&path, false).unwrap();
            let owner = case["selected_owner_id"].as_i64().unwrap() as i32;
            for id in ids {
                let SourceDescriptor::Ncf(d) = project.descriptor(&id).unwrap() else {
                    panic!()
                };
                let expected = calculations
                    .iter()
                    .find(|v| v["sc_id"] == d.sc_id && v["sd_id"] == d.sd_id)
                    .unwrap();
                let regular = project.ncf_model_report(&id).unwrap();
                assert!(regular.model_owner_id.is_none());
                assert!(serde_json::to_value(&regular)
                    .unwrap()
                    .get("model_owner_id")
                    .is_none());
                if !expected["ordinary"].is_null() {
                    let report = project.ncf_owner_model_report(&id, owner).unwrap();
                    assert_eq!(report.model_owner_id, Some(owner));
                    assert_eq!(report.recipe, "ncf-saved-owner-operator-v1");
                    assert_eq!(report.ordinary.status, "ready");
                    assert_ne!(report.ordinary.operator, regular.ordinary.operator);
                    let stream = expected["ordinary"]["streams"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|s| s["table"] == d.source_table)
                        .unwrap();
                    for (column, wanted) in stream["columns"].as_array().unwrap().iter().enumerate()
                    {
                        let (block, read) = project
                            .read_ncf_owner_derived(&id, owner, "ordinary", column, 0..d.events)
                            .unwrap();
                        compare(block.bytes(), &wanted["f64_values"]);
                        assert_eq!(read.model_owner_id, Some(owner));
                        assert_eq!(read.document_sha256, report.document_sha256);
                        assert_eq!(read.source_sha256, report.source_sha256);
                    }
                    assert!(project
                        .read_ncf_owner_derived(&id, owner, "decoded", 0, 0..1)
                        .is_err());
                } else {
                    let local = project.ncf_spectral_report(&id).unwrap();
                    assert_ne!(local.height.status, "ready");
                    let report = project.ncf_owner_spectral_report(&id, owner).unwrap();
                    assert_eq!(report.model_owner_id, Some(owner));
                    assert_eq!(report.recipe, "ncf-saved-owner-spectral-v1");
                    for (stage, wanted, actual) in [
                        (
                            "spectral-height",
                            &expected["spectral"]["height"],
                            &report.height.status,
                        ),
                        (
                            "spectral-area",
                            &expected["spectral"]["area"],
                            &report.area.status,
                        ),
                        (
                            "spectral-residual",
                            &expected["residual"],
                            &report.residual.status,
                        ),
                    ] {
                        assert_eq!(actual, wanted["status"].as_str().unwrap());
                        if actual != "ready" {
                            assert!(project
                                .read_ncf_owner_spectral(&id, owner, stage, 0, 0..1)
                                .is_err());
                            continue;
                        }
                        let stream = wanted["streams"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .find(|s| s["table"] == d.source_table)
                            .unwrap();
                        for (column, wanted) in
                            stream["columns"].as_array().unwrap().iter().enumerate()
                        {
                            let (block, read) = project
                                .read_ncf_owner_spectral(&id, owner, stage, column, 0..d.events)
                                .unwrap();
                            compare(block.bytes(), &wanted["f64_values"]);
                            assert_eq!(read.model_owner_id, Some(owner));
                            assert_eq!(read.document_sha256, report.document_sha256);
                            assert_eq!(read.source_sha256, report.source_sha256);
                            if stage == "spectral-residual" && report.area.status == "ready" {
                                assert_eq!(read.solves.len(), 2);
                            }
                            let (part, _) = project
                                .read_ncf_owner_spectral(&id, owner, stage, column, 1..d.events)
                                .unwrap();
                            assert_eq!(part.bytes(), &block.bytes()[4..]);
                        }
                    }
                }
                for invalid in [0, 10, 9001, 9999] {
                    assert!(project.ncf_owner_model_report(&id, invalid).is_err());
                    assert!(project.ncf_owner_spectral_report(&id, invalid).is_err());
                }
            }
            project.validate_full().unwrap();
            drop(project);
            assert_eq!(std::fs::read(path).unwrap(), before);
        }
    }
    assert_eq!(cases, 6);
}

#[test]
fn owner_lookup_never_borrows_another_sources_model_or_fabricates_missing_models() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("p.flowforge");
    let mut project = Project::create(&path).unwrap();
    let valid = project
        .import_path(
            &fixtures("ncf-groups").join("ordinary-linked-independent.ncf"),
            BatchLimits::default(),
            |_| true,
        )
        .unwrap();
    let missing = project
        .import_path(
            &fixtures("ncf-groups").join("null-owner-compensation.ncf"),
            BatchLimits::default(),
            |_| true,
        )
        .unwrap();
    assert_eq!(
        project
            .ncf_owner_model_report(&valid[0], 101)
            .unwrap()
            .ordinary
            .status,
        "ready"
    );
    let report = project.ncf_owner_model_report(&missing[0], 101).unwrap();
    assert_eq!(report.ordinary.status, "absent");
    assert!(report.model.is_none());
    assert!(project
        .read_ncf_owner_derived(&missing[0], 101, "ordinary", 0, 0..1)
        .is_err());
    assert!(project
        .read_ncf_owner_spectral(&missing[0], 101, "spectral-height", 0, 0..1)
        .is_err());
    for name in [
        "missing-document.ncf",
        "null-root.ncf",
        "duplicate-group-id.ncf",
        "parent-mismatch.ncf",
    ] {
        let ids = project
            .import_path(
                &fixtures("ncf-groups").join(name),
                BatchLimits::default(),
                |_| true,
            )
            .unwrap();
        assert!(
            project.ncf_owner_model_report(&ids[0], 101).is_err(),
            "{name}"
        );
        assert!(
            project.ncf_owner_spectral_report(&ids[0], 101).is_err(),
            "{name}"
        );
        assert!(
            project
                .read_ncf_owner_derived(&ids[0], 101, "ordinary", 0, 0..1)
                .is_err(),
            "{name}"
        );
    }
    assert!(project
        .read_ncf_owner_derived(&valid[0], 101, "ordinary", 0, 0..1_048_577)
        .is_err());
    let reversed = std::ops::Range { start: 2, end: 1 };
    assert!(project
        .read_ncf_owner_derived(&valid[0], 101, "ordinary", 0, reversed)
        .is_err());
}

#[test]
fn saved_owner_residual_accepts_pre_residual_dyes_but_refuses_already_final_values() {
    for name in ["owner-only-unmixed.ncf", "owner-already-final.ncf"] {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("p.flowforge");
        let mut project = Project::create(&path).unwrap();
        let ids = project
            .import_path(
                &fixtures("ncf-owner").join(name),
                BatchLimits::default(),
                |_| true,
            )
            .unwrap();
        let manifest = manifest("ncf-owner");
        let expected =
            &manifest["fixtures"][name]["expected_owner_calculations"][0]["residual_only"];
        let before = std::fs::read(&path).unwrap();
        for id in ids {
            let SourceDescriptor::Ncf(d) = project.descriptor(&id).unwrap() else {
                panic!()
            };
            let report = project.ncf_owner_model_report(&id, 102).unwrap();
            assert_eq!(report.ordinary.status, "not_applicable");
            assert!(project
                .read_ncf_owner_spectral(&id, 102, "spectral-height", 0, 0..1)
                .is_err());
            if name == "owner-already-final.ncf" {
                assert_eq!(report.residual.status, "not_applicable");
                assert!(project
                    .read_ncf_owner_derived(&id, 102, "residual", 0, 0..1)
                    .is_err());
            } else {
                assert_eq!(report.residual.status, "ready");
                let stream = expected["streams"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|s| s["table"] == d.source_table)
                    .unwrap();
                for (column, wanted) in stream["columns"].as_array().unwrap().iter().enumerate() {
                    let (block, read) = project
                        .read_ncf_owner_derived(&id, 102, "residual", column, 0..d.events)
                        .unwrap();
                    compare(block.bytes(), &wanted["f64_values"]);
                    assert_eq!(read.model_owner_id, Some(102));
                }
            }
        }
        drop(project);
        assert_eq!(std::fs::read(path).unwrap(), before);
    }
}

#[test]
fn cross_pulse_owner_residual_is_bounded_across_batch_boundary() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("large.ncf");
    std::fs::copy(
        fixtures("ncf-owner").join("owner-ls-cross-pulse.ncf"),
        &source,
    )
    .unwrap();
    let sql = Connection::open(&source).unwrap();
    let count = 65_539;
    let raw: Vec<u8> = [12_f32, 6., 5., 15., 7., 9., 1.]
        .iter()
        .flat_map(|v| (0..count).flat_map(move |_| v.to_le_bytes()))
        .collect();
    sql.execute("DELETE FROM SampleDataData", []).unwrap();
    sql.execute("INSERT INTO SampleDataData VALUES(91,0,?1)", [raw])
        .unwrap();
    sql.execute("UPDATE SampleData SET Events=?1", [count])
        .unwrap();
    drop(sql);
    let path = temp.path().join("p.flowforge");
    let mut project = Project::create(&path).unwrap();
    let ids = project
        .import_path(&source, BatchLimits::default(), |_| true)
        .unwrap();
    let id = ids.iter().find(|id| matches!(project.descriptor(id).unwrap(), SourceDescriptor::Ncf(d) if d.source_table == "SampleDataData")).unwrap();
    let before = std::fs::read(&path).unwrap();
    let (one, _) = project
        .read_ncf_owner_spectral(id, 102, "spectral-residual", 0, 0..1)
        .unwrap();
    let (full, report) = project
        .read_ncf_owner_spectral(id, 102, "spectral-residual", 0, 0..count as u64)
        .unwrap();
    assert!(full.bytes().chunks_exact(4).all(|v| v == one.bytes()));
    assert_eq!(report.batches, 2);
    assert_eq!(report.solves.len(), 4);
    assert_eq!(report.source_channels.len(), 6);
    assert_eq!(report.chunks_read, 12);
    let (empty, _) = project
        .read_ncf_owner_spectral(id, 102, "spectral-residual", 0, count as u64..count as u64)
        .unwrap();
    assert!(empty.bytes().is_empty());
    assert!(project
        .read_ncf_owner_spectral(id, 102, "spectral-height", 0, 0..u64::MAX)
        .is_err());
    drop(project);
    assert_eq!(std::fs::read(path).unwrap(), before);
}
