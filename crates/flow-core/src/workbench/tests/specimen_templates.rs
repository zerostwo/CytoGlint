use super::{dataset, parent_child, Session};
use crate::annotations::Annotations;
use serde_json::{json, Value};
use std::collections::HashSet;

const PREVIEW: &str = "preview_specimen_templates";
const APPLY: &str = "apply_specimen_templates";

// The source experiment need not be loaded or share any identities with the target.
fn templates() -> (Value, Value) {
    let mut source = parent_child();
    let first = source.samples[0].id.clone();
    source
        .replace_post_gain(&first, Some(vec![1.5, 1.]))
        .unwrap();
    source.add_dataset(dataset(120)).unwrap();
    source.samples[1].plots[0].name = "Other template".into();
    for (i, s) in source.samples.iter_mut().enumerate() {
        s.annotations = Some(Annotations {
            note: "private".into(),
            keywords: [
                ("Run".into(), format!("incoming-{i}")),
                ("Site".into(), "West".into()),
            ]
            .into(),
            ..Default::default()
        });
    }
    let export = |index: usize| {
        source
            .export_template(json!({
                "sample_id":source.samples[index].id, "keyword_names":["Run","Site"]
            }))
            .unwrap()
    };
    (export(0), export(1))
}

fn batch() -> (Session, Value) {
    let mut s = parent_child();
    let mut data = dataset(99);
    data.channels[0].label = "Other".into();
    data.channels.reverse();
    data.columns.reverse();
    s.add_dataset(data).unwrap();
    s.add_dataset(dataset(88)).unwrap();
    s.add_dataset(dataset(101)).unwrap();
    for (i, sample) in s.samples.iter_mut().enumerate() {
        sample.annotations = Some(Annotations {
            note: format!("retained-{i}"),
            keywords: [("run".into(), format!("old-{i}"))].into(),
            ..Default::default()
        });
    }
    s.samples[1]
        .original
        .metadata
        .insert("Run(1)".into(), "acquisition".into());
    let (a, b) = templates();
    let request = json!({"rows":[
        {"sample_id":s.samples[1].id,"template":a,"mode":"replace","keyword_names":["Run"],"rename_conflicts":true},
        {"sample_id":s.samples[2].id,"template":b,"mode":"append","keyword_names":["Run","Site"]},
        {"sample_id":s.samples[3].id,"template":a,"mode":"match"}
    ]});
    (s, request)
}

fn history(s: &Session) -> String {
    format!(
        "{:?}",
        (
            &s.edit_history,
            &s.edit_future,
            &s.edit_window_history,
            &s.edit_window_future,
            s.edit_sequence
        )
    )
}

fn single(row: &Value) -> Value {
    let mut request = row.clone();
    let id = request
        .as_object_mut()
        .unwrap()
        .remove("sample_id")
        .unwrap();
    request["targets"] = json!([id]);
    request
}

#[test]
fn mixed_modes_match_individual_previews_and_preserve_original_data_and_undo() {
    let (mut s, request) = batch();
    let original = s.clone();
    let preview = s.dispatch(PREVIEW, request.clone()).unwrap();
    assert_eq!(
        s.export_project().unwrap(),
        original.export_project().unwrap()
    );
    assert_eq!(history(&s), history(&original));
    let rows = preview["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    for (i, row) in rows.iter().enumerate() {
        let mut expected = s
            .dispatch("preview_template", single(&request["rows"][i]))
            .unwrap();
        let mut target = expected.as_object_mut().unwrap().remove("targets").unwrap()[0].clone();
        target
            .as_object_mut()
            .unwrap()
            .extend(expected.as_object().unwrap().clone());
        assert_eq!(row, &target);
    }
    assert_eq!(
        rows[0]["keyword_changes"],
        json!([{"key":"Run","after":"Run(2)"}])
    );
    assert_eq!(
        rows[1]["keyword_changes"],
        json!([{"key":"Run","after":null},{"key":"Site","after":"Site"}])
    );
    assert_eq!(rows[2]["keyword_changes"], json!([]));
    assert_eq!(
        rows[0]["gain_changes"],
        json!([{"channel":"FITC-A","before":1.0,"after":1.5}])
    );
    assert_eq!(rows[0]["label_mismatches"][0]["target_label"], "Other");
    assert_eq!(rows[1]["plot_count"], 1);
    assert_eq!(rows[1]["plots_after"], 2);
    let view = s.dispatch(APPLY, request.clone()).unwrap();
    assert_eq!(view["active_id"], json!(original.active_id));
    assert_eq!(s.edit_sequence, original.edit_sequence + 3);
    let mut sequential = original.clone();
    for row in request["rows"].as_array().unwrap() {
        sequential.dispatch("apply_template", single(row)).unwrap();
    }
    assert_eq!(
        s.export_project().unwrap(),
        sequential.export_project().unwrap()
    );
    let expected = s.export_project().unwrap();
    let mut restored = Session::default();
    restored.import_project(&expected).unwrap();
    assert_eq!(restored.export_project().unwrap(), expected);
    let mut ids = HashSet::new();
    for (after, before) in s.samples.iter().zip(&original.samples) {
        assert_eq!(after.original.columns, before.original.columns);
        assert_eq!(after.original.metadata, before.original.metadata);
        assert_eq!(after.compensation_state, before.compensation_state);
        assert_eq!(
            after.annotations.as_ref().unwrap().note,
            before.annotations.as_ref().unwrap().note
        );
        for id in after
            .plots
            .iter()
            .map(|p| &p.id)
            .chain(after.gates.iter().map(|g| &g.id))
        {
            assert!(ids.insert(id));
        }
    }
    assert_eq!(s.samples[1].post_gain, Some(vec![1., 1.5]));
    let fields = &s.samples[1].annotations.as_ref().unwrap().keywords;
    assert_eq!(fields["Run(2)"], "incoming-0");
    assert!(!fields.contains_key("Site"));
    assert_eq!(s.samples[3].annotations, original.samples[3].annotations);
    let applied = s.samples[1].clone();
    s.dispatch("select_sample", json!({"id":applied.id}))
        .unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.samples[1].plots, original.samples[1].plots);
    assert_eq!(s.samples[1].annotations, original.samples[1].annotations);
    assert_eq!(s.samples[1].post_gain, None);
    assert_eq!(s.samples[3].gates.len(), 2);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.samples[1].plots, applied.plots);
    assert_eq!(s.samples[1].annotations, applied.annotations);
    assert_eq!(s.samples[1].post_gain, applied.post_gain);
}

