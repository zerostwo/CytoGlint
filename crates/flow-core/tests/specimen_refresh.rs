use flow_core::{
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};

struct Panel {
    id: String,
    donors: [String; 2],
    gates: [String; 2],
    recipient: String,
}

fn dataset(source: usize) -> Dataset {
    // Equal-sized populations have the same additive noise distribution.
    // Negative-subtracted medians give A=(1,.2)->(1,.4), B=(.1,1)->(.2,1).
    Dataset {
        name: format!("Refresh control {source}"),
        channels: (0..2)
            .map(|i| Channel {
                name: format!("D{i}"),
                label: format!("D{i}"),
                range: 1000.,
            })
            .collect(),
        columns: (0..2)
            .map(|d| {
                (0..16)
                    .map(|i| {
                        let signal = match (source, i / 4) {
                            (_, 0) => [0., 0.],
                            // A separate population supports a singular two-source recipe regression.
                            (0, 3) => [1000., 10000.],
                            (_, 3) => [0., 0.],
                            (0, 1) => [100., 20.],
                            (0, _) => [200., 80.],
                            (_, 1) => [10., 100.],
                            (_, _) => [40., 200.],
                        };
                        signal[d] + [9., 10., 11., 12.][i % 4]
                    })
                    .collect()
            })
            .collect(),
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}

fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|sample| sample.id == id).unwrap()
}

fn select(s: &mut Session, id: &str) {
    s.dispatch("select_sample", json!({"id":id})).unwrap();
}

fn add_panel(s: &mut Session) -> Panel {
    add_panel_with_dormant_recipient_recipe(s, false)
}

fn add_panel_with_dormant_recipient_recipe(s: &mut Session, dormant: bool) -> Panel {
    let mut donors = Vec::new();
    let mut positive = Vec::new();
    for source in 0..2 {
        s.add_dataset(dataset(source)).unwrap();
        let id = s.active_id.clone().unwrap();
        let plot = s.active().unwrap().active_plot_id.clone().unwrap();
        s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":source,"y":source,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
        let mut gates = Vec::new();
        for (name, min, max) in [("negative", 0, 20), ("positive", 100, 120)] {
            s.dispatch(
                "add_gate",
                json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
            )
            .unwrap();
            gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
        }
        s.dispatch("apply_reference_spectra",json!({"input":{"target_sample_id":id,"detectors":["D0","D1"],"controls":[{"source":{"name":format!("Dye{source}"),"label":format!("Dye{source}"),"range":1000},"sample_id":id,"positive_gate_id":gates[1],"negative":{"sample_id":id,"gate_id":gates[0]}}]}})).unwrap();
        s.dispatch(
            "set_reference_spectra_auto_update",
            json!({"target_sample_id":id,"enabled":false}),
        )
        .unwrap();
        donors.push(id);
        positive.push(gates[1].clone());
    }
    let mut recipient = dataset(0);
    recipient.name = "Manual recipient, reversed detectors".into();
    recipient.channels.reverse();
    recipient.columns = vec![vec![60., 30.], vec![104., 52.]];
    s.add_dataset(recipient).unwrap();
    let recipient = s.active_id.clone().unwrap();
    if dormant {
        let mut input = serde_json::to_value(
            &sample(s, &donors[0])
                .reference_spectra
                .as_ref()
                .unwrap()
                .input,
        )
        .unwrap();
        input["target_sample_id"] = json!(recipient);
        s.dispatch("apply_reference_spectra", json!({"input": input}))
            .unwrap();
    }
    let config = json!({"name":"Refresh panel","detectors":["D0","D1"],"sources":[{"source_name":"Dye0","donor_id":donors[0],"role":"dye"},{"source_name":"Dye1","donor_id":donors[1],"role":"dye"}],"members":[{"sample_id":donors[0],"own_sources":["Dye0"]},{"sample_id":donors[1],"own_sources":["Dye1"]},{"sample_id":recipient,"auto_update":false}],"solver":{"method":"ls"}});
    s.dispatch("configure_spectral_specimen", config).unwrap();
    let id = s.spectral_specimens.last().unwrap().id.clone();
    s.dispatch("refresh_spectral_specimen", json!({"id":id}))
        .unwrap();
    select(s, &donors[0]);
    s.dispatch(
        "quick_compensate",
        json!({"source":2,"target":3,"percent":15}),
    )
    .unwrap();
    s.dispatch("refresh_spectral_specimen", json!({"id":id}))
        .unwrap();
    Panel {
        id,
        donors: donors.try_into().unwrap(),
        gates: positive.try_into().unwrap(),
        recipient,
    }
}

