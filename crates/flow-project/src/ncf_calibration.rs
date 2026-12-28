//! Explicit source-backed calibration previews. No load trigger is inferred.
use crate::{digest, ncf_spectral::NcfSpectralReport, Project, Result, SourceDescriptor};
use flow_core::{
    ncf_acquisition_calibration::{self, NcfAcquisitionCalibration},
    ncf_saved_state::SavedField,
    ncf_spectral::{SavedReferenceSpectra, SpectralPulse},
    ncf_spectral_transition::{self, SavedGainTarget, SavedLaserTarget},
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "operation",
    content = "target",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum NcfCalibrationOperation {
    Gains(SavedGainTarget),
    Lasers(SavedLaserTarget),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NcfCalibrationRequest {
    pub owner_id: Option<i32>,
    /// Explicit order matters: gain reset and laser invalidation are different.
    pub operations: Vec<NcfCalibrationOperation>,
}
#[derive(Debug, Clone, Serialize)]
pub struct NcfCalibrationStep {
    pub operation: String,
    pub changed: bool,
    pub diagnostics: Vec<String>,
}
#[derive(Debug, Clone, Serialize)]
pub struct NcfCalibrationAudit {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub acquired_basis: Option<crate::ncf_acquisition::NcfAcquiredBasis>,
    pub request: NcfCalibrationRequest,
    pub request_sha256: String,
    pub steps: Vec<NcfCalibrationStep>,
}

impl Project {
    pub fn ncf_acquisition_calibration_report(
        &self,
        stream: &str,
    ) -> Result<SavedField<NcfAcquisitionCalibration>> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let SourceDescriptor::Ncf(d) = self.descriptor(stream)? else {
            return Err("Expected NCF source stream".into());
        };
        let graph = self.ncf_graph(stream, &d)?;
        if !d.layout.graph_present {
            return Ok(SavedField::Missing);
        }
        Ok(match ncf_acquisition_calibration::inspect_graph(&graph) {
            Ok(value) => SavedField::Decoded { value },
            Err(error) => SavedField::Invalid { error },
        })
    }

    pub fn ncf_calibrated_spectral_report(
        &self,
        stream: &str,
        request: &NcfCalibrationRequest,
    ) -> Result<NcfSpectralReport> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let SourceDescriptor::Ncf(d) = self.descriptor(stream)? else {
            return Err("Expected NCF source stream".into());
        };
        let mut report = self.ncf_spectral_in_snapshot(stream, &d, request.owner_id)?;
        Self::calibrate_spectral_report(&mut report, &d.layout.stored_names, request)?;
        Ok(report)
    }

    pub(crate) fn calibrate_spectral_report(
        report: &mut NcfSpectralReport,
        inputs: &[String],
        request: &NcfCalibrationRequest,
    ) -> Result<()> {
        if request.operations.is_empty() || request.operations.len() > 16 {
            return Err("Calibration requires 1 to 16 explicit operations".into());
        }
        let mut model = report
            .model
            .clone()
            .ok_or("No decoded saved reference model to calibrate")?;
        let mut references = SavedReferenceSpectra {
            calibration: model.calibration.clone(),
            height: model.height.clone(),
            area: model.area.clone(),
            disabled_dyes: model.disabled_dyes.clone(),
            unstained_controls: model.unstained_controls.clone(),
            active_unstained_owner: model.active_unstained_owner.clone(),
            archived_metadata_fields: model.archived_metadata_fields.clone(),
        };
        let mut steps = Vec::new();
        for operation in &request.operations {
            let (name, result) = match operation {
                NcfCalibrationOperation::Gains(target) => (
                    "gains",
                    ncf_spectral_transition::validate_gains(&references, target)?,
                ),
                NcfCalibrationOperation::Lasers(target) => (
                    "lasers",
                    ncf_spectral_transition::validate_lasers(&references, target)?,
                ),
            };
            steps.push(NcfCalibrationStep {
                operation: name.into(),
                changed: result.changed,
                diagnostics: result.diagnostics,
            });
            references = result.references;
        }
        model.calibration = references.calibration;
        model.height = references.height;
        model.area = references.area;
        // Only update a report after every operation succeeded. The source store
        // is read-only and the original archived model never changes.
        for (pulse, view) in [
            (SpectralPulse::Height, &mut report.height),
            (SpectralPulse::Area, &mut report.area),
        ] {
            if view.status == "not_applicable" {
                continue;
            }
            match model.prepare(pulse, inputs) {
                Ok(prepared) => {
                    view.status = "ready".into();
                    view.output_names = prepared
                        .output_names
                        .iter()
                        .map(|n| format!("Unmix-{n}"))
                        .collect();
                    view.prepared = Some(prepared);
                    view.message =
                        "Explicit calibrated saved-reference preview; no live source subscription"
                            .into();
                }
                Err(error) => {
                    view.status = "invalid".into();
                    view.message = error;
                    view.prepared = None;
                    view.output_names.clear();
                }
            }
        }
        if let Some(op) = report
            .residual
            .operator
            .as_ref()
            .filter(|_| report.residual.status != "not_applicable")
        {
            let available: Vec<_> = [&report.height, &report.area]
                .into_iter()
                .filter_map(|p| p.prepared.as_ref())
                .flat_map(|p| p.output_names.iter())
                .collect();
            report.residual.input_indices = op
                .parameters
                .iter()
                .map(|n| available.iter().position(|a| *a == n))
                .collect();
            report.residual.unavailable_outputs = report
                .residual
                .output_names
                .iter()
                .enumerate()
                .filter(|(i, _)| {
                    op.coefficients[*i][*i] == 0.
                        || report.residual.input_indices[*i].is_none()
                        || op.coefficients[*i]
                            .iter()
                            .zip(&report.residual.input_indices)
                            .any(|(c, index)| *c != 0. && index.is_none())
                })
                .map(|(_, n)| n.clone())
                .collect();
            report.residual.status = if report.residual.unavailable_outputs.is_empty() {
                "ready"
            } else if report.residual.unavailable_outputs.len()
                == report.residual.output_names.len()
            {
                "not_applicable"
            } else {
                "partial"
            }
            .into();
        }
        report.recipe = "ncf-explicit-calibration-v1".into();
        report.model = Some(model);
        report.calibration = Some(NcfCalibrationAudit {
            acquired_basis: None,
            request: request.clone(),
            request_sha256: digest(&serde_json::to_vec(request)?),
            steps,
        });
        report.limitations=vec![
            "Explicit gain/laser validator transitions only; acquisition-wrapper fallbacks and saved-load triggers are not inferred".into(),
            "No live control adoption, gate refitting, source-word mutation or residual-coefficient rescaling".into(),
            "Unknown required projected fields reject; archived metadata remains source provenance, not updated acquisition evidence".into(),
            "Target context is caller-supplied; agreement with actual acquisition settings is not automatically established".into(),
        ];
        Ok(())
    }
}
