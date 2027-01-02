// Included from plots::incremental_tests. Synthetic only. The small preview is
// deliberately much smaller than the population used by gates and statistics.
fn ncf_polygon(high: f64) -> Shape {
    let hi = high.asinh();
    Shape::Polygon {
        vertices: vec![[-1., 7.], [hi, 7.], [hi, 9.], [-1., 9.]],
    }
}

fn ncf_branch_fixture() -> Session {
    use crate::logical_gates::{LogicExpression, LogicOp};
    use crate::numerics::Transform;
    use crate::session::LogicalGate;

    let mut data = crate::model::synthetic_demo(4096);
    for (i, x) in data.columns[2].iter_mut().enumerate() {
        *x = (i % 16) as f32;
    }
    data.columns[3].fill(8.);
    let mut session = Session::default();
    session.add_dataset(data).unwrap();
    let sample = &mut session.samples[0];
    let settings = PlotSettings {
        x: 2,
        y: 3,
        x_transform: Transform::Asinh { cofactor: 1. },
        y_transform: Transform::Linear,
        max_points: 128,
    };
    let geometry = |shape| {
        GateDefinition::Geometry(GeometricGate {
            shape,
            x: 2,
            y: 3,
            x_transform: settings.x_transform.clone(),
            y_transform: settings.y_transform.clone(),
            owner_plot_id: None,
            dynamic_axes: false,
            polygon_rule: None,
            ellipse_frame: None,
        })
    };
    let gate = |id: &str, parent: Option<&str>, definition| Gate {
        id: id.into(),
        name: id.into(),
        parent_id: parent.map(str::to_owned),
        definition,
    };
    let logic = |op, left: Option<&str>, right: &str| {
        GateDefinition::Logical(LogicalGate {
            logic: LogicExpression {
                op,
                left_id: left.map(str::to_owned),
                right_id: right.into(),
            },
        })
    };
    // Out-of-order dependencies exercise the topological walk, not list order.
    sample.gates = vec![
        gate("outside", None, logic(LogicOp::Not, None, "both")),
        gate("both", None, logic(LogicOp::And, Some("child"), "sibling")),
        gate("child", Some("parent"), geometry(ncf_branch_range(2.5))),
        gate("sibling", None, geometry(ncf_branch_range(1.5))),
        gate("parent", None, geometry(ncf_polygon(5.5))),
    ];
    sample.plots = ["all", "child", "sibling", "outside"]
        .iter()
        .enumerate()
        .map(|(i, &id)| {
            let mut p = PlotState::new(format!("plot-{id}"), id.into(), settings.clone(), i);
            if i == 0 {
                p.selected_gate_id = Some("both".into());
            } else {
                p.population_gate_id = Some(id.into());
            }
            p
        })
        .collect();
    sample.active_plot_id = Some("plot-all".into());
    sample.sync_active_plot_aliases();
    validate_metadata(
        sample.data(),
        &sample.gates,
        &sample.plots,
        sample.active_plot_id.as_deref(),
    )
    .unwrap();
    session
}

fn ncf_branch_range(low: f64) -> Shape {
    Shape::Range {
        min: low.asinh(),
        max: 15.5_f64.asinh(),
    }
}

#[test]
fn gate_drag_without_channel_rows_keeps_exact_counts_and_full_commit() {
    let mut s = ncf_branch_fixture();
    let original = s.view().unwrap();
    let project = s.export_project().unwrap();
    let mut cache = PreviousView::capture(&s, &original, None).unwrap();
    cache.deltas = true;
    let payload = json!({"id":"parent", "shape":ncf_polygon(11.5)});
    let mut moving = payload.clone();
    moving["omit_statistics"] = json!(true);
    let preview = s.dispatch_gate("preview_gate", moving.clone(), Some(&cache)).unwrap();
    assert_eq!(preview["statistics"], json!([]));
    let generation = cache.axes.borrow().1.clone().unwrap();
    assert!(generation.preview_statistics.get().is_none());
    assert_eq!(s.export_project().unwrap(), project);
    assert_eq!(s.view().unwrap(), original);
    moving["omit_statistics"] = json!("true");
    assert!(s.dispatch_gate("preview_gate", moving, Some(&cache)).is_err());
    let accepted = cache.dispatch(&mut s, "set_gate", payload).unwrap();
    assert_eq!(accepted["plot_views"], preview["plot_views"]);
    assert_eq!(accepted["gates"], preview["gates"]);
    assert_ne!(accepted["statistics"], original["statistics"]);
    assert_eq!(accepted["statistics"], s.view().unwrap()["statistics"]);
    assert_eq!(generation.masks, s.samples[0].masks().unwrap());
}

