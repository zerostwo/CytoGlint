use flow_core::{
    event_unmix::{
        unmix_event_weighted, unmix_event_weighted_with_background as event_background,
        unmix_with_background as static_background, EventWeightModel,
    },
    numerics,
};

fn close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() <= 2e-5 * expected.abs().max(1.),
        "actual={actual}, expected={expected}"
    );
}

// Independent one-source weighted closed form. Weights come from original y.
fn scalar(y: &[f64], a: &[f64], b: &[f64], c: f64, multipliers: &[f64]) -> f64 {
    let numerator = (0..y.len())
        .map(|i| multipliers[i].powi(2) * a[i] * (y[i] - b[i]))
        .sum::<f64>();
    let denominator = (0..y.len())
        .map(|i| multipliers[i].powi(2) * a[i].powi(2))
        .sum::<f64>();
    numerator / denominator + c
}

#[test]
fn event_default_weights_use_signed_original_not_centered_measurement() {
    let columns = vec![vec![-100., 4.], vec![1., -81.], vec![25., 16.]];
    let a = vec![vec![1.], vec![2.], vec![0.5]];
    let b = [50., 100., -20.];
    let c = [-7.];
    let original = columns.clone();
    let result = event_background(&columns, &a, None, &b, &c).unwrap();
    let mut ss = 0.;
    for (event, _) in result.columns[0].iter().enumerate() {
        let y: Vec<f64> = columns.iter().map(|r| r[event] as f64).collect();
        let w: Vec<f64> = y.iter().map(|v| 1. / (10. + v.abs().sqrt())).collect();
        let expected = scalar(&y, &[1., 2., 0.5], &b, c[0], &w);
        close(result.columns[0][event] as f64, expected);
        let wrong_w: Vec<f64> = y
            .iter()
            .zip(b)
            .map(|(v, b)| 1. / (10. + (v - b).abs().sqrt()))
            .collect();
        assert!((expected - scalar(&y, &[1., 2., 0.5], &b, c[0], &wrong_w)).abs() > 0.01);
        for r in 0..3 {
            ss += (a[r][0] * (expected - c[0]) - (y[r] - b[r])).powi(2);
        }
    }
    close(result.diagnostics.residual_rms, (ss / 6.).sqrt());
    assert_eq!(columns, original);
    assert!(result.columns[0].iter().any(|v| *v < 0.));
}

#[test]
fn custom_and_default_event_models_remain_detector_aligned() {
    let model = EventWeightModel {
        mfi0: 5.,
        sd0: 3.,
        cv_limit: 0.2,
        alpha: 0.4,
        beta: 0.5,
    };
    let models = [Some(model.clone()), None];
    let columns = vec![vec![-40., 100.], vec![16., -25.]];
    let b = [-10., 20.];
    let result =
        event_background(&columns, &[vec![1.], vec![3.]], Some(&models), &b, &[8.]).unwrap();
    for (event, _) in result.columns[0].iter().enumerate() {
        let y = [columns[0][event] as f64, columns[1][event] as f64];
        let w = [
            1. / (3. + 0.2 * y[0].abs() + 0.4 * (y[0].abs() - 5.).max(0.).sqrt()),
            1. / (10. + y[1].abs().sqrt()),
        ];
        close(
            result.columns[0][event] as f64,
            scalar(&y, &[1., 3.], &b, 8., &w),
        );
    }
}

#[test]
fn square_event_uses_unweighted_clipped_reference_and_f64_addback() {
    let model = EventWeightModel {
        alpha: f64::MAX,
        beta: 100.,
        ..Default::default()
    };
    // Valid coefficients but event evaluation would overflow: square fallback does not evaluate weights.
    let result = event_background(
        &[vec![16_777_218.], vec![-8.]],
        &[vec![1., -5.], vec![0., 1.]],
        Some(&[Some(model), None]),
        &[1., 2.],
        &[-16_777_216., 3.],
    )
    .unwrap();
    assert_eq!(result.columns, [vec![1.], vec![-7.]]);
    assert!(result
        .diagnostics
        .warnings
        .iter()
        .any(|w| w.contains("Square")));
    assert!(result
        .diagnostics
        .warnings
        .iter()
        .any(|w| w.contains("clipped")));
    assert_eq!(result.diagnostics.residual_rms, 0.);
}

