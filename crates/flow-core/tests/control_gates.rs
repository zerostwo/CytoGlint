use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};
fn sample(events: usize, scatter: bool) -> Session {
    let mut names = vec!["FL1-A", "FL1-H", "FL2-A"];
    if scatter {
        names.extend(["FSC-H", "SSC-A"])
    }
    let channels = names
        .iter()
        .map(|name| Channel {
            name: (*name).into(),
            label: (*name).into(),
            range: 100000.,
        })
        .collect();
    let mut columns = vec![vec![]; names.len()];
    for i in 0..events {
        let z = ((i * 7919 % 104729) as f32 / 104729. - 0.5) * 2.;
        let positive = i % 2 == 0;
        columns[0].push(if positive {
            10000. + z * 1000.
        } else {
            100. + z * 30.
        });
        columns[1].push(if positive {
            5000. + z * 500.
        } else {
            50. + z * 15.
        });
        columns[2].push(if positive {
            2000. + z * 200.
        } else {
            20. + z * 6.
        });
        if scatter {
            let q = ((i * 19417 % 104723) as f32 / 104723. - 0.5) * 2.;
            columns[3].push(1000. + z * 200.);
            columns[4].push(600. + q * 120.);
        }
    }
    let mut s = Session::default();
    s.add_dataset(Dataset {
        unavailable_channels: Default::default(),
        name: "Synthetic controls".into(),
        channels,
        columns,
        metadata: Default::default(),
    })
    .unwrap();
    s
}
fn request(s: &Session) -> Value {
    json!({"sample_id":s.active_id,"source_parameter":"FL1-A","mode":"height","inspection_parameters":["FL2-A"]})
}

#[test]
fn new_single_shapes_adopt_vacant_main_without_fabricating_an_auto_proposal() {
    for purpose in ["ordinary", "spectral_stain", "spectral_unstained"] {
        for shape in [
            json!({"type":"rectangle","x_min":850.,"x_max":1150.,"y_min":500.,"y_max":700.}),
            json!({"type":"ellipse","cx":1000.,"cy":600.,"rx":150.,"ry":100.,"angle":0.2}),
            json!({"type":"polygon","vertices":[[850.,500.],[1150.,500.],[1000.,700.]]}),
            json!({"type":"range","min":850.,"max":1150.}),
        ] {
            let mut s = sample(200, true);
            let mut r = request(&s);
            r["purpose"] = json!(purpose);
            if purpose == "spectral_unstained" {
                r["source_parameter"] = json!("");
                r["inspection_parameters"] = json!([]);
            }
            s.dispatch("apply_control_gates", r).unwrap();
            let group = s.active().unwrap().control_gate_groups[0].clone();
            s.dispatch("delete_gate", json!({"id":group.main_gate_id}))
                .unwrap();
            if shape["type"] == "range" {
                if let Some(id) = &group.spectrum_plot_id {
                    s.dispatch(
                        "set_plot_population",
                        json!({"plot_id":id,"population_gate_id":null}),
                    )
                    .unwrap();
                }
            }
            let previous_plots = s.active().unwrap().plots.clone();
            let before = s.export_project().unwrap();
            let view = s
                .dispatch(
                    "add_gate",
                    json!({"plot_id":group.plot_ids[0],"name":"User drawing","shape":shape}),
                )
                .unwrap();
            let current = &s.active().unwrap().control_gate_groups[0];
            let id = current.main_gate_id.as_ref().unwrap();
            assert_ne!(Some(id), group.main_gate_id.as_ref());
            assert!(current.manual_gate_ids.contains(id));
            assert!(!current.auto_snap_gate_ids.contains(id));
            assert!(current.raw_geometry.main.is_none());
            let gate = s
                .active()
                .unwrap()
                .gates
                .iter()
                .find(|g| &g.id == id)
                .unwrap();
            assert_eq!(gate.name, "Main");
            assert_eq!(
                serde_json::to_value(&gate.geometry().unwrap().shape).unwrap(),
                shape
            );
            assert_eq!(
                view["gates"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|g| g["id"] == *id)
                    .unwrap()["can_rename"],
                false
            );
            for plot in &s.active().unwrap().plots {
                if plot.id == group.plot_ids[0] {
                    continue;
                }
                let previous = previous_plots
                    .iter()
                    .find(|p| p.id == plot.id)
                    .unwrap()
                    .population_gate_id
                    .as_ref();
                let control = Some(&plot.id) == group.spectrum_plot_id.as_ref()
                    || (purpose == "spectral_stain" && plot.id == group.plot_ids[1]);
                let eligible = purpose == "ordinary" || (control && previous.is_none());
                assert_eq!(
                    plot.population_gate_id.as_ref(),
                    if eligible { Some(id) } else { previous }
                );
            }
            let after = s.export_project().unwrap();
            let mut project: Value = serde_json::from_str(&after).unwrap();
            assert_eq!(project["version"], 29);
            let mut restored = Session::default();
            restored.import_project(&after).unwrap();
            assert_eq!(
                restored.active().unwrap().control_gate_groups,
                s.active().unwrap().control_gate_groups
            );
            project["version"] = json!(28);
            let unchanged = restored.export_project().unwrap();
            assert!(restored
                .import_project(&project.to_string())
                .unwrap_err()
                .contains("version 29"));
            assert!(restored.export_project().unwrap() == unchanged);
            s.dispatch("undo_edit", json!({})).unwrap();
            let mut undo: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
            let mut expected: Value = serde_json::from_str(&before).unwrap();
            // IDs stay monotonic across undo; scientific and view state restore.
            undo["session"].as_object_mut().unwrap().remove("next_id");
            expected["session"]
                .as_object_mut()
                .unwrap()
                .remove("next_id");
            assert_eq!(undo, expected);
            s.dispatch("redo_edit", json!({})).unwrap();
            assert!(s.export_project().unwrap() == after);
        }
    }
}

