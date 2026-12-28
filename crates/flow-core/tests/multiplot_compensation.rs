use flow_core::{
    compensation::CompensationState,
    gates::Shape,
    model::{Channel, Dataset},
    numerics::Transform,
    plots::PlotState,
    session::{Gate, GateDefinition, GeometricGate, PlotSettings, Sample, Session},
};
use serde_json::{json, Value};

fn channel(name: &str) -> Channel {
    Channel {
        name: name.into(),
        label: name.into(),
        range: 262144.0,
    }
}
fn data(name: &str, reordered: bool) -> Dataset {
    // Independently constructed measurements: A * [100, 20], A * [50, 30].
    let mut d = Dataset {
        unavailable_channels: Default::default(),
        name: name.into(),
        channels: ["V1-A", "V2-A", "V3-A"].map(channel).to_vec(),
        columns: vec![vec![104.0, 56.0], vec![30.0, 35.0], vec![58.0, 37.0]],
        metadata: Default::default(),
    };
    if reordered {
        d.channels.rotate_right(1);
        d.columns.rotate_right(1);
    }
    d
}
fn spectral(reordered: bool) -> CompensationState {
    CompensationState {
        channels: if reordered {
            vec![1, 2, 0]
        } else {
            vec![0, 1, 2]
        },
        matrix: vec![vec![1.0, 0.2], vec![0.1, 1.0], vec![0.5, 0.4]],
        method: "ls".into(),
        weights: None,
        event_weight_models: None,
        source_channels: Some(vec![channel("Dye-A"), channel("Dye-B")]),
        residual_full_matrix: false,
        spectral_bases: None,
        spectral_background: None,
        residual_matrix: None,
    }
}
fn ordinary() -> CompensationState {
    CompensationState {
        channels: vec![0, 1],
        matrix: vec![vec![1.0, 0.0], vec![0.2, 1.0]],
        method: "compensation".into(),
        weights: None,
        event_weight_models: None,
        source_channels: None,
        residual_full_matrix: false,
        spectral_bases: None,
        spectral_background: None,
        residual_matrix: None,
    }
}
fn install_plots(sample: &mut Sample, x: usize, y: usize) {
    let id = sample.id.clone();
    sample.plots = vec![
        PlotState {
            contour_percent: 10,
            show_outliers: true,
            axis_ranges: Default::default(),
            axis_minima: Default::default(),
            logicle_settings: Default::default(),
            spectrum: None,
            id: format!("{id}-visible"),
            name: "Visible detail".into(),
            kind: "scatter".into(),
            settings: PlotSettings {
                x,
                y,
                x_transform: Transform::Linear,
                y_transform: Transform::Asinh { cofactor: 25.0 },
                max_points: 100,
            },
            population_gate_id: None,
            selected_gate_id: None,
            visible: true,
            order: 1,
        },
        PlotState {
            contour_percent: 10,
            show_outliers: true,
            axis_ranges: Default::default(),
            axis_minima: Default::default(),
            logicle_settings: Default::default(),
            spectrum: None,
            id: format!("{id}-hidden"),
            name: "Hidden analysis".into(),
            kind: "histogram".into(),
            settings: PlotSettings {
                x: y,
                y: x,
                x_transform: Transform::Asinh { cofactor: 90.0 },
                y_transform: Transform::Linear,
                max_points: 200,
            },
            population_gate_id: None,
            selected_gate_id: None,
            visible: false,
            order: 0,
        },
    ];
    sample.active_plot_id = Some(sample.plots[0].id.clone());
    sample.sync_active_plot_aliases();
}
fn add_range(sample: &mut Sample, plot: usize) {
    let p = &sample.plots[plot];
    let g = Gate {
        id: format!("{}-gate", sample.id),
        name: "Hidden scientific dependency".into(),
        parent_id: p.population_gate_id.clone(),
        definition: GateDefinition::Geometry(GeometricGate {
            shape: Shape::Range {
                min: 0.0,
                max: 1000.0,
            },
            x: p.settings.x,
            y: p.settings.y,
            x_transform: p.settings.x_transform.clone(),
            y_transform: p.settings.y_transform.clone(),
            owner_plot_id: Some(p.id.clone()),
            dynamic_axes: true,
            ellipse_frame: None,
            polygon_rule: None,
        }),
    };
    sample.plots[plot].selected_gate_id = Some(g.id.clone());
    sample.gates.push(g);
}
fn plots(s: &Session) -> Value {
    json!(s.samples.iter().map(|s| &s.plots).collect::<Vec<_>>())
}

