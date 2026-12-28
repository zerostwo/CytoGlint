//! Validation host: real Session/file adapter over stdio, replacing only Tauri IPC.
use flow_core::session::Session;
use flow_project::{workspace_file::WorkspaceFiles, Result};
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, Write},
    path::Path,
};

fn handle(s: &mut Session, files: &mut WorkspaceFiles, request: Value) -> Result<Value> {
    let a = &request["args"];
    let path = || a["path"].as_str().map(Path::new).ok_or("Missing path");
    match request["command"].as_str().ok_or("Missing command")? {
        "read_user_library" | "commit_user_library" | "commit_native_user_library" => {
            // Validation must explicitly opt into an isolated catalog directory.
            // Never resolve the desktop app's real user-library path here.
            let dir = std::env::var_os("FLOWFORGE_USER_LIBRARY_DIR")
                .ok_or("Validation user library requires FLOWFORGE_USER_LIBRARY_DIR")?;
            let dir = Path::new(&dir);
            let library = match request["command"].as_str().unwrap() {
                "read_user_library" => flow_core::user_library::storage::read(dir)?,
                "commit_user_library" => flow_core::user_library::storage::commit(
                    dir,
                    a["expected"]
                        .as_u64()
                        .ok_or("Missing expected generation")?,
                    serde_json::from_value(a["entries"].clone())?,
                )?,
                _ => flow_core::user_library::storage::commit_native(
                    dir,
                    a["expected"]
                        .as_u64()
                        .ok_or("Missing expected generation")?,
                    flow_core::user_library::parse_native_entries(a["entries"].clone())?,
                )?,
            };
            Ok(serde_json::to_value(library)?)
        }
        // Match the desktop's existing generic transfer path. Its reviewed
        // catalog parser remains a separate dispatch step, unlike native IO.
        "read_library_transfer_path" => Ok(serde_json::from_slice(&std::fs::read(path()?)?)?),
        "save_library_transfer_path" => {
            std::fs::write(path()?, serde_json::to_vec_pretty(&a["document"])?)?;
            Ok(Value::Null)
        }
        "read_native_library_transfer_path" => Ok(serde_json::to_value(
            flow_core::user_library::storage::read_native_transfer(path()?)?,
        )?),
        "save_native_library_transfer_path" => {
            let document = flow_core::native_library::NativeLibraryTransfer::from_value(
                a["document"].clone(),
            )?;
            flow_core::user_library::storage::save_native_transfer(path()?, &document)?;
            Ok(Value::Null)
        }
        "dispatch" => Ok(s.dispatch(
            a["command"].as_str().ok_or("Missing dispatch command")?,
            a["payload"].clone(),
        )?),
        "load_fcs_path" => {
            let p = path()?;
            let bytes = std::fs::read(p)?;
            Ok(s.import_fcs(&p.file_name().unwrap().to_string_lossy(), &bytes)?)
        }
        "load_project_path" => files.open(s, path()?),
        "import_ncf_path" => files.import_ncf(
            s,
            path()?,
            Path::new(a["destination"].as_str().ok_or("Missing destination")?),
        ),
        "restore_ncf_ordinary_path" => files.restore_ncf_ordinary(
            s,
            path()?,
            Path::new(a["destination"].as_str().ok_or("Missing destination")?),
        ),
        "restore_ncf_spectral_path" => files.restore_ncf_spectral(
            s,
            path()?,
            Path::new(a["destination"].as_str().ok_or("Missing destination")?),
        ),
        "save_project_path" => {
            files.save(s, path()?)?;
            Ok(Value::Null)
        }
        "export_project" => Ok(json!(s.export_project()?)),
        "save_events_path" => {
            let format = a["format"].as_str().ok_or("Missing format")?;
            let gated = a["gated"].as_bool().unwrap_or(false);
            let bytes = if a["raw"].as_bool().unwrap_or(false) {
                s.export_raw_events(format, gated)?
            } else {
                s.export_events(format, gated)?
            };
            std::fs::write(path()?, bytes)?;
            Ok(Value::Null)
        }
        _ => Err("Unsupported validation host command".into()),
    }
}
fn main() {
    let mut session = Session::default();
    let mut files = WorkspaceFiles::default();
    for line in io::stdin().lock().lines() {
        let result = (|| -> Result<Value> {
            handle(&mut session, &mut files, serde_json::from_str(&line?)?)
        })();
        let output = match result {
            Ok(value) => json!({"ok":value}),
            Err(error) => json!({"error":error.to_string()}),
        };
        println!("{output}");
        io::stdout().flush().unwrap();
    }
}
