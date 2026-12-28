//! Independent copy-policy regressions: output identity, control ownership and source readiness.
use flow_core::{
    compensation::{paired_bases, CompensationState},
    model::{Channel, Dataset},
    session::{Sample, Session},
    sharing::copy_compensation,
};
use serde_json::{json, Value};

fn channel(name: &str) -> Channel {
    Channel {
        name: name.into(),
        label: "Shared display label".into(),
        range: 10000.,
    }
}
fn data(names: &[&str]) -> Dataset {
    Dataset {
        name: "Copy fixture".into(),
        channels: names.iter().map(|name| channel(name)).collect(),
        columns: names
            .iter()
            .enumerate()
            .map(|(i, _)| vec![10. * (i + 1) as f32, -0.0])
            .collect(),
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn model(outputs: &[&str], count: usize, residual: Value) -> CompensationState {
    serde_json::from_value(json!({
        "channels":(0..count).collect::<Vec<_>>(),
        "matrix":(0..count).map(|i|(0..outputs.len()).map(|j|if i==j {1.} else {0.}).collect::<Vec<_>>()).collect::<Vec<_>>(),
        "method":"wls", "weights":(1..=count).map(|i|i as f64).collect::<Vec<_>>(),
        "source_channels":outputs.iter().map(|name|channel(name)).collect::<Vec<_>>(),
        "residual_matrix":residual,
    })).unwrap()
}

#[test]
fn residual_copy_intersects_reordered_outputs_and_resets_target_only_cross_terms() {
    let raw = data(&["D0", "D1", "D2"]);
    let source = model(
        &["A", "B", "C"],
        3,
        json!([[1., 0.2, 0.3], [0.1, 1., 0.4], [0.5, 0.6, 1.]]),
    );
    let target = model(
        &["B", "A", "D"],
        3,
        json!([[1., 0.7, 0.8], [0., 1., 0.9], [0., 0., 1.]]),
    );
    let copied = copy_compensation(&source, &raw, Some(&target), &raw, "residual").unwrap();
    assert_eq!(
        copied.residual_matrix,
        Some(vec![vec![1., 0.1, 0.], vec![0.2, 1., 0.], vec![0., 0., 1.]])
    );
    assert_eq!(copied.matrix, target.matrix);
    assert_eq!(copied.weights, target.weights);
    assert_eq!(copied.source_channels, target.source_channels);
    let (events, _) = copied.apply(&raw).unwrap();
    // Target's identity references yield B=10,A=20,D=30 before residual solve.
    for (column, expected) in [(3, 8. / 0.98), (4, 18. / 0.98), (5, 30.)] {
        assert!((events.columns[column][0] as f64 - expected).abs() < 1e-5);
    }
    assert_eq!(raw.columns[0][1].to_bits(), (-0.0f32).to_bits());
}

#[test]
fn residual_copy_supports_strict_subsets_supersets_and_identity_sources() {
    let raw = data(&["D0", "D1", "D2"]);
    let source = model(&["A", "B"], 3, json!([[1., 0.25], [0.1, 1.]]));
    let target = model(&["B", "C", "A"], 3, Value::Null);
    let copied = copy_compensation(&source, &raw, Some(&target), &raw, "residual").unwrap();
    assert_eq!(
        copied.residual_matrix,
        Some(vec![
            vec![1., 0., 0.1],
            vec![0., 1., 0.],
            vec![0.25, 0., 1.]
        ])
    );
    let small = model(&["B"], 3, Value::Null);
    let subset = copy_compensation(&source, &raw, Some(&small), &raw, "residual").unwrap();
    assert!(subset.residual_matrix.is_none() || subset.residual_matrix == Some(vec![vec![1.]]));
    let identity = model(&["Unrelated"], 3, Value::Null);
    let reset = copy_compensation(&identity, &raw, Some(&copied), &raw, "residual").unwrap();
    let (events, _) = reset.apply(&raw).unwrap();
    assert_eq!(events.columns[3..], raw.columns);
}

#[test]
fn reference_copy_adapts_existing_residual_when_outputs_are_added_and_removed() {
    let raw = data(&["D0", "D1", "D2"]);
    let old = model(&["A", "B"], 3, json!([[1., 0.25], [0.1, 1.]]));
    let source = model(
        &["B", "C", "A"],
        3,
        json!([[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]]),
    );
    let added = copy_compensation(&source, &raw, Some(&old), &raw, "reference").unwrap();
    assert_eq!(
        added.residual_matrix,
        Some(vec![
            vec![1., 0., 0.1],
            vec![0., 1., 0.],
            vec![0.25, 0., 1.]
        ])
    );
    let reduced = model(&["A", "B"], 3, json!([[1., 0.9], [0., 1.]]));
    let removed = copy_compensation(&reduced, &raw, Some(&added), &raw, "reference").unwrap();
    assert_eq!(removed.residual_matrix, old.residual_matrix);
    // Incoming reference-only residual must never replace the recipient's retained stage.
    assert_ne!(removed.residual_matrix, reduced.residual_matrix);
}

#[test]
fn paired_residual_copy_maps_common_height_area_axes_without_cross_coupling() {
    let raw = data(&["D0-H", "D1-H", "D0-A", "D1-A"]);
    let mut source = model(
        &["A-H", "B-H", "A-A", "B-A"],
        4,
        json!([
            [1., 0.2, 0., 0.],
            [0.1, 1., 0., 0.],
            [0., 0., 1., 0.3],
            [0., 0., 0.4, 1.]
        ]),
    );
    source.spectral_bases = Some(
        paired_bases(
            &raw.channels
                .iter()
                .map(|c| c.name.clone())
                .collect::<Vec<_>>(),
            source.source_channels.as_ref().unwrap(),
        )
        .unwrap(),
    );
    let mut target = model(&["B-A", "A-H", "C-A", "B-H"], 4, Value::Null);
    target.matrix = vec![
        vec![0., 1., 0., 0.],
        vec![0., 0., 0., 1.],
        vec![1., 0., 0., 0.],
        vec![0., 0., 1., 0.],
    ];
    target.spectral_bases = Some(
        paired_bases(
            &raw.channels
                .iter()
                .map(|c| c.name.clone())
                .collect::<Vec<_>>(),
            target.source_channels.as_ref().unwrap(),
        )
        .unwrap(),
    );
    let copied = copy_compensation(&source, &raw, Some(&target), &raw, "residual").unwrap();
    assert_eq!(
        copied.residual_matrix,
        Some(vec![
            vec![1., 0., 0., 0.],
            vec![0., 1., 0., 0.2],
            vec![0., 0., 1., 0.],
            vec![0., 0.1, 0., 1.]
        ])
    );
    let (events, _) = copied.apply(&raw).unwrap();
    for (column, expected) in [(4, 30.), (5, 6. / 0.98), (6, 40.), (7, 19. / 0.98)] {
        assert!((events.columns[column][0] as f64 - expected).abs() < 1e-5);
    }
}

fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|x| x.id == id).unwrap()
}
fn call(s: &mut Session, command: &str, value: Value) -> Value {
    s.dispatch(command, value).unwrap()
}
fn select(s: &mut Session, id: &str) {
    call(s, "select_sample", json!({"id":id}));
}
fn fixture_data(source: usize) -> Dataset {
    let mut raw = data(&["D0", "D1"]);
    raw.columns = (0..2)
        .map(|d| {
            (0..12)
                .map(|i| {
                    let signal = match (source, i / 4) {
                        (_, 0) => [0., 0.],
                        (0, 1) => [100., 20.],
                        (0, _) => [200., 80.],
                        (_, 1) => [10., 100.],
                        (_, _) => [40., 200.],
                    };
                    signal[d] + [9., 10., 11., 12.][i % 4]
                })
                .collect()
        })
        .collect();
    raw
}
struct Fixture {
    session: Session,
    ids: Vec<String>,
    gates: Vec<String>,
    config: Value,
}
fn setup(physical: bool, alternate_member: bool) -> Fixture {
    setup_with_dormant_recipe(physical, alternate_member, false)
}
fn setup_with_dormant_recipe(physical: bool, alternate_member: bool, dormant: bool) -> Fixture {
    let mut s = Session::default();
    let mut ids = Vec::new();
    let mut positives = Vec::new();
    for source in [0, 1, 0] {
        s.add_dataset(fixture_data(source)).unwrap();
        let id = s.active_id.clone().unwrap();
        let plot = s.active().unwrap().active_plot_id.clone().unwrap();
        call(
            &mut s,
            "set_plot",
            json!({"plot_id":plot,"kind":"histogram","settings":{"x":source,"y":source,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}}),
        );
        let mut gates = Vec::new();
        for (name, min, max) in [("Negative", 0, 20), ("Positive", 100, 120)] {
            call(
                &mut s,
                "add_gate",
                json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
            );
            gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
        }
        call(
            &mut s,
            "apply_reference_spectra",
            json!({"input":{"target_sample_id":id,"detectors":["D0","D1"],"controls":[{"source":channel(&format!("Dye{source}")),"sample_id":id,"positive_gate_id":gates[1],"negative":{"sample_id":id,"gate_id":gates[0]}}]}}),
        );
        call(
            &mut s,
            "set_reference_spectra_auto_update",
            json!({"target_sample_id":id,"enabled":false}),
        );
        ids.push(id);
        positives.push(gates[1].clone());
    }
    for name in ["Manual recipient", "Copy destination"] {
        let mut raw = fixture_data(0);
        raw.name = name.into();
        s.add_dataset(raw).unwrap();
        ids.push(s.active_id.clone().unwrap());
        if dormant && name == "Manual recipient" {
            let mut input = serde_json::to_value(
                sample(&s, &ids[0])
                    .reference_spectra
                    .as_ref()
                    .unwrap()
                    .input
                    .clone(),
            )
            .unwrap();
            input["target_sample_id"] = json!(ids[3]);
            call(&mut s, "apply_reference_spectra", json!({"input":input}));
        }
    }
    let mut config = json!({"name":"Copy policy panel","detectors":["D0","D1"],"sources":[{"source_name":"Dye0","donor_id":ids[0],"role":"dye"},{"source_name":"Dye1","donor_id":ids[1],"role":"dye"}],"members":[{"sample_id":ids[0],"own_sources":["Dye0"]},{"sample_id":ids[1],"own_sources":["Dye1"]},{"sample_id":ids[3],"auto_update":false}],"solver":{"method":"ls"}});
    if alternate_member {
        config["members"]
            .as_array_mut()
            .unwrap()
            .push(json!({"sample_id":ids[2],"own_sources":["Dye0"],"disabled_sources":["Dye0"]}));
    }
    if physical {
        config["organization"] = json!({"mode":"bind","name":"Physical copy controls","sample_ids":[ids[0],ids[1],ids[2]]});
    }
    call(&mut s, "configure_spectral_specimen", config.clone());
    config["id"] = json!(s.spectral_specimens.last().unwrap().id);
    call(
        &mut s,
        "refresh_spectral_specimen",
        json!({"id":config["id"]}),
    );
    Fixture {
        session: s,
        ids,
        gates: positives,
        config,
    }
}
fn dirty(f: &mut Fixture, control: usize) {
    select(&mut f.session, &f.ids[control]);
    call(
        &mut f.session,
        "set_gate",
        json!({"id":f.gates[control],"shape":{"type":"range","min":200,"max":220}}),
    );
    assert!(
        sample(&f.session, &f.ids[control])
            .reference_spectra
            .as_ref()
            .unwrap()
            .needs_update
    );
}
fn copy(s: &mut Session, source: &str, targets: &[&str]) -> Result<Value, String> {
    s.dispatch(
        "share_compensation",
        json!({"source_id":source,"target_ids":targets,"mode":"copy","scope":"all"}),
    )
}
fn assert_rejected_unchanged(s: &mut Session, source: &str, targets: &[&str]) {
    let before = s.export_project().unwrap();
    let history = format!("{:?}", s.compensation_history);
    assert!(
        copy(s, source, targets).is_err(),
        "copy should be rejected for source {source}, targets {targets:?}"
    );
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(format!("{:?}", s.compensation_history), history);
}

