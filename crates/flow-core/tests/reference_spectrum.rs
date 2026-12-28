use flow_core::reference_spectrum::{
    calculate_reference_spectrum as calculate, CenterMethod, Normalization, ReferenceRejection,
};

fn reference(
    p: &[Vec<f32>],
    n: &[Vec<f32>],
    method: CenterMethod,
    norm: Normalization,
) -> flow_core::reference_spectrum::ReferenceSpectrumResult {
    // Separate raw quality parameter intentionally need not be a reference detector.
    let qp = vec![20.0; p[0].len()];
    let qn: Vec<f32> = (0..n[0].len()).map(|i| (i % 2) as f32 * 2.0).collect();
    calculate(p, n, &qp, &qn, method, norm).unwrap()
}

#[test]
fn initial_column_clips_then_normalizes_and_keeps_originals() {
    let p = vec![vec![11., 13.], vec![5., 7.], vec![1., 1.]];
    let n = vec![vec![1., 3.], vec![1., 3.], vec![2., 4.]];
    let originals = (p.clone(), n.clone());
    let result = reference(&p, &n, CenterMethod::Mean, Normalization::DataPeak);
    assert!(result.valid);
    assert_eq!(result.raw_difference, [10., 4., -2.]);
    assert_eq!(result.clipped_difference, [10., 4., 0.]);
    assert_eq!(result.spectrum.unwrap(), [1., 0.4, 0.]);
    assert_eq!(result.normalize_detector, Some(0));
    assert_eq!((p, n), originals);
    assert_eq!(result.warnings.len(), 1);
}

#[test]
fn selected_detector_can_produce_above_one_and_peak_ties_keep_first() {
    let p = vec![vec![11., 13.], vec![5., 7.], vec![11., 13.]];
    let n = vec![vec![1., 3.]; 3];
    let result = reference(&p, &n, CenterMethod::Mean, Normalization::Detector(1));
    assert_eq!(result.spectrum.unwrap(), [2.5, 1., 2.5]);
    let result = reference(&p, &n, CenterMethod::Mean, Normalization::DataPeak);
    assert_eq!(result.normalize_detector, Some(0));
}

#[test]
fn whole_nonpositive_negative_vector_is_discarded_but_mixed_is_subtracted() {
    let p = vec![vec![10., 12.], vec![4., 6.]];
    let n = vec![vec![-4., -2.], vec![0., 0.]];
    let result = reference(&p, &n, CenterMethod::Median, Normalization::DataPeak);
    assert!(result.negative_discarded);
    assert_eq!(result.raw_difference, [11., 5.]);
    let n = vec![vec![-4., -2.], vec![0., 2.]];
    let result = reference(&p, &n, CenterMethod::Median, Normalization::DataPeak);
    assert!(!result.negative_discarded);
    assert_eq!(result.raw_difference, [14., 4.]);
}

#[test]
fn quality_uses_sample_sd_and_mean_even_in_median_mode() {
    let p = vec![vec![10., 10., 100.]];
    let n = vec![vec![1., 3.]];
    let result = calculate(
        &p,
        &n,
        &p[0],
        &n[0],
        CenterMethod::Median,
        Normalization::DataPeak,
    )
    .unwrap();
    assert!(result.valid);
    assert_eq!(result.positive_center, [10.]);
    assert_eq!(result.quality.positive_mean, Some(40.));
    assert_eq!(result.quality.negative_sd, 2.0_f64.sqrt());
    assert_eq!(
        result.quality.stain_index,
        Some(38. / (2. * 2.0_f64.sqrt()))
    );
    // Positive mean has extra f32 rounding, whereas the reference mean retains 1/3.
    let p = vec![vec![16_777_216., 16_777_216., 16_777_218.]];
    let result = calculate(
        &p,
        &n,
        &p[0],
        &n[0],
        CenterMethod::Mean,
        Normalization::DataPeak,
    )
    .unwrap();
    assert_eq!(result.quality.positive_mean, Some(16_777_216.));
    assert_eq!(result.positive_center[0], 16_777_216. + 2. / 3.);
    let p = vec![vec![16_777_232.]];
    let n = vec![vec![16_777_216., 16_777_218.]];
    let result = calculate(
        &p,
        &n,
        &p[0],
        &n[0],
        CenterMethod::Mean,
        Normalization::DataPeak,
    )
    .unwrap();
    // Deviations are taken around the f32-rounded mean, not the exact 16777217.
    assert_eq!(result.quality.negative_mean, Some(16_777_216.));
    assert_eq!(result.quality.negative_sd, 2.0);
}

