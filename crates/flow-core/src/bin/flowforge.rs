use flow_core::{
    calibration::{self, CalibrationFit, LogisticFitOptions},
    fcs,
    session::Session,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{env, fs, time::Instant};
const USAGE:&str="FlowForge commands:\n  demo FILE.fcs [EVENTS]\n  inspect FILE.fcs\n  benchmark [EVENTS]\n  analyze FILE.fcs REQUEST.json\n  calibrate REQUEST.json\n  compensate FILE.fcs MODEL.json OUTPUT.fcs\n  --help\n\nJSON results go to stdout. Errors go to stderr with exit status 1.\nSee docs/CLI.md and examples/requests/.";
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum CalibrationRequest {
    Polynomial {
        x: Vec<f64>,
        y: Vec<f64>,
        degree: u8,
        #[serde(default)]
        log_x: bool,
        #[serde(default)]
        log_y: bool,
    },
    Logistic {
        x: Vec<f64>,
        y: Vec<f64>,
        options: LogisticFitOptions,
    },
    Mesf {
        intensities: Vec<f64>,
        mesf: Vec<f64>,
    },
}
fn main() {
    if let Err(e) = run() {
        eprintln!("{e}");
        std::process::exit(1)
    }
}
fn print_json(value: &impl serde::Serialize) -> Result<(), String> {
    println!(
        "{}",
        serde_json::to_string_pretty(value).map_err(|e| e.to_string())?
    );
    Ok(())
}
fn request_json(path: &str) -> Result<Value, String> {
    let size = fs::metadata(path)
        .map_err(|e| format!("{path}: {e}"))?
        .len();
    if size > 16 * 1024 * 1024 {
        return Err("Request JSON exceeds 16 MiB".into());
    }
    let text = fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("Invalid request JSON: {e}"))
}
fn read_fcs(path: &str) -> Result<Vec<u8>, String> {
    fs::read(path).map_err(|e| format!("{path}: {e}"))
}
fn event_count(arg: Option<&String>, default: usize) -> Result<usize, String> {
    let n = arg
        .map(|v| v.parse::<usize>())
        .transpose()
        .map_err(|e| e.to_string())?
        .unwrap_or(default);
    if n > 10_000_000 {
        return Err("Event count limit is 10 million".into());
    }
    Ok(n)
}
fn calibrate(request: Value) -> Result<CalibrationFit, String> {
    let request: CalibrationRequest =
        serde_json::from_value(request).map_err(|e| format!("Invalid calibration request: {e}"))?;
    match request {
        CalibrationRequest::Polynomial {
            x,
            y,
            degree,
            log_x,
            log_y,
        } => calibration::fit_polynomial(&x, &y, degree, log_x, log_y),
        CalibrationRequest::Logistic { x, y, options } => {
            calibration::fit_logistic(&x, &y, &options)
        }
        CalibrationRequest::Mesf { intensities, mesf } => {
            calibration::fit_mesf(&intensities, &mesf)
        }
    }
}
fn run() -> Result<(), String> {
    let args: Vec<String> = env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("--help" | "-h" | "help") if args.len() == 2 => println!("{USAGE}"),
        Some("demo") if (3..=4).contains(&args.len()) => {
            let path = &args[2];
            let n = event_count(args.get(3), 50000)?;
            let d = fcs::synthetic_demo(n);
            let b = fcs::write_fcs(&d, None)?;
            fs::write(path, b).map_err(|e| e.to_string())?;
            print_json(&json!({"file":path,"events":d.events(),"synthetic":true}))?;
        }
        Some("inspect") if args.len() == 3 => {
            let path = &args[2];
            let d = fcs::parse_fcs(&read_fcs(path)?, path)?;
            let spectral_import = flow_core::fcs_spectral_inspection::inspect(&d);
            let instrument_import = flow_core::fcs_spectral_inspection::inspect_instrument(&d);
            print_json(
                &json!({"events":d.events(),"channels":d.channels,"metadata":d.metadata,"spectral_import":spectral_import,"instrument_import":instrument_import}),
            )?;
        }
        Some("analyze") if args.len() == 4 => {
            let request = request_json(&args[3])?;
            let mut session = Session::default();
            session.import_fcs(&args[2], &read_fcs(&args[2])?)?;
            print_json(&session.dispatch("analyze", request)?)?;
        }
        Some("calibrate") if args.len() == 3 => print_json(&calibrate(request_json(&args[2])?)?)?,
        Some("compensate") if args.len() == 5 => {
            let source_path = fs::canonicalize(&args[2]).map_err(|e| e.to_string())?;
            if fs::canonicalize(&args[4]).ok().as_ref() == Some(&source_path) {
                return Err("Compensated output must not replace the original FCS file".into());
            }
            let mut session = Session::default();
            session.import_fcs(&args[2], &read_fcs(&args[2])?)?;
            let view = session.dispatch("compensate", request_json(&args[3])?)?;
            let bytes = session.export_events("fcs", false)?;
            fs::write(&args[4], bytes).map_err(|e| e.to_string())?;
            let sample = session.active()?;
            print_json(
                &json!({"file":args[4],"events":sample.data().events(),"channels":sample.data().channels,"model":sample.compensation_state,"warnings":view["warnings"]}),
            )?;
        }
        Some("benchmark") if (2..=3).contains(&args.len()) => {
            let n = event_count(args.get(2), 1_000_000)?;
            let t = Instant::now();
            let d = fcs::synthetic_demo(n);
            let generate = t.elapsed().as_secs_f64();
            let t = Instant::now();
            let b = fcs::write_fcs(&d, None)?;
            let write = t.elapsed().as_secs_f64();
            let t = Instant::now();
            let parsed = fcs::parse_fcs(&b, "benchmark")?;
            let parse = t.elapsed().as_secs_f64();
            drop(b);
            drop(d);
            let mut session = Session::default();
            let t = Instant::now();
            session.add_dataset(parsed)?;
            let stats = t.elapsed().as_secs_f64();
            let t = Instant::now();
            let v=session.dispatch("add_gate",json!({"name":"benchmark","parent_id":null,"shape":{"type":"rectangle","x_min":0.0,"x_max":8.0,"y_min":0.0,"y_max":8.0}}))?;
            let gate = t.elapsed().as_secs_f64();
            print_json(
                &json!({"events":n,"channels":6,"synthetic":true,"generate_seconds":generate,"write_fcs_seconds":write,"parse_fcs_seconds":parse,"all_channel_stats_preview_seconds":stats,"gate_recompute_stats_preview_seconds":gate,"gate_count":v["gates"][0]["count"],"preview_points":v["plot"]["shown"],"note":"new implementation only; no NovoExpress speed comparison"}),
            )?;
        }
        _ => return Err(USAGE.into()),
    }
    Ok(())
}
