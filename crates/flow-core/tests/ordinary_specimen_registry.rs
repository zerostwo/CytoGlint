//! Real donor ownership uses a named specimen aggregate, never a proxy sample.
use flow_core::{
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};

fn call(s: &mut Session, command: &str, payload: Value) -> Value {
    s.dispatch(command, payload)
        .unwrap_or_else(|error| panic!("{command}: {error}"))
}
fn pure(s: &mut Session, command: &str, payload: Value) -> Value {
    let before = format!("{s:?}");
    let result = call(s, command, payload);
    assert_eq!(
        format!("{s:?}"),
        before,
        "{command} mutated accepted state/cache/history"
    );
    result
}
fn reject(s: &mut Session, command: &str, payload: Value) {
    let before = format!("{s:?}");
    assert!(
        s.dispatch(command, payload).is_err(),
        "{command} accepted invalid input"
    );
    assert_eq!(format!("{s:?}"), before, "{command} failed nonatomically");
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|sample| sample.id == id).unwrap()
}
fn data(source: Option<usize>, reordered: bool) -> Dataset {
    let mut channels: Vec<_> = ["FL1-H", "FL2-H"]
        .iter()
        .map(|name| Channel {
            name: (*name).into(),
            label: "same marker is not identity".into(),
            range: 262144.,
        })
        .collect();
    let mut columns = vec![vec![], vec![]];
    for event in 0..source.map_or(256, |_| 300) {
        let row = match source {
            Some(0) => match event / 100 {
                0 => [10., 20.],
                1 => [1010., 220.],
                _ => [2010., 820.],
            },
            Some(_) => match event / 100 {
                0 => [10., 20.],
                1 => [110., 1020.],
                _ => [610., 2020.],
            },
            None => {
                let x = 100. + (event % 7) as f32;
                let y = 200. + (event % 5) as f32;
                [x + 0.1 * y, 0.2 * x + y]
            }
        };
        columns[0].push(row[0]);
        columns[1].push(row[1]);
    }
    if reordered {
        channels.reverse();
        columns.reverse();
    }
    Dataset {
        name: format!("source-{source:?}"),
        channels,
        columns,
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn raw(s: &Session) -> Value {
    json!(s.samples.iter().map(|s| &s.original).collect::<Vec<_>>())
}
fn raw_bits(s: &Session) -> Vec<u32> {
    s.samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
        .collect()
}
fn inverse(s: &Session, id: &str, upper: f64, lower: f64) {
    let sample = sample(s, id);
    let x = sample
        .original
        .channels
        .iter()
        .position(|c| c.name == "FL1-H")
        .unwrap();
    let y = sample
        .original
        .channels
        .iter()
        .position(|c| c.name == "FL2-H")
        .unwrap();
    for event in 0..sample.original.events() {
        let a = f64::from(sample.original.columns[x][event]);
        let b = f64::from(sample.original.columns[y][event]);
        let expected = [
            (x, (a - upper * b) / (1. - upper * lower)),
            (y, (b - lower * a) / (1. - upper * lower)),
        ];
        for (axis, expected) in expected {
            let actual = f64::from(sample.data().columns[axis][event]);
            assert!(
                (actual - expected).abs() <= 2e-6 * expected.abs().max(1.),
                "{id}/{axis}/{event}: {actual} != {expected}"
            );
        }
    }
}
fn matrix(s: &Session, id: &str) -> Vec<Vec<f64>> {
    sample(s, id)
        .compensation_state
        .as_ref()
        .unwrap()
        .matrix
        .clone()
}
fn approx_matrix(actual: &[Vec<f64>], expected: &[[f64; 2]; 2]) {
    for r in 0..2 {
        for c in 0..2 {
            assert!(
                (actual[r][c] - expected[r][c]).abs() < 1e-7,
                "{actual:?} != {expected:?}"
            );
        }
    }
}
struct Fixture {
    s: Session,
    a: String,
    b: String,
    recipient: String,
    node: String,
    config: Value,
    a_positive: String,
}
fn fixture() -> Fixture {
    let mut s = Session::default();
    let mut controls = vec![];
    let mut ids = vec![];
    for source in 0..2 {
        s.add_dataset(data(Some(source), false)).unwrap();
        let id = s.active_id.clone().unwrap();
        let plot = s.active().unwrap().active_plot_id.clone().unwrap();
        call(
            &mut s,
            "set_plot",
            json!({"plot_id":plot,"kind":"histogram","settings":{"x":source,"y":source,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}}),
        );
        let mut gates = vec![];
        for (name, min, max) in [("Negative", 0., 50.), ("Positive", 500., 1500.)] {
            let view = call(
                &mut s,
                "add_gate",
                json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
            );
            gates.push(view["selected_gate"].as_str().unwrap().to_owned());
        }
        controls.push(json!({"parameter":format!("FL{}-H",source+1),"sample_id":id,"negative_gate_id":gates[0],"positive_gate_id":gates[1],"statistic":"mean"}));
        ids.push(id);
    }
    s.add_dataset(data(None, true)).unwrap();
    let recipient = s.active_id.clone().unwrap();
    let view = call(
        &mut s,
        "create_experiment_node",
        json!({"parent_id":null,"kind":"specimen","name":"Two real ordinary controls"}),
    );
    let node = view["experiment_hierarchy"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"] == "Two real ordinary controls")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let a_positive = controls[0]["positive_gate_id"].as_str().unwrap().to_owned();
    let config = json!({"node_id":node,"controls":controls,"universal_negative":null,"empty_population_policy":"require_events"});
    Fixture {
        s,
        a: ids[0].clone(),
        b: ids[1].clone(),
        recipient,
        node,
        config,
        a_positive,
    }
}
fn setup_request(f: &mut Fixture) -> Value {
    let opened = pure(
        &mut f.s,
        "open_ordinary_specimen",
        json!({"node_id":f.node}),
    );
    json!({"node_id":f.node,"base":opened["base"],"config":f.config})
}
fn configure(f: &mut Fixture) -> String {
    let request = setup_request(f);
    let view = call(&mut f.s, "configure_ordinary_specimen", request);
    view["ordinary_specimens"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned()
}
fn publish(f: &mut Fixture, id: &str, enabled: bool) -> Value {
    call(
        &mut f.s,
        "publish_ordinary_specimen",
        json!({"specimen_id":id,"enabled":enabled}),
    )
}
fn select(s: &mut Session, id: &str) {
    call(s, "select_sample", json!({"id":id}));
}
fn edit_a(f: &mut Fixture, lower: f64) {
    select(&mut f.s, &f.a);
    call(
        &mut f.s,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.],[lower,1.]],"method":"compensation"}),
    );
}
fn roundtrip(s: &mut Session, before: &str, after: &str) {
    call(s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
    call(s, "redo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), after);
    let mut reopened = Session::default();
    reopened.import_project(after).unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
    assert_eq!(raw_bits(&reopened), raw_bits(s));
}

#[test]
fn preview_and_configuration_move_real_donors_without_a_proxy_sample() {
    let mut f = fixture();
    let originals = raw(&f.s);
    let bits = raw_bits(&f.s);
    let request = setup_request(&mut f);
    let preview = pure(&mut f.s, "preview_ordinary_specimen", request.clone());
    assert_eq!(preview["moves"].as_array().unwrap().len(), 2);
    assert_eq!(
        preview["state"]["aggregate"]["parameters"],
        json!(["FL1-H", "FL2-H"])
    );
    assert_eq!(
        preview["state"]["aggregate"]["matrix"],
        json!([[1., 0.1], [0.2, 1.]])
    );
    let history = f.s.compensation_history.len();
    let view = call(&mut f.s, "configure_ordinary_specimen", request);
    assert_eq!(view["ordinary_specimens"][0], preview["state"]);
    assert_eq!(f.s.samples.len(), 3);
    assert_eq!(f.s.compensation_history.len(), history + 1);
    assert_eq!(f.s.active_id.as_deref(), Some(f.recipient.as_str()));
    assert_eq!(raw(&f.s), originals);
    assert_eq!(raw_bits(&f.s), bits);
    approx_matrix(&matrix(&f.s, &f.a), &[[1., 0.], [0.2, 1.]]);
    approx_matrix(&matrix(&f.s, &f.b), &[[1., 0.1], [0., 1.]]);
    assert!(sample(&f.s, &f.recipient).compensation_state.is_none());
    assert_eq!(f.s.ordinary_specimens.len(), 1);
    for id in [&f.a, &f.b] {
        let owner = sample(&f.s, id).ordinary_control.as_ref().unwrap();
        assert!(!owner.manual);
        assert!(owner.automatic_model.is_some());
        assert_eq!(owner.report["positive_events"], 100);
        assert_eq!(owner.report["negative_events"], 100);
        assert_eq!(owner.owned_parameters.len(), 1);
    }
    inverse(&f.s, &f.a, 0., 0.2);
    inverse(&f.s, &f.b, 0.1, 0.);
    let configured = f.s.export_project().unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&configured).unwrap()["version"],
        41
    );
    call(&mut f.s, "undo_compensation", json!({}));
    assert!(f.s.ordinary_specimens.is_empty());
    assert!(f
        .s
        .samples
        .iter()
        .all(|s| s.ordinary_control.is_none() && s.compensation_state.is_none()));
    call(&mut f.s, "redo_compensation", json!({}));
    assert_eq!(f.s.export_project().unwrap(), configured);
}

#[test]
fn publication_uses_aggregate_inverse_and_survives_one_undo_redo_and_reopen() {
    let mut f = fixture();
    let id = configure(&mut f);
    let before = f.s.export_project().unwrap();
    let bits = raw_bits(&f.s);
    let history = f.s.compensation_history.len();
    let view = publish(&mut f, &id, true);
    assert_eq!(view["ordinary_specimens"][0]["published"], true);
    let recipient = sample(&f.s, &f.recipient);
    assert_eq!(recipient.ordinary_source.as_ref().unwrap().specimen_id, id);
    assert!(recipient.compensation_source_id.is_none());
    assert_eq!(
        recipient.compensation_state.as_ref().unwrap().channels,
        vec![1, 0]
    );
    inverse(&f.s, &f.recipient, 0.1, 0.2);
    inverse(&f.s, &f.a, 0., 0.2);
    inverse(&f.s, &f.b, 0.1, 0.);
    assert_eq!(raw_bits(&f.s), bits);
    assert_eq!(f.s.compensation_history.len(), history + 1);
    let after = f.s.export_project().unwrap();
    roundtrip(&mut f.s, &before, &after);
}

#[test]
fn manual_donor_refresh_protects_current_matrix_and_resume_restores_calculated_column() {
    let mut f = fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let bits = raw_bits(&f.s);
    edit_a(&mut f, 0.35);
    assert!(sample(&f.s, &f.a).ordinary_control.as_ref().unwrap().manual);
    inverse(&f.s, &f.a, 0., 0.35);
    inverse(&f.s, &f.recipient, 0.1, 0.35);
    call(
        &mut f.s,
        "set_gate",
        json!({"id":f.a_positive,"shape":{"type":"range","min":1500.,"max":2500.}}),
    );
    let owner = sample(&f.s, &f.a).ordinary_control.as_ref().unwrap();
    assert!(owner.manual);
    assert_eq!(owner.automatic_model.as_ref().unwrap().matrix[1][0], 0.4);
    approx_matrix(&matrix(&f.s, &f.a), &[[1., 0.], [0.35, 1.]]);
    inverse(&f.s, &f.recipient, 0.1, 0.35);
    let view = call(
        &mut f.s,
        "refresh_ordinary_specimen",
        json!({"specimen_id":id}),
    );
    assert_eq!(
        view["ordinary_specimens"][0]["aggregate"]["matrix"][1][0],
        0.35
    );
    assert_eq!(
        view["ordinary_specimens"][0]["automatic_aggregate"]["matrix"][1][0],
        0.4
    );
    let before = f.s.export_project().unwrap();
    call(
        &mut f.s,
        "resume_ordinary_control",
        json!({"specimen_id":id,"sample_id":f.a}),
    );
    assert!(!sample(&f.s, &f.a).ordinary_control.as_ref().unwrap().manual);
    inverse(&f.s, &f.a, 0., 0.4);
    inverse(&f.s, &f.recipient, 0.1, 0.4);
    assert_eq!(raw_bits(&f.s), bits);
    let after = f.s.export_project().unwrap();
    roundtrip(&mut f.s, &before, &after);
}

#[test]
fn invalid_refit_retains_applied_state_and_resume_rejects_atomically() {
    let mut f = fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    edit_a(&mut f, 0.35);
    call(
        &mut f.s,
        "set_gate",
        json!({"id":f.a_positive,"shape":{"type":"range","min":3000.,"max":4000.}}),
    );
    let owner = sample(&f.s, &f.a).ordinary_control.as_ref().unwrap();
    assert!(owner.automatic_model.is_none());
    assert!(owner.error.is_some());
    assert!(owner.manual);
    inverse(&f.s, &f.recipient, 0.1, 0.35);
    reject(
        &mut f.s,
        "resume_ordinary_control",
        json!({"specimen_id":id,"sample_id":f.a}),
    );
    reject(
        &mut f.s,
        "resume_ordinary_control",
        json!({"specimen_id":id,"sample_id":f.recipient}),
    );
}

#[test]
fn unpublication_freezes_recipients_and_clear_releases_registry_without_changing_numbers() {
    let mut f = fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let recipient_model = sample(&f.s, &f.recipient).compensation_state.clone();
    publish(&mut f, &id, false);
    assert!(sample(&f.s, &f.recipient).ordinary_source.is_none());
    edit_a(&mut f, 0.4);
    assert_eq!(
        sample(&f.s, &f.recipient).compensation_state,
        recipient_model
    );
    inverse(&f.s, &f.recipient, 0.1, 0.2);
    reject(
        &mut f.s,
        "link_ordinary_specimen",
        json!({"specimen_id":id,"target_ids":[f.recipient]}),
    );
    let models: Vec<_> =
        f.s.samples
            .iter()
            .map(|s| s.compensation_state.clone())
            .collect();
    let before = f.s.export_project().unwrap();
    call(
        &mut f.s,
        "clear_ordinary_specimen",
        json!({"specimen_id":id}),
    );
    assert!(f.s.ordinary_specimens.is_empty());
    assert!(f
        .s
        .samples
        .iter()
        .all(|s| s.ordinary_control.is_none() && s.ordinary_source.is_none()));
    assert_eq!(
        f.s.samples
            .iter()
            .map(|s| s.compensation_state.clone())
            .collect::<Vec<_>>(),
        models
    );
    let after = f.s.export_project().unwrap();
    roundtrip(&mut f.s, &before, &after);
}

#[test]
fn detached_recipient_can_explicitly_relink_to_the_published_aggregate() {
    let mut f = fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    select(&mut f.s, &f.recipient);
    call(
        &mut f.s,
        "compensate",
        json!({"channels":[1,0],"matrix":[[1.,0.3],[0.2,1.]],"method":"compensation"}),
    );
    assert!(sample(&f.s, &f.recipient).ordinary_source.is_none());
    edit_a(&mut f, 0.4);
    inverse(&f.s, &f.recipient, 0.3, 0.2);
    call(
        &mut f.s,
        "link_ordinary_specimen",
        json!({"specimen_id":id,"target_ids":[f.recipient]}),
    );
    assert_eq!(
        sample(&f.s, &f.recipient)
            .ordinary_source
            .as_ref()
            .unwrap()
            .specimen_id,
        id
    );
    inverse(&f.s, &f.recipient, 0.1, 0.4);
}

#[test]
fn invalid_or_stale_configuration_rejects_without_partial_moves_or_history() {
    let mut f = fixture();
    let request = setup_request(&mut f);
    let mut duplicate = request.clone();
    duplicate["config"]["controls"][1]["sample_id"] = json!(f.a);
    reject(&mut f.s, "configure_ordinary_specimen", duplicate);
    let mut missing = request.clone();
    missing["config"]["controls"][0]["parameter"] = json!("missing");
    reject(&mut f.s, "preview_ordinary_specimen", missing);
    let mut malformed = request.clone();
    malformed["unexpected"] = json!(true);
    reject(&mut f.s, "configure_ordinary_specimen", malformed);
    let mut wrong = request.clone();
    wrong["config"]["node_id"] = json!("not-this-node");
    reject(&mut f.s, "configure_ordinary_specimen", wrong);
    call(
        &mut f.s,
        "rename_experiment_node",
        json!({"node_id":f.node,"name":"changed while open"}),
    );
    reject(&mut f.s, "configure_ordinary_specimen", request);
    assert!(f.s.ordinary_specimens.is_empty());
    assert!(f.s.samples.iter().all(|s| s.ordinary_control.is_none()));
}

