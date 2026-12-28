use flow_core::{
    compensation::CompensationState,
    model::{Channel, Dataset},
    session::Session,
    spectral_saved::{SavedSpectralMember, SavedSpectralRegistry},
};
use serde_json::{json, Value};

fn model(matrix: Value, residual: Value, names: &[&str]) -> CompensationState {
    serde_json::from_value(json!({"channels":[0,1],"matrix":matrix,"method":"ls",
        "source_channels":names.iter().map(|name| json!({"name":name,"label":name,"range":1000})).collect::<Vec<_>>(),
        "residual_matrix":residual})).unwrap()
}
fn fixture(auto_update: bool) -> (Session, SavedSpectralRegistry) {
    let mut s = Session::default();
    for name in ["Donor", "Member"] {
        s.add_dataset(Dataset {
            name: name.into(),
            channels: ["D0", "D1"]
                .map(|n| Channel {
                    name: n.into(),
                    label: n.into(),
                    range: 1000.,
                })
                .to_vec(),
            columns: vec![vec![100., 20.], vec![50., 40.]],
            metadata: Default::default(),
            unavailable_channels: Default::default(),
        })
        .unwrap();
    }
    let ids: Vec<_> = s.samples.iter().map(|s| s.id.clone()).collect();
    let baseline = model(
        json!([[1., 0.1], [0.2, 1.]]),
        json!([[1., 0.3], [0.4, 1.]]),
        &["A", "B"],
    );
    let applied = model(
        json!([[1., 0.05], [0.1, 1.]]),
        json!([[1., 0.07], [0.08, 1.]]),
        &["A", "B"],
    );
    let local = model(json!([[1.], [0.5]]), json!([[1.]]), &["A"]);
    let group = serde_json::from_value(json!({"id":"saved-spectral","config":{
        "saved_baseline":{"model":baseline},"name":"Saved panel","detectors":["D0","D1"],
        "sources":[{"source_name":"A","selection":{"kind":"control","sample_id":ids[0]},"role":"dye"},
                   {"source_name":"B","selection":{"kind":"owner_baseline"},"role":"dye"}],
        "members":[{"sample_id":ids[0],"own_sources":["A"]},{"sample_id":ids[1],"auto_update":auto_update}],
        "solver":{"method":"ls"}}})).unwrap();
    let hierarchy = serde_json::from_value(json!({"name":"Saved","nodes":[{"id":"saved-node","name":"Saved controls","kind":"specimen", "sample_ids":ids,
        "control":{"kind":"spectral","specimen_id":"saved-spectral"},"scope_enabled":false}]})).unwrap();
    let registry = SavedSpectralRegistry {
        hierarchy,
        specimens: vec![group],
        members: vec![
            SavedSpectralMember {
                native_reference_pending: None,
                manual_unmix_required: false,
                native_parameter_visibility: None,
                native_parameter_order: None,
                native_accepted_residual: None,
                sample_id: ids[0].clone(),
                applied: Some(applied.clone()),
                local_source: Some(local),
                residual_columns: [("A".into(), [("A".into(), 1.), ("B".into(), 0.6)].into())]
                    .into(),
            },
            SavedSpectralMember {
                native_reference_pending: None,
                manual_unmix_required: false,
                native_parameter_visibility: None,
                native_parameter_order: None,
                native_accepted_residual: None,
                sample_id: ids[1].clone(),
                applied: Some(applied),
                local_source: None,
                residual_columns: Default::default(),
            },
        ],
    };
    (s, registry)
}
#[test]
fn hydration_and_reopen_preserve_accepted_local_and_pending_separately() {
    for auto in [false, true] {
        let (mut s, r) = fixture(auto);
        let applied = r.members[1].applied.clone();
        let local = r.members[0].local_source.clone();
        s.install_saved_spectral_registry(r).unwrap();
        assert_eq!(s.samples[1].compensation_state, applied);
        assert_eq!(
            s.samples[0]
                .spectral_control
                .as_ref()
                .unwrap()
                .source_model
                .as_ref(),
            local.as_ref()
        );
        for sample in &s.samples {
            let c = sample.spectral_control.as_ref().unwrap();
            assert!(!c.needs_update);
            assert!(c.pending_model.is_none());
            assert!(sample.reference_spectra.is_none());
        }
        let assembled = s.samples[1]
            .spectral_control
            .as_ref()
            .unwrap()
            .saved_assembly
            .as_ref()
            .unwrap()
            .last_model
            .as_ref()
            .unwrap();
        assert_eq!(assembled.matrix, vec![vec![1., 0.1], vec![0.5, 1.]]);
        assert_eq!(
            assembled.residual_matrix,
            Some(vec![vec![1., 0.3], vec![0.6, 1.]])
        );
        let text = s.export_project().unwrap();
        assert_eq!(serde_json::from_str::<Value>(&text).unwrap()["version"], 54);
        let mut reopened = Session::default();
        reopened.import_project(&text).unwrap();
        assert_eq!(reopened.samples[1].compensation_state, applied);
        assert_eq!(
            reopened.samples[0]
                .spectral_control
                .as_ref()
                .unwrap()
                .source_model
                .as_ref(),
            local.as_ref()
        );
        assert!(reopened.samples[1]
            .spectral_control
            .as_ref()
            .unwrap()
            .pending_model
            .is_none());
        assert!(
            !reopened.samples[1]
                .spectral_control
                .as_ref()
                .unwrap()
                .needs_update
        );
    }
}
#[test]
fn owned_residual_edit_updates_from_owner_plus_local_and_keeps_unowned_column() {
    let (mut s, r) = fixture(true);
    s.install_saved_spectral_registry(r).unwrap();
    let id = s.samples[0].id.clone();
    s.dispatch("select_sample", json!({"id":id})).unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":2,"target":3,"percent":25}),
    )
    .unwrap();
    let accepted = s.samples[1].compensation_state.as_ref().unwrap();
    assert_eq!(accepted.matrix, vec![vec![1., 0.1], vec![0.5, 1.]]);
    assert_eq!(
        accepted.residual_matrix,
        Some(vec![vec![1., 0.3], vec![0.25, 1.]])
    );
    assert_eq!(
        s.spectral_specimens[0]
            .config
            .saved_baseline
            .as_ref()
            .unwrap()
            .model
            .residual_matrix,
        Some(vec![vec![1., 0.3], vec![0.4, 1.]])
    );
}
#[test]
fn changed_local_source_creates_pending_only_after_edit_for_manual_member() {
    let (mut s, r) = fixture(false);
    let applied = r.members[1].applied.clone();
    s.install_saved_spectral_registry(r).unwrap();
    let id = s.samples[0].id.clone();
    s.dispatch("select_sample", json!({"id":id})).unwrap();
    s.dispatch(
        "compensate",
        serde_json::to_value(model(json!([[1.], [0.7]]), json!([[1.]]), &["A"])).unwrap(),
    )
    .unwrap();
    assert_eq!(s.samples[1].compensation_state, applied);
    let c = s.samples[1].spectral_control.as_ref().unwrap();
    assert!(c.needs_update);
    assert_eq!(
        c.pending_model.as_ref().unwrap().matrix,
        vec![vec![1., 0.1], vec![0.7, 1.]]
    );
    let text = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&text).unwrap();
    assert_eq!(reopened.samples[1].compensation_state, applied);
    assert_eq!(
        reopened.samples[1]
            .spectral_control
            .as_ref()
            .unwrap()
            .pending_model,
        c.pending_model
    );
}
#[test]
fn install_is_transactional_undoable_and_requires_schema_54() {
    let (mut s, r) = fixture(true);
    let before = s.export_project().unwrap();
    let mut invalid = r.clone();
    invalid.members[0].local_source = None;
    assert!(s.install_saved_spectral_registry(invalid).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    s.install_saved_spectral_registry(r).unwrap();
    let after = s.export_project().unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(s.spectral_specimens.is_empty());
    assert!(s.samples.iter().all(|s| s.spectral_control.is_none()));
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
    let mut lowered: Value = serde_json::from_str(&after).unwrap();
    lowered["version"] = json!(53);
    let mut fresh = Session::default();
    assert!(fresh
        .import_project(&lowered.to_string())
        .unwrap_err()
        .contains("version 54"));
}

#[test]
fn disabled_owner_column_retains_full_baseline_and_returns_after_reopen() {
    let (mut s, r) = fixture(true);
    s.install_saved_spectral_registry(r).unwrap();
    let baseline = s.spectral_specimens[0].config.saved_baseline.clone();
    let mut cfg = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    cfg["id"] = json!("saved-spectral");
    cfg["members"][1]["disabled_sources"] = json!(["B"]);
    s.dispatch("configure_spectral_specimen", cfg.clone())
        .unwrap();
    assert_eq!(
        s.samples[1].compensation_state.as_ref().unwrap().matrix,
        vec![vec![1.], vec![0.5]]
    );
    let text = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&text).unwrap();
    assert_eq!(
        reopened.spectral_specimens[0].config.saved_baseline,
        baseline
    );
    cfg["members"][1]["disabled_sources"] = json!([]);
    reopened
        .dispatch("configure_spectral_specimen", cfg)
        .unwrap();
    assert_eq!(
        reopened.samples[1]
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix,
        Some(vec![vec![1., 0.3], vec![0.6, 1.]])
    );
}

