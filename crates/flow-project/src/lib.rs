//! Experimental native source-data container. Not the UI's JSON project format.
mod codec;
mod descriptor;
pub mod ncf;
pub mod ncf_acquisition;
pub mod ncf_calibration;
pub mod ncf_control_load;
pub mod ncf_control_setup;
pub mod ncf_derived;
pub mod ncf_groups;
pub mod ncf_import_compatibility;
mod ncf_live_source;
pub mod ncf_spectral;
pub mod ncf_workspace;
pub mod ncf_workspace_ordinary;
mod ncf_workspace_spectral;
pub mod ncf_workspace_spectral_restore;
pub mod workspace;
pub mod workspace_file;
pub use descriptor::SourceDescriptor;
use flow_core::{
    typed_events::ColumnBlock,
    typed_fcs::{BatchLimits, FcsReader},
};
use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
};
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const APP_ID: i64 = 0x46465030;
const FORMAT: &str = "flowforge-source-project/experimental-2";
const SOURCE_V1: &str = "flowforge-source-project/experimental-1";
const LEGACY_FORMAT: &str = "flowforge-source-project/experimental-0";
const CAPS: &str = "source-words,arrow-ipc-none,event-stream-v1,ncf-source-v1,ncf-document-v1";
const SOURCE_V1_CAPS: &str = "source-words,arrow-ipc-none,event-stream-v1,ncf-source-v1";
const LEGACY_CAPS: &str = "source-words,arrow-ipc-none,event-stream-v1";
const MAX_RANGE: usize = 64 * 1024 * 1024;
const MAX_DESCRIPTOR: usize = 64 * 1024 * 1024;
pub fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
#[derive(Clone, Copy, Debug)]
pub enum ImportProgress {
    Snapshot { bytes: u64, total: u64 },
    Hash { bytes: u64, total: u64 },
    Events { done: u64, total: u64 },
}
fn file_digest<R: Read + Seek>(
    reader: &mut R,
    progress: &mut impl FnMut(ImportProgress) -> bool,
) -> Result<String> {
    let total = reader.seek(SeekFrom::End(0))?;
    reader.seek(SeekFrom::Start(0))?;
    let mut hash = Sha256::new();
    let mut b = [0; 65536];
    let mut bytes = 0;
    loop {
        if !progress(ImportProgress::Hash { bytes, total }) {
            return Err("Import cancelled".into());
        }
        let n = reader.read(&mut b)?;
        if n == 0 {
            break;
        }
        hash.update(&b[..n]);
        bytes += n as u64;
    }
    reader.seek(SeekFrom::Start(0))?;
    Ok(format!("{:x}", hash.finalize()))
}
fn raw_digest(stream: &str, channel: usize, first: u64, block: &ColumnBlock) -> String {
    let mut h = Sha256::new();
    h.update(b"flowforge-source-word-v0\0");
    h.update(stream.as_bytes());
    h.update([0]);
    h.update((channel as u64).to_le_bytes());
    h.update(first.to_le_bytes());
    h.update((block.len() as u64).to_le_bytes());
    h.update(block.dtype().name());
    h.update([0]);
    h.update(block.bytes());
    format!("{:x}", h.finalize())
}
fn metadata_digest(header: &[u8], text: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(header);
    h.update(text);
    format!("{:x}", h.finalize())
}

// Canonical immutable manifest. Display names and editable revision records are
// intentionally outside this digest; source identity and every chunk are bound.
fn manifest_digest(conn: &Connection, stream: &str) -> Result<String> {
    let identity:serde_json::Value=conn.query_row("SELECT id,sample_id,source_sha256,source_bytes,events,channels,input_stage,descriptor_sha256,source_metadata_sha256 FROM streams WHERE id=?1",[stream],|r|Ok(serde_json::json!([
        r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,i64>(3)?,r.get::<_,i64>(4)?,r.get::<_,i64>(5)?,r.get::<_,String>(6)?,r.get::<_,String>(7)?,r.get::<_,String>(8)?
    ])))?;
    let mut hash = Sha256::new();
    hash.update(b"flowforge-manifest-v0\n");
    hash.update(serde_json::to_vec(&identity)?);
    hash.update(b"\n");
    let mut query=conn.prepare("SELECT channel_index,first_event,event_count,dtype,codec,raw_sha256,ipc_sha256 FROM raw_chunks WHERE stream_id=?1 ORDER BY channel_index,first_event")?;
    let mut rows = query.query([stream])?;
    while let Some(r) = rows.next()? {
        let record = serde_json::json!([
            r.get::<_, i64>(0)?,
            r.get::<_, i64>(1)?,
            r.get::<_, i64>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
            r.get::<_, String>(5)?,
            r.get::<_, String>(6)?
        ]);
        hash.update(serde_json::to_vec(&record)?);
        hash.update(b"\n");
    }
    Ok(format!("{:x}", hash.finalize()))
}

