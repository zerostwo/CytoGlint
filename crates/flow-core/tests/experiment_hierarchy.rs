use flow_core::experiment_hierarchy::{
    ControlBinding, ExperimentHierarchy, HierarchyKind, HierarchyNode,
};

fn node(id: &str, parent: Option<&str>, kind: HierarchyKind, samples: &[&str]) -> HierarchyNode {
    HierarchyNode {
        id: id.into(),
        parent_id: parent.map(str::to_owned),
        name: id.into(),
        kind,
        sample_ids: samples.iter().map(|s| (*s).into()).collect(),
        control: None,
        scope_enabled: false,
    }
}
fn fixture() -> (ExperimentHierarchy, Vec<String>) {
    use HierarchyKind::*;
    (
        ExperimentHierarchy {
            name: "Experiment".into(),
            nodes: vec![
                node("outer", None, Group, &[]),
                node("a", Some("outer"), Specimen, &["s1", "s2"]),
                node("inner", Some("outer"), Group, &[]),
                node("b", Some("inner"), Specimen, &["s3"]),
                node("c", None, Specimen, &["s4"]),
            ],
        },
        ["s1", "s2", "s3", "s4"].map(str::to_owned).to_vec(),
    )
}
fn ids(h: &ExperimentHierarchy, p: Option<&str>) -> Vec<String> {
    h.children(p).iter().map(|n| n.id.clone()).collect()
}
fn atomic(
    h: &mut ExperimentHierarchy,
    f: impl FnOnce(&mut ExperimentHierarchy) -> Result<(), String>,
) {
    let saved = h.clone();
    assert!(f(h).is_err());
    assert_eq!(*h, saved);
}

#[test]
fn unordered_flat_storage_has_ordered_siblings_and_stable_identity_after_moves() {
    let (mut h, samples) = fixture();
    h.validate(&samples).unwrap();
    assert_eq!(ids(&h, None), ["c", "outer"]);
    h.create_node(
        node("d", Some("outer"), HierarchyKind::Specimen, &[]),
        &samples,
    )
    .unwrap();
    h.move_node("d", Some("outer"), 0, &samples).unwrap();
    assert_eq!(ids(&h, Some("outer")), ["d", "a", "inner"]);
    h.move_node("inner", None, 0, &samples).unwrap();
    assert_eq!(ids(&h, None), ["c", "inner", "outer"]);
    assert_eq!(
        h.nodes.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(),
        ["c", "inner", "b", "outer", "d", "a"]
    );
    h.rename_node("a", "New label", &samples).unwrap();
    assert_eq!(
        h.nodes.iter().find(|n| n.id == "a").unwrap().sample_ids,
        ["s1", "s2"]
    );
    assert_eq!(ids(&h, Some("outer")), ["d", "a"]);
    let restored: ExperimentHierarchy =
        serde_json::from_str(&serde_json::to_string(&h).unwrap()).unwrap();
    assert_eq!(restored, h);
    restored.validate(&samples).unwrap();
}

#[test]
fn ordinary_sample_moves_and_explicit_reorders_preserve_roster_and_reject_duplicates() {
    let (mut h, samples) = fixture();
    h.move_sample("s2", "b", 0, &samples).unwrap();
    assert_eq!(
        h.nodes.iter().find(|n| n.id == "b").unwrap().sample_ids,
        ["s2", "s3"]
    );
    h.reorder_samples("b", vec!["s3".into(), "s2".into()], &samples)
        .unwrap();
    h.move_sample("s2", "b", 0, &samples).unwrap();
    assert_eq!(
        h.nodes.iter().find(|n| n.id == "b").unwrap().sample_ids,
        ["s2", "s3"]
    );
    atomic(&mut h, |h| {
        h.reorder_samples("b", vec!["s2".into(), "s2".into()], &samples)
    });
    atomic(&mut h, |h| h.move_sample("s1", "outer", 0, &samples));
    atomic(&mut h, |h| h.move_sample("s1", "b", 99, &samples));
}

