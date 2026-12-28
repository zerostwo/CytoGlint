//! Source-scoped saved specimen ownership and linked-control candidate inspection.
use crate::{digest, ncf::NcfDescriptor, Project, Result, SourceDescriptor};
use flow_core::{
    ncf_compensation,
    ncf_groups::{self, NcfGroups, NcfSpecimen},
};
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct NcfGroupReport {
    pub recipe: String,
    pub source_sha256: String,
    pub graph_sha256: String,
    pub document_sha256: Option<String>,
    pub source_group_id: Option<i64>,
    pub projection_status: String,
    pub projection_error: Option<String>,
    pub groups: Option<NcfGroups>,
    pub membership_status: String,
    pub specimen_group_id: Option<i32>,
    pub sample_link_enabled: Option<bool>,
    pub linked_control_id: Option<i32>,
    pub linked_control_error: Option<String>,
    pub binding_status: String,
    pub limitations: Vec<String>,
}
impl Project {
    pub fn ncf_group_report(&self, stream: &str) -> Result<NcfGroupReport> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let SourceDescriptor::Ncf(d) = self.descriptor(stream)? else {
            return Err("Expected NCF source stream".into());
        };
        let graph = self.ncf_graph(stream, &d)?;
        let document = self.ncf_document(stream, &d)?;
        let source_sha256 = self.conn.query_row(
            "SELECT source_sha256 FROM streams WHERE id=?1",
            [stream],
            |r| r.get(0),
        )?;
        let sample_link_enabled = ncf_compensation::inspect_graph(&graph)
            .ok()
            .filter(|m| m.embedded_present)
            .map(|m| m.flags.enable_link);
        let mut report=NcfGroupReport {recipe:"ncf-saved-groups-v1".into(),source_sha256,graph_sha256:digest(&graph),document_sha256:d.document_sha256.clone(),source_group_id:d.source_group_id,projection_status:"absent".into(),projection_error:None,groups:None,membership_status:"unresolved".into(),specimen_group_id:None,sample_link_enabled,linked_control_id:None,linked_control_error:None,binding_status:"unresolved".into(),limitations:vec![
            "Saved group hierarchy and link candidate only; live shared binding, gain adaptation and load-time synchronization have not been adopted".into(),
            "GroupID identifies the specimen's inherited group ID, not its separate specimen display ID".into(),
            "Absent or dangling ownership is not reassigned to an invented/default specimen".into(),
        ]};
        if let Some(document) = document {
            match ncf_groups::inspect_exp_graph(&document) {
                Ok(Some(groups)) => {
                    report.projection_status = "decoded".into();
                    report.membership_status = match d.source_group_id {
                        None => "missing_group_id",
                        Some(id) => match groups.nodes.iter().find(|n| i64::from(n.id) == id) {
                            None => "unknown_group",
                            Some(node) if node.specimen.is_none() => "not_specimen",
                            Some(node) => {
                                report.specimen_group_id = Some(node.id);
                                match groups.linked_control_for(node.id) {
                                    Ok(id) => report.linked_control_id = id,
                                    Err(e) => report.linked_control_error = Some(e),
                                };
                                "matched"
                            }
                        },
                    }
                    .into();
                    report.groups = Some(groups);
                }
                Ok(None) => {}
                Err(e) => {
                    report.projection_status = "invalid".into();
                    report.projection_error = Some(e);
                }
            }
        }
        report.binding_status = match sample_link_enabled {
            Some(false) => "detached",
            Some(true) if report.linked_control_id.is_some() => "saved_candidate",
            Some(true) => "unresolved",
            None => "unknown",
        }
        .into();
        Ok(report)
    }
    /// Resolve only inside the requesting stream's immutable source document.
    pub(crate) fn ncf_owner_specimen(
        &self,
        stream: &str,
        d: &NcfDescriptor,
        owner: i32,
    ) -> Result<NcfSpecimen> {
        let document = self
            .ncf_document(stream, d)?
            .ok_or("Saved owner selection requires an archived NCF document")?;
        let groups = ncf_groups::inspect_exp_graph(&document)?
            .ok_or("Saved NCF group hierarchy is absent")?;
        groups
            .nodes
            .into_iter()
            .find(|n| n.id == owner)
            .ok_or("Unknown source specimen owner ID")?
            .specimen
            .ok_or_else(|| "Selected source group is not a specimen".into())
    }
}
