//! Independent physical control ownership versus generalized spectral membership.
use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

fn data(name: &str, reordered: bool) -> Dataset {
    let order = if reordered { [2, 0, 1] } else { [0, 1, 2] };
    let values = [
        vec![104., 52., -0.0],
        vec![40., 20., 0.],
        vec![20., 10., 0.],
    ];
    Dataset {
        name: name.into(),
        channels: order
            .iter()
            .map(|i| Channel {
                name: format!("D{i}"),
                label: format!("Detector {i}"),
                range: 10000.,
            })
            .collect(),
        columns: order.iter().map(|i| values[*i].clone()).collect(),
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, cmd: &str, value: Value) -> Value {
    s.dispatch(cmd, value).unwrap()
}
fn setup() -> (Session, Value, Vec<String>) {
    let mut s = Session::default();
    let mut ids = vec![];
    for (i, name) in [
        "Multi source control",
        "Alternate A control",
        "Ordinary receiver",
        "Background only",
    ]
    .iter()
    .enumerate()
    {
        s.add_dataset(data(name, i == 2)).unwrap();
        ids.push(s.active_id.clone().unwrap());
        if i < 2 {
            let (matrix, names) = if i == 0 {
                (json!([[1., 0.2], [0.2, 1.], [0.1, 0.5]]), vec!["A", "B"])
            } else {
                (json!([[1.], [0.4], [0.2]]), vec!["A"])
            };
            call(
                &mut s,
                "compensate",
                json!({"channels":[0,1,2],"method":"ls","matrix":matrix,"source_channels":names.iter().map(|n|json!({"name":n,"label":n,"range":10000.})).collect::<Vec<_>>()}),
            );
        }
    }
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    call(
        &mut s,
        "set_plot",
        json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}}),
    );
    call(
        &mut s,
        "add_gate",
        json!({"plot_id":plot,"name":"Background population","shape":{"type":"range","min":-1.,"max":200.}}),
    );
    let gate = s.active().unwrap().gates.last().unwrap().id.clone();
    // Generalized shared recipients intentionally span old ordinary compensation scopes.
    call(
        &mut s,
        "set_compensation_group",
        json!({"sample_ids":[ids[2]],"group":"External experiment"}),
    );
    let cfg = json!({"name":"Shared panel","detectors":["D0","D1","D2"],"sources":[{"source_name":"A","donor_id":ids[0],"role":"dye"},{"source_name":"B","donor_id":ids[0],"role":"dye"}],"members":[{"sample_id":ids[0],"own_sources":["A","B"],"auto_update":true,"background_policy":"none"},{"sample_id":ids[1],"own_sources":["A"],"auto_update":true,"background_policy":"none"},{"sample_id":ids[2],"own_sources":[],"auto_update":true,"background_policy":"none"}],"backgrounds":[{"sample_id":ids[3],"gate_id":gate}],"solver":{"method":"ls"}});
    (s, cfg, ids)
}
fn configure(s: &mut Session, c: &mut Value) -> Value {
    let view = call(s, "configure_spectral_specimen", c.clone());
    if c.get("id").is_none() {
        c["id"] = view["spectral_specimens"]
            .as_array()
            .unwrap()
            .iter()
            .find(|g| g["config"]["name"] == c["name"])
            .unwrap()["id"]
            .clone();
    }
    view
}
fn science(s: &Session) -> Value {
    json!(s.samples.iter().map(|x|json!({"id":x.id,"raw":x.original,"working":x.working,"model":x.compensation_state,"spectral":x.spectral_control,"reference":x.reference_spectra,"gates":x.gates})).collect::<Vec<_>>())
}
fn accepted(s: &Session) -> Value {
    json!(s
        .samples
        .iter()
        .map(
            |x| json!({"id":x.id,"raw":x.original,"working":x.working,"model":x.compensation_state})
        )
        .collect::<Vec<_>>())
}
fn project(s: &Session) -> Value {
    serde_json::from_str(&s.export_project().unwrap()).unwrap()
}
fn owner(s: &Session, id: &str) -> String {
    s.resolved_experiment_hierarchy()
        .nodes
        .iter()
        .find(|n| n.sample_ids.iter().any(|x| x == id))
        .unwrap()
        .id
        .clone()
}
fn binding(s: &Session, id: &Value) -> Value {
    json!(s.resolved_experiment_hierarchy().nodes)
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["control"]["kind"] == "spectral" && n["control"]["specimen_id"] == *id)
        .unwrap()
        .clone()
}
fn organization(ids: &[String]) -> Value {
    json!({"mode":"bind","name":"Physical controls","sample_ids":[ids[0],ids[1],ids[3]]})
}
fn create(s: &mut Session, kind: &str, name: &str) -> String {
    let view = call(
        s,
        "create_experiment_node",
        json!({"kind":kind,"name":name,"parent_id":null}),
    );
    view["experiment_hierarchy"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"] == name)
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .into()
}
fn unchanged_error(s: &mut Session, cmd: &str, p: Value) {
    let before = s.export_project().unwrap();
    let past = format!("{:?}", s.compensation_history);
    let future = format!("{:?}", s.compensation_future);
    assert!(
        s.dispatch(cmd, p).is_err(),
        "expected atomic rejection for {cmd}"
    );
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(format!("{:?}", s.compensation_history), past);
    assert_eq!(format!("{:?}", s.compensation_future), future);
}

#[test]
fn explicit_controls_separate_multisource_alternatives_background_and_external_receiver() {
    let (mut s, mut c, ids) = setup();
    configure(&mut s, &mut c);
    call(&mut s, "select_sample", json!({"id":ids[0]}));
    call(
        &mut s,
        "quick_compensate",
        json!({"source":3,"target":4,"percent":17.}),
    );
    let before = science(&s);
    let saved = project(&s);
    let receiver_parent = owner(&s, &ids[2]);
    c["organization"] = organization(&ids);
    let preview = call(&mut s, "preview_specimen_choices", c.clone());
    assert_eq!(project(&s), saved, "preview is read-only");
    assert_eq!(preview["organization"]["unbound"], false);
    assert_eq!(
        preview["organization"]["moves"].as_array().unwrap().len(),
        3
    );
    let node_id = preview["organization"]["node_id"].clone();
    configure(&mut s, &mut c);
    let node = binding(&s, &c["id"]);
    assert_eq!(node["id"], node_id);
    assert_eq!(node["sample_ids"], json!([ids[0], ids[1], ids[3]]));
    assert_eq!(node["scope_enabled"], false);
    assert_eq!(owner(&s, &ids[2]), receiver_parent);
    assert_ne!(owner(&s, &ids[2]), node_id.as_str().unwrap());
    assert_eq!(science(&s), before);
    assert_eq!(
        s.spectral_specimens[0].config.members.len(),
        3,
        "background-only owner must not become a modeled member"
    );
    assert!(s.samples[3].spectral_control.is_none());
    let applied = project(&s);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(project(&s)["session"], saved["session"]);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(project(&s)["session"], applied["session"]);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(science(&reopened), before);
    assert_eq!(binding(&reopened, &c["id"]), node);
}

#[test]
fn organization_omission_move_and_unbind_preserve_scientific_state() {
    let (mut s, mut c, ids) = setup();
    c["organization"] = organization(&ids);
    configure(&mut s, &mut c);
    let initial = science(&s);
    let node = binding(&s, &c["id"]);
    let node_id = node["id"].as_str().unwrap().to_owned();
    c.as_object_mut().unwrap().remove("organization");
    configure(&mut s, &mut c);
    assert_eq!(binding(&s, &c["id"]), node);
    assert_eq!(science(&s), initial);
    let dest = create(&mut s, "group", "New parent");
    call(
        &mut s,
        "move_experiment_node",
        json!({"node_id":node_id,"parent_id":dest}),
    );
    assert_eq!(binding(&s, &c["id"])["parent_id"], dest);
    assert_eq!(science(&s), initial);
    let ordinary = create(&mut s, "specimen", "Ordinary destination");
    unchanged_error(
        &mut s,
        "move_experiment_sample",
        json!({"sample_id":ids[0],"specimen_id":ordinary}),
    );
    unchanged_error(
        &mut s,
        "move_experiment_sample",
        json!({"sample_id":ids[2],"specimen_id":node_id}),
    );
    let before = project(&s);
    c["organization"] = json!({"mode":"unbind"});
    let preview = call(&mut s, "preview_specimen_choices", c.clone());
    assert_eq!(preview["organization"]["unbound"], true);
    assert_eq!(project(&s), before);
    configure(&mut s, &mut c);
    assert_eq!(science(&s), initial);
    assert_eq!(owner(&s, &ids[0]), node_id);
    let h = json!(s.experiment_hierarchy);
    assert!(h["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == node_id)
        .unwrap()["control"]
        .is_null());
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(project(&s)["session"], before["session"]);
}

#[test]
fn explicit_release_required_to_remove_physical_controls_without_deleting_samples() {
    let (mut s, mut c, ids) = setup();
    c["organization"] = organization(&ids);
    configure(&mut s, &mut c);
    let node_id = binding(&s, &c["id"])["id"].clone();
    let initial = science(&s);
    c["organization"]["node_id"] = node_id.clone();
    c["organization"]["sample_ids"] = json!([ids[0], ids[3]]);
    unchanged_error(&mut s, "configure_spectral_specimen", c.clone());
    let release = create(&mut s, "specimen", "Released controls");
    c["organization"]["release_specimen_id"] = json!(release);
    let preview = call(&mut s, "preview_specimen_choices", c.clone());
    assert!(preview["organization"]["moves"]
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["sample_id"] == ids[1]
            && m["from_specimen_id"] == node_id
            && m["to_specimen_id"] == release));
    configure(&mut s, &mut c);
    assert_eq!(owner(&s, &ids[1]), release);
    assert_eq!(binding(&s, &c["id"])["sample_ids"], json!([ids[0], ids[3]]));
    assert_eq!(science(&s), initial);
    assert_eq!(s.samples.len(), 4);
}

#[test]
fn adopt_existing_ordinary_node_requires_release_and_rejects_direct_binding_switch() {
    let (mut s, mut c, ids) = setup();
    configure(&mut s, &mut c);
    call(
        &mut s,
        "rename_experiment_node",
        json!({"name":"Explicit organization"}),
    );
    let target = owner(&s, &ids[2]);
    let before = science(&s);
    c["organization"] = organization(&ids);
    c["organization"]["node_id"] = json!(target);
    unchanged_error(&mut s, "configure_spectral_specimen", c.clone());
    let release = create(&mut s, "specimen", "Receiver remains ordinary");
    c["organization"]["release_specimen_id"] = json!(release);
    configure(&mut s, &mut c);
    assert_eq!(owner(&s, &ids[2]), release);
    assert_eq!(binding(&s, &c["id"])["id"], target);
    assert_eq!(science(&s), before);
    let other = create(&mut s, "specimen", "Other node");
    c["organization"]["node_id"] = json!(other);
    unchanged_error(&mut s, "configure_spectral_specimen", c.clone());
}

#[test]
fn malformed_organization_and_invalid_scientific_config_are_one_atomic_transaction() {
    let (mut s, mut c, ids) = setup();
    configure(&mut s, &mut c);
    let bads = [
        json!({"mode":"bind","name":"Duplicate","sample_ids":[ids[0],ids[0]]}),
        json!({"mode":"bind","name":"Unknown","sample_ids":["missing"]}),
        json!({"mode":"bind","name":"Unknown node","node_id":"missing","sample_ids":[ids[0]]}),
        json!({"mode":"bind","name":"Unknown parent","parent_id":"missing","sample_ids":[ids[0]]}),
        json!({"mode":"bind","name":"Bad release","release_specimen_id":"missing","sample_ids":[ids[0]]}),
    ];
    for bad in bads {
        let mut draft = c.clone();
        draft["organization"] = bad;
        unchanged_error(&mut s, "preview_specimen_choices", draft.clone());
        unchanged_error(&mut s, "configure_spectral_specimen", draft);
    }
    c["organization"] = organization(&ids);
    c["sources"][0]["source_name"] = json!("Absent source");
    unchanged_error(&mut s, "configure_spectral_specimen", c);
}

#[test]
fn removing_shared_configuration_retires_binding_but_retains_samples_and_accepted_values() {
    let (mut s, mut c, ids) = setup();
    c["organization"] = organization(&ids);
    configure(&mut s, &mut c);
    let node = binding(&s, &c["id"]);
    let initial = accepted(&s);
    let before = project(&s);
    call(&mut s, "remove_spectral_specimen", json!({"id":c["id"]}));
    assert!(s.spectral_specimens.is_empty());
    assert_eq!(accepted(&s), initial);
    assert_eq!(owner(&s, &ids[0]), node["id"]);
    let h = json!(s.experiment_hierarchy);
    assert!(h["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == node["id"])
        .unwrap()["control"]
        .is_null());
    let mut reopen = Session::default();
    reopen.import_project(&s.export_project().unwrap()).unwrap();
    assert_eq!(accepted(&reopen), initial);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(project(&s)["session"], before["session"]);
}

#[test]
fn library_only_configuration_can_bind_empty_roster_without_adopting_receivers() {
    let (mut s, mut c, ids) = setup();
    c["sources"] = json!([{"source_name":"A","selection":{"kind":"library","setup_id":"stored-a"},"role":"dye"}]);
    c["members"] = json!([{"sample_id":ids[2],"own_sources":[],"auto_update":true}]);
    c["backgrounds"] = json!([]);
    c["local_library"] = json!([{"setup_id":"stored-a","entry":{"id":"library-a","revision":1,"title":"Stored A","role":"dye","material":"cells","detectors":["D0","D1","D2"],"spectra":[{"source":{"name":"A","label":"A","range":10000.},"values":[1.,0.2,0.1],"normalization":"peak"}],"calibration":null}}]);
    c["organization"] = json!({"mode":"bind","name":"Library controls","sample_ids":[]});
    let receiver = owner(&s, &ids[2]);
    configure(&mut s, &mut c);
    assert_eq!(binding(&s, &c["id"])["sample_ids"], json!([]));
    assert_eq!(owner(&s, &ids[2]), receiver);
    assert_eq!(s.samples.len(), 4);
    let mut reopen = Session::default();
    reopen.import_project(&s.export_project().unwrap()).unwrap();
    assert_eq!(science(&reopen), science(&s));
    assert_eq!(binding(&reopen, &c["id"]), binding(&s, &c["id"]));
}

#[test]
fn ordinary_control_and_other_configuration_member_cannot_be_adopted() {
    let (mut s, mut c, ids) = setup();
    configure(&mut s, &mut c);
    call(&mut s, "select_sample", json!({"id":ids[3]}));
    call(
        &mut s,
        "quick_compensate",
        json!({"source":0,"target":1,"percent":12.}),
    );
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":ids[3]}),
    );
    c["organization"] = organization(&ids);
    unchanged_error(&mut s, "configure_spectral_specimen", c.clone());

    let (mut s, mut c, ids) = setup();
    configure(&mut s, &mut c);
    s.add_dataset(data("Other shared receiver", false)).unwrap();
    let foreign = s.active_id.clone().unwrap();
    let mut other = json!({"name":"Separate panel","detectors":["D0","D1","D2"],"sources":[{"source_name":"Stored","selection":{"kind":"library","setup_id":"second-local"},"role":"dye"}],"members":[{"sample_id":foreign,"own_sources":[],"auto_update":true}],"local_library":[{"setup_id":"second-local","entry":{"id":"second-library","revision":1,"title":"Second library","role":"dye","material":"cells","detectors":["D0","D1","D2"],"spectra":[{"source":{"name":"Stored","label":"Stored","range":10000.},"values":[1.,0.2,0.1],"normalization":"peak"}]}}],"solver":{"method":"ls"}});
    configure(&mut s, &mut other);
    c["organization"] = organization(&ids);
    c["organization"]["sample_ids"]
        .as_array_mut()
        .unwrap()
        .push(json!(foreign));
    unchanged_error(&mut s, "preview_specimen_choices", c.clone());
    unchanged_error(&mut s, "configure_spectral_specimen", c);
}

#[test]
fn binding_a_manual_pending_configuration_does_not_accept_its_pending_model() {
    let (mut s, mut c, ids) = setup();
    configure(&mut s, &mut c);
    c["members"][2]["auto_update"] = json!(false);
    configure(&mut s, &mut c);
    call(&mut s, "select_sample", json!({"id":ids[0]}));
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2],"matrix":[[1.,0.2],[0.3,1.],[0.15,0.5]],"method":"ls","source_channels":[{"name":"A","label":"A","range":10000.},{"name":"B","label":"B","range":10000.}]}),
    );
    assert!(s.samples[2].spectral_control.as_ref().unwrap().needs_update);
    assert_ne!(
        s.samples[2]
            .spectral_control
            .as_ref()
            .unwrap()
            .pending_model,
        s.samples[2].compensation_state
    );
    let before = science(&s);
    c["organization"] = organization(&ids);
    configure(&mut s, &mut c);
    assert_eq!(science(&s), before);
    let node = binding(&s, &c["id"]);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(science(&reopened), before);
    assert_eq!(binding(&reopened, &c["id"]), node);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(science(&s), before);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(science(&s), before);
}

