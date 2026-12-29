use flow_core::{
    gates::Shape,
    logical_gates::{LogicExpression, LogicOp},
    model::synthetic_demo,
    ncf_polygon::PolygonRule,
    numerics::Transform,
    plots::PlotState,
    session::{Gate, GateDefinition, GeometricGate, LogicalGate, PlotSettings, Session},
};
use serde_json::{json, Value};

fn setup() -> Session {
    let mut s = Session::default();
    let mut d = synthetic_demo(1080);
    d.metadata.insert("PRIVATE".into(), "NOT_FOR_EXPORT".into());
    d.name = "private-file.fcs".into();
    s.add_dataset(d.clone()).unwrap();
    let a = &mut s.samples[0];
    a.display_name = Some("private-sample".into());
    let settings = PlotSettings {
        x: 0,
        y: 1,
        x_transform: Transform::Linear,
        y_transform: Transform::Linear,
        max_points: 100,
    };
    let mut plots = vec![];
    for (i, kind) in ["scatter", "density", "contour", "histogram"]
        .iter()
        .enumerate()
    {
        let mut p = PlotState::new(
            format!("source-plot-{i}"),
            format!("Graph {i}"),
            settings.clone(),
            i,
        );
        p.kind = kind.to_string();
        plots.push(p);
    }
    let polygon = |name: &str| Gate {
        id: format!("source-{name}"),
        name: name.into(),
        parent_id: None,
        definition: GateDefinition::Geometry(GeometricGate {
            x: 0,
            y: 1,
            x_transform: Transform::Linear,
            y_transform: Transform::Linear,
            owner_plot_id: Some("source-plot-0".into()),
            dynamic_axes: true,
            polygon_rule: Some(PolygonRule::NcfGridV1),
            ellipse_frame: None,
            shape: Shape::Polygon {
                vertices: vec![[0., 0.], [89999., 0.], [89999., 50000.], [0., 50000.]],
            },
        }),
    };
    let logical = Gate {
        id: "source-opposite".into(),
        name: "opposite".into(),
        parent_id: None,
        definition: GateDefinition::Logical(LogicalGate {
            logic: LogicExpression {
                op: LogicOp::Not,
                left_id: None,
                right_id: "source-parent".into(),
            },
        }),
    };
    plots[0].selected_gate_id = Some("source-sibling".into());
    plots[1].population_gate_id = Some(logical.id.clone());
    let mut child = polygon("child");
    child.parent_id = Some(logical.id.clone());
    if let GateDefinition::Geometry(g) = &mut child.definition {
        g.owner_plot_id = Some(plots[1].id.clone())
    }
    let mut frozen = polygon("frozen");
    if let GateDefinition::Geometry(g) = &mut frozen.definition {
        g.dynamic_axes = false;
        g.owner_plot_id = None;
    }
    a.gates = vec![
        polygon("parent"),
        polygon("sibling"),
        logical,
        child,
        frozen,
    ];
    a.active_plot_id = Some(plots[1].id.clone());
    a.plots = plots;
    a.sync_active_plot_aliases();
    d.columns.reverse();
    d.channels.reverse();
    d.channels[5].label = "Another marker".into();
    s.add_dataset(d.clone()).unwrap();
    d.channels[5].name = "missing".into();
    s.add_dataset(d).unwrap();
    s
}
fn template(s: &mut Session) -> Value {
    s.dispatch("export_template", json!({"sample_id":s.samples[0].id}))
        .unwrap()
}

