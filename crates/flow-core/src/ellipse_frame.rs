//! Persistent endpoint identity for display-space ellipses.
//!
//! The frame uses a 256 by 256 canvas with downward-positive Y. Bounds are
//! `[xmin, xmax, ymin, ymax]` in transformed data coordinates. This is an
//! independent continuous-geometry implementation, not Windows GDI membership.
//! Affine conversions retain covariance, including nearly circular ellipses;
//! the source application's `1e-6` near-circle approximation is not reproduced.
use crate::{gates::Shape, numerics::Transform};
use serde::{Deserialize, Serialize};

const CANVAS: f64 = 256.0;
type EllipseParts = ([f64; 2], [f64; 2], [f64; 2]);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EllipseFrame {
    pub start: [f64; 2],
    pub end: [f64; 2],
    /// Perpendicular diameter divided by the stored endpoint diameter.
    /// Imported frames can have a ratio greater than one.
    pub ratio: f64,
    pub bounds: [f64; 4],
}

fn spans(bounds: [f64; 4]) -> Result<[f64; 2], String> {
    let spans = [bounds[1] - bounds[0], bounds[3] - bounds[2]];
    if bounds.iter().all(|v| v.is_finite()) && spans.iter().all(|v| v.is_finite() && *v > 0.0) {
        Ok(spans)
    } else {
        Err("ellipse frame requires finite, increasing view bounds".into())
    }
}

/// Orthogonal principal semiaxes of a two-column ellipse matrix. Normalize
/// before forming the covariance so finite large radii need not be squared.
/// Recover the smaller radius through the determinant, avoiding cancellation
/// in subtraction of almost equal eigenvalues for very eccentric ellipses.
fn principal(u: [f64; 2], v: [f64; 2]) -> Result<([f64; 2], f64), String> {
    let scale = u
        .iter()
        .chain(v.iter())
        .fold(0.0_f64, |s, x| s.max(x.abs()));
    if !scale.is_finite() || scale == 0.0 || !u.iter().chain(v.iter()).all(|x| x.is_finite()) {
        return Err("ellipse frame has degenerate or unrepresentable semiaxes".into());
    }
    let a = [u[0] / scale, u[1] / scale];
    let b = [v[0] / scale, v[1] / scale];
    let xx = a[0] * a[0] + b[0] * b[0];
    let yy = a[1] * a[1] + b[1] * b[1];
    let xy = a[0] * a[1] + b[0] * b[1];
    let discriminant = (xx - yy).hypot(2.0 * xy);
    let major = ((xx + yy + discriminant) * 0.5).sqrt();
    let minor = a[0].mul_add(b[1], -a[1] * b[0]).abs() / major;
    let ratio = minor / major;
    let radius = major * scale;
    if !radius.is_finite() || radius <= 0.0 || !ratio.is_finite() || ratio <= 0.0 {
        return Err("ellipse frame has degenerate or unrepresentable semiaxes".into());
    }
    let direction = if discriminant <= 8.0 * f64::EPSILON * (xx + yy) {
        // Exact circles have no preferred eigenvector. Their saved endpoint
        // direction is nevertheless observable during a later nonlinear edit.
        let length = a[0].hypot(a[1]);
        [a[0] / length, a[1] / length]
    } else {
        let angle = 0.5 * (2.0 * xy).atan2(xx - yy);
        let (sin, cos) = angle.sin_cos();
        // Noncircular affine conversion retains the original endpoints' X
        // ordering, including imported frames whose stored diameter is minor.
        // If X has no ordering, choose the downward-pointing principal axis.
        let sign = if a[0] != 0.0 && cos != 0.0 {
            if cos.is_sign_negative() == a[0].is_sign_negative() {
                1.0
            } else {
                -1.0
            }
        } else if sin < 0.0 {
            -1.0
        } else {
            1.0
        };
        [sign * cos, sign * sin]
    };
    Ok(([radius * direction[0], radius * direction[1]], ratio))
}

