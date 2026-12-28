//! Algebraic oracles for independent height/area solves, not comparisons against
//! another invocation of the implementation's numerical solver.
use flow_core::{
    compensation::{paired_bases, BackgroundAddback, CompensationState, QuickCompensation},
    event_unmix::EventWeightModel,
    model::{Channel, Dataset},
};
use serde_json::json;

fn channel(name: &str) -> Channel {
    Channel {
        name: name.into(),
        label: name.into(),
        range: 1000.,
    }
}
fn data() -> Dataset {
    Dataset {
        unavailable_channels: Default::default(),
        name: "Interleaved pulse families".into(),
        channels: ["D0-A", "D0-H", "D1-A", "D1-H", "D2-H"]
            .map(channel)
            .to_vec(),
        columns: vec![
            vec![21., -2.],
            vec![27., -13.],
            vec![42., 20.],
            vec![21., 8.],
            vec![23., 16.],
        ],
        metadata: Default::default(),
    }
}
fn model(method: &str) -> CompensationState {
    let mut model: CompensationState = serde_json::from_value(json!({
        "channels":[0,1,2,3,4],
        "matrix":[[0.,1.,0.2],[1.,0.,0.],[0.,0.1,1.],[0.5,0.,0.],[0.25,0.,0.]],
        "method":method,"weights":null,
        "source_channels":[{"name":"Dye-H","label":"Dye-H","range":1000},
            {"name":"One-A","label":"One-A","range":1000},
            {"name":"Two-A","label":"Two-A","range":1000}],
        "spectral_background":{"detector_values":[5.,7.,11.,13.,17.],
            "addback":{"mode":"source_workflow","normalization_indices":[3,0,2]}}
    }))
    .unwrap();
    model.spectral_bases = Some(
        paired_bases(
            &data()
                .channels
                .iter()
                .map(|c| c.name.clone())
                .collect::<Vec<_>>(),
            model.source_channels.as_ref().unwrap(),
        )
        .unwrap(),
    );
    model
}
fn close(actual: f32, expected: f64) {
    assert!(
        (actual as f64 - expected).abs() <= 1e-5 * expected.abs().max(1.),
        "actual {actual}, expected {expected}"
    );
}
fn immutable(original: &Dataset, working: &Dataset) {
    assert_eq!(
        original.channels,
        working.channels[..original.channels.len()]
    );
    for (raw, copy) in original.columns.iter().zip(&working.columns) {
        assert_eq!(
            raw.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            copy.iter().map(|v| v.to_bits()).collect::<Vec<_>>()
        );
    }
}
fn height_oracle(event: usize, weights: [f64; 3], addback: f64) -> f64 {
    let centered = if event == 0 {
        [20., 8., 6.]
    } else {
        [-20., -5., -1.]
    };
    let a = [1., 0.5, 0.25];
    let numerator: f64 = (0..3).map(|i| weights[i] * a[i] * centered[i]).sum();
    let denominator: f64 = (0..3).map(|i| weights[i] * a[i] * a[i]).sum();
    numerator / denominator + addback
}
fn area_oracle(event: usize, addback: [f64; 2]) -> [f64; 2] {
    let y = if event == 0 { [16., 31.] } else { [-7., 9.] };
    [
        (y[0] - 0.2 * y[1]) / 0.98 + addback[0],
        (y[1] - 0.1 * y[0]) / 0.98 + addback[1],
    ]
}

#[test]
fn ls_and_fixed_wls_partition_weights_and_normalization_addback() {
    let original = data();
    for method in ["ls", "wls"] {
        let mut m = model(method);
        let height_weights = if method == "wls" {
            m.weights = Some(vec![7., 1., 3., 4., 9.]);
            [1., 4., 9.]
        } else {
            [1.; 3]
        };
        let (working, _) = m.apply(&original).unwrap();
        immutable(&original, &working);
        assert_eq!(working.channels[5..], m.source_channels.unwrap());
        for event in 0..2 {
            close(
                working.columns[5][event],
                height_oracle(event, height_weights, 13.),
            );
            let area = area_oracle(event, [5., 11.]);
            close(working.columns[6][event], area[0]);
            close(working.columns[7][event], area[1]);
        }
    }
}