#[test]
fn project_rejects_tampered_recipient_owner_roster_and_older_schema_smuggling() {
    let mut f = fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let saved: Value = serde_json::from_str(&f.s.export_project().unwrap()).unwrap();
    let a = f.s.samples.iter().position(|s| s.id == f.a).unwrap();
    let recipient =
        f.s.samples
            .iter()
            .position(|s| s.id == f.recipient)
            .unwrap();
    let mut variants = vec![];
    let mut wrong_model = saved.clone();
    wrong_model["session"]["samples"][recipient]["compensation_state"]["matrix"][0][1] = json!(0.8);
    variants.push(wrong_model);
    let mut wrong_source = saved.clone();
    wrong_source["session"]["samples"][recipient]["ordinary_source"]["specimen_id"] =
        json!("unknown");
    variants.push(wrong_source);
    let mut wrong_owner = saved.clone();
    wrong_owner["session"]["samples"][a]["ordinary_control"]["parameter"] = json!("FL2-H");
    variants.push(wrong_owner);
    let mut wrong_roster = saved.clone();
    wrong_roster["session"]["ordinary_specimens"][0]["config"]["controls"]
        .as_array_mut()
        .unwrap()
        .pop();
    variants.push(wrong_roster);
    let mut old = saved.clone();
    old["version"] = json!(40);
    variants.push(old);
    for invalid in variants {
        let before = format!("{:?}", f.s);
        assert!(
            f.s.import_project(&invalid.to_string()).is_err(),
            "tampered project accepted"
        );
        assert_eq!(format!("{:?}", f.s), before, "import failed nonatomically");
    }
    let mut fresh = Session::default();
    fresh.import_project(&saved.to_string()).unwrap();
    inverse(&fresh, &f.recipient, 0.1, 0.2);
    assert_eq!(raw_bits(&fresh), raw_bits(&f.s));
}

#[test]
fn implicit_tree_setup_is_read_only_until_acceptance_and_undo_restores_implicit_tree() {
    let mut f = fixture();
    f.s.experiment_hierarchy = None;
    f.node =
        f.s.resolved_experiment_hierarchy()
            .nodes
            .iter()
            .find(|n| n.sample_ids.contains(&f.a))
            .unwrap()
            .id
            .clone();
    f.config["node_id"] = json!(f.node);
    let before = f.s.export_project().unwrap();
    let request = setup_request(&mut f);
    pure(&mut f.s, "preview_ordinary_specimen", request.clone());
    assert!(f.s.experiment_hierarchy.is_none());
    call(&mut f.s, "configure_ordinary_specimen", request);
    assert!(f.s.experiment_hierarchy.is_some());
    let after = f.s.export_project().unwrap();
    call(&mut f.s, "undo_compensation", json!({}));
    assert!(f.s.experiment_hierarchy.is_none());
    let mut restored: Value = serde_json::from_str(&f.s.export_project().unwrap()).unwrap();
    let original: Value = serde_json::from_str(&before).unwrap();
    // IDs remain monotonic across undo to avoid reusing retired identities.
    restored["session"]["next_id"] = original["session"]["next_id"].clone();
    assert_eq!(restored, original);
    call(&mut f.s, "redo_compensation", json!({}));
    assert_eq!(f.s.export_project().unwrap(), after);
}

#[test]
fn publication_rejects_other_live_recipe_atomically() {
    let mut f = fixture();
    let recipe = json!({"target_sample_id":f.recipient,"controls":f.config["controls"],"universal_negative":null,"empty_population_policy":"require_events"});
    call(&mut f.s, "apply_auto_compensation", recipe);
    let id = configure(&mut f);
    // The downstream legacy recipe is re-evaluated when its donors change.
    // Its raw-only gate contract differs from the new donor fitting contract.
    assert_eq!(
        sample(&f.s, &f.recipient)
            .auto_compensation
            .as_ref()
            .unwrap()
            .status,
        flow_core::auto_compensation_live::FitStatus::Invalid
    );
    reject(
        &mut f.s,
        "publish_ordinary_specimen",
        json!({"specimen_id":id,"enabled":true}),
    );
}

#[test]
fn external_negative_matrix_edit_refits_once_using_effective_gate_and_raw_values() {
    let mut f = fixture();
    let mut negative = data(None, false);
    negative.columns = vec![vec![10., 10., 40., 40.], vec![20., 20., 40., 40.]];
    f.s.add_dataset(negative).unwrap();
    let neg_id = f.s.active_id.clone().unwrap();
    let plot = f.s.active().unwrap().active_plot_id.clone().unwrap();
    call(
        &mut f.s,
        "set_plot",
        json!({"plot_id":plot,"kind":"histogram","settings":{"x":1,"y":1,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}}),
    );
    let view = call(
        &mut f.s,
        "add_gate",
        json!({"plot_id":plot,"name":"Negative","shape":{"type":"range","min":0.,"max":30.}}),
    );
    f.config["universal_negative"] = json!({"sample_id":neg_id,"gate_id":view["selected_gate"]});
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    assert_eq!(
        sample(&f.s, &f.a).ordinary_control.as_ref().unwrap().report["negative_events"],
        2
    );
    select(&mut f.s, &neg_id);
    call(
        &mut f.s,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.],[0.5,1.]],"method":"compensation"}),
    );
    let owner = sample(&f.s, &f.a).ordinary_control.as_ref().unwrap();
    assert_eq!(owner.report["negative_events"], 4);
    // Membership now includes all four events, but fit uses original means
    // (25,30), not compensated means (25,17.5).
    let lower = (220. - 30.) / (1010. - 25.);
    let upper = (110. - 25.) / (1020. - 30.);
    assert!((matrix(&f.s, &f.a)[1][0] - lower).abs() < 1e-10);
    inverse(&f.s, &f.recipient, upper, lower);
    let saved = f.s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(reopened.export_project().unwrap(), saved);
}

fn aggregate_open(f: &mut Fixture, id: &str) -> Value {
    pure(
        &mut f.s,
        "open_ordinary_aggregate_draft",
        json!({"specimen_id":id}),
    )
}
fn aggregate_change(lower: f64, upper: f64, link: bool, auto: bool) -> Value {
    json!({"model":{"parameters":["FL1-H","FL2-H"],"matrix":[[1.,upper],[lower,1.]]},"link":link,"auto_calculate":auto})
}
fn aggregate_request(open: &Value, change: Value, steps: Vec<Value>) -> Value {
    json!({"specimen_id":open["specimen_id"],"base":open["base"],"change":change,"preview_steps":steps})
}
#[test]
fn aggregate_edit_distributes_owned_columns_and_preserves_background_selection() {
    let mut f = fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let before = f.s.export_project().unwrap();
    let opening = aggregate_open(&mut f, &id);
    let request = aggregate_request(&opening, aggregate_change(0.35, 0.1, true, false), vec![]);
    let preview = pure(
        &mut f.s,
        "preview_ordinary_aggregate_draft",
        request.clone(),
    );
    assert_eq!(preview["affected_sample_ids"], json!([f.a, f.recipient]));
    assert_eq!(preview["workspace"]["active_id"], json!(f.recipient));
    assert_eq!(
        preview["state"]["model"]["matrix"],
        json!([[1., 0.1], [0.35, 1.]])
    );
    call(&mut f.s, "apply_ordinary_aggregate_draft", request);
    assert!(sample(&f.s, &f.a).ordinary_control.as_ref().unwrap().manual);
    assert!(!sample(&f.s, &f.b).ordinary_control.as_ref().unwrap().manual);
    inverse(&f.s, &f.a, 0., 0.35);
    inverse(&f.s, &f.b, 0.1, 0.);
    inverse(&f.s, &f.recipient, 0.1, 0.35);
    let after = f.s.export_project().unwrap();
    roundtrip(&mut f.s, &before, &after);
}
#[test]
fn aggregate_preview_order_freezes_intermediate_matrix_and_final_enable_relinks() {
    for final_link in [false, true] {
        let mut f = fixture();
        let id = configure(&mut f);
        publish(&mut f, &id, true);
        let before = f.s.export_project().unwrap();
        let open = aggregate_open(&mut f, &id);
        let steps = vec![
            aggregate_change(0.3, 0.1, true, false),
            aggregate_change(0.4, 0.1, false, false),
        ];
        let request =
            aggregate_request(&open, aggregate_change(0.5, 0.1, final_link, false), steps);
        let preview = pure(
            &mut f.s,
            "preview_ordinary_aggregate_draft",
            request.clone(),
        );
        assert_eq!(
            preview["state"]["link"], false,
            "new activation must wait for Apply"
        );
        call(&mut f.s, "apply_ordinary_aggregate_draft", request);
        inverse(&f.s, &f.a, 0., 0.5);
        inverse(&f.s, &f.recipient, 0.1, if final_link { 0.5 } else { 0.3 });
        assert_eq!(
            sample(&f.s, &f.recipient).ordinary_source.is_some(),
            final_link
        );
        let after = f.s.export_project().unwrap();
        roundtrip(&mut f.s, &before, &after);
    }
}
#[test]
fn aggregate_return_to_automatic_and_display_equal_input_use_canonical_baselines() {
    for (lower, automatic) in [(0.2, true), (0.2000001, false)] {
        let mut f = fixture();
        let id = configure(&mut f);
        publish(&mut f, &id, true);
        edit_a(&mut f, 0.35);
        let open = aggregate_open(&mut f, &id);
        assert_eq!(open["auto_calculate"], false);
        let request =
            aggregate_request(&open, aggregate_change(lower, 0.1, true, automatic), vec![]);
        call(&mut f.s, "apply_ordinary_aggregate_draft", request);
        assert!(!sample(&f.s, &f.a).ordinary_control.as_ref().unwrap().manual);
        assert_eq!(matrix(&f.s, &f.a)[1][0], 0.2);
        inverse(&f.s, &f.recipient, 0.1, 0.2);
    }
}
#[test]
fn aggregate_distribution_resets_unowned_columns_without_overwriting_other_donor_contributions() {
    let mut f = fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    select(&mut f.s, &f.a);
    call(
        &mut f.s,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.6],[0.2,1.]],"method":"compensation"}),
    );
    let open = aggregate_open(&mut f, &id);
    call(
        &mut f.s,
        "apply_ordinary_aggregate_draft",
        aggregate_request(&open, aggregate_change(0.3, 0.1, true, false), vec![]),
    );
    approx_matrix(&matrix(&f.s, &f.a), &[[1., 0.], [0.3, 1.]]);
    approx_matrix(&matrix(&f.s, &f.b), &[[1., 0.1], [0., 1.]]);
    inverse(&f.s, &f.recipient, 0.1, 0.3);
}
#[test]
fn aggregate_invalid_protected_stale_and_forged_automatic_edits_are_atomic() {
    let mut f = fixture();
    let id = configure(&mut f);
    let open = aggregate_open(&mut f, &id);
    for mut change in [
        aggregate_change(1., 1., false, false),
        aggregate_change(0.4, 0.1, false, true),
        aggregate_change(0.2, 0.1, false, false),
    ] {
        if change["model"]["matrix"][1][0] == json!(0.2) {
            change["model"]["matrix"][0][0] = json!(2.);
        }
        reject(
            &mut f.s,
            "apply_ordinary_aggregate_draft",
            aggregate_request(&open, change, vec![]),
        );
    }
    let mut reordered = aggregate_change(0.2, 0.1, false, false);
    reordered["model"]["parameters"] = json!(["FL2-H", "FL1-H"]);
    reject(
        &mut f.s,
        "preview_ordinary_aggregate_draft",
        aggregate_request(&open, reordered, vec![]),
    );
    edit_a(&mut f, 0.3);
    reject(
        &mut f.s,
        "apply_ordinary_aggregate_draft",
        aggregate_request(&open, aggregate_change(0.4, 0.1, false, false), vec![]),
    );
}
#[test]
fn aggregate_checked_automatic_rejects_invalid_fit_but_manual_edit_remains_available() {
    let mut f = fixture();
    let id = configure(&mut f);
    edit_a(&mut f, 0.3);
    call(
        &mut f.s,
        "set_gate",
        json!({"id":f.a_positive,"shape":{"type":"range","min":3000.,"max":4000.}}),
    );
    let open = aggregate_open(&mut f, &id);
    assert!(open["automatic_model"].is_null());
    reject(
        &mut f.s,
        "apply_ordinary_aggregate_draft",
        aggregate_request(&open, aggregate_change(0.2, 0.1, false, true), vec![]),
    );
    call(
        &mut f.s,
        "apply_ordinary_aggregate_draft",
        aggregate_request(&open, aggregate_change(0.4, 0.1, false, false), vec![]),
    );
    assert_eq!(matrix(&f.s, &f.a)[1][0], 0.4);
    assert!(sample(&f.s, &f.a)
        .ordinary_control
        .as_ref()
        .unwrap()
        .automatic_model
        .is_none());
}

#[test]
fn aggregate_restore_replays_opening_values_without_erasing_prior_revocation() {
    let mut f = fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    edit_a(&mut f, 0.35);
    let opening = aggregate_open(&mut f, &id);
    let mut restore = aggregate_change(0.35, 0.1, true, false);
    restore["restore"] = json!(true);
    let steps = vec![
        aggregate_change(0.4, 0.1, true, false),
        aggregate_change(0.5, 0.1, false, false),
    ];
    let request = aggregate_request(&opening, restore.clone(), steps);
    let preview = pure(
        &mut f.s,
        "preview_ordinary_aggregate_draft",
        request.clone(),
    );
    assert_eq!(preview["state"]["model"]["matrix"][1][0], 0.35);
    assert_eq!(preview["state"]["link"], false);
    call(&mut f.s, "apply_ordinary_aggregate_draft", request);
    inverse(&f.s, &f.recipient, 0.1, 0.35);
    let opening = aggregate_open(&mut f, &id);
    restore["model"]["matrix"][1][0] = json!(0.7);
    reject(
        &mut f.s,
        "apply_ordinary_aggregate_draft",
        aggregate_request(&opening, restore, vec![]),
    );
}

#[test]
fn aggregate_parameter_edits_keep_owned_area_counterparts_and_reject_unassigned_area_edits() {
    let mut f = fixture();
    for sample in &mut f.s.samples {
        let channels = sample.original.channels.clone();
        let columns = sample.original.columns.clone();
        for (mut channel, values) in channels.into_iter().zip(columns) {
            channel.name = channel.name.replace("-H", "-A");
            sample.original.channels.push(channel);
            sample
                .original
                .columns
                .push(values.into_iter().map(|v| v * 2.).collect());
        }
    }
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let open = aggregate_open(&mut f, &id);
    assert_eq!(
        open["model"]["parameters"],
        json!(["FL1-H", "FL2-H", "FL1-A", "FL2-A"])
    );
    let mut change = json!({"model":open["model"],"auto_calculate":false,"link":true});
    change["model"]["matrix"][1][0] = json!(0.35);
    let mut forbidden = change.clone();
    forbidden["model"]["matrix"][3][2] = json!(0.6);
    reject(
        &mut f.s,
        "apply_ordinary_aggregate_draft",
        aggregate_request(&open, forbidden, vec![]),
    );
    call(
        &mut f.s,
        "apply_ordinary_aggregate_draft",
        aggregate_request(&open, change, vec![]),
    );
    let a = sample(&f.s, &f.a);
    assert_eq!(
        a.ordinary_control.as_ref().unwrap().owned_parameters,
        vec!["FL1-H", "FL1-A"]
    );
    assert_eq!(matrix(&f.s, &f.a)[1][0], 0.35);
    assert_eq!(matrix(&f.s, &f.a)[3][2], 0.2);
    let recipient = sample(&f.s, &f.recipient);
    let x = recipient
        .original
        .channels
        .iter()
        .position(|c| c.name == "FL1-A")
        .unwrap();
    let y = recipient
        .original
        .channels
        .iter()
        .position(|c| c.name == "FL2-A")
        .unwrap();
    for event in 0..recipient.original.events() {
        let u = f64::from(recipient.original.columns[x][event]);
        let v = f64::from(recipient.original.columns[y][event]);
        for (axis, expected) in [(x, (u - 0.1 * v) / 0.98), (y, (v - 0.2 * u) / 0.98)] {
            assert!(
                (f64::from(recipient.data().columns[axis][event]) - expected).abs()
                    < 2e-6 * expected.abs().max(1.)
            );
        }
    }
    let saved = f.s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(reopened.export_project().unwrap(), saved);
}

