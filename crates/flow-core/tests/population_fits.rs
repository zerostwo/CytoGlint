use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

fn generated(log: bool) -> Vec<f32> {
    let mut values = vec![];
    for i in 0..256 {
        let x = (i as f64 + 0.5) / 256.;
        let f = |m: f64, s: f64| (-0.5 * ((x - m) / s).powi(2)).exp();
        let (intensity, tally) = if log {
            (
                10_f64.powf(1. + 4. * x),
                340. * f(0.75, 0.012)
                    + 540. * f(0.67474, 0.012)
                    + 170. * f(0.59949, 0.012)
                    + 80. * f(0.52423, 0.012),
            )
        } else {
            (
                300. * x,
                600. * f(1. / 3., 0.02)
                    + 210. * f(2. / 3., 0.025)
                    + if (1. / 3. ..=2. / 3.).contains(&x) {
                        25.
                    } else {
                        0.
                    },
            )
        };
        values.extend(std::iter::repeat_n(
            intensity as f32,
            tally.round() as usize,
        ));
    }
    values
}

fn dataset(values: Vec<f32>) -> Dataset {
    let channels = ["A", "B"]
        .iter()
        .map(|&name| Channel {
            name: name.into(),
            label: name.into(),
            range: 100000.,
        })
        .collect();
    let flags = (0..values.len()).map(|i| (i % 2) as f32).collect();
    Dataset {
        channels,
        columns: vec![values, flags],
        metadata: Default::default(),
        name: "Test".into(),
        unavailable_channels: Default::default(),
    }
}
fn fixture(log: bool) -> (Session, Value) {
    let mut s = Session::default();
    s.add_dataset(dataset(generated(log))).unwrap();
    let q = json!({"sample_id":s.active_id,"gate_id":null,"channel":0});
    (s, q)
}
fn fit(s: &mut Session, q: &Value, custom: Value) -> Value {
    let mut q = q.clone();
    q.as_object_mut()
        .unwrap()
        .extend(custom.as_object().unwrap().clone());
    s.dispatch("analyze_population", q).unwrap()
}
fn near(v: &Value, expected: f64, tolerance: f64) {
    let n = v.as_f64().unwrap();
    assert!(
        (n - expected).abs() <= tolerance,
        "expected {expected}, got {n}"
    );
}
fn success(v: &Value) {
    assert_eq!(
        v["status"], "ok",
        "initial {}, warnings {}, iterations {}",
        v["initial"], v["result"]["warnings"], v["result"]["iterations"]
    );
    assert_eq!(v["result"]["converged"], true);
    let metric = &v["metrics"];
    let result = &v["result"];
    let predicted = if v["kind"] == "proliferation" {
        &result["predicted_counts"]
    } else {
        &result["curves"]["total"]
    };
    let counts = v["counts"].as_array().unwrap();
    let mut squared = 0.;
    let mut weighted = 0.;
    for (i, count) in counts.iter().enumerate() {
        let diff = predicted[i].as_f64().unwrap() - count.as_f64().unwrap();
        squared += diff * diff;
        weighted += diff * diff / count.as_f64().unwrap().max(1.);
    }
    near(&metric["rms"], (squared / counts.len() as f64).sqrt(), 1e-9);
    near(
        &metric["reduced_chi_square"],
        weighted / result["degrees_of_freedom"].as_f64().unwrap(),
        1e-9,
    );
}

