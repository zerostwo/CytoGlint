//! Transactional native storage for the existing scientific workspace contract.
//! The current Session adapter still materializes events; this is not lazy UI execution.
use crate::{codec, digest, Project, Result};
use flow_core::{
    session::Session,
    typed_events::{ColumnBlock, ScalarType},
};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, path::Path};

pub(crate) const FORMAT: &str = "flowforge-source-project/experimental-3";
pub(crate) const CAPS: &str = "source-words,arrow-ipc-none,event-stream-v1,ncf-source-v1,ncf-document-v1,workspace-snapshot-v1";
pub(crate) const DDL: &str = "
CREATE TABLE workspace_columns(id TEXT PRIMARY KEY,words INTEGER NOT NULL CHECK(words>=0));
CREATE TABLE workspace_chunks(column_id TEXT NOT NULL REFERENCES workspace_columns(id),first_word INTEGER NOT NULL CHECK(first_word>=0),words INTEGER NOT NULL CHECK(words>0),sha256 TEXT NOT NULL,payload BLOB NOT NULL,PRIMARY KEY(column_id,first_word));
CREATE TABLE workspace_revisions(revision INTEGER PRIMARY KEY CHECK(revision>0),payload TEXT NOT NULL,sha256 TEXT NOT NULL);
CREATE TABLE workspace_head(slot INTEGER PRIMARY KEY CHECK(slot=1),revision INTEGER NOT NULL REFERENCES workspace_revisions(revision));
";
const MAX_METADATA: usize = 64 * 1024 * 1024;
pub const MAX_WORKSPACE_WORDS: usize = 100_000_000;
const CHUNK_WORDS: usize = 65_536;
const REF_FORMAT: &str = "flowforge-f32-column-refs/1";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ColumnRef {
    id: String,
    words: usize,
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ColumnRefs {
    format: String,
    columns: Vec<ColumnRef>,
}
#[derive(Debug, Serialize)]
pub struct WorkspaceInfo {
    pub revision: u64,
    pub metadata_sha256: String,
    pub scientific_version: u64,
    pub samples: usize,
    pub stored_words: usize,
    pub unique_columns: usize,
}
#[derive(Debug, Serialize)]
pub struct WorkspaceValidation {
    pub head_revision: Option<u64>,
    pub saved_revisions: usize,
    pub unique_columns: usize,
    pub stored_words: usize,
}
#[derive(Debug, Serialize)]
pub struct WorkspaceSave {
    pub revision: u64,
    pub new_columns: usize,
    pub new_chunks: usize,
    pub reused_columns: usize,
    pub metadata_sha256: String,
}
fn hash_column(words: usize) -> Sha256 {
    let mut hash = Sha256::new();
    hash.update(b"flowforge-workspace-f32-v1\0");
    hash.update((words as u64).to_le_bytes());
    hash
}
fn word(value: &Value) -> Result<u32> {
    Ok(u32::try_from(
        value
            .as_u64()
            .ok_or("Workspace source word must be UInt32 bits")?,
    )?)
}
fn samples(document: &mut Value) -> Result<&mut Vec<Value>> {
    if document["format"] != "flowforge-project"
        || !document["version"]
            .as_u64()
            .is_some_and(|v| (1..=69).contains(&v))
    {
        return Err("Unsupported scientific workspace contract".into());
    }
    document
        .pointer_mut("/session/samples")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| "Workspace samples must be an array".into())
}
fn references(document: &mut Value) -> Result<Vec<ColumnRef>> {
    let mut result = vec![];
    let mut total = 0usize;
    for sample in samples(document)? {
        for key in ["original", "working"] {
            if sample[key].is_null() {
                continue;
            }
            let refs: ColumnRefs = serde_json::from_value(sample[key]["column_bits"].clone())?;
            if refs.format != REF_FORMAT || refs.columns.len() > flow_core::model::MAX_CHANNELS {
                return Err("Unsupported workspace column references".into());
            }
            for column in refs.columns {
                if column.id.len() != 64 || !column.id.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err("Invalid workspace column identity".into());
                }
                total = total
                    .checked_add(column.words)
                    .ok_or("Workspace word count overflow")?;
                if total > MAX_WORKSPACE_WORDS {
                    return Err("Workspace exceeds 100000000 retained words".into());
                }
                result.push(column);
            }
        }
    }
    Ok(result)
}