fn numeric_fixture() -> Fixture {
    let mut f = fixture();
    for sample in &mut f.s.samples {
        let channels = sample.original.channels.clone();
        let columns = sample.original.columns.clone();
        for (mut channel, values) in channels.into_iter().zip(columns) {
            channel.name = channel.name.replace("-H", "-A");
            sample.original.channels.push(channel);
            sample
                .original
                .columns
                .push(values.into_iter().map(|v| v * 2.).collect());
        }
    }
    f
}
fn numeric_edit(source: &str, target: &str, percent: f64, scope: &str) -> Value {
    json!({"source":source,"target":target,"percent":percent,"scope":scope})
}
fn numeric_plan(edits: Vec<Value>) -> Value {
    json!({"base":"opening","edits":edits})
}
fn numeric_resolve(f: &mut Fixture, open: &Value, plan: &Value) -> Value {
    pure(
        &mut f.s,
        "resolve_ordinary_aggregate_numeric",
        json!({"specimen_id":open["specimen_id"],"base":open["base"],"numeric":plan}),
    )
}
fn numeric_change(resolved: &Value, plan: &Value, link: bool) -> Value {
    json!({"model":resolved["model"],"auto_calculate":false,"link":link,"numeric":plan})
}
fn inverse_area(s: &Session, id: &str, upper: f64, lower: f64) {
    let sample = sample(s, id);
    let x = sample
        .original
        .channels
        .iter()
        .position(|c| c.name == "FL1-A")
        .unwrap();
    let y = sample
        .original
        .channels
        .iter()
        .position(|c| c.name == "FL2-A")
        .unwrap();
    for event in 0..sample.original.events() {
        let a = f64::from(sample.original.columns[x][event]);
        let b = f64::from(sample.original.columns[y][event]);
        for (axis, expected) in [
            (x, (a - upper * b) / (1. - upper * lower)),
            (y, (b - lower * a) / (1. - upper * lower)),
        ] {
            let actual = f64::from(sample.data().columns[axis][event]);
            assert!(
                (actual - expected).abs() <= 2e-6 * expected.abs().max(1.),
                "{id}/{axis}/{event}: {actual} != {expected}"
            );
        }
    }
}

#[test]
fn aggregate_numeric_empty_recipe_is_pure_and_metadata_layout_uses_named_domain() {
    let mut f = numeric_fixture();
    // Opposite donor order makes the aggregate canonical domain differ from
    // the metadata donor's original channel positions.
    f.config["controls"].as_array_mut().unwrap().reverse();
    let id = configure(&mut f);
    let open = aggregate_open(&mut f, &id);
    let resolved = numeric_resolve(&mut f, &open, &numeric_plan(vec![]));
    assert_eq!(resolved["model"], open["model"]);
    assert_eq!(resolved["attempted"], 0);
    assert_eq!(resolved["applied"], 0);
    assert_eq!(resolved["failures"], json!([]));
    let parameters = open["model"]["parameters"].as_array().unwrap();
    for detector in open["detector_layout"]["detectors"].as_array().unwrap() {
        let id = detector["id"].as_str().unwrap();
        for (slot, suffix) in [(0, "H"), (1, "A")] {
            let index = detector["parameters"][slot].as_u64().unwrap() as usize;
            assert_eq!(parameters[index], json!(format!("{id}-{suffix}")));
        }
    }
    assert_eq!(
        f.s.samples.len(),
        3,
        "aggregate must not create a proxy sample"
    );
}

#[test]
fn aggregate_numeric_parameter_and_detector_have_distinct_fanout() {
    let mut f = numeric_fixture();
    let id = configure(&mut f);
    let open = aggregate_open(&mut f, &id);
    for (scope, attempted, area) in [("parameter", 1, 0.2), ("detector", 2, 0.35)] {
        let plan = numeric_plan(vec![numeric_edit("FL1-H", "FL2-H", 35., scope)]);
        let result = numeric_resolve(&mut f, &open, &plan);
        assert_eq!(result["attempted"], attempted);
        assert_eq!(result["applied"], attempted);
        assert_eq!(result["failures"], json!([]));
        assert_eq!(result["model"]["matrix"][1][0], 0.35);
        assert_eq!(result["model"]["matrix"][3][2], area);
    }
    // Choosing the Area counterpart still walks Height before Area.
    let plan = numeric_plan(vec![numeric_edit("FL1-A", "FL2-A", 35., "detector")]);
    let result = numeric_resolve(&mut f, &open, &plan);
    assert_eq!(result["model"]["matrix"][1][0], 0.35);
    assert_eq!(result["model"]["matrix"][3][2], 0.35);
}

#[test]
fn aggregate_numeric_same_value_confirmation_synchronizes_area() {
    let mut f = numeric_fixture();
    let id = configure(&mut f);
    let open = aggregate_open(&mut f, &id);
    let first = numeric_edit("FL1-H", "FL2-H", 40., "parameter");
    let result = numeric_resolve(&mut f, &open, &numeric_plan(vec![first.clone()]));
    assert_eq!(result["model"]["matrix"][3][2], 0.2);
    let plan = numeric_plan(vec![first, numeric_edit("FL1-H", "FL2-H", 40., "detector")]);
    let result = numeric_resolve(&mut f, &open, &plan);
    assert_eq!(result["attempted"], 3);
    assert_eq!(result["applied"], 3);
    assert_eq!(result["model"]["matrix"][1][0], 0.4);
    assert_eq!(result["model"]["matrix"][3][2], 0.4);
}

#[test]
fn aggregate_numeric_partial_failure_preserves_success_through_preview_apply_and_history() {
    let mut f = numeric_fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let before = f.s.export_project().unwrap();
    let bits = raw_bits(&f.s);
    let open = aggregate_open(&mut f, &id);
    // Reciprocal Height 50% makes the subsequent 200% Height attempt singular.
    // Area still has reciprocal 10%, so its 200% attempt must succeed.
    let first = numeric_edit("FL2-H", "FL1-H", 50., "parameter");
    let step_plan = numeric_plan(vec![first.clone()]);
    let step = numeric_resolve(&mut f, &open, &step_plan);
    let plan = numeric_plan(vec![
        first,
        numeric_edit("FL1-H", "FL2-H", 200., "detector"),
    ]);
    let result = numeric_resolve(&mut f, &open, &plan);
    assert_eq!(result["attempted"], 3);
    assert_eq!(result["applied"], 2);
    assert_eq!(result["failures"].as_array().unwrap().len(), 1);
    assert_eq!(result["failures"][0]["source"], "FL1-H");
    assert_eq!(result["failures"][0]["target"], "FL2-H");
    assert_eq!(result["failures"][0]["percent"], 200.);
    assert!(!result["failures"][0]["reason"].as_str().unwrap().is_empty());
    assert_eq!(result["model"]["matrix"][1][0], 0.2);
    assert_eq!(result["model"]["matrix"][0][1], 0.5);
    assert_eq!(result["model"]["matrix"][3][2], 2.);
    let request = aggregate_request(
        &open,
        numeric_change(&result, &plan, true),
        vec![numeric_change(&step, &step_plan, true)],
    );
    let preview = pure(
        &mut f.s,
        "preview_ordinary_aggregate_draft",
        request.clone(),
    );
    assert_eq!(preview["state"]["model"], result["model"]);
    assert_eq!(preview["workspace"]["active_id"], f.recipient);
    call(&mut f.s, "apply_ordinary_aggregate_draft", request);
    inverse(&f.s, &f.recipient, 0.5, 0.2);
    inverse_area(&f.s, &f.recipient, 0.1, 2.);
    inverse(&f.s, &f.a, 0., 0.2);
    inverse_area(&f.s, &f.a, 0., 2.);
    inverse(&f.s, &f.b, 0.5, 0.);
    inverse_area(&f.s, &f.b, 0.1, 0.);
    assert_eq!(raw_bits(&f.s), bits);
    assert_eq!(f.s.samples.len(), 3);
    let after = f.s.export_project().unwrap();
    roundtrip(&mut f.s, &before, &after);
    inverse(&f.s, &f.recipient, 0.5, 0.2);
    inverse_area(&f.s, &f.recipient, 0.1, 2.);
}

#[test]
fn aggregate_numeric_automatic_base_remains_independent_of_manual_opening() {
    let mut f = numeric_fixture();
    let id = configure(&mut f);
    let open = aggregate_open(&mut f, &id);
    let plan = numeric_plan(vec![numeric_edit("FL1-H", "FL2-H", 40., "detector")]);
    let result = numeric_resolve(&mut f, &open, &plan);
    call(
        &mut f.s,
        "apply_ordinary_aggregate_draft",
        aggregate_request(&open, numeric_change(&result, &plan, false), vec![]),
    );
    let open = aggregate_open(&mut f, &id);
    let opening = numeric_resolve(&mut f, &open, &numeric_plan(vec![]));
    let automatic = numeric_resolve(&mut f, &open, &json!({"base":"automatic","edits":[]}));
    assert_eq!(opening["model"]["matrix"][1][0], 0.4);
    assert_eq!(opening["model"]["matrix"][3][2], 0.4);
    assert_eq!(automatic["model"], open["automatic_model"]);
    assert_eq!(automatic["model"]["matrix"][1][0], 0.2);
    assert_eq!(automatic["model"]["matrix"][3][2], 0.2);
}

#[test]
fn aggregate_numeric_invalid_recipe_tampering_and_stale_base_are_atomic() {
    let mut f = numeric_fixture();
    let id = configure(&mut f);
    let open = aggregate_open(&mut f, &id);
    let valid = numeric_edit("FL1-H", "FL2-H", 35., "detector");
    for edit in [
        numeric_edit("FL1-H", "FL2-H", -0.1, "detector"),
        numeric_edit("FL1-H", "FL2-H", 800.1, "parameter"),
        numeric_edit("FL1-H", "FL1-H", 35., "detector"),
        numeric_edit("FL1-A", "FL2-A", 35., "parameter"),
        numeric_edit("FL1-H", "absent", 35., "detector"),
        numeric_edit("FL1-H", "FL2-H", 35., "unknown"),
    ] {
        // A valid leading operation must not leak when the next operation fails.
        reject(
            &mut f.s,
            "resolve_ordinary_aggregate_numeric",
            json!({"specimen_id":id,"base":open["base"],"numeric":numeric_plan(vec![valid.clone(),edit])}),
        );
    }
    let plan = numeric_plan(vec![valid]);
    let result = numeric_resolve(&mut f, &open, &plan);
    let mut forged = numeric_change(&result, &plan, false);
    forged["model"]["matrix"][3][2] = json!(0.6);
    for command in [
        "preview_ordinary_aggregate_draft",
        "apply_ordinary_aggregate_draft",
    ] {
        reject(
            &mut f.s,
            command,
            aggregate_request(&open, forged.clone(), vec![]),
        );
    }
    let mut forged = numeric_change(&result, &plan, false);
    forged["numeric"]["edits"][0]["percent"] = json!(60.);
    reject(
        &mut f.s,
        "apply_ordinary_aggregate_draft",
        aggregate_request(&open, forged, vec![]),
    );
    call(
        &mut f.s,
        "apply_ordinary_aggregate_draft",
        aggregate_request(&open, numeric_change(&result, &plan, false), vec![]),
    );
    reject(
        &mut f.s,
        "resolve_ordinary_aggregate_numeric",
        json!({"specimen_id":id,"base":open["base"],"numeric":plan}),
    );
}

#[test]
fn aggregate_numeric_third_party_bare_fanout_excludes_width_and_preserves_owned_projection() {
    let mut f = numeric_fixture();
    for sample in &mut f.s.samples {
        let channels = sample.original.channels[..2].to_vec();
        let columns = sample.original.columns[..2].to_vec();
        for suffix in ["", "-W"] {
            for (mut channel, values) in channels.clone().into_iter().zip(columns.clone()) {
                channel.name = channel.name.replace("-H", suffix);
                sample.original.channels.push(channel);
                sample.original.columns.push(values);
            }
        }
    }
    let id = configure(&mut f);
    let open = aggregate_open(&mut f, &id);
    let plan = numeric_plan(vec![numeric_edit("FL1-H", "FL2-H", 35., "detector")]);
    let result = numeric_resolve(&mut f, &open, &plan);
    assert_eq!(result["attempted"], 3, "Height, Area and bare; never Width");
    assert_eq!(result["applied"], 3);
    let position = |name: &str| {
        result["model"]["parameters"]
            .as_array()
            .unwrap()
            .iter()
            .position(|p| p == name)
            .unwrap()
    };
    let bare_x = position("FL1");
    let bare_y = position("FL2");
    let width_x = position("FL1-W");
    let width_y = position("FL2-W");
    assert_eq!(result["model"]["matrix"][bare_y][bare_x], 0.35);
    assert_eq!(result["model"]["matrix"][width_y][width_x], 0.);
    reject(
        &mut f.s,
        "resolve_ordinary_aggregate_numeric",
        json!({"specimen_id":id,"base":open["base"],"numeric":numeric_plan(vec![numeric_edit("FL1-W","FL2-W",35.,"detector")])}),
    );
    call(
        &mut f.s,
        "apply_ordinary_aggregate_draft",
        aggregate_request(&open, numeric_change(&result, &plan, false), vec![]),
    );
    let accepted = aggregate_open(&mut f, &id);
    assert_eq!(accepted["model"]["matrix"][1][0], 0.35);
    assert_eq!(accepted["model"]["matrix"][3][2], 0.35);
    // Ordinary donors own primary H and counterpart A only. Numeric bare
    // attempts are reported, but unowned columns do not become contributions.
    assert_eq!(accepted["model"]["matrix"][bare_y][bare_x], 0.);
    assert_eq!(accepted["model"]["matrix"][width_y][width_x], 0.);
}

#[test]
fn aggregate_numeric_all_failed_counterparts_keep_prior_success_and_accept_exact_bounds() {
    let mut f = numeric_fixture();
    let id = configure(&mut f);
    let open = aggregate_open(&mut f, &id);
    let first = numeric_edit("FL2-H", "FL1-H", 50., "detector");
    let prior = numeric_resolve(&mut f, &open, &numeric_plan(vec![first.clone()]));
    let plan = numeric_plan(vec![
        first,
        numeric_edit("FL1-H", "FL2-H", 200., "detector"),
    ]);
    let result = numeric_resolve(&mut f, &open, &plan);
    assert_eq!(result["attempted"], 4);
    assert_eq!(result["applied"], 2);
    assert_eq!(result["model"], prior["model"]);
    let failures = result["failures"].as_array().unwrap();
    assert_eq!(failures.len(), 2);
    assert_eq!(failures[0]["source"], "FL1-H");
    assert_eq!(failures[1]["source"], "FL1-A");
    for percent in [0., 800.] {
        let plan = numeric_plan(vec![numeric_edit("FL1-H", "FL2-H", percent, "detector")]);
        let result = numeric_resolve(&mut f, &open, &plan);
        assert_eq!(result["applied"], 2);
        assert_eq!(result["failures"], json!([]));
        assert_eq!(result["model"]["matrix"][1][0], percent / 100.);
        assert_eq!(result["model"]["matrix"][3][2], percent / 100.);
    }
}