fn shape_parts(shape: &Shape) -> Result<EllipseParts, String> {
    shape.validate()?;
    let Shape::Ellipse {
        cx,
        cy,
        rx,
        ry,
        angle,
    } = *shape
    else {
        return Err("ellipse frame can only describe an ellipse gate".into());
    };
    let (sin, cos) = angle.sin_cos();
    Ok(([cx, cy], [rx * cos, rx * sin], [-ry * sin, ry * cos]))
}

impl EllipseFrame {
    fn parts(&self) -> Result<EllipseParts, String> {
        spans(self.bounds)?;
        if !self
            .start
            .iter()
            .chain(self.end.iter())
            .all(|v| v.is_finite())
            || !self.ratio.is_finite()
            || self.ratio <= 0.0
        {
            return Err(
                "ellipse frame endpoints and ratio must be finite and nondegenerate".into(),
            );
        }
        let center = [
            self.start[0] * 0.5 + self.end[0] * 0.5,
            self.start[1] * 0.5 + self.end[1] * 0.5,
        ];
        let u = [
            self.end[0] * 0.5 - self.start[0] * 0.5,
            self.end[1] * 0.5 - self.start[1] * 0.5,
        ];
        let v = [-u[1] * self.ratio, u[0] * self.ratio];
        if u[0].hypot(u[1]) == 0.0 || !v.iter().all(|x| x.is_finite()) {
            return Err(
                "ellipse frame endpoints coincide or perpendicular radius overflowed".into(),
            );
        }
        Ok((center, u, v))
    }

    fn from_parts(
        center: [f64; 2],
        u: [f64; 2],
        v: [f64; 2],
        bounds: [f64; 4],
    ) -> Result<Self, String> {
        let (axis, ratio) = principal(u, v)?;
        let frame = Self {
            start: [center[0] - axis[0], center[1] - axis[1]],
            end: [center[0] + axis[0], center[1] + axis[1]],
            ratio,
            bounds,
        };
        frame.parts()?;
        Ok(frame)
    }

    pub fn from_shape(shape: &Shape, bounds: [f64; 4]) -> Result<Self, String> {
        let span = spans(bounds)?;
        let (center, u, v) = shape_parts(shape)?;
        let to_vector = |p: [f64; 2]| [p[0] / span[0] * CANVAS, -p[1] / span[1] * CANVAS];
        let center = [
            (center[0] - bounds[0]) / span[0] * CANVAS,
            (bounds[3] - center[1]) / span[1] * CANVAS,
        ];
        Self::from_parts(center, to_vector(u), to_vector(v), bounds)
    }

    pub fn shape(&self) -> Result<Shape, String> {
        let span = spans(self.bounds)?;
        let (center, u, v) = self.parts()?;
        let to_vector = |p: [f64; 2]| [p[0] / CANVAS * span[0], -p[1] / CANVAS * span[1]];
        let (axis, ratio) = principal(to_vector(u), to_vector(v))?;
        let radius = axis[0].hypot(axis[1]);
        let shape = Shape::Ellipse {
            cx: center[0] / CANVAS * span[0] + self.bounds[0],
            cy: self.bounds[3] - center[1] / CANVAS * span[1],
            rx: radius,
            ry: radius * ratio,
            angle: axis[1].atan2(axis[0]),
        };
        shape.validate()?;
        Ok(shape)
    }

