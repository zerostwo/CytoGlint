//! Native source-dialog application marks event computation independently from
//! synchronized models. Only the first control-owned dye participates in the
//! manual guard; pulse variants are one dye/source identity.
use crate::{
    session::Sample,
    spectral_specimen::{SourceSelection, SpecimenConfig, SpecimenMember},
};
use std::collections::HashSet;

type SourceKey = (bool, String, String);
fn dye(name: &str) -> &str {
    name.strip_suffix("-H")
        .or_else(|| name.strip_suffix("-A"))
        .unwrap_or(name)
}
fn identity(config: &SpecimenConfig, selection: &SourceSelection) -> Option<(bool, String)> {
    match selection {
        SourceSelection::Control { sample_id } => Some((false, sample_id.clone())),
        SourceSelection::Library { setup_id } => Some((
            true,
            config
                .native_projection
                .as_ref()
                .and_then(|n| n.library_groups.get(setup_id))
                .unwrap_or(setup_id)
                .clone(),
        )),
        SourceSelection::OwnerBaseline => None,
    }
}
fn registry(
    config: &SpecimenConfig,
) -> Option<&crate::spectral_native_selection::NativeSpectralSourceRegistry> {
    config
        .native_projection
        .as_ref()?
        .rebuild
        .as_ref()?
        .source_registry
        .as_ref()
}
fn selected(config: &SpecimenConfig) -> HashSet<SourceKey> {
    if let Some(registry) = registry(config) {
        return registry
            .controls
            .iter()
            .filter(|r| r.selected)
            .map(|r| (false, r.sample_id.clone(), r.dye.clone()))
            .chain(
                registry
                    .libraries
                    .iter()
                    .filter(|r| r.selected)
                    .map(|r| (true, r.group_id.clone(), r.dye.clone())),
            )
            .collect();
    }
    config
        .sources
        .iter()
        .filter_map(|source| {
            let (library, id) = identity(config, &source.selection)?;
            Some((library, id, dye(&source.source_name).to_string()))
        })
        .collect()
}
fn row_exists(config: &SpecimenConfig, key: &SourceKey) -> bool {
    if let Some(registry) = registry(config) {
        return if key.0 {
            registry
                .libraries
                .iter()
                .any(|r| r.group_id == key.1 && r.dye == key.2)
        } else {
            registry.controls.iter().any(|r| r.sample_id == key.1)
        };
    }
    if key.0 {
        config.local_library.iter().any(|library| {
            identity(
                config,
                &SourceSelection::Library {
                    setup_id: library.setup_id.clone(),
                },
            )
            .is_some_and(|(_, id)| id == key.1)
                && library
                    .entry
                    .spectra
                    .iter()
                    .any(|s| dye(&s.source.name) == key.2)
        })
    } else {
        config.members.iter().any(|m| {
            m.sample_id == key.1 && m.own_sources.first().is_some_and(|name| dye(name) == key.2)
        })
    }
}
fn self_selection(config: &SpecimenConfig, member: &SpecimenMember) -> Option<(bool, String)> {
    let own = member.own_sources.first()?;
    let selection = &member
        .overrides
        .iter()
        .find(|o| dye(&o.source_name) == dye(own))?
        .selection;
    let id = identity(config, selection)?;
    if let Some(registry) = registry(config) {
        let native_id = if id.0 {
            registry
                .libraries
                .iter()
                .find(|r| r.group_id == id.1)?
                .native_id
        } else {
            registry
                .controls
                .iter()
                .find(|r| r.sample_id == id.1)?
                .native_id
        };
        // The native per-sample field stores a numeric source ID shared by the
        // control/library resolver, not the stable local row identity.
        Some((false, native_id.to_string()))
    } else {
        Some(id)
    }
}

/// Library deletion is known to rebuild the source dialog's existing setup.
/// Absent rows contribute a source-change flag but no changed-dye name; rows
/// retained with a different UseAsSource choice contribute their own dye.
pub(crate) fn pending_after_library_removal(
    before: &SpecimenConfig,
    after: &SpecimenConfig,
    samples: &[Sample],
) -> Result<HashSet<String>, String> {
    if before.native_projection.is_none()
        || after.native_projection.is_none()
        || !before.local_library.iter().any(|old| {
            !after
                .local_library
                .iter()
                .any(|new| new.setup_id == old.setup_id)
        })
    {
        return Ok(HashSet::new());
    }
    pending_after_source_apply(before, after, samples)
}

/// Explicit source-dialog Apply synchronizes native configuration even when no
/// library was deleted. A per-member event boundary follows source flags,
/// calibrated reference comparison and the numeric self-selection identity.
pub(crate) fn pending_after_source_apply(
    before: &SpecimenConfig,
    after: &SpecimenConfig,
    samples: &[Sample],
) -> Result<HashSet<String>, String> {
    if before.native_projection.is_none() || after.native_projection.is_none() {
        return Ok(HashSet::new());
    }
    let (source_changed, changed_dyes) = source_changes(before, after)?;
    Ok(after
        .members
        .iter()
        .filter(|member| !member.auto_update)
        .filter_map(|member| {
            let sample = samples.iter().find(|s| s.id == member.sample_id)?;
            if sample.original.events() == 0 {
                return None;
            }
            let own = registry(after)
                .and_then(|r| r.controls.iter().find(|c| c.sample_id == member.sample_id))
                .map(|r| r.dye.as_str())
                .or_else(|| {
                    member
                        .own_sources
                        .first()
                        .or_else(|| {
                            before
                                .members
                                .iter()
                                .find(|old| old.sample_id == member.sample_id)?
                                .own_sources
                                .first()
                        })
                        .map(|name| dye(name))
                })?;
            let changed_self = before
                .members
                .iter()
                .find(|m| m.sample_id == member.sample_id)
                .is_some_and(|old| self_selection(before, old) != self_selection(after, member));
            (changed_self
                || (source_changed
                    && (changed_dyes.is_empty() || changed_dyes.iter().any(|name| name != own))))
            .then(|| member.sample_id.clone())
        })
        .collect())
}

