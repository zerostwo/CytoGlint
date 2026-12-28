use flow_core::{
    gates::Shape,
    logical_gates::{LogicExpression, LogicOp},
    model::synthetic_demo,
    ncf_polygon::PolygonRule,
    numerics::Transform,
    session::{Gate, GateDefinition, GeometricGate, LogicalGate, Session},
};
use serde_json::{json, Value};

fn range(id: &str, parent: Option<&str>, min: f64, max: f64) -> Gate {
    Gate {
        id: id.into(),
        name: id.into(),
        parent_id: parent.map(str::to_string),
        definition: GateDefinition::Geometry(GeometricGate {
            x: 2,
            y: 3,
            x_transform: Transform::Linear,
            y_transform: Transform::Linear,
            owner_plot_id: None,
            dynamic_axes: false,
            ellipse_frame: None,
            polygon_rule: None,
            shape: Shape::Range { min, max },
        }),
    }
}

fn setup() -> (Session, String) {
    let mut s = Session::default();
    let mut data = synthetic_demo(4096);
    for (i, v) in data.columns[2].iter_mut().enumerate() {
        *v = (i % 16) as f32;
    }
    data.columns[3].fill(8.);
    data.columns[4][3] = f32::NAN;
    s.add_dataset(data).unwrap();
    let sample = &mut s.samples[0];
    let id = sample.id.clone();
    sample.gates = vec![
        range("parent", None, 1., 6.),
        range("child", Some("parent"), 3., 9.),
        range("empty", None, 19., 34.),
        Gate {
            id: "outside".into(),
            name: "outside".into(),
            parent_id: None,
            definition: GateDefinition::Logical(LogicalGate {
                logic: LogicExpression {
                    op: LogicOp::Not,
                    left_id: None,
                    right_id: "parent".into(),
                },
            }),
        },
    ];
    sample.plots[0].settings.max_points = 100;
    sample.plots[0].selected_gate_id = Some("child".into());
    sample.sync_active_plot_aliases();
    (s, id)
}
fn stats(s: &mut Session, id: &str, gate: Option<&str>) -> Value {
    s.dispatch(
        "population_statistics",
        json!({"sample_id":id,"gate_id":gate}),
    )
    .unwrap()
}

#[test]
fn inactive_full_channel_stats_equal_the_active_panel_and_all_events_do_not_follow_selection() {
    let (mut s, id) = setup();
    let v = s.view().unwrap();
    assert!(
        v["plot_views"][0]["data"]["indices"]
            .as_array()
            .unwrap()
            .len()
            <= 100
    );
    s.add_dataset(synthetic_demo(321)).unwrap();
    let before = s.export_project().unwrap();
    let active = s.view().unwrap();
    assert_ne!(active["active_id"], id);
    let child = stats(&mut s, &id, Some("child"));
    assert_eq!(child["statistics"], v["statistics"]);
    assert_eq!(child["count"], 1024);
    assert!((child["statistics"][2]["mean"].as_f64().unwrap() - 4.5).abs() < 1e-12);
    assert_eq!(child["statistics"][4]["valid_count"], 1023);
    assert_eq!(stats(&mut s, &id, None)["count"], 4096);
    assert_eq!(stats(&mut s, &id, Some("outside"))["count"], 2560);
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.view().unwrap(), active);
}

