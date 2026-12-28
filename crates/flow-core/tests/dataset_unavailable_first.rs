use flow_core::{
    compensation::CompensationState,
    fcs,
    model::{Channel, Dataset},
};

fn fixture() -> Dataset {
    Dataset {
        name: "inactive AF before available dyes".into(),
        channels: ["Inactive-AF-H", "X-H", "Y-H"]
            .into_iter()
            .map(|name| Channel {
                name: name.into(),
                label: name.into(),
                range: 262144.0,
            })
            .collect(),
        columns: vec![vec![], vec![15.0, -0.0, -2.0], vec![25.0, 0.0, 6.0]],
        unavailable_channels: [(0, "Inactive AF owner".into())].into(),
        metadata: Default::default(),
    }
}
#[test]
fn unavailable_leading_column_retains_event_count_and_exact_available_bits() {
    let data = fixture();
    data.validate().unwrap();
    assert_eq!(data.events(), 3);
    assert!(data.require_channels(&[0]).is_err());
    data.require_channels(&[1, 2]).unwrap();
    let json = serde_json::to_string(&data).unwrap();
    let reopened: Dataset = serde_json::from_str(&json).unwrap();
    reopened.validate().unwrap();
    assert_eq!(reopened.events(), 3);
    assert_eq!(serde_json::to_string(&reopened).unwrap(), json);
    assert_eq!(reopened.columns[1][1].to_bits(), (-0.0f32).to_bits());
    assert!(reopened.columns[0].is_empty());
}
#[test]
fn event_count_skips_multiple_unavailable_columns_and_accepts_zero_events() {
    let mut data = fixture();
    data.columns[1].clear();
    data.unavailable_channels.insert(1, "Disabled dye".into());
    data.validate().unwrap();
    assert_eq!(data.events(), 3);
    data.columns[2].clear();
    data.validate().unwrap();
    assert_eq!(data.events(), 0);
    data.unavailable_channels.insert(2, "Disabled dye".into());
    assert!(data.validate().is_err());
}
#[test]
fn invalid_unavailable_or_event_length_declarations_are_rejected() {
    let mut data = fixture();
    data.columns[0] = vec![0.0; 3];
    assert!(data.validate().is_err());
    let mut data = fixture();
    data.columns[2].pop();
    assert!(data.validate().is_err());
    let mut data = fixture();
    data.unavailable_channels.insert(0, " ".into());
    assert!(data.validate().is_err());
    let mut data = fixture();
    data.unavailable_channels.insert(3, "Missing".into());
    assert!(data.validate().is_err());
}
#[test]
fn residual_compensation_uses_available_events_and_never_fabricates_absent_values() {
    let data = fixture();
    let model = CompensationState {
        channels: vec![1, 2],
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
    let out = model.apply(&data).unwrap().0;
    out.validate().unwrap();
    assert_eq!(out.events(), 3);
    assert!(out.columns[0].is_empty());
    assert_eq!(out.unavailable_channels, data.unavailable_channels);
    assert!((out.columns[1][0] - 10.0).abs() < 1e-6);
    assert!((out.columns[2][0] - 20.0).abs() < 1e-6);
    // Whole-table export must fail explicitly rather than index absent values
    // or manufacture zeros for an unavailable source.
    assert!(fcs::write_fcs(&out, None).is_err());
    assert!(fcs::export_csv(&out, None).is_err());
    assert!(fcs::write_current_fcs(&out, None).is_err());
}
