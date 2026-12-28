//! Explicit absent outputs never masquerade as empty populations or zero intensities.
use flow_core::{
    analysis, fcs,
    gates::Shape,
    logical_gates::{LogicExpression, LogicOp},
    model::{Channel, Dataset},
    numerics::Transform,
    plots::{gate_masks, GateMask, PlotState},
    session::{Gate, GateDefinition, GeometricGate, LogicalGate, PlotSettings, Session},
};
use serde_json::json;
use std::collections::BTreeMap;

fn data() -> Dataset {
    Dataset {
        name: "Explicit unavailable output".into(),
        channels: ["Raw-X", "Raw-Y", "Dye-A"]
            .iter()
            .map(|name| Channel {
                name: (*name).into(),
                label: (*name).into(),
                range: 100.,
            })
            .collect(),
        columns: vec![vec![1., 2., 3., 4.], vec![10., 20., 30., 40.], vec![]],
        unavailable_channels: BTreeMap::from([(2, "Dye-A has no usable reference".into())]),
        metadata: Default::default(),
    }
}
fn geometric(id: &str, x: usize, parent: Option<&str>) -> Gate {
    Gate {
        id: id.into(),
        name: id.into(),
        parent_id: parent.map(str::to_owned),
        definition: GateDefinition::Geometry(GeometricGate {
            shape: Shape::Range { min: 2., max: 3.5 },
            x,
            y: 2,
            x_transform: Transform::Linear,
            y_transform: Transform::Linear,
            owner_plot_id: None,
            dynamic_axes: false,
            ellipse_frame: None,
            polygon_rule: None,
        }),
    }
}
fn logical(id: &str, op: LogicOp, left: Option<&str>, right: &str) -> Gate {
    Gate {
        id: id.into(),
        name: id.into(),
        parent_id: None,
        definition: GateDefinition::Logical(LogicalGate {
            logic: LogicExpression {
                op,
                left_id: left.map(str::to_owned),
                right_id: right.into(),
            },
        }),
    }
}
fn gates() -> Vec<Gate> {
    vec![
        geometric("raw", 0, None),
        geometric("missing", 2, None),
        geometric("child", 0, Some("missing")),
        logical("not", LogicOp::Not, None, "missing"),
        logical("and", LogicOp::And, Some("raw"), "missing"),
        logical("or", LogicOp::Or, Some("raw"), "missing"),
    ]
}
fn session() -> Session {
    let projected = data();
    let mut raw = projected.clone();
    raw.channels.truncate(2);
    raw.columns.truncate(2);
    raw.unavailable_channels.clear();
    let mut s = Session::default();
    s.add_dataset(raw).unwrap();
    let sample = &mut s.samples[0];
    sample.working = Some(projected);
    sample.gates = gates();
    let settings = PlotSettings {
        x: 0,
        y: 2,
        x_transform: Transform::Linear,
        y_transform: Transform::Linear,
        max_points: 100,
    };
    let mut raw_plot = PlotState::new("raw-plot".into(), "Raw histogram".into(), settings, 0);
    raw_plot.kind = "histogram".into();
    let mut missing = raw_plot.clone();
    missing.id = "missing-plot".into();
    missing.order = 1;
    missing.settings.x = 2;
    let mut population = raw_plot.clone();
    population.id = "population-plot".into();
    population.order = 2;
    population.population_gate_id = Some("missing".into());
    let mut selected = raw_plot.clone();
    selected.id = "selected-plot".into();
    selected.order = 3;
    selected.selected_gate_id = Some("not".into());
    sample.settings = raw_plot.settings.clone();
    sample.active_plot_id = Some(raw_plot.id.clone());
    sample.selected_gate = None;
    sample.plots = vec![raw_plot, missing, population, selected];
    s
}
#[test]
fn missing_geometric_parent_and_boolean_masks_propagate_without_false_placeholders() {
    let d = data();
    d.validate().unwrap();
    let masks = gate_masks(&d, &gates()).unwrap();
    assert_eq!(masks[0].as_slice().unwrap(), &[false, true, true, false]);
    for mask in &masks[1..] {
        assert!(matches!(mask, GateMask::Unavailable(_)));
        assert_eq!(
            mask.as_slice().unwrap_err(),
            "Dye-A has no usable reference"
        );
    }
    // A raw range ignores its unused Y channel; missing geometry remains immutable.
    assert!(d.columns[2].is_empty());
    assert_eq!(d.columns[0], vec![1., 2., 3., 4.]);
}
#[test]
fn views_keep_raw_histograms_and_statistics_available_and_mark_dependent_consumers() {
    let mut s = session();
    let view = s.view().unwrap();
    assert_eq!(
        view["samples"][0]["unavailable_channels"]["2"],
        "Dye-A has no usable reference"
    );
    assert_eq!(view["gates"][0]["available"], true);
    assert_eq!(view["gates"][0]["count"], 2);
    assert_eq!(view["gates"][0]["percent_total"], 50.);
    for gate in view["gates"].as_array().unwrap().iter().skip(1) {
        assert_eq!(gate["available"], false);
        assert!(gate["unavailable_reason"]
            .as_str()
            .unwrap()
            .contains("Dye-A"));
        for field in ["count", "percent_parent", "percent_total"] {
            assert!(gate[field].is_null());
        }
    }
    let raw_plot = &view["plot_views"][0]["data"];
    assert_eq!(raw_plot["available"], true);
    assert_eq!(raw_plot["population_total"], 4);
    assert_eq!(raw_plot["histogram"]["included"], 4);
    for plot in view["plot_views"].as_array().unwrap().iter().skip(1) {
        let plot = &plot["data"];
        assert_eq!(plot["available"], false);
        assert_eq!(plot["bounds"], json!([0., 1., 0., 1.]));
        assert_eq!(plot["points"], json!([]));
        assert_eq!(plot["sampled"], 0);
        assert!(plot["population_total"].is_null());
    }
    assert_eq!(view["statistics"][0]["available"], true);
    assert_eq!(view["statistics"][0]["count"], 4);
    assert_eq!(view["statistics"][0]["mean"], 2.5);
    let unavailable = &view["statistics"][2];
    assert_eq!(unavailable["available"], false);
    assert!(unavailable["count"].is_null());
    assert!(unavailable["valid_count"].is_null());
    assert!(unavailable["mean"].is_null());
    s.samples[0].plots[0].selected_gate_id = Some("not".into());
    let view = s.view().unwrap();
    for stat in view["statistics"].as_array().unwrap() {
        assert_eq!(stat["available"], false);
        for (key, value) in stat.as_object().unwrap() {
            if !["channel", "available", "unavailable_reason"].contains(&key.as_str()) {
                assert!(value.is_null(), "{key}: {value}");
            }
        }
    }
}
#[test]
fn requested_raw_analysis_succeeds_but_absent_channel_and_full_exports_reject() {
    let d = data();
    let request = json!({"kind":"histogram","channel":0,"bins":16,"min":0.,"max":5.});
    let result = analysis::analyze(&d, None, request.clone()).unwrap();
    assert_eq!(result["included"], 4);
    let raw_mask = gate_masks(&d, &gates()).unwrap();
    let result =
        analysis::analyze(&d, Some(raw_mask[0].as_slice().unwrap()), request.clone()).unwrap();
    assert_eq!(result["included"], 2);
    let mut missing_request = request;
    missing_request["channel"] = json!(2);
    assert!(analysis::analyze(&d, None, missing_request)
        .unwrap_err()
        .contains("Dye-A"));
    for mask in [None, Some(&[false; 4][..])] {
        assert!(fcs::write_fcs(&d, mask).unwrap_err().contains("Dye-A"));
        assert!(fcs::export_csv(&d, mask).unwrap_err().contains("Dye-A"));
    }
    let mut raw = d.clone();
    raw.channels.truncate(2);
    raw.columns.truncate(2);
    raw.unavailable_channels.clear();
    let decoded = fcs::parse_fcs(&fcs::write_fcs(&raw, None).unwrap(), "readback").unwrap();
    assert_eq!(decoded.columns, raw.columns);
}
#[test]
fn unavailable_dataset_requires_empty_column_and_persists_declaration_without_numeric_filler() {
    let d = data();
    let stored = serde_json::to_value(&d).unwrap();
    assert_eq!(stored["column_bits"][2], json!([]));
    let read: Dataset = serde_json::from_value(stored).unwrap();
    read.validate().unwrap();
    assert_eq!(read.unavailable_channels, d.unavailable_channels);
    assert!(read.require_channels(&[0, 1]).is_ok());
    assert!(read.require_channels(&[2]).is_err());
    let mut invalid = d.clone();
    invalid.columns[2] = vec![0.; 4];
    assert!(invalid.validate().is_err());
    invalid.columns[2] = vec![f32::NAN; 4];
    assert!(invalid.validate().is_err());
}

