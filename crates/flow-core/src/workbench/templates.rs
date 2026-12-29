//! Portable analysis metadata, detached from samples, event rows and compensation.
//! Planning resolves the entire graph on every target before installing anything.
use crate::{
    annotations::Annotations,
    edit_history::EditSnapshot,
    plots::{self, PlotState},
    session::{Gate, GateDefinition, Sample, Session},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

mod named_plot;
mod plate;
mod replacement;
mod specimen;

const FORMAT: &str = "flowforge-analysis-template";
// Leave headroom for the command envelope under the 2 MiB HTTP request limit.
const MAX_BYTES: usize = 1_900_000;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Template {
    format: String,
    version: u8,
    channels: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    labels: Option<Vec<String>>,
    // v2 aligns gains with the *portable*, name-mapped channel order.
    // A v1 file or single-plot transfer never resets the target's gains.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    post_gain: Option<Vec<f64>>,
    // v3 can carry explicitly selected working keywords. Never transfer notes
    // or original acquisition metadata, including on whole-sample copies.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    keywords: Option<BTreeMap<String, String>>,
    plots: Vec<PlotState>,
    gates: Vec<Gate>,
    active_plot_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Export {
    sample_id: String,
    #[serde(default)]
    keyword_names: Vec<String>,
    plot_id: Option<String>,
}
#[derive(Copy, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Plot,
    Append,
    Replace,
    Match,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Apply {
    source_id: Option<String>,
    #[serde(default)]
    keyword_names: Vec<String>,
    #[serde(default)]
    rename_conflicts: bool,
    plot_id: Option<String>,
    template: Option<Value>,
    targets: Vec<String>,
    mode: Option<Mode>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Populations {
    sample_id: String,
    plot_ids: Vec<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    gate_id: Option<String>,
}

struct Imported {
    template: Template,
    keywords: Option<BTreeMap<String, String>>,
}

struct Assignment<'a> {
    sample_id: &'a str,
    template: &'a Template,
    mode: Mode,
    keywords: Option<&'a BTreeMap<String, String>>,
    rename_conflicts: bool,
}

struct Plan {
    index: usize,
    plots: Vec<PlotState>,
    gates: Vec<Gate>,
    active: Option<String>,
    plot_change: Option<Value>,
    mismatches: Vec<Value>,
    post_gain: Option<Vec<f64>>,
    gain_changes: Vec<Value>,
    annotations: Option<Annotations>,
    keyword_changes: Vec<Value>,
}
struct Prepared {
    mode: Mode,
    plots: usize,
    gates: usize,
    plans: Vec<Plan>,
    next: u64,
}

fn distinct(ids: &[String]) -> bool {
    !ids.is_empty() && ids.iter().collect::<HashSet<_>>().len() == ids.len()
}

// Some project types accept older unrecognized fields. Do not let them silently
// disappear on template import (e.g. a misspelled axis range or event metadata).
fn known_fields(raw: &Value, parsed: &Value) -> bool {
    match (raw, parsed) {
        (Value::Object(a), Value::Object(b)) => a
            .iter()
            .all(|(k, v)| b.get(k).is_some_and(|u| known_fields(v, u))),
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(v, u)| known_fields(v, u))
        }
        _ => true,
    }
}

fn dependencies(g: &Gate) -> impl Iterator<Item = &str> {
    g.parent_id
        .as_deref()
        .into_iter()
        .chain(g.logic().into_iter().flat_map(|l| l.operands()))
}

