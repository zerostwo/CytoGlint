use flow_core::{
    compensation::CompensationState,
    model::{Channel, Dataset},
    sharing::{
        copy_compensation, remap_compensation, validate_link, validate_target_ids, ShareMode,
        SharingIdentity,
    },
};
use serde_json::json;

fn data(names: &[&str], values: &[f32]) -> Dataset {
    Dataset {
        unavailable_channels: Default::default(),
        name: "sharing fixture".into(),
        channels: names
            .iter()
            .map(|name| Channel {
                name: (*name).into(),
                label: "same display label".into(),
                range: 1000.,
            })
            .collect(),
        columns: values.iter().map(|value| vec![*value]).collect(),
        metadata: Default::default(),
    }
}
fn model(method: &str) -> CompensationState {
    serde_json::from_value(
        json!({"channels":[0,1],"matrix":[[1.,0.2],[0.1,1.]],"method":method,"weights":[2.,7.]}),
    )
    .unwrap()
}

#[test]
fn name_mapping_preserves_asymmetric_direction_and_extra_target_channels() {
    let source = data(&["A", "B", "unused"], &[14., 21., 7.]);
    let target = data(&["B", "extra", "A"], &[21., 99., 14.]);
    let state = model("compensation");
    let mapped = remap_compensation(&state, &source, &target).unwrap();
    assert_eq!(mapped.channels, [2, 0]);
    assert_eq!(mapped.matrix, state.matrix);
    assert_eq!(mapped.weights, state.weights);
    let (actual, _) = mapped.apply(&target).unwrap();
    assert!((actual.columns[2][0] - 10.).abs() < 1e-5);
    assert!((actual.columns[0][0] - 20.).abs() < 1e-5);
    assert_eq!(actual.columns[1], [99.]);
    assert_eq!(source.columns[0], [14.]);
    assert_eq!(target.columns[2], [14.]);
}

#[test]
fn copy_preserves_spectral_method_and_weights() {
    let source = data(&["A", "B"], &[14., 21.]);
    let target = data(&["B", "A"], &[21., 14.]);
    for method in ["ls", "wls"] {
        let state = model(method);
        let mapped = remap_compensation(&state, &source, &target).unwrap();
        assert_eq!(mapped.method, method);
        assert_eq!(mapped.weights, state.weights);
        let (actual, _) = mapped.apply(&target).unwrap();
        assert!((actual.columns[1][0] - 10.).abs() < 1e-5);
        assert!((actual.columns[0][0] - 20.).abs() < 1e-5);
    }
}

#[test]
fn ambiguous_missing_or_invalid_models_reject_without_mutating_inputs() {
    let source = data(&["A", "B", "unused"], &[14., 21., 7.]);
    let state = model("compensation");
    for target in [
        data(&["A", "C"], &[14., 21.]),
        data(&["A", "B", "B"], &[14., 21., 7.]),
        data(&["a", "B"], &[14., 21.]),
    ] {
        assert!(remap_compensation(&state, &source, &target).is_err());
    }
    let target = data(&["A", "B"], &[14., 21.]);
    let duplicated = data(&["A", "B", "A"], &[14., 21., 7.]);
    assert!(remap_compensation(&state, &duplicated, &target).is_err());
    let mut bad = state.clone();
    bad.channels[1] = 88;
    assert!(remap_compensation(&bad, &source, &target).is_err());
    bad = state.clone();
    bad.matrix = vec![vec![1., 1.], vec![1., 1.]];
    assert!(remap_compensation(&bad, &source, &target).is_err());
    assert_eq!(state.channels, [0, 1]);
    assert_eq!(target.columns, vec![vec![14.], vec![21.]]);
}

#[test]
fn links_require_ordinary_control_authority_and_same_group() {
    let source = SharingIdentity {
        id: "control",
        group: "experiment",
        is_control: true,
    };
    let target = SharingIdentity {
        id: "sample",
        group: "experiment",
        is_control: false,
    };
    assert!(validate_link(source, target, None).is_ok());
    assert!(validate_link(source, target, Some(&model("compensation"))).is_ok());
    for method in ["ls", "wls"] {
        assert!(validate_link(source, target, Some(&model(method))).is_err());
    }
    assert!(validate_link(source, source, None).is_err());
    assert!(validate_link(
        source,
        SharingIdentity {
            group: "another",
            ..target
        },
        None
    )
    .is_err());
    assert!(validate_link(
        SharingIdentity {
            is_control: false,
            ..source
        },
        target,
        None
    )
    .is_err());
    assert!(validate_link(
        source,
        SharingIdentity {
            is_control: true,
            ..target
        },
        None
    )
    .is_err());
    for ids in [
        vec![],
        vec!["control".into()],
        vec!["sample".into(), "sample".into()],
        vec!["".into()],
    ] {
        assert!(validate_target_ids("control", &ids).is_err());
    }
    assert!(validate_target_ids("control", &["sample".into(), "second".into()]).is_ok());
    assert_eq!(
        serde_json::from_str::<ShareMode>("\"link\"").unwrap(),
        ShareMode::Link
    );
    assert!(serde_json::from_str::<ShareMode>("\"bidirectional\"").is_err());
}

