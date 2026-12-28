//! Platform-neutral file operations used by the desktop commands.
use crate::{workspace, Project, Result};
use flow_core::session::Session;
use serde_json::Value;
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
};

#[derive(Default)]
pub struct WorkspaceFiles {
    current: Option<(PathBuf, String, u64)>,
}
impl WorkspaceFiles {
    pub fn import_ncf(
        &mut self,
        session: &mut Session,
        source: &Path,
        destination: &Path,
    ) -> Result<Value> {
        crate::ncf_workspace::import_new(source, destination)?;
        self.open(session, destination)
    }
    pub fn restore_ncf_ordinary(
        &mut self,
        session: &mut Session,
        source: &Path,
        destination: &Path,
    ) -> Result<Value> {
        crate::ncf_workspace::import_live_ordinary(source, destination)?;
        self.open(session, destination)
    }
    pub fn restore_ncf_spectral(
        &mut self,
        session: &mut Session,
        source: &Path,
        destination: &Path,
    ) -> Result<Value> {
        crate::ncf_workspace::import_live_spectral(source, destination)?;
        self.open(session, destination)
    }
    /// Replaces the active session only after full restoration succeeds.
    pub fn open(&mut self, session: &mut Session, path: &Path) -> Result<Value> {
        let mut file = std::fs::File::open(path)?;
        let mut magic = [0u8; 16];
        let size = file.read(&mut magic)?;
        let (mut candidate, current) = if size == 16 && &magic == b"SQLite format 3\0" {
            let project = Project::open(path, false)?;
            let (candidate, revision) = project.load_workspace(None)?;
            (
                candidate,
                Some((path.canonicalize()?, project.project_id()?, revision)),
            )
        } else {
            let mut candidate = Session::default();
            candidate.import_project(&std::fs::read_to_string(path)?)?;
            (candidate, None)
        };
        candidate.emission_axis_preferences = session.emission_axis_preferences;
        let view = candidate.view()?;
        *session = candidate;
        self.current = current;
        Ok(view)
    }
    pub fn save(&mut self, session: &Session, path: &Path) -> Result<()> {
        if path
            .extension()
            .is_some_and(|x| x.eq_ignore_ascii_case("json"))
        {
            let parent = path
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .unwrap_or(Path::new("."));
            let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
            temporary.write_all(session.export_project()?.as_bytes())?;
            temporary.as_file().sync_all()?;
            temporary.persist(path)?;
            return Ok(());
        }
        let (revision, identity) = if path.exists() {
            let mut project = Project::open(path, true)?;
            let identity = project.project_id()?;
            let canonical = path.canonicalize()?;
            let expected = match &self.current {
                Some((saved, id, revision)) if *saved == canonical => {
                    if *id != identity {
                        return Err(
                            "Workspace changed on disk; reopen or save to a different file".into(),
                        );
                    }
                    Some(*revision)
                }
                Some((saved, _, _)) if !Project::open(saved, false)?.samples()?.is_empty() => {
                    return Err(
                        "Save As with archived source data requires a new destination".into(),
                    );
                }
                _ => None,
            };
            (
                project.save_workspace(session, expected)?.revision,
                identity,
            )
        } else {
            let report = if let Some((source, identity, _)) = &self.current {
                workspace::save_new_from_project(source, identity, path, session)?
            } else {
                workspace::save_new(path, session)?
            };
            (report.revision, Project::open(path, false)?.project_id()?)
        };
        self.current = Some((path.canonicalize()?, identity, revision));
        Ok(())
    }
}