#[test]
fn event_wls_uses_height_weights_and_area_square_fallback_with_local_addback_policy() {
    let original = data();
    let mut m = model("wls_event");
    // An overflowing denominator would fail if evaluated. Valid area models are
    // intentionally irrelevant in that family's square LS fallback.
    let square_only = EventWeightModel {
        mfi0: 0.,
        sd0: 1.,
        cv_limit: 0.,
        alpha: f64::MAX,
        beta: 2.,
    };
    m.event_weight_models = Some(vec![
        Some(square_only.clone()),
        None,
        Some(square_only),
        None,
        None,
    ]);
    let (working, warnings) = m.apply(&original).unwrap();
    immutable(&original, &working);
    assert!(warnings
        .iter()
        .any(|w| w.starts_with("area:") && w.contains("Square spectral systems")));
    assert!(!warnings
        .iter()
        .any(|w| w.starts_with("height:") && w.contains("Square spectral systems")));
    for event in 0..2 {
        // Weight denominator uses the original observation, before background subtraction.
        let raw: [f64; 3] = if event == 0 {
            [27., 21., 23.]
        } else {
            [-13., 8., 16.]
        };
        let weights = raw.map(|y| 1. / (10. + y.abs().sqrt()).powi(2));
        close(working.columns[5][event], height_oracle(event, weights, 0.));
        let area = area_oracle(event, [5., 11.]);
        close(working.columns[6][event], area[0]);
        close(working.columns[7][event], area[1]);
    }
}

#[test]
fn explicit_background_addback_remaps_source_order_and_residual_solves_are_independent() {
    let original = data();
    let mut m = model("ls");
    m.spectral_background.as_mut().unwrap().addback = BackgroundAddback::Explicit {
        values: vec![2., 3., 4.],
    };
    m.residual_matrix = Some(vec![
        vec![1., 0., 0.],
        vec![0., 1., 0.3],
        vec![0., -0.2, 1.],
    ]);
    let (working, _) = m.apply(&original).unwrap();
    immutable(&original, &working);
    for event in 0..2 {
        close(working.columns[5][event], height_oracle(event, [1.; 3], 2.));
        // Residual stage intentionally consumes float32 pre-residual outputs.
        let pre = area_oracle(event, [3., 4.]).map(|v| v as f32 as f64);
        close(working.columns[6][event], (pre[0] - 0.3 * pre[1]) / 1.06);
        close(working.columns[7][event], (pre[1] + 0.2 * pre[0]) / 1.06);
    }
    let initial = m.residual_matrix.clone();
    let updated = CompensationState::quick_update(
        Some(&m),
        &original,
        &QuickCompensation {
            source: 6,
            target: 7,
            percent: 15.,
        },
    )
    .unwrap();
    assert_eq!(updated.residual_matrix.as_ref().unwrap()[2][1], 0.15);
    assert_eq!(m.residual_matrix, initial);
    let err = CompensationState::quick_update(
        Some(&m),
        &original,
        &QuickCompensation {
            source: 5,
            target: 7,
            percent: 15.,
        },
    )
    .unwrap_err();
    assert!(err.contains("cannot cross"));
}

#[test]
fn independent_family_scales_do_not_share_rank_or_condition_thresholds() {
    let original = Dataset {
        unavailable_channels: Default::default(),
        name: "Separated scales".into(),
        channels: vec![channel("D-H"), channel("D-A")],
        columns: vec![vec![2e-20, -4e-20], vec![3e20, -5e20]],
        metadata: Default::default(),
    };
    let mut m:CompensationState = serde_json::from_value(json!({"channels":[0,1],"matrix":[[1e-20,0.],[0.,1e20]],"method":"ls","weights":null,"source_channels":[{"name":"Dye-H","label":"H","range":1000},{"name":"Dye-A","label":"A","range":1000}]})).unwrap();
    // Demonstrate that this is a real rank/conditioning regression target.
    assert!(m.validate(2).is_err());
    m.spectral_bases = Some(
        paired_bases(
            &["D-H".into(), "D-A".into()],
            m.source_channels.as_ref().unwrap(),
        )
        .unwrap(),
    );
    let (working, _) = m.apply(&original).unwrap();
    for (actual, expected) in working.columns[2].iter().zip([2., -4.]) {
        close(*actual, expected);
    }
    for (actual, expected) in working.columns[3].iter().zip([3., -5.]) {
        close(*actual, expected);
    }
    immutable(&original, &working);
}

