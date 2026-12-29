//! Plot-node paste. Match the requested window by exact name. Ancestor
//! windows can supply a population but are never replaced by a child paste.
use super::{dependencies, Gate, Plan, Template};
use serde_json::json;
use std::collections::{HashMap, HashSet};

pub(super) fn gate_ids(
    template: &Template,
    plots: &HashMap<String, String>,
    existing: &[Gate],
    fresh: &mut impl FnMut(&str) -> String,
) -> Result<HashMap<String, String>, String> {
    // A name such as "P1" on another plot is not a match. Preserve locally
    // unique IDs so downstream populations still refer to the same region.
    let mut old = HashMap::new();
    for g in existing {
        old.entry((g.owner_plot_id(), g.name.as_str()))
            .or_insert_with(Vec::new)
            .push(g);
    }
    let mut ids = HashMap::new();
    let mut seen = HashSet::new();
    for g in &template.gates {
        if g.name.is_empty() {
            return Err("Cannot match unnamed gates by name".into());
        }
        let owner = g
            .owner_plot_id()
            .map(|p| {
                plots
                    .get(p)
                    .map(String::as_str)
                    .ok_or("Missing template plot")
            })
            .transpose()?;
        let key = (owner, g.name.as_str());
        if !seen.insert(key) {
            return Err(format!("Ambiguous template gate {}", g.name));
        }
        let id = match old.get(&key).map(Vec::as_slice) {
            None => fresh("g"),
            Some([local]) => {
                if local.geometry().is_some() != g.geometry().is_some()
                    || crate::partition_gates::key(local).map(|(_, part)| part)
                        != crate::partition_gates::key(g).map(|(_, part)| part)
                {
                    return Err(format!("Mismatched gate role {}", g.name));
                }
                local.id.clone()
            }
            _ => return Err(format!("Ambiguous target gate {}", g.name)),
        };
        ids.insert(g.id.clone(), id);
    }
    Ok(ids)
}

// Called on a disposable plan, after remapping the template to local axes.
// Nothing in the workspace is changed until every target passes this check.
pub(super) fn stage(plan: &mut Plan, incoming: &mut Template) -> Result<(), String> {
    let root = incoming
        .active_plot_id
        .as_deref()
        .ok_or("Missing source plot")?;
    let plot = incoming
        .plots
        .iter()
        .find(|p| p.id == root)
        .ok_or("Missing source plot")?;
    let has_plot = |id: &str| plan.plots.iter().any(|p| p.id == id);
    let replace = has_plot(root);
    let mut reused = HashSet::new();
    let mut written = HashSet::new();
    let mut updated = Vec::new();
    for g in &incoming.gates {
        let existing = plan.gates.iter().find(|other| other.id == g.id);
        if g.owner_plot_id() == Some(root) {
            if existing.is_some() {
                updated.push(g.name.as_str());
            }
            written.insert(g.id.as_str());
            continue;
        }
        // There may be other children on an existing supporting plot.
        // Reuse only exactly equivalent local gates and logical operands.
        if existing.is_some() || g.owner_plot_id().is_some_and(has_plot) {
            if existing != Some(g) {
                return Err(format!("Different supporting population {}", g.name));
            }
            reused.insert(g.id.clone());
        }
    }

    let obsolete = plan
        .gates
        .iter()
        .filter(|g| g.owner_plot_id() == Some(root) && !written.contains(g.id.as_str()))
        .collect::<Vec<_>>();
    let remove: HashSet<_> = obsolete.iter().map(|g| g.id.clone()).collect();
    for p in &plan.plots {
        if p.id != root
            && [&p.population_gate_id, &p.selected_gate_id]
                .into_iter()
                .flatten()
                .any(|id| remove.contains(id))
        {
            return Err(format!(
                "Plot {} still needs a gate that would be removed",
                p.name
            ));
        }
    }
    let mut affected = HashSet::new();
    let mut dependents = HashMap::<&str, Vec<&str>>::new();
    for g in &plan.gates {
        if remove.contains(&g.id) {
            continue;
        }
        if written.contains(g.id.as_str()) {
            affected.insert(g.id.as_str());
            continue;
        }
        for dep in dependencies(g) {
            if remove.contains(dep) {
                return Err(format!(
                    "Gate {} still needs a gate that would be removed",
                    g.name
                ));
            }
            dependents.entry(dep).or_default().push(g.id.as_str());
        }
    }
    let mut queue: Vec<_> = affected.iter().copied().collect();
    while let Some(id) = queue.pop() {
        for &child in dependents.get(id).into_iter().flatten() {
            if affected.insert(child) {
                queue.push(child);
            }
        }
    }
    let downstream: Vec<_> = plan
        .plots
        .iter()
        .filter(|p| {
            p.id != root
                && p.population_gate_id
                    .as_deref()
                    .is_some_and(|id| affected.contains(id))
        })
        .map(|p| p.name.as_str())
        .collect();
    plan.plot_change = Some(json!({
        "plot":plot.name,
        "target":replace.then_some(root),
        "updated":updated,
        "removed":obsolete.iter().map(|g|g.name.as_str()).collect::<Vec<_>>(),
        "downstream":downstream,
    }));
    incoming.plots.retain(|p| p.id == root || !has_plot(&p.id));
    incoming.gates.retain(|g| !reused.contains(&g.id));
    plan.gates.retain(|g| !remove.contains(&g.id));
    Ok(())
}