#[test]
fn display_masks_keep_rendered_row_order_and_low_bit_first_with_non_aligned_tails() {
    let (mut s, id) = setup();
    let v = s.view().unwrap();
    let mut rows = v["plot_views"][0]["data"]["indices"]
        .as_array()
        .unwrap()
        .clone();
    rows.extend([json!(15), json!(3), json!(3)]);
    let q = json!({"sample_id":id,"indices":rows,"gate_ids":["parent","child","empty","outside","child"]});
    let result = s.dispatch("gate_display_masks", q).unwrap();
    assert_eq!(result["indices_count"], rows.len());
    assert_eq!(result["masks"].as_object().unwrap().len(), 4);
    for (i, row) in rows.iter().enumerate() {
        let x = row.as_u64().unwrap() % 16;
        let parent = (1..=6).contains(&x);
        for (name, expected) in [
            ("parent", parent),
            ("child", (3..=6).contains(&x)),
            ("empty", false),
            ("outside", !parent),
        ] {
            let mask = result["masks"][name].as_str().unwrap();
            assert_eq!(mask.len(), rows.len().div_ceil(4));
            let digit = mask.as_bytes()[i / 4] as char;
            assert_eq!(digit.to_digit(16).unwrap() & (1 << (i % 4)) != 0, expected);
        }
    }
    let result=s.dispatch("gate_display_masks",json!({"sample_id":id,"indices":[0,3,5,6,1,8,0],"gate_ids":["parent","child","outside"]})).unwrap();
    assert_eq!(
        result["masks"],
        json!({"parent":"e1","child":"e0","outside":"16"})
    );
}

#[test]
fn missing_channels_and_populations_are_distinct_from_empty_populations() {
    let (mut s, id) = setup();
    let mut working = s.samples[0].data().clone();
    working.columns[4].clear();
    working.unavailable_channels.insert(4, "No output".into());
    s.samples[0].working = Some(working);
    let mut missing = range("missing", None, 1., 3.);
    missing.geometry_mut().unwrap().x = 4;
    s.samples[0].gates.push(missing);
    let missing = stats(&mut s, &id, Some("missing"));
    assert_eq!(missing["available"], false);
    assert!(missing["count"].is_null());
    assert!(missing["unavailable_reason"].is_string());
    assert!(missing["statistics"]
        .as_array()
        .unwrap()
        .iter()
        .all(|row| row["available"] == false && row["count"].is_null()));
    let empty = stats(&mut s, &id, Some("empty"));
    assert_eq!(empty["count"], 0);
    assert_eq!(empty["available"], true);
    assert_eq!(empty["statistics"][4]["available"], false);
    let q = json!({"sample_id":id,"indices":[4,2,0],"gate_ids":["missing","empty"]});
    assert_eq!(
        s.dispatch("gate_display_masks", q).unwrap()["masks"],
        json!({"empty":"0"})
    );
}

#[test]
fn ncf_grid_descendants_use_the_same_separate_compatibility_summary() {
    let (mut s, id) = setup();
    let parent = s.samples[0].gates[0].geometry_mut().unwrap();
    parent.polygon_rule = Some(PolygonRule::NcfGridV1);
    parent.shape = Shape::Polygon {
        vertices: vec![[0.5, 7.], [6.5, 7.], [6.5, 9.], [0.5, 9.]],
    };
    let reference = s.view().unwrap();
    let result = stats(&mut s, &id, Some("child"));
    assert_eq!(result["statistics"], reference["statistics"]);
    assert!(result["statistics"][2]["ncf_156"].is_object());
    assert!(stats(&mut s, &id, None)["statistics"][2]["ncf_156"].is_null());
}

#[test]
fn validation_rejects_stale_ids_and_invalid_requests_without_changing_state() {
    let (mut s, id) = setup();
    let before = s.export_project().unwrap();
    for b in [
        json!({"sample_id":id}),
        json!({"sample_id":"other","gate_id":null}),
        json!({"sample_id":id,"gate_id":"other"}),
        json!({"sample_id":id,"gate_id":null,"extra":1}),
    ] {
        assert!(s.dispatch("population_statistics", b).is_err());
    }
    let many: Vec<String> = (0..257).map(|i| format!("g{i}")).collect();
    for b in [
        json!({"sample_id":id,"gate_ids":["other"],"indices":[3]}),
        json!({"sample_id":"stale","gate_ids":[],"indices":[0]}),
        json!({"sample_id":id,"gate_ids":["parent"],"indices":[4096]}),
        json!({"sample_id":id,"gate_ids":["parent"],"indices":[-1]}),
        json!({"sample_id":id,"gate_ids":["parent"],"indices":[0.25]}),
        json!({"sample_id":id,"gate_ids":["parent"],"indices":vec![0;80001]}),
        json!({"sample_id":id,"gate_ids":many,"indices":[]}),
    ] {
        assert!(s.dispatch("gate_display_masks", b).is_err());
    }
    let ok = s
        .dispatch(
            "gate_display_masks",
            json!({"sample_id":id,"gate_ids":["parent"],"indices":vec![1;80000]}),
        )
        .unwrap();
    assert_eq!(ok["masks"]["parent"], "f".repeat(20000));
    assert_eq!(s.export_project().unwrap(), before);
}

