use flow_core::{
    gates::{Mask, Shape},
    numerics::{compensate, unmix, Transform},
    stats::compute_stats,
};

#[test]
fn native_weight_rule_preserves_negative_data_and_distinguishes_row_scaling() {
    use flow_core::numerics::native_default_row_weights;
    let measured = [-100.0, 0.0, 100.0, 10000.0];
    let weights = native_default_row_weights(&measured).unwrap();
    near(weights[0], 1.0 / 40.0, 1e-15);
    near(weights[1], 1.0 / 40.0, 1e-15);
    near(weights[2], 1.0 / 52.0, 1e-15);
    near(weights[3], 1.0 / 340.0, 1e-15);
    assert_eq!(measured[0], -100.0);
    assert!(native_default_row_weights(&[f64::NAN]).is_err());
}
fn near(a: f64, b: f64, tolerance: f64) {
    assert!((a - b).abs() <= tolerance, "{a} != {b} (tol {tolerance})");
}

#[test]
fn logicle_matches_independent_flowutils_1_2_2_reference() {
    // Generated with FlowUtils 1.2.2, independently distributed C Logicle engine.
    let transform = Transform::Logicle {
        t: 262144.0,
        w: 0.5,
        m: 4.5,
        a: 0.0,
    };
    let cases = [
        (-262144.0, -0.7777777777777778),
        (-10000.0, -0.4616104350043351),
        (-100.0, 0.009041134692025388),
        (-1.0, 0.1099906900730379),
        (0.0, 0.1111111111111111),
        (1.0, 0.11223153214918431),
        (100.0, 0.21318108753019682),
        (10000.0, 0.6838326572265573),
        (262144.0, 1.0),
    ];
    for (raw, scaled) in cases {
        near(transform.forward(raw).unwrap(), scaled, 2e-13);
        near(transform.inverse(scaled).unwrap(), raw, 1e-8);
    }
    let extended = Transform::Logicle {
        t: 262144.0,
        w: 1.0,
        m: 4.5,
        a: 1.0,
    };
    near(extended.forward(-100.0).unwrap(), 0.3451673395111008, 2e-13);
    near(extended.forward(10000.0).unwrap(), 0.735089760361276, 2e-13);
    let zero_width = Transform::Logicle {
        t: 262144.0,
        w: 0.0,
        m: 4.5,
        a: 0.0,
    };
    near(
        zero_width.forward(100.0).unwrap(),
        0.24098093879720728,
        2e-13,
    );
}

#[test]
fn transforms_roundtrip_and_validate_domains() {
    for transform in [
        Transform::Linear,
        Transform::Asinh { cofactor: 150.0 },
        Transform::Logicle {
            t: 262144.0,
            w: 0.5,
            m: 4.5,
            a: 0.0,
        },
    ] {
        let mut previous = f64::NEG_INFINITY;
        for value in [
            -1e7, -10000.0, -10.0, -0.0001, 0.0, 0.0001, 10.0, 10000.0, 1e7,
        ] {
            let scaled = transform.forward(value).unwrap();
            assert!(scaled > previous);
            previous = scaled;
            near(
                transform.inverse(scaled).unwrap(),
                value,
                1e-6 + value.abs() * 1e-12,
            );
        }
    }
    assert!(Transform::Asinh { cofactor: 0.0 }.validate().is_err());
    assert!(Transform::Logicle {
        t: 1.0,
        w: 3.0,
        m: 4.5,
        a: 0.0
    }
    .validate()
    .is_err());
    assert!(Transform::Log10.forward(0.0).is_err());
    near(
        Transform::Log10
            .inverse(Transform::Log10.forward(100.0).unwrap())
            .unwrap(),
        100.0,
        1e-12,
    );
}

#[test]
fn compensation_recovers_sources_without_clipping_negatives() {
    let mixing = vec![vec![1.0, 0.2], vec![0.1, 1.0]];
    let measured = vec![vec![10.4, -4.4, 2.0], vec![3.0, 2.5, 10.0]];
    let out = compensate(&measured, &mixing).unwrap();
    for (got, want) in out.columns[0].iter().zip([10.0, -5.0, 0.0]) {
        near(*got as f64, want, 2e-6);
    }
    for (got, want) in out.columns[1].iter().zip([2.0, 3.0, 10.0]) {
        near(*got as f64, want, 2e-6);
    }
    assert_eq!(out.diagnostics.rank, 2);
    assert!(out.diagnostics.residual_rms < 1e-12);
}

#[test]
fn weighted_least_squares_and_invalid_matrices() {
    let a = vec![vec![1.0], vec![1.0]];
    let data = vec![vec![2.0], vec![4.0]];
    near(
        unmix(&data, &a, None).unwrap().columns[0][0] as f64,
        3.0,
        1e-6,
    );
    near(
        unmix(&data, &a, Some(&[1.0, 3.0])).unwrap().columns[0][0] as f64,
        3.5,
        1e-6,
    );
    assert!(unmix(&data, &a, Some(&[0.0, 1.0])).is_err());
    assert!(unmix(&data, &[vec![1.0, 1.0], vec![2.0, 2.0]], None).is_err());
    assert!(compensate(&data, &[vec![1.0, 0.0], vec![0.0, 1e-13]]).is_err());
    assert!(unmix(&[vec![1.0], vec![]], &a, None).is_err());
    assert!(unmix(&[vec![f32::NAN], vec![1.0]], &a, None).is_err());
}