// Include only ancestor gates on supporting plots. A supporting plot might
// have many unrelated siblings, or its own parent independent of a frozen gate.
fn single(sample: &Sample, id: &str) -> Result<(Vec<PlotState>, Vec<Gate>), String> {
    let plots: HashMap<_, _> = sample.plots.iter().map(|p| (p.id.as_str(), p)).collect();
    let gates: HashMap<_, _> = sample.gates.iter().map(|g| (g.id.as_str(), g)).collect();
    let root = plots.get(id).ok_or("Unknown template plot")?;
    let mut keep_plots = HashSet::from([id]);
    let mut keep_gates = HashSet::new();
    let mut pending: Vec<_> = sample
        .gates
        .iter()
        .filter(|g| {
            g.owner_plot_id() == Some(id)
                || g.geometry().is_some_and(|d| {
                    d.owner_plot_id.is_none()
                        && g.parent_id == root.population_gate_id
                        && d.x == root.settings.x
                        && d.y == root.settings.y
                        && d.x_transform == root.settings.x_transform
                        && d.y_transform == root.settings.y_transform
                })
        })
        .map(|g| g.id.as_str())
        .collect();
    pending.extend(root.population_gate_id.as_deref());
    pending.extend(root.selected_gate_id.as_deref());
    while let Some(gid) = pending.pop() {
        if !keep_gates.insert(gid) {
            continue;
        }
        let gate = gates.get(gid).ok_or("Missing template gate")?;
        pending.extend(dependencies(gate));
        if let Some(owner) = gate.owner_plot_id() {
            if keep_plots.insert(owner) {
                pending.extend(
                    plots
                        .get(owner)
                        .ok_or("Missing gate owner")?
                        .population_gate_id
                        .as_deref(),
                );
            }
        }
    }
    let mut result: Vec<_> = sample
        .plots
        .iter()
        .filter(|p| keep_plots.contains(p.id.as_str()))
        .cloned()
        .collect();
    result.sort_by_key(|p| p.order);
    for (i, p) in result.iter_mut().enumerate() {
        p.order = i;
        p.visible = p.id == id;
        if p.selected_gate_id
            .as_deref()
            .is_some_and(|g| !keep_gates.contains(g))
        {
            p.selected_gate_id = None;
        }
    }
    Ok((
        result,
        sample
            .gates
            .iter()
            .filter(|g| keep_gates.contains(g.id.as_str()))
            .cloned()
            .collect(),
    ))
}

// Require a new, explicit selection for each export, paste or import. A
// missing key means a stale selection. Never fall back to the entire map.
fn select_keywords(
    source: Option<&BTreeMap<String, String>>,
    names: &[String],
) -> Result<Option<BTreeMap<String, String>>, String> {
    if names.is_empty() {
        return Ok(None);
    }
    if !distinct(names) {
        return Err("Duplicate template keywords".into());
    }
    let mut result = BTreeMap::new();
    for name in names {
        let value = source
            .and_then(|m| m.get(name))
            .ok_or("Unknown template keyword")?;
        result.insert(name.clone(), value.clone());
    }
    Ok(Some(result))
}