#[test]
fn copied_owner_reference_is_a_real_frozen_origin_and_survives_registry_removal() {
    let (mut s, r) = fixture(true);
    s.install_saved_spectral_registry(r).unwrap();
    let data = s.samples[1].original.clone();
    s.add_dataset(data).unwrap();
    let id = s.active_id.clone().unwrap();
    s.dispatch("copy_specimen_compensation",json!({"source_kind":"spectral_specimen","specimen_id":"saved-spectral","target_ids":[id],"scope":"all"})).unwrap();
    let frozen = s.samples[2]
        .compensation_palette
        .as_ref()
        .unwrap()
        .frozen
        .as_ref()
        .unwrap();
    let b = frozen.sources.iter().find(|s| s.name == "B").unwrap();
    assert!(b.options.iter().any(|o| matches!(
        o.origin,
        flow_core::spectral_specimen::SourceSelection::OwnerBaseline
    ) && o.values == Some(vec![0.1, 1.])));
    s.dispatch("remove_spectral_specimen", json!({"id":"saved-spectral"}))
        .unwrap();
    let text = s.export_project().unwrap();
    assert_eq!(serde_json::from_str::<Value>(&text).unwrap()["version"], 54);
    let mut reopened = Session::default();
    reopened.import_project(&text).unwrap();
    assert_eq!(
        reopened.samples[2].compensation_state,
        s.samples[2].compensation_state
    );
}

#[test]
fn explicit_refresh_and_update_policy_change_can_publish_saved_assembly() {
    for refresh in [false, true] {
        let (mut s, r) = fixture(false);
        s.install_saved_spectral_registry(r).unwrap();
        if refresh {
            s.dispatch("refresh_spectral_specimen", json!({"id":"saved-spectral"}))
                .unwrap();
        } else {
            let mut cfg = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
            cfg["id"] = json!("saved-spectral");
            cfg["members"][1]["auto_update"] = json!(true);
            s.dispatch("configure_spectral_specimen", cfg).unwrap();
        }
        assert_eq!(
            s.samples[1].compensation_state.as_ref().unwrap().matrix,
            vec![vec![1., 0.1], vec![0.5, 1.]]
        );
        assert!(s.samples[1]
            .spectral_control
            .as_ref()
            .unwrap()
            .pending_model
            .is_none());
    }
}

#[test]
fn transient_assembly_failure_restores_previous_publication_without_reapplying() {
    for pending in [false, true] {
        let (mut s, r) = fixture(false);
        s.install_saved_spectral_registry(r).unwrap();
        if pending {
            let id = s.samples[0].id.clone();
            s.dispatch("select_sample", json!({"id":id})).unwrap();
            s.dispatch(
                "compensate",
                serde_json::to_value(model(json!([[1.], [0.7]]), json!([[1.]]), &["A"])).unwrap(),
            )
            .unwrap();
        }
        let accepted = s.samples[1].compensation_state.clone();
        let publication = s.samples[1].spectral_control.clone().unwrap();
        let local = s.samples[0]
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .clone();
        // Each column is valid independently, but this makes the joint panel singular.
        s.samples[0]
            .spectral_control
            .as_mut()
            .unwrap()
            .source_model
            .as_mut()
            .unwrap()
            .matrix = vec![vec![0.1], vec![1.]];
        let mut failed = Session::default();
        failed.import_project(&s.export_project().unwrap()).unwrap();
        assert_eq!(failed.samples[1].compensation_state, accepted);
        assert!(failed.samples[1]
            .spectral_control
            .as_ref()
            .unwrap()
            .error
            .is_some());
        assert!(failed.samples[1]
            .spectral_control
            .as_ref()
            .unwrap()
            .saved_assembly
            .as_ref()
            .unwrap()
            .interrupted_publication
            .is_some());
        failed.samples[0]
            .spectral_control
            .as_mut()
            .unwrap()
            .source_model = local;
        let mut recovered = Session::default();
        recovered
            .import_project(&failed.export_project().unwrap())
            .unwrap();
        assert_eq!(recovered.samples[1].compensation_state, accepted);
        let state = recovered.samples[1].spectral_control.as_ref().unwrap();
        assert_eq!(state.pending_model, publication.pending_model);
        assert_eq!(state.needs_update, publication.needs_update);
        assert_eq!(state.status, publication.status);
        assert_eq!(state.error, publication.error);
        assert!(state
            .saved_assembly
            .as_ref()
            .unwrap()
            .interrupted_publication
            .is_none());
    }
}

#[test]
fn replacement_releases_removed_members_without_erasing_accepted_models() {
    let (mut s, r) = fixture(true);
    s.install_saved_spectral_registry(r).unwrap();
    let accepted: Vec<_> = s
        .samples
        .iter()
        .map(|s| s.compensation_state.clone())
        .collect();
    let mut hierarchy = s.experiment_hierarchy.clone().unwrap();
    for node in &mut hierarchy.nodes {
        node.control = None;
    }
    let replacement = SavedSpectralRegistry {
        hierarchy,
        specimens: vec![],
        members: vec![],
    };
    s.install_saved_spectral_registry(replacement).unwrap();
    assert!(s.spectral_specimens.is_empty());
    assert!(s.samples.iter().all(|s| s.spectral_control.is_none()));
    assert_eq!(
        s.samples
            .iter()
            .map(|s| s.compensation_state.clone())
            .collect::<Vec<_>>(),
        accepted
    );
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(s.samples.iter().all(|s| s.spectral_control.is_some()));
}

