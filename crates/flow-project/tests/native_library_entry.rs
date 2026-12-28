use flow_core::{ncf_saved_state::SavedField, session::Session};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles};
use serde_json::{json, Value};
use std::path::Path;

fn scene() -> Session {
    let dir = tempfile::tempdir().unwrap();
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/ncf-copied-setup-inventory/split-qc-independent-backgrounds.ncf");
    let out = dir.path().join("entry.flowforge");
    ncf_workspace::import_live_spectral(&source, &out).unwrap();
    let mut session = Session::default();
    WorkspaceFiles::default().open(&mut session, &out).unwrap();
    session
}
fn ids(s: &Session) -> (String, String) {
    let g = &s.spectral_specimens[0];
    (
        g.id.clone(),
        g.config
            .native_projection
            .as_ref()
            .unwrap()
            .rebuild
            .as_ref()
            .unwrap()
            .source_registry
            .as_ref()
            .unwrap()
            .controls[0]
            .sample_id
            .clone(),
    )
}
fn entries(s: &Session) -> Value {
    serde_json::to_value(s.native_library_entry_view()).unwrap()
}
fn set_third_party(s: &mut Session, id: &str, value: Value) {
    let sample = s.samples.iter_mut().find(|s| s.id == id).unwrap();
    let raw = sample
        .original
        .metadata
        .get_mut(ncf_workspace::METADATA_KEY)
        .unwrap();
    let mut snapshot: Value = serde_json::from_str(raw).unwrap();
    snapshot["saved_acquisition_calibration"]["value"]["channels"]["value"]["third_party"] = value;
    *raw = serde_json::to_string(&snapshot).unwrap();
}