impl Template {
    fn from_sample(sample: &Sample, plot_id: Option<&str>) -> Result<Self, String> {
        Self::extract(sample, plot_id, plot_id.is_none())
    }
    fn extract(sample: &Sample, plot_id: Option<&str>, include_gain: bool) -> Result<Self, String> {
        if !sample.supports_template() {
            return Err("Templates require ordinary plots without live controls".into());
        }
        let (mut plots, gates, active_plot_id) = match plot_id {
            Some(id) => {
                let (p, g) = single(sample, id)?;
                (p, g, Some(id.into()))
            }
            None => (
                sample.plots.clone(),
                sample.gates.clone(),
                sample.active_plot_id.clone(),
            ),
        };
        let mut used = BTreeSet::new();
        for p in &mut plots {
            used.extend([p.settings.x, p.settings.y]);
            p.logicle_settings
                .retain(|&i, _| i == p.settings.x || i == p.settings.y);
            // Retain the actual transform, not the historical auto-fit population.
            for v in p.logicle_settings.values_mut() {
                if let Some(source) = &mut v.source {
                    source.automatic_population = None;
                }
            }
        }
        for g in &gates {
            if let Some(d) = g.geometry() {
                used.extend([d.x, d.y]);
            }
        }
        let data = sample.data();
        let gains = sample.post_gain.as_ref().filter(|_| include_gain);
        if let Some(values) = gains {
            if values.len() != data.channels.len() {
                return Err("Post gain sample or channels changed".into());
            }
            // Include adjusted parameters even if no plot currently uses them.
            used.extend(
                values
                    .iter()
                    .enumerate()
                    .filter_map(|(i, &g)| (g != 1.).then_some(i)),
            );
        }
        let mut post_gain = gains.map(|_| Vec::with_capacity(used.len()));
        let mut map = HashMap::new();
        let mut channels = vec![];
        let mut labels = vec![];
        for i in used {
            let c = data.channels.get(i).ok_or("Unknown source channel")?;
            if data.channels.iter().filter(|v| v.name == c.name).count() != 1 {
                return Err(format!("Ambiguous source channel {}", c.name));
            }
            map.insert(i, channels.len());
            channels.push(c.name.clone());
            labels.push(c.label.clone());
            if let (Some(values), Some(mapped)) = (gains, &mut post_gain) {
                mapped.push(values[i]);
            }
        }
        let mut template = Self {
            format: FORMAT.into(),
            version: if post_gain.is_some() { 2 } else { 1 },
            post_gain,
            keywords: None,
            channels,
            labels: Some(labels),
            plots,
            gates,
            active_plot_id,
        };
        let pids = template
            .plots
            .iter()
            .enumerate()
            .map(|(i, p)| (p.id.clone(), format!("p{}", i + 1)))
            .collect();
        let mut gids = template
            .gates
            .iter()
            .enumerate()
            .map(|(i, g)| (g.id.clone(), format!("g{}", i + 1)))
            .collect();
        crate::partition_gates::remap_ids(&template.gates, &mut gids, &[])?;
        template.remap(&pids, &gids, &map)?;
        template.check()?;
        Ok(template)
    }
    fn parse(raw: Value) -> Result<Self, String> {
        let t: Self = serde_json::from_value(raw.clone()).map_err(|e| e.to_string())?;
        t.check()?;
        if !known_fields(&raw, &serde_json::to_value(&t).map_err(|e| e.to_string())?) {
            return Err("Unexpected fields in template".into());
        }
        Ok(t)
    }
    fn for_import(raw: Value, names: &[String]) -> Result<Imported, String> {
        let mut template = Self::parse(raw)?;
        let keywords = select_keywords(template.keywords.take().as_ref(), names)?;
        template.version = if template.post_gain.is_some() { 2 } else { 1 };
        Ok(Imported { template, keywords })
    }
    fn check(&self) -> Result<(), String> {
        if self.format != FORMAT
            || !matches!(
                (self.version, &self.post_gain, &self.keywords),
                (1, None, None) | (2, Some(_), None) | (3, _, Some(_))
            )
        {
            return Err("Unsupported analysis template format or version".into());
        }
        if let Some(keywords) = &self.keywords {
            if keywords.is_empty() {
                return Err("No template keywords".into());
            }
            Annotations {
                note: String::new(),
                keywords: keywords.clone(),
                ..Default::default()
            }
            .validate()?;
        }
        if self.plots.is_empty()
            || self.plots.len() > 256
            || self.gates.len() > 4096
            || self.channels.len() > crate::model::MAX_CHANNELS
            || !distinct(&self.channels)
            || self.channels.iter().any(|c| c.trim().is_empty())
            || self
                .labels
                .as_ref()
                .is_some_and(|v| v.len() != self.channels.len())
        {
            return Err("Invalid template dimensions or ambiguous channel names".into());
        }
        if let Some(gains) = &self.post_gain {
            if gains.len() != self.channels.len()
                || gains.iter().all(|v| *v == 1.)
                || gains.iter().any(|v| !v.is_finite() || *v <= 0.)
            {
                return Err("Invalid template post gain".into());
            }
        }
        let mut ids = HashSet::new();
        for (id, name, optional) in self
            .plots
            .iter()
            .map(|p| (&p.id, &p.name, false))
            .chain(self.gates.iter().map(|g| (&g.id, &g.name, g.geometry().is_some())))
        {
            if id.trim().is_empty()
                || id.len() > 256
                || !ids.insert(id)
                || (name.trim().is_empty() && !(optional && name.is_empty()))
                || name.len() > 4096
            {
                return Err("Template IDs must be unique and only geometric gate names may be empty".into());
            }
        }
        if self.plots.iter().any(|p| {
            !matches!(
                p.kind.as_str(),
                "scatter" | "density" | "contour" | "histogram"
            ) || p.spectrum.is_some()
                || p.logicle_settings.values().any(|v| {
                    v.source
                        .as_ref()
                        .is_some_and(|s| s.automatic_population.is_some())
                })
        }) || self
            .gates
            .iter()
            .any(|g| matches!(g.definition, GateDefinition::Quality(_)))
        {
            return Err("Template contains unsupported or sample-bound metadata".into());
        }
        if serde_json::to_vec(self).map_err(|e| e.to_string())?.len() > MAX_BYTES {
            return Err("Template exceeds 1,900,000 bytes".into());
        }
        Ok(())
    }
    fn remap(
        &mut self,
        pids: &HashMap<String, String>,
        gids: &HashMap<String, String>,
        channels: &HashMap<usize, usize>,
    ) -> Result<(), String> {
        let pid = |id: &String| pids.get(id).cloned().ok_or("Missing template plot");
        let gid = |id: &String| gids.get(id).cloned().ok_or("Missing template gate");
        let channel = |i: usize| channels.get(&i).copied().ok_or("Unknown template channel");
        self.active_plot_id = self.active_plot_id.as_ref().map(pid).transpose()?;
        for p in &mut self.plots {
            p.id = pid(&p.id)?;
            p.settings.x = channel(p.settings.x)?;
            p.settings.y = channel(p.settings.y)?;
            p.logicle_settings = std::mem::take(&mut p.logicle_settings)
                .into_iter()
                .map(|(i, v)| Ok((channel(i)?, v)))
                .collect::<Result<_, String>>()?;
            p.population_gate_id = p.population_gate_id.as_ref().map(gid).transpose()?;
            p.selected_gate_id = p.selected_gate_id.as_ref().map(gid).transpose()?;
        }
        for g in &mut self.gates {
            g.id = gid(&g.id)?;
            g.parent_id = g.parent_id.as_ref().map(gid).transpose()?;
            match &mut g.definition {
                GateDefinition::Geometry(d) => {
                    d.owner_plot_id = d.owner_plot_id.as_ref().map(pid).transpose()?;
                    d.x = channel(d.x)?;
                    d.y = channel(d.y)?;
                }
                GateDefinition::Logical(d) => {
                    d.logic.left_id = d.logic.left_id.as_ref().map(gid).transpose()?;
                    d.logic.right_id = gid(&d.logic.right_id)?;
                }
                _ => return Err("Sample-specific quality gates cannot be transferred".into()),
            }
        }
        Ok(())
    }
}

