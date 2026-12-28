use flow_core::{
    model::{Channel, Dataset},
    plots::gate_masks,
    session::Session,
};
use serde_json::{json, Value};

fn axes() -> Value {
    json!({"x":0,"y":1,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100})
}

fn setup() -> (Session, String) {
    let mut s = Session::default();
    s.add_dataset(Dataset {
        name: "partition".into(),
        columns: vec![
            vec![-2., -1., 0., 1., 2., 0., 0., -400., 400.],
            vec![2., -1., 0., -1., 2., -1., 1., -400., 400.],
        ],
        channels: ["FL1-A", "FL2-A"]
            .into_iter()
            .map(|name| Channel {
                name: name.into(),
                label: String::new(),
                range: 262144.,
            })
            .collect(),
        unavailable_channels: Default::default(),
        metadata: Default::default(),
    })
    .unwrap();
    let p = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch(
        "set_plot",
        json!({"plot_id":p,"settings":axes(),"axis_ranges":{"x":[-1.,1.],"y":[-1.,1.]}}),
    )
    .unwrap();
    (s, p)
}

fn memberships(s: &Session, first: usize, n: usize) -> Vec<Vec<usize>> {
    let sample = s.active().unwrap();
    let masks = gate_masks(sample.data(), &sample.gates).unwrap();
    (0..sample.data().events())
        .map(|event| {
            (0..n)
                .filter(|i| masks[first + i].as_slice().unwrap()[event])
                .collect()
        })
        .collect()
}

#[test]
fn quadrant_is_one_edit_even_off_screen_and_on_exact_axes() {
    let (mut s, p) = setup();
    let history = s.edit_history.len();
    let result = s
        .dispatch(
            "add_partition",
            json!({"plot_id":p,"kind":"quadrant","point":[0,0]}),
        )
        .unwrap();
    assert_eq!(result["gates"].as_array().unwrap().len(), 4);
    assert_eq!(s.edit_history.len(), history + 1);
    let expected = vec![
        vec![0],
        vec![2],
        vec![1],
        vec![3],
        vec![1],
        vec![3],
        vec![1],
        vec![2],
        vec![1],
    ];
    assert_eq!(memberships(&s, 0, 4), expected);
    let old = s.export_project().unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert!(s.active().unwrap().gates.is_empty());
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), old);
    let mut restored = Session::default();
    restored.import_project(&old).unwrap();
    assert_eq!(memberships(&restored, 0, 4), expected);
    let mut transformed = axes();
    transformed["x_transform"] = json!({"type":"asinh","cofactor":1.5});
    transformed["y_transform"] = json!({"type":"asinh","cofactor":1.5});
    restored
        .dispatch("set_plot", json!({"plot_id":p,"settings":transformed}))
        .unwrap();
    assert_eq!(memberships(&restored, 0, 4), expected);
    restored
        .dispatch("set_plot", json!({"plot_id":p,"settings":axes()}))
        .unwrap();
    assert_eq!(memberships(&restored, 0, 4), expected);
}

#[test]
fn moving_a_renamed_gate_moves_only_its_own_group_and_undo_restores_it() {
    let (mut s, p) = setup();
    for _ in 0..2 {
        s.dispatch(
            "add_partition",
            json!({"plot_id":p,"kind":"quadrant","point":[0,0]}),
        )
        .unwrap();
    }
    let before = memberships(&s, 0, 4);
    let id = s.active().unwrap().gates[1].id.clone();
    s.dispatch("set_gate", json!({"id":id,"name":"positive"}))
        .unwrap();
    let mut shape = s.view().unwrap()["gates"][1]["shape"].clone();
    shape["x_min"] = json!(1.);
    shape["y_min"] = json!(-1.);
    let history = s.edit_history.len();
    s.dispatch("set_gate", json!({"id":id,"shape":shape}))
        .unwrap();
    assert_eq!(
        memberships(&s, 0, 4),
        vec![
            vec![0],
            vec![0],
            vec![0],
            vec![1],
            vec![1],
            vec![0],
            vec![0],
            vec![2],
            vec![1]
        ]
    );
    assert_eq!(memberships(&s, 4, 4), before);
    assert_eq!(s.edit_history.len(), history + 1);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(memberships(&s, 0, 4), before);
    let old = s.export_project().unwrap();
    shape["y_max"] = json!(2.);
    assert!(s
        .dispatch("set_gate", json!({"id":id,"shape":shape}))
        .is_err());
    assert_eq!(s.export_project().unwrap(), old);
}