#[test]
fn aggregate_numeric_present_but_unassigned_detector_and_excessive_recipe_are_rejected() {
    let mut f = numeric_fixture();
    for sample in &mut f.s.samples {
        for suffix in ["H", "A"] {
            sample.original.channels.push(Channel {
                name: format!("FL3-{suffix}"),
                label: "same marker is not identity".into(),
                range: 262144.,
            });
            sample
                .original
                .columns
                .push(vec![30.; sample.original.events()]);
        }
    }
    let id = configure(&mut f);
    let open = aggregate_open(&mut f, &id);
    assert!(open["model"]["parameters"]
        .as_array()
        .unwrap()
        .contains(&json!("FL3-H")));
    for (source, target, scope) in [
        ("FL1-H", "FL3-H", "parameter"),
        ("FL1-H", "FL3-H", "detector"),
        ("FL3-A", "FL1-A", "detector"),
    ] {
        reject(
            &mut f.s,
            "resolve_ordinary_aggregate_numeric",
            json!({"specimen_id":id,"base":open["base"],"numeric":numeric_plan(vec![numeric_edit(source,target,35.,scope)])}),
        );
    }
    let valid = numeric_edit("FL1-H", "FL2-H", 35., "detector");
    reject(
        &mut f.s,
        "resolve_ordinary_aggregate_numeric",
        json!({"specimen_id":id,"base":open["base"],"numeric":numeric_plan(vec![valid;1025])}),
    );
}

fn numeric_clear_fixture() -> (Fixture, String) {
    let mut f = numeric_fixture();
    for sample in &mut f.s.samples {
        // Bare receiver contributions and an unassigned detector must clear
        // even though neither is editable in the primary-parameter grid.
        for name in ["FL1", "FL2", "FL3-H", "FL3-A"] {
            sample.original.channels.push(Channel {
                name: name.into(),
                label: "same marker is not identity".into(),
                range: 262144.,
            });
            sample
                .original
                .columns
                .push(vec![30.; sample.original.events()]);
        }
    }
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    for (donor, source, receiver, height, area, bare) in [
        (f.a.clone(), "FL1", "FL2", 0.35, 0.45, 0.05),
        (f.b.clone(), "FL2", "FL1", 0.12, 0.18, 0.06),
    ] {
        let sample = sample(&f.s, &donor);
        let mut model = sample.compensation_state.clone().unwrap();
        let names: Vec<_> = model
            .channels
            .iter()
            .map(|i| sample.original.channels[*i].name.clone())
            .collect();
        let index = |name: &str| names.iter().position(|n| n == name).unwrap();
        let source_h = index(&format!("{source}-H"));
        let source_a = index(&format!("{source}-A"));
        model.matrix[index(&format!("{receiver}-H"))][source_h] = height;
        model.matrix[index(&format!("{receiver}-A"))][source_a] = area;
        model.matrix[index(receiver)][source_h] = bare;
        model.matrix[index("FL3-H")][source_h] = 0.15;
        model.matrix[index("FL3-A")][source_a] = 0.25;
        select(&mut f.s, &donor);
        call(&mut f.s, "compensate", serde_json::to_value(model).unwrap());
    }
    select(&mut f.s, &f.recipient);
    (f, id)
}
fn assert_identity(matrix: &Value) {
    let rows = matrix.as_array().unwrap();
    for (r, row) in rows.iter().enumerate() {
        assert_eq!(row.as_array().unwrap().len(), rows.len());
        for (c, value) in row.as_array().unwrap().iter().enumerate() {
            assert_eq!(*value, json!(if r == c { 1. } else { 0. }), "cell {r}/{c}");
        }
    }
}

#[test]
fn aggregate_numeric_cleared_base_clears_all_owned_contributions_and_preserves_sharing_history() {
    let (mut f, id) = numeric_clear_fixture();
    let open = aggregate_open(&mut f, &id);
    let names = open["model"]["parameters"].as_array().unwrap();
    let index = |name: &str| names.iter().position(|n| n == name).unwrap();
    let matrix = &open["model"]["matrix"];
    assert_eq!(matrix[index("FL2-H")][index("FL1-H")], 0.35);
    assert_eq!(matrix[index("FL2-A")][index("FL1-A")], 0.45);
    assert_eq!(matrix[index("FL2")][index("FL1-H")], 0.05);
    assert_eq!(matrix[index("FL3-H")][index("FL1-H")], 0.15);
    let before = f.s.export_project().unwrap();
    let bits = raw_bits(&f.s);
    let plan = json!({"base":"cleared","edits":[]});
    let cleared = numeric_resolve(&mut f, &open, &plan);
    assert_eq!(cleared["model"]["parameters"], open["model"]["parameters"]);
    assert_identity(&cleared["model"]["matrix"]);
    assert_eq!(cleared["attempted"], 0);
    assert_eq!(cleared["applied"], 0);
    assert_eq!(cleared["failures"], json!([]));
    let earlier_plan = numeric_plan(vec![numeric_edit("FL1-H", "FL2-H", 60., "detector")]);
    let earlier = numeric_resolve(&mut f, &open, &earlier_plan);
    let request = aggregate_request(
        &open,
        numeric_change(&cleared, &plan, true),
        vec![numeric_change(&earlier, &earlier_plan, true)],
    );
    let preview = pure(
        &mut f.s,
        "preview_ordinary_aggregate_draft",
        request.clone(),
    );
    assert_identity(&preview["state"]["model"]["matrix"]);
    assert_eq!(preview["affected_sample_ids"].as_array().unwrap().len(), 3);
    call(&mut f.s, "apply_ordinary_aggregate_draft", request);
    assert_eq!(raw_bits(&f.s), bits);
    let accepted = aggregate_open(&mut f, &id);
    assert_identity(&accepted["model"]["matrix"]);
    assert_eq!(accepted["link"], true);
    assert_eq!(accepted["auto_calculate"], false);
    for donor in [&f.a, &f.b] {
        assert!(
            sample(&f.s, donor)
                .ordinary_control
                .as_ref()
                .unwrap()
                .manual
        );
    }
    assert!(sample(&f.s, &f.recipient).ordinary_source.is_some());
    for sample in &f.s.samples {
        assert_identity(&json!(sample.compensation_state.as_ref().unwrap().matrix));
        let actual: Vec<_> = sample
            .data()
            .columns
            .iter()
            .flatten()
            .map(|v| v.to_bits())
            .collect();
        let original: Vec<_> = sample
            .original
            .columns
            .iter()
            .flatten()
            .map(|v| v.to_bits())
            .collect();
        assert_eq!(
            actual, original,
            "identity inverse must preserve every event in every channel"
        );
    }
    let after = f.s.export_project().unwrap();
    roundtrip(&mut f.s, &before, &after);
}

#[test]
fn aggregate_numeric_cleared_base_accepts_later_detector_then_parameter_edits() {
    let (mut f, id) = numeric_clear_fixture();
    let open = aggregate_open(&mut f, &id);
    let before = f.s.export_project().unwrap();
    let bits = raw_bits(&f.s);
    let plan = json!({"base":"cleared","edits":[numeric_edit("FL1-H","FL2-H",35.,"detector"),numeric_edit("FL2-H","FL1-H",15.,"parameter")]});
    let edited = numeric_resolve(&mut f, &open, &plan);
    assert_eq!(
        edited["attempted"], 4,
        "three detector pulses plus one parameter edit"
    );
    assert_eq!(edited["applied"], 4);
    assert_eq!(edited["failures"], json!([]));
    let cleared_plan = json!({"base":"cleared","edits":[]});
    let cleared = numeric_resolve(&mut f, &open, &cleared_plan);
    let request = aggregate_request(
        &open,
        numeric_change(&edited, &plan, true),
        vec![numeric_change(&cleared, &cleared_plan, true)],
    );
    pure(
        &mut f.s,
        "preview_ordinary_aggregate_draft",
        request.clone(),
    );
    call(&mut f.s, "apply_ordinary_aggregate_draft", request);
    inverse(&f.s, &f.recipient, 0.15, 0.35);
    inverse_area(&f.s, &f.recipient, 0., 0.35);
    inverse(&f.s, &f.a, 0., 0.35);
    inverse_area(&f.s, &f.a, 0., 0.35);
    inverse(&f.s, &f.b, 0.15, 0.);
    inverse_area(&f.s, &f.b, 0., 0.);
    let accepted = aggregate_open(&mut f, &id);
    let parameters = accepted["model"]["parameters"].as_array().unwrap();
    for (r, receiver) in parameters.iter().enumerate() {
        for (c, source) in parameters.iter().enumerate() {
            let expected = match (receiver.as_str().unwrap(), source.as_str().unwrap()) {
                ("FL2-H", "FL1-H") | ("FL2-A", "FL1-A") => 0.35,
                ("FL1-H", "FL2-H") => 0.15,
                _ if r == c => 1.,
                _ => 0.,
            };
            assert_eq!(
                accepted["model"]["matrix"][r][c], expected,
                "old/bare/unassigned contribution leaked at {r}/{c}"
            );
        }
    }
    assert_eq!(raw_bits(&f.s), bits);
    assert_eq!(accepted["link"], true);
    let after = f.s.export_project().unwrap();
    roundtrip(&mut f.s, &before, &after);
}

fn aggregate_paste(grid: Value, row: usize, column: usize, text: &str) -> Value {
    json!({"paste":{"grid":grid,"row":row,"column":column,"text":text}})
}
fn aggregate_detector_paste(row: usize, column: usize, text: &str) -> Value {
    aggregate_paste(
        json!({"kind":"detector","ids":["FL1","FL2"]}),
        row,
        column,
        text,
    )
}
fn aggregate_parameter_paste(n: usize, row: usize, column: usize, text: &str) -> Value {
    aggregate_paste(
        json!({"kind":"parameter","indices":(0..n).collect::<Vec<_>>()}),
        row,
        column,
        text,
    )
}

#[test]
fn aggregate_clipboard_detector_headers_replay_full_grid_with_source_row_orientation() {
    let mut f = numeric_fixture();
    let id = configure(&mut f);
    let open = aggregate_open(&mut f, &id);
    let text = "source\tFL2\tFL1\nFL2\t100\t35\nFL1\t15\t100";
    // Header labels are not lookup keys; overlay remains positional.
    let plan = numeric_plan(vec![aggregate_detector_paste(0, 0, text)]);
    let result = numeric_resolve(&mut f, &open, &plan);
    assert_eq!(
        result["attempted"], 8,
        "full 2x2 grid with H/A, including diagonal"
    );
    assert_eq!(result["applied"], 8);
    assert_eq!(result["failures"], json!([]));
    assert_eq!(result["clipboard"]["replayed"], true);
    assert_eq!(
        result["clipboard"]["placed_cells"],
        json!([{"row":0,"column":1},{"row":1,"column":0}])
    );
    assert_eq!(
        result["clipboard"]["placed_receivers"],
        json!(["FL2", "FL1"])
    );
    assert_eq!(result["clipboard"]["skipped_cells"], 2);
    assert_eq!(
        result["model"]["matrix"],
        json!([
            [1., 0.15, 0., 0.],
            [0.35, 1., 0., 0.],
            [0., 0., 1., 0.15],
            [0., 0., 0.35, 1.]
        ])
    );
    let crlf = numeric_plan(vec![aggregate_detector_paste(
        0,
        0,
        &text.replace('\n', "\r\n"),
    )]);
    assert_eq!(numeric_resolve(&mut f, &open, &crlf), result);
}

#[test]
fn aggregate_clipboard_no_placement_still_replays_height_area_display_fallback() {
    let mut f = numeric_fixture();
    let id = configure(&mut f);
    let open = aggregate_open(&mut f, &id);
    let first = numeric_edit("FL1-H", "FL2-H", 0., "parameter");
    let initial = numeric_resolve(&mut f, &open, &numeric_plan(vec![first.clone()]));
    assert_eq!(initial["model"]["matrix"][1][0], 0.);
    assert_eq!(initial["model"]["matrix"][3][2], 0.2);
    let plan = numeric_plan(vec![first, aggregate_detector_paste(0, 1, "NaN")]);
    let result = numeric_resolve(&mut f, &open, &plan);
    assert_eq!(result["attempted"], 9);
    assert_eq!(result["applied"], 9);
    assert_eq!(result["clipboard"]["placed_cells"], json!([]));
    assert_eq!(result["clipboard"]["skipped_cells"], 1);
    assert_eq!(result["clipboard"]["replayed"], true);
    assert_eq!(
        result["model"]["matrix"][1][0], 0.2,
        "zero Height displays Area and full-grid replay writes it back"
    );
    assert_eq!(result["model"]["matrix"][3][2], 0.2);
    for text in ["", "header"] {
        let result = numeric_resolve(
            &mut f,
            &open,
            &numeric_plan(vec![aggregate_detector_paste(0, 0, text)]),
        );
        assert_eq!(result["attempted"], 0);
        assert_eq!(result["clipboard"]["replayed"], false);
        assert_eq!(result["model"], open["model"]);
    }
}

#[test]
fn aggregate_clipboard_mixed_numeric_and_paste_recipe_preserves_operation_order() {
    let mut f = numeric_fixture();
    let id = configure(&mut f);
    let open = aggregate_open(&mut f, &id);
    let cell = numeric_edit("FL1-H", "FL2-H", 40., "parameter");
    let paste = aggregate_detector_paste(0, 0, "NaN");
    let cell_then_paste = numeric_resolve(
        &mut f,
        &open,
        &numeric_plan(vec![cell.clone(), paste.clone()]),
    );
    let paste_then_cell = numeric_resolve(&mut f, &open, &numeric_plan(vec![paste, cell]));
    assert_eq!(cell_then_paste["attempted"], 9);
    assert_eq!(paste_then_cell["attempted"], 9);
    assert_eq!(cell_then_paste["model"]["matrix"][1][0], 0.4);
    assert_eq!(paste_then_cell["model"]["matrix"][1][0], 0.4);
    assert_eq!(cell_then_paste["model"]["matrix"][3][2], 0.4);
    assert_eq!(paste_then_cell["model"]["matrix"][3][2], 0.2);
    assert!(cell_then_paste["clipboard"].is_object());
    assert!(
        paste_then_cell["clipboard"].is_null(),
        "clipboard report belongs only to the final operation"
    );
}

#[test]
fn aggregate_clipboard_fixed_snapshot_partial_failure_survives_apply_and_history() {
    let mut f = numeric_fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let open = aggregate_open(&mut f, &id);
    let before = f.s.export_project().unwrap();
    let bits = raw_bits(&f.s);
    let first = numeric_edit("FL2-H", "FL1-H", 50., "parameter");
    let prior_plan = numeric_plan(vec![first.clone()]);
    let prior = numeric_resolve(&mut f, &open, &prior_plan);
    let plan = numeric_plan(vec![first, aggregate_detector_paste(0, 1, "200")]);
    let result = numeric_resolve(&mut f, &open, &plan);
    assert_eq!(result["attempted"], 9);
    assert_eq!(result["applied"], 7);
    assert_eq!(result["failures"].as_array().unwrap().len(), 2);
    assert_eq!(result["failures"][0]["source"], "FL1-H");
    assert_eq!(result["failures"][0]["target"], "FL2-H");
    assert_eq!(result["failures"][0]["percent"], 200.);
    // The frozen full-table upper=50 is replayed after Area lower=200.
    // That Area attempt fails, so the original reciprocal Area=10 survives.
    assert_eq!(result["failures"][1]["source"], "FL2-A");
    assert_eq!(result["failures"][1]["target"], "FL1-A");
    assert_eq!(result["failures"][1]["percent"], 50.);
    assert_eq!(result["model"]["matrix"][1][0], 0.2);
    assert_eq!(result["model"]["matrix"][0][1], 0.5);
    assert_eq!(result["model"]["matrix"][3][2], 2.);
    assert_eq!(result["model"]["matrix"][2][3], 0.1);
    let request = aggregate_request(
        &open,
        numeric_change(&result, &plan, true),
        vec![numeric_change(&prior, &prior_plan, true)],
    );
    let preview = pure(
        &mut f.s,
        "preview_ordinary_aggregate_draft",
        request.clone(),
    );
    assert_eq!(preview["state"]["model"], result["model"]);
    call(&mut f.s, "apply_ordinary_aggregate_draft", request);
    inverse(&f.s, &f.recipient, 0.5, 0.2);
    inverse_area(&f.s, &f.recipient, 0.1, 2.);
    inverse(&f.s, &f.a, 0., 0.2);
    inverse_area(&f.s, &f.a, 0., 2.);
    inverse(&f.s, &f.b, 0.5, 0.);
    inverse_area(&f.s, &f.b, 0.1, 0.);
    assert_eq!(raw_bits(&f.s), bits);
    assert!(sample(&f.s, &f.recipient).ordinary_source.is_some());
    let after = f.s.export_project().unwrap();
    roundtrip(&mut f.s, &before, &after);
}