// Matching is deliberately conservative. Unique, exact names preserve local
// IDs and order. No retained object may silently inherit a replaced dependency.
fn mapped_ids<'a, 'b>(
    mode: Mode,
    prefix: &str,
    incoming: impl Iterator<Item = (&'a String, &'a String)>,
    old: impl Iterator<Item = (&'b String, &'b String)>,
    fresh: &mut impl FnMut(&str) -> String,
) -> Result<HashMap<String, String>, String> {
    let mut names = HashSet::new();
    let mut targets: HashMap<_, Vec<_>> = HashMap::new();
    if mode == Mode::Match {
        for (id, name) in old {
            targets.entry(name).or_default().push(id);
        }
    }
    let mut ids = HashMap::new();
    for (id, name) in incoming {
        if mode == Mode::Match && name.is_empty() {
            return Err("Cannot match unnamed gates by name".into());
        }
        if mode == Mode::Match && !names.insert(name) {
            return Err(format!("Ambiguous template name {name}"));
        }
        let mapped = match targets.get(name).map(Vec::as_slice) {
            None => fresh(prefix),
            Some([one]) => (*one).clone(),
            _ => return Err(format!("Ambiguous target name {name}")),
        };
        ids.insert(id.clone(), mapped);
    }
    Ok(ids)
}