#[test]
fn automatic_cycle_finds_two_modes_and_all_djf_shapes() {
    let (mut s, q) = fixture(false);
    for options in [
        json!({"kind":"watson"}),
        json!({"kind":"djf"}),
        json!({"kind":"djf","s_shape":"trapezoid"}),
        json!({"kind":"djf","s_shape":"polynomial"}),
    ] {
        let v = fit(&mut s, &q, options);
        success(&v);
        let m = &v["metrics"];
        near(&m["g1_mean"], 100., 3.);
        near(&m["g2_mean"], 200., 4.);
        near(
            &m["freq_s"],
            100. - m["freq_g1"].as_f64().unwrap() - m["freq_g2"].as_f64().unwrap(),
            1e-9,
        );
        for i in 0..128 {
            let curves = &v["result"]["curves"];
            near(
                &curves["total"][i],
                ["g1", "s", "g2"]
                    .iter()
                    .map(|name| curves[name][i].as_f64().unwrap())
                    .sum(),
                1e-9,
            );
        }
    }
}
#[test]
fn cycle_locks_both_means_and_cvs_or_fits_a_coupled_mean_ratio() {
    let (mut s, q) = fixture(false);
    for kind in ["watson", "djf"] {
        let v = fit(
            &mut s,
            &q,
            json!({"kind":kind,"g1_mean":98.,"g2_mean":201.,"g1_cv":7.,"g2_cv":4.,"fixed":["g1_mean","g2_mean","g1_cv","g2_cv"]}),
        );
        success(&v);
        for (name, n) in [
            ("g1_mean", 98.),
            ("g2_mean", 201.),
            ("g1_cv", 7.),
            ("g2_cv", 4.),
        ] {
            near(&v["metrics"][name], n, 1e-10);
        }
        let v = fit(
            &mut s,
            &q,
            json!({"kind":kind,"g1_mean":97.,"g2_g1_ratio":2.01,"g1_cv":6.2,"fixed":["g2_g1_ratio","g1_cv"]}),
        );
        success(&v);
        near(&v["metrics"]["g2_g1_ratio"], 2.01, 1e-10);
        near(&v["metrics"]["g1_cv"], 6.2, 1e-10);
        assert!((v["metrics"]["g1_mean"].as_f64().unwrap() - 97.).abs() > 0.1);
    }
}
#[test]
fn generation_peaks_float_or_share_spacing_with_fixed_parent_and_sd() {
    let (mut s, q) = fixture(true);
    for model in ["standard", "floating"] {
        let v = fit(&mut s, &q, json!({"kind":"proliferation","model":model}));
        success(&v);
        let m = &v["metrics"];
        assert_eq!(m["generations"], 4);
        near(&m["parent_mean"], 4., 0.02);
        near(&m["mean_g0"], 10000., 300.);
        near(&m["ratio"], 0.5, 0.02);
        near(&m["sigma"], 0.048, 0.005);
        near(
            &m["frequency_divided"],
            100. * v["result"]["indices"]["frequency_divided"]
                .as_f64()
                .unwrap(),
            1e-8,
        );
        near(
            &m["freq_g0"],
            100. - (1..4)
                .map(|i| m[format!("freq_g{i}")].as_f64().unwrap())
                .sum::<f64>(),
            1e-8,
        );
        let v = fit(
            &mut s,
            &q,
            json!({"kind":"proliferation","model":model,"generations":4,"sigma":0.05,"parent_mean":4.004,"fixed":["parent_mean","sigma"]}),
        );
        success(&v);
        near(&v["metrics"]["parent_mean"], 4.004, 1e-9);
        near(&v["metrics"]["sigma"], 0.05, 1e-9);
    }
    let v = fit(
        &mut s,
        &q,
        json!({"kind":"proliferation","ratio":0.498,"fixed":["ratio"]}),
    );
    success(&v);
    near(&v["metrics"]["ratio"], 0.498, 1e-9);
}

#[test]
fn inactive_population_and_log_preview_respect_scope_and_leave_work_and_history_intact() {
    let (mut s, mut q) = fixture(false);
    let pid = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":pid,"kind":"histogram","settings":{"x":1,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    s.dispatch("add_gate",json!({"plot_id":pid,"name":"Every second row","shape":{"type":"range","min":0.5,"max":1.5}})).unwrap();
    q["gate_id"] = json!(s.active().unwrap().gates[0].id);
    let count = s.active().unwrap().data().events() / 2;
    let full = s.active().unwrap().data().events();
    let old = s
        .dispatch(
            "analyze",
            json!({"kind":"histogram","channel":0,"min":0.,"max":300.,"bins":64}),
        )
        .unwrap();
    s.add_dataset(dataset(generated(true))).unwrap();
    let snapshot = s.export_project().unwrap();
    let before = s.view().unwrap();
    let seq = s.edit_sequence;
    let result = fit(&mut s, &q, json!({"kind":"watson"}));
    success(&result);
    assert_eq!(result["selected_events"], count);
    assert_eq!(result["included"], count);
    assert_eq!(result["sample_id"], q["sample_id"]);
    assert_eq!(result["gate_id"], q["gate_id"]);
    assert_eq!(result["channel_name"], "A");
    let preview = fit(
        &mut s,
        &q,
        json!({"kind":"histogram","min":0.,"max":300.,"bins":64}),
    );
    for key in [
        "counts",
        "included",
        "excluded",
        "selected_events",
        "x",
        "bin_width",
    ] {
        assert_eq!(preview[key], old[key]);
    }
    let all = fit(
        &mut s,
        &q,
        json!({"gate_id":null,"kind":"histogram","log10":true,"channel":1}),
    );
    assert_eq!(all["coordinate_space"], "log10_intensity");
    assert_eq!(all["included"], count);
    assert_eq!(all["excluded"], full - count);
    assert_eq!(all["selected_events"], full);
    assert_eq!(s.export_project().unwrap(), snapshot);
    assert_eq!(s.view().unwrap(), before);
    assert_eq!(s.edit_sequence, seq);
}