    /// Compare geometry rather than the arbitrary order/sign of principal axes.
    pub fn validate_against(&self, shape: &Shape) -> Result<(), String> {
        shape.validate()?;
        let Shape::Ellipse {
            cx,
            cy,
            rx,
            ry,
            angle,
        } = *shape
        else {
            return Err("ellipse frame can only describe an ellipse gate".into());
        };
        let (other, a, b) = shape_parts(&self.shape()?)?;
        let (sin, cos) = angle.sin_cos();
        // Whiten against each declared semiaxis. Normalizing only by the
        // largest radius would hide arbitrary corruption of a narrow ellipse.
        let whiten = |p: [f64; 2]| {
            let scale = p[0].abs().max(p[1].abs());
            if scale == 0.0 {
                return [0.0, 0.0];
            }
            let q = [p[0] / scale, p[1] / scale];
            [
                cos.mul_add(q[0], sin * q[1]) * (scale / rx),
                (-sin).mul_add(q[0], cos * q[1]) * (scale / ry),
            ]
        };
        let p = whiten(a);
        let q = whiten(b);
        let covariance = [
            p[0] * p[0] + q[0] * q[0],
            p[0] * p[1] + q[0] * q[1],
            p[1] * p[1] + q[1] * q[1],
        ];
        // Trigonometric projection roundoff grows with the condition number.
        // Cap its allowance so an unresolvable frame rejects rather than
        // accepting large geometric disagreement.
        let tolerance = 1e-8 + (128.0 * f64::EPSILON * (rx / ry).max(ry / rx)).min(1e-5);
        let same_covariance = covariance
            .iter()
            .zip([1.0, 0.0, 1.0])
            .all(|(x, y)| (*x - y).abs() <= tolerance);
        let displacement = whiten([other[0] - cx, other[1] - cy]);
        let rounding = [
            8.0 * f64::EPSILON * cx.abs().max(other[0].abs()),
            8.0 * f64::EPSILON * cy.abs().max(other[1].abs()),
        ];
        let center_allowance = [
            (cos.abs() * rounding[0] + sin.abs() * rounding[1]) / rx,
            (sin.abs() * rounding[0] + cos.abs() * rounding[1]) / ry,
        ];
        let same_center = displacement
            .iter()
            .zip(center_allowance)
            .all(|(v, allowance)| v.abs() <= tolerance + allowance);
        if same_center && same_covariance {
            Ok(())
        } else {
            Err("ellipse frame is inconsistent with its gate geometry".into())
        }
    }

    /// Re-express the same continuous ellipse in another viewport. No raw data
    /// roundtrip is performed for a range-only edit.
    pub fn rebase(&self, newbounds: [f64; 4]) -> Result<Self, String> {
        let oldspan = spans(self.bounds)?;
        let span = spans(newbounds)?;
        let (center, u, v) = self.parts()?;
        if self.bounds == newbounds {
            return Ok(self.clone());
        }
        let to_vector =
            |p: [f64; 2]| [p[0] * (oldspan[0] / span[0]), p[1] * (oldspan[1] / span[1])];
        let center = [
            (center[0] / CANVAS * oldspan[0] + (self.bounds[0] - newbounds[0])) / span[0] * CANVAS,
            (center[1] / CANVAS * oldspan[1] + (newbounds[3] - self.bounds[3])) / span[1] * CANVAS,
        ];
        Self::from_parts(center, to_vector(u), to_vector(v), newbounds)
    }

    /// Move without reconstructing the hidden diameter orientation of a circle.
    pub fn translated(&self, dx: f64, dy: f64) -> Result<Self, String> {
        let span = spans(self.bounds)?;
        if dx == 0.0 && dy == 0.0 {
            return Ok(self.clone());
        }
        let delta = [dx / span[0] * CANVAS, -dy / span[1] * CANVAS];
        let mut frame = self.clone();
        for point in [&mut frame.start, &mut frame.end] {
            point[0] += delta[0];
            point[1] += delta[1];
        }
        frame.shape()?;
        Ok(frame)
    }

