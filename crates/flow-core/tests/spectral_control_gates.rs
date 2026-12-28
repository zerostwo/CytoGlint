use flow_core::{
    model::{Channel, Dataset},
    plots::gate_masks,
    session::Session,
};
use serde_json::{json, Value};

fn fixture(scatter: bool, n: usize) -> Session {
    let mut names = vec!["FL1-A", "FL1-H", "FL2-A"];
    if scatter {
        names.extend(["FSC-A", "SSC-A"]);
    }
    let mut columns = vec![Vec::new(); names.len()];
    for i in 0..n {
        let z = ((i * 7919 % 104729) as f32 / 104729. - 0.5) * 2.;
        let q = ((i * 19417 % 104723) as f32 / 104723. - 0.5) * 2.;
        columns[0].push(if i % 2 == 0 {
            10000. + z * 1000.
        } else {
            100. + z * 30.
        });
        // Opposite H ordering makes an accidental suffix substitution observable.
        columns[1].push(if i % 2 == 0 {
            50. + z * 10.
        } else {
            5000. + z * 500.
        });
        columns[2].push(500. + q * 100.);
        if scatter {
            columns[3].push(1000. + z * 200.);
            columns[4].push(600. + q * 120.);
        }
    }
    let mut s = Session::default();
    s.add_dataset(Dataset {
        name: "Spectral control".into(),
        channels: names
            .into_iter()
            .map(|n| Channel {
                name: n.into(),
                label: n.into(),
                range: 100000.,
            })
            .collect(),
        columns,
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    })
    .unwrap();
    s
}
fn stain(s: &Session) -> Value {
    json!({"sample_id":s.active_id,"purpose":"spectral_stain","source_parameter":"FL1-A","mode":"height","spectral_profile":{"kind":"generic"}})
}
fn unstained(s: &Session) -> Value {
    json!({"sample_id":s.active_id,"purpose":"spectral_unstained","mode":"area"})
}
fn bits(s: &Session) -> Vec<Vec<u32>> {
    s.active()
        .unwrap()
        .original
        .columns
        .iter()
        .map(|c| c.iter().map(|x| x.to_bits()).collect())
        .collect()
}

#[test]
fn stain_uses_exact_raw_parameter_and_disjoint_event_populations() {
    let mut s = fixture(false, 20000);
    let raw = bits(&s);
    let request = stain(&s);
    let before = s.export_project().unwrap();
    let p = s
        .dispatch("propose_control_gates", request.clone())
        .unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(p["resolved_source"], "FL1-A");
    assert_eq!(p["stain"]["status"], "fitted", "{p}");
    let neg = p["stain"]["negative"].as_array().unwrap();
    let pos = p["stain"]["positive"].as_array().unwrap();
    assert!(
        neg[1].as_f64().unwrap() < pos[0].as_f64().unwrap(),
        "spectral ranges must preserve their gap: {p}"
    );
    s.dispatch("apply_control_gates", request).unwrap();
    let sample = s.active().unwrap();
    let group = &sample.control_gate_groups[0];
    let masks = gate_masks(sample.data(), &sample.gates).unwrap();
    for (id, bounds, positive) in [
        (group.negative_gate_id.as_ref().unwrap(), neg, false),
        (group.positive_gate_id.as_ref().unwrap(), pos, true),
    ] {
        let index = sample.gates.iter().position(|g| &g.id == id).unwrap();
        let mask = masks[index].as_slice().unwrap();
        let lo = bounds[0].as_f64().unwrap();
        let hi = bounds[1].as_f64().unwrap();
        let expected: Vec<bool> = sample.original.columns[0]
            .iter()
            .map(|&x| (x as f64) >= lo && (x as f64) <= hi)
            .collect();
        assert_eq!(mask, expected);
        assert!(mask.iter().filter(|&&v| v).count() > 5000);
        assert!(mask
            .iter()
            .enumerate()
            .all(|(i, &v)| !v || ((i % 2 == 0) == positive)));
        assert_eq!(sample.gates[index].geometry().unwrap().x, 0);
    }
    assert_eq!(bits(&s), raw);
}

