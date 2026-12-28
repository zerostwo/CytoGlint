use flow_core::{
    event_unmix::{unmix_event_weighted, EventWeightModel},
    numerics,
};

fn close(actual: f64, expected: f64, tolerance: f64) {
    assert!(
        (actual - expected).abs() <= tolerance * (1. + expected.abs()),
        "{actual} != {expected}"
    );
}
fn single_source_reference(y: &[f64], a: &[f64], row_weights: &[f64]) -> f64 {
    // Independent closed-form scalar objective derivative; implementation uses QR.
    let numerator: f64 = y
        .iter()
        .zip(a)
        .zip(row_weights)
        .map(|((y, a), w)| w * w * a * y)
        .sum();
    let denominator: f64 = a.iter().zip(row_weights).map(|(a, w)| w * w * a * a).sum();
    numerator / denominator
}
#[test]
fn defaults_are_managed_symmetric_row_multipliers_not_native_fallback() {
    let model = EventWeightModel::default();
    close(model.row_multiplier(100.).unwrap(), 1. / 20., 1e-15);
    close(model.row_multiplier(-100.).unwrap(), 1. / 20., 1e-15);
    close(model.row_multiplier(0.).unwrap(), 0.1, 1e-15);
    let native = numerics::native_default_row_weights(&[-100., 100.]).unwrap();
    assert_ne!(native[0], model.row_multiplier(-100.).unwrap());
    assert_ne!(native[1], model.row_multiplier(100.).unwrap());
    assert_eq!(serde_json::to_value(&model).unwrap()["sd0"], 10.);
    let beta_zero = EventWeightModel {
        mfi0: 1000.,
        sd0: 20.,
        cv_limit: 0.01,
        alpha: 3.,
        beta: 0.,
    };
    close(beta_zero.row_multiplier(100.).unwrap(), 1. / 24., 1e-15); // 0^0 is 1.
}
#[test]
fn every_noisy_event_gets_its_own_weights_and_negative_solution_is_retained() {
    let columns = vec![
        vec![100., 100., -100., 0.],
        vec![240., 800., -240., 0.],
        vec![45., 45., -45., 0.],
    ];
    let mixing = vec![vec![1.], vec![2.], vec![0.5]];
    let original = columns.clone();
    let result = unmix_event_weighted(&columns, &mixing, None).unwrap();
    for event in 0..4 {
        let y: Vec<_> = columns.iter().map(|c| c[event] as f64).collect();
        let w: Vec<_> = y.iter().map(|v| 1. / (10. + v.abs().sqrt())).collect();
        let expected = single_source_reference(&y, &[1., 2., 0.5], &w);
        close(result.columns[0][event] as f64, expected, 2e-7);
    }
    assert!(result.columns[0][2] < 0.);
    assert_eq!(columns, original);
    assert_ne!(result.columns[0][0], result.columns[0][1]);
    let ls = numerics::unmix(&columns, &mixing, None).unwrap();
    assert!((ls.columns[0][1] - result.columns[0][1]).abs() > 20.);
    let explicit = unmix_event_weighted(&columns, &mixing, Some(&[None, None, None])).unwrap();
    assert_eq!(explicit.columns, result.columns);
}
#[test]
fn mixed_custom_default_models_match_independent_svd_and_aggregate_diagnostics() {
    let columns = vec![
        vec![100., -20., 500.],
        vec![70., 80., 3.],
        vec![60., 10., 15.],
        vec![200., 10., 90.],
    ];
    let mixing = vec![vec![1., 0.1], vec![0.1, 1.], vec![0.4, 0.5], vec![0.8, 0.2]];
    let custom = EventWeightModel {
        mfi0: 25.,
        sd0: 3.,
        cv_limit: 0.02,
        alpha: 0.7,
        beta: 0.6,
    };
    let models = vec![
        None,
        Some(custom.clone()),
        None,
        Some(EventWeightModel { beta: 0., ..custom }),
    ];
    let result = unmix_event_weighted(&columns, &mixing, Some(&models)).unwrap();
    let mut max_condition = 0_f64;
    let mut residual_squared = 0.;
    for event in 0..3 {
        let single: Vec<_> = columns.iter().map(|c| vec![c[event]]).collect();
        let weights: Vec<_> = columns
            .iter()
            .zip(&models)
            .map(|(c, m)| {
                m.as_ref()
                    .unwrap_or(&EventWeightModel::default())
                    .row_multiplier(c[event] as f64)
                    .unwrap()
                    .powi(2)
            })
            .collect();
        let independent = numerics::unmix(&single, &mixing, Some(&weights)).unwrap();
        for source in 0..2 {
            close(
                result.columns[source][event] as f64,
                independent.columns[source][0] as f64,
                2e-6,
            );
        }
        max_condition = max_condition.max(independent.diagnostics.condition_number);
        residual_squared += independent.diagnostics.residual_rms.powi(2) * 4.;
    }
    close(result.diagnostics.condition_number, max_condition, 1e-12);
    close(
        result.diagnostics.residual_rms,
        (residual_squared / 12.).sqrt(),
        1e-12,
    );
    assert_eq!(result.diagnostics.rank, 2);
    assert!(result
        .diagnostics
        .warnings
        .iter()
        .any(|s| s.contains("minimum weighted rank")));
}
#[test]
fn negative_references_are_clipped_but_signed_detector_and_source_data_are_not() {
    let mixing = vec![vec![1., -0.5], vec![0.2, 1.], vec![-1., 0.5]];
    let original = mixing.clone();
    let columns = vec![vec![-8., 12.], vec![2.4, -3.6], vec![2., -3.]];
    let result = unmix_event_weighted(&columns, &mixing, None).unwrap();
    close(result.columns[0][0] as f64, -8., 1e-6);
    close(result.columns[1][0] as f64, 4., 1e-6);
    close(result.columns[0][1] as f64, 12., 1e-6);
    close(result.columns[1][1] as f64, -6., 1e-6);
    assert_eq!(mixing, original);
    assert!(result
        .diagnostics
        .warnings
        .iter()
        .any(|s| s.contains("clipped negative reference")));
    assert!(result.diagnostics.residual_rms < 1e-6);
}
#[test]
fn square_uses_ls_fallback_and_empty_validates_rank_without_fabricated_events() {
    let mixing = vec![vec![1., -0.2], vec![0.3, 1.]];
    let effective = vec![vec![1., 0.], vec![0.3, 1.]];
    let columns = vec![vec![-10., 100.], vec![20., 2.]];
    let a = unmix_event_weighted(&columns, &mixing, None).unwrap();
    let expected = numerics::unmix(&columns, &effective, None).unwrap();
    assert_eq!(a.columns, expected.columns);
    let custom = Some(EventWeightModel {
        sd0: 1000.,
        cv_limit: 100.,
        ..Default::default()
    });
    let b = unmix_event_weighted(&columns, &mixing, Some(&[custom, None])).unwrap();
    assert_eq!(a.columns, b.columns);
    assert!(b
        .diagnostics
        .warnings
        .iter()
        .any(|s| s.contains("fallback")));
    let empty = unmix_event_weighted(
        &[vec![], vec![], vec![]],
        &[vec![1.], vec![2.], vec![3.]],
        None,
    )
    .unwrap();
    assert!(empty.columns[0].is_empty());
    assert_eq!(empty.diagnostics.rank, 1);
    assert_eq!(empty.diagnostics.residual_rms, 0.);
    assert!(empty
        .diagnostics
        .warnings
        .iter()
        .any(|s| s.contains("No events")));
    assert!(unmix_event_weighted(&[vec![], vec![]], &[vec![0.], vec![0.]], None).is_err());
}
#[test]
fn validation_rank_condition_and_numeric_overflow_fail_explicitly() {
    let d = vec![vec![1.], vec![2.], vec![3.]];
    let a = vec![vec![1., 0.], vec![0., 1.], vec![1., 1.]];
    for bad in [
        EventWeightModel {
            sd0: 0.99,
            ..Default::default()
        },
        EventWeightModel {
            mfi0: -1.,
            ..Default::default()
        },
        EventWeightModel {
            alpha: -1.,
            ..Default::default()
        },
        EventWeightModel {
            beta: -0.01,
            ..Default::default()
        },
        EventWeightModel {
            cv_limit: f64::NAN,
            ..Default::default()
        },
    ] {
        assert!(unmix_event_weighted(&d, &a, Some(&[Some(bad), None, None])).is_err());
    }
    assert!(unmix_event_weighted(&d, &a, Some(&[None])).is_err());
    assert!(unmix_event_weighted(&[vec![f32::NAN], vec![2.], vec![3.]], &a, None).is_err());
    assert!(unmix_event_weighted(&[vec![1., 2.], vec![2.], vec![3.]], &a, None).is_err());
    assert!(unmix_event_weighted(&d, &[vec![1., 0.], vec![0.], vec![1., 1.]], None).is_err());
    assert!(unmix_event_weighted(&d, &[vec![1., 2.], vec![2., 4.], vec![3., 6.]], None).is_err());
    assert!(unmix_event_weighted(
        &d,
        &[vec![1., 1.], vec![1., 1. + 1e-13], vec![1., 1. - 1e-13]],
        None
    )
    .is_err());
    let tiny = Some(EventWeightModel {
        sd0: 1e30,
        ..Default::default()
    });
    assert!(unmix_event_weighted(
        &d,
        &[vec![1., 0.], vec![0., 1.], vec![1., 0.]],
        Some(&[None, tiny, None])
    )
    .is_err());
    let overflow = Some(EventWeightModel {
        alpha: 1e308,
        beta: 1000.,
        ..Default::default()
    });
    assert!(unmix_event_weighted(&d, &a, Some(&[None, None, overflow])).is_err());
    assert!(unmix_event_weighted(
        &[vec![f32::MAX], vec![f32::MAX]],
        &[vec![1e-30], vec![1e-30]],
        None
    )
    .is_err());
}
#[test]
fn qr_normalization_preserves_extreme_reference_scales_and_condition_warning() {
    for factor in [1e-30, 1e30] {
        let a = vec![vec![factor, 0.], vec![0., factor], vec![factor, factor]];
        let d = vec![
            vec![(2. * factor) as f32],
            vec![(-3. * factor) as f32],
            vec![-factor as f32],
        ];
        let r = unmix_event_weighted(&d, &a, None).unwrap();
        close(r.columns[0][0] as f64, 2., 2e-6);
        close(r.columns[1][0] as f64, -3., 2e-6);
    }
    let a = vec![vec![1., 1.], vec![1., 1. + 1e-7], vec![1., 1. - 1e-7]];
    let d = vec![vec![1.], vec![1.], vec![1.]];
    let r = unmix_event_weighted(&d, &a, None).unwrap();
    assert!(r.diagnostics.condition_number > 1e6);
    assert!(r.diagnostics.warnings.iter().any(|s| s.contains("amplify")));
}
#[test]
#[ignore = "Run explicitly in release mode to record the 100k-event QR throughput"]
fn benchmark_full_100000_events_with_no_subsampling() {
    let n = 100000;
    let a = vec![vec![1., 0.1], vec![0.2, 1.], vec![0.5, 0.3], vec![0.4, 0.8]];
    let mut d = (0..4).map(|_| Vec::with_capacity(n)).collect::<Vec<_>>();
    for i in 0..n {
        let x = (i % 701) as f64 - 350.;
        let y = (i % 503) as f64 - 251.;
        for r in 0..4 {
            d[r].push(
                (a[r][0] * x + a[r][1] * y + if r == 3 { (i % 3) as f64 - 1. } else { 0. }) as f32,
            );
        }
    }
    let start = std::time::Instant::now();
    let result = unmix_event_weighted(&d, &a, None).unwrap();
    let elapsed = start.elapsed();
    assert_eq!(result.columns[0].len(), n);
    assert_eq!(result.columns[1].len(), n);
    for i in [0, 999, 50000, 99999] {
        close(result.columns[0][i] as f64, (i % 701) as f64 - 350., 0.01);
        close(result.columns[1][i] as f64, (i % 503) as f64 - 251., 0.01);
    }
    eprintln!("event WLS 100000 events, 4 detectors × 2 sources: {:.3}s, {:.0} events/s; rank={}, max_condition={:.3}",elapsed.as_secs_f64(),n as f64/elapsed.as_secs_f64(),result.diagnostics.rank,result.diagnostics.condition_number);
}
