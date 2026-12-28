//! User catalog persistence and reviewed merge, independent of project/session authority.
use crate::{native_library::NativeLibraryRecord, spectral_library::LibraryEntry};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UserLibrary {
    pub format: String,
    pub version: u32,
    pub generation: u64,
    pub entries: Vec<LibraryEntry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub native_entries: Vec<NativeLibraryRecord>,
}
impl Default for UserLibrary {
    fn default() -> Self {
        Self {
            format: "flowforge-user-library".into(),
            version: 1,
            generation: 0,
            entries: vec![],
            native_entries: vec![],
        }
    }
}
pub fn validate_entries(entries: &[LibraryEntry]) -> Result<(), String> {
    if entries.len() > 10_000 {
        return Err("User library exceeds 10000 entries".into());
    }
    let mut ids = HashSet::new();
    for e in entries {
        e.validate()?;
        if e.revision > 9_007_199_254_740_990 {
            return Err("Library revision exceeds the portable integer range".into());
        }
        if !ids.insert(&e.id) {
            return Err("Imported catalog has duplicate IDs".into());
        }
    }
    Ok(())
}
/// Parse before typed DTO deserialization can discard nested archive fields.
pub fn parse_native_entries(entries: Value) -> Result<Vec<NativeLibraryRecord>, String> {
    let entries = crate::native_library::parse_archive_value(entries)?;
    Ok(
        crate::native_library::NativeLibraryTransfer::from_value(json!({
            "format":"flowforge-native-reference-library", "version":3, "entries":entries
        }))?
        .entries,
    )
}

