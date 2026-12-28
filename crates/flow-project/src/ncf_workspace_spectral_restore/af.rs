//! Source-bound acquired AF identities, separate from ordinary dye candidates.
use super::*;

pub(super) fn unstained_name(c: &Control<'_>) -> Result<Option<String>> {
    if c.row.item_type != Some(2) {
        return Ok(None);
    }
    let name = required(
        &c.acquisition.descriptor.source_sample_name,
        "unstained sample name",
    )?;
    if name.is_empty() {
        return Err("Empty native unstained sample name".into());
    }
    Ok(Some(name.clone()))
}

pub(super) fn owned_dyes(
    row: &NcfControlSetupItem,
    rows: &[NcfControlSetupItem],
) -> Result<Vec<String>> {
    if row.item_type == Some(1) {
        return Ok(vec![dye(row)?]);
    }
    if row.item_type != Some(2) {
        return Err("Acquired control is not a dye or unstained setup row".into());
    }
    let id = row
        .sample_id
        .filter(|id| *id != 0)
        .ok_or("Unstained setup sample identity is absent")?;
    rows.iter()
        .filter(|r| r.item_type == Some(3) && r.pos_sample_id == Some(id))
        .map(|r| {
            let fluor = required(&r.fluorochrome, "AF fluorochrome")?;
            if fluor.auto_fluorescence != Some(true) {
                return Err("AF setup requires an explicit AF fluorochrome".into());
            }
            fluor
                .name
                .clone()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "AF setup dye name is absent".into())
        })
        .collect()
}

pub(super) fn profile(
    rows: &[NcfControlSetupItem],
    controls: &[Control<'_>],
    background: bool,
) -> Result<Option<NativeAfProfile>> {
    if !rows.iter().any(|r| matches!(r.item_type, Some(2 | 3))) {
        return Ok(None);
    }
    let mut unstained_controls = vec![];
    for row in rows.iter().filter(|r| r.item_type == Some(2)) {
        let c = controls
            .iter()
            .find(|c| std::ptr::eq(c.row, row))
            .ok_or("Unstained setup has no acquired sample")?;
        let name = unstained_name(c)?.ok_or("Missing unstained identity")?;
        if unstained_controls
            .iter()
            .any(|r: &NativeUnstainedControl| r.name == name || r.sample_id == c.acquisition.sample)
        {
            return Err("Ambiguous acquired unstained identity".into());
        }
        let af_sources = c.owned_sources.clone();
        unstained_controls.push(NativeUnstainedControl {
            sample_id: c.acquisition.sample.clone(),
            name,
            selected: row.use_as_source.unwrap_or(true),
            af_sources,
        });
    }
    let resolve = |id: Option<i32>| -> Result<&Control<'_>> {
        let id = id
            .filter(|id| *id != 0)
            .ok_or("AF population sample identity is absent")?;
        controls
            .iter()
            .find(|c| c.row.item_type == Some(2) && c.acquisition.descriptor.sc_id == i64::from(id))
            .ok_or_else(|| "AF population must bind an acquired unstained sample".into())
    };
    let gate = |value: &Option<String>| -> Result<String> {
        value
            .clone()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "AF population gate provenance is absent".into())
    };
    let mut bindings = vec![];
    for row in rows.iter().filter(|r| r.item_type == Some(3)) {
        let positive = resolve(row.pos_sample_id)?;
        let fluor = required(&row.fluorochrome, "AF fluorochrome")?;
        let name = fluor
            .name
            .clone()
            .filter(|s| !s.is_empty())
            .ok_or("AF dye name is absent")?;
        let owner = unstained_name(positive)?.ok_or("AF positive owner is absent")?;
        if fluor.auto_fluorescence != Some(true) || fluor.unstained_owner.as_deref() != Some(&owner)
        {
            return Err("AF positive binding and saved fluorochrome owner disagree".into());
        }
        let negative = row
            .neg_sample_id
            .filter(|id| *id != 0)
            .map(|id| resolve(Some(id)))
            .transpose()?;
        bindings.push(NativeAfBinding {
            dye: name.clone(),
            sources: outputs(&positive.refs, &name)?,
            positive_sample_id: positive.acquisition.sample.clone(),
            positive_gate_name: gate(&row.pos_gate_name)?,
            negative_sample_id: negative.map(|c| c.acquisition.sample.clone()),
            negative_gate_name: negative.map(|_| gate(&row.neg_gate_name)).transpose()?,
        });
    }
    if unstained_controls.is_empty() {
        return Err("AF setup has no acquired unstained owner".into());
    }
    Ok(Some(NativeAfProfile {
        unstained_controls,
        bindings,
        spectral_background_enabled: background,
        explicit_empty_active_samples: controls
            .iter()
            .filter(|c| {
                c.prepared
                    .applied_after_defaults
                    .active_unstained_owner
                    .as_deref()
                    == Some("")
            })
            .map(|c| c.acquisition.sample.clone())
            .collect(),
    }))
}

pub(super) fn declare_sources(
    sources: &mut Vec<SpecimenSource>,
    profile: Option<&NativeAfProfile>,
) -> Result<()> {
    let Some(profile) = profile else {
        return Ok(());
    };
    for row in &profile.unstained_controls {
        for name in &row.af_sources {
            if !sources.iter().any(|s| s.source_name == *name) && row.selected {
                sources.push(SpecimenSource {
                    source_name: name.clone(),
                    selection: SourceSelection::Control {
                        sample_id: row.sample_id.clone(),
                    },
                    role: SourceRole::Af,
                    unstained_owner: Some(UnstainedOwner::Sample {
                        sample_id: row.sample_id.clone(),
                    }),
                });
            }
            if let Some(s) = sources.iter_mut().find(|s| s.source_name == *name) {
                s.role = SourceRole::Af;
                s.unstained_owner = Some(UnstainedOwner::Sample {
                    sample_id: row.sample_id.clone(),
                });
            }
        }
    }
    Ok(())
}

pub(super) fn active_owner(
    model: &NcfSpectral,
    profile: Option<&NativeAfProfile>,
) -> Result<Option<UnstainedOwner>> {
    let Some(name) = model
        .active_unstained_owner
        .as_ref()
        .filter(|s| !s.is_empty())
    else {
        return Ok(None);
    };
    let row = profile
        .and_then(|p| p.unstained_controls.iter().find(|r| r.name == *name))
        .ok_or("Saved active unstained identity has no acquired owner")?;
    Ok(Some(UnstainedOwner::Sample {
        sample_id: row.sample_id.clone(),
    }))
}

pub(super) fn disabled_sources(
    model: &NcfSpectral,
    sources: &[SpecimenSource],
) -> Result<Vec<String>> {
    let mut result = vec![];
    for pulse in [&model.height, &model.area].into_iter().flatten() {
        for row in &pulse.spectra {
            if row
                .dye
                .as_ref()
                .is_some_and(|d| model.disabled_dyes.contains(d))
            {
                let name = row
                    .parameter
                    .as_ref()
                    .ok_or("Disabled native output parameter is absent")?;
                if sources.iter().any(|s| s.source_name == *name) {
                    result.push(name.clone());
                }
            }
        }
    }
    Ok(result)
}
