use flow_core::advanced::*;
fn near(a: f64, b: f64, tolerance: f64) {
    assert!((a - b).abs() < tolerance, "{a} versus {b}");
}

#[test]
fn proliferation_uses_precursor_weighting_and_explicit_undefined_ratios() {
    let p = proliferation_indices(&[100.0, 200.0, 400.0]).unwrap();
    near(p.precursor_cells, 300.0, 1e-10);
    near(p.observed_cells, 700.0, 1e-10);
    near(p.frequency_divided.unwrap(), 2.0 / 3.0, 1e-10);
    near(p.division_index.unwrap(), 1.0, 1e-10);
    near(p.proliferation_index.unwrap(), 1.5, 1e-10);
    near(p.expansion_index.unwrap(), 7.0 / 3.0, 1e-10);
    near(p.replication_index.unwrap(), 3.0, 1e-10);
    assert_eq!(
        proliferation_indices(&[100.0, 0.0])
            .unwrap()
            .proliferation_index,
        None
    );
    assert_eq!(proliferation_indices(&[0.0]).unwrap().division_index, None);
    assert!(proliferation_indices(&[-1.0]).is_err());
}

#[test]
fn histograms_keep_upper_boundary_and_density_conserves_mass() {
    let h = histogram(&[0.0, 0.5, 1.0, 2.0, f32::NAN], 2, 0.0, 1.0).unwrap();
    assert_eq!(h.counts, vec![1, 2]);
    assert_eq!(h.included, 3);
    assert_eq!(h.excluded, 2);
    for bandwidth in [0.0, 1.5, 10.0] {
        let density = density_2d(
            &[0.0, 0.5, 1.0, 2.0],
            &[0.0, 0.5, 1.0, 0.5],
            16,
            [0.0, 1.0],
            [0.0, 1.0],
            bandwidth,
        )
        .unwrap();
        assert_eq!(density.included, 3);
        near(density.density.iter().sum(), 1.0, 1e-12);
        assert!(density.density.iter().all(|v| *v >= 0.0 && v.is_finite()));
    }
    assert!(histogram(&[], 0, 0.0, 1.0).is_err());
    assert!(density_2d(&[1.0], &[], 4, [0.0, 1.0], [0.0, 1.0], 1.0).is_err());
}

#[test]
fn contour_interpolates_edges_and_handles_saddles() {
    let mut grid = DensityGrid {
        bins: 2,
        x_range: [0.0, 2.0],
        y_range: [0.0, 2.0],
        density: vec![1.0, 0.0, 0.0, 0.0],
        included: 1,
        excluded: 0,
    };
    let lines = contour_segments(&grid, 0.5).unwrap();
    assert_eq!(lines.len(), 1);
    assert!(lines[0].contains(&[1.0, 0.5]));
    assert!(lines[0].contains(&[0.5, 1.0]));
    grid.density = vec![1.0, 0.0, 0.0, 1.0];
    assert_eq!(contour_segments(&grid, 0.5).unwrap().len(), 2);
    grid.density = vec![1.0];
    assert!(contour_segments(&grid, 0.5).is_err());
}

fn truth() -> DjfParameters {
    DjfParameters {
        g1_area: 55000.0,
        g2_area: 20000.0,
        s_area: 25000.0,
        g1_mean: 1.0,
        g2_mean: 2.0,
        g1_sd: 0.07,
        g2_sd: 0.11,
        s_shape: [1.0, 1.0, 1.0],
    }
}
#[test]
fn djf_model_has_a_real_s_phase_and_preserves_component_area() {
    let x = (0..1500)
        .map(|i| (i as f64 + 0.5) * 0.002)
        .collect::<Vec<_>>();
    let p = truth();
    let density = djf_model(&x, &p).unwrap();
    near(density.iter().sum::<f64>() * 0.002, 100000.0, 0.01);
    let s_only = DjfParameters {
        g1_area: 0.0,
        g2_area: 0.0,
        ..p.clone()
    };
    let y = djf_model(&[1.5], &s_only).unwrap()[0];
    assert!(y > 15000.0);
    let mut invalid = p;
    invalid.s_shape = [0.0; 3];
    assert!(djf_model(&x, &invalid).is_err());
}

#[test]
fn bounded_djf_fit_recovers_synthetic_parameters_and_reports_failure() {
    let x = (0..150)
        .map(|i| (i as f64 + 0.5) * 0.02)
        .collect::<Vec<_>>();
    let truth = truth();
    let counts = djf_model(&x, &truth)
        .unwrap()
        .iter()
        .map(|v| v * 0.02)
        .collect::<Vec<_>>();
    let initial = DjfParameters {
        g1_area: 50000.0,
        g2_area: 25000.0,
        s_area: 22000.0,
        g1_mean: 0.94,
        g2_mean: 2.06,
        g1_sd: 0.09,
        g2_sd: 0.13,
        ..truth.clone()
    };
    let bounds = DjfBounds {
        lower: [0.0, 0.0, 0.0, 0.8, 1.7, 0.02, 0.02],
        upper: [150000.0, 150000.0, 150000.0, 1.2, 2.3, 0.2, 0.3],
    };
    let result = fit_djf(&x, &counts, &initial, &bounds, &DjfFitOptions::default()).unwrap();
    assert!(result.converged, "{:?}", result);
    assert!(result.rms < 0.01, "{}", result.rms);
    near(result.parameters.g1_mean, truth.g1_mean, 1e-4);
    near(result.parameters.g2_mean, truth.g2_mean, 1e-4);
    near(result.parameters.g1_area, truth.g1_area, 1.0);
    near(result.parameters.s_area, truth.s_area, 1.0);
    let short = fit_djf(
        &x,
        &counts,
        &initial,
        &bounds,
        &DjfFitOptions {
            max_iterations: 1,
            ..Default::default()
        },
    )
    .unwrap();
    assert!(!short.converged);
    assert!(short
        .warnings
        .iter()
        .any(|s| s.contains("did not converge")));
    assert!(fit_djf(
        &x,
        &vec![0.0; x.len()],
        &initial,
        &bounds,
        &DjfFitOptions::default()
    )
    .is_err());
}
