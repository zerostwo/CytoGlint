//! Ordered plate copies use one checked analysis snapshot per displayed tube.
//! The UI supplies well order. The engine verifies identities and specimen
//! membership, then builds every replacement before committing the batch.
use super::{Mode, Plan, Session, Template};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Source {
    sample_id: String,
    template: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    sources: Vec<Source>,
    targets: Vec<String>,
}

struct Prepared {
    sources: Vec<String>,
    plans: Vec<Plan>,
    next: u64,
}

// JSON.stringify emits 1 for 1.0 and 0 for -0.0. Compare floating fields
// numerically, without rounding coordinates or accepting extra/missing fields.
// The caller's JSON is only a version check, never the installed analysis.
fn same_snapshot(exported: &Value, copied: &Value) -> bool {
    match (exported, copied) {
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(k, v)| b.get(k).is_some_and(|w| same_snapshot(v, w)))
        }
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(v, w)| same_snapshot(v, w))
        }
        (Value::Number(a), Value::Number(b)) if a.is_f64() => a.as_f64() == b.as_f64(),
        _ => exported == copied,
    }
}

impl crate::session::Sample {
    pub(crate) fn is_ordinary_plate_sample(&self) -> bool {
        self.supports_template()
            && !self.is_only_unmixed()
            && self.fcs_spectral_basis.is_none()
            && self.native_residual_snapshot.is_none()
            && self.declared_spectral_channels.is_empty()
            && self
                .compensation_state
                .as_ref()
                .is_none_or(|c| c.method == "compensation")
    }
}

impl Session {
    // Part of initial import, not an edit of a previously visible sample.
    // On error the import checkpoint discards the entire appended roster.
    #[cfg(any(feature = "wasm", test))]
    pub(crate) fn install_import_template(&mut self, id: String, raw: Value) -> Result<(), String> {
        let template = Template::parse(raw.clone())?;
        let canonical = serde_json::to_value(&template).map_err(|e| e.to_string())?;
        if template.keywords.is_some()
            || template.labels.is_none()
            || !same_snapshot(&canonical, &raw)
        {
            return Err("Choose an analysis template without keywords".into());
        }
        let (mut plans, next) = self.plan_targets(
            std::slice::from_ref(&id),
            |_| &template,
            Mode::Replace,
            None,
            false,
        )?;
        let plan = plans.pop().unwrap();
        if !plan.mismatches.is_empty() {
            return Err(
                "Marker labels differ. Import without templates or choose matching files.".into(),
            );
        }
        if let Some(gains) = plan.post_gain {
            self.replace_post_gain(&id, Some(gains))?;
        }
        let sample = &mut self.samples[plan.index];
        sample.plots = plan.plots;
        sample.gates = plan.gates;
        sample.active_plot_id = plan.active;
        sample.sync_active_plot_aliases();
        self.next_id = next;
        Ok(())
    }

    fn prepare_plate_templates(&self, payload: Value) -> Result<Prepared, String> {
        let req: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let mut seen = HashSet::new();
        if req.sources.is_empty()
            || req.targets.is_empty()
            || req
                .sources
                .iter()
                .map(|s| &s.sample_id)
                .chain(&req.targets)
                .any(|id| id.is_empty() || !seen.insert(id))
        {
            return Err("Select distinct source and target samples".into());
        }
        let hierarchy = self.resolved_experiment_hierarchy();
        let target_specimen = hierarchy
            .specimen_for(&req.targets[0])
            .ok_or("Unknown plate sample")?;
        const ORDINARY: &str = "Plate templates require ordinary samples";
        if self.fixed_source_plate() {
            return Err(ORDINARY.into());
        }
        for (is_target, id) in req
            .sources
            .iter()
            .map(|s| (false, &s.sample_id))
            .chain(req.targets.iter().map(|id| (true, id)))
        {
            let specimen = hierarchy.specimen_for(id).ok_or("Unknown plate sample")?;
            let sample = self
                .samples
                .iter()
                .find(|s| &s.id == id)
                .ok_or("Unknown plate sample")?;
            if specimen.control.is_some() || !sample.is_ordinary_plate_sample() {
                return Err(ORDINARY.into());
            }
            if is_target && specimen.id != target_specimen.id {
                return Err("Select target samples in one specimen".into());
            }
        }

        let mut sources = Vec::with_capacity(req.sources.len());
        let mut templates = Vec::with_capacity(req.sources.len());
        for source in req.sources {
            let (_, sample) = self.ordinary_target(&source.sample_id)?;
            let template = Template::from_sample(sample, None)?;
            let exported = serde_json::to_value(&template).map_err(|e| e.to_string())?;
            if !same_snapshot(&exported, &source.template) {
                return Err("Source analysis changed. Copy the templates again.".into());
            }
            templates.push(template);
            sources.push(source.sample_id);
        }
        let (plans, next) = self.plan_targets(
            &req.targets,
            |i| &templates[i % templates.len()],
            Mode::Replace,
            None,
            false,
        )?;
        Ok(Prepared {
            sources,
            plans,
            next,
        })
    }

    pub(crate) fn preview_plate_templates(&self, payload: Value) -> Result<Value, String> {
        let prepared = self.prepare_plate_templates(payload)?;
        let rows: Vec<_> = prepared
            .plans
            .iter()
            .zip(prepared.sources.iter().cycle())
            .map(|(plan, source)| {
                let mut row = self.template_preview_row(plan);
                row["source_id"] = json!(source);
                row["plot_count"] = json!(plan.plots.len());
                row["gate_count"] = json!(plan.gates.len());
                row
            })
            .collect();
        Ok(json!({"rows":rows}))
    }

    pub(crate) fn apply_plate_templates(&mut self, payload: Value) -> Result<Value, String> {
        let prepared = self.prepare_plate_templates(payload)?;
        self.commit_analyses(prepared.plans, prepared.next, "apply_template")
    }
}