#[test]
fn unstained_has_only_main_and_no_invented_source_or_stain_gates() {
    let mut s = fixture(true, 20000);
    let original_plots = s.active().unwrap().plots.clone();
    let raw = bits(&s);
    let req = unstained(&s);
    let p = s.dispatch("propose_control_gates", req.clone()).unwrap();
    assert_eq!(p["resolved_source"], "");
    assert_eq!(p["main"]["status"], "fitted", "{p}");
    assert!(p["stain"]["positive"].is_null());
    assert!(p["stain"]["negative"].is_null());
    s.dispatch("apply_control_gates", req).unwrap();
    let sample = s.active().unwrap();
    let group = &sample.control_gate_groups[0];
    assert_eq!(sample.gates.len(), 1);
    assert_eq!(group.plot_ids.len(), 2);
    assert_eq!(sample.plots.len(), original_plots.len() + 2);
    assert!(group.main_gate_id.is_some());
    assert!(group.positive_gate_id.is_none());
    assert!(group.negative_gate_id.is_none());
    assert!(group.raw_geometry.positive.is_none());
    assert!(group.raw_geometry.negative.is_none());
    assert_eq!(group.source_parameter, "");
    let spectrum_id = group.spectrum_plot_id.as_ref().unwrap();
    let plot = sample.plots.iter().find(|p| &p.id == spectrum_id).unwrap();
    assert_eq!(plot.kind, "spectrum");
    assert_eq!(plot.population_gate_id, group.main_gate_id);
    assert!(plot.spectrum.as_ref().unwrap().markers.is_none());
    assert_eq!(group.plot_ids.last(), Some(spectrum_id));
    assert_eq!(bits(&s), raw);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert!(s.active().unwrap().gates.is_empty());
    assert_eq!(s.active().unwrap().plots, original_plots);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.active().unwrap().gates.len(), 1);
}

#[test]
fn schema19_roundtrip_and_downgrade_fail_atomically_for_both_roles() {
    for is_unstained in [false, true] {
        let mut s = fixture(is_unstained, 20000);
        let req = if is_unstained {
            unstained(&s)
        } else {
            stain(&s)
        };
        s.dispatch("apply_control_gates", req).unwrap();
        let raw = bits(&s);
        let saved = s.export_project().unwrap();
        let value: Value = serde_json::from_str(&saved).unwrap();
        assert_eq!(value["version"], 19);
        let mut loaded = Session::default();
        loaded.import_project(&saved).unwrap();
        assert_eq!(bits(&loaded), raw);
        assert_eq!(
            loaded.active().unwrap().control_gate_groups[0].input,
            s.active().unwrap().control_gate_groups[0].input
        );
        assert_eq!(
            loaded.active().unwrap().gates.len(),
            s.active().unwrap().gates.len()
        );
        let before = loaded.export_project().unwrap();
        for version in [18, 17, 16, 15, 14, 4] {
            let mut bad = value.clone();
            bad["version"] = json!(version);
            assert!(
                loaded.import_project(&bad.to_string()).is_err(),
                "accepted spectral group at version {version}"
            );
            assert_eq!(loaded.export_project().unwrap(), before);
        }
    }
}

#[test]
fn regeneration_keeps_ids_and_undo_restores_manual_shape_and_ownership() {
    let mut s = fixture(false, 20000);
    let req = stain(&s);
    let raw = bits(&s);
    s.dispatch("apply_control_gates", req.clone()).unwrap();
    let group = s.active().unwrap().control_gate_groups[0].clone();
    let id = group.positive_gate_id.clone().unwrap();
    s.dispatch(
        "set_gate",
        json!({"id":id,"shape":{"type":"range","min":0.4,"max":0.5}}),
    )
    .unwrap();
    let changed = s.active().unwrap().control_gate_groups[0].clone();
    let gates = s.active().unwrap().gates.clone();
    assert_eq!(changed.manual_gate_ids, vec![id.clone()]);
    assert!(!changed.auto_snap_gate_ids.contains(&id));
    let mut regen = req;
    regen["regenerate_group_id"] = json!(group.id);
    let before = s.export_project().unwrap();
    s.dispatch("propose_control_gates", regen.clone()).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("apply_control_gates", regen).unwrap();
    let updated = &s.active().unwrap().control_gate_groups[0];
    assert_eq!(updated.plot_ids, group.plot_ids);
    assert_eq!(updated.positive_gate_id, group.positive_gate_id);
    assert!(updated.manual_gate_ids.is_empty());
    assert!(updated.auto_snap_gate_ids.contains(&id));
    assert_eq!(s.active().unwrap().gates.len(), gates.len());
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.active().unwrap().control_gate_groups[0], changed);
    assert_eq!(s.active().unwrap().gates, gates);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert!(s.active().unwrap().control_gate_groups[0]
        .manual_gate_ids
        .is_empty());
    assert_eq!(bits(&s), raw);
}

