//! Persistent plot metadata and population-aware rendering. Events remain sample-owned.
//! Dynamic gates follow owner axes/population; same-channel transforms re-express thresholds.
//! Ellipses retain a canonical diameter and map through the resolved viewports.
use crate::session::Sample;
use crate::{
    gates::Shape,
    model::Dataset,
    session::{
        preview_indices, validate_settings, Gate, GateDefinition, GeometricGate, PlotSettings,
        Session,
    },
    stats,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub(crate) mod population_queries;
pub(crate) mod gate_removal;
pub(crate) mod plot_removal;
mod scale;
mod scale_detail;
#[cfg(test)]
mod scale_detail_tests;

pub(crate) struct QuickPreview {
    pub visible: usize,
    pub comparison_gate_ids: Option<[String; 2]>,
}

fn default_show_outliers() -> bool {
    true
}
fn is_true(value: &bool) -> bool {
    *value
}

/// Scatter, density and contour share the same parameter Y axis. A count or
/// spectrum axis has a different role even when its stored channel index matches.
pub(crate) fn same_y_axis_role(old: &str, new: &str) -> bool {
    old == new
        || (["scatter", "density", "contour"].contains(&old)
            && ["scatter", "density", "contour"].contains(&new))
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PlotState {
    pub id: String,
    pub name: String,
    pub kind: String,
    #[serde(
        default = "crate::contour::default_percent",
        skip_serializing_if = "crate::contour::is_default_percent"
    )]
    pub contour_percent: u8,
    #[serde(default = "default_show_outliers", skip_serializing_if = "is_true")]
    pub show_outliers: bool,
    pub settings: PlotSettings,
    #[serde(
        default,
        skip_serializing_if = "crate::axis_ranges::AxisRanges::is_auto"
    )]
    pub axis_ranges: crate::axis_ranges::AxisRanges,
    #[serde(
        default,
        skip_serializing_if = "crate::axis_minima::AxisMinima::is_empty"
    )]
    pub axis_minima: crate::axis_minima::AxisMinima,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub logicle_settings: std::collections::BTreeMap<usize, crate::plot_logicle::LogicleSetting>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spectrum: Option<crate::spectrum_plot::SpectrumSettings>,
    pub population_gate_id: Option<String>,
    pub selected_gate_id: Option<String>,
    pub visible: bool,
    pub order: usize,
}
impl PlotState {
    pub fn new(id: String, name: String, settings: PlotSettings, order: usize) -> Self {
        Self {
            id,
            name,
            kind: "scatter".into(),
            contour_percent: crate::contour::default_percent(),
            show_outliers: true,
            settings,
            axis_ranges: Default::default(),
            axis_minima: Default::default(),
            logicle_settings: Default::default(),
            spectrum: None,
            population_gate_id: None,
            selected_gate_id: None,
            visible: true,
            order,
        }
    }
}

/// Iterative Kahn ordering avoids recursion depth limits and preserves stored mask indices.
pub fn gate_order(gates: &[Gate]) -> Result<Vec<usize>, String> {
    crate::logical_gates::dependency_order(gates, true)
}
/// A missing numerical output has no event mask; it must not become an empty population.
#[derive(Clone, Debug, PartialEq)]
pub enum GateMask {
    Available(Vec<bool>),
    Unavailable(String),
}
impl GateMask {
    pub fn as_slice(&self) -> Result<&[bool], String> {
        match self {
            Self::Available(mask) => Ok(mask),
            Self::Unavailable(reason) => Err(reason.clone()),
        }
    }
}
pub fn gate_masks(data: &Dataset, gates: &[Gate]) -> Result<Vec<GateMask>, String> {
    evaluate_masks(data, gates, None)
}

// Cache exact transformed coordinates and dependency-checked membership. The cache
// belongs to one worker and is discarded before any possible layer change.
struct GateAxis {
    sample: String,
    channel: usize,
    transform: crate::numerics::Transform,
    values: std::rc::Rc<Vec<f64>>,
}

#[derive(Default)]
struct GateAxes(Vec<GateAxis>, Option<std::rc::Rc<Membership>>, PlotProjections);

// Gate edits can change all the preview ranks of a downstream plot. Keep the
// exact Logicle solutions for raw f32 readings, independent of the ranks.
// Capped across the whole worker, and reset on analysis-layer changes.
#[derive(Default)]
struct PlotProjections {
    transforms: Vec<[u64; 4]>,
    values: HashMap<(u32, u32), f64>,
}

impl PlotProjections {
    const LIMIT: usize = 262_144;

    fn register(
        &mut self,
        transform: &crate::numerics::Transform,
        kernel: &crate::numerics::PreparedTransform,
        column: &[f32],
        rows: &[usize],
    ) -> Option<u32> {
        let crate::numerics::Transform::Logicle { t, w, m, a } = *transform else {
            return None;
        };
        // W and A can be signed zeros; their signs reach forward(0).
        let params = [t, w, m, a].map(f64::to_bits);
        if let Some(i) = self.transforms.iter().position(|t| *t == params) {
            return Some(i as u32);
        }
        if self.transforms.len() >= 32 || self.values.len() >= Self::LIMIT {
            return None;
        }
        let i = self.transforms.len() as u32;
        self.transforms.push(params);
        // Prime only sparse populations on first use. A moving boundary may
        // later include an unseen event; solve that input on demand.
        if rows.len() <= Self::LIMIT - self.values.len() {
            self.values.reserve(rows.len());
            for &row in rows {
                let x = column[row];
                self.values.entry((i, x.to_bits()))
                    .or_insert_with(|| kernel.forward(x as f64).unwrap_or(f64::NAN));
            }
        }
        Some(i)
    }

    #[inline]
    fn project(&mut self, index: Option<u32>, kernel: &crate::numerics::PreparedTransform, x: f32) -> Option<f64> {
        let Some(index) = index else { return kernel.forward(x as f64).ok() };
        let key = (index, x.to_bits());
        if let Some(&v) = self.values.get(&key) {
            return v.is_finite().then_some(v);
        }
        let v = kernel.forward(x as f64).ok()?;
        if self.values.len() < Self::LIMIT {
            self.values.insert(key, v);
        }
        Some(v)
    }
}

// One sample only. The dispatch allowlist below clears this on any possible
// event-layer change, including compensation, undo, reload and failed changes.
struct Membership {
    sample: String,
    gates: Vec<Gate>,
    masks: Vec<GateMask>,
    // Optional sparse source indices in acquisition order. Reuse them for
    // child gates, plot ranks, counts and summaries in the same generation.
    rows: Vec<Option<Vec<usize>>>,
    // Only the last preview's full-channel summary, bound to this exact
    // membership generation. It is never part of the accepted query cache.
    preview_statistics: std::cell::OnceCell<(String, Vec<Value>)>,
}

impl Membership {
    fn rows_for(&self, id: Option<&str>) -> Option<&[usize]> {
        let id = id?;
        let index = self.gates.iter().position(|g| g.id == id)?;
        self.rows.get(index)?.as_deref()
    }

    fn remember_preview(&self, sample: &Sample, view: &Value) {
        if view["active_id"] != sample.id || self.sample != sample.id || self.gates != sample.gates {
            return;
        }
        if let (Some(scope), Some(rows)) = (statistics_scope(sample), view["statistics"].as_array()) {
            self.preview_statistics.get_or_init(|| (scope.to_owned(), rows.clone()));
        }
    }
}

// A polygon edit affects descendants and logical operands transitively.
// Ordering changes and missing IDs conservatively invalidate the matching slot.
fn stable_membership<'a>(before: &[Gate], after: &'a [Gate]) -> Result<HashSet<&'a str>, String> {
    let mut stable = HashSet::new();
    for i in gate_order(after)? {
        let g = &after[i];
        // Renaming changes labels and permissions in the fresh summaries,
        // but neither the membership rule nor its dependencies.
        if before.get(i).is_some_and(|old| {
            old.id == g.id && old.parent_id == g.parent_id && old.definition == g.definition
        })
            && g.parent_id.as_deref().is_none_or(|id| stable.contains(id))
            && g.logic().is_none_or(|logic| logic.operands().all(|id| stable.contains(id)))
        {
            stable.insert(g.id.as_str());
        }
    }
    Ok(stable)
}

// Repeated detector readings have exactly the same Logicle solution. Use a
// bounded scratch table, not interpolated coordinates or rounded bin centers.
// Keys include every f32 bit. A collision only causes another exact solve.
struct Projection<'a> {
    kernel: &'a crate::numerics::PreparedTransform,
    slots: Vec<(u32, f64)>,
}

impl<'a> Projection<'a> {
    fn new(
        kernel: &'a crate::numerics::PreparedTransform,
        transform: &crate::numerics::Transform,
        events: usize,
    ) -> Self {
        let slots = if events >= 65_536
            && matches!(transform, crate::numerics::Transform::Logicle { .. })
        {
            vec![(0, f64::NAN); events.min(262_144).next_power_of_two()]
        } else {
            Vec::new()
        };
        Self { kernel, slots }
    }

    #[inline]
    fn at(&mut self, raw: f32) -> f64 {
        if self.slots.is_empty() {
            return self.kernel.forward(raw as f64).unwrap_or(f64::NAN);
        }
        let bits = raw.to_bits();
        // Adjacent integer detector readings occupy distinct slots. For
        // fractional readings spread the mantissa bits over the same table.
        let integer = raw as i32;
        let index = if integer as f32 == raw {
            integer as usize & (self.slots.len() - 1)
        } else {
            (bits.wrapping_mul(0x9e37_79b9) >> (32 - self.slots.len().ilog2())) as usize
        };
        let slot = &mut self.slots[index];
        if slot.0 != bits || slot.1.is_nan() {
            *slot = (bits, self.kernel.forward(raw as f64).unwrap_or(f64::NAN));
        }
        slot.1
    }
}

impl GateAxes {
    fn column(
        &mut self,
        sample: &str,
        data: &Dataset,
        channel: usize,
        transform: &crate::numerics::Transform,
    ) -> Option<std::rc::Rc<Vec<f64>>> {
        use crate::numerics::Transform;
        if !matches!(transform, Transform::Logicle { .. } | Transform::Asinh { .. }) {
            return None;
        }
        let len = data.events();
        // At most 32 MiB of retained coordinates across all samples.
        if len > 2_097_152 {
            return None;
        }
        if let Some(axis) = self
            .0
            .iter()
            .find(|a| a.sample == sample && a.channel == channel && &a.transform == transform)
        {
            return Some(axis.values.clone());
        }
        // Keep the more costly Logicle axes when a gate tree mixes scales.
        if self.0.len() >= 2 {
            if !matches!(transform, Transform::Logicle { .. }) {
                return None;
            }
            let slot = self.0.iter().position(|a| matches!(a.transform, Transform::Asinh { .. }))?;
            self.0.swap_remove(slot);
        }
        let prepared = transform.prepare().ok()?;
        let mut projection = Projection::new(&prepared, transform, len);
        let values: std::rc::Rc<Vec<f64>> = std::rc::Rc::new(
            data.columns[channel]
                .iter()
                .map(|&v| projection.at(v))
                .collect(),
        );
        self.0.push(GateAxis {
            sample: sample.to_owned(),
            channel,
            transform: transform.clone(),
            values: values.clone(),
        });
        Some(values)
    }
}

fn evaluate_masks(
    data: &Dataset,
    gates: &[Gate],
    cache: Option<(&str, &mut GateAxes)>,
) -> Result<Vec<GateMask>, String> {
    let current = evaluate_membership(data, gates, cache)?;
    Ok(match std::rc::Rc::try_unwrap(current) {
        Ok(owned) => owned.masks,
        Err(shared) => shared.masks.clone(),
    })
}