#[test]
fn residual_validation_and_application_do_not_impose_global_family_scale_thresholds() {
    let original = Dataset {
        unavailable_channels: Default::default(),
        name: "Independent residual scales".into(),
        channels: vec![channel("D0-H"), channel("D0-A"), channel("D1-H")],
        columns: vec![vec![2e20], vec![4.], vec![3e20]],
        metadata: Default::default(),
    };
    let mut m: CompensationState = serde_json::from_value(json!({
        "channels":[0,1,2], "matrix":[[1.,0.,0.],[0.,1.,0.],[0.,0.,1.]],
        "method":"ls", "weights":null,
        "source_channels":[{"name":"One-H","label":"H1","range":1000},
            {"name":"One-A","label":"A","range":1000},
            {"name":"Two-H","label":"H2","range":1000}],
        "residual_matrix":[[1.,0.,1e20],[0.,1.,0.],[1e20,0.,1.]]
    }))
    .unwrap();
    // Both residual families have condition number approximately one; only their
    // unrelated absolute scales differ. A global decomposition loses the A rank.
    assert!(m.validate(3).is_err());
    m.spectral_bases = Some(
        paired_bases(
            &original
                .channels
                .iter()
                .map(|c| c.name.clone())
                .collect::<Vec<_>>(),
            m.source_channels.as_ref().unwrap(),
        )
        .unwrap(),
    );
    let (working, _) = m.apply(&original).unwrap();
    let h0 = original.columns[0][0] as f64;
    let h1 = original.columns[2][0] as f64;
    close(working.columns[3][0], (h0 - 1e20 * h1) / (1. - 1e40));
    close(working.columns[4][0], 4.);
    close(working.columns[5][0], (h1 - 1e20 * h0) / (1. - 1e40));
    immutable(&original, &working);
}

#[test]
fn absent_height_sources_skip_empty_family_without_removing_raw_detectors() {
    let original = data();
    let mut m = model("wls_event");
    m.source_channels.as_mut().unwrap().remove(0);
    for row in &mut m.matrix {
        row.remove(0);
    }
    m.spectral_background.as_mut().unwrap().addback = BackgroundAddback::SourceWorkflow {
        normalization_indices: vec![Some(0), Some(2)],
    };
    m.spectral_bases = Some(
        paired_bases(
            &original
                .channels
                .iter()
                .map(|c| c.name.clone())
                .collect::<Vec<_>>(),
            m.source_channels.as_ref().unwrap(),
        )
        .unwrap(),
    );
    assert!(m.spectral_bases.as_ref().unwrap()[0]
        .source_indices
        .is_empty());
    let (working, _) = m.apply(&original).unwrap();
    assert_eq!(working.columns.len(), 7);
    for event in 0..2 {
        let expected = area_oracle(event, [5., 11.]);
        close(working.columns[5][event], expected[0]);
        close(working.columns[6][event], expected[1]);
    }
    immutable(&original, &working);
}

#[test]
fn invalid_partitions_cross_family_entries_and_normalizers_are_rejected() {
    let original = model("ls");
    let mut cases = vec![];
    let mut x = original.clone();
    x.spectral_bases.as_mut().unwrap()[0]
        .detector_indices
        .push(0);
    cases.push(x);
    let mut x = original.clone();
    x.spectral_bases.as_mut().unwrap()[0].detector_indices.pop();
    cases.push(x);
    let mut x = original.clone();
    x.spectral_bases.as_mut().unwrap()[0].source_indices = vec![3];
    cases.push(x);
    let mut x = original.clone();
    x.spectral_bases.as_mut().unwrap()[0].basis = x.spectral_bases.as_ref().unwrap()[1].basis;
    cases.push(x);
    let mut x = original.clone();
    x.matrix[0][0] = 1e-100;
    cases.push(x);
    let mut x = original.clone();
    x.residual_matrix = Some(vec![vec![1., 0., 0.01], vec![0., 1., 0.], vec![0., 0., 1.]]);
    cases.push(x);
    let mut x = original.clone();
    x.spectral_background.as_mut().unwrap().addback = BackgroundAddback::SourceWorkflow {
        normalization_indices: vec![Some(0), Some(0), Some(2)],
    };
    cases.push(x);
    let mut x = original.clone();
    x.method = "compensation".into();
    cases.push(x);
    let mut x = original.clone();
    x.source_channels = None;
    cases.push(x);
    for (i, invalid) in cases.into_iter().enumerate() {
        assert!(invalid.validate(5).is_err(), "invalid case {i} passed");
    }
}

