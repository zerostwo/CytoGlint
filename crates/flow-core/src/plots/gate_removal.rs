//! Resolve the same dependency closure for previews and committed deletions.
//! Never loop over single-gate commands: a group creates one edit transaction.
use super::{
    removed_with_legacy, reset_removed_references, synchronize_dynamic, validate_metadata,
};
use crate::{
    control_gates,
    edit_history::EditSnapshot,
    session::{Sample, Session},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Many {
    sample_id: String,
    ids: Vec<String>,
}

struct Plan {
    index: usize,
    ids: Vec<String>,
    removed: HashSet<String>,
    protected: Vec<String>,
}

fn resolve(session: &Session, payload: Value) -> Result<Plan, String> {
    let (index, ids) = if payload.get("ids").is_some() {
        let request: Many = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let index = session
            .samples
            .iter()
            .position(|s| s.id == request.sample_id)
            .ok_or("Sample does not exist")?;
        (index, request.ids)
    } else {
        let id = payload["id"].as_str().ok_or("Missing gate ID")?;
        let index = session
            .samples
            .iter()
            .position(|s| s.gates.iter().any(|g| g.id == id))
            .ok_or("Gate does not exist")?;
        if payload
            .get("sample_id")
            .is_some_and(|v| v != session.samples[index].id.as_str())
        {
            return Err("Gate belongs to another sample".into());
        }
        (index, vec![id.to_owned()])
    };
    let sample = &session.samples[index];
    let requested: HashSet<_> = ids.iter().cloned().collect();
    if requested.is_empty() || requested.len() != ids.len() {
        return Err("Choose distinct gates from one sample".into());
    }
    if sample
        .gates
        .iter()
        .filter(|g| requested.contains(&g.id))
        .count()
        != requested.len()
    {
        return Err("Gate does not exist on this sample".into());
    }
    let removed = removed_with_legacy(&sample.gates, requested);
    let protected = sample
        .gates
        .iter()
        .filter(|g| removed.contains(&g.id) && !control_gates::gate_permissions(sample, &g.id).1)
        .map(|g| g.id.clone())
        .collect();
    Ok(Plan {
        index,
        ids,
        removed,
        protected,
    })
}

pub(crate) fn references<'a>(session: &'a Session, sample: &Sample) -> HashSet<&'a str> {
    let mut ids = HashSet::new();
    let mut add = |sid: &str, gid: &'a str| {
        if sid == sample.id {
            ids.insert(gid);
        }
    };
    for s in &session.samples {
        if let Some(plan) = &s.auto_compensation {
            for control in &plan.input.controls {
                add(&control.sample_id, &control.positive_gate_id);
                if let Some(negative) = &control.negative_gate_id {
                    add(&control.sample_id, negative);
                }
            }
            if let Some(n) = &plan.input.universal_negative {
                add(&n.sample_id, &n.gate_id);
            }
        }
        if let Some(plan) = &s.reference_spectra {
            for (sid, gid) in plan.population_dependencies(session) {
                add(sid, gid);
            }
            // Inactive AF declarations also retire when their gate disappears.
            for af in &plan.input.autofluorescence {
                add(&af.sample_id, &af.positive_gate_id);
                if let Some(n) = &af.negative {
                    add(&n.sample_id, &n.gate_id);
                }
            }
            if let Some(b) = &plan.input.background {
                if let Some(gate) = &b.gate_id {
                    add(&b.sample_id, gate);
                }
            }
        }
    }
    ids
}

