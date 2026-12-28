//! A partition is one edit containing two or four ordinary geometric gates.
//! The finite outer bounds cover every representable transformed observation,
//! regardless of the viewport. Inclusive comparisons assign a threshold event
//! to the upper/right side exactly once, including after a transform change.
use crate::{
    gates::Shape,
    plots::PlotState,
    session::{Gate, GateDefinition, GeometricGate, Sample, Session},
};
use serde::Deserialize;
use serde_json::Value;

const EDGE: f64 = f64::MAX;

#[derive(Clone, Copy, Debug, PartialEq)]
struct Split {
    x: f64,
    y: Option<f64>,
    rays: Option<[[f64; 2]; 4]>,
}

fn interval(at: f64, positive: bool) -> (f64, f64) {
    if positive {
        (at, EDGE)
    } else {
        (-EDGE, at.next_down())
    }
}

fn threshold(min: f64, max: f64) -> Option<(f64, bool)> {
    match (min == -EDGE, max == EDGE) {
        (true, false) => Some((max.next_up(), false)),
        (false, true) => Some((min, true)),
        _ => None,
    }
}

impl Split {
    fn shape(self, part: usize) -> Result<Shape, String> {
        for value in [Some(self.x), self.y].into_iter().flatten() {
            if !value.is_finite() || value.abs() == EDGE || value.next_down() == -EDGE {
                return Err("Partition threshold is outside the finite axis domain".into());
            }
        }
        if let (Some(rays), Some(y)) = (self.rays, self.y) {
            let shape = Shape::Quadrant {
                center: [self.x, y],
                rays,
                part,
            };
            shape.validate()?;
            if rays != AXES {
                return Ok(shape);
            }
        }
        let (x_min, x_max) = interval(self.x, part % 2 == 1);
        Ok(if let Some(y) = self.y {
            let (y_min, y_max) = interval(y, part < 2);
            Shape::Rectangle {
                x_min,
                x_max,
                y_min,
                y_max,
            }
        } else {
            Shape::Range {
                min: x_min,
                max: x_max,
            }
        })
    }

