use flow_core::auto_compensation::{estimate_pair, CenterMethod, PairTermination};
use flow_core::auto_compensation::{estimate_pair_with_policy, EmptyPopulationPolicy};

#[test]
fn empty_side_uses_zero_centers_and_residuals_in_either_direction() {
    for positive_empty in [false, true] {
        let x = if positive_empty {
            vec![-10., -20., -30.]
        } else {
            vec![10., 20., 30.]
        };
        let y = if positive_empty {
            vec![-4., -2., -9.]
        } else {
            vec![4., 2., 9.]
        };
        let (nx, ny, px, py): (&[f32], &[f32], &[f32], &[f32]) = if positive_empty {
            (&x, &y, &[], &[])
        } else {
            (&[], &[], &x, &y)
        };
        for method in [CenterMethod::Mean, CenterMethod::Median] {
            let r = estimate_pair_with_policy(
                nx,
                ny,
                px,
                py,
                method,
                EmptyPopulationPolicy::ZeroStatistics,
            )
            .unwrap();
            if method == CenterMethod::Mean {
                close(r.coefficient, 0.25);
                assert_eq!(r.iterations, 0);
            } else {
                close(r.initial_coefficient, 0.2);
                close(r.coefficient, 0.3);
                assert_eq!(r.iterations, 2);
                assert_eq!(r.termination, PairTermination::DeltaConverged);
                assert_eq!(r.last_negative_residual, Some(0.));
                assert_eq!(r.last_positive_residual, Some(0.));
            }
            assert_eq!(
                (r.negative_count, r.positive_count),
                if positive_empty { (3, 0) } else { (0, 3) }
            );
            assert!(estimate_pair(nx, ny, px, py, method).is_err());
        }
    }
}

#[test]
fn empty_both_or_positive_with_positive_negative_center_has_zero_separation() {
    for nx in [&[][..], &[10., 20., 30.][..]] {
        for method in [CenterMethod::Mean, CenterMethod::Median] {
            let r = estimate_pair_with_policy(
                nx,
                nx,
                &[],
                &[],
                method,
                EmptyPopulationPolicy::ZeroStatistics,
            )
            .unwrap();
            close(r.coefficient, 0.);
            assert_eq!(r.iterations, 0);
            assert_eq!(r.termination, PairTermination::InsufficientSeparation);
        }
    }
}

