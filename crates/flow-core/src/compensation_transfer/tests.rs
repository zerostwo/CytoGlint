use super::*;
use crate::model::{Channel, Dataset};

const PREVIEW: &str = "preview_compensation_transfer";
const APPLY: &str = "apply_compensation_transfer";

pub(super) fn file(name: &str, n: usize) -> Dataset {
    Dataset {
        name: name.into(),
        channels: (1..=n)
            .map(|i| Channel {
                name: format!("FL{i}-A"),
                label: String::new(),
                range: 10000.,
            })
            .collect(),
        columns: (1..=n)
            .map(|i| vec![100. * i as f32, 200. * i as f32])
            .collect(),
        unavailable_channels: Default::default(),
        metadata: Default::default(),
    }
}

pub(super) fn set(s: &mut Session, i: usize, channels: &[usize], percent: f64) {
    s.dispatch("select_sample", json!({"id":s.samples[i].id}))
        .unwrap();
    let mut matrix: Vec<Vec<f64>> = (0..channels.len())
        .map(|r| {
            (0..channels.len())
                .map(|c| if r == c { 1. } else { 0. })
                .collect()
        })
        .collect();
    matrix[1][0] = percent / 100.;
    s.dispatch(
        "compensate",
        json!({"channels":channels,"matrix":matrix,"method":"compensation","weights":null}),
    )
    .unwrap();
}

pub(super) fn setup(control: bool) -> Session {
    let mut s = Session::default();
    s.add_dataset(file("source", 3)).unwrap();
    set(&mut s, 0, &[0, 1], 25.);
    if control {
        s.dispatch(
            "set_compensation_control",
            json!({"source_id":s.samples[0].id}),
        )
        .unwrap();
    }
    let mut d = file("reordered", 3);
    d.channels.reverse();
    d.columns.reverse();
    s.add_dataset(d).unwrap();
    s.add_dataset(file("target", 3)).unwrap();
    s
}
fn request(s: &Session, mode: &str) -> Value {
    let mut value = json!({"mode":mode});
    if mode != "unlink" {
        value["source_id"] = json!(s.samples[0].id);
        value["expected_model"] = json!(s.samples[0].compensation_state);
    }
    if !matches!(mode, "publish" | "unpublish") {
        value["target_ids"] = json!([s.samples[1].id, s.samples[2].id]);
    }
    value
}
pub(super) fn state(s: &Session) -> (String, String) {
    (
        s.export_project().unwrap(),
        format!(
            "{:?}",
            (
                &s.compensation_history,
                &s.compensation_future,
                &s.edit_history,
                &s.edit_future,
                s.samples
                    .iter()
                    .map(|s| (&s.compensation_undo, &s.compensation_redo))
                    .collect::<Vec<_>>()
            )
        ),
    )
}
fn preview(s: &mut Session, r: &mut Value) -> Value {
    let before = state(s);
    let p = s.dispatch(PREVIEW, r.clone()).unwrap();
    assert_eq!(before, state(s));
    r["base"] = p["base"].clone();
    p
}
fn reject(s: &mut Session, r: Value) {
    let before = state(s);
    assert!(s.dispatch(APPLY, r).is_err());
    assert_eq!(before, state(s));
}
fn apply(s: &mut Session, r: Value) {
    let mut returned = s.dispatch(APPLY, r).unwrap();
    let mut fresh = s.view().unwrap();
    returned["elapsed_ms"] = Value::Null;
    fresh["elapsed_ms"] = Value::Null;
    assert_eq!(returned, fresh);
}

