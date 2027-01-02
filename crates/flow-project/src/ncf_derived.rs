//! Explicit derived views of saved NCF operators, independent of source words.
//! This does not activate live specimen bindings or reconstruct saved GUI state.
use crate::{
    digest, metadata_digest, ncf::NcfDescriptor, Project, ReadReport, Result, SourceDescriptor,
};
use flow_core::{
    ncf_compensation::{self, NcfCompensation, NcfMatrix, NcfOperator},
    ncf_saved_state::SavedField,
    typed_events::{ColumnBlock, ScalarType},
};
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct NcfStage {
    pub status: String,
    pub message: String,
    pub output_names: Vec<String>,
    pub input_indices: Vec<Option<usize>>,
    pub unavailable_outputs: Vec<String>,
    pub operator: Option<NcfOperator>,
}
#[derive(Debug, Serialize)]
pub struct NcfModelReport {
    pub recipe: String,
    pub source_sha256: String,
    pub graph_sha256: String,
    pub document_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_owner_id: Option<i32>,
    pub projection_status: String,
    pub projection_error: Option<String>,
    pub model: Option<NcfCompensation>,
    pub ordinary: NcfStage,
    pub residual: NcfStage,
    /// Explicit archived baselines; these never replace the applied stages.
    pub saved_stages: std::collections::BTreeMap<String, NcfStage>,
    pub limitations: Vec<String>,
}
#[derive(Debug, Serialize)]
pub struct NcfDerivedRead {
    pub recipe: String,
    pub stage: String,
    pub output_name: String,
    pub output_dtype: String,
    pub first_event: u64,
    pub events: usize,
    pub source_sha256: String,
    pub graph_sha256: String,
    pub document_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_owner_id: Option<i32>,
    pub source_channels: Vec<usize>,
    /// Source channel saturation, never inferred as a mask over another stream.
    pub saturated_input_events: usize,
    pub chunks_read: usize,
    pub ipc_bytes_read: usize,
}
fn unavailable(status: &str, message: impl Into<String>) -> NcfStage {
    NcfStage {
        status: status.into(),
        message: message.into(),
        output_names: vec![],
        input_indices: vec![],
        unavailable_outputs: vec![],
        operator: None,
    }
}
fn stage(d: &NcfDescriptor, model: &NcfCompensation, residual: bool) -> NcfStage {
    matrix_stage(
        d,
        model.unmix_type,
        if residual {
            model.residual.as_ref()
        } else {
            model.ordinary.as_ref()
        },
        residual,
    )
}
fn matrix_stage(
    d: &NcfDescriptor,
    unmix_type: i32,
    matrix: Option<&NcfMatrix>,
    residual: bool,
) -> NcfStage {
    if residual {
        if !d.layout.only_unmixed_data || !matches!(unmix_type, 1..=3) {
            return unavailable("not_applicable", "Residual-only execution requires stored pre-residual Unmix columns; detector spectral reference recovery is not implemented here");
        }
    } else if d.layout.only_unmixed_data || unmix_type != 0 {
        return unavailable(
            "not_applicable",
            "Ordinary channel compensation requires ordinary detector input",
        );
    }
    let Some(matrix) = matrix else {
        return unavailable(
            "absent",
            "No saved matrix is present; no identity model is fabricated",
        );
    };
    let operator = match matrix.effective_operator(residual) {
        Ok(v) => v,
        Err(e) => return unavailable("invalid", e),
    };
    if operator.parameters.is_empty() {
        return unavailable("empty", "Saved effective matrix has no output parameters");
    }
    let mut indices = vec![];
    for name in &operator.parameters {
        let source_name = if residual {
            format!("Unmix-{name}")
        } else {
            name.clone()
        };
        indices.push(d.layout.stored_names.iter().position(|n| *n == source_name));
    }
    let output_names: Vec<String> = operator
        .parameters
        .iter()
        .map(|n| {
            if residual {
                format!("Comp-Unmix-{n}")
            } else {
                format!("Comp-{n}")
            }
        })
        .collect();
    let unavailable_outputs: Vec<String> = output_names
        .iter()
        .enumerate()
        .filter(|(i, _)| {
            operator.coefficients[*i][*i] == 0.
                || indices[*i].is_none()
                || operator.coefficients[*i]
                    .iter()
                    .zip(&indices)
                    .any(|(c, index)| *c != 0. && index.is_none())
        })
        .map(|(_, name)| name.clone())
        .collect();
    let status = if unavailable_outputs.is_empty() {
        "ready"
    } else if unavailable_outputs.len() == output_names.len() {
        "not_applicable"
    } else {
        "partial"
    };
    NcfStage{status:status.into(),unavailable_outputs,message:"Explicit saved-operator view; outputs require an own-source term and all nonzero contributors. Native load-time calibration, control/specimen synchronization and UI postgain have not been applied".into(),output_names,input_indices:indices,operator:Some(operator)}
}