pub(super) fn impact(session: &Session, payload: Value) -> Result<Value, String> {
    let plan = resolve(session, payload)?;
    let sample = &session.samples[plan.index];
    let removed = &plan.removed;
    let referenced = references(session, sample);
    let removed_gates = sample
        .gates
        .iter()
        .filter(|g| removed.contains(&g.id))
        .collect::<Vec<_>>();
    // Dynamic drawings survive a reset to All events. Include downstream
    // panels whose populations change, even when their direct gate survives.
    let mut changed = removed.clone();
    loop {
        let count = changed.len();
        for g in &sample.gates {
            if g.parent_id.as_ref().is_some_and(|p| changed.contains(p))
                || g.logic()
                    .is_some_and(|l| l.operands().any(|id| changed.contains(id)))
            {
                changed.insert(g.id.clone());
            }
        }
        if changed.len() == count {
            break;
        }
    }
    let owners: HashSet<_> = sample
        .gates
        .iter()
        .filter(|g| changed.contains(&g.id))
        .filter_map(|g| g.owner_plot_id())
        .collect();
    let mut reset = vec![];
    let mut affected = vec![];
    for plot in &sample.plots {
        if plot
            .population_gate_id
            .as_ref()
            .is_some_and(|id| removed.contains(id))
        {
            reset.push(&plot.id);
        }
        let altered = |id: &Option<String>| id.as_ref().is_some_and(|id| changed.contains(id));
        if owners.contains(plot.id.as_str())
            || altered(&plot.population_gate_id)
            || altered(&plot.selected_gate_id)
            || plot
                .spectrum
                .as_ref()
                .and_then(|s| s.markers.as_ref())
                .is_some_and(|m| altered(&m.negative_gate_id) || altered(&m.positive_gate_id))
        {
            affected.push(&plot.id);
        }
    }
    Ok(json!({
        "sample_id":sample.id,"gate_id":plan.ids[0],"gate_ids":plan.ids,
        "removed_gate_ids":removed_gates.iter().map(|g|&g.id).collect::<Vec<_>>(),
        "dependent_logical_gate_ids":removed_gates.iter().filter(|g|g.logic().is_some()&&!plan.ids.contains(&g.id)).map(|g|&g.id).collect::<Vec<_>>(),
        "dependent_plot_ids":reset,"affected_plot_ids":affected,
        "affected_reference_gate_ids":removed_gates.iter().filter(|g|referenced.contains(g.id.as_str())).map(|g|&g.id).collect::<Vec<_>>(),
        "protected_gate_ids":plan.protected,"can_delete":plan.protected.is_empty()
    }))
}

pub(crate) fn delete(session: &mut Session, payload: Value) -> Result<Value, String> {
    let plan = resolve(session, payload)?;
    if !plan.protected.is_empty() {
        return Err("Standard control gates cannot be deleted".into());
    }
    // A linked compensation model may refresh several samples at once.
    // Stage those changes together. Standalone edits only need metadata rollback.
    if !session.ordinary_specimens.is_empty()
        || !session.spectral_specimens.is_empty()
        || session.samples.iter().any(|s| {
            s.auto_compensation.is_some()
                || s.reference_spectra.is_some()
                || s.ordinary_control.is_some()
                || s.spectral_control.is_some()
        })
    {
        let mut candidate = session.clone();
        let view = apply(&mut candidate, plan)?;
        *session = candidate;
        Ok(view)
    } else {
        apply(session, plan)
    }
}

fn apply(session: &mut Session, plan: Plan) -> Result<Value, String> {
    let before = EditSnapshot::capture(&session.samples[plan.index]);
    let result = (|| {
        let sample = &mut session.samples[plan.index];
        sample.gates.retain(|g| !plan.removed.contains(&g.id));
        reset_removed_references(&mut sample.plots, &plan.removed);
        synchronize_dynamic(&mut sample.gates, &sample.plots)?;
        validate_metadata(
            sample.data(),
            &sample.gates,
            &sample.plots,
            sample.active_plot_id.as_deref(),
        )?;
        sample.sync_active_plot_aliases();
        control_gates::reconcile_groups(sample, &before.gates);
        session.refresh_auto_after_metadata(&before)?;
        session.view()
    })();
    let mut view = match result {
        Ok(view) => view,
        Err(e) => {
            before.restore_metadata(&mut session.samples[plan.index]);
            return Err(e);
        }
    };
    session.record_edit(before, "delete_gate", false);
    view["edit_history"] = session.edit_history_view();
    Ok(view)
}