fn evaluate_membership(
    data: &Dataset,
    gates: &[Gate],
    mut cache: Option<(&str, &mut GateAxes)>,
) -> Result<std::rc::Rc<Membership>, String> {
    data.validate()?;
    if let Some((sample, axes)) = cache.as_ref() {
        if let Some(cached) = axes.1.as_ref().filter(|m| m.sample == *sample && m.gates == gates) {
            return Ok(cached.clone());
        }
    }
    let events = data.events();
    let retain = cache.is_some() && events.saturating_mul(gates.len()) <= 32 * 1024 * 1024;
    // At most 4 MiB of additional row indices on wasm32. For dense gates
    // or exhausted budgets fall back to the ordinary full mask.
    let mut remaining = if retain && events >= 4096 { 1_048_576 } else { 0 };
    let mut rows: Vec<Option<Vec<usize>>> = vec![None; gates.len()];
    let mut masks = vec![GateMask::Unavailable("Gate has not been evaluated".into()); gates.len()];
    let ids: HashMap<_, _> = gates
        .iter()
        .enumerate()
        .map(|(i, g)| (g.id.as_str(), i))
        .collect();
    let mut previous = cache.as_mut()
        .and_then(|(id, axes)| axes.1.take().filter(|c| c.sample == *id))
        .and_then(std::rc::Rc::into_inner);
    let stable = previous.as_ref().map(|c|stable_membership(&c.gates,gates)).transpose()?.unwrap_or_default();
    for i in gate_order(gates)? {
        let gate = &gates[i];
        if stable.contains(gate.id.as_str()) {
            if let Some(saved) = previous.as_mut() {
                std::mem::swap(&mut masks[i], &mut saved.masks[i]);
                if let Some(index) = saved.rows[i].take().filter(|v| v.len() <= remaining) {
                    remaining -= index.len();
                    rows[i] = Some(index);
                }
                continue;
            }
        }
        // Structural invalidity remains an error. Only unavailable dependencies
        // enter the explicitly unavailable mask state.
        if let GateDefinition::Quality(q) = &gate.definition {
            q.quality.validate(data.events())?;
        }
        if let Some(g) = gate.geometry() {
            if g.x >= data.channels.len() || g.y >= data.channels.len() {
                return Err("Gate channel is out of range".into());
            }
            g.x_transform.validate()?;
            g.y_transform.validate()?;
        }
        let mut indexed = None;
        let evaluated = (|| -> Result<Vec<bool>, String> {
            let parent = gate
                .parent_id
                .as_deref()
                .map(|id| masks[ids[id]].as_slice())
                .transpose()?;
            if let Some(logic) = gate.logic() {
                let right = masks[ids[logic.right_id.as_str()]].as_slice()?;
                let left = logic
                    .left_id
                    .as_deref()
                    .map(|id| masks[ids[id]].as_slice())
                    .transpose()?;
                return Ok((0..data.events())
                    .map(|event| match logic.op {
                        crate::logical_gates::LogicOp::And => left.unwrap()[event] && right[event],
                        crate::logical_gates::LogicOp::Or => left.unwrap()[event] || right[event],
                        crate::logical_gates::LogicOp::Not => {
                            parent.is_none_or(|p| p[event]) ^ right[event]
                        }
                    })
                    .collect());
            }
            if let GateDefinition::Quality(q) = &gate.definition {
                return Ok(q
                    .quality
                    .mask()
                    .into_iter()
                    .enumerate()
                    .map(|(e, v)| v && parent.is_none_or(|p| p[e]))
                    .collect());
            }
            let geometry = gate.geometry().unwrap();
            let grid = geometry.polygon_rule.map(|rule| rule.prepare(&geometry.shape)).transpose()?;
            let channels = if matches!(geometry.shape, Shape::Range { .. }) {
                vec![geometry.x]
            } else {
                vec![geometry.x, geometry.y]
            };
            data.require_channels(&channels)?;
            let tx = geometry.x_transform.prepare()?;
            let ty = geometry.y_transform.prepare()?;
            use crate::gate_interval::Interval;
            let interval = |min, max| Interval::new(&geometry.x_transform, &tx, min, max);
            let xs = &data.columns[geometry.x];
            match geometry.shape {
                Shape::Rectangle { x_min, x_max, y_min, y_max } => {
                    if let (Some(x), Some(y)) = (
                        interval(x_min, x_max),
                        Interval::new(&geometry.y_transform, &ty, y_min, y_max),
                    ) {
                        let ys = &data.columns[geometry.y];
                        if let Some(input) = gate.parent_id.as_deref()
                            .and_then(|id| rows[ids[id]].as_deref())
                            .filter(|input| input.len() <= remaining)
                        {
                            // Membership is a conjunction with the parent. A
                            // child cannot acquire any other source rows.
                            let mut mask = vec![false; events];
                            let mut members = Vec::new();
                            for &row in input {
                                if x.contains(xs[row]) && y.contains(ys[row]) {
                                    mask[row] = true;
                                    members.push(row);
                                }
                            }
                            indexed = Some(members);
                            return Ok(mask);
                        }
                        return Ok(xs.iter().zip(ys).enumerate().map(|(i, (&a, &b))| {
                            parent.is_none_or(|m| m[i]) && x.contains(a) && y.contains(b)
                        }).collect());
                    }
                }
                Shape::Range { min, max } => {
                    if let Some(x) = interval(min, max) {
                        return Ok(xs.iter().enumerate().map(|(i, &a)| {
                            parent.is_none_or(|m| m[i]) && x.contains(a)
                        }).collect());
                    }
                }
                _ => {}
            }
            if let Some(grid) = &grid {
                // The linear transform passes every finite f32 through
                // unchanged. GridPolygon rejects every non-finite input.
                use crate::numerics::Transform;
                if parent.is_none() && geometry.x_transform == Transform::Linear
                    && geometry.y_transform == Transform::Linear
                {
                    let ys = &data.columns[geometry.y];
                    return Ok(xs.iter().zip(ys)
                        .map(|(&a, &b)| grid.contains(a as f64, b as f64))
                        .collect());
                }
            }
            let x = cache
                .as_mut()
                .and_then(|(id, axes)| axes.column(id, data, geometry.x, &geometry.x_transform));
            let y = if matches!(geometry.shape, Shape::Range { .. }) {
                None
            } else {
                cache
                    .as_mut()
                    .and_then(|(id, axes)| axes.column(id, data, geometry.y, &geometry.y_transform))
            };
            // Even without a retained column (large samples, extra axes or
            // one-off exports), solve repeated inputs only on cache misses.
            let range = matches!(geometry.shape, Shape::Range { .. });
            let mut px = Projection::new(
                &tx, &geometry.x_transform, if x.is_none() { data.events() } else { 0 },
            );
            let mut py = Projection::new(
                &ty, &geometry.y_transform, if !range && y.is_none() { data.events() } else { 0 },
            );
            Ok((0..data.events())
                .map(|event| {
                    if parent.is_some_and(|p| !p[event]) {
                        return false;
                    }
                    let a = x.as_ref().map_or_else(|| px.at(xs[event]), |v| v[event]);
                    let b = if range { 0.0 } else {
                        y.as_ref().map_or_else(|| py.at(data.columns[geometry.y][event]), |v| v[event])
                    };
                    match &grid {
                        Some(grid) => grid.contains(a,b),
                        None => geometry.shape.contains(a,b),
                    }
                })
                .collect())
        })();
        masks[i] = match evaluated {
            Ok(mask) => {
                if indexed.is_none() && remaining > 0 {
                    let count = mask.iter().filter(|&&v| v).count();
                    if count <= remaining.min(events / 4) {
                        indexed = Some(population_queries::population_rows(&mask, count));
                    }
                }
                if let Some(index) = indexed {
                    remaining -= index.len();
                    rows[i] = Some(index);
                }
                GateMask::Available(mask)
            }
            Err(reason) => GateMask::Unavailable(reason),
        };
    }
    drop(previous);
    let current = std::rc::Rc::new(Membership {
        sample: cache.as_ref().map_or_else(String::new, |(id, _)| id.to_string()),
        gates: if retain { gates.to_vec() } else { Vec::new() },
        masks,
        rows,
        preview_statistics: Default::default(),
    });
    if let Some((_, axes)) = cache.filter(|_| retain) {
        axes.1 = Some(current.clone());
    }
    Ok(current)
}
pub(crate) fn validate_metadata(
    data: &Dataset,
    gates: &[Gate],
    plots: &[PlotState],
    active: Option<&str>,
) -> Result<(), String> {
    gate_order(gates)?;
    crate::partition_gates::validate_groups(gates)?;
    crate::logical_gates::validate(gates)?;
    if plots.len() > 256 || gates.len() > 4096 {
        return Err("Plot or gate count exceeds the metadata limit".into());
    }
    let mut ids = HashSet::new();
    let mut orders = HashSet::new();
    for p in plots {
        if p.id.trim().is_empty() || !ids.insert(&p.id) {
            return Err("Plot IDs must be unique and nonempty".into());
        }
        if p.name.trim().is_empty() || p.name.len() > 4096 {
            return Err("Plot name must contain 1..=4096 bytes".into());
        }
        crate::contour::validate_percent(p.contour_percent)?;
        if !["scatter", "density", "contour", "histogram", "spectrum"].contains(&p.kind.as_str()) {
            return Err("Unsupported plot kind".into());
        }
        if p.order >= plots.len() || !orders.insert(p.order) {
            return Err("Plot order must be a contiguous unique permutation".into());
        }
        validate_settings(&p.settings, data)?;
        p.axis_ranges.validate(p)?;
        p.axis_minima.validate()?;
        if (p.kind == "spectrum" && !p.axis_minima.is_empty())
            || (p.kind == "histogram" && !p.axis_minima.y.is_empty())
        {
            return Err("Axis minimum memory requires an ordinary parameter axis".into());
        }
        crate::plot_logicle::validate(p, data)?;
        if p.kind == "spectrum" {
            p.spectrum
                .as_ref()
                .ok_or("Spectrum configuration is missing")?
                .validate(data, gates)?;
        } else if p.spectrum.is_some() {
            return Err("Spectrum configuration requires Spectrum plot kind".into());
        }
        for reference in [&p.population_gate_id, &p.selected_gate_id]
            .into_iter()
            .flatten()
        {
            if !gates.iter().any(|g| &g.id == reference) {
                return Err("Plot references a missing gate".into());
            }
        }
        if let Some(selected) = p
            .selected_gate_id
            .as_ref()
            .and_then(|id| gates.iter().find(|g| &g.id == id))
        {
            if selected.owner_plot_id().is_some_and(|id| id != p.id) {
                return Err("Selected gate belongs to another plot".into());
            }
        }
        // A frozen owned gate can still cause a plot dependency cycle even without
        // a dynamic parent edge. Walk every population ancestor explicitly.
        let mut ancestors: Vec<_> = p.population_gate_id.as_deref().into_iter().collect();
        let mut visited = HashSet::new();
        while let Some(id) = ancestors.pop() {
            if !visited.insert(id) {
                continue;
            }
            let gate = gates
                .iter()
                .find(|g| g.id == id)
                .ok_or("Plot population does not exist")?;
            if gate.owner_plot_id() == Some(p.id.as_str()) {
                return Err("Plot population cannot depend on its own gates".into());
            }
            ancestors.extend(gate.parent_id.as_deref());
            if let Some(logic) = gate.logic() {
                ancestors.extend(logic.operands());
            }
        }
    }
    if let Some(id) = active {
        if !plots.iter().any(|p| p.id == id && p.visible) {
            return Err("Active plot must exist and be visible".into());
        }
    } else if plots.iter().any(|p| p.visible) {
        return Err("A visible plot must be active".into());
    }
    for gate in gates {
        if let GateDefinition::Quality(q) = &gate.definition {
            q.quality.validate(data.events())?;
        }
        let Some(geometry) = gate.geometry() else {
            continue;
        };
        geometry.shape.validate()?;
        if let Some(rule) = geometry.polygon_rule {
            rule.prepare(&geometry.shape)?;
        }
        if let Some(frame) = &geometry.ellipse_frame {
            frame.validate_against(&geometry.shape)?;
        }
        geometry.x_transform.validate()?;
        geometry.y_transform.validate()?;
        if geometry.x >= data.channels.len() || geometry.y >= data.channels.len() {
            return Err("Gate channel is out of range".into());
        }
        let owner = geometry
            .owner_plot_id
            .as_ref()
            .map(|id| {
                plots
                    .iter()
                    .find(|p| &p.id == id)
                    .ok_or("Gate owner plot does not exist")
            })
            .transpose()?;
        if owner.is_some_and(|p| p.kind == "spectrum") {
            return Err("Spectrum uses linked histogram markers, not owned geometric gates".into());
        }
        if geometry.dynamic_axes {
            let p = owner.ok_or("Dynamic gate requires an owner plot")?;
            if geometry.x != p.settings.x
                || geometry.y != p.settings.y
                || geometry.x_transform != p.settings.x_transform
                || geometry.y_transform != p.settings.y_transform
                || gate.parent_id != p.population_gate_id
            {
                return Err("Dynamic gate axes and population must match its owner plot".into());
            }
            if p.kind == "histogram" && !matches!(geometry.shape, Shape::Range { .. }) {
                return Err("Gate geometry is incompatible with its owner plot kind".into());
            }
        }
    }
    Ok(())
}
// Re-express saved thresholds when only the display transform changes. A channel
// change intentionally retargets the existing display geometry to the new channel.
#[derive(Clone, Copy)]
pub(crate) enum EllipseAxisOrder {
    Transform,
    Dialog,
    SyncRangeFirst,
    SyncTransformFirst,
    /// Immediate control updates retain canonical ellipse endpoints.
    ControlImmediate,
    /// Deferred control updates transform first, then reinterpret final bounds.
    ControlDeferred,
}

/// Express resolved viewport limits in another transform without changing their
/// raw thresholds. If an old/new domain cannot represent a limit (e.g. negative
/// values on Log10), use the actual resolved destination limit for that axis.
/// Fallback for transitions without a supplied intermediate viewport (including
/// the independent Asinh extension).
fn bounds_in_transform(
    bounds: [f64; 4],
    from: &PlotState,
    to: &PlotState,
    fallback: [f64; 4],
) -> [f64; 4] {
    let mut mapped = fallback;
    for (axis, old, new) in [
        (0, &from.settings.x_transform, &to.settings.x_transform),
        (2, &from.settings.y_transform, &to.settings.y_transform),
    ] {
        let convert = |v| old.inverse(v).and_then(|raw| new.forward(raw));
        if let (Ok(lo), Ok(hi)) = (convert(bounds[axis]), convert(bounds[axis + 1])) {
            if lo < hi && (hi - lo).is_finite() {
                mapped[axis] = lo;
                mapped[axis + 1] = hi;
            }
        }
    }
    mapped
}

pub(crate) fn reexpress_gates(
    gates: &mut [Gate],
    old: &PlotState,
    new: &PlotState,
    data: &Dataset,
    order: EllipseAxisOrder,
    intermediate: Option<&PlotState>,
) -> Result<(), String> {
    let x_changed =
        old.settings.x == new.settings.x && old.settings.x_transform != new.settings.x_transform;
    let y_changed =
        old.settings.y == new.settings.y && old.settings.y_transform != new.settings.y_transform;
    let transform_changed = x_changed || y_changed;
    let ranges_changed = old.axis_ranges != new.axis_ranges;
    if !transform_changed && !ranges_changed {
        return Ok(());
    }
    // Resolve viewports before editing any owned gate. Population masks can have
    // changed due to an earlier synchronized plot, but never due to this plot's
    // own gates (the metadata validator forbids that dependency cycle).
    let ellipse_bounds = if gates.iter().filter_map(|g| g.geometry()).any(|g| {
        g.dynamic_axes
            && g.owner_plot_id.as_deref() == Some(old.id.as_str())
            && matches!(g.shape, Shape::Ellipse { .. })
    }) {
        let masks = gate_masks(data, gates)?;
        Some((
            resolved_bounds(data, old, gates, &masks)?,
            resolved_bounds(data, new, gates, &masks)?,
        ))
    } else {
        None
    };
    let intermediate_bounds = if ellipse_bounds.is_some() {
        intermediate
            .map(|plot| resolved_bounds(data, plot, gates, &gate_masks(data, gates)?))
            .transpose()?
    } else {
        None
    };
    let nx = new.settings.x_transform.prepare()?;
    let ny = new.settings.y_transform.prepare()?;
    let x = |v: f64| -> Result<f64, String> {
        if x_changed {
            nx.forward(crate::numerics::raw_gate_boundary(
                &old.settings.x_transform,
                v,
            )?)
        } else {
            Ok(v)
        }
    };
    let y = |v: f64| -> Result<f64, String> {
        if y_changed {
            ny.forward(crate::numerics::raw_gate_boundary(
                &old.settings.y_transform,
                v,
            )?)
        } else {
            Ok(v)
        }
    };
    for g in gates
        .iter_mut()
        .filter_map(|g| g.geometry_mut())
        .filter(|g| g.dynamic_axes && g.owner_plot_id.as_deref() == Some(old.id.as_str()))
    {
        if crate::partition_gates::reexpress(&mut g.shape, x, y, x_changed, y_changed)? {
            g.x_transform = new.settings.x_transform.clone();
            g.y_transform = new.settings.y_transform.clone();
            g.x = new.settings.x;
            g.y = new.settings.y;
            continue;
        }
        match &mut g.shape {
            Shape::Quadrant { .. } => return Err("Invalid quadrant".into()),
            Shape::Rectangle {
                x_min,
                x_max,
                y_min,
                y_max,
            } => {
                *x_min = x(*x_min)?;
                *x_max = x(*x_max)?;
                *y_min = y(*y_min)?;
                *y_max = y(*y_max)?;
            }
            Shape::Range { min, max } => {
                *min = x(*min)?;
                *max = x(*max)?;
            }
            Shape::Polygon { vertices } => {
                for p in vertices {
                    p[0] = x(p[0])?;
                    p[1] = y(p[1])?;
                }
            }
            Shape::Ellipse { .. } => {
                let (old_bounds, new_bounds) = ellipse_bounds.unwrap();
                let mut frame = match &g.ellipse_frame {
                    Some(frame) => frame.rebase(old_bounds)?,
                    None => crate::ellipse_frame::EllipseFrame::from_shape(&g.shape, old_bounds)?,
                };
                if matches!(order, EllipseAxisOrder::ControlImmediate) {
                    frame.bounds = new_bounds;
                    g.shape = frame.shape()?;
                    g.ellipse_frame = Some(frame);
                    g.x_transform = new.settings.x_transform.clone();
                    g.y_transform = new.settings.y_transform.clone();
                    continue;
                }
                if !transform_changed {
                    // Keep the exact continuous shape, but commit the affine
                    // diameter orientation now. Deferring this until a later
                    // scale edit loses circle history after anisotropic zooms.
                    if matches!(order, EllipseAxisOrder::ControlDeferred) {
                        frame.bounds = new_bounds;
                        g.shape = frame.shape()?;
                        g.ellipse_frame = Some(frame);
                    } else {
                        g.ellipse_frame = Some(frame.rebase(new_bounds)?);
                    }
                    continue;
                }
                let mut destination = new_bounds;
                match order {
                    EllipseAxisOrder::Transform => {
                        destination = intermediate_bounds.unwrap_or(new_bounds);
                    }
                    EllipseAxisOrder::Dialog => {
                        // The combined properties dialog changes limits without
                        // affine ellipse remapping, then changes the type.
                        frame.bounds = intermediate_bounds.unwrap_or_else(|| {
                            bounds_in_transform(new_bounds, new, old, old_bounds)
                        });
                    }
                    EllipseAxisOrder::SyncRangeFirst => {
                        // SyncPlot(true) DOES affine-remap at the range step.
                        frame = frame.rebase(intermediate_bounds.unwrap_or_else(|| {
                            bounds_in_transform(new_bounds, new, old, old_bounds)
                        }))?;
                    }
                    EllipseAxisOrder::SyncTransformFirst => {
                        // SyncPlot(false) transforms in the recipient's own
                        // viewport, then zooms. The latter preserves geometry.
                        destination = intermediate_bounds.unwrap_or_else(|| {
                            bounds_in_transform(old_bounds, old, new, new_bounds)
                        });
                    }
                    EllipseAxisOrder::ControlDeferred => {
                        destination = intermediate_bounds.unwrap_or(new_bounds);
                    }
                    EllipseAxisOrder::ControlImmediate => unreachable!(),
                }
                // Replacing a channel retargets saved display geometry. If the
                // other axis changes scale in the same API edit, do not apply
                // the replaced channel's unrelated old transform to this axis.
                let linear = crate::numerics::Transform::Linear;
                let ox = if old.settings.x != new.settings.x {
                    &linear
                } else {
                    &old.settings.x_transform
                };
                let nx = if old.settings.x != new.settings.x {
                    &linear
                } else {
                    &new.settings.x_transform
                };
                let oy = if old.settings.y != new.settings.y {
                    &linear
                } else {
                    &old.settings.y_transform
                };
                let ny = if old.settings.y != new.settings.y {
                    &linear
                } else {
                    &new.settings.y_transform
                };
                let mut frame = frame.remap(ox, oy, nx, ny, destination, x_changed, y_changed)?;
                if matches!(order, EllipseAxisOrder::ControlDeferred) {
                    frame.bounds = new_bounds;
                    g.shape = frame.shape()?;
                    g.ellipse_frame = Some(frame);
                    g.x_transform = new.settings.x_transform.clone();
                    g.y_transform = new.settings.y_transform.clone();
                    continue;
                }
                g.shape = frame.shape()?;
                // A synchronized menu edit finishes with a pure range change.
                // Preserve its affine endpoint history as well as the shape.
                g.ellipse_frame = Some(frame.rebase(new_bounds)?);
            }
        }
        g.shape.validate()?;
        // Later recipient populations must see already-remapped geometry in its
        // new coordinate system, not new thresholds with the previous transform.
        g.x_transform = new.settings.x_transform.clone();
        g.y_transform = new.settings.y_transform.clone();
        g.x = new.settings.x;
        g.y = new.settings.y;
    }
    Ok(())
}