#[test]
fn invalid_source_profile_and_regeneration_are_atomic() {
    let mut s = fixture(true, 20000);
    s.dispatch("apply_control_gates", stain(&s)).unwrap();
    let before = s.export_project().unwrap();
    let mut variants = vec![];
    let mut r = stain(&s);
    r["source_parameter"] = json!("missing");
    variants.push(r);
    let mut r = stain(&s);
    r["spectral_profile"] = json!({"kind":"invented"});
    variants.push(r);
    let mut r = stain(&s);
    r["spectral_profile"] = json!({"kind":"generic","third_party":true});
    variants.push(r);
    let mut r = unstained(&s);
    r["source_parameter"] = json!("FL1-A");
    variants.push(r);
    let mut r = stain(&s);
    r["purpose"] = json!("ordinary");
    r["spectral_profile"] = json!({"kind":"novo_cyte_a10","third_party":false});
    variants.push(r);
    let mut r = stain(&s);
    r["source_parameter"] = json!("FL1-H");
    r["regenerate_group_id"] = json!(s.active().unwrap().control_gate_groups[0].id);
    variants.push(r);
    for r in variants {
        for cmd in ["propose_control_gates", "apply_control_gates"] {
            assert!(s.dispatch(cmd, r.clone()).is_err(), "accepted {cmd} {r}");
            assert_eq!(s.export_project().unwrap(), before);
        }
    }
    let mut no_scatter = fixture(false, 100);
    let before = no_scatter.export_project().unwrap();
    assert!(no_scatter
        .dispatch("apply_control_gates", unstained(&no_scatter))
        .is_err());
    assert_eq!(no_scatter.export_project().unwrap(), before);
}

#[test]
fn small_spectral_sample_reports_retained_spectral_initializer() {
    let mut s = fixture(false, 10);
    let req = stain(&s);
    let p = s.dispatch("propose_control_gates", req.clone()).unwrap();
    assert_eq!(p["stain"]["status"], "unchanged");
    assert_eq!(p["stain"]["negative"], json!([10., 15000.]));
    assert_eq!(p["stain"]["positive"], json!([15000., 400000.]));
    s.dispatch("apply_control_gates", req).unwrap();
    assert_eq!(
        s.active().unwrap().control_gate_groups[0]
            .raw_geometry
            .negative,
        Some([10., 15000.])
    );
}