impl UserLibrary {
    pub fn from_value(value: Value) -> Result<Self, String> {
        let value = crate::native_library::parse_archive_value(value)?;
        if let Some(entries) = value.get("native_entries") {
            parse_native_entries(entries.clone())?;
        }
        let library: Self = serde_json::from_value(value).map_err(|e| e.to_string())?;
        library.validate()?;
        Ok(library)
    }
    pub fn validate(&self) -> Result<(), String> {
        if self.format != "flowforge-user-library"
            || !matches!(self.version, 1..=4)
            || (self.version < 4
                && self
                    .native_entries
                    .iter()
                    .any(|entry| entry.catalog.is_some()))
            || (self.version == 1 && !self.native_entries.is_empty())
            || (self.version < 3
                && self
                    .native_entries
                    .iter()
                    .any(|entry| entry.origin.specimen.is_some()))
            || self.generation > 9_007_199_254_740_990
        {
            return Err("Unsupported user library format or generation".into());
        }
        validate_entries(&self.entries)?;
        crate::native_library::validate_entries(&self.native_entries)
    }
    pub fn updated(&self, expected: u64, entries: Vec<LibraryEntry>) -> Result<Self, String> {
        self.validate()?;
        validate_entries(&entries)?;
        if expected != self.generation {
            return Err("User library changed in another window; reload before applying".into());
        }
        if entries == self.entries {
            return Ok(self.clone());
        }
        let result = Self {
            entries,
            generation: self.generation + 1,
            ..self.clone()
        };
        result.validate()?;
        Ok(result)
    }
    /// Both catalogs share one compare-and-swap generation. Native edits never
    /// replace the legacy catalog, and a migrated catalog never silently downgrades.
    pub fn updated_native(
        &self,
        expected: u64,
        native_entries: Vec<NativeLibraryRecord>,
    ) -> Result<Self, String> {
        self.validate()?;
        crate::native_library::validate_entries(&native_entries)?;
        if expected != self.generation {
            return Err("User library changed in another window; reload before applying".into());
        }
        if crate::native_library::same_entries(&native_entries, &self.native_entries)? {
            return Ok(self.clone());
        }
        let result = Self {
            version: self.version.max(
                if native_entries.iter().any(|entry| entry.catalog.is_some()) {
                    4
                } else if native_entries
                    .iter()
                    .any(|entry| entry.origin.specimen.is_some())
                {
                    3
                } else if native_entries.is_empty() {
                    1
                } else {
                    2
                },
            ),
            native_entries,
            generation: self.generation + 1,
            ..self.clone()
        };
        result.validate()?;
        Ok(result)
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MergeChoice {
    pub incoming_id: String,
    pub action: String,
    pub new_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MergeRequest {
    pub existing: Vec<LibraryEntry>,
    pub incoming: Vec<LibraryEntry>,
    #[serde(default)]
    pub choices: Vec<MergeChoice>,
}
/// Only exact identity+content is an automatic no-op. Same-dye/provenance hints never merge entries.
pub fn merge(req: MergeRequest) -> Result<Value, String> {
    validate_entries(&req.existing)?;
    validate_entries(&req.incoming)?;
    let mut seen = HashSet::new();
    for choice in &req.choices {
        if !seen.insert(&choice.incoming_id)
            || !req.incoming.iter().any(|e| e.id == choice.incoming_id)
            || !matches!(choice.action.as_str(), "replace" | "skip" | "keep_both")
        {
            return Err("Invalid library merge decision".into());
        }
    }
    let mut entries = req.existing.clone();
    let mut review = vec![];
    let mut unresolved = 0;
    for incoming in &req.incoming {
        let same = req.existing.iter().find(|e| e.id == incoming.id);
        let hints: Vec<_> = req
            .existing
            .iter()
            .filter(|e| {
                e.id != incoming.id
                    && e.role == incoming.role
                    && e.spectra.iter().any(|a| {
                        incoming
                            .spectra
                            .iter()
                            .any(|b| a.source.name.eq_ignore_ascii_case(&b.source.name))
                    })
            })
            .map(|e| e.id.clone())
            .collect();
        let status = match same {
            Some(e) if e == incoming => "exact_duplicate",
            Some(_) => "id_conflict",
            None => "new",
        };
        let choice = req.choices.iter().find(|c| c.incoming_id == incoming.id);
        let action = if status == "exact_duplicate" {
            "skip"
        } else if let Some(c) = choice {
            c.action.as_str()
        } else if status == "new" {
            "add"
        } else {
            unresolved += 1;
            "unresolved"
        };
        let mut candidate = incoming.clone();
        match action {
            "add" => entries.push(candidate),
            "replace" => {
                let old = same.ok_or("Replace requires an existing matching ID")?;
                candidate.revision = old
                    .revision
                    .checked_add(1)
                    .ok_or("Library revision overflow")?;
                let position = entries.iter().position(|e| e.id == candidate.id).unwrap();
                entries[position] = candidate;
            }
            "keep_both" => {
                candidate.id = choice
                    .and_then(|c| c.new_id.clone())
                    .filter(|id| !id.trim().is_empty())
                    .ok_or("Keep both requires a new library ID")?;
                if entries.iter().any(|e| e.id == candidate.id)
                    || req.incoming.iter().any(|e| e.id == candidate.id)
                {
                    return Err("New library ID is already in use".into());
                }
                candidate.revision = 1;
                entries.push(candidate);
            }
            "skip" | "unresolved" => {}
            _ => unreachable!(),
        }
        review.push(json!({"incoming":incoming,"existing":same,"status":status,"action":action,"same_dye_candidates":hints}));
    }
    validate_entries(&entries)?;
    Ok(json!({"entries":entries,"review":review,"unresolved":unresolved}))
}

#[cfg(not(target_arch = "wasm32"))]
pub mod storage {
    use super::*;
    use crate::native_library::NativeLibraryTransfer;
    use std::{
        fs::{self, File, OpenOptions},
        io::Write,
        path::Path,
    };
    fn io(e: std::io::Error) -> String {
        format!("User library storage: {e}")
    }
    fn read_unlocked(dir: &Path) -> Result<UserLibrary, String> {
        let path = dir.join("reference-library.json");
        let library = match fs::read(&path) {
            Ok(bytes) => UserLibrary::from_value(
                serde_json::from_slice(&bytes)
                    .map_err(|e| format!("Invalid user library; original file preserved: {e}"))?,
            )?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => UserLibrary::default(),
            Err(e) => return Err(io(e)),
        };
        library.validate()?;
        Ok(library)
    }
    fn locked(dir: &Path) -> Result<File, String> {
        fs::create_dir_all(dir).map_err(io)?;
        let f = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(dir.join("reference-library.lock"))
            .map_err(io)?;
        f.lock().map_err(io)?;
        Ok(f)
    }
    pub fn read(dir: &Path) -> Result<UserLibrary, String> {
        let _lock = locked(dir)?;
        read_unlocked(dir)
    }
    pub fn commit(
        dir: &Path,
        expected: u64,
        entries: Vec<LibraryEntry>,
    ) -> Result<UserLibrary, String> {
        validate_entries(&entries)?;
        let _lock = locked(dir)?;
        let old = read_unlocked(dir)?;
        let next = old.updated(expected, entries)?;
        write_next(dir, old, next)
    }
    pub fn commit_native(
        dir: &Path,
        expected: u64,
        entries: Vec<NativeLibraryRecord>,
    ) -> Result<UserLibrary, String> {
        crate::native_library::validate_entries(&entries)?;
        let _lock = locked(dir)?;
        let old = read_unlocked(dir)?;
        let next = old.updated_native(expected, entries)?;
        write_next(dir, old, next)
    }
    fn write_next(dir: &Path, old: UserLibrary, next: UserLibrary) -> Result<UserLibrary, String> {
        if next == old {
            return Ok(old);
        }
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos();
        let tmp = dir.join(format!(
            "reference-library.{}.{stamp}.tmp",
            std::process::id()
        ));
        let result = (|| {
            let bytes = serde_json::to_vec_pretty(&next).map_err(|e| e.to_string())?;
            let mut f = OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&tmp)
                .map_err(io)?;
            f.write_all(&bytes).map_err(io)?;
            f.sync_all().map_err(io)?;
            drop(f);
            fs::rename(&tmp, dir.join("reference-library.json")).map_err(io)?;
            // Atomic rename has committed. Directory fsync failure is reported as uncertain durability,
            // never as a rollback: reread before any retry to avoid overwriting a newer generation.
            #[cfg(unix)] File::open(dir).and_then(|d|d.sync_all()).map_err(|e|format!("User library committed but directory durability is uncertain; reload before retrying: {e}"))?;
            Ok(next)
        })();
        if tmp.exists() {
            let _ = fs::remove_file(&tmp);
        }
        result
    }
    pub fn read_native_transfer(path: &Path) -> Result<NativeLibraryTransfer, String> {
        let bytes = fs::read(path).map_err(io)?;
        NativeLibraryTransfer::from_value(
            serde_json::from_slice(&bytes)
                .map_err(|e| format!("Invalid native library transfer: {e}"))?,
        )
    }
    pub fn save_native_transfer(
        path: &Path,
        document: &NativeLibraryTransfer,
    ) -> Result<(), String> {
        document.validate()?;
        let bytes = serde_json::to_vec_pretty(document).map_err(|e| e.to_string())?;
        let dir = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos();
        let tmp = dir.join(format!(
            ".native-library-transfer.{}.{stamp}.tmp",
            std::process::id()
        ));
        let result = (|| {
            let mut file = OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&tmp)
                .map_err(io)?;
            file.write_all(&bytes).map_err(io)?;
            file.sync_all().map_err(io)?;
            drop(file);
            fs::rename(&tmp, path).map_err(io)?;
            #[cfg(unix)]
            File::open(dir).and_then(|d| d.sync_all()).map_err(|e| {
                format!(
                    "Native library transfer committed but directory durability is uncertain: {e}"
                )
            })?;
            Ok(())
        })();
        if tmp.exists() {
            let _ = fs::remove_file(&tmp);
        }
        result
    }
}
impl crate::session::Session {
    pub(crate) fn dispatch_user_library(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        match command {
            "validate_user_library" => {
                let library = UserLibrary::from_value(payload)?;
                serde_json::to_value(library).map_err(|e| e.to_string())
            }
            "preview_library_merge" => {
                merge(serde_json::from_value(payload).map_err(|e| e.to_string())?)
            }
            "apply_project_library_catalog" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct Request {
                    expected: Vec<LibraryEntry>,
                    entries: Vec<LibraryEntry>,
                }
                let req: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
                if self.spectral_library != req.expected {
                    return Err("Project library changed; review the import again".into());
                }
                validate_entries(&req.entries)?;
                self.apply_compensation_metadata(
                    &[],
                    true,
                    &self.spectral_specimens.clone(),
                    &req.entries,
                )?;
                self.view()
            }
            _ => Err("Unknown user library command".into()),
        }
    }
}
