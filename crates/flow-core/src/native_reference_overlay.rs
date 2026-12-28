//! Optional curve candidates are view evidence, never source choices. In
//! particular, the first checked chart label need not own the merged column.
use super::*;

struct Candidate {
    key: String,
    label: String,
    selection: SourceSelection,
    main_selected: bool,
    references: Result<SavedReferenceSpectra, String>,
}

fn unavailable_overlay(reason: &str) -> Value {
    json!({"available":false,"reason":reason})
}

fn pulse<'a>(refs: &'a SavedReferenceSpectra, source: &str) -> Option<&'a SavedReferencePulse> {
    if source.ends_with("-H") {
        refs.height.as_ref()
    } else if source.ends_with("-A") {
        refs.area.as_ref()
    } else {
        None
    }
}

fn explicitly_empty(refs: &SavedReferenceSpectra, source: &str) -> bool {
    pulse(refs, source).is_some_and(|p| {
        p.channels.is_empty()
            || p.channel_parameters.is_empty()
            || p.spectra.is_empty()
            || p.spectra
                .iter()
                .all(|s| s.values.as_ref().is_some_and(Vec::is_empty))
    })
}

fn candidate_values(
    refs: &SavedReferenceSpectra,
    source: &str,
    axis: &[String],
) -> Result<(Vec<String>, Vec<f64>), String> {
    let pulse = pulse(refs, source).ok_or("Alternate reference source could not be projected")?;
    if pulse.channel_parameters.len() != pulse.channels.len()
        || pulse
            .channel_use_flags
            .as_ref()
            .is_some_and(|f| f.len() != pulse.channels.len())
    {
        return Err("Alternate reference source could not be projected".into());
    }
    let row = pulse
        .spectra
        .iter()
        .find(|s| s.parameter.as_deref() == Some(source))
        .ok_or("Alternate reference source values are unavailable")?;
    let values = row
        .values
        .as_ref()
        .ok_or("Alternate reference source values are unavailable")?;
    if values.len() != pulse.channels.len() || values.iter().any(|v| !v.is_finite()) {
        return Err("Alternate reference source could not be projected".into());
    }
    let mut names = Vec::new();
    let mut result = Vec::new();
    for name in axis {
        if let Some(index) = pulse.channel_parameters.iter().position(|p| p == name) {
            if pulse.channel_use_flags.as_ref().is_none_or(|f| f[index]) {
                names.push(name.clone());
                result.push(values[index].max(0.));
            }
        }
    }
    Ok((names, result))
}

impl Session {
    pub(super) fn native_reference_overlay(
        &self,
        old: &SpectralSpecimen,
        scope: &NativeDialogScope,
        dialog: &DialogDraft,
        allow_gains: bool,
        reference: &Value,
    ) -> Value {
        self.reference_overlay(old, scope, dialog, allow_gains, reference)
            .unwrap_or_else(|reason| unavailable_overlay(&reason))
    }

