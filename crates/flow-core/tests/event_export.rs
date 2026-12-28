use flow_core::{
    fcs::parse_fcs,
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};
fn setup() -> (Session, Value) {
    let mut s = Session::default();
    for k in [0., 200.] {
        s.add_dataset(Dataset {
            name: format!("sample{k}"),
            channels: ["A", "B"]
                .into_iter()
                .map(|name| Channel {
                    name: name.to_string(),
                    label: format!("CD{name}"),
                    range: 1024.,
                })
                .collect(),
            columns: vec![vec![k - 1., k + 1., k + 3.], vec![40., 50., 60.]],
            unavailable_channels: Default::default(),
            metadata: [
                ("$DATE".into(), "31-JAN-2020".into()),
                ("batch".into(), "one".into()),
            ]
            .into_iter()
            .collect(),
        })
        .unwrap();
        let p = s.active().unwrap().active_plot_id.clone().unwrap();
        s.dispatch("set_plot",json!({"plot_id":p,"settings":{"x":0,"y":1,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100},"axis_ranges":{"x":[-20.,800.],"y":[0.,500.]}})).unwrap();
        s.dispatch(
            "add_gate",
            json!({"plot_id":p,"shape":{"type":"range","min":0,"max":4},"name":"Positive"}),
        )
        .unwrap();
    }
    let req = json!({"sample_id":s.samples[0].id,"gate_id":s.samples[0].gates[0].id,"expected_count":2,"format":"fcs31","range":"default","aliases":false,"raw":false});
    (s, req)
}