pub(crate) fn resolved_bounds(
    data: &Dataset,
    plot: &PlotState,
    gates: &[Gate],
    masks: &[GateMask],
) -> Result<[f64; 4], String> {
    let mut view_plot = plot.clone();
    // Selection affects highlighting only; an unavailable selected gate must not
    // make the coordinate frame of an otherwise available population unavailable.
    view_plot.selected_gate_id = None;
    let rendered = render_plot(data, "", &view_plot, gates, masks, 0)?;
    if rendered["available"] != true {
        return Err("Cannot map ellipse geometry on an unavailable plot".into());
    }
    serde_json::from_value(rendered["bounds"].clone()).map_err(|e| e.to_string())
}

/// Synchronize actual numeric axes of ordinary plots within one sample. Histogram
/// count axes and Spectrum's virtual axes are not detector-index aliases.
pub(crate) fn synchronize_axis_transforms(
    gates: &mut [Gate],
    plots: &mut [PlotState],
    source: &PlotState,
    data: &Dataset,
    range_first: bool,
) -> Result<(), String> {
    if source.kind == "spectrum" {
        return Ok(());
    }
    let masks = gate_masks(data, gates)?;
    let mut source_view = source.clone();
    source_view.selected_gate_id = None;
    let rendered = render_plot(data, "", &source_view, gates, &masks, 0)?;
    let bounds: [f64; 4] =
        serde_json::from_value(rendered["bounds"].clone()).map_err(|e| e.to_string())?;
    if rendered["available"] != true {
        return Err("Cannot synchronize ranges from an unavailable plot".into());
    }
    let x_range = source.axis_ranges.x.unwrap_or([
        source.settings.x_transform.inverse(bounds[0])?,
        source.settings.x_transform.inverse(bounds[1])?,
    ]);
    let y_range = if source.kind == "histogram" {
        [0., 1.]
    } else {
        source.axis_ranges.y.unwrap_or([
            source.settings.y_transform.inverse(bounds[2])?,
            source.settings.y_transform.inverse(bounds[3])?,
        ])
    };
    let transform_for = |channel: usize| {
        let name = data.channels.get(channel)?.name.as_str();
        if name.eq_ignore_ascii_case("time") {
            return None;
        }
        if channel == source.settings.x {
            Some((&source.settings.x_transform, x_range))
        } else if source.kind != "histogram" && channel == source.settings.y {
            Some((&source.settings.y_transform, y_range))
        } else {
            None
        }
    };
    for plot in plots
        .iter_mut()
        .filter(|p| p.id != source.id && p.kind != "spectrum")
    {
        if transform_for(plot.settings.x).is_none()
            && (plot.kind == "histogram" || transform_for(plot.settings.y).is_none())
        {
            continue;
        }
        let before = plot.clone();
        crate::plot_logicle::remember_current(plot);
        if let Some((transform, range)) = transform_for(plot.settings.x) {
            plot.settings.x_transform = transform.clone();
            plot.axis_ranges.x = Some(range);
            crate::plot_logicle::copy_setting(plot, source, plot.settings.x, transform);
        }
        if plot.kind != "histogram" {
            if let Some((transform, range)) = transform_for(plot.settings.y) {
                plot.settings.y_transform = transform.clone();
                plot.axis_ranges.y = Some(range);
                crate::plot_logicle::copy_setting(plot, source, plot.settings.y, transform);
            }
        }
        plot.axis_ranges.validate(plot)?;
        let intermediate = crate::axis_minima::prepare(
            &before,
            plot,
            data,
            gates,
            if range_first {
                crate::axis_minima::EditOrder::RangeFirst
            } else {
                crate::axis_minima::EditOrder::SyncTransformFirst
            },
        )?;
        plot.axis_ranges.validate(plot)?;
        reexpress_gates(
            gates,
            &before,
            plot,
            data,
            if range_first {
                EllipseAxisOrder::SyncRangeFirst
            } else {
                EllipseAxisOrder::SyncTransformFirst
            },
            intermediate.as_ref(),
        )?;
    }
    Ok(())
}
pub(crate) fn synchronize_dynamic(gates: &mut [Gate], plots: &[PlotState]) -> Result<(), String> {
    for gate in gates.iter_mut() {
        let Some(g) = gate.geometry_mut().filter(|g| g.dynamic_axes) else {
            continue;
        };
        if let Some(p) = plots
            .iter()
            .find(|p| Some(&p.id) == g.owner_plot_id.as_ref())
        {
            g.x = p.settings.x;
            g.y = p.settings.y;
            g.x_transform = p.settings.x_transform.clone();
            g.y_transform = p.settings.y_transform.clone();
            gate.parent_id = p.population_gate_id.clone();
        }
    }
    crate::logical_gates::refresh_parents(gates)
}

fn mask_for<'a>(
    id: Option<&str>,
    gates: &[Gate],
    masks: &'a [GateMask],
) -> Result<Option<&'a [bool]>, String> {
    id.map(|id| {
        let index = gates
            .iter()
            .position(|g| g.id == id)
            .ok_or("Population gate does not exist")?;
        masks[index].as_slice()
    })
    .transpose()
}
pub(crate) fn gate_summaries(sample: &Sample, masks: &[GateMask]) -> Vec<Value> {
    gate_summaries_indexed(sample, masks, &[])
}

fn gate_summaries_indexed(sample: &Sample, masks: &[GateMask], rows: &[Option<Vec<usize>>]) -> Vec<Value> {
    let data = sample.data();
    let totals = masks.iter().enumerate().map(|(i, mask)| {
        mask.as_slice().map(|m| rows.get(i).and_then(Option::as_ref)
            .map_or_else(|| m.iter().filter(|&&v| v).count(), Vec::len))
    }).collect::<Vec<_>>();
    let gates = &sample.gates;
    gates
        .iter()
        .enumerate()
        .map(|(i, g)| {
            let mut v = serde_json::to_value(g).unwrap();
            let (rename, delete) = crate::control_gates::gate_permissions(sample, &g.id);
            v["can_rename"] = json!(rename);
            v["can_delete"] = json!(delete);
            let counts = totals[i].clone().and_then(|count| {
                let parent = match &g.parent_id {
                    None => data.events(),
                    Some(id) => {
                        let j = gates.iter().position(|g| &g.id == id).ok_or("Population gate does not exist")?;
                        totals[j].clone()?
                    }
                };
                Ok((count, parent))
            });
            match counts {
                Ok((count, parent)) => {
                    v["available"] = json!(true);
                    v["unavailable_reason"] = Value::Null;
                    v["count"] = json!(count);
                    v["percent_parent"] = json!(if parent == 0 {
                        0.
                    } else {
                        100. * count as f64 / parent as f64
                    });
                    v["percent_total"] = json!(if data.events() == 0 {
                        0.
                    } else {
                        100. * count as f64 / data.events() as f64
                    });
                }
                Err(reason) => {
                    v["available"] = json!(false);
                    v["unavailable_reason"] = json!(reason);
                    for key in ["count", "percent_parent", "percent_total"] {
                        v[key] = Value::Null;
                    }
                }
            }
            v
        })
        .collect()
}
fn pad_bounds(bounds: &mut [f64; 4]) {
    for axis in [0, 2] {
        if !bounds[axis].is_finite() {
            bounds[axis] = 0.;
            bounds[axis + 1] = 1.;
        } else {
            let pad = ((bounds[axis + 1] - bounds[axis]).abs() * 0.04).max(0.01);
            bounds[axis] -= pad;
            bounds[axis + 1] += pad;
        }
    }
}
fn render_sample_plot(
    sample: &crate::session::Sample,
    plot: &PlotState,
    masks: &[GateMask],
    budget: usize,
    source_rows: Option<&[usize]>,
    projections: Option<&mut PlotProjections>,
    extents: Option<&mut crate::gate_interval::Extents>,
) -> Result<Value, String> {
    if plot.kind == "spectrum" {
        crate::spectrum_plot::render(sample, plot, masks)
    } else {
        let invalid = !sample.native_plot_axis_available(plot.settings.x)
            || (plot.kind != "histogram" && !sample.native_plot_axis_available(plot.settings.y));
        if invalid {
            return Ok(unavailable_plot(
                sample.data(),
                &sample.id,
                plot,
                "Native plot parameter is unavailable",
            ));
        }
        render_indexed_plot(
            sample.data(), &sample.id, plot, &sample.gates, masks, budget, 20_000,
            source_rows, projections, None, Some(sample.into()), extents,
        )
    }
}
fn unavailable_plot(data: &Dataset, sample_id: &str, plot: &PlotState, reason: &str) -> Value {
    json!({"plot_id":plot.id,"sample_id":sample_id,
        "available":false,"unavailable_reason":reason,"points":[],"indices":[],
        "total":data.events(),"sample_total":data.events(),"population_total":null,
        "shown":0,"sampled":0,"display_excluded":0,"bounds":[0.,1.,0.,1.],"histogram":null,
        "axis_ticks":{"x":[],"y":[]},"compact_axis_ticks":{"x":[],"y":[]}})
}
pub(crate) fn render_plot(
    data: &Dataset,
    sample_id: &str,
    plot: &PlotState,
    gates: &[Gate],
    masks: &[GateMask],
    budget: usize,
) -> Result<Value, String> {
    render_plot_with_limit(data, sample_id, plot, gates, masks, budget, 20_000)
}
/// Dedicated transient grids may use a different bounded display cap. Existing
/// persistent plots retain their 20,000-point limit through render_plot.
pub(crate) fn render_plot_with_limit(
    data: &Dataset,
    sample_id: &str,
    plot: &PlotState,
    gates: &[Gate],
    masks: &[GateMask],
    budget: usize,
    display_limit: usize,
) -> Result<Value, String> {
    render_indexed_plot(
        data, sample_id, plot, gates, masks, budget, display_limit, None, None, None, None, None,
    )
}

/// The preview dataset has already been filtered and transformed. Its local
/// row numbers must never be used directly to read acquisition metadata.
pub(crate) fn render_window_plot(
    data: &Dataset,
    sample: &Sample,
    plot: &PlotState,
    budget: usize,
    row: &dyn Fn(usize) -> usize,
) -> Result<Value, String> {
    let source = scale_detail::Acquisition { sample, row: Some(row) };
    render_indexed_plot(
        data, &sample.id, plot, &[], &[], budget, 50_000, None, None, None, Some(source), None,
    )
}

