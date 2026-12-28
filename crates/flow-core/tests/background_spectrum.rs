use flow_core::background_spectrum::{
    calculate_background_spectrum as calculate, BackgroundRejection, CenterMethod,
};

#[test]
fn raw_background_is_clipped_without_normalization() {
    let result = calculate(
        &[vec![-4., -2.], vec![10., 14.], vec![0., 1.]],
        CenterMethod::Mean,
    )
    .unwrap();
    assert!(result.valid);
    assert_eq!(result.count, 2);
    assert_eq!(result.raw_centers, [-3., 12., 0.5]);
    assert_eq!(result.clipped_values, [0., 12., 0.5]);
}

#[test]
fn background_uses_same_f64_mean_and_f32_median_stages() {
    let columns = [vec![16_777_216., 16_777_218.]];
    assert_eq!(
        calculate(&columns, CenterMethod::Mean).unwrap().raw_centers,
        [16_777_217.]
    );
    assert_eq!(
        calculate(&columns, CenterMethod::Median)
            .unwrap()
            .raw_centers,
        [16_777_216.]
    );
    let columns = [vec![1., 2., 20.]];
    assert_eq!(
        calculate(&columns, CenterMethod::Median)
            .unwrap()
            .raw_centers,
        [2.]
    );
}

#[test]
fn background_threshold_one_is_inclusive_empty_is_explicit() {
    assert!(calculate(&[vec![1.]], CenterMethod::Mean).unwrap().valid);
    let result = calculate(&[vec![0.99], vec![-10.]], CenterMethod::Mean).unwrap();
    assert!(!result.valid);
    assert_eq!(
        result.rejection,
        Some(BackgroundRejection::AllBelowThreshold)
    );
    let result = calculate(&[vec![], vec![]], CenterMethod::Median).unwrap();
    assert_eq!(result.rejection, Some(BackgroundRejection::EmptyPopulation));
    assert_eq!(result.count, 0);
    assert_eq!(serde_json::to_value(&result).unwrap()["valid"], false);
}

#[test]
fn background_does_not_impute_nonfinite_values_or_hide_median_overflow() {
    assert!(calculate(&[], CenterMethod::Mean).is_err());
    assert!(calculate(&[vec![1.], vec![]], CenterMethod::Mean).is_err());
    for value in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        assert!(calculate(&[vec![1., value]], CenterMethod::Median).is_err());
    }
    assert!(calculate(&[vec![f32::MAX; 2]], CenterMethod::Median)
        .unwrap_err()
        .contains("overflowed"));
}