#[test]
fn preview_statistics_follow_the_exact_gate_tree_without_advancing_the_accepted_view() {
    let mut s = ncf_branch_fixture();
    let original = s.view().unwrap();
    let project = s.export_project().unwrap();
    let mut cache = PreviousView::capture(&s, &original, None).unwrap();
    cache.deltas = true;
    let payload = json!({"id":"parent", "shape":ncf_polygon(11.5)});
    let preview = s.dispatch_gate("preview_gate", payload.clone(), Some(&cache)).unwrap();
    assert_eq!(s.export_project().unwrap(), project);
    assert_eq!(s.view().unwrap(), original);
    let query = json!({"sample_id":s.samples[0].id,"gate_id":"both"});
    assert_eq!(cache.dispatch(&mut s, "population_statistics", query).unwrap()["statistics"],
        original["statistics"]);
    let generation = cache.axes.borrow().1.clone().unwrap();
    let (scope, rows) = generation.preview_statistics.get().unwrap();
    assert_eq!(scope, "both");
    assert_eq!(rows, preview["statistics"].as_array().unwrap());
    assert_ne!(preview["statistics"], original["statistics"]);
    let accepted = cache.dispatch(&mut s, "set_gate", payload).unwrap();
    assert!(std::rc::Rc::ptr_eq(&generation, cache.axes.borrow().1.as_ref().unwrap()));
    assert_eq!(generation.masks, s.samples[0].masks().unwrap());
    assert_eq!(accepted["statistics"], preview["statistics"]);
    assert_eq!(accepted["statistics"], s.view().unwrap()["statistics"]);
    assert_ne!(accepted["edit_history"], original["edit_history"]);
    cache = PreviousView::capture(&s, &accepted, Some(cache)).unwrap();
    let undo = cache.dispatch(&mut s, "undo_edit", json!({})).unwrap();
    assert!(cache.axes.borrow().1.is_none());
    assert_eq!(undo["statistics"], original["statistics"]);
    cache = PreviousView::capture(&s, &undo, Some(cache)).unwrap();
    let redo = cache.dispatch(&mut s, "redo_edit", json!({})).unwrap();
    assert_eq!(redo["statistics"], accepted["statistics"]);
}

#[test]
fn same_size_different_members_cannot_inherit_preview_statistics() {
    let mut s = ncf_branch_fixture();
    let mut cache = PreviousView::capture(&s, &s.view().unwrap(), None).unwrap();
    let payload = |lo: f64, hi: f64| {
        let (a, b) = (lo.asinh(), hi.asinh());
        json!({"id":"parent", "shape":Shape::Polygon {
            vertices:vec![[a, 7.],[b, 7.],[b, 9.],[a, 9.]]
        }})
    };
    let preview = s.dispatch_gate("preview_gate", payload(2.5, 9.5), Some(&cache)).unwrap();
    let accepted = cache.dispatch(&mut s, "set_gate", payload(3.5, 10.5)).unwrap();
    assert_eq!(preview["statistics"][2]["count"], accepted["statistics"][2]["count"]);
    assert_ne!(preview["statistics"][2]["median"], accepted["statistics"][2]["median"]);
    assert_eq!(accepted["statistics"], s.view().unwrap()["statistics"]);
    assert!(cache.axes.borrow().1.as_ref().unwrap().preview_statistics.get().is_none());
    assert_eq!(cache.axes.borrow().1.as_ref().unwrap().masks, s.samples[0].masks().unwrap());
    cache = PreviousView::capture(&s, &accepted, Some(cache)).unwrap();
    let renamed = cache.dispatch(&mut s, "set_gate", json!({"id":"parent","name":"P1"})).unwrap();
    let fresh = s.view().unwrap();
    assert_eq!(renamed["gates"], fresh["gates"]);
    assert_eq!(renamed["statistics"], fresh["statistics"]);
    assert_eq!(renamed["gates"][4]["name"], "P1");
    assert!(renamed["plot_views"].as_array().unwrap().iter().all(|v| v["data"]["reuse_plot"] == true));
}