#[test]
fn aggregate_clipboard_parameter_grid_protects_diagonal_and_unassigned_counterparts() {
    let mut f = numeric_fixture();
    let id = configure(&mut f);
    let open = aggregate_open(&mut f, &id);
    let text="source\tH1\tH2\tA1\tA2\nH1\t800\t35\t0\t0\nH2\t15\t800\t0\t0\nA1\t0\t0\t800\t80\nA2\t0\t0\t70\t800";
    let plan = numeric_plan(vec![aggregate_parameter_paste(4, 0, 0, text)]);
    let result = numeric_resolve(&mut f, &open, &plan);
    assert_eq!(result["attempted"], 16);
    assert_eq!(result["applied"], 16);
    assert_eq!(
        result["clipboard"]["placed_cells"],
        json!([{"row":0,"column":1},{"row":1,"column":0}])
    );
    assert_eq!(
        result["clipboard"]["placed_receivers"],
        json!(["FL2-H", "FL1-H"])
    );
    assert_eq!(result["clipboard"]["skipped_cells"], 14);
    assert_eq!(
        result["model"]["matrix"],
        json!([
            [1., 0.15, 0., 0.],
            [0.35, 1., 0., 0.],
            [0., 0., 1., 0.1],
            [0., 0., 0.2, 1.]
        ])
    );
    let invalid = numeric_plan(vec![aggregate_parameter_paste(
        4,
        0,
        1,
        "NaN\tInfinity\t-1\t801",
    )]);
    let skipped = numeric_resolve(&mut f, &open, &invalid);
    assert_eq!(skipped["model"], open["model"]);
    assert_eq!(skipped["clipboard"]["placed_cells"], json!([]));
    assert_eq!(skipped["clipboard"]["skipped_cells"], 4);
    let boundaries = numeric_plan(vec![
        aggregate_parameter_paste(4, 0, 1, "800"),
        aggregate_parameter_paste(4, 1, 0, "0"),
    ]);
    let bounded = numeric_resolve(&mut f, &open, &boundaries);
    assert_eq!(bounded["model"]["matrix"][1][0], 8.);
    assert_eq!(bounded["model"]["matrix"][0][1], 0.);
    assert_eq!(bounded["failures"], json!([]));
}

#[test]
fn aggregate_clipboard_rejects_incomplete_grids_mixed_shapes_tampered_models_and_stale_base() {
    let mut f = numeric_fixture();
    let id = configure(&mut f);
    let open = aggregate_open(&mut f, &id);
    for grid in [
        json!({"kind":"detector","ids":["FL2","FL1"]}),
        json!({"kind":"detector","ids":["FL1"]}),
        json!({"kind":"detector","ids":["FL1","FL1"]}),
        json!({"kind":"parameter","indices":[0,1]}),
        json!({"kind":"parameter","indices":[1,0,2,3]}),
        json!({"kind":"parameter","indices":[0,1,2,4]}),
        json!({"kind":"parameter","indices":[0,1,2,2]}),
    ] {
        reject(
            &mut f.s,
            "resolve_ordinary_aggregate_numeric",
            json!({"specimen_id":id,"base":open["base"],"numeric":numeric_plan(vec![aggregate_paste(grid,0,1,"35")])}),
        );
    }
    let mut mixed = numeric_edit("FL1-H", "FL2-H", 35., "parameter");
    mixed["paste"] = aggregate_detector_paste(0, 1, "35")["paste"].clone();
    for operation in [
        mixed,
        aggregate_detector_paste(2, 0, "35"),
        aggregate_parameter_paste(4, 0, 4, "35"),
    ] {
        reject(
            &mut f.s,
            "resolve_ordinary_aggregate_numeric",
            json!({"specimen_id":id,"base":open["base"],"numeric":numeric_plan(vec![operation])}),
        );
    }
    let plan = numeric_plan(vec![aggregate_detector_paste(0, 1, "35")]);
    let result = numeric_resolve(&mut f, &open, &plan);
    let mut forged = numeric_change(&result, &plan, false);
    forged["model"]["matrix"][3][2] = json!(0.7);
    for command in [
        "preview_ordinary_aggregate_draft",
        "apply_ordinary_aggregate_draft",
    ] {
        reject(
            &mut f.s,
            command,
            aggregate_request(&open, forged.clone(), vec![]),
        );
    }
    call(
        &mut f.s,
        "apply_ordinary_aggregate_draft",
        aggregate_request(&open, numeric_change(&result, &plan, false), vec![]),
    );
    reject(
        &mut f.s,
        "resolve_ordinary_aggregate_numeric",
        json!({"specimen_id":id,"base":open["base"],"numeric":plan}),
    );
}

#[test]
fn aggregate_clipboard_text_budget_applies_to_each_paste_and_whole_recipe() {
    let mut f = numeric_fixture();
    let id = configure(&mut f);
    let open = aggregate_open(&mut f, &id);
    for edits in [
        vec![aggregate_detector_paste(0, 0, &" ".repeat(1_048_577))],
        vec![
            aggregate_detector_paste(0, 0, &" ".repeat(524_289)),
            aggregate_detector_paste(0, 0, &" ".repeat(524_289)),
        ],
    ] {
        reject(
            &mut f.s,
            "resolve_ordinary_aggregate_numeric",
            json!({"specimen_id":id,"base":open["base"],"numeric":numeric_plan(edits)}),
        );
    }
    let exact = numeric_plan(vec![aggregate_detector_paste(0, 0, &" ".repeat(1_048_576))]);
    let result = numeric_resolve(&mut f, &open, &exact);
    assert_eq!(result["model"], open["model"]);
    assert_eq!(result["attempted"], 0);
    assert_eq!(result["clipboard"]["replayed"], false);
}

#[test]
fn aggregate_clipboard_parameter_positions_are_canonical_not_metadata_raw_indices() {
    let mut f = numeric_fixture();
    for sample in &mut f.s.samples {
        sample.original.channels.insert(
            0,
            Channel {
                name: "FSC-H".into(),
                label: "scatter".into(),
                range: 262144.,
            },
        );
        sample
            .original
            .columns
            .insert(0, vec![123.; sample.original.events()]);
        sample.settings.x += 1;
        sample.settings.y += 1;
        for plot in &mut sample.plots {
            plot.settings.x += 1;
            plot.settings.y += 1;
        }
        for gate in &mut sample.gates {
            if let flow_core::session::GateDefinition::Geometry(geometry) = &mut gate.definition {
                geometry.x += 1;
                geometry.y += 1;
            }
        }
    }
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let open = aggregate_open(&mut f, &id);
    assert_eq!(
        sample(&f.s, &f.a)
            .compensation_state
            .as_ref()
            .unwrap()
            .channels,
        vec![1, 2, 3, 4]
    );
    assert_eq!(
        open["model"]["parameters"],
        json!(["FL1-H", "FL2-H", "FL1-A", "FL2-A"])
    );
    let plan = numeric_plan(vec![aggregate_parameter_paste(4, 0, 1, "35")]);
    let result = numeric_resolve(&mut f, &open, &plan);
    assert_eq!(result["clipboard"]["placed_receivers"], json!(["FL2-H"]));
    assert_eq!(result["model"]["matrix"][1][0], 0.35);
    assert_eq!(result["model"]["matrix"][3][2], 0.2);
    call(
        &mut f.s,
        "apply_ordinary_aggregate_draft",
        aggregate_request(&open, numeric_change(&result, &plan, true), vec![]),
    );
    inverse(&f.s, &f.recipient, 0.1, 0.35);
    inverse_area(&f.s, &f.recipient, 0.1, 0.2);
    for sample in &f.s.samples {
        assert_eq!(sample.data().columns[0], sample.original.columns[0]);
    }
}

#[test]
fn aggregate_clipboard_unassigned_detector_is_read_only_even_during_full_replay() {
    let (mut f, id) = numeric_clear_fixture();
    let open = aggregate_open(&mut f, &id);
    let plan = numeric_plan(vec![aggregate_paste(
        json!({"kind":"detector","ids":["FL1","FL2","FL3"]}),
        0,
        2,
        "70",
    )]);
    let result = numeric_resolve(&mut f, &open, &plan);
    assert_eq!(result["clipboard"]["placed_cells"], json!([]));
    assert_eq!(result["clipboard"]["skipped_cells"], 1);
    assert_eq!(result["clipboard"]["replayed"], true);
    let parameters = result["model"]["parameters"].as_array().unwrap();
    let index = |name: &str| parameters.iter().position(|p| p == name).unwrap();
    for (receiver, source) in [
        ("FL3-H", "FL1-H"),
        ("FL3-A", "FL1-A"),
        ("FL3-H", "FL2-H"),
        ("FL3-A", "FL2-A"),
    ] {
        let (r, c) = (index(receiver), index(source));
        assert_eq!(
            result["model"]["matrix"][r][c], open["model"]["matrix"][r][c],
            "protected {source} -> {receiver}"
        );
    }
    assert_eq!(
        result["model"]["matrix"][index("FL2-A")][index("FL1-A")],
        0.35,
        "assigned pair still participates in full replay"
    );
}

fn removal_request(f: &mut Fixture, specimen_id: &str, sample_id: &str) -> Value {
    let open = pure(
        &mut f.s,
        "open_ordinary_specimen",
        json!({"node_id":f.node}),
    );
    json!({"specimen_id":specimen_id,"sample_id":sample_id,"base":open["base"]})
}
fn assert_removal_project_exact(actual: &str, expected: &str) {
    fn difference(a: &Value, b: &Value, path: &str) -> Option<String> {
        if a == b {
            return None;
        }
        if let (Some(a), Some(b)) = (a.as_object(), b.as_object()) {
            for key in a.keys().chain(b.keys()) {
                if let Some(diff) = difference(
                    &a.get(key).cloned().unwrap_or(Value::Null),
                    &b.get(key).cloned().unwrap_or(Value::Null),
                    &format!("{path}/{key}"),
                ) {
                    return Some(diff);
                }
            }
        }
        if let (Some(a), Some(b)) = (a.as_array(), b.as_array()) {
            if a.len() == b.len() {
                for (i, (a, b)) in a.iter().zip(b).enumerate() {
                    if let Some(diff) = difference(a, b, &format!("{path}/{i}")) {
                        return Some(diff);
                    }
                }
            }
        }
        Some(format!("{path}: actual={a} expected={b}"))
    }
    let actual: Value = serde_json::from_str(actual).unwrap();
    let expected: Value = serde_json::from_str(expected).unwrap();
    assert!(
        actual == expected,
        "{}",
        difference(&actual, &expected, "project").unwrap_or_default()
    );
}
fn removal_roundtrip(s: &mut Session, before: &str, after: &str) {
    call(s, "undo_compensation", json!({}));
    assert_removal_project_exact(&s.export_project().unwrap(), before);
    call(s, "redo_compensation", json!({}));
    assert_removal_project_exact(&s.export_project().unwrap(), after);
    let mut reopened = Session::default();
    reopened.import_project(after).unwrap();
    assert_eq!(raw_bits(&reopened), raw_bits(s));
    assert_eq!(reopened.experiment_hierarchy, s.experiment_hierarchy);
    assert_eq!(reopened.ordinary_specimens, s.ordinary_specimens);
    for (old, new) in s.samples.iter().zip(&reopened.samples) {
        assert_eq!(old.id, new.id);
        assert_eq!(old.compensation_state, new.compensation_state);
        assert_eq!(old.ordinary_source, new.ordinary_source);
        assert_eq!(
            old.ordinary_control
                .as_ref()
                .map(|c| (&c.owned_parameters, c.manual)),
            new.ordinary_control
                .as_ref()
                .map(|c| (&c.owned_parameters, c.manual))
        );
        let bits = |sample: &Sample| {
            sample
                .data()
                .columns
                .iter()
                .flatten()
                .map(|v| v.to_bits())
                .collect::<Vec<_>>()
        };
        assert_eq!(bits(old), bits(new));
    }
}
fn reverse_sample_axes(sample: &mut Sample) {
    let n = sample.original.channels.len();
    sample.original.channels.reverse();
    sample.original.columns.reverse();
    sample.settings.x = n - 1 - sample.settings.x;
    sample.settings.y = n - 1 - sample.settings.y;
    for plot in &mut sample.plots {
        plot.settings.x = n - 1 - plot.settings.x;
        plot.settings.y = n - 1 - plot.settings.y;
    }
    for gate in &mut sample.gates {
        if let flow_core::session::GateDefinition::Geometry(g) = &mut gate.definition {
            g.x = n - 1 - g.x;
            g.y = n - 1 - g.y;
        }
    }
}
fn pair_inverse(s: &Session, id: &str, x_name: &str, y_name: &str, upper: f64, lower: f64) {
    let sample = sample(s, id);
    let index = |name: &str| {
        sample
            .original
            .channels
            .iter()
            .position(|c| c.name == name)
            .unwrap()
    };
    let (x, y) = (index(x_name), index(y_name));
    for event in 0..sample.original.events() {
        let (a, b) = (
            f64::from(sample.original.columns[x][event]),
            f64::from(sample.original.columns[y][event]),
        );
        for (axis, wanted) in [
            (x, (a - upper * b) / (1. - upper * lower)),
            (y, (b - lower * a) / (1. - upper * lower)),
        ] {
            assert!(
                (f64::from(sample.data().columns[axis][event]) - wanted).abs()
                    <= 2e-6 * wanted.abs().max(1.)
            );
        }
    }
}

