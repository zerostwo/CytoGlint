//! The specimen owns its global reference selection. A member's private model
//! is not the aggregate. Draft matrices remain local until one atomic Apply.
use crate::{
    compensation_session::CompensationSnapshot,
    session::Session,
    spectral_specimen::{SourceRole, SourceSelection, SpectralSpecimen, UnstainedOwner},
};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Operation {
    Select {
        source_name: String,
        selection: SourceSelection,
        #[serde(default)]
        paired_selection: Option<SourceSelection>,
    },
    Residual {
        source_names: Vec<String>,
        matrix: Vec<Vec<f64>>,
    },
    Clear {
        family: Family,
    },
    Restore {
        family: Family,
    },
}
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Family {
    Height,
    Area,
    Other,
}
impl Family {
    fn contains(&self, name: &str) -> bool {
        match self {
            Self::Height => name.ends_with("-H"),
            Self::Area => name.ends_with("-A"),
            Self::Other => !name.ends_with("-H") && !name.ends_with("-A"),
        }
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    specimen_id: String,
    base: String,
    operations: Vec<Operation>,
}

fn remap_matrix(old_names: &[String], matrix: &[Vec<f64>], names: &[String]) -> Vec<Vec<f64>> {
    let indices: Vec<_> = names
        .iter()
        .map(|n| old_names.iter().position(|old| old == n))
        .collect();
    indices
        .iter()
        .enumerate()
        .map(|(i, a)| {
            indices
                .iter()
                .enumerate()
                .map(|(j, b)| a.zip(*b).map_or(f64::from(i == j), |(a, b)| matrix[a][b]))
                .collect()
        })
        .collect()
}

fn source_is_full(session: &Session, group: &SpectralSpecimen, name: &str) -> bool {
    if group
        .config
        .native_projection
        .as_ref()
        .and_then(|n| n.owner_residual.as_ref())
        .is_some_and(|r| r.full_matrix)
    {
        return true;
    }
    group
        .config
        .sources
        .iter()
        .find(|s| s.source_name == name)
        .is_some_and(|source| {
            if let SourceSelection::Control { sample_id } = &source.selection {
                session
                    .samples
                    .iter()
                    .find(|s| &s.id == sample_id)
                    .and_then(|s| s.spectral_control.as_ref())
                    .and_then(|c| c.source_model.as_ref())
                    .is_some_and(|m| m.residual_full_matrix)
            } else {
                (matches!(source.selection, SourceSelection::OwnerBaseline)
                    || group
                        .config
                        .native_projection
                        .as_ref()
                        .is_some_and(|native| {
                            native.uses_saved_library(&source.selection, name, false)
                        }))
                    && group
                        .config
                        .saved_baseline
                        .as_ref()
                        .is_some_and(|s| s.model.residual_full_matrix)
            }
        })
}

fn validate_matrix(
    session: &Session,
    group: &SpectralSpecimen,
    names: &[String],
    matrix: &[Vec<f64>],
) -> Result<(), String> {
    let n = names.len();
    if matrix.len() != n || matrix.iter().any(|r| r.len() != n) {
        return Err("Aggregate residual axes do not match the draft".into());
    }
    let full_columns: Vec<_> = names
        .iter()
        .map(|name| source_is_full(session, group, name))
        .collect();
    for (i, row) in matrix.iter().enumerate() {
        for (j, value) in row.iter().enumerate() {
            if !value.is_finite()
                || (!full_columns[j] && i == j && *value != 1.)
                || (!full_columns[j]
                    && group.config.paired
                    && names[i][names[i].len() - 2..] != names[j][names[j].len() - 2..]
                    && *value != 0.)
            {
                return Err("Aggregate residual values require finite coefficients, unit diagonal and isolated families".into());
            }
            let source = group
                .config
                .sources
                .iter()
                .find(|s| s.source_name == names[j])
                .unwrap();
            let saved_owner = matches!(source.selection, SourceSelection::OwnerBaseline)
                || group
                    .config
                    .native_projection
                    .as_ref()
                    .is_some_and(|native| {
                        native.uses_saved_library(&source.selection, &source.source_name, false)
                    });
            if saved_owner
                && group
                    .config
                    .native_projection
                    .as_ref()
                    .and_then(|n| n.owner_residual.as_ref())
                    .is_none()
            {
                let model = &group
                    .config
                    .saved_baseline
                    .as_ref()
                    .ok_or("Missing saved owner baseline")?
                    .model;
                let outputs = model
                    .source_channels
                    .as_ref()
                    .ok_or("Missing saved owner outputs")?;
                let col = outputs
                    .iter()
                    .position(|o| o.name == names[j])
                    .ok_or("Missing saved owner source")?;
                let expected = outputs.iter().position(|o| o.name == names[i]).map_or(
                    f64::from(i == j),
                    |row| {
                        model
                            .residual_matrix
                            .as_ref()
                            .map_or(f64::from(row == col), |r| r[row][col])
                    },
                );
                if *value != expected {
                    return Err("Saved owner residual columns are read-only; select a local control to edit an owned column".into());
                }
            }
            if !saved_owner
                && matches!(source.selection, SourceSelection::Library { .. })
                && *value
                    != group
                        .config
                        .native_projection
                        .as_ref()
                        .and_then(|n| n.owner_residual.as_ref())
                        .map_or(f64::from(i == j), |r| r.value(&names[j], &names[i]))
            {
                return Err("Library source residual columns are read-only".into());
            }
        }
    }
    if full_columns.iter().any(|v| *v) && n > 0 {
        crate::numerics::compensate(&vec![vec![]; n], matrix)?;
    } else if group.config.paired {
        for suffix in ["-H", "-A"] {
            let indices: Vec<_> = names
                .iter()
                .enumerate()
                .filter_map(|(i, name)| name.ends_with(suffix).then_some(i))
                .collect();
            if indices.is_empty() {
                continue;
            }
            let local: Vec<Vec<_>> = indices
                .iter()
                .map(|i| indices.iter().map(|j| matrix[*i][*j]).collect())
                .collect();
            crate::numerics::compensate(&vec![vec![]; indices.len()], &local)?;
        }
    } else if n > 0 {
        crate::numerics::compensate(&vec![vec![]; n], matrix)?;
    }
    Ok(())
}

impl Session {
    pub(crate) fn aggregate_draft_base(&self) -> String {
        // No event arrays, working caches or undo stacks. Original arrays are
        // immutable in the session; scientific source/setup state is guarded.
        // An opaque string survives JS parse/stringify without converting JSON
        // floating 1.0 into integer 1 (Value equality distinguishes those).
        json!({"specimens":self.spectral_specimens,
            "samples":self.samples.iter().map(|s| json!({
                "state":CompensationSnapshot::from_sample(s),
                "channels":s.base_data().channels,"events":s.original.events(),
                "import_basis":s.fcs_import_basis,
                "gates":s.gates
            })).collect::<Vec<_>>()})
        .to_string()
    }