#[test]
fn unnamed_gates_transfer_by_id_and_never_match_by_empty_name() {
    let mut s = setup();
    let target = s.samples[1].id.clone();
    for id in ["source-parent", "source-sibling"] {
        s.dispatch("set_gate", json!({"id":id,"name":""})).unwrap();
    }
    let t = template(&mut s);
    let replace = json!({"targets":[target],"mode":"replace","template":t});
    s.dispatch("apply_template", replace).unwrap();
    let gates = &s.samples[1].gates;
    assert!(gates[0].name.is_empty() && gates[1].name.is_empty());
    assert_ne!(gates[0].id, gates[1].id);
    assert_eq!(gates[2].logic().unwrap().right_id, gates[0].id);
    assert_eq!(s.samples[0].masks().unwrap(), s.samples[1].masks().unwrap());
    let before = s.export_project().unwrap();
    let by_name = json!({"targets":[target],"mode":"match","template":t});
    assert!(s
        .dispatch("apply_template", by_name)
        .unwrap_err()
        .contains("unnamed"));
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn metadata_only_reorders_channels_preserves_ncf_logic_and_frozen_gates() {
    let mut s = setup();
    let target = s.samples[1].id.clone();
    let before = s.export_project().unwrap();
    let t = template(&mut s);
    let text = t.to_string();
    for key in [
        "PRIVATE",
        "NOT_FOR_EXPORT",
        "private-file",
        "private-sample",
        "source-",
        "column_bits",
        "events",
        "statistics",
        "compensation",
        "metadata",
        "sample_id",
    ] {
        assert!(!text.contains(key), "{key}");
    }
    assert_eq!(t["channels"], json!(["FSC-A", "SSC-A"]));
    assert_eq!(t["labels"], json!(["Size", "Granularity"]));
    assert_eq!(t["gates"][0]["polygon_rule"], "ncf_grid_v1");
    assert_eq!(t["gates"][4]["dynamic_axes"], false);
    let input = json!({"targets":[target],"mode":"replace","template":t});
    let preview = s.dispatch("preview_template", input.clone()).unwrap();
    assert_eq!(
        preview["targets"][0]["label_mismatches"],
        json!([{"channel":"FSC-A","source_label":"Size","target_label":"Another marker"}])
    );
    assert_eq!(s.export_project().unwrap(), before);
    let active = s.active_id.clone();
    s.dispatch("apply_template", input).unwrap();
    assert_eq!(s.active_id, active);
    assert_eq!(s.samples[0].masks().unwrap(), s.samples[1].masks().unwrap());
    let copy = s.samples[1].plots.clone();
    assert_eq!(
        copy[1].population_gate_id.as_ref(),
        Some(&s.samples[1].gates[2].id)
    );
    assert_eq!(copy[1].settings.x, 5);
    assert_eq!(copy[1].settings.y, 4);
    assert_eq!(
        copy.iter().map(|p| p.kind.as_str()).collect::<Vec<_>>(),
        ["scatter", "density", "contour", "histogram"]
    );
    let mut restored = Session::default();
    restored
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(restored.samples[1].plots, copy);
    s.dispatch("select_sample", json!({"id":target})).unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.samples[1].plots.len(), 1);
    assert!(s.samples[1].gates.is_empty());
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.samples[1].plots, copy);
}

#[test]
fn single_includes_owner_and_logical_operands_without_siblings() {
    let mut s = setup();
    let target = s.samples[1].id.clone();
    let source = s.samples[0].id.clone();
    let t = s
        .dispatch(
            "export_template",
            json!({"sample_id":source,"plot_id":"source-plot-1"}),
        )
        .unwrap();
    assert_eq!(t["plots"].as_array().unwrap().len(), 2);
    assert_eq!(t["plots"][0]["visible"], false);
    assert_eq!(t["plots"][0]["selected_gate_id"], Value::Null);
    assert_eq!(t["plots"][1]["visible"], true);
    assert_eq!(t["gates"].as_array().unwrap().len(), 3);
    assert!(!t.to_string().contains("sibling"));
    let preview=s.dispatch("preview_template",json!({"source_id":source,"plot_id":"source-plot-1","targets":[target],"mode":"append"})).unwrap();
    assert_eq!(preview["targets"][0]["plots_after"], 3);
    let active = s.samples[1].active_plot_id.clone();
    s.dispatch(
        "apply_template",
        json!({"template":t,"targets":[target],"mode":"append"}),
    )
    .unwrap();
    assert_eq!(s.samples[1].active_plot_id, active);
    assert_eq!(s.samples[1].gates.len(), 3);
    assert_eq!(
        s.samples[0].masks().unwrap()[3],
        s.samples[1].masks().unwrap()[2]
    );
}