#[test]
fn bi_range_splits_only_its_parent_and_rejection_has_no_effect() {
    let (mut s, p) = setup();
    let view = s
        .dispatch(
            "add_gate",
            json!({"plot_id":p,"name":"Parent","shape":{"type":"range","min":-1.,"max":1.}}),
        )
        .unwrap();
    let parent = &view["gates"][0]["id"];
    let view = s
        .dispatch(
            "create_plot",
            json!({"kind":"histogram","population_gate_id":parent,"settings":axes()}),
        )
        .unwrap();
    let id = &view["active_plot_id"];
    let snapshot = s.export_project().unwrap();
    let history = s.edit_history.len();
    for (kind, edge) in [("quadrant", 0.), ("bi-range", f64::MAX), ("invalid", 0.)] {
        assert!(s
            .dispatch(
                "add_partition",
                json!({"plot_id":id,"kind":kind,"point":[edge,0]})
            )
            .is_err());
        assert_eq!(s.export_project().unwrap(), snapshot);
        assert_eq!(s.edit_history.len(), history);
    }
    let view = s
        .dispatch(
            "add_partition",
            json!({"plot_id":id,"kind":"bi-range","point":[0,0]}),
        )
        .unwrap();
    assert_eq!(
        memberships(&s, 1, 2),
        vec![
            vec![],
            vec![0],
            vec![1],
            vec![1],
            vec![],
            vec![1],
            vec![1],
            vec![],
            vec![]
        ]
    );
    assert_eq!(s.edit_history.len(), history + 1);
    let mut shape = view["gates"][2]["shape"].clone();
    shape["min"] = json!(1.);
    s.dispatch(
        "set_gate",
        json!({"id":view["gates"][2]["id"],"shape":shape}),
    )
    .unwrap();
    assert_eq!(
        memberships(&s, 1, 2),
        vec![
            vec![],
            vec![0],
            vec![0],
            vec![1],
            vec![],
            vec![0],
            vec![0],
            vec![],
            vec![]
        ]
    );
    s.dispatch("undo_edit", json!({})).unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.active().unwrap().gates.len(), 1);
}

fn tilt(s: &mut Session, p: &str) -> (String, Value) {
    s.dispatch(
        "add_partition",
        json!({"plot_id":p,"kind":"quadrant","point":[0,0]}),
    )
    .unwrap();
    let id = s.active().unwrap().gates[2].id.clone();
    let shape = json!({"type":"quadrant","center":[0.,0.],"rays":[[1.,2.],[0.,1.],[-1.,-1.],[0.,-1.]],"part":2});
    s.dispatch("set_gate", json!({"id":id,"shape":shape}))
        .unwrap();
    (id, shape)
}

fn cd_request(s: &Session, quadrant: bool) -> Value {
    let sample = s.active().unwrap();
    let n = if quadrant { 4 } else { 2 };
    json!({"id":sample.gates[n-1].id, "partition":{
        "sample_id":sample.id,
        "plot_id":sample.active_plot_id,
        "channels":if quadrant { vec![0,1] } else { vec![0] },
        "markers":if quadrant { vec!["CD3","CD8a"] } else { vec!["CD3"] },
        "previous":sample.gates[..n].iter().map(|g|&g.name).collect::<Vec<_>>()
    }})
}

#[test]
fn cd_markers_rename_exactly_one_partition_in_a_single_edit() {
    for kind in ["quadrant", "tilted", "bi-range"] {
        let (mut s, p) = setup();
        let quadrant = kind != "bi-range";
        let expected = if quadrant {
            vec!["CD3− CD8a+", "CD3+ CD8a+", "CD3− CD8a−", "CD3+ CD8a−"]
        } else {
            vec!["CD3−", "CD3+"]
        };
        let n = expected.len();
        let split =
            json!({"plot_id":p,"kind":if quadrant {"quadrant"} else {"bi-range"},"point":[0,0]});
        if kind == "tilted" {
            tilt(&mut s, &p);
        } else {
            s.dispatch("add_partition", split.clone()).unwrap();
        }
        s.dispatch("add_partition", split).unwrap();
        let id = &s.active().unwrap().gates[0].id;
        s.dispatch("set_gate", json!({"id":id,"name":"My original gate"}))
            .unwrap();
        let before = s.export_project().unwrap();
        let events = memberships(&s, 0, n);
        let unrelated = s.active().unwrap().gates[n..].to_vec();
        let history = s.edit_history.len();
        let req = cd_request(&s, quadrant);
        s.dispatch("set_gate", req.clone()).unwrap();
        assert_eq!(
            s.active().unwrap().gates[..n]
                .iter()
                .map(|g| g.name.as_str())
                .collect::<Vec<_>>(),
            expected
        );
        assert_eq!(s.active().unwrap().gates[n..], unrelated);
        assert_eq!(events, memberships(&s, 0, n));
        let after = s.export_project().unwrap();
        assert!(s.dispatch("set_gate", req).is_err(), "stale replay");
        assert!(
            s.dispatch("set_gate", cd_request(&s, quadrant)).is_err(),
            "no-op"
        );
        assert_eq!(s.edit_history.len(), history + 1);
        s.dispatch("undo_edit", json!({})).unwrap();
        assert_eq!(s.export_project().unwrap(), before);
        s.dispatch("redo_edit", json!({})).unwrap();
        assert_eq!(s.export_project().unwrap(), after);
        let mut reopened = Session::default();
        reopened.import_project(&after).unwrap();
        assert_eq!(reopened.active().unwrap().gates, s.active().unwrap().gates);
    }
}