#[test]
fn zero_statistics_does_not_accept_unpaired_or_nonfinite_measurements() {
    for (x, y) in [
        (vec![1.], vec![]),
        (vec![f32::NAN], vec![1.]),
        (vec![1.], vec![f32::INFINITY]),
    ] {
        assert!(estimate_pair_with_policy(
            &[],
            &[],
            &x,
            &y,
            CenterMethod::Median,
            EmptyPopulationPolicy::ZeroStatistics
        )
        .is_err());
    }
}
fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1e-12, "{actual} != {expected}");
}
#[test]
fn mean_ratio_uses_background_difference_and_keeps_input_order() {
    let nx = [8., 10., 12.];
    let ny = [4., 5., 6.];
    let px = [90., 110.];
    let py = [25., 30.];
    let result = estimate_pair(&nx, &ny, &px, &py, CenterMethod::Mean).unwrap();
    close(result.coefficient, 0.25);
    assert_eq!(result.iterations, 0);
    assert_eq!(result.termination, PairTermination::MeanRatio);
    assert_eq!((result.negative_count, result.positive_count), (3, 2));
    assert_eq!(nx, [8., 10., 12.]);
    assert_eq!(py, [25., 30.]);
}
#[test]
fn median_refines_instead_of_returning_ratio_of_medians() {
    let r = estimate_pair(
        &[1., 3., 5.],
        &[21., 9., 45.],
        &[10., 100., 1000.],
        &[258., 67., 72.],
        CenterMethod::Median,
    )
    .unwrap();
    close(r.initial_coefficient, 51. / 97.);
    close(r.coefficient, 0.4646464672285257);
    assert_eq!(r.iterations, 4);
    assert_eq!(r.termination, PairTermination::ResidualConverged);
    assert!((r.initial_coefficient - r.coefficient).abs() > 0.06);
    assert!(r.last_delta.is_some());
}
#[test]
fn median_iteration_limit_reports_nonconvergence() {
    let r = estimate_pair(
        &[1., 3., 5.],
        &[19., 44., 26.],
        &[10., 100., 1000.],
        &[96., 42., 232.],
        CenterMethod::Median,
    )
    .unwrap();
    close(r.initial_coefficient, 70. / 97.);
    close(r.coefficient, 0.5009703292060144);
    assert_eq!(r.iterations, 10);
    assert_eq!(r.termination, PairTermination::IterationLimit);
}
#[test]
fn negative_refined_coefficient_is_clipped_to_zero() {
    let r = estimate_pair(
        &[1., 3., 5.],
        &[47., 27., 16.],
        &[10., 100., 1000.],
        &[256., 7., 85.],
        CenterMethod::Median,
    )
    .unwrap();
    assert!(r.initial_coefficient > 0.);
    assert_eq!(r.coefficient, 0.);
    assert_eq!(r.iterations, 1);
    assert_eq!(r.termination, PairTermination::ClippedToZero);
}
#[test]
fn absolute_delta_can_terminate_when_negative_residual_is_zero() {
    let exact = estimate_pair(&[0.], &[0.], &[100.], &[20.], CenterMethod::Median).unwrap();
    assert_eq!(exact.termination, PairTermination::DeltaConverged);
    assert_eq!(exact.iterations, 1);
    close(exact.coefficient, 0.2);
    let r = estimate_pair(
        &[1., 3., 5.],
        &[13., 5., 0.],
        &[10., 100., 1000.],
        &[38., 168., 80.],
        CenterMethod::Median,
    )
    .unwrap();
    close(r.coefficient, 1.680412321975551);
    assert_eq!(r.iterations, 5);
    assert_eq!(r.termination, PairTermination::DeltaConverged);
}
#[test]
fn three_is_refinement_stop_not_a_coefficient_cap() {
    let r = estimate_pair(
        &[1., 3., 5.],
        &[0., 41., 7.],
        &[10., 100., 1000.],
        &[239., 297., 44.],
        CenterMethod::Median,
    )
    .unwrap();
    close(r.coefficient, 3.012541134332873);
    assert_eq!(r.iterations, 1);
    assert_eq!(r.termination, PairTermination::RefinementLimitReached);
    for method in [CenterMethod::Mean, CenterMethod::Median] {
        let r = estimate_pair(&[0.], &[0.], &[10.], &[40.], method).unwrap();
        assert_eq!(r.coefficient, 4.);
        assert_eq!(r.iterations, 0);
        if method == CenterMethod::Median {
            assert_eq!(
                r.termination,
                PairTermination::InitialAtOrAboveRefinementLimit
            );
        }
    }
}
#[test]
fn empty_unpaired_nonfinite_and_float_overflow_are_explicit_errors() {
    for (nx, ny, px, py) in [
        (vec![], vec![], vec![1.], vec![1.]),
        (vec![0.], vec![0., 1.], vec![1.], vec![1.]),
        (vec![f32::NAN], vec![0.], vec![1.], vec![1.]),
        (vec![0.], vec![0.], vec![1.], vec![f32::INFINITY]),
    ] {
        assert!(estimate_pair(&nx, &ny, &px, &py, CenterMethod::Median).is_err());
    }
    assert!(estimate_pair(
        &[0., 0.],
        &[0., 0.],
        &[f32::MAX, f32::MAX],
        &[1., 1.],
        CenterMethod::Median
    )
    .unwrap_err()
    .contains("overflowed"));
}
#[test]
fn float_centers_and_signed_separation_match_artifact_semantics() {
    let r = estimate_pair(
        &[0., 0.],
        &[0., 0.],
        &[16777216., 16777218.],
        &[4194304., 4194304.],
        CenterMethod::Median,
    )
    .unwrap();
    assert_eq!(r.positive_x, 16777216.);
    assert_eq!(r.initial_coefficient, 0.25);
    for px in [10., 9., 10.0000001] {
        let r = estimate_pair(&[10.], &[0.], &[px], &[1.], CenterMethod::Mean).unwrap();
        assert_eq!(r.coefficient, 0.);
        assert_eq!(r.termination, PairTermination::InsufficientSeparation);
    }
    let r = estimate_pair(&[0.], &[10.], &[10.], &[0.], CenterMethod::Mean).unwrap();
    assert_eq!(r.termination, PairTermination::ClippedToZero);
    assert_eq!(r.coefficient, 0.);
}
