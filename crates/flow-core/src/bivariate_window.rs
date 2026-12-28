//! Acquisition windows use all accepted rows. Only the point list sent to the
//! canvas is sampled. Thumbnails also receive a fixed grid when sampling occurs.
use super::{GridContext, Preview};
use crate::gate_interval::{accepts, HistogramCuts};
use crate::model::{Dataset, MAX_VALUES};
use crate::numerics::Transform;
use crate::session::PlotSettings;
use serde_json::{json, Value};
use std::collections::HashSet;

pub(super) struct Tail {
    first: usize,
    len: usize,
    rows: Option<Vec<u32>>,
}

impl Tail {
    pub(super) fn new(total: usize, mask: Option<&[bool]>, limit: usize) -> Self {
        let len = total.min(limit);
        let first = total - len;
        let rows = mask.filter(|m| m.len() != total).map(|m| {
            let mut rows = Vec::with_capacity(len);
            rows.extend(
                m.iter()
                    .enumerate()
                    .rev()
                    .filter(|(_, hit)| **hit)
                    .take(len)
                    .map(|(i, _)| i as u32),
            );
            rows.reverse();
            rows
        });
        Self { first, len, rows }
    }
    pub(super) fn len(&self) -> usize {
        self.len
    }
    pub(super) fn row(&self, i: usize) -> usize {
        self.rows
            .as_ref()
            .map_or(self.first + i, |rows| rows[i] as usize)
    }
    fn take(&self, values: &[f32], start: usize, end: usize) -> Vec<f32> {
        if let Some(rows) = &self.rows {
            rows[start..end]
                .iter()
                .map(|&i| values[i as usize])
                .collect()
        } else {
            values[self.first + start..self.first + end].to_vec()
        }
    }

    // Apply the same compensation and residual operators to bounded blocks.
    // Retain only axes required by this page or by an explicit scale request.
    pub(super) fn process(
        &self,
        source: &Dataset,
        needed: &HashSet<usize>,
        mut transform: impl FnMut(&Dataset) -> Result<Dataset, String>,
    ) -> Result<Dataset, String> {
        let mut result: Option<Dataset> = None;
        let block = (2_000_000 / source.channels.len().max(1)).clamp(1, 50_000);
        for start in (0..self.len.max(1)).step_by(block) {
            let end = (start + block).min(self.len);
            let batch = self.subset(source, None, start, end);
            let current = transform(&batch)?;
            if result.is_none() {
                let mut out = layout(&current, Some(needed));
                let slots = out.columns.len() - out.unavailable_channels.len();
                if self.len.checked_mul(slots).is_none_or(|n| n > MAX_VALUES) {
                    return Err(format!("Dataset exceeds {MAX_VALUES} values"));
                }
                for (i, col) in out.columns.iter_mut().enumerate() {
                    if !out.unavailable_channels.contains_key(&i) {
                        col.try_reserve_exact(self.len)
                            .map_err(|_| "Insufficient memory for event window")?;
                    }
                }
                result = Some(out);
            }
            let out = result.as_mut().unwrap();
            if out.channels != current.channels || current.events() != end - start {
                return Err("Inconsistent bivariate preview columns".into());
            }
            for (i, column) in out.columns.iter_mut().enumerate() {
                if !out.unavailable_channels.contains_key(&i) {
                    current.require_channels(&[i])?;
                    column.extend_from_slice(&current.columns[i]);
                }
            }
        }
        let output = result.unwrap();
        output.validate()?;
        Ok(output)
    }

    fn subset(
        &self,
        source: &Dataset,
        needed: Option<&HashSet<usize>>,
        start: usize,
        end: usize,
    ) -> Dataset {
        let mut out = layout(source, needed);
        for (i, col) in out.columns.iter_mut().enumerate() {
            if !out.unavailable_channels.contains_key(&i) {
                *col = self.take(&source.columns[i], start, end);
            }
        }
        out
    }

    pub(super) fn direct<'a>(
        &self,
        source: &'a Dataset,
        needed: &HashSet<usize>,
    ) -> std::borrow::Cow<'a, Dataset> {
        if self.len == source.events() {
            std::borrow::Cow::Borrowed(source)
        } else {
            std::borrow::Cow::Owned(self.subset(source, Some(needed), 0, self.len))
        }
    }
}

