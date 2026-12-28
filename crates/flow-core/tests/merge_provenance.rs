use flow_core::{model::synthetic_demo, session::Session};
use serde_json::{json, Value};

fn details(id: Value, start: u64) -> Value {
    let mut sample = synthetic_demo(500);
    let n = sample.events();
    let history = json!({
        "version":1,"events":n,"gapSeconds":30,
        "inputs":[
            {"sample":"Same","file":"shared.fcs","date":"test","time":"t","start":1,"end":20,"events":20,"sourceIdAtMerge":id},
            {"sample":"Same","file":"shared.fcs","date":"test","time":"t","start":start,"end":n,"events":n-20}
        ]
    });
    sample
        .metadata
        .insert("FLOWFORGE_MERGE_INFO".into(), history.to_string());
    let mut session = Session::default();
    let view = session.add_dataset(sample).unwrap();
    let ids = json!({"sample_ids":[view["active_id"]]});
    let first = session.dispatch("sample_details", ids.clone()).unwrap();
    let mut restored = Session::default();
    restored
        .import_project(&session.export_project().unwrap())
        .unwrap();
    assert_eq!(first, restored.dispatch("sample_details", ids).unwrap());
    assert!(first[0]["keywords"].get("FLOWFORGE_MERGE_INFO").is_none());
    first[0]["merge_sources"].clone()
}

#[test]
fn ids_are_optional_historical_labels_not_live_references() {
    let rows = details(json!("s1234567890123456"), 21);
    assert_eq!(rows[0]["source_id_at_merge"], "s1234567890123456");
    assert!(rows[1].get("source_id_at_merge").is_none());
    assert_eq!(rows[0]["sample_name"], rows[1]["sample_name"]);
    assert_eq!(rows[1]["start"], 21);
}

#[test]
fn malformed_historical_ids_are_omitted_without_losing_valid_rows() {
    for id in [
        Value::Null,
        json!(42),
        json!("s"),
        json!("s0"),
        json!("s01"),
        json!("s12\n"),
        json!("s9/a"),
        json!("s12345678901234567"),
        json!("s９"),
    ] {
        let rows = details(id, 21);
        assert_eq!(rows.as_array().unwrap().len(), 2);
        assert!(rows[0].get("source_id_at_merge").is_none());
    }
}

#[test]
fn historical_id_does_not_bypass_coverage_checks() {
    assert!(details(json!("s4"), 22).is_null());
}