#[test]
fn explicit_population_export_from_an_inactive_sample_preserves_every_row_and_original_session() {
    let (mut s, mut req) = setup();
    let before = s.export_project().unwrap();
    let fields = s
        .dispatch(
            "event_export_fields",
            json!({"sample_ids":[s.samples[0].id]}),
        )
        .unwrap();
    assert_eq!(fields[0]["date"], "31-JAN-2020");
    assert_eq!(fields[0]["keywords"], json!({"batch":"one"}));
    assert_ne!(req["sample_id"], s.active().unwrap().id);
    for v in ["fcs30", "fcs31"] {
        req["format"] = json!(v);
        for mode in ["default", "plots", "auto"] {
            req["range"] = json!(mode);
            req["aliases"] = json!(true);
            let bytes = s.export_event_selection(req.clone()).unwrap();
            assert_eq!(
                &bytes[..6],
                if v == "fcs30" { b"FCS3.0" } else { b"FCS3.1" }
            );
            let out = parse_fcs(&bytes, "out").unwrap();
            assert_eq!(out.columns, vec![vec![1., 3.], vec![50., 60.]]);
            assert_eq!(out.channels[0].name, "CDA");
            assert_eq!(out.channels[0].label, "A");
            if v == "fcs31" && mode == "plots" {
                assert_eq!(out.metadata["$P1D"], "Linear,-20,800");
            }
            if v == "fcs31" && mode == "auto" {
                assert_eq!(out.metadata["$P1D"], "Linear,0.98,3.02");
            }
            if v == "fcs30" {
                assert!(!out.metadata.contains_key("$P1D"))
            }
        }
    }
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn gains_follow_the_live_mask_and_never_modify_raw_columns() {
    let (s, mut r) = setup();
    let before = s.export_project().unwrap();
    r["gains"] = json!([3., 1.]);
    let f = parse_fcs(&s.export_event_selection(r.clone()).unwrap(), "gained").unwrap();
    assert_eq!(f.columns, vec![vec![3., 9.], vec![50., 60.]]);
    assert_eq!(f.metadata["FLOWFORGE_POST_GAIN"], "[3.0,1.0]");
    r["format"] = json!("csv");
    assert_eq!(
        s.export_event_selection(r.clone()).unwrap(),
        b"\"A*\",\"B\"\n3,50\n9,60\n"
    );
    r["raw"] = json!(true);
    assert!(s.export_event_selection(r.clone()).is_err());
    r["gains"] = Value::Null;
    assert_eq!(
        s.export_event_selection(r).unwrap(),
        b"\"A\",\"B\"\n1,50\n3,60\n"
    );
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn reject_wrong_scopes_duplicate_aliases_and_incompatible_metadata() {
    let (mut s, mut r) = setup();
    for (key, val) in [
        ("gate_id", Value::Null),
        ("gate_id", json!("unknown")),
        ("expected_count", json!(1)),
        ("sample_id", json!(s.samples[1].id)),
        ("format", json!("unknown")),
        ("gains", json!([2.])),
        ("gains", json!([1., 0.])),
    ] {
        let mut q = r.clone();
        q[key] = val;
        assert!(s.export_event_selection(q).is_err(), "{key}");
    }
    let mut q = r.clone();
    q.as_object_mut().unwrap().remove("gate_id");
    assert!(s.export_event_selection(q).is_err());
    r["aliases"] = json!(true);
    r["raw"] = json!(true);
    s.samples[0]
        .original
        .metadata
        .insert("$SPILLOVER".into(), "2,A,B,1,0,0,1".into());
    assert!(s.export_event_selection(r.clone()).is_err());
    s.samples[0].original.metadata.remove("$SPILLOVER");
    s.samples[0].original.channels[1].label = "CDA".into();
    assert!(s.export_event_selection(r.clone()).is_err());
    s.samples[0].original.channels[1].label = "标记".into();
    assert!(s.export_event_selection(r.clone()).is_ok());
    r["format"] = json!("fcs30");
    assert!(s.export_event_selection(r).is_err());
}

#[test]
fn working_fcs_fields_are_opt_in_separate_and_preserve_source_data() {
    let (mut s, mut req) = setup();
    let source = &mut s.samples[0].original.metadata;
    source.insert("BATCH(1)".into(), "prior".into());
    source.insert("$COM".into(), "instrument".into());
    source.insert("FLOWFORGE_SAMPLE_NOTE".into(), "prior note".into());
    req["raw"] = json!(true);
    let original = s.export_event_selection(req.clone()).unwrap();
    s.samples[0].annotations = Some(
        serde_json::from_value(json!({
            "note":"|中文 | $字段\n新行",
            "keywords":{"Batch":"|edited!|a", "Lot":" A01 ", "Empty":" ", "批次":"甲"}
        }))
        .unwrap(),
    );
    s.samples[1].annotations = Some(
        serde_json::from_value(json!({
            "note":"other", "keywords":{"Other":"secret"}
        }))
        .unwrap(),
    );
    assert_eq!(s.export_event_selection(req.clone()).unwrap(), original);
    req["include_keywords"] = json!(true);
    let words = parse_fcs(&s.export_event_selection(req.clone()).unwrap(), "result").unwrap();
    assert_eq!(words.columns, vec![vec![1., 3.], vec![50., 60.]]);
    assert_eq!(words.metadata["batch"], "one");
    assert_eq!(words.metadata["BATCH(1)"], "prior");
    assert_eq!(words.metadata["Batch(2)"], "|edited!|a");
    assert_eq!(words.metadata["Lot"], " A01 ");
    assert_eq!(words.metadata["批次"], "甲");
    assert!(!words.metadata.contains_key("Empty"));
    assert!(!words.metadata.contains_key("Other"));
    assert_eq!(words.metadata["$COM"], "instrument");
    assert!(!words.metadata.contains_key("FLOWFORGE_SAMPLE_NOTE(1)"));
    req["include_keywords"] = json!(false);
    req["include_note"] = json!(true);
    let note = parse_fcs(&s.export_event_selection(req.clone()).unwrap(), "result").unwrap();
    assert_eq!(note.metadata["$COM"], "instrument");
    assert_eq!(note.metadata["FLOWFORGE_SAMPLE_NOTE"], "prior note");
    assert_eq!(
        note.metadata["FLOWFORGE_SAMPLE_NOTE(1)"],
        "|中文 | $字段\n新行"
    );
    assert!(!note.metadata.contains_key("Lot"));
    assert_eq!(note.columns, words.columns);
    req["format"] = json!("fcs30");
    assert!(s.export_event_selection(req.clone()).is_err());
    req["format"] = json!("csv");
    assert!(s.export_event_selection(req).is_err());
    assert!(!s.samples[0].original.metadata.contains_key("Batch(2)"));
}

#[test]
fn working_aliases_cannot_inject_fcs_directives_or_override_gains() {
    let (mut s, mut req) = setup();
    s.samples[0].annotations = Some(
        serde_json::from_value(json!({
            "note":"Test", "keywords":{
                "ncUNmixed":"true","Spillover":"wrong","P1G":"90","tot":"1",
                "Date":"today","DfC1":"invalid","comp":"invalid","SPECTRALMATRIX":"invalid",
                "TIMESTEP":"0","CheckSum":"x","|key":"value|","Other":"a!|b"
            }
        }))
        .unwrap(),
    );
    req["gains"] = json!([2., 1.]);
    req["include_keywords"] = json!(true);
    req["include_note"] = json!(true);
    req["format"] = json!("fcs30");
    let out = parse_fcs(&s.export_event_selection(req.clone()).unwrap(), "result").unwrap();
    assert_eq!(out.metadata["FLOWFORGE_POST_GAIN"], "[2.0,1.0]");
    assert_eq!(out.metadata["FLOWFORGE_SAMPLE_NOTE"], "Test");
    assert_eq!(out.metadata["$TOT"], "2");
    assert_eq!(out.columns[0], vec![2., 6.]);
    assert_eq!(out.metadata["|key"], "value|");
    assert_eq!(out.metadata["Other"], "a!|b");
    for (k, v) in &s.samples[0].annotations.as_ref().unwrap().keywords {
        if k != "|key" && k != "Other" {
            assert!(!out.metadata.contains_key(k));
            assert_eq!(&out.metadata[&format!("USER_{k}")], v);
        }
    }
    s.samples[0]
        .annotations
        .as_mut()
        .unwrap()
        .keywords
        .insert("$SPILL".into(), "unsafe".into());
    assert!(s.export_event_selection(req).is_err());
}

#[test]
fn round_trip_cannot_invent_or_obscure_source_location_or_acquisition() {
    for recorded in [false, true] {
        let (mut session, mut request) = setup();
        let s = &mut session.samples[0];
        if recorded {
            s.original.metadata.insert("$PLATEID".into(), "P".into());
            s.original.metadata.insert("$WELLID".into(), "B2".into());
        }
        let fields = json!({"Plate":"User","PLATE_ID":"User","Plate ID":"User",
            "WELL":"B3","well_id":"B3","Well Id":"B3",
            "OPTICAL_CONFIGURATION":"test","ABSOLUTE_COUNT_MODE":"on",
            "SPECIMEN_NAME":"test","Specimen No.":"test","experiment_template":"test",
            "@BaselineOffset":"on","ACQSOFT":"test"});
        s.annotations = Some(serde_json::from_value(json!({"note":"","keywords":fields})).unwrap());
        request["include_keywords"] = json!(true);
        let out = parse_fcs(&session.export_event_selection(request).unwrap(), "result").unwrap();
        for (key, value) in fields.as_object().unwrap() {
            assert!(!out.metadata.contains_key(key));
            assert_eq!(
                out.metadata[&format!("USER_{key}")],
                value.as_str().unwrap()
            );
        }
        let result = Session::default().add_dataset(out).unwrap();
        assert_eq!(
            result["samples"][0]["location"],
            if recorded {
                json!({"plate":"P","well":"B2"})
            } else {
                Value::Null
            }
        );
    }
}

#[test]
fn statistical_keywords_are_explicit_complete_numeric_and_bound_to_the_requested_sample() {
    let (mut s, mut req) = setup();
    let original = s.export_event_selection(req.clone()).unwrap();
    let reference =
        json!({"uid":"f3ac0736-811f-4370-ba03-792758381265","table":"Counts","column":"events"});
    s.samples[0].annotations = Some(
        serde_json::from_value(json!({
            "note":"private", "keywords":{"#Group":"custom"},
            "statistics":{"Batch":reference, "WELL":reference}
        }))
        .unwrap(),
    );
    assert_eq!(original, s.export_event_selection(req.clone()).unwrap());
    for values in [
        json!({"Batch":"1"}),
        json!({"Batch":"1","WELL":"NaN"}),
        json!({"Batch":"2","notMine":"3"}),
        json!({"WELL":"0","Batch":"1e9999"}),
    ] {
        req["statistical_keywords"] = values;
        assert!(s.export_event_selection(req.clone()).is_err());
    }
    req["statistical_keywords"] = json!({"Batch":"1.1234567890123","WELL":"0"});
    let result = parse_fcs(&s.export_event_selection(req.clone()).unwrap(), "stat").unwrap();
    assert_eq!(result.metadata["batch"], "one");
    assert_eq!(result.metadata["Batch(1)"], "1.1234567890123");
    assert_eq!(result.metadata["USER_WELL"], "0");
    assert!(!result.metadata.contains_key("USER_#Group"));
    req["include_keywords"] = json!(true);
    let both = parse_fcs(&s.export_event_selection(req.clone()).unwrap(), "both").unwrap();
    assert_eq!(both.metadata["USER_#Group"], "custom");
    req["include_keywords"] = json!(false);
    req["format"] = json!("csv");
    assert!(s.export_event_selection(req).is_err());
}