fn dirty(s: &mut Session, p: &Panel) {
    for i in 0..2 {
        select(s, &p.donors[i]);
        // Multiple edits while paused must use the latest population on refresh.
        for (min, max) in [(100, 220), (200, 220)] {
            s.dispatch(
                "set_gate",
                json!({"id":p.gates[i],"shape":{"type":"range","min":min,"max":max}}),
            )
            .unwrap();
        }
        assert!(
            sample(s, &p.donors[i])
                .reference_spectra
                .as_ref()
                .unwrap()
                .needs_update
        );
    }
}

fn assert_refreshed(s: &Session, p: &Panel) {
    let expected = [vec![vec![1.], vec![0.4]], vec![vec![0.2], vec![1.]]];
    for (i, matrix) in expected.iter().enumerate() {
        let donor = sample(s, &p.donors[i]);
        let plan = donor.reference_spectra.as_ref().unwrap();
        assert!(
            !plan.needs_update,
            "explicit specimen refresh must refit dirty paused controls"
        );
        assert!(
            !plan.input.auto_update,
            "refresh must preserve manual recipe mode"
        );
        assert_eq!(
            &donor
                .spectral_control
                .as_ref()
                .unwrap()
                .source_model
                .as_ref()
                .unwrap()
                .matrix,
            matrix
        );
    }
    let recipient = sample(s, &p.recipient);
    let model = recipient.compensation_state.as_ref().unwrap();
    assert_eq!(model.channels, vec![1, 0]);
    assert_eq!(model.matrix, vec![vec![1., 0.2], vec![0.4, 1.]]);
    assert_eq!(
        model.residual_matrix,
        Some(vec![vec![1., 0.], vec![0.15, 1.]])
    );
    assert!(!recipient.spectral_control.as_ref().unwrap().needs_update);
    let config = &s
        .spectral_specimens
        .iter()
        .find(|x| x.id == p.id)
        .unwrap()
        .config;
    assert!(
        !config
            .members
            .iter()
            .find(|m| m.sample_id == p.recipient)
            .unwrap()
            .auto_update
    );
    // Independent two-by-two inverse followed by residual inverse: [100,20]
    // becomes [100,5]; second event is exactly half. No production solver used.
    for (event, scale) in [1., 0.5].into_iter().enumerate() {
        let raw0 = recipient.original.columns[1][event] as f64;
        let raw1 = recipient.original.columns[0][event] as f64;
        let a = (raw0 - 0.2 * raw1) / (1. - 0.2 * 0.4);
        let b = (raw1 - 0.4 * raw0) / (1. - 0.2 * 0.4) - 0.15 * a;
        assert!((a - 100. * scale).abs() < 1e-10);
        assert!((b - 5. * scale).abs() < 1e-10);
        assert!((recipient.data().columns[2][event] as f64 - a).abs() < 1e-5);
        assert!((recipient.data().columns[3][event] as f64 - b).abs() < 1e-5);
    }
}

