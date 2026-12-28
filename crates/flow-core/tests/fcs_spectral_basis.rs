use flow_core::{
    fcs_spectral_basis::FcsSpectralBasis,
    model::{Channel, Dataset},
};
use std::collections::BTreeMap;

fn source() -> Dataset {
    let mut metadata = BTreeMap::from([
        ("$DATATYPE".into(), "F".into()),
        ("#NCUnmixed".into(), "False".into()),
        ("#NCUnmixMethod".into(), "SpectralUnmix_LS".into()),
        ("$TIMESTEP".into(), "0.005".into()),
    ]);
    for i in 1..=3 {
        metadata.insert(format!("$P{i}N"), ["BL1-H", "BL2-H", "Time"][i - 1].into());
        metadata.insert(format!("$P{i}R"), "1000".into());
        metadata.insert(format!("$P{i}E"), "0,0".into());
    }
    Dataset {
        name: "raw detector basis".into(),
        channels: ["BL1-H", "BL2-H", "Time"]
            .into_iter()
            .map(|name| Channel {
                name: name.into(),
                label: String::new(),
                range: 1000.,
            })
            .collect(),
        columns: vec![vec![40., -0.], vec![80., 120.], vec![2., 3.]],
        metadata,
        unavailable_channels: BTreeMap::new(),
    }
}

#[test]
fn independent_gain_scale_and_time_preserve_source_and_ignore_ordinary_remix() {
    let mut data = source();
    for (i, gain) in [2., 4., 1.].iter().enumerate() {
        data.metadata
            .insert(format!("#NCPostGainP{}G", i + 1), gain.to_string());
        data.metadata
            .insert(format!("#NCP{}Scale", i + 1), "2".into());
    }
    data.metadata
        .insert("$SPILLOVER".into(), "2,BL1-H,BL2-H,1,0.5,0.25,1".into());
    let before = serde_json::to_value(&data).unwrap();
    let basis = FcsSpectralBasis::derive(&data).unwrap();
    let output = basis.rebuild(&data).unwrap();
    assert_eq!(
        output.columns,
        vec![vec![10., -0.], vec![10., 15.], vec![5., 7.5]]
    );
    assert_eq!(output.columns[0][1].to_bits(), (-0f32).to_bits());
    assert_eq!(basis.ranges, vec![500., 500., 2500.]);
    assert_eq!(output.metadata["$TIMESTEP"], "0.001");
    assert!(!output.metadata.contains_key("$SPILLOVER"));
    assert!(!output.metadata.contains_key("#NCP1Scale"));
    assert_eq!(serde_json::to_value(&data).unwrap(), before);
}

#[test]
fn time_event_multiplications_must_not_be_reassociated() {
    let mut data = source();
    data.columns[2][0] = 88826.8125;
    let step = 4.503088606542295e-05_f64;
    data.metadata.insert("$TIMESTEP".into(), step.to_string());
    let basis = FcsSpectralBasis::derive(&data).unwrap();
    let out = basis.rebuild(&data).unwrap();
    assert_eq!(out.columns[2][0], 3999.9501953125);
    assert_ne!(
        out.columns[2][0],
        (data.columns[2][0] as f64 * (step * 1000.)) as f32
    );
    assert_eq!(basis.ranges[2], (1000. * 1000.) * step);
}

#[test]
fn time_is_rounded_to_f32_before_gain_division() {
    let mut data = source();
    data.columns[2][0] = 88826.8125;
    data.metadata
        .insert("$TIMESTEP".into(), "4.503088606542295e-05".into());
    for i in 1..=3 {
        data.metadata.insert(
            format!("#NCPostGainP{i}G"),
            if i == 3 { "3" } else { "1" }.into(),
        );
    }
    let out = FcsSpectralBasis::derive(&data)
        .unwrap()
        .rebuild(&data)
        .unwrap();
    let rounded_first = (3999.9501953125_f64 / 3.) as f32;
    assert_eq!(out.columns[2][0].to_bits(), rounded_first.to_bits());
    let unrounded_division = ((88826.8125_f64 * 4.503088606542295e-05) * 1000. / 3.) as f32;
    assert_ne!(out.columns[2][0].to_bits(), unrounded_division.to_bits());
}