    /// Map the stored diameter through raw values and retain its ratio. When
    /// either transform changes, both components follow the PointF roundtrip:
    /// inverse, cast raw to f32, forward, cast canonical coordinate to f32.
    /// Invalid outputs retain the corresponding old canonical component.
    #[allow(clippy::too_many_arguments)]
    pub fn remap(
        &self,
        old_x: &Transform,
        old_y: &Transform,
        new_x: &Transform,
        new_y: &Transform,
        newbounds: [f64; 4],
        change_x: bool,
        change_y: bool,
    ) -> Result<Self, String> {
        self.parts()?;
        let oldspan = spans(self.bounds)?;
        let span = spans(newbounds)?;
        for transform in [old_x, old_y, new_x, new_y] {
            transform.validate()?;
        }
        if !change_x && !change_y {
            return self.rebase(newbounds);
        }
        let coordinate = |value: f64, axis: usize, old: &Transform, new: &Transform| {
            let transformed = if axis == 0 {
                value / CANVAS * oldspan[0] + self.bounds[0]
            } else {
                self.bounds[3] - value / CANVAS * oldspan[1]
            };
            let result = old
                .inverse(transformed)
                .and_then(|raw| {
                    let raw = (raw as f32) as f64;
                    if matches!(new, Transform::Log10) && raw <= 0.0 {
                        Ok(-(i32::MAX as f64).log10())
                    } else {
                        new.forward(raw)
                    }
                })
                .map(|transformed| {
                    let value = if axis == 0 {
                        (transformed - newbounds[0]) / span[0] * CANVAS
                    } else {
                        (newbounds[3] - transformed) / span[1] * CANVAS
                    };
                    (value as f32) as f64
                });
            result.ok().filter(|v| v.is_finite()).unwrap_or(value)
        };
        let map = |p: [f64; 2]| {
            [
                coordinate(p[0], 0, old_x, new_x),
                coordinate(p[1], 1, old_y, new_y),
            ]
        };
        let result = Self {
            start: map(self.start),
            end: map(self.end),
            ratio: self.ratio,
            bounds: newbounds,
        };
        result.shape()?;
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: f64, b: f64) {
        assert!(
            (a - b).abs() <= 1e-10 * a.abs().max(b.abs()).max(1.0),
            "{a} != {b}"
        );
    }
    fn ellipse(cx: f64, cy: f64, rx: f64, ry: f64, angle: f64) -> Shape {
        Shape::Ellipse {
            cx,
            cy,
            rx,
            ry,
            angle,
        }
    }

    #[test]
    fn diagonal_affine_has_hand_calculated_center_and_radii() {
        let frame = EllipseFrame::from_shape(&ellipse(30., 70., 20., 5., 0.), [0., 100., 0., 100.])
            .unwrap();
        close(frame.start[0], 25.6);
        close(frame.end[0], 128.);
        close(frame.start[1], 76.8);
        close(frame.end[1], 76.8);
        close(frame.ratio, 0.25);
        let rebased = frame.rebase([-100., 100., 0., 50.]).unwrap();
        close(rebased.start[0], 140.8);
        close(rebased.end[0], 192.);
        close(rebased.start[1], -102.4);
        close(rebased.end[1], -102.4);
        close(rebased.ratio, 1.);
        rebased
            .validate_against(&ellipse(30., 70., 20., 5., 0.))
            .unwrap();
    }

    #[test]
    fn rotated_affine_preserves_independently_sampled_boundary() {
        let original = ellipse(-4., 11., 8., 3., 0.7);
        let frame = EllipseFrame::from_shape(&original, [-100., 100., -20., 60.]).unwrap();
        let moved = frame.rebase([-5., 7., -100., 200.]).unwrap();
        moved.validate_against(&original).unwrap();
        let Shape::Ellipse {
            cx,
            cy,
            rx,
            ry,
            angle,
        } = moved.shape().unwrap()
        else {
            panic!()
        };
        for i in 0..97 {
            let t = i as f64 * std::f64::consts::TAU / 97.;
            let x = -4. + 8. * t.cos() * 0.7_f64.cos() - 3. * t.sin() * 0.7_f64.sin();
            let y = 11. + 8. * t.cos() * 0.7_f64.sin() + 3. * t.sin() * 0.7_f64.cos();
            let dx = x - cx;
            let dy = y - cy;
            close(
                ((dx * angle.cos() + dy * angle.sin()) / rx).powi(2)
                    + ((-dx * angle.sin() + dy * angle.cos()) / ry).powi(2),
                1.,
            );
        }
    }

    #[test]
    fn circle_keeps_endpoint_direction_through_isotropic_rebase() {
        let frame = EllipseFrame {
            start: [20., 30.],
            end: [80., 110.],
            ratio: 1.,
            bounds: [0., 256., 0., 256.],
        };
        let moved = frame.rebase([0., 512., 0., 512.]).unwrap();
        for (a, b) in moved
            .start
            .into_iter()
            .chain(moved.end)
            .zip([10., 143., 40., 183.])
        {
            close(a, b);
        }
        close(moved.ratio, 1.);
        moved.validate_against(&frame.shape().unwrap()).unwrap();
    }

