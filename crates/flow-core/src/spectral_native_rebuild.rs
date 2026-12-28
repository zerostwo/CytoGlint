//! Explicit source-dialog application, distinct from saved-owner hydration.
use super::*;
use crate::{ncf_saved_state::SavedField, spectral_specimen::SourceSelection};

type Map = BTreeMap<String, f64>;
fn nonempty(refs: &SavedReferenceSpectra) -> bool {
    [&refs.height, &refs.area].into_iter().flatten().any(|p| {
        !p.channels.is_empty()
            && !p.channel_parameters.is_empty()
            && p.spectra.iter().any(|r| {
                r.dye.as_ref().is_some_and(|n| !n.is_empty())
                    && r.parameter.as_ref().is_some_and(|n| !n.is_empty())
                    && r.values.as_ref().is_some_and(|v| !v.is_empty())
            })
    })
}
fn qc(pulse: Option<&SavedReferencePulse>) -> Result<Option<Map>, String> {
    match pulse.map(|p| &p.channel_parameter_qc_gain_coefficients) {
        None | Some(SavedField::Null | SavedField::Missing) => Ok(None),
        Some(SavedField::Decoded { value }) => Ok(Some(value.clone())),
        Some(SavedField::Invalid { error }) => Err(format!("Invalid library QC map: {error}")),
    }
}
fn saved<T>(value: Option<T>) -> SavedField<T> {
    value.map_or(SavedField::Null, |value| SavedField::Decoded { value })
}
fn common_context(
    native: &NativeSpectralProjection,
    ctx: &NativeSpectralRebuildContext,
) -> Result<NativeSpectralContext, String> {
    let mut common = NativeSpectralContext {
        gains: ctx.acquired_owner.gain_target.clone(),
        lasers: ctx.acquired_owner.laser_target.clone(),
    };
    if common.gains.height_qc.is_some() != common.gains.area_qc.is_some() {
        return Err("Inconsistent acquired QC coverage".into());
    }
    if common.gains.height_qc.is_none() {
        for id in &ctx.selected_libraries {
            let key = native
                .library_groups
                .iter()
                .find(|(_, g)| *g == id)
                .map(|(key, _)| key)
                .ok_or("Native library row identity is missing")?;
            let refs = &native.libraries[key];
            if !nonempty(refs) {
                continue;
            }
            let (Some(h), Some(a)) = (qc(refs.height.as_ref())?, qc(refs.area.as_ref())?) else {
                continue;
            };
            let (Some(hl), Some(al)) = (
                &ctx.acquired_owner.height_layout,
                &ctx.acquired_owner.area_layout,
            ) else {
                continue;
            };
            if !hl.channel_parameters.iter().all(|p| h.contains_key(p))
                || !al.channel_parameters.iter().all(|p| a.contains_key(p))
            {
                continue;
            }
            common.gains.height_qc = Some(
                hl.channel_parameters
                    .iter()
                    .map(|p| (p.clone(), h[p]))
                    .collect(),
            );
            common.gains.area_qc = Some(
                al.channel_parameters
                    .iter()
                    .map(|p| (p.clone(), a[p]))
                    .collect(),
            );
            break;
        }
    }
    Ok(common)
}

pub(crate) fn rebuild_after_library_removal(config: &mut SpecimenConfig) -> Result<(), String> {
    rebuild_after_source_apply(config, true)
}

pub(crate) fn rebuild_after_source_apply(
    config: &mut SpecimenConfig,
    prepare_dialog_gains: bool,
) -> Result<(), String> {
    rebuild_for_dialog(config, prepare_dialog_gains, None)
}

pub(crate) fn rebuild_for_control_dialog(
    config: &mut SpecimenConfig,
    prepare_dialog_gains: bool,
    sample_id: &str,
) -> Result<(), String> {
    rebuild_for_dialog(config, prepare_dialog_gains, Some(sample_id))
}

