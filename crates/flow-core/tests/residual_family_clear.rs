//! Family Clear commits source columns, including latent receiver rows, without
//! changing reference spectra. Numerical checks use explicit algebraic oracles.
use flow_core::{
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};
fn channel(n: &str) -> Channel {
    Channel {
        name: n.into(),
        label: n.into(),
        range: 10000.,
    }
}
fn data(name: &str) -> Dataset {
    Dataset {
        name: name.into(),
        channels: ["D0-H", "D0-A", "D1-H", "D1-A"].map(channel).to_vec(),
        columns: vec![
            vec![30., -15., -0.0],
            vec![40., -12., 0.],
            vec![20., 6., 0.],
            vec![10., 15., -0.0],
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, c: &str, p: Value) -> Value {
    s.dispatch(c, p).unwrap_or_else(|e| panic!("{c}: {e}"))
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|x| x.id == id).unwrap()
}
fn model(s: &Session, id: &str) -> Value {
    serde_json::to_value(sample(s, id).compensation_state.as_ref().unwrap()).unwrap()
}
fn palette(s: &Session, id: &str) -> Value {
    serde_json::to_value(sample(s, id).compensation_palette.as_ref().unwrap()).unwrap()
}
fn bits(s: &Session, id: &str) -> Vec<Vec<u32>> {
    sample(s, id)
        .original
        .columns
        .iter()
        .map(|c| c.iter().map(|v| v.to_bits()).collect())
        .collect()
}
fn reopen(s: &Session) -> Session {
    let mut n = Session::default();
    n.import_project(&s.export_project().unwrap()).unwrap();
    n
}
fn selected(s: &mut Session, id: &str) {
    call(s, "select_sample", json!({"id":id}));
}
fn eligible(s: &Session, id: &str) -> Vec<String> {
    let v = s.view().unwrap();
    let x = v["samples"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == id)
        .unwrap();
    serde_json::from_value(x["residual_edit_sources"].clone()).unwrap()
}
fn cleared_active(s: &Session, id: &str, names: &[&str]) -> Value {
    let m = model(s, id);
    let ns = m["source_channels"].as_array().unwrap();
    let mut r = m["residual_matrix"].clone();
    if r.is_null() {
        r = json!((0..ns.len())
            .map(|i| (0..ns.len())
                .map(|j| if i == j { 1. } else { 0. })
                .collect::<Vec<_>>())
            .collect::<Vec<_>>());
    }
    for j in 0..ns.len() {
        if names.iter().any(|n| ns[j]["name"] == *n) {
            for i in 0..ns.len() {
                r[i][j] = json!(if i == j { 1. } else { 0. });
            }
        }
    }
    r
}
fn clear(s: &mut Session, id: &str, names: &[&str]) {
    let r = cleared_active(s, id, names);
    call(
        s,
        "apply_residual_edit",
        json!({"sample_id":id,"clear_sources":names,"residual_matrix":r}),
    );
}
fn close(a: f32, b: f64) {
    assert!((a as f64 - b).abs() < 3e-5, "actual {a}, expected {b}");
}
fn unchanged_reference(before: &Value, after: &Value) {
    let mut a = before.clone();
    let mut b = after.clone();
    a.as_object_mut().unwrap().remove("residual_matrix");
    b.as_object_mut().unwrap().remove("residual_matrix");
    assert_eq!(a, b);
}
fn paired_model() -> Value {
    json!({"channels":[0,1,2,3],"matrix":[[1.,0.,0.2,0.],[0.,1.,0.,0.1],[0.3,0.,1.,0.],[0.,0.4,0.,1.]],"method":"wls","weights":[1.,2.,3.,4.],"source_channels":[channel("A-H"),channel("A-A"),channel("B-H"),channel("B-A")],"spectral_bases":[{"basis":"height","detector_indices":[0,2],"source_indices":[0,2]},{"basis":"area","detector_indices":[1,3],"source_indices":[1,3]}],"residual_matrix":[[1.,0.,-0.12,0.],[0.,1.,0.,0.17],[0.23,0.,1.,0.],[0.,-0.19,0.,1.]]})
}
#[test]
fn paired_clear_keeps_other_family_and_recomputes_from_unmixed_stage_with_history() {
    let mut s = Session::default();
    s.add_dataset(data("paired")).unwrap();
    let id = s.active_id.clone().unwrap();
    call(&mut s, "compensate", paired_model());
    let before = model(&s, &id);
    let raw = bits(&s, &id);
    assert_eq!(eligible(&s, &id), vec!["A-H", "A-A", "B-H", "B-A"]);
    clear(&mut s, &id, &["A-H", "B-H"]);
    let after = model(&s, &id);
    unchanged_reference(&before, &after);
    assert_eq!(
        after["residual_matrix"],
        json!([
            [1., 0., 0., 0.],
            [0., 1., 0., 0.17],
            [0., 0., 1., 0.],
            [0., -0.19, 0., 1.]
        ])
    );
    for (e, [h0, a0, h1, a1]) in [[30., 40., 20., 10.], [-15., -12., 6., 15.]]
        .into_iter()
        .enumerate()
    {
        let h = [
            ((h0 - 0.2 * h1) / 0.94) as f32,
            ((h1 - 0.3 * h0) / 0.94) as f32,
        ];
        let a = [
            ((a0 - 0.1 * a1) / 0.96) as f32,
            ((a1 - 0.4 * a0) / 0.96) as f32,
        ];
        let out = sample(&s, &id).data();
        close(out.columns[4][e], h[0] as f64);
        close(out.columns[6][e], h[1] as f64);
        close(
            out.columns[5][e],
            (a[0] as f64 - 0.17 * a[1] as f64) / (1. + 0.17 * 0.19),
        );
        close(
            out.columns[7][e],
            (a[1] as f64 + 0.19 * a[0] as f64) / (1. + 0.17 * 0.19),
        );
    }
    assert_eq!(bits(&s, &id), raw);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(model(&s, &id), before);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(model(&s, &id), after);
    let r = reopen(&s);
    assert_eq!(model(&r, &id), after);
    assert_eq!(
        sample(&r, &id).data().columns,
        sample(&s, &id).data().columns
    );
    assert_eq!(bits(&r, &id), raw);
}

fn frozen() -> (Session, String, String) {
    let mut s = Session::default();
    s.add_dataset(data("donor")).unwrap();
    let donor = s.active_id.clone().unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3],"matrix":[[1.,0.1],[0.2,1.],[0.,0.],[0.,0.]],"method":"wls","weights":[1.,2.,3.,4.],"source_channels":[channel("A"),channel("B")],"residual_matrix":[[1.,0.11],[0.19,1.]]}),
    );
    let libraries=[("cells","Cells","AF-cells",vec![0.,0.,1.,0.]),("beads","Beads","AF-beads",vec![0.,0.,0.,1.])].map(|(id,title,n,v)|json!({"setup_id":id,"entry":{"id":id,"revision":1,"title":title,"role":"unstained","material":id,"detectors":["D0-H","D0-A","D1-H","D1-A"],"spectra":[{"source":channel(n),"values":v,"normalization":"peak"}],"background":[0.,0.,0.,0.]}}));
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"residual_sparse_publication":false,"name":"Frozen Clear","detectors":["D0-H","D0-A","D1-H","D1-A"],"sources":[{"source_name":"A","donor_id":donor,"role":"dye"},{"source_name":"B","donor_id":donor,"role":"dye"},{"source_name":"AF-cells","selection":{"kind":"library","setup_id":"cells"},"role":"af","unstained_owner":{"kind":"library","setup_id":"cells"}},{"source_name":"AF-beads","selection":{"kind":"library","setup_id":"beads"},"role":"af","unstained_owner":{"kind":"library","setup_id":"beads"}}],"members":[{"sample_id":donor,"own_sources":["A","B"],"background_policy":"explicit","active_unstained_owner":{"kind":"library","setup_id":"cells"}}],"solver":{"method":"wls","weights":[1.,2.,3.,4.]},"local_library":libraries}),
    );
    s.add_dataset(data("copied")).unwrap();
    let target = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":donor,"target_ids":[target],"mode":"copy","scope":"all"}),
    );
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let t = project["session"]["samples"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|x| x["id"] == target)
        .unwrap();
    let full = json!([
        [1., 0.11, 0.03, 0.04],
        [0.19, 1., 0.05, 0.06],
        [0.07, 0.08, 1., 0.09],
        [0.12, 0.13, 0.14, 1.]
    ]);
    t["compensation_palette"]["frozen"]["residual_matrix"] = full.clone();
    t["compensation_state"]["residual_matrix"] =
        json!([[1., 0.11, 0.03], [0.19, 1., 0.05], [0.07, 0.08, 1.]]);
    let mut rebuilt = Session::default();
    rebuilt.import_project(&project.to_string()).unwrap();
    (rebuilt, target, donor)
}
fn selection(s: &mut Session, id: &str, owner: Option<&str>, disabled: &[&str]) {
    call(
        s,
        "apply_copied_references",
        json!({"sample_id":id,"active_owner":owner,"disabled_sources":disabled,"selections":[]}),
    );
}
fn latent(p: &Value, row: usize, col: usize) -> f64 {
    p["frozen"]["residual_matrix"][row][col].as_f64().unwrap()
}
fn same_palette_metadata(a: &Value, b: &Value) {
    let mut a = a.clone();
    let mut b = b.clone();
    a["frozen"]
        .as_object_mut()
        .unwrap()
        .remove("residual_matrix");
    b["frozen"]
        .as_object_mut()
        .unwrap()
        .remove("residual_matrix");
    assert_eq!(a, b);
}
#[test]
fn frozen_disabled_available_source_clears_all_receivers_and_preserves_inactive_owner_column() {
    let (mut s, id, donor) = frozen();
    selection(&mut s, &id, Some("Cells"), &["B"]);
    let p = palette(&s, &id);
    let donor_before = serde_json::to_value(sample(&s, &donor)).unwrap();
    let raw = bits(&s, &id);
    assert_eq!(eligible(&s, &id), vec!["A", "B", "AF-cells"]);
    clear(&mut s, &id, &["B"]);
    let after = palette(&s, &id);
    same_palette_metadata(&p, &after);
    for row in 0..4 {
        for col in 0..4 {
            assert_eq!(
                latent(&after, row, col),
                if col == 1 {
                    if row == col {
                        1.
                    } else {
                        0.
                    }
                } else {
                    latent(&p, row, col)
                }
            );
        }
    }
    assert_eq!(
        serde_json::to_value(sample(&s, &donor)).unwrap(),
        donor_before
    );
    assert_eq!(bits(&s, &id), raw);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(palette(&s, &id), p);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(palette(&s, &id), after);
    s = reopen(&s);
    selection(&mut s, &id, Some("Beads"), &[]);
    let m = model(&s, &id);
    assert_eq!(
        m["residual_matrix"],
        json!([[1., 0., 0.04], [0.19, 1., 0.06], [0.12, 0., 1.]])
    );
    assert_eq!(bits(&s, &id), raw);
}
#[test]
fn clear_then_manual_edit_overlays_active_matrix_and_keeps_hidden_rows_cleared() {
    let (mut s, id, _) = frozen();
    let p = palette(&s, &id);
    let mut r = cleared_active(&s, &id, &["A"]);
    r[1][0] = json!(-0.24);
    call(
        &mut s,
        "apply_residual_edit",
        json!({"sample_id":id,"clear_sources":["A"],"residual_matrix":r}),
    );
    let after = palette(&s, &id);
    assert_eq!(latent(&after, 1, 0), -0.24);
    assert_eq!(latent(&after, 2, 0), 0.);
    assert_eq!(latent(&after, 3, 0), 0.);
    for row in 0..4 {
        for col in 1..4 {
            assert_eq!(latent(&after, row, col), latent(&p, row, col));
        }
    }
    same_palette_metadata(&p, &after);
    // Independent three-source inverse: after clearing A then editing B<-A,
    // R=[[1,.11,.03],[-.24,1,.05],[0,.08,1]]. The reference solve is a
    // separate two-detector dye block plus an orthogonal AF detector.
    let r = [[1., 0.11, 0.03], [-0.24, 1., 0.05], [0., 0.08, 1.]];
    let det = |a: [[f64; 3]; 3]| {
        a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1])
            - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0])
            + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0])
    };
    for (event, y) in [[30., 40., 20.], [-15., -12., 6.]].into_iter().enumerate() {
        let u = [
            ((y[0] - 0.1 * y[1]) / 0.98) as f32 as f64,
            ((y[1] - 0.2 * y[0]) / 0.98) as f32 as f64,
            y[2],
        ];
        for col in 0..3 {
            let mut replaced = r;
            for row in 0..3 {
                replaced[row][col] = u[row];
            }
            close(
                sample(&s, &id).data().columns[4 + col][event],
                det(replaced) / det(r),
            );
        }
    }
}
#[test]
fn selected_unavailable_or_empty_frozen_source_is_not_clearable_even_if_disabled() {
    for unavailable in [false, true] {
        let (mut s, id, _) = frozen();
        selection(&mut s, &id, Some("Cells"), &["B"]);
        let mut p: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
        let t = p["session"]["samples"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|x| x["id"] == id)
            .unwrap();
        let f = &mut t["compensation_palette"]["frozen"];
        let choice = f["selected"]["B"].clone();
        let source = f["sources"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|x| x["name"] == "B")
            .unwrap();
        let option = source["options"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|x| x["id"] == choice)
            .unwrap();
        for key in ["source", "values", "normalization_index"] {
            option[key] = Value::Null;
        }
        option["unavailable_reason"] = if unavailable {
            json!("Missing detector calibration")
        } else {
            Value::Null
        };
        s = Session::default();
        s.import_project(&p.to_string()).unwrap();
        assert_eq!(eligible(&s, &id), vec!["A", "AF-cells"]);
        let before = s.export_project().unwrap();
        let r = cleared_active(&s, &id, &[]);
        assert!(s
            .dispatch(
                "apply_residual_edit",
                json!({"sample_id":id,"clear_sources":["B"],"residual_matrix":r})
            )
            .is_err());
        assert_eq!(s.export_project().unwrap(), before);
        clear(&mut s, &id, &["A"]);
        assert_eq!(latent(&palette(&s, &id), 3, 1), 0.13);
    }
}
#[test]
fn all_disabled_outputs_still_clear_available_latent_sources() {
    let (mut s, id, _) = frozen();
    selection(&mut s, &id, Some("Cells"), &["A", "B", "AF-cells"]);
    assert_eq!(model(&s, &id)["source_channels"], json!([]));
    assert_eq!(eligible(&s, &id), vec!["A", "B", "AF-cells"]);
    let p = palette(&s, &id);
    clear(&mut s, &id, &["A", "B", "AF-cells"]);
    let after = palette(&s, &id);
    for row in 0..4 {
        for col in 0..4 {
            assert_eq!(
                latent(&after, row, col),
                if col < 3 {
                    if row == col {
                        1.
                    } else {
                        0.
                    }
                } else {
                    latent(&p, row, col)
                }
            );
        }
    }
    selection(&mut s, &id, Some("Cells"), &[]);
    assert_eq!(
        model(&s, &id)["residual_matrix"],
        json!([[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]])
    );
    assert_eq!(bits(&s, &id), bits(&reopen(&s), &id));
}
#[test]
fn malformed_or_ineligible_edits_are_atomic_and_do_not_create_history() {
    let (mut s, id, _) = frozen();
    let good = cleared_active(&s, &id, &["A"]);
    for payload in [
        json!({"sample_id":id,"clear_sources":["AF-beads"],"residual_matrix":good}),
        json!({"sample_id":id,"clear_sources":["A","A"],"residual_matrix":good}),
        json!({"sample_id":id,"clear_sources":["not a dye"],"residual_matrix":good}),
        json!({"sample_id":"missing","clear_sources":["A"],"residual_matrix":good}),
        json!({"sample_id":id,"clear_sources":["A"],"residual_matrix":[[1.]]}),
        json!({"sample_id":id,"clear_sources":[],"residual_matrix":[[1.,1.,0.],[1.,1.,0.],[0.,0.,1.]]}),
    ] {
        let before = s.export_project().unwrap();
        let history = s.compensation_history.len();
        assert!(s.dispatch("apply_residual_edit", payload).is_err());
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(s.compensation_history.len(), history);
    }
    let mut ordinary = Session::default();
    ordinary.add_dataset(data("ordinary")).unwrap();
    let oid = ordinary.active_id.clone().unwrap();
    call(
        &mut ordinary,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"}),
    );
    let before = ordinary.export_project().unwrap();
    assert!(ordinary
        .dispatch(
            "apply_residual_edit",
            json!({"sample_id":oid,"clear_sources":[],"residual_matrix":[[1.,0.],[0.,1.]]})
        )
        .is_err());
    assert_eq!(ordinary.export_project().unwrap(), before);
}

