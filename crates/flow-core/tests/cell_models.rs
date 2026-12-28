use flow_core::cell_models::*;
fn near(a: f64, b: f64, t: f64) {
    assert!((a - b).abs() < t, "{a} versus {b}, tolerance {t}");
}

#[test]
fn normal_integrals_and_watson_are_not_a_third_gaussian() {
    near(normal_cdf(0.0), 0.5, 1e-12);
    near(normal_cdf(1.0), 0.8413447460685429, 8e-8);
    near(normal_cdf(-1.0), 0.15865525393145707, 8e-8);
    near(normal_cdf(8.0), 1.0, 1e-12);
    let x = (0..150).map(|i| 0.01 + i as f64 * 0.02).collect::<Vec<_>>();
    let counts = vec![100.0; x.len()];
    let p = WatsonParameters {
        g1: GaussianPeak {
            area: 5000.0,
            mean: 1.0,
            sd: 0.1,
        },
        g2: GaussianPeak {
            area: 2000.0,
            mean: 2.0,
            sd: 0.1,
        },
        shift1: -2.0,
        shift2: 2.0,
    };
    let out = watson_model(&x, &counts, &p).unwrap();
    let i = 75;
    let expected =
        100.0 * (normal_cdf((x[i] - 1.0) / 0.1 - 2.0) - normal_cdf((x[i] - 2.0) / 0.1 + 2.0));
    near(out.s[i], expected, 1e-12);
    let out2 = watson_model(&x, &vec![200.0; x.len()], &p).unwrap();
    near(out2.s[i], 2.0 * out.s[i], 1e-12);
    assert!(out.s.iter().all(|s| *s >= 0.0 && *s <= 100.0));
}

#[test]
fn watson_fixed_point_and_iterative_refinement_are_explicit() {
    let x = (0..150).map(|i| 0.01 + i as f64 * 0.02).collect::<Vec<_>>();
    let p = WatsonParameters {
        g1: GaussianPeak {
            area: 5000.0,
            mean: 1.0,
            sd: 0.12,
        },
        g2: GaussianPeak {
            area: 2000.0,
            mean: 2.0,
            sd: 0.12,
        },
        shift1: -2.0,
        shift2: 2.0,
    };
    let curves = watson_model(&x, &vec![1.0; x.len()], &p).unwrap();
    // Analytic fixed point H = (G1+G2)/(1-CDF_difference), independently
    // derived from H=G1+G2+H*CDF_difference, no fake third Gaussian.
    let counts = (0..x.len())
        .map(|i| (curves.g1[i] + curves.g2[i]) / (1.0 - curves.s[i]))
        .collect::<Vec<_>>();
    let options = WatsonOptions {
        estimate_tail_shifts: false,
        ..Default::default()
    };
    let fixed = fit_watson(&x, &counts, &p, &options).unwrap();
    assert!(fixed.converged);
    assert!(fixed.rms < 1e-8);
    let initial = WatsonParameters {
        g1: GaussianPeak {
            area: 4700.0,
            mean: 0.98,
            sd: 0.13,
        },
        g2: GaussianPeak {
            area: 2200.0,
            mean: 2.02,
            sd: 0.13,
        },
        ..p
    };
    let initial_curves = watson_model(&x, &counts, &initial).unwrap();
    let initial_error = initial_curves
        .total
        .iter()
        .zip(&counts)
        .map(|(a, b)| (a - b).powi(2))
        .sum::<f64>();
    let fitted = fit_watson(&x, &counts, &initial, &options).unwrap();
    assert!(fitted.rms.powi(2) * (x.len() as f64) < initial_error * 0.1);
    assert!(fitted.parameters.g1.mean > 0.9 && fitted.parameters.g1.mean < 1.1);
    let short = fit_watson(
        &x,
        &counts,
        &initial,
        &WatsonOptions {
            max_iterations: 1,
            ..options
        },
    )
    .unwrap();
    assert!(!short.converged);
}

fn histogram_from_model(x: &[f64], model: &ProliferationModel) -> Vec<f64> {
    let components = proliferation_model(x, model).unwrap();
    (0..x.len())
        .map(|i| components.iter().map(|c| c[i] * 0.01).sum())
        .collect()
}
#[test]
fn standard_proliferation_fit_recovers_log_spacing_shared_width_and_areas() {
    let x = (0..220)
        .map(|i| 2.205 + i as f64 * 0.01)
        .collect::<Vec<_>>();
    let truth = ProliferationModel::Standard {
        areas: vec![10000.0, 20000.0, 15000.0, 5000.0],
        parent_mean: 4.0,
        spacing: 2_f64.log10(),
        sigma: 0.06,
    };
    let counts = histogram_from_model(&x, &truth);
    let initial = ProliferationModel::Standard {
        areas: vec![12000.0, 18000.0, 14000.0, 6000.0],
        parent_mean: 3.97,
        spacing: 0.30,
        sigma: 0.08,
    };
    let out =
        fit_proliferation(&x, &counts, &initial, &ProliferationFitOptions::default()).unwrap();
    assert!(out.converged, "{:?}", out);
    assert!(out.rms < 0.01);
    match out.model {
        ProliferationModel::Standard {
            areas,
            parent_mean,
            spacing,
            sigma,
        } => {
            near(parent_mean, 4.0, 1e-5);
            near(spacing, 2_f64.log10(), 1e-5);
            near(sigma, 0.06, 1e-5);
            near(areas[1], 20000.0, 1.0)
        }
        _ => panic!("wrong model"),
    }
    assert!(out.indices.frequency_divided.unwrap() > 0.5);
}

#[test]
fn floating_proliferation_means_remain_ordered_and_share_sigma() {
    let x = (0..220)
        .map(|i| 2.205 + i as f64 * 0.01)
        .collect::<Vec<_>>();
    let truth = ProliferationModel::Floating {
        areas: vec![10000.0, 20000.0, 15000.0, 5000.0],
        means: vec![4.0, 3.65, 3.4, 3.02],
        sigma: 0.06,
    };
    let counts = histogram_from_model(&x, &truth);
    let initial = ProliferationModel::Floating {
        areas: vec![12000.0, 18000.0, 14000.0, 6000.0],
        means: vec![3.98, 3.67, 3.38, 3.04],
        sigma: 0.08,
    };
    let out =
        fit_proliferation(&x, &counts, &initial, &ProliferationFitOptions::default()).unwrap();
    assert!(out.converged);
    assert!(out.rms < 0.01);
    match out.model {
        ProliferationModel::Floating { means, sigma, .. } => {
            for (got, expected) in means.iter().zip([4.0, 3.65, 3.4, 3.02]) {
                near(*got, expected, 1e-5);
            }
            near(sigma, 0.06, 1e-5);
        }
        _ => panic!("wrong model"),
    }
    let bad = ProliferationModel::Floating {
        areas: vec![1.0, 1.0],
        means: vec![1.0, 2.0],
        sigma: 0.1,
    };
    assert!(proliferation_model(&x, &bad).is_err());
    let short = fit_proliferation(
        &x,
        &counts,
        &initial,
        &ProliferationFitOptions {
            max_iterations: 1,
            ..Default::default()
        },
    )
    .unwrap();
    assert!(!short.converged);
}