#[allow(clippy::too_many_arguments)]
fn render_indexed_plot(
    data: &Dataset,
    sample_id: &str,
    plot: &PlotState,
    gates: &[Gate],
    masks: &[GateMask],
    budget: usize,
    display_limit: usize,
    source_rows: Option<&[usize]>,
    projections: Option<&mut PlotProjections>,
    recent: Option<population_queries::RecentEvents>,
    source: Option<scale_detail::Acquisition<'_>>,
    extents: Option<&mut crate::gate_interval::Extents>,
) -> Result<Value, String> {
    use crate::gate_interval::Position;
    let p = &plot.settings;
    validate_settings(p, data)?;
    plot.axis_ranges.validate(plot)?;
    let required = if plot.kind == "histogram" {
        vec![p.x]
    } else {
        vec![p.x, p.y]
    };
    let inputs = data.require_channels(&required).and_then(|_| {
        Ok((
            mask_for(plot.population_gate_id.as_deref(), gates, masks)?,
            mask_for(plot.selected_gate_id.as_deref(), gates, masks)?,
        ))
    });
    let (population, selected) = match inputs {
        Ok(inputs) => inputs,
        Err(reason) => return Ok(unavailable_plot(data, sample_id, plot, &reason)),
    };
    let tx = p.x_transform.prepare()?;
    let ty = p.y_transform.prepare()?;
    let full_total = source_rows.map_or_else(
        || population.map_or(data.events(), |m| m.iter().filter(|v| **v).count()),
        <[usize]>::len,
    );
    // Choose the last matching acquisition ranks before preview sampling or
    // coordinate rejection. Automatic axes still span the complete population.
    let total = recent.map_or(full_total, |r| r.size(full_total));
    let skip = full_total - total;
    let in_population = |i: &usize| population.is_none_or(|m| m[*i]);
    let mut bounds = [
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
    ];
    let mut histogram = Value::Null;
    let sampled = if plot.kind == "histogram" {
        total
    } else {
        total.min(p.max_points).min(display_limit).min(budget)
    };
    let display_excluded;
    let mut points = Vec::new();
    let mut indices = Vec::new();
    let x_axis = (&p.x_transform, &tx, data.columns[p.x].as_slice());
    let y_axis = (&p.y_transform, &ty, data.columns[p.y].as_slice());
    // Transient previews may contain a bounded subset of rows. Never read
    // acquisition columns using their row numbers.
    let source = source.filter(|_| budget > 0);
    let mut detail = scale_detail::ScaleDetail::new(source, plot, data);
    let mut auto_accepted = 0;
    if plot.kind == "histogram" {
        let mut included = 0;
        if let Some((extrema, count)) = crate::gate_interval::extent(x_axis, None, population) {
            bounds = extrema;
            included = count;
        } else {
            for i in (0..data.events()).filter(in_population) {
                if let Ok(x) = tx.forward(data.columns[p.x][i] as f64) {
                    bounds[0] = bounds[0].min(x);
                    bounds[1] = bounds[1].max(x);
                    included += 1;
                }
            }
        }
        if included == 0 {
            bounds[0] = 0.;
            bounds[1] = 1.;
        } else if bounds[0] == bounds[1] {
            bounds[0] -= 0.5;
            bounds[1] += 0.5;
        }
        if let Some([lo, hi]) = plot.axis_ranges.display_x(&p.x_transform)? {
            bounds[0] = lo;
            bounds[1] = hi;
        }
        let lo = bounds[0];
        let width = (bounds[1] - lo) / 128.;
        let mut counts = [0usize; 128];
        display_excluded = total - included;
        included = 0;
        let cuts = crate::gate_interval::HistogramCuts::new(&p.x_transform, &tx, lo, bounds[1]);
        for i in (0..data.events()).filter(in_population) {
            let raw = data.columns[p.x][i];
            let bucket = if !crate::gate_interval::accepts(&p.x_transform, raw) {
                Err(Position::Invalid)
            } else if let Some(bin) = cuts.as_ref().and_then(|cuts| cuts.classify(raw)) {
                bin
            } else {
                match tx.forward(raw as f64) {
                    Ok(x) if x < lo => Err(Position::Below),
                    Ok(x) if x > bounds[1] => Err(Position::Above),
                    Ok(x) => Ok((((x - lo) / width) as usize).min(127)),
                    Err(_) => Err(Position::Invalid),
                }
            };
            let position = match bucket {
                Ok(bin) => {
                    included += 1;
                    counts[bin] += 1;
                    Position::Inside
                }
                Err(position) => position,
            };
            if source.is_some() {
                detail.observe(i, position, Position::Inside);
            }
        }
        bounds[2] = 0.;
        bounds[3] = (counts.iter().max().copied().unwrap_or(0) as f64 * 1.05).max(1.);
        let bins:Vec<_>=counts.iter().enumerate().map(|(i,count)|json!({"x0":lo+i as f64*width,"x1":lo+(i+1)as f64*width,"count":count})).collect();
        histogram = json!({"bins":bins,"included":included,"excluded":total-included,
            "range_excluded":total-included-display_excluded,"transform_excluded":display_excluded});
    } else {
        // Explicit ranges replace BOTH padded extents below. Computing them
        // first would run two (potentially Logicle) solves on every event.
        // Partial auto ranges still require joint validity over the population.
        if plot.axis_ranges.x.is_none() || plot.axis_ranges.y.is_none() {
            let extrema = match (source_rows, population, extents) {
                (Some(rows), _, _) => crate::gate_interval::extent_rows(x_axis, Some(y_axis), rows.iter().copied()),
                (_, None, Some(cache)) => cache.full(p.x, p.y, x_axis, y_axis)
                    .or_else(|| crate::gate_interval::extent(x_axis, Some(y_axis), None)),
                _ => crate::gate_interval::extent(x_axis, Some(y_axis), population),
            };
            if let Some((extrema, count)) = extrema {
                bounds = extrema;
                auto_accepted = count;
            } else {
                for i in (0..data.events()).filter(in_population) {
                    if let (Ok(x), Ok(y)) = (
                        tx.forward(data.columns[p.x][i] as f64),
                        ty.forward(data.columns[p.y][i] as f64),
                    ) {
                        auto_accepted += 1;
                        bounds[0] = bounds[0].min(x);
                        bounds[1] = bounds[1].max(x);
                        bounds[2] = bounds[2].min(y);
                        bounds[3] = bounds[3].max(y);
                    }
                }
            }
        }
        let ranks = preview_indices(total, p.max_points.min(display_limit).min(budget));
        let mut rows = (0..data.events()).filter(in_population).enumerate();
        let mut uncached = PlotProjections::default();
        let cache = projections.unwrap_or(&mut uncached);
        let (xp, yp) = if let Some(index) = source_rows {
            (cache.register(&p.x_transform, &tx, &data.columns[p.x], index),
             cache.register(&p.y_transform, &ty, &data.columns[p.y], index))
        } else { (None, None) };
        points.reserve_exact(ranks.len());
        indices.reserve_exact(ranks.len());
        for rank in ranks {
            let rank = rank + skip;
            let i = if let Some(index) = source_rows {
                index[rank]
            } else if population.is_some() {
                let Some((_, i)) = rows.find(|&(r, _)| r == rank) else {
                    break;
                };
                i
            } else {
                rank
            };
            if let (Some(x), Some(y)) = (
                cache.project(xp, &tx, data.columns[p.x][i]),
                cache.project(yp, &ty, data.columns[p.y][i]),
            ) {
                bounds[0] = bounds[0].min(x);
                bounds[1] = bounds[1].max(x);
                bounds[2] = bounds[2].min(y);
                bounds[3] = bounds[3].max(y);
                points.push(Value::Array(vec![x.into(), y.into(), selected.is_none_or(|m| m[i]).into()]));
                indices.push(Value::from(i));
            }
        }
        pad_bounds(&mut bounds);
        display_excluded = sampled - points.len();
    }
    plot.axis_ranges.apply(plot, &mut bounds)?;
    let raw_bounds = [
        p.x_transform.inverse(bounds[0]).ok(),
        p.x_transform.inverse(bounds[1]).ok(),
        if plot.kind == "histogram" {
            Some(bounds[2])
        } else {
            p.y_transform.inverse(bounds[2]).ok()
        },
        if plot.kind == "histogram" {
            Some(bounds[3])
        } else {
            p.y_transform.inverse(bounds[3]).ok()
        },
    ];
    let y_transform = if plot.kind == "histogram" {
        &crate::numerics::Transform::Linear
    } else {
        &p.y_transform
    };
    let axis_ticks = |count| {
        json!({
            "x":crate::plot_axis_ticks::ticks(&p.x_transform, [bounds[0],bounds[1]], count),
            "y":crate::plot_axis_ticks::ticks(y_transform, [bounds[2],bounds[3]], count)
        })
    };
    let mut result = json!({"available":true,"unavailable_reason":null,"plot_id":plot.id,"sample_id":sample_id,"total":data.events(),"sample_total":data.events(),"population_total":total,"shown":points.len(),"sampled":sampled,"display_excluded":display_excluded,"bounds":bounds,"raw_bounds":raw_bounds,"histogram":histogram,"axis_ticks":axis_ticks(5),"compact_axis_ticks":axis_ticks(3)});
    // Move large arrays into each envelope. json! serializes existing Values
    // recursively, allocating a fresh vector for every point on each pass.
    result["points"] = Value::Array(points);
    result["indices"] = Value::Array(indices);
    if recent.is_some() {
        result["full_population_total"] = json!(full_total);
    }
    if budget > 0 && matches!(plot.kind.as_str(), "scatter" | "density") {
        let all_inside = plot.axis_ranges.is_auto() && auto_accepted == full_total;
        let outside = if source.is_none() && plot.axis_ranges.is_auto() && (skip == 0 || all_inside) {
            full_total - auto_accepted
        } else {
            detail.scatter(x_axis, y_axis, bounds, population, source_rows, total, all_inside);
            detail.outside
        };
        result["scale_counts"] = json!({"outside":outside, "total":total});
    }
    if plot.kind == "contour" && budget > 0 {
        // Contours use the entire population supplied to this renderer, not
        // the scatter-point drawing budget. Bivariate supplies its accepted
        // tail dataset; ordinary plots supply full sample/population events.
        // A zero budget is also used by internal viewport-only queries.
        let mut transform_excluded = 0usize;
        let coordinates = (0..data.events()).filter(in_population).skip(skip).filter_map(|i| {
            let x = tx.forward(data.columns[p.x][i] as f64).ok();
            let y = ty.forward(data.columns[p.y][i] as f64).ok();
            if source.is_some() {
                detail.observe(
                    i,
                    scale_detail::contour_position(x, bounds[0], bounds[1]),
                    scale_detail::contour_position(y, bounds[2], bounds[3]),
                );
            }
            match (x, y) {
                (Some(x), Some(y)) => Some([x, y]),
                _ => {
                    transform_excluded += 1;
                    None
                }
            }
        });
        let contours = crate::contour::contour(coordinates, bounds, plot.contour_percent)?;
        result["contour"] = serde_json::to_value(contours).map_err(|e| e.to_string())?;
        result["contour"]["population_total"] = json!(total);
        result["contour"]["transform_excluded"] = json!(transform_excluded);
    }
    if source.is_some() {
        result["scale_detail"] = detail.value(total);
    }
    Ok(result)
}
pub fn is_plot_command(command: &str) -> bool {
    matches!(
        command,
        "create_plot"
            | "duplicate_plot"
            | "activate_plot"
            | "set_plot"
            | "set_plot_axes"
            | "set_plot_population"
            | "set_plot_visible"
            | "delete_plot"
            | "delete_plots"
            | "reorder_plots"
            | "plot_view"
            | "plot_delete_impact"
            | "plot_kind_impact"
            | "set_spectrum_gate_range"
    )
}
pub(crate) fn next_active(plots: &[PlotState], active: &mut Option<String>) {
    if !plots
        .iter()
        .any(|p| p.visible && Some(&p.id) == active.as_ref())
    {
        *active = plots
            .iter()
            .filter(|p| p.visible)
            .min_by_key(|p| p.order)
            .map(|p| p.id.clone());
    }
}
// NovoExpress retains 1D gates during plot type changes. Crossing the 1D/2D
// boundary removes owned 2D gates; a 2D-to-2D change retains every gate.
fn incompatible_gates(gates: &[Gate], plot: &PlotState, kind: &str) -> HashSet<String> {
    gates
        .iter()
        .filter(|g| {
            plot.kind != kind
                && g.owner_plot_id() == Some(plot.id.as_str())
                && (kind == "spectrum"
                    || ((plot.kind == "histogram" || kind == "histogram")
                        && !g
                            .geometry()
                            .is_some_and(|g| matches!(g.shape, Shape::Range { .. }))))
        })
        .map(|g| g.id.clone())
        .collect()
}
pub(crate) fn removed_with_legacy(gates: &[Gate], initial: HashSet<String>) -> HashSet<String> {
    let mut remove = initial;
    loop {
        let before = remove.len();
        for g in gates {
            if (g.geometry().is_some()
                && !g.dynamic_axes()
                && g.parent_id.as_ref().is_some_and(|id| remove.contains(id)))
                || g.logic()
                    .is_some_and(|logic| logic.operands().any(|id| remove.contains(id)))
            {
                remove.insert(g.id.clone());
            }
        }
        if remove.len() == before {
            break;
        }
    }
    remove
}
pub(crate) fn reset_removed_references(plots: &mut [PlotState], remove: &HashSet<String>) {
    for p in plots {
        if let Some(m) = p.spectrum.as_mut().and_then(|s| s.markers.as_mut()) {
            if m.negative_gate_id
                .as_ref()
                .is_some_and(|id| remove.contains(id))
            {
                m.negative_gate_id = None;
            }
            if m.positive_gate_id
                .as_ref()
                .is_some_and(|id| remove.contains(id))
            {
                m.positive_gate_id = None;
            }
        }
        if p.population_gate_id
            .as_ref()
            .is_some_and(|id| remove.contains(id))
        {
            p.population_gate_id = None;
        }
        if p.selected_gate_id
            .as_ref()
            .is_some_and(|id| remove.contains(id))
        {
            p.selected_gate_id = None;
        }
    }
}
impl Session {
    pub(crate) fn resolve_plot(&self, id: Option<&str>) -> Result<(usize, &PlotState), String> {
        let id = id
            .or_else(|| self.active().ok().and_then(|s| s.active_plot_id.as_deref()))
            .ok_or("No active plot")?;
        self.samples
            .iter()
            .enumerate()
            .find_map(|(i, s)| s.plots.iter().find(|p| p.id == id).map(|p| (i, p)))
            .ok_or("Plot does not exist".into())
    }
    pub(crate) fn dispatch_plot(
        &mut self,
        command: &str,
        payload: Value,
        previous: Option<&PreviousView>,
    ) -> Result<Value, String> {
        if command == "delete_plots" {
            return plot_removal::delete(self, payload);
        }
        let mut payload = payload;
        let mut logicle_edit = None;
        let mut second_logicle = None;
        let mut viewport_only = false;
        let mut synchronize_scale = None;
        if command == "set_plot_axes" {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct AxisEdit {
                #[serde(default)]
                local_viewport: bool,
                #[serde(default)]
                synchronize_scale: Option<bool>,
                plot_id: String,
                settings: PlotSettings,
                #[serde(default)]
                axis_ranges: Option<crate::axis_ranges::AxisRanges>,
                #[serde(default)]
                display_ranges: Option<crate::axis_ranges::AxisRanges>,
                #[serde(default)]
                logicle: Option<crate::plot_logicle::LogicleEdit>,
                #[serde(default)]
                logicle_pair: Option<[crate::plot_logicle::LogicleEdit; 2]>,
            }
            let mut input: AxisEdit =
                serde_json::from_value(payload.clone()).map_err(|e| e.to_string())?;
            // A two-row dialog is one history entry. Do not accept competing
            // writes to one detector, stale settings, or a partial pair.
            if let Some([x, y]) = input.logicle_pair {
                use crate::plot_logicle::{Axis, LogicleEdit::*};
                let (_, plot) = self.resolve_plot(Some(&input.plot_id))?;
                if input.logicle.is_some()
                    || plot.kind == "histogram"
                    || plot.kind == "spectrum"
                    || input.settings != plot.settings
                    || plot.settings.x == plot.settings.y
                    || !matches!(x, Automatic { axis: Axis::X } | BelowZero { axis: Axis::X, .. })
                    || !matches!(y, Automatic { axis: Axis::Y } | BelowZero { axis: Axis::Y, .. })
                {
                    return Err("Expected distinct X and Y Bi settings for the current plot".into());
                }
                input.logicle = Some(x);
                second_logicle = Some(y);
            } else if payload.get("logicle_pair").is_some() {
                return Err("Expected two Bi settings".into());
            }
            if input.plot_id.is_empty() {
                return Err("Missing plot_id".into());
            }
            synchronize_scale = input.synchronize_scale;
            if payload.get("synchronize_scale").is_some() && synchronize_scale.is_none() {
                return Err("synchronize_scale must be a boolean".into());
            }
            if input.local_viewport && synchronize_scale == Some(true) {
                return Err("Cannot synchronize a local viewport".into());
            }
            if input.local_viewport || synchronize_scale.is_some() {
                let (_, plot) = self.resolve_plot(Some(&input.plot_id))?;
                if plot.kind == "spectrum" {
                    return Err("Not an ordinary plot".into());
                }
                let same_settings = input.settings == plot.settings && input.logicle.is_none();
                if input.local_viewport && (!same_settings
                    || (input.axis_ranges.is_none() && input.display_ranges.is_none())) {
                    return Err("Expected a range-only edit".into());
                }
                viewport_only = same_settings;
            }
            input.settings.x_transform.validate()?;
            input.settings.y_transform.validate()?;
            // Pointer gestures are measured in display space. Convert only moved axes,
            // using the same inverse (including Logicle) that generated the visible ticks.
            if let Some(display) = input.display_ranges {
                let (_, plot) = self.resolve_plot(Some(&input.plot_id))?;
                if display.is_auto()
                    || input.axis_ranges.is_some()
                    || input.logicle.is_some()
                    || input.settings != plot.settings
                    || plot.kind == "spectrum"
                {
                    return Err("Invalid or stale plot viewport".into());
                }
                let mut ranges = plot.axis_ranges.clone();
                if let Some([lo, hi]) = display.x {
                    let x = &plot.settings.x_transform;
                    ranges.x = Some([x.inverse(lo)?, x.inverse(hi)?]);
                }
                if let Some([lo, hi]) = display.y {
                    let y = &plot.settings.y_transform;
                    ranges.y = Some(if plot.kind == "histogram" {
                        [lo, hi]
                    } else {
                        [y.inverse(lo)?, y.inverse(hi)?]
                    });
                }
                ranges.validate(plot)?;
                payload["axis_ranges"] = json!(ranges);
            }
            logicle_edit = input.logicle;
        }
        if command == "set_spectrum_gate_range" {
            let (i, p) = self.resolve_plot(payload["plot_id"].as_str())?;
            let id = payload["gate_id"].as_str().ok_or("Missing gate_id")?;
            let shape = crate::spectrum_plot::edited_shape(
                &self.samples[i],
                p,
                id,
                payload["min"].as_f64().ok_or("Missing marker min")?,
                payload["max"].as_f64().ok_or("Missing marker max")?,
            )?;
            return self.dispatch_gate("set_gate", json!({"id":id,"shape":shape}), None);
        }
        if command == "plot_view" {
            let (i, p) = self.resolve_plot(payload["plot_id"].as_str())?;
            let s = &self.samples[i];
            let masks = s.masks()?;
            let mut data = render_sample_plot(s, p, &masks, 20_000, None, None, None)?;
            if data["spectrum"].is_object() {
                data["spectrum"]["emission"] = self.spectrum_emission_view(s, p);
            }
            return Ok(
                json!({"id":p.id,"sample_id":s.id,"data":data,"gates":gate_summaries(s,&masks).into_iter().filter(|g|g.get("logic").is_none() && (g["owner_plot_id"]==p.id || g["owner_plot_id"].is_null())).collect::<Vec<_>>()}),
            );
        }
        let index = if matches!(command, "create_plot" | "reorder_plots") {
            let id = payload["sample_id"]
                .as_str()
                .or(self.active_id.as_deref())
                .ok_or("No active sample")?;
            self.samples
                .iter()
                .position(|s| s.id == id)
                .ok_or("Sample does not exist")?
        } else {
            self.resolve_plot(Some(payload["plot_id"].as_str().ok_or("Missing plot_id")?))?
                .0
        };
        let sample = &self.samples[index];
        if command == "plot_kind_impact" {
            let p = sample
                .plots
                .iter()
                .find(|p| payload["plot_id"] == p.id)
                .unwrap();
            let kind = payload["kind"].as_str().ok_or("Invalid plot kind")?;
            if !["scatter", "density", "contour", "histogram", "spectrum"].contains(&kind) {
                return Err("Unsupported plot kind".into());
            }
            let owned = incompatible_gates(&sample.gates, p, kind);
            let remove = removed_with_legacy(&sample.gates, owned.clone());
            return Ok(
                json!({"plot_id":p.id,"sample_id":sample.id,"from_kind":p.kind,"to_kind":kind,
                "requires_confirmation":!remove.is_empty(),
                "dependent_logical_gate_ids":sample.gates.iter().filter(|g|g.logic().is_some()&&remove.contains(&g.id)).map(|g|&g.id).collect::<Vec<_>>(),
                "owned_gate_ids":sample.gates.iter().filter(|g|owned.contains(&g.id)).map(|g|&g.id).collect::<Vec<_>>(),
                "legacy_descendant_gate_ids":sample.gates.iter().filter(|g|remove.contains(&g.id)&&!owned.contains(&g.id)&&g.logic().is_none()).map(|g|&g.id).collect::<Vec<_>>(),
                "dependent_plot_ids":sample.plots.iter().filter(|p|p.population_gate_id.as_ref().is_some_and(|g|remove.contains(g))).map(|p|&p.id).collect::<Vec<_>>() }),
            );
        }
        let mut plots = sample.plots.clone();
        let mut gates = sample.gates.clone();
        let mut active = sample.active_plot_id.clone();
        let pos = payload["plot_id"]
            .as_str()
            .and_then(|id| plots.iter().position(|p| p.id == id));
        // Allocation changes only next_id; restore it on every failed metadata transaction.
        let next_id = self.next_id;
        let before = crate::edit_history::EditSnapshot::capture(&self.samples[index]);
        let result = (|| -> Result<(), String> {
            match command {
                "set_plot_axes" if viewport_only => {
                    let i = pos.ok_or("Plot does not exist")?;
                    let ranges = match payload.get("axis_ranges") {
                        None => return Ok(()),
                        Some(Value::Null) => Default::default(),
                        Some(value) => serde_json::from_value(value.clone()).map_err(|e| e.to_string())?,
                    };
                    scale::viewport(&mut plots[i], ranges)?;
                    if synchronize_scale == Some(true) {
                        let source = plots[i].clone();
                        viewport_only = !scale::synchronize(
                            &mut gates,
                            &mut plots,
                            &before.plots[i],
                            &source,
                            self.samples[index].data(),
                            true,
                        )?;
                    }
                }
                "create_plot" => {
                    let parameter_selection = payload
                        .get("parameter_selection")
                        .map(|v| {
                            v.as_str()
                                .ok_or("New plot parameter selection must be height or area")
                        })
                        .transpose()?;
                    if parameter_selection.is_some()
                        && (payload.get("settings").is_some()
                            || payload.get("axis_ranges").is_some()
                            || payload["axis_initialization"] == "explicit")
                    {
                        return Err(
                            "Automatic parameter selection cannot override explicit axes".into(),
                        );
                    }
                    let initialize_axes = match payload.get("axis_initialization") {
                        None => {
                            payload.get("settings").is_none()
                                && payload.get("axis_ranges").is_none()
                        }
                        Some(Value::String(mode)) if mode == "references" => true,
                        Some(Value::String(mode)) if mode == "explicit" => false,
                        _ => {
                            return Err("Axis initialization must be references or explicit".into())
                        }
                    };
                    if initialize_axes && payload.get("axis_ranges").is_some() {
                        return Err(
                            "Reference initialization cannot override explicit axis ranges".into(),
                        );
                    }
                    let settings = if let Some(v) = payload.get("settings") {
                        serde_json::from_value(v.clone()).map_err(|e| e.to_string())?
                    } else {
                        self.samples[index].settings.clone()
                    };
                    let mut p = PlotState::new(
                        self.id("p"),
                        payload["name"].as_str().unwrap_or("New plot").into(),
                        settings,
                        plots.len(),
                    );
                    if let Some(v) = payload.get("kind") {
                        p.kind = v.as_str().ok_or("Invalid plot kind")?.into();
                    }
                    if let Some(v) = payload.get("contour_percent") {
                        p.contour_percent =
                            serde_json::from_value(v.clone()).map_err(|e| e.to_string())?;
                    }
                    if let Some(v) = payload.get("show_outliers") {
                        p.show_outliers = v.as_bool().ok_or("Show outliers must be a boolean")?;
                    }
                    if let Some(v) = payload.get("population_gate_id") {
                        p.population_gate_id =
                            serde_json::from_value(v.clone()).map_err(|e| e.to_string())?;
                    }
                    if let Some(preference) = parameter_selection {
                        let (x, y) = crate::new_plot_selection::parameters(
                            self.samples[index].data(),
                            &plots,
                            &p.kind,
                            preference,
                            &self.samples[index].native_hidden_channel_indices(),
                        )?;
                        p.settings.x = x;
                        p.settings.y = y;
                        p.settings.x_transform = crate::numerics::Transform::Linear;
                        p.settings.y_transform = crate::numerics::Transform::Linear;
                        if payload.get("population_gate_id").is_none() {
                            p.population_gate_id =
                                crate::new_plot_selection::population(&plots, &gates);
                        }
                    }
                    if p.kind == "spectrum" {
                        p.spectrum = Some(if let Some(v) = payload.get("spectrum") {
                            serde_json::from_value(v.clone()).map_err(|e| e.to_string())?
                        } else {
                            crate::spectrum_plot::SpectrumSettings::default_for(
                                self.samples[index].base_data(),
                            )?
                        });
                    } else if payload.get("spectrum").is_some_and(|v| !v.is_null()) {
                        return Err("Spectrum configuration requires Spectrum plot kind".into());
                    }
                    if let Some(value) = payload.get("axis_ranges") {
                        p.axis_ranges = if value.is_null() {
                            Default::default()
                        } else {
                            serde_json::from_value(value.clone()).map_err(|e| e.to_string())?
                        };
                    }
                    if initialize_axes && p.kind != "spectrum" {
                        crate::plot_axis_initialization::initialize(
                            &mut p,
                            &plots,
                            self.samples[index].data(),
                            &gates,
                            self.emission_axis_preferences.reuse_across_populations,
                        )?;
                    } else if p.kind == "spectrum" && payload["axis_initialization"] == "references"
                    {
                        return Err("Reference initialization requires an ordinary plot".into());
                    }
                    active = Some(p.id.clone());
                    plots.push(p);
                }
                "duplicate_plot" => {
                    let mut p = plots[pos.unwrap()].clone();
                    p.id = self.id("p");
                    p.name = format!("{} copy", p.name);
                    p.order = plots.len();
                    p.selected_gate_id = None;
                    p.visible = true;
                    active = Some(p.id.clone());
                    plots.push(p);
                }
                "activate_plot" => {
                    let p = &mut plots[pos.unwrap()];
                    p.visible = true;
                    active = Some(p.id.clone());
                }
                "set_plot" | "set_plot_axes" => {
                    if payload
                        .get("name")
                        .is_some_and(|name| name != &plots[pos.unwrap()].name)
                        && crate::control_gates::protected_plot(
                            &self.samples[index],
                            &plots[pos.unwrap()].id,
                        )
                    {
                        return Err("Control plots cannot be renamed".into());
                    }
                    if let Some(kind) = payload.get("kind") {
                        let kind = kind.as_str().ok_or("Invalid plot kind")?;
                        if !crate::control_gates::allowed_plot_kinds(
                            &self.samples[index],
                            &plots[pos.unwrap()].id,
                        )
                        .contains(&kind)
                        {
                            return Err("This plot type is unavailable for the control role".into());
                        }
                        if !["scatter", "density", "contour", "histogram", "spectrum"]
                            .contains(&kind)
                        {
                            return Err("Unsupported plot kind".into());
                        }
                        let remove = removed_with_legacy(
                            &gates,
                            incompatible_gates(&gates, &plots[pos.unwrap()], kind),
                        );
                        if !remove.is_empty() {
                            if payload["dependency_policy"] != "reset_populations" {
                                return Err("Changing plot kind requires dependency_policy=reset_populations".into());
                            }
                            gates.retain(|g| !remove.contains(&g.id));
                            reset_removed_references(&mut plots, &remove);
                        }
                    }
                    let return_from_histogram = plots[pos.unwrap()].kind == "histogram"
                        && payload["kind"]
                            .as_str()
                            .is_some_and(|k| ["scatter", "density", "contour"].contains(&k))
                        && payload.get("settings").is_none()
                        && payload.get("axis_ranges").is_none();
                    let return_peers = return_from_histogram.then(|| plots.clone());
                    let p = &mut plots[pos.unwrap()];
                    let old = p.clone();
                    if let Some(v) = payload.get("settings") {
                        p.settings =
                            serde_json::from_value(v.clone()).map_err(|e| e.to_string())?;
                    }
                    if let Some(v) = payload.get("kind") {
                        p.kind = v.as_str().ok_or("Invalid plot kind")?.into();
                    }
                    if let Some(v) = payload.get("contour_percent") {
                        p.contour_percent =
                            serde_json::from_value(v.clone()).map_err(|e| e.to_string())?;
                    }
                    if let Some(v) = payload.get("show_outliers") {
                        p.show_outliers = v.as_bool().ok_or("Show outliers must be a boolean")?;
                    }
                    if let Some(v) = payload.get("name") {
                        p.name = v.as_str().ok_or("Invalid plot name")?.into();
                    }
                    let remember_logicle = old.settings != p.settings || logicle_edit.is_some();
                    let remembered_axes = if synchronize_scale.is_some() && second_logicle.is_none() {
                        scale::setting_edits(&old, p, logicle_edit.as_ref())
                    } else {
                        [true, true]
                    };
                    if remember_logicle {
                        let mut previous = old.clone();
                        crate::plot_logicle::remember_axes(&mut previous, remembered_axes);
                        p.logicle_settings = previous.logicle_settings;
                    }
                    if p.kind == "spectrum" {
                        if let Some(v) = payload.get("spectrum") {
                            p.spectrum =
                                Some(serde_json::from_value(v.clone()).map_err(|e| e.to_string())?);
                        } else if p.spectrum.is_none() {
                            p.spectrum = Some(crate::spectrum_plot::SpectrumSettings::default_for(
                                self.samples[index].base_data(),
                            )?);
                        }
                    } else {
                        if payload.get("spectrum").is_some_and(|v| !v.is_null()) {
                            return Err("Spectrum configuration requires Spectrum plot kind".into());
                        }
                        p.spectrum = None;
                    }
                    if old.settings.x != p.settings.x {
                        p.axis_ranges.x = None;
                        p.axis_minima.x = Default::default();
                    }
                    if old.settings.y != p.settings.y || !same_y_axis_role(&old.kind, &p.kind) {
                        p.axis_ranges.y = None;
                        p.axis_minima.y = Default::default();
                    }
                    if p.kind == "spectrum" || old.kind == "spectrum" {
                        p.axis_ranges = Default::default();
                        p.axis_minima = Default::default();
                    }
                    if let Some(peers) = &return_peers {
                        crate::plot_axis_initialization::restore(
                            p,
                            &old,
                            peers,
                            self.samples[index].data(),
                            &gates,
                            self.emission_axis_preferences.reuse_across_populations,
                        )?;
                    }
                    if let Some(value) = payload.get("axis_ranges") {
                        p.axis_ranges = if value.is_null() {
                            Default::default()
                        } else {
                            serde_json::from_value(value.clone()).map_err(|e| e.to_string())?
                        };
                    }
                    // Compute both transforms against the original population
                    // before range validation, gate reprojection and peer sync.
                    let mut masks = None;
                    for edit in logicle_edit.iter().chain(second_logicle.iter()) {
                        crate::plot_logicle::apply(
                            p,
                            &old,
                            self.samples[index].data(),
                            &gates,
                            self.samples[index].compensation_control
                                || !self.samples[index].control_gate_groups.is_empty()
                                || self.spectral_specimens.iter().any(|specimen| {
                                    specimen.config.members.iter().any(|member| {
                                        member.sample_id == self.samples[index].id
                                            && !member.own_sources.is_empty()
                                    })
                                }),
                            edit,
                            &mut masks,
                        )?;
                    }
                    if remember_logicle {
                        crate::plot_logicle::remember_axes(p, remembered_axes);
                    }
                    let setting_dialog = matches!(
                        logicle_edit,
                        Some(
                            crate::plot_logicle::LogicleEdit::BelowZero { .. }
                                | crate::plot_logicle::LogicleEdit::Automatic { .. }
                        )
                    );
                    let explicit_ranges = payload.get("axis_ranges").is_some();
                    let range_first = explicit_ranges || setting_dialog || return_from_histogram;
                    // A Logicle reset may resolve to the existing transform.
                    // Its viewport and below-zero label still travel together,
                    // but no gate should be reprojected in this case.
                    viewport_only = synchronize_scale.is_some() && old.settings == p.settings;
                    let intermediate = if viewport_only {
                        let ranges = std::mem::replace(&mut p.axis_ranges, old.axis_ranges.clone());
                        scale::viewport(p, ranges)?;
                        None
                    } else if !return_from_histogram
                        && (command == "set_plot_axes" || !p.axis_minima.is_empty())
                    {
                        let edited = if synchronize_scale.is_some() {
                            scale::changed(&old, p)
                        } else {
                            [true, true]
                        };
                        crate::axis_minima::prepare_axes(
                            &old,
                            p,
                            self.samples[index].data(),
                            &gates,
                            if setting_dialog && !explicit_ranges {
                                crate::axis_minima::EditOrder::Settings
                            } else if range_first {
                                crate::axis_minima::EditOrder::RangeFirst
                            } else {
                                crate::axis_minima::EditOrder::Menu
                            },
                            edited,
                        )?
                    } else {
                        None
                    };
                    p.axis_ranges.validate(p)?;
                    if !viewport_only {
                        reexpress_gates(
                            &mut gates,
                            &old,
                            p,
                            self.samples[index].data(),
                            if range_first {
                                EllipseAxisOrder::Dialog
                            } else {
                                EllipseAxisOrder::Transform
                            },
                            intermediate.as_ref(),
                        )?;
                    }
                    let changed_transform = old.settings.x == p.settings.x
                        && old.settings.y == p.settings.y
                        && (old.axis_ranges != p.axis_ranges
                            || (logicle_edit.is_some()
                                && old.logicle_settings != p.logicle_settings)
                            || old.settings.x_transform != p.settings.x_transform
                            || (p.kind != "histogram"
                                && old.settings.y_transform != p.settings.y_transform));
                    if synchronize_scale == Some(true) {
                        let source = p.clone();
                        if !viewport_only {
                            synchronize_dynamic(&mut gates, &plots)?;
                        }
                        let remapped = scale::synchronize(
                            &mut gates,
                            &mut plots,
                            &old,
                            &source,
                            self.samples[index].data(),
                            range_first,
                        )?;
                        viewport_only &= !remapped;
                    } else if synchronize_scale.is_none()
                        && command == "set_plot_axes"
                        && self.emission_axis_preferences.reuse_across_populations
                        && changed_transform
                    {
                        let source = p.clone();
                        synchronize_dynamic(&mut gates, &plots)?;
                        synchronize_axis_transforms(
                            &mut gates,
                            &mut plots,
                            &source,
                            self.samples[index].data(),
                            range_first,
                        )?;
                    }
                }
                "set_plot_population" => {
                    plots[pos.unwrap()].population_gate_id = serde_json::from_value(
                        payload
                            .get("population_gate_id")
                            .ok_or("Missing population_gate_id")?
                            .clone(),
                    )
                    .map_err(|e| e.to_string())?;
                }
                "set_plot_visible" => {
                    let p = &mut plots[pos.unwrap()];
                    p.visible = payload["visible"]
                        .as_bool()
                        .ok_or("Invalid plot visibility")?;
                    if p.visible {
                        active = Some(p.id.clone());
                    }
                }
                "delete_plot" => {
                    let p = &plots[pos.unwrap()];
                    if crate::control_gates::protected_plot(&self.samples[index], &p.id) {
                        return Err(
                            "Control plots cannot be deleted; minimize the plot instead".into()
                        );
                    }
                    let owned: HashSet<_> = gates
                        .iter()
                        .filter(|g| g.owner_plot_id() == Some(p.id.as_str()))
                        .map(|g| g.id.clone())
                        .collect();
                    let removed = removed_with_legacy(&gates, owned);
                    if payload["dependency_policy"] != "reset_populations" {
                        return Err(
                            "Deleting a plot requires dependency_policy=reset_populations".into(),
                        );
                    }
                    gates.retain(|g| !removed.contains(&g.id));
                    plots.remove(pos.unwrap());
                    reset_removed_references(&mut plots, &removed);
                    plots.sort_by_key(|p| p.order);
                    for (i, p) in plots.iter_mut().enumerate() {
                        p.order = i;
                    }
                }
                "reorder_plots" => {
                    let order: Vec<String> = serde_json::from_value(payload["plot_ids"].clone())
                        .map_err(|e| e.to_string())?;
                    if order.len() != plots.len()
                        || order.iter().collect::<HashSet<_>>().len() != plots.len()
                        || order.iter().any(|id| !plots.iter().any(|p| &p.id == id))
                    {
                        return Err("Plot order must contain each plot exactly once".into());
                    }
                    for p in &mut plots {
                        p.order = order.iter().position(|id| id == &p.id).unwrap();
                    }
                    plots.sort_by_key(|p| p.order);
                }
                "plot_delete_impact" => {}
                _ => return Err("Unknown plot command".into()),
            }
            if viewport_only {
                return Ok(());
            }
            if matches!(command, "create_plot" | "set_plot" | "set_plot_axes") {
                let sample = &self.samples[index];
                for plot in &plots {
                    if plot.kind == "spectrum" {
                        continue;
                    }
                    let old = sample.plots.iter().find(|p| p.id == plot.id);
                    if (old.is_none_or(|p| p.settings.x != plot.settings.x)
                        && !sample.native_channel_selectable(plot.settings.x))
                        || (plot.kind != "histogram"
                            && old.is_none_or(|p| {
                                p.settings.y != plot.settings.y || p.kind == "histogram"
                            })
                            && !sample.native_channel_selectable(plot.settings.y))
                    {
                        return Err("Native plot parameter is hidden or skipped".into());
                    }
                }
            }
            crate::spectrum_plot::validate_raw(&self.samples[index], &plots)?;
            next_active(&plots, &mut active);
            synchronize_dynamic(&mut gates, &plots)?;
            validate_metadata(
                self.samples[index].data(),
                &gates,
                &plots,
                active.as_deref(),
            )?;
            Ok(())
        })();
        if let Err(e) = result {
            self.next_id = next_id;
            return Err(e);
        }
        if command == "plot_delete_impact" {
            let p = &plots[pos.unwrap()];
            let owned: HashSet<_> = gates
                .iter()
                .filter(|g| g.owner_plot_id() == Some(p.id.as_str()))
                .map(|g| g.id.clone())
                .collect();
            let remove = removed_with_legacy(&gates, owned.clone());
            return Ok(
                json!({"plot_id":p.id,"sample_id":self.samples[index].id,"owned_gate_ids":gates.iter().filter(|g|owned.contains(&g.id)).map(|g|&g.id).collect::<Vec<_>>(),"dependent_plot_ids":plots.iter().filter(|p|p.population_gate_id.as_ref().is_some_and(|g|remove.contains(g))).map(|p|&p.id).collect::<Vec<_>>(),"dependent_logical_gate_ids":gates.iter().filter(|g|g.logic().is_some()&&remove.contains(&g.id)).map(|g|&g.id).collect::<Vec<_>>(),"legacy_descendant_gate_ids":gates.iter().filter(|g|remove.contains(&g.id)&&!owned.contains(&g.id)&&g.logic().is_none()).map(|g|&g.id).collect::<Vec<_>>()}),
            );
        }
        let sample = &mut self.samples[index];
        sample.plots = plots;
        sample.gates = gates;
        sample.active_plot_id = active;
        sample.sync_active_plot_aliases();
        let sample_id = sample.id.clone();
        if viewport_only {
            self.record_edit(before, command, false);
            return self.view_with_previous(previous);
        }
        crate::control_gates::reconcile_groups(&mut self.samples[index], &before.gates);
        if let Err(error) = self.refresh_auto_after_metadata(&before) {
            before.restore_metadata(&mut self.samples[index]);
            self.next_id = next_id;
            return Err(error);
        }
        if matches!(command, "activate_plot" | "create_plot" | "duplicate_plot") {
            self.select_edit_sample(Some(sample_id));
        }
        self.record_edit(
            before,
            command,
            matches!(command, "set_plot_visible" | "activate_plot"),
        );
        self.view_with_previous(previous)
    }
    pub(crate) fn dispatch_gate(
        &mut self,
        command: &str,
        payload: Value,
        previous: Option<&PreviousView>,
    ) -> Result<Value, String> {
        // Only a captured standalone view can preview. Live controls can
        // change other samples' working columns, so those edits wait for commit.
        let preview = command == "preview_gate";
        let counts_only = preview && payload["omit_statistics"] == true;
        if preview && (previous.is_none()
            || payload.as_object().map(|p| p.len()) != Some(if counts_only { 3 } else { 2 })
            || payload.get("shape").is_none() || !payload["id"].is_string()) {
            return Err("Gate preview unavailable".into());
        }
        let command = if preview { "set_gate" } else { command };
        let explicit = payload["plot_id"].as_str();
        if command == "select_gate" && explicit.is_none() {
            let selected: Option<String> =
                serde_json::from_value(payload.get("id").cloned().unwrap_or(Value::Null))
                    .map_err(|e| e.to_string())?;
            let index = if let Some(sample_id) = payload["sample_id"].as_str() {
                self.samples
                    .iter()
                    .position(|s| s.id == sample_id)
                    .ok_or("Sample does not exist")?
            } else if let Some(id) = selected.as_ref() {
                self.samples
                    .iter()
                    .position(|s| s.gates.iter().any(|g| &g.id == id))
                    .ok_or("Gate does not exist")?
            } else {
                self.samples
                    .iter()
                    .position(|s| Some(&s.id) == self.active_id.as_ref())
                    .ok_or("No active sample")?
            };
            let sample = &self.samples[index];
            if let Some(id) = selected.as_ref() {
                let gate = sample
                    .gates
                    .iter()
                    .find(|g| &g.id == id)
                    .ok_or("Gate does not exist in this sample")?;
                if sample.active_plot_id.is_some()
                    && gate
                        .owner_plot_id()
                        .is_some_and(|owner| Some(owner) != sample.active_plot_id.as_deref())
                {
                    return Err("Selected gate belongs to another plot".into());
                }
            }
            let sample_id = sample.id.clone();
            self.select_edit_sample(Some(sample_id));
            let sample = &mut self.samples[index];
            sample.selected_gate = selected.clone();
            if let Some(plot) = sample
                .plots
                .iter_mut()
                .find(|p| Some(&p.id) == sample.active_plot_id.as_ref())
            {
                plot.selected_gate_id = selected;
            }
            return self.view_with_previous(previous);
        }
        let (index, plot_id) = if command == "set_gate" {
            let id = payload["id"].as_str().ok_or("Missing gate ID")?;
            let index = self
                .samples
                .iter()
                .position(|s| s.gates.iter().any(|g| g.id == id))
                .ok_or("Gate does not exist")?;
            (index, None)
        } else {
            let (index, plot) = self.resolve_plot(explicit)?;
            (index, Some(plot.id.clone()))
        };
        let mut plots = self.samples[index].plots.clone();
        let mut gates = self.samples[index].gates.clone();
        let pos = plots.iter().position(|p| Some(&p.id) == plot_id.as_ref());
        let mut control_groups = self.samples[index].control_gate_groups.clone();
        let mut adopt_main_id = None;
        let next_id = self.next_id;
        let before = crate::edit_history::EditSnapshot::capture(&self.samples[index]);
        let ellipse_bounds = |sample: &Sample, plot: &PlotState, gates: &[Gate]| {
            // A root plot's frame never depends on the highlighted gate.
            let masks = if plot.population_gate_id.is_none() {
                Vec::new()
            } else if let Some(view) = previous {
                evaluate_masks(sample.data(), gates, Some((&sample.id, &mut view.axes.borrow_mut())))?
            } else {
                gate_masks(sample.data(), gates)?
            };
            resolved_bounds(sample.data(), plot, gates, &masks)
        };
        let result = (|| -> Result<(), String> {
            match command {
                "add_partition" => {
                    crate::partition_gates::create(self, index, &mut plots[pos.unwrap()], &mut gates, &payload)?;
                }
                "add_gate" => {
                    let p = &mut plots[pos.unwrap()];
                    if payload["shape"].get("polygon_rule").is_some() {
                        return Err("Specify polygon_rule on the gate, not inside its shape".into());
                    }
                    let polygon_rule = payload.get("polygon_rule")
                        .map(crate::ncf_polygon::PolygonRule::read).transpose()?;
                    let shape: Shape = serde_json::from_value(payload["shape"].clone())
                        .map_err(|e| e.to_string())?;
                    shape.validate()?;
                    if matches!(shape, Shape::Quadrant { .. }) {
                        return Err("Create quadrants as a partition".into());
                    }
                    let name = payload["name"].as_str().ok_or("Missing gate name")?.trim();
                    if name.is_empty() {
                        return Err("Gate name must not be empty".into());
                    }
                    crate::control_gates::validate_main_name(&self.samples[index], explicit, name)?;
                    let parent = if explicit.is_some() {
                        p.population_gate_id.clone()
                    } else {
                        serde_json::from_value(
                            payload.get("parent_id").cloned().unwrap_or(Value::Null),
                        )
                        .map_err(|e| e.to_string())?
                    };
                    let id = self.id("g");
                    let ellipse_frame =
                        if explicit.is_some() && matches!(shape, Shape::Ellipse { .. }) {
                            let bounds = ellipse_bounds(&self.samples[index], p, &gates)?;
                            Some(crate::ellipse_frame::EllipseFrame::from_shape(
                                &shape, bounds,
                            )?)
                        } else {
                            None
                        };
                    gates.push(Gate {
                        id: id.clone(),
                        name: name.into(),
                        parent_id: parent,
                        definition: GateDefinition::Geometry(GeometricGate {
                            shape,
                            x: p.settings.x,
                            y: p.settings.y,
                            x_transform: p.settings.x_transform.clone(),
                            y_transform: p.settings.y_transform.clone(),
                            owner_plot_id: explicit.map(|_| p.id.clone()),
                            dynamic_axes: explicit.is_some(),
                            polygon_rule,
                            ellipse_frame,
                        }),
                    });
                    p.selected_gate_id = Some(id.clone());
                    adopt_main_id = Some(id);
                }
                "select_gate" => {
                    plots[pos.unwrap()].selected_gate_id =
                        serde_json::from_value(payload.get("id").cloned().unwrap_or(Value::Null))
                            .map_err(|e| e.to_string())?;
                }
                "set_gate" if payload.get("partition").is_some() => {
                    crate::partition_gates::name_with_cd(&self.samples[index], &mut gates, &payload)?;
                }
                "set_gate" => {
                    let id = payload["id"].as_str().ok_or("Missing gate ID")?;
                    if payload.get("polygon_rule").is_some() || payload["shape"].get("polygon_rule").is_some() {
                        return Err("The polygon rule cannot be changed by editing a gate".into());
                    }
                    let replacement = if let Some(value) = payload.get("shape") {
                        let shape: Shape =
                            serde_json::from_value(value.clone()).map_err(|e| e.to_string())?;
                        shape.validate()?;
                        let current = gates.iter().find(|g| g.id == id).and_then(|g| g.geometry());
                        let retained_frame = current
                            .and_then(|g| {
                                let frame = g.ellipse_frame.as_ref()?;
                                match (&g.shape, &shape) {
                                    (
                                        Shape::Ellipse {
                                            cx,
                                            cy,
                                            rx,
                                            ry,
                                            angle,
                                        },
                                        Shape::Ellipse {
                                            cx: nx,
                                            cy: ny,
                                            rx: nrx,
                                            ry: nry,
                                            angle: na,
                                        },
                                    ) if rx == nrx && ry == nry && angle == na => {
                                        Some(frame.translated(nx - cx, ny - cy))
                                    }
                                    _ => None,
                                }
                            })
                            .transpose()?;
                        let owner = current
                            .filter(|g| g.dynamic_axes)
                            .and_then(|g| g.owner_plot_id.as_ref())
                            .and_then(|id| plots.iter().find(|p| &p.id == id));
                        let frame = if retained_frame.is_some() {
                            retained_frame
                        } else if let Some(p) =
                            owner.filter(|_| matches!(shape, Shape::Ellipse { .. }))
                        {
                            let bounds = ellipse_bounds(&self.samples[index], p, &gates)?;
                            Some(crate::ellipse_frame::EllipseFrame::from_shape(
                                &shape, bounds,
                            )?)
                        } else {
                            None
                        };
                        if crate::partition_gates::move_together(&mut gates, id, &shape)? {
                            None
                        } else {
                            if matches!(shape, Shape::Quadrant { .. }) {
                                return Err("Cannot attach a quadrant to an independent gate".into());
                            }
                            Some((shape, frame))
                        }
                    } else {
                        None
                    };
                    let g = gates
                        .iter_mut()
                        .find(|g| g.id == id)
                        .ok_or("Gate does not exist")?;
                    if let Some(name) = payload.get("name") {
                        let name = name.as_str().ok_or("Invalid gate name")?.trim();
                        // A geometric gate is referenced by ID. An empty caption
                        // leaves its population, shape and downstream plots intact.
                        if (name.is_empty() && g.geometry().is_none()) || name.len() > 4096 {
                            return Err("Gate name must contain 1..=4096 bytes".into());
                        }
                        crate::control_gates::validate_main_name(
                            &self.samples[index],
                            g.owner_plot_id(),
                            name,
                        )?;
                        if name != g.name
                            && !crate::control_gates::gate_permissions(&self.samples[index], id).0
                        {
                            return Err("Standard control gates cannot be renamed".into());
                        }
                        g.name = name.into();
                        if name == "Main" {
                            adopt_main_id = Some(id.to_owned());
                        }
                    }
                    if let Some((shape, frame)) = replacement {
                        let geometry = g
                            .geometry_mut()
                            .ok_or("Logical gates have no geometric shape")?;
                        // Vertex edits keep the membership rule. Validation rejects
                        // changing a grid gate into an incompatible shape.
                        geometry.shape = shape;
                        geometry.ellipse_frame = frame;
                    }
                }
                _ => return Err("Unknown gate command".into()),
            }
            if let Some(id) = adopt_main_id.as_deref() {
                crate::control_gates::adopt_main(
                    &self.samples[index],
                    &mut control_groups,
                    &mut plots,
                    &mut gates,
                    id,
                );
            }
            synchronize_dynamic(&mut gates, &plots)?;
            validate_metadata(
                self.samples[index].data(),
                &gates,
                &plots,
                self.samples[index].active_plot_id.as_deref(),
            )?;
            Ok(())
        })();
        if let Err(e) = result {
            self.next_id = next_id;
            return Err(e);
        }
        if preview {
            // Use exactly the validated set_gate geometry, including partition
            // siblings, ellipse frames, polygon rules and downstream dependencies.
            // Only metadata is swapped during synchronous evaluation. Restore it
            // even on an error. Never log an edit or advance the accepted view.
            let old = std::mem::replace(&mut self.samples[index].gates, gates);
            let result = if counts_only {
                // Membership, dependent gates and plotted highlights still
                // use every event. A hidden statistics table needs no channel
                // reductions while dragging. Never cache an empty result.
                self.multiplot_view_inner(previous, None, false)
                    .and_then(|view| self.complete_view(view))
            } else {
                let result = self.view_with_previous(previous);
                if let (Some(view), Ok(output)) = (previous, &result) {
                    if let Some(membership) = &view.axes.borrow().1 {
                        membership.remember_preview(&self.samples[index], output);
                    }
                }
                result
            };
            self.samples[index].gates = old;
            return result;
        }
        let s = &mut self.samples[index];
        s.plots = plots;
        s.gates = gates;
        s.control_gate_groups = control_groups;
        s.sync_active_plot_aliases();
        if command != "select_gate" {
            crate::control_gates::reconcile_groups(&mut self.samples[index], &before.gates);
            if let Err(error) = self.refresh_auto_after_metadata(&before) {
                before.restore_metadata(&mut self.samples[index]);
                self.next_id = next_id;
                return Err(error);
            }
            self.record_edit(before, command, false);
        }
        self.view_with_previous(previous)
    }
    pub(crate) fn multiplot_view(&self, previous: Option<&PreviousView>, preview: Option<QuickPreview>) -> Result<Value, String> {
        self.multiplot_view_inner(previous, preview, true)
    }
    fn multiplot_view_inner(
        &self,
        previous: Option<&PreviousView>,
        preview: Option<QuickPreview>,
        include_statistics: bool,
    ) -> Result<Value, String> {
        // Compensation changes both membership and the event values. An accepted
        // view is never a valid cache for a private draft, even at equal counts.
        let previous = if preview.is_some() { None } else { previous };
        let comparison_ids = preview.as_ref().and_then(|p| p.comparison_gate_ids.as_ref());
        let mut comparison = Vec::new();
        let visible_count = self
            .samples
            .iter()
            .flat_map(|s| &s.plots)
            .filter(|p| p.visible)
            .count();
        let budget = (80_000 / (preview.as_ref().map_or(visible_count, |p| p.visible) + 1)).min(20_000);
        let hierarchy = self.resolved_experiment_hierarchy();
        let mut summaries = vec![];
        let mut views = vec![];
        let mut active_gates = vec![];
        let mut statistics = vec![];
        let mut active_plot = Value::Null;
        let mut active_warnings = vec![];
        for s in &self.samples {
            let prior = previous.and_then(|v| v.samples.get(&s.id));
            let same_gates = prior.filter(|old| old.gates == s.gates);
            let stable = prior.filter(|_| same_gates.is_none())
                .map(|old| stable_membership(&old.gates, &s.gates)).transpose()?.unwrap_or_default();
            let unchanged = |scope: Option<&str>| same_gates.is_some() || scope.is_none_or(|id|stable.contains(id));
            let compute_masks = || match previous {
                Some(view) => evaluate_membership(
                    s.data(),
                    &s.gates,
                    Some((&s.id, &mut view.axes.borrow_mut())),
                ),
                None => evaluate_membership(s.data(), &s.gates, None),
            };
            let mut masks = None;
            let gs = if let Some(old) = same_gates {
                old.summaries.clone()
            } else {
                let current = compute_masks()?;
                let summaries = gate_summaries_indexed(s, &current.masks, &current.rows);
                masks = Some(current);
                summaries
            };
            summaries.push(json!({"id":s.id,"location":s.location(),"manual_location":s.manual_location.is_some(),"name":s.original.name,"events":s.original.events(),"channels":s.data().channels,"unavailable_channels":s.data().unavailable_channels,"native_parameter_visibility":s.native_parameter_visibility(),"hidden_channel_indices":s.native_hidden_channel_indices(),"original_channels":s.base_data().channels,"source_original_channels":s.original.channels,"compensated":s.working.is_some() && !s.compensation_state.as_ref().is_some_and(crate::compensation::CompensationState::is_empty_spectral) && (s.compensation_state.is_some() || s.declared_spectral_channels.is_empty()),"compensation_state":s.compensation_state,"fcs_compensation_import":s.fcs_compensation_import,"fcs_only_unmixed":s.is_only_unmixed(),"fcs_detector_spectral":s.fcs_spectral_basis.is_some(),"fcs_import_basis_restored":s.fcs_import_basis.is_some() || s.fcs_spectral_basis.is_some(),"fcs_native_identity_restored":s.fcs_import_basis.as_ref().is_some_and(|b| b.channel_names.is_some()),"compensation_palette":s.compensation_palette,"residual_edit_sources":self.residual_edit_sources(s)?,"acquisition_calibration":s.acquisition_calibration,"native_acquisition":s.native_acquisition,"auto_compensation":s.auto_compensation,"reference_spectra":s.reference_spectra,"ordinary_control":s.ordinary_control,"ordinary_source":s.ordinary_source,"spectral_control":self.spectral_control_view(s),"control_gate_groups":s.control_gate_groups,"compensation_source_id":s.compensation_source_id,"compensation_control":s.compensation_control,"compensation_copy":self.compensation_copy_view(s),"compensation_group":s.compensation_group,"effective_compensation_source_id":hierarchy.effective_source(&s.id),"can_undo_compensation":!self.compensation_history.is_empty(),"can_redo_compensation":!self.compensation_future.is_empty(),"plots":s.plots.iter().map(|p| {
                let mut v = serde_json::to_value(p).unwrap();
                let protected = crate::control_gates::protected_plot(s, &p.id);
                v["can_rename"] = json!(!protected);
                v["can_delete"] = json!(!protected);
                v["allowed_kinds"] = json!(crate::control_gates::allowed_plot_kinds(s, &p.id));
                v
            }).collect::<Vec<_>>(),"active_plot_id":s.active_plot_id,"gates":gs}));
            if crate::editable_fcs::available(s) {
                summaries.last_mut().unwrap()["editable_fcs_available"] = json!(true);
            }
            if crate::editable_fcs::restored(s) {
                summaries.last_mut().unwrap()["editable_fcs_restored"] = json!(true);
            }
            if let Some(notes) = &s.annotations {
                summaries.last_mut().unwrap()["annotations"] = json!(notes);
            }
            if let Some(gains) = &s.post_gain {
                summaries.last_mut().unwrap()["post_gain"] = json!(gains);
            }
            if let Some(name) = &s.display_name {
                summaries.last_mut().unwrap()["display_name"] = json!(name);
            }
            let mut ordered: Vec<_> = s.plots.iter().filter(|p| p.visible).collect();
            ordered.sort_by_key(|p| p.order);
            let mut extents = crate::gate_interval::Extents::default();
            let share_extents = ordered.len() > 1 && s.data().events() >= 4096;
            for p in ordered {
                let depends_on_gates = p.kind == "spectrum"
                    || p.population_gate_id.is_some()
                    || p.selected_gate_id.is_some();
                let cached = prior
                    .filter(|_| previous.is_some_and(|v| v.budget == budget))
                    .and_then(|old| old.plots.get(&p.id));
                let reuse = cached.filter(|old| {
                    (!depends_on_gates || same_gates.is_some()
                        || (p.kind != "spectrum" && unchanged(p.population_gate_id.as_deref())
                            && unchanged(p.selected_gate_id.as_deref()))) && {
                        // Grid order does not change coordinates or membership.
                        if old.plot.order == p.order { old.plot == *p } else {
                            let mut prior = old.plot.clone();
                            prior.order = p.order;
                            prior == *p
                        }
                    }
                });
                let mut data = if let Some(old) = reuse {
                    json!({"reuse_plot":true,"display_excluded":old.excluded})
                } else {
                    if depends_on_gates && masks.is_none() {
                        masks = Some(compute_masks()?);
                    }
                    let current = masks.as_ref().map(|m| m.masks.as_slice()).unwrap_or_default();
                    let indices = masks.as_ref().and_then(|m| m.rows_for(p.population_gate_id.as_deref()));
                    // The preview ranks and coordinates are unchanged when only the
                    // highlighted gate changes. Re-evaluate membership on precisely
                    // the rows retained by the previous draw, excluding invalid points.
                    let highlight = cached
                        .filter(|_| previous.is_some_and(|v| v.deltas))
                        .filter(|_| unchanged(p.population_gate_id.as_deref()))
                        .and_then(|old| old.highlight(p, &s.gates, current));
                    match highlight {
                        Some(delta) => delta,
                        None => {
                            let mut cache = previous.map(|v| v.axes.borrow_mut());
                            render_sample_plot(s, p, current, budget, indices,
                                cache.as_mut().map(|c| &mut c.2), share_extents.then_some(&mut extents))?
                        }
                    }
                };
                if data["spectrum"].is_object() {
                    data["spectrum"]["emission"] = self.spectrum_emission_view(s, p);
                }
                if Some(&s.id) == self.active_id.as_ref()
                    && Some(&p.id) == s.active_plot_id.as_ref()
                {
                    active_plot = if previous.is_some_and(|v| v.deltas) {
                        json!({"reuse_plot":true,"display_excluded":data["display_excluded"]})
                    } else {
                        data.clone()
                    };
                }
                let owned: Vec<_> = gs
                    .iter()
                    .filter(|g| {
                        g.get("logic").is_none()
                            && (g["owner_plot_id"] == p.id || g["owner_plot_id"].is_null())
                    })
                    .cloned()
                    .collect();
                let mut view = json!({"id":p.id,"sample_id":s.id});
                view["data"] = data;
                view["gates"] = Value::Array(owned);
                views.push(view);
            }
            if Some(&s.id) == self.active_id.as_ref() {
                active_gates = gs;
                let selected = statistics_scope(s);
                if !include_statistics {
                    debug_assert!(preview.is_none());
                } else if let Some(cached) = previous
                    .filter(|_| unchanged(selected))
                    .and_then(|v| v.statistics.iter().find(|entry| {
                        entry.sample == s.id && entry.scope.as_deref() == selected
                    }))
                {
                    statistics = cached.rows.clone();
                } else if let Some((_, rows)) = masks.as_ref()
                    .and_then(|m| m.preview_statistics.get())
                    .filter(|(scope, _)| Some(scope.as_str()) == selected)
                {
                    statistics = rows.clone();
                } else if let Some(draft) = previous.and_then(|v| v.quick.as_ref())
                    .filter(|d| prior.is_none() && d.matches(s, &active_gates))
                {
                    // Only the just-committed layer has no prior sample. Masks,
                    // warnings and drawings above always use the accepted data.
                    statistics = draft.statistics.clone();
                } else {
                    if selected.is_some() && masks.is_none() {
                        masks = Some(compute_masks()?);
                    }
                    statistics = population_queries::channel_statistics(s, selected, masks.as_deref())?;
                }
                if let Some(ids) = comparison_ids {
                    if active_plot.is_null() || active_plot["available"] == false {
                        return Err("Comparison plot is unavailable".into());
                    }
                    // Reuse this draft's full membership and selected summary.
                    // Plot points are sampled and cannot supply these statistics.
                    let current = masks.as_deref().ok_or("Missing comparison membership")?;
                    for id in ids {
                        let count = active_gates.iter()
                            .find(|g| g["id"] == id.as_str())
                            .and_then(|g| g["count"].as_u64())
                            .ok_or("Comparison gate is unavailable")?;
                        let rows = if selected == Some(id.as_str()) {
                            statistics.clone()
                        } else {
                            population_queries::channel_statistics(s, Some(id), Some(current))?
                        };
                        let mut entry = json!({"gate_id":id,"count":count});
                        entry["statistics"] = Value::Array(rows);
                        comparison.push(entry);
                    }
                }
                active_warnings = s.warnings.clone();
                if active_plot["display_excluded"]
                    .as_u64()
                    .is_some_and(|n| n > 0)
                {
                    active_warnings.push(
                        "当前变换不接受的非正或非有限事件未绘制；统计仍按原分析数据计算".into(),
                    );
                }
                if s.data().metadata.iter().any(|(k, v)| {
                    let k = k.to_ascii_uppercase();
                    (k.starts_with("$P")
                        && k.ends_with('E')
                        && v.split(',')
                            .next()
                            .and_then(|n| n.parse::<f64>().ok())
                            .is_some_and(|n| n != 0.))
                        || (k.starts_with("$P")
                            && k.ends_with('G')
                            && v.parse::<f64>().is_ok_and(|n| n != 1.))
                        || (!s.has_import_basis()
                            && k == "$TIMESTEP"
                            && v.parse::<f64>().is_ok_and(|n| n != 1.))
                }) {
                    active_warnings.push(if s.has_import_basis() {
                        "Instrument $PnG metadata is retained separately; it is not an additional postgain correction.".into()
                    } else {
                        "此FCS含放大、增益或时间缩放元数据；当前使用文件原始数值，未自动应用 $PnE/$PnG/$TIMESTEP".into()
                    });
                }
            }
        }
        let active = self.active().ok();
        let mut workspace =
            json!({"emission_axis_preferences":self.emission_axis_preferences,"can_undo_compensation":!self.compensation_history.is_empty(),"can_redo_compensation":!self.compensation_future.is_empty(),"experiment_hierarchy":hierarchy,"explicit_experiment_hierarchy":self.experiment_hierarchy.is_some(),"edit_history":self.edit_history_view(),"compensation_copy_sources":self.specimen_copy_sources(),"ordinary_specimens":self.ordinary_specimen_views()?,"spectral_specimens":self.spectral_views(),"spectral_library":self.spectral_library,"active_id":self.active_id,"plots":active.map(|s|s.plots.as_slice()).unwrap_or(&[]),"active_plot_id":active.and_then(|s|s.active_plot_id.as_ref()),"selected_gate":active.and_then(|s|s.selected_gate.as_ref()),"settings":active.map(|s|s.settings.clone()).unwrap_or_default(),"fcs_compensation_import":active.and_then(|s|s.fcs_compensation_import.as_ref()),"fcs_only_unmixed":active.is_some_and(|s|s.is_only_unmixed()),"warnings":active_warnings,"elapsed_ms":0});
        workspace["samples"] = Value::Array(summaries);
        workspace["plot_views"] = Value::Array(views);
        workspace["plot"] = active_plot;
        workspace["gates"] = Value::Array(active_gates);
        workspace["statistics"] = Value::Array(statistics);
        // Advertise named group creation only on engines that apply it atomically.
        workspace["named_partitions"] = Value::Bool(true);
        if comparison_ids.is_some() {
            if comparison.len() != 2 {
                return Err("Missing compensation comparison".into());
            }
            workspace["quick_comparison"] = Value::Array(comparison);
        }
        if !self.fixed_source_plate() {
            workspace["can_undo_organization"] = json!(self.can_undo_organization());
        }
        Ok(workspace)
    }
}

