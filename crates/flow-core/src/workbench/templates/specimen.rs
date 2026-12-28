//! An imported specimen can assign a different portable analysis to each tube.
//! The client supplies explicit targets. Never infer them from the current tree.
use super::{Assignment, Mode, Plan, Session, Template};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    rows: Vec<Row>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    sample_id: String,
    template: Value,
    mode: Mode,
    #[serde(default)]
    keyword_names: Vec<String>,
    #[serde(default)]
    rename_conflicts: bool,
}

struct Counts {
    mode: Mode,
    plots: usize,
    gates: usize,
}

struct Prepared {
    counts: Vec<Counts>,
    plans: Vec<Plan>,
    next: u64,
}

impl Session {
    fn prepare_specimen_templates(&self, payload: Value) -> Result<Prepared, String> {
        let Request { rows } = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let mut seen = HashSet::new();
        if rows.is_empty()
            || rows.len() > self.samples.len()
            || rows
                .iter()
                .any(|r| r.sample_id.is_empty() || !seen.insert(&r.sample_id))
        {
            return Err("Select distinct target samples".into());
        }
        if self.fixed_source_plate() {
            return Err("Source plate is read-only".into());
        }
        let hierarchy = self.resolved_experiment_hierarchy();
        let mut inputs = Vec::with_capacity(rows.len());
        let mut counts = Vec::with_capacity(rows.len());
        for row in rows {
            if matches!(row.mode, Mode::Plot) {
                return Err("Plot paste requires a single source plot".into());
            }
            let id = row.sample_id;
            let (_, sample) = self.ordinary_target(&id)?;
            if !sample.is_ordinary_plate_sample()
                || hierarchy
                    .specimen_for(&id)
                    .is_none_or(|n| n.control.is_some())
            {
                return Err("Specimen templates require ordinary samples".into());
            }
            let imported = Template::for_import(row.template, &row.keyword_names)
                .map_err(|e| format!("{id}: {e}"))?;
            counts.push(Counts {
                mode: row.mode,
                plots: imported.template.plots.len(),
                gates: imported.template.gates.len(),
            });
            inputs.push((id, imported, row.mode, row.rename_conflicts));
        }
        let (plans, next) = self.plan_assignments(inputs.iter().map(
            |(id, imported, mode, rename)| Assignment {
                sample_id: id,
                template: &imported.template,
                keywords: imported.keywords.as_ref(),
                mode: *mode,
                rename_conflicts: *rename,
            },
        ))?;
        Ok(Prepared {
            counts,
            plans,
            next,
        })
    }

    pub(crate) fn preview_specimen_templates(&self, payload: Value) -> Result<Value, String> {
        let prepared = self.prepare_specimen_templates(payload)?;
        let rows: Vec<_> = prepared
            .plans
            .iter()
            .zip(prepared.counts)
            .map(|(plan, counts)| {
                let mut row = self.template_preview_row(plan);
                row["mode"] = json!(counts.mode);
                row["plot_count"] = json!(counts.plots);
                row["gate_count"] = json!(counts.gates);
                row
            })
            .collect();
        Ok(json!({"rows":rows}))
    }

    pub(crate) fn apply_specimen_templates(&mut self, payload: Value) -> Result<Value, String> {
        let prepared = self.prepare_specimen_templates(payload)?;
        self.commit_analyses(prepared.plans, prepared.next, "apply_template")
    }
}
