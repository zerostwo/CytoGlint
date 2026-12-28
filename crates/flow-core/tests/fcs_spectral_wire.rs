//! Independent wire fixtures derived from retained NovoExpress writer/reader evidence.
//! No production parser helpers generate these fixtures or the residual algebra oracle.
//! The synthetic files establish decoder behavior, not vendor runtime equivalence.
use flow_core::fcs_spectral_wire::decode;
use serde_json::{json, Value};
use std::collections::BTreeMap;

fn keywords(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

fn info() -> String {
    [
        "Unstains,1,2,UnstainName,Cell Type",
        "Unstained cells,Cells",
        "ActiveUnstainName,Unstained cells",
        "IsLinearGain,False",
        "IsOriginGainCustom,True",
        "FlagSpectraNormalToDataPeak,True",
        "OriginChannelGains,2",
        "BL1,BL2",
        "100,200",
        "ChannelGains,2",
        "BL1,BL2",
        "150,220",
        "DisableDyes,1,PE",
        "LaserPowers,1",
        "Blue",
        "40",
        "LaserPowerPercentages,1",
        "Blue",
        "80",
    ]
    .join("\r\n")
}

fn pulse(name: &str, suffix: &str, scale: f64) -> String {
    // The vendor count is metadata + detector count, whereas the actual header
    // also contains detector-parameter columns. This is intentionally 14/16.
    let header = format!("Dye,DyePara,DyeDisplayName,EmissionChannel,NormalizeChannel,IsAutoFluor,UnstainName,AcquisitionTime,ControlType,IsOriginGainCustom,CytometerSN,FlagUseQcGcGainCoef,BL1-{suffix},BL2-{suffix},BL1,BL2");
    let background_header = format!("BgName,BgParaName,UnstainName,AcquisitionTime,ControlType,IsOriginGainCustom,CytometerSN,FlagUseQcGcGainCoef,BL1-{suffix},BL2-{suffix},BL1,BL2");
    [
        format!("{name} Channels,2,BL1,BL2"),
        format!("{name}ChannelParaQcGainCoefs,2"),
        format!("BL1-{suffix},BL2-{suffix}"), "1.25,0.75".into(),
        format!("{name} Spectra,3,14,12"), header,
        format!("FITC,FITC-{suffix},CD3 FITC,BL1,BL1,False,Unstained cells,2026-10-14 12:00:00,Cells,True,SYNTHETIC,True,{}, {},100,200", scale, scale * 0.2).replace(", ", ","),
        format!("PE,PE-{suffix},CD19 PE,BL2,BL2,False,Unstained cells,2026-10-14 12:01:00,Beads,False,SYNTHETIC,False,{},{},100,200", scale * 0.1, scale),
        format!("AF,AF-{suffix},Autofluorescence,BL1,BL1,True,Unstained cells,2026-10-14 12:02:00,Cells,False,SYNTHETIC,False,{},{},100,200", scale * 0.4, scale * 0.6),
        format!("{name} Background,1,10,8"), background_header,
        format!("Unstained cells,BG-{suffix},Unstained cells,2026-10-14 11:00:00,Cells,True,SYNTHETIC,True,{}, {},100,200", 3.0 * scale, 7.0 * scale).replace(", ", ","),
    ].join("\r\n")
}

fn full_fixture() -> BTreeMap<String, String> {
    let mut map = keywords(&[
        ("#NCUnmixMethod", "SpectralUnmix_Hi-Fi LS"),
        ("#NCUnmixed", "False"),
    ]);
    map.insert("#NCSpectraInfo".into(), info());
    map.insert(
        "#NCSpectra".into(),
        format!(
            "{}\r\n{}",
            pulse("Height", "H", 1.0),
            pulse("Area", "A", 2.0)
        ),
    );
    // C=-S^-1 for S=[[1,.25],[.5,1]]. The writer emits source columns,
    // detector varying fastest, and always appends a trailing comma.
    map.insert(
        "#NCSpilloverForDyeUnmixed".into(),
        format!(
            "2,FITC-H,PE-H,{},{},{},{},",
            -8.0 / 7.0,
            4.0 / 7.0,
            2.0 / 7.0,
            -8.0 / 7.0
        ),
    );
    map
}

fn value(map: &BTreeMap<String, String>) -> Value {
    serde_json::to_value(
        decode(map)
            .expect("valid independent wire fixture")
            .expect("spectral metadata"),
    )
    .unwrap()
}

fn close(actual: &Value, expected: f64) {
    let actual = actual.as_f64().expect("numeric metadata");
    assert!((actual - expected).abs() < 1e-12, "{actual} != {expected}");
}

#[test]
fn no_spectral_metadata_returns_none() {
    assert!(decode(&keywords(&[("$PAR", "2"), ("$CYT", "NovoCyte")]))
        .unwrap()
        .is_none());
}

#[test]
fn residual_negative_inverse_is_not_mistaken_for_spillover() {
    let decoded = value(&full_fixture());
    let residual = &decoded["residual"];
    assert_eq!(residual["parameters"], json!(["FITC-H", "PE-H"]));
    close(&residual["negative_inverse"][0][0], -8.0 / 7.0);
    close(&residual["negative_inverse"][0][1], 2.0 / 7.0);
    close(&residual["negative_inverse"][1][0], 4.0 / 7.0);
    close(&residual["negative_inverse"][1][1], -8.0 / 7.0);
    for (r, row) in [[1.0, 0.25], [0.5, 1.0]].iter().enumerate() {
        for (c, coefficient) in row.iter().enumerate() {
            close(&residual["spillover"][r][c], *coefficient);
        }
    }
    // Independent event calculation: measured [15,25] -> true [10,20].
    let c = &residual["negative_inverse"];
    close(
        &json!(-(c[0][0].as_f64().unwrap() * 15.0 + c[0][1].as_f64().unwrap() * 25.0)),
        10.0,
    );
    close(
        &json!(-(c[1][0].as_f64().unwrap() * 15.0 + c[1][1].as_f64().unwrap() * 25.0)),
        20.0,
    );
}

#[test]
fn empty_residual_matrix_and_optional_writer_trailing_comma_are_supported() {
    for wire in ["0,", "0"] {
        let decoded = value(&keywords(&[("#NCSpilloverForDyeUnmixed", wire)]));
        assert_eq!(decoded["residual"]["parameters"], json!([]));
        assert_eq!(decoded["residual"]["negative_inverse"], json!([]));
        assert_eq!(decoded["residual"]["spillover"], json!([]));
    }
    for wire in ["1,FITC-H,-1,", "1,FITC-H,-1"] {
        let decoded = value(&keywords(&[("#NCSpilloverForDyeUnmixed", wire)]));
        close(&decoded["residual"]["spillover"][0][0], 1.0);
    }
}

#[test]
fn malformed_residuals_are_errors_without_panics() {
    for wire in [
        "-1,",
        "999999999999999999999999999999,",
        "2,A,B,-1,0,0",
        "2,A,A,-1,0,0,-1,",
        "1,A,NaN,",
        "1,A,inf,",
        "2,A,B,1,2,2,4,",
        "1,A,-1,extra",
    ] {
        let map = keywords(&[("#NCSpilloverForDyeUnmixed", wire)]);
        let result = std::panic::catch_unwind(|| decode(&map));
        assert!(result.is_ok(), "panicked for {wire}");
        assert!(result.unwrap().is_err(), "accepted invalid residual {wire}");
    }
}

#[test]
fn original_relevant_keywords_survive_without_normalization() {
    let map = full_fixture();
    let before = map.clone();
    let decoded = value(&map);
    let preserved: BTreeMap<String, String> =
        serde_json::from_value(decoded["source_keywords"].clone()).unwrap();
    for (key, expected) in &before {
        assert_eq!(preserved.get(key), Some(expected));
    }
    assert_eq!(map, before, "decoding must not mutate caller metadata");
}

#[test]
fn both_pulses_keep_detector_order_background_af_and_qc() {
    let decoded = value(&full_fixture());
    assert_eq!(decoded["method"], "EventWeightedLs");
    assert_eq!(decoded["only_unmixed"], false);
    for (name, suffix, scale) in [("height", "H", 1.0), ("area", "A", 2.0)] {
        let pulse = &decoded["spectra"][name];
        assert_eq!(pulse["channels"], json!(["BL1", "BL2"]));
        assert_eq!(
            pulse["channel_parameters"],
            json!([format!("BL1-{suffix}"), format!("BL2-{suffix}")])
        );
        close(
            &pulse["qc_gain_coefficients"][format!("BL1-{suffix}")],
            1.25,
        );
        close(
            &pulse["qc_gain_coefficients"][format!("BL2-{suffix}")],
            0.75,
        );
        assert_eq!(pulse["spectra"]["declared_columns"], 14);
        assert_eq!(pulse["spectra"]["columns"].as_array().unwrap().len(), 16);
        let rows = pulse["spectra"]["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["name"], "FITC");
        assert_eq!(rows[0]["parameter"], format!("FITC-{suffix}"));
        assert_eq!(rows[0]["display_name"], "CD3 FITC");
        assert_eq!(rows[0]["control_type"], "Cells");
        assert_eq!(rows[0]["cytometer_serial"], "SYNTHETIC");
        assert_eq!(rows[0]["acquisition_time"], "2026-10-14 12:00:00");
        assert_eq!(rows[0]["use_qc_gain_coefficient"], true);
        close(&rows[0]["spectrum"][0], scale);
        close(&rows[0]["spectrum"][1], 0.2 * scale);
        close(&rows[0]["origin_channel_gains"]["BL2"], 200.0);
        assert_eq!(rows[2]["is_auto_fluor"], true);
        let bg = &pulse["background"]["rows"][0];
        assert_eq!(bg["name"], "Unstained cells");
        assert_eq!(bg["parameter"], format!("BG-{suffix}"));
        close(&bg["spectrum"][0], 3.0 * scale);
        close(&bg["spectrum"][1], 7.0 * scale);
        assert_eq!(pulse["background"]["declared_columns"], 10);
        assert_eq!(pulse["background"]["columns"].as_array().unwrap().len(), 12);
    }
}

#[test]
fn gain_disable_and_laser_metadata_remain_distinct() {
    let decoded = value(&full_fixture());
    let info = &decoded["spectra_info"];
    assert_eq!(
        info["unstain_control_types"],
        json!({"Unstained cells": "Cells"})
    );
    assert_eq!(info["active_unstain_name"], "Unstained cells");
    assert_eq!(info["is_linear_gain"], false);
    assert_eq!(info["is_origin_gain_custom"], true);
    assert_eq!(info["normalize_to_data_peak"], true);
    assert_eq!(info["disabled_dyes"], json!(["PE"]));
    assert_eq!(
        info["origin_channel_gains"],
        json!({"BL1": 100.0, "BL2": 200.0})
    );
    assert_eq!(info["channel_gains"], json!({"BL1": 150.0, "BL2": 220.0}));
    assert_eq!(info["laser_powers"], json!({"Blue": 40.0}));
    assert_eq!(info["laser_power_percentages"], json!({"Blue": 80.0}));
}

#[test]
fn methods_and_unmixed_state_are_not_inferred_or_silently_replaced() {
    for (wire, expected) in [
        ("SpectralUnmix_LS", json!("Ls")),
        ("SpectralUnmix_Hi-Fi LS", json!("EventWeightedLs")),
        ("SpectralUnmix_WLS", json!("EventWeightedLs")),
        ("CompensationMatrix", json!("OrdinaryDye")),
        (
            "SomeFutureAlgorithm",
            json!({"Unknown": "SomeFutureAlgorithm"}),
        ),
    ] {
        let decoded = value(&keywords(&[("#NCUnmixMethod", wire)]));
        assert_eq!(decoded["method"], expected);
        assert!(decoded["only_unmixed"].is_null());
        assert!(decoded["spectra"].is_null());
    }
    for (wire, expected) in [("True", true), ("False", false)] {
        let decoded = value(&keywords(&[("#NCUnmixed", wire)]));
        assert_eq!(decoded["only_unmixed"], expected);
        assert_eq!(decoded["method"], "Absent");
    }
    assert!(decode(&keywords(&[("#NCUnmixed", "not-a-boolean")])).is_err());
}

#[test]
fn historical_absent_gain_flags_and_null_dictionaries_are_preserved() {
    let old = [
        "Unstains,0",
        "ActiveUnstainName,",
        "OriginChannelGains,",
        "ChannelGains,",
        "DisableDyes,0",
    ]
    .join("\r\n");
    let decoded = value(&keywords(&[("#NCSpectraInfo", &old)]));
    let info = &decoded["spectra_info"];
    assert!(info["is_linear_gain"].is_null());
    assert!(info["is_origin_gain_custom"].is_null());
    assert!(info["normalize_to_data_peak"].is_null());
    assert!(info["origin_channel_gains"].is_null());
    assert!(info["channel_gains"].is_null());
    assert!(info["laser_powers"].is_null());
    assert_eq!(info["disabled_dyes"], json!([]));
}

#[test]
fn partial_empty_numeric_cells_preserve_null_not_zero_or_short_vector() {
    let mut map = full_fixture();
    let spectra = map.get_mut("#NCSpectra").unwrap();
    *spectra = spectra.replace("True,1,0.2,100,200", "True,1,,100,");
    let decoded = value(&map);
    let row = &decoded["spectra"]["height"]["spectra"]["rows"][0];
    assert!(row["spectrum"].is_null());
    assert!(row["origin_channel_gains"].is_null());
    assert_eq!(row["fields"]["BL1-H"], "1");
    assert_eq!(row["fields"]["BL2-H"], "");
    assert_eq!(row["fields"]["IsOriginGainCustom"], "True");
    assert_eq!(row["effective_is_origin_gain_custom"], false);
}

#[test]
fn empty_present_sections_are_distinguished_from_missing_sections() {
    let missing = value(&keywords(&[("#NCUnmixMethod", "SpectralUnmix_LS")]));
    assert!(missing["spectra"].is_null());
    assert!(missing["spectra_info"].is_null());
    for key in ["#NCSpectraInfo", "#NCSpectra", "#NCSpilloverForDyeUnmixed"] {
        let map = keywords(&[(key, "")]);
        assert!(
            decode(&map).is_err(),
            "present empty section {key} must not become valid metadata"
        );
    }
}

#[test]
fn truncated_or_nonfinite_spectra_and_inconsistent_counts_are_rejected() {
    let map = full_fixture();
    let text = map.get("#NCSpectra").unwrap();
    for corrupted in [
        text.replace("Height Channels,2", "Height Channels,3"),
        text.replace(
            "Height Spectra,3",
            "Height Spectra,99999999999999999999999999",
        ),
        text.replace("True,1,0.2,100,200", "True,NaN,0.2,100,200"),
        text.replace("BL1-H,BL2-H,BL1,BL2", "BL1-H,BL1-H,BL1,BL2"),
        text.replace(
            "HeightChannelParaQcGainCoefs,2",
            "HeightChannelParaQcGainCoefs,3",
        ),
        text.split("Area Channels").next().unwrap().to_string(),
    ] {
        let mut broken = map.clone();
        broken.insert("#NCSpectra".into(), corrupted);
        let result = std::panic::catch_unwind(|| decode(&broken));
        assert!(result.is_ok());
        assert!(result.unwrap().is_err());
    }
}

#[test]
fn mismatched_info_dictionary_counts_duplicates_and_nonfinite_are_rejected() {
    for corrupted in [
        info().replace("OriginChannelGains,2", "OriginChannelGains,3"),
        info().replace("BL1,BL2", "BL1,BL1"),
        info().replace("100,200", "NaN,200"),
        info().replace("DisableDyes,1,PE", "DisableDyes,2,PE"),
    ] {
        assert!(decode(&keywords(&[("#NCSpectraInfo", &corrupted)])).is_err());
    }
}

#[test]
fn all_wire_prefix_truncations_return_without_panicking() {
    let map = full_fixture();
    for key in ["#NCSpectraInfo", "#NCSpectra", "#NCSpilloverForDyeUnmixed"] {
        let text = &map[key];
        for (end, _) in text.char_indices() {
            let mut truncated = map.clone();
            truncated.insert(key.into(), text[..end].into());
            assert!(
                std::panic::catch_unwind(|| decode(&truncated)).is_ok(),
                "panic at {key} byte {end}"
            );
        }
    }
}

#[test]
fn older_pulse_tables_without_qc_or_origin_gain_columns_remain_readable() {
    let mut map = full_fixture();
    let text = map.get("#NCSpectra").unwrap();
    let mut lines = Vec::new();
    let mut remaining_qc = 0;
    for line in text.split("\r\n") {
        if line.contains("ChannelParaQcGainCoefs,") {
            remaining_qc = 2;
            continue;
        }
        if remaining_qc > 0 {
            remaining_qc -= 1;
            continue;
        }
        let mut cells: Vec<_> = line.split(',').collect();
        if cells.len() == 16 || cells.len() == 12 {
            cells.truncate(cells.len() - 2);
        }
        lines.push(cells.join(","));
    }
    map.insert("#NCSpectra".into(), lines.join("\r\n"));
    let decoded = value(&map);
    for pulse in ["height", "area"] {
        let pulse = &decoded["spectra"][pulse];
        assert!(pulse["qc_gain_coefficients"].is_null());
        assert_eq!(pulse["channel_parameters"].as_array().unwrap().len(), 2);
        let row = &pulse["spectra"]["rows"][0];
        assert_eq!(row["spectrum"].as_array().unwrap().len(), 2);
        assert!(row["origin_channel_gains"].is_null());
        assert_eq!(row["effective_is_origin_gain_custom"], true);
        let background = &pulse["background"]["rows"][0];
        assert_eq!(background["spectrum"].as_array().unwrap().len(), 2);
        assert!(background["origin_channel_gains"].is_null());
        assert_eq!(background["effective_is_origin_gain_custom"], true);
    }
}

#[test]
fn zero_spectrum_is_not_replaced_by_absence() {
    let mut map = full_fixture();
    let spectra = map.get_mut("#NCSpectra").unwrap();
    *spectra = spectra.replace("True,1,0.2,100,200", "True,0,0,100,200");
    let decoded = value(&map);
    assert_eq!(
        decoded["spectra"]["height"]["spectra"]["rows"][0]["spectrum"],
        json!([0.0, 0.0])
    );
}
