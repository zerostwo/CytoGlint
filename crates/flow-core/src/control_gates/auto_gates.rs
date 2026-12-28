//! Prepare the full control table on a private candidate. Only population
//! identifiers are editable input; geometry, outputs and the matrix are
//! recomputed from the current acquisitions on both preview and confirmation.
use super::*;
use crate::{
    auto_compensation_live::FitStatus,
    auto_compensation_session::{
        channel, AutoCompensationInput, ControlSelection, NegativeSelection,
    },
    edit_history::EditSnapshot,
};
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    input: AutoCompensationInput,
    base: Option<String>,
}

const REVIEW: &str = "Choose the existing control populations before generating gates";
const STALE: &str = "Control gates changed. Preview again.";

fn mode(parameter: &str) -> MeasurementMode {
    if parameter.to_ascii_uppercase().ends_with("-H") {
        MeasurementMode::Height
    } else {
        MeasurementMode::Area
    }
}

fn verify_gate(sample: &Sample, id: &str) -> Result<(), String> {
    if !id.is_empty() && !sample.gates.iter().any(|g| g.id == id) {
        return Err("Control population does not exist in its sample".into());
    }
    Ok(())
}

impl Session {
    fn control_tube(&self, id: &str) -> Result<usize, String> {
        self.samples
            .iter()
            .position(|s| s.id == id)
            .ok_or_else(|| "Control sample does not exist".into())
    }

    // Only reuse explicit role assignments, never a matching display name,
    // order, axis or visual position. A manually supplied side always wins.
    fn fill_control_roles(
        &self,
        sample: &Sample,
        row: &mut ControlSelection,
        shared: Option<&NegativeSelection>,
    ) -> Result<bool, String> {
        if shared.is_some() || row.negative_gate_id.as_deref() == Some("") {
            row.negative_gate_id = None;
        }
        verify_gate(sample, &row.positive_gate_id)?;
        if let Some(negative) = &row.negative_gate_id {
            verify_gate(sample, negative)?;
        }
        let need_pos = row.positive_gate_id.is_empty();
        let need_neg = shared.is_none() && row.negative_gate_id.is_none();
        if !need_pos && !need_neg {
            return Ok(false);
        }
        let mut pairs = HashSet::new();
        for group in &sample.control_gate_groups {
            if !group.input.purpose.is_ordinary() || group.input.source_parameter != row.parameter {
                continue;
            }
            if group.input.shared_negative != shared.is_some()
                || group.input.mode != mode(&row.parameter)
            {
                return Err(REVIEW.into());
            }
            pairs.insert((
                group.positive_gate_id.clone().ok_or(REVIEW)?,
                if shared.is_some() {
                    None
                } else {
                    group.negative_gate_id.clone()
                },
            ));
        }
        let plans = self
            .samples
            .iter()
            .filter_map(|s| s.auto_compensation.as_ref())
            .filter(|a| a.status == FitStatus::Valid)
            .map(|a| (&a.input.controls, a.input.universal_negative.as_ref()))
            .chain(
                self.ordinary_specimens
                    .iter()
                    .filter(|group| {
                        sample.ordinary_control.as_ref().is_some_and(|c| {
                            c.specimen_id == group.id
                                && c.status == FitStatus::Valid
                                && c.report["reset_reason"].is_null()
                        })
                    })
                    .map(|g| (&g.config.controls, g.config.universal_negative.as_ref())),
            );
        for (rows, negative) in plans {
            if negative != shared {
                continue;
            }
            for old in rows
                .iter()
                .filter(|c| c.parameter == row.parameter && c.sample_id == sample.id)
            {
                pairs.insert((
                    old.positive_gate_id.clone(),
                    if shared.is_some() {
                        None
                    } else {
                        old.negative_gate_id.clone()
                    },
                ));
            }
        }
        if pairs.len() > 1 {
            return Err(REVIEW.into());
        }
        if let Some((positive, negative)) = pairs.into_iter().next() {
            if need_pos {
                row.positive_gate_id = positive;
            }
            if need_neg {
                row.negative_gate_id = Some(negative.ok_or(REVIEW)?);
            }
            verify_gate(sample, &row.positive_gate_id)?;
            if let Some(id) = &row.negative_gate_id {
                verify_gate(sample, id)?;
            }
            return Ok(false);
        }
        if (need_pos && (shared.is_some() || need_neg) && !sample.gates.is_empty())
            || sample.ordinary_control.is_some()
            || sample.spectral_control.is_some()
        {
            return Err(REVIEW.into());
        }
        Ok(true)
    }