    fn reference_overlay(
        &self,
        old: &SpectralSpecimen,
        scope: &NativeDialogScope,
        dialog: &DialogDraft,
        allow_gains: bool,
        reference: &Value,
    ) -> Result<Value, String> {
        let native = old
            .config
            .native_projection
            .as_ref()
            .ok_or("Alternate reference source context is unavailable")?;
        let context = native
            .rebuild
            .as_ref()
            .ok_or("Alternate reference source context is unavailable")?;
        let original = control::registry(old)?;
        let registry = dialog
            .config
            .native_projection
            .as_ref()
            .and_then(|n| n.rebuild.as_ref())
            .and_then(|r| r.source_registry.as_ref())
            .ok_or("Alternate reference source context is unavailable")?;
        let target = match scope {
            NativeDialogScope::Specimen => &context.first_acquired.gains,
            NativeDialogScope::Control { sample_id } => {
                &context
                    .acquired_recipients
                    .get(sample_id)
                    .ok_or("Alternate reference source context is unavailable")?
                    .gains
            }
        };
        let axis: Vec<_> = [&native.owner_reference.height, &native.owner_reference.area]
            .into_iter()
            .flatten()
            .flat_map(|p| p.channel_parameters.iter().cloned())
            .collect();
        if axis.is_empty() || axis.iter().collect::<BTreeSet<_>>().len() != axis.len() {
            return Err("Alternate reference curves require a physical detector layout".into());
        }
        let source_names: Vec<String> =
            serde_json::from_value(reference["source_names"].clone())
                .map_err(|_| "Alternate reference source context is unavailable")?;
        let detector_names: Vec<String> =
            serde_json::from_value(reference["detector_names"].clone())
                .map_err(|_| "Alternate reference source context is unavailable")?;
        let matrix: Vec<Vec<f64>> = serde_json::from_value(reference["matrix"].clone())
            .map_err(|_| "Alternate reference source context is unavailable")?;
        if detector_names.iter().any(|n| !axis.contains(n)) {
            return Err("Alternate reference curves require a physical detector layout".into());
        }
        let mut groups = Vec::new();
        for (col, source) in source_names.iter().enumerate() {
            let Some(dye) = registry
                .controls
                .iter()
                .find(|r| r.sources.contains(source))
                .map(|r| r.dye.as_str())
                .or_else(|| {
                    registry
                        .libraries
                        .iter()
                        .find(|r| r.sources.contains_key(source))
                        .map(|r| r.dye.as_str())
                })
            else {
                continue;
            };
            let mut candidates = Vec::new();
            // Within a dye the chart sorts controls by CompSetup order, which
            // intentionally differs from the specimen's scientific merge order.
            for row in registry.controls.iter().filter(|r| r.dye == dye) {
                let references = native
                    .sources
                    .get(&row.sample_id)
                    .ok_or_else(|| "Alternate reference source values are unavailable".to_string())
                    .and_then(|refs| {
                        let sample = self
                            .samples
                            .iter()
                            .find(|s| s.id == row.sample_id)
                            .ok_or("Alternate reference source context is unavailable")?;
                        let refs = current_control_refs(sample, refs)?;
                        opening_conversion(&refs, allow_gains.then_some(target))
                    });
                candidates.push(Candidate {
                    key: json!(["control", row.sample_id]).to_string(),
                    label: row.source_name.clone(),
                    selection: SourceSelection::Control {
                        sample_id: row.sample_id.clone(),
                    },
                    main_selected: row.selected,
                    references,
                });
            }
            for old_row in original.libraries.iter().filter(|r| r.dye == dye) {
                let Some(row) = registry
                    .libraries
                    .iter()
                    .find(|r| r.group_id == old_row.group_id)
                else {
                    continue;
                };
                let Some(id) = row.sources.get(source) else {
                    continue;
                };
                let references = native
                    .libraries
                    .get(id)
                    .ok_or_else(|| "Alternate reference source values are unavailable".to_string())
                    .and_then(|refs| opening_conversion(refs, allow_gains.then_some(target)));
                candidates.push(Candidate {
                    key: json!(["library", row.group_id]).to_string(),
                    label: row.source_name.clone(),
                    selection: SourceSelection::Library {
                        setup_id: id.clone(),
                    },
                    main_selected: row.selected,
                    references,
                });
            }
            if candidates.len() < 2 {
                continue;
            }
            let self_selection = match scope {
                NativeDialogScope::Control { sample_id }
                    if registry
                        .controls
                        .iter()
                        .any(|r| &r.sample_id == sample_id && r.dye == dye) =>
                {
                    let member = dialog
                        .config
                        .members
                        .iter()
                        .find(|m| &m.sample_id == sample_id)
                        .ok_or("Alternate reference source context is unavailable")?;
                    member
                        .overrides
                        .iter()
                        .find(|o| &o.source_name == source)
                        .map(|o| o.selection.clone())
                        .or_else(|| {
                            member
                                .implicit_self_sources
                                .then(|| SourceSelection::Control {
                                    sample_id: sample_id.clone(),
                                })
                        })
                }
                _ => None,
            };
            let is_owned = matches!(scope, NativeDialogScope::Control {sample_id} if
                registry.controls.iter().any(|r| &r.sample_id == sample_id && r.dye == dye));
            let primary_label = if is_owned {
                self_selection
                    .as_ref()
                    .and_then(|s| candidates.iter().find(|c| &c.selection == s))
            } else {
                candidates.iter().find(|c| c.main_selected)
            }
            .map(|c| c.label.clone());
            // Known empty pulses are absent from native menus. Missing or
            // invalid evidence is retained as unavailable, not fabricated data.
            candidates.retain(|c| {
                !c.references
                    .as_ref()
                    .is_ok_and(|r| explicitly_empty(r, source))
            });
            if candidates.len() < 2 {
                continue;
            }
            let mut labels = BTreeSet::new();
            if candidates.iter().any(|c| !labels.insert(&c.label)) {
                return Err("Alternate reference source labels are ambiguous".into());
            }
            let mut primary_id = None;
            let mut projected = Vec::new();
            for candidate in candidates {
                let id = json!([candidate.key, source]).to_string();
                let is_primary = primary_label.as_ref() == Some(&candidate.label);
                let mut value = json!({"id":id,"source_key":candidate.key,"label":candidate.label,
                    "selection":candidate.selection,"main_selected":candidate.main_selected,
                    "is_primary":is_primary});
                let result = if is_primary {
                    primary_id = Some(id);
                    let indices: Vec<_> = detector_names
                        .iter()
                        .enumerate()
                        .filter(|(_, n)| {
                            n.ends_with(if source.ends_with("-H") { "-H" } else { "-A" })
                        })
                        .map(|(i, _)| i)
                        .collect();
                    Ok((
                        indices.iter().map(|&i| detector_names[i].clone()).collect(),
                        indices.iter().map(|&i| matrix[i][col]).collect(),
                    ))
                } else {
                    candidate
                        .references
                        .as_ref()
                        .map_err(|_| {
                            "Alternate reference source could not be projected".to_string()
                        })
                        .and_then(|refs| candidate_values(refs, source, &axis))
                };
                match result {
                    Ok((names, values)) => {
                        value["available"] = json!(true);
                        value["detector_names"] = json!(names);
                        value["values"] = json!(values);
                        value["basis"] = json!(if is_primary {
                            "displayed_reference"
                        } else {
                            "opening_source"
                        });
                    }
                    Err(reason) => {
                        value["available"] = json!(false);
                        value["reason"] = json!(reason);
                    }
                }
                projected.push(value);
            }
            groups.push(json!({"source_name":source,"dye":dye,
                "family":if source.ends_with("-H") {"height"} else {"area"},
                "primary_candidate_id":primary_id,"candidates":projected}));
        }
        Ok(json!({"available":true,"default_enabled":false,"detector_names":axis,"groups":groups}))
    }
}