fn statistics_scope(s: &Sample) -> Option<&str> {
    s.active_plot()
        .and_then(|p| {
            p.selected_gate_id
                .as_deref()
                .or(p.population_gate_id.as_deref())
        })
        .or(s.selected_gate.as_deref())
}

// One worker response plus bounded derived Logicle coordinates.
// Reuse only for allowlisted edits on standalone samples. A compensation
// commit retires the edited sample and every event-dependent mask and axis.
pub(crate) struct PreviousView {
    pub(crate) deltas: bool,
    axes: std::cell::RefCell<GateAxes>,
    budget: usize,
    samples: HashMap<String, PreviousSample>,
    // Recent full-population summaries, most recently viewed first.
    statistics: Vec<PopulationStatistics>,
    quick: Option<QuickStatistics>,
}

// Bound to exactly one accepted revision by PreviousView::capture. Only an
// independent ordinary preview can produce these full-population summaries.
// Never infer equality from the slider percentage or the number of events.
struct QuickStatistics {
    sample: String,
    active_plot: Option<String>,
    selected: Option<String>,
    model: Value,
    plots: Value,
    gates: Value,
    statistics: Vec<Value>,
}

impl QuickStatistics {
    fn matches(&self, sample: &Sample, gates: &[Value]) -> bool {
        self.sample == sample.id
            && self.active_plot == sample.active_plot_id
            && self.selected == sample.selected_gate
            && self.gates.as_array().is_some_and(|g| g == gates)
            && self.plots == json!(sample.plots)
            && self.model == json!(sample.compensation_state)
    }
}