#[test]
fn parameter_logicle_memory_follows_reordered_spectral_output_identity() {
    let mut s = Session::default();
    s.add_dataset(data("spectral memory", false)).unwrap();
    s.commit_compensation_model(Some(spectral(false))).unwrap();
    install_plots(&mut s.samples[0], 3, 4);
    s.samples[0].sync_active_plot_aliases();
    let p = &s.samples[0].plots[0];
    let id = p.id.clone();
    let mut settings = p.settings.clone();
    settings.x_transform = Transform::Logicle {
        t: 262144.,
        m: 4.5,
        w: 0.5,
        a: 0.,
    };
    s.dispatch("set_plot_axes",json!({"plot_id":id,"settings":settings,"logicle":{"axis":"x","mode":"below_zero","magnitude":100.}})).unwrap();
    let saved = s.samples[0].plots[0].logicle_settings[&3].clone();
    let minima = s.samples[0].plots[0].axis_minima.clone();
    assert!(!minima.x.is_empty());
    let original = serde_json::to_value(&s.samples[0].original).unwrap();
    let old_dye = s.samples[0].data().columns[3].clone();
    let mut changed = spectral(false);
    changed.source_channels.as_mut().unwrap().reverse();
    for row in &mut changed.matrix {
        row.reverse();
    }
    s.commit_compensation_model(Some(changed)).unwrap();
    let p = &s.samples[0].plots[0];
    assert_eq!(p.settings.x, 4);
    assert_eq!(p.logicle_settings[&4], saved);
    assert_eq!(p.axis_minima, minima);
    assert!(!p.logicle_settings.contains_key(&3));
    for (a, b) in old_dye.iter().zip(&s.samples[0].data().columns[4]) {
        assert!((a - b).abs() < 1e-4);
    }
    assert_eq!(
        serde_json::to_value(&s.samples[0].original).unwrap(),
        original
    );
    let project = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&project).unwrap();
    assert_eq!(reopened.samples[0].plots[0].logicle_settings[&4], saved);
    assert_eq!(reopened.samples[0].plots[0].axis_minima, minima);
}

#[test]
fn linked_reordered_samples_keep_every_plot_and_later_layout_on_undo_redo() {
    let mut s = Session::default();
    s.add_dataset(data("control", false)).unwrap();
    let source = s.active_id.clone().unwrap();
    install_plots(&mut s.samples[0], 0, 1);
    s.commit_compensation_model(Some(ordinary())).unwrap();
    s.dispatch_compensation_sharing("set_compensation_control", json!({"source_id":source}))
        .unwrap();
    s.add_dataset(data("reordered recipient", true)).unwrap();
    let target = s.active_id.clone().unwrap();
    install_plots(&mut s.samples[1], 1, 2);
    add_range(&mut s.samples[0], 1);
    add_range(&mut s.samples[1], 1);
    // The visible plot displays the hidden plot's population; selection remains separate.
    for sample in &mut s.samples {
        sample.plots[0].population_gate_id = Some(sample.gates[0].id.clone());
        sample.sync_active_plot_aliases();
    }
    let before = plots(&s);
    s.dispatch_compensation_sharing(
        "share_compensation",
        json!({"source_id":source,"target_ids":[target],"mode":"link"}),
    )
    .unwrap();
    assert_eq!(plots(&s), before);
    assert_eq!(
        s.samples[1].compensation_state.as_ref().unwrap().channels,
        vec![1, 2]
    );
    assert_eq!(
        s.samples[0].data().columns[1],
        s.samples[1].data().columns[2]
    );
    let originals = s
        .samples
        .iter()
        .map(|v| v.original.columns.clone())
        .collect::<Vec<_>>();
    s.active_id = Some(source);
    let mut changed = ordinary();
    changed.matrix[1][0] = 0.3;
    s.commit_compensation_model(Some(changed)).unwrap();
    assert_eq!(plots(&s), before);
    assert!((s.samples[1].data().columns[2][0] + 1.2).abs() < 0.0001);
    // Edits made after compensation must survive its undo/redo, including hidden views.
    for sample in &mut s.samples {
        sample.plots[1].name = "Later user edit".into();
        sample.plots[1].visible = true;
        sample.plots[1].settings.x_transform = Transform::Asinh { cofactor: 40.0 };
        sample.gates[0].geometry_mut().unwrap().x_transform =
            sample.plots[1].settings.x_transform.clone();
        sample.plots.swap(0, 1);
        sample.plots[0].order = 0;
        sample.plots[1].order = 1;
        sample.active_plot_id = Some(sample.plots[0].id.clone());
        sample.sync_active_plot_aliases();
    }
    let edited = plots(&s);
    s.navigate_compensation_transaction(true).unwrap();
    assert_eq!(plots(&s), edited);
    assert!((s.samples[1].data().columns[2][0] - 9.2).abs() < 0.0001);
    s.navigate_compensation_transaction(false).unwrap();
    assert_eq!(plots(&s), edited);
    assert!((s.samples[1].data().columns[2][0] + 1.2).abs() < 0.0001);
    for (sample, original) in s.samples.iter().zip(originals) {
        assert_eq!(sample.original.columns, original);
    }
}

