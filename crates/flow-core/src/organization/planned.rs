//! A reservation becomes a real sample only upon successful import. The
//! caller owns the append checkpoint, including both edit history branches.
use super::{
    specimen, validate_sample_name, ExperimentHierarchy, HierarchyKind, Location, Placement,
    Session,
};
use crate::editable_fcs::Staged;
use serde::{Deserialize, Deserializer};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Slot {
    id: String,
    #[serde(default, deserialize_with = "provided")]
    location: Option<Location>,
    #[serde(default, deserialize_with = "provided")]
    unplaced: Option<bool>,
    parent_id: Option<String>,
    #[serde(default)]
    keywords: BTreeMap<String, String>,
    name: String,
    specimen_id: Option<String>,
    specimen_name: Option<String>,
    #[serde(default, deserialize_with = "provided")]
    template: Option<Value>,
    #[serde(default, deserialize_with = "provided")]
    control_parameters: Option<Vec<String>>,
}

// Explicit null must not silently fall back to an ordinary, unplanned import.
pub(super) fn provided<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Paste {
    #[serde(default)]
    skip_inheritance: bool,
    source_id: String,
    slot: Slot,
}

impl Session {
    pub(crate) fn paste_sample_events(&mut self, payload: Value) -> Result<Value, String> {
        let Paste {
            source_id,
            slot,
            skip_inheritance,
        } = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        if self.fixed_source_plate() {
            return Err("Source plate is read-only".into());
        }
        let (_, source) = self.ordinary_target(&source_id)?;
        if !source.is_ordinary_plate_sample()
            || source.legacy_working
            || source.original.events() == 0
            // #NCCytometerInfo and laser status can also describe ordinary
            // FCS acquisitions. Check explicit spectral and NCF evidence.
            || source.original.metadata.iter().any(|(key, value)| {
                let key = crate::fcs_compensation::normalized_key(key);
                key.starts_with("FLOWFORGE_NCF_")
                    || matches!(key.as_str(), "NCSPECTRA" | "NCSPECTRAINFO" | "SPECTRALMATRIX" | "UNMIXINGMATRIX")
                    || key == "NCUNMIXMETHOD" && !matches!(value.trim(), "0" | "CompensationMatrix")
            })
            || self
                .resolved_experiment_hierarchy()
                .specimen_for(&source_id)
                .is_none_or(|n| n.control.is_some())
        {
            return Err("Choose an ordinary FCS sample".into());
        }
        // Re-import only the immutable input. This re-evaluates the file's own
        // compensation, and shares the batch importer’s checkpoint on failure.
        let data = source.original.clone();
        let placement = Placement {
            skip_inheritance,
            parent_id: None,
            paths: vec![vec![]],
            specimen_id: None,
            specimen_name: None,
            planned: Some(vec![slot]),
        };
        self.import_with_placement(vec![data], Some(placement))
    }

    pub(super) fn plan_slots(
        &self,
        placement: &Placement,
        slots: &[Slot],
        count: usize,
    ) -> Result<(ExperimentHierarchy, Vec<usize>), String> {
        if slots.len() != count
            || placement.parent_id.is_some()
            || placement.specimen_id.is_some()
            || placement.specimen_name.is_some()
            || placement.paths.iter().any(|p| !p.is_empty())
        {
            return Err("Each file needs one planned well".into());
        }
        let mut h = self.resolved_experiment_hierarchy();
        let existing = h.nodes.len();
        let mut ids = HashSet::new();
        let mut occupied: HashSet<_> = self.samples.iter().filter_map(|s| s.location()).collect();
        let mut names = HashSet::new();
        for s in &self.samples {
            let node = h.specimen_for(&s.id).ok_or("Missing specimen")?;
            names.insert((
                node.id.clone(),
                s.display_name
                    .as_ref()
                    .unwrap_or(&s.original.name)
                    .to_uppercase(),
            ));
        }
        let mut new_specimens = HashMap::new();
        let mut destinations = Vec::with_capacity(count);
        for slot in slots {
            if slot.id.trim().is_empty()
                || slot.id.trim() != slot.id
                || slot.id.chars().any(char::is_control)
                || !ids.insert(&slot.id)
                || self.identity_in_use(&slot.id)
                || h.nodes.iter().any(|n| n.id == slot.id)
            {
                return Err("Invalid or duplicate planned sample ID".into());
            }
            match (&slot.location, slot.unplaced) {
                (Some(location), None) => {
                    location.validate()?;
                    if !occupied.insert(location.clone()) {
                        return Err("Well already occupied".into());
                    }
                }
                (None, Some(true)) => {}
                _ => return Err("Choose a well or an unplaced sample".into()),
            }
            validate_sample_name(&slot.name)?;
            let index = match (&slot.specimen_id, &slot.specimen_name) {
                (Some(id), None) if slot.parent_id.is_none() => {
                    let index = specimen(&h, id)?;
                    if index >= existing {
                        return Err("Choose an existing non-control specimen".into());
                    }
                    index
                }
                (None, Some(name)) => {
                    if name.is_empty()
                        || name.chars().count() > 32
                        || name.trim() != name
                        || name.chars().any(char::is_control)
                    {
                        return Err("Use a specimen name of 1–32 characters".into());
                    }
                    let owner = slot.parent_id.as_deref();
                    super::parent(&h, owner)?;
                    let key = (owner, name);
                    if let Some(&i) = new_specimens.get(&key) {
                        i
                    } else {
                        let i = self.append_node(&mut h, owner, HierarchyKind::Specimen, name)?;
                        if &h.nodes[i].name != name {
                            return Err("Specimen name already exists".into());
                        }
                        new_specimens.insert(key, i);
                        i
                    }
                }
                _ => return Err("Choose only one specimen destination".into()),
            };
            if !names.insert((h.nodes[index].id.clone(), slot.name.to_uppercase())) {
                return Err("Sample name already exists in this specimen".into());
            }
            destinations.push(index);
        }
        h.validate(
            &self
                .samples
                .iter()
                .map(|s| s.id.clone())
                .collect::<Vec<_>>(),
        )?;
        Ok((h, destinations))
    }