#[test]
fn iteration_failure_retains_diagnostics_but_withholds_reported_metrics() {
    for kind in ["watson", "djf", "proliferation"] {
        let (mut s, q) = fixture(kind == "proliferation");
        let snapshot = s.export_project().unwrap();
        let v = fit(&mut s, &q, json!({"kind":kind,"max_iterations":1}));
        assert_eq!(v["status"], "not_converged");
        assert_eq!(v["result"]["converged"], false);
        assert_eq!(v["metrics"], json!({}));
        assert!(!v["result"]["warnings"].as_array().unwrap().is_empty());
        assert_eq!(s.export_project().unwrap(), snapshot);
    }
}

#[test]
fn invalid_requests_never_default_to_the_active_scope_or_accept_conflicting_values() {
    let (mut s, q) = fixture(false);
    let before = s.view().unwrap();
    let snapshot = s.export_project().unwrap();
    for invalid in [
        json!({"sample_id":"bad"}),
        json!({"gate_id":"bad"}),
        json!({"channel":2}),
        json!({"bins":513}),
        json!({"bins":15}),
        json!({"min":2.,"max":1.}),
        json!({"min":800.,"max":810.}),
        json!({"fixed":["g1_mean"]}),
        json!({"fixed":["g1_mean","g1_mean"],"g1_mean":99.}),
        json!({"fixed":["g1_mean","g2_mean","g2_g1_ratio"],"g1_mean":100.,"g2_mean":200.,"g2_g1_ratio":1.7}),
        json!({"g1_cv":0.}),
        json!({"g2_g1_ratio":1.}),
        json!({"g1_mean":210.,"g2_mean":100.}),
        json!({"s_shape":"synchronous"}),
        json!({"kind":"watson","s_shape":"trapezoid"}),
        json!({"kind":"proliferation","model":"floating","ratio":0.5}),
        json!({"kind":"proliferation","generations":17}),
        json!({"kind":"proliferation","ratio":0.56}),
        json!({"kind":"proliferation","parent_mean":-100.}),
        json!({"kind":"proliferation","sigma":0.}),
        json!({"unknown":true}),
        json!({"max_iterations":0}),
    ] {
        let mut input = q.clone();
        input["kind"] = json!("djf");
        input
            .as_object_mut()
            .unwrap()
            .extend(invalid.as_object().unwrap().clone());
        assert!(
            s.dispatch("analyze_population", input).is_err(),
            "{invalid}"
        );
    }
    assert!(s
        .dispatch(
            "analyze_population",
            json!({"sample_id":s.active_id,"kind":"histogram","channel":0})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), snapshot);
    assert_eq!(s.view().unwrap(), before);
}

#[test]
fn one_generation_has_no_divided_precursors_or_identifiable_ratio() {
    let (mut s, q) = fixture(true);
    let v = fit(
        &mut s,
        &q,
        json!({"kind":"proliferation","min":3.86,"max":4.2,"generations":1,"parent_mean":4.,"sigma":0.05,"fixed":["sigma","parent_mean"]}),
    );
    success(&v);
    let m = &v["metrics"];
    near(&m["frequency_divided"], 0., 0.);
    near(&m["freq_g0"], 100., 1e-10);
    for key in ["proliferation_index", "replication_index", "ratio"] {
        assert!(m[key].is_null());
    }
    assert_eq!(v["result"]["degrees_of_freedom"], 127);
}

#[test]
fn unavailable_channel_or_tiny_population_does_not_receive_a_fit() {
    let mut s = Session::default();
    s.add_dataset(dataset((1..68).map(|x| x as f32).collect()))
        .unwrap();
    let q = json!({"sample_id":s.active_id,"gate_id":null,"kind":"djf","channel":0});
    assert!(s.dispatch("analyze_population", q.clone()).is_err());
    let mut working = s.samples[0].data().clone();
    working.columns[0].clear();
    working
        .unavailable_channels
        .insert(0, "Unavailable in this model".into());
    s.samples[0].working = Some(working);
    assert!(s.dispatch("analyze_population", q).is_err());
}