#[test]
fn explicit_metadata_controls_solves_and_cache_identity_not_channel_name_guesses() {
    let original = data();
    let mut m = model("ls");
    m.source_channels.as_mut().unwrap()[0].name = "custom height output".into();
    m.source_channels.as_mut().unwrap()[1].name = "custom first area output".into();
    m.source_channels.as_mut().unwrap()[2].name = "custom second area output".into();
    let (working, _) = m.apply(&original).unwrap();
    close(working.columns[5][0], height_oracle(0, [1.; 3], 13.));
    let mut unpartitioned = m.clone();
    unpartitioned.spectral_bases = None;
    assert!(!m.reference_matches(&unpartitioned));
    let encoded = serde_json::to_string(&m).unwrap();
    let restored: CompensationState = serde_json::from_str(&encoded).unwrap();
    assert!(m.reference_matches(&restored));
    assert!(paired_bases(&["D-H".into(), "unclassified".into()], &[channel("Dye-H")]).is_err());
    assert!(paired_bases(&["D-H".into()], &[channel("Dye-A")]).is_err());
    assert!(paired_bases(&["D-H".into()], &[channel("unclassified")]).is_err());
}

// Explicit archived residuals operate on the joined f32 outputs, while each
// reference system retains its own LS/WLS solve and background policy.
#[test]
fn full_residual_joins_independent_rectangular_and_square_solves() {
    let original = data();
    for method in ["ls", "wls", "wls_event"] {
        let mut m = model(method);
        m.residual_full_matrix = true;
        m.residual_matrix = Some(vec![
            vec![2., 0.2, 0.],
            vec![-0.3, 1., 0.],
            vec![0., 0., 0.7],
        ]);
        if method == "wls" {
            m.weights = Some(vec![7., 1., 3., 4., 9.]);
        }
        let (out, _) = m.apply(&original).unwrap();
        immutable(&original, &out);
        for e in 0..2 {
            let weights = match method {
                "wls" => [1., 4., 9.],
                "wls_event" => {
                    let raw: [f64; 3] = if e == 0 {
                        [27., 21., 23.]
                    } else {
                        [-13., 8., 16.]
                    };
                    raw.map(|x| 1. / (10. + x.abs().sqrt()).powi(2))
                }
                _ => [1.; 3],
            };
            let h = height_oracle(e, weights, if method == "wls_event" { 0. } else { 13. }) as f32
                as f64;
            let a = area_oracle(e, [5., 11.]).map(|x| x as f32 as f64);
            close(out.columns[5][e], (h - 0.2 * a[0]) / 2.06);
            close(out.columns[6][e], (2. * a[0] + 0.3 * h) / 2.06);
            close(out.columns[7][e], a[1] / 0.7);
        }
    }
}

#[test]
fn full_residual_requires_explicit_spectral_bases_and_never_relaxes_reference_partition() {
    let mut m = model("ls");
    m.residual_full_matrix = true;
    m.residual_matrix = Some(vec![
        vec![2., 0.2, 0.],
        vec![-0.3, 1., 0.],
        vec![0., 0., 0.7],
    ]);
    assert!(m.validate(5).is_ok());
    let mut bad = m.clone();
    bad.residual_full_matrix = false;
    assert!(bad.validate(5).is_err());
    let mut bad = m.clone();
    bad.spectral_bases = None;
    assert!(bad.validate(5).is_err());
    for method in ["compensation", "unmixed"] {
        let mut bad = m.clone();
        bad.method = method.into();
        assert!(bad.validate(5).is_err());
    }
    let mut bad = m.clone();
    bad.matrix[0][0] = 0.01;
    assert!(bad.validate(5).is_err());
    for value in [0., f64::NAN, f64::INFINITY] {
        let mut bad = m.clone();
        bad.residual_matrix.as_mut().unwrap()[2][2] = value;
        assert!(bad.validate(5).is_err());
    }
    // One explicitly identified family is sufficient for a saved nonunit matrix.
    m.source_channels.as_mut().unwrap().remove(0);
    for row in &mut m.matrix {
        row.remove(0);
    }
    m.spectral_background = None;
    m.residual_matrix = Some(vec![vec![2., 0.3], vec![-0.2, 0.7]]);
    m.spectral_bases = Some(
        paired_bases(
            &data()
                .channels
                .iter()
                .map(|c| c.name.clone())
                .collect::<Vec<_>>(),
            m.source_channels.as_ref().unwrap(),
        )
        .unwrap(),
    );
    assert!(m.validate(5).is_ok());
}