#[test]
fn control_rosters_cannot_cross_specimens_but_can_reorder_and_move_as_a_whole() {
    let (mut h, samples) = fixture();
    h.nodes[1].control = Some(ControlBinding::Ordinary {
        source_id: "s1".into(),
    });
    h.nodes[3].control = Some(ControlBinding::Spectral {
        specimen_id: "spectral-1".into(),
    });
    h.validate(&samples).unwrap();
    atomic(&mut h, |h| h.move_sample("s1", "c", 0, &samples));
    atomic(&mut h, |h| h.move_sample("s4", "a", 0, &samples));
    atomic(&mut h, |h| h.move_sample("s2", "b", 0, &samples));
    h.reorder_samples("a", vec!["s2".into(), "s1".into()], &samples)
        .unwrap();
    h.move_node("a", Some("inner"), 0, &samples).unwrap();
    assert_eq!(
        h.nodes.iter().find(|n| n.id == "a").unwrap().control,
        Some(ControlBinding::Ordinary {
            source_id: "s1".into()
        })
    );
}

#[test]
fn all_components_are_checked_for_cycles_orphans_and_specimen_parenting_atomically() {
    let (mut h, samples) = fixture();
    atomic(&mut h, |h| h.move_node("outer", Some("inner"), 0, &samples));
    atomic(&mut h, |h| h.move_node("outer", Some("outer"), 0, &samples));
    atomic(&mut h, |h| h.move_node("a", Some("missing"), 0, &samples));
    atomic(&mut h, |h| h.move_node("inner", Some("a"), 0, &samples));
    atomic(&mut h, |h| {
        h.create_node(node("a", None, HierarchyKind::Group, &[]), &samples)
    });
    let mut disconnected = h.clone();
    disconnected.nodes[0].parent_id = Some("inner".into());
    assert!(disconnected.validate(&samples).is_err());
    let mut bad = h.clone();
    bad.nodes[1].sample_ids.push("not-in-session".into());
    assert!(bad.validate(&samples).is_err());
    let mut bad = h.clone();
    bad.nodes[1].sample_ids.clear();
    assert!(bad.validate(&samples).is_err());
    let mut bad = h.clone();
    bad.nodes[0].sample_ids.push("s1".into());
    assert!(bad.validate(&samples).is_err());
    let mut bad = h.clone();
    bad.nodes[1].control = Some(ControlBinding::Ordinary {
        source_id: "s4".into(),
    });
    assert!(bad.validate(&samples).is_err());
}

#[test]
fn depth_counts_root_as_zero_and_moving_entire_subtree_cannot_exceed_ten() {
    let mut h = ExperimentHierarchy::default();
    let samples = vec![];
    for i in 1..=9 {
        let parent = (i > 1).then(|| format!("g{}", i - 1));
        h.create_node(
            node(
                &format!("g{i}"),
                parent.as_deref(),
                HierarchyKind::Group,
                &[],
            ),
            &samples,
        )
        .unwrap();
    }
    h.create_node(
        node("leaf", Some("g9"), HierarchyKind::Specimen, &[]),
        &samples,
    )
    .unwrap();
    h.create_node(node("side", None, HierarchyKind::Group, &[]), &samples)
        .unwrap();
    atomic(&mut h, |h| h.move_node("g1", Some("side"), 0, &samples));
    h.create_node(node("g10", Some("g9"), HierarchyKind::Group, &[]), &samples)
        .unwrap();
    atomic(&mut h, |h| {
        h.create_node(
            node("too-deep", Some("g10"), HierarchyKind::Specimen, &[]),
            &samples,
        )
    });
}