impl PreviousView {
    pub(crate) fn after_compensation(&mut self, session: &Session, edited: usize) -> Result<Value, String> {
        // Never reuse a transformed axis or a population mask after an event
        // layer change. Only carry other samples across a single-well edit.
        self.axes = Default::default();
        let sample = &session.samples[edited];
        let single = session.compensation_history.last().is_some_and(|tx| {
            tx.after.len() == 1 && tx.after[0].sample_id == sample.id
        });
        if !single {
            self.statistics.clear();
            self.quick = None;
            return session.view();
        }
        self.statistics.retain(|s| s.sample != sample.id);
        self.samples.remove(&sample.id);
        session.view_with_previous(Some(self))
    }

    #[cfg(any(feature = "wasm", test))]
    pub(crate) fn remember_quick(&mut self, session: &Session, workspace: &Value) {
        self.quick = None;
        let Ok(sample) = session.active() else { return };
        let Some([draft]) = workspace["samples"].as_array().map(Vec::as_slice) else { return };
        if sample.ordinary_source.is_some() || sample.native_residual_snapshot.is_some()
            || sample.compensation_palette.is_some() || !sample.declared_spectral_channels.is_empty()
            || draft["compensation_state"]["method"] != "compensation"
            || draft["id"] != sample.id || workspace["active_id"] != sample.id
        {
            return;
        }
        let Some(rows) = workspace["statistics"].as_array() else { return };
        self.quick = Some(QuickStatistics {
            sample: sample.id.clone(),
            active_plot: sample.active_plot_id.clone(),
            selected: sample.selected_gate.clone(),
            model: draft["compensation_state"].clone(),
            gates: workspace["gates"].clone(),
            plots: workspace["plots"].clone(),
            statistics: rows.clone(),
        });
    }
}