    #[test]
    fn noncircular_affine_keeps_negative_x_endpoint_order() {
        // The stored diameter is minor. Dot-product alignment would reverse
        // X ordering after this anisotropic viewport change.
        let frame = EllipseFrame {
            start: [101., 90.],
            end: [99., 110.],
            ratio: 3.,
            bounds: [0., 256., 0., 256.],
        };
        let rebased = frame.rebase([0., 512., 0., 256.]).unwrap();
        assert!(rebased.end[0] < rebased.start[0]);
        assert!(rebased.end[1] < rebased.start[1]);
        rebased.validate_against(&frame.shape().unwrap()).unwrap();

        let original = ellipse(30., 70., 20., 5., 2.4);
        let created = EllipseFrame::from_shape(&original, [0., 100., 0., 100.]).unwrap();
        assert!(created.end[0] < created.start[0]);
        let moved = created.rebase([-100., 200., 0., 80.]).unwrap();
        assert!(moved.end[0] < moved.start[0]);
        moved.validate_against(&original).unwrap();
    }

    #[test]
    fn asymmetric_nonlinear_mapping_retains_diameter_ratio_not_data_radii() {
        let frame = EllipseFrame {
            start: [0., 64.],
            end: [256., 192.],
            ratio: 0.4,
            bounds: [10., 1000., 0., 400.],
        };
        let mapped = frame
            .remap(
                &Transform::Linear,
                &Transform::Linear,
                &Transform::Log10,
                &Transform::Asinh { cofactor: 10. },
                [0., 4., 0., 5.],
                true,
                true,
            )
            .unwrap();
        assert_eq!(mapped.start[0], 64.);
        assert_eq!(mapped.end[0], 192.);
        assert_eq!(
            mapped.start[1],
            (((5. - 30.0_f64.asinh()) / 5. * 256.) as f32) as f64
        );
        assert_eq!(
            mapped.end[1],
            (((5. - 10.0_f64.asinh()) / 5. * 256.) as f32) as f64
        );
        assert_eq!(mapped.ratio, 0.4);
    }

    #[test]
    fn nonpositive_log_uses_finite_sentinel() {
        let frame = EllipseFrame {
            start: [0., 80.],
            end: [256., 160.],
            ratio: 0.5,
            bounds: [-10., 100., 0., 256.],
        };
        let mapped = frame
            .remap(
                &Transform::Linear,
                &Transform::Linear,
                &Transform::Log10,
                &Transform::Linear,
                [-10., 3., 0., 256.],
                true,
                false,
            )
            .unwrap();
        assert_eq!(
            mapped.start[0],
            (((10. - 2147483647.0_f64.log10()) / 13. * 256.) as f32) as f64
        );
        assert_eq!(mapped.start[1], 80.);
        assert_eq!(mapped.end[1], 160.);
    }

    #[test]
    fn failed_component_falls_back_without_discarding_valid_components() {
        let frame = EllipseFrame {
            start: [0., 0.],
            end: [256., 256.],
            ratio: 0.3,
            bounds: [0., 1000., 0., 256.],
        };
        let mapped = frame
            .remap(
                &Transform::Log10,
                &Transform::Linear,
                &Transform::Linear,
                &Transform::Linear,
                [0., 100., 0., 512.],
                true,
                false,
            )
            .unwrap();
        assert_eq!(mapped.start, [(2.56_f64 as f32) as f64, 128.]);
        assert_eq!(mapped.end, [256., 256.]);
    }

    #[test]
    fn raw_float_roundtrip_also_applies_to_unchanged_axis() {
        let frame = EllipseFrame {
            start: [30.123456789, 20.23456789],
            end: [200.123456789, 210.23456789],
            ratio: 0.5,
            bounds: [0., 256., 0., 256.],
        };
        let mapped = frame
            .remap(
                &Transform::Linear,
                &Transform::Linear,
                &Transform::Asinh { cofactor: 10. },
                &Transform::Linear,
                [0., 4., 0., 256.],
                true,
                false,
            )
            .unwrap();
        let expected_y = ((256. - ((256. - frame.start[1]) as f32) as f64) as f32) as f64;
        assert_eq!(mapped.start[1], expected_y);
        assert_ne!(mapped.start[1], frame.start[1]);
    }