#[test]
fn refresh_refits_paused_controls_before_manual_recipient_and_residual_application() {
    let mut s = Session::default();
    let p = add_panel(&mut s);
    let originals: Vec<_> = s
        .samples
        .iter()
        .map(|x| x.original.columns.clone())
        .collect();
    let accepted = sample(&s, &p.recipient).compensation_state.clone();
    dirty(&mut s, &p);
    assert_eq!(sample(&s, &p.recipient).compensation_state, accepted);
    let history = s.compensation_history.len();
    s.dispatch("refresh_spectral_specimen", json!({"id":p.id}))
        .unwrap();
    assert_refreshed(&s, &p);
    assert_eq!(s.compensation_history.len(), history + 1);
    assert_eq!(
        originals,
        s.samples
            .iter()
            .map(|x| x.original.columns.clone())
            .collect::<Vec<_>>()
    );
}

#[test]
fn paused_dirty_source_is_visible_as_pending_before_aggregate_changes() {
    let mut s = Session::default();
    let p = add_panel(&mut s);
    dirty(&mut s, &p);
    let view = s.view().unwrap();
    let panel = view["spectral_specimens"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == p.id)
        .unwrap();
    assert_eq!(
        panel["needs_update"], true,
        "source recipe pending must reach specimen status"
    );
}

#[test]
fn source_refit_and_shared_application_undo_redo_and_round_trip_together() {
    let mut s = Session::default();
    let p = add_panel(&mut s);
    dirty(&mut s, &p);
    let accepted = sample(&s, &p.recipient).compensation_state.clone();
    s.dispatch("refresh_spectral_specimen", json!({"id":p.id}))
        .unwrap();
    assert_refreshed(&s, &p);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(sample(&s, &p.recipient).compensation_state, accepted);
    for id in &p.donors {
        assert!(
            sample(&s, id)
                .reference_spectra
                .as_ref()
                .unwrap()
                .needs_update
        );
    }
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_refreshed(&s, &p);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_refreshed(&reopened, &p);
}

#[test]
fn explicit_refresh_does_not_refit_another_specimen_or_detached_recipes() {
    let mut s = Session::default();
    let selected = add_panel(&mut s);
    let other = add_panel(&mut s);
    let detached = add_panel(&mut s);
    s.dispatch("remove_spectral_specimen", json!({"id":detached.id}))
        .unwrap();
    dirty(&mut s, &selected);
    dirty(&mut s, &other);
    let unrelated: Vec<Value> = other
        .donors
        .iter()
        .chain([&other.recipient])
        .chain(detached.donors.iter())
        .chain([&detached.recipient])
        .map(|id| serde_json::to_value(sample(&s, id)).unwrap())
        .collect();
    s.dispatch("refresh_spectral_specimen", json!({"id":selected.id}))
        .unwrap();
    assert_refreshed(&s, &selected);
    let after: Vec<Value> = other
        .donors
        .iter()
        .chain([&other.recipient])
        .chain(detached.donors.iter())
        .chain([&detached.recipient])
        .map(|id| serde_json::to_value(sample(&s, id)).unwrap())
        .collect();
    assert_eq!(unrelated, after);
}

#[test]
fn disabled_source_still_refits_its_local_control_recipe() {
    let mut s = Session::default();
    let p = add_panel(&mut s);
    let mut config = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    config["id"] = json!(p.id);
    for member in config["members"].as_array_mut().unwrap() {
        member["disabled_sources"] = json!(["Dye0"]);
    }
    s.dispatch("configure_spectral_specimen", config).unwrap();
    dirty(&mut s, &p);
    s.dispatch("refresh_spectral_specimen", json!({"id":p.id}))
        .unwrap();
    let donor = sample(&s, &p.donors[0]);
    assert!(!donor.reference_spectra.as_ref().unwrap().needs_update);
    assert!(!donor.reference_spectra.as_ref().unwrap().input.auto_update);
    assert_eq!(
        donor
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap()
            .matrix,
        vec![vec![1.], vec![0.4]]
    );
    let model = sample(&s, &p.recipient)
        .compensation_state
        .as_ref()
        .unwrap();
    assert_eq!(
        model
            .source_channels
            .as_ref()
            .unwrap()
            .iter()
            .map(|c| c.name.as_str())
            .collect::<Vec<_>>(),
        vec!["Dye1"]
    );
}