fn saved_stages(
    d: &NcfDescriptor,
    model: &NcfCompensation,
) -> std::collections::BTreeMap<String, NcfStage> {
    let states = &model.saved_states;
    [
        ("auto-ordinary", &states.auto_ordinary, false),
        ("control-ordinary", &states.control_ordinary, false),
        (
            "control-auto-ordinary",
            &states.control_auto_ordinary,
            false,
        ),
        ("control-residual", &states.control_residual, true),
    ]
    .into_iter()
    .map(|(name, saved, residual)| {
        let result = match saved {
            SavedField::Missing => unavailable(
                "missing",
                "Saved field missing; no load-time fallback has been applied",
            ),
            SavedField::Null => {
                unavailable("null", "Saved field is null; no applied matrix substituted")
            }
            SavedField::Invalid { error } => unavailable("invalid", error),
            SavedField::Decoded { value } => {
                matrix_stage(d, model.unmix_type, Some(value), residual)
            }
        };
        (name.into(), result)
    })
    .collect()
}

impl Project {
    pub(crate) fn ncf_graph(&self, stream: &str, d: &NcfDescriptor) -> Result<Vec<u8>> {
        let (head_len, len): (usize, usize) = self.conn.query_row(
            "SELECT length(source_header),length(source_text) FROM streams WHERE id=?1",
            [stream],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if head_len != 16 || len > 16 * 1024 * 1024 {
            return Err("NCF metadata outside budget".into());
        }
        let (header, bytes, hash): (Vec<u8>, Vec<u8>, String) = self.conn.query_row(
            "SELECT source_header,source_text,source_metadata_sha256 FROM streams WHERE id=?1",
            [stream],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        if metadata_digest(&header, &bytes) != hash {
            return Err("NCF metadata checksum mismatch".into());
        }
        d.verify_metadata(&header, &bytes)?;
        Ok(bytes)
    }
    /// Inspection never activates a model or changes original events.
    pub fn ncf_model_report(&self, stream: &str) -> Result<NcfModelReport> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let SourceDescriptor::Ncf(d) = self.descriptor(stream)? else {
            return Err("Expected NCF source stream".into());
        };
        self.ncf_model_in_snapshot(stream, &d, None)
    }
    pub fn ncf_owner_model_report(&self, stream: &str, owner: i32) -> Result<NcfModelReport> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let SourceDescriptor::Ncf(d) = self.descriptor(stream)? else {
            return Err("Expected NCF source stream".into());
        };
        self.ncf_model_in_snapshot(stream, &d, Some(owner))
    }
    fn ncf_model_in_snapshot(
        &self,
        stream: &str,
        d: &NcfDescriptor,
        owner: Option<i32>,
    ) -> Result<NcfModelReport> {
        let graph = self.ncf_graph(stream, d)?;
        let document = self.ncf_document(stream, d)?;
        let source_sha256: String = self.conn.query_row(
            "SELECT source_sha256 FROM streams WHERE id=?1",
            [stream],
            |r| r.get(0),
        )?;
        let mut result=NcfModelReport{recipe:"ncf-saved-operator-v1".into(),source_sha256,graph_sha256:digest(&graph),document_sha256:d.document_sha256.clone(),model_owner_id:owner,projection_status:"absent".into(),projection_error:None,model:None,ordinary:unavailable("absent","Graph absent"),residual:unavailable("absent","Graph absent"),saved_stages:Default::default(),limitations:vec![
            "Saved operators only; specimen/control links and load-time calibration adaptation are not reconstructed".into(),
            "Source words are immutable; derived output is f32 with recorded source Time/saturation interpretation".into(),
            "Postgain, transforms, display limits and gates are separate and are not applied".into(),
            "Full detector spectral reference/LS/WLS restoration is not implemented by this view".into(),
            "Automatic/control snapshots remain separate; manual flags do not imply a saved baseline is a pending proposal or an adopted result".into(),
        ]};
        if owner.is_some() {
            result.recipe = "ncf-saved-owner-operator-v1".into();
            result.limitations.push("Explicit archived owner model; not live link adoption, donor refitting or calibration adaptation".into());
        }
        let specimen = owner
            .map(|id| self.ncf_owner_specimen(stream, d, id))
            .transpose()?;
        if !d.layout.graph_present {
            return Ok(result);
        }
        let projected = if let Some(specimen) = specimen {
            if let Some(error) = specimen
                .model_errors
                .iter()
                .find(|e| e.starts_with("compensation:"))
            {
                Err(error.clone())
            } else {
                Ok(specimen.compensation)
            }
        } else {
            (|| -> std::result::Result<Option<NcfCompensation>, String> {
                let mut model = ncf_compensation::inspect_graph(&graph)?;
                let legacy = if let Some(bytes) = document {
                    ncf_compensation::inspect_exp_graph(&bytes)?
                } else {
                    vec![]
                };
                ncf_compensation::resolve_legacy(&mut model, &legacy)?;
                Ok(Some(model))
            })()
        };
        match projected {
            Ok(None) => {
                result.ordinary = unavailable(
                    "absent",
                    "Selected specimen has no saved compensation model",
                );
                result.residual = unavailable(
                    "absent",
                    "Selected specimen has no saved compensation model",
                );
            }
            Ok(Some(model)) => {
                result.projection_status =
                    if !model.embedded_present && model.resolved_legacy_id.is_none() {
                        "absent"
                    } else {
                        "decoded"
                    }
                    .into();
                result.ordinary = stage(d, &model, false);
                result.residual = stage(d, &model, true);
                result.saved_stages = saved_stages(d, &model);
                result.model = Some(model);
            }
            Err(e) => {
                result.projection_status = "invalid".into();
                result.projection_error = Some(e.clone());
                result.ordinary = unavailable("invalid", e.clone());
                result.residual = unavailable("invalid", e);
            }
        }
        Ok(result)
    }
    /// A bounded range of one decoded source or saved-operator output column.
    /// `column` indexes source columns for decoded, or model-report output_names
    /// for ordinary/residual. Returned bytes are canonical little-endian f32.
    pub fn read_ncf_derived(
        &self,
        stream: &str,
        stage_name: &str,
        column: usize,
        first: u64,
        count: usize,
    ) -> Result<(ColumnBlock, NcfDerivedRead)> {
        let end = first
            .checked_add(count as u64)
            .ok_or("Derived range overflow")?;
        self.read_ncf_derived_from(stream, None, stage_name, column, first..end)
    }
    pub fn read_ncf_owner_derived(
        &self,
        stream: &str,
        owner: i32,
        stage: &str,
        column: usize,
        range: std::ops::Range<u64>,
    ) -> Result<(ColumnBlock, NcfDerivedRead)> {
        if !matches!(
            stage,
            "ordinary"
                | "residual"
                | "auto-ordinary"
                | "control-ordinary"
                | "control-auto-ordinary"
                | "control-residual"
        ) {
            return Err("Owner view requires an applied or explicitly saved matrix stage".into());
        }
        self.read_ncf_derived_from(stream, Some(owner), stage, column, range)
    }
    fn read_ncf_derived_from(
        &self,
        stream: &str,
        owner: Option<i32>,
        stage_name: &str,
        column: usize,
        range: std::ops::Range<u64>,
    ) -> Result<(ColumnBlock, NcfDerivedRead)> {
        let first = range.start;
        let count = usize::try_from(
            range
                .end
                .checked_sub(first)
                .ok_or("Reversed derived range")?,
        )?;
        let _snapshot = self.conn.unchecked_transaction()?;
        let descriptor = self.descriptor(stream)?;
        let SourceDescriptor::Ncf(d) = &descriptor else {
            return Err("Expected NCF source stream".into());
        };
        if count > 1_048_576
            || first
                .checked_add(count as u64)
                .is_none_or(|end| end > d.events)
        {
            return Err("Derived range outside stream or exceeds 1048576-event budget".into());
        }
        let report = self.ncf_model_in_snapshot(stream, d, owner)?;
        let mut derived = NcfDerivedRead {
            recipe: report.recipe,
            stage: stage_name.into(),
            output_name: String::new(),
            output_dtype: "f32".into(),
            first_event: first,
            events: count,
            source_sha256: report.source_sha256,
            graph_sha256: report.graph_sha256,
            document_sha256: report.document_sha256,
            model_owner_id: report.model_owner_id,
            source_channels: vec![],
            saturated_input_events: 0,
            chunks_read: 0,
            ipc_bytes_read: 0,
        };
        let mut saturated = vec![false; count];
        if report.saved_stages.contains_key(stage_name) {
            derived.recipe = if owner.is_some() {
                "ncf-saved-owner-state-operator-v1"
            } else {
                "ncf-saved-state-operator-v1"
            }
            .into();
        }
        let values = if stage_name == "decoded" {
            derived.output_name = d
                .layout
                .stored_names
                .get(column)
                .ok_or("Unknown source column")?
                .clone();
            let (values, mask, io) =
                self.decode_ncf_column(&descriptor, stream, column, first, count)?;
            derived.source_channels.push(column);
            add_io(&mut derived, &io);
            saturated = mask;
            values
        } else {
            let stage = match stage_name {
                "ordinary" => &report.ordinary,
                "residual" => &report.residual,
                name => report
                    .saved_stages
                    .get(name)
                    .ok_or("Unknown NCF derived stage")?,
            };
            if !matches!(stage.status.as_str(), "ready" | "partial") {
                return Err(format!(
                    "NCF {} stage {}: {}",
                    stage_name, stage.status, stage.message
                )
                .into());
            }
            derived.output_name = stage
                .output_names
                .get(column)
                .ok_or("Unknown model output column")?
                .clone();
            let operator = stage
                .operator
                .as_ref()
                .ok_or("Missing effective operator")?;
            let row = operator
                .coefficients
                .get(column)
                .ok_or("Unknown operator row")?;
            if row[column] == 0. {
                return Err(
                    "Saved operator output has no retained own-source term and is unavailable"
                        .into(),
                );
            }
            if stage.unavailable_outputs.contains(&derived.output_name) {
                return Err("Saved operator output requires a missing source column".into());
            }
            let mut values = vec![0_f64; count];
            for (&source, &coefficient) in stage.input_indices.iter().zip(row) {
                if coefficient == 0. {
                    continue;
                }
                let source = source.ok_or("Required source column is unavailable")?;
                let (input, mask, io) =
                    self.decode_ncf_column(&descriptor, stream, source, first, count)?;
                derived.source_channels.push(source);
                add_io(&mut derived, &io);
                for event in 0..count {
                    values[event] += f64::from(input[event]) * coefficient;
                    saturated[event] |= mask[event];
                }
            }
            values.into_iter().map(|v| v as f32).collect()
        };
        derived.saturated_input_events = saturated.iter().filter(|v| **v).count();
        Ok((
            ColumnBlock::new(
                ScalarType::F32,
                values.iter().flat_map(|v| v.to_le_bytes()).collect(),
            )?,
            derived,
        ))
    }
    pub(crate) fn decode_ncf_column(
        &self,
        descriptor: &SourceDescriptor,
        stream: &str,
        column: usize,
        first: u64,
        count: usize,
    ) -> Result<(Vec<f32>, Vec<bool>, ReadReport)> {
        let SourceDescriptor::Ncf(d) = descriptor else {
            return Err("Expected NCF source stream".into());
        };
        let (raw, io) =
            self.read_range_with_descriptor(descriptor, stream, column, first, count)?;
        let (values, saturation) = decode_words(&d.layout, column, raw.bytes())?;
        Ok((values, saturation, io))
    }
}