#[test]
fn cd_marker_conflicts_stale_and_invalid_requests_preserve_the_entire_group() {
    let (mut s, p) = setup();
    s.dispatch(
        "add_partition",
        json!({"plot_id":p,"kind":"quadrant","point":[0,0]}),
    )
    .unwrap();
    let request = cd_request(&s, true);
    let reject = |s: &mut Session, request| {
        let before = s.export_project().unwrap();
        let history = s.edit_history.len();
        let error = s.dispatch("set_gate", request).unwrap_err();
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(s.edit_history.len(), history);
        error
    };
    for (key, value) in [
        ("channels", json!([1, 0])),
        ("plot_id", json!("other")),
        ("sample_id", json!("other")),
        ("previous", json!(["old", "names"])),
        ("markers", json!(["CD3"])),
        ("markers", json!(["CD3", "CD"])),
        ("markers", json!(["CD3", "CD4\n"])),
        ("markers", json!(["CD3", "other"])),
        ("unknown", json!(1)),
    ] {
        let mut bad = request.clone();
        bad["partition"][key] = value;
        reject(&mut s, bad);
    }
    let mut mixed = request.clone();
    mixed["name"] = json!("individual rename");
    reject(&mut s, mixed);
    s.dispatch(
        "add_gate",
        json!({"plot_id":p,"name":"cd3+ CD8a-","shape":{"type":"range","min":-1.,"max":1.}}),
    )
    .unwrap();
    assert!(reject(&mut s, request.clone()).contains("matching CD name"));
    s.dispatch("undo_edit", json!({})).unwrap();
    let first = s.active().unwrap().gates[0].id.clone();
    s.dispatch("set_gate", json!({"id":first,"name":"recent edit"}))
        .unwrap();
    assert!(reject(&mut s, request).contains("changed"));
    let partial = cd_request(&s, true);
    s.dispatch("delete_gate", json!({"id":first})).unwrap();
    assert!(reject(&mut s, partial).contains("changed"));
}

#[test]
fn tilted_quadrant_preserves_half_open_ties_outside_viewport_and_roundtrips() {
    let (mut s, p) = setup();
    let (id, mut shape) = tilt(&mut s, &p);
    let expected = vec![
        vec![0],
        vec![0],
        vec![1],
        vec![3],
        vec![3],
        vec![3],
        vec![1],
        vec![0],
        vec![3],
    ];
    assert_eq!(memberships(&s, 0, 4), expected);
    let saved = s.export_project().unwrap();
    let mut json: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(json["version"], 73);
    let mut restored = Session::default();
    restored.import_project(&saved).unwrap();
    assert_eq!(memberships(&restored, 0, 4), expected);
    json["version"] = json!(72);
    assert!(restored.import_project(&json.to_string()).is_err());
    json["version"] = json!(73);
    json["session"]["samples"][0]["gates"][0]["shape"]["center"][0] = json!(0.2);
    assert!(restored.import_project(&json.to_string()).is_err());
    assert_eq!(restored.export_project().unwrap(), saved);
    s.dispatch("undo_edit", json!({})).unwrap();
    let straight = memberships(&s, 0, 4);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), saved);
    s.dispatch(
        "set_plot",
        json!({"plot_id":p,"settings":axes(),"axis_ranges":{"x":[-0.5,0.5],"y":[-10.,10.]}}),
    )
    .unwrap();
    assert_eq!(memberships(&s, 0, 4), expected);
    let mut a = axes();
    a["x_transform"] = json!({"type":"asinh","cofactor":1.5});
    s.dispatch("set_plot", json!({"plot_id":p,"settings":a}))
        .unwrap();
    let view = s.view().unwrap();
    assert_ne!(view["gates"][0]["shape"]["rays"][0][0], 1.);
    assert_eq!(view["gates"][0]["shape"]["rays"][0][1], 2.);
    assert!(memberships(&s, 0, 4).iter().all(|v| v.len() == 1));
    s.dispatch("undo_edit", json!({})).unwrap();
    shape["rays"] = json!([[1., 0.], [0., 1.], [-1., 0.], [0., -1.]]);
    s.dispatch("set_gate", json!({"id":id,"shape":shape}))
        .unwrap();
    assert_eq!(memberships(&s, 0, 4), straight);
    assert_eq!(s.view().unwrap()["gates"][0]["shape"]["type"], "rectangle");
    assert!(!s.export_project().unwrap().contains("\"version\":73"));
}