impl Plan {
    fn new(index: usize, s: &Sample) -> Self {
        Self {
            index,
            plots: s.plots.clone(),
            gates: s.gates.clone(),
            active: s.active_plot_id.clone(),
            plot_change: None,
            mismatches: vec![],
            post_gain: None,
            gain_changes: vec![],
            annotations: None,
            keyword_changes: vec![],
        }
    }
    fn merge_keywords(
        &mut self,
        s: &Sample,
        incoming: &BTreeMap<String, String>,
        rename: bool,
    ) -> Result<(), String> {
        let mut updated = s.annotations.clone().unwrap_or_default();
        let mut used: HashSet<_> = updated
            .keywords
            .keys()
            .chain(updated.statistics.keys())
            .chain(s.original.metadata.keys())
            .map(|name| name.to_uppercase())
            .collect();
        let reserved: HashSet<_> = incoming.keys().map(|name| name.to_uppercase()).collect();
        for (key, value) in incoming {
            let upper = key.to_uppercase();
            let after = if !used.contains(&upper) {
                Some(key.clone())
            } else if !rename
                || updated
                    .keywords
                    .iter()
                    .any(|(k, v)| k.to_uppercase() == upper && v == value)
            {
                None
            } else {
                // Do not consume a name requested by another incoming field.
                // Keep the total within the 80 UTF-16 unit editor limit.
                (1..=used.len() + reserved.len() + 1).find_map(|n| {
                    let suffix = format!("({n})");
                    let mut stem = key.clone();
                    while stem.encode_utf16().count() + suffix.len() > 80 {
                        stem.pop();
                    }
                    let candidate = format!("{stem}{suffix}");
                    let upper = candidate.to_uppercase();
                    (!used.contains(&upper) && !reserved.contains(&upper)).then_some(candidate)
                })
            };
            // Preview only names. The selected values are visible in the picker.
            self.keyword_changes.push(json!({"key":key, "after":after}));
            if let Some(name) = after {
                used.insert(name.to_uppercase());
                updated.keywords.insert(name, value.clone());
            }
        }
        if !updated.keywords.is_empty() {
            updated.validate()?;
            self.annotations = Some(updated);
        }
        Ok(())
    }
    fn merge(
        &mut self,
        s: &Sample,
        mut t: Template,
        mode: Mode,
        fresh: &mut impl FnMut(&str) -> String,
    ) -> Result<(), String> {
        let data = s.data();
        let mut channels = HashMap::new();
        for (i, name) in t.channels.iter().enumerate() {
            let mut hits = data
                .channels
                .iter()
                .enumerate()
                .filter(|(_, c)| &c.name == name);
            let Some((j, c)) = hits.next() else {
                return Err(format!("Missing target channel {name}"));
            };
            if hits.next().is_some() || !s.native_plot_axis_available(j) {
                return Err(format!("Unavailable or ambiguous target channel {name}"));
            }
            data.require_channels(&[j])?;
            channels.insert(i, j);
            if let Some(label) = t
                .labels
                .as_ref()
                .map(|v| &v[i])
                .filter(|label| **label != c.label)
            {
                self.mismatches
                    .push(json!({"channel":name,"source_label":label,"target_label":c.label}));
            }
        }
        if let Some(values) = &t.post_gain {
            // Only the channels represented by the template are replaced.
            // Keep unrelated target channels and their existing factors.
            let mut gains = s
                .post_gain
                .clone()
                .unwrap_or_else(|| vec![1.; data.channels.len()]);
            if gains.len() != data.channels.len() {
                return Err("Post gain sample or channels changed".into());
            }
            for (i, &after) in values.iter().enumerate() {
                let j = channels[&i];
                if gains[j] != after {
                    self.gain_changes.push(
                        json!({"channel": t.channels[i], "before": gains[j], "after": after}),
                    );
                    gains[j] = after;
                }
            }
            if !self.gain_changes.is_empty() {
                self.post_gain = Some(gains);
            }
        }
        let pids = mapped_ids(
            if mode == Mode::Plot { Mode::Match } else { mode },
            "p",
            t.plots.iter().map(|p| (&p.id, &p.name)),
            s.plots.iter().map(|p| (&p.id, &p.name)),
            fresh,
        )?;
        let mut gids = if mode == Mode::Plot {
            named_plot::gate_ids(&t, &pids, &s.gates, fresh)?
        } else {
            mapped_ids(
                mode,
                "g",
                t.gates.iter().map(|g| (&g.id, &g.name)),
                s.gates.iter().map(|g| (&g.id, &g.name)),
                fresh,
            )?
        };
        crate::partition_gates::remap_ids(&t.gates, &mut gids, &s.gates)?;
        t.remap(&pids, &gids, &channels)?;
        plots::validate_metadata(data, &t.gates, &t.plots, t.active_plot_id.as_deref())?;
        for g in &t.gates {
            if let Some(d) = g.geometry().filter(|d| d.polygon_rule.is_some()) {
                if let crate::gates::Shape::Polygon { vertices } = &d.shape {
                    crate::ncf_polygon::GridPolygon::prepare(vertices)?;
                }
            }
        }
        if mode == Mode::Plot {
            named_plot::stage(self, &mut t)?;
        }
        if mode == Mode::Replace {
            self.plots = t.plots;
            self.gates = t.gates;
            self.active = t.active_plot_id;
            return Ok(());
        }
        if mode == Mode::Match {
            let ps: HashSet<_> = pids.values().map(String::as_str).collect();
            let gs: HashSet<_> = gids.values().map(String::as_str).collect();
            for p in &self.plots {
                if !ps.contains(p.id.as_str())
                    && [&p.population_gate_id, &p.selected_gate_id]
                        .into_iter()
                        .flatten()
                        .any(|id| gs.contains(id.as_str()))
                {
                    return Err(format!(
                        "Unmatched plot {} depends on a matched gate",
                        p.name
                    ));
                }
            }
            for g in &self.gates {
                if gs.contains(g.id.as_str()) {
                    let replacement = t
                        .gates
                        .iter()
                        .find(|v| v.id == g.id)
                        .ok_or("Missing replacement gate")?;
                    if g.owner_plot_id() != replacement.owner_plot_id()
                        || g.geometry().is_some() != replacement.geometry().is_some()
                    {
                        return Err(format!(
                            "Matched gate {} has a different owner or role",
                            g.name
                        ));
                    }
                } else if g.owner_plot_id().is_some_and(|id| ps.contains(id))
                    || dependencies(g).any(|id| gs.contains(id))
                {
                    return Err(format!(
                        "Unmatched gate {} depends on a matched item",
                        g.name
                    ));
                }
            }
        }
        t.plots.sort_by_key(|p| p.order);
        for mut p in t.plots {
            if let Some(old) = self.plots.iter_mut().find(|v| v.id == p.id) {
                p.order = old.order;
                p.visible |= old.visible;
                *old = p;
            } else {
                p.order = self.plots.len();
                self.plots.push(p);
            }
        }
        for g in t.gates {
            if let Some(old) = self.gates.iter_mut().find(|v| v.id == g.id) {
                *old = g;
            } else {
                self.gates.push(g);
            }
        }
        self.active = self.active.take().or(t.active_plot_id);
        plots::validate_metadata(data, &self.gates, &self.plots, self.active.as_deref())
    }
}

