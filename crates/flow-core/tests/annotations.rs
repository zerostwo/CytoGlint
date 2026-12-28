use flow_core::session::Session;
use serde_json::{json, Value};

fn setup() -> (Session, Value, Value) {
    let mut s = Session::default();
    let mut changes = Vec::new();
    for value in ["A", "B"] {
        let v = s.dispatch("demo", json!({"events":120})).unwrap();
        let x = v["samples"].as_array().unwrap().last().unwrap();
        changes.push(
            json!({"id":x["id"],"source":x["name"],"events":120,"expected":null,
          "value":{"note":format!("备注 {value} ★"),"keywords":{"points":"[1,2]","Arm":value}}}),
        );
    }
    (s, changes.remove(0), changes.remove(0))
}
#[test]
fn two_same_name_samples_survive_reopen_undo_and_clear() {
    let (mut s, a, b) = setup();
    let original = s.view().unwrap();
    let old = s.export_project().unwrap();
    assert_eq!(a["source"], b["source"]);
    let saved = s
        .dispatch("set_sample_annotations", json!({"changes":[a,b]}))
        .unwrap();
    for key in ["active_id", "gates", "plot_views", "statistics"] {
        assert_eq!(original[key], saved[key]);
    }
    assert_eq!(
        saved["edit_history"]["undo_label"],
        "set_sample_annotations"
    );
    let text = s.export_project().unwrap();
    let file: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(file["version"], 76);
    assert_eq!(file["session"]["samples"][0]["annotations"], a["value"]);
    assert_eq!(file["session"]["samples"][1]["annotations"], b["value"]);
    assert!(!file["session"]["samples"][1]["original"]
        .to_string()
        .contains("备注"));
    let mut reopened = Session::default();
    let restored = reopened.import_project(&text).unwrap();
    assert_eq!(saved["samples"], restored["samples"]);
    let undone = s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(undone["samples"][0]["annotations"], a["value"]);
    assert!(undone["samples"][1].get("annotations").is_none());
    assert_eq!(
        s.dispatch("redo_edit", json!({})).unwrap()["samples"],
        saved["samples"]
    );
    let mut clear = b.clone();
    clear["expected"] = b["value"].clone();
    clear["value"] = json!({"note":"","keywords":{}});
    assert!(reopened
        .dispatch("set_sample_annotations", json!({"changes":[clear]}))
        .unwrap()["samples"][1]
        .get("annotations")
        .is_none());
    assert_eq!(
        reopened.import_project(&old).unwrap()["samples"],
        original["samples"]
    );
    assert_eq!(reopened.export_project().unwrap(), old);
}

#[test]
fn invalid_keys_and_stale_values_fail_the_entire_selection() {
    let (mut s, a, b) = setup();
    let initial = s.export_project().unwrap();
    let mut invalid = vec![a.clone()];
    for (key, v) in [
        ("source", json!("unknown")),
        ("events", json!(119)),
        ("expected", a["value"].clone()),
        ("value", json!({"note":"😀".repeat(2049),"keywords":{}})),
        ("value", json!({"note":"","keywords":{"arm":"x","ARM":"y"}})),
        (
            "value",
            json!({"note":"","keywords":{"Arm":"z".repeat(1025)}}),
        ),
    ] {
        let mut row = b.clone();
        row[key] = v;
        invalid.push(row);
    }
    for key in [
        "#NC",
        "$DATE",
        " X ",
        "constructor",
        "__proto__",
        "FlowForge_id",
        "a\nb",
    ] {
        let mut row = b.clone();
        row["value"]["keywords"][key] = json!("invalid");
        invalid.push(row);
    }
    for row in invalid {
        assert!(s
            .dispatch("set_sample_annotations", json!({"changes":[a,row]}))
            .is_err());
        assert_eq!(s.export_project().unwrap(), initial);
    }
    let mut file: Value = serde_json::from_str(&initial).unwrap();
    file["session"]["samples"][1]["annotations"] = a["value"].clone();
    assert!(s.import_project(&file.to_string()).is_err());
    file["version"] = json!(76);
    file["session"]["samples"][1]["annotations"]["keywords"]["$PAR"] = json!("X");
    assert!(s.import_project(&file.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), initial);
}

#[test]
fn no_op_preserves_history_and_input_cannot_replay_twice() {
    let (mut s, mut a, _) = setup();
    let apply = json!({"changes":[a]});
    let saved = s.dispatch("set_sample_annotations", apply.clone()).unwrap();
    assert!(s.dispatch("set_sample_annotations", apply).is_err());
    a["expected"] = a["value"].clone();
    let again = s
        .dispatch("set_sample_annotations", json!({"changes":[a]}))
        .unwrap();
    assert_eq!(saved["edit_history"], again["edit_history"]);
    assert!(s.dispatch("undo_edit", json!({})).unwrap()["samples"][0]
        .get("annotations")
        .is_none());
    assert!(!s.export_project().unwrap().contains("备注"));
}

#[test]
fn binding_only_edits_require_v77_and_reject_ambiguous_or_malformed_fields() {
    let (mut s, mut a, mut b) = setup();
    let reference =
        json!({"uid":"f3ac0736-811f-4370-ba03-792758381265","table":"Counts","column":"events"});
    a["value"] = json!({"note":"","keywords":{},"statistics":{"Count":reference}});
    b["value"] = json!({"note":"","keywords":{"#Group":"b","@Arm":"2"}});
    let before = s.export_project().unwrap();
    for value in [
        json!({"note":"","keywords":{"cOunt":"other"},"statistics":{"Count":reference}}),
        json!({"note":"","keywords":{"#NCsample":"a"}}),
        json!({"note":"","keywords":{"#$PAR":"a"}}),
        json!({"note":"","keywords":{},"statistics":{"invalid":{"uid":"no","table":"x","column":"events"}}}),
        json!({"note":"","keywords":{},"statistics":{"bad":{"uid":reference["uid"],"table":"x","column":"statistic:other"}}}),
    ] {
        let mut row = b.clone();
        row["value"] = value;
        assert!(s
            .dispatch("set_sample_annotations", json!({"changes":[a,row]}))
            .is_err());
        assert_eq!(before, s.export_project().unwrap());
    }
    s.dispatch("set_sample_annotations", json!({"changes":[a,b]}))
        .unwrap();
    let text = s.export_project().unwrap();
    let mut doc: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(doc["version"], 77);
    let mut loaded = Session::default();
    let view = loaded.import_project(&text).unwrap();
    assert_eq!(view["samples"][0]["annotations"], a["value"]);
    assert_eq!(view["samples"][1]["annotations"], b["value"]);
    doc["version"] = json!(76);
    assert!(loaded.import_project(&doc.to_string()).is_err());
}
