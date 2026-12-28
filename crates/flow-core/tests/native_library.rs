//! Authored archive contracts, independent of the generic nonnegative library.
use flow_core::{native_library::NativeLibraryTransfer, session::Session};
use serde_json::{json, Value};

fn entry(id: &str) -> Value {
    let pulse = |suffix: &str, values: Value, background: Value, qc: Value| {
        json!({
            "channels":["BL1","BL2"],"channel_parameters":[format!("BL1-{suffix}"),format!("BL2-{suffix}")],
            "channel_use_flags":[true,false],"channel_parameter_qc_gain_coefficients":qc,
            "spectra":[{"dye":"X","parameter":format!("X-{suffix}"),"values":values,
              "normalize_channel":"BL1","emission_channel":"BL2","auto_fluorescence":false,
              "unstained_owner":null,"archived_metadata_fields":["OriginalField"]}],
            "backgrounds":[{"name":"Blank","parameter":format!("Blank-{suffix}"),"unstained_owner":"Blank",
              "values":background,"archived_metadata_fields":[]}],"archived_metadata_fields":[]
        })
    };
    json!({"id":id,"revision":3,"title":"Authored archive","dye":"X","source_name":"Donor X","is_unstained":false,
        "reference":{"height":pulse("H",json!([-0.5,-0.0]),json!([-8.,2.]),json!({"status":"decoded","value":{"BL1-H":2.,"BL2-H":3.}})),
            "area":pulse("A",json!([1.5,-0.75]),Value::Null,json!({"status":"null"})),
            "disabled_dyes":["Other"],"unstained_controls":{"Blank":7},"active_unstained_owner":"Blank","archived_metadata_fields":[]},
        "emission":{"status":"invalid","error":"source did not establish display map"},
        "instrument":{"status":"missing"},
        "origin":{"sample_id":"owner","sample_name":"Owner sample","identity":{"kind":"library","group_id":"original-group"},"owner_acquisition":null}
    })
}
fn transfer(entries: Value) -> Value {
    json!({"format":"flowforge-native-reference-library","version":1,"entries":entries})
}
fn merge(existing: Value, incoming: Value, choices: Value) -> Result<Value, String> {
    Session::default().dispatch(
        "preview_native_library_merge",
        json!({"existing":existing,"incoming":incoming,"choices":choices}),
    )
}

#[test]
fn signed_pulses_null_background_and_metadata_roundtrip_without_normalizing() {
    let parsed = NativeLibraryTransfer::from_value(transfer(json!([entry("a")]))).unwrap();
    let record = &parsed.entries[0];
    let h = record.reference.height.as_ref().unwrap();
    assert_eq!(h.spectra[0].values.as_ref().unwrap()[0], -0.5);
    assert_eq!(
        h.spectra[0].values.as_ref().unwrap()[1].to_bits(),
        (-0.0_f64).to_bits()
    );
    assert_eq!(h.backgrounds[0].values, Some(vec![-8., 2.]));
    assert_eq!(
        record.reference.area.as_ref().unwrap().backgrounds[0].values,
        None
    );
    let bytes = serde_json::to_string(&parsed).unwrap();
    let reopened =
        NativeLibraryTransfer::from_value(serde_json::from_str(&bytes).unwrap()).unwrap();
    assert_eq!(reopened, parsed);
    assert_eq!(
        reopened.entries[0]
            .reference
            .height
            .as_ref()
            .unwrap()
            .spectra[0]
            .values
            .as_ref()
            .unwrap()[1]
            .to_bits(),
        (-0.0_f64).to_bits()
    );
}

