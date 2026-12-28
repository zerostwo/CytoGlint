//! Owner-specific publication is ordered draft replay, never sample Link semantics.
use flow_core::{
    fcs,
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};
const OPEN: &str = "open_main_compensation_draft";
const MODES: &str = "main_compensation_modes";
const RESOLVE: &str = "resolve_main_compensation_mode";
const PREVIEW: &str = "preview_main_compensation_draft";
const APPLY: &str = "apply_main_compensation_draft";
fn call(s: &mut Session, c: &str, p: Value) -> Value {
    s.dispatch(c, p).unwrap_or_else(|e| panic!("{c}: {e}"))
}
fn pure(s: &mut Session, c: &str, p: Value) -> Value {
    let before = format!("{s:?}");
    let out = call(s, c, p);
    assert!(
        format!("{s:?}") == before,
        "{c} mutated accepted state/cache/history"
    );
    out
}
fn reject(s: &mut Session, c: &str, p: Value) {
    let before = format!("{s:?}");
    assert!(s.dispatch(c, p).is_err(), "{c} accepted invalid request");
    assert!(format!("{s:?}") == before, "{c} failed nonatomically");
}
fn data(name: &str) -> Dataset {
    Dataset {
        name: name.into(),
        channels: ["FL1-A", "FL2-A"]
            .iter()
            .map(|n| Channel {
                name: (*n).into(),
                label: (*n).into(),
                range: 262144.,
            })
            .collect(),
        columns: vec![
            (0..256).map(|i| 14. + (i % 7) as f32).collect(),
            (0..256).map(|i| 21. + (i % 5) as f32).collect(),
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn model(upper: f64) -> Value {
    json!({"channels":[0,1],"matrix":[[1.,upper],[0.1,1.]],"method":"compensation"})
}
fn select(s: &mut Session, id: &str) {
    call(s, "select_sample", json!({"id":id}));
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|s| s.id == id).unwrap()
}
fn owner(s: &Session, id: &str) -> String {
    s.resolved_experiment_hierarchy()
        .nodes
        .iter()
        .find(|n| n.sample_ids.iter().any(|v| v == id))
        .unwrap()
        .id
        .clone()
}
fn enabled(s: &Session, node: &str) -> bool {
    s.resolved_experiment_hierarchy()
        .nodes
        .iter()
        .find(|n| n.id == node)
        .unwrap()
        .scope_enabled
}
fn summary<'a>(w: &'a Value, id: &str) -> &'a Value {
    w["samples"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == id)
        .unwrap()
}
fn scope(w: &Value, node: &str) -> bool {
    w["experiment_hierarchy"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == node)
        .unwrap()["scope_enabled"]
        .as_bool()
        .unwrap()
}
fn check_model(v: &Value, upper: f64) {
    assert_eq!(v["matrix"], model(upper)["matrix"]);
}
fn raw(s: &Session) -> Value {
    json!(s.samples.iter().map(|s| &s.original).collect::<Vec<_>>())
}
fn bits(s: &Session) -> Vec<u32> {
    s.samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
        .collect()
}
fn check(s: &Session, id: &str, u: f64) {
    let item = sample(s, id);
    for e in 0..256 {
        let x = item.original.columns[0][e] as f64;
        let y = item.original.columns[1][e] as f64;
        for (axis, wanted) in [
            (0, (x - u * y) / (1. - u * 0.1)),
            (1, (y - 0.1 * x) / (1. - u * 0.1)),
        ] {
            assert!(
                (item.data().columns[axis][e] as f64 - wanted).abs() <= 2e-6 * wanted.abs().max(1.)
            );
        }
    }
}
struct Fixture {
    s: Session,
    a: String,
    b: String,
    c: String,
    node: String,
}
fn fixture(published: bool) -> Fixture {
    let mut s = Session::default();
    s.add_dataset(data("control")).unwrap();
    let a = s.active_id.clone().unwrap();
    call(&mut s, "compensate", model(0.2));
    call(&mut s, "set_compensation_control", json!({"source_id":a}));
    let mut recipients = vec![];
    for name in ["recipient one", "recipient two"] {
        s.add_dataset(data(name)).unwrap();
        let id = s.active_id.clone().unwrap();
        call(
            &mut s,
            "share_compensation",
            json!({"source_id":a,"target_ids":[id],"mode":"link"}),
        );
        recipients.push(id);
    }
    call(
        &mut s,
        "rename_experiment_node",
        json!({"name":"Owner-aware experiment"}),
    );
    let node = owner(&s, &a);
    if !published {
        call(
            &mut s,
            "set_compensation_scope",
            json!({"source_id":a,"enabled":false}),
        );
    }
    let b = recipients.remove(0);
    let c = recipients.remove(0);
    select(&mut s, &b);
    Fixture { s, a, b, c, node }
}
fn opening(f: &mut Fixture) -> Value {
    pure(
        &mut f.s,
        OPEN,
        json!({"sample_id":f.a,"specimen_node_id":f.node}),
    )
}
fn change(upper: f64, link: bool) -> Value {
    json!({"kind":"ordinary","model":model(upper),"link":link,"auto_calculate":null})
}
fn request(o: &Value, steps: Vec<Value>, change: Value) -> Value {
    json!({"sample_id":o["sample_id"],"specimen_node_id":o["specimen_node_id"],"base":o["base"],"preview_steps":steps,"change":change})
}
fn roundtrip(f: &mut Fixture, before: &str, after: &str, active: &str) {
    call(&mut f.s, "undo_compensation", json!({}));
    assert_eq!(f.s.export_project().unwrap(), before);
    assert_eq!(f.s.active_id.as_deref(), Some(active));
    call(&mut f.s, "redo_compensation", json!({}));
    assert_eq!(f.s.export_project().unwrap(), after);
    let mut fresh = Session::default();
    fresh.import_project(after).unwrap();
    assert_eq!(fresh.export_project().unwrap(), after);
    assert_eq!(raw(&fresh), raw(&f.s));
    assert_eq!(bits(&fresh), bits(&f.s));
    assert_eq!(fresh.active_id.as_deref(), Some(active));
}
fn create(s: &mut Session, parent: Option<&str>, kind: &str, name: &str) -> String {
    let w = call(
        s,
        "create_experiment_node",
        json!({"parent_id":parent,"kind":kind,"name":name}),
    );
    w["experiment_hierarchy"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"] == name)
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .into()
}
fn peer(f: &mut Fixture) -> (String, String) {
    f.s.add_dataset(data("peer control")).unwrap();
    let id = f.s.active_id.clone().unwrap();
    call(&mut f.s, "compensate", model(0.6));
    call(
        &mut f.s,
        "set_compensation_control",
        json!({"source_id":id}),
    );
    let node = owner(&f.s, &id);
    select(&mut f.s, &f.b);
    (id, node)
}

#[test]
fn inactive_owner_edits_published_scope_without_relinking_detached_recipients() {
    let mut f = fixture(true);
    call(&mut f.s, "unlink_compensation", json!({"target_ids":[f.c]}));
    let o = opening(&mut f);
    assert_eq!(o["sample_id"], f.a);
    assert_eq!(o["specimen_node_id"], f.node);
    let modes = pure(&mut f.s, MODES, o.clone());
    assert_eq!(modes["link"]["checked"], true);
    assert_eq!(modes["link"]["scope_kind"], "group");
    let resolved = pure(
        &mut f.s,
        RESOLVE,
        json!({"sample_id":f.a,"specimen_node_id":f.node,"base":o["base"],"model":model(0.4),"link":true,"auto_calculate":null,"action":"edit"}),
    );
    assert_eq!(
        resolved["link"], true,
        "numeric editing must not uncheck specimen publication"
    );
    check_model(&resolved["model"], 0.4);
    let linked = pure(
        &mut f.s,
        RESOLVE,
        json!({"sample_id":f.a,"specimen_node_id":f.node,"base":o["base"],"model":model(0.4),"link":true,"auto_calculate":null,"action":"link"}),
    );
    check_model(&linked["model"], 0.4);
    let before = f.s.export_project().unwrap();
    let original = raw(&f.s);
    let rawbits = bits(&f.s);
    let n = f.s.compensation_history.len();
    let req = request(&o, vec![], change(0.4, true));
    let preview = pure(&mut f.s, PREVIEW, req.clone());
    assert_eq!(preview["workspace"]["active_id"], f.b);
    assert!(scope(&preview["workspace"], &f.node));
    check_model(
        &summary(&preview["workspace"], &f.b)["compensation_state"],
        0.4,
    );
    check_model(
        &summary(&preview["workspace"], &f.c)["compensation_state"],
        0.2,
    );
    let result = call(&mut f.s, APPLY, req);
    assert_eq!(result["active_id"], f.b);
    assert_eq!(f.s.compensation_history.len(), n + 1);
    assert!(sample(&f.s, &f.c).compensation_source_id.is_none());
    check(&f.s, &f.a, 0.4);
    check(&f.s, &f.b, 0.4);
    check(&f.s, &f.c, 0.2);
    assert_eq!(raw(&f.s), original);
    assert_eq!(bits(&f.s), rawbits);
    let after = f.s.export_project().unwrap();
    let active = f.b.clone();
    roundtrip(&mut f, &before, &after, &active);
}

#[test]
fn unpublished_checked_preview_does_not_activate_but_final_apply_publishes() {
    let mut f = fixture(false);
    let o = opening(&mut f);
    let modes = pure(&mut f.s, MODES, o.clone());
    assert_eq!(modes["link"]["checked"], false);
    assert_eq!(modes["link"]["can_enable"], true);
    let req = request(&o, vec![], change(0.35, true));
    let preview = pure(&mut f.s, PREVIEW, req.clone());
    assert!(!scope(&preview["workspace"], &f.node));
    check_model(
        &summary(&preview["workspace"], &f.a)["compensation_state"],
        0.35,
    );
    for id in [&f.b, &f.c] {
        check_model(
            &summary(&preview["workspace"], id)["compensation_state"],
            0.2,
        );
        assert!(summary(&preview["workspace"], id)["compensation_source_id"].is_null());
    }
    let before = f.s.export_project().unwrap();
    let n = f.s.compensation_history.len();
    call(&mut f.s, APPLY, req);
    assert!(enabled(&f.s, &f.node));
    assert_eq!(f.s.compensation_history.len(), n + 1);
    for id in [&f.a, &f.b, &f.c] {
        check(&f.s, id, 0.35);
    }
    let after = f.s.export_project().unwrap();
    let active = f.b.clone();
    roundtrip(&mut f, &before, &after, &active);
}

#[test]
fn off_before_numeric_change_freezes_old_recipients_and_final_on_reactivates() {
    let mut f = fixture(true);
    let o = opening(&mut f);
    let step = change(0.3, false);
    let off = pure(&mut f.s, PREVIEW, request(&o, vec![], step.clone()));
    assert!(!scope(&off["workspace"], &f.node));
    for id in [&f.b, &f.c] {
        check_model(&summary(&off["workspace"], id)["compensation_state"], 0.2);
    }
    let req = request(&o, vec![step], change(0.4, true));
    let on = pure(&mut f.s, PREVIEW, req.clone());
    assert!(!scope(&on["workspace"], &f.node));
    check_model(&summary(&on["workspace"], &f.a)["compensation_state"], 0.4);
    for id in [&f.b, &f.c] {
        check_model(&summary(&on["workspace"], id)["compensation_state"], 0.2);
    }
    let before = f.s.export_project().unwrap();
    let n = f.s.compensation_history.len();
    call(&mut f.s, APPLY, req);
    assert!(enabled(&f.s, &f.node));
    assert_eq!(f.s.compensation_history.len(), n + 1);
    for id in [&f.a, &f.b, &f.c] {
        check(&f.s, id, 0.4);
    }
    let after = f.s.export_project().unwrap();
    let active = f.b.clone();
    roundtrip(&mut f, &before, &after, &active);
}

#[test]
fn sequential_preview_updates_then_unpublish_freeze_the_latest_projected_matrix() {
    let mut f = fixture(true);
    let o = opening(&mut f);
    let req = request(
        &o,
        vec![change(0.3, true), change(0.4, true)],
        change(0.5, false),
    );
    let before = f.s.export_project().unwrap();
    let rawbits = bits(&f.s);
    let n = f.s.compensation_history.len();
    let preview = pure(&mut f.s, PREVIEW, req.clone());
    assert!(!scope(&preview["workspace"], &f.node));
    check_model(
        &summary(&preview["workspace"], &f.a)["compensation_state"],
        0.5,
    );
    for id in [&f.b, &f.c] {
        check_model(
            &summary(&preview["workspace"], id)["compensation_state"],
            0.4,
        );
        assert!(summary(&preview["workspace"], id)["compensation_source_id"].is_null());
    }
    call(&mut f.s, APPLY, req);
    assert_eq!(f.s.compensation_history.len(), n + 1);
    assert!(!enabled(&f.s, &f.node));
    check(&f.s, &f.a, 0.5);
    check(&f.s, &f.b, 0.4);
    check(&f.s, &f.c, 0.4);
    assert_eq!(bits(&f.s), rawbits);
    let after = f.s.export_project().unwrap();
    let active = f.b.clone();
    roundtrip(&mut f, &before, &after, &active);
}

#[test]
fn restore_replays_opening_intent_over_current_projection_instead_of_resetting_session() {
    let mut f = fixture(true);
    let o = opening(&mut f);
    let req = request(
        &o,
        vec![change(0.3, true), change(0.4, false)],
        json!({"kind":"restore"}),
    );
    let preview = pure(&mut f.s, PREVIEW, req.clone());
    check_model(
        &summary(&preview["workspace"], &f.a)["compensation_state"],
        0.2,
    );
    assert!(!scope(&preview["workspace"], &f.node));
    for id in [&f.b, &f.c] {
        check_model(
            &summary(&preview["workspace"], id)["compensation_state"],
            0.3,
        );
        assert!(summary(&preview["workspace"], id)["compensation_source_id"].is_null());
    }
    call(&mut f.s, APPLY, req);
    assert!(enabled(&f.s, &f.node));
    for id in [&f.a, &f.b, &f.c] {
        check(&f.s, id, 0.2);
    }
    assert_eq!(f.s.active_id.as_deref(), Some(f.b.as_str()));
}

#[test]
fn peer_publication_can_be_replaced_but_enabled_ancestor_blocks_child_activation() {
    let mut f = fixture(true);
    let (p, pnode) = peer(&mut f);
    let o = pure(
        &mut f.s,
        OPEN,
        json!({"sample_id":p,"specimen_node_id":pnode}),
    );
    let modes = pure(&mut f.s, MODES, o.clone());
    assert_eq!(modes["link"]["can_enable"], true);
    let preview = pure(&mut f.s, PREVIEW, request(&o, vec![], change(0.6, true)));
    assert!(!scope(&preview["workspace"], &pnode));
    assert!(scope(&preview["workspace"], &f.node));
    let before = f.s.export_project().unwrap();
    let n = f.s.compensation_history.len();
    call(&mut f.s, APPLY, request(&o, vec![], change(0.6, true)));
    assert!(enabled(&f.s, &pnode));
    assert!(!enabled(&f.s, &f.node));
    assert_eq!(f.s.compensation_history.len(), n + 1);
    for id in [&f.b, &f.c] {
        assert_eq!(
            sample(&f.s, id).compensation_source_id.as_deref(),
            Some(p.as_str())
        );
        check(&f.s, id, 0.6);
    }
    check(&f.s, &f.a, 0.2);
    let after = f.s.export_project().unwrap();
    let active = f.b.clone();
    roundtrip(&mut f, &before, &after, &active);

    let mut f = fixture(true);
    let (p, pnode) = peer(&mut f);
    let parent =
        f.s.resolved_experiment_hierarchy()
            .nodes
            .iter()
            .find(|n| n.id == f.node)
            .unwrap()
            .parent_id
            .clone();
    let child = create(&mut f.s, parent.as_deref(), "group", "Nested publication");
    call(
        &mut f.s,
        "move_experiment_node",
        json!({"node_id":pnode,"parent_id":child}),
    );
    let o = pure(
        &mut f.s,
        OPEN,
        json!({"sample_id":p,"specimen_node_id":pnode}),
    );
    let modes = pure(&mut f.s, MODES, o.clone());
    assert_eq!(modes["link"]["can_enable"], false);
    assert!(modes["link"]["reason"]
        .as_str()
        .is_some_and(|v| !v.is_empty()));
    for c in [PREVIEW, APPLY] {
        reject(&mut f.s, c, request(&o, vec![], change(0.6, true)));
    }
}

#[test]
fn experiment_scope_is_reported_for_root_control_without_changing_active_sample() {
    let mut f = fixture(false);
    call(
        &mut f.s,
        "move_experiment_node",
        json!({"node_id":f.node,"parent_id":null}),
    );
    let o = opening(&mut f);
    let modes = pure(&mut f.s, MODES, o);
    assert_eq!(modes["link"]["scope_kind"], "experiment");
    assert_eq!(f.s.active_id.as_deref(), Some(f.b.as_str()));
}

#[test]
fn owner_identity_replay_validation_and_late_singular_failure_are_atomic() {
    let mut f = fixture(true);
    let o = opening(&mut f);
    reject(
        &mut f.s,
        OPEN,
        json!({"sample_id":f.b,"specimen_node_id":f.node}),
    );
    let target_node = owner(&f.s, &f.b);
    reject(
        &mut f.s,
        OPEN,
        json!({"sample_id":f.a,"specimen_node_id":target_node}),
    );
    reject(
        &mut f.s,
        OPEN,
        json!({"sample_id":f.a,"specimen_node_id":"missing"}),
    );
    for invalid in [
        json!({"kind":"ordinary","model":model(0.3),"link":null,"auto_calculate":null}),
        json!({"kind":"ordinary","model":{"channels":[0,1],"matrix":[[1.,1.],[1.,1.]],"method":"compensation"},"link":true,"auto_calculate":null}),
        json!({"kind":"residual","residual_matrix":[[1.,0.],[0.,1.]],"clear_sources":[]}),
        json!({"kind":"restore","unexpected":true}),
        json!({"kind":"unknown"}),
    ] {
        for command in [PREVIEW, APPLY] {
            reject(
                &mut f.s,
                command,
                request(
                    &o,
                    vec![change(0.3, true), invalid.clone()],
                    change(0.4, true),
                ),
            );
        }
    }
    let mut unknown = request(&o, vec![], change(0.4, true));
    unknown["unexpected"] = json!(true);
    reject(&mut f.s, APPLY, unknown);
    let raw_open = pure(&mut f.s, OPEN, json!({"sample_id":f.b}));
    let not_owner = json!({"sample_id":f.b,"base":raw_open["base"],"preview_steps":[change(0.3,true)],"change":{"kind":"model","model":model(0.4)}});
    reject(&mut f.s, PREVIEW, not_owner);
    f.s.samples[2].plots[0].visible = false;
    reject(&mut f.s, MODES, o.clone());
    for command in [PREVIEW, APPLY] {
        reject(&mut f.s, command, request(&o, vec![], change(0.4, true)));
    }
}

fn automatic_setup() -> (Session, Value) {
    let mut s = Session::default();
    let mut controls = vec![];
    for i in 1..=2 {
        let bytes = std::fs::read(format!("../../fixtures/mock-live-auto-fl{i}.fcs")).unwrap();
        s.add_dataset(fcs::parse_fcs(&bytes, "control").unwrap())
            .unwrap();
        let sample = s.active().unwrap();
        let id = sample.id.clone();
        let p = sample.active_plot_id.clone().unwrap();
        let x = sample
            .original
            .channels
            .iter()
            .position(|c| c.name == "FSC-A")
            .unwrap();
        s.dispatch("set_plot",json!({"plot_id":p,"kind":"histogram","settings":{"x":x,"y":x,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
        let mut gates = vec![];
        for (name, min, max) in [("negative", 0, 1), ("positive", 1, 2)] {
            s.dispatch(
                "add_gate",
                json!({"plot_id":p,"name":name,"shape":{"type":"range","min":min,"max":max}}),
            )
            .unwrap();
            gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
        }
        controls.push(json!({"parameter":format!("FL{i}-A"),"sample_id":id,"negative_gate_id":gates[0],"positive_gate_id":gates[1],"statistic":"median"}));
    }
    s.add_dataset(
        fcs::parse_fcs(
            include_bytes!("../../../fixtures/mock-auto-comp-target.fcs"),
            "target",
        )
        .unwrap(),
    )
    .unwrap();
    let req = json!({"target_sample_id":s.active_id,"controls":controls});
    s.dispatch("apply_auto_compensation", req.clone()).unwrap();
    (s, req)
}

#[test]
fn automatic_finalize_comes_from_replayed_dispatches_not_untrusted_caller_flag() {
    let (mut s, input) = automatic_setup();
    let a = input["target_sample_id"].as_str().unwrap().to_owned();
    call(&mut s, "set_compensation_control", json!({"source_id":a}));
    let mut future = s.clone();
    select(
        &mut future,
        input["controls"][0]["sample_id"].as_str().unwrap(),
    );
    let gate_change = json!({"id":input["controls"][0]["positive_gate_id"],"shape":{"type":"range","min":2.,"max":3.}});
    call(&mut future, "set_gate", gate_change.clone());
    let future_model = json!(sample(&future, &a).compensation_state);
    call(&mut s, "compensate", future_model);
    select(&mut s, input["controls"][0]["sample_id"].as_str().unwrap());
    call(&mut s, "set_gate", gate_change);
    select(&mut s, &a);
    assert_eq!(
        sample(&s, &a).compensation_state,
        sample(&s, &a)
            .auto_compensation
            .as_ref()
            .unwrap()
            .automatic_model
    );
    assert_eq!(
        sample(&s, &a)
            .auto_compensation
            .as_ref()
            .unwrap()
            .manual_parameters,
        vec!["FL1-A"]
    );
    let d = sample(&s, &a).original.clone();
    s.add_dataset(d).unwrap();
    let b = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":a,"target_ids":[b],"mode":"link"}),
    );
    call(
        &mut s,
        "rename_experiment_node",
        json!({"name":"Automatic owner publication"}),
    );
    let node = owner(&s, &a);
    let o = pure(&mut s, OPEN, json!({"sample_id":a,"specimen_node_id":node}));
    let modes = pure(&mut s, MODES, o.clone());
    assert_eq!(modes["automatic"]["checked"], false);
    let current = json!(sample(&s, &a).compensation_state);
    let on = json!({"kind":"ordinary","model":current,"link":true,"auto_calculate":true,"finalize":true});
    let before = s.export_project().unwrap();
    let n = s.compensation_history.len();
    pure(&mut s, APPLY, request(&o, vec![], on.clone()));
    assert_eq!(s.compensation_history.len(), n);
    assert_eq!(
        sample(&s, &a)
            .auto_compensation
            .as_ref()
            .unwrap()
            .manual_parameters,
        vec!["FL1-A"]
    );
    let off = json!({"kind":"ordinary","model":current,"link":true,"auto_calculate":false,"finalize":false});
    let req = request(&o, vec![off], on);
    let preview = pure(&mut s, PREVIEW, req.clone());
    assert_eq!(
        summary(&preview["workspace"], &a)["auto_compensation"]["manual_parameters"],
        json!(["FL1-A"])
    );
    call(&mut s, APPLY, req);
    assert_eq!(s.compensation_history.len(), n + 1);
    assert_eq!(s.active_id.as_deref(), Some(b.as_str()));
    assert!(sample(&s, &a)
        .auto_compensation
        .as_ref()
        .unwrap()
        .manual_parameters
        .is_empty());
    for id in [&a, &b] {
        let sample = sample(&s, id);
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
        for e in 0..sample.original.events() {
            let raw_x = sample.original.columns[x][e] as f64;
            let raw_y = sample.original.columns[y][e] as f64;
            for (axis, wanted) in [
                (x, (raw_x - 0.1 * raw_y) / 0.96),
                (y, (raw_y - 0.4 * raw_x) / 0.96),
            ] {
                assert!(
                    (sample.data().columns[axis][e] as f64 - wanted).abs()
                        <= 2e-6 * wanted.abs().max(1.)
                );
            }
        }
    }
    let after = s.export_project().unwrap();
    let mut f = Fixture {
        s,
        a,
        b: b.clone(),
        c: b.clone(),
        node,
    };
    roundtrip(&mut f, &before, &after, &b);
}

#[test]
fn gate_membership_and_full_population_statistics_follow_replay_then_freeze_on_unpublish() {
    let mut template = fixture(true);
    for id in [template.a.clone(), template.b.clone()] {
        select(&mut template.s, &id);
        let mut settings = json!(sample(&template.s, &id).settings);
        settings["x_transform"] = json!({"type":"linear"});
        settings["y_transform"] = json!({"type":"linear"});
        settings["max_points"] = json!(100);
        call(&mut template.s, "plot", settings);
        call(
            &mut template.s,
            "add_gate",
            json!({"name":"Parent population","parent_id":null,"shape":{"type":"rectangle","x_min":5.123,"x_max":100000.,"y_min":-100000.,"y_max":100000.}}),
        );
        let parent = sample(&template.s, &id).gates.last().unwrap().id.clone();
        call(
            &mut template.s,
            "add_gate",
            json!({"name":"Child population","parent_id":parent,"shape":{"type":"rectangle","x_min":8.123,"x_max":100000.,"y_min":-100000.,"y_max":100000.}}),
        );
    }
    // Independent inverse, with the production event storage precision applied
    // before gate membership. Every event contributes, despite the 100-point plot.
    let oracle = |upper: f64| {
        let coords: Vec<[f32; 2]> = (0..256)
            .map(|i| {
                let x = 14. + (i % 7) as f64;
                let y = 21. + (i % 5) as f64;
                [
                    ((x - upper * y) / (1. - upper * 0.1)) as f32,
                    ((y - 0.1 * x) / (1. - upper * 0.1)) as f32,
                ]
            })
            .collect();
        let parent: Vec<_> = coords.iter().filter(|v| v[0] >= 5.123).collect();
        let child: Vec<_> = parent.iter().filter(|v| v[0] >= 8.123).collect();
        let means = [0, 1]
            .map(|axis| child.iter().map(|v| v[axis] as f64).sum::<f64>() / child.len() as f64);
        (parent.len(), child.len(), means)
    };
    assert_ne!(oracle(0.2).1, oracle(0.3).1);
    assert_ne!(oracle(0.3).1, oracle(0.4).1);
    assert_ne!(oracle(0.4).1, oracle(0.5).1);
    let assert_view = |workspace: &Value, owner_id: &str, recipient_id: &str, owner_upper: f64| {
        for (id, upper) in [(owner_id, owner_upper), (recipient_id, 0.3)] {
            let (parent, child, means) = oracle(upper);
            let gates = summary(workspace, id)["gates"].as_array().unwrap();
            assert_eq!(
                gates
                    .iter()
                    .find(|g| g["name"] == "Parent population")
                    .unwrap()["count"],
                parent
            );
            let child_gate = gates
                .iter()
                .find(|g| g["name"] == "Child population")
                .unwrap();
            assert_eq!(child_gate["count"], child);
            let percentage = child_gate["percent_parent"].as_f64().unwrap();
            assert!((percentage - 100. * child as f64 / parent as f64).abs() < 1e-10);
            let plot = workspace["plot_views"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["sample_id"] == id)
                .unwrap();
            assert_eq!(plot["data"]["population_total"], 256);
            assert_eq!(plot["data"]["shown"], 100);
            if workspace["active_id"] == id {
                for (axis, mean) in means.iter().enumerate() {
                    assert_eq!(workspace["statistics"][axis]["count"], child);
                    let actual = workspace["statistics"][axis]["mean"].as_f64().unwrap();
                    assert!(
                        (actual - mean).abs() < 1e-10,
                        "full population mean: {actual} != {mean}"
                    );
                }
            }
        }
    };
    // Workspace statistics belong to the active sample. Exercise each active
    // choice so both source and recipient statistics receive independent checks.
    for active in [template.a.clone(), template.b.clone()] {
        let mut f = Fixture {
            s: template.s.clone(),
            a: template.a.clone(),
            b: template.b.clone(),
            c: template.c.clone(),
            node: template.node.clone(),
        };
        select(&mut f.s, &active);
        let o = opening(&mut f);
        let initial = pure(&mut f.s, PREVIEW, request(&o, vec![], change(0.3, true)));
        assert_view(&initial["workspace"], &f.a, &f.b, 0.3);
        let off = pure(
            &mut f.s,
            PREVIEW,
            request(&o, vec![change(0.3, true)], change(0.4, false)),
        );
        assert_view(&off["workspace"], &f.a, &f.b, 0.4);
        let req = request(
            &o,
            vec![change(0.3, true), change(0.4, false)],
            change(0.5, false),
        );
        let preview = pure(&mut f.s, PREVIEW, req.clone());
        assert_view(&preview["workspace"], &f.a, &f.b, 0.5);
        let before = f.s.export_project().unwrap();
        let original = raw(&f.s);
        let rawbits = bits(&f.s);
        let n = f.s.compensation_history.len();
        let mut applied = call(&mut f.s, APPLY, req);
        assert_view(&applied, &f.a, &f.b, 0.5);
        let mut predicted = preview["workspace"].clone();
        // Compare complete scientific views, including axis bounds, tick data,
        // gate overlays and statistics. Only accepted Undo/Redo availability differs.
        for workspace in [&mut applied, &mut predicted] {
            for key in ["can_undo_compensation", "can_redo_compensation"] {
                workspace.as_object_mut().unwrap().remove(key);
                for sample in workspace["samples"].as_array_mut().unwrap() {
                    sample.as_object_mut().unwrap().remove(key);
                }
            }
        }
        assert_eq!(applied, predicted);
        assert_eq!(f.s.compensation_history.len(), n + 1);
        assert_eq!(raw(&f.s), original);
        assert_eq!(bits(&f.s), rawbits);
        let after = f.s.export_project().unwrap();
        roundtrip(&mut f, &before, &after, &active);
    }
}
