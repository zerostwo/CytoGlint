//! Validation-only native process boundary for the shared user-library filesystem adapter.
use flow_core::user_library::storage;
use std::{
    io::{Read, Write},
    path::Path,
};
fn main() {
    let args: Vec<_> = std::env::args().collect();
    let result = (|| -> Result<serde_json::Value, String> {
        let mode = args.get(1).ok_or("mode required")?;
        let dir = Path::new(args.get(2).ok_or("directory required")?);
        match mode.as_str() {
            "read" => serde_json::to_value(storage::read(dir)?).map_err(|e| e.to_string()),
            "commit" | "commit_native" => {
                let mut input = String::new();
                std::io::stdin()
                    .read_to_string(&mut input)
                    .map_err(|e| e.to_string())?;
                let v: serde_json::Value =
                    serde_json::from_str(&input).map_err(|e| e.to_string())?;
                let expected = v["expected"]
                    .as_u64()
                    .ok_or("expected generation required")?;
                let library = if mode == "commit_native" {
                    storage::commit_native(
                        dir,
                        expected,
                        flow_core::user_library::parse_native_entries(v["entries"].clone())?,
                    )?
                } else {
                    storage::commit(
                        dir,
                        expected,
                        serde_json::from_value(v["entries"].clone()).map_err(|e| e.to_string())?,
                    )?
                };
                serde_json::to_value(library).map_err(|e| e.to_string())
            }
            "interrupt" => {
                std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
                let file = std::fs::OpenOptions::new()
                    .create(true)
                    .truncate(false)
                    .read(true)
                    .write(true)
                    .open(dir.join("reference-library.lock"))
                    .map_err(|e| e.to_string())?;
                file.lock().map_err(|e| e.to_string())?;
                std::fs::write(
                    dir.join("reference-library.interrupted.tmp"),
                    b"incomplete write",
                )
                .map_err(|e| e.to_string())?;
                println!(
                    "{}",
                    serde_json::json!({"locked":true,"pid":std::process::id()})
                );
                std::io::stdout().flush().map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_secs(30));
                Ok(serde_json::json!({"unexpected_timeout":true}))
            }
            _ => Err("unknown mode".into()),
        }
    })();
    match result {
        Ok(value) => println!("{value}"),
        Err(error) => {
            eprintln!("{error}");
            std::process::exit(1);
        }
    }
}