#[test]
fn ordinary_removal_detaches_real_donor_cleans_named_counterparts_and_updates_linked_recipient() {
    let mut f = numeric_fixture();
    let b = f.b.clone();
    reverse_sample_axes(f.s.samples.iter_mut().find(|s| s.id == b).unwrap());
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let before = f.s.export_project().unwrap();
    let bits = raw_bits(&f.s);
    let removed_model = sample(&f.s, &f.a).compensation_state.clone();
    let removed_working = sample(&f.s, &f.a).data().clone();
    let a = f.a.clone();
    let request = removal_request(&mut f, &id, &a);
    let preview = pure(
        &mut f.s,
        "preview_ordinary_control_removal",
        request.clone(),
    );
    assert_eq!(preview["removed_sample_id"], f.a);
    assert_eq!(preview["attempted"], 8);
    assert_eq!(preview["applied"], 8);
    assert_eq!(preview["failures"], json!([]));
    assert_eq!(
        preview["state"]["config"]["controls"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_identity(&preview["state"]["aggregate"]["matrix"]);
    let view = call(&mut f.s, "remove_ordinary_control", request);
    assert_eq!(raw_bits(&f.s), bits);
    assert_eq!(f.s.samples.len(), 3);
    let removed = sample(&f.s, &f.a);
    assert_eq!(removed.compensation_state, removed_model);
    assert_eq!(json!(removed.data()), json!(removed_working));
    assert!(removed.ordinary_control.is_none());
    assert!(removed.ordinary_source.is_none());
    let detached = view["experiment_hierarchy"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == preview["detached_node_id"])
        .unwrap();
    assert!(detached["sample_ids"]
        .as_array()
        .unwrap()
        .contains(&json!(f.a)));
    assert!(detached["control"].is_null());
    let owner = view["experiment_hierarchy"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == f.node)
        .unwrap();
    assert_eq!(detached["parent_id"], owner["parent_id"]);
    assert!(!owner["sample_ids"]
        .as_array()
        .unwrap()
        .contains(&json!(f.a)));
    inverse(&f.s, &f.recipient, 0., 0.);
    inverse_area(&f.s, &f.recipient, 0., 0.);
    inverse(&f.s, &f.b, 0., 0.);
    inverse_area(&f.s, &f.b, 0., 0.);
    assert!(!sample(&f.s, &f.b).ordinary_control.as_ref().unwrap().manual);
    assert!(sample(&f.s, &f.recipient).ordinary_source.is_some());
    let after = f.s.export_project().unwrap();
    removal_roundtrip(&mut f.s, &before, &after);
}

#[test]
fn ordinary_removal_cleans_both_directions_height_area_bare_but_preserves_width() {
    let mut f = numeric_fixture();
    for sample in &mut f.s.samples {
        let channels = sample.original.channels[..2].to_vec();
        let columns = sample.original.columns[..2].to_vec();
        for suffix in ["", "-W"] {
            for (mut channel, values) in channels.clone().into_iter().zip(columns.clone()) {
                channel.name = channel.name.replace("-H", suffix);
                sample.original.channels.push(channel);
                sample.original.columns.push(values);
            }
        }
    }
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let donor = sample(&f.s, &f.b);
    let mut edited = donor.compensation_state.clone().unwrap();
    let index = |name: &str| {
        edited
            .channels
            .iter()
            .position(|i| donor.original.channels[*i].name == name)
            .unwrap()
    };
    for (suffix, lower, upper) in [
        ("-H", 0.35, 0.45),
        ("-A", 0.25, 0.55),
        ("", 0.15, 0.65),
        ("-W", 0.05, 0.75),
    ] {
        let (x, y) = (
            index(&format!("FL1{suffix}")),
            index(&format!("FL2{suffix}")),
        );
        edited.matrix[y][x] = lower;
        edited.matrix[x][y] = upper;
    }
    select(&mut f.s, &f.b);
    call(
        &mut f.s,
        "compensate",
        serde_json::to_value(edited).unwrap(),
    );
    let before = f.s.export_project().unwrap();
    let bits = raw_bits(&f.s);
    let a = f.a.clone();
    let request = removal_request(&mut f, &id, &a);
    let preview = pure(
        &mut f.s,
        "preview_ordinary_control_removal",
        request.clone(),
    );
    assert_eq!(preview["attempted"], 12);
    assert_eq!(preview["applied"], 12);
    assert_eq!(preview["failures"], json!([]));
    call(&mut f.s, "remove_ordinary_control", request);
    for suffix in ["-H", "-A", ""] {
        pair_inverse(
            &f.s,
            &f.b,
            &format!("FL1{suffix}"),
            &format!("FL2{suffix}"),
            0.,
            0.,
        );
    }
    pair_inverse(&f.s, &f.b, "FL1-W", "FL2-W", 0.75, 0.05);
    assert!(
        sample(&f.s, &f.b).ordinary_control.as_ref().unwrap().manual,
        "nonowned Width edits still distinguish the full donor current matrix from automatic"
    );
    let auto = &sample(&f.s, &f.b)
        .ordinary_control
        .as_ref()
        .unwrap()
        .automatic_model;
    assert_identity(&serde_json::to_value(auto).unwrap()["matrix"]);
    inverse(&f.s, &f.recipient, 0., 0.);
    inverse_area(&f.s, &f.recipient, 0., 0.);
    assert_eq!(raw_bits(&f.s), bits);
    let after = f.s.export_project().unwrap();
    removal_roundtrip(&mut f.s, &before, &after);
}

#[test]
fn ordinary_removal_reconciles_manual_flag_after_only_manual_terms_are_removed() {
    let mut f = numeric_fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let open = aggregate_open(&mut f, &id);
    let plan = numeric_plan(vec![numeric_edit("FL2-H", "FL1-H", 47., "detector")]);
    let result = numeric_resolve(&mut f, &open, &plan);
    call(
        &mut f.s,
        "apply_ordinary_aggregate_draft",
        aggregate_request(&open, numeric_change(&result, &plan, true), vec![]),
    );
    assert!(sample(&f.s, &f.b).ordinary_control.as_ref().unwrap().manual);
    let a = f.a.clone();
    let request = removal_request(&mut f, &id, &a);
    call(&mut f.s, "remove_ordinary_control", request);
    let remaining = sample(&f.s, &f.b);
    let owner = remaining.ordinary_control.as_ref().unwrap();
    assert!(!owner.manual);
    assert_identity(&json!(
        remaining.compensation_state.as_ref().unwrap().matrix
    ));
    assert_identity(&serde_json::to_value(&owner.automatic_model).unwrap()["matrix"]);
}

#[test]
fn ordinary_removal_retains_other_receiver_contributions_and_does_not_relink_detached_samples() {
    let (mut f, id) = numeric_clear_fixture();
    let mut extra = sample(&f.s, &f.recipient).original.clone();
    extra.name = "detached receiver".into();
    f.s.add_dataset(extra).unwrap();
    let detached = f.s.active_id.clone().unwrap();
    call(
        &mut f.s,
        "link_ordinary_specimen",
        json!({"specimen_id":id,"target_ids":[detached]}),
    );
    let mut manual = sample(&f.s, &detached).compensation_state.clone().unwrap();
    manual.matrix[0][1] += 0.031;
    call(
        &mut f.s,
        "compensate",
        serde_json::to_value(manual).unwrap(),
    );
    assert!(sample(&f.s, &detached).ordinary_source.is_none());
    let detached_model = sample(&f.s, &detached).compensation_state.clone();
    let detached_data = sample(&f.s, &detached).data().clone();
    let before = f.s.export_project().unwrap();
    let bits = raw_bits(&f.s);
    let a = f.a.clone();
    let request = removal_request(&mut f, &id, &a);
    call(&mut f.s, "remove_ordinary_control", request);
    assert!(sample(&f.s, &f.b).ordinary_control.as_ref().unwrap().manual);
    assert_eq!(sample(&f.s, &detached).compensation_state, detached_model);
    assert_eq!(json!(sample(&f.s, &detached).data()), json!(detached_data));
    assert!(sample(&f.s, &detached).ordinary_source.is_none());
    // Once FL1 is removed, remaining source FL2 contributes independently to
    // unassigned FL3 and bare FL1 receiver; their raw rows minus source leakage
    // give an independent triangular inverse, regardless of raw channel order.
    for id in [&f.b, &f.recipient] {
        let sample = sample(&f.s, id);
        let index = |name: &str| {
            sample
                .original
                .channels
                .iter()
                .position(|c| c.name == name)
                .unwrap()
        };
        for (source, target, coefficient) in [
            ("FL2-H", "FL3-H", 0.15),
            ("FL2-A", "FL3-A", 0.25),
            ("FL2-H", "FL1", 0.06),
        ] {
            let (s, r) = (index(source), index(target));
            for event in 0..sample.original.events() {
                let expected = f64::from(sample.original.columns[r][event])
                    - coefficient * f64::from(sample.original.columns[s][event]);
                assert!(
                    (f64::from(sample.data().columns[r][event]) - expected).abs()
                        <= 2e-6 * expected.abs().max(1.)
                );
            }
        }
    }
    assert_eq!(raw_bits(&f.s), bits);
    let after = f.s.export_project().unwrap();
    removal_roundtrip(&mut f.s, &before, &after);
}

#[test]
fn ordinary_removal_last_donor_keeps_identity_registry_publication_and_uses_schema_42() {
    let mut f = numeric_fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let a = f.a.clone();
    let request = removal_request(&mut f, &id, &a);
    call(&mut f.s, "remove_ordinary_control", request);
    assert_eq!(
        serde_json::from_str::<Value>(&f.s.export_project().unwrap()).unwrap()["version"],
        41
    );
    let before = f.s.export_project().unwrap();
    let bits = raw_bits(&f.s);
    let b = f.b.clone();
    let request = removal_request(&mut f, &id, &b);
    let preview = pure(
        &mut f.s,
        "preview_ordinary_control_removal",
        request.clone(),
    );
    assert_eq!(preview["attempted"], 0);
    assert_eq!(preview["applied"], 0);
    assert_eq!(preview["failures"], json!([]));
    let view = call(&mut f.s, "remove_ordinary_control", request);
    assert_eq!(f.s.ordinary_specimens.len(), 1);
    assert!(f.s.ordinary_specimens[0].config.controls.is_empty());
    assert_eq!(
        f.s.ordinary_specimens[0].parameters,
        vec!["FL1-H", "FL2-H", "FL1-A", "FL2-A"]
    );
    assert_identity(&view["ordinary_specimens"][0]["aggregate"]["matrix"]);
    let node = view["experiment_hierarchy"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == f.node)
        .unwrap();
    assert_eq!(node["scope_enabled"], true);
    assert!(sample(&f.s, &f.recipient).ordinary_source.is_some());
    inverse(&f.s, &f.recipient, 0., 0.);
    inverse_area(&f.s, &f.recipient, 0., 0.);
    assert_eq!(raw_bits(&f.s), bits);
    let after = f.s.export_project().unwrap();
    let mut project: Value = serde_json::from_str(&after).unwrap();
    assert_eq!(project["version"], 42);
    project["version"] = json!(41);
    let mut older = Session::default();
    let untouched = format!("{older:?}");
    assert!(older.import_project(&project.to_string()).is_err());
    assert_eq!(format!("{older:?}"), untouched);
    removal_roundtrip(&mut f.s, &before, &after);
}

#[test]
fn ordinary_removal_unknown_nonmember_and_stale_requests_fail_atomically() {
    let mut f = numeric_fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let a = f.a.clone();
    let request = removal_request(&mut f, &id, &a);
    for command in [
        "preview_ordinary_control_removal",
        "remove_ordinary_control",
    ] {
        for (key, value) in [
            ("specimen_id", json!("missing")),
            ("sample_id", json!("missing")),
            ("sample_id", json!(f.recipient)),
            ("base", json!("stale")),
        ] {
            let mut invalid = request.clone();
            invalid[key] = value;
            reject(&mut f.s, command, invalid);
        }
    }
    call(&mut f.s, "remove_ordinary_control", request.clone());
    for command in [
        "preview_ordinary_control_removal",
        "remove_ordinary_control",
    ] {
        reject(&mut f.s, command, request.clone());
    }
    let late = removal_request(&mut f, &id, &a);
    reject(&mut f.s, "remove_ordinary_control", late);
}

#[test]
fn ordinary_removal_rejects_universal_negative_without_mutating_control_setup() {
    let mut f = numeric_fixture();
    let mut negative = sample(&f.s, &f.a).original.clone();
    negative.name = "universal negative".into();
    for (channel, values) in negative.channels.iter().zip(&mut negative.columns) {
        *values = vec![
            if channel.name.starts_with("FL1") {
                10.
            } else {
                20.
            };
            20
        ];
    }
    f.s.add_dataset(negative).unwrap();
    let negative_id = f.s.active_id.clone().unwrap();
    let plot = f.s.active().unwrap().active_plot_id.clone().unwrap();
    call(
        &mut f.s,
        "set_plot",
        json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}}),
    );
    let view = call(
        &mut f.s,
        "add_gate",
        json!({"plot_id":plot,"name":"Negative","shape":{"type":"range","min":0.,"max":100.}}),
    );
    f.config["universal_negative"] =
        json!({"sample_id":negative_id,"gate_id":view["selected_gate"]});
    let id = configure(&mut f);
    let request = removal_request(&mut f, &id, &negative_id);
    for command in [
        "preview_ordinary_control_removal",
        "remove_ordinary_control",
    ] {
        reject(&mut f.s, command, request.clone());
    }
}

#[test]
fn ordinary_removal_keeps_failed_height_then_applies_area_and_reverse_direction() {
    let mut f = numeric_fixture();
    for sample in &mut f.s.samples {
        let mut channel = sample.original.channels[0].clone();
        channel.name = "FL3-H".into();
        sample.original.channels.push(channel);
        sample
            .original
            .columns
            .push(vec![30.; sample.original.columns[0].len()]);
    }
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let donor = sample(&f.s, &f.b);
    let mut model = donor.compensation_state.clone().unwrap();
    let index = |name: &str| {
        model
            .channels
            .iter()
            .position(|i| donor.original.channels[*i].name == name)
            .unwrap()
    };
    let (x, y, z, xa, ya) = (
        index("FL1-H"),
        index("FL2-H"),
        index("FL3-H"),
        index("FL1-A"),
        index("FL2-A"),
    );
    // det([[1,.3,1],[.2,1,1],[0,1,1]]) = .14. Clearing .2
    // first is singular; retain it and then clearing .3 gives det .2.
    model.matrix[x][y] = 0.3;
    model.matrix[x][z] = 1.;
    model.matrix[y][x] = 0.2;
    model.matrix[y][z] = 1.;
    model.matrix[z][x] = 0.;
    model.matrix[z][y] = 1.;
    model.matrix[ya][xa] = 0.4;
    model.matrix[xa][ya] = 0.5;
    select(&mut f.s, &f.b);
    call(&mut f.s, "compensate", serde_json::to_value(model).unwrap());
    let before = f.s.export_project().unwrap();
    let raw = raw_bits(&f.s);
    let a = f.a.clone();
    let request = removal_request(&mut f, &id, &a);
    let preview = pure(
        &mut f.s,
        "preview_ordinary_control_removal",
        request.clone(),
    );
    assert_eq!(preview["attempted"], 8);
    assert_eq!(preview["applied"], 7);
    let failures = preview["failures"].as_array().unwrap();
    assert_eq!(failures.len(), 1);
    assert_eq!(failures[0]["sample_id"], f.b);
    assert_eq!(failures[0]["baseline"], "current");
    assert_eq!(failures[0]["source"], "FL1-H");
    assert_eq!(failures[0]["target"], "FL2-H");
    assert_eq!(failures[0]["percent"], 0.);
    assert!(!failures[0]["reason"].as_str().unwrap().is_empty());
    call(&mut f.s, "remove_ordinary_control", request);
    let donor = sample(&f.s, &f.b);
    let current = donor.compensation_state.as_ref().unwrap();
    assert_eq!(current.matrix[y][x], 0.2, "failed coefficient retained");
    assert_eq!(current.matrix[x][y], 0., "later reverse direction succeeds");
    assert_eq!(
        current.matrix[ya][xa], 0.,
        "Area continues after Height failure"
    );
    assert_eq!(current.matrix[xa][ya], 0.);
    let owner = donor.ordinary_control.as_ref().unwrap();
    assert!(owner.manual);
    assert!(
        owner.report.is_null(),
        "cleanup cannot claim a new population fit"
    );
    assert_identity(&serde_json::to_value(&owner.automatic_model).unwrap()["matrix"]);
    let raw_index = |name: &str| {
        donor
            .original
            .channels
            .iter()
            .position(|c| c.name == name)
            .unwrap()
    };
    let (x, y, z) = (raw_index("FL1-H"), raw_index("FL2-H"), raw_index("FL3-H"));
    for i in 0..donor.original.columns[x].len() {
        let measured = &donor.original.columns;
        let expected_x = (measured[y][i] - measured[z][i]) / 0.2;
        let expected_z = measured[x][i] - expected_x;
        let expected_y = measured[z][i] - expected_z;
        for (column, expected) in [(x, expected_x), (y, expected_y), (z, expected_z)] {
            assert!(
                (donor.data().columns[column][i] - expected).abs() < 2e-6 * expected.abs().max(1.)
            );
        }
    }
    // Aggregation uses only the remaining donor's owned FL2 columns. The
    // retained failed coefficient is in removed FL1's column and cannot leak.
    pair_inverse(&f.s, &f.recipient, "FL2-H", "FL3-H", 0., 1.);
    inverse_area(&f.s, &f.recipient, 0., 0.);
    assert_eq!(raw_bits(&f.s), raw);
    let after = f.s.export_project().unwrap();
    removal_roundtrip(&mut f.s, &before, &after);
}

// Universal-negative removal uses each retained donor's own negative population.
// The external (30,40) and local (10,20) baselines deliberately differ, so a
// no-op removal or accidental reuse of the shared negative cannot pass.
fn universal_negative_fixture() -> (Fixture, String) {
    let mut f = fixture();
    let mut negative = data(None, false);
    negative.name = "Shared negative (distinct baseline)".into();
    negative.columns = vec![vec![30.; 40], vec![40.; 40]];
    f.s.add_dataset(negative).unwrap();
    let negative_id = f.s.active_id.clone().unwrap();
    let plot = f.s.active().unwrap().active_plot_id.clone().unwrap();
    call(
        &mut f.s,
        "set_plot",
        json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}}),
    );
    let view = call(
        &mut f.s,
        "add_gate",
        json!({"plot_id":plot,"name":"Shared negative","shape":{"type":"range","min":0.,"max":100.}}),
    );
    f.config["universal_negative"] =
        json!({"sample_id":negative_id,"gate_id":view["selected_gate"]});
    (f, negative_id)
}

