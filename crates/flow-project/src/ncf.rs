//! Plain SQLite NCF event recovery. All serialized classes remain inert data.
pub mod web;
use crate::{
    codec, digest, file_digest, manifest_digest, metadata_digest, raw_digest, ImportProgress,
    Project, Result, SourceDescriptor, MAX_DESCRIPTOR,
};
use flow_core::{
    ncf_layout::{self, NcfLayout},
    typed_events::{ColumnBlock, ScalarType},
    typed_fcs::BatchLimits,
};
use rusqlite::{
    backup::{Backup, StepResult},
    params, Connection, OpenFlags, OptionalExtension,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs::File, io::Read, path::Path};
use uuid::Uuid;

const MAX_GRAPH: usize = 16 * 1024 * 1024;
const MAX_TEXT: usize = 1024 * 1024;
const MAX_BLOCKS: usize = 65536;
const MAX_ACQUISITIONS: usize = 10000;
const MAGIC: &[u8; 16] = b"SQLite format 3\0";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceBlock {
    pub source_rowid: i64,
    pub order: i64,
    pub first_event: u64,
    pub events: u64,
    pub bytes: u64,
    pub sha256: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NcfDescriptor {
    pub format: String,
    pub provenance: String,
    pub source_bytes: u64,
    pub sc_id: i64,
    /// Immutable SQL SampleName. Older containers lack this archived identity;
    /// the editable project sample name must never substitute for it.
    #[serde(default, skip_serializing_if = "source_name_missing")]
    pub source_sample_name: flow_core::ncf_saved_state::SavedField<String>,
    #[serde(default, skip_serializing_if = "source_time_missing")]
    pub source_acquisition_time: flow_core::ncf_saved_state::SavedField<
        flow_core::ncf_library_metadata::NativeLibraryTimestamp,
    >,
    pub sd_id: i64,
    pub run_id: Option<i64>,
    pub source_table: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub document_sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_group_id: Option<i64>,
    pub parameter_names: Option<String>,
    pub events: u64,
    pub layout: NcfLayout,
    pub blocks: Vec<SourceBlock>,
    pub recovery: Vec<String>,
}
fn source_name_missing(value: &flow_core::ncf_saved_state::SavedField<String>) -> bool {
    matches!(value, flow_core::ncf_saved_state::SavedField::Missing)
}
fn source_time_missing(
    value: &flow_core::ncf_saved_state::SavedField<
        flow_core::ncf_library_metadata::NativeLibraryTimestamp,
    >,
) -> bool {
    matches!(value, flow_core::ncf_saved_state::SavedField::Missing)
}
impl NcfDescriptor {
    pub fn dtype(&self) -> ScalarType {
        if self.layout.float_sample_data {
            ScalarType::F32
        } else {
            ScalarType::I32
        }
    }
    pub(crate) fn verify_metadata(&self, header: &[u8], graph: &[u8]) -> Result<()> {
        if header != MAGIC {
            return Err("NCF source metadata signature mismatch".into());
        }
        let layout = if self.layout.graph_present {
            ncf_layout::project(graph)?
        } else {
            if !graph.is_empty() {
                return Err("Unexpected NCF Graph bytes".into());
            }
            ncf_layout::graph_free(
                self.parameter_names
                    .as_deref()
                    .ok_or("Missing NCF ParameterNames")?,
            )?
        };
        if layout != self.layout {
            return Err("NCF stored layout does not match archived source metadata".into());
        }
        Ok(())
    }
    pub(crate) fn check(&self) -> Result<()> {
        if let flow_core::ncf_saved_state::SavedField::Decoded { value } =
            &self.source_acquisition_time
        {
            value.validate()?;
        }
        if self.format != "ncf-event-source/1"
            || self.provenance != "sqlite-online-backup-snapshot"
            || !matches!(
                self.source_table.as_str(),
                "SampleDataData" | "SampleFilteredData"
            )
            || self.blocks.len() > MAX_BLOCKS
            || self.layout.stored_names.is_empty()
            || self.layout.stored_names.len() > 1024
            || self.layout.stored_names.len() != self.layout.stored_channels.len()
        {
            return Err("Invalid NCF source descriptor".into());
        }
        let mut first = 0_u64;
        let mut order = None;
        for b in &self.blocks {
            if b.first_event != first
                || b.events == 0
                || order.is_some_and(|v| v >= b.order)
                || b.events
                    .checked_mul(self.layout.stored_names.len() as u64 * 4)
                    != Some(b.bytes)
                || b.sha256.len() != 64
                || !b.sha256.bytes().all(|c| c.is_ascii_hexdigit())
            {
                return Err("Invalid NCF source block map".into());
            }
            first = first.checked_add(b.events).ok_or("NCF event overflow")?;
            order = Some(b.order);
        }
        if first != self.events {
            return Err("NCF block/event count mismatch".into());
        }
        Ok(())
    }
}

fn readonly(path: &Path) -> Result<Connection> {
    let c = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    c.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA cache_size=-8192;")?;
    Ok(c)
}
fn real_table(c: &Connection, table: &str) -> Result<bool> {
    let kind: Option<String> = c
        .query_row(
            "SELECT type FROM sqlite_schema WHERE name=?1",
            [table],
            |r| r.get(0),
        )
        .optional()?;
    match kind.as_deref() {
        Some("table") => Ok(true),
        None => Ok(false),
        _ => Err("NCF views are unsupported".into()),
    }
}
fn require_zero(c: &Connection, sql: &str, error: &str) -> Result<()> {
    let count: i64 = c.query_row(sql, [], |r| r.get(0))?;
    if count != 0 {
        return Err(error.to_string().into());
    }
    Ok(())
}
fn schema(c: &Connection) -> Result<bool> {
    for name in ["SampleConfig", "SampleData", "SampleDataData"] {
        if !real_table(c, name)? {
            return Err(format!(
                "Unsupported NCF schema: missing {name}; legacy inline Data is not supported"
            )
            .into());
        }
    }
    require_zero(c,"SELECT count(*) FROM (SELECT SC_ID FROM SampleConfig GROUP BY SC_ID HAVING count(*)!=1 OR typeof(SC_ID)!='integer')","Duplicate or invalid NCF SC_ID")?;
    require_zero(c,"SELECT count(*) FROM (SELECT SD_ID FROM SampleData GROUP BY SD_ID HAVING count(*)!=1 OR typeof(SD_ID)!='integer')","Duplicate or invalid NCF SD_ID")?;
    require_zero(c,"SELECT count(*) FROM SampleData d LEFT JOIN SampleConfig c ON c.SC_ID=d.SC_ID WHERE c.SC_ID IS NULL OR typeof(d.SC_ID)!='integer' OR typeof(d.Events)!='integer' OR d.Events<0","Orphan or invalid NCF acquisition")?;
    let filtered = real_table(c, "SampleFilteredData")?;
    for table in ["SampleDataData", "SampleFilteredData"] {
        if table == "SampleFilteredData" && !filtered {
            continue;
        }
        require_zero(c,&format!("SELECT count(*) FROM {table} b LEFT JOIN SampleData d ON d.SD_ID=b.SD_ID WHERE d.SD_ID IS NULL OR typeof(b.SD_ID)!='integer' OR typeof(b.\"Order\")!='integer' OR typeof(b.Data)!='blob'"),"Orphan or invalid NCF block")?;
        require_zero(c,&format!("SELECT count(*) FROM (SELECT SD_ID,\"Order\" FROM {table} GROUP BY SD_ID,\"Order\" HAVING count(*)>1)"),"Duplicate NCF block order")?;
    }
    Ok(filtered)
}
fn blocks(c: &Connection, table: &str, sd_id: i64, channels: usize) -> Result<Vec<SourceBlock>> {
    let mut q = c.prepare(&format!(
        "SELECT rowid,\"Order\",length(Data) FROM {table} WHERE SD_ID=?1 ORDER BY \"Order\""
    ))?;
    let mut rows = q.query([sd_id])?;
    let mut result = Vec::new();
    let mut first = 0_u64;
    while let Some(r) = rows.next()? {
        if result.len() == MAX_BLOCKS {
            return Err("Too many NCF source blocks".into());
        }
        let bytes: u64 = r.get(2)?;
        let row_bytes = channels as u64 * 4;
        if bytes == 0 || !bytes.is_multiple_of(row_bytes) {
            return Err("NCF block is not a whole column-major event chunk".into());
        }
        let events = bytes / row_bytes;
        result.push(SourceBlock {
            source_rowid: r.get(0)?,
            order: r.get(1)?,
            first_event: first,
            events,
            bytes,
            sha256: String::new(),
        });
        first = first
            .checked_add(events)
            .filter(|v| *v <= i64::MAX as u64)
            .ok_or("NCF event count overflow")?;
    }
    Ok(result)
}

impl Project {
    /// Content-based dispatch; an arbitrary SQLite database must still pass the
    /// supported NCF schema and graph contract. Unknown bytes are not 'encrypted'.
    pub fn import_path(
        &mut self,
        path: &Path,
        limits: BatchLimits,
        mut progress: impl FnMut(ImportProgress) -> bool,
    ) -> Result<Vec<String>> {
        let mut f = File::open(path)?;
        let mut signature = [0; 16];
        let n = f.read(&mut signature)?;
        if n >= 6 && &signature[..3] == b"FCS" {
            Ok(vec![self.import_fcs_path(path, limits, progress)?])
        } else if n == 16 && &signature == MAGIC {
            self.import_ncf_path(path, limits, &mut progress)
        } else {
            Err("Unsupported source signature: expected FCS or plaintext SQLite NCF; encrypted/Jet/other formats require a separate adapter".into())
        }
    }

    /// Import one consistent SQLite snapshot atomically across all acquisitions.
    /// The source_sha256 identifies the snapshot, not just the original main file
    /// (which may have committed records in a WAL). Source DB is opened read-only.
    pub fn import_ncf_path(
        &mut self,
        path: &Path,
        limits: BatchLimits,
        mut progress: impl FnMut(ImportProgress) -> bool,
    ) -> Result<Vec<String>> {
        if !self.model_archives {
            return Err("NCF import requires a new experimental-2 project; older containers remain readable/FCS appendable".into());
        }
        if limits.max_events == 0
            || limits.max_events > 1_048_576
            || limits.buffer_bytes < 16
            || limits.buffer_bytes > 64 * 1024 * 1024
        {
            return Err("Invalid NCF import buffer limits".into());
        }
        let source = readonly(path)?;
        // Pin one read version before backup, including any committed WAL pages.
        let read_tx = source.unchecked_transaction()?;
        let _: i64 = read_tx.query_row("SELECT count(*) FROM sqlite_schema", [], |r| r.get(0))?;
        let page_size: u64 = read_tx.pragma_query_value(None, "page_size", |r| r.get(0))?;
        let temp = tempfile::NamedTempFile::new()?;
        let mut destination = Connection::open(temp.path())?;
        {
            let backup = Backup::new(&read_tx, &mut destination)?;
            loop {
                let p = backup.progress();
                if !progress(ImportProgress::Snapshot {
                    bytes: (p.pagecount - p.remaining).max(0) as u64 * page_size,
                    total: p.pagecount.max(0) as u64 * page_size,
                }) {
                    return Err("Import cancelled".into());
                }
                match backup.step(256)? {
                    StepResult::Done => break,
                    StepResult::More => (),
                    _ => {
                        return Err(
                            "NCF snapshot busy/locked; retry after the writer releases its lock"
                                .into(),
                        )
                    }
                }
            }
        }
        drop(read_tx);
        drop(source);
        // Normalize the private snapshot only, so its checksum never omits WAL.
        destination.execute_batch("PRAGMA journal_mode=DELETE;")?;
        destination.close().map_err(|(_, e)| e)?;
        let mut f = File::open(temp.path())?;
        let source_bytes = f.metadata()?.len();
        let source_hash = file_digest(&mut f, &mut progress)?;
        let input = readonly(temp.path())?;
        let filtered = schema(&input)?;
        let integrity: String = input.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
        if integrity != "ok" {
            return Err(format!("NCF SQLite integrity: {integrity}").into());
        }
        let acquisition_count: usize =
            input.query_row("SELECT count(*) FROM SampleData", [], |r| r.get(0))?;
        if acquisition_count == 0 || acquisition_count > MAX_ACQUISITIONS {
            return Err("NCF has no acquisitions or exceeds acquisition budget".into());
        }
        let document = read_source_document(&input)?;
        let document_sha256 = document.as_deref().map(digest);
        let tx = self.conn.transaction()?;
        if let Some(bytes) = &document {
            tx.execute(
                "INSERT OR IGNORE INTO source_documents VALUES(?1,'ExpDoc.FldOrder=0',?2,?3)",
                params![source_hash, document_sha256, bytes],
            )?;
        }
        let has_group: bool = input.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('SampleConfig') WHERE name='GroupID')",
            [],
            |r| r.get(0),
        )?;
        let has_time: bool = input.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('SampleData') WHERE name='AcquisitionTime')", [], |r| r.get(0))?;
        let group = if has_group { "c.GroupID" } else { "NULL" };
        let mut q=input.prepare(&format!("SELECT d.SD_ID,d.SC_ID,d.Events,c.R_ID,length(CAST(c.SampleName AS BLOB)),length(CAST(c.ParameterNames AS BLOB)),length(c.Graph),{group} FROM SampleData d JOIN SampleConfig c ON c.SC_ID=d.SC_ID ORDER BY d.SD_ID"))?;
        let mut rows = q.query([])?;
        let mut stream_ids = Vec::new();
        while let Some(r) = rows.next()? {
            let sd_id: i64 = r.get(0)?;
            let sc_id: i64 = r.get(1)?;
            let declared_events: u64 = r.get(2)?;
            let run_id: Option<i64> = r.get(3)?;
            if r.get::<_, Option<usize>>(4)?.is_some_and(|n| n > MAX_TEXT)
                || r.get::<_, Option<usize>>(5)?.is_some_and(|n| n > MAX_TEXT)
                || r.get::<_, Option<usize>>(6)?.is_some_and(|n| n > MAX_GRAPH)
            {
                return Err("NCF metadata exceeds import budget".into());
            }
            let (name, parameter_names, graph): (Option<String>, Option<String>, Option<Vec<u8>>) =
                input.query_row(
                    "SELECT SampleName,ParameterNames,Graph FROM SampleConfig WHERE SC_ID=?1",
                    [sc_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )?;
            let source_acquisition_time = if has_time {
                use flow_core::ncf_saved_state::SavedField;
                input.query_row("SELECT typeof(AcquisitionTime),length(CAST(AcquisitionTime AS BLOB)),CASE WHEN typeof(AcquisitionTime)='text' AND length(CAST(AcquisitionTime AS BLOB))<=128 THEN AcquisitionTime ELSE NULL END FROM SampleData WHERE SD_ID=?1", [sd_id], |row| {
                    let kind: String=row.get(0)?;
                    Ok(match kind.as_str() {
                        "null"=>SavedField::Null,
                        "text" if row.get::<_,Option<usize>>(1)?.is_some_and(|n| n<=128)=> {
                            let raw:String=row.get(2)?;
                            match flow_core::ncf_library_metadata::NativeLibraryTimestamp::from_sqlite(&raw) { Ok(value)=>SavedField::Decoded{value},Err(error)=>SavedField::Invalid{error} }
                        },
                        _=>SavedField::Invalid{error:"Unsupported or over-budget SQLite acquisition timestamp carrier".into()}
                    })
                })?
            } else {
                flow_core::ncf_saved_state::SavedField::Missing
            };
            let layout = match &graph {
                Some(bytes) => ncf_layout::project(bytes)?,
                None => ncf_layout::graph_free(
                    parameter_names
                        .as_deref()
                        .ok_or("NCF has neither Graph nor ParameterNames")?,
                )?,
            };
            if layout.stored_names.len() > 1024 {
                return Err("NCF channel count exceeds container budget".into());
            }
            let normal = blocks(&input, "SampleDataData", sd_id, layout.stored_names.len())?;
            let filtered_blocks = if filtered {
                blocks(
                    &input,
                    "SampleFilteredData",
                    sd_id,
                    layout.stored_names.len(),
                )?
            } else {
                vec![]
            };
            let normal_events = normal.iter().map(|b| b.events).sum::<u64>();
            let filtered_events = filtered_blocks.iter().map(|b| b.events).sum::<u64>();
            if normal_events != declared_events {
                return Err("NCF normal payload count differs from SampleData.Events".into());
            }
            if layout.graph_present
                && filtered_events != 0
                && filtered_events != layout.filtered_events
            {
                return Err("NCF filtered payload count differs from Graph".into());
            }
            let sample = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO samples VALUES(?1,?2)",
                params![
                    sample,
                    name.clone()
                        .unwrap_or_else(|| format!("NCF acquisition {sd_id}"))
                ],
            )?;
            let mut recovery=vec![
                "source_words: recovered; event order is local to each stream".to_string(),
                "graph: archived inert; only event layout and parameter metadata projected".to_string(),
                "time: source words unchanged; vendor-view recipe multiplies Time by 5 (i32 via i64 then f32, or f32 multiplication)".to_string(),
                "compensation/residual wire available through model-report; specimen bindings, gates, plots and run/group notes are not restored; retain original NCF".to_string(),
                "input_stage: unknown; OnlyUnmixed flag and order preserved without inferring reusable model stage".to_string(),
                "normal/filtered interleaving: unavailable; separate populations, never a mask over normal events".to_string(),
            ];
            if graph.is_none() {
                recovery.push("graph: absent; legacy ParameterNames layout, signed i32".into());
            }
            if layout.graph_present && layout.filtered_events > 0 && filtered_events == 0 {
                recovery.push("filtered_source_words: unavailable; Graph declares events but no payload exists".into());
            }
            if layout.instrument.is_a10.is_none()
                && layout.float_sample_data
                && !layout.only_unmixed_data
            {
                recovery.push(
                    "saturation interpretation: unresolved because source instrument is unknown"
                        .into(),
                );
            } else {
                recovery.push("saturation: not applied; A10 f32 ordinary Height >20000000 subtracts 20000000 in a derived view only; OnlyUnmixed and SpectrumHeight excluded".into());
            }
            for (table, source_blocks) in [
                ("SampleDataData", normal),
                ("SampleFilteredData", filtered_blocks),
            ] {
                if table == "SampleFilteredData" && source_blocks.is_empty() {
                    continue;
                }
                let stream = Uuid::new_v4().to_string();
                let events = source_blocks.iter().map(|b| b.events).sum();
                let mut descriptor = NcfDescriptor {
                    source_acquisition_time: source_acquisition_time.clone(),
                    format: "ncf-event-source/1".into(),
                    provenance: "sqlite-online-backup-snapshot".into(),
                    source_bytes,
                    sc_id,
                    source_sample_name: match &name {
                        Some(value) => flow_core::ncf_saved_state::SavedField::Decoded {
                            value: value.clone(),
                        },
                        None => flow_core::ncf_saved_state::SavedField::Null,
                    },
                    sd_id,
                    run_id,
                    source_table: table.into(),
                    document_sha256: document_sha256.clone(),
                    source_group_id: r.get(7)?,
                    parameter_names: parameter_names.clone(),
                    events,
                    layout: layout.clone(),
                    blocks: source_blocks,
                    recovery: recovery.clone(),
                };
                let dtype = descriptor.dtype();
                tx.execute("INSERT INTO streams VALUES(?1,?2,?3,?4,?5,?6,'unknown','pending','',?7,?8,?9,'')",params![stream,sample,source_hash,source_bytes,events,layout.stored_names.len(),MAGIC.as_slice(),graph.as_deref().unwrap_or(&[]),metadata_digest(MAGIC,graph.as_deref().unwrap_or(&[]))])?;
                // A small bounded buffer per source column. Even one huge source
                // BLOB is sliced through SQLite's incremental read-only Blob API.
                let batch_events = limits
                    .max_events
                    .min(limits.buffer_bytes / 16)
                    .min(codec::MAX_RAW / 4);
                for block in &mut descriptor.blocks {
                    let blob = input.blob_open("main", table, "Data", block.source_rowid, true)?;
                    if blob.len() as u64 != block.bytes {
                        return Err("NCF source blob changed".into());
                    }
                    let mut hash = Sha256::new();
                    for channel in 0..layout.stored_names.len() {
                        let mut offset = 0_u64;
                        while offset < block.events {
                            if !progress(ImportProgress::Events {
                                done: block.first_event + offset,
                                total: events,
                            }) {
                                return Err("Import cancelled".into());
                            }
                            let count = (block.events - offset).min(batch_events as u64) as usize;
                            let mut raw = vec![0; count * 4];
                            blob.read_at_exact(
                                &mut raw,
                                usize::try_from((channel as u64 * block.events + offset) * 4)?,
                            )?;
                            hash.update(&raw);
                            let column = ColumnBlock::new(dtype, raw)?;
                            let first = block.first_event + offset;
                            let ipc = codec::encode(
                                &column,
                                codec::identity(&stream, channel, first, count),
                            )?;
                            tx.execute("INSERT INTO raw_chunks VALUES(?1,?2,?3,?4,?5,'arrow-ipc-none',?6,?7,?8)",params![stream,channel,first,count,dtype.name(),raw_digest(&stream,channel,first,&column),digest(&ipc),ipc])?;
                            offset += count as u64;
                        }
                    }
                    block.sha256 = format!("{:x}", hash.finalize());
                }
                if !progress(ImportProgress::Events {
                    done: events,
                    total: events,
                }) {
                    return Err("Import cancelled".into());
                }
                descriptor.check()?;
                let serialized =
                    serde_json::to_string(&SourceDescriptor::Ncf(Box::new(descriptor)))?;
                if serialized.len() > MAX_DESCRIPTOR {
                    return Err("NCF descriptor exceeds budget".into());
                }
                tx.execute(
                    "UPDATE streams SET descriptor=?2,descriptor_sha256=?3 WHERE id=?1",
                    params![stream, serialized, digest(serialized.as_bytes())],
                )?;
                let manifest = manifest_digest(&tx, &stream)?;
                tx.execute(
                    "UPDATE streams SET manifest_sha256=?2 WHERE id=?1",
                    params![stream, manifest],
                )?;
                stream_ids.push(stream);
            }
            tx.execute(
                "INSERT INTO revisions(operation,object_id,value) VALUES('import-ncf',?1,?2)",
                params![sample, source_hash],
            )?;
        }
        tx.commit()?;
        Ok(stream_ids)
    }
}

