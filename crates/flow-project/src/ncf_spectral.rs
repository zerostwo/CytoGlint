//! Bounded saved-reference spectral views; no mutation or active workspace adoption.
use crate::{digest, ncf::NcfDescriptor, ncf_derived::NcfStage, Project, Result, SourceDescriptor};
use flow_core::{
    ncf_compensation,
    ncf_saved_state::SavedField,
    ncf_spectral::{self, NcfSpectral, PreparedNcfSpectral, SpectralPulse},
    ncf_spectral_palette::{self, NcfSpectralPaletteItem},
    numerics::MatrixDiagnostics,
    typed_events::{ColumnBlock, ScalarType},
};
use serde::Serialize;
use std::collections::BTreeSet;

enum CalibrationMode<'a> {
    Explicit(&'a crate::ncf_calibration::NcfCalibrationRequest),
    Acquired,
    LoadedControl,
}

#[derive(Debug, Serialize)]
pub struct NcfPulseReport {
    pub status: String,
    pub message: String,
    pub output_names: Vec<String>,
    pub prepared: Option<PreparedNcfSpectral>,
}
#[derive(Debug, Serialize)]
pub struct NcfSpectralReport {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub control_load: Option<crate::ncf_control_load::NcfControlLoadAudit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calibration: Option<crate::ncf_calibration::NcfCalibrationAudit>,
    pub recipe: String,
    pub source_sha256: String,
    pub graph_sha256: String,
    pub document_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_owner_id: Option<i32>,
    pub projection_status: String,
    pub projection_error: Option<String>,
    pub model: Option<NcfSpectral>,
    /// Independent saved palette. Never an inferred live source subscription.
    pub saved_setup: SavedField<Vec<NcfSpectralPaletteItem>>,
    pub height: NcfPulseReport,
    pub area: NcfPulseReport,
    pub residual: NcfStage,
    pub limitations: Vec<String>,
}
#[derive(Debug, Serialize)]
pub struct NcfSpectralRead {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub control_load: Option<crate::ncf_control_load::NcfControlLoadAudit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calibration: Option<crate::ncf_calibration::NcfCalibrationAudit>,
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
    pub saturated_input_events: usize,
    pub chunks_read: usize,
    pub ipc_bytes_read: usize,
    pub batches: usize,
    pub solves: Vec<NcfSolveReport>,
}
#[derive(Debug, Serialize)]
pub struct NcfSolveReport {
    pub pulse: String,
    pub first_event: u64,
    pub events: usize,
    pub diagnostics: MatrixDiagnostics,
}
pub(crate) fn unavailable(status: &str, message: impl Into<String>) -> NcfPulseReport {
    NcfPulseReport {
        status: status.into(),
        message: message.into(),
        output_names: vec![],
        prepared: None,
    }
}
pub(crate) fn no_residual(status: &str, message: impl Into<String>) -> NcfStage {
    NcfStage {
        status: status.into(),
        message: message.into(),
        output_names: vec![],
        input_indices: vec![],
        unavailable_outputs: vec![],
        operator: None,
    }
}
pub(crate) fn pulse_report(
    model: &NcfSpectral,
    pulse: SpectralPulse,
    d: &NcfDescriptor,
) -> NcfPulseReport {
    if !model.has_pulse(pulse) {
        return unavailable("absent", "No saved reference spectra for this pulse");
    }
    match model.prepare(pulse, &d.layout.stored_names) {
        Ok(prepared) => NcfPulseReport {status:"ready".into(), message:"Explicit saved-reference calculation; live calibration and specimen synchronization are not applied".into(), output_names:prepared.output_names.iter().map(|n|format!("Unmix-{n}")).collect(),prepared:Some(prepared)},
        Err(e) => unavailable("invalid",e),
    }
}
pub(crate) fn residual_report(
    projected: std::result::Result<Option<ncf_compensation::NcfMatrix>, String>,
    pulses: &[&NcfPulseReport],
) -> NcfStage {
    let matrix = match projected {
        Ok(v) => v,
        Err(e) => return no_residual("invalid", e),
    };
    let Some(matrix) = matrix else {
        return no_residual(
            "absent",
            "No saved residual matrix; no identity matrix fabricated",
        );
    };
    let operator = match matrix.effective_operator(true) {
        Ok(v) => v,
        Err(e) => return no_residual("invalid", e),
    };
    if operator.parameters.is_empty() {
        return no_residual("empty", "Saved residual has no enabled outputs");
    }
    let available: Vec<_> = pulses
        .iter()
        .filter_map(|p| p.prepared.as_ref())
        .flat_map(|p| p.output_names.iter())
        .collect();
    let input_indices: Vec<_> = operator
        .parameters
        .iter()
        .map(|n| available.iter().position(|p| *p == n))
        .collect();
    let output_names: Vec<_> = operator
        .parameters
        .iter()
        .map(|n| format!("Comp-Unmix-{n}"))
        .collect();
    let unavailable_outputs: Vec<_> = output_names
        .iter()
        .enumerate()
        .filter(|(i, _)| {
            operator.coefficients[*i][*i] == 0.
                || input_indices[*i].is_none()
                || operator.coefficients[*i]
                    .iter()
                    .zip(&input_indices)
                    .any(|(c, index)| *c != 0. && index.is_none())
        })
        .map(|(_, n)| n.clone())
        .collect();
    let status = if unavailable_outputs.is_empty() {
        "ready"
    } else if unavailable_outputs.len() == output_names.len() {
        "not_applicable"
    } else {
        "partial"
    };
    NcfStage {status:status.into(),message:"Residual runs after f32 unmix output, in saved parameter order, including cross-pulse contributors".into(),output_names,input_indices,unavailable_outputs,operator:Some(operator)}
}
impl Project {
    pub fn ncf_spectral_report(&self, stream: &str) -> Result<NcfSpectralReport> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let SourceDescriptor::Ncf(d) = self.descriptor(stream)? else {
            return Err("Expected NCF source stream".into());
        };
        self.ncf_spectral_in_snapshot(stream, &d, None)
    }
    pub fn ncf_owner_spectral_report(&self, stream: &str, owner: i32) -> Result<NcfSpectralReport> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let SourceDescriptor::Ncf(d) = self.descriptor(stream)? else {
            return Err("Expected NCF source stream".into());
        };
        self.ncf_spectral_in_snapshot(stream, &d, Some(owner))
    }
    pub(crate) fn ncf_spectral_in_snapshot(
        &self,
        stream: &str,
        d: &NcfDescriptor,
        owner: Option<i32>,
    ) -> Result<NcfSpectralReport> {
        let graph = self.ncf_graph(stream, d)?;
        self.ncf_document(stream, d)?;
        let source_sha256 = self.conn.query_row(
            "SELECT source_sha256 FROM streams WHERE id=?1",
            [stream],
            |r| r.get(0),
        )?;
        let mut report=NcfSpectralReport {control_load:None,calibration:None,recipe:"ncf-saved-spectral-v1".into(),source_sha256,graph_sha256:digest(&graph),document_sha256:d.document_sha256.clone(),model_owner_id:owner,projection_status:"absent".into(),projection_error:None,model:None,saved_setup:SavedField::Missing,height:unavailable("absent","Graph absent"),area:unavailable("absent","Graph absent"),residual:no_residual("absent","Graph absent"),limitations:vec![
            "Saved reference vectors only; active specimen bindings, load-time calibration adaptation and legacy reference migration are not reconstructed".into(),
            "Source words are immutable; explicit Time/A10 decoding precedes LS/WLS, f32 rounding precedes residual correction".into(),
            "Postgain, plot transforms, gates and history are not applied".into(),
            "Saved calibration and reference palettes are projected independently; palette source names are provenance, not live donor identities".into(),
        ]};
        if owner.is_some() {
            report.recipe = "ncf-saved-owner-spectral-v1".into();
            report.limitations.push("Explicit archived owner references and residual; not live binding, donor refitting or calibration adaptation".into());
        }
        let specimen = owner
            .map(|id| self.ncf_owner_specimen(stream, d, id))
            .transpose()?;
        report.saved_setup = if let Some(specimen) = &specimen {
            specimen.spectral_library_setup.clone()
        } else if d.layout.graph_present {
            let parse = || -> std::result::Result<_, String> {
                let doc = flow_core::nrbf::parse(&graph)?;
                let sample = doc.root()?.as_class().ok_or("Expected saved SampleGraph")?;
                Ok(ncf_spectral_palette::inspect_recipient(&doc, sample))
            };
            parse().unwrap_or_else(|error| SavedField::Invalid { error })
        } else {
            SavedField::Missing
        };
        if !d.layout.graph_present {
            return Ok(report);
        }
        let projected = if let Some(specimen) = &specimen {
            match specimen
                .model_errors
                .iter()
                .find(|e| e.starts_with("spectral:"))
            {
                Some(error) => Err(error.clone()),
                None => Ok(specimen.spectral.clone()),
            }
        } else {
            ncf_spectral::inspect_graph(&graph)
        };
        match projected {
            Ok(Some(model)) => {
                report.projection_status = "decoded".into();
                if d.layout.only_unmixed_data {
                    report.height = if model.has_pulse(SpectralPulse::Height) {
                        unavailable(
                            "not_applicable",
                            "Stored OnlyUnmixed data is not detector input",
                        )
                    } else {
                        unavailable("absent", "No saved reference spectra for this pulse")
                    };
                    report.area = if model.has_pulse(SpectralPulse::Area) {
                        unavailable(
                            "not_applicable",
                            "Stored OnlyUnmixed data is not detector input",
                        )
                    } else {
                        unavailable("absent", "No saved reference spectra for this pulse")
                    };
                    report.residual = no_residual(
                        "not_applicable",
                        "Use the residual stage for stored pre-residual dye data",
                    );
                } else {
                    report.height = pulse_report(&model, SpectralPulse::Height, d);
                    report.area = pulse_report(&model, SpectralPulse::Area, d);
                    let residual = if let Some(specimen) = &specimen {
                        match specimen
                            .model_errors
                            .iter()
                            .find(|e| e.starts_with("compensation:"))
                        {
                            Some(error) => Err(error.clone()),
                            None => Ok(specimen
                                .compensation
                                .as_ref()
                                .and_then(|m| m.residual.clone())),
                        }
                    } else {
                        ncf_compensation::inspect_graph(&graph).map(|m| m.residual)
                    };
                    report.residual = residual_report(residual, &[&report.height, &report.area]);
                }
                report.model = Some(model);
            }
            Ok(None) => {
                report.height = unavailable("absent", "No saved spectral reference model");
                report.area = unavailable("absent", "No saved spectral reference model");
                report.residual =
                    no_residual("not_applicable", "Detector spectral references are absent");
            }
            Err(e) => {
                report.projection_status = "invalid".into();
                report.projection_error = Some(e.clone());
                report.height = unavailable("invalid", e.clone());
                report.area = unavailable("invalid", e.clone());
                report.residual = no_residual("invalid", e);
            }
        }
        Ok(report)
    }
    /// Read one dye output with bounded solve batches inside one source snapshot.
    pub fn read_ncf_spectral(
        &self,
        stream: &str,
        stage: &str,
        column: usize,
        first: u64,
        count: usize,
    ) -> Result<(ColumnBlock, NcfSpectralRead)> {
        let end = first
            .checked_add(count as u64)
            .ok_or("Spectral range overflow")?;
        self.read_ncf_spectral_from(stream, None, stage, column, first..end, None)
    }
    pub fn read_ncf_owner_spectral(
        &self,
        stream: &str,
        owner: i32,
        stage: &str,
        column: usize,
        range: std::ops::Range<u64>,
    ) -> Result<(ColumnBlock, NcfSpectralRead)> {
        self.read_ncf_spectral_from(stream, Some(owner), stage, column, range, None)
    }
    pub fn read_ncf_calibrated_spectral(
        &self,
        stream: &str,
        request: &crate::ncf_calibration::NcfCalibrationRequest,
        stage: &str,
        column: usize,
        range: std::ops::Range<u64>,
    ) -> Result<(ColumnBlock, NcfSpectralRead)> {
        self.read_ncf_spectral_from(
            stream,
            request.owner_id,
            stage,
            column,
            range,
            Some(CalibrationMode::Explicit(request)),
        )
    }
    pub fn read_ncf_acquired_spectral(
        &self,
        stream: &str,
        owner: Option<i32>,
        stage: &str,
        column: usize,
        range: std::ops::Range<u64>,
    ) -> Result<(ColumnBlock, NcfSpectralRead)> {
        self.read_ncf_spectral_from(
            stream,
            owner,
            stage,
            column,
            range,
            Some(CalibrationMode::Acquired),
        )
    }
    pub fn read_ncf_control_spectral(
        &self,
        stream: &str,
        stage: &str,
        column: usize,
        range: std::ops::Range<u64>,
    ) -> Result<(ColumnBlock, NcfSpectralRead)> {
        self.read_ncf_spectral_from(
            stream,
            None,
            stage,
            column,
            range,
            Some(CalibrationMode::LoadedControl),
        )
    }
    #[allow(clippy::too_many_arguments)]
    fn read_ncf_spectral_from(
        &self,
        stream: &str,
        owner: Option<i32>,
        stage: &str,
        column: usize,
        range: std::ops::Range<u64>,
        calibration: Option<CalibrationMode<'_>>,
    ) -> Result<(ColumnBlock, NcfSpectralRead)> {
        let first = range.start;
        let count = usize::try_from(
            range
                .end
                .checked_sub(first)
                .ok_or("Reversed spectral range")?,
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
            return Err("Spectral range outside stream or exceeds 1048576-event budget".into());
        }
        let mut model = if matches!(calibration, Some(CalibrationMode::LoadedControl)) {
            self.ncf_control_spectral_in_snapshot(stream, d)?
        } else {
            self.ncf_spectral_in_snapshot(stream, d, owner)?
        };
        match calibration {
            Some(CalibrationMode::Explicit(request)) => {
                Self::calibrate_spectral_report(&mut model, &d.layout.stored_names, request)?
            }
            Some(CalibrationMode::Acquired) => {
                self.apply_acquisition_in_snapshot(stream, d, &mut model)?
            }
            Some(CalibrationMode::LoadedControl) => {}
            None => {}
        }
        let pulses = [&model.height, &model.area];
        // Final residual can involve either or both pulse families. Never assume
        // the saved residual matrix has zero cross-family coefficients.
        let (output_name, terms): (String, Vec<(usize, usize, f64)>) = if stage
            == "spectral-residual"
        {
            let residual = &model.residual;
            if !matches!(residual.status.as_str(), "ready" | "partial") {
                return Err(
                    format!("Residual stage {}: {}", residual.status, residual.message).into(),
                );
            }
            let name = residual
                .output_names
                .get(column)
                .ok_or("Unknown residual output column")?
                .clone();
            if residual.unavailable_outputs.contains(&name) {
                return Err(
                    "Residual output requires an unavailable dye or own-source term".into(),
                );
            }
            let op = residual
                .operator
                .as_ref()
                .ok_or("Missing residual operator")?;
            let mut terms = vec![];
            for (parameter, &coefficient) in op.parameters.iter().zip(&op.coefficients[column]) {
                if coefficient == 0. {
                    continue;
                }
                let location = pulses
                    .iter()
                    .enumerate()
                    .find_map(|(family, p)| {
                        p.prepared
                            .as_ref()
                            .and_then(|v| v.output_names.iter().position(|n| n == parameter))
                            .map(|index| (family, index))
                    })
                    .ok_or("Required pre-residual dye is unavailable")?;
                terms.push((location.0, location.1, coefficient));
            }
            (name, terms)
        } else {
            let family = match stage {
                "spectral-height" => 0,
                "spectral-area" => 1,
                _ => return Err("Unknown spectral stage".into()),
            };
            let pulse = pulses[family];
            if pulse.status != "ready" {
                return Err(format!("Spectral stage {}: {}", pulse.status, pulse.message).into());
            }
            (
                pulse
                    .output_names
                    .get(column)
                    .ok_or("Unknown spectral output column")?
                    .clone(),
                vec![(family, column, 1.)],
            )
        };
        let needed: BTreeSet<_> = terms.iter().map(|t| t.0).collect();
        let width: usize = needed
            .iter()
            .map(|&family| {
                let p = pulses[family].prepared.as_ref().unwrap();
                p.input_indices.len() + p.output_names.len()
            })
            .sum();
        let batch_limit = 65_536.min(1_048_576 / width.max(1)).max(1);
        let channels: BTreeSet<_> = needed
            .iter()
            .flat_map(|&i| {
                pulses[i]
                    .prepared
                    .as_ref()
                    .unwrap()
                    .input_indices
                    .iter()
                    .copied()
            })
            .collect();
        let mut report = NcfSpectralRead {
            control_load: model.control_load.clone(),
            calibration: model.calibration.clone(),
            recipe: model.recipe.clone(),
            stage: stage.into(),
            output_name,
            output_dtype: "f32".into(),
            first_event: first,
            events: count,
            source_sha256: model.source_sha256.clone(),
            graph_sha256: model.graph_sha256.clone(),
            document_sha256: model.document_sha256.clone(),
            model_owner_id: model.model_owner_id,
            source_channels: channels.into_iter().collect(),
            saturated_input_events: 0,
            chunks_read: 0,
            ipc_bytes_read: 0,
            batches: 0,
            solves: vec![],
        };
        let mut bytes = Vec::with_capacity(count * 4);
        let mut offset = 0;
        loop {
            let size = (count - offset).min(batch_limit);
            let mut outputs: [Option<Vec<Vec<f32>>>; 2] = [None, None];
            let mut saturated = vec![false; size];
            for &family in &needed {
                let prepared = pulses[family].prepared.as_ref().unwrap();
                let mut columns = Vec::with_capacity(prepared.input_indices.len());
                for &source in &prepared.input_indices {
                    let (values, mask, io) = self.decode_ncf_column(
                        &descriptor,
                        stream,
                        source,
                        first + offset as u64,
                        size,
                    )?;
                    report.chunks_read += io.chunks_read;
                    report.ipc_bytes_read += io.ipc_bytes_read;
                    for (a, b) in saturated.iter_mut().zip(mask) {
                        *a |= b;
                    }
                    columns.push(values);
                }
                let result = prepared.apply(&columns)?;
                report.solves.push(NcfSolveReport {
                    pulse: if family == 0 { "height" } else { "area" }.into(),
                    first_event: first + offset as u64,
                    events: size,
                    diagnostics: result.diagnostics,
                });
                outputs[family] = Some(result.columns);
            }
            for event in 0..size {
                let value = if stage == "spectral-residual" {
                    let mut value = 0_f64;
                    for &(family, index, coefficient) in &terms {
                        value += f64::from(outputs[family].as_ref().unwrap()[index][event])
                            * coefficient;
                    }
                    value as f32
                } else {
                    let (family, index, _) = terms[0];
                    outputs[family].as_ref().unwrap()[index][event]
                };
                bytes.extend_from_slice(&value.to_le_bytes());
            }
            report.saturated_input_events += saturated.iter().filter(|v| **v).count();
            report.batches += 1;
            offset += size;
            if offset == count {
                break;
            }
        }
        Ok((ColumnBlock::new(ScalarType::F32, bytes)?, report))
    }
}