#[test]
fn pending_source_recipe_blocks_copy_and_refresh_makes_it_available() {
    let mut f = setup(false, false);
    dirty(&mut f, 1);
    assert_rejected_unchanged(&mut f.session, &f.ids[0], &[&f.ids[4]]);
    call(
        &mut f.session,
        "refresh_spectral_specimen",
        json!({"id":f.config["id"]}),
    );
    copy(&mut f.session, &f.ids[0], &[&f.ids[4]]).unwrap();
}

#[test]
fn unselected_disabled_local_owner_pending_blocks_other_control_copy() {
    let mut f = setup(false, true);
    dirty(&mut f, 2);
    assert_rejected_unchanged(&mut f.session, &f.ids[0], &[&f.ids[4]]);
}

#[test]
fn physical_sibling_not_in_shared_members_still_blocks_control_copy() {
    let mut f = setup(true, false);
    dirty(&mut f, 2);
    assert_rejected_unchanged(&mut f.session, &f.ids[0], &[&f.ids[4]]);
    let mut reopened = Session::default();
    reopened
        .import_project(&f.session.export_project().unwrap())
        .unwrap();
    assert_rejected_unchanged(&mut reopened, &f.ids[0], &[&f.ids[4]]);
}

#[test]
fn recipient_sync_pending_alone_does_not_block_control_or_ordinary_recipient_copy() {
    let mut f = setup(false, false);
    select(&mut f.session, &f.ids[0]);
    call(
        &mut f.session,
        "quick_compensate",
        json!({"source":2,"target":3,"percent":15}),
    );
    assert!(
        sample(&f.session, &f.ids[3])
            .spectral_control
            .as_ref()
            .unwrap()
            .needs_update
    );
    for id in &f.ids[..2] {
        assert!(
            !sample(&f.session, id)
                .reference_spectra
                .as_ref()
                .unwrap()
                .needs_update
        );
    }
    copy(&mut f.session, &f.ids[0], &[&f.ids[4]]).unwrap();
    copy(&mut f.session, &f.ids[3], &[&f.ids[4]]).unwrap();
}

