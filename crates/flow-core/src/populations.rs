//! Reviewable population suggestions on the current analysis layer. The input
//! contains marker assignments, never caller-supplied gate geometry or counts.
mod density;
mod immune;
mod rules;
use crate::{
    edit_history::EditSnapshot,
    numerics::Transform,
    plots::{self, PlotState},
    session::{
        preview_indices, Gate, GateDefinition, GeometricGate, PlotSettings, Sample, Session,
    },
};
use density::{display, Fit};
use rules::{Node, Tree};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Input {
    sample_id: String,
    parent: Option<String>,
    scatter: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tumor: Option<f64>,
    channels: BTreeMap<String, usize>,
    cuts: BTreeMap<String, f64>,
}

struct Proposal {
    report: Value,
    plots: Vec<PlotState>,
    gates: Vec<Gate>,
    next: u64,
}

fn median(mut v: Vec<f32>) -> f64 {
    median_in_place(&mut v)
}

fn median_in_place(v: &mut [f32]) -> f64 {
    let k = v.len() / 2;
    let even = v.len() % 2 == 0;
    let (before, m, _) = v.select_nth_unstable_by(k, f32::total_cmp);
    if even {
        (*m as f64 + before.iter().copied().fold(f32::NEG_INFINITY, f32::max) as f64) / 2.
    } else {
        *m as f64
    }
}

