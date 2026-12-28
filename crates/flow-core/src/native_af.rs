//! Explicit native unstained identities and saved AF population ownership.
//! Existing acquired references are authoritative; these bindings do not imply
//! that native population fitting or setup editing has been reconstructed.
use crate::{
    ncf_spectral::SavedReferenceSpectra,
    spectral_native_projection::NativeSpectralProjection,
    spectral_specimen::{SourceRole, SpecimenConfig, UnstainedOwner},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeUnstainedControl {
    pub sample_id: String,
    pub name: String,
    pub selected: bool,
    pub af_sources: Vec<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeAfBinding {
    pub dye: String,
    pub sources: Vec<String>,
    pub positive_sample_id: String,
    pub positive_gate_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub negative_sample_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub negative_gate_name: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeAfProfile {
    /// Original CompSetup unstained-row order, separate from dye candidates.
    pub unstained_controls: Vec<NativeUnstainedControl>,
    /// Original AF CompSetup order. Positive ownership may be one-to-many.
    pub bindings: Vec<NativeAfBinding>,
    pub spectral_background_enabled: bool,
    /// Native null permits automatic fallback; an explicit empty identity does
    /// not. Member ownership alone cannot represent that distinction.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub explicit_empty_active_samples: Vec<String>,
}
impl NativeAfProfile {
    pub fn control(&self, id: &str) -> Option<&NativeUnstainedControl> {
        self.unstained_controls.iter().find(|r| r.sample_id == id)
    }
    pub(crate) fn validate(
        &self,
        n: &NativeSpectralProjection,
        c: &SpecimenConfig,
    ) -> Result<(), String> {
        let bad = || {
            "Native AF profile requires complete, consistent acquired unstained ownership"
                .to_string()
        };
        if self.unstained_controls.is_empty()
            || self.unstained_controls.len() > 10000
            || self.bindings.len() > 1024
            || !c.paired
        {
            return Err(bad());
        }
        if self
            .explicit_empty_active_samples
            .iter()
            .collect::<BTreeSet<_>>()
            .len()
            != self.explicit_empty_active_samples.len()
            || self.explicit_empty_active_samples.iter().any(|id| {
                !c.members
                    .iter()
                    .any(|m| &m.sample_id == id && m.active_unstained_owner.is_none())
            })
        {
            return Err(bad());
        }
        let mut ids = BTreeSet::new();
        let mut names = BTreeSet::new();
        let mut outputs = BTreeSet::new();
        for r in &self.unstained_controls {
            if r.sample_id.is_empty()
                || r.name.is_empty()
                || !ids.insert(&r.sample_id)
                || !names.insert(&r.name)
            {
                return Err(bad());
            }
            let member = c
                .members
                .iter()
                .find(|m| m.sample_id == r.sample_id)
                .ok_or_else(bad)?;
            let refs = n.sources.get(&r.sample_id).ok_or_else(bad)?;
            if !refs.unstained_controls.contains_key(&r.name)
                || member.own_sources.iter().collect::<BTreeSet<_>>()
                    != r.af_sources.iter().collect()
                || r.af_sources.iter().collect::<BTreeSet<_>>().len() != r.af_sources.len()
                || !member.overrides.is_empty()
                || !member.residual_overrides.is_empty()
                || member.implicit_self_sources
                || n.rebuild
                    .as_ref()
                    .and_then(|x| x.source_registry.as_ref())
                    .is_some_and(|reg| reg.controls.iter().any(|x| x.sample_id == r.sample_id))
            {
                return Err(bad());
            }
            for name in &r.af_sources {
                let rows: Vec<_> = [&refs.height, &refs.area]
                    .into_iter()
                    .flatten()
                    .flat_map(|p| &p.spectra)
                    .filter(|s| s.parameter.as_ref() == Some(name))
                    .collect();
                if rows.len() != 1
                    || rows[0].auto_fluorescence != Some(true)
                    || rows[0].unstained_owner.as_ref() != Some(&r.name)
                    || !outputs.insert(name)
                {
                    return Err(bad());
                }
            }
        }
        let mut bound = BTreeSet::new();
        let mut dyes = BTreeSet::new();
        for b in &self.bindings {
            let owner = self.control(&b.positive_sample_id).ok_or_else(bad)?;
            if b.dye.is_empty()
                || !dyes.insert(&b.dye)
                || b.sources.is_empty()
                || b.positive_gate_name.is_empty()
                || b.negative_sample_id.is_some() != b.negative_gate_name.is_some()
                || b.negative_sample_id
                    .as_ref()
                    .is_some_and(|id| self.control(id).is_none())
                || b.negative_gate_name.as_ref().is_some_and(|s| s.is_empty())
            {
                return Err(bad());
            }
            for source in &b.sources {
                if !owner.af_sources.contains(source)
                    || !bound.insert(source)
                    || ![format!("{}-H", b.dye), format!("{}-A", b.dye)].contains(source)
                {
                    return Err(bad());
                }
            }
        }
        if outputs != bound {
            return Err(bad());
        }
        // Profile admission is evidence-based: it cannot turn unknown/mislabelled
        // archived spectra into ordinary dyes merely by adding an AF flag.
        for refs in std::iter::once(&n.owner_reference)
            .chain(n.sources.values())
            .chain(n.libraries.values())
        {
            for pulse in [&refs.height, &refs.area].into_iter().flatten() {
                for spectrum in &pulse.spectra {
                    match spectrum.auto_fluorescence {
                        Some(false) => {}
                        Some(true) => {
                            if !self.bindings.iter().any(|b| {
                                spectrum.dye.as_ref() == Some(&b.dye)
                                    && spectrum
                                        .parameter
                                        .as_ref()
                                        .is_some_and(|s| b.sources.contains(s))
                                    && self.control(&b.positive_sample_id).is_some_and(|r| {
                                        spectrum.unstained_owner.as_ref() == Some(&r.name)
                                    })
                            }) {
                                return Err(bad());
                            }
                        }
                        None => return Err(bad()),
                    }
                }
                if pulse.backgrounds.iter().any(|b| {
                    b.unstained_owner
                        .as_ref()
                        .is_none_or(|name| !names.contains(name))
                }) {
                    return Err(bad());
                }
            }
        }
        for s in &c.sources {
            let binding = self
                .bindings
                .iter()
                .find(|b| b.sources.contains(&s.source_name));
            if s.role != SourceRole::Af {
                if binding.is_some() {
                    return Err(bad());
                }
                continue;
            }
            let Some(UnstainedOwner::Sample { sample_id }) = &s.unstained_owner else {
                return Err(bad());
            };
            if binding.is_none_or(|b| &b.positive_sample_id != sample_id) {
                return Err(bad());
            }
            if !matches!(
                &s.selection,
                crate::spectral_specimen::SourceSelection::OwnerBaseline
            ) && s.selection
                != (crate::spectral_specimen::SourceSelection::Control {
                    sample_id: sample_id.clone(),
                })
            {
                return Err(bad());
            }
        }
        for m in &c.members {
            if let Some(owner) = &m.active_unstained_owner {
                let UnstainedOwner::Sample { sample_id } = owner else {
                    return Err(bad());
                };
                if self.control(sample_id).is_none() {
                    return Err(bad());
                }
            }
        }
        // Library unstained lifecycle is a separate contract, not a dye row.
        if c.local_library.iter().any(|l| l.entry.role == "unstained") {
            return Err(
                "Native unstained library operations require identity migration support".into(),
            );
        }
        Ok(())
    }
}

pub(crate) fn profile(c: &SpecimenConfig) -> Option<&NativeAfProfile> {
    c.native_projection.as_ref()?.af_profile.as_ref()
}

impl NativeSpectralProjection {
    /// Saved acquired background, adapted independently in the same native
    /// common/recipient frames as references. No population refit is implied.
    pub(crate) fn af_background(
        &self,
        owner: Option<&UnstainedOwner>,
        recipient: Option<&str>,
        detectors: &[String],
    ) -> Result<Option<Vec<f64>>, String> {
        let Some(profile) = &self.af_profile else {
            return Ok(None);
        };
        // The setup flag controls generation, not consumption of an already
        // saved reference. Native consumption uses active identity and AF state.
        let Some(UnstainedOwner::Sample { sample_id }) = owner else {
            return Ok(None);
        };
        let row = profile
            .control(sample_id)
            .ok_or("Native active unstained owner is missing")?;
        let mut refs = self.owner_reference.clone();
        // Use the accepted owner's saved background, not a new local median.
        if let Some(id) = recipient {
            refs = super::spectral_native_projection::adapt(
                refs,
                self.recipients
                    .get(id)
                    .ok_or("Native background recipient calibration is missing")?,
            )?;
        }
        background_values(&refs, &row.name, detectors)
    }
}
pub(crate) fn background_values(
    refs: &SavedReferenceSpectra,
    owner: &str,
    detectors: &[String],
) -> Result<Option<Vec<f64>>, String> {
    let mut values = Vec::with_capacity(detectors.len());
    let mut found = false;
    for detector in detectors {
        let pulse = [&refs.height, &refs.area]
            .into_iter()
            .flatten()
            .find(|p| p.channel_parameters.contains(detector))
            .ok_or("Native background detector layout is missing")?;
        let rows: Vec<_> = pulse
            .backgrounds
            .iter()
            .filter(|b| b.unstained_owner.as_deref() == Some(owner))
            .collect();
        if rows.len() > 1 {
            return Err("Native background identity is duplicated".into());
        }
        let Some(row) = rows.first() else {
            values.push(0.);
            continue;
        };
        let cells = row
            .values
            .as_ref()
            .ok_or("Native saved background values are unavailable")?;
        if cells.len() != pulse.channel_parameters.len() || cells.iter().any(|v| !v.is_finite()) {
            return Err("Native saved background dimensions are invalid".into());
        }
        found = true;
        values.push(
            cells[pulse
                .channel_parameters
                .iter()
                .position(|p| p == detector)
                .unwrap()],
        );
    }
    Ok(found.then_some(values))
}

pub(crate) fn dialog_context(config: &SpecimenConfig, target: Option<&str>) -> serde_json::Value {
    let p = profile(config);
    let unstained = target.and_then(|id| p.and_then(|p| p.control(id)));
    let own: Vec<_> = target
        .and_then(|id| config.members.iter().find(|m| m.sample_id == id))
        .map(|m| m.own_sources.clone())
        .unwrap_or_default();
    serde_json::json!({"kind":if target.is_none() {"specimen"} else if unstained.is_some() {"unstained"} else {"dye"},
        "source_choices_enabled":unstained.is_none(),"owned_sources":own,
        "unstained_controls":p.map(|p| &p.unstained_controls).cloned().unwrap_or_default()})
}

/// Preserve native reference insertion order independently of residual axes.
/// Existing parameters keep their slot; new AF columns enter immediately after
/// the first AF column (or first when none exists), while dyes append.
pub(crate) fn insert_reference_row(
    pulse: &mut crate::ncf_spectral::SavedReferencePulse,
    row: crate::ncf_spectral::SavedSpectrum,
) {
    if let Some(index) = pulse
        .spectra
        .iter()
        .position(|old| old.parameter == row.parameter)
    {
        pulse.spectra[index] = row;
    } else if row.auto_fluorescence == Some(true) {
        let index = pulse
            .spectra
            .iter()
            .position(|old| old.auto_fluorescence == Some(true))
            .map_or(0, |first| first + 1);
        pulse.spectra.insert(index, row);
    } else {
        pulse.spectra.push(row);
    }
}

/// Source Apply can invalidate the old active background identity. Residual-only
/// changes never call this transition; unstained controls retain their identity.
pub(crate) fn reconcile_active_owners(config: &mut SpecimenConfig) {
    use crate::spectral_choices::Material;
    let Some(native) = config.native_projection.as_mut() else {
        return;
    };
    let Some(profile) = native.af_profile.as_ref() else {
        return;
    };
    if native
        .owner_reference
        .active_unstained_owner
        .as_ref()
        .is_some_and(|name| !native.owner_reference.unstained_controls.contains_key(name))
    {
        native.owner_reference.active_unstained_owner = None;
    }
    if !profile.spectral_background_enabled {
        return;
    }
    let first = |material| {
        profile
            .unstained_controls
            .iter()
            .find(|r| r.selected && config.control_materials.get(&r.sample_id) == Some(&material))
            .map(|r| UnstainedOwner::Sample {
                sample_id: r.sample_id.clone(),
            })
    };
    let cells = first(Material::Cells);
    let beads = first(Material::Beads);
    let registry = native
        .rebuild
        .as_ref()
        .and_then(|r| r.source_registry.as_ref());
    for member in &mut config.members {
        if profile
            .explicit_empty_active_samples
            .contains(&member.sample_id)
            || !registry.is_some_and(|r| r.controls.iter().any(|c| c.sample_id == member.sample_id))
        {
            continue;
        }
        let still_present = member.active_unstained_owner.as_ref().is_some_and(|owner| {
            let UnstainedOwner::Sample { sample_id } = owner else {
                return false;
            };
            profile.control(sample_id).is_some_and(|r| {
                native
                    .owner_reference
                    .unstained_controls
                    .contains_key(&r.name)
            })
        });
        if still_present {
            continue;
        }
        match config.control_materials.get(&member.sample_id) {
            Some(Material::Cells) => {
                member.active_unstained_owner = cells.clone().or_else(|| beads.clone())
            }
            Some(Material::Beads) => member.active_unstained_owner = beads.clone(),
            _ => {}
        }
    }
}

/// Native mode 3 uses LS for a square pulse independently of the other pulse.
/// Its saved-source WLS branch has zero addback only for overdetermined pulses.
pub(crate) fn background_addback(
    method: &str,
    detectors: &[String],
    sources: &[String],
    normalization: &[Option<usize>],
    background: &[f64],
) -> Vec<f64> {
    sources
        .iter()
        .zip(normalization)
        .map(|(source, index)| {
            let family = source.rsplit_once('-').map(|(_, family)| family);
            let same_family =
                |name: &&String| name.rsplit_once('-').map(|(_, family)| family) == family;
            let square = detectors.iter().filter(same_family).count()
                == sources.iter().filter(same_family).count();
            if method == "ls" || (method == "wls_event" && square) {
                index.map_or(0., |index| background[index])
            } else {
                0.
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn config() -> SpecimenConfig {
        let missing = json!({"status":"missing"});
        let pulse = |family: &str| {
            json!({
                "channels":["D0"], "channel_parameters":[format!("D0-{family}")],
                "channel_use_flags":[true], "channel_parameter_qc_gain_coefficients":missing,
                "spectra":[{"dye":"AF", "parameter":format!("AF-{family}"),
                    "values":[1.], "normalize_channel":"D0", "emission_channel":"D0",
                    "auto_fluorescence":true, "unstained_owner":"Unstained",
                    "calibration":{"origin_channel_gains":missing, "origin_gain_custom":missing,
                        "use_qc_gain_coefficients":missing}, "archived_metadata_fields":[]}],
                "backgrounds":[], "archived_metadata_fields":[]
            })
        };
        let refs = json!({
            "height":pulse("H"), "area":pulse("A"), "disabled_dyes":[],
            "unstained_controls":{"Unstained":1}, "active_unstained_owner":"Unstained",
            "calibration":{"spectra_normal_to_data_peak":missing, "linear_gain":missing,
                "channel_gains":missing, "origin_channel_gains":missing,
                "origin_gain_custom":missing, "laser_powers":missing,
                "laser_power_percentages":missing}, "archived_metadata_fields":[]
        });
        let context = json!({"gains":{"linear_gain":true,"channel_gains":{"D0":100.},
            "height_qc":null,"area_qc":null},"lasers":{"laser_powers":null,"laser_power_percentages":null}});
        serde_json::from_value(json!({
            "name":"AF ownership", "paired":true, "detectors":["D0-H","D0-A"],
            "sources":[
                {"source_name":"AF-H","role":"af","unstained_owner":{"kind":"sample","sample_id":"u"},"selection":{"kind":"owner_baseline"}},
                {"source_name":"AF-A","role":"af","unstained_owner":{"kind":"sample","sample_id":"u"},"selection":{"kind":"owner_baseline"}}
            ],
            "members":[{"sample_id":"u","own_sources":["AF-H","AF-A"],"implicit_self_sources":false}],
            "solver":{"method":"ls"},
            "native_projection":{"owner_reference":refs,"sources":{"u":refs},"libraries":{},
                "common":context,"recipients":{"u":context},
                "af_profile":{"unstained_controls":[{"sample_id":"u","name":"Unstained","selected":false,"af_sources":["AF-H","AF-A"]}],
                    "bindings":[{"dye":"AF","sources":["AF-H","AF-A"],"positive_sample_id":"u","positive_gate_name":"All"}],
                    "spectral_background_enabled":true}}
        })).unwrap()
    }

    fn validate(config: &SpecimenConfig) -> Result<(), String> {
        let native = config.native_projection.as_ref().unwrap();
        native.af_profile.as_ref().unwrap().validate(native, config)
    }

    #[test]
    fn unselected_native_af_cannot_override_owner_residual_publication() {
        let mut config = config();
        validate(&config).unwrap();
        config.members[0]
            .residual_overrides
            .push(crate::spectral_specimen::ResidualOverride {
                source_name: "AF-H".into(),
                selection: crate::spectral_specimen::ResidualSelection::Control {
                    sample_id: "u".into(),
                },
            });
        assert!(validate(&config).is_err());
    }

    #[test]
    fn bound_native_af_cannot_be_relabelled_as_dye_or_change_owner() {
        let original = config();
        validate(&original).unwrap();
        let mut relabelled = original.clone();
        relabelled.sources[0].role = SourceRole::Dye;
        relabelled.sources[0].unstained_owner = None;
        assert!(validate(&relabelled).is_err());
        let mut wrong_owner = original;
        wrong_owner.sources[0].unstained_owner = Some(UnstainedOwner::Sample {
            sample_id: "other".into(),
        });
        assert!(validate(&wrong_owner).is_err());
    }

    #[test]
    fn inactive_native_af_binding_may_remain_latent() {
        let mut config = config();
        config.sources.clear();
        validate(&config).unwrap();
    }
    #[test]
    fn square_pulses_use_ls_addback_independently() {
        let detectors = ["D0-H", "D1-H", "D0-A", "D1-A"].map(String::from);
        let sources = ["X-H", "Y-H", "X-A"].map(String::from);
        let normal = [Some(0), Some(1), Some(2)];
        let bg = [-2., 3., 4., -6.];
        assert_eq!(
            background_addback("wls_event", &detectors, &sources, &normal, &bg),
            vec![-2., 3., 0.]
        );
        assert_eq!(
            background_addback("ls", &detectors, &sources, &normal, &bg),
            vec![-2., 3., 4.]
        );
    }
    fn fallback_config() -> SpecimenConfig {
        let mut config = config();
        config.members[0].active_unstained_owner = Some(UnstainedOwner::Sample {
            sample_id: "u".into(),
        });
        config.members.push(
            serde_json::from_value(json!({"sample_id":"dye","own_sources":["X-H","X-A"],
            "active_unstained_owner":{"kind":"sample","sample_id":"u"}}))
            .unwrap(),
        );
        use crate::spectral_choices::Material;
        config.control_materials.extend([
            ("dye".into(), Material::Cells),
            ("c1".into(), Material::Cells),
            ("c2".into(), Material::Cells),
            ("b".into(), Material::Beads),
        ]);
        let native = config.native_projection.as_mut().unwrap();
        native.owner_reference.unstained_controls = [
            ("Cells first".into(), 1),
            ("Cells second".into(), 1),
            ("Beads".into(), 2),
        ]
        .into();
        let profile = native.af_profile.as_mut().unwrap();
        profile.unstained_controls.extend([
            NativeUnstainedControl {
                sample_id: "c1".into(),
                name: "Cells first".into(),
                selected: true,
                af_sources: vec![],
            },
            NativeUnstainedControl {
                sample_id: "c2".into(),
                name: "Cells second".into(),
                selected: true,
                af_sources: vec![],
            },
            NativeUnstainedControl {
                sample_id: "b".into(),
                name: "Beads".into(),
                selected: true,
                af_sources: vec![],
            },
        ]);
        let context = serde_json::to_value(&native.common).unwrap();
        native.rebuild = Some(serde_json::from_value(json!({
            "first_acquired":context,"acquired_owner":{"gain_target":context["gains"],"laser_target":context["lasers"],
                "origin_channel_gains":null,"origin_gain_custom":false,"normalization_to_peak":false,
                "height_layout":null,"area_layout":null,"residual_layout":null},
            "acquired_recipients":{},"library_order":[],"selected_libraries":[],"source_selections":{},
            "source_registry":{"controls":[{"native_id":1,"sample_id":"dye","dye":"X","source_name":"Dye","selected":true,"sources":["X-H","X-A"]}],
                "sample_order":["u","dye"],"libraries":[]}
        })).unwrap());
        config
    }

    fn active<'a>(config: &'a SpecimenConfig, id: &str) -> Option<&'a str> {
        match &config
            .members
            .iter()
            .find(|m| m.sample_id == id)
            .unwrap()
            .active_unstained_owner
        {
            Some(UnstainedOwner::Sample { sample_id }) => Some(sample_id),
            _ => None,
        }
    }

    #[test]
    fn active_background_fallback_distinguishes_null_empty_and_generation_preference() {
        let mut null = fallback_config();
        null.members[1].active_unstained_owner = None;
        reconcile_active_owners(&mut null);
        assert_eq!(active(&null, "dye"), Some("c1"));
        assert_eq!(
            active(&null, "u"),
            Some("u"),
            "unstained identity is independent"
        );
        assert_eq!(
            null.native_projection
                .as_ref()
                .unwrap()
                .owner_reference
                .active_unstained_owner,
            None
        );

        let mut empty = fallback_config();
        empty.members[1].active_unstained_owner = None;
        empty
            .native_projection
            .as_mut()
            .unwrap()
            .af_profile
            .as_mut()
            .unwrap()
            .explicit_empty_active_samples
            .push("dye".into());
        reconcile_active_owners(&mut empty);
        assert_eq!(active(&empty, "dye"), None);

        let mut disabled = fallback_config();
        disabled
            .native_projection
            .as_mut()
            .unwrap()
            .af_profile
            .as_mut()
            .unwrap()
            .spectral_background_enabled = false;
        reconcile_active_owners(&mut disabled);
        assert_eq!(active(&disabled, "dye"), Some("u"));
    }

    #[test]
    fn active_background_fallback_is_material_ordered_and_requires_selected_candidates() {
        use crate::spectral_choices::Material;
        let mut cells = fallback_config();
        reconcile_active_owners(&mut cells);
        assert_eq!(active(&cells, "dye"), Some("c1"));
        let mut beads = fallback_config();
        beads
            .control_materials
            .insert("dye".into(), Material::Beads);
        reconcile_active_owners(&mut beads);
        assert_eq!(active(&beads, "dye"), Some("b"));
        let mut fallback = fallback_config();
        for row in &mut fallback
            .native_projection
            .as_mut()
            .unwrap()
            .af_profile
            .as_mut()
            .unwrap()
            .unstained_controls
        {
            row.selected = row.sample_id == "b";
        }
        reconcile_active_owners(&mut fallback);
        assert_eq!(active(&fallback, "dye"), Some("b"));
        let mut no_beads = fallback_config();
        no_beads
            .control_materials
            .insert("dye".into(), Material::Beads);
        no_beads
            .native_projection
            .as_mut()
            .unwrap()
            .af_profile
            .as_mut()
            .unwrap()
            .unstained_controls
            .iter_mut()
            .find(|r| r.sample_id == "b")
            .unwrap()
            .selected = false;
        reconcile_active_owners(&mut no_beads);
        assert_eq!(
            active(&no_beads, "dye"),
            None,
            "beads must not fall back to cells"
        );
        let mut no_candidate = fallback_config();
        for row in &mut no_candidate
            .native_projection
            .as_mut()
            .unwrap()
            .af_profile
            .as_mut()
            .unwrap()
            .unstained_controls
        {
            row.selected = false;
        }
        reconcile_active_owners(&mut no_candidate);
        assert_eq!(active(&no_candidate, "dye"), None);
        let mut unknown = fallback_config();
        unknown
            .control_materials
            .insert("dye".into(), Material::Unknown);
        reconcile_active_owners(&mut unknown);
        assert_eq!(active(&unknown, "dye"), Some("u"));
    }
}
