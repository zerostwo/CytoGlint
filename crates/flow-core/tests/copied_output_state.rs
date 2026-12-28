//! Output-state transactions are independent of source-choice transactions.
use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

fn channel(name: &str) -> Channel {
    Channel {
        name: name.into(),
        label: name.into(),
        range: 10000.,
    }
}
fn call(s: &mut Session, command: &str, payload: Value) -> Value {
    s.dispatch(command, payload)
        .unwrap_or_else(|e| panic!("{command}: {e}"))
}
fn fixture() -> (Session, String) {
    let mut s = Session::default();
    let data = |name: &str| Dataset {
        name: name.into(),
        channels: ["D0", "D1", "D2", "D3"].map(channel).to_vec(),
        columns: vec![vec![10., -3.], vec![20., 4.], vec![30., 5.], vec![40., -6.]],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    };
    s.add_dataset(data("donor")).unwrap();
    let donor = s.active_id.clone().unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3],"matrix":[[1.,0.],[0.,1.],[0.,0.],[0.,0.]],"method":"ls","source_channels":[channel("X"),channel("Y")]}),
    );
    let libraries = [("cells", "Cells", "AF-cells", [0.,0.,1.,0.]), ("beads", "Beads", "AF-beads", [0.,0.,0.,1.])].map(|(id,title,name,values)| json!({"setup_id":id,"entry":{"id":id,"revision":1,"title":title,"role":"unstained","material":id,"detectors":["D0","D1","D2","D3"],"spectra":[{"source":channel(name),"values":values,"normalization":"peak"}],"background":[0.,0.,0.,0.]}}));
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Output state","detectors":["D0","D1","D2","D3"],"sources":[{"source_name":"X","donor_id":donor,"role":"dye"},{"source_name":"Y","donor_id":donor,"role":"dye"},{"source_name":"AF-cells","selection":{"kind":"library","setup_id":"cells"},"role":"af","unstained_owner":{"kind":"library","setup_id":"cells"}},{"source_name":"AF-beads","selection":{"kind":"library","setup_id":"beads"},"role":"af","unstained_owner":{"kind":"library","setup_id":"beads"}}],"members":[{"sample_id":donor,"own_sources":["X","Y"],"background_policy":"explicit","active_unstained_owner":{"kind":"library","setup_id":"cells"}}],"solver":{"method":"ls"},"local_library":libraries}),
    );
    s.add_dataset(data("recipient")).unwrap();
    let target = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":donor,"target_ids":[target],"mode":"copy","scope":"all"}),
    );
    let request = payload(
        &s,
        &target,
        json!([{"kind":"residual","source_names":["X","Y","AF-cells"],"matrix":[[1.,0.,0.2],[0.,1.,0.],[0.,0.,1.]]}]),
    );
    call(&mut s, "apply_spectral_draft", request);
    (s, target)
}
fn baseline(s: &Session, id: &str) -> Value {
    let sample = s.samples.iter().find(|s| s.id == id).unwrap();
    json!({"model":sample.compensation_state,"palette":sample.compensation_palette,"acquisition_calibration":sample.acquisition_calibration})
}
fn payload(s: &Session, id: &str, operations: Value) -> Value {
    json!({"sample_id":id,"base":baseline(s,id),"operations":operations})
}
fn outputs(owner: Option<&str>, disabled: &[&str]) -> Value {
    json!({"kind":"outputs","active_owner":owner,"disabled_sources":disabled})
}
fn state(s: &Session) -> Value {
    json!({"session":s,"history":format!("{:?}",s.compensation_history),"future":format!("{:?}",s.compensation_future)})
}
#[test]
fn output_owner_disable_restore_is_pure_until_apply_and_preserves_latent_residual() {
    let (mut s, id) = fixture();
    let before = state(&s);
    let original = baseline(&s, &id);
    let request = payload(
        &s,
        &id,
        json!([
            outputs(Some("Cells"), &["AF-cells"]),
            outputs(Some("Beads"), &[]),
            outputs(None, &[]),
            outputs(Some("Cells"), &[])
        ]),
    );
    let preview = call(&mut s, "preview_spectral_draft", request.clone());
    assert_eq!(state(&s), before, "output preview must be cancel-safe");
    assert_eq!(preview["model"], original["model"]);
    assert_eq!(preview["palette"]["frozen"], original["palette"]["frozen"]);
    assert_eq!(preview["palette"]["active_owner"], json!("Cells"));
    assert_eq!(preview["palette"]["disabled_sources"], json!([]));
    let old_history = s.compensation_history.len();
    call(&mut s, "apply_spectral_draft", request);
    assert_eq!(s.compensation_history.len(), old_history + 1);
    assert_eq!(baseline(&s, &id)["model"], original["model"]);
    let accepted = baseline(&s, &id);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(baseline(&s, &id), original);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(baseline(&s, &id), accepted);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(baseline(&reopened, &id), accepted);
    let off = payload(&s, &id, json!([outputs(Some("Cells"), &["AF-cells"])]));
    let disabled = call(&mut s, "preview_spectral_draft", off);
    assert_eq!(
        disabled["model"]["source_channels"],
        json!([channel("X"), channel("Y")])
    );
    assert_eq!(
        disabled["palette"]["frozen"]["residual_matrix"],
        original["palette"]["frozen"]["residual_matrix"]
    );
    assert_eq!(
        disabled["model"]["matrix"],
        json!([[1., 0.], [0., 1.], [0., 0.], [0., 0.]])
    );
}
#[test]
fn outputs_reject_source_selection_and_invalid_identity_atomically() {
    let (mut s, id) = fixture();
    let before = state(&s);
    let mut hidden_selection = outputs(Some("Cells"), &[]);
    hidden_selection["selections"] = json!([]);
    for operation in [
        hidden_selection,
        outputs(Some("Unknown"), &[]),
        outputs(None, &["Unknown"]),
        outputs(None, &["X", "X"]),
    ] {
        let request = payload(&s, &id, json!([operation]));
        for command in ["preview_spectral_draft", "apply_spectral_draft"] {
            assert!(s.dispatch(command, request.clone()).is_err(), "{command}");
            assert_eq!(state(&s), before);
        }
    }
}