#[test]
fn malformed_late_and_control_failures_preserve_project_ids_and_history() {
    let mut s = setup();
    let t = template(&mut s);
    let a = s.samples[1].id.clone();
    let b = s.samples[2].id.clone();
    let before = s.export_project().unwrap();
    let history = s.edit_sequence;
    let mut invalid = vec![
        json!({"template":t,"targets":[a,b],"mode":"replace"}),
        json!({"template":t,"targets":[a,a],"mode":"append"}),
        json!({"template":t,"targets":[a]}),
        json!({"template":t,"targets":[a],"mode":"unexpected"}),
    ];
    for (key, value) in [
        ("/version", json!(200)),
        ("/plots/0/order", json!(2)),
        ("/plots/0/settings/x", json!(99)),
        ("/gates/0/id", json!("g2")),
        ("/gates/0/owner_plot_id", json!("foreign")),
        ("/gates/2/logic/right_id", json!("g3")),
        ("/gates/0/shape/vertices", json!([[0., 0.], [1., 1.]])),
    ] {
        let mut copy = t.clone();
        *copy.pointer_mut(key).unwrap() = value;
        invalid.push(json!({"template":copy,"targets":[a],"mode":"append"}));
    }
    let mut copy = t.clone();
    copy["plots"][1]["column_bits"] = json!([1, 2]);
    invalid.push(json!({"template":copy,"targets":[a],"mode":"replace"}));
    for bad in invalid {
        for cmd in ["preview_template", "apply_template"] {
            assert!(s.dispatch(cmd, bad.clone()).is_err(), "{bad}");
            assert_eq!(s.export_project().unwrap(), before);
            assert_eq!(s.edit_sequence, history);
        }
    }
    s.samples[1].compensation_control = true;
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch(
            "apply_template",
            json!({"template":t,"targets":[a],"mode":"replace"})
        )
        .is_err());
    assert!(s
        .dispatch("export_template", json!({"sample_id":a}))
        .is_err());
    assert!(s
        .dispatch(
            "set_plot_populations",
            json!({"sample_id":a,"plot_ids":[s.samples[1].plots[0].id],"gate_id":null})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn match_preserves_ids_unrelated_items_and_rejects_orphans() {
    let mut s = setup();
    let target = s.samples[0].id.clone();
    let t = template(&mut s);
    let mut partial = t.clone();
    partial["plots"].as_array_mut().unwrap().pop();
    partial["plots"][1]["settings"]["max_points"] = json!(555);
    let original = s.samples[0].plots.clone();
    let gates = s.samples[0].gates.clone();
    s.dispatch(
        "apply_template",
        json!({"template":partial,"targets":[target],"mode":"match"}),
    )
    .unwrap();
    assert_eq!(s.samples[0].plots[1].id, original[1].id);
    assert_eq!(s.samples[0].plots[1].settings.max_points, 555);
    assert_eq!(s.samples[0].plots[3], original[3]);
    assert_eq!(s.samples[0].gates, gates);
    let bad = s
        .dispatch(
            "export_template",
            json!({"sample_id":target,"plot_id":"source-plot-1"}),
        )
        .unwrap();
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch(
            "apply_template",
            json!({"template":bad,"targets":[target],"mode":"match"})
        )
        .is_err());
    let mut duplicate = t;
    duplicate["plots"][1]["name"] = duplicate["plots"][0]["name"].clone();
    assert!(s
        .dispatch(
            "apply_template",
            json!({"template":duplicate,"targets":[target],"mode":"match"})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn multi_plot_population_atomic_dynamic_updates_cycle_guards_and_single_undo() {
    let mut s = setup();
    let target = s.samples[0].id.clone();
    let before = s.export_project().unwrap();
    for input in [
        json!({"sample_id":target,"plot_ids":["source-plot-2","source-plot-0"],"gate_id":"source-opposite"}),
        json!({"sample_id":target,"plot_ids":["source-plot-2","source-plot-1"],"gate_id":"source-child"}),
        json!({"sample_id":target,"plot_ids":["source-plot-2",s.samples[1].plots[0].id],"gate_id":null}),
        json!({"sample_id":target,"plot_ids":["source-plot-1"]}),
        json!({"sample_id":target,"plot_ids":["source-plot-1","source-plot-1"],"gate_id":null}),
    ] {
        assert!(s.dispatch("set_plot_populations", input).is_err());
        assert_eq!(s.export_project().unwrap(), before);
    }
    let mut good = json!({"sample_id":target,"plot_ids":["source-plot-1","source-plot-3"],"gate_id":"source-parent"});
    let original = s.samples[0].plots.clone();
    let seq = s.edit_sequence;
    s.dispatch("set_plot_populations", good.clone()).unwrap();
    assert_eq!(s.edit_sequence, seq + 1);
    assert_eq!(
        s.samples[0].gates[3].parent_id.as_deref(),
        Some("source-parent")
    );
    let updated = s.samples[0].plots.clone();
    assert_eq!(updated[1].population_gate_id, updated[3].population_gate_id);
    s.dispatch("select_sample", json!({"id":target})).unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.samples[0].plots, original);
    assert_eq!(
        s.samples[0].gates[3].parent_id.as_deref(),
        Some("source-opposite")
    );
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.samples[0].plots, updated);
    good["gate_id"] = Value::Null;
    s.dispatch("set_plot_populations", good).unwrap();
    assert_eq!(s.samples[0].gates[3].parent_id, None);
}

#[test]
fn extended_statistics_use_finite_population_and_require_half_height_crossings() {
    let mut s = Session::default();
    let mut data = synthetic_demo(260);
    data.columns[0].fill(128.5);
    data.columns[0][0] = 0.;
    data.columns[0][1] = 256.;
    data.columns[0][2] = f32::NAN;
    data.columns[1].fill(10.);
    data.columns[2].fill(0.);
    data.columns[2][..130].fill(500.);
    data.columns[3] = (0..260).map(|i| i as f32).collect();
    s.add_dataset(data).unwrap();
    let id = s.active_id.clone();
    let input = json!({"sample_id":id,"gate_id":null});
    let base = s.dispatch("population_statistics", input.clone()).unwrap();
    assert!(base["statistics"][0].get("hpcv").is_none());
    let mut options = input.clone();
    options["hpcv"] = json!(true);
    options["percentiles"] = json!([100., 33.3, 0., 50., 33.3]);
    let view = s
        .dispatch("population_statistics", options.clone())
        .unwrap();
    assert_eq!(view["statistics"][3]["percentiles"][0], 259.);
    assert!(
        (view["statistics"][3]["percentiles"][1].as_f64().unwrap() - 259. * 0.333).abs() < 1e-8
    );
    assert_eq!(
        view["statistics"][3]["percentiles"][1],
        view["statistics"][3]["percentiles"][4]
    );
    let peak = &view["statistics"][0];
    assert_eq!(peak["percentiles"][3], peak["median"]);
    assert!(
        (peak["hpcv"].as_f64().unwrap() - 100. / (2.36 * peak["mean"].as_f64().unwrap())).abs()
            < 1e-8
    );
    for i in [1, 2, 3] {
        assert!(view["statistics"][i]["hpcv"].is_null());
    }
    for p in [json!([-1.]), json!([100.1]), json!(vec![1.; 17])] {
        options["percentiles"] = p;
        assert!(s
            .dispatch("population_statistics", options.clone())
            .is_err());
    }
    assert_eq!(s.dispatch("population_statistics", input).unwrap(), base);
}

fn gains(s: &mut Session, index: usize, values: [f64; 6]) {
    let sample = &s.samples[index];
    let channels: Vec<_> = sample
        .data()
        .channels
        .iter()
        .map(|c| c.name.clone())
        .collect();
    let input = json!({
        "sample_id": sample.id, "channels": channels,
        "expected": sample.post_gain, "gains": values,
    });
    s.dispatch("set_post_gain", input).unwrap();
}

#[test]
fn analysis_paste_and_file_share_name_mapped_gains_and_undo() {
    for file in [false, true] {
        let mut s = setup();
        let source = s.samples[0].id.clone();
        let target = s.samples[1].id.clone();
        // FL1-A is absent from all plots and gates. It must still travel
        // with this analysis. FL2-A exists only in the target adjustment.
        gains(&mut s, 0, [2., 1., 0.5, 1., 1., 1.]);
        gains(&mut s, 1, [1., 1., 1.4, 1., 3., 0.75]);
        let initial_target = s.samples[1].data().columns.clone();
        let original = s.samples[1].original.columns.clone();
        let old_plots = s.samples[1].plots.clone();
        let t = template(&mut s);
        assert_eq!(t["version"], 2);
        assert_eq!(t["channels"], json!(["FSC-A", "SSC-A", "FL1-A"]));
        assert_eq!(t["post_gain"], json!([2., 1., 0.5]));
        assert!(!t.to_string().contains("column_bits"));
        let input = if file {
            json!({"template": t, "targets": [target], "mode": "replace"})
        } else {
            json!({"source_id": source, "targets": [target], "mode": "replace"})
        };
        let old = s.export_project().unwrap();
        let preview = s.dispatch("preview_template", input.clone()).unwrap();
        assert_eq!(
            preview["targets"][0]["gain_changes"],
            json!([
                {"channel": "FSC-A", "before": 0.75, "after": 2.},
                {"channel": "SSC-A", "before": 3., "after": 1.},
                {"channel": "FL1-A", "before": 1., "after": 0.5}
            ])
        );
        assert_eq!(s.export_project().unwrap(), old);
        let before = s.edit_sequence;
        s.dispatch("apply_template", input).unwrap();
        assert_eq!(s.edit_sequence, before + 1);
        assert_eq!(s.samples[1].post_gain, Some(vec![1., 1., 1.4, 0.5, 1., 2.]));
        assert_eq!(s.samples[1].original.columns, original);
        for i in 0..3 {
            assert_eq!(
                s.samples[1].data().columns[5 - i],
                s.samples[0].data().columns[i]
            );
        }
        assert_eq!(s.samples[1].data().columns[2], initial_target[2]);
        assert_eq!(s.samples[0].masks().unwrap(), s.samples[1].masks().unwrap());
        let updated = s.samples[1].data().columns.clone();
        let updated_plots = s.samples[1].plots.clone();
        let mut opened = Session::default();
        opened.import_project(&s.export_project().unwrap()).unwrap();
        assert_eq!(opened.samples[1].data().columns, updated);
        assert_eq!(opened.samples[1].post_gain, s.samples[1].post_gain);
        s.dispatch("select_sample", json!({"id":target})).unwrap();
        s.dispatch("undo_edit", json!({})).unwrap();
        assert_eq!(s.samples[1].data().columns, initial_target);
        assert_eq!(s.samples[1].plots, old_plots);
        s.dispatch("redo_edit", json!({})).unwrap();
        assert_eq!(s.samples[1].data().columns, updated);
        assert_eq!(s.samples[1].plots, updated_plots);
    }
}

#[test]
fn legacy_and_single_plot_templates_do_not_clear_or_transfer_gain() {
    let mut s = setup();
    let t = template(&mut s);
    assert_eq!(t["version"], 1);
    assert!(t.get("post_gain").is_none());
    gains(&mut s, 0, [2., 1., 0.5, 1., 1., 1.]);
    gains(&mut s, 1, [1., 1., 1., 1., 1., 1.5]);
    let target = s.samples[1].id.clone();
    let old = s.samples[1].data().columns.clone();
    let single = s
        .dispatch(
            "export_template",
            json!({
                "sample_id":s.samples[0].id, "plot_id": "source-plot-1"
            }),
        )
        .unwrap();
    assert_eq!(single["version"], 1);
    assert!(single.get("post_gain").is_none());
    for data in [t, single] {
        let input = json!({"template": data, "targets": [target], "mode": "replace"});
        let preview = s.dispatch("preview_template", input.clone()).unwrap();
        assert_eq!(preview["targets"][0]["gain_changes"], json!([]));
        s.dispatch("apply_template", input).unwrap();
        assert_eq!(s.samples[1].data().columns, old);
    }
}

#[test]
fn gain_shape_ambiguity_artifacts_and_last_target_failure_are_atomic() {
    let mut s = setup();
    gains(&mut s, 0, [2., 1., 0.5, 1., 1., 1.]);
    let mut t = template(&mut s);
    let a = s.samples[1].id.clone();
    let b = s.samples[2].id.clone();
    let before = s.export_project().unwrap();
    let seq = s.edit_sequence;
    let mut cases = vec![];
    for invalid in [
        json!(null),
        json!([]),
        json!([2., 1.]),
        json!([2., 1., 0.]),
        json!([2., 1., -1.]),
        json!([1., 1., 1.]),
        json!([2., "0", 0.5]),
        json!([1e37, 1., 1.]),
        json!([1e-70, 1., 1.]),
    ] {
        let mut bad = t.clone();
        bad["post_gain"] = invalid;
        cases.push(bad);
    }
    let mut bad = t.clone();
    bad["version"] = json!(1);
    cases.push(bad);
    let mut bad = t.clone();
    bad["channels"][2] = json!("FSC-A");
    cases.push(bad);
    t.as_object_mut().unwrap().remove("post_gain");
    cases.push(t);
    for bad in cases {
        for cmd in ["preview_template", "apply_template"] {
            assert!(
                s.dispatch(cmd, json!({"template":bad,"targets":[a],"mode":"replace"}))
                    .is_err(),
                "{cmd} {bad}"
            );
        }
    }
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.edit_sequence, seq);

    s.samples[2].original.channels[5].name = "FSC-A".into();
    s.samples[2].original.channels[3].name = "not-FL1".into();
    let source_id = s.samples[0].id.clone();
    let input = json!({"source_id":source_id,"targets":[a,b],"mode":"append"});
    for i in 0..3 {
        if i == 1 {
            s.samples[2].original.channels[3].name = "FL1-A".into();
            s.samples[2].original.channels[1].name = "FL1-A".into();
        }
        if i == 2 {
            s.samples[2].original.channels[1].name = "FL3-A".into();
            s.samples[2].original.columns[5][0] = f32::MAX;
        }
        let before = s.export_project().unwrap();
        for cmd in ["preview_template", "apply_template"] {
            let err = s.dispatch(cmd, input.clone()).unwrap_err();
            assert!(err.contains(&b), "{err}");
            assert!(
                err.contains(["Missing target channel", "ambiguous", "precision"][i]),
                "{err}"
            );
            assert_eq!(s.export_project().unwrap(), before);
            assert_eq!(s.edit_sequence, seq);
        }
    }
}

fn annotate(s: &mut Session, index: usize, note: &str, keywords: Value) {
    let sample = &s.samples[index];
    let change = json!([{
        "id":sample.id, "source":sample.original.name, "events":sample.original.events(),
        "expected":null, "value":{"note":note,"keywords":keywords}
    }]);
    s.dispatch("set_sample_annotations", json!({"changes":change}))
        .unwrap();
}

#[test]
fn keywords_are_opt_in_for_both_export_and_apply_and_never_include_notes() {
    for with_gains in [false, true] {
        let mut s = setup();
        annotate(
            &mut s,
            0,
            "Do not copy",
            json!({"Provider":"private identity","Lot":"AB-200","Run":"研究 A"}),
        );
        let source = s.samples[0].id.clone();
        let target = s.samples[1].id.clone();
        if with_gains {
            gains(&mut s, 0, [1.25, 1., 1., 1., 1., 1.]);
        }
        let old = template(&mut s);
        assert_eq!(old["version"], if with_gains { 2 } else { 1 });
        assert!(old.get("keywords").is_none());
        let exported = s
            .dispatch(
                "export_template",
                json!({"sample_id":source,"keyword_names":["Run","Lot"]}),
            )
            .unwrap();
        assert_eq!(exported["version"], 3);
        assert_eq!(exported["keywords"], json!({"Lot":"AB-200","Run":"研究 A"}));
        assert_eq!(exported["post_gain"], old["post_gain"]);
        for private in [
            "PRIVATE",
            "Do not copy",
            "private identity",
            "Provider",
            "private-file",
            "NOT_FOR_EXPORT",
        ] {
            assert!(!exported.to_string().contains(private));
        }
        s.dispatch(
            "apply_template",
            json!({"template":exported,"mode":"replace","targets":[target]}),
        )
        .unwrap();
        assert!(s.samples[1].annotations.is_none());
        let view=s.dispatch("apply_template",json!({"template":exported,"keyword_names":["Run"],"mode":"replace","targets":[target]})).unwrap();
        assert_eq!(
            view["samples"][1]["annotations"],
            json!({"note":"","keywords":{"Run":"研究 A"}})
        );
        for invalid in [
            json!({"plot_id":"source-plot-1","sample_id":source,"keyword_names":["Run"]}),
            json!({"sample_id":source,"keyword_names":["Run","Run"]}),
            json!({"sample_id":source,"keyword_names":["PRIVATE"]}),
        ] {
            assert!(s.dispatch("export_template", invalid).is_err());
        }
    }
}

#[test]
fn keyword_preview_handles_acquisition_and_case_insensitive_conflicts_without_overwriting() {
    for rename in [false, true] {
        let mut s = setup();
        annotate(
            &mut s,
            0,
            "source note",
            json!({"Lot":"AB-200","Lot(1)":"B","run":"matched","PRIVATE":"user override","Blank":""}),
        );
        annotate(
            &mut s,
            1,
            "target note",
            json!({"lot":"old","Run":"matched","Mine":"retained"}),
        );
        let target = s.samples[1].id.clone();
        let input = json!({"source_id":s.samples[0].id,"targets":[target],"mode":"replace",
            "keyword_names":["Lot","Lot(1)","run","PRIVATE","Blank"],"rename_conflicts":rename});
        let old = s.export_project().unwrap();
        let initial = s.samples[1].annotations.clone();
        let preview = s.dispatch("preview_template", input.clone()).unwrap();
        assert_eq!(
            preview["targets"][0]["keyword_changes"],
            json!([
                {"key":"Blank","after":"Blank"},
                {"key":"Lot","after":rename.then_some("Lot(2)")},
                {"key":"Lot(1)","after":"Lot(1)"},
                {"key":"PRIVATE","after":rename.then_some("PRIVATE(1)")},
                {"key":"run","after":null}
            ])
        );
        assert!(!preview.to_string().contains("AB-200"));
        assert_eq!(s.export_project().unwrap(), old);
        s.dispatch("apply_template", input).unwrap();
        let applied = s.samples[1].annotations.clone().unwrap();
        assert_eq!(applied.note, "target note");
        assert_eq!(applied.keywords["lot"], "old");
        assert_eq!(applied.keywords["Run"], "matched");
        assert_eq!(applied.keywords["Mine"], "retained");
        assert_eq!(applied.keywords["Lot(1)"], "B");
        assert_eq!(applied.keywords["Blank"], "");
        assert_eq!(applied.keywords.len(), if rename { 7 } else { 5 });
        assert_eq!(s.samples[1].original.metadata["PRIVATE"], "NOT_FOR_EXPORT");
        if rename {
            assert_eq!(applied.keywords["Lot(2)"], "AB-200");
            assert_eq!(applied.keywords["PRIVATE(1)"], "user override");
        }
        s.dispatch("select_sample", json!({"id":target})).unwrap();
        s.dispatch("undo_edit", json!({})).unwrap();
        assert_eq!(s.samples[1].annotations, initial);
        s.dispatch("redo_edit", json!({})).unwrap();
        assert_eq!(s.samples[1].annotations, Some(applied));
    }
}

#[test]
fn bad_template_keywords_and_a_full_last_target_cannot_partially_apply() {
    let mut s = setup();
    s.samples[2].original.channels[5].name = "FSC-A".into();
    annotate(&mut s, 0, "", json!({"Lot":"A"}));
    let keys: serde_json::Map<_, _> = (0..128).map(|i| (format!("K{i}"), json!(""))).collect();
    annotate(&mut s, 2, "", Value::Object(keys));
    let before = s.export_project().unwrap();
    let seq = s.edit_sequence;
    let a = s.samples[1].id.clone();
    let b = s.samples[2].id.clone();
    let source = s.samples[0].id.clone();
    let t = template(&mut s);
    let mut cases = vec![
        json!({"source_id":source,"targets":[a,b],"keyword_names":["Lot"]}),
        json!({"source_id":source,"targets":[a],"plot_id":"source-plot-1","keyword_names":["Lot"]}),
        json!({"template":t,"mode":"replace","targets":[a],"keyword_names":["Lot"]}),
    ];
    for keywords in [
        json!({}),
        json!(null),
        json!({"$PAR":"2"}),
        json!({"Run":"A","RUN":"B"}),
        json!({"__proto__":"C"}),
        json!({"FIELD":"x".repeat(1025)}),
    ] {
        let mut bad = t.clone();
        bad["version"] = json!(3);
        bad["keywords"] = keywords;
        cases.push(json!({"template":bad,"mode":"append","targets":[a]}));
    }
    let mut bad = t.clone();
    bad["keywords"] = json!({"Lot":"id"});
    cases.push(json!({"template":bad,"mode":"append","targets":[a]}));
    for input in cases {
        for cmd in ["preview_template", "apply_template"] {
            assert!(s.dispatch(cmd, input.clone()).is_err(), "{cmd} {input}");
        }
    }
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.edit_sequence, seq);
}
fn named_fixture() -> (Session, Value) {
    let mut s = Session::default();
    let data = synthetic_demo(1080);
    for i in 0..3 {
        let mut d = data.clone();
        if i == 1 {
            d.channels.reverse();
            d.columns.reverse();
        }
        s.add_dataset(d).unwrap();
        let j = if i == 1 { 5 } else { 0 };
        let mut plot = PlotState::new(
            format!("window-{i}"),
            if i < 2 {
                "Target".into()
            } else {
                "Other".into()
            },
            PlotSettings {
                x: j,
                y: if i == 1 { 4 } else { 1 },
                x_transform: Transform::Linear,
                y_transform: Transform::Linear,
                max_points: 1024,
            },
            0,
        );
        plot.kind = if i == 0 {
            "density".into()
        } else {
            "scatter".into()
        };
        s.samples[i].active_plot_id = Some(plot.id.clone());
        s.samples[i].plots = vec![plot];
        s.samples[i].sync_active_plot_aliases();
        for name in if i == 0 {
            vec!["P1", "Added"]
        } else if i == 1 {
            vec!["P1", "Old"]
        } else {
            vec!["P1"]
        } {
            s.dispatch("add_gate",json!({"plot_id":format!("window-{i}"),"name":name,"shape":{"type":"rectangle","x_min":0.0,"x_max":40000.+100.*i as f64,"y_min":0.0,"y_max":90000.}})).unwrap();
        }
    }
    let req = json!({"source_id":s.samples[0].id,"plot_id":"window-0","mode":"plot","targets":[s.samples[1].id,s.samples[2].id]});
    (s, req)
}