fn recent_fixture(kind: &str) -> (Session, Value) {
    let (mut s, sample_id) = setup();
    let sample = &mut s.samples[0];
    // Acquisition rank and intensity order deliberately differ.
    sample.original.columns[0] = (0..4096).map(|i| (4097 - i) as f32).collect();
    sample.original.columns[1] = (0..4096).map(|i| (i % 23 + 1) as f32).collect();
    let plot = &mut sample.plots[0];
    plot.population_gate_id = Some("parent".into());
    plot.kind = kind.into();
    plot.settings.x = 0;
    plot.settings.y = 1;
    plot.settings.x_transform = Transform::Asinh { cofactor: 5. };
    plot.settings.y_transform = Transform::Linear;
    let req = json!({"sample_id":sample_id,"plot_id":plot.id});
    sample.sync_active_plot_aliases();
    (s, req)
}

#[test]
fn recent_uses_parent_acquisition_ranks_and_full_viewport_before_sampling() {
    for kind in ["scatter", "density", "contour"] {
        let (mut s, mut q) = recent_fixture(kind);
        let before = s.view().unwrap();
        let snapshot = s.export_project().unwrap();
        let full = &before["plot_views"][0]["data"];
        let rows = (0..4096usize)
            .filter(|i| (1..=6).contains(&(i % 16)))
            .collect::<Vec<_>>();
        assert_eq!(full["population_total"], rows.len());
        q["count"] = json!(11);
        let r = s.dispatch("recent_plot", q.clone()).unwrap();
        assert_eq!(r["full_population_total"], rows.len());
        assert_eq!(r["population_total"], 11);
        assert_eq!(r["indices"], json!(&rows[rows.len() - 11..]));
        assert_eq!(r["shown"], 11);
        for key in [
            "bounds",
            "raw_bounds",
            "axis_ticks",
            "compact_axis_ticks",
            "total",
            "sample_total",
        ] {
            assert_eq!(r[key], full[key], "{kind} {key}");
        }
        for (point, &index) in r["points"]
            .as_array()
            .unwrap()
            .iter()
            .zip(&rows[rows.len() - 11..])
        {
            assert_eq!(point[2], index % 16 >= 3);
            assert_eq!(point[1], (index % 23 + 1) as f64);
            assert_eq!(point[0], ((4097 - index) as f64 / 5.).asinh());
        }
        q.as_object_mut().unwrap().remove("count");
        q["percent"] = json!(10.);
        let r = s.dispatch("recent_plot", q.clone()).unwrap();
        let expected = rows.len().div_ceil(10);
        assert_eq!(r["population_total"], expected);
        assert_eq!(r["shown"], 100);
        let tail = &rows[rows.len() - expected..];
        let preview = flow_core::session::preview_indices(expected, 100)
            .into_iter()
            .map(|rank| tail[rank])
            .collect::<Vec<_>>();
        assert_eq!(r["indices"], json!(preview));
        if kind == "contour" {
            assert_eq!(r["contour"]["population_total"], expected);
            assert_eq!(r["contour"]["included"], expected);
            assert!(r.get("scale_counts").is_none());
        } else {
            assert_eq!(r["scale_counts"], json!({"total": expected, "outside": 0}));
        }
        q["percent"] = json!(100.);
        let mut all = s.dispatch("recent_plot", q.clone()).unwrap();
        all.as_object_mut().unwrap().remove("full_population_total");
        assert_eq!(&all, full);
        assert_eq!(s.export_project().unwrap(), snapshot);
        assert_eq!(s.view().unwrap(), before);
    }
}