#[test]
fn explicit_raw_export_preserves_events_but_cannot_use_an_unavailable_population() {
    let mut s = session();
    let all = fcs::parse_fcs(&s.export_raw_events("fcs", false).unwrap(), "raw").unwrap();
    assert_eq!(all.columns, s.samples[0].original.columns);
    assert_eq!(all.channels.len(), 2);
    s.samples[0].plots[0].selected_gate_id = Some("raw".into());
    let gated = fcs::parse_fcs(&s.export_raw_events("fcs", true).unwrap(), "gated").unwrap();
    assert_eq!(gated.columns, vec![vec![2., 3.], vec![20., 30.]]);
    s.samples[0].plots[0].selected_gate_id = Some("not".into());
    for format in ["fcs", "csv"] {
        assert!(s
            .export_raw_events(format, true)
            .unwrap_err()
            .contains("Dye-A"));
        assert!(s.export_raw_events(format, false).is_ok());
    }
}
#[test]
fn qc_and_compensation_require_only_their_requested_inputs() {
    use flow_core::{
        compensation::CompensationState,
        smart::{qc, QcInput},
    };
    let mut d = data();
    d.columns[0] = (0..400).map(|i| (i % 4 + 1) as f32).collect();
    d.columns[1] = (0..400).map(|i| i as f32).collect();
    let mut input = QcInput {
        channels: vec![0],
        time: None,
        window: 50,
        threshold: 6.,
    };
    assert!(qc(&d, &input).is_ok());
    input.channels = vec![2];
    assert!(qc(&d, &input).unwrap_err().contains("Dye-A"));
    input.channels = vec![0];
    input.time = Some(2);
    assert!(qc(&d, &input).unwrap_err().contains("Dye-A"));
    let mut state: CompensationState = serde_json::from_value(
        json!({"channels":[0],"matrix":[[1.]],"method":"compensation","weights":null}),
    )
    .unwrap();
    let (unchanged, _) = state.apply(&d).unwrap();
    assert_eq!(unchanged.columns, d.columns);
    state.channels = vec![2];
    assert!(state.apply(&d).unwrap_err().contains("Dye-A"));
}