#[test]
fn source_owned_entry_scopes_are_stable_and_view_is_read_only() {
    let s = scene();
    let (group, sample) = ids(&s);
    let before = s.export_project().unwrap();
    let view = entries(&s);
    assert_eq!(view["specimens"][&group]["enabled"], true);
    assert_eq!(
        view["specimens"][&group]["target"],
        json!({"specimen_id":group})
    );
    assert_eq!(view["samples"][&sample]["enabled"], true);
    assert_eq!(
        view["samples"][&sample]["target"],
        json!({"specimen_id":group,"sample_id":sample})
    );
    let outsider = s
        .samples
        .iter()
        .find(|s| view["samples"][&s.id]["visible"] == false)
        .unwrap();
    assert_eq!(view["samples"][&outsider.id]["enabled"], false);
    assert_eq!(s.view().unwrap()["native_library_add"], view);
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn third_party_hides_owner_and_only_that_sample_unknown_evidence_disables() {
    let mut s = scene();
    let (group, sample) = ids(&s);
    let other = s.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap()
        .rebuild
        .as_ref()
        .unwrap()
        .setup_control_order
        .as_ref()
        .unwrap()
        .iter()
        .find(|id| **id != sample)
        .unwrap()
        .clone();
    set_third_party(&mut s, &sample, json!({"status":"decoded","value":true}));
    let v = entries(&s);
    assert_eq!(v["specimens"][&group]["visible"], false);
    assert_eq!(v["samples"][&sample]["visible"], false);
    assert_eq!(v["samples"][&other]["enabled"], true);
    set_third_party(&mut s, &sample, json!({"status":"null"}));
    let v = entries(&s);
    assert_eq!(v["specimens"][&group]["visible"], true);
    assert_eq!(v["specimens"][&group]["enabled"], false);
    assert_eq!(v["samples"][&sample]["enabled"], false);
    assert!(v["samples"][&sample]["reason"]
        .as_str()
        .unwrap()
        .contains("flag is unavailable"));
    set_third_party(&mut s, &sample, json!({"status":"missing"}));
    assert_eq!(entries(&s)["samples"][&sample]["enabled"], true);
}

#[test]
fn pending_update_disables_owner_but_manual_unmix_alone_does_not() {
    let mut s = scene();
    let (group, sample) = ids(&s);
    let index = s.samples.iter().position(|s| s.id == sample).unwrap();
    let control = s.samples[index].spectral_control.as_mut().unwrap();
    control.needs_update = true;
    control.manual_unmix_required = false;
    assert_eq!(entries(&s)["specimens"][&group]["enabled"], false);
    assert_eq!(entries(&s)["samples"][&sample]["enabled"], false);
    s.samples[index]
        .spectral_control
        .as_mut()
        .unwrap()
        .manual_unmix_required = true;
    assert_eq!(entries(&s)["samples"][&sample]["enabled"], true);
    assert_eq!(entries(&s)["specimens"][&group]["enabled"], true);
}

#[test]
fn zero_spectrum_is_nonempty_and_library_row_presence_enables_owner() {
    let mut s = scene();
    let (group, sample) = ids(&s);
    let native = s.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap();
    let refs = native.sources.get_mut(&sample).unwrap();
    for pulse in [&mut refs.height, &mut refs.area].into_iter().flatten() {
        for row in &mut pulse.spectra {
            row.values.as_mut().unwrap().fill(0.);
        }
    }
    assert_eq!(entries(&s)["samples"][&sample]["enabled"], true);
    let native = s.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap();
    for refs in native.sources.values_mut() {
        for p in [&mut refs.height, &mut refs.area].into_iter().flatten() {
            p.spectra.clear();
            p.backgrounds.clear();
        }
    }
    assert_eq!(entries(&s)["samples"][&sample]["enabled"], false);
    // This fixture has controls only. Author an empty library row in the
    // policy input: native enable checks setup count, not its values.
    s.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap()
        .rebuild
        .as_mut()
        .unwrap()
        .library_order
        .push("authored-empty-library".into());
    assert_eq!(entries(&s)["specimens"][&group]["enabled"], true);
    s.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap()
        .rebuild
        .as_mut()
        .unwrap()
        .library_order
        .clear();
    assert_eq!(entries(&s)["specimens"][&group]["enabled"], false);
}

#[test]
fn current_matrix_mode_hides_sample_without_hiding_spectral_owner() {
    let mut s = scene();
    let (group, sample) = ids(&s);
    s.samples
        .iter_mut()
        .find(|s| s.id == sample)
        .unwrap()
        .compensation_state
        .as_mut()
        .unwrap()
        .method = "compensation".into();
    assert_eq!(entries(&s)["samples"][&sample]["visible"], false);
    assert_eq!(entries(&s)["specimens"][&group]["visible"], true);
}

#[test]
fn absent_acquisition_is_unavailable_without_inventing_native_authority() {
    let mut s = scene();
    let (group, sample) = ids(&s);
    s.samples
        .iter_mut()
        .find(|s| s.id == sample)
        .unwrap()
        .original
        .metadata
        .remove(ncf_workspace::METADATA_KEY);
    assert_eq!(entries(&s)["samples"][&sample]["enabled"], false);
    assert_eq!(entries(&s)["specimens"][&group]["enabled"], false);
    let native = s.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap();
    native
        .sources
        .get_mut(&sample)
        .unwrap()
        .calibration
        .linear_gain = SavedField::Null;
    // Read-only policy does not attempt numerical gain restoration or alter science.
    assert_eq!(entries(&s)["samples"][&sample]["enabled"], false);
}

#[test]
fn unacquired_third_party_hides_only_sample_and_unknown_flag_does_not_block_owner() {
    let mut s = scene();
    let (group, sample) = ids(&s);
    s.samples
        .iter_mut()
        .find(|s| s.id == sample)
        .unwrap()
        .original
        .columns
        .iter_mut()
        .for_each(Vec::clear);
    set_third_party(&mut s, &sample, json!({"status":"decoded","value":true}));
    let v = entries(&s);
    assert_eq!(v["samples"][&sample]["visible"], false);
    assert_eq!(v["specimens"][&group]["visible"], true);
    assert_eq!(v["specimens"][&group]["enabled"], true);
    let report = s
        .dispatch(
            "native_add_to_library_candidates",
            json!({"specimen_id":group}),
        )
        .unwrap();
    assert!(!report["entries"].as_array().unwrap().is_empty());
    assert!(report["unavailable"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["reason"]
            .as_str()
            .unwrap()
            .contains("acquired control data")));
    set_third_party(&mut s, &sample, json!({"status":"null"}));
    let v = entries(&s);
    assert_eq!(v["samples"][&sample]["enabled"], false);
    assert_eq!(v["specimens"][&group]["enabled"], true);
}