#[test]
fn ordinary_recipient_dormant_reference_recipe_is_not_refreshed_as_a_control() {
    let mut s = Session::default();
    let p = add_panel_with_dormant_recipient_recipe(&mut s, true);
    dirty(&mut s, &p);
    let plan = sample(&s, &p.recipient).reference_spectra.clone();
    assert!(plan.as_ref().unwrap().needs_update);
    let source_model = sample(&s, &p.recipient)
        .spectral_control
        .as_ref()
        .unwrap()
        .source_model
        .clone();
    s.dispatch("refresh_spectral_specimen", json!({"id":p.id}))
        .unwrap();
    assert_refreshed(&s, &p);
    assert_eq!(sample(&s, &p.recipient).reference_spectra, plan);
    assert_eq!(
        sample(&s, &p.recipient)
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model,
        source_model
    );
}

#[test]
fn dirty_recipe_round_trip_holds_accepted_models_until_explicit_specimen_refresh() {
    let mut s = Session::default();
    let p = add_panel(&mut s);
    dirty(&mut s, &p);
    let accepted = sample(&s, &p.recipient).compensation_state.clone();
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(sample(&reopened, &p.recipient).compensation_state, accepted);
    for id in &p.donors {
        let plan = sample(&reopened, id).reference_spectra.as_ref().unwrap();
        assert!(plan.needs_update);
        assert!(!plan.input.auto_update);
    }
    reopened
        .dispatch("refresh_spectral_specimen", json!({"id":p.id}))
        .unwrap();
    assert_refreshed(&reopened, &p);
}

#[test]
fn failed_source_refit_rejects_refresh_without_partial_models_or_history() {
    let mut s = Session::default();
    let p = add_panel(&mut s);
    let mut input = serde_json::to_value(
        &sample(&s, &p.donors[0])
            .reference_spectra
            .as_ref()
            .unwrap()
            .input,
    )
    .unwrap();
    let second = serde_json::to_value(
        &sample(&s, &p.donors[1])
            .reference_spectra
            .as_ref()
            .unwrap()
            .input,
    )
    .unwrap();
    input["controls"]
        .as_array_mut()
        .unwrap()
        .push(second["controls"][0].clone());
    s.dispatch("apply_reference_spectra", json!({"input": input}))
        .unwrap();
    let mut config = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    config["id"] = json!(p.id);
    config["members"][0]["own_sources"] = json!(["Dye0", "Dye1"]);
    config["sources"][1]["selection"] = json!({"kind":"control","sample_id":p.donors[0]});
    s.dispatch("configure_spectral_specimen", config).unwrap();
    select(&mut s, &p.donors[0]);
    s.dispatch(
        "set_gate",
        json!({"id":p.gates[0],"shape":{"type":"range","min":1000,"max":1020}}),
    )
    .unwrap();
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    let error = s
        .dispatch("refresh_spectral_specimen", json!({"id":p.id}))
        .unwrap_err();
    assert!(
        error.contains("rank") || error.contains("singular"),
        "{error}"
    );
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.compensation_history.len(), history);
    // A standalone attempt persists the invalid reference diagnosis while
    // retaining accepted numbers. Retrying the specimen must still reject,
    // even if the repeated failed fit yields no changed candidate snapshot.
    s.dispatch(
        "refresh_reference_spectra",
        json!({"target_sample_id":p.donors[0]}),
    )
    .unwrap();
    assert_eq!(
        sample(&s, &p.donors[0])
            .reference_spectra
            .as_ref()
            .unwrap()
            .status,
        flow_core::auto_compensation_live::FitStatus::Invalid
    );
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    assert!(s
        .dispatch("refresh_spectral_specimen", json!({"id":p.id}))
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.compensation_history.len(), history);
}