#[test]
fn unrelated_pending_recipe_does_not_block_and_ordinary_recipient_ignores_control_readiness() {
    let mut f = setup(false, false);
    // This independent sample has a recipe, but belongs to neither the source's
    // native control owners nor a bound physical control specimen.
    dirty(&mut f, 2);
    copy(&mut f.session, &f.ids[0], &[&f.ids[4]]).unwrap();
    dirty(&mut f, 1);
    assert_rejected_unchanged(&mut f.session, &f.ids[0], &[&f.ids[4]]);
    // The ordinary recipient still owns an accepted model and can copy it.
    copy(&mut f.session, &f.ids[3], &[&f.ids[4]]).unwrap();
}

#[test]
fn source_owner_and_physical_control_destinations_reject_mixed_target_copy_atomically() {
    for physical in [false, true] {
        let mut f = setup(physical, false);
        // Source is an ordinary recipient, so this checks destination ownership alone.
        let target = if physical { &f.ids[2] } else { &f.ids[0] };
        assert_rejected_unchanged(&mut f.session, &f.ids[3], &[&f.ids[4], target]);
        copy(&mut f.session, &f.ids[3], &[&f.ids[4]]).unwrap();
    }
}

#[test]
fn registered_ordinary_control_rejects_generic_copy() {
    let mut s = Session::default();
    let mut ids = Vec::new();
    for _ in 0..3 {
        s.add_dataset(data(&["D0", "D1"])).unwrap();
        ids.push(s.active_id.clone().unwrap());
        call(
            &mut s,
            "compensate",
            json!({"channels":[0,1],"matrix":[[1.,0.2],[0.1,1.]],"method":"compensation"}),
        );
    }
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":ids[0]}),
    );
    assert_rejected_unchanged(&mut s, &ids[1], &[&ids[2], &ids[0]]);
}