#[test]
fn named_plot_matches_only_local_names_preserves_ids_gain_and_undo() {
    let (mut s, req) = named_fixture();
    gains(&mut s, 0, [1., 1., 1.1, 1., 1., 1.]);
    gains(&mut s, 1, [1., 1., 1.4, 1., 3., 0.75]);
    let before = s.export_project().unwrap();
    let initial = s
        .samples
        .iter()
        .map(|s| (s.plots.clone(), s.gates.clone(), s.post_gain.clone()))
        .collect::<Vec<_>>();
    let preview = s.dispatch("preview_template", req.clone()).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    let targets = &preview["targets"];
    assert_eq!(targets[0]["plot_change"]["target"], "window-1");
    assert_eq!(targets[0]["plot_change"]["removed"], json!(["Old"]));
    assert_eq!(targets[0]["plot_change"]["updated"], json!(["P1"]));
    assert_eq!(targets[0]["plots_after"], 1);
    assert!(targets[1]["plot_change"]["target"].is_null());
    assert_eq!(targets[1]["plots_after"], 2);
    let history = s.edit_history.len();
    s.dispatch("apply_template", req.clone()).unwrap();
    assert_eq!(s.edit_history.len(), history + 2);
    assert_eq!(s.samples[1].plots[0].id, "window-1");
    assert_eq!(s.samples[1].plots[0].kind, "density");
    assert_eq!(s.samples[1].plots[0].settings.x, 5);
    assert_eq!(s.samples[1].plots[0].settings.y, 4);
    assert_eq!(s.samples[1].gates[0].id, initial[1].1[0].id);
    assert_eq!(s.samples[1].gates[1].name, "Added");
    assert_eq!(s.samples[1].post_gain, initial[1].2);
    assert_eq!(s.samples[2].gates[0], initial[2].1[0]);
    assert_eq!(s.samples[2].plots[0], initial[2].0[0]);
    assert_eq!(s.samples[2].gates[1].name, "P1");
    assert_ne!(
        s.samples[2].gates[1].owner_plot_id(),
        s.samples[2].gates[0].owner_plot_id()
    );
    let after = s.export_project().unwrap();
    for _ in 0..2 {
        s.dispatch("undo_edit", json!({})).unwrap();
    }
    for (i, (plots, gates, gains)) in initial.iter().enumerate() {
        assert_eq!(&s.samples[i].plots, plots);
        assert_eq!(&s.samples[i].gates, gates);
        assert_eq!(&s.samples[i].post_gain, gains);
    }
    for _ in 0..2 {
        s.dispatch("redo_edit", json!({})).unwrap();
    }
    let mut reopened = Session::default();
    reopened.import_project(&after).unwrap();
    for i in 0..3 {
        assert_eq!(s.samples[i].plots, reopened.samples[i].plots);
        assert_eq!(s.samples[i].gates, reopened.samples[i].gates);
    }
    let next = s.dispatch("preview_template", req).unwrap();
    assert_eq!(next["targets"][1]["plots_after"], 2);
    assert_eq!(next["targets"][1]["gates_after"], 3);
}

