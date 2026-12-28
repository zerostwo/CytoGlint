//! Main ordinary editor mode intent. Pure resolution is bound to the opening
//! workspace; final Link and numeric preview have deliberately different rules.
use crate::{
    auto_compensation_live::{mark_manual_change, same_display_ratio, FitStatus},
    compensation::CompensationState,
    compensation_session::CompensationSnapshot,
    session::{Sample, Session},
    sharing::{self, SharingIdentity},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Opening {
    sample_id: String,
    base: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    Edit,
    Link,
    Automatic,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Resolve {
    sample_id: String,
    base: String,
    model: CompensationState,
    link: Option<bool>,
    auto_calculate: Option<bool>,
    action: Action,
}
#[derive(Serialize)]
struct Link {
    #[serde(skip_serializing_if = "Option::is_none")]
    ordinary_specimen_id: Option<String>,
    checked: bool,
    can_enable: bool,
    reason: Option<String>,
    source_id: String,
    source_name: String,
    model: Option<CompensationState>,
}
#[derive(Serialize)]
struct Automatic {
    checked: bool,
    can_enable: bool,
    reason: Option<String>,
    model: Option<CompensationState>,
    manual_parameters: Vec<String>,
}
#[derive(Default, Serialize)]
struct Modes {
    link: Option<Link>,
    automatic: Option<Automatic>,
}

// The source display comparison checks the full ordered parameter domain
// before F6 ratios. Operator equivalence has a separate mapped-domain contract.
fn display_equal(a: &CompensationState, b: &CompensationState) -> bool {
    a.channels == b.channels
        && a.matrix
            .iter()
            .flatten()
            .zip(b.matrix.iter().flatten())
            .all(|(&left, &right)| same_display_ratio(left, right))
}
// Form dispatch compares operators only after matching ordered parameters.
// Recipient link retention intentionally uses the separate mapped-domain path.
fn same_form_operator(a: &CompensationState, b: &CompensationState) -> bool {
    a.channels == b.channels && sharing::ordinary_models_equal(a, b)
}
fn ordinary(sample: &Sample, model: &CompensationState) -> Result<(), String> {
    if sample.is_only_unmixed() {
        return Err(
            "Only-unmixed input has no detector observations for ordinary matrix editing".into(),
        );
    }
    if model.method != "compensation"
        || sample
            .compensation_state
            .as_ref()
            .is_some_and(|m| m.method != "compensation")
    {
        return Err("Main ordinary modes require an ordinary compensation model".into());
    }
    model.validate(sample.original.channels.len())
}
impl Modes {
    fn check(&self, link: Option<bool>, automatic: Option<bool>) -> Result<(), String> {
        if link.is_some() && self.link.is_none() {
            return Err("Link mode is unavailable for this sample".into());
        }
        if automatic.is_some() && self.automatic.is_none() {
            return Err(
                "Auto Calculate requires an ordinary control with an automatic setup".into(),
            );
        }
        if link == Some(true) {
            let mode = self.link.as_ref().unwrap();
            if !mode.can_enable {
                return Err(mode
                    .reason
                    .clone()
                    .unwrap_or_else(|| "Link is unavailable".into()));
            }
        }
        if automatic == Some(true) {
            let mode = self.automatic.as_ref().unwrap();
            if !mode.can_enable {
                return Err(mode
                    .reason
                    .clone()
                    .unwrap_or_else(|| "Auto Calculate is unavailable".into()));
            }
        }
        Ok(())
    }
}
impl Session {
    fn opening_modes(&self) -> Result<Modes, String> {
        let sample = self.active()?;
        if sample.is_only_unmixed()
            || sample
                .compensation_state
                .as_ref()
                .is_some_and(|m| m.method != "compensation")
        {
            return Ok(Modes::default());
        }
        let mut modes = Modes::default();
        if let Some(owner) = &sample.ordinary_control {
            let model = owner
                .automatic_model
                .as_ref()
                .filter(|_| owner.status == FitStatus::Valid)
                .and_then(|m| m.to_sample_model(sample.base_data()).ok());
            modes.automatic = Some(Automatic {
                checked: !owner.manual,
                can_enable: model.is_some(),
                reason: model.is_none().then(|| {
                    owner
                        .error
                        .clone()
                        .unwrap_or("Automatic compensation baseline is unavailable".into())
                }),
                model,
                manual_parameters: if owner.manual {
                    owner.owned_parameters.clone()
                } else {
                    vec![]
                },
            });
            return Ok(modes);
        }
        let hierarchy = self.resolved_experiment_hierarchy();
        if let Some(id) = hierarchy.effective_ordinary_specimen(&sample.id) {
            let group = self
                .ordinary_specimens
                .iter()
                .find(|g| g.id == id)
                .ok_or("Ordinary specimen does not exist")?;
            let mapped = self
                .ordinary_matrices(group, &self.ordinary_candidates(&[]), false)
                .and_then(|m| m.to_sample_model(sample.base_data()));
            let compatible = sample.auto_compensation.is_none()
                && sample.reference_spectra.is_none()
                && sample.spectral_control.is_none();
            modes.link = Some(Link {
                ordinary_specimen_id: Some(id.into()),
                checked: sample
                    .ordinary_source
                    .as_ref()
                    .is_some_and(|r| r.specimen_id == id),
                can_enable: mapped.is_ok() && compatible && sample.allows_ordinary_link(),
                reason: if !sample.allows_ordinary_link() {
                    Some(crate::ordinary_saved::LINK_INELIGIBLE.into())
                } else if !compatible {
                    Some(
                        "Release existing live setup before linking to an ordinary specimen".into(),
                    )
                } else {
                    mapped.as_ref().err().cloned()
                },
                source_id: id.into(),
                source_name: hierarchy
                    .nodes
                    .iter()
                    .find(|n| n.id == group.config.node_id)
                    .map(|n| n.name.clone())
                    .unwrap_or_else(|| id.into()),
                model: mapped.ok(),
            });
            return Ok(modes);
        }

        if !sample.compensation_control {
            let hierarchy = self.resolved_experiment_hierarchy();
            if let Some(source_id) = hierarchy.effective_source(&sample.id) {
                let source = self
                    .samples
                    .iter()
                    .find(|s| s.id == source_id)
                    .ok_or("Compensation authority is missing")?;
                let mapped = (|| {
                    sharing::validate_link(
                        SharingIdentity {
                            id: &source.id,
                            group: &source.compensation_group,
                            is_control: source.compensation_control,
                        },
                        SharingIdentity {
                            id: &sample.id,
                            group: &sample.compensation_group,
                            is_control: sample.compensation_control,
                        },
                        source.compensation_state.as_ref(),
                    )?;
                    sharing::remap_compensation(
                        source
                            .compensation_state
                            .as_ref()
                            .ok_or("Compensation authority has no model")?,
                        source.base_data(),
                        sample.base_data(),
                    )
                })();
                modes.link = Some(Link {
                    ordinary_specimen_id: None,
                    checked: sample.compensation_source_id.as_deref() == Some(source_id),
                    can_enable: mapped.is_ok() && sample.allows_ordinary_link(),
                    reason: if !sample.allows_ordinary_link() {
                        Some(crate::ordinary_saved::LINK_INELIGIBLE.into())
                    } else {
                        mapped.as_ref().err().cloned()
                    },
                    source_id: source_id.into(),
                    source_name: source.original.name.clone(),
                    model: mapped.ok(),
                });
            }
        } else if let Some(plan) = &sample.auto_compensation {
            // Imported-data control designation is explicit. A recipe on an
            // ordinary recipient alone is not native control ownership.
            let model = plan
                .automatic_model
                .as_ref()
                .filter(|m| plan.status == FitStatus::Valid && ordinary(sample, m).is_ok())
                .cloned();
            modes.automatic = Some(Automatic {
                checked: plan.manual_parameters.is_empty(),
                can_enable: model.is_some(),
                reason: model.is_none().then(|| {
                    plan.error
                        .clone()
                        .unwrap_or_else(|| "Automatic compensation baseline is unavailable".into())
                }),
                model,
                manual_parameters: plan.manual_parameters.clone(),
            });
        }
        Ok(modes)
    }
    fn validate_mode_base(&self, sample_id: &str, base: &str) -> Result<(), String> {
        if self.main_compensation_base(sample_id)? != base {
            return Err("Main compensation draft is stale; reopen the editor".into());
        }
        Ok(())
    }
    pub(crate) fn main_compensation_modes(
        &self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        if payload.get("specimen_node_id").is_some() {
            return self.ordinary_specimen_main_modes(command, payload);
        }
        if command == "main_compensation_modes" {
            let r: Opening = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            self.validate_mode_base(&r.sample_id, &r.base)?;
            return serde_json::to_value(self.opening_modes()?).map_err(|e| e.to_string());
        }
        let mut r: Resolve = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        self.validate_mode_base(&r.sample_id, &r.base)?;
        ordinary(self.active()?, &r.model)?;
        let modes = self.opening_modes()?;
        modes.check(r.link, r.auto_calculate)?;
        match r.action {
            Action::Link if r.link == Some(true) => {
                r.model = modes.link.as_ref().unwrap().model.clone().unwrap()
            }
            Action::Automatic if r.auto_calculate == Some(true) => {
                r.model = modes.automatic.as_ref().unwrap().model.clone().unwrap()
            }
            Action::Edit
                if r.link == Some(true)
                    && !display_equal(
                        &r.model,
                        modes.link.as_ref().unwrap().model.as_ref().unwrap(),
                    ) =>
            {
                r.link = Some(false);
            }
            _ => (),
        }
        if r.auto_calculate == Some(true)
            && !same_form_operator(
                &r.model,
                modes.automatic.as_ref().unwrap().model.as_ref().unwrap(),
            )
        {
            return Err("Auto Calculate draft must use its automatic baseline".into());
        }
        Ok(json!({"model":r.model,"link":r.link,"auto_calculate":r.auto_calculate}))
    }

    pub(crate) fn stage_main_compensation_modes(
        &mut self,
        mut model: CompensationState,
        link: Option<bool>,
        auto_calculate: Option<bool>,
        finalize: bool,
        apply: bool,
    ) -> Result<(), String> {
        let sample = self.active()?;
        ordinary(sample, &model)?;
        let modes = self.opening_modes()?;
        modes.check(link, auto_calculate)?;
        let before = CompensationSnapshot::from_sample(sample);
        let mut changed = before.clone();
        let final_link = apply && link == Some(true);
        if final_link {
            // Final checked Link takes the current canonical authority even if
            // a tiny F6-equal draft had detached the disposable preview.
            let mode = modes.link.as_ref().unwrap();
            model = mode.model.clone().unwrap();
            if let Some(id) = &mode.ordinary_specimen_id {
                changed.source_id = None;
                changed.ordinary_source =
                    Some(crate::ordinary_specimen::OrdinarySpecimenReference {
                        specimen_id: id.clone(),
                        last_source: None,
                    });
            } else {
                changed.source_id = Some(mode.source_id.clone());
                changed.ordinary_source = None;
            }
        } else {
            if apply && link == Some(false) {
                changed.ordinary_source = None;
                changed.source_id = None;
            }
            if changed.model.as_ref() != Some(&model) && changed.source_id.is_some() {
                if let Some((source_id, canonical)) =
                    self.copied_ordinary_link(sample, sample, &model)?
                {
                    changed.source_id = Some(source_id);
                    model = canonical;
                } else {
                    changed.source_id = None;
                }
            }
        }
        let mut force = vec![];
        let operator_changed = before
            .model
            .as_ref()
            .is_none_or(|old| !same_form_operator(&model, old));
        let run_control_helper = operator_changed || finalize;
        if auto_calculate == Some(true) {
            if sample.ordinary_control.as_ref().is_some_and(|owner| {
                self.ordinary_specimens
                    .iter()
                    .any(|g| g.id == owner.specimen_id && g.requires_saved_populations())
            }) {
                return Err(crate::ordinary_saved::POPULATIONS_REQUIRED.into());
            }
            let baseline = modes.automatic.as_ref().unwrap().model.as_ref().unwrap();
            if !same_form_operator(&model, baseline) {
                return Err("Auto Calculate draft must use its automatic baseline".into());
            }
            if !run_control_helper {
                return Ok(());
            }
            model = baseline.clone();
            if let Some(owner) = &mut changed.ordinary_control {
                owner.manual = false;
            } else {
                changed.auto.as_mut().unwrap().manual_parameters.clear();
            }
            force.push(sample.id.clone());
        } else if auto_calculate == Some(false) && !run_control_helper {
            // Merely unlocking an unchanged matrix must preserve the actual
            // per-source flags, including retained equal-but-manual entries.
            return Ok(());
        }
        self.stage_spectral_model_edit(&mut changed, sample, Some(model))?;
        changed.legacy = false;
        if !final_link
            && auto_calculate != Some(true)
            && (changed.model != before.model || (finalize && auto_calculate == Some(false)))
        {
            mark_manual_change(&mut changed, sample.base_data())?;
        }
        crate::reference_spectra_session::sync_reference_solver(&mut changed, sample)?;
        if changed == before {
            return Ok(());
        }
        let changes = self.reconcile_auto_candidates(vec![changed], &force, false)?;
        if auto_calculate == Some(true)
            && changes
                .iter()
                .find(|s| s.sample_id == sample.id)
                .is_some_and(|s| {
                    s.auto
                        .as_ref()
                        .is_some_and(|p| p.status == FitStatus::Invalid)
                        || s.ordinary_control
                            .as_ref()
                            .is_some_and(|p| p.status == FitStatus::Invalid)
                })
        {
            return Err("Cannot return to automatic while control populations are invalid".into());
        }
        self.apply_compensation_snapshots(&changes, true)
    }
}
