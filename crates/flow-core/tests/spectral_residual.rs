use flow_core::{
    compensation::{CompensationState, QuickCompensation},
    model::{Channel, Dataset},
};
use serde_json::json;

fn channel(name: &str) -> Channel {
    Channel {
        name: name.into(),
        label: format!("label {name}"),
        range: 65536.0,
    }
}
fn fixture() -> (Dataset, CompensationState, Vec<Vec<f32>>) {
    let truth = vec![vec![-4.0, 10.0, 0.0, 30.0], vec![20.0, -5.0, 0.0, 15.0]];
    // Two signed sources -> asymmetric residual mixing -> three detector measurements.
    // All fixture data generated directly from the stated equations, not the solver.
    let mut columns = vec![vec![]; 3];
    for i in 0..4 {
        let u0 = truth[0][i] - 0.15 * truth[1][i];
        let u1 = 0.25 * truth[0][i] + truth[1][i];
        columns[0].push(u0 + 0.2 * u1);
        columns[1].push(0.1 * u0 + u1);
        columns[2].push(0.5 * u0 + 0.4 * u1);
    }
    let original = Dataset {
        unavailable_channels: Default::default(),
        name: "three detectors two dyes".into(),
        channels: vec![channel("D1-A"), channel("D2-A"), channel("D3-A")],
        columns,
        metadata: Default::default(),
    };
    let state = CompensationState {
        channels: vec![0, 1, 2],
        matrix: vec![vec![1.0, 0.2], vec![0.1, 1.0], vec![0.5, 0.4]],
        method: "ls".into(),
        weights: None,
        event_weight_models: None,
        source_channels: Some(vec![channel("Dye-X-A"), channel("Dye-Y-A")]),
        residual_full_matrix: false,
        spectral_bases: None,
        spectral_background: None,
        residual_matrix: Some(vec![vec![1.0, -0.15], vec![0.25, 1.0]]),
    };
    (original, state, truth)
}
fn close(a: f32, b: f32) {
    assert!((a - b).abs() < 2e-5, "{a} != {b}");
}

#[test]
fn rectangular_ls_then_signed_residual_recovers_sources_and_preserves_detectors() {
    let (original, state, truth) = fixture();
    let before = original.columns.clone();
    let (working, _) = state.apply(&original).unwrap();
    assert_eq!(working.channels.len(), 5);
    assert_eq!(state.output_indices(3), vec![3, 4]);
    assert_eq!(working.channels[3].name, "Dye-X-A");
    assert_eq!(working.channels[4].label, "label Dye-Y-A");
    assert_eq!(&working.columns[..3], &before);
    assert_eq!(original.columns, before);
    for j in 0..2 {
        for i in 0..4 {
            close(working.columns[3 + j][i], truth[j][i]);
        }
    }
    assert!(working.columns[3][0] < 0.0);
    assert!(working.columns[4][1] < 0.0);
}

#[test]
fn residual_quick_keeps_reference_weights_names_and_starts_before_residual() {
    let (original, mut state, _) = fixture();
    state.method = "wls".into();
    state.weights = Some(vec![0.4, 2.0, 0.8]);
    let updated = CompensationState::quick_update(
        Some(&state),
        &original,
        &QuickCompensation {
            source: 3,
            target: 4,
            percent: -20.0,
        },
    )
    .unwrap();
    assert_eq!(updated.matrix, state.matrix);
    assert_eq!(updated.weights, state.weights);
    assert_eq!(updated.method, state.method);
    assert_eq!(updated.source_channels, state.source_channels);
    assert_eq!(
        updated.residual_matrix,
        Some(vec![vec![1.0, -0.15], vec![-0.2, 1.0]])
    );
    let (result, _) = updated.apply(&original).unwrap();
    // First event u=(-7,19); inverse([[1,-.15],[-.2,1]]) has determinant .97.
    close(result.columns[3][0], (-7.0 + 0.15 * 19.0) / 0.97);
    close(result.columns[4][0], (19.0 + 0.2 * (-7.0)) / 0.97);
    let again = CompensationState::quick_update(
        Some(&updated),
        &original,
        &QuickCompensation {
            source: 3,
            target: 4,
            percent: -20.0,
        },
    )
    .unwrap();
    assert_eq!(again.apply(&original).unwrap().0.columns, result.columns);
    assert_eq!(state.apply(&original).unwrap().0.columns[3].len(), 4);
}

#[test]
fn residual_reset_restores_unmixed_stage_not_raw_detectors() {
    let (original, state, _) = fixture();
    let reset = state.reset_residual().unwrap();
    assert!(reset.residual_matrix.is_none());
    assert_eq!(reset.matrix, state.matrix);
    let (working, _) = reset.apply(&original).unwrap();
    close(working.columns[3][0], -7.0);
    close(working.columns[4][0], 19.0);
    assert_eq!(&working.columns[..3], &original.columns);
    let identity = CompensationState::quick_update(
        Some(&reset),
        &original,
        &QuickCompensation {
            source: 3,
            target: 4,
            percent: 0.0,
        },
    )
    .unwrap();
    let (with_identity, _) = identity.apply(&original).unwrap();
    for (a, b) in working
        .columns
        .iter()
        .flatten()
        .zip(with_identity.columns.iter().flatten())
    {
        close(*a, *b);
    }
}

