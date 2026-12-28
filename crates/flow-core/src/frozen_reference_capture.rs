//! Freeze all source alternatives in the recipient detector/calibration basis.
//! Donor identifiers in this payload are immutable provenance, never live links.
use crate::{
    compensation_session::CompensationSnapshot,
    copy_palette::CompensationPalette,
    frozen_references::{
        FrozenBackground, FrozenBackgroundFamily, FrozenOption, FrozenReferenceSetup, FrozenSource,
    },
    session::{Sample, Session},
    spectral_specimen::{
        member_selection, SourceRole, SourceSelection, SpecimenMember, SpectralSpecimen,
        UnstainedOwner,
    },
};
use serde_json::json;
use std::collections::BTreeMap;

fn same_source(paired: bool, a: &str, b: &str) -> bool {
    fn base(name: &str) -> &str {
        name.strip_suffix("-H")
            .or_else(|| name.strip_suffix("-A"))
            .unwrap_or(name)
    }
    a == b || (paired && base(a) == base(b))
}

fn origin_key(origin: &SourceSelection) -> String {
    // A tagged serialization avoids collisions between control and library IDs.
    serde_json::to_string(origin).expect("source selections are serializable")
}

impl Session {
    pub(crate) fn capture_frozen_references(
        &self,
        group: &SpectralSpecimen,
        target: &Sample,
        member: Option<&SpecimenMember>,
        candidates: &[CompensationSnapshot],
        palette: &CompensationPalette,
    ) -> Result<FrozenReferenceSetup, String> {
        let cfg = self.effective_common_calibration(&group.config)?;
        let calibration_context = cfg
            .calibration_workflow
            .as_ref()
            .and_then(|w| w.samples.get(&target.id))
            .map(
                |basis| crate::copied_calibration::FrozenCalibrationContext {
                    reference_basis: basis.clone(),
                    recipient_basis: basis.clone(),
                    target_verified: true,
                    qc_fallback: false,
                },
            );
        let mut rows = vec![];
        let mut origins = BTreeMap::new();
        for source in &cfg.sources {
            let effective =
                member.map_or_else(|| source.selection.clone(), |m| member_selection(m, source));
            let mut choices = BTreeMap::new();
            for choice in [source.selection.clone(), effective.clone()] {
                choices.insert(origin_key(&choice), choice);
            }
            for m in &cfg.members {
                if m.own_sources
                    .iter()
                    .any(|name| same_source(cfg.paired, name, &source.source_name))
                {
                    let choice = SourceSelection::Control {
                        sample_id: m.sample_id.clone(),
                    };
                    choices.insert(origin_key(&choice), choice);
                }
                for o in m
                    .overrides
                    .iter()
                    .filter(|o| same_source(cfg.paired, &o.source_name, &source.source_name))
                {
                    choices.insert(origin_key(&o.selection), o.selection.clone());
                }
            }
            for library in &cfg.local_library {
                if (source.role == SourceRole::Dye) == (library.entry.role == "dye")
                    && library
                        .entry
                        .spectra
                        .iter()
                        .any(|s| same_source(cfg.paired, &s.source.name, &source.source_name))
                {
                    let choice = SourceSelection::Library {
                        setup_id: library.setup_id.clone(),
                    };
                    choices.insert(origin_key(&choice), choice);
                }
            }
            // Native H/A snapshots can share one explicit library row. Do not
            // add the opposite pulse alias when that row has an exact-family
            // snapshot: the complete row cache would otherwise turn the empty
            // alias into values without an output descriptor. A genuinely absent
            // family keeps its placeholder, as generic single-family libraries do.
            if let Some(native) = &cfg.native_projection {
                choices.retain(|_, choice| {
                    let SourceSelection::Library { setup_id } = choice else {
                        return true;
                    };
                    let Some(group) = native.library_groups.get(setup_id) else {
                        return true;
                    };
                    let has_exact = cfg.local_library.iter().any(|library| {
                        native.library_groups.get(&library.setup_id) == Some(group)
                            && library
                                .entry
                                .spectra
                                .iter()
                                .any(|s| s.source.name == source.source_name)
                    });
                    !has_exact
                        || cfg.local_library.iter().any(|library| {
                            &library.setup_id == setup_id
                                && library
                                    .entry
                                    .spectra
                                    .iter()
                                    .any(|s| s.source.name == source.source_name)
                        })
                });
                if !choices.contains_key(&origin_key(&effective)) {
                    return Err(
                        "Native copied library selection uses the wrong pulse snapshot".into(),
                    );
                }
            }
            origins.extend(choices.clone());
            rows.push((source, effective, choices));
        }
        let ids: BTreeMap<_, _> = origins
            .keys()
            .enumerate()
            .map(|(i, key)| (key.clone(), format!("option-{}", i + 1)))
            .collect();
        let mut sources = vec![];
        let mut selected = BTreeMap::new();
        for (source, effective, choices) in rows {
            selected.insert(
                source.source_name.clone(),
                ids[&origin_key(&effective)].clone(),
            );
            let mut options = vec![];
            for (key, choice) in choices {
                let mut capture_source = source.clone();
                capture_source.selection = choice.clone();
                let (title, provenance, pending) = match &choice {
                    SourceSelection::OwnerBaseline => (
                        "Saved specimen reference".into(),
                        json!({"kind":"owner_baseline"}),
                        None,
                    ),
                    SourceSelection::Control { sample_id } => {
                        let sample = self.samples.iter().find(|s| &s.id == sample_id);
                        let snapshot = candidates.iter().find(|s| &s.sample_id == sample_id);
                        (
                            sample
                                .map(|s| s.original.name.clone())
                                .unwrap_or_else(|| sample_id.clone()),
                            json!({"kind":"control", "sample_id":sample_id, "sample_name": sample.map(|s| &s.original.name), "reference":snapshot.and_then(|s| s.reference.as_ref()), "calibration": cfg.calibration_workflow.as_ref().and_then(|w| w.samples.get(sample_id))}),
                            snapshot
                                .and_then(|s| s.reference.as_ref())
                                .filter(|r| r.needs_update)
                                .map(|_| "Reference source requires refresh".to_string()),
                        )
                    }
                    SourceSelection::Library { setup_id } => {
                        let library = cfg.local_library.iter().find(|l| &l.setup_id == setup_id);
                        (
                            library
                                .map(|l| l.entry.title.clone())
                                .unwrap_or_else(|| setup_id.clone()),
                            json!({"kind":"library", "snapshot":library}),
                            None,
                        )
                    }
                };
                let family_omitted = cfg.paired
                    && match &choice {
                        SourceSelection::OwnerBaseline => false,
                        SourceSelection::Library { setup_id } => cfg
                            .local_library
                            .iter()
                            .find(|l| &l.setup_id == setup_id)
                            .is_some_and(|l| {
                                (source.role == SourceRole::Dye) == (l.entry.role == "dye")
                                    && !l
                                        .entry
                                        .spectra
                                        .iter()
                                        .any(|s| s.source.name == source.source_name)
                                    && l.entry.spectra.iter().any(|s| {
                                        same_source(true, &s.source.name, &source.source_name)
                                    })
                            }),
                        SourceSelection::Control { sample_id } => candidates
                            .iter()
                            .find(|c| &c.sample_id == sample_id)
                            .is_some_and(|c| {
                                !c.reference.as_ref().is_some_and(|r| {
                                    r.status == crate::auto_compensation_live::FitStatus::Invalid
                                }) && c
                                    .reference_model()
                                    .and_then(|m| m.source_channels.as_ref())
                                    .is_some_and(|names| {
                                        !names.iter().any(|s| s.name == source.source_name)
                                            && names.iter().any(|s| {
                                                same_source(true, &s.name, &source.source_name)
                                            })
                                    })
                            }),
                    };
                let result = match pending {
                    Some(error) => Err(error),
                    None if family_omitted => Ok(None),
                    None => self.capture_specimen_column(&cfg, target, &capture_source, candidates),
                };
                let (output, values, normalization_index, unavailable_reason) = match result {
                    Ok(Some((model, normalization))) => (
                        model
                            .source_channels
                            .and_then(|mut c| (!c.is_empty()).then(|| c.remove(0))),
                        Some(model.matrix.iter().map(|row| row[0]).collect()),
                        normalization.first().copied().flatten(),
                        None,
                    ),
                    Ok(None) => (None, None, None, None),
                    Err(error) => (None, None, None, Some(error)),
                };
                let adaptation = calibration_context.as_ref().and_then(|_| {
                    let entry = match &choice {
                        SourceSelection::OwnerBaseline => None,
                        SourceSelection::Library { setup_id } => cfg
                            .local_library
                            .iter()
                            .find(|l| &l.setup_id == setup_id)
                            .map(|l| l.entry.clone()),
                        SourceSelection::Control { sample_id } => candidates
                            .iter()
                            .find(|c| &c.sample_id == sample_id)
                            .and_then(|c| {
                                self.control_reference_entry(&cfg, c, &capture_source).ok()
                            }),
                    };
                    entry.and_then(|e| {
                        e.spectra
                            .iter()
                            .find(|s| s.source.name == source.source_name)
                            .map(|s| crate::copied_calibration::FrozenSpectrumPolicy {
                                normalization: s.normalization.clone(),
                                use_qc_gain: s.use_qc_gain,
                            })
                    })
                });
                options.push(FrozenOption {
                    id: ids[&key].clone(),
                    title,
                    origin: choice,
                    source: output,
                    values,
                    normalization_index,
                    unavailable_reason,
                    provenance,
                    adaptation,
                });
            }
            sources.push(FrozenSource {
                name: source.source_name.clone(),
                role: source.role.clone(),
                owner: source
                    .unstained_owner
                    .as_ref()
                    .map(|o| self.copy_owner_name(group, o))
                    .transpose()?,
                options,
            });
        }
        let owners = cfg
            .backgrounds
            .iter()
            .map(|b| UnstainedOwner::Sample {
                sample_id: b.sample_id.clone(),
            })
            .chain(
                cfg.local_library
                    .iter()
                    .filter(|l| l.entry.role == "unstained")
                    .map(|l| UnstainedOwner::Library {
                        setup_id: l.setup_id.clone(),
                    }),
            )
            .chain(cfg.sources.iter().filter_map(|s| s.unstained_owner.clone()));
        let mut owner_map = BTreeMap::new();
        for owner in owners {
            let name = self.copy_owner_name(group, &owner)?;
            if owner_map
                .insert(name, owner.clone())
                .is_some_and(|old| old != owner)
            {
                return Err("Frozen reference background names are ambiguous".into());
            }
        }
        let mut backgrounds = vec![];
        for owner in &palette.owners {
            let identity = owner_map
                .get(&owner.name)
                .ok_or("Frozen reference background owner is missing")?;
            let families: Vec<Vec<usize>> = if cfg.paired
                || (calibration_context.is_some()
                    && cfg
                        .detectors
                        .iter()
                        .all(|n| crate::spectral_library::detector_family(n).is_some()))
            {
                ["-H", "-A"]
                    .iter()
                    .map(|suffix| {
                        cfg.detectors
                            .iter()
                            .enumerate()
                            .filter_map(|(i, n)| n.ends_with(suffix).then_some(i))
                            .collect()
                    })
                    .filter(|v: &Vec<usize>| !v.is_empty())
                    .collect()
            } else {
                vec![(0..cfg.detectors.len()).collect()]
            };
            let mut captured = vec![];
            for detector_indices in families {
                let detectors: Vec<_> = detector_indices
                    .iter()
                    .map(|i| cfg.detectors[*i].clone())
                    .collect();
                let result = self.specimen_background_on(
                    &cfg,
                    Some(&target.id),
                    Some(identity),
                    candidates,
                    &detectors,
                );
                let (values, unavailable_reason) = match result {
                    Ok(values) => (values, None),
                    Err(error) => (None, Some(error)),
                };
                captured.push(FrozenBackgroundFamily {
                    use_qc_gain: calibration_context.as_ref().map(|_| match identity {
                        UnstainedOwner::Library { setup_id } => cfg
                            .local_library
                            .iter()
                            .find(|l| &l.setup_id == setup_id)
                            .is_some_and(|l| l.entry.background_uses_qc(&detectors[0])),
                        UnstainedOwner::Sample { sample_id } => {
                            cfg.calibration_workflow.as_ref().is_some_and(|w| {
                                w.background_families_on(sample_id, &detectors).map_or_else(
                                    || w.qc_backgrounds.contains(sample_id),
                                    |f| !f.is_empty(),
                                )
                            })
                        }
                    }),
                    detector_indices,
                    values,
                    unavailable_reason,
                });
            }
            backgrounds.push(FrozenBackground {
                owner: owner.name.clone(),
                families: captured,
            });
        }
        let residual_names: Vec<_> = sources.iter().map(|s| s.name.clone()).collect();
        let mut residual_matrix: Vec<Vec<f64>> = residual_names
            .iter()
            .enumerate()
            .map(|(i, receiver)| {
                sources
                    .iter()
                    .enumerate()
                    .map(|(j, source)| {
                        let local = source
                            .options
                            .iter()
                            .find(|o| Some(&o.id) == selected.get(&source.name))
                            .and_then(|o| match &o.origin {
                                SourceSelection::Control { sample_id } => {
                                    candidates.iter().find(|c| &c.sample_id == sample_id)
                                }
                                SourceSelection::Library { .. }
                                | SourceSelection::OwnerBaseline => None,
                            })
                            .and_then(|c| c.spectral.as_ref());
                        let full = local
                            .and_then(|c| c.source_model.as_ref())
                            .is_some_and(|m| m.residual_full_matrix);
                        if cfg.paired
                            && !full
                            && crate::spectral_calibration::family_suffix(receiver).ok()
                                != crate::spectral_calibration::family_suffix(&source.name).ok()
                        {
                            return 0.;
                        }
                        let local_column = local.and_then(|c| c.residual_columns.get(&source.name));
                        let value = local_column.and_then(|c| c.get(receiver)).copied();
                        if cfg.residual_sparse_publication {
                            crate::spectral_specimen::published_residual(value, i == j)
                        } else {
                            value.unwrap_or(if i == j { 1. } else { 0. })
                        }
                    })
                    .collect()
            })
            .collect();
        // Absent numerical references have no residual axis. Disabled/hidden
        // references with stored numbers retain their coefficients.
        for (i, source) in sources.iter().enumerate() {
            if source
                .options
                .iter()
                .find(|o| Some(&o.id) == selected.get(&source.name))
                .is_none_or(|o| o.values.is_none())
            {
                residual_matrix[i].fill(0.);
                for (j, row) in residual_matrix.iter_mut().enumerate() {
                    row[i] = if i == j { 1. } else { 0. };
                }
            }
        }
        let residual_full_matrix = sources.iter().any(|source| {
            source
                .options
                .iter()
                .find(|o| Some(&o.id) == selected.get(&source.name))
                .and_then(|o| match &o.origin {
                    SourceSelection::Control { sample_id } => {
                        candidates.iter().find(|c| &c.sample_id == sample_id)
                    }
                    SourceSelection::Library { .. } | SourceSelection::OwnerBaseline => None,
                })
                .and_then(|c| c.spectral.as_ref())
                .and_then(|c| c.source_model.as_ref())
                .is_some_and(|m| m.residual_full_matrix)
        });
        let mut frozen = FrozenReferenceSetup {
            residual_full_matrix,
            detectors: cfg.detectors.clone(),
            paired: cfg.paired,
            sources,
            backgrounds,
            selected,
            residual_names,
            residual_matrix,
            calibration: json!({"target_sample_id":target.id, "target_calibration":cfg.target_calibration, "workflow":cfg.calibration_workflow,
                "specimen_id":group.id, "specimen_name":cfg.name, "background_selections":cfg.backgrounds,
                "background_origins":owner_map,
                "background_library_snapshots":cfg.local_library.iter().filter(|l| l.entry.role == "unstained").collect::<Vec<_>>()}),
            calibration_context,
            native_calibration: None,
        };
        frozen.native_calibration =
            self.capture_native_calibration(&cfg, target, candidates, &frozen)?;
        Ok(frozen)
    }
}