#[derive(Debug, Serialize)]
pub struct SampleSummary {
    pub sample_id: String,
    pub stream_id: String,
    pub name: String,
    pub events: u64,
    pub channels: usize,
    pub source_sha256: String,
    pub input_stage: String,
}
#[derive(Debug, Serialize)]
pub struct ReadReport {
    pub chunks_read: usize,
    pub ipc_bytes_read: usize,
    pub events: usize,
}
#[derive(Debug, Serialize)]
pub struct Validation {
    pub streams: usize,
    pub chunks: usize,
    pub source_values: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace: Option<workspace::WorkspaceValidation>,
}
pub struct Project {
    conn: Connection,
    legacy: bool,
    model_archives: bool,
    workspace: bool,
}

const DDL: &str = r#"
CREATE TABLE format_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE samples(id TEXT PRIMARY KEY,name TEXT NOT NULL);
CREATE TABLE streams(id TEXT PRIMARY KEY,sample_id TEXT NOT NULL REFERENCES samples(id),
 source_sha256 TEXT NOT NULL,source_bytes INTEGER NOT NULL CHECK(source_bytes>=0),
 events INTEGER NOT NULL CHECK(events>=0),channels INTEGER NOT NULL CHECK(channels>0),
 input_stage TEXT NOT NULL,descriptor TEXT NOT NULL,descriptor_sha256 TEXT NOT NULL,
 source_header BLOB NOT NULL,source_text BLOB NOT NULL,source_metadata_sha256 TEXT NOT NULL,manifest_sha256 TEXT NOT NULL);
CREATE TABLE raw_chunks(stream_id TEXT NOT NULL REFERENCES streams(id),channel_index INTEGER NOT NULL CHECK(channel_index>=0),
 first_event INTEGER NOT NULL CHECK(first_event>=0),event_count INTEGER NOT NULL CHECK(event_count>0),
 dtype TEXT NOT NULL,codec TEXT NOT NULL,raw_sha256 TEXT NOT NULL,ipc_sha256 TEXT NOT NULL,payload BLOB NOT NULL,
 PRIMARY KEY(stream_id,channel_index,first_event));
CREATE TABLE source_documents(source_sha256 TEXT NOT NULL, kind TEXT NOT NULL, sha256 TEXT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(source_sha256,kind));
CREATE TABLE revisions(id INTEGER PRIMARY KEY AUTOINCREMENT,operation TEXT NOT NULL,object_id TEXT NOT NULL,value TEXT NOT NULL);
"#;

impl Project {
    /// Creates a new standalone file; refuses to overwrite even an empty file.
    pub fn create(path: &Path) -> Result<Self> {
        Self::create_kind(path, false)
    }
    pub fn create_workspace(path: &Path) -> Result<Self> {
        Self::create_kind(path, true)
    }
    fn create_kind(path: &Path, workspace: bool) -> Result<Self> {
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let temporary = tempfile::NamedTempFile::new_in(parent)?;
        let conn = Connection::open(temporary.path())?;
        conn.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;")?;
        {
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(DDL)?;
            tx.pragma_update(None, "application_id", APP_ID)?;
            if workspace {
                tx.execute_batch(workspace::DDL)?;
            }
            tx.execute(
                "INSERT INTO format_meta VALUES ('format',?1)",
                [if workspace { workspace::FORMAT } else { FORMAT }],
            )?;
            tx.execute(
                "INSERT INTO format_meta VALUES ('project_id',?1)",
                [Uuid::new_v4().to_string()],
            )?;
            tx.execute(
                "INSERT INTO format_meta VALUES ('required_capabilities',?1)",
                [if workspace { workspace::CAPS } else { CAPS }],
            )?;
            tx.commit()?;
        }
        conn.close().map_err(|(_, e)| e)?;
        temporary.as_file().sync_all()?;
        temporary.persist_noclobber(path)?;
        Self::open(path, true)
    }