#[test]
fn vacant_main_can_be_reclaimed_by_renaming_an_existing_scatter_gate() {
    let mut s = sample(200, true);
    s.dispatch("apply_control_gates", request(&s)).unwrap();
    let group = s.active().unwrap().control_gate_groups[0].clone();
    let shape = json!({"type":"range","min":850.,"max":1150.});
    s.dispatch(
        "add_gate",
        json!({"plot_id":group.plot_ids[0],"name":"Extra","shape":shape}),
    )
    .unwrap();
    let extra = s.active().unwrap().gates.last().unwrap().id.clone();
    assert_eq!(s.active().unwrap().gates.last().unwrap().name, "Extra");
    s.dispatch("delete_gate", json!({"id":group.main_gate_id}))
        .unwrap();
    let ordinary = s.active().unwrap().plots[0].id.clone();
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch(
            "add_gate",
            json!({"plot_id":ordinary,"name":"Main","shape":shape})
        )
        .is_err());
    assert!(s.export_project().unwrap() == before);
    s.dispatch(
        "add_gate",
        json!({"plot_id":ordinary,"name":"Imported name collision","shape":shape}),
    )
    .unwrap();
    let collision = s.active().unwrap().gates.last().unwrap().id.clone();
    assert!(s
        .dispatch("set_gate", json!({"id":collision,"name":"Main"}))
        .is_err());
    // An old/imported name collision must remain readable and prevent takeover.
    s.samples[0].gates.last_mut().unwrap().name = "Main".into();
    let mut loaded = Session::default();
    loaded.import_project(&s.export_project().unwrap()).unwrap();
    s = loaded;
    assert!(s.active().unwrap().control_gate_groups[0]
        .main_gate_id
        .is_none());
    s.dispatch(
        "add_gate",
        json!({"plot_id":group.plot_ids[0],"name":"Candidate","shape":shape}),
    )
    .unwrap();
    assert_eq!(s.active().unwrap().gates.last().unwrap().name, "Candidate");
    assert!(s.active().unwrap().control_gate_groups[0]
        .main_gate_id
        .is_none());
    s.dispatch("set_gate", json!({"id":collision,"name":"Other"}))
        .unwrap();
    s.dispatch("set_gate", json!({"id":extra,"name":"Main"}))
        .unwrap();
    assert_eq!(
        s.active().unwrap().control_gate_groups[0]
            .main_gate_id
            .as_ref(),
        Some(&extra)
    );
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch("set_gate", json!({"id":extra,"name":"Rename"}))
        .is_err());
    assert!(s.export_project().unwrap() == before);
}