#[test]
fn physical_direct_control_roster_refreshes_unselected_recipes_but_excludes_sibling_samples() {
    let mut s = Session::default();
    let p = add_panel_with_dormant_recipient_recipe(&mut s, true);
    s.add_dataset(dataset(0)).unwrap();
    let sibling = s.active_id.clone().unwrap();
    let mut input = serde_json::to_value(
        &sample(&s, &p.recipient)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input,
    )
    .unwrap();
    input["target_sample_id"] = json!(sibling);
    s.dispatch("apply_reference_spectra", json!({"input":input}))
        .unwrap();
    let mut config = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    config["id"] = json!(p.id);
    config["organization"] = json!({"mode":"bind","name":"Physical direct controls","sample_ids":[p.donors[0],p.donors[1],p.recipient]});
    let view = s.dispatch("configure_spectral_specimen", config).unwrap();
    let node = view["experiment_hierarchy"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["control"]["specimen_id"] == p.id)
        .unwrap()["id"]
        .clone();
    let view = s
        .dispatch(
            "create_experiment_node",
            json!({"kind":"group","name":"Shared parent","parent_id":null}),
        )
        .unwrap();
    let parent = view["experiment_hierarchy"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["name"] == "Shared parent")
        .unwrap()["id"]
        .clone();
    s.dispatch(
        "move_experiment_node",
        json!({"node_id":node,"parent_id":parent}),
    )
    .unwrap();
    let view = s
        .dispatch(
            "create_experiment_node",
            json!({"kind":"specimen","name":"Sibling samples","parent_id":parent}),
        )
        .unwrap();
    let child = view["experiment_hierarchy"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["name"] == "Sibling samples")
        .unwrap()["id"]
        .clone();
    s.dispatch(
        "move_experiment_sample",
        json!({"sample_id":sibling,"specimen_id":child}),
    )
    .unwrap();
    dirty(&mut s, &p);
    let before_sibling = serde_json::to_value(sample(&s, &sibling)).unwrap();
    assert!(
        sample(&s, &sibling)
            .reference_spectra
            .as_ref()
            .unwrap()
            .needs_update
    );
    s.dispatch("refresh_spectral_specimen", json!({"id":p.id}))
        .unwrap();
    assert_refreshed(&s, &p);
    let direct = sample(&s, &p.recipient);
    assert!(!direct.reference_spectra.as_ref().unwrap().needs_update);
    assert!(!direct.reference_spectra.as_ref().unwrap().input.auto_update);
    assert_eq!(
        direct
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap()
            .matrix,
        vec![vec![1.], vec![0.4]]
    );
    assert_eq!(
        serde_json::to_value(sample(&s, &sibling)).unwrap(),
        before_sibling
    );
}

