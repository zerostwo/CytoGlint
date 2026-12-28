use super::*;
use serde_json::json;

fn channel(name: &str) -> Channel {
    Channel {
        name: name.into(),
        label: format!("label {name}"),
        range: 4096.,
    }
}

fn fixture() -> (FrozenReferenceSetup, CompensationPalette, CompensationState) {
    let names = ["B-H", "A-H", "Z-H", "B-A", "A-A", "Z-A"];
    let vectors = [
        vec![0.2, 1., 0., 0.],
        vec![1., 0.1, 0., 0.],
        vec![0.3, 1., 0., 0.],
        vec![0., 0., 0.4, 1.],
        vec![0., 0., 1., 0.3],
        vec![0., 0., 0.5, 1.],
    ];
    let sources = names
        .iter()
        .enumerate()
        .map(|(i, name)| FrozenSource {
            name: (*name).into(),
            role: SourceRole::Dye,
            owner: None,
            options: vec![FrozenOption {
                id: "saved".into(),
                title: (*name).into(),
                origin: SourceSelection::OwnerBaseline,
                source: Some(channel(name)),
                values: Some(vectors[i].clone()),
                normalization_index: Some([1, 0, 1, 3, 2, 3][i]),
                unavailable_reason: None,
                provenance: json!({"identity":name}),
                adaptation: None,
            }],
        })
        .collect();
    let mut residual_matrix: Vec<Vec<f64>> = (0..6)
        .map(|i| (0..6).map(|j| if i == j { 1. } else { 0. }).collect())
        .collect();
    // Dormant cross-family terms must move with both named endpoints.
    residual_matrix[2][4] = 0.37;
    residual_matrix[4][2] = -0.13;
    let frozen = FrozenReferenceSetup {
        detectors: ["D0-H", "D1-H", "D0-A", "D1-A"].map(String::from).to_vec(),
        paired: true,
        sources,
        backgrounds: vec![FrozenBackground {
            owner: "blank".into(),
            families: vec![
                FrozenBackgroundFamily {
                    detector_indices: vec![0, 1],
                    values: Some(vec![2., 3.]),
                    unavailable_reason: None,
                    use_qc_gain: None,
                },
                FrozenBackgroundFamily {
                    detector_indices: vec![2, 3],
                    values: Some(vec![5., 7.]),
                    unavailable_reason: None,
                    use_qc_gain: None,
                },
            ],
        }],
        selected: names
            .iter()
            .map(|n| ((*n).into(), "saved".into()))
            .collect(),
        residual_names: names.map(String::from).to_vec(),
        residual_matrix,
        residual_full_matrix: true,
        calibration: json!({}),
        calibration_context: None,
        native_calibration: None,
    };
    let outputs = ["A-H", "B-H", "A-A", "B-A"].map(channel).to_vec();
    let model: CompensationState = serde_json::from_value(json!({
        "channels":[0,1,2,3], "method":"wls", "weights":[2.,3.,5.,7.],
        "matrix":[[1.,0.2,0.,0.],[0.1,1.,0.,0.],[0.,0.,1.,0.4],[0.,0.,0.3,1.]],
        "source_channels":outputs,
        "spectral_bases":crate::compensation::paired_bases(&frozen.detectors,&outputs).unwrap(),
        "spectral_background":{"detector_values":[2.,3.,5.,7.],"addback":{"mode":"source_workflow","normalization_indices":[0,1,2,3]}},
        "residual_full_matrix":true,"residual_matrix":[[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]]
    })).unwrap();
    let palette: CompensationPalette = serde_json::from_value(json!({
        "revision":1,"origin":{"kind":"sample","id":"s1","name":"source"},
        "owners":[{"name":"blank","af":[]}],"dyes":names,
        "active_owner":"blank","disabled_sources":["Z-H","Z-A"],
        "available_sources":["A-H","B-H","A-A","B-A"]
    }))
    .unwrap();
    (frozen, palette, model)
}

#[test]
fn accepted_order_alignment_preserves_named_science_and_dormant_cross_family_cells() {
    let (mut frozen, palette, model) = fixture();
    let before = frozen.clone();
    assert!(frozen.validate(&palette, &model).is_err());
    frozen.align_accepted_outputs(&model).unwrap();
    frozen.validate(&palette, &model).unwrap();
    assert_eq!(
        frozen.residual_names,
        ["A-H", "B-H", "A-A", "B-A", "Z-H", "Z-A"]
    );
    assert_eq!(frozen.residual_matrix[4][2], 0.37);
    assert_eq!(frozen.residual_matrix[2][4], -0.13);
    for source in &frozen.sources {
        assert_eq!(
            source,
            before
                .sources
                .iter()
                .find(|old| old.name == source.name)
                .unwrap()
        );
    }
    assert_eq!(frozen.backgrounds, before.backgrounds);
    assert_eq!(frozen.selected, before.selected);
    let rebuilt = frozen.rebuild(&palette, &model).unwrap();
    assert!(rebuilt.reference_matches(&model));
    assert_eq!(rebuilt.residual_matrix, model.residual_matrix);
    let once = frozen.clone();
    frozen.align_accepted_outputs(&model).unwrap();
    assert_eq!(frozen, once);
}

#[test]
fn alignment_does_not_authorize_changed_reference_or_normalization() {
    let (mut frozen, palette, model) = fixture();
    frozen.align_accepted_outputs(&model).unwrap();
    let mut changed = frozen.clone();
    changed.sources[0].options[0].values.as_mut().unwrap()[1] = 0.11;
    assert!(changed.validate(&palette, &model).is_err());
    changed = frozen.clone();
    changed.sources[0].options[0].normalization_index = Some(1);
    assert!(changed.validate(&palette, &model).is_err());
    let mut weighted = model.clone();
    weighted.method = "wls_event".into();
    weighted.weights = None;
    weighted.event_weight_models = Some(vec![None; 4]);
    assert!(frozen
        .rebuild(&palette, &weighted)
        .unwrap()
        .reference_matches(&weighted));
}

#[test]
fn missing_or_duplicate_accepted_identity_fails_without_changing_capture() {
    let (mut frozen, _, mut model) = fixture();
    let before = frozen.clone();
    model.source_channels.as_mut().unwrap()[0].name = "missing-H".into();
    assert!(frozen.align_accepted_outputs(&model).is_err());
    assert_eq!(frozen, before);
    model.source_channels.as_mut().unwrap()[0].name = "B-H".into();
    assert!(frozen.align_accepted_outputs(&model).is_err());
    assert_eq!(frozen, before);
}
