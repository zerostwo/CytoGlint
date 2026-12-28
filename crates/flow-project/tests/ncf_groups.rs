use flow_core::typed_fcs::BatchLimits;
use flow_project::{Project, SourceDescriptor};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ncf-groups")
}
fn manifest() -> Value {
    serde_json::from_slice(&std::fs::read(fixtures().join("manifest.json")).unwrap()).unwrap()
}

#[test]
fn archived_hierarchy_and_membership_match_independent_oracles_without_mutation() {
    for (name, case) in manifest()["fixtures"].as_object().unwrap() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("project.flowforge");
        let mut project = Project::create(&path).unwrap();
        let ids = project
            .import_path(&fixtures().join(name), BatchLimits::default(), |_| true)
            .unwrap_or_else(|e| panic!("{name}: {e}"));
        let original = std::fs::read(&path).unwrap();
        let source_values = project.validate_full().unwrap().source_values;
        for id in ids {
            let SourceDescriptor::Ncf(d) = project.descriptor(&id).unwrap() else {
                panic!()
            };
            let sample = case["samples"]
                .as_array()
                .unwrap()
                .iter()
                .find(|s| s["sc_id"] == d.sc_id && s["sd_id"] == d.sd_id)
                .unwrap();
            let report = project.ncf_group_report(&id).unwrap();
            let actual = serde_json::to_value(&report).unwrap();
            assert_eq!(
                actual["source_group_id"], sample["source_group_id"],
                "{name}"
            );
            assert_eq!(
                actual["sample_link_enabled"], sample["sample_enable_link"],
                "{name}"
            );
            assert_eq!(report.document_sha256, d.document_sha256);
            assert_eq!(report.graph_sha256.len(), 64);
            let expected = case["expected_groups"].as_str().unwrap();
            assert_eq!(
                report.projection_status,
                if expected == "ready" {
                    "decoded"
                } else {
                    expected
                },
                "{name}: {report:?}"
            );
            if expected == "ready" {
                let groups = report.groups.as_ref().unwrap();
                let nodes = case["expected_nodes"].as_array().unwrap();
                assert_eq!(groups.nodes.len(), nodes.len());
                for (node, wanted) in groups.nodes.iter().zip(nodes) {
                    assert_eq!(json!(node.id), wanted["id"], "{name}");
                    assert_eq!(json!(node.parent_id), wanted["parent_id"], "{name}");
                    assert_eq!(json!(node.name), wanted["name"], "{name}");
                    assert_eq!(node.kind, wanted["kind"], "{name}");
                    if let Some(specimen) = &node.specimen {
                        assert_eq!(json!(specimen.specimen_id), wanted["specimen_id"], "{name}");
                        assert_eq!(
                            json!(specimen.control_type),
                            wanted["control_type"],
                            "{name}"
                        );
                        assert_eq!(
                            specimen.effective_control_type, wanted["effective_control_type"],
                            "{name}"
                        );
                        assert_eq!(
                            json!(specimen.flags.control),
                            wanted["legacy_flag_control"],
                            "{name}"
                        );
                        assert_eq!(
                            json!((1..=4).contains(&specimen.effective_control_type)),
                            wanted["flag_control"],
                            "{name}"
                        );
                        assert_eq!(
                            json!(specimen.saved_enable_link),
                            wanted["owner_enable_link"],
                            "{name}"
                        );
                    }
                }
                let membership = match sample["expected_membership"].as_str().unwrap() {
                    "specimen" => "matched",
                    "group" => "not_specimen",
                    "absent" => "missing_group_id",
                    "unresolved" => "unknown_group",
                    v => panic!("{v}"),
                };
                assert_eq!(report.membership_status, membership, "{name}");
                if let Some(owner) = report.specimen_group_id {
                    let wanted = nodes.iter().find(|n| n["id"] == owner).unwrap();
                    assert_eq!(
                        json!(report.linked_control_id),
                        wanted["linked_control_specimen_id"],
                        "{name}"
                    );
                    if wanted["linked_control_selection"] == "unknown" {
                        assert!(report.linked_control_error.is_some());
                    } else {
                        assert!(report.linked_control_error.is_none(), "{name}: {report:?}");
                    }
                }
            } else {
                assert!(report.groups.is_none());
                assert_eq!(report.membership_status, "unresolved");
                assert_eq!(report.projection_error.is_some(), expected == "invalid");
            }
            assert_eq!(
                report.binding_status,
                if !report.sample_link_enabled.unwrap() {
                    "detached"
                } else if report.linked_control_id.is_some() {
                    "saved_candidate"
                } else {
                    "unresolved"
                }
            );
            // An unreadable hierarchy does not hide or replace valid source words.
            for (index, column) in sample["streams"]
                .as_array()
                .unwrap()
                .iter()
                .find(|s| s["table"] == d.source_table)
                .unwrap()["columns"]
                .as_array()
                .unwrap()
                .iter()
                .enumerate()
            {
                let (block, _) = project
                    .read_range(&id, index, 0, d.events as usize)
                    .unwrap();
                let hex: String = block.bytes().iter().map(|b| format!("{b:02x}")).collect();
                assert_eq!(hex, column["source_raw_le_hex"], "{name}");
            }
        }
        assert_eq!(
            project.validate_full().unwrap().source_values,
            source_values
        );
        drop(project);
        assert_eq!(std::fs::read(path).unwrap(), original, "{name}");
    }
}

#[test]
fn overlapping_legacy_ids_remain_scoped_to_the_original_source_document() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("project.flowforge");
    let mut project = Project::create(&path).unwrap();
    let first = project
        .import_path(
            &fixtures().join("legacy-control-flag.ncf"),
            BatchLimits::default(),
            |_| true,
        )
        .unwrap();
    let second = project
        .import_path(
            &fixtures().join("unknown-control-type.ncf"),
            BatchLimits::default(),
            |_| true,
        )
        .unwrap();
    drop(project);
    let project = Project::open(&path, false).unwrap();
    let a = project.ncf_group_report(&first[0]).unwrap();
    let b = project.ncf_group_report(&second[0]).unwrap();
    assert_eq!(a.specimen_group_id, b.specimen_group_id);
    assert_ne!(a.source_sha256, b.source_sha256);
    assert_ne!(a.document_sha256, b.document_sha256);
    assert_eq!(a.linked_control_id, Some(101));
    assert_eq!(b.linked_control_id, None);
}

#[test]
fn group_inspection_is_metadata_only_but_rejects_corrupt_document_bytes() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("project.flowforge");
    let mut project = Project::create(&path).unwrap();
    let ids = project
        .import_path(
            &fixtures().join("ordinary-linked-independent.ncf"),
            BatchLimits::default(),
            |_| true,
        )
        .unwrap();
    drop(project);
    let sql = Connection::open(&path).unwrap();
    sql.execute("UPDATE raw_chunks SET payload=x'00'", [])
        .unwrap();
    let project = Project::open(&path, false).unwrap();
    assert_eq!(
        project.ncf_group_report(&ids[0]).unwrap().membership_status,
        "matched"
    );
    assert!(project.read_range(&ids[0], 0, 0, 1).is_err());
    sql.execute("UPDATE source_documents SET payload=x'00'", [])
        .unwrap();
    assert!(project.ncf_group_report(&ids[0]).is_err());
}