fn library_refs<'a>(
    config: &'a SpecimenConfig,
    row: &crate::spectral_native_selection::NativeLibrarySourceRow,
) -> Result<&'a crate::ncf_spectral::SavedReferenceSpectra, String> {
    let id = row
        .sources
        .values()
        .next()
        .ok_or("Native library has no pulse snapshot")?;
    config
        .native_projection
        .as_ref()
        .and_then(|n| n.libraries.get(id))
        .ok_or_else(|| "Native library source metadata is missing".into())
}
fn saved_option<T: Clone>(
    field: &crate::ncf_saved_state::SavedField<T>,
) -> Result<Option<T>, String> {
    use crate::ncf_saved_state::SavedField;
    match field {
        SavedField::Decoded { value } => Ok(Some(value.clone())),
        SavedField::Null => Ok(None),
        _ => Err("Native source comparison requires saved gain and QC metadata".into()),
    }
}
fn same_library_reference(
    before: &SpecimenConfig,
    after: &SpecimenConfig,
    old: &crate::spectral_native_selection::NativeLibrarySourceRow,
    new: &crate::spectral_native_selection::NativeLibrarySourceRow,
) -> Result<bool, String> {
    use crate::ncf_spectral_transition::{validate_gains, SavedGainTarget};
    let old = library_refs(before, old)?;
    let new = library_refs(after, new)?;
    let target = SavedGainTarget {
        linear_gain: saved_option(&new.calibration.linear_gain)?
            .ok_or("Native library gain mode is null")?,
        channel_gains: saved_option(&old.calibration.channel_gains)?,
        height_qc: old
            .height
            .as_ref()
            .map(|p| saved_option(&p.channel_parameter_qc_gain_coefficients))
            .transpose()?
            .flatten(),
        area_qc: old
            .area
            .as_ref()
            .map(|p| saved_option(&p.channel_parameter_qc_gain_coefficients))
            .transpose()?
            .flatten(),
    };
    let new = validate_gains(new, &target)?.references;
    for (a, b) in [(&old.height, &new.height), (&old.area, &new.area)] {
        match (a, b) {
            (None, None) => {}
            (Some(a), Some(b)) => {
                if a.channels != b.channels
                    || a.channel_parameters != b.channel_parameters
                    || a.channel_use_flags != b.channel_use_flags
                    || a.spectra.len() != b.spectra.len()
                    || a.backgrounds != b.backgrounds
                {
                    return Ok(false);
                }
                for row in &a.spectra {
                    let Some(other) = b.spectra.iter().find(|r| r.parameter == row.parameter)
                    else {
                        return Ok(false);
                    };
                    let values_same = match (&row.values, &other.values) {
                        (None, None) => true,
                        (Some(a), Some(b)) => {
                            a.len() == b.len()
                                && a.iter().zip(b).all(|(a, b)| (a - b).abs() <= 1e-10)
                        }
                        _ => false,
                    };
                    if row.auto_fluorescence != other.auto_fluorescence
                        || row.unstained_owner != other.unstained_owner
                        || row.dye != other.dye
                        || row.normalize_channel != other.normalize_channel
                        || !values_same
                        || row.calibration != other.calibration
                    {
                        return Ok(false);
                    }
                }
            }
            _ => return Ok(false),
        }
    }
    Ok(true)
}
fn source_changes(
    before: &SpecimenConfig,
    after: &SpecimenConfig,
) -> Result<(bool, HashSet<String>), String> {
    if let (Some(old), Some(new)) = (registry(before), registry(after)) {
        let mut changed = false;
        let mut dyes = HashSet::new();
        for row in new.controls.iter().filter(|r| r.selected) {
            if old
                .controls
                .iter()
                .find(|r| r.sample_id == row.sample_id)
                .is_none_or(|r| !r.selected)
            {
                changed = true;
                dyes.insert(row.dye.clone());
            }
        }
        for row in old.controls.iter().filter(|r| r.selected) {
            let next = new.controls.iter().find(|r| r.sample_id == row.sample_id);
            if next.is_none_or(|r| !r.selected) {
                changed = true;
                if let Some(next) = next {
                    dyes.insert(next.dye.clone());
                }
            }
        }
        for row in new.libraries.iter().filter(|r| r.selected) {
            let previous = old
                .libraries
                .iter()
                .find(|r| r.native_id == row.native_id && r.dye == row.dye);
            if previous.is_none_or(|r| !r.selected)
                || !same_library_reference(before, after, previous.unwrap(), row)?
            {
                changed = true;
                dyes.insert(row.dye.clone());
            }
        }
        for row in old.libraries.iter().filter(|r| r.selected) {
            let next = new
                .libraries
                .iter()
                .find(|r| r.native_id == row.native_id && r.dye == row.dye);
            if next.is_none_or(|r| !r.selected) {
                changed = true;
                if let Some(next) = next {
                    dyes.insert(next.dye.clone());
                }
            }
        }
        return Ok((changed, dyes));
    }
    let old = selected(before);
    let new = selected(after);
    let mut dyes = HashSet::new();
    for key in new.difference(&old) {
        dyes.insert(key.2.clone());
    }
    for key in old.difference(&new) {
        if row_exists(after, key) {
            dyes.insert(key.2.clone());
        }
    }
    Ok((old != new, dyes))
}
