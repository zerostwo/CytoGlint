use flow_core::{
    fcs,
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;

fn wire(reversed: bool) -> Vec<u8> {
    let mut metadata: BTreeMap<String, String> = serde_json::from_str(include_str!(
        "../../../fixtures/fcs-spectral-wire-metadata.json"
    ))
    .unwrap();
    metadata.insert("#NCUnmixed".into(), "True".into());
    metadata.remove("#NCSpectraInfo");
    let names = if reversed {
        ["PE-H", "FITC-H"]
    } else {
        ["FITC-H", "PE-H"]
    };
    let columns = if reversed {
        vec![vec![25., -0.], vec![15., 0.]]
    } else {
        vec![vec![15., 0.], vec![25., -0.]]
    };
    fcs::write_fcs(
        &Dataset {
            name: "only-unmixed".into(),
            channels: names
                .into_iter()
                .map(|name| Channel {
                    name: name.into(),
                    label: name.into(),
                    range: 262144.,
                })
                .collect(),
            columns,
            metadata,
            unavailable_channels: BTreeMap::new(),
        },
        None,
    )
    .unwrap()
}
fn import(session: &mut Session, reversed: bool) -> String {
    session.import_fcs("dyes.fcs", &wire(reversed)).unwrap();
    let sample = session.active().unwrap();
    assert!(sample.is_only_unmixed());
    assert_eq!(
        sample.compensation_state.as_ref().unwrap().method,
        "unmixed"
    );
    sample.id.clone()
}
fn assert_atomic_rejection(session: &mut Session, command: &str, payload: Value) {
    let before = session.export_project().unwrap();
    assert!(
        session.dispatch(command, payload).is_err(),
        "{command} accepted forbidden operation"
    );
    assert_eq!(
        before,
        session.export_project().unwrap(),
        "{command} mutated state before rejection"
    );
}

#[test]
fn residual_edits_reset_history_and_reopen_preserve_input_capability() {
    let mut session = Session::default();
    let id = import(&mut session, false);
    let raw = serde_json::to_value(&session.active().unwrap().original).unwrap();
    assert_eq!(session.active().unwrap().data().columns[0][0], 10.);
    assert_eq!(session.active().unwrap().data().columns[1][0], 20.);
    session
        .dispatch(
            "apply_residual_edit",
            json!({"sample_id":id,"residual_matrix":[[1.,0.5],[0.,1.]]}),
        )
        .unwrap();
    assert_eq!(session.active().unwrap().data().columns[0][0], 2.5);
    assert_eq!(session.active().unwrap().data().columns[1][0], 25.);
    session.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(session.active().unwrap().data().columns[0][0], 10.);
    session.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(session.active().unwrap().data().columns[0][0], 2.5);
    session.dispatch("reset_residual", json!({})).unwrap();
    assert_eq!(session.active().unwrap().data().columns[0][0], 15.);
    assert_eq!(
        session.active().unwrap().data().columns[1][1].to_bits(),
        (-0.0_f32).to_bits()
    );
    assert_eq!(
        raw,
        serde_json::to_value(&session.active().unwrap().original).unwrap()
    );
    assert_atomic_rejection(&mut session, "reset_compensation", json!({}));
    assert_atomic_rejection(
        &mut session,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.],[0.,1.]],"method":"compensation"}),
    );
    assert_atomic_rejection(
        &mut session,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.],[0.,1.]],"method":"ls"}),
    );
    let saved = session.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert!(reopened.active().unwrap().is_only_unmixed());
    assert_eq!(
        raw,
        serde_json::to_value(&reopened.active().unwrap().original).unwrap()
    );
    assert_atomic_rejection(&mut reopened, "reset_compensation", json!({}));
}