#[test]
fn live_control_clears_disabled_owned_column_and_fans_out_without_touching_other_authority() {
    let mut s = Session::default();
    let mut ids = vec![];
    for name in ["A donor", "B donor", "auto recipient", "manual recipient"] {
        s.add_dataset(data(name)).unwrap();
        ids.push(s.active_id.clone().unwrap());
        call(&mut s, "compensate", paired_model());
    }
    let mut cfg = json!({"name":"Paired live Clear","paired":true,"detectors":["D0-H","D0-A","D1-H","D1-A"],"sources":[{"source_name":"A-H","donor_id":ids[0],"role":"dye"},{"source_name":"A-A","donor_id":ids[0],"role":"dye"},{"source_name":"B-H","donor_id":ids[1],"role":"dye"},{"source_name":"B-A","donor_id":ids[1],"role":"dye"}],"members":[{"sample_id":ids[0],"own_sources":["A-H","A-A"],"disabled_sources":["A-H"]},{"sample_id":ids[1],"own_sources":["B-H","B-A"]},{"sample_id":ids[2],"own_sources":[]},{"sample_id":ids[3],"own_sources":[],"auto_update":false}],"solver":{"method":"wls","weights":[1.,2.,3.,4.]}});
    call(&mut s, "configure_spectral_specimen", cfg.clone());
    cfg["id"] = json!(s.spectral_specimens[0].id);
    assert_eq!(eligible(&s, &ids[0]), vec!["A-H", "A-A"]);
    assert!(eligible(&s, &ids[2]).is_empty());
    // Matrix-only edits must enforce the same owned-column authority.
    let mut nonowned = cleared_active(&s, &ids[0], &[]);
    let donor_names = model(&s, &ids[0])["source_channels"]
        .as_array()
        .unwrap()
        .clone();
    let b_col = donor_names.iter().position(|x| x["name"] == "B-A").unwrap();
    let a_row = donor_names.iter().position(|x| x["name"] == "A-A").unwrap();
    nonowned[a_row][b_col] = json!(-0.34);
    let rejected_before = s.export_project().unwrap();
    assert!(s
        .dispatch(
            "apply_residual_edit",
            json!({"sample_id":ids[0],"residual_matrix":nonowned})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), rejected_before);
    let auto_before = model(&s, &ids[2]);
    let manual_before = model(&s, &ids[3]);
    let other_authority = sample(&s, &ids[1])
        .spectral_control
        .as_ref()
        .unwrap()
        .residual_columns
        .clone();
    let source_reference = sample(&s, &ids[0])
        .spectral_control
        .as_ref()
        .unwrap()
        .source_model
        .as_ref()
        .unwrap()
        .matrix
        .clone();
    let raw = ids.iter().map(|id| bits(&s, id)).collect::<Vec<_>>();
    selected(&mut s, &ids[0]);
    clear(&mut s, &ids[0], &["A-H"]);
    let control = sample(&s, &ids[0]).spectral_control.as_ref().unwrap();
    assert_eq!(control.residual_columns["A-H"]["B-H"], 0.);
    assert_eq!(control.residual_columns["A-H"]["A-H"], 1.);
    assert_eq!(control.residual_columns["A-A"]["B-A"], -0.19);
    assert_eq!(
        control.source_model.as_ref().unwrap().matrix,
        source_reference
    );
    assert_eq!(
        sample(&s, &ids[1])
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns,
        other_authority
    );
    let auto_after = model(&s, &ids[2]);
    unchanged_reference(&auto_before, &auto_after);
    assert_eq!(
        auto_after["residual_matrix"],
        json!([
            [1., 0., -0.12, 0.],
            [0., 1., 0., 0.17],
            [0., 0., 1., 0.],
            [0., -0.19, 0., 1.]
        ])
    );
    assert_eq!(model(&s, &ids[3]), manual_before);
    for (id, raw) in ids.iter().zip(&raw) {
        assert_eq!(bits(&s, id), *raw);
    }
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(model(&s, &ids[2]), auto_before);
    assert_eq!(
        sample(&s, &ids[0])
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns["A-H"]["B-H"],
        0.23
    );
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(model(&s, &ids[2]), auto_after);
    s = reopen(&s);
    cfg["members"][0]["disabled_sources"] = json!([]);
    call(&mut s, "configure_spectral_specimen", cfg);
    assert_eq!(
        model(&s, &ids[0])["residual_matrix"],
        auto_after["residual_matrix"]
    );
    let before = s.export_project().unwrap();
    let r = cleared_active(&s, &ids[2], &["A-H"]);
    assert!(s
        .dispatch(
            "apply_residual_edit",
            json!({"sample_id":ids[2],"clear_sources":["A-H"],"residual_matrix":r})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn legacy_palette_limits_clear_to_accepted_axes_without_inventing_latent_reference_availability() {
    let (mut s, id, _) = frozen();
    selection(&mut s, &id, Some("Cells"), &["B"]);
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let t = project["session"]["samples"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|x| x["id"] == id)
        .unwrap();
    t["compensation_palette"]
        .as_object_mut()
        .unwrap()
        .remove("frozen");
    s = Session::default();
    s.import_project(&project.to_string()).unwrap();
    assert_eq!(eligible(&s, &id), vec!["A", "AF-cells"]);
    let before = s.export_project().unwrap();
    let r = cleared_active(&s, &id, &[]);
    assert!(s
        .dispatch(
            "apply_residual_edit",
            json!({"sample_id":id,"clear_sources":["B"],"residual_matrix":r})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    clear(&mut s, &id, &["A"]);
    assert_eq!(
        model(&s, &id)["residual_matrix"],
        json!([[1., 0.03], [0., 1.]])
    );
}

#[test]
fn addressed_inactive_sample_is_edited_without_switching_selection_or_changing_donor() {
    let (mut s, id, donor) = frozen();
    selected(&mut s, &donor);
    let before = serde_json::to_value(sample(&s, &donor)).unwrap();
    let old = model(&s, &id);
    let mut r = cleared_active(&s, &id, &[]);
    r[1][0] = json!(-0.31);
    // An ordinary manual residual edit uses the same atomic API, with no Clear.
    call(
        &mut s,
        "apply_residual_edit",
        json!({"sample_id":id,"residual_matrix":r}),
    );
    assert_eq!(s.active_id.as_deref(), Some(donor.as_str()));
    assert_eq!(serde_json::to_value(sample(&s, &donor)).unwrap(), before);
    let next = model(&s, &id);
    unchanged_reference(&old, &next);
    assert_eq!(next["residual_matrix"][1][0], json!(-0.31));
    assert_eq!(latent(&palette(&s, &id), 3, 0), 0.12);
}

#[test]
fn calibrated_frozen_clear_preserves_gain_bases_policies_and_acquisition_record() {
    let (s, id, _) = frozen();
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    project["version"] = json!(35);
    let t = project["session"]["samples"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|x| x["id"] == id)
        .unwrap();
    let calibration = |gain: f64| json!({"instrument_type":"test-instrument","laser_powers":{"blue":10.},"gain_mode":"linear","gains":{"D0-H":gain,"D0-A":gain,"D1-H":gain,"D1-A":gain}});
    t["acquisition_calibration"] = calibration(200.);
    let f = &mut t["compensation_palette"]["frozen"];
    f["calibration_context"] = json!({"reference_basis":calibration(100.),"recipient_basis":calibration(200.),"target_verified":true,"qc_fallback":false});
    for source in f["sources"].as_array_mut().unwrap() {
        for option in source["options"].as_array_mut().unwrap() {
            if !option["values"].is_null() {
                option["adaptation"] = json!({"normalization":"peak","use_qc_gain":false});
            }
        }
    }
    for bg in f["backgrounds"].as_array_mut().unwrap() {
        for family in bg["families"].as_array_mut().unwrap() {
            family["use_qc_gain"] = json!(false);
        }
    }
    let mut s = Session::default();
    s.import_project(&project.to_string()).unwrap();
    let before = palette(&s, &id);
    let acquisition = sample(&s, &id).acquisition_calibration.clone();
    let reference = model(&s, &id);
    clear(&mut s, &id, &["A", "B"]);
    same_palette_metadata(&before, &palette(&s, &id));
    unchanged_reference(&reference, &model(&s, &id));
    assert_eq!(sample(&s, &id).acquisition_calibration, acquisition);
    let roundtrip = reopen(&s);
    assert_eq!(palette(&roundtrip, &id), palette(&s, &id));
    assert_eq!(sample(&roundtrip, &id).acquisition_calibration, acquisition);
}