fn native_reference(
    gains: [f64; 2],
    columns: &[(&str, [f64; 2], &str)],
) -> flow_core::ncf_spectral::SavedReferenceSpectra {
    serde_json::from_value(json!({
        "calibration":{"spectra_normal_to_data_peak":{"status":"decoded","value":false},
            "linear_gain":{"status":"decoded","value":true},"channel_gains":{"status":"decoded","value":{"D0":gains[0],"D1":gains[1]}},
            "laser_powers":{"status":"null"},"laser_power_percentages":{"status":"null"}},
        "height":{"channel_parameter_qc_gain_coefficients":{"status":"null"},"channels":["D0","D1"],"channel_parameters":["D0-H","D1-H"],"channel_use_flags":[true,true],
            "spectra":columns.iter().map(|(name,values,norm)|json!({"calibration":{"use_qc_gain_coefficients":{"status":"decoded","value":false}},"dye":name,"parameter":format!("{name}-H"),"values":values,"normalize_channel":norm,"emission_channel":norm,"auto_fluorescence":false,"unstained_owner":null,"archived_metadata_fields":[]})).collect::<Vec<_>>(),
            "backgrounds":[],"archived_metadata_fields":[]},"area":null,"disabled_dyes":[],"unstained_controls":{},"active_unstained_owner":null,"archived_metadata_fields":[]
    })).unwrap()
}
fn native_context(gains: [f64; 2]) -> flow_core::spectral_native_projection::NativeSpectralContext {
    serde_json::from_value(json!({"gains":{"linear_gain":true,"channel_gains":{"D0":gains[0],"D1":gains[1]},"height_qc":null,"area_qc":null},"lasers":{"laser_powers":null,"laser_power_percentages":null}})).unwrap()
}
fn native_fixture(local_only: bool) -> (Session, SavedSpectralRegistry) {
    use flow_core::{
        spectral_native_projection::NativeSpectralProjection, spectral_specimen::MemberAssembly,
    };
    let (mut s, mut r) = fixture(true);
    for sample in &mut s.samples {
        for c in &mut sample.original.channels {
            c.name.push_str("-H");
            c.label.push_str("-H");
        }
    }
    let cfg = &mut r.specimens[0].config;
    for n in &mut cfg.detectors {
        n.push_str("-H");
    }
    for source in &mut cfg.sources {
        source.source_name.push_str("-H");
    }
    for member in &mut cfg.members {
        for n in &mut member.own_sources {
            n.push_str("-H");
        }
        member.implicit_self_sources = false;
    }
    if local_only {
        cfg.members[0].assembly = MemberAssembly::LocalOnly;
    }
    for model in std::iter::once(&mut cfg.saved_baseline.as_mut().unwrap().model).chain(
        r.members
            .iter_mut()
            .flat_map(|m| m.applied.iter_mut().chain(m.local_source.iter_mut())),
    ) {
        for c in model.source_channels.as_mut().unwrap() {
            c.name.push_str("-H");
            c.label.push_str("-H");
        }
    }
    r.members[0].local_source.as_mut().unwrap().matrix[1][0] = 0.2;
    for m in &mut r.members {
        m.residual_columns = std::mem::take(&mut m.residual_columns)
            .into_iter()
            .map(|(source, rows)| {
                (
                    format!("{source}-H"),
                    rows.into_iter()
                        .map(|(target, v)| (format!("{target}-H"), v))
                        .collect(),
                )
            })
            .collect();
    }
    let donor = r.members[0].sample_id.clone();
    let recipient = r.members[1].sample_id.clone();
    cfg.native_projection = Some(NativeSpectralProjection {
        af_profile: None,
        owner_residual: None,
        owner_reference: native_reference(
            [1., 2.],
            &[("A", [1., 0.4], "D0"), ("B", [0.1, 1.], "D1")],
        ),
        sources: [(
            donor.clone(),
            native_reference([1., 1.], &[("A", [1., 0.2], "D0")]),
        )]
        .into(),
        libraries: Default::default(),
        saved_library_sources: Default::default(),
        library_groups: Default::default(),
        rebuild: None,
        common: native_context([1., 2.]),
        recipients: [
            (donor, native_context([1., 1.])),
            (recipient, native_context([1., 4.])),
        ]
        .into(),
    });
    (s, r)
}
#[test]
fn native_projection_recomputes_raw_source_common_and_recipient_frames_on_edit() {
    let (mut s, r) = native_fixture(false);
    s.install_saved_spectral_registry(r).unwrap();
    let owner = &s.samples[1]
        .spectral_control
        .as_ref()
        .unwrap()
        .saved_assembly
        .as_ref()
        .unwrap()
        .last_model
        .as_ref()
        .unwrap();
    assert_eq!(owner.matrix, vec![vec![1., 0.05], vec![0.8, 1.]]);
    let donor = &s.samples[0]
        .spectral_control
        .as_ref()
        .unwrap()
        .saved_assembly
        .as_ref()
        .unwrap()
        .last_model
        .as_ref()
        .unwrap();
    assert_eq!(donor.matrix, vec![vec![1., 0.2], vec![0.2, 1.]]);
    assert_eq!(
        s.samples[0]
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap()
            .matrix,
        vec![vec![1.], vec![0.2]]
    );
    let id = s.samples[0].id.clone();
    s.dispatch("select_sample", json!({"id":id})).unwrap();
    let next = model(json!([[1.], [0.3]]), json!([[1.]]), &["A-H"]);
    s.dispatch("compensate", serde_json::to_value(next).unwrap())
        .unwrap();
    assert_eq!(
        s.samples[1].compensation_state.as_ref().unwrap().matrix,
        vec![vec![1., 0.05], vec![1.2, 1.]]
    );
    assert_eq!(
        s.samples[0].compensation_state.as_ref().unwrap().matrix,
        vec![vec![1., 0.2], vec![0.3, 1.]]
    );
    let text = s.export_project().unwrap();
    assert_eq!(serde_json::from_str::<Value>(&text).unwrap()["version"], 55);
    let mut reopened = Session::default();
    reopened.import_project(&text).unwrap();
    assert_eq!(
        reopened.samples[1].compensation_state,
        s.samples[1].compensation_state
    );
    let mut old: Value = serde_json::from_str(&text).unwrap();
    old["version"] = json!(54);
    assert!(Session::default()
        .import_project(&old.to_string())
        .unwrap_err()
        .contains("version 55"));
}
#[test]
fn native_residual_cell_edit_preserves_unedited_local_owned_column() {
    let (mut s, mut r) = native_fixture(false);
    let id = r.members[0].sample_id.clone();
    r.specimens[0].config.members[0]
        .own_sources
        .push("B-H".into());
    r.members[0].local_source = Some(model(
        json!([[1., 0.1], [0.2, 1.]]),
        json!([[1., 0.45], [0.6, 1.]]),
        &["A-H", "B-H"],
    ));
    r.members[0].residual_columns.insert(
        "B-H".into(),
        [("A-H".into(), 0.45), ("B-H".into(), 1.)].into(),
    );
    r.specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap()
        .sources
        .insert(
            id.clone(),
            native_reference([1., 1.], &[("A", [1., 0.2], "D0"), ("B", [0.1, 1.], "D1")]),
        );
    // Saved accepted B->A is 0.07, while this donor's raw local value is 0.45.
    s.install_saved_spectral_registry(r).unwrap();
    s.dispatch("select_sample", json!({"id":id})).unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":2,"target":3,"percent":25}),
    )
    .unwrap();
    let control = s.samples[0].spectral_control.as_ref().unwrap();
    assert_eq!(control.residual_columns["A-H"]["B-H"], 0.25);
    assert_eq!(control.residual_columns["B-H"]["A-H"], 0.45);
    assert_eq!(
        control.source_model.as_ref().unwrap().residual_matrix,
        Some(vec![vec![1., 0.45], vec![0.25, 1.]])
    );
}
#[test]
fn local_only_uses_raw_source_and_never_adds_owner_only_columns() {
    let (mut s, r) = native_fixture(true);
    let accepted = r.members[0].applied.clone();
    s.install_saved_spectral_registry(r).unwrap();
    assert_eq!(s.samples[0].compensation_state, accepted);
    let id = s.samples[0].id.clone();
    s.dispatch("select_sample", json!({"id":id})).unwrap();
    s.dispatch(
        "compensate",
        serde_json::to_value(model(json!([[1.], [0.3]]), json!([[1.]]), &["A-H"])).unwrap(),
    )
    .unwrap();
    assert_eq!(
        s.samples[0].compensation_state.as_ref().unwrap().matrix,
        vec![vec![1.], vec![0.3]]
    );
    assert_eq!(
        s.samples[1].compensation_state.as_ref().unwrap().matrix,
        vec![vec![1., 0.05], vec![1.2, 1.]]
    );
}
#[test]
fn independent_residual_selector_and_identity_fallback_do_not_change_reference_choice() {
    use flow_core::spectral_specimen::{
        ResidualOverride, ResidualSelection, SourceOverride, SourceSelection,
    };
    let (mut s, mut r) = fixture(true);
    let data = s.samples[0].original.clone();
    s.add_dataset(data).unwrap();
    let alternate = s.active_id.clone().unwrap();
    r.hierarchy.nodes[0].sample_ids.push(alternate.clone());
    let mut member = r.specimens[0].config.members[0].clone();
    member.sample_id = alternate.clone();
    member.implicit_self_sources = false;
    r.specimens[0].config.members.push(member);
    let mut saved = r.members[0].clone();
    saved.sample_id = alternate.clone();
    saved.local_source.as_mut().unwrap().matrix[1][0] = 0.9;
    saved
        .residual_columns
        .get_mut("A")
        .unwrap()
        .insert("B".into(), 0.8);
    r.members.push(saved);
    let own = r.members[0].sample_id.clone();
    let m = &mut r.specimens[0].config.members[0];
    m.implicit_self_sources = false;
    m.overrides = vec![SourceOverride {
        source_name: "A".into(),
        selection: SourceSelection::Control {
            sample_id: alternate,
        },
    }];
    m.residual_overrides = vec![ResidualOverride {
        source_name: "A".into(),
        selection: ResidualSelection::Control { sample_id: own },
    }];
    s.install_saved_spectral_registry(r).unwrap();
    s.dispatch("refresh_spectral_specimen", json!({"id":"saved-spectral"}))
        .unwrap();
    assert_eq!(
        s.samples[2].compensation_state.as_ref().unwrap().matrix[1][0],
        0.5
    );
    let applied = s.samples[0].compensation_state.as_ref().unwrap();
    assert_eq!(applied.matrix[1][0], 0.9);
    assert_eq!(applied.residual_matrix.as_ref().unwrap()[1][0], 0.6);
    let mut cfg = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    cfg["id"] = json!("saved-spectral");
    cfg["members"][0]["residual_overrides"][0]["selection"] = json!({"kind":"identity"});
    s.dispatch("configure_spectral_specimen", cfg).unwrap();
    let applied = s.samples[0].compensation_state.as_ref().unwrap();
    assert_eq!(applied.matrix[1][0], 0.9);
    assert_eq!(applied.residual_matrix.as_ref().unwrap()[1][0], 0.);
    assert_eq!(applied.residual_matrix.as_ref().unwrap()[0][1], 0.3);
}