#[test]
fn full_residual_quick_reset_undo_and_schema_51_roundtrip() {
    use flow_core::session::Session;
    let mut s = Session::default();
    s.add_dataset(data()).unwrap();
    let mut m = model("ls");
    m.residual_full_matrix = true;
    m.residual_matrix = Some(vec![
        vec![2., 0.2, 0.],
        vec![-0.3, 1., 0.],
        vec![0., 0., 0.7],
    ]);
    s.dispatch("compensate", serde_json::to_value(&m).unwrap())
        .unwrap();
    let original = s.active().unwrap().original.clone();
    let initial = s.active().unwrap().data().columns.clone();
    s.dispatch(
        "quick_compensate",
        json!({"source":5,"target":6,"percent":15.}),
    )
    .unwrap();
    let adjusted = s.active().unwrap().data().columns.clone();
    assert_ne!(initial, adjusted);
    let active = s.active().unwrap().compensation_state.as_ref().unwrap();
    assert!(active.residual_full_matrix);
    assert_eq!(active.residual_matrix.as_ref().unwrap()[0][0], 2.);
    assert_eq!(active.residual_matrix.as_ref().unwrap()[1][0], 0.15);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.active().unwrap().data().columns, initial);
    let encoded = s.export_project().unwrap();
    let project: serde_json::Value = serde_json::from_str(&encoded).unwrap();
    assert_eq!(project["version"], 51);
    let mut restored = Session::default();
    restored.import_project(&encoded).unwrap();
    assert_eq!(restored.active().unwrap().data().columns, initial);
    for version in [14, 48, 49, 50] {
        let mut forged = project.clone();
        forged["version"] = json!(version);
        assert!(restored
            .import_project(&forged.to_string())
            .unwrap_err()
            .contains("version 51"));
        assert_eq!(restored.active().unwrap().data().columns, initial);
    }
    restored.dispatch("reset_residual", json!({})).unwrap();
    assert!(
        restored
            .active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_full_matrix
    );
    assert_eq!(
        restored.active().unwrap().data().columns,
        m.reset_residual()
            .unwrap()
            .apply(&original)
            .unwrap()
            .0
            .columns
    );
    restored.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(restored.active().unwrap().data().columns, initial);
    let mut legacy = Session::default();
    legacy.add_dataset(data()).unwrap();
    legacy
        .dispatch("compensate", serde_json::to_value(model("ls")).unwrap())
        .unwrap();
    let project: serde_json::Value =
        serde_json::from_str(&legacy.export_project().unwrap()).unwrap();
    assert_eq!(project["version"], 14);
    assert!(project["session"]["samples"][0]["compensation_state"]
        .get("residual_full_matrix")
        .is_none());
}

#[test]
fn full_residual_scoped_copy_retains_stage_contract_by_scope() {
    use flow_core::sharing::copy_compensation;
    let original = data();
    let mut full = model("ls");
    full.residual_full_matrix = true;
    full.residual_matrix = Some(vec![
        vec![2., 0.2, 0.],
        vec![-0.3, 1., 0.],
        vec![0., 0., 0.7],
    ]);
    let standard = model("ls");
    let all = copy_compensation(&full, &original, Some(&standard), &original, "all").unwrap();
    assert_eq!(all, full);
    let residual =
        copy_compensation(&full, &original, Some(&standard), &original, "residual").unwrap();
    assert!(residual.residual_full_matrix);
    assert_eq!(residual.residual_matrix, full.residual_matrix);
    let reference =
        copy_compensation(&standard, &original, Some(&full), &original, "reference").unwrap();
    assert!(reference.residual_full_matrix);
    assert_eq!(reference.residual_matrix, full.residual_matrix);
    let reference =
        copy_compensation(&full, &original, Some(&standard), &original, "reference").unwrap();
    assert!(!reference.residual_full_matrix);
    assert_eq!(reference.residual_matrix, standard.residual_matrix);
    let residual =
        copy_compensation(&standard, &original, Some(&full), &original, "residual").unwrap();
    assert!(!residual.residual_full_matrix);
    let mut unpaired = standard.clone();
    unpaired.spectral_bases = None;
    assert!(copy_compensation(&full, &original, Some(&unpaired), &original, "residual").is_err());
}