#[test]
fn transfer_matches_existing_sharing_remaps_names_and_roundtrips_one_transaction() {
    for (control, mode) in [(false, "copy"), (true, "copy"), (true, "link")] {
        let mut s = setup(control);
        let mut other = s.clone();
        let before = s.export_project().unwrap();
        let mut r = request(&s, mode);
        // JS JSON.stringify spells integer-valued matrix coefficients without a decimal point.
        r["expected_model"]["matrix"][0][0] = json!(1);
        let p = preview(&mut s, &mut r);
        let row = &p["rows"][0];
        assert_eq!(row["sample_id"], s.samples[1].id);
        assert_eq!(
            row["channels"],
            json!([{"name":"FL1-A","source":0,"target":2},{"name":"FL2-A","source":1,"target":1}])
        );
        assert_eq!(row["changed_cells"], 4);
        assert!(row["changes"]
            .as_array()
            .unwrap()
            .contains(&json!({"row":"FL1-A","column":"FL2-A","before":null,"after":25.})));
        assert_eq!(row["link_before"], Value::Null);
        assert_eq!(
            row["link_after"],
            if control {
                json!(s.samples[0].id)
            } else {
                Value::Null
            }
        );
        let mut legacy = r.clone();
        legacy.as_object_mut().unwrap().remove("base");
        legacy.as_object_mut().unwrap().remove("expected_model");
        other.dispatch("share_compensation", legacy).unwrap();
        let pointers: Vec<_> = s
            .samples
            .iter()
            .map(|s| s.original.columns[0].as_ptr())
            .collect();
        apply(&mut s, r);
        assert_eq!(s.export_project().unwrap(), other.export_project().unwrap());
        assert_eq!(
            pointers,
            s.samples
                .iter()
                .map(|s| s.original.columns[0].as_ptr())
                .collect::<Vec<_>>()
        );
        let saved = s.export_project().unwrap();
        let mut loaded = Session::default();
        loaded.import_project(&saved).unwrap();
        assert_eq!(loaded.export_project().unwrap(), saved);
        s.dispatch("undo_compensation", json!({})).unwrap();
        assert_eq!(s.export_project().unwrap(), before);
        s.dispatch("redo_compensation", json!({})).unwrap();
        assert_eq!(s.export_project().unwrap(), saved);
    }
}

#[test]
fn counts_added_deleted_and_retained_coefficients_and_limits_large_previews() {
    let mut s = setup(false);
    set(&mut s, 1, &[2, 1], 10.);
    set(&mut s, 2, &[0, 2], 25.);
    let mut r = request(&s, "copy");
    let p = preview(&mut s, &mut r);
    assert_eq!(p["rows"][0]["changed_cells"], 1);
    assert_eq!(
        p["rows"][0]["changes"],
        json!([{"row":"FL1-A","column":"FL2-A","before":10.,"after":25.}])
    );
    let row = &p["rows"][1];
    assert_eq!(row["changed_cells"], 6);
    let diff = row["changes"].as_array().unwrap();
    assert!(diff.contains(&json!({"row":"FL1-A","column":"FL3-A","before":25.,"after":null})));
    assert!(diff.contains(&json!({"row":"FL1-A","column":"FL2-A","before":null,"after":25.})));
    apply(&mut s, r);
    let mut large = Session::default();
    for name in ["s", "a", "b"] {
        large.add_dataset(file(name, 11)).unwrap();
    }
    set(&mut large, 0, &(0..11).collect::<Vec<_>>(), 3.);
    let mut r = request(&large, "copy");
    let p = preview(&mut large, &mut r);
    assert_eq!(p["rows"][1]["changed_cells"], 121);
    assert_eq!(p["rows"][1]["changes"].as_array().unwrap().len(), 100);
}

#[test]
fn unlink_retains_matrix_and_does_not_follow_later_edits() {
    let mut s = setup(true);
    let mut link = request(&s, "link");
    preview(&mut s, &mut link);
    apply(&mut s, link);
    let mut unlink = request(&s, "unlink");
    let p = preview(&mut s, &mut unlink);
    assert_eq!(p["rows"][1]["link_before"], s.samples[0].id);
    assert_eq!(p["rows"][1]["link_after"], Value::Null);
    assert_eq!(p["rows"][1]["changed_cells"], 0);
    let before = s.samples[2].compensation_state.clone();
    apply(&mut s, unlink);
    set(&mut s, 0, &[0, 1], 10.);
    assert_eq!(s.samples[2].compensation_state, before);
    assert!(s.samples[2].compensation_source_id.is_none());
    let mut bad = request(&s, "unlink");
    assert!(preview(&mut s, &mut bad)["rows"][0]["blocked"].is_string());
    reject(&mut s, bad);
}