#[test]
fn spectral_main_relinks_dye_plots_but_retains_custom_raw_populations() {
    let mut s = sample(200, true);
    let mut r = request(&s);
    r["purpose"] = json!("spectral_stain");
    s.dispatch("apply_control_gates", r).unwrap();
    let group = s.active().unwrap().control_gate_groups[0].clone();
    s.dispatch("delete_gate", json!({"id":group.main_gate_id}))
        .unwrap();
    let ordinary = s.active().unwrap().plots[0].id.clone();
    s.dispatch(
        "add_gate",
        json!({"plot_id":ordinary,"name":"Custom","shape":{"type":"range","min":0.,"max":1.}}),
    )
    .unwrap();
    let custom = s.active().unwrap().gates.last().unwrap().id.clone();
    for plot in [&group.plot_ids[1], group.spectrum_plot_id.as_ref().unwrap()] {
        s.dispatch(
            "set_plot_population",
            json!({"plot_id":plot,"population_gate_id":custom}),
        )
        .unwrap();
    }
    s.dispatch("compensate",json!({"channels":[0,2],"matrix":[[1.,0.],[0.,1.]],"method":"ls",
        "source_channels":[{"name":"Dye1-A","label":"Dye1","range":100000.},{"name":"Dye2-A","label":"Dye2","range":100000.}]})).unwrap();
    let first_dye = s.active().unwrap().original.channels.len();
    s.dispatch("create_plot",json!({"kind":"histogram","name":"Dye histogram","population_gate_id":custom,
        "settings":{"x":first_dye,"y":first_dye,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    let dye = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("add_gate",json!({"plot_id":group.plot_ids[0],"name":"Drawing","shape":{"type":"range","min":850.,"max":1150.}})).unwrap();
    let sample = s.active().unwrap();
    let main = sample.control_gate_groups[0].main_gate_id.as_ref().unwrap();
    for plot in [&group.plot_ids[1], group.spectrum_plot_id.as_ref().unwrap()] {
        assert_eq!(
            sample
                .plots
                .iter()
                .find(|p| &p.id == plot)
                .unwrap()
                .population_gate_id
                .as_ref(),
            Some(&custom)
        );
    }
    assert_eq!(
        sample
            .plots
            .iter()
            .find(|p| p.id == dye)
            .unwrap()
            .population_gate_id
            .as_ref(),
        Some(main)
    );
    assert!(sample
        .plots
        .iter()
        .find(|p| p.id == group.plot_ids[2])
        .unwrap()
        .population_gate_id
        .is_none());
}

#[test]
fn spectral_range_on_processed_y_does_not_reparent_raw_control_plots() {
    let mut s = sample(200, true);
    let mut r = request(&s);
    r["purpose"] = json!("spectral_stain");
    s.dispatch("apply_control_gates", r).unwrap();
    let group = s.active().unwrap().control_gate_groups[0].clone();
    s.dispatch("delete_gate", json!({"id":group.main_gate_id}))
        .unwrap();
    s.dispatch(
        "set_plot_population",
        json!({"plot_id":group.spectrum_plot_id,"population_gate_id":null}),
    )
    .unwrap();
    s.dispatch("compensate",json!({"channels":[0,2],"matrix":[[1.,0.],[0.,1.]],"method":"ls",
        "source_channels":[{"name":"Dye1-A","label":"Dye1","range":100000.},{"name":"Dye2-A","label":"Dye2","range":100000.}]})).unwrap();
    let mut settings = s
        .active()
        .unwrap()
        .plots
        .iter()
        .find(|p| p.id == group.plot_ids[0])
        .unwrap()
        .settings
        .clone();
    settings.y = s.active().unwrap().original.channels.len();
    s.dispatch(
        "set_plot",
        json!({"plot_id":group.plot_ids[0],"settings":settings}),
    )
    .unwrap();
    s.dispatch("add_gate",json!({"plot_id":group.plot_ids[0],"name":"Drawing","shape":{"type":"range","min":850.,"max":1150.}})).unwrap();
    assert!(s.active().unwrap().control_gate_groups[0]
        .main_gate_id
        .is_some());
    for id in [&group.plot_ids[1], group.spectrum_plot_id.as_ref().unwrap()] {
        assert!(s
            .active()
            .unwrap()
            .plots
            .iter()
            .find(|p| &p.id == id)
            .unwrap()
            .population_gate_id
            .is_none());
    }
}

#[test]
fn adoption_skips_ancestor_plots_to_avoid_reparenting_cycles() {
    let mut s = sample(200, true);
    s.dispatch("apply_control_gates", request(&s)).unwrap();
    let group = s.active().unwrap().control_gate_groups[0].clone();
    s.dispatch("delete_gate", json!({"id":group.main_gate_id}))
        .unwrap();
    let ordinary = s.active().unwrap().plots[0].id.clone();
    s.dispatch(
        "add_gate",
        json!({"plot_id":ordinary,"name":"Ancestor","shape":{"type":"range","min":0.,"max":1.}}),
    )
    .unwrap();
    let ancestor = s.active().unwrap().gates.last().unwrap().id.clone();
    s.dispatch(
        "set_plot_population",
        json!({"plot_id":group.plot_ids[0],"population_gate_id":ancestor}),
    )
    .unwrap();
    s.dispatch("add_gate",json!({"plot_id":group.plot_ids[0],"name":"Drawing","shape":{"type":"range","min":850.,"max":1150.}})).unwrap();
    assert!(s
        .active()
        .unwrap()
        .plots
        .iter()
        .find(|p| p.id == ordinary)
        .unwrap()
        .population_gate_id
        .is_none());
    assert!(s.active().unwrap().control_gate_groups[0]
        .main_gate_id
        .is_some());
    flow_core::plots::gate_order(&s.active().unwrap().gates).unwrap();
}

#[test]
fn role_permissions_preserve_shapes_and_do_not_protect_ordinary_inspections() {
    for purpose in ["ordinary", "spectral_stain", "spectral_unstained"] {
        let mut s = sample(10, true);
        let mut r = request(&s);
        r["purpose"] = json!(purpose);
        if purpose == "spectral_unstained" {
            r["source_parameter"] = json!("");
            r["inspection_parameters"] = json!([]);
        }
        let v = s.dispatch("apply_control_gates", r).unwrap();
        let group = s.active().unwrap().control_gate_groups[0].clone();
        for gate in &s.active().unwrap().gates {
            let summary = v["gates"]
                .as_array()
                .unwrap()
                .iter()
                .find(|g| g["id"] == gate.id)
                .unwrap();
            assert_eq!(summary["can_rename"], false);
            assert_eq!(
                summary["can_delete"],
                Some(&gate.id) == group.main_gate_id.as_ref()
            );
        }
        for id in group.gate_ids() {
            let before = s.export_project().unwrap();
            assert!(s
                .dispatch(
                    "set_gate",
                    json!({"id":id,"name":"Changed","shape":{"type":"range","min":0.,"max":1.}})
                )
                .is_err());
            assert_eq!(s.export_project().unwrap(), before);
        }
        for id in &group.plot_ids {
            if group.protects_plot(id) {
                let before = s.export_project().unwrap();
                assert!(s
                    .dispatch(
                        "delete_plot",
                        json!({"plot_id":id,"dependency_policy":"reset_populations"})
                    )
                    .is_err());
                assert!(s
                    .dispatch("set_plot", json!({"plot_id":id,"name":"Changed"}))
                    .is_err());
                assert_eq!(s.export_project().unwrap(), before);
                s.dispatch("set_plot_visible", json!({"plot_id":id,"visible":false}))
                    .unwrap();
                s.dispatch("set_plot_visible", json!({"plot_id":id,"visible":true}))
                    .unwrap();
            }
        }
        if let Some(id) = group.plot_ids.iter().find(|id| !group.protects_plot(id)) {
            s.dispatch(
                "set_plot",
                json!({"plot_id":id,"name":"Inspection renamed"}),
            )
            .unwrap();
            s.dispatch(
                "delete_plot",
                json!({"plot_id":id,"dependency_policy":"reset_populations"}),
            )
            .unwrap();
            assert_eq!(s.active().unwrap().control_gate_groups.len(), 1);
            let mut loaded = Session::default();
            loaded.import_project(&s.export_project().unwrap()).unwrap();
            assert!(s
                .dispatch("delete_gate", json!({"id":group.positive_gate_id}))
                .is_err());
        }
    }
}

#[test]
fn deleting_main_retains_control_roles_children_and_regeneration_target() {
    for purpose in ["ordinary", "spectral_stain", "spectral_unstained"] {
        let mut s = sample(10, true);
        let mut r = request(&s);
        r["purpose"] = json!(purpose);
        if purpose == "spectral_unstained" {
            r["source_parameter"] = json!("");
            r["inspection_parameters"] = json!([]);
        }
        s.dispatch("apply_control_gates", r.clone()).unwrap();
        let group = s.active().unwrap().control_gate_groups[0].clone();
        let before = s.export_project().unwrap();
        let original = serde_json::to_value(&s.active().unwrap().original).unwrap();
        s.dispatch("delete_gate", json!({"id":group.main_gate_id}))
            .unwrap();
        let current = &s.active().unwrap().control_gate_groups[0];
        assert_eq!(current.id, group.id);
        assert_eq!(current.plot_ids, group.plot_ids);
        assert!(current.main_gate_id.is_none());
        assert_eq!(current.stain_plot_index(), 1);
        assert_eq!(current.positive_gate_id, group.positive_gate_id);
        assert!(s
            .active()
            .unwrap()
            .gates
            .iter()
            .all(|g| g.parent_id.is_none()));
        let after = s.export_project().unwrap();
        let mut project: Value = serde_json::from_str(&after).unwrap();
        assert_eq!(project["version"], 28);
        let mut loaded = Session::default();
        loaded.import_project(&after).unwrap();
        project["version"] = json!(27);
        let unchanged = loaded.export_project().unwrap();
        assert!(loaded.import_project(&project.to_string()).is_err());
        assert_eq!(unchanged, loaded.export_project().unwrap());
        s.dispatch("undo_edit", json!({})).unwrap();
        assert_eq!(before, s.export_project().unwrap());
        s.dispatch("redo_edit", json!({})).unwrap();
        assert_eq!(after, s.export_project().unwrap());
        r["regenerate_group_id"] = json!(group.id);
        loaded.dispatch("apply_control_gates", r).unwrap();
        let repaired = &loaded.active().unwrap().control_gate_groups[0];
        assert!(repaired.main_gate_id.is_some());
        assert_ne!(repaired.main_gate_id, group.main_gate_id);
        assert_eq!(repaired.plot_ids, group.plot_ids);
        assert_eq!(repaired.positive_gate_id, group.positive_gate_id);
        assert_eq!(
            serde_json::to_value(&loaded.active().unwrap().original).unwrap(),
            original
        );
    }
}

#[test]
fn control_kind_rules_follow_scatter_stain_and_spectrum_roles() {
    for purpose in ["ordinary", "spectral_stain"] {
        let mut s = sample(10, true);
        let mut r = request(&s);
        r["purpose"] = json!(purpose);
        s.dispatch("apply_control_gates", r).unwrap();
        let group = s.active().unwrap().control_gate_groups[0].clone();
        let before = s.export_project().unwrap();
        let result=s.dispatch("set_plot",json!({"plot_id":group.plot_ids[0],"kind":"histogram","dependency_policy":"reset_populations"}));
        if purpose == "ordinary" {
            assert!(result.is_err());
            assert_eq!(before, s.export_project().unwrap());
        } else {
            result.unwrap();
            assert!(s.active().unwrap().control_gate_groups[0]
                .main_gate_id
                .is_none());
            let id = group.spectrum_plot_id.unwrap();
            let before = s.export_project().unwrap();
            assert!(s
                .dispatch(
                    "set_plot",
                    json!({"plot_id":id,"kind":"density","dependency_policy":"reset_populations"})
                )
                .is_err());
            assert_eq!(before, s.export_project().unwrap());
        }
        s.dispatch(
            "set_plot",
            json!({"plot_id":group.plot_ids[1],"kind":"density"}),
        )
        .unwrap();
        assert!(s
            .active()
            .unwrap()
            .gates
            .iter()
            .any(|g| Some(&g.id) == group.positive_gate_id.as_ref()));
    }
}
#[test]
fn proposal_read_only_all_fallback_and_explicit_source_with_area_height_preference() {
    let mut s = sample(20000, false);
    let r = request(&s);
    let before = s.export_project().unwrap();
    let p = s.dispatch("propose_control_gates", r.clone()).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(p["resolved_source"], "FL1-A");
    assert_eq!(p["main"]["status"], "unavailable");
    assert_eq!(p["parent_events"], 20000);
    assert_eq!(p["stain"]["status"], "fitted");
    assert_eq!(p["stain"]["report"]["input_count"], 20000);
    assert_eq!(
        p["preview"]["histogram"]["x"].as_array().unwrap().len(),
        256
    );
    let v = s.dispatch("apply_control_gates", r).unwrap();
    let g = &v["generated_control_gates"];
    assert!(g["main_gate_id"].is_null());
    assert_eq!(g["negative_events"], p["negative_events"]);
    assert_eq!(g["positive_events"], p["positive_events"]);
    assert_eq!(s.active().unwrap().plots.len(), 3);
    assert_eq!(s.active().unwrap().gates.len(), 2);
    let raw = s.active().unwrap().original.columns.clone();
    let saved = s.export_project().unwrap();
    let mut loaded = Session::default();
    loaded.import_project(&saved).unwrap();
    assert_eq!(loaded.active().unwrap().original.columns, raw);
    let a = &loaded.active().unwrap().control_gate_groups[0];
    let b = &s.active().unwrap().control_gate_groups[0];
    assert_eq!(a.id, b.id);
    assert_eq!(a.input, b.input);
    assert_eq!(a.manual_gate_ids, b.manual_gate_ids);
    for (x, y) in a
        .raw_geometry
        .positive
        .unwrap()
        .iter()
        .zip(b.raw_geometry.positive.unwrap())
    {
        assert!((x - y).abs() < 1e-8);
    }
}
#[test]
fn small_data_keeps_initializer_scatter_fallback_names_and_one_undo_transaction() {
    let mut s = sample(10, true);
    let r = request(&s);
    let original_plot = s.active().unwrap().plots[0].clone();
    let p = s.dispatch("propose_control_gates", r.clone()).unwrap();
    assert_eq!(p["main"]["status"], "unchanged");
    assert_eq!(p["stain"]["status"], "unchanged");
    assert_eq!(p["scatter_channels"], json!(["FSC-H", "SSC-A"]));
    assert_eq!(p["stain"]["negative"], json!([1., 15000.]));
    s.dispatch("apply_control_gates", r).unwrap();
    assert_eq!(s.active().unwrap().gates.len(), 3);
    assert_eq!(s.active().unwrap().plots.len(), 4);
    assert_eq!(s.active().unwrap().plots[0], original_plot);
    let group = s.active().unwrap().control_gate_groups[0].clone();
    let main = group.main_gate_id.as_ref().unwrap();
    for id in [&group.negative_gate_id, &group.positive_gate_id] {
        assert_eq!(
            s.active()
                .unwrap()
                .gates
                .iter()
                .find(|g| &g.id == id.as_ref().unwrap())
                .unwrap()
                .parent_id
                .as_ref(),
            Some(main)
        );
    }
    s.dispatch("undo_edit", json!({})).unwrap();
    assert!(s.active().unwrap().control_gate_groups.is_empty());
    assert!(s.active().unwrap().gates.is_empty());
    assert_eq!(s.active().unwrap().plots, vec![original_plot]);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.active().unwrap().control_gate_groups, vec![group]);
}
#[test]
fn manual_shape_ownership_regeneration_stable_ids_and_undo_restore_manual_flags() {
    let mut s = sample(20000, false);
    let r = request(&s);
    s.dispatch("apply_control_gates", r.clone()).unwrap();
    let group = s.active().unwrap().control_gate_groups[0].clone();
    s.dispatch(
        "set_gate",
        json!({"id":group.positive_gate_id,"shape":{"type":"range","min":0.4,"max":0.5}}),
    )
    .unwrap();
    let changed = s.active().unwrap().control_gate_groups[0].clone();
    assert_eq!(
        changed.manual_gate_ids,
        vec![group.positive_gate_id.clone().unwrap()]
    );
    assert!(!changed
        .auto_snap_gate_ids
        .contains(group.positive_gate_id.as_ref().unwrap()));
    let mut regen = r;
    regen["regenerate_group_id"] = json!(group.id);
    let before = s.export_project().unwrap();
    s.dispatch("propose_control_gates", regen.clone()).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("apply_control_gates", regen).unwrap();
    let after = &s.active().unwrap().control_gate_groups[0];
    assert_eq!(after.plot_ids, group.plot_ids);
    assert_eq!(after.positive_gate_id, group.positive_gate_id);
    assert!(after.manual_gate_ids.is_empty());
    assert_eq!(s.active().unwrap().gates.len(), 2);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.active().unwrap().control_gate_groups[0], changed);
    let before_delete = s.export_project().unwrap();
    assert!(s
        .dispatch("delete_gate", json!({"id":group.positive_gate_id}))
        .is_err());
    assert_eq!(s.export_project().unwrap(), before_delete);
    assert_eq!(s.active().unwrap().control_gate_groups[0], changed);
}
#[test]
fn malformed_provenance_and_generation_fail_atomically() {
    let mut s = sample(10, true);
    let mut r = request(&s);
    let before = s.export_project().unwrap();
    r["source_parameter"] = json!("missing");
    assert!(s.dispatch("apply_control_gates", r).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("apply_control_gates", request(&s)).unwrap();
    let good = s.export_project().unwrap();
    for variant in 0..4 {
        let mut p: Value = serde_json::from_str(&good).unwrap();
        let group = &mut p["session"]["samples"][0]["control_gate_groups"][0];
        match variant {
            0 => group["plot_ids"] = json!([]),
            1 => group["manual_gate_ids"] = json!(["missing"]),
            2 => group["raw_geometry"]["positive"] = json!([10, 1]),
            _ => p["version"] = json!(4),
        }
        assert!(s.import_project(&p.to_string()).is_err());
        assert_eq!(s.export_project().unwrap(), good);
    }
    s.dispatch(
        "compensate",
        json!({"channels":[0,2],"matrix":[[1,0.1],[0.2,1]],"method":"compensation"}),
    )
    .unwrap();
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch("propose_control_gates", request(&s))
        .unwrap_err()
        .contains("uncompensated"));
    assert_eq!(s.export_project().unwrap(), before);
}
#[test]
fn scatter_uses_full_population_preview_is_bounded_and_applied_membership_agrees() {
    let mut s = sample(20000, true);
    let r = request(&s);
    let p = s.dispatch("propose_control_gates", r.clone()).unwrap();
    assert_eq!(p["main"]["status"], "fitted", "{p}");
    assert_eq!(p["main"]["report"]["input_events"], 20000);
    assert_eq!(
        p["preview"]["scatter_points"].as_array().unwrap().len(),
        2000
    );
    assert!(p["parent_events"].as_u64().unwrap() > 1000);
    let v = s.dispatch("apply_control_gates", r).unwrap();
    assert_eq!(
        v["generated_control_gates"]["negative_events"],
        p["negative_events"]
    );
    assert_eq!(
        v["generated_control_gates"]["positive_events"],
        p["positive_events"]
    );
}
#[test]
fn regenerated_controls_recover_persisted_compensation_and_edit_undo_restores_invalid_state() {
    let mut s = sample(20000, false);
    let first = request(&s);
    s.dispatch("apply_control_gates", first.clone()).unwrap();
    let group = s.active().unwrap().control_gate_groups[0].clone();
    let first_id = s.active_id.clone().unwrap();
    let mut other = s.active().unwrap().original.clone();
    other.columns.swap(0, 2);
    s.add_dataset(other).unwrap();
    let mut second = request(&s);
    second["source_parameter"] = json!("FL2-A");
    s.dispatch("apply_control_gates", second).unwrap();
    let group2 = s.active().unwrap().control_gate_groups[0].clone();
    let second_id = s.active_id.clone().unwrap();
    let target = s.active().unwrap().original.clone();
    s.add_dataset(target).unwrap();
    let target_id = s.active_id.clone().unwrap();
    let setup = json!({"target_sample_id":target_id,"controls":[{"parameter":"FL1-A","sample_id":first_id,"positive_gate_id":group.positive_gate_id,"negative_gate_id":group.negative_gate_id,"statistic":"mean"},{"parameter":"FL2-A","sample_id":second_id,"positive_gate_id":group2.positive_gate_id,"negative_gate_id":group2.negative_gate_id,"statistic":"mean"}]});
    s.dispatch("apply_auto_compensation", setup).unwrap();
    let original_model = s.active().unwrap().compensation_state.clone();
    s.dispatch(
        "set_gate",
        json!({"id":group.positive_gate_id,"shape":{"type":"range","min":3,"max":4}}),
    )
    .unwrap();
    let status = |s: &Session| {
        s.samples
            .iter()
            .find(|s| s.id == target_id)
            .unwrap()
            .auto_compensation
            .as_ref()
            .unwrap()
            .status
    };
    assert_eq!(
        status(&s),
        flow_core::auto_compensation_live::FitStatus::Invalid
    );
    let mut regenerate = first;
    regenerate["regenerate_group_id"] = json!(group.id);
    s.dispatch("apply_control_gates", regenerate).unwrap();
    assert_eq!(
        status(&s),
        flow_core::auto_compensation_live::FitStatus::Valid
    );
    assert_eq!(
        s.samples
            .iter()
            .find(|s| s.id == target_id)
            .unwrap()
            .compensation_state,
        original_model
    );
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(
        status(&s),
        flow_core::auto_compensation_live::FitStatus::Invalid
    );
    assert_eq!(
        s.active().unwrap().control_gate_groups[0].manual_gate_ids,
        vec![group.positive_gate_id.unwrap()]
    );
}
#[test]
fn failed_metadata_capacity_preserves_allocator_and_workspace() {
    let mut s = sample(10, false);
    let template = s.active().unwrap().plots[0].clone();
    for i in 1..256 {
        let mut plot = template.clone();
        plot.id = format!("existing-{i}");
        plot.order = i;
        s.samples[0].plots.push(plot);
    }
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch("apply_control_gates", request(&s))
        .unwrap_err()
        .contains("metadata limit"));
    assert_eq!(s.export_project().unwrap(), before);
}
#[test]
fn source_logicle_negative_axis_and_centered_detection_are_distinct_from_display_range() {
    let mut data = sample(200, false).samples.remove(0).original;
    data.columns[0] = (0..200)
        .map(|i| if i < 100 { -10. } else { 100. })
        .collect();
    let mut s = Session::default();
    s.add_dataset(data).unwrap();
    let p = s.dispatch("propose_control_gates", request(&s)).unwrap();
    assert_eq!(p["logicle"]["below_zero_tail"], -10.);
    assert_eq!(p["axis_bounds"][0], -20.);
    assert_eq!(p["detection_bounds"][0], -20.);
    assert!((p["detection_bounds"][1].as_f64().unwrap() - 210.).abs() < 1e-10);
    assert_eq!(p["axis_bounds"][1], 100000.);
    assert!(p["logicle"]["source_w"].as_f64().unwrap() > 0.);
    assert_eq!(
        p["stain"]["report"]["detection_bounds"],
        p["detection_bounds"]
    );
}
#[test]
fn retained_initializer_split_is_inclusive_in_both_generated_ranges() {
    let mut data = sample(10, false).samples.remove(0).original;
    data.columns[0].fill(15000.);
    let mut s = Session::default();
    s.add_dataset(data).unwrap();
    let r = request(&s);
    let p = s.dispatch("propose_control_gates", r.clone()).unwrap();
    assert_eq!(p["negative_events"], 10);
    assert_eq!(p["positive_events"], 10);
    let v = s.dispatch("apply_control_gates", r).unwrap();
    assert_eq!(v["generated_control_gates"]["negative_events"], 10);
    assert_eq!(v["generated_control_gates"]["positive_events"], 10);
}

#[test]
fn batch_with_protected_control_rejects_every_drawing_before_editing() {
    let mut s = sample(100, true);
    s.dispatch("apply_control_gates", request(&s)).unwrap();
    let group = &s.active().unwrap().control_gate_groups[0];
    let q = json!({"sample_id":s.active_id,"ids":[group.main_gate_id,group.positive_gate_id,group.negative_gate_id]});
    let before = s.view().unwrap();
    let snapshot = s.export_project().unwrap();
    let impact = s.dispatch("gate_delete_impact", q.clone()).unwrap();
    assert_eq!(impact["can_delete"], false);
    assert_eq!(impact["protected_gate_ids"].as_array().unwrap().len(), 2);
    assert!(s.dispatch("delete_gate", q).is_err());
    assert_eq!(s.export_project().unwrap(), snapshot);
    assert_eq!(s.view().unwrap(), before);
}
