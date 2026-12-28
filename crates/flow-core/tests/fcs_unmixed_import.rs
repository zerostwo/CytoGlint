use flow_core::{
    fcs, fcs_unmixed,
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::Value;
use std::collections::BTreeMap;
fn source() -> Dataset {
    let mut metadata: BTreeMap<String, String> = serde_json::from_str(include_str!(
        "../../../fixtures/fcs-spectral-wire-metadata.json"
    ))
    .unwrap();
    metadata.insert("#NCUnmixed".into(), "True".into());
    metadata.insert("$DATATYPE".into(), "F".into());
    metadata.insert("$TIMESTEP".into(), "0.005".into());
    let setup = metadata["#NCSpectraInfo"].replace("DisableDyes,1,PE", "DisableDyes,0");
    metadata.insert("#NCSpectraInfo".into(), setup);
    // Fresh only-unmixed import explicitly ignores ordinary gain/scale records.
    metadata.insert("#NCPostGainP1G".into(), "32".into());
    metadata.insert("#NCP1Scale".into(), "16".into());
    Dataset {
        name: "Only-unmixed source".into(),
        channels: ["FITC-H", "PE-H", "FITC-A", "PE-A", "Time", "FSC-A"]
            .iter()
            .map(|s| Channel {
                name: s.to_string(),
                label: String::new(),
                range: 1000.,
            })
            .collect(),
        columns: vec![
            vec![15., -0.],
            vec![25., 0.],
            vec![6., -4.],
            vec![8., -0.],
            vec![2., 3.],
            vec![42., 43.],
        ],
        metadata,
        unavailable_channels: BTreeMap::new(),
    }
}
#[test]
fn import_restores_pre_residual_time_basis_without_inverse_or_gain_remix() {
    let data = source();
    let bits: Vec<_> = data.columns.iter().flatten().map(|v| v.to_bits()).collect();
    let (basis, model) = fcs_unmixed::inspect(&data).unwrap().unwrap();
    assert_eq!(model.method, "unmixed");
    assert_eq!(basis.channels, vec![0, 1, 2, 3]);
    let base = basis.rebuild(&data).unwrap();
    assert_eq!(base.columns[0], data.columns[0]);
    assert_eq!(base.columns[4], vec![10., 15.]);
    assert_eq!(base.columns[5], data.columns[5]);
    let (output, _) = model.apply(&base).unwrap();
    assert!((output.columns[0][0] - 10.).abs() < 1e-5);
    assert!((output.columns[1][0] - 20.).abs() < 1e-5);
    assert_eq!(output.columns.len(), 6);
    assert_eq!(output.columns[2], data.columns[2]);
    assert_eq!(output.columns[3][1].to_bits(), (-0f32).to_bits());
    assert_eq!(
        data.columns
            .iter()
            .flatten()
            .map(|v| v.to_bits())
            .collect::<Vec<_>>(),
        bits
    );
}
#[test]
fn session_reopen_rebuilds_current_residual_and_preserves_historical_report_and_source_bits() {
    let data = source();
    let bytes = fcs::write_fcs(&data, None).unwrap();
    let mut session = Session::default();
    session.import_fcs("only.fcs", &bytes).unwrap();
    let before = session.active().unwrap().fcs_compensation_import.clone();
    assert!(session.active().unwrap().is_only_unmixed());
    assert_eq!(session.active().unwrap().data().columns[0][0], 10.);
    session
        .dispatch("reset_residual", serde_json::json!({}))
        .unwrap();
    assert_eq!(session.active().unwrap().data().columns[0][0], 15.);
    assert_eq!(
        session.active().unwrap().original.columns[0][1].to_bits(),
        (-0f32).to_bits()
    );
    let project = session.export_project().unwrap();
    let mut value: Value = serde_json::from_str(&project).unwrap();
    assert_eq!(value["version"], 48);
    value["session"]["samples"][0]["working"]["column_bits"][0][0] = 999f32.to_bits().into();
    let mut restored = Session::default();
    restored.import_project(&value.to_string()).unwrap();
    assert_eq!(restored.active().unwrap().data().columns[0][0], 15.);
    assert_eq!(restored.active().unwrap().data().columns[4][0], 10.);
    assert_eq!(restored.active().unwrap().fcs_compensation_import, before);
    value["session"]["samples"][0]["fcs_unmixed_basis"]["time_multipliers"][4] = 2.into();
    let saved = restored.export_project().unwrap();
    assert!(restored.import_project(&value.to_string()).is_err());
    assert_eq!(saved, restored.export_project().unwrap());
}
#[test]
fn missing_cross_family_metadata_reject_and_disabled_domain_uses_spillover_submatrix() {
    let baseline = source();
    let mut missing = baseline.clone();
    missing.channels[0].name = "Unknown-H".into();
    assert!(fcs_unmixed::inspect(&missing).is_err());
    let mut disabled = baseline.clone();
    disabled
        .metadata
        .get_mut("#NCSpectraInfo")
        .unwrap()
        .push_str("\r\n");
    disabled.metadata.insert(
        "#NCSpectraInfo".into(),
        baseline.metadata["#NCSpectraInfo"].replace("DisableDyes,0", "DisableDyes,1,PE"),
    );
    let (basis, model) = fcs_unmixed::inspect(&disabled).unwrap().unwrap();
    let base = basis.rebuild(&disabled).unwrap();
    assert!(base.require_channels(&[1]).is_err());
    // Enabled S submatrix is identity, although full inverse C diagonal is not.
    assert_eq!(model.apply(&base).unwrap().0.columns[0][0], 15.);
    let mut cross = baseline.clone();
    cross.metadata.insert(
        "#NCSpilloverForDyeUnmixed".into(),
        baseline.metadata["#NCSpilloverForDyeUnmixed"].replace("PE-H", "PE-A"),
    );
    assert!(fcs_unmixed::inspect(&cross)
        .unwrap_err()
        .contains("cross-pulse"));
    let mut nonlinear = baseline.clone();
    nonlinear.metadata.insert("$P1E".into(), "4,1".into());
    assert!(fcs_unmixed::inspect(&nonlinear)
        .unwrap_err()
        .contains("nonlinear"));
    let mut invalid = baseline.clone();
    invalid.metadata.insert(
        "#NCSpilloverForDyeUnmixed".into(),
        "2,FITC-H,PE-H,0,0,0,0".into(),
    );
    let mut session = Session::default();
    session
        .import_fcs("bad.fcs", &fcs::write_fcs(&invalid, None).unwrap())
        .unwrap();
    let sample = session.active().unwrap();
    assert!(sample.is_only_unmixed());
    assert!(sample.fcs_unmixed_basis.is_none());
    assert!(sample.compensation_state.is_none());
    assert_eq!(sample.data().columns[0][0], 15.);
}
#[test]
fn af_availability_follows_owner_and_excludes_inactive_residual() {
    let mut data = source();
    data.channels.push(Channel {
        name: "AF-H".into(),
        label: String::new(),
        range: 1000.,
    });
    data.columns.push(vec![7., 8.]);
    assert!(fcs_unmixed::inspect(&data)
        .unwrap()
        .unwrap()
        .0
        .channels
        .contains(&6));
    data.metadata.insert(
        "#NCSpectraInfo".into(),
        data.metadata["#NCSpectraInfo"].replace(
            "ActiveUnstainName,Unstained cells",
            "ActiveUnstainName,Other cells",
        ),
    );
    assert!(!fcs_unmixed::inspect(&data)
        .unwrap()
        .unwrap()
        .0
        .channels
        .contains(&6));
    data.metadata
        .insert("#NCSpilloverForDyeUnmixed".into(), "1,AF-H,-1,".into());
    let (basis, _) = fcs_unmixed::inspect(&data).unwrap().unwrap();
    assert!(basis
        .rebuild(&data)
        .unwrap()
        .require_channels(&[6])
        .is_err());
}

#[test]
fn time_decoder_retains_left_associative_rounding() {
    let mut data = source();
    data.columns[4][0] = 88826.8125;
    data.metadata
        .insert("$TIMESTEP".into(), "4.503088606542295e-05".into());
    let (basis, _) = fcs_unmixed::inspect(&data).unwrap().unwrap();
    assert_eq!(
        basis.rebuild(&data).unwrap().columns[4][0].to_bits(),
        3999.9501953125f32.to_bits()
    );
}

#[test]
fn source_pulse_sections_must_match_dye_suffixes() {
    let mut data = source();
    data.metadata.insert(
        "#NCSpectra".into(),
        data.metadata["#NCSpectra"].replace("FITC-H", "FITC-W"),
    );
    data.channels[0].name = "FITC-W".into();
    assert!(fcs_unmixed::inspect(&data).unwrap_err().contains("suffix"));
}

#[test]
fn unavailable_first_dye_is_archived_but_excluded_from_analysis_and_reopen() {
    let mut data = source();
    data.metadata.insert(
        "#NCSpectraInfo".into(),
        data.metadata["#NCSpectraInfo"].replace("DisableDyes,0", "DisableDyes,1,FITC"),
    );
    let source_bits: Vec<_> = data.columns[0].iter().map(|x| x.to_bits()).collect();
    let mut session = Session::default();
    session
        .import_fcs("disabled-first.fcs", &fcs::write_fcs(&data, None).unwrap())
        .unwrap();
    let sample = session.active().unwrap();
    assert_eq!(
        sample.original.columns[0]
            .iter()
            .map(|x| x.to_bits())
            .collect::<Vec<_>>(),
        source_bits
    );
    assert!(sample.original.unavailable_channels.is_empty());
    assert_eq!(sample.base_data().events(), 2);
    assert!(sample.base_data().columns[0].is_empty());
    assert!(sample
        .data()
        .require_channels(&[0])
        .unwrap_err()
        .contains("disabled"));
    assert!(sample.data().require_channels(&[2]).is_err());
    assert!(sample.data().require_channels(&[1, 3, 4, 5]).is_ok());
    assert_eq!(sample.settings.x, 1);
    let view = session.view().unwrap();
    assert!(view["samples"][0]["unavailable_channels"]["0"]
        .as_str()
        .unwrap()
        .contains("disabled"));
    assert_eq!(view["statistics"][0]["available"], false);
    assert!(view["statistics"][0]["count"].is_null());
    assert!(view["statistics"][0]["mean"].is_null());
    assert_eq!(view["statistics"][1]["available"], true);
    assert_eq!(view["statistics"][1]["count"], 2);
    session.samples[0].plots[0].settings.x = 0;
    let unavailable_plot = session.view().unwrap();
    assert_eq!(
        unavailable_plot["plot_views"][0]["data"]["available"],
        false
    );
    assert!(unavailable_plot["plot_views"][0]["data"]["points"]
        .as_array()
        .unwrap()
        .is_empty());
    let project = session.export_project().unwrap();
    let mut restored = Session::default();
    restored.import_project(&project).unwrap();
    assert!(restored
        .active()
        .unwrap()
        .data()
        .require_channels(&[0])
        .is_err());
    assert_eq!(restored.active().unwrap().data().events(), 2);
    assert_eq!(
        restored.active().unwrap().original.columns[0]
            .iter()
            .map(|x| x.to_bits())
            .collect::<Vec<_>>(),
        source_bits
    );
    assert!(restored.export_raw_events("fcs", false).is_ok());
    assert!(restored.export_events("fcs", false).is_err());
}

#[test]
fn duplicate_data_identities_and_case_ambiguous_time_are_rejected_atomically() {
    for duplicate in ["FITC-H", "Time", "time", "FSC-A"] {
        let mut data = source();
        data.channels.push(Channel {
            name: duplicate.into(),
            label: String::new(),
            range: 1000.,
        });
        data.columns.push(vec![111., 222.]);
        assert!(fcs_unmixed::inspect(&data).is_err(), "{duplicate}");
        let mut session = Session::default();
        session
            .import_fcs("duplicate.fcs", &fcs::write_fcs(&data, None).unwrap())
            .unwrap();
        let sample = session.active().unwrap();
        assert!(sample.is_only_unmixed());
        assert!(sample.fcs_unmixed_basis.is_none());
        assert!(sample.compensation_state.is_none());
        assert_eq!(sample.original.columns.last().unwrap(), &vec![111., 222.]);
        assert_eq!(sample.data().columns[4], vec![2., 3.]);
        assert_eq!(
            sample.fcs_compensation_import.as_ref().unwrap().status,
            flow_core::fcs_compensation::FcsCompensationStatus::Invalid
        );
    }
}
