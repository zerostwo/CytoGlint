//! In-session transfer of accepted ordinary matrices. A preview never stages
//! event data. Commit rechecks the request, channel mapping, scope and snapshots.
use crate::{
    compensation::CompensationState,
    compensation_session::CompensationSnapshot,
    experiment_hierarchy::{ControlBinding, ExperimentHierarchy},
    ordinary_control_ownership::NamedOrdinaryMatrix,
    session::{Sample, Session},
    sharing::{self, SharingIdentity},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

mod inheritance;

#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Copy,
    Independent,
    Link,
    Unlink,
    Publish,
    Unpublish,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    mode: Mode,
    source_id: Option<String>,
    expected_model: Option<CompensationState>,
    specimen_id: Option<String>,
    expected_aggregate: Option<NamedOrdinaryMatrix>,
    #[serde(default)]
    target_ids: Vec<String>,
    base: Option<String>,
}

struct Plan {
    base: String,
    rows: Vec<Value>,
    hierarchy: Option<ExperimentHierarchy>,
    changes: Vec<CompensationSnapshot>,
}

fn ordinary(s: &Sample) -> bool {
    ordinary_detector_data(s)
        && !s.original.metadata.keys().any(|key| {
            crate::fcs_compensation::normalized_key(key).starts_with("FLOWFORGE_NCF_")
        })
}

// Replacing an in-memory analysis is independent of editing an acquisition
// plate or its published compensation scope. Ordinary NCF detector data can
// therefore use this check without enabling those operations for source files.
pub(crate) fn ordinary_detector_data(s: &Sample) -> bool {
    !s.legacy_working
        && !s.is_only_unmixed()
        && s.fcs_spectral_basis.is_none()
        && s.spectral_control.is_none()
        && s.native_residual_snapshot.is_none()
        && s.reference_spectra.is_none()
        && s.declared_spectral_channels.is_empty()
        && s.compensation_palette.is_none()
        && s.compensation_state
            .as_ref()
            .is_none_or(|m| m.method == "compensation")
        && !(s.working.is_some() && s.compensation_state.is_none())
        && !s.original.metadata.iter().any(|(key, value)| {
            let key = crate::fcs_compensation::normalized_key(key);
            matches!(
                    key.as_str(),
                    "NCSPECTRA" | "NCSPECTRAINFO" | "SPECTRALMATRIX" | "UNMIXINGMATRIX"
                )
                || key == "NCUNMIXMETHOD" && !matches!(value.trim(), "0" | "CompensationMatrix")
        })
}

fn link(c: &CompensationSnapshot) -> Option<String> {
    c.source_id.clone().or_else(|| {
        c.ordinary_source
            .as_ref()
            .map(|r| format!("specimen:{}", r.specimen_id))
    })
}

fn channels(
    source: Option<&Sample>,
    aggregate: Option<&NamedOrdinaryMatrix>,
    target: &Sample,
) -> Vec<Value> {
    let mut by_name = HashMap::new();
    for (i, c) in target.base_data().channels.iter().enumerate() {
        by_name
            .entry(c.name.as_str())
            .and_modify(|v| *v = None)
            .or_insert(Some(i));
    }
    let mapped =
        |source: usize, name: &str| json!({"name":name,"source":source,"target":by_name.get(name)});
    // The named aggregate has its own parameter order, independent of any tube.
    if let Some(aggregate) = aggregate {
        return aggregate
            .parameters
            .iter()
            .enumerate()
            .map(|(i, name)| mapped(i, name))
            .collect();
    }
    let Some(source) = source else { return vec![] };
    source
        .compensation_state
        .as_ref()
        .unwrap()
        .channels
        .iter()
        .map(|&i| {
            let name = &source.base_data().channels[i].name;
            mapped(i, name)
        })
        .collect()
}

// UI spillover rows are sources. Stored detector-by-source coefficients
// are transposed and converted to percent only at the presentation boundary.
fn differences(target: &Sample, after: Option<&CompensationState>) -> (usize, Vec<Value>) {
    let before = target.compensation_state.as_ref();
    let positions = |m: Option<&CompensationState>| {
        m.iter()
            .flat_map(|s| s.channels.iter().copied())
            .enumerate()
            .map(|(i, c)| (c, i))
            .collect::<HashMap<_, _>>()
    };
    let a = positions(before);
    let b = positions(after);
    let mut domain: Vec<_> = b.keys().chain(a.keys()).copied().collect();
    domain.sort_unstable();
    domain.dedup();
    let mut changes = Vec::new();
    let mut count = 0;
    for &row in &domain {
        for &column in &domain {
            let cell =
                |m: Option<&CompensationState>, pos: &HashMap<usize, usize>| -> Option<f64> {
                    Some(m?.matrix[*pos.get(&column)?][*pos.get(&row)?])
                };
            let old = cell(before, &a);
            let new = cell(after, &b);
            if old == new {
                continue;
            }
            count += 1;
            if changes.len() < 100 {
                let names = &target.base_data().channels;
                changes.push(json!({"row":names[row].name,"column":names[column].name,
                    "before":old.map(|v|100.*v),"after":new.map(|v|100.*v)}));
            }
        }
    }
    (count, changes)
}