struct PopulationStatistics {
    sample: String,
    scope: Option<String>,
    rows: Vec<Value>,
}

struct PreviousPlot {
    plot: PlotState,
    excluded: Value,
    // At most the total preview budget, shared across metadata-only commands.
    indices: Option<std::rc::Rc<Vec<usize>>>,
}

impl PreviousPlot {
    fn highlight(&self, plot: &PlotState, gates: &[Gate], masks: &[GateMask]) -> Option<Value> {
        let indices = self.indices.as_ref()?;
        let mut expected = self.plot.clone();
        expected.selected_gate_id.clone_from(&plot.selected_gate_id);
        if expected != *plot || plot.kind == "spectrum" {
            return None;
        }
        let selected = mask_for(plot.selected_gate_id.as_deref(), gates, masks).ok()?;
        let flags: String = indices.iter()
            .map(|&i| if selected.is_none_or(|m| m[i]) { '1' } else { '0' })
            .collect();
        Some(json!({"reuse_plot":true,"display_excluded":self.excluded,"membership":flags}))
    }
}

struct PreviousSample {
    plots: HashMap<String, PreviousPlot>,
    gates: Vec<Gate>,
    summaries: Vec<Value>,
}

#[cfg(any(feature = "wasm", test))]
impl PreviousView {
    #[cfg(feature = "wasm")]
    pub(crate) fn cold() -> Self {
        Self { deltas:false, axes: Default::default(), budget:0, samples:HashMap::new(), statistics:vec![], quick:None }
    }
    pub(crate) fn capture(session: &Session, view: &Value, previous: Option<Self>) -> Option<Self> {
        let views = view["plot_views"].as_array()?;
        let summaries = view["samples"].as_array()?;
        if summaries.len() != session.samples.len()
            || !session.ordinary_specimens.is_empty()
            || !session.spectral_specimens.is_empty()
        {
            return None;
        }
        let mut samples = HashMap::new();
        let mut statistics = Vec::new();
        for (s, summary) in session.samples.iter().zip(summaries) {
            // Live controls can change another sample's working columns after
            // any metadata edit. Always use the ordinary full response there.
            if summary["id"] != s.id
                || s.auto_compensation.is_some()
                || s.reference_spectra.is_some()
                || s.ordinary_control.is_some()
                || s.spectral_control.is_some()
                || s.compensation_control
                || s.compensation_source_id.is_some()
                || !s.control_gate_groups.is_empty()
                || s.plots.iter().any(|p| p.kind == "spectrum")
            {
                return None;
            }
            let mut plots = HashMap::new();
            for p in s.plots.iter().filter(|p| p.visible) {
                let item = views
                    .iter()
                    .find(|v| v["id"] == p.id && v["sample_id"] == s.id)?;
                let data = &item["data"];
                let indices = if data["reuse_plot"] == true {
                    previous.as_ref()?.samples.get(&s.id)?.plots.get(&p.id)?.indices.clone()
                } else if data["available"] == true {
                    data["indices"].as_array().and_then(|rows| {
                        rows.iter().map(|v| v.as_u64().map(|n| n as usize))
                            .collect::<Option<Vec<_>>>().map(std::rc::Rc::new)
                    })
                } else {
                    None
                };
                plots.insert(p.id.clone(), PreviousPlot {
                    plot: p.clone(),
                    excluded: data["display_excluded"].clone(),
                    indices,
                });
            }
            if Some(&s.id) == session.active_id.as_ref() {
                statistics.push(PopulationStatistics {
                    sample: s.id.clone(),
                    scope: statistics_scope(s).map(str::to_owned),
                    rows: view["statistics"].as_array()?.clone(),
                });
            }
            samples.insert(
                s.id.clone(),
                PreviousSample {
                    plots,
                    gates: s.gates.clone(),
                    summaries: summary["gates"].as_array()?.clone(),

                },
            );
        }
        let mut previous = previous;
        if let Some(old) = &mut previous {
            for entry in old.statistics.drain(..) {
                // Any gate edit may invalidate descendants and logical gates.
                // The ungated summary depends only on the analysis layer.
                let current = samples.get(&entry.sample)?;
                if entry.scope.is_some() && current.gates != old.samples.get(&entry.sample)?.gates {
                    continue;
                }
                if !statistics.iter().any(|v| v.sample == entry.sample && v.scope == entry.scope) {
                    statistics.push(entry);
                }
                if statistics.len() == 12 {
                    break;
                }
            }
        }
        Some(Self {
            deltas: false,
            quick: None,
            axes: previous.map(|v| v.axes).unwrap_or_default(),
            samples,
            statistics,
            budget: (80_000 / (views.len() + 1)).min(20_000),
        })
    }