#[test]
fn imported_profiles_and_unstained_inspections_cannot_bypass_live_validation() {
    for is_unstained in [false, true] {
        let mut s = fixture(true, 20000);
        let req = if is_unstained {
            unstained(&s)
        } else {
            stain(&s)
        };
        s.dispatch("apply_control_gates", req).unwrap();
        let good = s.export_project().unwrap();
        for variant in 0..3 {
            let mut project: Value = serde_json::from_str(&good).unwrap();
            let input = &mut project["session"]["samples"][0]["control_gate_groups"][0]["input"];
            match variant {
                0 => input["spectral_profile"] = json!({"kind":"generic","unexpected":1}),
                1 if is_unstained => input["inspection_parameters"] = json!(["FL1-A"]),
                1 => input["inspection_parameters"] = json!(["FL2-A", "FL2-A"]),
                _ => {
                    input["purpose"] = json!("ordinary");
                    input["spectral_profile"] = json!({"kind":"novo_cyte_a10","third_party":false});
                }
            }
            assert!(
                s.import_project(&project.to_string()).is_err(),
                "accepted forged role/profile {variant} unstained={is_unstained}"
            );
            assert_eq!(s.export_project().unwrap(), good);
        }
    }
    let mut s = fixture(true, 100);
    let mut req = unstained(&s);
    req["inspection_parameters"] = json!(["FL1-A"]);
    let before = s.export_project().unwrap();
    assert!(s.dispatch("apply_control_gates", req).is_err());
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn a10_native_detection_clamp_is_reported_consistently_and_not_applied_to_third_party() {
    for third_party in [false, true] {
        let values: Vec<f32> = (0..20000)
            .map(|i| {
                let z = ((i * 7919 % 104729) as f32 / 104729. - 0.5) * 2.;
                if i % 2 == 0 {
                    1000. + z * 100.
                } else {
                    100. + z * 20.
                }
            })
            .collect();
        let mut s = Session::default();
        s.add_dataset(Dataset {
            name: "Low-range spectral control".into(),
            channels: vec![Channel {
                name: "FL1-A".into(),
                label: "FL1-A".into(),
                range: 10000.,
            }],
            columns: vec![values],
            metadata: Default::default(),
            unavailable_channels: Default::default(),
        })
        .unwrap();
        let raw = bits(&s);
        let mut request = stain(&s);
        request["spectral_profile"] = json!({"kind":"novo_cyte_a10","third_party":third_party});
        let before = s.export_project().unwrap();
        let p = s
            .dispatch("propose_control_gates", request.clone())
            .unwrap();
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(p["stain"]["status"], "fitted", "{p}");
        let report = &p["stain"]["report"];
        let actual_bounds = &report["detection_bounds"];
        assert_eq!(&p["detection_bounds"], actual_bounds);
        assert_eq!(
            &report["spectral_refinement"]["detection_bounds"],
            actual_bounds
        );
        assert_eq!(
            report["spectral_refinement"]["profile"],
            request["spectral_profile"]
        );
        let upper = actual_bounds[1].as_f64().unwrap();
        if third_party {
            assert!(
                upper < 10000.,
                "third-party input must retain data-driven detection bounds: {upper}"
            );
        } else {
            assert_eq!(upper, 100000.);
        }
        // Display range is independent of the wider native detection histogram.
        assert_eq!(p["axis_bounds"][1], 10000.);
        let transform: flow_core::numerics::Transform =
            serde_json::from_value(report["transform"].clone()).unwrap();
        let histogram = &report["histogram"];
        let x_last = histogram["x"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()
            .as_f64()
            .unwrap();
        assert!((x_last - transform.forward(upper).unwrap()).abs() < 1e-12);
        let used: f64 = histogram["counts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n.as_f64().unwrap())
            .sum();
        assert_eq!(used, 20000.);
        s.dispatch("apply_control_gates", request).unwrap();
        let saved = &s.active().unwrap().control_gate_groups[0].report;
        assert_eq!(saved["detection_bounds"], p["detection_bounds"]);
        assert_eq!(
            saved["stain"]["report"]["detection_bounds"],
            p["detection_bounds"]
        );
        assert_eq!(
            saved["stain"]["report"]["spectral_refinement"]["detection_bounds"],
            p["detection_bounds"]
        );
        assert_eq!(bits(&s), raw);
    }
}

#[test]
fn stained_generated_spectrum_shares_gate_identity_and_survives_regeneration_and_deletion() {
    let mut s = fixture(true, 20000);
    let mut req = stain(&s);
    req["inspection_parameters"] = json!(["FL2-A"]);
    s.dispatch("apply_control_gates", req.clone()).unwrap();
    let group = s.active().unwrap().control_gate_groups[0].clone();
    let spectrum = group.spectrum_plot_id.clone().unwrap();
    let plot = s
        .active()
        .unwrap()
        .plots
        .iter()
        .find(|p| p.id == spectrum)
        .unwrap();
    assert_eq!(plot.population_gate_id, group.positive_gate_id);
    assert_eq!(plot.kind, "spectrum");
    let markers = plot.spectrum.as_ref().unwrap().markers.as_ref().unwrap();
    assert_eq!(markers.emission_detector, "FL1-A");
    assert_eq!(markers.negative_gate_id, group.negative_gate_id);
    assert_eq!(markers.positive_gate_id, group.positive_gate_id);
    assert_eq!(group.plot_ids.last(), Some(&spectrum));
    let hist = s
        .active()
        .unwrap()
        .plots
        .iter()
        .find(|p| p.id == group.plot_ids[1])
        .unwrap();
    assert_eq!(plot.order, hist.order + 1);
    let rendered = s
        .dispatch("plot_view", json!({"plot_id":spectrum}))
        .unwrap();
    assert_eq!(
        rendered["data"]["spectrum"]["markers"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert!(rendered["data"]["spectrum"]["markers"]
        .as_array()
        .unwrap()
        .iter()
        .all(|m| m["available"] == true));
    let original_gates = s.active().unwrap().gates.clone();
    let raw = bits(&s);
    req["regenerate_group_id"] = json!(group.id);
    s.dispatch("apply_control_gates", req).unwrap();
    let current = &s.active().unwrap().control_gate_groups[0];
    assert_eq!(current.spectrum_plot_id, group.spectrum_plot_id);
    assert_eq!(current.plot_ids, group.plot_ids);
    assert_eq!(s.active().unwrap().gates, original_gates);
    let before_delete = s.export_project().unwrap();
    assert!(s
        .dispatch(
            "delete_plot",
            json!({"plot_id":spectrum,"dependency_policy":"reset_populations"}),
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before_delete);
    let current = &s.active().unwrap().control_gate_groups[0];
    assert_eq!(current.spectrum_plot_id, group.spectrum_plot_id);
    assert_eq!(current.plot_ids, group.plot_ids);
    assert_eq!(s.active().unwrap().gates, original_gates);
    assert_eq!(
        s.active().unwrap().control_gate_groups[0].spectrum_plot_id,
        Some(spectrum)
    );
    assert_eq!(bits(&s), raw);
}

#[test]
fn legacy_schema16_group_regeneration_adds_spectrum_without_replacing_inspection_ids() {
    let mut s = fixture(true, 20000);
    let mut req = stain(&s);
    req["inspection_parameters"] = json!(["FL2-A"]);
    s.dispatch("apply_control_gates", req.clone()).unwrap();
    let group = s.active().unwrap().control_gate_groups[0].clone();
    let spectrum = group.spectrum_plot_id.as_ref().unwrap();
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    project["version"] = json!(16);
    for field in [
        "edit_history",
        "edit_future",
        "edit_window_history",
        "compensation_history",
        "compensation_future",
    ] {
        project["session"][field] = json!([]);
    }
    let sample = &mut project["session"]["samples"][0];
    sample["plots"]
        .as_array_mut()
        .unwrap()
        .retain(|p| p["id"] != *spectrum);
    for (order, plot) in sample["plots"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .enumerate()
    {
        plot["order"] = json!(order);
        plot.as_object_mut().unwrap().remove("spectrum");
    }
    let old = &mut sample["control_gate_groups"][0];
    old.as_object_mut().unwrap().remove("spectrum_plot_id");
    old["plot_ids"]
        .as_array_mut()
        .unwrap()
        .retain(|id| *id != json!(spectrum));
    let old_ids = old["plot_ids"].clone();
    let mut loaded = Session::default();
    loaded.import_project(&project.to_string()).unwrap();
    assert!(loaded.active().unwrap().control_gate_groups[0]
        .spectrum_plot_id
        .is_none());
    let old_gates = loaded.active().unwrap().gates.clone();
    let raw = bits(&loaded);
    req["regenerate_group_id"] = json!(group.id);
    loaded.dispatch("apply_control_gates", req).unwrap();
    let upgraded = &loaded.active().unwrap().control_gate_groups[0];
    let new_id = upgraded.spectrum_plot_id.as_ref().unwrap();
    assert_eq!(
        json!(&upgraded.plot_ids[..upgraded.plot_ids.len() - 1]),
        old_ids
    );
    assert_eq!(upgraded.plot_ids.last(), Some(new_id));
    assert_eq!(loaded.active().unwrap().gates, old_gates);
    assert_eq!(bits(&loaded), raw);
    loaded.dispatch("undo_edit", json!({})).unwrap();
    assert!(loaded.active().unwrap().control_gate_groups[0]
        .spectrum_plot_id
        .is_none());
    assert_eq!(
        json!(loaded.active().unwrap().control_gate_groups[0].plot_ids),
        old_ids
    );
}