    // Use the same FSC / SSC fit as an unstained control. Ordinary compensation
    // needs a single editable density plot, without any spectral ownership.
    fn add_negative_main(
        &mut self,
        i: usize,
        proposal: &ControlGateProposal,
    ) -> Result<String, String> {
        let names = proposal
            .scatter_channels
            .as_ref()
            .ok_or("Unstained control Main generation requires raw FSC and SSC parameters")?;
        let vertices = proposal.main.raw_vertices.clone().ok_or(REVIEW)?;
        let pid = self.id("p");
        let gid = self.id("g");
        let s = &mut self.samples[i];
        let x = index(s, &names[0])?;
        let y = index(s, &names[1])?;
        let mut plot = PlotState::new(
            pid.clone(),
            "Scatter".into(),
            settings(x, y, Transform::Linear, Transform::Linear),
            s.plots.len(),
        );
        plot.kind = "density".into();
        plot.selected_gate_id = Some(gid.clone());
        s.gates.push(gate(
            gid.clone(),
            "Main".into(),
            None,
            &plot,
            Shape::Polygon { vertices },
        ));
        s.plots.push(plot);
        s.active_plot_id = Some(pid);
        s.sync_active_plot_aliases();
        plots::validate_metadata(s.data(), &s.gates, &s.plots, s.active_plot_id.as_deref())?;
        Ok(gid)
    }