#[test]
fn dense_gate_summary_matches_full_mask_in_acquisition_order() {
    let mut s = ncf_branch_fixture();
    let sample = &mut s.samples[0];
    sample.original.columns[0][4] = f32::NAN;
    sample.original.columns[0][7] = f32::INFINITY;
    sample.original.columns[1][3] = -0.;
    for high in [7.5, 8.5, 11.5, 12.5] {
        sample.gates[4].geometry_mut().unwrap().shape = ncf_polygon(high);
        let current = evaluate_membership(sample.data(), &sample.gates, None).unwrap();
        let actual = population_queries::channel_statistics(sample, Some("parent"), Some(&current)).unwrap();
        let mask = current.masks[4].as_slice().unwrap();
        for (row, column) in actual.iter().zip(&sample.data().columns) {
            let expected = json!(stats::compute_stats(column, Some(mask)).unwrap());
            for (key, value) in expected.as_object().unwrap() {
                assert_eq!(row[key], *value, "{key} at {high}");
            }
        }
    }
}

#[test]
fn scale_counts_follow_sparse_rows_and_fresh_dense_masks_after_parent_edits() {
    let mut s = ncf_branch_fixture();
    let id = s.samples[0].id.clone();
    let child = &mut s.samples[0].plots[1];
    child.axis_ranges.x = Some([3., 5.]);
    child.axis_ranges.y = Some([7., 8.]);
    let mut cache = PreviousView::capture(&s, &s.view().unwrap(), None).unwrap();
    // Each 16-event cycle contributes 3..=6 then 3..=10. The most recent
    // 201 ranks include one extra event on the clipped high side each time.
    for (high, sparse, total, outside, latest) in [
        (6.5, true, 1024, 256, 51),
        (10.5, false, 2048, 1280, 126),
    ] {
        cache.deltas = true;
        let delta = cache
            .dispatch(
                &mut s,
                "set_gate",
                json!({"id": "parent", "shape": ncf_polygon(high)}),
            )
            .unwrap();
        assert_eq!(
            delta["plot_views"][1]["data"]["scale_counts"],
            json!({"total": total, "outside": outside})
        );
        cache = PreviousView::capture(&s, &delta, Some(cache)).unwrap();
        let has_index = cache.axes.borrow().1.as_ref().unwrap().rows_for(Some("child")).is_some();
        assert_eq!(has_index, sparse);
        let req = json!({"sample_id": id, "plot_id": "plot-child", "count": 201});
        let tail = cache.dispatch(&mut s, "recent_plot", req.clone()).unwrap();
        assert_eq!(tail["scale_counts"], json!({"total": 201, "outside": latest}));
        assert_eq!(tail, s.dispatch("recent_plot", req).unwrap());
    }
}

#[test]
fn ncf_cache_updates_only_affected_branches_and_logical_descendants() {
    let mut s = ncf_branch_fixture();
    let mut view = s.view().unwrap();
    let mut cache = PreviousView::capture(&s, &view, None).unwrap();
    assert_eq!(view["statistics"][2]["count"], 3 * 256);
    for (id, shape, stable, reused, count) in [
        (
            "parent",
            ncf_polygon(11.5),
            vec!["sibling"],
            vec!["plot-all", "plot-sibling"],
            9,
        ),
        (
            "sibling",
            ncf_branch_range(7.5),
            vec!["child", "parent"],
            vec!["plot-all", "plot-child"],
            4,
        ),
        (
            "sibling",
            ncf_branch_range(7.5),
            vec!["child", "parent", "sibling", "both", "outside"],
            vec!["plot-all", "plot-child", "plot-sibling", "plot-outside"],
            4,
        ),
        (
            "parent",
            ncf_polygon(4.5),
            vec!["sibling"],
            vec!["plot-all", "plot-sibling"],
            0,
        ),
    ] {
        let before = s.active().unwrap().gates.clone();
        cache.deltas = true;
        let mut delta = cache
            .dispatch(&mut s, "set_gate", json!({"id":id,"shape":shape}))
            .unwrap();
        let sample = s.active().unwrap();
        assert_eq!(
            stable_membership(&before, &sample.gates).unwrap(),
            stable.into_iter().collect::<HashSet<_>>()
        );
        cache = PreviousView::capture(&s, &delta, Some(cache)).unwrap();
        // Compare every event, including those absent from the rendered preview.
        assert_eq!(
            cache.axes.borrow().1.as_ref().unwrap().masks,
            sample.masks().unwrap()
        );
        assert_eq!(delta["statistics"][2]["count"], count * 256);
        for item in delta["plot_views"].as_array_mut().unwrap() {
            let key = item["id"].as_str().unwrap();
            let should_reuse = reused.contains(&key);
            assert_eq!(
                item["data"]["reuse_plot"] == true,
                should_reuse,
                "{id} / {key}"
            );
            if !should_reuse {
                continue;
            }
            let mut prior = view["plot_views"]
                .as_array()
                .unwrap()
                .iter()
                .find(|old| old["id"] == key)
                .unwrap()["data"]
                .clone();
            if let Some(flags) = item["data"]["membership"].as_str() {
                let points = prior["points"].as_array_mut().unwrap();
                assert_eq!(points.len(), flags.len());
                for (p, bit) in points.iter_mut().zip(flags.bytes()) {
                    p[2] = json!(bit == b'1');
                }
            }
            item["data"] = prior;
        }
        assert_eq!(delta["plot"]["reuse_plot"], true);
        delta["plot"] = delta["plot_views"][0]["data"].clone();
        assert_eq!(
            delta,
            s.view().unwrap(),
            "expanded delta after changing {id}"
        );
        view = delta;
    }
}