#[test]
fn transfer_rejects_future_nested_data_and_bad_layout_without_mutation() {
    let valid = transfer(json!([entry("a")]));
    for pointer in [
        "/entries/0/reference/height/spectra/0",
        "/entries/0/reference/height/channel_parameter_qc_gain_coefficients",
        "/entries/0/reference",
    ] {
        let mut bad = valid.clone();
        bad.pointer_mut(pointer).unwrap()["future_field"] = json!({"required":true});
        assert!(NativeLibraryTransfer::from_value(bad).is_err(), "{pointer}");
    }
    let mut s = Session::default();
    let before = s.export_project().unwrap();
    for (pointer, value) in [
        ("/entries/0/reference/height/spectra/0/values", json!([1.])),
        (
            "/entries/0/reference/height/channels",
            json!(["BL1", "BL1"]),
        ),
        (
            "/entries/0/reference/height/channel_use_flags",
            json!([true]),
        ),
        ("/entries/0/revision", json!(0)),
        ("/version", json!(4)),
    ] {
        let mut bad = valid.clone();
        *bad.pointer_mut(pointer).unwrap() = value;
        assert!(
            s.dispatch("validate_native_library_transfer", bad).is_err(),
            "{pointer}"
        );
        assert_eq!(s.export_project().unwrap(), before);
    }
}

#[test]
fn merge_conflicts_are_explicit_and_preserve_local_revision_and_position() {
    let original = entry("a");
    let mut incoming = original.clone();
    incoming["title"] = json!("Changed");
    incoming["revision"] = json!(99);
    let preview = merge(
        json!([original.clone(), entry("b")]),
        json!([incoming.clone()]),
        json!([]),
    )
    .unwrap();
    assert_eq!(preview["unresolved"], 1);
    assert_eq!(preview["entries"][0]["title"], original["title"]);
    let replaced = merge(
        json!([original.clone(), entry("b")]),
        json!([incoming.clone()]),
        json!([{"incoming_id":"a","action":"replace"}]),
    )
    .unwrap();
    assert_eq!(replaced["entries"][0]["revision"], 4);
    assert_eq!(replaced["entries"][1]["id"], "b");
    assert_eq!(
        replaced["entries"][0]["reference"]["height"]["spectra"][0]["values"],
        json!([-0.5, -0.0])
    );
    let kept = merge(
        json!([original.clone()]),
        json!([incoming.clone()]),
        json!([{"incoming_id":"a","action":"keep_both","new_id":"copy"}]),
    )
    .unwrap();
    assert_eq!(kept["entries"][1]["id"], "copy");
    assert_eq!(kept["entries"][1]["revision"], 1);
    let skipped = merge(
        json!([original.clone()]),
        json!([incoming]),
        json!([{"incoming_id":"a","action":"skip"}]),
    )
    .unwrap();
    assert_eq!(skipped["entries"].as_array().unwrap().len(), 1);
    let duplicate = merge(json!([original.clone()]), json!([original]), json!([])).unwrap();
    assert_eq!(duplicate["review"][0]["status"], "exact_duplicate");
    assert_eq!(duplicate["review"][0]["action"], "skip");
}

#[test]
fn same_dye_is_advisory_and_unknown_or_conflicting_ids_cannot_be_silently_merged() {
    let p = merge(json!([entry("a")]), json!([entry("b")]), json!([])).unwrap();
    assert_eq!(p["entries"].as_array().unwrap().len(), 2);
    assert_eq!(p["review"][0]["same_dye_candidates"], json!(["a"]));
    let mut changed = entry("a");
    changed["title"] = json!("changed");
    for choices in [
        json!([{"incoming_id":"missing","action":"skip"}]),
        json!([{"incoming_id":"a","action":"keep_both","new_id":"a"}]),
        json!([{"incoming_id":"a","action":"skip"},{"incoming_id":"a","action":"replace"}]),
    ] {
        assert!(merge(json!([entry("a")]), json!([changed.clone()]), choices).is_err());
    }
    assert!(merge(json!([]), json!([entry("a"), entry("a")]), json!([])).is_err());
    let mut unknown = entry("b");
    unknown["reference"]["height"]["spectra"][0]["future"] = json!(42);
    assert!(merge(json!([entry("a")]), json!([unknown]), json!([])).is_err());
}

