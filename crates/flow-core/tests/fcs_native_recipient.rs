use flow_core::{fcs, model::Dataset, ncf_saved_state::SavedField, session::Session};
use serde_json::{json, Value};

fn raw() -> Dataset {
    let mut data = fcs::parse_fcs(
        include_bytes!("../../../fixtures/instrument/instrument-fcs-a10.fcs"),
        "Independent native FCS recipient",
    )
    .unwrap();
    data.metadata.retain(|key, _| {
        !key.starts_with("#NCSpectra") && key != "#NCCompMatrixForUnmixed" && key != "#NCUnmixType"
    });
    data
}

#[test]
fn acquisition_survives_raw_import_and_reopen_without_a_spectral_model() {
    let input = raw();
    let bytes = fcs::write_fcs(&input, None).unwrap();
    let mut session = Session::default();
    session.import_fcs(&input.name, &bytes).unwrap();
    let sample = session.active().unwrap();
    assert!(sample.fcs_spectral_basis.is_none());
    assert!(sample.spectral_control.is_none());
    assert_eq!(sample.original.columns, input.columns);
    let context = sample.native_acquisition.as_ref().unwrap();
    let SavedField::Decoded { value } = &context.channel_gains else {
        panic!("acquisition must come from the original instrument record")
    };
    assert_eq!(value["BL1"], 600.);
    assert_eq!(value["BL2"], 502.);
    let saved = session.export_project().unwrap();
    let project: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(project["version"], 61);
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(reopened.export_project().unwrap(), saved);
    assert_eq!(reopened.active().unwrap().original.columns, input.columns);
}

#[test]
fn edited_native_acquisition_and_schema_downgrade_fail_atomically() {
    let input = raw();
    let mut session = Session::default();
    session
        .import_fcs(&input.name, &fcs::write_fcs(&input, None).unwrap())
        .unwrap();
    let saved = session.export_project().unwrap();
    let original: Value = serde_json::from_str(&saved).unwrap();
    let mut changed = original.clone();
    changed["session"]["samples"][0]["native_acquisition"]["channel_gains"]["value"]["BL1"] =
        json!(1200.);
    assert!(session.import_project(&changed.to_string()).is_err());
    assert_eq!(session.export_project().unwrap(), saved);
    let mut downgraded = original;
    downgraded["version"] = json!(60);
    assert!(session.import_project(&downgraded.to_string()).is_err());
    assert_eq!(session.export_project().unwrap(), saved);
}

#[test]
fn unresolved_instrument_keeps_raw_events_and_explicit_invalid_record() {
    let mut input = raw();
    input
        .metadata
        .insert("#NCCytometerInfo".into(), "opaque".into());
    let mut session = Session::default();
    session
        .import_fcs(&input.name, &fcs::write_fcs(&input, None).unwrap())
        .unwrap();
    let sample = session.active().unwrap();
    assert_eq!(sample.original.columns, input.columns);
    assert!(matches!(
        sample.native_acquisition.as_ref().unwrap().channel_gains,
        SavedField::Invalid { .. }
    ));
    let saved = session.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(reopened.export_project().unwrap(), saved);
}