#[test]
fn residual_copy_maps_dye_identity_and_rejects_reference_or_full_copy() {
    let mut session = Session::default();
    let source = import(&mut session, false);
    session
        .dispatch(
            "apply_residual_edit",
            json!({"sample_id":source,"residual_matrix":[[1.,0.5],[0.,1.]]}),
        )
        .unwrap();
    let target = import(&mut session, true);
    session
        .dispatch(
            "share_compensation",
            json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":"residual"}),
        )
        .unwrap();
    let sample = session.active().unwrap();
    assert_eq!(sample.data().columns[0][0], 25.);
    assert_eq!(sample.data().columns[1][0], 2.5);
    assert_eq!(
        sample.compensation_state.as_ref().unwrap().residual_matrix,
        Some(vec![vec![1., 0.], vec![0.5, 1.]])
    );
    for scope in ["all", "reference"] {
        assert_atomic_rejection(
            &mut session,
            "share_compensation",
            json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":scope}),
        );
    }
    session.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(session.active().unwrap().data().columns[1][0], 10.);
    session.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(session.active().unwrap().data().columns[1][0], 2.5);
}

#[test]
fn invalid_only_unmixed_import_cannot_be_reinterpreted_as_detectors() {
    let mut data = fcs::parse_fcs(&wire(false), "invalid").unwrap();
    data.metadata.remove("#NCSpectra");
    let bytes = fcs::write_fcs(&data, None).unwrap();
    let mut session = Session::default();
    session.import_fcs("invalid.fcs", &bytes).unwrap();
    assert!(session.active().unwrap().is_only_unmixed());
    assert!(session.active().unwrap().compensation_state.is_none());
    assert_atomic_rejection(
        &mut session,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.],[0.,1.]],"method":"compensation"}),
    );
}

#[test]
fn stored_dye_and_detector_models_exchange_only_residual_stage() {
    let mut session = Session::default();
    let source = import(&mut session, false);
    let mut detector = fcs::parse_fcs(&wire(false), "detectors").unwrap();
    detector.metadata.clear();
    detector.channels[0].name = "BL1-H".into();
    detector.channels[1].name = "BL2-H".into();
    session.add_dataset(detector).unwrap();
    let target = session.active().unwrap().id.clone();
    session.dispatch("compensate",json!({"channels":[0,1],"matrix":[[1.,0.],[0.,1.]],"method":"ls","source_channels":[{"name":"FITC-H","label":"FITC","range":262144.},{"name":"PE-H","label":"PE","range":262144.}]})).unwrap();
    session
        .dispatch(
            "share_compensation",
            json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":"residual"}),
        )
        .unwrap();
    assert_eq!(
        session
            .active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .method,
        "ls"
    );
    assert_eq!(session.active().unwrap().data().columns[2][0], 10.);
    assert_eq!(session.active().unwrap().data().columns[3][0], 20.);
    session
        .dispatch(
            "apply_residual_edit",
            json!({"sample_id":target,"residual_matrix":[[1.,0.5],[0.,1.]]}),
        )
        .unwrap();
    session
        .dispatch(
            "share_compensation",
            json!({"source_id":target,"target_ids":[source],"mode":"copy","scope":"residual"}),
        )
        .unwrap();
    let imported = session.samples.iter().find(|s| s.id == source).unwrap();
    assert_eq!(
        imported.compensation_state.as_ref().unwrap().method,
        "unmixed"
    );
    assert_eq!(imported.data().columns[0][0], 2.5);
    assert_eq!(imported.data().columns[1][0], 25.);
    for scope in ["all", "reference"] {
        assert_atomic_rejection(
            &mut session,
            "share_compensation",
            json!({"source_id":target,"target_ids":[source],"mode":"copy","scope":scope}),
        );
    }
}

#[test]
fn mixed_height_area_residual_rejects_cross_pulse_mutation_atomically() {
    let mut data = fcs::parse_fcs(&wire(false), "both pulses").unwrap();
    data.metadata.remove("#NCSpilloverForDyeUnmixed");
    data.channels[1].name = "PE-A".into();
    let bytes = fcs::write_fcs(&data, None).unwrap();
    let mut session = Session::default();
    session.import_fcs("pulses.fcs", &bytes).unwrap();
    let id = session.active().unwrap().id.clone();
    assert_atomic_rejection(
        &mut session,
        "apply_residual_edit",
        json!({"sample_id":id,"residual_matrix":[[1.,0.1],[0.,1.]]}),
    );
    assert_atomic_rejection(
        &mut session,
        "preview_compensation",
        json!({"source":0,"target":1,"percent":1.}),
    );
}