/// A document blob is archived once for its snapshot. It remains inert; model
/// projection can fail while source-event recovery remains independently useful.
fn read_source_document(input: &Connection) -> Result<Option<Vec<u8>>> {
    if !real_table(input, "ExpDoc")? {
        return Ok(None);
    }
    let mut q =
        input.prepare("SELECT length(FldValue),typeof(FldValue) FROM ExpDoc WHERE FldOrder=0")?;
    let mut rows = q.query([])?;
    let metadata = rows
        .next()?
        .map(|r| Ok::<_, rusqlite::Error>((r.get::<_, Option<usize>>(0)?, r.get::<_, String>(1)?)))
        .transpose()?;
    if rows.next()?.is_some() {
        return Err("Ambiguous NCF ExpDoc FldOrder=0".into());
    }
    let Some((length, kind)) = metadata else {
        return Ok(None);
    };
    if kind == "null" {
        return Ok(None);
    }
    if kind != "blob" || length.is_none_or(|n| n > MAX_GRAPH) {
        return Err("Unsupported NCF ExpGraph encoding or size".into());
    }
    Ok(Some(input.query_row(
        "SELECT FldValue FROM ExpDoc WHERE FldOrder=0",
        [],
        |r| r.get(0),
    )?))
}

impl Project {
    pub(crate) fn ncf_document(
        &self,
        stream: &str,
        descriptor: &NcfDescriptor,
    ) -> Result<Option<Vec<u8>>> {
        let Some(expected) = &descriptor.document_sha256 else {
            return Ok(None);
        };
        if !self.model_archives {
            return Err("NCF source document requires experimental-2 capabilities".into());
        }
        let size:usize=self.conn.query_row("SELECT length(d.payload) FROM source_documents d JOIN streams s ON s.source_sha256=d.source_sha256 WHERE s.id=?1 AND d.kind='ExpDoc.FldOrder=0'",[stream],|r|r.get(0))?;
        if size > MAX_GRAPH {
            return Err("Archived NCF document exceeds budget".into());
        }
        let (hash,bytes):(String,Vec<u8>)=self.conn.query_row("SELECT d.sha256,d.payload FROM source_documents d JOIN streams s ON s.source_sha256=d.source_sha256 WHERE s.id=?1 AND d.kind='ExpDoc.FldOrder=0'",[stream],|r|Ok((r.get(0)?,r.get(1)?)))?;
        if hash != *expected || digest(&bytes) != hash {
            return Err("NCF source document checksum mismatch".into());
        }
        Ok(Some(bytes))
    }
}