#[test]
fn named_plot_never_removes_referenced_gates_or_partially_writes_a_batch() {
    let (mut s, mut req) = named_fixture();
    req["targets"].as_array_mut().unwrap().reverse();
    let child = &mut s.samples[1];
    let mut p = child.plots[0].clone();
    p.name = "Child".into();
    p.id = "p-child".into();
    p.order = 1;
    p.selected_gate_id = None;
    p.population_gate_id = Some(child.gates[1].id.clone());
    child.plots.push(p);
    let before = s.export_project().unwrap();
    for cmd in ["preview_template", "apply_template"] {
        let err = s.dispatch(cmd, req.clone()).unwrap_err();
        assert!(err.contains("Child"), "{err}");
        assert_eq!(s.export_project().unwrap(), before);
    }
    let parent = s.samples[1].gates[0].id.clone();
    s.samples[1].plots[1].population_gate_id = Some(parent.clone());
    let preview = s.dispatch("preview_template", req.clone()).unwrap();
    assert_eq!(
        preview["targets"][1]["plot_change"]["downstream"],
        json!(["Child"])
    );
    s.dispatch("apply_template", req).unwrap();
    assert_eq!(
        s.samples[1].plots[1].population_gate_id.as_ref(),
        Some(&parent)
    );
}

#[test]
fn named_plot_rejects_duplicate_targets_and_whole_analysis_inputs() {
    let (mut s, mut req) = named_fixture();
    let mut p = s.samples[1].plots[0].clone();
    p.id = "duplicate".into();
    p.order = 1;
    p.selected_gate_id = None;
    s.samples[1].plots.push(p);
    let before = s.export_project().unwrap();
    for cmd in ["preview_template", "apply_template"] {
        assert!(s
            .dispatch(cmd, req.clone())
            .unwrap_err()
            .contains("Ambiguous target name"));
    }
    req.as_object_mut().unwrap().remove("plot_id");
    assert!(s.dispatch("apply_template", req.clone()).is_err());
    req.as_object_mut().unwrap().remove("source_id");
    req["template"] = template(&mut s);
    assert!(s.dispatch("apply_template", req).is_err());
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn named_child_reuses_exact_ancestor_population_without_replacing_supporting_window() {
    let mut s = setup();
    let id = s.samples[1].id.clone();
    let req =
        json!({"source_id":s.samples[0].id,"plot_id":"source-plot-1","mode":"plot","targets":[id]});
    s.dispatch("apply_template", req.clone()).unwrap();
    assert_eq!(s.samples[1].plots.len(), 3);
    let initial = s.samples[1].gates.clone();
    let parent = s.samples[1]
        .plots
        .iter_mut()
        .find(|p| p.name == "Graph 0")
        .unwrap();
    parent.visible = true;
    parent.settings.max_points = 234;
    let original = parent.clone();
    s.dispatch("apply_template", req.clone()).unwrap();
    assert_eq!(s.samples[1].plots.len(), 3);
    assert_eq!(s.samples[1].gates, initial);
    assert!(s.samples[1].plots.contains(&original));
    let GateDefinition::Geometry(g) = &mut s.samples[1].gates[0].definition else {
        panic!()
    };
    let Shape::Polygon { vertices } = &mut g.shape else {
        panic!()
    };
    vertices[0][0] += 1.;
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch("apply_template", req)
        .unwrap_err()
        .contains("supporting population"));
    assert_eq!(before, s.export_project().unwrap());
}

#[test]
fn named_plot_is_never_a_specimen_import_mode() {
    let (mut s, _) = named_fixture();
    let before = s.export_project().unwrap();
    let doc = template(&mut s);
    let req = json!({"rows":[{"sample_id":s.samples[1].id,"mode":"plot","template":doc}]});
    for cmd in ["preview_specimen_templates", "apply_specimen_templates"] {
        assert!(s.dispatch(cmd, req.clone()).unwrap_err().contains("single source plot"));
    }
    assert_eq!(s.export_project().unwrap(), before);
}