    pub(crate) fn import_slots(
        &mut self,
        datasets: Vec<Staged>,
        slots: Vec<Slot>,
        hierarchy: &ExperimentHierarchy,
        destinations: &[usize],
    ) -> Result<Value, String> {
        let original_len = self.samples.len();
        let implicit = self.experiment_hierarchy.is_none();
        if implicit {
            // A model-only undo from a legacy session would otherwise drop
            // the new explicit roster. Rebase only across unchanged scopes.
            for tx in self.compensation_history.iter_mut().rev() {
                if tx.before_hierarchy.is_some()
                    || tx.after_hierarchy.is_some()
                    || tx.before.iter().any(|old| {
                        !tx.after.iter().any(|new| {
                            old.sample_id == new.sample_id
                                && old.group == new.group
                                && old.control == new.control
                        })
                    })
                {
                    break;
                }
                tx.before_hierarchy = Some(hierarchy.clone());
                tx.after_hierarchy = Some(hierarchy.clone());
            }
        }
        self.experiment_hierarchy = Some(hierarchy.clone());
        for ((data, slot), &index) in datasets.into_iter().zip(slots).zip(destinations) {
            if data.is_editable() && (slot.control_parameters.is_some() || slot.template.as_ref().is_some_and(|t| !t["post_gain"].is_null())) {
                return Err(format!("{} · Import editable FCS without a control or post gain template",slot.name));
            }
            if let Some(channels) = &slot.control_parameters {
                if channels.len() < 2 || channels.iter().collect::<HashSet<_>>().len() != channels.len() ||
                   data.data.events() == 0 || channels.iter().any(|name|
                       data.data.channels.iter().filter(|c| c.name == *name).count() != 1) {
                    return Err(format!("{} · Check control file and selected channels", slot.name));
                }
            }
            let destination = &hierarchy.nodes[index].id;
            let well = slot
                .location
                .as_ref()
                .map_or(slot.name.as_str(), |l| l.well())
                .to_owned();
            data.append(self, Some(destination))
                .map_err(|e| format!("{well} · {e}"))?;
            let sample = self.samples.last_mut().unwrap();
            sample.suppress_source_location =
                slot.unplaced == Some(true) && sample.location().is_some();
            sample.manual_location = slot.location;
            sample
                .install_planned_keywords(slot.keywords)
                .map_err(|e| format!("{well} · {e}"))?;
            sample.display_name = Some(slot.name);
            if let Some(template) = slot.template {
                let id = sample.id.clone();
                self.install_import_template(id.clone(), template)
                    .map_err(|error| {
                        let reason = error.strip_prefix(&format!("{id}: ")).unwrap_or(&error);
                        format!("{well} · {reason}")
                    })?;
            }
        }
        if self.fixed_source_plate() {
            return Err("Source plate is read-only".into());
        }
        // Projecting a legacy implicit roster changes scope names only. Keep
        // their original strings until the final graph and view both validate.
        let mut groups = Vec::new();
        if implicit {
            for sample in &mut self.samples[..original_len] {
                let key = hierarchy.scope_key(&sample.id);
                groups.push(std::mem::replace(&mut sample.compensation_group, key));
            }
        }
        let result = (|| {
            self.validate_compensation_links()?;
            self.validate_ordinary_registry(
                &self.ordinary_specimens,
                &[],
                self.experiment_hierarchy.as_ref(),
            )?;
            self.view()
        })();
        if result.is_err() {
            for (sample, old) in self.samples.iter_mut().zip(groups) {
                sample.compensation_group = old;
            }
        }
        result
    }
}