impl Session {
    // A registry-owned aggregate is not interchangeable with a contributing
    // tube or a previously linked recipient, even if their coefficients match.
    fn transfer_aggregate(&self, req: &Request) -> Result<NamedOrdinaryMatrix, String> {
        if req.mode != Mode::Independent || req.source_id.is_some() || req.expected_model.is_some()
        {
            return Err("Choose an independent copy from one compensation specimen".into());
        }
        let id = req
            .specimen_id
            .as_deref()
            .ok_or("Missing compensation specimen")?;
        let group = self.aggregate_owner(id)?;
        let node = self.experiment_hierarchy.as_ref()
            .and_then(|h| h.nodes.iter().find(|n| n.id == group.config.node_id))
            .filter(|n| matches!(&n.control,Some(ControlBinding::OrdinarySpecimen { specimen_id }) if specimen_id == id))
            .ok_or("Ordinary specimen node does not exist")?;
        if group.config.controls.is_empty() {
            return Err("Control specimen has no samples to copy".into());
        }
        for control in &group.config.controls {
            let donor = self
                .samples
                .iter()
                .find(|s| s.id == control.sample_id)
                .filter(|s| node.sample_ids.contains(&s.id) && ordinary(s))
                .ok_or("Ordinary donor does not exist")?;
            if let Some(reason) = self.compensation_copy_error(donor) {
                return Err(reason.into());
            }
            let owner = donor
                .ordinary_control
                .as_ref()
                .filter(|c| c.specimen_id == id && c.parameter == control.parameter)
                .ok_or("Ordinary donor ownership is missing")?;
            if owner.error.is_some()
                || owner.status != crate::auto_compensation_live::FitStatus::Valid
            {
                return Err(
                    "Refresh or repair all pending control references before copying compensation"
                        .into(),
                );
            }
        }
        let model = self.ordinary_matrices(&group, &self.ordinary_candidates(&[]), false)?;
        if req.expected_aggregate.as_ref() != Some(&model) {
            return Err("Source compensation changed. Copy the matrix again.".into());
        }
        Ok(model)
    }

    fn transfer_source(&self, req: &Request) -> Result<Option<&Sample>, String> {
        if req.mode == Mode::Unlink {
            if req.source_id.is_some() || req.expected_model.is_some() {
                return Err("Unlink does not accept a source".into());
            }
            return Ok(None);
        }
        let source = self
            .samples
            .iter()
            .find(|s| Some(&s.id) == req.source_id.as_ref())
            .ok_or("Unknown compensation source")?;
        if !ordinary(source)
            || self
                .specimen_member(&self.spectral_specimens, &source.id)
                .is_some()
        {
            return Err("Choose an ordinary FCS compensation source".into());
        }
        if req.mode != Mode::Unpublish {
            if let Some(error) = self.compensation_copy_error(source) {
                return Err(error.into());
            }
        }
        let model = source
            .compensation_state
            .as_ref()
            .ok_or("Source sample has no compensation model to copy")?;
        if req.expected_model.as_ref() != Some(model) {
            return Err("Source compensation changed. Copy the matrix again.".into());
        }
        model.validate(source.base_data().channels.len())?;
        if !matches!(req.mode, Mode::Copy | Mode::Independent) && !source.compensation_control {
            return Err("Choose a registered compensation control".into());
        }
        Ok(Some(source))
    }

    fn transfer_scope(
        &self,
        req: &Request,
        source: &Sample,
    ) -> Result<(ExperimentHierarchy, Vec<String>), String> {
        let mut h = self
            .experiment_hierarchy
            .clone()
            .ok_or("An explicit experiment hierarchy is required")?;
        let control = h
            .control_for(&source.id)
            .ok_or("Choose a registered compensation control")?
            .clone();
        let publish = req.mode == Mode::Publish;
        if control.scope_enabled == publish {
            return Err("Compensation scope already has this setting".into());
        }
        if publish
            && h.nodes.iter().any(|n| {
                n.scope_enabled
                    && h.scopes_overlap(control.parent_id.as_deref(), n.parent_id.as_deref())
            })
        {
            return Err("Published compensation scopes must not overlap".into());
        }
        h.nodes
            .iter_mut()
            .find(|n| n.id == control.id)
            .unwrap()
            .scope_enabled = publish;
        let ids = self
            .samples
            .iter()
            .filter(|s| {
                if publish {
                    h.effective_source(&s.id) == Some(source.id.as_str())
                } else {
                    s.compensation_source_id.as_deref() == Some(source.id.as_str())
                }
            })
            .map(|s| s.id.clone())
            .collect();
        if !req.target_ids.is_empty() {
            return Err("Scope targets are determined by the experiment".into());
        }
        Ok((h, ids))
    }