#[test]
fn full_residual_main_and_bivariate_drafts_preserve_nonunit_diagonals() {
    use flow_core::session::Session;
    let mut s = Session::default();
    s.add_dataset(data()).unwrap();
    let mut m = model("ls");
    m.residual_full_matrix = true;
    m.residual_matrix = Some(vec![
        vec![2., 0.2, 0.],
        vec![-0.3, 1., 0.],
        vec![0., 0., 0.7],
    ]);
    s.dispatch("compensate", serde_json::to_value(&m).unwrap())
        .unwrap();
    let id = s.active_id.clone().unwrap();
    let opening = s
        .dispatch("open_main_compensation_draft", json!({"sample_id":id}))
        .unwrap();
    let mut matrix = m.residual_matrix.clone().unwrap();
    matrix[1][0] = 0.25;
    let request = json!({"sample_id":id,"base":opening["base"],"change":{"kind":"residual","residual_matrix":matrix}});
    let before = s.export_project().unwrap();
    s.dispatch("preview_main_compensation_draft", request.clone())
        .unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("apply_main_compensation_draft", request)
        .unwrap();
    assert_eq!(
        s.active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix
            .as_ref()
            .unwrap(),
        &matrix
    );
    let opened = s
        .dispatch("open_bivariate_draft", json!({"sample_id":id}))
        .unwrap();
    assert_eq!(opened["editable"][1][0], true);
    assert_eq!(opened["editable"][0][0], false);
    let clear = s.dispatch("resolve_bivariate_matrix_action", json!({"sample_id":id,"base":opened["base"],"matrix":opened["matrix"],"action":"clear","scope":"parameter","displayed_parameters":[5,6,7],"selected_parameters":[]})).unwrap();
    assert_eq!(
        clear["matrix"],
        json!([[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]])
    );
    let restore = s.dispatch("resolve_bivariate_matrix_action", json!({"sample_id":id,"base":opened["base"],"matrix":clear["matrix"],"action":"restore_all","scope":"parameter","displayed_parameters":[5,6,7],"selected_parameters":[]})).unwrap();
    assert_eq!(restore["matrix"], opened["matrix"]);
    let edited = s.dispatch("resolve_bivariate_matrix_cell", json!({"sample_id":id,"base":opened["base"],"matrix":opened["matrix"],"source":0,"target":1,"percent":17.})).unwrap();
    assert_eq!(edited["matrix"][0][0], 2.);
    assert_eq!(edited["matrix"][1][0], 0.17);
    s.dispatch(
        "apply_bivariate_draft",
        json!({"sample_id":id,"base":opened["base"],"matrix":edited["matrix"]}),
    )
    .unwrap();
    assert!(
        s.active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_full_matrix
    );
}

#[test]
fn full_residual_interactive_retry_checks_combined_rank_at_cross_family_singularity() {
    use flow_core::session::Session;
    let mut s = Session::default();
    s.add_dataset(data()).unwrap();
    let mut m = model("ls");
    m.residual_full_matrix = true;
    m.residual_matrix = Some(vec![vec![1., 2., 0.], vec![0.2, 1., 0.], vec![0., 0., 1.]]);
    s.dispatch("compensate", serde_json::to_value(&m).unwrap())
        .unwrap();
    let before = s.export_project().unwrap();
    let result = s.dispatch("resolve_quick_compensation", json!({"source":5,"target":6,"percent":50.,"interaction":{"previous_percent":20.,"expected_model":m}})).unwrap();
    assert_eq!(result["retried"], true);
    assert!((result["percent"].as_f64().unwrap() - 50.1).abs() < 1e-10);
    assert_eq!(s.export_project().unwrap(), before);
}