fn layout(source: &Dataset, needed: Option<&HashSet<usize>>) -> Dataset {
    let mut unavailable_channels = source.unavailable_channels.clone();
    if let Some(keep) = needed {
        // Even a query with no panels needs a valid row count.
        let fallback = if keep
            .iter()
            .any(|i| *i < source.channels.len() && !unavailable_channels.contains_key(i))
        {
            None
        } else {
            (0..source.channels.len()).find(|i| !unavailable_channels.contains_key(i))
        };
        for i in 0..source.channels.len() {
            if !keep.contains(&i) && Some(i) != fallback {
                unavailable_channels
                    .entry(i)
                    .or_insert_with(|| "Parameter is outside this preview".into());
            }
        }
    }
    Dataset {
        name: source.name.clone(),
        channels: source.channels.clone(),
        columns: vec![vec![]; source.channels.len()],
        metadata: Default::default(),
        unavailable_channels,
    }
}

pub(super) fn parameters(request: &Preview, ctx: &GridContext) -> HashSet<usize> {
    let mut needed: HashSet<_> = request.panels.iter().flat_map(|p| [p.x, p.y]).collect();
    if request.resolve_axes {
        if let Some(init) = &request.initialize_axes {
            for axis in &ctx.axes {
                if init.contains(&axis.index) && !request.axis_views.contains_key(&axis.name) {
                    needed.insert(axis.index);
                }
            }
        }
    }
    needed.extend(&request.auto_scale_axes);
    needed.extend(request.below_zero_axes.iter().map(|a| a.index));
    needed
}

const N: usize = 128;
const OUT: u8 = N as u8;
const INVALID: u8 = OUT + 1;
struct Axis {
    index: usize,
    transform: Transform,
    range: [f64; 2],
    bins: Vec<u8>,
}

#[derive(Default)]
pub(super) struct Raster(Vec<Axis>);

impl Raster {
    fn axis(
        &mut self,
        source: &Dataset,
        index: usize,
        transform: &Transform,
        range: [f64; 2],
    ) -> Result<usize, String> {
        if let Some(i) = self.0.iter().position(|item| {
            item.index == index && item.transform == *transform && item.range == range
        }) {
            return Ok(i);
        }
        // Retain at least a pair of axes, cap the extra cache on broad grids.
        let capacity = (24_000_000 / source.events().max(1)).clamp(2, 128);
        if self.0.len() >= capacity {
            self.0.clear();
        }
        let [lo, hi] = range;
        if !lo.is_finite() || !hi.is_finite() || hi <= lo {
            return Err("Invalid bivariate axis bounds".into());
        }
        let kernel = transform.prepare()?;
        let cuts = HistogramCuts::new(transform, &kernel, lo, hi);
        let bins = source.columns[index]
            .iter()
            .map(|&x| {
                if !accepts(transform, x) {
                    return INVALID;
                }
                if let Some(bin) = cuts.as_ref().and_then(|cuts| cuts.bin(x)) {
                    return bin as u8;
                }
                let Ok(value) = kernel.forward(x as f64) else {
                    return INVALID;
                };
                if value < lo || value > hi {
                    OUT
                } else {
                    (((value - lo) / ((hi - lo) / N as f64)) as usize).min(N - 1) as u8
                }
            })
            .collect();
        self.0.push(Axis {
            index,
            transform: transform.clone(),
            range,
            bins,
        });
        Ok(self.0.len() - 1)
    }

    pub(super) fn grid(
        &mut self,
        source: &Dataset,
        p: &PlotSettings,
        data: &Value,
    ) -> Result<Value, String> {
        let [x0, x1, y0, y1]: [f64; 4] =
            serde_json::from_value(data["bounds"].clone()).map_err(|e| e.to_string())?;
        let capacity = (24_000_000 / source.events().max(1)).clamp(2, 128);
        if self.0.len() + 2 > capacity {
            self.0.clear();
        }
        let x = self.axis(source, p.x, &p.x_transform, [x0, x1])?;
        let y = self.axis(source, p.y, &p.y_transform, [y0, y1])?;
        let mut counts = vec![0u32; N * N];
        let mut included = 0usize;
        let mut invalid = 0usize;
        for (&u, &v) in self.0[x].bins.iter().zip(&self.0[y].bins) {
            match u.max(v) {
                INVALID => invalid += 1,
                OUT => {}
                _ => {
                    counts[v as usize * N + u as usize] += 1;
                    included += 1;
                }
            }
        }
        Ok(
            json!({"size":N,"counts":counts,"included":included,"outside":source.events()-included-invalid,"invalid":invalid}),
        )
    }
}