    #[test]
    fn ratio_greater_than_one_is_valid_and_survives_nonlinear_mapping() {
        let frame = EllipseFrame {
            start: [50., 70.],
            end: [90., 90.],
            ratio: 2.,
            bounds: [0., 256., 0., 256.],
        };
        let shape = frame.shape().unwrap();
        frame.validate_against(&shape).unwrap();
        let mapped = frame
            .remap(
                &Transform::Linear,
                &Transform::Linear,
                &Transform::Log10,
                &Transform::Linear,
                [0., 3., 0., 256.],
                true,
                false,
            )
            .unwrap();
        assert_eq!(mapped.ratio, 2.);
    }

    #[test]
    fn scale_safe_large_geometry_and_small_geometry() {
        for scale in [1e-150, 1., 1e150] {
            let original = ellipse(0., 0., 4. * scale, scale, 0.3);
            let frame = EllipseFrame::from_shape(
                &original,
                [-10. * scale, 10. * scale, -20. * scale, 20. * scale],
            )
            .unwrap();
            frame.validate_against(&original).unwrap();
            assert!(frame
                .validate_against(&ellipse(0., 0., 8. * scale, scale, 0.3))
                .is_err());
        }
    }

    #[test]
    fn eccentric_minor_radius_and_center_tampering_are_rejected() {
        for angle in [0.0, 0.7, std::f64::consts::FRAC_PI_2] {
            let original = ellipse(0., 0., 1., 1e-6, angle);
            let frame = EllipseFrame::from_shape(&original, [-2., 2., -2., 2.]).unwrap();
            frame.validate_against(&original).unwrap();
            let mut corrupt = frame.clone();
            corrupt.ratio *= 1e-6;
            assert!(corrupt.validate_against(&original).is_err());
            // A shift small relative to the major radius can still cross the
            // whole narrow population. Validate center in the ellipse metric.
            let dx = -angle.sin() * 1e-6 / 4. * 256.;
            let dy = -angle.cos() * 1e-6 / 4. * 256.;
            corrupt = frame;
            corrupt.start[0] += dx;
            corrupt.end[0] += dx;
            corrupt.start[1] += dy;
            corrupt.end[1] += dy;
            assert!(corrupt.validate_against(&original).is_err());
        }
    }

    #[test]
    fn equivalent_swapped_axes_and_near_circle_validate() {
        let original = ellipse(10., 20., 3., 2., 0.4);
        let frame = EllipseFrame::from_shape(&original, [0., 50., 0., 80.]).unwrap();
        frame
            .validate_against(&ellipse(
                10.,
                20.,
                2.,
                3.,
                0.4 + std::f64::consts::FRAC_PI_2,
            ))
            .unwrap();
        let near_circle = ellipse(10., 20., 3., 3. * (1. - 5e-7), 0.8);
        let frame = EllipseFrame::from_shape(&near_circle, [0., 50., 0., 50.]).unwrap();
        frame
            .rebase([-10., 90., -30., 70.])
            .unwrap()
            .validate_against(&near_circle)
            .unwrap();
    }

    #[test]
    fn malformed_and_collapsing_frames_reject() {
        let frame = EllipseFrame {
            start: [0., 0.],
            end: [256., 256.],
            ratio: 0.5,
            bounds: [0., 256., 0., 256.],
        };
        let mut invalid = frame.clone();
        invalid.end = invalid.start;
        assert!(invalid.shape().is_err());
        invalid = frame.clone();
        invalid.ratio = 0.;
        assert!(invalid.shape().is_err());
        invalid = frame.clone();
        invalid.bounds[1] = 0.;
        assert!(invalid.shape().is_err());
        assert!(frame.rebase([0., f64::INFINITY, 0., 1.]).is_err());
        let collapsing = EllipseFrame {
            bounds: [-2., -1., -2., -1.],
            ..frame
        };
        assert!(collapsing
            .remap(
                &Transform::Linear,
                &Transform::Linear,
                &Transform::Log10,
                &Transform::Log10,
                [-10., 1., -10., 1.],
                true,
                true
            )
            .is_err());
    }
}
