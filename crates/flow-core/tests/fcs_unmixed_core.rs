use flow_core::{
    compensation::{BackgroundAddback, CompensationState, QuickCompensation, SpectralBackground},
    model::{Channel, Dataset},
};

fn channel(name: &str) -> Channel {
    Channel {
        name: name.into(),
        label: name.into(),
        range: 65536.0,
    }
}
fn fixture() -> (Dataset, CompensationState) {
    // Stored input is pre-residual dye data, not detector observations.
    // Ordered residual domain is [X-A, Y-A], deliberately noncontiguous/reordered.
    let data = Dataset {
        name: "pre-unmixed".into(),
        channels: vec![
            channel("FSC-A"),
            channel("Y-A"),
            channel("Time"),
            channel("X-A"),
        ],
        columns: vec![
            vec![100.0, -0.0, 300.0],
            vec![25.0, 6.0, -10.0],
            vec![0.0, 1.0, 2.0],
            vec![15.0, -2.0, -5.0],
        ],
        unavailable_channels: Default::default(),
        metadata: [("#NCUnmixed".into(), "True".into())].into(),
    };
    let model = CompensationState {
        channels: vec![3, 1],
        matrix: vec![],
        method: "unmixed".into(),
        weights: None,
        event_weight_models: None,
        source_channels: None,
        residual_matrix: Some(vec![vec![1.0, 0.25], vec![0.5, 1.0]]),
        spectral_background: None,
        residual_full_matrix: false,
        spectral_bases: None,
    };
    (data, model)
}
fn bits(data: &Dataset) -> Vec<Vec<u32>> {
    data.columns
        .iter()
        .map(|c| c.iter().map(|v| v.to_bits()).collect())
        .collect()
}
fn close(actual: f32, expected: f64) {
    assert!(
        (f64::from(actual) - expected).abs() < 3e-6,
        "{actual} != {expected}"
    );
}

#[test]
fn pre_unmixed_residual_solves_existing_dye_columns_without_fake_detectors() {
    let (data, model) = fixture();
    let original_bits = bits(&data);
    let (out, warnings) = model.apply(&data).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(out.channels, data.channels);
    assert_eq!(model.output_indices(data.channels.len()), vec![3, 1]);
    // Analytical inverse of [[1,.25],[.5,1]], determinant .875.
    for i in 0..data.events() {
        let x = f64::from(data.columns[3][i]);
        let y = f64::from(data.columns[1][i]);
        close(out.columns[3][i], (x - 0.25 * y) / 0.875);
        close(out.columns[1][i], (y - 0.5 * x) / 0.875);
    }
    close(out.columns[3][0], 10.0);
    close(out.columns[1][0], 20.0);
    assert!(out.columns[3][1] < 0.0);
    assert!(out.columns[1][2] < 0.0);
    assert_eq!(bits(&out)[0], original_bits[0]);
    assert_eq!(bits(&out)[2], original_bits[2]);
    assert_eq!(bits(&data), original_bits);
    assert!(model.matrix.is_empty());
    assert!(model.source_channels.is_none());
}

#[test]
fn reset_and_identity_preserve_all_stored_f32_bits() {
    let (mut data, model) = fixture();
    data.columns[3] = vec![-0.0, f32::from_bits(1), -123.456];
    data.columns[1] = vec![f32::MAX, -f32::MIN_POSITIVE, 0.0];
    let expected = serde_json::to_value(&data).unwrap();
    let mut reset = model.reset_residual().unwrap();
    assert!(model.reference_matches(&reset));
    assert_eq!(
        serde_json::to_value(reset.apply(&data).unwrap().0).unwrap(),
        expected
    );
    reset.residual_matrix = Some(vec![vec![1.0, 0.0], vec![-0.0, 1.0]]);
    assert_eq!(
        serde_json::to_value(reset.apply(&data).unwrap().0).unwrap(),
        expected
    );
}

#[test]
fn quick_residual_edits_are_absolute_and_recompute_from_pre_residual_values() {
    let (data, model) = fixture();
    let update = |state: &CompensationState| {
        CompensationState::quick_update(
            Some(state),
            &data,
            &QuickCompensation {
                source: 3,
                target: 1,
                percent: -20.0,
            },
        )
        .unwrap()
    };
    let edited = update(&model);
    assert_eq!(
        edited.residual_matrix,
        Some(vec![vec![1.0, 0.25], vec![-0.2, 1.0]])
    );
    assert!(model.reference_matches(&edited));
    assert_eq!(edited.method, "unmixed");
    assert!(edited.matrix.is_empty());
    let (out, _) = edited.apply(&data).unwrap();
    for i in 0..data.events() {
        let x = f64::from(data.columns[3][i]);
        let y = f64::from(data.columns[1][i]);
        close(out.columns[3][i], (x - 0.25 * y) / 1.05);
        close(out.columns[1][i], (y + 0.2 * x) / 1.05);
    }
    assert_eq!(bits(&update(&edited).apply(&data).unwrap().0), bits(&out));
    assert_eq!(
        bits(&edited.apply_residual_to_unmixed(&data, 4).unwrap().0),
        bits(&out)
    );
    assert_eq!(
        bits(&edited.reset_residual().unwrap().apply(&data).unwrap().0),
        bits(&data)
    );
}