impl Session {
    fn propose_populations(
        &self,
        s: &Sample,
        input: &Input,
        fit: &mut Option<immune::Background>,
    ) -> Result<Proposal, String> {
        let d = s.data();
        let keys: &[&str] = if let Some(k) = input.tumor {
            if input.parent.is_some()
                || input.scatter
                || input.channels.len() != 4
                || ![3., 3.5, 4., 4.5, 5.].contains(&k)
                || input.cuts.iter().any(|(key, &v)| key != "FSC-A" || v < 0.)
            {
                return Err("Check tumor screen settings".into());
            }
            &["FSC-A", "SSC-A", "FSC-H", "CD45"]
        } else if input.scatter {
            &["FSC-A", "SSC-A"]
        } else {
            &[
                "dead", "CD45", "CD3", "CD4", "CD8", "NK1.1", "CD19", "CD11b", "F4/80", "Ly6G",
                "CD86", "CD206", "IFNg", "Arg1", "iNOS",
            ]
        };
        let mut used = HashSet::new();
        if (input.scatter && (input.channels.len() != 2 || !input.cuts.is_empty()))
            || (!input.scatter && !input.channels.contains_key("CD45"))
            || input.channels.iter().any(|(key, &i)| {
                !keys.contains(&key.as_str())
                    || !used.insert(i)
                    || i >= d.channels.len()
                    || !s.native_channel_selectable(i)
            })
            || input.cuts.iter().any(|(key, x)| {
                !input.channels.contains_key(key) || !x.is_finite() || x.abs() > f32::MAX as f64
            })
        {
            return Err("Check marker assignments and thresholds".into());
        }
        d.require_channels(&input.channels.values().copied().collect::<Vec<_>>())?;
        let root = if let Some(id) = &input.parent {
            let index = s
                .gates
                .iter()
                .position(|g| &g.id == id)
                .ok_or("Missing parent gate")?;
            Some(s.masks()?[index].as_slice()?.to_vec())
        } else {
            None
        };
        let total = root
            .as_ref()
            .map_or(d.events(), |r| r.iter().filter(|&&x| x).count());
        let sample: Vec<_> = if input.tumor.is_some() {
            vec![]
        } else {
            let mut ranks = preview_indices(total, 50000).into_iter().peekable();
            (0..d.events())
                .filter(|&i| root.as_ref().is_none_or(|r| r[i]))
                .enumerate()
                .filter_map(|(rank, i)| {
                    if ranks.peek() == Some(&rank) {
                        ranks.next();
                        Some(i)
                    } else {
                        None
                    }
                })
                .collect()
        };
        let get = |key: &str, i: usize| d.columns[input.channels[key]][i] as f64;
        let mut tree = Tree {
            nodes: vec![],
            denominator: None,
            fits: BTreeMap::new(),
            input,
            data: d,
        };
        let mut points = vec![];
        let mut screen = None;
        if let Some(k) = input.tumor {
            let background = match fit {
                Some(bg) => bg,
                None => fit.insert(immune::fit(s, input)?),
            };
            let mut plan = immune::screen(background, k);
            points = std::mem::take(&mut plan.points);
            tree.nodes = std::mem::take(&mut plan.nodes);
            screen = Some(plan);
        } else if input.scatter {
            let events: Vec<_> = sample
                .iter()
                .map(|&i| [get("FSC-A", i), get("SSC-A", i)])
                .filter(|p| p.iter().all(|x| x.is_finite()))
                .collect();
            points = preview_indices(events.len(), 1200)
                .iter()
                .map(|&i| events[i])
                .collect();
            for (rank, shape) in density::islands(&events).into_iter().enumerate() {
                tree.nodes.push(Node {
                    name: format!("FSC/SSC · {}", rank + 1),
                    parent: None,
                    x: "FSC-A".into(),
                    y: Some("SSC-A".into()),
                    shape,
                    classified: false,
                });
            }
        } else {
            for key in input.channels.keys() {
                let values = sample
                    .iter()
                    .map(|&i| get(key, i))
                    .filter(|x| x.is_finite())
                    .map(display)
                    .collect();
                tree.fits.insert(
                    key.clone(),
                    density::fit(values, input.cuts.get(key).copied()),
                );
            }
            tree.markers();
        }

        // Reserve collision-free IDs locally. Even a failed apply consumes no IDs.
        let mut next = self.next_id;
        let mut reserve = |prefix: &str| loop {
            next = next.wrapping_add(1);
            let id = format!("{prefix}{next}");
            if !self.identity_in_use(&id) {
                break id;
            }
        };
        let mut plots: Vec<PlotState> = vec![];
        let mut gates = s.gates.clone();
        let mut rows = Vec::new();
        let mut start = input.parent.clone();
        let mut base_count = total;
        let mut extra = None;
        if let Some(plan) = screen {
            let id = reserve("q");
            let name = format!("Auto · QC · {id}");
            base_count = plan.info["qc"]["good"].as_u64().unwrap() as usize;
            rows.push(json!({"name":name,"id":id,"parent":null,"depth":0,"count":base_count,"denominator":total,"x":"","y":null,"median":null,"shape":{"type":"quality"},"classified":false}));
            gates.push(Gate {
                id: id.clone(),
                name,
                parent_id: None,
                definition: GateDefinition::Quality(plan.quality),
            });
            start = Some(id);
            extra = Some(plan.info);
        }
        let offset = gates.len();
        let transform = if input.scatter {
            Transform::Linear
        } else {
            Transform::Asinh {
                cofactor: density::COFACTOR,
            }
        };
        for node in &tree.nodes {
            let parent = node
                .parent
                .map(|i| gates[offset + i].id.clone())
                .or_else(|| start.clone());
            let x = input.channels[&node.x];
            let y = node.y.as_ref().map_or(x, |k| input.channels[k]);
            let owner = if let Some(p) = plots
                .iter()
                .find(|p| p.settings.x == x && p.settings.y == y && p.population_gate_id == parent)
            {
                p.id.clone()
            } else {
                let settings = PlotSettings {
                    x,
                    y,
                    x_transform: transform.clone(),
                    y_transform: transform.clone(),
                    ..Default::default()
                };
                let title = node
                    .y
                    .as_ref()
                    .map_or_else(|| node.x.clone(), |k| format!("{} × {k}", node.x));
                let mut p = PlotState::new(
                    reserve("p"),
                    format!("Auto · {title}"),
                    settings,
                    s.plots.len() + plots.len(),
                );
                p.population_gate_id = parent.clone();
                p.kind = if x == y { "histogram" } else { "density" }.into();
                let id = p.id.clone();
                plots.push(p);
                id
            };
            let base = format!("Auto · {}", node.name);
            let mut name = base.clone();
            let mut suffix = 1;
            while gates.iter().any(|g| g.name == name) {
                suffix += 1;
                name = format!("{base} ({suffix})");
            }
            gates.push(Gate {
                id: reserve("g"),
                name,
                parent_id: parent,
                definition: GateDefinition::Geometry(GeometricGate {
                    x,
                    y,
                    shape: node.shape.clone(),
                    x_transform: transform.clone(),
                    y_transform: transform.clone(),
                    owner_plot_id: Some(owner),
                    dynamic_axes: true,
                    polygon_rule: None,
                    ellipse_frame: None,
                }),
            });
        }
        // The tumor chain starts at its own acquisition QC root.
        let base = if input.tumor.is_some() {
            s.gates.len()
        } else {
            0
        };
        let masks = plots::gate_masks(d, &gates[base..])?;
        let new_nodes = gates.split_off(offset);
        let mut assigned = vec![false; d.events()];

        let mut kept = gates.split_off(s.gates.len());
        let mut counts = vec![];
        let mut depths = vec![];
        for (i, gate) in new_nodes.into_iter().enumerate() {
            let node = &tree.nodes[i];
            let mask = masks[offset + i - base].as_slice()?;
            let column = &d.columns[input.channels[&node.x]];
            let values: Vec<_> = mask
                .iter()
                .enumerate()
                .filter(|(_, hit)| **hit)
                .map(|(j, _)| {
                    if node.classified || input.scatter {
                        assigned[j] = true;
                    }
                    column[j]
                })
                .collect();
            let count = values.len();
            let depth = node
                .parent
                .map_or(usize::from(extra.is_some()), |p| depths[p] + 1);
            counts.push(count);
            depths.push(depth);
            if count == 0 {
                continue;
            }
            rows.push(json!({"name":gate.name,"id":gate.id,"parent":gate.parent_id,"depth":depth,
                "count":count,"denominator":node.parent.map_or(base_count,|p|counts[p]),"x":node.x,"y":node.y,
                "median":median(values),"shape":node.shape,"classified":node.classified}));
            kept.push(gate);
        }
        plots.retain(|p| kept.iter().any(|g| g.owner_plot_id() == Some(&p.id)));
        for (i, p) in plots.iter_mut().enumerate() {
            p.order = s.plots.len() + i;
        }
        if extra.is_some() {
            if kept.len() != 4 {
                kept.clear();
                rows.clear();
                plots.clear();
            } else {
                let mut plot = PlotState::new(
                    reserve("p"),
                    "CD45 candidates".into(),
                    PlotSettings {
                        x: input.channels["FSC-A"],
                        y: input.channels["SSC-A"],
                        x_transform: Transform::Linear,
                        y_transform: Transform::Linear,
                        ..Default::default()
                    },
                    s.plots.len() + plots.len(),
                );
                plot.population_gate_id = Some(kept.last().unwrap().id.clone());
                plot.kind = "density".into();
                plots.push(plot);
            }
        }
        let immune = tree.denominator.map(|p| counts[p]);
        let unknown = immune.map(|n| n - assigned.iter().filter(|&&hit| hit).count());
        let mut report = json!({"method":"flowforge-populations-v1","input":input,"basis":"working","total":total,
            "sample_name":s.display_name.as_ref().unwrap_or(&s.original.name),"channels":d.channels,
            "compensation":s.compensation_state,"post_gain":s.post_gain,"fit_events":sample.len(),
            "cofactor":density::COFACTOR,"fits":tree.fits,"points":points,"rows":rows,
            "immune":immune,"unknown":unknown,"plots":plots.len(),
            "outside":if input.scatter {Some(total-assigned.iter().filter(|&&hit|hit).count())}else{None}});
        if let Some(info) = extra {
            report["method"] = json!("flowforge-tumor-screen-v1");
            report["fit_events"] = info["eligible"].clone();
            report["screen"] = info;
        }
        // Bind the result to the analysis layer and parent membership as well
        // as the reviewed thresholds. Identical counts alone are insufficient.
        use sha2::{Digest, Sha256};
        let mut hash = Sha256::new();
        hash.update(serde_json::to_vec(&(&report, &s.gates, &s.plots)).map_err(|e| e.to_string())?);
        if input.tumor.is_some() {
            hash.update(serde_json::to_vec(&kept).map_err(|e| e.to_string())?);
        }
        if let Some(root) = root {
            hash.update(root.into_iter().map(u8::from).collect::<Vec<_>>());
        }
        for &channel in input.channels.values() {
            for chunk in d.columns[channel].chunks(1024) {
                let mut bytes = [0u8; 4096];
                for (v, b) in chunk.iter().zip(bytes.chunks_exact_mut(4)) {
                    b.copy_from_slice(&v.to_le_bytes());
                }
                hash.update(&bytes[..chunk.len() * 4]);
            }
        }
        report["preview_token"] = json!(format!("{:x}", hash.finalize()));
        Ok(Proposal {
            report,
            plots,
            gates: kept,
            next,
        })
    }

