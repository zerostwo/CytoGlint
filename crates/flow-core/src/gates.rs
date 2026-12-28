use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Shape {
    Quadrant {
        center: [f64; 2],
        rays: [[f64; 2]; 4],
        part: usize,
    },
    Rectangle {
        x_min: f64,
        x_max: f64,
        y_min: f64,
        y_max: f64,
    },
    Polygon {
        vertices: Vec<[f64; 2]>,
    },
    Ellipse {
        cx: f64,
        cy: f64,
        rx: f64,
        ry: f64,
        angle: f64,
    },
    Range {
        min: f64,
        max: f64,
    },
}
impl Shape {
    pub fn validate(&self) -> Result<(), String> {
        let valid = match self {
            Self::Quadrant { center, rays, part } => {
                crate::partition_gates::valid(*center, *rays, *part)
            }
            Self::Rectangle {
                x_min,
                x_max,
                y_min,
                y_max,
            } => {
                [x_min, x_max, y_min, y_max].iter().all(|v| v.is_finite())
                    && x_min <= x_max
                    && y_min <= y_max
            }
            Self::Range { min, max } => min.is_finite() && max.is_finite() && min <= max,
            Self::Ellipse {
                cx,
                cy,
                rx,
                ry,
                angle,
            } => [cx, cy, rx, ry, angle].iter().all(|v| v.is_finite()) && *rx > 0.0 && *ry > 0.0,
            Self::Polygon { vertices } => {
                vertices.len() >= 3 && vertices.iter().flatten().all(|v| v.is_finite()) && {
                    let area = vertices
                        .iter()
                        .zip(vertices.iter().cycle().skip(1))
                        .take(vertices.len())
                        .map(|(a, b)| a[0] * b[1] - b[0] * a[1])
                        .sum::<f64>();
                    area.is_finite() && area != 0.0
                }
            }
        };
        if valid {
            Ok(())
        } else {
            Err("gate has non-finite, degenerate or inverted geometry".into())
        }
    }
    /// Coordinates are in the gate's declared axis domain. Ellipse angle is radians.
    /// Boundary-inclusive continuous geometry; not Windows GDI raster semantics.
    pub fn contains(&self, x: f64, y: f64) -> bool {
        if !x.is_finite() || (!matches!(self, Self::Range { .. }) && !y.is_finite()) {
            return false;
        }
        match self {
            Self::Quadrant { center, rays, part } => {
                crate::partition_gates::region(*center, rays, x, y) == *part
            }
            Self::Rectangle {
                x_min,
                x_max,
                y_min,
                y_max,
            } => x >= *x_min && x <= *x_max && y >= *y_min && y <= *y_max,
            Self::Range { min, max } => x >= *min && x <= *max,
            Self::Ellipse {
                cx,
                cy,
                rx,
                ry,
                angle,
            } => {
                let (sin, cos) = angle.sin_cos();
                let dx = x - cx;
                let dy = y - cy;
                ((cos * dx + sin * dy) / rx).powi(2) + ((-sin * dx + cos * dy) / ry).powi(2)
                    <= 1.0 + 8.0 * f64::EPSILON
            }
            Self::Polygon { vertices } => {
                let mut inside = false;
                for (a, b) in vertices
                    .iter()
                    .zip(vertices.iter().cycle().skip(1))
                    .take(vertices.len())
                {
                    let dx = b[0] - a[0];
                    let dy = b[1] - a[1];
                    let cross = (x - a[0]) * dy - (y - a[1]) * dx;
                    let scale = ((x - a[0]) * dy).abs() + ((y - a[1]) * dx).abs();
                    if cross.abs() <= 8.0 * f64::EPSILON * scale
                        && x >= a[0].min(b[0])
                        && x <= a[0].max(b[0])
                        && y >= a[1].min(b[1])
                        && y <= a[1].max(b[1])
                    {
                        return true;
                    }
                    if (a[1] > y) != (b[1] > y)
                        && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]
                    {
                        inside = !inside;
                    }
                }
                inside
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(try_from = "MaskStorage")]
pub struct Mask {
    len: usize,
    words: Vec<u64>,
}
#[derive(Deserialize)]
struct MaskStorage {
    len: usize,
    words: Vec<u64>,
}
impl TryFrom<MaskStorage> for Mask {
    type Error = String;
    fn try_from(raw: MaskStorage) -> Result<Self, String> {
        if raw.words.len() != raw.len.div_ceil(64) {
            return Err("mask storage length is invalid".into());
        }
        let remainder = raw.len % 64;
        if remainder != 0 && raw.words.last().is_some_and(|last| *last >> remainder != 0) {
            return Err("mask padding bits must be zero".into());
        }
        Ok(Self {
            len: raw.len,
            words: raw.words,
        })
    }
}
impl Mask {
    pub fn from_bools(values: &[bool]) -> Self {
        let mut result = Self {
            len: values.len(),
            words: vec![0; values.len().div_ceil(64)],
        };
        for (i, &value) in values.iter().enumerate() {
            if value {
                result.words[i / 64] |= 1_u64 << (i % 64);
            }
        }
        result
    }
    pub fn len(&self) -> usize {
        self.len
    }
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }
    pub fn count(&self) -> usize {
        self.words.iter().map(|v| v.count_ones() as usize).sum()
    }
    pub fn get(&self, i: usize) -> bool {
        i < self.len
            && self
                .words
                .get(i / 64)
                .is_some_and(|w| w & (1_u64 << (i % 64)) != 0)
    }
    pub fn to_bools(&self) -> Vec<bool> {
        (0..self.len).map(|i| self.get(i)).collect()
    }
    pub fn and(&self, other: &Self) -> Result<Self, String> {
        self.combine(other, |a, b| a & b)
    }
    pub fn or(&self, other: &Self) -> Result<Self, String> {
        self.combine(other, |a, b| a | b)
    }
    fn combine(&self, other: &Self, operation: impl Fn(u64, u64) -> u64) -> Result<Self, String> {
        if self.len != other.len
            || self.words.len() != self.len.div_ceil(64)
            || other.words.len() != other.len.div_ceil(64)
        {
            return Err("mask dimensions differ or mask is malformed".into());
        }
        Ok(Self {
            len: self.len,
            words: self
                .words
                .iter()
                .zip(&other.words)
                .map(|(&a, &b)| operation(a, b))
                .collect(),
        })
    }
    pub fn not(&self) -> Self {
        let mut result = Self {
            len: self.len,
            words: self.words.iter().map(|w| !w).collect(),
        };
        let remainder = self.len % 64;
        if remainder != 0 {
            if let Some(last) = result.words.last_mut() {
                *last &= (1_u64 << remainder) - 1;
            }
        }
        result
    }
}
