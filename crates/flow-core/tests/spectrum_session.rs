use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

fn fixture() -> Session {
    let names = ["FSC-A", "D1-H", "D2-H", "D1-A", "D2-A"];
    let mut columns = vec![Vec::new(); names.len()];
    for i in 0..5120 {
        let v = (i % 128) as f32;
        columns[0].push(500. + v);
        columns[1].push(v);
        columns[2].push(127. - v);
        columns[3].push(10. + 2. * v);
        columns[4].push(3. * v);
    }
    let mut s = Session::default();
    s.add_dataset(Dataset {
        name: "Spectrum raw fixture".into(),
        channels: names
            .into_iter()
            .map(|name| Channel {
                name: name.into(),
                label: name.into(),
                range: 1024.,
            })
            .collect(),
        columns,
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    })
    .unwrap();
    s
}
fn settings(x: usize, y: usize) -> Value {
    json!({"x":x,"y":y,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100})
}
fn config() -> Value {
    json!({"detectors":["D2-H","D1-H"],"family":"height","mode":"original","y_transform":{"type":"linear"},"y_range":[0.,127.],"markers":null})
}
fn spectrum(s: &mut Session, config: Value, pop: Option<&str>) -> String {
    s.dispatch("create_plot",json!({"name":"Raw spectrum","kind":"spectrum","settings":settings(1,2),"spectrum":config,"population_gate_id":pop})).unwrap();
    s.active().unwrap().active_plot_id.clone().unwrap()
}
fn data(s: &mut Session, p: &str) -> Value {
    s.dispatch("plot_view", json!({"plot_id":p})).unwrap()["data"].clone()
}
fn bits(s: &Session) -> Vec<Vec<u32>> {
    s.active()
        .unwrap()
        .original
        .columns
        .iter()
        .map(|c| c.iter().map(|v| v.to_bits()).collect())
        .collect()
}
fn hist_gates(s: &mut Session) -> (String, String, String) {
    s.dispatch(
        "create_plot",
        json!({"kind":"histogram","settings":settings(1,2)}),
    )
    .unwrap();
    let hist = s.active().unwrap().active_plot_id.clone().unwrap();
    let mut ids = Vec::new();
    for (name, lo, hi) in [("Negative", 0., 31.), ("Positive", 64., 127.)] {
        s.dispatch(
            "add_gate",
            json!({"plot_id":hist,"name":name,"shape":{"type":"range","min":lo,"max":hi}}),
        )
        .unwrap();
        ids.push(s.active().unwrap().gates.last().unwrap().id.clone());
    }
    (hist, ids[0].clone(), ids[1].clone())
}
fn linked_config(negative: &str, positive: &str) -> Value {
    let mut c = config();
    c["markers"] =
        json!({"emission_detector":"D1-H","negative_gate_id":negative,"positive_gate_id":positive});
    c
}
fn marker<'a>(d: &'a Value, role: &str) -> &'a Value {
    d["spectrum"]["markers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["role"] == role)
        .unwrap()
}

#[test]
fn spectrum_counts_all_raw_events_in_explicit_order_despite_display_limit() {
    let mut s = fixture();
    let raw = bits(&s);
    let p = spectrum(&mut s, config(), None);
    let d = data(&mut s, &p);
    assert_eq!(d["available"], true);
    assert_eq!(d["population_total"], 5120);
    let sp = &d["spectrum"];
    assert_eq!(sp["detectors"], json!(["D2-H", "D1-H"]));
    assert_eq!(sp["included"], json!([5120, 5120]));
    assert_eq!(sp["excluded"], json!([0, 0]));
    assert_eq!(sp["y_edges"].as_array().unwrap().len(), 129);
    // Every integer 0..127 occurs forty times: native endpoint bins each get forty.
    for counts in sp["counts"].as_array().unwrap() {
        assert_eq!(*counts, json!(vec![40_u64; 128]));
    }
    assert_eq!(sp["color_indices"].as_array().unwrap().len(), 2);
    assert_eq!(bits(&s), raw);
}

