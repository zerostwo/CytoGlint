//! Transactional native library imports into an independent copied source master.
use crate::{
    compensation_session::CompensationSnapshot,
    copy_palette::{CompensationPalette, PaletteOwner},
    frozen_references::{
        FrozenBackground, FrozenBackgroundFamily, FrozenOption, FrozenReferenceSetup, FrozenSource,
    },
    model::Channel,
    native_copied_calibration::{
        self as calibration,
        inventory::{self, NativeSetupBinding, NativeSetupIdentity, NativeSetupRow},
        remove,
    },
    native_import_compatibility::{
        self as compatibility, CheckStatus, ImportCandidate, ImportOptions,
    },
    native_import_preparation::{prepare_reference, ImportPreparationTarget},
    native_library::{NativeLibraryRecord, NativeLibraryTransfer},
    native_owner_residual::NativeOwnerResidual,
    ncf_spectral::SavedReferenceSpectra,
    session::Session,
    spectral_specimen::{SourceRole, SourceSelection},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportedRecord {
    pub instance_id: String,
    pub record_json: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Batch {
    pub entries: Vec<ImportedRecord>,
    pub options: ImportOptions,
    pub confirm_gain_difference: bool,
    pub target_fingerprint: String,
}
fn parse_record(text: &str) -> Result<NativeLibraryRecord, String> {
    if text.len() > 16 * 1024 * 1024 {
        return Err("Native import record exceeds the archive size limit".into());
    }
    let record: serde_json::Value =
        serde_json::from_str(text).map_err(|e| format!("Invalid native archive JSON: {e}"))?;
    let mut archive = NativeLibraryTransfer::from_value(
        serde_json::json!({"format":"flowforge-native-reference-library","version":3,"entries":[record]}),
    )?;
    Ok(archive.entries.remove(0))
}
fn output_range(name: &str) -> f64 {
    if name.starts_with("Ref-L") {
        65536.0
    } else if name.starts_with("Weight") {
        5000.0
    } else if name.starts_with("Pressure") {
        200.0
    } else if name.contains("EventWidth") {
        500.0
    } else {
        16777216.0
    }
}
fn unique_name(seed: &str, occupied: &BTreeSet<String>) -> String {
    if !occupied.contains(seed) {
        return seed.into();
    }
    (1..)
        .map(|i| format!("{seed}({i})"))
        .find(|s| !occupied.contains(s))
        .unwrap()
}
/// Native owner suffixing deliberately strips only three characters, including
/// its historical multi-digit nesting behavior. Ordinary/AF suffixes use digits.
fn unique_owner(seed: &str, occupied: &BTreeSet<String>) -> String {
    let mut candidate = seed.to_owned();
    let mut count = 0;
    while occupied.contains(&candidate) {
        if candidate.len() >= 3
            && candidate.is_char_boundary(candidate.len() - 3)
            && &candidate[..candidate.len() - 3] == seed
        {
            candidate.truncate(candidate.len() - 3);
        }
        count += 1;
        candidate.push_str(&format!("({count})"));
    }
    candidate
}
fn rename_unstained(
    reference: &mut SavedReferenceSpectra,
    old: &str,
    new: &str,
    rows: &[NativeSetupRow],
) -> Result<(), String> {
    if let Some(kind) = reference.unstained_controls.remove(old) {
        reference.unstained_controls.insert(new.into(), kind);
    }
    if reference.active_unstained_owner.as_deref() == Some(old) {
        reference.active_unstained_owner = Some(new.into());
    }
    let mut occupied: BTreeSet<String> = rows
        .iter()
        .flat_map(|r| {
            (!r.is_unstained).then(|| r.dye.clone()).into_iter().chain(
                r.reference
                    .height
                    .iter()
                    .chain(&r.reference.area)
                    .flat_map(|p| &p.spectra)
                    .filter_map(|s| s.dye.clone()),
            )
        })
        .collect();
    let afs: Vec<String> = reference
        .height
        .iter()
        .chain(&reference.area)
        .flat_map(|p| &p.spectra)
        .filter(|s| s.auto_fluorescence == Some(true) && s.unstained_owner.as_deref() == Some(old))
        .filter_map(|s| s.dye.clone())
        .fold(Vec::new(), |mut names, name| {
            if !names.contains(&name) {
                names.push(name);
            }
            names
        });
    let mut names = std::collections::BTreeMap::new();
    for af in afs {
        let renamed = unique_name(&af, &occupied);
        occupied.insert(renamed.clone());
        names.insert(af, renamed);
    }
    for (pulse, suffix) in [(&mut reference.height, "H"), (&mut reference.area, "A")] {
        let Some(pulse) = pulse else { continue };
        for bg in &mut pulse.backgrounds {
            if bg.unstained_owner.as_deref() == Some(old) {
                bg.unstained_owner = Some(new.into());
                bg.name = Some(format!("Bg-{new}"));
                bg.parameter = Some(format!("Bg-{new}-{suffix}"));
            }
        }
        for spectrum in &mut pulse.spectra {
            if spectrum.unstained_owner.as_deref() == Some(old) {
                spectrum.unstained_owner = Some(new.into());
                if let Some(renamed) = spectrum.dye.as_ref().and_then(|d| names.get(d)) {
                    spectrum.dye = Some(renamed.clone());
                    spectrum.parameter = Some(format!("{renamed}-{suffix}"));
                }
            }
        }
    }
    Ok(())
}
fn append_row(
    setup: &mut FrozenReferenceSetup,
    palette: &mut CompensationPalette,
    rows: &mut Vec<NativeSetupRow>,
    entry: &ImportedRecord,
    record: NativeLibraryRecord,
    target: &ImportPreparationTarget,
    vacant: &mut Vec<String>,
) -> Result<(), String> {
    let identity = NativeSetupIdentity::ImportedLibrary {
        instance_id: entry.instance_id.clone(),
    };
    if entry.instance_id.trim().is_empty()
        || entry.instance_id.len() > 4096
        || rows.iter().any(|r| r.identity == identity)
    {
        return Err("Native import instance identity is invalid or duplicated".into());
    }
    let prepared = prepare_reference(&record.reference, target)?;
    let mut reference = prepared.reference;
    let old_dye = record.dye.clone();
    let dye = if record.is_unstained {
        unique_owner(&old_dye, &rows.iter().map(|r| r.dye.clone()).collect())
    } else {
        old_dye.clone()
    };
    if record.is_unstained {
        rename_unstained(&mut reference, &old_dye, &dye, rows)?;
    }
    let source_name = unique_name(
        &record.source_name,
        &rows.iter().map(|r| r.source_name.clone()).collect(),
    );
    let selected = record.is_unstained || !rows.iter().any(|r| r.dye == dye);
    let origin = SourceSelection::Library {
        setup_id: identity.key(),
    };
    let mut row = NativeSetupRow {
        identity,
        dye: dye.clone(),
        source_name: source_name.clone(),
        is_unstained: record.is_unstained,
        selected,
        origins: vec![origin.clone()],
        emission: record.emission.clone(),
        import_instrument: record.import_instrument.clone(),
        library_metadata: record.catalog.as_ref().map(|c| c.source.clone()),
        imported_from: Some(Box::new(record)),
        reference,
        bindings: vec![],
    };
    let mut declarations = Vec::new();
    for (pulse, suffix) in [(&row.reference.height, "H"), (&row.reference.area, "A")] {
        if !setup
            .detectors
            .iter()
            .any(|d| d.ends_with(&format!("-{suffix}")))
        {
            continue;
        }
        if row.is_unstained {
            if let Some(pulse) = pulse {
                for spectrum in &pulse.spectra {
                    if spectrum.auto_fluorescence == Some(true)
                        && spectrum.unstained_owner.as_ref() == Some(&dye)
                    {
                        let name = spectrum
                            .parameter
                            .clone()
                            .ok_or("Native imported AF parameter is unavailable")?;
                        declarations.push((name, SourceRole::Af, Some(dye.clone())));
                    }
                }
            }
        } else {
            let name = pulse
                .as_ref()
                .and_then(|p| p.spectra.iter().find(|s| s.dye.as_ref() == Some(&dye)))
                .and_then(|s| s.parameter.clone())
                .unwrap_or_else(|| format!("{dye}-{suffix}"));
            declarations.push((name, SourceRole::Dye, None));
        }
    }
    for (name, role, owner) in declarations {
        let base = |name: &str| {
            name.strip_suffix("-H")
                .or_else(|| name.strip_suffix("-A"))
                .unwrap_or(name)
                .to_owned()
        };
        if !row.is_unstained
            && selected
            && rows.iter().any(|r| !r.is_unstained)
            && setup
                .sources
                .iter()
                .filter(|s| s.role == SourceRole::Dye)
                .any(|s| {
                    (s.name == name && base(&s.name) != row.dye)
                        || (s.name != name
                            && s.name.ends_with("-H") == name.ends_with("-H")
                            && s.options
                                .iter()
                                .filter_map(|o| o.source.as_ref())
                                .any(|c| base(&c.label) == base(&name)))
                })
        {
            return Err(
                "Native imported output collides with an existing source display parameter".into(),
            );
        }
        if !setup.sources.iter().any(|source| source.name == name)
            && setup.detectors.contains(&name)
        {
            return Err("Native imported output collides with a detector parameter".into());
        }
        let id = format!("{}:{name}", row.identity.key());
        let option = FrozenOption {
            id: id.clone(),
            title: source_name.clone(),
            origin: origin.clone(),
            source: Some(Channel {
                name: name.clone(),
                label: name.clone(),
                range: output_range(&name),
            }),
            values: None,
            normalization_index: None,
            unavailable_reason: None,
            provenance: serde_json::json!({"kind":"native_imported_library","instance_id":entry.instance_id,"preparation":{"channels_projected":prepared.channels_projected,"gains_changed":prepared.gains_changed,"diagnostics":prepared.diagnostics}}),
            adaptation: None,
        };
        if let Some(source) = setup.sources.iter_mut().find(|s| s.name == name) {
            if source.role != role || source.owner != owner {
                return Err("Native imported output collides with another declaration".into());
            }
            if vacant.contains(&name) {
                source.options.clear();
                vacant.retain(|n| n != &name);
            }
            source.options.push(option);
        } else {
            setup.sources.push(FrozenSource {
                name: name.clone(),
                role: role.clone(),
                owner,
                options: vec![option],
            });
            if role == SourceRole::Dye {
                palette.dyes.push(name.clone());
            }
        }
        if selected {
            setup.selected.insert(name.clone(), id.clone());
        }
        row.bindings.push(NativeSetupBinding {
            source_name: name,
            option_id: id,
        });
    }
    if row.is_unstained {
        let mut families = Vec::new();
        for suffix in ["-H", "-A"] {
            let detector_indices = setup
                .detectors
                .iter()
                .enumerate()
                .filter_map(|(i, d)| d.ends_with(suffix).then_some(i))
                .collect::<Vec<_>>();
            if !detector_indices.is_empty() {
                families.push(FrozenBackgroundFamily {
                    detector_indices,
                    values: None,
                    unavailable_reason: None,
                    use_qc_gain: None,
                });
            }
        }
        setup.backgrounds.push(FrozenBackground {
            owner: dye.clone(),
            families,
        });
        palette.owners.push(PaletteOwner {
            name: dye,
            af: row.bindings.iter().map(|b| b.source_name.clone()).collect(),
        });
    }
    rows.push(row);
    Ok(())
}
pub(crate) fn import_rows(
    setup: &mut FrozenReferenceSetup,
    palette: &mut CompensationPalette,
    mut entries: Vec<(ImportedRecord, NativeLibraryRecord)>,
    target: &ImportPreparationTarget,
) -> Result<(), String> {
    if !setup
        .native_calibration
        .as_ref()
        .is_some_and(|c| c.version >= 3 && c.setup_inventory.is_some())
    {
        return Err("Native source import requires complete copied setup inventory".into());
    }
    remove::prepare_editor(setup)?;
    let template = remove::aggregate(setup, None)?;
    let mut context = setup.native_calibration.take().unwrap();
    context.version = 4;
    context.accepted_template = Some(template.clone());
    let rows = context.setup_inventory.as_mut().unwrap();
    // Child OK traverses ordinary rows, then unstained rows, preserving each tab order.
    entries.sort_by_key(|(_, record)| record.is_unstained);
    for (entry, record) in entries {
        append_row(
            setup,
            palette,
            rows,
            &entry,
            record,
            target,
            &mut context.vacant_sources,
        )?;
    }
    inventory::sort_editor(rows)?;
    if !remove::nonempty(&template) {
        if let Some(first) = rows
            .iter()
            .find(|r| remove::nonempty(&r.reference))
            .or_else(|| rows.first())
        {
            context.editor_template = Some(Box::new(first.reference.clone()));
            context.accepted_template = Some(first.reference.clone());
        }
    }
    let names = setup
        .sources
        .iter()
        .map(|s| s.name.clone())
        .collect::<Vec<_>>();
    let mut residual = NativeOwnerResidual {
        source_names: setup.residual_names.clone(),
        matrix: setup.residual_matrix.clone(),
        full_matrix: setup.residual_full_matrix,
        disabled_parameters: vec![],
        hidden_parameters: vec![],
    };
    residual.adapt_parameter_domain(names.clone());
    setup.residual_names = names;
    setup.residual_matrix = residual.matrix;
    context.alternative_setup = Some(Box::new(inventory::cache_v4(
        rows,
        setup,
        &context.vacant_sources,
    )?));
    setup.native_calibration = Some(context);
    calibration::commit_editor_setup(setup)?;
    remove::update_template(setup, Some(palette))
}
impl Session {
    pub fn stage_native_library_import(
        &self,
        sample_id: &str,
        batch: Batch,
        draft: Option<CompensationSnapshot>,
    ) -> Result<CompensationSnapshot, String> {
        if batch.entries.is_empty()
            || batch.entries.len() > 10000
            || batch
                .entries
                .iter()
                .map(|e| e.record_json.len())
                .sum::<usize>()
                > 64 * 1024 * 1024
        {
            return Err("Native source import requires a bounded nonempty batch".into());
        }
        if batch.target_fingerprint != self.native_library_import_target_fingerprint(sample_id)? {
            return Err("Native source import target has changed; reopen Import".into());
        }
        let target = self.native_library_import_target(sample_id)?;
        let preparation = self.native_library_import_preparation_target(sample_id)?;
        let options = ImportOptions {
            edition: batch.options.edition,
            serial_number: None,
            exact_gains: false,
        };
        let mut entries = Vec::new();
        let mut unstained = BTreeSet::new();
        for entry in batch.entries {
            let record = parse_record(&entry.record_json)?;
            if record.is_unstained && !unstained.insert((record.id.clone(), record.revision)) {
                return Err("Native import contains a repeated unstained catalog row".into());
            }
            let report =
                compatibility::evaluate(&ImportCandidate::from_library(&record), &target, &options);
            match report.outcome {
                CheckStatus::Pass => {}
                CheckStatus::ConfirmationRequired if batch.confirm_gain_difference => {}
                _ => {
                    return Err(format!(
                        "Native source import compatibility rejected: {}",
                        report
                            .checks
                            .iter()
                            .filter(|check| !matches!(
                                check.status,
                                CheckStatus::Pass | CheckStatus::NotRequested
                            ))
                            .map(|check| format!("{}: {}", check.code, check.detail))
                            .collect::<Vec<_>>()
                            .join("; ")
                    ))
                }
            }
            entries.push((entry, record));
        }
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == sample_id)
            .ok_or("Sample does not exist")?;
        if sample.is_only_unmixed() {
            return Err("Native source import requires detector observations".into());
        }
        if sample.spectral_control.is_some()
            || sample.compensation_control
            || self.experiment_hierarchy.as_ref().is_some_and(|h| {
                h.nodes
                    .iter()
                    .any(|n| n.sample_ids.iter().any(|id| id == sample_id) && n.control.is_some())
            })
            || sample.compensation_source_id.is_some()
        {
            return Err("Frozen references require an independent sample".into());
        }
        let mut snapshot = draft.unwrap_or_else(|| CompensationSnapshot::from_sample(sample));
        let current = snapshot
            .model
            .as_ref()
            .ok_or("Frozen references require a spectral model")?;
        let mut palette = snapshot
            .palette
            .clone()
            .ok_or("No frozen reference snapshot is available")?;
        let mut frozen = palette
            .frozen
            .take()
            .ok_or("No frozen reference snapshot is available")?;
        frozen.validate(&palette, current)?;
        frozen.validate_basis(current, sample.base_data())?;
        if let Some(full) = snapshot.native_residual_state() {
            frozen.overlay_native_residual(full);
        } else {
            frozen.overlay_residual(current)?;
        }
        import_rows(&mut frozen, &mut palette, entries, &preparation)?;
        let model = frozen.rebuild(&palette, current)?;
        model.validate(sample.original.channels.len())?;
        palette.set_available(&model);
        palette.revision = palette
            .revision
            .checked_add(1)
            .ok_or("Copied selection revision exhausted")?;
        palette.frozen = Some(frozen);
        palette.validate(Some(&model))?;
        snapshot.model = Some(model);
        snapshot.palette = Some(palette);
        snapshot.rebuild_native_frozen_state()?;
        Self::protect_copied_model(&mut snapshot, "reference");
        crate::reference_spectra_session::sync_reference_solver(&mut snapshot, sample)?;
        Ok(snapshot)
    }
}