#[test]
fn static_ls_and_fixed_wls_apply_background_in_double_keep_negative_reference() {
    let columns = vec![vec![20., -5.], vec![-10., 10.], vec![5., 7.]];
    let a = vec![vec![1.], vec![-2.], vec![0.5]];
    let b = [2., 3., 4.];
    for weights in [None, Some(vec![1., 4., 9.])] {
        let result = static_background(&columns, &a, weights.as_deref(), &b, &[7.]).unwrap();
        let mult: Vec<f64> = weights
            .as_ref()
            .map(|w| w.iter().map(|v| v.sqrt()).collect())
            .unwrap_or(vec![1.; 3]);
        for event in 0..2 {
            let y: Vec<f64> = columns.iter().map(|r| r[event] as f64).collect();
            close(
                result.columns[0][event] as f64,
                scalar(&y, &[1., -2., 0.5], &b, 7., &mult),
            );
        }
    }
    let result = static_background(
        &[vec![16_777_218.]],
        &[vec![1.]],
        None,
        &[1.],
        &[-16_777_216.],
    )
    .unwrap();
    assert_eq!(result.columns[0], [1.]);
    let event_result = event_background(
        &[vec![16_777_218.], vec![16_777_218.]],
        &[vec![1.], vec![1.]],
        None,
        &[1., 1.],
        &[-16_777_216.],
    )
    .unwrap();
    close(event_result.columns[0][0] as f64, 1.);
    // Large f64 intermediate is legal when addback brings the final result into f32 range.
    let result = static_background(&[vec![0.]], &[vec![1.]], None, &[1e40], &[1e40]).unwrap();
    assert_eq!(result.columns[0], [0.]);
}

#[test]
fn residual_compensation_is_after_addback_and_first_float_stage() {
    let result = static_background(
        &[vec![12.], vec![23.]],
        &[vec![1., 0.], vec![0., 1.]],
        None,
        &[2., 3.],
        &[4., 6.],
    )
    .unwrap();
    assert_eq!(result.columns, [vec![14.], vec![26.]]);
    let residual = numerics::compensate(&result.columns, &[vec![1., 0.5], vec![0., 1.]]).unwrap();
    close(residual.columns[0][0] as f64, 1.);
    close(residual.columns[1][0] as f64, 26.);
}

#[test]
fn zero_offsets_preserve_previous_outputs_and_empty_inputs_still_validate() {
    let columns = vec![vec![-10., 20.], vec![5., 8.]];
    let a = vec![vec![1.], vec![0.4]];
    assert_eq!(
        unmix_event_weighted(&columns, &a, None).unwrap().columns,
        event_background(&columns, &a, None, &[0., 0.], &[0.])
            .unwrap()
            .columns
    );
    assert_eq!(
        numerics::unmix(&columns, &a, None).unwrap().columns,
        static_background(&columns, &a, None, &[0., 0.], &[0.])
            .unwrap()
            .columns
    );
    let empty = vec![vec![], vec![]];
    let result = event_background(&empty, &a, None, &[1., 2.], &[3.]).unwrap();
    assert_eq!(result.columns, [Vec::<f32>::new()]);
    assert_eq!(result.diagnostics.rank, 1);
    assert_eq!(result.diagnostics.residual_rms, 0.);
    assert!(event_background(&empty, &a, None, &[1.], &[3.]).is_err());
    assert!(static_background(&empty, &[vec![0.], vec![0.]], None, &[1., 2.], &[3.]).is_err());
}

#[test]
fn late_overflow_and_malformed_offsets_fail_without_mutating_inputs() {
    let columns = vec![vec![1., f32::MAX], vec![1., f32::MAX]];
    let original = columns.clone();
    let a = vec![vec![0.5], vec![0.5]];
    assert!(event_background(&columns, &a, None, &[1., 1.], &[0.])
        .unwrap_err()
        .contains("float32"));
    assert!(static_background(&columns, &a, None, &[1., 1.], &[0.])
        .unwrap_err()
        .contains("float32"));
    assert_eq!(columns, original);
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert!(event_background(&columns, &a, None, &[bad, 0.], &[0.]).is_err());
        assert!(static_background(&columns, &a, None, &[0., 0.], &[bad]).is_err());
    }
    assert!(static_background(&columns, &a, None, &[1., 2.], &[]).is_err());
    assert!(static_background(&columns, &a, Some(&[0., 1.]), &[1., 2.], &[0.]).is_err());
}
