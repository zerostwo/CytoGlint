//! Explicit live pending states atop independently authored NCFs. Guards are
//! tested through public commands; no native runtime behavior is claimed.
use flow_core::{
    native_reference_pending::NativeReferencePending, ncf_saved_state::SavedField,
    session::Session, spectral_specimen::SourceSelection,
};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles};
use serde_json::{json, Value};
use std::path::Path;
fn scene(fixture: &str) -> Session {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("initial.flowforge");
    ncf_workspace::import_live_spectral(
        &Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures")
            .join(fixture),
        &path,
    )
    .unwrap();
    let mut s = Session::default();
    WorkspaceFiles::default().open(&mut s, &path).unwrap();
    s
}
fn ordinary() -> Session {
    scene("ncf-live-spectral/library-inactive-self.ncf")
}
fn id(s: &Session, sc: i64) -> String {
    s.samples
        .iter()
        .find(|sample| {
            serde_json::from_str::<Value>(&sample.original.metadata[ncf_workspace::METADATA_KEY])
                .unwrap()["sc_id"]
                == sc
        })
        .unwrap()
        .id
        .clone()
}
fn pending(s: &mut Session, sc: i64, u: bool, v: bool) {
    let id = id(s, sc);
    s.samples
        .iter_mut()
        .find(|sample| sample.id == id)
        .unwrap()
        .spectral_control
        .as_mut()
        .unwrap()
        .native_reference_pending = Some(NativeReferencePending {
        need_manual_update: u,
        need_manual_validate: v,
        manual_validate_parameters: SavedField::Decoded {
            value: vec!["X-H".into()],
        },
    });
}
fn flags(s: &Session) -> Value {
    json!(s
        .samples
        .iter()
        .map(|sample| (
            &sample.id,
            sample
                .spectral_control
                .as_ref()
                .map(|c| &c.native_reference_pending)
        ))
        .collect::<Vec<_>>())
}
fn words(s: &Session) -> Vec<u32> {
    s.samples
        .iter()
        .flat_map(|sample| {
            sample
                .original
                .columns
                .iter()
                .flatten()
                .map(|v| v.to_bits())
        })
        .collect()
}
fn self_control(s: &Session, sc: i64, donor: i64) -> Value {
    json!({"kind":"self","sample_id":id(s,sc),"selection":{"kind":"control","sample_id":id(s,donor)}})
}
fn self_library(s: &Session, sc: i64) -> Value {
    json!({"kind":"self","sample_id":id(s,sc),"selection":{"kind":"library","setup_id":"ncf-library-101-0-X-H"}})
}
fn main_control(s: &Session, sc: i64) -> Value {
    json!({"kind":"main","selection":{"kind":"control","sample_id":id(s,sc)},"checked":true})
}
fn request(s: &Session, actions: Vec<Value>) -> Value {
    json!({"id":s.spectral_specimens[0].id,"expected_config":s.spectral_specimens[0].config,"actions":actions})
}
fn apply(s: &mut Session, actions: Vec<Value>) {
    let before = s.export_project().unwrap();
    let raw = words(s);
    let pending = flags(s);
    let mut req = request(s, actions);
    let preview = s
        .dispatch("preview_native_source_dialog", req.clone())
        .unwrap();
    assert_eq!(s.export_project().unwrap(), before, "preview mutated state");
    req["base"] = preview["base"].clone();
    s.dispatch("apply_native_source_dialog", req).unwrap();
    assert_eq!(words(s), raw);
    assert_eq!(
        flags(s),
        pending,
        "source choice must not discharge reference work"
    );
    assert_ne!(
        s.export_project().unwrap(),
        before,
        "test action must change the source state"
    );
}
fn rejects_atomically(s: &mut Session, actions: Vec<Value>) {
    let before = s.export_project().unwrap();
    let raw = words(s);
    let history = s.compensation_history.len();
    let mut req = request(s, actions.clone());
    let error = s
        .dispatch("preview_native_source_dialog", req.clone())
        .unwrap_err();
    assert!(
        error.contains("requires local reference validation"),
        "{error}"
    );
    assert_eq!(s.export_project().unwrap(), before);
    // The public read-only no-op returns current review state. Rebinding the
    // plain review token's actions exercises server-side Apply independently
    // of UI disabling; a client-crafted token must not bypass this guard.
    let noop = s
        .dispatch("preview_native_source_dialog", request(s, vec![]))
        .unwrap();
    let mut token: Value = serde_json::from_str(noop["base"].as_str().unwrap()).unwrap();
    token["actions"] = json!(actions);
    req["base"] = json!(token.to_string());
    let error = s.dispatch("apply_native_source_dialog", req).unwrap_err();
    assert!(
        error.contains("requires local reference validation"),
        "Apply failed for wrong reason: {error}"
    );
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(words(s), raw);
    assert_eq!(s.compensation_history.len(), history);
}
#[test]
fn selected_validate_pending_source_blocks_preview_and_apply_before_any_pruning() {
    let mut s = ordinary();
    pending(&mut s, 9, false, true);
    let action = self_library(&s, 8);
    rejects_atomically(&mut s, vec![action]);
}
#[test]
fn unselected_validate_pending_control_used_by_same_dye_self_choice_is_guarded() {
    let mut s = ordinary();
    let choose = self_control(&s, 7, 8);
    apply(&mut s, vec![choose]);
    pending(&mut s, 8, false, true);
    let action = self_library(&s, 8);
    rejects_atomically(&mut s, vec![action]);
}
#[test]
fn unselected_unused_validate_pending_control_does_not_block_other_source_changes() {
    let mut s = ordinary();
    pending(&mut s, 8, false, true);
    let action = self_library(&s, 8);
    apply(&mut s, vec![action]);
}
#[test]
fn update_only_debt_does_not_enter_native_validate_guard_and_is_preserved() {
    let mut s = ordinary();
    pending(&mut s, 9, true, false);
    let action = self_library(&s, 8);
    apply(&mut s, vec![action]);
}
#[test]
fn selected_unstained_validate_pending_source_blocks_ordinary_dye_source_apply() {
    let mut s = scene("ncf-live-af/single-af-alternate-dye.ncf");
    pending(&mut s, 9, false, true);
    let action = main_control(&s, 11);
    rejects_atomically(&mut s, vec![action]);
}
#[test]
fn unselected_unstained_validate_pending_source_is_not_a_validation_participant() {
    let mut s = scene("ncf-live-af/single-af-unselected-alternate-dye.ncf");
    pending(&mut s, 9, false, true);
    let action = main_control(&s, 11);
    apply(&mut s, vec![action]);
}
#[test]
fn invalid_saved_self_id_does_not_become_participation_via_effective_own_source_fallback() {
    let mut s = ordinary();
    let target = id(&s, 8);
    let config = &mut s.spectral_specimens[0].config;
    config
        .native_projection
        .as_mut()
        .unwrap()
        .rebuild
        .as_mut()
        .unwrap()
        .source_registry
        .as_mut()
        .unwrap()
        .controls
        .iter_mut()
        .find(|row| row.sample_id == target)
        .unwrap()
        .selected_self_native_id = Some(999);
    // Exact authored representation of an unresolved saved self ID: effective
    // computation uses its own source, but native validation tests raw ID999.
    for choice in &mut config
        .members
        .iter_mut()
        .find(|member| member.sample_id == target)
        .unwrap()
        .overrides
    {
        choice.selection = SourceSelection::Control {
            sample_id: target.clone(),
        };
    }
    pending(&mut s, 8, false, true);
    let action = self_control(&s, 7, 7);
    apply(&mut s, vec![action]);
    let registry = s.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap()
        .rebuild
        .as_ref()
        .unwrap()
        .source_registry
        .as_ref()
        .unwrap();
    assert_eq!(
        registry
            .controls
            .iter()
            .find(|row| row.sample_id == target)
            .unwrap()
            .selected_self_native_id,
        Some(999)
    );
}
