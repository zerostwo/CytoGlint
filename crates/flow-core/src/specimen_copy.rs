//! Explicit specimen-owned copy sources. A member's accepted aggregate or
//! private source override is never a substitute for a specimen contribution.
use crate::{
    compensation::CompensationState,
    compensation_session::CompensationSnapshot,
    experiment_hierarchy::ControlBinding,
    session::{Sample, Session},
    sharing,
    spectral_choices::Material,
    spectral_specimen::{SourceRole, SourceSelection, SpectralSpecimen, UnstainedOwner},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

type ResidualSnapshot = (Vec<String>, Vec<Vec<f64>>, bool);

struct Palette {
    owners: BTreeMap<String, UnstainedOwner>,
    af: BTreeMap<String, BTreeSet<String>>,
    dyes: BTreeSet<String>,
}

impl Session {
    fn freeze_copy_palette(
        &self,
        group: &SpectralSpecimen,
        owner: Option<&UnstainedOwner>,
        disabled: &[String],
        model: &CompensationState,
    ) -> Result<crate::copy_palette::CompensationPalette, String> {
        use crate::copy_palette::{
            CompensationPalette, PaletteOrigin, PaletteOriginKind, PaletteOwner,
        };
        let palette = self.copy_palette(group)?;
        let mut result = CompensationPalette {
            revision: 1,
            origin: PaletteOrigin {
                kind: PaletteOriginKind::SpectralSpecimen,
                id: group.id.clone(),
                name: group.config.name.clone(),
            },
            owners: palette
                .af
                .into_iter()
                .map(|(name, af)| PaletteOwner {
                    name,
                    af: af.into_iter().collect(),
                })
                .collect(),
            dyes: palette.dyes.into_iter().collect(),
            active_owner: owner.map(|o| self.copy_owner_name(group, o)).transpose()?,
            disabled_sources: disabled.to_vec(),
            available_sources: vec![],
            frozen: None,
        };
        result.set_available(model);
        result.validate(Some(model))?;
        Ok(result)
    }

    pub(crate) fn sample_copy_palette(
        &self,
        sample: &Sample,
    ) -> Result<Option<crate::copy_palette::CompensationPalette>, String> {
        if let Some(palette) = &sample.compensation_palette {
            return Ok(Some(palette.clone()));
        }
        if sample
            .spectral_control
            .as_ref()
            .is_some_and(|c| c.needs_update)
        {
            // Current declarations may already describe a different selection
            // even when its output names happen to match the accepted model.
            return Ok(None);
        }
        let Some(model) = sample
            .compensation_state
            .as_ref()
            .filter(|m| m.method != "compensation")
        else {
            return Ok(None);
        };
        let Some((group, member)) = self.specimen_member(&self.spectral_specimens, &sample.id)
        else {
            return Ok(None);
        };
        let owner = group.config.resolved_owner(member)?;
        // An unsynchronized member can hold an older model inconsistent with
        // current declarations. Do not invent its missing accepted palette.
        let palette =
            self.freeze_copy_palette(group, owner.as_ref(), &member.disabled_sources, model);
        let Some(mut palette) = palette.ok() else {
            return Ok(None);
        };
        let candidates: Vec<_> = self
            .samples
            .iter()
            .map(CompensationSnapshot::from_sample)
            .collect();
        let mut frozen =
            self.capture_frozen_references(group, sample, Some(member), &candidates, &palette)?;
        if frozen.align_accepted_outputs(model).is_err() {
            // Missing accepted identities cannot be recovered from a current
            // setup. Preserve the accepted-number copy without inventing them.
            return Ok(Some(palette));
        }
        if let Some(full) = sample.native_residual_state() {
            frozen.overlay_native_residual(full);
        } else {
            frozen.overlay_residual(model)?;
        }
        palette.frozen = Some(frozen);
        if palette.validate(Some(model)).is_err() {
            // An ordinary recipient may still hold a valid accepted model
            // while its former donors have pending or changed references.
            // Copy those accepted numbers without inventing their missing
            // numerical setup history from the current donor declarations.
            palette.frozen = None;
        }
        Ok(Some(palette))
    }
    fn aggregate_source_available(
        &self,
        group: &SpectralSpecimen,
        source: &crate::spectral_specimen::SpecimenSource,
    ) -> bool {
        match &source.selection {
            SourceSelection::OwnerBaseline => group
                .config
                .saved_baseline
                .as_ref()
                .and_then(|s| s.model.source_channels.as_ref())
                .is_some_and(|names| names.iter().any(|n| n.name == source.source_name)),
            SourceSelection::Library { setup_id } => group
                .config
                .local_library
                .iter()
                .find(|l| &l.setup_id == setup_id)
                .is_some_and(|l| {
                    l.entry
                        .spectra
                        .iter()
                        .any(|s| s.source.name == source.source_name)
                }),
            SourceSelection::Control { sample_id } => self
                .samples
                .iter()
                .find(|s| &s.id == sample_id)
                .and_then(|s| s.spectral_control.as_ref())
                .and_then(|c| c.source_model.as_ref())
                .and_then(|m| m.source_channels.as_ref())
                .is_some_and(|channels| channels.iter().any(|c| c.name == source.source_name)),
        }
    }
    fn specimen_copy_error(&self, group: &SpectralSpecimen) -> Option<String> {
        if !group
            .config
            .sources
            .iter()
            .any(|s| self.aggregate_source_available(group, s))
        {
            return Some("Spectral aggregate has no available source columns".into());
        }
        let physical: Vec<_> = self.experiment_hierarchy.iter().flat_map(|h| &h.nodes)
            .filter(|node| matches!(&node.control, Some(ControlBinding::Spectral {specimen_id}) if specimen_id==&group.id)).collect();
        if physical.iter().any(|node| node.sample_ids.is_empty()) {
            return Some("Control specimen has no samples to copy".into());
        }
        let controls: Vec<_> = self
            .samples
            .iter()
            .filter(|s| {
                group
                    .config
                    .members
                    .iter()
                    .any(|m| m.sample_id == s.id && !m.own_sources.is_empty())
                    || physical.iter().any(|n| n.sample_ids.contains(&s.id))
            })
            .collect();
        Self::pending_copy_controls(&controls).map(str::to_string)
    }

    pub(crate) fn specimen_copy_sources(&self) -> Vec<Value> {
        let mut sources = Vec::new();
        for node in &self.resolved_experiment_hierarchy().nodes {
            let Some(ControlBinding::Ordinary { source_id }) = &node.control else {
                continue;
            };
            let error = self
                .samples
                .iter()
                .find(|s| &s.id == source_id)
                .map_or(Some("Compensation authority does not exist"), |s| {
                    self.compensation_copy_error(s)
                });
            sources.push(json!({"kind":"ordinary_specimen","id":node.id,"name":node.name,"method":"compensation","can_copy":error.is_none(),"copy_error":error}));
        }
        for group in &self.spectral_specimens {
            let error = self.specimen_copy_error(group);
            sources.push(json!({"kind":"spectral_specimen","id":group.id,"name":group.config.name,"method":group.config.solver.method,"can_copy":error.is_none(),"copy_error":error}));
        }
        sources
    }

    pub(crate) fn copy_owner_name(
        &self,
        group: &SpectralSpecimen,
        owner: &UnstainedOwner,
    ) -> Result<String, String> {
        match owner {
            UnstainedOwner::Sample { sample_id } => self
                .samples
                .iter()
                .find(|s| &s.id == sample_id)
                .map(|s| s.original.name.clone())
                .ok_or_else(|| "Copy background sample does not exist".into()),
            UnstainedOwner::Library { setup_id } => group
                .config
                .local_library
                .iter()
                .find(|l| &l.setup_id == setup_id)
                .map(|l| l.entry.title.clone())
                .ok_or_else(|| "Copy background library does not exist".into()),
        }
    }

    fn copy_palette(&self, group: &SpectralSpecimen) -> Result<Palette, String> {
        let mut owners = BTreeMap::new();
        let mut af = BTreeMap::new();
        let mut dyes = BTreeSet::new();
        let declared = group
            .config
            .backgrounds
            .iter()
            .map(|b| UnstainedOwner::Sample {
                sample_id: b.sample_id.clone(),
            })
            .chain(
                group
                    .config
                    .local_library
                    .iter()
                    .filter(|l| l.entry.role == "unstained")
                    .map(|l| UnstainedOwner::Library {
                        setup_id: l.setup_id.clone(),
                    }),
            )
            .chain(
                group
                    .config
                    .sources
                    .iter()
                    .filter_map(|s| s.unstained_owner.clone()),
            );
        for owner in declared {
            let name = self.copy_owner_name(group, &owner)?;
            if owners
                .insert(name.clone(), owner.clone())
                .is_some_and(|old| old != owner)
            {
                return Err("Specimen copy requires unique unstained source names".into());
            }
            af.entry(name).or_insert_with(BTreeSet::new);
        }
        for source in &group.config.sources {
            if source.role == SourceRole::Dye {
                dyes.insert(source.source_name.clone());
            } else if let Some(owner) = &source.unstained_owner {
                af.get_mut(&self.copy_owner_name(group, owner)?)
                    .unwrap()
                    .insert(source.source_name.clone());
            }
        }
        Ok(Palette { owners, af, dyes })
    }

    fn copy_owner_defaults(&self, group: &SpectralSpecimen) -> Option<UnstainedOwner> {
        for material in [Material::Cells, Material::Beads] {
            if let Some(bg) = group
                .config
                .backgrounds
                .iter()
                .find(|b| group.config.control_materials.get(&b.sample_id) == Some(&material))
            {
                return Some(UnstainedOwner::Sample {
                    sample_id: bg.sample_id.clone(),
                });
            }
            // AF owners can exist without an explicitly subtractive background.
            if let Some(owner)=group.config.sources.iter().filter_map(|s| s.unstained_owner.as_ref()).find(|owner| {
                matches!(owner,UnstainedOwner::Sample {sample_id} if group.config.control_materials.get(sample_id)==Some(&material))
            }) { return Some(owner.clone()); }
            let label = if material == Material::Cells {
                "cells"
            } else {
                "beads"
            };
            if let Some(lib) = group
                .config
                .local_library
                .iter()
                .find(|l| l.entry.role == "unstained" && l.entry.material == label)
            {
                return Some(UnstainedOwner::Library {
                    setup_id: lib.setup_id.clone(),
                });
            }
        }
        None
    }

    fn specimen_copy_selection(
        &self,
        group: &SpectralSpecimen,
        target: &Sample,
    ) -> Result<(Option<UnstainedOwner>, Vec<String>), String> {
        let source = self.copy_palette(group)?;
        if let Some((prior, member)) = self.specimen_member(&self.spectral_specimens, &target.id) {
            let target_palette = self.copy_palette(prior)?;
            if source.af == target_palette.af && source.dyes == target_palette.dyes {
                let owner = prior
                    .config
                    .resolved_owner(member)?
                    .map(|owner| self.copy_owner_name(prior, &owner))
                    .transpose()?;
                return Ok((
                    owner.and_then(|name| source.owners.get(&name).cloned()),
                    member.disabled_sources.clone(),
                ));
            }
        }
        if let Some(target_palette) = &target.compensation_palette {
            if source.af == target_palette.owner_map()
                && source.dyes == target_palette.dyes.iter().cloned().collect()
            {
                return Ok((
                    target_palette
                        .active_owner
                        .as_ref()
                        .and_then(|name| source.owners.get(name).cloned()),
                    target_palette.disabled_sources.clone(),
                ));
            }
        }
        Ok((self.copy_owner_defaults(group), vec![]))
    }

    fn specimen_residual_copy(
        &self,
        group: &SpectralSpecimen,
        target: &Sample,
    ) -> Result<CompensationState, String> {
        let mut model = target
            .compensation_state
            .clone()
            .filter(|m| m.method != "compensation")
            .ok_or("Residual copy requires a spectral target model")?;
        let (names, matrix, full) = self.specimen_residual_snapshot(group)?;
        let target_names: Vec<_> = model
            .source_channels
            .as_ref()
            .ok_or("Spectral target has no output identities")?
            .iter()
            .map(|s| s.name.as_str())
            .collect();
        model.residual_full_matrix = full;
        model.residual_matrix = sharing::remap_residual(
            Some(&matrix),
            &names.iter().map(String::as_str).collect::<Vec<_>>(),
            &target_names,
        )?;
        model.validate(target.original.channels.len())?;
        Ok(model)
    }

    pub(crate) fn specimen_residual_snapshot(
        &self,
        group: &SpectralSpecimen,
    ) -> Result<ResidualSnapshot, String> {
        let sources: Vec<_> = group
            .config
            .sources
            .iter()
            .filter(|s| self.aggregate_source_available(group, s))
            .collect();
        let names: Vec<_> = sources.iter().map(|s| s.source_name.as_str()).collect();
        if let Some(owner) = group
            .config
            .native_projection
            .as_ref()
            .and_then(|n| n.owner_residual.as_ref())
        {
            let indices: Vec<_> = names
                .iter()
                .map(|name| owner.source_names.iter().position(|n| n == name))
                .collect();
            let matrix = indices
                .iter()
                .enumerate()
                .map(|(i, row)| {
                    indices
                        .iter()
                        .enumerate()
                        .map(|(j, col)| {
                            row.zip(*col)
                                .map_or(f64::from(i == j), |(r, c)| owner.matrix[r][c])
                        })
                        .collect()
                })
                .collect();
            return Ok((
                names.into_iter().map(str::to_owned).collect(),
                matrix,
                owner.full_matrix,
            ));
        }
        let mut matrix = vec![vec![0.; names.len()]; names.len()];
        let mut full = false;
        for (j, source) in sources.iter().enumerate() {
            if matches!(source.selection, SourceSelection::OwnerBaseline)
                || group
                    .config
                    .native_projection
                    .as_ref()
                    .is_some_and(|native| {
                        native.uses_saved_library(&source.selection, &source.source_name, false)
                    })
            {
                let baseline = &group
                    .config
                    .saved_baseline
                    .as_ref()
                    .ok_or("Missing saved owner baseline")?
                    .model;
                let outputs = baseline
                    .source_channels
                    .as_ref()
                    .ok_or("Missing saved owner outputs")?;
                let column = outputs
                    .iter()
                    .position(|s| s.name == source.source_name)
                    .ok_or("Missing saved owner source")?;
                full |= baseline.residual_full_matrix;
                for (i, name) in names.iter().enumerate() {
                    matrix[i][j] = outputs.iter().position(|s| &s.name == name).map_or(
                        f64::from(i == j),
                        |row| {
                            baseline
                                .residual_matrix
                                .as_ref()
                                .map_or(f64::from(row == column), |m| m[row][column])
                        },
                    );
                }
                continue;
            }
            let local = match &source.selection {
                SourceSelection::Library { .. } | SourceSelection::OwnerBaseline => None,
                SourceSelection::Control { sample_id } => Some(
                    self.samples
                        .iter()
                        .find(|s| &s.id == sample_id)
                        .and_then(|s| s.spectral_control.as_ref())
                        .ok_or("Spectral donor has no independent local source state")?,
                ),
            };
            let column_full = local
                .and_then(|c| c.source_model.as_ref())
                .is_some_and(|m| m.residual_full_matrix);
            full |= column_full;
            let column = local.and_then(|c| c.residual_columns.get(&source.source_name));
            for (i, name) in names.iter().enumerate() {
                matrix[i][j] = if group.config.paired
                    && !column_full
                    && crate::spectral_calibration::family_suffix(name)?
                        != crate::spectral_calibration::family_suffix(&source.source_name)?
                {
                    0.
                } else {
                    let value = column.and_then(|c| c.get(*name)).copied();
                    if group.config.residual_sparse_publication {
                        crate::spectral_specimen::published_residual(value, i == j)
                    } else {
                        value.unwrap_or(if i == j { 1. } else { 0. })
                    }
                };
            }
        }
        Ok((names.into_iter().map(str::to_owned).collect(), matrix, full))
    }

    pub(crate) fn copy_specimen_compensation(&mut self, payload: Value) -> Result<(), String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Request {
            source_kind: String,
            specimen_id: String,
            target_ids: Vec<String>,
            scope: String,
        }
        let request: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        sharing::validate_target_ids(&request.specimen_id, &request.target_ids)?;
        if request.source_kind == "ordinary_specimen" {
            let hierarchy = self.resolved_experiment_hierarchy();
            let node = hierarchy
                .nodes
                .iter()
                .find(|n| n.id == request.specimen_id)
                .ok_or("Control specimen does not exist")?;
            let Some(ControlBinding::Ordinary { source_id }) = &node.control else {
                return Err("Source is not an ordinary control specimen".into());
            };
            if node.sample_ids.is_empty() {
                return Err("Control specimen has no samples to copy".into());
            }
            return self.dispatch_compensation_sharing("share_compensation",json!({"source_id":source_id,"target_ids":request.target_ids,"mode":"copy","scope":request.scope}));
        }
        if request.source_kind != "spectral_specimen" {
            return Err("Unknown specimen copy source kind".into());
        }
        if !["all", "reference", "residual"].contains(&request.scope.as_str()) {
            return Err("Unknown compensation copy scope".into());
        }
        let group = self
            .spectral_specimens
            .iter()
            .find(|g| g.id == request.specimen_id)
            .ok_or("Spectral specimen does not exist")?;
        if let Some(error) = self.specimen_copy_error(group) {
            return Err(error);
        }
        let candidates: Vec<_> = self
            .samples
            .iter()
            .map(CompensationSnapshot::from_sample)
            .collect();
        let mut groups = self.spectral_specimens.clone();
        let mut changes = Vec::new();
        for id in &request.target_ids {
            let target = self
                .samples
                .iter()
                .find(|s| &s.id == id)
                .ok_or("Copy target sample does not exist")?;
            if let Some(error) = self.compensation_paste_error(target) {
                return Err(error.into());
            }
            // Assemble a disposable owner-frame snapshot before recipient
            // calibration. This is not an acquisition record or membership edit.
            let mut staging_group;
            let group = if request.scope != "residual" && group.config.native_projection.is_some() {
                staging_group = group.clone();
                let native = staging_group.config.native_projection.as_mut().unwrap();
                native
                    .recipients
                    .insert(target.id.clone(), native.common.clone());
                &staging_group
            } else {
                group
            };
            let (mut model, mut palette) = if request.scope == "residual" {
                (
                    self.specimen_residual_copy(group, target)?,
                    self.sample_copy_palette(target)?,
                )
            } else {
                let (owner, disabled) = self.specimen_copy_selection(group, target)?;
                let model = self
                    .build_specimen_copy_model(
                        group,
                        target,
                        owner.clone(),
                        &disabled,
                        &candidates,
                    )?
                    .ok_or("Spectral aggregate has no available source columns")?;
                let mut palette =
                    self.freeze_copy_palette(group, owner.as_ref(), &disabled, &model)?;
                let mut frozen =
                    self.capture_frozen_references(group, target, None, &candidates, &palette)?;
                frozen.overlay_residual(&model)?;
                palette.frozen = Some(frozen);
                (
                    sharing::copy_compensation(
                        &model,
                        target.base_data(),
                        target.compensation_state.as_ref(),
                        target.base_data(),
                        &request.scope,
                    )?,
                    Some(palette),
                )
            };
            if request.scope == "residual" {
                if let Some(frozen) = palette.as_mut().and_then(|p| p.frozen.as_mut()) {
                    let (names, matrix, full) = self.specimen_residual_snapshot(group)?;
                    frozen.residual_full_matrix = full;
                    frozen.residual_matrix = sharing::remap_residual(
                        Some(&matrix),
                        &names.iter().map(String::as_str).collect::<Vec<_>>(),
                        &frozen
                            .residual_names
                            .iter()
                            .map(String::as_str)
                            .collect::<Vec<_>>(),
                    )?
                    .unwrap();
                    frozen.write_residual(&mut model)?;
                }
            }
            if request.scope != "residual" {
                if let Some(p) = &mut palette {
                    if request.scope == "reference" {
                        if let Some(frozen) = &mut p.frozen {
                            frozen.inherit_residual(
                                target
                                    .compensation_palette
                                    .as_ref()
                                    .and_then(|p| p.frozen.as_ref()),
                                target.compensation_state.as_ref(),
                            )?;
                            frozen.write_residual(&mut model)?;
                        }
                    }
                    p.revision = target
                        .compensation_palette
                        .as_ref()
                        .map_or(0, |p| p.revision)
                        .checked_add(1)
                        .ok_or("Copied selection revision exhausted")?;
                }
            }
            let mut snapshot = CompensationSnapshot::from_sample(target);
            snapshot.model = Some(model);
            snapshot.palette = palette;
            if request.scope != "residual" {
                if let Some(context) = snapshot
                    .palette
                    .as_ref()
                    .and_then(|p| p.frozen.as_ref())
                    .and_then(|f| f.calibration_context.as_ref())
                    .filter(|c| c.target_verified && !c.qc_fallback)
                {
                    snapshot.acquisition_calibration = Some(context.recipient_basis.clone());
                }
            }
            snapshot.source_id = None;
            snapshot.legacy = false;
            self.detach_spectral_copy_recipient(&mut snapshot, &mut groups)?;
            if request.scope != "residual" && group.config.native_projection.is_some() {
                self.calibrate_native_copy(target, &mut snapshot)?;
            }
            self.stage_native_specimen_copy(group, target, &mut snapshot, &request.scope)?;
            Self::protect_copied_model(&mut snapshot, &request.scope);
            crate::reference_spectra_session::sync_reference_solver(&mut snapshot, target)?;
            changes.push(snapshot);
        }
        let changes =
            self.reconcile_auto_candidates_for_specimens(changes, &[], false, &groups, &[])?;
        self.apply_compensation_snapshots_with_specimens(&changes, true, &groups)
    }
}