impl Project {
    pub fn is_workspace(&self) -> bool {
        self.workspace
    }
    fn require_workspace(&self) -> Result<()> {
        if !self.workspace {
            return Err(
                "This source-only project has no scientific workspace; it has not been migrated"
                    .into(),
            );
        }
        Ok(())
    }
    fn workspace_document(&self, revision: Option<u64>) -> Result<(u64, Value, String)> {
        self.require_workspace()?;
        let revision = match revision {
            Some(v) => v,
            None => self
                .conn
                .query_row(
                    "SELECT revision FROM workspace_head WHERE slot=1",
                    [],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or("No workspace snapshot has been saved")?,
        };
        let size: usize = self.conn.query_row(
            "SELECT length(CAST(payload AS BLOB)) FROM workspace_revisions WHERE revision=?1",
            [revision],
            |r| r.get(0),
        )?;
        if size > MAX_METADATA {
            return Err("Workspace metadata exceeds 64 MiB".into());
        }
        let (text, sha): (String, String) = self.conn.query_row(
            "SELECT payload,sha256 FROM workspace_revisions WHERE revision=?1",
            [revision],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if digest(text.as_bytes()) != sha {
            return Err("Workspace metadata checksum mismatch".into());
        }
        let mut document: Value = serde_json::from_str(&text)?;
        references(&mut document)?;
        Ok((revision, document, sha))
    }
    pub fn workspace_info(&self) -> Result<WorkspaceInfo> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let (revision, mut document, metadata_sha256) = self.workspace_document(None)?;
        let columns = references(&mut document)?;
        Ok(WorkspaceInfo {
            revision,
            metadata_sha256,
            scientific_version: document["version"].as_u64().unwrap(),
            samples: document["session"]["samples"].as_array().unwrap().len(),
            stored_words: columns.iter().map(|c| c.words).sum(),
            unique_columns: columns.iter().map(|c| &c.id).collect::<BTreeSet<_>>().len(),
        })
    }
    /// Persist a validated in-memory session. Original words are immutable,
    /// content-addressed and reused; reproducible working arrays are omitted.
    pub fn save_workspace(
        &mut self,
        session: &Session,
        expected_revision: Option<u64>,
    ) -> Result<WorkspaceSave> {
        self.require_workspace()?;
        let mut document: Value = serde_json::from_str(&session.export_project()?)?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current: Option<u64> = tx
            .query_row(
                "SELECT revision FROM workspace_head WHERE slot=1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if expected_revision.is_some_and(|v| Some(v) != current) {
            return Err("Workspace changed on disk; reopen or save to a different file".into());
        }
        let revision = current
            .unwrap_or(0)
            .checked_add(1)
            .filter(|v| *v <= i64::MAX as u64)
            .ok_or("Workspace revision overflow")?;
        let mut result = WorkspaceSave {
            revision,
            new_columns: 0,
            new_chunks: 0,
            reused_columns: 0,
            metadata_sha256: String::new(),
        };
        let mut total = 0usize;
        for sample in samples(&mut document)? {
            if sample["legacy_working"] != true {
                sample["working"] = Value::Null;
            }
            for key in ["original", "working"] {
                if sample[key].is_null() {
                    continue;
                }
                let Value::Array(columns) = sample[key]["column_bits"].take() else {
                    return Err("Missing workspace event columns".into());
                };
                let mut refs = vec![];
                if columns.len() > flow_core::model::MAX_CHANNELS {
                    return Err("Too many workspace columns".into());
                }
                for column in columns {
                    let bits = column
                        .as_array()
                        .ok_or("Workspace event column must be an array")?;
                    total = total
                        .checked_add(bits.len())
                        .ok_or("Workspace word count overflow")?;
                    if total > MAX_WORKSPACE_WORDS {
                        return Err("Workspace exceeds 100000000 retained words".into());
                    }
                    let mut hash = hash_column(bits.len());
                    for value in bits {
                        hash.update(word(value)?.to_le_bytes());
                    }
                    let id = format!("{:x}", hash.finalize());
                    let existing: Option<usize> = tx
                        .query_row(
                            "SELECT words FROM workspace_columns WHERE id=?1",
                            [&id],
                            |r| r.get(0),
                        )
                        .optional()?;
                    if let Some(words) = existing {
                        if words != bits.len() {
                            return Err("Workspace column identity conflict".into());
                        }
                        result.reused_columns += 1;
                    } else {
                        tx.execute(
                            "INSERT INTO workspace_columns VALUES(?1,?2)",
                            params![id, bits.len()],
                        )?;
                        for (index, chunk) in bits.chunks(CHUNK_WORDS).enumerate() {
                            let mut bytes = Vec::with_capacity(chunk.len() * 4);
                            for value in chunk {
                                bytes.extend_from_slice(&word(value)?.to_le_bytes());
                            }
                            let first = index * CHUNK_WORDS;
                            let block = ColumnBlock::new(ScalarType::F32, bytes)?;
                            let ipc = codec::encode(
                                &block,
                                codec::identity(&id, 0, first as u64, chunk.len()),
                            )?;
                            tx.execute(
                                "INSERT INTO workspace_chunks VALUES(?1,?2,?3,?4,?5)",
                                params![id, first, chunk.len(), digest(&ipc), ipc],
                            )?;
                            result.new_chunks += 1;
                        }
                        result.new_columns += 1;
                    }
                    refs.push(ColumnRef {
                        id,
                        words: bits.len(),
                    });
                }
                sample[key]["column_bits"] = serde_json::to_value(ColumnRefs {
                    format: REF_FORMAT.into(),
                    columns: refs,
                })?;
            }
        }
        let metadata = serde_json::to_string(&document)?;
        if metadata.len() > MAX_METADATA {
            return Err("Workspace metadata exceeds 64 MiB".into());
        }
        result.metadata_sha256 = digest(metadata.as_bytes());
        tx.execute(
            "INSERT INTO workspace_revisions VALUES(?1,?2,?3)",
            params![revision, metadata, result.metadata_sha256],
        )?;
        tx.execute("INSERT INTO workspace_head VALUES(1,?1) ON CONFLICT(slot) DO UPDATE SET revision=excluded.revision",[revision])?;
        tx.commit()?;
        Ok(result)
    }
    fn read_workspace_column(&self, column: &ColumnRef, collect: bool) -> Result<Vec<Value>> {
        let words: usize = self.conn.query_row(
            "SELECT words FROM workspace_columns WHERE id=?1",
            [&column.id],
            |r| r.get(0),
        )?;
        if words != column.words || words > MAX_WORKSPACE_WORDS {
            return Err("Workspace column length mismatch".into());
        }
        let mut result = Vec::with_capacity(if collect { words } else { 0 });
        let mut seen = 0usize;
        let mut hash = hash_column(words);
        let mut query = self.conn.prepare("SELECT first_word,words,sha256,length(payload) FROM workspace_chunks WHERE column_id=?1 ORDER BY first_word")?;
        let mut rows = query.query([&column.id])?;
        while let Some(row) = rows.next()? {
            let first: usize = row.get(0)?;
            let count: usize = row.get(1)?;
            let sha: String = row.get(2)?;
            let size: usize = row.get(3)?;
            if first != seen
                || count == 0
                || count > CHUNK_WORDS
                || size > codec::MAX_IPC
                || first.checked_add(count).is_none_or(|v| v > words)
            {
                return Err("Workspace chunk outside declared column".into());
            }
            let bytes: Vec<u8> = self.conn.query_row(
                "SELECT payload FROM workspace_chunks WHERE column_id=?1 AND first_word=?2",
                params![column.id, first],
                |r| r.get(0),
            )?;
            if digest(&bytes) != sha {
                return Err("Workspace chunk checksum mismatch".into());
            }
            let block = codec::decode(
                bytes,
                ScalarType::F32,
                codec::identity(&column.id, 0, first as u64, count),
                count,
            )?;
            hash.update(block.bytes());
            if collect {
                result.extend(
                    block
                        .bytes()
                        .chunks_exact(4)
                        .map(|b| json!(u32::from_le_bytes(b.try_into().unwrap()))),
                );
            }
            seen += count;
        }
        if seen != words || format!("{:x}", hash.finalize()) != column.id {
            return Err("Workspace column content mismatch".into());
        }
        Ok(result)
    }
    pub fn load_workspace(&self, revision: Option<u64>) -> Result<(Session, u64)> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let (revision, mut document, _) = self.workspace_document(revision)?;
        for sample in samples(&mut document)? {
            for key in ["original", "working"] {
                if sample[key].is_null() {
                    continue;
                }
                let refs: ColumnRefs = serde_json::from_value(sample[key]["column_bits"].take())?;
                let columns = refs
                    .columns
                    .iter()
                    .map(|c| self.read_workspace_column(c, true).map(Value::Array))
                    .collect::<Result<Vec<_>>>()?;
                sample[key]["column_bits"] = Value::Array(columns);
            }
        }
        let mut session = Session::default();
        session.import_project(&serde_json::to_string(&document)?)?;
        Ok((session, revision))
    }
    pub(crate) fn validate_workspace_in_snapshot(&self) -> Result<WorkspaceValidation> {
        let mut revisions = self
            .conn
            .prepare("SELECT revision FROM workspace_revisions ORDER BY revision")?;
        let ids = revisions
            .query_map([], |r| r.get::<_, u64>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let head: Option<u64> = self
            .conn
            .query_row(
                "SELECT revision FROM workspace_head WHERE slot=1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if head != ids.last().copied() {
            return Err("Workspace head does not identify the latest saved revision".into());
        }
        let saved_revisions = ids.len();
        let mut columns = std::collections::BTreeMap::new();
        for revision in ids {
            let (_, mut document, _) = self.workspace_document(Some(revision))?;
            for column in references(&mut document)? {
                if columns
                    .insert(column.id.clone(), column.words)
                    .is_some_and(|w| w != column.words)
                {
                    return Err("Conflicting workspace column lengths".into());
                }
            }
        }
        for (id, words) in &columns {
            self.read_workspace_column(
                &ColumnRef {
                    id: id.clone(),
                    words: *words,
                },
                false,
            )?;
        }
        let stored: usize =
            self.conn
                .query_row("SELECT count(*) FROM workspace_columns", [], |r| r.get(0))?;
        if stored != columns.len() {
            return Err("Unreferenced workspace event column".into());
        }
        Ok(WorkspaceValidation {
            head_revision: head,
            saved_revisions,
            unique_columns: columns.len(),
            stored_words: columns.values().sum(),
        })
    }
}

/// Stage and sync a complete new file before atomically publishing its name.
/// The hard link is within one parent filesystem and refuses an existing path.
pub fn save_new(path: &Path, session: &Session) -> Result<WorkspaceSave> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let temporary = tempfile::tempdir_in(parent)?;
    let staged = temporary.path().join("workspace.flowforge");
    let mut project = Project::create_workspace(&staged)?;
    let report = project.save_workspace(session, None)?;
    drop(project);
    std::fs::File::open(&staged)?.sync_all()?;
    std::fs::hard_link(&staged, path)?;
    #[cfg(unix)]
    std::fs::File::open(parent)?.sync_all()?;
    Ok(report)
}