    fn validate_transfer_target(&self, target: &Sample) -> Result<(), String> {
        if !ordinary(target)
            || self
                .specimen_member(&self.spectral_specimens, &target.id)
                .is_some()
        {
            return Err("Choose an ordinary FCS target".into());
        }
        if let Some(reason) = self.compensation_paste_error(target) {
            return Err(reason.into());
        }
        if target.compensation_control
            || target.ordinary_control.is_some()
            || !crate::plots::gate_removal::references(self, target).is_empty()
        {
            return Err("Control samples cannot receive compensation transfers".into());
        }
        Ok(())
    }

    fn independent_transfer(target: &Sample, model: CompensationState) -> CompensationSnapshot {
        // An independent paste detaches existing links even if coefficients match.
        let mut next = CompensationSnapshot::from_sample(target);
        next.source_id = None;
        next.ordinary_source = None;
        Self::protect_copied_model(&mut next, "all");
        next.model = Some(model);
        next
    }

    fn transfer_target(
        &self,
        mode: Mode,
        source: Option<&Sample>,
        target: &Sample,
        hierarchy: Option<&ExperimentHierarchy>,
    ) -> Result<CompensationSnapshot, String> {
        self.validate_transfer_target(target)?;
        let mut next = CompensationSnapshot::from_sample(target);
        if matches!(mode, Mode::Unlink | Mode::Unpublish) {
            if link(&next).is_none() {
                return Err("Sample is not linked".into());
            }
            next.source_id = None;
            next.ordinary_source = None;
            return Ok(next);
        }
        let source = source.unwrap();
        let model = source.compensation_state.as_ref().unwrap();
        let mut mapped = sharing::copy_compensation(
            model,
            source.base_data(),
            next.model.as_ref(),
            target.base_data(),
            "all",
        )?;
        if mode == Mode::Independent {
            return Ok(Self::independent_transfer(target, mapped));
        } else if mode == Mode::Copy {
            if let Some((authority, canonical)) =
                self.copied_ordinary_link(source, target, &mapped)?
            {
                next.source_id = Some(authority);
                mapped = canonical;
            } else {
                next.source_id = None
            }
            if next.ordinary_source.is_some() {
                if let Some(current) = next
                    .model
                    .as_ref()
                    .filter(|old| sharing::ordinary_models_equal(old, &mapped))
                {
                    mapped = current.clone()
                } else {
                    next.ordinary_source = None
                }
            }
            Self::protect_copied_model(&mut next, "all");
        } else {
            if !target.allows_ordinary_link() {
                return Err(crate::ordinary_saved::LINK_INELIGIBLE.into());
            }
            if hierarchy.is_some_and(|h| h.effective_source(&target.id) != Some(source.id.as_str()))
            {
                return Err("Compensation source is not published for this sample's scope".into());
            }
            let group = hierarchy.map(|h| h.scope_key(&target.id));
            sharing::validate_link(
                SharingIdentity {
                    id: &source.id,
                    group: &source.compensation_group,
                    is_control: source.compensation_control,
                },
                SharingIdentity {
                    id: &target.id,
                    group: group.as_ref().unwrap_or(&target.compensation_group),
                    is_control: target.compensation_control,
                },
                Some(model),
            )?;
            next.source_id = Some(source.id.clone());
            next.ordinary_source = None;
        }
        next.model = Some(mapped);
        Ok(next)
    }