#[test]
fn ordinary_negative_removal_uses_local_populations_with_reordered_channels_and_exact_history() {
    let (mut f, negative_id) = universal_negative_fixture();
    let b = f.b.clone();
    reverse_sample_axes(f.s.samples.iter_mut().find(|s| s.id == b).unwrap());
    select(&mut f.s, &negative_id);
    call(
        &mut f.s,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.03],[0.04,1.]],"method":"compensation"}),
    );
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let upper = (110. - 30.) / (1020. - 40.);
    let lower = (220. - 40.) / (1010. - 30.);
    inverse(&f.s, &f.recipient, upper, lower);
    let before = f.s.export_project().unwrap();
    let bits = raw_bits(&f.s);
    let negative_model = sample(&f.s, &negative_id).compensation_state.clone();
    let negative_working = sample(&f.s, &negative_id).data().clone();
    let histories = f.s.compensation_history.len();
    let request = removal_request(&mut f, &id, &negative_id);
    let preview = pure(
        &mut f.s,
        "preview_ordinary_negative_removal",
        request.clone(),
    );
    assert_eq!(preview["removed_sample_id"], negative_id);
    assert!(preview["state"]["config"]["universal_negative"].is_null());
    assert_eq!(preview["state"]["config"]["controls"], f.config["controls"]);
    assert_eq!(
        preview["state"]["aggregate"]["matrix"],
        json!([[1., 0.1], [0.2, 1.]])
    );
    for affected in [&f.a, &f.b, &f.recipient] {
        assert!(preview["affected_sample_ids"]
            .as_array()
            .unwrap()
            .contains(&json!(affected)));
    }
    let view = call(&mut f.s, "remove_ordinary_negative", request);
    assert_eq!(f.s.compensation_history.len(), histories + 1);
    assert_eq!(raw_bits(&f.s), bits);
    assert_eq!(f.s.samples.len(), 4);
    assert_eq!(
        sample(&f.s, &negative_id).compensation_state,
        negative_model
    );
    assert_eq!(
        json!(sample(&f.s, &negative_id).data()),
        json!(negative_working)
    );
    assert!(sample(&f.s, &negative_id).ordinary_control.is_none());
    assert!(sample(&f.s, &negative_id).ordinary_source.is_none());
    let detached = view["experiment_hierarchy"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == preview["detached_node_id"])
        .unwrap();
    assert!(detached["sample_ids"]
        .as_array()
        .unwrap()
        .contains(&json!(negative_id)));
    assert!(detached["control"].is_null());
    inverse(&f.s, &f.a, 0., 0.2);
    inverse(&f.s, &f.b, 0.1, 0.);
    inverse(&f.s, &f.recipient, 0.1, 0.2);
    for donor in [&f.a, &f.b] {
        let owner = sample(&f.s, donor).ordinary_control.as_ref().unwrap();
        assert!(!owner.manual);
        assert!(owner.error.is_none());
        assert_eq!(owner.report["negative_sample_id"], donor.as_str());
        assert_eq!(owner.report["negative_events"], 100);
        assert_eq!(owner.report["positive_events"], 100);
    }
    let after = f.s.export_project().unwrap();
    removal_roundtrip(&mut f.s, &before, &after);
}

#[test]
fn ordinary_negative_removal_retains_manual_current_updates_baseline_and_respects_detached_receiver(
) {
    let (mut f, negative_id) = universal_negative_fixture();
    let mut extra = data(None, false);
    extra.name = "Independent recipient".into();
    f.s.add_dataset(extra).unwrap();
    let detached = f.s.active_id.clone().unwrap();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    call(
        &mut f.s,
        "link_ordinary_specimen",
        json!({"specimen_id":id,"target_ids":[detached]}),
    );
    select(&mut f.s, &detached);
    call(
        &mut f.s,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.07],[0.31,1.]],"method":"compensation"}),
    );
    assert!(sample(&f.s, &detached).ordinary_source.is_none());
    edit_a(&mut f, 0.35);
    let before = f.s.export_project().unwrap();
    let bits = raw_bits(&f.s);
    let manual_model = sample(&f.s, &f.a).compensation_state.clone();
    let detached_model = sample(&f.s, &detached).compensation_state.clone();
    let request = removal_request(&mut f, &id, &negative_id);
    pure(
        &mut f.s,
        "preview_ordinary_negative_removal",
        request.clone(),
    );
    call(&mut f.s, "remove_ordinary_negative", request);
    let owner = sample(&f.s, &f.a).ordinary_control.as_ref().unwrap();
    assert!(owner.manual);
    assert_eq!(sample(&f.s, &f.a).compensation_state, manual_model);
    assert_eq!(owner.automatic_model.as_ref().unwrap().matrix[1][0], 0.2);
    inverse(&f.s, &f.a, 0., 0.35);
    inverse(&f.s, &f.recipient, 0.1, 0.35);
    inverse(&f.s, &detached, 0.07, 0.31);
    assert_eq!(sample(&f.s, &detached).compensation_state, detached_model);
    assert!(sample(&f.s, &detached).ordinary_source.is_none());
    assert_eq!(raw_bits(&f.s), bits);
    let after = f.s.export_project().unwrap();
    removal_roundtrip(&mut f.s, &before, &after);
}

#[test]
fn ordinary_negative_removal_full_precision_reconciliation_resumes_matching_manual_donor() {
    let (mut f, negative_id) = universal_negative_fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    // Different from the external-negative fit but display-equivalent to the
    // new local fit. Returning to automatic must install its precise value.
    edit_a(&mut f, 0.2000000001);
    assert!(sample(&f.s, &f.a).ordinary_control.as_ref().unwrap().manual);
    let before = f.s.export_project().unwrap();
    let request = removal_request(&mut f, &id, &negative_id);
    call(&mut f.s, "remove_ordinary_negative", request);
    assert!(!sample(&f.s, &f.a).ordinary_control.as_ref().unwrap().manual);
    assert_eq!(matrix(&f.s, &f.a)[1][0], 0.2);
    inverse(&f.s, &f.recipient, 0.1, 0.2);
    let after = f.s.export_project().unwrap();
    removal_roundtrip(&mut f.s, &before, &after);
}

#[test]
fn ordinary_negative_removal_missing_local_negative_resets_automatic_matrix_and_roundtrips() {
    let (mut f, negative_id) = universal_negative_fixture();
    f.config["controls"][0]["negative_gate_id"] = Value::Null;
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let before = f.s.export_project().unwrap();
    let bits = raw_bits(&f.s);
    let retained = sample(&f.s, &f.a).compensation_state.clone();
    let request = removal_request(&mut f, &id, &negative_id);
    pure(
        &mut f.s,
        "preview_ordinary_negative_removal",
        request.clone(),
    );
    call(&mut f.s, "remove_ordinary_negative", request);
    let owner = sample(&f.s, &f.a).ordinary_control.as_ref().unwrap();
    assert!(owner.automatic_model.is_some());
    assert_identity(&json!(owner.automatic_model.as_ref().unwrap().matrix));
    assert!(!owner.manual);
    assert_eq!(serde_json::to_value(owner.status).unwrap(), "valid");
    assert_ne!(sample(&f.s, &f.a).compensation_state, retained);
    assert_eq!(owner.report["reset_reason"], "missing_negative_population");
    inverse(&f.s, &f.a, 0., 0.);
    inverse(&f.s, &f.recipient, 0.1, 0.);
    assert_eq!(raw_bits(&f.s), bits);
    let after = f.s.export_project().unwrap();
    let mut project: Value = serde_json::from_str(&after).unwrap();
    assert_eq!(project["version"], 43);
    for version in [41, 42] {
        project["version"] = json!(version);
        let mut reader = Session::default();
        let unchanged = reader.export_project().unwrap();
        assert!(reader.import_project(&project.to_string()).is_err());
        assert_eq!(reader.export_project().unwrap(), unchanged);
    }
    removal_roundtrip(&mut f.s, &before, &after);
}

#[test]
fn ordinary_negative_removal_empty_local_population_obeys_require_events_and_zero_statistics() {
    for policy in ["require_events", "zero_statistics"] {
        let (mut f, negative_id) = universal_negative_fixture();
        select(&mut f.s, &f.a);
        let gate = f.config["controls"][0]["negative_gate_id"].clone();
        call(
            &mut f.s,
            "set_gate",
            json!({"id":gate,"shape":{"type":"range","min":3000.,"max":4000.}}),
        );
        f.config["empty_population_policy"] = json!(policy);
        let id = configure(&mut f);
        publish(&mut f, &id, true);
        let before = f.s.export_project().unwrap();
        let bits = raw_bits(&f.s);
        let retained = sample(&f.s, &f.a).compensation_state.clone();
        let request = removal_request(&mut f, &id, &negative_id);
        pure(
            &mut f.s,
            "preview_ordinary_negative_removal",
            request.clone(),
        );
        call(&mut f.s, "remove_ordinary_negative", request);
        let owner = sample(&f.s, &f.a).ordinary_control.as_ref().unwrap();
        if policy == "require_events" {
            assert!(owner.automatic_model.is_none());
            assert!(owner
                .error
                .as_deref()
                .is_some_and(|e| e.contains("contain events")));
            assert_eq!(sample(&f.s, &f.a).compensation_state, retained);
            inverse(&f.s, &f.recipient, 0.1, (220. - 40.) / (1010. - 30.));
        } else {
            assert!(owner.error.is_none());
            assert_eq!(owner.report["negative_events"], 0);
            assert_eq!(owner.report["positive_events"], 100);
            assert!(!owner.report["warnings"].as_array().unwrap().is_empty());
            inverse(&f.s, &f.a, 0., 220. / 1010.);
            inverse(&f.s, &f.recipient, 0.1, 220. / 1010.);
        }
        assert_eq!(raw_bits(&f.s), bits);
        let after = f.s.export_project().unwrap();
        removal_roundtrip(&mut f.s, &before, &after);
    }
}

#[test]
fn ordinary_negative_removal_wrong_nonmember_unknown_and_stale_requests_are_atomic() {
    let (mut f, negative_id) = universal_negative_fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let request = removal_request(&mut f, &id, &negative_id);
    for command in [
        "preview_ordinary_negative_removal",
        "remove_ordinary_negative",
    ] {
        for sample_id in [&f.a, &f.recipient, "missing-sample"] {
            let mut invalid = request.clone();
            invalid["sample_id"] = json!(sample_id);
            reject(&mut f.s, command, invalid);
        }
        let mut invalid = request.clone();
        invalid["specimen_id"] = json!("missing-specimen");
        reject(&mut f.s, command, invalid);
        let mut invalid = request.clone();
        invalid["base"] = json!("stale-base");
        reject(&mut f.s, command, invalid);
    }
    pure(
        &mut f.s,
        "preview_ordinary_negative_removal",
        request.clone(),
    );
    edit_a(&mut f, 0.35);
    reject(&mut f.s, "remove_ordinary_negative", request);
    let request = removal_request(&mut f, &id, &negative_id);
    call(&mut f.s, "remove_ordinary_negative", request);
    let request = removal_request(&mut f, &id, &negative_id);
    reject(&mut f.s, "remove_ordinary_negative", request);
}

#[test]
fn ordinary_negative_removal_missing_local_negative_preserves_manual_matrix_with_identity_baseline()
{
    let (mut f, negative_id) = universal_negative_fixture();
    f.config["controls"][0]["negative_gate_id"] = Value::Null;
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    edit_a(&mut f, 0.35);
    let before = f.s.export_project().unwrap();
    let bits = raw_bits(&f.s);
    let retained = sample(&f.s, &f.a).compensation_state.clone();
    let request = removal_request(&mut f, &id, &negative_id);
    call(&mut f.s, "remove_ordinary_negative", request);
    let owner = sample(&f.s, &f.a).ordinary_control.as_ref().unwrap();
    assert!(owner.manual);
    assert_identity(&json!(owner.automatic_model.as_ref().unwrap().matrix));
    assert_eq!(sample(&f.s, &f.a).compensation_state, retained);
    inverse(&f.s, &f.a, 0., 0.35);
    inverse(&f.s, &f.recipient, 0.1, 0.35);
    assert_eq!(raw_bits(&f.s), bits);
    let after = f.s.export_project().unwrap();
    removal_roundtrip(&mut f.s, &before, &after);
}

fn generated_negative_removal_fixture(manual_gate: bool) -> (Fixture, String, String, String) {
    let (mut f, negative_id) = universal_negative_fixture();
    // A single distinct unimodal donor changes meaning after the shared
    // negative disappears: its peak becomes Negative. This tests the
    // existing registered pair, never a newly generated replacement.
    let donor = f.s.samples.iter_mut().find(|s| s.id == f.a).unwrap();
    let source: Vec<f32> = (0..20_000)
        .map(|i| {
            let q = (i as f64 + 0.5) / 20_000.;
            let x = if q < 0.5 {
                900. + (20_000. * q).sqrt()
            } else {
                1100. - (20_000. * (1. - q)).sqrt()
            };
            x as f32
        })
        .collect();
    donor.original.columns = vec![source.clone(), source.iter().map(|x| x * 0.2).collect()];
    select(&mut f.s, &f.a);
    call(
        &mut f.s,
        "apply_control_gates",
        json!({"sample_id":f.a,"source_parameter":"FL1-H","mode":"height","shared_negative":true,"inspection_parameters":["FL2-H"]}),
    );
    let group = sample(&f.s, &f.a)
        .control_gate_groups
        .last()
        .unwrap()
        .clone();
    call(
        &mut f.s,
        "set_plot",
        json!({"plot_id":group.plot_ids[0],"axis_ranges":{"x":[1.,100000.]}}),
    );
    let positive = group.positive_gate_id.clone().unwrap();
    if manual_gate {
        let geometry = sample(&f.s, &f.a)
            .gates
            .iter()
            .find(|g| g.id == positive)
            .unwrap()
            .geometry()
            .unwrap();
        let mut shape = json!(geometry.shape);
        shape["min"] = json!(shape["min"].as_f64().unwrap() + 0.0001);
        call(&mut f.s, "set_gate", json!({"id":positive,"shape":shape}));
    }
    f.config["controls"][0]["positive_gate_id"] = json!(positive);
    // Resolving the existing group's Negative role is essential when a
    // setup originally relied exclusively on its universal negative.
    f.config["controls"][0]["negative_gate_id"] = Value::Null;
    f.config["empty_population_policy"] = json!("zero_statistics");
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    edit_a(&mut f, 0.35);
    (f, id, negative_id, positive)
}

#[test]
fn ordinary_negative_removal_existing_generated_roles_snap_even_for_manual_matrix_and_keep_manual_gates(
) {
    for manual_gate in [false, true] {
        let (mut f, id, negative_id, positive) = generated_negative_removal_fixture(manual_gate);
        let group = sample(&f.s, &f.a)
            .control_gate_groups
            .last()
            .unwrap()
            .clone();
        let negative = group.negative_gate_id.clone().unwrap();
        let before = f.s.export_project().unwrap();
        let bits = raw_bits(&f.s);
        let before_donor = sample(&f.s, &f.a).clone();
        let request = removal_request(&mut f, &id, &negative_id);
        let preview = pure(
            &mut f.s,
            "preview_ordinary_negative_removal",
            request.clone(),
        );
        call(&mut f.s, "remove_ordinary_negative", request);
        let after_donor = sample(&f.s, &f.a);
        let after_group = after_donor.control_gate_groups.last().unwrap();
        assert_eq!(after_group.id, group.id);
        assert_eq!(after_group.positive_gate_id, Some(positive.clone()));
        assert_eq!(after_group.negative_gate_id, Some(negative));
        assert!(!after_group.input.shared_negative);
        assert_eq!(
            before_donor
                .gates
                .iter()
                .map(|g| (&g.id, &g.parent_id))
                .collect::<Vec<_>>(),
            after_donor
                .gates
                .iter()
                .map(|g| (&g.id, &g.parent_id))
                .collect::<Vec<_>>()
        );
        assert_eq!(
            after_donor.compensation_state,
            before_donor.compensation_state
        );
        assert!(after_donor.ordinary_control.as_ref().unwrap().manual);
        assert_eq!(raw_bits(&f.s), bits);
        let changed = preview["gate_updates"]
            .as_array()
            .unwrap()
            .iter()
            .find(|u| u["sample_id"] == f.a)
            .unwrap()["changed_gate_ids"]
            .as_array()
            .unwrap();
        if manual_gate {
            assert_eq!(after_donor.gates, before_donor.gates);
            assert!(changed.is_empty());
            assert!(after_group.manual_gate_ids.contains(&positive));
        } else {
            assert_ne!(
                after_donor.gates, before_donor.gates,
                "gate diagnostics: {}",
                preview["gate_updates"]
            );
            assert!(changed.contains(&json!(positive)));
        }
        let after = f.s.export_project().unwrap();
        removal_roundtrip(&mut f.s, &before, &after);
    }
}

