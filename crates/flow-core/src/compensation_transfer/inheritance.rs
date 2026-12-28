//! Apply an already published ordinary matrix to new files in their final
//! specimen. This is one undoable compensation edit *after* the import.
//! No previous member, including one detached by hand, is reconsidered.
use super::{ordinary, Mode};
use crate::{
    acquisition_match,
    auto_compensation_live::FitStatus,
    compensation_session::CompensationSnapshot,
    experiment_hierarchy::ExperimentHierarchy,
    fcs_compensation::FcsCompensationStatus,
    ordinary_specimen::OrdinarySpecimenReference,
    session::{Sample, Session},
    sharing,
};
use serde_json::{json, Value};
use std::collections::HashSet;

#[cfg(test)]
mod tests;

#[derive(Clone, Copy)]
enum Authority<'a> {
    Single(&'a str),
    Aggregate(&'a str),
}
impl<'a> Authority<'a> {
    fn at(h: &'a ExperimentHierarchy, id: &str) -> Option<Self> {
        h.effective_source(id)
            .map(Self::Single)
            .or_else(|| h.effective_ordinary_specimen(id).map(Self::Aggregate))
    }
    fn id(self) -> String {
        match self {
            Self::Single(id) => id.into(),
            Self::Aggregate(id) => format!("specimen:{id}"),
        }
    }
}

fn merged(s: &Sample) -> bool {
    s.original
        .metadata
        .keys()
        .any(|k| crate::fcs_compensation::normalized_key(k) == "FLOWFORGE_MERGE_INFO")
}

impl Session {
    fn inherited_model(
        &self,
        hierarchy: &ExperimentHierarchy,
        target: &Sample,
        authority: Authority<'_>,
        unknown: &mut bool,
    ) -> Result<CompensationSnapshot, &'static str> {
        // An explicitly restored adjustment must never silently inherit a new matrix.
        if crate::editable_fcs::restored(target) {
            return Err("matrix");
        }
        if merged(target) {
            return Err("mixed");
        }
        if !ordinary(target)
            || !target.allows_ordinary_link()
            || target
                .fcs_compensation_import
                .as_ref()
                .is_some_and(|report| report.status != FcsCompensationStatus::Applied)
        {
            return Err("unsupported");
        }
        let mut donors = HashSet::new();
        let candidate = match authority {
            Authority::Single(id) => {
                let source = self.samples.iter().find(|s| s.id == id).ok_or("source")?;
                if !ordinary(source)
                    || !source.compensation_control
                    || self.compensation_copy_error(source).is_some()
                {
                    return Err("source");
                }
                donors.insert(id);
                if let Some(plan) = &source.auto_compensation {
                    donors.extend(plan.input.controls.iter().map(|c| c.sample_id.as_str()));
                    if let Some(n) = &plan.input.universal_negative {
                        donors.insert(&n.sample_id);
                    }
                }
                self.transfer_target(Mode::Link, Some(source), target, Some(hierarchy))
                    .map_err(|_| "channel")?
            }
            Authority::Aggregate(id) => {
                let group = self
                    .ordinary_specimens
                    .iter()
                    .find(|g| g.id == id)
                    .ok_or("source")?;
                for donor in &group.config.controls {
                    let owner = self
                        .samples
                        .iter()
                        .find(|s| s.id == donor.sample_id)
                        .and_then(|s| s.ordinary_control.as_ref())
                        .ok_or("source")?;
                    if owner.specimen_id != id || owner.status == FitStatus::Invalid {
                        return Err("source");
                    }
                    donors.insert(donor.sample_id.as_str());
                }
                if let Some(n) = &group.config.universal_negative {
                    donors.insert(&n.sample_id);
                }
                let aggregate = self
                    .ordinary_matrices(group, &self.ordinary_candidates(&[]), false)
                    .map_err(|_| "source")?;
                let mut next = CompensationSnapshot::from_sample(target);
                self.validate_ordinary_recipient(&next)
                    .map_err(|_| "unsupported")?;
                next.model = Some(
                    aggregate
                        .to_sample_model(target.base_data())
                        .map_err(|_| "channel")?,
                );
                next.ordinary_source = Some(OrdinarySpecimenReference {
                    specimen_id: id.to_string(),
                    last_source: group.saved_baseline.as_ref().map(|_| aggregate),
                });
                next
            }
        };
        let model = candidate.model.as_ref().ok_or("source")?;
        let parameters: Vec<_> = model
            .channels
            .iter()
            .map(|&i| target.base_data().channels[i].name.clone())
            .collect();
        if donors.is_empty() || parameters.is_empty() {
            return Err("source");
        }
        // Compare all actual contributors, even if another donor already
        // conflicts. Missing evidence and known differences are independent.
        let mut conflict = false;
        let mut missing = false;
        for id in donors {
            let source = self.samples.iter().find(|s| s.id == id).ok_or("source")?;
            if source.id == target.id || !ordinary(source) {
                return Err("source");
            }
            if merged(source) {
                return Err("mixed");
            }
            let (different, incomplete) = acquisition_match::compare(source, target, &parameters);
            conflict |= different;
            missing |= incomplete;
        }
        *unknown = missing;
        if conflict {
            return Err("gain");
        }
        if target
            .compensation_state
            .as_ref()
            .is_some_and(|existing| !sharing::ordinary_models_equal(existing, model))
        {
            return Err("matrix");
        }
        Ok(candidate)
    }

    pub(crate) fn inherit_compensation(&mut self, start: usize, mut view: Value) -> Value {
        let Some(h) = &self.experiment_hierarchy else {
            return view;
        };
        if self.fixed_source_plate() {
            return view;
        }
        let mut rows = Vec::new();
        let mut changes = Vec::new();
        for target in &self.samples[start..] {
            let Some(authority) = Authority::at(h, &target.id) else {
                continue;
            };
            let mut unknown = true;
            let reason = match self.inherited_model(h, target, authority, &mut unknown) {
                Ok(next) => {
                    changes.push(next);
                    None
                }
                Err(reason) => Some(reason),
            };
            rows.push(json!({
                "sample_id":target.id, "source_id":authority.id(), "unknown":unknown,
                "status":if reason.is_some() { "review" } else { "linked" },
                "reason":reason
            }));
        }
        if rows.is_empty() {
            return view;
        }
        if !changes.is_empty() {
            // Only new, independent, freshly imported FCS snapshots enter the
            // transaction. Their history therefore never changes placement or
            // restores previous files. A late numerical or rendering rejection
            // must leave the valid independent import visible and intact.
            let hierarchy = h.clone();
            match self.commit_ordinary_transfer(&changes, Some(&hierarchy)) {
                Ok(next) => {
                    view = next;
                    view["can_undo_inheritance"] = Value::Bool(true);
                    if let Some(flag) = view.get_mut("can_undo_organization") {
                        *flag = Value::Bool(self.can_undo_organization());
                    }
                }
                Err(_) => {
                    for row in rows.iter_mut().filter(|r| r["status"] == "linked") {
                        row["status"] = json!("review");
                        row["reason"] = json!("apply");
                    }
                }
            }
        }
        view["compensation_inheritance"] = Value::Array(rows);
        view
    }
}