#[test]
fn later_import_into_unbound_container_survives_binding_history_and_project_reload() {
    let (mut s, mut c, ids) = setup();
    c["organization"] = organization(&ids);
    configure(&mut s, &mut c);
    let node = binding(&s, &c["id"])["id"].as_str().unwrap().to_owned();
    c["organization"] = json!({"mode":"unbind"});
    configure(&mut s, &mut c);
    call(&mut s, "select_sample", json!({"id":ids[0]}));
    let count = s.compensation_history.len();
    s.add_dataset(data("Later ordinary import", false)).unwrap();
    let added = s.active_id.clone().unwrap();
    assert_eq!(owner(&s, &added), node);
    let final_state = project(&s);
    let values = accepted(&s);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(binding(&s, &c["id"])["id"], node);
    assert_ne!(owner(&s, &added), node);
    assert!(s.samples.last().unwrap().spectral_control.is_none());
    assert_eq!(accepted(&s), values);
    Session::default()
        .import_project(&s.export_project().unwrap())
        .unwrap();
    for _ in 1..count {
        call(&mut s, "undo_compensation", json!({}));
        assert_eq!(s.samples.len(), 5);
        s.resolved_experiment_hierarchy()
            .validate(&s.samples.iter().map(|x| x.id.clone()).collect::<Vec<_>>())
            .unwrap();
    }
    for _ in 0..count {
        call(&mut s, "redo_compensation", json!({}));
    }
    assert_eq!(project(&s)["session"], final_state["session"]);
}

