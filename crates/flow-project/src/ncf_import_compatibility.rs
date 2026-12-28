//! Recompute library compatibility against one exact archived acquisition.
//! Results are diagnostics, not source insertion or acceptance of a model.
use crate::{digest, Project, Result, SourceDescriptor};
use flow_core::{
    native_import_compatibility::{
        evaluate, ImportCandidate, ImportCompatibility, ImportOptions, ImportTarget,
    },
    native_library::NativeLibraryTransfer,
};
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct NcfLibraryCompatibilityReport {
    pub recipe: &'static str,
    pub source_sha256: String,
    pub graph_sha256: String,
    pub stream_id: String,
    pub library_sha256: String,
    pub options: ImportOptions,
    pub target: ImportTarget,
    pub records: Vec<LibraryCompatibilityRecord>,
}
#[derive(Debug, Serialize)]
pub struct LibraryCompatibilityRecord {
    pub id: String,
    pub revision: u64,
    pub compatibility: ImportCompatibility,
}
impl Project {
    /// This selects an acquired SampleData stream. Control-dialog first-member
    /// selection and data-less system-instrument resolution are separate callers.
    pub fn ncf_library_compatibility_report(
        &self,
        stream: &str,
        library: &NativeLibraryTransfer,
        options: &ImportOptions,
    ) -> Result<NcfLibraryCompatibilityReport> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let SourceDescriptor::Ncf(descriptor) = self.descriptor(stream)? else {
            return Err(
                "Native library preflight currently requires an archived NCF acquisition".into(),
            );
        };
        if !descriptor.layout.graph_present {
            return Err("Missing source acquisition graph".into());
        }
        let library = NativeLibraryTransfer::from_value(serde_json::to_value(library)?)?;
        let graph = self.ncf_graph(stream, &descriptor)?;
        let target = ImportTarget::from_acquired_graph(&graph)?;
        let records = library
            .entries
            .iter()
            .map(|r| LibraryCompatibilityRecord {
                id: r.id.clone(),
                revision: r.revision,
                compatibility: evaluate(&ImportCandidate::from_library(r), &target, options),
            })
            .collect();
        Ok(NcfLibraryCompatibilityReport {
            recipe: "ncf-native-library-compatibility-v1",
            source_sha256: self.conn.query_row(
                "SELECT source_sha256 FROM streams WHERE id=?1",
                [stream],
                |r| r.get(0),
            )?,
            graph_sha256: digest(&graph),
            stream_id: stream.into(),
            library_sha256: digest(&serde_json::to_vec(&library)?),
            options: options.clone(),
            target,
            records,
        })
    }
}
