use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::atomic::{AtomicU64, Ordering},
};
static SEQUENCE: AtomicU64 = AtomicU64::new(0);
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let p = std::env::temp_dir().join(format!(
            "flowforge-cli-{}-{}",
            std::process::id(),
            SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&p).unwrap();
        Self(p)
    }
    fn file(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
    fn request(&self, name: &str, value: Value) -> PathBuf {
        let p = self.file(name);
        fs::write(&p, value.to_string()).unwrap();
        p
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn run(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_flowforge"))
        .args(args)
        .output()
        .unwrap()
}
fn path(p: &Path) -> &str {
    p.to_str().unwrap()
}
fn ok(output: Output) -> Value {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}
#[test]
fn cli_demo_inspect_and_full_population_histogram() {
    let temp = Temp::new();
    let fcs = temp.file("demo.fcs");
    assert_eq!(ok(run(&["demo", path(&fcs), "200"]))["events"], 200);
    assert_eq!(ok(run(&["inspect", path(&fcs)]))["events"], 200);
    let req = temp.request(
        "histogram.json",
        json!({"kind":"histogram","channel":5,"bins":16,"min":0.0,"max":1.0}),
    );
    let hist = ok(run(&["analyze", path(&fcs), path(&req)]));
    assert_eq!(hist["included"], 200);
    assert_eq!(hist["excluded"], 0);
    assert_eq!(
        hist["counts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n.as_f64().unwrap())
            .sum::<f64>(),
        200.0
    );
}
#[test]
fn cli_calibrates_all_shipped_examples() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    for name in [
        "calibrate-polynomial.json",
        "calibrate-logistic.json",
        "calibrate-mesf.json",
    ] {
        let p = root.join("examples/requests").join(name);
        let fit = ok(run(&["calibrate", path(&p)]));
        assert!(
            fit["metrics"]["rmse"].as_f64().unwrap() < 1e-5,
            "{name}: {fit}"
        );
        assert!(fit["metrics"]["r_squared"].as_f64().unwrap() > 0.999999);
    }
}
#[test]
fn cli_failures_exit_one_without_json_success() {
    let temp = Temp::new();
    for request in [
        json!({"kind":"spline","x":[1,2],"y":[3,4]}),
        json!({"kind":"polynomial","x":[1,1,1],"y":[2,3,4],"degree":2}),
        json!({"kind":"mesf","intensities":[0,1,2],"mesf":[2,3,4]}),
    ] {
        let p = temp.request("bad.json", request);
        let output = run(&["calibrate", path(&p)]);
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        assert!(!output.stderr.is_empty());
    }
    let output = run(&["analyze"]);
    assert_eq!(output.status.code(), Some(1));
    assert!(run(&["--help"]).status.success());
}
#[test]
fn cli_event_weighted_compensation_exports_sources_and_rejects_invalid_model_without_output() {
    let temp = Temp::new();
    let source = temp.file("detectors.fcs");
    let out = temp.file("unmixed.fcs");
    let channels = ["D1", "D2", "D3"]
        .iter()
        .map(|n| flow_core::model::Channel {
            name: (*n).into(),
            label: (*n).into(),
            range: 1000.,
        })
        .collect();
    let d = flow_core::model::Dataset {
        unavailable_channels: Default::default(),
        name: "detectors".into(),
        channels,
        columns: vec![vec![4.], vec![9.], vec![14.]],
        metadata: Default::default(),
    };
    let original = flow_core::fcs::write_fcs(&d, None).unwrap();
    fs::write(&source, &original).unwrap();
    let model = json!({"channels":[0,1,2],"matrix":[[1,0],[0,1],[1,1]],"method":"wls_event","source_channels":[{"name":"Dye-A","label":"A","range":1000},{"name":"Dye-B","label":"B","range":1000}]});
    let request = temp.request("event-wls.json", model.clone());
    let result = ok(run(&[
        "compensate",
        path(&source),
        path(&request),
        path(&out),
    ]));
    assert_eq!(result["model"]["method"], "wls_event");
    assert_eq!(result["events"], 1);
    let read = flow_core::fcs::parse_fcs(&fs::read(&out).unwrap(), "readback").unwrap();
    assert_eq!(read.channels.len(), 5);
    assert_eq!(&read.columns[..3], &d.columns);
    assert_eq!(fs::read(&source).unwrap(), original);
    let same = run(&["compensate", path(&source), path(&request), path(&source)]);
    assert_eq!(same.status.code(), Some(1));
    assert_eq!(fs::read(&source).unwrap(), original);
    let mut bad = model;
    bad["weights"] = json!([1, 1, 1]);
    let request = temp.request("bad-event-wls.json", bad);
    let missing = temp.file("should-not-exist.fcs");
    assert_eq!(
        run(&["compensate", path(&source), path(&request), path(&missing)])
            .status
            .code(),
        Some(1)
    );
    assert!(!missing.exists());
}