/// Whether this source column actually carries an A10 Height marker. A
/// supported column with no marked events differs from an unsupported one.
pub(super) fn a10_height(
    layout: &flow_core::ncf_layout::NcfLayout,
    channel: &flow_core::ncf_layout::NcfParameter,
) -> Result<bool> {
    if !layout.float_sample_data
        || layout.only_unmixed_data
        || !channel.is_height
        || channel.is_time
    {
        return Ok(false);
    }
    layout.instrument.is_a10.ok_or_else(|| {
        "Cannot decode Height saturation without source instrument identity; read-column preserves the raw words".into()
    })
}

pub(super) fn decode_words(
    layout: &flow_core::ncf_layout::NcfLayout,
    column: usize,
    bytes: &[u8],
) -> Result<(Vec<f32>, Vec<bool>)> {
    let mut values = Vec::with_capacity(bytes.len() / 4);
    let mut saturation = vec![false; bytes.len() / 4];
    append_words(layout, column, bytes, &mut values, |i| saturation[i] = true)?;
    Ok((values, saturation))
}

/// Append one contiguous range directly to its final event column. Saturation
/// indices are absolute within that column, including any preceding blocks.
pub(super) fn append_words(
    layout: &flow_core::ncf_layout::NcfLayout,
    column: usize,
    bytes: &[u8],
    values: &mut Vec<f32>,
    mut mark: impl FnMut(usize),
) -> Result<()> {
    let channel = layout
        .stored_channels
        .get(column)
        .ok_or("Unknown source column")?;
    let marked_height = a10_height(layout, channel)?;
    let (words, tail) = bytes.as_chunks::<4>();
    if !tail.is_empty() {
        return Err("Truncated NCF event word".into());
    }
    // This common path has no saturation bitmap or per-event channel decisions.
    if layout.float_sample_data && !marked_height {
        let scale = if channel.is_time { 5. } else { 1. };
        values.extend(words.iter().map(|&w| f32::from_le_bytes(w) * scale));
        return Ok(());
    }
    for &word in words {
        let mut value = if layout.float_sample_data {
            let x = f32::from_le_bytes(word);
            x * if channel.is_time { 5. } else { 1. }
        } else {
            let x = i64::from(i32::from_le_bytes(word));
            (if channel.is_time { x * 5 } else { x }) as f32
        };
        if marked_height && value > 20_000_000. {
            value -= 20_000_000.;
            mark(values.len());
        }
        values.push(value);
    }
    Ok(())
}
fn add_io(report: &mut NcfDerivedRead, io: &ReadReport) {
    report.chunks_read += io.chunks_read;
    report.ipc_bytes_read += io.ipc_bytes_read;
}