#[test]
fn ncf_cache_invalidates_axes_membership_and_stats_for_layer_changes() {
    let mut s = ncf_branch_fixture();
    let mut cache = PreviousView::capture(&s, &s.view().unwrap(), None).unwrap();
    let mut high = 14.5;
    for (command, payload) in [
        (
            "compensate",
            json!({"channels":[2,3],"matrix":[[1.,0.25],[0.,1.]],"method":"compensation"}),
        ),
        ("undo_compensation", json!({})),
        ("redo_compensation", json!({})),
        ("reset_compensation", json!({})),
    ] {
        let warm = cache
            .dispatch(
                &mut s,
                "set_gate",
                json!({"id":"parent","shape":ncf_polygon(high)}),
            )
            .unwrap();
        cache = PreviousView::capture(&s, &warm, Some(cache)).unwrap();
        assert!(!cache.axes.borrow().0.is_empty());
        assert!(cache.axes.borrow().1.is_some());
        assert!(!cache.statistics.is_empty());
        let before = s.active().unwrap().masks().unwrap();
        let full = cache.dispatch(&mut s, command, payload).unwrap();
        assert!(cache.axes.borrow().0.is_empty());
        assert!(cache.axes.borrow().1.is_none());
        assert!(cache.statistics.is_empty());
        assert_ne!(before, s.active().unwrap().masks().unwrap(), "{command}");
        assert_eq!(full, s.view().unwrap(), "{command}");
        cache = PreviousView::capture(&s, &full, Some(cache)).unwrap();
        high -= 1.;
    }
}

#[test]
fn ncf_cache_does_not_cross_samples_or_accept_cycles() {
    let s = ncf_branch_fixture();
    let sample = s.active().unwrap();
    let mut axes = GateAxes::default();
    let mut gates = sample.gates.clone();
    let first = evaluate_masks(sample.data(), &gates, Some(("a", &mut axes))).unwrap();
    let mut second = sample.data().clone();
    second.columns[2].fill(0.);
    let other = evaluate_masks(&second, &gates, Some(("b", &mut axes))).unwrap();
    assert_ne!(first, other);
    assert_eq!(other, gate_masks(&second, &gates).unwrap());
    gates.swap(3, 4);
    let moved = evaluate_masks(&second, &gates, Some(("b", &mut axes))).unwrap();
    assert_eq!(moved, gate_masks(&second, &gates).unwrap());
    gates[3].parent_id = Some("both".into());
    assert!(evaluate_masks(&second, &gates, Some(("b", &mut axes))).is_err());
}