    fn prepare_transfer(&self, req: &Request) -> Result<Plan, String> {
        if self.fixed_source_plate() {
            return Err("Source plate is read-only".into());
        }
        let (source, aggregate) = if req.specimen_id.is_some() || req.expected_aggregate.is_some() {
            (None, Some(self.transfer_aggregate(req)?))
        } else {
            (self.transfer_source(req)?, None)
        };
        let (hierarchy, ids) = if matches!(req.mode, Mode::Publish | Mode::Unpublish) {
            let (h, ids) = self.transfer_scope(req, source.unwrap())?;
            (Some(h), ids)
        } else {
            let mut seen = HashSet::new();
            if req.target_ids.is_empty()
                || req.target_ids.iter().any(|id| {
                    id.trim().is_empty() || Some(id) == req.source_id.as_ref() || !seen.insert(id)
                })
            {
                return Err("Select distinct compensation targets".into());
            }
            (self.experiment_hierarchy.clone(), req.target_ids.clone())
        };
        // All transfer authority is metadata. Bind the ordered scope, acquisition
        // channel identities, compensation dependencies and post-gain state.
        let mut hash = Sha256::new();
        hash.update(b"flowforge-ordinary-transfer-v1\0");
        serde_json::to_writer(
            &mut hash,
            &(
                req.mode,
                &req.source_id,
                &req.specimen_id,
                &ids,
                &self.experiment_hierarchy,
                &self.ordinary_specimens,
            ),
        )
        .map_err(|e| e.to_string())?;
        for sample in &self.samples {
            serde_json::to_writer(
                &mut hash,
                &(
                    CompensationSnapshot::from_sample(sample),
                    &sample.original.name,
                    sample.original.events(),
                    &sample.original.metadata,
                    &sample.base_data().channels,
                    &sample.post_gain,
                    &sample.display_name,
                    &sample.manual_location,
                ),
            )
            .map_err(|e| e.to_string())?;
        }
        let mut rows = Vec::new();
        let mut changes = Vec::new();
        for id in &ids {
            let Some(target) = self.samples.iter().find(|s| &s.id == id) else {
                rows.push(
                    json!({"sample_id":id,"channels":[],"changes":[],"changed_cells":0,
                    "link_before":null,"link_after":null,"blocked":"Unknown compensation target"}),
                );
                continue;
            };
            let before = CompensationSnapshot::from_sample(target);
            let mut row = json!({"sample_id":id,"channels":channels(source,aggregate.as_ref(),target),"changes":[],"changed_cells":0,
                "link_before":link(&before),"link_after":link(&before),"blocked":null});
            let proposed = match &aggregate {
                Some(model) => self.validate_transfer_target(target).and_then(|_| {
                    let data = target.base_data();
                    data.validate()?;
                    let mapped = model.to_sample_model(data)?;
                    data.require_channels(&mapped.channels)?;
                    Ok(Self::independent_transfer(target, mapped))
                }),
                None => self.transfer_target(req.mode, source, target, hierarchy.as_ref()),
            };
            match proposed {
                Ok(next) => {
                    let (count, cells) = differences(target, next.model.as_ref());
                    row["changes"] = Value::Array(cells);
                    row["changed_cells"] = json!(count);
                    row["link_after"] = json!(link(&next));
                    if before != next {
                        changes.push(next)
                    }
                }
                Err(reason) => row["blocked"] = json!(reason),
            }
            rows.push(row)
        }
        Ok(Plan {
            base: format!("{:x}", hash.finalize()),
            rows,
            hierarchy,
            changes,
        })
    }

    pub(crate) fn preview_compensation_transfer(&self, payload: Value) -> Result<Value, String> {
        let req: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        if req.base.is_some() {
            return Err("Preview does not accept a prior confirmation".into());
        }
        let plan = self.prepare_transfer(&req)?;
        Ok(json!({"base":plan.base,"rows":plan.rows}))
    }

    pub(crate) fn apply_compensation_transfer(&mut self, payload: Value) -> Result<Value, String> {
        let req: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let plan = self.prepare_transfer(&req)?;
        if req.base.as_ref() != Some(&plan.base) {
            return Err("Compensation transfer changed. Preview again.".into());
        }
        if let Some(reason) = plan.rows.iter().find_map(|r| r["blocked"].as_str()) {
            return Err(reason.into());
        }
        let initial = if let Some(h) = plan.hierarchy.as_ref() {
            self.normalized_hierarchy_states(h, &plan.changes, true)
        } else {
            plan.changes.clone()
        };
        let changes = self.reconcile_auto_candidates(initial, &[], false)?;
        // Reconciliation can detach a link, canonicalize its model or leave a
        // sample out of the final delta entirely. Compare *both* directions
        // against the actual preview, not the already normalized hierarchy.
        for sample in &self.samples {
            let expected = plan.changes.iter().find(|c| c.sample_id == sample.id);
            let actual = changes.iter().find(|c| c.sample_id == sample.id);
            if expected.is_none() && actual.is_none() {
                continue;
            }
            let previous = CompensationSnapshot::from_sample(sample);
            let expected = expected.unwrap_or(&previous);
            let actual = actual.unwrap_or(&previous);
            if expected.model != actual.model
                || expected.source_id != actual.source_id
                || expected.ordinary_source != actual.ordinary_source
            {
                return Err("Compensation dependencies changed. Review the controls.".into());
            }
        }
        self.commit_ordinary_transfer(&changes, plan.hierarchy.as_ref())
    }
}