#[test]
fn names_are_trimmed_kind_scoped_case_insensitive_and_long_legacy_labels_survive() {
    let (mut h, samples) = fixture();
    h.rename_node("a", "  Short name  ", &samples).unwrap();
    h.create_node(
        node("peer", Some("outer"), HierarchyKind::Specimen, &[]),
        &samples,
    )
    .unwrap();
    atomic(&mut h, |h| h.rename_node("peer", "SHORT NAME", &samples));
    h.rename_node("inner", "Short name", &samples).unwrap(); // Different kind shares label.
    h.rename_node("b", "Short name", &samples).unwrap(); // Different parent shares label.
    h.rename_node("a", &"é".repeat(40), &samples).unwrap();
    assert_eq!(
        h.nodes
            .iter()
            .find(|n| n.id == "a")
            .unwrap()
            .name
            .chars()
            .count(),
        32
    );
    let a = h.nodes.iter_mut().find(|n| n.id == "a").unwrap();
    a.name = "x".repeat(40);
    h.rename_node("a", &"y".repeat(45), &samples).unwrap();
    assert_eq!(h.nodes.iter().find(|n| n.id == "a").unwrap().name.len(), 45);
    h.rename_node("a", "   ", &samples).unwrap();
    assert_eq!(h.nodes.iter().find(|n| n.id == "a").unwrap().name.len(), 45);
}

#[test]
fn subtree_removal_returns_only_deleted_sample_ids_and_never_mutates_caller_roster() {
    let (mut h, samples) = fixture();
    let before = samples.clone();
    let removed = h.remove_subtree("outer", &samples).unwrap();
    assert_eq!(removed, ["s1", "s2", "s3"]);
    assert_eq!(samples, before);
    assert_eq!(ids(&h, None), ["c"]);
    h.validate(&["s4".into()]).unwrap();
    assert!(h.validate(&samples).is_err());
    assert_eq!(h.remove_subtree("c", &["s4".into()]).unwrap(), ["s4"]);
    h.validate(&[]).unwrap();
    assert!(h.nodes.is_empty());
}

#[test]
fn control_role_and_scope_publication_are_independent_and_default_disabled() {
    let (mut h, samples) = fixture();
    h.nodes[1].control = Some(ControlBinding::Ordinary {
        source_id: "s1".into(),
    });
    h.nodes[4].control = Some(ControlBinding::Ordinary {
        source_id: "s4".into(),
    });
    h.validate(&samples).unwrap();
    assert!(!h.nodes[1].scope_enabled);
    h.nodes[1].scope_enabled = true;
    h.nodes[4].scope_enabled = true;
    h.validate(&samples).unwrap(); // Distinct parent scopes; Session handles overlap activation.
    atomic(&mut h, |h| h.move_node("c", Some("outer"), 0, &samples));
    h.nodes[4].scope_enabled = false;
    h.move_node("c", Some("outer"), 0, &samples).unwrap();
    assert!(h
        .nodes
        .iter()
        .find(|n| n.id == "c")
        .unwrap()
        .control
        .is_some());
    assert!(!h.nodes.iter().find(|n| n.id == "c").unwrap().scope_enabled);
    let mut malformed = h.clone();
    let c = malformed.nodes.iter_mut().find(|n| n.id == "c").unwrap();
    c.control = Some(ControlBinding::Spectral {
        specimen_id: "spectral".into(),
    });
    c.scope_enabled = true;
    assert!(malformed.validate(&samples).is_err());
    malformed
        .nodes
        .iter_mut()
        .find(|n| n.id == "c")
        .unwrap()
        .control = None;
    assert!(malformed.validate(&samples).is_err());
    let mut legacy = serde_json::to_value(&h).unwrap();
    for node in legacy["nodes"].as_array_mut().unwrap() {
        node.as_object_mut().unwrap().remove("scope_enabled");
    }
    let decoded: ExperimentHierarchy = serde_json::from_value(legacy).unwrap();
    assert!(decoded.nodes.iter().all(|n| !n.scope_enabled));
    decoded.validate(&samples).unwrap();
}