#[test]
fn ordinary_negative_removal_manual_reconciliation_compares_unowned_matrix_cells_too() {
    let (mut f, negative_id) = universal_negative_fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    select(&mut f.s, &f.a);
    call(
        &mut f.s,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.07],[0.2,1.]],"method":"compensation"}),
    );
    let before = f.s.export_project().unwrap();
    let request = removal_request(&mut f, &id, &negative_id);
    call(&mut f.s, "remove_ordinary_negative", request);
    let owner = sample(&f.s, &f.a).ordinary_control.as_ref().unwrap();
    assert!(
        owner.manual,
        "matching owned column alone cannot reset manual status"
    );
    assert_eq!(
        owner.automatic_model.as_ref().unwrap().matrix,
        vec![vec![1., 0.], vec![0.2, 1.]]
    );
    inverse(&f.s, &f.a, 0.07, 0.2);
    inverse(&f.s, &f.recipient, 0.1, 0.2);
    let after = f.s.export_project().unwrap();
    removal_roundtrip(&mut f.s, &before, &after);
}

#[test]
fn ordinary_negative_removal_history_preserves_later_independent_plot_and_gate_edits() {
    let (mut f, id, negative_id, _) = generated_negative_removal_fixture(false);
    let original_model = sample(&f.s, &f.a).ordinary_control.clone();
    let request = removal_request(&mut f, &id, &negative_id);
    call(&mut f.s, "remove_ordinary_negative", request);
    select(&mut f.s, &f.a);
    // The donor's original histogram is independent of the generated group.
    let plot = sample(&f.s, &f.a).plots[0].id.clone();
    call(
        &mut f.s,
        "set_plot",
        json!({"plot_id":plot,"name":"My independent annotation"}),
    );
    call(
        &mut f.s,
        "add_gate",
        json!({"plot_id":plot,"name":"Independent later range","shape":{"type":"range","min":4000.,"max":5000.}}),
    );
    let gate = sample(&f.s, &f.a)
        .gates
        .iter()
        .find(|g| g.name == "Independent later range")
        .unwrap()
        .id
        .clone();
    let independent = sample(&f.s, &f.a)
        .gates
        .iter()
        .find(|g| g.id == gate)
        .unwrap()
        .clone();
    let after = f.s.export_project().unwrap();
    call(&mut f.s, "undo_compensation", json!({}));
    let donor = sample(&f.s, &f.a);
    assert_eq!(donor.ordinary_control, original_model);
    assert_eq!(
        donor.plots.iter().find(|p| p.id == plot).unwrap().name,
        "My independent annotation"
    );
    assert_eq!(
        donor.gates.iter().find(|g| g.id == gate),
        Some(&independent)
    );
    assert!(f.s.ordinary_specimens[0]
        .config
        .universal_negative
        .is_some());
    call(&mut f.s, "redo_compensation", json!({}));
    assert_removal_project_exact(&f.s.export_project().unwrap(), &after);
}

#[test]
fn ordinary_negative_removal_history_conflicting_later_scientific_edit_rejects_atomically() {
    let (mut f, id, negative_id, positive) = generated_negative_removal_fixture(false);
    let request = removal_request(&mut f, &id, &negative_id);
    let preview = pure(
        &mut f.s,
        "preview_ordinary_negative_removal",
        request.clone(),
    );
    assert!(preview["gate_updates"]
        .as_array()
        .unwrap()
        .iter()
        .any(|u| u["changed_gate_ids"]
            .as_array()
            .unwrap()
            .contains(&json!(positive))));
    call(&mut f.s, "remove_ordinary_negative", request);
    select(&mut f.s, &f.a);
    let geometry = sample(&f.s, &f.a)
        .gates
        .iter()
        .find(|g| g.id == positive)
        .unwrap()
        .geometry()
        .unwrap();
    let mut shape = json!(geometry.shape);
    shape["min"] = json!(shape["min"].as_f64().unwrap() + 0.0001);
    call(&mut f.s, "set_gate", json!({"id":positive,"shape":shape}));
    reject(&mut f.s, "undo_compensation", json!({}));
}

#[test]
fn ordinary_negative_removal_after_final_donor_keeps_empty_identity_registry_and_exact_history() {
    let (mut f, negative_id) = universal_negative_fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    for donor in [f.a.clone(), f.b.clone()] {
        let request = removal_request(&mut f, &id, &donor);
        call(&mut f.s, "remove_ordinary_control", request);
    }
    assert!(f.s.ordinary_specimens[0].config.controls.is_empty());
    assert!(f.s.ordinary_specimens[0]
        .config
        .universal_negative
        .is_some());
    let before = f.s.export_project().unwrap();
    let bits = raw_bits(&f.s);
    let request = removal_request(&mut f, &id, &negative_id);
    let preview = pure(
        &mut f.s,
        "preview_ordinary_negative_removal",
        request.clone(),
    );
    assert_eq!(preview["gate_updates"], json!([]));
    assert_eq!(
        preview["state"]["aggregate"]["parameters"],
        json!(["FL1-H", "FL2-H"])
    );
    assert_identity(&preview["state"]["aggregate"]["matrix"]);
    call(&mut f.s, "remove_ordinary_negative", request);
    assert_eq!(preview["state"]["published"], true);
    assert!(f.s.ordinary_specimens[0].config.controls.is_empty());
    assert!(f.s.ordinary_specimens[0]
        .config
        .universal_negative
        .is_none());
    assert_eq!(raw_bits(&f.s), bits);
    inverse(&f.s, &f.recipient, 0., 0.);
    let after = f.s.export_project().unwrap();
    removal_roundtrip(&mut f.s, &before, &after);
}

#[test]
fn ordinary_negative_removal_schema_41_setup_keeps_original_missing_negative_policy_on_readback() {
    let (mut f, negative_id) = universal_negative_fixture();
    f.config["controls"][0]["negative_gate_id"] = Value::Null;
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let saved = f.s.export_project().unwrap();
    let value: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(value["version"], 41);
    assert!(!f.s.ordinary_specimens[0].config.reset_missing_negative);
    let mut reader = Session::default();
    reader.import_project(&saved).unwrap();
    assert_removal_project_exact(&reader.export_project().unwrap(), &saved);
    assert!(!reader.ordinary_specimens[0].config.reset_missing_negative);
    assert_eq!(
        reader.ordinary_specimens[0]
            .config
            .universal_negative
            .as_ref()
            .unwrap()
            .sample_id,
        negative_id
    );
    inverse(
        &reader,
        &f.recipient,
        (110. - 30.) / (1020. - 40.),
        (220. - 40.) / (1010. - 30.),
    );
}

#[test]
fn incoming_fcs_keeps_its_matrix_detached_from_published_ordinary_specimen() {
    let mut f = fixture();
    let group = configure(&mut f);
    publish(&mut f, &group, true);
    // Import beside the existing linked recipient, inside the published scope.
    select(&mut f.s, &f.recipient);
    let existing = json!(f.s.samples);
    let mut incoming = data(None, true);
    incoming
        .metadata
        .insert("$SPILLOVER".into(), "2,FL1-H,FL2-H,1,0.35,0.25,1".into());
    let wire = flow_core::fcs::write_fcs(&incoming, None).unwrap();
    let imported_view = f.s.import_fcs("Independent incoming FCS", &wire).unwrap();
    let incoming_id = f.s.active_id.clone().unwrap();
    assert_eq!(json!(f.s.samples[..3]), existing);
    let imported = sample(&f.s, &incoming_id);
    assert!(imported.ordinary_source.is_none());
    assert!(imported.compensation_source_id.is_none());
    assert!(imported.ordinary_control.is_none());
    assert_eq!(
        imported_view["fcs_compensation_import"]["status"],
        "applied"
    );
    inverse(&f.s, &incoming_id, 0.25, 0.35);
    let accepted = json!(imported);
    edit_a(&mut f, 0.4);
    inverse(&f.s, &f.recipient, 0.1, 0.4);
    assert_eq!(json!(sample(&f.s, &incoming_id)), accepted);
    call(&mut f.s, "undo_compensation", json!({}));
    assert_eq!(json!(sample(&f.s, &incoming_id)), accepted);
    call(&mut f.s, "redo_compensation", json!({}));
    assert_eq!(json!(sample(&f.s, &incoming_id)), accepted);
    let mut reopened = Session::default();
    reopened
        .import_project(&f.s.export_project().unwrap())
        .unwrap();
    assert_eq!(json!(sample(&reopened, &incoming_id)), accepted);
}

#[test]
fn import_inherits_the_full_aggregate_and_compares_each_donor_and_shared_negative() {
    let (mut f, negative) = universal_negative_fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    select(&mut f.s, &f.recipient);
    let mut data = data(None, true);
    data.metadata.insert("$P2V".into(), "455".into());
    let bytes = flow_core::fcs::write_fcs(&data, None).unwrap();
    for donor_id in [&f.a, &f.b, &negative] {
        let mut candidate = f.s.clone();
        let sample = candidate
            .samples
            .iter_mut()
            .find(|s| &s.id == donor_id)
            .unwrap();
        sample
            .original
            .metadata
            .insert("$P1N".into(), "FL1-H".into());
        sample.original.metadata.insert("$P1V".into(), "410".into());
        let v = candidate.import_fcs("conflict", &bytes).unwrap();
        let receipt = &v["compensation_inheritance"][0];
        assert_eq!(receipt["reason"], "gain", "{donor_id}");
        assert_eq!(receipt["status"], "review");
        assert_eq!(receipt["unknown"], true);
        assert!(candidate.active().unwrap().ordinary_source.is_none());
        assert!(candidate.active().unwrap().compensation_state.is_none());
    }
    let v = f.s.import_fcs("reordered", &bytes).unwrap();
    let imported = f.s.active_id.clone().unwrap();
    assert_eq!(
        v["compensation_inheritance"][0]["source_id"],
        format!("specimen:{id}")
    );
    assert_eq!(v["can_undo_inheritance"], true);
    assert_eq!(
        sample(&f.s, &imported).compensation_state,
        sample(&f.s, &f.recipient).compensation_state
    );
    let saved = f.s.export_project().unwrap();
    call(&mut f.s, "undo_compensation", json!({}));
    assert!(sample(&f.s, &imported).ordinary_source.is_none());
    assert_eq!(sample(&f.s, &imported).original.columns, data.columns);
    call(&mut f.s, "redo_compensation", json!({}));
    assert_eq!(saved, f.s.export_project().unwrap());
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(
        sample(&reopened, &imported)
            .ordinary_source
            .as_ref()
            .unwrap()
            .specimen_id,
        id
    );
    f.s = reopened;
    edit_a(&mut f, 0.35);
    assert_eq!(
        sample(&f.s, &imported).compensation_state,
        sample(&f.s, &f.recipient).compensation_state
    );
}

fn aggregate_transfer(f: &mut Fixture, id: &str) -> Value {
    let open = aggregate_open(f, id);
    json!({"mode":"independent","specimen_id":id,"expected_aggregate":open["model"],"target_ids":[f.recipient]})
}

#[test]
fn aggregate_transfer_combines_real_donors_in_named_order_and_remains_independent() {
    let mut f = fixture();
    let id = configure(&mut f);
    edit_a(&mut f, 0.35);
    let mut req = aggregate_transfer(&mut f, &id);
    let before = f.s.export_project().unwrap();
    let bits = raw_bits(&f.s);
    let history = f.s.compensation_history.len();
    let preview = pure(&mut f.s, "preview_compensation_transfer", req.clone());
    let row = &preview["rows"][0];
    assert_eq!(row["blocked"], Value::Null);
    assert_eq!(
        row["channels"],
        json!([
            {"name":"FL1-H","source":0,"target":1},
            {"name":"FL2-H","source":1,"target":0}
        ])
    );
    assert_eq!(row["changed_cells"], 4);
    req["base"] = preview["base"].clone();
    call(&mut f.s, "apply_compensation_transfer", req);
    let target = sample(&f.s, &f.recipient);
    assert_eq!(
        target.compensation_state.as_ref().unwrap().channels,
        vec![1, 0]
    );
    assert!(target.ordinary_source.is_none() && target.compensation_source_id.is_none());
    inverse(&f.s, &f.recipient, 0.1, 0.35);
    inverse(&f.s, &f.a, 0., 0.35);
    inverse(&f.s, &f.b, 0.1, 0.);
    assert_eq!(raw_bits(&f.s), bits);
    assert_eq!(f.s.compensation_history.len(), history + 1);
    let after = f.s.export_project().unwrap();
    roundtrip(&mut f.s, &before, &after);
}

#[test]
fn aggregate_transfer_refuses_aliases_invalid_controls_and_mixed_or_stale_confirmations() {
    let mut f = fixture();
    let id = configure(&mut f);
    let req = aggregate_transfer(&mut f, &id);
    for (key, value) in [
        ("mode", json!("link")),
        ("mode", json!("copy")),
        ("mode", json!("publish")),
        ("source_id", json!(f.a)),
        ("specimen_id", json!(f.node)),
        ("expected_aggregate", Value::Null),
        ("specimen_id", Value::Null),
        (
            "expected_model",
            json!(sample(&f.s, &f.a).compensation_state),
        ),
        ("target_ids", json!([f.recipient, f.recipient])),
    ] {
        let mut bad = req.clone();
        bad[key] = value;
        reject(&mut f.s, "preview_compensation_transfer", bad);
    }
    let mut mixed = req.clone();
    mixed["target_ids"] = json!([f.recipient, f.a]);
    let preview = pure(&mut f.s, "preview_compensation_transfer", mixed.clone());
    assert!(preview["rows"][0]["blocked"].is_null());
    assert!(preview["rows"][1]["blocked"].is_string());
    mixed["base"] = preview["base"].clone();
    reject(&mut f.s, "apply_compensation_transfer", mixed);
    let preview = pure(&mut f.s, "preview_compensation_transfer", req.clone());
    edit_a(&mut f, 0.35);
    reject(&mut f.s, "preview_compensation_transfer", req);
    let mut stale = aggregate_transfer(&mut f, &id);
    stale["base"] = preview["base"].clone();
    reject(&mut f.s, "apply_compensation_transfer", stale);
    call(
        &mut f.s,
        "set_gate",
        json!({"id":f.a_positive,"shape":{"type":"range","min":3000.,"max":4000.}}),
    );
    let invalid = aggregate_transfer(&mut f, &id);
    reject(&mut f.s, "preview_compensation_transfer", invalid);
}

#[test]
fn aggregate_transfer_detaches_a_published_recipient_even_when_coefficients_match() {
    let mut f = fixture();
    let id = configure(&mut f);
    publish(&mut f, &id, true);
    let mut req = aggregate_transfer(&mut f, &id);
    let preview = pure(&mut f.s, "preview_compensation_transfer", req.clone());
    let row = &preview["rows"][0];
    assert_eq!(row["link_before"], format!("specimen:{id}"));
    assert!(row["link_after"].is_null());
    assert_eq!(row["changed_cells"], 0);
    req["base"] = preview["base"].clone();
    call(&mut f.s, "apply_compensation_transfer", req);
    edit_a(&mut f, 0.35);
    assert!(sample(&f.s, &f.recipient).ordinary_source.is_none());
    inverse(&f.s, &f.recipient, 0.1, 0.2);
}