#[test]
fn empty_or_background_only_native_snapshots_are_archivable_not_implicitly_executable() {
    let mut e = entry("a");
    e["is_unstained"] = json!(true);
    e["reference"]["height"]["spectra"] = json!([]);
    e["reference"]["area"] = Value::Null;
    NativeLibraryTransfer::from_value(transfer(json!([e.clone()]))).unwrap();
    e["reference"]["height"]["backgrounds"] = json!([]);
    NativeLibraryTransfer::from_value(transfer(json!([e]))).unwrap();
    let mut s = Session::default();
    let before = s.export_project().unwrap();
    assert_eq!(
        s.dispatch("native_library_candidates", json!({})).unwrap(),
        json!({"entries":[],"unavailable":[]})
    );
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn signed_zero_changes_are_archive_conflicts_not_exact_duplicates() {
    let mut negative = entry("signed-zero");
    negative["reference"]["height"]["spectra"][0]["values"] = json!([-0.5, -0.0]);
    let mut positive = negative.clone();
    positive["reference"]["height"]["spectra"][0]["values"] = json!([-0.5, 0.0]);
    let records = NativeLibraryTransfer::from_value(transfer(json!([negative.clone()]))).unwrap();
    let changed = NativeLibraryTransfer::from_value(transfer(json!([positive.clone()]))).unwrap();
    assert!(!records.entries[0]
        .same_content(&changed.entries[0])
        .unwrap());
    assert!(!flow_core::native_library::same_entries(&records.entries, &changed.entries).unwrap());
    assert!(flow_core::native_library::same_entries(&records.entries, &records.entries).unwrap());
    let pending = merge(
        json!([negative.clone()]),
        json!([positive.clone()]),
        json!([]),
    )
    .unwrap();
    assert_eq!(pending["unresolved"], 1);
    assert_eq!(pending["review"][0]["status"], "id_conflict");
    assert_eq!(
        pending["entries"][0]["reference"]["height"]["spectra"][0]["values"][1]
            .as_f64()
            .unwrap()
            .to_bits(),
        (-0.0_f64).to_bits()
    );
    let replaced = merge(
        json!([negative]),
        json!([positive]),
        json!([{"incoming_id":"signed-zero","action":"replace"}]),
    )
    .unwrap();
    assert_eq!(replaced["entries"][0]["revision"], 4);
    assert_eq!(
        replaced["entries"][0]["reference"]["height"]["spectra"][0]["values"][1]
            .as_f64()
            .unwrap()
            .to_bits(),
        0.0_f64.to_bits()
    );
}

#[test]
fn string_archive_transport_retains_negative_zero_and_reports_conflicts() {
    let negative = transfer(json!([entry("string-zero")]));
    let mut session = Session::default();
    let before = session.export_project().unwrap();
    let validated = session
        .dispatch(
            "validate_native_library_transfer",
            json!(negative.to_string()),
        )
        .unwrap();
    assert_eq!(
        validated["entries"][0]["reference"]["height"]["spectra"][0]["values"][1]
            .as_f64()
            .unwrap()
            .to_bits(),
        (-0.0_f64).to_bits()
    );
    let mut positive = validated["entries"][0].clone();
    positive["reference"]["height"]["spectra"][0]["values"][1] = json!(0.0);
    let payload = json!({"existing":validated["entries"],"incoming":[positive]});
    let review = session
        .dispatch("preview_native_library_merge", json!(payload.to_string()))
        .unwrap();
    assert_eq!(review["unresolved"], 1);
    assert_eq!(review["review"][0]["status"], "id_conflict");
    let mut bad = negative;
    bad["entries"][0]["reference"]["height"]["unknown"] = json!(1);
    assert!(session
        .dispatch("validate_native_library_transfer", json!(bad.to_string()))
        .is_err());
    assert_eq!(session.export_project().unwrap(), before);
}

fn archived_instrument(kind: &str, serial: &str) -> Value {
    json!({"kind":kind,"novo_cyte_type":{"status":"decoded","value":5},
        "advanteon_type":{"status":"missing"},"config_name":{"status":"null"},
        "for_cyte2":{"status":"missing"},"system_information":{"status":"null"},
        "serial_number":{"status":"decoded","value":serial},
        "laser_config":{"status":"decoded","value":{"rows":{"status":"decoded","value":[
            {"status":"decoded","value":{"id":{"status":"decoded","value":1},
                "location":{"status":"decoded","value":2},"power":{"status":"decoded","value":{"kind":"finite","value":-0.0}},"unprojected_fields":[]}},
            {"status":"invalid","error":"authored malformed row"},
            {"status":"null"},
            {"status":"decoded","value":{"id":{"status":"missing"},"location":{"status":"null"},
                "power":{"status":"decoded","value":{"kind":"nan"}},"unprojected_fields":["saved-extra"]}}
        ]},"unprojected_fields":[]}},"unprojected_fields":["raw-extra"]})
}

#[test]
fn complete_source_owned_full_and_lite_states_roundtrip_without_fallback_or_zero_loss() {
    let mut raw = entry("instruments");
    raw["import_instrument"] = json!({"status":"decoded","value":{
        "full":{"status":"decoded","value":archived_instrument("full","original-full")},
        "lite":{"status":"decoded","value":archived_instrument("lite","original-lite")}}});
    let parsed = NativeLibraryTransfer::from_value(transfer(json!([raw.clone()]))).unwrap();
    let encoded = serde_json::to_value(&parsed).unwrap();
    assert_eq!(
        encoded["entries"][0]["import_instrument"],
        raw["import_instrument"]
    );
    let source = match parsed.entries[0].import_instrument.as_ref().unwrap() {
        flow_core::ncf_saved_state::SavedField::Decoded { value } => value,
        _ => panic!("expected captured context"),
    };
    assert_eq!(
        serde_json::to_value(source.preferred()).unwrap()["value"]["serial_number"]["value"],
        "original-lite"
    );
    let json = serde_json::to_string(&parsed).unwrap();
    assert!(json.contains("\"value\":-0.0"));
    assert_eq!(
        NativeLibraryTransfer::from_value(Value::String(json)).unwrap(),
        parsed
    );
    for state in [
        json!({"status":"missing"}),
        json!({"status":"null"}),
        json!({"status":"invalid","error":"saved carrier malformed"}),
    ] {
        raw["import_instrument"] = state.clone();
        let value = NativeLibraryTransfer::from_value(transfer(json!([raw.clone()]))).unwrap();
        assert_eq!(
            serde_json::to_value(value).unwrap()["entries"][0]["import_instrument"],
            state
        );
    }
    let historical = NativeLibraryTransfer::from_value(transfer(json!([entry("legacy")]))).unwrap();
    assert!(historical.entries[0].import_instrument.is_none());
    assert!(serde_json::to_value(historical).unwrap()["entries"][0]
        .get("import_instrument")
        .is_none());
}

#[test]
fn source_owned_raw_archive_rejects_nested_unknown_and_invalid_representation() {
    let mut raw = entry("source");
    raw["import_instrument"] = json!({"status":"decoded","value":{
        "full":{"status":"decoded","value":archived_instrument("full","donor")},"lite":{"status":"missing"}}});
    for pointer in [
        "/import_instrument",
        "/import_instrument/value",
        "/import_instrument/value/full",
        "/import_instrument/value/full/value",
        "/import_instrument/value/full/value/laser_config/value/rows/value/0/value/power/value",
    ] {
        let mut changed = raw.clone();
        changed
            .pointer_mut(pointer)
            .unwrap()
            .as_object_mut()
            .unwrap()
            .insert("future_authority".into(), json!(true));
        assert!(
            NativeLibraryTransfer::from_value(transfer(json!([changed]))).is_err(),
            "{pointer}"
        );
    }
    let mut swapped = raw.clone();
    swapped["import_instrument"]["value"]["full"]["value"]["kind"] = json!("lite");
    assert!(NativeLibraryTransfer::from_value(transfer(json!([swapped]))).is_err());
    raw["import_instrument"]["value"]["full"]["value"]["serial_number"]["value"] =
        json!("s".repeat(4097));
    assert!(NativeLibraryTransfer::from_value(transfer(json!([raw]))).is_err());
}
