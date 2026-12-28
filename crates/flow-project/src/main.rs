use flow_core::typed_fcs::BatchLimits;
use flow_project::{Project, Result};
use std::{
    fs::OpenOptions,
    io::{Read, Write},
    path::Path,
};

fn calibration_request(path: &str) -> Result<flow_project::ncf_calibration::NcfCalibrationRequest> {
    let mut bytes = Vec::new();
    std::fs::File::open(path)?
        .take(1_048_577)
        .read_to_end(&mut bytes)?;
    if bytes.len() > 1_048_576 {
        return Err("Calibration request exceeds 1 MiB".into());
    }
    Ok(serde_json::from_slice(&bytes)?)
}

fn main() {
    if let Err(e) = run() {
        eprintln!("flow-project: {e}");
        std::process::exit(1);
    }
}
fn import_options(
    path: Option<&String>,
) -> Result<flow_core::native_import_compatibility::ImportOptions> {
    let Some(path) = path else {
        return Ok(Default::default());
    };
    let mut bytes = Vec::new();
    std::fs::File::open(path)?
        .take(1_048_577)
        .read_to_end(&mut bytes)?;
    if bytes.len() > 1_048_576 {
        return Err("Import options exceed 1 MiB".into());
    }
    Ok(serde_json::from_slice(&bytes)?)
}
fn run() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("web-inventory") if args.len()==3 => {
            println!("{}",serde_json::to_string(&flow_project::ncf::web::list(Path::new(&args[1]),args[2]=="fcs")?)?);
        }
        Some("web-sample") if args.len()==3 => {
            flow_project::ncf::web::sample(Path::new(&args[1]),args[2].parse()?,std::io::stdout().lock())?;
        }
        Some("native-library-compatibility") if args.len()==4 || args.len()==5 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            let library=flow_core::user_library::storage::read_native_transfer(Path::new(&args[3]))?;
            let options=import_options(args.get(4))?;
            println!("{}",serde_json::to_string_pretty(&p.ncf_library_compatibility_report(&args[2],&library,&options)?)?);
        }
        Some("workspace-restore-ncf-spectral") if args.len()==3 => {
            println!("{}",serde_json::to_string_pretty(&flow_project::ncf_workspace::import_live_spectral(Path::new(&args[1]),Path::new(&args[2]))?)?);
        }
        Some("workspace-restore-ncf-ordinary") if args.len()==3 => {
            println!("{}",serde_json::to_string_pretty(&flow_project::ncf_workspace::import_live_ordinary(Path::new(&args[1]),Path::new(&args[2]))?)?);
        }
        Some("workspace-import-ncf") if args.len()==3 => {
            println!("{}",serde_json::to_string_pretty(&flow_project::ncf_workspace::import_new(Path::new(&args[1]),Path::new(&args[2]))?)?);
        }
        Some("convert"|"append") if args.len()>=3 => {
            let mut p=if args[0]=="convert" {Project::create(Path::new(&args[1]))?} else {Project::open(Path::new(&args[1]),true)?};
            for path in &args[2..] {p.import_path(Path::new(path),BatchLimits::default(),|_|true)?;}
            println!("{}",serde_json::to_string_pretty(&p.samples()?)?);
        }
        Some("inspect"|"validate") if args.len()==2 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            if args[0]=="inspect" {println!("{}",serde_json::to_string_pretty(&p.samples()?)?);}
            else {println!("{}",serde_json::to_string_pretty(&p.validate_full()?)?);}
        }
        Some("workspace-info") if args.len()==2 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            println!("{}",serde_json::to_string_pretty(&p.workspace_info()?)?);
        }
        Some("workspace-import") if args.len()==3 => {
            let mut session=flow_core::session::Session::default();
            session.import_project(&std::fs::read_to_string(&args[1])?)?;
            let saved=flow_project::workspace::save_new(Path::new(&args[2]),&session)?;
            println!("{}",serde_json::to_string_pretty(&saved)?);
        }
        Some("workspace-export") if args.len()==3 || args.len()==4 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            let (session,revision)=p.load_workspace(args.get(3).map(|v| v.parse()).transpose()?)?;
            let text=session.export_project()?;
            let mut f=OpenOptions::new().write(true).create_new(true).open(&args[2])?;
            f.write_all(text.as_bytes())?;f.sync_all()?;
            println!("{}",serde_json::json!({"revision":revision,"bytes":text.len()}));
        }
        Some("source-report") if args.len()==3 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            println!("{}",serde_json::to_string_pretty(&p.descriptor(&args[2])?)?);
        }
        Some("group-report") if args.len()==3 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            println!("{}",serde_json::to_string_pretty(&p.ncf_group_report(&args[2])?)?);
        }
        Some("control-setup-report") if args.len()==4 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            println!("{}",serde_json::to_string_pretty(&p.ncf_control_setup_report(&args[2],args[3].parse()?)?)?);
        }
        Some("model-report") if args.len()==3 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            println!("{}",serde_json::to_string_pretty(&p.ncf_model_report(&args[2])?)?);
        }
        Some("spectral-report") if args.len()==3 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            println!("{}",serde_json::to_string_pretty(&p.ncf_spectral_report(&args[2])?)?);
        }
        Some("acquisition-calibration-report") if args.len()==3 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            println!("{}",serde_json::to_string_pretty(&p.ncf_acquisition_calibration_report(&args[2])?)?);
        }
        Some("control-load-report") if args.len()==3 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            println!("{}",serde_json::to_string_pretty(&p.ncf_control_load_report(&args[2])?)?);
        }
        Some("control-spectral-report") if args.len()==3 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            println!("{}",serde_json::to_string_pretty(&p.ncf_control_spectral_report(&args[2])?)?);
        }
        Some("read-control-spectral") if args.len()==8 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            let first:u64=args[5].parse()?;
            let end=first.checked_add(args[6].parse()?).ok_or("Control spectral range overflow")?;
            let (block,report)=p.read_ncf_control_spectral(&args[2],&args[3],args[4].parse()?,first..end)?;
            let mut f=OpenOptions::new().write(true).create_new(true).open(&args[7])?;
            f.write_all(block.bytes())?;f.sync_all()?;
            println!("{}",serde_json::to_string_pretty(&report)?);
        }
        Some("effective-acquisition-report") if args.len()==3 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            println!("{}",serde_json::to_string_pretty(&p.ncf_effective_acquisition_report(&args[2])?)?);
        }
        Some("acquired-spectral-report") if args.len()==3 || args.len()==4 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            println!("{}",serde_json::to_string_pretty(&p.ncf_acquired_spectral_report(&args[2],args.get(3).map(|v|v.parse()).transpose()?)?)?);
        }
        Some("read-acquired-analysis") if args.len()==9 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            let owner=if args[3]=="sample" {None}else{Some(args[3].parse()?)};
            let first:u64=args[6].parse()?;
            let end=first.checked_add(args[7].parse()?).ok_or("Acquired range overflow")?;
            let (block,report)=p.read_ncf_acquired_spectral(&args[2],owner,&args[4],args[5].parse()?,first..end)?;
            let mut f=OpenOptions::new().write(true).create_new(true).open(&args[8])?;
            f.write_all(block.bytes())?;f.sync_all()?;
            println!("{}",serde_json::to_string_pretty(&report)?);
        }
        Some("spectral-calibration-report") if args.len()==4 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            println!("{}",serde_json::to_string_pretty(&p.ncf_calibrated_spectral_report(&args[2],&calibration_request(&args[3])?)?)?);
        }
        Some("read-calibrated-analysis") if args.len()==9 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            let request=calibration_request(&args[3])?;
            let first:u64=args[6].parse()?;
            let end=first.checked_add(args[7].parse()?).ok_or("Calibrated range overflow")?;
            let (block,report)=p.read_ncf_calibrated_spectral(&args[2],&request,&args[4],args[5].parse()?,first..end)?;
            let mut f=OpenOptions::new().write(true).create_new(true).open(&args[8])?;
            f.write_all(block.bytes())?;f.sync_all()?;
            println!("{}",serde_json::to_string_pretty(&report)?);
        }
        Some("owner-model-report"|"owner-spectral-report") if args.len()==4 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            let owner=args[3].parse()?;
            let report=if args[0]=="owner-model-report" {serde_json::to_value(p.ncf_owner_model_report(&args[2],owner)?)?}
                else {serde_json::to_value(p.ncf_owner_spectral_report(&args[2],owner)?)?};
            println!("{}",serde_json::to_string_pretty(&report)?);
        }
        Some("read-owner-analysis") if args.len()==9 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            let owner=args[3].parse()?;
            let first:u64=args[6].parse()?;
            let count:u64=args[7].parse()?;
            let end=first.checked_add(count).ok_or("Owner range overflow")?;
            let (block,report)=if args[4].starts_with("spectral-") {
                let (block,report)=p.read_ncf_owner_spectral(&args[2],owner,&args[4],args[5].parse()?,first..end)?;
                (block,serde_json::to_value(report)?)
            } else {
                let (block,report)=p.read_ncf_owner_derived(&args[2],owner,&args[4],args[5].parse()?,first..end)?;
                (block,serde_json::to_value(report)?)
            };
            let mut f=OpenOptions::new().write(true).create_new(true).open(&args[8])?;
            f.write_all(block.bytes())?;f.sync_all()?;
            println!("{}",serde_json::to_string_pretty(&report)?);
        }
        Some("read-analysis") if args.len()==8 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            let (block,report)=if args[3].starts_with("spectral-") {
                let (block,report)=p.read_ncf_spectral(&args[2],&args[3],args[4].parse()?,args[5].parse()?,args[6].parse()?)?;
                (block,serde_json::to_value(report)?)
            } else {
                let (block,report)=p.read_ncf_derived(&args[2],&args[3],args[4].parse()?,args[5].parse()?,args[6].parse()?)?;
                (block,serde_json::to_value(report)?)
            };
            let mut f=OpenOptions::new().write(true).create_new(true).open(&args[7])?;
            f.write_all(block.bytes())?;f.sync_all()?;
            println!("{}",serde_json::to_string_pretty(&report)?);
        }
        Some("read-column") if args.len()==7 => {
            let p=Project::open(Path::new(&args[1]),false)?;
            let (block,report)=p.read_range(&args[2],args[3].parse()?,args[4].parse()?,args[5].parse()?)?;
            let mut f=OpenOptions::new().write(true).create_new(true).open(&args[6])?;
            f.write_all(block.bytes())?;f.sync_all()?;
            println!("{}",serde_json::to_string_pretty(&report)?);
        }
        Some("rename") if args.len()==4 => {Project::open(Path::new(&args[1]),true)?.rename_sample(&args[2],&args[3])?;}
        _=>return Err("Usage: flow-project native-library-compatibility PROJECT STREAM LIBRARY.json [OPTIONS.json]; control-load-report|control-spectral-report PROJECT STREAM; read-control-spectral PROJECT STREAM STAGE COLUMN FIRST COUNT OUT.bin; effective-acquisition-report PROJECT STREAM; acquired-spectral-report PROJECT STREAM [OWNER_ID]; read-acquired-analysis PROJECT STREAM OWNER_ID_OR_sample STAGE COLUMN FIRST COUNT OUT.bin; acquisition-calibration-report PROJECT STREAM; spectral-calibration-report PROJECT STREAM REQUEST.json; read-calibrated-analysis PROJECT STREAM REQUEST.json STAGE COLUMN FIRST COUNT OUT.bin; workspace-restore-ncf-spectral INPUT.ncf OUT.flowforge; workspace-restore-ncf-ordinary INPUT.ncf OUT.flowforge; workspace-import-ncf INPUT.ncf OUT.flowforge; workspace-import INPUT.json OUT.flowforge; workspace-export PROJECT OUT.json [REVISION]; workspace-info PROJECT; convert|append PROJECT FCS_OR_NCF...; inspect|validate PROJECT; source-report|group-report|model-report|spectral-report PROJECT STREAM; read-analysis PROJECT STREAM decoded|ordinary|residual|auto-ordinary|control-ordinary|control-auto-ordinary|control-residual|spectral-height|spectral-area|spectral-residual COLUMN FIRST COUNT OUT.bin; control-setup-report|owner-model-report|owner-spectral-report PROJECT STREAM OWNER_ID; read-owner-analysis PROJECT STREAM OWNER_ID STAGE COLUMN FIRST COUNT OUT.bin; read-column PROJECT STREAM CHANNEL FIRST COUNT OUT.bin; rename PROJECT SAMPLE NAME".into()),
    }
    Ok(())
}