#[test]
fn main_draft_preview_discard_apply_and_quick_edit_are_atomic() {
    let mut session = Session::default();
    let id = import(&mut session, false);
    let opening = session
        .dispatch("open_main_compensation_draft", json!({"sample_id":id}))
        .unwrap();
    let request = json!({"sample_id":id,"base":opening["base"],"change":{"kind":"residual","residual_matrix":[[1.,0.5],[0.,1.]],"clear_sources":["FITC-H"]}});
    let before = format!("{session:?}");
    let preview = session
        .dispatch("preview_main_compensation_draft", request.clone())
        .unwrap();
    assert_eq!(
        preview["workspace"]["samples"][0]["compensation_state"]["residual_matrix"],
        json!([[1., 0.5], [0., 1.]])
    );
    assert_eq!(before, format!("{session:?}"));
    // Closing/discarding a preview sends no Apply; accepted state is unchanged.
    drop(preview);
    assert_eq!(session.active().unwrap().data().columns[0][0], 10.);
    let restored = session
        .dispatch(
            "preview_main_compensation_draft",
            json!({"sample_id":id,"base":opening["base"],"change":{"kind":"restore"}}),
        )
        .unwrap();
    assert_eq!(
        restored["workspace"]["samples"][0]["compensation_state"]["residual_matrix"],
        json!(
            session
                .active()
                .unwrap()
                .compensation_state
                .as_ref()
                .unwrap()
                .residual_matrix
        )
    );
    assert_eq!(before, format!("{session:?}"));
    let history = session.compensation_history.len();
    session
        .dispatch("apply_main_compensation_draft", request)
        .unwrap();
    assert_eq!(session.compensation_history.len(), history + 1);
    assert_eq!(session.active().unwrap().data().columns[0][0], 2.5);
    let accepted = format!("{session:?}");
    let quick = json!({"source":1,"target":0,"percent":25.});
    session
        .dispatch("preview_compensation", quick.clone())
        .unwrap();
    assert_eq!(accepted, format!("{session:?}"));
    session.dispatch("quick_compensate", quick).unwrap();
    assert_eq!(session.compensation_history.len(), history + 2);
    assert_eq!(session.active().unwrap().data().columns[0][0], 8.75);
    assert_eq!(session.active().unwrap().data().columns[1][0], 25.);
    session.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(session.active().unwrap().data().columns[0][0], 2.5);
}