#[test]
fn recent_invalid_tail_is_not_backfilled_and_empty_populations_stay_empty() {
    let (mut s, mut q) = recent_fixture("scatter");
    let sample = &mut s.samples[0];
    sample.original.columns[0][4086] = -1.;
    sample.plots[0].settings.x_transform = Transform::Log10;
    sample.sync_active_plot_aliases();
    q["count"] = json!(3);
    let v = s.dispatch("recent_plot", q.clone()).unwrap();
    assert_eq!(v["indices"], json!([4084, 4085]));
    assert_eq!(v["display_excluded"], 1);
    assert_eq!(v["population_total"], 3);
    assert_eq!(v["scale_counts"], json!({"total": 3, "outside": 1}));
    s.samples[0].plots[0].population_gate_id = Some("empty".into());
    let v = s.dispatch("recent_plot", q.clone()).unwrap();
    assert_eq!(v["indices"], json!([]));
    assert_eq!(v["population_total"], 0);
    assert_eq!(v["full_population_total"], 0);
    assert_eq!(v["scale_counts"], json!({"total": 0, "outside": 0}));
}

#[test]
fn scale_counts_include_outliers_missed_by_both_previews_and_ignore_highlighting() {
    for kind in ["scatter", "density"] {
        let (mut s, mut q) = recent_fixture(kind);
        let rows: Vec<_> = (0..4096).filter(|i| (1..=6).contains(&(i % 16))).collect();
        let tail = 500;
        let full_preview = flow_core::session::preview_indices(rows.len(), 100);
        let tail_preview = flow_core::session::preview_indices(tail, 100);
        let skip = rows.len() - tail;
        let missed = |rank: &usize| {
            !full_preview.contains(rank)
                && (*rank < skip || !tail_preview.contains(&(*rank - skip)))
        };
        let first = (0..skip).find(missed).unwrap();
        let last: Vec<_> = (skip..rows.len()).filter(missed).take(3).collect();
        let sample = &mut s.samples[0];
        // Make every non-parent event invalid. Only gated ranks may contribute.
        sample.original.columns[0].fill(f32::NAN);
        for &i in &rows {
            sample.original.columns[0][i] = 5.;
        }
        sample.original.columns[0][rows[first]] = -1.;
        sample.original.columns[0][rows[last[0]]] = 0.;
        sample.original.columns[1][rows[last[0]]] = f32::INFINITY;
        sample.original.columns[0][rows[last[1]]] = 11.;
        sample.original.columns[1][rows[last[2]]] = 31.;
        let plot = &mut sample.plots[0];
        plot.settings.x_transform = Transform::Log10;
        plot.axis_ranges.x = Some([1., 10.]);
        plot.axis_ranges.y = Some([0., 30.]);
        sample.sync_active_plot_aliases();
        let full = &s.view().unwrap()["plot_views"][0]["data"];
        assert_eq!(full["shown"], 100);
        assert_eq!(full["display_excluded"], 0);
        assert_eq!(full["scale_counts"], json!({"total": 1536, "outside": 4}));
        q["count"] = json!(tail);
        let recent = s.dispatch("recent_plot", q.clone()).unwrap();
        assert_eq!(recent["shown"], 100);
        assert_eq!(recent["display_excluded"], 0);
        assert_eq!(recent["scale_counts"], json!({"total": 500, "outside": 3}));
        s.samples[0].plots[0].axis_ranges = Default::default();
        let auto = &s.view().unwrap()["plot_views"][0]["data"];
        assert_eq!(auto["scale_counts"], json!({"total": 1536, "outside": 2}));
        let recent_auto = s.dispatch("recent_plot", q).unwrap();
        assert_eq!(
            recent_auto["scale_counts"],
            json!({"total": 500, "outside": 1})
        );
    }
}

