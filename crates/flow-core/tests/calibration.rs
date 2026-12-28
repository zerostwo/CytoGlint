use flow_core::calibration::{
    fit_logistic, fit_mesf, fit_metrics, fit_polynomial, logistic_value, pearson_r,
    CalibrationModel, CalibrationWeighting, LogisticFitOptions, LogisticParameters,
};
fn near(a: f64, b: f64, t: f64) {
    assert!((a - b).abs() <= t, "{a} != {b} within {t}");
}
fn options(five: bool) -> LogisticFitOptions {
    LogisticFitOptions {
        five_parameter: five,
        initial: LogisticParameters {
            a: 100.0,
            b: 1.0,
            c: 40.0,
            d: 1500.0,
            g: if five { 0.9 } else { 1.0 },
        },
        lower: [0.0, 0.2, 1.0, 700.0, 0.3],
        upper: [300.0, 4.0, 150.0, 2200.0, 2.5],
        weighting: CalibrationWeighting::Uniform,
        max_iterations: 400,
        tolerance: 1e-10,
    }
}
#[test]
fn independent_polynomial_coefficients_and_inverse() {
    let x: Vec<f64> = (0..21).map(|i| i as f64 / 2.0).collect();
    for degree in 1..=3 {
        let y: Vec<f64> = x
            .iter()
            .map(|&x| match degree {
                1 => 5.0 + 2.0 * x,
                2 => 5.0 + 2.0 * x + 0.3 * x * x,
                _ => 5.0 + 2.0 * x + 0.3 * x * x + 0.01 * x * x * x,
            })
            .collect();
        let fit = fit_polynomial(&x, &y, degree, false, false).unwrap();
        near(fit.metrics.r_squared.unwrap(), 1.0, 1e-12);
        for (&xx, &yy) in x.iter().zip(&y) {
            near(fit.model.evaluate(xx).unwrap(), yy, 1e-9);
            // Using exact model evaluation avoids rejecting an independent endpoint
            // rounded a fraction of an ulp beyond the fitted response domain.
            let modeled = fit.model.evaluate(xx).unwrap();
            near(fit.model.inverse(modeled).unwrap(), xx, 1e-7);
        }
        assert!(fit.model.inverse(-100.0).is_err());
        assert!(fit.model.evaluate(11.0).is_err());
    }
}
#[test]
fn monotonic_decreasing_and_nonmonotonic_inverse() {
    let x = [-2., -1., 0., 1., 2.];
    let decreasing = fit_polynomial(&x, &[7., 5., 3., 1., -1.], 1, false, false).unwrap();
    near(decreasing.model.inverse(2.).unwrap(), 0.5, 1e-10);
    let parabola = fit_polynomial(&x, &[4., 1., 0., 1., 4.], 2, false, false).unwrap();
    assert!(parabola
        .model
        .inverse(1.0)
        .unwrap_err()
        .contains("monotonic"));
    let cubic = CalibrationModel::Polynomial {
        coefficients: vec![0., 0., 0., 1.],
        x_offset: 0.,
        x_scale: 1.,
        log_x: false,
        log_y: false,
        x_domain: [-2., 2.],
    };
    near(cubic.inverse(1.).unwrap(), 1., 1e-12);
}
#[test]
fn mesf_known_power_law_and_domain() {
    // Independent relation: MESF=3*MFI^1.7.
    let x: Vec<f64> = vec![10., 30., 100., 300., 1000.];
    let y: Vec<f64> = x.iter().map(|x| 3.0 * x.powf(1.7)).collect();
    let fit = fit_mesf(&x, &y).unwrap();
    near(
        fit.model.evaluate(50.).unwrap(),
        3.0 * 50_f64.powf(1.7),
        1e-7,
    );
    near(
        fit.model.inverse(3.0 * 50_f64.powf(1.7)).unwrap(),
        50.,
        1e-8,
    );
    assert!(fit.model.evaluate(1.).is_err());
    assert!(fit_mesf(&[0., 1., 2.], &[2., 3., 4.]).is_err());
}
#[test]
fn correlation_is_not_r_squared_and_constants_undefined() {
    let m = fit_metrics(&[1., 2., 3.], &[3., 4., 5.]).unwrap();
    near(m.pearson_r.unwrap(), 1., 1e-14);
    near(m.r_squared.unwrap(), -5., 1e-12);
    near(m.rmse, 2., 1e-14);
    near(
        pearson_r(&[1e300, 2e300, 3e300], &[3e300, 2e300, 1e300])
            .unwrap()
            .unwrap(),
        -1.,
        1e-14,
    );
    assert_eq!(pearson_r(&[1., 1.], &[2., 3.]).unwrap(), None);
    assert_eq!(fit_metrics(&[1., 1.], &[1., 1.]).unwrap().r_squared, None);
}
#[test]
fn four_and_five_parameter_logistic_known_formula_and_fit() {
    let x: Vec<f64> = (0..45)
        .map(|i| 10_f64.powf(-1.0 + i as f64 / 10.0))
        .collect();
    for five in [false, true] {
        let g = if five { 1.35 } else { 1.0 };
        // Independent closed form; generated without production logistic_value.
        let y: Vec<f64> = x
            .iter()
            .map(|&v| 1800.0 + (80.0 - 1800.0) / (1.0 + (v / 35.0).powf(1.7)).powf(g))
            .collect();
        let fit = fit_logistic(&x, &y, &options(five)).unwrap();
        assert!(fit.metrics.rmse < 0.002, "{}", fit.metrics.rmse);
        for xx in [0.2, 5., 35., 300.] {
            let yy = 1800.0 + (80.0 - 1800.0) / (1.0 + (xx / 35.0_f64).powf(1.7)).powf(g);
            near(fit.model.evaluate(xx).unwrap(), yy, 0.005);
            near(fit.model.inverse(yy).unwrap(), xx, 0.05);
        }
        if let CalibrationModel::Logistic { parameters, .. } = fit.model {
            near(parameters.a, 80., 0.01);
            near(parameters.b, 1.7, 0.001);
            near(parameters.c, 35., 0.02);
            near(parameters.d, 1800., 0.01);
            near(parameters.g, g, 0.001);
        } else {
            panic!("Expected logistic")
        }
    }
}
#[test]
fn logistic_decreasing_formula_and_relative_fit() {
    let p = LogisticParameters {
        a: 1000.,
        b: 2.,
        c: 10.,
        d: 10.,
        g: 1.,
    };
    near(logistic_value(10., &p).unwrap(), 505., 1e-12);
    let m = CalibrationModel::Logistic {
        parameters: p,
        five_parameter: false,
        x_domain: [1., 100.],
    };
    near(m.inverse(505.).unwrap(), 10., 1e-10);
    let x: Vec<f64> = (0..30).map(|i| 10_f64.powf(i as f64 / 10.0)).collect();
    let y: Vec<f64> = x
        .iter()
        .map(|x| 1500. + (100. - 1500.) / (1. + (x / 40.).powf(1.4)))
        .collect();
    let mut o = options(false);
    o.weighting = CalibrationWeighting::RelativeResponse;
    let f = fit_logistic(&x, &y, &o).unwrap();
    assert!(f.metrics.rmse < 0.001);
}
#[test]
fn invalid_rank_nonconvergence_and_overflow_rejected() {
    assert!(fit_polynomial(&[1., 1., 2., 2.], &[1., 1., 2., 2.], 3, false, false).is_err());
    assert!(fit_polynomial(&[1., 2., 3.], &[1., 2., 3.], 4, false, false).is_err());
    assert!(fit_polynomial(&[f64::NAN, 2.], &[1., 2.], 1, false, false).is_err());
    assert!(fit_metrics(&[-1e308, 1e308], &[1e308, -1e308]).is_err());
    let x = [1., 2., 5., 10., 20., 50., 100.];
    let y = x.map(|v| 1800. + (80. - 1800.) / (1. + (v / 35.0_f64).powf(1.7)));
    let mut o = options(false);
    o.max_iterations = 1;
    assert!(fit_logistic(&x, &y, &o).unwrap_err().contains("converge"));
    o.max_iterations = 400;
    o.lower[2] = 0.;
    assert!(fit_logistic(&x, &y, &o).is_err());
    let flat = [100.; 7];
    assert!(fit_logistic(&x, &flat, &options(false)).is_err());
    let p = LogisticParameters {
        a: 100.,
        b: 1e308,
        c: 1e-300,
        d: 1000.,
        g: 1.,
    };
    assert!(logistic_value(1e300, &p).is_err());
}
#[test]
fn serde_model_is_self_describing_and_invalid_model_rejected() {
    let fit = fit_polynomial(&[1., 2., 3., 4.], &[2., 4., 6., 8.], 1, false, false).unwrap();
    let encoded = serde_json::to_string(&fit).unwrap();
    let decoded: flow_core::calibration::CalibrationFit = serde_json::from_str(&encoded).unwrap();
    near(decoded.model.evaluate(2.5).unwrap(), 5., 1e-12);
    let invalid = CalibrationModel::Polynomial {
        coefficients: vec![0., 1.],
        x_offset: 0.,
        x_scale: 0.,
        log_x: false,
        log_y: false,
        x_domain: [1., 10.],
    };
    assert!(invalid.evaluate(2.).is_err());
}