#[test]
fn spectral_source_reorder_maps_visible_hidden_axes_and_owned_gates_by_name() {
    let mut s = Session::default();
    s.add_dataset(data("spectral", false)).unwrap();
    let model = spectral(false);
    s.commit_compensation_model(Some(model.clone())).unwrap();
    install_plots(&mut s.samples[0], 3, 4);
    add_range(&mut s.samples[0], 1);
    let p = &s.samples[0].plots[0];
    let rectangle = Gate {
        id: "rectangle-on-visible".into(),
        name: "Visible rectangle".into(),
        parent_id: None,
        definition: GateDefinition::Geometry(GeometricGate {
            shape: Shape::Rectangle {
                x_min: 0.0,
                x_max: 200.0,
                y_min: 0.0,
                y_max: 10.0,
            },
            x: p.settings.x,
            y: p.settings.y,
            x_transform: p.settings.x_transform.clone(),
            y_transform: p.settings.y_transform.clone(),
            owner_plot_id: Some(p.id.clone()),
            dynamic_axes: true,
            ellipse_frame: None,
            polygon_rule: None,
        }),
    };
    s.samples[0].gates.push(rectangle.clone());
    let mut legacy = rectangle;
    legacy.id = "frozen-legacy".into();
    legacy.geometry_mut().unwrap().owner_plot_id = None;
    legacy.geometry_mut().unwrap().dynamic_axes = false;
    s.samples[0].gates.push(legacy);
    let before = plots(&s);
    let original = s.samples[0].original.columns.clone();
    let mut swapped = model.clone();
    swapped.source_channels.as_mut().unwrap().reverse();
    for row in &mut swapped.matrix {
        row.reverse();
    }
    s.commit_compensation_model(Some(swapped)).unwrap();
    let sample = &s.samples[0];
    assert_eq!(
        (sample.plots[0].settings.x, sample.plots[0].settings.y),
        (4, 3)
    );
    assert_eq!(
        (sample.plots[1].settings.x, sample.plots[1].settings.y),
        (3, 4)
    );
    assert_eq!(
        (
            sample.gates[0].geometry().unwrap().x,
            sample.gates[0].geometry().unwrap().y
        ),
        (3, 4)
    );
    assert_eq!(
        (
            sample.gates[1].geometry().unwrap().x,
            sample.gates[1].geometry().unwrap().y
        ),
        (4, 3)
    );
    assert_eq!(
        (
            sample.gates[2].geometry().unwrap().x,
            sample.gates[2].geometry().unwrap().y
        ),
        (4, 3)
    );
    assert_eq!(
        sample.data().channels[sample.gates[0].geometry().unwrap().x].name,
        "Dye-B"
    );
    assert!((sample.data().columns[4][0] - 100.0).abs() < 0.0001);
    assert!((sample.data().columns[3][0] - 20.0).abs() < 0.0001);
    s.navigate_compensation_transaction(true).unwrap();
    assert_eq!(plots(&s), before);
    assert_eq!(
        (
            s.samples[0].gates[0].geometry().unwrap().x,
            s.samples[0].gates[0].geometry().unwrap().y
        ),
        (4, 3)
    );
    s.navigate_compensation_transaction(false).unwrap();
    let remapped = plots(&s);
    let mut residual = s.samples[0].compensation_state.clone().unwrap();
    residual.residual_matrix = Some(vec![vec![1.0, -0.1], vec![0.2, 1.0]]);
    s.commit_compensation_model(Some(residual)).unwrap();
    assert_eq!(plots(&s), remapped);
    let reset = s.samples[0]
        .compensation_state
        .as_ref()
        .unwrap()
        .reset_residual()
        .unwrap();
    s.commit_compensation_model(Some(reset)).unwrap();
    assert_eq!(plots(&s), remapped);
    assert_eq!(s.samples[0].original.columns, original);
}

