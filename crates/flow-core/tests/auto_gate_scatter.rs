use flow_core::{auto_gate_scatter::propose_scatter, gates::Shape};

struct Random(u64);
impl Random {
    fn uniform(&mut self) -> f64 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        ((self.0 >> 11) as f64 + 0.5) / (1u64 << 53) as f64
    }
    fn gaussian(&mut self) -> [f64; 2] {
        let r = (-2. * self.uniform().ln()).sqrt();
        let t = std::f64::consts::TAU * self.uniform();
        [r * t.cos(), r * t.sin()]
    }
}
fn gaussian(n: usize, centre: [f64; 2], sd: [f64; 2], seed: u64) -> (Vec<f32>, Vec<f32>) {
    let mut r = Random(seed);
    let mut x = Vec::with_capacity(n);
    let mut y = Vec::with_capacity(n);
    for _ in 0..n {
        let z = r.gaussian();
        x.push((centre[0] + sd[0] * z[0]) as f32);
        y.push((centre[1] + sd[1] * z[1]) as f32);
    }
    (x, y)
}
#[test]
fn gaussian_proposal_is_raw_adaptive_twice_and_counts_full_membership() {
    let (x, y) = gaussian(12000, [40000., 60000.], [3000., 6000.], 39);
    let p = propose_scatter(&x, &y, 100000., 100000.).unwrap();
    assert_eq!(p.input_events, 12000);
    assert_eq!(p.finite_events, 12000);
    assert_eq!(p.passes.len(), 2);
    assert!((3..=8).contains(&p.raw_vertices.len()));
    assert!(
        (8000..11900).contains(&p.included_events),
        "{}",
        p.included_events
    );
    let shape = Shape::Polygon {
        vertices: p.raw_vertices.clone(),
    };
    assert!(shape.contains(40000., 60000.));
    assert!(!shape.contains(80000., 60000.));
    assert_eq!(
        p.included_events,
        x.iter()
            .zip(&y)
            .filter(|(a, b)| shape.contains(**a as f64, **b as f64))
            .count()
    );
    for pass in &p.passes {
        assert_eq!(pass.grid_size, 256);
        assert_eq!(pass.grid_events, 12000);
        assert!((0.1..0.12).contains(&pass.lower_mass_fraction));
        assert!(pass.density_levels > 1);
        assert!(pass.bandwidth_radius_min < pass.bandwidth_radius_max);
        assert!(pass.selected_mass_fraction > 0.75);
    }
    assert!(p.warnings.iter().any(|s| s.contains("unverified")));
    assert!(serde_json::to_string(&p).unwrap().contains("raw_vertices"));
}
#[test]
fn separated_modes_choose_density_mass_not_highest_narrow_peak() {
    // Minority peak is narrower/higher; the component mass still selects the majority.
    let (mut x, mut y) = gaussian(15000, [30000., 35000.], [4000., 4000.], 97);
    let (a, b) = gaussian(3500, [78000., 78000.], [800., 800.], 77);
    x.extend(a);
    y.extend(b);
    let p = propose_scatter(&x, &y, 100000., 100000.).unwrap();
    let shape = Shape::Polygon {
        vertices: p.raw_vertices.clone(),
    };
    assert!(p.passes[0].contour_components >= 2);
    assert!(shape.contains(30000., 35000.));
    assert!(!shape.contains(78000., 78000.));
    assert!(p.included_events > 10000 && p.included_events < 16000);
    assert!(
        p.passes[1].grid_events < p.input_events,
        "second pass reuses every event but confines grid bounds"
    );
}
#[test]
fn boundary_reflection_open_closure_and_nonfinite_exclusion_are_explicit() {
    let (mut x, mut y) = gaussian(10000, [1800., 5000.], [1400., 800.], 125);
    x.extend([f32::NAN, 5., f32::INFINITY]);
    y.extend([3., f32::NEG_INFINITY, 4.]);
    let p = propose_scatter(&x, &y, 10000., 10000.).unwrap();
    assert_eq!(p.finite_events, 10000);
    assert_eq!(p.input_events, 10003);
    assert!(p.passes.iter().any(|p| !p.closed));
    assert!(p.warnings.iter().any(|w| w.contains("straight segment")));
    assert!(p.warnings.iter().any(|w| w.contains("3 nonfinite")));
    assert!(p.raw_vertices.iter().flatten().all(|v| v.is_finite()));
    assert!(p.bounds[0] >= 1. && p.bounds[1] <= 10000.);
}
#[test]
fn invalid_sparse_flat_and_out_of_range_data_return_errors() {
    assert!(propose_scatter(&[1.; 10], &[1.; 10], 100., 100.).is_err());
    assert!(propose_scatter(&[1.; 12], &[1.; 11], 100., 100.).is_err());
    assert!(propose_scatter(&[30.; 100], &[40.; 100], 100., 100.).is_err());
    assert!(propose_scatter(&[f32::NAN; 100], &[40.; 100], 100., 100.).is_err());
    let (x, y) = gaussian(1000, [4000., 5000.], [100., 100.], 345);
    assert!(propose_scatter(&x, &y, 100., 100.).is_err());
    assert!(propose_scatter(&x, &y, f64::INFINITY, 10000.).is_err());
}
#[test]
fn full_event_grid_is_order_invariant_without_subsampling() {
    let (mut x, mut y) = gaussian(120000, [40000., 60000.], [4000., 5000.], 456);
    let p = propose_scatter(&x, &y, 100000., 100000.).unwrap();
    x.reverse();
    y.reverse();
    let q = propose_scatter(&x, &y, 100000., 100000.).unwrap();
    assert_eq!(p.raw_vertices, q.raw_vertices);
    assert_eq!(p.included_events, q.included_events);
    assert_eq!(p.passes[0].grid_events, 120000);
    assert_eq!(q.passes[1].grid_events, 120000);
}

#[test]
fn uniform_flat_density_does_not_invent_a_control_population() {
    let mut x = Vec::new();
    let mut y = Vec::new();
    for yy in 1..=256 {
        for xx in 1..=256 {
            x.push(xx as f32);
            y.push(yy as f32);
        }
    }
    assert!(propose_scatter(&x, &y, 256., 256.).is_err());
}