#[test]
fn unnormalized_native_values_are_not_mistaken_for_edits_or_renormalized_on_noop() {
    let (mut s, mut r) = native_fixture(false);
    let source_id = r.members[0].sample_id.clone();
    r.members[0].local_source.as_mut().unwrap().matrix = vec![vec![2.], vec![0.4]];
    let native = r.specimens[0].config.native_projection.as_mut().unwrap();
    native.sources.insert(
        source_id.clone(),
        native_reference([1., 1.], &[("A", [2., 0.4], "D0")]),
    );
    native.owner_reference =
        native_reference([1., 1.], &[("A", [2., 0.4], "D0"), ("B", [0.1, 1.], "D1")]);
    native
        .owner_reference
        .height
        .as_mut()
        .unwrap()
        .channel_use_flags = None;
    native
        .sources
        .get_mut(&source_id)
        .unwrap()
        .height
        .as_mut()
        .unwrap()
        .channel_use_flags = None;
    native.common = native_context([1., 1.]);
    for recipient in native.recipients.values_mut() {
        *recipient = native_context([1., 1.]);
    }
    s.install_saved_spectral_registry(r).unwrap();
    assert_eq!(
        s.samples[1]
            .spectral_control
            .as_ref()
            .unwrap()
            .saved_assembly
            .as_ref()
            .unwrap()
            .last_model
            .as_ref()
            .unwrap()
            .matrix,
        vec![vec![2., 0.1], vec![0.4, 1.]]
    );
    s.dispatch("select_sample", json!({"id":source_id}))
        .unwrap();
    s.dispatch(
        "compensate",
        serde_json::to_value(model(json!([[2.], [0.6]]), json!([[1.]]), &["A-H"])).unwrap(),
    )
    .unwrap();
    assert_eq!(
        s.samples[1].compensation_state.as_ref().unwrap().matrix,
        vec![vec![2., 0.1], vec![0.6, 1.]]
    );
}

#[test]
fn native_null_source_gain_noop_still_uses_owner_context_for_recipient_conversion() {
    let (mut s, mut r) = native_fixture(false);
    let source_id = r.members[0].sample_id.clone();
    r.specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap()
        .sources
        .get_mut(&source_id)
        .unwrap()
        .calibration
        .channel_gains = flow_core::ncf_saved_state::SavedField::Null;
    s.install_saved_spectral_registry(r).unwrap();
    assert_eq!(
        s.samples[1]
            .spectral_control
            .as_ref()
            .unwrap()
            .saved_assembly
            .as_ref()
            .unwrap()
            .last_model
            .as_ref()
            .unwrap()
            .matrix,
        vec![vec![1., 0.05], vec![0.4, 1.]]
    );
    s.dispatch("select_sample", json!({"id":source_id}))
        .unwrap();
    s.dispatch(
        "compensate",
        serde_json::to_value(model(json!([[1.], [0.3]]), json!([[1.]]), &["A-H"])).unwrap(),
    )
    .unwrap();
    assert_eq!(
        s.samples[1].compensation_state.as_ref().unwrap().matrix,
        vec![vec![1., 0.05], vec![0.6, 1.]]
    );
}

#[test]
fn native_library_self_reference_uses_raw_metadata_and_identity_residual() {
    use flow_core::spectral_specimen::{
        ResidualOverride, ResidualSelection, SourceOverride, SourceSelection,
    };
    let (mut s, mut r) = native_fixture(false);
    let cfg = &mut r.specimens[0].config;
    cfg.local_library.push(serde_json::from_value(json!({"setup_id":"native-alt","entry":{"id":"native-alt-entry","revision":1,"title":"Native alternate","role":"dye","material":"cells","detectors":["D0-H","D1-H"],"spectra":[{"source":{"name":"A-H","label":"A-H","range":1000},"values":[2.,1.4],"normalization":"fixed","normalization_detector":"D0-H","emission_detector":"D0-H"}]}})).unwrap());
    cfg.native_projection.as_mut().unwrap().libraries.insert(
        "native-alt".into(),
        native_reference([1., 1.], &[("A", [2., 1.4], "D0")]),
    );
    cfg.members[0].overrides = vec![SourceOverride {
        source_name: "A-H".into(),
        selection: SourceSelection::Library {
            setup_id: "native-alt".into(),
        },
    }];
    cfg.members[0].residual_overrides = vec![ResidualOverride {
        source_name: "A-H".into(),
        selection: ResidualSelection::Identity,
    }];
    s.install_saved_spectral_registry(r).unwrap();
    s.dispatch("refresh_spectral_specimen", json!({"id":"saved-spectral"}))
        .unwrap();
    let model = s.samples[0].compensation_state.as_ref().unwrap();
    assert_eq!(model.matrix, vec![vec![1., 0.2], vec![0.7, 1.]]);
    assert_eq!(
        model.residual_matrix,
        Some(vec![vec![1., 0.3], vec![0., 1.]])
    );
    assert_eq!(
        s.samples[0]
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap()
            .matrix,
        vec![vec![1.], vec![0.2]]
    );
}

fn native_saved_library_fixture() -> (Session, SavedSpectralRegistry) {
    use flow_core::spectral_specimen::SourceSelection;
    let (s, mut registry) = native_fixture(false);
    let cfg = &mut registry.specimens[0].config;
    cfg.local_library.push(serde_json::from_value(json!({"setup_id":"native-alt","entry":{"id":"native-alt-entry","revision":1,"title":"Native alternate","role":"dye","material":"cells","detectors":["D0-H","D1-H"],"spectra":[{"source":{"name":"A-H","label":"A-H","range":1000},"values":[2.,1.4],"normalization":"fixed","normalization_detector":"D0-H","emission_detector":"D0-H"}]}})).unwrap());
    let native = cfg.native_projection.as_mut().unwrap();
    native.libraries.insert(
        "native-alt".into(),
        native_reference([1., 1.], &[("A", [2., 1.4], "D0")]),
    );
    native
        .saved_library_sources
        .insert("A-H".into(), "native-alt".into());
    cfg.sources[0].selection = SourceSelection::Library {
        setup_id: "native-alt".into(),
    };
    native
        .library_groups
        .insert("native-alt".into(), "native-row".into());
    native.rebuild = Some(serde_json::from_value(json!({
        "first_acquired": native_context([1., 1.]),
        "acquired_owner": {
            "gain_target": native.common.gains,
            "laser_target": native.common.lasers,
            "origin_channel_gains": {"D0":1., "D1":2.},
            "origin_gain_custom": false,
            "normalization_to_peak": true,
            "height_layout": {"channels":["D0","D1"], "channel_parameters":["D0-H","D1-H"], "source_selection":{"status":"null"}},
            "area_layout": null,
            "residual_layout": null
        },
        "acquired_recipients": native.recipients,
        "library_order": ["native-row"],
        "selected_libraries": ["native-row"],
        "source_registry": {
            "controls": [{"native_id":1,"sample_id":cfg.members[0].sample_id,"dye":"A","source_name":"donor","selected":false,"sources":["A-H"]}],
            "sample_order": cfg.members.iter().map(|m| m.sample_id.clone()).collect::<Vec<_>>(),
            "libraries": [{"native_id":2,"group_id":"native-row","dye":"A","source_name":"native alternate","selected":true,"sources":{"A-H":"native-alt"}}]
        },
        "source_selections": cfg.sources.iter().map(|s| (s.source_name.clone(),s.selection.clone())).collect::<std::collections::BTreeMap<_,_>>()
    })).unwrap());
    (s, registry)
}

fn saved_assembly(s: &Session, index: usize) -> &CompensationState {
    s.samples[index]
        .spectral_control
        .as_ref()
        .unwrap()
        .saved_assembly
        .as_ref()
        .unwrap()
        .last_model
        .as_ref()
        .unwrap()
}