#[test]
fn stale_or_missing_confirmation_and_target_changes_never_apply() {
    let mut s = setup(false);
    let mut r = request(&s, "copy");
    reject(&mut s, r.clone());
    let fresh = preview(&mut s, &mut r);
    assert!(fresh["rows"][0]["blocked"].is_null());
    for mode in [
        "target",
        "source",
        "gain",
        "order",
        "unknown",
        "duplicate",
        "self",
        "partial",
        "missing",
        "wrong-kind",
    ] {
        let mut changed = s.clone();
        let mut input = r.clone();
        match mode {
            "target" => set(&mut changed, 2, &[0, 1], 5.),
            "source" => set(&mut changed, 0, &[0, 1], 5.),
            "gain" => {
                changed.samples[1]
                    .original
                    .metadata
                    .insert("$P1V".into(), "480".into());
            }
            "order" => input["target_ids"].as_array_mut().unwrap().reverse(),
            "unknown" => input["target_ids"][1] = json!("absent"),
            "duplicate" => input["target_ids"][1] = input["target_ids"][0].clone(),
            "self" => input["target_ids"][1] = input["source_id"].clone(),
            "partial" => input["target_ids"] = json!([s.samples[1].id]),
            "missing" => input["expected_model"] = Value::Null,
            _ => input["mode"] = json!("link"),
        }
        reject(&mut changed, input);
    }
    r.as_object_mut().unwrap().remove("base");
    set(&mut s, 0, &[0, 1], 20.);
    assert!(s.dispatch(PREVIEW, r).unwrap_err().contains("changed"));
}

#[test]
fn mixed_selection_reports_exact_bad_rows_and_rejects_late_numeric_failure() {
    for kind in [
        "missing",
        "duplicate",
        "spectral",
        "control",
        "legacy",
        "unknown",
        "numeric",
        "cross-group",
    ] {
        let mut s = setup(true);
        let mut r = request(&s, "link");
        match kind {
            "missing" => s.samples[2].original.channels[0].name = "Other".into(),
            "duplicate" => s.samples[2].original.channels[1].name = "FL1-A".into(),
            "spectral" => {
                s.samples[2].declared_spectral_channels = s.samples[2].original.channels.clone()
            }
            "control" => s.samples[2].compensation_control = true,
            "legacy" => s.samples[2].legacy_working = true,
            "unknown" => r["target_ids"][1] = json!("unknown"),
            "numeric" => s.samples[2].original.columns[0][0] = f32::INFINITY,
            _ => s.samples[2].compensation_group = "Other".into(),
        }
        let p = preview(&mut s, &mut r);
        assert_eq!(p["rows"][0]["blocked"], Value::Null);
        if kind != "numeric" {
            assert!(p["rows"][1]["blocked"].is_string(), "{kind}");
        }
        if matches!(kind, "missing" | "duplicate") {
            assert!(p["rows"][1]["channels"][0]["target"].is_null());
        }
        reject(&mut s, r);
        assert!(s.samples[1].compensation_state.is_none());
    }
}

