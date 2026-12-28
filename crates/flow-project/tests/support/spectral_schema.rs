//! Historical schema fixtures derived from the authored NCF samples. No fields
//! are removed from the live session. Check each old envelope by reopening it,
//! including the minimum version selected on export and all surviving values.
use flow_core::session::Session;
use serde_json::{json, Value};

fn round_trip(document: &mut Value, version: u32) {
    document["version"] = json!(version);
    let mut reopened = Session::default();
    reopened.import_project(&document.to_string()).unwrap();
    let saved: Value = serde_json::from_str(&reopened.export_project().unwrap()).unwrap();
    assert_eq!(saved["version"], version);
    assert!(
        saved == *document,
        "schema {version} did not round trip exactly"
    );
}

pub fn historical(current: &Value, version: u32) -> Value {
    assert_eq!(current["version"], 69);
    let mut document = current.clone();
    let mut pending = 0;
    let mut raw_ids = 0;
    for sample in document["session"]["samples"].as_array_mut().unwrap() {
        if let Some(control) = sample
            .get_mut("spectral_control")
            .and_then(Value::as_object_mut)
        {
            if control
                .remove("native_reference_pending")
                .is_some_and(|v| !v.is_null())
            {
                pending += 1;
            }
        }
    }
    for group in document["session"]["spectral_specimens"]
        .as_array_mut()
        .unwrap()
    {
        if let Some(rows) = group
            .pointer_mut("/config/native_projection/rebuild/source_registry/controls")
            .and_then(Value::as_array_mut)
        {
            for row in rows {
                if row
                    .as_object_mut()
                    .unwrap()
                    .remove("selected_self_native_id")
                    .is_some_and(|v| !v.is_null())
                {
                    raw_ids += 1;
                }
            }
        }
    }
    assert!(pending + raw_ids > 0);
    round_trip(&mut document, 68);
    if version == 68 {
        return document;
    }

    // Only pre-import fixtures are projected this far. Do not strip origin
    // records or invent missing evidence for setup choices.
    assert!(matches!(version, 58 | 60..=65));
    for group in document["session"]["spectral_specimens"]
        .as_array_mut()
        .unwrap()
    {
        if let Some(context) = group
            .pointer_mut("/config/native_projection/rebuild")
            .and_then(Value::as_object_mut)
        {
            context.remove("setup_library_metadata");
            if version < 65 {
                context.remove("setup_import_instruments");
            }
            if version < 63 {
                for field in [
                    "setup_control_order",
                    "setup_emissions",
                    "setup_source_names",
                    "setup_inventory_unavailable",
                ] {
                    context.remove(field);
                }
            }
        }
    }
    for sample in document["session"]["samples"].as_array_mut().unwrap() {
        if version < 61 {
            // Pre-61 files had no acquisition evidence. Current import
            // authority metadata is explicitly bound to that evidence, so
            // dropping the field alone would produce an invalid old fixture.
            sample.as_object_mut().unwrap().remove("native_acquisition");
            for path in ["/original/metadata", "/working/metadata"] {
                if let Some(metadata) = sample.pointer_mut(path).and_then(Value::as_object_mut) {
                    metadata.remove(flow_core::native_import_target::METADATA_KEY);
                    metadata.remove("$FLOWFORGE_NATIVE_IMPORT_UNAVAILABLE");
                    metadata.remove("$FLOWFORGE_NATIVE_ACQUISITION");
                }
            }
        }
        if let Some(frozen) = sample.pointer_mut("/compensation_palette/frozen") {
            historical_calibration(frozen, version);
        }
    }
    round_trip(&mut document, version);
    document
}

fn historical_calibration(frozen: &mut Value, version: u32) {
    let Some(native) = frozen
        .get_mut("native_calibration")
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    if version < 63 {
        native.remove("setup_inventory");
        if native.get("version") == Some(&json!(3)) {
            native.insert("version".into(), json!(2));
        }
    } else if let Some(rows) = native
        .get_mut("setup_inventory")
        .and_then(Value::as_array_mut)
    {
        for row in rows {
            let row = row.as_object_mut().unwrap();
            row.remove("library_metadata");
            if version < 65 {
                row.remove("import_instrument");
            }
        }
    }
    if let Some(alternative) = native.get_mut("alternative_setup") {
        historical_calibration(alternative, version);
    }
}