#[test]
fn geometry_includes_edges_and_boolean_masks_have_no_padding_events() {
    let square = Shape::Polygon {
        vertices: vec![[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0]],
    };
    square.validate().unwrap();
    for (x, y) in [(0.0, 0.0), (1.0, 0.0), (2.0, 1.0), (1.0, 1.0)] {
        assert!(square.contains(x, y));
    }
    assert!(!square.contains(2.0001, 1.0));
    assert!(!square.contains(f64::NAN, 1.0));
    let ellipse = Shape::Ellipse {
        cx: 0.0,
        cy: 0.0,
        rx: 2.0,
        ry: 1.0,
        angle: std::f64::consts::FRAC_PI_2,
    };
    assert!(ellipse.contains(0.0, 2.0));
    assert!(!ellipse.contains(2.0, 0.0));
    let a = Mask::from_bools(&[true; 65]);
    assert_eq!(a.count(), 65);
    assert_eq!(a.not().count(), 0);
    let mut b = vec![false; 65];
    b[64] = true;
    let b = Mask::from_bools(&b);
    assert_eq!(a.and(&b).unwrap().count(), 1);
    assert_eq!(a.not().or(&b).unwrap().count(), 1);
    assert!(a.and(&Mask::from_bools(&[true])).is_err());
    assert!(serde_json::from_str::<Mask>(r#"{"len":65,"words":[1]}"#).is_err());
    assert!(serde_json::from_str::<Mask>(r#"{"len":1,"words":[3]}"#).is_err());
}

#[test]
fn prepared_transform_and_matrix_diagnostics_are_finite_and_reusable() {
    let transform = Transform::Logicle {
        t: 262144.0,
        w: 0.5,
        m: 4.5,
        a: 0.0,
    };
    let prepared = transform.prepare().unwrap();
    for raw in [-1000.0, 0.0, 1.0, 100000.0] {
        near(
            prepared.forward(raw).unwrap(),
            transform.forward(raw).unwrap(),
            1e-15,
        );
        near(
            prepared.inverse(prepared.forward(raw).unwrap()).unwrap(),
            raw,
            1e-8,
        );
    }
    assert!(prepared.forward(f64::NAN).is_err());
    assert!(prepared.inverse(f64::MAX).is_err());
    let warning = compensate(&[vec![1.0], vec![1e-7]], &[vec![1.0, 0.0], vec![0.0, 1e-7]]).unwrap();
    assert!(!warning.diagnostics.warnings.is_empty());
    assert!(serde_json::to_string(&warning)
        .unwrap()
        .contains("condition_number"));
    assert!(compensate(&[vec![1.0]], &[vec![f64::NAN]]).is_err());
    assert!(unmix(&[vec![1.0]], &[vec![1.0, 2.0]], None).is_err());
    assert!(compensate(&[vec![1.0]], &[vec![1e-100]]).is_err());
    assert!(Shape::Rectangle {
        x_min: 0.0,
        x_max: f64::INFINITY,
        y_min: 0.0,
        y_max: 1.0
    }
    .validate()
    .is_err());
    assert!(Shape::Ellipse {
        cx: 0.0,
        cy: 0.0,
        rx: -1.0,
        ry: 1.0,
        angle: 0.0
    }
    .validate()
    .is_err());
    assert!(Shape::Polygon {
        vertices: vec![[0.0, 0.0], [1.0, 0.0], [2.0, 0.0]]
    }
    .validate()
    .is_err());
}

#[test]
fn statistics_use_sample_sd_interpolated_quantiles_and_explicit_missing_values() {
    let result = compute_stats(&[1.0, 2.0, 3.0, 4.0, f32::NAN], None).unwrap();
    assert_eq!(result.count, 5);
    assert_eq!(result.valid_count, 4);
    near(result.mean.unwrap(), 2.5, 1e-12);
    near(result.sd.unwrap(), (5.0_f64 / 3.0).sqrt(), 1e-12);
    near(result.p25.unwrap(), 1.75, 1e-12);
    near(result.p75.unwrap(), 3.25, 1e-12);
    near(result.robust_sd.unwrap(), 1.125, 1e-12);
    near(result.robust_cv.unwrap(), 0.45, 1e-12);
    near(result.geometric_mean.unwrap(), 24_f64.powf(0.25), 1e-12);
    let zero = compute_stats(&[-1.0, 0.0, 1.0], None).unwrap();
    assert_eq!(zero.cv, None);
    assert_eq!(zero.robust_cv, None);
    assert_eq!(zero.geometric_mean, None);
    assert_eq!(compute_stats(&[1.0], None).unwrap().sd, None);
    assert_eq!(compute_stats(&[], None).unwrap().mean, None);
    assert!(compute_stats(&[1.0], Some(&[])).is_err());
    let selected = compute_stats(&[1.0, 2.0, 3.0], Some(&[false, true, false])).unwrap();
    assert_eq!(selected.count, 1);
    assert_eq!(selected.mean, Some(2.0));
}