#[test]
fn scale_counts_match_exact_forward_at_logicle_and_log10_edges() {
    let (mut s, mut q) = recent_fixture("density");
    let sample = &mut s.samples[0];
    // Include values on, immediately next to, and far beyond both boundaries.
    let x = [
        -150f32,
        (-150f32).next_down(),
        (-150f32).next_up(),
        0.,
        f32::NAN,
        800f32,
        800f32.next_down(),
        800f32.next_up(),
        f32::NEG_INFINITY,
    ];
    let y = [
        0.,
        -1.,
        1f32.next_down(),
        1.,
        1f32.next_up(),
        50f32.next_down(),
        50.,
        50f32.next_up(),
        f32::INFINITY,
        f32::NAN,
    ];
    for i in 0..4096 {
        sample.original.columns[0][i] = x[i % x.len()];
        sample.original.columns[1][i] = y[i % y.len()];
    }
    let plot = &mut sample.plots[0];
    plot.population_gate_id = None;
    plot.selected_gate_id = None;
    plot.settings.x_transform = Transform::Logicle {
        t: 262144.,
        m: 4.5,
        w: 0.5,
        a: 0.,
    };
    plot.settings.y_transform = Transform::Log10;
    let tx = plot.settings.x_transform.prepare().unwrap();
    let ty = plot.settings.y_transform.prepare().unwrap();
    sample.sync_active_plot_aliases();
    q["percent"] = json!(12.5);
    for (xr, yr) in [
        (Some([-150., 800.]), Some([1., 50.])),
        (Some([-150., 800.]), None),
        (None, Some([1., 50.])),
        (None, None),
    ] {
        s.samples[0].plots[0].axis_ranges.x = xr;
        s.samples[0].plots[0].axis_ranges.y = yr;
        let view = s.view().unwrap();
        let recent = s.dispatch("recent_plot", q.clone()).unwrap();
        for (data, total) in [(&view["plot_views"][0]["data"], 4096), (&recent, 512)] {
            let b: [f64; 4] = serde_json::from_value(data["bounds"].clone()).unwrap();
            let inside = (4096 - total..4096)
                .filter(|&i| {
                    tx.forward(x[i % x.len()] as f64)
                        .is_ok_and(|v| v >= b[0] && v <= b[1])
                        && ty
                            .forward(y[i % y.len()] as f64)
                            .is_ok_and(|v| v >= b[2] && v <= b[3])
                })
                .count();
            assert!(inside > 0 && inside < total);
            assert_eq!(
                data["scale_counts"],
                json!({"total": total, "outside": total - inside})
            );
        }
    }
}

#[test]
fn recent_rejects_ambiguous_and_malformed_requests_without_history_or_view_changes() {
    let (mut s, q) = recent_fixture("density");
    s.add_dataset(synthetic_demo(354)).unwrap();
    let before = s.view().unwrap();
    let snapshot = s.export_project().unwrap();
    for input in [
        json!({}),
        json!({"count":0}),
        json!({"count":-1}),
        json!({"count":1.5}),
        json!({"percent":0}),
        json!({"percent":100.01}),
        json!({"percent":50,"count":12}),
        json!({"count":1,"sample_id":s.active_id}),
        json!({"count":2,"plot_id":"unknown"}),
    ] {
        let mut req = q.clone();
        req.as_object_mut()
            .unwrap()
            .extend(input.as_object().unwrap().clone());
        assert!(s.dispatch("recent_plot", req).is_err());
    }
    let mut req = q;
    req["count"] = json!(99_999);
    assert_eq!(
        s.dispatch("recent_plot", req.clone()).unwrap()["population_total"],
        1536
    );
    assert_eq!(s.view().unwrap(), before);
    assert_eq!(s.export_project().unwrap(), snapshot);
    s.samples[0].plots[0].kind = "histogram".into();
    assert!(s.dispatch("recent_plot", req).is_err());
}

