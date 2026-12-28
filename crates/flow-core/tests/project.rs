use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;

fn payloads() -> Vec<u32> {
    vec![
        0x00000000, 0x80000000, 0x3f800000, 0xbf800000, 0x00000001, 0x7f800000, 0xff800000,
        0x7fc01234, 0xffc05678, 0x7f800001,
    ]
}
fn dataset() -> Dataset {
    Dataset {
        unavailable_channels: Default::default(),
        name: "IEEE fixture".into(),
        channels: vec![Channel {
            name: "FL1".into(),
            label: "known IEEE bits".into(),
            range: 262144.,
        }],
        columns: vec![payloads().into_iter().map(f32::from_bits).collect()],
        metadata: BTreeMap::from([("fixture".into(), "independent bit patterns".into())]),
    }
}
#[test]
fn project_roundtrip_preserves_ieee_payloads_in_original_and_working() {
    let mut first = Session::default();
    first.add_dataset(dataset()).unwrap();
    first.samples[0].working = Some(dataset());
    first.samples[0].legacy_working = true; // Explicit unknown-model legacy payload.
    let saved = first.export_project().unwrap();
    assert!(!saved.contains(":NaN"));
    let wire: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(
        wire["session"]["samples"][0]["original"]["column_bits"][0],
        json!(payloads())
    );
    assert!(wire["session"]["samples"][0]["original"]
        .get("columns")
        .is_none());
    let mut loaded = Session::default();
    loaded.import_project(&saved).unwrap();
    for data in [
        &loaded.samples[0].original,
        loaded.samples[0].working.as_ref().unwrap(),
    ] {
        assert_eq!(
            data.columns[0]
                .iter()
                .map(|v| v.to_bits())
                .collect::<Vec<_>>(),
            payloads()
        );
    }
    let exported = loaded.export_project().unwrap();
    assert_eq!(serde_json::from_str::<Value>(&exported).unwrap(), wire);
}
#[test]
fn independent_project_bit_fixture_loads_without_writer() {
    let fixture = json!({
        "format":"flowforge-project","version":1,
        "session":{"samples":[{
            "id":"s1","original":{"name":"manual","channels":[{"name":"x","label":"","range":10.}],
                "column_bits":[[1065353216_u32,2147483648_u32,2143294004_u32]],"metadata":{}},
            "working":null,"gates":[],"selected_gate":null,
            "settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100},
            "warnings":[]
        }],"active_id":"s1","next_id":1}
    });
    let mut s = Session::default();
    s.import_project(&fixture.to_string()).unwrap();
    assert_eq!(s.active().unwrap().data().columns[0][0], 1.);
    assert_eq!(
        s.active().unwrap().data().columns[0][1].to_bits(),
        0x80000000
    );
    assert_eq!(
        s.active().unwrap().data().columns[0][2].to_bits(),
        0x7fc01234
    );
}
#[test]
fn malformed_bit_values_are_rejected_atomically() {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    let original = s.export_project().unwrap();
    for invalid in [
        json!(-1),
        json!(4294967296_u64),
        json!(1.5),
        Value::Null,
        json!("NaN"),
    ] {
        let mut wire: Value = serde_json::from_str(&original).unwrap();
        wire["session"]["samples"][0]["original"]["column_bits"][0][0] = invalid;
        assert!(s.import_project(&wire.to_string()).is_err());
        assert_eq!(s.export_project().unwrap(), original);
    }
}
#[test]
fn inconsistent_column_lengths_and_legacy_null_columns_are_rejected() {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    let original = s.export_project().unwrap();
    let mut wire: Value = serde_json::from_str(&original).unwrap();
    wire["session"]["samples"][0]["original"]["column_bits"] = json!([[1065353216], [1065353216]]);
    assert!(s.import_project(&wire.to_string()).is_err());
    let mut wire: Value = serde_json::from_str(&original).unwrap();
    let d = wire["session"]["samples"][0]["original"]
        .as_object_mut()
        .unwrap();
    d.remove("column_bits");
    d.insert("columns".into(), json!([[1.0, null]]));
    assert!(s.import_project(&wire.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), original);
}