impl Session {
    pub(crate) fn ordinary_target(&self, id: &str) -> Result<(usize, &Sample), String> {
        let (index, s) = self
            .samples
            .iter()
            .enumerate()
            .find(|(_, s)| s.id == id)
            .ok_or("Unknown target sample")?;
        if !s.supports_template()
            || s.ordinary_source.is_some()
            || s.compensation_source_id.is_some()
            || !plots::gate_removal::references(self, s).is_empty()
        {
            return Err("Cannot change analyses with live controls or spectrum plots".into());
        }
        Ok((index, s))
    }
    pub(crate) fn export_template(&self, payload: Value) -> Result<Value, String> {
        let req: Export = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let (_, sample) = self.ordinary_target(&req.sample_id)?;
        let mut template = Template::from_sample(sample, req.plot_id.as_deref())?;
        if !req.keyword_names.is_empty() {
            if req.plot_id.is_some() {
                return Err("Plot templates cannot include sample keywords".into());
            }
            template.keywords = select_keywords(
                sample.annotations.as_ref().map(|a| &a.keywords),
                &req.keyword_names,
            )?;
            template.version = 3;
            template.check()?;
        }
        serde_json::to_value(template).map_err(|e| e.to_string())
    }
    fn prepare_template(&self, payload: Value) -> Result<Prepared, String> {
        let req: Apply = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        if !distinct(&req.targets)
            || req.targets.len() > self.samples.len()
            || req
                .source_id
                .as_ref()
                .is_some_and(|id| req.targets.contains(id))
        {
            return Err("Select distinct target samples".into());
        }
        if req.mode == Some(Mode::Plot) && (req.plot_id.is_none() || req.source_id.is_none()) {
            return Err("Plot paste requires a single source plot".into());
        }
        let (template, mode, keywords) = match (req.template, req.source_id) {
            (Some(raw), None) if req.plot_id.is_none() => {
                let imported = Template::for_import(raw, &req.keyword_names)?;
                (
                    imported.template,
                    req.mode.ok_or("Choose an explicit template mode")?,
                    imported.keywords,
                )
            }
            (None, Some(id)) => {
                let (_, source) = self.ordinary_target(&id)?;
                if req.plot_id.is_some() && !req.keyword_names.is_empty() {
                    return Err("Plot templates cannot include sample keywords".into());
                }
                (
                    Template::from_sample(source, req.plot_id.as_deref())?,
                    req.mode.unwrap_or(Mode::Append),
                    select_keywords(
                        source.annotations.as_ref().map(|a| &a.keywords),
                        &req.keyword_names,
                    )?,
                )
            }
            _ => return Err("Specify one template or one source sample".into()),
        };
        let (plans, next) = self.plan_targets(
            &req.targets,
            |_| &template,
            mode,
            keywords.as_ref(),
            req.rename_conflicts,
        )?;
        Ok(Prepared {
            mode,
            plots: template.plots.len(),
            gates: template.gates.len(),
            plans,
            next,
        })
    }