#[test]
fn tilted_quadrant_rejects_inverted_detached_and_degenerate_edits_atomically() {
    let (mut s, p) = setup();
    let (id, shape) = tilt(&mut s, &p);
    let before = s.export_project().unwrap();
    for ray in [json!([0, 0]), json!([0, 2]), json!([-1, 0]), json!([0, -2])] {
        let mut bad = shape.clone();
        bad["rays"][0] = ray;
        assert!(s
            .dispatch("set_gate", json!({"id":id,"shape":bad}))
            .is_err());
    }
    assert!(s
        .dispatch(
            "add_gate",
            json!({"name":"invalid","plot_id":p,"shape":shape})
        )
        .is_err());
    let mut wrong = shape.clone();
    wrong["part"] = json!(1);
    assert!(s
        .dispatch("set_gate", json!({"id":id,"shape":wrong}))
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    for (ray, expected) in [1, 1, 0, 3].iter().enumerate() {
        let r = &shape["rays"][ray];
        let (x, y) = (r[0].as_f64().unwrap(), r[1].as_f64().unwrap());
        for (i, g) in s.active().unwrap().gates.iter().enumerate() {
            assert_eq!(g.geometry().unwrap().shape.contains(x, y), *expected == i);
        }
    }
}

#[test]
fn tilted_quadrant_template_keeps_independent_linked_groups() {
    let (mut s, p) = setup();
    let (_, mut shape) = tilt(&mut s, &p);
    let sample = s.active().unwrap().id.clone();
    let t = s
        .dispatch("export_template", json!({"sample_id":sample}))
        .unwrap();
    s.dispatch(
        "apply_template",
        json!({"targets":[sample],"mode":"append","template":t}),
    )
    .unwrap();
    let first = memberships(&s, 0, 4);
    assert_eq!(memberships(&s, 4, 4), first);
    let id = s.active().unwrap().gates[6].id.clone();
    shape["center"] = json!([1., 1.]);
    s.dispatch("set_gate", json!({"id":id,"shape":shape}))
        .unwrap();
    assert_eq!(memberships(&s, 0, 4), first);
    assert_ne!(memberships(&s, 4, 4), first);
    assert!(memberships(&s, 4, 4).iter().all(|v| v.len() == 1));
}

#[test]
fn copy_linked_tilt_creates_four_matching_peers_as_one_edit() {
    let (mut s, p) = setup();
    let (_, tilted) = tilt(&mut s, &p);
    let saved = s.export_project().unwrap();
    let split = json!({
        "plot_id":p,"kind":"quadrant","point":tilted["center"],"rays":tilted["rays"]
    });
    s.dispatch("add_partition", split).unwrap();
    assert_eq!(s.active().unwrap().gates.len(), 8);
    assert_eq!(memberships(&s, 0, 4), memberships(&s, 4, 4));
    let copied = s.export_project().unwrap();
    let project: Value = serde_json::from_str(&copied).unwrap();
    let gates = &project["session"]["samples"][0]["gates"];
    for i in 0..4 {
        assert_eq!(gates[i]["shape"], gates[i + 4]["shape"]);
        assert_ne!(gates[i]["id"], gates[i + 4]["id"]);
        assert_ne!(gates[i]["name"], gates[i + 4]["name"]);
    }
    s.dispatch("undo_edit", json!({})).unwrap();
    // IDs are never recycled, including when a newly created group is undone.
    let mut before: Value = serde_json::from_str(&saved).unwrap();
    before["session"]["next_id"] = project["session"]["next_id"].clone();
    let undone: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(undone, before);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), copied);
}

