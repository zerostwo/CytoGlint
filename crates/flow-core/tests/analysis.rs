use flow_core::{analysis::analyze, fcs::parse_fcs};
use serde_json::{json, Value};
fn truth() -> Value {
    serde_json::from_str(include_str!("../../../fixtures/analysis-truth.json")).unwrap()
}
fn near(a: f64, b: f64, t: f64) {
    assert!((a - b).abs() < t, "{a} versus {b}; tol={t}");
}

#[test]
fn fcs_dna_events_recover_djf_in_original_intensity_units() {
    let data = parse_fcs(include_bytes!("../../../fixtures/mock-dna.fcs"), "mock-dna").unwrap();
    assert_eq!(data.events(), 40000);
    let result = analyze(&data, None, truth()["dna"]["djf_request"].clone()).unwrap();
    assert_eq!(result["coordinate_space"], "raw_intensity");
    assert_eq!(result["included"], 40000);
    assert_eq!(result["result"]["converged"], true, "{result}");
    let p = &result["result"]["parameters"];
    near(p["g1_mean"].as_f64().unwrap(), 50000.0, 400.0);
    near(p["g2_mean"].as_f64().unwrap(), 100000.0, 600.0);
    near(p["g1_sd"].as_f64().unwrap(), 3500.0, 400.0);
    near(p["g2_sd"].as_f64().unwrap(), 5500.0, 700.0);
    near(p["g1_area"].as_f64().unwrap(), 22000.0, 1500.0);
    near(p["s_area"].as_f64().unwrap(), 10000.0, 1500.0);
    println!("DNA DJF parameters={p}; RMS={}", result["result"]["rms"]);
}

#[test]
fn fcs_cfse_events_are_transformed_once_and_fit_counts_not_densities() {
    let data = parse_fcs(
        include_bytes!("../../../fixtures/mock-cfse.fcs"),
        "mock-cfse",
    )
    .unwrap();
    let source_bits = data.columns[0]
        .iter()
        .map(|v| v.to_bits())
        .collect::<Vec<_>>();
    let result = analyze(&data, None, truth()["cfse"]["request"].clone()).unwrap();
    assert_eq!(result["coordinate_space"], "log10_intensity");
    assert_eq!(result["selected_events"], 40000);
    assert_eq!(result["included"], 40000);
    assert_eq!(result["result"]["converged"], true, "{result}");
    let p = &result["result"]["model"];
    near(p["parent_mean"].as_f64().unwrap(), 4.0, 0.01);
    near(p["sigma"].as_f64().unwrap(), 0.06, 0.01);
    near(p["spacing"].as_f64().unwrap(), 2_f64.log10(), 0.01);
    for (got, want) in p["areas"]
        .as_array()
        .unwrap()
        .iter()
        .zip([8000.0, 16000.0, 12000.0, 4000.0])
    {
        near(got.as_f64().unwrap(), want, 500.0);
    }
    assert_eq!(
        source_bits,
        data.columns[0]
            .iter()
            .map(|v| v.to_bits())
            .collect::<Vec<_>>()
    );
    println!("CFSE parameters={p}; RMS={}", result["result"]["rms"]);
}

#[test]
fn watson_entry_reports_its_model_and_convergence_without_claiming_djf_truth() {
    let data = parse_fcs(include_bytes!("../../../fixtures/mock-dna.fcs"), "mock-dna").unwrap();
    let result = analyze(&data, None, truth()["dna"]["watson_request"].clone()).unwrap();
    assert!(result["result"]["converged"].is_boolean());
    assert!(result["result"]["rms"].as_f64().unwrap().is_finite());
    assert_eq!(
        result["result"]["curves"]["s"].as_array().unwrap().len(),
        128
    );
    assert!(!result["result"]["warnings"].as_array().unwrap().is_empty());
    println!(
        "Watson converged={}, iterations={}, RMS={}",
        result["result"]["converged"], result["result"]["iterations"], result["result"]["rms"]
    );
}

#[test]
fn analysis_checks_masks_shapes_ranges_and_excluded_events() {
    let mut data = parse_fcs(
        include_bytes!("../../../fixtures/mock-cfse.fcs"),
        "mock-cfse",
    )
    .unwrap();
    let histogram = json!({"kind":"histogram","channel":0,"bins":32,"min":0.0,"max":20000.0});
    let mask = (0..data.events()).map(|i| i < 100).collect::<Vec<_>>();
    let selected = analyze(&data, Some(&mask), histogram.clone()).unwrap();
    assert_eq!(selected["selected_events"], 100);
    assert_eq!(selected["included"], 100);
    assert!(analyze(&data, Some(&[]), histogram.clone()).is_err());
    data.columns[0][0] = f32::NAN;
    data.columns[0][1] = 0.0;
    data.columns[0][2] = -1.0;
    let cfse = analyze(&data, None, truth()["cfse"]["request"].clone()).unwrap();
    assert_eq!(cfse["excluded"], 3);
    let mut bad = truth()["cfse"]["request"].clone();
    bad["bins"] = json!(0);
    assert!(analyze(&data, None, bad).is_err());
    let mut bad = truth()["cfse"]["request"].clone();
    bad["ratio"] = json!(0.8);
    assert!(analyze(&data, None, bad).is_err());
    let mut bad = truth()["cfse"]["request"].clone();
    bad["generations"] = json!(16);
    assert!(analyze(&data, None, bad).is_err());
    let few = (0..data.events()).map(|i| i < 99).collect::<Vec<_>>();
    assert!(analyze(&data, Some(&few), truth()["cfse"]["request"].clone()).is_err());
    data.columns[1].push(1.0);
    assert!(analyze(&data, Some(&mask), histogram).is_err());
}
