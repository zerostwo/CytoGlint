use flow_core::autofluorescence::{
    calculate_autofluorescence as calculate, AutofluorescenceRejection, CenterMethod,
};

#[test]
fn absent_negative_and_one_event_are_valid_without_stain_index() {
    let result = calculate(&[vec![4.], vec![10.], vec![2.]], None, CenterMethod::Median).unwrap();
    assert!(result.valid);
    assert_eq!(result.positive_count, 1);
    assert_eq!(result.negative_count, 0);
    assert_eq!(result.negative_center, Vec::<f64>::new());
    assert_eq!(result.spectrum.unwrap(), [0.4, 1., 0.2]);
    assert_eq!(result.normalize_detector, Some(1));
    assert!(!result.negative_discarded);
}

#[test]
fn one_constant_negative_event_is_subtracted_without_sd_requirement() {
    let result = calculate(
        &[vec![8., 8., 8.], vec![4., 4., 4.]],
        Some(&[vec![3.], vec![2.]]),
        CenterMethod::Mean,
    )
    .unwrap();
    assert!(result.valid);
    assert_eq!(result.positive_count, 3);
    assert_eq!(result.negative_count, 1);
    assert_eq!(result.raw_difference, [5., 2.]);
    assert_eq!(result.spectrum.unwrap(), [1., 0.4]);
}

#[test]
fn mixed_negative_signs_are_subtracted_then_clipped_without_mutation() {
    let positive = vec![vec![4., 6.], vec![2., 4.], vec![8., 10.]];
    let negative = vec![vec![-4., -2.], vec![4., 6.], vec![0., 2.]];
    let original = (positive.clone(), negative.clone());
    let result = calculate(&positive, Some(&negative), CenterMethod::Mean).unwrap();
    assert_eq!(result.raw_difference, [8., -2., 8.]);
    assert_eq!(result.clipped_difference, [8., 0., 8.]);
    assert_eq!(result.spectrum.unwrap(), [1., 0., 1.]);
    assert_eq!(result.normalize_detector, Some(0)); // FIRST tied maximum.
    assert!(!result.negative_discarded);
    assert_eq!((positive, negative), original);
}

#[test]
fn entirely_nonpositive_negative_is_discarded_as_whole_and_empty_is_absent() {
    let positive = [vec![4., 6.], vec![2., 4.]];
    let discarded = calculate(
        &positive,
        Some(&[vec![-4.], vec![0.]]),
        CenterMethod::Median,
    )
    .unwrap();
    let omitted = calculate(&positive, None, CenterMethod::Median).unwrap();
    assert!(discarded.negative_discarded);
    assert_eq!(discarded.negative_center, [-4., 0.]);
    assert_eq!(discarded.raw_difference, [5., 3.]);
    assert_eq!(discarded.spectrum, omitted.spectrum);
    let empty = calculate(&positive, Some(&[vec![], vec![]]), CenterMethod::Median).unwrap();
    assert_eq!(empty, omitted);
}

#[test]
fn mean_and_median_use_full_population_and_different_centers() {
    let positive = [vec![2., 4., 24.], vec![2., 2., 2.]];
    let mean = calculate(&positive, None, CenterMethod::Mean).unwrap();
    let median = calculate(&positive, None, CenterMethod::Median).unwrap();
    assert_eq!(mean.positive_center, [10., 2.]);
    assert_eq!(mean.spectrum.unwrap(), [1., 0.2]);
    assert_eq!(median.positive_center, [4., 2.]);
    assert_eq!(median.spectrum.unwrap(), [1., 0.5]);
}

#[test]
fn median_has_float_rounding_mean_retains_double_precision() {
    let positive = [vec![16_777_216., 16_777_218.]];
    let mean = calculate(&positive, None, CenterMethod::Mean).unwrap();
    let median = calculate(&positive, None, CenterMethod::Median).unwrap();
    assert_eq!(mean.positive_center, [16_777_217.]);
    assert_eq!(median.positive_center, [16_777_216.]);
    assert!(calculate(&[vec![f32::MAX; 2]], None, CenterMethod::Median)
        .unwrap_err()
        .contains("overflowed"));
}

#[test]
fn positive_and_difference_thresholds_are_separate_and_one_is_inclusive() {
    let small = calculate(&[vec![0.99]], Some(&[vec![-100.]]), CenterMethod::Mean).unwrap();
    assert_eq!(
        small.rejection,
        Some(AutofluorescenceRejection::PositiveBelowThreshold)
    );
    assert!(small.raw_difference.is_empty());
    let weak = calculate(&[vec![1.]], Some(&[vec![0.25]]), CenterMethod::Mean).unwrap();
    assert_eq!(
        weak.rejection,
        Some(AutofluorescenceRejection::DifferenceBelowThreshold)
    );
    assert_eq!(weak.clipped_difference, [0.75]);
    assert!(weak.spectrum.is_none());
    let boundary = calculate(&[vec![2.]], Some(&[vec![1.]]), CenterMethod::Median).unwrap();
    assert!(boundary.valid);
    assert_eq!(boundary.spectrum.unwrap(), [1.]);
    assert!(
        calculate(&[vec![1.]], None, CenterMethod::Median)
            .unwrap()
            .valid
    );
    let empty = calculate(&[vec![]], None, CenterMethod::Median).unwrap();
    assert!(!empty.valid);
    assert_eq!(
        empty.rejection,
        Some(AutofluorescenceRejection::EmptyPositivePopulation)
    );
    let json = serde_json::to_value(&empty).unwrap();
    assert_eq!(json["rejection"], "empty_positive_population");
    assert_eq!(json["spectrum"], serde_json::Value::Null);
}

#[test]
fn malformed_and_nonfinite_populations_are_not_imputed() {
    assert!(calculate(&[], None, CenterMethod::Mean).is_err());
    assert!(calculate(&vec![vec![]; 1025], None, CenterMethod::Mean).is_err());
    assert!(calculate(&[vec![1.], vec![]], None, CenterMethod::Mean).is_err());
    assert!(calculate(&[vec![1.]], Some(&[]), CenterMethod::Mean).is_err());
    assert!(calculate(
        &[vec![1.], vec![2.]],
        Some(&[vec![1.], vec![1., 2.]]),
        CenterMethod::Mean
    )
    .is_err());
    for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        assert!(calculate(&[vec![bad]], None, CenterMethod::Mean).is_err());
        assert!(calculate(&[vec![2.]], Some(&[vec![bad]]), CenterMethod::Median).is_err());
    }
}
