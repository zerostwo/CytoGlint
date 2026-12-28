//! One sample, one reviewed dependency closure, one undo entry.
//! Minimized plots participate. Independent, unowned gates survive.
use super::{gate_removal, removed_with_legacy, validate_metadata};
use crate::{
    control_gates,
    edit_history::EditSnapshot,
    session::{Sample, Session},
};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

struct Plan {
    index: usize,
    blocked: bool,
    removed: HashSet<String>,
    impact: Value,
}

pub(crate) fn protected_owners<'a>(session: &'a Session, sample: &'a Sample) -> HashSet<&'a str> {
    // Standard control plots are protected even if they no longer have gates.
    // A linked model can also point to an ordinary plot via a logical gate,
    // an unowned legacy descendant, or an inactive reference declaration.
    let mut owners: HashSet<_> = sample
        .plots
        .iter()
        .filter(|p| control_gates::protected_plot(sample, &p.id))
        .map(|p| p.id.as_str())
        .collect();
    let mut pending: Vec<_> = gate_removal::references(session, sample)
        .into_iter()
        .collect();
    pending.extend(sample.control_gate_groups.iter().flat_map(|g| g.gate_ids()));
    for group in &session.ordinary_specimens {
        for control in &group.config.controls {
            if control.sample_id == sample.id {
                pending.push(&control.positive_gate_id);
                pending.extend(control.negative_gate_id.as_deref());
            }
        }
        if let Some(n) = &group.config.universal_negative {
            if n.sample_id == sample.id {
                pending.push(&n.gate_id);
            }
        }
    }
    for group in &session.spectral_specimens {
        for b in &group.config.backgrounds {
            if b.sample_id == sample.id {
                pending.extend(b.gate_id.as_deref());
            }
        }
    }
    if !pending.is_empty() {
        let by_id: HashMap<_, _> = sample.gates.iter().map(|g| (g.id.as_str(), g)).collect();
        let mut visited = HashSet::new();
        while let Some(id) = pending.pop() {
            if !visited.insert(id) {
                continue;
            }
            if let Some(gate) = by_id.get(id) {
                owners.extend(gate.owner_plot_id());
                pending.extend(gate.parent_id.as_deref());
                if let Some(logic) = gate.logic() {
                    pending.extend(logic.operands());
                }
            }
        }
    }
    owners
}

fn resolve(session: &Session, payload: &Value) -> Result<Plan, String> {
    let id = payload["sample_id"]
        .as_str()
        .filter(|id| !id.trim().is_empty())
        .ok_or("Missing sample_id")?;
    let index = session
        .samples
        .iter()
        .position(|s| s.id == id)
        .ok_or("Sample does not exist")?;
    let sample = &session.samples[index];
    if sample.plots.is_empty() {
        return Err("No plots to delete in this sample".into());
    }
    let protected = protected_owners(session, sample);
    let owned: HashSet<_> = sample
        .gates
        .iter()
        .filter(|g| g.owner_plot_id().is_some())
        .map(|g| g.id.clone())
        .collect();
    let removed = removed_with_legacy(&sample.gates, owned.clone());
    // Emit stable sample order rather than hash-table order so the exact
    // preview can be checked again just before applying the change.
    let impact = json!({
        "sample_id": id,
        "plot_ids": sample.plots.iter().map(|p| &p.id).collect::<Vec<_>>(),
        "owned_gate_ids": sample.gates.iter().filter(|g| owned.contains(&g.id)).map(|g| &g.id).collect::<Vec<_>>(),
        "legacy_descendant_gate_ids": sample.gates.iter()
            .filter(|g| removed.contains(&g.id) && !owned.contains(&g.id) && g.logic().is_none()).map(|g| &g.id).collect::<Vec<_>>(),
        "dependent_logical_gate_ids": sample.gates.iter()
            .filter(|g| removed.contains(&g.id) && g.logic().is_some()).map(|g| &g.id).collect::<Vec<_>>(),
        "protected_plot_ids": sample.plots.iter().filter(|p| protected.contains(p.id.as_str())).map(|p| &p.id).collect::<Vec<_>>()
    });
    Ok(Plan {
        index,
        blocked: !protected.is_empty(),
        removed,
        impact,
    })
}

pub(super) fn impact(session: &Session, payload: Value) -> Result<Value, String> {
    if !payload.as_object().is_some_and(|object| object.len() == 1) {
        return Err("Expected only sample_id for plot deletion preview".into());
    }
    Ok(resolve(session, &payload)?.impact)
}

pub(super) fn delete(session: &mut Session, payload: Value) -> Result<Value, String> {
    if payload["dependency_policy"] != "reset_populations" {
        return Err("Deleting plots requires dependency_policy=reset_populations".into());
    }
    let mut plan = resolve(session, &payload)?;
    plan.impact["dependency_policy"] = json!("reset_populations");
    if plan.blocked {
        return Err("Control or linked reference plots cannot be deleted together".into());
    }
    if payload != plan.impact {
        return Err("Plot deletion preview is stale or incomplete".into());
    }

    let sample = &mut session.samples[plan.index];
    let before = EditSnapshot::capture(sample);
    // No surviving gate depends on a removed object and no control model
    // references it. A metadata snapshot suffices, even for large NCF wells.
    sample.plots.clear();
    sample.active_plot_id = None;
    sample.gates.retain(|g| !plan.removed.contains(&g.id));
    sample.sync_active_plot_aliases();
    control_gates::reconcile_groups(sample, &before.gates);
    let result = validate_metadata(sample.data(), &sample.gates, &sample.plots, None)
        .and_then(|_| session.view());
    let mut view = match result {
        Ok(view) => view,
        Err(error) => {
            before.restore_metadata(&mut session.samples[plan.index]);
            return Err(error);
        }
    };
    session.record_edit(before, "delete_plots", false);
    view["edit_history"] = session.edit_history_view();
    Ok(view)
}