#[test]
fn bivariate_stored_dye_preview_uses_pre_residual_basis_and_applies_once() {
    let mut session = Session::default();
    let id = import(&mut session, false);
    let opening = session
        .dispatch("open_bivariate_draft", json!({"sample_id":id}))
        .unwrap();
    assert_eq!(opening["spectral"], true);
    assert_eq!(opening["editable"][0][1], true);
    let before = format!("{session:?}");
    for (mode, expected) in [
        ("editing", [2.5, 25.]),
        ("pre_editing", [10., 20.]),
        ("blank", [15., 25.]),
    ] {
        let preview=session.dispatch("preview_bivariate_draft",json!({"sample_id":id,"base":opening["base"],"matrix":[[1.,0.5],[0.,1.]],"mode":mode,"gate_id":null,"panels":[{"x":0,"y":1}],"max_events":20,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"}})).unwrap();
        assert_eq!(
            preview["panels"][0]["data"]["points"][0][0],
            json!(expected[0])
        );
        assert_eq!(
            preview["panels"][0]["data"]["points"][0][1],
            json!(expected[1])
        );
        assert_eq!(before, format!("{session:?}"));
    }
    session
        .dispatch(
            "apply_bivariate_draft",
            json!({"sample_id":id,"base":opening["base"],"matrix":[[1.,0.5],[0.,1.]]}),
        )
        .unwrap();
    assert_eq!(session.active().unwrap().data().columns[0][0], 2.5);
    assert_eq!(session.active().unwrap().data().columns[1][0], 25.);
    assert_eq!(
        session
            .active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .method,
        "unmixed"
    );
}

#[test]
fn unsupported_stored_dye_previews_do_not_invent_detector_models() {
    let mut data = fcs::parse_fcs(&wire(false), "invalid").unwrap();
    data.metadata.remove("#NCSpectra");
    let mut session = Session::default();
    session
        .import_fcs("invalid.fcs", &fcs::write_fcs(&data, None).unwrap())
        .unwrap();
    let id = session.active().unwrap().id.clone();
    assert_atomic_rejection(
        &mut session,
        "open_bivariate_draft",
        json!({"sample_id":id}),
    );
    assert_atomic_rejection(
        &mut session,
        "detector_matrix_layout",
        json!({"sample_id":id}),
    );
    assert_atomic_rejection(
        &mut session,
        "resolve_matrix_cell",
        json!({"sample_id":id,"expected_model":null,"model":{"method":"compensation","channels":[0,1],"matrix":[[1.,0.],[0.,1.]]},"source":0,"target":1,"percent":10.}),
    );
    assert_atomic_rejection(
        &mut session,
        "preview_compensation",
        json!({"source":0,"target":1,"percent":10.}),
    );
    let opening = session
        .dispatch("open_main_compensation_draft", json!({"sample_id":id}))
        .unwrap();
    assert_atomic_rejection(
        &mut session,
        "preview_main_compensation_draft",
        json!({"sample_id":id,"base":opening["base"],"change":{"kind":"model","model":{"method":"compensation","channels":[0,1],"matrix":[[1.,0.],[0.,1.]]}}}),
    );
}

#[test]
fn unsupported_dye_target_never_runs_detector_reference_or_automatic_fit() {
    let mut data = fcs::parse_fcs(&wire(false), "invalid").unwrap();
    data.metadata.remove("#NCSpectra");
    let mut session = Session::default();
    session
        .import_fcs("invalid.fcs", &fcs::write_fcs(&data, None).unwrap())
        .unwrap();
    let id = session.active().unwrap().id.clone();
    for (command, payload) in [
        (
            "calculate_auto_compensation",
            json!({"target_sample_id":id,"controls":[]}),
        ),
        (
            "calculate_reference_spectra",
            json!({"input":{"target_sample_id":id,"detectors":["FITC-H","PE-H"],"controls":[]}}),
        ),
    ] {
        let before = format!("{session:?}");
        let error = session.dispatch(command, payload).unwrap_err();
        assert!(error.contains("Only-unmixed"), "{command}: {error}");
        assert_eq!(before, format!("{session:?}"));
    }
}

#[test]
fn bivariate_preview_preserves_first_disabled_dye_without_indexing_empty_events() {
    let mut data = fcs::parse_fcs(&wire(true), "disabled-first").unwrap();
    let fixture: BTreeMap<String, String> = serde_json::from_str(include_str!(
        "../../../fixtures/fcs-spectral-wire-metadata.json"
    ))
    .unwrap();
    data.metadata
        .insert("#NCSpectraInfo".into(), fixture["#NCSpectraInfo"].clone());
    data.metadata.remove("#NCSpilloverForDyeUnmixed");
    data.channels.push(Channel {
        name: "FITC-A".into(),
        label: "FITC-A".into(),
        range: 262144.,
    });
    data.columns.push(vec![30., 0.]);
    let mut session = Session::default();
    session
        .import_fcs("disabled-first.fcs", &fcs::write_fcs(&data, None).unwrap())
        .unwrap();
    let sample = session.active().unwrap();
    let id = sample.id.clone();
    assert!(sample.base_data().unavailable_channels.contains_key(&0));
    assert!(sample.base_data().columns[0].is_empty());
    assert_eq!(sample.original.columns[0], vec![25., -0.]);
    let opening = session
        .dispatch("open_bivariate_draft", json!({"sample_id":id}))
        .unwrap();
    let before = format!("{session:?}");
    for mode in ["editing", "pre_editing", "blank"] {
        let preview = session.dispatch("preview_bivariate_draft", json!({"sample_id":id,"base":opening["base"],"matrix":opening["matrix"],"mode":mode,"gate_id":null,"panels":[{"x":1,"y":2}],"max_events":20,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"}})).unwrap();
        assert_eq!(preview["sample_total"], 2);
        assert_eq!(preview["preview_events"], 2);
        assert_eq!(preview["panels"][0]["data"]["points"][0][0], 15.);
        assert_eq!(preview["panels"][0]["data"]["points"][0][1], 30.);
        assert_eq!(before, format!("{session:?}"));
    }
}