    /// For disposable candidates only. The caller owns publication and must
    /// discard the entire candidate on any failure, including a late view error.
    pub(crate) fn stage_auto_gates(
        &mut self,
        mut input: AutoCompensationInput,
    ) -> Result<Value, String> {
        let mut digest = Sha256::new();
        digest.update(b"auto-gates-v1\0");
        serde_json::to_writer(
            &mut digest,
            &(
                &input,
                self.next_id,
                self.edit_sequence,
                &self.experiment_hierarchy,
                &self.ordinary_specimens,
            ),
        )
        .map_err(|e| e.to_string())?;
        for sample in &self.samples {
            serde_json::to_writer(
                &mut digest,
                &(
                    crate::main_compensation_draft::sample_context(sample),
                    &sample.post_gain,
                    &sample.display_name,
                    &sample.manual_location,
                ),
            )
            .map_err(|e| e.to_string())?;
        }
        let target = &self.samples[self.control_tube(&input.target_sample_id)?];
        let parameters: Vec<_> = input.controls.iter().map(|r| r.parameter.clone()).collect();
        if !(2..=1024).contains(&parameters.len())
            || parameters.iter().collect::<HashSet<_>>().len() != parameters.len()
        {
            return Err("Automatic compensation requires at least two distinct parameters".into());
        }
        for name in &parameters {
            channel(target, name)?;
        }
        let mut generate = Vec::new();
        let mut donors = HashSet::new();
        let mut repeated = HashSet::new();
        // Validate all incoming IDs before allocating anything: even a guessed
        // future ID must never accidentally bind to one of the new gates.
        for row in &mut input.controls {
            let index = self.control_tube(&row.sample_id)?;
            let sample = &self.samples[index];
            if !donors.insert(index) {
                repeated.insert(index);
            }
            let missing =
                self.fill_control_roles(sample, row, input.universal_negative.as_ref())?;
            generate.push(missing.then_some(index));
        }
        let negative = match input.universal_negative.as_ref() {
            Some(n) => {
                let i = self.control_tube(&n.sample_id)?;
                if !donors.insert(i) {
                    repeated.insert(i);
                }
                verify_gate(&self.samples[i], &n.gate_id)?;
                if n.gate_id.is_empty() {
                    if !self.samples[i].gates.is_empty()
                        || !self.samples[i].control_gate_groups.is_empty()
                    {
                        return Err(REVIEW.into());
                    }
                    Some(i)
                } else {
                    None
                }
            }
            None => None,
        };
        if generate
            .iter()
            .flatten()
            .chain(negative.iter())
            .any(|i| repeated.contains(i))
        {
            return Err("Choose a different sample for each new control gate set".into());
        }
        let mut opening = Vec::new();
        let mut rows = Vec::new();
        for (row, donor) in input.controls.iter_mut().zip(generate) {
            let proposal = if let Some(i) = donor {
                let proposal = self.propose_control(ControlGateInput {
                    sample_id: row.sample_id.clone(),
                    source_parameter: row.parameter.clone(),
                    mode: mode(&row.parameter),
                    shared_negative: input.universal_negative.is_some(),
                    inspection_parameters: parameters
                        .iter()
                        .filter(|p| **p != row.parameter)
                        .cloned()
                        .collect(),
                    purpose: ControlGatePurpose::Ordinary,
                    spectral_profile: Default::default(),
                    regenerate_group_id: None,
                })?;
                let before = EditSnapshot::capture(&self.samples[i]);
                let group = self.install_control_group(i, &proposal, &before, false)?;
                opening.push(before);
                if row.positive_gate_id.is_empty() {
                    row.positive_gate_id = group.positive_gate_id.ok_or(REVIEW)?;
                }
                if row.negative_gate_id.is_none() && input.universal_negative.is_none() {
                    row.negative_gate_id = Some(group.negative_gate_id.ok_or(REVIEW)?);
                }
                Some(proposal)
            } else {
                None
            };
            rows.push(
                json!({"sample_id":row.sample_id,"parameter":row.parameter,"proposal":proposal}),
            );
        }
        if let Some(n) = &mut input.universal_negative {
            let proposal = if let Some(i) = negative {
                let proposal = self.propose_control(ControlGateInput {
                    purpose: ControlGatePurpose::SpectralUnstained,
                    sample_id: n.sample_id.clone(),
                    mode: mode(&parameters[0]),
                    shared_negative: true,
                    source_parameter: String::new(),
                    inspection_parameters: vec![],
                    spectral_profile: Default::default(),
                    regenerate_group_id: None,
                })?;
                opening.push(EditSnapshot::capture(&self.samples[i]));
                n.gate_id = self.add_negative_main(i, &proposal)?;
                Some(proposal)
            } else {
                None
            };
            rows.push(json!({"sample_id":n.sample_id,"parameter":null,"proposal":proposal}));
        }
        let (_, report) = self.calculate_auto_compensation(&input)?;
        serde_json::to_writer(&mut digest, &(&input, &rows, &report)).map_err(|e| e.to_string())?;
        self.record_control_batch(opening);
        Ok(
            json!({"base":format!("{:x}",digest.finalize()),"input":input,"rows":rows,"report":report}),
        )
    }

    pub(crate) fn auto_gates_command(
        &mut self,
        payload: Value,
        apply: bool,
    ) -> Result<Value, String> {
        let Request { input, base } = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        if apply != base.is_some() || self.active_id.as_ref() != Some(&input.target_sample_id) {
            return Err(STALE.into());
        }
        let mut staged = self.clone();
        let review = staged.stage_auto_gates(input)?;
        if !apply {
            return Ok(review);
        }
        if review["base"].as_str() != base.as_deref() {
            return Err(STALE.into());
        }
        let mut view = staged.view()?;
        view["auto_gates"] = review;
        *self = staged;
        Ok(view)
    }
}