#[test]
fn exact_prefix_priority_and_timestep_fallback_are_observed() {
    let mut data = source();
    data.metadata.insert("#TIMESTEP".into(), "0.1".into());
    data.metadata.insert("$timestep".into(), "0.2".into());
    assert_eq!(
        FcsSpectralBasis::derive(&data).unwrap().timestep,
        Some((2, 0.005))
    );
    for value in ["bogus", "0", "-1", " "] {
        data.metadata.insert("$TIMESTEP".into(), value.into());
        assert_eq!(
            FcsSpectralBasis::derive(&data).unwrap().timestep,
            Some((2, 0.005))
        );
    }
    data.metadata.insert("$TIMESTEP".into(), "".into());
    assert_eq!(
        FcsSpectralBasis::derive(&data).unwrap().timestep,
        Some((2, 1.))
    );
    data.metadata.remove("$TIMESTEP");
    assert_eq!(
        FcsSpectralBasis::derive(&data).unwrap().timestep,
        Some((2, 0.1))
    );
    data.metadata.insert("#NCPostGainP1G".into(), "2".into());
    data.metadata.insert("$NCPostGainP1G".into(), "".into());
    assert_eq!(
        FcsSpectralBasis::derive(&data).unwrap().post_gains,
        vec![1.; 3]
    );
}

#[test]
fn canonical_detector_identity_and_native_range_follow_source_indices() {
    let mut data = source();
    data.channels[0].name = "port-H".into();
    data.channels[2].name = "tImE".into();
    data.metadata.insert("$P1N".into(), "port-H".into());
    data.metadata.insert("$P3N".into(), "tImE".into());
    data.metadata.insert("#NCP0C".into(), "1".into());
    data.metadata.insert("$CYT".into(), "NovoCyte".into());
    let basis = FcsSpectralBasis::derive(&data).unwrap();
    assert_eq!(basis.channel_names, vec!["BL1-H", "BL2-H", "Time"]);
    assert_eq!(basis.ranges, vec![16_777_216., 16_777_216., 5000.]);
    for i in 1..=3 {
        data.metadata.insert(format!("#NCP{i}Scale"), "2".into());
    }
    assert_eq!(
        FcsSpectralBasis::derive(&data).unwrap().ranges,
        vec![16_777_216., 16_777_216., 4_294_967.]
    );
}

#[test]
fn persisted_recipe_cannot_replace_source_calibration_or_identity() {
    let data = source();
    let basis = FcsSpectralBasis::derive(&data).unwrap();
    let mut edited = basis.clone();
    edited.post_gains[0] = 2.;
    assert!(edited.rebuild(&data).is_err());
    let mut edited = basis.clone();
    edited.channel_names[0] = "forged".into();
    assert!(edited.rebuild(&data).is_err());
    let mut edited = basis.clone();
    edited.version += 1;
    assert!(edited.rebuild(&data).is_err());
    let mut source_edited = data.clone();
    source_edited
        .metadata
        .insert("$TIMESTEP".into(), "0.1".into());
    assert!(basis.rebuild(&source_edited).is_err());
    let mut json = serde_json::to_value(&basis).unwrap();
    json["ignored"] = true.into();
    assert!(serde_json::from_value::<FcsSpectralBasis>(json).is_err());
}

#[test]
fn unsupported_or_ambiguous_inputs_fail_without_mutating_source() {
    for (key, value) in [
        ("$DATATYPE", "D"),
        ("#NCUnmixMethod", "CompensationMatrix"),
        ("#NCUnmixed", "True"),
        ("$P1N", "forged-H"),
        ("$P1R", "2000"),
        ("$P1E", "4,1"),
        ("$P1E", "0.00000001,0"),
        ("$P1DATATYPE", "I"),
        ("#NCPostGainP1G", "2"),
        ("#NCP1Scale", "2"),
        ("FLOWFORGE_PROCESSING", "adjusted"),
        ("$TIMESTEP", "NaN"),
    ] {
        let mut data = source();
        data.metadata.insert(key.into(), value.into());
        let before = serde_json::to_value(&data).unwrap();
        assert!(FcsSpectralBasis::derive(&data).is_err(), "{key}={value}");
        assert_eq!(serde_json::to_value(&data).unwrap(), before);
    }
    let mut data = source();
    data.channels[1].name = "time".into();
    assert!(FcsSpectralBasis::derive(&data).is_err());
    let mut data = source();
    data.metadata.insert("#NCP1C".into(), "1".into());
    assert!(FcsSpectralBasis::derive(&data).is_err());
}

#[test]
fn finite_overflow_is_an_error_and_large_non_moflo_ranges_are_not_rescaled() {
    let mut data = source();
    data.columns[2][0] = f32::MAX;
    assert!(FcsSpectralBasis::derive(&data)
        .unwrap()
        .rebuild(&data)
        .unwrap_err()
        .contains("overflowed"));
    let mut data = source();
    data.channels[0].range = 4_294_967_296.;
    data.metadata.insert("$P1R".into(), "4294967296".into());
    assert_eq!(
        FcsSpectralBasis::derive(&data)
            .unwrap()
            .rebuild(&data)
            .unwrap()
            .columns,
        vec![vec![40., -0.], vec![80., 120.], vec![10., 15.]]
    );
    data.metadata.insert("$CYT".into(), "MoFlo Astrios".into());
    assert!(FcsSpectralBasis::derive(&data)
        .unwrap_err()
        .contains("MoFlo"));
}