#[test]
fn publishing_and_unpublishing_match_explicit_scope_commands_and_protect_other_controls() {
    let mut s = setup(false);
    let h = s.resolved_experiment_hierarchy();
    s.commit_hierarchy(h, &[]).unwrap();
    let source = s.samples[0].id.clone();
    s.dispatch("set_compensation_control", json!({"source_id":source}))
        .unwrap();
    let mut link = request(&s, "link");
    let p = preview(&mut s, &mut link);
    assert!(p["rows"][0]["blocked"].is_string());
    reject(&mut s, link);
    let mut publish = request(&s, "publish");
    let p = preview(&mut s, &mut publish);
    assert_eq!(p["rows"].as_array().unwrap().len(), 2);
    assert_eq!(p["rows"][0]["link_after"], source);
    let mut reference = s.clone();
    reference
        .dispatch(
            "set_compensation_scope",
            json!({"source_id":source,"enabled":true}),
        )
        .unwrap();
    apply(&mut s, publish);
    assert_eq!(
        s.export_project().unwrap(),
        reference.export_project().unwrap()
    );
    let mut off = request(&s, "unpublish");
    let p = preview(&mut s, &mut off);
    assert_eq!(p["rows"][1]["link_before"], source);
    assert_eq!(p["rows"][1]["link_after"], Value::Null);
    apply(&mut s, off);
    reference
        .dispatch(
            "set_compensation_scope",
            json!({"source_id":source,"enabled":false}),
        )
        .unwrap();
    assert_eq!(
        s.export_project().unwrap(),
        reference.export_project().unwrap()
    );
    s.dispatch("undo_compensation", json!({})).unwrap();
    let second = s.samples[1].id.clone();
    s.dispatch("set_compensation_control", json!({"source_id":second}))
        .unwrap();
    let before = state(&s);
    let attempt = json!({"source_id":second,"expected_model":s.samples[1].compensation_state,"mode":"publish"});
    assert!(s
        .dispatch(PREVIEW, attempt)
        .unwrap_err()
        .contains("overlap"));
    assert_eq!(before, state(&s));
}

#[test]
fn explicit_independent_copy_detaches_equal_control_matrix_while_copy_keeps_it() {
    for explicit in [false, true] {
        let mut s = setup(true);
        if explicit {
            s.commit_hierarchy(s.resolved_experiment_hierarchy(), &[])
                .unwrap();
        }
        let mut linked = request(&s, "link");
        preview(&mut s, &mut linked);
        apply(&mut s, linked);
        let old = s.export_project().unwrap();
        let mut keep = request(&s, "copy");
        let p = preview(&mut s, &mut keep);
        assert_eq!(p["rows"][1]["link_after"], s.samples[0].id);
        apply(&mut s, keep);
        assert_eq!(old, s.export_project().unwrap());
        let mut r = request(&s, "independent");
        let p = preview(&mut s, &mut r);
        for row in p["rows"].as_array().unwrap() {
            assert_eq!(row["link_before"], s.samples[0].id);
            assert!(row["link_after"].is_null() && row["blocked"].is_null());
            assert_eq!(row["changed_cells"], 0);
        }
        apply(&mut s, r);
        assert!(s.samples[1].compensation_source_id.is_none());
        assert!(s.samples[2].compensation_source_id.is_none());
        s.dispatch("undo_compensation", json!({})).unwrap();
        assert_eq!(old, s.export_project().unwrap());
        s.dispatch("redo_compensation", json!({})).unwrap();
        let mut restored = Session::default();
        restored
            .import_project(&s.export_project().unwrap())
            .unwrap();
        set(&mut restored, 0, &[0, 1], 11.);
        assert_eq!(
            restored.samples[1]
                .compensation_state
                .as_ref()
                .unwrap()
                .matrix[1][0],
            0.25
        );
    }
}