#[test]
fn spectral_image_reads_original_even_when_working_compensation_replaces_detectors() {
    let mut s = fixture();
    let raw = bits(&s);
    let p = spectrum(&mut s, config(), None);
    let before = data(&mut s, &p)["spectrum"].clone();
    s.dispatch(
        "compensate",
        json!({"channels":[1,2],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"}),
    )
    .unwrap();
    assert_ne!(
        s.active().unwrap().data().columns[1],
        s.active().unwrap().original.columns[1]
    );
    let after = data(&mut s, &p)["spectrum"].clone();
    assert_eq!(after["counts"], before["counts"]);
    assert_eq!(after["color_indices"], before["color_indices"]);
    assert_eq!(bits(&s), raw);
}

#[test]
fn positive_population_still_shows_negative_marker_on_named_emission_column() {
    let mut s = fixture();
    let (_, neg, pos) = hist_gates(&mut s);
    let p = spectrum(&mut s, linked_config(&neg, &pos), Some(&pos));
    let d = data(&mut s, &p);
    assert_eq!(d["population_total"], 2560);
    assert_eq!(d["spectrum"]["included"], json!([2560, 2560]));
    for (role, id, range) in [
        ("negative", &neg, [0., 31.]),
        ("positive", &pos, [64., 127.]),
    ] {
        let m = marker(&d, role);
        assert_eq!(m["gate_id"], *id);
        assert_eq!(m["available"], true);
        assert_eq!(m["detector_index"], 1);
        assert_eq!(m["range"], json!(range));
    }
    // Independent counts under raw Positive D1-H >=64: D1 bins64..127, D2 bins0..63.
    for (column, positive_half) in [(0, false), (1, true)] {
        let expected: Vec<u64> = (0..128)
            .map(|bin| if (bin >= 64) == positive_half { 40 } else { 0 })
            .collect();
        assert_eq!(d["spectrum"]["counts"][column], json!(expected));
    }
    let mut c = linked_config(&neg, &pos);
    c["detectors"] = json!(["D1-H", "D2-H"]);
    s.dispatch("set_plot", json!({"plot_id":p,"spectrum":c}))
        .unwrap();
    let reordered = data(&mut s, &p);
    assert_eq!(marker(&reordered, "negative")["detector_index"], 0);
    assert_eq!(marker(&reordered, "negative")["range"], json!([0., 31.]));
}

#[test]
fn marker_edits_are_bidirectional_with_transform_conversion_and_atomic_history() {
    let mut s = fixture();
    let raw = bits(&s);
    let (_, neg, pos) = hist_gates(&mut s);
    let mut c = linked_config(&neg, &pos);
    c["y_transform"] = json!({"type":"asinh","cofactor":10.});
    let p = spectrum(&mut s, c, Some(&pos));
    s.dispatch(
        "set_spectrum_gate_range",
        json!({"plot_id":p,"gate_id":pos,"min":(80.25_f64/10.).asinh(),"max":(119.75_f64/10.).asinh()}),
    )
    .unwrap();
    let gate = s
        .active()
        .unwrap()
        .gates
        .iter()
        .find(|g| g.id == pos)
        .unwrap()
        .geometry()
        .unwrap();
    let shape = serde_json::to_value(&gate.shape).unwrap();
    assert!((shape["min"].as_f64().unwrap() - 80.25).abs() < 1e-10);
    assert!((shape["max"].as_f64().unwrap() - 119.75).abs() < 1e-10);
    let changed = data(&mut s, &p);
    assert_eq!(changed["population_total"], 1560);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(data(&mut s, &p)["population_total"], 2560);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(data(&mut s, &p)["population_total"], 1560);
    s.dispatch(
        "set_gate",
        json!({"id":neg,"shape":{"type":"range","min":10.,"max":20.}}),
    )
    .unwrap();
    let d = data(&mut s, &p);
    let range = &marker(&d, "negative")["range"];
    assert!((range[0].as_f64().unwrap() - 1_f64.asinh()).abs() < 1e-12);
    assert!((range[1].as_f64().unwrap() - 2_f64.asinh()).abs() < 1e-12);
    let saved = s.export_project().unwrap();
    let mut restored = Session::default();
    restored.import_project(&saved).unwrap();
    assert_eq!(data(&mut restored, &p)["spectrum"], d["spectrum"]);
    assert_eq!(bits(&restored), raw);
}

#[test]
fn invalid_catalog_family_markers_and_ranges_fail_without_workspace_changes() {
    let mut s = fixture();
    let (_, neg, pos) = hist_gates(&mut s);
    let p = spectrum(&mut s, linked_config(&neg, &pos), None);
    let before = s.export_project().unwrap();
    for mutation in [
        json!({"detectors":["D1-H","D1-H"]}),
        json!({"detectors":["missing"]}),
        json!({"family":"area"}),
        json!({"y_range":[127.,0.]}),
        json!({"markers":{"emission_detector":"D2-H","negative_gate_id":neg,"positive_gate_id":pos}}),
    ] {
        let mut cfg = linked_config(&neg, &pos);
        for (k, v) in mutation.as_object().unwrap() {
            cfg[k] = v.clone();
        }
        assert!(
            s.dispatch("set_plot", json!({"plot_id":p,"spectrum":cfg}))
                .is_err(),
            "accepted {mutation}"
        );
        assert_eq!(s.export_project().unwrap(), before);
    }
    for req in [
        json!({"plot_id":p,"gate_id":"missing","min":1.,"max":2.}),
        json!({"plot_id":p,"gate_id":pos,"min":20.,"max":10.}),
    ] {
        assert!(s.dispatch("set_spectrum_gate_range", req).is_err());
        assert_eq!(s.export_project().unwrap(), before);
    }
    let mut corrupt: Value = serde_json::from_str(&before).unwrap();
    let plots = corrupt["session"]["samples"][0]["plots"]
        .as_array_mut()
        .unwrap();
    plots.iter_mut().find(|plot| plot["id"] == p).unwrap()["spectrum"]["detectors"] =
        json!(["missing"]);
    assert!(s.import_project(&corrupt.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn deleting_spectrum_inspection_preserves_histogram_gates_and_undo_restores_links() {
    let mut s = fixture();
    let (hist, neg, pos) = hist_gates(&mut s);
    let p = spectrum(&mut s, linked_config(&neg, &pos), Some(&pos));
    let gates = s.active().unwrap().gates.clone();
    let raw = bits(&s);
    s.dispatch(
        "delete_plot",
        json!({"plot_id":p,"dependency_policy":"reset_populations"}),
    )
    .unwrap();
    assert_eq!(s.active().unwrap().gates, gates);
    assert!(s.active().unwrap().plots.iter().any(|plot| plot.id == hist));
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(marker(&data(&mut s, &p), "positive")["gate_id"], pos);
    assert_eq!(bits(&s), raw);
}

#[test]
fn default_spectrum_catalog_prefers_raw_height_and_excludes_scatter() {
    let mut s = fixture();
    s.dispatch(
        "create_plot",
        json!({"kind":"spectrum","settings":settings(0,1)}),
    )
    .unwrap();
    let p = s.active().unwrap().active_plot_id.clone().unwrap();
    let d = data(&mut s, &p);
    assert_eq!(d["spectrum"]["detectors"], json!(["D1-H", "D2-H"]));
    assert_eq!(d["spectrum"]["included"].as_array().unwrap().len(), 2);
}

#[test]
fn automatic_bounds_handle_large_and_near_zero_constants_without_partial_commit() {
    for value in [1e30_f32, -1e30_f32, 1e-30_f32, 0_f32] {
        let mut s = fixture();
        // Establish the raw dataset through the same validated import path as normal data.
        let mut raw = s.active().unwrap().original.clone();
        raw.columns[1].fill(value);
        raw.columns[2].fill(value);
        s = Session::default();
        s.add_dataset(raw).unwrap();
        let original = bits(&s);
        let original_plots = s.active().unwrap().plots.clone();
        let mut cfg = config();
        cfg["y_range"] = Value::Null;
        let p = spectrum(&mut s, cfg, None);
        let image = data(&mut s, &p);
        assert_eq!(image["available"], true, "constant {value}: {image}");
        let sp = &image["spectrum"];
        assert_eq!(sp["included"], json!([5120, 5120]));
        assert_eq!(sp["excluded"], json!([0, 0]));
        let edges = sp["y_edges"].as_array().unwrap();
        let lo = edges.first().unwrap().as_f64().unwrap();
        let hi = edges.last().unwrap().as_f64().unwrap();
        assert!(lo.is_finite() && hi.is_finite() && hi - lo >= 1e-7);
        assert!(lo < value as f64 && hi > value as f64);
        for column in sp["counts"].as_array().unwrap() {
            let counts: Vec<u64> = column
                .as_array()
                .unwrap()
                .iter()
                .map(|n| n.as_u64().unwrap())
                .collect();
            assert_eq!(counts.iter().sum::<u64>(), 5120);
            assert_eq!(counts.iter().filter(|&&n| n != 0).count(), 1);
        }
        assert_eq!(bits(&s), original);
        s.dispatch("undo_edit", json!({})).unwrap();
        assert_eq!(s.active().unwrap().plots, original_plots);
        s.dispatch("redo_edit", json!({})).unwrap();
        assert_eq!(data(&mut s, &p)["spectrum"], *sp);
        assert_eq!(bits(&s), original);
    }
}

#[test]
fn empty_population_keeps_spectrum_available_with_zero_counts_and_finite_bounds() {
    let mut s = fixture();
    let (_, neg, pos) = hist_gates(&mut s);
    s.dispatch(
        "set_gate",
        json!({"id":pos,"shape":{"type":"range","min":200.,"max":300.}}),
    )
    .unwrap();
    let mut cfg = linked_config(&neg, &pos);
    cfg["y_range"] = Value::Null;
    let p = spectrum(&mut s, cfg, Some(&pos));
    let image = data(&mut s, &p);
    assert_eq!(image["available"], true);
    assert_eq!(image["population_total"], 0);
    assert_eq!(image["spectrum"]["included"], json!([0, 0]));
    assert_eq!(image["spectrum"]["excluded"], json!([0, 0]));
    for column in image["spectrum"]["counts"].as_array().unwrap() {
        assert_eq!(*column, json!(vec![0_u64; 128]));
    }
    let edges = image["spectrum"]["y_edges"].as_array().unwrap();
    assert_eq!(edges.first().unwrap(), &json!(0.));
    assert_eq!(edges.last().unwrap(), &json!(1.));
    assert_eq!(marker(&image, "negative")["available"], true);
    assert_eq!(marker(&image, "positive")["available"], true);
}

#[test]
fn staircase_hidden_catalog_population_history_and_raw_compensation_invariance() {
    let mut s = fixture();
    let raw = bits(&s);
    let (_, _, pos) = hist_gates(&mut s);
    let mut c = config();
    c["y_range"] = Value::Null;
    c["detectors"] = json!(["D1-H"]);
    c["auto_range"] = json!("fluorescence_staircase");
    let p = spectrum(&mut s, c, Some(&pos));
    let d = data(&mut s, &p);
    // Positive D1 is64..127 but hidden D2 is0..63, setting shared minimum0.
    assert_eq!(d["spectrum"]["raw_y_bounds"], json!([0., 169.]));
    assert_eq!(d["spectrum"]["autoscale_channels"], json!(["D1-H", "D2-H"]));
    assert_eq!(d["spectrum"]["included"], json!([2560]));
    s.dispatch(
        "set_gate",
        json!({"id":pos,"shape":{"type":"range","min":80.,"max":95.}}),
    )
    .unwrap();
    assert_eq!(
        data(&mut s, &p)["spectrum"]["raw_y_bounds"],
        json!([21., 127.])
    );
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(data(&mut s, &p)["spectrum"], d["spectrum"]);
    // Display reads all raw detector values when population is unrestricted.
    s.dispatch(
        "set_plot_population",
        json!({"plot_id":p,"population_gate_id":null}),
    )
    .unwrap();
    let unfiltered = data(&mut s, &p)["spectrum"].clone();
    s.dispatch(
        "compensate",
        json!({"channels":[1,2],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"}),
    )
    .unwrap();
    assert_eq!(data(&mut s, &p)["spectrum"], unfiltered);
    assert_eq!(bits(&s), raw);
}
#[test]
fn legacy17_extent_and_schema18_stairs_roundtrip_and_invalid_import_are_atomic() {
    let mut s = fixture();
    let raw = bits(&s);
    let mut c = config();
    c["y_range"] = Value::Null;
    let p = spectrum(&mut s, c.clone(), None);
    let legacy = s.export_project().unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&legacy).unwrap()["version"],
        17
    );
    let old = data(&mut s, &p);
    assert_eq!(
        old["spectrum"]["autoscale"],
        "selected_catalog_full_population_extent"
    );
    let mut loaded = Session::default();
    loaded.import_project(&legacy).unwrap();
    assert_eq!(data(&mut loaded, &p)["spectrum"], old["spectrum"]);
    c["auto_range"] = json!("fluorescence_staircase");
    c["y_transform"] = json!({"type":"log10"});
    c["log_floor"] = json!(10.);
    s.dispatch("set_plot", json!({"plot_id":p,"spectrum":c}))
        .unwrap();
    let current = s.export_project().unwrap();
    let doc: Value = serde_json::from_str(&current).unwrap();
    assert_eq!(doc["version"], 18);
    assert_eq!(
        data(&mut s, &p)["spectrum"]["raw_y_bounds"],
        json!([10., 3162.2776601683795])
    );
    loaded.import_project(&current).unwrap();
    assert_eq!(
        data(&mut loaded, &p)["spectrum"],
        data(&mut s, &p)["spectrum"]
    );
    assert_eq!(bits(&loaded), raw);
    for version in [17, 16, 15] {
        let mut bad = doc.clone();
        bad["version"] = json!(version);
        assert!(loaded.import_project(&bad.to_string()).is_err());
        assert_eq!(loaded.export_project().unwrap(), current);
    }
    for mutation in [
        json!({"log_floor":0.}),
        json!({"log_floor":16777217.}),
        json!({"auto_range":"unknown"}),
        json!({"y_transform":{"type":"asinh","cofactor":10.}}),
    ] {
        let mut bad = doc.clone();
        let cfg = &mut bad["session"]["samples"][0]["plots"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|v| v["id"] == p)
            .unwrap()["spectrum"];
        for (k, v) in mutation.as_object().unwrap() {
            cfg[k] = v.clone();
        }
        assert!(loaded.import_project(&bad.to_string()).is_err());
        assert_eq!(loaded.export_project().unwrap(), current);
    }
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(data(&mut s, &p)["spectrum"], old["spectrum"]);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(
        data(&mut s, &p)["spectrum"],
        data(&mut loaded, &p)["spectrum"]
    );
}
#[test]
fn manual_range_overrides_staircase_and_allows_asinh_without_false_autoscale_metadata() {
    let mut s = fixture();
    let mut c = config();
    c["auto_range"] = json!("fluorescence_staircase");
    c["y_transform"] = json!({"type":"asinh","cofactor":10.});
    let p = spectrum(&mut s, c.clone(), None);
    let d = data(&mut s, &p);
    assert_eq!(d["available"], true);
    assert_eq!(d["spectrum"]["autoscale"], "manual_raw_range");
    assert_eq!(d["spectrum"]["autoscale_channels"], json!([]));
    assert_eq!(d["spectrum"]["raw_y_bounds"], json!([0., 127.]));
    let before = s.export_project().unwrap();
    c["y_range"] = Value::Null;
    assert!(s
        .dispatch("set_plot", json!({"plot_id":p,"spectrum":c}))
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn source_grid19_preserves_legacy_views_and_marker_edits_use_continuous_raw_units() {
    let mut s = fixture();
    let raw = bits(&s);
    let (_, neg, pos) = hist_gates(&mut s);
    let mut c = linked_config(&neg, &pos);
    c["y_transform"] = json!({"type":"logicle","t":1000.,"w":0.,"m":3.,"a":1.});
    let p = spectrum(&mut s, c.clone(), Some(&pos));
    let legacy = s.export_project().unwrap();
    let old = data(&mut s, &p);
    assert_eq!(
        serde_json::from_str::<Value>(&legacy).unwrap()["version"],
        17
    );
    c["display_policy"] = json!("source_grid_f32_v1");
    s.dispatch("set_plot", json!({"plot_id":p,"spectrum":c}))
        .unwrap();
    let grid = data(&mut s, &p);
    assert_eq!(grid["spectrum"]["coordinate_space"], "source_decades");
    assert_eq!(grid["spectrum"]["display_policy"], "source_grid_f32_v1");
    let expected = (((64_f64 * ((3_f64 * std::f64::consts::LN_10).sinh()) / 1000.).asinh()
        / std::f64::consts::LN_10) as f32) as f64;
    assert_eq!(marker(&grid, "positive")["range"][0], json!(expected));
    let saved = s.export_project().unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&saved).unwrap()["version"],
        19
    );
    let mut restored = Session::default();
    restored.import_project(&saved).unwrap();
    assert_eq!(data(&mut restored, &p)["spectrum"], grid["spectrum"]);
    let mut downgraded: Value = serde_json::from_str(&saved).unwrap();
    downgraded["version"] = json!(18);
    assert!(restored.import_project(&downgraded.to_string()).is_err());
    assert_eq!(restored.export_project().unwrap(), saved);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(data(&mut s, &p)["spectrum"], old["spectrum"]);
    s.dispatch("redo_edit", json!({})).unwrap();
    // Display event grid must never quantize a marker edit to a heatmap row.
    let to_source = |v: f64| {
        (v * (3_f64 * std::f64::consts::LN_10).sinh() / 1000.).asinh() / std::f64::consts::LN_10
    };
    let low = to_source(80.25);
    let high = to_source(119.75);
    s.dispatch(
        "set_spectrum_gate_range",
        json!({"plot_id":p,"gate_id":pos,"min":low,"max":high}),
    )
    .unwrap();
    let shape = serde_json::to_value(
        &s.active()
            .unwrap()
            .gates
            .iter()
            .find(|g| g.id == pos)
            .unwrap()
            .geometry()
            .unwrap()
            .shape,
    )
    .unwrap();
    let expected_raw = |x: f64| {
        (1000. * ((x as f32 as f64) * std::f64::consts::LN_10).sinh()
            / (3_f64 * std::f64::consts::LN_10).sinh()) as f32 as f64
    };
    assert_eq!(shape["min"], json!(expected_raw(low)));
    assert_eq!(shape["max"], json!(expected_raw(high)));
    assert_eq!(data(&mut s, &p)["population_total"], 1560);
    assert_eq!(bits(&s), raw);
    let before = s.export_project().unwrap();
    // Distinct source coordinates collapse to the same float32 chart coordinate.
    assert!(s
        .dispatch(
            "set_spectrum_gate_range",
            json!({"plot_id":p,"gate_id":pos,"min":1.,"max":1.+1e-10})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
}
#[test]
fn invalid_manual_grid_is_atomic_and_unrepresentable_automatic_grid_is_unavailable() {
    let mut s = fixture();
    let p = spectrum(&mut s, config(), None);
    let before = s.export_project().unwrap();
    let mut c = config();
    c["display_policy"] = json!("source_grid_f32_v1");
    c["y_range"] = json!([100000000., 100000001.]);
    assert!(s
        .dispatch("set_plot", json!({"plot_id":p,"spectrum":c}))
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    c["y_range"] = json!([0., 127.]);
    c["y_transform"] = json!({"type":"asinh","cofactor":10.});
    assert!(s
        .dispatch("set_plot", json!({"plot_id":p,"spectrum":c}))
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    // Raw float32 data may be valid while a chosen Logicle table cannot represent its expanded support.
    c["y_range"] = Value::Null;
    c["auto_range"] = json!("full_extent");
    c["y_transform"] = json!({"type":"logicle","t":1e-38,"w":0.,"m":3.,"a":0.});
    let mut raw = s.active().unwrap().original.clone();
    raw.columns[1].fill(f32::MAX);
    raw.columns[2].fill(f32::MAX);
    let mut extreme = Session::default();
    extreme.add_dataset(raw).unwrap();
    let id = spectrum(&mut extreme, c, None);
    let image = data(&mut extreme, &id);
    assert_eq!(image["available"], false);
    assert!(image["unavailable_reason"]
        .as_str()
        .unwrap()
        .contains("Spectrum"));
    // The workspace remains saveable/undoable rather than committing a render exception.
    assert!(extreme.export_project().is_ok());
    extreme.dispatch("undo_edit", json!({})).unwrap();
}
#[test]
fn source_grid_exclusion_diagnostics_partition_every_selected_event() {
    let mut s = fixture();
    let mut raw = s.active().unwrap().original.clone();
    raw.columns[1][0] = f32::NAN;
    raw.columns[1][1] = f32::INFINITY;
    raw.columns[1][2] = -10000.;
    raw.columns[1][3] = 0.;
    s = Session::default();
    s.add_dataset(raw).unwrap();
    let bits_before = bits(&s);
    let mut c = config();
    c["display_policy"] = json!("source_grid_f32_v1");
    c["y_transform"] = json!({"type":"logicle","t":1000.,"w":0.,"m":3.,"a":0.});
    c["y_range"] = json!([10., 127.]);
    c["detectors"] = json!(["D1-H", "D2-H"]);
    let p = spectrum(&mut s, c, None);
    let d = data(&mut s, &p);
    let sp = &d["spectrum"];
    assert_eq!(sp["display_exclusions"][0]["nonfinite_input"], 2);
    assert!(
        sp["display_exclusions"][0]["outside_grid"]
            .as_u64()
            .unwrap()
            > 0
    );
    assert!(
        sp["display_exclusions"][0]["outside_density"]
            .as_u64()
            .unwrap()
            > 0
    );
    for i in 0..2 {
        let excluded: u64 = sp["display_exclusions"][i]
            .as_object()
            .unwrap()
            .values()
            .map(|n| n.as_u64().unwrap())
            .sum();
        assert_eq!(excluded, sp["excluded"][i].as_u64().unwrap());
        assert_eq!(excluded + sp["included"][i].as_u64().unwrap(), 5120);
    }
    assert_eq!(bits(&s), bits_before);
}

#[test]
fn single_spectrum_endpoint_drag_preserves_the_untouched_gate_endpoint_exactly() {
    for policy in ["continuous_f64_v1", "source_grid_f32_v1"] {
        let mut s = fixture();
        let (_, neg, pos) = hist_gates(&mut s);
        let mut c = linked_config(&neg, &pos);
        c["display_policy"] = json!(policy);
        c["y_transform"] = json!({"type":"logicle","t":1000.,"w":0.,"m":3.,"a":1.});
        let p = spectrum(&mut s, c, Some(&pos));
        let shape = |s: &Session| {
            serde_json::to_value(
                &s.active()
                    .unwrap()
                    .gates
                    .iter()
                    .find(|g| g.id == pos)
                    .unwrap()
                    .geometry()
                    .unwrap()
                    .shape,
            )
            .unwrap()
        };
        let original = shape(&s);
        let display = data(&mut s, &p);
        let range = &marker(&display, "positive")["range"];
        s.dispatch(
            "set_spectrum_gate_range",
            json!({"plot_id":p,"gate_id":pos,"min":range[0].as_f64().unwrap()+0.03,"max":range[1]}),
        )
        .unwrap();
        let changed = shape(&s);
        assert_ne!(changed["min"], original["min"]);
        assert_eq!(changed["max"], original["max"]);
        let display = data(&mut s, &p);
        let range = &marker(&display, "positive")["range"];
        s.dispatch(
            "set_spectrum_gate_range",
            json!({"plot_id":p,"gate_id":pos,"min":range[0],"max":range[1].as_f64().unwrap()-0.02}),
        )
        .unwrap();
        assert_eq!(shape(&s)["min"], changed["min"]);
        assert_ne!(shape(&s)["max"], changed["max"]);
        s.dispatch("undo_edit", json!({})).unwrap();
        assert_eq!(shape(&s), changed);
        s.dispatch("undo_edit", json!({})).unwrap();
        assert_eq!(shape(&s), original);
    }
}