#[test]
fn median_averaging_rounds_in_float_and_overflow_is_explicit() {
    let p = vec![vec![16_777_216., 16_777_218.]];
    let n = vec![vec![1., 3.]];
    let result = reference(&p, &n, CenterMethod::Median, Normalization::DataPeak);
    assert_eq!(result.positive_center[0], 16_777_216.);
    assert!(calculate(
        &[vec![f32::MAX; 2]],
        &n,
        &[20., 20.],
        &[0., 2.],
        CenterMethod::Median,
        Normalization::DataPeak
    )
    .unwrap_err()
    .contains("overflowed"));
}

#[test]
fn stain_index_threshold_is_inclusive_and_constant_negative_fails() {
    // n=3 at 0,1,2: mean1, SD1 -> positive5 has SI exactly2.
    let n = vec![vec![0., 1., 2.]];
    let p = vec![vec![5.]];
    let result = calculate(
        &p,
        &n,
        &p[0],
        &n[0],
        CenterMethod::Mean,
        Normalization::DataPeak,
    )
    .unwrap();
    assert!(result.valid);
    assert_eq!(result.quality.stain_index, Some(2.));
    let low = f32::from_bits(5.0_f32.to_bits() - 1);
    let result = calculate(
        &[vec![low]],
        &n,
        &[low],
        &n[0],
        CenterMethod::Mean,
        Normalization::DataPeak,
    )
    .unwrap();
    assert!(!result.valid);
    assert!(result
        .rejection_reasons
        .contains(&ReferenceRejection::InsufficientStainIndex));
    let result = calculate(
        &p,
        &[vec![1., 1.]],
        &p[0],
        &[1., 1.],
        CenterMethod::Median,
        Normalization::DataPeak,
    )
    .unwrap();
    assert!(!result.valid);
    assert_eq!(result.quality.stain_index, None);
    assert!(result
        .rejection_reasons
        .contains(&ReferenceRejection::InvalidNegativeSd));
}

#[test]
fn count_and_separation_failures_remain_serializable() {
    for (p, n) in [
        (vec![], vec![0., 2.]),
        (vec![20.], vec![]),
        (vec![20.], vec![1.]),
        (vec![-1.], vec![0., 2.]),
    ] {
        let result = calculate(
            std::slice::from_ref(&p),
            std::slice::from_ref(&n),
            &p,
            &n,
            CenterMethod::Mean,
            Normalization::DataPeak,
        )
        .unwrap();
        assert!(!result.valid);
        assert!(result.spectrum.is_none());
        assert!(!result.rejection_reasons.is_empty());
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["valid"], false);
    }
}

#[test]
fn all_three_signal_thresholds_are_distinct_and_one_is_inclusive() {
    let n = vec![vec![0., 0.]];
    let result = reference(
        &[vec![0.99]],
        &n,
        CenterMethod::Mean,
        Normalization::DataPeak,
    );
    assert_eq!(
        result.rejection_reasons,
        [ReferenceRejection::PositiveBelowThreshold]
    );
    let result = reference(
        &[vec![1.]],
        &[vec![0.2, 0.2]],
        CenterMethod::Mean,
        Normalization::DataPeak,
    );
    assert_eq!(
        result.rejection_reasons,
        [ReferenceRejection::DifferenceBelowThreshold]
    );
    let result = reference(
        &[vec![5.], vec![0.5]],
        &vec![vec![0., 0.]; 2],
        CenterMethod::Mean,
        Normalization::Detector(1),
    );
    assert_eq!(
        result.rejection_reasons,
        [ReferenceRejection::NormalizationBelowThreshold]
    );
    assert!(result.spectrum.is_none());
    let result = reference(&[vec![1.]], &n, CenterMethod::Mean, Normalization::DataPeak);
    assert!(result.valid);
    assert_eq!(result.spectrum.unwrap(), [1.]);
}

#[test]
fn malformed_nonfinite_and_out_of_range_are_not_imputed() {
    let p = vec![vec![20.]];
    let n = vec![vec![0., 2.]];
    assert!(calculate(
        &[],
        &[],
        &[],
        &[],
        CenterMethod::Mean,
        Normalization::DataPeak
    )
    .is_err());
    assert!(calculate(
        &p,
        &n,
        &[],
        &[0., 2.],
        CenterMethod::Mean,
        Normalization::DataPeak
    )
    .is_err());
    assert!(calculate(
        &p,
        &n,
        &[20.],
        &[0., 2.],
        CenterMethod::Mean,
        Normalization::Detector(1)
    )
    .is_err());
    for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        assert!(calculate(
            &[vec![bad]],
            &n,
            &[20.],
            &[0., 2.],
            CenterMethod::Mean,
            Normalization::DataPeak
        )
        .is_err());
        assert!(calculate(
            &p,
            &n,
            &[bad],
            &[0., 2.],
            CenterMethod::Mean,
            Normalization::DataPeak
        )
        .is_err());
    }
}