fn external_source(f: &mut Fixture) {
    select(&mut f.session, &f.ids[4]);
    call(
        &mut f.session,
        "compensate",
        json!({
            "channels":[0,1], "method":"ls", "matrix":[[1.,0.3],[0.4,1.]],
            "source_channels":[channel("Dye0"),channel("Dye1")],
            "residual_matrix":[[1.,0.25],[0.,1.]]
        }),
    );
}
fn recipient_copy(f: &mut Fixture, scope: &str) {
    call(
        &mut f.session,
        "share_compensation",
        json!({
            "source_id":f.ids[4], "target_ids":[f.ids[3]], "mode":"copy", "scope":scope
        }),
    );
}
fn check_recipient_copy_values(f: &Fixture, scope: &str) {
    let recipient = sample(&f.session, &f.ids[3]);
    let (ab, ba) = if scope == "residual" {
        (0.1, 0.2)
    } else {
        (0.3, 0.4)
    };
    let residual = if scope == "reference" { 0. } else { 0.25 };
    for event in 0..recipient.original.columns[0].len() {
        let x = recipient.original.columns[0][event] as f64;
        let y = recipient.original.columns[1][event] as f64;
        let b = (y - ba * x) / (1. - ab * ba);
        let a = (x - ab * y) / (1. - ab * ba) - residual * b;
        for (index, expected) in [(2, a), (3, b)] {
            assert!(
                (recipient.data().columns[index][event] as f64 - expected).abs() < 1e-4,
                "{scope} event {event}, output {index}: {} != {expected}",
                recipient.data().columns[index][event]
            );
        }
    }
}

