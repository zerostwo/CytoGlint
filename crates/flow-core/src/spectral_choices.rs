//! Material-scoped background defaults and read-only candidate comparisons.
use crate::{
    session::Session,
    spectral_library::LibraryEntry,
    spectral_specimen::{
        SourceRole, SourceSelection, SpecimenConfig, SpecimenMember, UnstainedOwner,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Material {
    Cells,
    Beads,
    #[default]
    Unknown,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BackgroundPolicy {
    Automatic,
    None,
    Explicit,
}

impl SpecimenMember {
    pub fn background_policy(&self) -> BackgroundPolicy {
        self.background_policy
            .unwrap_or(if self.active_unstained_owner.is_some() {
                BackgroundPolicy::Explicit
            } else {
                BackgroundPolicy::None
            })
    }
}
/// Review result for an automatic owner transition; no extra persisted schema state.
#[derive(Clone, Debug, Serialize)]
pub struct OwnerResolution {
    pub sample_id: String,
    pub policy: BackgroundPolicy,
    pub owner: Option<UnstainedOwner>,
    pub reset: bool,
    pub reenabled_sources: Vec<String>,
    pub disabled_sources: Vec<String>,
}
impl SpecimenConfig {
    fn material(&self, sample: &str) -> Material {
        self.control_materials
            .get(sample)
            .copied()
            .unwrap_or_default()
    }
    /// A paired H/A declaration is one physical dye, independent of stored order.
    fn control_dye(&self, member: &SpecimenMember) -> Result<String, String> {
        let mut names = Vec::new();
        for name in &member.own_sources {
            if !self
                .sources
                .iter()
                .any(|s| &s.source_name == name && s.role == SourceRole::Dye)
            {
                return Err("Material defaults require a single-dye control member".into());
            }
            names.push(name.as_str());
        }
        if names.len() == 1 {
            return Ok(if self.paired {
                names[0]
                    .strip_suffix("-H")
                    .or_else(|| names[0].strip_suffix("-A"))
                    .unwrap_or(names[0])
            } else {
                names[0]
            }
            .into());
        }
        if self.paired && names.len() == 2 {
            for (h, a) in [(names[0], names[1]), (names[1], names[0])] {
                if let (Some(h), Some(a)) = (h.strip_suffix("-H"), a.strip_suffix("-A")) {
                    if !h.is_empty() && h == a {
                        return Ok(h.into());
                    }
                }
            }
        }
        Err("Material defaults require a single-dye control member".into())
    }
    fn owner_exists(&self, owner: &UnstainedOwner) -> bool {
        match owner {
            UnstainedOwner::Sample { sample_id } => {
                self.backgrounds.iter().any(|b| &b.sample_id == sample_id)
            }
            UnstainedOwner::Library { setup_id } => self
                .local_library
                .iter()
                .any(|l| &l.setup_id == setup_id && l.entry.role == "unstained"),
        }
    }
    fn default_owner(&self, member: &SpecimenMember) -> Option<UnstainedOwner> {
        let first = |material: Material| {
            self.backgrounds
                .iter()
                .find(|b| self.material(&b.sample_id) == material)
                .map(|b| UnstainedOwner::Sample {
                    sample_id: b.sample_id.clone(),
                })
                .or_else(|| {
                    self.local_library
                        .iter()
                        .find(|l| {
                            l.entry.role == "unstained"
                                && l.entry.material
                                    == match material {
                                        Material::Cells => "cells",
                                        Material::Beads => "beads",
                                        Material::Unknown => "unknown",
                                    }
                        })
                        .map(|l| UnstainedOwner::Library {
                            setup_id: l.setup_id.clone(),
                        })
                })
        };
        match self.material(&member.sample_id) {
            Material::Cells => first(Material::Cells).or_else(|| first(Material::Beads)),
            Material::Beads => first(Material::Beads),
            Material::Unknown => None,
        }
    }
    pub fn resolved_owner(
        &self,
        member: &SpecimenMember,
    ) -> Result<Option<UnstainedOwner>, String> {
        match member.background_policy() {
            BackgroundPolicy::None => Ok(None),
            BackgroundPolicy::Explicit => member
                .active_unstained_owner
                .clone()
                .map(Some)
                .ok_or_else(|| "Explicit background policy requires an owner".into()),
            BackgroundPolicy::Automatic => {
                self.control_dye(member)?;
                // Eligibility transitions are evaluated by normalize_owner_defaults.
                // Reads/imports/refits retain an already resolved identity without resetting AF flags.
                Ok(member
                    .active_unstained_owner
                    .clone()
                    .filter(|o| self.owner_exists(o))
                    .or_else(|| self.default_owner(member)))
            }
        }
    }
    fn retain_owner(
        &self,
        old: &Self,
        prior: &SpecimenMember,
        member: &SpecimenMember,
        owner: &UnstainedOwner,
    ) -> bool {
        let before = old.material(&prior.sample_id);
        let after = self.material(&member.sample_id);
        match owner {
            UnstainedOwner::Library { .. } => before == after && self.owner_exists(owner),
            UnstainedOwner::Sample { sample_id } => {
                if !self.owner_exists(owner) {
                    return false;
                }
                let new_owner = self.material(sample_id);
                if before != after {
                    return new_owner == after;
                }
                if !old.owner_exists(owner) {
                    return false;
                }
                let old_owner = old.material(sample_id);
                ((after == Material::Cells || old_owner == after) && new_owner == old_owner)
                    || (new_owner != old_owner && new_owner == after)
            }
        }
    }
    /// Normalize only reviewed setup edits. Refresh/import callers must not invoke this.
    pub fn normalize_owner_defaults(
        &mut self,
        old: Option<&Self>,
    ) -> Result<Vec<OwnerResolution>, String> {
        if self.members.iter().any(|member| {
            member
                .disabled_sources
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len()
                != member.disabled_sources.len()
        }) {
            return Err("Disabled sources must be unique specimen source names".into());
        }
        let mut decisions = Vec::new();
        for i in 0..self.members.len() {
            let member = &self.members[i];
            let policy = member.background_policy();
            let mut reset = false;
            let owner = if policy == BackgroundPolicy::Automatic {
                let dye = self.control_dye(member)?;
                let retained = old
                    .and_then(|old| {
                        old.members
                            .iter()
                            .find(|m| m.sample_id == member.sample_id)
                            .map(|prior| (old, prior))
                    })
                    .filter(|(old, prior)| {
                        prior.background_policy() == BackgroundPolicy::Automatic
                            && old.control_dye(prior).ok().as_ref() == Some(&dye)
                    })
                    .and_then(|(old, prior)| {
                        old.resolved_owner(prior)
                            .ok()
                            .flatten()
                            .filter(|owner| self.retain_owner(old, prior, member, owner))
                    });
                reset = retained.is_none();
                retained.or_else(|| self.default_owner(member))
            } else {
                self.resolved_owner(member)?
            };
            let enabled = if reset {
                self.sources
                    .iter()
                    .filter(|s| {
                        s.role == SourceRole::Af && owner.is_some() && s.unstained_owner == owner
                            // Reset mutates existing AF declarations before copying flags;
                            // a newly declared AF keeps its submitted enabled state.
                            && old.is_some_and(|old| old.members.iter().any(|m| m.sample_id == member.sample_id)
                                && old.sources.iter().any(|prior| {
                                prior.role == SourceRole::Af
                                    && prior.source_name == s.source_name
                                    && prior.unstained_owner == owner
                            }))
                    })
                    .map(|s| s.source_name.clone())
                    .collect::<Vec<_>>()
            } else {
                vec![]
            };
            let member = &mut self.members[i];
            let reenabled_sources = member
                .disabled_sources
                .iter()
                .filter(|name| enabled.contains(name))
                .cloned()
                .collect();
            member
                .disabled_sources
                .retain(|name| !enabled.contains(name));
            if policy == BackgroundPolicy::Automatic {
                member.active_unstained_owner = owner.clone();
            }
            decisions.push(OwnerResolution {
                sample_id: member.sample_id.clone(),
                policy,
                owner,
                reset,
                reenabled_sources,
                disabled_sources: member.disabled_sources.clone(),
            });
        }
        Ok(decisions)
    }
}
/// Scaled norms avoid overflow/underflow. Unknown, zero and nonfinite vectors have no score.
pub fn cosine(a: &[f64], b: &[f64]) -> Option<f64> {
    if a.is_empty() || a.len() != b.len() || a.iter().chain(b).any(|x| !x.is_finite()) {
        return None;
    }
    let ma = a.iter().fold(0_f64, |m, x| m.max(x.abs()));
    let mb = b.iter().fold(0_f64, |m, x| m.max(x.abs()));
    if ma == 0. || mb == 0. {
        return None;
    }
    let (dot, aa, bb) = a.iter().zip(b).fold((0., 0., 0.), |(dot, aa, bb), (x, y)| {
        let x = x / ma;
        let y = y / mb;
        (dot + x * y, aa + x * x, bb + y * y)
    });
    Some((dot / (aa.sqrt() * bb.sqrt())).clamp(-1., 1.))
}
pub fn vector_basis(detectors: &[String]) -> &'static str {
    if detectors.is_empty() {
        return "unknown";
    }
    if detectors.iter().all(|n| n.ends_with("-H")) {
        "height"
    } else if detectors.iter().all(|n| n.ends_with("-A")) {
        "area"
    } else {
        "mixed_or_unknown"
    }
}
fn library_vector(
    entry: &LibraryEntry,
    c: &SpecimenConfig,
    source: &str,
) -> Result<Vec<f64>, String> {
    let detectors = c.source_detectors(source)?;
    let mut entry = entry.clone();
    entry.background = None;
    entry.background_use_qc_gain = false;
    entry.background_qc_families = None;
    entry.spectra.retain(|s| s.source.name == source);
    let adapted = c.adapt_reference_on(&entry, None, &detectors)?;
    // Unknown instrument/gain/laser basis must never turn into a compatibility claim.
    let declared = |cal: Option<&crate::spectral_library::Calibration>| {
        cal.is_some_and(|v| {
            v.instrument_type
                .as_ref()
                .is_some_and(|s| !s.trim().is_empty())
                && v.laser_powers.as_ref().is_some_and(|m| !m.is_empty())
                && v.gain_mode.is_some()
                && v.gains.is_some()
        })
    };
    if !adapted.diagnostics.is_empty()
        || !declared(entry.calibration.as_ref())
        || !declared(c.target_calibration.as_ref())
    {
        return Err("Reference calibration is unverified".into());
    }
    if !matches!(vector_basis(&detectors), "height" | "area") {
        return Err("Reference vector basis is mixed or unknown".into());
    }
    adapted
        .spectra
        .iter()
        .find(|s| s.source.name == source)
        .map(|s| s.values.clone())
        .ok_or_else(|| "Matching reference spectrum is unavailable".into())
}
impl Session {
    /// Shared request hydration keeps library imports and owner decisions identical in preview/apply.
    pub(crate) fn prepare_specimen_choice_draft(
        &self,
        payload: Value,
    ) -> Result<
        (
            Option<String>,
            SpecimenConfig,
            Option<crate::spectral_organization::SpectralOrganization>,
        ),
        String,
    > {
        let (id, mut config, organization) =
            self.prepare_specimen_choice_draft_internal(payload, false)?;
        if let Some(old) = id
            .as_ref()
            .and_then(|id| self.spectral_specimens.iter().find(|g| &g.id == id))
        {
            if let Some(prepared) = self.prepare_native_config_sources(old, config.clone())? {
                config = prepared.config;
            }
        }
        Ok((id, config, organization))
    }

    pub(crate) fn prepare_specimen_choice_draft_internal(
        &self,
        mut payload: Value,
        trusted_native_library_rebuild: bool,
    ) -> Result<
        (
            Option<String>,
            SpecimenConfig,
            Option<crate::spectral_organization::SpectralOrganization>,
        ),
        String,
    > {
        crate::spectral_specimen::migrate_config(&mut payload)?;
        let object = payload.as_object_mut().ok_or("Invalid specimen request")?;
        let id: Option<String> = serde_json::from_value(object.remove("id").unwrap_or(Value::Null))
            .map_err(|e| e.to_string())?;
        let organization = object
            .remove("organization")
            .map(serde_json::from_value)
            .transpose()
            .map_err(|e| e.to_string())?;
        let previous = id
            .as_ref()
            .map(|id| {
                self.spectral_specimens
                    .iter()
                    .find(|g| &g.id == id)
                    .ok_or("Spectral specimen does not exist")
            })
            .transpose()?;
        if !object.contains_key("residual_sparse_publication") {
            object.insert(
                "residual_sparse_publication".into(),
                json!(previous.is_none_or(|old| old.config.residual_sparse_publication)),
            );
        }
        let imports = object.remove("library_imports");
        if !object.contains_key("local_library") {
            if let Some(old) = previous {
                object.insert("local_library".into(), json!(old.config.local_library));
            }
        }
        let mut config: SpecimenConfig =
            serde_json::from_value(payload).map_err(|e| e.to_string())?;
        if let Some(imports) = imports {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Import {
                catalog_id: String,
                setup_id: String,
            }
            for import in
                serde_json::from_value::<Vec<Import>>(imports).map_err(|e| e.to_string())?
            {
                config
                    .local_library
                    .push(self.catalog_snapshot(&import.catalog_id, &import.setup_id)?);
            }
        }
        if let Some(old) = previous.filter(|g| g.config.native_projection.is_some()) {
            if !trusted_native_library_rebuild
                && config.local_library.iter().any(|new| {
                    old.config
                        .local_library
                        .iter()
                        .find(|item| item.setup_id == new.setup_id)
                        != Some(new)
                })
            {
                return Err("Native spectral library import or replacement requires exact saved acquisition metadata".into());
            }
            if let Some(native) = &mut config.native_projection {
                // A persisted selection change consumes the saved load state;
                // switching back later must not revive the old owner column.
                native.saved_library_sources.retain(|source, setup_id| {
                    old.config
                        .native_projection
                        .as_ref()
                        .unwrap()
                        .saved_library_sources
                        .get(source)
                        == Some(setup_id)
                        && old
                            .config
                            .sources
                            .iter()
                            .find(|s| &s.source_name == source)
                            .map(|s| &s.selection)
                            == config
                                .sources
                                .iter()
                                .find(|s| &s.source_name == source)
                                .map(|s| &s.selection)
                });
            }
        }
        Ok((id, config, organization))
    }

    /// Preview an imported native library in the common acquisition frame.
    /// Each stored entry belongs to its exact pulse family; the specimen's saved
    /// load-time owner column is intentionally not the candidate being reviewed.
    pub fn preview_native_specimen_library(
        &self,
        config: &crate::spectral_specimen::SpecimenConfig,
        setup_id: &str,
    ) -> Result<crate::spectral_library::AdaptedLibrary, String> {
        let mut native = config
            .native_projection
            .clone()
            .ok_or("Native library preview requires a native spectral specimen")?;
        let snapshot = config
            .local_library
            .iter()
            .find(|l| l.setup_id == setup_id)
            .ok_or("Selected local library snapshot does not exist")?;
        snapshot.entry.validate()?;
        native.saved_library_sources.clear();
        native.validate(config)?;
        let selection = SourceSelection::Library {
            setup_id: setup_id.into(),
        };
        let mut detectors: Option<Vec<String>> = None;
        let mut spectra = Vec::new();
        for row in &snapshot.entry.spectra {
            let family = config.source_detectors(&row.source.name)?;
            if detectors.as_ref().is_some_and(|old| old != &family) {
                return Err("Native library preview requires one exact pulse family".into());
            }
            let (values, normal) = native.column(
                &selection,
                &row.source.name,
                Some((&snapshot.entry.detectors, &row.values)),
                &family,
                None,
                false,
            )?;
            let mut row = row.clone();
            row.values = values;
            row.normalization_detector = normal.map(|i| family[i].clone());
            detectors = Some(family);
            spectra.push(row);
        }
        Ok(crate::spectral_library::AdaptedLibrary {
            detectors: detectors.ok_or("Native library preview has no source spectrum")?,
            residual_reset_sources: spectra.iter().map(|s| s.source.name.clone()).collect(),
            spectra, background: None,
            diagnostics: vec!["Native library candidate projected from saved acquisition metadata to the common frame".into()],
            source_calibration: None, target_calibration: None,
        })
    }

    pub(crate) fn preview_specimen_choices(&self, payload: Value) -> Result<Value, String> {
        let (id, mut c, organization) = self.prepare_specimen_choice_draft(payload)?;
        let common_calibration = self.resolve_common_calibration(&c);
        if c.calibration_workflow
            .as_ref()
            .is_some_and(|w| w.automatic_basis.is_some())
        {
            // Preview retains selection/provenance even when strict application will reject it.
            c.target_calibration = common_calibration.calibration.clone();
        }
        if c.detectors.len() > 1024 || c.sources.len() > 1024 || c.local_library.len() > 10_000 {
            return Err("Specimen choice preview is too large".into());
        }
        let old = id
            .as_ref()
            .and_then(|id| self.spectral_specimens.iter().find(|g| &g.id == id));
        let members = c.normalize_owner_defaults(old.map(|g| &g.config))?;
        let sources=c.sources.iter().map(|source|{
            let detectors = c.source_detectors(&source.source_name);
            let mut candidates:Vec<(SourceSelection,String,Result<Vec<f64>,String>)>=vec![];
            if let Some(saved) = &c.saved_baseline {
                if let Some(col) = saved.model.source_channels.as_ref().and_then(|rows| rows.iter().position(|row| row.name == source.source_name)) {
                    let vector = detectors.as_ref().map_err(Clone::clone).and_then(|detectors| detectors.iter().map(|name| {
                        c.detectors.iter().position(|n| n == name).and_then(|row| saved.model.matrix.get(row)).and_then(|row| row.get(col)).copied().ok_or_else(|| "Saved owner detector is unavailable".to_string())
                    }).collect());
                    candidates.push((SourceSelection::OwnerBaseline,"Saved specimen reference".into(),vector));
                }
            }
            for member in &c.members {
                if member.own_sources.contains(&source.source_name) {
                    if let Some(sample)=self.samples.iter().find(|s|s.id==member.sample_id){
                        let vector = detectors.as_ref().map_err(Clone::clone).and_then(|detectors| {
                            if !matches!(vector_basis(detectors), "height" | "area") {
                                return Err("Reference vector basis is mixed or unknown".into());
                            }
                            if !c.paired && sample.local_reference_model().is_some_and(|m| m.spectral_bases.is_some()) {
                                return Err("Paired source models require paired specimen configuration".into());
                            }
                            if let Some(native) = &c.native_projection {
                                let model=sample.local_reference_model().ok_or("Missing native local source model")?;
                                let col=model.source_channels.as_ref().and_then(|rows|rows.iter().position(|r|r.name==source.source_name)).ok_or("Missing native local source column")?;
                                let values=detectors.iter().map(|name| {
                                    let raw=sample.original.channels.iter().position(|n|&n.name==name).ok_or("Missing native source detector")?;
                                    let row=model.channels.iter().position(|i|*i==raw).ok_or("Missing native source detector row")?;
                                    Ok(model.matrix[row][col])
                                }).collect::<Result<Vec<_>,String>>()?;
                                return native.column(&SourceSelection::Control{sample_id:sample.id.clone()},&source.source_name,Some((detectors,&values)),detectors,None,false).map(|(values,_)|values);
                            }
                            self.control_reference_entry(&c, &crate::compensation_session::CompensationSnapshot::from_sample(sample), source)
                                .and_then(|entry| c.adapt_reference_on(&entry, None, detectors))
                                .and_then(|a| a.spectra.into_iter().next().map(|s| s.values).ok_or_else(|| "Matching reference spectrum is unavailable".into()))
                        });
                        candidates.push((SourceSelection::Control{sample_id:sample.id.clone()},sample.original.name.clone(),vector));
                    }
                }
            }
            for l in &c.local_library {
                if (source.role==SourceRole::Dye)==(l.entry.role=="dye") && l.entry.spectra.iter().any(|s|s.source.name==source.source_name) {
                    let selection=SourceSelection::Library{setup_id:l.setup_id.clone()};
                    let vector=if let Some(native)=&c.native_projection {
                        detectors.as_ref().map_err(Clone::clone).and_then(|detectors| {
                            let row=l.entry.spectra.iter().find(|s|s.source.name==source.source_name).ok_or("Missing native library source")?;
                            native.column(&selection,&source.source_name,Some((&l.entry.detectors,&row.values)),detectors,None,false).map(|(values,_)|values)
                        })
                    } else {library_vector(&l.entry,&c,&source.source_name)};
                    candidates.push((selection,l.entry.title.clone(),vector));
                }
            }
            let selected=candidates.iter().find(|(selection,_,_)|selection==&source.selection).map(|(_,_,v)|v.clone()).unwrap_or(Err("Selected reference is unavailable".into()));
            let rows=candidates.into_iter().map(|(selection,title,vector)|{
                let is_selected=selection==source.selection;
                let result=if is_selected {Ok(None)}else {selected.as_ref().map_err(Clone::clone).and_then(|a|vector.as_ref().map_err(Clone::clone).and_then(|b|cosine(a,b).map(Some).ok_or_else(||"Reference vectors have no finite cosine".into())))};
                json!({"selection":selection,"title":title,"selected":is_selected,"score":result.as_ref().ok().copied().flatten(),"reason":result.err()})
            }).collect::<Vec<_>>();
            json!({"source_name":source.source_name,"basis":detectors.as_ref().map_or("unknown", |ds| vector_basis(ds)),"candidates":rows})
        }).collect::<Vec<_>>();
        let (specimen_id, _) = self.spectral_specimen_identity(id.clone());
        let mut groups = self.spectral_specimens.clone();
        groups.retain(|g| g.id != specimen_id);
        let stain_gate_records = self
            .spectral_specimens
            .iter()
            .find(|g| g.id == specimen_id)
            .map(|g| {
                g.stain_gate_records
                    .iter()
                    .filter(|r| c.members.iter().any(|m| m.sample_id == r.sample_id))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        groups.push(crate::spectral_specimen::SpectralSpecimen {
            id: specimen_id.clone(),
            config: c,
            stain_gate_records,
        });
        let hierarchy = self.stage_spectral_organization(
            &specimen_id,
            &groups,
            organization.as_ref(),
            self.experiment_hierarchy.clone(),
        )?;
        let organization = hierarchy
            .as_ref()
            .map(|h| self.spectral_organization_preview(h, &specimen_id));
        Ok(
            json!({"members":members,"sources":sources,"common_calibration":common_calibration,"organization":organization,
                "resolved_sources":groups.last().unwrap().config.sources,
                "resolved_members":groups.last().unwrap().config.members}),
        )
    }
}
