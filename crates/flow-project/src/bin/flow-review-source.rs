//! Internal NCF input for the compute worker. Never serve this stream as FCS.
use flow_project::{ncf::web::review_sample, Result};
use std::{env, io, path::Path};

fn main() -> Result<()> {
    let mut args = env::args_os().skip(1);
    let (Some(path), Some(sd), None) = (args.next(), args.next(), args.next()) else {
        return Err("Expected an NCF path and SD_ID".into());
    };
    let id = sd.to_str().ok_or("Invalid SD_ID")?.parse()?;
    review_sample(Path::new(&path), id, io::stdout().lock())
}