    pub fn open(path: &Path, writable: bool) -> Result<Self> {
        let flags = if writable {
            OpenFlags::SQLITE_OPEN_READ_WRITE
        } else {
            OpenFlags::SQLITE_OPEN_READ_ONLY
        };
        let conn = Connection::open_with_flags(path, flags | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
        conn.execute_batch(
            "PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA cache_size=-8192;",
        )?;
        if !writable {
            conn.pragma_update(None, "query_only", true)?;
        }
        let id: i64 = conn.pragma_query_value(None, "application_id", |r| r.get(0))?;
        if id != APP_ID {
            return Err("Not a FlowForge experimental source project".into());
        }
        let version: String = conn.query_row(
            "SELECT value FROM format_meta WHERE key='format'",
            [],
            |r| r.get(0),
        )?;
        let caps: String = conn.query_row(
            "SELECT value FROM format_meta WHERE key='required_capabilities'",
            [],
            |r| r.get(0),
        )?;
        let legacy = version == LEGACY_FORMAT && caps == LEGACY_CAPS;
        let workspace = version == workspace::FORMAT && caps == workspace::CAPS;
        let model_archives = (version == FORMAT && caps == CAPS) || workspace;
        let source_v1 = version == SOURCE_V1 && caps == SOURCE_V1_CAPS;
        if !legacy && !source_v1 && !model_archives {
            return Err("Unsupported project version/capabilities".into());
        }
        Ok(Self {
            conn,
            legacy,
            model_archives,
            workspace,
        })
    }

    pub fn samples(&self) -> Result<Vec<SampleSummary>> {
        let mut query=self.conn.prepare("SELECT s.id,t.id,s.name,t.events,t.channels,t.source_sha256,t.input_stage FROM samples s JOIN streams t ON s.id=t.sample_id ORDER BY s.rowid,t.rowid")?;
        let rows = query.query_map([], |r| {
            Ok(SampleSummary {
                sample_id: r.get(0)?,
                stream_id: r.get(1)?,
                name: r.get(2)?,
                events: r.get(3)?,
                channels: r.get(4)?,
                source_sha256: r.get(5)?,
                input_stage: r.get(6)?,
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    pub fn project_id(&self) -> Result<String> {
        Ok(self.conn.query_row(
            "SELECT value FROM format_meta WHERE key='project_id'",
            [],
            |r| r.get(0),
        )?)
    }

    /// Snapshot input into a private temporary file; compare a second source
    /// hash before conversion. The converted bytes and provenance share one file.
    pub fn import_fcs_path(
        &mut self,
        path: &Path,
        limits: BatchLimits,
        mut progress: impl FnMut(ImportProgress) -> bool,
    ) -> Result<String> {
        let mut input = File::open(path)?;
        let mut snapshot = tempfile::tempfile()?;
        let expected = input.metadata()?.len();
        let mut copied = 0;
        let mut b = [0; 65536];
        loop {
            if !progress(ImportProgress::Snapshot {
                bytes: copied,
                total: expected,
            }) {
                return Err("Import cancelled".into());
            }
            let n = input.read(&mut b)?;
            if n == 0 {
                break;
            }
            snapshot.write_all(&b[..n])?;
            copied += n as u64;
        }
        let snapshot_hash = file_digest(&mut snapshot, &mut progress)?;
        if expected != copied || file_digest(&mut input, &mut progress)? != snapshot_hash {
            return Err("Source changed while snapshotting".into());
        }
        self.import_fcs(
            snapshot,
            path.file_name().and_then(|n| n.to_str()).unwrap_or("FCS"),
            limits,
            progress,
        )
    }

    /// R must expose immutable source bytes. A callback returning false cancels
    /// and rolls back this entire sample; previously committed samples survive.
    pub fn import_fcs<R: Read + Seek>(
        &mut self,
        mut input: R,
        name: &str,
        limits: BatchLimits,
        mut progress: impl FnMut(ImportProgress) -> bool,
    ) -> Result<String> {
        if limits.buffer_bytes > 64 * 1024 * 1024 || limits.max_events > 1_048_576 {
            return Err("Import budget exceeds prototype limits".into());
        }
        let source_hash = file_digest(&mut input, &mut progress)?;
        let mut reader = FcsReader::open(input, limits)?;
        let d = reader.descriptor().clone();
        let descriptor = serde_json::to_string(&d)?;
        if descriptor.len() > MAX_DESCRIPTOR {
            return Err("Descriptor too large".into());
        }
        let sample = Uuid::new_v4().to_string();
        let stream = Uuid::new_v4().to_string();
        let tx = self.conn.transaction()?;
        tx.execute("INSERT INTO samples VALUES(?1,?2)", params![sample, name])?;
        tx.execute(
            "INSERT INTO streams VALUES(?1,?2,?3,?4,?5,?6,'unknown',?7,?8,?9,?10,?11,'')",
            params![
                stream,
                sample,
                source_hash,
                i64::try_from(d.source_bytes)?,
                d.events as i64,
                d.channels.len(),
                descriptor,
                digest(descriptor.as_bytes()),
                reader.source_header(),
                reader.source_text(),
                metadata_digest(reader.source_header(), reader.source_text())
            ],
        )?;
        let mut events = 0;
        loop {
            if !progress(ImportProgress::Events {
                done: events,
                total: d.events,
            }) {
                return Err("Import cancelled".into());
            }
            let Some(batch) = reader.next_batch()? else {
                break;
            };
            let count = batch.events()?;
            if batch.first_event != events {
                return Err("Noncontiguous source batch".into());
            }
            for (c, block) in batch.columns.iter().enumerate() {
                let ipc =
                    codec::encode(block, codec::identity(&stream, c, batch.first_event, count))?;
                let hash = raw_digest(&stream, c, batch.first_event, block);
                tx.execute(
                    "INSERT INTO raw_chunks VALUES(?1,?2,?3,?4,?5,'arrow-ipc-none',?6,?7,?8)",
                    params![
                        stream,
                        c,
                        batch.first_event as i64,
                        count,
                        block.dtype().name(),
                        hash,
                        digest(&ipc),
                        ipc
                    ],
                )?;
            }
            events += count as u64;
        }
        if events != d.events {
            return Err("Incomplete sample".into());
        }
        let manifest = manifest_digest(&tx, &stream)?;
        tx.execute(
            "UPDATE streams SET manifest_sha256=?2 WHERE id=?1",
            params![stream, manifest],
        )?;
        tx.execute(
            "INSERT INTO revisions(operation,object_id,value) VALUES('import',?1,?2)",
            params![sample, source_hash],
        )?;
        tx.commit()?;
        Ok(stream)
    }

    pub fn rename_sample(&mut self, sample: &str, name: &str) -> Result<()> {
        let tx = self.conn.transaction()?;
        if tx.execute(
            "UPDATE samples SET name=?2 WHERE id=?1",
            params![sample, name],
        )? != 1
        {
            return Err("Unknown sample".into());
        }
        tx.execute(
            "INSERT INTO revisions(operation,object_id,value) VALUES('rename',?1,?2)",
            params![sample, name],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn descriptor(&self, stream: &str) -> Result<SourceDescriptor> {
        let (length,): (usize,) = self.conn.query_row(
            "SELECT length(CAST(descriptor AS BLOB)) FROM streams WHERE id=?1",
            [stream],
            |r| Ok((r.get(0)?,)),
        )?;
        if length > MAX_DESCRIPTOR {
            return Err("Descriptor exceeds budget".into());
        }
        let (text,hash,events,channels,stage):(String,String,u64,usize,String)=self.conn.query_row("SELECT descriptor,descriptor_sha256,events,channels,input_stage FROM streams WHERE id=?1",[stream],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)))?;
        if digest(text.as_bytes()) != hash {
            return Err("Descriptor checksum mismatch".into());
        }
        let d: SourceDescriptor = serde_json::from_str(&text)?;
        d.check()?;
        if self.legacy && matches!(d, SourceDescriptor::Ncf(_)) {
            return Err("NCF stream requires experimental-1".into());
        }
        if d.events() != events
            || d.channel_count() != channels
            || channels == 0
            || channels > 1024
            || stage != d.stage()
        {
            return Err("Descriptor/stream mismatch".into());
        }
        Ok(d)
    }

    /// Reads only intersecting chunks. Returned bytes remain source words.
    /// No compensation, Time conversion, integer mask or gain is applied here.
    pub fn read_range(
        &self,
        stream: &str,
        channel: usize,
        first: u64,
        count: usize,
    ) -> Result<(ColumnBlock, ReadReport)> {
        let _snapshot = self.conn.unchecked_transaction()?;
        self.read_range_in_snapshot(stream, channel, first, count)
    }

    fn read_range_in_snapshot(
        &self,
        stream: &str,
        channel: usize,
        first: u64,
        count: usize,
    ) -> Result<(ColumnBlock, ReadReport)> {
        let d = self.descriptor(stream)?;
        self.read_range_with_descriptor(&d, stream, channel, first, count)
    }

    fn read_range_with_descriptor(
        &self,
        d: &SourceDescriptor,
        stream: &str,
        channel: usize,
        first: u64,
        count: usize,
    ) -> Result<(ColumnBlock, ReadReport)> {
        let dtype = d.dtype(channel).ok_or("Unknown channel index")?;
        let end = first
            .checked_add(count as u64)
            .ok_or("Event interval overflow")?;
        if end > d.events()
            || count
                .checked_mul(dtype.width())
                .is_none_or(|n| n > MAX_RANGE)
        {
            return Err("Range outside stream or over byte budget".into());
        }
        let mut out = Vec::with_capacity(count * dtype.width());
        let mut report = ReadReport {
            chunks_read: 0,
            ipc_bytes_read: 0,
            events: count,
        };
        if count == 0 {
            return Ok((ColumnBlock::new(dtype, out)?, report));
        }
        let mut q=self.conn.prepare("SELECT first_event,event_count,dtype,codec,raw_sha256,ipc_sha256,length(payload) FROM raw_chunks WHERE stream_id=?1 AND channel_index=?2 AND first_event<?3 AND event_count>?4-first_event ORDER BY first_event")?;
        let mut rows = q.query(params![stream, channel, end as i64, first as i64])?;
        let mut cursor = first;
        while let Some(row) = rows.next()? {
            let start: u64 = row.get(0)?;
            let n: usize = row.get(1)?;
            let stored_dtype: String = row.get(2)?;
            let codec: String = row.get(3)?;
            let raw_hash: String = row.get(4)?;
            let ipc_hash: String = row.get(5)?;
            let size: usize = row.get(6)?;
            let stop = start
                .checked_add(n as u64)
                .ok_or("Chunk ordinal overflow")?;
            if n == 0
                || stop > d.events()
                || stored_dtype != dtype.name()
                || codec != "arrow-ipc-none"
                || size > codec::MAX_IPC
                || n.checked_mul(dtype.width())
                    .is_none_or(|v| v > codec::MAX_RAW)
            {
                return Err("Invalid chunk directory".into());
            }
            let a = start.max(first);
            let b = stop.min(end);
            if a != cursor || b <= a {
                return Err("Overlapping or missing chunks".into());
            }
            let ipc:Vec<u8>=self.conn.query_row("SELECT payload FROM raw_chunks WHERE stream_id=?1 AND channel_index=?2 AND first_event=?3",params![stream,channel,start as i64],|r|r.get(0))?;
            if digest(&ipc) != ipc_hash {
                return Err("IPC checksum mismatch".into());
            }
            let block = codec::decode(ipc, dtype, codec::identity(stream, channel, start, n), n)?;
            if raw_digest(stream, channel, start, &block) != raw_hash {
                return Err("Source word checksum mismatch".into());
            }
            out.extend_from_slice(
                &block.bytes()
                    [(a - start) as usize * dtype.width()..(b - start) as usize * dtype.width()],
            );
            cursor = b;
            report.chunks_read += 1;
            report.ipc_bytes_read += size;
        }
        if cursor != end {
            return Err("Missing chunks in requested interval".into());
        }
        Ok((ColumnBlock::new(dtype, out)?, report))
    }

    pub fn validate_full(&self) -> Result<Validation> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let mut result = Validation {
            streams: 0,
            chunks: 0,
            source_values: 0,
            workspace: None,
        };
        let integrity: String = self
            .conn
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
        if integrity != "ok" {
            return Err(format!("SQLite integrity: {integrity}").into());
        }
        if self
            .conn
            .prepare("PRAGMA foreign_key_check")?
            .query([])?
            .next()?
            .is_some()
        {
            return Err("Broken project references".into());
        }
        let orphan:i64=self.conn.query_row("SELECT count(*) FROM samples WHERE NOT EXISTS(SELECT 1 FROM streams WHERE streams.sample_id=samples.id)",[],|r|r.get(0))?;
        if orphan != 0 {
            return Err("Sample without a committed source stream".into());
        }
        for sample in self.samples()? {
            let d = self.descriptor(&sample.stream_id)?;
            let stored: String = self.conn.query_row(
                "SELECT manifest_sha256 FROM streams WHERE id=?1",
                [&sample.stream_id],
                |r| r.get(0),
            )?;
            if manifest_digest(&self.conn, &sample.stream_id)? != stored {
                return Err("Source manifest checksum mismatch".into());
            }
            let (header_len, text_len): (usize, usize) = self.conn.query_row(
                "SELECT length(source_header),length(source_text) FROM streams WHERE id=?1",
                [&sample.stream_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            if !d.metadata_lengths_valid(header_len, text_len) {
                return Err("Source metadata outside budget".into());
            }
            let (header, text, hash): (Vec<u8>, Vec<u8>, String) = self.conn.query_row(
                "SELECT source_header,source_text,source_metadata_sha256 FROM streams WHERE id=?1",
                [&sample.stream_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?;
            if metadata_digest(&header, &text) != hash {
                return Err("Source metadata checksum mismatch".into());
            }
            if let SourceDescriptor::Ncf(ncf) = &d {
                ncf.verify_metadata(&header, &text)?;
                self.ncf_document(&sample.stream_id, ncf)?;
                // Reconstruct each source blob's column-major digest from stored
                // columns; source-block mappings are part of full validation.
                for source in &ncf.blocks {
                    let mut hash = Sha256::new();
                    for channel in 0..d.channel_count() {
                        let mut offset = 0;
                        while offset < source.events {
                            let count = (source.events - offset).min(65536) as usize;
                            let (values, _) = self.read_range_with_descriptor(
                                &d,
                                &sample.stream_id,
                                channel,
                                source.first_event + offset,
                                count,
                            )?;
                            hash.update(values.bytes());
                            offset += count as u64;
                        }
                    }
                    if format!("{:x}", hash.finalize()) != source.sha256 {
                        return Err("NCF source block checksum mismatch".into());
                    }
                }
            }
            let extra:usize=self.conn.query_row("SELECT count(*) FROM raw_chunks WHERE stream_id=?1 AND (channel_index>=?2 OR first_event>=?3)",params![sample.stream_id,d.channel_count(),d.events() as i64],|r|r.get(0))?;
            if extra != 0 {
                return Err("Extra chunks outside manifest".into());
            }
            for channel in 0..d.channel_count() {
                let mut q=self.conn.prepare("SELECT first_event,event_count FROM raw_chunks WHERE stream_id=?1 AND channel_index=?2 ORDER BY first_event")?;
                let mut rows = q.query(params![sample.stream_id, channel])?;
                let mut expected = 0;
                while let Some(row) = rows.next()? {
                    let first: u64 = row.get(0)?;
                    let count: usize = row.get(1)?;
                    if first != expected {
                        return Err("Noncontiguous manifest".into());
                    }
                    let (_, report) = self.read_range_with_descriptor(
                        &d,
                        &sample.stream_id,
                        channel,
                        first,
                        count,
                    )?;
                    if report.chunks_read != 1 {
                        return Err("Overlapping manifest".into());
                    }
                    expected = expected
                        .checked_add(count as u64)
                        .ok_or("Event interval overflow")?;
                    result.chunks += 1;
                    result.source_values = result
                        .source_values
                        .checked_add(count as u64)
                        .ok_or("Value count overflow")?;
                }
                if expected != d.events() {
                    return Err("Incomplete manifest".into());
                }
            }
            result.streams += 1;
        }
        if self.model_archives {
            let orphan:usize=self.conn.query_row("SELECT count(*) FROM source_documents d WHERE d.kind!='ExpDoc.FldOrder=0' OR NOT EXISTS (SELECT 1 FROM streams s WHERE s.source_sha256=d.source_sha256 AND json_extract(s.descriptor,'$.document_sha256')=d.sha256)",[],|r|r.get(0))?;
            if orphan != 0 {
                return Err("Unreferenced NCF source document".into());
            }
        }
        if self.workspace {
            result.workspace = Some(self.validate_workspace_in_snapshot()?);
        }
        Ok(result)
    }
}