    pub(crate) fn population_preview(&self, payload: Value) -> Result<Value, String> {
        let input: Input =
            serde_json::from_value(payload["input"].clone()).map_err(|e| e.to_string())?;
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == input.sample_id)
            .ok_or("Missing sample")?;
        Ok(self.propose_populations(sample, &input, &mut None)?.report)
    }

    pub(crate) fn apply_populations(&mut self, payload: Value) -> Result<Value, String> {
        self.apply_review(payload, None)
    }

    fn apply_review(
        &mut self,
        payload: Value,
        reviewed: Option<Proposal>,
    ) -> Result<Value, String> {
        let input: Input =
            serde_json::from_value(payload["input"].clone()).map_err(|e| e.to_string())?;
        let idx = self
            .samples
            .iter()
            .position(|s| s.id == input.sample_id)
            .ok_or("Missing sample")?;
        if self.active_id.as_ref() != Some(&input.sample_id) {
            return Err("Active sample changed".into());
        }
        let plan = match reviewed {
            Some(plan) => plan,
            None => self.propose_populations(&self.samples[idx], &input, &mut None)?,
        };
        if plan.gates.is_empty() || payload["token"] != plan.report["preview_token"] {
            return Err("Population preview changed or empty. Preview again.".into());
        }
        let s = &mut self.samples[idx];
        let before = EditSnapshot::capture(s);
        s.active_plot_id = Some(
            plan.plots[if input.tumor.is_some() {
                plan.plots.len() - 1
            } else {
                0
            }]
            .id
            .clone(),
        );
        s.plots.extend(plan.plots);
        s.gates.extend(plan.gates);
        s.sync_active_plot_aliases();
        if let Err(err) =
            plots::validate_metadata(s.data(), &s.gates, &s.plots, s.active_plot_id.as_deref())
        {
            before.restore_metadata(s);
            return Err(err);
        }
        // Appending new gates never changes an existing control gate or matrix.
        let mut view = self.view().map_err(|err| {
            before.restore_metadata(&mut self.samples[idx]);
            err
        })?;
        self.next_id = plan.next;
        self.record_edit(before, "smart_population_apply", false);
        view["edit_history"] = self.edit_history_view();
        Ok(view)
    }
}

#[cfg(any(feature = "wasm", test))]
mod review;
#[cfg(any(feature = "wasm", test))]
pub(crate) use review::ReviewSession;

#[cfg(test)]
mod tests;