#[test]
fn ordinary_native_recipient_copy_detaches_all_scopes_and_survives_refresh_history_reopen() {
    for scope in ["all", "reference", "residual"] {
        let mut f = setup(true, false);
        external_source(&mut f);
        let original_group = f.session.spectral_specimens[0].clone();
        let before_model = sample(&f.session, &f.ids[3]).compensation_state.clone();
        let before_hierarchy =
            serde_json::to_value(f.session.resolved_experiment_hierarchy()).unwrap();
        let original_raw = sample(&f.session, &f.ids[3]).original.clone();
        recipient_copy(&mut f, scope);
        let target = sample(&f.session, &f.ids[3]);
        assert!(
            target.spectral_control.is_none(),
            "{scope}: copied recipient must detach native membership"
        );
        let copied_model = target.compensation_state.clone();
        let mut expected_group = original_group.clone();
        expected_group
            .config
            .members
            .retain(|m| m.sample_id != f.ids[3]);
        expected_group
            .stain_gate_records
            .retain(|r| r.sample_id != f.ids[3]);
        assert_eq!(f.session.spectral_specimens[0], expected_group);
        assert_eq!(
            serde_json::to_value(f.session.resolved_experiment_hierarchy()).unwrap(),
            before_hierarchy
        );
        check_recipient_copy_values(&f, scope);
        call(&mut f.session, "undo_compensation", json!({}));
        assert_eq!(f.session.spectral_specimens[0], original_group);
        assert_eq!(
            sample(&f.session, &f.ids[3]).compensation_state,
            before_model
        );
        assert!(sample(&f.session, &f.ids[3]).spectral_control.is_some());
        call(&mut f.session, "redo_compensation", json!({}));
        assert_eq!(f.session.spectral_specimens[0], expected_group);
        assert_eq!(
            sample(&f.session, &f.ids[3]).compensation_state,
            copied_model
        );
        check_recipient_copy_values(&f, scope);
        // Donor changes must no longer overwrite this explicitly pasted snapshot.
        dirty(&mut f, 0);
        call(
            &mut f.session,
            "refresh_spectral_specimen",
            json!({"id":f.config["id"]}),
        );
        assert_eq!(
            sample(&f.session, &f.ids[3]).compensation_state,
            copied_model
        );
        assert_eq!(
            serde_json::to_value(&sample(&f.session, &f.ids[3]).original).unwrap(),
            serde_json::to_value(&original_raw).unwrap()
        );
        check_recipient_copy_values(&f, scope);
        let mut reopened = Session::default();
        reopened
            .import_project(&f.session.export_project().unwrap())
            .unwrap();
        assert_eq!(
            reopened.spectral_specimens[0].config.members,
            expected_group.config.members
        );
        assert!(sample(&reopened, &f.ids[3]).spectral_control.is_none());
        assert_eq!(
            sample(&reopened, &f.ids[3]).compensation_state,
            copied_model
        );
        f.session = reopened;
        check_recipient_copy_values(&f, scope);
    }
}

#[test]
fn mixed_copy_target_failure_preserves_native_recipient_membership_and_group() {
    let mut f = setup(true, false);
    external_source(&mut f);
    for scope in ["all", "reference", "residual"] {
        let before = f.session.export_project().unwrap();
        let history = format!("{:?}", f.session.compensation_history);
        assert!(f.session.dispatch("share_compensation",json!({"source_id":f.ids[4],"target_ids":[f.ids[3],f.ids[0]],"mode":"copy","scope":scope})).is_err());
        assert_eq!(f.session.export_project().unwrap(), before);
        assert_eq!(format!("{:?}", f.session.compensation_history), history);
        assert!(sample(&f.session, &f.ids[3]).spectral_control.is_some());
    }
}