    pub(crate) fn aggregate_spectral_draft(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        let current_base = self.aggregate_draft_base();
        let request = if command == "open_specimen_spectral_draft" {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Open {
                id: String,
            }
            let open: Open = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            Request {
                specimen_id: open.id,
                base: current_base.clone(),
                operations: vec![],
            }
        } else {
            serde_json::from_value::<Request>(payload).map_err(|e| e.to_string())?
        };
        let apply = command == "apply_specimen_spectral_draft";
        if request.base != current_base {
            return Err("Aggregate spectral draft is stale; reopen the editor".into());
        }
        if request.operations.len() > 512 || (apply && request.operations.is_empty()) {
            return Err("Aggregate spectral Apply requires one to 512 operations".into());
        }
        let mut groups = self.spectral_specimens.clone();
        let position = groups
            .iter()
            .position(|g| g.id == request.specimen_id)
            .ok_or("Spectral specimen does not exist")?;
        let baseline: Vec<_> = self
            .samples
            .iter()
            .map(CompensationSnapshot::from_sample)
            .collect();
        let (mut names, mut matrix, _) = self.specimen_residual_snapshot(&groups[position])?;
        let mut restore_names = names.clone();
        let mut restore_matrix = matrix.clone();
        for operation in request.operations {
            match operation {
                Operation::Select {
                    source_name,
                    selection,
                    paired_selection,
                } => {
                    let group = &mut groups[position];
                    if !group
                        .config
                        .sources
                        .iter()
                        .any(|s| s.source_name == source_name)
                    {
                        return Err("Aggregate reference source does not exist".into());
                    }
                    let paired = group.config.paired;
                    if paired_selection.is_some()
                        && (!paired
                            || !matches!(selection, SourceSelection::Library { .. })
                            || !matches!(paired_selection, Some(SourceSelection::Library { .. }))
                            || !group.config.sources.iter().any(|s| {
                                s.source_name != source_name
                                    && s.source_name
                                        .strip_suffix("-H")
                                        .or_else(|| s.source_name.strip_suffix("-A"))
                                        == source_name
                                            .strip_suffix("-H")
                                            .or_else(|| source_name.strip_suffix("-A"))
                            }))
                    {
                        return Err(
                            "Paired library selection requires two matching family sources".into(),
                        );
                    }
                    let mut switched = vec![];
                    for source in &mut group.config.sources {
                        let matches = source.source_name == source_name
                            || (paired
                                && source
                                    .source_name
                                    .strip_suffix("-H")
                                    .or_else(|| source.source_name.strip_suffix("-A"))
                                    == source_name
                                        .strip_suffix("-H")
                                        .or_else(|| source_name.strip_suffix("-A")));
                        let chosen = if source.source_name == source_name {
                            &selection
                        } else {
                            paired_selection.as_ref().unwrap_or(&selection)
                        };
                        if !matches || &source.selection == chosen {
                            continue;
                        }
                        switched.push(source.source_name.clone());
                        if let Some(native) = &mut group.config.native_projection {
                            native.saved_library_sources.remove(&source.source_name);
                            if let Some(owner) = &mut native.owner_residual {
                                if let Some(j) = owner
                                    .source_names
                                    .iter()
                                    .position(|n| n == &source.source_name)
                                {
                                    for (i, row) in owner.matrix.iter_mut().enumerate() {
                                        row[j] = f64::from(i == j);
                                    }
                                }
                            }
                        }
                        source.selection = chosen.clone();
                        if source.role == SourceRole::Af {
                            let new_owner = match chosen {
                                SourceSelection::OwnerBaseline => return Err("Saved owner AF selection requires explicit unstained ownership".into()),
                                SourceSelection::Control { sample_id } => UnstainedOwner::Sample {
                                    sample_id: sample_id.clone(),
                                },
                                SourceSelection::Library { setup_id } => UnstainedOwner::Library {
                                    setup_id: setup_id.clone(),
                                },
                            };
                            let old = source.unstained_owner.replace(new_owner.clone());
                            if old.as_ref() != Some(&new_owner) {
                                for member in &mut group.config.members {
                                    if member.active_unstained_owner == old {
                                        member.active_unstained_owner = Some(new_owner.clone());
                                    }
                                }
                            }
                        }
                    }
                    self.validate_spectral_specimens(&groups, &baseline)?;
                    let (new_names, incoming, _) =
                        self.specimen_residual_snapshot(&groups[position])?;
                    let mut next = remap_matrix(&names, &matrix, &new_names);
                    if !switched.is_empty() {
                        match &selection {
                            SourceSelection::Control { sample_id } => {
                                // A donor selection rebases Restore as well as
                                // the draft. Read persisted donor-owned columns,
                                // never the donor's earlier unaccepted edits.
                                restore_matrix =
                                    remap_matrix(&restore_names, &restore_matrix, &new_names);
                                restore_names = new_names.clone();
                                let group = &groups[position];
                                let member = group
                                    .config
                                    .members
                                    .iter()
                                    .find(|m| &m.sample_id == sample_id)
                                    .ok_or("Selected control is not a specimen member")?;
                                let donor = self
                                    .samples
                                    .iter()
                                    .find(|s| &s.id == sample_id)
                                    .and_then(|s| s.spectral_control.as_ref())
                                    .ok_or(
                                        "Spectral donor has no independent local source state",
                                    )?;
                                for (j, source) in new_names.iter().enumerate() {
                                    // Multi-owned donors are an extension. Keep
                                    // globally selected library columns protected.
                                    if !member.own_sources.contains(source)
                                        || group.config.sources.iter().any(|s| {
                                            &s.source_name == source
                                                && matches!(
                                                    s.selection,
                                                    SourceSelection::Library { .. }
                                                )
                                        })
                                    {
                                        continue;
                                    }
                                    for (i, target) in new_names.iter().enumerate() {
                                        let value = if group.config.paired
                                            && !donor
                                                .source_model
                                                .as_ref()
                                                .is_some_and(|m| m.residual_full_matrix)
                                            && target[target.len() - 2..]
                                                != source[source.len() - 2..]
                                        {
                                            0.
                                        } else {
                                            let value = donor
                                                .residual_columns
                                                .get(source)
                                                .and_then(|c| c.get(target))
                                                .copied();
                                            if group.config.residual_sparse_publication {
                                                crate::spectral_specimen::published_residual(
                                                    value,
                                                    i == j,
                                                )
                                            } else {
                                                value.unwrap_or(f64::from(i == j))
                                            }
                                        };
                                        next[i][j] = value;
                                        restore_matrix[i][j] = value;
                                    }
                                }
                            }
                            SourceSelection::Library { .. } | SourceSelection::OwnerBaseline => {
                                // Library or owner baseline selection resets working columns only;
                                // baseline domain and coefficients stay intact.
                                for (j, source) in new_names.iter().enumerate() {
                                    if switched.contains(source) {
                                        for (i, row) in next.iter_mut().enumerate() {
                                            row[j] = incoming[i][j];
                                        }
                                    }
                                }
                            }
                        }
                    }
                    names = new_names;
                    matrix = next;
                }
                Operation::Residual {
                    source_names,
                    matrix: proposed,
                } => {
                    if source_names != names {
                        return Err("Aggregate residual axes do not match the draft".into());
                    }
                    validate_matrix(self, &groups[position], &names, &proposed)?;
                    matrix = proposed;
                }
                Operation::Clear { family } => {
                    if !names.iter().any(|n| family.contains(n)) {
                        return Err("No aggregate residual sources in the selected family".into());
                    }
                    for (j, _) in names.iter().enumerate().filter(|(_, n)| family.contains(n)) {
                        for (i, row) in matrix.iter_mut().enumerate() {
                            row[j] = f64::from(i == j);
                        }
                    }
                    if let Some(owner) = groups[position]
                        .config
                        .native_projection
                        .as_mut()
                        .and_then(|n| n.owner_residual.as_mut())
                    {
                        for (j, name) in owner.source_names.iter().enumerate() {
                            if family.contains(name) {
                                for (i, row) in owner.matrix.iter_mut().enumerate() {
                                    row[j] = f64::from(i == j);
                                }
                            }
                        }
                    }
                }
                Operation::Restore { family } => {
                    let group = &groups[position];
                    let eligible: Vec<_> = names
                        .iter()
                        .enumerate()
                        .filter(|(_, name)| {
                            family.contains(name)
                                && group.config.sources.iter().any(|s| {
                                    &s.source_name == *name
                                        && matches!(s.selection, SourceSelection::Control { .. })
                                })
                        })
                        .map(|(j, _)| j)
                        .collect();
                    if eligible.is_empty() {
                        return Err("No restorable residual sources in the selected family".into());
                    }
                    let restored = remap_matrix(&restore_names, &restore_matrix, &names);
                    for j in eligible {
                        for (i, row) in matrix.iter_mut().enumerate() {
                            row[j] = restored[i][j];
                        }
                    }
                }
            }
            validate_matrix(self, &groups[position], &names, &matrix)?;
        }
        if let Some(native) = &mut groups[position].config.native_projection {
            if let Some(owner) = &mut native.owner_residual {
                owner.source_names = names.clone();
                owner.matrix = matrix.clone();
            }
        }
        let group = &groups[position];
        let mut staged = baseline.clone();
        let mut contributions = vec![];
        for member in &group.config.members {
            let selected = group.config.native_projection.as_ref().and_then(|n| n.rebuild.as_ref())
                .and_then(|r| r.source_registry.as_ref()).map_or_else(
                    || group.config.sources.iter().any(|s| matches!(&s.selection, SourceSelection::Control { sample_id } if sample_id == &member.sample_id)),
                    |r| r.controls.iter().any(|c| c.selected && c.sample_id == member.sample_id));
            let unstained =
                group.config.sources.iter().any(|s| {
                    s.role == SourceRole::Af && member.own_sources.contains(&s.source_name)
                });
            if selected || unstained {
                for name in &member.own_sources {
                    if let Some(j) = names.iter().position(|n| n == name) {
                        let full = group
                            .config
                            .native_projection
                            .as_ref()
                            .and_then(|n| n.owner_residual.as_ref())
                            .is_some_and(|r| r.full_matrix)
                            || group
                                .config
                                .sources
                                .iter()
                                .find(|source| &source.source_name == name)
                                .is_some_and(|source| {
                                    if let SourceSelection::Control { sample_id } =
                                        &source.selection
                                    {
                                        baseline
                                            .iter()
                                            .find(|snapshot| &snapshot.sample_id == sample_id)
                                            .and_then(|snapshot| snapshot.spectral.as_ref())
                                            .and_then(|control| control.source_model.as_ref())
                                            .is_some_and(|model| model.residual_full_matrix)
                                    } else {
                                        false
                                    }
                                });
                        contributions.push((&member.sample_id, j, name, full));
                    }
                }
            }
        }
        // NovoExpress projects the full aggregate onto every owned column of
        // each selected control, plus unstained controls. A multi-owned control
        // may therefore receive a column selected from a different donor/library.
        for (sample_id, j, name, full) in contributions {
            let control = staged
                .iter_mut()
                .find(|s| &s.sample_id == sample_id)
                .and_then(|s| s.spectral.as_mut())
                .ok_or("Spectral donor has no independent local source state")?;
            // Applying an aggregate selection can project a full-profile
            // contribution onto another owner of that same source. Preserve its
            // profile with the coefficients; validation still requires explicit
            // spectral bases and rejects any incompatible local model.
            if full {
                if let Some(model) = &mut control.source_model {
                    model.residual_full_matrix = true;
                }
            }
            if names.iter().enumerate().all(|(i, target)| {
                control
                    .residual_columns
                    .get(name)
                    .and_then(|c| c.get(target))
                    .copied()
                    .unwrap_or(f64::from(i == j))
                    == matrix[i][j]
            }) {
                continue;
            }
            let column = control.residual_columns.entry(name.clone()).or_default();
            for (i, target) in names.iter().enumerate() {
                column.insert(target.clone(), matrix[i][j]);
            }
            if let Some(model) = &mut control.source_model {
                let axes: Vec<_> = model
                    .source_channels
                    .as_ref()
                    .unwrap()
                    .iter()
                    .map(|c| c.name.clone())
                    .collect();
                if let Some(c) = axes.iter().position(|n| n == name) {
                    let r = model.residual_matrix.get_or_insert_with(|| {
                        (0..axes.len())
                            .map(|a| (0..axes.len()).map(|b| f64::from(a == b)).collect())
                            .collect()
                    });
                    for (a, target) in axes.iter().enumerate() {
                        if let Some(i) = names.iter().position(|n| n == target) {
                            r[a][c] = matrix[i][j];
                        }
                    }
                }
            }
        }
        let initial = staged
            .into_iter()
            .zip(&baseline)
            .filter_map(|(new, old)| (new != *old).then_some(new))
            .collect();
        let changes =
            self.reconcile_auto_candidates_for_specimens(initial, &[], false, &groups, &[])?;
        let members: Vec<_> = group.config.members.iter().map(|m| {
            let state = changes.iter().chain(&baseline).find(|s| s.sample_id == m.sample_id).unwrap();
            let control = state.spectral.as_ref().unwrap();
            json!({"sample_id":m.sample_id,"auto_update":m.auto_update,"needs_update":control.needs_update,"model":state.model,"pending_model":control.pending_model,"error":control.error,"empty_result":control.empty_result})
        }).collect();
        for m in &members {
            if !m["empty_result"].as_bool().unwrap_or(false) && !m["error"].is_null() {
                return Err(m["error"]
                    .as_str()
                    .unwrap_or("Spectral specimen assembly is invalid")
                    .into());
            }
        }
        if apply {
            self.apply_compensation_metadata(
                &changes,
                true,
                &groups,
                &self.spectral_library.clone(),
            )?;
            self.view()
        } else {
            let editable: Vec<_> = group
                .config
                .sources
                .iter()
                .filter(|s| {
                    matches!(s.selection, SourceSelection::Control { .. })
                        && names.contains(&s.source_name)
                })
                .map(|s| &s.source_name)
                .collect();
            let (_, _, residual_full_matrix) = self.specimen_residual_snapshot(group)?;
            let full_residual_sources: Vec<_> = names
                .iter()
                .filter(|name| source_is_full(self, group, name))
                .collect();
            Ok(
                json!({"residual_full_matrix":residual_full_matrix,"full_residual_sources":full_residual_sources,"specimen_id":request.specimen_id,"base":current_base,"config":group.config,"source_names":names,"matrix":matrix,"editable_sources":editable,"restore_sources":editable,"members":members}),
            )
        }
    }
}