#[test]
fn multi_delete_handles_legacy_and_logical_dependencies_as_one_history_item() {
    let (mut s, sample) = setup();
    let plot = &mut s.samples[0].plots[0];
    plot.population_gate_id = Some("outside".into());
    let pid = plot.id.clone();
    let q = json!({"sample_id":sample,"ids":["empty","parent"]});
    let before = s.view().unwrap();
    let impact = s.dispatch("gate_delete_impact", q.clone()).unwrap();
    assert_eq!(impact["gate_ids"], q["ids"]);
    assert_eq!(
        impact["removed_gate_ids"],
        json!(["parent", "child", "empty", "outside"])
    );
    assert_eq!(impact["dependent_logical_gate_ids"], json!(["outside"]));
    assert_eq!(impact["dependent_plot_ids"], json!([pid]));
    assert_eq!(impact["affected_plot_ids"], json!([pid]));
    assert_eq!(impact["can_delete"], true);
    assert_eq!(s.view().unwrap(), before);
    let deleted = s.dispatch("delete_gate", q).unwrap();
    assert!(deleted["plots"][0]["population_gate_id"].is_null());
    assert!(deleted["selected_gate"].is_null());
    assert_eq!(deleted["gates"], json!([]));
    assert_eq!(s.edit_history.len(), 1);
    let restored = s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(restored["gates"], before["gates"]);
    assert_eq!(restored["plots"], before["plots"]);
    assert_eq!(restored["selected_gate"], before["selected_gate"]);
    assert_eq!(s.dispatch("redo_edit", json!({})).unwrap(), deleted);
}

#[test]
fn malformed_or_cross_sample_deletions_do_not_drop_undo_or_redo() {
    let (mut s, sample) = setup();
    s.dispatch("delete_gate", json!({"id":"empty"})).unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    s.add_dataset(synthetic_demo(254)).unwrap();
    let other = s.active_id.clone();
    s.dispatch("select_sample", json!({"id":sample})).unwrap();
    let before = s.view().unwrap();
    let serialized = s.export_project().unwrap();
    for q in [
        json!({"ids":["parent"]}),
        json!({"sample_id":other,"ids":["parent"]}),
        json!({"sample_id":sample,"ids":[]}),
        json!({"sample_id":sample,"ids":["parent","missing"]}),
        json!({"sample_id":sample,"ids":["empty","empty"]}),
        json!({"id":"child","sample_id":sample,"ids":["empty"]}),
    ] {
        for command in ["delete_gate", "gate_delete_impact"] {
            assert!(s.dispatch(command, q.clone()).is_err());
            assert_eq!(s.view().unwrap(), before);
            assert_eq!(s.export_project().unwrap(), serialized);
        }
    }
    s.dispatch("redo_edit", json!({})).unwrap();
    assert!(!s.samples[0].gates.iter().any(|g| g.id == "empty"));
}

#[test]
fn recent_preserves_fixed_ranges_and_partially_automatic_ranges() {
    let (mut s, mut q) = recent_fixture("density");
    q["count"] = json!(3);
    for (x, y) in [
        (Some([17., 21.]), None),
        (None, Some([0., 2.])),
        (Some([17., 21.]), Some([0., 2.])),
    ] {
        s.samples[0].plots[0].axis_ranges.x = x;
        s.samples[0].plots[0].axis_ranges.y = y;
        let old = s.view().unwrap();
        let recent = s.dispatch("recent_plot", q.clone()).unwrap();
        for key in ["bounds", "raw_bounds", "axis_ticks", "compact_axis_ticks"] {
            assert_eq!(recent[key], old["plot_views"][0]["data"][key]);
        }
        assert_eq!(recent["indices"], json!([4084,4085,4086]));
    }
}

#[test]
fn late_render_failure_rolls_back_deleted_gates_and_plot_bindings() {
    let (mut s, sample_id) = setup();
    // Force an unrelated, late renderer rejection in the next sample, after
    // the candidate metadata has already passed all gate checks.
    s.add_dataset(synthetic_demo(401)).unwrap();
    s.samples[1].plots[0].settings.max_points = 0;
    let before = serde_json::to_value(&s).unwrap();
    let seq = s.edit_sequence;
    let q = json!({"sample_id":sample_id,"ids":["child","empty"]});
    assert_eq!(s.dispatch("gate_delete_impact", q.clone()).unwrap()["can_delete"], true);
    assert!(s.dispatch("delete_gate", q).is_err());
    assert_eq!(serde_json::to_value(&s).unwrap(), before);
    assert_eq!(s.edit_sequence, seq);
}