    fn read(shape: &Shape) -> Option<(Self, usize)> {
        match *shape {
            Shape::Quadrant {
                center: [x, y],
                rays,
                part,
            } => Some((
                Self {
                    x,
                    y: Some(y),
                    rays: Some(rays),
                },
                part,
            )),
            Shape::Range { min, max } => {
                let (x, right) = threshold(min, max)?;
                Some((
                    Self {
                        x,
                        y: None,
                        rays: None,
                    },
                    right as usize,
                ))
            }
            Shape::Rectangle {
                x_min,
                x_max,
                y_min,
                y_max,
            } => {
                let (x, right) = threshold(x_min, x_max)?;
                let (y, top) = threshold(y_min, y_max)?;
                Some((
                    Self {
                        x,
                        y: Some(y),
                        rays: None,
                    },
                    right as usize + 2 * (!top as usize),
                ))
            }
            _ => None,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Kind {
    Quadrant,
    BiRange,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    plot_id: String,
    kind: Kind,
    point: [f64; 2],
    names: Option<Vec<String>>,
    rays: Option<[[f64; 2]; 4]>,
}

pub(crate) fn create(
    session: &mut Session,
    sample: usize,
    plot: &mut PlotState,
    gates: &mut Vec<Gate>,
    payload: &Value,
) -> Result<(), String> {
    let request: Request = serde_json::from_value(payload.clone()).map_err(|e| e.to_string())?;
    let quadrant = matches!(request.kind, Kind::Quadrant);
    if request.plot_id != plot.id
        || (!quadrant && request.rays.is_some())
        || !plot.visible
        || plot.kind == "spectrum"
        || (quadrant && plot.kind == "histogram")
    {
        return Err("Partition is incompatible with this plot".into());
    }
    let axes = [plot.settings.x, plot.settings.y];
    session.samples[sample]
        .data()
        .require_channels(if quadrant { &axes } else { &axes[..1] })?;
    let split = Split {
        x: request.point[0],
        y: quadrant.then_some(request.point[1]),
        rays: request.rays,
    };
    let (prefix, n) = if quadrant { ("Q", 4) } else { ("M", 2) };
    // A named paste must create the complete partition in a single edit.
    // Preserve the original order, even if the copied member wasn't first.
    let names = if let Some(names) = request.names {
        session.ordinary_target(&session.samples[sample].id)?;
        if names.len() != n || !session.samples[sample].control_gate_groups.is_empty() {
            return Err("Cannot paste this gate group".into());
        }
        for (i, name) in names.iter().enumerate() {
            if name.is_empty()
                || name.len() > 4096
                || name.trim() != name
                || names[..i].contains(name)
                || gates.iter().any(|g| {
                    g.name == *name && g.owner_plot_id().is_none_or(|owner| owner == plot.id)
                })
            {
                return Err("Invalid or conflicting gate group names".into());
            }
        }
        names
    } else {
        if payload.get("names").is_some() {
            return Err("Expected an array of gate names".into());
        }
        let label = (1..)
            .find(|i| {
                (1..=n).all(|part| {
                    !gates
                        .iter()
                        .any(|g| g.name == format!("{prefix}{i}-{part}"))
                })
            })
            .unwrap();
        (1..=n).map(|i| format!("{prefix}{label}-{i}")).collect()
    };
    // Keep a stable group identity even after individual gates are renamed.
    let group = loop {
        let key = session.id("g");
        if (1..=n).all(|part| !session.identity_in_use(&format!("{key}_{prefix}{part}"))) {
            break key;
        }
    };
    for (part, name) in names.into_iter().enumerate() {
        let id = format!("{group}_{prefix}{}", part + 1);
        if part == 0 {
            plot.selected_gate_id = Some(id.clone());
        }
        gates.push(Gate {
            id,
            name,
            parent_id: plot.population_gate_id.clone(),
            definition: GateDefinition::Geometry(GeometricGate {
                shape: split.shape(part)?,
                x: plot.settings.x,
                y: plot.settings.y,
                x_transform: plot.settings.x_transform.clone(),
                y_transform: plot.settings.y_transform.clone(),
                owner_plot_id: Some(plot.id.clone()),
                dynamic_axes: true,
                polygon_rule: None,
                ellipse_frame: None,
            }),
        });
    }
    Ok(())
}

/// Rebuild both halves from the same transformed threshold. Mapping the
/// preceding float independently can make an event fall into both halves.
pub(crate) fn reexpress(
    shape: &mut Shape,
    x: impl Fn(f64) -> Result<f64, String>,
    y: impl Fn(f64) -> Result<f64, String>,
    x_changed: bool,
    y_changed: bool,
) -> Result<bool, String> {
    let Some((split, part)) = Split::read(shape) else {
        return Ok(false);
    };
    let mut mapped = Split {
        x: x(split.x)?,
        y: split.y.map(&y).transpose()?,
        rays: split.rays,
    };
    // Preserve direction exactly for viewport edits. For a scale change
    // map each endpoint through raw space along with the shared center.
    if let (Some(rays), Some(cy), Some(new_y)) = (&mut mapped.rays, split.y, mapped.y) {
        for ray in rays.iter_mut() {
            if x_changed {
                ray[0] = x(split.x + ray[0])? - mapped.x;
            }
            if y_changed {
                ray[1] = y(cy + ray[1])? - new_y;
            }
        }
    }
    *shape = mapped.shape(part)?;
    Ok(true)
}

/// Called on the candidate gate list before the normal graph validation and
/// history commit. Never group by display name or matching coordinates alone.
pub(crate) fn move_together(
    gates: &mut [Gate],
    id: &str,
    replacement: &Shape,
) -> Result<bool, String> {
    let Some((group, suffix)) = id.rsplit_once('_') else {
        return Ok(false);
    };
    let Some(g) = gates.iter().find(|g| g.id == id) else {
        return Ok(false);
    };
    let Some((opening, part)) = g.geometry().and_then(|g| Split::read(&g.shape)) else {
        return Ok(false);
    };
    let (prefix, n) = if opening.y.is_some() {
        ("Q", 4)
    } else {
        ("M", 2)
    };
    if suffix != format!("{prefix}{}", part + 1) || !group.starts_with('g') {
        return Ok(false);
    }
    let (split, index) = Split::read(replacement).ok_or("Cannot detach a partition edge")?;
    if index != part || split.y.is_some() != opening.y.is_some() {
        return Err("Partition geometry does not match the edited region".into());
    }
    let owner = g.owner_plot_id().map(str::to_string);
    for i in 0..n {
        let member = format!("{group}_{prefix}{}", i + 1);
        if let Some(g) = gates.iter_mut().find(|g| g.id == member) {
            if g.owner_plot_id() != owner.as_deref()
                || g.geometry().and_then(|g| Split::read(&g.shape)) != Some((opening, i))
            {
                return Err("Inconsistent partition group".into());
            }
            g.geometry_mut().unwrap().shape = split.shape(i)?;
        }
    }
    Ok(true)
}

const AXES: [[f64; 2]; 4] = [[1., 0.], [0., 1.], [-1., 0.], [0., -1.]];

fn cross(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

pub(crate) fn valid(center: [f64; 2], rays: [[f64; 2]; 4], part: usize) -> bool {
    part < 4
        && center
            .iter()
            .all(|v| v.abs() < EDGE && v.next_down() > -EDGE)
        && (0..4).all(|i| {
            let det = cross(rays[i], rays[(i + 1) % 4]);
            det.is_finite() && det > 0. && (0..2).all(|j| (center[j] + rays[i][j]).is_finite())
        })
}

fn unit_scale(a: [f64; 2]) -> [f64; 2] {
    let m = a[0].abs().max(a[1].abs());
    [a[0] / m, a[1] / m]
}

/// The four independent rays run counterclockwise from the right.
/// Evaluate a single region even on ties. At the unrotated position
/// this agrees with the half-open intervals of the rectangle gates.
pub(crate) fn region([cx, cy]: [f64; 2], rays: &[[f64; 2]; 4], x: f64, y: f64) -> usize {
    if x == cx && y == cy {
        return 1;
    }
    let mut d = [x - cx, y - cy];
    if !d[0].is_finite() || !d[1].is_finite() {
        d = [x * 0.5 - cx * 0.5, y * 0.5 - cy * 0.5];
    }
    let mut sides = [0.; 4];
    for (i, &r) in rays.iter().enumerate() {
        let mut c = cross(r, d);
        if !c.is_finite()
            || (c.abs() < f64::MIN_POSITIVE && (r[0] * d[1]).abs() < f64::MIN_POSITIVE)
        {
            c = cross(unit_scale(r), unit_scale(d));
        }
        if c == 0.
            && (r[0].signum() == d[0].signum() && r[0] != 0. && d[0] != 0.
                || r[1].signum() == d[1].signum() && r[1] != 0. && d[1] != 0.)
        {
            return [1, 1, 0, 3][i];
        }
        sides[i] = c;
    }
    for i in 0..4 {
        if sides[i] > 0. && sides[(i + 1) % 4] < 0. {
            return [1, 0, 2, 3][i];
        }
    }
    1
}

pub(crate) fn key(g: &Gate) -> Option<(&str, &str)> {
    let (group, suffix) = g.id.rsplit_once('_')?;
    let (split, part) = Split::read(&g.geometry()?.shape)?;
    if part >= 4 {
        return None;
    }
    let prefix = if split.y.is_some() { "Q" } else { "M" };
    (group.starts_with('g') && suffix == format!("{prefix}{}", part + 1)).then_some((group, suffix))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    id: String,
    partition: CdMarkers,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CdMarkers {
    sample_id: String,
    plot_id: String,
    channels: Vec<usize>,
    markers: Vec<String>,
    previous: Vec<String>,
}

// Aliases are display settings. Accept only the CD token, never a list of
// caller-chosen gate IDs or arbitrary replacement names.
fn is_marker(marker: &str) -> bool {
    let s = marker.as_bytes();
    if !(3..=2047).contains(&s.len()) || !s[..2].eq_ignore_ascii_case(b"CD") {
        return false;
    }
    let end = s.len() - usize::from(s.last().unwrap().is_ascii_alphabetic());
    end > 2 && s[2..end].iter().all(u8::is_ascii_digit)
}

/// One set_gate edit, preflighted against the current linked gates before
/// changing any names. Do not derive membership from the display order.
pub(crate) fn name_with_cd(
    sample: &Sample,
    gates: &mut [Gate],
    payload: &Value,
) -> Result<(), String> {
    const STALE: &str = "The partition or its channels have changed";
    let Rename { id, partition: req } =
        serde_json::from_value(payload.clone()).map_err(|e| e.to_string())?;
    let target = gates.iter().find(|g| g.id == id).ok_or(STALE)?;
    let (group, suffix) = key(target).ok_or(STALE)?;
    let (split, _) = Split::read(&target.geometry().unwrap().shape).ok_or(STALE)?;
    let plot = sample
        .plots
        .iter()
        .find(|p| p.id == req.plot_id)
        .ok_or(STALE)?;
    let quadrant = split.y.is_some();
    let size = if quadrant { 4 } else { 2 };
    let axes = [plot.settings.x, plot.settings.y];
    let channels = if quadrant { &axes[..] } else { &axes[..1] };
    if req.sample_id != sample.id
        || plot.kind == "spectrum"
        || (quadrant && plot.kind == "histogram")
        || req.channels != channels
        || req.previous.len() != size
    {
        return Err(STALE.into());
    }
    sample.data().require_channels(channels)?;
    if req.markers.len() != channels.len() || !req.markers.iter().all(|m| is_marker(m)) {
        return Err("Invalid CD marker".into());
    }
    let prefix = format!("{group}_{}", &suffix[..1]);
    let mut indices = Vec::new();
    let mut names = Vec::new();
    for part in 0..size {
        let id = format!("{prefix}{}", part + 1);
        let index = gates.iter().position(|g| g.id == id).ok_or(STALE)?;
        let gate = &gates[index];
        let geom = gate.geometry().ok_or(STALE)?;
        if gate.name != req.previous[part]
            || gate.owner_plot_id() != Some(plot.id.as_str())
            || gate.parent_id != plot.population_gate_id
            || !geom.dynamic_axes
            || geom.polygon_rule.is_some()
            || geom.x != axes[0]
            || (quadrant && geom.y != axes[1])
            || Split::read(&geom.shape) != Some((split, part))
        {
            return Err(STALE.into());
        }
        if !crate::control_gates::gate_permissions(sample, &id).0 {
            return Err("Standard control gates cannot be renamed".into());
        }
        let sign = |positive| if positive { '+' } else { '−' };
        let mut name = format!("{}{}", req.markers[0], sign(part % 2 == 1));
        if quadrant {
            name.push(' ');
            name.push_str(&req.markers[1]);
            name.push(sign(part < 2));
        }
        if name.len() > 4096 {
            return Err("Gate name must contain 1..=4096 bytes".into());
        }
        indices.push(index);
        names.push(name);
    }
    for (i, other) in gates.iter().enumerate() {
        if indices.contains(&i) {
            continue;
        }
        if other
            .id
            .strip_prefix(&prefix)
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        {
            return Err(STALE.into());
        }
        let existing = other.name.trim().replace('−', "-");
        if names
            .iter()
            .any(|name| name.replace('−', "-").eq_ignore_ascii_case(&existing))
        {
            return Err("A gate outside this partition already has a matching CD name".into());
        }
    }
    if names == req.previous {
        return Err("These gates already have CD names".into());
    }
    for (i, name) in indices.into_iter().zip(names) {
        gates[i].name = name;
    }
    Ok(())
}

pub(crate) fn validate_groups(gates: &[Gate]) -> Result<(), String> {
    for g in gates {
        let Some(geom) = g.geometry() else { continue };
        if !matches!(geom.shape, Shape::Quadrant { .. }) {
            continue;
        }
        geom.shape.validate()?;
        let (group, _) = key(g).ok_or("Invalid tilted quadrant ID")?;
        if geom.owner_plot_id.is_none() || !geom.dynamic_axes {
            return Err("Missing quadrant owner".into());
        }
        let (split, _) = Split::read(&geom.shape).unwrap();
        for part in 0..4 {
            let id = format!("{group}_Q{}", part + 1);
            if let Some(member) = gates.iter().find(|m| m.id == id) {
                if member.owner_plot_id() != g.owner_plot_id()
                    || member.parent_id != g.parent_id
                    || member.geometry().and_then(|m| Split::read(&m.shape)) != Some((split, part))
                {
                    return Err("Inconsistent tilted quadrant gates".into());
                }
            }
        }
    }
    Ok(())
}

/// Preserve the shared identity in a template or a copied plot. In match
/// mode a named recipient can anchor its group, but must not silently
/// relink independently named gates in another partition.
pub(crate) fn remap_ids(
    gates: &[Gate],
    ids: &mut std::collections::HashMap<String, String>,
    existing: &[Gate],
) -> Result<(), String> {
    use std::collections::HashMap;
    let old: HashMap<_, _> = existing.iter().map(|g| (g.id.as_str(), g)).collect();
    let mut bases = HashMap::new();
    for g in gates {
        let Some((group, suffix)) = key(g) else {
            continue;
        };
        let Some(target) = old.get(ids[&g.id].as_str()) else {
            continue;
        };
        let (base, part) = key(target).ok_or("Cannot match a partition to a standalone gate")?;
        if part != suffix
            || bases
                .insert((group, &suffix[..1]), base.to_string())
                .is_some_and(|b| b != base)
        {
            return Err("Mismatched partition in template".into());
        }
    }
    for g in gates {
        let Some((group, suffix)) = key(g) else {
            continue;
        };
        let dest = ids.get_mut(&g.id).ok_or("Missing partition ID")?;
        let base = bases
            .entry((group, &suffix[..1]))
            .or_insert_with(|| dest.clone());
        let mapped = format!("{base}_{suffix}");
        if *dest != mapped && old.contains_key(mapped.as_str()) {
            return Err("Partition would overwrite a different gate".into());
        }
        *dest = mapped;
    }
    Ok(())
}
