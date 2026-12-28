//! Ordered source-dialog selections, retained separately from projected winners.
//! This is the dye-only, acquired-control dialog contract; synthetic tests do
//! not establish runtime equivalence with the source application.
use crate::spectral_specimen::{
    ResidualOverride, ResidualSelection, SourceOverride, SourceRole, SourceSelection,
    SpecimenConfig, SpecimenMember, SpecimenSource,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// Ordered edits from the native dye-source dialog. A pulse library identity
/// locates its complete native dye row; actions always affect both H/A outputs.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", deny_unknown_fields)]
pub enum NativeSourceAction {
    #[serde(rename = "main")]
    MainSource {
        selection: SourceSelection,
        checked: bool,
    },
    #[serde(rename = "self")]
    SelfSource {
        sample_id: String,
        selection: SourceSelection,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeControlSourceRow {
    pub native_id: i32,
    /// Raw mutable setup ID; effective own-source fallback cannot reconstruct it.
    /// Older projects lack this evidence until an explicit self choice is made.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_self_native_id: Option<i32>,
    pub sample_id: String,
    pub dye: String,
    pub source_name: String,
    pub selected: bool,
    /// Output parameters contributed by this single native dye row (H and A).
    pub sources: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeLibrarySourceRow {
    pub native_id: i32,
    pub group_id: String,
    pub dye: String,
    pub source_name: String,
    pub selected: bool,
    /// Output parameter -> local pulse snapshot identity.
    pub sources: BTreeMap<String, String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeSpectralSourceRegistry {
    /// CompSetup order is used to find the previously checked control.
    pub controls: Vec<NativeControlSourceRow>,
    /// GetSamples order determines control dialog order and owner merge order.
    pub sample_order: Vec<String>,
    /// Native saved order, regrouped by dye when the dialog is applied.
    pub libraries: Vec<NativeLibrarySourceRow>,
}

#[derive(Clone, Copy)]
enum Row {
    Control(usize),
    Library(usize),
}

impl NativeSpectralSourceRegistry {
    fn validate(&self) -> Result<(), String> {
        let mut samples = BTreeSet::new();
        let mut groups = BTreeSet::new();
        let mut output_dyes = BTreeMap::new();
        for c in &self.controls {
            if c.sample_id.is_empty()
                || c.dye.is_empty()
                || c.source_name.is_empty()
                || c.sources.is_empty()
                || !samples.insert(&c.sample_id)
            {
                return Err(
                    "Native source registry requires one identified control row per sample".into(),
                );
            }
            for source in &c.sources {
                if source.is_empty()
                    || output_dyes
                        .insert(source, &c.dye)
                        .is_some_and(|d| d != &c.dye)
                {
                    return Err("Native output parameter has conflicting dye identities".into());
                }
            }
        }
        let order: BTreeSet<_> = self.sample_order.iter().collect();
        if order.len() != self.sample_order.len() || !samples.is_subset(&order) {
            return Err("Native source registry is missing the original sample order".into());
        }
        for l in &self.libraries {
            if l.group_id.is_empty()
                || l.dye.is_empty()
                || l.source_name.is_empty()
                || l.sources.is_empty()
                || !groups.insert(&l.group_id)
            {
                return Err("Native source registry has an invalid library row identity".into());
            }
            for (source, id) in &l.sources {
                if source.is_empty()
                    || id.is_empty()
                    || output_dyes
                        .insert(source, &l.dye)
                        .is_some_and(|d| d != &l.dye)
                {
                    return Err("Native library output has conflicting identities".into());
                }
            }
        }
        Ok(())
    }

    fn rows(&self) -> Vec<Row> {
        self.sample_order
            .iter()
            .filter_map(|id| {
                self.controls
                    .iter()
                    .position(|c| &c.sample_id == id)
                    .map(Row::Control)
            })
            .chain((0..self.libraries.len()).map(Row::Library))
            .collect()
    }

    fn dye(&self, row: Row) -> &str {
        match row {
            Row::Control(i) => &self.controls[i].dye,
            Row::Library(i) => &self.libraries[i].dye,
        }
    }
    fn name(&self, row: Row) -> &str {
        match row {
            Row::Control(i) => &self.controls[i].source_name,
            Row::Library(i) => &self.libraries[i].source_name,
        }
    }
    fn selected(&self, row: Row) -> bool {
        match row {
            Row::Control(i) => self.controls[i].selected,
            Row::Library(i) => self.libraries[i].selected,
        }
    }
    fn set_selected(&mut self, row: Row, value: bool) {
        match row {
            Row::Control(i) => self.controls[i].selected = value,
            Row::Library(i) => self.libraries[i].selected = value,
        }
    }

    /// Apply explicit project choices without collapsing unchanged native flags.
    fn apply_changes(
        &mut self,
        sources: &[SpecimenSource],
        previous: &BTreeMap<String, SourceSelection>,
    ) -> Result<(), String> {
        let mut choices: BTreeMap<String, SourceSelection> = BTreeMap::new();
        for source in sources.iter().filter(|s| s.role == SourceRole::Dye) {
            if previous.get(&source.source_name) == Some(&source.selection) {
                continue;
            }
            let dye = self
                .controls
                .iter()
                .find(|c| c.sources.contains(&source.source_name))
                .map(|c| c.dye.clone())
                .or_else(|| {
                    self.libraries
                        .iter()
                        .find(|l| l.sources.contains_key(&source.source_name))
                        .map(|l| l.dye.clone())
                })
                .ok_or("Edited native source has no saved dye identity")?;
            let choice = match &source.selection {
                SourceSelection::Control { sample_id } => {
                    if !self.controls.iter().any(|c| {
                        c.sample_id == *sample_id
                            && c.dye == dye
                            && c.sources.contains(&source.source_name)
                    }) {
                        return Err(
                            "Edited native control source is not in the original registry".into(),
                        );
                    }
                    source.selection.clone()
                }
                SourceSelection::Library { setup_id } => {
                    let row = self
                        .libraries
                        .iter()
                        .find(|l| {
                            l.dye == dye && l.sources.get(&source.source_name) == Some(setup_id)
                        })
                        .ok_or("Edited native library source is not in the original registry")?;
                    // Use group identity while comparing the H/A choices.
                    SourceSelection::Library {
                        setup_id: row.group_id.clone(),
                    }
                }
                SourceSelection::OwnerBaseline => {
                    return Err(
                        "An explicit native source choice requires a control or library row".into(),
                    )
                }
            };
            if choices
                .insert(dye, choice.clone())
                .is_some_and(|old| old != choice)
            {
                return Err("Native H/A source choices disagree for the same dye".into());
            }
        }
        for (dye, choice) in choices {
            for c in self.controls.iter_mut().filter(|c| c.dye == dye) {
                c.selected = matches!(&choice, SourceSelection::Control { sample_id } if sample_id == &c.sample_id);
            }
            for l in self.libraries.iter_mut().filter(|l| l.dye == dye) {
                l.selected = matches!(&choice, SourceSelection::Library { setup_id } if setup_id == &l.group_id);
            }
        }
        Ok(())
    }

    fn remove_and_reconcile(&mut self, group_id: &str) -> Result<(), String> {
        self.validate()?;
        let removed = self
            .libraries
            .iter()
            .find(|l| l.group_id == group_id)
            .cloned()
            .ok_or("Native library row is absent from the source registry")?;
        // The dialog takes this baseline before choosing a replacement. Its
        // persisted control flags remain the lookup basis throughout the loop.
        let old_controls = self.controls.clone();
        let mut old_vms = self.clone();
        if removed.selected {
            if let Some(first) = old_vms
                .rows()
                .into_iter()
                .find(|r| old_vms.dye(*r) == removed.dye)
            {
                old_vms.set_selected(first, true);
            }
        }
        self.libraries.retain(|l| l.group_id != group_id);
        // The dialog copies by display source identity, not durable row ID.
        // Duplicate names inherit the first matching OLD VM's selected flag,
        // including when that first VM was the row just removed.
        for library in &mut self.libraries {
            if let Some(old) = old_vms
                .libraries
                .iter()
                .find(|old| old.dye == library.dye && old.source_name == library.source_name)
            {
                library.selected = old.selected;
            }
        }
        let old_vm_rows = old_vms.rows();
        for control in &mut self.controls {
            if let Some(old) = old_vm_rows.iter().find_map(|r| match r {
                Row::Control(i)
                    if old_vms.controls[*i].dye == control.dye
                        && old_vms.controls[*i].source_name == control.source_name =>
                {
                    Some(&old_vms.controls[*i])
                }
                _ => None,
            }) {
                control.selected = old.selected;
            }
        }
        let rows = self.rows();
        for i in 0..self.libraries.len() {
            let dye = self.libraries[i].dye.clone();
            let name = self.libraries[i].source_name.clone();
            let old_control = old_controls.iter().find(|c| c.dye == dye && c.selected);
            if !self.libraries[i].selected {
                if let Some(old_control) = old_control {
                    if !rows
                        .iter()
                        .any(|r| self.dye(*r) == dye && self.selected(*r))
                    {
                        let row = rows
                            .iter()
                            .copied()
                            .find(|r| self.name(*r) == old_control.source_name)
                            .ok_or("Native checked control is absent from the dialog rows")?;
                        self.set_selected(row, true);
                    }
                } else if !rows
                    .iter()
                    .any(|r| self.dye(*r) == dye && self.name(*r) != name && self.selected(*r))
                {
                    let first = rows
                        .iter()
                        .copied()
                        .find(|r| self.dye(*r) == dye)
                        .ok_or("Native library dye has no dialog row")?;
                    self.set_selected(first, true);
                    self.libraries[i].selected = self.name(first) == name;
                }
            }
            if self.libraries[i].selected {
                for control in self.controls.iter_mut().filter(|c| c.dye == dye) {
                    control.selected = false;
                }
            }
        }
        let dyes: BTreeSet<String> = rows.iter().map(|r| self.dye(*r).to_owned()).collect();
        for dye in dyes {
            if !rows
                .iter()
                .any(|r| self.dye(*r) == dye && self.selected(*r))
            {
                if let Some(first @ Row::Control(_)) =
                    rows.iter().copied().find(|r| self.dye(*r) == dye)
                {
                    self.set_selected(first, true);
                }
            }
        }
        self.publish_rows()
    }

    fn publish_rows(&mut self) -> Result<(), String> {
        // Apply publishes each persisted control flag from the first control VM
        // with that SampleName. The lookup intentionally does not test dye.
        let vm_controls: Vec<_> = self
            .rows()
            .into_iter()
            .filter_map(|r| match r {
                Row::Control(i) => Some(self.controls[i].clone()),
                _ => None,
            })
            .collect();
        for control in &mut self.controls {
            control.selected = vm_controls
                .iter()
                .find(|c| c.source_name == control.source_name)
                .ok_or("Native control VM is missing during source publication")?
                .selected;
        }
        // Apply creates a fresh list grouped by first appearance of each dye.
        let mut grouped = Vec::with_capacity(self.libraries.len());
        let mut seen = BTreeSet::new();
        for row in &self.libraries {
            if seen.insert(&row.dye) {
                grouped.extend(self.libraries.iter().filter(|l| l.dye == row.dye).cloned());
            }
        }
        self.libraries = grouped;
        let mut next_ids: BTreeMap<String, i32> = BTreeMap::new();
        for library in &mut self.libraries {
            let next = next_ids.entry(library.dye.clone()).or_insert_with(|| {
                self.controls
                    .iter()
                    .filter(|c| c.dye == library.dye)
                    .fold(0, |highest, c| highest.max(c.native_id))
                    .wrapping_add(1)
            });
            library.native_id = *next;
            *next = next.wrapping_add(1);
        }
        Ok(())
    }

    fn resolve_library(&self, requested_group: &str) -> Result<&NativeLibrarySourceRow, String> {
        let requested = self
            .libraries
            .iter()
            .find(|l| l.group_id == requested_group)
            .ok_or("Native requested library row is absent from the source registry")?;
        self.libraries
            .iter()
            .find(|l| l.dye == requested.dye && l.source_name == requested.source_name)
            .ok_or_else(|| "Native focused library source is missing".into())
    }

    fn selection_name(&self, selection: &SourceSelection) -> Option<&str> {
        match selection {
            SourceSelection::Control { sample_id } => self
                .controls
                .iter()
                .find(|c| &c.sample_id == sample_id)
                .map(|c| c.source_name.as_str()),
            SourceSelection::Library { setup_id } => self
                .libraries
                .iter()
                .find(|l| l.sources.values().any(|id| id == setup_id))
                .map(|l| l.source_name.as_str()),
            SourceSelection::OwnerBaseline => None,
        }
    }

    fn action_row(&self, selection: &SourceSelection) -> Result<Row, String> {
        match selection {
            SourceSelection::Control { sample_id } => self
                .controls
                .iter()
                .position(|c| &c.sample_id == sample_id)
                .map(Row::Control),
            SourceSelection::Library { setup_id } => self
                .libraries
                .iter()
                .position(|l| l.sources.values().any(|id| id == setup_id))
                .map(Row::Library),
            SourceSelection::OwnerBaseline => {
                return Err("Native source actions require a control or library row".into())
            }
        }
        .ok_or_else(|| "Native source action refers to an unknown source row".into())
    }

    fn initial_self_names(
        &self,
        members: &[SpecimenMember],
    ) -> Result<BTreeMap<String, Option<String>>, String> {
        let mut names = BTreeMap::new();
        for own in &self.controls {
            let member = members
                .iter()
                .find(|m| m.sample_id == own.sample_id)
                .ok_or("Native source dialog control has no specimen member")?;
            if let Some(id) = own.selected_self_native_id {
                // Native GetSelectedSpectraSourceName returns no name for an
                // unmatched ID; Apply then leaves that raw ID untouched.
                let name = self
                    .controls
                    .iter()
                    .find(|c| c.dye == own.dye && c.native_id == id)
                    .map(|c| c.source_name.clone())
                    .or_else(|| {
                        self.libraries
                            .iter()
                            .find(|l| l.dye == own.dye && l.native_id == id)
                            .map(|l| l.source_name.clone())
                    });
                names.insert(own.sample_id.clone(), name);
                continue;
            }
            let mut name: Option<String> = None;
            for output in &own.sources {
                if let Some(source) = member.overrides.iter().find(|s| &s.source_name == output) {
                    let row = self.action_row(&source.selection)?;
                    if self.dye(row) != own.dye {
                        return Err("Native self source belongs to another dye".into());
                    }
                    let selected = self.name(row);
                    if name.as_ref().is_some_and(|old| old != selected) {
                        return Err(
                            "Native H/A self source choices disagree for the same dye".into()
                        );
                    }
                    name = Some(selected.into());
                }
            }
            if name.is_none() && member.implicit_self_sources {
                name = Some(own.source_name.clone());
            }
            names.insert(own.sample_id.clone(), name);
        }
        Ok(names)
    }

    fn source_id_for_name(&self, dye: &str, name: &str) -> i32 {
        self.controls
            .iter()
            .find(|c| c.dye == dye && c.source_name == name)
            .map(|c| c.native_id)
            .or_else(|| {
                self.libraries
                    .iter()
                    .find(|l| l.dye == dye && l.source_name == name)
                    .map(|l| l.native_id)
            })
            .unwrap_or(1)
    }

    fn self_source_and_residual(
        &self,
        own: &NativeControlSourceRow,
        name: &str,
        output: &str,
    ) -> Result<(SourceSelection, ResidualSelection), String> {
        // The string-to-ID lookup has native default 1. Resolution then uses
        // the first control with this dye/ID, before the eligible libraries.
        let id = self
            .controls
            .iter()
            .find(|c| c.dye == own.dye && c.source_name == name)
            .map(|c| c.native_id)
            .or_else(|| {
                self.libraries
                    .iter()
                    .find(|l| l.dye == own.dye && l.source_name == name)
                    .map(|l| l.native_id)
            })
            .unwrap_or(1);
        if let Some(control) = self
            .controls
            .iter()
            .find(|c| c.dye == own.dye && c.native_id == id)
        {
            if !control.sources.iter().any(|s| s == output) {
                return Err("Native self control lacks its saved output identity".into());
            }
            return Ok((
                SourceSelection::Control {
                    sample_id: control.sample_id.clone(),
                },
                ResidualSelection::Control {
                    sample_id: control.sample_id.clone(),
                },
            ));
        }
        if let Some(library) = self
            .libraries
            .iter()
            .find(|l| l.dye == own.dye && l.native_id == id)
        {
            return Ok((
                SourceSelection::Library {
                    setup_id: library
                        .sources
                        .get(output)
                        .ok_or("Native self library lacks its saved pulse identity")?
                        .clone(),
                },
                ResidualSelection::Identity,
            ));
        }
        // No control/library ID match: references fall back to the member's
        // local control, while native residual spillovers reset to identity.
        Ok((
            SourceSelection::Control {
                sample_id: own.sample_id.clone(),
            },
            ResidualSelection::Identity,
        ))
    }

    fn replay_actions(
        &mut self,
        members: &mut Vec<SpecimenMember>,
        actions: &[NativeSourceAction],
    ) -> Result<(), String> {
        self.validate()?;
        let mut next = self.clone();
        let mut next_members = members.clone();
        let mut self_names = next.initial_self_names(members)?;
        let mut explicit_self = BTreeSet::new();
        for action in actions {
            match action {
                NativeSourceAction::MainSource { selection, checked } => {
                    let selected = next.action_row(selection)?;
                    let dye = next.dye(selected).to_owned();
                    let name = next.name(selected).to_owned();
                    for row in next.rows() {
                        if next.dye(row) == dye {
                            next.set_selected(
                                row,
                                if next.name(row) == name {
                                    *checked
                                } else {
                                    !checked
                                },
                            );
                        }
                    }
                }
                NativeSourceAction::SelfSource {
                    sample_id,
                    selection,
                } => {
                    let own = next
                        .controls
                        .iter()
                        .find(|c| &c.sample_id == sample_id)
                        .ok_or("Native self-source action refers to an unknown control")?;
                    let selected = next.action_row(selection)?;
                    if next.dye(selected) != own.dye {
                        return Err("Native self source belongs to another dye".into());
                    }
                    let name = next.name(selected).to_owned();
                    // Event lookup is first dye/name VM in SampleOrder. The
                    // requested control can alias another same-named control.
                    let vm = next
                        .rows()
                        .into_iter()
                        .find(|r| next.dye(*r) == own.dye && next.name(*r) == own.source_name)
                        .ok_or("Native self-source dialog row is absent")?;
                    let Row::Control(index) = vm else {
                        return Err("Native self-source event requires a control VM".into());
                    };
                    explicit_self.insert(next.controls[index].sample_id.clone());
                    self_names.insert(next.controls[index].sample_id.clone(), Some(name));
                }
            }
        }
        // Pure choice edits do not run deletion's default-source reconciliation.
        // Apply only publishes VM flags, groups libraries, and reassigns IDs.
        let vm_controls: Vec<_> = next
            .rows()
            .into_iter()
            .filter_map(|row| match row {
                Row::Control(i) => Some(next.controls[i].clone()),
                _ => None,
            })
            .collect();
        next.publish_rows()?;
        let published: BTreeSet<_> = next
            .projected_sources()
            .into_iter()
            .map(|source| source.source_name)
            .collect();
        let mut raw_self_ids = BTreeMap::new();
        for own in &next.controls {
            let vm = vm_controls
                .iter()
                .find(|c| c.source_name == own.source_name)
                .ok_or("Native control VM is missing during self-source publication")?;
            let Some(name) = self_names.get(&vm.sample_id).and_then(Option::as_deref) else {
                continue;
            };
            if own.selected_self_native_id.is_some() || explicit_self.contains(&vm.sample_id) {
                raw_self_ids.insert(
                    own.sample_id.clone(),
                    next.source_id_for_name(&own.dye, name),
                );
            }
            let member = next_members
                .iter_mut()
                .find(|m| m.sample_id == own.sample_id)
                .ok_or("Native self-source member is absent")?;
            for output in &own.sources {
                // A raw self choice outlives its output. Update existing entries
                // until the caller prunes removed outputs, but never create new
                // entries for a dye outside the published domain.
                let (selection, residual) = next.self_source_and_residual(own, name, output)?;
                if let Some(source) = member
                    .overrides
                    .iter_mut()
                    .find(|s| &s.source_name == output)
                {
                    source.selection = selection;
                } else if published.contains(output) {
                    member.overrides.push(SourceOverride {
                        source_name: output.clone(),
                        selection,
                    });
                }
                if let Some(source) = member
                    .residual_overrides
                    .iter_mut()
                    .find(|s| &s.source_name == output)
                {
                    source.selection = residual;
                } else if published.contains(output) {
                    member.residual_overrides.push(ResidualOverride {
                        source_name: output.clone(),
                        selection: residual,
                    });
                }
            }
        }
        for row in &mut next.controls {
            if let Some(id) = raw_self_ids.get(&row.sample_id) {
                row.selected_self_native_id = Some(*id);
            }
        }
        *self = next;
        *members = next_members;
        Ok(())
    }

    fn selection_for_name(
        &self,
        dye: &str,
        name: &str,
        output: &str,
    ) -> Result<SourceSelection, String> {
        let selected_id = self
            .controls
            .iter()
            .find(|c| c.dye == dye && c.source_name == name)
            .map(|c| c.native_id)
            .or_else(|| {
                self.libraries
                    .iter()
                    .find(|l| l.dye == dye && l.source_name == name)
                    .map(|l| l.native_id)
            })
            .ok_or("Native self source name has no remaining source row")?;
        if let Some(control) = self
            .controls
            .iter()
            .find(|c| c.dye == dye && c.native_id == selected_id)
        {
            if !control.sources.iter().any(|s| s == output) {
                return Err("Native self control lacks its saved output identity".into());
            }
            return Ok(SourceSelection::Control {
                sample_id: control.sample_id.clone(),
            });
        }
        let library = self
            .libraries
            .iter()
            .find(|l| l.dye == dye && l.native_id == selected_id)
            .ok_or("Native self source name has no remaining source row")?;
        Ok(SourceSelection::Library {
            setup_id: library
                .sources
                .get(output)
                .ok_or("Native self library lacks its saved pulse identity")?
                .clone(),
        })
    }

    /// Resolve the dialog's string selections against the newly applied list.
    /// A deleted source name resets every same-dye matching VM, even when the
    /// previous selection pointed to a different surviving row with that name.
    fn reconcile_member_sources(
        &mut self,
        old: &Self,
        removed: &NativeLibrarySourceRow,
        members: &mut [SpecimenMember],
    ) -> Result<(), String> {
        // Deletion publishes remaining library IDs and reconciles each saved
        // dialog name. An unmatched ID has no selected name and stays unchanged.
        for own in &old.controls {
            let Some(raw) = own.selected_self_native_id else {
                continue;
            };
            let name = old
                .controls
                .iter()
                .find(|r| r.dye == own.dye && r.native_id == raw)
                .map(|r| r.source_name.as_str())
                .or_else(|| {
                    old.libraries
                        .iter()
                        .find(|r| r.dye == own.dye && r.native_id == raw)
                        .map(|r| r.source_name.as_str())
                });
            let Some(name) = name else {
                continue;
            };
            let selected_name = if own.dye == removed.dye && name == removed.source_name {
                own.source_name.as_str()
            } else {
                name
            };
            let id = self.source_id_for_name(&own.dye, selected_name);
            if let Some(row) = self
                .controls
                .iter_mut()
                .find(|r| r.sample_id == own.sample_id)
            {
                row.selected_self_native_id = Some(id);
            }
        }
        for member in members {
            let Some(own) = old
                .controls
                .iter()
                .find(|c| c.sample_id == member.sample_id)
            else {
                continue;
            };
            for source in &mut member.overrides {
                if !own.sources.contains(&source.source_name) {
                    continue;
                }
                let name = old
                    .selection_name(&source.selection)
                    .ok_or("Native self source has no saved source name")?;
                let reset = own.dye == removed.dye && name == removed.source_name;
                let selected_name = if reset {
                    own.source_name.as_str()
                } else {
                    name
                };
                source.selection =
                    self.selection_for_name(&own.dye, selected_name, &source.source_name)?;
                if reset {
                    let SourceSelection::Control { sample_id } = &source.selection else {
                        return Err("Native own source name must resolve to a control".into());
                    };
                    let selection = ResidualSelection::Control {
                        sample_id: sample_id.clone(),
                    };
                    if let Some(residual) = member
                        .residual_overrides
                        .iter_mut()
                        .find(|r| r.source_name == source.source_name)
                    {
                        residual.selection = selection;
                    } else {
                        member.residual_overrides.push(ResidualOverride {
                            source_name: source.source_name.clone(),
                            selection,
                        });
                    }
                }
            }
        }
        Ok(())
    }

    fn projected_sources(&self) -> Vec<SpecimenSource> {
        let mut sources: Vec<SpecimenSource> = Vec::new();
        let mut put = |name: &String, selection: SourceSelection| {
            if let Some(source) = sources.iter_mut().find(|s| &s.source_name == name) {
                source.selection = selection;
            } else {
                sources.push(SpecimenSource {
                    source_name: name.clone(),
                    selection,
                    role: SourceRole::Dye,
                    unstained_owner: None,
                });
            }
        };
        for row in self.rows() {
            match row {
                Row::Control(i) if self.controls[i].selected => {
                    let c = &self.controls[i];
                    for name in &c.sources {
                        put(
                            name,
                            SourceSelection::Control {
                                sample_id: c.sample_id.clone(),
                            },
                        );
                    }
                }
                Row::Library(i) if self.libraries[i].selected => {
                    for (name, id) in &self.libraries[i].sources {
                        put(
                            name,
                            SourceSelection::Library {
                                setup_id: id.clone(),
                            },
                        );
                    }
                }
                _ => {}
            }
        }
        sources
    }
}

/// Check saved identities against reference metadata without requiring pending
/// editable source choices to have been reconciled into registry flags yet.
pub(crate) fn validate_for_config(config: &SpecimenConfig) -> Result<(), String> {
    let Some(native) = &config.native_projection else {
        return Ok(());
    };
    let Some(ctx) = &native.rebuild else {
        return Ok(());
    };
    let Some(registry) = &ctx.source_registry else {
        return Ok(());
    };
    registry.validate()?;
    if registry
        .libraries
        .iter()
        .map(|r| &r.group_id)
        .collect::<Vec<_>>()
        != ctx.library_order.iter().collect::<Vec<_>>()
        || registry
            .libraries
            .iter()
            .filter(|r| r.selected)
            .map(|r| &r.group_id)
            .collect::<Vec<_>>()
            != ctx.selected_libraries.iter().collect::<Vec<_>>()
    {
        return Err("Native source flags and ordered library registry disagree".into());
    }
    let mut mapped = BTreeSet::new();
    let check_source = |refs: &crate::ncf_spectral::SavedReferenceSpectra,
                        name: &str,
                        dye: &str| {
        let rows: Vec<_> = [&refs.height, &refs.area]
            .into_iter()
            .flatten()
            .flat_map(|p| &p.spectra)
            .filter(|s| s.parameter.as_deref() == Some(name))
            .collect();
        if rows.len() != 1 || rows[0].dye.as_deref() != Some(dye) {
            return Err(
                "Native registry dye/output identity disagrees with saved references".to_string(),
            );
        }
        Ok(())
    };
    for row in &registry.controls {
        let refs = native
            .sources
            .get(&row.sample_id)
            .ok_or("Native registry control reference is missing")?;
        for source in &row.sources {
            check_source(refs, source, &row.dye)?;
        }
    }
    for row in &registry.libraries {
        for (source, id) in &row.sources {
            if native.library_groups.get(id) != Some(&row.group_id) {
                return Err("Native registry library pulse belongs to another row".into());
            }
            mapped.insert(id);
            let refs = native
                .libraries
                .get(id)
                .ok_or("Native registry library reference is missing")?;
            check_source(refs, source, &row.dye)?;
            if !config.local_library.iter().any(|l| {
                &l.setup_id == id && l.entry.spectra.iter().any(|s| &s.source.name == source)
            }) {
                return Err(
                    "Native registry output is absent from the editable library snapshot".into(),
                );
            }
        }
    }
    if mapped != native.libraries.keys().collect() {
        return Err("Native source registry does not cover every saved library pulse".into());
    }
    Ok(())
}

/// Prepare a native source-dialog Apply without numerical calibration. Opening
/// gain conversion and final owner rebuild belong to the caller. Ordered actions
/// retain all VM selection flags; errors leave the supplied configuration intact.
pub fn prepare_source_apply(
    config: &mut SpecimenConfig,
    actions: &[NativeSourceAction],
) -> Result<(), String> {
    if actions.is_empty() || actions.len() > 1024 {
        return Err("Native source Apply requires between 1 and 1024 ordered actions".into());
    }
    validate_for_config(config)?;
    let mut staged = config.clone();
    let native = staged
        .native_projection
        .as_ref()
        .ok_or("Source-dialog Apply requires a native spectral specimen")?;
    let ctx = native
        .rebuild
        .as_ref()
        .ok_or("Native source Apply requires original acquisition context")?;
    let mut registry = ctx.source_registry.clone().ok_or("Native source Apply requires a complete source-dialog registry; this imported source has unresolved rows or identities")?;
    registry.apply_changes(&staged.sources, &ctx.source_selections)?;
    registry.replay_actions(&mut staged.members, actions)?;
    let native = staged.native_projection.as_mut().unwrap();
    native.rebuild.as_mut().unwrap().source_registry = Some(registry);
    native.saved_library_sources.clear();
    apply_library_removal_selection(&mut staged)?;
    *config = staged;
    Ok(())
}

/// The native focused-row lookup uses source name and dye, not row identity.
/// Call before calculating the complete set of pulse snapshots to remove.
pub(crate) fn resolve_library_removal(
    config: &SpecimenConfig,
    requested_setup: &str,
) -> Result<String, String> {
    let Some(native) = &config.native_projection else {
        return Ok(requested_setup.into());
    };
    let ctx = native.rebuild.as_ref().ok_or("Native library deletion requires original acquisition context; restore the original NCF again")?;
    let registry = ctx.source_registry.as_ref().ok_or("Native library deletion requires a complete source-dialog registry; this imported source has unresolved rows or identities")?;
    registry.validate()?;
    let requested_group = native
        .library_groups
        .get(requested_setup)
        .ok_or("Native requested library pulse identity is missing")?;
    let actual = registry.resolve_library(requested_group)?;
    let requested_output = registry
        .libraries
        .iter()
        .find(|l| &l.group_id == requested_group)
        .and_then(|l| {
            l.sources
                .iter()
                .find(|(_, id)| id.as_str() == requested_setup)
        })
        .map(|(name, _)| name);
    requested_output
        .and_then(|name| actual.sources.get(name))
        .or_else(|| actual.sources.values().next())
        .cloned()
        .ok_or_else(|| "Native focused library has no pulse snapshot".into())
}

/// Call before deleting the resolved native library snapshots. The enclosing
/// project transaction publishes the reconciled registry and self selections.
pub(crate) fn prepare_library_removal(
    config: &mut SpecimenConfig,
    setup_id: &str,
) -> Result<(), String> {
    validate_for_config(config)?;
    let Some(native) = config.native_projection.as_ref() else {
        return Ok(());
    };
    let ctx = native.rebuild.as_ref().ok_or("Native library deletion requires original acquisition context; restore the original NCF again")?;
    let mut registry = ctx.source_registry.clone().ok_or("Native library deletion requires a complete source-dialog registry; this imported source has unresolved rows or identities")?;
    let group = native
        .library_groups
        .get(setup_id)
        .ok_or("Native library row identity is missing")?;
    registry.validate()?;
    registry.apply_changes(&config.sources, &ctx.source_selections)?;
    let old_registry = registry.clone();
    let removed = registry
        .libraries
        .iter()
        .find(|l| &l.group_id == group)
        .cloned()
        .ok_or("Native removed library row is absent from the source registry")?;
    registry.remove_and_reconcile(group)?;
    let mut members = config.members.clone();
    registry.reconcile_member_sources(&old_registry, &removed, &mut members)?;
    config
        .native_projection
        .as_mut()
        .unwrap()
        .rebuild
        .as_mut()
        .unwrap()
        .source_registry = Some(registry);
    config.members = members;
    Ok(())
}

/// Call after deleting snapshots, before selecting common QC or rebuilding the
/// owner. Preserves all selected native rows even though projected winners are
/// one row per output parameter.
pub(crate) fn apply_library_removal_selection(config: &mut SpecimenConfig) -> Result<(), String> {
    let Some(native) = config.native_projection.as_mut() else {
        return Ok(());
    };
    let ctx = native.rebuild.as_mut().ok_or("Native library deletion requires original acquisition context; restore the original NCF again")?;
    let registry = ctx.source_registry.as_ref().ok_or("Native library deletion requires a complete source-dialog registry; this imported source has unresolved rows or identities")?;
    registry.validate()?;
    let actual: BTreeSet<_> = native.library_groups.values().collect();
    let expected: BTreeSet<_> = registry.libraries.iter().map(|l| &l.group_id).collect();
    if actual != expected {
        return Err("Native library registry and remaining snapshots disagree".into());
    }
    for row in &registry.libraries {
        for setup_id in row.sources.values() {
            if native.library_groups.get(setup_id) != Some(&row.group_id)
                || !native.libraries.contains_key(setup_id)
            {
                return Err("Native library pulse identity is missing after removal".into());
            }
        }
    }
    for row in &registry.controls {
        if !native.sources.contains_key(&row.sample_id) {
            return Err("Native control reference is missing from the source registry".into());
        }
    }
    // Native pulse containers publish the complete H domain before the A
    // domain. Classify by actual saved pulse membership, never name suffixes.
    let mut height = Vec::new();
    let mut area = Vec::new();
    let af_sources: Vec<_> = native
        .af_profile
        .iter()
        .flat_map(|p| &p.unstained_controls)
        .filter(|r| r.selected)
        .flat_map(|r| {
            r.af_sources.iter().map(|source| SpecimenSource {
                source_name: source.clone(),
                selection: SourceSelection::Control {
                    sample_id: r.sample_id.clone(),
                },
                role: SourceRole::Af,
                unstained_owner: Some(crate::spectral_specimen::UnstainedOwner::Sample {
                    sample_id: r.sample_id.clone(),
                }),
            })
        })
        .collect();
    for source in registry.projected_sources().into_iter().chain(af_sources) {
        let refs = match &source.selection {
            SourceSelection::Control { sample_id } => native.sources.get(sample_id),
            SourceSelection::Library { setup_id } => native.libraries.get(setup_id),
            SourceSelection::OwnerBaseline => None,
        }
        .ok_or("Native selected source metadata is missing")?;
        let in_height = refs.height.as_ref().is_some_and(|p| {
            p.spectra
                .iter()
                .any(|r| r.parameter.as_deref() == Some(source.source_name.as_str()))
        });
        let in_area = refs.area.as_ref().is_some_and(|p| {
            p.spectra
                .iter()
                .any(|r| r.parameter.as_deref() == Some(source.source_name.as_str()))
        });
        match (in_height, in_area) {
            (true, false) => height.push(source),
            (false, true) => area.push(source),
            _ => {
                return Err("Native selected output requires one exact saved pulse identity".into())
            }
        }
    }
    height.extend(area);
    config.sources = height;
    ctx.library_order = registry
        .libraries
        .iter()
        .map(|l| l.group_id.clone())
        .collect();
    ctx.selected_libraries = registry
        .libraries
        .iter()
        .filter(|l| l.selected)
        .map(|l| l.group_id.clone())
        .collect();
    ctx.source_selections = config
        .sources
        .iter()
        .map(|s| (s.source_name.clone(), s.selection.clone()))
        .collect();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn control(id: &str, dye: &str, selected: bool) -> NativeControlSourceRow {
        NativeControlSourceRow {
            native_id: 1,
            selected_self_native_id: None,
            sample_id: id.into(),
            dye: dye.into(),
            source_name: id.into(),
            selected,
            sources: vec![format!("{dye}-H"), format!("{dye}-A")],
        }
    }
    fn library(id: &str, dye: &str, selected: bool) -> NativeLibrarySourceRow {
        NativeLibrarySourceRow {
            native_id: 2,
            group_id: id.into(),
            dye: dye.into(),
            source_name: id.into(),
            selected,
            sources: [
                (format!("{dye}-H"), format!("{id}-H")),
                (format!("{dye}-A"), format!("{id}-A")),
            ]
            .into(),
        }
    }
    fn registry(
        controls: Vec<NativeControlSourceRow>,
        libraries: Vec<NativeLibrarySourceRow>,
    ) -> NativeSpectralSourceRegistry {
        NativeSpectralSourceRegistry {
            sample_order: controls.iter().map(|c| c.sample_id.clone()).collect(),
            controls,
            libraries,
        }
    }

    #[test]
    fn deletion_chooses_sample_order_and_links_both_pulses() {
        let mut r = registry(
            vec![
                control("setup-first", "D", false),
                control("sample-first", "D", false),
            ],
            vec![library("gone", "D", true)],
        );
        r.sample_order.reverse();
        r.remove_and_reconcile("gone").unwrap();
        assert!(!r.controls[0].selected);
        assert!(r.controls[1].selected);
        let sources = r.projected_sources();
        assert_eq!(sources.len(), 2);
        assert!(sources.iter().all(|s| s.selection
            == SourceSelection::Control {
                sample_id: "sample-first".into()
            }));
    }

    #[test]
    fn duplicate_selected_libraries_survive_and_last_wins_but_first_supplies_qc_order() {
        let mut r = registry(
            vec![control("control", "D", false)],
            vec![
                library("gone", "D", true),
                library("first", "D", true),
                library("other", "X", true),
                library("last", "D", true),
            ],
        );
        r.remove_and_reconcile("gone").unwrap();
        assert!(!r.controls[0].selected);
        assert_eq!(
            r.libraries
                .iter()
                .map(|l| l.group_id.as_str())
                .collect::<Vec<_>>(),
            ["first", "last", "other"]
        );
        assert!(r.libraries.iter().all(|l| l.selected));
        assert_eq!(
            r.projected_sources()
                .iter()
                .find(|s| s.source_name == "D-H")
                .unwrap()
                .selection,
            SourceSelection::Library {
                setup_id: "last-H".into()
            }
        );
    }

    #[test]
    fn library_only_deleted_first_falls_back_to_first_remaining_row() {
        let mut r = registry(
            vec![],
            vec![
                library("gone", "D", true),
                library("next", "D", false),
                library("last", "D", false),
            ],
        );
        r.remove_and_reconcile("gone").unwrap();
        assert!(r.libraries[0].selected);
        assert!(!r.libraries[1].selected);
    }

    #[test]
    fn inactive_removal_preserves_duplicate_selected_controls() {
        let mut r = registry(
            vec![control("first", "D", true), control("last", "D", true)],
            vec![library("gone", "D", false), library("inactive", "D", false)],
        );
        r.remove_and_reconcile("gone").unwrap();
        assert!(r.controls.iter().all(|c| c.selected));
        assert!(!r.libraries[0].selected);
        assert!(r.projected_sources().iter().all(|s| s.selection
            == SourceSelection::Control {
                sample_id: "last".into()
            }));
    }

    #[test]
    fn removing_last_library_drops_its_output_domain() {
        let mut r = registry(vec![], vec![library("gone", "D", true)]);
        r.remove_and_reconcile("gone").unwrap();
        assert!(r.projected_sources().is_empty());
    }

    #[test]
    fn explicit_pulse_choice_updates_whole_dye_without_collapsing_other_dyes() {
        let mut r = registry(
            vec![control("c", "D", false)],
            vec![
                library("d", "D", true),
                library("x1", "X", true),
                library("x2", "X", true),
            ],
        );
        let previous: BTreeMap<_, _> = r
            .projected_sources()
            .into_iter()
            .map(|s| (s.source_name, s.selection))
            .collect();
        let changed = SpecimenSource {
            source_name: "D-H".into(),
            selection: SourceSelection::Control {
                sample_id: "c".into(),
            },
            role: SourceRole::Dye,
            unstained_owner: None,
        };
        r.apply_changes(&[changed], &previous).unwrap();
        assert!(r.controls[0].selected);
        assert!(!r.libraries[0].selected);
        assert!(r.libraries[1..].iter().all(|l| l.selected));
    }

    #[test]
    fn conflicting_explicit_pulse_choices_are_rejected() {
        let mut r = registry(
            vec![control("c", "D", false)],
            vec![library("d", "D", true)],
        );
        let choices = vec![
            SpecimenSource {
                source_name: "D-H".into(),
                selection: SourceSelection::Control {
                    sample_id: "c".into(),
                },
                role: SourceRole::Dye,
                unstained_owner: None,
            },
            SpecimenSource {
                source_name: "D-A".into(),
                selection: SourceSelection::Library {
                    setup_id: "d-A".into(),
                },
                role: SourceRole::Dye,
                unstained_owner: None,
            },
        ];
        assert!(r
            .apply_changes(&choices, &BTreeMap::new())
            .unwrap_err()
            .contains("H/A"));
    }

    #[test]
    fn apply_renumbers_library_ids_after_controls_without_changing_durable_identity() {
        let mut r = registry(
            vec![control("c", "D", false)],
            vec![
                library("gone", "D", false),
                library("keep", "D", true),
                library("other", "X", true),
            ],
        );
        r.controls[0].native_id = 7;
        r.libraries[0].native_id = 8;
        r.libraries[1].native_id = 9;
        r.libraries[2].native_id = 25;
        r.remove_and_reconcile("gone").unwrap();
        assert_eq!(
            r.libraries
                .iter()
                .map(|l| (l.group_id.as_str(), l.native_id))
                .collect::<Vec<_>>(),
            [("keep", 8), ("other", 1)]
        );
        assert!(r.libraries.iter().all(|l| l.selected));
    }

    #[test]
    fn focused_duplicate_name_resolves_first_matching_dye_row() {
        let mut r = registry(
            vec![],
            vec![
                library("other-dye", "X", true),
                library("first", "D", false),
                library("requested", "D", true),
            ],
        );
        for row in &mut r.libraries {
            row.source_name = "shared name".into();
        }
        assert_eq!(r.resolve_library("requested").unwrap().group_id, "first");
    }

    #[test]
    fn surviving_duplicate_inherits_deleted_first_rows_selected_flag() {
        let mut r = registry(
            vec![control("c", "D", false)],
            vec![library("first", "D", true), library("keep", "D", false)],
        );
        r.libraries[0].source_name = "shared".into();
        r.libraries[1].source_name = "shared".into();
        r.remove_and_reconcile("first").unwrap();
        assert!(r.libraries[0].selected);
        assert!(!r.controls[0].selected);
    }

    #[test]
    fn copied_duplicate_flags_use_first_old_vm_even_for_another_deleted_dye() {
        let mut r = registry(
            vec![control("c", "D", true)],
            vec![
                library("first", "D", false),
                library("second", "D", true),
                library("gone", "X", true),
            ],
        );
        r.libraries[0].source_name = "shared".into();
        r.libraries[1].source_name = "shared".into();
        r.remove_and_reconcile("gone").unwrap();
        assert!(r.libraries.iter().all(|l| !l.selected));
        assert!(r.controls[0].selected);
    }

    #[test]
    fn same_name_self_reset_uses_own_control_for_spectra_and_residual_with_implicit_self_off() {
        let mut old = registry(
            vec![
                control("first-control", "D", true),
                control("own-control", "D", false),
            ],
            vec![
                library("gone", "D", false),
                library("same-name-survivor", "D", false),
            ],
        );
        old.libraries[0].source_name = "shared".into();
        old.libraries[1].source_name = "shared".into();
        old.controls[1].native_id = 2;
        let removed = old.libraries[0].clone();
        let mut current = old.clone();
        current.remove_and_reconcile("gone").unwrap();
        let mut members: Vec<SpecimenMember> = serde_json::from_value(serde_json::json!([{
            "sample_id": "own-control", "implicit_self_sources": false,
            "own_sources": ["D-H", "D-A"],
            "overrides": [{"source_name":"D-H", "selection":{"kind":"library", "setup_id":"same-name-survivor-H"}}],
            "residual_overrides": [
                {"source_name":"D-H", "selection":{"kind":"identity"}},
                {"source_name":"D-A", "selection":{"kind":"control", "sample_id":"first-control"}}
            ]
        }])).unwrap();
        current
            .reconcile_member_sources(&old, &removed, &mut members)
            .unwrap();
        assert_eq!(
            members[0].overrides[0].selection,
            SourceSelection::Control {
                sample_id: "own-control".into()
            }
        );
        assert_eq!(
            members[0].residual_overrides[0].selection,
            ResidualSelection::Control {
                sample_id: "own-control".into()
            }
        );
        assert_eq!(
            members[0].residual_overrides[1].selection,
            ResidualSelection::Control {
                sample_id: "first-control".into()
            }
        );
    }

    #[test]
    fn unrelated_delete_still_resolves_self_library_name_to_first_remaining_row() {
        let mut old = registry(
            vec![control("c", "D", true)],
            vec![
                library("first", "D", false),
                library("second", "D", false),
                library("gone", "X", true),
            ],
        );
        old.libraries[0].source_name = "shared".into();
        old.libraries[1].source_name = "shared".into();
        let removed = old.libraries[2].clone();
        let mut current = old.clone();
        current.remove_and_reconcile("gone").unwrap();
        let mut members: Vec<SpecimenMember> = serde_json::from_value(serde_json::json!([{
            "sample_id":"c", "own_sources":["D-H", "D-A"],
            "overrides":[{"source_name":"D-H", "selection":{"kind":"library", "setup_id":"second-H"}}],
            "residual_overrides":[{"source_name":"D-H", "selection":{"kind":"identity"}}]
        }])).unwrap();
        current
            .reconcile_member_sources(&old, &removed, &mut members)
            .unwrap();
        assert_eq!(
            members[0].overrides[0].selection,
            SourceSelection::Library {
                setup_id: "first-H".into()
            }
        );
        assert_eq!(
            members[0].residual_overrides[0].selection,
            ResidualSelection::Identity
        );
    }

    #[test]
    fn self_name_roundtrip_resolves_duplicate_control_numeric_id_to_first_setup_row() {
        let r = registry(
            vec![
                control("first", "D", true),
                control("requested", "D", false),
            ],
            vec![],
        );
        assert_eq!(
            r.selection_for_name("D", "requested", "D-H").unwrap(),
            SourceSelection::Control {
                sample_id: "first".into()
            }
        );
    }

    fn source_members(r: &NativeSpectralSourceRegistry) -> Vec<SpecimenMember> {
        r.controls.iter().map(|c| serde_json::from_value(serde_json::json!({
            "sample_id":c.sample_id,"implicit_self_sources":false,"own_sources":c.sources,
            "overrides":c.sources.iter().map(|name| serde_json::json!({"source_name":name,"selection":{"kind":"control","sample_id":c.sample_id}})).collect::<Vec<_>>(),
            "residual_overrides":c.sources.iter().map(|name| serde_json::json!({"source_name":name,"selection":{"kind":"control","sample_id":c.sample_id}})).collect::<Vec<_>>()
        })).unwrap()).collect()
    }

    #[test]
    fn raw_self_ids_survive_empty_domain_and_restore_only_published_outputs() {
        let mut r = registry(
            vec![control("cx", "X", false), control("cy", "Y", false)],
            vec![],
        );
        let mut members = source_members(&r);
        for (i, (row, member)) in r.controls.iter_mut().zip(&mut members).enumerate() {
            row.native_id = 3 + i as i32;
            row.selected_self_native_id = Some(row.native_id);
            member.overrides.clear();
            member.residual_overrides.clear();
        }
        // The previous domain is empty, so cleanup of *removed* outputs
        // cannot catch accidental publication of unselected Y overrides.
        assert!(r.projected_sources().is_empty());
        let select = |sample: &str| NativeSourceAction::MainSource {
            selection: SourceSelection::Control {
                sample_id: sample.into(),
            },
            checked: true,
        };
        r.replay_actions(&mut members, &[select("cx")]).unwrap();
        assert_eq!(r.projected_sources().len(), 2);
        assert_eq!(members[0].overrides.len(), 2);
        assert_eq!(members[0].residual_overrides.len(), 2);
        assert!(members[1].overrides.is_empty());
        assert!(members[1].residual_overrides.is_empty());
        assert_eq!(r.controls[1].selected_self_native_id, Some(4));
        r.replay_actions(&mut members, &[select("cy")]).unwrap();
        assert_eq!(r.projected_sources().len(), 4);
        assert_eq!(members[1].overrides.len(), 2);
        assert_eq!(members[1].residual_overrides.len(), 2);
        assert!(members[1].overrides.iter().all(|o| matches!(
            &o.selection, SourceSelection::Control { sample_id } if sample_id == "cy"
        )));
    }

    #[test]
    fn main_checked_selects_all_same_named_rows_without_deletion_reconciliation() {
        let mut r = registry(
            vec![control("c", "D", false)],
            vec![
                library("one", "D", false),
                library("two", "D", false),
                library("other", "D", true),
            ],
        );
        r.controls[0].source_name = "shared".into();
        r.libraries[0].source_name = "shared".into();
        r.libraries[1].source_name = "shared".into();
        let mut members = source_members(&r);
        r.replay_actions(
            &mut members,
            &[NativeSourceAction::MainSource {
                selection: SourceSelection::Library {
                    setup_id: "two-A".into(),
                },
                checked: true,
            }],
        )
        .unwrap();
        assert!(r.controls[0].selected);
        assert!(r.libraries[0].selected && r.libraries[1].selected);
        assert!(!r.libraries[2].selected);
        assert_eq!(r.projected_sources().len(), 2);
        assert!(r.projected_sources().iter().all(|s| matches!(&s.selection, SourceSelection::Library{setup_id} if setup_id.starts_with("two-"))));
    }

    #[test]
    fn main_unchecked_selects_every_other_name_and_can_leave_no_source() {
        let mut r = registry(
            vec![control("c", "D", false)],
            vec![library("one", "D", true), library("two", "D", false)],
        );
        let mut members = source_members(&r);
        r.replay_actions(
            &mut members,
            &[NativeSourceAction::MainSource {
                selection: SourceSelection::Library {
                    setup_id: "one-H".into(),
                },
                checked: false,
            }],
        )
        .unwrap();
        assert!(r.controls[0].selected && r.libraries[1].selected);
        assert!(!r.libraries[0].selected);
        let mut r = registry(vec![control("only", "D", true)], vec![]);
        let mut members = source_members(&r);
        r.replay_actions(
            &mut members,
            &[NativeSourceAction::MainSource {
                selection: SourceSelection::Control {
                    sample_id: "only".into(),
                },
                checked: false,
            }],
        )
        .unwrap();
        assert!(!r.controls[0].selected);
        assert!(r.projected_sources().is_empty());
    }

    #[test]
    fn main_actions_are_replayed_in_order_with_last_dye_action_winning() {
        let original = registry(
            vec![control("c", "D", true)],
            vec![library("one", "D", false), library("two", "D", false)],
        );
        let one = NativeSourceAction::MainSource {
            selection: SourceSelection::Library {
                setup_id: "one-H".into(),
            },
            checked: true,
        };
        let two = NativeSourceAction::MainSource {
            selection: SourceSelection::Library {
                setup_id: "two-A".into(),
            },
            checked: true,
        };
        let mut forward = original.clone();
        let mut backward = original.clone();
        forward
            .replay_actions(&mut source_members(&original), &[one.clone(), two.clone()])
            .unwrap();
        backward
            .replay_actions(&mut source_members(&original), &[two, one])
            .unwrap();
        assert!(!forward.libraries[0].selected && forward.libraries[1].selected);
        assert!(backward.libraries[0].selected && !backward.libraries[1].selected);
    }

    #[test]
    fn self_action_links_both_pulses_and_switches_reference_and_residual_together() {
        let mut r = registry(
            vec![control("first", "D", true), control("own", "D", false)],
            vec![library("lib", "D", false)],
        );
        r.controls[1].native_id = 2;
        let original_flags: Vec<_> = r.controls.iter().map(|c| c.selected).collect();
        let mut members = source_members(&r);
        r.replay_actions(
            &mut members,
            &[NativeSourceAction::SelfSource {
                sample_id: "own".into(),
                selection: SourceSelection::Library {
                    setup_id: "lib-H".into(),
                },
            }],
        )
        .unwrap();
        assert_eq!(
            r.controls.iter().map(|c| c.selected).collect::<Vec<_>>(),
            original_flags
        );
        assert!(!r.libraries[0].selected);
        assert_eq!(members[1].overrides.len(), 2);
        assert!(members[1].overrides.iter().all(|s| matches!(&s.selection, SourceSelection::Library{setup_id} if setup_id.starts_with("lib-"))));
        assert!(members[1]
            .residual_overrides
            .iter()
            .all(|r| r.selection == ResidualSelection::Identity));
        r.replay_actions(
            &mut members,
            &[NativeSourceAction::SelfSource {
                sample_id: "own".into(),
                selection: SourceSelection::Control {
                    sample_id: "own".into(),
                },
            }],
        )
        .unwrap();
        assert!(members[1].overrides.iter().all(|s| s.selection
            == SourceSelection::Control {
                sample_id: "own".into()
            }));
        assert!(members[1].residual_overrides.iter().all(|r| r.selection
            == ResidualSelection::Control {
                sample_id: "own".into()
            }));
        assert!(members[0].residual_overrides.iter().all(|r| r.selection
            == ResidualSelection::Control {
                sample_id: "first".into()
            }));
    }

    #[test]
    fn self_action_duplicate_names_resolve_first_vm_then_first_library_name() {
        let mut r = registry(
            vec![
                control("first", "D", true),
                control("requested", "D", false),
            ],
            vec![
                library("first-lib", "D", false),
                library("requested-lib", "D", false),
            ],
        );
        r.controls[1].native_id = 2;
        for c in &mut r.controls {
            c.source_name = "same control".into();
        }
        for l in &mut r.libraries {
            l.source_name = "same library".into();
        }
        r.sample_order.reverse();
        let mut members = source_members(&r);
        r.replay_actions(
            &mut members,
            &[NativeSourceAction::SelfSource {
                sample_id: "first".into(),
                selection: SourceSelection::Library {
                    setup_id: "requested-lib-H".into(),
                },
            }],
        )
        .unwrap();
        assert!(members.iter().flat_map(|m| &m.overrides).all(|s| matches!(&s.selection, SourceSelection::Library{setup_id} if setup_id.starts_with("first-lib-"))));
        assert!(members
            .iter()
            .flat_map(|m| &m.residual_overrides)
            .all(|r| r.selection == ResidualSelection::Identity));
    }

    #[test]
    fn invalid_later_action_does_not_publish_earlier_valid_edits() {
        let mut r = registry(
            vec![control("own", "D", true)],
            vec![library("lib", "D", false), library("other", "X", false)],
        );
        let mut members = source_members(&r);
        let before = (r.clone(), members.clone());
        let actions = [
            NativeSourceAction::MainSource {
                selection: SourceSelection::Library {
                    setup_id: "lib-H".into(),
                },
                checked: true,
            },
            NativeSourceAction::SelfSource {
                sample_id: "own".into(),
                selection: SourceSelection::Library {
                    setup_id: "other-H".into(),
                },
            },
        ];
        assert!(r
            .replay_actions(&mut members, &actions)
            .unwrap_err()
            .contains("another dye"));
        assert_eq!((r, members), before);
    }

    #[test]
    fn source_action_wire_tags_are_main_and_self_and_reject_unknown_fields() {
        let main = serde_json::json!({"kind":"main", "selection":{"kind":"control","sample_id":"c"}, "checked":false});
        let action: NativeSourceAction = serde_json::from_value(main.clone()).unwrap();
        assert_eq!(serde_json::to_value(action).unwrap(), main);
        let own = serde_json::json!({"kind":"self", "sample_id":"c", "selection":{"kind":"library","setup_id":"lib-H"}});
        assert!(matches!(
            serde_json::from_value::<NativeSourceAction>(own).unwrap(),
            NativeSourceAction::SelfSource { .. }
        ));
        assert!(serde_json::from_value::<NativeSourceAction>(serde_json::json!({"kind":"main", "selection":{"kind":"control","sample_id":"c"}, "checked":true,"ignored":1})).is_err());
    }
    #[test]
    fn raw_unmatched_self_id_survives_unrelated_apply_and_explicit_self_updates_it() {
        let mut r = registry(
            vec![control("own", "D", false), control("other", "D", true)],
            vec![],
        );
        r.controls[0].selected_self_native_id = Some(999);
        r.controls[1].native_id = 7;
        r.controls[1].selected_self_native_id = Some(7);
        let mut members = source_members(&r); // effective own fallback is not raw ID evidence
        r.replay_actions(
            &mut members,
            &[NativeSourceAction::MainSource {
                selection: SourceSelection::Control {
                    sample_id: "other".into(),
                },
                checked: true,
            }],
        )
        .unwrap();
        assert_eq!(r.controls[0].selected_self_native_id, Some(999));
        r.replay_actions(
            &mut members,
            &[NativeSourceAction::SelfSource {
                sample_id: "own".into(),
                selection: SourceSelection::Control {
                    sample_id: "other".into(),
                },
            }],
        )
        .unwrap();
        assert_eq!(r.controls[0].selected_self_native_id, Some(7));
        let roundtrip: NativeSpectralSourceRegistry =
            serde_json::from_str(&serde_json::to_string(&r).unwrap()).unwrap();
        assert_eq!(roundtrip, r);
    }

    #[test]
    fn legacy_self_id_stays_unknown_until_explicit_self_choice() {
        let mut r = registry(
            vec![control("own", "D", false)],
            vec![library("lib", "D", true)],
        );
        let mut members = source_members(&r);
        r.replay_actions(
            &mut members,
            &[NativeSourceAction::MainSource {
                selection: SourceSelection::Library {
                    setup_id: "lib-H".into(),
                },
                checked: true,
            }],
        )
        .unwrap();
        assert_eq!(r.controls[0].selected_self_native_id, None);
        r.replay_actions(
            &mut members,
            &[NativeSourceAction::SelfSource {
                sample_id: "own".into(),
                selection: SourceSelection::Library {
                    setup_id: "lib-H".into(),
                },
            }],
        )
        .unwrap();
        assert_eq!(
            r.controls[0].selected_self_native_id,
            Some(r.libraries[0].native_id)
        );
    }

    #[test]
    fn raw_library_self_id_tracks_renumber_and_deletion_reset() {
        let mut r = registry(
            vec![control("own", "D", false)],
            vec![library("first", "D", true), library("keep", "D", false)],
        );
        r.controls[0].native_id = 5;
        r.libraries[0].native_id = 20;
        r.libraries[1].native_id = 21;
        r.controls[0].selected_self_native_id = Some(21);
        let mut members = source_members(&r);
        r.replay_actions(
            &mut members,
            &[NativeSourceAction::MainSource {
                selection: SourceSelection::Library {
                    setup_id: "first-H".into(),
                },
                checked: true,
            }],
        )
        .unwrap();
        assert_eq!(r.controls[0].selected_self_native_id, Some(7));
        let old = r.clone();
        let removed = old.libraries[1].clone();
        r.remove_and_reconcile("keep").unwrap();
        r.reconcile_member_sources(&old, &removed, &mut members)
            .unwrap();
        assert_eq!(r.controls[0].selected_self_native_id, Some(5));
    }
}
