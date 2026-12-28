//! Mode intent is distinct from numeric operator equivalence and accepted state.
use flow_core::{
    fcs,
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};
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
    assert_eq!(format!("{s:?}"), before, "{c} mutated accepted state");
    out
}
fn reject(s: &mut Session, c: &str, p: Value) {
    let before = format!("{s:?}");
    assert!(s.dispatch(c, p).is_err(), "{c} accepted invalid payload");
    assert_eq!(format!("{s:?}"), before);
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|s| s.id == id).unwrap()
}
fn select(s: &mut Session, id: &str) {
    call(s, "select_sample", json!({"id":id}));
}
fn open(s: &mut Session, id: &str) -> Value {
    pure(s, "open_main_compensation_draft", json!({"sample_id":id}))
}
fn modes(s: &mut Session, o: &Value) -> Value {
    pure(s, MODES, o.clone())
}
fn resolve(
    s: &mut Session,
    o: &Value,
    model: Value,
    link: Value,
    auto: Value,
    action: &str,
) -> Value {
    pure(
        s,
        RESOLVE,
        json!({"sample_id":o["sample_id"],"base":o["base"],"model":model,"link":link,"auto_calculate":auto,"action":action}),
    )
}
fn request(o: &Value, r: &Value, finalize: bool) -> Value {
    json!({"sample_id":o["sample_id"],"base":o["base"],"change":{"kind":"ordinary","model":r["model"],"link":r["link"],"auto_calculate":r["auto_calculate"],"finalize":finalize}})
}
fn model(u: f64, l: f64) -> Value {
    json!({"channels":[0,1],"matrix":[[1.,u],[l,1.]],"method":"compensation"})
}
fn data(name: &str, reverse: bool) -> Dataset {
    let mut d = Dataset {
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
    };
    if reverse {
        d.channels.reverse();
        d.columns.reverse();
    }
    d
}
fn shared(link: bool, reverse: bool) -> (Session, String, String) {
    let mut s = Session::default();
    s.add_dataset(data("authority", false)).unwrap();
    let a = s.active_id.clone().unwrap();
    call(&mut s, "compensate", model(0.2, 0.1));
    call(&mut s, "set_compensation_control", json!({"source_id":a}));
    s.add_dataset(data("recipient", reverse)).unwrap();
    let b = s.active_id.clone().unwrap();
    call(&mut s, "compensate", model(0.35, 0.15));
    if link {
        call(
            &mut s,
            "share_compensation",
            json!({"source_id":a,"target_ids":[b],"mode":"link"}),
        );
    }
    (s, a, b)
}
fn summary<'a>(w: &'a Value, id: &str) -> &'a Value {
    w["samples"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == id)
        .unwrap()
}
fn bits(s: &Session) -> Vec<u32> {
    s.samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
        .collect()
}
fn check(s: &Session, id: &str, u: f64, l: f64) {
    let item = sample(s, id);
    let x = item
        .original
        .channels
        .iter()
        .position(|c| c.name == "FL1-A")
        .unwrap();
    let y = item
        .original
        .channels
        .iter()
        .position(|c| c.name == "FL2-A")
        .unwrap();
    for e in 0..item.original.events() {
        let a = item.original.columns[x][e] as f64;
        let b = item.original.columns[y][e] as f64;
        for (c, wanted) in [
            (x, (a - u * b) / (1. - u * l)),
            (y, (b - l * a) / (1. - u * l)),
        ] {
            assert!(
                (item.data().columns[c][e] as f64 - wanted).abs() < 2e-6 * wanted.abs().max(1.)
            );
        }
    }
}
fn history_roundtrip(s: &mut Session, before: &str, after: &str) {
    call(s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
    call(s, "redo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), after);
    let mut fresh = Session::default();
    fresh.import_project(after).unwrap();
    assert_eq!(fresh.export_project().unwrap(), after);
    assert_eq!(bits(&fresh), bits(s));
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
fn enabling_link_maps_authority_and_commits_relation_only_at_final_apply() {
    let (mut s, a, b) = shared(false, true);
    let o = open(&mut s, &b);
    let m = modes(&mut s, &o);
    assert_eq!(m["link"]["checked"], false);
    assert_eq!(m["link"]["can_enable"], true);
    assert_eq!(m["link"]["source_id"], a);
    assert_eq!(m["link"]["source_name"], "authority");
    assert!(m["automatic"].is_null());
    let original = json!(sample(&s, &b).compensation_state);
    let resolved = resolve(&mut s, &o, original, json!(true), Value::Null, "link");
    assert_eq!(resolved["link"], true);
    // Domain order follows the authority's named channels, mapped to original indices.
    assert_eq!(resolved["model"]["channels"], json!([1, 0]));
    assert_eq!(resolved["model"]["matrix"], json!([[1., 0.2], [0.1, 1.]]));
    let before = s.export_project().unwrap();
    let raw = bits(&s);
    let p = pure(&mut s, PREVIEW, request(&o, &resolved, false));
    assert!(summary(&p["workspace"], &b)["compensation_source_id"].is_null());
    assert_eq!(
        summary(&p["workspace"], &b)["compensation_state"],
        resolved["model"]
    );
    let n = s.compensation_history.len();
    call(&mut s, APPLY, request(&o, &resolved, true));
    assert_eq!(s.compensation_history.len(), n + 1);
    assert_eq!(
        sample(&s, &b).compensation_source_id.as_deref(),
        Some(a.as_str())
    );
    check(&s, &b, 0.2, 0.1);
    assert_eq!(bits(&s), raw);
    let after = s.export_project().unwrap();
    history_roundtrip(&mut s, &before, &after);
}

#[test]
fn f6_equal_operator_different_draft_detaches_preview_but_checked_final_relinks() {
    let (mut s, a, b) = shared(true, false);
    let o = open(&mut s, &b);
    let canonical = json!(sample(&s, &b).compensation_state);
    let mut tiny = canonical.clone();
    tiny["matrix"][0][1] = json!(0.20000001);
    let resolved = resolve(&mut s, &o, tiny.clone(), json!(true), Value::Null, "edit");
    assert_eq!(
        resolved["link"], true,
        "F6 checkbox comparison must not use inverse-operator tolerance"
    );
    assert_eq!(resolved["model"], tiny);
    let before = s.export_project().unwrap();
    let p = pure(&mut s, PREVIEW, request(&o, &resolved, false));
    assert!(summary(&p["workspace"], &b)["compensation_source_id"].is_null());
    assert_eq!(summary(&p["workspace"], &b)["compensation_state"], tiny);
    call(&mut s, APPLY, request(&o, &resolved, true));
    assert_eq!(
        sample(&s, &b).compensation_source_id.as_deref(),
        Some(a.as_str())
    );
    assert_eq!(json!(sample(&s, &b).compensation_state), canonical);
    assert_eq!(s.export_project().unwrap(), before);
    let mut visible = canonical;
    visible["matrix"][0][1] = json!(0.200001);
    let result = resolve(&mut s, &o, visible, json!(true), Value::Null, "edit");
    assert_eq!(result["link"], false);
}

#[test]
fn unchecked_same_matrix_keeps_preview_link_but_final_detaches_in_one_transaction() {
    let (mut s, a, b) = shared(true, false);
    let o = open(&mut s, &b);
    let original = json!(sample(&s, &b).compensation_state);
    let resolved = resolve(
        &mut s,
        &o,
        original.clone(),
        json!(false),
        Value::Null,
        "link",
    );
    assert_eq!(resolved["model"], original);
    let before = s.export_project().unwrap();
    let n = s.compensation_history.len();
    let p = pure(&mut s, PREVIEW, request(&o, &resolved, false));
    assert_eq!(summary(&p["workspace"], &b)["compensation_source_id"], a);
    call(&mut s, APPLY, request(&o, &resolved, true));
    assert!(sample(&s, &b).compensation_source_id.is_none());
    assert_eq!(json!(sample(&s, &b).compensation_state), original);
    assert_eq!(s.compensation_history.len(), n + 1);
    let after = s.export_project().unwrap();
    history_roundtrip(&mut s, &before, &after);
}

#[test]
fn automatic_resume_uses_calculated_baseline_and_propagates_single_transaction() {
    let (mut s, input) = automatic_setup();
    let a = input["target_sample_id"].as_str().unwrap().to_string();
    call(&mut s, "set_compensation_control", json!({"source_id":a}));
    let mut recipient = sample(&s, &a).original.clone();
    recipient.name = "automatic recipient".into();
    s.add_dataset(recipient).unwrap();
    let b = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":a,"target_ids":[b],"mode":"link"}),
    );
    select(&mut s, &a);
    call(
        &mut s,
        "quick_compensate",
        json!({"source":2,"target":3,"percent":40.}),
    );
    let baseline = json!(
        sample(&s, &a)
            .auto_compensation
            .as_ref()
            .unwrap()
            .automatic_model
    );
    let o = open(&mut s, &a);
    let m = modes(&mut s, &o);
    assert_eq!(m["automatic"]["checked"], false);
    assert_eq!(m["automatic"]["can_enable"], true);
    assert_eq!(m["automatic"]["manual_parameters"], json!(["FL1-A"]));
    assert_eq!(m["automatic"]["model"], baseline);
    let current = json!(sample(&s, &a).compensation_state);
    let off = resolve(
        &mut s,
        &o,
        current.clone(),
        Value::Null,
        json!(false),
        "automatic",
    );
    assert_eq!(off["model"], current);
    let on = resolve(&mut s, &o, current, Value::Null, json!(true), "automatic");
    assert_eq!(on["model"], baseline);
    let before = s.export_project().unwrap();
    let raw = bits(&s);
    let n = s.compensation_history.len();
    let p = pure(&mut s, PREVIEW, request(&o, &on, false));
    for id in [&a, &b] {
        assert_eq!(summary(&p["workspace"], id)["compensation_state"], baseline);
    }
    assert_eq!(
        summary(&p["workspace"], &a)["auto_compensation"]["manual_parameters"],
        json!([])
    );
    call(&mut s, APPLY, request(&o, &on, true));
    assert_eq!(s.compensation_history.len(), n + 1);
    for id in [&a, &b] {
        check(&s, id, 0.1, 0.2);
    }
    assert_eq!(bits(&s), raw);
    let after = s.export_project().unwrap();
    history_roundtrip(&mut s, &before, &after);
}

#[test]
fn automatic_off_preserves_equal_manual_mask_until_explicit_finalization() {
    let (mut s, input) = automatic_setup();
    let id = input["target_sample_id"].as_str().unwrap().to_string();
    call(&mut s, "set_compensation_control", json!({"source_id":id}));
    call(
        &mut s,
        "quick_compensate",
        json!({"source":2,"target":3,"percent":40.}),
    );
    let control = input["controls"][0]["sample_id"].as_str().unwrap();
    select(&mut s, control);
    call(
        &mut s,
        "set_gate",
        json!({"id":input["controls"][0]["positive_gate_id"],"shape":{"type":"range","min":2.,"max":3.}}),
    );
    select(&mut s, &id);
    assert_eq!(
        sample(&s, &id)
            .auto_compensation
            .as_ref()
            .unwrap()
            .manual_parameters,
        vec!["FL1-A"]
    );
    let o = open(&mut s, &id);
    let current = json!(sample(&s, &id).compensation_state);
    let off = resolve(&mut s, &o, current, Value::Null, json!(false), "automatic");
    let p = pure(&mut s, PREVIEW, request(&o, &off, false));
    assert_eq!(
        summary(&p["workspace"], &id)["auto_compensation"]["manual_parameters"],
        json!(["FL1-A"])
    );
    let before = s.export_project().unwrap();
    let n = s.compensation_history.len();
    let restore = json!({"sample_id":id,"base":o["base"],"change":{"kind":"restore"}});
    pure(&mut s, APPLY, restore);
    assert_eq!(s.compensation_history.len(), n);
    call(&mut s, APPLY, request(&o, &off, true));
    assert!(sample(&s, &id)
        .auto_compensation
        .as_ref()
        .unwrap()
        .manual_parameters
        .is_empty());
    assert_eq!(s.compensation_history.len(), n + 1);
    let after = s.export_project().unwrap();
    history_roundtrip(&mut s, &before, &after);
}

#[test]
fn invalid_auto_baseline_cannot_enable_and_noncontrols_have_no_automatic_mode() {
    let (mut s, input) = automatic_setup();
    let id = input["target_sample_id"].as_str().unwrap().to_string();
    let o = open(&mut s, &id);
    assert!(modes(&mut s, &o)["automatic"].is_null());
    call(&mut s, "set_compensation_control", json!({"source_id":id}));
    select(&mut s, input["controls"][0]["sample_id"].as_str().unwrap());
    call(
        &mut s,
        "set_gate",
        json!({"id":input["controls"][0]["positive_gate_id"],"shape":{"type":"range","min":7.,"max":8.}}),
    );
    select(&mut s, &id);
    let o = open(&mut s, &id);
    let m = modes(&mut s, &o);
    assert_eq!(m["automatic"]["can_enable"], false);
    assert!(m["automatic"]["reason"]
        .as_str()
        .is_some_and(|v| !v.is_empty()));
    assert!(m["automatic"]["model"].is_null());
    let model = json!(sample(&s, &id).compensation_state);
    reject(
        &mut s,
        RESOLVE,
        json!({"sample_id":id,"base":o["base"],"model":model,"link":null,"auto_calculate":true,"action":"automatic"}),
    );
    let bad = json!({"model":model,"link":null,"auto_calculate":true});
    for cmd in [PREVIEW, APPLY] {
        reject(&mut s, cmd, request(&o, &bad, true));
    }
}

#[test]
fn foreign_scope_stale_tokens_unknown_fields_and_nonordinary_modes_reject_atomically() {
    let (mut s, _a, b) = shared(false, false);
    call(
        &mut s,
        "set_compensation_group",
        json!({"sample_ids":[b],"group":"Outside authority scope"}),
    );
    let o = open(&mut s, &b);
    let m = modes(&mut s, &o);
    assert!(m["link"].is_null() || m["link"]["can_enable"] == false);
    let payload = json!({"sample_id":b,"base":o["base"],"model":sample(&s,&b).compensation_state,"link":true,"auto_calculate":null,"action":"link"});
    reject(&mut s, RESOLVE, payload.clone());
    let mut invalid = payload.clone();
    invalid["link"] = Value::Null;
    invalid["action"] = json!("unknown");
    reject(&mut s, RESOLVE, invalid);
    let mut invalid = payload;
    invalid["link"] = Value::Null;
    invalid["action"] = json!("edit");
    invalid["extra"] = json!(1);
    reject(&mut s, RESOLVE, invalid);
    s.samples[0].plots[0].visible = false;
    reject(&mut s, MODES, o.clone());
    let stale = json!({"sample_id":b,"base":o["base"],"model":sample(&s,&b).compensation_state,"link":null,"auto_calculate":null,"action":"edit"});
    reject(&mut s, RESOLVE, stale);
    let mut raw = Session::default();
    raw.add_dataset(data("raw", false)).unwrap();
    let id = raw.active_id.clone().unwrap();
    let o = open(&mut raw, &id);
    let m = modes(&mut raw, &o);
    assert!(m["link"].is_null() && m["automatic"].is_null());
    let mut spectral = model(0.2, 0.1);
    spectral["method"] = json!("ls");
    call(&mut raw, "compensate", spectral.clone());
    let o = open(&mut raw, &id);
    let m = modes(&mut raw, &o);
    assert!(m["link"].is_null() && m["automatic"].is_null());
    reject(
        &mut raw,
        RESOLVE,
        json!({"sample_id":id,"base":o["base"],"model":spectral,"link":true,"auto_calculate":null,"action":"link"}),
    );
}

#[test]
fn raw_recipient_with_eligible_authority_can_link_without_an_existing_model() {
    let (mut s, authority, id) = shared(false, true);
    call(&mut s, "reset_compensation", json!({}));
    assert!(sample(&s, &id).compensation_state.is_none());
    let o = open(&mut s, &id);
    let available = modes(&mut s, &o);
    assert_eq!(available["link"]["can_enable"], true);
    assert_eq!(available["link"]["checked"], false);
    assert_eq!(available["link"]["source_id"], authority);
    assert!(available["automatic"].is_null());
    let resolved = resolve(&mut s, &o, model(0., 0.), json!(true), Value::Null, "link");
    let before = s.export_project().unwrap();
    let n = s.compensation_history.len();
    let preview = pure(&mut s, PREVIEW, request(&o, &resolved, false));
    assert!(sample(&s, &id).compensation_state.is_none());
    assert_eq!(
        summary(&preview["workspace"], &id)["compensation_state"],
        resolved["model"]
    );
    call(&mut s, APPLY, request(&o, &resolved, true));
    assert_eq!(s.compensation_history.len(), n + 1);
    assert_eq!(
        sample(&s, &id).compensation_source_id.as_deref(),
        Some(authority.as_str())
    );
    check(&s, &id, 0.2, 0.1);
    let after = s.export_project().unwrap();
    history_roundtrip(&mut s, &before, &after);
}

#[test]
fn incompatible_named_channels_expose_disabled_link_and_reject_enable_atomically() {
    let (mut s, authority, _) = shared(false, false);
    let mut incompatible = data("missing FL2-A", false);
    incompatible.channels[1].name = "OTHER-A".into();
    // Matching display labels cannot substitute for raw detector identity.
    assert_eq!(incompatible.channels[1].label, "FL2-A");
    s.add_dataset(incompatible).unwrap();
    let id = s.active_id.clone().unwrap();
    let o = open(&mut s, &id);
    let available = modes(&mut s, &o);
    assert_eq!(available["link"]["source_id"], authority);
    assert_eq!(available["link"]["can_enable"], false);
    assert!(available["link"]["model"].is_null());
    assert!(available["link"]["reason"]
        .as_str()
        .is_some_and(|v| !v.is_empty()));
    let resolved = json!({"model":model(0.,0.),"link":true,"auto_calculate":null});
    reject(
        &mut s,
        RESOLVE,
        json!({"sample_id":id,"base":o["base"],"model":resolved["model"],"link":true,"auto_calculate":null,"action":"link"}),
    );
    for command in [PREVIEW, APPLY] {
        reject(&mut s, command, request(&o, &resolved, true));
    }
}

#[test]
fn unchecking_automatic_without_numeric_change_or_finalize_preserves_actual_mode_and_history() {
    let (mut s, input) = automatic_setup();
    let id = input["target_sample_id"].as_str().unwrap().to_string();
    call(&mut s, "set_compensation_control", json!({"source_id":id}));
    let o = open(&mut s, &id);
    assert_eq!(modes(&mut s, &o)["automatic"]["checked"], true);
    let current = json!(sample(&s, &id).compensation_state);
    let off = resolve(&mut s, &o, current, Value::Null, json!(false), "automatic");
    assert_eq!(off["auto_calculate"], false);
    let before = s.export_project().unwrap();
    let n = s.compensation_history.len();
    let preview = pure(&mut s, PREVIEW, request(&o, &off, false));
    assert_eq!(preview["affected_sample_ids"], json!([]));
    pure(&mut s, APPLY, request(&o, &off, false));
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.compensation_history.len(), n);
    assert_eq!(modes(&mut s, &o)["automatic"]["checked"], true);
}

#[test]
fn checking_automatic_equal_to_manual_matrix_requires_finalize_to_change_source_flags() {
    let (mut s, input) = automatic_setup();
    let id = input["target_sample_id"].as_str().unwrap().to_string();
    call(&mut s, "set_compensation_control", json!({"source_id":id}));
    // Predict the future control baseline in an independent fixture clone.
    // Literal 0.4 only matches its F6 display; FCS f32 statistics make the
    // fitted value differ enough to change the inverse operator.
    let mut future = s.clone();
    select(
        &mut future,
        input["controls"][0]["sample_id"].as_str().unwrap(),
    );
    call(
        &mut future,
        "set_gate",
        json!({"id":input["controls"][0]["positive_gate_id"],"shape":{"type":"range","min":2.,"max":3.}}),
    );
    let future_model = json!(sample(&future, &id).compensation_state);
    call(&mut s, "compensate", future_model);
    select(&mut s, input["controls"][0]["sample_id"].as_str().unwrap());
    call(
        &mut s,
        "set_gate",
        json!({"id":input["controls"][0]["positive_gate_id"],"shape":{"type":"range","min":2.,"max":3.}}),
    );
    select(&mut s, &id);
    let item = sample(&s, &id);
    assert_eq!(
        item.compensation_state,
        item.auto_compensation.as_ref().unwrap().automatic_model
    );
    assert_eq!(
        item.auto_compensation.as_ref().unwrap().manual_parameters,
        vec!["FL1-A"]
    );
    let o = open(&mut s, &id);
    let current = json!(sample(&s, &id).compensation_state);
    let on = resolve(&mut s, &o, current, Value::Null, json!(true), "automatic");
    let before = s.export_project().unwrap();
    let n = s.compensation_history.len();
    {
        // The form's ValueEquals guard requires ordered parameters, unlike
        // mapped recipient operator equality. Reordering a mathematically
        // identical baseline therefore executes the control helper.
        let mut reordered_session = s.clone();
        let mut reordered = on["model"].clone();
        reordered["channels"].as_array_mut().unwrap().reverse();
        let rows = reordered["matrix"].as_array_mut().unwrap();
        rows.reverse();
        for row in rows {
            row.as_array_mut().unwrap().reverse();
        }
        let invalid = json!({"model":reordered,"link":null,"auto_calculate":true});
        reject(
            &mut reordered_session,
            RESOLVE,
            json!({"sample_id":id,"base":o["base"],"model":reordered,"link":null,"auto_calculate":true,"action":"edit"}),
        );
        for command in [PREVIEW, APPLY] {
            reject(
                &mut reordered_session,
                command,
                request(&o, &invalid, false),
            );
        }
        let off = resolve(
            &mut reordered_session,
            &o,
            reordered,
            Value::Null,
            json!(false),
            "automatic",
        );
        let preview = pure(&mut reordered_session, PREVIEW, request(&o, &off, false));
        assert_eq!(
            summary(&preview["workspace"], &id)["auto_compensation"]["manual_parameters"],
            json!([])
        );
        call(&mut reordered_session, APPLY, request(&o, &off, false));
        assert_eq!(reordered_session.compensation_history.len(), n + 1);
        assert!(sample(&reordered_session, &id)
            .auto_compensation
            .as_ref()
            .unwrap()
            .manual_parameters
            .is_empty());
        check(&reordered_session, &id, 0.1, 0.4);
        let after = reordered_session.export_project().unwrap();
        history_roundtrip(&mut reordered_session, &before, &after);
    }
    // No preview occurred before this Apply; a checkbox transition by itself
    // cannot remove retained equal-but-manual source ownership.
    pure(&mut s, APPLY, request(&o, &on, false));
    assert_eq!(s.compensation_history.len(), n);
    assert_eq!(
        sample(&s, &id)
            .auto_compensation
            .as_ref()
            .unwrap()
            .manual_parameters,
        vec!["FL1-A"]
    );
    let untouched = pure(&mut s, PREVIEW, request(&o, &on, false));
    assert_eq!(untouched["affected_sample_ids"], json!([]));
    // Preview is never final publication, even if a caller sends finalize.
    let nonfinal = pure(&mut s, PREVIEW, request(&o, &on, true));
    assert_eq!(
        summary(&nonfinal["workspace"], &id)["auto_compensation"]["manual_parameters"],
        json!(["FL1-A"])
    );
    assert_eq!(s.export_project().unwrap(), before);
    call(&mut s, APPLY, request(&o, &on, true));
    assert_eq!(s.compensation_history.len(), n + 1);
    assert!(sample(&s, &id)
        .auto_compensation
        .as_ref()
        .unwrap()
        .manual_parameters
        .is_empty());
    check(&s, &id, 0.1, 0.4);
    let after = s.export_project().unwrap();
    history_roundtrip(&mut s, &before, &after);
}

#[test]
fn changed_parameter_order_or_domain_unchecks_link_despite_equivalent_operator() {
    let (mut s, authority, _) = shared(false, false);
    let mut d = data("extended recipient", false);
    d.channels.push(Channel {
        name: "FL3-A".into(),
        label: "FL3-A".into(),
        range: 262144.,
    });
    d.columns
        .push((0..256).map(|i| 50. + (i % 9) as f32).collect());
    s.add_dataset(d).unwrap();
    let id = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":authority,"target_ids":[id],"mode":"link"}),
    );
    // CompMatrix.DisplaySpilloverValueEquals requires equal parameter count
    // and order before F6 coefficient comparison. Operator equivalence is a
    // separate rule that can preserve the actual link during numeric preview.
    for candidate in [
        json!({"channels":[1,0],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"}),
        json!({"channels":[0,1,2],"matrix":[[1.,0.2,0.],[0.1,1.,0.],[0.,0.,1.]],"method":"compensation"}),
        json!({"channels":[2,1,0],"matrix":[[1.,0.,0.],[0.,1.,0.1],[0.,0.2,1.]],"method":"compensation"}),
    ] {
        let mut s = s.clone();
        let o = open(&mut s, &id);
        let resolved = resolve(
            &mut s,
            &o,
            candidate.clone(),
            json!(true),
            Value::Null,
            "edit",
        );
        assert_eq!(resolved["link"], false);
        assert_eq!(resolved["model"]["channels"], candidate["channels"]);
        assert_eq!(resolved["model"]["matrix"], candidate["matrix"]);
        let canonical = json!(sample(&s, &id).compensation_state);
        let preview = pure(&mut s, PREVIEW, request(&o, &resolved, false));
        assert_eq!(
            summary(&preview["workspace"], &id)["compensation_source_id"],
            authority
        );
        assert_eq!(
            summary(&preview["workspace"], &id)["compensation_state"],
            canonical
        );
        let before = s.export_project().unwrap();
        let n = s.compensation_history.len();
        call(&mut s, APPLY, request(&o, &resolved, true));
        assert!(sample(&s, &id).compensation_source_id.is_none());
        assert_eq!(
            json!(sample(&s, &id).compensation_state)["channels"],
            candidate["channels"]
        );
        assert_eq!(s.compensation_history.len(), n + 1);
        check(&s, &id, 0.2, 0.1);
        assert_eq!(
            sample(&s, &id).data().columns[2],
            sample(&s, &id).original.columns[2]
        );
        let after = s.export_project().unwrap();
        history_roundtrip(&mut s, &before, &after);
    }
}
