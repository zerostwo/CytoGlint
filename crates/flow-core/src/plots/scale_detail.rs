//! Full-population plot warning counts, independent of the preview sample.
//! Classify positions in the working layer but read range hits and any
//! explicit saturation flags from the corresponding acquisition rows.
use super::{Dataset, PlotState, Sample};

/// Working coordinates always use rows in the plotted dataset. Only raw limits
/// and saturation bits use the original acquisition row of a compacted window.
#[derive(Clone, Copy)]
pub(super) struct Acquisition<'a> {
    pub sample: &'a Sample,
    pub row: Option<&'a dyn Fn(usize) -> usize>,
}

impl<'a> From<&'a Sample> for Acquisition<'a> {
    fn from(sample: &'a Sample) -> Self {
        Self { sample, row: None }
    }
}
use crate::gate_interval::{positions, Axis, Position};
use serde_json::{json, Value};

#[derive(Default)]
struct AxisDetail<'a> {
    original: Option<(&'a [f32], f64)>,
    flags: Option<&'a [u8]>,
    below: usize,
    above: usize,
    invalid: usize,
    upper: usize,
    saturated: usize,
}

impl<'a> AxisDetail<'a> {
    fn new(sample: &'a Sample, index: usize) -> Self {
        let mut axis = Self::default();
        let raw = &sample.original;
        let Some(channel) = raw.channels.get(index) else {
            return axis; // Appended spectral output.
        };
        let Some(values) = raw.columns.get(index) else {
            return axis;
        };
        if channel.name.trim().eq_ignore_ascii_case("time")
            || raw.unavailable_channels.contains_key(&index)
            || sample.data().channels[index].name != channel.name
            || values.len() != sample.data().events()
        {
            return axis;
        }
        if channel.range.is_finite() && channel.range > 0.0 && sample.has_range(index) {
            axis.original = Some((values, channel.range));
        }
        axis.flags = sample
            .saturation_bits(index)
            .filter(|bits| bits.len() == values.len().div_ceil(8));
        axis
    }

    #[inline]
    fn observe(&mut self, i: usize, position: Position) -> (bool, bool) {
        match position {
            Position::Below => self.below += 1,
            Position::Above => self.above += 1,
            Position::Invalid => self.invalid += 1,
            Position::Inside => {}
        }
        let upper = self.original.is_some_and(|(values, limit)| {
            let v = values[i];
            v.is_finite() && v as f64 >= limit
        });
        let saturated = self
            .flags
            .is_some_and(|bits| bits[i / 8] & (1 << (i % 8)) != 0);
        self.upper += upper as usize;
        self.saturated += saturated as usize;
        (upper, saturated)
    }

    fn value(&self) -> Value {
        json!({
            "below": self.below,
            "above": self.above,
            "invalid": self.invalid,
            "upper": self.original.map(|_| self.upper),
            "limit": self.original.map(|(_, limit)| limit),
            "saturated": self.flags.map(|_| self.saturated),
        })
    }
}

#[derive(Default)]
pub(super) struct ScaleDetail<'a> {
    acquisition_row: Option<&'a dyn Fn(usize) -> usize>,
    x: AxisDetail<'a>,
    y: Option<AxisDetail<'a>>,
    pub(super) outside: usize,
    upper: usize,
    saturated: usize,
    affected: usize,
}

impl<'a> ScaleDetail<'a> {
    pub(super) fn new(source: Option<Acquisition<'a>>, plot: &PlotState, data: &Dataset) -> Self {
        // A reconstructed input basis is not raw detector data. A processed
        // FCS can also carry final DATA values without a reconstructible basis.
        let raw = source.map(|a| a.sample).filter(|s| {
            !s.legacy_working
                && !s.has_import_basis()
                && !s.is_only_unmixed()
                && !crate::fcs_basis::has_markers(&s.original)
                && !s.original.metadata.keys().any(|k| {
                    let k = k.trim_start_matches(['$', '#']);
                    k.eq_ignore_ascii_case("FLOWFORGE_PROCESSING")
                        || k.eq_ignore_ascii_case("FLOWFORGE_INPUT_STAGE")
                })
        });
        let axis = |index: usize| {
            raw.filter(|s| {
                s.data().channels.get(index).is_some_and(|c| c.name == data.channels[index].name)
            })
            .map_or_else(AxisDetail::default, |s| AxisDetail::new(s, index))
        };
        Self {
            acquisition_row: source.and_then(|a| a.row),
            x: axis(plot.settings.x),
            y: (plot.kind != "histogram").then(|| axis(plot.settings.y)),
            ..Default::default()
        }
    }

    #[inline]
    pub(super) fn observe(&mut self, i: usize, x: Position, y: Position) {
        let i = self.acquisition_row.map_or(i, |row| row(i));
        let (ux, sx) = self.x.observe(i, x);
        let (uy, sy) = self
            .y
            .as_mut()
            .map_or((false, false), |axis| axis.observe(i, y));
        let outside = x != Position::Inside || y != Position::Inside;
        self.outside += outside as usize;
        self.upper += (ux || uy) as usize;
        self.saturated += (sx || sy) as usize;
        self.affected += (outside || ux || uy || sx || sy) as usize;
    }

    // Choose the last population ranks before testing either coordinate.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn scatter(
        &mut self,
        x: Axis<'_>,
        y: Axis<'_>,
        bounds: [f64; 4],
        population: Option<&[bool]>,
        rows: Option<&[usize]>,
        total: usize,
        all_inside: bool,
    ) {
        if all_inside
            && self.x.original.is_none()
            && self.x.flags.is_none()
            && self
                .y
                .as_ref()
                .is_none_or(|a| a.original.is_none() && a.flags.is_none())
        {
            return;
        }
        let classify_x = positions(x, bounds[0], bounds[1]);
        let classify_y = positions(y, bounds[2], bounds[3]);
        let count = |i| {
            if all_inside {
                self.observe(i, Position::Inside, Position::Inside);
            } else {
                self.observe(i, classify_x(i), classify_y(i));
            }
        };
        if let Some(index) = rows {
            index[index.len() - total..].iter().copied().for_each(count);
        } else if let Some(mask) = population {
            (0..mask.len())
                .rev()
                .filter(|&i| mask[i])
                .take(total)
                .for_each(count);
        } else {
            (x.2.len() - total..x.2.len()).for_each(count);
        }
    }

    pub(super) fn value(&self, total: usize) -> Value {
        let any_range =
            self.x.original.is_some() || self.y.as_ref().is_some_and(|y| y.original.is_some());
        let any_flags =
            self.x.flags.is_some() || self.y.as_ref().is_some_and(|y| y.flags.is_some());
        json!({
            "total": total,
            "outside": self.outside,
            "x": self.x.value(),
            "y": self.y.as_ref().map(AxisDetail::value),
            "upper": any_range.then_some(self.upper),
            "saturated": any_flags.then_some(self.saturated),
            "affected": self.affected,
        })
    }
}

#[inline]
pub(super) fn contour_position(value: Option<f64>, lo: f64, hi: f64) -> Position {
    match value {
        None => Position::Invalid,
        Some(v) if crate::contour::grid_bin(v, lo, hi, crate::contour::GRID_SIZE).is_some() => {
            Position::Inside
        }
        Some(v) if v < lo => Position::Below,
        Some(_) => Position::Above,
    }
}