#[test]
fn detached_recipient_dormant_recipe_cannot_replace_pasted_snapshot_after_gate_changes() {
    let mut f = setup_with_dormant_recipe(true, false, true);
    external_source(&mut f);
    recipient_copy(&mut f, "all");
    let target = sample(&f.session, &f.ids[3]);
    let plan = target.reference_spectra.as_ref().unwrap();
    assert!(plan.detached_from_specimen);
    assert!(!plan.input.auto_update);
    let accepted = target.compensation_state.clone();
    dirty(&mut f, 0);
    call(
        &mut f.session,
        "refresh_spectral_specimen",
        json!({"id":f.config["id"]}),
    );
    assert_eq!(sample(&f.session, &f.ids[3]).compensation_state, accepted);
    // Explicit refresh of a detached recipe cannot implicitly resurrect shared ownership.
    let _ = f.session.dispatch(
        "refresh_reference_spectra",
        json!({"target_sample_id":f.ids[3]}),
    );
    assert_eq!(sample(&f.session, &f.ids[3]).compensation_state, accepted);
    assert!(
        sample(&f.session, &f.ids[3])
            .reference_spectra
            .as_ref()
            .unwrap()
            .detached_from_specimen
    );
    let mut reopened = Session::default();
    reopened
        .import_project(&f.session.export_project().unwrap())
        .unwrap();
    assert_eq!(sample(&reopened, &f.ids[3]).compensation_state, accepted);
    assert!(
        sample(&reopened, &f.ids[3])
            .reference_spectra
            .as_ref()
            .unwrap()
            .detached_from_specimen
    );
}

#[test]
fn recipient_copy_removes_only_its_retained_stain_record_and_history_restores_both() {
    let mut s = Session::default();
    let mut ids = Vec::new();
    for _ in 0..3 {
        s.add_dataset(data(&["D0-A", "D1-A"])).unwrap();
        ids.push(s.active_id.clone().unwrap());
        call(
            &mut s,
            "compensate",
            json!({"channels":[0,1],"method":"ls","matrix":[[1.,0.1],[0.2,1.]],"source_channels":[channel("Dye0-A"),channel("Dye1-A")]}),
        );
    }
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Retained records","detectors":["D0-A","D1-A"],"sources":[{"source_name":"Dye0-A","donor_id":ids[0],"role":"dye"},{"source_name":"Dye1-A","donor_id":ids[0],"role":"dye"}],"members":[{"sample_id":ids[0],"own_sources":["Dye0-A","Dye1-A"]},{"sample_id":ids[1]}],"solver":{"method":"ls"}}),
    );
    // Stored setup records survive changes of active plots and source roles.
    // Reopen first to demonstrate this is accepted persisted input, not a bypass
    // of restoration validation used only to exercise a cleanup loop.
    s.spectral_specimens[0].stain_gate_records = serde_json::from_value(json!([
        {"sample_id":ids[0],"group_id":"saved-donor-group","detector":"D0-A","negative":[0.,5.],"positive":[10.,100.]},
        {"sample_id":ids[1],"group_id":"saved-recipient-group","detector":"D1-A","negative":[0.,6.],"positive":[20.,200.]}
    ])).unwrap();
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    let both = reopened.spectral_specimens[0].stain_gate_records.clone();
    assert_eq!(both.len(), 2);
    copy(&mut reopened, &ids[2], &[&ids[1]]).unwrap();
    assert_eq!(
        reopened.spectral_specimens[0].stain_gate_records,
        vec![both[0].clone()]
    );
    call(&mut reopened, "undo_compensation", json!({}));
    assert_eq!(reopened.spectral_specimens[0].stain_gate_records, both);
    call(&mut reopened, "redo_compensation", json!({}));
    assert_eq!(
        reopened.spectral_specimens[0].stain_gate_records,
        vec![both[0].clone()]
    );
}