#[test]
fn invalid_partition_copy_is_atomic() {
    let (mut s, p) = setup();
    let saved = s.export_project().unwrap();
    for (kind, rays) in [
        ("bi-range", json!([[1, 0], [0, 1], [-1, 0], [0, -1]])),
        ("quadrant", json!([[1, 0], [1, 0], [-1, 0], [0, -1]])),
        ("quadrant", json!([[1, 0], [0, 0], [-1, 0], [0, -1]])),
        ("quadrant", json!([[1, 0], [0, 1], [-1, 0]])),
    ] {
        let split = json!({"plot_id":p,"kind":kind,"point":[0,0],"rays":rays});
        assert!(s.dispatch("add_partition", split).is_err());
        assert_eq!(s.export_project().unwrap(), saved);
    }
}
#[test]
fn named_group_rejects_conflicts_before_creating_any_members() {
    let (mut s, p) = setup();
    s.dispatch(
        "add_gate",
        json!({"plot_id":p,"name":"used","shape":{"type":"range","min":-1.,"max":1.}}),
    )
    .unwrap();
    let history = s.edit_history.len();
    let old = s.export_project().unwrap();
    for names in [
        Value::Null,
        json!([]),
        json!(["low"]),
        json!(["a", "a"]),
        json!(["a", "used"]),
        json!(["low", ""]),
        json!(["low", " high"]),
        json!(["low", "中".repeat(1400)]),
        json!(["low", "high", "overflow"]),
    ] {
        assert!(s
            .dispatch(
                "add_partition",
                json!({"plot_id":p,"kind":"bi-range","point":[0.,0.],"names":names})
            )
            .is_err());
        assert_eq!(s.edit_history.len(), history);
        assert_eq!(s.export_project().unwrap(), old);
    }
}

#[test]
fn pasted_names_and_split_round_trip_as_one_edit() {
    let (mut s, p) = setup();
    let before = s.export_project().unwrap();
    let history = s.edit_history.len();
    let view=s.dispatch("add_partition",json!({"plot_id":p,"kind":"bi-range","point":[0.,0.],"names":["左","Right (inclusive)"]})).unwrap();
    assert_eq!(view["gates"][0]["name"], "左");
    assert_eq!(view["gates"][1]["name"], "Right (inclusive)");
    assert_eq!(s.edit_history.len(), history + 1);
    let m = memberships(&s, 0, 2);
    assert!(m.iter().all(|v| v.len() == 1));
    assert_eq!(m[2], vec![1]);
    let after = s.export_project().unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    // Allocated IDs stay reserved across undo.
    let mut expected: Value = serde_json::from_str(&before).unwrap();
    let undone: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    expected["session"]["next_id"] =
        serde_json::from_str::<Value>(&after).unwrap()["session"]["next_id"].clone();
    assert_eq!(undone, expected);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
    let mut restored = Session::default();
    restored.import_project(&after).unwrap();
    assert_eq!(memberships(&restored, 0, 2), m);
    assert_eq!(restored.active().unwrap().gates[0].name, "左");
}

#[test]
fn replace_from_nonfirst_region_keeps_dependents_and_undo_restores_tilt() {
    let (mut s, p) = setup();
    let names = ["Northwest", "东上", "Left bottom", "Fourth"];
    let v = s
        .dispatch(
            "add_partition",
            json!({"plot_id":p,"kind":"quadrant","point":[-1.,0.],
        "rays":[[1.,0.3],[-0.1,1.],[-1.,0.],[0.,-1.]],"names":names}),
        )
        .unwrap();
    let parent = &v["gates"][1]["id"];
    let out = s
        .dispatch(
            "create_plot",
            json!({"kind":"scatter","population_gate_id":parent,"settings":axes()}),
        )
        .unwrap();
    let child = &out["active_plot_id"];
    s.dispatch(
        "add_gate",
        json!({"plot_id":child,"name":"Nested","shape":{"type":"range","min":-1.,"max":1.}}),
    )
    .unwrap();
    let before = s.export_project().unwrap();
    let after = s
        .dispatch(
            "set_gate",
            json!({"id":v["gates"][3]["id"],"shape":{"type":"quadrant","part":3,
        "center":[0.,0.],"rays":[[1.,0.1],[0.,1.],[-1.,-0.2],[0.,-1.]]}}),
        )
        .unwrap();
    assert_eq!(&after["gates"][4]["parent_id"], parent);
    for (i, name) in names.iter().enumerate() {
        assert_eq!(after["gates"][i]["name"], *name);
        assert_eq!(after["gates"][i]["id"], v["gates"][i]["id"]);
        assert_eq!(after["gates"][i]["shape"]["center"], json!([0., 0.]));
    }
    let m = memberships(&s, 0, 4);
    assert!(m.iter().all(|v| v.len() == 1));
    assert_eq!(m[2], vec![1]);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
}
