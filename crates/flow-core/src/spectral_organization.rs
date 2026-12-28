//! Explicit physical control ownership, staged with the spectral configuration.
//! Membership is a scientific relationship, not an implicit tree move.
use crate::{
    experiment_hierarchy::{ControlBinding, ExperimentHierarchy, HierarchyKind, HierarchyNode},
    session::Session,
    spectral_specimen::SpectralSpecimen,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Debug, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum SpectralOrganization {
    Bind {
        node_id: Option<String>,
        parent_id: Option<String>,
        name: String,
        sample_ids: Vec<String>,
        release_specimen_id: Option<String>,
    },
    Unbind,
}

impl Session {
    pub(crate) fn spectral_specimen_identity(
        &self,
        requested: Option<String>,
    ) -> (String, Option<u64>) {
        if let Some(id) = requested {
            return (id, None);
        }
        let mut candidate = self.next_id;
        loop {
            candidate = candidate.wrapping_add(1);
            let fresh = format!("specimen-{candidate}");
            if !self.identity_in_use(&fresh) {
                return (fresh, Some(candidate));
            }
        }
    }

    /// No mutation: the caller commits this result with models and configuration.
    /// Omitted organization preserves ownership, including controls whose sources
    /// become unavailable or cease contributing. Configuration removal releases
    /// the binding in place; it never deletes physical events.
    pub(crate) fn stage_spectral_organization(
        &self,
        specimen_id: &str,
        specimens: &[SpectralSpecimen],
        request: Option<&SpectralOrganization>,
        base: Option<ExperimentHierarchy>,
    ) -> Result<Option<ExperimentHierarchy>, String> {
        if base.is_none() && request.is_none() {
            return Ok(None);
        }
        let mut h = base.unwrap_or_else(|| self.resolved_experiment_hierarchy());
        for node in &mut h.nodes {
            if matches!(&node.control, Some(ControlBinding::Spectral { specimen_id })
                if !specimens.iter().any(|g| &g.id == specimen_id))
            {
                node.control = None;
            }
        }
        let bound = h
            .nodes
            .iter()
            .find(|n| {
                matches!(&n.control,
            Some(ControlBinding::Spectral { specimen_id: id }) if id == specimen_id)
            })
            .map(|n| n.id.clone());
        let roster: Vec<_> = self.samples.iter().map(|s| s.id.clone()).collect();
        match request {
            None => {}
            Some(SpectralOrganization::Unbind) => {
                if let Some(id) = bound {
                    h.nodes.iter_mut().find(|n| n.id == id).unwrap().control = None;
                }
            }
            Some(SpectralOrganization::Bind {
                node_id,
                parent_id,
                name,
                sample_ids,
                release_specimen_id,
            }) => {
                if !specimens.iter().any(|g| g.id == specimen_id) {
                    return Err("Hierarchy spectral control does not exist".into());
                }
                if sample_ids.iter().collect::<HashSet<_>>().len() != sample_ids.len()
                    || sample_ids.iter().any(|id| !roster.contains(id))
                {
                    return Err(
                        "Spectral control roster must contain unique existing samples".into(),
                    );
                }
                if bound
                    .as_ref()
                    .is_some_and(|id| node_id.as_ref().is_some_and(|target| target != id))
                {
                    return Err("Unbind the current spectral control specimen before choosing another container".into());
                }
                let target_id = bound
                    .or_else(|| node_id.clone())
                    .unwrap_or_else(|| self.hierarchy_id(&h));
                if let Some(node) = h.nodes.iter().find(|n| n.id == target_id) {
                    if node.kind != HierarchyKind::Specimen || node.control.as_ref().is_some_and(|c|
                        !matches!(c, ControlBinding::Spectral { specimen_id: id } if id == specimen_id))
                    {
                        return Err("Spectral control destination must be an ordinary specimen or its current bound specimen".into());
                    }
                    // A bound/existing container is moved by the regular tree
                    // operation, not an ignored or surprising setup side effect.
                    if parent_id.is_some() && parent_id != &node.parent_id {
                        return Err("Move an existing spectral control container through experiment organization".into());
                    }
                } else if node_id.is_some() {
                    return Err("Spectral control destination does not exist".into());
                } else {
                    h.create_node(
                        HierarchyNode {
                            id: target_id.clone(),
                            parent_id: parent_id.clone(),
                            name: name.clone(),
                            kind: HierarchyKind::Specimen,
                            sample_ids: vec![],
                            control: None,
                            scope_enabled: false,
                        },
                        &roster,
                    )?;
                }
                for id in sample_ids {
                    let from = h
                        .specimen_for(id)
                        .ok_or("Spectral control sample has no specimen")?;
                    if from.id != target_id && from.control.is_some() {
                        return Err(
                            "A control sample cannot be adopted from another control specimen"
                                .into(),
                        );
                    }
                }
                let removed: Vec<_> = h
                    .nodes
                    .iter()
                    .find(|n| n.id == target_id)
                    .unwrap()
                    .sample_ids
                    .iter()
                    .filter(|id| !sample_ids.contains(id))
                    .cloned()
                    .collect();
                if !removed.is_empty() || release_specimen_id.is_some() {
                    let release = release_specimen_id
                        .as_ref()
                        .ok_or("Choose an ordinary release specimen for omitted control samples")?;
                    if !h.nodes.iter().any(|n| {
                        &n.id == release
                            && n.id != target_id
                            && n.kind == HierarchyKind::Specimen
                            && n.control.is_none()
                    }) {
                        return Err(
                            "Control release destination must be a different ordinary specimen"
                                .into(),
                        );
                    }
                }
                for node in &mut h.nodes {
                    node.sample_ids.retain(|id| !sample_ids.contains(id));
                    if node.id == target_id {
                        node.sample_ids = sample_ids.clone();
                        node.control = Some(ControlBinding::Spectral {
                            specimen_id: specimen_id.into(),
                        });
                        node.scope_enabled = false;
                    } else if release_specimen_id.as_ref() == Some(&node.id) {
                        node.sample_ids.extend(removed.iter().cloned());
                    }
                }
                h.rename_node(&target_id, name, &roster)?;
            }
        }
        h.rename_experiment(&h.name.clone(), &roster)?;
        self.validate_hierarchy_spectral_bindings(&h, specimens)?;
        // Preview must consider newly imported local setup identities too,
        // not only identifiers already present in the live session.
        if h.nodes.iter().any(|node| {
            specimens.iter().any(|g| {
                g.id == node.id || g.config.local_library.iter().any(|l| l.setup_id == node.id)
            })
        }) {
            return Err("Hierarchy IDs must not collide with workspace IDs".into());
        }
        let states = self.normalized_hierarchy_states(&h, &[], true);
        self.validate_hierarchy_science(&h, &states)?;
        Ok(Some(h))
    }

    pub(crate) fn spectral_organization_preview(
        &self,
        h: &ExperimentHierarchy,
        specimen_id: &str,
    ) -> Value {
        let before = self.resolved_experiment_hierarchy();
        let node_id = h
            .nodes
            .iter()
            .find(|n| {
                matches!(&n.control,
            Some(ControlBinding::Spectral { specimen_id: id }) if id == specimen_id)
            })
            .map(|n| &n.id);
        let moves: Vec<_> = self
            .samples
            .iter()
            .filter_map(|sample| {
                let from = before.specimen_for(&sample.id)?;
                let to = h.specimen_for(&sample.id)?;
                (from.id != to.id).then(|| {
                    json!({"sample_id":sample.id,
                "from_specimen_id":from.id,"to_specimen_id":to.id})
                })
            })
            .collect();
        json!({"hierarchy":h,"node_id":node_id,"moves":moves,"unbound":node_id.is_none()})
    }
}