fn reject(s: &mut Session, request: &Value) {
    let before = (s.export_project().unwrap(), history(s));
    for command in [PREVIEW, APPLY] {
        assert!(s.dispatch(command, request.clone()).is_err(), "{command}");
        assert_eq!(before, (s.export_project().unwrap(), history(s)));
    }
}

#[test]
fn rejects_missing_duplicate_and_malformed_assignments_in_both_commands() {
    let (mut s, request) = batch();
    reject(&mut s, &json!({"rows":[]}));
    for (key, value) in [
        ("sample_id", request["rows"][0]["sample_id"].clone()),
        ("sample_id", json!("absent")),
        ("mode", json!("unrecognized")),
        ("keyword_names", json!(["Missing"])),
        ("keyword_names", json!(["Run", "Run"])),
        ("source_id", json!("other")),
        ("template", Value::Null),
    ] {
        let mut bad = request.clone();
        bad["rows"][2][key] = value;
        reject(&mut s, &bad);
    }
    for key in ["template", "mode", "sample_id"] {
        let mut bad = request.clone();
        bad["rows"][2].as_object_mut().unwrap().remove(key);
        reject(&mut s, &bad);
    }
    for (key, value) in [
        ("plots", json!([])),
        ("version", json!(900)),
        ("notes", json!("private")),
    ] {
        let mut bad = request.clone();
        bad["rows"][2]["template"][key] = value;
        reject(&mut s, &bad);
    }
}

#[test]
fn incompatible_last_tube_never_overwrites_earlier_analyses_or_their_histories() {
    let (mut base, mut request) = batch();
    base.dispatch("select_sample", json!({"id":base.samples[0].id}))
        .unwrap();
    base.dispatch("undo_edit", json!({})).unwrap();
    request["rows"][2]["keyword_names"] = json!(["Site"]);
    base.dispatch(PREVIEW, request.clone()).unwrap();
    for kind in [
        "channel", "gain", "keywords", "control", "spectrum", "locked",
    ] {
        let mut s = base.clone();
        let last = &mut s.samples[3];
        match kind {
            "channel" => last.original.channels[0].name = "Unknown".into(),
            "gain" => last.original.columns[0][0] = f32::MAX,
            "keywords" => {
                last.annotations.as_mut().unwrap().keywords =
                    (0..128).map(|i| (format!("K{i}"), "v".into())).collect()
            }
            "control" => last.compensation_control = true,
            "spectrum" => last.declared_spectral_channels = last.original.channels.clone(),
            _ => {
                for key in ["FLOWFORGE_NCF_SD", "FLOWFORGE_NCF_SC", "FLOWFORGE_INPUT"] {
                    last.original.metadata.insert(key.into(), "1".into());
                }
            }
        }
        reject(&mut s, &request);
        if kind == "channel" {
            s.dispatch("redo_edit", json!({})).unwrap();
            assert_eq!(s.samples[0].gates.len(), 2);
        }
    }
}