#[test]
fn pre_unmixed_model_cannot_claim_a_detector_solve() {
    let (data, model) = fixture();
    let mut invalid = vec![];
    let mut v = model.clone();
    v.matrix = vec![vec![1.0, 0.0], vec![0.0, 1.0]];
    invalid.push(v);
    let mut v = model.clone();
    v.source_channels = Some(vec![]);
    invalid.push(v);
    let mut v = model.clone();
    v.source_channels = Some(vec![channel("new-X"), channel("new-Y")]);
    invalid.push(v);
    let mut v = model.clone();
    v.weights = Some(vec![1.0, 1.0]);
    invalid.push(v);
    let mut v = model.clone();
    v.event_weight_models = Some(vec![None, None]);
    invalid.push(v);
    let mut v = model.clone();
    v.spectral_bases = Some(vec![]);
    invalid.push(v);
    let mut v = model.clone();
    v.spectral_background = Some(SpectralBackground {
        detector_values: vec![0.0, 0.0],
        addback: BackgroundAddback::Explicit {
            values: vec![0.0, 0.0],
        },
    });
    invalid.push(v);
    for v in invalid {
        assert!(v.validate(4).is_err());
        assert!(v.apply(&data).is_err());
    }
    let mut changed = model.clone();
    changed.channels.reverse();
    assert!(!model.reference_matches(&changed));
    let mut changed = model.clone();
    changed.method = "ls".into();
    assert!(!model.reference_matches(&changed));
    assert!(changed.validate(4).is_err());
}

#[test]
fn invalid_residual_domains_and_matrices_are_rejected() {
    let (data, model) = fixture();
    for matrix in [
        vec![],
        vec![vec![1.0]],
        vec![vec![1.0, 0.0], vec![0.0]],
        vec![vec![0.9, 0.0], vec![0.0, 1.0]],
        vec![vec![1.0, 1.0], vec![1.0, 1.0]],
        vec![vec![1.0, f64::NAN], vec![0.0, 1.0]],
        vec![vec![1.0, 0.0], vec![f64::INFINITY, 1.0]],
    ] {
        let mut invalid = model.clone();
        invalid.residual_matrix = Some(matrix);
        assert!(invalid.apply(&data).is_err());
    }
    for channels in [vec![], vec![1, 1], vec![1, 4]] {
        let mut invalid = model.clone();
        invalid.channels = channels;
        assert!(invalid.apply(&data).is_err());
    }
    assert!(model.apply_residual_to_unmixed(&data, 3).is_err());
    assert!(model.apply_residual_to_unmixed(&data, 5).is_err());
    for (source, target, percent) in [
        (0, 1, 20.0),
        (3, 2, 20.0),
        (3, 3, 20.0),
        (3, 1, 100.0),
        (3, 1, -100.0),
        (3, 1, f64::NAN),
    ] {
        assert!(CompensationState::quick_update(
            Some(&model),
            &data,
            &QuickCompensation {
                source,
                target,
                percent
            }
        )
        .is_err());
    }
    let mut unavailable = data.clone();
    unavailable.columns[1].clear();
    unavailable
        .unavailable_channels
        .insert(1, "Dye observation unavailable".into());
    assert!(model.apply(&unavailable).is_err());
    assert!(model.apply_residual_to_unmixed(&unavailable, 4).is_err());
}

#[test]
fn serialization_and_sample_column_remap_retain_explicit_input_stage() {
    let (data, model) = fixture();
    let restored: CompensationState =
        serde_json::from_str(&serde_json::to_string(&model).unwrap()).unwrap();
    assert_eq!(restored, model);
    let order = [2, 3, 0, 1];
    let reordered = Dataset {
        channels: order.iter().map(|i| data.channels[*i].clone()).collect(),
        columns: order.iter().map(|i| data.columns[*i].clone()).collect(),
        ..data.clone()
    };
    let mut mapped = restored;
    mapped.channels = vec![1, 3];
    let expected = model.apply(&data).unwrap().0;
    let actual = mapped.apply(&reordered).unwrap().0;
    for (new, old) in order.into_iter().enumerate() {
        assert_eq!(bits(&actual)[new], bits(&expected)[old]);
    }
    assert!(mapped.matrix.is_empty());
    assert_eq!(mapped.output_indices(4), vec![1, 3]);
}

#[test]
fn existing_height_and_area_columns_cannot_share_residual_coefficients() {
    let (mut data, mut model) = fixture();
    data.channels[3].name = "X-H".into();
    assert!(model.apply(&data).is_err());
    assert!(model.apply_residual_to_unmixed(&data, 4).is_err());
    model.residual_matrix = None;
    assert!(model.apply(&data).is_ok());
    for percent in [0.0, 10.0, -10.0] {
        assert!(CompensationState::quick_update(
            Some(&model),
            &data,
            &QuickCompensation {
                source: 3,
                target: 1,
                percent
            }
        )
        .is_err());
    }
}

#[test]
fn identity_residual_rows_preserve_bits_while_other_dyes_are_adjusted() {
    let (mut data, mut model) = fixture();
    data.columns[3] = vec![-0.0, f32::from_bits(1), -2.0];
    model.residual_matrix = Some(vec![vec![1.0, 0.0], vec![0.25, 1.0]]);
    let (out, _) = model.apply(&data).unwrap();
    assert_eq!(bits(&out)[3], bits(&data)[3]);
    for i in 0..data.events() {
        close(
            out.columns[1][i],
            f64::from(data.columns[1][i]) - 0.25 * f64::from(data.columns[3][i]),
        );
    }
}
