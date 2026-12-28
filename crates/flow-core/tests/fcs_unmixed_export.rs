use flow_core::{fcs, fcs_unmixed, session::Session};
use serde_json::json;
use std::collections::BTreeMap;

fn wire() -> Vec<u8> {
    let mut fields: BTreeMap<String, String> = serde_json::from_str(include_str!(
        "../../../fixtures/fcs-spectral-wire-metadata.json"
    ))
    .unwrap();
    fields.insert("#NCUnmixed".into(), "True".into());
    let info = fields.get_mut("#NCSpectraInfo").unwrap();
    *info = info.replace("DisableDyes,1,PE", "DisableDyes,0");
    for (k, v) in [
        ("$PAR", "5"),
        ("$TOT", "3"),
        ("$MODE", "L"),
        ("$DATATYPE", "F"),
        ("$BYTEORD", "1,2,3,4"),
        ("$TIMESTEP", "0.01"),
        ("$NEXTDATA", "0"),
    ] {
        fields.insert(k.into(), v.into());
    }
    for (i, name) in ["FITC-H", "PE-H", "FITC-A", "PE-A", "Time"]
        .iter()
        .enumerate()
    {
        for (suffix, value) in [("N", *name), ("B", "32"), ("R", "262144"), ("E", "0,0")] {
            fields.insert(format!("$P{}{suffix}", i + 1), value.into());
        }
    }
    let mut text = "|".to_owned();
    for (k, v) in fields {
        text.push_str(&k.replace('|', "||"));
        text.push('|');
        text.push_str(&v.replace('|', "||"));
        text.push('|');
    }
    let values: [f32; 15] = [
        15., 25., -0., 20., 0.25, -2., 6., -4., -8., 0.5, -5., -10., 12., 24., 1.,
    ];
    let start = 58 + text.len();
    let mut bytes = vec![b' '; 58];
    bytes[..6].copy_from_slice(b"FCS3.1");
    for (offset, value) in [
        (10, 58),
        (18, start - 1),
        (26, start),
        (34, start + values.len() * 4 - 1),
        (42, 0),
        (50, 0),
    ] {
        bytes[offset..offset + 8].copy_from_slice(format!("{value:>8}").as_bytes());
    }
    bytes.extend_from_slice(text.as_bytes());
    bytes.extend(values.into_iter().flat_map(f32::to_le_bytes));
    bytes
}
fn bits(data: &flow_core::model::Dataset) -> Vec<Vec<u32>> {
    data.columns
        .iter()
        .map(|c| c.iter().map(|v| v.to_bits()).collect())
        .collect()
}
fn imported() -> Session {
    let mut s = Session::default();
    s.import_fcs("source.fcs", &wire()).unwrap();
    assert_eq!(
        s.active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .method,
        "unmixed"
    );
    s
}
#[test]
fn current_export_writes_final_values_without_reapplying_residual_on_reimport() {
    let s = imported();
    let expected = bits(s.active().unwrap().data());
    assert_eq!(s.active().unwrap().data().columns[4], vec![2.5, 5., 10.]);
    assert!((s.active().unwrap().data().columns[0][0] - 10.).abs() < 1e-5);
    let before = s.export_project().unwrap();
    let bytes = s.export_events("fcs", false).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    let parsed = fcs::parse_fcs(&bytes, "current.fcs").unwrap();
    assert_eq!(bits(&parsed), expected);
    assert!(fcs_unmixed::is_only_unmixed(&parsed));
    assert_eq!(parsed.metadata["FLOWFORGE_INPUT_STAGE"], "final_dye_values");
    assert!(!parsed.metadata.contains_key("#NCSpilloverForDyeUnmixed"));
    assert!(!parsed.metadata.contains_key("#NCSpectra"));
    assert_eq!(parsed.metadata["$TIMESTEP"], "0.001");
    let mut reopened = Session::default();
    reopened.import_fcs("current.fcs", &bytes).unwrap();
    assert_eq!(bits(reopened.active().unwrap().data()), expected);
    assert!(reopened.active().unwrap().compensation_state.is_none());
    assert!(reopened.active().unwrap().fcs_unmixed_basis.is_none());
    assert!(fcs_unmixed::is_only_unmixed(
        &reopened.active().unwrap().original
    ));
    let before_refit = reopened.export_project().unwrap();
    assert!(reopened
        .dispatch(
            "compensate",
            json!({
                "channels":[0,1], "matrix":[[1.0,0.0],[0.0,1.0]],
                "method":"ls", "weights":null
            })
        )
        .is_err());
    assert!(reopened
        .dispatch(
            "quick_compensate",
            json!({
                "source":0,"target":1,"percent":10.0
            })
        )
        .is_err());
    assert_eq!(reopened.export_project().unwrap(), before_refit);
}
#[test]
fn raw_export_keeps_source_matrix_and_pre_residual_bits_after_edit_and_reset() {
    let mut s = imported();
    let source = s.active().unwrap().original.clone();
    let original_bytes = s.export_raw_events("fcs", false).unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":0,"target":1,"percent":-20.0}),
    )
    .unwrap();
    let edited = s.export_raw_events("fcs", false).unwrap();
    assert_eq!(original_bytes, edited);
    s.dispatch("reset_residual", json!({})).unwrap();
    assert_eq!(s.export_raw_events("fcs", false).unwrap(), original_bytes);
    let parsed = fcs::parse_fcs(&original_bytes, "raw.fcs").unwrap();
    assert_eq!(bits(&parsed), bits(&source));
    assert_eq!(
        parsed.metadata["#NCSpilloverForDyeUnmixed"],
        source.metadata["#NCSpilloverForDyeUnmixed"]
    );
    let mut reopened = Session::default();
    reopened.import_fcs("raw.fcs", &original_bytes).unwrap();
    assert_eq!(
        reopened
            .active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .method,
        "unmixed"
    );
    assert_eq!(
        bits(reopened.active().unwrap().data()),
        bits(imported().active().unwrap().data())
    );
    let current = s.export_events("fcs", false).unwrap();
    let parsed = fcs::parse_fcs(&current, "reset.fcs").unwrap();
    assert_eq!(bits(&parsed), bits(s.active().unwrap().data()));
    assert_eq!(parsed.columns[0], source.columns[0]);
}
#[test]
fn final_values_metadata_sanitization_removes_all_aliases_and_preserves_selection() {
    let s = imported();
    let mut data = s.active().unwrap().data().clone();
    for prefix in ["$", "#", ""] {
        for key in [
            "SPILLOVER",
            "SPILL",
            "NCPostGainSPILLOVER",
            "NCSpilloverForDyeUnmixed",
            "NCResidualSpillover",
            "SpectralMatrix",
            "UnmixingMatrix",
            "COMP",
            "DFC",
            "DFC1TO2",
            "NCChannelPAR",
            "NCPostGainP1G",
            "NCP1Scale",
        ] {
            data.metadata
                .insert(format!("{prefix}{key}"), "stale".into());
        }
    }
    data.metadata.insert("$P1G".into(), "37".into());
    data.metadata
        .insert("descriptive provenance".into(), "synthetic only".into());
    let bytes = fcs::write_current_fcs(&data, Some(&[true, false, true])).unwrap();
    let parsed = fcs::parse_fcs(&bytes, "selected.fcs").unwrap();
    assert_eq!(parsed.events(), 2);
    for (c, column) in parsed.columns.iter().enumerate() {
        assert_eq!(
            column.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            vec![data.columns[c][0].to_bits(), data.columns[c][2].to_bits()]
        );
    }
    assert_eq!(parsed.metadata["$P1G"], "1");
    assert_eq!(parsed.metadata["descriptive provenance"], "synthetic only");
    assert!(!parsed.metadata.values().any(|v| v == "stale"));
    assert!(fcs_unmixed::is_only_unmixed(&parsed));
    let empty = fcs::write_current_fcs(&data, Some(&[false, false, false])).unwrap();
    assert_eq!(fcs::parse_fcs(&empty, "empty.fcs").unwrap().events(), 0);
}