fn rebuild_for_dialog(
    config: &mut SpecimenConfig,
    prepare_dialog_gains: bool,
    sample_id: Option<&str>,
) -> Result<(), String> {
    crate::spectral_native_selection::apply_library_removal_selection(config)?;
    let Some(native) = &config.native_projection else {
        return Ok(());
    };
    let Some(ctx) = &native.rebuild else {
        return Err("Native library deletion requires original acquisition context; restore the original NCF again".into());
    };
    let opening = match sample_id {
        Some(id) => ctx
            .acquired_recipients
            .get(id)
            .ok_or("Native control dialog requires the target acquisition context")?,
        None => &ctx.first_acquired,
    }
    .clone();
    let mut ctx = ctx.clone();
    let native = config.native_projection.as_mut().unwrap();
    ctx.library_order
        .retain(|id| native.library_groups.values().any(|g| g == id));
    if let Some(emissions) = &mut ctx.setup_emissions {
        emissions.retain(|key, _| {
            key.strip_prefix("library:")
                .is_none_or(|id| ctx.library_order.iter().any(|g| g == id))
        });
    }
    if let Some(instruments) = &mut ctx.setup_import_instruments {
        instruments.retain(|key, _| {
            key.strip_prefix("library:")
                .is_none_or(|id| ctx.library_order.iter().any(|g| g == id))
        });
    }
    if let Some(metadata) = &mut ctx.setup_library_metadata {
        metadata.retain(|key, _| {
            key.strip_prefix("library:")
                .is_none_or(|id| ctx.library_order.iter().any(|g| g == id))
        });
    }
    if let Some(names) = &mut ctx.setup_source_names {
        names.retain(|key, _| {
            key.strip_prefix("library:")
                .is_none_or(|id| ctx.library_order.iter().any(|g| g == id))
        });
    }

    // Opening validates surviving libraries against the edited control, or
    // the first acquired control for a group. When its own QC is absent, preserve that
    // library's QC here; the later common-QC selection is a separate operation.
    for refs in native
        .libraries
        .values_mut()
        .filter(|_| prepare_dialog_gains)
    {
        if !nonempty(refs) {
            continue;
        }
        let mut target = opening.gains.clone();
        if target.height_qc.is_none() && target.area_qc.is_none() {
            target.height_qc = qc(refs.height.as_ref())?;
            target.area_qc = qc(refs.area.as_ref())?;
        }
        *refs = validate_gains(refs, &target)?.references;
    }
    let common = common_context(native, &ctx)?;
    // Dialog Apply preconverts even inactive library rows, gains before lasers.
    // These are editable project snapshots; archived input bytes stay immutable.
    for refs in native.libraries.values_mut() {
        let mut target = common.gains.clone();
        target.linear_gain = match refs.calibration.linear_gain {
            SavedField::Decoded { value } => value,
            _ => return Err("Library gain mode is unavailable during source application".into()),
        };
        *refs = validate_gains(refs, &target)?.references;
        *refs = validate_lasers(refs, &common.lasers)?.references;
    }
    for library in &mut config.local_library {
        let refs = native
            .libraries
            .get(&library.setup_id)
            .ok_or("Native library source metadata is missing")?;
        for row in &mut library.entry.spectra {
            let (pulse, index) = pulse_for(refs, &row.source.name)?;
            let source = &pulse.spectra[index];
            let cells = source
                .values
                .as_ref()
                .ok_or("Native calibration invalidated the library source")?;
            row.values = library
                .entry
                .detectors
                .iter()
                .map(|name| {
                    pulse
                        .channel_parameters
                        .iter()
                        .position(|p| p == name)
                        .and_then(|i| cells.get(i))
                        .map(|v| v.max(0.))
                        .ok_or_else(|| "Native library detector domain differs".to_string())
                })
                .collect::<Result<_, _>>()?;
            row.normalization_detector = source
                .normalize_channel
                .as_ref()
                .and_then(|name| pulse.channels.iter().position(|n| n == name))
                .map(|i| pulse.channel_parameters[i].clone());
        }
    }
    // Owner setup chooses QC again from the actual post-conversion library
    // metadata, which can differ after a pulse reset or laser invalidation.
    let common = common_context(native, &ctx)?;
    native.common = common.clone();
    native.recipients = ctx.acquired_recipients.clone();
    for recipient in native.recipients.values_mut() {
        if recipient.gains.height_qc.is_none() && recipient.gains.area_qc.is_none() {
            recipient.gains.height_qc = common.gains.height_qc.clone();
            recipient.gains.area_qc = common.gains.area_qc.clone();
        }
    }

    // Replace the owner domain, retaining its detector layout and channel mask.
    // Fresh donor rows own the spectrum metadata; owner acquisition metadata is
    // assigned explicitly, including when a donor has null gain dictionaries.
    let flags = crate::ncf_spectral_owner::owner_use_flags(&native.owner_reference)?;
    let mut owner = native.owner_reference.clone();
    // Empty source Apply deliberately stores empty RefSpectras. Reintroducing
    // a donor must run the acquired-layout wrapper again, rather than treating
    // that transient empty detector list as the instrument's permanent layout.
    if !config.sources.is_empty() {
        for (pulse, layout) in [
            (&mut owner.height, &ctx.acquired_owner.height_layout),
            (&mut owner.area, &ctx.acquired_owner.area_layout),
        ] {
            if let (Some(current), Some(layout)) = (pulse.as_ref(), layout) {
                if current.channels.is_empty() {
                    *pulse = Some(crate::ncf_spectral_owner::validate_owner_layout(
                        current, layout,
                    )?);
                }
            }
        }
    }
    for pulse in [&mut owner.height, &mut owner.area].into_iter().flatten() {
        pulse.spectra.clear();
        pulse.backgrounds.clear();
    }
    owner.calibration.linear_gain = SavedField::Decoded {
        value: common.gains.linear_gain,
    };
    owner.calibration.channel_gains = saved(common.gains.channel_gains.clone());
    owner.calibration.origin_channel_gains = saved(ctx.acquired_owner.origin_channel_gains.clone());
    owner.calibration.origin_gain_custom = SavedField::Decoded {
        value: ctx.acquired_owner.origin_gain_custom,
    };
    owner.calibration.spectra_normal_to_data_peak = SavedField::Decoded {
        value: ctx.acquired_owner.normalization_to_peak,
    };
    owner.calibration.laser_powers = saved(common.lasers.laser_powers.clone());
    owner.calibration.laser_power_percentages =
        saved(common.lasers.laser_power_percentages.clone());
    if let Some(p) = &mut owner.height {
        p.channel_parameter_qc_gain_coefficients = saved(common.gains.height_qc.clone());
    }
    if let Some(p) = &mut owner.area {
        p.channel_parameter_qc_gain_coefficients = saved(common.gains.area_qc.clone());
    }
    for source in &config.sources {
        let refs = match &source.selection {
            SourceSelection::Control { sample_id } => native.sources.get(sample_id),
            SourceSelection::Library { setup_id } => native.libraries.get(setup_id),
            SourceSelection::OwnerBaseline => {
                return Err("Explicit native rebuild cannot retain an orphan owner source".into())
            }
        }
        .ok_or("Native source metadata is missing")?;
        let refs = adapt(refs.clone(), &common)?;
        let (pulse, index) = pulse_for(&refs, &source.source_name)?;
        let target = if refs.height.as_ref().is_some_and(|p| std::ptr::eq(p, pulse)) {
            owner.height.as_mut()
        } else {
            owner.area.as_mut()
        }
        .ok_or("Native owner pulse layout is absent")?;
        if target.channels != pulse.channels {
            return Err("Native source detector layout differs".into());
        }
        crate::native_af::insert_reference_row(target, pulse.spectra[index].clone());
    }
    if let Some(profile) = &native.af_profile {
        owner.unstained_controls.clear();
        for row in profile.unstained_controls.iter().filter(|r| r.selected) {
            let refs = adapt(
                native
                    .sources
                    .get(&row.sample_id)
                    .ok_or("Native unstained source metadata is missing")?
                    .clone(),
                &common,
            )?;
            if let Some(kind) = refs.unstained_controls.get(&row.name) {
                owner.unstained_controls.insert(row.name.clone(), *kind);
            }
            for (to, from) in [
                (&mut owner.height, &refs.height),
                (&mut owner.area, &refs.area),
            ] {
                if let (Some(to), Some(from)) = (to, from) {
                    if to.channels != from.channels {
                        return Err("Native unstained source detector layout differs".into());
                    }
                    to.backgrounds.extend(
                        from.backgrounds
                            .iter()
                            .filter(|b| b.unstained_owner.as_ref() == Some(&row.name))
                            .cloned(),
                    );
                }
            }
        }
    }
    if config.sources.is_empty() && native.af_profile.is_none() {
        // No donor ever invokes the owner acquisition wrapper. Native Apply
        // leaves a fresh empty RefSpectras with only its peak flag restored.
        owner.calibration = crate::ncf_spectral_calibration::SavedSpectralCalibration {
            spectra_normal_to_data_peak: SavedField::Decoded {
                value: ctx.acquired_owner.normalization_to_peak,
            },
            laser_powers: SavedField::Null,
            laser_power_percentages: SavedField::Null,
            linear_gain: SavedField::Decoded { value: false },
            origin_channel_gains: SavedField::Null,
            origin_gain_custom: SavedField::Decoded { value: false },
            channel_gains: SavedField::Null,
        };
        let empty_pulse = || SavedReferencePulse {
            channel_parameter_qc_gain_coefficients: SavedField::Null,
            channels: vec![],
            channel_parameters: vec![],
            channel_use_flags: None,
            spectra: vec![],
            backgrounds: vec![],
            archived_metadata_fields: vec![],
        };
        owner.height = Some(empty_pulse());
        owner.area = Some(empty_pulse());
        owner.disabled_dyes.clear();
        owner.archived_metadata_fields.clear();
        native.owner_reference = owner;
    } else {
        native.owner_reference =
            crate::ncf_spectral_owner::apply_use_flags(&owner, flags.as_ref())?;
    }
    if native.af_profile.is_some() {
        // Solver output order follows the rebuilt reference rows. The full
        // residual matrix retains its independent, named parameter order.
        let order: Vec<_> = [&native.owner_reference.height, &native.owner_reference.area]
            .into_iter()
            .flatten()
            .flat_map(|pulse| &pulse.spectra)
            .filter_map(|row| row.parameter.as_deref())
            .collect();
        config.sources.sort_by_key(|source| {
            order
                .iter()
                .position(|name| *name == source.source_name)
                .unwrap_or(usize::MAX)
        });
    }
    native.saved_library_sources.clear();
    ctx.source_selections = config
        .sources
        .iter()
        .map(|s| (s.source_name.clone(), s.selection.clone()))
        .collect();
    ctx.owner_rebuilt = true;
    native.rebuild = Some(ctx);
    crate::native_af::reconcile_active_owners(config);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn deleting_selected_nonwinning_qc_row_recalibrates_another_control_dye() {
        fn refs(dye: &str, values: [f64; 2], q1: f64) -> SavedReferenceSpectra {
            let pulse = |family: &str| {
                json!({
                    "channel_parameter_qc_gain_coefficients":{"status":"decoded","value":{format!("D0-{family}"):1.,format!("D1-{family}"):q1}},
                    "channels":["D0","D1"],"channel_parameters":[format!("D0-{family}"),format!("D1-{family}")],"channel_use_flags":[true,true],
                    "spectra":[{"calibration":{"origin_channel_gains":{"status":"null"},"origin_gain_custom":{"status":"decoded","value":false},"use_qc_gain_coefficients":{"status":"decoded","value":true}},"dye":dye,"parameter":format!("{dye}-{family}"),"values":values,"normalize_channel":if dye=="A" {"D0"} else {"D1"},"emission_channel":if dye=="A" {"D0"} else {"D1"},"auto_fluorescence":false,"unstained_owner":null,"archived_metadata_fields":[]}],
                    "backgrounds":[],"archived_metadata_fields":[]
                })
            };
            serde_json::from_value(json!({
                "calibration":{"spectra_normal_to_data_peak":{"status":"decoded","value":false},"linear_gain":{"status":"decoded","value":true},"channel_gains":{"status":"decoded","value":{"D0":1.,"D1":1.}},"origin_channel_gains":{"status":"null"},"origin_gain_custom":{"status":"decoded","value":false},"laser_powers":{"status":"null"},"laser_power_percentages":{"status":"null"}},
                "height":pulse("H"),"area":pulse("A"),"disabled_dyes":[],"unstained_controls":{},"active_unstained_owner":null,"archived_metadata_fields":[]
            })).unwrap()
        }
        let context = json!({"gains":{"linear_gain":true,"channel_gains":{"D0":1.,"D1":1.},"height_qc":null,"area_qc":null},"lasers":{"laser_powers":null,"laser_power_percentages":null}});
        let layout = |family: &str| json!({"channels":["D0","D1"],"channel_parameters":[format!("D0-{family}"),format!("D1-{family}")],"source_selection":{"status":"null"}});
        let sources = json!([
            {"source_name":"A-H","selection":{"kind":"control","sample_id":"a"},"role":"dye"},
            {"source_name":"B-H","selection":{"kind":"library","setup_id":"second-H"},"role":"dye"}
        ]);
        let snapshot = |id: &str, values: [f64; 2]| json!({"setup_id":format!("{id}-H"),"entry":{"id":id,"revision":1,"title":id,"role":"dye","material":"cells","detectors":["D0-H","D1-H"],"spectra":[{"source":{"name":"B-H","label":"B","range":1000},"values":values,"normalization":"fixed","normalization_detector":"D1-H","emission_detector":"D1-H"}]}});
        let mut cfg: SpecimenConfig = serde_json::from_value(json!({
            "name":"QC deletion","detectors":["D0-H","D1-H"],"sources":sources,"members":[],"solver":{"method":"ls"},
            "local_library":[snapshot("first",[0.2,1.]),snapshot("second",[0.3,1.])],
            "native_projection":{
                "owner_reference":refs("A",[1.,0.4],1.),"sources":{"a":refs("A",[1.,0.4],1.)},
                "libraries":{"first-H":refs("B",[0.2,1.],1.),"second-H":refs("B",[0.3,1.],2.)},
                "library_groups":{"first-H":"first","second-H":"second"},"common":context,"recipients":{"a":context},
                "rebuild":{
                    "first_acquired":context,
                    "acquired_owner":{"gain_target":context["gains"],"laser_target":context["lasers"],"origin_channel_gains":{"D0":1.,"D1":1.},"origin_gain_custom":false,"normalization_to_peak":false,"height_layout":layout("H"),"area_layout":layout("A"),"residual_layout":null},
                    "acquired_recipients":{"a":context},"library_order":["first","second"],"selected_libraries":["first","second"],
                    "source_selections":{"A-H":{"kind":"control","sample_id":"a"},"B-H":{"kind":"library","setup_id":"second-H"}},
                    "source_registry":{"controls":[{"native_id":1,"sample_id":"a","dye":"A","source_name":"A control","selected":true,"sources":["A-H"]}],"sample_order":["a"],"libraries":[
                        {"native_id":1,"group_id":"first","dye":"B","source_name":"B first","selected":true,"sources":{"B-H":"first-H"}},
                        {"native_id":2,"group_id":"second","dye":"B","source_name":"B second","selected":true,"sources":{"B-H":"second-H"}}
                    ]}
                }
            }
        })).unwrap();
        let original_control = cfg.native_projection.as_ref().unwrap().sources["a"].clone();
        let removed =
            crate::spectral_library_removal::remove_local_library(&mut cfg, "first-H").unwrap();
        assert!(
            removed.is_empty(),
            "the projected source names did not change"
        );
        let native = cfg.native_projection.as_ref().unwrap();
        assert_eq!(native.common.gains.height_qc.as_ref().unwrap()["D1-H"], 2.);
        assert_eq!(
            native.sources["a"], original_control,
            "raw control reference stays immutable"
        );
        let (values, _) = native
            .column(
                &SourceSelection::Control {
                    sample_id: "a".into(),
                },
                "A-H",
                None,
                &["D0-H".into(), "D1-H".into()],
                Some("a"),
                false,
            )
            .unwrap();
        // Independent ratio: [1,.4] * [1/1,2/1], fixed D0 normalization.
        assert_eq!(values, vec![1., 0.8]);
        assert_eq!(cfg.local_library[0].entry.spectra[0].values, vec![0.3, 1.]);
    }
}