#[test]
fn independent_transfer_and_unlink_release_real_specimen_recipients() {
    use crate::{
        auto_compensation::{CenterMethod, EmptyPopulationPolicy},
        auto_compensation_session::ControlSelection,
        experiment_hierarchy::{ControlBinding, HierarchyKind, HierarchyNode},
        ordinary_control_ownership::NamedOrdinaryMatrix,
        ordinary_saved::{SavedOrdinaryDonor, SavedOrdinaryRecipient, SavedOrdinaryRegistry},
        ordinary_specimen::{OrdinarySavedBaseline, OrdinarySpecimen, OrdinarySpecimenConfig},
    };
    let mut s = Session::default();
    for name in ["source", "recipient", "x", "y"] {
        s.add_dataset(file(name, 2)).unwrap();
    }
    let ids: Vec<_> = s.samples.iter().map(|s| s.id.clone()).collect();
    let matrix = NamedOrdinaryMatrix {
        parameters: vec!["FL1-A".into(), "FL2-A".into()],
        matrix: vec![vec![1., 0.], vec![0.25, 1.]],
    };
    let node = |name: &str, sample_ids, control: Option<ControlBinding>| HierarchyNode {
        id: name.into(),
        name: name.into(),
        kind: HierarchyKind::Specimen,
        parent_id: None,
        sample_ids,
        scope_enabled: control.is_some(),
        control,
    };
    let spec = OrdinarySpecimen {
        id: "multi".into(),
        parameters: matrix.parameters.clone(),
        config: OrdinarySpecimenConfig {
            node_id: "controls".into(),
            controls: (0..2)
                .map(|i| ControlSelection {
                    sample_id: ids[2 + i].clone(),
                    parameter: matrix.parameters[i].clone(),
                    positive_gate_id: String::new(),
                    negative_gate_id: None,
                    statistic: CenterMethod::Median,
                })
                .collect(),
            universal_negative: None,
            empty_population_policy: EmptyPopulationPolicy::RequireEvents,
            reset_missing_negative: false,
        },
        saved_baseline: Some(OrdinarySavedBaseline {
            applied_seed: matrix.clone(),
            automatic_seed: matrix.clone(),
            populations_configured: false,
        }),
    };
    s.install_saved_ordinary_registry(SavedOrdinaryRegistry {
        hierarchy: ExperimentHierarchy {
            name: "demo".into(),
            nodes: vec![
                node(
                    "controls",
                    ids[2..].to_vec(),
                    Some(ControlBinding::OrdinarySpecimen {
                        specimen_id: spec.id.clone(),
                    }),
                ),
                node("samples", ids[..2].to_vec(), None),
            ],
        },
        specimens: vec![spec],
        donors: ids[2..]
            .iter()
            .map(|id| SavedOrdinaryDonor {
                sample_id: id.clone(),
                applied: matrix.clone(),
                automatic: Some(matrix.clone()),
                manual: true,
            })
            .collect(),
        recipients: ids[..2]
            .iter()
            .map(|id| SavedOrdinaryRecipient {
                sample_id: id.clone(),
                specimen_id: "multi".into(),
                applied: matrix.clone(),
            })
            .collect(),
    })
    .unwrap();
    for mode in ["copy", "independent", "unlink"] {
        let mut candidate = s.clone();
        let mut r = request(&candidate, mode);
        r["target_ids"] = json!([ids[1]]);
        let p = preview(&mut candidate, &mut r);
        let row = &p["rows"][0];
        assert_eq!(row["link_before"], "specimen:multi");
        assert_eq!(
            row["link_after"],
            if mode == "copy" {
                json!("specimen:multi")
            } else {
                Value::Null
            }
        );
        apply(&mut candidate, r);
        assert_eq!(
            candidate.samples[1].ordinary_source.is_some(),
            mode == "copy"
        );
        assert_eq!(
            candidate.samples[1].compensation_state,
            s.samples[1].compensation_state
        );
        assert_eq!(
            candidate.samples[0].ordinary_source,
            s.samples[0].ordinary_source
        );
    }
}

#[test]
fn a_render_failure_preserves_the_old_models_and_redo_branch() {
    let mut s = setup(false);
    set(&mut s, 2, &[0, 1], 5.);
    s.dispatch("undo_compensation", json!({})).unwrap();
    let mut r = request(&s, "copy");
    preview(&mut s, &mut r);
    // Simulate a late failure building the workspace after all matrices pass.
    s.samples[2].plots[0].settings.max_points = 0;
    assert!(s.view().is_err());
    let before = format!("{s:?}");
    reject(&mut s, r);
    assert_eq!(before, format!("{s:?}"));
}