#[test]
fn spectral_removal_falls_back_only_plot_axes_preserving_layout_and_range_unused_axis() {
    let mut s = Session::default();
    s.add_dataset(data("fallback", false)).unwrap();
    s.commit_compensation_model(Some(spectral(false))).unwrap();
    install_plots(&mut s.samples[0], 3, 4);
    // Range membership only consumes X: a removed Y must follow its owner fallback.
    s.samples[0].plots[1].settings.x = 0;
    add_range(&mut s.samples[0], 1);
    let transforms = json!([
        s.samples[0].plots[0].settings.x_transform,
        s.samples[0].plots[1].settings.x_transform
    ]);
    s.commit_compensation_model(None).unwrap();
    assert_eq!(
        (
            s.samples[0].plots[0].settings.x,
            s.samples[0].plots[0].settings.y
        ),
        (0, 1)
    );
    assert_eq!(
        (
            s.samples[0].plots[1].settings.x,
            s.samples[0].plots[1].settings.y
        ),
        (0, 1)
    );
    assert_eq!(
        (
            s.samples[0].gates[0].geometry().unwrap().x,
            s.samples[0].gates[0].geometry().unwrap().y
        ),
        (0, 1)
    );
    assert!(!s.samples[0].plots[1].visible);
    assert_eq!(
        json!([
            s.samples[0].plots[0].settings.x_transform,
            s.samples[0].plots[1].settings.x_transform
        ]),
        transforms
    );
    let fallback = plots(&s);
    s.navigate_compensation_transaction(true).unwrap();
    assert_eq!(
        plots(&s),
        fallback,
        "undo preserves current fallback view; it does not restore historical layout"
    );
    s.navigate_compensation_transaction(false).unwrap();
    assert_eq!(plots(&s), fallback);
}

#[test]
fn hidden_dye_gate_rejects_multisample_copy_and_undo_atomically() {
    let mut s = Session::default();
    s.add_dataset(data("ordinary source", false)).unwrap();
    let source = s.active_id.clone().unwrap();
    s.commit_compensation_model(Some(ordinary())).unwrap();
    for reordered in [false, true] {
        s.add_dataset(data("spectral target", reordered)).unwrap();
        s.commit_compensation_model(Some(spectral(reordered)))
            .unwrap();
        let i = s.samples.len() - 1;
        install_plots(&mut s.samples[i], 3, 4);
    }
    add_range(&mut s.samples[2], 1);
    let before = serde_json::to_value(&s).unwrap();
    let history = s.compensation_history.len();
    let future = s.compensation_future.len();
    let pointers = s
        .samples
        .iter()
        .map(|v| v.data().columns[0].as_ptr())
        .collect::<Vec<_>>();
    let err=s.dispatch_compensation_sharing("share_compensation",json!({"source_id":source,"target_ids":[s.samples[1].id,s.samples[2].id],"mode":"copy"})).unwrap_err();
    assert!(err.contains("Hidden scientific dependency"));
    assert_eq!(serde_json::to_value(&s).unwrap(), before);
    assert_eq!(s.compensation_history.len(), history);
    assert_eq!(s.compensation_future.len(), future);
    assert_eq!(
        s.samples
            .iter()
            .map(|v| v.data().columns[0].as_ptr())
            .collect::<Vec<_>>(),
        pointers
    );
    // The most recent transaction added the second target's dyes; undo would invalidate its new gate.
    assert!(s.navigate_compensation_transaction(true).is_err());
    assert_eq!(serde_json::to_value(&s).unwrap(), before);
    assert_eq!(s.compensation_history.len(), history);
    assert_eq!(s.compensation_future.len(), future);
}
