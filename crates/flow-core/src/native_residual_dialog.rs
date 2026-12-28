//! Ordered, private residual drafts shared by the group and sample dialogs.
//! Source calibration is deliberately not part of residual editing.
use super::*;
use crate::{
    native_owner_residual::NativeOwnerResidual,
    spectral_specimen::{MemberAssembly, ResidualSelection, SourceRole, SpecimenMember},
};
use nalgebra::DMatrix;
use std::collections::BTreeSet;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Cell {
    source: String,
    receiver: String,
    coefficient: f64,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Family {
    Height,
    Area,
}

impl Family {
    fn contains(self, source: &str) -> bool {
        source.ends_with(match self {
            Self::Height => "-H",
            Self::Area => "-A",
        })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum NativeDialogAction {
    Main {
        selection: SourceSelection,
        checked: bool,
    },
    #[serde(rename = "self")]
    SelfSource {
        sample_id: String,
        selection: SourceSelection,
    },
    Cell {
        source: String,
        receiver: String,
        coefficient: f64,
    },
    Clear {
        family: Family,
    },
    Restore {
        family: Family,
    },
    Paste {
        cells: Vec<Cell>,
    },
}

impl NativeDialogAction {
    fn source_action(&self) -> Option<NativeSourceAction> {
        match self {
            Self::Main { selection, checked } => Some(NativeSourceAction::MainSource {
                selection: selection.clone(),
                checked: *checked,
            }),
            Self::SelfSource {
                sample_id,
                selection,
            } => Some(NativeSourceAction::SelfSource {
                sample_id: sample_id.clone(),
                selection: selection.clone(),
            }),
            _ => None,
        }
    }
}

pub(super) struct DialogDraft {
    pub config: SpecimenConfig,
    pub matrix: NativeOwnerResidual,
    pub comparison: NativeOwnerResidual,
    pub source_actions: Vec<NativeSourceAction>,
    pub main_changed: bool,
    pub self_owned: bool,
    own_sources: Vec<String>,
    library_readonly: BTreeSet<String>,
    domain: BTreeSet<String>,
    diagnostics: Vec<Value>,
    individual: bool,
}

fn inverse(matrix: &NativeOwnerResidual) -> Option<DMatrix<f64>> {
    let n = matrix.source_names.len();
    if matrix.matrix.len() != n || matrix.matrix.iter().any(|r| r.len() != n) {
        return None;
    }
    DMatrix::from_fn(n, n, |i, j| matrix.matrix[i][j])
        .try_inverse()
        .filter(|m| m.iter().all(|v| v.is_finite()))
}

pub(super) fn equivalent(left: &NativeOwnerResidual, right: &NativeOwnerResidual) -> bool {
    if left.source_names != right.source_names {
        return false;
    }
    let (Some(a), Some(b)) = (inverse(left), inverse(right)) else {
        return false;
    };
    a.iter()
        .zip(b.iter())
        .all(|(a, b)| (a - b).abs() <= 1e-10 * a.abs().max(1.0))
}

impl DialogDraft {
    pub fn source_changed(&self) -> bool {
        !self.source_actions.is_empty()
    }
    pub fn residual_changed(&self) -> bool {
        !equivalent(&self.matrix, &self.comparison)
    }

    fn editable_sources(&self) -> Vec<String> {
        if self.individual && !self.self_owned {
            return vec![];
        }
        self.matrix
            .source_names
            .iter()
            .filter(|name| {
                self.domain.contains(*name)
                    && self.own_sources.contains(*name)
                    && (self.individual || !self.library_readonly.contains(*name))
            })
            .cloned()
            .collect()
    }

    pub fn diagnostic(&self) -> Value {
        let editable = self.editable_sources();
        let visible: Vec<_> = self
            .matrix
            .source_names
            .iter()
            .filter(|name| self.domain.contains(*name))
            .collect();
        let can_clear = (!self.individual || self.self_owned)
            && self.matrix.source_names.iter().any(|name| {
                (Family::Height.contains(name) || Family::Area.contains(name))
                    && (!self.individual || self.own_sources.contains(name))
            });
        let can_restore = can_clear
            && self.matrix.source_names.iter().any(|name| {
                (Family::Height.contains(name) || Family::Area.contains(name))
                    && if self.individual {
                        self.own_sources.contains(name)
                    } else {
                        !self.library_readonly.contains(name)
                    }
            });
        json!({"source_names":self.matrix.source_names,"matrix":self.matrix.matrix,
            "visible_source_names":visible,
            "comparison_source_names":self.comparison.source_names,"comparison_matrix":self.comparison.matrix,
            "editable_sources":editable,"library_readonly_sources":self.library_readonly,
            "self_owned":self.self_owned,"source_changed":self.source_changed(),
            "main_changed":self.main_changed,"residual_changed":self.residual_changed(),
            "can_clear":can_clear,"can_restore":can_restore,
            "diagnostics":self.diagnostics})
    }

    fn permission(&self, cell: &Cell) -> Result<(usize, usize), String> {
        if !cell.coefficient.is_finite() || !(-1.0..=1.0).contains(&cell.coefficient) {
            return Err("Residual coefficient must be finite and between -1 and 1".into());
        }
        if cell.source == cell.receiver {
            return Err("Residual diagonal cells are read-only".into());
        }
        let same_family = (Family::Height.contains(&cell.source)
            && Family::Height.contains(&cell.receiver))
            || (Family::Area.contains(&cell.source) && Family::Area.contains(&cell.receiver));
        if !same_family {
            return Err("Residual cell editing requires one height or area family".into());
        }
        if !self.domain.contains(&cell.source) || !self.domain.contains(&cell.receiver) {
            return Err("Residual cell is outside the current dialog output domain".into());
        }
        if !self.editable_sources().contains(&cell.source) {
            return Err("Residual source is read-only for the current source selection".into());
        }
        let i = self
            .matrix
            .source_names
            .iter()
            .position(|n| n == &cell.receiver);
        let j = self
            .matrix
            .source_names
            .iter()
            .position(|n| n == &cell.source);
        i.zip(j)
            .ok_or_else(|| "Residual cell output is missing from the draft".into())
    }

    fn report(
        &mut self,
        action: usize,
        cell_index: Option<usize>,
        cell: Option<&Cell>,
        message: String,
    ) {
        let mut item = json!({"action_index":action,"message":message});
        if let Some(index) = cell_index {
            item["cell_index"] = json!(index);
        }
        if let Some(cell) = cell {
            item["source"] = json!(cell.source);
            item["receiver"] = json!(cell.receiver);
        }
        self.diagnostics.push(item);
    }

    fn edit_cell(
        &mut self,
        action: usize,
        index: Option<usize>,
        cell: &Cell,
    ) -> Result<(), String> {
        let (i, j) = match self.permission(cell) {
            Ok(index) => index,
            Err(error) if index.is_some() => {
                self.report(action, index, Some(cell), error);
                return Ok(());
            }
            Err(error) => return Err(error),
        };
        let previous = self.matrix.matrix[i][j];
        self.matrix.matrix[i][j] = cell.coefficient;
        if inverse(&self.matrix).is_none() {
            self.matrix.matrix[i][j] = previous;
            self.report(
                action,
                index,
                Some(cell),
                "Residual edit would make the matrix singular; previous value retained".into(),
            );
        }
        Ok(())
    }

    fn reset(&mut self, action: usize, family: Family, restore: bool) -> Result<(), String> {
        if self.individual && !self.self_owned {
            return Err("Residual source is read-only for the current source selection".into());
        }
        if restore && !self.residual_changed() {
            return Ok(());
        }
        let previous = self.matrix.clone();
        for (j, source) in self.matrix.source_names.iter().enumerate() {
            if !family.contains(source)
                || (self.individual && !self.own_sources.contains(source))
                || (restore && !self.individual && self.library_readonly.contains(source))
            {
                continue;
            }
            for (i, receiver) in self.matrix.source_names.iter().enumerate() {
                self.matrix.matrix[i][j] = if i == j {
                    1.0
                } else if restore {
                    self.comparison.value(source, receiver)
                } else {
                    0.0
                };
            }
        }
        if inverse(&self.matrix).is_none() {
            self.matrix = previous;
            self.report(
                action,
                None,
                None,
                "Residual reset would make the matrix singular; previous matrix retained".into(),
            );
        }
        Ok(())
    }
}

impl Session {
    pub(crate) fn native_full_member_residual(
        &self,
        group: &SpectralSpecimen,
        member: &SpecimenMember,
        candidates: &[CompensationSnapshot],
    ) -> Result<NativeOwnerResidual, String> {
        let state = candidates
            .iter()
            .find(|s| s.sample_id == member.sample_id)
            .ok_or("Native residual recipient is missing")?;
        let (_, mut residual) = self.native_dialog_residuals(group, &group.config, &[])?;
        let accepted = state.model.as_ref();
        let mut names: Vec<_> = accepted
            .and_then(|model| model.source_channels.as_ref())
            .into_iter()
            .flatten()
            .map(|s| s.name.clone())
            .collect();
        if let Some(full) = state
            .spectral
            .as_ref()
            .and_then(|c| c.native_accepted_residual.as_ref())
        {
            names.extend(full.source_names.iter().cloned());
        }
        names.extend(residual.source_names.iter().cloned());
        names.sort();
        names.dedup();
        control::extend_axes(&mut residual, names.iter().cloned());
        for source in &names {
            let selection = member
                .residual_overrides
                .iter()
                .find(|o| &o.source_name == source)
                .map(|o| o.selection.clone())
                .or_else(|| {
                    member
                        .overrides
                        .iter()
                        .find(|o| &o.source_name == source)
                        .and_then(|o| match &o.selection {
                            SourceSelection::Control { sample_id } => {
                                Some(ResidualSelection::Control {
                                    sample_id: sample_id.clone(),
                                })
                            }
                            SourceSelection::Library { .. } => Some(ResidualSelection::Identity),
                            SourceSelection::OwnerBaseline => None,
                        })
                })
                .or_else(|| {
                    (member.implicit_self_sources && member.own_sources.contains(source)).then(
                        || ResidualSelection::Control {
                            sample_id: member.sample_id.clone(),
                        },
                    )
                });
            let Some(selection) = selection else {
                continue;
            };
            let donor = match selection {
                ResidualSelection::Identity => None,
                ResidualSelection::Control { sample_id } => Some(
                    candidates
                        .iter()
                        .find(|s| s.sample_id == sample_id)
                        .and_then(|s| s.spectral.as_ref())
                        .ok_or("Native residual donor is missing")?,
                ),
            };
            control::copy_columns(&mut residual, std::slice::from_ref(source), donor);
            if group.config.paired
                && !donor
                    .and_then(|d| d.source_model.as_ref())
                    .is_some_and(|m| m.residual_full_matrix)
            {
                let j = residual
                    .source_names
                    .iter()
                    .position(|name| name == source)
                    .unwrap();
                for (i, receiver) in residual.source_names.iter().enumerate() {
                    if crate::spectral_calibration::family_suffix(source)?
                        != crate::spectral_calibration::family_suffix(receiver)?
                    {
                        residual.matrix[i][j] = 0.0;
                    }
                }
            }
        }
        if state
            .spectral
            .as_ref()
            .is_some_and(|c| c.native_parameter_visibility.is_some())
        {
            crate::native_parameter_visibility::residual_masks(
                &mut residual,
                member,
                state
                    .spectral
                    .as_ref()
                    .and_then(|c| c.native_parameter_visibility.as_ref()),
                state
                    .spectral
                    .as_ref()
                    .and_then(|c| c.native_parameter_order.as_deref()),
            );
        }
        Ok(residual)
    }

    /// Full canonical owner/self residual; does not accept pending references.
    pub fn assembled_native_member_residual(
        &self,
        sample_id: &str,
    ) -> Result<Option<NativeOwnerResidual>, String> {
        let Some(group) = self
            .spectral_specimens
            .iter()
            .find(|g| g.config.members.iter().any(|m| m.sample_id == sample_id))
        else {
            return Ok(None);
        };
        if crate::native_af::profile(&group.config).is_none() {
            return Ok(None);
        }
        let member = group
            .config
            .members
            .iter()
            .find(|m| m.sample_id == sample_id)
            .unwrap();
        let states: Vec<_> = self
            .samples
            .iter()
            .map(CompensationSnapshot::from_sample)
            .collect();
        self.native_full_member_residual(group, member, &states)
            .map(Some)
    }
}

impl Session {
    /// Residual-only publication never accepts pending source references. A
    /// manual sample may still expose its previous output domain; copy residual
    /// columns by name on that model and retain canonical source state separately.
    pub(crate) fn residual_only_snapshot(
        &self,
        group: &SpectralSpecimen,
        member: &SpecimenMember,
        candidates: &[CompensationSnapshot],
        canonical: Option<crate::compensation::CompensationState>,
    ) -> Result<CompensationSnapshot, String> {
        let mut state = candidates
            .iter()
            .find(|s| s.sample_id == member.sample_id)
            .ok_or("Native residual recipient is missing")?
            .clone();
        let residual = self.native_full_member_residual(group, member, candidates)?;
        let mut model = state.model.clone().or_else(|| canonical.clone());
        if let Some(model) = &mut model {
            control::overlay(model, &residual);
        }
        let pending_source = state
            .spectral
            .as_ref()
            .is_some_and(|s| s.pending_model.is_some());
        control::accept_model(&mut state, model);
        if crate::native_af::profile(&group.config).is_some() {
            state.spectral.as_mut().unwrap().native_accepted_residual = Some(residual);
        }
        if let Some(spectral) = &mut state.spectral {
            if pending_source {
                spectral.pending_model = canonical.clone();
                spectral.needs_update = true;
            }
            if let Some(saved) = &mut spectral.saved_assembly {
                saved.last_model = canonical;
                saved.interrupted_publication = None;
                saved.last_auto_update = member.auto_update;
            }
        }
        Ok(state)
    }

    pub(super) fn interpret_native_dialog(
        &self,
        old: &SpectralSpecimen,
        scope: &NativeDialogScope,
        actions: &[NativeDialogAction],
    ) -> Result<DialogDraft, String> {
        let registry = control::registry(old)?;
        old.config
            .native_projection
            .as_ref()
            .unwrap()
            .validate(&old.config)?;
        if crate::native_af::profile(&old.config).is_none()
            && (!old.config.backgrounds.is_empty()
                || old
                    .config
                    .sources
                    .iter()
                    .any(|s| s.role != SourceRole::Dye || s.unstained_owner.is_some())
                || old
                    .config
                    .members
                    .iter()
                    .any(|m| m.active_unstained_owner.is_some()))
        {
            return Err("Native control dialog requires dye-only models without effective backgrounds or unstained sources".into());
        }
        let source_actions: Vec<_> = actions
            .iter()
            .filter_map(NativeDialogAction::source_action)
            .collect();
        let (matrix, own_sources, self_owned, domain) = match scope {
            NativeDialogScope::Control { sample_id } => {
                self.validate_native_control_dialog(old, sample_id, &source_actions)?;
                let target = self.samples.iter().find(|s| &s.id == sample_id).unwrap();
                let active_matrix =
                    control::from_model(target.compensation_state.as_ref().unwrap())?;
                let mut matrix = if crate::native_af::profile(&old.config).is_some() {
                    let mut full = target
                        .spectral_control
                        .as_ref()
                        .and_then(|c| c.native_accepted_residual.clone())
                        .ok_or("Native AF accepted residual matrix is missing")?;
                    control::overlay_residual(&mut full, &active_matrix);
                    full
                } else {
                    active_matrix.clone()
                };
                let af = crate::native_af::profile(&old.config).and_then(|p| p.control(sample_id));
                let own = if af.is_none() {
                    Some(control::row(registry, sample_id)?)
                } else {
                    None
                };
                let own_sources = af
                    .map(|r| &r.af_sources)
                    .unwrap_or_else(|| &own.unwrap().sources);
                let member = old
                    .config
                    .members
                    .iter()
                    .find(|m| &m.sample_id == sample_id)
                    .unwrap();
                if target.native_parameter_visibility().is_some() {
                    crate::native_parameter_visibility::residual_masks(
                        &mut matrix,
                        member,
                        target.native_parameter_visibility(),
                        target.native_parameter_order(),
                    );
                }
                let selected = af.is_some()
                    || member
                        .overrides
                        .iter()
                        .find(|o| own_sources.contains(&o.source_name))
                        .map(|o| {
                            control::descriptor(registry, &o.selection)
                                .map(|(_, name)| own.is_some_and(|r| name == r.source_name))
                        })
                        .transpose()?
                        .unwrap_or(member.implicit_self_sources);
                let domain = active_matrix
                    .source_names
                    .iter()
                    .filter(|name| target.native_dye_visible(name))
                    .cloned()
                    .collect();
                (matrix, own_sources.clone(), selected, domain)
            }
            NativeDialogScope::Specimen => {
                let (_, mut matrix) = self.native_dialog_residuals(old, &old.config, &[])?;
                matrix.disabled_parameters.clear();
                matrix.hidden_parameters.clear();
                let owned = registry
                    .controls
                    .iter()
                    .flat_map(|r| r.sources.iter().cloned())
                    .chain(
                        crate::native_af::profile(&old.config)
                            .into_iter()
                            .flat_map(|p| &p.unstained_controls)
                            .flat_map(|r| r.af_sources.iter().cloned()),
                    )
                    .collect();
                let domain = old
                    .config
                    .sources
                    .iter()
                    .map(|s| s.source_name.clone())
                    .collect();
                (matrix, owned, false, domain)
            }
        };
        let mut draft = DialogDraft {
            config: old.config.clone(),
            comparison: matrix.clone(),
            matrix,
            source_actions: vec![],
            main_changed: false,
            self_owned,
            own_sources,
            library_readonly: registry
                .libraries
                .iter()
                .filter(|r| r.selected)
                .flat_map(|r| r.sources.keys().cloned())
                .collect(),
            domain,
            diagnostics: vec![],
            individual: matches!(scope, NativeDialogScope::Control { .. }),
        };
        for (index, action) in actions.iter().enumerate() {
            if let Some(source_action) = action.source_action() {
                draft.source_actions.push(source_action.clone());
                draft.config = old.config.clone();
                prepare_source_apply(&mut draft.config, &draft.source_actions)?;
                draft.main_changed |=
                    matches!(source_action, NativeSourceAction::MainSource { .. });
                let should_copy = matches!(
                    (&source_action, scope),
                    (
                        NativeSourceAction::MainSource { .. },
                        NativeDialogScope::Specimen
                    ) | (
                        NativeSourceAction::SelfSource { .. },
                        NativeDialogScope::Control { .. }
                    )
                );
                if should_copy {
                    let selection = match &source_action {
                        NativeSourceAction::MainSource { selection, .. }
                        | NativeSourceAction::SelfSource { selection, .. } => selection,
                    };
                    let (dye, name) = control::descriptor(registry, selection)?;
                    let donor = registry.sample_order.iter().find_map(|id| {
                        registry
                            .controls
                            .iter()
                            .find(|r| &r.sample_id == id && r.dye == dye && r.source_name == name)
                    });
                    let outputs: Vec<_> = registry
                        .controls
                        .iter()
                        .filter(|r| r.dye == dye)
                        .flat_map(|r| r.sources.iter())
                        .chain(
                            registry
                                .libraries
                                .iter()
                                .filter(|r| r.dye == dye)
                                .flat_map(|r| r.sources.keys()),
                        )
                        .cloned()
                        .collect::<BTreeSet<_>>()
                        .into_iter()
                        .collect();
                    let local = donor
                        .and_then(|r| self.samples.iter().find(|s| s.id == r.sample_id))
                        .and_then(|s| s.spectral_control.as_ref());
                    control::copy_columns(&mut draft.matrix, &outputs, local);
                    if donor.is_some() {
                        control::copy_columns(&mut draft.comparison, &outputs, local);
                        let current = draft
                            .config
                            .native_projection
                            .as_ref()
                            .unwrap()
                            .rebuild
                            .as_ref()
                            .unwrap()
                            .source_registry
                            .as_ref()
                            .unwrap();
                        if !current.libraries.iter().any(|r| r.dye == dye && r.selected) {
                            draft.library_readonly.retain(|n| !outputs.contains(n));
                        }
                    } else {
                        draft.library_readonly.extend(outputs);
                    }
                }
                draft.domain = draft
                    .config
                    .sources
                    .iter()
                    .map(|s| s.source_name.clone())
                    .collect();
                if let NativeDialogScope::Control { sample_id } = scope {
                    let member = draft
                        .config
                        .members
                        .iter()
                        .find(|m| &m.sample_id == sample_id)
                        .unwrap();
                    draft
                        .domain
                        .retain(|n| !member.disabled_sources.contains(n));
                    let target = self.samples.iter().find(|s| &s.id == sample_id).unwrap();
                    if let Some(flags) = target.native_parameter_visibility() {
                        // The temporary grid regenerates parameters: ordinary
                        // defaults are visible; AF retains its existing Available.
                        draft.domain.retain(|name| {
                            draft
                                .config
                                .sources
                                .iter()
                                .find(|s| &s.source_name == name)
                                .is_some_and(|source| {
                                    source.role != SourceRole::Af
                                        || flags.get(name).map_or_else(
                                            || {
                                                !crate::native_af::profile(&draft.config)
                                                    .is_some_and(|p| p.spectral_background_enabled)
                                            },
                                            |p| p.available,
                                        )
                                })
                        });
                    }
                    let own = control::row(registry, sample_id)?;
                    draft.self_owned = member
                        .overrides
                        .iter()
                        .find(|o| own.sources.contains(&o.source_name))
                        .map(|o| {
                            control::descriptor(registry, &o.selection)
                                .map(|(_, name)| name == own.source_name)
                        })
                        .transpose()?
                        .unwrap_or(member.implicit_self_sources);
                }
                continue;
            }
            match action {
                NativeDialogAction::Cell {
                    source,
                    receiver,
                    coefficient,
                } => draft.edit_cell(
                    index,
                    None,
                    &Cell {
                        source: source.clone(),
                        receiver: receiver.clone(),
                        coefficient: *coefficient,
                    },
                )?,
                NativeDialogAction::Paste { cells } => {
                    if cells.len() > 4096 {
                        return Err("Residual paste supports at most 4096 cells".into());
                    }
                    for (cell_index, cell) in cells.iter().enumerate() {
                        draft.edit_cell(index, Some(cell_index), cell)?;
                    }
                }
                NativeDialogAction::Clear { family } => draft.reset(index, *family, false)?,
                NativeDialogAction::Restore { family } => draft.reset(index, *family, true)?,
                _ => unreachable!(),
            }
        }
        Ok(draft)
    }

    pub(super) fn publish_native_residual_group(
        &self,
        old: &SpectralSpecimen,
        dialog: &DialogDraft,
        allow_gains: bool,
    ) -> Result<(Session, Vec<String>), String> {
        if !dialog.source_changed() && !dialog.residual_changed() {
            return Ok((self.clone(), vec![]));
        }
        let mut setup = self.clone();
        if dialog.source_changed() {
            let mut prepared = self.prepare_native_sources(
                old,
                old.config.clone(),
                &dialog.source_actions,
                allow_gains,
            )?;
            prepared
                .config
                .native_projection
                .as_mut()
                .unwrap()
                .owner_residual = Some(dialog.matrix.clone());
            let registry = prepared
                .config
                .native_projection
                .as_ref()
                .unwrap()
                .rebuild
                .as_ref()
                .unwrap()
                .source_registry
                .as_ref()
                .unwrap();
            for row in registry.controls.iter().filter(|row| row.selected) {
                let columns = prepared
                    .residuals
                    .get_mut(&row.sample_id)
                    .ok_or("Native control residual state is missing")?;
                for source in &row.sources {
                    columns.insert(
                        source.clone(),
                        dialog
                            .matrix
                            .source_names
                            .iter()
                            .map(|receiver| {
                                (receiver.clone(), dialog.matrix.value(source, receiver))
                            })
                            .collect(),
                    );
                }
            }
            if let Some(profile) = crate::native_af::profile(&prepared.config) {
                for row in &profile.unstained_controls {
                    let columns = prepared.residuals.entry(row.sample_id.clone()).or_default();
                    for source in &row.af_sources {
                        columns.insert(
                            source.clone(),
                            dialog
                                .matrix
                                .source_names
                                .iter()
                                .map(|receiver| {
                                    (receiver.clone(), dialog.matrix.value(source, receiver))
                                })
                                .collect(),
                        );
                    }
                }
            }
            let removed = prepared.removed;
            let mut payload = serde_json::to_value(prepared.config).map_err(|e| e.to_string())?;
            payload["id"] = json!(old.id);
            // Retain native source/domain publication decisions for manual
            // controls. The whole dialog draft is authoritative owner state,
            // while the dispatcher preserves unmarked manual accepted domains.
            setup.apply_rebuilt_native_source_dialog(payload, &prepared.residuals)?;
            crate::spectral_library_removal::cleanup_native_plots(
                &mut setup, self, &old.id, &removed,
            )?;
            return Ok((setup, removed));
        }
        let removed = vec![];
        let mut groups = setup.spectral_specimens.clone();
        let group = groups.iter_mut().find(|g| g.id == old.id).unwrap();
        group
            .config
            .native_projection
            .as_mut()
            .unwrap()
            .owner_residual = Some(dialog.matrix.clone());
        let mut states: Vec<_> = setup
            .samples
            .iter()
            .map(CompensationSnapshot::from_sample)
            .collect();
        let registry = control::registry(group)?;
        for row in registry.controls.iter().filter(|r| r.selected) {
            let state = states
                .iter_mut()
                .find(|s| s.sample_id == row.sample_id)
                .ok_or("Native control state is missing")?;
            control::write_local(
                state
                    .spectral
                    .as_mut()
                    .ok_or("Native local model is missing")?,
                &row.sources,
                &dialog.matrix,
            );
        }
        if let Some(profile) = crate::native_af::profile(&group.config) {
            for row in &profile.unstained_controls {
                if let Some(local) = states
                    .iter_mut()
                    .find(|s| s.sample_id == row.sample_id)
                    .and_then(|s| s.spectral.as_mut())
                {
                    control::write_local(local, &row.af_sources, &dialog.matrix);
                }
            }
        }
        for member in &group.config.members {
            if member.assembly != MemberAssembly::Aggregate {
                continue;
            }
            let index = states
                .iter()
                .position(|s| s.sample_id == member.sample_id)
                .unwrap();
            let model = setup.build_specimen_model(group, member, &states)?;
            states[index] = setup.residual_only_snapshot(group, member, &states, model)?;
        }
        setup.finish_native_parameter_apply(&mut states, &groups, &old.id)?;
        let changes: Vec<_> = states
            .into_iter()
            .zip(&self.samples)
            .filter_map(|(state, sample)| {
                (state != CompensationSnapshot::from_sample(sample)).then_some(state)
            })
            .collect();
        let mut committed = self.clone();
        committed.apply_native_dialog_metadata(&changes, &groups)?;

        Ok((committed, removed))
    }
}