// Independent, centre-sampled synthetic peaks with a non-central synchronous
// cohort. In particular, the extra Gaussian does not peak at the midpoint.
fn synchronous_samples(centre: f64, width: f64) -> (Session, Value) {
    let mut values = vec![];
    for i in 0..256 {
        let x = i as f64 + 0.5;
        let bell = |m: f64, s: f64| (-0.5 * ((x - m) / s).powi(2)).exp();
        let count = 730. * bell(80., 4.)
            + 280. * bell(160., 6.)
            + 300. * bell(centre, width)
            + if (80. ..=160.).contains(&x) { 30. } else { 0. };
        values.extend(std::iter::repeat_n(x as f32, count.round() as usize));
    }
    let mut s = Session::default();
    s.add_dataset(dataset(values)).unwrap();
    let q = json!({"sample_id":s.active_id,"gate_id":null,"channel":0,"kind":"djf","bins":256,
        "min":0.,"max":256.});
    (s, q)
}

#[test]
fn synchronous_djf_fits_an_additive_peak_without_double_counting_s() {
    for shape in ["rectangle", "trapezoid", "polynomial"] {
        for (centre, width) in [(109., 4.5), (133., 6.)] {
            let (mut session, mut q) = synchronous_samples(centre, width);
            q["s_shape"] = json!(shape);
            let original = fit(&mut session, &q, json!({}));
            let disabled = fit(&mut session, &q, json!({"synchronous_s":false}));
            assert_eq!(original, disabled);
            assert!(original["metrics"].get("freq_sync_s").is_none());
            assert!(original["result"].get("sync_s_curve").is_none());
            let enabled = fit(&mut session, &q, json!({"synchronous_s":true}));
            success(&enabled);
            let m = &enabled["metrics"];
            let result = &enabled["result"];
            assert_eq!(result["synchronous_s"], true);
            near(&m["sync_s_mean"], centre, 1.);
            near(&m["sync_s_sd"], width, 1.);
            near(&m["g1_mean"], 80., 1.);
            near(&m["g2_mean"], 160., 1.);
            assert!(
                result["rms"].as_f64().unwrap()
                    < original["result"]["rms"].as_f64().unwrap() * 0.25
            );
            assert_eq!(
                result["degrees_of_freedom"].as_i64().unwrap() + 3,
                original["result"]["degrees_of_freedom"].as_i64().unwrap()
            );
            let mut all = 0.;
            let mut extra = 0.;
            for i in 0..256 {
                let y = |k: &str| result["curves"][k][i].as_f64().unwrap();
                let sync = result["sync_s_curve"][i].as_f64().unwrap();
                assert!(sync >= 0. && sync <= y("s") + 1e-9);
                near(
                    &result["predicted_counts"][i],
                    y("g1") + y("g2") + y("s"),
                    1e-9,
                );
                all += y("total");
                extra += sync;
            }
            near(&m["freq_sync_s"], extra / all * 100., 1e-9);
            near(
                &m["freq_s"],
                100. - m["freq_g1"].as_f64().unwrap() - m["freq_g2"].as_f64().unwrap(),
                1e-9,
            );
            assert!(m["freq_sync_s"].as_f64().unwrap() < m["freq_s"].as_f64().unwrap());
        }
    }
}

#[test]
fn in_range_tail_metrics_count_original_gated_rows_and_exclude_equal_values() {
    let mut rows = generated(false);
    rows.extend([
        -1., -1., 0., 0., 89.9, 89.9, 90., 90., 90.1, 90.1, 209.9, 209.9, 210., 210., 210.1, 210.1,
        300., 300., 301., 301.,
    ]);
    let gated: Vec<_> = rows
        .iter()
        .skip(1)
        .step_by(2)
        .filter(|v| (0.0..=300.).contains(*v))
        .copied()
        .collect();
    let mut s = Session::default();
    s.add_dataset(dataset(rows)).unwrap();
    let pid = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":pid,"kind":"histogram","settings":{"x":1,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":pid,"name":"Odd rows","shape":{"type":"range","min":0.5,"max":1.5}}),
    )
    .unwrap();
    let q = json!({"sample_id":s.active_id,"gate_id":s.active().unwrap().gates[0].id,"channel":0,
        "min":0.,"max":300.,"g1_mean":100.,"g2_mean":200.,"g1_cv":5.,"g2_cv":2.5,"fixed":["g1_mean","g2_mean","g1_cv","g2_cv"]});
    for kind in ["djf", "watson"] {
        for bins in [64, 128] {
            let fit = fit(&mut s, &q, json!({"kind":kind,"bins":bins}));
            success(&fit);
            let sub = gated.iter().filter(|v| **v < 90.).count();
            let above = gated.iter().filter(|v| **v > 210.).count();
            assert_eq!(fit["included"], gated.len());
            assert_eq!(fit["excluded"], 2);
            assert_eq!(fit["result"]["tail_sd"], 2.);
            for (name, count, bound) in [("sub_g1", sub, 90.), ("super_g2", above, 210.)] {
                near(&fit["metrics"][format!("{name}_limit")], bound, 0.);
                assert_eq!(fit["result"][format!("{name}_count")], count);
                near(
                    &fit["metrics"][format!("freq_{name}")],
                    100. * count as f64 / gated.len() as f64,
                    1e-10,
                );
            }
        }
        let clipped = fit(
            &mut s,
            &q,
            json!({"kind":kind,"min":85.,"max":219.,"tail_sd":3.,"bins":64}),
        );
        success(&clipped);
        near(&clipped["metrics"]["sub_g1_limit"], 85., 0.);
        near(&clipped["metrics"]["super_g2_limit"], 215., 0.);
        assert!(clipped["result"]["sub_g1_count"].is_null());
        assert!(clipped["metrics"]["freq_sub_g1"].is_null());
        assert!(clipped["result"]["super_g2_count"].is_number());
        let clipped = fit(
            &mut s,
            &q,
            json!({"kind":kind,"min":80.,"max":213.,"tail_sd":3.,"bins":64}),
        );
        success(&clipped);
        assert!(clipped["metrics"]["freq_sub_g1"].is_number());
        assert!(clipped["metrics"]["freq_super_g2"].is_null());
        assert!(clipped["result"]["super_g2_count"].is_null());
    }
}