fn spectral(names: &[&str], residual: Option<Vec<Vec<f64>>>) -> CompensationState {
    serde_json::from_value(json!({
        "channels":[0,1], "matrix":[[1.,0.2],[0.1,1.]], "method":"wls", "weights":[2.,7.],
        "source_channels":names.iter().map(|name|json!({"name":name,"label":name,"range":1000.})).collect::<Vec<_>>(),
        "residual_matrix":residual
    })).unwrap()
}

#[test]
fn residual_copy_maps_dye_axes_and_preserves_target_reference_pipeline() {
    let source = data(&["D1", "D2"], &[14., 21.]);
    // The destination need not have any of the source raw detectors for a
    // residual-only copy: this stage acts on the named unmixing outputs.
    let target = data(&["E2", "E1"], &[40., 30.]);
    let source_model = spectral(&["A", "B"], Some(vec![vec![1., 0.25], vec![0., 1.]]));
    let mut target_model = spectral(&["B", "A"], None);
    target_model.matrix = vec![vec![1., 0.], vec![0., 1.]];
    target_model.weights = Some(vec![5., 3.]);
    let copied = copy_compensation(
        &source_model,
        &source,
        Some(&target_model),
        &target,
        "residual",
    )
    .unwrap();
    assert_eq!(
        copied.residual_matrix,
        Some(vec![vec![1., 0.], vec![0.25, 1.]])
    );
    assert_eq!(copied.matrix, target_model.matrix);
    assert_eq!(copied.channels, target_model.channels);
    assert_eq!(copied.weights, target_model.weights);
    let (actual, _) = copied.apply(&target).unwrap();
    assert!((actual.columns[2][0] - 40.).abs() < 1e-5);
    assert!((actual.columns[3][0] - 20.).abs() < 1e-5);
    let identity_source = spectral(&["A", "B"], None);
    let reset = copy_compensation(
        &identity_source,
        &source,
        Some(&copied),
        &target,
        "residual",
    )
    .unwrap();
    assert!(reset.residual_matrix.is_none());
    assert_eq!(reset.matrix, target_model.matrix);
}

#[test]
fn reference_copy_preserves_target_residual_by_dye_name_and_all_copies_source_residual() {
    let source = data(&["D1", "D2"], &[14., 21.]);
    let target = data(&["D2", "D1"], &[21., 14.]);
    let source_model = spectral(&["A", "B"], Some(vec![vec![1., 0.25], vec![0., 1.]]));
    let target_model = spectral(&["B", "A"], Some(vec![vec![1., 0.3], vec![0., 1.]]));
    let reference = copy_compensation(
        &source_model,
        &source,
        Some(&target_model),
        &target,
        "reference",
    )
    .unwrap();
    assert_eq!(reference.channels, [1, 0]);
    assert_eq!(
        reference.residual_matrix,
        Some(vec![vec![1., 0.], vec![0.3, 1.]])
    );
    let (actual, _) = reference.apply(&target).unwrap();
    assert!((actual.columns[2][0] - 10.).abs() < 1e-5);
    assert!((actual.columns[3][0] - 17.).abs() < 1e-5);
    let all =
        copy_compensation(&source_model, &source, Some(&target_model), &target, "all").unwrap();
    assert_eq!(all.residual_matrix, source_model.residual_matrix);
    let (actual, _) = all.apply(&target).unwrap();
    assert!((actual.columns[2][0] - 5.).abs() < 1e-5);
    assert!((actual.columns[3][0] - 20.).abs() < 1e-5);
    let no_residual =
        copy_compensation(&source_model, &source, None, &target, "reference").unwrap();
    assert!(no_residual.residual_matrix.is_none());
}

#[test]
fn unmatched_dye_relationships_reset_without_mutating_the_input_model() {
    let source = data(&["D1", "D2"], &[14., 21.]);
    let source_model = spectral(&["A", "B"], Some(vec![vec![1., 0.2], vec![0., 1.]]));
    let target_model = spectral(&["A", "C"], Some(vec![vec![1., 0.3], vec![0., 1.]]));
    let snapshot = target_model.clone();
    for scope in ["reference", "residual"] {
        let copied =
            copy_compensation(&source_model, &source, Some(&target_model), &source, scope).unwrap();
        assert_eq!(
            copied.residual_matrix,
            Some(vec![vec![1., 0.], vec![0., 1.]])
        );
    }
    assert!(copy_compensation(
        &source_model,
        &source,
        Some(&target_model),
        &source,
        "invalid"
    )
    .is_err());
    assert_eq!(target_model, snapshot);
    assert!(copy_compensation(&source_model, &source, None, &source, "residual").is_err());
    assert!(copy_compensation(
        &model("compensation"),
        &source,
        Some(&target_model),
        &source,
        "reference"
    )
    .is_err());
}