#[test]
fn native_saved_library_retains_owner_reference_and_full_residual_until_refresh() {
    let (mut s, registry) = native_saved_library_fixture();
    s.install_saved_spectral_registry(registry).unwrap();
    assert_eq!(
        saved_assembly(&s, 1).matrix,
        vec![vec![1., 0.05], vec![0.8, 1.]]
    );
    assert_eq!(
        saved_assembly(&s, 1).residual_matrix,
        Some(vec![vec![1., 0.3], vec![0.4, 1.]])
    );
    let before = s.export_project().unwrap();
    let mut downgraded: Value = serde_json::from_str(&before).unwrap();
    assert_eq!(downgraded["version"], 57);
    downgraded["version"] = json!(55);
    assert!(Session::default()
        .import_project(&downgraded.to_string())
        .unwrap_err()
        .contains("version 57"));
    let mut reopened = Session::default();
    reopened.import_project(&before).unwrap();
    assert_eq!(reopened.spectral_specimens, s.spectral_specimens);
    assert_eq!(saved_assembly(&reopened, 1), saved_assembly(&s, 1));
    let cfg = &s.spectral_specimens[0].config;
    let preview = s
        .preview_native_specimen_library(cfg, "native-alt")
        .unwrap();
    assert_eq!(preview.detectors, vec!["D0-H", "D1-H"]);
    assert_eq!(preview.spectra[0].values, vec![1., 1.4]);
    assert_eq!(preview.residual_reset_sources, vec!["A-H"]);
    // Preview does not change the load-time owner/reference or saved selector.
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("refresh_spectral_specimen", json!({"id":"saved-spectral"}))
        .unwrap();
    assert!(s.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap()
        .saved_library_sources
        .is_empty());
    let result = s.samples[1].compensation_state.as_ref().unwrap();
    assert_eq!(result.matrix, vec![vec![1., 0.05], vec![2.8, 1.]]);
    assert_eq!(
        result.residual_matrix,
        Some(vec![vec![1., 0.3], vec![0., 1.]])
    );
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn native_library_self_selection_bypasses_saved_owner_freeze() {
    use flow_core::spectral_specimen::{
        ResidualOverride, ResidualSelection, SourceOverride, SourceSelection,
    };
    let (mut s, mut registry) = native_saved_library_fixture();
    let member = &mut registry.specimens[0].config.members[0];
    member.overrides = vec![SourceOverride {
        source_name: "A-H".into(),
        selection: SourceSelection::Library {
            setup_id: "native-alt".into(),
        },
    }];
    member.residual_overrides = vec![ResidualOverride {
        source_name: "A-H".into(),
        selection: ResidualSelection::Identity,
    }];
    s.install_saved_spectral_registry(registry).unwrap();
    assert_eq!(
        saved_assembly(&s, 0).matrix,
        vec![vec![1., 0.2], vec![0.7, 1.]]
    );
    assert_eq!(
        saved_assembly(&s, 0).residual_matrix,
        Some(vec![vec![1., 0.3], vec![0., 1.]])
    );
    assert_eq!(
        saved_assembly(&s, 1).matrix,
        vec![vec![1., 0.05], vec![0.8, 1.]]
    );
    assert_eq!(
        saved_assembly(&s, 1).residual_matrix,
        Some(vec![vec![1., 0.3], vec![0.4, 1.]])
    );
}

#[test]
fn native_library_quick_control_edit_and_rename_do_not_refresh_saved_owner() {
    let (mut s, registry) = native_saved_library_fixture();
    s.install_saved_spectral_registry(registry).unwrap();
    let accepted = s.samples[1].compensation_state.clone();
    let donor = s.samples[0].id.clone();
    s.dispatch("select_sample", json!({"id":donor})).unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":2,"target":3,"percent":25}),
    )
    .unwrap();
    assert_eq!(
        s.samples[0]
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns["A-H"]["B-H"],
        0.25
    );
    assert_eq!(s.samples[1].compensation_state, accepted);
    let model = saved_assembly(&s, 1);
    assert_eq!(model.matrix, vec![vec![1., 0.05], vec![0.8, 1.]]);
    assert_eq!(
        model.residual_matrix,
        Some(vec![vec![1., 0.3], vec![0.4, 1.]])
    );
    let mut config = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    config["id"] = json!("saved-spectral");
    config["name"] = json!("Renamed");
    s.dispatch("configure_spectral_specimen", config).unwrap();
    assert_eq!(s.samples[1].compensation_state, accepted);
    assert_eq!(saved_assembly(&s, 1).matrix[1][0], 0.8);
    assert_eq!(
        s.spectral_specimens[0]
            .config
            .native_projection
            .as_ref()
            .unwrap()
            .saved_library_sources["A-H"],
        "native-alt"
    );
}

#[test]
fn native_library_selection_change_cannot_revive_load_time_baseline() {
    let (mut s, registry) = native_saved_library_fixture();
    s.install_saved_spectral_registry(registry).unwrap();
    let mut config = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    config["id"] = json!("saved-spectral");
    let old_payload = config.clone();
    config["sources"][0]["selection"] = json!({"kind":"control","sample_id":s.samples[0].id});
    s.dispatch("configure_spectral_specimen", config).unwrap();
    assert!(s.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap()
        .saved_library_sources
        .is_empty());
    // Source Apply now calibrates the editable library snapshots. An earlier
    // draft must not overwrite those snapshots with stale acquisition values.
    let after = s.export_project().unwrap();
    let error = s
        .dispatch("configure_spectral_specimen", old_payload.clone())
        .unwrap_err();
    assert!(
        error.contains("exact saved acquisition metadata"),
        "{error}"
    );
    assert_eq!(s.export_project().unwrap(), after);
    // A current draft can switch back, but even an explicitly restored frozen
    // map cannot resurrect the pre-Apply load-time owner column.
    let mut current = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    current["id"] = json!("saved-spectral");
    current["sources"][0]["selection"] = old_payload["sources"][0]["selection"].clone();
    current["native_projection"]["saved_library_sources"] =
        old_payload["native_projection"]["saved_library_sources"].clone();
    s.dispatch("configure_spectral_specimen", current).unwrap();
    let model = s.samples[1].compensation_state.as_ref().unwrap();
    let column = model
        .source_channels
        .as_ref()
        .unwrap()
        .iter()
        .position(|source| source.name == "A-H")
        .unwrap();
    // Full native Apply restores the acquired peak-normalization policy.
    // Library [2, 1.4] -> normalized [1, 1.4] in the common gain frame,
    // recipient D1 gain doubles it to [1, 2.8], then peak normalization gives
    // [1 / 2.8, 1]. The old loaded [1, 0.8] must never return.
    assert!((model.matrix[0][column] - 1. / 2.8).abs() < 1e-12);
    assert_eq!(model.matrix[1][column], 1.);
    assert!(s.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap()
        .saved_library_sources
        .is_empty());
}

#[test]
fn native_library_catalog_mutations_are_atomic_and_delete_cleans_self_residual() {
    use flow_core::spectral_specimen::{
        ResidualOverride, ResidualSelection, SourceOverride, SourceSelection,
    };
    let (mut s, mut registry) = native_saved_library_fixture();
    let member = &mut registry.specimens[0].config.members[0];
    member.overrides = vec![SourceOverride {
        source_name: "A-H".into(),
        selection: SourceSelection::Library {
            setup_id: "native-alt".into(),
        },
    }];
    member.residual_overrides = vec![ResidualOverride {
        source_name: "A-H".into(),
        selection: ResidualSelection::Identity,
    }];
    s.install_saved_spectral_registry(registry).unwrap();
    let before = s.export_project().unwrap();
    for command in ["replace_specimen_library", "import_specimen_library"] {
        assert!(s
            .dispatch(
                command,
                json!({"id":"saved-spectral","setup_id":"native-alt","catalog_id":"any"})
            )
            .unwrap_err()
            .contains("exact saved acquisition metadata"));
        assert_eq!(s.export_project().unwrap(), before);
    }
    let mut config = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    config["id"] = json!("saved-spectral");
    config["local_library"][0]["entry"]["spectra"][0]["values"] = json!([1., 0.1]);
    assert!(s
        .dispatch("configure_spectral_specimen", config)
        .unwrap_err()
        .contains("exact saved acquisition metadata"));
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch(
        "remove_specimen_library",
        json!({"id":"saved-spectral","setup_id":"native-alt"}),
    )
    .unwrap();
    let config = &s.spectral_specimens[0].config;
    assert!(config.local_library.is_empty());
    assert!(config
        .native_projection
        .as_ref()
        .unwrap()
        .libraries
        .is_empty());
    assert!(config
        .native_projection
        .as_ref()
        .unwrap()
        .saved_library_sources
        .is_empty());
    // The native dialog resets a deleted self source to the member's own
    // control for both spectra and residuals, independently of aggregate defaults.
    assert_eq!(
        config.members[0].overrides,
        vec![SourceOverride {
            source_name: "A-H".into(),
            selection: SourceSelection::Control {
                sample_id: config.members[0].sample_id.clone(),
            },
        }]
    );
    assert_eq!(
        config.members[0].residual_overrides,
        vec![ResidualOverride {
            source_name: "A-H".into(),
            selection: ResidualSelection::Control {
                sample_id: config.members[0].sample_id.clone(),
            },
        }]
    );
    assert_eq!(
        s.samples[1]
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix,
        Some(vec![vec![1.]])
    );
}