#[test]
fn peak_limits_bound_free_and_ratio_derived_means() {
    let (mut s, q) = fixture(false);
    for kind in ["watson", "djf"] {
        let individual = fit(
            &mut s,
            &q,
            json!({"kind":kind,"g1_min":102.,"g1_max":105.,"g2_min":195.,"g2_max":198.}),
        );
        success(&individual);
        near(&individual["metrics"]["g1_mean"], 102., 1e-5);
        near(&individual["metrics"]["g2_mean"], 198., 1e-5);
        let ratio = fit(
            &mut s,
            &q,
            json!({"kind":kind,"g2_g1_ratio":2.,"fixed":["g2_g1_ratio"],"g2_min":204.}),
        );
        success(&ratio);
        near(&ratio["metrics"]["g1_mean"], 102., 1e-6);
        near(&ratio["metrics"]["g2_mean"], 204., 1e-6);
        let locked = fit(
            &mut s,
            &q,
            json!({"kind":kind,"g2_mean":202.,"g2_g1_ratio":2.,"fixed":["g2_mean","g2_g1_ratio"],"g1_min":100.,"g1_max":101.}),
        );
        success(&locked);
        near(&locked["metrics"]["g1_mean"], 101., 0.);
        near(&locked["metrics"]["g2_mean"], 202., 0.);
    }
}

#[test]
fn unsupported_or_conflicting_cycle_settings_are_rejected_and_failed_fit_has_no_tail_statistics() {
    let (mut s, q) = synchronous_samples(121., 4.5);
    for invalid in [
        json!({"kind":"watson","synchronous_s":false}),
        json!({"kind":"histogram","g2_min":4.}),
        json!({"kind":"proliferation","tail_sd":2.}),
        json!({"tail_sd":0.9}),
        json!({"tail_sd":6.01}),
        json!({"g1_min":80.,"g1_max":80.}),
        json!({"g2_max":257.}),
        json!({"g1_min":-1.}),
        json!({"g2_max":70.,"g1_min":71.}),
        json!({"g1_mean":80.,"g1_max":79.}),
        json!({"g2_g1_ratio":2.,"g1_min":90.,"g2_max":170.,"fixed":["g2_g1_ratio"]}),
        json!({"g2_g1_ratio":2.,"g2_mean":160.,"g1_min":81.,"fixed":["g2_g1_ratio","g2_mean"]}),
        json!({"g2_g1_ratio":2.,"g1_mean":80.,"g2_max":159.,"fixed":["g2_g1_ratio","g1_mean"]}),
        json!({"g1_mean":80.,"g2_mean":82.,"synchronous_s":true}),
    ] {
        let mut request = q.clone();
        request
            .as_object_mut()
            .unwrap()
            .extend(invalid.as_object().unwrap().clone());
        assert!(
            s.dispatch("analyze_population", request).is_err(),
            "{invalid}"
        );
    }
    let v = fit(&mut s, &q, json!({"synchronous_s":true,"max_iterations":1}));
    assert_eq!(v["status"], "not_converged");
    assert_eq!(v["metrics"], json!({}));
    assert!(v["result"]["sub_g1_count"].is_null() && v["result"]["super_g2_count"].is_null());
}
