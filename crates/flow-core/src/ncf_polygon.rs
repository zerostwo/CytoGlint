//! Empirical compatibility rule for imported NovoExpress 1.5.6 polygons.
//! Evaluated in transformed gate space. No viewport, event count, saved
//! statistics or sample identifiers enter the decision.
use serde::{Deserialize, Serialize};

#[cfg(test)]
mod transfer;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PolygonRule {
    #[serde(rename = "ncf_grid_v1")]
    NcfGridV1,
}

impl PolygonRule {
    // A missing key means continuous geometry. An explicit null, a typo or
    // a future rule must never change a grid gate into a continuous polygon.
    pub(crate) fn read(value: &serde_json::Value) -> Result<Self, String> {
        serde_json::from_value(value.clone()).map_err(|_| "Unsupported polygon rule".into())
    }

    pub(crate) fn prepare(self, shape: &crate::gates::Shape) -> Result<GridPolygon, String> {
        let crate::gates::Shape::Polygon { vertices } = shape else {
            return Err("NCF polygon rule requires a polygon".into());
        };
        match self {
            Self::NcfGridV1 => GridPolygon::prepare(vertices),
        }
    }
}

const SIDE: f64 = 256.0;
const MARGIN: f64 = 10.0;
const SUBPIXEL: i64 = 16;

// Ordered by increasing Cartesian y. Integer intersections avoid differences
// between native and Wasm on horizontal edges and exact raster ties.
struct Edge {
    x: i64,
    y: i64,
    top: i64,
    dx: i64,
    dy: i64,
}

pub(crate) struct GridPolygon {
    lo: [f64; 2],
    hi: [f64; 2],
    span: [f64; 2],
    coarse: Vec<Edge>,
    fine: Vec<Edge>,
}

impl GridPolygon {
    pub(crate) fn prepare(vertices: &[[f64; 2]]) -> Result<Self, String> {
        let mut lo = [f64::INFINITY; 2];
        let mut hi = [f64::NEG_INFINITY; 2];
        for point in vertices {
            for j in 0..2 {
                lo[j] = lo[j].min(point[j]);
                hi[j] = hi[j].max(point[j]);
            }
        }
        let span = [hi[0] - lo[0], hi[1] - lo[1]];
        if !span.iter().all(|s| s.is_finite() && *s > 0.0) {
            return Err("Invalid NCF polygon bounds".into());
        }
        let edges = |factor: f64| {
            let snap = |p: &[f64; 2]| -> [i64; 2] {
                std::array::from_fn(|j| {
                    ((p[j] - lo[j]) / span[j] * SIDE * factor * SUBPIXEL as f64).round() as i64
                })
            };
            vertices
                .iter()
                .zip(vertices.iter().cycle().skip(1))
                .filter_map(|(a, b)| {
                    let (a, b) = (snap(a), snap(b));
                    let ([x, y], [right, top]) = if a[1] < b[1] { (a, b) } else { (b, a) };
                    (top > y).then_some(Edge {
                        x,
                        y,
                        top,
                        dx: right - x,
                        dy: top - y,
                    })
                })
                .collect()
        };
        Ok(Self {
            lo,
            hi,
            span,
            coarse: edges(1.),
            fine: edges(10.),
        })
    }

    #[inline]
    pub(crate) fn contains(&self, x: f64, y: f64) -> bool {
        if !(self.lo[0] <= x && x <= self.hi[0] && self.lo[1] <= y && y <= self.hi[1]) {
            return false;
        }
        let u = (x - self.lo[0]) / self.span[0] * SIDE;
        let v = SIDE - (y - self.lo[1]) / self.span[1] * SIDE;
        // The refined bands are at screen left and top only. Both the
        // single-precision projection and the half-up event rounding matter.
        let (edges, factor) = if u <= MARGIN || v <= MARGIN {
            (&self.fine, 10.0_f32)
        } else {
            (&self.coarse, 1.0_f32)
        };
        let px = (u as f32 * factor).round() as i64 * SUBPIXEL;
        let py = ((SIDE as f32 * factor) as i64 - (v as f32 * factor).round() as i64) * SUBPIXEL;
        let mut inside = false;
        for e in edges {
            if e.y <= py && py < e.top && (px - e.x) * e.dy < (py - e.y) * e.dx {
                inside = !inside;
            }
        }
        inside
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gates::Shape;

    #[test]
    fn projection_is_gate_relative_and_boundary_ties_are_half_open() {
        // Left of the diagonal. Quantization rejects some interior points.
        let v = vec![[0., 0.], [256., 256.], [0., 256.]];
        let grid = GridPolygon::prepare(&v).unwrap();
        let shift: Vec<_> = v
            .iter()
            .map(|&[x, y]| [x * 10. - 80., y * 4. + 100.])
            .collect();
        let shifted = GridPolygon::prepare(&shift).unwrap();
        let continuous = Shape::Polygon { vertices: v };
        assert!(continuous.contains(80.1, 80.4));
        for (x, y, inside) in [
            (80.1, 80.4, false),
            (80.1, 80.6, true),
            (80.1, 80.5, false), // vertical screen coordinate rounds up
            (8.1, 8.4, true),
            (248.1, 248.4, true), // left and top refinement
            (10.1, 10.4, false),
            (245.1, 245.4, false),
            (-0.001, 18., false),
            (0., 18., true),
            (170., 256., false),
        ] {
            assert_eq!(grid.contains(x, y), inside, "{x}, {y}");
            assert_eq!(shifted.contains(x * 10. - 80., y * 4. + 100.), inside);
        }
        assert!(!grid.contains(f64::NAN, 80.));
        assert!(!grid.contains(1., f64::INFINITY));
        assert!(GridPolygon::prepare(&[[0., 0.]; 3]).is_err());
    }

    #[test]
    fn event_is_single_precision_before_fine_scaling() {
        let grid = GridPolygon::prepare(&[[0., 0.], [256., 256.], [0., 256.]]).unwrap();
        // Screen x rounds to 9.2 only with both single-precision steps.
        assert!(!grid.contains(9.149999567, 9.2));
        assert!(grid.contains(9.1499, 9.2));
    }
}