#[test]
fn native_library_without_acquisition_context_rejects_delete_without_mutating_owner() {
    let (mut s, mut registry) = native_saved_library_fixture();
    registry.specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap()
        .rebuild = None;
    registry.specimens[0].config.members[0].own_sources.clear();
    registry.members[0].residual_columns.clear();
    s.install_saved_spectral_registry(registry).unwrap();
    let before = s.export_project().unwrap();
    let error = s
        .dispatch(
            "remove_specimen_library",
            json!({"id":"saved-spectral","setup_id":"native-alt"}),
        )
        .unwrap_err();
    assert!(error.contains("restore the original NCF again"), "{error}");
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn native_library_aggregate_chooser_releases_only_changed_saved_columns() {
    let (mut s, registry) = native_saved_library_fixture();
    s.install_saved_spectral_registry(registry).unwrap();
    let opened = s
        .dispatch(
            "open_specimen_spectral_draft",
            json!({"id":"saved-spectral"}),
        )
        .unwrap();
    assert_eq!(opened["matrix"], json!([[1., 0.3], [0.4, 1.]]));
    let before = s.export_project().unwrap();
    let request = json!({"specimen_id":"saved-spectral","base":opened["base"],"operations":[
        {"kind":"select","source_name":"A-H","selection":{"kind":"control","sample_id":s.samples[0].id}},
        {"kind":"select","source_name":"A-H","selection":{"kind":"library","setup_id":"native-alt"}}
    ]});
    let preview = s
        .dispatch("preview_specimen_spectral_draft", request.clone())
        .unwrap();
    assert_eq!(preview["matrix"], json!([[1., 0.3], [0., 1.]]));
    assert!(preview["config"]["native_projection"]
        .get("saved_library_sources")
        .is_none());
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("apply_specimen_spectral_draft", request)
        .unwrap();
    assert_eq!(
        s.samples[1].compensation_state.as_ref().unwrap().matrix[1][0],
        2.8
    );
    assert!(s.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap()
        .saved_library_sources
        .is_empty());
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn native_library_preview_uses_selected_pulse_not_all_specimen_detectors() {
    let (s, registry) = native_saved_library_fixture();
    let mut config = registry.specimens[0].config.clone();
    config.paired = true;
    config.detectors.extend(["D0-A".into(), "D1-A".into()]);
    let preview = s
        .preview_native_specimen_library(&config, "native-alt")
        .unwrap();
    assert_eq!(preview.detectors, vec!["D0-H", "D1-H"]);
    assert_eq!(preview.spectra[0].values, vec![1., 1.4]);
}

fn native_manual_pending_fixture() -> Session {
    let (mut session, mut registry) = native_fixture(false);
    registry.specimens[0].config.members[1].auto_update = false;
    session.install_saved_spectral_registry(registry).unwrap();
    // Saved native NeedManualUnmix is authority; serialized working columns are
    // deliberately still present to prove reopening never exposes that cache.
    let mut saved: Value = serde_json::from_str(&session.export_project().unwrap()).unwrap();
    saved["version"] = json!(57);
    saved["session"]["samples"][1]["spectral_control"]["manual_unmix_required"] = json!(true);
    saved["session"]["samples"][1]["spectral_control"]["needs_update"] = json!(true);
    let mut reopened = Session::default();
    reopened.import_project(&saved.to_string()).unwrap();
    reopened
}

fn assert_manual_dyes_unavailable(session: &Session) {
    let sample = &session.samples[1];
    assert!(
        sample
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
    assert!(sample.unmixed_cache.is_none());
    assert_eq!(sample.data().events(), sample.original.events());
    assert_eq!(&sample.data().columns[..2], &sample.original.columns);
    sample.data().require_channels(&[0, 1]).unwrap();
    for i in 2..sample.data().channels.len() {
        assert!(sample.data().columns[i].is_empty());
        assert!(sample.data().require_channels(&[i]).is_err());
    }
    sample.data().validate().unwrap();
}

#[test]
fn native_manual_unmix_reopen_withholds_saved_dye_cache_and_preserves_raw() {
    let mut session = native_manual_pending_fixture();
    assert_manual_dyes_unavailable(&session);
    let id = session.samples[1].id.clone();
    session.dispatch("select_sample", json!({"id":id})).unwrap();
    assert!(session.export_events("csv", false).is_err());
    assert!(session.export_raw_events("csv", false).is_ok());
    let saved = session.export_project().unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&saved).unwrap()["version"],
        57
    );
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_manual_dyes_unavailable(&reopened);
    let mut downgraded: Value = serde_json::from_str(&saved).unwrap();
    downgraded["version"] = json!(56);
    assert!(Session::default()
        .import_project(&downgraded.to_string())
        .unwrap_err()
        .contains("require project version 57"));
}

#[test]
fn native_manual_unmix_changed_model_waits_for_refresh_and_history_restores_boundary() {
    let mut session = native_manual_pending_fixture();
    let donor = session.samples[0].id.clone();
    session
        .dispatch("select_sample", json!({"id":donor}))
        .unwrap();
    session
        .dispatch(
            "compensate",
            serde_json::to_value(model(json!([[1.], [0.3]]), json!([[1.]]), &["A-H"])).unwrap(),
        )
        .unwrap();
    assert_manual_dyes_unavailable(&session);
    let control = session.samples[1].spectral_control.as_ref().unwrap();
    assert!(control.needs_update);
    assert!(control.pending_model.is_none());
    assert_eq!(
        session.samples[1]
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix,
        vec![vec![1., 0.05], vec![1.2, 1.]]
    );
    let expected = session.samples[1]
        .compensation_state
        .as_ref()
        .unwrap()
        .apply(&session.samples[1].original)
        .unwrap()
        .0;
    session
        .dispatch("refresh_spectral_specimen", json!({"id":"saved-spectral"}))
        .unwrap();
    assert!(
        !session.samples[1]
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
    assert!(
        !session.samples[1]
            .spectral_control
            .as_ref()
            .unwrap()
            .needs_update
    );
    assert_eq!(session.samples[1].data().columns, expected.columns);
    session.dispatch("undo_compensation", json!({})).unwrap();
    assert_manual_dyes_unavailable(&session);
    session.dispatch("redo_compensation", json!({})).unwrap();
    assert!(
        !session.samples[1]
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
    assert_eq!(session.samples[1].data().columns, expected.columns);
}

#[test]
fn native_manual_unmix_flag_requires_native_context() {
    let (mut session, registry) = fixture(false);
    session.install_saved_spectral_registry(registry).unwrap();
    let mut saved: Value = serde_json::from_str(&session.export_project().unwrap()).unwrap();
    saved["version"] = json!(57);
    saved["session"]["samples"][1]["spectral_control"]["manual_unmix_required"] = json!(true);
    assert!(Session::default()
        .import_project(&saved.to_string())
        .unwrap_err()
        .contains("requires a native spectral projection"));
}

#[test]
fn native_library_deletion_manual_self_selection_hides_dyes_until_explicit_refresh() {
    use flow_core::spectral_specimen::{SourceOverride, SourceSelection};
    let (mut session, mut registry) = native_saved_library_fixture();
    let member = &mut registry.specimens[0].config.members[0];
    member.auto_update = false;
    member.overrides.push(SourceOverride {
        source_name: "A-H".into(),
        selection: SourceSelection::Library {
            setup_id: "native-alt".into(),
        },
    });
    session.install_saved_spectral_registry(registry).unwrap();
    let donor = session.samples[0].id.clone();
    session
        .dispatch("select_sample", json!({"id":donor}))
        .unwrap();
    let dye_plot = session.active().unwrap().active_plot_id.clone().unwrap();
    session.dispatch("set_plot",json!({"plot_id":dye_plot,"settings":{"x":2,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();

    let before = session.samples[0].compensation_state.clone();
    let before_data = session.samples[0].data().columns.clone();
    session
        .dispatch(
            "remove_specimen_library",
            json!({
                "id":"saved-spectral", "setup_id":"native-alt"
            }),
        )
        .unwrap();
    let sample = &session.samples[0];
    let control = sample.spectral_control.as_ref().unwrap();
    assert!(sample.plots.iter().any(|p| p.id == dye_plot));
    assert!(control.manual_unmix_required);
    assert!(control.needs_update);
    assert!(control.pending_model.is_none());
    assert_ne!(sample.compensation_state, before);
    assert!(sample.data().require_channels(&[2]).is_err());
    assert_eq!(&sample.data().columns[..2], &sample.original.columns);
    let saved = session.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert!(reopened.samples[0].data().require_channels(&[2]).is_err());
    session.dispatch("undo_compensation", json!({})).unwrap();
    assert!(
        !session.samples[0]
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
    assert_eq!(session.samples[0].compensation_state, before);
    assert_eq!(session.samples[0].data().columns, before_data);
    session.dispatch("redo_compensation", json!({})).unwrap();
    assert!(
        session.samples[0]
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
    assert!(session.samples[0].data().require_channels(&[2]).is_err());
    session
        .dispatch("refresh_spectral_specimen", json!({"id":"saved-spectral"}))
        .unwrap();
    assert!(
        !session.samples[0]
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
    session.samples[0].data().require_channels(&[2]).unwrap();
}

#[test]
fn native_library_removal_cascades_dye_plots_and_gates_but_keeps_raw_histogram_and_local_domain() {
    use flow_core::spectral_specimen::MemberAssembly;
    let (mut s, mut registry) = native_saved_library_fixture();
    registry.specimens[0].config.members[0].assembly = MemberAssembly::LocalOnly;
    s.install_saved_spectral_registry(registry).unwrap();
    let raw =
        serde_json::to_value(s.samples.iter().map(|s| &s.original).collect::<Vec<_>>()).unwrap();
    // The local-only member retains its B display even though the owner loses B.
    let donor = s.samples[0].id.clone();
    s.dispatch("select_sample", json!({"id":donor})).unwrap();
    let local_plot = s.active().unwrap().active_plot_id.clone().unwrap();
    let settings = |x, y| json!({"x":x,"y":y,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100});
    s.dispatch(
        "set_plot",
        json!({"plot_id":local_plot,"settings":settings(3,0)}),
    )
    .unwrap();
    let local_before = s.samples[0].plots.clone();
    let local_model = s.samples[0].compensation_state.clone();
    let recipient = s.samples[1].id.clone();
    s.dispatch("select_sample", json!({"id":recipient}))
        .unwrap();
    let dye_plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch(
        "set_plot",
        json!({"plot_id":dye_plot,"settings":settings(3,0)}),
    )
    .unwrap();
    s.dispatch("add_gate",json!({"plot_id":dye_plot,"name":"Removed B gate","shape":{"type":"rectangle","x_min":0.,"x_max":200.,"y_min":0.,"y_max":200.}})).unwrap();
    let gate = s.samples[1].gates.last().unwrap().id.clone();
    s.dispatch(
        "create_logical_gate",
        json!({"name":"Dependent logical","logic":{"op":"not","left_id":null,"right_id":gate}}),
    )
    .unwrap();
    let logical = s.samples[1].gates.last().unwrap().id.clone();
    s.dispatch(
        "create_plot",
        json!({"kind":"histogram","population_gate_id":logical,"settings":settings(0,3)}),
    )
    .unwrap();
    let raw_plot = s.active().unwrap().active_plot_id.clone().unwrap();
    let before = s.export_project().unwrap();
    s.dispatch(
        "remove_specimen_library",
        json!({"id":"saved-spectral","setup_id":"native-alt"}),
    )
    .unwrap();
    assert_eq!(
        s.spectral_specimens[0]
            .config
            .sources
            .iter()
            .map(|s| s.source_name.as_str())
            .collect::<Vec<_>>(),
        vec!["A-H"]
    );
    assert_eq!(s.samples[0].plots, local_before);
    assert_eq!(s.samples[0].compensation_state, local_model);
    assert_eq!(
        s.spectral_specimens[0].config.members[0].own_sources,
        vec!["A-H"]
    );
    assert_eq!(s.samples[1].plots.len(), 1);
    assert_eq!(s.samples[1].plots[0].id, raw_plot);
    assert!(s.samples[1].plots[0].population_gate_id.is_none());
    assert!(s.samples[1].gates.is_empty());
    assert_eq!(
        serde_json::to_value(s.samples.iter().map(|s| &s.original).collect::<Vec<_>>()).unwrap(),
        raw
    );
    assert_eq!(
        s.dispatch("plot_view", json!({"plot_id":raw_plot}))
            .unwrap()["data"]["available"],
        true
    );
    let after = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&after).unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
}

#[test]
fn native_last_library_without_donor_can_leave_an_empty_existing_group() {
    let (mut s, mut registry) = native_saved_library_fixture();
    let cfg = &mut registry.specimens[0].config;
    cfg.members[0].own_sources.clear();
    cfg.native_projection
        .as_mut()
        .unwrap()
        .rebuild
        .as_mut()
        .unwrap()
        .source_registry
        .as_mut()
        .unwrap()
        .controls
        .clear();
    registry.members[0].residual_columns.clear();
    s.install_saved_spectral_registry(registry).unwrap();
    let raw =
        serde_json::to_value(s.samples.iter().map(|s| &s.original).collect::<Vec<_>>()).unwrap();
    let before = s.export_project().unwrap();
    s.dispatch(
        "remove_specimen_library",
        json!({"id":"saved-spectral","setup_id":"native-alt"}),
    )
    .unwrap();
    assert!(s.spectral_specimens[0].config.sources.is_empty());
    for sample in &s.samples {
        assert!(sample.compensation_state.is_none());
        for name in ["A-H", "B-H"] {
            let index = sample
                .data()
                .channels
                .iter()
                .position(|c| c.name == name)
                .unwrap();
            assert!(sample.data().unavailable_channels.contains_key(&index));
        }
    }
    assert_eq!(
        serde_json::to_value(s.samples.iter().map(|s| &s.original).collect::<Vec<_>>()).unwrap(),
        raw
    );
    let after = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&after).unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
}

#[test]
fn native_library_delete_removes_both_height_and_area_snapshots_of_one_saved_row() {
    let (mut s, mut registry) = native_saved_library_fixture();
    let cfg = &mut registry.specimens[0].config;
    let mut area_library = cfg.local_library[0].clone();
    area_library.setup_id = "native-alt-area".into();
    area_library.entry.id = "native-alt-area-entry".into();
    for name in &mut area_library.entry.detectors {
        *name = name.replace("-H", "-A");
    }
    for row in &mut area_library.entry.spectra {
        row.source.name = "A-A".into();
        row.source.label = "A-A".into();
        row.normalization_detector = Some("D0-A".into());
        row.emission_detector = Some("D0-A".into());
    }
    cfg.local_library.push(area_library);
    let native = cfg.native_projection.as_mut().unwrap();
    let mut refs = native.libraries["native-alt"].clone();
    let mut area = refs.height.clone().unwrap();
    for name in &mut area.channel_parameters {
        *name = name.replace("-H", "-A");
    }
    area.spectra[0].parameter = Some("A-A".into());
    refs.area = Some(area);
    native.libraries.insert("native-alt".into(), refs.clone());
    native.libraries.insert("native-alt-area".into(), refs);
    native
        .library_groups
        .insert("native-alt-area".into(), "native-row".into());
    native
        .rebuild
        .as_mut()
        .unwrap()
        .source_registry
        .as_mut()
        .unwrap()
        .libraries[0]
        .sources
        .insert("A-A".into(), "native-alt-area".into());
    s.install_saved_spectral_registry(registry).unwrap();
    let before = s.export_project().unwrap();
    // A row is deleted as one object even when its area half is not selected.
    s.dispatch(
        "remove_specimen_library",
        json!({"id":"saved-spectral","setup_id":"native-alt-area"}),
    )
    .unwrap();
    let cfg = &s.spectral_specimens[0].config;
    assert!(cfg.local_library.is_empty());
    assert!(cfg.native_projection.as_ref().unwrap().libraries.is_empty());
    assert!(cfg
        .native_projection
        .as_ref()
        .unwrap()
        .library_groups
        .is_empty());
    assert_eq!(cfg.sources.len(), 1);
    assert_eq!(cfg.sources[0].source_name, "A-H");
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn native_library_manual_guard_ignores_same_dye_control_fallback_without_self_change() {
    let (mut s, mut registry) = native_saved_library_fixture();
    registry.specimens[0].config.members[0].auto_update = false;
    s.install_saved_spectral_registry(registry).unwrap();
    s.dispatch(
        "remove_specimen_library",
        json!({"id":"saved-spectral","setup_id":"native-alt"}),
    )
    .unwrap();
    assert!(
        !s.samples[0]
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
}

#[test]
fn native_library_manual_guard_marks_other_owned_dyes_when_selected_library_has_no_replacement() {
    let (mut s, mut registry) = native_saved_library_fixture();
    let cfg = &mut registry.specimens[0].config;
    cfg.members[0].auto_update = false;
    cfg.members[0].own_sources = vec!["B-H".into()];
    cfg.sources[1].selection = flow_core::spectral_specimen::SourceSelection::Control {
        sample_id: cfg.members[0].sample_id.clone(),
    };
    let native = cfg.native_projection.as_mut().unwrap();
    native.sources.insert(
        cfg.members[0].sample_id.clone(),
        native_reference([1., 1.], &[("B", [0.2, 1.], "D1")]),
    );
    let row = &mut native
        .rebuild
        .as_mut()
        .unwrap()
        .source_registry
        .as_mut()
        .unwrap()
        .controls[0];
    row.selected = true;
    row.dye = "B".into();
    row.sources = vec!["B-H".into()];
    registry.members[0].local_source = Some(model(json!([[0.2], [1.]]), json!([[1.]]), &["B-H"]));
    registry.members[0].residual_columns = [("B-H".into(), [("B-H".into(), 1.)].into())].into();
    s.install_saved_spectral_registry(registry).unwrap();
    s.dispatch(
        "remove_specimen_library",
        json!({"id":"saved-spectral","setup_id":"native-alt"}),
    )
    .unwrap();
    assert_eq!(s.spectral_specimens[0].config.sources.len(), 1);
    assert_eq!(s.spectral_specimens[0].config.sources[0].source_name, "B-H");
    assert_eq!(
        s.spectral_specimens[0].config.members[0].own_sources,
        vec!["B-H"]
    );
    assert!(
        s.samples[0]
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
    for name in ["A-H", "B-H"] {
        let index = s.samples[0]
            .data()
            .channels
            .iter()
            .position(|c| c.name == name)
            .unwrap();
        assert!(s.samples[0]
            .data()
            .unavailable_channels
            .contains_key(&index));
    }
}

#[test]
fn native_unselected_library_deletion_does_not_mark_manual_unmix() {
    use flow_core::spectral_specimen::SourceSelection;
    let (mut s, mut registry) = native_saved_library_fixture();
    let cfg = &mut registry.specimens[0].config;
    cfg.members[0].auto_update = false;
    cfg.sources[0].selection = SourceSelection::Control {
        sample_id: cfg.members[0].sample_id.clone(),
    };
    let native = cfg.native_projection.as_mut().unwrap();
    native.saved_library_sources.clear();
    let rebuild = native.rebuild.as_mut().unwrap();
    rebuild.selected_libraries.clear();
    rebuild.source_selections = cfg
        .sources
        .iter()
        .map(|s| (s.source_name.clone(), s.selection.clone()))
        .collect();
    let rows = rebuild.source_registry.as_mut().unwrap();
    rows.controls[0].selected = true;
    rows.libraries[0].selected = false;
    s.install_saved_spectral_registry(registry).unwrap();
    s.dispatch(
        "remove_specimen_library",
        json!({"id":"saved-spectral","setup_id":"native-alt"}),
    )
    .unwrap();
    assert!(
        !s.samples[0]
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
}

#[test]
fn native_library_removal_history_remaps_surviving_plot_and_gate_axes_by_channel_name() {
    use flow_core::spectral_specimen::SourceSelection;
    let (mut s, mut registry) = native_saved_library_fixture();
    let cfg = &mut registry.specimens[0].config;
    cfg.members[0].own_sources.clear();
    registry.members[0].residual_columns.clear();
    let mut library = cfg.local_library[0].clone();
    library.setup_id = "native-b".into();
    library.entry.id = "native-b-entry".into();
    library.entry.spectra[0].source.name = "B-H".into();
    library.entry.spectra[0].source.label = "B-H".into();
    library.entry.spectra[0].values = vec![0.1, 1.];
    library.entry.spectra[0].normalization_detector = Some("D1-H".into());
    library.entry.spectra[0].emission_detector = Some("D1-H".into());
    cfg.local_library.push(library);
    cfg.sources[1].selection = SourceSelection::Library {
        setup_id: "native-b".into(),
    };
    let native = cfg.native_projection.as_mut().unwrap();
    native.libraries.insert(
        "native-b".into(),
        native_reference([1., 1.], &[("B", [0.1, 1.], "D1")]),
    );
    native
        .library_groups
        .insert("native-b".into(), "native-row-b".into());
    native
        .saved_library_sources
        .insert("B-H".into(), "native-b".into());
    let rebuild = native.rebuild.as_mut().unwrap();
    rebuild.library_order.push("native-row-b".into());
    rebuild.selected_libraries.push("native-row-b".into());
    rebuild.source_selections = cfg
        .sources
        .iter()
        .map(|s| (s.source_name.clone(), s.selection.clone()))
        .collect();
    let rows = rebuild.source_registry.as_mut().unwrap();
    rows.controls.clear();
    rows.libraries.push(serde_json::from_value(json!({"native_id":3,"group_id":"native-row-b","dye":"B","source_name":"B library","selected":true,"sources":{"B-H":"native-b"}})).unwrap());
    s.install_saved_spectral_registry(registry).unwrap();
    let settings = |x, y| json!({"x":x,"y":y,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100});
    let removed_plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch(
        "set_plot",
        json!({"plot_id":removed_plot,"settings":settings(2,0)}),
    )
    .unwrap();
    s.dispatch(
        "create_plot",
        json!({"kind":"scatter","settings":settings(3,0)}),
    )
    .unwrap();
    let surviving_plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("add_gate",json!({"plot_id":surviving_plot,"name":"B survives","shape":{"type":"rectangle","x_min":0.,"x_max":200.,"y_min":0.,"y_max":200.}})).unwrap();
    let before = s.export_project().unwrap();
    s.dispatch(
        "remove_specimen_library",
        json!({"id":"saved-spectral","setup_id":"native-alt"}),
    )
    .unwrap();
    let sample = &s.samples[1];
    let plot = sample
        .plots
        .iter()
        .find(|p| p.id == surviving_plot)
        .unwrap();
    assert_eq!(plot.settings.x, 2);
    assert_eq!(sample.data().channels[plot.settings.x].name, "B-H");
    assert_eq!(sample.gates[0].geometry().unwrap().x, 2);
    let after = s.export_project().unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
}

#[test]
fn native_source_dialog_cleans_historically_unavailable_dye_without_new_domain_removal() {
    use flow_core::spectral_specimen::SourceSelection;
    let (mut s, mut registry) = native_saved_library_fixture();
    let cfg = &mut registry.specimens[0].config;
    cfg.sources.retain(|row| row.source_name == "A-H");
    cfg.sources[0].selection = SourceSelection::Control {
        sample_id: cfg.members[0].sample_id.clone(),
    };
    let native = cfg.native_projection.as_mut().unwrap();
    native.saved_library_sources.clear();
    let rebuild = native.rebuild.as_mut().unwrap();
    rebuild.selected_libraries.clear();
    rebuild.source_selections = cfg
        .sources
        .iter()
        .map(|s| (s.source_name.clone(), s.selection.clone()))
        .collect();
    rebuild.source_registry.as_mut().unwrap().controls[0].selected = true;
    rebuild.source_registry.as_mut().unwrap().libraries[0].selected = false;
    for member in &mut registry.members {
        member.applied = Some(model(json!([[1.], [0.2]]), json!([[1.]]), &["A-H"]));
    }
    s.install_saved_spectral_registry(registry).unwrap();
    let historic = Channel {
        name: "Historic-H".into(),
        label: "Historic-H".into(),
        range: 1000.,
    };
    s.samples[1]
        .declared_spectral_channels
        .push(historic.clone());
    let working = s.samples[1].working.as_mut().unwrap();
    working.unavailable_channels.insert(
        working.channels.len(),
        "Derived channel is unavailable: Historic-H".into(),
    );
    working.channels.push(historic);
    working.columns.push(vec![]);
    working.validate().unwrap();
    let index = s.samples[1]
        .data()
        .channels
        .iter()
        .position(|c| c.name == "Historic-H")
        .unwrap();
    let plot = s.samples[1].plots[0].id.clone();
    s.dispatch("set_plot",json!({"plot_id":plot,"settings":{"x":index,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    let before = s.export_project().unwrap();
    s.dispatch(
        "remove_specimen_library",
        json!({"id":"saved-spectral","setup_id":"native-alt"}),
    )
    .unwrap();
    assert_eq!(s.spectral_specimens[0].config.sources.len(), 1);
    assert!(!s.samples[1].plots.iter().any(|p| p.id == plot));
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn native_raw_self_choice_upgrades_legacy_project_without_pending_flags() {
    let (mut session, registry) = native_saved_library_fixture();
    let specimen_id = registry.specimens[0].id.clone();
    let sample_id = registry.specimens[0].config.members[0].sample_id.clone();
    session.install_saved_spectral_registry(registry).unwrap();
    let before: Value = serde_json::from_str(&session.export_project().unwrap()).unwrap();
    assert!(before["version"].as_u64().unwrap() < 69);
    assert!(session.samples.iter().all(|s| s
        .spectral_control
        .as_ref()
        .unwrap()
        .native_reference_pending
        .is_none()));
    let mut request = json!({
        "id":specimen_id,"expected_config":session.spectral_specimens[0].config,
        "actions":[{"kind":"self","sample_id":sample_id,"selection":{"kind":"library","setup_id":"native-alt"}}]
    });
    let preview = session
        .dispatch("preview_native_source_dialog", request.clone())
        .unwrap();
    request["base"] = preview["base"].clone();
    session
        .dispatch("apply_native_source_dialog", request)
        .unwrap();
    let saved = session.export_project().unwrap();
    let value: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(value["version"], 69);
    let path = "/session/spectral_specimens/0/config/native_projection/rebuild/source_registry/controls/0/selected_self_native_id";
    assert_eq!(value.pointer(path), Some(&json!(2)));
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    let reopened: Value = serde_json::from_str(&reopened.export_project().unwrap()).unwrap();
    assert_eq!(reopened.pointer(path), value.pointer(path));
    let mut downgraded = value;
    downgraded["version"] = json!(68);
    assert!(Session::default()
        .import_project(&downgraded.to_string())
        .unwrap_err()
        .contains("version 69"));
}

#[test]
fn native_pending_validation_with_unknown_legacy_self_id_rejects_without_mutation() {
    let (mut session, mut registry) = native_saved_library_fixture();
    let specimen_id = registry.specimens[0].id.clone();
    registry.members[0].native_reference_pending = Some(
        serde_json::from_value(json!({
            "need_manual_update":false,"need_manual_validate":true,
            "manual_validate_parameters":{"status":"null"}
        }))
        .unwrap(),
    );
    session.install_saved_spectral_registry(registry).unwrap();
    let before = session.export_project().unwrap();
    let request = json!({
        "id":specimen_id,"expected_config":session.spectral_specimens[0].config,
        "actions":[{"kind":"main","selection":{"kind":"library","setup_id":"native-alt"},"checked":true}]
    });
    let error = session
        .dispatch("preview_native_source_dialog", request)
        .unwrap_err();
    assert!(error.contains("raw self-source IDs"), "{error}");
    assert_eq!(session.export_project().unwrap(), before);
}