    pub(crate) fn dispatch(
        &mut self,
        session: &mut Session,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        if population_queries::is_query(command) {
            return population_queries::query(session, command, payload, Some(self));
        }
        match command {
            "activate_plot"
            | "create_plot"
            | "duplicate_plot"
            | "set_plot_visible"
            | "set_plot"
            | "set_plot_axes"
            | "set_plot_population"
            | "reorder_plots" => session.dispatch_plot(command, payload, Some(self)),
            "add_gate" | "add_partition" | "select_gate" | "set_gate" => {
                session.dispatch_gate(command, payload, Some(self))
            }
            "rename_sample" => session.rename_sample(payload, Some(self)),
            "quick_compensate" if self.deltas => {
                session.dispatch_with_compensation_view(command, payload, Some(self))
            }
            "select_sample" => {
                let id = payload["id"].as_str().ok_or("缺少样本ID")?;
                if !session.samples.iter().any(|s| s.id == id) {
                    return Err("样本不存在".into());
                }
                session.select_edit_sample(Some(id.to_owned()));
                session.view_with_previous(Some(self))
            }
            _ => {
                // Undo still returns the ordinary complete view. Keep only the
                // pure raw-bit → display-coordinate table for a standalone
                // gate shape edit. No memberships, data columns or stats
                // survive history navigation, or a failed command.
                let gate_edit = match command {
                    "undo_edit" => session.edit_window_history.last()
                        .and_then(|id| session.edit_history.iter().find(|t| t.sequence == *id)),
                    "redo_edit" => session.edit_window_future.last()
                        .and_then(|id| session.edit_future.iter().find(|t| t.sequence == *id)),
                    _ => None,
                }.is_some_and(|t| {
                    self.samples.len() == 1
                        && self.samples.contains_key(&t.before.sample_id)
                        && t.label == "set_gate"
                        && t.emission.is_none()
                        && t.before.control_gate_groups.is_empty()
                        && t.after.control_gate_groups.is_empty()
                });
                let projections = std::mem::take(self.axes.get_mut()).2;
                self.statistics.clear();
                let result = session.dispatch(command, payload);
                if gate_edit && result.is_ok() {
                    self.axes.get_mut().2 = projections;
                }
                result
            }
        }
    }
}

#[cfg(test)]
mod incremental_tests {
    include!("ncf_cache_test.rs");
    use super::*;

    #[test]
    fn quick_commit_reuses_only_untouched_wells_and_matching_full_statistics() {
        let mut session = Session::default();
        let first = session.dispatch("demo", json!({"events": 8123})).unwrap()["active_id"].clone();
        let second = session.dispatch("demo", json!({"events": 9021})).unwrap();
        let mut settings = second["settings"].clone();
        settings["x"] = json!(2);
        settings["y"] = json!(3);
        let plot = session.dispatch("create_plot", json!({
            "settings":settings, "kind":"scatter", "axis_initialization":"explicit",
        })).unwrap()["active_plot_id"].clone();
        let mut accepted = session.dispatch("add_gate", json!({
            "name":"test", "plot_id":plot, "parent_id":null,
            "shape":{"type":"rectangle","x_min":0.,"x_max":4.,"y_min":0.,"y_max":5.},
        })).unwrap();
        for (preview, applied) in [(10., 10.), (15., 28.), (12., 12.)] {
            let mut old = PreviousView::capture(&session, &accepted, None).unwrap();
            old.deltas = true;
            let input = |percent: f64| json!({"source":2,"target":3,"plot_id":plot,"percent":percent});
            let draft = session.dispatch("preview_quick_workspace", input(preview)).unwrap();
            old.remember_quick(&session, &draft["workspace"]);
            assert!(old.quick.is_some());
            let mut changed = old.dispatch(&mut session, "quick_compensate", input(applied)).unwrap();
            let sample = session.active().unwrap();
            assert_eq!(old.quick.as_ref().unwrap().matches(sample, changed["gates"].as_array().unwrap()), preview == applied);
            let mut next = PreviousView::capture(&session, &changed, Some(old)).unwrap();
            assert!(next.quick.is_none());
            for item in changed["plot_views"].as_array_mut().unwrap() {
                if item["sample_id"] == first {
                    assert_eq!(item["data"]["reuse_plot"], true);
                    item["data"] = accepted["plot_views"][0]["data"].clone();
                } else {
                    assert!(item["data"]["reuse_plot"].is_null());
                }
            }
            changed["plot"] = changed["plot_views"].as_array().unwrap().iter()
                .find(|v| v["id"] == plot).unwrap()["data"].clone();
            assert_eq!(changed, session.view().unwrap());
            accepted = changed;
            let prior = session.active_id.clone();
            for id in [first.clone(), json!(prior)] {
                let returned = next.dispatch(&mut session, "select_sample", json!({"id":id})).unwrap();
                assert_eq!(returned["statistics"], session.view().unwrap()["statistics"]);
            }
        }
    }

    #[test]
    fn scale_detail_uses_exact_parent_membership_for_sparse_dense_and_recent_events() {
        let mut session = ncf_branch_fixture();
        let id = session.samples[0].id.clone();
        session.samples[0].original.channels[2].range = 4.;
        let child = &mut session.samples[0].plots[1];
        child.axis_ranges.x = Some([4., 5.]);
        child.axis_ranges.y = Some([7., 8.]);
        let mut cache = PreviousView::capture(&session, &session.view().unwrap(), None).unwrap();
        let check = |data: &Value, total, low, high| {
            let d = &data["scale_detail"];
            assert_eq!(d["total"], total);
            assert_eq!(d["x"]["below"], low);
            assert_eq!(d["x"]["above"], high);
            assert_eq!(d["outside"], low + high);
            assert_eq!(d["upper"], total - low);
            assert_eq!(d["affected"], total);
            assert_eq!(d["outside"], data["scale_counts"]["outside"]);
        };
        // First 3..=6 in each acquisition cycle, then 3..=10. The last
        // 201 parent ranks include 50 or 25 full cycles and one high row.
        for (edge, total, above, low, high) in [(6.5, 1024, 256, 50, 51), (10.5, 2048, 1280, 25, 126)] {
            cache.deltas = true;
            let delta = cache.dispatch(&mut session, "set_gate",
                json!({"id":"parent","shape":ncf_polygon(edge)})).unwrap();
            check(&delta["plot_views"][1]["data"], total, 256, above);
            cache = PreviousView::capture(&session, &delta, Some(cache)).unwrap();
            let req = json!({"sample_id":id, "plot_id":"plot-child", "count":201});
            let tail = cache.dispatch(&mut session, "recent_plot", req.clone()).unwrap();
            check(&tail, 201, low, high);
            assert_eq!(tail, session.dispatch("recent_plot", req).unwrap());
        }
    }

    #[test]
    fn projection_cache_preserves_exact_solutions_even_on_collisions() {
        let transform = crate::numerics::Transform::Logicle {
            t: 16_777_216., m: 4.5, w: 0.5, a: 0.,
        };
        let kernel = transform.prepare().unwrap();
        let mut cached = Projection::new(&kernel, &transform, 1_765_078);
        assert_eq!(cached.slots.len(), 262_144);
        cached.slots.truncate(2); // force evictions without large allocations
        for v in [0., -0., -12.25, 16_777_216., f32::from_bits(1), 0.25, 0., f32::MAX,
            f32::NAN, f32::INFINITY, -12.25] {
            for _ in 0..2 {
                let expected = kernel.forward(v as f64).unwrap_or(f64::NAN);
                assert_eq!(cached.at(v).to_bits(), expected.to_bits());
            }
        }
    }

    #[test]
    fn worker_views_match_fresh_sessions_across_edits_and_layer_changes() {
        let mut s = Session::default();
        let mut view = s.dispatch("demo", json!({"events":1024})).unwrap();
        let mut previous = PreviousView::capture(&s, &view, None);
        let mut step = |command: &str, payload: Value| {
            let mut cache = previous.take().unwrap();
            cache.deltas = true;
            let mut next = cache.dispatch(&mut s, command, payload).unwrap();
            previous = PreviousView::capture(&s, &next, Some(cache));
            let mut reused = 0;
            for item in next["plot_views"].as_array_mut().unwrap() {
                if item["data"]["reuse_plot"] == true {
                    let old = view["plot_views"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|v| v["id"] == item["id"] && v["sample_id"] == item["sample_id"])
                        .unwrap();
                    let mut restored = old["data"].clone();
                    if let Some(flags) = item["data"]["membership"].as_str() {
                        let points = restored["points"].as_array_mut().unwrap();
                        assert_eq!(flags.len(), points.len());
                        for (point, flag) in points.iter_mut().zip(flags.bytes()) {
                            point[2] = json!(flag == b'1');
                        }
                    }
                    item["data"] = restored;
                    reused += 1;
                }
            }
            if next["plot"]["reuse_plot"] == true {
                next["plot"] = next["plot_views"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|v| v["id"] == next["active_plot_id"])
                    .unwrap()["data"]
                    .clone();
            }
            assert_eq!(next, s.view().unwrap(), "{command}");
            view = next;
            (
                view["active_plot_id"].clone(),
                view["selected_gate"].clone(),
                reused,
            )
        };
        let (p, _, _) = step("view", json!({}));
        let (q, _, _) = step(
            "create_plot",
            json!({"kind":"density","parameter_selection":"area","axis_initialization":"references"}),
        );
        assert_eq!(step("activate_plot", json!({"plot_id":p})).2, 2);
        step("activate_plot", json!({"plot_id":q}));
        let rect =
            |x: f64| json!({"type":"rectangle","x_min":x,"x_max":0.94,"y_min":0.2,"y_max":1.0});
        let (_, gate, reused) = step(
            "add_gate",
            json!({"plot_id":q,"name":"P1","shape":rect(0.1)}),
        );
        assert_eq!(reused, 2);
        step("activate_plot", json!({"plot_id":p}));
        step("activate_plot", json!({"plot_id":q}));
        let (child, _, _) = step(
            "create_plot",
            json!({"kind":"histogram","population_gate_id":gate}),
        );
        step("set_gate", json!({"id":gate,"shape":rect(0.45)}));
        step("set_plot_visible", json!({"plot_id":child,"visible":false}));
        step("activate_plot", json!({"plot_id":child}));
        step("duplicate_plot", json!({"plot_id":p}));
        step("activate_plot", json!({"plot_id":q}));
        step("select_gate", json!({"plot_id":q,"id":null}));
        step("select_gate", json!({"plot_id":q,"id":gate}));
        assert_eq!(
            step(
                "compensate",
                json!({"channels":[2,3],"matrix":[[1.,0.1],[0.05,1.]],"method":"compensation"})
            )
            .2,
            0
        );
        step("set_gate", json!({"id":gate,"shape":rect(0.3)}));
        step("undo_edit", json!({}));
        step("redo_edit", json!({}));
        step("demo", json!({"events":1397}));
        step("activate_plot", json!({"plot_id":q}));
        step("set_gate", json!({"id":gate,"shape":rect(0.4)}));
    }
}
