use flow_core::contour::{contour, GRID_SIZE};

fn cloud(n: usize) -> Vec<[f64; 2]> {
    let mut state = 0x190b5aa76d503a9bu64;
    let mut uniform = || {
        state = state.wrapping_mul(6364136223846793005).wrapping_add(1);
        ((state >> 11) as f64 + 0.5) / (1u64 << 53) as f64
    };
    (0..n)
        .map(|i| {
            let radius = (-2. * uniform().ln()).sqrt();
            let angle = 2. * std::f64::consts::PI * uniform();
            let center = if i % 3 == 0 { 0.7 } else { 0.35 };
            [
                center + 0.06 * radius * angle.cos(),
                center + 0.09 * radius * angle.sin(),
            ]
        })
        .collect()
}

#[test]
fn all_intervals_produce_finite_ordered_levels_and_valid_paths() {
    let points = cloud(2000);
    for (percent, maximum) in [(2, 49), (5, 19), (10, 9)] {
        let result = contour(points.iter().copied(), [0., 1., 0., 1.], percent).unwrap();
        assert_eq!(result.grid_size, GRID_SIZE);
        assert_eq!(result.included + result.excluded, points.len());
        assert!(!result.levels.is_empty());
        assert!(result.levels.len() <= maximum);
        assert!(result.levels.windows(2).all(|p| p[0] < p[1]));
        assert!(!result.lines.is_empty());
        for line in result.lines {
            assert!(result.levels.contains(&line.level));
            assert!(line.points.len() >= if line.closed { 13 } else { 5 });
            assert!(line
                .points
                .iter()
                .flatten()
                .all(|v| v.is_finite() && (0. ..1.).contains(v)));
            assert_ne!(line.points.first(), line.points.last());
        }
        assert!(result.outliers.len() <= GRID_SIZE * GRID_SIZE);
    }
}

#[test]
fn contour_coordinates_follow_transformed_viewport_affine_changes() {
    let points = cloud(1000);
    let base = contour(points.iter().copied(), [0., 1., 0., 1.], 10).unwrap();
    let mapped = contour(
        points.iter().map(|p| [10. + 2. * p[0], -3. + 4. * p[1]]),
        [10., 12., -3., 1.],
        10,
    )
    .unwrap();
    assert_eq!(base.levels, mapped.levels);
    assert_eq!(base.lines.len(), mapped.lines.len());
    assert_eq!(
        (base.included, base.excluded),
        (mapped.included, mapped.excluded)
    );
    for (a, b) in base.lines.iter().zip(&mapped.lines) {
        assert_eq!((a.closed, a.level), (b.closed, b.level));
        assert_eq!(a.points.len(), b.points.len());
        for (p, q) in a.points.iter().zip(&b.points) {
            assert!((10. + 2. * p[0] - q[0]).abs() < 1e-12);
            assert!((-3. + 4. * p[1] - q[1]).abs() < 1e-12);
        }
    }
    for (p, q) in base.outliers.iter().zip(&mapped.outliers) {
        assert!((10. + 2. * p[0] - q[0]).abs() < 1e-12);
        assert!((-3. + 4. * p[1] - q[1]).abs() < 1e-12);
    }
}

#[test]
fn full_population_streams_without_preview_truncation_and_reports_bounded_geometry() {
    for count in [20_000, 50_000] {
        let points = cloud(count);
        let start = std::time::Instant::now();
        let result = contour(points, [0., 1., 0., 1.], 10).unwrap();
        eprintln!(
            "contour population={count} duration_ms={} levels={} lines={} vertices={}",
            start.elapsed().as_millis(),
            result.levels.len(),
            result.lines.len(),
            result.lines.iter().map(|l| l.points.len()).sum::<usize>()
        );
        assert_eq!(result.included + result.excluded, count);
        assert_eq!(result.levels.len(), 9);
        assert!(result.included > count * 99 / 100);
        assert!(!result.lines.is_empty());
        // At most one intersection per grid edge for each level.
        assert!(
            result.lines.iter().map(|l| l.points.len()).sum::<usize>()
                <= result.levels.len() * 2 * GRID_SIZE * (GRID_SIZE - 1)
        );
    }
}

#[test]
fn occupied_low_density_boundary_node_is_one_outlier_at_the_viewport_endpoint() {
    let population = std::iter::repeat_n([128. / 255., 128. / 255.], 1000)
        .chain(std::iter::repeat_n([1., 1.], 3));
    let result = contour(population, [0., 1., 0., 1.], 10).unwrap();
    assert_eq!(result.included, 1003);
    assert_eq!(result.outliers, vec![[1., 1.]]);
    assert!(result
        .lines
        .iter()
        .flat_map(|l| &l.points)
        .all(|p| p[0] < 1. && p[1] < 1.));
}
