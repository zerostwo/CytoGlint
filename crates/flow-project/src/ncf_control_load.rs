//! Fresh-source local control preparation, separate from accepted/owner models.
use crate::{
    digest,
    ncf::NcfDescriptor,
    ncf_spectral::{no_residual, pulse_report, residual_report, unavailable, NcfSpectralReport},
    Project, Result, SourceDescriptor,
};
use flow_core::{
    ncf_compensation,
    ncf_saved_state::SavedField,
    ncf_spectral::SpectralPulse,
    ncf_spectral_load::{self, PreparedSpectralControlLoad},
};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct NcfControlLoadReport {
    pub recipe: String,
    pub source_sha256: String,
    pub graph_sha256: String,
    pub document_sha256: Option<String>,
    pub owner_group_id: i32,
    pub prepared: PreparedSpectralControlLoad,
}

#[derive(Debug, Clone, Serialize)]
pub struct NcfControlLoadAudit {
    pub recipe: String,
    pub owner_group_id: i32,
    pub preparation_sha256: String,
}

impl Project {
    pub fn ncf_control_load_report(&self, stream: &str) -> Result<NcfControlLoadReport> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let SourceDescriptor::Ncf(d) = self.descriptor(stream)? else {
            return Err("Expected NCF stream".into());
        };
        self.ncf_control_load_in_snapshot(stream, &d)
    }

    pub(crate) fn ncf_control_load_in_snapshot(
        &self,
        stream: &str,
        d: &NcfDescriptor,
    ) -> Result<NcfControlLoadReport> {
        let graph = self.ncf_graph(stream, d)?;
        if !d.layout.graph_present {
            return Err("Control preparation requires archived SampleGraph".into());
        }
        let owner_group_id = i32::try_from(
            d.source_group_id
                .ok_or("Control sample has no saved specimen group")?,
        )?;
        let owner = self.ncf_owner_specimen(stream, d, owner_group_id)?;
        if !matches!(owner.effective_control_type, 3 | 4) {
            return Err(
                "Local spectral load preparation requires a saved spectral control specimen".into(),
            );
        }
        let legacy = self
            .ncf_document(stream, d)?
            .map(|bytes| ncf_compensation::inspect_exp_graph(&bytes))
            .transpose()?
            .unwrap_or_default();
        let prepared = ncf_spectral_load::prepare_control_graph_with_legacy(
            &graph,
            owner.effective_control_type,
            &owner.flags,
            &legacy,
        )?;
        let source_sha256 = self.conn.query_row(
            "SELECT source_sha256 FROM streams WHERE id=?1",
            [stream],
            |r| r.get(0),
        )?;
        Ok(NcfControlLoadReport {
            recipe: "ncf-control-load-preparation-v1".into(),
            source_sha256,
            graph_sha256: digest(&graph),
            document_sha256: d.document_sha256.clone(),
            owner_group_id,
            prepared,
        })
    }

    pub fn ncf_control_spectral_report(&self, stream: &str) -> Result<NcfSpectralReport> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let SourceDescriptor::Ncf(d) = self.descriptor(stream)? else {
            return Err("Expected NCF stream".into());
        };
        self.ncf_control_spectral_in_snapshot(stream, &d)
    }

    pub(crate) fn ncf_control_spectral_in_snapshot(
        &self,
        stream: &str,
        d: &NcfDescriptor,
    ) -> Result<NcfSpectralReport> {
        let load = self.ncf_control_load_in_snapshot(stream, d)?;
        let mut report = self.ncf_spectral_in_snapshot(stream, d, None)?;
        report.recipe = "ncf-loaded-control-spectral-v1".into();
        report.control_load = Some(NcfControlLoadAudit {
            recipe: load.recipe,
            owner_group_id: load.owner_group_id,
            preparation_sha256: digest(&serde_json::to_vec(&load.prepared)?),
        });
        report.model = None;
        report.projection_error = None;
        match &load.prepared.local_spectral {
            SavedField::Decoded { value: model } => {
                report.projection_status = "decoded".into();
                report.model = Some(model.clone());
                if d.layout.only_unmixed_data {
                    report.height = unavailable(
                        "not_applicable",
                        "Local spectral references require detector input",
                    );
                    report.area = unavailable(
                        "not_applicable",
                        "Local spectral references require detector input",
                    );
                    report.residual = no_residual(
                        "not_applicable",
                        "Local spectral solve cannot consume stored dye data",
                    );
                } else {
                    report.height = pulse_report(model, SpectralPulse::Height, d);
                    report.area = pulse_report(model, SpectralPulse::Area, d);
                    let residual = match &load.prepared.local_residual {
                        SavedField::Decoded { value } => Ok(Some(value.clone())),
                        SavedField::Null => Ok(None),
                        SavedField::Missing => {
                            Err("Local residual remains unknown after load preparation".into())
                        }
                        SavedField::Invalid { error } => Err(error.clone()),
                    };
                    report.residual = residual_report(residual, &[&report.height, &report.area]);
                }
            }
            SavedField::Invalid { error } => {
                report.projection_status = "invalid".into();
                report.projection_error = Some(error.clone());
                report.height = unavailable("invalid", error);
                report.area = unavailable("invalid", error);
                report.residual = no_residual("invalid", error);
            }
            SavedField::Missing | SavedField::Null => {
                report.projection_status = "absent".into();
                report.height = unavailable(
                    "absent",
                    "No local references after native saved-load fallback",
                );
                report.area = unavailable(
                    "absent",
                    "No local references after native saved-load fallback",
                );
                report.residual =
                    no_residual("not_applicable", "Local reference outputs are absent");
            }
        }
        report.limitations = vec![
            "Local saved control preparation and numerical view only; accepted sample and owner models are unchanged".into(),
            "No owner aggregation, self-source substitution, live subscription, gate refitting or implicit acquisition calibration".into(),
            "Ordinary EnableLink is not interpreted as a spectral subscription".into(),
        ];
        report.limitations.extend(load.prepared.limitations);
        Ok(report)
    }
}
