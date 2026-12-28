//! Display changes preserve analysis state; actual axis-domain changes still map
//! geometry and reset the appropriate axis-owned state.
use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

fn dataset(name: &str) -> Dataset {
    Dataset {
        name: name.into(),
        channels: ["FL1-A", "FL2-A", "Time"]
            .map(|name| Channel {
                name: name.into(),
                label: name.into(),
                range: 1000.,
            })
            .into(),
        columns: vec![
            (0..121).map(|i| -30. + (i % 11) as f32 * 8.).collect(),
            (0..121).map(|i| -20. + (i / 11) as f32 * 6.).collect(),
            (0..121).map(|i| i as f32).collect(),
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, c: &str, p: Value) -> Value {
    s.dispatch(c, p).unwrap_or_else(|e| panic!("{c}: {e}"))
}
fn settings() -> Value {
    json!({"x":0,"y":1,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100})
}
fn plain() -> Session {
    let mut s = Session::default();
    s.add_dataset(dataset("source")).unwrap();
    let id = s.samples[0].plots[0].id.clone();
    call(
        &mut s,
        "set_plot",
        json!({"plot_id":id,"settings":settings()}),
    );
    s
}
fn nonlinear(gate: bool, sharing: bool) -> Session {
    let mut s = plain();
    let source = s.samples[0].id.clone();
    let id = s.samples[0].plots[0].id.clone();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"}),
    );
    call(
        &mut s,
        "set_plot_axes",
        json!({"plot_id":id,"settings":settings(),"axis_ranges":{"x":[-200.,300.],"y":[-90.,200.]}}),
    );
    let mut st = settings();
    st["x_transform"] = json!({"type":"log10"});
    st["y_transform"] = json!({"type":"log10"});
    call(&mut s, "set_plot_axes", json!({"plot_id":id,"settings":st}));
    st["x_transform"] = json!({"type":"logicle","t":1000.,"w":0.5,"m":4.5,"a":0.});
    st["y_transform"] = json!({"type":"asinh","cofactor":7.});
    call(
        &mut s,
        "set_plot_axes",
        json!({"plot_id":id,"settings":st,"axis_ranges":{"x":[-40.,300.],"y":[-50.,200.]}}),
    );
    if gate {
        call(
            &mut s,
            "add_gate",
            json!({"plot_id":id,"name":"nonlinear ellipse","shape":{"type":"ellipse","cx":0.35,"cy":1.,"rx":0.2,"ry":1.2,"angle":0.4}}),
        );
    }
    call(
        &mut s,
        "create_plot",
        json!({"kind":"scatter","settings":settings()}),
    );
    if sharing {
        call(
            &mut s,
            "set_compensation_control",
            json!({"source_id":source}),
        );
        s.add_dataset(dataset("linked")).unwrap();
        let target = s.active_id.clone().unwrap();
        call(
            &mut s,
            "share_compensation",
            json!({"source_id":source,"target_ids":[target],"mode":"link"}),
        );
    }
    call(&mut s, "select_sample", json!({"id":source}));
    call(&mut s, "activate_plot", json!({"plot_id":id}));
    s
}
fn scientific(s: &Session) -> Value {
    json!({"samples":s.samples.iter().map(|sample|json!({
        "raw":sample.original,
        "working_bits":sample.data().columns.iter().map(|c|c.iter().map(|v|v.to_bits()).collect::<Vec<_>>()).collect::<Vec<_>>(),
        "gates":sample.gates,"masks":format!("{:?}",sample.masks().unwrap()),
        "compensation":sample.compensation_state,"source":sample.compensation_source_id,
        "automatic":sample.auto_compensation,"references":sample.reference_spectra,
    })).collect::<Vec<_>>(),"past":format!("{:?}",s.compensation_history),"future":format!("{:?}",s.compensation_future)})
}
fn project(s: &Session) -> Value {
    serde_json::from_str(&s.export_project().unwrap()).unwrap()
}

#[test]
fn two_dimensional_kinds_preserve_ranges_minima_ellipse_statistics_and_shared_science() {
    let mut s = nonlinear(true, true);
    let id = s.samples[0].plots[0].id.clone();
    let original = s.samples[0].plots[0].clone();
    assert!(original.axis_minima.y.linear.is_some());
    assert!(original.axis_minima.y.log10.is_some());
    assert!(original.axis_minima.y.asinh.is_some());
    let peers = s.samples[0].plots[1..].to_vec();
    let other = serde_json::to_value(&s.samples[1]).unwrap();
    let science = scientific(&s);
    let baseline = s.view().unwrap();
    assert!(!baseline["statistics"].as_array().unwrap().is_empty());
    for kind in [
        "density", "contour", "scatter", "contour", "density", "scatter",
    ] {
        let before = s.samples[0].plots[0].clone();
        let history = s.edit_history.len();
        let rendered = call(&mut s, "set_plot", json!({"plot_id":id,"kind":kind}));
        let mut expected = original.clone();
        expected.kind = kind.into();
        assert_eq!(s.samples[0].plots[0], expected);
        assert_eq!(s.samples[0].plots[1..], peers);
        assert_eq!(serde_json::to_value(&s.samples[1]).unwrap(), other);
        assert_eq!(scientific(&s), science);
        assert_eq!(rendered["statistics"], baseline["statistics"]);
        assert_eq!(rendered["plot"]["bounds"], baseline["plot"]["bounds"]);
        assert_eq!(rendered["plot"]["indices"], baseline["plot"]["indices"]);
        assert_eq!(s.edit_history.len(), history + 1);
        call(&mut s, "undo_edit", json!({}));
        assert_eq!(s.samples[0].plots[0], before);
        call(&mut s, "redo_edit", json!({}));
        assert_eq!(s.samples[0].plots[0], expected);
        assert_eq!(scientific(&s), science);
    }
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(reopened.samples[0].plots, s.samples[0].plots);
    assert_eq!(reopened.samples[0].gates, s.samples[0].gates);
    assert_eq!(
        reopened.samples[1].compensation_state,
        s.samples[1].compensation_state
    );
}

#[test]
fn combined_two_dimensional_kind_and_axis_edit_matches_an_ordinary_axis_edit() {
    let mut combined = nonlinear(true, true);
    let mut axis_only = combined.clone();
    let id = combined.samples[0].plots[0].id.clone();
    let mut st = serde_json::to_value(&combined.samples[0].plots[0].settings).unwrap();
    st["x_transform"] = json!({"type":"asinh","cofactor":11.});
    st["y_transform"] = json!({"type":"logicle","t":1000.,"w":0.6,"m":4.5,"a":0.});
    let payload =
        json!({"plot_id":id,"settings":st,"axis_ranges":{"x":[-70.,500.],"y":[-80.,600.]}});
    let mut with_kind = payload.clone();
    with_kind["kind"] = json!("contour");
    let before_gates = combined.samples[0].gates.clone();
    call(&mut combined, "set_plot", with_kind);
    call(&mut axis_only, "set_plot", payload);
    let mut expected = axis_only.samples[0].plots[0].clone();
    expected.kind = "contour".into();
    assert_eq!(combined.samples[0].plots[0], expected);
    assert_eq!(
        combined.samples[0].plots[1..],
        axis_only.samples[0].plots[1..]
    );
    assert_eq!(scientific(&combined), scientific(&axis_only));
    assert_ne!(combined.samples[0].gates, before_gates);
    let changed = combined.samples[0].plots.clone();
    call(&mut combined, "undo_edit", json!({}));
    assert_eq!(combined.samples[0].gates, before_gates);
    call(&mut combined, "redo_edit", json!({}));
    assert_eq!(combined.samples[0].plots, changed);
}

#[test]
fn histogram_y_and_spectrum_virtual_axes_still_reset_their_axis_owned_state() {
    let mut s = nonlinear(false, false);
    let id = s.samples[0].plots[0].id.clone();
    let initial = s.samples[0].plots[0].clone();
    let science = scientific(&s);
    call(&mut s, "set_plot", json!({"plot_id":id,"kind":"histogram"}));
    let hist = &s.samples[0].plots[0];
    assert_eq!(hist.axis_ranges.x, initial.axis_ranges.x);
    assert_eq!(hist.axis_minima.x, initial.axis_minima.x);
    assert_eq!(hist.axis_ranges.y, None);
    assert!(hist.axis_minima.y.is_empty());
    let mut reference_y = s.samples[0].data().columns[1]
        .iter()
        .fold([f64::INFINITY, f64::NEG_INFINITY], |r, v| {
            [r[0].min(*v as f64), r[1].max(*v as f64)]
        });
    let padding = (reference_y[1] - reference_y[0]) * 0.04;
    reference_y[0] -= padding;
    reference_y[1] += padding;
    call(&mut s, "set_plot", json!({"plot_id":id,"kind":"density"}));
    assert_eq!(s.samples[0].plots[0].axis_ranges.y, Some(reference_y));
    assert_eq!(
        s.samples[0].plots[0].axis_minima.y.linear,
        Some(reference_y[0])
    );
    call(&mut s, "set_plot", json!({"plot_id":id,"kind":"spectrum"}));
    assert_eq!(s.samples[0].plots[0].axis_ranges.x, None);
    assert_eq!(s.samples[0].plots[0].axis_ranges.y, None);
    assert!(s.samples[0].plots[0].axis_minima.is_empty());
    call(&mut s, "set_plot", json!({"plot_id":id,"kind":"contour"}));
    assert_eq!(s.samples[0].plots[0].axis_ranges.x, None);
    assert_eq!(s.samples[0].plots[0].axis_ranges.y, None);
    assert!(s.samples[0].plots[0].axis_minima.is_empty());
    assert_eq!(scientific(&s), science);
}

#[test]
fn outlier_visibility_changes_no_contour_calculations_or_analysis_and_replays() {
    let mut s = nonlinear(true, true);
    let id = s.samples[0].plots[0].id.clone();
    call(&mut s, "set_plot", json!({"plot_id":id,"kind":"contour"}));
    let science = scientific(&s);
    let peers = s.samples[0].plots[1..].to_vec();
    let before = s.view().unwrap();
    assert!(!before["plot"]["contour"]["lines"]
        .as_array()
        .unwrap()
        .is_empty());
    assert!(!before["statistics"].as_array().unwrap().is_empty());
    let old = s.samples[0].plots[0].clone();
    let rendered = call(
        &mut s,
        "set_plot",
        json!({"plot_id":id,"show_outliers":false}),
    );
    let mut expected = old.clone();
    expected.show_outliers = false;
    assert_eq!(s.samples[0].plots[0], expected);
    assert_eq!(rendered["plot"], before["plot"]);
    assert_eq!(rendered["statistics"], before["statistics"]);
    assert_eq!(s.samples[0].plots[1..], peers);
    assert_eq!(scientific(&s), science);
    assert_eq!(project(&s)["version"], 40);
    call(&mut s, "undo_edit", json!({}));
    assert_eq!(s.samples[0].plots[0], old);
    assert_eq!(project(&s)["version"], 39);
    call(&mut s, "redo_edit", json!({}));
    assert_eq!(s.samples[0].plots[0], expected);
    assert_eq!(scientific(&s), science);
    call(&mut s, "duplicate_plot", json!({"plot_id":id}));
    assert!(!s.samples[0].plots.last().unwrap().show_outliers);
    let saved = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(reopened.samples[0].plots, s.samples[0].plots);
    assert_eq!(reopened.samples[0].gates, s.samples[0].gates);
    assert_eq!(
        reopened.samples[0].data().columns,
        s.samples[0].data().columns
    );
}

#[test]
fn outlier_defaults_are_omitted_and_false_requires_schema40_even_on_scatter() {
    let mut s = plain();
    let id = s.samples[0].plots[0].id.clone();
    assert!(s.samples[0].plots[0].show_outliers);
    let before = project(&s);
    assert!(before["version"].as_u64().unwrap() < 40);
    assert!(before["session"]["samples"][0]["plots"][0]
        .get("show_outliers")
        .is_none());
    call(
        &mut s,
        "create_plot",
        json!({"kind":"density","show_outliers":false}),
    );
    assert!(!s.samples[0].plots.last().unwrap().show_outliers);
    assert_eq!(project(&s)["version"], 40);
    call(
        &mut s,
        "set_plot",
        json!({"plot_id":id,"show_outliers":false}),
    );
    let text = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&text).unwrap();
    assert!(reopened.samples[0].plots.iter().all(|p| !p.show_outliers));
    for id in s.samples[0]
        .plots
        .iter()
        .map(|p| p.id.clone())
        .collect::<Vec<_>>()
    {
        call(
            &mut s,
            "set_plot",
            json!({"plot_id":id,"show_outliers":true}),
        );
    }
    let saved = project(&s);
    assert!(saved["version"].as_u64().unwrap() < 40);
    assert!(saved["session"]["samples"][0]["plots"]
        .as_array()
        .unwrap()
        .iter()
        .all(|p| p.get("show_outliers").is_none()));
    reopened.import_project(&before.to_string()).unwrap();
    assert!(reopened.samples[0].plots[0].show_outliers);
}