#[test]
fn ncf_cache_viewport_drag_preserves_masks_and_failed_layer_edit_discards_cache() {
    let mut s = ncf_branch_fixture();
    let mut cache = PreviousView::capture(&s, &s.view().unwrap(), None).unwrap();
    let warm = cache
        .dispatch(
            &mut s,
            "set_gate",
            json!({"id":"parent","shape":ncf_polygon(9.5)}),
        )
        .unwrap();
    cache = PreviousView::capture(&s, &warm, Some(cache)).unwrap();
    let before = s.view().unwrap();
    let masks = s.active().unwrap().masks().unwrap();
    let payload = json!({"plot_id":"plot-all", "local_viewport":true,
        "settings":before["settings"], "display_ranges":{"x":[1.0,2.0]}});
    let delta = cache.dispatch(&mut s, "set_plot_axes", payload).unwrap();
    assert_ne!(delta["plot"]["bounds"], before["plot"]["bounds"]);
    assert_eq!(delta["plot"], s.view().unwrap()["plot"]);
    assert_eq!(delta["statistics"], before["statistics"]);
    assert_eq!(delta["gates"], before["gates"]);
    assert_eq!(cache.axes.borrow().1.as_ref().unwrap().masks, masks);
    assert_eq!(s.active().unwrap().masks().unwrap(), masks);
    cache = PreviousView::capture(&s, &delta, Some(cache)).unwrap();
    let invalid = json!({"channels":[2,3],"matrix":[[1.]],"method":"compensation"});
    assert!(cache.dispatch(&mut s, "compensate", invalid).is_err());
    assert!(cache.axes.borrow().0.is_empty());
    assert!(cache.axes.borrow().1.is_none());
    assert!(cache.statistics.is_empty());
    assert_eq!(s.active().unwrap().masks().unwrap(), masks);
}

#[test]
fn ncf_grid_is_explicit_and_versioned_per_polygon() {
    use crate::ncf_polygon::PolygonRule::NcfGridV1;
    let mut s = ncf_branch_fixture();
    let old = s.export_project().unwrap();
    assert!(!old.contains("polygon_rule"));
    let original = s.samples[0].gates.clone();
    let gates = &mut s.samples[0].gates;
    gates[4].geometry_mut().unwrap().polygon_rule = Some(NcfGridV1);
    let stable = stable_membership(&original, gates).unwrap();
    assert_eq!(stable.len(), 1);
    assert!(stable.contains("sibling"));
    let text = s.export_project().unwrap();
    let mut project: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(project["version"], 71);
    let mut restored = Session::default();
    restored.import_project(&text).unwrap();
    assert_eq!(restored.samples[0].gates, s.samples[0].gates);
    project["version"] = json!(70);
    assert!(restored.import_project(&project.to_string()).is_err());
    project["version"] = json!(71);
    project["session"]["samples"][0]["gates"][2]["polygon_rule"] = json!("ncf_grid_v1");
    assert!(restored.import_project(&project.to_string()).is_err());
    restored.import_project(&old).unwrap();
    assert_eq!(restored.samples[0].gates, original);
}

#[test]
fn compact_review_project_rebuilds_compensation_without_altering_open_session() {
    let mut s = ncf_branch_fixture();
    let sample = &mut s.samples[0];
    sample.original.metadata.insert("FLOWFORGE_NCF_SD".into(), "42".into());
    sample.original.metadata.insert("FLOWFORGE_NCF_SC".into(), "43".into());
    sample.gates[4].geometry_mut().unwrap().polygon_rule =
        Some(crate::ncf_polygon::PolygonRule::NcfGridV1);
    s.dispatch("compensate",
        json!({"channels":[2,3],"matrix":[[1.,0.25],[0.,1.]],"method":"compensation"}))
        .unwrap();
    let before = s.export_project().unwrap();
    let compact = s.export_review_project().unwrap();
    assert!(compact.len() < before.len());
    assert_eq!(s.export_project().unwrap(), before);
    let mut copy = Session::default();
    copy.import_project(&compact).unwrap();
    assert_eq!(copy.export_project().unwrap(), before);
    assert_eq!(copy.export_events("fcs", true).unwrap(), s.export_events("fcs", true).unwrap());
}