#[test]
fn malformed_project_binding_rosters_reject_without_replacing_live_session() {
    let (mut s, mut c, ids) = setup();
    c["organization"] = organization(&ids);
    configure(&mut s, &mut c);
    let original = s.export_project().unwrap();
    let p = project(&s);
    let node = p["session"]["experiment_hierarchy"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .position(|n| n["control"]["kind"] == "spectral")
        .unwrap();
    let mut corrupt = p.clone();
    corrupt["session"]["experiment_hierarchy"]["nodes"][node]["sample_ids"]
        .as_array_mut()
        .unwrap()
        .push(json!(ids[0]));
    assert!(s.import_project(&corrupt.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), original);
    let mut corrupt = p.clone();
    corrupt["session"]["experiment_hierarchy"]["nodes"][node]["control"]["specimen_id"] =
        json!("missing-configuration");
    assert!(s.import_project(&corrupt.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), original);
    let mut corrupt = p.clone();
    corrupt["session"]["experiment_hierarchy"]["nodes"][node]["scope_enabled"] = json!(true);
    assert!(s.import_project(&corrupt.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), original);
    let mut corrupt = p.clone();
    let mut duplicate = corrupt["session"]["experiment_hierarchy"]["nodes"][node].clone();
    duplicate["id"] = json!("second-control-container");
    duplicate["name"] = json!("Duplicate spectral authority");
    duplicate["sample_ids"] = json!([]);
    corrupt["session"]["experiment_hierarchy"]["nodes"]
        .as_array_mut()
        .unwrap()
        .push(duplicate);
    assert!(s.import_project(&corrupt.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), original);
}

#[test]
fn preview_rejects_prospective_local_library_and_hierarchy_identity_collision() {
    let (mut s, mut c, ids) = setup();
    c["organization"] = organization(&ids);
    let initial = call(&mut s, "preview_specimen_choices", c.clone());
    let collision = initial["organization"]["node_id"].clone();
    c["local_library"] = json!([{"setup_id":collision,"entry":{"id":"future-library-entry","revision":1,"title":"Unconsumed reference","role":"dye","material":"cells","detectors":["D0","D1","D2"],"spectra":[{"source":{"name":"Unused","label":"Unused","range":10000.},"values":[1.,0.2,0.1],"normalization":"peak"}]}}]);
    unchanged_error(&mut s, "configure_spectral_specimen", c.clone());
    unchanged_error(&mut s, "preview_specimen_choices", c);
}
