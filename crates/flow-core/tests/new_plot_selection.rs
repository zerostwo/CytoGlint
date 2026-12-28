//! Parameter and population selection follows the retained source's unused
//! plot policy, independently of axis reference initialization mathematics.
use flow_core::{
    gates::Shape,
    model::{Channel, Dataset},
    numerics::Transform,
    plots::PlotState,
    session::{Gate, GateDefinition, GeometricGate, Session},
};
use serde_json::{json, Value};

fn dataset(names: &[&str]) -> Dataset {
    Dataset {
        name: "parameter selection".into(),
        channels: names
            .iter()
            .enumerate()
            .map(|(i, name)| Channel {
                name: (*name).into(),
                label: format!("marker {}", names.len() - i),
                range: 1000.,
            })
            .collect(),
        columns: names
            .iter()
            .enumerate()
            .map(|(i, _)| {
                vec![
                    10. + i as f32,
                    20. + i as f32,
                    30. + i as f32,
                    40. + i as f32,
                ]
            })
            .collect(),
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, c: &str, p: Value) -> Value {
    s.dispatch(c, p).unwrap_or_else(|e| panic!("{c}: {e}"))
}
fn fixture(names: &[&str]) -> Session {
    let mut s = Session::default();
    s.add_dataset(dataset(names)).unwrap();
    let id = s.samples[0].plots[0].id.clone();
    call(
        &mut s,
        "delete_plot",
        json!({"plot_id":id,"dependency_policy":"reset_populations"}),
    );
    s
}
fn settings(x: usize, y: usize) -> Value {
    json!({"x":x,"y":y,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100})
}
fn active(s: &Session) -> &PlotState {
    s.active().unwrap().active_plot().unwrap()
}
fn pair(s: &Session) -> (usize, usize) {
    (active(s).settings.x, active(s).settings.y)
}
fn selected(s: &mut Session, kind: &str, family: &str) -> Value {
    call(
        s,
        "create_plot",
        json!({"kind":kind,"parameter_selection":family}),
    )
}
fn donor(s: &mut Session, x: usize, y: usize, kind: &str, pop: Option<&str>) -> String {
    call(
        s,
        "create_plot",
        json!({"kind":kind,"settings":settings(x,y),"population_gate_id":pop,"axis_ranges":{"x":[1.,101.],"y":[2.,202.]},"axis_initialization":"explicit"}),
    );
    active(s).id.clone()
}
fn gate(s: &mut Session, id: &str, min: f64, max: f64) {
    s.samples[0].gates.push(Gate {
        id: id.into(),
        name: format!("population {id}"),
        parent_id: None,
        definition: GateDefinition::Geometry(GeometricGate {
            shape: Shape::Range { min, max },
            x: 0,
            y: 0,
            x_transform: Transform::Linear,
            y_transform: Transform::Linear,
            owner_plot_id: None,
            dynamic_axes: false,
            ellipse_frame: None,
            polygon_rule: None,
        }),
    });
}
fn science(s: &Session) -> Value {
    json!({"raw":s.samples.iter().map(|s|&s.original).collect::<Vec<_>>(),"working_bits":s.samples.iter().map(|s|s.data().columns.iter().map(|c|c.iter().map(|v|v.to_bits()).collect::<Vec<_>>()).collect::<Vec<_>>()).collect::<Vec<_>>(),"models":s.samples.iter().map(|s|&s.compensation_state).collect::<Vec<_>>(),"gates":s.samples.iter().map(|s|&s.gates).collect::<Vec<_>>(),"masks":s.samples.iter().map(|s|format!("{:?}",s.masks().unwrap())).collect::<Vec<_>>(),"compensation_history":format!("{:?}",s.compensation_history),"compensation_future":format!("{:?}",s.compensation_future)})
}

#[test]
fn last_nonroot_plot_population_wins_even_when_hidden_and_newer_root_plots_exist() {
    let mut s = fixture(&["A-H", "B-H", "C-H"]);
    gate(&mut s, "g100", 10., 20.);
    gate(&mut s, "g9", 20., 40.);
    let hidden = donor(&mut s, 0, 1, "density", Some("g9"));
    call(
        &mut s,
        "set_plot_visible",
        json!({"plot_id":hidden,"visible":false}),
    );
    donor(&mut s, 1, 2, "scatter", None);
    let before = science(&s);
    let rendered = selected(&mut s, "scatter", "height");
    assert_eq!(active(&s).population_gate_id.as_deref(), Some("g9"));
    assert_eq!(rendered["plot"]["population_total"], 3);
    assert_eq!(science(&s), before);
    // Selection history and visual Z order are not the population identity.
    assert_eq!(pair(&s), (0, 2));
}

#[test]
fn numeric_gate_fallback_uses_maximum_id_not_lexical_or_storage_order() {
    let mut s = fixture(&["A-H", "B-H"]);
    for id in ["g100", "g9", "g20"] {
        gate(&mut s, id, 10., 30.);
    }
    selected(&mut s, "scatter", "height");
    assert_eq!(active(&s).population_gate_id.as_deref(), Some("g100"));
    let mut custom = fixture(&["A-H", "B-H"]);
    for id in ["g900", "imported-population", "g2"] {
        gate(&mut custom, id, 10., 30.);
    }
    selected(&mut custom, "scatter", "height");
    assert_eq!(active(&custom).population_gate_id.as_deref(), Some("g2"));
    let mut root = fixture(&["A-H", "B-H"]);
    selected(&mut root, "scatter", "height");
    assert_eq!(active(&root).population_gate_id, None);
}

#[test]
fn explicit_population_overrides_selection_and_omitting_policy_preserves_old_api_behavior() {
    let mut s = fixture(&["A-H", "B-H", "C-H"]);
    gate(&mut s, "g100", 10., 20.);
    gate(&mut s, "g9", 20., 40.);
    donor(&mut s, 0, 1, "scatter", Some("g9"));
    call(
        &mut s,
        "create_plot",
        json!({"kind":"scatter","parameter_selection":"height","population_gate_id":null}),
    );
    assert_eq!(active(&s).population_gate_id, None);
    call(
        &mut s,
        "create_plot",
        json!({"kind":"scatter","parameter_selection":"height","population_gate_id":"g100"}),
    );
    assert_eq!(active(&s).population_gate_id.as_deref(), Some("g100"));
    call(
        &mut s,
        "create_plot",
        json!({"kind":"scatter","settings":settings(2,0)}),
    );
    assert_eq!(pair(&s), (2, 0));
    assert_eq!(active(&s).population_gate_id, None);
    assert_eq!(active(&s).axis_ranges.x, None);
    call(&mut s, "create_plot", json!({"kind":"scatter"}));
    assert_eq!(pair(&s), (2, 0));
    assert_eq!(active(&s).population_gate_id, None);
}

#[test]
fn reversed_hidden_pairs_are_used_across_all_ordinary_two_dimensional_renderers() {
    let mut s = fixture(&["A-H", "B-H", "C-H"]);
    gate(&mut s, "g1", 10., 30.);
    let reversed = donor(&mut s, 1, 0, "density", Some("g1"));
    call(
        &mut s,
        "set_plot_visible",
        json!({"plot_id":reversed,"visible":false}),
    );
    call(
        &mut s,
        "create_plot",
        json!({"kind":"contour","parameter_selection":"height","population_gate_id":null}),
    );
    assert_eq!(pair(&s), (0, 2));
    selected(&mut s, "scatter", "height");
    assert_eq!(pair(&s), (1, 2));
    // All three unordered pairs are occupied: the final fallback is 0,1.
    selected(&mut s, "density", "height");
    assert_eq!(pair(&s), (0, 1));
}

#[test]
fn two_dimensional_pair_search_keeps_scatter_status_equal_then_falls_back() {
    let mut s = fixture(&["FSC-A", "Dye-A", "SSC-A", "OtherDye-A"]);
    selected(&mut s, "scatter", "area");
    assert_eq!(pair(&s), (0, 2));
    selected(&mut s, "density", "area");
    assert_eq!(pair(&s), (1, 3));
    selected(&mut s, "contour", "area");
    assert_eq!(pair(&s), (0, 1));
    let mut tokens = fixture(&["FS Height", "Fluor-H", "SS Height", "Other-H"]);
    selected(&mut tokens, "scatter", "height");
    assert_eq!(pair(&tokens), (0, 2));
}

#[test]
fn histogram_uses_unused_x_then_other_family_and_ignores_two_dimensional_usage() {
    let mut s = fixture(&["A-H", "B-H", "C-A", "D-A"]);
    donor(&mut s, 0, 1, "scatter", None);
    for expected in [0, 1, 2, 3, 0] {
        selected(&mut s, "histogram", "height");
        assert_eq!(active(&s).settings.x, expected);
        assert_eq!(active(&s).settings.y, 1);
    }
    let mut s = fixture(&["A-H", "B-H", "C-H"]);
    donor(&mut s, 0, 1, "histogram", None);
    selected(&mut s, "scatter", "height");
    assert_eq!(pair(&s), (0, 1));
}

#[test]
fn exhausted_requested_family_retries_other_family_before_visible_index_fallback() {
    let mut s = fixture(&["A-H", "B-H", "C-A", "D-A"]);
    selected(&mut s, "scatter", "height");
    assert_eq!(pair(&s), (0, 1));
    selected(&mut s, "scatter", "height");
    assert_eq!(pair(&s), (2, 3));
    selected(&mut s, "scatter", "height");
    assert_eq!(pair(&s), (0, 1));
    let mut fallback = fixture(&["Time", "Count", "Width"]);
    selected(&mut fallback, "scatter", "height");
    assert_eq!(pair(&fallback), (0, 1));
}

#[test]
fn suffix_classifier_is_case_sensitive_and_marker_labels_do_not_select_parameters() {
    let names = [
        "MFI-H",
        "MFI-A",
        "Channels",
        "Width",
        "EventWidth",
        "Dye-W",
        "Time",
        "Count",
        "FL-Area",
        "FL_Area",
        "FL-Height",
        "FL_Height",
    ];
    for (family, expected) in [("height", (10, 11)), ("area", (8, 9))] {
        let mut s = fixture(&names);
        selected(&mut s, "scatter", family);
        assert_eq!(pair(&s), expected);
    }
    for (family, expected) in [("height", (0, 1)), ("area", (2, 3))] {
        let mut s = fixture(&["A-h", "B-area", "C-A", "D-A"]);
        s.samples[0].original.channels[0].label = "FSC-A".into();
        s.samples[0].original.channels[1].label = "SSC-A".into();
        selected(&mut s, "scatter", family);
        assert_eq!(pair(&s), expected);
    }
}

#[test]
fn unavailable_and_default_hidden_debug_parameters_are_not_candidates_or_fallbacks() {
    let mut s = fixture(&[
        "Ref-L1-H",
        "Weight-H",
        "Pressure-A",
        "A-H",
        "B-H",
        "C-A",
        "D-A",
    ]);
    selected(&mut s, "scatter", "height");
    assert_eq!(pair(&s), (3, 4));
    selected(&mut s, "scatter", "area");
    assert_eq!(pair(&s), (5, 6));
    let mut s = fixture(&["A-H", "B-H", "C-H"]);
    s.samples[0]
        .original
        .unavailable_channels
        .insert(1, "missing channel".into());
    s.samples[0].original.columns[1].clear();
    selected(&mut s, "scatter", "height");
    assert_eq!(pair(&s), (0, 2));
    // Fewer than two visible parameters is an explicit failure, even for a histogram.
    let mut one = fixture(&["A-H", "B-H", "Ref-L1-H"]);
    one.samples[0]
        .original
        .unavailable_channels
        .insert(1, "missing channel".into());
    one.samples[0].original.columns[1].clear();
    for kind in ["scatter", "histogram"] {
        let before = format!("{one:?}");
        assert!(one
            .dispatch(
                "create_plot",
                json!({"kind":kind,"parameter_selection":"height"})
            )
            .is_err());
        assert_eq!(format!("{one:?}"), before);
    }
}

#[test]
fn visible_columns_remain_selectable_without_finite_events() {
    let mut nonfinite = fixture(&["A-H", "B-H", "C-H", "D-H"]);
    nonfinite.samples[0].original.columns[0].fill(f32::NAN);
    selected(&mut nonfinite, "scatter", "height");
    assert_eq!(pair(&nonfinite), (0, 1));

    let mut empty = fixture(&["A-H", "B-H", "C-H"]);
    for column in &mut empty.samples[0].original.columns {
        column.clear();
    }
    let rendered = selected(&mut empty, "histogram", "height");
    assert_eq!(pair(&empty), (0, 1));
    assert_eq!(rendered["plot"]["population_total"], 0);
}

#[test]
fn malformed_values_conflicting_axis_inputs_and_missing_populations_are_atomic() {
    let mut s = fixture(&["A-H", "B-H"]);
    for value in [
        Value::Null,
        json!(false),
        json!(1),
        json!("Height"),
        json!("auto"),
        json!([]),
        json!({}),
    ] {
        let before = format!("{s:?}");
        assert!(s
            .dispatch("create_plot", json!({"parameter_selection":value}))
            .is_err());
        assert_eq!(format!("{s:?}"), before);
    }
    for extra in [
        json!({"settings":settings(0,1)}),
        json!({"settings":null}),
        json!({"axis_ranges":null}),
        json!({"axis_ranges":{"x":[1.,2.]}}),
        json!({"axis_initialization":"explicit"}),
        json!({"kind":"spectrum"}),
        json!({"population_gate_id":"missing"}),
    ] {
        let mut request = json!({"kind":"scatter","parameter_selection":"height"});
        request
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let before = format!("{s:?}");
        assert!(s.dispatch("create_plot", request).is_err());
        assert_eq!(format!("{s:?}"), before);
    }
    call(
        &mut s,
        "create_plot",
        json!({"kind":"scatter","parameter_selection":"height","axis_initialization":"references"}),
    );
    assert_eq!(pair(&s), (0, 1));
}

#[test]
fn selection_then_reference_initialization_is_one_replayable_edit_without_scientific_mutation() {
    let mut s = fixture(&["A-H", "B-H", "C-H"]);
    gate(&mut s, "g9", 10., 30.);
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"}),
    );
    donor(&mut s, 0, 1, "histogram", Some("g9"));
    let before_plots = s.samples[0].plots.clone();
    let before_active = s.samples[0].active_plot_id.clone();
    let before_science = science(&s);
    let edits = s.edit_history.len();
    let v = selected(&mut s, "scatter", "height");
    assert_eq!(pair(&s), (0, 1));
    assert_eq!(active(&s).axis_ranges.x, Some([1., 101.]));
    assert_eq!(active(&s).population_gate_id.as_deref(), Some("g9"));
    // Inverting the spill matrix moves the first event below the gate;
    // only the middle two compensated events lie in [10, 30].
    assert_eq!(v["plot"]["population_total"], 2);
    assert_eq!(s.edit_history.len(), edits + 1);
    assert_eq!(science(&s), before_science);
    assert_eq!(
        &s.samples[0].plots[..before_plots.len()],
        before_plots.as_slice()
    );
    let after = s.samples[0].plots.clone();
    let after_active = s.samples[0].active_plot_id.clone();
    call(&mut s, "undo_edit", json!({}));
    assert_eq!(s.samples[0].plots, before_plots);
    assert_eq!(s.samples[0].active_plot_id, before_active);
    assert_eq!(science(&s), before_science);
    call(&mut s, "redo_edit", json!({}));
    assert_eq!(s.samples[0].plots, after);
    assert_eq!(s.samples[0].active_plot_id, after_active);
    assert_eq!(science(&s), before_science);
    let text = s.export_project().unwrap();
    let project: Value = serde_json::from_str(&text).unwrap();
    assert!(project["version"].as_u64().unwrap() <= 40);
    assert!(project["session"]["samples"][0]["plots"]
        .as_array()
        .unwrap()
        .iter()
        .all(|p| p.get("parameter_selection").is_none()));
    let mut reopened = Session::default();
    reopened.import_project(&text).unwrap();
    assert_eq!(reopened.samples[0].plots, after);
    assert_eq!(reopened.samples[0].gates, s.samples[0].gates);
    assert_eq!(
        reopened.samples[0].data().columns,
        s.samples[0].data().columns
    );
}