#[test]
fn sparse_children_and_logicle_previews_match_full_evaluation_across_layer_changes() {
    use crate::numerics::Transform;
    let mut s = ncf_branch_fixture();
    let sample = &mut s.samples[0];
    let polygon = |hi| Shape::Polygon {
        vertices: vec![[-1., 7.], [hi, 7.], [hi, 9.], [-1., 9.]],
    };
    let parent = sample.gates[4].geometry_mut().unwrap();
    parent.x_transform = Transform::Linear;
    parent.polygon_rule = Some(crate::ncf_polygon::PolygonRule::NcfGridV1);
    parent.shape = polygon(5.5);
    let child = sample.gates[2].geometry_mut().unwrap();
    child.x_transform = Transform::Linear;
    child.shape = Shape::Rectangle {
        x_min: 1.,
        x_max: 10.,
        y_min: 7.,
        y_max: 9.,
    };
    let plot = &mut sample.plots[1];
    plot.settings.x = 0;
    plot.settings.y = 1;
    let axis = |w| Transform::Logicle { t: 262_144., w, m: 4.5, a: 0. };
    plot.settings.x_transform = axis(0.5);
    plot.settings.y_transform = axis(0.7);
    sample.active_plot_id = Some("plot-child".into());
    sample.sync_active_plot_aliases();
    let mut cache = PreviousView::capture(&s, &s.view().unwrap(), None).unwrap();
    // Cross the sparse cutoff in each direction, including an empty child.
    for high in [2.5, 7.5, 3.5, 0.5, 2.5] {
        cache.deltas = true;
        let delta = cache.dispatch(
            &mut s, "set_gate", json!({"id":"parent","shape":polygon(high)}),
        ).unwrap();
        let full = s.view().unwrap();
        assert_eq!(delta["statistics"], full["statistics"]);
        assert_eq!(delta["gates"], full["gates"]);
        assert_eq!(delta["plot_views"][1], full["plot_views"][1]);
        cache = PreviousView::capture(&s, &delta, Some(cache)).unwrap();
        let axes = cache.axes.borrow();
        let indexed = axes.1.as_ref().unwrap();
        assert_eq!(indexed.masks, s.active().unwrap().masks().unwrap());
        for (mask, indices) in indexed.masks.iter().zip(&indexed.rows) {
            if let Some(indices) = indices {
                let expected: Vec<_> = mask.as_slice().unwrap().iter().enumerate()
                    .filter_map(|(i, &member)| member.then_some(i)).collect();
                assert_eq!(*indices, expected);
            }
        }
        assert_eq!(indexed.rows[4].is_some(), high < 4.);
        assert_eq!(indexed.rows[2].is_some(), high < 4.);
        assert_eq!(axes.2.transforms.len(), 2);
        assert!(!axes.2.values.is_empty());
    }
    for command in ["undo_edit", "redo_edit"] {
        let saved = cache.axes.borrow().2.values.clone();
        assert!(!saved.is_empty());
        let full = cache.dispatch(&mut s, command, json!({})).unwrap();
        assert_eq!(full, s.view().unwrap());
        assert_eq!(cache.axes.borrow().2.values, saved);
        assert!(cache.axes.borrow().0.is_empty());
        assert!(cache.axes.borrow().1.is_none());
        assert!(cache.statistics.is_empty());
        cache = PreviousView::capture(&s, &full, Some(cache)).unwrap();
    }
    let full = cache.dispatch(
        &mut s, "compensate",
        json!({"channels":[2,3],"matrix":[[1.,0.25],[0.,1.]],"method":"compensation"}),
    ).unwrap();
    assert!(cache.axes.borrow().2.values.is_empty());
    assert!(cache.axes.borrow().2.transforms.is_empty());
    assert_eq!(full, s.view().unwrap());
}

#[test]
fn logicle_preview_cache_preserves_raw_bits_and_distinct_scale_parameters() {
    use crate::numerics::Transform;
    let mut cache = PlotProjections::default();
    let values = [
        -0.0f32, 0., 1., f32::NAN, f32::INFINITY, f32::NEG_INFINITY,
        f32::from_bits(1.0f32.to_bits() + 1), -490., f32::MAX,
    ];
    for (i, w) in [0.5, 0.7, 0.5].into_iter().enumerate() {
        let transform = Transform::Logicle { t: 262_144., w, m: 4.5, a: 0. };
        let kernel = transform.prepare().unwrap();
        let idx = cache.register(&transform, &kernel, &values, &[0, 1, 3, 4]);
        assert_eq!(idx, Some((i % 2) as u32));
        for zero in [-0.0f32, 0.] {
            assert!(cache.values.contains_key(&(idx.unwrap(), zero.to_bits())));
        }
        for _ in 0..2 {
            for v in values {
                let expected = kernel.forward(v as f64).ok().map(f64::to_bits);
                assert_eq!(cache.project(idx, &kernel, v).map(f64::to_bits), expected);
            }
        }
    }
}

#[test]
fn logicle_preview_distinguishes_signed_zero_scale_parameters() {
    use crate::numerics::Transform;
    let mut cache = PlotProjections::default();
    for sign in [0.0f64, -0.0, 0.] {
        let transform = Transform::Logicle { t: 262_144., w: sign, m: 4.5, a: sign };
        let kernel = transform.prepare().unwrap();
        let index = cache.register(&transform, &kernel, &[0.], &[0]);
        assert_eq!(
            cache.project(index, &kernel, 0.).unwrap().to_bits(),
            kernel.forward(0.).unwrap().to_bits()
        );
    }
}