    // Every target in a batch shares this ID sequence. No allocation or gain
    // change is published until all targets have passed the same preflight.
    fn plan_targets<'a>(
        &self,
        targets: &[String],
        template_at: impl Fn(usize) -> &'a Template,
        mode: Mode,
        keywords: Option<&BTreeMap<String, String>>,
        rename_conflicts: bool,
    ) -> Result<(Vec<Plan>, u64), String> {
        self.plan_assignments(targets.iter().enumerate().map(|(position, id)| Assignment {
            sample_id: id,
            template: template_at(position),
            mode,
            keywords,
            rename_conflicts,
        }))
    }

    fn plan_assignments<'a>(
        &self,
        assignments: impl ExactSizeIterator<Item = Assignment<'a>>,
    ) -> Result<(Vec<Plan>, u64), String> {
        let mut next = self.next_id;
        let mut fresh = |prefix: &str| loop {
            next = next.wrapping_add(1);
            let id = format!("{prefix}{next}");
            if !self.identity_in_use(&id)
                && (prefix != "g"
                    || ["Q1", "Q2", "Q3", "Q4", "M1", "M2"]
                        .iter()
                        .all(|part| !self.identity_in_use(&format!("{id}_{part}"))))
            {
                break id;
            }
        };
        let mut plans = Vec::with_capacity(assignments.len());
        for Assignment {
            sample_id: id,
            template,
            mode,
            keywords,
            rename_conflicts,
        } in assignments
        {
            let (index, s) = self.ordinary_target(id)?;
            if mode != Mode::Append
                && s.gates
                    .iter()
                    .any(|g| matches!(g.definition, GateDefinition::Quality(_)))
            {
                return Err("Cannot replace analyses with sample-specific quality gates".into());
            }
            let mut plan = Plan::new(index, s);
            plan.merge(s, template.clone(), mode, &mut fresh)
                .map_err(|e| format!("{id}: {e}"))?;
            if let Some(fields) = keywords {
                plan.merge_keywords(s, fields, rename_conflicts)
                    .map_err(|e| format!("{id}: {e}"))?;
            }
            if let Some(gains) = &plan.post_gain {
                // Check even the last target before any metadata or working
                // values are changed. No event buffers survive the preview.
                let first = gains
                    .iter()
                    .position(|&g| g != 1.)
                    .ok_or("Invalid template post gain")?;
                self.validate_gains(s, first, gains)
                    .map_err(|e| format!("{id}: {e}"))?;
                let data = s.ungained_data();
                for (column, &gain) in data.columns.iter().zip(gains) {
                    if gain != 1. {
                        for &value in column {
                            crate::post_gain::adjusted(value, gain)
                                .map_err(|e| format!("{id}: {e}"))?;
                        }
                    }
                }
            }
            plans.push(plan);
        }
        Ok((plans, next))
    }

    fn template_preview_row(&self, plan: &Plan) -> Value {
        let sample = &self.samples[plan.index];
        let mut row = json!({
            "sample_id": sample.id,
            "plots_before": sample.plots.len(),
            "gates_before": sample.gates.len(),
            "plots_after": plan.plots.len(),
            "gates_after": plan.gates.len(),
            "label_mismatches": plan.mismatches,
            "gain_changes": plan.gain_changes,
            "keyword_changes": plan.keyword_changes
        });
        if let Some(change) = &plan.plot_change {
            row["plot_change"] = change.clone();
        }
        row
    }
    pub(crate) fn preview_template(&self, payload: Value) -> Result<Value, String> {
        let prepared = self.prepare_template(payload)?;
        let targets: Vec<_> = prepared.plans.iter().map(|p| self.template_preview_row(p)).collect();
        Ok(
            json!({"mode":prepared.mode,"plot_count":prepared.plots,"gate_count":prepared.gates,"targets":targets}),
        )
    }
    pub(crate) fn apply_template(&mut self, payload: Value) -> Result<Value, String> {
        let prepared = self.prepare_template(payload)?;
        self.commit_analyses(prepared.plans, prepared.next, "apply_template")
    }
    pub(crate) fn set_plot_populations(&mut self, payload: Value) -> Result<Value, String> {
        let req: Populations = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let (index, s) = self.ordinary_target(&req.sample_id)?;
        if !distinct(&req.plot_ids) || req.plot_ids.len() > s.plots.len() {
            return Err("Select distinct plots on the same sample".into());
        }
        if req
            .gate_id
            .as_ref()
            .is_some_and(|id| !s.gates.iter().any(|g| &g.id == id))
        {
            return Err("Unknown population on this sample".into());
        }
        let mut plan = Plan::new(index, s);
        for id in req.plot_ids {
            let p = plan
                .plots
                .iter_mut()
                .find(|p| p.id == id)
                .ok_or("Unknown plot on this sample")?;
            p.population_gate_id = req.gate_id.clone();
        }
        plots::synchronize_dynamic(&mut plan.gates, &plan.plots)?;
        plots::validate_metadata(s.data(), &plan.gates, &plan.plots, plan.active.as_deref())?;
        self.commit_analyses(vec![plan], self.next_id, "set_plot_populations")
    }
    fn commit_analyses(
        &mut self,
        plans: Vec<Plan>,
        next: u64,
        label: &str,
    ) -> Result<Value, String> {
        let mut undo = Vec::with_capacity(plans.len());
        let result = (|| {
            for plan in plans {
                let s = &self.samples[plan.index];
                undo.push((plan.index, EditSnapshot::capture(s), s.gained.clone()));
                if let Some(gains) = plan.post_gain {
                    let id = s.id.clone();
                    self.replace_post_gain(&id, Some(gains))?;
                }
                let s = &mut self.samples[plan.index];
                if let Some(annotations) = plan.annotations {
                    s.annotations = Some(annotations);
                }
                s.plots = plan.plots;
                s.gates = plan.gates;
                s.active_plot_id = plan.active;
                s.sync_active_plot_aliases();
            }
            self.view()
        })();
        let mut view = match result {
            Ok(v) => v,
            Err(e) => {
                for (i, old, data) in undo {
                    let sample = &mut self.samples[i];
                    old.restore_metadata(sample);
                    sample.post_gain = old.post_gain;
                    sample.gained = data;
                }
                return Err(e);
            }
        };
        self.next_id = next;
        for (_, old, _) in undo {
            self.record_edit(old, label, false);
        }
        view["edit_history"] = self.edit_history_view();
        Ok(view)
    }
}