/// Save As retains typed source streams and archived graphs as well as session state.
pub fn save_new_from_project(
    source: &Path,
    identity: &str,
    path: &Path,
    session: &Session,
) -> Result<WorkspaceSave> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let temporary = tempfile::tempdir_in(parent)?;
    let staged = temporary.path().join("workspace.flowforge");
    let original = Project::open(source, false)?;
    let snapshot = original.conn.unchecked_transaction()?;
    if original.project_id()? != identity {
        return Err("Workspace source was replaced; reopen before saving its archive".into());
    }
    original.require_workspace()?;
    let mut destination = rusqlite::Connection::open(&staged)?;
    {
        let backup = rusqlite::backup::Backup::new(&original.conn, &mut destination)?;
        backup.run_to_completion(128, std::time::Duration::ZERO, None)?;
    }
    drop(destination);
    drop(snapshot);
    let mut copy = Project::open(&staged, true)?;
    // The source stream identities survive; the new document has its own identity.
    copy.conn.execute(
        "UPDATE format_meta SET value=?1 WHERE key='project_id'",
        [uuid::Uuid::new_v4().to_string()],
    )?;
    let saved = copy.save_workspace(session, None)?;
    copy.validate_full()?;
    drop(copy);
    std::fs::File::open(&staged)?.sync_all()?;
    std::fs::hard_link(&staged, path)?;
    #[cfg(unix)]
    std::fs::File::open(parent)?.sync_all()?;
    Ok(saved)
}