#[test]
fn invalid_boolean_edits_and_old_schema_field_presence_are_fully_atomic() {
    let mut s = plain();
    let id = s.samples[0].plots[0].id.clone();
    for invalid in [
        Value::Null,
        json!(0),
        json!(1),
        json!("false"),
        json!([]),
        json!({}),
    ] {
        for command in ["create_plot", "set_plot"] {
            let before = format!("{s:?}");
            assert!(
                s.dispatch(
                    command,
                    json!({"plot_id":id,"kind":"contour","settings":settings(),"show_outliers":invalid})
                )
                .is_err(),
                "accepted {command} {invalid}"
            );
            assert_eq!(format!("{s:?}"), before);
        }
    }
    let source = project(&s);
    for version in [1, 25, 38, 39] {
        for flag in [false, true] {
            let mut invalid = source.clone();
            invalid["version"] = json!(version);
            invalid["session"]["samples"][0]["plots"][0]["show_outliers"] = json!(flag);
            let before = format!("{s:?}");
            let error = s.import_project(&invalid.to_string()).unwrap_err();
            assert!(error.contains("40"), "unexpected rejection: {error}");
            assert_eq!(format!("{s:?}"), before);
        }
    }
    for invalid in [Value::Null, json!("true"), json!(1)] {
        let mut bad = source.clone();
        bad["version"] = json!(40);
        bad["session"]["samples"][0]["plots"][0]["show_outliers"] = invalid;
        let before = format!("{s:?}");
        assert!(s.import_project(&bad.to_string()).is_err());
        assert_eq!(format!("{s:?}"), before);
    }
}

#[test]
fn bivariate_create_retains_outliers_default_despite_hidden_existing_plot() {
    let mut s = plain();
    let id = s.samples[0].plots[0].id.clone();
    let sample = s.samples[0].id.clone();
    call(
        &mut s,
        "set_plot",
        json!({"plot_id":id,"show_outliers":false}),
    );
    let open = call(&mut s, "open_bivariate_draft", json!({"sample_id":sample}));
    call(
        &mut s,
        "create_bivariate_plots",
        json!({"sample_id":sample,"base":open["base"],"matrix":open["matrix"],"gate_id":null,"kind":"contour","panels":[{"x":0,"y":1}],"x_transform":{"type":"linear"},"y_transform":{"type":"linear"}}),
    );
    assert!(!s.samples[0].plots[0].show_outliers);
    assert!(s.samples[0].plots.last().unwrap().show_outliers);
}