#[test]
fn paired_height_area_refresh_keeps_separate_residuals_and_reordered_detectors() {
    let paired_data = |source| {
        let mut data = dataset(source);
        let originals = data.columns.clone();
        data.columns.extend(originals);
        data.channels = ["D0-H", "D1-H", "D0-A", "D1-A"]
            .iter()
            .map(|name| Channel {
                name: (*name).into(),
                label: (*name).into(),
                range: 20000.,
            })
            .collect();
        data
    };
    let mut s = Session::default();
    let mut controls = Vec::new();
    let mut populations = Vec::new();
    for source in 0..2 {
        s.add_dataset(paired_data(source)).unwrap();
        let raw = s.active_id.clone().unwrap();
        let plot = s.active().unwrap().active_plot_id.clone().unwrap();
        s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":source,"y":source,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
        let mut gates = Vec::new();
        for (name, min, max) in [("negative", 0, 20), ("positive", 100, 120)] {
            s.dispatch(
                "add_gate",
                json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
            )
            .unwrap();
            gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
        }
        for family in ["H", "A"] {
            let name = format!("Dye{source}-{family}");
            controls.push(json!({"source":{"name":name,"label":name,"range":20000.},"sample_id":raw,"positive_gate_id":gates[1],"negative":{"sample_id":raw,"gate_id":gates[0]}}));
        }
        populations.push((raw, gates[1].clone()));
    }
    s.add_dataset(paired_data(0)).unwrap();
    let donor = s.active_id.clone().unwrap();
    s.dispatch("apply_reference_spectra",json!({"input":{"paired":true,"target_sample_id":donor,"detectors":["D0-H","D1-H","D0-A","D1-A"],"controls":controls}})).unwrap();
    s.dispatch(
        "set_reference_spectra_auto_update",
        json!({"target_sample_id":donor,"enabled":false}),
    )
    .unwrap();
    let mut data = paired_data(0);
    data.channels = [3, 0, 1, 2].map(|i| data.channels[i].clone()).to_vec();
    data.columns = vec![vec![120.], vec![104.], vec![60.], vec![208.]];
    s.add_dataset(data).unwrap();
    let recipient = s.active_id.clone().unwrap();
    let names = ["Dye0-H", "Dye0-A", "Dye1-H", "Dye1-A"];
    s.dispatch("configure_spectral_specimen",json!({"name":"Paired refresh","paired":true,"detectors":["D0-H","D1-H","D0-A","D1-A"],"sources":names.iter().map(|name|json!({"source_name":name,"donor_id":donor,"role":"dye"})).collect::<Vec<_>>(),"members":[{"sample_id":donor,"own_sources":names},{"sample_id":recipient,"auto_update":false}],"solver":{"method":"ls"}})).unwrap();
    let id = s.spectral_specimens[0].id.clone();
    select(&mut s, &donor);
    s.dispatch(
        "quick_compensate",
        json!({"source":4,"target":6,"percent":15}),
    )
    .unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":5,"target":7,"percent":7}),
    )
    .unwrap();
    s.dispatch("refresh_spectral_specimen", json!({"id":id}))
        .unwrap();
    for (raw, gate) in populations {
        select(&mut s, &raw);
        s.dispatch(
            "set_gate",
            json!({"id":gate,"shape":{"type":"range","min":200,"max":220}}),
        )
        .unwrap();
    }
    assert!(
        sample(&s, &donor)
            .reference_spectra
            .as_ref()
            .unwrap()
            .needs_update
    );
    s.dispatch("refresh_spectral_specimen", json!({"id":id}))
        .unwrap();
    let plan = sample(&s, &donor).reference_spectra.as_ref().unwrap();
    assert!(!plan.needs_update && !plan.input.auto_update);
    let recipient = sample(&s, &recipient);
    let model = recipient.compensation_state.as_ref().unwrap();
    assert_eq!(model.channels, vec![1, 2, 3, 0]);
    assert_eq!(
        model.matrix,
        vec![
            vec![1., 0., 0.2, 0.],
            vec![0.4, 0., 1., 0.],
            vec![0., 1., 0., 0.2],
            vec![0., 0.4, 0., 1.]
        ]
    );
    for (name, expected) in [
        ("Dye0-H", 100.),
        ("Dye1-H", 5.),
        ("Dye0-A", 200.),
        ("Dye1-A", 26.),
    ] {
        let index = recipient
            .data()
            .channels
            .iter()
            .position(|c| c.name == name)
            .unwrap();
        assert!(
            (recipient.data().columns[index][0] as f64 - expected).abs() < 1e-5,
            "{name}"
        );
    }
    // A residual-only edit is not a changed source population. The retained
    // diagnostic model can predate it, so reload/history must compare fitting
    // evidence rather than treating this independently accepted edit as stale.
    select(&mut s, &donor);
    s.dispatch(
        "quick_compensate",
        json!({"source":4,"target":6,"percent":17}),
    )
    .unwrap();
    let assert_current = |s: &Session, expected: f64| {
        let donor = sample(s, &donor);
        let plan = donor.reference_spectra.as_ref().unwrap();
        assert!(
            !plan.needs_update,
            "residual-only edit must not stale the source fit"
        );
        assert!(!plan.input.auto_update);
        let model = donor
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap();
        assert_eq!(model.residual_matrix.as_ref().unwrap()[2][0], expected);
    };
    assert_current(&s, 0.17);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_current(&s, 0.15);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_current(&s, 0.17);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_current(&reopened, 0.17);
}