#[test]
fn full_and_reference_copy_pause_nonmember_recipe_until_explicit_refresh_or_resume() {
    for scope in ["all", "reference"] {
        let mut f = setup(false, false);
        call(
            &mut f.session,
            "set_reference_spectra_auto_update",
            json!({"target_sample_id":f.ids[2],"enabled":true}),
        );
        select(&mut f.session, &f.ids[4]);
        call(
            &mut f.session,
            "compensate",
            json!({"channels":[0,1],"method":"ls","matrix":[[1.],[0.65]],"source_channels":[channel("Dye0")]}),
        );
        call(
            &mut f.session,
            "share_compensation",
            json!({"source_id":f.ids[4],"target_ids":[f.ids[2]],"mode":"copy","scope":scope}),
        );
        let recipient = sample(&f.session, &f.ids[2]);
        let accepted = recipient.compensation_state.clone();
        assert_eq!(
            accepted.as_ref().unwrap().matrix,
            vec![vec![1.], vec![0.65]]
        );
        let plan = recipient.reference_spectra.as_ref().unwrap();
        assert!(
            !plan.input.auto_update,
            "{scope}: generic copy must pause old nonmember recipe"
        );
        assert!(plan.needs_update);
        assert!(
            !plan.detached_from_specimen,
            "ordinary recipe should still support explicit refresh"
        );
        dirty(&mut f, 2);
        assert_eq!(sample(&f.session, &f.ids[2]).compensation_state, accepted);
        let mut reopened = Session::default();
        reopened
            .import_project(&f.session.export_project().unwrap())
            .unwrap();
        let recipient = sample(&reopened, &f.ids[2]);
        assert_eq!(recipient.compensation_state, accepted);
        assert!(
            !recipient
                .reference_spectra
                .as_ref()
                .unwrap()
                .input
                .auto_update
        );
        for event in 0..recipient.original.columns[0].len() {
            let x = recipient.original.columns[0][event] as f64;
            let y = recipient.original.columns[1][event] as f64;
            assert!(
                (recipient.data().columns[2][event] as f64 - (x + 0.65 * y) / (1. + 0.65 * 0.65))
                    .abs()
                    < 1e-4
            );
        }
        let command = if scope == "all" {
            "refresh_reference_spectra"
        } else {
            "resume_reference_spectra"
        };
        call(&mut reopened, command, json!({"target_sample_id":f.ids[2]}));
        let target = sample(&reopened, &f.ids[2]);
        let matrix = &target.compensation_state.as_ref().unwrap().matrix;
        assert!((matrix[1][0] - 0.4).abs() < 1e-10);
        assert!(!target.reference_spectra.as_ref().unwrap().needs_update);
        assert_eq!(
            target.reference_spectra.as_ref().unwrap().input.auto_update,
            scope == "reference"
        );
    }
}

#[test]
fn residual_only_copy_keeps_nonmember_reference_automatic_and_residual_survives_refit() {
    let mut f = setup(false, false);
    let mut input = serde_json::to_value(
        sample(&f.session, &f.ids[2])
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .clone(),
    )
    .unwrap();
    let donor = serde_json::to_value(
        sample(&f.session, &f.ids[1])
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .clone(),
    )
    .unwrap();
    input["controls"]
        .as_array_mut()
        .unwrap()
        .push(donor["controls"][0].clone());
    input["auto_update"] = json!(true);
    call(
        &mut f.session,
        "apply_reference_spectra",
        json!({"input":input}),
    );
    external_source(&mut f);
    call(
        &mut f.session,
        "share_compensation",
        json!({"source_id":f.ids[4],"target_ids":[f.ids[2]],"mode":"copy","scope":"residual"}),
    );
    let recipient = sample(&f.session, &f.ids[2]);
    assert!(
        recipient
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .auto_update
    );
    let residual = recipient
        .compensation_state
        .as_ref()
        .unwrap()
        .residual_matrix
        .clone();
    assert_eq!(residual, Some(vec![vec![1., 0.25], vec![0., 1.]]));
    select(&mut f.session, &f.ids[2]);
    call(
        &mut f.session,
        "set_gate",
        json!({"id":f.gates[2],"shape":{"type":"range","min":200,"max":220}}),
    );
    let mut reopened = Session::default();
    reopened
        .import_project(&f.session.export_project().unwrap())
        .unwrap();
    for session in [&f.session, &reopened] {
        let target = sample(session, &f.ids[2]);
        let state = target.compensation_state.as_ref().unwrap();
        assert!(target.reference_spectra.as_ref().unwrap().input.auto_update);
        assert!(!target.reference_spectra.as_ref().unwrap().needs_update);
        assert!((state.matrix[1][0] - 0.4).abs() < 1e-10);
        assert_eq!(state.residual_matrix, residual);
        for event in 0..target.original.columns[0].len() {
            let x = target.original.columns[0][event] as f64;
            let y = target.original.columns[1][event] as f64;
            let b = (y - 0.4 * x) / 0.96;
            let a = (x - 0.1 * y) / 0.96 - 0.25 * b;
            assert!((target.data().columns[2][event] as f64 - a).abs() < 1e-4);
            assert!((target.data().columns[3][event] as f64 - b).abs() < 1e-4);
        }
    }
}