#[test]
fn output_mapping_legacy_square_json_and_spectral_quick_remain_compatible() {
    let (original, _, _) = fixture();
    let legacy: CompensationState = serde_json::from_value(
        json!({"channels":[2,0],"matrix":[[1,0.2],[0.1,1]],"method":"ls","weights":null}),
    )
    .unwrap();
    assert!(legacy.source_channels.is_none());
    assert!(legacy.residual_matrix.is_none());
    assert_eq!(legacy.output_indices(3), vec![2, 0]);
    let adjusted = CompensationState::quick_update(
        Some(&legacy),
        &original,
        &QuickCompensation {
            source: 2,
            target: 0,
            percent: -10.0,
        },
    )
    .unwrap();
    assert_eq!(
        adjusted.residual_matrix,
        Some(vec![vec![1.0, 0.0], vec![-0.1, 1.0]])
    );
    let (out, _) = adjusted.apply(&original).unwrap();
    assert_eq!(out.channels, original.channels);
    assert_eq!(out.columns[1], original.columns[1]);
    let restored: CompensationState =
        serde_json::from_str(&serde_json::to_string(&adjusted).unwrap()).unwrap();
    assert_eq!(restored, adjusted);
}

#[test]
fn invalid_spectral_models_and_wrong_stage_axes_fail() {
    let (original, state, _) = fixture();
    for (source, target, percent) in [
        (0, 3, 1.0),
        (3, 1, 1.0),
        (3, 3, 1.0),
        (3, 4, -99.01),
        (3, 4, 99.01),
        (3, 4, f64::NAN),
    ] {
        assert!(CompensationState::quick_update(
            Some(&state),
            &original,
            &QuickCompensation {
                source,
                target,
                percent
            }
        )
        .is_err());
    }
    for percent in [-99.0, 99.0] {
        assert!(CompensationState::quick_update(
            Some(&state),
            &original,
            &QuickCompensation {
                source: 3,
                target: 4,
                percent
            }
        )
        .is_ok());
    }
    let mut bad = state.clone();
    bad.matrix[1].pop();
    assert!(bad.apply(&original).is_err());
    let mut bad = state.clone();
    bad.matrix = vec![vec![1.0, 1.0]; 3];
    assert!(bad.apply(&original).is_err());
    let mut bad = state.clone();
    bad.residual_matrix = Some(vec![vec![1.0, 1.0]; 2]);
    assert!(bad.apply(&original).is_err());
    let mut bad = state.clone();
    bad.residual_matrix = Some(vec![vec![1.0]]);
    assert!(bad.apply(&original).is_err());
    let mut bad = state.clone();
    bad.source_channels.as_mut().unwrap()[0].name = "D1-A".into();
    assert!(bad.apply(&original).is_err());
    let mut bad = state.clone();
    bad.source_channels.as_mut().unwrap()[1].name = "Dye-X-A".into();
    assert!(bad.apply(&original).is_err());
    let mut bad = state.clone();
    bad.source_channels.as_mut().unwrap()[0].range = f64::INFINITY;
    assert!(bad.apply(&original).is_err());
    let mut bad = state.clone();
    bad.method = "compensation".into();
    assert!(bad.apply(&original).is_err());
    let mut bad = state.clone();
    bad.method = "wls".into();
    bad.weights = Some(vec![1.0, 0.0, 1.0]);
    assert!(bad.apply(&original).is_err());
    let mut bad = state.clone();
    bad.source_channels = None;
    assert!(bad.apply(&original).is_err());
}

#[test]
fn ordinary_compensation_rejects_spectral_fields_and_residual_reset() {
    let (original, _, _) = fixture();
    let ordinary = CompensationState::quick_update(
        None,
        &original,
        &QuickCompensation {
            source: 0,
            target: 1,
            percent: 20.0,
        },
    )
    .unwrap();
    assert!(ordinary.reset_residual().is_err());
    let mut bad = ordinary.clone();
    bad.residual_matrix = Some(vec![vec![1.0, 0.0], vec![0.0, 1.0]]);
    assert!(bad.apply(&original).is_err());
    let mut bad = ordinary.clone();
    bad.source_channels = Some(vec![channel("X"), channel("Y")]);
    assert!(bad.apply(&original).is_err());
}

#[test]
fn cached_unmixed_helper_matches_full_pipeline_and_rejects_wrong_cache_shape() {
    let (original, state, _) = fixture();
    let base = state.reset_residual().unwrap();
    assert!(base.reference_matches(&state));
    let (unmixed, _) = base.apply(&original).unwrap();
    let (cached, _) = state.apply_residual_to_unmixed(&unmixed, 3).unwrap();
    assert_eq!(cached.columns, state.apply(&original).unwrap().0.columns);
    assert!(state.apply_residual_to_unmixed(&original, 3).is_err());
    let mut wrong = unmixed.clone();
    wrong.channels[3].name = "incorrect dye".into();
    assert!(state.apply_residual_to_unmixed(&wrong, 3).is_err());
    let mut changed = base.clone();
    changed.matrix[0][0] = 2.0;
    assert!(!changed.reference_matches(&base));
    let mut changed = base.clone();
    changed.source_channels.as_mut().unwrap()[0].label = "other".into();
    assert!(!changed.reference_matches(&base));
    let mut bad = state.clone();
    bad.residual_matrix.as_mut().unwrap()[0][0] = 0.9;
    assert!(bad.apply(&original).is_err());
}
